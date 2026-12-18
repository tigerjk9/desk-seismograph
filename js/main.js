import { boot } from './app.js';

boot();

if ('serviceWorker' in navigator && window.isSecureContext && !new URLSearchParams(location.search).has('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* 오프라인 저장은 덤 — 실패해도 화면은 그대로 */ });
  });
}
