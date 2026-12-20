# Family deployment and recovery

Keep actual addresses, host paths, credentials, pairing URLs and backup locations in private operational records. Placeholders below are descriptive. Never paste secrets into logs or public issues.

Optional `DEPLOYMENT.local.md` may hold private infrastructure details. Never commit it or put credentials, tokens or pairing links in it. Git ignores this file, but the Dockerfile copies the build context. Use a clean build context that excludes local notes.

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

The separate Synology test repository is at `ea3cd4d`. The test container launched with the `family-v1.0.2` baseline image. The family verified distinct storage mounts and published ports, and both dashboards loaded. The test companion port remains unpublished. Recheck isolation before each deployment.

Full Synology functional testing, restart persistence and physical touchscreen checks remain outstanding. The hidden cursor complicates desktop noVNC testing. These results cover the baseline image only.

### Phase 1 verification for family-v1.0.3

Windows passed a clean locked install, native SQLite query, type checks, all 181 unit tests across 22 files, the full build and all 12 offline end-to-end suites. The offline runner excludes weather and news. Linux Docker installation, native loading and runtime tests for this lockfile remain outstanding. Repeat the isolation checks before any approved Synology testing.

## Local development

Verified Windows baseline on 2026-12-20 with NVM for Windows 1.2.2, active Node.js v22.24.0 (64-bit) and npm 10.9.9. Node.js 26.15.0 remains available through NVM. Check with `nvm list`, `node -v` and `npm -v` before installing. Prefer maintained Node 22.x releases to match Docker, CI and release workflows. The root package has no engines pin. Locked Vite 6.4.6, electron-vite 3.1.0, Vitest 3.2.6 and better-sqlite3 12.10.0 support Node 22. The SQLite package also declares Node 26 support. This does not establish full application compatibility on 26.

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

### Manual Windows acceptance — passed

The developer created a synthetic family member, a chore and a calendar event in the isolated profile. Selecting a text input opened the existing on-screen keyboard. After closing OpenSkyLight and reopening it through **OpenSkyLight: Start Local Development** in VS Code, all three records persisted. Repeat this check after runtime upgrades. Physical touchscreen behavior through noVNC still requires separate testing.

### Installation and verification

On Windows, npm downloads failed with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. With the verified Node 22 baseline, these process-local settings let npm use the Windows trusted certificate store. Use a fresh PowerShell terminal so existing Node options in other sessions are preserved. Keep TLS verification enabled.

```powershell
$env:NODE_USE_SYSTEM_CA = '1'
$env:NODE_OPTIONS = '--use-system-ca'
npm ci
```

Close the installation shell afterwards. The postinstall step rebuilds native SQLite for Electron. At revision `8b1bd1a`, type checking and the full build passed, and `npm test` passed all 181 tests in 22 files. The companion unit tests require loopback access to their own temporary server.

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

Use the approved Git tag `family-vX.Y.Z` as the family release identifier. Carry that exact value into the application's displayed family version and the Docker image tag for the same revision. Keep upstream package versions and updater conventions independent. Supply the family label through separate build metadata and retain upstream display behavior for builds without that label. Before promotion verify the displayed version, Git tag target and tagged image revision agree. Record the image digest privately.

## Mandatory isolation check before every deployment

1. Compare the live production and test definitions and the intended change. Verify distinct containers, published ports, image tags and isolated build inputs. Check the target stack and resolved mount sources, including aliases and nested paths.
2. Confirm test cannot access production storage. Never share a writable database. Prefer synthetic data. Sanitize any offline copy before first startup, remove live credentials and pairing tokens, and disable live synchronization.
3. Verify the companion host and external port. The server constructs pairing URLs from COMPANION_HOST and its bound port. A remapped test port can produce a production URL. Check the intended mapping before deployment and actual QR destination before pairing.
4. Stop if isolation is uncertain. Resolve discrepancies and obtain explicit approval for the target deployment.

## Test and release sequence

1. Complete local checks and feature acceptance tests. Record the approved revision and build a uniquely tagged candidate.
2. After the isolation check and test approval, recreate only the test container. Inspect startup, migrations and logs. Validate the candidate on the actual touchscreen and an isolated companion. Record results.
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
