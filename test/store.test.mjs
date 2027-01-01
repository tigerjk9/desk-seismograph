import { test } from 'node:test';
import assert from 'node:assert/strict';

// node에는 localStorage가 없다 → 처음에는 저장이 늘 실패하는 브라우저와 같다(메모리로 돌아야 함)
const { store, upsertStation, evict, MAX_STATIONS } = await import('../js/store.js');
const card = (id, peak = 1, more = {}) => ({ id, no: 1, name: `${id} 지진`, peak, duration: 1, level: 4, at: Number(id.replace(/\D/g, '')) || 1, ...more });
const ids = () => store.cards().map((c) => c.id);
const add = (...cs) => store.change('cards', (l) => [...l, ...cs]);

/** 글 길이 한도가 있는 가짜 저장소 */
function fakeDisk() {
  const m = new Map();
  globalThis.localStorage = {
    limit: Infinity,
    getItem: (k) => m.get(k) ?? null,
    setItem(k, v) { if (v.length > this.limit) throw Object.assign(new Error(), { name: 'QuotaExceededError' }); m.set(k, v); },
  };
  return { m, cards: () => JSON.parse(m.get('dsm.cards.v1') ?? '[]') };
}

test('저장소가 막혀도 메모리로 돌고, 그렇다고 알린다. 다시 되면 밀린 것을 쓰고 알림을 거둔다', () => {
  const told = [];
  store.onTrouble((w) => told.push(w));
  assert.equal(add(card('c1')), false);
  add(card('c2'));
  assert.deepEqual([ids(), told], [['c1', 'c2'], ['blocked']]);
  const d = fakeDisk();
  store.retry();
  assert.deepEqual([d.cards().map((c) => c.id), told], [['c1', 'c2'], ['blocked', '']]);
});

test('다른 창이 쓴 것 위에 일 하나만 얹는다', () => {
  const d = fakeDisk();
  add(card('c1'), card('c2'));
  d.m.set('dsm.cards.v1', JSON.stringify([...d.cards(), card('c3')])); // 다른 창이 한 장 담음
  store.change('cards', (l) => l.filter((c) => c.id !== 'c1'));
  assert.deepEqual(d.cards().map((c) => c.id), ['c2', 'c3']);
  store.change('cards', (l) => l.map((c) => (c.id === 'c2' ? { ...c, what: '문 닫기' } : c)));
  assert.deepEqual(d.cards().map((c) => c.what), ['문 닫기', undefined]);
});

test('꽉 차면 못 쓴 것만 들고 있고, 다른 창 것과 합쳐지고, 자리가 나면 쓴다', () => {
  const d = fakeDisk();
  add(card('c1'), card('c2'));
  localStorage.limit = 10;
  assert.equal(add(card('c4')), false);
  store.change('cards', (l) => l.filter((c) => c.id !== 'c1'));
  assert.equal(store.trouble(), 'full');
  d.m.set('dsm.cards.v1', JSON.stringify([...d.cards(), card('c3')]));
  assert.deepEqual(ids(), ['c2', 'c3', 'c4']);
  localStorage.limit = Infinity;
  add(card('c5'));
  assert.deepEqual([d.cards().map((c) => c.id), store.trouble()], [['c2', 'c3', 'c4', 'c5'], '']);
});

test('모르는 값은 덮지 않고, 깨진 글은 옆에 옮겨 둔다', () => {
  const d = fakeDisk();
  const next = '{"v":2,"cards":[{"a":1}]}';
  d.m.set('dsm.cards.v1', next);
  assert.equal(add(card('c1')), false);
  assert.deepEqual([d.m.get('dsm.cards.v1'), ids(), store.trouble()], [next, ['c1'], 'strange']);
  d.m.set('dsm.cards.v1', '{깨짐');
  assert.equal(store.change('cards', (l) => l), true);
  assert.equal(d.m.get('dsm.cards.v1.broken'), '{깨짐');
  d.m.set('dsm.cards.v1', JSON.stringify([card('c1'), { kind: '새것' }, null, { ...card('c9'), peak: '1.2' }]));
  assert.deepEqual(ids(), ['c1']);
  add(card('c2'));
  assert.deepEqual(d.cards().map((c) => c.id ?? c.kind), ['c1', 'c2', '새것', 'c9']);
  d.m.set('dsm.cards.v1', JSON.stringify([{ ...card('x5'), id: undefined }])); // id 가 없는 옛 카드도 지울 수 있게 이름을 준다
  assert.equal(ids()[0], '5|x5 지진');
});

test('카드가 넘치면 이름 없고 작은 것부터 뺀다', () => {
  const list = [card('a1', 9), card('a2', 0.1, { what: '문 닫기' }), card('a3', 0.3), card('a4', 0.2, { what: '문 닫기', guess: true }), card('a5', 0.01)];
  const r = evict(list, 3);
  assert.deepEqual([r.list.map((c) => c.id), r.out.map((c) => c.id)], [['a1', 'a2', 'a5'], ['a4', 'a3']]);
  const named = Array.from({ length: 5 }, (_, i) => card(`n${i}`, 1, { what: '문 닫기' }));
  assert.equal(evict(named, 3).list.length, 5); // 이름 붙인 것뿐이면 아무것도 빼지 않는다
});

test('잠근 값: 새로 고친 뒤에도 더 큰 지진을 기억하고, 깨진 것은 버린다', () => {
  const got = { peak: 1, duration: 1, at: 5 };
  const back = (l) => { fakeDisk(); store.saveLock(l); return [store.lock()?.peak, store.lock()?.more?.peak]; };
  assert.deepEqual([back({ ...got, more: { ...got, peak: 2 } }), back({ ...got, more: { peak: '2' } }), back(got), back({ peak: 1 })], [[1, 2], [1, undefined], [1, undefined], [undefined, undefined]]);
});

test('관측소 받기: 이름이 같을 때', () => {
  const T = 1800000000000;
  const st = (name, distance, peak, sec, more) => ({ name, distance, peak, duration: 1, at: T + sec * 1000, ...more });
  let l = [];
  const take = (x) => { const r = upsertStation(l, x); l = r.list; return r.how; };
  const now = () => l.map((s) => `${s.name}=${s.distance}m ${s.peak}`);
  assert.equal(take(st('3모둠', 2, 1, 0)), 'new');
  assert.equal(take(st('3모둠', 2, 1, 0)), 'same');
  assert.equal(take(st('3모둠', 2.5, 1, 0)), 'fixed'); // 같은 측정의 거리만 고침
  assert.equal(take(st('3모둠', 4, 0.5, 60)), 'also'); // 옮겨 가며 재면 둘 다 둔다
  assert.deepEqual(now(), ['3모둠=2.5m 1', '3모둠 · 4m=4m 0.5']);
  assert.equal(take(st('3모둠', 4, 0.5, 60)), 'same');
  assert.equal(take(st('3모둠', 4, 0.7, 120)), 'again');
  assert.equal(take(st('3모둠', 4, 0.5, 60)), 'old'); // 옛 QR은 새 값을 덮지 않는다
  assert.equal(take(st('3모둠', 6, 0.2, 121)), 'apart'); // 같은 지진을 잰 다른 기기
  assert.equal(take(st('3모둠', 4, 0.6, 122)), 'apart');
  assert.deepEqual(now(), ['3모둠=2.5m 1', '3모둠 · 4m=4m 0.7', '3모둠 · 4m (2)=4m 0.6', '3모둠 · 6m=6m 0.2']);
  assert.deepEqual([take(st('3모둠', 4, 0.9, 200)), take(st('3모둠', 4, 0.8, 202))], ['again', 'again']); // 두 기기가 다시 재면 앞의 두 행만 바뀐다
  assert.deepEqual(now(), ['3모둠=2.5m 1', '3모둠 · 4m=4m 0.9', '3모둠 · 4m (2)=4m 0.8', '3모둠 · 6m=6m 0.2']);
  assert.equal(take(st('3모둠', 6, 0.1, 123, { manual: true })), 'again'); // 손으로 바로 고쳐 적은 것
  assert.equal(upsertStation([st('3모둠', 4, 1, 60)], st('3모둠', 2, 1, 0)).old, undefined); // 늦게 온 옛 자리는 '앞 자리'를 빼자고 하지 않는다
  for (let i = 0; l.length < MAX_STATIONS; i++) take(st(`s${i}`, i, 1, i * 100));
  assert.deepEqual([take(st('더', 1, 1, 0)), l.length], ['full', MAX_STATIONS]);
});
