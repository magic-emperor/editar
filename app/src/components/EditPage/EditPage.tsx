import { useState, useCallback, useEffect, useRef } from 'react'
import { PDFDocument } from 'pdf-lib'
import { openDocument, closeDocument, runOp, splitDocument } from '../../lib/pdfEngine'
import type { PageSize } from '../../lib/pdfEngine'
import { unlockPdfDocument } from '../../lib/pageActions'
import { useFileStore } from '../../lib/fileStore'
import { useLeaveGuard } from '../../lib/useLeaveGuard'
import type { WatermarkPos, PageNumberPos, PageNumberStyle } from '../../lib/pdfOps'
import { dl, fmtSize, previewKind } from '../../lib/resultPreview'
import { zipFiles } from '../../lib/zip'
import { PagePreview } from './PagePreview'
import { PdfResultPreview } from '../common/PdfResultPreview'
import { ImagePreviewPanel } from '../common/ImagePreviewPanel'
import { TextPreviewPanel } from '../common/TextPreviewPanel'
import { EditableFileName } from '../common/EditableFileName'
import { SiteFooter } from '../Footer/SiteFooter'
import { DesignerCredit } from '../common/DesignerCredit'
import { ThemeToggleButton } from '../common/ThemeToggleButton'
import styles from './EditPage.module.css'

// ── Helpers ───────────────────────────────────────────────────────────────────

function parsePageRanges(input: string, count: number): number[] {
  const pages = new Set<number>()
  for (const part of input.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/)
    if (!m) continue
    const from = parseInt(m[1], 10)
    const to   = m[2] ? parseInt(m[2], 10) : from
    for (let p = from; p <= to && p <= count; p++) {
      if (p >= 1) pages.add(p - 1)
    }
  }
  return Array.from(pages).sort((a, b) => a - b)
}

function findOutOfRangePages(input: string, count: number): number[] {
  if (!input.trim() || count <= 0) return []
  const bad = new Set<number>()
  for (const part of input.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/)
    if (!m) continue
    const from = parseInt(m[1], 10)
    const to   = m[2] ? parseInt(m[2], 10) : from
    if (from < 1 || from > count) bad.add(from)
    if (to < 1 || to > count) bad.add(to)
  }
  return Array.from(bad).sort((a, b) => a - b)
}

function formatOutOfRangeError(bad: number[], count: number): string {
  const unit = count === 1 ? 'page' : 'pages'
  return bad.length === 1
    ? `Page ${bad[0]} doesn't exist — this PDF only has ${count} ${unit}.`
    : `Pages ${bad.join(', ')} don't exist — this PDF only has ${count} ${unit}.`
}

function formatPageList(zeroBasedIndices: number[]): string {
  if (zeroBasedIndices.length === 0) return ''
  const sorted = Array.from(new Set(zeroBasedIndices)).sort((a, b) => a - b).map(n => n + 1)
  const parts: string[] = []
  let start = sorted[0]
  let end = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i]
    } else {
      parts.push(end - start >= 2 ? `${start}-${end}` : start === end ? `${start}` : `${start}, ${end}`)
      start = sorted[i]
      end = sorted[i]
    }
  }
  parts.push(end - start >= 2 ? `${start}-${end}` : start === end ? `${start}` : `${start}, ${end}`)
  return parts.join(', ')
}

function parseSplitIndices(input: string, pageCount: number): number[] {
  return input.trim()
    ? input.split(',').map(s => parseInt(s.trim(), 10) - 1).filter(n => n >= 0 && n < pageCount - 1)
    : []
}

function parseReorderInput(input: string, count: number): number[] {
  const fallback = Array.from({ length: count }, (_, i) => i)
  if (!input.trim() || count <= 0) return fallback
  const nums = input.split(',').map(s => parseInt(s.trim(), 10) - 1)
  if (nums.length !== count || nums.some(n => !Number.isInteger(n) || n < 0 || n >= count)) return fallback
  if (new Set(nums).size !== count) return fallback
  return nums
}

// ── Op config ─────────────────────────────────────────────────────────────────

type OpId = 'merge' | 'split' | 'extract' | 'remove' | 'reorder' | 'rotate' | 'compress' | 'watermark' | 'pageNumbers' | 'flatten' | 'crop' | 'bates' | 'unlock'

const OP_META: Record<OpId, { label: string; note: string; multi?: boolean }> = {
  merge:       { label: 'Merge PDFs',       note: 'Combine multiple PDF files into a single document.',              multi: true },
  split:       { label: 'Split PDF',        note: 'Divide a PDF into separate files at chosen page boundaries.'                },
  extract:     { label: 'Extract Pages',    note: 'Save a subset of pages from a PDF as a new file.'                          },
  remove:      { label: 'Remove Pages',     note: 'Delete specific pages and download the remaining document.'                },
  reorder:     { label: 'Reorder Pages',    note: 'Rearrange pages into any new order you specify.'                           },
  rotate:      { label: 'Rotate Pages',     note: 'Rotate one, many, or all pages by 90°, 180°, or 270°.'                   },
  compress:    { label: 'Compress PDF',     note: 'Reduce file size using PDF object stream optimisation.'                    },
  watermark:   { label: 'Add Watermark',    note: 'Stamp text onto every page at a chosen position and opacity.'             },
  pageNumbers: { label: 'Add Page Numbers', note: 'Append page numbers to every page at the bottom.'                         },
  flatten:     { label: 'Flatten PDF',      note: 'Lock interactive form fields permanently into static PDF pages.'          },
  crop:        { label: 'Crop Pages',       note: 'Trim page margins uniformly across all or selected pages.'                },
  bates:       { label: 'Bates & Headers',  note: 'Apply sequential Bates numbers and custom headers or footers.'            },
  unlock:      { label: 'Unlock PDF',       note: 'Save a password-free unlocked copy of an encrypted PDF locally.'           },
}

// ── PdfInfo ───────────────────────────────────────────────────────────────────

interface PdfInfo { name: string; bytes: Uint8Array; pageCount: number; docId: string; pageSizes: PageSize[]; isEncrypted?: boolean }

interface ResultFile { name: string; bytes: Uint8Array; mime: string }
interface OpResult    { files: ResultFile[] }

// ── Sub-components ────────────────────────────────────────────────────────────

function DropZone({
  label, multi, onFiles,
}: {
  label: string; multi?: boolean
  onFiles: (files: File[]) => void
}) {
  const [over, setOver] = useState(false)

  const handleFiles = (fl: FileList | null) => {
    if (!fl?.length) return
    const arr = Array.from(fl).filter(f => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf')
    if (arr.length) onFiles(multi ? arr : [arr[0]])
  }

  return (
    <label
      className={`${styles.dz} ${over ? styles.dzOver : ''}`}
      onDragEnter={e => { e.preventDefault(); setOver(true) }}
      onDragOver={e => e.preventDefault()}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={e => { e.preventDefault(); setOver(false); handleFiles(e.dataTransfer.files) }}
    >
      <input type="file" accept=".pdf,application/pdf" multiple={multi} className={styles.hidden}
        onChange={e => { handleFiles(e.target.files); e.currentTarget.value = '' }} />
      <svg className={styles.dzIcon} width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14 2 14 8 20 8"/>
        <line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>
      </svg>
      <span className={styles.dzPrimary}>{label}</span>
      <span className={styles.dzSub}>or click to browse</span>
    </label>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export function EditPage({
  opId,
  initialPdf,
  onBack,
}: {
  opId: string
  initialPdf?: { name: string; bytes: Uint8Array }
  onBack: () => void
}) {
  const op = OP_META[opId as OpId]
  const { openFile } = useFileStore()

  // ── PDF state ──
  const [pdfs,      setPdfs]      = useState<PdfInfo[]>([])
  const [pdfError,  setPdfError]  = useState<string | null>(null)
  const [loading,   setLoading]   = useState(false)

  // ── Op options state ──
  const [pageRange,   setPageRange]   = useState('')          // split / extract / remove
  const [newOrder,    setNewOrder]    = useState('')          // reorder
  const [rotateAngle, setRotateAngle] = useState<90|180|270>(90)   // rotate
  const [rotatePages, setRotatePages] = useState<'all' | string>('all') // rotate — which pages
  const [wmText,      setWmText]      = useState('CONFIDENTIAL')
  const [wmPos,       setWmPos]       = useState<WatermarkPos>('diagonal')
  const [wmOpacity,   setWmOpacity]   = useState(0.3)
  const [pnStart,     setPnStart]     = useState(1)
  const [pnPos,       setPnPos]       = useState<PageNumberPos>('bottom-center')
  const [pnSize,      setPnSize]      = useState(14)
  const [pnStyle,     setPnStyle]     = useState<PageNumberStyle>('number')
  const [compressLevel, setCompressLevel] = useState<'low' | 'recommended' | 'extreme'>('recommended')
  const [removeMeta,  setRemoveMeta]  = useState(true)
  const [cropMargins, setCropMargins] = useState({ top: 24, right: 24, bottom: 24, left: 24 })
  const [batesPrefix, setBatesPrefix] = useState('INV-')
  const [batesDigits, setBatesDigits] = useState(4)
  const [batesHeader, setBatesHeader] = useState('')
  const [batesFooter, setBatesFooter] = useState('')
  const [batesPos,    setBatesPos]    = useState<'top-left' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'>('bottom-right')
  const [unlockPassword, setUnlockPassword] = useState('')

  // ── Run state ──
  const [running, setRunning] = useState(false)
  const [logs,    setLogs]    = useState<string[]>([])
  const [runErr,  setRunErr]  = useState<string | null>(null)
  const [result,  setResult]  = useState<OpResult | null>(null)
  const [lastRunSig, setLastRunSig] = useState<string | null>(null)
  const [customNames, setCustomNames] = useState<Record<number, string>>({})
  const [customZipName, setCustomZipName] = useState<string | null>(null)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [previewUrl,   setPreviewUrl]   = useState<string | null>(null)

  const meta = op ?? { label: opId, note: '', multi: false }
  const isMulti = meta.multi ?? false
  const firstPdf = pdfs[0] ?? null

  // Close every open document handle on unmount
  const pdfsRef = useRef(pdfs)
  pdfsRef.current = pdfs
  useEffect(() => () => { pdfsRef.current.forEach(p => { if (p.docId) closeDocument(p.docId) }) }, [])

  // Pre-load the open editor PDF when launched from the viewer toolbar
  const preloadedRef = useRef(false)
  useEffect(() => {
    if (!initialPdf || preloadedRef.current) return
    preloadedRef.current = true
    let cancelled = false
    setLoading(true)
    openDocument(initialPdf.bytes)
      .then(async ({ docId, pageCount, pageSizes }) => {
        if (cancelled) { closeDocument(docId); return }
        let isEncrypted = false
        if (opId === 'unlock') {
          isEncrypted = await PDFDocument.load(initialPdf.bytes, { ignoreEncryption: true })
            .then(d => d.isEncrypted)
            .catch(() => false)
        }
        if (cancelled) { closeDocument(docId); return }
        setPdfs([{ name: initialPdf.name, bytes: initialPdf.bytes, pageCount, docId, pageSizes, isEncrypted }])
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [initialPdf])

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

  // ── Load PDF(s) ───────────────────────────────────────────────────────────

  const loadPdfs = useCallback(async (files: File[]) => {
    setLoading(true); setPdfError(null); setLogs([]); setRunErr(null); setResult(null); setPreviewIndex(null)
    try {
      const infos: PdfInfo[] = await Promise.all(files.map(async f => {
        const bytes = new Uint8Array(await f.arrayBuffer())
        try {
          const { docId, pageCount, pageSizes } = await openDocument(bytes)
          const isEncrypted = opId === 'unlock'
            ? await PDFDocument.load(bytes, { ignoreEncryption: true }).then(d => d.isEncrypted).catch(() => false)
            : false
          return { name: f.name, bytes, pageCount, docId, pageSizes, isEncrypted }
        } catch (err) {
          if (opId === 'unlock') {
            return { name: f.name, bytes, pageCount: 0, docId: '', pageSizes: [], isEncrypted: true }
          }
          throw err
        }
      }))
      if (isMulti) {
        setPdfs(prev => [...prev, ...infos])
      } else {
        setPdfs(prev => {
          prev.forEach(p => { if (p.docId) closeDocument(p.docId) })
          return [infos[0]]
        })
      }
    } catch {
      setPdfError('Could not open a PDF. It may be damaged or password-protected.')
    } finally {
      setLoading(false)
    }
  }, [isMulti, opId])

  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)

  const removePdf = (i: number) => setPdfs(p => {
    if (p[i].docId) closeDocument(p[i].docId)
    return p.filter((_, j) => j !== i)
  })

  const movePdf = (from: number, to: number) => {
    if (from === to || to < 0 || to >= pdfs.length) return
    setPdfs(prev => {
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  const resetAll = () => {
    pdfs.forEach(p => { if (p.docId) closeDocument(p.docId) })
    setPdfs([])
    setPdfError(null)
    setLogs([])
    setRunErr(null)
    setResult(null)
    setLastRunSig(null)
    setCustomNames({})
    setCustomZipName(null)
    setPreviewIndex(null)
    setPageRange('')
    setNewOrder('')
  }

  // ── Run operation ─────────────────────────────────────────────────────────

  const ts = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const log = (msg: string) => setLogs(prev => [...prev, `[${ts()}] ${msg}`])

  const currentSig = JSON.stringify({
    opId,
    files: pdfs.map(p => `${p.name}:${p.bytes.length}`),
    pageRange, newOrder, rotateAngle, rotatePages,
    wmText, wmPos, wmOpacity, pnStart, pnPos, pnSize, pnStyle,
    compressLevel, removeMeta,
    cropMargins, batesPrefix, batesDigits, batesHeader, batesFooter, batesPos, unlockPassword,
  })

  const defaultZipName = `${firstPdf?.name.replace(/\.pdf$/i, '') ?? 'files'}-split.zip`
  const zipName = customZipName ?? defaultZipName
  const fileNameFor = (i: number, fallback: string) => customNames[i] ?? fallback

  const run = async () => {
    if (!firstPdf && opId !== 'merge') return
    if (opId === 'merge' && pdfs.length < 2) return
    setRunning(true); setRunErr(null); setLogs([]); setResult(null); setLastRunSig(null); setPreviewIndex(null); setCustomNames({}); setCustomZipName(null)
    log(`Starting ${meta.label}…`)
    let produced = false
    const publishResult = (files: ResultFile[]) => {
      setResult({ files })
      if (files.length > 0 && previewKind(files[0].mime) !== 'none') {
        setPreviewIndex(0)
      }
    }

    try {
      const stem = firstPdf?.name.replace(/\.pdf$/i, '') ?? 'merged'
      const pc   = firstPdf?.pageCount ?? 0

      if (opId === 'merge') {
        const merged = await runOp({ op: 'merge', files: pdfs.map(p => p.bytes) })
        log(`Done — ${fmtSize(merged.length)}`)
        publishResult([{ name: 'merged.pdf', bytes: merged, mime: 'application/pdf' }])

      } else if (opId === 'split') {
        const bad = findOutOfRangePages(pageRange, pc)
        if (bad.length) { setRunErr(formatOutOfRangeError(bad, pc)); return }
        const indices = parseSplitIndices(pageRange, pc)
        if (!indices.length) {
          setRunErr(pc <= 1
            ? 'Cannot split a 1-page PDF — a split needs at least 2 pages.'
            : `Enter at least one split point between 1 and ${pc - 1} (e.g. "1" to split after page 1).`)
          return
        }
        log(`Splitting at indices: ${indices.join(', ')}`)
        const parts = await splitDocument(firstPdf!.bytes, indices)
        log(`Done — ${parts.length} file(s) ready`)
        publishResult(parts.map((p, i) => ({ name: `${stem}-part${i + 1}.pdf`, bytes: p, mime: 'application/pdf' })))

      } else if (opId === 'extract') {
        const bad = findOutOfRangePages(pageRange, pc)
        if (bad.length) { setRunErr(formatOutOfRangeError(bad, pc)); return }
        const pages = parsePageRanges(pageRange, pc)
        if (!pages.length) { setRunErr(`Select pages by clicking thumbnails or typing e.g. "1-3, 5" (this PDF has ${pc} pages).`); return }
        log(`Extracting pages: ${pages.map(p => p + 1).join(', ')}`)
        const res = await runOp({ op: 'extract', file: firstPdf!.bytes, pages })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-extracted.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'remove') {
        const bad = findOutOfRangePages(pageRange, pc)
        if (bad.length) { setRunErr(formatOutOfRangeError(bad, pc)); return }
        const pages = parsePageRanges(pageRange, pc)
        if (!pages.length) { setRunErr(`Select pages by clicking thumbnails or typing e.g. "2, 4-6" (this PDF has ${pc} pages).`); return }
        if (pages.length >= pc) {
          setRunErr("You can't remove all pages. Leave at least one page.")
          return
        }
        log(`Removing pages: ${pages.map(p => p + 1).join(', ')}`)
        const res = await runOp({ op: 'remove', file: firstPdf!.bytes, pages })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-removed.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'reorder') {
        const rawOrder = newOrder.trim()
          ? newOrder.split(',').map(s => parseInt(s.trim(), 10) - 1)
          : Array.from({ length: pc }, (_, i) => i)
        const outOfRange = rawOrder.filter(n => Number.isInteger(n) && (n < 0 || n >= pc)).map(n => n + 1)
        if (outOfRange.length) {
          setRunErr(formatOutOfRangeError(outOfRange, pc)); return
        }
        if (rawOrder.length !== pc || rawOrder.some(n => !Number.isInteger(n) || n < 0 || n >= pc) || new Set(rawOrder).size !== pc) {
          setRunErr(`Drag thumbnails to reorder, or enter all ${pc} unique page numbers (1–${pc}).`); return
        }
        const order = rawOrder
        log(`Reordering to: ${order.map(n => n + 1).join(', ')}`)
        const res = await runOp({ op: 'reorder', file: firstPdf!.bytes, newOrder: order })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-reordered.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'rotate') {
        let bytes = firstPdf!.bytes
        if (rotatePages !== 'all') {
          const bad = findOutOfRangePages(rotatePages, pc)
          if (bad.length) { setRunErr(formatOutOfRangeError(bad, pc)); return }
        }
        const pagesToRotate = rotatePages === 'all'
          ? Array.from({ length: pc }, (_, i) => i)
          : parsePageRanges(rotatePages, pc)
        if (!pagesToRotate.length) { setRunErr('Click thumbnails or enter page numbers to rotate.'); return }
        log(`Rotating ${pagesToRotate.length === pc ? 'all' : pagesToRotate.length} page(s) by ${rotateAngle}°`)
        for (const idx of pagesToRotate) {
          bytes = await runOp({ op: 'rotate', file: bytes, pageIndex: idx, rotateDegrees: rotateAngle })
        }
        log(`Done — ${fmtSize(bytes.length)}`)
        publishResult([{ name: `${stem}-rotated.pdf`, bytes, mime: 'application/pdf' }])

      } else if (opId === 'compress') {
        log(`Compressing PDF with ${compressLevel} profile…`)
        const origLen = firstPdf!.bytes.length
        const res = await runOp({
          op: 'compress',
          file: firstPdf!.bytes,
          level: compressLevel,
          removeMetadata: removeMeta,
        })
        const saved = origLen - res.length
        const pct = Math.round((saved / origLen) * 100)
        if (saved > 0) {
          log(`✓ Done — saved ${fmtSize(saved)} (${pct}% reduction) · New size: ${fmtSize(res.length)}`)
        } else {
          log(`✓ Done — ${fmtSize(res.length)} (Document was already highly optimized)`)
        }
        publishResult([{ name: `${stem}-compressed.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'watermark') {
        if (!wmText.trim()) { setRunErr('Enter watermark text.'); return }
        log(`Adding watermark "${wmText}" at ${wmPos}, opacity ${wmOpacity}`)
        const res = await runOp({ op: 'watermark', file: firstPdf!.bytes, text: wmText, opacity: wmOpacity, position: wmPos })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-watermarked.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'pageNumbers') {
        log(`Adding page numbers (${pnStyle}, ${pnSize}pt) starting at ${pnStart}, position: ${pnPos}`)
        const res = await runOp({
          op: 'pageNumbers',
          file: firstPdf!.bytes,
          startAt: pnStart,
          position: pnPos,
          size: pnSize,
          style: pnStyle,
        })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-numbered.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'flatten') {
        log('Flattening form fields into static pages…')
        const res = await runOp({ op: 'flatten', file: firstPdf!.bytes })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-flattened.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'crop') {
        if (pageRange.trim()) {
          const bad = findOutOfRangePages(pageRange, pc)
          if (bad.length) { setRunErr(formatOutOfRangeError(bad, pc)); return }
        }
        const pages = pageRange.trim() ? parsePageRanges(pageRange, pc) : undefined
        log(`Cropping margins (T:${cropMargins.top}, R:${cropMargins.right}, B:${cropMargins.bottom}, L:${cropMargins.left} pt)`)
        const res = await runOp({ op: 'crop', file: firstPdf!.bytes, margins: cropMargins, pages })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-cropped.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'bates') {
        log(`Applying Bates numbering "${batesPrefix}${String(pnStart).padStart(batesDigits, '0')}"…`)
        const res = await runOp({
          op: 'bates',
          file: firstPdf!.bytes,
          prefix: batesPrefix,
          startAt: pnStart,
          digits: batesDigits,
          headerText: batesHeader,
          footerText: batesFooter,
          position: batesPos,
        })
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-bates.pdf`, bytes: res, mime: 'application/pdf' }])

      } else if (opId === 'unlock') {
        const encrypted = await PDFDocument.load(firstPdf!.bytes, { ignoreEncryption: true })
          .then(d => d.isEncrypted)
          .catch(() => firstPdf!.isEncrypted ?? true)
        if (!encrypted) {
          setRunErr('This PDF has no password protection — it is already unlocked.')
          return
        }
        log('Decrypting PDF locally…')
        const res = await unlockPdfDocument(firstPdf!.bytes, unlockPassword)
        log(`Done — ${fmtSize(res.length)}`)
        publishResult([{ name: `${stem}-unlocked.pdf`, bytes: res, mime: 'application/pdf' }])
      }
      produced = true
      setLastRunSig(currentSig)
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/, '')
      log(`✗ ${msg}`); setRunErr(msg)
    } finally {
      if (!produced) setLastRunSig(null)
      setRunning(false)
    }
  }

  const undo = () => { setResult(null); setLastRunSig(null); setCustomNames({}); setCustomZipName(null); setLogs([]); setRunErr(null); setPreviewIndex(null) }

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

  const alreadyDone = !!result && lastRunSig === currentSig
  const canRun = !running && !alreadyDone && (opId === 'merge' ? pdfs.length >= 2 : !!firstPdf)

  // ── Page-grid badge derivation (live, from current option state) ──────────

  const pc = firstPdf?.pageCount ?? 0
  let gridBadge: ((i: number) => { kind: 'remove' | 'extract' | 'rotate'; label?: string } | null) | undefined
  let splitAfterSet: Set<number> | undefined

  if (opId === 'split') {
    splitAfterSet = new Set(parseSplitIndices(pageRange, pc))
  } else if (opId === 'extract') {
    const pages = new Set(parsePageRanges(pageRange, pc))
    gridBadge = i => pages.has(i) ? { kind: 'extract' } : null
  } else if (opId === 'remove') {
    const pages = new Set(parsePageRanges(pageRange, pc))
    gridBadge = i => pages.has(i) ? { kind: 'remove' } : null
  } else if (opId === 'rotate') {
    const pages = rotatePages === 'all'
      ? new Set(Array.from({ length: pc }, (_, i) => i))
      : new Set(parsePageRanges(rotatePages, pc))
    gridBadge = i => pages.has(i) ? { kind: 'rotate', label: `${rotateAngle}°` } : null
  }

  const hasResultPreview = Boolean(result && previewIndex !== null && result.files[previewIndex])
  const showPagePreview = !isMulti && !!firstPdf && firstPdf.docId !== '' && firstPdf.pageSizes.length > 0 && !hasResultPreview
  const { requestLeave, leaveModal } = useLeaveGuard(pdfs.length > 0 || result !== null, onBack)

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className={styles.page}>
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
            <span className={styles.toolName}>{meta.label}</span>
            <span className={styles.toolNote}>{meta.note}</span>
          </div>
        </div>
        <DesignerCredit />
        <div className={styles.headerActions}>
          <ThemeToggleButton compact />
          <span className={styles.badge}>LOCAL</span>
        </div>
      </header>

      <div className={styles.body}>
        {/* ── Upload column ── */}
        <section className={`${styles.col} ${styles.colWide}`}>
          <div className={styles.secHeader}>
            <h2 className={styles.secLabel}>{isMulti ? 'Upload PDFs' : 'Upload PDF'}</h2>
            {(pdfs.length > 0 || result) && (
              <button
                className={styles.refreshBtn}
                onClick={resetAll}
                title="Clear uploaded documents and start fresh"
              >
                <span className={styles.refreshIcon}>↻</span> Reset
              </button>
            )}
          </div>

          {pdfs.length === 0 ? (
            <DropZone
              label={isMulti ? 'Drop PDFs here' : 'Drop your PDF here'}
              multi={isMulti}
              onFiles={loadPdfs}
            />
          ) : (
            <div className={styles.fileListWrap}>
              <ul className={styles.fileList}>
                {pdfs.map((p, i) => {
                  const canReorder = isMulti && pdfs.length > 1
                  return (
                    <li
                      key={`${p.docId}-${i}`}
                      draggable={canReorder}
                      onDragStart={e => { if (!canReorder) return; setDragIdx(i); e.dataTransfer.effectAllowed = 'move' }}
                      onDragOver={e => { if (!canReorder || dragIdx === null) return; e.preventDefault(); setDragOverIdx(i) }}
                      onDragLeave={() => { if (dragOverIdx === i) setDragOverIdx(null) }}
                      onDrop={e => {
                        e.preventDefault()
                        if (dragIdx !== null && dragIdx !== i) movePdf(dragIdx, i)
                        setDragIdx(null); setDragOverIdx(null)
                      }}
                      onDragEnd={() => { setDragIdx(null); setDragOverIdx(null) }}
                      className={`${styles.fileRow} ${dragIdx === i ? styles.fileRowDragging : ''} ${dragOverIdx === i && dragIdx !== i ? styles.fileRowDragOver : ''}`}
                    >
                      {canReorder && <span className={styles.dragGrip} title="Drag to reorder">⋮⋮</span>}
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#dc2626" strokeWidth="1.8">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                        <polyline points="14 2 14 8 20 8"/>
                      </svg>
                      <span className={styles.fileName}>{p.name}</span>
                      <span className={styles.fileMeta}>{p.pageCount}p · {fmtSize(p.bytes.length)}</span>
                      {canReorder && (
                        <span className={styles.reorderBtns}>
                          <button
                            type="button"
                            className={styles.moveBtn}
                            disabled={i === 0}
                            onClick={() => movePdf(i, i - 1)}
                            title="Move up"
                            aria-label="Move up"
                          >↑</button>
                          <button
                            type="button"
                            className={styles.moveBtn}
                            disabled={i === pdfs.length - 1}
                            onClick={() => movePdf(i, i + 1)}
                            title="Move down"
                            aria-label="Move down"
                          >↓</button>
                        </span>
                      )}
                      <button className={styles.removeBtn} onClick={() => removePdf(i)} aria-label="Remove">×</button>
                    </li>
                  )
                })}
              </ul>
              {isMulti && (
                <label className={styles.addMoreBtn}>
                  <input type="file" accept=".pdf,application/pdf" multiple className={styles.hidden}
                    onChange={e => {
                      if (e.target.files) {
                        const arr = Array.from(e.target.files).filter(f => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf')
                        if (arr.length) loadPdfs(arr)
                      }
                      e.currentTarget.value = ''
                    }} />
                  + Add more PDFs
                </label>
              )}
              {!isMulti && (
                <label className={styles.changeBtn}>
                  <input type="file" accept=".pdf,application/pdf" className={styles.hidden}
                    onChange={e => {
                      if (e.target.files?.[0]) {
                        const f = e.target.files[0]
                        if (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf') loadPdfs([f])
                      }
                      e.currentTarget.value = ''
                    }} />
                  Change file
                </label>
              )}
            </div>
          )}

          {loading && <p className={styles.hint}>Opening PDF…</p>}
          {pdfError && <p className={styles.errMsg}>{pdfError}</p>}
          {firstPdf && (
            <p className={styles.hint}>
              {isMulti
                ? `${pdfs.length} PDF${pdfs.length !== 1 ? 's' : ''} · ${pdfs.reduce((s, p) => s + p.pageCount, 0)} total pages`
                : `${firstPdf.pageCount} page${firstPdf.pageCount !== 1 ? 's' : ''} detected`}
            </p>
          )}

          {/* ── Output preview replaces original preview once processed ── */}
          {result && previewIndex !== null && result.files[previewIndex] && (() => {
            const pf = result.files[previewIndex]
            const pKind = previewKind(pf.mime)
            const pName = fileNameFor(previewIndex, pf.name)
            return (
              <div className={styles.previewPanel}>
                <div className={styles.previewHeader}>
                  <span className={styles.previewTitle}>
                    <span style={{ color: '#15803d', fontWeight: 700, marginRight: 6 }}>✓ Edited Output:</span>
                    <strong>{pName}</strong>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {result.files.length > 1 && result.files.map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={`${styles.pill} ${previewIndex === idx ? styles.pillOn : ''}`}
                        onClick={() => setPreviewIndex(idx)}
                      >
                        Part {idx + 1}
                      </button>
                    ))}
                    {pKind === 'pdf' && (
                      <button
                        type="button"
                        className={styles.previewCloseBtn}
                        onClick={async () => {
                          const f = new File([pf.bytes.slice().buffer], pName, { type: 'application/pdf' })
                          await openFile(f)
                          onBack()
                        }}
                        title="Open this processed PDF in the full interactive PDF Editor"
                      >
                        Edit PDF →
                      </button>
                    )}
                    {!isMulti && (
                      <button
                        type="button"
                        className={styles.previewCloseBtn}
                        onClick={() => setPreviewIndex(null)}
                        aria-label="Show original document"
                      >
                        Show original
                      </button>
                    )}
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

          {showPagePreview && (
            <PagePreview
              docId={firstPdf!.docId}
              pageSizes={firstPdf!.pageSizes}
              badge={gridBadge}
              splitAfter={splitAfterSet}
              onPageClick={
                opId === 'extract' || opId === 'remove' || opId === 'crop'
                  ? (idx) => {
                      const next = new Set(parsePageRanges(pageRange, pc))
                      if (next.has(idx)) next.delete(idx)
                      else next.add(idx)
                      setPageRange(formatPageList(Array.from(next)))
                    }
                  : opId === 'split'
                    ? (idx) => {
                        if (idx >= pc - 1) return
                        const next = new Set(parseSplitIndices(pageRange, pc))
                        if (next.has(idx)) next.delete(idx)
                        else next.add(idx)
                        setPageRange(Array.from(next).sort((a, b) => a - b).map(n => n + 1).join(', '))
                      }
                    : opId === 'rotate'
                      ? (idx) => {
                          const base = rotatePages === 'all' ? [] : parsePageRanges(rotatePages, pc)
                          const next = new Set(base)
                          if (next.has(idx)) next.delete(idx)
                          else next.add(idx)
                          const formatted = formatPageList(Array.from(next))
                          setRotatePages(formatted)
                        }
                      : undefined
              }
              pageOrder={opId === 'reorder' ? parseReorderInput(newOrder, pc) : undefined}
              onReorderPages={
                opId === 'reorder'
                  ? (nextOrder) => setNewOrder(nextOrder.map(i => i + 1).join(', '))
                  : undefined
              }
              hintText={
                opId === 'reorder'
                  ? 'Drag cards or use arrows to reorder'
                  : opId === 'extract' || opId === 'remove' || opId === 'crop' || opId === 'rotate'
                    ? 'Click any page to select'
                    : opId === 'split'
                      ? 'Click page to toggle split cut'
                      : undefined
              }
            />
          )}
        </section>

        {/* ── Options + run column ── */}
        <section className={`${styles.col} ${styles.colNarrow}`}>
          {/* ── Operation-specific options ── */}
          {(opId === 'split') && (() => {
            const bad = findOutOfRangePages(pageRange, pc)
            return (
              <div className={styles.optBox}>
                <h2 className={styles.secLabel}>Split after page</h2>
                <input
                  className={styles.textInput}
                  placeholder={`e.g. "3, 7" or click thumbnails${firstPdf ? ` (${firstPdf.pageCount} pages)` : ''}`}
                  value={pageRange}
                  onChange={e => setPageRange(e.target.value)}
                />
                {bad.length > 0 && pc > 0 ? (
                  <p className={styles.optHint} style={{ color: '#dc2626', fontWeight: 500 }}>
                    {formatOutOfRangeError(bad, pc)}
                  </p>
                ) : (
                  <p className={styles.optHint}>Click thumbnails on the left or enter split points. &quot;3&quot; creates pages 1–3 and 4–end.</p>
                )}
              </div>
            )
          })()}

          {(opId === 'extract' || opId === 'remove') && (() => {
            const bad = findOutOfRangePages(pageRange, pc)
            const sel = parsePageRanges(pageRange, pc)
            const selLabels = sel.map(n => n + 1).join(', ')
            const removesAll = opId === 'remove' && pc > 0 && sel.length >= pc
            return (
              <div className={styles.optBox}>
                <h2 className={styles.secLabel}>{opId === 'extract' ? 'Pages to extract (keep only these)' : 'Pages to remove (delete these)'}</h2>
                <input
                  className={styles.textInput}
                  placeholder={`e.g. "1-3, 5" or click thumbnails${firstPdf ? ` (${firstPdf.pageCount} pages)` : ''}`}
                  value={pageRange}
                  onChange={e => setPageRange(e.target.value)}
                />
                {bad.length > 0 && pc > 0 ? (
                  <p className={styles.optHint} style={{ color: '#dc2626', fontWeight: 500 }}>
                    {formatOutOfRangeError(bad, pc)}
                  </p>
                ) : removesAll ? (
                  <p className={styles.optHint} style={{ color: '#dc2626', fontWeight: 500 }}>
                    You can&apos;t remove all pages. Leave at least one page.
                  </p>
                ) : (
                  <p className={styles.optHint}>
                    {opId === 'extract'
                      ? (sel.length > 0 && pc > 0
                          ? `Keeps ONLY page(s) ${selLabels} → output has ${sel.length} of ${pc} pages.`
                          : 'Click page thumbnails on the left or type ranges (e.g. 1-3, 5).')
                      : (sel.length > 0 && pc > 0
                          ? `Deletes page(s) ${selLabels} → output keeps ${Math.max(0, pc - sel.length)} of ${pc} pages.`
                          : 'Click page thumbnails on the left to mark pages for deletion.')}
                  </p>
                )}
              </div>
            )
          })()}

          {opId === 'reorder' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>New page order</h2>
              <input
                className={styles.textInput}
                placeholder={firstPdf ? `e.g. "${Array.from({length: firstPdf.pageCount}, (_, i) => i + 1).reverse().join(', ')}" to reverse` : 'Drag thumbnails or enter order'}
                value={newOrder}
                onChange={e => setNewOrder(e.target.value)}
              />
              <p className={styles.optHint}>
                {firstPdf ? `Drag page thumbnails on the left (or use ←/→) — order updates live for all ${firstPdf.pageCount} pages.` : 'Drag thumbnails or enter all page numbers in new order.'}
              </p>
            </div>
          )}

          {opId === 'rotate' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Rotation</h2>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Angle</span>
                <div className={styles.pills}>
                  {([90, 180, 270] as const).map(a => (
                    <button key={a} className={`${styles.pill} ${rotateAngle === a ? styles.pillOn : ''}`} onClick={() => setRotateAngle(a)}>
                      {a}°
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Pages</span>
                <div className={styles.pills}>
                  <button className={`${styles.pill} ${rotatePages === 'all' ? styles.pillOn : ''}`} onClick={() => setRotatePages('all')}>
                    All pages
                  </button>
                  <button className={`${styles.pill} ${rotatePages !== 'all' ? styles.pillOn : ''}`} onClick={() => setRotatePages(rotatePages === 'all' ? '' : rotatePages)}>
                    Specific pages
                  </button>
                </div>
              </div>
              {rotatePages !== 'all' && (
                <input
                  className={styles.textInput}
                  placeholder={`e.g. "1, 3-5"${firstPdf ? ` (${firstPdf.pageCount} pages total)` : ''}`}
                  value={rotatePages}
                  onChange={e => setRotatePages(e.target.value)}
                />
              )}
            </div>
          )}

          {opId === 'watermark' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Watermark options</h2>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Text</span>
                <input className={styles.textInput} value={wmText} onChange={e => setWmText(e.target.value)} placeholder="Watermark text" style={{ flex: 1 }} />
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Position</span>
                <select className={styles.select} value={wmPos} onChange={e => setWmPos(e.target.value as WatermarkPos)}>
                  <option value="diagonal">Diagonal (centre)</option>
                  <option value="center">Centre</option>
                  <option value="top-left">Top left</option>
                  <option value="top-right">Top right</option>
                  <option value="bottom-left">Bottom left</option>
                  <option value="bottom-right">Bottom right</option>
                </select>
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Opacity</span>
                <div className={styles.pills}>
                  {[{l:'Light', v:0.15}, {l:'Medium', v:0.3}, {l:'Strong', v:0.55}].map(o => (
                    <button key={o.v} className={`${styles.pill} ${wmOpacity === o.v ? styles.pillOn : ''}`} onClick={() => setWmOpacity(o.v)}>
                      {o.l}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {opId === 'pageNumbers' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Page number options</h2>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Start at</span>
                <input
                  className={styles.textInput}
                  type="number" min={1} value={pnStart}
                  onChange={e => setPnStart(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  style={{ width: 80 }}
                />
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Style</span>
                <div className={styles.pills}>
                  <button type="button" className={`${styles.pill} ${pnStyle === 'number' ? styles.pillOn : ''}`} onClick={() => setPnStyle('number')}>1, 2, 3</button>
                  <button type="button" className={`${styles.pill} ${pnStyle === 'page_of_total' ? styles.pillOn : ''}`} onClick={() => setPnStyle('page_of_total')}>Page 1 of N</button>
                  <button type="button" className={`${styles.pill} ${pnStyle === 'slash_total' ? styles.pillOn : ''}`} onClick={() => setPnStyle('slash_total')}>1 / N</button>
                </div>
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Size</span>
                <div className={styles.pills}>
                  {[
                    { label: '10pt', size: 10 },
                    { label: '14pt', size: 14 },
                    { label: '18pt', size: 18 },
                    { label: '24pt', size: 24 },
                  ].map(opt => (
                    <button
                      key={opt.size}
                      type="button"
                      className={`${styles.pill} ${pnSize === opt.size ? styles.pillOn : ''}`}
                      onClick={() => setPnSize(opt.size)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Position</span>
                <select className={styles.select} value={pnPos} onChange={e => setPnPos(e.target.value as PageNumberPos)}>
                  <option value="bottom-center">Bottom centre</option>
                  <option value="bottom-right">Bottom right</option>
                  <option value="bottom-left">Bottom left</option>
                  <option value="top-center">Top centre</option>
                  <option value="top-right">Top right</option>
                  <option value="top-left">Top left</option>
                </select>
              </div>
              <p className={styles.optHint}>
                Stamps readable {pnSize}pt numbers ({pnStyle === 'page_of_total' ? `Page ${pnStart} of N` : pnStyle === 'slash_total' ? `${pnStart} / N` : `${pnStart}, ${pnStart + 1}…`}) onto every page; preview updates on completion.
              </p>
            </div>
          )}

          {opId === 'compress' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Compression profile</h2>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Level</span>
                <div className={styles.pills}>
                  {([
                    { id: 'recommended', label: 'Recommended', hint: 'Balanced quality and size reduction' },
                    { id: 'extreme',     label: 'Extreme',     hint: 'Aggressive image compression and reduction' },
                    { id: 'low',         label: 'Low',         hint: 'Lossless stream packing only' },
                  ] as const).map(lvl => (
                    <button
                      key={lvl.id}
                      className={`${styles.pill} ${compressLevel === lvl.id ? styles.pillOn : ''}`}
                      onClick={() => setCompressLevel(lvl.id)}
                      title={lvl.hint}
                    >
                      {lvl.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.optRow} style={{ marginTop: '0.2rem' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.8rem', color: 'var(--ink)' }}>
                  <input
                    type="checkbox"
                    checked={removeMeta}
                    onChange={e => setRemoveMeta(e.target.checked)}
                    style={{ accentColor: '#993d31', cursor: 'pointer' }}
                  />
                  <span>Strip metadata & XML history (smaller file, private)</span>
                </label>
              </div>
            </div>
          )}

          {opId === 'crop' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Crop margins (PDF points · 72pt = 1 in)</h2>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {(['top', 'right', 'bottom', 'left'] as const).map(side => (
                  <label key={side} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 12 }}>
                    <span style={{ textTransform: 'capitalize' }}>{side}</span>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      className={styles.textInput}
                      style={{ width: 70 }}
                      value={cropMargins[side]}
                      onChange={e => setCropMargins(m => ({ ...m, [side]: Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                    />
                  </label>
                ))}
              </div>
              <input
                className={styles.textInput}
                placeholder="Pages (optional, e.g. 1-3 — blank = all)"
                value={pageRange}
                onChange={e => setPageRange(e.target.value)}
                style={{ marginTop: 8 }}
              />
            </div>
          )}

          {opId === 'bates' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Bates & Header / Footer</h2>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Prefix</span>
                <input className={styles.textInput} value={batesPrefix} onChange={e => setBatesPrefix(e.target.value)} placeholder="INV-" style={{ flex: 1 }} />
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Start / Digits</span>
                <input type="number" min={1} className={styles.textInput} value={pnStart} onChange={e => setPnStart(Math.max(1, parseInt(e.target.value, 10) || 1))} style={{ width: 65 }} />
                <input type="number" min={1} max={8} className={styles.textInput} value={batesDigits} onChange={e => setBatesDigits(Math.max(1, Math.min(8, parseInt(e.target.value, 10) || 4)))} style={{ width: 55 }} title="Zero-pad digits" />
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Position</span>
                <select className={styles.select} value={batesPos} onChange={e => setBatesPos(e.target.value as typeof batesPos)}>
                  <option value="bottom-right">Bottom right</option>
                  <option value="bottom-center">Bottom center</option>
                  <option value="bottom-left">Bottom left</option>
                  <option value="top-right">Top right</option>
                  <option value="top-left">Top left</option>
                </select>
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Header</span>
                <input className={styles.textInput} value={batesHeader} onChange={e => setBatesHeader(e.target.value)} placeholder="Optional header text" style={{ flex: 1 }} />
              </div>
              <div className={styles.optRow}>
                <span className={styles.optLabel}>Footer</span>
                <input className={styles.textInput} value={batesFooter} onChange={e => setBatesFooter(e.target.value)} placeholder="Optional footer text" style={{ flex: 1 }} />
              </div>
            </div>
          )}

          {opId === 'unlock' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>PDF Password</h2>
              {firstPdf && firstPdf.isEncrypted === false && (
                <p className={styles.optHint} style={{ color: '#b45309', fontWeight: 500, marginBottom: 8 }}>
                  This PDF has no password protection — it is already unlocked.
                </p>
              )}
              <input
                type="password"
                className={styles.textInput}
                value={unlockPassword}
                onChange={e => setUnlockPassword(e.target.value)}
                placeholder="Enter document open password (if required)"
              />
              <p className={styles.optHint}>Unlocks password-protected PDFs locally and saves an open copy.</p>
            </div>
          )}

          {opId === 'flatten' && (
            <div className={styles.optBox}>
              <h2 className={styles.secLabel}>Flatten Document</h2>
              <p className={styles.optHint}>Converts filled form inputs permanently into non-editable PDF content.</p>
            </div>
          )}

          {/* ── Run button ── */}
          <button className={styles.runBtn} disabled={!canRun} onClick={run}>
            {running ? 'Processing…' : alreadyDone ? (opId === 'merge' ? '✓ Merged' : '✓ Complete') : meta.label + ' →'}
          </button>

          {running && <div className={styles.progressBar}><div className={styles.progressFill} /></div>}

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
                  const isDone = text.toLowerCase().includes('done') || text.toLowerCase().includes('complete') || text.startsWith('✓')
                  return (
                    <div key={i} className={`${styles.termLine} ${isLast ? styles.termLast : ''} ${isDone ? styles.termSuccess : ''}`}>
                      {time && <span className={styles.termTime}>{time}</span>}
                      <span className={styles.termMsg}>{text}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {runErr && <p className={styles.errMsg}>{runErr}</p>}

          {/* ── Result / preview / download ── */}
          {result && (
            <div className={styles.resultBox}>
              <p className={styles.resultTitle}>
                {result.files.length === 1 ? `${meta.label} complete` : `${result.files.length} files ready`}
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
                <div className={styles.zipRow}>
                  <EditableFileName
                    value={zipName}
                    onChange={setCustomZipName}
                    ariaLabel="ZIP archive file name"
                  />
                </div>
              )}
              <div className={styles.resultActions}>
                {result.files.length > 1 && (
                  <button className={styles.downloadAllBtn} onClick={downloadAll}>
                    <svg className={styles.dlArrow} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span>Download all as ZIP</span>
                  </button>
                )}
                <button className={styles.undoBtn} onClick={undo}>↺ Undo / try again</button>
              </div>
            </div>
          )}
        </section>
      </div>
      <SiteFooter />
      {leaveModal}
    </div>
  )
}
