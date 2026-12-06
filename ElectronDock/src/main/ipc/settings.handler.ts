import { ipcMain, dialog, app, BrowserWindow } from 'electron'
import path from 'path'
import { settingsService } from '../services/settings.service'
import { photosService } from '../services/photos.service'
import { icloudService } from '../services/icloud.service'
import type { ThemeMode, SlideshowSettings, StandbyLayout, StandbyExitGesture, ChoresMode, ChoresList, ListsMode, ListsFilter, WyzeCamera, CalendarSwipeDirection, SidebarSlot, ArtMode, ArtScaleMode, SlideshowArea } from '../../preload/types'

/** Camera ids end up as a path segment on the local stream server. */
const CAMERA_ID_RE  = /^[A-Za-z0-9_-]{1,64}$/
/** Camera stream URLs are handed to ffmpeg, so only RTSP is accepted. */
const RTSP_URL_RE   = /^rtsps?:\/\//i
/** Bridge address: a hostname or IP, optionally with a port. */
const BRIDGE_HOST_RE = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/

const MAX_CAMERAS         = 32
const MAX_CAMERA_NAME_LEN = 100
const MAX_RTSP_URL_LEN    = 2048

/**
 * Rebuild the camera list from the renderer payload, keeping only the fields
 * of WyzeCamera and only values the downstream consumers (ffmpeg, the stream
 * server's URL paths) can handle. Throws on anything that does not fit.
 */
function parseCameras(input: unknown): WyzeCamera[] {
  if (!Array.isArray(input)) throw new Error('Cameras must be an array')
  if (input.length > MAX_CAMERAS) throw new Error(`At most ${MAX_CAMERAS} cameras can be saved`)

  return input.map((entry, i) => {
    const camera  = (entry ?? {}) as Partial<WyzeCamera>
    const id      = camera.id
    const name    = camera.name
    const rtspUrl = camera.rtspUrl
    const at      = `Camera ${i + 1}`

    if (typeof id !== 'string' || !CAMERA_ID_RE.test(id)) {
      throw new Error(`${at} has an invalid id`)
    }
    if (typeof name !== 'string' || !name.trim() || name.length > MAX_CAMERA_NAME_LEN) {
      throw new Error(`${at} has an invalid name`)
    }
    if (typeof rtspUrl !== 'string' || rtspUrl.length > MAX_RTSP_URL_LEN || !RTSP_URL_RE.test(rtspUrl)) {
      throw new Error(`${at} needs an rtsp:// or rtsps:// stream URL`)
    }
    // Only the known fields are persisted; anything else the renderer sent is dropped.
    return { id, name, rtspUrl }
  })
}

export function registerSettingsHandlers(win: BrowserWindow): void {
  // The last folder the user actually picked in the OS dialog. The photo folder
  // becomes the file watcher's root and the base directory the cdphoto:
  // protocol serves from, so it may only be set to a folder chosen that way.
  let lastBrowsedFolder: string | null = null

  ipcMain.handle('settings:get-all', async () => settingsService.getRendererSettings())

  ipcMain.handle(
    'settings:set-calendar-visible',
    async (_event, { calendarId, visible }: { calendarId: string; visible: boolean }) => {
      settingsService.setCalendarVisible(calendarId, visible)
    }
  )

  ipcMain.handle(
    'settings:set-calendar-color',
    async (_event, { calendarId, color }: { calendarId: string; color: string }) => {
      settingsService.setCalendarColor(calendarId, color)
    }
  )

  ipcMain.handle(
    'settings:set-weather-location',
    async (_event, { location }: { location: string }) => {
      settingsService.setWeatherLocation(location)
    }
  )

  ipcMain.handle(
    'settings:set-weather-units',
    async (_event, { units }: { units: 'imperial' | 'metric' }) => {
      settingsService.setWeatherUnits(units)
    }
  )

  ipcMain.handle(
    'settings:set-weather-api-key',
    async (_event, { apiKey, clear }: { apiKey: string; clear?: boolean }) => {
      settingsService.setWeatherApiKey(apiKey, !!clear)
    }
  )

  ipcMain.handle(
    'settings:set-standby-timeout',
    async (_event, { minutes }: { minutes: number }) => {
      settingsService.setStandbyTimeout(minutes)
    }
  )

  ipcMain.handle(
    'settings:set-timezone',
    async (_event, { tz }: { tz: string }) => {
      settingsService.setTimezone(tz)
    }
  )

  ipcMain.handle(
    'settings:set-calendar-color-override',
    async (_event, { calendarId, mode, color }: { calendarId: string; mode: 'light' | 'dark'; color: string }) => {
      settingsService.setCalendarColorOverride(calendarId, mode, color)
    }
  )

  ipcMain.handle(
    'settings:set-additional-timezones',
    async (_event, { zones }: { zones: string[] }) => {
      settingsService.setAdditionalTimezones(zones)
    }
  )

  ipcMain.handle('settings:browse-folder-dialog', async () => {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: 'Select Photo Folder'
    })
    if (result.canceled) return null
    lastBrowsedFolder = path.resolve(result.filePaths[0])
    return lastBrowsedFolder
  })

  ipcMain.handle(
    'settings:set-photo-folder',
    async (_event, { folderPath }: { folderPath: string }) => {
      if (typeof folderPath !== 'string' || !folderPath) {
        throw new Error('Photo folder must be a path')
      }
      if (!path.isAbsolute(folderPath)) {
        throw new Error('Photo folder must be an absolute path')
      }
      const resolved = path.resolve(folderPath)
      if (path.parse(resolved).root === resolved) {
        throw new Error('Photo folder cannot be a filesystem root')
      }
      // Either the folder the user just picked in the dialog, or the one that
      // is already configured (re-applying it restarts the watcher, which is
      // what switching the photo source back to the local folder needs).
      const stored  = settingsService.get('photoFolderPath')
      const current = stored ? path.resolve(stored) : null
      if (resolved !== lastBrowsedFolder && resolved !== current) {
        throw new Error('Photo folder must be chosen with the folder picker')
      }
      settingsService.setPhotoFolder(resolved)
      photosService.restartWatcher(resolved, win)
    }
  )

  ipcMain.handle(
    'settings:set-family-name',
    async (_event, { name }: { name: string }) => {
      settingsService.setFamilyName(name)
    }
  )

  ipcMain.handle(
    'settings:set-theme-mode',
    async (_event, { mode }: { mode: ThemeMode }) => {
      settingsService.setThemeMode(mode)
    }
  )

  ipcMain.handle(
    'settings:set-art-mode',
    async (_event, { mode }: { mode: ArtMode }) => {
      settingsService.setArtMode(mode)
    }
  )

  ipcMain.handle(
    'settings:set-ui-opacity',
    async (_event, { opacity }: { opacity: number }) => {
      settingsService.setUiOpacity(opacity)
    }
  )

  ipcMain.handle(
    'settings:set-art-scale-mode',
    async (_event, { mode }: { mode: ArtScaleMode }) => {
      settingsService.setArtScaleMode(mode)
    }
  )

  ipcMain.handle(
    'settings:set-art-pixelated',
    async (_event, { pixelated }: { pixelated: boolean }) => {
      settingsService.setArtPixelated(pixelated)
    }
  )

  ipcMain.handle(
    'settings:set-art-icon-fill',
    async (_event, { fill }: { fill: boolean }) => {
      settingsService.setArtIconFill(fill)
    }
  )

  ipcMain.handle(
    'settings:set-whitebox-opacity',
    async (_event, { opacity }: { opacity: number }) => {
      settingsService.setWhiteboxOpacity(opacity)
    }
  )

  ipcMain.handle(
    'settings:set-slideshow-area',
    async (_event, { area }: { area: SlideshowArea }) => {
      settingsService.setSlideshowArea(area)
    }
  )

  ipcMain.handle(
    'settings:set-launch-on-startup',
    async (_event, { enabled }: { enabled: boolean }) => {
      settingsService.setLaunchOnStartup(enabled)
      app.setLoginItemSettings({ openAtLogin: enabled })
    }
  )

  ipcMain.handle(
    'settings:set-meal-cell',
    async (_event, { key, value }: { key: string; value: string }) => {
      settingsService.setMealCell(key, value)
    }
  )

  ipcMain.handle(
    'settings:set-slideshow',
    async (_event, s: SlideshowSettings) => {
      settingsService.setSlideshowSettings(s)
    }
  )

  ipcMain.handle(
    'settings:set-calendar-swipe',
    async (_event, { view, direction }: { view: 'week' | 'month'; direction: CalendarSwipeDirection }) => {
      settingsService.setCalendarSwipe(view, direction)
    }
  )

  ipcMain.handle(
    'settings:set-sidebar-layout',
    async (_event, { layout }: { layout: SidebarSlot[] }) => {
      settingsService.setSidebarLayout(layout)
    }
  )

  ipcMain.handle(
    'settings:set-standby-layout',
    async (_event, l: StandbyLayout) => {
      settingsService.setStandbyLayout(l)
    }
  )

  ipcMain.handle(
    'settings:set-standby-exit-gesture',
    async (_event, g: StandbyExitGesture) => {
      settingsService.setStandbyExitGesture(g)
    }
  )

  ipcMain.handle(
    'settings:set-chores-mode',
    async (_event, { mode }: { mode: ChoresMode }) => {
      settingsService.setChoresMode(mode)
    }
  )

  ipcMain.handle(
    'settings:set-chores-lists',
    async (_event, { lists }: { lists: ChoresList[] }) => {
      settingsService.setChoresLists(lists)
    }
  )

  ipcMain.handle(
    'settings:set-lists-mode',
    async (_event, { mode }: { mode: ListsMode }) => {
      settingsService.setListsMode(mode)
    }
  )

  ipcMain.handle(
    'settings:set-lists-filter',
    async (_event, { filter }: { filter: ListsFilter }) => {
      settingsService.setListsFilter(filter)
    }
  )

  ipcMain.handle(
    'settings:set-lists-selected-ids',
    async (_event, { ids }: { ids: string[] }) => {
      settingsService.setListsSelectedIds(ids)
    }
  )

  ipcMain.handle(
    'settings:set-cameras',
    async (_event, { cameras }: { cameras: unknown }) => {
      settingsService.setCameras(parseCameras(cameras))
    }
  )

  ipcMain.handle(
    'settings:set-rachio-api-key',
    async (_event, { key, clear }: { key: string; clear?: boolean }) => {
      settingsService.setRachioApiKey(key, !!clear)
    }
  )

  ipcMain.handle(
    'settings:set-rinnai-credentials',
    async (_event, { email, password, clear }: { email: string; password: string; clear?: boolean }) => {
      settingsService.setRinnaiCredentials(email, password, !!clear)
    }
  )

ipcMain.handle(
    'settings:set-meals-google-task-list',
    async (_event, { accountId, taskListId }: { accountId: string; taskListId: string }) => {
      settingsService.setMealsGoogleTaskList(accountId, taskListId)
    }
  )

  // Both empty = clear the meals calendar. These values gate the
  // calendar:update-event / calendar:delete-event handlers.
  ipcMain.handle(
    'settings:set-meals-calendar',
    async (_event, { accountId, calendarId }: { accountId: unknown; calendarId: unknown }) => {
      if (typeof accountId !== 'string' || typeof calendarId !== 'string') {
        throw new Error('Meals calendar account and calendar ids must be strings')
      }
      settingsService.setMealsCalendar(accountId, calendarId)
    }
  )

  ipcMain.handle(
    'settings:set-meals-source',
    async (_event, { source }: { source: unknown }) => {
      if (source !== 'local' && source !== 'calendar') {
        throw new Error("Meals source must be 'local' or 'calendar'")
      }
      settingsService.setMealsSource(source)
    }
  )

  ipcMain.handle(
    'settings:set-camera-wake-enabled',
    async (_event, { enabled }: { enabled: boolean }) => {
      settingsService.setCameraWakeEnabled(enabled)
    }
  )

  ipcMain.handle(
    'settings:set-deep-sleep-schedule',
    async (_event, { start, end }: { start: string; end: string }) => {
      settingsService.setDeepSleepSchedule(start, end)
    }
  )

  ipcMain.handle(
    'settings:set-camera-wake-calibration',
    async (_event, { background, threshold }: { background: number[]; threshold: number }) => {
      settingsService.setCameraWakeCalibration(background, threshold)
    }
  )

  ipcMain.handle(
    'settings:set-camera-wake-threshold',
    async (_event, { threshold }: { threshold: number }) => {
      settingsService.setCameraWakeThreshold(threshold)
    }
  )

  ipcMain.handle(
    'settings:set-passive-day',
    async (_event, { backlightOffMinutes }: { backlightOffMinutes: number }) => {
      settingsService.setPassiveDaySettings(backlightOffMinutes)
    }
  )

  ipcMain.handle(
    'settings:set-active-day',
    async (_event, { sustainSeconds, holdMinutes }: { sustainSeconds: number; holdMinutes: number }) => {
      settingsService.setActiveDaySettings(sustainSeconds, holdMinutes)
    }
  )

  ipcMain.handle(
    'settings:set-calendar-order',
    async (_event, { ids }: { ids: string[] }) => {
      settingsService.setCalendarOrder(ids)
    }
  )

  ipcMain.handle(
    'settings:set-meals-font-size',
    async (_event, { size }: { size: number }) => {
      settingsService.setMealsFontSize(size)
    }
  )

  ipcMain.handle(
    'settings:set-fridge-google-task-list',
    async (_event, { accountId, taskListId }: { accountId: string; taskListId: string }) => {
      settingsService.setFridgeGoogleTaskList(accountId, taskListId)
    }
  )

  ipcMain.handle(
    'settings:set-wyze-bridge-config',
    async (_event, { email, password, host, apiId, apiKey, clear }: { email: string; password: string; host: string; apiId: string; apiKey: string; clear?: boolean }) => {
      // The host is pasted into the rtsp:// URLs the camera list is built from,
      // so keep it to a bare hostname or IP with an optional port.
      if (!clear && (typeof host !== 'string' || !BRIDGE_HOST_RE.test(host))) {
        throw new Error('Bridge host must be a hostname or IP, optionally with a port (e.g. localhost:8554)')
      }
      settingsService.setWyzeBridgeConfig(email, password, host, apiId, apiKey, !!clear)
    }
  )

  ipcMain.handle(
    'settings:set-ring-snapshot-interval',
    async (_event, { seconds }: { seconds: number }) => {
      settingsService.setRingSnapshotInterval(seconds)
    }
  )

  ipcMain.handle(
    'settings:set-icloud-album-urls',
    async (_event, { urls }: { urls: string[] }) => {
      settingsService.setIcloudAlbumUrls(urls)
      // Resync so newly added albums download and removed albums' files are
      // pruned from the cache (sync deletes files whose album key is gone).
      icloudService.syncIfEnabled(win).catch((err) => console.warn('[icloud] album-list sync failed:', err))
    }
  )

  ipcMain.handle(
    'settings:set-icloud-photos-enabled',
    async (_event, { enabled }: { enabled: boolean }) => {
      settingsService.setIcloudPhotosEnabled(enabled)
      // Fold the albums into the pool when enabled, drop them when disabled.
      if (enabled) icloudService.syncIfEnabled(win).catch((err) => console.warn('[icloud] enable sync failed:', err))
      else         icloudService.clearList(win)
    }
  )
}
