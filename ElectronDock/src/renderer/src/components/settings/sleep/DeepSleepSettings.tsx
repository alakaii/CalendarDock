import { useSettingsStore } from '../../../store/settings.slice'
import { useUIStore } from '../../../store/ui.slice'

export default function DeepSleepSettings() {
  const deepSleepStart       = useSettingsStore((s) => s.deepSleepStart)
  const deepSleepEnd         = useSettingsStore((s) => s.deepSleepEnd)
  const setDeepSleepSchedule = useSettingsStore((s) => s.setDeepSleepSchedule)

  // ── Styles ─────────────────────────────────────────────────────────────────────

  const labelStyle = {
    color: 'var(--text-secondary)',
    fontSize: '0.8rem',
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
  }

  const inputStyle = {
    background: 'var(--input-bg)',
    border: '1px solid var(--input-border)',
    color: 'var(--text-primary)',
  }

  const cardStyle = {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: '0.75rem',
    padding: '1rem',
  }

  return (
    <div className="space-y-8 max-w-xl">
      {/* ── Deep Sleep schedule ───────────────────────────────────────────────── */}
      <div className="space-y-3">
        <p style={labelStyle}>Schedule</p>
        <div style={cardStyle} className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Camera and screen off. Touch anywhere to wake. Ideal for overnight hours.
            Inside this window, Slideshow Standby turns the screen off as soon as it starts.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Starts at</p>
              <input
                type="time"
                value={deepSleepStart}
                onChange={(e) => setDeepSleepSchedule(e.target.value, deepSleepEnd)}
                className="w-full px-3 py-2 rounded-xl text-sm outline-none min-h-[44px]"
                style={inputStyle}
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Ends at</p>
              <input
                type="time"
                value={deepSleepEnd}
                onChange={(e) => setDeepSleepSchedule(deepSleepStart, e.target.value)}
                className="w-full px-3 py-2 rounded-xl text-sm outline-none min-h-[44px]"
                style={inputStyle}
              />
            </div>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Supports overnight windows (e.g. 21:00 → 06:00 crossing midnight).
          </p>

        </div>
      </div>

      {/* ── Manual sleep ───────────────────────────────────────────────────────── */}
      <div className="space-y-3">
        <p style={labelStyle}>Sleep Now</p>
        <div style={cardStyle} className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            <strong>Sleep now</strong> starts Slideshow Standby; the screen stays on until the
            normal timer turns it off. <strong>Deep Sleep Now</strong> starts Slideshow Standby
            with the screen off right away. Touch the screen to wake from either.
          </p>
          {/* Manual sleep buttons. Both auto-clear on touch wake. */}
          <div className="grid grid-cols-1 gap-2">
            <button
              onClick={() => {
                // Standby only — slideshow plays, backlight follows the
                // normal passiveBacklightOffMinutes timer (or immediate
                // if the deep-sleep window happens to be active right now).
                useUIStore.getState().setMode('standby', 'sleep-button')
              }}
              className="w-full px-5 py-3 rounded-xl font-semibold text-sm min-h-[48px] transition-colors"
              style={{ background: '#3b82f6', color: '#fff' }}
              title="Start Slideshow Standby. Backlight stays on until the normal sleep timer fires."
            >
              Sleep now
            </button>
            <button
              onClick={() => {
                // Standby + force backlight off immediately, regardless of
                // the deep-sleep schedule. Equivalent to being inside the
                // deep-sleep window for one cycle.
                useUIStore.getState().setForceDeepSleep(true)
                useUIStore.getState().setMode('standby', 'deep-sleep-button')
              }}
              className="w-full px-5 py-3 rounded-xl font-semibold text-sm min-h-[48px] transition-colors"
              style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', color: 'var(--text-primary)' }}
              title="Slideshow Standby with the backlight off immediately. Touch screen to wake."
            >
              Deep Sleep Now
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
