import { sql } from 'drizzle-orm'
import { sqliteTable, text, integer, blob, index, uniqueIndex, primaryKey, foreignKey } from 'drizzle-orm/sqlite-core'
import type { ShabbatConfig } from '@shared/shabbat'
import type { Observance, Boundary } from '../services/shabbat/hebcal'
import type { Publication } from '../services/shabbat/ksym'
import type { Comparison } from '../services/shabbat/resolve'

/** All timestamps are UTC ISO-8601 strings; calendar dates are YYYY-MM-DD; booleans are 0/1 ints. */

export const people = sqliteTable('people', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  role: text('role', { enum: ['parent', 'child'] }).notNull().default('child'),
  avatarPath: text('avatar_path'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  deletedAt: text('deleted_at')
})

export const googleAccounts = sqliteTable('google_accounts', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  subject: text('subject'),
  primary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
  refreshTokenEnc: blob('refresh_token_enc', { mode: 'buffer' }),
  scopes: text('scopes'),
  connectedAt: text('connected_at'),
  lastRefreshError: text('last_refresh_error')
}, t => [
  uniqueIndex('google_subject').on(t.subject),
  uniqueIndex('google_primary').on(t.primary).where(sql`${t.primary} = 1`)
])

export const calendars = sqliteTable('calendars', {
  id: text('id').primaryKey(),
  provider: text('provider', { enum: ['local', 'google', 'ics'] }).notNull().default('local'),
  googleAccountId: text('google_account_id').references(() => googleAccounts.id),
  googleCalendarId: text('google_calendar_id'),
  icsUrl: text('ics_url'),
  name: text('name').notNull(),
  color: text('color').notNull().default('#0091FF'),
  readOnly: integer('read_only', { mode: 'boolean' }).notNull().default(false),
  visible: integer('visible', { mode: 'boolean' }).notNull().default(true),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  allowEditing: integer('allow_editing', { mode: 'boolean' }).notNull().default(false),
  accessRole: text('access_role'),
  googleBg: text('google_bg'),
  googleFg: text('google_fg'),
  googleZone: text('google_zone'),
  googleHidden: integer('google_hidden', { mode: 'boolean' }).notNull().default(false),
  googlePrimary: integer('google_primary', { mode: 'boolean' }).notNull().default(false),
  colorOverride: text('color_override'),
  legacyColor: integer('legacy_color', { mode: 'boolean' }).notNull().default(false),
  metadataAt: text('metadata_at'),
  isNew: integer('is_new', { mode: 'boolean' }).notNull().default(false),
  quarantined: integer('quarantined', { mode: 'boolean' }).notNull().default(false),
  writesPaused: integer('writes_paused', { mode: 'boolean' }).notNull().default(false),
  generation: integer('generation').notNull().default(0),
  syncToken: text('sync_token'),
  icsEtag: text('ics_etag'),
  icsLastModified: text('ics_last_modified'),
  lastSyncedAt: text('last_synced_at'),
  syncError: text('sync_error'),
  retryAt: text('retry_at'),
  failures: integer('failures').notNull().default(0),
  deletedAt: text('deleted_at')
})

export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    calendarId: text('calendar_id').notNull().references(() => calendars.id),
    seriesSafe: integer('series_safe', { mode: 'boolean' }).notNull().default(false),
    blockedReason: text('blocked_reason'),
    googleColorId: text('google_color_id'),
    providerEventId: text('provider_event_id'),
    etag: text('etag'),
    icalUid: text('ical_uid'),
    title: text('title').notNull().default(''),
    description: text('description'),
    location: text('location'),
    startAt: text('start_at').notNull(),
    endAt: text('end_at').notNull(),
    tz: text('tz').notNull(),
    allDay: integer('all_day', { mode: 'boolean' }).notNull().default(false),
    rrule: text('rrule'),
    rdates: text('rdates'), // JSON string[]
    exdates: text('exdates'), // JSON string[]
    recurringEventId: text('recurring_event_id'),
    originalStartAt: text('original_start_at'),
    status: text('status', { enum: ['confirmed', 'cancelled'] }).notNull().default('confirmed'),
    dirty: integer('dirty', { mode: 'boolean' }).notNull().default(false),
    deletedAt: text('deleted_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    remoteUpdatedAt: text('remote_updated_at')
  },
  (t) => [
    index('idx_events_calendar_start').on(t.calendarId, t.startAt),
    index('idx_events_provider').on(t.providerEventId),
    index('idx_events_master').on(t.recurringEventId)
  ]
)

export const eventPeople = sqliteTable(
  'event_people',
  {
    eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
    personId: text('person_id').notNull().references(() => people.id, { onDelete: 'cascade' })
  },
  (t) => [primaryKey({ columns: [t.eventId, t.personId] })]
)

export const syncOutbox = sqliteTable('sync_outbox', {
  id: text('id').primaryKey(),
  entity: text('entity').notNull().default('event'),
  coordination: text('coordination'),
  dependsOn: text('depends_on'),
  entityId: text('entity_id').notNull(),
  op: text('op', { enum: ['create', 'update', 'delete', 'unknown'] }).notNull(),
  accountId: text('account_id'),
  calendarId: text('calendar_id'),
  remoteCalendar: text('remote_calendar'),
  remoteId: text('remote_id'),
  masterId: text('master_id'),
  originalStart: text('original_start'),
  baseline: text('baseline'),
  fields: text('fields'),
  remote: text('remote'),
  state: text('state').notNull().default('blocked'),
  reason: text('reason').default('legacy_unverified'),
  revision: integer('revision').notNull().default(1),
  payload: text('payload').notNull(), // JSON snapshot
  baseEtag: text('base_etag'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: text('next_attempt_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull()
}, t => [index('outbox_event').on(t.entityId, t.state), index('outbox_due').on(t.calendarId, t.state, t.nextAttemptAt)])

export const chores = sqliteTable('chores', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  icon: text('icon'),
  personId: text('person_id').references(() => people.id),
  starsValue: integer('stars_value').notNull().default(1),
  scheduleRrule: text('schedule_rrule'),
  dueDate: text('due_date'),
  routine: text('routine', { enum: ['morning', 'evening'] }),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  deletedAt: text('deleted_at')
})

export const choreCompletions = sqliteTable(
  'chore_completions',
  {
    id: text('id').primaryKey(),
    choreId: text('chore_id').notNull().references(() => chores.id),
    personId: text('person_id').notNull().references(() => people.id),
    dueDate: text('due_date').notNull(),
    completedAt: text('completed_at').notNull(),
    starsAwarded: integer('stars_awarded').notNull().default(0)
  },
  (t) => [index('idx_completions_chore_date').on(t.choreId, t.dueDate)]
)

export const starLedger = sqliteTable('star_ledger', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => people.id),
  delta: integer('delta').notNull(),
  reason: text('reason', { enum: ['chore', 'redemption', 'manual_adjust'] }).notNull(),
  refId: text('ref_id'),
  createdAt: text('created_at').notNull()
})

export const rewards = sqliteTable('rewards', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  icon: text('icon'),
  costStars: integer('cost_stars').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  deletedAt: text('deleted_at')
})

export const rewardRedemptions = sqliteTable('reward_redemptions', {
  id: text('id').primaryKey(),
  rewardId: text('reward_id').notNull().references(() => rewards.id),
  personId: text('person_id').notNull().references(() => people.id),
  starsSpent: integer('stars_spent').notNull(),
  redeemedAt: text('redeemed_at').notNull(),
  status: text('status', { enum: ['pending', 'granted'] }).notNull().default('pending')
})

export const lists = sqliteTable('lists', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  color: text('color').notNull().default('#0091FF'),
  kind: text('kind', { enum: ['grocery', 'todo', 'custom'] }).notNull().default('custom'),
  sortOrder: integer('sort_order').notNull().default(0),
  deletedAt: text('deleted_at')
})

export const listItems = sqliteTable('list_items', {
  id: text('id').primaryKey(),
  listId: text('list_id').notNull().references(() => lists.id),
  text: text('text').notNull(),
  checked: integer('checked', { mode: 'boolean' }).notNull().default(false),
  checkedAt: text('checked_at'),
  personId: text('person_id').references(() => people.id),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull()
})

export const recipes = sqliteTable('recipes', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  ingredients: text('ingredients'), // JSON string[]
  instructions: text('instructions'),
  imagePath: text('image_path'),
  tags: text('tags'), // JSON string[]
  createdAt: text('created_at').notNull(),
  deletedAt: text('deleted_at')
})

export const recipeDetails = sqliteTable('recipe_details', {
  recipeId: text('recipe_id').primaryKey().references(() => recipes.id),
  url: text('url').notNull(),
  content: text('content'),
  opened: text('opened')
}, t => [index('recipe_source').on(t.url)])

export const recipeImports = sqliteTable('recipe_imports', {
  recipeId: text('recipe_id').primaryKey().references(() => recipes.id),
  requestId: text('request_id').notNull().unique(),
  status: text('status').notNull(),
  message: text('message'),
  attempts: integer('attempts').notNull().default(0)
})

export const mealSlots = sqliteTable(
  'meal_slots',
  {
    id: text('id').primaryKey(),
    date: text('date').notNull(),
    slot: text('slot', { enum: ['breakfast', 'lunch', 'dinner', 'snack'] }).notNull(),
    recipeId: text('recipe_id').references(() => recipes.id),
    freeText: text('free_text')
  },
  (t) => [index('idx_meal_slots_date').on(t.date)]
)

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull() // JSON
})

export const shabbatPublications = sqliteTable('shabbat_publications', {
  id: text('id').primaryKey(),
  scope: text('scope').notNull(),
  provider: text('provider', { enum: ['hebcal', 'ksym'] }).notNull(),
  retrievedAt: text('retrieved_at').notNull(),
  publishedAt: text('published_at'),
  profile: text('profile', { mode: 'json' }).$type<ShabbatConfig>().notNull(),
  payload: text('payload', { mode: 'json' }).$type<Observance[] | Publication>().notNull()
}, t => [index('idx_shabbat_retrieval').on(t.scope, t.provider, t.retrievedAt)])

export const shabbatPeriods = sqliteTable('shabbat_periods', {
  scope: text('scope').notNull(),
  entry: text('entry').notNull(),
  hebcalId: text('hebcal_id').notNull().references(() => shabbatPublications.id),
  ksymId: text('ksym_id').references(() => shabbatPublications.id),
  period: text('period', { mode: 'json' }).$type<Observance>().notNull(),
  resolution: text('resolution', { mode: 'json' }).$type<Comparison>().notNull()
}, t => [primaryKey({ columns: [t.scope, t.entry] })])

export const shabbatOverrides = sqliteTable('shabbat_overrides', {
  scope: text('scope').notNull(),
  entry: text('entry').notNull(),
  boundary: text('boundary').$type<Boundary>().notNull(),
  instant: text('instant').notNull(),
  source: text('source', { enum: ['manual', 'imported'] }).notNull(),
  updatedAt: text('updated_at').notNull()
}, t => [
  primaryKey({ columns: [t.scope, t.entry, t.boundary] }),
  foreignKey({ columns: [t.scope, t.entry], foreignColumns: [shabbatPeriods.scope, shabbatPeriods.entry] })
])

export const watches = sqliteTable('google_watches', {
  id: text('id').primaryKey(),
  account: text('account').notNull(),
  target: text('target').notNull(),
  binding: text('binding').notNull(),
  digest: text('digest').notNull(),
  resource: text('resource'),
  expires: integer('expires').notNull(),
  registered: integer('registered', { mode: 'boolean' }).notNull(),
  confirmed: integer('confirmed', { mode: 'boolean' }).notNull(),
  pending: integer('pending', { mode: 'boolean' }).notNull(),
  sequence: text('sequence').notNull(),
  renew: integer('renew').notNull()
})
