import type {
  AppSettings,
  CalendarCreateInput,
  CalendarDto,
  ManagedCalendar,
  CalendarUpdateInput,
  ChoreCreateInput,
  ChoreDto,
  ChoreUpdateInput,
  DayChoreDto,
  EventCreateInput,
  EventDeleteInput,
  EventDto,
  EventUpdateInput,
  ListDto,
  ListItemDto,
  ListKind,
  MealSlotDto,
  MealSlotKind,
  OccurrenceDto,
  PersonCreateInput,
  PersonDto,
  PersonUpdateInput,
  RedemptionDto,
  RewardDto,
  StarBalanceDto
} from '../types'

/**
 * The single source of truth for renderer <-> main communication.
 * Every operation appears here once; main registers a zod-validated handler per
 * channel and the renderer gets a fully typed `ipcInvoke`.
 */
export type IpcContract = {
  'recipes:import': { req: { url: string; requestId: string }; res: import('../recipes').RecipeSummary }
  'recipes:list': { req: void; res: import('../recipes').RecipeSummary[] }
  'recipes:get': { req: { id: string }; res: import('../recipes').Recipe }
  'recipes:open': { req: { id: string }; res: void }
  'recipes:read': { req: { id: string }; res: void }
  'recipes:delete': { req: { id: string }; res: void }
  'recipes:cooking': { req: { active: boolean }; res: void }
  'app:getInfo': {
    req: void
    /** plaintextSecrets: System storage warning, independent of the Google encryption key. */
    res: { version: string; platform: string; zone: string; plaintextSecrets: boolean }
  }
  'app:installUpdate': { req: void; res: void }

  'settings:getAll': { req: void; res: AppSettings }
  'settings:observance': { req: void; res: import('../shabbat').ObservanceState }
  'settings:recoveryHold': { req: { action: 'start' | 'finish' | 'cancel' }; res: 'pin' | 'confirm' | null }
  'settings:authorizeRecovery': { req: { pin: string }; res: boolean }
  'settings:recoverObservance': { req: { pin: string } | { confirm: true }; res: import('../shabbat').ObservanceState }
  'settings:shabbat': { req: import('../shabbat').ShabbatRequest; res: import('../shabbat').ScheduleView }
  'settings:set': { req: { patch: Partial<AppSettings> }; res: AppSettings }

  'people:list': { req: void; res: PersonDto[] }
  'people:create': { req: PersonCreateInput; res: PersonDto }
  'people:update': { req: PersonUpdateInput; res: PersonDto }
  'people:delete': { req: { id: string }; res: void }

  'calendars:list': { req: void; res: CalendarDto[] }
  'calendars:create': { req: CalendarCreateInput; res: CalendarDto }
  'calendars:update': { req: CalendarUpdateInput; res: CalendarDto }
  'calendars:delete': { req: { id: string }; res: void }

  'events:getOccurrences': { req: { start: string; end: string }; res: OccurrenceDto[] }
  'events:get': { req: { id: string }; res: EventDto | null }
  'events:create': { req: EventCreateInput; res: EventDto }
  'events:update': { req: EventUpdateInput; res: void }
  'events:move': { req: { id: string; destination: string; confirmed: true }; res: void }
  'events:delete': { req: EventDeleteInput; res: void }

  'google:getStatus': {
    req: void
    res: {
      storage: 'key' | 'system' | 'unavailable'
      configured: boolean
      web: boolean
      /** Why the user must re-enter credentials (e.g. a secret could not be decrypted). */
      notice: string | null
      accounts: { id: string; email: string; error: string | null }[]
    }
  }
  'google:connect': { req: { clientId: string; clientSecret: string } | undefined; res: { id: string; link: string | null } }
  'google:review': { req: { id: string }; res: { email: string; replacing: boolean } | null }
  'google:confirm': { req: { id: string; email: string; replace: boolean }; res: void }
  'google:cancel': { req: void; res: void }
  'google:disconnect': { req: { accountId: string }; res: void }
  'google:catalog': { req: void; res: ManagedCalendar[] }
  'google:refresh': { req: void; res: void }
  'google:resolve': { req: { id: string; revision: number; choice: 'local' | 'google' | 'verify' }; res: void }
  'google:configure': { req: { id: string; enabled?: boolean; allowEditing?: boolean; reviewed?: true; resume?: true }; res: void }
  'calendars:preferences': { req: { id: string; visible?: boolean; color?: string | null }; res: void }
  'calendars:default': { req: { id: string | null }; res: void }

  'ics:add': { req: { url: string; name: string; color: string }; res: CalendarDto }

  'chores:list': { req: void; res: ChoreDto[] }
  'chores:create': { req: ChoreCreateInput; res: ChoreDto }
  'chores:update': { req: ChoreUpdateInput; res: ChoreDto }
  'chores:delete': { req: { id: string }; res: void }
  'chores:getDay': { req: { date: string }; res: DayChoreDto[] }
  'chores:complete': { req: { choreId: string; date: string }; res: { balance: number } }
  'chores:uncomplete': { req: { choreId: string; date: string }; res: { balance: number } }

  'stars:balances': { req: void; res: StarBalanceDto[] }

  'lists:getAll': { req: void; res: ListDto[] }
  'lists:create': { req: { name: string; color: string; kind: ListKind }; res: ListDto }
  'lists:update': { req: { id: string; name?: string; color?: string }; res: ListDto }
  'lists:delete': { req: { id: string }; res: void }
  'listItems:add': { req: { listId: string; text: string }; res: ListItemDto }
  'listItems:toggle': { req: { id: string }; res: void }
  'listItems:delete': { req: { id: string }; res: void }
  'listItems:clearChecked': { req: { listId: string }; res: void }

  'meals:getRange': { req: { start: string; end: string }; res: MealSlotDto[] }
  'meals:set': { req: { date: string; slot: MealSlotKind; text: string | null }; res: void }

  'rewards:list': { req: void; res: RewardDto[] }
  'rewards:create': { req: { title: string; costStars: number }; res: RewardDto }
  'rewards:update': { req: { id: string; title?: string; costStars?: number; active?: boolean }; res: RewardDto }
  'rewards:delete': { req: { id: string }; res: void }
  'rewards:redeem': { req: { rewardId: string; personId: string }; res: RedemptionDto }
  'rewards:redemptions': { req: void; res: RedemptionDto[] }
  'rewards:grant': { req: { redemptionId: string }; res: void }

  'camera:list': { req: void; res: { id: string; name: string; needsUrl?: boolean }[] }
  'camera:add': { req: { name: string; url: string }; res: { id: string; name: string } }
  'camera:remove': { req: { cameraId: string }; res: void }
  /** Start (or join) the stream; returns the playable URL and a per-viewer session id. */
  'camera:start': { req: { cameraId: string }; res: { wsUrl: string; sessionId: string } }
  /** Stop must present the session id from start — stale stops can't kill newer streams. */
  'camera:stop': { req: { sessionId: string }; res: void }

  'rss:getFeed': {
    req: { feedId: string }
    res: {
      feedId: string
      label: string
      items: { title: string; link: string | null; publishedAt: string | null }[]
      fetchedAt: string
    }
  }

  'birdnet:getDetections': {
    req: { url: string }
    res: {
      /** normalized origin the tile should persist */
      url: string
      label: string
      detections: {
        id: number
        commonName: string
        scientificName: string
        confidence: number
        timestamp: string
        /** osl-bird:// proxy URL for the species photo */
        image: string
      }[]
      fetchedAt: string
    }
  }

  'weather:get': {
    req: void
    res: import('../weather').WeatherDto | null
  }
  'weather:searchCity': { req: { query: string }; res: { label: string; lat: number; lon: number }[] }

  'screensaver:pickFolder': { req: void; res: { folder: string | null } }
  'screensaver:listPhotos': { req: void; res: string[] }
  'kiosk:previewScreensaver': { req: void; res: void }
  /** Renderer-reported user activity (throttled); drives idle detection on Linux. */
  'kiosk:activity': { req: void; res: void }
  'kiosk:status': { req: void; res: { sleeping: boolean; screensaverOn: boolean } }

  'companion:getStatus': {
    req: void
    res: { running: boolean; port: number; publicUrlConfigured: boolean; urls: string[]; pairedCount: number; lastError: string | null }
  }
  /** Parent-gated, single-use invitation, with expiration in epoch milliseconds. */
  'companion:issueToken': { req: void; res: { url: string; code: string; expiresAt: number } }
  'companion:unpairAll': { req: void; res: void }

  'auth:getStatus': { req: void; res: { pinSet: boolean; unlocked: boolean } }
  'auth:verifyPin': { req: { pin: string }; res: { valid: boolean } }
  'auth:setPin': { req: { pin: string | null }; res: void }
  'auth:lock': { req: void; res: void }

  'sync:now': { req: void; res: void }
  'sync:getStatus': {
    req: void
    res: {
      live?: boolean
      state: 'idle' | 'syncing' | 'error'
      lastError: string | null
      calendars: {
        id: string
        name: string
        provider: string
        lastSyncedAt: string | null
        syncError: string | null
      }[]
    }
  }
}

export type IpcChannel = keyof IpcContract
export type IpcReq<K extends IpcChannel> = IpcContract[K]['req']
export type IpcRes<K extends IpcChannel> = IpcContract[K]['res']

/** Channel prefixes the preload bridge will allow through. */
export const ALLOWED_CHANNEL_PREFIXES = [
  'app:',
  'settings:',
  'people:',
  'calendars:',
  'events:',
  'google:',
  'ics:',
  'sync:',
  'weather:',
  'auth:',
  'chores:',
  'stars:',
  'rewards:',
  'lists:',
  'listItems:',
  'recipes:',
  'meals:',
  'screensaver:',
  'kiosk:',
  'rss:',
  'camera:',
  'companion:',
  'birdnet:'
] as const

/** Envelope used for every invoke result so errors cross the bridge cleanly. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } }
