import { useEffect, useRef, useState } from 'react'
import styles from './ImagePreviewPanel.module.css'

export interface PreviewImageItem {
  name: string
  url: string
  meta?: string
}

interface Props {
  items: PreviewImageItem[]
  activeIndex?: number
  onIndexChange?: (index: number) => void
}

const ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 250, 300] as const

export function ImagePreviewPanel({ items, activeIndex, onIndexChange }: Props) {
  const [internalIndex, setInternalIndex] = useState(0)
  const [zoom, setZoom] = useState(100)
  const [rotation, setRotation] = useState(0)
  const [lightbox, setLightbox] = useState(false)
  const [natural, setNatural] = useState<{ w: number; h: number }>({ w: 600, h: 600 })
  const [viewportW, setViewportW] = useState(760)

  const viewportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const update = () => {
      if (el.clientWidth > 0) setViewportW(el.clientWidth)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  if (items.length === 0) return null

  const rawIdx = activeIndex ?? internalIndex
  const idx = Math.max(0, Math.min(items.length - 1, rawIdx))
  const current = items[idx]

  const setIdx = (next: number) => {
    const clamped = Math.max(0, Math.min(items.length - 1, next))
    if (onIndexChange) onIndexChange(clamped)
    else setInternalIndex(clamped)
  }

  const zoomOut = () => {
    const prev = [...ZOOM_STEPS].reverse().find(z => z < zoom) ?? ZOOM_STEPS[0]
    setZoom(prev)
  }

  const zoomIn = () => {
    const next = ZOOM_STEPS.find(z => z > zoom) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
    setZoom(next)
  }

  const resetView = () => {
    setZoom(100)
    setRotation(0)
  }

  // Compute fitted 100% baseline dimensions so 125%..300% ALWAYS grow noticeably
  const maxFitW = Math.max(240, viewportW - 28)
  const maxFitH = 500
  const fitScale = Math.min(maxFitW / natural.w, maxFitH / natural.h)
  const baseW = natural.w * fitScale
  const baseH = natural.h * fitScale
  const dispW = Math.round(baseW * (zoom / 100))
  const dispH = Math.round(baseH * (zoom / 100))

  const lbFitScale = Math.min(
    (typeof window !== 'undefined' ? window.innerWidth * 0.85 : 900) / natural.w,
    (typeof window !== 'undefined' ? window.innerHeight * 0.78 : 700) / natural.h,
  )
  const lbW = Math.round(natural.w * lbFitScale * (zoom / 100))
  const lbH = Math.round(natural.h * lbFitScale * (zoom / 100))

  return (
    <div className={styles.container}>
      {/* Top Toolbar */}
      <div className={styles.toolbar}>
        {items.length > 1 ? (
          <div className={styles.toolGroup} aria-label="Image navigation">
            <button
              type="button"
              className={styles.toolBtn}
              disabled={idx <= 0}
              onClick={() => setIdx(idx - 1)}
              title="Previous image"
            >
              ← Prev
            </button>
            <span className={styles.countLabel}>
              {idx + 1} of {items.length}
            </span>
            <button
              type="button"
              className={styles.toolBtn}
              disabled={idx >= items.length - 1}
              onClick={() => setIdx(idx + 1)}
              title="Next image"
            >
              Next →
            </button>
          </div>
        ) : (
          <div className={styles.nameMeta}>
            <span className={styles.nameText} title={current.name}>{current.name}</span>
            {current.meta && <span className={styles.metaText}>{current.meta}</span>}
          </div>
        )}

        <div className={styles.toolGroup} aria-label="Zoom controls">
          <button
            type="button"
            className={styles.toolBtn}
            disabled={zoom <= ZOOM_STEPS[0]}
            onClick={zoomOut}
            title="Zoom out"
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            className={styles.zoomValueBtn}
            onClick={resetView}
            title="Reset zoom & rotation"
          >
            {zoom}%
          </button>
          <button
            type="button"
            className={styles.toolBtn}
            disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
            onClick={zoomIn}
            title="Zoom in"
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className={styles.toolBtn}
            onClick={() => setRotation(r => (r + 90) % 360)}
            title="Rotate preview 90°"
            aria-label="Rotate preview"
          >
            ↻
          </button>
          <button
            type="button"
            className={styles.toolBtn}
            onClick={() => setLightbox(true)}
            title="Full-screen preview"
            aria-label="Full-screen preview"
          >
            ⛶ Expand
          </button>
        </div>
      </div>

      {/* Scrollable Image Viewport */}
      <div ref={viewportRef} className={styles.viewport}>
        <img
          src={current.url}
          alt={current.name}
          className={styles.img}
          onLoad={e => {
            const nw = e.currentTarget.naturalWidth
            const nh = e.currentTarget.naturalHeight
            if (nw > 0 && nh > 0) setNatural({ w: nw, h: nh })
          }}
          style={{
            width: `${dispW}px`,
            height: `${dispH}px`,
            maxWidth: 'none',
            maxHeight: 'none',
            ...(rotation !== 0 ? { transform: `rotate(${rotation}deg)` } : {}),
          }}
          onClick={() => setLightbox(true)}
          title="Click to view full size"
        />
      </div>

      {/* Thumbnail Strip for multiple images */}
      {items.length > 1 && (
        <div className={styles.thumbStrip}>
          {items.map((item, i) => (
            <button
              key={`${item.name}-${i}`}
              type="button"
              className={`${styles.thumbItem} ${i === idx ? styles.thumbItemActive : ''}`}
              onClick={() => setIdx(i)}
              title={item.name}
            >
              <img src={item.url} alt={item.name} className={styles.thumbImg} />
              <span className={styles.thumbIndex}>{i + 1}</span>
            </button>
          ))}
        </div>
      )}

      {/* Lightbox Modal */}
      {lightbox && (
        <div className={styles.lightbox} onClick={() => setLightbox(false)}>
          <div className={styles.lightboxContent} onClick={e => e.stopPropagation()}>
            <div className={styles.lightboxScroll}>
              <img
                src={current.url}
                alt={current.name}
                className={styles.lightboxImg}
                style={{
                  width: `${lbW}px`,
                  height: `${lbH}px`,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  ...(rotation !== 0 ? { transform: `rotate(${rotation}deg)` } : {}),
                }}
              />
            </div>
            <button className={styles.lightboxClose} onClick={() => setLightbox(false)} aria-label="Close preview">
              ✕
            </button>
            <div className={styles.lightboxPagination}>
              {items.length > 1 && (
                <>
                  <button
                    type="button"
                    className={styles.toolBtn}
                    disabled={idx <= 0}
                    onClick={() => setIdx(idx - 1)}
                  >
                    ← Prev
                  </button>
                  <span className={styles.lightboxPageLabel}>
                    {idx + 1} of {items.length}
                  </span>
                  <button
                    type="button"
                    className={styles.toolBtn}
                    disabled={idx >= items.length - 1}
                    onClick={() => setIdx(idx + 1)}
                  >
                    Next →
                  </button>
                  <span className={styles.lightboxSep} />
                </>
              )}
              <button type="button" className={styles.toolBtn} disabled={zoom <= ZOOM_STEPS[0]} onClick={zoomOut}>−</button>
              <button type="button" className={styles.toolBtn} onClick={resetView}>{zoom}%</button>
              <button type="button" className={styles.toolBtn} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={zoomIn}>+</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
