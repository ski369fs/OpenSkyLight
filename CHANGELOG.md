# Family changelog

## family-v1.6.0 — Kitchen release candidate

- Connect one Google account from the dashboard, approve the identity and select calendars. Manage synchronization, visibility, editing, colors and the default destination independently.
- Edit kitchen events and supported repeating series. Pending changes survive restart. Incomplete splits remain protected and can require review in Calendar Management.
- Receive Google changes through validated push notifications with polling fallback. Paired phones receive refresh signals without private event contents.
- Distinguish Google key-file encryption, OS secure storage and unavailable storage. Camera and legacy credential warnings remain independent.
- Schema 7 requires a verified backup and restoration rehearsal. Existing household events stay local. Advanced phone editing and migration of existing local calendars remain deferred.

## family-v1.5.0 — Deployed

The owner confirmed production recipe sharing and scaling, responsive typing and preserved events, tasks and settings. Stuck keys appear resolved.

- Make each on-screen key press a single edit, including Backspace. Reduce kiosk tap traffic, cancel interrupted touch gestures and release held X11 input when the last viewer disconnects.

- Choose ½×, 1×, 2×, 3× or 4× while cooking offline. Clear ingredient amounts and serving counts update from the saved original. The selection survives minimizing. Check ambiguous amounts and adjust quantities in instructions manually. Times and temperatures stay unchanged.

- Send a public recipe link from a paired companion or import it on the dashboard. Browse Inbox, All Recipes and Recent. Sharing uses the existing pairing and requires one explicit Send tap.
- Cook offline with grouped ingredients, checkmarks, larger text, highlighted steps and a resumable cooking view. Incomplete or conflicting recipes retain the source link for phone handoff.
- Retry link-only and failed imports in place. Recipe retrieval now supports Windows system trust and bounded compressed responses. Recipe cards retain their group headings when structured data agrees.
- **Known issue:** Single-finger scrolling fails on the physical kitchen display. The owner accepted this limitation and deferred it beyond v1.6.0.
- Schema 3 adds recipe details and durable imports. Keep a complete matching schema 2 backup for rollback. See [upgrade and acceptance](DEPLOYMENT.md#family-v150-production).

## family-v1.4.0 — Deployed

The owner confirmed weather and keyboard improvements are working in production. Individual checklist results remain unconfirmed.

- Tap the dashboard weather for local hourly conditions, seven daily ranges and sun times. Reuse recent readings across restarts and label offline fallback.
- Open the Automatic keyboard on first dialog autofocus without an extra tap. Physical typing and manual dismissal still hide it.

## family-v1.3.0 — Deployed

- Use a local desktop pointer on `vnc.html` while `kiosk.html` keeps the touchscreen cursor and toolbar hidden.
- Edit dashboard text with English and Hebrew layouts, punctuation and a numeric keypad. Switch layouts without losing the selection. Use Settings → General → On-screen keyboard to choose Automatic, Always or Off.
- No new ports, dependencies or schema changes. [Physical acceptance](DEPLOYMENT.md#keyboard-and-cursor-acceptance) was positive overall. Individual checks remain unconfirmed. Automatic mode needs a second tap after dialog autofocus.

## family-v1.2.0 — 2026-12-28

Deployed on Synology from `b5a70ce4e8ac9d12646d31665681e2821969b962`. The owner confirmed six-digit pairing on a physical iPhone. See the [production record](DEPLOYMENT.md#production-record--family-v120).

- Configure [COMPANION_PUBLIC_URL](DEPLOYMENT.md#companion-pairing-behind-a-reverse-proxy) to advertise one trusted HTTP or HTTPS base in Settings, pairing links and QR codes. Public URL installations show DNS and reverse proxy guidance. Without it, LAN discovery, COMPANION_HOST and firewall guidance remain unchanged.
- Pair an installed Home Screen app directly with a six-digit code. The code, QR and full link share one five-minute invitation. Only the first redemption succeeds. Existing paired devices keep their credentials.
- Use split DNS for local and remote access through one HTTPS origin. The companion keeps its same-origin API behavior. It does not probe alternate hosts or switch endpoints itself.
- The listener, internal port, upstream version 0.8.0 and database schema 2 are unchanged. [Extended device and infrastructure checks](ROADMAP.md#companion-acceptance) remain open.

## family-v1.1.0 — 2026-12-27

Deployed on Synology from `be0ff96729c48560d0ce9024ff7b4920084978d8`. Production migrated from schema 1 to 2 with integrity and foreign key checks passing. The owner waived the remaining manual checks.

- Enable automatic Shabbat and Yom Tov mode in Settings. It starts off by default. Consecutive holy days share one continuous interval. New profiles enter five minutes early and resume at the selected ending time. Saved margins and display preferences take precedence.
- Maintain Hebcal coverage, retain validated local times and support date-specific overrides and CSV imports. Recurring KSYM retrieval remains permission-gated.
- Restore frozen observances after restart, pause calendar sync and restrict interaction during observance. Emergency recovery uses the existing parent PIN when configured or explicit confirmation otherwise.
- Back up the complete stopped profile before migration 002. Follow the [upgrade and rollback procedure](DEPLOYMENT.md#family-v110-upgrade-and-rollback). The upstream version remains 0.8.0.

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
