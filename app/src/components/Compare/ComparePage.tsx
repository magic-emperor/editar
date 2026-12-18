import { useEffect, useRef, useState } from 'react'
import { openDocument, closeDocument, renderPage, type PageSize } from '../../lib/pdfEngine'
import { loadPageTextLayer, clearTextLayerCache } from '../../lib/textLayer'
import { useLeaveGuard } from '../../lib/useLeaveGuard'
import { DesignerCredit } from '../common/DesignerCredit'
import { ThemeToggleButton } from '../common/ThemeToggleButton'
import styles from './ComparePage.module.css'

interface PdfSide {
  name: string
  bytes: Uint8Array
  docId: string
  pageCount: number
  pageSizes: PageSize[]
}

interface TextDiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

function buildLineDiff(aLines: string[], bLines: string[]): TextDiffLine[] {
  const bSet = new Set(bLines)
  const aSet = new Set(aLines)
  const out: TextDiffLine[] = []
  const maxLen = Math.max(aLines.length, bLines.length)
  for (let i = 0; i < maxLen; i++) {
    const a = aLines[i]
    const b = bLines[i]
    if (a === b && a !== undefined) {
      out.push({ kind: 'same', text: a })
    } else {
      if (a !== undefined && !bSet.has(a)) out.push({ kind: 'removed', text: a })
      if (b !== undefined && !aSet.has(b)) out.push({ kind: 'added', text: b })
      if (a !== undefined && bSet.has(a) && a !== b) out.push({ kind: 'same', text: a })
    }
  }
  return out
}

function groupIntoLines(items: { str: string; y: number }[]): string[] {
  const sorted = [...items].sort((a, b) => a.y - b.y)
  const rows: { y: number; parts: string[] }[] = []
  for (const it of sorted) {
    const s = it.str.trim()
    if (!s) continue
    const last = rows[rows.length - 1]
    if (last && Math.abs(last.y - it.y) <= 4) {
      last.parts.push(s)
    } else {
      rows.push({ y: it.y, parts: [s] })
    }
  }
  return rows.map(r => r.parts.join(' '))
}

/**
 * Isolated side-by-side Visual + Text PDF Compare tool.
 * Runs 100% locally via PDFium raster pixel diff and text-layer diffing.
 */
export function ComparePage({ onBack }: { onBack: () => void }) {
  const [leftPdf, setLeftPdf] = useState<PdfSide | null>(null)
  const [rightPdf, setRightPdf] = useState<PdfSide | null>(null)
  const [pageIdx, setPageIdx] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [diffPct, setDiffPct] = useState<number | null>(null)
  const [textDiff, setTextDiff] = useState<TextDiffLine[]>([])

  const leftCanvasRef = useRef<HTMLCanvasElement>(null)
  const rightCanvasRef = useRef<HTMLCanvasElement>(null)
  const diffCanvasRef = useRef<HTMLCanvasElement>(null)

  const leftRef = useRef(leftPdf)
  const rightRef = useRef(rightPdf)
  useEffect(() => {
    leftRef.current = leftPdf
    rightRef.current = rightPdf
  }, [leftPdf, rightPdf])

  useEffect(() => {
    return () => {
      if (leftRef.current) { closeDocument(leftRef.current.docId); clearTextLayerCache(leftRef.current.docId) }
      if (rightRef.current) { closeDocument(rightRef.current.docId); clearTextLayerCache(rightRef.current.docId) }
    }
  }, [])

  const loadSide = async (file: File, side: 'left' | 'right') => {
    setError(null)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const { docId, pageCount, pageSizes } = await openDocument(bytes)
      const entry: PdfSide = { name: file.name, bytes, docId, pageCount, pageSizes }
      if (side === 'left') {
        if (leftRef.current) { closeDocument(leftRef.current.docId); clearTextLayerCache(leftRef.current.docId) }
        setLeftPdf(entry)
      } else {
        if (rightRef.current) { closeDocument(rightRef.current.docId); clearTextLayerCache(rightRef.current.docId) }
        setRightPdf(entry)
      }
      setPageIdx(0)
    } catch {
      setError('Could not open one of the PDFs. Remove password protection first if encrypted.')
    }
  }

  const maxPages = Math.max(leftPdf?.pageCount ?? 0, rightPdf?.pageCount ?? 0)
  const { requestLeave, leaveModal } = useLeaveGuard(Boolean(leftPdf || rightPdf), onBack)

  useEffect(() => {
    if (!leftPdf || !rightPdf) return
    let cancelled = false

    const runCompare = async () => {
      const scale = 1.35
      const [lBmp, rBmp, lText, rText] = await Promise.all([
        pageIdx < leftPdf.pageCount ? renderPage(leftPdf.docId, pageIdx, scale).promise : Promise.resolve(null),
        pageIdx < rightPdf.pageCount ? renderPage(rightPdf.docId, pageIdx, scale).promise : Promise.resolve(null),
        pageIdx < leftPdf.pageCount ? loadPageTextLayer(leftPdf.docId, leftPdf.bytes, pageIdx) : Promise.resolve(null),
        pageIdx < rightPdf.pageCount ? loadPageTextLayer(rightPdf.docId, rightPdf.bytes, pageIdx) : Promise.resolve(null),
      ])

      if (cancelled) { lBmp?.close(); rBmp?.close(); return }

      const drawToCanvas = (canvas: HTMLCanvasElement | null, bmp: ImageBitmap | null) => {
        if (!canvas) return null
        if (!bmp) { canvas.width = 400; canvas.height = 520; return null }
        canvas.width = bmp.width
        canvas.height = bmp.height
        const ctx = canvas.getContext('2d')
        ctx?.drawImage(bmp, 0, 0)
        return ctx?.getImageData(0, 0, bmp.width, bmp.height) ?? null
      }

      const lData = drawToCanvas(leftCanvasRef.current, lBmp)
      const rData = drawToCanvas(rightCanvasRef.current, rBmp)
      lBmp?.close()
      rBmp?.close()

      // Pixel diff canvas
      const dCanvas = diffCanvasRef.current
      if (dCanvas && lData && rData) {
        const w = Math.max(lData.width, rData.width)
        const h = Math.max(lData.height, rData.height)
        dCanvas.width = w
        dCanvas.height = h
        const dCtx = dCanvas.getContext('2d')
        if (dCtx) {
          const out = dCtx.createImageData(w, h)
          let changed = 0
          const total = w * h
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const oi = (y * w + x) * 4
              const li = y < lData.height && x < lData.width ? (y * lData.width + x) * 4 : -1
              const ri = y < rData.height && x < rData.width ? (y * rData.width + x) * 4 : -1
              const lr = li >= 0 ? lData.data[li] : 255
              const lg = li >= 0 ? lData.data[li + 1] : 255
              const lb = li >= 0 ? lData.data[li + 2] : 255
              const rr = ri >= 0 ? rData.data[ri] : 255
              const rg = ri >= 0 ? rData.data[ri + 1] : 255
              const rb = ri >= 0 ? rData.data[ri + 2] : 255
              const diff = Math.abs(lr - rr) + Math.abs(lg - rg) + Math.abs(lb - rb)
              if (diff > 40) {
                changed++
                out.data[oi] = 220
                out.data[oi + 1] = 38
                out.data[oi + 2] = 38
                out.data[oi + 3] = 230
              } else {
                const gray = Math.round((rr + rg + rb) / 3)
                out.data[oi] = gray
                out.data[oi + 1] = gray
                out.data[oi + 2] = gray
                out.data[oi + 3] = 110
              }
            }
          }
          dCtx.putImageData(out, 0, 0)
          setDiffPct(Number(((changed / Math.max(1, total)) * 100).toFixed(2)))
        }
      }

      const aLines = lText ? groupIntoLines(lText.items) : []
      const bLines = rText ? groupIntoLines(rText.items) : []
      setTextDiff(buildLineDiff(aLines, bLines))
    }

    runCompare().catch(() => {})
    return () => { cancelled = true }
  }, [leftPdf, rightPdf, pageIdx])

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <button className={styles.backBtn} onClick={requestLeave} type="button">← Back</button>
          <span className={styles.title}>Compare PDFs</span>
          <span className={styles.badge}>LOCAL</span>
        </div>
        <DesignerCredit />
        <ThemeToggleButton compact />
      </header>

      <div className={styles.controls}>
        <label className={styles.uploadBtn}>
          <input type="file" accept=".pdf,application/pdf" hidden onChange={e => e.target.files?.[0] && loadSide(e.target.files[0], 'left')} />
          {leftPdf ? `Original: ${leftPdf.name} (${leftPdf.pageCount}p)` : 'Choose Original PDF'}
        </label>
        <label className={styles.uploadBtn}>
          <input type="file" accept=".pdf,application/pdf" hidden onChange={e => e.target.files?.[0] && loadSide(e.target.files[0], 'right')} />
          {rightPdf ? `Revised: ${rightPdf.name} (${rightPdf.pageCount}p)` : 'Choose Revised PDF'}
        </label>

        {maxPages > 0 && (
          <div className={styles.pager}>
            <button type="button" disabled={pageIdx <= 0} onClick={() => setPageIdx(p => p - 1)}>Prev</button>
            <span>Page {pageIdx + 1} / {maxPages}</span>
            <button type="button" disabled={pageIdx >= maxPages - 1} onClick={() => setPageIdx(p => p + 1)}>Next</button>
            {leftPdf && rightPdf && diffPct !== null && (
              <span className={diffPct > 0 ? styles.diffAlert : styles.diffMatch}>
                {diffPct > 0 ? `${diffPct}% pixels changed` : 'Identical pixels'}
              </span>
            )}
          </div>
        )}
      </div>

      {error && <div className={styles.err}>{error}</div>}

      {leftPdf && rightPdf ? (
        <div className={styles.workspace}>
          <div className={styles.canvasGrid}>
            <div className={styles.panel}>
              <div className={styles.panelHead}>Original</div>
              <canvas ref={leftCanvasRef} className={styles.canvas} />
            </div>
            <div className={styles.panel}>
              <div className={styles.panelHead}>Revised</div>
              <canvas ref={rightCanvasRef} className={styles.canvas} />
            </div>
            <div className={styles.panel}>
              <div className={styles.panelHead}>Visual Difference (Red = changed)</div>
              <canvas ref={diffCanvasRef} className={styles.canvas} />
            </div>
          </div>

          <div className={styles.textSection}>
            <div className={styles.panelHead}>Text & Number Changes (Page {pageIdx + 1})</div>
            <div className={styles.diffList}>
              {textDiff.length === 0 && <div className={styles.diffSame}>No text differences detected on this page.</div>}
              {textDiff.map((line, i) => (
                <div
                  key={i}
                  className={
                    line.kind === 'added'
                      ? styles.diffAdd
                      : line.kind === 'removed'
                        ? styles.diffRem
                        : styles.diffSame
                  }
                >
                  <span className={styles.diffPrefix}>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}</span>
                  <span>{line.text}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className={styles.empty}>
          Upload two PDF versions above to compare visual layout and extracted numbers/text locally.
        </div>
      )}
      {leaveModal}
    </div>
  )
}
