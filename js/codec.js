// 관측소 결과를 QR에 담는 짧은 글자열. 한글 이름은 퍼센트 인코딩해 QR을 영숫자 바이트로만 만든다.
// 꼴: DSM1;<이름>;<거리m>;<가장 큰 흔들림 m/s²>;<지속 초>;<측정 시각 유닉스초>
const TAG = 'DSM1';

export function encodeStation({ name, distance, peak, duration, at }) {
  const parts = [
    TAG,
    encodeURIComponent(String(name || '관측소').slice(0, 24)),
    round(distance, 2),
    round(peak, 3),
    round(duration, 2),
    Math.round((at ?? Date.now()) / 1000),
  ];
  return parts.join(';');
}

export function decodeStation(text) {
  if (typeof text !== 'string') return null;
  const parts = text.trim().split(';');
  if (parts.length !== 6 || parts[0] !== TAG) return null;
  let name;
  try { name = decodeURIComponent(parts[1]); } catch { return null; }
  if (name.length > 24 || parts.slice(2).some((p) => p.trim() === '')) return null;
  const [distance, peak, duration, sec] = parts.slice(2).map(Number);
  if (![distance, peak, duration, sec].every(Number.isFinite)) return null;
  if (distance < 0 || distance > 1000 || peak < 0 || peak > 200 || duration < 0 || duration > 3600) return null;
  return { name: name || '관측소', distance, peak, duration, at: sec * 1000 };
}

function round(x, d) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  const k = 10 ** d;
  return Math.round(n * k) / k;
}
