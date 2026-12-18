import { test } from 'node:test';
import assert from 'node:assert/strict';

// node에는 localStorage가 없다 → 저장이 늘 실패하는 브라우저와 같다(메모리 사본으로 돌아야 함)
const { store, upsertStation } = await import('../js/store.js');

test('저장소가 없어도 메모리 사본으로 돌고, 실패를 한 번 알린다', () => {
  let told = 0;
  store.onFail(() => told++);
  assert.equal(store.saveCards([{ id: 'a', name: 'x', peak: 1, duration: 1, level: 4, at: 1 }]), false);
  assert.equal(store.cards().length, 1);
  store.saveCards([]);
  assert.equal(told, 1);
});

test('깨진 카드·관측소 값은 걸러 낸다', () => {
  store.saveCards([{ name: 'ok', peak: 1, duration: 0.5, level: 4, at: 1 }, { name: 'bad' }, null, 3]);
  assert.deepEqual(store.cards().map((c) => c.name), ['ok']);
  store.saveStations([{ name: 'a', distance: 1, peak: 0.2, duration: 0 }, { name: 'b', distance: 'x', peak: 1, duration: 0 }]);
  assert.deepEqual(store.stations().map((s) => s.name), ['a']);
  store.saveCards([{ name: 'str', peak: '1.2', duration: 1, level: 4, at: 1 }]);
  assert.equal(store.cards().length, 0); // 문자열 숫자도 거른다
});

test('관측소 넣기: 같은 이름·같은 거리는 바꾸고, 거리가 다르면 따로 둔다', () => {
  let r = upsertStation([], { name: '관측소', distance: 2, peak: 1, duration: 0 });
  r = upsertStation(r.list, { name: '관측소', distance: 2, peak: 0.5, duration: 0 });
  assert.equal(r.replaced, true);
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].peak, 0.5);
  r = upsertStation(r.list, { name: '관측소', distance: 6, peak: 0.2, duration: 0 });
  assert.equal(r.renamed, true);
  assert.deepEqual(r.list.map((s) => s.name), ['관측소', '관측소 · 6m']);
});
