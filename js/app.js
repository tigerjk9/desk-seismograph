// 책상 지진계 — 화면 묶기. 센서(또는 연습 흉내) → 기록 → 종이 드럼·소리·사건 찾기 → 견주기·관측망.
import { calibrate, excess, feel, QuakeDetector, trendSentence } from './signal.js';
import { DeviceSource, PracticeSource } from './sensor.js';
import { drawDrum, drawMini, drawOverlay, clock, soften, unitText, SANS } from './drum.js';
import { sampleTrace, traceStep, traceOf, PRE_ROLL, traceDt, alignShift, stats, compareSentence, cardLabel, cardTitle, sureWhat, defaultPair, pairWarning, groupStats } from './overlay.js';
import { Sound } from './sound.js';
import { store, evict, upsertStation, swapStations, autoName, MAX_CARDS, MAX_STATIONS } from './store.js';
import { encodeStation, decodeStation, toCsv } from './codec.js';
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
  next: null, // 글을 쓰는 사이 온 지진 카드 id(패널은 앞 지진을 붙들고 있다)
  typedAt: -Infinity,
  lastWhat: '', lastWhatAt: 0, // 같은 방법으로 여러 번 재므로 3분 안의 다음 카드에는 앞에 고른 방법을 붙인다
  station: null, // { phase: 'wait', from, max, seen, small } 지진을 기다리는 중(small 잠그지 않은 작은 떨림) 또는 { phase: 'done', peak, duration, at, more } 잠근 값(more 그 뒤의 더 큰 지진)
  topNo: 0, // 지금까지 본 가장 큰 카드 번호. 모두 지웠다가 되돌려도 번호가 겹치지 않게 한다
  late: [], // 센서 표본은 0.25초 묵혔다가 본다(터치 신호는 손 떨림보다 늦게 올 수 있다)
  touches: [], // 센서 모드에서 사람이 기기를 만진 시각(초)
  lifts: [], // 기기를 든 동안 { from, to }
  sampleAt: 0, // 마지막 표본을 받은 시각
  wakeLock: null,
  wallOffset: Date.now() / 1000 - nowSec(),
};
// 센서 모드에서 화면을 누르거나 글자를 치면 그 손 떨림이 가속도계에 잡힌다.
// 만지기 0.2초 전 ~ 1초 뒤 표본과 기기를 든 동안의 표본은 지진 찾기·관측소 값에서 뺀다.
const TOUCH_BEFORE = 0.2, TOUCH_AFTER = 1.0, LATE = 0.25;
function nearTouch(t) { return state.touches.some((tt) => t >= tt - TOUCH_BEFORE && t <= tt + TOUCH_AFTER); }
const inLift = (t) => state.lifts.some((l) => t >= l.from && t <= l.to);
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
// 지금 사실이 그대로인 동안 머리 아래에 남겨 두는 한 줄들(알림은 금방 사라진다). 글을 비우면 지운다.
const facts = new Map();
function fact(key, text = '') {
  if ((facts.get(key) || '') === text) return;
  if (text) facts.set(key, text); else facts.delete(key);
  $('facts').replaceChildren(...[...facts.values()].map((t) => Object.assign(document.createElement('p'), { textContent: t })));
}
const f2 = (x) => (x >= 10 ? x.toFixed(1) : x.toFixed(2));
/** 오늘이면 시각만, 아니면 날짜도 */
function whenText(at) {
  const d = new Date(at), time = clock(at).slice(0, 5);
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time}`;
}

const two = (n) => String(n).padStart(2, '0');
const dayText = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const stampText = (at) => (at ? `${dayText(new Date(at))} ${clock(at)}` : '');
const fileTime = (at) => stampText(at).replace(/[-:]/g, '').replace(' ', '-');
/** 파일로 이 기기에 내려받는다. */
function saveFile(name, href) { Object.assign(document.createElement('a'), { download: `책상지진계-${name}`, href }).click(); }
/** 표를 CSV 로 내려받는다. */
function saveTable(name, head, rows) {
  const url = URL.createObjectURL(new Blob([toCsv([head, ...rows])], { type: 'text/csv;charset=utf-8' }));
  saveFile(`${name}-${fileTime(Date.now())}.csv`, url);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast('표를 이 기기에 저장했어요. 적은 이름과 글이 그대로 들어 있어요.', 3600);
}

// ---------- 같은 자리 두 번 누르기 ----------
// 누른 뒤 0.7초 안에 같은 자리를 또 누른 것은 한 번으로 친다(지우기를 두 번 톡 하면 올라온 다음 카드까지 지워지거나, 쪽지가 걷힌 자리의 드럼이 울리지 않게).
// 연달아 누르는 것이 일인 '쿵!'·드럼·방법 고르기·탭은 막지 않는다.
let tap = null;
const again = (e) => tap && e.timeStamp - tap.at < 700 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 24;
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('button, a, summary');
  const same = e.detail ? again(e) : tap && e.timeStamp - tap.at < 700 && (el === tap.el || !tap.el.isConnected);
  if (same && el && e.isTrusted && !el.matches('#thump-btn, .chip, [role="tab"]')) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  tap = { at: e.timeStamp, x: e.clientX, y: e.clientY, el: el || e.target };
}, true);
document.addEventListener('input', () => { tap = null; }, true); // 글을 고쳐 적고 다시 누른 것은 새 누름이다
document.addEventListener('keydown', (e) => { if (e.repeat && e.key === 'Enter' && e.target.closest?.('button')) e.preventDefault(); }, true);

// ---------- 되돌리기 ----------
const UNDO_MS = 12000;
const undos = []; // { text, label, back }. 맨 나중 것이 보인다
function showUndo() {
  const u = undos.at(-1);
  if (!u && document.activeElement === $('undo-btn')) $(`tab-${shownTab()}`).focus({ preventScroll: true });
  $('undo').hidden = !u;
  $('undo-text').textContent = u?.text ?? '';
  $('undo-btn').textContent = u?.label ?? '';
}
/** back 은 되돌리고, 안 되면 그 까닭을 돌려준다. 스스로 지운 일이면 단추로 초점을 옮긴다(자판으로 바로 되돌리게). */
function offer(text, back, { label = '되돌리기', focus = true } = {}) {
  const u = { text, label, back };
  undos.push(u);
  setTimeout(() => { const i = undos.indexOf(u); if (i >= 0) { undos.splice(i, 1); showUndo(); } }, UNDO_MS);
  $('toast').hidden = true;
  showUndo();
  if (focus) $('undo-btn').focus({ preventScroll: true });
}
$('undo-btn').addEventListener('click', () => {
  const u = undos.pop();
  if (!u) return;
  const why = u.back();
  showUndo();
  toast(why || '그렇게 했어요.');
});

// ---------- 탭 ----------
const tabs = ['drum', 'compare', 'overlay', 'network'];
const shownTab = () => tabs.find((t) => !$(`view-${t}`).hidden);
function showTab(name, focus = false) {
  for (const t of tabs) {
    const btn = $(`tab-${t}`);
    const on = t === name;
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    $(`view-${t}`).hidden = !on;
    if (on && focus) btn.focus();
  }
  if (name !== 'network' && scanner) stopCam();
  refresh();
  resizeDrum();
}
/** 지금 보이는 화면을 저장소의 것으로 다시 그린다. live: 보고 있는 사이 바뀐 것이라 고르던 것을 그대로 둔다. */
function refresh(live = false) {
  const name = shownTab();
  if (name === 'compare') renderCards();
  if (name === 'overlay') renderOverlay(live);
  if (name === 'network') { renderStations(); showQR(); }
}
for (const t of tabs) $(`tab-${t}`).addEventListener('click', () => showTab(t));
for (const b of document.querySelectorAll('.go-drum')) b.addEventListener('click', () => showTab('drum', true));
$('tab-drum').parentElement.addEventListener('keydown', (e) => {
  const cur = tabs.indexOf(shownTab()), n = tabs.length;
  const next = { ArrowRight: (cur + 1) % n, ArrowLeft: (cur + n - 1) % n, Home: 0, End: n - 1 }[e.key];
  if (next === undefined) return;
  showTab(tabs[next], true);
  e.preventDefault();
});

// ---------- 창(시작·고요 맞추기)이 떠 있는 동안 뒤 화면은 잠근다 ----------
function syncOverlays() {
  const open = !$('start').hidden || !$('calib').hidden;
  for (const el of document.querySelectorAll('header.top, main, footer')) el.inert = open;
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
    state.sampleAt = nowSec(); // 숨어 있던 동안은 '센서가 멈춤'으로 치지 않는다
    sound.sleep(false);
    if (state.mode && !state.wakeLock) keepAwake();
  } else {
    // 숨은 동안에는 그리기가 멈춰 소리를 줄일 사람이 없다. 소리·마이크·웹캠을 모두 멈춘다
    sound.sleep(true);
    state.source?.stopMic?.();
    if (scanner) stopCam();
  }
});

// ---------- 시작 ----------
if (!window.isSecureContext) {
  $('start-note').textContent = '움직임 센서는 https 주소에서만 켜져요. 이 주소에서는 연습 모드만 쓸 수 있어요.';
}

// 권한 창은 오래 떠 있을 수 있다. 누를 때마다 번호표를 새로 뽑아, 늦게 온 답은 버린다(공급원은 늘 하나).
let ticket = 0;
async function startSensor() {
  const mine = ++ticket;
  sound.ensure();
  if (!DeviceSource.supported()) { startPractice('이 브라우저에는 움직임 센서가 없어요. 연습 모드로 시작할게요.'); return; }
  const src = new DeviceSource(onSample);
  const ok = await src.requestPermission();
  if (mine !== ticket) return;
  if (!ok) {
    startPractice("센서 사용을 허락받지 못해 연습 모드로 시작해요. 다시 켜려면 '센서 켜기'를 눌러 주세요. 물어보지도 않으면 브라우저를 완전히 닫았다 열어 주세요.", 8000);
    return;
  }
  setMode('sensor', src);
  if (!store.soundChosen()) applySound(false);
  setTimeout(() => {
    if (state.source === src && src.count < 5) startPractice('이 기기에서는 센서 값이 들어오지 않아요. 연습 모드로 바꿀게요.');
  }, 1500);
  startCalibration();
}
$('start-sensor').addEventListener('click', startSensor);
$('sensor-btn').addEventListener('click', startSensor);
$('start-practice').addEventListener('click', () => { sound.ensure(); startPractice(); });

function startPractice(msg, ms = 4200) {
  ticket += 1;
  state.calibrating = null;
  $('calib').hidden = true;
  if (!store.soundChosen()) applySound(true);
  setMode('practice', new PracticeSource(onSample));
  if (msg) toast(msg, ms);
  state.noise = { ...PRACTICE_NOISE };
  detector.setNoise(state.noise);
}
// 연습 흉내의 바닥 잡음(±0.006 m/s² 고른 분포)을 고요 맞추기로 잰 값
const PRACTICE_NOISE = { mean: 0.003, sd: 0.0022, threshold: 0.033, samples: 0, disturbed: false };

/** 공급원을 바꿔 단다. 앞의 것은 반드시 끄고, 드럼 화면을 연다. */
function setMode(mode, src) {
  if (state.source) { endQuake(); state.source.stop(); }
  state.mode = mode;
  state.source = src;
  state.sampleAt = nowSec();
  state.lifts = [];
  src.onMic = syncMic;
  syncMic();
  src.start();
  keepAwake();
  $('start').hidden = true;
  syncOverlays();
  drumCanvas.focus({ preventScroll: true });
  $('mode-badge').hidden = false;
  $('practice-tools').hidden = mode !== 'practice';
  const empty = $('drum-empty');
  empty.textContent = mode === 'practice' ? '드럼을 누르면 쿵, 누른 채 끌면 드르륵. Space 키도 돼요.' : '책을 한 뼘 높이에서 책상에 떨어뜨려 보세요.';
  empty.hidden = state.stamps.length > 0;
  drumCanvas.classList.toggle('practice', mode === 'practice');
}

// ---------- 고요 맞추기 ----------
function startCalibration() {
  endQuake();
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
      state.late = [];
      $('calib').hidden = true;
      syncOverlays();
      const { shaky, disturbed } = state.noise;
      toast(shaky ? "맞추는 동안 계속 흔들렸어요. 기기에서 손을 떼고 '고요 다시 맞추기'를 눌러 주세요."
        : disturbed ? "맞추는 동안 흔들림이 있었어요. 값이 이상하면 '고요 다시 맞추기'를 눌러 주세요."
          : '준비됐어요. 이제 지진을 만들어 보세요.', shaky || disturbed ? 4200 : 2600);
    }
  }, 200);
}
$('max-zero').addEventListener('click', () => { state.sessionMax = 0; });
$('calib-btn').addEventListener('click', () => { if (state.source) startCalibration(); });

// ---------- 표본 받기 ----------
function onSample({ t, v, mag, held = false, from = t }) {
  state.sampleAt = t;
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
  const lift = state.lifts.at(-1);
  if (held && !(lift?.to > t)) {
    // 든 것을 알아챘을 때는 이미 조금 전부터 들리고 있었다
    state.lifts = [...state.lifts.slice(-20), { from, to: Infinity }];
    const lost = detector.cut(t - 0.8, from);
    if (state.station?.seen) state.station.seen = state.station.seen.filter((s) => s.t < from);
    toast(`기기를 들었어요. ${lost ? '들기 바로 전에 온 지진은 빠졌을 수 있어요.' : '들고 있는 동안은 지진으로 치지 않아요.'}`, 3600);
  } else if (!held && lift?.to === Infinity) lift.to = t;

  detector.step = state.source.step || 0;
  state.late.push({ t, mag, ex });
  const ready = state.mode === 'sensor' ? t - LATE : t;
  while (state.late.length && state.late[0].t <= ready) {
    const s = state.late.shift();
    const touched = nearTouch(s.t);
    if (touched && !state.toldTouch && s.ex > Math.max(0.1, state.noise.threshold * 3)) {
      state.toldTouch = true;
      toast('기기를 만진 떨림은 지진에서 뺐어요. 잴 때는 기기에서 손을 떼 주세요.', 3600);
    }
    const skip = touched || inLift(s.t), st = state.station;
    if (st?.phase === 'wait' && !skip && s.t >= st.from) {
      st.seen.push(s); // 들기 시작한 떨림을 뺄 수 있게 3초 묵혔다가 반영한다
      while (st.seen[0].t < s.t - 3) st.max = Math.max(st.max, st.seen.shift().ex);
    }
    drain(detector.push(s.t, s.mag, skip));
  }
  state.noise = detector.noise;

  // 잉크 번짐: 큰 흔들림일 때 가끔 점이 튄다
  if (!reduceMotion && ex > Math.max(0.6, state.noise.threshold * 3) && Math.random() < 0.12) {
    state.splats.push({ t, v, dx: (Math.random() - 0.5) * 10, dy: (Math.random() - 0.5) * 26, r: 0.8 + Math.random() * 2.4 });
  }
}
function drain(ev) { for (; ev; ev = detector.take()) onQuake(ev); }
/** 하던 지진을 여기서 닫는다(값이 끊겼거나 기록을 멈출 때). */
function endQuake() { state.late = []; detector.flush(); drain(detector.take()); }

/** 센서가 조용히 멈추면 사실대로 알리고, 바닥이 시끄러우면 어디까지 잡는지 적어 둔다. 화면을 그릴 때마다 가끔 부른다. */
function watchSensor(t) {
  const live = state.mode && !state.calibrating && !state.paused;
  const age = t - state.sampleAt;
  if (live && age > 0.6 && detector.active) endQuake();
  const lost = state.mode === 'sensor' && live && age > 2;
  if (state.mode) $('mode-badge').textContent = lost ? '센서 값 없음' : state.mode === 'sensor' ? '센서로 기록 중' : '연습 모드(흉내)';
  fact('lost', lost ? '센서 값이 들어오지 않아 기록이 멈췄어요. 화면을 껐다 켜거나 이 창을 다시 열어 주세요.' : '');
  const th = detector.high, coarse = detector.step > 0;
  const old = facts.has('floor') ? watchSensor.said : 0;
  const upTo = (x) => `${(Math.ceil(x * 20) / 20).toFixed(2)} m/s²보다`;
  if (state.mode !== 'sensor' || (!coarse && th < 0.1)) fact('floor');
  else if (live && (coarse || th > 0.14) && Math.abs(th - old) > 0.05) {
    watchSensor.said = th;
    fact('floor', coarse && th < 0.3 ? `이 기기는 움직임을 0.1 단위로만 알려 줘요. ${upTo(th + 0.05)} 작은 지진은 잡지 못할 때가 있어요.`
      : `바닥이 시끄러워요. 지금은 ${upTo(th)} 큰 지진만 잡혀요.`);
  }
}

function onQuake(ev) {
  const fe = feel(ev.peak);
  const carry = nowSec() - state.lastWhatAt < CARRY_SEC ? state.lastWhat : '';
  const from = ev.start - PRE_ROLL, to = Math.min(ev.end + 0.5, ev.until), dt = traceStep(to - from);
  const card = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    what: carry,
    ...(carry && { guess: true }), // 앞에서 이어받기만 했다. 사람이 정하기 전에는 묶음 평균에 넣지 않는다
    peak: Math.round(ev.peak * 1000) / 1000,
    level: fe.level,
    duration: Math.round(ev.duration * 100) / 100,
    at: Math.round((ev.peakAt + state.wallOffset) * 1000),
    // 카드용 떨림: 지진 시작 0.3초 전 ~ 끝 0.5초 뒤. axes 3 은 세 축을 합친 값이라는 표시(옛 카드는 위아래만)
    trace: sampleTrace(state.ts, state.vs.map((v) => soften(v, state.noise.mean)), from, to, dt),
    dt,
    axes: 3,
    place: $('quake-place').value,
  };
  let out = [];
  store.change('cards', (cards) => {
    card.no = topNo(cards) + 1;
    card.name = `${card.no}번째 지진`;
    const r = evict([...cards, card]);
    out = r.out;
    return r.list;
  });
  if (out.length) toast(`카드가 ${MAX_CARDS}장을 넘어 이름 없는 작은 카드 ${out.length}장을 뺐어요.`, 4200);
  state.sessionMax = Math.max(state.sessionMax, ev.peak);
  state.stamps.push({ ...ev, level: fe.level, label: fe.label, cardId: card.id });
  stationQuake({ peak: card.peak, duration: card.duration, at: card.at }, ev);
  $('drum-empty').hidden = true;
  $('last-val').textContent = `흔들림 ${fe.level}단계`;
  $('last-sub').textContent = `${f2(ev.peak)} m/s² · ${ev.duration.toFixed(1)}초`;
  flash(fe);
  if (carry) state.lastWhatAt = nowSec();
  $('sr-live').textContent = `${card.name}, 흔들림 ${fe.level}단계, ${fe.label}`;
  // 앞 지진의 글을 쓰는 중이면 패널은 그대로 붙들고, 새 지진은 알리기만 한다
  const writing = !$('quake-panel').hidden && document.activeElement === $('quake-what') && nowSec() - state.typedAt < 8;
  if (writing) {
    state.next = card.id;
    $('quake-next').textContent = `새 지진이 왔어요. ${card.name} 보기`;
    $('quake-next').hidden = false;
  } else showQuake(card.id);
  syncCards();
}

/** 지금까지 쓴 가장 큰 번호. 모두 지우고 되돌릴 수도 없게 되면 0. 지운 때를 저장해 두어 다른 창도 안다. */
function topNo(cards) {
  const gone = store.me().gone, live = gone && Math.abs(Date.now() - gone.at) < UNDO_MS + 3000;
  return (state.topNo = cards.reduce((m, c) => Math.max(m, Number(c.no) || 0), Math.max(live ? gone.no : 0, cards.length ? state.topNo : 0)));
}
const cardBy = (id) => store.cards().find((c) => c.id === id);
/** '방금 지진' 패널을 이 카드로 채운다. */
function showQuake(id) {
  const c = cardBy(id);
  state.current = c ? id : null;
  state.next = null;
  $('quake-next').hidden = true;
  showPanel(!!c);
  if (!c) return;
  $('quake-no').textContent = c.name;
  $('quake-feel').textContent = `흔들림 ${c.level}단계`;
  $('quake-facts').textContent = `${c.duration < 0.05 ? '아주 짧게' : `${c.duration.toFixed(1)}초 동안`}, 가장 세게 ${f2(c.peak)} m/s²로 흔들렸어요.`;
  $('card-place').value = c.place;
  if (document.activeElement === $('quake-what')) $('quake-what').blur();
  syncWhat(c);
}
$('quake-next').addEventListener('click', () => showQuake(state.next));

function showPanel(on) {
  $('quake-panel').hidden = !on;
  $('drum-row').classList.toggle('with-panel', on);
  requestAnimationFrame(resizeDrum);
}

/** 드럼 위에 '흔들림 단계' 도장을 크게 잠깐 띄운다(교실 화면에서 가장 신나는 순간). */
function flash(fe) {
  const el = $('flash');
  $('flash-level').textContent = `흔들림 ${fe.level}단계`;
  $('flash-label').textContent = fe.label;
  el.hidden = false;
  el.classList.remove('pop');
  void el.offsetWidth; // 애니메이션 다시 시작
  el.classList.add('pop');
  clearTimeout(flash.t);
  flash.t = setTimeout(() => (el.hidden = true), 2600);
}

/** 도장·패널·숫자·보이는 화면을 저장소의 카드에 맞춘다(다른 창에서 지웠거나 이름을 바꾼 것도). */
function syncCards() {
  const cards = new Map(store.cards().map((c) => [c.id, c]));
  topNo([...cards.values()]);
  state.stamps = state.stamps.filter((s) => cards.has(s.cardId));
  for (const s of state.stamps) { const c = cards.get(s.cardId); s.name = sureWhat(c) || c.name; }
  if (state.current && !cards.has(state.current)) showQuake(state.next);
  $('card-count').hidden = !cards.size;
  $('card-count').textContent = String(cards.size);
  refresh(true);
}
function editCard(id, fn) {
  store.change('cards', (cards) => cards.map((c) => (c.id === id ? fn(c) : c)));
}
/** 카드를 빼고 되돌릴 길을 둔다. 되돌리면 그사이 온 카드는 두고 뺀 것만 돌아온다. */
function removeCards(ids, text) {
  const gone = store.cards().filter((c) => ids.includes(c.id));
  if (!gone.length) return;
  const stamps = state.stamps.filter((s) => ids.includes(s.cardId));
  store.saveMe({ gone: { no: topNo(store.cards()), at: Date.now() } });
  store.change('cards', (cards) => cards.filter((c) => !ids.includes(c.id)));
  syncCards();
  offer(text, () => {
    store.change('cards', (cards) => [...cards, ...gone.filter((g) => !cards.some((c) => c.id === g.id))]);
    state.stamps = [...state.stamps, ...stamps].sort((a, b) => a.start - b.start);
    syncCards();
  });
}

// ---------- 방금 지진: 무엇을 했나요? ----------
const CHIPS = ['책 떨어뜨리기', '공 떨어뜨리기', '의자 끌기', '문 닫기', '걸어가기'];
const CARRY_SEC = 180;
const chipBox = $('quake-chips');
for (const label of CHIPS) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'chip'; b.textContent = label;
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', (e) => {
    setWhat(b.getAttribute('aria-pressed') === 'true' ? '' : label);
    toDrum(e);
  });
  chipBox.append(b);
}
function syncWhat(c, fromInput = false) {
  for (const b of chipBox.querySelectorAll('.chip')) b.setAttribute('aria-pressed', String(b.textContent === sureWhat(c)));
  $('quake-inherit').hidden = !c.guess;
  $('quake-same').textContent = `네, ${c.what}`;
  if (!fromInput) $('quake-what').value = CHIPS.includes(c.what) ? '' : c.what;
}
function setWhat(what, fromInput = false) {
  if (!cardBy(state.current)) return;
  editCard(state.current, ({ guess, ...c }) => ({ ...c, what }));
  state.lastWhat = what;
  state.lastWhatAt = nowSec();
  syncWhat({ what }, fromInput);
  syncCards();
}
$('quake-same').addEventListener('click', (e) => { setWhat(cardBy(state.current)?.what || ''); toDrum(e); });
$('quake-what').addEventListener('focus', () => { state.typedAt = nowSec(); });
$('quake-what').addEventListener('input', (e) => { state.typedAt = nowSec(); setWhat(e.target.value.trim(), true); });
$('quake-what').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); });
$('card-place').innerHTML = $('quake-place').innerHTML;
// 자리: 패널에서 바꾸면 이 카드와 다음 지진 모두, 아래 도구에서 바꾸면 다음 지진만
$('card-place').addEventListener('change', (e) => {
  const place = $('quake-place').value = e.target.value;
  editCard(state.current, (c) => ({ ...c, place }));
  syncCards();
});
$('quake-drop').addEventListener('click', () => removeCards([state.current], '이 지진을 카드에서 뺐어요.'));

// ---------- 연습 모드 조작 ----------
function thump() {
  if (state.mode !== 'practice') return;
  if (state.paused) toast("기록을 멈춰 두었어요. '기록 이어서'를 누르면 다시 그려요."); else state.source.thump(1);
}
$('thump-btn').addEventListener('click', thump);
const drumCanvas = $('drum');
/** 손으로 누른 단추에 초점이 남아 Space 가 그 단추를 또 누르지 않게, 연습 모드에서는 초점을 드럼으로 옮긴다. */
function toDrum(e) { if (e.detail && state.mode === 'practice') drumCanvas.focus({ preventScroll: true }); }
let lastPointer = null;
drumCanvas.addEventListener('pointerdown', (e) => { if (again(e) && tap.el.matches('button')) return; lastPointer = { x: e.clientX, y: e.clientY, t: e.timeStamp }; thump(); });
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
  if (!e.repeat) thump();
});
function syncMic() { $('mic-btn').setAttribute('aria-pressed', String(!!state.source?.mic)); }
$('mic-btn').addEventListener('click', async () => {
  const src = state.source;
  if (src?.mic || src?.opening) { src.stopMic(); return; }
  const ok = await src?.startMic?.();
  if (ok === null) return; // 켜는 사이 그만두었다
  toast(ok ? '소리 크기만 흔들림으로 바꿔요. 녹음은 하지 않아요.' : '마이크를 켜지 못했어요. 드럼을 누르거나 끌어 보세요.', 3600);
});

// ---------- 멈춤·되감기·감도·소리·그림 ----------
$('pause-btn').addEventListener('click', () => setPaused(!state.paused));
function setPaused(on) {
  if (on === state.paused) return;
  if (on) endQuake(); // 멈춘 틈을 한 사건으로 잇지 않는다
  state.paused = on;
  state.sampleAt = nowSec();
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
  }
}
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
  ctx.font = `bold 30px ${SANS}`;
  ctx.textBaseline = 'middle';
  const end = viewEnd();
  const d = new Date((end + state.wallOffset) * 1000);
  ctx.fillText(`책상 지진계 기록 · ${stampText(d.getTime())}`, 24, head / 2);
  ctx.save();
  ctx.translate(0, head);
  drawDrum(ctx, { ...drumOpts(w, h, 1, end), pen: false, rewinding: false, windowSec: Math.max(10, windowSec()) });
  ctx.restore();
  saveFile(`${fileTime(d.getTime())}.png`, c.toDataURL('image/png'));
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
$('big-btn').addEventListener('click', async (e) => {
  const on = !document.body.classList.contains('big-mode');
  setBig(on);
  toDrum(e);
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
    wallOffset: state.wallOffset, stamps: state.stamps, splats: state.splats, mean: state.noise.mean,
    fontScale: fontScale(),
  };
}

function frame() {
  if (!$('view-drum').hidden && drumSize.w) {
    const ctx = drumCanvas.getContext('2d');
    drawDrum(ctx, { ...drumOpts(drumSize.w, drumSize.h, drumSize.dpr, viewEnd()), pen: true, rewinding: state.paused });
  }
  const t = nowSec();
  const nowEx = Math.max(0, ...state.recent.filter((r) => r.t > t - 0.5).map((r) => r.ex));
  if (!frame.lastUi || t - frame.lastUi > 0.1 || t < frame.lastUi) {
    frame.lastUi = t;
    watchSensor(t);
    $('now-val').textContent = f2(state.paused ? 0 : nowEx);
    $('max-val').textContent = f2(Math.max(state.sessionMax, detector.current()?.peak || 0));
    if (state.station?.phase === 'wait') paintStation();
  }
  if (state.mode && !state.calibrating) {
    const quiet = state.paused || nowEx <= state.noise.threshold - state.noise.mean;
    sound.level(state.paused ? 0 : nowEx);
    if (quiet && Math.floor(t) !== state.lastTick) { state.lastTick = Math.floor(t); sound.tick(); }
  }
  requestAnimationFrame(frame);
}

// ---------- 견주기 ----------
function renderCards() {
  const cards = store.cards().slice().sort((a, b) => b.peak - a.peak);
  const box = $('cards');
  // 보고 있던 카드와 초점이 제자리에 있게 적어 두었다가, 다시 그린 뒤 맞춘다
  const find = (id) => [...box.children].find((x) => x.dataset.id === id);
  const seen = [...box.children].find((x) => x.getBoundingClientRect().bottom > 0);
  const top = seen?.getBoundingClientRect().top;
  const held = box.contains(document.activeElement) ? document.activeElement : null;
  const unit = Math.max(0.25, cards[0]?.peak || 0);
  $('scale').textContent = cards.length ? `떨림 그림은 모두 같은 눈금이에요(${unitText(unit)}). 작은 지진은 납작하게 보여요.` : '';
  box.replaceChildren();
  $('cards-empty').hidden = cards.length > 0;
  cards.forEach((c, i) => {
    const el = document.createElement('article');
    el.className = `card${i === 0 ? ' card--first' : ''}`;
    el.dataset.id = c.id;
    const h = document.createElement('h3'); h.textContent = c.no ? (sureWhat(c) || c.name) : c.name;
    const rank = document.createElement('span'); rank.className = 'rank'; rank.textContent = `${i + 1}위`;
    const what = document.createElement('p'); what.className = 'what'; what.textContent = [whenText(c.at), c.place, c.no ? sureWhat(c) && c.name : c.what].filter(Boolean).join(' · ');
    const mini = document.createElement('canvas'); mini.className = 'mini'; mini.setAttribute('aria-hidden', 'true');
    const facts = document.createElement('div'); facts.className = 'facts';
    facts.textContent = `${f2(c.peak)} m/s² · ${Number(c.duration).toFixed(1)}초`;
    const seal = document.createElement('span'); seal.className = 'seal'; seal.textContent = `흔들림 ${c.level}단계`;
    const del = document.createElement('button'); del.className = 'del'; del.textContent = '지우기';
    del.setAttribute('aria-label', `${cardTitle(c)} 카드 지우기`);
    del.addEventListener('click', () => removeCards([c.id], `${cardTitle(c)} 카드를 지웠어요.`));
    el.append(rank, h, what, mini, facts, seal, del);
    if (c.guess) {
      const ask = document.createElement('p'); ask.className = 'guess'; ask.textContent = '방법을 아직 안 정했어요. 앞 지진과 같은가요? ';
      const yes = document.createElement('button'); yes.className = 'yes'; yes.textContent = `네, ${c.what}`;
      yes.addEventListener('click', () => { editCard(c.id, ({ guess, ...rest }) => rest); syncCards(); });
      ask.append(yes);
      mini.before(ask);
    }
    box.append(el);
    requestAnimationFrame(() => drawMini(mini, traceOf(c), unit));
  });
  const again = seen && find(seen.dataset.id);
  if (again && window.scrollY > 0) window.scrollBy(0, again.getBoundingClientRect().top - top);
  if (held) find(held.closest('.card').dataset.id)?.querySelector(`.${held.className}`)?.focus({ preventScroll: true });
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
  const topLabel = sureWhat(top) || top.name;
  if (!pred) { v.textContent = `지금까지 가장 큰 지진: ${topLabel} (${f2(top.peak)} m/s²)`; return; }
  v.textContent = `예측: ${pred} → 실제로 가장 큰 지진: ${topLabel} (${f2(top.peak)} m/s²)`;
}
$('predict').value = store.predict();
$('predict').addEventListener('input', (e) => { store.savePredict(e.target.value); renderVerdict(); });
$('cards-csv').addEventListener('click', () => {
  const cards = store.cards();
  if (!cards.length) { toast('아직 카드가 없어요.'); return; }
  saveTable('지진카드', ['지진', '방법', '기기 자리', '가장 큰 흔들림(m/s²)', '흔들림 단계', '흔들린 시간(초)', '잰 시각'],
    cards.map((c) => [c.name, sureWhat(c), c.place, c.peak, c.level, c.duration, stampText(c.at)]));
});
$('cards-clear').addEventListener('click', () => {
  const all = store.cards().map((c) => c.id);
  if (!all.length || !confirm(`견주기 카드 ${all.length}장을 모두 지울까요?`)) return;
  state.lastWhat = '';
  removeCards(all, `카드 ${all.length}장을 모두 지웠어요.`);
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
function renderOverlay(live = false) {
  const cards = store.cards();
  // 보고 있는 사이 온 지진이 고르던 두 카드를 바꾸지 않게 한다
  if (live && !$('ov-tools').hidden) for (const k of ['a', 'b']) ovPicked[k] = $(`ov-${k}`).value;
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
      const o = document.createElement('option'); o.value = c.id; o.textContent = `${cardLabel(c)} · ${whenText(c.at)}`; return o;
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
  const FOOT_FONT = `bold 26px ${SANS}`;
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
  saveFile(`겹쳐보기-${dayText(new Date())}.png`, c.toDataURL('image/png'));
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
// 거리는 적은 적이 있을 때만 채운다(예전 판은 안 적어도 0을 남겨서, 그 0은 안 적은 것으로 본다)
$('st-dist').value = me.set ? me.distance ?? '' : me.distance || '';
function clampDist(x) { return Number.isFinite(x) ? Math.min(100, Math.max(0, Math.round(x * 10) / 10)) : 0; }
const readDist = () => ($('st-dist').value.trim() === '' ? null : clampDist(Number($('st-dist').value)));
for (const id of ['st-name', 'st-dist']) {
  $(id).addEventListener('change', () => { store.saveMe({ name: $('st-name').value.trim(), distance: readDist(), set: true }); showQR(); });
}

// 관측소 한 번 재기: 기다리다가 지진 하나가 끝나면 그 값으로 잠근다. 그 뒤에는 들고 가도, 다른 떨림이 와도 저절로는 안 바뀐다.
// 1단계 이하의 작은 떨림(발소리일 수도, 먼 자리의 진짜 지진일 수도 있다)과 잠근 뒤의 더 큰 지진은 알리고 사람이 고르게 한다.
function paintStation() {
  const s = state.station;
  $('st-start').textContent = !s ? '측정 시작' : s.phase === 'wait' ? '처음부터 다시 재기' : '한 번 더 재기';
  $('st-start').classList.toggle('primary', !s);
  $('st-live').textContent = !s ? '측정 전'
    : s.phase === 'wait' ? (state.paused ? '기록을 멈춰서 재지 않고 있어요' : `지진을 기다려요 · ${Math.floor(nowSec() - s.from)}초째 · 지금까지 ${f2(waitMax(s))} m/s²`)
      : `잰 값 ${f2(s.peak)} m/s² (${whenText(s.at)})${readDist() === null ? '. 거리를 적으면 QR이 떠요' : ''}`;
  const more = s?.phase === 'done' && s.more, ask = more || s?.small;
  $('st-ask').hidden = !ask;
  const text = !ask ? '' : more ? `${more.moved ? '기기를 든 뒤에 더 큰 떨림이 있었어요' : '더 큰 지진이 왔어요'}(${f2(more.peak)}).` : `작은 떨림이 있었어요(${f2(ask.peak)}). 지진을 더 기다려요.`;
  if ($('st-ask-text').textContent !== text) $('st-ask-text').textContent = text;
  $('st-take').textContent = more ? '이것으로 바꾸기' : '이것으로 정하기';
}
function stationQuake(got, ev) {
  const s = state.station, wait = s?.phase === 'wait';
  if (!s || (wait && ev.start < s.from)) return;
  if (wait && feel(got.peak).level > 1) { lockStation(got); return; }
  if (got.peak <= Math.max(s.small?.peak || 0, s.peak || 0, s.more?.peak || 0)) return;
  // moved: 잠근 뒤에 기기를 들었으면 다른 자리에서 온 떨림일 수 있다
  setStation(wait ? Object.assign(s, { small: got }) : { ...s, more: { ...got, moved: state.lifts.some((l) => l.to + state.wallOffset > s.at / 1000) } });
  if (shownTab() !== 'network') toast(`${$('st-ask-text').textContent} '관측망'에서 정할 수 있어요.`, 4200);
}
const waitMax = (s) => Math.max(s.max, 0, ...s.seen.map((x) => x.ex));
function setStation(s) {
  state.station = s;
  store.saveLock(s?.phase === 'done' ? s : null);
  paintStation();
  showQR();
}
function lockStation({ peak, duration, at }) {
  setStation({ phase: 'done', peak, duration, at });
  $('toast').hidden = true; // '기다려요'가 남아 QR을 덮지 않게
  if (shownTab() === 'network') toQR();
  else toast(`관측소 값을 ${f2(peak)} m/s²로 잠갔어요. '관측망'에서 QR을 보여 주세요.`, 4200);
}
const toQR = () => $('qr').scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
const stationBack = (now, prev) => () => (state.station === now ? setStation(prev) : '그사이 새로 잰 값이 있어 그대로 두었어요.');
$('st-take').addEventListener('click', () => {
  const s = state.station;
  lockStation(s.more || s.small);
  offer(`${f2(state.station.peak)} m/s²로 ${s.more ? '바꿨어요' : '정했어요'}.`, stationBack(state.station, s));
});
/** 잠근 값이 있고 거리를 적었으면 QR을 띄운다. 이름이 비면 거리로 이름을 만든다. */
function showQR() {
  const s = state.station, distance = readDist();
  const on = s?.phase === 'done' && distance !== null;
  $('qr-box').hidden = !on;
  paintStation();
  if (!on) return;
  const payload = encodeStation({ name: $('st-name').value.trim() || autoName(distance), distance, peak: s.peak, duration: s.duration, at: s.at });
  renderQR($('qr'), payload);
  const d = decodeStation(payload);
  $('qr-text').textContent = `${d.name} · ${d.distance}m · 가장 큰 흔들림 ${f2(d.peak)} m/s²${d.duration < 0.05 ? '' : ` · ${d.duration.toFixed(1)}초`}`;
}

$('st-start').addEventListener('click', () => {
  if (!state.mode) { $('start').hidden = false; syncOverlays(); return; }
  const prev = state.station;
  const resumed = state.paused;
  setPaused(false);
  const now = { phase: 'wait', from: nowSec(), max: 0, seen: [] };
  setStation(now);
  toast(`${resumed ? '멈췄던 기록을 이어서, ' : ''}지진을 기다려요. 지진 하나가 끝나면 QR이 저절로 떠요.`, 3600);
  if (prev) offer(prev.phase === 'done' ? '잠근 값을 지우고 새로 재요.' : '처음부터 다시 재요.', stationBack(now, prev));
});

$('st-qr').addEventListener('click', () => {
  const s = state.station;
  if (!s) { toast("먼저 '측정 시작'을 눌러 주세요."); return; }
  const raw = Number($('st-dist').value), dist = readDist();
  if (dist === null) {
    toast('지진 난 곳에서 거리를 먼저 적어 주세요. 거리가 없으면 그래프에 놓을 수 없어요.', 3600);
    $('st-dist').focus();
    return;
  }
  if (raw !== dist) {
    $('st-dist').value = String(dist);
    toast(`거리는 0~100m 사이로 적어요. ${dist}m로 맞췄어요.`);
  }
  if (s.phase === 'done') { showQR(); toQR(); return; }
  // 아직 지진이 없었으면 지금까지 가장 큰 흔들림으로 잠근다
  const cur = detector.current(), peak = waitMax(s);
  lockStation(s.small?.peak > peak - 0.01 ? s.small : { peak, duration: cur ? cur.lastAbove - cur.start : 0, at: Date.now() });
});

function addStation(st) {
  let r;
  store.change('stations', (l) => (r = upsertStation(l, st)).list);
  renderStations();
  const say = (s) => `${s.distance}m, ${f2(s.peak)} m/s²`;
  const was = r.old && `${say(r.old)} → ${say(st)}`;
  const ask = (text, back, label) => offer(text, back, { focus: false, label });
  if (r.how === 'full') toast(`관측소는 ${MAX_STATIONS}곳까지 받아요. 안 쓰는 것을 빼고 다시 읽어 주세요.`, 5000);
  else if (r.how === 'same') toast(`이미 받은 결과예요: ${r.name} (${say(st)})`);
  else if (r.how === 'old') ask(`${r.name}에는 더 나중에 잰 값(${say(r.old)})이 있어 그대로 두었어요.`, () => putBack([r.old], [{ ...st, name: r.old.name, from: r.old.from }]), '이것으로 바꾸기');
  // 자리를 옮겨 쟀으면 둘 다 있어야 하고, 거리를 잘못 적었다 고친 것이면 앞 자리를 빼야 한다. 사람이 고른다
  else if (r.how === 'also' && r.old) ask(`받았어요: ${r.name} (${say(st)}). 앞서 잰 ${r.old.name}(${say(r.old)})도 그대로 두었어요.`, () => removeStations([r.old], `${r.old.name}(${say(r.old)}) 결과를 뺐어요.`), '앞 자리 빼기');
  else if (r.how === 'again' || r.how === 'fixed' || r.how === 'join') {
    ask(r.how === 'join' ? `거리를 고쳤어요(${was}). 그 자리에 이미 잰 것이 있어, 더 나중에 잰 ${say(r.row)}만 남겼어요.`
      : r.how === 'fixed' && r.old.distance === st.distance ? `${r.old.name}에 이름을 붙였어요: ${r.name}`
        : `${r.name} 결과를 새 값으로 바꿨어요(${was}).`, () => putBack(r.added, r.out));
  }
  else toast(`${r.how === 'apart' ? '이름이 같은 다른 관측소라 이름을 나눠 받았어요' : '받았어요'}: ${r.name} (${say(st)})`, 3200);
}
function onQrText(text) {
  const st = decodeStation(text);
  if (!st) {
    const t = nowSec();
    if (!onQrText.warned || t - onQrText.warned > 4) { onQrText.warned = t; toast('책상 지진계 관측소 QR이 아니에요.'); }
    return false;
  }
  addStation(st);
  return true;
}
// 웹캠에 비친 QR은 한 번만 받는다. 화면에서 2초 넘게 사라졌다가 다시 비쳐야 또 받는다(되돌린 것이 비추고 있던 QR로 곧바로 다시 들어오지 않게)
const shown = new Map(); // QR 글 → 마지막으로 비친 때
function onCamText(text) {
  const t = nowSec(), back = !(t - shown.get(text) < 2);
  shown.set(text, t);
  const st = decodeStation(text);
  if (back || !st) onQrText(text);
  else if (putBack.at > t - 2 && !store.stations().some((s) => s.at === st.at && s.peak === st.peak)) {
    putBack.at = 0;
    toast('비추고 있는 이 QR은 치웠다가 다시 비추면 받아요.', 3600);
  }
}

$('cam-btn').addEventListener('click', async () => {
  if (scanner) { stopCam(); return; }
  const sc = (scanner = new Scanner($('cam'), onCamText));
  sc.onEnded = () => { if (scanner === sc) stopCam(); };
  $('cam-btn').disabled = true; // 켜는 중에는 두 번 누르지 않게
  try {
    await sc.start();
    if (scanner !== sc || $('view-network').hidden || document.hidden) { sc.stop(); if (scanner === sc) stopCam(); return; } // 켜는 사이 화면을 옮겼으면 바로 끈다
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
    onQrText.warned = 0; // 사진은 고를 때마다 결과를 알린다
    onQrText(text);
  } catch {
    toast('사진을 읽지 못했어요.');
  }
});

$('manual-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const st = {
    name: $('m-name').value.trim() || autoName(clampDist(Number($('m-dist').value))),
    distance: clampDist(Number($('m-dist').value)),
    peak: Number($('m-peak').value),
    duration: 0,
    manual: true, // 직접 적은 것에는 흔들린 시간이 없다
    at: Date.now(),
  };
  if (!Number.isFinite(st.distance) || !Number.isFinite(st.peak)) return;
  addStation(st);
});

/** 행을 빼고 넣는다. 그사이 표가 바뀌어 못 한 것이 있으면 그 까닭을 돌려준다. */
function putBack(out, back, was) {
  let left;
  store.change('stations', (l) => { const r = swapStations(l, out, back, was); left = r.left; return r.list; });
  renderStations();
  putBack.at = nowSec();
  const done = back.length - left;
  return left ? `${done > 0 ? `${done}곳만 되돌렸어요. 나머지는` : '그사이'} 표가 바뀌어 그대로 두었어요.` : '';
}
function removeStations(gone, text) {
  const was = store.stations(), why = putBack(gone, []);
  if (!why) offer(text, () => putBack([], gone, was));
  return why;
}
$('st-csv').addEventListener('click', () => {
  const list = store.stations();
  if (!list.length) { toast('아직 모은 결과가 없어요.'); return; }
  saveTable('관측결과', ['관측소', '거리(m)', '가장 큰 흔들림(m/s²)', '흔들린 시간(초)', '잰 시각', '받은 방법'],
    list.map((s) => [s.name, s.distance, s.peak, s.manual ? '' : s.duration, stampText(s.at), s.manual ? '직접 적음' : 'QR']));
});
$('st-clear').addEventListener('click', () => {
  const all = store.stations();
  if (!all.length || !confirm(`모은 관측 결과 ${all.length}곳을 모두 지울까요?`)) return;
  removeStations(all, `관측 결과 ${all.length}곳을 모두 지웠어요.`);
});

function renderStations() {
  const list = store.stations();
  const tbody = $('st-rows');
  $('st-table').hidden = !list.length;
  tbody.replaceChildren();
  for (const s of list) {
    const tr = document.createElement('tr');
    const cells = [s.name, s.distance, f2(s.peak), s.manual ? '-' : s.duration.toFixed(1)];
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
    del.addEventListener('click', () => removeStations([s], `${s.name} 결과를 뺐어요.`));
    td.append(del);
    tr.append(td);
    tbody.append(tr);
  }
  requestAnimationFrame(() => drawGraph($('graph'), list));
  $('trend').textContent = list.length ? trendSentence(list) : '';
}
window.addEventListener('resize', () => { if (!$('view-network').hidden) renderStations(); });

// 휴대폰에서는 관측소·선생님 중 한 쪽만 보여 준다(넓은 화면은 둘 다)
function setRole(role, save = true) {
  if (save) store.saveMe({ role });
  $('net-grid').dataset.role = role;
  $('role-station').setAttribute('aria-pressed', String(role === 'station'));
  $('role-teacher').setAttribute('aria-pressed', String(role === 'teacher'));
  if (role === 'teacher') renderStations();
  if (role === 'station' && scanner) stopCam(); // 숨은 웹캠이 켜진 채 남지 않게
}
$('role-station').addEventListener('click', () => setRole('station'));
$('role-teacher').addEventListener('click', () => setRole('teacher'));

// ---------- 시작 ----------
const TROUBLE = {
  full: '이 기기의 저장 공간이 꽉 찼어요. 새로 온 것은 화면에만 있고, 창을 닫거나 새로 고치면 사라져요. 안 쓰는 카드를 지우면 다시 저장해요.',
  blocked: '이 브라우저가 저장을 막아 두었어요. 창을 닫거나 새로 고치면 카드와 관측 결과가 사라져요.',
  strange: '저장된 값이 이 버전이 모르는 모양이라 건드리지 않고 두었어요. 지금 보이는 것은 창을 닫거나 새로 고치면 사라져요.',
};
/** 재는 중이거나 맞추는 중인지(새 판으로 바꾸지 않을 때) */
export const busy = () => !!(state.calibrating || state.station?.phase === 'wait' || state.source?.mic);

export function boot() {
  store.onTrouble((why) => { fact('save', TROUBLE[why]); toast(TROUBLE[why] || '다시 저장돼요.', 5000); });
  setInterval(() => store.trouble() && store.retry(), 5000);
  store.onOther(() => {
    for (const [id, now] of [['predict', store.predict()], ['st-name', store.me().name || '']]) if (document.activeElement !== $(id)) $(id).value = now;
    syncCards();
  });
  const lock = store.lock();
  if (lock && new Date(lock.at).toDateString() === new Date().toDateString()) state.station = { phase: 'done', ...lock };
  paintStation();
  setRole(me.role === 'teacher' ? 'teacher' : 'station', false);
  document.fonts?.ready.then(() => refresh(true)); // 글꼴이 늦게 오면 그림 안 글자도 새로 쓴다
  syncOverlays();
  $('start-sensor').focus();
  syncCards();
  resizeDrum();
  requestAnimationFrame(frame);
  // 시험·시연용: ?practice=1 이면 시작 화면을 건너뛰고 연습 모드
  if (new URLSearchParams(location.search).get('practice') === '1') startPractice();
}

// 자동 시험(test/e2e.py)이 내부 상태를 볼 수 있게 읽기 전용으로 연다.
window.__dsm = { state, detector };
