import { test } from 'node:test';
import assert from 'node:assert/strict';
import { josa, sampleTrace, traceDt, peakIndex, alignShift, shakeTotal, compareSentence, defaultPair, cardLabel, traceStep, groupStats, pairWarning, TRACE_DT } from '../js/overlay.js';

test('구간을 0.02초 칸으로 묶고 칸마다 부호 있는 가장 큰 값', () => {
  const ts = [], vs = [];
  for (let i = 0; i < 120; i++) { ts.push(i / 60); vs.push(i === 30 ? -2 : 0.1 * Math.sin(i)); }
  const tr = sampleTrace(ts, vs, 0, 1);
  assert.equal(tr.length, 50);
  assert.equal(tr[peakIndex(tr)], -2);
  assert.equal(peakIndex(tr), Math.floor(0.5 / TRACE_DT));
});

test('긴 지진은 자르지 않고 칸을 넓혀 전체를 담는다', () => {
  const dt = traceStep(100), tr = sampleTrace([0, 90], [1, 5], 0, 100, dt);
  assert.ok(tr.length <= 1500 && tr.length * dt > 99 && tr.includes(5), `${tr.length}칸 × ${dt}초`);
});

test('20Hz 기기도 빗살 없이 잇고, 끊긴 곳은 비워 둔다', () => {
  const ts = Array.from({ length: 21 }, (_, i) => i / 20).filter((t) => t < 0.3 || t > 0.7);
  const tr = sampleTrace(ts, ts.map(() => 1), 0, 1);
  assert.ok(tr.slice(0, 12).every(Boolean) && tr.slice(18, 30).every((v) => v === 0) && tr.slice(38, 47).every(Boolean), tr.join());
});

test('이어받기만 한 이름은 묶음에 넣지 않고, 옛 카드와 겹치면 알린다', () => {
  const c = (id, more) => ({ id, no: 1, name: id, what: '책 떨어뜨리기', place: '책상 위', peak: 1, duration: 1, at: 1, dt: 0.02, axes: 3, trace: [0, 1], ...more });
  assert.deepEqual(groupStats([c('a'), c('b'), c('c', { peak: 0.1, guess: true })]).map((g) => [g.n, g.mean]), [[2, 1]]);
  assert.match(pairWarning(c('a'), c('b', { axes: undefined, place: '바닥' })), /예전/);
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

test('같은 방법끼리 짝짓기·알림·묶음', async () => {
  const { defaultPair, pairWarning, groupStats, cardTitle } = await import('../js/overlay.js');
  const cards = [
    { id: 'd1', at: 1, place: '책상 위', what: '책 떨어뜨리기', peak: 2 },
    { id: 'd2', at: 2, place: '책상 위', what: '의자 끌기', peak: 0.5 },
    { id: 'm1', at: 3, place: '내진 모형 위', what: '책 떨어뜨리기', peak: 0.8 },
  ];
  // 가장 최근 '책상 위'(의자 끌기)가 아니라 같은 방법(책 떨어뜨리기) 카드와 짝짓는다
  assert.deepEqual(defaultPair(cards), ['d1', 'm1']);
  assert.equal(pairWarning(cards[0], cards[2]), '');
  assert.match(pairWarning(cards[1], cards[2]), /방법이 달라요/);
  assert.equal(pairWarning({ what: '' }, cards[2]), '');
  const g = groupStats([...cards, { id: 'd3', at: 4, place: '책상 위', what: '책 떨어뜨리기', peak: 1 }]);
  assert.equal(g.length, 1);
  assert.deepEqual([g[0].what, g[0].place, g[0].n, g[0].mean, g[0].min, g[0].max], ['책 떨어뜨리기', '책상 위', 2, 1.5, 1, 2]);
  assert.equal(cardTitle({ no: 3, name: '3번째 지진', what: '문 닫기' }), '3번째 · 문 닫기');
  assert.equal(cardTitle({ no: 3, name: '3번째 지진', what: '' }), '3번째 지진');
  assert.equal(cardTitle({ name: '12:00:01 지진', what: '옛 카드 설명' }), '12:00:01 지진');
});
