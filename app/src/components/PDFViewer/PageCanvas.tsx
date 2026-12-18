import { useEffect, useRef, useCallback, useState } from 'react'
import { renderPage } from '../../lib/pdfEngine'
import { renderEnginePage } from '../../lib/editEngine/editEngine'
import type { PageSize } from '../../lib/pdfEngine'
import { TextLayer, type SpanMatch } from './TextLayer'
import { EditLayer } from './EditLayer'
import { TableLayer, type TableSelection, type BasketEntry } from './TableLayer'
import { useEditStore } from '../../lib/editStore'
import { useAIStore } from '../../lib/aiStore'
import { useAnnotationStore } from '../../lib/annotationStore'
import { OCRCorrectionLayer } from '../AI/OCRCorrectionLayer'
import { AnnotationLayer } from './AnnotationLayer'
import { OverlayLayer } from './OverlayLayer'
import { FormLayer } from './FormLayer'
import { TranslationOverlay } from './TranslationOverlay'
import type { TranslationBlock, TranslationMeta } from '../../lib/translator'
import styles from './PageCanvas.module.css'

interface Props {
  docId:          string
  bytes:          Uint8Array
  password?:      string | null
  pageIndex:      number
  pageSize:       PageSize
  zoom:           number        // controls CSS container dimensions
  renderScale:    number        // actual pixel scale (debounced from zoom)
  ptToPx:         number        // 96/72
  matches?:       SpanMatch[]   // find-in-page matches for this page
  tableMode?:          boolean
  tableSelection:      TableSelection | null
  onTableSelect:       (sel: TableSelection | null) => void
  tableBasket:         BasketEntry[]
  onTableBasketToggle: (entry: BasketEntry, append: boolean) => void
  translationBlocks?:  TranslationBlock[]
  translationMeta?:    TranslationMeta
}

export function PageCanvas({
  docId, bytes, password, pageIndex, pageSize, zoom, renderScale, ptToPx, matches,
  tableMode, tableSelection, onTableSelect, tableBasket, onTableBasketToggle,
  translationBlocks, translationMeta,
}: Props) {
  const canvasRef    = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const cancelRef    = useRef<(() => void) | null>(null)
  const renderedAt   = useRef<number>(-1)
  const visible      = useRef(false)
  const [isVisible, setIsVisible] = useState(false)
  const { editMode, engineReady, engineRevision, editingEngineLineId, editingEngineRunIndices } = useEditStore()
  const { aiMode }     = useAIStore()
  const { activeTool } = useAnnotationStore()

  const cssW = Math.round(pageSize.width  * zoom * ptToPx)
  const cssH = Math.round(pageSize.height * zoom * ptToPx)

  // Keep latest renderScale accessible inside the IO callback (avoids re-creating the observer)
  const renderScaleRef = useRef(renderScale)
  useEffect(() => { renderScaleRef.current = renderScale }, [renderScale])

  const doRender = useCallback(() => {
    const scale = renderScaleRef.current
    if (!visible.current) return
    cancelRef.current?.()

    if (editMode && engineReady) {
      // Pass editingEngineLineId so the worker temporarily hides that line's
      // original text objects — the transparent textarea sits in their place,
      // making it feel like you are editing the PDF directly (Sejda approach).
      renderEnginePage(pageIndex, scale, editingEngineLineId ?? undefined, editingEngineRunIndices ?? undefined)
        .then(bitmap => {
          const canvas = canvasRef.current
          if (!canvas) { bitmap.close(); return }
          canvas.width = bitmap.width
          canvas.height = bitmap.height
          const ctx = canvas.getContext('2d')
          if (ctx) { ctx.drawImage(bitmap, 0, 0) }
          bitmap.close()
          renderedAt.current = scale
        })
        .catch(() => {})
      return
    }

    if (renderedAt.current === scale) return
    const { promise, cancel } = renderPage(docId, pageIndex, scale)
    cancelRef.current = cancel
    promise.then(bitmap => {
      const canvas = canvasRef.current
      if (!canvas) { bitmap.close(); return }
      canvas.width  = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (ctx) { ctx.drawImage(bitmap, 0, 0) }
      bitmap.close()
      renderedAt.current = scale
    }).catch(() => {/* cancelled or worker error — already handled by engine */})
  }, [docId, pageIndex, editMode, engineReady, editingEngineLineId, editingEngineRunIndices])

  // Keep latest render callback in a ref so IntersectionObserver doesn't disconnect/flicker on state changes
  const doRenderRef = useRef(doRender)
  useEffect(() => { doRenderRef.current = doRender }, [doRender])

  // Re-render when scale, editMode or engineRevision changes and page is already visible
  useEffect(() => {
    if (visible.current) doRender()
  }, [renderScale, editMode, engineReady, engineRevision, editingEngineLineId, editingEngineRunIndices, doRender])

  // Virtualization: render when in viewport ±600px, release when far away
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        visible.current = true
        setIsVisible(true)
        doRenderRef.current()
      } else {
        visible.current = false
        setIsVisible(false)
        cancelRef.current?.()
        cancelRef.current = null
        const canvas = canvasRef.current
        if (canvas && canvas.width > 0) {
          canvas.width  = 0   // releases canvas backing store
          canvas.height = 0
          renderedAt.current = -1
        }
      }
    }, { rootMargin: '600px 0px', threshold: 0 })

    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  // Cancel in-flight render on unmount
  useEffect(() => () => { cancelRef.current?.() }, [])

  return (
    <div
      ref={containerRef}
      className={styles.wrapper}
      data-page={pageIndex}
      style={{ width: cssW, height: cssH }}
      aria-label={`Page ${pageIndex + 1}`}
    >
      <canvas
        ref={canvasRef}
        className={styles.canvas}
        role="img"
        aria-label={`Page ${pageIndex + 1}`}
      />
      {editMode ? (
        <EditLayer
          key={`${docId}-${pageIndex}`}
          docId={docId}
          bytes={bytes}
          password={password}
          pageIndex={pageIndex}
          zoom={zoom}
          ptToPx={ptToPx}
          active={isVisible}
        />
      ) : (
        <TextLayer
          docId={docId}
          bytes={bytes}
          pageIndex={pageIndex}
          zoom={zoom}
          ptToPx={ptToPx}
          active={isVisible}
          matches={matches}
        />
      )}
      {tableMode && (
        <TableLayer
          docId={docId}
          bytes={bytes}
          pageIndex={pageIndex}
          zoom={zoom}
          ptToPx={ptToPx}
          active={isVisible}
          selection={tableSelection}
          onSelect={onTableSelect}
          basket={tableBasket}
          onBasketToggle={onTableBasketToggle}
        />
      )}
      {aiMode === 'ocr' && isVisible && (
        <OCRCorrectionLayer
          docId={docId}
          pageIndex={pageIndex}
          zoom={zoom}
          ptToPx={ptToPx}
        />
      )}
      <AnnotationLayer
        pageIndex={pageIndex}
        scale={zoom * ptToPx}
        active={isVisible && !!activeTool}
      />
      <FormLayer
        pageIndex={pageIndex}
        scale={zoom * ptToPx}
      />
      <OverlayLayer
        pageIndex={pageIndex}
        pageWidth={pageSize.width}
        pageHeight={pageSize.height}
        scale={zoom * ptToPx}
      />
      {translationBlocks && translationMeta && (
        <TranslationOverlay
          blocks={translationBlocks}
          meta={translationMeta}
          cssWidth={cssW}
          cssHeight={cssH}
        />
      )}
    </div>
  )
}
