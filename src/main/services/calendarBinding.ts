import { sql } from 'drizzle-orm'
import { calendars } from '../db/schema'

// Disconnect and replacement archive a binding without deleting its events or outbox.
export const currentBinding = sql`(${calendars.provider} <> 'google' OR ${calendars.googleAccountId} IN
  (SELECT id FROM google_accounts WHERE is_primary = 1))`
