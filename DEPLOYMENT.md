# Family deployment and recovery

Keep actual addresses, host paths, credentials, pairing URLs and backup locations in private operational records. Placeholders below are descriptive. Never paste secrets into logs or public issues.

Optional `DEPLOYMENT.local.md` may hold private infrastructure details. Never commit it or put credentials, tokens or pairing links in it. Git ignores this file, but the Dockerfile copies the build context. Use a clean build context that excludes local notes.

## What is verified

Repository files describe the following build and runtime configuration. They do not establish the live Portainer settings.

- Build from the repository root with [docker/Dockerfile](docker/Dockerfile). The image uses Node 22 Bookworm, npm ci and the application build. Preserve the dedicated kiosk.html and [kiosk.css](docker/kiosk.css).
- [start.sh](docker/start.sh) launches Xvfb at 1920×1080 on display :99, Openbox, localhost-only x11vnc, websockify/noVNC and Electron in kiosk mode. Preserve the hidden cursor and toolbar.
- [compose.example.yml](compose.example.yml) uses Asia/Jerusalem, internal ports 6080 and 8420 and a persistent mount at `/root/.config/openskylight`. The database is `openskylight.db` in this directory. Keep raw VNC unpublished and restrict dashboard and companion access to trusted networks. The VNC server runs without a password.

## Reported environment and unverified configuration

The family reports Synology Docker managed through Portainer and a Raspberry Pi 3 launching Chromium on boot. Verify live settings privately before deployment. Record the exact Pi startup command, kiosk URL parameters, scaling and reconnect behavior privately.

| Item | Production placeholder | Test placeholder |
| --- | --- | --- |
| Container | `<PROD_CONTAINER>` | `<TEST_CONTAINER>` |
| Build context | `<PROD_SOURCE>` | `<TEST_SOURCE>` |
| Persistent host directory | `<PROD_CONFIG>` | `<TEST_CONFIG>` |
| Kiosk | `http://<HOST>:<PROD_VNC>/kiosk.html` | `http://<HOST>:<TEST_VNC>/kiosk.html` |
| Companion | `http://<HOST>:<PROD_API>/` | `http://<HOST>:<TEST_API>/` |

Separate build contexts and test storage are proposed safeguards. Actual isolation has not been verified.

## Local development

Windows currently has Node.js 26.15.0 and npm 11.21.3 as reported by the developer. **Recommend a maintained Node.js 22.x patch release** for reproducibility with Docker, CI and release workflows. The root package has no engines pin. Locked Vite 6.4.3, electron-vite 3.1.0, Vitest 3.2.6 and better-sqlite3 12.10.0 support Node 22. The SQLite package also declares Node 26 support. This does not establish full application compatibility on 26.

For future approved development, use an isolated application profile. The normal Windows database is under `%APPDATA%/openskylight`. Keep native SQLite dependencies built for Electron using the project's postinstall process.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install locked dependencies for a clean setup |
| `npm run dev` | Start windowed Electron development |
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
