---
name: workbuddy-daily-checkin
description: >
  Claim the WorkBuddy daily credit from the local machine and report an
  explicit success/failure result. Reads the access token from the local
  desktop session, including the 5.11+ encrypted envelope, and calls the
  official check-in API idempotently. Use when the user asks for daily
  check-in, automatic daily credits, or asks to fix a check-in that fails
  with "no plaintext auth file" on recent WorkBuddy versions.
version: "1.1.0"
license: MIT
---

# WorkBuddy Daily Check-in

## Purpose

WorkBuddy grants daily credits to signed-in desktop users. Claiming them
programmatically requires the local `accessToken`. Since WorkBuddy 5.11 that
token is stored as an authenticated-encryption envelope rather than a
plaintext string, so token readers written for the older format fail with
"no plaintext auth file" even though the desktop app is logged in.

This skill supplies a local-only chain that reads the token from all three
session formats — plaintext JSON, the 5.11+ encrypted envelope, and the
legacy `state.vscdb` — calls the official check-in endpoint, and returns an
unambiguous success or failure result. The chain is idempotent: repeated
runs never claim a duplicate credit.

## When to use

- The user asks to claim daily credits, schedule a daily check-in, or report
  whether check-in succeeded.
- A check-in script fails with "no plaintext auth file", "unknown token
  format", or an HTTP 401 on WorkBuddy 5.11+ while the desktop app is logged
  in.
- `auth.accessToken` in the local session file is an object carrying
  `$wbEncrypted: 1` and an `envelope` string instead of a token string.
- Compatibility with older installs (plaintext session file or legacy
  `state.vscdb`) is required.

## Inputs

| Input | Type | Required | Description |
|-------|------|----------|-------------|
| Local WorkBuddy session file | File | Yes | Auto-detected per OS; produced by a desktop login. |
| `WB_CHECKIN_WORKBUDDY_EXE` | Env var | No | Path to the WorkBuddy desktop executable. Needed only when auto-detection fails on 5.11+. |
| `WB_CHECKIN_NODE` | Env var | No | Path to a Node.js binary. Overrides PATH discovery. |
| `WB_CHECKIN_ELECTRON` | Env var | No | Path to an Electron runtime. Only for the legacy `state.vscdb` branch. |
| `WB_CHECKIN_APP_NAME` | Env var | No | Legacy application name used for the OS keychain. |
| `WB_CHECKIN_JITTER` | Env var | No | Max seconds of random start delay, to avoid top-of-hour bursts. |
| `WB_CHECKIN_ALLOW_PY_FALLBACK` | Env var | No | Set to `1` to permit a `python3` fallback when reading the legacy SQLite store. Off by default. |

No credential is accepted as an input. The token is always read from the
local session file at run time.

## Outputs

`checkin.ps1` writes one result line to stdout and sets the process exit
code accordingly:

| stdout line | Exit code | Meaning |
|-------------|-----------|---------|
| `SUCCESS - claimed credit=<n> streak_days=<n>` | 0 | Credits claimed. |
| `SUCCESS - already checked in today` | 0 | Idempotent skip; no duplicate claim. |
| `FAILURE - <reason>` | 1 | Check-in failed; the reason names the stage. |

`decrypt-token.js` uses a line-prefix protocol on stdout, consumed by the
check-in script:

| Line | Meaning |
|------|---------|
| `DECRYPT_RESULT:<token>` | Token read successfully. |
| `DECRYPT_RESULT:ERR <reason>` | Token read failed. |
| `ACCOUNT_UID:<uid>` | Account identifier for the auth header. |
| `AUTH_DOMAIN:<domain>` | Optional domain header. |
| `ENTERPRISE_ID:<id>` | Optional enterprise headers. |

Callers must filter lines by prefix; they must not capture stdout as a
single value, or account fields will be concatenated into the token.

`unlock-token.js` uses `WB_TOKEN:`, `WB_UID:`, `WB_DOMAIN:`, and `WB_EID:`
with the same prefix-filtering rule.

## How it works

Three token-read branches are tried in order:

1. **Plaintext session (5.3.8+)** — read `auth.accessToken` from the JSON
   session file with plain Node.js.
2. **Encrypted envelope (5.11+)** — when `accessToken` carries
   `$wbEncrypted: 1`, launch the desktop executable with
   `ELECTRON_RUN_AS_NODE=1` and run `unlock-token.js`. The script obtains the
   at-rest secret through the desktop app's native storage binding, derives
   the protector key, and opens the AES-256-GCM envelope.
3. **Legacy `state.vscdb`** — read the encrypted session value from SQLite
   and decrypt it with Electron `safeStorage`.

The resulting token is held in memory only and passed directly to the two
official API calls: a status query and, when needed, the check-in request.
A `code=10001` response is treated as an idempotent success.

## Files

```
workbuddy-daily-checkin/
├── SKILL.md
├── README.md
├── CHANGELOG.md
├── LICENSE
├── .gitignore
├── scripts/
│   ├── checkin.ps1          # Windows entry point; calls the API and reports result
│   ├── decrypt-token.js     # Three-branch token-read chain
│   └── unlock-token.js      # 5.11+ envelope unlock (run by the desktop executable)
└── references/
    ├── crypto-chain.md      # Key derivation, envelope layout, AAD construction
    └── automation.md        # Scheduling and success/failure interpretation
```

## Security and permissions

- The token is equivalent to an account password. It is never written to
  disk, logged, echoed, or sent to any host other than the official API
  domain. Only signed-in result metadata (credit, streak) is logged.
- Scope: local script execution; read access to the local session file;
  network access to the official API domain only; read access to the
  documented environment variables.
- Install and run only on a machine and account the user owns. Do not use
  this skill to access another account, to mass-register, or in violation
  of the service terms. The user bears the risk of use.
- Review the scripts before running them. Do not paste script output or
  logs into shared channels.

## Limitations

- The desktop app must have been logged in at least once on the machine.
- The 5.11+ branch depends on a native storage binding exposed by the
  desktop executable; it does not work in a bare Node.js runtime.
- Auto-detection of the desktop executable covers standard install
  locations; use `WB_CHECKIN_WORKBUDDY_EXE` for custom installs.
- The `today_checked_in` status field is not reliable on some versions;
  idempotency is therefore enforced by the check-in response code.
- A transient network error can make a run fail. Re-run once before
  concluding that the check-in is broken.
