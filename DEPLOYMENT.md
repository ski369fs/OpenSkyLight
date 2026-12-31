# Family deployment and recovery

Keep actual addresses, host paths, credentials, pairing URLs and backup locations in private operational records. Placeholders below are descriptive. Never paste secrets into logs or public issues.

Optional `DEPLOYMENT.local.md` may hold private infrastructure details. Never commit it or put credentials, tokens or pairing links in it. Git ignores this file, but the Dockerfile copies the build context. Use a clean build context that excludes local notes.

## Google authorization

Calendar development is for isolated testing. Phase 1 used schema 4, Phase 2 used schema 5 and Phase 3 uses schema 6. No live authorization, Google Cloud configuration, Cloudflare changes, Synology testing or production upgrade until separately approved. Use a dedicated test profile, Google project, test account, protected test origin and key. Never put a live grant, key or production database into automated tests.

### Browser handoff regression checks

For every OAuth change, run `node scripts/e2e-google.mjs` after building, plus the Google authorization unit tests. The isolated Chromium window must load the actual HTTPS landing page through the test adapter and submit the native form to the local companion. Never supply Origin manually in the positive browser test. Verify fragment removal, browser-generated Origin, the 303 Google redirect, secure host-only cookie storage and rejection of the same POST on replay. Block Google traffic in automation. Unit tests cover absent, null and foreign origins and mocked callback completion.

Only the start HTML uses `Referrer-Policy: same-origin`. Forcing `no-referrer` there can cause a native POST to send `Origin: null`. Keep exact origin validation, no-referrer on other OAuth responses and plain-text completion and rejection pages. During approved live acceptance verify Safari and Chrome through Access, including the return to the same browser. Never export HAR files or log requests. Inspect only fixed `[google-oauth] rejected reason=` codes. For `origin_null` check the effective landing policy, for `host_mismatch` check host preservation, and for `browser_binding` check cookie continuity. For `already_bound` or `inactive` start a fresh invitation.

### Google Cloud setup after approval

1. Select the test project in Google Cloud Console. Under APIs & Services → Library, enable Google Calendar API. Use the standard no-cost tier.
2. Open Google Auth Platform → Branding, set the application name, owner support address, authorized domain and developer contact. Under Audience select External for personal Gmail accounts. Start in Testing with only the owner-approved test account under Test users.
3. Under Data Access request only `openid`, `email`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.events`. Do not grant full calendar administration. Revoke a previous broader grant separately only after checking which clients it affects.
4. Under Clients create a **Web application** for the isolated HTTPS origin. Register exactly `https://calendar-test.example.org/oauth/google/callback`, substituting the actual protected test origin. No fragment, query or trailing slash. An unrelated port or companion path prefix will fail. No JavaScript origin is needed for server-side code exchange.
5. For Windows desktop create a separate **Desktop app** client. Leave both Google environment variables unset. The system browser uses a temporary listener on 127.0.0.1 with a dynamic port. Keep the browser and app on the same machine. Windows credentials use Electron OS storage.
6. External Testing grants with calendar scopes normally expire after seven days. Before unattended operation review Google’s [personal-use exception](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification), warnings and account limits. After separate approval publish to In production and reconnect for a new grant. [Refresh tokens](https://developers.google.com/identity/protocols/oauth2) can still expire or be revoked.

### Synology web client and independent key

Merge these entries into the existing isolated service only after approval. Keep the existing config-test mount, noVNC isolation and unpublished companion port. The test tunnel or reverse proxy must reach the test companion service privately on its configured port, normally 8420. If it cannot, stop and review the test route first. Do not repoint the production hostname.

```yaml
environment:
  COMPANION_PUBLIC_URL: "https://calendar-test.example.org"
  OSL_GOOGLE_ORIGIN: "https://calendar-test.example.org"
  OSL_GOOGLE_KEY_FILE: "/run/secrets/familyhub-google.key"
volumes:
  - type: bind
    source: /private/test-secrets/familyhub-google.key
    target: /run/secrets/familyhub-google.key
    read_only: true
```

Provision a new independent key only for an empty, approved test installation. Use an existing private directory outside the source tree, build context and configuration volume. Run as the intended file owner. Never overwrite an existing key.

```sh
(
  set -euC
  umask 077
  key=/private/test-secrets/familyhub-google.key
  test ! -e "$key"
  openssl rand 32 > "$key"
  chmod 400 "$key"
  test "$(wc -c < "$key")" -eq 32
)
```

The file must contain exactly 32 raw random bytes, without a newline or base64 encoding. Deny group and other access and check NAS ACLs. Store an encrypted independent backup in a separate access-controlled vault. Record which backup and key belong together. Never include the key in Compose, source, environment values, screenshots, tickets or configuration archives.

Keep Cloudflare Access and tunnel JWT checks on the companion hostname. No anonymous exception, new public listener or webhook is needed. Preserve the original Host, Origin, query, cookies and HTTPS redirects on both remote and split-DNS paths. Do not log OAuth callback queries, cookies or request bodies. Disable proxy caching for `/oauth/google/*`. Verify a protected session in the browser first, then scan. An intervening login may lose the one-use URL fragment.

### Owner authorization and recovery

- Unlock the dashboard if a parent PIN is set. A PIN is optional. For web authorization, enable the companion server, then open Settings → Calendars. Enter the client ID and client secret only on the trusted dashboard. Use a private, trusted management connection. The dashboard's noVNC session must remain isolated.
- Select Connect Google account. For Synology, scan the QR or open the entire one-use link including its fragment in a trusted browser. Choose Continue to Google and approve the required scopes. Return to the dashboard within five minutes and check the verified email before approving. Cancel on unexpected identity. A paired companion bearer alone cannot administer OAuth.
- Reconnect preserves the Google subject and existing local bindings. A verified matching email can link a unique legacy row without a subject. Multiple legacy accounts remain paused until the owner selects an identity by signing in. Account replacement requires explicit confirmation. Previous calendars and queued work remain associated with their old account. Disconnect removes the active local token. Revoke provider access separately in Google Account → Security → Third-party connections.
- Active observance and safety holds cancel sign-in. Start a new transaction after exit. An expired or revoked grant requires reconnection. An unreadable key must never trigger automatic regeneration or plaintext fallback.
- Before upgrading stop writers, back up the complete schema 3 profile and verify integrity, foreign keys, record counts and file comparison on a copy. Keep the known working v1.5.0 image. Restore into an isolated offline copy first with the matching key mounted read-only. Verify decryption and matching identity before authorizing any network use. Legacy plaintext or incompatible keyring records require explicit secure reconnection. Protect historical backups accordingly.
- For rollback stop writers, preserve the schema 4 profile, key and pending operations separately, restore the complete matched schema 3 backup and prior image, then reconcile remote changes before allowing sync. Restoring SQLite cannot reverse Google mutations or revoke Google grants. Never edit user_version manually.

### Google Phase 1 acceptance

**Closed with owner approval.** The owner ran acceptance commit `6746728d7249dff0660d3561076b41f011a4f3e3` on Synology against the existing application image at `54210dcd6afd30d5276748a73342ed99847778a5`. The disposable suite passed 1/1 test files and 29/29 tests in 10.65 seconds. It verified synthetic schema 3 migration and rollback copies, credential restoration and key failures including Linux permissions, observance and safety holds, and pending-operation isolation across accounts. No disposable containers or volumes remained. The existing test container and production `openskylight:family-v1.5.0` remained operational.

At `54210dcd6afd30d5276748a73342ed99847778a5` the owner verified the Synology test build, iPhone QR handoff through Cloudflare Access, readable callback, dashboard identity confirmation, calendar discovery and selection of FamilyHub Test only. Two-way creation, editing and deletion worked, including synchronization after restart. The refresh BLOB (159 bytes) and decoded Base64 client secret (67 bytes) both had the FH1 prefix. Synchronization continued after approximately 99 minutes without another sign-in. This is operational evidence of renewal. No token exchange was captured. Same-account disconnect and reconnect, Google-side revocation, the expired-access message and recovery by reauthorization passed.

The observed delay is expected. The scheduler polls every 60 seconds and pushes pending changes before pulling. A running cycle, backoff, network interruption or observance can extend this interval. Near-instant notifications and reconciliation remain planned for Phase 6.

For historical Phase 1 reproduction only, from the clean acceptance revision in the separate test checkout run `bash docker/google-phase1-acceptance.sh`. It requires the local image `openskylight:family-v1.5.0-rc-54210dcd6afd` and checks its source revision. No rebuild, published ports, external network, existing profiles, credentials or host bind mounts are needed. Only the committed test suite is streamed into the disposable image layer. Fresh synthetic keys are created in an anonymous volume and mounted read-only for the tests. The harness removes its own containers and volume on exit. Check for leftovers after an uncatchable interruption using `docker volume ls --filter label=familyhub.phase1=disposable`. Verify ownership and use before any cleanup.

The disposable tests use mocked Google responses and simulate restart by reopening SQLite and recreating services. The live test-container restart was verified separately. Local cancellation cannot undo an operation already accepted by Google. Reconcile uncertain mutations and handle idempotent retries in Phase 3. Live Cloudflare Access session expiration, additional physical browser combinations, long-term authorization behavior, actual production migration and restoration of a production backup remain unverified. Do not disturb a working grant to perform these tests.

### Google Phase 2 acceptance

**Closed with owner approval.** The owner deployed and accepted `openskylight:family-v1.5.0-rc-e60160db2e70` in the isolated environment from revision `e60160db2e7019a93170a031ae249f9743f39b3d`. Hosted Windows and Linux passed. Both Phase 2 candidates passed 74/74 disposable Google checks. The owner reported successful schema 4 to 5 migration, SQLite integrity and foreign-key checks, one account retained, calendar records increasing from 10 to 30, all 43 events retained and zero pending changes before and after. Authorization was preserved and FamilyHub Test continued synchronizing. The owner accepted the compact interface and reported successful live functionality. Individual live edge cases below were not separately instrumented.

Use a clean Phase 2 revision and the separate test checkout. Run `bash docker/phase2c-test.sh build`, then `bash docker/phase2c-test.sh offline` and `bash docker/google-phase1-acceptance.sh`. The last command now checks the image against HEAD and runs both authorization and calendar-management suites inside that image, without network or household storage. Keep the existing isolated origin, companion authentication, Access policy and independently protected read-only key.

Before an approved upgrade, record the old image ID and stack, stop only test writers, copy all test configuration including SQLite sidecars to a new private directory and compare files. Check schema 4, integrity, foreign keys, account, binding and dirty counts on a disposable offline copy. Confirm access to the separately protected matching key backup. Never print tokens. After upgrade verify schema 5 and retained records on another stopped copy. Check the calendar list before editing. Migrated Google calendars need a successful discovery to verify roles. A failed refresh keeps the last complete snapshot. New calendars start off. Existing event colors arrive with event data, without resetting synchronization tokens.

Use only dedicated test calendars. Check hidden and shared entries, read-only roles, permission removal and restoration, display filters, overrides, writable default selection and disabled destinations on dashboard and phone. Verify both PIN modes on synthetic profiles. No companion can administer calendars. Check a moved occurrence and an all-day series across time zones. Confirm blocked counts persist after restart. Resume writes only after reviewing the account and calendar. It cannot clear event identity, cancellation or uncertain mutation blocks.

Rollback requires stopping test writers, retaining the upgraded profile separately and restoring the whole verified pre-upgrade profile with the prior image and matched key. Never run the schema 4 image against schema 5 data. Check the restored copy offline and reconcile Google-side changes before reconnecting. Production migration remains outstanding.

### Google Phase 3 acceptance and recovery

Use a separate clean checkout at the approved revision. Build once with `bash docker/phase2c-test.sh build`. Run `bash docker/phase2c-test.sh offline` for a clean schema 6 profile and three restarts. Run `bash docker/google-phase1-acceptance.sh` for the authorization, calendar management and synchronization reliability suites with synthetic keys, isolated SQLite and mocked Google transport. The existing test stack and its key are not used by these checks.

Before a separately approved upgrade, record the test image digest, revision, stack and mounts. Confirm the protected read-only key has a separate verified backup. Stop only the test stack. Copy the entire stopped test configuration with all SQLite sidecars to a fresh private directory and compare every file. On a disposable copy check user_version 5, integrity, foreign keys, account and calendar counts, pending changes and outstanding conflicts. Avoid upgrading with unreviewed pending changes. Do not disclose calendar contents, credentials or key material.

Schema 6 adds identity, version, retry and conflict columns to sync_outbox and calendar retry fields. It retains legacy queue payloads and preserves unverified Google dirty rows with unknown intent for review. Migration makes no Google requests. Maintain the same test origin, protected Access policy, key and storage. Change only the test image. Verify schema 6, integrity, foreign keys, prior counts, grant and preferences on an isolated stopped copy. No additional OAuth scopes or environment variables are required.

Check only dedicated synthetic events on the test calendar. Verify offline edits across restart, reconnection with exactly one copy, conditional deletes, disjoint edits, same-field conflicts and permission downgrades. In Calendars expand the affected row. Review both versions of supported individual events. Choose Keep Google version or Apply my changes only after checking the calendar. A local deletion requires an explicit delete choice. The worker checks Google again. A changed version requires another review. Calendar write resumption cannot resolve an event conflict. Uncertain acknowledgements require authoritative read-back. Ambiguous legacy work, missing events and unsupported recurring conflicts remain blocked. Do not clear flags, replay SQL or recreate an event to force reconciliation.

Polling remains at 60 seconds. Expired tokens trigger a complete staged read. The previous cache and cursor remain in place on failure. Large calendars can take longer and consume more memory during staging. Backoff, observance and safety holds can delay work. Check that queued changes survive legitimate exit and restart. Test loss of connectivity only in isolation. Do not interrupt the NAS.

For rollback stop test writers, retain the schema 6 profile and operation history separately, and restore the complete verified schema 5 backup, previous Phase 2 image and original matched key. Verify the restored copy offline. Compare any changes made since backup with actual Google events before enabling network access. Restoring a profile cannot undo remote mutations or safely reconstruct later local edits. Never run an older binary against schema 6 or manually decrease user_version.

Phase 3 was accepted at `283e6fecf80a01ff85b101363aa8e37fcc7b21a3` with `openskylight:family-v1.5.0-rc-283e6fecf80a`. Hosted Windows passed 486/486 unit tests, Linux 487/487 and offline E2E 19/19. Synology disposable acceptance passed 109/109. Pre-migration database integrity and the encryption key backup were verified. The actual test profile upgraded from schema 5 to 6 with SQLite integrity OK and no foreign-key errors. The owner confirmed live functionality and synchronization. Manual offline recovery and concurrent-edit conflict checks were intentionally deferred. Their automated regressions passed. Production migration remains pending.

Subsequent synthetic restart tests exposed independent processing of the two writes for a Google “this and following” edit. Avoid these edits on schema 6. Before upgrading a schema 6 profile, retain the complete database and outbox history and check for partial splits. Do not infer relationships from timestamps, retry ambiguous writes or delete apparent duplicates automatically.

### Kitchen calendar and live updates

Schema 7 adds watch metadata, a conservative series eligibility flag and outbox coordination and dependency fields. Existing migration definitions stay intact. No Google requests run in the migration. Existing series require fresh authoritative metadata for splitting. The migration holds unresolved legacy recurring inserts and changes to an existing rule for review. This can include legitimate independent edits. Completed history and ambiguous single-event inserts cannot reliably identify a historical split. No jobs are paired by name or date. Check pre-existing operations before allowing network access.

**Recovery.** In Calendar Management inspect pending and blocked counts, status and calendar details. The two legs of a split remain protected from ordinary writes and pruning. The worker checks the original and scans for exceptions before insertion and again before the conditional cap. It reads back both series after writes. A stable replacement ID and private operation marker allow restart recovery. If both series appear, do not repeat the edit or delete either automatically. Let retries run after connectivity returns. If held, compare both calendars and original dates, exceptions and versions with Google. Recheck in details performs verification only. Unsupported differences, rejected writes or uncertain moves require manual review with a preserved backup. Do not clear flags, remove outbox rows or force a local version. Google has no atomic split. A remote change between checks is still possible.

**Isolated verification.** From a clean committed test checkout run `bash docker/phase2c-test.sh build`, verify its revision label, then run `bash docker/phase2c-test.sh offline` and `bash docker/google-phase1-acceptance.sh`. The latter uses a disposable volume, generated keys, loopback and mocked transport. Never attach an existing profile to these checks. Use the same verified image for later isolated acceptance. Keep Watchtower off and ports private. Before upgrading a persistent test profile follow the backup procedure below with test-only storage and the test key. The production rehearsal helper specifically requires schema 3.

**Accepted test evidence.** The owner accepted `5da7b3b1a36b59da433544783d6303a7c6e6207b` in `openskylight:family-v1.5.0-rc-5da7b3b1a36b`. Windows passed 502/502 unit tests, Linux 503/503 and both 19/19 offline suites. Synology passed 165/165 disposable checks. The owner verified schema 6 and encryption key backups, the persistent upgrade to 7, SQLite integrity, foreign keys and continued Google authorization. Unauthorized notifications returned 403 and root and RPC paths returned 404. Both watches registered, renewed and confirmed delivery. The owner observed updates within seconds, successful kitchen creation, editing, “This and following” and iPhone refresh. Manual outage, conflict, move, long-term authorization and every exceptional recurrence case have not all been confirmed.

**Accepted host-network tunnel topology.** For host-network cloudflared use the service mapping `127.0.0.1:8422:8422` on exactly one stack and origin `http://127.0.0.1:8422`. Use a dedicated hostname, anchored path `^/webhooks/google-calendar$`, no interactive Access for this route and 404 catch-all. Never relax the companion policies. The private runbook contains the accepted rule expressions. Google notifications were initially blocked by both bot and country rules even though registration succeeded. Each rule now excludes only the conjunction of the exact hook hostname, exact callback path, POST and Google ASN 15169. These narrow exceptions leave application authentication mandatory. User agent and geolocation are not authentication. Confirm delivery as well as registration. On [Docker before 28](https://docs.docker.com/engine/network/port-publishing/) localhost publishing alone cannot establish isolation from other hosts on the same layer-2 segment. Verify independent filtering before cutover.

**Alternative private-network topology.** Use a dedicated HTTPS hostname separate from the companion and OAuth origins. Set `OSL_GOOGLE_WEBHOOK_ORIGIN=https://hooks.example.org` without a path. Use separate hostnames for simultaneous test and production listeners. For a single host-network endpoint follow the handover below instead. For a private-network tunnel connect cloudflared to the same private Docker network. Do not publish 8422 or route to noVNC or the companion. Preserve the public Host. Place these rules before any wildcard in the existing tunnel, retaining its other routes and final catch-all.

```yaml
- hostname: hooks.example.org
  path: ^/webhooks/google-calendar$
  service: http://dashboard-test:8422
- hostname: hooks.example.org
  service: http_status:404
```

Only the exact POST path may be non-interactive. Reject other paths and methods at the edge. If Access covers the hostname, exempt only the callback on this dedicated host. Keep the companion Access policy unchanged. Avoid challenges, header logging and caching on the callback. Verify TLS, DNS, Host forwarding, rejection of invalid probes and Google delivery before relying on the listener. The application accepts empty requests with matching token digest, channel, account, binding and resource. It ignores supplied resource URLs. Local retirement invalidates old channel IDs and lets remote leases expire. A protected authenticated streaming fetch carries refresh hints on the companion origin. Keep the normal polling fallback.

**Acceptance before production.** Exercise live list discovery, external changes in both directions, latency and renewal overlap, role revocation, disabled calendars, offline retry, concurrent edits, a safe series split, an unsupported split, a guest-free move, household assignments, restart, holds and exit catch-up. Test both display sizes, physical keyboard and touchscreen, paired phone reconnect, revocation and Access expiration. Aim for 2–10 seconds under normal delivery. Check 60-second degraded polling and five-minute healthy safety polling. Measure memory, CPU and queue growth during a representative large sync. Pull pages are staged in memory. Exception scans stop at 40 pages of 2,500 events. Keep completed history until a reviewed backup and retention policy exists. Never prune incomplete groups, uncertain jobs or blocked records.

**Backup and rollback.** Before production, independently provision the production key and OAuth web client with the approved HTTPS callback. Rehearse restoration on isolated copies first. Record the running image ID and stack. Stop writers, copy the entire matching profile including SQLite sidecars, verify file comparison, integrity and foreign keys and secure the matching key separately. Preserve household and queue counts. Test the upgrade and rollback offline, including the actual starting schema. Compare IDs, assignments, bindings, pending work and unrelated data. For rollback stop the candidate and preserve its profile separately. Restore the old image, exact pre-upgrade profile and matching key together. Reconcile intervening remote changes before reconnecting. Never downgrade user_version or reuse the migrated profile with the previous image.

Review network isolation, existing root and sandbox exceptions and dependency advisories before release. The preparation audit found one high build finding (tar) and nine moderate findings overall, including four runtime findings (electron-updater, glob, minimatch and semver). Use trusted build inputs and review updater exposure. Dependency remediation, history pruning policy, advanced phone editing and migration of household events are separate decisions. Do not upload local events automatically.

## family-v1.5.0 production

The owner confirmed production at `26a295c60d0ecc6ab5ea26fe7bbfa5fed925dffd`. Verified Synology candidate image ID `sha256:0f1af2d63b4dae8499e3871c32110fb94066e3173917d82d8204a1d093e10c78`.

- [Hosted Windows and Linux CI](https://github.com/ski369fs/OpenSkyLight/actions/runs/52611402511) passed with 380 unit tests and 17 offline suites. The Synology build, disposable offline verification, three restarts and pre-upgrade backup file comparison passed.
- Production events, tasks and settings are intact. The owner verified recipe sharing and ingredient scaling. Keyboard responsiveness is good and stuck keys appear resolved.
- Single-finger scrolling failed on the kitchen hardware. The owner accepted this limitation and deferred investigation beyond v1.6.0.
- Production schema 3 integrity and the rollback image tag remain independently unconfirmed. Verify both before relying on rollback. Keep the pre-upgrade backup location private. The procedures below are checklists, not evidence of additional completed tests.

### Phone sharing

Use a synthetic paired companion on an isolated test origin first. Do not test an unfinished version through production routing. A LAN-only HTTP test can verify pairing and submission on a trusted network. Use HTTPS for remote and installed-app acceptance. Keep the existing split DNS, Access application, audience validation and reverse proxy. No new service tokens, Access exclusions or published ports are required. Never expose noVNC remotely.

1. Duplicate the working iOS Shortcut. Accept URLs and Text from the Share Sheet, then use Get URLs from Shortcut Input. Choose one item if more than one URL is present.
2. URL Encode that single URL once. In a Text action enter the companion origin followed by `/recipes/import#url=` and insert the URL Encoded Text variable immediately after the equals sign. Use Open URLs on the resulting text. Never put a pairing secret, bearer or Access token in the Shortcut.
3. Share a public recipe from Chrome. Check the Browser or Home Screen app label and the paired status. Pair the receiving browser once using the existing six-digit flow if needed. Check the destination and tap Send to FamilyHub. Confirm an acknowledgement and a single Inbox entry. The browser displays the result. The Shortcut does not store a credential.
4. Repeat after closing and reopening, over Wi-Fi and cellular, after Access expiry and after a network transition. If the login redirect loses the incoming link, share again after login. Check that revocation blocks further submissions. Never use private or signed URLs. Original URLs, including query parameters, are saved locally and visible to paired devices.

### Recipe sharing and retry

The owner confirmed iPhone Shortcut transfer, browser pairing, submission and Inbox delivery. After a retrieval failure, close the link-only view and choose Retry import in All Recipes, or open the saved item on the phone and retry. Resubmitting the same URL also retries failed or link-only imports. Pending and successful entries remain deduplicated. Check main-process [recipes] messages for the stage, HTTP status or sanitized error code. For TLS errors check the system clock and trusted certificate chain. Never turn certificate verification off. Respect access denials. Review the source on a phone when extraction remains ambiguous.

### Import and cooking checks

The main process fetches public HTTP(S) on standard ports only. It checks every DNS answer and redirect and connects to a validated address. Up to three redirects, 15 seconds per import, 2 MiB UTF-8 HTML, 1 MiB optional JPEG, PNG or WebP. Wire and decoded limits apply independently to identity, gzip, Brotli and deflate. Windows recipe HTTPS uses the system trust store alongside Node defaults with certificate checks enabled. Two workers share a 25-item queue. The companion limits recipe mutations to 10 per pairing and 30 globally each minute. No live third-party page runs inside Electron. A QR handoff and original URL are available when the source is inaccessible or extraction is uncertain. Do not assume a site publishes accurate metadata. Compare cooking-critical information with the original.

Verify Hebrew and English, groups, temperatures, notes, link-only fallback and duplicate submissions. Confirm idle opening and opt-out, editing protection, minimized progress, independent scrolling, text sizing, sleep restoration, deletion and offline reopening. Active cooking progress is temporary. Active observance and safety holds block recipe RPCs. Existing imports pause and resume later. Retry new submissions after the hold ends.

The kiosk adapter maps a swipe to wheel input and a stationary hold followed by movement to dragging. Test vertical and horizontal swipes, taps without accidental clicks, calendar, home-grid editing, sliders, four-second recovery hold, disabled pinch, fullscreen, reconnect and both cursors simultaneously. Check physical screen wake behavior separately from application sleep. Automated canvas tests simulate the transport and cannot certify a physical Pi.

### Kiosk input acceptance

- Use the existing kiosk page and desktop viewer simultaneously. Reload the kiosk page after upgrading. Rapidly type repeated letters in a new list and calendar dialog. Check Hebrew, numbers, selection replacement and physical typing. Hold Z and Backspace separately for two seconds. Each on-screen press should edit once. Dismiss during a hold and confirm the next field receives no stray edits.
- Taps send down and up on release. A stationary 380 ms hold begins a drag. An idle drag times out after 15 seconds. Check scroll cancellation and the four-second upper-left recovery gesture. Interrupt a drag by switching tabs and disconnecting. Verify reconnection and a clean next tap. Repeat after disconnecting the last client while holding Shift. The x11vnc disconnect hook uses the image's Python and XTest libraries only when no viewer remains. A hard disconnect with another viewer connected cannot safely clear shared keys globally. Check the remaining desktop client and release any held modifier there.
- Keep the 1920×1080 display and existing quality, compression and x11vnc refresh settings for the baseline. Compare 40 taps on the same field and page before and after. Record missed or duplicate edits and measure finger-to-visible-character delay with video. Sample the test container with Docker stats and observe Pi browser CPU and memory at idle and while typing. Local Electron event timings exclude touch duration, VNC transport, display refresh and the Pi.

### Upgrade and rollback

1. Build once from the exact approved revision using `bash docker/phase2c-test.sh build`. Record the image ID and revision label. Run `bash docker/phase2c-test.sh offline` against that same image. Verify schema 3, SQLite checks, both noVNC pages and three restarts. Use isolated test storage only.
2. Before any approved production change, record the running v1.4.0 image ID and private stack, stop writers and copy the entire configuration with ownership, hidden files, SQLite sidecars and encryption material. Compare the files. Check integrity, foreign keys and schema 2 on a disposable copy. Keep the verified backup untouched.
3. With approval promote the tested image by ID through Portainer, preserving mounts and networking. Verify schema 3, recipe_details, recipe_imports, integrity, foreign keys, existing recipes and meal references. Check calendar, weather, keyboard, pairing and Shabbat behavior. Complete the focused physical checks above.
4. For rollback stop writers, preserve the schema 3 profile separately, reconcile new writes with the owner, restore the complete matching schema 2 backup into an empty profile and restore the recorded v1.4.0 image and stack. Never lower user_version manually. Recheck integrity, foreign keys, records and kiosk startup.

## Production record — family-v1.4.0

The owner confirmed weather and keyboard improvements are working in production. Image `openskylight:family-v1.4.0-rc-4f68c8836664` uses revision `4f68c883666498a2c5b77dd36e0574e527e48f4d`. Image digest unavailable. Individual checks below remain unconfirmed.

### Follow-up checks

Keep the existing stack and profile. No new service, migration or environment variable is required. Verify city, units, 12/24-hour format, local sunrise and sunset, overnight forecasts, touch scrolling and desktop arrows. Confirm new lists and events open the Automatic keyboard without a second tap and Done and physical typing dismiss it. Check Always, Off and observance restrictions.

Open-Meteo refreshes every ten minutes. The dashboard retains its last successful response in internal settings for matching coordinates and units. Disconnect a test client from the provider at the application host, verify Cached after a failed refresh and restart, then reconnect and verify recovery. After 24 hours an expired reading is unavailable. Verify the independent frozen observance forecast and live preference.

## Production record — family-v1.3.0

The owner confirmed the keyboard and mouse improvements work well in production. Image `openskylight:family-v1.3.0-rc-37b19ec1c596` uses revision `37b19ec1c5960f4e9ca80be56e2bd8e75aebe70c`. Image ID unavailable. Individual checklist results remain unconfirmed. In Automatic mode, tap an autofocused dialog input again to open the keyboard pending the v1.4.0 correction.

## Production record — family-v1.2.0

On 28 December 2026 the owner confirmed successful Synology deployment and six-digit companion pairing on a physical iPhone.

- Deployed source and annotated family tag target `b5a70ce4e8ac9d12646d31665681e2821969b962`.
- Running Docker tag `openskylight:family-v1.2.0-rc-b5a70ce4e8ac`, image ID `sha256:99ab60fd8940aa865d826dc60594fdf0d1e546b22723b729f65f88e0a6393097`. The deployed image retained its candidate name.
- [Windows and Linux CI](https://github.com/ski369fs/OpenSkyLight/actions/runs/52306643457) each passed 306 unit tests, 13 offline suites, type checking, builds, packaging and packaged smoke tests. The informational production audit reported seven moderate findings.
- The owner confirmed the Synology build, native SQLite compatibility, offline startup and three consecutive disposable container restarts. Schema 2 is unchanged.
- The owner **intentionally skipped** the separate manual test deployment and additional backup database integrity check. Disposable checks do not verify backup integrity or restoration.
- [Outstanding acceptance](ROADMAP.md#companion-acceptance) includes extended pairing persistence, Wi-Fi and cellular transitions, internet outage recovery, Cloudflare Access session expiration and automatic certificate renewal.

## family-v1.1.0 upgrade and rollback

Local Windows release preparation passed type checking, 282 unit tests including schema-1 upgrade and recovery, both builds and all 13 offline suites. The unsigned unpacked Windows smoke test used the installed Electron distribution and verified default-off behavior, explicit activation on the real clock and a frozen restart with a simulated clock rejected. Live news passed. Live weather passed after retrying with `NODE_USE_SYSTEM_CA=1` for a local certificate-chain failure. Keep TLS verification enabled.

On 27 December 2026 the owner confirmed successful Synology deployment of `be0ff96729c48560d0ce9024ff7b4920084978d8`. [Hosted CI](https://github.com/ski369fs/OpenSkyLight/actions/runs/52113174886) passed on Windows and Linux with 282 unit tests, 13 offline suites, builds, packaging and packaged opt-in, restart and simulated-clock rejection checks. The informational production audit reported seven moderate findings.

- Production image `openskylight:family-v1.1.0` has ID `sha256:e28f6c393b653a875c26a3268e425f0e98f416ac90edb6dcdb486c32a1531d8b`. The owner confirmed normal operation and zero production container restarts. Native SQLite, offline startup and three restarts passed in disposable verification.
- The pre-upgrade configuration backup and database integrity were verified. Production migration from schema 1 to 2 succeeded. Integrity returned `ok`, foreign key checks found no violations and all three Shabbat tables were present.
- Use `openskylight:rollback-v1.0.4` only with the matching verified pre-migration configuration backup. Keep its location in private operations records. The rollback procedure has not been rehearsed.

The owner waived remaining manual acceptance for this release. Pending physical checks, including both recovery paths, kiosk behavior and zero-minute exit on the final image, have no new pass result. Full-year printed validation, trusted clock and simultaneous power-loss recovery, network isolation verification and a restore rehearsal remain deferred. Live recurring KSYM is still blocked.

### Upgrade and recovery procedure

1. Before an approved upgrade, verify the exact candidate image and revision on isolated storage. Retain the previous image ID and private stack settings. Stop the old service in Portainer and confirm no writers. Copy the **entire** profile, including hidden files, keys and SQLite WAL/SHM files if present, preserving permissions. Compare files and protect the original backup from writes.
2. On a separate offline working copy check `PRAGMA user_version` (1), `PRAGMA integrity_check` (ok) and `PRAGMA foreign_key_check` (no rows). Verify migration on an isolated copy. Stop if verification fails. First launch applies migration 002 transactionally even with automatic mode off.
3. Use only the tested image, existing persistent mount and ordinary kiosk arguments. Remove preview/test variables. Check schema version 2, all three new tables, integrity, foreign keys, existing records, settings and restart persistence. Keep writers separate. A fresh or v1.0.4 profile starts with automatic mode off. Review any prior test profile before reuse because a saved opt-in takes effect immediately.
4. To opt in, check system time, location, schedule coverage and disputed exits first. In Settings → Shabbat & Yom Tov → Location, providers & timing select **Automatic Shabbat and Yom Tov mode** and save. Saving during a covered period can activate restrictions immediately. Recovery instructions follow below.
5. **Rollback requires matching data.** Stop the candidate and preserve its complete profile for investigation. Obtain approval to reconcile or lose post-backup writes. Restore a verified pre-upgrade copy into an empty directory with original permissions. Restore the previous stack and family-v1.0.4 image against this schema-1 profile only. Never lower user_version or attach the old build to migrated data. Repeat integrity, data, kiosk and restart checks.

## Shabbat schedule preview

Migration 002 adds `shabbat_publications`, `shabbat_periods` and `shabbat_overrides` without rewriting migration 001 or existing event records. For rollback, use a separate copy of the pre-migration profile with the earlier build. A schedule CSV cannot restore the database or provider history.

1. Open Settings → Shabbat & Yom Tov. Save the GeoNames ID, IANA timezone and region before validation. Changing location, timezone, calendar region or Hebcal calculations selects a separate schedule and override set. Returning to the original profile restores its data. Published times stay separate from the preview margins.
2. Choose the Gregorian **entry year** and select Validate Hebcal. Check coverage, timestamps and warnings. Times use the selected zone. Retrieval timestamps use UTC. Calendar structure and calculated times are adapted from [Hebcal](https://www.hebcal.com/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
3. For Modi’in only, choose Prefer KSYM and save. Use Check next KSYM only if permitted, within seven days of entry. Automatic KSYM retrieval defaults off and saving the preference cannot authorize requests. Disabling checks retains accepted values. Review disputed exits individually. Reset removes only the chosen override and can expose a previous hold.
4. Export the year after resolving held boundaries. The CSV uses `entry_date,entry_time,exit_date,exit_time`, ISO Gregorian dates and local 24-hour evening times from 12:00 through 23:59. Keep one row per continuous observance, including consecutive holy days. A subset is allowed. Omit unchanged rows if desired. Use plain UTF-8 CSV without quotes, up to 16 KiB.
5. Select the file, review changed times and protected overrides, then apply. Changed times become imported overrides. Explicit replacement applies to both manual and imported overrides. A stale preview must be repeated. Keep exported schedules private.

After building, run `npm run e2e:offline` for all 14 suites including the isolated fixture-based Shabbat test. Run `node scripts/e2e-shabbat.mjs` to repeat it alone. The test uses a temporary profile and save path, restarts Electron and writes review screenshots to ignored `shots/`. The Docker verification helper expects schema version 2 for this branch. Keep using the matching helper from each released revision for older images.

## Calendar maintenance acceptance

The owner reported successful Synology testing of automatic calendar retrieval, preference persistence, automatic activation, interaction restrictions, restart recovery, continuous Shavuot-to-Shabbat transition and automatic dashboard restoration. These results predate the new zero-minute exit default. Live recurring KSYM retrieval and simultaneous power-loss recovery remain unverified.

The [KSYM schedule](https://ksym.org.il/en/zmanim) is outside the paths excluded by [robots.txt](https://ksym.org.il/robots.txt). The [site terms](https://ksym.org.il/he/תנאי-שימוש) restrict copying. Obtain written clarification covering automated reads, local retention and frequency before reviewing the separate main-process permission gate. No settings toggle or environment variable grants that permission.

1. Use the isolated profile below, real local time and synthetic data. With automatic mode requested, confirm missing Hebcal entry years are populated at startup or the next controller check. Expect next-year preparation within 45 days of January 1 and a previous-year check during the first three January days. A validated annual import is transactional. Restart and confirm no repeat annual request for covered years. Simulated-time previews skip scheduled retrieval.
2. Confirm the KSYM permission notice, last successful retrieval and per-boundary sources. Use mocked transport only to exercise the five opportunities, weekday holidays, late startup, partial coverage, conditional requests, HTTP 304 and 429, and offline recovery. Run `npm test -- tests/unit/shabbatMaintenance.test.ts`. On complete local or overridden coverage there should be no further scheduled KSYM request for that interval.
3. Private settings under `internal.shabbat.retrieval.v1.` persist attempts, validators, freshness and cooldowns. Requests time out after ten seconds. Allow one delayed retry for transient KSYM failures per opportunity, with at least 15 minutes between scheduled attempts. HTTP 429 blocks the provider for at least an hour and longer Retry-After values take precedence. Verify that failed reads retain accepted times and earlier conflicting exits stay blocked.
4. Confirm active and held intervals cancel in-flight calendar reads and prevent new ones. Verify continuous restrictions through a multi-day period and independent live or cached weather. Leave live recurring KSYM acceptance pending until separately approved.

## Isolated observance controller

Run `node scripts/e2e-shabbat.mjs` after building for synthetic recovery, reload, boundary, resume, provider and PIN checks. Never use a real profile. Simulated time requires an unpackaged, non-kiosk process with `OSL_OBSERVANCE_TEST=1`, an explicit `OSL_OBSERVANCE_PREVIEW_AT` and a real `OSL_USER_DATA` directory named `osl-shabbat-` followed by letters or digits directly under the system temporary directory. Packaged and kiosk launches ignore this clock. Never add test flags to production or the standard development task.

The saved automatic preference controls entry. A parent PIN is optional. Automatic calendar maintenance, entry and restoration do not require an unlocked session. The main process reads local schedules on startup, rechecks on resume and targets the next effective boundary with a 30-second maximum recheck interval. Margins apply once. A missing schedule reports uncovered. An unresolved exit at entry holds indefinitely. A frozen interval survives preference changes, missing provider data and restarts.

New profiles and missing preferences default to **5 minutes before entry** and **0 minutes after exit**. In Settings → Shabbat & Yom Tov → Location, providers & timing, both margins accept 0–120 minutes. Existing profiles keep saved values, including the earlier five-minute exit margin. To resume at the selected published ending, set Resume after exit to 0 and save before entry. This does not change the provider’s ending calculation.

For acceptance, verify both defaults on a fresh profile and verify saved values after restarting an existing profile. With a zero exit margin and a trusted clock, verify continuous restrictions through internal transitions and dashboard restoration at the selected final ending. For example, a selected 20:19 exit resumes at 20:19 with zero or 20:24 with five minutes. Start the test before the applicable exit and keep the app running across it. Changing a margin during an active interval affects future intervals only. A cold boot across the frozen exit still requires clock confirmation.

The existing SQLite settings table holds private controller and weather records under `internal.observance.v1` and `internal.observance.weather.v1`. These records need no further migration beyond 002. A clock outside 2025–2100, a rollback beyond the saved checkpoint tolerance or wall time diverging from elapsed time by more than one minute triggers a hold. A restart cannot prove that a plausible wall clock is correct. Verify time synchronization and real power-loss behavior before release.

If a cold boot appears to have crossed the frozen exit, the controller holds for clock confirmation. Verify the local date, timezone and authoritative exit before recovery. Hold the upper-left corner of the display for four seconds without moving outside the 90-pixel corner. Each prompt expires after 30 seconds.

- **With a parent PIN**, enter the current PIN, read the action and re-enter the PIN to confirm. Incorrect entries cannot dismiss the display. Recovery leaves parental controls locked.
- **Without a PIN**, read the action and choose Confirm or Cancel. Anyone with dashboard access who knows the gesture can confirm emergency recovery. Set a parent PIN if that is unsuitable.

A clock or storage acknowledgement rechecks the schedule. A still-active interval stays restricted. Ending it early requires a separate recovery gesture and confirmation. Ordinary input restrictions apply in either configuration. Outside observance, settings, overrides and imports follow the existing parental lock.

For acceptance use separate synthetic profiles with and without a PIN. Verify automatic maintenance, entry, continuous holy days, restart and scheduled exit in each. On a separate run test a short press, cancellation, timeout, incorrect PIN at both prompts and successful recovery. Check that PIN status is unchanged. Never remove an existing PIN to run the PIN-free test.

| Service | During an active interval or safety hold |
|---|---|
| Hebcal and KSYM | Reject validation and cancel pending reads. Recurring KSYM access stays disabled. |
| Google and ICS | Pause scheduled and manual pulls, new outbox work and new connection flows. Cancel calendar reads. Previously submitted writes may complete. Resume on normal sync cadence without changing preferences. |
| Open-Meteo | Prepare and persist the five-day forecast in the preceding 24 hours, at most once per 30 minutes per unchanged profile while running. Live weather defaults on during active observances using the normal ten-minute cadence. Saved opt-outs persist. When offline, live updates are disabled, or a hold applies, show the timestamped matching snapshot on covered dates or indicate missing coverage. Clock holds hide weather. |
| News | Unmount the news tile, cancel pending reads and deny new requests. |
| Alarms and notifications | Mute audio and suppress alerts by default. Drop expired timers and stale toasts. Preserve future timer deadlines. |
| Screensaver, sleep and kiosk | Suspend the screensaver. Keep the display awake by default. Reevaluate the existing sleep schedule at exit. Preserve fullscreen, cursor and reconnection settings. |

### Observance display preview

After `npm run build`, run `node scripts/preview-observance.mjs` to capture all 1920×1080 examples under ignored `shots/`. Append one of `shabbat` (simulated live), `cached` (simulated outage), `settings`, `holiday`, `combined`, `newyear`, `kippur`, `transition`, `unavailable`, `hold` or `dimmed` for an interactive preview. Close the window to end the preview. The harness uses a temporary profile, synthetic weather responses and an app-only time offset for observances. The transition example compresses a day change into seconds. Never use these values for scheduling.

Under Settings → Shabbat & Yom Tov → Location, providers & timing → Display & interaction, choose the test preferences and save. Dimming defaults to 35% and affects rendered brightness only. Disabling input suppression allows forecast expansion while keeping the dashboard and privileged actions unavailable. During a hold or active interval, ordinary renderer and companion RPC operations are restricted at the main-process dispatcher. This does not secure the OS, remote desktop or NAS.

## Production record — family-v1.0.4

The family confirmed production deployment on 26 December 2026. The [hosted run](https://github.com/ski369fs/OpenSkyLight/actions/runs/51974061859) tested the same source revision.

| Item | Recorded value |
| --- | --- |
| Source commit | `474549928690865c3830c64a3aff0591b93194f9` |
| Production image | `openskylight:family-v1.0.4` |
| Image ID | `sha256:17ffbf25f2820a63a87f305037f8ee1a9e084cfa96b28b9b056222d0b3ae8924` |
| Retained rollback image | `openskylight:rollback-v1.0.3` |

- Windows and Linux passed type checks, 191 unit tests, builds, packaged smoke tests and 12 offline suites each. The zoom test checked the active dashboard at startup, after recovery and after reload.
- The family verified the Synology build, offline startup, native SQLite operation, three consecutive container restarts, Portainer test stack and physical Pi touchscreen.
- The pre-deployment backup file comparison, SQLite integrity and foreign key checks passed. The production container had zero unexpected restarts at acceptance. The family confirmed production records were present and the Pi reconnected automatically after reboot.
- Trusted-network isolation, simultaneous NAS/Pi power-loss recovery and a full backup restoration and rollback rehearsal remain unverified. Retain the [security follow-ups](ROADMAP.md#open-verification-and-deferred-maintenance).

### Verify the kiosk connection after testing

Restoring the production kiosk script left Chromium connected to the test dashboard, making production records appear missing. Rebooting the Pi restored the production connection without a database restore or code change. After switching back, restart the kiosk browser or reboot the Pi and confirm the active endpoint and expected records before considering any data recovery.

## Production record — family-v1.0.3

The family reported deployment on 25 December 2026 using the exact tested image without rebuilding. The following identifiers describe the deployed artifact independently of subsequent documentation or integration commits.

| Item | Recorded value |
| --- | --- |
| Source commit | `dd684fe553c42217165b69056d8d5dc701e5de65` |
| Production image | `openskylight:family-v1.0.3` |
| Image ID | `sha256:db6367298014050d17913ab689eab8d7cbbbc6c001ede7319080ea5bbbb5355e` |
| Retained rollback image | `openskylight:rollback-v1.0.2` |

- The Synology build, three consecutive disposable restarts, desktop and physical Raspberry Pi acceptance passed. Production startup and functional verification passed.
- Production configuration was backed up before deployment and file comparison passed. With the new runtime, the production database passed integrity checks with zero foreign key violations and all 16 expected tables present. A full backup restoration and rollback rehearsal was not reported.
- **Outstanding:** trusted-network isolation, simultaneous NAS/Pi power-loss recovery and a full backup restoration and rollback rehearsal. Functional acceptance does not establish isolation. Verify the access restrictions below promptly. Root execution, disabled sandboxing and the remaining dependency risks are provisionally accepted subject to that verification.

### Hosted verification

[Stage A](https://github.com/ski369fs/OpenSkyLight/actions/runs/51784384518) pinned both checkouts to the deployed SHA. Windows and Linux each passed 191 unit tests, packaging smoke tests and 12 offline suites. The temporary workflow branch stayed separate.

On the same source, [main Windows](https://github.com/ski369fs/OpenSkyLight/actions/runs/51784964102/job/160092890330) passed with seven moderate informational production audit findings. [Linux](https://github.com/ski369fs/OpenSkyLight/actions/runs/51784964102/job/160092890537) and its [rerun](https://github.com/ski369fs/OpenSkyLight/actions/runs/51784964102/job/160095587324) passed 191 unit tests and packaging smoke checks but only 11/12 offline suites. Both jobs appeared green because offline failures were non-blocking.

The smoke test saw scale 1 after recovery, then failed on a disposed-frame zoom warning before reload. Isolated Windows tracing across 70 recoveries showed zoom calls on both the transient blank page and the dashboard. All 16 recovery/reload checks stayed at scale 1, even a separate wider-limit control stayed at 1. Scale alone cannot prove completion. A superseded frame is likely but Linux logs did not identify the document. Closeout was approved with this finding open for family-v1.0.4.

### Git closeout procedure

[Family PR #1](https://github.com/ski369fs/OpenSkyLight/pull/1) closed after fast-forward integration. Both development and main reached the deployed revision. The remote annotated family-v1.0.3 tag was verified to peel to that exact commit.

After approval, preserve the deployed commit through maintenance → development → main. Keep the closeout text in a separate documentation commit. The annotated family tag must target the full source SHA above. Verify the peeled tag target and the image revision against that SHA. Never retarget the tag to a later documentation or merge commit.

Use a pull request in the family repository for [CI](.github/workflows/ci.yml). Inspect the evaluated revision, both platform jobs, the required Linux offline suite and informational production audit. A push to main also runs CI. The [publishing workflow](.github/workflows/release.yml) listens for tags matching `v*`. Push only the approved family tag explicitly. Avoid the upstream publishing script and broad tag pushes.

## family-v1.0.4 verification history

The [workflow-only run](https://github.com/ski369fs/OpenSkyLight/actions/runs/51972299037) at `cc51562` passed with the previous app. The intermittent v1.0.3 failure remains documented above. In Actions, open CI, choose Run workflow and select the approved branch. Confirm the run SHA before accepting results. Linux offline failures now block CI. The production audit remains informational.

Correction `5268a6c0bfeba0c612e45b0724c8e322fcb05416` passed on [Windows](https://github.com/ski369fs/OpenSkyLight/actions/runs/51972433819/job/160690173652) and in three consecutive Linux jobs ([first](https://github.com/ski369fs/OpenSkyLight/actions/runs/51972433819/job/160690173381), [second](https://github.com/ski369fs/OpenSkyLight/actions/runs/51972433819/job/160691864573), [third](https://github.com/ski369fs/OpenSkyLight/actions/runs/51972433819/job/160692859465)). Each passed type checks, 191 unit tests, build, packaged smoke and all 12 offline suites. The smoke test required a completed zoom request for the active dashboard at startup, after recovery and on reload. The Windows audit reported seven moderate findings.

Those runs preceded the family version change. The [production record](#production-record--family-v104) covers the final revision. For future [candidate tests](#candidate-and-final-acceptance-procedure-for-future-builds), check pinch prevention immediately after startup, recovery and reload on the isolated kiosk. Check logs for frame disposal or zoom errors.

## What is verified

Repository files describe the following build and runtime configuration. They do not establish the live Portainer settings.

- Build from the repository root with [docker/Dockerfile](docker/Dockerfile). The image uses Node 22 Bookworm, npm ci and the application build. Preserve the dedicated kiosk.html and [kiosk.css](docker/kiosk.css).
- [start.sh](docker/start.sh) launches Xvfb at 1920×1080 on display :99, Openbox, localhost-only x11vnc, websockify/noVNC and Electron in kiosk mode. Preserve the hidden cursor and toolbar.
- [compose.example.yml](compose.example.yml) uses Asia/Jerusalem, internal ports 6080 and 8420 and a persistent mount at `/root/.config/openskylight`. The database is `openskylight.db` in this directory. Keep raw VNC unpublished and restrict dashboard and companion access to trusted networks. The VNC server runs without a password.

## Synology baseline verified by the family

The family reports Synology Docker managed through Portainer and a Raspberry Pi 3 launching Chromium on boot. Verify live settings privately before deployment. Record the exact Pi startup command, kiosk URL parameters, scaling and reconnect behavior privately.

| Item | Production placeholder | Test placeholder |
| --- | --- | --- |
| Container | `<PROD_CONTAINER>` | `<TEST_CONTAINER>` |
| Build context | `<PROD_SOURCE>` | `<TEST_SOURCE>` |
| Persistent host directory | `<PROD_CONFIG>` | `<TEST_CONFIG>` |
| Kiosk | `http://<HOST>:<PROD_VNC>/kiosk.html` | `http://<HOST>:<TEST_VNC>/kiosk.html` |
| Companion | `http://<HOST>:<PROD_API>/` | Unpublished |

The separate Synology test repository started at `ea3cd4d`. The test container launched with the `family-v1.0.2` baseline image. The family verified distinct storage mounts and published ports, and both dashboards loaded. The test companion port remains unpublished. Recheck isolation before each deployment.

At that baseline, Synology functional testing, restart persistence and touchscreen checks were pending. The hidden cursor complicates desktop noVNC testing. These results cover the baseline image only.

The following phase notes are historical snapshots. The production record above supersedes earlier pending items where evidence is available.

### Phase 1 verification for family-v1.0.3

Windows passed a clean locked install, native SQLite query, type checks, all 181 unit tests across 22 files, the full build and all 12 offline end-to-end suites. The offline runner excludes weather and news. Linux Docker installation, native loading and runtime tests for this lockfile remain outstanding. Repeat the isolation checks before any approved Synology testing.

### Phase 2B Windows trials at rollback point 8083e57

At baseline `8083e57`, the closed synthetic profile was backed up and verified file by file. SQLite integrity passed at schema version 1. The baseline used Electron 34.5.8, embedded Node 20.19.1, Chromium 132.0.6834.210, ABI 132 and SQLite 3.53.1.

In a separate local copy, node-abi 3.106.0 recognized ABI 150. Running `install-electron` before `electron-builder install-app-deps` provisioned Electron 45.8.2 with Node 24.24.0 and Chromium 156.0.8078.159. Clean installation then failed because node-gyp could not find a Visual Studio C++ installation for better-sqlite3 12.10.0. Source compatibility remains unknown. This failed combination was superseded by the SQLite 13 trial.

The initial 12.10.0 trial passed 155 of 181 tests. The other 26 failed with missing SQLite bindings. A separate sandboxed fixture verified the built preload, isolated IPC and Windows safeStorage round trip including asynchronous reading of synchronously encrypted synthetic data.

#### Trials and adopted Windows installation

Phase 2B.2a verified better-sqlite3 13.2.0 with SQLite 3.54.1 under Node 22.24.0 and Electron 45.8.2. The same bundled Windows x64 Node-API binary worked in both. Drizzle 0.38.4, Electron-Vite 3.1.0 and Vitest 3.2.6 stayed unchanged.

Phase 2B.2b reproduced two independent installation failures. In npm 10.9.9 the virtual lockfile entry lacks the published `gypfile: false`. Arborist detects binding.gyp and synthesizes a node-gyp install. See [npm issue 9837](https://github.com/npm/cli/issues/9837). Separately, Builder 25.1.8 invokes @electron/rebuild 3.6.1, which also detects binding.gyp. Changing npm alone cannot correct that step.

Phase 2B.3 adopted the following configuration in the Windows maintenance workspace. Keep the clean trial available as a comparison.

1. Use Node 22.24.0 and explicitly verify npm 11.21.3 before running `npm ci`. The packageManager field alone does not switch npm. Keep TLS and integrity verification enabled. Unconfigured npm 11 still attempts compilation. npm 12.2.3 rejected an existing locked Git dependency by default. Strict allow-list mode also reached that dependency's separate preparation project and rejected its core-js lifecycle script.
2. The manifest declares `allowScripts` in package.json with `better-sqlite3: false` and approvals for esbuild@0.25.12, ffmpeg-static@5.3.0 and optional fsevents@2.3.3. Review versions on future changes. This uses ordinary npm 11 script handling with an explicit denial, without blanket script suppression.
3. The root postinstall runs [the provisioner](scripts/install-electron.mjs) followed by [the installation checks](scripts/verify-install.mjs). Windows uses Electron's official `install-electron` entry point. Open and close an in-memory better-sqlite3 database, check the FFmpeg and Electron executable paths and run an esbuild transform. Provision Electron at install time. Never depend on a startup download.
4. Builder uses `npmRebuild: false` and retains both existing ASAR unpack patterns. This skips all Builder rebuilds. SQLite was the only detected binding.gyp in this installation. Reassess whenever native dependencies change. Build on the intended OS and architecture and verify the packaged binary before distribution.
5. Run the local checks below. For unsigned local Windows artifacts only, use `electron-builder --win --x64 --publish never --config.win.signAndEditExecutable=false` through the local binary. The default resource-editing step failed to extract signing tool symlinks without Windows privileges. This test does not cover signing or the installer workflow.

The fresh install preserved the lockfile and all 32 Linux-specific entries. Dependency validation, type checking, all 181 unit tests, the full build and all 12 offline suites passed. Fresh and copied synthetic databases passed schema version 1, all 16 tables, row preservation, foreign key, WAL, rollback, checkpoint, reopen and integrity checks. No compiler was installed.

Builder generated unsigned NSIS and portable artifacts. A standalone copy of win-unpacked loaded the hash-matched win32-x64.node, saved an event and reopened it on a second launch. The test used blocked Chromium resolution and proxy settings plus renderer offline mode. The host network remained connected. Linux loading, Synology checks and physical touchscreen testing are outstanding.

The candidate audits counted 32 full findings (3 critical, 12 high, 17 moderate) and 10 production findings (0 critical, 2 high, 8 moderate). No Builder or rebuild version upgrade was adopted. Phase 3 subsequently updated the packaging chain.

Before Phase 2C acceptance, confirm the image contains the executable and matching native bindings without a first-run download. Test offline cold start and restart persistence with the existing sandbox settings. Recheck the [support schedule](https://releases.electronjs.org/schedule) before selecting a release build.

### Phase 2B.3 — Windows workspace verification

Automated checks passed with npm 11.21.3. The fresh install matched the tested lockfile byte for byte, including the 32 Linux-specific entries. The dependency tree, SQLite 3.54.1 on Node and Electron, FFmpeg, esbuild, disposable database checks, type checks, 181 unit tests, full build and 12 offline suites passed. Both audits matched the trial. Windows packaging results above apply to the separate trial.

The initial window applied zoom limits before navigation replaced its frame. Applying `setVisualZoomLevelLimits(1, 1)` on each top-level `dom-ready` removed the rejected promise in a repeat development startup. The smoke test checks that simulated pinch gestures leave the scale at 1 before and after reload, then navigates to Week and creates and reopens an event.

The developer reported successful manual acceptance of the upgraded Windows workspace before the zoom fix. Automated checks covered the fix separately. Linux Docker and physical touchscreen checks remain outstanding.

### Phase 2C — committed Linux candidate

The family confirmed that Portainer owns the test stack. Preserve its existing service key, restart policy `"no"`, Asia/Jerusalem timezone, 512 MiB shared memory, disabled Watchtower label and isolated writable configuration mount. Publish only the existing test dashboard mapping. Keep the companion unpublished. Use Portainer for all stack changes, restarts and rollback.

1. In the separate test clone fetch the approved maintenance commit and verify the full SHA and clean working tree. No file transfers or overlays are needed.
2. From the repository root run `bash docker/phase2c-test.sh build`. The [helper](docker/phase2c-test.sh) streams a Git archive of HEAD including the Docker configuration. It tags the image with the first 12 SHA characters and verifies the full `org.opencontainers.image.revision` label. Record the image ID as rebuilds can resolve different base images.
3. Docker and all four Windows/Linux installation jobs in CI and release workflows install and check npm 11.21.3 before the locked install. The image build checks Electron 45.8.2 and loads better-sqlite3 13.2.0 under Electron. Startup invokes the installed executable directly with existing sandbox settings.
4. Run `bash docker/phase2c-test.sh offline` at the same revision. The helper uses disposable containers with networking disabled, no published ports and no host mounts. It checks installation and cold boot, then repeats Electron process, schema, SQLite quick check and kiosk page assertions after each of three restarts. Each restart must retain the original SQLite probe value in the disposable writable layer. This does not verify the mounted profile or touchscreen.
5. After successful checks and approval, save the current stack definition and baseline image ID, confirm isolation and back up the stopped test profile. In the existing Portainer stack change only the image to the verified local tag with image pulling disabled. Verify records and settings after a manual restart. To roll back, restore the saved baseline image in that stack and repeat checks. Follow the backup guidance below for any data recovery.

#### Synology installation failure and workaround

The family reported that candidate `f9e5bb0` failed during root postinstall with SIGILL (132) on Linux x64 without AVX. Kernel logs identified libuv worker threads. Electron's distribution and path marker were missing. The native extractor `@electron-internal/extract-zip` 1.0.11 is suspected. The faulting instruction and library remain unconfirmed.

Node 22.23.5, npm 11.21.3, esbuild, FFmpeg and SQLite worked on the test host. After manual extraction with system unzip, Electron 45.8.2 ran in Node mode (Node 24.24.0, ABI 150, Node-API 10) and better-sqlite3 13.2.0 queried SQLite 3.54.1. This establishes Node-mode compatibility only.

The Dockerfile scopes `OSL_DOCKER_SYSTEM_UNZIP=1` to `npm ci`. The Linux provisioner downloads the matching official GitHub release ZIP over HTTPS and checks SHA-256 against the locked Electron package's checksums.json before running system unzip. It checks the executable and version, moves optional type definitions and writes `path.txt` as `electron` without a newline, matching [Electron's installer](https://github.com/electron/electron/blob/v45.8.2/npm/install.js). Any failure stops the build. Existing npm script permissions, install validation and the Electron SQLite query remain in force.

#### Synology restart verification

The family confirmed that `541c0d1` built successfully on Synology with Node 22.23.5. Offline startup passed with Electron 45.8.2 (ABI 150), the Linux prebuilt better-sqlite3 binding and SQLite 3.54.1. Database initialization, integrity, kiosk HTML and the initial probe write passed. The first restart failed before the persistence read because Xvfb reported display 99 already active.

Docker stops the old container processes on restart but retains the writable layer. The dedicated kiosk has one X server and a private temporary directory. Only the application profile is mounted. [Startup](docker/start.sh) removes only `/tmp/.X99-lock` and `/tmp/.X11-unix/X99` before launching Xvfb. Never run this entrypoint twice in a live container or share the host X socket directory or temporary directory with it.

Startup polls `xset q` with bounded probes and a 20-second readiness deadline. An unexpected Xvfb exit logs its status and fails startup or requests Electron shutdown after handoff.

The family confirmed automated Synology acceptance at `d5f8def132e4bb6152651f5ae3fc9dc7e1f46f3b`. Electron 45.8.2 (ABI 150) and the native Linux better-sqlite3 binding with SQLite 3.54.1 passed offline cold startup and three consecutive restarts. The Xvfb fix worked, database integrity passed and the SQLite probe persisted. Repeat this test on the final candidate. Portainer functional checks including mounted profile persistence and physical touchscreen testing are consolidated into final release acceptance.

### Phase 3 — approved Windows configuration

Use Node 22.24.0 and npm 11.21.3 as below. Vitest 4.1.12 runs in Electron's Node mode with Vite 6.4.6. Builder 26.18.0 brings @electron/rebuild 4.2.1, node-gyp 12.4.0 and node-abi 4.45.0 (Electron 45 ABI 150). Keep `npmRebuild: false`, ASAR unpack rules and the Docker system-unzip path. No runtime package versions changed.

The install policy also denies `electron-winstaller@5.4.0` copying Squirrel's 7-Zip binaries. The configured Windows targets use NSIS and portable packaging. Reassess before adding Squirrel or changing installer versions.

Windows passed clean `npm ci` with no lockfile changes, `npm ls --all`, install validation, type checks, 181 unit tests, full build, 12 offline suites and the full 14-suite run including news and weather. All 32 Linux lockfile entries remain. Both CI and release workflows already verify npm 11.21.3 before installation on both platforms. Hosted jobs and the Linux candidate were unverified at that phase. Review the [remaining audit risks](ROADMAP.md) before release.

Unsigned Windows x64 NSIS and portable builds succeeded using the local packaging command above with publishing and executable editing disabled. The unpacked SQLite binding matched the installed binary by SHA-256. `npm run e2e:packaged` passed startup, event storage, companion UI and authenticated loopback RPC using an isolated profile. This smoke test runs win-unpacked. It does not install or sign either artifact.

### Phase 4 — runtime verification

Drizzle ORM 0.45.4, Zod 4.6.7 and fast-xml-parser 5.12.2 address the [identifier](https://github.com/advisories/GHSA-gpj5-g38j-94v9), [collection validation](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) and [XML parsing](https://github.com/advisories/GHSA-474x-hrwr-fgx4) findings. Keep the existing Electron 45.8.2, better-sqlite3 13.2.0, npm 11.21.3, Docker provisioning and Xvfb startup procedures.

Before updating, a disposable Phase 3 database was seeded with a person, event, chore and settings. Reopening under Phase 4 reproduced the complete schema and all 16 tables' rows, with clean integrity and foreign key checks. The [database and validation tests](tests/unit/runtimeValidation.test.ts) cover fresh initialization, WAL, commit, rollback, foreign key enforcement, reopen and schema version 1. No migrations changed.

The shared IPC dispatcher still checks the parental gate where required and validates data before invoking handlers. The companion retains bearer authentication, its channel allowlist and the 64 KiB body cap. Malformed path encoding and JSON return HTTP 400. Oversized bodies return 413 without retaining further chunks. Schema errors retain the existing INVALID envelope. Review the [companion tests](tests/unit/companion.test.ts) when changing these boundaries.

The Linux updater is disabled. Packaged Windows uses concrete version comparisons. The [semver advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) affects range parsing. Updater 6.8.11 still requests ~7.7.3, so retain 6.8.9 pending a compatible fix. No direct user-controlled glob patterns were identified in the Google Calendar API path. Keep monitoring both chains.

Electron's [safeStorage API](https://www.electronjs.org/docs/latest/api/safe-storage) supports asynchronous reads of legacy encrypted data. Google secrets, refresh tokens and camera URLs currently use synchronous callers and can be cleared on decryption failure. Before migration, test Windows and Linux with synthetic fixtures, including unavailable and restored keyrings, basic_text, legacy plain-prefixed records, key rotation and rollback. Preserve ciphertext on transient errors and never silently downgrade protected records. No live credentials are needed.

Windows Phase 4 passed clean `npm ci` with unchanged lockfile hash, `npm ls --all`, type checks, 186 unit tests in 23 files, the full build, all 12 offline suites and all 14 full suites including news and weather. Both audits still report findings listed in [ROADMAP.md](ROADMAP.md). The Phase 3 packaging results and Phase 2C Linux results apply to their respective revisions. Repeat on the final candidate.

## Phase 5 release verification

The family identifier in `package.json` is `family-v1.0.3`. Check it in Settings → General, `app:getInfo` and companion health. Keep upstream SemVer 0.8.0 for Electron Builder and updater comparisons. Unsigned Windows artifacts use upstream filenames and are for verification only. Do not publish them to the upstream update channel.

Windows passed clean npm 11.21.3 installation with an unchanged lockfile, dependency tree validation, type checks, all 191 unit tests across 24 files, full build, 12 offline and 14 full E2E suites. The loopback renderer displayed the family label. A navigation regression test identified that Chromium can commit about:blank without cancellable navigation events. The dashboard now recovers after that commit and rejects IPC from unexpected documents. The corrected smoke test passed cancellation, recovery, reload, popup denial and pinch checks.

The full audit reports 0 critical, 1 high and 12 moderate package findings. Omitting development dependencies reports 0 critical, 0 high and 7 moderate. The high tar finding remains in build tooling. Use trusted, locked inputs on isolated builders. Five additional moderate packaging findings involve Electron Builder, app-builder-lib, dmg-builder, electron-builder-squirrel-windows and @electron/universal. Keep the runtime findings described in Phase 4 under review. Docker includes build dependencies, so the omit-dev audit alone cannot establish image safety.

Unsigned x64 NSIS and portable packaging passed with publishing, signing and resource editing disabled. The final win-unpacked smoke test verified the family identifier in both dashboard IPC and companion health, event persistence and authenticated companion RPC. Packaged SQLite and FFmpeg matched the installed SHA-256 digests. The packaged main, preload and renderer HTML matched the corrected build. The installers were generated without running them. Shell syntax and simulated Docker helper checks passed. The family subsequently verified the deployed Linux image.

### Security review and release conditions

- Renderer requests must come from the registered dashboard's main frame at the expected document. Keep context isolation, no Node integration and the restricted preload bridge. Test reload, navigation cancellation, popup denial and recovery from a blank page. Google authorization is the only system-browser launch. Do not connect live accounts during candidate testing.
- The Node Bookworm image runs as root with `--no-sandbox` and `ELECTRON_DISABLE_SANDBOX=1`. Renderer preferences alone cannot restore OS sandboxing. A non-root user needs a writable home and profile, SQLite sidecar permissions, X11 access and compatible Chromium sandbox support on the NAS kernel and container security profile. Changing users in place risks a new blank profile or failed writes. Preserve the known layout pending a disposable non-root trial with synthetic data, namespace or setuid sandbox verification and repeated restarts. Never grant privileged mode, mount the Docker socket, weaken host security or recursively change production ownership to make a test pass.
- Keep the current dependency tree for this image. `npm ci --omit=dev` would omit Electron and esbuild required by installation. Before trimming, test a separate runtime stage containing built assets, production modules, the entire verified Electron distribution, Linux SQLite binding, FFmpeg and shared libraries. Verify cold offline boot and three restarts before adoption.
- Raw VNC has no password and listens on loopback inside the container. noVNC exposes interactive control without authentication over HTTP. The optional companion listens on all container interfaces and uses bearer tokens for RPC. An unpublished port can still be reachable from a shared Docker network. Keep untrusted containers off that network. Restrict host access to trusted clients including the Pi and intended phones. Check actual reachability from trusted and guest networks, IPv4 and IPv6 where enabled. Block public forwarding, tunnels and untrusted routes. Do not rely on a private IP alone. Treat the dashboard as physical access to the kiosk.
- Require explicit acceptance of root execution, disabled sandbox and trusted-network operation. Stop release if the unauthenticated dashboard is accessible to untrusted clients or isolation cannot be verified. Protect backups as secrets, particularly when a Linux keyring is unavailable.

### Candidate and final acceptance procedure for future builds

After approval and push, run in the separate test clone. Substitute the reviewed full commit for the placeholder. The detached checkout leaves local branches intact.

```bash
(
  set -eu
  expected='<APPROVED_METADATA_SHA>'
  test -z "$(git status --porcelain)"
  git fetch --no-tags origin maintenance/pinch-zoom-lifecycle
  test "$(git rev-parse FETCH_HEAD)" = "$expected"
  git checkout --detach "$expected"
  git show HEAD:package.json | grep -Fq '"familyVersion": "family-v1.0.4"'
  bash docker/phase2c-test.sh build
  bash docker/phase2c-test.sh offline
)
```

The helper builds only committed files, verifies the full revision label and names the local image `openskylight:family-v1.0.4-rc-<first-12-SHA>`. Record the image ID. Require the offline success message after three restarts. The helper never updates a stack.

1. Save the existing Portainer test stack privately. Verify the isolated mount, baseline image and test-only dashboard port. Back up the stopped synthetic profile. With approval change only the image in the existing stack and disable forced pulling. Keep restart policy `"no"`, Watchtower disabled, 512 MiB shared memory, Asia/Jerusalem and companion port unpublished.
2. Check logs and version. Add and edit synthetic family members, events, chores and settings. Complete a chore, test keyboard, lists, navigation, dialogs, local photos and offline behavior. Restart through Portainer and verify records, settings, database integrity and reconnect. Test companion pairing and revocation only in an approved isolated environment.
3. On the Pi use the test kiosk page temporarily and record the previous URL. Verify hidden cursor and toolbar, scaling, corners, typing, scrolling, tap targets, pinch prevention, sleep/wake and reconnect after restart. Restore the original kiosk URL. Test rollback to the saved baseline through Portainer. Retain the candidate and both backup sets.
4. Record final test evidence and approvals. A simultaneous NAS and Pi power-loss test remains outstanding. Manual restart policy on the test stack does not demonstrate automatic recovery.

### Production change window and rollback

1. Require separate approval for integration, tagging, image promotion and deployment. Compare the approved Git tag, image revision and tested image ID. If integration changes the revision, rebuild and reverify it. Promote only the exact verified image to the family release name.
2. Save the current production stack definition, image reference and immutable ID, environment, mounts, ports, restart policy and Pi configuration privately. Ensure the previous image is retained locally. Prevent automatic updates during the window.
3. Stop only the production service through Portainer after approval. Confirm shutdown and no other writers. Copy the entire persistent directory including hidden files, WAL and SHM to protected storage outside the mount, preserving ownership and permissions. Verify the copy and SQLite integrity on an isolated restore with networking disabled. If verification fails, restart the unchanged baseline and stop the upgrade.
4. Change only the image in the existing production stack, with forced pulling disabled. Preserve all production settings. Verify version, logs, existing records and settings, Pi control, companion availability where configured and restart persistence before ending maintenance. Never start two services on the same profile.
5. If startup, data checks or kiosk access fail, stop the candidate. Keep a separate copy of the post-upgrade profile. Restore the saved image and stack settings. Use current data only if backward compatibility is confirmed. If restoration is necessary, obtain explicit approval for possible lost writes, restore the verified full backup into an empty directory with original permissions and point the stopped service at it. Start the baseline and repeat the acceptance checks. Preserve failed data for investigation.

## Local development

Use NVM for Windows 1.2.2 with Node.js 22.24.0 x64 and npm 11.21.3. Check `nvm current`, `node -v`, `Get-Command npm,npm.cmd` and `npm.cmd -v`. With Node 22 active and its global prefix verified, install the selected CLI with `npm.cmd install --global npm@11.21.3` if necessary. Verify again in a fresh terminal before installing the workspace. Node 26 is outside this baseline.

### Persistent Windows development profile

In VS Code, open the repository root and select **Terminal > Run Task > OpenSkyLight: Start Local Development**. The [Windows task](.vscode/tasks.json) creates or reuses `%LOCALAPPDATA%\OpenSkyLight-Family-Dev`. Close the existing development window before starting another session. For the equivalent manual launch, run these commands from the repository root in a dedicated PowerShell terminal.

```powershell
$ErrorActionPreference = 'Stop'
$env:ELECTRON_RUN_AS_NODE = $null
$env:OSL_USER_DATA = Join-Path $env:LOCALAPPDATA 'OpenSkyLight-Family-Dev'
[System.IO.Directory]::CreateDirectory($env:OSL_USER_DATA) | Out-Null
npm.cmd run dev:windowed
```

Electron reads `OSL_USER_DATA` before taking its instance lock and opens `openskylight.db` inside that directory. Keep the directory between sessions to retain synthetic data. Running npm directly without this variable can open the normal profile. An inherited `ELECTRON_RUN_AS_NODE=1` prevents GUI startup and makes `app.setPath` unavailable. Clear it only in the launch shell.

Leave the companion disabled, keep Vite on loopback and never add live accounts or copy production data here. Profile isolation does not block network access. The companion starts disabled on a new profile and saved preferences persist. Check settings again if the profile has been used for other tests.

### Windows rollback to Phase 1

Close the dashboard and stop its task. Back up the closed synthetic profile, including any SQLite sidecar files, before reverting. Keep the original verified backup separate. Preserve pending work by opening a clean detached worktree instead of resetting the maintenance branch.

```powershell
git worktree add --detach ../OpenSkyLight-Phase1 8083e57
Set-Location ../OpenSkyLight-Phase1
nvm current
node -v
npm.cmd prefix -g
```

Confirm the active prefix belongs to Node 22.24.0. In a dedicated PowerShell terminal with the trusted certificate settings below, run `npm.cmd install --global npm@10.9.9`. Reopen the terminal, verify `npm.cmd -v`, then run `npm ci`, `npm test` and `npm run build` in the Phase 1 worktree. This npm change affects other projects using that NVM version. Verify Electron 34.5.8 and ABI 132. Set `OSL_USER_DATA` to a disposable copy of the closed pre-upgrade profile before starting the old version. Do not point the old app at the upgraded profile or overwrite newer records. Return to npm 11.21.3 before reinstalling the maintenance checkout.

### Manual Windows acceptance — Phase 1 and Phase 2B.3 passed

The developer created a synthetic family member, a chore and a calendar event in the isolated profile. Selecting a text input opened the existing on-screen keyboard. After closing OpenSkyLight and reopening it through **OpenSkyLight: Start Local Development** in VS Code, all three records persisted. Repeat this check after runtime upgrades. Physical touchscreen behavior through noVNC still requires separate testing.

### Installation and verification

On Windows, npm downloads failed with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. With the verified Node 22 baseline, these process-local settings let npm use the Windows trusted certificate store. Use a fresh PowerShell terminal so existing Node options in other sessions are preserved. Keep TLS verification enabled.

```powershell
$env:NODE_USE_SYSTEM_CA = '1'
$env:NODE_OPTIONS = '--use-system-ca'
npm ci
```

Close the installation shell afterwards. Keep lifecycle scripts enabled. The bundled SQLite Node-API binary must load without compilation. At revision `8b1bd1a`, type checking and the full build passed, and `npm test` passed all 181 tests in 22 files. The companion unit tests require loopback access to their own temporary server.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install locked dependencies for a clean setup |
| `npm run dev:windowed` | Start Electron after setting the isolated profile above |
| `npm run dev:companion` | Start companion development against the isolated kiosk |
| `npm run typecheck` | Check TypeScript |
| `npm test` | Run unit tests |
| `npm run build` | Build Electron and companion |
| `npm run e2e:offline` | Run offline end-to-end checks |
| `npm run e2e` | Run full checks when external integrations are isolated |

Family tags use `family-vX.Y.Z`. The existing release workflow matches `v*`. Do not use the publishing script for routine builds.

## Family version consistency

Use `family-vX.Y.Z` for the family metadata and annotated Git tag. Keep upstream package versions and updater conventions independent. Docker may retain the verified candidate name with its revision suffix. Match the displayed version, full image revision label and immutable image ID to the approved build. At closeout verify that the peeled Git tag points to that deployed source even if documentation has advanced.

## Keyboard and cursor acceptance

Use the existing stack, ports, mounts, startup and noVNC connection options. The image serves separate styles for the two pages. Leave the shared x11vnc cursor suppressed. Do not issue remote cursor commands. A browser reload may be needed to load the new stylesheet.

1. Run `node scripts/e2e-keyboard.mjs` after building. The test uses a disposable Electron profile and simulated noVNC elements. On the NAS the offline helper verifies both served pages and styles on startup and each restart.
2. Open `kiosk.html` on the physical Pi and `vnc.html` on a desktop simultaneously. Check one local desktop arrow, no Pi cursor or toolbar, correct click alignment, touch scrolling, fullscreen and reconnection. Reload each browser independently and check again. Both clients still control one desktop.
3. In Settings → General → On-screen keyboard, Automatic (default) opens on tap or click and hides on physical typing. Always also opens on focus, including Tab and autofocus. Off leaves physical typing and PIN controls available. Done or Escape hides the tray. Tap the field again to reopen it. The preference applies to the shared dashboard. Keep Automatic for mixed desktop and touchscreen use.
4. Test Hebrew and English in events, list names and items, meals, family names, chores, rewards and city search. Verify selection replacement, backspace, spaces, punctuation and switching languages. Check timezone and numeric timing fields without saving changes. Verify the companion port keypad without applying a port change. Check visibility in sheets and popups at kiosk scale.
5. Confirm physical typing, PIN entry, pinch prevention, existing companion access and native phone keyboards. Verify restrictions during an approved observance test. Record actual hardware results separately.

## Companion pairing behind a reverse proxy

Set the optional `COMPANION_PUBLIC_URL` in the application environment and restart the process after changes. Example Portainer service configuration

```yaml
environment:
  COMPANION_PUBLIC_URL: "https://companion.example.com"
```

An explicit external port is also supported, for example `https://companion.example.com:8443/`. Settings shows this base with one trailing slash. The QR code and printed pairing link add the same private token fragment. Never share or log a pairing link. The internal listening address and configured companion port stay unchanged.

- Use a trusted HTTPS origin for remote access. HTTP is supported for trusted local networks. The public URL overrides `COMPANION_HOST`. Unset or empty restores the existing host override or LAN discovery and bound port. Invalid values, credentials, queries and fragments block new pairing until corrected. Existing tokens remain valid.
- Route the companion shell, root assets, manifest and `/api/` to the same trusted companion server. Prefer a dedicated hostname. A path prefix in a link does not relocate root-relative assets or RPC. The companion has no WebSocket transport. Keep noVNC and camera relays private.
- This setting advertises a URL only. It does not configure DNS, TLS, proxy routing or failover. Verify the destination before pairing. Browser storage is origin-specific, so phones switching origins may need to pair again.

### Installed companion pairing

1. Open the trusted companion URL and install it on the Home Screen. Safari and the installed app can have separate storage. Pair in the app you intend to use.
2. On the dashboard select Settings → General → Companion app → Pair a phone. In the installed app enter or paste the six digits, including any leading zeros. Alternatively scan the QR in a browser or paste the full link into the companion.
3. One invitation works once for five minutes. A new invitation, service shutdown, restart or Unpair all invalidates pending proofs. Closing the dialog alone does not cancel them. Generate a fresh invitation for each additional app or device. Refresh older clients before pairing. Existing device credentials continue to work.
4. Verify paired access after closing and reopening the app. If a response was lost, request a fresh invitation. Five wrong attempts block that invitation. Ten failures across the instance in a rolling ten-minute window block new exchanges until attempts age out. Regeneration, revocation and restart do not clear this budget.

The same-origin companion endpoint `POST /api/pair` exchanges a one-time proof for a separate bearer credential. Protect it like the existing API. Keep TLS and access controls in place. Never cache responses or log bodies, credentials, codes, QR images or full links. Only device credential hashes and failure timestamps persist on the server. Pairing is paused during observance and safety holds. There is no schema update or new port.

For promotion, record the verified image ID and revision, retain the previous image and stack privately, stop writers and verify a complete configuration backup. Promote that exact local image without rebuilding or pulling. Keep existing networking and the public URL. Check the dashboard and previously paired devices before pairing the Home Screen app. Rollback to a compatible schema-2 image preserves the existing credential store. Never restore an older backup without reviewing newer writes and revoked credentials.

## Mandatory isolation check before every deployment

1. Compare the live production and test definitions and the intended change. Verify distinct containers, published ports, image tags and isolated build inputs. Check the target stack and resolved mount sources, including aliases and nested paths.
2. Confirm test cannot access production storage. Never share a writable database. Prefer synthetic data. Sanitize any offline copy before first startup, remove live credentials and pairing tokens, and disable live synchronization.
3. Verify the companion public URL or legacy host and bound port. Never advertise production from test. Check the intended mapping and actual QR destination before pairing.
4. Stop if isolation is uncertain. Resolve discrepancies and obtain explicit approval for the target deployment.

## Test and release sequence

### Streamlined workflow for small features

For a small, well-defined change, agree on scope, acceptance checks and authorized actions up front. Use the standard sequence below for higher-risk work such as migrations or infrastructure changes.

1. In one approved pass implement on a feature branch, run automated tests, type checking, builds, offline E2E and whitespace checks, then commit and push after local success. Monitor Windows and Linux CI on the exact SHA. Stop on unexpected failures.
2. Build once from that SHA in the isolated test checkout with `bash docker/phase2c-test.sh build`. Record the revision label and image ID. Run `bash docker/phase2c-test.sh offline` and confirm the same ID after all three restarts. Record any explicitly waived tests.
3. With production approval, preserve the previous image and stack, stop writers and back up the complete configuration. Verify the backup and rollback path. Deploy the exact tested image through Portainer without pulling or rebuilding.
4. Confirm the running ID and perform focused physical acceptance on the affected devices. Record passed, skipped and outstanding checks separately. With integration and tag approval, preserve the deployed SHA in the annotated family tag and commit closeout documentation separately.

### Standard sequence

1. Complete local checks and feature acceptance tests. Record the approved revision and build a uniquely tagged candidate.
2. After the isolation check and test approval, update only the existing Portainer test stack. Inspect startup, migrations and logs. Validate the candidate on the actual touchscreen and an isolated companion. Record results.
3. Obtain approval for merges and the family tag. Verify that the production revision matches the tested candidate. Repeat testing if the deployed content changes.
4. Repeat isolation checks and obtain production approval. Record the previous image digest, stack settings and mounted data location privately. Retain the previous image and verify a consistent backup before upgrading.
5. Deploy the approved image through Portainer with the existing production mount. Inspect logs and migrations. Run the regression checks and record the deployed revision, image, date and outcome.

## Backup and rollback

SQLite uses WAL journaling. For a complete offline backup, stop the application cleanly during an approved maintenance window and copy the entire persistent configuration directory to protected storage outside the active mount. Copying only a live database file can lose recent writes. Verify recovery in isolation without connecting copied credentials to external services.

If rollback is needed, stop the affected application and preserve the current data first. Check whether the older image supports the migrated schema. If a matching backup is required, assess newer data loss and obtain explicit approval before restoring it. Restore the compatible image and configuration, verify mounts, then restart and repeat regression checks.

## Regression checks

**Outstanding** — The full simultaneous NAS and Raspberry Pi power-loss recovery test remains unverified. During an approved isolated simulation, verify automatic startup, kiosk reconnection and restoration of active Shabbat restrictions before input is accepted. A container restart alone does not cover this scenario.

- Verify family members, calendars, events, chores, lists, meals, settings and weather. Check persistence after restart and confirm expected synchronization without writing to live services from test.
- Verify touch input, dialogs, hidden cursor and toolbar, kiosk scaling, Pi boot and reconnection after container restart.
- Verify companion pairing and access against the intended environment. Check feature-specific acceptance criteria in [ROADMAP.md](ROADMAP.md).

## Kitchen production rehearsal

The proposed family-v1.6.0 kitchen release includes Phases 1–4 and 6. Upstream remains 0.8.0. Existing local events remain local. No advanced companion editing or bulk migration is included. Confirm the image revision label before any test. The [candidate helper](docker/phase2c-test.sh) and [Google harness](docker/google-phase1-acceptance.sh) both derive the image family version from committed metadata.

1. Obtain owner approval for the interruption. Save the current Portainer stack, exact image ID and restore instructions. Verify there is no other writer. Stop the previous container without removing it. Keep mount paths and keys private.
2. From a trusted, clean candidate checkout run `sudo bash docker/kitchen-rehearsal.sh CONTAINER PROFILE BACKUP_PARENT` with existing absolute paths, sufficient private storage for two profile copies and sufficient free memory for the database and WAL in 512 MiB scratch space. The helper requires a stopped container, its exact profile mount and a prebuilt candidate. It creates new private directories, compares cold files, records both image IDs and leaves both copies intact. It does not stop or start the original service. Protect backups against inherited NAS ACLs and verify a separate off-host copy.
3. The [database check](docker/kitchen-rehearsal.mjs) runs Node only with networking disabled, no key, read-only inputs and private temporary storage. It checks the cold copy with the previous runtime, executes the actual schema migration module on scratch data with the candidate and checks a separate restoration with the previous runtime. Expect schemas 3, 3 → 7, 3. Stop on a different initial version, file mismatch, integrity or foreign-key error, missing pairings, unexpected accounts or unresolved operations. The comparison covers every original column and row, including internal settings and paired-device data. Schema 6 can append protected outbox rows. This verifies database compatibility, not GUI startup, phone sessions or remote behavior. If service resumes before deployment, repeat the cold backup at cutover.
4. Provision a new independent 32-byte random key outside all profiles, root-owned with mode 0600 and a read-only single-file mount. Escrow separately and compare before authorizing. Never replace an existing key. Settings reports Google key encryption or OS protection only after storage validation. Unavailable storage and unreadable saved credentials retain errors. Camera and legacy keyring warnings are independent.
5. Check network boundaries, rollback readiness, available RAM and volume headroom before production. During representative initial synchronization observe container CPU, RAM, swap, restarts, SQLite and WAL growth. Stage one calendar initially. Stop expansion on memory pressure, repeated retries, unexpected mutations or UI stalls. Verify household data and existing phone pairing before OAuth. Use a production Web OAuth client with the exact companion HTTPS origin plus `/oauth/google/callback`. Approve identity on the dashboard. Never copy test credentials or registrations.
6. For host-network listener handover, pause test writers, remove the test hook origin and loopback mapping through its stack and leave test stopped. Do not revoke the Google grant. Confirm port release before starting production. Existing channels expire remotely. Independent databases, random identifiers and token checks reject old deliveries. Verify independent fresh list and event watches and actual notification delivery. No tunnel, DNS, companion Access or WAF change is required for this handover. If abandoning push, remove the hook origin and mapping on the affected stack. Confirm 60-second fallback. Undetected delivery loss can take until the five-minute safety poll. Use Sync now outside holds and check edge blocks, expiry, clock and account status before changing authorization.
7. Daily for the first week and weekly thereafter record aggregate outbox counts by state, oldest unresolved age, database and WAL size and available disk. Investigate persistent growth, queue stalls or blocked work. No pruning in this release. Preserve complete coordination groups and recovery history. Any later retention policy needs backup, restoration tests and explicit review. Prior to rollback stop writers, preserve schema 7 separately and reconcile possible remote changes. Restore the original stack, image and matching cold profile together. Keep Google disabled until reconciliation. Never replay a stale queue or downgrade a database in place.

Still open before production are the actual backup and restore rehearsal, independent key custody, trusted network verification including noVNC, representative load checks, final image verification and owner approval. Record any waived manual checks explicitly. Production OAuth and cutover require separate authorization.
