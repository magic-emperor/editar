import { PDFDocument, rgb, type PDFImage } from 'pdf-lib'
import type { OverlayItem } from './overlayStore'

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const bin = atob(base64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function hexToRgb01(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return [0.71, 0.27, 0.18]
  return [
    parseInt(m[1], 16) / 255,
    parseInt(m[2], 16) / 255,
    parseInt(m[3], 16) / 255,
  ]
}

/**
 * Burns placed signatures, images/logos, and vector shapes directly into PDF pages.
 * Isolated from editEngine & pdfOps so existing text editing remains completely untouched.
 */
export async function burnOverlaysIntoPdf(
  bytes: Uint8Array,
  overlays: OverlayItem[],
): Promise<Uint8Array> {
  if (overlays.length === 0) return bytes

  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const pages = doc.getPages()
  const imageCache = new Map<string, PDFImage>()

  for (const item of overlays) {
    const page = pages[item.pageIndex]
    if (!page) continue
    const pageH = page.getHeight()

    if (item.kind === 'shape') {
      const [sr, sg, sb] = hexToRgb01(item.strokeColor)
      const stroke = rgb(sr, sg, sb)
      const fill = item.fillColor && item.fillColor !== 'transparent'
        ? (() => {
            const [fr, fg, fb] = hexToRgb01(item.fillColor)
            return rgb(fr, fg, fb)
          })()
        : undefined
      const x1 = item.x
      const y1Top = item.y
      const x2 = item.x + item.w
      const y2Top = item.y + item.h
      const pdfBottom = pageH - Math.max(y1Top, y2Top)
      const pdfLeft = Math.min(x1, x2)
      const absW = Math.max(1, Math.abs(item.w))
      const absH = Math.max(1, Math.abs(item.h))

      if (item.shapeType === 'rect') {
        page.drawRectangle({
          x: pdfLeft,
          y: pdfBottom,
          width: absW,
          height: absH,
          borderColor: stroke,
          borderWidth: item.strokeWidth,
          borderOpacity: item.opacity,
          ...(fill ? { color: fill, opacity: item.opacity * 0.25 } : {}),
        })
      } else if (item.shapeType === 'circle') {
        page.drawEllipse({
          x: pdfLeft + absW / 2,
          y: pdfBottom + absH / 2,
          xScale: absW / 2,
          yScale: absH / 2,
          borderColor: stroke,
          borderWidth: item.strokeWidth,
          borderOpacity: item.opacity,
          ...(fill ? { color: fill, opacity: item.opacity * 0.25 } : {}),
        })
      } else {
        const sx = item.x
        const sy = pageH - item.y
        const ex = item.x + item.w
        const ey = pageH - (item.y + item.h)
        page.drawLine({
          start: { x: sx, y: sy },
          end: { x: ex, y: ey },
          thickness: item.strokeWidth,
          color: stroke,
          opacity: item.opacity,
        })
        if (item.shapeType === 'arrow') {
          const angle = Math.atan2(ey - sy, ex - sx)
          const headLen = Math.max(8, item.strokeWidth * 4)
          const a1 = angle - Math.PI / 6
          const a2 = angle + Math.PI / 6
          page.drawLine({
            start: { x: ex, y: ey },
            end: { x: ex - headLen * Math.cos(a1), y: ey - headLen * Math.sin(a1) },
            thickness: item.strokeWidth,
            color: stroke,
            opacity: item.opacity,
          })
          page.drawLine({
            start: { x: ex, y: ey },
            end: { x: ex - headLen * Math.cos(a2), y: ey - headLen * Math.sin(a2) },
            thickness: item.strokeWidth,
            color: stroke,
            opacity: item.opacity,
          })
        }
      }
      continue
    }

    if (item.maskBg) {
      page.drawRectangle({
        x: Math.max(0, item.x - 1),
        y: Math.max(0, pageH - (item.y + item.h) - 1),
        width: item.w + 2,
        height: item.h + 2,
        color: rgb(1, 1, 1),
      })
    }

    let embedded = imageCache.get(item.dataUrl)
    if (!embedded) {
      const raw = dataUrlToBytes(item.dataUrl)
      embedded = item.mime === 'image/jpeg' ? await doc.embedJpg(raw) : await doc.embedPng(raw)
      imageCache.set(item.dataUrl, embedded)
    }

    page.drawImage(embedded, {
      x: item.x,
      y: pageH - (item.y + item.h),
      width: item.w,
      height: item.h,
      opacity: item.opacity,
    })
  }

  return new Uint8Array(await doc.save())
}
