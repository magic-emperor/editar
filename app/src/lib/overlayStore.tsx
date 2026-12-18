import { createContext, useContext, useState, useCallback, type ReactNode } from 'react'

export interface OverlayImageItem {
  id: string
  kind: 'signature' | 'image'
  pageIndex: number
  x: number
  y: number
  w: number
  h: number
  dataUrl: string
  mime: 'image/png' | 'image/jpeg'
  opacity: number
  maskBg?: boolean
}

export interface OverlayShapeItem {
  id: string
  kind: 'shape'
  shapeType: 'rect' | 'circle' | 'line' | 'arrow'
  pageIndex: number
  x: number
  y: number
  w: number
  h: number
  strokeColor: string
  fillColor?: string
  strokeWidth: number
  opacity: number
}

export type OverlayItem = OverlayImageItem | OverlayShapeItem

export interface PendingPlacement {
  kind: 'signature' | 'image'
  dataUrl: string
  mime: 'image/png' | 'image/jpeg'
  aspect: number
  defaultWidthPt: number
  maskBg?: boolean
}

export interface SavedSignature {
  id: string
  dataUrl: string
  label: string
  createdAt: number
}

const SAVED_SIGS_KEY = 'editar_saved_signatures_v1'
const MAX_SAVED_SIGS = 6

function loadSavedSignatures(): SavedSignature[] {
  try {
    const raw = localStorage.getItem(SAVED_SIGS_KEY)
    return raw ? (JSON.parse(raw) as SavedSignature[]) : []
  } catch {
    return []
  }
}

function persistSavedSignatures(list: SavedSignature[]): void {
  try {
    localStorage.setItem(SAVED_SIGS_KEY, JSON.stringify(list))
  } catch {
    // Ignore localStorage quota/private mode failures
  }
}

interface OverlayStoreCtx {
  overlays: OverlayItem[]
  selectedId: string | null
  pendingPlacement: PendingPlacement | null
  pendingShape: OverlayShapeItem['shapeType'] | null
  savedSignatures: SavedSignature[]
  setSelectedId: (id: string | null) => void
  setPendingPlacement: (p: PendingPlacement | null) => void
  setPendingShape: (s: OverlayShapeItem['shapeType'] | null) => void
  addOverlay: (item: Omit<OverlayImageItem, 'id'> | Omit<OverlayShapeItem, 'id'>) => string
  updateOverlay: (id: string, patch: Partial<OverlayItem>) => void
  removeOverlay: (id: string) => void
  clearDocOverlays: () => void
  saveSignature: (dataUrl: string, label?: string) => void
  deleteSavedSignature: (id: string) => void
}

const Ctx = createContext<OverlayStoreCtx | null>(null)

export function OverlayStoreProvider({ children }: { children: ReactNode }) {
  const [overlays, setOverlays] = useState<OverlayItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pendingPlacement, setPendingPlacement] = useState<PendingPlacement | null>(null)
  const [pendingShape, setPendingShape] = useState<OverlayShapeItem['shapeType'] | null>(null)
  const [savedSignatures, setSavedSignatures] = useState<SavedSignature[]>(loadSavedSignatures)

  const addOverlay = useCallback(
    (item: Omit<OverlayImageItem, 'id'> | Omit<OverlayShapeItem, 'id'>): string => {
      const id = crypto.randomUUID()
      const created = { ...item, id } as OverlayItem
      setOverlays(prev => [...prev, created])
      setSelectedId(id)
      return id
    },
    [],
  )

  const updateOverlay = useCallback((id: string, patch: Partial<OverlayItem>) => {
    setOverlays(prev => prev.map(item => (item.id === id ? ({ ...item, ...patch } as OverlayItem) : item)))
  }, [])

  const removeOverlay = useCallback((id: string) => {
    setOverlays(prev => prev.filter(item => item.id !== id))
    setSelectedId(prev => (prev === id ? null : prev))
  }, [])

  const clearDocOverlays = useCallback(() => {
    setOverlays([])
    setSelectedId(null)
    setPendingPlacement(null)
    setPendingShape(null)
  }, [])

  const saveSignature = useCallback((dataUrl: string, label = 'Signature') => {
    setSavedSignatures(prev => {
      const filtered = prev.filter(s => s.dataUrl !== dataUrl)
      const next: SavedSignature[] = [
        { id: crypto.randomUUID(), dataUrl, label, createdAt: Date.now() },
        ...filtered,
      ].slice(0, MAX_SAVED_SIGS)
      persistSavedSignatures(next)
      return next
    })
  }, [])

  const deleteSavedSignature = useCallback((id: string) => {
    setSavedSignatures(prev => {
      const next = prev.filter(s => s.id !== id)
      persistSavedSignatures(next)
      return next
    })
  }, [])

  return (
    <Ctx.Provider
      value={{
        overlays,
        selectedId,
        pendingPlacement,
        pendingShape,
        savedSignatures,
        setSelectedId,
        setPendingPlacement,
        setPendingShape,
        addOverlay,
        updateOverlay,
        removeOverlay,
        clearDocOverlays,
        saveSignature,
        deleteSavedSignature,
      }}
    >
      {children}
    </Ctx.Provider>
  )
}

export function useOverlayStore(): OverlayStoreCtx {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useOverlayStore must be inside OverlayStoreProvider')
  return ctx
}
