import { ipcMain } from 'electron'
import { rinnaiService } from '../services/rinnai.service'
import { settingsService } from '../services/settings.service'

// ── Input checks ────────────────────────────────────────────────────────────
// These handlers drive a real appliance, so every value is re-checked here
// rather than trusting the renderer's types. Bounds mirror WaterHeaterPage:
// setpoint 90–140 °F in 5° steps, recirculation 5–60 minutes.
// The Rinnai shadow takes the setpoint in Fahrenheit (set_domestic_temperature).

const TEMP_MIN_F  = 90
const TEMP_MAX_F  = 140   // never above this, whatever the UI offers
const TEMP_STEP_F = 5

const RECIRC_MIN_MINUTES = 5
const RECIRC_MAX_MINUTES = 60

// AWS IoT thing names allow letters, digits, ':', '_' and '-'.
const THING_NAME_RE = /^[A-Za-z0-9_:-]{1,128}$/

function requireThingName(value: unknown): string {
  if (typeof value !== 'string' || !THING_NAME_RE.test(value)) {
    throw new Error('Invalid Rinnai device id')
  }
  return value
}

function requireSetpointF(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Water heater temperature must be a number')
  }
  if (value < TEMP_MIN_F || value > TEMP_MAX_F) {
    throw new Error(`Water heater temperature must be between ${TEMP_MIN_F} and ${TEMP_MAX_F} °F`)
  }
  if (value % TEMP_STEP_F !== 0) {
    throw new Error(`Water heater temperature must be a multiple of ${TEMP_STEP_F} °F`)
  }
  return value
}

function requireRecircMinutes(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error('Recirculation duration must be a whole number of minutes')
  }
  if (value < RECIRC_MIN_MINUTES || value > RECIRC_MAX_MINUTES) {
    throw new Error(`Recirculation duration must be between ${RECIRC_MIN_MINUTES} and ${RECIRC_MAX_MINUTES} minutes`)
  }
  return value
}

export function registerRinnaiHandlers(): void {
  ipcMain.handle('rinnai:get-devices', async () => {
    const email    = settingsService.get('rinnaiEmail')
    const password = settingsService.get('rinnaiPassword')
    if (!email || !password) throw new Error('Rinnai credentials not configured')
    return rinnaiService.getDevices(email, password)
  })

  ipcMain.handle('rinnai:set-temperature', async (_event, payload: { thingName: string; temp: number }) => {
    const thingName = requireThingName(payload?.thingName)
    const temp      = requireSetpointF(payload?.temp)
    const email    = settingsService.get('rinnaiEmail')
    const password = settingsService.get('rinnaiPassword')
    if (!email || !password) throw new Error('Rinnai credentials not configured')
    return rinnaiService.setTemperature(email, password, thingName, temp)
  })

  ipcMain.handle('rinnai:set-recirculation', async (_event, payload: {
    thingName: string; enabled: boolean; durationMinutes?: number
  }) => {
    const thingName = requireThingName(payload?.thingName)
    if (typeof payload?.enabled !== 'boolean') throw new Error('Recirculation state must be true or false')
    const enabled         = payload.enabled
    const durationMinutes = requireRecircMinutes(payload?.durationMinutes)
    const email    = settingsService.get('rinnaiEmail')
    const password = settingsService.get('rinnaiPassword')
    if (!email || !password) throw new Error('Rinnai credentials not configured')
    return rinnaiService.setRecirculation(email, password, thingName, enabled, durationMinutes)
  })
}
