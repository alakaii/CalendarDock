import { useSettingsStore } from '../../../store/settings.slice'
import type { SlideshowSortOrder, SlideshowTransition } from '../../../../../preload/types'

export default function SlideshowSettings() {
  const slideshow            = useSettingsStore((s) => s.slideshow)
  const setSlideshowSettings = useSettingsStore((s) => s.setSlideshowSettings)
  const slideshowArea        = useSettingsStore((s) => s.slideshowArea)
  const setSlideshowArea     = useSettingsStore((s) => s.setSlideshowArea)

  const sortOrders: { value: SlideshowSortOrder; label: string; description: string }[] = [
    { value: 'filename', label: 'By filename',     description: 'A → Z alphabetically' },
    { value: 'date',     label: 'By date (newest)', description: 'Newest photos first' },
    { value: 'random',   label: 'Random',           description: 'Shuffle each session' },
  ]

  const transitions: { value: SlideshowTransition; label: string; description: string }[] = [
    { value: 'fade', label: 'Crossfade',   description: 'Smooth opacity blend' },
    { value: 'zoom', label: 'Zoom + fade', description: 'Ken Burns slow zoom' },
  ]

  const cropModes: { value: 'fit' | 'focus'; label: string; description: string }[] = [
    { value: 'fit',   label: 'Scale to fit', description: 'Whole photo, blurred backdrop' },
    { value: 'focus', label: 'Focus',        description: 'Fill the screen, anchor on subject' },
  ]

  const slideshowAreas: { value: 'fullscreen' | 'calendar'; label: string; description: string }[] = [
    { value: 'fullscreen', label: 'Fullscreen',       description: 'Photos fill the whole screen' },
    { value: 'calendar',   label: 'Calendar window',  description: 'Photos inside the art frame' },
  ]

  const labelStyle = { color: 'var(--text-primary)' }
  const subStyle   = { color: 'var(--text-secondary)' }
  const cardStyle  = { background: 'var(--card-bg)', border: '1px solid var(--card-border)' }

  return (
    <div className="space-y-8 max-w-lg">
      {/* ── Slideshow settings (always shown) ── */}
      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>
            Slide duration — {slideshow.durationSec}s
          </label>
          <p className="text-xs mt-0.5" style={subStyle}>How long each photo is shown</p>
        </div>
        <input
          type="range" min={3} max={30} step={1}
          value={slideshow.durationSec}
          onChange={(e) => setSlideshowSettings({ ...slideshow, durationSec: Number(e.target.value) })}
          className="w-full h-2 rounded-full appearance-none cursor-pointer"
          style={{ accentColor: '#3b82f6' }}
        />
        <div className="flex justify-between text-xs" style={subStyle}>
          <span>3s</span><span>30s</span>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Photo order</label>
          <p className="text-xs mt-0.5" style={subStyle}>How photos are sequenced in the slideshow</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {sortOrders.map((o) => (
            <button
              key={o.value}
              onClick={() => setSlideshowSettings({ ...slideshow, sortOrder: o.value })}
              className="flex flex-col items-start gap-1 px-3 py-2.5 rounded-xl text-left border transition-colors"
              style={{
                background:  slideshow.sortOrder === o.value ? 'rgba(59,130,246,0.12)' : 'var(--bg-base)',
                borderColor: slideshow.sortOrder === o.value ? '#3b82f6' : 'var(--border)',
                color:       slideshow.sortOrder === o.value ? '#3b82f6' : 'var(--text-primary)',
              }}
            >
              <span className="text-xs font-semibold">{o.label}</span>
              <span className="text-[10px]" style={subStyle}>{o.description}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Transition effect</label>
          <p className="text-xs mt-0.5" style={subStyle}>Visual effect between slides</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {transitions.map((t) => (
            <button
              key={t.value}
              onClick={() => setSlideshowSettings({ ...slideshow, transition: t.value })}
              className="flex flex-col items-start gap-1 px-3 py-2.5 rounded-xl text-left border transition-colors"
              style={{
                background:  slideshow.transition === t.value ? 'rgba(59,130,246,0.12)' : 'var(--bg-base)',
                borderColor: slideshow.transition === t.value ? '#3b82f6' : 'var(--border)',
                color:       slideshow.transition === t.value ? '#3b82f6' : 'var(--text-primary)',
              }}
            >
              <span className="text-xs font-semibold">{t.label}</span>
              <span className="text-[10px]" style={subStyle}>{t.description}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>
            Transition speed — {(slideshow.transitionDurationMs / 1000).toFixed(1)}s
          </label>
          <p className="text-xs mt-0.5" style={subStyle}>How long the fade between photos takes</p>
        </div>
        <input
          type="range" min={300} max={3000} step={100}
          value={slideshow.transitionDurationMs}
          onChange={(e) => setSlideshowSettings({ ...slideshow, transitionDurationMs: Number(e.target.value) })}
          className="w-full h-2 rounded-full appearance-none cursor-pointer"
          style={{ accentColor: '#3b82f6' }}
        />
        <div className="flex justify-between text-xs" style={subStyle}>
          <span>0.3s (instant)</span><span>3s (slow)</span>
        </div>
      </section>

      {/* ── Photo Crop ─────────────────────────────────────────────────── */}
      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Photo crop</label>
          <p className="text-xs mt-0.5" style={subStyle}>
            How off-aspect photos (vertical, panoramic, square) are framed.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {cropModes.map((m) => (
            <button
              key={m.value}
              onClick={() => setSlideshowSettings({ ...slideshow, cropMode: m.value })}
              className="flex flex-col items-start gap-1 px-3 py-2.5 rounded-xl text-left border transition-colors"
              style={{
                background:  slideshow.cropMode === m.value ? 'rgba(59,130,246,0.12)' : 'var(--bg-base)',
                borderColor: slideshow.cropMode === m.value ? '#3b82f6' : 'var(--border)',
                color:       slideshow.cropMode === m.value ? '#3b82f6' : 'var(--text-primary)',
              }}
            >
              <span className="text-xs font-semibold">{m.label}</span>
              <span className="text-[10px]" style={subStyle}>{m.description}</span>
            </button>
          ))}
        </div>

        {/* Focus-mode safe zone slider + preview */}
        {slideshow.cropMode === 'focus' && (
          <div className="space-y-3 pt-2">
            <div>
              <label className="text-xs font-medium" style={labelStyle}>
                Keep focus within — {slideshow.focusSafeZonePercent}% of frame
              </label>
              <p className="text-[11px] mt-0.5" style={subStyle}>
                Larger = looser. Subject can drift further from center before the photo pans.
              </p>
            </div>
            <input
              type="range" min={30} max={100} step={5}
              value={slideshow.focusSafeZonePercent}
              onChange={(e) => setSlideshowSettings({ ...slideshow, focusSafeZonePercent: Number(e.target.value) })}
              className="w-full h-2 rounded-full appearance-none cursor-pointer"
              style={{ accentColor: '#3b82f6' }}
            />

            {/* Live preview: 16:9 frame with the safe zone overlaid */}
            <div
              className="relative rounded-lg overflow-hidden"
              style={{
                width: '100%',
                aspectRatio: '16 / 9',
                background:
                  'repeating-linear-gradient(45deg, var(--bg-base) 0 8px, var(--card-bg) 8px 16px)',
                border: '1px solid var(--border)',
              }}
            >
              <div
                className="absolute"
                style={{
                  top:    `${(100 - slideshow.focusSafeZonePercent) / 2}%`,
                  left:   `${(100 - slideshow.focusSafeZonePercent) / 2}%`,
                  width:  `${slideshow.focusSafeZonePercent}%`,
                  height: `${slideshow.focusSafeZonePercent}%`,
                  border: '2px dashed #3b82f6',
                  background: 'rgba(59,130,246,0.15)',
                  boxShadow: '0 0 0 9999px rgba(0,0,0,0.35) inset',
                  pointerEvents: 'none',
                }}
              />
              <span
                className="absolute top-1.5 left-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded"
                style={{ background: 'rgba(0,0,0,0.5)', color: '#fff' }}
              >
                Safe zone preview
              </span>
            </div>

            <p className="text-[11px]" style={subStyle}>
              Heads-up: focus mode currently centers the photo. Face-detection-driven anchoring lands
              in the next update — the slider value will start panning the photo to keep the detected
              subject inside this rectangle.
            </p>
          </div>
        )}
      </section>

      {/* ── Slideshow area ─────────────────────────────────────────────── */}
      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Slideshow area</label>
          <p className="text-xs mt-0.5" style={subStyle}>
            In <strong>Calendar window</strong> mode the fullscreen background art stays visible as a
            frame and the slideshow plays only inside the calendar area. Needs fullscreen art set —
            otherwise it plays fullscreen.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {slideshowAreas.map((a) => (
            <button
              key={a.value}
              onClick={() => setSlideshowArea(a.value)}
              className="flex flex-col items-start gap-1 px-3 py-2.5 rounded-xl text-left border transition-colors"
              style={{
                background:  slideshowArea === a.value ? 'rgba(59,130,246,0.12)' : 'var(--bg-base)',
                borderColor: slideshowArea === a.value ? '#3b82f6' : 'var(--border)',
                color:       slideshowArea === a.value ? '#3b82f6' : 'var(--text-primary)',
              }}
            >
              <span className="text-xs font-semibold">{a.label}</span>
              <span className="text-[10px]" style={subStyle}>{a.description}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
