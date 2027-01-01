// 떨림 공급원 두 가지: 진짜 움직임 센서(DeviceMotion)와 센서 없는 기기용 연습 흉내(누르기·끌기·마이크).
// 둘 다 onSample({ t, v, mag, held }) 로 같은 꼴의 표본을 낸다. t는 performance.now() 기준 초, held는 기기를 든 동안 true, from은 들기 시작했을 만한 때.
import { MotionFilter, LiftWatch } from './signal.js';

const nowSec = () => performance.now() / 1000;

export class DeviceSource {
  constructor(onSample) {
    this.onSample = onSample;
    this.filter = new MotionFilter(1.2);
    this.lift = new LiftWatch();
    this.held = false;
    this.kind = null; // 'bare' 중력을 뺀 값, 'whole' 중력을 포함한 값
    this.fine = Infinity; // 값이 바뀐 가장 작은 크기
    this.count = 0;
    this.handler = (e) => this.handle(e);
  }

  static supported() { return typeof window !== 'undefined' && 'DeviceMotionEvent' in window; }
  static needsPermission() {
    return DeviceSource.supported() && typeof DeviceMotionEvent.requestPermission === 'function';
  }

  /** iOS 사파리는 단추를 누른 그 순간에 권한을 물어야 한다. */
  async requestPermission() {
    if (!DeviceSource.needsPermission()) return true;
    try { return (await DeviceMotionEvent.requestPermission()) === 'granted'; } catch { return false; }
  }

  start() { window.addEventListener('devicemotion', this.handler); }
  stop() { window.removeEventListener('devicemotion', this.handler); }

  /**
   * 센서가 값을 내는 한 칸의 크기(잘게 내면 0). 안드로이드 크롬은 0.1 m/s² 로 반올림해 준다.
   * 가만히 있던 기기의 첫 변화가 센 쿵이면 그것이 한 칸처럼 보이므로 0.1 까지만 친다.
   */
  get step() { return this.fine >= 0.05 && this.fine < Infinity ? Math.min(this.fine, 0.1) : 0; }

  handle(e) {
    const t = nowSec();
    const pick = (a) => (a && [a.x, a.y, a.z].every(Number.isFinite) ? [a.x, a.y, a.z] : null);
    const got = { bare: pick(e.acceleration), whole: pick(e.accelerationIncludingGravity) };
    // 중력을 뺀 값이 있으면 그것을, 없으면 중력 포함 값을 쓴다(어느 쪽이든 고역 통과로 천천한 변화는 걷어 낸다).
    // 한 번 정하면 지킨다: 표본마다 바꿔 쓰면 중력만큼 튄다. 그쪽이 1초 넘게 안 오면 거르개를 새로 하고 바꾼다.
    if (!this.kind || (!got[this.kind] && t - this.kindAt > 1)) {
      this.kind = got.bare ? 'bare' : got.whole ? 'whole' : null;
      this.filter = new MotionFilter(1.2);
      this.last = null;
      this.fine = Infinity;
    }
    const a = got[this.kind];
    if (!a) return;
    this.kindAt = t;
    if (this.last) a.forEach((x, i) => { const d = Math.abs(x - this.last[i]); if (d > 1e-6 && d < this.fine) this.fine = d; });
    this.last = a;
    if (got.whole) this.held = this.lift.step(got.whole, t);
    this.count++;
    this.onSample({ t, ...this.filter.step(...a, t), held: this.held, from: this.lift.from });
  }
}

export class PracticeSource {
  constructor(onSample) {
    this.onSample = onSample;
    this.impulses = [];
    this.drag = 0;
    this.micLevel = 0;
    this.mic = null;
    this.raf = 0;
    this.lastT = null;
    this.loop = () => this.tick();
  }

  start() { if (!this.raf) this.raf = requestAnimationFrame(this.loop); }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; this.stopMic(); }

  /** 책상을 '쿵' 친 것 같은 흔들림: 감쇠하는 진동 하나. */
  thump(strength = 1) {
    this.impulses.push({
      t0: nowSec(),
      A: (0.5 + Math.random() * 0.9) * strength,
      f: 7 + Math.random() * 6,
      tau: 0.14 + Math.random() * 0.1,
      ph: Math.random() * Math.PI * 2,
    });
    if (this.impulses.length > 30) this.impulses.shift();
  }

  /** 드럼 위를 끌면 끈 속도만큼 계속 흔들린다(의자 끌기 흉내). */
  shake(amount) { this.drag = Math.min(3, this.drag + amount); }

  /** 켜졌으면 true, 못 켰으면 false, 켜는 사이 그만두었으면 null. 바뀔 때마다 onMic 을 부른다. */
  async startMic() {
    const mine = (this.opening = {});
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
      if (this.opening !== mine) { stream.getTracks().forEach((tr) => tr.stop()); return null; }
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      this.mic = { stream, ctx, an, buf: new Float32Array(an.fftSize) };
      stream.getTracks().forEach((tr) => tr.addEventListener('ended', () => this.stopMic()));
      return true;
    } catch {
      return this.opening === mine ? false : null;
    } finally {
      if (this.opening === mine) this.opening = null;
      this.onMic?.();
    }
  }

  stopMic() {
    this.opening = null;
    if (!this.mic) return;
    this.mic.stream.getTracks().forEach((tr) => tr.stop());
    this.mic.ctx.close().catch(() => {});
    this.mic = null;
    this.micLevel = 0;
    this.onMic?.();
  }

  tick() {
    const t = nowSec();
    const dt = this.lastT === null ? 1 / 60 : Math.min(0.1, t - this.lastT);
    this.lastT = t;
    let v = 0;
    this.impulses = this.impulses.filter((p) => t - p.t0 < p.tau * 8);
    for (const p of this.impulses) {
      const s = t - p.t0;
      v += p.A * Math.exp(-s / p.tau) * Math.sin(2 * Math.PI * p.f * s + p.ph);
    }
    this.drag *= Math.exp(-dt / 0.3);
    if (this.drag > 0.002) v += this.drag * Math.sin(2 * Math.PI * 9 * t) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 1.7 * t));
    if (this.mic) {
      this.mic.an.getFloatTimeDomainData(this.mic.buf);
      let s = 0;
      for (const x of this.mic.buf) s += x * x;
      const rms = Math.sqrt(s / this.mic.buf.length);
      this.micLevel = Math.max(0, rms - 0.01) * 15;
      v += this.micLevel * Math.sin(2 * Math.PI * 11 * t);
    }
    v += (Math.random() - 0.5) * 0.012; // 바닥 잡음
    this.onSample({ t, v, mag: Math.abs(v) });
    this.raf = requestAnimationFrame(this.loop);
  }
}
