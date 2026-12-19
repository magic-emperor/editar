import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { resolveFont } from './fontResolver'
import type { EditOp } from './types'

// ─── Types ────────────────────────────────────────────────────────────────────

export type WatermarkPos =
  | 'top-left' | 'top-right' | 'center'
  | 'bottom-left' | 'bottom-right' | 'diagonal'

export type PageNumberPos = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
export type PageNumberStyle = 'number' | 'page_of_total' | 'slash_total'

export type PdfOpRequest =
  | { op: 'merge'; files: Uint8Array[] }
  | { op: 'split'; file: Uint8Array; splitAfterPages: number[] }
  | { op: 'extract'; file: Uint8Array; pages: number[] }
  | { op: 'remove'; file: Uint8Array; pages: number[] }
  | { op: 'reorder'; file: Uint8Array; newOrder: number[] }
  | { op: 'rotate'; file: Uint8Array; pageIndex: number; rotateDegrees: 90 | 180 | 270 }
  | { op: 'compress'; file: Uint8Array; level?: 'low' | 'recommended' | 'extreme'; removeMetadata?: boolean }
  | { op: 'watermark'; file: Uint8Array; text: string; opacity: number; position: WatermarkPos }
  | { op: 'pageNumbers'; file: Uint8Array; startAt: number; position: PageNumberPos; size?: number; style?: PageNumberStyle }
  | { op: 'flatten'; file: Uint8Array }
  | { op: 'crop'; file: Uint8Array; margins: { top: number; right: number; bottom: number; left: number }; pages?: number[] }
  | { op: 'bates'; file: Uint8Array; prefix: string; startAt: number; digits: number; headerText?: string; footerText?: string; position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right' }
  | { op: 'editPage'; file: Uint8Array; edits: EditOp[] }
  | { op: 'imagesToPdf'; images: { bytes: Uint8Array; mime: string }[]; pageSize?: 'fit' | 'a4' | 'letter' }

// Single-result ops return Uint8Array; split returns Uint8Array[]
export async function execOp(req: PdfOpRequest): Promise<Uint8Array | Uint8Array[]> {
  switch (req.op) {
    case 'merge':       return mergePDFs(req.files)
    case 'split':       return splitPDF(req.file, req.splitAfterPages)
    case 'extract':     return extractPages(req.file, req.pages)
    case 'remove':      return removePages(req.file, req.pages)
    case 'reorder':     return reorderPages(req.file, req.newOrder)
    case 'rotate':      return rotatePage(req.file, req.pageIndex, req.rotateDegrees)
    case 'compress':    return compressPDF(req.file, req.level, req.removeMetadata)
    case 'watermark':   return addWatermark(req.file, req.text, req.opacity, req.position)
    case 'pageNumbers': return addPageNumbers(req.file, req.startAt, req.position, req.size, req.style)
    case 'flatten':     return flattenPDF(req.file)
    case 'crop':        return cropPDF(req.file, req.margins, req.pages)
    case 'bates':       return addBatesAndHeaders(req.file, req.prefix, req.startAt, req.digits, req.headerText, req.footerText, req.position)
    case 'editPage':    return editPage(req.file, req.edits)
    case 'imagesToPdf': return imagesToPdf(req.images, req.pageSize)
  }
}

// ─── Guards ───────────────────────────────────────────────────────────────────

function assertUnencrypted(doc: PDFDocument, op: string): void {
  if (doc.isEncrypted) throw new Error(
    `Cannot ${op} a password-protected PDF. Remove the password in your original PDF application first.`
  )
}

// ─── Operations ───────────────────────────────────────────────────────────────

async function mergePDFs(files: Uint8Array[]): Promise<Uint8Array> {
  const merged = await PDFDocument.create()
  for (const bytes of files) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
    assertUnencrypted(src, 'merge')
    const count = src.getPageCount()
    const copied = await merged.copyPages(src, range(count))
    for (const p of copied) merged.addPage(p)
  }
  return save(merged)
}

// splitAfterPages: 0-based indices after which a split occurs.
// e.g. [2] on a 5-page doc → parts [0-2] and [3-4]
async function splitPDF(file: Uint8Array, splitAfterPages: number[]): Promise<Uint8Array[]> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  assertUnencrypted(src, 'split')
  const count = src.getPageCount()
  const breakpoints = [0, ...splitAfterPages.map(p => p + 1), count]
  const parts: Uint8Array[] = []
  for (let i = 0; i < breakpoints.length - 1; i++) {
    const start = breakpoints[i]
    const end   = breakpoints[i + 1]
    if (start >= end) continue
    const part = await PDFDocument.create()
    const copied = await part.copyPages(src, range(end - start, start))
    for (const p of copied) part.addPage(p)
    parts.push(await save(part))
  }
  return parts
}

async function extractPages(file: Uint8Array, pages: number[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  assertUnencrypted(src, 'extract pages')
  const out = await PDFDocument.create()
  const copied = await out.copyPages(src, pages)
  for (const p of copied) out.addPage(p)
  return save(out)
}

async function removePages(file: Uint8Array, pages: number[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  assertUnencrypted(src, 'remove pages')
  const total = src.getPageCount()
  // Copy only the pages we KEEP into a fresh document — always faster than
  // calling removePage() N times then serializing the mutated original.
  const removeSet = new Set(pages)
  const keepIndices = Array.from({ length: total }, (_, i) => i)
    .filter(i => !removeSet.has(i))
  if (keepIndices.length === 0) {
    throw new Error("You can't remove all pages. Leave at least one page.")
  }
  const out = await PDFDocument.create()
  const copied = await out.copyPages(src, keepIndices)
  for (const p of copied) out.addPage(p)
  return save(out)
}

async function reorderPages(file: Uint8Array, newOrder: number[]): Promise<Uint8Array> {
  const src   = await PDFDocument.load(file, { ignoreEncryption: true })
  assertUnencrypted(src, 'reorder pages')
  const count = src.getPageCount()
  if (newOrder.length < count)
    throw new Error(
      `List all ${count} pages — you only listed ${newOrder.length}. ` +
      `Example: "${range(count).map(i => i + 1).join(', ')}"`,
    )
  for (const i of newOrder) {
    if (i < 0 || i >= count)
      throw new Error(`Page ${i + 1} does not exist — document has ${count} page${count === 1 ? '' : 's'}`)
  }
  const out    = await PDFDocument.create()
  const copied = await out.copyPages(src, newOrder)
  for (const p of copied) out.addPage(p)
  return save(out)
}

async function rotatePage(
  file: Uint8Array,
  pageIndex: number,
  rotateDegrees: 90 | 180 | 270,
): Promise<Uint8Array> {
  const doc   = await PDFDocument.load(file)
  assertUnencrypted(doc, 'rotate')
  const count = doc.getPageCount()
  if (pageIndex < 0 || pageIndex >= count)
    throw new Error(`Page ${pageIndex + 1} does not exist — this document has ${count} page${count === 1 ? '' : 's'}`)
  doc.getPage(pageIndex).setRotation(degrees(rotateDegrees))
  return save(doc)
}

async function compressPDF(
  file: Uint8Array,
  level: 'low' | 'recommended' | 'extreme' = 'recommended',
  removeMetadata = true,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(file, { ignoreEncryption: true })
  assertUnencrypted(doc, 'compress')

  // 1. Strip document metadata, XML schema packets, and unnecessary structures
  if (removeMetadata) {
    try {
      doc.catalog.delete(PDFName.of('Metadata'))
      doc.catalog.delete(PDFName.of('PieceInfo'))
      doc.catalog.delete(PDFName.of('StructTreeRoot'))
      doc.catalog.delete(PDFName.of('OCProperties'))
      doc.catalog.delete(PDFName.of('SpiderInfo'))
      doc.setTitle('')
      doc.setAuthor('')
      doc.setSubject('')
      doc.setKeywords([])
      doc.setProducer('EDITAR')
      doc.setCreator('EDITAR')
    } catch (e) {
      console.warn('Metadata pruning skipped:', e)
    }
  }

  // 2. Optimize and recompress embedded images
  if (level === 'recommended' || level === 'extreme') {
    const quality = level === 'extreme' ? 0.62 : 0.80
    const maxDim  = level === 'extreme' ? 1600 : 2200

    if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined') {
      try {
        const indirectObjects = doc.context.enumerateIndirectObjects()
        for (const [, obj] of indirectObjects) {
          if (obj instanceof PDFRawStream) {
            const dict = obj.dict
            const subtype = dict.get(PDFName.of('Subtype'))
            if (subtype?.toString() === '/Image') {
              const filter = dict.get(PDFName.of('Filter'))
              const filterName = filter?.toString()

              // DCTDecode is JPEG
              if (filterName === '/DCTDecode' && obj.contents.length > 8192) {
                try {
                  const blob = new Blob([obj.contents as BlobPart], { type: 'image/jpeg' })
                  const bmp = await createImageBitmap(blob)
                  let w = bmp.width
                  let h = bmp.height
                  if (w > maxDim || h > maxDim) {
                    const ratio = Math.min(maxDim / w, maxDim / h)
                    w = Math.max(1, Math.round(w * ratio))
                    h = Math.max(1, Math.round(h * ratio))
                  }
                  const canvas = new OffscreenCanvas(w, h)
                  const ctx = canvas.getContext('2d')
                  if (ctx) {
                    ctx.drawImage(bmp, 0, 0, w, h)
                    const newBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality })
                    const newBytes = new Uint8Array(await newBlob.arrayBuffer())
                    // Only apply if the compressed image is actually smaller
                    if (newBytes.length < obj.contents.length * 0.95) {
                      (obj as { contents: Uint8Array }).contents = newBytes
                      dict.set(PDFName.of('Length'), PDFNumber.of(newBytes.length))
                      dict.set(PDFName.of('Width'), PDFNumber.of(w))
                      dict.set(PDFName.of('Height'), PDFNumber.of(h))
                    }
                  }
                } catch {
                  // Keep original image if decoding or canvas conversion failed
                }
              }
            }
          }
        }
      } catch (err) {
        console.warn('Image optimization skipped:', err)
      }
    }
  }

  // 3. Save with PDF object stream packaging
  return save(doc, true)
}

async function addWatermark(
  file: Uint8Array,
  text: string,
  opacity: number,
  position: WatermarkPos,
): Promise<Uint8Array> {
  const doc  = await PDFDocument.load(file)
  assertUnencrypted(doc, 'watermark')
  const font = await doc.embedFont(StandardFonts.Helvetica)

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize()
    const fontSize  = Math.round(Math.min(width, height) * 0.08)
    const textWidth = font.widthOfTextAtSize(text, fontSize)
    const margin    = Math.round(Math.min(width, height) * 0.07)

    let x: number, y: number, angleDeg = 0

    if (position === 'diagonal') {
      // Angle follows the page's own diagonal so it scales to any page size
      angleDeg = Math.atan2(height, width) * (180 / Math.PI)
      const rad = angleDeg * (Math.PI / 180)
      // Compute origin so the text's visual centre lands at the page centre
      x = width  / 2 - (textWidth / 2) * Math.cos(rad) + (fontSize / 2) * Math.sin(rad)
      y = height / 2 - (textWidth / 2) * Math.sin(rad) - (fontSize / 2) * Math.cos(rad)
    } else {
      switch (position) {
        case 'top-left':    x = margin;                     y = height - fontSize - margin; break
        case 'top-right':   x = width - textWidth - margin; y = height - fontSize - margin; break
        case 'bottom-left': x = margin;                     y = margin; break
        case 'bottom-right':x = width - textWidth - margin; y = margin; break
        default:            x = (width - textWidth) / 2;   y = (height - fontSize) / 2 // center
      }
    }

    page.drawText(text, {
      x, y,
      size:   fontSize,
      font,
      color:  rgb(0, 0, 0),  // black so opacity slider is clearly visible
      opacity,
      rotate: degrees(angleDeg),
    })
  }
  return save(doc)
}

async function addPageNumbers(
  file: Uint8Array,
  startAt: number,
  position: PageNumberPos,
  fontSize = 14,
  style: PageNumberStyle = 'number',
): Promise<Uint8Array> {
  const doc    = await PDFDocument.load(file)
  assertUnencrypted(doc, 'add page numbers')
  const font   = await doc.embedFont(StandardFonts.Helvetica)
  const margin = 28
  const size   = Math.max(8, Math.min(36, fontSize))
  const pages  = doc.getPages()
  const totalDisplay = startAt + pages.length - 1

  pages.forEach((page, i) => {
    const { width, height } = page.getSize()
    const num = startAt + i
    const label =
      style === 'page_of_total'
        ? `Page ${num} of ${totalDisplay}`
        : style === 'slash_total'
          ? `${num} / ${totalDisplay}`
          : String(num)
    const tw = font.widthOfTextAtSize(label, size)
    const isTop = position.startsWith('top-')
    const y = isTop ? height - margin - size : margin
    const x = position.endsWith('-left')
      ? margin
      : position.endsWith('-center')
        ? (width - tw) / 2
        : width - tw - margin

    page.drawText(label, {
      x,
      y,
      size,
      font,
      color: rgb(0, 0, 0),
    })
  })
  return save(doc)
}

async function flattenPDF(file: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(file)
  assertUnencrypted(doc, 'flatten')
  try {
    doc.getForm().flatten()
  } catch {
    // Document may not contain interactive form fields; re-saving still cleans object structure
  }
  return save(doc)
}

async function cropPDF(
  file: Uint8Array,
  margins: { top: number; right: number; bottom: number; left: number },
  targetPages?: number[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(file)
  assertUnencrypted(doc, 'crop')
  const pages = doc.getPages()
  const targetSet = targetPages && targetPages.length > 0 ? new Set(targetPages) : null
  pages.forEach((page, idx) => {
    if (targetSet && !targetSet.has(idx)) return
    const crop = page.getCropBox()
    const newW = Math.max(24, crop.width - margins.left - margins.right)
    const newH = Math.max(24, crop.height - margins.top - margins.bottom)
    page.setCropBox(crop.x + margins.left, crop.y + margins.bottom, newW, newH)
  })
  return save(doc)
}

async function addBatesAndHeaders(
  file: Uint8Array,
  prefix: string,
  startAt: number,
  digits: number,
  headerText = '',
  footerText = '',
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right' = 'bottom-right',
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(file)
  assertUnencrypted(doc, 'add Bates stamps')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const margin = 24
  const size = 9.5
  const cleanPad = Math.max(1, Math.min(10, digits))

  doc.getPages().forEach((page, i) => {
    const { width, height } = page.getSize()
    const bates = `${prefix}${String(startAt + i).padStart(cleanPad, '0')}`
    const tw = font.widthOfTextAtSize(bates, size)
    let bx: number
    let by: number
    if (position === 'top-left') { bx = margin; by = height - margin - size }
    else if (position === 'top-right') { bx = width - tw - margin; by = height - margin - size }
    else if (position === 'bottom-left') { bx = margin; by = margin }
    else if (position === 'bottom-center') { bx = (width - tw) / 2; by = margin }
    else { bx = width - tw - margin; by = margin }

    page.drawText(bates, { x: bx, y: by, size, font, color: rgb(0.22, 0.22, 0.25) })

    if (headerText.trim()) {
      const hw = font.widthOfTextAtSize(headerText.trim(), size)
      page.drawText(headerText.trim(), {
        x: Math.max(margin, (width - hw) / 2),
        y: height - margin - size,
        size,
        font,
        color: rgb(0.32, 0.32, 0.35),
      })
    }
    if (footerText.trim()) {
      const fw = font.widthOfTextAtSize(footerText.trim(), size)
      page.drawText(footerText.trim(), {
        x: position === 'bottom-center' ? margin : Math.max(margin, (width - fw) / 2),
        y: margin,
        size,
        font,
        color: rgb(0.32, 0.32, 0.35),
      })
    }
  })

  return save(doc)
}

interface PageBox { x: number; y: number; width: number; height: number }

// Convert visual top-left CropBox coordinates (from EditLayer / PDFium) back to
// unrotated PDF user-space coordinates, accounting for CropBox offset & /Rotate.
function visualToPdfPoint(vx: number, vy: number, crop: PageBox, rotAngle: number): { x: number; y: number } {
  switch (rotAngle) {
    case 90:  return { x: crop.x + vy, y: crop.y + vx }
    case 180: return { x: crop.x + crop.width - vx, y: crop.y + vy }
    case 270: return { x: crop.x + crop.width - vy, y: crop.y + crop.height - vx }
    default:  return { x: crop.x + vx, y: crop.y + crop.height - vy }
  }
}

function visualRectToPdfRect(
  vx: number, vy: number, vw: number, vh: number, crop: PageBox, rotAngle: number,
): PageBox {
  const p1 = visualToPdfPoint(vx, vy, crop, rotAngle)
  const p2 = visualToPdfPoint(vx + vw, vy + vh, crop, rotAngle)
  const minX = Math.min(p1.x, p2.x)
  const minY = Math.min(p1.y, p2.y)
  return { x: minX, y: minY, width: Math.abs(p2.x - p1.x), height: Math.abs(p2.y - p1.y) }
}

// Apply pending edits by redact-and-redraw. Edit geometry is in point space with a
// top-left origin; pdf-lib uses a bottom-left origin, so coordinates are transformed
// per page CropBox and Rotation.
async function editPage(file: Uint8Array, edits: EditOp[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(file)
  assertUnencrypted(doc, 'edit')
  doc.registerFontkit(fontkit)
  const pages = doc.getPages()
  const fontCache = new Map<string, PDFFont>()

  for (const e of edits) {
    const page = pages[e.page]
    if (!page) continue
    const crop = page.getCropBox()
    const rotAngle = ((page.getRotation().angle % 360) + 360) % 360
    const { x, y, w, h } = e.bbox

    if (e.kind === 'redact') {
      const r = visualRectToPdfRect(x, y, w, h, crop, rotAngle)
      page.drawRectangle({ x: r.x, y: r.y, width: r.width, height: r.height, color: rgb(...e.fill) })
      continue
    }

    const font = await resolveFont(doc, e.style, e.newText, fontCache)
    const size = e.style.size

    // replace: cover the original first
    if (e.kind === 'replace') {
      const cb = e.coverBox ?? e.bbox
      const r = visualRectToPdfRect(cb.x, cb.y, cb.w, cb.h, crop, rotAngle)
      page.drawRectangle({ x: r.x, y: r.y, width: r.width, height: r.height, color: rgb(...e.bg) })
    }

    // true-edit A3: use the real baseline captured from the source TextItem when we have
    // one (replace/add from a click); otherwise estimate baseline matching top-aligned preview.
    const baselineFromTop = e.baselineY ?? (y + size * 0.85)
    const leftPad = e.kind === 'add' ? Math.min(2, size * 0.08) : size * 0.04
    const pos = visualToPdfPoint(x + leftPad, baselineFromTop, crop, rotAngle)
    const textOpts: Parameters<typeof page.drawText>[1] = {
      x: pos.x,
      y: pos.y,
      size,
      font,
      color: rgb(...e.style.color),
      ...(rotAngle !== 0 ? { rotate: degrees(rotAngle) } : {}),
    }
    if (e.kind === 'add' || e.newText.includes('\n')) {
      textOpts.maxWidth = Math.max(w - 4, size)
      textOpts.lineHeight = size * 1.1
    }
    page.drawText(e.newText, textOpts)

    if (e.style.strikethrough) {
      const strikeY = baselineFromTop - size * 0.3
      const sStart = visualToPdfPoint(x + leftPad, strikeY, crop, rotAngle)
      const sWidth = Math.min(w, font.widthOfTextAtSize(e.newText.split('\n')[0] || '', size))
      const sEnd = visualToPdfPoint(x + leftPad + sWidth, strikeY, crop, rotAngle)
      page.drawLine({
        start: sStart,
        end: sEnd,
        thickness: Math.max(0.75, size * 0.07),
        color: rgb(...e.style.color),
      })
    }
  }

  return save(doc)
}

// Combine images into a PDF, one page per image (fit to image dimensions or standard A4/Letter sheet).
// Only PNG/JPEG reach here — other formats are transcoded to PNG on the main thread first.
async function imagesToPdf(
  images: { bytes: Uint8Array; mime: string }[],
  pageSize: 'fit' | 'a4' | 'letter' = 'fit',
): Promise<Uint8Array> {
  if (images.length === 0) throw new Error('No images to combine')
  const PAGE_DIMS: Record<'a4' | 'letter', [number, number]> = {
    a4: [595.28, 841.89],
    letter: [612, 792],
  }
  const MARGIN = 24
  const doc = await PDFDocument.create()
  for (const img of images) {
    const embed = img.mime.includes('png') ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes)
    if (pageSize === 'fit') {
      const page = doc.addPage([embed.width, embed.height])
      page.drawImage(embed, { x: 0, y: 0, width: embed.width, height: embed.height })
    } else {
      const [pw, ph] = PAGE_DIMS[pageSize]
      const page = doc.addPage([pw, ph])
      const availW = pw - MARGIN * 2
      const availH = ph - MARGIN * 2
      const scale = Math.min(availW / Math.max(embed.width, 1), availH / Math.max(embed.height, 1))
      const dw = embed.width * scale
      const dh = embed.height * scale
      page.drawImage(embed, {
        x: (pw - dw) / 2,
        y: (ph - dh) / 2,
        width: dw,
        height: dh,
      })
    }
  }
  return save(doc)
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function range(length: number, offset = 0): number[] {
  return Array.from({ length }, (_, i) => offset + i)
}

async function save(doc: PDFDocument, useObjectStreams = false): Promise<Uint8Array> {
  // .slice() ensures the returned Uint8Array owns its buffer (safe to transfer)
  return (await doc.save({ useObjectStreams })).slice()
}
