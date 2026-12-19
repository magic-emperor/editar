import {
  useState, useCallback, useEffect, useRef,
  type DragEvent, type ChangeEvent,
} from 'react'
import { openDocument, closeDocument, renderPage } from '../../lib/pdfEngine'
import type { PageSize } from '../../lib/pdfEngine'
import { zipFiles } from '../../lib/zip'
import {
  CONVERTERS,
  type ConvertOptions, type ConvertResult, type ImagePdfPageSize,
} from '../../lib/converters/registry'
import { setOcrLanguage, getOcrLanguage } from '../../lib/ocr'
import { OCR_LANGUAGES } from '../../lib/constants'
import { clearTextLayerCache } from '../../lib/textLayer'
import { useFileStore } from '../../lib/fileStore'
import { useLeaveGuard } from '../../lib/useLeaveGuard'
import { dl, fmtSize, previewKind } from '../../lib/resultPreview'
import { PdfResultPreview } from '../common/PdfResultPreview'
import { ImagePreviewPanel } from '../common/ImagePreviewPanel'
import { TextPreviewPanel } from '../common/TextPreviewPanel'
import { EditableFileName } from '../common/EditableFileName'
import { SiteFooter } from '../Footer/SiteFooter'
import { DesignerCredit } from '../common/DesignerCredit'
import { ThemeToggleButton } from '../common/ThemeToggleButton'
import styles from './ToolPage.module.css'

// ── Helpers ───────────────────────────────────────────────────────────────────

const DEFAULT_SERVER = import.meta.env.VITE_API_URL ?? 'http://localhost:5050'

const DPI_OPTIONS  = [
  { label: '150 DPI', value: 150 },
  { label: '200 DPI', value: 200 },
  { label: '300 DPI', value: 300 },
]
const QUALITY_OPTS = [
  { label: 'SD',      value: 0.65 },
  { label: 'HD',      value: 0.82 },
  { label: 'Full HD', value: 0.95 },
]
const RESIZE_OPTS  = [
  { label: 'Original', value: null  as number | null },
  { label: '1920px',   value: 1920 },
  { label: '1280px',   value: 1280 },
  { label: '854px',    value: 854  },
]
const PAGE_SIZE_OPTS: { label: string; value: ImagePdfPageSize }[] = [
  { label: 'Original', value: 'fit' },
  { label: 'A4',       value: 'a4' },
  { label: 'Letter',   value: 'letter' },
]

// ── ToolPage ──────────────────────────────────────────────────────────────────

interface PdfInfo {
  docId:     string
  bytes:     Uint8Array
  name:      string
  pageCount: number
  pageSizes: PageSize[]
}

interface UploadedImage {
  file: File
  url:  string
}

type ServerStatus = 'checking' | 'waking' | 'ok' | 'offline'
const IS_LOCAL_SERVER = /localhost|127\.0\.0\.1/i.test(DEFAULT_SERVER)

export function ToolPage({ toolId, onBack }: { toolId: string; onBack: () => void }) {
  const conv = CONVERTERS.find(c => c.id === toolId) ?? null
  const { openFile } = useFileStore()

  // ── PDF state (for source: 'pdf' converters) ──
  const [pdfInfo,      setPdfInfo]      = useState<PdfInfo | null>(null)
  const [pdfLoading,   setPdfLoading]   = useState(false)
  const [pdfDrag,      setPdfDrag]      = useState(false)
  const [pdfError,     setPdfError]     = useState<string | null>(null)
  const [showInputPdfPreview, setShowInputPdfPreview] = useState(false)

  // ── Image / file state (for source: 'images' converters) ──
  const [uploadedImages, setUploadedImages] = useState<UploadedImage[]>([])
  const [inputImgIndex,  setInputImgIndex]  = useState(0)
  const [dragIdx,        setDragIdx]        = useState<number | null>(null)
  const [dragOverIdx,    setDragOverIdx]    = useState<number | null>(null)
  const [fileDrag,       setFileDrag]       = useState(false)
  const files = uploadedImages.map(u => u.file)

  // ── Options ──
  const [dpi,        setDpi]        = useState(200)
  const [quality,    setQuality]    = useState(0.82)
  const [format,     setFormat]     = useState<'png' | 'jpg' | 'webp'>('png')
  const [maxDim,     setMaxDim]     = useState<number | null>(null)
  const [pageSize,   setPageSize]   = useState<ImagePdfPageSize>('fit')
  const [ocrLang,    setOcrLang]    = useState<string>(getOcrLanguage)

  // ── Run state ──
  const [running,   setRunning]    = useState(false)
  const [progress,  setProgress]   = useState<{ pct: number; label: string } | null>(null)
  const [logs,      setLogs]       = useState<string[]>([])
  const [result,    setResult]     = useState<ConvertResult | null>(null)
  const [lastRunSig, setLastRunSig] = useState<string | null>(null)
  const [customNames, setCustomNames] = useState<Record<number, string>>({})
  const [customZipName, setCustomZipName] = useState<string | null>(null)
  const [runError,  setRunError]   = useState<string | null>(null)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [previewUrl,   setPreviewUrl]   = useState<string | null>(null)

  // ── Server status (for cloud converters) ──
  const [serverStatus, setServerStatus] = useState<ServerStatus>('checking')

  useEffect(() => {
    if (conv?.kind !== 'cloud') return
    let failedChecks = 0
    const check = () => {
      const ctrl = new AbortController()
      const tid  = setTimeout(() => ctrl.abort(), 3500)
      fetch(`${DEFAULT_SERVER}/health`, { signal: ctrl.signal })
        .then(r => {
          if (r.ok) {
            failedChecks = 0
            setServerStatus('ok')
          } else {
            failedChecks++
            setServerStatus(!IS_LOCAL_SERVER && failedChecks <= 4 ? 'waking' : 'offline')
          }
        })
        .catch(() => {
          failedChecks++
          setServerStatus(!IS_LOCAL_SERVER && failedChecks <= 4 ? 'waking' : 'offline')
        })
        .finally(() => clearTimeout(tid))
    }
    check()
    const id = setInterval(check, 4000)
    return () => clearInterval(id)
  }, [conv?.kind])

  // Cleanup openDocument handles & uploaded image URLs on unmount
  const uploadedUrlsRef = useRef<string[]>([])
  useEffect(() => {
    uploadedUrlsRef.current = uploadedImages.map(u => u.url)
  }, [uploadedImages])
  useEffect(() => {
    return () => {
      if (pdfInfo?.docId) closeDocument(pdfInfo.docId)
    }
  }, [pdfInfo?.docId])
  useEffect(() => {
    return () => {
      uploadedUrlsRef.current.forEach(u => URL.revokeObjectURL(u))
    }
  }, [])

  // Render first-page thumbnail when a PDF is loaded
  const thumbRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!pdfInfo || !thumbRef.current) return
    const pageSize = pdfInfo.pageSizes[0]
    if (!pageSize) return
    const THUMB_W = 180
    const scale   = THUMB_W / (pageSize.width * (96 / 72))
    const { promise, cancel } = renderPage(pdfInfo.docId, 0, scale)
    promise.then(bitmap => {
      const canvas = thumbRef.current
      if (!canvas) return
      canvas.width  = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
      bitmap.close()
    }).catch(() => {})
    return cancel
  }, [pdfInfo])

  // Build/revoke a Blob URL for the file currently being previewed (image/PDF kinds only)
  useEffect(() => {
    if (previewIndex === null || !result) { setPreviewUrl(null); return }
    const f = result.files[previewIndex]
    if (!f) { setPreviewUrl(null); return }
    const kind = previewKind(f.mime)
    if (kind !== 'image' && kind !== 'pdf') { setPreviewUrl(null); return }
    const url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: f.mime }))
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [previewIndex, result])

  // ── PDF loading ───────────────────────────────────────────────────────────

  const loadPdf = useCallback(async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setPdfError('Please choose a PDF file.'); return
    }
    // Close old document if any
    if (pdfInfo?.docId) closeDocument(pdfInfo.docId)
    setPdfLoading(true); setPdfError(null); setResult(null); setLastRunSig(null); setShowInputPdfPreview(false); setRunError(null); setLogs([])
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const { docId, pageCount, pageSizes } = await openDocument(bytes)
      setPdfInfo({ docId, bytes, name: file.name, pageCount, pageSizes })
    } catch {
      setPdfError('Could not open this PDF. It may be damaged or password-protected.')
    } finally {
      setPdfLoading(false)
    }
  }, [pdfInfo?.docId])

  const onPdfInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (f) loadPdf(f)
  }
  const onPdfDragEnter = (e: DragEvent) => { e.preventDefault(); setPdfDrag(true) }
  const onPdfDragOver  = (e: DragEvent) => e.preventDefault()
  const onPdfDragLeave = (e: DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setPdfDrag(false)
  }
  const onPdfDrop = (e: DragEvent) => {
    e.preventDefault(); setPdfDrag(false)
    const f = e.dataTransfer.files[0]; if (f) loadPdf(f)
  }

  // ── Image / file handling ─────────────────────────────────────────────────

  const addFiles = useCallback((fl: FileList | null) => {
    if (!fl?.length) return
    const nextItems = Array.from(fl).map(file => ({
      file,
      url: URL.createObjectURL(file),
    }))
    setUploadedImages(prev => {
      if (conv?.multi) return [...prev, ...nextItems]
      prev.forEach(u => URL.revokeObjectURL(u.url))
      return [nextItems[0]]
    })
    setInputImgIndex(0)
    setResult(null); setLastRunSig(null); setRunError(null)
  }, [conv?.multi])

  const removeUploadedImage = (idx: number) => {
    setUploadedImages(prev => {
      const target = prev[idx]
      if (target) URL.revokeObjectURL(target.url)
      const next = prev.filter((_, j) => j !== idx)
      setInputImgIndex(cur => Math.max(0, Math.min(cur, next.length - 1)))
      return next
    })
  }

  const moveUploadedImage = (from: number, to: number) => {
    if (from === to || to < 0 || to >= uploadedImages.length) return
    setUploadedImages(prev => {
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
    setInputImgIndex(cur => {
      if (cur === from) return to
      if (from < cur && to >= cur) return cur - 1
      if (from > cur && to <= cur) return cur + 1
      return cur
    })
  }

  const onFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    addFiles(e.target.files); e.target.value = ''
  }
  const onFileDragEnter = (e: DragEvent) => { e.preventDefault(); setFileDrag(true) }
  const onFileDragOver  = (e: DragEvent) => e.preventDefault()
  const onFileDragLeave = (e: DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setFileDrag(false)
  }
  const onFileDrop = (e: DragEvent) => {
    e.preventDefault(); setFileDrag(false); addFiles(e.dataTransfer.files)
  }

  // ── Run conversion ────────────────────────────────────────────────────────

  const ts = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

  const currentSig = JSON.stringify({
    toolId,
    pdf: pdfInfo ? `${pdfInfo.name}:${pdfInfo.bytes.length}` : null,
    files: files.map(f => `${f.name}:${f.size}`),
    dpi, quality, format, maxDim, pageSize, ocrLang,
  })

  const defaultZipName = `${pdfInfo?.name.replace(/\.pdf$/i, '') ?? files[0]?.name.replace(/\.[^.]+$/, '') ?? 'converted'}-files.zip`
  const zipName = customZipName ?? defaultZipName
  const fileNameFor = (i: number, fallback: string) => customNames[i] ?? fallback

  const resetAll = () => {
    if (pdfInfo?.docId) closeDocument(pdfInfo.docId)
    setPdfInfo(null)
    setPdfError(null)
    setShowInputPdfPreview(false)
    setUploadedImages(prev => {
      prev.forEach(u => URL.revokeObjectURL(u.url))
      return []
    })
    setInputImgIndex(0)
    setResult(null)
    setLastRunSig(null)
    setCustomNames({})
    setCustomZipName(null)
    setRunError(null)
    setLogs([])
    setPreviewIndex(null)
  }

  const run = async () => {
    if (!conv?.run) return
    setRunning(true); setRunError(null); setResult(null); setLastRunSig(null); setLogs([]); setPreviewIndex(null); setCustomNames({}); setCustomZipName(null)
    setProgress({ pct: 8, label: `Starting ${conv.label}…` })
    setLogs([`[${ts()}] Initialising ${conv.label}…`])
    try {
      if (conv.options.includes('ocrLanguage')) await setOcrLanguage(ocrLang)
      const opts: ConvertOptions = {
        scale: dpi / 72, quality, format, maxDim, pageSize,
        serverUrl: DEFAULT_SERVER,
        onProgress: (done, total, msg) => {
          setLogs(prev => [...prev, `[${ts()}] ${msg}`])
          if (total > 0) {
            const pct = Math.min(98, Math.max(10, Math.round((done / total) * 100)))
            setProgress({ pct, label: msg })
          }
        },
      }
      const input = conv.source === 'pdf'
        ? { pdf: pdfInfo! }
        : { files }
      const res = await conv.run(input, opts)
      setProgress({ pct: 100, label: 'Complete!' })
      setLogs(prev => [...prev, `[${ts()}] ✓ Done — ${res.files.length} file(s) ready.`])
      setResult(res)
      setLastRunSig(currentSig)
      setShowInputPdfPreview(false)
      if (res.files.length > 0 && previewKind(res.files[0].mime) !== 'none') {
        setPreviewIndex(0)
      }
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/, '')
      setLogs(prev => [...prev, `[${ts()}] ✗ ${msg}`])
      setRunError(msg)
    } finally {
      setRunning(false)
      setTimeout(() => setProgress(null), 500)
    }
  }

  const downloadAll = () => {
    if (!result) return
    if (result.files.length === 1) {
      const f = result.files[0]
      dl(f.bytes, fileNameFor(0, f.name), f.mime)
      return
    }
    const renamed = result.files.map((f, i) => ({ ...f, name: fileNameFor(i, f.name) }))
    const zip = zipFiles(renamed)
    dl(zip, zipName, 'application/zip')
  }

  // ── Ready check ───────────────────────────────────────────────────────────

  const hasInput = conv?.source === 'pdf' ? !!pdfInfo : files.length > 0
  const cloudOk  = conv?.kind !== 'cloud' || IS_LOCAL_SERVER ? (conv?.kind !== 'cloud' || serverStatus === 'ok') : true
  const alreadyDone = !!result && lastRunSig === currentSig
  const canRun   = !running && !alreadyDone && hasInput && cloudOk && !!conv?.run
  const { requestLeave, leaveModal } = useLeaveGuard(hasInput || result !== null, onBack)

  // ── Options flags ─────────────────────────────────────────────────────────

  const showFormat   = conv?.options.includes('imageFormat')
  const showDpi      = conv?.options.includes('scale')
  const showQuality  = conv?.options.includes('quality') && (format === 'jpg' || format === 'webp')
  const showResize   = conv?.options.includes('resize')
  const showPageSize = conv?.options.includes('pageSize')
  const showOcrLang  = conv?.options.includes('ocrLanguage')
  const hasOptions   = showFormat || showDpi || showQuality || showResize || showPageSize || showOcrLang

  if (!conv) {
    return (
      <div className={styles.page}>
        <button className={styles.backBtn} onClick={onBack}>← Back</button>
        <p style={{ padding: '2rem' }}>Unknown tool: {toolId}</p>
      </div>
    )
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className={styles.page}>

      {/* ── Header ── */}
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <button className={styles.backBtn} onClick={requestLeave} aria-label="Back to tools">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 12H5M12 19l-7-7 7-7"/>
            </svg>
            <span>Back</span>
          </button>
          <div className={styles.logoBadge} onClick={requestLeave} style={{ cursor: 'pointer' }} title="Return to home screen">
            <img src="/EDITAR.png" alt="EDITAR" className={styles.logoImg} />
            <span className={styles.logoText}>EDITAR</span>
          </div>
          <div className={styles.headerDivider} />
          <div className={styles.headerMeta}>
            <span className={styles.toolName}>{conv.label}</span>
            <span className={styles.toolNote}>{conv.note}</span>
          </div>
        </div>
        <DesignerCredit />
        <div className={styles.headerBadges}>
          <ThemeToggleButton compact />
          {conv.kind === 'cloud' && (
            <span className={`${styles.serverDot} ${serverStatus === 'ok' ? styles.dotGreen : serverStatus === 'offline' ? styles.dotRed : styles.dotYellow}`} />
          )}
          <span className={`${styles.badge} ${conv.kind === 'cloud' ? styles.badgeServer : styles.badgeLocal}`}>
            {conv.kind === 'cloud' ? 'SERVER' : 'LOCAL'}
          </span>
        </div>
      </header>

      {/* ── Body ── */}
      <div className={styles.body}>

        {/* ── LEFT: Upload + Wide Preview ── */}
        <section className={styles.uploadSection}>
          <div className={styles.sectionHeaderRow}>
            <h2 className={styles.sectionLabel} style={{ margin: 0 }}>
              {conv.source === 'pdf' ? 'Upload PDF' : 'Upload Files'}
            </h2>
            {(pdfInfo || files.length > 0 || result) && (
              <button
                type="button"
                className={styles.refreshBtn}
                onClick={resetAll}
                title="Clear uploaded files and results to start fresh"
              >
                <span className={styles.refreshIcon}>↻</span> Reset
              </button>
            )}
          </div>

          {conv.source === 'pdf' ? (
            // PDF upload drop zone
            <>
              <label
                className={`${styles.dropZone} ${pdfDrag ? styles.dropping : ''} ${pdfInfo ? styles.hasFile : ''}`}
                onDragEnter={onPdfDragEnter}
                onDragOver={onPdfDragOver}
                onDragLeave={onPdfDragLeave}
                onDrop={onPdfDrop}
              >
                <input
                  type="file" accept=".pdf,application/pdf"
                  className={styles.fileInput}
                  onChange={onPdfInputChange}
                />
                {pdfLoading ? (
                  <div className={styles.dzContent}>
                    <div className={styles.spinner} />
                    <span>Opening PDF…</span>
                  </div>
                ) : pdfInfo ? (
                  <div className={styles.dzContent}>
                    <div className={styles.thumbWrap}>
                      <canvas ref={thumbRef} className={styles.thumb} />
                    </div>
                    <div className={styles.fileDetails}>
                      <span className={styles.fileName}>{pdfInfo.name}</span>
                      <span className={styles.fileMeta}>{pdfInfo.pageCount} page{pdfInfo.pageCount !== 1 ? 's' : ''} · {fmtSize(pdfInfo.bytes.length)}</span>
                      <span className={styles.changeHint}>click to change</span>
                    </div>
                    <button
                      className={styles.removePdfBtn}
                      onClick={e => {
                        e.preventDefault(); e.stopPropagation()
                        if (pdfInfo?.docId) closeDocument(pdfInfo.docId)
                        setPdfInfo(null); setResult(null); setRunError(null); setLogs([]); setPreviewIndex(null)
                      }}
                      aria-label="Remove file"
                    >✕ Remove</button>
                  </div>
                ) : (
                  <div className={styles.dzContent}>
                    <div className={styles.dzIcon}>
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                        <polyline points="14 2 14 8 20 8"/>
                        <line x1="12" y1="18" x2="12" y2="12"/>
                        <line x1="9" y1="15" x2="15" y2="15"/>
                      </svg>
                    </div>
                    <span className={styles.dzPrimary}>Drop your PDF here</span>
                    <span className={styles.dzSub}>or click to choose a file</span>
                  </div>
                )}
              </label>
              {pdfError && <p className={styles.inputError}>{pdfError}</p>}
              {pdfInfo && (
                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <button
                    type="button"
                    className={styles.inputPreviewToggle}
                    onClick={() => setShowInputPdfPreview(v => !v)}
                  >
                    {showInputPdfPreview ? '✕ Hide input PDF preview' : '👁 Preview input PDF'}
                  </button>
                </div>
              )}
              {pdfInfo && showInputPdfPreview && (
                <div className={styles.previewPanel}>
                  <div className={styles.previewHeader}>
                    <span className={styles.previewTitle}>Input PDF: <strong>{pdfInfo.name}</strong></span>
                    <button
                      type="button"
                      className={styles.previewCloseBtn}
                      onClick={() => setShowInputPdfPreview(false)}
                    >
                      ✕ Close
                    </button>
                  </div>
                  <PdfResultPreview bytes={pdfInfo.bytes} fileName={pdfInfo.name} />
                </div>
              )}
            </>
          ) : (
            // Image / file upload
            <>
              <label
                className={`${styles.dropZone} ${fileDrag ? styles.dropping : ''} ${files.length > 0 ? styles.hasFile : ''}`}
                onDragEnter={onFileDragEnter}
                onDragOver={onFileDragOver}
                onDragLeave={onFileDragLeave}
                onDrop={onFileDrop}
              >
                <input
                  type="file"
                  accept={conv.accept ?? '*/*'}
                  multiple={conv.multi ?? false}
                  className={styles.fileInput}
                  onChange={onFileInputChange}
                />
                <div className={styles.dzContent}>
                  <div className={styles.dzIcon}>
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <rect x="3" y="3" width="18" height="18" rx="2"/>
                      <circle cx="8.5" cy="8.5" r="1.5"/>
                      <polyline points="21 15 16 10 5 21"/>
                    </svg>
                  </div>
                  {files.length === 0 ? (
                    <>
                      <span className={styles.dzPrimary}>Drop {conv.multi ? 'files' : 'a file'} here</span>
                      <span className={styles.dzSub}>or click to browse</span>
                    </>
                  ) : (
                    <span className={styles.dzPrimary}>{files.length} file{files.length > 1 ? 's' : ''} selected — click to change</span>
                  )}
                </div>
              </label>

              {files.length > 0 && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0.65rem 0 0.25rem' }}>
                    <span style={{ fontSize: '0.78rem', color: 'var(--ink-secondary)', fontWeight: 600 }}>Uploaded files ({files.length})</span>
                  </div>
                  <ul className={styles.fileList}>
                    {uploadedImages.map((item, i) => {
                      const canReorder = !!conv.multi && uploadedImages.length > 1
                      return (
                        <li
                          key={`${item.file.name}-${item.file.size}-${i}`}
                          draggable={canReorder}
                          onDragStart={e => { if (!canReorder) return; setDragIdx(i); e.dataTransfer.effectAllowed = 'move' }}
                          onDragOver={e => { if (!canReorder || dragIdx === null) return; e.preventDefault(); setDragOverIdx(i) }}
                          onDragLeave={() => { if (dragOverIdx === i) setDragOverIdx(null) }}
                          onDrop={e => {
                            e.preventDefault()
                            if (dragIdx !== null && dragIdx !== i) moveUploadedImage(dragIdx, i)
                            setDragIdx(null); setDragOverIdx(null)
                          }}
                          onDragEnd={() => { setDragIdx(null); setDragOverIdx(null) }}
                          className={`${styles.fileRow} ${i === inputImgIndex ? styles.fileRowActive : ''} ${dragIdx === i ? styles.fileRowDragging : ''} ${dragOverIdx === i && dragIdx !== i ? styles.fileRowDragOver : ''}`}
                          onClick={() => setInputImgIndex(i)}
                          style={{ cursor: 'pointer' }}
                        >
                          {canReorder && <span className={styles.dragGrip} title="Drag to reorder">⋮⋮</span>}
                          {item.file.type.startsWith('image/') && (
                            <img src={item.url} alt="" className={styles.fileRowThumb} />
                          )}
                          <span className={styles.fileRowName}>{item.file.name}</span>
                          <span className={styles.fileRowSize}>{fmtSize(item.file.size)}</span>
                          {canReorder && (
                            <span className={styles.reorderBtns}>
                              <button
                                type="button"
                                className={styles.moveBtn}
                                disabled={i === 0}
                                onClick={e => { e.stopPropagation(); moveUploadedImage(i, i - 1) }}
                                title="Move up"
                                aria-label="Move up"
                              >↑</button>
                              <button
                                type="button"
                                className={styles.moveBtn}
                                disabled={i === uploadedImages.length - 1}
                                onClick={e => { e.stopPropagation(); moveUploadedImage(i, i + 1) }}
                                title="Move down"
                                aria-label="Move down"
                              >↓</button>
                            </span>
                          )}
                          <button
                            type="button"
                            className={styles.removeBtn}
                            onClick={e => { e.stopPropagation(); removeUploadedImage(i) }}
                            aria-label="Remove"
                          >×</button>
                        </li>
                      )
                    })}
                  </ul>

                  {/* ── Pre-conversion input image preview with zoom/rotate/expand ── */}
                  {uploadedImages.some(u => u.file.type.startsWith('image/')) && !(result && previewIndex !== null) && (
                    <div className={styles.previewPanel}>
                      <div className={styles.previewHeader}>
                        <span className={styles.previewTitle}>
                          Input Preview: <strong>{uploadedImages[inputImgIndex]?.file.name ?? uploadedImages[0].file.name}</strong>
                        </span>
                      </div>
                      <ImagePreviewPanel
                        items={uploadedImages
                          .filter(u => u.file.type.startsWith('image/'))
                          .map(u => ({ name: u.file.name, url: u.url, meta: fmtSize(u.file.size) }))}
                        activeIndex={inputImgIndex}
                        onIndexChange={setInputImgIndex}
                      />
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* ── Server waking / offline notice ── */}
          {conv.kind === 'cloud' && (serverStatus === 'waking' || serverStatus === 'checking' || serverStatus === 'offline') && (
            <div className={styles.serverWarning}>
              {IS_LOCAL_SERVER
                ? 'Local server not running — start server/start.bat first.'
                : serverStatus === 'waking' || serverStatus === 'checking'
                  ? 'Server is waking up, please wait… (you can click Convert and it will start automatically)'
                  : 'Server is waking up, please wait… Click Convert to retry.'}
            </div>
          )}

          {/* ── Output preview in the wide left space ── */}
          {result && previewIndex !== null && result.files[previewIndex] && (() => {
            const pf = result.files[previewIndex]
            const pKind = previewKind(pf.mime)
            const pName = fileNameFor(previewIndex, pf.name)
            return (
              <div className={styles.previewPanel}>
                <div className={styles.previewHeader}>
                  <span className={styles.previewTitle}>
                    <span style={{ color: '#15803d', fontWeight: 700, marginRight: 6 }}>✓ Output Preview:</span>
                    <strong>{pName}</strong>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {pKind === 'pdf' && (
                      <button
                        type="button"
                        className={styles.previewCloseBtn}
                        onClick={async () => {
                          const f = new File([pf.bytes.slice().buffer], pName, { type: 'application/pdf' })
                          await openFile(f)
                          onBack()
                        }}
                        title="Open this converted PDF in the full interactive PDF Editor"
                      >
                        Edit PDF →
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.previewCloseBtn}
                      onClick={() => setPreviewIndex(null)}
                      aria-label="Close preview"
                    >
                      ✕ Close preview
                    </button>
                  </div>
                </div>
                {pKind === 'text' && (
                  <TextPreviewPanel text={new TextDecoder().decode(pf.bytes)} />
                )}
                {pKind === 'image' && previewUrl && (
                  <ImagePreviewPanel items={[{ name: pName, url: previewUrl, meta: fmtSize(pf.bytes.length) }]} />
                )}
                {pKind === 'pdf' && (
                  <PdfResultPreview bytes={pf.bytes} fileName={pName} />
                )}
                {pKind === 'none' && (
                  <p className={styles.previewNone}>Preview not available for this file type — download to view.</p>
                )}
              </div>
            )
          })()}
        </section>

        {/* ── RIGHT: Options + Run + Output ── */}
        <section className={styles.actionSection}>

          {hasOptions && (
            <div className={styles.optionsBox}>
              <h2 className={styles.sectionLabel}>Options</h2>

              {showFormat && (
                <div className={styles.optRow}>
                  <span className={styles.optLabel}>Format</span>
                  <div className={styles.pills}>
                    {(['png', 'jpg', 'webp'] as const).filter(f => conv.source === 'pdf' ? f !== 'webp' : true).map(f => (
                      <button key={f} className={`${styles.pill} ${format === f ? styles.pillActive : ''}`} onClick={() => setFormat(f)}>
                        {f.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showDpi && (
                <div className={styles.optRow}>
                  <span className={styles.optLabel}>Resolution</span>
                  <div className={styles.pills}>
                    {DPI_OPTIONS.map(o => (
                      <button key={o.value} className={`${styles.pill} ${dpi === o.value ? styles.pillActive : ''}`} onClick={() => setDpi(o.value)}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showQuality && (
                <div className={styles.optRow}>
                  <span className={styles.optLabel}>Quality</span>
                  <div className={styles.pills}>
                    {QUALITY_OPTS.map(o => (
                      <button key={o.value} className={`${styles.pill} ${quality === o.value ? styles.pillActive : ''}`} onClick={() => setQuality(o.value)}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showPageSize && (
                <div className={styles.optRow}>
                  <span className={styles.optLabel}>Page size</span>
                  <div className={styles.pills}>
                    {PAGE_SIZE_OPTS.map(o => (
                      <button key={o.value} className={`${styles.pill} ${pageSize === o.value ? styles.pillActive : ''}`} onClick={() => setPageSize(o.value)}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showResize && (
                <div className={styles.optRow}>
                  <span className={styles.optLabel}>Max size</span>
                  <div className={styles.pills}>
                    {RESIZE_OPTS.map(o => (
                      <button key={String(o.value)} className={`${styles.pill} ${maxDim === o.value ? styles.pillActive : ''}`} onClick={() => setMaxDim(o.value)}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showOcrLang && (
                <div className={styles.optRow}>
                  <span className={styles.optLabel}>OCR Language</span>
                  <select
                    className={styles.ocrSelect}
                    value={ocrLang}
                    onChange={async e => {
                      const lang = e.target.value
                      setOcrLang(lang)
                      await setOcrLanguage(lang)
                      if (pdfInfo?.docId) clearTextLayerCache(pdfInfo.docId)
                    }}
                    aria-label="OCR language"
                  >
                    {OCR_LANGUAGES.map(l => (
                      <option key={l.code} value={l.code}>{l.label}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* ── Run button ── */}
          <button
            className={styles.runBtn}
            disabled={!canRun}
            onClick={run}
          >
            {running ? (
              <><span className={styles.spinner} /> Converting…</>
            ) : alreadyDone ? (
              `✓ Converted`
            ) : (
              `Convert →`
            )}
          </button>

          {/* ── Progress bar (determinate % for OCR, Word/Excel, and multi-page conversions) ── */}
          {running && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink-secondary)' }}>
                <span>{progress?.label ?? 'Working…'}</span>
                <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{progress?.pct ?? 10}%</span>
              </div>
              <div className={styles.progressTrack}>
                <div
                  className={styles.progressFill}
                  style={{ width: `${progress?.pct ?? 12}%`, transition: 'width 260ms ease' }}
                />
              </div>
            </div>
          )}

          {/* ── Activity / Status Logs (EDITAR style) ── */}
          {logs.length > 0 && (
            <div className={styles.terminal}>
              <div className={styles.logHeader}>
                <span className={styles.logDot} />
                <span className={styles.logTitle}>Activity</span>
              </div>
              <div className={styles.logList}>
                {logs.map((l, i) => {
                  const match = l.match(/^\[(.*?)\]\s*(.*)$/)
                  const time = match ? match[1] : ''
                  const text = match ? match[2] : l
                  const isLast = i === logs.length - 1
                  const isDone = text.toLowerCase().includes('done') || text.toLowerCase().includes('ready') || text.startsWith('✓')
                  return (
                    <div key={i} className={`${styles.termLine} ${isLast ? styles.termLineLast : ''} ${isDone ? styles.termSuccess : ''}`}>
                      {time && <span className={styles.termTime}>{time}</span>}
                      <span className={styles.termMsg}>{text}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* ── Error ── */}
          {runError && (
            <div className={styles.runError}>{runError}</div>
          )}

          {/* ── Result / download ── */}
          {result && (
            <div className={styles.resultBox}>
              <p className={styles.resultTitle}>
                {result.files.length === 1 ? 'Conversion complete' : `${result.files.length} files ready`}
              </p>
              <div className={styles.resultFiles}>
                {result.files.map((f, i) => {
                  const kind = previewKind(f.mime)
                  const open = previewIndex === i
                  const currentName = fileNameFor(i, f.name)
                  return (
                    <div key={i} className={styles.resultFile}>
                      <div className={styles.resultFileTop}>
                        <EditableFileName
                          value={currentName}
                          onChange={next => setCustomNames(prev => ({ ...prev, [i]: next }))}
                          ariaLabel={`File name for output ${i + 1}`}
                        />
                        <span className={styles.resultFileSize}>{fmtSize(f.bytes.length)}</span>
                      </div>
                      <div className={styles.resultFileActions}>
                        {kind !== 'none' && (
                          <button
                            type="button"
                            className={`${styles.previewBtn} ${open ? styles.previewBtnActive : ''}`}
                            onClick={() => setPreviewIndex(open ? null : i)}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                              {open ? (
                                <>
                                  <line x1="18" y1="6" x2="6" y2="18" />
                                  <line x1="6" y1="6" x2="18" y2="18" />
                                </>
                              ) : (
                                <>
                                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                  <circle cx="12" cy="12" r="3" />
                                </>
                              )}
                            </svg>
                            <span>{open ? 'Close' : 'Preview'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={styles.resultDl}
                          onClick={() => dl(f.bytes, currentName, f.mime)}
                        >
                          <svg className={styles.dlArrow} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                          <span>Download</span>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              {result.files.length > 1 && (
                <>
                  <div className={styles.zipRow}>
                    <EditableFileName
                      value={zipName}
                      onChange={setCustomZipName}
                      ariaLabel="ZIP archive file name"
                    />
                  </div>
                  <button className={styles.downloadAllBtn} onClick={downloadAll}>
                    <svg className={styles.dlArrow} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span>Download all as ZIP</span>
                  </button>
                </>
              )}
            </div>
          )}
        </section>
      </div>
      <SiteFooter />
      {leaveModal}
    </div>
  )
}
