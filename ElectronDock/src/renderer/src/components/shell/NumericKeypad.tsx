import { useState } from 'react'

// Compact on-screen keypads for time, date and number inputs.
//
// The full keyboard writes its whole buffer into the field on every key. That
// cannot work for these types: the browser sanitizes an assigned value, so a
// time input only accepts a complete "HH:MM" and a date input only
// "YYYY-MM-DD"; anything partial silently becomes "". Some of these fields
// also persist on every change (the deep sleep schedule), so a partial value
// would do real damage. These keypads keep their own buffer and write the
// field exactly once, on Set.

export type KeypadMode = 'time' | 'date' | 'number'
export type KeypadPlacement = 'bottom-right' | 'bottom-left' | 'top-right'

// Used by the placement logic to avoid covering the focused field
export const KEYPAD_WIDTH  = 480
export const KEYPAD_HEIGHT = 500  // tallest variant (date, with the Today row)
export const KEYPAD_MARGIN = 16

// ------------------------------------------------------------
// Time: pure helpers
// ------------------------------------------------------------

export type Meridiem = 'AM' | 'PM'

export interface TimeParse {
  /** The buffer forms a complete time right now */
  valid: boolean
  /** Not a time yet, but more digits can still make one (e.g. "73" -> 7:3x) */
  incomplete: boolean
  /** Hour as typed, 0 to 23 (NaN when unknown) */
  hour: number
  minutes: number
  /** Minute tens digit already typed when incomplete, else null */
  minuteTens: number | null
}

const NO_TIME: TimeParse = { valid: false, incomplete: false, hour: NaN, minutes: NaN, minuteTens: null }

/**
 * Interpret up to 4 typed digits as H, HH, HMM or HHMM.
 * 1 or 2 digits are the hour with minutes 00, 3 digits are H:MM, 4 are HH:MM.
 */
export function parseTimeBuffer(buf: string): TimeParse {
  if (!/^\d{0,4}$/.test(buf)) return NO_TIME
  const d = buf.split('').map(Number)
  switch (d.length) {
    case 0:
      return { ...NO_TIME, incomplete: true }
    case 1:
      return { valid: true, incomplete: false, hour: d[0], minutes: 0, minuteTens: null }
    case 2: {
      const hh = d[0] * 10 + d[1]
      if (hh <= 23) return { valid: true, incomplete: false, hour: hh, minutes: 0, minuteTens: null }
      // "73" is heading for 7:3x
      if (d[1] <= 5) return { valid: false, incomplete: true, hour: d[0], minutes: NaN, minuteTens: d[1] }
      return NO_TIME
    }
    case 3: {
      const mm = d[1] * 10 + d[2]
      if (mm <= 59) return { valid: true, incomplete: false, hour: d[0], minutes: mm, minuteTens: null }
      // "193" is heading for 19:3x
      const hh = d[0] * 10 + d[1]
      if (hh <= 23 && d[2] <= 5) return { valid: false, incomplete: true, hour: hh, minutes: NaN, minuteTens: d[2] }
      return NO_TIME
    }
    default: {
      const hh = d[0] * 10 + d[1]
      const mm = d[2] * 10 + d[3]
      if (hh <= 23 && mm <= 59) return { valid: true, incomplete: false, hour: hh, minutes: mm, minuteTens: null }
      return NO_TIME
    }
  }
}

/** A key is accepted only if the buffer stays a time or a possible start of one. */
export function canAppendTimeDigit(buf: string, digit: string): boolean {
  const p = parseTimeBuffer(buf + digit)
  return p.valid || p.incomplete
}

/** An hour of 0 or 13 to 23 is 24-hour and implies its own meridiem. */
export function forcedMeridiem(hour: number): Meridiem | null {
  if (Number.isNaN(hour)) return null
  if (hour === 0) return 'AM'
  if (hour >= 13) return 'PM'
  return null
}

/** Hours 1 to 12 follow the AM/PM toggle; 0 and 13 to 23 are already 24-hour. */
export function toHours24(hour: number, meridiem: Meridiem): number {
  if (hour === 0 || hour >= 13) return hour
  if (hour === 12) return meridiem === 'AM' ? 0 : 12
  return meridiem === 'PM' ? hour + 12 : hour
}

export interface TimeResult {
  valid: boolean
  hours24: number
  minutes: number
  /** The meridiem actually in effect (a 24-hour hour overrides the toggle) */
  meridiem: Meridiem
  /** "HH:MM" when valid, else null */
  value: string | null
}

export function timeBufferToValue(buf: string, meridiem: Meridiem): TimeResult {
  const p = parseTimeBuffer(buf)
  const effective = forcedMeridiem(p.hour) ?? meridiem
  if (!p.valid) return { valid: false, hours24: NaN, minutes: NaN, meridiem: effective, value: null }
  const hours24 = toHours24(p.hour, effective)
  return { valid: true, hours24, minutes: p.minutes, meridiem: effective, value: `${pad2(hours24)}:${pad2(p.minutes)}` }
}

/** Parse a field value "HH:MM" (seconds tolerated), or null. */
export function parseTimeValue(value: string): { hours24: number; minutes: number } | null {
  const m = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value)
  if (!m) return null
  const hours24 = Number(m[1])
  const minutes = Number(m[2])
  if (hours24 > 23 || minutes > 59) return null
  return { hours24, minutes }
}

/** Start from the field's own meridiem so editing an evening time stays PM. */
export function initialMeridiem(fieldValue: string, now: Date = new Date()): Meridiem {
  const t = parseTimeValue(fieldValue)
  const h = t ? t.hours24 : now.getHours()
  return h >= 12 ? 'PM' : 'AM'
}

export function formatTime12(hours24: number, minutes: number): string {
  const h12 = hours24 % 12 || 12
  return `${h12}:${pad2(minutes)} ${hours24 >= 12 ? 'PM' : 'AM'}`
}

/**
 * The current field value with the selected meridiem applied, for Set with no
 * digits typed. Initialized from the field, so it is unchanged unless the user
 * taps the other meridiem on purpose.
 */
export function existingTimeWithMeridiem(fieldValue: string, meridiem: Meridiem): string | null {
  const t = parseTimeValue(fieldValue)
  if (!t) return null
  const h24 = toHours24(t.hours24 % 12 || 12, meridiem)
  return `${pad2(h24)}:${pad2(t.minutes)}`
}

/** Big preview text for the time keypad. */
export function timePreview(buf: string, meridiem: Meridiem, fieldValue: string): string {
  if (buf === '') {
    const existing = existingTimeWithMeridiem(fieldValue, meridiem)
    const t = existing ? parseTimeValue(existing) : null
    return t ? formatTime12(t.hours24, t.minutes) : `--:-- ${meridiem}`
  }
  const r = timeBufferToValue(buf, meridiem)
  if (r.valid) return formatTime12(r.hours24, r.minutes)
  const p = parseTimeBuffer(buf)
  if (p.incomplete && p.minuteTens !== null) {
    return `${p.hour % 12 || 12}:${p.minuteTens}_ ${r.meridiem}`
  }
  return `--:-- ${r.meridiem}`
}

// ------------------------------------------------------------
// Date: pure helpers
// ------------------------------------------------------------

export type DatePart = 'year' | 'month' | 'day'
export interface DateMask { order: DatePart[]; sep: string }

const PART_LEN: Record<DatePart, number> = { year: 4, month: 2, day: 2 }
const PART_LABEL: Record<DatePart, string> = { year: 'YYYY', month: 'MM', day: 'DD' }
export const DATE_DIGITS = 8

/** Build the entry mask from Intl.DateTimeFormat#formatToParts output. */
export function dateMaskFromParts(parts: { type: string; value: string }[]): DateMask {
  const order = parts
    .map((p) => p.type)
    .filter((t): t is DatePart => t === 'year' || t === 'month' || t === 'day')
  const unique = new Set(order)
  if (order.length !== 3 || unique.size !== 3) return { order: ['month', 'day', 'year'], sep: '/' }
  const firstLiteral = parts.find((p) => p.type === 'literal')
  return { order, sep: firstLiteral?.value || '/' }
}

export function localeDateMask(locale?: string): DateMask {
  try {
    return dateMaskFromParts(new Intl.DateTimeFormat(locale).formatToParts(new Date(2001, 10, 22)))
  } catch {
    return { order: ['month', 'day', 'year'], sep: '/' }
  }
}

export function dateMaskLabel(mask: DateMask): string {
  return mask.order.map((p) => PART_LABEL[p]).join(mask.sep)
}

/** Split a digit buffer into the mask's segments (possibly partial). */
function dateSegments(buf: string, mask: DateMask): Record<DatePart, string> {
  const out = { year: '', month: '', day: '' }
  let i = 0
  for (const part of mask.order) {
    out[part] = buf.slice(i, i + PART_LEN[part])
    i += PART_LEN[part]
  }
  return out
}

/** Mask with typed digits and underscores, e.g. "09/2_/____". */
export function formatDateBuffer(buf: string, mask: DateMask): string {
  let i = 0
  return mask.order.map((part) => {
    const len = PART_LEN[part]
    const seg = buf.slice(i, i + len).padEnd(len, '_')
    i += len
    return seg
  }).join(mask.sep)
}

/** Refuse digits that make a month or day segment impossible. */
export function canAppendDateDigit(buf: string, digit: string, mask: DateMask): boolean {
  const next = buf + digit
  if (!/^\d+$/.test(next) || next.length > DATE_DIGITS) return false
  const s = dateSegments(next, mask)
  const segOk = (seg: string, max: number) => {
    if (seg.length === 0) return true
    if (seg.length === 1) return Number(seg) <= Math.floor(max / 10)
    const n = Number(seg)
    return n >= 1 && n <= max
  }
  return segOk(s.month, 12) && segOk(s.day, 31)
}

/** Complete buffer to "YYYY-MM-DD" if it is a real calendar date. */
export function dateBufferToIso(buf: string, mask: DateMask): { valid: boolean; iso: string | null } {
  if (!/^\d{8}$/.test(buf)) return { valid: false, iso: null }
  const s = dateSegments(buf, mask)
  const y = Number(s.year)
  const m = Number(s.month)
  const d = Number(s.day)
  if (y < 1 || m < 1 || m > 12 || d < 1) return { valid: false, iso: null }
  // Round-trip through Date: 02/30 rolls over to March and fails the check
  const dt = new Date(Date.UTC(2000, 0, 1))
  dt.setUTCFullYear(y, m - 1, d)
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { valid: false, iso: null }
  }
  return { valid: true, iso: `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}` }
}

/** "YYYY-MM-DD" to a digit buffer in mask order, or "" if not a date. */
export function isoToDateBuffer(iso: string, mask: DateMask): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return ''
  const parts: Record<DatePart, string> = { year: m[1], month: m[2], day: m[3] }
  return mask.order.map((p) => parts[p]).join('')
}

/** ISO dates compare correctly as strings; empty min/max means unbounded. */
export function isoInRange(iso: string, min: string, max: string): boolean {
  if (min && iso < min) return false
  if (max && iso > max) return false
  return true
}

export function localIso(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

// ------------------------------------------------------------
// Number: pure helpers
// ------------------------------------------------------------

/** Parse a min/max attribute; "" or garbage means absent. */
export function parseBound(attr: string): number | undefined {
  if (attr.trim() === '') return undefined
  const n = Number(attr)
  return Number.isFinite(n) ? n : undefined
}

export function clampNumber(n: number, min?: number, max?: number): number {
  if (min !== undefined && n < min) return min
  if (max !== undefined && n > max) return max
  return n
}

export function numberKeysAllowed(minAttr: string, stepAttr: string): { minus: boolean; decimal: boolean } {
  const min = parseBound(minAttr)
  const step = stepAttr.trim()
  const stepNum = Number(step)
  return {
    minus: min === undefined || min < 0,
    decimal: step === '' || step.toLowerCase() === 'any' || !Number.isInteger(stepNum),
  }
}

/** Apply one key to a number buffer; returns null when the key is refused. */
export function appendNumberKey(buf: string, key: string): string | null {
  if (key === '-') return buf.startsWith('-') ? buf.slice(1) : '-' + buf
  if (key === '.') {
    if (buf.includes('.')) return null
    return buf === '' || buf === '-' ? buf + '0.' : buf + '.'
  }
  if (!/^\d$/.test(key)) return null
  if (buf.replace(/[-.]/g, '').length >= 12) return null
  return buf + key
}

export function parseNumberBuffer(buf: string): number | null {
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(buf)) return null
  const n = Number(buf)
  return Number.isFinite(n) ? n : null
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

// ------------------------------------------------------------
// Field write (Set only)
// ------------------------------------------------------------

/** Write a final value into a React-controlled input, notify, then close. */
function commitAndClose(el: HTMLInputElement, value: string | null) {
  if (value !== null && value !== el.value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input',  { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  // Blurring hides the keypad (VirtualKeyboard listens for focusout)
  el.blur()
}

// ------------------------------------------------------------
// UI
// ------------------------------------------------------------

// Never let a tap on the keypad move focus away from the field
const keepFocus = (e: React.SyntheticEvent) => e.preventDefault()

interface PadKeyProps {
  label: React.ReactNode
  onPress: () => void
  disabled?: boolean
  variant?: 'fn' | 'primary' | 'toggle' | 'toggle-on'
}

function PadKey({ label, onPress, disabled, variant }: PadKeyProps) {
  // aria-disabled instead of disabled: a disabled button swallows the pointer
  // events that keep the field focused, so a tap on it could close the keypad
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      className={`vkp-key${variant ? ` vkp-key--${variant}` : ''}${disabled ? ' vkp-key--disabled' : ''}`}
      onMouseDown={keepFocus}
      onPointerDown={keepFocus}
      onClick={() => { if (!disabled) onPress() }}
    >
      {label}
    </button>
  )
}

type SideKey = PadKeyProps | null

interface PadShellProps {
  preview: string
  previewDim: boolean
  hint: string
  shake: number
  onDigit: (d: string) => void
  onBackspace: () => void
  onClear: () => void
  /** Right-hand column, top to bottom, exactly 4 entries (null leaves a gap) */
  side: [SideKey, SideKey, SideKey, SideKey]
  /** Optional row of wide buttons above the digits */
  quick?: PadKeyProps[]
}

function PadShell({ preview, previewDim, hint, shake, onDigit, onBackspace, onClear, side, quick }: PadShellProps) {
  const rows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']]
  const sideCell = (k: SideKey, i: number) =>
    k ? <PadKey key={`s${i}`} {...k} /> : <div key={`s${i}`} aria-hidden />
  return (
    <>
      <div
        key={shake}
        className={`vkp-preview${previewDim ? ' vkp-preview--dim' : ''}${shake ? ' vkp-shake' : ''}`}
      >
        {preview}
      </div>
      <div className="vkp-hint">{hint || ' '}</div>
      {quick && (
        <div className="vkp-quick">
          {quick.map((q, i) => <PadKey key={i} {...q} />)}
        </div>
      )}
      <div className="vkp-grid">
        {rows.flatMap((row, r) => [
          ...row.map((d) => <PadKey key={d} label={d} onPress={() => onDigit(d)} />),
          sideCell(side[r], r),
        ])}
        <PadKey label="Clear" variant="fn" onPress={onClear} />
        <PadKey label="0" onPress={() => onDigit('0')} />
        <PadKey label="⌫" variant="fn" onPress={onBackspace} />
        {sideCell(side[3], 3)}
      </div>
    </>
  )
}

function TimeKeypad({ el }: { el: HTMLInputElement }) {
  const [buf, setBuf] = useState('')
  const [meridiem, setMeridiem] = useState<Meridiem>(() => initialMeridiem(el.value))
  const [shake, setShake] = useState(0)

  const result = timeBufferToValue(buf, meridiem)
  const forced = forcedMeridiem(parseTimeBuffer(buf).hour)
  const shown = forced ?? meridiem
  const existing = existingTimeWithMeridiem(el.value, meridiem)
  const canSet = buf === '' ? existing !== null : result.valid

  const digit = (d: string) => {
    if (!canAppendTimeDigit(buf, d)) { setShake((n) => n + 1); return }
    const next = buf + d
    const f = forcedMeridiem(parseTimeBuffer(next).hour)
    // Typing 1930 selects PM so the toggle agrees with what will be saved
    if (f) setMeridiem(f)
    setBuf(next)
  }

  const pickMeridiem = (m: Meridiem) => {
    if (forced && forced !== m) { setShake((n) => n + 1); return }
    setMeridiem(m)
  }

  return (
    <PadShell
      preview={timePreview(buf, meridiem, el.value)}
      previewDim={buf === '' ? existing === null : !result.valid}
      hint={buf === '' ? (existing ? 'Current time. Type to change.' : 'Type the time') : ''}
      shake={shake}
      onDigit={digit}
      onBackspace={() => setBuf((b) => b.slice(0, -1))}
      onClear={() => setBuf('')}
      side={[
        { label: 'AM', variant: shown === 'AM' ? 'toggle-on' : 'toggle', onPress: () => pickMeridiem('AM') },
        { label: 'PM', variant: shown === 'PM' ? 'toggle-on' : 'toggle', onPress: () => pickMeridiem('PM') },
        { label: 'Cancel', variant: 'fn', onPress: () => commitAndClose(el, null) },
        {
          label: 'Set', variant: 'primary', disabled: !canSet,
          onPress: () => commitAndClose(el, buf === '' ? existing : result.value),
        },
      ]}
    />
  )
}

function DateKeypad({ el }: { el: HTMLInputElement }) {
  const [mask] = useState(() => localeDateMask())
  const [buf, setBuf] = useState('')
  const [shake, setShake] = useState(0)

  const { valid, iso } = dateBufferToIso(buf, mask)
  const inRange = valid && iso !== null && isoInRange(iso, el.min, el.max)
  const existingBuf = isoToDateBuffer(el.value, mask)
  const canSet = buf === '' ? existingBuf !== '' : inRange

  let hint = ''
  if (buf === '') {
    hint = existingBuf ? 'Current date. Type to change.' : 'Type the date'
  } else if (valid && iso) {
    const [y, m, d] = iso.split('-').map(Number)
    const day = new Date(y, m - 1, d)
    day.setFullYear(y)
    hint = inRange
      ? day.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
      : 'Outside the allowed range'
  } else if (buf.length === DATE_DIGITS) {
    hint = 'Not a real date'
  }

  const digit = (d: string) => {
    if (!canAppendDateDigit(buf, d, mask)) { setShake((n) => n + 1); return }
    setBuf(buf + d)
  }

  const fillDays = (offset: number) => {
    const t = new Date()
    t.setDate(t.getDate() + offset)
    setBuf(isoToDateBuffer(localIso(t), mask))
  }

  return (
    <PadShell
      preview={buf === '' ? (existingBuf ? formatDateBuffer(existingBuf, mask) : dateMaskLabel(mask)) : formatDateBuffer(buf, mask)}
      previewDim={buf === '' ? existingBuf === '' : !inRange}
      hint={hint}
      shake={shake}
      onDigit={digit}
      onBackspace={() => setBuf((b) => b.slice(0, -1))}
      onClear={() => setBuf('')}
      quick={[
        { label: 'Today',    variant: 'fn', onPress: () => fillDays(0) },
        { label: 'Tomorrow', variant: 'fn', onPress: () => fillDays(1) },
      ]}
      side={[
        null,
        null,
        { label: 'Cancel', variant: 'fn', onPress: () => commitAndClose(el, null) },
        {
          label: 'Set', variant: 'primary', disabled: !canSet,
          onPress: () => commitAndClose(el, buf === '' ? null : iso),
        },
      ]}
    />
  )
}

function NumberKeypad({ el }: { el: HTMLInputElement }) {
  const [buf, setBuf] = useState('')
  const [shake, setShake] = useState(0)

  const min = parseBound(el.min)
  const max = parseBound(el.max)
  const allowed = numberKeysAllowed(el.min, el.step)
  const parsed = parseNumberBuffer(buf)
  const canSet = buf === '' || parsed !== null

  let hint = ''
  if (min !== undefined && max !== undefined) hint = `${min} to ${max}`
  else if (min !== undefined) hint = `At least ${min}`
  else if (max !== undefined) hint = `At most ${max}`

  const press = (key: string) => {
    const next = appendNumberKey(buf, key)
    if (next === null) { setShake((n) => n + 1); return }
    setBuf(next)
  }

  const set = () => {
    // Empty buffer keeps the current value; otherwise clamp into min/max
    if (buf === '' || parsed === null) { commitAndClose(el, null); return }
    commitAndClose(el, String(clampNumber(parsed, min, max)))
  }

  return (
    <PadShell
      preview={buf === '' ? (el.value || '0') : buf}
      previewDim={buf === '' ? el.value === '' : parsed === null}
      hint={hint}
      shake={shake}
      onDigit={press}
      onBackspace={() => setBuf((b) => b.slice(0, -1))}
      onClear={() => setBuf('')}
      side={[
        allowed.minus   ? { label: '−', variant: 'fn', onPress: () => press('-') } : null,
        allowed.decimal ? { label: '.', variant: 'fn', onPress: () => press('.') } : null,
        { label: 'Cancel', variant: 'fn', onPress: () => commitAndClose(el, null) },
        { label: 'Set', variant: 'primary', disabled: !canSet, onPress: set },
      ]}
    />
  )
}

interface NumericKeypadProps {
  mode: KeypadMode
  el: HTMLInputElement
  placement: KeypadPlacement
}

/** Remount (via key) for every newly focused field so the buffer starts empty. */
export default function NumericKeypad({ mode, el, placement }: NumericKeypadProps) {
  const pos: React.CSSProperties =
    placement === 'bottom-left' ? { left: KEYPAD_MARGIN, bottom: KEYPAD_MARGIN }
    : placement === 'top-right' ? { right: KEYPAD_MARGIN, top: KEYPAD_MARGIN }
    : { right: KEYPAD_MARGIN, bottom: KEYPAD_MARGIN }

  return (
    <div
      className="fixed vkp-root"
      style={{ zIndex: 9999, width: KEYPAD_WIDTH, ...pos }}
      // Prevent the keypad from stealing focus / blurring the active input
      onMouseDown={keepFocus}
      onPointerDown={keepFocus}
    >
      {mode === 'time'   && <TimeKeypad el={el} />}
      {mode === 'date'   && <DateKeypad el={el} />}
      {mode === 'number' && <NumberKeypad el={el} />}
    </div>
  )
}
