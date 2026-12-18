import { useState, useEffect, useCallback, useRef } from 'react'
import { useEditStore, type EditTool } from '../../lib/editStore'
import { useAnnotationStore } from '../../lib/annotationStore'
import { useOverlayStore } from '../../lib/overlayStore'
import { useFormStore } from '../../lib/formStore'
import { useFileStore } from '../../lib/fileStore'
import { runOp } from '../../lib/pdfEngine'
import { saveEngineDoc, closeEditSession, engineUndo, engineRedo } from '../../lib/editEngine/editEngine'
import { burnAnnotationsIntoPdf } from '../../lib/annotationExport'
import { burnOverlaysIntoPdf } from '../../lib/overlayExport'
import { applyAcroFormValues } from '../../lib/formFields'
import { saveDraft, clearDraft } from '../../lib/draftStore'
import { TopToolbar } from './TopToolbar'
import { BottomEditBar } from './BottomEditBar'
import { LeaveConfirmModal } from './LeaveConfirmModal'
import { SaveAsModal } from '../common/SaveAsModal'
import { ShortcutsModal } from '../Help/ShortcutsModal'
import { SignatureModal } from '../Signature/SignatureModal'

function downloadBytes(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
  const a   = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 100)
}

interface EditPanelProps {
  onOpenConvert?: () => void
  onOpenOpTool?:  (opId: string) => void
}

export function EditPanel({ onOpenConvert, onOpenOpTool }: EditPanelProps) {
  const { editMode, setEditMode, tool, setTool, edits, getEdits, undo, redo, canUndo, canRedo, reset, engineReady, setEngineReady, bumpEngineRevision, triggerWave, commitActiveEdit, applied, setApplied } = useEditStore()
  const { annotations, setActiveTool, clearDocAnnotations } = useAnnotationStore()
  const { overlays, pendingPlacement, pendingShape, setPendingPlacement, setPendingShape, clearDocOverlays } = useOverlayStore()
  const { dirtyCount: formDirtyCount, flattenOnExport, getDirtyValues, markApplied } = useFormStore()
  const { file, openFile, updateBytes, undoSteps, redoSteps, undoLastOp, redoLastOp, clear: clearFile } = useFileStore()
  const [running, setRunning] = useState(false)
  const [error,   setError]   = useState<string | null>(null)
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false)
  const [leaveReason, setLeaveReason] = useState<'back' | 'reload'>('back')
  const [showSaveAs, setShowSaveAs] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [showSign, setShowSign] = useState(false)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)

  // Auto-save active PDF bytes to IndexedDB for crash/reload recovery
  useEffect(() => {
    if (!file) return
    const timer = setTimeout(() => {
      void saveDraft(file.name, file.bytes)
    }, 1200)
    return () => clearTimeout(timer)
  }, [file])

  const handleUploadInvoice = () => {
    uploadInputRef.current?.click()
  }

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    try {
      if (engineReady) {
        await closeEditSession().catch(() => {})
      }
      setApplied(false)
      reset()
      await openFile(f)
    } catch (err) {
      console.error('Failed to open file:', err)
      setError('Could not open the selected invoice.')
    } finally {
      e.target.value = ''
    }
  }

  const handleImageSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        const maxDim = 1600
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight))
        const w = Math.max(1, Math.round(img.naturalWidth * scale))
        const h = Math.max(1, Math.round(img.naturalHeight * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.drawImage(img, 0, 0, w, h)
        const useJpg = f.type === 'image/jpeg'
        const mime: 'image/png' | 'image/jpeg' = useJpg ? 'image/jpeg' : 'image/png'
        const dataUrl = canvas.toDataURL(mime, useJpg ? 0.92 : undefined)
        setPendingPlacement({
          kind: 'image',
          dataUrl,
          mime,
          aspect: w / Math.max(1, h),
          defaultWidthPt: 140,
        })
        setApplied(false)
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(f)
  }

  const handleBackRequest = () => {
    setLeaveReason('back')
    setShowLeaveConfirm(true)
  }

  const handleConfirmLeave = async () => {
    try {
      if (engineReady) {
        await closeEditSession().catch(() => {})
      }
    } finally {
      setShowLeaveConfirm(false)
      if (leaveReason === 'reload') {
        window.location.reload()
      } else {
        setApplied(false)
        reset()
        void clearDraft()
        clearFile()
      }
    }
  }

  const performDownload = async (chosenName: string) => {
    if (!file) return
    setShowSaveAs(false)
    setRunning(true)
    setError(null)
    try {
      // Commit any currently open text box edit first
      await commitActiveEdit()
      const currentEdits = getEdits()

      let bytesToDownload = file.bytes
      if (engineReady) {
        bytesToDownload = await saveEngineDoc()
      }
      if (currentEdits.length > 0) {
        bytesToDownload = await runOp({ op: 'editPage', file: bytesToDownload, edits: currentEdits })
      }
      if (annotations.length > 0) {
        bytesToDownload = await burnAnnotationsIntoPdf(bytesToDownload, annotations)
      }
      if (overlays.length > 0) {
        bytesToDownload = await burnOverlaysIntoPdf(bytesToDownload, overlays)
      }
      if (formDirtyCount > 0) {
        bytesToDownload = await applyAcroFormValues(bytesToDownload, getDirtyValues(), flattenOnExport)
      }

      const finalName = chosenName.toLowerCase().endsWith('.pdf') ? chosenName : `${chosenName}.pdf`
      downloadBytes(bytesToDownload, finalName)
    } catch (e) {
      console.error('Download failed:', e)
      setError(String(e).replace(/^Error:\s*/, ''))
    } finally {
      setRunning(false)
    }
  }

  const handleDownload = () => {
    if (!file) return
    setShowSaveAs(true)
  }

  const apply = async () => {
    if (!file) return
    setRunning(true)
    setError(null)
    try {
      // 1. Commit active editor so any open text edit is finalized
      await commitActiveEdit()
      const currentEdits = getEdits()

      let bytes: Uint8Array = file.bytes
      if (engineReady) {
        bytes = await saveEngineDoc()
        await closeEditSession()
      }
      // 2. Bake in any pending edits (added text, whiteouts, replaces) and annotations
      if (currentEdits.length > 0) {
        bytes = await runOp({ op: 'editPage', file: bytes, edits: currentEdits })
      }
      if (annotations.length > 0) {
        bytes = await burnAnnotationsIntoPdf(bytes, annotations)
        clearDocAnnotations()
      }
      if (overlays.length > 0) {
        bytes = await burnOverlaysIntoPdf(bytes, overlays)
        clearDocOverlays()
      }
      if (formDirtyCount > 0) {
        bytes = await applyAcroFormValues(bytes, getDirtyValues(), flattenOnExport)
        markApplied()
      }
      updateBytes(bytes)
      reset()
      setApplied(true)
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ''))
    } finally {
      setRunning(false)
    }
  }

  const handleUndo = useCallback(async () => {
    // 1. If user has unapplied edits in the current session, undo the latest edit
    if (edits.length > 0) {
      undo()
      if (engineReady) {
        engineUndo().then(() => bumpEngineRevision()).catch(() => {})
      }
      return
    }
    // 2. If the engine has undo history, undo in the engine
    if (engineReady) {
      try {
        const res = await engineUndo()
        if (res.undone) {
          bumpEngineRevision()
          return
        }
      } catch (e) {
        console.error(e)
      }
    }
    // 3. If there are applied operations in fileStore (e.g. user clicked Apply, downloaded, and wants to undo), revert the applied op!
    if (undoSteps > 0) {
      if (engineReady) {
        await closeEditSession().catch(() => {})
        setEngineReady(false)
      }
      undoLastOp()
      setApplied(false)
    }
  }, [edits.length, undo, engineReady, bumpEngineRevision, undoSteps, undoLastOp, setEngineReady, setApplied])

  const handleRedo = useCallback(async () => {
    if (canRedo) {
      redo()
      if (engineReady) {
        engineRedo().then(() => bumpEngineRevision()).catch(() => {})
      }
      return
    }
    if (engineReady) {
      try {
        await engineRedo()
        bumpEngineRevision()
        return
      } catch (e) {
        console.error(e)
      }
    }
    if (redoSteps > 0) {
      if (engineReady) {
        await closeEditSession().catch(() => {})
        setEngineReady(false)
      }
      redoLastOp()
    }
  }, [canRedo, redo, engineReady, bumpEngineRevision, redoSteps, redoLastOp, setEngineReady])

  // Global keyboard shortcuts:
  // - Ctrl+Z: Undo
  // - Ctrl+Y or Ctrl+Shift+Z: Redo
  // - F5, Ctrl+R: Prompt with leave confirmation modal
  // - Beforeunload: Browser refresh/close guard
  useEffect(() => {
    if (!file) return

    const onKeyDown = (e: KeyboardEvent) => {
      // Intercept reload keys: F5 or Ctrl+R / Cmd+R
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
        e.preventDefault()
        setLeaveReason('reload')
        setShowLeaveConfirm(true)
        return
      }

      const activeEl = document.activeElement
      const isTextInput = activeEl && (
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        (activeEl as HTMLElement).isContentEditable
      )

      if (e.key === '?' && !isTextInput && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        setShowHelp(prev => !prev)
        return
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase()
        if (k === 'z') {
          if (e.shiftKey) {
            // Ctrl+Shift+Z => Redo
            e.preventDefault()
            handleRedo()
          } else {
            // Ctrl+Z => Undo
            if (!isTextInput) {
              e.preventDefault()
              handleUndo()
            }
          }
        } else if (k === 'y') {
          // Ctrl+Y => Redo
          if (!isTextInput) {
            e.preventDefault()
            handleRedo()
          }
        }
      }
    }

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
      return ''
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [file, handleUndo, handleRedo])

  if (!file) return null

  const handleEnterEdit = () => {
    setApplied(false)
    if (!editMode) setEditMode(true)
  }

  const handleContinueEditing = () => {
    setApplied(false)
    setEditMode(true)
    setTool('select')
    setActiveTool(null)
    triggerWave()
  }

  const isPostApply = applied && edits.length === 0 && annotations.length === 0 && overlays.length === 0 && formDirtyCount === 0
  const hasCanUndo = canUndo || undoSteps > 0 || engineReady
  const hasCanRedo = canRedo || redoSteps > 0 || engineReady

  return (
    <>
      {/* Hidden file input for Upload */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="application/pdf"
        style={{ display: 'none' }}
        onChange={handleFileSelected}
      />
      {/* Hidden file input for Insert Image / Logo */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: 'none' }}
        onChange={handleImageSelected}
      />

      {/* Folio-style top header + toolbar */}
      <TopToolbar
        fileName={file.name}
        tool={tool}
        editMode={editMode}
        engineReady={engineReady}
        canUndo={hasCanUndo}
        canRedo={hasCanRedo}
        onTool={(t: EditTool) => { setApplied(false); setTool(t) }}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onDownload={handleDownload}
        onUploadInvoice={handleUploadInvoice}
        onEnterEdit={handleEnterEdit}
        onOpenConvert={onOpenConvert}
        onOpenOpTool={onOpenOpTool}
        onSign={() => { void commitActiveEdit(); setApplied(false); setShowSign(true) }}
        onInsertImage={() => { void commitActiveEdit(); setApplied(false); imageInputRef.current?.click() }}
        onSelectShape={shape => { void commitActiveEdit(); setApplied(false); setPendingShape(shape) }}
        onHelp={() => setShowHelp(true)}
        onBack={handleBackRequest}
      />

      {showHelp && <ShortcutsModal onClose={() => setShowHelp(false)} />}
      {showSign && <SignatureModal onClose={() => setShowSign(false)} />}

      {(pendingPlacement || pendingShape) && (
        <div style={{
          position: 'fixed', top: 102, left: '50%', transform: 'translateX(-50%)',
          background: '#1e293b', color: '#fff', padding: '7px 14px', borderRadius: 999,
          fontSize: 12, fontWeight: 600, zIndex: 250, display: 'flex', alignItems: 'center', gap: 10,
          boxShadow: '0 8px 24px rgba(0,0,0,0.22)',
        }}>
          <span>
            {pendingPlacement
              ? `Click anywhere on a page to place ${pendingPlacement.kind === 'signature' ? 'signature' : 'image'}`
              : `Drag on any page to draw ${pendingShape}`}
          </span>
          <button
            type="button"
            onClick={() => { setPendingPlacement(null); setPendingShape(null) }}
            style={{ background: 'rgba(255,255,255,0.16)', color: '#fff', border: 'none', borderRadius: 999, padding: '2px 9px', cursor: 'pointer', fontSize: 11 }}
          >
            Cancel (Esc)
          </button>
        </div>
      )}

      {/* Save PDF As modal for custom filename */}
      {showSaveAs && (
        <SaveAsModal
          defaultName={file.name}
          onConfirm={performDownload}
          onCancel={() => setShowSaveAs(false)}
        />
      )}

      {/* Confirmation modal before leaving or reloading page */}
      {showLeaveConfirm && (
        <LeaveConfirmModal
          title={leaveReason === 'reload' ? 'Reload document?' : 'Leave document?'}
          message={
            leaveReason === 'reload'
              ? 'Any unsaved changes will be lost if you refresh this page.'
              : 'Any unsaved changes will be lost if you return to the home screen.'
          }
          confirmText={leaveReason === 'reload' ? 'Reload page' : 'Leave document'}
          onConfirm={handleConfirmLeave}
          onCancel={() => setShowLeaveConfirm(false)}
        />
      )}

      {/* Folio-style bottom bar */}
      {(editMode || overlays.length > 0 || annotations.length > 0 || formDirtyCount > 0) && (
        <BottomEditBar
          editCount={edits.length + annotations.length + overlays.length + formDirtyCount}
          engineReady={engineReady}
          running={running}
          applied={isPostApply}
          onApply={apply}
          onContinueEditing={handleContinueEditing}
          onDownload={handleDownload}
        />
      )}

      {error && (
        <div style={{
          position: 'fixed', bottom: 60, left: '50%', transform: 'translateX(-50%)',
          background: '#c0392b', color: '#fff', padding: '8px 16px', borderRadius: 6,
          fontSize: 13, zIndex: 200
        }}>{error}</div>
      )}
    </>
  )
}
