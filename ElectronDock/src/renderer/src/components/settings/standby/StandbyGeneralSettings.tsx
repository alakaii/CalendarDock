import { useState } from 'react'
import { useSettingsStore } from '../../../store/settings.slice'
import { TouchButton } from '../../shared/TouchButton'
import type { StandbyExitGesture } from '../../../../../preload/types'

export default function StandbyGeneralSettings() {
  const standbyTimeoutMinutes = useSettingsStore((s) => s.standbyTimeoutMinutes)
  const exitGesture           = useSettingsStore((s) => s.standbyExitGesture)
  const setStandbyExitGesture = useSettingsStore((s) => s.setStandbyExitGesture)
  const loadSettings          = useSettingsStore((s) => s.loadFromMain)

  const [minutes,  setMinutes]  = useState(standbyTimeoutMinutes)
  const [saved,    setSaved]    = useState(false)

  // ── A: Timeout ──────────────────────────────────────────────────────────────
  const handleSaveTimeout = async () => {
    await window.api.settings.setStandbyTimeout(minutes)
    await loadSettings()
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const cardStyle = { background: 'var(--card-bg)', border: '1px solid var(--card-border)' }

  return (
    <div className="space-y-5 max-w-lg">
      {/* ── A: Inactivity Timeout ─────────────────────────────────────────── */}
      <div className="rounded-xl p-4 space-y-3" style={cardStyle}>
        <p className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>Inactivity Timeout</p>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          Activate after{' '}
          <span className="font-semibold text-base" style={{ color: 'var(--text-primary)' }}>{minutes}</span>{' '}
          minute{minutes !== 1 ? 's' : ''} of inactivity
        </p>
        <input
          type="range"
          min={1}
          max={60}
          value={minutes}
          onChange={(e) => setMinutes(Number(e.target.value))}
          className="w-full accent-blue-500 h-2"
        />
        <div className="flex justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
          <span>1 min</span><span>30 min</span><span>60 min</span>
        </div>
        {saved && <p className="text-sm font-medium text-green-500">✓ Saved!</p>}
        <TouchButton variant="primary" onClick={handleSaveTimeout} className="w-full">
          Save Timeout
        </TouchButton>
      </div>

      {/* ── G: Exit Gesture ───────────────────────────────────────────────── */}
      <div className="rounded-xl p-4 space-y-3" style={cardStyle}>
        <p className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>Exit Gesture</p>
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          How to return to the calendar from standby mode.
        </p>

        <div className="flex gap-2">
          {(['double-tap', 'single-tap'] as StandbyExitGesture[]).map((g) => (
            <button
              key={g}
              onClick={() => setStandbyExitGesture(g)}
              className={`flex-1 py-2.5 rounded-lg text-sm font-medium transition-colors border ${
                exitGesture === g
                  ? 'bg-blue-500 text-white border-blue-500'
                  : 'border-[var(--card-border)] text-[var(--text-secondary)] hover:border-blue-400'
              }`}
            >
              {g === 'double-tap' ? 'Double-tap' : 'Single tap'}
            </button>
          ))}
        </div>

        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          {exitGesture === 'double-tap'
            ? 'Double-tap prevents accidental exits during normal use.'
            : 'Single tap exits immediately — handy if you prefer quick access.'}
        </p>
      </div>
    </div>
  )
}
