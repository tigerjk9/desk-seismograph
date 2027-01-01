import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HighPass, MotionFilter, calibrate, excess, feel, QuakeDetector, LiftWatch, byDistance, trendSentence } from '../js/signal.js';
import { DeviceSource } from '../js/sensor.js';

test('고역 통과: 일정한 중력(9.8)은 0으로 수렴한다', () => {
  const hp = new HighPass(1.2);
  let y = 0;
  for (let i = 0; i < 600; i++) y = hp.step(9.8, i / 60);
  assert.ok(Math.abs(y) < 1e-6);
});

test('고역 통과: 10Hz 떨림은 거의 그대로 통과한다', () => {
  const hp = new HighPass(1.2);
  let max = 0;
  for (let i = 0; i < 600; i++) {
    const t = i / 60;
    const y = hp.step(9.8 + Math.sin(2 * Math.PI * 10 * t), t);
    if (i > 120) max = Math.max(max, Math.abs(y));
  }
  assert.ok(max > 0.8 && max < 1.3, `max=${max}`);
});

test('세 축 필터: 눕힌 기기의 세로 떨림이 v로 나온다', () => {
  const f = new MotionFilter();
  let last;
  for (let i = 0; i < 300; i++) {
    const t = i / 60;
    last = f.step(0.1, -0.2, 9.8 + 0.5 * Math.sin(2 * Math.PI * 8 * t), t);
  }
  assert.ok(Math.abs(Math.abs(last.v) - last.mag) < 1e-9);
});

test('고요 맞추기: 문턱은 바닥 잡음보다 최소 0.03 위', () => {
  const n = calibrate(Array(180).fill(0.01));
  assert.equal(n.samples, 180);
  assert.ok(Math.abs(n.threshold - 0.04) < 1e-9);
  assert.equal(n.disturbed, false);
  const noisy = calibrate(Array.from({ length: 200 }, (_, i) => (i % 2 ? 0.02 : 0.06)));
  assert.ok(noisy.threshold > noisy.mean + 0.07);
  assert.equal(calibrate([]).threshold, 0.05);
});

test('고요 맞추기 중 한 번 툭 쳐도 문턱이 뛰지 않고, 다시 맞추기를 권한다', () => {
  const mags = Array.from({ length: 180 }, (_, i) => 0.003 + (i % 5) * 0.0005);
  for (let i = 100; i < 136; i++) mags[i] = 1.5 * Math.exp(-(i - 100) / 10); // 0.6초 두드림
  const n = calibrate(mags);
  assert.ok(n.threshold < 0.08, `threshold=${n.threshold}`);
  assert.equal(n.disturbed, true);
});

test('바닥 잡음 빼기는 0 아래로 내려가지 않는다', () => {
  assert.equal(excess(0.01, { mean: 0.02 }), 0);
  assert.ok(Math.abs(excess(0.5, { mean: 0.02 }) - 0.48) < 1e-12);
});

test('흔들림 단계', () => {
  assert.equal(feel(0).level, 0);
  assert.equal(feel(0.049).level, 0);
  assert.equal(feel(0.05).level, 1);
  assert.equal(feel(0.5).level, 3);
  assert.equal(feel(3).level, 5);
  assert.equal(feel(100).level, 7);
  assert.equal(typeof feel(1).label, 'string');
});

test('사건 찾기: 시작·가장 큰 값·지속·끝', () => {
  const d = new QuakeDetector({ threshold: 0.1, noiseMean: 0.02, quiet: 0.5 });
  const events = [];
  for (let i = 0; i < 300; i++) {
    const t = i / 60;
    const mag = t >= 1 && t < 2 ? 0.2 + (t > 1.5 && t < 1.52 ? 1 : 0) : 0.02;
    const e = d.push(t, mag);
    if (e) events.push(e);
  }
  assert.equal(events.length, 1);
  const e = events[0];
  assert.ok(Math.abs(e.start - 1) < 0.02);
  assert.ok(Math.abs(e.duration - 1) < 0.05, `duration=${e.duration}`);
  assert.ok(Math.abs(e.peak - 1.18) < 1e-9);
});

test('사건 찾기: 짧게 문턱 아래로 내려가도 한 사건으로 묶는다', () => {
  const d = new QuakeDetector({ threshold: 0.1, quiet: 0.6 });
  const out = [];
  for (let i = 0; i < 400; i++) {
    const t = i / 60;
    const on = (t >= 1 && t < 1.3) || (t >= 1.6 && t < 1.9);
    const e = d.push(t, on ? 0.5 : 0);
    if (e) out.push(e);
  }
  assert.equal(out.length, 1);
});

// ---------- 센서 흉내: 놓침과 가짜를 함께 센다 ----------
// 잡음(축마다 noise m/s²), 쿵(hits), 내내 흔들기(shake), 들쭉날쭉한 간격(jitter), 값을 내는 칸(q)
function play({ hz = 60, sec = 60, noise = () => 0.01, hits = [], shake = () => 0, jitter = 0, q = 0, skip = () => false, drop = () => false, seed = 7 }) {
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const f = new MotionFilter(), d = new QuakeDetector(), events = [], cal = [], seen = [];
  d.step = q;
  let ready = false;
  for (let t = 0; t < sec;) {
    t += (1 + (rnd() * 2 - 1) * jitter) / hz;
    if (drop(t)) continue;
    const a = [shake(t), 0, 9.84];
    for (const h of hits) {
      const s = t - h.at;
      if (s >= 0 && s < 4) a.forEach((_, i) => { a[i] += h.ax[i] * h.A * Math.exp(-s / h.tau) * Math.sin(2 * Math.PI * h.f * s + 1); });
    }
    const { mag } = f.step(...a.map((x) => { const y = x + noise(t) * gauss(); return q ? Math.round(y / q) * q : y; }), t);
    seen.push([t, mag]);
    if (t < 3) cal.push(mag);
    else if (!ready) { ready = true; d.setNoise(calibrate(cal)); } else for (let e = d.push(t, mag, skip(t)); e; e = d.take()) events.push(e);
  }
  d.flush();
  for (let e = d.take(); e; e = d.take()) events.push(e);
  return { events, d, top: (a, b) => Math.max(...seen.filter(([t]) => t > a && t < b).map(([, m]) => m)) };
}
const AX = [[1, 0, 0], [0, 0.6, 0.8], [0, 0, 1], [0.7, 0.7, 0.14]];
// 20Hz 기기는 꼭 10Hz인 떨림을 볼 수 없을 때가 있어(늘 0을 지날 때 잰다) 그 빠르기는 뺀다
const taps = (A, n, from = 6) => Array.from({ length: n }, (_, i) => ({ at: from + i * 3.37, A, f: [7.3, 8.7, 11.6, 9.2, 12.9, 6.4][i % 6], tau: 0.1 + (i % 4) * 0.06, ax: AX[i % 4] }));
const score = (events, hits) => {
  const real = hits.filter((h) => events.some((e) => e.start < h.at + 0.6 && e.end > h.at - 0.1)).length;
  return { miss: hits.length - real, fake: events.length - real };
};
const RATES = [[20, 0], [30, 0], [60, 0], [100, 0], [60, 0.9]];
test('표: 고요한 10분에 가짜 지진 0 (잡음 0.005~0.05, 20~100Hz, 들쭉날쭉, 0.1 반올림)', () => {
  for (const n of [0.005, 0.01, 0.02, 0.03, 0.05]) for (const [hz, jitter] of RATES) assert.equal(play({ hz, jitter, noise: () => n, sec: 603 }).events.length, 0, `잡음 ${n} ${hz}Hz`);
  for (const n of [0.005, 0.01, 0.02]) assert.equal(play({ q: 0.1, noise: () => n, sec: 303 }).events.length, 0, `반올림 ${n}`);
  for (const n of [0.02, 0.05, 0.1]) assert.equal(play({ noise: (t) => (t < 10 ? 0.01 : n), sec: 303 }).events.length, 0, `시끄러워진 바닥 ${n}`);
});
test('표: 쿵은 놓치지도 더 세지도 않는다 (0.3~20 m/s², 가로·세로·비스듬히)', () => {
  for (const [n, As] of [[0.005, [0.3, 2, 20]], [0.01, [0.3, 1, 5, 20]], [0.02, [1, 5]], [0.05, [2, 20]]]) {
    for (const A of As) for (const [hz, jitter] of RATES) {
      const hits = taps(A, 16);
      assert.deepEqual(score(play({ hz, jitter, noise: () => n, hits, sec: 64 }).events, hits), { miss: 0, fake: 0 }, `잡음 ${n} 세기 ${A} ${hz}Hz`);
    }
  }
});
test('맞춘 뒤 교실이 시끄러워지거나 조용해져도 따라간다', () => {
  for (const n of [0.015, 0.02, 0.03, 0.05]) for (const hz of [20, 60, 100]) {
    const hits = taps(2, 8, 35);
    const { miss, fake } = score(play({ hz, noise: (t) => (t < 10 ? 0.01 : n), hits, sec: 64 }).events, hits);
    assert.ok(miss === 0 && fake <= 1, `잡음 ${n} ${hz}Hz 놓침 ${miss} 가짜 ${fake}`);
  }
  const hits = taps(0.2, 8, 25);
  assert.deepEqual(score(play({ noise: (t) => (t < 10 ? 0.05 : 0.005), hits, sec: 55 }).events, hits), { miss: 0, fake: 0 });
});
test('의자 끌기와 긴 지진은 한 장으로 남는다(바닥으로 삼키지 않는다). 75초를 넘으면 그때까지를 남긴다', () => {
  for (const [len, A, wave] of [[10, 0.15, 0.4], [10, 1, 0.4], [45, 1, 0.4], [20, 0.25, 0], [90, 1, 0], [200, 3, 0.4]]) {
    const { events } = play({ sec: len + 12, shake: (t) => (t > 6 && t < 6 + len ? A * (1 + wave * Math.sin(2.3 * t)) * Math.sin(2 * Math.PI * 9 * t) : 0) });
    assert.ok(events.length === 1 && Math.abs(events[0].duration - Math.min(len, 75.5)) < 0.6, `${len}초 → ${events.map((e) => e.duration.toFixed(1))}`);
  }
});
test('표본이 끊기면 그 앞에서 닫고, 끊긴 시간을 길이에 넣지 않는다', () => {
  const { events } = play({ sec: 400, shake: (t) => (t > 6 && t < 300.5 ? Math.sin(2 * Math.PI * 9 * t) : 0), drop: (t) => t > 8 && t < 300 });
  assert.deepEqual(events.map((e) => Math.round(e.duration * 2) / 2), [2, 0.5]);
});
test('지진 도중 손이 닿아도 둘로 나뉘지 않고, 손이 닿은 떨림만으로는 시작하지 않는다', () => {
  const shake = (t) => (t > 6 && t < 11 ? 2 * Math.sin(2 * Math.PI * 9 * t) : 0);
  assert.deepEqual(play({ sec: 20, shake, skip: (t) => t > 7.2 && t < 8.4 }).events.map((e) => Math.round(e.duration)), [5]);
  assert.equal(play({ sec: 20, hits: taps(3, 1, 7), skip: (t) => t > 6.8 && t < 8.1 }).events.length, 0);
});
test('표: 짧고 센 쿵(10~80Hz, 0.01~0.1초)의 카드 값은 그림 꼭대기와 같다. 한 표본만 튄 것도', () => {
  for (const q of [0, 0.1]) for (const hz of [20, 30, 60, 100]) for (const A of [1, 2, 5]) for (const tau of [0.01, 0.03, 0.1]) {
    const hits = [10, 20, 30, 50, 80].map((f, i) => ({ at: 6 + i * 3.0371, A, f, tau, ax: AX[i % 4] }));
    const { events, top } = play({ hz, q, hits, sec: 22 });
    for (const h of hits) {
      const drawn = top(h.at - 0.02, h.at + 0.6), e = events.find((x) => x.start < h.at + 0.6 && x.end > h.at - 0.1);
      if (drawn >= 0.2) assert.ok(e && Math.abs(e.peak - drawn) < 0.1 * drawn, `칸 ${q} ${hz}Hz 세기 ${A} 쿵 ${h.f}Hz ${tau}초: 그림 ${drawn} 카드 ${e?.peak}`);
    }
  }
  const { events, top } = play({ sec: 20, shake: (t) => (t > 10 && t < 10.016 ? 5 : 0) }); // 짧은 쿵과 가릴 수 없어 지진으로 두되, 값은 그림대로
  assert.ok(events.length === 1 && Math.abs(events[0].peak - top(9, 11)) < 0.05);
});
test('0.1 칸 기기: 가짜 없이, 화면에 적는 만큼(문턱+0.05)부터는 놓치지 않는다', () => {
  for (const bias of [0, 0.02]) for (const n of [0.005, 0.01]) for (const A of [0.2, 0.3]) {
    const hits = taps(A, 16);
    const { events, d, top } = play({ q: 0.1, noise: () => n, shake: () => bias, hits, sec: 64 });
    const missed = hits.filter((h) => top(h.at, h.at + 0.6) >= Math.ceil((d.high + 0.05) * 20) / 20 && score(events, [h]).miss);
    assert.deepEqual([missed.length, score(events, hits).fake], [0, 0], `치우침 ${bias} 잡음 ${n} 쿵 ${A}`);
  }
  const src = new DeviceSource(() => {});
  for (const z of [0, 0, 1.2]) src.handle({ acceleration: { x: 0, y: 0, z }, accelerationIncludingGravity: null });
  assert.equal(src.step, 0.1); // 첫 변화가 센 쿵이어도 한 칸을 1.2로 보지 않는다
});
test('기기를 든 것과 센 쿵을 가린다', () => {
  const held = (g) => { const w = new LiftWatch(); let n = 0; for (let t = 0; t < 12; t += 1 / 60) if (w.step(g(t), t)) n += 1; return n / 60; };
  const tilt = (t) => { const a = Math.min(1, Math.max(0, t - 5)); return [9.81 * Math.sin(a), 0, 9.81 * Math.cos(a)]; };
  assert.ok(held(tilt) > 1, '기울이며 들기');
  assert.ok(held((t) => [0, 0, 9.81 + (t > 5 && t < 8 ? 3 * Math.sin(2 * Math.PI * 1.5 * t) : 0)]) > 2, '평평하게 들고 걷기');
  for (const f of [6, 10, 14]) assert.equal(held((t) => [0, 0, 9.81 + (t > 5 ? 20 * Math.exp((5 - t) / 0.2) * Math.sin(2 * Math.PI * f * (t - 5) + 1) : 0)]), 0, `쿵 ${f}Hz`);
});

test('지진 뒤 곧 기기를 들면 들기 전 값으로 남고, 너무 빠르면 놓쳤다고 알린다. 그냥 든 것은 카드가 아니다', () => {
  const smooth = (x) => { const k = Math.min(1, Math.max(0, x)); return k * k * (3 - 2 * k); };
  // 쿵(wait 초 뒤에 듦, 없으면 그냥 들기) → 손 떨림과 함께 dur 초에 걸쳐 기울여 들고 6초 뒤 내려놓는다
  const lift = (hz, dur, wait) => {
    const up = 8.01, events = [], f = new MotionFilter(), w = new LiftWatch(), d = new QuakeDetector({ threshold: 0.06 });
    let held = false, from = Infinity, lost = false, top = 0;
    for (let t = 0; t < 20; t += 1 / hz) {
      const a = 0.4 * (smooth((t - up) / dur) - smooth((t - up - 6) / dur)), s = t - up + wait, hand = t > up && t < up + 6 + dur ? smooth((t - up) / 0.3) : 0;
      const g = [9.81 * Math.sin(a) + 0.3 * hand * Math.sin(11 * t), 0.2 * hand * Math.sin(13 * t), 9.81 * Math.cos(a) + 0.8 * hand * Math.sin(12 * t) + (s > 0 ? 1.5 * Math.exp(-s / 0.1) * Math.sin(2 * Math.PI * 9 * s + 1) : 0)];
      const { mag } = f.step(...g, t), now = w.step(g, t);
      if (t > 3 && t < up) top = Math.max(top, mag);
      if (now && !held) { from = w.from; lost = d.cut(t - 0.8, from); } else if (held && !now) from = Infinity;
      held = now;
      if (t > 3) for (let e = d.push(t, mag, t >= from); e; e = d.take()) events.push(e);
    }
    return { events, lost, ok: events.length === 1 && Math.abs(events[0].peak - top) < 0.01 && events[0].duration < wait };
  };
  for (const hz of [20, 60, 100]) for (const dur of [0.4, 1, 2]) {
    assert.equal(lift(hz, dur).events.length, 0, `그냥 들기 ${hz}Hz ${dur}초`);
    for (const wait of [0.7, 0.9, 1.2]) assert.ok(lift(hz, dur, wait).ok, `${hz}Hz ${dur}초에 들기, ${wait}초 뒤`);
    const soon = lift(hz, dur, 0.3);
    assert.ok(soon.lost || soon.ok, `${hz}Hz ${dur}초에 들기, 0.3초 뒤`);
  }
});

test('추세: 이웃끼리 견준 사실만 말한다', () => {
  const say = (...ys) => trendSentence(ys.map(([distance, peak]) => ({ distance, peak })));
  assert.match(say([0, 3], [2, 0.8], [4, 0.3], [6, 0.15], [8, 0.1]), /약해졌어요.*4번 모두/);
  assert.match(say([0, 5], [2, 0.1], [4, 0.12], [6, 0.15], [8, 0.2]), /말하기 어려워요.*4번 가운데 1번은 먼 쪽이 작았고, 2번은 먼 쪽이 컸고, 1번은 거의 같았어요/);
  assert.match(say([1, 0.5], [3, 0.5], [5, 0.498]), /거의 같아요/);
  assert.match(say([0, 0], [2, 0], [4, 0]), /거의 흔들리지 않았어요/);
  assert.match(say([0, 1], [2, 1.5], [4, 2]), /오히려 커졌어요/);
  for (const [lead, ...lists] of [
    ['멀어질수록 대체로 약해졌지만 1곳은 먼 쪽이 더 컸어요.', [5, 2, 0.8, 1, 0.3, 0.1], [3.1, 1.2, 0.5, 0.6, 0.12]],
    ['멀어질수록 대체로 커졌지만 1곳은 먼 쪽이 더 작았어요.', [0.1, 0.3, 1, 0.8, 2, 5], [0.12, 0.6, 0.5, 1.2, 3.1]],
    ['멀어질수록 약해졌다고 말하기 어려워요.', [1, 0.3, 0.9, 0.2, 0.8, 0.1], [0.1, 0.8, 0.2, 0.9, 0.3, 1]],
    ['이웃한 곳끼리는 거의 같은 데가 많아요. 가장 먼 곳은 가장 가까운 곳보다 커요.', [0.5, 0.5, 0.5, 0.7]],
    ['이웃한 곳끼리는 거의 같은 데가 많아요. 가장 먼 곳은 가장 가까운 곳보다 작아요.', [0.7, 0.5, 0.5, 0.5]],
  ]) for (const ys of lists) assert.ok(say(...ys.map((y, i) => [i, y])).startsWith(lead), `${ys}`);
  assert.match(say([0, 1], [2, 0.5]), /두 곳에서는 멀어질수록 약해졌어요/);
  assert.match(say([0, 0.5], [4, 0.5]), /두 곳의 흔들림이 거의 같아요/);
  assert.match(say([2, 1], [2, 0.9], [6, 0.2]), /두 곳에서는/); // 세 대여도 거리는 둘
  assert.match(say([0, 1], [0, 2]), /서로 다른 거리/);
  assert.deepEqual(byDistance([{ distance: 2, peak: 1 }, { distance: 0, peak: 3 }, { distance: 2, peak: 2 }]), [{ x: 0, y: 3 }, { x: 2, y: 1.5 }]);
});
