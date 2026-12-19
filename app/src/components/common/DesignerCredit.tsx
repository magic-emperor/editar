import { useEffect, useRef } from 'react'
import styles from './DesignerCredit.module.css'

const CYCLE = 7.8
const RAD_TO_DEG = 180 / Math.PI
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a))
const easeInOutCubic = (x: number) =>
  x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2

export function DesignerCredit({ className }: { className?: string }) {
  const badgeRef = useRef<HTMLSpanElement>(null)
  const beamRotorRef = useRef<HTMLSpanElement>(null)
  const stageRef = useRef<HTMLSpanElement>(null)
  const crestRef = useRef<HTMLSpanElement>(null)
  const nibGroupRef = useRef<SVGGElement>(null)
  const textBaseRef = useRef<HTMLSpanElement>(null)
  const textInkRef = useRef<HTMLSpanElement>(null)
  const hoveredRef = useRef(false)

  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }

    const metrics = {
      badgeWidth: 440,
      badgeHeight: 32,
      stageWidth: 0,
      crestWidth: 19,
      textLeft: 25,
      textWidth: 0,
    }

    const measure = () => {
      const badge = badgeRef.current
      const stage = stageRef.current
      const crest = crestRef.current
      const text = textBaseRef.current
      if (!badge || !stage || !crest || !text) return
      const badgeRect = badge.getBoundingClientRect()
      metrics.badgeWidth = badgeRect.width || 440
      metrics.badgeHeight = badgeRect.height || 32
      metrics.stageWidth = stage.getBoundingClientRect().width
      metrics.crestWidth = crest.getBoundingClientRect().width || 19
      // Use parent textWrap offsetLeft inside stage so alignment matches rendered box
      metrics.textLeft = (text.parentElement?.offsetLeft ?? text.offsetLeft) || 25
      metrics.textWidth = text.getBoundingClientRect().width
    }

    measure()
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (ro && badgeRef.current) ro.observe(badgeRef.current)
    if (ro && textBaseRef.current) ro.observe(textBaseRef.current)

    const t0 = performance.now()
    let raf = 0
    let hoverLock = 0
    let lastBeamDeg = 270
    let lastTs = t0

    const loop = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000))
      lastTs = now
      const elapsed = (now - t0) / 1000
      const t = elapsed % CYCLE

      // Smoothly dock pen back home & show default text while hovering so link clicks are easy
      const targetHover = hoveredRef.current ? 1 : 0
      hoverLock += (targetHover - hoverLock) * 0.14
      const activeFactor = 1 - hoverLock

      // Perfectly symmetric 7.8s timeline (2.8s hold on left === 2.8s hold on right):
      // 0.00..2.80 -> 2.8s hold on left dock; rim beam completes 1 full orbit arriving at left cap
      // 2.80..3.90 -> 1.1s sweep left -> right into right dock; Paper->Ink contrast band paints behind pen
      // 3.90..6.70 -> 2.8s hold on right dock; rim beam completes 1 full orbit arriving at right cap
      // 6.70..7.80 -> 1.1s sweep back right -> left; original palette restores behind pen
      const goRight = easeInOutCubic(seg(t, 2.8, 3.9))
      const comeBack = easeInOutCubic(seg(t, 6.7, 7.8))
      const travel = clamp01(goRight - comeBack) * activeFactor

      const isForward = goRight > 0 && goRight < 1
      const isReturn = comeBack > 0 && comeBack < 1
      const dir = isForward ? 1 : isReturn ? -1 : 0

      // Travel spans cleanly past the end of "Aien" into the dedicated right padding dock (no text overlap)
      const maxTravel = Math.max(0, metrics.stageWidth - metrics.crestWidth)
      const shiftPx = travel * maxTravel

      // Synchronize the color/ink split so wiping completes just before the pen parks beside "Aien"
      const startShift = Math.max(0, metrics.textLeft - metrics.crestWidth * 0.45)
      const endShift = Math.max(
        startShift + 1,
        Math.min(maxTravel, metrics.textLeft + metrics.textWidth),
      )
      const wipeProgress = clamp01((shiftPx - startShift) / (endShift - startShift))
      const wipePx = wipeProgress * (metrics.textWidth + 2)
      const rightClipPx = Math.max(0, metrics.textWidth - wipePx)

      if (crestRef.current) {
        crestRef.current.style.transform =
          shiftPx > 0.2 ? `translate3d(${shiftPx.toFixed(2)}px, 0, 0)` : ''
      }

      if (nibGroupRef.current) {
        const writeBob = dir !== 0 ? Math.sin(elapsed * 22) * 0.85 : 0
        const writeTilt = dir * 8 + (travel > 0.02 && dir === 0 ? 4 : 0)
        nibGroupRef.current.style.transform =
          dir !== 0 || travel > 0.02
            ? `translate3d(0, ${writeBob.toFixed(2)}px, 0) rotate(${writeTilt.toFixed(2)}deg)`
            : ''
      }

      if (textBaseRef.current) {
        textBaseRef.current.style.clipPath =
          wipePx > 0.5 ? `inset(0 0 0 ${wipePx.toFixed(1)}px)` : 'inset(0 0 0 0)'
      }

      if (textInkRef.current) {
        textInkRef.current.style.clipPath =
          wipePx > 0.5
            ? `inset(0 ${rightClipPx.toFixed(1)}px 0 0)`
            : 'inset(0 100% 0 0)'
      }

      // Compute pen-connected rim spinner angle so the border comet rides directly above/below the moving pen
      const maxDx = Math.max(20, maxTravel / 2)
      const halfH = Math.max(10, metrics.badgeHeight / 2)
      const leftTopEdgeDeg = 360 + Math.atan2(-maxDx, halfH) * RAD_TO_DEG
      const rightTopEdgeDeg = Math.atan2(maxDx, halfH) * RAD_TO_DEG
      const rightBotEdgeDeg = Math.atan2(maxDx, -halfH) * RAD_TO_DEG
      const leftBotEdgeDeg = 360 + Math.atan2(-maxDx, -halfH) * RAD_TO_DEG

      let syncedBeamDeg: number
      const dx = (shiftPx + metrics.crestWidth / 2) - metrics.stageWidth / 2

      if (t < 2.8) {
        // 2.8s Left Hold: rim beam orbits once around pill to meet the pen at leftTopEdgeDeg
        const leftIdleProgress = clamp01(t / 2.8)
        const span = 360 + (leftTopEdgeDeg - leftBotEdgeDeg)
        syncedBeamDeg = (leftBotEdgeDeg + leftIdleProgress * span) % 360
      } else if (t < 3.9) {
        // Forward Sweep: ride directly above the pen along the TOP rim
        const raw = Math.atan2(dx, halfH) * RAD_TO_DEG
        syncedBeamDeg = raw < 0 ? 360 + raw : raw
      } else if (t < 6.7) {
        // 2.8s Right Hold (exact mirror of Left Hold): rim beam orbits once to meet the pen at rightBotEdgeDeg
        const rightIdleProgress = clamp01((t - 3.9) / 2.8)
        const span = 360 + (rightBotEdgeDeg - rightTopEdgeDeg)
        syncedBeamDeg = (rightTopEdgeDeg + rightIdleProgress * span) % 360
      } else {
        // Return Sweep: ride directly below the pen along the BOTTOM rim
        const raw = Math.atan2(dx, -halfH) * RAD_TO_DEG
        syncedBeamDeg = raw < 0 ? 360 + raw : raw
      }

      const idleHoverDeg = (lastBeamDeg + dt * 95) % 360
      const targetBeamDeg = hoveredRef.current ? idleHoverDeg : syncedBeamDeg
      lastBeamDeg = targetBeamDeg

      if (beamRotorRef.current) {
        const isActiveSweep = dir !== 0 && !hoveredRef.current
        beamRotorRef.current.style.transform = `translate(-50%, -50%) rotate(${targetBeamDeg.toFixed(2)}deg)`
        beamRotorRef.current.style.opacity = isActiveSweep ? '1' : '0.82'
      }

      raf = requestAnimationFrame(loop)
    }

    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [])

  return (
    <div className={`${styles.wrap} ${className || ''}`}>
      <span
        ref={badgeRef}
        className={styles.designerBadge}
        onMouseEnter={() => {
          hoveredRef.current = true
        }}
        onMouseLeave={() => {
          hoveredRef.current = false
        }}
      >
        <span className={styles.pillBeam} aria-hidden="true">
          <span ref={beamRotorRef} className={styles.pillBeamRotor} />
        </span>

        <span ref={stageRef} className={styles.stage}>
          <span ref={crestRef} className={styles.crest} aria-hidden="true">
            <svg className={styles.crestSvg} viewBox="0 0 24 24" fill="none">
              <circle
                className={styles.crestRing}
                cx="12"
                cy="12"
                r="9.5"
                stroke="currentColor"
                strokeOpacity="0.28"
                strokeWidth="1"
                strokeDasharray="3 2.5"
              />
              <path
                className={styles.crestArc}
                d="M12 2.5A9.5 9.5 0 0 1 21.5 12"
                stroke="#993d31"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <g ref={nibGroupRef} className={styles.nibGroup}>
                <path
                  className={styles.crestNib}
                  d="M8.5 15.5L9.4 12.1L14.3 7.2C14.9 6.6 15.9 6.6 16.5 7.2C17.1 7.8 17.1 8.8 16.5 9.4L11.6 14.3L8.5 15.5Z"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  strokeLinejoin="round"
                />
                <circle
                  className={styles.crestDot}
                  cx="7.6"
                  cy="16.4"
                  r="1.3"
                  fill="#993d31"
                />
              </g>
            </svg>
          </span>

          <span className={styles.textWrap}>
            {/* Original palette copy (visible at rest and restored on pen return) */}
            <span ref={textBaseRef} className={styles.contentStage}>
              <span className={styles.designerText}>Designed and Developed by</span>
              <a
                href="https://faizzanportfolio.netlify.app/"
                target="_blank"
                rel="noopener noreferrer"
                className={styles.designerLink}
              >
                Faizan Khan
              </a>
              <span
                className={styles.testerSecret}
                title="Tested with care by Aien"
                aria-label="Tested with care by Aien"
              >
                <span className={styles.testerDot}>·</span>
                <span className={styles.testerName}>
                  Tested with care by{' '}
                  <a
                    href="https://www.linkedin.com/in/syeda-mehnaz-8a1252392?utm_source=share_via&utm_content=profilec"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.designerLink}
                  >
                    Aien
                  </a>
                </span>
              </span>
            </span>

            {/* High-contrast Paper <-> Ink inversion ribbon revealed strictly behind the moving pen */}
            <span ref={textInkRef} className={styles.contentInk} aria-hidden="true">
              <span className={styles.designerTextInk}>Designed and Developed by</span>
              <span className={styles.designerLinkInk}>Faizan Khan</span>
              <span className={styles.testerSecretInk}>
                <span className={styles.testerDot}>·</span>
                <span className={styles.testerNameInk}>
                  Tested with care by <span className={styles.designerLinkInk}>Aien</span>
                </span>
              </span>
            </span>
          </span>
        </span>
      </span>
    </div>
  )
}
