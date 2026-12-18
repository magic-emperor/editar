import { useEffect, useMemo, useRef, useState } from 'react'
import { openDocument, closeDocument, renderPage } from '../../lib/pdfEngine'
import { loadPageTextLayer, getCachedTextLayer, clearTextLayerCache } from '../../lib/textLayer'
import { TextLayer, type SpanMatch } from '../PDFViewer/TextLayer'
import styles from './PdfResultPreview.module.css'

interface Props {
  bytes: Uint8Array
  fileName?: string
}

const ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 250, 300] as const

export function PdfResultPreview({ bytes, fileName }: Props) {
  const [docId,     setDocId]     = useState<string | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageInput, setPageInput] = useState('1')
  const [zoom,      setZoom]      = useState(100)
  const [rotation,  setRotation]  = useState(0)
  const [imgUrl,    setImgUrl]    = useState<string | null>(null)
  const [pagePt,    setPagePt]    = useState<{ w: number; h: number } | null>(null)
  const [viewportW, setViewportW] = useState(760)
  const [loading,   setLoading]   = useState(true)
  const [error,     setError]     = useState<string | null>(null)
  const [lightbox,  setLightbox]  = useState(false)
  const [query,     setQuery]     = useState('')
  const [scanned,   setScanned]   = useState(0)
  const [activeHit, setActiveHit] = useState(0)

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

  // 1. Open document in PDFium worker
  useEffect(() => {
    let cancelled = false
    let openedId: string | null = null

    openDocument(bytes)
      .then(({ docId: id, pageCount: count, pageSizes }) => {
        if (cancelled) {
          closeDocument(id).catch(() => {})
          return
        }
        openedId = id
        setDocId(id)
        setPageCount(count)
        setPageIndex(0)
        setPageInput('1')
        if (pageSizes[0]) setPagePt({ w: pageSizes[0].width, h: pageSizes[0].height })
        setError(null)
      })
      .catch(e => {
        if (!cancelled) {
          setError(String(e).replace(/^Error:\s*/, ''))
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
      if (openedId) {
        clearTextLayerCache(openedId)
        closeDocument(openedId).catch(() => {})
      }
    }
  }, [bytes])

  // Index text across pages when user types a search query in the preview
  useEffect(() => {
    if (!docId || !query.trim() || pageCount === 0) return
    let cancelled = false
    let done = 0
    for (let i = 0; i < pageCount; i++) {
      loadPageTextLayer(docId, bytes, i)
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setScanned(++done)
        })
    }
    return () => { cancelled = true }
  }, [docId, bytes, pageCount, query])

  const allMatches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!docId || !q) return [] as { page: number; item: number; start: number; len: number }[]
    const out: { page: number; item: number; start: number; len: number }[] = []
    for (let p = 0; p < pageCount; p++) {
      const layer = getCachedTextLayer(docId, p)
      if (!layer) continue
      layer.items.forEach((it, itemIdx) => {
        const s = it.str.toLowerCase()
        let pos = s.indexOf(q)
        while (pos !== -1) {
          out.push({ page: p, item: itemIdx, start: pos, len: q.length })
          pos = s.indexOf(q, pos + q.length)
        }
      })
    }
    return out
  }, [docId, pageCount, query, scanned])

  const matchesOnPage = useMemo<SpanMatch[] | undefined>(() => {
    if (allMatches.length === 0) return undefined
    const list: SpanMatch[] = []
    allMatches.forEach((m, idx) => {
      if (m.page === pageIndex) {
        list.push({ item: m.item, start: m.start, len: m.len, active: idx === activeHit })
      }
    })
    return list.length ? list : undefined
  }, [allMatches, pageIndex, activeHit])

  // Compute fitted 100% display dimensions inside the viewport
  const maxFitW = Math.max(240, viewportW - 28)
  const maxFitH = 580
  const natCssW = pagePt ? pagePt.w * (96 / 72) : maxFitW
  const natCssH = pagePt ? pagePt.h * (96 / 72) : maxFitH
  const fitScale = Math.min(maxFitW / natCssW, maxFitH / natCssH)
  const baseW = natCssW * fitScale
  const baseH = natCssH * fitScale

  // 2. Render page sharply whenever docId, pageIndex, zoom, or baseW changes
  useEffect(() => {
    if (!docId) return
    let cancelled = false

    const targetCssW = baseW * (zoom / 100)
    const ptW = pagePt?.w ?? 612
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2)
    const renderScale = Math.min(4, Math.max(1.5, (targetCssW / ptW) * dpr))

    const { promise, cancel } = renderPage(docId, pageIndex, renderScale)
    promise
      .then(bmp => {
        if (cancelled) { bmp.close(); return }
        const canvas = document.createElement('canvas')
        canvas.width  = bmp.width
        canvas.height = bmp.height
        const ctx = canvas.getContext('2d')
        if (ctx) ctx.drawImage(bmp, 0, 0)
        const ptWidth = bmp.width / renderScale
        const ptHeight = bmp.height / renderScale
        bmp.close()
        if (!cancelled) {
          setImgUrl(canvas.toDataURL('image/png'))
          setPagePt({ w: ptWidth, h: ptHeight })
          setLoading(false)
        }
      })
      .catch(err => {
        if (!cancelled) {
          setError(String(err).replace(/^Error:\s*/, ''))
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
      cancel()
    }
  }, [docId, pageIndex, zoom, baseW, pagePt?.w])

  const goToPage = (idx: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, pageCount - 1), idx))
    setLoading(true)
    setPageIndex(clamped)
    setPageInput(String(clamped + 1))
  }

  const commitPageInput = () => {
    const parsed = parseInt(pageInput, 10)
    if (!isNaN(parsed) && parsed >= 1 && parsed <= pageCount) {
      goToPage(parsed - 1)
    } else {
      setPageInput(String(pageIndex + 1))
    }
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

  if (error) {
    return <div className={styles.errorBox}>Preview unavailable: {error}</div>
  }

  const dispW = Math.round(baseW * (zoom / 100))
  const dispH = Math.round(baseH * (zoom / 100))

  const lbBaseScale = Math.min(
    (typeof window !== 'undefined' ? window.innerWidth * 0.85 : 900) / natCssW,
    (typeof window !== 'undefined' ? window.innerHeight * 0.78 : 700) / natCssH,
  )
  const lbW = Math.round(natCssW * lbBaseScale * (zoom / 100))
  const lbH = Math.round(natCssH * lbBaseScale * (zoom / 100))

  return (
    <div className={styles.container}>
      {/* Top Preview Toolbar */}
      <div className={styles.toolbar}>
        {pageCount > 1 ? (
          <div className={styles.toolGroup} aria-label="Page navigation">
            <button
              type="button"
              className={styles.toolBtn}
              disabled={pageIndex <= 0}
              onClick={() => goToPage(0)}
              title="First page"
              aria-label="First page"
            >
              ⟪
            </button>
            <button
              type="button"
              className={styles.toolBtn}
              disabled={pageIndex <= 0}
              onClick={() => goToPage(pageIndex - 1)}
              title="Previous page"
              aria-label="Previous page"
            >
              ← Prev
            </button>
            <span className={styles.pageJump}>
              Page
              <input
                type="text"
                inputMode="numeric"
                className={styles.pageInput}
                value={pageInput}
                onChange={e => setPageInput(e.target.value)}
                onBlur={commitPageInput}
                onKeyDown={e => { if (e.key === 'Enter') commitPageInput() }}
                aria-label="Jump to page number"
              />
              of {pageCount}
            </span>
            <button
              type="button"
              className={styles.toolBtn}
              disabled={pageIndex >= pageCount - 1}
              onClick={() => goToPage(pageIndex + 1)}
              title="Next page"
              aria-label="Next page"
            >
              Next →
            </button>
            <button
              type="button"
              className={styles.toolBtn}
              disabled={pageIndex >= pageCount - 1}
              onClick={() => goToPage(pageCount - 1)}
              title="Last page"
              aria-label="Last page"
            >
              ⟫
            </button>
          </div>
        ) : (
          <div className={styles.pageLabel}>
            {fileName ? fileName : 'PDF Preview'} · Page 1 of 1
          </div>
        )}

        <div className={styles.toolGroup} aria-label="Search preview">
          <input
            type="text"
            className={styles.searchInput}
            placeholder="Search (Enter = next)…"
            value={query}
            onChange={e => { setQuery(e.target.value); setActiveHit(0) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && allMatches.length > 0) {
                e.preventDefault()
                const next = e.shiftKey
                  ? (activeHit - 1 + allMatches.length) % allMatches.length
                  : (activeHit + 1) % allMatches.length
                setActiveHit(next)
                if (allMatches[next].page !== pageIndex) goToPage(allMatches[next].page)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setQuery('')
                setActiveHit(0)
              }
            }}
            aria-label="Search text in preview"
          />
          {query.trim() !== '' && (
            <>
              <span className={styles.searchCount}>
                {allMatches.length === 0 ? '0 hits' : `${Math.min(activeHit + 1, allMatches.length)}/${allMatches.length}`}
              </span>
              <button
                type="button"
                className={styles.toolBtn}
                disabled={allMatches.length === 0}
                onClick={() => {
                  const next = (activeHit - 1 + allMatches.length) % allMatches.length
                  setActiveHit(next)
                  if (allMatches[next].page !== pageIndex) goToPage(allMatches[next].page)
                }}
                title="Previous match"
              >↑</button>
              <button
                type="button"
                className={styles.toolBtn}
                disabled={allMatches.length === 0}
                onClick={() => {
                  const next = (activeHit + 1) % allMatches.length
                  setActiveHit(next)
                  if (allMatches[next].page !== pageIndex) goToPage(allMatches[next].page)
                }}
                title="Next match"
              >↓</button>
            </>
          )}
        </div>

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
            disabled={!imgUrl}
            title="Full-screen preview"
            aria-label="Full-screen preview"
          >
            ⛶ Expand
          </button>
        </div>
      </div>

      {/* Scrollable Page Viewport */}
      <div ref={viewportRef} className={styles.viewport}>
        {loading && !imgUrl && (
          <div className={styles.loadingBox}>
            <div className={styles.spinner} />
            <span>Rendering preview…</span>
          </div>
        )}

        {imgUrl && docId && (
          <div
            className={styles.pageStage}
            style={{
              width: `${dispW}px`,
              height: `${dispH}px`,
              ...(rotation !== 0 ? { transform: `rotate(${rotation}deg)` } : {}),
            }}
          >
            <img
              src={imgUrl}
              alt={fileName ? `${fileName} page ${pageIndex + 1}` : `Page ${pageIndex + 1}`}
              className={styles.pdfPageImg}
              style={{
                width: `${dispW}px`,
                height: `${dispH}px`,
                maxWidth: 'none',
                maxHeight: 'none',
              }}
            />
            {rotation === 0 && (
              <TextLayer
                docId={docId}
                bytes={bytes}
                pageIndex={pageIndex}
                zoom={dispW / Math.max(1, natCssW)}
                ptToPx={96 / 72}
                active
                matches={matchesOnPage}
              />
            )}
          </div>
        )}
      </div>

      {/* Bottom Quick Page Bar (for multi-page docs) */}
      {pageCount > 1 && (
        <div className={styles.pagination}>
          <button
            type="button"
            className={styles.pageBtn}
            disabled={pageIndex <= 0}
            onClick={() => goToPage(pageIndex - 1)}
          >
            ← Prev
          </button>
          <span className={styles.pageLabel}>
            Page {pageIndex + 1} of {pageCount}
          </span>
          <button
            type="button"
            className={styles.pageBtn}
            disabled={pageIndex >= pageCount - 1}
            onClick={() => goToPage(pageIndex + 1)}
          >
            Next →
          </button>
        </div>
      )}

      {/* Lightbox Modal */}
      {lightbox && imgUrl && (
        <div className={styles.lightbox} onClick={() => setLightbox(false)}>
          <div className={styles.lightboxContent} onClick={e => e.stopPropagation()}>
            <div className={styles.lightboxScroll}>
              <img
                src={imgUrl}
                className={styles.lightboxImg}
                style={{
                  width: `${lbW}px`,
                  height: `${lbH}px`,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  ...(rotation !== 0 ? { transform: `rotate(${rotation}deg)` } : {}),
                }}
                alt={fileName ? `${fileName} page ${pageIndex + 1}` : `Page ${pageIndex + 1}`}
              />
            </div>
            <button className={styles.lightboxClose} onClick={() => setLightbox(false)} aria-label="Close preview">
              ✕
            </button>
            <div className={styles.lightboxPagination}>
              {pageCount > 1 && (
                <>
                  <button
                    type="button"
                    className={styles.pageBtn}
                    disabled={pageIndex <= 0}
                    onClick={() => goToPage(pageIndex - 1)}
                  >
                    ← Prev
                  </button>
                  <span className={styles.lightboxPageLabel}>
                    Page {pageIndex + 1} of {pageCount}
                  </span>
                  <button
                    type="button"
                    className={styles.pageBtn}
                    disabled={pageIndex >= pageCount - 1}
                    onClick={() => goToPage(pageIndex + 1)}
                  >
                    Next →
                  </button>
                  <span className={styles.lightboxSep} />
                </>
              )}
              <button type="button" className={styles.pageBtn} disabled={zoom <= ZOOM_STEPS[0]} onClick={zoomOut}>−</button>
              <button type="button" className={styles.pageBtn} onClick={resetView}>{zoom}%</button>
              <button type="button" className={styles.pageBtn} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={zoomIn}>+</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
