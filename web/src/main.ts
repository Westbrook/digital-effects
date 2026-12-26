import '@en-reve/tokens/default.css';
import './styles/bridge-theme.css';
import './style.css';
import './en-reve';
import './components/td-tooltip';
import './components/td-app';

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      // Ignore registration failures (e.g., insecure HTTP LAN testing on iOS).
    });
  });
}
