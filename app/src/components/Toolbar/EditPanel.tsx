import { useState, useEffect, useCallback, useRef } from 'react'
import { useEditStore, type EditTool } from '../../lib/editStore'
import { useAnnotationStore } from '../../lib/annotationStore'
import { useFileStore } from '../../lib/fileStore'
import { runOp } from '../../lib/pdfEngine'
import { saveEngineDoc, closeEditSession, engineUndo, engineRedo } from '../../lib/editEngine/editEngine'
import { TopToolbar } from './TopToolbar'
import { BottomEditBar } from './BottomEditBar'
import { LeaveConfirmModal } from './LeaveConfirmModal'
import { SaveAsModal } from '../common/SaveAsModal'

function downloadBytes(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
  const a   = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 100)
}

interface EditPanelProps {
  onOpenConvert?: () => void
}

export function EditPanel({ onOpenConvert }: EditPanelProps) {
  const { editMode, setEditMode, tool, setTool, edits, getEdits, undo, redo, canUndo, canRedo, reset, engineReady, setEngineReady, bumpEngineRevision, triggerWave, commitActiveEdit, applied, setApplied } = useEditStore()
  const { setActiveTool } = useAnnotationStore()
  const { file, openFile, updateBytes, undoSteps, redoSteps, undoLastOp, redoLastOp, clear: clearFile } = useFileStore()
  const [running, setRunning] = useState(false)
  const [error,   setError]   = useState<string | null>(null)
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false)
  const [leaveReason, setLeaveReason] = useState<'back' | 'reload'>('back')
  const [showSaveAs, setShowSaveAs] = useState(false)
  const uploadInputRef = useRef<HTMLInputElement>(null)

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
      // 2. Bake in any pending edits (added text, whiteouts, replaces)
      if (currentEdits.length > 0) {
        bytes = await runOp({ op: 'editPage', file: bytes, edits: currentEdits })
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

  const isPostApply = applied && edits.length === 0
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
        onBack={handleBackRequest}
      />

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
      {editMode && (
        <BottomEditBar
          editCount={edits.length}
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
