import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeStation, decodeStation } from '../js/codec.js';

test('관측소 결과 왕복(한글 이름 포함)', () => {
  const s = encodeStation({ name: '복도 3번', distance: 4, peak: 0.4567, duration: 1.234, at: 1766000000123 });
  assert.match(s, /^DSM1;[\x20-\x7e]+$/); // QR 안 글자는 모두 ASCII
  const d = decodeStation(s);
  assert.deepEqual(d, { name: '복도 3번', distance: 4, peak: 0.457, duration: 1.23, at: 1766000000000 });
});

test('엉뚱한 글자열은 null', () => {
  for (const bad of ['DSM1;a;;;;', 'DSM1;' + 'a'.repeat(30) + ';1;1;1;1', '', 'hello', 'DSM1;a;b;c;d;e', 'DSM2;a;1;1;1;1', 'DSM1;%E0;1;1;1;1', 'DSM1;a;-1;1;1;1', 'DSM1;a;1;999;1;1', null, 42]) {
    assert.equal(decodeStation(bad), null, String(bad));
  }
});

test('이름이 비면 기본 이름', () => {
  assert.equal(decodeStation(encodeStation({ name: '', distance: 1, peak: 0, duration: 0, at: 0 })).name, '관측소');
});
