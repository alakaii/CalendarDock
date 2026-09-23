import { useSettingsStore } from '../../../store/settings.slice'

export default function CameraWakeSettings() {
  const enabled                    = useSettingsStore((s) => s.cameraWakeEnabled)
  const passiveBacklightOffMinutes = useSettingsStore((s) => s.passiveBacklightOffMinutes)
  const motionSustainSeconds       = useSettingsStore((s) => s.motionSustainSeconds)
  const activeHoldMinutes          = useSettingsStore((s) => s.activeHoldMinutes)

  const setCameraWakeEnabled     = useSettingsStore((s) => s.setCameraWakeEnabled)
  const setPassiveDaySettings    = useSettingsStore((s) => s.setPassiveDaySettings)
  const setActiveDaySettings     = useSettingsStore((s) => s.setActiveDaySettings)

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
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
        Uses a USB camera to detect presence and automatically manage screen and standby behaviour.
        All detection runs locally — no cloud processing.
      </p>

      {/* ── Master toggle ─────────────────────────────────────────────────────── */}
      <div className="space-y-2">
        <p style={labelStyle}>Enable</p>
        <div className="flex gap-2">
          {([true, false] as const).map((v) => (
            <button
              key={String(v)}
              onClick={() => setCameraWakeEnabled(v)}
              className="px-5 py-2.5 rounded-xl font-semibold text-sm transition-colors min-h-[44px]"
              style={{
                background: enabled === v ? '#3b82f6' : 'var(--card-bg)',
                border: `1px solid ${enabled === v ? '#3b82f6' : 'var(--card-border)'}`,
                color: enabled === v ? '#fff' : 'var(--text-primary)',
              }}
            >
              {v ? 'Enabled' : 'Disabled'}
            </button>
          ))}
        </div>
      </div>

      {/* ── Passive Day ────────────────────────────────────────────────────────── */}
      <div className="space-y-3">
        <p style={labelStyle}>Passive Day</p>
        <div style={cardStyle} className="space-y-4">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Default daytime mode. While in standby the slideshow stays lit as long as the room is
            occupied; once it goes empty the screen turns off after the delay below.
            Switches to Active Day after sustained motion.
          </p>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Turn screen off after room empty for (minutes)</p>
              <input
                type="number"
                min={1}
                max={120}
                value={passiveBacklightOffMinutes}
                onChange={(e) => setPassiveDaySettings(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl text-sm outline-none min-h-[44px]"
                style={inputStyle}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ── Active Day ─────────────────────────────────────────────────────────── */}
      <div className="space-y-3">
        <p style={labelStyle}>Active Day</p>
        <div style={cardStyle} className="space-y-4">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Triggered automatically when continuous motion is detected for several seconds.
            The screen stays lit while the room is occupied. Returns to Passive Day after a period without sustained motion.
          </p>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Return to Passive after (minutes)</p>
              <input
                type="number"
                min={1}
                max={120}
                value={activeHoldMinutes}
                onChange={(e) => setActiveDaySettings(motionSustainSeconds, Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl text-sm outline-none min-h-[44px]"
                style={inputStyle}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Trigger: sustained motion for (seconds)
            </p>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={2}
                max={15}
                step={1}
                value={motionSustainSeconds}
                onChange={(e) => setActiveDaySettings(Number(e.target.value), activeHoldMinutes)}
                className="flex-1 accent-blue-500"
              />
              <span className="text-sm font-semibold tabular-nums w-12 text-right" style={{ color: 'var(--text-primary)' }}>
                {motionSustainSeconds}s
              </span>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              A quick walk-past won't trigger — only sustained presence (e.g. cooking, working nearby).
            </p>
          </div>
        </div>
      </div>

    </div>
  )
}
