import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { addDays } from 'date-fns'
import { useQueryClient } from '@tanstack/react-query'
import { useSettingsStore } from '../../store/settings.slice'
import { useUIStore } from '../../store/ui.slice'
import { useMealEvents, localDateKey as dateKey } from '../../hooks/useMealEvents'
import type { CalendarEvent } from '../../../../preload/types'

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY_LONG  = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Below this axis width the "Dinner" caption is shrunk to fit beside the plate. */
const NARROW_AXIS_PX = 80

type MealKind = 'event' | 'override' | 'default' | 'none'

/**
 * Bottom-of-CalendarView strip showing dinners for the 7 days of the week
 * currently displayed (Sunday to Saturday), rendered only in week view. Its
 * day cells line up under FullCalendar's day columns: the left label takes
 * exactly the width of FullCalendar's time axis (`axisWidth`, measured by
 * CalendarView), and the 7 cells share the rest equally.
 *
 * Meal resolution for each day, first match wins:
 *   1. All-day event(s) on the linked meals calendar covering that date
 *      (only when Meal source is "Google Calendar" and a calendar is chosen).
 *      Several are joined with " / "; the first is the editable one.
 *   2. `${YYYY-MM-DD}-dinner` in mealPlan: a local date-specific override.
 *   3. `${dow}-dinner` in mealPlan: the weekly default from the Meals page,
 *      shown dimmed and italic so it reads as a default, not a plan.
 *
 * Tapping a day opens a centered modal with a large input (much better for
 * the kiosk's touchscreen keyboard than a cramped inline input). With a
 * meals calendar linked, saving creates/updates/deletes that day's all-day
 * event on the calendar; otherwise it writes the local date override. The
 * plate label on the left routes to the Meals page for the weekly rotation.
 */
export default function DinnerStrip({
  weekStart,
  axisWidth,
  gutterWidth,
}: {
  /** Space FullCalendar leaves right of the last day column (scrollbar gutter), in px. */
  gutterWidth: number
  /** Sunday (local midnight) of the week FullCalendar is showing. */
  weekStart: Date
  /** Width of FullCalendar's time axis in px; null until measured. */
  axisWidth: number | null
}) {
  const mealPlan    = useSettingsStore((s) => s.mealPlan)
  const setMealCell = useSettingsStore((s) => s.setMealCell)
  const setPage     = useUIStore((s) => s.setPage)
  const queryClient = useQueryClient()
  const { byDate, linked, accountId, calendarId } = useMealEvents(weekStart)

  // Tick once per minute so the "today" highlight rolls forward at midnight
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const iv = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(iv)
  }, [])
  const todayKey = dateKey(now)

  const [editingDate, setEditingDate] = useState<Date | null>(null)

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))

  function eventsFor(d: Date): CalendarEvent[] {
    return linked ? byDate.get(dateKey(d)) ?? [] : []
  }

  function weeklyDefaultFor(d: Date): string {
    return (mealPlan[`${d.getDay()}-dinner`] ?? '').trim()
  }

  function dateOverrideFor(d: Date): string {
    return (mealPlan[`${dateKey(d)}-dinner`] ?? '').trim()
  }

  function mealFor(d: Date): { value: string; kind: MealKind } {
    const evs = eventsFor(d)
    if (evs.length > 0) {
      const joined = evs.map((e) => e.title.trim()).filter(Boolean).join(' / ')
      if (joined) return { value: joined, kind: 'event' }
    }
    const override = dateOverrideFor(d)
    if (override) return { value: override, kind: 'override' }
    const def = weeklyDefaultFor(d)
    if (def) return { value: def, kind: 'default' }
    return { value: '', kind: 'none' }
  }

  const narrow = axisWidth !== null && axisWidth < NARROW_AXIS_PX
  const labelStyle: CSSProperties = axisWidth !== null
    ? { width: axisWidth, minWidth: axisWidth, maxWidth: axisWidth }
    : { minWidth: 96 }

  // ── Edit handlers (the modal awaits these and shows errors) ──
  const editingEvent    = editingDate ? eventsFor(editingDate)[0] : undefined
  const editingOverride = editingDate ? dateOverrideFor(editingDate) : ''

  async function saveMeal(date: Date, next: string): Promise<void> {
    const key = `${dateKey(date)}-dinner`
    if (!linked) {
      setMealCell(key, next)
      return
    }
    const ev = eventsFor(date)[0]
    if (!next) {
      if (ev) {
        await window.api.calendar.deleteEvent({ accountId: ev.accountId, calendarId: ev.calendarId, eventId: ev.id })
      }
    } else if (ev) {
      await window.api.calendar.updateEvent({ accountId: ev.accountId, calendarId: ev.calendarId, eventId: ev.id, title: next })
    } else {
      await window.api.calendar.createEvent({
        accountId,
        calendarId,
        title: next,
        start: dateKey(date),
        end: dateKey(addDays(date, 1)), // exclusive end
        allDay: true,
      })
    }
    // The calendar is now the source of truth for this day; drop any local
    // override so it cannot resurface if the event is later removed elsewhere.
    if (dateOverrideFor(date)) setMealCell(key, '')
    await queryClient.invalidateQueries({ queryKey: ['events'] })
  }

  return (
    <>
      <div
        className="flex-shrink-0 w-full flex items-stretch"
        style={{
          background: 'linear-gradient(180deg, rgba(245,158,11,0.08), rgba(245,158,11,0.14))',
          borderTop: '1px solid rgba(245,158,11,0.35)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Section label, as wide as FullCalendar's time axis; taps through to Meals for the weekly rotation */}
        <button
          onClick={() => setPage('meals')}
          className={`flex flex-col items-center justify-center py-2 flex-shrink-0 overflow-hidden transition-colors hover:bg-amber-500/10 active:bg-amber-500/15 ${narrow ? 'px-0.5' : 'px-2'}`}
          style={{ borderRight: '1px solid rgba(245,158,11,0.25)', minHeight: 44, ...labelStyle }}
          aria-label="Edit weekly meal rotation"
          title="Edit weekly rotation"
        >
          <span className="text-[20px] leading-none mb-0.5">🍽️</span>
          <span
            className={`font-bold uppercase leading-none ${narrow ? 'text-[9px] tracking-normal' : 'text-xs tracking-wide'}`}
            style={{ color: '#f59e0b' }}
          >
            Dinner
          </span>
        </button>

        {/* 7 day columns, equal-width, aligned with the calendar's day columns */}
        <div className="flex-1 flex min-w-0" style={{ marginRight: gutterWidth }}>
          {days.map((d, i) => {
            const isToday = dateKey(d) === todayKey
            const { value, kind } = mealFor(d)
            const dim = kind === 'default' || kind === 'none'
            return (
              <button
                key={dateKey(d)}
                onClick={() => setEditingDate(d)}
                className="flex-1 flex flex-col items-center justify-center px-3 py-2 min-w-0 min-h-[44px] transition-colors hover:bg-amber-500/10 active:bg-amber-500/15"
                style={{
                  borderRight: i < days.length - 1 ? '1px solid rgba(245,158,11,0.15)' : 'none',
                  background: isToday ? 'rgba(245,158,11,0.18)' : 'transparent',
                }}
                title={
                  value
                    ? `${isToday ? 'Tonight' : DAY_SHORT[d.getDay()]}: ${value}${kind === 'default' ? ' (weekly default)' : ''} (tap to edit)`
                    : 'Tap to plan dinner'
                }
              >
                <span
                  className="text-[11px] font-bold uppercase tracking-wide leading-none mb-1"
                  style={{ color: isToday ? '#f59e0b' : 'var(--text-secondary)' }}
                >
                  {isToday ? 'Tonight' : `${DAY_SHORT[d.getDay()]} ${d.getDate()}`}
                </span>
                <span
                  className="text-sm leading-snug truncate w-full text-center"
                  style={{
                    color: dim ? 'var(--text-secondary)' : 'var(--text-primary)',
                    fontStyle: dim ? 'italic' : 'normal',
                    opacity: kind === 'none' ? 0.5 : kind === 'default' ? 0.7 : 1,
                  }}
                >
                  {value || '—'}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {editingDate && (
        <DinnerEditModal
          date={editingDate}
          isToday={dateKey(editingDate) === todayKey}
          weeklyDefault={weeklyDefaultFor(editingDate)}
          current={editingEvent?.title.trim() || editingOverride}
          canUseDefault={!!editingEvent || !!editingOverride}
          onSave={(next) => saveMeal(editingDate, next)}
          onClose={() => setEditingDate(null)}
        />
      )}
    </>
  )
}

// ── Modal ────────────────────────────────────────────────────────────────────

function DinnerEditModal({
  date,
  isToday,
  weeklyDefault,
  current,
  canUseDefault,
  onSave,
  onClose,
}: {
  date:          Date
  isToday:       boolean
  weeklyDefault: string
  /** The day's planned meal (calendar event title, else local override); '' if none. */
  current:       string
  /** True when the day has an event or override that "Use weekly default" would remove. */
  canUseDefault: boolean
  /** Persist `next` for this day; '' clears it back to the weekly default. Rejects on failure. */
  onSave:        (next: string) => Promise<void>
  onClose:       () => void
}) {
  // Seed the input with the planned meal if there is one; otherwise the
  // weekly default, so a tap with a default of "Tacos" lets you edit "Tacos"
  // without retyping. Saving it unchanged is a no-op.
  const initial = current || weeklyDefault
  const [draft, setDraft]   = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Autofocus + select all so the existing text is replaceable in one tap
    setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 50)
  }, [])

  // Close on Escape (anywhere) unless a save is in flight; Enter to save is handled on the input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const dayLabel = isToday
    ? `Tonight · ${DAY_LONG[date.getDay()]}, ${MONTH_SHORT[date.getMonth()]} ${date.getDate()}`
    : `${DAY_LONG[date.getDay()]}, ${MONTH_SHORT[date.getMonth()]} ${date.getDate()}`

  const trimmed   = draft.trim()
  const unchanged = trimmed === initial.trim()

  const run = async (next: string) => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave(next)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save dinner')
      setSaving(false)
    }
  }

  // Empty input clears the day (falls back to the weekly default)
  const submit = () => {
    if (unchanged) { onClose(); return }
    void run(trimmed)
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.75)' }}
      onClick={() => { if (!saving) onClose() }}
    >
      <div
        className="rounded-2xl shadow-2xl"
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--card-border)',
          width: 'min(560px, 92vw)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header: close button top-right, content centered */}
        <div className="relative px-8 pt-8 pb-2 flex flex-col items-center text-center">
          <button
            onClick={onClose}
            disabled={saving}
            className="absolute right-3 top-3 p-2 rounded-lg opacity-60 hover:opacity-100 transition-opacity disabled:opacity-30"
            aria-label="Close"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          <span className="text-[40px] leading-none mb-2">🍽️</span>
          <span className="text-xs font-bold uppercase tracking-widest" style={{ color: '#f59e0b' }}>
            Dinner
          </span>
          <span className="text-base mt-1" style={{ color: 'var(--text-secondary)' }}>
            {dayLabel}
          </span>
        </div>

        {/* Input */}
        <div className="px-8 pt-4">
          <input
            ref={inputRef}
            type="text"
            value={draft}
            disabled={saving}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); submit() }
            }}
            placeholder="What's for dinner?"
            className="w-full text-xl rounded-xl outline-none text-center"
            style={{
              background: 'var(--bg-base)',
              color: 'var(--text-primary)',
              border: '2px solid #f59e0b',
              padding: '14px 16px',
              caretColor: '#f59e0b',
            }}
          />
          {weeklyDefault && (
            <p className="mt-3 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
              Weekly default for {DAY_LONG[date.getDay()]}: <span className="font-medium">{weeklyDefault}</span>
            </p>
          )}
          {error && (
            <p className="mt-3 text-sm text-center text-red-500">{error}</p>
          )}
        </div>

        {/* Action row */}
        <div className="px-8 py-6 flex items-center justify-end gap-2 flex-wrap">
          {canUseDefault && (
            <button
              onClick={() => void run('')}
              disabled={saving}
              className="px-4 py-2.5 rounded-xl font-semibold text-sm min-h-[44px] disabled:opacity-50"
              style={{ background: 'transparent', border: '1px solid var(--card-border)', color: 'var(--text-secondary)' }}
              title="Clear this day's meal and use the weekly default"
            >
              Use weekly default
            </button>
          )}
          <button
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2.5 rounded-xl font-semibold text-sm min-h-[44px] disabled:opacity-50"
            style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', color: 'var(--text-primary)' }}
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving}
            className="px-5 py-2.5 rounded-xl font-semibold text-sm min-h-[44px] disabled:opacity-70"
            style={{ background: '#f59e0b', color: '#fff' }}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
