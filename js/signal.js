// 신호 처리 — 화면·센서와 떨어진 순수 함수들(node --test 로 시험한다).
// 단위는 모두 m/s²(가속도), 시간은 초.

/** 이보다 오래 표본이 없으면 끊긴 것으로 본다(거르개도 사건도 잇지 않는다). */
export const GAP = 0.5;
/** 1차 고역 통과 필터: 중력처럼 천천히 변하는 값을 빼고 '떨림'만 남긴다. */
export class HighPass {
  constructor(cutoffHz = 1.2) {
    this.rc = 1 / (2 * Math.PI * cutoffHz);
    this.prevX = null;
    this.y = 0;
    this.prevT = null;
  }
  step(x, t) {
    if (this.prevX === null || t - this.prevT > GAP) { this.prevX = x; this.prevT = t; this.y = 0; return 0; }
    const dt = Math.min(Math.max(t - this.prevT, 1 / 240), 0.25);
    const a = this.rc / (this.rc + dt);
    this.y = a * (this.y + x - this.prevX);
    this.prevX = x;
    this.prevT = t;
    return this.y;
  }
  reset() { this.prevX = null; this.y = 0; this.prevT = null; }
}

/**
 * 세 축 가속도를 받아 { v, mag } 를 돌려준다. mag 는 세 축을 합친 떨림 크기, v 는 거기에 부호를 붙인 한 값이다.
 * 부호는 지금 주로 흔들리는 방향(u)의 앞쪽이면 +, 뒤쪽이면 −. 그래서 가로로 흔들려도 그림에 그대로 나온다.
 */
export class MotionFilter {
  constructor(cutoffHz = 1.2) {
    this.axes = [0, 1, 2].map(() => new HighPass(cutoffHz));
    this.u = [0, 0, 1e-6];
  }
  step(x, y, z, t) {
    const f = [x, y, z].map((a, i) => this.axes[i].step(a, t));
    const mag = Math.hypot(...f);
    const s = f[0] * this.u[0] + f[1] * this.u[1] + f[2] * this.u[2] < 0 ? -1 : 1;
    this.u = this.u.map((c, i) => c * 0.97 + s * f[i]);
    return { v: s * mag, mag };
  }
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/**
 * 기기를 들었는지 보기: 중력을 포함한 값을 천천히 따라가다가(1Hz 아래) 놓여 있던 값에서 크게 벗어나면 든 것이다.
 * 기울이면 중력 방향이 바뀌고, 들고 걸으면 느린 흔들림이 생긴다. 책상의 쿵은 빨라서 여기에는 거의 안 남는다.
 */
export class LiftWatch {
  step(g, t) {
    if (!this.p || t - this.t > GAP) {
      this.p = g; this.q = g; this.slow = g; this.ref = g; this.t = t; this.born = t; this.raw = []; this.held = false;
      return false;
    }
    const dt = t - this.t;
    const go = (a, b, tau) => a.map((c, i) => c + (dt / (tau + dt)) * (b[i] - c));
    this.t = t;
    this.p = go(this.p, g, 0.15);
    this.q = go(this.q, this.p, 0.15);
    this.slow = go(this.slow, this.q, 0.5);
    this.raw.push({ t, d: dist(g, this.ref) });
    while (this.raw[0].t < t - 0.6) this.raw.shift();
    if (t - this.born < 1) { this.ref = this.q; this.calmAt = t; } // 첫 1초는 놓인 자리를 익힌다
    else if (this.held) {
      if (dist(this.q, this.slow) > 0.1) this.still = t;
      if (t - this.still > 1.5) { this.held = false; this.ref = this.q; } // 다시 내려놓고 1.5초 가만히 있었다
    } else {
      const d = dist(this.q, this.ref);
      if (d < 0.15) { this.calmAt = t; this.offAt = 0; } else if (d > 0.8) this.offAt ||= t;
      if (d > 0.8 && d > 0.28 * Math.max(...this.raw.map((r) => r.d))) {
        this.held = true;
        this.still = t;
        // 손이 닿기 시작했을 만한 때: 벗어나기 시작한 때에서, 천천히 들수록 더 앞으로 가고 잡는 떨림 0.2초를 더 뺀다
        this.from = this.calmAt - 0.65 * (this.offAt - this.calmAt) - 0.2;
      } else this.ref = go(this.ref, this.q, 4);
    }
    return this.held;
  }
}

/**
 * 고요 맞추기: 손을 뗀 몇 초 동안의 떨림 크기로 바닥 잡음을 잰다.
 * 그사이 누가 책상을 툭 쳐도 문턱이 크게 뛰지 않게 평균 대신 중앙값, 표준편차 대신 MAD(중앙값 절대 편차)를 쓴다.
 * disturbed: 맞추는 동안 뚜렷한 흔들림이 있었으면 true. shaky: 내내 흔들렸으면 true(둘 다 다시 맞추기를 권한다).
 */
export function calibrate(mags) {
  const xs = mags.filter((m) => Number.isFinite(m)).sort((a, b) => a - b);
  if (xs.length === 0) return { mean: 0, sd: 0, threshold: 0.05, samples: 0, disturbed: false, shaky: false };
  const med = median(xs);
  const mad = median(xs.map((m) => Math.abs(m - med)).sort((a, b) => a - b));
  const sd = 1.4826 * mad;
  // 잡음의 4표준편차 위, 최소 0.03 m/s² 위를 '흔들림 시작'으로 본다.
  // 세 축 크기는 큰 쪽 꼬리가 길어서(정규 분포가 아니다) 중앙값의 3배보다는 높게 둔다.
  const threshold = med + Math.max(4 * sd, 0.03, 2 * med);
  const disturbed = xs[xs.length - 1] > Math.max(0.3, threshold * 3);
  return { mean: med, sd, threshold, samples: xs.length, disturbed, shaky: threshold > 0.3 };
}

function median(sorted) {
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

/** 바닥 잡음을 뺀 흔들림(0 아래로는 내려가지 않음). */
export function excess(mag, noise) {
  return Math.max(0, mag - (noise?.mean ?? 0));
}

// '흔들림 단계'는 이 자리가 흔들린 정도를 교실에서 견주기 좋게 0~7로 나눈 것이다(지진의 규모도, 기상청 진도도 아니다).
const FEEL = [
  [0, '아주 작은 흔들림이에요'],
  [0.05, '거의 못 느껴요'],
  [0.15, '살짝 흔들려요'],
  [0.4, '또렷이 흔들려요'],
  [1.0, '크게 흔들려요'],
  [2.5, '아주 크게 흔들려요'],
  [6.0, '엄청나게 흔들려요'],
  [15.0, '바늘이 끝까지 튀어요'],
];

export function feel(peak) {
  let level = 0;
  for (let i = 0; i < FEEL.length; i++) if (peak >= FEEL[i][0]) level = i;
  return { level, label: FEEL[level][1] };
}

export const FEEL_STEPS = FEEL.map(([min, label], level) => ({ level, min, label }));

const medianOf = (xs) => median(xs.slice().sort((a, b) => a - b));
/**
 * 흔들림 사건 찾기.
 * - 시작: 문턱의 1.5배를 넘은 표본 하나, 또는 0.15초 안에 문턱을 넘은 표본 둘. 바로 앞 0.3초의 센 표본도 그 사건에 넣는다.
 *   아주 짧은 쿵은 느린 센서에 표본 하나로만 남는다. 센서가 한 번 튄 것과 가릴 수 없어서 쿵으로 본다. 이어짐은 더 낮은 문턱으로 본다.
 * - 끝: 낮은 문턱 아래로 quiet 초. 표본이 끊기면 끊긴 자리에서 닫는다.
 * - 바닥: 고요할 때의 떨림으로 1초마다 문턱을 다시 잡아, 교실이 시끄러워지거나 조용해지면 따라간다.
 *   약하고 고른 떨림이 15초 넘게 안 끝나면 지진이 아니라 바닥이 시끄러워진 것이다. 바닥을 새로 잡고 그동안의 표본을 다시 본다.
 *   센 떨림이 75초 넘게 이어지면 그때까지를 지진으로 남기고 바닥을 새로 잡는다.
 * push() 는 사건이 끝난 순간에만 { start, end, duration, peak, peakAt } 을 돌려준다.
 */
export class QuakeDetector {
  constructor({ threshold = 0.05, noiseMean = 0, quiet = 0.6 } = {}) {
    this.quiet = quiet;
    this.step = 0; // 센서가 값을 내는 가장 작은 칸(안드로이드 크롬은 0.1). 한 칸 깜빡인 것은 지진이 아니다
    this.setNoise({ mean: noiseMean, sd: 0, threshold });
  }
  setNoise(noise) {
    this.noise = noise;
    this.active = null;
    this.out = [];
    this.forget();
  }
  forget() { this.run = []; this.floor = []; this.lastT = null; this.floorAt = -Infinity; }
  get high() { return Math.max(this.noise.threshold, this.noise.mean + 1.3 * this.step); }
  /** 거친 센서의 낮은 문턱(한 칸이 바뀐 것은 넘는다). 잘게 내는 센서에서는 high 와 같다. */
  get low() { return Math.max(this.noise.threshold, this.noise.mean + 0.7 * this.step); }

  /** skip: 손이 닿았거나 기기를 든 동안의 표본. 지진을 시작하지도, 하던 지진을 끝내지도 않는다. */
  push(t, mag, skip = false) {
    if (this.lastT !== null && t - this.lastT > GAP) this.flush();
    const dt = this.lastT === null ? 0 : t - this.lastT;
    this.lastT = t;
    if (skip) {
      this.run = [];
      if (this.active) this.active.hold += dt;
    } else if (this.active) this.during(t, mag);
    else this.waiting(t, mag);
    return this.out.shift() ?? null;
  }

  waiting(t, mag) {
    this.floor.push({ t, mag });
    while (this.floor[0].t < t - 10) this.floor.shift();
    if (t >= this.floorAt) {
      this.floorAt = t + 1;
      const lately = this.floor.filter((s) => s.t > t - 4);
      if (t - this.floor[0].t > 3 && lately.length > 30) {
        // 시끄러워지면 4초, 조용해지면 10초에 걸쳐 따라간다
        const [a, b] = [lately, this.floor].map((l) => calibrate(l.map((s) => s.mag)));
        this.noise = a.threshold > b.threshold ? a : b;
      }
    }
    if (mag > this.low) this.run.push({ t, mag });
    while (this.run.length && this.run[0].t < t - 0.3) this.run.shift();
    if (!this.begins(t, mag)) return;
    const top = this.run.reduce((m, s) => (s.mag > m.mag ? s : m));
    this.active = { start: this.run[0].t, lastAbove: t, hold: 0, peak: top.mag, peakAt: top.t, seen: this.run, check: t + 15 };
    this.run = [];
  }

  begins(t, mag) {
    if (mag <= this.low) return false;
    const near = (level) => this.run.filter((s) => s.t > t - 0.15 && s.mag > level).length;
    if (mag > 1.5 * this.high || (mag > this.high && near(this.high) > 1)) return true;
    // 값을 거칠게 내는 센서: 앞 3초가 깨끗했으면 한 표본만 문턱을 넘고 둘이 낮은 문턱을 넘어도 지진이다(칸 경계에서 깜빡이는 바닥은 아니다)
    return near(this.high) > 0 && near(this.low) > 2 && !this.floor.some((s) => s.t > t - 3 && s.t < this.run[0].t && s.mag > this.low);
  }

  during(t, mag) {
    const a = this.active;
    a.seen.push({ t, mag });
    if (mag > a.peak) { a.peak = mag; a.peakAt = t; }
    if (mag > this.noise.mean + 0.7 * (this.high - this.noise.mean)) { a.lastAbove = t; a.hold = 0; } else if (t - a.lastAbove - a.hold >= this.quiet) this.close();
    if (this.active && t >= a.check) { a.check = t + 1; this.unstick(t); }
  }

  /** until: 그림도 여기까지만 쓴다(그 뒤는 기기를 든 떨림이다). */
  close(until = Infinity) {
    const a = this.active;
    this.active = null;
    const duration = a.lastAbove - a.start;
    // 짧고 약한 것은 앞뒤 바닥과 함께 다시 본다: 그사이 바닥이 시끄러워진 것이면 지진이 아니다
    if (duration < 3 && a.peak <= calibrate([...this.floor, ...a.seen].map((s) => s.mag)).threshold) { this.floor.push(...a.seen); return; }
    this.out.push({ start: a.start, end: a.lastAbove, duration, peak: Math.max(0, a.peak - this.noise.mean), peakAt: a.peakAt, until });
  }

  /** 끝나지 않는 떨림이 시끄러운 바닥인지 본다. */
  unstick(t) {
    const a = this.active;
    const blocks = [];
    for (const s of a.seen) if (s.t > t - 15) (blocks[Math.floor(t - s.t)] ||= []).push(s.mag);
    const meds = blocks.filter((b) => b?.length > 4).map(medianOf);
    const mid = meds.length ? medianOf(meds) : 0;
    const even = meds.filter((m) => m < mid * 1.5 && m > mid / 1.5).length >= 0.8 * meds.length;
    // 잡음은 꼭대기가 가운데값의 3배쯤이고, 끌기나 기계 떨림은 2배가 안 된다. 꼭대기가 0.2 를 못 넘는 고른 떨림도 바닥이다
    const floor = meds.length >= 10 && even && mid < 0.2 && (a.peak < 0.2 || a.peak > 2.5 * mid);
    if (!floor && t - a.start < 75) return;
    const noise = calibrate(a.seen.filter((s) => s.t > t - 10).map((s) => s.mag));
    const louder = noise.threshold > this.noise.threshold;
    const card = !louder || (!floor && a.peak >= 0.2); // 센 것은 그때까지를 지진으로 남기고, 그 뒤를 바닥으로 본다
    if (card) this.close();
    if (!louder) return;
    this.noise = noise;
    this.active = null;
    this.forget();
    this.floorAt = t + 1;
    if (!card) for (const s of a.seen) if (this.active) this.during(s.t, s.mag); else this.waiting(s.t, s.mag);
    this.lastT = t;
  }

  /** 여기서 끊는다(표본이 끊겼거나 기록을 멈췄다). 하던 사건은 마지막으로 흔들린 때까지로 닫는다. */
  flush() { if (this.active) this.close(); this.run = []; }
  take() { return this.out.shift() ?? null; }
  /**
   * 기기를 들었다: 들기 시작한 뒤는 없던 것으로 한다. sure 는 넉넉히 앞선 때, from 은 어림한 때(LiftWatch.from).
   * sure 까지 0.3초 넘게 흔들렸으면 거기까지가 지진이다. 아니면 from 까지를 보되, 그 바로 뒤가 더 세면 손 떨림일 수 있어 버린다.
   * 들기 전에 시작한 떨림을 버렸으면 true(지진이었을 수 있다).
   */
  cut(sure, from = sure) {
    const a = this.active;
    if (!a) return false;
    const top = (l) => l.reduce((m, s) => (s.mag > m.mag ? s : m), { mag: 0 });
    const early = Math.min(sure, from), clear = early - a.start >= 0.3, t = clear ? early : from;
    const seen = a.seen.filter((s) => s.t < t), { mag, t: peakAt } = top(seen);
    if (!clear && (t - a.start < 0.15 || mag < top(a.seen.filter((s) => s.t >= t && s.t < t + 0.2)).mag)) {
      this.active = null;
      return a.start < from + 0.2;
    }
    Object.assign(a, { seen, peak: mag, peakAt, lastAbove: Math.min(a.lastAbove, t) });
    this.close(t);
    return false;
  }

  /** 지금 진행 중인 사건(없으면 null) */
  current() { return this.active ? { ...this.active, peak: Math.max(0, this.active.peak - this.noise.mean) } : null; }
}

/** 거리마다 하나로(같은 거리는 평균) 모아 가까운 곳부터. 그래프의 선도 이 점들을 잇는다. */
export function byDistance(stations) {
  const m = new Map();
  for (const s of stations) m.set(s.distance, [...(m.get(s.distance) || []), s.peak]);
  return [...m].map(([x, ys]) => ({ x, y: ys.reduce((a, b) => a + b, 0) / ys.length })).sort((a, b) => a.x - b.x);
}

/** 관측망 그래프 아래에 쓸 글: 거리 순으로 이웃한 두 곳씩 견줘 몇 곳에서 작아졌는지 센다. */
export function trendSentence(stations) {
  const ps = byDistance(stations);
  if (ps.length < 2) return '관측소가 두 곳 이상, 서로 다른 거리에 있어야 견줄 수 있어요.';
  if (ps.every((p) => p.y < 0.05)) return '어느 곳에서도 거의 흔들리지 않았어요. 조금 더 큰 지진으로 다시 재 봐요.';
  // 기기마다 조금씩 다르게 재므로, 차이가 큰 쪽의 10%(적어도 0.02)보다 작으면 같은 것으로 본다
  const way = (a, b) => (Math.abs(a.y - b.y) <= Math.max(0.02, 0.1 * Math.max(a.y, b.y)) ? 'same' : b.y < a.y ? 'down' : 'up');
  const n = { same: 0, down: 0, up: 0 };
  ps.slice(1).forEach((p, i) => { n[way(ps[i], p)] += 1; });
  const k = ps.length - 1;
  const ends = way(ps[0], ps[k]);
  if (k === 1) {
    return ends === 'same' ? '두 곳의 흔들림이 거의 같아요. 더 먼 곳에 관측소를 놓아 봐요.'
      : ends === 'down' ? '두 곳에서는 멀어질수록 약해졌어요. 관측소를 한 곳 더 놓아 확인해 봐요.'
        : '두 곳에서는 먼 쪽이 더 크게 흔들렸어요. 관측소를 더 놓고 다시 재 봐요.';
  }
  if (n.same === k && ends === 'same') return '거리가 달라도 흔들림이 거의 같아요.';
  if (n.down === k) return `멀어질수록 흔들림이 약해졌어요. 이웃한 관측소끼리 견준 ${k}번 모두 먼 쪽이 작았어요.`;
  const count = [n.down && `${n.down}번은 먼 쪽이 작았고`, n.up && `${n.up}번은 먼 쪽이 컸고`, n.same && `${n.same}번은 거의 같았고`].filter(Boolean).join(', ').replace(/고$/, '어요');
  // 양 끝이 그쪽이고, 그쪽으로 간 횟수가 거꾸로 간 횟수의 두 배는 되어야 '대체로'라고 한다
  const mostly = (a, b) => ends === a && n[a] >= 2 * n[b];
  const far = { same: '과 비슷해요', down: '보다 작아요', up: '보다 커요' }[ends];
  const lead = n.same > k / 2 ? `이웃한 곳끼리는 거의 같은 데가 많아요. 가장 먼 곳은 가장 가까운 곳${far}.`
    : mostly('down', 'up') ? `멀어질수록 대체로 약해졌${n.up ? `지만 ${n.up}곳은 먼 쪽이 더 컸` : ''}어요.`
      : mostly('up', 'down') ? `멀어질수록 ${n.up === k ? '오히려' : '대체로'} 커졌${n.down ? `지만 ${n.down}곳은 먼 쪽이 더 작았` : ''}어요.`
        : '멀어질수록 약해졌다고 말하기 어려워요.';
  return `${lead} 이웃한 관측소끼리 견준 ${k}번 가운데 ${count}.${n.up ? ' 바닥이나 기기가 달라서일 수 있으니 같은 지진으로 한 번 더 재 봐요.' : ''}`;
}
