// Text-layer orchestrator: native (pdf.js) first, OCR (tesseract) fallback.
//
// Per-(doc,page) cache so scrolling a page out and back never re-extracts or, more
// importantly, re-OCRs (OCR is the slow path). The cache is keyed by docId, so when
// the document changes (new file or post-edit reopen ⇒ new docId) stale entries are
// dropped via clearTextLayerCache().

import { extractNativeText, closeTextDoc } from './textExtract'
import { ocrPage } from './ocr'
import type { PageTextLayer, TextItem } from './types'

export type TextLayerStatus = 'loading' | 'ocr' | 'ready' | 'none'

function overlapsAnyRect(
  it: TextItem,
  rects: { left: number; top: number; right: number; bottom: number }[],
): boolean {
  const cx = it.x + it.w * 0.5
  const cy = it.y + it.h * 0.5
  const area = Math.max(1, it.w * it.h)
  for (const r of rects) {
    if (cx >= r.left - 2 && cx <= r.right + 2 && cy >= r.top - 2 && cy <= r.bottom + 2) return true
    const ix = Math.max(0, Math.min(it.x + it.w, r.right) - Math.max(it.x, r.left))
    const iy = Math.max(0, Math.min(it.y + it.h, r.bottom) - Math.max(it.y, r.top))
    if ((ix * iy) / area > 0.35) return true
  }
  return false
}

const cache = new Map<string, PageTextLayer>()
const inflight = new Map<string, Promise<PageTextLayer>>()

const key = (docId: string, pageIndex: number) => `${docId}:${pageIndex}`

export function getCachedTextLayer(docId: string, pageIndex: number): PageTextLayer | undefined {
  return cache.get(key(docId, pageIndex))
}

/**
 * Resolve a page's text layer. Tries the native layer; if the page is image-only OR
 * hybrid (raster image + limited applied/overlay text), runs OCR and merges non-overlapping regions.
 * Results are cached and de-duplicated across concurrent callers.
 */
export function loadPageTextLayer(
  docId: string,
  bytes: Uint8Array,
  pageIndex: number,
  onOcrStart?: () => void,
): Promise<PageTextLayer> {
  const k = key(docId, pageIndex)
  const cached = cache.get(k)
  if (cached) return Promise.resolve(cached)
  const running = inflight.get(k)
  if (running) return running

  const task = (async (): Promise<PageTextLayer> => {
    const native = await extractNativeText(docId, bytes, pageIndex)
    const isHybridImagePage = Boolean(native.hasImage)
    if (native.source === 'native' && !isHybridImagePage) {
      cache.set(k, native)
      return native
    }
    // Image-only or hybrid image+text page → run OCR so embedded letterhead/logo images are also editable.
    onOcrStart?.()
    const ocr = await ocrPage(docId, pageIndex)
    const nativeRects = native.items
      .filter(n => !n.rotated)
      .map(n => ({
        left: n.x,
        top: n.y,
        right: n.x + n.w,
        bottom: n.y + n.h,
      }))
    const ocrOnly = native.source === 'native'
      ? ocr.items.filter(o => !overlapsAnyRect(o, nativeRects))
      : ocr.items
    const combinedItems = native.source === 'native'
      ? [...native.items, ...ocrOnly]
      : ocrOnly
    // Keep page dimensions from the native pass when OCR produced none.
    const layer: PageTextLayer = {
      items: combinedItems,
      source: ocrOnly.length > 0 ? 'ocr' : native.source,
      pageWidth:  ocr.pageWidth  || native.pageWidth,
      pageHeight: ocr.pageHeight || native.pageHeight,
      hasImage:   native.hasImage,
      nativeChars: native.nativeChars,
    }
    cache.set(k, layer)
    return layer
  })().finally(() => inflight.delete(k))

  inflight.set(k, task)
  return task
}

/** Force-scan a page with OCR (e.g. for outlined vector logos where hasImage is false) and cache non-overlapping regions. */
export async function forceScanPageOcr(
  docId: string,
  bytes: Uint8Array,
  pageIndex: number,
  onOcrStart?: () => void,
): Promise<PageTextLayer> {
  const k = key(docId, pageIndex)
  onOcrStart?.()
  const native = await extractNativeText(docId, bytes, pageIndex)
  const ocr = await ocrPage(docId, pageIndex)
  const nativeRects = native.items
    .filter(n => !n.rotated)
    .map(n => ({ left: n.x, top: n.y, right: n.x + n.w, bottom: n.y + n.h }))
  const ocrOnly = native.source === 'native'
    ? ocr.items.filter(o => !overlapsAnyRect(o, nativeRects))
    : ocr.items
  const combinedItems = native.source === 'native' ? [...native.items, ...ocrOnly] : ocrOnly
  const layer: PageTextLayer = {
    items: combinedItems,
    source: ocrOnly.length > 0 ? 'ocr' : native.source,
    pageWidth: ocr.pageWidth || native.pageWidth,
    pageHeight: ocr.pageHeight || native.pageHeight,
    hasImage: native.hasImage,
    nativeChars: native.nativeChars,
  }
  cache.set(k, layer)
  return layer
}

/** All cached text across the document, in page order — used by find-in-page. */
export function allCachedText(docId: string, pageCount: number): PageTextLayer[] {
  const out: PageTextLayer[] = []
  for (let i = 0; i < pageCount; i++) {
    const l = cache.get(key(docId, i))
    if (l) out[i] = l
  }
  return out
}

/** Drop cache + pdf.js doc for a document (or everything). Call on file change. */
export function clearTextLayerCache(docId?: string): void {
  if (!docId) { cache.clear(); inflight.clear(); closeTextDoc(); return }
  for (const k of [...cache.keys()]) if (k.startsWith(`${docId}:`)) cache.delete(k)
  for (const k of [...inflight.keys()]) if (k.startsWith(`${docId}:`)) inflight.delete(k)
  closeTextDoc(docId)
}
