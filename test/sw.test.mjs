import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// 서비스 워커는 VERSION이 바뀌어야 새 판을 받는다. VERSION을 담는 파일들의 지문으로 두어,
// 파일을 고치고 VERSION을 안 바꾸면(학생들이 옛 판에 머무름) 여기서 막는다.
const root = new URL('../', import.meta.url);
const sw = readFileSync(new URL('sw.js', root), 'utf8');

test('sw.js의 VERSION이 담는 파일들의 지문과 같다', () => {
  const list = [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(list.length > 10);
  const h = createHash('sha256');
  for (const p of list) {
    h.update(p + '\0');
    h.update(readFileSync(new URL(p, root)));
  }
  const want = 'dsm-' + h.digest('hex').slice(0, 10);
  const have = sw.match(/const VERSION = '([^']+)'/)[1];
  assert.equal(have, want, `파일이 바뀌었어요. sw.js의 VERSION을 '${want}'(으)로 바꿔 주세요.`);
});
