# Encrypted Session Crypto Chain

This document describes the 5.11+ token format supported by
`scripts/unlock-token.js`. It is provided for review and maintenance; no
credential value is included here.

## Envelope layout

When WorkBuddy 5.11+ saves an encrypted token, `auth.accessToken` in the
local session file is an object:

```json
{
  "$wbEncrypted": 1,
  "envelope": "<base64>"
}
```

Base64-decoding `envelope` yields a JSON object:

```json
{
  "suite": 1,
  "keyId": "<identifier>",
  "nonce": "<base64>",
  "authTag": "<base64>",
  "ciphertext": "<base64>"
}
```

The identifier in `keyId` is installation-specific and is read from the
envelope at run time. It is never hard-coded.

## Key derivation

1. Launch the desktop executable with `ELECTRON_RUN_AS_NODE=1`. In that
   runtime, `process._linkedBinding('electron_browser_workbuddy_storage')`
   exposes `loggerGet()`, which returns a JSON configuration string.
2. Read `atRestSecretKey` from that configuration.
3. Derive the protector key:

   ```
   protectorKey = SHA-256( UTF-8( atRestSecretKey ) )
   ```

4. Decrypt with AES-256-GCM:

   ```
   plaintext = AES-256-GCM-Decrypt(
       key       = protectorKey,
       nonce     = base64decode( envelope.nonce ),
       authTag   = base64decode( envelope.authTag ),
       ciphertext= base64decode( envelope.ciphertext ),
       aad       = buildAad( envelope, "field" )
   )
   ```

The plaintext is the access token string.

## AAD construction

The additional authenticated data must match the desktop client exactly:

```
"WB-AAD\0"                       ; 7 ASCII bytes, NUL terminated
uint8(1)                         ; format version
lp("WBEV1")                      ; field framing (use "WBEF1" for file framing)
lp("sym-v1")                     ; cipher suite name
uint32BE(suite)                  ; numeric suite from the envelope
lp(keyId)                        ; key identifier from the envelope
uint8(2)                         ; field mode (use 1 for file framing)
uint8(0)
uint8(0)
```

Where `lp(s) = uint32BE(byteLength(UTF-8(s))) || UTF-8(s)`.

Any deviation in byte order, framing header, or mode produces an
 authentication-tag failure, not a silent wrong plaintext.

## Why the desktop executable is required

`atRestSecretKey` is supplied by a native storage binding compiled into the
desktop executable. It is not present in environment variables, plain
configuration files, or the unpacked script bundle. A bare Node.js process
therefore cannot open the envelope; only a process launched by the desktop
executable in Node mode can call the binding.

## Compatibility notes

- Branch 1 (plaintext JSON) remains the fastest path and needs no Electron.
- Branch 2 (envelope) is selected only when `$wbEncrypted === 1`.
- Branch 3 (legacy `state.vscdb`) uses Electron `safeStorage` and is
  independent of this chain.
- The read chain never writes the derived key or the plaintext token to
  disk.
