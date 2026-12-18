import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { extractAcroFormFields, type AcroFieldWidget } from './formFields'

interface FormStoreCtx {
  fields: AcroFieldWidget[]
  values: Record<string, string | boolean>
  dirtyCount: number
  flattenOnExport: boolean
  setFlattenOnExport: (b: boolean) => void
  loadFields: (bytes: Uint8Array) => Promise<void>
  setFieldValue: (fieldName: string, val: string | boolean) => void
  getDirtyValues: () => Record<string, string | boolean>
  markApplied: () => void
  resetForms: () => void
}

const Ctx = createContext<FormStoreCtx | null>(null)

export function FormStoreProvider({ children }: { children: ReactNode }) {
  const [fields, setFields] = useState<AcroFieldWidget[]>([])
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  const [dirtyNames, setDirtyNames] = useState<Set<string>>(() => new Set())
  const [flattenOnExport, setFlattenOnExport] = useState(false)
  const loadTokenRef = useRef(0)

  const loadFields = useCallback(async (bytes: Uint8Array) => {
    const token = ++loadTokenRef.current
    const extracted = await extractAcroFormFields(bytes)
    if (loadTokenRef.current !== token) return
    setFields(extracted)
    const init: Record<string, string | boolean> = {}
    for (const f of extracted) {
      if (!(f.fieldName in init)) init[f.fieldName] = f.value
    }
    setValues(init)
    setDirtyNames(new Set())
  }, [])

  const setFieldValue = useCallback((fieldName: string, val: string | boolean) => {
    setValues(prev => ({ ...prev, [fieldName]: val }))
    setDirtyNames(prev => {
      const next = new Set(prev)
      next.add(fieldName)
      return next
    })
  }, [])

  const getDirtyValues = useCallback(() => {
    const out: Record<string, string | boolean> = {}
    for (const name of dirtyNames) {
      if (name in values) out[name] = values[name]
    }
    return out
  }, [dirtyNames, values])

  const markApplied = useCallback(() => {
    setDirtyNames(new Set())
    if (flattenOnExport) {
      setFields([])
    }
  }, [flattenOnExport])

  const resetForms = useCallback(() => {
    loadTokenRef.current++
    setFields([])
    setValues({})
    setDirtyNames(new Set())
  }, [])

  return (
    <Ctx.Provider
      value={{
        fields,
        values,
        dirtyCount: dirtyNames.size + (flattenOnExport && fields.length > 0 ? 1 : 0),
        flattenOnExport,
        setFlattenOnExport,
        loadFields,
        setFieldValue,
        getDirtyValues,
        markApplied,
        resetForms,
      }}
    >
      {children}
    </Ctx.Provider>
  )
}

export function useFormStore(): FormStoreCtx {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useFormStore must be inside FormStoreProvider')
  return ctx
}
