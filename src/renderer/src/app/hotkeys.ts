/**
 * Global keyboard shortcuts. Modules register handlers with `useHotkey` (or `registerHotkey`).
 * Combos: "Enter", "Space", "Ctrl+Z", "Shift+ArrowLeft", "Numpad0", "KeyO" …  (KeyboardEvent.code based,
 * with "Ctrl"/"Shift"/"Alt" prefixes). Codes make numpad keys and foot pedals distinguishable.
 * Later: user-customizable bindings map action ids -> combos.
 */
import { useEffect, useRef } from 'react'

export interface HotkeyDef {
  combo: string
  description: string
  /** Return `false` to pass the key on to the previously registered handler for the same combo. */
  handler: (e: KeyboardEvent) => void | boolean
  /** Fire on key repeat (held key). Default false. */
  repeat?: boolean
}

const registry = new Map<string, HotkeyDef[]>()

function comboOf(e: KeyboardEvent): string {
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.shiftKey) parts.push('Shift')
  if (e.altKey) parts.push('Alt')
  parts.push(e.code)
  return parts.join('+')
}

function normalize(combo: string): string {
  // Allow friendly names.
  const alias: Record<string, string> = { Space: 'Space', Enter: 'Enter', Esc: 'Escape', Del: 'Delete' }
  const parts = combo.split('+')
  const key = parts.pop()!
  const code = alias[key] ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key)
  const mods = ['Ctrl', 'Shift', 'Alt'].filter((m) => parts.includes(m))
  return [...mods, code].join('+')
}

export function registerHotkey(def: HotkeyDef): () => void {
  const key = normalize(def.combo)
  const list = registry.get(key) ?? []
  list.push(def)
  registry.set(key, list)
  return () => {
    const l = registry.get(key)
    if (!l) return
    const i = l.indexOf(def)
    if (i >= 0) l.splice(i, 1)
  }
}

export function useHotkey(
  combo: string,
  description: string,
  handler: (e: KeyboardEvent) => void | boolean,
  repeat = false
): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(
    () => registerHotkey({ combo, description, repeat, handler: (e) => ref.current(e) }),
    [combo, description, repeat]
  )
}

export function listHotkeys(): { combo: string; description: string }[] {
  const out: { combo: string; description: string }[] = []
  for (const [combo, defs] of registry) for (const d of defs) out.push({ combo, description: d.description })
  return out
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

/** Runs the handlers for a combo, newest first; a handler returning false passes it on. True if one handled it. */
function dispatch(defs: HotkeyDef[], e: KeyboardEvent): boolean {
  for (let i = defs.length - 1; i >= 0; i--) {
    const def = defs[i]
    if (e.repeat && !def.repeat) return true
    if (def.handler(e) !== false) return true
  }
  return false
}

window.addEventListener('keydown', (e) => {
  if (isTyping(e.target)) return
  const defs = registry.get(comboOf(e))
  if (!defs?.length) return
  e.preventDefault()
  dispatch(defs, e)
})

/** True if something on screen handles this combo right now (menu items use it to grey themselves out). */
export function hasHotkey(combo: string): boolean {
  return !!registry.get(normalize(combo))?.length
}

/** Runs a combo's handler as if the keys were pressed (menu items). False if nothing handles it. */
export function runHotkey(combo: string): boolean {
  const key = normalize(combo)
  const defs = registry.get(key)
  if (!defs?.length) return false
  const parts = key.split('+')
  const e = new KeyboardEvent('keydown', {
    code: parts[parts.length - 1],
    ctrlKey: parts.includes('Ctrl'),
    shiftKey: parts.includes('Shift'),
    altKey: parts.includes('Alt')
  })
  return dispatch([...defs], e)
}

const KEY_NAMES: Record<string, string> = {
  Escape: 'Esc',
  Delete: 'Del',
  Backspace: 'Backspace',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Equal: '=',
  Minus: '-',
  Comma: ',',
  Period: '.',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadEnter: 'Num Enter',
  NumpadDecimal: 'Num .'
}

/** Combo as people read it: "Ctrl+Shift+Z", "Shift+→", "Num 0". */
export function comboLabel(combo: string): string {
  return normalize(combo)
    .split('+')
    .map((k) => KEY_NAMES[k] ?? k.replace(/^Key|^Digit/, '').replace(/^Numpad(\d)$/, 'Num $1'))
    .join('+')
}
