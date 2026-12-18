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

test('SHELL에 앱이 불러오는 파일이 모두 들어 있다(빠지면 오프라인에서 안 열리고 판이 섞인다)', () => {
  const shell = new Set([...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
  const need = new Set();
  const add = (rel, base) => {
    if (/^(https?:|data:|#|mailto:)/.test(rel)) return;
    need.add('.' + new URL(rel, new URL(base, 'https://x/')).pathname);
  };
  const html = readFileSync(new URL('index.html', root), 'utf8');
  for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) add(m[1], '/index.html');
  const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', root), 'utf8'));
  for (const ic of manifest.icons || []) add(ic.src, '/manifest.webmanifest');
  // 스크립트가 부르는 파일: import … from '…', import('…'), new URL('…', import.meta.url)
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(new URL(file, root), 'utf8');
    const refs = [
      ...src.matchAll(/\bfrom\s+'([^']+)'/g),
      ...src.matchAll(/\bimport\s*\(\s*'([^']+)'/g),
      ...src.matchAll(/new URL\(\s*'([^']+)'\s*,\s*import\.meta\.url/g),
    ].map((m) => m[1]);
    for (const r of refs) {
      const p = '.' + new URL(r, new URL(file.slice(1), 'https://x/')).pathname;
      need.add(p);
      if (/\.m?js$/.test(p) && !p.startsWith('./vendor/')) walk(p);
    }
  };
  for (const p of [...need]) if (/^\.\/js\/.*\.js$/.test(p)) walk(p);
  const missing = [...need].filter((p) => !shell.has(p));
  assert.deepEqual(missing, [], `sw.js의 SHELL에 빠진 파일: ${missing.join(', ')}`);
  assert.ok(need.has('./js/overlay.js') && need.has('./vendor/jsQR.js'), '찾기가 제대로 돌았는지');
});
