import { z } from 'zod'
import type { createRecipeService } from '../services/recipeService'
import { ipcMain, BrowserWindow, dialog } from 'electron'
import { writeFile } from 'node:fs/promises'
import { DateTime } from 'luxon'
import type { ZodType } from 'zod'
import { ZodError } from 'zod'
import { familyVersion } from '../../../package.json'
import { trustedSender } from '../rendererSecurity'
import type { IpcChannel, IpcContract, IpcResult } from '@shared/ipc/contract'
import * as s from '@shared/ipc/schemas'
import { AppError } from '../services/errors'
import type { SettingsService } from '../services/settingsService'
import type { createShabbatService } from '../services/shabbat/schedule'
import type { ObservanceController } from '../services/shabbat/controller'
import { shabbatRequest } from '@shared/shabbat'
import type { PeopleService } from '../services/peopleService'
import type { CalendarService } from '../services/calendarService'
import type { EventService } from '../services/eventService'
import type { GoogleAuth } from '../sync/googleAuth'
import type { GoogleSync } from '../sync/googleSync'
import type { IcsSync } from '../sync/icsSync'
import type { SyncManager } from '../sync/scheduler'
import type { WeatherService } from '../services/weatherService'
import type { AuthService } from '../services/authService'
import type { ChoresService } from '../services/choresService'
import type { RewardsService } from '../services/rewardsService'
import type { ListsService } from '../services/listsService'
import type { MealsService } from '../services/mealsService'
import type { Kiosk } from '../kiosk/kiosk'
import { secretsStoredAsPlainText } from '../secretStorage'
import type { Updater } from '../updater'
import type { RssService } from '../services/rssService'
import type { CameraService } from '../services/cameraService'
import type { BirdNetService } from '../services/birdnetService'
import type { CompanionServer } from '../companion/companionServer'

export interface Services {
  recipes: ReturnType<typeof createRecipeService>
  settings: SettingsService
  shabbat: ReturnType<typeof createShabbatService>
  observance: ObservanceController
  people: PeopleService
  calendars: CalendarService
  events: EventService
  googleAuth: GoogleAuth
  googleSync: GoogleSync
  icsSync: IcsSync
  syncManager: SyncManager
  weather: WeatherService
  auth: AuthService
  chores: ChoresService
  rewards: RewardsService
  lists: ListsService
  meals: MealsService
  kiosk: Kiosk
  updater: Updater
  rss: RssService
  camera: CameraService
  birdnet: BirdNetService
  companion: CompanionServer
}

/**
 * Channels behind the parental PIN gate. Enforced here in the main process —
 * the renderer's lock screen is UX, this is the security boundary.
 */
const PARENT_GATED: Set<IpcChannel> = new Set([
  'settings:set',
  'settings:shabbat',
  'auth:setPin',
  'google:review',
  'google:confirm',
  'google:cancel',
  'google:connect',
  'google:disconnect',
  'google:resolve',
  'google:configure',
  'google:catalog',
  'google:refresh',
  'ics:add',
  'calendars:create',
  'calendars:update',
  'calendars:delete',
  'people:create',
  'people:update',
  'people:delete',
  'chores:create',
  'chores:update',
  'chores:delete',
  'rewards:create',
  'rewards:update',
  'rewards:delete',
  'rewards:grant',
  'screensaver:pickFolder',
  'camera:add',
  'camera:remove',
  'companion:issueToken',
  'companion:unpairAll'
])

/** Channels that mutate data, mapped to the domain the renderer should refetch. */
type MutationDomain = 'events' | 'people' | 'calendars' | 'settings' | 'lists' | 'meals' | 'chores'
const MUTATION_DOMAINS: Partial<Record<IpcChannel, MutationDomain>> = {
  'settings:set': 'settings',
  'people:create': 'people',
  'people:update': 'people',
  'people:delete': 'people',
  'calendars:create': 'calendars',
  'calendars:update': 'calendars',
  'calendars:delete': 'calendars',
  'events:create': 'events',
  'events:update': 'events',
  'events:move': 'events',
  'events:delete': 'events',
  'google:confirm': 'calendars',
  'google:disconnect': 'calendars',
  'google:resolve': 'calendars',
  'google:configure': 'calendars',
  'calendars:preferences': 'calendars',
  'calendars:default': 'settings',
  'ics:add': 'calendars',
  'lists:create': 'lists',
  'lists:update': 'lists',
  'lists:delete': 'lists',
  'listItems:add': 'lists',
  'listItems:toggle': 'lists',
  'listItems:delete': 'lists',
  'listItems:clearChecked': 'lists',
  'meals:set': 'meals',
  'chores:create': 'chores',
  'chores:update': 'chores',
  'chores:delete': 'chores',
  'chores:complete': 'chores',
  'chores:uncomplete': 'chores'
}

export function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel, payload)
  }
}

interface ChannelEntry {
  schema: ZodType | null
  fn: (req: unknown) => unknown
}
export type ChannelTable = Map<IpcChannel, ChannelEntry>

const duringObservance = new Set<IpcChannel>([
  'settings:observance', 'settings:recoveryHold', 'settings:authorizeRecovery', 'settings:recoverObservance',
  'weather:get', 'auth:lock', 'camera:stop'
])

/**
 * Run one request through the full pipeline: gate → validate → handler →
 * change broadcast → envelope. Shared by ipcMain (gate: 'pin') and the
 * companion HTTP server (gate: 'none' — limited to the companion allowlist).
 */
export async function dispatch<K extends IpcChannel>(
  services: Services,
  table: ChannelTable,
  channel: K,
  payload: unknown,
  opts: { gate: 'pin' | 'none' }
): Promise<IpcResult<IpcContract[K]['res']>> {
  if (opts.gate === 'none' && (channel.startsWith('google:') || channel.startsWith('calendars:') ||
      (channel.startsWith('events:') && channel !== 'events:getOccurrences'))) {
    return { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown channel' } }
  }
  const entry = table.get(channel)
  if (!entry) return { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown channel' } }
  try {
    if (services.observance.signal().aborted && !duringObservance.has(channel)) {
      throw new AppError('LOCKED', 'Unavailable during observance')
    }
    if (opts.gate === 'pin' && PARENT_GATED.has(channel)) services.auth.assertUnlocked()
    const req = entry.schema ? entry.schema.parse(payload) : payload
    const data = (await entry.fn(req)) as IpcContract[K]['res']
    const domain = MUTATION_DOMAINS[channel]
    if ((domain === 'events' || domain === 'calendars') && !services.observance.signal().aborted) {
      services.syncManager?.wake?.()
      services.companion?.invalidateCalendars?.()
    }
    if (domain) broadcast('push:dataChanged', { domain })
    return { ok: true, data }
  } catch (err) {
    if (err instanceof AppError) {
      return { ok: false, error: { code: err.code, message: err.message } }
    }
    if (err instanceof ZodError) {
      return { ok: false, error: { code: 'INVALID', message: err.issues[0]?.message ?? 'Invalid input' } }
    }
    if (channel.startsWith('google:')) console.error(`[ipc] ${channel} failed`)
    else console.error(`[ipc] ${channel} failed:`, err)
    return { ok: false, error: { code: 'INTERNAL', message: 'Something went wrong' } }
  }
}

export function registerIpcHandlers(services: Services, table: ChannelTable): void {
  for (const channel of table.keys()) {
    ipcMain.handle(channel, (event, payload) => {
      if (!trustedSender(event)) return { ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted renderer' } }
      return dispatch(services, table, channel, payload, { gate: 'pin' })
    })
  }
}

/** The single channel → {schema, handler} map consumed by ipcMain AND the companion HTTP API. */
export function buildChannelTable(services: Services): ChannelTable {
  const table: ChannelTable = new Map()
  function handle<K extends IpcChannel>(
    channel: K,
    schema: ZodType | null,
    fn: (req: IpcContract[K]['req']) => IpcContract[K]['res'] | Promise<IpcContract[K]['res']>
  ): void {
    table.set(channel, { schema, fn: fn as (req: unknown) => unknown })
  }

  const recipeId = z.object({ id: z.string().min(1).max(128) })
  handle('recipes:list', null, () => services.recipes.list())
  handle('recipes:import', z.object({ url: z.string().min(1).max(4096), requestId: z.uuid() }),
    req => services.recipes.submit(req.url, req.requestId))
  handle('recipes:get', recipeId, req => services.recipes.get(req.id))
  handle('recipes:open', recipeId, req => services.recipes.open(req.id))
  handle('recipes:read', recipeId, req => services.recipes.read(req.id))
  handle('recipes:delete', recipeId, req => services.recipes.remove(req.id))
  handle('recipes:cooking', z.object({ active: z.boolean() }), req => services.kiosk.cooking(req.active))

  handle('app:getInfo', null, () => ({
    version: familyVersion,
    platform: process.platform,
    zone: DateTime.local().zoneName ?? 'UTC',
    plaintextSecrets: secretsStoredAsPlainText()
  }))
  handle('app:installUpdate', null, () => services.updater.quitAndInstall())

  handle('settings:observance', null, () => services.observance.evaluate())
  handle('settings:recoveryHold', s.recoveryHoldSchema, req => services.observance.recoveryHold(req.action))
  handle('settings:authorizeRecovery', s.pinVerifySchema, req => services.observance.authorizeRecovery(req.pin))
  handle('settings:recoverObservance', s.recoverySchema, req => services.observance.recover(req))
  handle('settings:shabbat', shabbatRequest, async req => {
    if (req.action === 'validate' && services.observance.signal().aborted) {
      throw new AppError('LOCKED', 'Calendar requests paused during observance')
    }
    const result = await services.shabbat.run(req)
    services.observance.evaluate()
    if (result.csv) {
      const save = await dialog.showSaveDialog({
        defaultPath: 'observances-' + result.year + '.csv',
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      })
      if (!save.canceled && save.filePath) {
        if (!save.filePath.toLowerCase().endsWith('.csv')) throw new AppError('INVALID', 'Choose a CSV file')
        await writeFile(save.filePath, result.csv, 'utf8')
        result.exported = true
      }
      delete result.csv
    }
    return result
  })
  handle('settings:getAll', null, () => {
    const all = services.settings.getAll()
    return { ...all, launchOnStartup: services.kiosk.getLaunchOnStartup(all.launchOnStartup) }
  })
  handle('settings:set', s.settingsPatchSchema, (req) => {
    const result = services.settings.set(req.patch)
    if (req.patch.shabbat) services.observance.evaluate()
    if (req.patch.launchOnStartup !== undefined) services.kiosk.setLaunchOnStartup(req.patch.launchOnStartup)
    if (req.patch.companion !== undefined) services.companion.applySettings()
    return result
  })

  handle('people:list', null, () => services.people.list())
  handle('people:create', s.personCreateSchema, (req) => services.people.create(req))
  handle('people:update', s.personUpdateSchema, (req) => services.people.update(req))
  handle('people:delete', s.idSchema, (req) => services.people.remove(req.id))

  handle('calendars:list', null, () => services.calendars.list())
  handle('calendars:create', s.calendarCreateSchema, (req) => services.calendars.create(req))
  handle('calendars:update', s.calendarUpdateSchema, (req) => services.calendars.update(req))
  handle('calendars:delete', s.idSchema, (req) => services.calendars.remove(req.id))

  handle('events:getOccurrences', s.occurrenceQuerySchema, (req) => services.events.getOccurrences(req))
  handle('events:get', s.idSchema, (req) => services.events.getEvent(req.id))
  handle('events:create', s.eventCreateSchema, (req) => services.events.create(req))
  handle('events:update', s.eventUpdateSchema, (req) => services.events.update(req))
  handle('events:move', z.strictObject({ id: z.string().min(1), destination: z.string().min(1), confirmed: z.literal(true) }),
    req => services.syncManager.move(req))
  handle('events:delete', s.eventDeleteSchema, (req) => services.events.remove(req))

  const google = services.googleAuth
  function requireGoogleOwner() {
    services.auth.assertUnlocked()
  }
  const transaction = z.object({ id: z.string().length(43) })
  handle('google:getStatus', null, () => google.status())
  handle('google:connect', s.googleCredentialsSchema.optional(), req => {
    requireGoogleOwner()
    if (google.status().web && !services.companion.getStatus().running) throw new AppError('OFFLINE', 'Enable the companion server first')
    return google.connect(req)
  })
  handle('google:review', transaction, req => {
    const result = google.review(req.id)
    return result && { email: result.email, replacing: result.replacing }
  })
  handle('google:confirm', transaction.extend({ email: z.string().min(1), replace: z.boolean() }), req => {
    requireGoogleOwner()
    google.confirm(req.id, req.email, req.replace)
    void services.syncManager.refreshCalendars(true).catch(() => console.warn('[google] calendar refresh failed'))
  })
  handle('google:cancel', null, () => google.cancel())
  handle('google:disconnect', s.accountIdSchema, req => {
    requireGoogleOwner()
    google.disconnect(req.accountId)
  })
  handle('google:catalog', null, () => services.calendars.manage())
  handle('google:refresh', null, () => services.syncManager.refreshCalendars())
  handle('google:resolve', z.strictObject({ id: z.string().uuid(), revision: z.number().int().positive(),
    choice: z.enum(['local', 'google', 'verify']) }), req => {
    services.calendars.resolve(req)
    services.syncManager.syncNow()
  })
  handle('google:configure', s.googleManagementSchema, req => {
    services.calendars.configure(req)
    if ('enabled' in req && req.enabled || 'resume' in req) services.syncManager.syncNow()
  })
  handle('calendars:preferences', s.calendarPreferencesSchema, req => services.calendars.preferences(req))
  handle('calendars:default', s.calendarDefaultSchema, req => services.calendars.setDefault(req.id))

  handle('ics:add', s.icsAddSchema, (req) => {
    const row = services.icsSync.addFeed(req)
    services.syncManager.syncNow()
    return {
      id: row.id,
      provider: row.provider,
      name: row.name,
      color: row.color,
      readOnly: row.readOnly,
      visible: row.visible
    }
  })

  handle('sync:now', null, () => services.syncManager.syncNow())
  handle('sync:getStatus', null, () => services.syncManager.getStatus())

  handle('chores:list', null, () => services.chores.list())
  handle('chores:create', s.choreCreateSchema, (req) => services.chores.create(req))
  handle('chores:update', s.choreUpdateSchema, (req) => services.chores.update(req))
  handle('chores:delete', s.idSchema, (req) => services.chores.remove(req.id))
  handle('chores:getDay', s.choreDaySchema, (req) => services.chores.getDay(req.date))
  handle('chores:complete', s.choreCheckSchema, (req) => services.chores.complete(req.choreId, req.date))
  handle('chores:uncomplete', s.choreCheckSchema, (req) => services.chores.uncomplete(req.choreId, req.date))

  handle('stars:balances', null, () => services.chores.balances())

  handle('rewards:list', null, () => services.rewards.list())
  handle('rewards:create', s.rewardCreateSchema, (req) => services.rewards.create(req))
  handle('rewards:update', s.rewardUpdateSchema, (req) => services.rewards.update(req))
  handle('rewards:delete', s.idSchema, (req) => services.rewards.remove(req.id))
  handle('rewards:redeem', s.redeemSchema, (req) => services.rewards.redeem(req.rewardId, req.personId))
  handle('rewards:redemptions', null, () => services.rewards.pendingRedemptions())
  handle('rewards:grant', s.grantSchema, (req) => services.rewards.grant(req.redemptionId))

  handle('lists:getAll', null, () => services.lists.getAll())
  handle('lists:create', s.listCreateSchema, (req) => services.lists.create(req))
  handle('lists:update', s.listUpdateSchema, (req) => services.lists.update(req))
  handle('lists:delete', s.idSchema, (req) => services.lists.remove(req.id))
  handle('listItems:add', s.listItemAddSchema, (req) => services.lists.addItem(req.listId, req.text))
  handle('listItems:toggle', s.idSchema, (req) => services.lists.toggleItem(req.id))
  handle('listItems:delete', s.idSchema, (req) => services.lists.removeItem(req.id))
  handle('listItems:clearChecked', s.listIdSchema, (req) => services.lists.clearChecked(req.listId))

  handle('meals:getRange', s.mealsRangeSchema, (req) => services.meals.getRange(req.start, req.end))
  handle('meals:set', s.mealSetSchema, (req) => services.meals.set(req.date, req.slot, req.text))

  handle('rss:getFeed', s.rssFeedSchema, (req) => services.rss.getFeed(req.feedId, services.observance.signal()))

  handle('birdnet:getDetections', s.birdnetUrlSchema, (req) => services.birdnet.getDetections(req.url))

  handle('camera:list', null, () => services.camera.list())
  handle('camera:add', s.cameraAddSchema, (req) => services.camera.add(req.name, req.url))
  handle('camera:remove', s.cameraIdSchema, (req) => services.camera.remove(req.cameraId))
  handle('camera:start', s.cameraIdSchema, (req) => services.camera.start(req.cameraId))
  handle('camera:stop', s.cameraSessionSchema, (req) => services.camera.stop(req.sessionId))

  handle('weather:get', null, () => services.weather.get())
  handle('weather:searchCity', s.citySearchSchema, (req) => {
    if (services.observance.signal().aborted) throw new AppError('LOCKED', 'Weather search paused during observance')
    return services.weather.searchCity(req.query)
  })

  handle('screensaver:pickFolder', null, () => services.kiosk.pickFolder())
  handle('screensaver:listPhotos', null, () => services.kiosk.listPhotos())
  handle('kiosk:previewScreensaver', null, () => services.kiosk.previewScreensaver())
  handle('kiosk:activity', null, () => services.kiosk.reportActivity())
  handle('kiosk:status', null, () => services.kiosk.status())

  handle('companion:getStatus', null, () => services.companion.getStatus())
  handle('companion:issueToken', null, () => services.companion.issueToken())
  handle('companion:unpairAll', null, () => services.companion.unpairAll())

  handle('auth:getStatus', null, () => ({
    pinSet: services.auth.pinSet(),
    unlocked: services.auth.isUnlocked()
  }))
  handle('auth:verifyPin', s.pinVerifySchema, (req) => ({ valid: services.auth.verifyPin(req.pin) }))
  handle('auth:setPin', s.pinSetSchema, (req) => services.auth.setPin(req.pin))
  handle('auth:lock', null, () => {
    google.cancel()
    services.auth.lock()
  })

  return table
}
