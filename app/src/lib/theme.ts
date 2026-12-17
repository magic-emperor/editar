import { useSyncExternalStore } from 'react'

export type Theme = 'warm' | 'dark'
export type EmblemVariant = 'orbital' | 'folio'

const THEME_KEY = 'editar_theme'
const EMBLEM_KEY = 'editar_emblem_variant'

function readStoredTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'dark' || v === 'warm') return v
  } catch { /* ignore */ }
  return 'warm'
}

function readStoredVariant(): EmblemVariant {
  try {
    const v = localStorage.getItem(EMBLEM_KEY)
    if (v === 'orbital' || v === 'folio') return v
  } catch { /* ignore */ }
  return 'folio'
}

let currentTheme: Theme = readStoredTheme()
let currentVariant: EmblemVariant = readStoredVariant()

const themeListeners = new Set<() => void>()
const variantListeners = new Set<() => void>()

function applyDomTheme(t: Theme) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = t === 'dark' ? 'dark' : ''
  }
}

applyDomTheme(currentTheme)

export function setTheme(next: Theme): void {
  if (next === currentTheme) return
  currentTheme = next
  applyDomTheme(next)
  try { localStorage.setItem(THEME_KEY, next) } catch { /* ignore */ }
  themeListeners.forEach(fn => fn())
}

export function toggleTheme(): void {
  setTheme(currentTheme === 'warm' ? 'dark' : 'warm')
}

export function setEmblemVariant(next: EmblemVariant): void {
  if (next === currentVariant) return
  currentVariant = next
  try { localStorage.setItem(EMBLEM_KEY, next) } catch { /* ignore */ }
  variantListeners.forEach(fn => fn())
}

export function useTheme(): [Theme, (next: Theme) => void, () => void] {
  const theme = useSyncExternalStore(
    cb => { themeListeners.add(cb); return () => themeListeners.delete(cb) },
    () => currentTheme,
  )
  return [theme, setTheme, toggleTheme]
}

export function useEmblemVariant(): [EmblemVariant, (next: EmblemVariant) => void] {
  const variant = useSyncExternalStore(
    cb => { variantListeners.add(cb); return () => variantListeners.delete(cb) },
    () => currentVariant,
  )
  return [variant, setEmblemVariant]
}
