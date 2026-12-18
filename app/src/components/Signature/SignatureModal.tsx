import { useEffect, useRef, useState } from 'react'
import { useOverlayStore } from '../../lib/overlayStore'
import styles from './SignatureModal.module.css'

interface Props {
  onClose: () => void
}

type Tab = 'draw' | 'type' | 'upload'

const INK_COLORS = [
  { label: 'Black', value: '#111111' },
  { label: 'Navy', value: '#1e3a8a' },
  { label: 'Royal Blue', value: '#2563eb' },
  { label: 'Crimson', value: '#991b1b' },
]

const SIGNATURE_FONTS = [
  { label: 'Elegant Script', css: '"Brush Script MT", "Segoe Script", cursive', style: 'italic' },
  { label: 'Classic Cursive', css: '"Segoe Script", "Apple Chancery", cursive', style: 'normal' },
  { label: 'Executive Serif', css: 'Georgia, "Times New Roman", serif', style: 'italic' },
  { label: 'Handwritten', css: '"Lucida Handwriting", "Comic Sans MS", cursive', style: 'normal' },
]

function trimCanvasToPng(canvas: HTMLCanvasElement): { dataUrl: string; aspect: number } | null {
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const { width, height } = canvas
  const img = ctx.getImageData(0, 0, width, height)
  const data = img.data

  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 6) {
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
    }
  }

  if (maxX < minX || maxY < minY) return null

  const pad = 12
  const sx = Math.max(0, minX - pad)
  const sy = Math.max(0, minY - pad)
  const sw = Math.min(width - sx, maxX - minX + 1 + pad * 2)
  const sh = Math.min(height - sy, maxY - minY + 1 + pad * 2)

  const out = document.createElement('canvas')
  out.width = sw
  out.height = sh
  const outCtx = out.getContext('2d')
  if (!outCtx) return null
  outCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
  return { dataUrl: out.toDataURL('image/png'), aspect: sw / Math.max(1, sh) }
}

/**
 * Self-contained Draw / Type / Upload Signature & Stamp dialog.
 * Places signatures cleanly through OverlayStore without touching text-editing internals.
 */
export function SignatureModal({ onClose }: Props) {
  const { savedSignatures, saveSignature, deleteSavedSignature, setPendingPlacement } = useOverlayStore()
  const [tab, setTab] = useState<Tab>('draw')
  const [color, setColor] = useState('#111111')
  const [strokeWidth, setStrokeWidth] = useState(3)
  const [hasInk, setHasInk] = useState(false)

  const [typedText, setTypedText] = useState('')
  const [fontIdx, setFontIdx] = useState(0)

  const [uploadDataUrl, setUploadDataUrl] = useState<string | null>(null)
  const [uploadAspect, setUploadAspect] = useState(2.5)
  const [knockoutWhite, setKnockoutWhite] = useState(true)
  const [saveForReuse, setSaveForReuse] = useState(true)

  const padRef = useRef<HTMLCanvasElement>(null)
  const drawingRef = useRef(false)
  const lastPtRef = useRef<{ x: number; y: number } | null>(null)
  const rawUploadRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const clearPad = () => {
    const c = padRef.current
    if (!c) return
    const ctx = c.getContext('2d')
    ctx?.clearRect(0, 0, c.width, c.height)
    setHasInk(false)
  }

  const getPadPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = padRef.current!
    const r = c.getBoundingClientRect()
    return {
      x: ((e.clientX - r.left) / r.width) * c.width,
      y: ((e.clientY - r.top) / r.height) * c.height,
    }
  }

  const onPadDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    drawingRef.current = true
    lastPtRef.current = getPadPoint(e)
  }

  const onPadMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPtRef.current) return
    const c = padRef.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    const pt = getPadPoint(e)
    ctx.strokeStyle = color
    ctx.lineWidth = strokeWidth * 2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y)
    ctx.lineTo(pt.x, pt.y)
    ctx.stroke()
    lastPtRef.current = pt
    if (!hasInk) setHasInk(true)
  }

  const onPadUp = () => {
    drawingRef.current = false
    lastPtRef.current = null
  }

  const processUploadedImage = (img: HTMLImageElement, stripWhite: boolean) => {
    const maxDim = 900
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, 0, 0, w, h)
    if (stripWhite) {
      const id = ctx.getImageData(0, 0, w, h)
      const d = id.data
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 225 && d[i + 1] > 225 && d[i + 2] > 225) {
          d[i + 3] = 0
        }
      }
      ctx.putImageData(id, 0, 0)
    }
    const trimmed = trimCanvasToPng(c)
    if (trimmed) {
      setUploadDataUrl(trimmed.dataUrl)
      setUploadAspect(trimmed.aspect)
    } else {
      setUploadDataUrl(c.toDataURL('image/png'))
      setUploadAspect(w / Math.max(1, h))
    }
  }

  useEffect(() => {
    if (rawUploadRef.current) {
      processUploadedImage(rawUploadRef.current, knockoutWhite)
    }
  }, [knockoutWhite])

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        rawUploadRef.current = img
        processUploadedImage(img, knockoutWhite)
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(f)
    e.target.value = ''
  }

  const renderTypedPng = (): { dataUrl: string; aspect: number } | null => {
    const text = typedText.trim()
    if (!text) return null
    const c = document.createElement('canvas')
    c.width = 960
    c.height = 240
    const ctx = c.getContext('2d')
    if (!ctx) return null
    const f = SIGNATURE_FONTS[fontIdx]
    ctx.fillStyle = color
    ctx.font = `${f.style} 96px ${f.css}`
    ctx.textBaseline = 'middle'
    ctx.fillText(text, 32, 120)
    return trimCanvasToPng(c)
  }

  const placeSignature = (dataUrl: string, aspect: number, label: string, shouldSave: boolean) => {
    if (shouldSave) saveSignature(dataUrl, label)
    setPendingPlacement({
      kind: 'signature',
      dataUrl,
      mime: 'image/png',
      aspect,
      defaultWidthPt: Math.min(180, Math.max(110, aspect * 44)),
    })
    onClose()
  }

  const handleConfirm = () => {
    if (tab === 'draw') {
      if (!padRef.current) return
      const res = trimCanvasToPng(padRef.current)
      if (!res) return
      placeSignature(res.dataUrl, res.aspect, 'Drawn signature', saveForReuse)
    } else if (tab === 'type') {
      const res = renderTypedPng()
      if (!res) return
      placeSignature(res.dataUrl, res.aspect, typedText.trim(), saveForReuse)
    } else if (tab === 'upload' && uploadDataUrl) {
      placeSignature(uploadDataUrl, uploadAspect, 'Uploaded signature', saveForReuse)
    }
  }

  const canConfirm =
    (tab === 'draw' && hasInk) ||
    (tab === 'type' && typedText.trim().length > 0) ||
    (tab === 'upload' && Boolean(uploadDataUrl))

  return (
    <div className={styles.backdrop} onMouseDown={onClose} role="dialog" aria-modal="true" aria-label="Add signature or stamp">
      <div className={styles.modal} onMouseDown={e => e.stopPropagation()}>
        <div className={styles.header}>
          <div>
            <h2 className={styles.title}>Sign Document</h2>
            <p className={styles.sub}>Draw, type, or upload your signature — saved locally in your browser.</p>
          </div>
          <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className={styles.tabs}>
          {(['draw', 'type', 'upload'] as const).map(t => (
            <button
              key={t}
              type="button"
              className={`${styles.tab} ${tab === t ? styles.tabActive : ''}`}
              onClick={() => setTab(t)}
            >
              {t === 'draw' ? 'Draw' : t === 'type' ? 'Type' : 'Upload'}
            </button>
          ))}
        </div>

        <div className={styles.body}>
          {(tab === 'draw' || tab === 'type') && (
            <div className={styles.controlsRow}>
              <div className={styles.colorGroup}>
                <span>Ink:</span>
                {INK_COLORS.map(c => (
                  <button
                    key={c.value}
                    type="button"
                    className={`${styles.swatch} ${color === c.value ? styles.swatchActive : ''}`}
                    style={{ background: c.value }}
                    onClick={() => setColor(c.value)}
                    title={c.label}
                  />
                ))}
              </div>
              {tab === 'draw' && (
                <div className={styles.strokeGroup}>
                  <span>Pen:</span>
                  {[2, 3, 5].map(w => (
                    <button
                      key={w}
                      type="button"
                      className={`${styles.miniBtn} ${strokeWidth === w ? styles.miniBtnActive : ''}`}
                      onClick={() => setStrokeWidth(w)}
                    >
                      {w === 2 ? 'Fine' : w === 3 ? 'Med' : 'Bold'}
                    </button>
                  ))}
                  <button type="button" className={styles.clearBtn} onClick={clearPad}>Clear</button>
                </div>
              )}
            </div>
          )}

          {tab === 'draw' && (
            <div className={styles.padWrap}>
              <canvas
                ref={padRef}
                width={960}
                height={320}
                className={styles.pad}
                onPointerDown={onPadDown}
                onPointerMove={onPadMove}
                onPointerUp={onPadUp}
                onPointerCancel={onPadUp}
              />
              {!hasInk && <span className={styles.padHint}>Sign here using mouse or touch</span>}
            </div>
          )}

          {tab === 'type' && (
            <div className={styles.typeWrap}>
              <input
                type="text"
                className={styles.typeInput}
                value={typedText}
                onChange={e => setTypedText(e.target.value)}
                placeholder="Type your full name or initials…"
                autoFocus
              />
              <div className={styles.fontGrid}>
                {SIGNATURE_FONTS.map((f, i) => (
                  <button
                    key={f.label}
                    type="button"
                    className={`${styles.fontCard} ${fontIdx === i ? styles.fontCardActive : ''}`}
                    onClick={() => setFontIdx(i)}
                  >
                    <span style={{ fontFamily: f.css, fontStyle: f.style, color, fontSize: 24 }}>
                      {typedText.trim() || 'Faizan Khan'}
                    </span>
                    <small>{f.label}</small>
                  </button>
                ))}
              </div>
            </div>
          )}

          {tab === 'upload' && (
            <div className={styles.uploadWrap}>
              <label className={styles.uploadBox}>
                <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={handleUploadFile} />
                {uploadDataUrl ? (
                  <img src={uploadDataUrl} alt="Uploaded signature" className={styles.uploadPreview} />
                ) : (
                  <span>Click to upload PNG / JPG / WebP signature or stamp</span>
                )}
              </label>
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={knockoutWhite}
                  onChange={e => setKnockoutWhite(e.target.checked)}
                />
                <span>Make white paper background transparent</span>
              </label>
            </div>
          )}

          {savedSignatures.length > 0 && (
            <div className={styles.savedSection}>
              <div className={styles.savedLabel}>Saved signatures (click to place)</div>
              <div className={styles.savedGrid}>
                {savedSignatures.map(sig => (
                  <div key={sig.id} className={styles.savedCard}>
                    <button
                      type="button"
                      className={styles.savedPickBtn}
                      onClick={() => {
                        const img = new Image()
                        img.onload = () => {
                          placeSignature(sig.dataUrl, img.naturalWidth / Math.max(1, img.naturalHeight), sig.label, false)
                        }
                        img.src = sig.dataUrl
                      }}
                      title={`Place ${sig.label}`}
                    >
                      <img src={sig.dataUrl} alt={sig.label} />
                    </button>
                    <button
                      type="button"
                      className={styles.savedDelBtn}
                      onClick={() => deleteSavedSignature(sig.id)}
                      title="Remove saved signature"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className={styles.footer}>
          <label className={styles.checkboxRow}>
            <input type="checkbox" checked={saveForReuse} onChange={e => setSaveForReuse(e.target.checked)} />
            <span>Save for reuse</span>
          </label>
          <div className={styles.footerBtns}>
            <button type="button" className={styles.cancelBtn} onClick={onClose}>Cancel</button>
            <button type="button" className={styles.placeBtn} disabled={!canConfirm} onClick={handleConfirm}>
              Place on PDF
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
