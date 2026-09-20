import { ipcMain } from 'electron'
import { logEvent } from '../services/eventlog.service'

const LEVELS = ['error', 'warn'] as const
type Level = typeof LEVELS[number]

// Matches a leading "[word]" prefix, e.g. "[standby] entered (idle timeout)".
const PREFIX_RE = /^\s*\[([a-zA-Z][\w-]*)\]\s?(.*)$/s

/** Sources that live in the renderer and may label their own lines. */
const RENDERER_SOURCES = new Set([
  'standby', 'CameraWake', 'MotionDetector', 'backlight', 'resync', 'CalendarDock', 'icloud',
])

/** Longest message we store; anything past this is cut with a marker. */
const MAX_MESSAGE_CHARS = 2000
const TRUNCATION_MARKER = ' …[truncated]'

/** At most this many forwarded lines per window; the rest are counted, not stored. */
const RATE_WINDOW_MS = 1000
const RATE_MAX_LINES = 50

let windowStart = 0
let windowCount = 0
let windowDropped = 0

/**
 * Simple fixed-window limiter. A renderer stuck in a logging loop can't flood
 * the activity log or the disk file; the excess is summarised in one line that
 * goes out with the first accepted line of a later window.
 */
function allowLine(): boolean {
  const now = Date.now()
  if (now - windowStart >= RATE_WINDOW_MS) {
    const dropped = windowDropped
    windowStart = now
    windowCount = 0
    windowDropped = 0
    if (dropped > 0) logEvent('renderer', `rate limit: dropped ${dropped} forwarded log line(s)`)
  }
  if (windowCount >= RATE_MAX_LINES) {
    windowDropped++
    return false
  }
  windowCount++
  return true
}

function coerceArgs(args: unknown): string {
  if (!Array.isArray(args)) return ''
  let msg = args.map((a) => String(a)).join(' ').trim()
  if (msg.length > MAX_MESSAGE_CHARS) {
    msg = msg.slice(0, MAX_MESSAGE_CHARS - TRUNCATION_MARKER.length) + TRUNCATION_MARKER
  }
  return msg
}

export function registerLogHandlers(): void {
  ipcMain.handle('log:renderer', (_e, payload: { level: Level; args: unknown[] }) => {
    const level: Level = LEVELS.includes(payload?.level as Level) ? payload.level : 'warn'
    const msg = coerceArgs(payload?.args)
    if (!msg) return
    if (!allowLine()) return

    // A leading [prefix] becomes the entry's source only when it names one of
    // the renderer's own subsystems, so "[standby] entered" still files under
    // Standby in the Activity view. Any other prefix stays inside the message
    // text under the generic 'renderer' source: the renderer doesn't get to
    // attribute lines to main-process subsystems like auth or updates.
    const m = PREFIX_RE.exec(msg)
    if (m && RENDERER_SOURCES.has(m[1])) logEvent(m[1], m[2])
    else                                 logEvent('renderer', msg)

    // Still write through to journald. console.* is monkey-patched by the
    // eventlog service, but it skips the 'renderer' source so this line is
    // NOT double-captured.
    if (level === 'error') console.error('[renderer]', msg)
    else                   console.warn ('[renderer]', msg)
  })
}
