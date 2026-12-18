import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/editFonts.css'
import { FileStoreProvider } from './lib/fileStore.tsx'
import { EditStoreProvider } from './lib/editStore.tsx'
import { AIStoreProvider } from './lib/aiStore.tsx'
import { AnnotationStoreProvider } from './lib/annotationStore.tsx'
import { OverlayStoreProvider } from './lib/overlayStore.tsx'
import { FormStoreProvider } from './lib/formStore.tsx'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FileStoreProvider>
      <EditStoreProvider>
        <AIStoreProvider>
          <AnnotationStoreProvider>
            <OverlayStoreProvider>
              <FormStoreProvider>
                <App />
              </FormStoreProvider>
            </OverlayStoreProvider>
          </AnnotationStoreProvider>
        </AIStoreProvider>
      </EditStoreProvider>
    </FileStoreProvider>
  </StrictMode>,
)
