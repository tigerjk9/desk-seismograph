// 이 기기 브라우저(localStorage)에 남긴다. 어디로도 보내지 않는다.
// 저장소가 진실이다: 늘 새로 읽은 위에 이번 일 하나만 얹어 쓴다(다른 창이 쓴 것을 덮지 않게).
// 저장이 막혔거나 꽉 찼으면 못 쓴 것만 메모리에 들고 있다가, 다시 쓸 수 있게 되면 함께 쓴다.
const KEYS = { cards: 'dsm.cards.v1', predict: 'dsm.predict.v1', stations: 'dsm.stations.v1', me: 'dsm.me.v1', sound: 'dsm.sound.v1', lock: 'dsm.lock.v1' };
export const MAX_CARDS = 200; // 한 장이 보통 1KB, 가장 길어도 10KB → 200장이면 길어도 2MB(한도는 5MB쯤)
export const MAX_STATIONS = 40;

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const okCard = (c) => c && typeof c === 'object' && num(c.peak) && num(c.duration) && num(c.level) && num(c.at);
const okStation = (s) => s && typeof s === 'object' && typeof s.name === 'string' && num(s.distance) && num(s.peak) && num(s.duration);
const LISTS = {
  cards: { ok: okCard, id: (c) => c.id, sort: (a, b) => a.at - b.at },
  stations: { ok: okStation, id: (s) => s.name, sort: (a, b) => a.distance - b.distance },
};

const trouble = new Map(); // 못 쓴 열쇠 → 'full' | 'blocked' | 'strange'
const listeners = [];
function report(key, why) {
  const before = store.trouble();
  if (why) trouble.set(key, why); else trouble.delete(key);
  if (store.trouble() !== before) listeners.forEach((f) => f(store.trouble()));
}
function get(key) { try { return localStorage.getItem(key); } catch { return null; } }
/** 쓰고, 안 된 까닭(없으면 빈 글)을 돌려준다. */
function put(key, text) {
  try { localStorage.setItem(key, text); return ''; } catch (e) { return e?.name === 'QuotaExceededError' ? 'full' : 'blocked'; }
}

const cache = {};
/** 저장소에서 읽은 것: items 아는 것, rest 모르는 꼴(그대로 다시 쓴다), strange 새 판의 꼴이라 손대지 않음, broken 깨진 글 */
function disk(kind) {
  const raw = get(KEYS[kind]);
  if (cache[kind]?.raw === raw) return cache[kind];
  let v = [], broken = false;
  try { v = JSON.parse(raw) ?? []; } catch { broken = true; }
  const all = Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
  const items = all.filter(LISTS[kind].ok).map((c) => (kind === 'cards' && !c.id ? { ...c, id: `${c.at}|${c.name}` } : c));
  return (cache[kind] = { raw, items, rest: all.filter((x) => !LISTS[kind].ok(x)), strange: !Array.isArray(v), broken });
}

const late = { cards: { put: new Map(), gone: new Set() }, stations: { put: new Map(), gone: new Set() } };
function view(kind) {
  const { id, sort } = LISTS[kind], { put: added, gone } = late[kind];
  const kept = disk(kind).items.filter((x) => !gone.has(id(x)) && !added.has(id(x)));
  return [...kept, ...added.values()].sort(sort);
}

const mem = new Map(); // 못 쓴 낱값
function read(key, fallback) {
  if (mem.has(key)) return mem.get(key);
  try { return JSON.parse(get(key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) {
  let old = null;
  try { old = JSON.parse(get(key)); } catch { /* 깨진 글은 덮어도 잃을 것이 없다 */ }
  const why = old !== null && value !== null && typeof old !== typeof value ? 'strange' : put(key, JSON.stringify(value));
  if (why) mem.set(key, value); else mem.delete(key);
  report(key, why);
  return !why;
}

export const store = {
  cards: () => view('cards'),
  stations: () => view('stations'),
  /** kind('cards'·'stations')에 일 하나를 한다: fn(지금 목록) → 새 목록. 항목은 고치지 말고 새 객체로 바꾼다. 저장되면 true. */
  change(kind, fn) {
    const d = disk(kind), { id } = LISTS[kind], own = late[kind];
    const after = fn(view(kind));
    const why = d.strange ? 'strange' : (d.broken && put(`${KEYS[kind]}.broken`, d.raw)) || put(KEYS[kind], JSON.stringify([...after, ...d.rest]));
    own.put.clear();
    own.gone.clear();
    if (why) {
      const saved = new Map(d.items.map((x) => [id(x), x]));
      const now = new Set(after.map(id));
      for (const x of after) if (saved.get(id(x)) !== x) own.put.set(id(x), x);
      for (const k of saved.keys()) if (!now.has(k)) own.gone.add(k);
    }
    report(KEYS[kind], why);
    return !why;
  },
  /** 못 쓴 것이 있으면 다시 써 본다. */
  retry() {
    for (const [key] of [...trouble]) {
      const kind = Object.keys(KEYS).find((k) => KEYS[k] === key);
      if (LISTS[kind]) store.change(kind, (l) => l); else if (mem.has(key)) write(key, mem.get(key));
    }
  },
  trouble: () => ['strange', 'blocked', 'full'].find((w) => [...trouble.values()].includes(w)) || '',
  onTrouble: (f) => listeners.push(f),
  /** 다른 창이 바꾸면 부른다. */
  onOther: (f) => window.addEventListener('storage', (e) => { if (e.key === null || Object.values(KEYS).includes(e.key)) f(); }),

  predict: () => String(read(KEYS.predict, '') || ''),
  savePredict: (s) => write(KEYS.predict, s),
  me: () => { const m = read(KEYS.me, null); return m && typeof m === 'object' ? m : {}; },
  saveMe: (part) => write(KEYS.me, { ...store.me(), ...part }),
  lock: () => { const l = read(KEYS.lock, null); return l && num(l.peak) && num(l.duration) && num(l.at) ? l : null; },
  saveLock: (l) => write(KEYS.lock, l),
  sound: () => read(KEYS.sound, null) !== false,
  /** 사람이 소리를 직접 켜거나 끈 적이 있는지(없으면 모드에 맞는 기본값을 쓴다) */
  soundChosen: () => read(KEYS.sound, null) !== null,
  saveSound: (on) => write(KEYS.sound, !!on),
};

/** 한도를 넘으면 이름 없고 작은 카드부터 뺀다. 이름 붙인 카드, 가장 큰 카드, 방금 온 카드는 지킨다. */
export function evict(cards, max = MAX_CARDS) {
  const list = cards.slice(), out = [];
  const top = list.reduce((m, c) => (c.peak > m.peak ? c : m), list[0]);
  const named = (c) => !c.no || (c.what && !c.guess);
  while (list.length > max) {
    const can = list.filter((c) => c !== top && c !== cards.at(-1) && !named(c));
    if (!can.length) break;
    const min = can.reduce((m, c) => (c.peak < m.peak ? c : m));
    list.splice(list.indexOf(min), 1);
    out.push(min);
  }
  return { list, out };
}

const SAME_QUAKE = 8000; // 같은 지진을 잰 두 기기의 시각 차이(ms)

/**
 * 관측소 결과 하나 받기. 이름이 같을 때는 잰 시각(at)으로 가린다.
 * how: new 새로 받음 / again 다시 잰 값으로 바꿈 / moved 거리를 옮겨 다시 잰 것으로 보고 바꿈 / fixed 같은 값의 거리만 고침
 *      apart 같은 때 잰 다른 기기라 이름을 나눔 / same 이미 받은 것 / old 더 나중 것이 있어 두었음 / full 더 못 받음
 * @returns { list, name, how, old }
 */
export function upsertStation(stations, st) {
  const keep = (how, old, name = st.name) => ({ list: stations, name, how, old });
  const put = (how, old, x = st) => ({ list: [...stations.filter((s) => s !== old), x].sort(LISTS.stations.sort), name: x.name, how, old });
  const twin = stations.find((s) => (s.name === st.name || s.from === st.name) && s.at === st.at && s.peak === st.peak);
  if (twin?.distance === st.distance) return keep('same', twin, twin.name);
  if (twin?.name === st.name) return put('fixed', twin);
  const old = stations.find((s) => s.name === st.name);
  const full = stations.length >= MAX_STATIONS;
  if (!old) return full ? keep('full') : put('new');
  const gap = st.at - old.at;
  if (!st.manual && Math.abs(gap) < SAME_QUAKE) {
    if (full) return keep('full');
    const base = old.distance === st.distance ? st.name : `${st.name} · ${st.distance}m`;
    let name = base;
    for (let k = 2; stations.some((s) => s.name === name); k++) name = `${base} (${k})`;
    return put('apart', undefined, { ...st, name, from: st.name });
  }
  if (gap < 0) return keep('old', old);
  return put(old.distance === st.distance ? 'again' : 'moved', old);
}
