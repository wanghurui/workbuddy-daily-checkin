# WorkBuddy Daily Check-in

A local-only skill that claims the WorkBuddy daily credit and reports an
explicit success or failure result. It reads the access token from the local
desktop session at run time, supports the encrypted session format introduced
in WorkBuddy 5.11, and calls the official check-in API idempotently.

No backend, no third-party relay, no token on disk.

## Why this exists

WorkBuddy changed the local `auth.accessToken` from a plaintext string to an
authenticated-encryption envelope in version 5.11. Token readers built for
the plaintext file, or for the older `state.vscdb`, then fail with "no
plaintext auth file" although the desktop app is still logged in.

This skill restores a working read chain across all three formats:

| Format | Versions | Reader |
|--------|----------|--------|
| Plaintext JSON session | 5.3.8+ | plain Node.js |
| `$wbEncrypted` AES-256-GCM envelope | 5.11+ | `unlock-token.js`, launched by the desktop executable |
| Electron `safeStorage` in `state.vscdb` | legacy | Electron runtime |

The cryptographic chain is documented in
[`references/crypto-chain.md`](references/crypto-chain.md).

## Repository layout

```
.
├── SKILL.md                    # Skill contract: purpose, inputs, outputs, limits
├── scripts/
│   ├── checkin.ps1             # Windows entry point
│   ├── decrypt-token.js        # Three-branch token reader
│   └── unlock-token.js         # 5.11+ envelope unlock helper
├── references/
│   ├── crypto-chain.md         # Key derivation and AAD construction
│   └── automation.md           # Scheduling and result interpretation
├── CHANGELOG.md
├── LICENSE
└── .gitignore
```

## Requirements

- WorkBuddy desktop, signed in at least once on this machine.
- Node.js 20 or newer for the plaintext and envelope branches.
- `curl.exe` on Windows (shipped with Windows 10 1803 and later).
- Electron runtime **only** for legacy `state.vscdb` accounts. It is not
  needed for 5.3.8+ or 5.11+.

## Quick start (Windows)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\checkin.ps1
```

The command prints exactly one result line and exits with `0` on success or
`1` on failure:

```
SUCCESS - claimed credit=100 streak_days=3
SUCCESS - already checked in today
FAILURE - <reason>
```

## Result contract

| stdout line | Exit code | Meaning |
|-------------|-----------|---------|
| `SUCCESS - claimed credit=<n> streak_days=<n>` | 0 | Credits claimed. |
| `SUCCESS - already checked in today` | 0 | Idempotent skip. |
| `FAILURE - <reason>` | 1 | Failed; the reason identifies the stage. |

A scheduler should treat exit `0` as success and exit `1` as failure. See
[`references/automation.md`](references/automation.md) for a ready-to-use
automation prompt.

## Token protocol

`decrypt-token.js` emits one token line plus three account lines. Filter by
prefix; never capture stdout as a single string:

```
DECRYPT_RESULT:<accessToken>
ACCOUNT_UID:<uid>
AUTH_DOMAIN:<domain>
ENTERPRISE_ID:<id>
```

`unlock-token.js` uses `WB_TOKEN:`, `WB_UID:`, `WB_DOMAIN:`, and `WB_EID:`
with the same rule.

## Configuration

All settings are optional environment variables:

| Variable | Purpose |
|----------|---------|
| `WB_CHECKIN_WORKBUDDY_EXE` | Desktop executable path for 5.11+ unlock. |
| `WB_CHECKIN_NODE` | Node.js binary path. |
| `WB_CHECKIN_ELECTRON` | Electron binary path (legacy branch only). |
| `WB_CHECKIN_APP_NAME` | Legacy keychain application name. |
| `WB_CHECKIN_JITTER` | Maximum random start delay in seconds. |
| `WB_CHECKIN_ALLOW_PY_FALLBACK` | Set `1` to allow `python3` for SQLite fallback. Default off. |

Platform paths are listed in
[`references/automation.md`](references/automation.md).

## Security

- The access token is equivalent to a password. It lives only in memory and
  is consumed immediately by the official API call. It is never written to
  disk, logged, echoed, or sent to a third party.
- Network access is limited to the official API domain.
- Logs contain only result metadata (credit, streak, success or failure).
- Use only on a machine and account you own, and only in compliance with the
  service terms. The user bears the risk of use.
- Review the scripts before running them. Never share script output or logs.

## License

MIT. See [`LICENSE`](LICENSE). Replace the copyright holder line with your
own name or organization before publishing a fork.
