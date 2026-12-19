export function splitFileName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { stem: name, ext: '' }
  return { stem: name.slice(0, dot), ext: name.slice(dot) }
}

export function dl(bytes: Uint8Array, name: string, mime = 'application/pdf') {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 100)
}

export function fmtSize(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0
  if (safe < 1024 * 1024) return (safe / 1024).toFixed(0) + ' KB'
  return (safe / (1024 * 1024)).toFixed(1) + ' MB'
}

export type PreviewKind = 'text' | 'image' | 'pdf' | 'none'

export function previewKind(mime: string): PreviewKind {
  if (mime === 'text/plain' || mime === 'text/markdown' || mime === 'text/csv' || mime === 'application/json') return 'text'
  if (mime.startsWith('image/')) return 'image'
  if (mime === 'application/pdf') return 'pdf'
  return 'none'
}
