import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import FirstStep from './FirstStep.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import Root from './site/Root.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Root studio={<FirstStep />} />
    </ErrorBoundary>
  </StrictMode>,
)

// Production-only app-shell caching. A failed registration never affects the app;
// model downloads, WASM runtimes and online links still need network on first use.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {})
  })
}
