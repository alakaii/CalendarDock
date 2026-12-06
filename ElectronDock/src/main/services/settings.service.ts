import Store from 'electron-store'
import { randomUUID } from 'crypto'
import { chmodSync } from 'fs'
import { safeStorage } from 'electron'
import type { AppSettings, AppList, ListItem, MealPlan, SlideshowSettings, StandbyLayout, StandbyExitGesture, ChoresMode, ChoresList, ListsMode, ListsFilter, WyzeCamera, CalendarSwipeDirection, SidebarSlot, TeslaVehicleConfig, ArtMode, ArtScaleMode, SlideshowArea, GoogleAccount, ConfiguredSecrets, MealsSource } from '../../preload/types'

/** A Google account plus its refresh token. The ciphertext stays in main. */
interface StoredAccount extends GoogleAccount {
  // Refresh token ciphertext (base64 encoded, safeStorage/DPAPI)
  encryptedRefreshToken: string
}

// `configured` is derived per request in getRendererSettings(), not persisted.
type StoredSettings = Omit<AppSettings, 'accounts' | 'configured'> & {
  accounts: StoredAccount[]
  // Secret fields the renderer never receives. Each one is also listed in
  // SECRET_KEYS below, which is what getRendererSettings() strips.
  rachioApiKey:           string
  rinnaiPassword:         string
  teslaFleetClientSecret: string
  wyzeBridgePassword:     string
  wyzeBridgeApiKey:       string
  // Dropbox tokens stored encrypted — never sent to renderer
  dropboxEncryptedAccessToken:  string
  dropboxAccessTokenExpiry:     number
  dropboxEncryptedRefreshToken: string
  dropboxAccountId:             string
  // Ring refresh token stored encrypted — never sent to renderer
  ringEncryptedRefreshToken:    string
  // Tesla Fleet refresh token stored encrypted — never sent to renderer
  teslaFleetEncryptedRefreshToken: string
  // Tesla local Gateway (TEDAPI) Wi-Fi password, encrypted — never sent to renderer
  teslaGatewayEncryptedPassword: string
  // Legacy single Dropbox folder path — retired in favor of dropboxFolderPaths.
  // Kept here (out of the renderer AppSettings) only so the migration can read
  // whatever value production kiosks already persisted.
  dropboxFolderPath?: string
  // iCloud Shared Albums — sync bookkeeping (not part of the renderer AppSettings)
  icloudLastSync:     number
  icloudPhotoCount:   number
  icloudLastError:    string
  // Per-album (keyed by album token): change-detection ctag + last sync result
  icloudAlbumMeta:    Record<string, { ctag: string; count: number; error: string; name: string }>
}

/**
 * Every stored key that holds a credential. This is the single place to add a
 * new one: getRendererSettings() strips each key listed here, and the renderer
 * AppSettings type (src/preload/types.ts) deliberately does not declare them,
 * so renderer code that tries to read one does not compile.
 */
export const SECRET_KEYS = [
  'rachioApiKey',
  'rinnaiPassword',
  'teslaFleetClientSecret',
  'wyzeBridgePassword',
  'wyzeBridgeApiKey',
  'dropboxEncryptedAccessToken',
  'dropboxEncryptedRefreshToken',
  'ringEncryptedRefreshToken',
  'teslaFleetEncryptedRefreshToken',
  'teslaGatewayEncryptedPassword',
] as const satisfies readonly (keyof StoredSettings)[]

export type SecretKey = (typeof SECRET_KEYS)[number]

/**
 * What `settings:get-all` hands the renderer: the store minus every secret,
 * minus the per-album sync bookkeeping (keyed by raw album token, and read by
 * the renderer through photos:icloud-status instead), with accounts stripped of
 * their refresh tokens and the weather key masked. `configured` reports which
 * credentials are present so forms can say "saved" without holding the value.
 */
export type RendererSettings =
  Omit<StoredSettings, SecretKey | 'accounts' | 'icloudAlbumMeta'> & {
    accounts:   GoogleAccount[]
    configured: ConfiguredSecrets
  }

// The renderer-facing type must not declare any credential field.
export type AppSettingsHoldsNoSecrets =
  Extract<keyof AppSettings, SecretKey> extends never ? true : never
export const appSettingsHoldsNoSecrets: AppSettingsHoldsNoSecrets = true

const defaults: StoredSettings = {
  accounts: [],
  dropboxEncryptedAccessToken:  '',
  dropboxAccessTokenExpiry:     0,
  dropboxEncryptedRefreshToken: '',
  dropboxAccountId:             '',
  calendarPreferences: {},
  calendarOrder: [],
  weather: {
    location: '',
    units: 'imperial',
    apiKey: ''
  },
  timezone: '',
  additionalTimezones: [],
  photoFolderPath: '',
  standbyTimeoutMinutes: 10,
  launchOnStartup: false,
  familyName: 'Walker Family Calendar',
  themeMode: 'auto',
  artMode:      'border',
  uiOpacity:    85,
  artScaleMode: 'fill',
  artPixelated: true,
  artIconFill:  true,
  whiteboxOpacity: 0,
  slideshowArea: 'fullscreen',
  lists: [
    { id: 'chores', name: 'Chores', items: [] }
  ],
  mealPlan: {},
  calendarSwipeWeek:  'horizontal' as const,
  calendarSwipeMonth: 'horizontal' as const,
  sidebarLayout: [
    { kind: 'item', pageId: 'calendar'    },
    { kind: 'item', pageId: 'chores'      },
    { kind: 'item', pageId: 'meals'       },
    { kind: 'item', pageId: 'photos'      },
    { kind: 'item', pageId: 'lists'       },
    { kind: 'item', pageId: 'cameras'     },
    { kind: 'item', pageId: 'sprinklers'  },
    { kind: 'item', pageId: 'waterheater' },
    { kind: 'item', pageId: 'tesla'       },
  ] as SidebarSlot[],
  slideshow: {
    durationSec: 8,
    sortOrder: 'filename' as const,
    transition: 'fade' as const,
    transitionDurationMs: 1500,
    cropMode: 'fit' as const,
    focusSafeZonePercent: 60,
  },
  standbyLayout: {
    time:    { corner: 'top-left' as const,     enabled: true  },
    weather: { corner: 'top-left' as const,     enabled: true  },
    events:  { corner: 'top-left' as const,     enabled: true  },
    water:   { corner: 'bottom-right' as const, enabled: true  },
    tesla:   { corner: 'bottom-left' as const,  enabled: false },
    priority: ['time', 'weather', 'events', 'water', 'tesla'] as const,
    weatherFields: {
      temperature: true,
      feelsLike:   false,
      condition:   true,
      humidity:    false,
      city:        true
    },
    waterFields: {
      timeRemaining:       true,
      domesticTemperature: true,
      recircTemperature:   true,
      outletTemperature:   false,
      inletTemperature:    false,
    },
    teslaFields: {
      batteryPercent: true,
      powerFlow:      true,
      gridStatus:     true,
    }
  },
  standbyExitGesture: 'double-tap' as const,
  choresMode: 'local' as const,
  choresLists: [{ id: 'chores', name: 'Chores' }],
  listsMode: 'google' as const,
  listsFilter: 'all' as const,
  listsSelectedIds: [],
  cameras: [],
  rachioApiKey: '',
  rinnaiEmail: '',
  rinnaiPassword: '',
  teslaFleetClientId:     '',
  teslaFleetClientSecret: '',
  teslaFleetRegion:       'na',
  teslaEnergySiteId:      '',
  teslaSiteName:          '',
  teslaConnectedAt:       0,
  teslaVehicles:          [],
  teslaConnectionMode:    'fleet',
  teslaGatewayHost:       '192.168.91.1',
  teslaGatewayConfigured: false,
  teslaGatewayCertFingerprint: '',
  teslaFleetEncryptedRefreshToken: '',
  teslaGatewayEncryptedPassword:   '',
  mealsGoogleAccountId:  '',
  mealsGoogleTaskListId: '',
  mealsCalendarAccountId: '',
  mealsCalendarId:        '',
  mealsSource:            'local',
  mealsFontSize: 1,
  fridgeGoogleAccountId:  '',
  fridgeGoogleTaskListId: '',
  dropboxAppKey:       '',
  dropboxFolderPaths:  [],
  dropboxPhotoCount:   200,
  dropboxEnabled:      false,
  dropboxLastSync:     0,
  dropboxAccountEmail: '',
  icloudAlbumUrls:     [],
  icloudPhotosEnabled: false,
  icloudLastSync:      0,
  icloudPhotoCount:    0,
  icloudLastError:     '',
  icloudAlbumMeta:     {},
  cameraWakeEnabled:          false,
  deepSleepStart:             '21:00',
  deepSleepEnd:               '06:00',
  cameraWakeThreshold:        0.15,
  cameraWakePixelNoise:       20,
  cameraWakeBackground:       null,
  passiveBacklightOffMinutes: 15,
  motionSustainSeconds:       6,
  activeHoldMinutes:          20,
  wyzeBridgeEmail:    '',
  wyzeBridgePassword: '',
  wyzeBridgeHost:     'localhost:8554',
  wyzeBridgeApiId:    '',
  wyzeBridgeApiKey:   '',
  ringEncryptedRefreshToken: '',
  ringAccountEmail:          '',
  ringSnapshotIntervalSec:   30,
}

const store = new Store<StoredSettings>({
  name: 'settings',
  defaults,
  // The store holds credentials, so keep the file readable by its owner only.
  // This applies when conf writes the file; POSIX only, ignored on Windows.
  configFileMode: 0o600
})

// Tighten a settings file written before the mode above was set. Best effort:
// chmod is a no-op on Windows and can fail on exotic filesystems.
try { chmodSync(store.path, 0o600) } catch { /* not supported here */ }

// Migration: seed the multi-folder list from the retired single-path setting
// that shipped on production kiosks. Idempotent — only fires while the new
// list is still empty, so it's a no-op on every subsequent run.
{
  const paths  = store.get('dropboxFolderPaths')
  const legacy = (store.get('dropboxFolderPath') ?? '').trim()
  if ((!paths || paths.length === 0) && legacy) {
    store.set('dropboxFolderPaths', [legacy])
  }
}

export const settingsService = {
  getAll(): StoredSettings {
    return store.store
  },

  /**
   * The renderer-safe view of the store. Secrets are removed outright and
   * replaced by `configured` booleans; the weather key is masked because the
   * renderer only tests it for truthiness.
   */
  getRendererSettings(): RendererSettings {
    const all  = store.store
    const rest = { ...all }
    for (const key of SECRET_KEYS) delete (rest as Partial<StoredSettings>)[key]
    delete (rest as Partial<StoredSettings>).icloudAlbumMeta

    return {
      ...rest,
      accounts: all.accounts.map(({ encryptedRefreshToken: _token, ...account }) => account),
      weather: {
        ...all.weather,
        apiKey: all.weather.apiKey ? '••••••••' : ''
      },
      configured: {
        rachioApiKey:           !!all.rachioApiKey,
        rinnaiPassword:         !!all.rinnaiPassword,
        teslaFleetClientSecret: !!all.teslaFleetClientSecret,
        wyzeBridgePassword:     !!all.wyzeBridgePassword,
        wyzeBridgeApiKey:       !!all.wyzeBridgeApiKey,
        weatherApiKey:          !!all.weather.apiKey,
      }
    }
  },

  get<K extends keyof StoredSettings>(key: K): StoredSettings[K] {
    return store.get(key)
  },

  set<K extends keyof StoredSettings>(key: K, value: StoredSettings[K]): void {
    store.set(key, value)
  },

  setCalendarVisible(calendarId: string, visible: boolean): void {
    const prefs = store.get('calendarPreferences') ?? {}
    prefs[calendarId] = { ...(prefs[calendarId] ?? {}), visible }
    store.set('calendarPreferences', prefs)
  },

  setCalendarColor(calendarId: string, color: string): void {
    // Legacy: kept so old code paths don't break. Treat as "set both modes".
    this.setCalendarColorOverride(calendarId, 'light', color)
    this.setCalendarColorOverride(calendarId, 'dark',  color)
  },

  setCalendarColorOverride(calendarId: string, mode: 'light' | 'dark', color: string): void {
    const prefs = store.get('calendarPreferences') ?? {}
    const cur   = { ...(prefs[calendarId] ?? { visible: true }) }
    const key   = mode === 'light' ? 'colorOverrideLight' : 'colorOverrideDark'
    if (color) cur[key] = color
    else       delete cur[key]
    prefs[calendarId] = cur
    store.set('calendarPreferences', prefs)
  },

  setCalendarOrder(ids: string[]): void {
    store.set('calendarOrder', ids)
  },

  setMealsFontSize(size: number): void {
    store.set('mealsFontSize', size)
  },

  setWeatherLocation(location: string): void {
    const weather = store.get('weather')
    store.set('weather', { ...weather, location })
  },

  setWeatherUnits(units: 'imperial' | 'metric'): void {
    const weather = store.get('weather')
    store.set('weather', { ...weather, units })
  },

  /**
   * Save a new key. The renderer's input starts empty once a key is stored, so
   * an empty value means "keep what is saved"; `clear` is the explicit erase.
   */
  setWeatherApiKey(apiKey: string, clear = false): void {
    const weather = store.get('weather')
    if (clear)   { store.set('weather', { ...weather, apiKey: '' }); return }
    if (!apiKey) return
    store.set('weather', { ...weather, apiKey })
  },

  setTimezone(tz: string): void {
    store.set('timezone', tz)
  },

  setAdditionalTimezones(zones: string[]): void {
    store.set('additionalTimezones', zones)
  },

  setStandbyTimeout(minutes: number): void {
    store.set('standbyTimeoutMinutes', minutes)
  },

  setPhotoFolder(folderPath: string): void {
    store.set('photoFolderPath', folderPath)
  },

  setFamilyName(name: string): void {
    store.set('familyName', name)
  },

  setThemeMode(mode: 'auto' | 'light' | 'dark'): void {
    store.set('themeMode', mode)
  },

  setArtMode(mode: ArtMode): void {
    store.set('artMode', mode)
  },

  setUiOpacity(opacity: number): void {
    store.set('uiOpacity', Math.max(20, Math.min(100, Math.round(opacity))))
  },

  setArtScaleMode(mode: ArtScaleMode): void {
    store.set('artScaleMode', mode)
  },

  setArtPixelated(pixelated: boolean): void {
    store.set('artPixelated', pixelated)
  },

  setArtIconFill(fill: boolean): void {
    store.set('artIconFill', fill)
  },

  setWhiteboxOpacity(opacity: number): void {
    store.set('whiteboxOpacity', Math.max(0, Math.min(100, Math.round(opacity))))
  },

  setSlideshowArea(area: SlideshowArea): void {
    store.set('slideshowArea', area)
  },

  setLaunchOnStartup(enabled: boolean): void {
    store.set('launchOnStartup', enabled)
  },

  // ---- Meal plan ----

  setMealCell(key: string, value: string): void {
    const plan = (store.get('mealPlan') ?? {}) as MealPlan
    if (value.trim()) {
      plan[key] = value.trim()
    } else {
      delete plan[key]
    }
    store.set('mealPlan', plan)
  },

  // ---- Lists ----

  getLists(): AppList[] {
    return store.get('lists') ?? []
  },

  addList(name: string): AppList {
    const lists = this.getLists()
    const newList: AppList = { id: randomUUID(), name, items: [] }
    store.set('lists', [...lists, newList])
    return newList
  },

  removeList(listId: string): void {
    const lists = this.getLists().filter((l) => l.id !== listId)
    store.set('lists', lists)
  },

  addItem(listId: string, text: string): ListItem {
    const lists = this.getLists()
    const item: ListItem = { id: randomUUID(), text, checked: false, createdAt: Date.now() }
    const updated = lists.map((l) =>
      l.id === listId ? { ...l, items: [...l.items, item] } : l
    )
    store.set('lists', updated)
    return item
  },

  toggleItem(listId: string, itemId: string, checked: boolean): void {
    const lists = this.getLists()
    const updated = lists.map((l) =>
      l.id === listId
        ? { ...l, items: l.items.map((it) => (it.id === itemId ? { ...it, checked } : it)) }
        : l
    )
    store.set('lists', updated)
  },

  removeItem(listId: string, itemId: string): void {
    const lists = this.getLists()
    const updated = lists.map((l) =>
      l.id === listId ? { ...l, items: l.items.filter((it) => it.id !== itemId) } : l
    )
    store.set('lists', updated)
  },

  setCalendarSwipe(view: 'week' | 'month', direction: CalendarSwipeDirection): void {
    store.set(view === 'week' ? 'calendarSwipeWeek' : 'calendarSwipeMonth', direction)
  },

  setSidebarLayout(layout: SidebarSlot[]): void {
    store.set('sidebarLayout', layout)
  },

  setSlideshowSettings(s: SlideshowSettings): void {
    store.set('slideshow', s)
  },

  setStandbyLayout(l: StandbyLayout): void {
    store.set('standbyLayout', l)
  },

  setStandbyExitGesture(g: StandbyExitGesture): void {
    store.set('standbyExitGesture', g)
  },

  // ---- Accounts ----

  addAccount(account: StoredSettings['accounts'][0]): void {
    const accounts = store.get('accounts') ?? []
    const existing = accounts.findIndex((a) => a.id === account.id)
    if (existing >= 0) {
      accounts[existing] = account
    } else {
      accounts.push(account)
    }
    store.set('accounts', accounts)
  },

  removeAccount(accountId: string): void {
    const accounts = (store.get('accounts') ?? []).filter((a) => a.id !== accountId)
    store.set('accounts', accounts)
  },

  // ---- Chores ----

  setChoresMode(mode: ChoresMode): void {
    store.set('choresMode', mode)
  },

  setChoresLists(lists: ChoresList[]): void {
    store.set('choresLists', lists)
  },

  // ---- Lists page ----

  setListsMode(mode: ListsMode): void {
    store.set('listsMode', mode)
  },

  setListsFilter(filter: ListsFilter): void {
    store.set('listsFilter', filter)
  },

  setListsSelectedIds(ids: string[]): void {
    store.set('listsSelectedIds', ids)
  },

  // ---- Cameras / integrations ----

  setCameras(cameras: WyzeCamera[]): void {
    store.set('cameras', cameras)
  },

  /** Empty key = keep the saved one (the form starts blank); `clear` erases it. */
  setRachioApiKey(key: string, clear = false): void {
    if (clear) { store.set('rachioApiKey', ''); return }
    if (!key)  return
    store.set('rachioApiKey', key)
  },

  /**
   * Save the Rinnai login. The password field starts blank once one is saved,
   * so an empty password keeps the stored one and only the email is updated.
   */
  setRinnaiCredentials(email: string, password: string, clear = false): void {
    if (clear) {
      store.set('rinnaiEmail',    '')
      store.set('rinnaiPassword', '')
      return
    }
    store.set('rinnaiEmail', email)
    if (password) store.set('rinnaiPassword', password)
  },

  // ---- Tesla Fleet API ----

  /** Bootstrap-time copy of client_id/secret from .env. No UI for these. */
  setTeslaFleetClientCredentials(clientId: string, clientSecret: string): void {
    store.set('teslaFleetClientId',     clientId)
    store.set('teslaFleetClientSecret', clientSecret)
  },

  /** Persist the long-lived refresh token after a successful OAuth flow. */
  setTeslaFleetRefreshToken(refreshToken: string): void {
    store.set('teslaFleetEncryptedRefreshToken',
      safeStorage.encryptString(refreshToken).toString('base64'))
    store.set('teslaConnectedAt', Date.now())
  },

  /** Returns the decrypted refresh token, or '' if not connected. */
  getTeslaFleetRefreshToken(): string {
    const enc = store.get('teslaFleetEncryptedRefreshToken')
    if (!enc) return ''
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch {
      return ''
    }
  },

  /** Cache the discovered energy site (one /products call per app run is enough). */
  setTeslaEnergySite(energySiteId: string, siteName: string): void {
    store.set('teslaEnergySiteId', energySiteId)
    store.set('teslaSiteName',     siteName)
  },

  setTeslaFleetRegion(region: 'na' | 'eu'): void {
    store.set('teslaFleetRegion', region)
  },

  /**
   * Reconcile the persisted vehicle list with what /products just returned.
   * - Keeps the user's `enabled` flag for vehicles still present (matched by id)
   * - Adds new vehicles as enabled-by-default
   * - Drops vehicles no longer on the account
   * Returns the new list so callers can ship it back to the renderer.
   */
  mergeTeslaVehicles(latest: TeslaVehicleConfig[]): TeslaVehicleConfig[] {
    const prev = store.get('teslaVehicles') ?? []
    const prevById = new Map(prev.map((v) => [v.id, v]))
    const merged = latest.map((v) => {
      const existing = prevById.get(v.id)
      // New vehicle → default enabled. Existing → preserve user's choice.
      return existing ? { ...v, enabled: existing.enabled } : { ...v, enabled: true }
    })
    store.set('teslaVehicles', merged)
    return merged
  },

  setTeslaVehicleEnabled(id: string, enabled: boolean): TeslaVehicleConfig[] {
    const list = (store.get('teslaVehicles') ?? []).map((v) =>
      v.id === id ? { ...v, enabled } : v
    )
    store.set('teslaVehicles', list)
    return list
  },

  /** Tear down on disconnect — leave client_id/secret since they come from .env. */
  clearTeslaFleetSession(): void {
    store.set('teslaFleetEncryptedRefreshToken', '')
    store.set('teslaEnergySiteId',  '')
    store.set('teslaSiteName',      '')
    store.set('teslaConnectedAt',   0)
    store.set('teslaVehicles',      [])
  },

  // ---- Tesla local Gateway (TEDAPI / direct connect) ----

  setTeslaConnectionMode(mode: 'fleet' | 'local'): void {
    store.set('teslaConnectionMode', mode)
  },

  /**
   * Persist the gateway host + Wi-Fi password (password stored encrypted).
   * The pinned certificate fingerprint belongs to the host it was recorded
   * from, so pointing at a different address drops it and the next successful
   * connection records that device's certificate instead. Changing only the
   * password keeps the pin.
   */
  setTeslaGatewayConfig(host: string, password: string): void {
    const nextHost = host || '192.168.91.1'
    if (nextHost !== store.get('teslaGatewayHost')) {
      store.set('teslaGatewayCertFingerprint', '')
    }
    store.set('teslaGatewayHost', nextHost)
    store.set('teslaGatewayEncryptedPassword',
      safeStorage.encryptString(password).toString('base64'))
    store.set('teslaGatewayConfigured', !!password)
  },

  /**
   * Record (or clear, with '') the gateway certificate fingerprint this dock
   * trusts. Stored colon-separated and uppercase, as the TLS layer reports it.
   * Not a credential: it identifies the device, it does not authenticate us.
   */
  setTeslaGatewayCertFingerprint(fingerprint: string): void {
    store.set('teslaGatewayCertFingerprint', fingerprint)
  },

  /** Returns the decrypted gateway password, or '' if not set. */
  getTeslaGatewayPassword(): string {
    const enc = store.get('teslaGatewayEncryptedPassword')
    if (!enc) return ''
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch {
      return ''
    }
  },

  clearTeslaGateway(): void {
    store.set('teslaGatewayEncryptedPassword', '')
    store.set('teslaGatewayConfigured', false)
    store.set('teslaGatewayCertFingerprint', '')
  },

  // ---- Dropbox ----

  setDropboxTokens(accessToken: string, refreshToken: string, accountId: string, expiry = 0): void {
    // Always use the safeStorage round-trip. encryptString throws outright when
    // no OS keyring backend is available (plain-text mode is never enabled), so
    // there is no weaker path to fall into. The previous canEncrypt branch
    // stored plain text on Linux and then tried to decrypt it, which broke.
    store.set('dropboxEncryptedAccessToken',  safeStorage.encryptString(accessToken).toString('base64'))
    store.set('dropboxEncryptedRefreshToken', safeStorage.encryptString(refreshToken).toString('base64'))
    store.set('dropboxAccessTokenExpiry', expiry)
    store.set('dropboxAccountId', accountId)
  },

  getDropboxTokens(): { accessToken: string; refreshToken: string; accountId: string; accessTokenExpiry: number } | null {
    const encAT = store.get('dropboxEncryptedAccessToken')
    const encRT = store.get('dropboxEncryptedRefreshToken')
    if (!encAT || !encRT) return null
    try {
      const accessToken  = safeStorage.decryptString(Buffer.from(encAT, 'base64'))
      const refreshToken = safeStorage.decryptString(Buffer.from(encRT, 'base64'))
      return {
        accessToken,
        refreshToken,
        accountId:        store.get('dropboxAccountId') as string,
        accessTokenExpiry: store.get('dropboxAccessTokenExpiry') as number,
      }
    } catch {
      return null
    }
  },

  clearDropboxTokens(): void {
    store.set('dropboxEncryptedAccessToken', '')
    store.set('dropboxEncryptedRefreshToken', '')
    store.set('dropboxAccessTokenExpiry', 0)
    store.set('dropboxAccountId', '')
  },

  setDropboxAppKey(key: string): void         { store.set('dropboxAppKey', key) },
  setDropboxAccountEmail(email: string): void { store.set('dropboxAccountEmail', email) },
  setDropboxEnabled(enabled: boolean): void   { store.set('dropboxEnabled', enabled) },
  setDropboxLastSync(ts: number): void        { store.set('dropboxLastSync', ts) },
  setDropboxFolderPaths(paths: string[]): void { store.set('dropboxFolderPaths', paths) },
  setDropboxPhotoCount(count: number): void   { store.set('dropboxPhotoCount', count) },

  // ---- iCloud Shared Albums ----

  setIcloudAlbumUrls(urls: string[]): void    { store.set('icloudAlbumUrls', urls) },
  setIcloudPhotosEnabled(enabled: boolean): void { store.set('icloudPhotosEnabled', enabled) },

  /** Record a sync pass: total photo count + per-album meta (ctag/count/error). */
  setIcloudSyncResult(count: number, meta: Record<string, { ctag: string; count: number; error: string; name: string }>, error: string): void {
    store.set('icloudPhotoCount', count)
    store.set('icloudAlbumMeta',  meta)
    store.set('icloudLastError',  error)
    store.set('icloudLastSync',   Date.now())
  },

  setIcloudError(error: string): void         { store.set('icloudLastError', error) },

  setMealsGoogleTaskList(accountId: string, taskListId: string): void {
    store.set('mealsGoogleAccountId',  accountId)
    store.set('mealsGoogleTaskListId', taskListId)
  },

  /** Does not touch mealsSource: the chosen calendar is remembered while the source is 'local'. */
  setMealsCalendar(accountId: string, calendarId: string): void {
    store.set('mealsCalendarAccountId', accountId)
    store.set('mealsCalendarId',        calendarId)
  },

  setMealsSource(source: MealsSource): void {
    store.set('mealsSource', source)
  },

  setFridgeGoogleTaskList(accountId: string, taskListId: string): void {
    store.set('fridgeGoogleAccountId',  accountId)
    store.set('fridgeGoogleTaskListId', taskListId)
  },

  setCameraWakeEnabled(enabled: boolean): void {
    store.set('cameraWakeEnabled', enabled)
  },

  setDeepSleepSchedule(start: string, end: string): void {
    store.set('deepSleepStart', start)
    store.set('deepSleepEnd',   end)
  },

  setCameraWakeCalibration(background: number[], threshold: number): void {
    store.set('cameraWakeBackground', background)
    store.set('cameraWakeThreshold',  threshold)
  },

  setCameraWakeThreshold(threshold: number): void {
    store.set('cameraWakeThreshold', threshold)
  },

  setPassiveDaySettings(backlightOffMinutes: number): void {
    store.set('passiveBacklightOffMinutes', backlightOffMinutes)
  },

  setActiveDaySettings(sustainSeconds: number, holdMinutes: number): void {
    store.set('motionSustainSeconds',  sustainSeconds)
    store.set('activeHoldMinutes',     holdMinutes)
  },

  /**
   * Save the bridge config. The password and API key inputs start blank once
   * they are stored, so an empty value for either keeps what is saved and lets
   * the user change just the email, host or API ID. `clear` resets everything.
   */
  setWyzeBridgeConfig(email: string, password: string, host: string, apiId: string, apiKey: string, clear = false): void {
    if (clear) {
      store.set('wyzeBridgeEmail',    '')
      store.set('wyzeBridgePassword', '')
      store.set('wyzeBridgeHost',     'localhost:8554')
      store.set('wyzeBridgeApiId',    '')
      store.set('wyzeBridgeApiKey',   '')
      return
    }
    store.set('wyzeBridgeEmail', email)
    store.set('wyzeBridgeHost',  host)
    store.set('wyzeBridgeApiId', apiId)
    if (password) store.set('wyzeBridgePassword', password)
    if (apiKey)   store.set('wyzeBridgeApiKey',   apiKey)
  },

  // ---- Ring ----

  setRingRefreshToken(refreshToken: string): void {
    store.set('ringEncryptedRefreshToken', safeStorage.encryptString(refreshToken).toString('base64'))
  },

  getRingRefreshToken(): string {
    const enc = store.get('ringEncryptedRefreshToken') as string
    if (!enc) return ''
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch {
      return ''
    }
  },

  clearRingRefreshToken(): void {
    store.set('ringEncryptedRefreshToken', '')
  },

  setRingAccountEmail(email: string): void {
    store.set('ringAccountEmail', email)
  },

  setRingSnapshotInterval(seconds: number): void {
    store.set('ringSnapshotIntervalSec', Math.max(5, Math.floor(seconds)))
  },
}
