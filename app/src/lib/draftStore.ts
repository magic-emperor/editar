export interface DraftSnapshot {
  name: string
  bytes: Uint8Array
  updatedAt: number
}

const DB_NAME = 'editar_recovery_db'
const STORE_NAME = 'drafts'
const DRAFT_KEY = 'active_draft'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IDB open failed'))
  })
}

export async function saveDraft(name: string, bytes: Uint8Array): Promise<void> {
  try {
    // Cap IndexedDB auto-save at 35 MB so huge PDFs never stall the browser
    if (bytes.byteLength > 35 * 1024 * 1024) return
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      store.put({ name, bytes: bytes.slice(), updatedAt: Date.now() }, DRAFT_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  } catch {
    // Ignore storage quota / private mode failures silently
  }
}

export async function loadDraft(): Promise<DraftSnapshot | null> {
  try {
    const db = await openDb()
    const val = await new Promise<DraftSnapshot | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(DRAFT_KEY)
      req.onsuccess = () => resolve(req.result as DraftSnapshot | undefined)
      req.onerror = () => reject(req.error)
    })
    db.close()
    if (!val || !(val.bytes instanceof Uint8Array) || val.bytes.byteLength === 0) return null
    return val
  } catch {
    return null
  }
}

export async function clearDraft(): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(DRAFT_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  } catch {
    // Ignore storage clear errors
  }
}
