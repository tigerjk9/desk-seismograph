// 책상 지진계 서비스 워커: 앱 껍데기를 미리 담아 두고, 인터넷이 끊겨도 같은 화면을 연다.
// 고칠 때마다 VERSION을 올리면 옛 캐시를 지우고 새로 담는다. 모든 경로는 상대 경로(GitHub Pages 하위 경로에서도 동작).
const VERSION = 'dsm-2026-12-18-8';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/main.js',
  './js/app.js',
  './js/signal.js',
  './js/sensor.js',
  './js/drum.js',
  './js/sound.js',
  './js/store.js',
  './js/codec.js',
  './js/network.js',
  './js/overlay.js',
  './vendor/qrcode.mjs',
  './vendor/jsQR.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('dsm-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // 화면은 먼저 네트워크(새 판을 받으려고), 안 되면 담아 둔 index.html
    // 와이파이가 붙어 있어도 거의 안 되는 교실을 위해 3초 안에 답이 없으면 담아 둔 화면을 연다.
    const isApp = /\/(index\.html)?$/.test(url.pathname);
    const net = fetch(req).then((res) => {
      if (res.ok && isApp) { // 앱 화면의 정상 응답만 저장본으로 바꾼다(404·다른 문서로 덮지 않게)
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put('./index.html', copy)).catch(() => {});
      }
      return res;
    });
    const slow = new Promise((resolve) => setTimeout(resolve, 3000)).then(() => caches.match('./index.html'));
    event.respondWith(
      Promise.race([net, slow.then((hit) => hit || net)]).catch(() => caches.match('./index.html')),
    );
    return;
  }
  // 나머지도 네트워크 먼저(새 판 화면과 옛 스크립트가 섞이지 않게). 3초 안에 답이 없거나 끊기면 담아 둔 것.
  const net = fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  });
  const cached = () => caches.match(req, { ignoreSearch: true });
  const slow = new Promise((resolve) => setTimeout(resolve, 3000)).then(cached);
  event.respondWith(Promise.race([net, slow.then((hit) => hit || net)]).catch(() => cached().then((hit) => hit || Response.error())));
});
