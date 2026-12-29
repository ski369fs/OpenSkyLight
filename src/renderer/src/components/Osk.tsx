import { memo, useEffect, useLayoutEffect, useState } from 'react'
import Keyboard from 'react-simple-keyboard'
import type { AppSettings } from '@shared/types'
import 'react-simple-keyboard/build/css/index.css'

export function OskInput({
  value,
  onChange,
  placeholder,
  autoFocus,
  inputMode,
  className = ''
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  autoFocus?: boolean
  inputMode?: 'numeric' | 'decimal'
  className?: string
}) {
  return (
    <input
      type="text"
      dir="auto"
      inputMode={inputMode}
      value={value}
      placeholder={placeholder}
      autoFocus={autoFocus}
      data-osk-autofocus={autoFocus || undefined}
      onChange={e => onChange(e.target.value)}
      className={`min-h-14 w-full rounded-2xl border-2 border-line bg-card px-4 text-xl font-semibold text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none ${className}`}
    />
  )
}

type Field = HTMLInputElement | HTMLTextAreaElement

function editable(el: Element | null): el is Field {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false
  if (!el.closest('[data-dashboard]') || el.matches(':disabled') || el.readOnly || el.inputMode === 'none') return false
  return el instanceof HTMLTextAreaElement || ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(el.type)
}

function numeric(field: Field) {
  return field.type === 'number' || field.inputMode === 'numeric' || field.inputMode === 'decimal'
}

const LAYOUTS = {
  default: [
    'q w e r t y u i o p',
    "a s d f g h j k l '",
    '{shift} z x c v b n m , . {bksp}',
    '{numbers} {hebrew} {space} {enter} {done}'
  ],
  shift: [
    'Q W E R T Y U I O P',
    'A S D F G H J K L "',
    '{shift} Z X C V B N M ? ! {bksp}',
    '{numbers} {hebrew} {space} {enter} {done}'
  ],
  hebrew: [
    "/ ' ק ר א ט ו ן ם פ",
    'ש ד ג כ ע י ח ל ך ף ,',
    'ז ס ב ה נ מ צ ת ץ . {bksp}',
    '{numbers} {abc} {space} {enter} {done}'
  ],
  numbers: [
    '1 2 3 4 5 6 7 8 9 0',
    '- _ / : ; ( ) $ & @ "',
    '. , ? ! # % + = * {bksp}',
    '{abc} {hebrew} {space} {enter} {done}'
  ],
  keypad: ['1 2 3', '4 5 6', '7 8 9', '{bksp} 0 {done}'],
  decimal: ['1 2 3', '4 5 6', '7 8 9', '{bksp} 0 . {done}']
}

const DISPLAY = {
  '{bksp}': '⌫', '{shift}': '⇧', '{space}': 'Space', '{enter}': '↵',
  '{done}': 'Done', '{numbers}': '123', '{abc}': 'ABC', '{hebrew}': 'עברית'
}

/** Mounted only in Dashboard. VNC touch and mouse clicks can look identical to Electron. */
export const OskTray = memo(function OskTray({ mode }: { mode: AppSettings['keyboardMode'] }) {
  const [target, setTarget] = useState<Field | null>(null)
  const [layout, setLayout] = useState<keyof typeof LAYOUTS>('default')

  useEffect(() => {
    if (mode === 'off') {
      setTarget(null)
      return
    }
    // Wait for click before resizing under a pointer. Only the first focus
    // of a declared dialog autofocus field bypasses that click in Auto.
    let pointing = false
    const pointerDown = () => { pointing = true }
    const pointerEnd = () => { pointing = false }
    const focused = new WeakSet<Element>()
    const focus = () => {
      const field = document.activeElement
      const initial = field?.matches('[data-osk-autofocus]') && !focused.has(field) &&
        field.closest('.osl-dialog, .osl-sheet')
      if (field) focused.add(field)
      if (!pointing && (mode === 'always' || initial)) {
        setTarget(editable(field) ? field : null)
      }
    }
    const blur = () => {
      if (!pointing) setTarget(null)
    }
    const click = (event: MouseEvent) => {
      const el = event.target
      if (!(el instanceof Element) || el.closest('.osl-osk-tray')) return
      setTarget(editable(el) && el === document.activeElement ? el : null)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || (mode === 'auto' && (event.key.length === 1 ||
          ['Backspace', 'Delete', 'Enter', 'Tab'].includes(event.key)))) setTarget(null)
    }
    focus()
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('pointerup', pointerEnd, true)
    document.addEventListener('pointercancel', pointerEnd, true)
    document.addEventListener('lostpointercapture', pointerEnd, true)
    window.addEventListener('blur', pointerEnd)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', blur)
    document.addEventListener('click', click, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointerup', pointerEnd, true)
      document.removeEventListener('pointercancel', pointerEnd, true)
      document.removeEventListener('lostpointercapture', pointerEnd, true)
      window.removeEventListener('blur', pointerEnd)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', blur)
      document.removeEventListener('click', click, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [mode])

  useLayoutEffect(() => {
    if (!target) return
    setLayout(numeric(target) ? target.inputMode === 'decimal' ? 'decimal' : 'keypad' : 'default')
    const reveal = () => target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [target])

  if (!target || mode === 'off') return null
  function press(button: string) {
    if (!target || target !== document.activeElement || !editable(target)) return setTarget(null)
    if (button === '{done}' || (button === '{enter}' && !(target instanceof HTMLTextAreaElement))) {
      setTarget(null)
      return
    }
    if (button === '{shift}') return setLayout(layout === 'shift' ? 'default' : 'shift')
    if (button === '{hebrew}') return setLayout('hebrew')
    if (button === '{abc}') return setLayout('default')
    if (button === '{numbers}') return setLayout('numbers')

    // Use Chromium's editor so selections, undo, native number fields and
    // React's input events all follow the same path as physical typing.
    if (button === '{bksp}') document.execCommand('delete')
    else {
      document.execCommand('insertText', false, button === '{space}' ? ' ' : button === '{enter}' ? '\n' : button)
      if (layout === 'shift') setLayout('default')
    }
  }

  return (
    <div dir="ltr" className="osl-osk-tray fixed inset-x-0 bottom-0 z-[60] border-t border-line bg-paper/95 px-3 py-3 shadow-float backdrop-blur-md">
      <div className={numeric(target) ? 'mx-auto max-w-sm' : 'mx-auto max-w-4xl'}>
        {/* VNC may lose the release. Use only the library's pointer-down path,
            with no repeat timer even for destructive keys like Backspace. */}
        <Keyboard
          theme="hg-theme-default osl-keyboard"
          layout={LAYOUTS}
          layoutName={layout}
          display={DISPLAY}
          preventMouseDownDefault
          stopMouseDownPropagation
          disableCaretPositioning
          disableButtonHold
          onKeyPress={press}
        />
      </div>
    </div>
  )
})
