import { useState } from 'react'
import styles from './ImagePreviewPanel.module.css'

interface Props {
  text: string
}

const FONT_MIN = 10
const FONT_MAX = 24

export function TextPreviewPanel({ text }: Props) {
  const [fontSize, setFontSize] = useState(13)
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* ignore clipboard denial */
    }
  }

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        <div className={styles.toolGroup} aria-label="Text zoom">
          <button
            type="button"
            className={styles.toolBtn}
            disabled={fontSize <= FONT_MIN}
            onClick={() => setFontSize(s => Math.max(FONT_MIN, s - 2))}
            title="Decrease text size"
          >
            A−
          </button>
          <button
            type="button"
            className={styles.zoomValueBtn}
            onClick={() => setFontSize(13)}
            title="Reset text size"
          >
            {Math.round((fontSize / 13) * 100)}%
          </button>
          <button
            type="button"
            className={styles.toolBtn}
            disabled={fontSize >= FONT_MAX}
            onClick={() => setFontSize(s => Math.min(FONT_MAX, s + 2))}
            title="Increase text size"
          >
            A+
          </button>
        </div>

        <button type="button" className={styles.toolBtn} onClick={copy}>
          {copied ? '✓ Copied' : 'Copy text'}
        </button>
      </div>

      <pre
        style={{
          margin: 0,
          padding: '1rem 1.2rem',
          maxHeight: '520px',
          overflow: 'auto',
          background: '#ffffff',
          border: '1px solid var(--hairline, #e5e2dc)',
          borderRadius: '8px',
          fontFamily: "'Cascadia Code', 'Fira Code', 'Courier New', monospace",
          fontSize: `${fontSize}px`,
          lineHeight: 1.6,
          color: 'var(--ink, #1c1917)',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {text}
      </pre>
    </div>
  )
}
