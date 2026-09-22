import { useState, useEffect, useRef, useCallback } from 'react'
import Keyboard from 'react-simple-keyboard'
import 'react-simple-keyboard/build/css/index.css'
import NumericKeypad, {
  KEYPAD_HEIGHT, KEYPAD_MARGIN, KEYPAD_WIDTH,
  type KeypadMode, type KeypadPlacement,
} from './NumericKeypad'

// Input types that should NOT trigger the keyboard
const SKIP_TYPES = new Set(['hidden', 'range', 'color', 'checkbox', 'radio', 'file', 'submit', 'button', 'reset'])

// Input types that get the full keyboard. Time, date and number get a keypad
// instead (the browser drops any partial value written into them); other
// types (datetime-local, month, week) get nothing.
const TEXT_TYPES = new Set(['text', 'email', 'password', 'search', 'url', 'tel'])

type Mode = 'text' | KeypadMode

/** Which keyboard a focused element needs, or null for none. */
function modeFor(el: EventTarget | null): Mode | null {
  if (el instanceof HTMLTextAreaElement) return el.readOnly || el.disabled ? null : 'text'
  if (!(el instanceof HTMLInputElement)) return null
  if (SKIP_TYPES.has(el.type) || el.readOnly || el.disabled) return null
  if (el.type === 'time' || el.type === 'date' || el.type === 'number') return el.type
  return TEXT_TYPES.has(el.type) ? 'text' : null
}

/** Put the keypad in a corner where it does not cover the field being edited. */
function pickPlacement(el: HTMLElement): KeypadPlacement {
  const f = el.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const boxes: [KeypadPlacement, number, number][] = [
    ['bottom-right', vw - KEYPAD_MARGIN - KEYPAD_WIDTH, vh - KEYPAD_MARGIN - KEYPAD_HEIGHT],
    ['bottom-left',  KEYPAD_MARGIN,                     vh - KEYPAD_MARGIN - KEYPAD_HEIGHT],
    ['top-right',    vw - KEYPAD_MARGIN - KEYPAD_WIDTH, KEYPAD_MARGIN],
  ]
  for (const [placement, left, top] of boxes) {
    const overlaps = f.left < left + KEYPAD_WIDTH && f.right > left && f.top < top + KEYPAD_HEIGHT && f.bottom > top
    if (!overlaps) return placement
  }
  return 'bottom-right'
}

/** Force a value into a React-controlled input or textarea without losing React state sync. */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement
    ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
    : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  proto?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

interface Target {
  mode: Mode
  el: HTMLInputElement | HTMLTextAreaElement
  placement: KeypadPlacement
  /** Bumped on every focus so a keypad remounts with an empty buffer */
  session: number
}

export default function VirtualKeyboard() {
  const [target,     setTarget]     = useState<Target | null>(null)
  const [layoutName, setLayoutName] = useState<'default' | 'shift'>('default')
  const keyboardRef = useRef<any>(null)
  const activeElRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const sessionRef  = useRef(0)

  const handleFocusIn = useCallback((e: FocusEvent) => {
    const mode = modeFor(e.target)
    if (!mode) return
    const el = e.target as HTMLInputElement | HTMLTextAreaElement
    activeElRef.current = el
    if (mode === 'text') keyboardRef.current?.setInput(el.value)
    sessionRef.current += 1
    setTarget({ mode, el, placement: mode === 'text' ? 'bottom-right' : pickPlacement(el), session: sessionRef.current })
  }, [])

  const handleFocusOut = useCallback((e: FocusEvent) => {
    // If focus is moving to another typeable field, let focusin handle it
    if (modeFor(e.relatedTarget)) return
    setTarget(null)
    activeElRef.current = null
  }, [])

  useEffect(() => {
    document.addEventListener('focusin',  handleFocusIn)
    document.addEventListener('focusout', handleFocusOut)
    return () => {
      document.removeEventListener('focusin',  handleFocusIn)
      document.removeEventListener('focusout', handleFocusOut)
    }
  }, [handleFocusIn, handleFocusOut])

  const handleChange = (input: string) => {
    const el = activeElRef.current
    if (el) setNativeValue(el, input)
  }

  const handleKeyPress = (button: string) => {
    if (button === '{shift}' || button === '{lock}') {
      setLayoutName((p) => p === 'default' ? 'shift' : 'default')
      return
    }
    if (button === '{enter}') {
      const el = activeElRef.current
      if (el) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        el.dispatchEvent(new KeyboardEvent('keyup',   { key: 'Enter', bubbles: true }))
      }
    }
    // Single-shift: revert to default after typing one character
    if (layoutName === 'shift' && button.length === 1) {
      setLayoutName('default')
    }
  }

  if (!target) return null

  if (target.mode !== 'text') {
    return (
      <NumericKeypad
        key={target.session}
        mode={target.mode}
        el={target.el as HTMLInputElement}
        placement={target.placement}
      />
    )
  }

  return (
    <div
      className="fixed bottom-0 left-1/4 right-1/4 vkb-root"
      style={{ zIndex: 9999 }}
      // Prevent the keyboard from stealing focus / blurring the active input
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.preventDefault()}
    >
      <Keyboard
        keyboardRef={(r) => {
          keyboardRef.current = r
          // The instance is created after mount, so the setInput in
          // handleFocusIn missed it; seed it here or the first key would
          // replace the field's existing text
          r?.setInput(activeElRef.current?.value ?? '')
        }}
        layoutName={layoutName}
        onChange={handleChange}
        onKeyPress={handleKeyPress}
        layout={{
          default: [
            '` 1 2 3 4 5 6 7 8 9 0 - = {bksp}',
            '{tab} q w e r t y u i o p [ ] \\',
            '{lock} a s d f g h j k l ; \' {enter}',
            '{shift} z x c v b n m , . / {shift}',
            '{space}'
          ],
          shift: [
            '~ ! @ # $ % ^ & * ( ) _ + {bksp}',
            '{tab} Q W E R T Y U I O P { } |',
            '{lock} A S D F G H J K L : " {enter}',
            '{shift} Z X C V B N M < > ? {shift}',
            '{space}'
          ]
        }}
        display={{
          '{bksp}':  '⌫',
          '{enter}': '↵',
          '{shift}': '⇧',
          '{lock}':  '⇪',
          '{tab}':   '⇥',
          '{space}': ' ',
        }}
        theme="hg-theme-default vkb-theme"
      />
    </div>
  )
}
