import { useEffect, useId, useMemo, useRef, type CSSProperties } from 'react'
import type { EmblemVariant, Theme } from '../../lib/theme'
import styles from './EmblemAnimation.module.css'

interface Props {
  variant: EmblemVariant
  theme?: Theme
  size?: number
}

const FOLIO_LINES: [number, number, number, number][] = [
  [-66, -8, -74, 3.4],
  [-66, 66, -40, 2],
  [-66, 54, -16, 2],
  [-66, 66, 8, 2],
  [-66, 40, 32, 2],
  [-66, 58, 56, 2],
  [-66, 10, 80, 2],
]

const INK_DARK = [244, 242, 239] as const
const INK_LIGHT = [28, 25, 23] as const
const TERRA_DARK = [224, 122, 98] as const
const TERRA_LIGHT = [153, 61, 49] as const

const T_LOOP = 3
const TAU = Math.PI * 2
const R_IN = 268
const R_OUT = 326

const cl = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const seg = (t: number, a: number, b: number) => cl((t - a) / (b - a))
const eIO = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
const eO = (x: number) => 1 - Math.pow(1 - x, 3)
const pol = (r: number, deg: number): [number, number] => [
  r * Math.cos((deg * Math.PI) / 180),
  r * Math.sin((deg * Math.PI) / 180),
]

function SwissFolioEmblem({ theme, size }: { theme: Theme; size: number }) {
  const uid = useId().replace(/:/g, '_')
  const isDark = theme === 'dark'

  const inkHex = isDark ? '#f4f2ef' : '#1c1917'
  const inkRgb = isDark ? INK_DARK : INK_LIGHT
  const terraHex = isDark ? '#e07a62' : '#993d31'
  const terraRgb = isDark ? TERRA_DARK : TERRA_LIGHT

  const innerRef = useRef<SVGGElement>(null)
  const outerRef = useRef<SVGGElement>(null)
  const floatRef = useRef<SVGGElement>(null)
  const ghostRef = useRef<SVGGElement>(null)
  const ghostPathRef = useRef<SVGPathElement>(null)
  const faceRef = useRef<SVGPathElement>(null)
  const foldFillRef = useRef<SVGPathElement>(null)
  const marksRef = useRef<SVGGElement>(null)
  const outlineRef = useRef<SVGPathElement>(null)
  const foldRef = useRef<SVGPathElement>(null)
  const linesGRef = useRef<SVGGElement>(null)
  const lineRefs = useRef<(SVGLineElement | null)[]>([])
  const shimRef = useRef<SVGLinearGradientElement>(null)
  const trailRef = useRef<SVGLineElement>(null)
  const penRef = useRef<SVGGElement>(null)
  const penGlowRef = useRef<SVGCircleElement>(null)

  const ticks = useMemo(() => {
    const arr: { x1: number; y1: number; x2: number; y2: number; major: boolean }[] = []
    for (let i = 0; i < 72; i++) {
      const major = i % 6 === 0
      const a = i * 5
      const [x1, y1] = pol(R_IN, a)
      const [x2, y2] = pol(R_IN - (major ? 12 : 5), a)
      arr.push({ x1, y1, x2, y2, major })
    }
    return arr
  }, [])

  const cometSegments = useMemo(() => {
    const N = 44
    const STEP = 2.2
    const out: { d: string; opacity: string }[] = []
    for (let k = 0; k < N; k++) {
      const [x1, y1] = pol(R_OUT, -(k + 1) * STEP)
      const [x2, y2] = pol(R_OUT, -k * STEP)
      out.push({
        d: `M${x1},${y1} A${R_OUT},${R_OUT} 0 0 1 ${x2},${y2}`,
        opacity: (0.9 * Math.pow(1 - k / N, 1.5)).toFixed(3),
      })
    }
    return out
  }, [])

  const [headX, headY] = useMemo(() => pol(R_OUT, 0), [])

  useEffect(() => {
    const mix = (a: readonly [number, number, number], b: readonly [number, number, number], k: number) =>
      a.map((v, i) => Math.round(v + (b[i] - v) * k))

    const setDraw = (el: SVGGeometryElement | null, d: number, e: number) => {
      if (!el) return
      el.setAttribute('stroke-dashoffset', ((1 - d) - e).toFixed(4))
      el.style.display = d < 0.002 || e > 0.998 ? 'none' : ''
    }

    const sweepX = (t: number) => {
      const a = seg(t, 0.85, 1.5)
      const b = seg(t, 1.7, 2.45)
      if (a > 0 && a < 1) return -190 + 380 * eIO(a)
      if (b > 0 && b < 1) return -190 + 380 * eIO(b)
      return -600
    }

    const renderFrame = (rawT: number) => {
      const t = ((rawT % T_LOOP) + T_LOOP) % T_LOOP
      const u = t / T_LOOP

      innerRef.current?.setAttribute('transform', `rotate(${(-(120 * u + 5 * Math.sin(TAU * u))).toFixed(3)})`)
      outerRef.current?.setAttribute('transform', `rotate(${(360 * u + 16 * Math.sin(TAU * u)).toFixed(3)})`)

      floatRef.current?.setAttribute(
        'transform',
        `translate(0 ${(-7 * Math.sin(TAU * u)).toFixed(3)}) rotate(${(0.6 * Math.sin(TAU * u + 1)).toFixed(3)})`,
      )
      ghostRef.current?.setAttribute(
        'transform',
        `translate(${(14 + 3 * Math.sin(TAU * u)).toFixed(3)} ${(14 - 3 * Math.sin(TAU * u)).toFixed(3)})`,
      )

      const out = 1 - eIO(seg(t, 2.6, 2.9))
      const erase = eIO(seg(t, 2.55, 2.97))

      setDraw(outlineRef.current, eIO(seg(t, 0.1, 1.05)), erase)
      setDraw(foldRef.current, eIO(seg(t, 0.9, 1.2)), eIO(seg(t, 2.7, 2.97)))
      setDraw(ghostPathRef.current, eIO(seg(t, 0.3, 1.25)), eIO(seg(t, 2.5, 2.9)))

      foldFillRef.current?.setAttribute('opacity', (0.08 * eO(seg(t, 1.1, 1.5)) * out).toFixed(4))
      faceRef.current?.setAttribute('opacity', (0.03 * eO(seg(t, 0.6, 1.2)) * out).toFixed(4))
      marksRef.current?.setAttribute('opacity', (0.5 * seg(t, 0.1, 0.6) * (1 - seg(t, 2.5, 2.9))).toFixed(4))

      FOLIO_LINES.forEach((_, i) => {
        const s = 0.72 + i * 0.08
        setDraw(lineRefs.current[i], eIO(seg(t, s, s + 0.45)), 0)
      })
      linesGRef.current?.setAttribute('opacity', out.toFixed(4))
      shimRef.current?.setAttribute('gradientTransform', `translate(${sweepX(t).toFixed(2)} 0) rotate(20)`)

      const travel = eIO(seg(t, 1.3, 2.15))
      const enter = eO(seg(t, 1.1, 1.3))
      const exit = eIO(seg(t, 2.2, 2.55))
      const px = -66 + 132 * travel - 10 * (1 - enter) + 16 * exit
      const py = 8 - 14 * (1 - enter) - 18 * exit
      const penOp = enter * (1 - exit)

      penRef.current?.setAttribute('transform', `translate(${px.toFixed(3)} ${py.toFixed(3)})`)
      penRef.current?.setAttribute('opacity', penOp.toFixed(4))
      penGlowRef.current?.setAttribute('cx', px.toFixed(3))
      penGlowRef.current?.setAttribute('cy', py.toFixed(3))
      penGlowRef.current?.setAttribute('opacity', (0.7 * penOp).toFixed(4))

      const tx = -66 + 132 * travel
      if (trailRef.current) {
        trailRef.current.setAttribute('x2', tx.toFixed(3))
        trailRef.current.setAttribute('opacity', (seg(t, 1.3, 1.34) * out).toFixed(4))
        const c = mix(terraRgb, inkRgb, eIO(seg(t, 2.15, 2.55)))
        trailRef.current.setAttribute('stroke', `rgb(${c[0]},${c[1]},${c[2]})`)
      }
    }

    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      renderFrame(1.95)
      return
    }

    const t0 = performance.now()
    let raf = 0
    const loop = (now: number) => {
      renderFrame((now - t0) / 1000)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [inkRgb, terraRgb])

  const ambId = `${uid}_amb`
  const shimId = `${uid}_shim`
  const g4Id = `${uid}_g4`
  const g10Id = `${uid}_g10`
  const gmId = `${uid}_gm`

  return (
    <div className={styles.emblemWrap} style={{ width: size, height: size }} aria-hidden="true">
      <svg className={styles.folioSvg} viewBox="170 170 740 740" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id={ambId}>
            <stop offset="0" stopColor={inkHex} stopOpacity={isDark ? '.085' : '.065'} />
            <stop offset=".6" stopColor={inkHex} stopOpacity=".02" />
            <stop offset="1" stopColor={inkHex} stopOpacity="0" />
          </radialGradient>
          <linearGradient ref={shimRef} id={shimId} gradientUnits="userSpaceOnUse" x1="-70" y1="0" x2="70" y2="0">
            <stop offset="0" stopColor={inkHex} stopOpacity=".35" />
            <stop offset=".5" stopColor={inkHex} stopOpacity="1" />
            <stop offset="1" stopColor={inkHex} stopOpacity=".35" />
          </linearGradient>
          <filter id={g4Id} x="-300%" y="-300%" width="700%" height="700%">
            <feGaussianBlur stdDeviation="4" />
          </filter>
          <filter id={g10Id} x="-300%" y="-300%" width="700%" height="700%">
            <feGaussianBlur stdDeviation="10" />
          </filter>
          <mask id={gmId} maskUnits="userSpaceOnUse" x="-400" y="-400" width="800" height="800">
            <rect x="-400" y="-400" width="800" height="800" fill="#fff" />
            <path d="M48,-130 L-100,-130 L-100,130 L100,130 L100,-78 Z" fill="#000" />
          </mask>
        </defs>

        <circle cx="540" cy="540" r="330" fill={`url(#${ambId})`} />

        <g transform="translate(540 540)">
          <g ref={innerRef}>
            <circle r={R_IN} fill="none" stroke={inkHex} strokeOpacity={isDark ? '.38' : '.28'} strokeWidth="2.2" />
            {ticks.map((tk, idx) => (
              <line
                key={idx}
                x1={tk.x1}
                y1={tk.y1}
                x2={tk.x2}
                y2={tk.y2}
                stroke={inkHex}
                strokeOpacity={tk.major ? (isDark ? '.65' : '.48') : (isDark ? '.28' : '.2')}
                strokeWidth={tk.major ? 2.2 : 1.5}
              />
            ))}
          </g>

          <g ref={outerRef}>
            <circle r={R_OUT} fill="none" stroke={inkHex} strokeOpacity={isDark ? '.18' : '.14'} strokeWidth="1.6" />
            {cometSegments.map((c, idx) => (
              <path
                key={idx}
                d={c.d}
                fill="none"
                stroke={terraHex}
                strokeOpacity={c.opacity}
                strokeWidth="3"
              />
            ))}
            <circle cx={headX} cy={headY} r="10" fill={terraHex} opacity=".55" filter={`url(#${g10Id})`} />
            <circle cx={headX} cy={headY} r="4.5" fill={terraHex} />
          </g>

          <g ref={floatRef}>
            <g transform="scale(1.42)">
              <g mask={`url(#${gmId})`}>
                <g ref={ghostRef}>
                  <path
                    ref={ghostPathRef}
                    d="M48,-130 L-100,-130 L-100,130 L100,130 L100,-78 L48,-130"
                    pathLength={1}
                    fill="none"
                    stroke={inkHex}
                    strokeOpacity=".28"
                    strokeWidth="1.5"
                    strokeDasharray="1 1"
                    strokeLinejoin="miter"
                  />
                </g>
              </g>

              <path ref={faceRef} d="M48,-130 L-100,-130 L-100,130 L100,130 L100,-78 Z" fill={inkHex} opacity="0" />
              <path ref={foldFillRef} d="M48,-130 L48,-78 L100,-78 Z" fill={inkHex} opacity="0" />

              <g ref={marksRef} stroke={inkHex} strokeWidth="1.3" fill="none" opacity="0">
                <path d="M-124,-106 V-124 H-106" />
                <path d="M124,-106 V-124 H106" />
                <path d="M-124,106 V124 H-106" />
                <path d="M124,106 V124 H106" />
              </g>

              <path
                ref={outlineRef}
                d="M48,-130 L-100,-130 L-100,130 L100,130 L100,-78 L48,-130"
                pathLength={1}
                fill="none"
                stroke={inkHex}
                strokeWidth="3.2"
                strokeDasharray="1 1"
                strokeLinejoin="miter"
                strokeLinecap="butt"
              />
              <path
                ref={foldRef}
                d="M48,-130 L48,-78 L100,-78"
                pathLength={1}
                fill="none"
                stroke={inkHex}
                strokeWidth="2.8"
                strokeDasharray="1 1"
                strokeLinejoin="miter"
                strokeLinecap="butt"
              />

              <g ref={linesGRef} strokeLinecap="round" fill="none">
                {FOLIO_LINES.map(([x1, x2, y, w], idx) => (
                  <line
                    key={idx}
                    ref={el => { lineRefs.current[idx] = el }}
                    x1={x1}
                    x2={x2}
                    y1={y}
                    y2={y}
                    pathLength={1}
                    strokeDasharray="1 1"
                    stroke={`url(#${shimId})`}
                    strokeWidth={w * 1.45}
                  />
                ))}
              </g>

              <line
                ref={trailRef}
                x1="-66"
                y1="8"
                x2="-66"
                y2="8"
                stroke={terraHex}
                strokeWidth="3.6"
                strokeLinecap="round"
                opacity="0"
              />
              <circle ref={penGlowRef} r="9" fill={terraHex} filter={`url(#${g4Id})`} opacity="0" />
              <g ref={penRef} opacity="0">
                <g transform="rotate(35)">
                  <path d="M0,0 L-3.2,-14 L3.2,-14 Z" fill={terraHex} />
                  <rect x="-3.2" y="-62" width="6.4" height="46" rx="1.4" fill={terraHex} />
                  <line x1="-1.2" y1="-58" x2="-1.2" y2="-18" stroke={inkHex} strokeOpacity=".55" strokeWidth="1" />
                </g>
              </g>
            </g>
          </g>
        </g>
      </svg>
    </div>
  )
}

function OrbitalNibEmblem({ theme, size }: { theme: Theme; size: number }) {
  const uid = useId().replace(/:/g, '_')
  const isDark = theme === 'dark'

  const styleVars = {
    width: size,
    height: size,
    '--emblem-ring-outer': isDark ? '#2e2b29' : '#d9d3c9',
    '--emblem-ring-inner': isDark ? '#353230' : '#e6e1d9',
    '--emblem-arc': isDark ? 'rgba(244, 242, 239, 0.88)' : 'rgba(28, 25, 23, 0.78)',
    '--emblem-accent': isDark ? '#e07a62' : '#993d31',
    '--emblem-core-bg': isDark
      ? 'radial-gradient(circle at 38% 32%, #24211f 0%, #100f0e 72%)'
      : 'radial-gradient(circle at 38% 32%, #ffffff 0%, #f5f1ea 78%)',
    '--emblem-core-border': isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(28, 25, 23, 0.1)',
    '--emblem-core-shadow': isDark
      ? 'inset 0 1px 6px rgba(255, 255, 255, 0.06), 0 10px 30px rgba(0, 0, 0, 0.65)'
      : 'inset 0 1px 4px rgba(255, 255, 255, 0.8), 0 8px 22px rgba(28, 25, 23, 0.08)',
  } as CSSProperties

  const strokePrimary = isDark ? '#f4f2ef' : '#1c1917'
  const strokeFold = isDark ? '#b8b2aa' : '#78716c'
  const accentColor = isDark ? '#e07a62' : '#993d31'
  const nibBodyFill = isDark ? '#181615' : '#ffffff'
  const glowId = `${uid}_orb_glow`

  return (
    <div className={styles.emblemWrap} style={styleVars} aria-hidden="true">
      <div className={styles.orbitOuter} />
      <div className={styles.orbitInner}>
        <span className={styles.orbitSatellite} />
      </div>
      <div className={styles.emblemCore}>
        <svg className={styles.emblemSvg} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <radialGradient id={glowId} cx="50%" cy="45%" r="55%">
              <stop offset="0%" stopColor={accentColor} stopOpacity={isDark ? '0.22' : '0.14'} />
              <stop offset="100%" stopColor={accentColor} stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="32" cy="32" r="24" fill={`url(#${glowId})`} />

          <g className={styles.sheetGroup}>
            <path
              className={styles.sheetOutline}
              d="M21 14H37L45 22V48C45 49.1 44.1 50 43 50H21C19.9 50 19 49.1 19 48V16C19 14.9 19.9 14 21 14Z"
              stroke={strokePrimary}
              strokeWidth="1.55"
              strokeLinejoin="round"
            />
            <path
              className={styles.sheetFold}
              d="M37 14V21C37 21.55 37.45 22 38 22H45"
              stroke={strokeFold}
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line className={`${styles.docLine} ${styles.docLine1}`} x1="24" y1="28" x2="35" y2="28" stroke={strokeFold} strokeWidth="1.5" strokeLinecap="round" />
            <line className={`${styles.docLine} ${styles.docLine2}`} x1="24" y1="34" x2="40" y2="34" stroke={accentColor} strokeWidth="1.7" strokeLinecap="round" />
            <line className={`${styles.docLine} ${styles.docLine3}`} x1="24" y1="40" x2="37" y2="40" stroke={strokeFold} strokeWidth="1.5" strokeLinecap="round" />
          </g>

          <g className={styles.nibGroup}>
            <path
              d="M42.5 29.5L47.8 24.2C48.5 23.5 49.6 23.5 50.3 24.2C51 24.9 51 26 50.3 26.7L45 32L41.4 33.1L42.5 29.5Z"
              fill={nibBodyFill}
              stroke={strokePrimary}
              strokeWidth="1.35"
              strokeLinejoin="round"
            />
            <circle className={styles.nibSpark} cx="40.5" cy="34" r="1.8" fill={accentColor} />
          </g>
        </svg>
      </div>
    </div>
  )
}

export function EmblemAnimation({ variant, theme = 'dark', size = 112 }: Props) {
  return variant === 'folio'
    ? <SwissFolioEmblem theme={theme} size={size} />
    : <OrbitalNibEmblem theme={theme} size={size} />
}
