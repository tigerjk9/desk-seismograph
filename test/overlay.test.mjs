import { test } from 'node:test';
import assert from 'node:assert/strict';
import { josa, sampleTrace, traceDt, peakIndex, alignShift, shakeTotal, compareSentence, defaultPair, cardLabel, TRACE_DT } from '../js/overlay.js';

test('구간을 0.02초 칸으로 묶고 칸마다 부호 있는 가장 큰 값', () => {
  const ts = [], vs = [];
  for (let i = 0; i < 120; i++) { ts.push(i / 60); vs.push(i === 30 ? -2 : 0.1 * Math.sin(i)); }
  const tr = sampleTrace(ts, vs, 0, 1);
  assert.equal(tr.length, 50);
  assert.equal(tr[peakIndex(tr)], -2);
  assert.equal(peakIndex(tr), Math.floor(0.5 / TRACE_DT));
});

test('너무 긴 구간은 30초에서 자른다', () => {
  assert.equal(sampleTrace([0], [1], 0, 100).length, 1500);
});

test('옛 카드(dt 없음)는 길이로 dt를 어림', () => {
  assert.ok(Math.abs(traceDt({ duration: 1.2, trace: Array(80).fill(0) }) - 0.025) < 1e-12);
  assert.equal(traceDt({ dt: 0.02, trace: [] }), 0.02);
});

test('맞추기: 가장 큰 값 / 시작', () => {
  const c = { dt: 0.02, trace: [0, 0, 0, 3, 1] };
  assert.ok(Math.abs(alignShift(c, 'peak') - 0.07) < 1e-12);
  assert.equal(alignShift(c, 'start'), 0.3);
});

test('흔들림 총량', () => {
  assert.ok(Math.abs(shakeTotal({ dt: 0.5, trace: [1, -1, 2] }) - 2) < 1e-12);
});

test('견주는 문장', () => {
  const A = { peak: 2, duration: 1.5, dt: 0.02, trace: [2] };
  assert.match(compareSentence(A, { peak: 0.5, duration: 0.7, dt: 0.02, trace: [0.5] }, '책상 위', '내진 모형 위'), /75% 작아요.*0\.8초 짧아요/);
  assert.match(compareSentence(A, { peak: 3, duration: 2.5, dt: 0.02, trace: [3] }), /50% 커요.*1\.0초 길어요/);
  assert.match(compareSentence(A, { peak: 1.95, duration: 1.52, dt: 0.02, trace: [1] }), /거의 같아요.*비슷해요/);
  assert.match(compareSentence({ peak: 0, duration: 0, trace: [] }, A), /견줄 수 없어요/);
  assert.match(compareSentence(A, { peak: 5, duration: 1.5, dt: 0.02, trace: [5] }), /약 2\.5배 커요/);
  assert.match(compareSentence(A, { peak: 1.95, duration: 1.5, dt: 0.02, trace: [1] }, '의자'), /흔들림이 의자와 거의 같아요/);
});

test('처음 고를 두 카드', () => {
  const cards = [
    { id: 'a', at: 1, place: '책상 위' }, { id: 'b', at: 2, place: '내진 모형 위' }, { id: 'c', at: 3, place: '그 밖' },
  ];
  assert.deepEqual(defaultPair(cards), ['a', 'b']);
  assert.deepEqual(defaultPair([{ id: 'x', at: 1 }, { id: 'y', at: 2 }]), ['x', 'y']);
  assert.deepEqual(defaultPair([{ id: 'x', at: 1 }]), ['x', 'x']);
  assert.deepEqual(defaultPair([]), [null, null]);
  assert.equal(cardLabel({ name: '쿵', place: '책상 위', peak: 1.234 }), '쿵 · 책상 위 · 1.23');
});

test('조사 고르기', () => {
  assert.equal(josa('내진 모형 위', '은', '는'), '내진 모형 위는');
  assert.equal(josa('책상', '은', '는'), '책상은');
  assert.equal(josa('바닥', '과', '와'), '바닥과');
  assert.equal(josa('B', '은', '는'), 'B는');
  assert.equal(josa('A', '과', '와'), 'A와');
  assert.equal(josa('사과 3', '은', '는'), '사과 3은');
  assert.equal(josa('사과 2', '은', '는'), '사과 2는');
  assert.equal(josa('관측소 L', '은', '는'), '관측소 L은');
  assert.equal(josa('Book drop', '은', '는'), 'Book drop은(는)');
  assert.equal(josa('높이 30m', '은', '는'), '높이 30m은(는)');
  assert.equal(josa('', '은', '는'), '은(는)');
  assert.match(compareSentence({ peak: 2, duration: 1, trace: [2], dt: 0.02 }, { peak: 1, duration: 1, trace: [1], dt: 0.02 }, '책상 위', '내진 모형 위'), /^내진 모형 위는 /);
});
