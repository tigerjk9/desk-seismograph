// 종이 드럼 그리기: 크림색 종이가 왼쪽으로 흘러가고, 오른쪽 펜이 붉은 잉크로 떨림을 긋는다.
// drawDrum() 은 화면 캔버스와 '기록 그림 저장'용 캔버스가 함께 쓴다.

const COLORS = {
  paper: '#f3ead3', paperShade: 'rgba(60, 40, 15, 0.22)', grid: 'rgba(80, 60, 35, 0.16)', gridMajor: 'rgba(80, 60, 35, 0.34)',
  ink: '#b3202a', inkSoft: 'rgba(179, 32, 42, 0.55)', label: '#4a3b2a', arm: '#2b2118',
};
const MONO = '"Courier New", "Nanum Gothic Coding", ui-monospace, monospace';
const SANS = '"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", system-ui, sans-serif';

/** 펜이 서는 자리(오른쪽 끝에서 조금 안쪽). */
export function penX(w, dpr) { return w - 74 * dpr; }

/** 감도에 따라 '세로 반 칸'이 몇 m/s²인지. */
export function scaleUnits(gain, maxAbs) {
  if (gain === 'auto') return Math.max(0.25, maxAbs * 1.15);
  return 5 / Number(gain);
}

/** 보이는 구간의 첫 표본 번호(이진 탐색). */
function firstIndex(ts, t) {
  let lo = 0, hi = ts.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ts[mid] < t) lo = mid + 1; else hi = mid; }
  return Math.max(0, lo - 1);
}

function two(n) { return String(n).padStart(2, '0'); }
export function clock(ms) { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; }

/**
 * @param ctx 2D 컨텍스트
 * @param o { w, h, dpr, ts, vs, viewEnd, windowSec, gain, wallOffset(초), stamps, splats, pen(bool), rewinding(bool), threshold }
 */
export function drawDrum(ctx, o) {
  const { w, h, dpr, ts, vs, viewEnd, windowSec, gain, wallOffset } = o;
  const F = dpr * (o.fontScale || 1); // 글자 크기 배율(넓은 화면·크게 보기)
  const px = penX(w, dpr);
  const pps = px / windowSec; // 초당 픽셀
  const mid = h / 2;
  const tStart = viewEnd - windowSec;

  // 보이는 구간의 가장 큰 떨림 → 자동 감도
  const i0 = firstIndex(ts, tStart);
  let maxAbs = 0;
  for (let i = i0; i < ts.length && ts[i] <= viewEnd; i++) maxAbs = Math.max(maxAbs, Math.abs(vs[i]));
  const units = scaleUnits(gain, maxAbs);
  const yPer = (h * 0.4) / units;

  // 종이
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, w, h);

  // 가로 눈금(세로 반 칸을 4등분)
  ctx.lineWidth = 1 * dpr;
  for (let k = -4; k <= 4; k++) {
    const y = mid + (k / 4) * h * 0.4;
    ctx.strokeStyle = k === 0 ? COLORS.gridMajor : COLORS.grid;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  // 세로 눈금: 1초마다, 5초마다 굵게 + 시각
  ctx.font = `${12 * F}px ${MONO}`;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  for (let s = Math.ceil(tStart); s <= viewEnd; s++) {
    const x = px - (viewEnd - s) * pps;
    const wall = (s + wallOffset) * 1000;
    const major = Math.round(s + wallOffset) % 5 === 0;
    ctx.strokeStyle = major ? COLORS.gridMajor : COLORS.grid;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    if (major) { ctx.fillStyle = COLORS.label; ctx.fillText(clock(wall), x, h - 6 * F); }
  }

  // 감도 표시
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.label;
  ctx.font = `${12 * F}px ${MONO}`;
  const unitTxt = units >= 1 ? units.toFixed(1) : units.toFixed(2);
  ctx.fillText(`위아래 끝 = ±${unitTxt} m/s²${gain === 'auto' ? ' (자동)' : ''}`, 10 * dpr, 8 * dpr + h * 0.06);

  // 잉크 번짐(큰 흔들림 둘레의 점)
  if (o.splats) {
    ctx.fillStyle = COLORS.inkSoft;
    for (const sp of o.splats) {
      if (sp.t < tStart || sp.t > viewEnd) continue;
      const x = px - (viewEnd - sp.t) * pps + sp.dx * dpr;
      const y = mid - clampY(sp.v * yPer, h) + sp.dy * dpr;
      ctx.beginPath(); ctx.arc(x, y, sp.r * dpr, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 붉은 잉크 선
  ctx.strokeStyle = COLORS.ink;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.8 * dpr;
  ctx.beginPath();
  let started = false;
  let lastT = null;
  for (let i = i0; i < ts.length && ts[i] <= viewEnd; i++) {
    const x = px - (viewEnd - ts[i]) * pps;
    const y = mid - clampY(vs[i] * yPer, h);
    // 기록을 멈췄던 틈(0.5초 넘게 표본 없음)은 잇지 않는다
    if (!started || (lastT !== null && ts[i] - lastT > 0.5)) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    lastT = ts[i];
  }
  ctx.stroke();

  // 지진 도장
  if (o.stamps) for (const st of o.stamps) drawStamp(ctx, st, { px, pps, viewEnd, tStart, dpr: F, h });

  // 드럼의 둥근 그늘(위·아래)
  const g1 = ctx.createLinearGradient(0, 0, 0, h * 0.16);
  g1.addColorStop(0, COLORS.paperShade); g1.addColorStop(1, 'rgba(60,40,15,0)');
  ctx.fillStyle = g1; ctx.fillRect(0, 0, w, h * 0.16);
  const g2 = ctx.createLinearGradient(0, h, 0, h * 0.84);
  g2.addColorStop(0, COLORS.paperShade); g2.addColorStop(1, 'rgba(60,40,15,0)');
  ctx.fillStyle = g2; ctx.fillRect(0, h * 0.84, w, h * 0.16);

  // 펜과 팔
  if (o.pen !== false) {
    const lastV = ts.length && ts[ts.length - 1] > viewEnd - 0.3 ? vs[ts.length - 1] : 0;
    const tipY = o.rewinding ? mid : mid - clampY(lastV * yPer, h);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(px + 2 * dpr, 0, w - px, h); // 아직 안 쓴 종이는 조금 밝게
    ctx.strokeStyle = COLORS.arm;
    ctx.lineWidth = 3 * dpr;
    const pivotX = px + 52 * dpr, pivotY = 18 * dpr;
    ctx.beginPath(); ctx.moveTo(pivotX, pivotY); ctx.lineTo(px, tipY); ctx.stroke();
    ctx.fillStyle = COLORS.arm;
    ctx.beginPath(); ctx.arc(pivotX, pivotY, 7 * dpr, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = COLORS.ink;
    ctx.beginPath(); ctx.arc(px, tipY, 4.5 * dpr, 0, Math.PI * 2); ctx.fill();
  }
  if (o.rewinding) {
    ctx.font = `bold ${14 * F}px ${SANS}`;
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillStyle = COLORS.ink;
    ctx.fillText('기록 멈춤', w - 10 * dpr, 10 * dpr);
  }
  return { units };
}

function clampY(dy, h) { const lim = h * 0.47; return Math.max(-lim, Math.min(lim, dy)); }

function drawStamp(ctx, st, { px, pps, viewEnd, tStart, dpr, h }) {
  if (st.peakAt < tStart - 2 || st.peakAt > viewEnd) return;
  const x = px - (viewEnd - st.peakAt) * pps;
  const y = h * 0.2;
  const line1 = `규모 느낌 ${st.level}`;
  const line2 = st.name ? st.name.slice(0, 12) : `${st.duration.toFixed(1)}초`;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.07);
  ctx.font = `bold ${15 * dpr}px ${SANS}`;
  const wBox = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 18 * dpr;
  const hBox = 44 * dpr;
  ctx.strokeStyle = COLORS.ink;
  ctx.fillStyle = 'rgba(243, 234, 211, 0.85)';
  ctx.lineWidth = 2.5 * dpr;
  roundRect(ctx, -wBox / 2, -hBox / 2, wBox, hBox, 6 * dpr);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = COLORS.ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(line1, 0, -9 * dpr);
  ctx.font = `${12 * dpr}px ${SANS}`;
  ctx.fillText(line2, 0, 11 * dpr);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/** 견주기 카드의 작은 떨림 그림. */
export function drawMini(canvas, trace) {
  const dpr = window.devicePixelRatio || 1;
  const w = (canvas.width = Math.round(canvas.clientWidth * dpr) || 240);
  const h = (canvas.height = Math.round(canvas.clientHeight * dpr) || 46);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
  if (!trace || !trace.length) return;
  const m = Math.max(0.05, ...trace.map(Math.abs));
  ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath();
  trace.forEach((v, i) => {
    const x = (i / Math.max(1, trace.length - 1)) * w;
    const y = h / 2 - (v / m) * h * 0.45;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.stroke();
}

/**
 * 겹쳐 보기: 두 기록을 같은 시간·같은 눈금의 종이에 그린다(A 붉은 잉크, B 파란 잉크). B가 없으면 A만.
 * series: [{ card, shift, color, label }]
 */
export function drawOverlay(ctx, { w, h, dpr, series }) {
  const SANS_ = SANS;
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, w, h);
  const L = 16 * dpr, R = 16 * dpr, B = 34 * dpr;
  const items = series.filter((s) => s && s.card && Array.isArray(s.card.trace) && s.card.trace.length);
  // 범례 자리 잡기: 한 줄에 안 들어가면 다음 줄로, 한 줄보다 길면 '…'로 줄인다
  ctx.font = `bold ${14 * dpr}px ${SANS_}`;
  const legend = [];
  let lx = L, row = 0;
  for (const s of items) {
    const avail = w - L - R - 28 * dpr;
    let txt = s.label;
    if (ctx.measureText(txt).width > avail) {
      while (txt.length > 1 && ctx.measureText(txt + '…').width > avail) txt = txt.slice(0, -1);
      txt += '…';
    }
    const need = 28 * dpr + ctx.measureText(txt).width;
    if (lx > L && lx + need > w - R) { row += 1; lx = L; }
    legend.push({ s, txt, x: lx, y: (19 + row * 20) * dpr });
    lx += need + 24 * dpr;
  }
  const rows = row + 1;
  const unitY = (19 + rows * 20) * dpr;
  const T = unitY + 12 * dpr;
  if (!items.length) {
    ctx.fillStyle = COLORS.label;
    ctx.font = `${16 * dpr}px ${SANS_}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('견줄 카드를 골라 주세요', w / 2, h / 2);
    return;
  }
  let t0 = Infinity, t1 = -Infinity, m = 0;
  for (const s of items) {
    const dt = s.dt;
    t0 = Math.min(t0, -s.shift);
    t1 = Math.max(t1, s.card.trace.length * dt - s.shift);
    for (const v of s.card.trace) m = Math.max(m, Math.abs(v));
  }
  const units = Math.max(0.25, m * 1.15);
  const X = (t) => L + ((t - t0) / Math.max(0.5, t1 - t0)) * (w - L - R);
  const mid = T + (h - T - B) / 2;
  const yPer = ((h - T - B) / 2) / units;

  // 눈금
  ctx.lineWidth = 1 * dpr;
  for (let k = -4; k <= 4; k++) {
    const y = mid + (k / 4) * (h - T - B) / 2;
    ctx.strokeStyle = k === 0 ? COLORS.gridMajor : COLORS.grid;
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke();
  }
  ctx.font = `${13 * dpr}px ${MONO}`;
  ctx.fillStyle = COLORS.label;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const span = t1 - t0;
  // 눈금 글자가 겹치지 않게: 한 칸이 화면에서 적어도 글자 폭(+여유)만큼 되는 가장 작은 간격
  const pxPerSec = (w - L - R) / Math.max(0.5, span);
  const minPx = Math.max(60 * dpr, ctx.measureText('-10.5초').width + 14 * dpr);
  const step = [0.5, 1, 2, 5, 10, 20, 30].find((st) => st * pxPerSec >= minPx) || 30;
  for (let t = Math.ceil(t0 / step) * step; t <= t1 + 1e-9; t += step) {
    const x = X(t);
    ctx.strokeStyle = Math.abs(t) < 1e-9 ? COLORS.ink : COLORS.grid;
    ctx.lineWidth = (Math.abs(t) < 1e-9 ? 1.5 : 1) * dpr;
    ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, h - B); ctx.stroke();
    ctx.fillText(`${Math.round(t * 10) / 10}초`, x, h - B + 6 * dpr);
  }

  // 잉크
  for (const s of items) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2 * dpr;
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    s.card.trace.forEach((v, i) => {
      const x = X((i + 0.5) * s.dt - s.shift);
      const y = mid - Math.max(-units, Math.min(units, v)) * yPer;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // 범례·눈금 설명
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.font = `bold ${14 * dpr}px ${SANS_}`;
  for (const g of legend) {
    ctx.fillStyle = g.s.color;
    ctx.fillRect(g.x, g.y - 3 * dpr, 22 * dpr, 6 * dpr);
    ctx.fillStyle = COLORS.label;
    ctx.fillText(g.txt, g.x + 28 * dpr, g.y);
  }
  ctx.font = `${12 * dpr}px ${MONO}`;
  ctx.textAlign = 'right';
  const unitTxt = units >= 1 ? units.toFixed(1) : units.toFixed(2);
  ctx.fillText(`위아래 끝 = ±${unitTxt} m/s²`, w - R, unitY);
}
