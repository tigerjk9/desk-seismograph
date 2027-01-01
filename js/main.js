import { boot, busy } from './app.js';

boot();

if ('serviceWorker' in navigator && window.isSecureContext && !new URLSearchParams(location.search).has('nosw')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => { /* 오프라인 저장은 덤. 실패해도 화면은 그대로 */ }));
  // 새 판이 기다리고 있으면, 이 창이 10초 넘게 가려져 있고 재던 것이 없을 때 넘어가게 한다(sw.js의 'go').
  // 열린 화면은 그대로 두고, 다음에 열 때 새 판이 보인다.
  let away = 0;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(away);
    if (document.hidden) away = setTimeout(() => busy() || navigator.serviceWorker.getRegistration().then((r) => r?.waiting?.postMessage('go')).catch(() => {}), 10000);
  });
}
