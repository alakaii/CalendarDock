/**
 * Browser-mode mock for window.api (Electron IPC).
 * Used when running in browser preview / Vite dev server without Electron.
 */
import type {
  CalendarDockAPI, AppList, ListItem, GTaskList, GTask, MealPlan,
  GoogleAccount, CalendarListItem, CalendarEvent, MealsSource
} from '../../preload/types'
import { defaults as settingsDefaults } from './store/settings.slice'

const noop = async () => {}

function uuid() {
  return Math.random().toString(36).slice(2)
}

// In-memory state for browser preview
let _lists: AppList[] = [
  { id: 'chores', name: 'Chores', items: [] },
]

let _mealPlan: MealPlan = {}

// Mock Google task lists
const _taskLists: GTaskList[] = []
let _tasks: GTask[] = []

// ---- Mock Google account, calendars and events ----

const MOCK_ACCOUNT: GoogleAccount = {
  id: 'mock-account',
  email: 'family@example.com',
  displayName: 'Mock Family',
}

const _calendars: CalendarListItem[] = [
  {
    id: 'family@mock', accountId: MOCK_ACCOUNT.id, summary: 'Family',
    backgroundColor: '#4285F4', foregroundColor: '#FFFFFF', primary: true, accessRole: 'owner',
  },
  {
    id: 'meals@mock', accountId: MOCK_ACCOUNT.id, summary: 'Meals',
    backgroundColor: '#F4511E', foregroundColor: '#FFFFFF', primary: false, accessRole: 'owner',
  },
]

// Meals calendar selection (mirrors settings.service; defaults match there)
let _mealsCalendarAccountId = ''
let _mealsCalendarId        = ''
let _mealsSource: MealsSource = 'local'

const MAX_EVENT_TITLE_LEN = 200

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** Local calendar date as YYYY-MM-DD (the all-day format Google returns). */
function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** Local time as ISO 8601 with offset, like Google's start.dateTime. */
function localIso(d: Date): string {
  const off  = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const abs  = Math.abs(off)
  return `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:00${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

function addDays(d: Date, days: number): Date {
  const out = new Date(d)
  out.setDate(out.getDate() + days)
  return out
}

/** Event start/end as epoch ms. All-day dates are local midnight. */
function eventMs(value: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number)
    return new Date(y, m - 1, d).getTime()
  }
  return Date.parse(value)
}

function allDayEvent(calendarId: string, day: Date, title: string): CalendarEvent {
  return {
    id: uuid(), calendarId, accountId: MOCK_ACCOUNT.id, title,
    start: ymd(day), end: ymd(addDays(day, 1)), allDay: true, status: 'confirmed',
  }
}

function seedEvents(): CalendarEvent[] {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const weekStart = addDays(today, -today.getDay()) // Sunday
  const t = today.getDay()
  // Today plus two other days, all inside the current Sunday-to-Saturday week.
  const mealDays = [t, (t + 1) % 7, (t + 3) % 7].map((i) => addDays(weekStart, i))
  const meals = ['Tacos', 'Spaghetti and meatballs', 'Grilled salmon']

  const practiceStart = new Date(today); practiceStart.setHours(17, 30)
  const practiceEnd   = new Date(today); practiceEnd.setHours(18, 30)

  return [
    ...mealDays.map((d, i) => allDayEvent('meals@mock', d, meals[i])),
    {
      id: uuid(), calendarId: 'family@mock', accountId: MOCK_ACCOUNT.id, title: 'Soccer practice',
      start: localIso(practiceStart), end: localIso(practiceEnd), allDay: false, status: 'confirmed',
    },
  ]
}

let _events: CalendarEvent[] = seedEvents()

/** Same guard the main process applies to calendar:update-event / delete-event. */
function assertMealsCalendar(accountId: string, calendarId: string): void {
  if (
    _mealsSource !== 'calendar' ||
    !_mealsCalendarAccountId || !_mealsCalendarId ||
    accountId !== _mealsCalendarAccountId || calendarId !== _mealsCalendarId
  ) {
    throw new Error('Events can only be changed on the configured meals calendar')
  }
}

function cleanTitle(title: string): string {
  const trimmed = (title ?? '').trim()
  if (!trimmed) throw new Error('Event title cannot be empty')
  if (trimmed.length > MAX_EVENT_TITLE_LEN) {
    throw new Error(`Event title must be ${MAX_EVENT_TITLE_LEN} characters or fewer`)
  }
  return trimmed
}

const mock: CalendarDockAPI = {
  auth: {
    startFlow: async () => ({ accountId: MOCK_ACCOUNT.id, email: MOCK_ACCOUNT.email }),
    removeAccount: noop,
    listAccounts: async () => [MOCK_ACCOUNT],
    onReauthRequired: () => {}
  },
  calendar: {
    listCalendars: async (accountId) => _calendars.filter((c) => c.accountId === accountId),
    fetchEvents: async ({ entries, timeMin, timeMax }) => {
      const min = Date.parse(timeMin)
      const max = Date.parse(timeMax)
      const wanted = new Set(entries.map((e) => `${e.accountId}::${e.calendarId}`))
      return _events.filter((ev) =>
        wanted.has(`${ev.accountId}::${ev.calendarId}`) &&
        eventMs(ev.start) < max &&
        eventMs(ev.end) > min
      )
    },
    createEvent: async (payload) => {
      const ev: CalendarEvent = {
        id: uuid(),
        calendarId: payload.calendarId,
        accountId: payload.accountId,
        title: cleanTitle(payload.title),
        start: payload.allDay ? payload.start.split('T')[0] : payload.start,
        end:   payload.allDay ? payload.end.split('T')[0]   : payload.end,
        allDay: payload.allDay,
        description: payload.description,
        status: 'confirmed',
      }
      _events = [..._events, ev]
      return ev
    },
    updateEvent: async ({ accountId, calendarId, eventId, title }) => {
      assertMealsCalendar(accountId, calendarId)
      const clean = cleanTitle(title)
      const ev = _events.find((e) => e.id === eventId && e.calendarId === calendarId && e.accountId === accountId)
      if (!ev) throw new Error('Event not found')
      const updated = { ...ev, title: clean }
      _events = _events.map((e) => (e === ev ? updated : e))
      return updated
    },
    deleteEvent: async ({ accountId, calendarId, eventId }) => {
      assertMealsCalendar(accountId, calendarId)
      const before = _events.length
      _events = _events.filter((e) => !(e.id === eventId && e.calendarId === calendarId && e.accountId === accountId))
      if (_events.length === before) throw new Error('Event not found')
    }
  },
  settings: {
    getAll: async () => ({
      ...settingsDefaults,
      accounts: [MOCK_ACCOUNT],
      calendarPreferences: {},
      weather: { location: 'New York', units: 'imperial', apiKey: '' },
      photoFolderPath: '',
      standbyTimeoutMinutes: 10,
      launchOnStartup: false,
      familyName: 'Smith',
      themeMode: 'auto',
      lists: _lists,
      mealPlan: _mealPlan,
      slideshow: { ...settingsDefaults.slideshow, durationSec: 8, sortOrder: 'filename', transition: 'fade', transitionDurationMs: 1500 },
      standbyExitGesture: 'double-tap',
      mealsCalendarAccountId: _mealsCalendarAccountId,
      mealsCalendarId:        _mealsCalendarId,
      mealsSource:            _mealsSource,
    }),
    setMealsCalendar: async (accountId, calendarId) => {
      _mealsCalendarAccountId = accountId
      _mealsCalendarId        = calendarId
    },
    setMealsSource: async (source) => {
      _mealsSource = source
    },
    setCalendarVisible: noop,
    setCalendarColor: noop,
    setWeatherLocation: noop,
    setWeatherUnits: noop,
    setWeatherApiKey: noop,
    setStandbyTimeout: noop,
    browseFolderDialog: async () => null,
    setPhotoFolder: noop,
    setFamilyName: noop,
    setThemeMode: noop,
    setLaunchOnStartup: noop,
    setMealCell: async (key, value) => {
      if (value.trim()) {
        _mealPlan = { ..._mealPlan, [key]: value.trim() }
      } else {
        const { [key]: _, ...rest } = _mealPlan
        _mealPlan = rest
      }
    },
    setSlideshowSettings: noop,
    setStandbyLayout: noop,
    setStandbyExitGesture: noop,
    // Not persisted in the preview: the store keeps its own optimistic copy.
    setCalendarColorOverride: noop,
    setCalendarOrder: noop,
    setMealsFontSize: noop,
    setTimezone: noop,
    setAdditionalTimezones: noop,
    setArtMode: noop,
    setUiOpacity: noop,
    setArtScaleMode: noop,
    setArtPixelated: noop,
    setArtIconFill: noop,
    setWhiteboxOpacity: noop,
    setSlideshowArea: noop,
    setCalendarSwipe: noop,
    setSidebarLayout: noop,
    setChoresMode: noop,
    setChoresLists: noop,
    setListsMode: noop,
    setListsFilter: noop,
    setListsSelectedIds: noop,
    setCameras: noop,
    setRachioApiKey: noop,
    setRinnaiCredentials: noop,
    setMealsGoogleTaskList: noop,
    setFridgeGoogleTaskList: noop,
    setCameraWakeEnabled: noop,
    setDeepSleepSchedule: noop,
    setCameraWakeCalibration: noop,
    setCameraWakeThreshold: noop,
    setPassiveDaySettings: noop,
    setActiveDaySettings: noop,
    setWyzeBridgeConfig: noop,
    setRingSnapshotInterval: noop,
    setIcloudAlbumUrls: noop,
    setIcloudPhotosEnabled: noop
  },
  lists: {
    addList: async (name) => {
      const l: AppList = { id: uuid(), name, items: [] }
      _lists = [..._lists, l]
      return l
    },
    removeList: async (listId) => {
      _lists = _lists.filter((l) => l.id !== listId)
    },
    addItem: async (listId, text) => {
      const item: ListItem = { id: uuid(), text, checked: false, createdAt: Date.now() }
      _lists = _lists.map((l) =>
        l.id === listId ? { ...l, items: [...l.items, item] } : l
      )
      return item
    },
    toggleItem: async (listId, itemId, checked) => {
      _lists = _lists.map((l) =>
        l.id === listId
          ? { ...l, items: l.items.map((it) => (it.id === itemId ? { ...it, checked } : it)) }
          : l
      )
    },
    removeItem: async (listId, itemId) => {
      _lists = _lists.map((l) =>
        l.id === listId ? { ...l, items: l.items.filter((it) => it.id !== itemId) } : l
      )
    }
  },
  tasks: {
    listTaskLists: async () => _taskLists,
    listTasks: async () => _tasks,
    createTask: async (accountId, taskListId, title, notes, due) => {
      const t: GTask = {
        id: uuid(), taskListId, accountId, title,
        notes, due, status: 'needsAction',
        updated: new Date().toISOString()
      }
      _tasks = [..._tasks, t]
      return t
    },
    setComplete: async (accountId, taskListId, taskId, complete) => {
      const t = _tasks.find((x) => x.id === taskId)
      if (!t) throw new Error('Task not found')
      const updated = { ...t, status: complete ? 'completed' as const : 'needsAction' as const }
      _tasks = _tasks.map((x) => (x.id === taskId ? updated : x))
      return updated
    },
    updateTask: async (accountId, taskListId, taskId, patch) => {
      const t = _tasks.find((x) => x.id === taskId)
      if (!t) throw new Error('Task not found')
      const updated = { ...t, ...patch }
      _tasks = _tasks.map((x) => (x.id === taskId ? updated : x))
      return updated
    },
    deleteTask: async (_accountId, _taskListId, taskId) => {
      _tasks = _tasks.filter((x) => x.id !== taskId)
    }
  },
  photos: {
    getList: async () => [],
    onListUpdated: () => {},
    advance: async () => {},
    setPaused: async () => {},
    wakeFromDeepSleep: async () => {},
    syncIcloud: async () => ({ ok: true, count: 0, error: '' }),
    getIcloudStatus: async () => ({ enabled: false, albums: [], lastSync: 0, photoCount: 0, lastError: '', isSyncing: false }),
    resyncAll: async () => ({
      dropbox: { skipped: true, ok: true, indexed: 0, cached: 0, error: '' },
      icloud:  { skipped: true, ok: true, count: 0, error: '' },
    }),
  },
  weather: {
    fetch: async () => ({
      temp: 72,
      feelsLike: 70,
      condition: 'Clear',
      conditionIcon: '01d',
      conditionDescription: 'clear sky',
      humidity: 45,
      city: 'New York',
      fetchedAt: Date.now()
    }),
    fetchForecast: async () => {
      const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
      const icons = ['01d','02d','10d','03d','01d','13d']
      const descs = ['clear sky','few clouds','light rain','overcast clouds','clear sky','light snow']
      const highs = [72, 68, 65, 61, 70, 55]
      const lows  = [58, 55, 54, 50, 56, 44]
      return Array.from({ length: 6 }, (_, i) => {
        const d = new Date()
        d.setDate(d.getDate() + i)
        const yr  = d.getFullYear()
        const mo  = String(d.getMonth() + 1).padStart(2, '0')
        const dy  = String(d.getDate()).padStart(2, '0')
        return {
          date:                 `${yr}-${mo}-${dy}`,
          dayLabel:             i === 0 ? 'Today' : days[d.getDay()],
          high:                 highs[i],
          low:                  lows[i],
          conditionIcon:        icons[i],
          conditionDescription: descs[i]
        }
      })
    }
  },
  // Device integrations are not simulated in the preview: inert stubs only.
  art: {
    getFullscreen: async () => null,
    setFullscreen: async () => null,
    clearFullscreen: noop,
  },
  dropbox: {
    connect: async () => { throw new Error('Not available in browser preview') },
    disconnect: noop,
    syncNow: noop,
    getStatus: async () => ({ connected: false, email: '', lastSync: 0, isSyncing: false }),
    setConfig: noop,
    onProgress: () => {},
  },
  cameras: {
    startStream: async () => { throw new Error('Not available in browser preview') },
    stopStream: noop,
    stopAllStreams: noop,
    bridgeStatus: async () => 'not-found' as const,
    bridgeStart: noop,
    bridgeStop: noop,
    bridgeRemove: noop,
  },
  rachio: {
    getDevices: async () => [],
    startZone: noop,
    stopAll: noop,
    getSchedules: async () => [],
    enableSchedule: noop,
    disableSchedule: noop,
    skipSchedule: noop,
  },
  rinnai: {
    getDevices: async () => [],
    setTemperature: noop,
    setRecirculation: noop,
  },
  tesla: {
    getStatus: async () => { throw new Error('Not available in browser preview') },
    connect: async () => { throw new Error('Not available in browser preview') },
    disconnect: noop,
    getConnectionStatus: async () => ({ connected: false, siteName: '', connectedAt: 0 }),
    listVehicles: async () => [],
    setVehicleEnabled: async () => [],
    refreshProducts: async () => [],
    setConnectionMode: noop,
    setGatewayConfig: noop,
    clearGatewayConfig: noop,
    resetGatewayTrust: noop,
    testLocalConnection: async () => ({ ok: false, siteName: '', error: 'Not available in browser preview', certMismatch: false }),
  },
  ring: {
    connect: async () => ({ state: 'error' as const, email: '', errorMessage: 'Not available in browser preview', twoFactorPrompt: '' }),
    submit2fa: async () => ({ state: 'error' as const, email: '', errorMessage: 'Not available in browser preview', twoFactorPrompt: '' }),
    disconnect: noop,
    getStatus: async () => ({ state: 'disconnected' as const, email: '', errorMessage: '', twoFactorPrompt: '' }),
    listCameras: async () => [],
    snapshotUrl: async () => '',
  },
  system: {
    setDisplayPower: noop,
    enterFullscreen: noop,
  },
  log: {
    forward: noop,
  },
  logs: {
    get: async () => [],
  },
  updates: {
    check: async () => ({ currentVersion: 'preview', latestVersion: null, hasUpdate: false, debUrl: null, publishedAt: null, unavailableReason: 'Not available in browser preview' }),
    install: noop,
    getSchedule: async () => ({ enabled: false, time: '03:00' }),
    setSchedule: async (schedule) => schedule,
    onProgress: () => {},
  }
}

if (!window.api) {
  // @ts-ignore
  window.api = mock
  console.info('[CalendarDock] Running in browser preview mode — Electron APIs mocked')
}
