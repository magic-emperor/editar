import { useEffect, useRef, useState } from 'react'
import styles from './SearchBar.module.css'

interface Props {
  query:       string
  onQuery:     (q: string) => void
  matchCount:  number
  activeIndex: number          // 0-based; -1 when none
  onPrev:      () => void
  onNext:      () => void
  onClose:     () => void
  scanned:     number          // pages whose text is loaded
  total:       number          // total pages
  showReplace?: boolean
  onToggleReplace?: () => void
  onReplaceOne?: (replacement: string) => void
  onReplaceAll?: (replacement: string) => number
}

export function SearchBar({
  query, onQuery, matchCount, activeIndex, onPrev, onNext, onClose, scanned, total,
  showReplace = false, onToggleReplace, onReplaceOne, onReplaceAll,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [replaceText, setReplaceText] = useState('')
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select() }, [])
  useEffect(() => { setStatusMsg(null) }, [query])

  const stillLoading = scanned < total

  return (
    <div className={styles.bar} role="search">
      <div className={styles.row}>
        {onToggleReplace && (
          <button
            type="button"
            className={styles.navBtn}
            onClick={onToggleReplace}
            title={showReplace ? 'Hide replace' : 'Find & Replace (Ctrl+H)'}
            aria-label="Toggle replace"
          >
            {showReplace ? '▾' : '▸'}
          </button>
        )}
        <input
          ref={inputRef}
          className={styles.input}
          value={query}
          onChange={e => onQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? onPrev() : onNext() }
            else if (e.key === 'Escape') { e.preventDefault(); onClose() }
          }}
          placeholder="Find in document"
          aria-label="Find in document"
        />

        <span className={styles.count} aria-live="polite">
          {query.trim() === ''
            ? (stillLoading ? `indexing ${scanned}/${total}` : '')
            : matchCount === 0
              ? (stillLoading ? `indexing ${scanned}/${total}…` : 'No results')
              : `${activeIndex + 1} of ${matchCount}`}
        </span>

        <button className={styles.navBtn} onClick={onPrev}
          disabled={matchCount === 0} aria-label="Previous match">↑</button>
        <button className={styles.navBtn} onClick={onNext}
          disabled={matchCount === 0} aria-label="Next match">↓</button>
        <button className={styles.closeBtn} onClick={onClose} aria-label="Close find">×</button>
      </div>

      {showReplace && onReplaceOne && onReplaceAll && (
        <div className={styles.replaceRow}>
          <input
            className={styles.input}
            value={replaceText}
            onChange={e => setReplaceText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.preventDefault(); onClose() }
            }}
            placeholder="Replace with…"
            aria-label="Replace with"
          />
          <button
            type="button"
            className={styles.actionBtn}
            disabled={matchCount === 0 || activeIndex < 0}
            onClick={() => {
              onReplaceOne(replaceText)
              setStatusMsg('Replaced 1 match')
            }}
          >
            Replace
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            disabled={matchCount === 0}
            onClick={() => {
              const count = onReplaceAll(replaceText)
              setStatusMsg(`Replaced ${count}`)
            }}
          >
            All
          </button>
        </div>
      )}
      {statusMsg && <div className={styles.status}>{statusMsg}</div>}
    </div>
  )
}
