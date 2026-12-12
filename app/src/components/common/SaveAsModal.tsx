import { useEffect, useRef, useState } from 'react'
import { splitFileName } from '../../lib/resultPreview'
import styles from './SaveAsModal.module.css'

interface Props {
  defaultName: string
  onConfirm: (fileName: string) => void
  onCancel: () => void
  title?: string
}

/**
 * Clean "Save As" modal so users can customize the downloaded PDF filename
 * from the editor toolbar or bottom bar.
 */
export function SaveAsModal({
  defaultName,
  onConfirm,
  onCancel,
  title = 'Save PDF as',
}: Props) {
  const { stem, ext } = splitFileName(defaultName.endsWith('.pdf') ? defaultName : `${defaultName}.pdf`)
  const effectiveExt = ext || '.pdf'
  const [nameStem, setNameStem] = useState(stem || 'document')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const el = inputRef.current
    if (el) {
      el.focus()
      el.select()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = nameStem.replace(/[\\/:*?"<>|]/g, '').trim() || stem || 'document'
    const finalName = clean.toLowerCase().endsWith(effectiveExt.toLowerCase())
      ? clean
      : `${clean}${effectiveExt}`
    onConfirm(finalName)
  }

  return (
    <div className={styles.backdrop} onClick={onCancel} role="dialog" aria-modal="true" aria-labelledby="save-as-title">
      <form className={styles.modal} onClick={e => e.stopPropagation()} onSubmit={submit}>
        <div className={styles.headerRow}>
          <div className={styles.iconWrap}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </div>
          <div>
            <h2 id="save-as-title" className={styles.title}>{title}</h2>
            <p className={styles.desc}>Choose a file name before saving to your device.</p>
          </div>
        </div>

        <div className={styles.field}>
          <label htmlFor="save-as-input" className={styles.label}>File name</label>
          <div className={styles.inputBox}>
            <input
              id="save-as-input"
              ref={inputRef}
              type="text"
              className={styles.input}
              value={nameStem}
              onChange={e => setNameStem(e.target.value)}
              placeholder="Enter file name"
            />
            <span className={styles.extBadge}>{effectiveExt}</span>
          </div>
        </div>

        <div className={styles.actions}>
          <button type="button" className={styles.btnSecondary} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className={styles.btnPrimary}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Download PDF
          </button>
        </div>
      </form>
    </div>
  )
}
