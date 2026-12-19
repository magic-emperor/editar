import { useState, useEffect } from 'react'
import { useFileStore } from './lib/fileStore'
import { useTheme } from './lib/theme'
import { DropZone } from './components/DropZone/DropZone'
import { PDFViewer } from './components/PDFViewer/PDFViewer'
import { EditPanel } from './components/Toolbar/EditPanel'
// import { Toolbar } from './components/Toolbar/Toolbar'
// import { PrivacyBadge } from './components/PrivacyBadge/PrivacyBadge'
import { ConvertHub } from './components/Convert/ConvertHub'
import { ToolPage } from './components/ToolPage/ToolPage'
import { EditPage } from './components/EditPage/EditPage'
import { ViewerPage } from './components/ViewerPage/ViewerPage'
import { ComparePage } from './components/Compare/ComparePage'
import { MakerIntro } from './components/MakerIntro/MakerIntro'
import { ErrorBoundary } from './components/common/ErrorBoundary'
import styles from './App.module.css'

function ViewerLayout({ onOpenConvert, onOpenOpTool }: { onOpenConvert: () => void; onOpenOpTool: (opId: string) => void }) {
  return (
    <div className={styles.viewerLayout}>
      <EditPanel onOpenConvert={onOpenConvert} onOpenOpTool={onOpenOpTool} />
      <PDFViewer onOpenConvert={onOpenConvert} />
    </div>
  )
}

export default function App() {
  const { file, clear: clearFile } = useFileStore()
  const [theme, , toggleTheme] = useTheme()

  const [activeTool,  setActiveTool]  = useState<string | null>(null)
  const [convertOpen, setConvertOpen] = useState(false)
  const [recoveryKey, setRecoveryKey] = useState(0)
  const [showIntro, setShowIntro] = useState(() => {
    try {
      return !sessionStorage.getItem('editar_intro_seen')
    } catch {
      return true
    }
  })

  const handleIntroComplete = () => {
    setShowIntro(false)
    try {
      sessionStorage.setItem('editar_intro_seen', '1')
    } catch {}
  }

  // Always start at the top when switching between home, tool pages, and viewer
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
  }, [activeTool, file])

  const goBack = () => setActiveTool(null)

  // When ViewerPage loads a PDF it populates fileStore; clear the tool route
  // so the viewer layout takes over. Must run in an effect, not during render.
  useEffect(() => {
    if (file && (activeTool === 'view' || activeTool === 'annotate')) {
      setActiveTool(null)
    }
  }, [file, activeTool])

  // ── Routing: tool page takes priority ──────────────────────────────────────

  if (activeTool === 'view' || activeTool === 'annotate') {
    if (file) return null   // transitioning; effect above will clear activeTool
    return (
      <div className={styles.appRoot}>
        <ErrorBoundary title="Viewer interrupted" onRecover={() => setRecoveryKey(k => k + 1)} onGoHome={goBack}>
          <ViewerPage key={recoveryKey} mode={activeTool} onBack={goBack} />
        </ErrorBoundary>
        {/* <PrivacyBadge /> */}
      </div>
    )
  }

  if (activeTool === 'compare') {
    return (
      <div className={styles.appRoot}>
        <ErrorBoundary title="Compare interrupted" onRecover={() => setRecoveryKey(k => k + 1)} onGoHome={goBack}>
          <ComparePage key={recoveryKey} onBack={goBack} />
        </ErrorBoundary>
      </div>
    )
  }

  if (activeTool?.startsWith('op:')) {
    return (
      <div className={styles.appRoot}>
        <ErrorBoundary title="PDF tool interrupted" onRecover={() => setRecoveryKey(k => k + 1)} onGoHome={goBack}>
          <EditPage
            key={recoveryKey}
            opId={activeTool.slice(3)}
            initialPdf={file ? { name: file.name, bytes: file.bytes } : undefined}
            onBack={goBack}
          />
        </ErrorBoundary>
        {/* <PrivacyBadge /> */}
      </div>
    )
  }

  if (activeTool) {
    return (
      <div className={styles.appRoot}>
        <ErrorBoundary title="Converter interrupted" onRecover={() => setRecoveryKey(k => k + 1)} onGoHome={goBack}>
          <ToolPage key={recoveryKey} toolId={activeTool} onBack={goBack} />
        </ErrorBoundary>
        {/* <PrivacyBadge /> */}
      </div>
    )
  }

  // ── No active tool: viewer or landing ─────────────────────────────────────

  if (file) {
    return (
      <div className={`${styles.appRoot} ${styles.hasFile}`}>
        <ErrorBoundary
          title="Editor interrupted"
          onRecover={() => setRecoveryKey(k => k + 1)}
          onGoHome={() => { clearFile(); setActiveTool(null) }}
        >
          <ViewerLayout
            key={recoveryKey}
            onOpenConvert={() => setConvertOpen(true)}
            onOpenOpTool={(opId) => setActiveTool(`op:${opId}`)}
          />
        </ErrorBoundary>
        {/* <PrivacyBadge /> */}
        {convertOpen && <ConvertHub onClose={() => setConvertOpen(false)} />}
      </div>
    )
  }

  return (
    <div className={styles.appRoot}>
      {showIntro && <MakerIntro onComplete={handleIntroComplete} />}
      <DropZone
        onOpenTool={setActiveTool}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
      {/* <PrivacyBadge /> */}
    </div>
  )
}
