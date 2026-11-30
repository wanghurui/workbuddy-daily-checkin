# Scheduling and Result Interpretation

## Result contract

The Windows entry point prints exactly one line to stdout and sets the exit
code. Diagnostics go to stderr and `logs/checkin.log`.

| stdout line | Exit code | Interpretation |
|-------------|-----------|----------------|
| `SUCCESS - claimed credit=<n> streak_days=<n>` | 0 | Credits claimed. |
| `SUCCESS - already checked in today` | 0 | Idempotent skip; still a success. |
| `FAILURE - <reason>` | 1 | Failed; the reason names the stage. |

Rule for any scheduler: **exit 0 = success, exit 1 = failure**. Do not infer
success from the presence of an HTTP 200 in a log line; the script already
maps API responses to the contract above.

Common failure reasons and actions:

| Reason prefix | Meaning | Action |
|---------------|---------|--------|
| `no token returned` | Token reader produced nothing | Sign in to the desktop app; verify runtime paths. |
| `token read failed: ...` | Reader emitted an `ERR` line | Follow the reader message; for 5.11+ set `WB_CHECKIN_WORKBUDDY_EXE`. |
| `token expired or unauthorized` | HTTP 401/403 | Open the desktop app to refresh the session. |
| `network error` | Request failed or timed out | Re-run once before treating it as a real failure. |

## Automation prompt template

When using an agent scheduler, give it a self-contained instruction that
reads the exit code and reports the result explicitly:

```
Run the daily check-in script:
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/checkin.ps1"

Then report:
- exit 0 and output starting with "SUCCESS" -> check-in succeeded; include the credit and streak values if present
- exit 0 and output "SUCCESS - already checked in today" -> succeeded (idempotent skip)
- exit 1 and output starting with "FAILURE" -> check-in failed; include the reason
- any other case -> check-in failed; include the raw output

The final reply must start with "Check-in succeeded" or "Check-in failed".
Do not print token contents and do not modify the scripts.
```

Replace `<repo>` with the local checkout path. The script is idempotent, so
running it more than once in a day is harmless.

## Scheduling options

- **Agent scheduler (daily):** one run per day at a fixed time is sufficient.
  If the machine may be off at that time, add extra runs at different hours;
  the script is idempotent.
- **Windows Task Scheduler:** create a daily task whose action runs
  `powershell -NoProfile -ExecutionPolicy Bypass -File <repo>\scripts\checkin.ps1`.
- **cron (macOS/Linux):** a POSIX shell entry point is not included in this
  package; adapt the Windows logic or wrap the Node reader in a shell script.

## Platform session paths

| Platform | Session file |
|----------|--------------|
| Windows | `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\workbuddy-desktop.info` (fallback `%APPDATA%`) |
| macOS | `~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info` |
| Linux | `$XDG_CONFIG_HOME/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info` (default `~/.config`) |

Legacy `state.vscdb` paths live under the same per-platform roots in
`<root>/WorkBuddy/User/globalStorage/state.vscdb`, with `CodeBuddy` as an
alternate application name.

## Logging

Only result metadata is logged: credit amount, streak days, and success or
failure. Token values, derived keys, and auth header values are never
written to the log. Do not paste logs or script output into shared channels.
