import { createWatches } from './sync/googleWatches'
import { createRecipeService } from './services/recipeService'
import { app, BrowserWindow, powerMonitor } from 'electron'
import { familyVersion } from '../../package.json'
import { basename, dirname, join, resolve } from 'path'
import { tmpdir } from 'node:os'
import { realpathSync } from 'node:fs'
import { DateTime } from 'luxon'
import { openDatabase } from './db/client'
import { createSettingsService } from './services/settingsService'
import { createShabbatService } from './services/shabbat/schedule'
import { createObservanceController, nextInterval } from './services/shabbat/controller'
import { createObservanceWeather } from './services/shabbat/weather'
import { createPeopleService } from './services/peopleService'
import { createCalendarService } from './services/calendarService'
import { createEventService } from './services/eventService'
import {
  buildChannelTable,
  dispatch,
  registerIpcHandlers,
  broadcast,
  type ChannelTable,
  type Services
} from './ipc/router'
import { createCompanionTokens } from './companion/companionTokens'
import { createCompanionServer } from './companion/companionServer'
import { createMainWindow } from './window'
import { createWeatherService } from './services/weatherService'
import { createAuthService } from './services/authService'
import { createChoresService } from './services/choresService'
import { createRewardsService } from './services/rewardsService'
import { createListsService } from './services/listsService'
import { createMealsService } from './services/mealsService'
import { createKiosk } from './kiosk/kiosk'
import { createUpdater } from './updater'
import { createRssService } from './services/rssService'
import { createCameraService } from './services/cameraService'
import { createBirdNetService } from './services/birdnetService'
import { createGoogleAuth } from './sync/googleAuth'
import { createDiscovery } from './sync/googleDiscovery'
import { createGoogleSync } from './sync/googleSync'
import { createOutboxWorker } from './sync/outboxWorker'
import { createIcsSync } from './sync/icsSync'
import { createSyncManager } from './sync/scheduler'

// Test harnesses point this at a temp dir so smoke runs never touch real data
if (process.env.OSL_USER_DATA) {
  app.setPath('userData', process.env.OSL_USER_DATA)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  let openWindow = () => createMainWindow()
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(() => {
    const { db, sqlite } = openDatabase(join(app.getPath('userData'), 'openskylight.db'))
    const deviceTz = (): string => DateTime.local().zoneName ?? 'UTC'

    const settings = createSettingsService(db)
    const auth = createAuthService(settings)
    const profile = resolve(app.getPath('userData'))
    const isolatedTest = !app.isPackaged && !process.argv.includes('--kiosk') && process.env.OSL_OBSERVANCE_TEST === '1' &&
      !!process.env.OSL_USER_DATA && dirname(profile) === resolve(tmpdir()) &&
      /^osl-shabbat-[a-zA-Z0-9]+$/.test(basename(profile)) &&
      realpathSync(profile) === join(realpathSync(tmpdir()), basename(profile))
    const kiosk = createKiosk({ settings, broadcast })
    const previewAt = isolatedTest && process.env.OSL_OBSERVANCE_PREVIEW_AT
    const previewOffset = previewAt ? Date.parse(previewAt) - Date.now() : 0
    const clock = () => Date.now() + previewOffset
    let catchUp: (() => void) | undefined
    let wasActive = false
    let resumeImports: (() => void) | undefined
    const observance = createObservanceController({
      settings, auth, clock, previewOffset,
      find: (config, ms, dismissed) => nextInterval(db, config, ms, dismissed),
      publish: state => {
        const active = !!state.display
        if (active) auth.lock()
        if (wasActive && !active && catchUp) setImmediate(catchUp)
        wasActive = active
        kiosk.observe(active, state.display?.keepAwake ?? true)
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.setAudioMuted(!!state.display?.suppressSounds)
        }
        broadcast('push:observance', state)
        if (!active && resumeImports) setImmediate(resumeImports)
      }
    })
    openWindow = () => {
      const win = createMainWindow(() => observance.paused())
      if (observance.current().display?.suppressSounds) win.webContents.setAudioMuted(true)
      return win
    }
    const weather = createWeatherService(settings, clock)
    const forecast = createObservanceWeather(settings, weather, observance, clock)
    const paused = () => observance.signal().aborted
    const shabbat = createShabbatService(db, settings, undefined, undefined, {
      enabled: !previewAt,
      recurringKsym: false, // Requires separate site permission and release approval.
      signal: observance.signal
    })
    {
      let timer: NodeJS.Timeout
      const evaluate = () => {
        clearTimeout(timer)
        const { phase, interval } = observance.evaluate()
        const target = phase === 'ready' ? interval?.start : phase === 'active' ? interval?.end : null
        const nextDay = interval?.days?.find(d => Date.parse(d.begins) > clock())
        const remaining = Math.min(target ? Date.parse(target) - clock() : 30_000,
          nextDay ? Date.parse(nextDay.begins) - clock() : 30_000)
        timer = setTimeout(evaluate, Math.max(1, Math.min(remaining, 30_000)))
        void shabbat.maintain().then(result => {
          if (result) observance.evaluate()
        }).catch(() => console.warn('Unable to maintain observance calendar'))
        void forecast.prepare().catch(() => console.warn('Unable to prepare observance weather'))
      }
      evaluate()
      powerMonitor.on('resume', evaluate)
      app.on('will-quit', () => {
        clearTimeout(timer)
        powerMonitor.off('resume', evaluate)
      })
    }
    const updater = createUpdater({ broadcast, paused })
    const cameraService = createCameraService(settings)
    app.on('will-quit', () => cameraService.shutdown())
    const choresService = createChoresService(db, deviceTz)
    const googleAuth = createGoogleAuth(db, settings, observance.signal)
    app.on('will-quit', googleAuth.cancel)
    const googleSync = createGoogleSync({ db, auth: googleAuth, deviceTz, signal: observance.signal })
    const outbox = createOutboxWorker({
      db,
      sync: googleSync,
      paused,
      onConflict: (title) => broadcast('push:syncConflict', { title })
    })
    const icsSync = createIcsSync({ db, deviceTz, signal: observance.signal })
    const watches = createWatches(db, googleSync, paused, () => syncManager.wake(), () => observance.current().interval)
    const syncManager = createSyncManager({
      watches, invalidate: () => companion.invalidateCalendars(),
      discovery: createDiscovery(db, googleAuth, googleSync, observance.signal),
      paused,
      db,
      auth: googleAuth,
      google: googleSync,
      outbox,
      ics: icsSync,
      broadcast
    })

    // companion dispatches through the same channel table built below; the
    // closure resolves after boot, before any HTTP request can arrive
    let channelTable: ChannelTable
    const companion = createCompanionServer({
      googleOAuth: googleAuth.handleWeb,
      settings,
      tokens: createCompanionTokens(settings),
      paused,
      dispatch: (channel, payload) => dispatch(services, channelTable, channel, payload, { gate: 'none' }),
      version: familyVersion,
      staticRoot: join(__dirname, '../companion')
    })
    app.on('will-quit', () => companion.shutdown())

    const recipes = createRecipeService(sqlite, observance.signal, event => broadcast('push:recipe', event))
    resumeImports = recipes.pump
    const services: Services = {
      recipes,
      settings,
      people: createPeopleService(db),
      calendars: createCalendarService(db),
      events: createEventService(db),
      googleAuth,
      googleSync,
      icsSync,
      syncManager,
      weather: { ...weather, get: forecast.get },
      observance,
      shabbat,
      auth,
      chores: choresService,
      rewards: createRewardsService(db, choresService),
      lists: createListsService(db),
      meals: createMealsService(db),
      kiosk,
      updater,
      rss: createRssService(),
      camera: cameraService,
      birdnet: createBirdNetService(),
      companion
    }
    channelTable = buildChannelTable(services)
    registerIpcHandlers(services, channelTable)
    openWindow()
    catchUp = () => syncManager.wake(true)
    powerMonitor.on('resume', catchUp)
    watches?.listen()
    app.on('will-quit', () => { syncManager.stop(); watches?.close() })
    syncManager.start()
    kiosk.start()
    updater.start()
    companion.applySettings()
    recipes.start()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openWindow()
    })
  })

  // A wall display should restart its UI if the renderer ever crashes
  app.on('render-process-gone', (_event, _webContents, details) => {
    console.error('[main] renderer gone:', details.reason)
    if (details.reason !== 'clean-exit') {
      for (const win of BrowserWindow.getAllWindows()) win.destroy()
      openWindow()
    }
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
