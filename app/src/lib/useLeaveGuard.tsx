import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { LeaveConfirmModal } from '../components/Toolbar/LeaveConfirmModal'

interface UseLeaveGuardResult {
  requestLeave: () => void
  leaveModal: ReactNode
}

/**
 * Reusable confirmation guard for Back button, logo click, F5 / Ctrl+R, and browser tab close
 * whenever a tool or viewer currently holds uploaded user files.
 */
export function useLeaveGuard(
  active: boolean,
  onConfirmLeave: () => void,
  message = 'Any uploaded files and unsaved results in this tool will be lost.',
): UseLeaveGuardResult {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<'back' | 'reload'>('back')

  useEffect(() => {
    if (!active) return

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
        e.preventDefault()
        setReason('reload')
        setOpen(true)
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
  }, [active])

  const requestLeave = useCallback(() => {
    if (!active) {
      onConfirmLeave()
      return
    }
    setReason('back')
    setOpen(true)
  }, [active, onConfirmLeave])

  const handleConfirm = useCallback(() => {
    setOpen(false)
    if (reason === 'reload') {
      window.location.reload()
    } else {
      onConfirmLeave()
    }
  }, [reason, onConfirmLeave])

  const leaveModal = open ? (
    <LeaveConfirmModal
      title={reason === 'reload' ? 'Reload page?' : 'Leave this tool?'}
      message={
        reason === 'reload'
          ? 'Any uploaded files and unsaved results will be lost if you reload.'
          : message
      }
      confirmText={reason === 'reload' ? 'Reload page' : 'Leave tool'}
      onConfirm={handleConfirm}
      onCancel={() => setOpen(false)}
    />
  ) : null

  return { requestLeave, leaveModal }
}
