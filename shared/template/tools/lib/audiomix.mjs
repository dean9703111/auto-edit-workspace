// 聲音直接混（094，零依賴）：完成影片的整條聲音不經過 HyperFrames，用 ffmpeg 解碼、這裡相加、ffmpeg 壓成 AAC。
//
// 為什麼：HyperFrames 的混音是每一顆音效各接一條 adelay（前面補靜音到它的秒數）再全部進 amix；51 分鐘、300 顆音效＝
//   幾十萬秒的靜音在濾鏡裡跑，加上聲音合成還要截一張 16×16 的空白畫面，EP2 整條要 6–11 分鐘。直接相加只要幾十秒。
// 算法照 HyperFrames 的（node_modules/hyperframes 的 processCompositionAudio、mixAudioTracks），所以混出來的聲音一樣：
//   每一軌 ffmpeg 解成 48 kHz 雙聲道 s16（-ss 起點 -t 長度；單聲道用 pan 複製成兩聲道）→ ×音量 → 淡入／淡出（直線）
//   → 放在 round(起點×1000) 毫秒 → 全部相加（float32，不正規化）→ 裁／補到片長
//   → 壓成 AAC 192k，true peak 超過 −1 dBTP 就限幅再壓（lib/audiolimit.mjs，HyperFrames 交付前那一步的移植）。
//   EP2 實測：成品和 HyperFrames 混的位元流相同（AAC 檔、解碼後的 md5 都一樣）。
// 只認得 build 會寫的屬性；有不認得的（變速、loop、效果鏈、音量自動化…）回 null，呼叫端照舊交給 HyperFrames。
//
//   mixTracks(tags)                              → [{ id, src, start, dur, from, volume, fadeIn, fadeOut }]｜null
//   mixAudio({ tracks, dur, baseDir, tmp, out, run, check }) → { ok: true, frames, peak, passes, ceiling, sec }｜{ ok: false, why }
import fs from 'node:fs';
import path from 'node:path';
import { deliverAac } from './audiolimit.mjs';

export const MIX_RATE = 48000;
const CH = 2, BLOCK = MIX_RATE * 8;            // 一次算 8 秒
const MIX_SLICE = 96;                          // HyperFrames 的 MAX_MIX_INPUTS：超過這麼多軌就分批加總
const SMALL = MIX_RATE * 60;                   // 一分鐘以內的檔整個讀進記憶體（音效），比較長的（底片、底樂）邊算邊讀
const KNOWN = new Set(['id', 'src', 'class', 'data-start', 'data-duration', 'data-media-start', 'data-track-index', 'data-volume', 'data-fade-in', 'data-fade-out', 'data-has-audio', 'playsinline', 'preload', 'crossorigin']);

const attrsOf = (tag) => {
  const head = /^<(?:audio|video)\b([^>]*)>/.exec(tag)?.[1];
  if (head == null) return null;
  const out = {};
  for (const m of head.matchAll(/([a-zA-Z_:][-\w:.]*)(?:\s*=\s*"([^"]*)")?/g)) out[m[1].toLowerCase()] = m[2] ?? '';
  return out;
};
const num = (v, d) => { if (v == null || v === '') return d; const n = Number(v); return Number.isFinite(n) ? n : NaN; };

// tags：<audio …>／底片的 <video …>（src 相對 work/hyperframes）。照 tags 的順序相加（和 HyperFrames 的輸入順序一樣）
export function mixTracks(tags) {
  const out = [];
  for (const tag of tags) {
    const a = attrsOf(tag);
    if (!a || !a.src || /^[a-z]+:\/\//i.test(a.src)) return null;
    if (Object.keys(a).some((k) => !KNOWN.has(k))) return null;
    const t = { id: a.id || '', src: a.src, start: num(a['data-start'], 0), dur: num(a['data-duration'], null), from: num(a['data-media-start'], 0),
      volume: num(a['data-volume'], 1), fadeIn: num(a['data-fade-in'], 0), fadeOut: num(a['data-fade-out'], 0) };
    if ([t.start, t.from, t.volume, t.fadeIn, t.fadeOut].some((n) => Number.isNaN(n) || n < 0) || Number.isNaN(t.dur) || t.volume > 2) return null;
    if (t.dur != null && !(t.dur > 0)) t.dur = null;   // HyperFrames：沒寫長度＝播到檔尾
    out.push(t);
  }
  return out;
}

const sec =(n) => Number(n.toFixed(6)).toString();
const yieldNow = () => new Promise((r) => setImmediate(r));

// 淡入淡出加起來比這一軌長就等比例縮（HyperFrames 的 clampFadesToDuration）
function fades(t, frames) {
  let fi = t.fadeIn || 0, fo = t.fadeOut || 0;
  const d = frames / MIX_RATE;
  if (fi + fo > d && d > 0) { const k = d / (fi + fo); fi *= k; fo *= k; }
  const nIn = Math.round(fi * MIX_RATE), nOut = Math.round(fo * MIX_RATE);
  return { nIn, nOut, outAt: Math.round(Math.max(0, d - fo) * MIX_RATE) };
}

export async function mixAudio({ tracks, dur, baseDir, tmp, out, run, check = () => {}, jobs = 6, pcm = null }) {   // pcm：測試用，相加的結果（float32）另存一份
  const t0 = Date.now();
  const total = Math.round(dur * MIX_RATE);
  if (!(total > 0)) return { ok: false, why: `片長 ${dur} 秒不對` };
  const dir = path.join(tmp, 'mix');
  fs.mkdirSync(dir, { recursive: true });
  const fail = (why) => { fs.rmSync(dir, { recursive: true, force: true }); return { ok: false, why }; };

  // 1. 每個檔問一次聲道數；同一個檔、同一段只解一次（章節音效用幾十次）
  const files = [...new Set(tracks.map((t) => t.src))];
  const chans = new Map();
  const pool = async (items, n, fn) => {
    let i = 0, err = null;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      while (i < items.length && !err) { const it = items[i++]; const e = await fn(it); if (e) err = e; }
    }));
    return err;
  };
  let e = await pool(files, jobs, async (src) => {
    check();
    const file = path.resolve(baseDir, src);
    if (!fs.existsSync(file)) return `找不到 ${src}`;
    const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'csv=p=0', file], {});
    const c = parseInt(String(r.stdout).trim(), 10);
    if (r.code !== 0 || !(c > 0)) return `${src} 沒有聲音可以讀`;
    chans.set(src, c);
    return null;
  });
  if (e) return fail(e);
  const keyOf = (t) => `${t.src}|${t.from}|${t.dur ?? ''}`;
  const decoded = new Map();
  for (const t of tracks) if (!decoded.has(keyOf(t))) decoded.set(keyOf(t), { t, file: path.join(dir, `d${decoded.size}.s16`) });
  e = await pool([...decoded.values()], jobs, async ({ t, file }) => {
    check();
    const args = ['-y', '-hide_banner', '-v', 'error'];
    if (t.from > 0 || t.dur != null) args.push('-ss', sec(t.from));
    if (t.dur != null) args.push('-t', sec(t.dur));
    args.push('-i', path.resolve(baseDir, t.src), '-vn', '-map', '0:a:0', '-acodec', 'pcm_s16le', '-ar', String(MIX_RATE));
    if (chans.get(t.src) === 1) args.push('-af', 'pan=stereo|FL=FL+FC|FR=FR+FC'); else args.push('-ac', String(CH));
    args.push('-f', 's16le', file);
    const r = await run('ffmpeg', args, {});
    if (r.code !== 0 || !fs.existsSync(file)) return `解 ${t.src} 失敗：${String(r.stderr).trim().slice(-160)}`;
    return null;
  });
  if (e) return fail(e);

  // 2. 每一軌：放在第幾格、有幾格、音量、淡入淡出
  const srcs = new Map();   // 解好的檔 → { fd, frames, mem }
  const open = (file) => {
    if (srcs.has(file)) return srcs.get(file);
    const frames = Math.floor(fs.statSync(file).size / (CH * 2));
    const s = { fd: fs.openSync(file, 'r'), frames, mem: null };
    if (frames <= SMALL) { const ab = new ArrayBuffer(frames * CH * 2); fs.readSync(s.fd, new Uint8Array(ab), 0, ab.byteLength, 0); s.mem = new Int16Array(ab); }
    srcs.set(file, s);
    return s;
  };
  const closeAll = () => { for (const s of srcs.values()) { try { fs.closeSync(s.fd); } catch { /* 已經關了 */ } } };
  const lanes = [];
  let delivered = null;
  try {
    for (const [index, t] of tracks.entries()) {
      const s = open(decoded.get(keyOf(t)).file);
      const want = t.dur != null ? Math.ceil(t.dur * MIX_RATE - 1e-6) : s.frames;
      const n = Math.min(s.frames, want);
      const at = Math.round(t.start * 1000) * (MIX_RATE / 1000);
      if (n <= 0 || at >= total) continue;
      lanes.push({ s, at, n, slice: Math.floor(index / MIX_SLICE), gain: Math.fround(Math.max(0, t.volume)), ...fades(t, n) });
    }
    // 3. 一塊一塊相加，寫成 float32
    const mixFile = path.join(dir, 'mix.f32');
    const fd = fs.openSync(mixFile, 'w');
    try {
      const buf = new Float32Array(BLOCK * CH), part = new Float32Array(BLOCK * CH);
      const io = new ArrayBuffer(BLOCK * CH * 2), io8 = new Uint8Array(io), io16 = new Int16Array(io);
      for (let b = 0; b < total; b += BLOCK) {
        check();
        const len = Math.min(BLOCK, total - b);
        buf.fill(0);
        // 相加的順序照 HyperFrames：每 96 軌一批各自從 0 加起，再一批一批疊上去（float32 的捨入才會一樣）。第一批直接加在成品上
        let cur = 0, acc = buf, lo = Infinity, hi = -Infinity;
        const fold = () => { if (acc === part && hi > lo) { for (let i = lo; i < hi; i++) buf[i] += part[i]; part.fill(0, lo, hi); } lo = Infinity; hi = -Infinity; };
        for (const L of lanes) {
          const a = Math.max(b, L.at), z = Math.min(b + len, L.at + L.n);
          if (a >= z) continue;
          if (L.slice !== cur) { fold(); cur = L.slice; acc = cur === 0 ? buf : part; }
          if ((a - b) * CH < lo) lo = (a - b) * CH;
          if ((z - b) * CH > hi) hi = (z - b) * CH;
          const k0 = a - L.at, cnt = z - a;
          let pcm = L.s.mem, base = k0 * CH;
          if (!pcm) { fs.readSync(L.s.fd, io8, 0, cnt * CH * 2, k0 * CH * 2); pcm = io16; base = 0; }
          const g = L.gain, o = (a - b) * CH;
          const plain = k0 >= L.nIn && k0 + cnt <= (L.nOut > 0 ? L.outAt : L.n);
          if (plain) {
            for (let i = 0, m = cnt * CH; i < m; i++) acc[o + i] += Math.fround((pcm[base + i] / 32768) * g);
          } else {
            for (let f = 0; f < cnt; f++) {
              const k = k0 + f;
              let w = 1;
              if (k < L.nIn) w *= k / L.nIn;
              if (L.nOut > 0 && k >= L.outAt) w *= Math.max(0, (L.outAt + L.nOut - k) / L.nOut);
              for (let c = 0; c < CH; c++) acc[o + f * CH + c] += Math.fround(Math.fround((pcm[base + f * CH + c] / 32768) * g) * w);
            }
          }
        }
        fold();
        fs.writeSync(fd, new Uint8Array(buf.buffer, 0, len * CH * 4));
        await yieldNow();
      }
    } finally { fs.closeSync(fd); }
    closeAll();
    check();
    if (pcm) fs.copyFileSync(mixFile, pcm);
    // 4. 壓成 AAC；壓好之後 true peak 超過 −1 dBTP 就限幅再壓（lib/audiolimit.mjs，和 HyperFrames 交付前那一步同一套）
    delivered = await deliverAac({ run, pcm: mixFile, out, total: total / MIX_RATE, tmp: dir, check });
    if (!delivered.ok) return fail(delivered.why);
  } catch (err) {
    closeAll();
    if (err?.canceled) { fs.rmSync(dir, { recursive: true, force: true }); throw err; }
    return fail(`直接混聲音出錯：${err.message}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, frames: total, tracks: lanes.length, peak: delivered.peak, passes: delivered.passes, ceiling: delivered.ceiling, sec: Math.round((Date.now() - t0) / 100) / 10 };
}
