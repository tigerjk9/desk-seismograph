// 신호 처리 — 화면·센서와 떨어진 순수 함수들(node --test 로 시험한다).
// 단위는 모두 m/s²(가속도), 시간은 초.

/** 1차 고역 통과 필터: 중력처럼 천천히 변하는 값을 빼고 '떨림'만 남긴다. */
export class HighPass {
  constructor(cutoffHz = 1.2) {
    this.rc = 1 / (2 * Math.PI * cutoffHz);
    this.prevX = null;
    this.y = 0;
    this.prevT = null;
  }
  step(x, t) {
    if (this.prevX === null) { this.prevX = x; this.prevT = t; return 0; }
    const dt = Math.min(Math.max(t - this.prevT, 1 / 240), 0.25);
    const a = this.rc / (this.rc + dt);
    this.y = a * (this.y + x - this.prevX);
    this.prevX = x;
    this.prevT = t;
    return this.y;
  }
  reset() { this.prevX = null; this.y = 0; this.prevT = null; }
}

/** 세 축 가속도를 받아 { v: 세로(z) 떨림(부호 있음), mag: 떨림 크기 } 를 돌려준다. */
export class MotionFilter {
  constructor(cutoffHz = 1.2) {
    this.hx = new HighPass(cutoffHz);
    this.hy = new HighPass(cutoffHz);
    this.hz = new HighPass(cutoffHz);
  }
  step(x, y, z, t) {
    const fx = this.hx.step(x, t), fy = this.hy.step(y, t), fz = this.hz.step(z, t);
    return { v: fz, mag: Math.hypot(fx, fy, fz) };
  }
  reset() { this.hx.reset(); this.hy.reset(); this.hz.reset(); }
}

/**
 * 고요 맞추기: 손을 뗀 몇 초 동안의 떨림 크기로 바닥 잡음을 잰다.
 * 그사이 누가 책상을 툭 쳐도 문턱이 크게 뛰지 않게 평균 대신 중앙값, 표준편차 대신 MAD(중앙값 절대 편차)를 쓴다.
 * disturbed: 맞추는 동안 뚜렷한 흔들림이 있었으면 true(다시 맞추기를 권한다).
 */
export function calibrate(mags) {
  const xs = mags.filter((m) => Number.isFinite(m)).sort((a, b) => a - b);
  if (xs.length === 0) return { mean: 0, sd: 0, threshold: 0.05, samples: 0, disturbed: false };
  const med = median(xs);
  const mad = median(xs.map((m) => Math.abs(m - med)).sort((a, b) => a - b));
  const sd = 1.4826 * mad;
  // 잡음의 4표준편차 위, 그리고 너무 예민하지 않게 최소 0.03 m/s² 위를 '흔들림 시작'으로 본다.
  const threshold = med + Math.max(4 * sd, 0.03);
  const disturbed = xs[xs.length - 1] > Math.max(0.3, threshold * 3);
  return { mean: med, sd, threshold, samples: xs.length, disturbed };
}

function median(sorted) {
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

/** 바닥 잡음을 뺀 흔들림(0 아래로는 내려가지 않음). */
export function excess(mag, noise) {
  return Math.max(0, mag - (noise?.mean ?? 0));
}

// '규모 느낌'은 진짜 지진 규모가 아니라, 교실에서 견주기 좋게 흔들림 크기를 0~7 단계로 나눈 것이다.
const FEEL = [
  [0, '고요해요'],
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

/**
 * 흔들림 사건 찾기: 크기가 문턱을 넘으면 시작, quiet 초 동안 문턱 아래면 끝.
 * push() 는 사건이 끝난 순간에만 { start, end, duration, peak, peakAt } 을 돌려준다.
 */
export class QuakeDetector {
  constructor({ threshold = 0.05, noiseMean = 0, quiet = 0.6 } = {}) {
    this.threshold = threshold;
    this.noiseMean = noiseMean;
    this.quiet = quiet;
    this.active = null;
  }
  setNoise(noise) {
    this.threshold = noise.threshold;
    this.noiseMean = noise.mean;
    this.active = null;
  }
  push(t, mag) {
    const above = mag > this.threshold;
    if (!this.active) {
      if (above) this.active = { start: t, lastAbove: t, peak: mag, peakAt: t };
      return null;
    }
    const a = this.active;
    if (above) {
      a.lastAbove = t;
      if (mag > a.peak) { a.peak = mag; a.peakAt = t; }
      return null;
    }
    if (t - a.lastAbove >= this.quiet) {
      this.active = null;
      return {
        start: a.start,
        end: a.lastAbove,
        duration: Math.max(0, a.lastAbove - a.start),
        peak: Math.max(0, a.peak - this.noiseMean),
        peakAt: a.peakAt,
      };
    }
    return null;
  }
  /** 지금 진행 중인 사건(없으면 null) */
  current() { return this.active ? { ...this.active, peak: Math.max(0, this.active.peak - this.noiseMean) } : null; }
}

/** 최소제곱 직선 y = a + b·x. 점이 2개 미만이거나 x가 모두 같으면 null. */
export function linearFit(points) {
  const ps = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (ps.length < 2) return null;
  const n = ps.length;
  const mx = ps.reduce((s, p) => s + p.x, 0) / n;
  const my = ps.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of ps) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r = syy === 0 ? 0 : sxy / Math.sqrt(sxx * syy);
  return { slope, intercept, r, n };
}

/** 관측망 그래프 아래에 쓸 한 문장. */
export function trendSentence(fit) {
  if (!fit) return '관측소가 두 곳 이상, 서로 다른 거리에 있어야 추세를 볼 수 있어요.';
  const per = Math.abs(fit.slope);
  const unit = per >= 0.1 ? per.toFixed(2) : per.toFixed(3);
  if (fit.n < 3) {
    return fit.slope < 0
      ? `두 곳만 보면 멀수록 약해졌어요(1m마다 약 ${unit}씩, m/s²). 관측소를 더 놓으면 더 믿을 만해요.`
      : `두 곳만 보면 멀수록 약해지지 않았어요. 관측소를 더 놓고 다시 재 봐요.`;
  }
  if (Math.abs(fit.r) < 0.5) return '점들이 흩어져 있어 뚜렷한 추세가 없어요. 같은 세기로 다시 재 보거나 관측소를 더 놓아 봐요.';
  return fit.slope < 0
    ? `멀어질수록 흔들림이 약해지는 경향이에요(1m마다 약 ${unit}씩 작아짐, m/s²).`
    : `멀어질수록 오히려 커졌어요(1m마다 약 ${unit}씩, m/s²). 바닥 재질이나 기기 차이 때문일 수 있어요.`;
}
