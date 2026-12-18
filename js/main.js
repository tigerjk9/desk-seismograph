import { boot } from './app.js';

boot();

if ('serviceWorker' in navigator && window.isSecureContext && !new URLSearchParams(location.search).has('nosw')) {
  // 새 판을 받아 두면(sw.js 참고): 아직 화면을 만지지 않았으면 바로 새 판으로 다시 열고,
  // 쓰던 중이면(누르기·키·스크롤) 건드리지 않고 다음에 열 때 넘어간다.
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  let touched = false;
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(type, () => { touched = true; }, { capture: true, once: true, passive: true });
  }
  let noted = false;
  let asked = false;
  const offer = (worker) => {
    if (!worker || !hadController) return;
    if (!touched) { asked = true; worker.postMessage('skip'); return; }
    if (noted) return;
    noted = true;
    const el = document.getElementById('toast');
    if (el) { el.textContent = '새 버전을 받아 두었어요. 다음에 열면 바뀌어요.'; el.hidden = false; setTimeout(() => { el.hidden = true; }, 4200); }
  };
  // 이 화면이 넘어가자고 했거나 아직 안 만졌을 때만 다시 연다(다른 탭이 넘긴 경우 쓰던 화면은 그대로)
  sw.addEventListener('controllerchange', () => { if (hadController && (asked || !touched)) location.reload(); });
  window.addEventListener('load', () => {
    sw.register('./sw.js').then((reg) => {
      offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
      });
    }).catch(() => { /* 오프라인 저장은 덤 — 실패해도 화면은 그대로 */ });
  });
}
