import { useFormStore } from '../../lib/formStore'
import styles from './FormLayer.module.css'

interface Props {
  pageIndex: number
  scale: number
}

/**
 * Renders interactive AcroForm fields (text inputs, checkboxes, dropdowns, radios)
 * on pages that contain fillable PDF form widgets. Renders nothing on flat PDFs.
 */
export function FormLayer({ pageIndex, scale }: Props) {
  const { fields, values, setFieldValue } = useFormStore()
  const pageFields = fields.filter(f => f.pageIndex === pageIndex)

  if (pageFields.length === 0) return null

  return (
    <div className={styles.layer}>
      {pageFields.map(f => {
        const val = values[f.fieldName]
        const style: React.CSSProperties = {
          left: f.x * scale,
          top: f.y * scale,
          width: Math.max(10, f.w * scale),
          height: Math.max(10, f.h * scale),
          fontSize: Math.max(9, Math.min(16, f.h * scale * 0.68)),
        }

        if (f.kind === 'checkbox') {
          return (
            <input
              key={f.id}
              type="checkbox"
              className={styles.checkbox}
              style={style}
              checked={Boolean(val)}
              onChange={e => setFieldValue(f.fieldName, e.target.checked)}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              aria-label={f.fieldName}
              title={f.fieldName}
            />
          )
        }

        if (f.kind === 'radio') {
          const optVal = f.optionValue ?? ''
          return (
            <input
              key={f.id}
              type="radio"
              name={f.fieldName}
              className={styles.checkbox}
              style={style}
              checked={val === optVal}
              onChange={() => setFieldValue(f.fieldName, optVal)}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              aria-label={`${f.fieldName}: ${optVal}`}
              title={`${f.fieldName}: ${optVal}`}
            />
          )
        }

        if (f.kind === 'dropdown') {
          return (
            <select
              key={f.id}
              className={styles.input}
              style={style}
              value={String(val ?? '')}
              onChange={e => setFieldValue(f.fieldName, e.target.value)}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              aria-label={f.fieldName}
            >
              <option value="" />
              {(f.options ?? []).map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          )
        }

        if (f.multiline) {
          return (
            <textarea
              key={f.id}
              className={styles.input}
              style={{ ...style, resize: 'none', lineHeight: 1.2 }}
              value={String(val ?? '')}
              onChange={e => setFieldValue(f.fieldName, e.target.value)}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              aria-label={f.fieldName}
              title={f.fieldName}
            />
          )
        }

        return (
          <input
            key={f.id}
            type="text"
            className={styles.input}
            style={style}
            value={String(val ?? '')}
            onChange={e => setFieldValue(f.fieldName, e.target.value)}
            onMouseDown={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
            aria-label={f.fieldName}
            title={f.fieldName}
          />
        )
      })}
    </div>
  )
}
