import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { Annotation } from './annotationStore'

function hexToRgb01(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return [1, 0.92, 0.23]
  return [
    parseInt(m[1], 16) / 255,
    parseInt(m[2], 16) / 255,
    parseInt(m[3], 16) / 255,
  ]
}

/**
 * Renders in-app annotations (highlight, underline, strikethrough, sticky notes)
 * directly onto PDF pages with pdf-lib so exports and applied documents preserve them.
 */
export async function burnAnnotationsIntoPdf(
  bytes: Uint8Array,
  annotations: Annotation[],
): Promise<Uint8Array> {
  if (annotations.length === 0) return bytes

  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const pages = doc.getPages()
  const hasNotes = annotations.some(a => a.kind === 'note')
  const font = hasNotes ? await doc.embedFont(StandardFonts.Helvetica) : null

  for (const ann of annotations) {
    const page = pages[ann.pageIndex]
    if (!page) continue
    const pageH = page.getHeight()
    const [r, g, b] = hexToRgb01(ann.color)
    const color = rgb(r, g, b)

    if (ann.kind === 'note') {
      const ax = ann.anchorPos?.x ?? 40
      const ay = ann.anchorPos?.y ?? 40
      const badgeSize = 14
      const pdfY = pageH - ay - badgeSize

      page.drawRectangle({
        x: ax,
        y: pdfY,
        width: badgeSize,
        height: badgeSize,
        color,
        borderColor: rgb(0.25, 0.2, 0.1),
        borderWidth: 0.75,
        opacity: 0.92,
      })

      const text = (ann.note ?? '').trim()
      if (text && font) {
        const lines = text.split(/\r?\n/).slice(0, 6)
        const fontSize = 8.5
        const lineH = 11
        const maxLen = Math.max(...lines.map(l => l.length), 4)
        const boxW = Math.min(200, Math.max(52, maxLen * 4.7 + 12))
        const boxH = lines.length * lineH + 8
        const boxX = Math.min(ax + badgeSize + 4, Math.max(4, page.getWidth() - boxW - 4))
        const boxY = Math.max(4, pageH - ay - boxH)

        page.drawRectangle({
          x: boxX,
          y: boxY,
          width: boxW,
          height: boxH,
          color: rgb(1, 0.98, 0.86),
          borderColor: rgb(0.75, 0.65, 0.35),
          borderWidth: 0.75,
        })
        lines.forEach((line, idx) => {
          page.drawText(line.slice(0, 44), {
            x: boxX + 6,
            y: boxY + boxH - 12 - idx * lineH,
            size: fontSize,
            font,
            color: rgb(0.15, 0.13, 0.1),
          })
        })
      }
      continue
    }

    for (const rect of ann.rects) {
      if (rect.w <= 0 || rect.h <= 0) continue
      if (ann.kind === 'highlight') {
        page.drawRectangle({
          x: rect.x,
          y: pageH - (rect.y + rect.h),
          width: rect.w,
          height: rect.h,
          color,
          opacity: 0.35,
        })
      } else if (ann.kind === 'underline') {
        const y = pageH - (rect.y + rect.h)
        page.drawLine({
          start: { x: rect.x, y },
          end: { x: rect.x + rect.w, y },
          thickness: Math.max(1.2, rect.h * 0.08),
          color,
        })
      } else if (ann.kind === 'strikethrough') {
        const y = pageH - (rect.y + rect.h / 2)
        page.drawLine({
          start: { x: rect.x, y },
          end: { x: rect.x + rect.w, y },
          thickness: Math.max(1.2, rect.h * 0.08),
          color,
        })
      }
    }
  }

  return new Uint8Array(await doc.save())
}
