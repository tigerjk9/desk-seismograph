import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HighPass, MotionFilter, calibrate, excess, feel, QuakeDetector, linearFit, trendSentence } from '../js/signal.js';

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
  assert.ok(Math.abs(last.v) <= last.mag + 1e-9);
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

test('규모 느낌 단계', () => {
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

test('직선 맞추기와 추세 문장', () => {
  const fit = linearFit([{ x: 0, y: 2 }, { x: 2, y: 1.6 }, { x: 4, y: 1.2 }, { x: 6, y: 0.8 }]);
  assert.ok(Math.abs(fit.slope + 0.2) < 1e-12);
  assert.ok(Math.abs(fit.r + 1) < 1e-12);
  assert.match(trendSentence(fit), /약해져요.*0\.20 m\/s²씩 작아졌어요/);
  assert.equal(linearFit([{ x: 1, y: 1 }]), null);
  assert.equal(linearFit([{ x: 1, y: 1 }, { x: 1, y: 2 }]), null);
  assert.match(trendSentence(null), /두 곳 이상/);
  assert.match(trendSentence(linearFit([{ x: 0, y: 1 }, { x: 2, y: 0.5 }])), /두 곳에서는 멀어질수록 약해졌어요/);
  assert.match(trendSentence(linearFit([{ x: 0, y: 1 }, { x: 2, y: 1.5 }, { x: 4, y: 2 }])), /커졌어요/);
});
