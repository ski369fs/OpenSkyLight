# Family release roadmap

Production runs `family-v1.2.0` from `b5a70ce4e8ac9d12646d31665681e2821969b962` as of 28 December 2026. See the [production record](DEPLOYMENT.md#production-record--family-v120) and [streamlined workflow](DEPLOYMENT.md#streamlined-workflow-for-small-features).

## family-v1.0.3 — Security and dependency maintenance

All five phases on `maintenance/dependency-security` are complete. The family confirmed desktop, physical Raspberry Pi and production functional acceptance. Both permanent branches fast-forwarded to the deployed source. The annotated family tag identifies that commit. Closeout was approved with the Linux smoke failure below still open.

Phase 1 audit snapshots before and after compatible lockfile updates from `ea3cd4d`. Both audits reported zero low and informational findings. Assess Electron as a deployed runtime even though npm classifies it as a development dependency.

| Audit | Critical | High | Moderate | Total |
| --- | --- | --- | --- | --- |
| Full | 5 → 3 | 24 → 14 | 19 → 17 | 48 → 34 |
| Production dependencies | 1 → 0 | 5 → 2 | 9 → 8 | 15 → 10 |

### Original five-phase plan

1. **Compatible patches.** Refresh both audits, trace affected dependency paths and compare upstream fixes. Prioritize cross-spawn and Vite patches within compatible ranges. Keep development servers on loopback. Review each lockfile change and rerun tests.
2. **Electron upgrade.** Select a supported release, review breaking changes and verify electron-vite and embedded Node compatibility. Rebuild native SQLite and verify startup, preload isolation, IPC and profile persistence on Windows and in the approved test container.
3. **Packaging and tests.** Review electron-builder upgrades to address tar. Upgrade Vitest and Tinypool together, check Electron-based test execution and verify packaging without publishing.
4. **Runtime dependencies.** Review Drizzle, Zod, WebSocket and remaining runtime findings. Exercise migrations on isolated data, settings compatibility, request validation and calendar behavior using fixtures or isolated test accounts.
5. **Deployment hardening.** Investigate Docker's `--no-sandbox` and `ELECTRON_DISABLE_SANDBOX` settings in isolation. Test whether sandboxing can be restored while preserving kiosk startup and noVNC. Review external URL handling and document any remaining exceptions and mitigations.

### Follow-up requirements

Phase 2B.2a and 2B.2b passed isolated Windows runtime and unsigned packaging checks. Phase 2B.3 uses Node 22.24.0, npm 11.21.3, Electron 45.8.2, node-abi 3.106.0 and better-sqlite3 13.2.0 with Drizzle 0.38.4. npm denies the SQLite installation script and Electron Builder 25.1.8 skips native rebuilds. Reassess this setting for every native dependency change. See [installation and rollback](DEPLOYMENT.md).

Windows automated verification passed in the maintenance workspace, including all 181 unit tests and 12 offline suites. The developer confirmed manual acceptance. Pinch limits now apply on each top-level document load. Physical kiosk acceptance was subsequently reported.

Phase 2B's full audit reported 3 critical, 12 high and 17 moderate findings. Production dependencies reported 0 critical, 2 high and 8 moderate.

- Phase 2C automated verification passed on Synology at `d5f8def132e4bb6152651f5ae3fc9dc7e1f46f3b`. The [Docker extraction workaround](DEPLOYMENT.md) and Xvfb restart fix passed offline cold startup and [three consecutive restarts](docker/phase2c-test.sh) with Electron 45.8.2 (ABI 150), native Linux better-sqlite3, SQLite 3.54.1, integrity and probe persistence. The final image also passed three disposable restarts.
- Phase 4 assessed safeStorage. Complete asynchronous migration before Electron 46. Test decryption of existing ciphertext with synthetic fixtures, handle unavailable Linux keyrings and prevent silent loss or weakening of credential protection.
- At each maintenance review and before release, check the [Electron schedule](https://releases.electronjs.org/schedule), record the deployed line's support expiry and plan upgrades in advance. The Electron 45 target has a tentative end date of 27 April 2027.

### Phase 3 approved

Vitest 4.1.12 removes Tinypool and supports the existing Vite 6.4.6. Electron Builder 26.18.0 updates the packaging chain to @electron/rebuild 4.2.1 and tar 7.5.24. Electron, better-sqlite3 and electron-vite remain unchanged. See [installation and verification](DEPLOYMENT.md).

Fresh npm audit snapshots on 25 December 2026 use the same advisory feed for both comparisons. Counts include packages affected through dependencies.

| Scope | Critical | High | Moderate | Total |
| --- | --- | --- | --- | --- |
| Full | 3 → 0 | 14 → 3 | 11 → 13 | 28 → 16 |
| Omit dev | 0 → 0 | 2 → 2 | 8 → 8 | 10 → 10 |

Keep tar on the build risk register. The [critical decompression issue](https://github.com/advisories/GHSA-23hp-3jrh-7fpw) is resolved, but high archive handling findings remain. Both app-builder-lib and node-gyp require tar 7. Use trusted build inputs and isolated runners. Recheck upstream support for patched tar before release without forcing a major override. Phase 4 subsequently addressed Drizzle and Zod.

### Phase 4 runtime updates approved

Phase 3 was approved at `5affdc0`. The remaining tar 7.5.24 build risk is provisionally accepted subject to trusted-network verification. Do not force tar 8 outside the parent packages' supported ranges.

Phase 4 pins Drizzle ORM 0.45.4, Zod 4.6.7 and fast-xml-parser 5.12.2. The companion returns controlled errors for malformed paths and oversized requests. No database migration or credential format change is required. See [Windows verification](DEPLOYMENT.md).

| Audit | Critical | High | Moderate | Total |
| --- | --- | --- | --- | --- |
| Full | 0 → 0 | 3 → 1 | 13 → 12 | 16 → 13 |
| Omit dev | 0 → 0 | 2 → 0 | 8 → 7 | 10 → 7 |

The runtime findings are moderate. Electron Updater pins semver below the range-parser fix. Google Calendar inherits the gaxios, rimraf, glob and minimatch chain. Track compatible upstream releases. Additional development findings are tar and the Builder packaging chain. Recheck before release.

Defer asynchronous safeStorage conversion to a dedicated compatibility change before Electron 46. Cover existing ciphertext, legacy fallback records, temporary keyring failures and rollback without losing stored secrets.

### Phase 5 deployed

Phase 4 was approved at `2f13105`. The [family-v1.0.3 release](CHANGELOG.md) restricts renderer navigation, popup creation, external protocols and IPC senders. Google sign-in uses its dedicated authorization endpoint. Screensaver and BirdNET image protocols have tighter input checks.

Windows passed 191 unit tests, 12 offline suites, 14 full suites, unsigned packaging and packaged smoke testing. The release audit matched Phase 4. The deployed startup and Docker layout retain root execution, disabled Chromium sandboxing and unauthenticated noVNC. Risk acceptance remains conditional on verified trusted-network isolation.

### Open verification and deferred maintenance

- Prioritize reachability tests from trusted and untrusted networks. Rehearse simultaneous NAS and Pi power-loss recovery. Backup comparison passed. A full restore and rollback rehearsal remains unconfirmed.
- Track tar 7.5.24 and the five moderate packaging findings, plus the seven moderate runtime findings listed in [deployment security](DEPLOYMENT.md). Review compatible upstream fixes without forced overrides.
- Trial non-root execution, sandboxing and runtime dependency reduction using disposable storage. Defer npm 12 migration and Windows signing. Review Electron support periodically and migrate safeStorage before Electron 46.
- After the pinch-zoom follow-up and separate implementation approval, start automatic Shabbat and Yom Tov mode from updated `development`. Preserve the existing upstream integration procedure in [AGENTS.md](AGENTS.md).

### Release acceptance checklist for future releases

- Record before-and-after results from `npm audit` and `npm audit --omit=dev`. Resolve every critical finding or obtain explicit acceptance of documented exposure, mitigation and follow-up. Review outstanding high risks and the Docker sandbox decision.
- Verify a supported Electron runtime, clean locked installation, type checks, build, the 181-test baseline and offline end-to-end tests. Repeat the [Windows acceptance checks](DEPLOYMENT.md) and verify existing records and settings survive upgrades.
- Verify test isolation before any deployment. Pass approved container, physical touchscreen, kiosk and companion regressions. Confirm backup and rollback readiness and obtain release approval.

## family-v1.0.4 — Pinch-zoom lifecycle correction

Completed and deployed. The correction skips transient documents and keeps dashboard errors visible. Hosted Windows and three consecutive Linux jobs verified lock completion at startup, recovery and reload. Manual CI is available and Linux offline failures block CI. See the [verification history](DEPLOYMENT.md#family-v104-verification-history).

The final revision passed Windows and Linux CI, Synology offline verification with three restarts, Portainer and physical touchscreen acceptance. Production data checks and automatic kiosk reconnection after a Pi reboot passed. The [security and recovery checks](#open-verification-and-deferred-maintenance) remain open.

## family-v1.1.0 — Automatic Shabbat and Yom Tov Mode

Completed and deployed. The [release revision](https://github.com/ski369fs/OpenSkyLight/actions/runs/52113174886) passed Windows and Linux CI. Synology verification and production migration 002 passed. Automatic activation requires explicit Settings opt-in. New and upgraded v1.0.4 profiles default to off.

Branch `feature/shabbat-mode` · [Phase 2 hosted verification](https://github.com/ski369fs/OpenSkyLight/actions/runs/52008350141) passed on Windows and Linux at `e01ca07182afe0eda09eb58747ee8525c0ba5448`.

### Phase 3 — Schedule administration

Use [the settings procedure](DEPLOYMENT.md#shabbat-schedule-preview) to validate a year explicitly, compare individual boundaries, review conflicts and preview CSV changes. Keep provider snapshots, grouped periods and date-specific edits separate from calendar events. Preserve validated KSYM times on failed retrieval and keep disputed exits blocked until resolved. Default to activation five minutes before entry and resume at the selected final exit (zero minutes after). Both margins remain configurable. Preserve saved values and frozen intervals.

[Phase 3 hosted CI](https://github.com/ski369fs/OpenSkyLight/actions/runs/52011111316) passed at `7ba8674ac85a9109fef7eb67a0ce90f2deabe9f7` on Windows and Linux, including 228 unit tests, all 13 offline suites and packaged smoke tests. The Windows dependency audit remains informational.

### Phase 4 — Isolated controller review

The main process evaluates grouped intervals before the first window opens in all profiles. [Recovery and service coordination](DEPLOYMENT.md#isolated-observance-controller) cover frozen boundaries, clock faults, administrative recovery and cached forecasts. Only disposable test profiles can simulate time.

[Phase 4 hosted CI](https://github.com/ski369fs/OpenSkyLight/actions/runs/52013305316) passed at `2ef6366d8f91e181e63c9d5af88470fe904ba8c6` on Windows and Linux. Each job passed 251 unit tests, all 13 offline suites and packaged smoke checks. A cold boot beyond the saved exit requires clock confirmation.

### Phase 5 — Local display review

The isolated [display preview](DEPLOYMENT.md#observance-display-preview) uses the main controller’s selected day, frozen exit and resume time. It supports bilingual greetings, static local artwork, dimming, input restrictions, notification and audio controls, cached forecasts and optional Open-Meteo updates. Review combined holidays and greeting changes across uninterrupted periods. Validate brightness and the deliberate parent recovery gesture on the physical touchscreen.

[Hosted clock verification](https://github.com/ski369fs/OpenSkyLight/actions/runs/52071843917) passed on Windows and Linux at `2ab3444b0cc126f1e5e5776d648d7fa95db48b0e`. The approved display inherits the dashboard format unless overridden. Later calendar maintenance changes require their own verification.

### Calendar maintenance

Reuse the controller wake-up, annual validation and provider cache for [isolated calendar maintenance](DEPLOYMENT.md#calendar-maintenance-acceptance). Keep automatic KSYM retrieval opt-in and independently permission-gated. Retain manual validation and independent boundary provenance. Recheck pending coverage after restart, resume or an outage without replaying every missed opportunity.

[Maintenance CI](https://github.com/ski369fs/OpenSkyLight/actions/runs/52077162341) passed on Windows and Linux at `5f7dc1483ae672ccbff96db9f47d0e536429bb39`. The owner confirmed [Synology acceptance](DEPLOYMENT.md#calendar-maintenance-acceptance) before the zero-minute exit default changed.

### Optional parent PIN

Automatic activation, calendar maintenance and normal restoration work with or without a parent PIN. Preserve the four-second upper-left gesture and ordinary restrictions in both cases. The main process requires the configured PIN twice or explicit confirmation when no PIN exists. Recovery does not change the PIN or open a parental unlock window. Settings, overrides and calendar imports retain the normal parental controls.

The owner waived the remaining manual acceptance checks for this release. Physical checks of both recovery paths and zero-minute restoration remain unverified on the final build. Full-year printed comparison including Yom Kippur, trusted clock and power-loss recovery, backup restoration rehearsal and network isolation remain open. Recurring KSYM requires separate permission.

### Calendar approval

Hebcal defines the Israeli observance dates. For each outer boundary independently, prefer a date-specific manual override, then validated KSYM data (including retained values), then Hebcal. The printed Modi'in community calendar is a validation reference only. Compare **every relevant entry in the full printed year** against Hebcal and Chabad and include KSYM where available. Record local date, observance, printed and provider entry/end times, provider settings, differences and resolutions. Include DST, Israel holidays and consecutive days. Keep the comparison records private. The owner approved making activation available by opt-in while this comparison remains incomplete.

Run `node scripts/compare-shabbat.mjs` offline for the [public comparison samples](tests/fixtures/shabbat/README.md). The provisional Modi'in profile uses GeoNames 282926, Asia/Jerusalem, Israel, 22 minutes before sunset, 33 minutes after sunset and no elevation adjustment. Warn on differences and quarantine suspicious or conflicting times. Never release on an unresolved exit conflict.

Keep recurring KSYM access disabled pending written clarification and separate approval. The scheduled opportunities are 72, 48, 24, 6 and 1 elapsed hours before the next entry, including weekday holidays. Stop on complete coverage, honor rate limits and Retry-After, and never poll during an active period or safety hold. No automatic OCR.

Support annual schedule imports with a preview, timezone and date checks, duplicate detection, coverage warnings and transactional replacement. Preserve the last valid schedule on failure. Keep manual overrides separate and give them precedence over imports and refreshes. Support configurable entry and exit adjustments. Never hardcode unverified candle-lighting or Havdalah offsets or apply adjustments twice.

### Operation and acceptance

- Persist schedules locally using Asia/Jerusalem and Israel observance rules. Warn in advance of coverage gaps and expiry. Offer manual activation and an administrative exit when verified times are unavailable. Never invent observance times.
- Resolve consecutive holy days as one uninterrupted interval. Keep touch suppression active through internal boundaries even when the greeting or date changes.
- Evaluate persisted intervals in Electron main at startup, resume and time changes. After power loss, restore active restrictions before exposing interactive controls, even offline. Test a full NAS and Pi restart during an active period.
- Show a dimmed, static candle scene, Shabbat Shalom or appropriate holiday greeting, current time, date, weekly Torah portion where applicable, end time, current weather and tomorrow's forecast.
- Default to live Open-Meteo weather during Shabbat and Yom Tov. Respect saved opt-outs. Prepare and retain a forecast before entry. Show a timestamp on cached fallback and indicate unavailable coverage. Calendar synchronization remains suspended.
- Make touch suppression configurable. Silence notifications, alarms and timers. Coordinate with kiosk sleep and screensaver behavior. Verify normal behavior returns only after final exit.
- Simulate entry, exit, overrides, offline restart, DST and consecutive Shabbat/Yom Tov transitions before rollout.

## family-v1.2.0 — Companion public URL and split DNS

Released from `feature/companion-connectivity`. The selected split DNS design uses one trusted HTTPS hostname through [COMPANION_PUBLIC_URL](DEPLOYMENT.md#companion-pairing-behind-a-reverse-proxy). Home DNS should resolve it to the local reverse proxy and public DNS to the remote access endpoint. Both must serve the same trusted instance and certificate hostname. Keep noVNC private.

The PWA uses origin-specific storage and relative RPC paths. Keeping the same scheme, hostname and port preserves the browser origin across networks. A phone moving from a legacy LAN URL may need to pair once at the new origin. DNS caching and existing connections can delay route changes. Split DNS alone cannot detect an unhealthy local proxy or guarantee immediate recovery.

### Companion acceptance

Phase 2 adds six-digit pairing inside the installed app. The owner confirmed that Safari paired by QR but the installed iPhone app opened unpaired on the previous build. Treat the two storage contexts separately. Use a fresh invitation for each. No changes to Cloudflare Access or DNS are required by this feature.

The owner verified Phase 1 on Synology at `d26ea7e4de542584530f67f900fc07de1620d092`, image `sha256:228549bde02dcc59ea878496ec586659301795a675387c4b214ad18ad4b024de`. Native SQLite, offline container startup and three consecutive restarts passed. Settings and the pairing dialog showed the HTTPS base, retained internal port 8420 and preserved the token fragment. The QR rendered. This evidence predates the release text and version changes.

On the deployed revision the owner confirmed six-digit pairing on a physical iPhone. The separate manual test deployment and additional backup database integrity check were intentionally skipped.

Outstanding physical and infrastructure checks

- Verify the released QR destination and fragment removal in Safari. Check extended pairing persistence in Safari and the installed app across repeated relaunches, phone restart and normal use. Verify edits, expiry, replay rejection, regeneration and revocation on the device without recording secrets.
- Verify local and public DNS routes independently. Switch Wi-Fi to cellular and back during reads and writes. Confirm the same instance, retained pairing, correct routing after cached connections expire and no duplicated or missing edits.
- Disconnect home internet while keeping the LAN available. Test local DNS, cold startup and authenticated operations. Separately test complete loss of connectivity and recovery. Offline container startup does not establish offline phone access.
- Test Cloudflare Access with authorized and unauthorized remote sessions, expiry, sign-in redirects and renewed access in Safari and the installed PWA. Verify no credential leakage, unintended unpairing or public noVNC route.
- Verify automatic certificate renewal and proxy reload, then check the renewed chain, hostname and continued iPhone access on both routes.

### Deferred application-level failover

The following requirements are retained for a future decision if split DNS proves insufficient. They were outside the v1.2.0 release.

Let the companion move between home Wi-Fi and cellular data without asking users to select a network. Before choosing an implementation, review the existing PWA architecture, iOS restrictions, browser origins, CORS, mixed content, local network permissions and service worker behavior.

- Allow a preferred local host and a remote HTTPS fallback in companion settings. Provide connection tests for each host and show Local, Remote, Connecting or Offline status. Preserve existing single-host configurations, pairing, authentication and companion functionality.
- Verify that both endpoints identify the same trusted OpenSkyLight instance before sending credentials or pending operations. Reject mismatched or unverified endpoints. Secure remote companion access while keeping the unauthenticated noVNC dashboard private.
- Prefer the local host when reachable. Switch automatically to the fallback when the primary is unreachable. Periodically retry the primary and switch back automatically when it recovers. Bound connection timeouts and use retry intervals with backoff.
- Prevent lost or duplicated operations across transitions, including when a write succeeds but its acknowledgement is lost.

Test on a physical iPhone over home Wi-Fi and cellular data. Switch networks in both directions during reads and writes. Verify status changes, recovery after both hosts are offline, automatic return to local service, rejection of an unrelated instance and exactly one application of each pending change.

## family-v1.3.0 — Keyboard and mouse improvements

Branch `feature/keyboard-mouse-improvements`. Extend [Osk.tsx](src/renderer/src/components/Osk.tsx) and react-simple-keyboard across dashboard fields. Use the focused native editor for caret, selection and physical typing. Keep dedicated PIN controls and native mobile keyboards separate.

- Offer English QWERTY, Hebrew, punctuation and numeric layouts with large keys. Preserve caret position while switching languages, support mixed RTL/LTR text and multiline entry, and keep the active control visible in dialogs and sheets.
- Use taps and clicks for automatic activation so translated VNC touch works without hardware detection. Keep Always and Off optional. Both browsers share the same Electron focus, text and tray. Allow manual dismissal without changing modes.
- Keep x11vnc's shared framebuffer cursor-free. Show a local pointer on desktop `vnc.html` and hide the cursor and toolbar on the Raspberry Pi `kiosk.html` page. Preserve the native Windows cursor, fullscreen and automatic reconnection without commands or extra containers.

### Deployed with positive owner feedback

Automatic mode needs a second tap on dialog autofocus. Corrected in family-v1.4.0. Individual checks remain unconfirmed. Follow the [keyboard and cursor checklist](DEPLOYMENT.md#keyboard-and-cursor-acceptance). Compare the same fields in local Electron and on the Pi. If activation differs, compare pointer, touch, mouse, click, focus and blur events and tray stacking without capturing input values. Verify both clients simultaneously, including after reconnect, and test PIN and phone input.

## family-v1.4.0 — Weather enhancements

Deployed from `feature/weather-improvements` with positive owner feedback on weather and keyboard behavior. Includes the v1.3.0 dialog autofocus correction.

Reuse [weatherService.ts](src/main/services/weatherService.ts), WeatherHeader, settings and existing icons. Keep Open-Meteo as the sole provider. No new dependency is needed. Verify Modi'in–Maccabim–Re'ut coordinates and Celsius in settings, including effects on sun-based themes.

- Show conditions, feels-like, highs, lows and precipitation where space permits. Tap for a 24-hour strip, seven-day range chart, humidity, wind and solar times. Preserve the existing Shabbat display and its independent live preference.
- Extend the ten-minute memory cache with a timestamped last successful response keyed by location and unit. Handle timeouts, network errors, HTTP failures and malformed responses. Show stale status or an unavailable state.
- Verify offline startup, restarts, recovery, location and unit changes. Match forecast dates in local time across midnight and DST so yesterday never appears as today.

## family-v1.5.0 — FamilyHub Recipes and single-finger scrolling

Deployed at `26a295c`. The owner accepted recipe sharing, scaling and keyboard responsiveness. **Known issue:** Single-finger scrolling does not work on the physical kitchen display despite passing synthetic gesture tests. The owner accepted the limitation. Defer investigation and correction beyond v1.6.0. See [acceptance and rollback](DEPLOYMENT.md#family-v150-production).

- All authenticated paired companions can submit recipes by default. Keep the existing local and remote HTTPS origin and Cloudflare Access protection. No separate sharing approval or shortcut list. Prefer opening a companion import page from the tested iPhone Shortcut with only the recipe URL. Require an explicit Send tap for externally supplied links. Never embed a companion bearer in a link or shortcut.
- Verify which browser or installed app receives the link, pairing storage, Access expiry and return from login on a physical iPhone. If needed, evaluate one-time setup from a paired companion for a submit-only credential tied to that pairing. Revocation or eviction must invalidate all derived access.
- Provide dashboard URL import, unread Inbox, permanent library, Recent, search, confirmed deletion and companion submission, status, browsing and kitchen open requests. Deduplicate retries and limit work. Queue safely and defer processing and presentation during observance and safety holds. Auto-open by default only when idle, preserving edits and existing or minimized sessions.
- Prefer Recipe JSON-LD, then microdata, then verified recipe cards. Preserve original Hebrew and English wording, order, groups, quantities, notes and metadata offline. Fall back to the original link for inaccessible, incomplete, ambiguous or conflicting recipes.
- Support a landscape cooking view with adjustable text, checkmarks, step navigation and independent scrolling. Keep temporary progress separate. Restore it on resume and restore ordinary screen policy on minimize or close.
- Scale clear leading quantities and serving counts offline at ½×, 1× (default), 2×, 3× or 4×. Always use original values, preserve uncertain amounts, warn about unchanged instruction quantities and retain the factor across minimize and resume.
- Keep QR handoff for original websites. Defer on-screen browsing to the v1.8.0 feasibility review.
- Scope single-finger scrolling to the kiosk. Verify both axes, taps, drag, sliders, calendar interactions, accidental-click prevention, recovery hold, reconnect, cursor and zoom behavior on hardware. Preserve desktop controls.

Protect backend fetching against SSRF. Permit only public HTTP(S) destinations. Reject credentials, local, private, link-local, reserved and other non-public addresses for IPv4 and IPv6. Validate DNS results and ensure the connection uses an approved address. Disable automatic redirects or repeat validation at every hop with a strict limit. Bound time, download size and decompressed size. Never execute page scripts or render untrusted HTML.

Verify blocked destinations and redirects, oversized responses, malformed metadata, link-only fallback, companion submission, RTL readability and offline reopening.

## family-v1.6.0 — Calendar management

Use phased review on `feature/calendar-management`. Keep the physical scrolling issue deferred. No live authorization, infrastructure changes, deployment or migration uploads without separate owner approval.

**Phase 1 complete and approved.** On Synology, application revision `54210dcd6afd` passed iPhone OAuth through Access, dashboard approval, selective two-way synchronization of FamilyHub Test, encrypted persistence, restart, same-account reconnect and revocation recovery. The owner ran acceptance revision `6746728d7249` against that image. All 29 tests in one file passed in 10.65 seconds. No disposable containers or volumes remained. The existing test and production services remained operational. See [Phase 1 acceptance](DEPLOYMENT.md#google-phase-1-acceptance).

The observed delay is expected with 60-second polling. Near-instant reconciliation remains in Phase 6. Keep uncertain remote mutations for Phase 3 reconciliation. Live Access session expiration, long-term authorization behavior, production migration and actual production backup restoration remain unverified.

**Phase 2 accepted by the owner at `e60160db2e7019a93170a031ae249f9743f39b3d`.** Hosted Windows and Linux passed. Both Synology candidates passed 74/74 disposable checks. The owner confirmed the test migration and live functionality including the compact calendar interface. Schema 5 preserves legacy preferences and audits ambiguous calendar and occurrence identities offline. Five-minute paginated metadata refresh complements the existing event poll. Dashboard administration uses a parent PIN only if configured. Calendar filters, local colors and default destination remain available without unlocking. Disabled calendars retain cached data and pending work. Re-enabling writes requires confirmation when paused. Google instance edits and deletions require a unique match by master and original date or instant. Preserve unresolved changes and uncertain acknowledgements across restart for Phase 3. See [isolated verification](DEPLOYMENT.md#google-phase-2-acceptance).

**Phase 3 accepted at `283e6fecf80a01ff85b101363aa8e37fcc7b21a3`.** The owner confirmed live synchronization. Manual offline recovery and concurrent edits were deferred with automated coverage passing. Schema 6 extends the existing outbox. Local changes and their intent commit together. Conditional mutations, stable insert IDs, authoritative instance lookups and read-back checks protect uncertain operations. Calendar details offer explicit review of supported conflicts. Unverifiable legacy changes, ambiguous identities, missing events and unresolved series remain protected. Complete incoming snapshots commit with their sync token. Two calendars can progress concurrently, with the 60-second poll retained. Prioritize kitchen editing and live updates (Phases 4 and 6) before advanced companion editing or household migration. See [Phase 3 acceptance and recovery](DEPLOYMENT.md#google-phase-3-acceptance-and-recovery).

**Phases 4 and 6 accepted on Synology at `5da7b3b1a36b59da433544783d6303a7c6e6207b`.** Hosted Windows passed 502/502 unit tests, Linux 503/503 and both passed 19/19 offline suites. Synology disposable checks passed 165/165. The owner verified schema 6 and key backups, migration to schema 7, integrity and foreign keys, continuing authorization, channel registration, renewal and delivery. The owner reported changes within seconds, successful creation, editing, “This and following” and automatic iPhone updates. This does not certify every manual edge case.

**family-v1.6.0 kitchen release candidate — Phases 1–4 and 6.** The Google storage notice distinguishes the configured encryption key from OS storage and failures. Camera and legacy storage warnings remain separate. No deployment yet. Schema 7 coordinates recurring edits and stores renewable watch channels. Restrict splits to verified simple daily or weekly series. Protect exceptions and block unsupported changes. Keep temporary duplicates visible as a recovery risk. Online organizer moves use Google’s move endpoint. The kitchen editor supports descriptions, event colors, multi-day times and explicit destinations. Dashboard and authenticated companion refresh use the same authoritative pulls. The companion receives only a refresh hint. An unset or unhealthy webhook listener retains polling. Complete the [production rehearsal and cutover gates](DEPLOYMENT.md#kitchen-production-rehearsal) before rollout. Advanced companion editing and internal calendar migration remain separate Phases 5 and 7. Single-finger scrolling remains deferred.

1. Single primary Google identity, least privilege, owner-approved desktop or protected HTTPS authorization, recoverable encrypted secrets and additive schema 4. Preserve existing bindings and pending work. See [Google setup](DEPLOYMENT.md#google-authorization).
2. Discover all calendar-list entries, including Google-hidden calendars. Disable new calendars by default. Preserve selections by provider ID. Refresh roles and metadata, enforce enablement and Allow editing from FamilyHub on the server for every read, write, move and pending operation. Google read-only always wins. Select a default enabled writable calendar. Event color takes precedence over local override, Google RGB and fallback. Use consistent high-contrast colors, filters and a legend.
3. Persistent SQLite outbox, idempotent operations, ETag conflicts with explicit resolution, safe paged incremental pulls and staged recovery on expired tokens. Coalesce requests, respect quota backoff and catch up after reconnect and legitimate observance exit.
4. Kitchen editor, descriptions, moves, all-day and multi-day events, time zones, safe recurrence scopes, status and refresh. Preserve attendees, reminders, exceptions, conference details and notification choices. Google manages calendars and sharing.
5. Companion month and agenda, authorized event CRUD, offline and pending status and authenticated invalidation stream. Explain that paired devices use the primary account's permissions within enabled calendars. No individual Google login or OAuth administration.
6. Dedicated webhook hostname and isolated listener (provisional port 8422). Keep companion Access unchanged. Validate tokens and resources, bound requests, renew overlapping list and enabled-event watches. Notifications trigger authenticated reconciliation only. Poll every five minutes when healthy and every 60 seconds when degraded. Discover metadata every five minutes. During observance or holds only acknowledge valid notifications and persist a pending flag. No Google traffic, mutations, sounds or client updates.
7. Preview local-to-Google migration and ICS replacement. Detect duplicates, confirm uploads and destructive actions separately, retain originals until verified. Never silently disable feeds.
8. Verify synthetic migration, restart, conflicts, restrictions and rollback, then approved live authorization, latency, Synology and physical device acceptance.

## family-v1.7.0 — Chores and tasks for multiple family members

Research only. Investigate assigning one chore or task to several people on the kiosk and companion.

- Compare shared completion by any assignee with individual completion by each member. Define how partial progress and undo appear.
- Determine how recurring occurrences reset progress and how reassignment affects history.
- Compare shared and individual rewards. Prevent duplicate awards on retries and define how undo affects balances.
- Evaluate additive, backward-compatible database changes. Verify existing single-person assignments, completion history and reward balances survive upgrades before selecting a design.

## family-v1.8.0 — Recipe favorites, unit conversions and timers

Proposed branch `feature/advanced-recipes`

- Evaluate original recipe website viewing only if secure browser isolation is feasible. The Docker dashboard disables Chromium sandboxing. Require a verified sandboxed browser with private display and storage, no shared application resources, public-only network access and a restricted pixel/input bridge. Verify full-screen touch scrolling, Back to Recipe, Minimize, Close, preserved cooking state and immediate shutdown on observance or safety hold. Retain QR handoff.

- Add favorites, categories, shopping-list transfer and meal planner linking. Support manual creation, edits and pasted recipes including ChatGPT text in Hebrew and English. Preserve original text.
- Support metric and US units. Leave ambiguous amounts unchanged and require valid density information for volume-to-weight conversions.
- Persist named timer end times. Verify accuracy across restarts and respect Shabbat suppression.
- Retain URL paste and review iPhone sharing compatibility after the initial Shortcuts rollout.

## Release checks

Every release follows the [deployment and regression checks](DEPLOYMENT.md).
