// 책상 지진계 서비스 워커: 앱 파일을 한 판(VERSION)씩 통째로 담아 두고, 그 판으로 연다.
// - 화면과 스크립트·스타일을 모두 같은 판 캐시에서 꺼내므로 옛 판과 새 판이 한 화면에 섞이지 않는다.
// - 와이파이가 느리거나 끊겨도 기다리지 않고 바로 연다.
// - 새 판은 sw.js가 바뀌면(브라우저가 열 때마다 확인) 통째로 받아 두고 기다린다. 화면을 아직 안 만졌으면
//   main.js가 'skip'을 보내 바로 넘어가고, 쓰던 중이면 다음에 열 때 넘어간다(쓰는 동안 옛 판을 그대로 둔다).
// VERSION은 담는 파일들의 지문이다. 파일을 고치면 test/sw.test.mjs가 새 값을 알려 준다.
// 모든 경로는 상대 경로(GitHub Pages 하위 경로에서도 동작).
const VERSION = 'dsm-5014b54aba';
const SHELL = [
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
  // 같은 판 캐시가 이미 있으면(sw.js만 바뀐 경우) 그대로 쓴다. 없으면 브라우저 HTTP 캐시를 거치지 않고 새로 받는다.
  // 하나라도 못 받으면(오류·끊김) 이번에 만든 캐시만 지우고 설치하지 않는다 — 지금 쓰는 판은 그대로.
  event.waitUntil(
    caches.open(VERSION).then((c) => c.match('./index.html')).then((have) => have || caches.open(VERSION)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .catch((err) => caches.delete(VERSION).then(() => { throw err; }))),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('dsm-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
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
