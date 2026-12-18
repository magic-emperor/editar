// OCR fallback for image-only pages, via tesseract.js.
//
// All assets are self-hosted under /public/tesseract (worker, LSTM core, eng lang)
// so the zero-outbound guarantee holds at runtime. The page raster comes from the
// existing PDFium engine at 200 DPI (Phase 0: the minimum DPI that clears the 90%
// gate). tesseract.js manages its own worker, so OCR stays off the UI thread.
//
// Output is normalized to point space with a top-left origin (tesseract's native
// origin is already top-left), with per-word confidence preserved for Phase 3.

import { createWorker, OEM, PSM, type Worker as TWorker } from 'tesseract.js'
import { renderPage } from './pdfEngine'
import { OCR_SCALE } from './constants'
import type { TextItem, PageTextLayer } from './types'

const SELF_HOSTED_LANG_PATH = '/tesseract/lang'
const CDN_LANG_PATH = 'https://tessdata.projectnaptha.com/4.0.0_fast/'

let currentLang = localStorage.getItem('ocrLanguage') ?? 'eng'
let workerPromise: Promise<TWorker> | null = null

const OCR_INIT_TIMEOUT_MS = 25000

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      val => { clearTimeout(timer); resolve(val) },
      err => { clearTimeout(timer); reject(err) },
    )
  })
}

function langPath(lang: string): string {
  return lang === 'eng' ? SELF_HOSTED_LANG_PATH : CDN_LANG_PATH
}

async function getWorker(): Promise<TWorker> {
  if (workerPromise) return workerPromise
  const lang = currentLang
  const p = withTimeout(
    (async () => {
      const w = await createWorker(lang, OEM.LSTM_ONLY, {
        workerPath: '/tesseract/worker.min.js',
        corePath:   '/tesseract/core',
        langPath:   langPath(lang),
      })
      // PSM 11 (sparse text): keeps word boxes without imposing a reading order —
      // Phase 0 proved geometric layout beats tesseract's column linearization.
      await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT })
      return w
    })(),
    OCR_INIT_TIMEOUT_MS,
    `OCR initialization timed out for "${lang}". Check your connection or switch back to English (offline built-in).`,
  ).catch(err => {
    if (workerPromise === p) workerPromise = null
    throw err
  })
  workerPromise = p
  return p
}

/** Switch OCR language. Terminates the current worker; next OCR call creates a new one. */
export async function setOcrLanguage(lang: string): Promise<void> {
  if (lang === currentLang) return
  currentLang = lang
  localStorage.setItem('ocrLanguage', lang)
  // Terminate existing workers so next getWorker/getDocWorker creates one with the new language
  if (workerPromise) {
    const w = await workerPromise.catch(() => null)
    if (w) await w.terminate().catch(() => {})
    workerPromise = null
  }
  if (docWorkerPromise) {
    const dw = await docWorkerPromise.catch(() => null)
    if (dw) await dw.terminate().catch(() => {})
    docWorkerPromise = null
  }
}

export function getOcrLanguage(): string { return currentLang }

// Separate worker for document-mode OCR (PDF → Word). Uses PSM.AUTO so tesseract
// applies full page segmentation + paragraph detection — the opposite of the
// sparse-text interactive worker, which is tuned for tables and word boxes.
// Kept distinct so the two PSM settings never clash on a shared worker.
let docWorkerPromise: Promise<TWorker> | null = null

async function getDocWorker(): Promise<TWorker> {
  if (docWorkerPromise) return docWorkerPromise
  const lang = currentLang
  const p = withTimeout(
    (async () => {
      const w = await createWorker(lang, OEM.LSTM_ONLY, {
        workerPath: '/tesseract/worker.min.js',
        corePath:   '/tesseract/core',
        langPath:   langPath(lang),
      })
      // PSM.AUTO (3): page segmentation without OSD (no osd.traineddata needed) —
      // produces a block→paragraph→line tree we use to rebuild flowing paragraphs.
      await w.setParameters({ tessedit_pageseg_mode: PSM.AUTO })
      return w
    })(),
    OCR_INIT_TIMEOUT_MS,
    `OCR initialization timed out for "${lang}". Check your connection or switch back to English (offline built-in).`,
  ).catch(err => {
    if (docWorkerPromise === p) docWorkerPromise = null
    throw err
  })
  docWorkerPromise = p
  return p
}

const MIN_OCR_WIDTH = 1600

/**
 * Rasterize + contrast-normalize a page bitmap for Tesseract LSTM:
 * - Upscales small pages to at least MIN_OCR_WIDTH px (capped at 2.5x) so small text is readable
 * - Converts to grayscale and stretches 0.5%..92% luminance percentiles -> 0..255
 *   so light-gray invoice text turns crisp without thresholding away anti-aliased glyph edges.
 */
async function preprocessBitmapForOcr(
  bitmap: ImageBitmap,
  minWidth = MIN_OCR_WIDTH,
): Promise<{ blob: Blob; upscale: number }> {
  const upscale = bitmap.width > 0 && bitmap.width < minWidth
    ? Math.min(2.5, minWidth / bitmap.width)
    : 1
  const w = Math.max(1, Math.round(bitmap.width * upscale))
  const h = Math.max(1, Math.round(bitmap.height * upscale))

  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('OCR: no 2D context')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()

  try {
    const imgData = ctx.getImageData(0, 0, w, h)
    const d = imgData.data
    const hist = new Uint32Array(256)
    let samples = 0
    // Sample every 2nd pixel for a fast histogram
    for (let i = 0; i < d.length; i += 8) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])
      hist[lum]++
      samples++
    }

    if (samples > 0) {
      const findPct = (pct: number) => {
        const target = samples * pct
        let acc = 0
        for (let v = 0; v < 256; v++) {
          acc += hist[v]
          if (acc >= target) return v
        }
        return 255
      }
      const p50 = findPct(0.5)
      const lo = findPct(0.005)
      const hi = findPct(0.92)
      const darkBackground = p50 < 110

      if (hi - lo >= 20) {
        const span = hi - lo
        const inv = 255 / span
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
          let v = Math.round((lum - lo) * inv)
          if (v < 0) v = 0
          else if (v > 255) v = 255
          if (darkBackground) v = 255 - v
          d[i] = d[i + 1] = d[i + 2] = v
        }
        ctx.putImageData(imgData, 0, 0)
      }
    }
  } catch {
    // Non-fatal: fall back to raw bitmap PNG
  }

  const blob = await canvas.convertToBlob({ type: 'image/png' })
  return { blob, upscale }
}

interface TWord { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }
interface TLine { words?: TWord[] }
interface TPara { lines?: TLine[] }
interface TBlock { paragraphs?: TPara[] }
type TDataWithBlocks = { blocks?: TBlock[] | null }

interface PtWord {
  str: string
  confidence: number
  x: number
  y: number
  w: number
  h: number
  cy: number
}

function medianNum(nums: number[]): number {
  if (nums.length === 0) return 0
  const s = [...nums].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// tesseract v7 returns a block tree; flatten blocks→paragraphs→lines→words.
function flattenWords(blocks: TBlock[] | null | undefined): TWord[] {
  const out: TWord[] = []
  for (const block of blocks ?? [])
    for (const para of block.paragraphs ?? [])
      for (const line of para.lines ?? [])
        for (const word of line.words ?? [])
          if (word?.text?.trim()) out.push(word)
  return out
}

const NOISE_PUNCT_RE = /^[|_\\/.:;,'"~`\-=+*<>()[\]{}]+$/

/**
 * Filter OCR speck noise and geometrically cluster words into editable phrases/cells:
 * - Words on the same visual row merge left-to-right while gaps stay <= 1.35 * median word height
 * - Wider gaps (table columns, label ↔ amount pairs) remain separate selectable cells.
 */
function extractOcrPhrases(blocks: TBlock[] | null | undefined, effScale: number): TextItem[] {
  const raw = flattenWords(blocks)
  const words: PtWord[] = []

  for (const tw of raw) {
    const str = tw.text.trim()
    if (!str) continue
    const x = tw.bbox.x0 / effScale
    const y = tw.bbox.y0 / effScale
    const w = (tw.bbox.x1 - tw.bbox.x0) / effScale
    const h = (tw.bbox.y1 - tw.bbox.y0) / effScale
    if (w <= 1 || h <= 2 || h > 160) continue

    const aspect = w / h
    if (NOISE_PUNCT_RE.test(str) && (aspect > 8 || aspect < 0.125 || tw.confidence < 45)) continue
    if (tw.confidence < 20 && str.length <= 2) continue

    words.push({ str, confidence: tw.confidence, x, y, w, h, cy: y + h * 0.5 })
  }

  if (words.length === 0) return []

  // Group words into horizontal rows using vertical overlap
  words.sort((a, b) => a.cy - b.cy || a.x - b.x)
  const rows: PtWord[][] = []
  for (const wd of words) {
    let bestRow: PtWord[] | null = null
    let bestDelta = Infinity
    for (const row of rows) {
      const ref = row[0]
      const overlap = Math.min(ref.y + ref.h, wd.y + wd.h) - Math.max(ref.y, wd.y)
      const minH = Math.min(ref.h, wd.h)
      const maxH = Math.max(ref.h, wd.h)
      if (maxH / minH > 1.9) continue
      if (overlap < minH * 0.4) continue
      const delta = Math.abs(ref.cy - wd.cy)
      if (delta <= maxH * 0.48 && delta < bestDelta) {
        bestDelta = delta
        bestRow = row
      }
    }
    if (bestRow) bestRow.push(wd)
    else rows.push([wd])
  }

  const items: TextItem[] = []
  const flushPhrase = (group: PtWord[]) => {
    if (group.length === 0) return
    const x = Math.min(...group.map(g => g.x))
    const right = Math.max(...group.map(g => g.x + g.w))
    const y = Math.min(...group.map(g => g.y))
    const bottom = Math.max(...group.map(g => g.y + g.h))
    const medH = medianNum(group.map(g => g.h))
    const h = Math.max(medH, Math.min(medH * 1.25, bottom - y))
    const avgConf = group.reduce((s, g) => s + g.confidence, 0) / group.length

    items.push({
      str: group.map(g => g.str).join(' '),
      x,
      y,
      w: Math.max(2, right - x),
      h,
      baseline: y + h * 0.82,
      source: 'ocr',
      confidence: avgConf,
    })
  }

  for (const row of rows) {
    row.sort((a, b) => a.x - b.x)
    let group: PtWord[] = []
    for (const wd of row) {
      if (group.length === 0) {
        group = [wd]
        continue
      }
      const prev = group[group.length - 1]
      const gap = wd.x - (prev.x + prev.w)
      const refH = medianNum(group.map(g => g.h))
      // Deduplicate near-identical overlapping word detections from sparse segmentation
      if (gap < -Math.min(prev.w, wd.w) * 0.55) {
        if (wd.confidence > prev.confidence) group[group.length - 1] = wd
        continue
      }
      // Join words in the same phrase/cell; split at wider table/column gaps
      if (gap <= Math.max(4, 1.35 * refH)) {
        group.push(wd)
      } else {
        flushPhrase(group)
        group = [wd]
      }
    }
    flushPhrase(group)
  }

  return items
}

/** OCR one page. `pageIndex` is 0-based. Renders @ 200+ DPI via PDFium, enhances contrast, recognizes & clusters phrases. */
export async function ocrPage(docId: string, pageIndex: number): Promise<PageTextLayer> {
  const bitmap = await renderPage(docId, pageIndex, OCR_SCALE).promise
  const bw = bitmap.width
  const bh = bitmap.height
  const { blob, upscale } = await preprocessBitmapForOcr(bitmap)
  const effScale = OCR_SCALE * upscale

  const worker = await getWorker()
  const { data } = await worker.recognize(blob, {}, { blocks: true })
  const items = extractOcrPhrases((data as TDataWithBlocks).blocks, effScale)

  return {
    items,
    source: items.length > 0 ? 'ocr' : 'empty',
    pageWidth:  bw / OCR_SCALE,
    pageHeight: bh / OCR_SCALE,
  }
}

/**
 * OCR one page into flowing paragraphs (for PDF → Word). `pageIndex` is 0-based.
 * Each returned string is one paragraph: tesseract's lines within a paragraph are
 * joined with spaces so the text reflows in Word rather than freezing line breaks.
 */
export async function ocrPageParagraphs(docId: string, pageIndex: number): Promise<string[]> {
  const bitmap = await renderPage(docId, pageIndex, OCR_SCALE).promise
  const { blob } = await preprocessBitmapForOcr(bitmap)

  const worker = await getDocWorker()
  const { data } = await worker.recognize(blob, {}, { blocks: true })

  const paragraphs: string[] = []
  for (const block of (data as TDataWithBlocks).blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      const lines: string[] = []
      for (const line of para.lines ?? []) {
        const words = (line.words ?? [])
          .map(w => (w?.text ?? '').trim())
          .filter(Boolean)
        if (words.length) lines.push(words.join(' '))
      }
      const text = lines.join(' ').replace(/\s+/g, ' ').trim()
      if (text) paragraphs.push(text)
    }
  }
  return paragraphs
}

/** Terminate the tesseract workers. Call on app teardown (rarely needed). */
export async function terminateOcr(): Promise<void> {
  const tasks = []
  if (workerPromise) {
    tasks.push(workerPromise.then(w => w.terminate()).catch(() => {}))
    workerPromise = null
  }
  if (docWorkerPromise) {
    tasks.push(docWorkerPromise.then(w => w.terminate()).catch(() => {}))
    docWorkerPromise = null
  }
  await Promise.all(tasks)
}
