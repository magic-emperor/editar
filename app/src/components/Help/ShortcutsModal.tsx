import { useEffect } from 'react'
import styles from './ShortcutsModal.module.css'

interface Props {
  onClose: () => void
}

const SECTIONS: { title: string; items: { keys: string[]; desc: string }[] }[] = [
  {
    title: 'Editing Text & Selection',
    items: [
      { keys: ['Click text'], desc: 'Edit existing text, font size, bold/italic, or color' },
      { keys: ['Drag tool'], desc: 'Move a field directly (auto-resets after one drop)' },
      { keys: ['Enter'], desc: 'Commit current text box change' },
      { keys: ['Esc'], desc: 'Cancel active text edit (or exit box drag mode)' },
      { keys: ['Ctrl', 'B'], desc: 'Toggle Bold while editing' },
      { keys: ['Ctrl', 'I'], desc: 'Toggle Italic while editing' },
      { keys: ['Delete'], desc: 'Delete active text field' },
      { keys: ['Scan OCR'], desc: 'Run on-demand OCR for vector logos or image headers' },
    ],
  },
  {
    title: 'Precision Alignment & Find',
    items: [
      { keys: ['Arrow keys'], desc: 'Nudge active edit box by 1pt (in Drag mode or while moving)' },
      { keys: ['Shift', 'Arrow'], desc: 'Nudge active edit box by 5pt' },
      { keys: ['Ctrl', 'F'], desc: 'Find / Find & Replace text across pages' },
      { keys: ['Ctrl', 'D'], desc: 'Duplicate active text field' },
    ],
  },
  {
    title: 'History & Navigation',
    items: [
      { keys: ['Ctrl', 'Z'], desc: 'Undo last edit or applied operation' },
      { keys: ['Ctrl', 'Y'], desc: 'Redo (or Ctrl + Shift + Z)' },
      { keys: ['?'], desc: 'Toggle this Help & Shortcuts window' },
    ],
  },
]

/**
 * Self-contained keyboard shortcuts & workflow guide modal.
 */
export function ShortcutsModal({ onClose }: Props) {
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

  return (
    <div className={styles.backdrop} onMouseDown={onClose} role="dialog" aria-modal="true" aria-label="Help and shortcuts">
      <div className={styles.modal} onMouseDown={e => e.stopPropagation()}>
        <div className={styles.header}>
          <div>
            <h2 className={styles.title}>Help & Keyboard Shortcuts</h2>
            <p className={styles.sub}>100% local in-browser processing — your PDFs stay on this device.</p>
          </div>
          <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Close help">
            ✕
          </button>
        </div>

        <div className={styles.body}>
          {SECTIONS.map(sec => (
            <div key={sec.title} className={styles.section}>
              <h3 className={styles.sectionTitle}>{sec.title}</h3>
              <div className={styles.list}>
                {sec.items.map(it => (
                  <div key={it.desc} className={styles.row}>
                    <span className={styles.desc}>{it.desc}</span>
                    <span className={styles.keys}>
                      {it.keys.map((k, idx) => (
                        <kbd key={idx} className={styles.kbd}>{k}</kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
