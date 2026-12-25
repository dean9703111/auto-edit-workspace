// 107 紅框貼合：看紅框出現那一刻的錄影原始畫面，量框線有沒有切到字、離字太近、上下左右留白差太多，並算出貼齊的框
//   作者退回的紅框（PPA 01-1～01-5）幾乎都是這三種：「有點跟字重疊」「沒有完整包覆」「刮到多餘的東西」
//   markFit(gray, W, H, box, { k }) → { cut: [{ side, n }], tight: [side…], gap: { l, t, r, b }, box: [x, y, w, h] | null, pad }
//     gray＝整格灰階（Uint8，W×H 素材像素）；box＝marks 的 box（素材像素）；k＝畫面 px ÷ 素材 px（kx × 鏡頭倍率），門檻都寫成畫面 px 再換算
//   frameGray(file, sec) → { gray, W, H }（ffmpeg 抽一格）
//   fitAll(jobs, { cacheFile }) → [markFit 的結果]：jobs＝[{ file, secs: [出現後, 收掉前], box, k }]；兩個時間點都有問題的邊才算（滑鼠游標會走開）。
//     量過的記在 cacheFile（檔案、秒數、框、倍率都沒變就不重抽）；沒量過的開一個子行程、同時抽 4 格
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { isMain } from './cli.mjs';
import { seekAt } from './ff.mjs';
import { liveJob, LIVE } from './mark-live.mjs';

export const FIT = {
  edge: 30,       // 相鄰像素（隔一格）亮度差超過這個算筆畫邊緣
  join: 5,        // 筆畫間隔 ≤ 幾個畫面 px 併成同一塊（部首、同一個字）
  glyph: [4, 120],// 跨在框線上的一塊，高（畫面 px）在這之間才算字、圖示、縮圖；更大的是容器、整張照片
  long: 60,       // 連續的直邊超過幾個畫面 px ＝ 容器框線、分隔線；兩端都在框裡的（按鈕、開關）算內容，伸出框外的不算
  arc: 0.2,       // 墨跡佔外框的比例低於這個 ＝ 卡片的圓角（長直邊拿掉後剩下的弧）
  line: 6, sw: 4, // 框線中心離 box 幾個畫面 px（media.mjs MARK.pad）、線寬
  tight: 7,       // 框線內緣到內容至少幾個畫面 px
  pad: [8, 14], ratio: 0.3, // 框線內緣到內容的距離＝字高 × ratio，夾在 8–14 畫面 px；旁邊太擠時取正中間，另一邊跟著一樣寬
  even: 4,        // 左右（上下）留白差、或比該有的寬超過幾個畫面 px 才收
  ratioMax: 3,    // 左右和上下的留白最多差幾個畫面 px（一邊因為旁邊擠只能留一點時，另外兩邊跟著收）
  least: 7,       // 旁邊擠的時候，不擠的那一邊至少留幾個畫面 px
  shade: [5, 3],       // 淡色底（按鈕、標籤、選取的列）：和旁邊底色的亮度差超過這個就算
  trim: 45,       // 太寬的一邊最多往內收幾個畫面 px；更寬的是刻意框一大塊，不動
  faint: 14,      // 收掉的那一條裡有亮度差超過這個的淡色內容就不收
  move: 22,       // 自動貼齊一邊最多移幾個畫面 px；超過的只提醒
  look: 70,       // 框外多看幾個畫面 px
};

export function frameGray(file, sec = null) {
  const r = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...(sec == null ? [] : ['-ss', String(seekAt(file, Math.max(0, sec)))]), '-i', file, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'image2pipe', '-c:v', 'pgm', 'pipe:1'], { maxBuffer: 1 << 28 });
  if (r.status !== 0 || !r.stdout?.length) return null;
  const m = r.stdout.subarray(0, 40).toString('latin1').match(/^P5\s+(\d+)\s+(\d+)\s+255\s/);
  return m ? { W: +m[1], H: +m[2], gray: r.stdout.subarray(m[0].length) } : null;
}

// 區域 R 裡的「塊」：邊緣像素連通（間隔 ≤ join）的外框 [x0, y0, x1, y1, 墨跡數]（素材像素）。B＝紅框（長直邊兩端都在 B 裡才留）
function blobs(gray, W, R, B, k) {
  const [x0, y0, x1, y1] = R, w = x1 - x0, h = y1 - y0, long = FIT.long / k;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = (y + y0) * W + x0;
    for (let x = 0; x < w; x++) {
      const v = gray[o + x];
      if ((x + 2 < w && Math.abs(v - gray[o + x + 2]) > FIT.edge) || (y + 2 < h && Math.abs(v - gray[o + x + 2 * W]) > FIT.edge)) ink[y * w + x] = 1;
    }
  }
  const drop = new Uint8Array(w * h);
  const runs = (n, m, at, put, lo, hi) => {
    for (let j = 0; j < n; j++) for (let i = 0, s = -1; i <= m; i++) {
      const on = i < m && ink[at(j, i)];
      if (on && s < 0) s = i;
      if (!on && s >= 0) { if (i - s >= long && !(s >= lo && i <= hi)) for (let q = s; q < i; q++) drop[at(j, q)] = 1; s = -1; }
    }
  };
  runs(h, w, (y, x) => y * w + x, null, B[0] - x0, B[2] - x0);
  runs(w, h, (x, y) => y * w + x, null, B[1] - y0, B[3] - y0);
  const q = Math.max(1, Math.round(FIT.join / k / 2)), gw = Math.ceil(w / q), gh = Math.ceil(h / q);
  const st8 = new Uint8Array(gw * gh), bb = new Int32Array(gw * gh * 5);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!ink[i] || drop[i]) continue;
    const c = Math.floor(y / q) * gw + Math.floor(x / q), b = c * 5;
    if (!st8[c]) { st8[c] = 1; bb[b] = x; bb[b + 1] = y; bb[b + 2] = x; bb[b + 3] = y; }
    if (x < bb[b]) bb[b] = x; if (x > bb[b + 2]) bb[b + 2] = x; if (y > bb[b + 3]) bb[b + 3] = y; bb[b + 4]++;
  }
  const out = [], st = [];
  for (let c = 0; c < st8.length; c++) {
    if (st8[c] !== 1) continue;
    const G = [1e9, 1e9, -1, -1, 0];
    st8[c] = 2; st.push(c);
    while (st.length) {
      const p = st.pop(), b = p * 5, cx = p % gw, cy = (p - cx) / gw;
      G[0] = Math.min(G[0], bb[b]); G[1] = Math.min(G[1], bb[b + 1]); G[2] = Math.max(G[2], bb[b + 2]); G[3] = Math.max(G[3], bb[b + 3]); G[4] += bb[b + 4];
      for (let y = Math.max(0, cy - 1); y <= Math.min(gh - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(gw - 1, cx + 1); x++) {
        const e = y * gw + x;
        if (st8[e] === 1) { st8[e] = 2; st.push(e); }
      }
    }
    out.push([Math.min(G[0] + 2, G[2]) + x0, Math.min(G[1] + 2, G[3]) + y0, G[2] + x0 + 1, G[3] + y0 + 1, G[4]]);   // 邊緣是隔一格比的：左、上會早 2 像素
  }
  return out;
}

const ZH = ['左', '上', '右', '下'];
function measure(all, B, k) {
  const half = FIT.sw / 2 / k, eps = 1 / k;
  const W = (g) => g[2] - g[0], H = (g) => g[3] - g[1];
  const ix = (g) => Math.min(g[2], B[2]) - Math.max(g[0], B[0]), iy = (g) => Math.min(g[3], B[3]) - Math.max(g[1], B[1]);
  const share = (g) => Math.max(0, ix(g)) * Math.max(0, iy(g)) / (W(g) * H(g));
  // 跨線＝兩側都露出超過半個線寬
  const over = (g, s) => { const a = s % 2, p = B[s]; return g[a] < p - half - eps && g[a + 2] > p + half + eps && (a ? ix(g) : iy(g)) > 0; };
  // 單獨一個、旁邊同一行沒有差不多高的：滑鼠游標，不算（字一定有鄰居，或併成寬的一塊）
  const alone = (g) => W(g) < 1.6 * H(g) && !all.some((o) => o !== g && Math.min(o[3], g[3]) - Math.max(o[1], g[1]) > 0.5 * Math.min(H(o), H(g)) && H(o) > 0.5 * H(g) && H(o) < 2 * H(g)
    && Math.max(o[0] - g[2], g[0] - o[2]) < 1.5 * H(g));
  const cross = all.map((g) => [0, 1, 2, 3].filter((s) => over(g, s)));
  const stray = all.map((g, i) => cross[i].length > 0 && (H(g) * k > FIT.glyph[1] || alone(g)));
  const cut = [0, 1, 2, 3].map((s) => all.filter((g, i) => cross[i].includes(s) && !stray[i]).length);
  const inside = all.filter((g, i) => !stray[i] && share(g) >= 0.5), outside = all.filter((g, i) => !stray[i] && share(g) < 0.5);
  const C = inside.length ? [0, 1, 2, 3].map((s) => Math[s < 2 ? 'min' : 'max'](...inside.map((g) => g[s]))) : null;
  const gap = C && [0, 1, 2, 3].map((s) => ((s < 2 ? C[s] - B[s] : B[s] - C[s]) - half) * k);
  // 121 一整排字被壓過：跨線的塊散在這條邊的一半以上；擠在一小段的是滑鼠（手指游標有好幾塊），一大塊的是按鈕底色
  const row = [0, 1, 2, 3].map((s) => { const b = 1 - s % 2, on = all.filter((g, i) => cross[i].includes(s) && !stray[i] && H(g) * k <= 60 && W(g) < 0.5 * (B[2] - B[0])); return on.length && Math.max(...on.map((g) => g[b + 2])) - Math.min(...on.map((g) => g[b])) >= 0.5 * (B[b + 2] - B[b]) ? on.length : 0; });
  return { cut, gap, C, inside, outside, row };
}

// 內容到框線之間有沒有淡色底的邊（按鈕、標籤、選取的列）：有就把內容範圍推到那條邊。
// 兩端都伸出框外的是分隔線、表格底色，不算；回傳 { C, rules }，rules[s]＝那一側的分隔線位置（量淡色內容時跳過）
function shadeEdge(gray, W, H, B, C, k) {
  const out = C.slice(), rules = [[], [], [], []], px = (v) => Math.max(2, Math.round(v / k));
  for (let s = 0; s < 4; s++) {
    const a = s % 2, dir = s < 2 ? -1 : 1, q0 = Math.max(0, Math.round(B[1 - a])), side = a ? W : H, q1 = Math.min(side, Math.round(B[3 - a])), size = a ? H : W;
    const at = (p, q) => gray[a ? p * W + q : q * W + p], ok = (p) => p >= 0 && p < size;
    const mid = (p) => { const v = []; for (let q = q0; q < q1; q += 2) v.push(at(p, q)); return v.sort((x, y) => x - y)[v.length >> 1]; };
    const line = Math.round(B[s]);
    if (!ok(line) || q1 - q0 < 8) continue;
    // 框裡：和框線處的底色不一樣的範圍（圓角標籤的圓弧端也量得到）
    const bg = mid(line);
    for (const sh of FIT.shade) {   // 先找明顯的，沒有才找很淡的（白卡片放在米白底）
      const off = (p, u, v) => { let n = 0; for (let q = u; q < v; q++) if (Math.abs(at(p, q) - bg) >= sh) n++; return n / Math.max(1, v - u); };
      if (off(line, q0, q1) >= 0.12) continue;
      for (let p = line - dir; (p - C[s]) * dir > 0; p -= dir) {
        if (off(p, q0, q1) < 0.12) continue;
        const u = [Math.max(0, q0 - px(14)), Math.max(1, q0 - px(4))], v = [Math.min(side - 1, q1 + px(4)), Math.min(side, q1 + px(14))];
        if (off(p, ...u) > 0.7 && off(p, ...v) > 0.7) { rules[s].push(p); continue; }
        out[s] = p + (dir > 0 ? 1 : 0); break;
      }
      if (out[s] !== C[s]) break;
    }
    // 框線畫在底色裡面、離它的邊不到 6 px：整條直邊、兩側底色不一樣、兩端沒伸出框外
    if (out[s] !== C[s]) continue;
    for (let p = line + dir; (p - line) * dir <= px(6) && ok(p + dir * px(8)); p += dir) {
      const diff = (q) => [3, 8].every((o) => [2, 4].every((i) => Math.abs(at(p + dir * px(o), q) - at(line - dir * px(i), q)) > FIT.shade[1]));   // 框線裡側和邊外面的底色比：細的分隔線兩側一樣，不算
      let run = 0, best = 0;
      for (let q = q0; q < q1; q++) { run = diff(q) ? run + 1 : 0; if (run > best) best = run; }
      if (best < 0.6 * (q1 - q0)) continue;
      const ends = (u, v) => { let n = 0; for (let q = Math.max(0, u); q < Math.min(side, v); q++) if (diff(q)) n++; return n / Math.max(1, v - u); };
      if (ends(q0 - px(22), q0 - px(12)) < 0.3 && ends(q1 + px(12), q1 + px(22)) < 0.3) { out[s] = p; break; }
    }
  }
  return { C: out, rules };
}

// 收掉的那一條（框線舊位置 → 新位置）裡有沒有淡色內容
function blocked(gray, W, B, t, s, k, rules) {
  const half = FIT.sw / 2 / k, a = s % 2, dir = s < 2 ? 1 : -1;
  const p0 = Math.round(Math.min(B[s], t - dir * half)), p1 = Math.round(Math.max(B[s], t - dir * half)), q0 = Math.max(2, Math.round(B[1 - a])), q1 = Math.round(B[3 - a]);
  let faint = 0;
  for (let p = Math.max(2, p0); p < p1; p++) {
    if (rules.some((x) => Math.abs(x - p) <= 3)) continue;
    for (let q = q0; q < q1; q++) {
      const o = a ? p * W + q : q * W + p;
      if (Math.max(Math.abs(gray[o] - gray[o - 2]), Math.abs(gray[o] - gray[o - 2 * W])) > FIT.faint) faint++;
    }
  }
  return faint * k * k > 12;
}

// only：只看這幾邊（另一個時間點也有問題的；沒傳＝四邊都看）；also：另一個時間點框裡內容的範圍（收窄時兩個時間點都要包住）
export function markFit(gray, W, H, box, { k = 0.5, only = null, also = null } = {}) {
  const L = FIT.line / k, half = FIT.sw / 2 / k, look = FIT.look / k;
  const B = [box[0] - L, box[1] - L, box[0] + box[2] + L, box[1] + box[3] + L];   // 框線中心
  const R = [Math.max(0, Math.floor(B[0] - look)), Math.max(0, Math.floor(B[1] - look)), Math.min(W, Math.ceil(B[2] + look)), Math.min(H, Math.ceil(B[3] + look))];
  if (R[2] - R[0] < 8 || R[3] - R[1] < 8) return null;
  const all = blobs(gray, W, R, B, k).filter((g) => (g[3] - g[1]) * k >= FIT.glyph[0] && (g[2] - g[0]) * k >= 2
    && !(g[4] / ((g[2] - g[0]) * (g[3] - g[1])) < FIT.arc && Math.min(g[2] - g[0], g[3] - g[1]) * k > 6 && Math.max(g[2] - g[0], g[3] - g[1]) * k < 60));
  const m = measure(all, B, k);
  let rules = [[], [], [], []];
  if (m.C) {
    const e = shadeEdge(gray, W, H, B, m.C, k);
    m.C = e.C; rules = e.rules; m.gap = [0, 1, 2, 3].map((s) => ((s < 2 ? m.C[s] - B[s] : B[s] - m.C[s]) - half) * k);
  }
  // 該留多寬：照框裡字的高度（中位數）
  const hs = m.inside.map((g) => (g[3] - g[1]) * k).filter((h) => h >= 10).sort((a, b) => a - b);
  const pad = Math.min(FIT.pad[1], Math.max(FIT.pad[0], FIT.ratio * (hs[hs.length >> 1] ?? 0)));
  // 這一側最多能留多寬：旁邊有別的字就到正中間
  const roomOf = (s) => {
    const a = s % 2, dir = s < 2 ? -1 : 1;
    const near = m.outside.filter((g) => (a ? Math.min(g[2], m.C[2]) - Math.max(g[0], m.C[0]) : Math.min(g[3], m.C[3]) - Math.max(g[1], m.C[1])) > 0)
      .map((g) => (dir < 0 ? m.C[s] - g[a + 2] : g[a] - m.C[s])).filter((v) => v > -1 / k);
    return Math.min(half + pad / k, Math.max(0, Math.min(...near, Infinity)) / 2);
  };
  // 太緊但旁邊擠、已經差不多在正中間的不算（移了也不會比較好）
  const bad = [0, 1, 2, 3].filter((s) => (!only || only.includes(ZH[s])) && (m.cut[s] || (m.gap && m.gap[s] < FIT.tight && ((roomOf(s) - half) * k - m.gap[s] >= 2 || m.gap[s] < 0))));
  const out = { cut: ZH.filter((_, s) => m.cut[s] && bad.includes(s)), tight: ZH.filter((_, s) => !m.cut[s] && bad.includes(s)), gap: m.gap?.map((v) => Math.round(v)) ?? null, C: m.C, box: null, moved: 0, row: m.row };   // row＝每一邊壓到幾塊字（擠在一小段的滑鼠不算）
  if (!m.C) return out;
  // 貼齊：有問題的邊框線內緣離內容 pad；那一側 2×pad 內就有別的字時取兩者正中間
  const N = B.slice(), put = (s, d) => m.C[s] + (s < 2 ? -1 : 1) * d;
  for (const s of bad) N[s] = put(s, roomOf(s));
  // 留白均勻：左右一樣寬、上下一樣寬（一邊被旁邊的字擋住，另一邊跟著它）；左右擠的時候上下也不要撐太高
  const gapN = (s) => (Math.abs(N[s] - m.C[s]) - half) * k;
  const want = (a) => Math.min(half + pad / k, Math.max(Math.min(roomOf(a), roomOf(a + 2)), half + FIT.least / k));
  const lo = Math.min(want(0), want(1)) + FIT.ratioMax / k, odd = [];
  for (const a of [0, 1]) {
    const w = Math.min(want(a), lo), pair = [a, a + 2], d = pair.map((s) => Math.min(w, roomOf(s))), gs = pair.map(gapN);
    const tol = bad.length || odd.length ? 1 : FIT.even;   // 這個框已經要調了：其他邊一起調到剛好，不留「差不多」
    if (!pair.some((s) => bad.includes(s)) && gs.every((v, i) => Math.abs(v - (d[i] - half) * k) <= tol) && Math.abs(gs[0] - gs[1]) <= FIT.even) continue;
    const T = pair.map((s, i) => { const t = put(s, d[i]), o = also?.[s]; return o == null ? t : s < 2 ? Math.min(t, Math.max(B[s], o - half - 2 / k)) : Math.max(t, Math.min(B[s], o + half + 2 / k)); });
    const inward = pair.map((s, i) => (s < 2 ? T[i] - B[s] : B[s] - T[i]) * k);
    if (pair.some((s, i) => !bad.includes(s) && (inward[i] > FIT.trim || (inward[i] > 1 && blocked(gray, W, B, T[i], s, k, rules[s])) || (inward[i] < -1 && m.cut[s])))) continue;
    pair.forEach((s, i) => { if (!bad.includes(s) && Math.abs(T[i] - B[s]) * k > 1) odd.push(s); N[s] = T[i]; });
  }
  if (!bad.length && !odd.length) return out;
  N[0] = Math.max(half, N[0]); N[1] = Math.max(half, N[1]); N[2] = Math.min(W - half, N[2]); N[3] = Math.min(H - half, N[3]);
  const n2 = measure(all, N, k);
  if (n2.gap) n2.gap = n2.gap.map((v, s) => Math.min(v, ((s < 2 ? m.C[s] - N[s] : N[s] - m.C[s]) - half) * k));
  out.odd = ZH.filter((_, s) => odd.includes(s));
  out.moved = Math.round(Math.max(0, ...bad.map((s) => Math.abs(N[s] - B[s]))) * k);
  out.left = ZH.filter((_, s) => (bad.includes(s) || odd.includes(s)) && (n2.cut[s] || n2.gap?.[s] < 0));   // 貼齊後還是壓到的邊（旁邊擠到放不下一條線）
  out.after = n2.gap?.map((v) => Math.round(v)) ?? null;
  out.box = [Math.round(N[0] + L), Math.round(N[1] + L), Math.round(N[2] - N[0] - 2 * L), Math.round(N[3] - N[1] - 2 * L)];
  return out;
}

// 121 打碼的邊切到旁邊的字、圖示（作者：「模糊的地方可以更加精確，有點溢出」「開頭左下角的模糊範圍有點大」）：
//   → { cut: ['下'], box }：切到的字一半以上在打碼裡＝往外包住整個字，不到一半＝往內讓開；沒切到回 null
export function redactCut(gray, W, H, box, { k = 0.5 } = {}) {
  const B = [box[0], box[1], box[0] + box[2], box[1] + box[3]], look = FIT.look / k, room = 4 / k;
  const R = [Math.max(0, Math.floor(B[0] - look)), Math.max(0, Math.floor(B[1] - look)), Math.min(W, Math.ceil(B[2] + look)), Math.min(H, Math.ceil(B[3] + look))];
  if (R[2] - R[0] < 8 || R[3] - R[1] < 8) return null;
  const all = blobs(gray, W, R, B, k).filter((g) => (g[3] - g[1]) * k >= FIT.glyph[0] && (g[2] - g[0]) * k >= 2 && g[4] / ((g[2] - g[0]) * (g[3] - g[1])) >= FIT.arc);
  const m = measure(all, B, k), N = B.slice();
  if (!m.cut.some(Boolean)) return null;
  for (const s of [0, 1, 2, 3]) {
    if (!m.cut[s]) continue;
    const a = s % 2, on = [...m.inside.map((g) => [g, 1]), ...m.outside.map((g) => [g, 0])].filter(([g]) => g[a] < B[s] - 1 / k && g[a + 2] > B[s] + 1 / k && Math.min(g[3 - a], B[3 - a]) > Math.max(g[1 - a], B[1 - a]));
    const take = on.filter(([, i]) => i).map(([g]) => g), leave = on.filter(([, i]) => !i).map(([g]) => g);
    if (take.length) N[s] = s < 2 ? Math.min(...take.map((g) => g[a])) - room : Math.max(...take.map((g) => g[a + 2])) + room;
    else if (leave.length) N[s] = s < 2 ? Math.max(...leave.map((g) => g[a + 2])) + room : Math.min(...leave.map((g) => g[a])) - room;
  }
  const o = [Math.max(0, N[0]), Math.max(0, N[1]), Math.min(W, N[2]), Math.min(H, N[3])].map(Math.round);
  // 讓開之後剩不到原本一半（打碼壓到的是整片圖、整塊底色）：量出來的框不能用，只說切到，不給數字
  const w = o[2] - o[0], h = o[3] - o[1], ok = w >= box[2] / 2 && h >= box[3] / 2;
  return { cut: ZH.filter((_, s) => m.cut[s]), box: ok ? [o[0], o[1], w, h] : null };
}
function redactJob({ file, sec, box, k }) { const f = frameGray(file, sec); return f && redactCut(f.gray, f.W, f.H, box, { k }); }

const SELF = fileURLToPath(import.meta.url), VER = 13;
function fitJob({ file, secs, box, k }) {
  const f = frameGray(file, secs[0]);
  if (!f) return null;
  const a = markFit(f.gray, f.W, f.H, box, { k });
  if (!a?.box || secs.length < 2) return a;
  const g = frameGray(file, secs[1]), b = g && markFit(g.gray, g.W, g.H, box, { k });
  if (!b?.gap) return a;   // 後面那一刻框裡已經沒東西（換頁、捲走）：只能照出現那一刻
  const only = [...b.cut, ...b.tight];
  return markFit(f.gray, f.W, f.H, box, { k, only, also: b.C });
}

// 121 liveAll(jobs, { cacheFile }) → [{ head, tail, n }]（lib/mark-live.mjs）：同一套快取和子行程
export const liveAll = (jobs, opt) => runAll(jobs.map((j) => ({ ...j, live: 1 })), (j, f) => ['live', LIVE, ...f, j.box, j.at.map((v) => +v.toFixed(2))], opt);
export const redactAll = (jobs, opt) => runAll(jobs.map((j) => ({ ...j, redact: 1 })), (j, f) => ['redact', 2, FIT, ...f, j.sec, j.box, +j.k.toFixed(3)], opt);
export const fitAll = (jobs, opt) => runAll(jobs, (j, f) => [VER, FIT, ...f, j.secs, j.box, +j.k.toFixed(3)], opt);

const mem = new Map();
function runAll(jobs, sigOf, { cacheFile = null } = {}) {
  if (!jobs.length) return [];
  if (cacheFile && !mem.has(cacheFile)) { try { mem.set(cacheFile, JSON.parse(fs.readFileSync(cacheFile, 'utf8'))); } catch { mem.set(cacheFile, {}); } }
  const db = cacheFile ? mem.get(cacheFile) : {};
  const keys = jobs.map((j) => { const st = fs.statSync(j.file); return createHash('md5').update(JSON.stringify(sigOf(j, [path.basename(j.file), st.size, Math.round(st.mtimeMs)]))).digest('hex').slice(0, 16); });
  const todo = jobs.filter((_, i) => !(keys[i] in db)), tk = keys.filter((x) => !(x in db));
  if (todo.length) {
    const r = spawnSync(process.execPath, [SELF, '--jobs'], { input: JSON.stringify(todo), maxBuffer: 1 << 26, encoding: 'utf8' });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* ffmpeg、子行程跑不起來：這次不貼齊，不擋 build */ }
    if (out) { tk.forEach((x, i) => { db[x] = out[i]; }); if (cacheFile) { try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(db)); } catch { /* 快取寫不進去就下次再量 */ } } }
  }
  return keys.map((x) => db[x] ?? null);
}

if (!isMainThread && workerData?.fitJobs) parentPort.postMessage(workerData.fitJobs.map(([i, j]) => [i, j.live ? liveJob(j) : j.redact ? redactJob(j) : fitJob(j)]));
else if (isMainThread && process.argv[2] === '--jobs' && isMain(import.meta.url)) {
  const jobs = JSON.parse(fs.readFileSync(0, 'utf8')).map((j, i) => [i, j]), n = Math.min(4, jobs.length), out = [];
  await Promise.all([...Array(n)].map((_, w) => new Promise((ok, no) => {
    const t = new Worker(SELF, { workerData: { fitJobs: jobs.filter((_, i) => i % n === w) } });
    t.on('message', (r) => { for (const [i, v] of r) out[i] = v; ok(); }); t.on('error', no);
  })));
  process.stdout.write(JSON.stringify(out.map((x) => x ?? null)));
}
