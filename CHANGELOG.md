# Family changelog

## family-v1.0.3 — release candidate

Pending final acceptance. The previous production baseline is family-v1.0.2.

- Updated Electron to 45.8.2 and better-sqlite3 to 13.2.0. Preserved SQLite schema version 1, settings and the existing credential format.
- Updated testing, packaging, ORM, validation and XML dependencies. Malformed companion requests now receive controlled error responses.
- Restricted kiosk navigation, popup creation and IPC access. Limited system-browser launch to the Google authorization endpoint. Restricted screensaver requests to regular photo files and tightened BirdNET image handling.
- Restored pinch limits after document changes and made Xvfb startup tolerate stale display files after container restarts.
- Verified Electron archives before system extraction in Linux builds. Image startup does not depend on downloading Electron.
- Added a family version label in General settings and companion health responses. Upstream package and updater versioning remain independent.

See [release checks and residual risks](ROADMAP.md) and [deployment and rollback](DEPLOYMENT.md).
