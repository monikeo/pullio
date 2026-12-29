import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import AppErrorBoundary from './components/AppErrorBoundary';
import { desktop, keepStateOnDisk } from './lib/desktop';
import './index.css';

keepStateOnDisk();

// After an update, an open page can ask for a code file that no longer exists. Load the new version once.
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('pullio_reloaded_at') || 0);
  if (!navigator.onLine || Date.now() - last < 60_000) return;
  event.preventDefault();
  sessionStorage.setItem('pullio_reloaded_at', String(Date.now()));
  window.location.reload();
});

// Register Service Worker for PWA (production only to prevent dev HMR refresh loops).
// The desktop app always has its server, so it needs no offline copy.
if ('serviceWorker' in navigator && !desktop) {
  if ((import.meta as any).env?.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('PWA service worker registration notice:', err);
      });
    });
  } else {
    // Clear only this app's worker during local dev; leave workers from other
    // applications on the same origin untouched.
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      for (const reg of registrations) {
        if (new URL(reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL || '', window.location.href).pathname === '/sw.js') {
          reg.unregister();
        }
      }
    }).catch((err) => console.warn('Could not inspect local service workers:', err));
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
