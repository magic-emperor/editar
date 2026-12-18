import { useEffect, useRef, useState } from 'react'
import { renderPage } from '../../lib/pdfEngine'
import type { PageSize } from '../../lib/pdfEngine'
import type { AffectedPages } from '../../lib/fileStore'
import { THUMB_SCALE } from '../../lib/constants'
import styles from './ThumbnailStrip.module.css'

interface ThumbnailProps {
  docId:       string
  pageIndex:   number
  totalPages:  number
  pageSize:    PageSize
  active:      boolean
  marker:      'remove' | 'extract' | undefined
  onClick:     () => void
  onRotate?:   (index: number) => void
  onDuplicate?:(index: number) => void
  onDelete?:   (index: number) => void
  onMove?:     (from: number, to: number) => void
}

function Thumbnail({
  docId, pageIndex, totalPages, pageSize, active, marker, onClick,
  onRotate, onDuplicate, onDelete, onMove,
}: ThumbnailProps) {
  const canvasRef    = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLButtonElement>(null)
  const rendered     = useRef(false)
  const cancelRef    = useRef<(() => void) | null>(null)

  const thumbH = Math.round(pageSize.height * THUMB_SCALE)

  useEffect(() => {
    rendered.current = false
  }, [docId])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // Render once when first visible — thumbnails are kept for the session
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || rendered.current) return
      rendered.current = true
      observer.disconnect()

      const { promise, cancel } = renderPage(docId, pageIndex, THUMB_SCALE)
      cancelRef.current = cancel
      promise.then(bitmap => {
        const canvas = canvasRef.current
        if (!canvas) { bitmap.close(); return }
        canvas.width  = bitmap.width
        canvas.height = bitmap.height
        const ctx = canvas.getContext('2d')
        if (ctx) ctx.drawImage(bitmap, 0, 0)
        bitmap.close()
      }).catch(() => {})
    }, { rootMargin: '300px 0px' })

    observer.observe(container)
    return () => { observer.disconnect(); cancelRef.current?.() }
  }, [docId, pageIndex])

  const itemClass = [
    styles.item,
    active  ? styles.active        : '',
    marker === 'remove'  ? styles.markedRemove  : '',
    marker === 'extract' ? styles.markedExtract : '',
  ].filter(Boolean).join(' ')

  const hasPageActions = Boolean(onRotate || onDuplicate || onDelete || onMove)

  return (
    <div className={styles.thumbRow}>
      <button
        ref={containerRef}
        className={itemClass}
        onClick={onClick}
        aria-label={`Go to page ${pageIndex + 1}`}
        aria-current={active ? 'page' : undefined}
      >
        <div className={styles.canvasWrapper} style={{ height: thumbH }}>
          <canvas ref={canvasRef} className={styles.canvas} aria-hidden />
          {marker && (
            <span className={marker === 'remove' ? styles.badgeRemove : styles.badgeExtract}
                  aria-hidden>
              {marker === 'remove' ? '✕' : '✓'}
            </span>
          )}
        </div>
        <span className={styles.label}>{pageIndex + 1}</span>
      </button>

      {hasPageActions && (
        <div className={styles.thumbActions} onClick={e => e.stopPropagation()}>
          {onRotate && (
            <button type="button" className={styles.actBtn} onClick={() => onRotate(pageIndex)} title="Rotate page 90°">↻</button>
          )}
          {onDuplicate && (
            <button type="button" className={styles.actBtn} onClick={() => onDuplicate(pageIndex)} title="Duplicate page">+</button>
          )}
          {onMove && pageIndex > 0 && (
            <button type="button" className={styles.actBtn} onClick={() => onMove(pageIndex, pageIndex - 1)} title="Move page up">↑</button>
          )}
          {onMove && pageIndex < totalPages - 1 && (
            <button type="button" className={styles.actBtn} onClick={() => onMove(pageIndex, pageIndex + 1)} title="Move page down">↓</button>
          )}
          {onDelete && totalPages > 1 && (
            <button type="button" className={`${styles.actBtn} ${styles.actDel}`} onClick={() => onDelete(pageIndex)} title="Delete page">×</button>
          )}
        </div>
      )}
    </div>
  )
}

interface StripProps {
  docId:         string
  pageSizes:     PageSize[]
  currentPage:   number
  onPageClick:   (index: number) => void
  affectedPages: AffectedPages | null
  onRefresh?:    () => void
  onRotatePage?:    (index: number) => void
  onDuplicatePage?: (index: number) => void
  onDeletePage?:    (index: number) => void
  onMovePage?:      (from: number, to: number) => void
}

export function ThumbnailStrip({
  docId, pageSizes, currentPage, onPageClick, affectedPages, onRefresh,
  onRotatePage, onDuplicatePage, onDeletePage, onMovePage,
}: StripProps) {
  const [refreshKey, setRefreshKey] = useState(0)

  const handleRefresh = () => {
    setRefreshKey(k => k + 1)
    onRefresh?.()
  }

  return (
    <aside className={styles.strip} aria-label="Page thumbnails">
      <div className={styles.stripHeader}>
        <span className={styles.stripTitle}>Pages ({pageSizes.length})</span>
        <button className={styles.refreshBtn} onClick={handleRefresh} title="Refresh pages">↻</button>
      </div>
      {pageSizes.map((size, i) => {
        const isAffected = affectedPages?.indices.includes(i) ?? false
        return (
          <Thumbnail
            key={`${docId}-v${refreshKey}-p${i}`}
            docId={docId}
            pageIndex={i}
            totalPages={pageSizes.length}
            pageSize={size}
            active={i === currentPage}
            marker={isAffected ? affectedPages!.marker : undefined}
            onClick={() => onPageClick(i)}
            onRotate={onRotatePage}
            onDuplicate={onDuplicatePage}
            onDelete={onDeletePage}
            onMove={onMovePage}
          />
        )
      })}
    </aside>
  )
}
