// 흔들림 소리: 흔들림이 클수록 낮은 '우웅'이 커지고, 조용할 때는 시계 초침 소리만 작게 난다.
// 오디오는 사용자가 단추를 누른 뒤에만 켤 수 있어(브라우저 규칙) ensure() 를 단추 처리기에서 부른다.
export class Sound {
  constructor() { this.on = true; this.ctx = null; }

  ensure() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    this.rumble = ctx.createGain();
    this.rumble.gain.value = 0;
    this.rumble.connect(this.master);

    this.osc = ctx.createOscillator();
    this.osc.type = 'sine';
    this.osc.frequency.value = 48;
    this.osc.connect(this.rumble);
    this.osc.start();

    // 걸걸한 결: 낮은 대역만 남긴 잡음
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noise = ctx.createBufferSource();
    this.noise.buffer = buf;
    this.noise.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 160;
    const ng = ctx.createGain();
    ng.gain.value = 0.9;
    this.noise.connect(lp).connect(ng).connect(this.rumble);
    this.noise.start();
    this.noiseBuf = buf;
  }

  setOn(on) {
    this.on = on;
    if (!on && this.rumble) this.rumble.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
  }

  /** 앱이 가려지면 소리를 통째로 멈추고, 돌아오면 잇는다. */
  sleep(on) {
    if (!this.ctx) return;
    this.rumble.gain.cancelScheduledValues(this.ctx.currentTime);
    this.rumble.gain.value = 0;
    (on ? this.ctx.suspend() : this.ctx.resume()).catch(() => {});
  }

  /** 지금 흔들림(바닥 잡음을 뺀 값, m/s²)에 맞춰 우웅 소리 크기를 바꾼다. */
  level(ex) {
    if (!this.ctx || !this.on) return;
    const x = Math.min(1, Math.max(0, ex / 2.5)) ** 0.7;
    const now = this.ctx.currentTime;
    this.rumble.gain.setTargetAtTime(x * 0.6, now, 0.04);
    this.osc.frequency.setTargetAtTime(42 + 30 * x, now, 0.08);
  }

  tick() {
    if (!this.ctx || !this.on || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2500;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0.06, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
    src.connect(hp).connect(g).connect(this.master);
    src.start(t, Math.random(), 0.03);
  }
}
