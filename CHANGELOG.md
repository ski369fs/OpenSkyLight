# Family changelog

## family-v1.0.4 — 2026-12-26

Deployed from `474549928690865c3830c64a3aff0591b93194f9`. See the [production record](DEPLOYMENT.md) for verification and rollback details.

- Apply pinch limits only to the dashboard. Skip transient pages during recovery and retain errors from failed dashboard requests.
- Check that Electron finishes locking zoom on the active dashboard at startup, after navigation recovery and after reload. Keep the scale and error assertions.
- Allow manual CI runs and require Linux offline suites to pass. The Windows production dependency audit stays informational.

## family-v1.0.3 — 2026-12-25

Deployed from `dd684fe553c42217165b69056d8d5dc701e5de65` using the tested image without rebuilding. Desktop, Raspberry Pi touchscreen and production functional acceptance passed. The [deployment record](DEPLOYMENT.md) lists the image ID, rollback reference and open checks.

- Known issue: Linux CI reproduced a disposed-frame warning during dashboard recovery twice after Stage A passed. The pinch-zoom smoke assertion failed. A correction is planned for `family-v1.0.4`.
- Updated Electron to 45.8.2 and better-sqlite3 to 13.2.0. Preserved SQLite schema version 1, settings and the existing credential format.
- Updated testing, packaging, ORM, validation and XML dependencies. Malformed companion requests now receive controlled error responses.
- Restricted kiosk navigation, popup creation and IPC access. Limited system-browser launch to the Google authorization endpoint. Restricted screensaver requests to regular photo files and tightened BirdNET image handling.
- Restored pinch limits after document changes and made Xvfb startup tolerate stale display files after container restarts.
- Verified Electron archives before system extraction in Linux builds. Image startup does not depend on downloading Electron.
- Added a family version label in General settings and companion health responses. Upstream package and updater versioning remain independent.

See [release checks and residual risks](ROADMAP.md) and [deployment and rollback](DEPLOYMENT.md).
