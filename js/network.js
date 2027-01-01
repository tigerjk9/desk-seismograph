// 관측망: 관측소 결과를 QR로 띄우고, 교사 화면에서 웹캠·사진으로 QR을 읽어 거리-흔들림 그래프를 그린다.
// 서버 없음. 웹캠 영상은 QR을 읽을 때만 켜고, 화면을 저장하지 않는다.
import qrcode from '../vendor/qrcode.mjs';
import { byDistance } from './signal.js';
import { SANS } from './drum.js';

export function renderQR(canvas, text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = 8, margin = 4;
  const size = (n + margin * 2) * cell;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#111';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
}

let jsqrPromise = null;
function loadJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!jsqrPromise) {
    jsqrPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/jsQR.js', import.meta.url).href;
      s.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error('jsQR 없음')));
      s.onerror = () => { jsqrPromise = null; reject(new Error('jsQR 불러오기 실패')); };
      document.head.appendChild(s);
    });
  }
  return jsqrPromise;
}

async function nativeDetector() {
  if (!('BarcodeDetector' in window)) return null;
  try {
    const formats = await window.BarcodeDetector.getSupportedFormats();
    if (!formats.includes('qr_code')) return null;
    return new window.BarcodeDetector({ formats: ['qr_code'] });
  } catch { return null; }
}

/** 캔버스(또는 그림)에서 QR 글자열 하나를 읽는다. 못 읽으면 null. */
async function decodeFromCanvas(canvas, detector) {
  if (detector) {
    try {
      const codes = await detector.detect(canvas);
      if (codes.length) return codes[0].rawValue;
    } catch { /* 아래 jsQR로 */ }
  }
  const jsQR = await loadJsQR();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
  return res ? res.data : null;
}

export async function decodeImageFile(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return decodeFromCanvas(c, await nativeDetector());
}

export class Scanner {
  constructor(video, onText) {
    this.video = video;
    this.onText = onText;
    this.stream = null;
    this.timer = 0;
    this.canvas = document.createElement('canvas');
  }
  get running() { return !!this.stream; }

  async start() {
    this.cancelled = false;
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } }, audio: false });
    if (this.cancelled) { stream.getTracks().forEach((t) => t.stop()); throw new Error('취소됨'); }
    this.stream = stream;
    stream.getTracks().forEach((t) => t.addEventListener('ended', () => this.onEnded?.()));
    this.video.srcObject = this.stream;
    this.video.hidden = false;
    await this.video.play().catch(() => {});
    this.detector = await nativeDetector();
    if (!this.detector) await loadJsQR();
    const loop = async () => {
      if (!this.stream) return;
      const v = this.video;
      if (v.videoWidth) {
        const k = Math.min(1, 960 / v.videoWidth);
        this.canvas.width = Math.round(v.videoWidth * k);
        this.canvas.height = Math.round(v.videoHeight * k);
        this.canvas.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0, this.canvas.width, this.canvas.height);
        const text = await decodeFromCanvas(this.canvas, this.detector).catch(() => null);
        if (text) this.onText(text);
      }
      this.timer = setTimeout(loop, 250);
    };
    loop();
  }

  stop() {
    this.cancelled = true;
    clearTimeout(this.timer);
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.hidden = true;
  }
}

/**
 * 점 옆에 이름 놓기: 다른 점과 이름에 겹치지 않고 제 점에 가장 가까운 첫 자리에 놓는다. 온 이름이 안 들어가면 줄이고, 그래도 안 되면 뺀다(표에는 다 있다).
 * @returns [{ text, x, y, w, h }] 왼쪽 위 모서리와 크기
 */
export function placeNames(dots, { x0, x1, y0, y1, dot, line, wide }) {
  const far = (r, d) => Math.hypot(Math.max(r.x - d.x, 0, d.x - r.x - r.w), Math.max(r.y - d.y, 0, d.y - r.y - r.h));
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const taken = dots.map((d) => ({ x: d.x - dot, y: d.y - dot, w: 2 * dot, h: 2 * dot })), out = [];
  for (const d of dots) {
    const short = [...d.name].length > 5 ? [`${[...d.name].slice(0, 4).join('')}…`] : [];
    const spots = [d.name, ...short].flatMap((text) => {
      const w = wide(text), right = d.x + dot + line / 9, left = d.x - dot - line / 9 - w, mid = d.x - w / 2;
      return [[right, -1], [left, -1], [right, -0.5], [left, -0.5], [right, 0], [left, 0], [mid, -1.45], [mid, 0.45]].map(([x, k]) => ({ text, x, y: d.y + k * line, w, h: line }));
    });
    const at = spots.find((r) => r.x >= x0 && r.x + r.w <= x1 && r.y >= y0 && r.y + r.h <= y1 && !taken.some((o) => hit(r, o)) && dots.every((o) => o === d || far(r, o) > far(r, d)));
    if (at) { taken.push(at); out.push(at); }
  }
  return out;
}

/** 거리(가로)-흔들림(세로) 점 그래프. 선은 이웃한 거리의 점(같은 거리는 평균)을 잇기만 한다. */
export function drawGraph(canvas, stations) {
  const dpr = window.devicePixelRatio || 1;
  const w = (canvas.width = Math.round(canvas.clientWidth * dpr));
  const h = (canvas.height = Math.round(canvas.clientHeight * dpr));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f3ead3';
  ctx.fillRect(0, 0, w, h);
  const L = 64 * dpr, R = 24 * dpr, T = 22 * dpr, B = 48 * dpr;
  const maxX = Math.max(4, ...stations.map((s) => s.distance)) * 1.1;
  const maxY = Math.max(0.2, ...stations.map((s) => s.peak)) * 1.15;
  const X = (x) => L + (x / maxX) * (w - L - R);
  const Y = (y) => h - B - (y / maxY) * (h - T - B);

  ctx.strokeStyle = 'rgba(80,60,35,0.2)';
  ctx.fillStyle = '#4a3b2a';
  ctx.lineWidth = 1;
  ctx.font = `${14 * dpr}px ${SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const stepX = niceStep(maxX / 6);
  for (let x = 0; x <= maxX + 1e-9; x += stepX) {
    ctx.beginPath(); ctx.moveTo(X(x), T); ctx.lineTo(X(x), h - B); ctx.stroke();
    ctx.fillText(fmt(x), X(x), h - B + 6 * dpr);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const stepY = niceStep(maxY / 5);
  for (let y = 0; y <= maxY + 1e-9; y += stepY) {
    ctx.beginPath(); ctx.moveTo(L, Y(y)); ctx.lineTo(w - R, Y(y)); ctx.stroke();
    ctx.fillText(fmt(y), L - 8 * dpr, Y(y));
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('지진에서 거리 (m)', (L + w - R) / 2, h - 4 * dpr);
  ctx.save();
  ctx.translate(14 * dpr, (T + h - B) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'middle';
  ctx.fillText('가장 큰 흔들림 (m/s²)', 0, 0);
  ctx.restore();

  ctx.strokeStyle = 'rgba(179,32,42,0.55)';
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  byDistance(stations).forEach((p) => ctx.lineTo(X(p.x), Y(p.y)));
  ctx.stroke();

  const dots = stations.map((s) => ({ name: s.name, x: X(s.distance), y: Y(s.peak) }));
  ctx.fillStyle = '#b3202a';
  for (const d of dots) { ctx.beginPath(); ctx.arc(d.x, d.y, 7 * dpr, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#2b2118';
  ctx.font = `bold ${14 * dpr}px ${SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const t of placeNames(dots, { x0: L, x1: w - 4 * dpr, y0: 2 * dpr, y1: h - B, dot: 7 * dpr, line: 18 * dpr, wide: (n) => ctx.measureText(n).width })) ctx.fillText(t.text, t.x, t.y + t.h / 2);
  if (!stations.length) {
    // 눈금 글자와 겹치지 않게 종이색 띠를 깔고 그 위에 쓴다
    const msg = '관측소 QR을 읽으면 여기에 점이 찍혀요';
    ctx.font = `${15 * dpr}px ${SANS}`;
    const cx = (L + w - R) / 2, cy = (T + h - B) / 2;
    const tw = Math.min(ctx.measureText(msg).width + 24 * dpr, w - L - R);
    ctx.fillStyle = '#f3ead3';
    ctx.fillRect(cx - tw / 2, cy - 16 * dpr, tw, 32 * dpr);
    ctx.fillStyle = '#6b5a43';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(msg, cx, cy, w - L - R - 8 * dpr);
  }
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}
function fmt(x) { return Math.abs(x) < 1 ? x.toFixed(2).replace(/0$/, '') : String(Math.round(x * 10) / 10); }
