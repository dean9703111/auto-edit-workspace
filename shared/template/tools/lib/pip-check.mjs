// 108：講者小視窗（直式＝講者面板）真的看得到人嗎
// 起因（ppa-01-1 3:14–3:39，作者：「子母畫面的人不見了」）：連續 12 段全畫面動畫，換卡時一段比一段多墊一層，最前面兩段疊到 z 42、41，
//   蓋過小視窗的 z 40；設定都對，只有畫面上沒有人，驗收也沒量畫面，所以沒抓到。兩道檢查：
//   coveredPips(html) → build：照合成檔的上下層判，同一時間有整段畫面疊在小視窗上面就列出來
//   missingPips({ html, final, rough }) → qc final：完成影片的小視窗和同一刻的錄影比對，不像就是沒有人
import { spawn } from 'node:child_process';

const attr = (t, re) => { const m = t.match(re); return m ? Number(m[1]) : null; };
const px = (s, k) => attr(s, new RegExp(`(?:^|[;\\s])${k}:\\s*(-?[\\d.]+)px`));

// 合成檔（index.html）的小視窗片段：區間（完成影片秒數）、錄影起點、外框與裡面錄影的位置（畫布 px）、z、在檔案裡的先後
export function pipPiecesOf(html) {
  const css = html.match(/\n\s*\.pip \{([^}]*)\}/)?.[1] || '';
  const z = attr(css, /z-index:\s*(\d+)/) ?? 40;
  return [...html.matchAll(/<div class="pip[^"]*" id="pip-([^"]+)"([^>]*)>\s*<video ([^>]*)>/g)].map((m) => {
    const box = ['left', 'top', 'width', 'height'].map((k) => px(m[2].match(/style="([^"]*)"/)?.[1] || '', k) ?? px(css, k) ?? 0);
    const st = m[3].match(/style="([^"]*)"/)?.[1] || '', start = attr(m[3], /data-start="([\d.]+)"/);
    return { id: m[1], start, end: start + attr(m[3], /data-duration="([\d.]+)"/), ms: attr(m[3], /data-media-start="([\d.]+)"/) ?? 0, rate: attr(m[3], /data-playback-rate="([\d.]+)"/) ?? 1,
      box, video: ['left', 'top', 'width', 'height'].map((k) => px(st, k) ?? 0), z, at: m.index };
  });
}

// 疊在小視窗上面的整段畫面（id="el-…"，字幕不算；z ≥ 50 的透明字卡本來就蓋在最上面，也不算）：[{ id, by, z, start, end }]
export function coveredPips(html) {
  const segs = [...html.matchAll(/<div id="el-([^"]+)"[^>]*>/g)].filter((m) => m[1] !== 'captions').map((m) => ({ id: m[1], at: m.index, z: attr(m[0], /z-index:\s*(\d+)/), start: attr(m[0], /data-start="([\d.]+)"/), dur: attr(m[0], /data-duration="([\d.]+)"/) }))
    .filter((s) => s.z != null && s.z < 50 && s.start != null && s.dur != null);
  return pipPiecesOf(html).flatMap((p) => segs.filter((s) => s.z > p.z || (s.z === p.z && s.at > p.at))
    .map((s) => ({ id: p.id, by: s.id, z: s.z, start: Math.max(p.start, s.start), end: Math.min(p.end, s.start + s.dur) })).filter((x) => x.end - x.start > 0.05));
}

const FPS = 2, SCALE = 8;         // 每 0.5 秒一格、縮到 1/8（1920×1080 → 240×135）：10 分鐘的片約 40 MB
const LIKE = 0.6, MISS = 1;       // 相似度（正規化相關，0–1）低於 0.6 算不像；連續不像 ≥ 1 秒才報（進場、換鏡頭的那一兩格不算）
const HEAD = 0.8, TAIL = 0.5;     // 小視窗頭尾淡入、飛入、淡出的時間不量
const INSET = 12;                 // 外框線和圓角不量（畫布 px）

const grays = (file, w, h) => new Promise((ok, no) => {
  const p = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-an', '-vf', `fps=${FPS}:round=near,scale=${w}:${h}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const out = []; let err = '';
  p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => { err += d; });
  p.on('error', no);
  p.on('close', (code) => (code === 0 && out.length ? ok(Buffer.concat(out)) : no(new Error(`讀不到 ${file}：${err.trim().slice(0, 200)}`))));
});

// 兩塊灰階像不像（正規化相關）：整塊同一個顏色（空白）＝0
export function alike(a, b) {
  const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return aa < n || bb < n ? 0 : ab / Math.sqrt(aa * bb);
}

// 沒有人的區間：[{ id, start, end, like }]；checked＝量了幾片（太短的不量）
export async function missingPips({ html, final, rough, W = 1920, H = 1080 }) {
  const list = pipPiecesOf(html).filter((p) => p.end - p.start >= HEAD + TAIL + MISS);
  if (!list.length) return { checked: 0, missing: [] };
  const w = Math.round(W / SCALE), h = Math.round(H / SCALE), size = w * h;
  const [F, R] = await Promise.all([grays(final, w, h), grays(rough, w, h)]);
  const nF = Math.floor(F.length / size), nR = Math.floor(R.length / size);
  const missing = [];
  for (const p of list) {
    const x0 = Math.ceil((p.box[0] + INSET) / SCALE), x1 = Math.floor((p.box[0] + p.box[2] - INSET) / SCALE), y0 = Math.ceil((p.box[1] + INSET) / SCALE), y1 = Math.floor((p.box[1] + p.box[3] - INSET) / SCALE);
    const [vl, vt, vw, vh] = p.video;
    let run = null;
    const flush = () => { if (run && run.n / FPS >= MISS) missing.push({ id: p.id, start: run.a, end: run.b, like: Math.round(run.sum / run.n * 100) / 100 }); run = null; };
    for (let k = Math.ceil((p.start + HEAD) * FPS); k <= Math.floor((p.end - TAIL) * FPS) && k < nF; k++) {
      const j = Math.round((p.ms + (k / FPS - p.start) * p.rate) * FPS);
      if (j < 0 || j >= nR) continue;
      const a = [], b = [];
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const sx = Math.round(((x + 0.5) * SCALE - p.box[0] - vl) / vw * w - 0.5), sy = Math.round(((y + 0.5) * SCALE - p.box[1] - vt) / vh * h - 0.5);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h || y >= h || x >= w) continue;
        a.push(F[k * size + y * w + x]); b.push(R[j * size + sy * w + sx]);
      }
      const c = alike(a, b);
      if (c < LIKE) { run ??= { a: k / FPS, n: 0, sum: 0 }; run.b = (k + 1) / FPS; run.n++; run.sum += c; } else flush();
    }
    flush();
  }
  return { checked: list.length, missing };
}
