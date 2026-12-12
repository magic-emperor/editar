import { useState } from 'react'
import { splitFileName } from '../../lib/resultPreview'
import styles from './EditableFileName.module.css'

interface Props {
  value: string
  onChange: (nextName: string) => void
  ariaLabel?: string
}

/**
 * Inline editable filename control that preserves the file extension so users
 * can rename output files directly before downloading.
 */
export function EditableFileName({ value, onChange, ariaLabel = 'Output file name' }: Props) {
  const { stem, ext } = splitFileName(value)
  const [editingDraft, setEditingDraft] = useState<string | null>(null)
  const displayValue = editingDraft ?? stem

  const commit = (raw: string) => {
    const clean = raw.replace(/[\\/:*?"<>|]/g, '').trim()
    const finalStem = clean || stem || 'document'
    setEditingDraft(null)
    onChange(`${finalStem}${ext}`)
  }

  return (
    <label className={styles.wrap} title="Click to rename file before downloading">
      <svg className={styles.icon} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
      </svg>
      <input
        type="text"
        className={styles.input}
        value={displayValue}
        aria-label={ariaLabel}
        onFocus={() => setEditingDraft(stem)}
        onChange={e => {
          const next = e.target.value
          setEditingDraft(next)
          const clean = next.replace(/[\\/:*?"<>|]/g, '').trim()
          if (clean) onChange(`${clean}${ext}`)
        }}
        onBlur={e => commit(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            commit(displayValue)
            e.currentTarget.blur()
          }
        }}
      />
      {ext && <span className={styles.ext}>{ext}</span>}
    </label>
  )
}
