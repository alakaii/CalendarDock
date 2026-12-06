import { ipcMain } from 'electron'
import { calendarService } from '../services/calendar.service'
import { settingsService } from '../services/settings.service'
import type { CreateEventPayload, UpdateEventPayload, DeleteEventPayload } from '../../preload/types'

const MAX_EVENT_TITLE_LEN = 200

/** Every listed field of `input` must be a non-empty string. Throws otherwise. */
function requireStrings<K extends string>(input: unknown, keys: readonly K[]): Record<K, string> {
  if (!input || typeof input !== 'object') throw new Error('Invalid event payload')
  const record = input as Record<string, unknown>
  const out = {} as Record<K, string>
  for (const key of keys) {
    const value = record[key]
    if (typeof value !== 'string' || !value) throw new Error(`Invalid event payload: ${key} is required`)
    out[key] = value
  }
  return out
}

/**
 * Edits and deletes are only allowed on the configured meals calendar, and only
 * while the meals page is sourced from it. The renderer cannot use these
 * channels to touch any other calendar.
 */
function assertMealsCalendar(accountId: string, calendarId: string): void {
  const mealsAccountId  = settingsService.get('mealsCalendarAccountId')
  const mealsCalendarId = settingsService.get('mealsCalendarId')
  const mealsSource     = settingsService.get('mealsSource')
  if (
    mealsSource !== 'calendar' ||
    !mealsAccountId || !mealsCalendarId ||
    accountId !== mealsAccountId || calendarId !== mealsCalendarId
  ) {
    throw new Error('Events can only be changed on the configured meals calendar')
  }
}

function parseUpdateEventPayload(input: unknown): UpdateEventPayload {
  const { accountId, calendarId, eventId, title: rawTitle } =
    requireStrings(input, ['accountId', 'calendarId', 'eventId', 'title'] as const)
  const title = rawTitle.trim()
  if (!title) throw new Error('Event title cannot be empty')
  if (title.length > MAX_EVENT_TITLE_LEN) {
    throw new Error(`Event title must be ${MAX_EVENT_TITLE_LEN} characters or fewer`)
  }
  assertMealsCalendar(accountId, calendarId)
  return { accountId, calendarId, eventId, title }
}

function parseDeleteEventPayload(input: unknown): DeleteEventPayload {
  const { accountId, calendarId, eventId } =
    requireStrings(input, ['accountId', 'calendarId', 'eventId'] as const)
  assertMealsCalendar(accountId, calendarId)
  return { accountId, calendarId, eventId }
}

export function registerCalendarHandlers(): void {
  ipcMain.handle('calendar:list-calendars', async (_event, { accountId }: { accountId: string }) => {
    return calendarService.listCalendars(accountId)
  })

  ipcMain.handle(
    'calendar:fetch-events',
    async (
      _event,
      payload: {
        entries: Array<{ accountId: string; calendarId: string }>
        timeMin: string
        timeMax: string
      }
    ) => {
      return calendarService.fetchEvents(payload)
    }
  )

  ipcMain.handle('calendar:create-event', async (_event, payload: CreateEventPayload) => {
    return calendarService.createEvent(payload)
  })

  ipcMain.handle('calendar:update-event', async (_event, payload: unknown) => {
    return calendarService.updateEventTitle(parseUpdateEventPayload(payload))
  })

  ipcMain.handle('calendar:delete-event', async (_event, payload: unknown) => {
    await calendarService.deleteEvent(parseDeleteEventPayload(payload))
  })
}
