// 107 講完那一刻的大動作（伸手碰電腦、扶眼鏡）：量初剪在「人聲講完 → 章節卡蓋滿」之間的畫面，和講完那一格差多少
//   handMotion(roughFile, [{ id, at, times }], cacheFile) → [{ id, at, pct }]：at＝講完那一格、times＝之後要看的（rough.mp4 秒數），pct＝變動最大的一格有幾 % 的像素變了
//   pct 在 HAND.pct–HAND.cut 之間才定格（PPA 01-1～01-5 共 26 次換章：伸手的兩次 8–9%，自然收手的都 ≤ 4.7%；超過 60% 是換成別的畫面，不是講者在動）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const HAND = { pct: 6, cut: 60, diff: 22, w: 192, h: 108, fps: 30 };

function measure(file, { at, times }) {
  const end = Math.max(at, ...times), n = Math.round((end - at) * HAND.fps) + 2, size = HAND.w * HAND.h;
  const r = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(Math.max(0, at)), '-i', file, '-frames:v', String(n), '-vf', `fps=${HAND.fps},scale=${HAND.w}:${HAND.h},format=gray`, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 27 });
  const b = r.stdout, have = Math.floor((b?.length || 0) / size);
  if (r.status !== 0 || have < 2) return null;
  let max = 0;
  for (const t of times) {
    const k = Math.min(have - 1, Math.max(0, Math.round((t - at) * HAND.fps)));
    let c = 0;
    for (let i = 0; i < size; i++) if (Math.abs(b[k * size + i] - b[i]) > HAND.diff) c++;
    max = Math.max(max, c / size * 100);
  }
  return Math.round(max * 10) / 10;
}

export function handMotion(file, list, cacheFile = null) {
  if (!list.length || !fs.existsSync(file)) return [];
  const st = fs.statSync(file), key = JSON.stringify([st.size, Math.round(st.mtimeMs), HAND]);
  let db = {};
  try { db = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* 沒有快取就重量 */ }
  if (db.key !== key) db = { key, v: {} };
  let dirty = false;
  const out = list.map((x) => {
    const k = `${x.at}|${x.times.join(',')}`;
    if (!(k in db.v)) { db.v[k] = measure(file, x); dirty = true; }
    return { id: x.id, at: x.at, pct: db.v[k] };
  });
  if (dirty && cacheFile) { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(db)); }
  return out;
}
