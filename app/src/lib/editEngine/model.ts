import type { EditBlock, EditLine, EditRun, EditRunPart, PageModel } from './types'
import { malloc, free, getObjText, getObjBounds } from './pdfium'

interface CharBox {
  ch: string
  left: number
  right: number
  top: number
  bottom: number
}

const TRAILING_AMOUNT_RE = /^([A-Za-z][A-Za-z\s.%()/-]{0,24}?)\s+((?:[$€£₹¥]\s*)?\d[\d,]*(?:\.\d+)?%?)$/
const PROSE_TAIL_RE = /\b(?:in|on|at|to|of|for|by|over|under|per|and|or|the|a|an|no|line|page|unit|qty)$/i
const INVOICE_LABEL_RE = /\b(?:total|subtotal|sub-total|tax|vat|gst|amount|balance|due|discount|fee|price|net|gross|paid|shipping)\b/i

/** Build an exact-bounds EditRunPart from a contiguous slice of CharBox items. */
function makePart(chars: CharBox[]): EditRunPart | null {
  let start = 0
  while (start < chars.length && /\s/.test(chars[start].ch)) start++
  let end = chars.length
  while (end > start && /\s/.test(chars[end - 1].ch)) end--
  if (start >= end) return null

  const slice = chars.slice(start, end)
  const text = slice.map(c => c.ch).join('')
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const c of slice) {
    if (c.right <= c.left && /\s/.test(c.ch)) continue
    if (c.left < left) left = c.left
    if (c.top < top) top = c.top
    if (c.right > right) right = c.right
    if (c.bottom > bottom) bottom = c.bottom
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null
  return { text, left, top, right: Math.max(right, left + 2), bottom: Math.max(bottom, top + 2) }
}

/**
 * Split one non-rotated text object's PDFium characters into exact-coordinate visual parts:
 * 1) Splits at any real TJ kerning jump or multi-space gap (> max(3, effSize * 0.45)),
 * 2) Within each chunk, splits "Label: Value", multi-amount rows, and "Subtotal 28,750.00"
 *    using real PDFium character boxes (so parts align to 0.01pt on screen).
 */
function buildRunPartsFromCharBoxes(chars: CharBox[], effSize: number): EditRunPart[] {
  if (chars.length === 0) return []
  const gapLimit = Math.max(3, effSize * 0.45)

  // Step 1: Break on visual TJ / column gaps between non-whitespace glyphs
  const chunks: CharBox[][] = []
  let curChunk: CharBox[] = []
  let lastGlyph: CharBox | null = null

  for (const c of chars) {
    const isWs = /\s/.test(c.ch)
    if (isWs) {
      if (curChunk.length > 0) curChunk.push(c)
      continue
    }
    if (lastGlyph && c.left - lastGlyph.right > gapLimit) {
      if (curChunk.length > 0) chunks.push(curChunk)
      curChunk = [c]
    } else {
      curChunk.push(c)
    }
    lastGlyph = c
  }
  if (curChunk.length > 0) chunks.push(curChunk)

  // Step 2: Within each visual chunk, apply semantic field splits ("Label: Value", amounts)
  const parts: EditRunPart[] = []
  const pushPartRange = (arr: CharBox[], s: number, e: number) => {
    const p = makePart(arr.slice(s, e))
    if (p) parts.push(p)
  }

  const splitSemanticValue = (arr: CharBox[], baseStart: number, baseEnd: number) => {
    let s = baseStart
    let e = baseEnd
    while (s < e && /\s/.test(arr[s].ch)) s++
    while (e > s && /\s/.test(arr[e - 1].ch)) e--
    if (s >= e) return

    const sub = arr.slice(s, e)
    const str = sub.map(c => c.ch).join('')

    // Multiple amounts on one chunk (e.g. "Total 28,750.00 1,437.50 30,187.50")
    const toks = str.match(/(?:[$€£₹¥]\s*)?\d[\d,]*(?:\.\d+)?%?/g) ?? []
    const nonNumAlphaWords = str
      .replace(/(?:[$€£₹¥]\s*)?\d[\d,]*(?:\.\d+)?%?/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(w => /[A-Za-z]/.test(w)).length

    if (toks.length >= 2 && nonNumAlphaWords <= 5) {
      let curStart = -1
      const wordRe = /\S+/g
      let wm: RegExpExecArray | null
      let lastWasNum = false
      while ((wm = wordRe.exec(str)) !== null) {
        const w = wm[0]
        const isNum = /^(?:[$€£₹¥])?\d[\d,]*(?:\.\d+)?%?$/.test(w)
        if (curStart === -1) {
          curStart = wm.index
          lastWasNum = isNum
        } else if (isNum || lastWasNum) {
          pushPartRange(sub, curStart, wm.index)
          curStart = wm.index
          lastWasNum = isNum
        }
      }
      if (curStart !== -1) pushPartRange(sub, curStart, sub.length)
      return
    }

    // "Subtotal 28,750.00" or "Total 28,750.00" or "VAT 5%"
    const tm = str.match(TRAILING_AMOUNT_RE)
    if (tm) {
      const label = tm[1]
      const amount = tm[2]
      const wordCount = label.trim().split(/\s+/).length
      const hasInvoiceCue = /[.$€£₹¥%]/.test(amount) || INVOICE_LABEL_RE.test(label)
      if (!label.includes(',') && wordCount <= 3 && !PROSE_TAIL_RE.test(label.trim()) && hasInvoiceCue) {
        const splitIdx = str.length - amount.length
        pushPartRange(sub, 0, splitIdx)
        pushPartRange(sub, splitIdx, sub.length)
        return
      }
    }

    pushPartRange(sub, 0, sub.length)
  }

  for (const chArr of chunks) {
    let ts = 0
    while (ts < chArr.length && /\s/.test(chArr[ts].ch)) ts++
    let te = chArr.length
    while (te > ts && /\s/.test(chArr[te - 1].ch)) te--
    if (ts >= te) continue

    const trimmed = chArr.slice(ts, te)
    const str = trimmed.map(c => c.ch).join('')
    // Handle "Label: Value", "Label :Value", and ":Value" (skipping timestamps like 10:30 or http:)
    const colonSpaceM = str.match(/^([^:\n]{1,32}:)(\s+)(.+)$/)
    const leadingColonM = !colonSpaceM ? str.match(/^(:)(\s*\S.*)$/) : null
    const spaceBeforeColonM = !colonSpaceM && !leadingColonM ? str.match(/^([A-Za-z][^:\n]{0,28}?\s+:)(\s*\S.*)$/) : null

    if (colonSpaceM && /[A-Za-z]/.test(colonSpaceM[1]) && !/^https?:$/i.test(colonSpaceM[1]) && !/^\d+:$/.test(colonSpaceM[1])) {
      const labelEnd = colonSpaceM[1].length
      pushPartRange(trimmed, 0, labelEnd)
      splitSemanticValue(trimmed, labelEnd + colonSpaceM[2].length, trimmed.length)
    } else if (leadingColonM) {
      pushPartRange(trimmed, 0, 1)
      splitSemanticValue(trimmed, 1, trimmed.length)
    } else if (spaceBeforeColonM) {
      const labelEnd = spaceBeforeColonM[1].length
      pushPartRange(trimmed, 0, labelEnd)
      splitSemanticValue(trimmed, labelEnd, trimmed.length)
    } else {
      splitSemanticValue(trimmed, 0, trimmed.length)
    }
  }

  return parts
}

export function buildPageModel(P: any, M: any, page: any, pageIndex: number): PageModel {
  const pageH = P.FPDF_GetPageHeightF ? P.FPDF_GetPageHeightF(page) : P.FPDF_GetPageHeight(page)
  const pageW = P.FPDF_GetPageWidthF ? P.FPDF_GetPageWidthF(page) : P.FPDF_GetPageWidth(page)
  const textPage = P.FPDFText_LoadPage(page)

  // Extract real PDFium per-character bounding boxes keyed by FPDF_PAGEOBJECT handle
  // so internal TJ kerning gaps & invoice columns get exact visual bounds.
  const charMap = new Map<number, CharBox[]>()
  if (P.FPDFText_CountChars && P.FPDFText_GetTextObject && P.FPDFText_GetUnicode && P.FPDFText_GetCharBox) {
    const totalChars = P.FPDFText_CountChars(textPage)
    const lp = malloc(M, 8)
    const rp = malloc(M, 8)
    const bp = malloc(M, 8)
    const tp = malloc(M, 8)
    for (let ci = 0; ci < totalChars; ci++) {
      const objHandle = P.FPDFText_GetTextObject(textPage, ci)
      if (!objHandle) continue
      const uni = P.FPDFText_GetUnicode(textPage, ci)
      if (!uni) continue
      if (!P.FPDFText_GetCharBox(textPage, ci, lp, rp, bp, tp)) continue
      const l = new Float64Array(M.HEAPU8.buffer, lp, 1)[0]
      const r = new Float64Array(M.HEAPU8.buffer, rp, 1)[0]
      const b = new Float64Array(M.HEAPU8.buffer, bp, 1)[0]
      const t = new Float64Array(M.HEAPU8.buffer, tp, 1)[0]
      let arr = charMap.get(objHandle)
      if (!arr) {
        arr = []
        charMap.set(objHandle, arr)
      }
      arr.push({
        ch: String.fromCharCode(uni),
        left: l,
        right: r,
        top: pageH - t,
        bottom: pageH - b,
      })
    }
    free(M, lp)
    free(M, rp)
    free(M, bp)
    free(M, tp)
  }

  const count = P.FPDFPage_CountObjects(page)
  const runs: EditRun[] = []

  const matrixPtr = malloc(M, 24)
  const sizePtr = malloc(M, 4)
  const colorPtr = malloc(M, 16)
  const fontNamePtr = malloc(M, 256)

  for (let i = 0; i < count; i++) {
    const obj = P.FPDFPage_GetObject(page, i)
    if (P.FPDFPageObj_GetType(obj) !== 1) continue // 1 = FPDF_PAGEOBJ_TEXT

    const text = getObjText(P, M, obj, textPage)
    if (!text || text.trim() === '') continue

    const b = getObjBounds(P, M, obj)

    P.FPDFPageObj_GetMatrix(obj, matrixPtr)
    const m = [...new Float32Array(M.HEAPU8.buffer, matrixPtr, 6)]

    P.FPDFTextObj_GetFontSize(obj, sizePtr)
    const rawFontSize = new Float32Array(M.HEAPU8.buffer, sizePtr, 1)[0]
    const effSize = rawFontSize * Math.hypot(m[2], m[3])

    P.FPDFPageObj_GetFillColor(obj, colorPtr, colorPtr + 4, colorPtr + 8, colorPtr + 12)
    const color = [...new Uint32Array(M.HEAPU8.buffer, colorPtr, 4)] as [number, number, number, number]

    const font = P.FPDFTextObj_GetFont(obj)
    P.FPDFFont_GetBaseFontName(font, fontNamePtr, 256)
    const fontName = M.UTF8ToString(fontNamePtr)
    const isEmbedded = !!P.FPDFFont_GetIsEmbedded(font)

    // Convert PDF bottom-left to top-left points
    const topOriginLeft = b.left
    const topOriginRight = b.right
    const topOriginTop = pageH - b.top
    const topOriginBottom = pageH - b.bottom
    const topOriginBaseline = pageH - m[5]

    const isRotated = Math.abs(m[1]) > 0.05 || Math.abs(m[2]) > 0.05
    const resolvedSize = effSize > 0 ? effSize : rawFontSize
    const charBoxes = !isRotated ? charMap.get(obj) : undefined
    const parts = charBoxes && charBoxes.length > 0
      ? buildRunPartsFromCharBoxes(charBoxes, resolvedSize)
      : undefined

    // Trim trailing/leading whitespace bounds using exact glyph boxes so space-padded
    // table cells ("Description     " + "Amount") never touch and merge into one line.
    const tightLeft = parts && parts.length > 0 ? Math.min(...parts.map(p => p.left)) : topOriginLeft
    const tightTop = parts && parts.length > 0 ? Math.min(...parts.map(p => p.top)) : topOriginTop
    const tightRight = parts && parts.length > 0 ? Math.max(...parts.map(p => p.right)) : topOriginRight
    const tightBottom = parts && parts.length > 0 ? Math.max(...parts.map(p => p.bottom)) : topOriginBottom
    const hasTightSinglePart = Boolean(parts && parts.length === 1 && parts[0].text !== text)

    runs.push({
      index: i,
      text,
      left: tightLeft,
      top: tightTop,
      right: tightRight,
      bottom: tightBottom,
      baseline: topOriginBaseline,
      fontSize: resolvedSize,
      color,
      fontName,
      isEmbedded,
      editable: !isRotated,
      nonEditableReason: isRotated ? 'rotated' : undefined,
      ...(parts && (parts.length > 1 || hasTightSinglePart) ? { parts } : {}),
    })
  }

  free(M, matrixPtr)
  free(M, sizePtr)
  free(M, colorPtr)
  free(M, fontNamePtr)
  P.FPDFText_ClosePage(textPage)

  // Cluster runs into lines
  // Sort by baseline (top to bottom) then left (left to right)
  runs.sort((a, b) => {
    if (Math.abs(a.baseline - b.baseline) > 3) {
      return a.baseline - b.baseline
    }
    return a.left - b.left
  })

  const lines: EditLine[] = []
  let currentRuns: EditRun[] = []

  for (const run of runs) {
    if (currentRuns.length === 0) {
      currentRuns.push(run)
      continue
    }

    const prev = currentRuns[currentRuns.length - 1]
    const sameBaseline = Math.abs(run.baseline - prev.baseline) < Math.max(3, prev.fontSize * 0.25)
    const gap = run.left - prev.right
    const closeHorizontally = gap < Math.max(6, prev.fontSize * 0.9)

    if (sameBaseline && closeHorizontally) {
      currentRuns.push(run)
    } else {
      lines.push(createLineFromRuns(currentRuns, lines.length))
      currentRuns = [run]
    }
  }

  if (currentRuns.length > 0) {
    lines.push(createLineFromRuns(currentRuns, lines.length))
  }

  // Cluster lines into blocks
  const blocks: EditBlock[] = []
  let currentLines: EditLine[] = []

  for (const line of lines) {
    if (currentLines.length === 0) {
      currentLines.push(line)
      continue
    }

    const prev = currentLines[currentLines.length - 1]
    const baselineStep = line.baseline - prev.baseline
    const reasonableStep = baselineStep > 0 && baselineStep < prev.fontSize * 2.2
    const alignedLeft = Math.abs(line.left - prev.left) < 15

    if (reasonableStep && alignedLeft) {
      currentLines.push(line)
    } else {
      blocks.push(createBlockFromLines(currentLines, blocks.length))
      currentLines = [line]
    }
  }

  if (currentLines.length > 0) {
    blocks.push(createBlockFromLines(currentLines, blocks.length))
  }

  return {
    pageIndex,
    width: pageW,
    height: pageH,
    lines,
    blocks,
  }
}

function createLineFromRuns(runs: EditRun[], idx: number): EditLine {
  runs.sort((a, b) => a.left - b.left)
  let lineText = ''
  for (let i = 0; i < runs.length; i++) {
    if (i > 0) {
      const prev = runs[i - 1]
      const gap = runs[i].left - prev.right
      if (gap > prev.fontSize * 0.1) {
        lineText += ' '
      }
    }
    lineText += runs[i].text
  }

  const left = Math.min(...runs.map(r => r.left))
  const top = Math.min(...runs.map(r => r.top))
  const right = Math.max(...runs.map(r => r.right))
  const bottom = Math.max(...runs.map(r => r.bottom))
  const baseline = runs[0].baseline
  const fontSize = runs[0].fontSize
  const editable = runs.every(r => r.editable)

  return {
    id: `line-${idx}`,
    runs,
    text: lineText,
    left,
    top,
    right,
    bottom,
    baseline,
    fontSize,
    editable,
  }
}

function createBlockFromLines(lines: EditLine[], idx: number): EditBlock {
  const left = Math.min(...lines.map(l => l.left))
  const top = Math.min(...lines.map(l => l.top))
  const right = Math.max(...lines.map(l => l.right))
  const bottom = Math.max(...lines.map(l => l.bottom))

  return {
    id: `block-${idx}`,
    lines,
    left,
    top,
    right,
    bottom,
  }
}
