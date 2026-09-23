import { useState } from 'react'
import { useSettingsStore } from '../../store/settings.slice'
import { TouchButton } from '../shared/TouchButton'

export default function WeatherSettings() {
  const weather      = useSettingsStore((s) => s.weather)
  const loadSettings = useSettingsStore((s) => s.loadFromMain)

  const [location, setLocation] = useState(weather.location)
  const [units, setUnits]       = useState<'imperial' | 'metric'>(weather.units)
  const [saving, setSaving]     = useState(false)
  const [saved, setSaved]       = useState(false)

  const handleSave = async () => {
    setSaving(true)
    setSaved(false)
    try {
      if (location !== weather.location) await window.api.settings.setWeatherLocation(location)
      if (units !== weather.units)       await window.api.settings.setWeatherUnits(units)
      await loadSettings()
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    } finally {
      setSaving(false)
    }
  }

  const inputStyle = {
    background: 'var(--input-bg)',
    border: '1px solid var(--input-border)',
    color: 'var(--text-primary)',
  }

  return (
    <div className="space-y-6 max-w-lg">
      {/* Location */}
      <div>
        <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
          Location
        </label>
        <input
          type="text"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="e.g. New York,US or 10001"
          className="w-full rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
          style={inputStyle}
        />
      </div>

      {/* Units */}
      <div>
        <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
          Units
        </label>
        <div className="flex gap-2">
          {(['imperial', 'metric'] as const).map((u) => (
            <button
              key={u}
              onClick={() => setUnits(u)}
              className="flex-1 py-2.5 rounded-xl text-sm font-medium transition-colors min-h-[44px] border"
              style={
                units === u
                  ? { background: '#3b82f6', borderColor: '#3b82f6', color: '#fff' }
                  : { background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text-secondary)' }
              }
            >
              {u === 'imperial' ? '°F — Imperial' : '°C — Metric'}
            </button>
          ))}
        </div>
      </div>

      {saved && <p className="text-sm font-medium text-green-500">✓ Weather settings saved!</p>}

      <TouchButton variant="primary" onClick={handleSave} disabled={saving} className="w-full">
        {saving ? 'Saving…' : 'Save Weather Settings'}
      </TouchButton>

      <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.5rem' }}>
        <WeatherApiKeySection />
      </div>
    </div>
  )
}

// ── API key ───────────────────────────────────────────────────────────────────

const labelStyle = {
  color: 'var(--text-secondary)',
  fontSize: '0.8rem',
  fontWeight: 600 as const,
  textTransform: 'uppercase' as const,
  letterSpacing: '0.05em',
}

const keyInputStyle = {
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

/** OpenWeatherMap API key, shown below the location and units. */
function WeatherApiKeySection() {
  // The key stays in the main process — only "is one saved" crosses.
  const keySaved     = useSettingsStore((s) => s.configured.weatherApiKey)
  const loadSettings = useSettingsStore((s) => s.loadFromMain)

  const [changingKey, setChangingKey] = useState(!keySaved)
  const [apiKey, setApiKey]           = useState('')
  const [saved, setSaved]             = useState(false)

  const handleSave = async () => {
    if (!apiKey.trim()) return
    await window.api.settings.setWeatherApiKey(apiKey.trim())
    setApiKey('')
    setChangingKey(false)
    await loadSettings()
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  const handleRemove = async () => {
    await window.api.settings.setWeatherApiKey('', true)
    setApiKey('')
    setChangingKey(true)
    await loadSettings()
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p style={labelStyle}>OpenWeatherMap API key</p>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          Used for current conditions and the forecast.
        </p>
      </div>

      {keySaved && !changingKey ? (
        <div className="flex items-center justify-between rounded-xl px-4 py-3 min-h-[44px]" style={cardStyle}>
          <span className="text-sm text-green-500 font-medium">✓ API key configured</span>
          <div className="flex items-center gap-3">
            <button onClick={() => setChangingKey(true)} className="text-xs font-medium" style={{ color: '#3b82f6' }}>
              Change
            </button>
            <button onClick={handleRemove} className="text-xs font-medium" style={{ color: '#ef4444' }}>
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSave()}
            placeholder={keySaved ? 'Saved. Enter a new value to replace it' : 'Paste your API key from openweathermap.org'}
            className="w-full rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
            style={keyInputStyle}
          />
          <div className="flex items-center gap-3">
            <TouchButton variant="primary" onClick={handleSave} disabled={!apiKey.trim()} className="flex-1">
              {saved ? '✓ Saved' : 'Save API Key'}
            </TouchButton>
            {keySaved && (
              <button onClick={() => { setChangingKey(false); setApiKey('') }} className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                Cancel
              </button>
            )}
          </div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Free key at <span className="text-blue-500">openweathermap.org</span> — may take ~10 min to activate after signup.
          </p>
        </div>
      )}
    </div>
  )
}
