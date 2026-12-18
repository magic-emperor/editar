import { PDFDocument, degrees } from 'pdf-lib'
import { convertToImages, openDocument, closeDocument, runOp } from './pdfEngine'
import { initEditSession, saveEngineDoc, closeEditSession } from './editEngine/editEngine'

/**
 * Pure page-level PDF helpers used by ThumbnailStrip quick actions.
 * Keeps PDFViewer/ThumbnailStrip loosely coupled from pdf-lib internals.
 */
export async function rotateSinglePage(bytes: Uint8Array, pageIndex: number, deltaDeg = 90): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const page = doc.getPage(pageIndex)
  const cur = page.getRotation().angle
  page.setRotation(degrees((cur + deltaDeg + 360) % 360))
  return (await doc.save()).slice()
}

export async function duplicateSinglePage(bytes: Uint8Array, pageIndex: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const [copy] = await doc.copyPages(doc, [pageIndex])
  doc.insertPage(pageIndex + 1, copy)
  return (await doc.save()).slice()
}

export async function deleteSinglePage(bytes: Uint8Array, pageIndex: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  if (doc.getPageCount() <= 1) throw new Error('Cannot delete the only remaining page.')
  doc.removePage(pageIndex)
  return (await doc.save()).slice()
}

export async function moveSinglePage(bytes: Uint8Array, fromIndex: number, toIndex: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const count = doc.getPageCount()
  if (fromIndex === toIndex || toIndex < 0 || toIndex >= count) return bytes
  const order = Array.from({ length: count }, (_, i) => i)
  const [moved] = order.splice(fromIndex, 1)
  order.splice(toIndex, 0, moved)
  const out = await PDFDocument.create()
  const copied = await out.copyPages(doc, order)
  for (const p of copied) out.addPage(p)
  return (await out.save()).slice()
}

/**
 * Unlocks a password-protected PDF cleanly. Tries lossless vector save via PDFium
 * first; if encryption metadata remains, renders high-resolution pages and rebuilds
 * an unencrypted PDF so it opens cleanly in every viewer.
 */
export async function unlockPdfDocument(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  try {
    await initEditSession(bytes, password || undefined)
    const saved = await saveEngineDoc()
    await closeEditSession().catch(() => {})
    const check = await PDFDocument.load(saved, { ignoreEncryption: true })
    if (!check.isEncrypted) return saved
  } catch {
    await closeEditSession().catch(() => {})
  }

  // Fallback: render decrypted pages cleanly with password and re-assemble unencrypted PDF
  const { docId } = await openDocument(bytes, password || null)
  try {
    const pngs = await convertToImages(docId, 'png', 200 / 72, 0.92)
    return await runOp({
      op: 'imagesToPdf',
      images: pngs.map(b => ({ bytes: b, mime: 'image/png' })),
      pageSize: 'fit',
    })
  } finally {
    closeDocument(docId)
  }
}
