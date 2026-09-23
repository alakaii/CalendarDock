import { useSettingsStore } from '../../../store/settings.slice'
import type { CalendarSwipeDirection } from '../../../../../preload/types'

// ── Swipe direction picker ───────────────────────────────────────────────────
const SWIPE_DIRECTIONS: { value: CalendarSwipeDirection; label: string }[] = [
  { value: 'horizontal', label: 'Left / Right' },
  { value: 'vertical',   label: 'Up / Down' },
  { value: 'both',       label: 'Both' },
]

function SwipeRow({
  label,
  value,
  onChange,
}: {
  label: string
  value: CalendarSwipeDirection
  onChange: (v: CalendarSwipeDirection) => void
}) {
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {label}
      </label>
      <div className="grid grid-cols-3 gap-2">
        {SWIPE_DIRECTIONS.map((d) => {
          const isSel = value === d.value
          return (
            <button
              key={d.value}
              onClick={() => onChange(d.value)}
              className="px-3 py-2 rounded-lg text-xs font-semibold border transition-colors"
              style={{
                background:  isSel ? 'rgba(59,130,246,0.12)' : 'var(--bg-base)',
                borderColor: isSel ? '#3b82f6' : 'var(--border)',
                color:       isSel ? '#3b82f6' : 'var(--text-primary)',
              }}
            >
              {d.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Calendar › View: swipe navigation for week and month views. */
export default function CalendarViewSettings() {
  const calendarSwipeWeek  = useSettingsStore((s) => s.calendarSwipeWeek)
  const calendarSwipeMonth = useSettingsStore((s) => s.calendarSwipeMonth)
  const setCalendarSwipe   = useSettingsStore((s) => s.setCalendarSwipe)

  const labelStyle = { color: 'var(--text-primary)' }
  const subStyle   = { color: 'var(--text-secondary)' }

  return (
    <div className="space-y-8 max-w-xl">
      {/* ── Swipe direction ─────────────────────────────────────── */}
      <section className="space-y-4">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Swipe to navigate</label>
          <p className="text-xs mt-0.5" style={subStyle}>
            Direction(s) that move to the previous / next week or month.
          </p>
        </div>
        <SwipeRow
          label="Week view"
          value={calendarSwipeWeek}
          onChange={(v) => setCalendarSwipe('week', v)}
        />
        <SwipeRow
          label="Month view"
          value={calendarSwipeMonth}
          onChange={(v) => setCalendarSwipe('month', v)}
        />
      </section>
    </div>
  )
}
