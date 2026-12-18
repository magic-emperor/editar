import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import fontkit from '@pdf-lib/fontkit'
import { useEditStore } from '../../lib/editStore'
import { loadPageTextLayer, forceScanPageOcr, getCachedTextLayer } from '../../lib/textLayer'
import { getEmbeddedFontBytes, preloadPageFonts } from '../../lib/textExtract'
import { textColorAt } from '../../lib/pdfEngine'
import { classifyFamily } from '../../lib/fontClassify'
import { initEditSession, getPageModel, commitLineEdit, commitRunV2Edit, redactArea, type SplitSegmentSpec } from '../../lib/editEngine/editEngine'
import type { PageModel, EditLine, EditRun } from '../../lib/editEngine/types'
// DISABLED (true-edit A6): IntelliFont's visual matcher (identify_from_buffer) returns
// wrong families for every Latin font tested — see phase0/PHASE0_REPORT.md §5
// ("Architecture constraint #2"). classifyFamily from the embedded font's own name table
// (below) is the documented workaround and needs no visual matching or wasm call.
// import { identifyFont } from '../../lib/intellifont'
import type { EditOp, EditRect, EditStyle, PageTextLayer, RGB, TextItem } from '../../lib/types'
import { computeSnapPosition, type SnapRect } from '../../lib/snapGuides'
import { EditControls } from './EditControls'
import styles from './EditLayer.module.css'

interface Props {
  docId:     string
  bytes:     Uint8Array
  password?: string | null
  pageIndex: number
  zoom:      number
  ptToPx:    number
  active:    boolean
}

const uuid = () =>
  (globalThis.crypto?.randomUUID?.() ?? `e${Date.now()}-${Math.random().toString(36).slice(2)}`)

const rgbCss = ([r, g, b]: RGB) => `rgb(${r * 255},${g * 255},${b * 255})`

function styleFromItem(it: TextItem): EditStyle {
  const { family, bold, italic } = classifyFamily(it.fontName)
  return { size: it.h, color: [0, 0, 0], bold, italic, family, fontName: it.fontName }
}
const DEFAULT_STYLE: EditStyle = { size: 10, color: [0, 0, 0], bold: false, italic: false, family: 'sans' }

// ─── Real text/background colour sampling (true-edit A5) ──────────────────────
//
// Replaces the hard-coded black text / white cover box with colours read from the
// already-rendered page canvas (post-A1, so the bytes are correct RGBA).

function median(nums: number[]): number {
  if (nums.length === 0) return 0
  const s = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
const luminance = (r: number, g: number, b: number) => (0.299 * r + 0.587 * g + 0.114 * b) / 255

// Accumulates per-channel samples and reduces them to a median RGB (0..1).
class ColorAccumulator {
  private readonly r: number[] = []; private readonly g: number[] = []; private readonly b: number[] = []
  add(r: number, g: number, b: number): void { this.r.push(r); this.g.push(g); this.b.push(b) }
  get count(): number { return this.r.length }
  medianRgb255(): [number, number, number] { return [median(this.r), median(this.g), median(this.b)] }
  medianRgb01(): RGB { const [r, g, b] = this.medianRgb255(); return [r / 255, g / 255, b / 255] }
}

type PixelAt = (gx: number, gy: number) => [number, number, number]

/**
 * Sample a word's real text colour and background colour from the rendered page canvas.
 * bg = median colour of a 1px ring just outside `box`; text colour = median of the
 * pixels inside `box` whose luminance differs from bg's by more than 40%. `box` is in
 * PDF points, top-left origin (same space as TextItem/EditRect).
 */
function sampleColors(
  canvas: HTMLCanvasElement, pageWidth: number, pageHeight: number, box: EditRect,
): { bg: RGB; color: RGB } | null {
  if (pageWidth <= 0 || pageHeight <= 0 || canvas.width <= 0 || canvas.height <= 0) return null
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  const sx = canvas.width  / pageWidth
  const sy = canvas.height / pageHeight
  const clampX = (v: number) => Math.max(0, Math.min(canvas.width  - 1, Math.round(v)))
  const clampY = (v: number) => Math.max(0, Math.min(canvas.height - 1, Math.round(v)))
  const left   = clampX(box.x * sx)
  const top    = clampY(box.y * sy)
  const right  = clampX((box.x + box.w) * sx)
  const bottom = clampY((box.y + box.h) * sy)
  // One extra pixel on each side so the "ring just outside the box" is in the same read.
  const rLeft = clampX(left - 1), rTop = clampY(top - 1)
  const rRight = clampX(right + 1), rBottom = clampY(bottom + 1)
  const rw = Math.max(1, rRight - rLeft + 1), rh = Math.max(1, rBottom - rTop + 1)

  let data: Uint8ClampedArray
  try { data = ctx.getImageData(rLeft, rTop, rw, rh).data } catch { return null }
  const at: PixelAt = (gx, gy) => {
    const i = ((gy - rTop) * rw + (gx - rLeft)) * 4
    return [data[i], data[i + 1], data[i + 2]]
  }

  const ring = new ColorAccumulator()
  for (let gx = rLeft; gx <= rRight; gx++) { ring.add(...at(gx, rTop)); ring.add(...at(gx, rBottom)) }
  for (let gy = rTop + 1; gy < rBottom; gy++) { ring.add(...at(rLeft, gy)); ring.add(...at(rRight, gy)) }
  const [bgR, bgG, bgB] = ring.medianRgb255()
  const bg = ring.medianRgb01()
  const bgLum = luminance(bgR, bgG, bgB)

  // Anti-aliased edge pixels drag a plain median toward the background (black text read
  // as ~#383838), so keep only the strongest-contrast quarter of the ink pixels.
  const inkPx: { r: number; g: number; b: number; d: number }[] = []
  for (let gy = top; gy <= bottom; gy++) {
    for (let gx = left; gx <= right; gx++) {
      const [r, g, b] = at(gx, gy)
      const d = Math.abs(luminance(r, g, b) - bgLum)
      if (d > 0.4) inkPx.push({ r, g, b, d })
    }
  }
  inkPx.sort((a, b) => b.d - a.d)
  const ink = new ColorAccumulator()
  for (const q of inkPx.slice(0, Math.max(1, Math.ceil(inkPx.length * 0.25)))) ink.add(q.r, q.g, q.b)
  // No contrasting ink found in the box — fall back to black rather than guess.
  const color: RGB = ink.count > 0 ? ink.medianRgb01() : [0, 0, 0]

  return { bg, color }
}

// Real family name from the embedded font's own OpenType name table (true-edit A6),
// used instead of IntelliFont's visual matcher — see the DISABLED import note above.
// pdf.js font refs are sometimes garbled (e.g. "g_d0_f1"); the font's own binary always
// carries its real name (postscriptName / familyName), which classifyFamily can read
// just as well as a clean name. Cached per fontName (parsing is not free).
const nameTableCache = new Map<string, string | null>()
function realFontName(fontName: string, bytes: Uint8Array): string | null {
  if (nameTableCache.has(fontName)) return nameTableCache.get(fontName)!
  let name: string | null = null
  try {
    const font = fontkit.create(bytes)
    name = font.postscriptName || font.familyName || null
  } catch { /* not a font fontkit can parse — fall through to null */ }
  nameTableCache.set(fontName, name)
  return name
}

// Preview FontFaces registered from the document's own font bytes, so the live editor
// preview renders in the real font (WYSIWYG with the exported result). Keyed by fontName.
const previewFonts = new Map<string, string>()
function registerPreviewFont(fontName: string, bytes: Uint8Array): string {
  const existing = previewFonts.get(fontName)
  if (existing) return existing
  const family = `emb_${fontName.replace(/[^a-z0-9_]/gi, '_')}`
  try {
    const ff = new FontFace(family, bytes as unknown as BufferSource)
    document.fonts.add(ff)
    ff.load().catch(() => {})
    previewFonts.set(fontName, family)
    return family
  } catch { return '' }
}

interface Editing {
  kind: 'replace' | 'add'
  bbox: EditRect
  coverBox?: EditRect
  initialBbox?: EditRect
  original: string
  value: string
  style: EditStyle
  initialStyle: EditStyle
  sourceId?: string
  baselineY?: number  // true-edit A3: real baseline from the source TextItem, top-origin points
  bg?: RGB  // true-edit A5: sampled background colour (replace only); undefined for 'add'
  initialCaret?: [number, number] // [startOffset, endOffset]
  activeTargetId?: string
  engineLineId?: string
  engineRunObjIndex?: number  // primary object index of the run(s) being edited
  engineRunObjIndices?: number[] // all contiguous sub-run object indices covered by this edit
  splitSegment?: SplitSegmentSpec // non-empty when editing one field inside a shared PDF text object
  userMoved?: boolean
  dragMode?: boolean
}

interface HitTarget {
  id: string
  line: EditLine
  runs: EditRun[]
  text: string
  left: number
  top: number
  right: number
  bottom: number
  baseline: number
  fontSize: number
  splitSegment?: SplitSegmentSpec
}

const BULLET_ONLY_RE = /^[•·▪▫◦‣⁃\-*–—]$/
const AMOUNT_TOK_RE = /(?:[$€£₹¥]\s*)?\d[\d,]*(?:\.\d+)?%?/g
const TRAILING_AMOUNT_RE = /^([A-Za-z][A-Za-z\s.%()/-]{0,24}?)\s+((?:[$€£₹¥]\s*)?\d[\d,]*(?:\.\d+)?%?)$/
const PROSE_TAIL_RE = /\b(?:in|on|at|to|of|for|by|over|under|per|and|or|the|a|an|no|line|page|unit|qty)$/i
const INVOICE_LABEL_RE = /\b(?:total|subtotal|sub-total|tax|vat|gst|amount|balance|due|discount|fee|price|net|gross|paid|shipping)\b/i

let _measureCtx: CanvasRenderingContext2D | null = null
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (_measureCtx) return _measureCtx
  if (typeof document === 'undefined') return null
  _measureCtx = document.createElement('canvas').getContext('2d')
  return _measureCtx
}

function measureRunRangeX(run: EditRun, startChar: number, endChar: number): { left: number; right: number } {
  const len = run.text.length
  if (len === 0) return { left: run.left, right: run.right }
  const runW = Math.max(0, run.right - run.left)
  const ctx = getMeasureCtx()
  if (ctx && runW > 0) {
    const { family, bold, italic } = classifyFamily(run.fontName || '')
    const emb = run.fontName ? previewFonts.get(run.fontName) : undefined
    const cssFam = emb || (family === 'serif' ? 'Georgia, serif' : family === 'mono' ? 'monospace' : 'sans-serif')
    ctx.font = `${bold ? 'bold ' : ''}${italic ? 'italic ' : ''}${run.fontSize || 10}px ${cssFam}`
    const totalW = ctx.measureText(run.text).width
    if (totalW > 0) {
      const preW = ctx.measureText(run.text.slice(0, startChar)).width
      const endW = ctx.measureText(run.text.slice(0, endChar)).width
      const left = startChar === 0 ? run.left : run.left + runW * (preW / totalW)
      const right = endChar === len ? run.right : run.left + runW * (endW / totalW)
      return { left: Math.min(left, right), right: Math.max(left, right) }
    }
  }
  return {
    left: run.left + runW * (startChar / len),
    right: run.left + runW * (endChar / len),
  }
}

/** Split a single multi-field text object into selectable sub-ranges (columns, "Label: Value", amounts). */
function findSingleRunSplits(text: string): { start: number; end: number }[] {
  if (!text || text.trim() === '') return []

  // Step 1: Split at 2+ consecutive spaces or tabs (tabular / spaced fields in one PDF object)
  const chunks: { start: number; end: number }[] = []
  const colGapRe = /\S+(?:\s\S+)*/g
  let m: RegExpExecArray | null
  while ((m = colGapRe.exec(text)) !== null) {
    chunks.push({ start: m.index, end: m.index + m[0].length })
  }
  if (chunks.length === 0) return []

  // Step 2: Within each chunk, split "Label: Value" and invoice numeric rows without fragmenting prose
  const out: { start: number; end: number }[] = []
  const pushValueSubSplits = (baseStart: number, val: string) => {
    const tTrimStart = val.length - val.trimStart().length
    const tTrimEnd = val.trimEnd().length
    const clean = val.slice(tTrimStart, tTrimEnd)
    const offset = baseStart + tTrimStart
    if (!clean) return

    // Case A: Multiple currency/number amounts on one short row (e.g. "Total 28,750.00 1,437.50 30,187.50")
    const toks = clean.match(AMOUNT_TOK_RE) ?? []
    const nonNumAlphaWords = clean
      .replace(AMOUNT_TOK_RE, ' ')
      .trim()
      .split(/\s+/)
      .filter(w => /[A-Za-z]/.test(w)).length

    if (toks.length >= 2 && nonNumAlphaWords <= 5) {
      let curStart = -1
      const wordRe = /\S+/g
      let wm: RegExpExecArray | null
      let lastWasNum = false
      while ((wm = wordRe.exec(clean)) !== null) {
        const w = wm[0]
        const isNum = /^(?:[$€£₹¥])?\d[\d,]*(?:\.\d+)?%?$/.test(w)
        if (curStart === -1) {
          curStart = wm.index
          lastWasNum = isNum
        } else if (isNum || lastWasNum) {
          out.push({ start: offset + curStart, end: offset + clean.slice(0, wm.index).trimEnd().length })
          curStart = wm.index
          lastWasNum = isNum
        }
      }
      if (curStart !== -1) out.push({ start: offset + curStart, end: offset + clean.length })
      return
    }

    // Case B: "Subtotal 28,750.00" or "VAT 5%" (single short invoice label + amount)
    const tm = clean.match(TRAILING_AMOUNT_RE)
    if (tm) {
      const label = tm[1]
      const amount = tm[2]
      const wordCount = label.trim().split(/\s+/).length
      const hasInvoiceCue = /[.$€£₹¥%]/.test(amount) || INVOICE_LABEL_RE.test(label)
      if (!label.includes(',') && wordCount <= 3 && !PROSE_TAIL_RE.test(label.trim()) && hasInvoiceCue) {
        const amtStart = clean.length - amount.length
        out.push({ start: offset, end: offset + label.trimEnd().length })
        out.push({ start: offset + amtStart, end: offset + clean.length })
        return
      }
    }

    out.push({ start: offset, end: offset + clean.length })
  }

  for (const c of chunks) {
    const chunkStr = text.slice(c.start, c.end)
    const colonSpaceM = chunkStr.match(/^([^:\n]{1,32}:)(\s+)(.+)$/)
    const leadingColonM = !colonSpaceM ? chunkStr.match(/^(:)(\s*\S.*)$/) : null
    const spaceBeforeColonM = !colonSpaceM && !leadingColonM ? chunkStr.match(/^([A-Za-z][^:\n]{0,28}?\s+:)(\s*\S.*)$/) : null

    if (colonSpaceM && /[A-Za-z]/.test(colonSpaceM[1]) && !/^https?:$/i.test(colonSpaceM[1]) && !/^\d+:$/.test(colonSpaceM[1])) {
      const labelEnd = c.start + colonSpaceM[1].length
      out.push({ start: c.start, end: labelEnd })
      pushValueSubSplits(labelEnd + colonSpaceM[2].length, colonSpaceM[3])
    } else if (leadingColonM) {
      out.push({ start: c.start, end: c.start + 1 })
      pushValueSubSplits(c.start + 1, leadingColonM[2])
    } else if (spaceBeforeColonM) {
      const labelEnd = c.start + spaceBeforeColonM[1].length
      out.push({ start: c.start, end: labelEnd })
      pushValueSubSplits(labelEnd, spaceBeforeColonM[2])
    } else {
      pushValueSubSplits(c.start, chunkStr)
    }
  }
  return out
}

function runsSharePhraseStyle(a: EditRun, b: EditRun): boolean {
  if (BULLET_ONLY_RE.test(a.text.trim()) || BULLET_ONLY_RE.test(b.text.trim())) return false
  const gap = b.left - a.right
  const maxGap = Math.max(3.5, Math.min(a.fontSize, b.fontSize) * 0.55)
  if (gap > maxGap) return false
  if (Math.abs(a.fontSize - b.fontSize) > Math.max(1, a.fontSize * 0.12)) return false
  if (
    Math.abs(a.color[0] - b.color[0]) > 15 ||
    Math.abs(a.color[1] - b.color[1]) > 15 ||
    Math.abs(a.color[2] - b.color[2]) > 15
  ) return false
  const ca = classifyFamily(a.fontName || '')
  const cb = classifyFamily(b.fontName || '')
  return ca.bold === cb.bold && ca.italic === cb.italic
}

/** Break editable PDFium lines into tight per-field / per-phrase interactive targets. */
function buildHitTargets(lines: EditLine[]): HitTarget[] {
  interface Atom {
    id: string
    run: EditRun
    text: string
    left: number
    top: number
    right: number
    bottom: number
    isolated: boolean
    splitSegment?: SplitSegmentSpec
  }

  const targets: HitTarget[] = []

  for (const line of lines) {
    // Skip non-editable rotated watermarks (e.g. diagonal "SAMPLE - FOR TESTING ONLY")
    if (!line.editable || line.runs.length === 0) continue

    // Flatten every run into tight visual atoms first so space-padded multi-run
    // table headers ("Description    " + "Amount   " + "VAT %") never collapse together.
    const atoms: Atom[] = []
    for (const run of line.runs) {
      if (!run.editable) continue
      if (run.parts && run.parts.length > 0) {
        const multi = run.parts.length > 1
        run.parts.forEach((part, pIdx) => {
          atoms.push({
            id: `${line.id}-r${run.index}-p${pIdx}`,
            run,
            text: part.text,
            left: part.left,
            top: part.top,
            right: Math.max(part.right, part.left + 4),
            bottom: part.bottom,
            isolated: multi,
            ...(multi ? {
              splitSegment: {
                deltaSegX: part.left - run.left,
                siblings: run.parts!
                  .filter((_, j) => j !== pIdx)
                  .map(sib => ({ text: sib.text, deltaX: sib.left - run.left })),
              },
            } : {}),
          })
        })
        continue
      }

      const segs = findSingleRunSplits(run.text)
      if (segs.length > 1) {
        const measured = segs.map(seg => ({
          text: run.text.slice(seg.start, seg.end),
          bounds: measureRunRangeX(run, seg.start, seg.end),
        }))
        measured.forEach((m, sIdx) => {
          atoms.push({
            id: `${line.id}-r${run.index}-s${sIdx}`,
            run,
            text: m.text,
            left: m.bounds.left,
            top: run.top,
            right: Math.max(m.bounds.right, m.bounds.left + 4),
            bottom: run.bottom,
            isolated: true,
            splitSegment: {
              deltaSegX: m.bounds.left - run.left,
              siblings: measured
                .filter((_, j) => j !== sIdx)
                .map(sib => ({ text: sib.text, deltaX: sib.bounds.left - run.left })),
            },
          })
        })
        continue
      }

      atoms.push({
        id: `${line.id}-r${run.index}`,
        run,
        text: run.text,
        left: run.left,
        top: run.top,
        right: run.right,
        bottom: run.bottom,
        isolated: false,
      })
    }

    let group: Atom[] = []
    const flushGroup = () => {
      if (group.length === 0) return
      if (group.length === 1 && group[0].splitSegment) {
        const a = group[0]
        targets.push({
          id: a.id,
          line,
          runs: [a.run],
          text: a.text,
          left: a.left,
          top: a.top,
          right: a.right,
          bottom: a.bottom,
          baseline: a.run.baseline,
          fontSize: a.run.fontSize,
          splitSegment: a.splitSegment,
        })
      } else {
        const runs = group.map(a => a.run)
        const text = group.length === 1
          ? group[0].text
          : group.reduce((acc, a, i) => {
              if (i === 0) return a.text
              const prev = group[i - 1]
              return acc + (a.left - prev.right > prev.run.fontSize * 0.1 ? ' ' : '') + a.text
            }, '')
        targets.push({
          id: group.length === 1 ? group[0].id : `${line.id}-r${runs[0].index}-${runs[runs.length - 1].index}`,
          line,
          runs,
          text,
          left: Math.min(...group.map(a => a.left)),
          top: Math.min(...group.map(a => a.top)),
          right: Math.max(...group.map(a => a.right)),
          bottom: Math.max(...group.map(a => a.bottom)),
          baseline: runs[0].baseline,
          fontSize: runs[0].fontSize,
        })
      }
      group = []
    }

    for (const atom of atoms) {
      if (group.length === 0) {
        group.push(atom)
        continue
      }
      const prev = group[group.length - 1]
      const prevRunLike: EditRun = { ...prev.run, left: prev.left, right: prev.right, top: prev.top, bottom: prev.bottom }
      const nextRunLike: EditRun = { ...atom.run, left: atom.left, right: atom.right, top: atom.top, bottom: atom.bottom }
      if (!prev.isolated && !atom.isolated && runsSharePhraseStyle(prevRunLike, nextRunLike)) {
        group.push(atom)
      } else {
        flushGroup()
        group.push(atom)
      }
    }
    flushGroup()
  }

  // Paint largest hit boxes first so tight smaller fields sit cleanly on top in DOM order
  targets.sort((a, b) => {
    const areaA = Math.max(1, (a.right - a.left) * (a.bottom - a.top))
    const areaB = Math.max(1, (b.right - b.left) * (b.bottom - b.top))
    return areaB - areaA
  })
  return targets
}

function caretFromPoint(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  if (d.caretRangeFromPoint) {
    const r = d.caretRangeFromPoint(x, y)
    return r ? { node: r.startContainer, offset: r.startOffset } : null
  }
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y)
    return p ? { node: p.offsetNode, offset: p.offset } : null
  }
  return null
}

// wordAt was previously used for single-word selection, replaced by full run selection (Sejda-style)
// function wordAt(text: string, off: number): [number, number] | null { ... }

interface DragFieldState {
  target?: HitTarget
  ocrItem?: { item: TextItem; coverBox: EditRect; bg: RGB }
  sx: number
  sy: number
  ox: number
  oy: number
  x: number
  y: number
  w: number
  h: number
  moved: boolean
  text: string
  style: EditStyle
  coverBox?: EditRect
  bg?: RGB
}

export function EditLayer({ docId, bytes, password, pageIndex, zoom, ptToPx, active }: Props) {
  const { tool, setTool, edits, addEdit, updateEdit, removeEdit, engineReady, setEngineReady, bumpEngineRevision, setEditingEngineLineId, setEditingEngineRunIndices, waveTrigger, waveOrigin, triggerWave, registerCommitHandler, highlightOcr, setHighlightOcr, setApplied, copiedStyle, setCopiedStyle } = useEditStore()
  const [layer,   setLayer]   = useState<PageTextLayer | null>(() => getCachedTextLayer(docId, pageIndex) ?? null)
  const [pageModel, setPageModel] = useState<PageModel | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const editingRef = useRef<Editing | null>(null)
  editingRef.current = editing
  const [drag,    setDrag]    = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [dragField, setDragField] = useState<DragFieldState | null>(null)
  const dragFieldRef = useRef<DragFieldState | null>(null)
  dragFieldRef.current = dragField
  const [snapGuides, setSnapGuides] = useState<{ v?: number; h?: number } | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  // Layer 1D: Hide the textarea until PDFium re-renders with the text hidden,
  // so the user never sees both original text and textarea simultaneously.
  const [renderReady, setRenderReady] = useState(true)

  const rootRef   = useRef<HTMLDivElement>(null)
  const inputRef  = useRef<HTMLTextAreaElement>(null)
  const spanRefs  = useRef<(HTMLSpanElement | null)[]>([])
  const lineRefs  = useRef<(HTMLSpanElement | null)[]>([])
  const placedRefs = useRef<Map<string, HTMLSpanElement>>(new Map())
  const opening   = useRef(false)
  const moving    = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number; ob?: number; moved: boolean } | null>(null)
  const resizing  = useRef<{ sx: number; sy: number; ow: number; oh: number } | null>(null)
  const movingEditor = useRef<{ sx: number; sy: number; ox: number; oy: number; ob?: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  // Wave animation — track previous tool to detect entering edit mode
  const prevTool = useRef<string>('')

  const scale = zoom * ptToPx

  // Broadcast the active engine line ID to the store so PageCanvas can hide the
  // original text objects while editing (unless editing a sub-segment inside a shared object,
  // where only that segment is masked cleanly in the DOM so sibling labels stay crisp).
  useEffect(() => {
    const isSubSplit = Boolean(editing?.splitSegment)
    const lineId = isSubSplit ? null : (editing?.engineLineId ?? null)
    const runIndices = isSubSplit ? null : (editing?.engineRunObjIndices ?? null)
    setEditingEngineLineId(lineId)
    setEditingEngineRunIndices(runIndices)
    if (engineReady) bumpEngineRevision()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.engineLineId, editing?.engineRunObjIndices, editing?.splitSegment, engineReady])

  // Layer 1D: When an engine edit hides canvas text, delay showing the textarea until
  // PDFium re-renders with those runs hidden (render mode 3). For sub-splits/overlays, show immediately.
  useEffect(() => {
    if (!editing?.engineLineId || editing?.splitSegment) { setRenderReady(true); return }
    setRenderReady(false)
    const timer = setTimeout(() => setRenderReady(true), 80)
    return () => clearTimeout(timer)
  }, [editing?.engineLineId, editing?.splitSegment])

  // Initialize engine session when EditLayer is active (pageIndex/docId key remounts on new file)
  useEffect(() => {
    if (!active) return
    let cancelled = false
    initEditSession(bytes, password)
      .then(() => {
        if (cancelled) return
        setEngineReady(true)
        return getPageModel(pageIndex)
      })
      .then(m => { if (!cancelled && m) setPageModel(m) })
      .catch(err => {
        if (cancelled) return
        console.warn('PDFium engine session init fallback:', err)
        setEngineReady(false)
      })
    return () => { cancelled = true }
  }, [active, docId, bytes, password, pageIndex, setEngineReady])

  useEffect(() => {
    if (!active || layer) return
    let cancelled = false
    loadPageTextLayer(docId, bytes, pageIndex, () => { if (!cancelled) setOcrBusy(true) })
      .then(l => { if (!cancelled) setLayer(l) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setOcrBusy(false) })
    return () => { cancelled = true }
  }, [active, docId, bytes, pageIndex, layer])

  // Warm the page's embedded fonts so word-clicks attach the real font instantly.
  useEffect(() => {
    if (active) preloadPageFonts(docId, bytes, pageIndex)
  }, [active, docId, bytes, pageIndex])

  // Wave animation — ripples outward from click origin (or top-to-bottom on load)
  useEffect(() => {
    if (!active || !rootRef.current) return
    const spans = Array.from(rootRef.current.querySelectorAll<HTMLSpanElement>(`.${styles.hitSpan}`))
    if (spans.length === 0) return

    const clickPt = waveOrigin
    spans.forEach((el) => {
      let delay = 0
      if (clickPt) {
        const rect = el.getBoundingClientRect()
        const spanX = rect.left + rect.width / 2
        const spanY = rect.top + rect.height / 2
        const dist = Math.hypot(spanX - clickPt.x, spanY - clickPt.y)
        delay = Math.round(dist * 0.4)
      } else {
        delay = Math.round(el.offsetTop * 0.3)
      }
      el.style.animationDelay = `${delay}ms`
      el.classList.remove(styles.waveIn)
      void el.offsetWidth
      el.classList.add(styles.waveIn)
      setTimeout(() => {
        el.classList.remove(styles.waveIn)
        el.style.animationDelay = ''
      }, 500 + delay)
    })
    prevTool.current = tool
  }, [waveTrigger, tool, pageModel, layer, active, waveOrigin])

  const hasEngineText = engineReady && (pageModel?.lines.length ?? 0) > 0

  const hitTargets = useMemo(() => {
    if (!hasEngineText || !pageModel) return []
    return buildHitTargets(pageModel.lines)
  }, [hasEngineText, pageModel])

  const snapAnchors = useMemo<SnapRect[]>(() => {
    const out: SnapRect[] = []
    for (const t of hitTargets) {
      out.push({ x: t.left, y: t.top, w: Math.max(4, t.right - t.left), h: Math.max(4, t.bottom - t.top) })
    }
    if (layer) {
      for (const it of layer.items) {
        if (!it.rotated) out.push({ x: it.x, y: it.y, w: Math.max(4, it.w), h: Math.max(4, it.h) })
      }
    }
    for (const e of edits) {
      if (e.page === pageIndex) out.push(e.bbox)
    }
    return out
  }, [hitTargets, layer, edits, pageIndex])

  const visibleLayerItems = useMemo(() => {
    if (!layer) return []
    const engineLines = pageModel?.lines ?? []
    const editableRunRects: { left: number; top: number; right: number; bottom: number }[] = []
    if (hasEngineText) {
      for (const l of engineLines) {
        if (!l.editable) continue
        for (const r of l.runs) {
          if (r.editable) editableRunRects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })
        }
      }
    }
    const out: { it: TextItem; origIdx: number }[] = []
    for (let i = 0; i < layer.items.length; i++) {
      const it = layer.items[i]
      if (it.rotated) continue
      if (hasEngineText) {
        if (it.source !== 'ocr') continue
        const cx = it.x + it.w * 0.5
        const cy = it.y + it.h * 0.5
        const area = Math.max(1, it.w * it.h)
        const overlapsEngine = editableRunRects.some(r => {
          if (cx >= r.left - 2 && cx <= r.right + 2 && cy >= r.top - 2 && cy <= r.bottom + 2) return true
          const ix = Math.max(0, Math.min(it.x + it.w, r.right) - Math.max(it.x, r.left))
          const iy = Math.max(0, Math.min(it.y + it.h, r.bottom) - Math.max(it.y, r.top))
          return (ix * iy) / area > 0.25
        })
        if (overlapsEngine) continue
      }
      out.push({ it, origIdx: i })
    }
    return out
  }, [layer, pageModel?.lines, hasEngineText])

  const ocrCount = visibleLayerItems.reduce((n, v) => n + (v.it.source === 'ocr' ? 1 : 0), 0)

  // Fit hit spans to real width so caret/word geometry lines up (skip scaleX for OCR so dashed outlines stay crisp).
  useLayoutEffect(() => {
    if (!active || !layer || hasEngineText || (tool !== 'select' && tool !== 'text' && tool !== 'drag')) return
    layer.items.forEach((it, i) => {
      const el = spanRefs.current[i]
      if (!el) return
      el.style.transform = ''
      if (it.source === 'ocr') return
      const natural = el.scrollWidth
      const target  = it.w * scale
      if (natural > 0 && target > 0) el.style.transform = `scaleX(${target / natural})`
    })
  }, [active, layer, hasEngineText, scale, tool])

  // Render placed edits at the exact configured font size (WYSIWYG with export)
  useLayoutEffect(() => {
    for (const e of edits) {
      if (e.page !== pageIndex || e.kind === 'redact') continue
      const el = placedRefs.current.get(e.id)
      if (!el) continue
      const fullSizePx = e.style.size * scale
      el.style.fontSize = `${fullSizePx}px`
    }
  }, [edits, scale, pageIndex])

  // Track whether we've applied the initial caret position for the current editor session.
  // Reset to false whenever a new editing session opens (i.e. when editing?.original changes).
  const caretApplied = useRef(false)
  useLayoutEffect(() => {
    if (!editing) { caretApplied.current = false; return }
    const el = inputRef.current
    if (!el) return
    if (editing.dragMode) {
      el.blur()
      requestAnimationFrame(() => { opening.current = false })
      return
    }
    el.focus()
    // Only set the caret once when the editor first opens — not on every value change.
    // Re-setting it on every keystroke causes the cursor to jump to position 0,
    // making text type in reverse order ("naziaf" instead of "faizan").
    if (!caretApplied.current) {
      caretApplied.current = true
      const [start, end] = editing.initialCaret ?? [el.value.length, el.value.length]
      el.setSelectionRange(start, end)
    }
    requestAnimationFrame(() => { opening.current = false })
  }, [editing])

  // Commit when clicking anywhere outside the editor UI (not via blur — native
  // <select>/color inputs steal focus and would spuriously commit on blur).
  useEffect(() => {
    if (!editing) return
    const onDown = (ev: MouseEvent) => {
      if (opening.current) return
      const t = ev.target as HTMLElement | null
      if (t && t.closest('[data-editui]')) return
      // Only suppress the synthetic click when mousedown actually targeted inside this page layer;
      // clicking toolbar buttons or empty scroll margin otherwise leaves suppressClick stuck true.
      if (t && rootRef.current?.contains(t)) {
        suppressClick.current = true
        setTimeout(() => { suppressClick.current = false }, 250)
      }
      commit()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing])

  // Smooth drag handling for active editor box AND direct Drag-tool field repositioning.
  // Must be above the early return so hooks are always called in the same order.
  useEffect(() => {
    const onWindowMove = (e: MouseEvent) => {
      const pageW = pageModel?.width ?? layer?.pageWidth ?? 0
      if (dragFieldRef.current) {
        const cur = dragFieldRef.current
        const dx = (e.clientX - cur.sx) / scale
        const dy = (e.clientY - cur.sy) / scale
        const moved = cur.moved || Math.hypot(e.clientX - cur.sx, e.clientY - cur.sy) > 3
        let nextX = cur.ox + dx
        let nextY = cur.oy + dy
        if (moved && !e.altKey) {
          const snapped = computeSnapPosition({ x: nextX, y: nextY, w: cur.w, h: cur.h }, snapAnchors, pageW)
          nextX = snapped.x
          nextY = snapped.y
          setSnapGuides(snapped.vGuide !== undefined || snapped.hGuide !== undefined ? { v: snapped.vGuide, h: snapped.hGuide } : null)
        } else {
          setSnapGuides(null)
        }
        const next: DragFieldState = { ...cur, x: nextX, y: nextY, moved }
        dragFieldRef.current = next
        setDragField(next)
      } else if (movingEditor.current) {
        const me = movingEditor.current
        const dx = (e.clientX - me.sx) / scale
        const dy = (e.clientY - me.sy) / scale
        const moved = me.moved || Math.hypot(e.clientX - me.sx, e.clientY - me.sy) > 3
        me.moved = moved
        let nextX = me.ox + dx
        let nextY = me.oy + dy
        if (moved && !e.altKey && editingRef.current) {
          const snapped = computeSnapPosition(
            { x: nextX, y: nextY, w: editingRef.current.bbox.w, h: editingRef.current.bbox.h },
            snapAnchors,
            pageW,
          )
          nextX = snapped.x
          nextY = snapped.y
          setSnapGuides(snapped.vGuide !== undefined || snapped.hGuide !== undefined ? { v: snapped.vGuide, h: snapped.hGuide } : null)
        } else {
          setSnapGuides(null)
        }
        const appliedDy = nextY - me.oy
        const nextBaseline = me.ob !== undefined ? me.ob + appliedDy : undefined
        setEditing(prev => prev ? {
          ...prev,
          bbox: { ...prev.bbox, x: nextX, y: nextY },
          baselineY: nextBaseline,
          userMoved: moved ? true : prev.userMoved,
        } : null)
      } else if (resizing.current) {
        const rs = resizing.current
        const dx = (e.clientX - rs.sx) / scale
        const dy = (e.clientY - rs.sy) / scale
        const nextW = Math.max(rs.ow + dx, 24)
        const rawH = rs.oh + dy
        setEditing(prev => {
          if (!prev) return null
          const newH = Math.max(rawH, prev.style.size * 0.8)
          return {
            ...prev,
            bbox: { ...prev.bbox, w: nextW, h: newH },
          }
        })
      }
    }
    const onWindowUp = async () => {
      setSnapGuides(null)
      if (dragFieldRef.current) {
        const df = dragFieldRef.current
        dragFieldRef.current = null
        setDragField(null)
        suppressClick.current = true
        setTimeout(() => { suppressClick.current = false }, 250)
        // Auto-disable main Drag button immediately after dragging one field
        if (df.moved) setTool('select')

        if (df.moved && df.target) {
          const target = df.target
          const primaryRun = target.runs[0]
          try {
            const res = await commitRunV2Edit(
              pageIndex,
              primaryRun.index,
              target.text,
              undefined,
              { x: df.x, y: df.y },
              { x: df.ox, y: df.oy },
              target.runs.map(r => r.index),
              target.splitSegment,
            )
            setPageModel(res.model)
            setApplied(false)
          } catch (err) {
            console.error('Drag field commit failed:', err)
          }
        } else if (df.moved && df.ocrItem) {
          const dy = df.y - df.oy
          addEdit({
            id: uuid(),
            kind: 'replace',
            page: pageIndex,
            bbox: { x: df.x, y: df.y, w: df.w, h: df.h },
            coverBox: df.ocrItem.coverBox,
            newText: df.text,
            style: df.style,
            bg: df.ocrItem.bg,
            baselineY: df.ocrItem.item.baseline + dy,
          })
        }

        setEditingEngineLineId(null)
        setEditingEngineRunIndices(null)
        if (engineReady) bumpEngineRevision()
        return
      }
      if (movingEditor.current) {
        const wasMoved = movingEditor.current.moved
        movingEditor.current = null
        suppressClick.current = true
        setTimeout(() => { suppressClick.current = false }, 250)
        // Auto-disable floating-bar Drag toggle after dragging one field
        if (wasMoved) {
          setEditing(prev => (prev && prev.dragMode ? { ...prev, dragMode: false } : prev))
        }
      }
      if (resizing.current) {
        resizing.current = null
        suppressClick.current = true
        setTimeout(() => { suppressClick.current = false }, 250)
      }
    }
    window.addEventListener('mousemove', onWindowMove)
    window.addEventListener('mouseup', onWindowUp)
    return () => {
      window.removeEventListener('mousemove', onWindowMove)
      window.removeEventListener('mouseup', onWindowUp)
    }
  }, [scale, pageIndex, engineReady, addEdit, bumpEngineRevision, setApplied, setEditingEngineLineId, setEditingEngineRunIndices, setTool, snapAnchors, pageModel?.width, layer?.pageWidth])

  const localPoint = (cx: number, cy: number) => {
    const r = rootRef.current!.getBoundingClientRect()
    return { x: (cx - r.left) / scale, y: (cy - r.top) / scale }
  }

  const onDragHandleMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    if (!editing) return
    movingEditor.current = {
      sx: e.clientX,
      sy: e.clientY,
      ox: editing.bbox.x,
      oy: editing.bbox.y,
      ob: editing.baselineY,
      moved: false,
    }
  }

  const onResizeHandleMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    if (!editing) return
    resizing.current = {
      sx: e.clientX,
      sy: e.clientY,
      ow: editing.bbox.w,
      oh: editing.bbox.h,
    }
  }

  const currentBbox = (id: string): EditRect => edits.find(e => e.id === id)?.bbox ?? { x: 0, y: 0, w: 0, h: 0 }

  const onSpanClick = async (e: React.MouseEvent, itemIndex: number) => {
    e.stopPropagation()
    if (tool === 'drag') return
    // If we just committed (clicked outside the editor onto a span), skip reopening
    if (suppressClick.current) { suppressClick.current = false; return }
    const item = layer?.items[itemIndex]
    const span = spanRefs.current[itemIndex]
    if (!item || !span) return
    // On hybrid pages, native text clicks go through onLineClick while OCR boxes stay editable here
    if (item.source !== 'ocr' && hasEngineText) return

    // Note: if there was an open editor, the document mousedown handler
    // already called commit() and set suppressClick=true (we returned above).
    // No need to call commit() again here — it would be a no-op at best.

    const caret = caretFromPoint(e.clientX, e.clientY)
    const off = caret && span.contains(caret.node) ? caret.offset : 0

    // Check if user selected text via drag
    let selStart = off
    let selEnd = off
    const winSel = window.getSelection()
    if (winSel && !winSel.isCollapsed && span.contains(winSel.anchorNode)) {
      const s1 = winSel.anchorOffset
      const s2 = winSel.focusOffset
      selStart = Math.min(s1, s2)
      selEnd = Math.max(s1, s2)
    }

    const textToEdit = item.str
    const style = styleFromItem(item)

    // In-place text editing matching the exact canvas position
    // item.h is one glyph-height from pdf.js, but a text item can span multiple
    // visual lines (pdf.js concatenates the full text run). Estimate real height by
    // wrapping the text at the item width and counting soft-wrap lines.
    const lineCount = Math.max(1, (item.str.match(/\n/g) || []).length + 1)
    // Keep OCR single-line headers/cells compact instead of over-wrapping on font estimate.
    const minCharW = style.size * 0.36
    const softLines = (item.source === 'ocr' && !item.str.includes('\n'))
      ? (item.w > 0 && item.w < item.str.length * minCharW ? Math.ceil((item.str.length * style.size * 0.48) / item.w) : 1)
      : Math.ceil(item.str.length / (style.size * 0.55 > 0 ? Math.max(1, Math.floor(item.w / (style.size * 0.55))) : 999))
    const totalLines = Math.max(lineCount, softLines)
    // Add extra right padding so text is not clipped (pdf.js bboxes can under-report)
    const bbox: EditRect = {
      x: item.x,
      y: item.y,
      w: Math.max(item.w + style.size * 1.5, 60),
      h: Math.max(item.h * totalLines, style.size * 1.25),
    }
    // For OCR replacements, keep background masking tight around original text so table borders/cells stay intact.
    const coverBox: EditRect | undefined = item.source === 'ocr'
      ? {
          x: Math.max(0, item.x - 1),
          y: Math.max(0, item.y - 0.5),
          w: item.w + 2,
          h: item.h + 1,
        }
      : undefined

    // Reuse the document's own font so the edited text matches exactly.
    const embedded = await getEmbeddedFontBytes(docId, bytes, pageIndex, item.fontName)
    if (embedded && item.fontName) {
      style.embeddedFont = embedded
      registerPreviewFont(item.fontName, embedded)
      const realName = realFontName(item.fontName, embedded)
      if (realName) style.family = classifyFamily(realName).family
    }

    // Real text/background colour (true-edit A5) — sample tightly on OCR spans to avoid table rules
    const canvas = rootRef.current?.parentElement?.querySelector('canvas') ?? null
    const sampled = canvas && layer ? sampleColors(canvas, layer.pageWidth, layer.pageHeight, coverBox ?? bbox) : null
    let bg: RGB = [1, 1, 1]
    if (sampled) { style.color = sampled.color; bg = sampled.bg }
    if (item.source === 'native' && layer) {
      const exact = await textColorAt(docId, pageIndex, bbox.x + bbox.w / 2, layer.pageHeight - (item.baseline - style.size * 0.3)).catch(() => null)
      if (exact) style.color = exact
    }

    opening.current = true
    setEditing({
      kind: 'replace',
      bbox,
      coverBox,
      original: textToEdit,
      value: textToEdit,
      style: { ...style },
      initialStyle: { ...style },
      baselineY: item.baseline,
      bg,
      initialCaret: [selStart, selEnd],
    })
  }

  const onRootMouseDown = (e: React.MouseEvent) => {
    if (editing || tool !== 'whiteout') return
    const p = localPoint(e.clientX, e.clientY)
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
  }
  const onRootClick = (e: React.MouseEvent) => {
    if (suppressClick.current) { suppressClick.current = false; return }
    if (editing) {
      commit()
      return
    }
    if (tool !== 'text' && tool !== 'select') return
    const p = localPoint(e.clientX, e.clientY)
    opening.current = true
    const initStyle = { ...DEFAULT_STYLE }
    setEditing({
      kind: 'add',
      bbox: { x: p.x, y: p.y, w: Math.max(180 / scale, 80), h: Math.max(10, initStyle.size * 1.2) },
      original: '',
      value: '',
      style: initStyle,
      initialStyle: initStyle,
      initialCaret: [0, 0],
    })
  }
  const onRootMouseMove = (e: React.MouseEvent) => {
    if (movingEditor.current || resizing.current) return
    if (moving.current) {
      const dx = (e.clientX - moving.current.sx) / scale
      const dy = (e.clientY - moving.current.sy) / scale
      if (Math.abs(e.clientX - moving.current.sx) > 3 || Math.abs(e.clientY - moving.current.sy) > 3) moving.current.moved = true
      const ob = moving.current.ob
      updateEdit(moving.current.id, { bbox: { ...currentBbox(moving.current.id), x: moving.current.ox + dx, y: moving.current.oy + dy }, baselineY: ob !== undefined ? ob + dy : undefined } as Partial<EditOp>)
      return
    }
    if (drag) {
      const p = localPoint(e.clientX, e.clientY)
      setDrag({ ...drag, x1: p.x, y1: p.y })
    }
  }
  const onRootMouseUp = async () => {
    // Let window mouseup (onWindowUp) finish movingEditor / resizing cleanly without wiping refs early.
    if (movingEditor.current || resizing.current) return
    if (moving.current) {
      const wasMoved = moving.current.moved
      if (wasMoved) {
        suppressClick.current = true
        setTimeout(() => { suppressClick.current = false }, 250)
      }
      moving.current = null
      if (wasMoved && tool === 'drag') setTool('select')
      return
    }
    if (!drag) return
    const x = Math.min(drag.x0, drag.x1), y = Math.min(drag.y0, drag.y1)
    const w = Math.abs(drag.x1 - drag.x0), h = Math.abs(drag.y1 - drag.y0)
    setDrag(null)
    if (w * scale > 6 && h * scale > 6) {
      addEdit({ id: uuid(), kind: 'redact', page: pageIndex, bbox: { x, y, w, h }, fill: [1, 1, 1] })
      if (engineReady) {
        try {
          const res = await redactArea(pageIndex, { left: x, top: y, right: x + w, bottom: y + h })
          setPageModel(res.model)
          bumpEngineRevision()
        } catch (err) {
          console.error('Redact failed:', err)
        }
      }
    }
  }

  const onPlacedMouseDown = (e: React.MouseEvent, ed: EditOp) => {
    if (ed.kind === 'redact') return
    e.stopPropagation()
    moving.current = { id: ed.id, sx: e.clientX, sy: e.clientY, ox: ed.bbox.x, oy: ed.bbox.y, ob: ed.baselineY, moved: false }
  }
  const onPlacedClick = (e: React.MouseEvent, ed: EditOp) => {
    e.stopPropagation()
    if (tool === 'drag') return
    if (suppressClick.current) { suppressClick.current = false; return }
    if (ed.kind === 'redact') return
    const caret = caretFromPoint(e.clientX, e.clientY)
    const off = caret ? Math.max(0, Math.min(ed.newText.length, caret.offset)) : ed.newText.length
    opening.current = true
    setEditing({
      kind: ed.kind,
      bbox: { ...ed.bbox },
      coverBox: ed.kind === 'replace' ? ed.coverBox : undefined,
      original: '',
      value: ed.newText,
      style: { ...ed.style },
      initialStyle: { ...ed.style },
      sourceId: ed.id,
      baselineY: ed.baselineY,
      bg: ed.kind === 'replace' ? ed.bg : undefined,
      initialCaret: [off, off],
    })
  }

  const handleStyleChange = (patch: Partial<EditStyle>) => {
    if (!editing) return
    const newStyle = { ...editing.style, ...patch }
    let newBbox = { ...editing.bbox }

    // If font size changed, scale width & height so the new size fits
    if (patch.size && patch.size !== editing.style.size && editing.style.size > 0) {
      const ratio = patch.size / editing.style.size
      newBbox = {
        ...newBbox,
        w: Math.max(newBbox.w * ratio, 40),
        h: Math.max(newBbox.h * ratio, patch.size * 1.2),
        y: editing.baselineY !== undefined ? editing.baselineY - patch.size * 0.95 : newBbox.y,
      }
    }

    setEditing({ ...editing, style: newStyle, bbox: newBbox })
  }

  const onTargetMouseDown = (e: React.MouseEvent, target: HitTarget) => {
    if (tool !== 'drag') return
    e.stopPropagation()
    e.preventDefault()

    const primaryRun = target.runs[0]
    const fontName = primaryRun.fontName || ''
    const classification = classifyFamily(fontName)
    const style: EditStyle = {
      size: target.fontSize || primaryRun.fontSize || target.line.fontSize,
      color: [primaryRun.color[0] / 255, primaryRun.color[1] / 255, primaryRun.color[2] / 255],
      bold: classification.bold,
      italic: classification.italic,
      family: classification.family,
      fontName,
    }

    let coverBox: EditRect | undefined
    let bg: RGB = [1, 1, 1]
    if (target.splitSegment) {
      coverBox = {
        x: Math.max(0, target.left - 1),
        y: Math.max(0, target.top - 1.5),
        w: Math.max(target.right - target.left + 2, 8),
        h: Math.max(target.bottom - target.top + 3, style.size * 1.25),
      }
      const canvas = rootRef.current?.parentElement?.querySelector('canvas') ?? null
      const pageW = pageModel?.width ?? layer?.pageWidth ?? 0
      const pageH = pageModel?.height ?? layer?.pageHeight ?? 0
      const sampled = canvas && pageW > 0 && pageH > 0 ? sampleColors(canvas, pageW, pageH, coverBox) : null
      if (sampled) bg = sampled.bg
    } else {
      setEditingEngineLineId(target.line.id)
      setEditingEngineRunIndices(target.runs.map(r => r.index))
      if (engineReady) bumpEngineRevision()
    }

    const df: DragFieldState = {
      target,
      sx: e.clientX,
      sy: e.clientY,
      ox: target.left,
      oy: target.top,
      x: target.left,
      y: target.top,
      w: Math.max(target.right - target.left, 16),
      h: Math.max(target.bottom - target.top, style.size * 1.15),
      moved: false,
      text: target.text,
      style,
      coverBox,
      bg,
    }
    dragFieldRef.current = df
    setDragField(df)
  }

  const onSpanMouseDown = (e: React.MouseEvent, itemIndex: number) => {
    if (tool !== 'drag') return
    const item = layer?.items[itemIndex]
    if (!item || (item.source !== 'ocr' && hasEngineText)) return
    e.stopPropagation()
    e.preventDefault()

    const style = styleFromItem(item)
    const coverBox: EditRect = {
      x: Math.max(0, item.x - 1),
      y: Math.max(0, item.y - 0.5),
      w: item.w + 2,
      h: item.h + 1,
    }
    const canvas = rootRef.current?.parentElement?.querySelector('canvas') ?? null
    const sampled = canvas && layer ? sampleColors(canvas, layer.pageWidth, layer.pageHeight, coverBox) : null
    const bg: RGB = sampled?.bg ?? [1, 1, 1]
    if (sampled) style.color = sampled.color

    const df: DragFieldState = {
      ocrItem: { item, coverBox, bg },
      sx: e.clientX,
      sy: e.clientY,
      ox: item.x,
      oy: item.y,
      x: item.x,
      y: item.y,
      w: Math.max(item.w, 16),
      h: Math.max(item.h, style.size * 1.15),
      moved: false,
      text: item.str,
      style,
      coverBox,
      bg,
    }
    dragFieldRef.current = df
    setDragField(df)
  }

  const onTargetClick = async (e: React.MouseEvent, target: HitTarget, targetIdx: number) => {
    e.stopPropagation()
    if (tool === 'drag') return
    if (suppressClick.current) { suppressClick.current = false; return }

    // Trigger wave outward from this click location
    triggerWave({ x: e.clientX, y: e.clientY })

    const caret = caretFromPoint(e.clientX, e.clientY)
    const span  = lineRefs.current[targetIdx] ?? null
    const pt = localPoint(e.clientX, e.clientY)
    const propOff = Math.round(
      Math.max(0, Math.min(1, (pt.x - target.left) / Math.max(1, target.right - target.left))) * target.text.length,
    )
    const off = caret && span && span.contains(caret.node)
      ? Math.max(0, Math.min(target.text.length, caret.offset))
      : propOff

    const primaryRun = target.runs[0]
    const fontName = primaryRun.fontName || ''
    const classification = classifyFamily(fontName)
    const style: EditStyle = {
      size:      target.fontSize || primaryRun.fontSize || target.line.fontSize,
      color:     [primaryRun.color[0] / 255, primaryRun.color[1] / 255, primaryRun.color[2] / 255],
      bold:      classification.bold,
      italic:    classification.italic,
      family:    classification.family,
      fontName:  fontName,
    }

    // Layer 1C: Load the PDF's own embedded font so the textarea renders in true WYSIWYG.
    const embedded = await getEmbeddedFontBytes(docId, bytes, pageIndex, fontName)
    if (embedded && fontName) {
      style.embeddedFont = embedded
      registerPreviewFont(fontName, embedded)
      const realName = realFontName(fontName, embedded)
      if (realName) {
        const classified = classifyFamily(realName)
        style.family = classified.family
      }
    }

    const extraW = Math.min(10, (style.size || 10) * 0.5)
    const bbox: EditRect = {
      x: target.left,
      y: target.top,
      w: Math.max(target.right - target.left + extraW, 32),
      h: Math.max(target.bottom - target.top + 2, style.size * 1.15),
    }

    let bg: RGB = [1, 1, 1]
    let coverBox: EditRect | undefined
    if (target.splitSegment) {
      coverBox = {
        x: Math.max(0, target.left - 1),
        y: Math.max(0, target.top - 1.5),
        w: Math.max(target.right - target.left + 2, 8),
        h: Math.max(target.bottom - target.top + 3, style.size * 1.25),
      }
      const canvas = rootRef.current?.parentElement?.querySelector('canvas') ?? null
      const pageW = pageModel?.width ?? layer?.pageWidth ?? 0
      const pageH = pageModel?.height ?? layer?.pageHeight ?? 0
      const sampled = canvas && pageW > 0 && pageH > 0 ? sampleColors(canvas, pageW, pageH, coverBox) : null
      if (sampled) bg = sampled.bg
    }

    opening.current = true
    setEditing({
      kind:                'replace',
      bbox,
      coverBox,
      initialBbox:         { ...bbox },
      original:            target.text,
      value:               target.text,
      style,
      initialStyle:        style,
      baselineY:           target.baseline,
      bg,
      initialCaret:        [off, off],
      activeTargetId:      target.id,
      engineLineId:        target.line.id,
      engineRunObjIndex:   primaryRun.index,
      engineRunObjIndices: target.runs.map(r => r.index),
      splitSegment:        target.splitSegment,
    })
  }

  const committingRef = useRef<Promise<void> | null>(null)
  const commit = useCallback(async () => {
    const cur = editingRef.current
    if (!cur) return
    if (committingRef.current) return committingRef.current

    const promise = (async () => {
      const t = cur.value

      const styleChanged = !cur.initialStyle ||
        cur.style.size !== cur.initialStyle.size ||
        cur.style.bold !== cur.initialStyle.bold ||
        cur.style.italic !== cur.initialStyle.italic ||
        cur.style.family !== cur.initialStyle.family ||
        cur.style.color[0] !== cur.initialStyle.color[0] ||
        cur.style.color[1] !== cur.initialStyle.color[1] ||
        cur.style.color[2] !== cur.initialStyle.color[2]

      if (engineReady && cur.engineLineId) {
        const posChanged = Boolean(
          cur.userMoved && cur.initialBbox && (
            Math.abs(cur.bbox.x - cur.initialBbox.x) > 1 ||
            Math.abs(cur.bbox.y - cur.initialBbox.y) > 1
          )
        )
        const newPos = posChanged ? { x: cur.bbox.x, y: cur.bbox.y } : undefined
        const initialPos = posChanged && cur.initialBbox ? { x: cur.initialBbox.x, y: cur.initialBbox.y } : undefined

        if (t !== cur.original || styleChanged || posChanged) {
          try {
            let res: { model: PageModel }
            if (cur.engineRunObjIndex !== undefined) {
              // V2: Remove original split text object(s) + create fresh one with new text, styles, and position.
              res = await commitRunV2Edit(
                pageIndex,
                cur.engineRunObjIndex,
                t,
                cur.style,
                newPos,
                initialPos,
                cur.engineRunObjIndices,
                cur.splitSegment,
              )
            } else {
              // Fallback: line-level commit (single-run lines or legacy path)
              res = await commitLineEdit(pageIndex, cur.engineLineId, t)
            }
            setPageModel(res.model)
            setApplied(false)
            bumpEngineRevision()
          } catch (err) {
            console.error('Engine commit failed:', err)
          }
        }
        setEditing(null)
        return
      }

      if (cur.sourceId) {
        if (t.trim() === '') removeEdit(cur.sourceId)
        else updateEdit(cur.sourceId, { newText: t, bbox: cur.bbox, ...(cur.coverBox ? { coverBox: cur.coverBox } : {}), style: cur.style, baselineY: cur.baselineY, bg: cur.bg } as Partial<EditOp>)
      } else if (cur.kind === 'replace') {
        if (t.trim() !== '' && (t !== cur.original || styleChanged || Boolean(cur.userMoved)))
          addEdit({ id: uuid(), kind: 'replace', page: pageIndex, bbox: cur.bbox, ...(cur.coverBox ? { coverBox: cur.coverBox } : {}), newText: t, style: cur.style, bg: cur.bg ?? [1, 1, 1], baselineY: cur.baselineY })
      } else if (t.trim() !== '') {
        addEdit({ id: uuid(), kind: 'add', page: pageIndex, bbox: cur.bbox, newText: t, style: cur.style, baselineY: cur.baselineY })
      }
      setEditing(null)
    })()

    committingRef.current = promise
    try {
      await promise
    } finally {
      committingRef.current = null
    }
  }, [engineReady, pageIndex, bumpEngineRevision, removeEdit, updateEdit, addEdit, setApplied])

  useEffect(() => {
    if (editing) {
      registerCommitHandler(commit)
    } else {
      registerCommitHandler(null)
    }
    return () => { registerCommitHandler(null) }
  }, [editing, commit, registerCommitHandler])

  const deleteCurrentText = async () => {
    if (!editing) return
    if (editing.engineLineId) {
      try {
        if (editing.engineRunObjIndex !== undefined) {
          const res = await commitRunV2Edit(
            pageIndex,
            editing.engineRunObjIndex,
            '',
            editing.style,
            undefined,
            undefined,
            editing.engineRunObjIndices,
            editing.splitSegment,
          )
          setPageModel(res.model)
          setApplied(false)
          bumpEngineRevision()
        } else {
          const res = await redactArea(pageIndex, {
            left: editing.bbox.x,
            top: editing.bbox.y,
            right: editing.bbox.x + editing.bbox.w,
            bottom: editing.bbox.y + editing.bbox.h,
          })
          setPageModel(res.model)
          setApplied(false)
          bumpEngineRevision()
        }
      } catch (err) {
        console.error('Delete engine text failed:', err)
      }
    } else if (editing.sourceId) {
      removeEdit(editing.sourceId)
    }
    setEditing(null)
  }

  const previewFont = (s: EditStyle) => {
    // If user changed bold/italic or family from initial style, use fallback standard font
    // so toggling Bold or Italic renders immediately in the textarea!
    const styleModified = Boolean(
      editing?.initialStyle && (
        s.bold !== editing.initialStyle.bold ||
        s.italic !== editing.initialStyle.italic ||
        s.family !== editing.initialStyle.family
      )
    )
    const emb = !styleModified && s.embeddedFont && s.fontName ? previewFonts.get(s.fontName) : undefined
    return {
      fontFamily: emb || `edit-${s.family}, sans-serif`,
      fontWeight: s.bold ? 700 : 400,
      fontStyle:  s.italic ? 'italic' : 'normal',
      fontSize:   s.size * scale,
      color:      rgbCss(s.color),
      lineHeight: 1,
    } as const
  }
  const px = (r: EditRect) => ({ left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale })

  // Folio-style: float toolbar ABOVE the text run (8px gap), flip below if too close to top
  // DRAG_HANDLE_H: the drag handle is now 28px above the box top (top: -28px in CSS),
  // so the toolbar needs to clear both the handle AND the box. We reserve 44px for the
  // toolbar itself + 8px gap, placed above the drag handle (28px above box top).
  const editorTop = editing ? editing.bbox.y * scale : 0
  const DRAG_HANDLE_H = 28           // px above editBox the handle floats
  const TOOLBAR_H = 44 + DRAG_HANDLE_H  // total px we need above editorTop
  const pagePixelWidth = (layer?.pageWidth ?? pageModel?.width ?? 999) * scale
  const CTRL_WIDTH = 390
  const controlsLeft = editing
    ? Math.min(editing.bbox.x * scale, Math.max(0, pagePixelWidth - CTRL_WIDTH))
    : 0
  const controlsPos = editing
    ? (editorTop > TOOLBAR_H
        ? { left: controlsLeft, top: editorTop - TOOLBAR_H }
        : { left: controlsLeft, top: editorTop + editing.bbox.h * scale + 8 })
    : {}

  if (!active) return null

  return (
    <div
      ref={rootRef}
      className={`${styles.layer} ${styles[tool]}`}
      onMouseDown={onRootMouseDown}
      onClick={onRootClick}
      onMouseMove={onRootMouseMove}
      onMouseUp={onRootMouseUp}
      onMouseLeave={() => { if (moving.current || drag) onRootMouseUp() }}
    >
      {/* Placed edits (free text, whiteouts, overlays) — always rendered so placed text is visible */}
      {edits.filter(e => e.page === pageIndex && e.id !== editing?.sourceId).map(e => {
        if (e.kind === 'redact')
          return <div key={e.id} className={styles.redact} style={{ ...px(e.bbox), background: rgbCss(e.fill) }} />
        const replaceOp = e.kind === 'replace' ? (e as Extract<EditOp, { kind: 'replace' }>) : null
        const hasCover = Boolean(replaceOp?.coverBox)
        return (
          <div key={e.id} style={{ display: 'contents' }}>
            {replaceOp?.coverBox && (
              <div
                className={styles.redact}
                style={{ ...px(replaceOp.coverBox), background: rgbCss(replaceOp.bg), pointerEvents: 'none' }}
              />
            )}
            <div className={styles.placed}
              style={{ ...px(e.bbox), background: replaceOp && !hasCover ? rgbCss(replaceOp.bg) : 'transparent' }}
              onMouseDown={ev => onPlacedMouseDown(ev, e)}
              onClick={ev => onPlacedClick(ev, e)}
              title="Drag to move · click to edit">
              <span ref={el => { if (el) placedRefs.current.set(e.id, el); else placedRefs.current.delete(e.id) }}
                style={previewFont(e.style)}>{e.newText}</span>
            </div>
          </div>
        )
      })}

      {/* When engine has native text: hit-test tight per-field / per-phrase targets */}
      {(tool === 'select' || tool === 'text' || tool === 'drag') && hasEngineText && hitTargets.map((target, i) => {
        const isBeingEdited = editing?.activeTargetId === target.id || dragField?.target?.id === target.id
        return (
          <span key={target.id} data-line={target.line.id} data-target={target.id}
            ref={el => { lineRefs.current[i] = el }}
            className={styles.hitSpan}
            style={{
              left: target.left * scale,
              top: target.top * scale,
              width: Math.max(4, (target.right - target.left) * scale),
              height: Math.max(4, (target.bottom - target.top) * scale),
              fontSize: target.fontSize * scale,
              ...(isBeingEdited ? { visibility: 'hidden', pointerEvents: 'none' } : {}),
            }}
            onMouseDown={ev => onTargetMouseDown(ev, target)}
            onClick={ev => onTargetClick(ev, target, i)}
          >{target.text}</span>
        )
      })}

      {/* Native fallback & hybrid/OCR text layer spans */}
      {(tool === 'select' || tool === 'text' || tool === 'drag') && visibleLayerItems.map(({ it, origIdx }) => {
        const isOcr = it.source === 'ocr'
        const cls = `${styles.hitSpan}${isOcr && highlightOcr ? ` ${styles.hitSpanOcr}` : ''}`
        return (
          <span key={origIdx} data-item={origIdx}
            ref={el => { spanRefs.current[origIdx] = el }}
            className={cls}
            style={{
              left: it.x * scale,
              top: it.y * scale,
              ...(isOcr ? { width: Math.max(4, it.w * scale), overflow: 'hidden' } : {}),
              height: it.h * scale,
              fontSize: (isOcr ? Math.max(6, it.h * 0.92) : it.h) * scale,
            }}
            onMouseDown={ev => onSpanMouseDown(ev, origIdx)}
            onClick={ev => onSpanClick(ev, origIdx)}
          >{it.str}</span>
        )
      })}

      {/* Live drag mask + ghost preview while dragging a highlighted field in Drag tool mode */}
      {dragField && (
        <>
          {dragField.coverBox && (
            <div
              style={{
                position: 'absolute',
                left: dragField.coverBox.x * scale,
                top: dragField.coverBox.y * scale,
                width: dragField.coverBox.w * scale,
                height: dragField.coverBox.h * scale,
                background: rgbCss(dragField.bg ?? [1, 1, 1]),
                pointerEvents: 'none',
                zIndex: 5,
              }}
            />
          )}
          <div
            className={styles.dragGhost}
            style={{
              left: dragField.x * scale,
              top: dragField.y * scale,
              ...previewFont(dragField.style),
            }}
          >
            {dragField.text}
          </div>
        </>
      )}

      {ocrBusy ? (
        <div className={styles.ocrPill} aria-live="polite">
          <span className={styles.ocrDot} />
          <span>Scanning image text (OCR)…</span>
        </div>
      ) : ocrCount > 0 ? (
        <button
          type="button"
          className={`${styles.ocrPill} ${styles.ocrPillBtn}`}
          onMouseDown={ev => ev.stopPropagation()}
          onClick={ev => { ev.stopPropagation(); setHighlightOcr(!highlightOcr) }}
          title="Toggle dashed outlines on OCR-detected text boxes"
        >
          <span>OCR · {ocrCount}</span>
          <span className={styles.ocrToggleBadge}>{highlightOcr ? 'Highlighted' : 'Hidden'}</span>
        </button>
      ) : (
        <button
          type="button"
          className={`${styles.ocrPill} ${styles.ocrPillBtn}`}
          onMouseDown={ev => ev.stopPropagation()}
          onClick={ev => {
            ev.stopPropagation()
            setOcrBusy(true)
            forceScanPageOcr(docId, bytes, pageIndex)
              .then(l => setLayer(l))
              .catch(() => {})
              .finally(() => setOcrBusy(false))
          }}
          title="Scan embedded images or vector letterhead logos with OCR so they become editable"
        >
          <span>Scan OCR</span>
        </button>
      )}

      {drag && (
        <div className={styles.dragBox} style={{
          left:  Math.min(drag.x0, drag.x1) * scale,
          top:   Math.min(drag.y0, drag.y1) * scale,
          width:  Math.abs(drag.x1 - drag.x0) * scale,
          height: Math.abs(drag.y1 - drag.y0) * scale,
        }} />
      )}

      {snapGuides?.v !== undefined && (
        <div className={styles.snapGuideV} style={{ left: snapGuides.v * scale }} />
      )}
      {snapGuides?.h !== undefined && (
        <div className={styles.snapGuideH} style={{ top: snapGuides.h * scale }} />
      )}

      {editing && (
        <>
          <EditControls
            style={editing.style}
            onChange={handleStyleChange}
            position={controlsPos}
            dragMode={Boolean(editing.dragMode)}
            onToggleDrag={() => setEditing(prev => prev ? { ...prev, dragMode: !prev.dragMode } : null)}
            hasCopiedStyle={Boolean(copiedStyle)}
            onCopyStyle={() => setCopiedStyle({ ...editing.style })}
            onPasteStyle={() => {
              if (!copiedStyle) return
              handleStyleChange({
                size: copiedStyle.size,
                bold: copiedStyle.bold,
                italic: copiedStyle.italic,
                strikethrough: copiedStyle.strikethrough,
                family: copiedStyle.family,
                color: [...copiedStyle.color] as RGB,
              })
            }}
            onDelete={deleteCurrentText}
          />
          <div className={`${styles.editBox}${editing.engineLineId && !editing.splitSegment ? ` ${styles.editBoxEngine}` : ''}${editing.coverBox && (!editing.engineLineId || editing.splitSegment) ? ` ${styles.editBoxTransparent}` : ''}${editing.dragMode ? ` ${styles.editBoxDrag}` : ''}`} data-editui
            style={{
              left: editing.bbox.x * scale,
              top:  editing.bbox.y * scale,
              width:  Math.max(editing.bbox.w * scale, 40),
              height: Math.max(editing.bbox.h * scale, editing.style.size * scale * 1.2),
            }}
            onMouseDown={e => {
              if (editing.dragMode) { onDragHandleMouseDown(e); return }
              e.stopPropagation()
            }}
            onClick={e => e.stopPropagation()}
          >
            {editing.coverBox && (!editing.engineLineId || editing.splitSegment) && (
              <div
                style={{
                  position: 'absolute',
                  left: (editing.coverBox.x - editing.bbox.x) * scale,
                  top: (editing.coverBox.y - editing.bbox.y) * scale,
                  width: editing.coverBox.w * scale,
                  height: editing.coverBox.h * scale,
                  background: rgbCss(editing.bg ?? [1, 1, 1]),
                  pointerEvents: 'none',
                }}
              />
            )}
            {/* Drag handle — works for all edits */}
            <div
              className={styles.dragHandle}
              data-editui
              onMouseDown={onDragHandleMouseDown}
              title="Drag to move"
            >⠿</div>
            <textarea
              ref={inputRef}
              data-editui
              className={`${styles.input}${editing.engineLineId ? ` ${styles.engineInput}` : ''}`}
              value={editing.value}
              readOnly={Boolean(editing.dragMode)}
              tabIndex={editing.dragMode ? -1 : undefined}
              spellCheck={false}
              onChange={e => { if (!editing.dragMode) setEditing({ ...editing, value: e.target.value }) }}
              onKeyDown={e => {
                const arrowStep = e.shiftKey ? 5 : 1
                const isArrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown'
                if (isArrow && (editing.dragMode || e.altKey)) {
                  e.preventDefault()
                  e.stopPropagation()
                  const nx = e.key === 'ArrowLeft' ? -arrowStep : e.key === 'ArrowRight' ? arrowStep : 0
                  const ny = e.key === 'ArrowUp' ? -arrowStep : e.key === 'ArrowDown' ? arrowStep : 0
                  setEditing(prev => prev ? {
                    ...prev,
                    bbox: { ...prev.bbox, x: prev.bbox.x + nx, y: prev.bbox.y + ny },
                    baselineY: prev.baselineY !== undefined ? prev.baselineY + ny : undefined,
                    userMoved: true,
                  } : null)
                  return
                }
                if (editing.dragMode) {
                  if (e.key === 'Escape') { e.preventDefault(); setEditing(prev => prev ? { ...prev, dragMode: false } : null) }
                  else if (e.key === 'Enter') { e.preventDefault(); commit() }
                  return
                }
                const mod = e.ctrlKey || e.metaKey
                if (mod && e.key.toLowerCase() === 'd') {
                  e.preventDefault()
                  e.stopPropagation()
                  if (editing.value.trim()) {
                    addEdit({
                      id: uuid(),
                      kind: 'add',
                      page: pageIndex,
                      bbox: { ...editing.bbox, x: editing.bbox.x + 12, y: editing.bbox.y + 14 },
                      newText: editing.value,
                      style: { ...editing.style },
                      baselineY: editing.baselineY !== undefined ? editing.baselineY + 14 : undefined,
                    })
                  }
                }
                else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); setEditing({ ...editing, style: { ...editing.style, bold: !editing.style.bold } }) }
                else if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); setEditing({ ...editing, style: { ...editing.style, italic: !editing.style.italic } }) }
                else if (e.key === 'Enter') { e.preventDefault(); commit() }
                else if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                else if (e.key === 'Delete') { e.preventDefault(); deleteCurrentText() }
                else if (e.key === 'Backspace' && (editing.value === '' || (inputRef.current && inputRef.current.selectionStart === 0 && inputRef.current.selectionEnd === editing.value.length))) { e.preventDefault(); deleteCurrentText() }
              }}
              style={{
                ...previewFont(editing.style),
                // Layer 1D: hide until PDFium re-renders with text hidden
                opacity: renderReady ? 1 : 0,
              }}
            />
            {/* Resize handle — drag to expand/shrink bounding box */}
            <div
              className={styles.resizeHandle}
              data-editui
              onMouseDown={onResizeHandleMouseDown}
              title="Drag to resize text box"
            />
          </div>
        </>
      )}
    </div>
  )
}
