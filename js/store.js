// 이 기기 브라우저(localStorage)에 남긴다. 어디로도 보내지 않는다.
// 저장소가 막힌 브라우저(관리형 크롬 등)에서도 화면은 돌아가도록 메모리 사본을 원본으로 쓰고, 저장은 덤으로 한다.
const KEYS = { cards: 'dsm.cards.v1', predict: 'dsm.predict.v1', stations: 'dsm.stations.v1', me: 'dsm.me.v1', sound: 'dsm.sound.v1' };
const mem = new Map();
let failed = false;
const listeners = [];

function read(key, fallback) {
  if (mem.has(key)) return mem.get(key);
  let v = fallback;
  try { const s = localStorage.getItem(key); if (s !== null) v = JSON.parse(s); } catch { /* 막혔거나 깨진 값 */ }
  mem.set(key, v);
  return v;
}
function write(key, value) {
  mem.set(key, value);
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch {
    if (!failed) { failed = true; listeners.forEach((f) => f()); }
    return false;
  }
}

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const okCard = (c) => c && typeof c === 'object' && num(c.peak) && num(c.duration) && num(c.level) && num(c.at);
const okStation = (s) => s && typeof s === 'object' && typeof s.name === 'string' && num(s.distance) && num(s.peak) && num(s.duration);
const list = (key, ok) => { const v = read(key, []); return Array.isArray(v) ? v.filter(ok) : []; };

export const store = {
  cards: () => list(KEYS.cards, okCard).slice(),
  saveCards: (cards) => write(KEYS.cards, cards.slice(-60)),
  predict: () => String(read(KEYS.predict, '') || ''),
  savePredict: (s) => write(KEYS.predict, s),
  stations: () => list(KEYS.stations, okStation).slice(),
  saveStations: (l) => write(KEYS.stations, l.slice(-40)),
  me: () => { const m = read(KEYS.me, null); return m && typeof m === 'object' ? m : { name: '', distance: 0 }; },
  saveMe: (me) => write(KEYS.me, me),
  sound: () => read(KEYS.sound, true) !== false,
  /** 사람이 소리를 직접 켜거나 끈 적이 있는지(없으면 모드에 맞는 기본값을 쓴다) */
  soundChosen: () => read(KEYS.sound, null) !== null,
  saveSound: (on) => write(KEYS.sound, !!on),
  /** 처음으로 저장에 실패했을 때 한 번 부른다. */
  onFail: (f) => listeners.push(f),
};

/**
 * 관측소 넣기: 같은 이름·같은 거리면 새 값으로 바꾸고, 같은 이름인데 거리가 다르면 '이름 · 거리m'로 따로 둔다.
 * @returns { list, name, renamed, replaced }
 */
export function upsertStation(stations, st) {
  let name = st.name;
  let renamed = false;
  const same = stations.find((s) => s.name === name);
  if (same && same.distance !== st.distance) { name = `${st.name} · ${st.distance}m`; renamed = true; }
  const replaced = stations.some((s) => s.name === name);
  const out = stations.filter((s) => s.name !== name);
  out.push({ ...st, name });
  out.sort((a, b) => a.distance - b.distance);
  return { list: out, name, renamed, replaced };
}
