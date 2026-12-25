// 121 紅框對畫面：紅框停著的那幾秒，框住的那一塊有沒有被換掉。
//   作者退回過的樣子：畫面還沒換好框就先畫（圈到前一頁）、頁面換掉了框還留著 0.2–1 秒（圈在空的地方）。
//   liveOf(frames, W, H) → { head, tail, n }：frames＝框裡那一塊的灰階縮圖（每格 W×H，30fps，第 0 格＝紅框開始畫）
//     head＝前面有幾格還是別的畫面；tail＝從第幾格起被換掉（之後沒有換回來；沒換＝n）
//   換掉＝基準那一格的筆畫消失一半以上，或變了一半以上的面積（227 個紅框實測：換頁都 ≥ 0.53，打字、滑鼠經過 ≤ 0.2）
//   liveJob({ file, box, at }) → 同上；at＝每一格對到錄影第幾秒（定格、變速都算好了）。讀不到畫面回 null
import { spawnSync } from 'node:child_process';
import { seekAt } from './ff.mjs';

export const LIVE = { fps: 30, ref: 0.7, diff: 28, ink: 25, gone: 0.5, minInk: 0.01, maxW: 240, maxH: 180, jump: 1 };

export function liveOf(frames, W, H) {
  const n = frames.length, size = W * H;
  if (n < 3) return null;
  const R = frames[Math.min(Math.round(LIVE.ref * LIVE.fps), n >> 1)], bg = [...R].sort((a, b) => a - b)[size >> 1];
  const ink = Uint8Array.from(R, (v) => (Math.abs(v - bg) > LIVE.ink ? 1 : 0)), inks = ink.reduce((a, b) => a + b, 0);
  const other = frames.map((f) => {
    let d = 0, k = 0;
    for (let i = 0; i < size; i++) if (Math.abs(f[i] - R[i]) > LIVE.diff) { d++; k += ink[i]; }
    return d / size >= LIVE.gone || (inks >= size * LIVE.minInk && k / inks >= LIVE.gone);
  });
  const ref = Math.min(Math.round(LIVE.ref * LIVE.fps), n >> 1);
  let head = 0, tail = n;
  for (let i = ref; i >= 0; i--) if (other[i]) { head = i + 1; break; }
  for (let i = n - 1; i > ref && other[i]; i--) tail = i;
  return { head, tail, n };
}

export function liveJob({ file, box, at }) {
  const [x, y, w, h] = box.map((v) => Math.max(0, Math.round(v)));
  const W = Math.min(LIVE.maxW, Math.max(24, w >> 2)), H = Math.min(LIVE.maxH, Math.max(16, h >> 2)), size = W * H;
  const out = new Array(at.length);
  // 一段一段讀：錄影往前跳超過 1 秒（快轉、跳接）就另外開一次，不解中間用不到的
  for (let i = 0; i < at.length;) {
    let j = i;
    while (j + 1 < at.length && at[j + 1] >= at[j] - 1e-6 && at[j + 1] - at[j] <= LIVE.jump) j++;
    const s0 = seekAt(file, Math.max(0, at[i])), len = at[j] - s0 + 2 / LIVE.fps;
    const r = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(s0), '-t', len.toFixed(3), '-i', file, '-an', '-vf', `crop=min(${w}\\,iw-${x}):min(${h}\\,ih-${y}):${x}:${y},scale=${W}:${H}:flags=area,format=gray,fps=${LIVE.fps}:start_time=0`, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 30 });
    const k = Math.floor((r.stdout?.length || 0) / size);
    if (r.status !== 0 || !k) return null;
    for (let q = i; q <= j; q++) { const f = Math.min(k - 1, Math.max(0, Math.floor((at[q] - s0) * LIVE.fps + 1e-3))); out[q] = r.stdout.subarray(f * size, (f + 1) * size); }
    i = j + 1;
  }
  return liveOf(out, W, H);
}
