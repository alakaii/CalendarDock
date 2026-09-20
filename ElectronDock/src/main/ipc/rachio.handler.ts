import { ipcMain } from 'electron'
import { rachioService } from '../services/rachio.service'
import { settingsService } from '../services/settings.service'

// ── Input checks ────────────────────────────────────────────────────────────
// These handlers open real valves, so ids and durations are re-checked here
// instead of relying on the renderer's types. Rachio ids are UUIDs, so hex
// digits and hyphens cover every id the API hands back. Durations mirror
// SprinklersPage, whose longest offered run is 30 minutes.

const RACHIO_ID_RE = /^[A-Za-z0-9-]{1,64}$/

const ZONE_MIN_SECONDS = 1
const ZONE_MAX_SECONDS = 1800   // 30 min, the longest run the UI offers

function requireId(value: unknown, what: string): string {
  if (typeof value !== 'string' || !RACHIO_ID_RE.test(value)) {
    throw new Error(`Invalid Rachio ${what}`)
  }
  return value
}

function requireZoneSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error('Zone run duration must be a whole number of seconds')
  }
  if (value < ZONE_MIN_SECONDS || value > ZONE_MAX_SECONDS) {
    throw new Error(`Zone run duration must be between ${ZONE_MIN_SECONDS} and ${ZONE_MAX_SECONDS} seconds`)
  }
  return value
}

export function registerRachioHandlers(): void {
  ipcMain.handle('rachio:get-devices', async () => {
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.getDevices(apiKey)
  })

  ipcMain.handle('rachio:start-zone', async (_event, payload: { zoneId: string; durationSec: number }) => {
    const zoneId      = requireId(payload?.zoneId, 'zone id')
    const durationSec = requireZoneSeconds(payload?.durationSec)
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.startZone(apiKey, zoneId, durationSec)
  })

  ipcMain.handle('rachio:stop-all', async (_event, payload: { deviceId: string }) => {
    const deviceId = requireId(payload?.deviceId, 'device id')
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.stopAll(apiKey, deviceId)
  })

  ipcMain.handle('rachio:get-schedules', async (_event, payload: { deviceId: string }) => {
    const deviceId = requireId(payload?.deviceId, 'device id')
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.getSchedules(apiKey, deviceId)
  })

  ipcMain.handle('rachio:enable-schedule', async (_event, payload: { scheduleId: string }) => {
    const scheduleId = requireId(payload?.scheduleId, 'schedule id')
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.enableSchedule(apiKey, scheduleId)
  })

  ipcMain.handle('rachio:disable-schedule', async (_event, payload: { scheduleId: string }) => {
    const scheduleId = requireId(payload?.scheduleId, 'schedule id')
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.disableSchedule(apiKey, scheduleId)
  })

  ipcMain.handle('rachio:skip-schedule', async (_event, payload: { scheduleId: string }) => {
    const scheduleId = requireId(payload?.scheduleId, 'schedule id')
    const apiKey = settingsService.get('rachioApiKey')
    if (!apiKey) throw new Error('Rachio API key not configured')
    return rachioService.skipSchedule(apiKey, scheduleId)
  })
}
