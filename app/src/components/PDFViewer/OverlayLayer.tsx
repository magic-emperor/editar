import { useEffect, useRef, useState } from 'react'
import { useOverlayStore, type OverlayImageItem, type OverlayItem, type OverlayShapeItem } from '../../lib/overlayStore'
import styles from './OverlayLayer.module.css'

interface Props {
  pageIndex: number
  pageWidth: number
  pageHeight: number
  scale: number
}

interface DragState {
  id: string
  mode: 'move' | 'resize'
  sx: number
  sy: number
  ox: number
  oy: number
  ow: number
  oh: number
  aspect: number
}

interface ShapeDrawState {
  shapeType: OverlayShapeItem['shapeType']
  sx: number
  sy: number
  cx: number
  cy: number
}

/**
 * Renders placed signatures, uploaded images/logos, and vector shapes in isolation
 * from EditLayer / AnnotationLayer. When idle, empty background passes clicks straight through.
 */
export function OverlayLayer({ pageIndex, pageWidth, pageHeight, scale }: Props) {
  const {
    overlays,
    selectedId,
    pendingPlacement,
    pendingShape,
    setSelectedId,
    setPendingPlacement,
    setPendingShape,
    addOverlay,
    updateOverlay,
    removeOverlay,
  } = useOverlayStore()

  const layerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [shapeDraw, setShapeDraw] = useState<ShapeDrawState | null>(null)
  const shapeDrawRef = useRef<ShapeDrawState | null>(null)

  const pageItems = overlays.filter(item => item.pageIndex === pageIndex)

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (shapeDrawRef.current && layerRef.current) {
        const rect = layerRef.current.getBoundingClientRect()
        const cx = Math.max(0, Math.min(pageWidth, (e.clientX - rect.left) / scale))
        const cy = Math.max(0, Math.min(pageHeight, (e.clientY - rect.top) / scale))
        const next = { ...shapeDrawRef.current, cx, cy }
        shapeDrawRef.current = next
        setShapeDraw(next)
        return
      }
      const d = dragRef.current
      if (!d) return
      const dx = (e.clientX - d.sx) / scale
      const dy = (e.clientY - d.sy) / scale
      if (d.mode === 'move') {
        const nextX = Math.max(0, Math.min(pageWidth - Math.abs(d.ow), d.ox + dx))
        const nextY = Math.max(0, Math.min(pageHeight - Math.abs(d.oh), d.oy + dy))
        updateOverlay(d.id, { x: nextX, y: nextY })
      } else {
        const rawW = d.ow + dx
        const rawH = d.oh + dy
        if (d.aspect > 0 && !e.shiftKey) {
          const nextW = Math.max(24, rawW)
          const nextH = Math.max(14, nextW / d.aspect)
          updateOverlay(d.id, { w: nextW, h: nextH })
        } else {
          updateOverlay(d.id, {
            w: Math.max(16, rawW),
            h: Math.max(12, rawH),
          })
        }
      }
    }
    const onUp = () => {
      if (shapeDrawRef.current) {
        const s = shapeDrawRef.current
        shapeDrawRef.current = null
        setShapeDraw(null)
        const isLinear = s.shapeType === 'line' || s.shapeType === 'arrow'
        const x = isLinear ? s.sx : Math.min(s.sx, s.cx)
        const y = isLinear ? s.sy : Math.min(s.sy, s.cy)
        const w = isLinear ? s.cx - s.sx : Math.abs(s.cx - s.sx)
        const h = isLinear ? s.cy - s.sy : Math.abs(s.cy - s.sy)
        if (Math.hypot(w, h) > 6) {
          addOverlay({
            kind: 'shape',
            shapeType: s.shapeType,
            pageIndex,
            x,
            y,
            w: isLinear ? w : Math.max(12, w),
            h: isLinear ? h : Math.max(12, h),
            strokeColor: '#b5452d',
            strokeWidth: 2,
            opacity: 1,
          })
          setPendingShape(null)
        }
        return
      }
      if (dragRef.current) {
        dragRef.current = null
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [scale, pageWidth, pageHeight, pageIndex, addOverlay, updateOverlay, setPendingShape])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingPlacement) setPendingPlacement(null)
        if (pendingShape) setPendingShape(null)
        setSelectedId(null)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        const active = document.activeElement
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
        if (pageItems.some(i => i.id === selectedId)) {
          e.preventDefault()
          removeOverlay(selectedId)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pendingPlacement, pendingShape, selectedId, pageItems, setPendingPlacement, setPendingShape, setSelectedId, removeOverlay])

  useEffect(() => {
    if (!selectedId) return
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-overlayui]')) return
      setSelectedId(null)
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [selectedId, setSelectedId])

  const handleLayerMouseDown = (e: React.MouseEvent) => {
    if (pendingShape && layerRef.current) {
      e.stopPropagation()
      e.preventDefault()
      const rect = layerRef.current.getBoundingClientRect()
      const sx = Math.max(0, Math.min(pageWidth, (e.clientX - rect.left) / scale))
      const sy = Math.max(0, Math.min(pageHeight, (e.clientY - rect.top) / scale))
      const init: ShapeDrawState = { shapeType: pendingShape, sx, sy, cx: sx, cy: sy }
      shapeDrawRef.current = init
      setShapeDraw(init)
    }
  }

  const handleLayerClick = (e: React.MouseEvent) => {
    if (!pendingPlacement || !layerRef.current) return
    e.stopPropagation()
    const rect = layerRef.current.getBoundingClientRect()
    const ptX = (e.clientX - rect.left) / scale
    const ptY = (e.clientY - rect.top) / scale
    const w = Math.min(pendingPlacement.defaultWidthPt, pageWidth * 0.8)
    const h = Math.max(16, w / Math.max(0.1, pendingPlacement.aspect))
    const x = Math.max(0, Math.min(pageWidth - w, ptX - w / 2))
    const y = Math.max(0, Math.min(pageHeight - h, ptY - h / 2))

    addOverlay({
      kind: pendingPlacement.kind,
      pageIndex,
      x,
      y,
      w,
      h,
      dataUrl: pendingPlacement.dataUrl,
      mime: pendingPlacement.mime,
      opacity: 1,
      maskBg: pendingPlacement.maskBg,
    })
    setPendingPlacement(null)
  }

  const startDrag = (e: React.MouseEvent, item: OverlayItem, mode: 'move' | 'resize') => {
    e.stopPropagation()
    e.preventDefault()
    setSelectedId(item.id)
    dragRef.current = {
      id: item.id,
      mode,
      sx: e.clientX,
      sy: e.clientY,
      ox: item.x,
      oy: item.y,
      ow: item.w,
      oh: item.h,
      aspect: item.kind === 'shape' ? 0 : item.w / Math.max(1, item.h),
    }
  }

  const isPlacing = Boolean(pendingPlacement || pendingShape)

  return (
    <div
      ref={layerRef}
      className={`${styles.layer} ${isPlacing ? styles.placing : ''}`}
      onMouseDown={handleLayerMouseDown}
      onClick={handleLayerClick}
    >
      {shapeDraw && (
        <svg className={styles.shapeSvg} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
          {shapeDraw.shapeType === 'rect' && (
            <rect
              x={Math.min(shapeDraw.sx, shapeDraw.cx)}
              y={Math.min(shapeDraw.sy, shapeDraw.cy)}
              width={Math.abs(shapeDraw.cx - shapeDraw.sx)}
              height={Math.abs(shapeDraw.cy - shapeDraw.sy)}
              fill="none"
              stroke="#b5452d"
              strokeWidth={2}
            />
          )}
          {shapeDraw.shapeType === 'circle' && (
            <ellipse
              cx={(shapeDraw.sx + shapeDraw.cx) / 2}
              cy={(shapeDraw.sy + shapeDraw.cy) / 2}
              rx={Math.abs(shapeDraw.cx - shapeDraw.sx) / 2}
              ry={Math.abs(shapeDraw.cy - shapeDraw.sy) / 2}
              fill="none"
              stroke="#b5452d"
              strokeWidth={2}
            />
          )}
          {(shapeDraw.shapeType === 'line' || shapeDraw.shapeType === 'arrow') && (
            <line
              x1={shapeDraw.sx}
              y1={shapeDraw.sy}
              x2={shapeDraw.cx}
              y2={shapeDraw.cy}
              stroke="#b5452d"
              strokeWidth={2}
            />
          )}
        </svg>
      )}

      {pageItems.map(item => {
        const isSelected = selectedId === item.id

        if (item.kind === 'shape') {
          const isLinear = item.shapeType === 'line' || item.shapeType === 'arrow'
          const boxLeft = isLinear ? Math.min(item.x, item.x + item.w) : item.x
          const boxTop = isLinear ? Math.min(item.y, item.y + item.h) : item.y
          const boxW = Math.max(12, Math.abs(item.w))
          const boxH = Math.max(12, Math.abs(item.h))

          return (
            <div
              key={item.id}
              data-overlayui
              className={`${styles.itemBox} ${isSelected ? styles.itemBoxSelected : ''}`}
              style={{
                left: boxLeft * scale,
                top: boxTop * scale,
                width: boxW * scale,
                height: boxH * scale,
                opacity: item.opacity,
              }}
              onMouseDown={e => startDrag(e, item, 'move')}
              onClick={e => { e.stopPropagation(); setSelectedId(item.id) }}
            >
              <svg width="100%" height="100%" viewBox={`0 0 ${boxW} ${boxH}`} style={{ overflow: 'visible', display: 'block' }}>
                {item.shapeType === 'rect' && (
                  <rect
                    x={0}
                    y={0}
                    width={boxW}
                    height={boxH}
                    fill={item.fillColor && item.fillColor !== 'transparent' ? item.fillColor : 'none'}
                    fillOpacity={item.fillColor && item.fillColor !== 'transparent' ? 0.25 : 0}
                    stroke={item.strokeColor}
                    strokeWidth={item.strokeWidth}
                  />
                )}
                {item.shapeType === 'circle' && (
                  <ellipse
                    cx={boxW / 2}
                    cy={boxH / 2}
                    rx={boxW / 2}
                    ry={boxH / 2}
                    fill={item.fillColor && item.fillColor !== 'transparent' ? item.fillColor : 'none'}
                    fillOpacity={item.fillColor && item.fillColor !== 'transparent' ? 0.25 : 0}
                    stroke={item.strokeColor}
                    strokeWidth={item.strokeWidth}
                  />
                )}
                {isLinear && (
                  <>
                    <line
                      x1={item.x - boxLeft}
                      y1={item.y - boxTop}
                      x2={item.x + item.w - boxLeft}
                      y2={item.y + item.h - boxTop}
                      stroke={item.strokeColor}
                      strokeWidth={item.strokeWidth}
                    />
                    {item.shapeType === 'arrow' && (() => {
                      const sx = item.x - boxLeft
                      const sy = item.y - boxTop
                      const ex = item.x + item.w - boxLeft
                      const ey = item.y + item.h - boxTop
                      const ang = Math.atan2(ey - sy, ex - sx)
                      const len = Math.max(8, item.strokeWidth * 4)
                      const p1x = ex - len * Math.cos(ang - Math.PI / 6)
                      const p1y = ey - len * Math.sin(ang - Math.PI / 6)
                      const p2x = ex - len * Math.cos(ang + Math.PI / 6)
                      const p2y = ey - len * Math.sin(ang + Math.PI / 6)
                      return (
                        <polyline
                          points={`${p1x},${p1y} ${ex},${ey} ${p2x},${p2y}`}
                          fill="none"
                          stroke={item.strokeColor}
                          strokeWidth={item.strokeWidth}
                        />
                      )
                    })()}
                  </>
                )}
              </svg>

              {isSelected && (
                <div className={styles.miniBar} data-overlayui onMouseDown={e => e.stopPropagation()}>
                  <input
                    type="color"
                    value={item.strokeColor}
                    onChange={e => updateOverlay(item.id, { strokeColor: e.target.value })}
                    title="Stroke color"
                    className={styles.miniColor}
                  />
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() => updateOverlay(item.id, { strokeWidth: item.strokeWidth >= 4 ? 1.5 : item.strokeWidth + 1 })}
                    title="Cycle stroke width"
                  >
                    {item.strokeWidth}px
                  </button>
                  <button
                    type="button"
                    className={styles.miniDelBtn}
                    onClick={() => removeOverlay(item.id)}
                    title="Delete shape"
                  >
                    🗑
                  </button>
                </div>
              )}
              {isSelected && !isLinear && (
                <div
                  className={styles.resizeHandle}
                  data-overlayui
                  onMouseDown={e => startDrag(e, item, 'resize')}
                  title="Drag to resize"
                />
              )}
            </div>
          )
        }

        const imgItem = item as OverlayImageItem
        return (
          <div
            key={imgItem.id}
            data-overlayui
            className={`${styles.itemBox} ${isSelected ? styles.itemBoxSelected : ''}`}
            style={{
              left: imgItem.x * scale,
              top: imgItem.y * scale,
              width: imgItem.w * scale,
              height: imgItem.h * scale,
              background: imgItem.maskBg ? '#ffffff' : 'transparent',
            }}
            onMouseDown={e => startDrag(e, imgItem, 'move')}
            onClick={e => { e.stopPropagation(); setSelectedId(imgItem.id) }}
          >
            <img
              src={imgItem.dataUrl}
              alt={imgItem.kind === 'signature' ? 'Signature' : 'Inserted image'}
              className={styles.img}
              style={{ opacity: imgItem.opacity }}
              draggable={false}
            />

            {isSelected && (
              <div className={styles.miniBar} data-overlayui onMouseDown={e => e.stopPropagation()}>
                {imgItem.kind === 'image' && (
                  <button
                    type="button"
                    className={`${styles.miniBtn} ${imgItem.maskBg ? styles.miniBtnActive : ''}`}
                    onClick={() => updateOverlay(imgItem.id, { maskBg: !imgItem.maskBg })}
                    title="Mask underlying content with white background (for replacing logos)"
                  >
                    Mask BG
                  </button>
                )}
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() => updateOverlay(imgItem.id, { opacity: imgItem.opacity > 0.7 ? 0.65 : imgItem.opacity > 0.4 ? 0.4 : 1 })}
                  title="Cycle opacity"
                >
                  {Math.round(imgItem.opacity * 100)}%
                </button>
                <button
                  type="button"
                  className={styles.miniDelBtn}
                  onClick={() => removeOverlay(imgItem.id)}
                  title="Delete"
                >
                  🗑
                </button>
              </div>
            )}

            {isSelected && (
              <div
                className={styles.resizeHandle}
                data-overlayui
                onMouseDown={e => startDrag(e, imgItem, 'resize')}
                title="Drag to resize (hold Shift for free aspect)"
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
