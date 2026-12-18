import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'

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

// Per-direction alternation: 1st time uses button sweep, 2nd time uses center black-hole / white-core void, then alternates.
let useCenterForDark = false
let useCenterForLight = false

/**
 * Alternates cleanly between two smooth Light <-> Dark animations:
 * 1. Button sweep: circular View Transition expanding slowly from the toggle button (1150ms).
 * 2. Center singularity / outward void: starts as a dot in the center of the screen,
 *    draws the old theme inward like a black hole (to dark) or eats out darkness
 *    toward all four corners (to light) (1300ms).
 */
export function toggleThemeAnimated(origin?: { x: number; y: number }): void {
  const next: Theme = currentTheme === 'warm' ? 'dark' : 'warm'
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> }
  }
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

  if (!doc.startViewTransition || prefersReduced) {
    setTheme(next)
    return
  }

  const useCenter = next === 'dark' ? useCenterForDark : useCenterForLight
  if (next === 'dark') useCenterForDark = !useCenterForDark
  else useCenterForLight = !useCenterForLight

  const cx = useCenter ? window.innerWidth / 2 : (origin?.x ?? window.innerWidth - 60)
  const cy = useCenter ? window.innerHeight / 2 : (origin?.y ?? 24)
  const endRadius = Math.hypot(
    Math.max(cx, window.innerWidth - cx),
    Math.max(cy, window.innerHeight - cy),
  ) + 16
  const duration = useCenter ? 1300 : 1150
  const easing = useCenter
    ? 'cubic-bezier(0.38, 0, 0.14, 1)'
    : 'cubic-bezier(0.22, 1, 0.36, 1)'

  document.documentElement.dataset.themeTransitioning = useCenter ? 'center' : 'sweep'
  const transition = doc.startViewTransition(() => {
    flushSync(() => setTheme(next))
  })

  transition.ready
    .then(() => {
      if (useCenter) {
        // Center singularity: suck/pull the old view inward toward the center dot
        // while the new theme swells outward from 0px at center to all 4 corners.
        document.documentElement.animate(
          [
            { transform: 'scale(1)', filter: 'brightness(1)' },
            { transform: 'scale(0.92)', filter: next === 'dark' ? 'brightness(0.76)' : 'brightness(0.9)' },
          ],
          {
            duration,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            pseudoElement: '::view-transition-old(root)',
          },
        )
      }

      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${cx}px ${cy}px)`,
            `circle(${endRadius}px at ${cx}px ${cy}px)`,
          ],
        },
        {
          duration,
          easing,
          pseudoElement: '::view-transition-new(root)',
        },
      )
    })
    .catch(() => {})

  transition.finished
    .finally(() => {
      delete document.documentElement.dataset.themeTransitioning
    })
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
