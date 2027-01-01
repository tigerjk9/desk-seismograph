import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeStation, decodeStation, toCsv } from '../js/codec.js';
import { placeNames } from '../js/network.js';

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

test('표로 저장: 한글 표시(BOM), 쉼표·따옴표·줄바꿈, 셈식으로 읽힐 글', () => {
  assert.equal(toCsv([['이름', 0.5, -1], ['가,나 "다"', '첫 줄\n둘째 줄', undefined]]), '\ufeff이름,0.5,-1\r\n"가,나 ""다""","첫 줄\n둘째 줄",\r\n');
  for (const bad of ['=1+1', '+1', '-1', '@SUM(A1)', ' =1', '\t=1', '＝1']) assert.ok(toCsv([[bad]]).startsWith("\ufeff'"), bad);
  assert.equal(toCsv([['=A1,2', '3-1모둠', 'a=b']]), '\ufeff"\'=A1,2",3-1모둠,a=b\r\n');
});

test('그래프 이름: 점 20개까지 서로도, 점과도 겹치지 않는다', () => {
  const box = { x0: 64, x1: 330, y0: 2, y1: 250, dot: 7, line: 18, wide: (n) => n.length * 12 };
  const apart = (a, b) => a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h;
  for (const [step, n, least] of [[40, 5, 5], [13, 20, 8], [2, 20, 3]]) {
    const dots = Array.from({ length: n }, (_, i) => ({ name: i % 3 ? `${i}모둠` : `복도 끝 창가 ${i}번`, x: 64 + i * step, y: 200 - 8 * ((i * 7) % 20) }));
    const out = placeNames(dots, box);
    assert.ok(out.length >= least, `${step}: ${out.length}`);
    out.forEach((a, i) => {
      assert.ok(a.x >= box.x0 && a.x + a.w <= box.x1 && a.y >= box.y0 && a.y + a.h <= box.y1);
      assert.ok(out.slice(i + 1).every((b) => apart(a, b)) && dots.every((d) => apart(a, { x: d.x - 7, y: d.y - 7, w: 14, h: 14 })));
    });
  }
});
