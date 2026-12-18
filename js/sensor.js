// 떨림 공급원 두 가지: 진짜 움직임 센서(DeviceMotion)와 센서 없는 기기용 연습 흉내(누르기·끌기·마이크).
// 둘 다 onSample({ t, v, mag }) 로 같은 꼴의 표본을 낸다. t는 performance.now() 기준 초.
import { MotionFilter } from './signal.js';

const nowSec = () => performance.now() / 1000;

export class DeviceSource {
  constructor(onSample) {
    this.onSample = onSample;
    this.filter = new MotionFilter(1.2);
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

  handle(e) {
    // 중력을 뺀 값이 있으면 그것을, 없으면 중력 포함 값을 쓴다(어느 쪽이든 고역 통과로 천천한 변화는 걷어 낸다).
    const pick = (a) => (a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z) ? a : null);
    const a = pick(e.acceleration) || pick(e.accelerationIncludingGravity);
    if (!a) return;
    const t = nowSec();
    const { v, mag } = this.filter.step(a.x, a.y, a.z, t);
    this.count++;
    this.onSample({ t, v, mag });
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
      tau: 0.22 + Math.random() * 0.25,
      ph: Math.random() * Math.PI * 2,
    });
    if (this.impulses.length > 30) this.impulses.shift();
  }

  /** 드럼 위를 끌면 끈 속도만큼 계속 흔들린다(의자 끌기 흉내). */
  shake(amount) { this.drag = Math.min(3, this.drag + amount); }

  async startMic() {
    if (this.mic) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      this.mic = { stream, ctx, an, buf: new Float32Array(an.fftSize) };
      return true;
    } catch {
      return false;
    }
  }

  stopMic() {
    if (!this.mic) return;
    this.mic.stream.getTracks().forEach((tr) => tr.stop());
    this.mic.ctx.close().catch(() => {});
    this.mic = null;
    this.micLevel = 0;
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
