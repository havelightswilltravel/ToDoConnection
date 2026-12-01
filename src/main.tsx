import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// MSAL 5 sends every pop-up and hidden-frame (silent) sign-in back to this page
// (https://todo.hlwt.com, the To Do's Entra redirect URI). In that case this page is only a
// relay: hand Microsoft's answer to the board that asked for it and close, without
// starting a second board. Full-page redirect sign-in (todo.hlwt.com opened on its own)
// is left to handleRedirectPromise in src/lib/graph.ts, as before.
function msalRelayResponse(): boolean {
  const raw = [window.location.hash.replace(/^#/, ''), window.location.search.replace(/^\?/, '')]
  for (const part of raw) {
    if (!part) continue
    const params = new URLSearchParams(part)
    const state = params.get('state')
    if (!state || !(params.has('code') || params.has('error'))) continue
    try {
      const lib = state.split('|')[0].replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/')
      const meta = (JSON.parse(atob(lib + '='.repeat((4 - (lib.length % 4)) % 4))) as { meta?: { interactionType?: string } }).meta
      return meta?.interactionType === 'popup' || meta?.interactionType === 'silent'
    } catch {
      return false
    }
  }
  return false
}

if (msalRelayResponse()) {
  document.title = 'Signing in…'
  document.getElementById('root')!.textContent = 'Signing in…'
  import('@azure/msal-browser/redirect-bridge')
    .then((m) => m.broadcastResponseToMainFrame())
    .catch(() => {
      document.getElementById('root')!.textContent = 'Sign-in could not finish. Close this window and try again.'
    })
} else {
  createRoot(document.getElementById('root')!).render(<App />)
}
