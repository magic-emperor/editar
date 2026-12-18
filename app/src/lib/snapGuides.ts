export interface SnapRect {
  x: number
  y: number
  w: number
  h: number
}

export interface SnapResult {
  x: number
  y: number
  vGuide?: number
  hGuide?: number
}

/**
 * Computes magnetic alignment snapping for a dragged field against nearby
 * page elements and the page's horizontal center axis.
 */
export function computeSnapPosition(
  rect: SnapRect,
  anchors: SnapRect[],
  pageWidth: number,
  threshold = 4,
): SnapResult {
  let bestDx = threshold + 1
  let snappedX = rect.x
  let vGuide: number | undefined

  let bestDy = threshold + 1
  let snappedY = rect.y
  let hGuide: number | undefined

  const rLeft = rect.x
  const rRight = rect.x + rect.w
  const rMidX = rect.x + rect.w / 2
  const rTop = rect.y
  const rBottom = rect.y + rect.h

  // Check page center line
  if (pageWidth > 0) {
    const pageMid = pageWidth / 2
    const d = pageMid - rMidX
    if (Math.abs(d) < bestDx) {
      bestDx = Math.abs(d)
      snappedX = rect.x + d
      vGuide = pageMid
    }
  }

  for (const a of anchors) {
    // Skip effectively identical rect
    if (
      Math.abs(a.x - rect.x) < 1 &&
      Math.abs(a.y - rect.y) < 1 &&
      Math.abs(a.w - rect.w) < 1 &&
      Math.abs(a.h - rect.h) < 1
    ) {
      continue
    }

    const xPairs: [number, number][] = [
      [a.x, rLeft],
      [a.x + a.w, rRight],
      [a.x + a.w / 2, rMidX],
    ]
    for (const [targetX, edgeX] of xPairs) {
      const d = targetX - edgeX
      if (Math.abs(d) < bestDx) {
        bestDx = Math.abs(d)
        snappedX = rect.x + d
        vGuide = targetX
      }
    }

    const yPairs: [number, number][] = [
      [a.y, rTop],
      [a.y + a.h, rBottom],
    ]
    for (const [targetY, edgeY] of yPairs) {
      const d = targetY - edgeY
      if (Math.abs(d) < bestDy) {
        bestDy = Math.abs(d)
        snappedY = rect.y + d
        hGuide = targetY
      }
    }
  }

  return {
    x: snappedX,
    y: snappedY,
    vGuide: bestDx <= threshold ? vGuide : undefined,
    hGuide: bestDy <= threshold ? hGuide : undefined,
  }
}
