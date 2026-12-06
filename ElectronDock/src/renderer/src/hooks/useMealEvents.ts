import { useMemo } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { addDays } from 'date-fns'
import { useSettingsStore } from '../store/settings.slice'
import type { CalendarEvent } from '../../../preload/types'

/** YYYY-MM-DD for a Date in local time. */
export function localDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Parse a `YYYY-MM-DD` string as a LOCAL date (midnight local). Never use
 * `new Date('YYYY-MM-DD')`, which parses as UTC and lands on the previous
 * day in US time zones. Accepts a full ISO string too (uses its date part).
 */
export function parseLocalDate(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

/**
 * The meals calendar counts as linked only when the meal source is
 * explicitly 'calendar' AND a calendar has been chosen. Otherwise meals are
 * local only (the remembered calendar is kept but ignored).
 */
export function useMealsCalendarLink() {
  const source     = useSettingsStore((s) => s.mealsSource)
  const accountId  = useSettingsStore((s) => s.mealsCalendarAccountId)
  const calendarId = useSettingsStore((s) => s.mealsCalendarId)
  const linked     = source === 'calendar' && !!accountId && !!calendarId
  return { linked, accountId, calendarId }
}

/**
 * All-day events on the linked meals calendar for the displayed week,
 * grouped by local `YYYY-MM-DD`. A multi-day all-day event appears under
 * every date in [start, end) (end is exclusive, Google convention).
 * Timed and cancelled events are ignored.
 *
 * The query key starts with 'events' so any `invalidateQueries({ queryKey:
 * ['events'] })` (after creating, editing or deleting an event) refreshes it.
 */
export function useMealEvents(weekStart: Date) {
  const { linked, accountId, calendarId } = useMealsCalendarLink()

  // Pad a day each side so time-zone edges never clip an all-day event
  const timeMin = addDays(weekStart, -1).toISOString()
  const timeMax = addDays(weekStart, 8).toISOString()

  const query = useQuery({
    queryKey: ['events', 'meals', accountId, calendarId, timeMin],
    queryFn: (): Promise<CalendarEvent[]> =>
      window.api.calendar.fetchEvents({
        entries: [{ accountId, calendarId }],
        timeMin,
        timeMax
      }),
    enabled: linked,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 10 * 60 * 1000,
    placeholderData: keepPreviousData
  })

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>()
    if (!linked) return map
    for (const ev of query.data ?? []) {
      if (!ev.allDay || ev.status === 'cancelled') continue
      // keepPreviousData can briefly serve another calendar's results
      if (ev.accountId !== accountId || ev.calendarId !== calendarId) continue
      const start = parseLocalDate(ev.start)
      if (!start) continue
      const parsedEnd = parseLocalDate(ev.end)
      // Guard against a missing or non-advancing end: treat as a single day
      const end = parsedEnd && parsedEnd > start ? parsedEnd : addDays(start, 1)
      for (let d = start; d < end; d = addDays(d, 1)) {
        const key = localDateKey(d)
        const list = map.get(key)
        if (list) list.push(ev)
        else map.set(key, [ev])
      }
    }
    return map
  }, [query.data, linked, accountId, calendarId])

  return { byDate, linked, accountId, calendarId, isLoading: query.isLoading }
}
