# Changelog

All notable changes to this project are documented here.

## 1.1.0

### Added

- Support for the encrypted session envelope introduced in WorkBuddy 5.11,
  via `scripts/unlock-token.js`.
- Three-branch token reader in `scripts/decrypt-token.js`: plaintext JSON,
  encrypted envelope, and legacy `state.vscdb`.
- Explicit machine-readable result contract: one `SUCCESS` or `FAILURE` line
  on stdout plus exit code `0` or `1`.
- Reference documentation for the crypto chain and for scheduling.

### Changed

- Result reporting now distinguishes idempotent skips from new claims while
  treating both as success.
- Token reader emits account fields as prefixed lines so callers cannot
  accidentally concatenate them into the token.
- Python fallback for reading the legacy SQLite store is opt-in.

## 1.0.0

- Initial local check-in flow: read plaintext session, call the official
  status and check-in endpoints, and log the result.
