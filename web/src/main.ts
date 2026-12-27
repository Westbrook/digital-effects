import '@en-reve/tokens/default.css';
import './styles/bridge-theme.css';
import './style.css';
import './en-reve';
import { BeforeInstallPromptEvent, rigStore } from './state/rig-store';

const remoteSession = new URLSearchParams(window.location.search).get('remote');

if (remoteSession) {
  void import('./components/td-remote-view').then(() => {
    const el = document.createElement('td-remote-view');
    el.sessionId = remoteSession;
    document.body.innerHTML = '';
    document.body.appendChild(el);
  });
} else {
  void import('./components/td-app');
}

// Capture native PWA install prompt (Chrome / Edge / Android) for our in-app Install button.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  rigStore.setInstallPromptEvent(event as BeforeInstallPromptEvent);
});

window.addEventListener('appinstalled', () => {
  rigStore.setInstallPromptEvent(null);
  rigStore.notify('Trombone DSP installed', 'success');
});

// Register service worker with explicit update detection and user-controlled reload.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    let reloading = false;
    const hadControllerAtLoad = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadControllerAtLoad || reloading) return;
      reloading = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          rigStore.registerWaitingWorker(reg.waiting);
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              rigStore.registerWaitingWorker(installing);
            }
          });
        });

        // Re-check for new deployments when the player returns to the tab.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            void reg.update().catch(() => {});
          }
        });
      })
      .catch(() => {
        // Ignore registration failures (e.g., insecure HTTP LAN testing on iOS).
      });
  });
}
