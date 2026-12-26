import '@en-reve/tokens/default.css';
import './styles/bridge-theme.css';
import './style.css';
import './en-reve';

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

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      // Ignore registration failures (e.g., insecure HTTP LAN testing on iOS).
    });
  });
}
