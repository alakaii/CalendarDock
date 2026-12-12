import { create } from 'zustand'
import type { AppSettings, AppList, ThemeMode, SlideshowSettings, StandbyLayout, StandbyExitGesture, ChoresMode, ChoresList, ListsMode, ListsFilter, WyzeCamera, CalendarSwipeDirection, SidebarSlot, ArtMode, ArtScaleMode, SlideshowArea, MealsSource } from '../../../preload/types'

interface SettingsState extends AppSettings {
  loadFromMain: () => Promise<void>
  setCalendarVisible: (calendarId: string, visible: boolean) => void
  setAllCalendarsVisible: (calendarIds: string[], visible: boolean) => void
  setCalendarColor: (calendarId: string, color: string) => void
  setCalendarColorOverride: (calendarId: string, mode: 'light' | 'dark', color: string) => void
  setCalendarOrder: (ids: string[]) => void
  setMealsFontSize: (size: number) => void
  setFamilyName: (name: string) => void
  setThemeMode: (mode: ThemeMode) => void
  setArtMode: (mode: ArtMode) => void
  setUiOpacity: (opacity: number) => void
  setArtScaleMode: (mode: ArtScaleMode) => void
  setArtPixelated: (pixelated: boolean) => void
  setArtIconFill: (fill: boolean) => void
  setWhiteboxOpacity: (opacity: number) => void
  setSlideshowArea: (area: SlideshowArea) => void
  setTimezone: (tz: string) => void
  setAdditionalTimezones: (zones: string[]) => void
  setMealCell: (key: string, value: string) => void
  setSlideshowSettings: (s: SlideshowSettings) => void
  setCalendarSwipe: (view: 'week' | 'month', direction: CalendarSwipeDirection) => void
  setSidebarLayout: (layout: SidebarSlot[]) => void
  setStandbyLayout: (l: StandbyLayout) => void
  setStandbyExitGesture: (g: StandbyExitGesture) => void
  // List mutations (optimistic)
  addList: (name: string) => Promise<AppList>
  removeList: (listId: string) => void
  addItem: (listId: string, text: string) => Promise<void>
  toggleItem: (listId: string, itemId: string, checked: boolean) => void
  removeItem: (listId: string, itemId: string) => void
  // Chores / Lists config
  setChoresMode: (mode: ChoresMode) => void
  setChoresLists: (lists: ChoresList[]) => void
  setListsMode: (mode: ListsMode) => void
  setListsFilter: (filter: ListsFilter) => void
  setListsSelectedIds: (ids: string[]) => void
  // Integrations
  setCameras: (cameras: WyzeCamera[]) => void
  /** Saves a new key. An empty key is ignored so a blank form keeps the saved one. */
  setRachioApiKey: (key: string) => void
  clearRachioApiKey: () => void
  /** An empty password keeps the saved one and updates only the email. */
  setRinnaiCredentials: (email: string, password: string) => void
  clearRinnaiCredentials: () => void
  setMealsGoogleTaskList:  (accountId: string, taskListId: string) => void
  /** Does not change mealsSource. */
  setMealsCalendar:        (accountId: string, calendarId: string) => void
  setMealsSource:          (source: MealsSource) => void
  setFridgeGoogleTaskList: (accountId: string, taskListId: string) => void
  setCameraWakeEnabled:    (enabled: boolean) => void
  setDeepSleepSchedule:   (start: string, end: string) => void
  setCameraWakeCalibration:(background: number[], threshold: number) => void
  setCameraWakeThreshold:  (threshold: number) => void
  setPassiveDaySettings:   (backlightOffMinutes: number) => void
  setActiveDaySettings:    (sustainSeconds: number, holdMinutes: number) => void
  /** Empty password / apiKey keep the saved ones. */
  setWyzeBridgeConfig: (email: string, password: string, host: string, apiId: string, apiKey: string) => void
  clearWyzeBridgeConfig: () => void
  setRingSnapshotInterval: (seconds: number) => void
  setTeslaConnectionMode: (mode: 'fleet' | 'local') => void
  setIcloudAlbumUrls: (urls: string[]) => void
  setIcloudPhotosEnabled: (enabled: boolean) => void
  setDropboxFolderPaths: (paths: string[]) => void
}

/** Exported so the browser-preview mock (api-mock.ts) can return a complete AppSettings. */
export const defaults: AppSettings = {
  accounts: [],
  configured: {
    rachioApiKey:           false,
    rinnaiPassword:         false,
    teslaFleetClientSecret: false,
    wyzeBridgePassword:     false,
    wyzeBridgeApiKey:       false,
    weatherApiKey:          false,
  },
  calendarPreferences: {},
  calendarOrder: [],
  weather: { location: '', units: 'imperial', apiKey: '' },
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
  lists: [],
  mealPlan: {},
  calendarSwipeWeek:  'horizontal',
  calendarSwipeMonth: 'horizontal',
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
  ],
  slideshow: {
    durationSec: 8,
    sortOrder: 'filename',
    transition: 'fade',
    transitionDurationMs: 1500,
    cropMode: 'fit',
    focusSafeZonePercent: 60,
  },
  standbyLayout: {
    time:    { corner: 'top-left',     enabled: true },
    weather: { corner: 'top-left',     enabled: true },
    events:  { corner: 'top-left',     enabled: true },
    water:   { corner: 'bottom-right', enabled: true },
    tesla:   { corner: 'bottom-left',  enabled: false },
    priority: ['time', 'weather', 'events', 'water', 'tesla'],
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
  standbyExitGesture: 'double-tap' as StandbyExitGesture,
  choresMode: 'local' as ChoresMode,
  choresLists: [{ id: 'chores', name: 'Chores' }],
  listsMode: 'google' as ListsMode,
  listsFilter: 'all' as ListsFilter,
  listsSelectedIds: [],
  cameras: [] as WyzeCamera[],
  rinnaiEmail: '',
  teslaFleetClientId:     '',
  teslaFleetRegion:       'na' as const,
  teslaEnergySiteId:      '',
  teslaSiteName:          '',
  teslaConnectedAt:       0,
  teslaVehicles:          [],
  teslaConnectionMode:    'fleet',
  teslaGatewayHost:       '192.168.91.1',
  teslaGatewayConfigured: false,
  teslaGatewayCertFingerprint: '',
  mealsGoogleAccountId:  '',
  mealsGoogleTaskListId: '',
  mealsCalendarAccountId: '',
  mealsCalendarId:        '',
  mealsSource:            'local' as MealsSource,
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
  wyzeBridgeHost:     'localhost:8554',
  wyzeBridgeApiId:    '',
  ringAccountEmail:        '',
  ringSnapshotIntervalSec: 30,
}

export const useSettingsStore = create<SettingsState>((set) => ({
  ...defaults,

  loadFromMain: async () => {
    const settings = await window.api.settings.getAll()
    set(settings)
  },

  setCalendarVisible: (calendarId, visible) => {
    window.api.settings.setCalendarVisible(calendarId, visible)
    set((s) => ({
      calendarPreferences: {
        ...s.calendarPreferences,
        [calendarId]: { ...(s.calendarPreferences[calendarId] ?? {}), visible }
      }
    }))
  },

  setAllCalendarsVisible: (calendarIds, visible) => {
    calendarIds.forEach((id) => window.api.settings.setCalendarVisible(id, visible))
    set((s) => {
      const updated = { ...s.calendarPreferences }
      calendarIds.forEach((id) => {
        updated[id] = { ...(updated[id] ?? {}), visible }
      })
      return { calendarPreferences: updated }
    })
  },

  setCalendarColor: (calendarId, color) => {
    window.api.settings.setCalendarColor(calendarId, color)
    set((s) => ({
      calendarPreferences: {
        ...s.calendarPreferences,
        [calendarId]: {
          ...(s.calendarPreferences[calendarId] ?? { visible: true }),
          colorOverrideLight: color,
          colorOverrideDark:  color,
        }
      }
    }))
  },

  setCalendarColorOverride: (calendarId, mode, color) => {
    window.api.settings.setCalendarColorOverride(calendarId, mode, color)
    set((s) => {
      const key  = mode === 'light' ? 'colorOverrideLight' : 'colorOverrideDark'
      const next = { ...(s.calendarPreferences[calendarId] ?? { visible: true }) }
      if (color) next[key] = color
      else       delete next[key]
      return {
        calendarPreferences: { ...s.calendarPreferences, [calendarId]: next }
      }
    })
  },

  setCalendarOrder: (ids) => {
    window.api.settings.setCalendarOrder(ids)
    set({ calendarOrder: ids })
  },

  setMealsFontSize: (size) => {
    window.api.settings.setMealsFontSize(size)
    set({ mealsFontSize: size })
  },

  setFamilyName: (name) => {
    window.api.settings.setFamilyName(name)
    set({ familyName: name })
  },

  setThemeMode: (mode) => {
    window.api.settings.setThemeMode(mode)
    set({ themeMode: mode })
  },

  setArtMode: (mode) => {
    window.api.settings.setArtMode(mode)
    set({ artMode: mode })
  },

  setUiOpacity: (opacity) => {
    const clamped = Math.max(20, Math.min(100, Math.round(opacity)))
    window.api.settings.setUiOpacity(clamped)
    set({ uiOpacity: clamped })
  },

  setArtScaleMode: (mode) => {
    window.api.settings.setArtScaleMode(mode)
    set({ artScaleMode: mode })
  },

  setArtPixelated: (pixelated) => {
    window.api.settings.setArtPixelated(pixelated)
    set({ artPixelated: pixelated })
  },

  setArtIconFill: (fill) => {
    window.api.settings.setArtIconFill(fill)
    set({ artIconFill: fill })
  },

  setWhiteboxOpacity: (opacity) => {
    const clamped = Math.max(0, Math.min(100, Math.round(opacity)))
    window.api.settings.setWhiteboxOpacity(clamped)
    set({ whiteboxOpacity: clamped })
  },

  setSlideshowArea: (area) => {
    window.api.settings.setSlideshowArea(area)
    set({ slideshowArea: area })
  },

  setTimezone: (tz) => {
    window.api.settings.setTimezone(tz)
    set({ timezone: tz })
  },

  setAdditionalTimezones: (zones) => {
    window.api.settings.setAdditionalTimezones(zones)
    set({ additionalTimezones: zones })
  },

  setMealCell: (key, value) => {
    window.api.settings.setMealCell(key, value)
    set((s) => ({
      mealPlan: value.trim()
        ? { ...s.mealPlan, [key]: value.trim() }
        : Object.fromEntries(Object.entries(s.mealPlan).filter(([k]) => k !== key))
    }))
  },

  setSlideshowSettings: (s) => {
    window.api.settings.setSlideshowSettings(s)
    set({ slideshow: s })
  },

  setCalendarSwipe: (view, direction) => {
    window.api.settings.setCalendarSwipe(view, direction)
    set(view === 'week'
      ? { calendarSwipeWeek: direction }
      : { calendarSwipeMonth: direction })
  },

  setSidebarLayout: (layout) => {
    window.api.settings.setSidebarLayout(layout)
    set({ sidebarLayout: layout })
  },

  setStandbyLayout: (l) => {
    window.api.settings.setStandbyLayout(l)
    set({ standbyLayout: l })
  },

  setStandbyExitGesture: (g) => {
    window.api.settings.setStandbyExitGesture(g)
    set({ standbyExitGesture: g })
  },

  addList: async (name) => {
    const newList = await window.api.lists.addList(name)
    set((s) => ({ lists: [...s.lists, newList] }))
    return newList
  },

  removeList: (listId) => {
    window.api.lists.removeList(listId)
    set((s) => ({ lists: s.lists.filter((l) => l.id !== listId) }))
  },

  addItem: async (listId, text) => {
    const item = await window.api.lists.addItem(listId, text)
    set((s) => ({
      lists: s.lists.map((l) =>
        l.id === listId ? { ...l, items: [...l.items, item] } : l
      )
    }))
  },

  toggleItem: (listId, itemId, checked) => {
    window.api.lists.toggleItem(listId, itemId, checked)
    set((s) => ({
      lists: s.lists.map((l) =>
        l.id === listId
          ? { ...l, items: l.items.map((it) => (it.id === itemId ? { ...it, checked } : it)) }
          : l
      )
    }))
  },

  removeItem: (listId, itemId) => {
    window.api.lists.removeItem(listId, itemId)
    set((s) => ({
      lists: s.lists.map((l) =>
        l.id === listId ? { ...l, items: l.items.filter((it) => it.id !== itemId) } : l
      )
    }))
  },

  setChoresMode: (mode) => {
    window.api.settings.setChoresMode(mode)
    set({ choresMode: mode })
  },

  setChoresLists: (lists) => {
    window.api.settings.setChoresLists(lists)
    set({ choresLists: lists })
  },

  setListsMode: (mode) => {
    window.api.settings.setListsMode(mode)
    set({ listsMode: mode })
  },

  setListsFilter: (filter) => {
    window.api.settings.setListsFilter(filter)
    set({ listsFilter: filter })
  },

  setListsSelectedIds: (ids) => {
    window.api.settings.setListsSelectedIds(ids)
    set({ listsSelectedIds: ids })
  },

  setCameras: (cameras) => {
    window.api.settings.setCameras(cameras)
    set({ cameras })
  },

  setRachioApiKey: (key) => {
    window.api.settings.setRachioApiKey(key)
    if (!key) return
    set((s) => ({ configured: { ...s.configured, rachioApiKey: true } }))
  },

  clearRachioApiKey: () => {
    window.api.settings.setRachioApiKey('', true)
    set((s) => ({ configured: { ...s.configured, rachioApiKey: false } }))
  },

  setRinnaiCredentials: (email, password) => {
    window.api.settings.setRinnaiCredentials(email, password)
    set((s) => ({
      rinnaiEmail: email,
      configured: { ...s.configured, rinnaiPassword: s.configured.rinnaiPassword || !!password },
    }))
  },

  clearRinnaiCredentials: () => {
    window.api.settings.setRinnaiCredentials('', '', true)
    set((s) => ({
      rinnaiEmail: '',
      configured: { ...s.configured, rinnaiPassword: false },
    }))
  },

setMealsGoogleTaskList: (accountId, taskListId) => {
    window.api.settings.setMealsGoogleTaskList(accountId, taskListId)
    set({ mealsGoogleAccountId: accountId, mealsGoogleTaskListId: taskListId })
  },

  setMealsCalendar: (accountId, calendarId) => {
    window.api.settings.setMealsCalendar(accountId, calendarId)
    set({ mealsCalendarAccountId: accountId, mealsCalendarId: calendarId })
  },

  setMealsSource: (source) => {
    window.api.settings.setMealsSource(source)
    set({ mealsSource: source })
  },

  setFridgeGoogleTaskList: (accountId, taskListId) => {
    window.api.settings.setFridgeGoogleTaskList(accountId, taskListId)
    set({ fridgeGoogleAccountId: accountId, fridgeGoogleTaskListId: taskListId })
  },

  setCameraWakeEnabled: (enabled) => {
    window.api.settings.setCameraWakeEnabled(enabled)
    set({ cameraWakeEnabled: enabled })
  },

  setDeepSleepSchedule: (start, end) => {
    window.api.settings.setDeepSleepSchedule(start, end)
    set({ deepSleepStart: start, deepSleepEnd: end })
  },

  setCameraWakeCalibration: (background, threshold) => {
    window.api.settings.setCameraWakeCalibration(background, threshold)
    set({ cameraWakeBackground: background, cameraWakeThreshold: threshold })
  },

  setCameraWakeThreshold: (threshold) => {
    window.api.settings.setCameraWakeThreshold(threshold)
    set({ cameraWakeThreshold: threshold })
  },

  setPassiveDaySettings: (backlightOffMinutes) => {
    window.api.settings.setPassiveDaySettings(backlightOffMinutes)
    set({ passiveBacklightOffMinutes: backlightOffMinutes })
  },

  setActiveDaySettings: (sustainSeconds, holdMinutes) => {
    window.api.settings.setActiveDaySettings(sustainSeconds, holdMinutes)
    set({ motionSustainSeconds: sustainSeconds, activeHoldMinutes: holdMinutes })
  },

  setWyzeBridgeConfig: (email, password, host, apiId, apiKey) => {
    window.api.settings.setWyzeBridgeConfig(email, password, host, apiId, apiKey)
    set((s) => ({
      wyzeBridgeEmail: email, wyzeBridgeHost: host, wyzeBridgeApiId: apiId,
      configured: {
        ...s.configured,
        wyzeBridgePassword: s.configured.wyzeBridgePassword || !!password,
        wyzeBridgeApiKey:   s.configured.wyzeBridgeApiKey   || !!apiKey,
      },
    }))
  },

  clearWyzeBridgeConfig: () => {
    window.api.settings.setWyzeBridgeConfig('', '', 'localhost:8554', '', '', true)
    set((s) => ({
      wyzeBridgeEmail: '', wyzeBridgeHost: 'localhost:8554', wyzeBridgeApiId: '',
      configured: { ...s.configured, wyzeBridgePassword: false, wyzeBridgeApiKey: false },
    }))
  },

  setRingSnapshotInterval: (seconds) => {
    const clamped = Math.max(5, Math.floor(seconds))
    window.api.settings.setRingSnapshotInterval(clamped)
    set({ ringSnapshotIntervalSec: clamped })
  },

  setTeslaConnectionMode: (mode) => {
    window.api.tesla.setConnectionMode(mode)
    set({ teslaConnectionMode: mode })
  },

  setIcloudAlbumUrls: (urls) => {
    window.api.settings.setIcloudAlbumUrls(urls)
    set({ icloudAlbumUrls: urls })
  },

  setIcloudPhotosEnabled: (enabled) => {
    window.api.settings.setIcloudPhotosEnabled(enabled)
    set({ icloudPhotosEnabled: enabled })
  },

  setDropboxFolderPaths: (paths) => {
    window.api.dropbox.setConfig({ folderPaths: paths })
    set({ dropboxFolderPaths: paths })
  },
}))
