// 책상 지진계 서비스 워커: 앱 파일을 한 판(VERSION)씩 통째로 담아 두고, 그 판으로 연다.
// - 화면과 스크립트·스타일을 모두 같은 판 캐시에서 꺼내므로 옛 판과 새 판이 한 화면에 섞이지 않는다.
// - 와이파이가 느리거나 끊겨도 기다리지 않고 바로 연다.
// - 새 판은 sw.js가 바뀌면(브라우저가 열 때마다 확인) 통째로 받아 두고 기다린다. 앱 창이 모두 닫혔거나 모두 가려졌을 때만
//   넘어간다. 켜 둔 채 재는 앱이라, 열려 있는 화면을 다시 열지 않는다.
// VERSION은 담는 파일들의 지문이다. 파일을 고치면 test/sw.test.mjs가 새 값을 알려 준다.
// 모든 경로는 상대 경로(GitHub Pages 하위 경로에서도 동작).
const VERSION = 'dsm-7260674c33';
const SHELL = [
  './index.html',
  './style.css',
  './fonts/SUITE-Variable.woff2',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/profile-caricature.jpg',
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
  // 같은 판 캐시가 이미 있으면(sw.js만 바뀐 경우) 그대로 쓴다. 없으면 브라우저 HTTP 캐시를 거치지 않고 새로 받는다.
  // 하나라도 못 받으면(오류·끊김) 이번에 만든 캐시만 지우고 설치하지 않는다 — 지금 쓰는 판은 그대로.
  event.waitUntil(
    caches.open(VERSION).then((c) => c.match('./index.html')).then((have) => have || caches.open(VERSION)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .catch((err) => caches.delete(VERSION).then(() => { throw err; }))),
  );
});

/** 이 판보다 먼저 만든 우리 캐시. 뒤에서 담고 있는 더 새 판은 건드리지 않는다. */
const olds = () => caches.keys().then((keys) => keys.slice(0, keys.indexOf(VERSION)).filter((k) => k.startsWith('dsm-')));

// 예전 서비스 워커(날짜로 이름 붙인 캐시)는 'skip'을 보낼 줄 모르고, 새 화면에 옛 스크립트를 내줄 수 있다.
// 그런 판에서 넘어올 때만 기다리지 않고 바로 넘어간다.
const LEGACY = /^dsm-\d{4}-\d{2}-\d{2}-\d+$/;
const legacyPresent = () => caches.keys().then((keys) => keys.some((k) => LEGACY.test(k)));

self.addEventListener('install', (event) => {
  event.waitUntil(legacyPresent().then((old) => old && self.skipWaiting()));
});

// 'go': 화면이 한동안 가려져 있다(main.js). 모든 창이 가려져 있을 때만 넘어간다.
// 'skip': 지난 판의 화면이 아직 만지지 않았을 때 보낸다. 창이 하나뿐일 때만 넘어간다.
self.addEventListener('message', (event) => {
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    const ok = event.data === 'go' ? wins.every((w) => w.visibilityState === 'hidden') : event.data === 'skip' && wins.length <= 1;
    return ok && self.skipWaiting();
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(olds().then((old) => Promise.all(old.map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const fromCache = (key) => caches.open(VERSION).then((c) => c.match(key, { ignoreSearch: true }));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    if (!/\/(index\.html)?$/.test(url.pathname)) return; // 앱 화면이 아닌 주소는 손대지 않는다
    event.respondWith(fromCache('./index.html').then((hit) => hit || fetch(req)));
    return;
  }
  // 담아 둔 파일은 같은 판에서, 담지 않은 파일(또는 캐시가 지워진 경우)은 네트워크에서
  event.respondWith(fromCache(req).then((hit) => hit || fetch(req)));
});
