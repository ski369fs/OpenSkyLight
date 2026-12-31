import type DatabaseType from 'better-sqlite3'

/**
 * Hand-rolled migrations driven by PRAGMA user_version so the SQL ships inside the
 * bundled main process (no migration folder to package). Append new entries only —
 * never edit an existing one once released.
 */
const MIGRATIONS: string[] = [
  // 001 — initial schema
  `
  CREATE TABLE people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'child',
    avatar_path TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE google_accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    refresh_token_enc BLOB,
    scopes TEXT,
    connected_at TEXT,
    last_refresh_error TEXT
  );

  CREATE TABLE calendars (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'local',
    google_account_id TEXT REFERENCES google_accounts(id),
    google_calendar_id TEXT,
    ics_url TEXT,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#0091FF',
    read_only INTEGER NOT NULL DEFAULT 0,
    visible INTEGER NOT NULL DEFAULT 1,
    sync_token TEXT,
    ics_etag TEXT,
    ics_last_modified TEXT,
    last_synced_at TEXT,
    sync_error TEXT,
    deleted_at TEXT
  );

  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL REFERENCES calendars(id),
    provider_event_id TEXT,
    etag TEXT,
    ical_uid TEXT,
    title TEXT NOT NULL DEFAULT '',
    description TEXT,
    location TEXT,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    tz TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0,
    rrule TEXT,
    rdates TEXT,
    exdates TEXT,
    recurring_event_id TEXT,
    original_start_at TEXT,
    status TEXT NOT NULL DEFAULT 'confirmed',
    dirty INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    remote_updated_at TEXT
  );
  CREATE INDEX idx_events_calendar_start ON events(calendar_id, start_at);
  CREATE INDEX idx_events_provider ON events(provider_event_id);
  CREATE INDEX idx_events_master ON events(recurring_event_id);

  CREATE TABLE event_people (
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    PRIMARY KEY (event_id, person_id)
  );

  CREATE TABLE sync_outbox (
    id TEXT PRIMARY KEY,
    entity TEXT NOT NULL DEFAULT 'event',
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    payload TEXT NOT NULL,
    base_etag TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE chores (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    icon TEXT,
    person_id TEXT REFERENCES people(id),
    stars_value INTEGER NOT NULL DEFAULT 1,
    schedule_rrule TEXT,
    due_date TEXT,
    routine TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE chore_completions (
    id TEXT PRIMARY KEY,
    chore_id TEXT NOT NULL REFERENCES chores(id),
    person_id TEXT NOT NULL REFERENCES people(id),
    due_date TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    stars_awarded INTEGER NOT NULL DEFAULT 0,
    UNIQUE (chore_id, due_date)
  );
  CREATE INDEX idx_completions_chore_date ON chore_completions(chore_id, due_date);

  CREATE TABLE star_ledger (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id),
    delta INTEGER NOT NULL,
    reason TEXT NOT NULL,
    ref_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE rewards (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    icon TEXT,
    cost_stars INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT
  );

  CREATE TABLE reward_redemptions (
    id TEXT PRIMARY KEY,
    reward_id TEXT NOT NULL REFERENCES rewards(id),
    person_id TEXT NOT NULL REFERENCES people(id),
    stars_spent INTEGER NOT NULL,
    redeemed_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
  );

  CREATE TABLE lists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#0091FF',
    kind TEXT NOT NULL DEFAULT 'custom',
    sort_order INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT
  );

  CREATE TABLE list_items (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES lists(id),
    text TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    checked_at TEXT,
    person_id TEXT REFERENCES people(id),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE recipes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    ingredients TEXT,
    instructions TEXT,
    image_path TEXT,
    tags TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE meal_slots (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    slot TEXT NOT NULL,
    recipe_id TEXT REFERENCES recipes(id),
    free_text TEXT,
    UNIQUE (date, slot)
  );
  CREATE INDEX idx_meal_slots_date ON meal_slots(date);

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 002 — Observance data is independent of family calendar events.
  `
  CREATE TABLE shabbat_publications (
    id TEXT PRIMARY KEY NOT NULL,
    scope TEXT NOT NULL,
    provider TEXT NOT NULL,
    retrieved_at TEXT NOT NULL,
    published_at TEXT,
    profile TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX idx_shabbat_retrieval ON shabbat_publications(scope, provider, retrieved_at);
  CREATE TABLE shabbat_periods (
    scope TEXT NOT NULL,
    entry TEXT NOT NULL,
    hebcal_id TEXT NOT NULL REFERENCES shabbat_publications(id),
    ksym_id TEXT REFERENCES shabbat_publications(id),
    period TEXT NOT NULL,
    resolution TEXT NOT NULL,
    PRIMARY KEY (scope, entry)
  );
  CREATE TABLE shabbat_overrides (
    scope TEXT NOT NULL,
    entry TEXT NOT NULL,
    boundary TEXT NOT NULL CHECK (boundary IN ('start','end')),
    instant TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual','imported')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, entry, boundary),
    FOREIGN KEY (scope, entry) REFERENCES shabbat_periods(scope, entry)
  );
  `,
  // 003 — Preserve legacy recipes and meal references. New rows carry import metadata.
  `
  CREATE TABLE recipe_details (
    recipe_id TEXT PRIMARY KEY NOT NULL REFERENCES recipes(id),
    url TEXT NOT NULL,
    content TEXT,
    opened TEXT
  );
  CREATE INDEX recipe_source ON recipe_details(url);
  CREATE TABLE recipe_imports (
    recipe_id TEXT PRIMARY KEY NOT NULL REFERENCES recipes(id),
    request_id TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 004 — Retain every legacy account and its bindings. Never guess between accounts.
  `
  ALTER TABLE google_accounts ADD COLUMN subject TEXT;
  ALTER TABLE google_accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
  UPDATE google_accounts SET is_primary = 1 WHERE (SELECT count(*) FROM google_accounts) = 1;
  CREATE UNIQUE INDEX google_subject ON google_accounts(subject);
  CREATE UNIQUE INDEX google_primary ON google_accounts(is_primary) WHERE is_primary = 1;
  `,
  // 005 — Account-scoped catalog. Preserve ambiguous records for review.
  `
  ALTER TABLE calendars ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE calendars ADD COLUMN allow_editing INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN access_role TEXT;
  ALTER TABLE calendars ADD COLUMN google_bg TEXT;
  ALTER TABLE calendars ADD COLUMN google_fg TEXT;
  ALTER TABLE calendars ADD COLUMN google_zone TEXT;
  ALTER TABLE calendars ADD COLUMN google_hidden INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN google_primary INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN color_override TEXT;
  ALTER TABLE calendars ADD COLUMN legacy_color INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN metadata_at TEXT;
  ALTER TABLE calendars ADD COLUMN is_new INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN writes_paused INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE events ADD COLUMN blocked_reason TEXT;
  ALTER TABLE events ADD COLUMN google_color_id TEXT;
  UPDATE calendars SET allow_editing=1-read_only, legacy_color=1 WHERE provider='google';
  UPDATE calendars SET quarantined=1 WHERE provider='google' AND deleted_at IS NULL AND
    (google_account_id IS NULL OR coalesce(google_calendar_id,'')='' OR
    (google_account_id,google_calendar_id) IN (SELECT google_account_id,google_calendar_id FROM calendars
      WHERE provider='google' AND deleted_at IS NULL GROUP BY google_account_id,google_calendar_id HAVING count(*)>1));
  UPDATE events SET blocked_reason='remote_instance_identity_conflict'
    WHERE calendar_id IN (SELECT id FROM calendars WHERE provider='google') AND (
      (calendar_id,provider_event_id) IN (SELECT calendar_id,provider_event_id FROM events
        WHERE provider_event_id IS NOT NULL GROUP BY calendar_id,provider_event_id HAVING count(*)>1)
      OR (original_start_at IS NOT NULL AND recurring_event_id IS NULL)
      OR (recurring_event_id IS NOT NULL AND (
        original_start_at IS NULL OR julianday(original_start_at) IS NULL OR
        NOT EXISTS(SELECT 1 FROM events m WHERE m.id=events.recurring_event_id AND m.calendar_id=events.calendar_id
          AND m.recurring_event_id IS NULL AND m.deleted_at IS NULL) OR
        (calendar_id,recurring_event_id,julianday(original_start_at)) IN (
          SELECT calendar_id,recurring_event_id,julianday(original_start_at) FROM events WHERE recurring_event_id IS NOT NULL
          GROUP BY calendar_id,recurring_event_id,julianday(original_start_at) HAVING count(*)>1)
      )));
  `,
  // 006 — Keep legacy payloads intact. A dirty flag cannot establish the outcome of an earlier request.
  `
  ALTER TABLE sync_outbox ADD COLUMN account_id TEXT;
  ALTER TABLE sync_outbox ADD COLUMN calendar_id TEXT;
  ALTER TABLE sync_outbox ADD COLUMN remote_calendar TEXT;
  ALTER TABLE sync_outbox ADD COLUMN remote_id TEXT;
  ALTER TABLE sync_outbox ADD COLUMN master_id TEXT;
  ALTER TABLE sync_outbox ADD COLUMN original_start TEXT;
  ALTER TABLE sync_outbox ADD COLUMN baseline TEXT;
  ALTER TABLE sync_outbox ADD COLUMN fields TEXT;
  ALTER TABLE sync_outbox ADD COLUMN remote TEXT;
  ALTER TABLE sync_outbox ADD COLUMN state TEXT NOT NULL DEFAULT 'blocked';
  ALTER TABLE sync_outbox ADD COLUMN reason TEXT DEFAULT 'legacy_unverified';
  ALTER TABLE sync_outbox ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE calendars ADD COLUMN retry_at TEXT;
  ALTER TABLE calendars ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX outbox_event ON sync_outbox(entity_id,state);
  CREATE INDEX outbox_due ON sync_outbox(calendar_id,state,next_attempt_at);
  UPDATE sync_outbox SET
    calendar_id=(SELECT calendar_id FROM events WHERE id=entity_id),
    remote_id=(SELECT provider_event_id FROM events WHERE id=entity_id),
    master_id=(SELECT recurring_event_id FROM events WHERE id=entity_id),
    original_start=(SELECT original_start_at FROM events WHERE id=entity_id)
    WHERE entity='event';
  UPDATE sync_outbox SET account_id=(SELECT google_account_id FROM calendars WHERE id=calendar_id),
    remote_calendar=(SELECT google_calendar_id FROM calendars WHERE id=calendar_id)
    WHERE entity='event';
  INSERT INTO sync_outbox(id,entity_id,op,payload,base_etag,created_at,account_id,calendar_id,remote_calendar,
    remote_id,master_id,original_start,state,reason)
  SELECT lower(hex(randomblob(16))),e.id,'unknown',
    json_object('title',e.title,'description',e.description,'location',e.location,'startAt',e.start_at,
      'endAt',e.end_at,'tz',e.tz,'allDay',e.all_day,'rrule',e.rrule,'exdates',e.exdates,'rdates',e.rdates,
      'deletedAt',e.deleted_at,'status',e.status,'personIds',(SELECT json_group_array(person_id) FROM event_people WHERE event_id=e.id)),
    e.etag,e.updated_at,c.google_account_id,c.id,c.google_calendar_id,e.provider_event_id,e.recurring_event_id,
    e.original_start_at,'blocked',coalesce(e.blocked_reason,'legacy_unverified')
  FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE e.dirty=1 AND c.provider='google'
    AND NOT EXISTS(SELECT 1 FROM sync_outbox WHERE entity='event' AND entity_id=e.id);
  CREATE TRIGGER preserve_google_conflict AFTER UPDATE OF blocked_reason ON events
  WHEN NEW.blocked_reason IS NOT NULL AND NEW.dirty=1
  BEGIN
    UPDATE sync_outbox SET state='blocked',reason=NEW.blocked_reason WHERE entity='event'
      AND entity_id=NEW.id AND state NOT IN ('done','blocked','uncertain');
  END;
  `,
  // 007 — Grouped outbox writes and disposable watch metadata.
  `
  ALTER TABLE sync_outbox ADD COLUMN coordination TEXT;
  ALTER TABLE sync_outbox ADD COLUMN depends_on TEXT;
  ALTER TABLE events ADD COLUMN series_safe INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX coordinated_jobs ON sync_outbox(coordination);
  CREATE TRIGGER protect_incomplete BEFORE DELETE ON sync_outbox
    WHEN OLD.coordination IS NOT NULL AND EXISTS (
      SELECT 1 FROM sync_outbox WHERE coordination=OLD.coordination AND state!='done')
    BEGIN SELECT RAISE(ABORT,'Incomplete coordinated operation'); END;
  -- No pairing guesses. Hold only unresolved recurring inserts and structural
  -- series edits where a replacement or a cap could have been submitted.
  UPDATE sync_outbox SET state='blocked',reason='legacy_series_review'
    WHERE entity='event' AND state IN ('pending','uncertain') AND
    CASE WHEN json_valid(payload) THEN
      (op='create' AND json_extract(payload,'$.rrule') IS NOT NULL) OR
      (op='update' AND CASE WHEN json_valid(baseline) THEN
        json_extract(baseline,'$.rrule') IS NOT NULL AND
        json_extract(payload,'$.rrule') IS NOT json_extract(baseline,'$.rrule') END)
    END;
  CREATE TABLE google_watches (
    id TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, target TEXT NOT NULL,
    binding TEXT NOT NULL, digest TEXT NOT NULL, resource TEXT, expires INTEGER NOT NULL,
    registered INTEGER NOT NULL, confirmed INTEGER NOT NULL, pending INTEGER NOT NULL,
    sequence TEXT NOT NULL, renew INTEGER NOT NULL
  );
  `
]

export function runMigrations(sqlite: DatabaseType.Database): void {
  const current = sqlite.pragma('user_version', { simple: true }) as number
  for (let v = current; v < MIGRATIONS.length; v++) {
    sqlite.transaction(() => {
      sqlite.exec(MIGRATIONS[v])
      sqlite.pragma(`user_version = ${v + 1}`)
    })()
  }
}
