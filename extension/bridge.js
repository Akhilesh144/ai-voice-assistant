// J.A.R.V.I.S. Browser Control Bridge — Content script
// Securely relays messages between allowed web origins (localhost & Vercel) and background.js

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (event.origin !== window.location.origin) return;
  const msg = event.data;
  if (!msg || msg.source !== 'JARVIS_APP') return;

  if (msg.type === 'PING') {
    window.postMessage(
      { source: 'JARVIS_EXTENSION', type: 'PONG', version: '2.0.0', id: msg.id },
      window.location.origin
    );
    return;
  }

  chrome.runtime.sendMessage({ type: 'JARVIS_ACTION', action: msg.action }, (response) => {
    const err = chrome.runtime.lastError;
    window.postMessage(
      {
        source: 'JARVIS_EXTENSION',
        type: 'ACTION_RESULT',
        id: msg.id,
        result: err ? { ok: false, error: err.message } : response,
      },
      window.location.origin
    );
  });
});

function announce() {
  window.postMessage(
    { source: 'JARVIS_EXTENSION', type: 'READY', version: '2.0.0' },
    window.location.origin
  );
}
announce();
document.addEventListener('DOMContentLoaded', announce);
