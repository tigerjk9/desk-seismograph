// 책상 지진계 — 화면 묶기. 센서(또는 연습 흉내) → 기록 → 종이 드럼·소리·사건 찾기 → 견주기·관측망.
import { calibrate, excess, feel, QuakeDetector, linearFit, trendSentence } from './signal.js';
import { DeviceSource, PracticeSource } from './sensor.js';
import { drawDrum, drawMini, drawOverlay, clock } from './drum.js';
import { sampleTrace, TRACE_DT, PRE_ROLL, traceDt, alignShift, stats, compareSentence, cardLabel, cardTitle, defaultPair, pairWarning, groupStats } from './overlay.js';
import { Sound } from './sound.js';
import { store, upsertStation } from './store.js';
import { encodeStation, decodeStation } from './codec.js';
import { renderQR, decodeImageFile, Scanner, drawGraph } from './network.js';

const $ = (id) => document.getElementById(id);
const nowSec = () => performance.now() / 1000;
const MAX_SAMPLES = 60 * 60 * 10; // 약 10분(60Hz)
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const state = {
  mode: null, // 'sensor' | 'practice'
  source: null,
  ts: [], vs: [],
  splats: [], stamps: [],
  noise: { mean: 0, sd: 0, threshold: 0.05 },
  calibrating: null, // { until, mags }
  paused: false, pausedAt: 0, rewind: 0,
  sessionMax: 0, recent: [], // 최근 0.3초 흔들림
  lastTick: 0,
  current: null, // 방금 지진 카드 id('무엇을 했나요?'를 여기에 붙인다)
  lastWhat: '', lastWhatAt: 0, // 같은 방법으로 여러 번 재므로 3분 안의 다음 카드에는 앞에 고른 방법을 붙인다
  station: null, // { start, peak, duration }
  delayBuf: [], // 가장 큰 흔들림·관측소 값은 0.25초 늦게 반영(손 닿기 직전 떨림을 뺄 수 있게)
  touches: [], // 센서 모드에서 사람이 기기를 만진 시각(초)
  wakeLock: null,
  wallOffset: Date.now() / 1000 - nowSec(),
};
// 센서 모드에서 화면을 누르거나 글자를 치면 그 손 떨림이 가속도계에 잡힌다.
// 만지기 0.2초 전 ~ 1초 뒤 표본은 지진 찾기·관측소 값에서 뺀다.
const TOUCH_BEFORE = 0.2, TOUCH_AFTER = 1.0;
function nearTouch(t) { return state.touches.some((tt) => t >= tt - TOUCH_BEFORE && t <= tt + TOUCH_AFTER); }
function markTouch() {
  if (state.mode !== 'sensor') return;
  const t = nowSec();
  state.touches.push(t);
  while (state.touches.length && state.touches[0] < t - 30) state.touches.shift();
}
window.addEventListener('pointerdown', markTouch, true);
window.addEventListener('keydown', markTouch, true);
window.addEventListener('input', markTouch, true);
const detector = new QuakeDetector();
const sound = new Sound();
let scanner = null;

// ---------- 공통 ----------
function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), ms);
}
const f2 = (x) => (x >= 10 ? x.toFixed(1) : x.toFixed(2));

// ---------- 탭 ----------
const tabs = ['drum', 'compare', 'overlay', 'network'];
function showTab(name, focus = false) {
  for (const t of tabs) {
    const btn = $(`tab-${t}`);
    const on = t === name;
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    $(`view-${t}`).hidden = !on;
    if (on && focus) btn.focus();
  }
  if (name === 'compare') renderCards();
  if (name === 'overlay') renderOverlay();
  if (name === 'network') renderStations();
  if (name !== 'network' && scanner) stopCam();
  resizeDrum();
}
for (const t of tabs) $(`tab-${t}`).addEventListener('click', () => showTab(t));
for (const b of document.querySelectorAll('.go-drum')) b.addEventListener('click', () => showTab('drum', true));
$('tab-drum').parentElement.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const cur = tabs.findIndex((t) => $(`tab-${t}`).getAttribute('aria-selected') === 'true');
  const next = (cur + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  showTab(tabs[next], true);
  e.preventDefault();
});

// ---------- 창(시작·고요 맞추기)이 떠 있는 동안 뒤 화면은 잠근다 ----------
function syncOverlays() {
  const open = !$('start').hidden || !$('calib').hidden;
  for (const el of document.querySelectorAll('header.top, main')) el.inert = open;
}

// ---------- 화면 꺼짐 막기 ----------
// '손대지 않고' 재야 하므로 기기가 스스로 잠들면 기록이 멈춘다. 되는 브라우저에서는 Wake Lock을 건다.
async function keepAwake() {
  if (!('wakeLock' in navigator)) { showWakeNote(); return; }
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    $('wake-note').hidden = true;
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
  } catch { showWakeNote(); }
}
function showWakeNote() { $('wake-note').hidden = false; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    state.wallOffset = Date.now() / 1000 - nowSec(); // 잠들었다 깨면 시계를 다시 맞춘다
    if (state.mode && !state.wakeLock) keepAwake();
  } else if (scanner) {
    stopCam();
  }
});

// ---------- 시작 ----------
if (!window.isSecureContext) {
  $('start-note').textContent = '움직임 센서는 https 주소에서만 켜져요. 이 주소에서는 연습 모드만 쓸 수 있어요.';
}

$('start-sensor').addEventListener('click', async () => {
  sound.ensure();
  if (!DeviceSource.supported()) { startPractice('이 브라우저에는 움직임 센서가 없어요. 연습 모드로 시작할게요.'); return; }
  const src = new DeviceSource(onSample);
  const ok = await src.requestPermission();
  if (!ok) { startPractice('센서 사용을 허락받지 못했어요. 연습 모드로 시작할게요.'); return; }
  setMode('sensor', src);
  if (!store.soundChosen()) applySound(false);
  src.start();
  keepAwake();
  setTimeout(() => {
    if (state.mode === 'sensor' && src.count < 5) {
      src.stop();
      startPractice('이 기기에서는 센서 값이 들어오지 않아요. 연습 모드로 바꿀게요.');
    }
  }, 1500);
  $('start').hidden = true;
  syncOverlays();
  startCalibration();
});

$('start-practice').addEventListener('click', () => { sound.ensure(); startPractice(); });

function startPractice(msg) {
  if (state.source) state.source.stop();
  state.calibrating = null;
  $('calib').hidden = true;
  if (!store.soundChosen()) applySound(true);
  const src = new PracticeSource(onSample);
  setMode('practice', src);
  src.start();
  keepAwake();
  $('start').hidden = true;
  syncOverlays();
  if (msg) toast(msg, 4200);
  state.noise = { ...PRACTICE_NOISE };
  detector.setNoise(state.noise);
}
// 연습 흉내의 바닥 잡음(±0.006 m/s² 고른 분포)을 고요 맞추기로 잰 값
const PRACTICE_NOISE = { mean: 0.003, sd: 0.0022, threshold: 0.033, samples: 0, disturbed: false };

function setMode(mode, src) {
  state.mode = mode;
  state.source = src;
  const b = $('mode-badge');
  b.hidden = false;
  b.textContent = mode === 'sensor' ? '센서로 기록 중' : '연습 모드(흉내)';
  $('practice-tools').hidden = mode !== 'practice';
  const empty = $('drum-empty');
  empty.textContent = mode === 'practice' ? '드럼을 누르면 쿵, 누른 채 끌면 드르륵. Space 키도 돼요.' : '책을 한 뼘 높이에서 책상에 떨어뜨려 보세요.';
  empty.hidden = state.stamps.length > 0;
  drumCanvas.classList.toggle('practice', mode === 'practice');
}

// ---------- 고요 맞추기 ----------
function startCalibration() {
  state.calibrating = { until: nowSec() + 3, mags: [] };
  $('calib').hidden = false;
  syncOverlays();
  $('calib-count').textContent = '3';
  const timer = setInterval(() => {
    const c = state.calibrating;
    if (!c) { clearInterval(timer); return; }
    const left = Math.ceil(c.until - nowSec());
    $('calib-count').textContent = String(Math.max(left, 0));
    if (left <= 0) {
      clearInterval(timer);
      state.noise = calibrate(c.mags);
      detector.setNoise(state.noise);
      state.calibrating = null;
      $('calib').hidden = true;
      syncOverlays();
      toast(state.noise.disturbed
        ? "맞추는 동안 흔들림이 있었어요. 값이 이상하면 '고요 다시 맞추기'를 눌러 주세요."
        : '준비됐어요. 이제 지진을 만들어 보세요.', state.noise.disturbed ? 4200 : 2600);
    }
  }, 200);
}
$('calib-btn').addEventListener('click', () => { if (state.source) startCalibration(); });

// ---------- 표본 받기 ----------
function onSample({ t, v, mag }) {
  if (state.calibrating) { state.calibrating.mags.push(mag); }
  if (state.paused) return;
  state.ts.push(t);
  state.vs.push(v);
  if (state.ts.length > MAX_SAMPLES + 3000) {
    state.ts.splice(0, 3000);
    state.vs.splice(0, 3000);
    const t0 = state.ts[0];
    state.splats = state.splats.filter((s) => s.t >= t0);
    state.stamps = state.stamps.filter((s) => s.peakAt >= t0 - 5);
  }
  if (state.calibrating) return;

  const ex = excess(mag, state.noise);
  state.recent.push({ t, ex });
  while (state.recent.length && state.recent[0].t < t - 0.3) state.recent.shift();
  const touching = state.mode === 'sensor' && nearTouch(t);
  // 터치 신호는 손 떨림보다 늦게 올 수 있어, 표본을 0.25초 묵혔다가 그때도 손 닿음 근처가 아니면 반영한다
  state.delayBuf.push({ t, ex });
  while (state.delayBuf.length && state.delayBuf[0].t < t - 0.25) {
    const s0 = state.delayBuf.shift();
    if (state.mode === 'sensor' && nearTouch(s0.t)) continue;
    if (s0.ex > state.sessionMax) state.sessionMax = s0.ex;
    if (state.station && s0.t >= state.station.start) state.station.peak = Math.max(state.station.peak, s0.ex);
  }

  // 잉크 번짐: 큰 흔들림일 때 가끔 점이 튄다
  if (!reduceMotion && ex > Math.max(0.6, state.noise.threshold * 3) && Math.random() < 0.12) {
    state.splats.push({ t, v, dx: (Math.random() - 0.5) * 10, dy: (Math.random() - 0.5) * 26, r: 0.8 + Math.random() * 2.4 });
  }

  const ev = detector.push(t, touching ? 0 : mag);
  if (ev) {
    // 사람이 기기를 만지면서 시작된 흔들림은 지진으로 치지 않는다
    if (state.mode === 'sensor' && state.touches.some((tt) => Math.abs(tt - ev.start) <= 0.3)) {
      toast('기기를 만진 떨림은 지진에서 뺐어요. 잴 때는 기기에서 손을 떼 주세요.');
      return;
    }
    onQuake(ev);
  }
}

function onQuake(ev) {
  const fe = feel(ev.peak);
  const cards = store.cards();
  const no = cards.reduce((m, c) => Math.max(m, Number(c.no) || 0), 0) + 1;
  const card = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    no, name: `${no}번째 지진`, what: nowSec() - state.lastWhatAt < CARRY_SEC ? state.lastWhat : '',
    peak: Math.round(ev.peak * 1000) / 1000,
    level: fe.level,
    duration: Math.round(ev.duration * 100) / 100,
    at: Math.round((ev.peakAt + state.wallOffset) * 1000),
    trace: traceFor(ev),
    dt: TRACE_DT,
    place: $('quake-place').value,
  };
  state.stamps.push({ ...ev, level: fe.level, label: fe.label, name: card.what || card.name, cardId: card.id });
  if (state.station) state.station.duration = Math.max(state.station.duration, ev.duration);
  cards.push(card);
  store.saveCards(cards); // 저장이 막히면 store.onFail이 한 번 알린다
  state.current = card.id;
  updateCount();
  $('drum-empty').hidden = true;
  $('last-val').textContent = `규모 느낌 ${fe.level}`;
  $('last-sub').textContent = `${f2(ev.peak)} m/s² · ${ev.duration.toFixed(1)}초`;
  flash(fe);
  $('quake-no').textContent = card.name;
  $('quake-feel').textContent = `규모 느낌 ${fe.level}`;
  $('quake-facts').textContent = `${ev.duration.toFixed(1)}초 동안, 가장 세게 ${f2(ev.peak)} m/s²로 흔들렸어요.`;
  $('quake-inherit').hidden = !card.what;
  if (card.what) state.lastWhatAt = nowSec();
  syncChips(card.what);
  $('sr-live').textContent = `${card.name}, 규모 느낌 ${fe.level}, ${fe.label}`;
  showPanel(true);
}

function showPanel(on) {
  $('quake-panel').hidden = !on;
  $('drum-row').classList.toggle('with-panel', on);
  requestAnimationFrame(resizeDrum);
}

/** 드럼 위에 '규모 느낌' 도장을 크게 잠깐 띄운다(교실 화면에서 가장 신나는 순간). */
function flash(fe) {
  const el = $('flash');
  $('flash-level').textContent = `규모 느낌 ${fe.level}`;
  $('flash-label').textContent = fe.label;
  el.hidden = false;
  el.classList.remove('pop');
  void el.offsetWidth; // 애니메이션 다시 시작
  el.classList.add('pop');
  clearTimeout(flash.t);
  flash.t = setTimeout(() => (el.hidden = true), 2600);
}

/** 카드용 떨림: 지진 시작 0.3초 전 ~ 끝 0.5초 뒤를 0.02초 칸으로(겹쳐 보기에서 같은 시간 눈금으로 쓴다). */
function traceFor(ev) {
  return sampleTrace(state.ts, state.vs, ev.start - PRE_ROLL, ev.end + 0.5, TRACE_DT);
}

// ---------- 방금 지진: 무엇을 했나요? ----------
const CHIPS = ['책 떨어뜨리기', '공 떨어뜨리기', '의자 끌기', '문 닫기', '걸어가기'];
const CARRY_SEC = 180;
const chipBox = $('quake-chips');
for (const label of CHIPS) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'chip'; b.textContent = label;
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', () => {
    const pressed = b.getAttribute('aria-pressed') === 'true';
    // 앞 지진에서 이어받아 눌려 있는 칩을 누르면 '맞아요'로 확정한다(지우지 않음)
    setWhat(pressed && $('quake-inherit').hidden ? '' : label);
  });
  chipBox.append(b);
}
function syncChips(what, fromInput = false) {
  for (const b of chipBox.querySelectorAll('.chip')) b.setAttribute('aria-pressed', String(b.textContent === what));
  if (!fromInput) $('quake-what').value = CHIPS.includes(what) ? '' : what;
}
function setWhat(what, fromInput = false) {
  const cards = store.cards();
  const c = cards.find((x) => x.id === state.current);
  if (!c) return;
  c.what = what;
  store.saveCards(cards);
  state.lastWhat = what;
  state.lastWhatAt = nowSec();
  $('quake-inherit').hidden = true;
  const st = state.stamps.find((x) => x.cardId === c.id);
  if (st) st.name = what || c.name;
  syncChips(what, fromInput);
}
$('quake-what').addEventListener('input', (e) => setWhat(e.target.value.trim(), true));
$('quake-drop').addEventListener('click', () => {
  const id = state.current;
  store.saveCards(store.cards().filter((x) => x.id !== id));
  state.stamps = state.stamps.filter((x) => x.cardId !== id);
  state.current = null;
  showPanel(false);
  updateCount();
  toast('이 지진은 카드에서 뺐어요.');
});

// ---------- 연습 모드 조작 ----------
function thump() { if (state.mode === 'practice' && !state.paused) state.source.thump(1); }
$('thump-btn').addEventListener('click', thump);
const drumCanvas = $('drum');
let lastPointer = null;
drumCanvas.addEventListener('pointerdown', (e) => { lastPointer = { x: e.clientX, y: e.clientY, t: e.timeStamp }; thump(); });
drumCanvas.addEventListener('pointermove', (e) => {
  if (!lastPointer || !e.buttons || state.mode !== 'practice') return;
  const d = Math.hypot(e.clientX - lastPointer.x, e.clientY - lastPointer.y);
  const dt = Math.max(1, e.timeStamp - lastPointer.t);
  state.source.shake(Math.min(0.5, (d / dt) * 0.08));
  lastPointer = { x: e.clientX, y: e.clientY, t: e.timeStamp };
});
window.addEventListener('pointerup', () => (lastPointer = null));
window.addEventListener('pointercancel', () => (lastPointer = null));
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || state.mode !== 'practice') return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY') return;
  if ($('view-drum').hidden) return;
  e.preventDefault();
  thump();
});
$('mic-btn').addEventListener('click', async () => {
  const btn = $('mic-btn');
  if (state.source?.mic) {
    state.source.stopMic();
    btn.setAttribute('aria-pressed', 'false');
    return;
  }
  const ok = await state.source?.startMic();
  btn.setAttribute('aria-pressed', String(!!ok));
  toast(ok ? '소리 크기만 흔들림으로 바꿔요. 녹음은 하지 않아요.' : '마이크를 켜지 못했어요. 드럼을 누르거나 끌어 보세요.', 3600);
});

// ---------- 멈춤·되감기·감도·소리·그림 ----------
$('pause-btn').addEventListener('click', () => {
  state.paused = !state.paused;
  const btn = $('pause-btn');
  btn.setAttribute('aria-pressed', String(state.paused));
  btn.textContent = state.paused ? '기록 이어서' : '기록 멈춤';
  $('rewind-wrap').hidden = !state.paused;
  if (state.paused) {
    state.pausedAt = nowSec();
    state.rewind = 0;
    const span = state.ts.length ? Math.max(0, state.pausedAt - state.ts[0] - windowSec() * 0.5) : 0;
    const r = $('rewind');
    r.max = String(Math.floor(span * 10) / 10);
    r.value = '0';
    $('rewind-out').textContent = '지금';
  } else {
    detector.active = null; // 멈춘 틈을 한 사건으로 잇지 않는다
  }
});
$('rewind').addEventListener('input', (e) => {
  state.rewind = Number(e.target.value);
  $('rewind-out').textContent = state.rewind ? `${state.rewind.toFixed(1)}초 전` : '지금';
});

const soundBtn = $('sound-btn');
function applySound(on) {
  sound.setOn(on);
  soundBtn.setAttribute('aria-pressed', String(on));
  soundBtn.textContent = on ? '소리 켬' : '소리 끔';
}
applySound(store.sound());
soundBtn.addEventListener('click', () => {
  sound.ensure();
  const on = soundBtn.getAttribute('aria-pressed') !== 'true';
  applySound(on);
  store.saveSound(on);
});

$('png-btn').addEventListener('click', () => {
  if (!state.ts.length) { toast('아직 기록이 없어요.'); return; }
  const w = 1800, h = 720, head = 70;
  const c = document.createElement('canvas');
  c.width = w; c.height = h + head;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0e3b3f';
  ctx.fillRect(0, 0, w, head);
  ctx.fillStyle = '#f4efe2';
  ctx.font = 'bold 30px "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif';
  ctx.textBaseline = 'middle';
  const end = viewEnd();
  const d = new Date((end + state.wallOffset) * 1000);
  ctx.fillText(`책상 지진계 기록 · ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${clock(d.getTime())}`, 24, head / 2);
  ctx.save();
  ctx.translate(0, head);
  drawDrum(ctx, { ...drumOpts(w, h, 1, end), pen: false, rewinding: false, windowSec: Math.max(10, windowSec()) });
  ctx.restore();
  const a = document.createElement('a');
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${clock(d.getTime()).replace(/:/g, '')}`;
  a.download = `책상지진계-${stamp}.png`;
  a.href = c.toDataURL('image/png');
  a.click();
  toast('기록 그림을 내려받았어요.');
});

// ---------- 드럼 그리기 ----------
let drumSize = { w: 0, h: 0, dpr: 1, cssW: 0 };
function resizeDrum() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = drumCanvas.getBoundingClientRect();
  if (!r.width) return;
  drumSize = { w: Math.round(r.width * dpr), h: Math.round(r.height * dpr), dpr, cssW: r.width };
  drumCanvas.width = drumSize.w;
  drumCanvas.height = drumSize.h;
}
window.addEventListener('resize', resizeDrum);
// 크게 보기: 교실 화면에 드럼·숫자만 크게(되는 브라우저는 전체 화면)
function setBig(on) {
  document.body.classList.toggle('big-mode', on);
  $('big-btn').textContent = on ? '크게 보기 끄기' : '크게 보기';
  requestAnimationFrame(resizeDrum);
}
$('big-btn').addEventListener('click', async () => {
  const on = !document.body.classList.contains('big-mode');
  setBig(on);
  try {
    if (on && document.documentElement.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen();
    if (!on && document.fullscreenElement) await document.exitFullscreen();
  } catch { /* 전체 화면을 막은 브라우저: 크게 보기만 */ }
});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.body.classList.contains('big-mode')) setBig(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('big-mode')) setBig(false); });
/** 프로젝터처럼 넓은 화면에서는 드럼 글자를 키운다(교실 뒤에서도 읽히게). */
function fontScale() { return document.body.classList.contains('big-mode') ? 2 : drumSize.cssW >= 1100 ? 1.5 : 1; }
function windowSec() { return Math.max(5, Math.min(12, (drumSize.cssW || 800) / 110)); }
function viewEnd() { return state.paused ? state.pausedAt - state.rewind : nowSec(); }
function drumOpts(w, h, dpr, end) {
  const g = $('gain').value;
  return {
    w, h, dpr, ts: state.ts, vs: state.vs, viewEnd: end, windowSec: windowSec(), gain: g === 'auto' ? 'auto' : Number(g),
    wallOffset: state.wallOffset, stamps: state.stamps, splats: state.splats, threshold: state.noise.threshold,
    fontScale: fontScale(),
  };
}

function frame() {
  if (!$('view-drum').hidden && drumSize.w) {
    const ctx = drumCanvas.getContext('2d');
    drawDrum(ctx, { ...drumOpts(drumSize.w, drumSize.h, drumSize.dpr, viewEnd()), pen: true, rewinding: state.paused });
  }
  const t = nowSec();
  const nowEx = state.recent.length ? Math.max(...state.recent.map((r) => r.ex)) : 0;
  if (!frame.lastUi || t - frame.lastUi > 0.1) {
    frame.lastUi = t;
    $('now-val').textContent = f2(state.paused ? 0 : nowEx);
    $('max-val').textContent = f2(state.sessionMax);
    if (state.station) {
      const sec = Math.floor(t - state.station.start);
      $('st-live').textContent = `측정 중 ${sec}초째 · 가장 큰 흔들림 ${f2(state.station.peak)}`;
    }
  }
  if (state.mode && !state.calibrating) {
    const quiet = state.paused || nowEx <= state.noise.threshold - state.noise.mean;
    sound.level(state.paused ? 0 : nowEx);
    if (quiet && Math.floor(t) !== state.lastTick) { state.lastTick = Math.floor(t); sound.tick(); }
  }
  requestAnimationFrame(frame);
}

// ---------- 견주기 ----------
function updateCount() {
  const n = store.cards().length;
  const el = $('card-count');
  el.hidden = n === 0;
  el.textContent = String(n);
}

function renderCards() {
  const cards = store.cards().slice().sort((a, b) => b.peak - a.peak);
  const box = $('cards');
  box.replaceChildren();
  $('cards-empty').hidden = cards.length > 0;
  cards.forEach((c, i) => {
    const el = document.createElement('article');
    el.className = `card${i === 0 ? ' card--first' : ''}`;
    const h = document.createElement('h3'); h.textContent = c.no ? (c.what || c.name) : c.name;
    const rank = document.createElement('span'); rank.className = 'rank'; rank.textContent = `${i + 1}위`;
    const what = document.createElement('p'); what.className = 'what'; what.textContent = c.no ? (c.what ? c.name : '') : (c.what || '');
    const place = document.createElement('span'); place.className = 'place'; place.textContent = c.place || '';
    place.hidden = !c.place;
    const mini = document.createElement('canvas'); mini.className = 'mini'; mini.setAttribute('aria-hidden', 'true');
    const facts = document.createElement('div'); facts.className = 'facts';
    facts.textContent = `${f2(c.peak)} m/s² · ${Number(c.duration).toFixed(1)}초`;
    const seal = document.createElement('span'); seal.className = 'seal'; seal.textContent = `규모 느낌 ${c.level}`;
    const del = document.createElement('button'); del.className = 'del'; del.textContent = '지우기';
    del.setAttribute('aria-label', `${cardTitle(c)} 카드 지우기`);
    del.addEventListener('click', () => {
      store.saveCards(store.cards().filter((x) => x.id !== c.id));
      state.stamps = state.stamps.filter((x) => x.cardId !== c.id);
      if (state.current === c.id) { state.current = null; showPanel(false); }
      renderCards(); updateCount();
    });
    el.append(rank, h, place, what, mini, facts, seal, del);
    box.append(el);
    requestAnimationFrame(() => drawMini(mini, c.trace));
  });
  renderVerdict(cards);
  const groups = groupStats(cards);
  $('groups').hidden = !groups.length;
  $('group-rows').replaceChildren(...groups.map((g) => {
    const tr = document.createElement('tr');
    [`${g.what}${g.place ? ` · ${g.place}` : ''}`, `${g.n}번`, f2(g.mean), `${f2(g.min)} ~ ${f2(g.max)}`].forEach((v) => {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    });
    return tr;
  }));
}

function renderVerdict(sorted = store.cards().slice().sort((a, b) => b.peak - a.peak)) {
  const pred = $('predict').value.trim();
  const v = $('verdict');
  if (!sorted.length) { v.textContent = pred ? `예측: ${pred}. 이제 지진을 만들어 확인해 봐요.` : ''; return; }
  const top = sorted[0];
  const topLabel = top.what || top.name;
  if (!pred) { v.textContent = `지금까지 가장 큰 지진: ${topLabel} (${f2(top.peak)} m/s²)`; return; }
  v.textContent = `예측: ${pred} → 실제로 가장 큰 지진: ${topLabel} (${f2(top.peak)} m/s²)`;
}
$('predict').value = store.predict();
$('predict').addEventListener('input', (e) => { store.savePredict(e.target.value); renderVerdict(); });
$('cards-clear').addEventListener('click', () => {
  if (!store.cards().length) return;
  if (!confirm('견주기 카드를 모두 지울까요? 되돌릴 수 없어요.')) return;
  store.saveCards([]);
  state.stamps = []; state.current = null; state.lastWhat = ''; showPanel(false);
  renderCards(); updateCount();
});

// ---------- 겹쳐 보기 ----------
const OV = { a: '#b3202a', b: '#1f4e9c' };
const ovPicked = { a: null, b: null }; // 사람이 고른 카드 id(칸마다 따로, 지워졌으면 그 칸만 기본값)
function ovName(c) { return c.place && c.place !== '그 밖' ? c.place : c.name; }
function ovSeries(cards) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const A = byId.get($('ov-a').value), B = byId.get($('ov-b').value);
  const mode = document.querySelector('input[name="ov-align"]:checked')?.value || 'peak';
  const mk = (card, color, tag) => card && { card, dt: traceDt(card), shift: alignShift(card, mode), color, label: `${tag}: ${cardTitle(card)}${card.place ? ` (${card.place})` : ''}` };
  return { A, B, series: [mk(A, OV.a, 'A'), B && B !== A ? mk(B, OV.b, 'B') : null] };
}
function renderOverlay() {
  const cards = store.cards();
  const enough = cards.length >= 2;
  $('ov-empty').hidden = enough;
  $('ov-tools').hidden = !enough;
  const has = (id) => id && cards.some((c) => c.id === id);
  const [da, db] = defaultPair(cards);
  const pick = { a: has(ovPicked.a) ? ovPicked.a : null, b: has(ovPicked.b) ? ovPicked.b : null };
  // 빈 칸은 기본값으로, 기본값이 다른 칸과 같으면 다른 칸을 뺀 가장 최근 카드로
  const recentExcept = (id) => cards.slice().sort((x, y) => y.at - x.at).find((c) => c.id !== id)?.id ?? null;
  if (!pick.a) pick.a = da && da !== pick.b ? da : recentExcept(pick.b);
  if (!pick.b) pick.b = db && db !== pick.a ? db : recentExcept(pick.a);
  for (const k of ['a', 'b']) {
    const sel = $(`ov-${k}`);
    sel.replaceChildren(...cards.slice().sort((x, y) => y.at - x.at).map((c) => {
      const o = document.createElement('option'); o.value = c.id; o.textContent = cardLabel(c); return o;
    }));
    if (pick[k]) sel.value = pick[k];
  }
  drawOv();
}
function drawOv() {
  const cards = store.cards();
  const { A, B, series } = ovSeries(cards);
  const cv = $('ov-canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = cv.getBoundingClientRect();
  if (r.width) {
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    drawOverlay(cv.getContext('2d'), { w: cv.width, h: cv.height, dpr, series });
  }
  const rows = $('ov-rows');
  rows.replaceChildren();
  for (const [tag, c] of [['A', A], ['B', B && B !== A ? B : null]]) {
    if (!c) continue;
    const s = stats(c);
    const tr = document.createElement('tr');
    [`${tag} ${ovName(c)}`, f2(s.peak), s.duration.toFixed(1)].forEach((v) => {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    });
    rows.append(tr);
  }
  $('ov-sentence').textContent = A && B && A !== B
    ? compareSentence(A, B, ovName(A) === ovName(B) ? 'A' : ovName(A), ovName(A) === ovName(B) ? 'B' : ovName(B))
    : A ? 'B에 다른 카드를 골라 주세요.' : '';
  const warn = A && B && A !== B ? pairWarning(A, B) : '';
  $('ov-warn').textContent = warn;
  $('ov-warn').hidden = !warn;
  drawRealMine(A);
}
for (const k of ['a', 'b']) $(`ov-${k}`).addEventListener('change', (e) => { ovPicked[k] = e.target.value; drawOv(); });
document.querySelectorAll('input[name="ov-align"]').forEach((r) => r.addEventListener('change', drawOv));
window.addEventListener('resize', () => { if (!$('view-overlay').hidden) drawOv(); });

$('ov-png').addEventListener('click', () => {
  const { A, B, series } = ovSeries(store.cards());
  if (!A) { toast('견줄 카드가 없어요.'); return; }
  const w = 1600, h = 640;
  const FOOT_FONT = 'bold 26px "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif';
  const c = document.createElement('canvas');
  // 아래 띠 문장은 폭을 재어 줄을 나눈다(잘리지 않게, 낱말 사이에서)
  const m = c.getContext('2d');
  m.font = FOOT_FONT;
  const lines = [];
  let line = '';
  for (const word of `책상 지진계 겹쳐 보기. ${$('ov-sentence').textContent}`.split(' ')) {
    const tryLine = line ? `${line} ${word}` : word;
    if (line && m.measureText(tryLine).width > w - 48) { lines.push(line); line = word; } else line = tryLine;
  }
  if (line) lines.push(line);
  const foot = 30 + lines.length * 36;
  c.width = w; c.height = h + foot;
  const ctx = c.getContext('2d');
  drawOverlay(ctx, { w, h, dpr: 1.4, series });
  ctx.fillStyle = '#0e3b3f'; ctx.fillRect(0, h, w, foot);
  ctx.fillStyle = '#f4efe2';
  ctx.font = FOOT_FONT;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; // drawOverlay가 오른쪽 정렬을 남기므로 되돌린다
  lines.forEach((ln, i) => ctx.fillText(ln, 24, h + 15 + 18 + i * 36));
  const a = document.createElement('a');
  a.download = `책상지진계-겹쳐보기-${new Date().toISOString().slice(0, 10)}.png`;
  a.href = c.toDataURL('image/png');
  a.click();
  toast('겹친 그림을 내려받았어요.');
});

// 진짜 지진 기록과 나란히: 그림은 이 탭에서만 보이고(객체 URL), 저장하거나 보내지 않는다
let realUrl = null;
$('real-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('그림 파일을 골라 주세요.'); return; }
  if (realUrl) URL.revokeObjectURL(realUrl);
  realUrl = URL.createObjectURL(file);
  $('real-img').onerror = () => {
    $('real-side').hidden = true;
    URL.revokeObjectURL(realUrl); realUrl = null;
    toast('이 그림은 열 수 없어요. JPG나 PNG 그림으로 다시 골라 주세요.');
  };
  $('real-img').src = realUrl;
  $('real-side').hidden = false;
  drawRealMine(ovSeries(store.cards()).A);
});
$('real-caption').addEventListener('input', (e) => { $('real-cap').textContent = e.target.value.trim() || '진짜 지진 기록'; });
function drawRealMine(A) {
  if ($('real-side').hidden) return;
  const cv = $('real-mine');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = cv.getBoundingClientRect();
  if (!r.width) return;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  const series = A ? [{ card: A, dt: traceDt(A), shift: alignShift(A, 'start'), color: OV.a, label: `A: ${cardTitle(A)}` }] : [];
  drawOverlay(cv.getContext('2d'), { w: cv.width, h: cv.height, dpr, series });
  $('mine-cap').textContent = A ? `우리 교실 기록(A): ${cardTitle(A)}${A.place ? `, ${A.place}` : ''}, ${f2(A.peak)} m/s²` : '우리 교실 기록(A)';
}

// ---------- 관측망 ----------
const me = store.me();
$('st-name').value = me.name || '';
// 이름을 비워 두면 거리로 이름을 만든다(다섯 대가 모두 같은 이름이 되어 결과가 덮이지 않게)
const stationName = () => $('st-name').value.trim() || `${clampDist(Number($('st-dist').value))}m 관측소`;
function clampDist(x) { return Number.isFinite(x) ? Math.min(100, Math.max(0, Math.round(x * 10) / 10)) : 0; }
$('st-dist').value = String(me.distance ?? 0);
const saveMe = () => store.saveMe({ name: $('st-name').value.trim(), distance: clampDist(Number($('st-dist').value)) });
$('st-name').addEventListener('change', saveMe);
$('st-dist').addEventListener('change', saveMe);

$('st-start').addEventListener('click', () => {
  if (!state.mode) { $('start').hidden = false; return; }
  state.station = { start: nowSec(), peak: 0, duration: 0 };
  $('st-start').textContent = '처음부터 다시 재기';
  $('qr-box').hidden = true;
  toast('측정을 시작했어요. 지진을 만든 뒤 결과 QR을 띄워요.');
});

$('st-qr').addEventListener('click', () => {
  if (!state.station) { toast("먼저 '측정 시작'을 눌러 주세요."); return; }
  saveMe();
  const rawDist = Number($('st-dist').value);
  const dist = clampDist(rawDist);
  if (!Number.isFinite(rawDist) || rawDist !== dist) {
    $('st-dist').value = String(dist);
    toast('거리는 0~100m 사이로 적어요. ' + dist + 'm로 맞췄어요.');
  }
  const payload = encodeStation({
    name: stationName(),
    distance: dist,
    peak: state.station.peak,
    // 아직 끝나지 않은 지진이 있으면 지금까지 이어진 시간도 친다
    duration: Math.max(state.station.duration, detector.current() ? detector.current().lastAbove - detector.current().start : 0),
    at: Date.now(),
  });
  renderQR($('qr'), payload);
  const d = decodeStation(payload);
  $('qr-text').textContent = `${d.name} · ${d.distance}m · 가장 큰 흔들림 ${f2(d.peak)} m/s² · ${d.duration.toFixed(1)}초`;
  $('qr-box').hidden = false;
  $('qr-box').scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
});

function addStation(st, how) {
  const r = upsertStation(store.stations(), st);
  const saved = store.saveStations(r.list);
  renderStations();
  const what = r.replaced ? `${r.name} 결과를 새 값으로 바꿨어요`
    : r.renamed ? `이름이 같은 관측소가 있어 '${r.name}'(으)로 받았어요` : `${r.name} 결과를 받았어요`;
  toast(`${what} (${st.distance}m, ${f2(st.peak)} m/s²)${saved ? '' : '. 이 브라우저에는 저장되지 않아요'}`, 3200);
}
function onQrText(text) {
  const st = decodeStation(text);
  if (!st) {
    const t = nowSec();
    if (!onQrText.warned || t - onQrText.warned > 4) { onQrText.warned = t; toast('책상 지진계 관측소 QR이 아니에요.'); }
    return false;
  }
  const key = `${st.name}|${st.at}`;
  if (onQrText.last === key) return true; // 같은 QR을 계속 비추는 동안 한 번만
  onQrText.last = key;
  addStation(st);
  return true;
}

$('cam-btn').addEventListener('click', async () => {
  if (scanner) { stopCam(); return; }
  const sc = (scanner = new Scanner($('cam'), onQrText));
  sc.onEnded = () => { if (scanner === sc) stopCam(); };
  $('cam-btn').disabled = true; // 켜는 중에는 두 번 누르지 않게
  try {
    await sc.start();
    if (scanner !== sc || $('view-network').hidden || document.hidden) { sc.stop(); return; } // 켜는 사이 화면을 옮겼으면 바로 끈다
    $('cam-btn').setAttribute('aria-pressed', 'true');
    $('cam-btn').textContent = '웹캠 끄기';
    $('cam-note').textContent = '관측소 QR을 웹캠 앞에 하나씩 보여 주세요.';
  } catch {
    sc.stop();
    if (scanner === sc) {
      scanner = null;
      toast('웹캠을 켜지 못했어요. QR 사진으로 읽거나 직접 적어 주세요.', 3600);
    }
  } finally {
    $('cam-btn').disabled = false;
  }
});
function stopCam() {
  scanner?.stop();
  scanner = null;
  $('cam-btn').setAttribute('aria-pressed', 'false');
  $('cam-btn').textContent = '웹캠으로 QR 읽기';
  $('cam-note').textContent = '';
}

$('qr-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await decodeImageFile(file);
    if (!text) { toast('사진에서 QR을 찾지 못했어요. 더 가까이, 밝게 찍어 주세요.'); return; }
    onQrText.last = null;
    onQrText.warned = 0; // 사진은 고를 때마다 결과를 알린다
    onQrText(text);
  } catch {
    toast('사진을 읽지 못했어요.');
  }
});

$('manual-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const st = {
    name: $('m-name').value.trim() || `${clampDist(Number($('m-dist').value))}m 관측소`,
    distance: clampDist(Number($('m-dist').value)),
    peak: Number($('m-peak').value),
    duration: 0,
    at: Date.now(),
  };
  if (!Number.isFinite(st.distance) || !Number.isFinite(st.peak)) return;
  addStation(st);
});

$('st-clear').addEventListener('click', () => {
  if (!store.stations().length) return;
  if (!confirm('모은 관측 결과를 모두 지울까요?')) return;
  store.saveStations([]);
  renderStations();
});

function renderStations() {
  const list = store.stations();
  const tbody = $('st-rows');
  $('st-table').hidden = !list.length;
  tbody.replaceChildren();
  for (const s of list) {
    const tr = document.createElement('tr');
    const cells = [s.name, s.distance, f2(s.peak), Number(s.duration).toFixed(1)];
    cells.forEach((v, i) => {
      const td = document.createElement('td');
      td.textContent = String(v);
      if (i) td.className = 'num';
      tr.append(td);
    });
    const td = document.createElement('td');
    const del = document.createElement('button');
    del.textContent = '빼기';
    del.setAttribute('aria-label', `${s.name} 빼기`);
    del.addEventListener('click', () => { store.saveStations(store.stations().filter((x) => x.name !== s.name)); onQrText.last = null; renderStations(); });
    td.append(del);
    tr.append(td);
    tbody.append(tr);
  }
  const fit = linearFit(list.map((s) => ({ x: s.distance, y: s.peak })));
  requestAnimationFrame(() => drawGraph($('graph'), list, fit));
  $('trend').textContent = list.length ? trendSentence(fit) : '';
}
window.addEventListener('resize', () => { if (!$('view-network').hidden) renderStations(); });

// 휴대폰에서는 관측소·선생님 중 한 쪽만 보여 준다(넓은 화면은 둘 다)
function setRole(role) {
  $('net-grid').dataset.role = role;
  $('role-station').setAttribute('aria-pressed', String(role === 'station'));
  $('role-teacher').setAttribute('aria-pressed', String(role === 'teacher'));
  if (role === 'teacher') renderStations();
  if (role === 'station' && scanner) stopCam(); // 숨은 웹캠이 켜진 채 남지 않게
}
$('role-station').addEventListener('click', () => setRole('station'));
$('role-teacher').addEventListener('click', () => setRole('teacher'));

// ---------- 시작 ----------
export function boot() {
  store.onFail(() => toast('이 브라우저는 저장을 막아 두었어요. 새로고침하면 카드와 관측 결과가 사라져요.', 5000));
  syncOverlays();
  $('start-sensor').focus();
  updateCount();
  resizeDrum();
  requestAnimationFrame(frame);
  // 시험·시연용: ?practice=1 이면 시작 화면을 건너뛰고 연습 모드
  if (new URLSearchParams(location.search).get('practice') === '1') startPractice();
}

// 자동 시험(test/e2e.py)이 내부 상태를 볼 수 있게 읽기 전용으로 연다.
window.__dsm = { state, detector };
