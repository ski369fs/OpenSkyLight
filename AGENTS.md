# OpenSkyLight Family Edition

Read [ROADMAP.md](ROADMAP.md) for feature scope and [DEPLOYMENT.md](DEPLOYMENT.md) for environment, testing and recovery procedures. Keep the upstream README useful for general setup.

## Working agreement

- Inspect the current branch, working tree and existing implementations first. Preserve user changes, production data and upstream compatibility. Keep dependencies minimal and avoid unrelated refactoring.
- Start each approved feature on a separate branch from the latest approved `development`. Integrate through `development` into `main`. Use `family-vX.Y.Z` for family releases.
- Obtain explicit approval before committing, pushing, merging, tagging or deploying to either environment. Implementation approval alone does not authorize publication or deployment.
- Follow local naming, formatting and indentation. Use tabs for new code where consistent with the surrounding file. Keep opening braces on the same line.
- Keep private addresses, host paths, credentials, tokens, pairing links, database copies and backups out of public documentation and version control.

## Upstream synchronization

1. Preserve the `upstream` remote. Fetch without merging and create a separate `integration/upstream-YYYY-MM-DD` branch from clean, approved `development`.
2. Review incoming commits and diffs against the common ancestor with `upstream/main`. Check dependency changes, migrations, settings, release metadata and kiosk customizations.
3. With approval, integrate the reviewed upstream revision on that branch. Resolve conflicts individually, preserving family behavior and released migration history. Stop for review if migration versions collide.
4. Complete local checks and approved isolated container regression tests before requesting a merge into `development`. Never automatically merge upstream changes into production. Follow the normal family release process.

## Architecture and data

- Keep business logic and database access in Electron main services. Use the preload bridge, typed IPC contracts and Zod validation. Follow existing TanStack Query and Zustand patterns in the React renderer.
- The mobile companion is a separate web app. Preserve native mobile keyboards, pairing and bearer authentication. Validate requests and expose only needed operations.
- Keep Drizzle definitions and append-only migrations in `src/main/db` synchronized. Never edit released migrations. Test upgrades on isolated copies and preserve IDs, settings and existing records.
- Update AppSettings, DEFAULT_SETTINGS, validation and handlers together. Saved settings merge shallowly. Supply missing nested defaults for older records and keep internal keys out of renderer responses.

## Family requirements

- Design for a 15.6-inch touchscreen scaled through noVNC. Test actual touch targets, dialogs, contrast, scrolling and mixed Hebrew/English text. Preserve the dedicated kiosk page, hidden cursor and toolbar, startup behavior and persistent volume.
- Extend Osk.tsx and react-simple-keyboard. Reuse Open-Meteo and share compact weather rendering between the dashboard and Shabbat Mode.
- Use Asia/Jerusalem and Hebcal's Israel holiday calendar. Resolve each boundary from date-specific overrides, then validated KSYM times, then Hebcal. Keep the printed Modi'in calendar as a full-year validation reference before activation. Never hardcode unverified offsets or overwrite manual overrides.
- Treat recipe URLs and imported content as untrusted. Apply the server-side fetch restrictions in the roadmap.

## Verification and reporting

Run relevant local checks from DEPLOYMENT.md. Verify isolation before any deployment and complete test-container checks before production. Report files changed, checks and results, untested behavior, data or configuration impacts and remaining risks. Update the roadmap for approved scope changes and the deployment guide for operational changes.
