import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
// XLSX — only used by the disabled table-export handlers below; re-import when re-enabled
// import * as XLSX from 'xlsx'
import { useFileStore } from '../../lib/fileStore'
import { openDocument, closeDocument } from '../../lib/pdfEngine'
import { closeEditSession } from '../../lib/editEngine/editEngine'
import { registerDocPassword } from '../../lib/textExtract'
import { clearFontCache } from '../../lib/intellifont'
import { setOcrLanguage, getOcrLanguage } from '../../lib/ocr'
import { OCR_LANGUAGES } from '../../lib/constants'
import { rotateSinglePage, duplicateSinglePage, deleteSinglePage, moveSinglePage } from '../../lib/pageActions'
import type { PageSize } from '../../lib/pdfEngine'
import { DEFAULT_ZOOM, ZOOM_STEPS, BASE_RENDER_SCALE } from '../../lib/constants'
import { useEditStore } from '../../lib/editStore'
import { classifyFamily } from '../../lib/fontClassify'
import { useAIStore } from '../../lib/aiStore'
import {
  loadPageTextLayer,
  getCachedTextLayer,
  clearTextLayerCache,
} from '../../lib/textLayer'
import { clearTableCache } from '../../lib/tableCache'
// loadPageTables — only used by the disabled table-export handlers below; re-import when re-enabled
// import { loadPageTables } from '../../lib/tableCache'
import { PageCanvas } from './PageCanvas'
import { ThumbnailStrip } from './ThumbnailStrip'
import { SearchBar } from './SearchBar'
import { TableToolbar } from './TableToolbar'
import { AIPanel } from '../AI/AIPanel'
import { AIConsent } from '../AI/AIConsent'
import { AISettings } from '../AI/AISettings'
import { AnnotationPanel } from '../Annotations/AnnotationPanel'
import { useAnnotationStore } from '../../lib/annotationStore'
import { useOverlayStore } from '../../lib/overlayStore'
import { useFormStore } from '../../lib/formStore'
import { TranslatePanel as _TranslatePanel } from './TranslatePanel'
import type { TranslationBlock, TranslationMeta } from '../../lib/translator'
import type { SpanMatch } from './TextLayer'
import type { TableSelection, BasketEntry } from './TableLayer'
import styles from './PDFViewer.module.css'

interface Match { page: number; item: number; start: number; len: number }

// 1 PDF point = 96/72 CSS pixels at 100% zoom
const PT_TO_PX = 96 / 72

// Render at the device's pixel density (capped) so pages stay sharp under OS/browser
// scaling — e.g. Windows 125/150% makes devicePixelRatio 1.25/1.5, and a fixed 1.5×
// render then looks blurry. Multiplying the render scale by DPR matches physical pixels.
const DPR = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2.5)
const RENDER_MUL = BASE_RENDER_SCALE * DPR

export function PDFViewer({ onOpenConvert: _onOpenConvert }: { onOpenConvert: () => void }) {
  const { file, affectedPages, setPageCount, setAffectedPages, setDocId: setStoreDocId, updateBytes } = useFileStore()
  const { reset: resetEdits, addEdit, setEditMode, editMode, commitActiveEdit } = useEditStore()
  const { aiMode: _aiMode, setAiMode, licenseKey, consentedDocs, resetAIState } = useAIStore()
  const { activeTool, setActiveTool, setHighlightColor, highlightColor, loadForDoc, clearAnnotations } = useAnnotationStore()
  const { clearDocOverlays } = useOverlayStore()
  const { fields, flattenOnExport, setFlattenOnExport, loadFields, resetForms } = useFormStore()

  const [docId,       setDocId]       = useState<string | null>(null)
  const [pageSizes,   setPageSizes]   = useState<PageSize[]>([])
  const [zoom,        setZoom]        = useState(DEFAULT_ZOOM)
  const [renderScale, setRenderScale] = useState(DEFAULT_ZOOM * RENDER_MUL)
  const [currentPage, setCurrentPage] = useState(0)
  const [error,       setError]       = useState<string | null>(null)

  // Find-in-page & Find-and-Replace
  const [searchOpen,   setSearchOpen]   = useState(false)
  const [showReplace,  setShowReplace]  = useState(false)
  const [query,        setQuery]        = useState('')
  const [matches,      setMatches]      = useState<Match[]>([])
  const [activeMatch,  setActiveMatch]  = useState(0)
  const [scanned,      setScanned]      = useState(0)   // pages whose text is loaded

  // Table mode
  const [tableMode,      setTableMode]      = useState(false)
  const [tableSelection, setTableSelection] = useState<TableSelection | null>(null)
  const [tableBasket,    setTableBasket]    = useState<BasketEntry[]>([])
  // setExportingAll — only used by the disabled table-export handlers below
  const [_exportingAll,  _setExportingAll]  = useState(false)

  // AI Assist
  const [aiPanelOpen,   setAiPanelOpen]   = useState(false)
  const [showConsent,   setShowConsent]   = useState(false)
  const [showAISettings, setShowAISettings] = useState(false)

  // Translate panel + per-page overlay data (disabled — re-enable with translation server)
  const [_translateOpen,    setTranslateOpen]    = useState(false)
  const [ocrLang, setOcrLang] = useState<string>(getOcrLanguage)
  const [pageTranslations,  setPageTranslations] = useState<
    Record<number, { blocks: TranslationBlock[]; meta: TranslationMeta }>
  >({})

  // OCR language — disabled (see import comment above)
  // const [ocrLang, setOcrLang] = useState(getOcrLanguage)

  // Re-enable when translation server is hosted: pass to TranslatePanel as onPageTranslated
  // const handlePageTranslated = useCallback(
  //   (pageIndex: number, blocks: TranslationBlock[], meta: TranslationMeta) => {
  //     setPageTranslations(prev => ({ ...prev, [pageIndex]: { blocks, meta } }))
  //   },
  //   [],
  // )

  const docConsented = docId ? consentedDocs.has(docId) : false

  // AI ASSIST handler — kept for re-enable; button is commented out in toolbar
  // function handleAIButtonClick() {
  //   if (!licenseKey) { setShowAISettings(true); return }
  //   if (!docConsented) { setShowConsent(true); return }
  //   const next = !aiPanelOpen
  //   setAiPanelOpen(next)
  //   if (!next) setAiMode('off')
  //   else if (aiMode === 'off') setAiMode('ocr')
  //   if (next) { setEditMode(false); setTableMode(false); setTableSelection(null) }
  // }

  const toggleTableBasket = useCallback((entry: BasketEntry, append: boolean) => {
    setTableBasket(prev => {
      const exists = prev.some(
        e => e.pageIndex === entry.pageIndex && e.tableIndex === entry.tableIndex
      )
      if (append) {
        return exists
          ? prev.filter(e => !(e.pageIndex === entry.pageIndex && e.tableIndex === entry.tableIndex))
          : [...prev, entry]
      }
      // Without shift: set basket to just this one (or clear if already sole entry)
      return exists && prev.length === 1 ? [] : [entry]
    })
  }, [])

  // TABLE EXPORT handlers — kept for re-enable; buttons are commented out in toolbar
  // const exportBasketTables = useCallback(async () => {
  //   if (!docId || !file || tableBasket.length === 0) return
  //   setExportingAll(true)
  //   try {
  //     const wb = XLSX.utils.book_new()
  //     for (const entry of tableBasket) {
  //       const tables = await loadPageTables(docId, file.bytes, entry.pageIndex)
  //       const tbl = tables[entry.tableIndex]
  //       if (!tbl) continue
  //       const data = tbl.rows
  //         .filter(row => tbl.colCount <= 1 || row.cells.length > 1)
  //         .map(row => {
  //           const out: string[] = Array(tbl.colCount).fill('')
  //           for (const cell of row.cells) {
  //             if (cell.colIndex < tbl.colCount) out[cell.colIndex] = cell.str
  //           }
  //           return out
  //         })
  //       const ws = XLSX.utils.aoa_to_sheet(data)
  //       XLSX.utils.book_append_sheet(wb, ws, `P${entry.pageIndex + 1}-T${entry.tableIndex + 1}`)
  //     }
  //     XLSX.writeFile(wb, `${file.name.replace(/\.pdf$/i, '')}-selected-tables.xlsx`)
  //   } finally {
  //     setExportingAll(false)
  //   }
  // }, [docId, file, tableBasket])

  // const exportAllTables = useCallback(async () => {
  //   if (!docId || !file) return
  //   setExportingAll(true)
  //   try {
  //     const wb = XLSX.utils.book_new()
  //     let sheetCount = 0
  //     for (let p = 0; p < pageSizes.length; p++) {
  //       const tables = await loadPageTables(docId, file.bytes, p)
  //       for (let t = 0; t < tables.length; t++) {
  //         const tbl = tables[t]
  //         const data = tbl.rows.map(row => {
  //           const out: string[] = Array(tbl.colCount).fill('')
  //           for (const cell of row.cells) {
  //             if (cell.colIndex < tbl.colCount) out[cell.colIndex] = cell.str
  //           }
  //           return out
  //         })
  //         const ws = XLSX.utils.aoa_to_sheet(data)
  //         XLSX.utils.book_append_sheet(wb, ws, `P${p + 1}-T${t + 1}`)
  //         sheetCount++
  //       }
  //     }
  //     if (sheetCount === 0) return
  //     const stem = file.name.replace(/\.pdf$/i, '')
  //     XLSX.writeFile(wb, `${stem}-all-tables.xlsx`)
  //   } finally {
  //     setExportingAll(false)
  //   }
  // }, [docId, file, pageSizes.length])

  const scrollRef   = useRef<HTMLDivElement>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastFileNameRef = useRef<string | null>(null)

  // Open document in engine when file changes
  useEffect(() => {
    if (!file) return
    let cancelled = false
    let openedId: string | null = null
    const isNewFile = lastFileNameRef.current !== file.name
    lastFileNameRef.current = file.name
    setError(null)
    resetEdits()   // pending edits don't carry across documents (incl. post-apply reopen)

    openDocument(file.bytes, file.password)
      .then(({ docId, pageSizes }) => {
        if (cancelled) { closeDocument(docId); return }
        registerDocPassword(docId, file.password ?? null)
        loadForDoc(docId)
        loadFields(file.bytes).catch(() => {})
        openedId = docId
        setDocId(docId)
        setStoreDocId(docId)
        setPageSizes(pageSizes)
        if (isNewFile) {
          setCurrentPage(0)
          scrollRef.current?.scrollTo({ top: 0 })
        }
        setPageCount(pageSizes.length)
        setAffectedPages(null)
        setMatches([])
        setScanned(0)
      })
      .catch(() => {
        if (!cancelled) setError('This PDF appears to be damaged and could not be opened.')
      })

    return () => {
      cancelled = true
      if (openedId) {
        closeDocument(openedId)
        closeEditSession().catch(() => {})
        clearTextLayerCache(openedId)
        clearTableCache(openedId)
        clearFontCache()
      }
      setDocId(null)
      setPageSizes([])
      setTableMode(false)
      setTableSelection(null)
      setTableBasket([])
      setAiPanelOpen(false)
      setShowConsent(false)
      setTranslateOpen(false)
      setPageTranslations({})
      resetAIState()
      setActiveTool(null)
      clearAnnotations()
      clearDocOverlays()
      resetForms()
    }
  }, [file])

  // Track visible page from scroll position
  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || pageSizes.length === 0) return

    const onScroll = () => {
      const top = scroll.scrollTop + 80  // bias toward top of viewport
      let best = 0
      let bestDist = Infinity
      scroll.querySelectorAll('[data-page]').forEach(el => {
        const page = parseInt((el as HTMLElement).dataset.page ?? '0', 10)
        const dist = Math.abs((el as HTMLElement).offsetTop - top)
        if (dist < bestDist) { bestDist = dist; best = page }
      })
      setCurrentPage(best)
    }

    scroll.addEventListener('scroll', onScroll, { passive: true })
    return () => scroll.removeEventListener('scroll', onScroll)
  }, [pageSizes.length])

  // Keyboard navigation
  useEffect(() => {
    const scrollToPage = (i: number) => {
      const el = scrollRef.current?.querySelector(`[data-page="${i}"]`) as HTMLElement
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (!docId) return
      if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        e.preventDefault()
        scrollToPage(Math.min(currentPage + 1, pageSizes.length - 1))
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault()
        scrollToPage(Math.max(currentPage - 1, 0))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [docId, currentPage, pageSizes.length])

  // Zoom: CSS re-layout immediately, debounce actual re-render by 150ms (no white flash)
  const handleZoom = useCallback((newZoom: number) => {
    setZoom(newZoom)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => setRenderScale(newZoom * RENDER_MUL), 150)
  }, [])

  const zoomOut = () => {
    const prev = [...ZOOM_STEPS].reverse().find(s => s < zoom) ?? ZOOM_STEPS[0]
    handleZoom(prev)
  }
  const zoomIn = () => {
    const next = ZOOM_STEPS.find(s => s > zoom) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
    handleZoom(next)
  }

  const jumpToPage = useCallback((i: number) => {
    const el = scrollRef.current?.querySelector(`[data-page="${i}"]`) as HTMLElement
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  // ── Find-in-page ──────────────────────────────────────────────────────────

  // Ctrl/Cmd-F opens find; Ctrl/Cmd-H opens find & replace; Escape closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearchOpen(true)
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        setSearchOpen(true)
        setShowReplace(true)
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false)
        setShowReplace(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [searchOpen])

  // When search opens, eagerly load every page's text (native is fast; image-only
  // pages OCR in the background). Matches appear as pages resolve.
  useEffect(() => {
    if (!searchOpen || !docId || !file) return
    let cancelled = false
    let done = 0
    setScanned(0)
    const bytes = file.bytes
    pageSizes.forEach((_, i) => {
      loadPageTextLayer(docId, bytes, i)
        .catch(() => {})
        .finally(() => { if (!cancelled) setScanned(++done) })
    })
    return () => { cancelled = true }
  }, [searchOpen, docId, file, pageSizes.length])

  // Recompute matches when the query changes or more pages finish loading.
  useEffect(() => {
    if (!docId || query.trim() === '') { setMatches([]); setActiveMatch(0); return }
    const q = query.toLowerCase()
    const found: Match[] = []
    for (let p = 0; p < pageSizes.length; p++) {
      const layer = getCachedTextLayer(docId, p)
      if (!layer) continue
      layer.items.forEach((it, item) => {
        const s = it.str.toLowerCase()
        let idx = s.indexOf(q)
        while (idx !== -1) {
          found.push({ page: p, item, start: idx, len: q.length })
          idx = s.indexOf(q, idx + q.length)
        }
      })
    }
    setMatches(found)
    setActiveMatch(0)
  }, [query, scanned, docId, pageSizes.length])

  // Scroll the active match into view.
  useEffect(() => {
    const mt = matches[activeMatch]
    if (!mt) return
    const el = scrollRef.current?.querySelector(`[data-page="${mt.page}"]`) as HTMLElement
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [activeMatch, matches])

  const nextMatch = useCallback(() => {
    setActiveMatch(i => (matches.length ? (i + 1) % matches.length : 0))
  }, [matches.length])
  const prevMatch = useCallback(() => {
    setActiveMatch(i => (matches.length ? (i - 1 + matches.length) % matches.length : 0))
  }, [matches.length])
  const closeSearch = useCallback(() => { setSearchOpen(false); setShowReplace(false); setQuery('') }, [])

  const applyReplaceForMatches = useCallback((subset: Match[], replacement: string): number => {
    if (!docId || subset.length === 0) return 0
    const grouped = new Map<string, { page: number; itemIdx: number; ranges: { start: number; len: number }[] }>()
    for (const mt of subset) {
      const key = `${mt.page}:${mt.item}`
      const g = grouped.get(key) ?? { page: mt.page, itemIdx: mt.item, ranges: [] }
      g.ranges.push({ start: mt.start, len: mt.len })
      grouped.set(key, g)
    }
    let replacedCount = 0
    for (const g of grouped.values()) {
      const cached = getCachedTextLayer(docId, g.page)
      const ti = cached?.items[g.itemIdx]
      if (!ti) continue
      const sorted = [...g.ranges].sort((a, b) => b.start - a.start)
      let nextStr = ti.str
      for (const r of sorted) {
        nextStr = nextStr.slice(0, r.start) + replacement + nextStr.slice(r.start + r.len)
        replacedCount++
      }
      if (nextStr === ti.str) continue
      ti.str = nextStr
      const { family, bold, italic } = classifyFamily(ti.fontName)
      const coverBox = {
        x: Math.max(0, ti.x - 1),
        y: Math.max(0, ti.y - 0.5),
        w: Math.max(8, ti.w + 2),
        h: Math.max(8, ti.h + 1),
      }
      addEdit({
        id: crypto.randomUUID(),
        kind: 'replace',
        page: g.page,
        bbox: { x: ti.x, y: ti.y, w: Math.max(ti.w + ti.h * 1.2, 40), h: Math.max(ti.h * 1.25, 10) },
        coverBox,
        newText: nextStr,
        style: { size: Math.max(6, ti.h), color: [0, 0, 0], bold, italic, family, fontName: ti.fontName },
        bg: [1, 1, 1],
        baselineY: ti.baseline,
      })
    }
    if (replacedCount > 0) setEditMode(true)
    return replacedCount
  }, [docId, addEdit, setEditMode])

  const replaceOne = useCallback((replacement: string) => {
    const mt = matches[activeMatch]
    if (!mt) return
    applyReplaceForMatches([mt], replacement)
    setMatches(prev => prev.filter((_, idx) => idx !== activeMatch))
    setActiveMatch(i => Math.max(0, Math.min(i, matches.length - 2)))
  }, [matches, activeMatch, applyReplaceForMatches])

  const replaceAll = useCallback((replacement: string): number => {
    const count = applyReplaceForMatches(matches, replacement)
    if (count > 0) {
      setMatches([])
      setActiveMatch(0)
    }
    return count
  }, [matches, applyReplaceForMatches])

  const matchesByPage = useMemo(() => {
    const map = new Map<number, SpanMatch[]>()
    matches.forEach((mt, idx) => {
      const arr = map.get(mt.page) ?? []
      arr.push({ item: mt.item, start: mt.start, len: mt.len, active: idx === activeMatch })
      map.set(mt.page, arr)
    })
    return map
  }, [matches, activeMatch])

  if (error) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
        <p style={{ color: 'var(--accent)', fontFamily: 'var(--font-ui)', padding: '2rem' }}>{error}</p>
      </div>
    )
  }

  if (!docId) return null

  const applyPageAction = useCallback(async (fn: (bytes: Uint8Array) => Promise<Uint8Array>) => {
    if (!file) return
    try {
      await commitActiveEdit()
      await closeEditSession().catch(() => {})
      const next = await fn(file.bytes)
      updateBytes(next)
    } catch (err) {
      console.error('Page action failed:', err)
    }
  }, [file, commitActiveEdit, updateBytes])

  return (
    <div className={styles.root}>
      <ThumbnailStrip
        docId={docId}
        pageSizes={pageSizes}
        currentPage={currentPage}
        onPageClick={jumpToPage}
        affectedPages={affectedPages}
        onRotatePage={idx => void applyPageAction(b => rotateSinglePage(b, idx, 90))}
        onDuplicatePage={idx => void applyPageAction(b => duplicateSinglePage(b, idx))}
        onDeletePage={idx => void applyPageAction(b => deleteSinglePage(b, idx))}
        onMovePage={(from, to) => void applyPageAction(b => moveSinglePage(b, from, to))}
      />

      <div className={styles.main}>
        {/* Folio Sub Info Bar (Row 3) */}
        <div className={styles.infoBar} role="toolbar" aria-label="Viewer controls">
          <span className={styles.pageCountInfo}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
            </svg>
            Pages {pageSizes.length} pages
          </span>

          <span className={styles.infoHint}>
            Click any text to edit, or click anywhere to add text.
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {editMode && (
              <select
                className={styles.tableBtn}
                value={ocrLang}
                onChange={e => {
                  const next = e.target.value
                  setOcrLang(next)
                  void setOcrLanguage(next)
                }}
                title="OCR recognition language"
                aria-label="OCR language"
              >
                {OCR_LANGUAGES.map(l => (
                  <option key={l.code} value={l.code}>OCR: {l.label}</option>
                ))}
              </select>
            )}

            {fields.length > 0 && (
              <label
                className={styles.tableBtn}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                title="Bake interactive form inputs permanently into the PDF on Apply / Download"
              >
                <input
                  type="checkbox"
                  checked={flattenOnExport}
                  onChange={e => setFlattenOnExport(e.target.checked)}
                />
                <span>Flatten Form ({fields.length})</span>
              </label>
            )}

            <button
              type="button"
              className={tableMode ? styles.tableBtnActive : styles.tableBtn}
              onClick={() => {
                setTableMode(m => {
                  if (m) setTableSelection(null)
                  return !m
                })
              }}
              title="Detect invoice / document tables and export to Excel or CSV"
            >
              Tables
            </button>

            <button
              type="button"
              className={searchOpen ? styles.tableBtnActive : styles.tableBtn}
              onClick={() => setSearchOpen(o => !o)}
              title="Find & Replace (Ctrl+F / Ctrl+H)"
            >
              Find / Replace
            </button>

            <div className={styles.zoomControls}>
            <button
              className={styles.zoomBtn}
              onClick={zoomOut}
              disabled={zoom <= ZOOM_STEPS[0]}
              aria-label="Zoom out"
            >−</button>
            <span className={styles.zoomLabel} aria-live="polite">
              {Math.round(zoom * 100)}%
            </span>
            <button
              className={styles.zoomBtn}
              onClick={zoomIn}
              disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              aria-label="Zoom in"
            >+</button>
            </div>
          </div>
        </div>

        {searchOpen && (
          <SearchBar
            query={query}
            onQuery={setQuery}
            matchCount={matches.length}
            activeIndex={matches.length ? activeMatch : -1}
            onPrev={prevMatch}
            onNext={nextMatch}
            onClose={closeSearch}
            scanned={scanned}
            total={pageSizes.length}
            showReplace={showReplace}
            onToggleReplace={() => setShowReplace(v => !v)}
            onReplaceOne={replaceOne}
            onReplaceAll={replaceAll}
          />
        )}

        {tableSelection && (
          <TableToolbar
            selection={tableSelection}
            fileName={file?.name ?? 'document.pdf'}
            onDeselect={() => setTableSelection(null)}
            onSelectAll={() => setTableSelection({
              ...tableSelection,
              rowIndices: tableSelection.table.rows.map(r => r.rowIndex),
            })}
            aiEnabled={aiPanelOpen && docConsented}
            onAICleanup={() => { setAiPanelOpen(true); setAiMode('table') }}
          />
        )}

        {showAISettings && (
          <div style={{ position: 'relative' }}>
            <AISettings onClose={() => {
              setShowAISettings(false)
              if (licenseKey) { setShowConsent(true) }
            }} />
          </div>
        )}

        {aiPanelOpen && docConsented && (
          <AIPanel
            docId={docId}
            pageCount={pageSizes.length}
            tableSelection={tableSelection}
            onClose={() => { setAiPanelOpen(false); setAiMode('off') }}
          />
        )}

        {showConsent && file && docId && (
          <AIConsent
            docId={docId}
            fileName={file.name}
            onClose={() => {
              setShowConsent(false)
              if (consentedDocs.has(docId)) { setAiPanelOpen(true); setAiMode('ocr') }
            }}
          />
        )}

        {activeTool && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.4rem 0.75rem', borderBottom: '1px solid var(--hairline)', background: 'var(--paper-card)', flexShrink: 0 }}>
            {(['highlight', 'underline', 'strikethrough', 'note'] as const).map(tool => (
              <button
                key={tool}
                className={activeTool === tool ? styles.tableBtnActive : styles.tableBtn}
                onClick={() => setActiveTool(tool)}
                title={tool.charAt(0).toUpperCase() + tool.slice(1)}
              >
                {tool === 'highlight' ? '▮ Highlight' : tool === 'underline' ? 'U̲ Underline' : tool === 'strikethrough' ? 'S̶ Strike' : '📌 Note'}
              </button>
            ))}
            {activeTool !== 'note' && (
              <input
                type="color"
                value={highlightColor}
                onChange={e => setHighlightColor(e.target.value)}
                title="Annotation color"
                style={{ width: 28, height: 28, padding: 0, border: '1px solid var(--hairline)', borderRadius: 4, cursor: 'pointer' }}
              />
            )}
          </div>
        )}

        {activeTool && (
          <AnnotationPanel
            onScrollToPage={jumpToPage}
            onClose={() => setActiveTool(null)}
          />
        )}

        {/* TRANSLATE PANEL — hidden; re-enable with the button above
        {translateOpen && file && (
          <TranslatePanel
            docId={docId}
            bytes={file.bytes}
            pageCount={pageSizes.length}
            currentPage={currentPage}
            onPageTranslated={handlePageTranslated}
            onClose={() => { setTranslateOpen(false); setPageTranslations({}) }}
          />
        )}
        */}

        <div
          ref={scrollRef}
          className={styles.scroll}
          role="document"
          aria-label={`${file?.name ?? 'PDF document'}, ${pageSizes.length} pages`}
        >
          {pageSizes.map((size, i) => (
            <PageCanvas
              key={`${docId}-${i}`}
              docId={docId}
              bytes={file!.bytes}
              password={file?.password ?? null}
              pageIndex={i}
              pageSize={size}
              zoom={zoom}
              renderScale={renderScale}
              ptToPx={PT_TO_PX}
              matches={matchesByPage.get(i)}
              tableMode={tableMode}
              tableSelection={tableSelection}
              onTableSelect={setTableSelection}
              tableBasket={tableBasket}
              onTableBasketToggle={toggleTableBasket}
              translationBlocks={pageTranslations[i]?.blocks}
              translationMeta={pageTranslations[i]?.meta}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
