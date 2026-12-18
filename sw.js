// 책상 지진계 서비스 워커: 앱 껍데기를 미리 담아 두고, 인터넷이 끊겨도 같은 화면을 연다.
// 고칠 때마다 VERSION을 올리면 옛 캐시를 지우고 새로 담는다. 모든 경로는 상대 경로(GitHub Pages 하위 경로에서도 동작).
const VERSION = 'dsm-2026-12-18-9';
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

// 이 판의 캐시에서만 찾고, 이 판의 캐시에만 넣는다(옛 서비스 워커가 지운 캐시를 되살리지 않게)
const fromCache = (req) => caches.open(VERSION).then((c) => c.match(req, { ignoreSearch: true }));
const store = (req, res) => caches.has(VERSION).then((ok) => ok && caches.open(VERSION).then((c) => c.put(req, res))).catch(() => {});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// 저장본으로 연 화면(느리거나 끊긴 교실 와이파이)은 그 화면의 스크립트·스타일도 저장본으로 바로 연다
const cachedClients = new Set();

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // 화면은 먼저 네트워크(새 판을 받으려고). 3초 안에 답이 없거나, 끊겼거나, 오류(학교 필터 차단 등)면 저장본.
    const isApp = /\/(index\.html)?$/.test(url.pathname);
    const shell = () => fromCache('./index.html');
    const net = fetch(req).then((res) => {
      if (res.ok && isApp) store('./index.html', res.clone()); // 앱 화면의 정상 응답만 저장본으로
      if (!res.ok && isApp) return shell().then((hit) => (hit ? { res: hit, cached: true } : { res, cached: false }));
      return { res, cached: false };
    });
    const slow = wait(3000).then(shell).then((hit) => (hit ? { res: hit, cached: true } : net));
    event.respondWith(
      Promise.race([net, slow])
        .catch(() => shell().then((hit) => ({ res: hit || Response.error(), cached: !!hit })))
        .then(({ res, cached }) => {
          if (cached && event.resultingClientId) cachedClients.add(event.resultingClientId);
          return res;
        }),
    );
    return;
  }

  if (cachedClients.has(event.clientId)) {
    event.respondWith(fromCache(req).then((hit) => hit || fetch(req)));
    return;
  }
  // 네트워크로 연 화면은 스크립트·스타일도 네트워크 먼저(새 판 화면과 옛 스크립트가 섞이지 않게).
  // 1.5초 안에 답이 없거나, 끊겼거나, 오류면 저장본.
  const net = fetch(req).then((res) => {
    if (res.ok) { store(req, res.clone()); return res; }
    return fromCache(req).then((hit) => hit || res);
  });
  const slow = wait(1500).then(() => fromCache(req)).then((hit) => hit || net);
  event.respondWith(Promise.race([net, slow]).catch(() => fromCache(req).then((hit) => hit || Response.error())));
});
