// 겹쳐 보기 계산 — 두 지진 기록(카드)을 같은 시간·같은 눈금으로 견준다. 화면과 떨어진 순수 함수(node --test).
// 카드의 trace 는 dt(초) 간격 칸마다 '부호 있는 가장 큰 떨림'을 담는다. 옛 카드(dt 없음)는 길이로 dt를 어림한다.

export const TRACE_DT = 0.02; // 50칸/초
export const PRE_ROLL = 0.3;  // 지진 시작 0.3초 전부터 담는다
const MAX_BINS = 1500;        // 0.02초 칸으로 30초. 더 긴 지진은 칸을 넓혀 끝까지 담는다

/** 길이(초)에 맞는 칸 너비 */
export const traceStep = (sec) => Math.max(TRACE_DT, Math.ceil((sec / MAX_BINS) * 1000) / 1000);

/** 기록 배열(ts, vs)에서 [a, b) 구간을 dt 칸으로 묶는다. 표본이 드문 기기(20Hz)에서 생기는 빈 칸은 앞뒤를 이어 채운다. */
export function sampleTrace(ts, vs, a, b, dt = traceStep(b - a)) {
  const n = Math.max(1, Math.ceil((b - a) / dt - 1e-9));
  const out = new Array(n).fill(null);
  let i = 0;
  while (i < ts.length && ts[i] < a) i++;
  for (; i < ts.length && ts[i] < b; i++) {
    const k = Math.min(n - 1, Math.floor((ts[i] - a) / dt));
    if (out[k] === null || Math.abs(vs[i]) > Math.abs(out[k])) out[k] = vs[i];
  }
  let last = -1;
  for (let k = 0; k < n; k++) {
    if (out[k] === null) continue;
    const gap = k - last;
    if (last >= 0 && gap * dt < 0.3) for (let j = 1; j < gap; j++) out[last + j] = out[last] + ((out[k] - out[last]) * j) / gap;
    last = k;
  }
  return out.map((v) => Math.round((v ?? 0) * 1000) / 1000);
}

/** 카드의 떨림(깨진 값이면 빈 것) */
export const traceOf = (card) => (Array.isArray(card?.trace) && card.trace.every(Number.isFinite) ? card.trace : []);

export function traceDt(card) {
  if (Number.isFinite(card?.dt) && card.dt > 0) return card.dt;
  const n = traceOf(card).length || 1;
  return ((Number(card?.duration) || 0) + 0.8) / n; // 1단계 카드: 시작 0.3초 전 ~ 끝 0.5초 뒤를 80칸
}

export function peakIndex(trace) {
  let k = 0;
  for (let i = 1; i < trace.length; i++) if (Math.abs(trace[i]) > Math.abs(trace[k])) k = i;
  return k;
}

/**
 * 그릴 때 쓰는 시간 어긋남(초): 이 값을 빼면 '맞춘 시각 0'이 된다.
 * mode 'peak' — 가장 큰 떨림을 0초에, 'start' — 지진 시작을 0초에.
 */
export function alignShift(card, mode) {
  const dt = traceDt(card);
  if (mode === 'peak') return (peakIndex(traceOf(card)) + 0.5) * dt;
  return card?.dt ? PRE_ROLL : 0.3;
}

/** 흔들림 총량: 떨림 크기를 시간으로 더한 값(m/s² × 초). 오래·크게 흔들릴수록 크다. */
export function shakeTotal(card) {
  const dt = traceDt(card);
  return traceOf(card).reduce((s, v) => s + Math.abs(v) * dt, 0);
}

export function stats(card) {
  return { peak: Number(card.peak) || 0, duration: Number(card.duration) || 0, total: shakeTotal(card) };
}

/** 끝 글자를 읽었을 때 받침이 있는지: 한글은 글자로, 숫자·알파벳 한 글자는 읽는 소리로(3=삼, L=엘). 모르면 null. */
const DIGIT_BATCHIM = { 0: true, 1: true, 2: false, 3: true, 4: false, 5: false, 6: true, 7: true, 8: true, 9: false };
const LETTER_BATCHIM = new Set(['L', 'M', 'N', 'R']);
function hasBatchim(word) {
  const w = String(word).trim();
  const ch = w.slice(-1);
  const code = ch.charCodeAt(0) - 0xac00;
  if (code >= 0 && code < 11172) return code % 28 !== 0;
  if (/[0-9]/.test(ch)) return DIGIT_BATCHIM[ch];
  // 숫자 바로 뒤 알파벳은 단위(30m=미터, 5cm)일 수 있어 짐작하지 않는다
  if (/[0-9][A-Za-z]+$/.test(w)) return null;
  // 알파벳은 끝 낱말이 한 글자일 때만(카드 이름 'A'·'B', '사과 B'): 영어 낱말의 받침은 짐작하지 않는다
  if (/(^|[^A-Za-z])[A-Za-z]$/.test(w)) return LETTER_BATCHIM.has(ch.toUpperCase());
  return null;
}

/** 한글 조사 고르기: 받침이 있으면 앞 것(은·과), 없으면 뒤 것(는·와). 알 수 없으면 '은(는)'처럼 둘 다. */
export function josa(word, withBatchim, without) {
  const b = hasBatchim(word);
  if (b === null) return `${word}${withBatchim}(${without})`;
  return word + (b ? withBatchim : without);
}

/** 4학년이 읽기 쉬운 배수: 10배 아래는 소수 한 자리(2.5), 그 위는 정수 */
function times(r) { return r < 10 ? String(Math.round(r * 10) / 10) : String(Math.round(r)); }

function pct(a, b) { return a > 0 ? Math.round((1 - b / a) * 100) : null; }

/** A(기준)와 B를 견주는 한두 문장. 이름은 장소가 있으면 장소로 부른다. */
export function compareSentence(A, B, nameA = 'A', nameB = 'B') {
  const a = stats(A), b = stats(B);
  const p = pct(a.peak, b.peak);
  if (p === null) return '기준 기록(A)의 흔들림이 0이라 견줄 수 없어요.';
  const peakPart = Math.abs(p) < 5
    ? `가장 큰 흔들림이 ${josa(nameA, '과', '와')} 거의 같아요`
    : p > 99 ? `가장 큰 흔들림이 ${nameA}의 100분의 1도 안 돼요`
    : p > 0 ? `가장 큰 흔들림이 ${nameA}보다 ${p}% 작아요`
    : b.peak >= 2 * a.peak ? `가장 큰 흔들림이 ${nameA}보다 약 ${times(b.peak / a.peak)}배 커요`
    : `가장 큰 흔들림이 ${nameA}보다 ${-p}% 커요`;
  const dd = b.duration - a.duration;
  const durPart = Math.abs(dd) < 0.1 ? '흔들린 시간은 비슷해요'
    : dd < 0 ? `흔들린 시간은 ${(-dd).toFixed(1)}초 짧아요` : `흔들린 시간은 ${dd.toFixed(1)}초 길어요`;
  return `${josa(nameB, '은', '는')} ${peakPart}. ${durPart}.`;
}

/** 사람이 정한 방법. 앞 지진에서 이어받기만 하고 아직 안 정한 것(guess)은 빈 글. */
export const sureWhat = (c) => (c.guess ? '' : c.what || '');

/** 카드 제목: 새 카드(번호 있음)는 '무엇을 했나요'를, 옛 카드는 이름을 앞세운다. */
export function cardTitle(c) {
  if (c.no && c.what) return `${c.no}번째 · ${c.what}${c.guess ? '?' : ''}`;
  return c.name || '';
}

/** 카드를 고를 때 보일 이름 */
export function cardLabel(c) {
  const place = c.place ? ` · ${c.place}` : '';
  return `${cardTitle(c)}${place} · ${(Number(c.peak) || 0).toFixed(2)}`;
}

/**
 * 처음 고를 두 카드: B는 가장 최근 '내진 모형 위', A는 같은 방법으로 만든 가장 최근 '책상 위'.
 * 같은 방법 짝이 없으면 가장 최근 '책상 위'와 '내진 모형 위', 그것도 없으면 가장 최근 두 장.
 */
export function defaultPair(cards) {
  const byTime = cards.slice().sort((x, y) => y.at - x.at);
  const models = byTime.filter((c) => c.place === '내진 모형 위');
  for (const b of models) {
    if (!sureWhat(b)) continue;
    const a = byTime.find((c) => c.place === '책상 위' && sureWhat(c) === b.what);
    if (a) return [a.id, b.id];
  }
  const a = byTime.find((c) => c.place === '책상 위');
  if (a && models[0]) return [a.id, models[0].id];
  return [byTime[1]?.id ?? byTime[0]?.id ?? null, byTime[0]?.id ?? null];
}

/** 두 카드를 그대로 견주면 안 될 때 알림(괜찮거나 모르면 빈 글). */
export function pairWarning(A, B) {
  if (!A || !B) return '';
  const [a, b] = [A, B].map(sureWhat);
  return [a && b && a !== b && `두 카드는 지진을 만든 방법이 달라요(${a}, ${b}). 같은 방법끼리 견줘야 공정해요.`,
    (A.axes === 3) !== (B.axes === 3) && '하나는 예전에 담은 카드라 위아래 흔들림만 그려져 있어요. 그림 높이 말고 표의 숫자로 견줘 주세요.'].filter(Boolean).join(' ');
}

/** 같은 방법·같은 자리 카드가 두 장 넘게 모이면 횟수·평균·가장 작게~크게. */
export function groupStats(cards) {
  const m = new Map();
  for (const c of cards) {
    if (!sureWhat(c)) continue;
    const key = `${c.what}\u0000${c.place || ''}`;
    if (!m.has(key)) m.set(key, { what: c.what, place: c.place || '', peaks: [] });
    m.get(key).peaks.push(Number(c.peak) || 0);
  }
  return [...m.values()].filter((g) => g.peaks.length >= 2).map((g) => ({
    what: g.what, place: g.place, n: g.peaks.length,
    mean: g.peaks.reduce((a, b) => a + b, 0) / g.peaks.length,
    min: Math.min(...g.peaks), max: Math.max(...g.peaks),
  })).sort((x, y) => x.what.localeCompare(y.what, 'ko') || x.place.localeCompare(y.place, 'ko'));
}
