import { boot } from './app.js';

boot();

if ('serviceWorker' in navigator && window.isSecureContext && !new URLSearchParams(location.search).has('nosw')) {
  // 새 판으로 넘어가면: 아직 아무것도 안 눌렀으면 바로 새 판으로 다시 열고, 쓰던 중이면 다음에 열 때 바뀐다.
  const hadController = !!navigator.serviceWorker.controller;
  let touched = false;
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, () => { touched = true; }, { capture: true, once: true });
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // 처음 설치: 지금 화면과 같은 판
    if (!touched) { location.reload(); return; }
    const el = document.getElementById('toast');
    if (el) { el.textContent = '새 판을 받아 두었어요. 다음에 열면 바뀌어요.'; el.hidden = false; setTimeout(() => { el.hidden = true; }, 4200); }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* 오프라인 저장은 덤 — 실패해도 화면은 그대로 */ });
  });
}
