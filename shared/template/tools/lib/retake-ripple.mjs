// 093 補錄接進初剪、後面整段跟著移（ripple）：新錄音長了，後面的聲音、字幕、字卡、動畫一起往後；短了一起往前。不剪掉、不留空白。
//
// 做法：重做 work/rough.mp4——原本那一段講話 [a, b] 換成新錄音（長 L），畫面那一段跟著拉長／縮短（只有聲音的段落是黑的），
// 其他照舊；之後所有寫 rough.mp4 秒數的地方照同一個對應 S(t) 移：字幕、逐字稿、剪接點、plan.json 的 edit 與寫秒數的欄位、
// 聲音檢查、補錄台。寫 #N、#N@詞 的字卡動畫跟著字幕的時間走，不用改。
//
//   snapList(list, fps)          → [{ id, a, b, L, d }]：起迄、新長度對齊到整格（聲音樣本數＝格數 × 1600，畫面和聲音才不會越走越偏）
//   rippleMap(list)              → S(t)：舊 rough 秒數 → 新 rough 秒數（連續、單調；換掉的那一段照比例）
//   shiftSrtText / shiftWords / shiftPlan / shiftCutpoints   照 S 移
//   rebuildRough(src, dst, list, { work, onProgress })   做新的 rough.mp4（整支重新編碼一次；聲音在 PCM 上接）
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { r3 } from './time.mjs';

export const RATE = 48000;
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export function snapList(list, fps = 30) {
  const f = (t) => Math.round(t * fps) / fps;
  return [...list].sort((x, y) => x.a - y.a).map((x) => {
    const a = f(x.a), b = Math.max(a + 1 / fps, f(x.b)), L = Math.max(1, Math.round(x.L * fps)) / fps;
    return { ...x, a: r3(a), b: r3(b), L: r3(L), d: r3(L - (b - a)), frames: Math.round(L * fps) };
  }).filter((x, i, arr) => i === 0 || x.a >= arr[i - 1].b - 1e-6);
}

export function rippleMap(list) {
  const segs = [];
  let acc = 0;
  for (const x of list) { segs.push({ ...x, before: acc }); acc += x.d; }
  const S = (t) => {
    if (!isNum(t)) return t;
    let shift = 0;
    for (const s of segs) {
      if (t < s.a) break;
      if (t < s.b) return r3(s.a + s.before + (t - s.a) * (s.L / (s.b - s.a)));
      shift = s.before + s.d;
    }
    return r3(t + shift);
  };
  return Object.assign(S, { total: r3(acc), segs });
}

// 094 沒被換掉的底片：舊 rough [r1, r2) 的畫面在新 rough 往後 d 秒（換掉的那一段畫面被拉長／縮短，不算）。
// 輸出完成影片時用它判斷舊的完成影片哪些畫面搬個位置還能用（lib/timemap.mjs）；頭尾用 ±1e9 代表無限
export function ripplePieces(list) {
  const out = [];
  let at = -1e9, acc = 0;
  for (const x of list) { if (x.a > at) out.push({ r1: at, r2: x.a, d: r3(acc) }); at = x.b; acc += x.d; }
  out.push({ r1: at, r2: 1e9, d: r3(acc) });
  return out;
}
export const LINEAGE = 'rough-lineage.json';   // work/.jobs/ 底下：[{ from, to, map, at }]，from／to＝work/rough.mp4 重做前後的「大小:修改時間」
export function noteLineage(jobsDir, rec, { keep = 20 } = {}) {
  const file = path.join(jobsDir, LINEAGE);
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  list.push(rec);
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(list.slice(-keep))}\n`);
}

// rough.srt：每一則的起迄照 S（換掉的那一段照比例，句子自然落在新錄音裡）
export function shiftSrtText(srtText, S, { parseSrtBlocks, writeSrt }) {
  const P = parseSrtBlocks(srtText);
  const cues = P.blocks.map(({ n, start, end, text }, i) => ({ n, start: S(start), end: S(end), text, src: i }));
  return writeSrt(srtText, cues);
}
// 逐字稿：換掉的那一段用新錄音聽寫的詞（有的話），其他照 S
export function shiftWords(words, S, list) {
  const inside = (w) => list.find((x) => w.start >= x.a - 1e-6 && w.end <= x.b + 1e-6);
  const out = [];
  for (const w of words) {
    const x = inside(w);
    if (x && x.words?.length) continue;
    out.push({ ...w, start: S(Number(w.start)), end: S(Number(w.end)) });
  }
  for (const x of list) if (x.words?.length) {
    const a = S(x.a);
    for (const w of x.words) out.push({ text: w.text, start: r3(a + Math.min(x.L, Number(w.start))), end: r3(a + Math.min(x.L, Number(w.end))) });
  }
  return out.sort((p, q) => p.start - q.start);
}
// plan.json：edit（cuts、gains、joins、sfx）與段落寫秒數的 from／to／at（寫 #N 的跟著字幕走，不用改）
const numLike = (v) => isNum(v) || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()));
const mapNum = (v, S) => (isNum(v) ? S(v) : String(S(Number(v))));
export function shiftPlan(plan, S) {
  const out = JSON.parse(JSON.stringify(plan));
  const e = out.edit;
  if (e && typeof e === 'object') {
    if (Array.isArray(e.cuts)) e.cuts = e.cuts.map((c) => (Array.isArray(c) ? [S(c[0]), S(c[1])] : c));
    if (Array.isArray(e.gains)) e.gains = e.gains.map((g) => (g && typeof g === 'object' ? { ...g, ...(isNum(g.from) ? { from: S(g.from) } : {}), ...(isNum(g.to) ? { to: S(g.to) } : {}) } : g));
    if (Array.isArray(e.joins)) e.joins = e.joins.map((j) => (j && isNum(j.at) ? { ...j, at: S(j.at) } : j));
    if (Array.isArray(e.sfx)) e.sfx = e.sfx.map((x) => (x && isNum(x.at) ? { ...x, at: S(x.at) } : x));
  }
  for (const s of Array.isArray(out.scenes) ? out.scenes : []) {
    if (!s || typeof s !== 'object') continue;
    for (const k of ['from', 'to', 'at']) if (numLike(s[k])) s[k] = mapNum(s[k], S);
  }
  return out;
}
export function shiftCutpoints(cp, S) {
  if (!cp || typeof cp !== 'object') return cp;
  const out = { ...cp };
  if (Array.isArray(cp.cuts)) out.cuts = cp.cuts.map((c) => (c && isNum(c.at) ? { ...c, at: S(c.at) } : c));
  return out;
}

// setpts 的對應式（秒）：和 rippleMap 一樣的分段
export function setptsExpr(list) {
  let acc = 0, expr = null;
  const parts = [];
  for (const x of list) {
    const k = x.L / (x.b - x.a);
    parts.push({ a: x.a, b: x.b, inside: `${x.a + acc}+(T-${x.a})*${r3(k)}`, after: x.d, before: acc });
    acc += x.d;
  }
  // 從後往前包：if(lt(T,a1), T+c0, if(lt(T,b1), inside1, if(lt(T,a2), T+c1, … T+cn)))
  expr = `T+${r3(acc)}`;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    expr = `if(lt(T\\,${p.a})\\,T+${r3(p.before)}\\,if(lt(T\\,${p.b})\\,${p.inside.replace(/,/g, '\\,')}\\,${expr}))`;
  }
  return `(${expr})/TB`;
}

const run = (args, opts = {}) => {
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { maxBuffer: 1 << 26, windowsHide: true, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`ffmpeg 失敗：${String(r.stderr).trim().slice(-400)}`);
  return r;
};

// 聲音在 PCM（s16le 雙聲道 48k）上接好：原本 [a, b] 換成新錄音（長 L），接點前後淡化 → 回傳 raw 檔路徑
export function spliceAudioRaw(src, list, work) {
  fs.mkdirSync(work, { recursive: true });
  const oldRaw = path.join(work, 'audio-old.raw'), newRaw = path.join(work, 'audio-new.raw');
  run(['-i', src, '-vn', '-map', '0:a:0', '-ac', '2', '-ar', String(RATE), '-f', 's16le', oldRaw]);
  const BPS = 4;   // 每個樣本 2 聲道 × 16 bit
  const fin = fs.openSync(oldRaw, 'r'), fout = fs.openSync(newRaw, 'w');
  const total = fs.fstatSync(fin).size / BPS;
  // 原本的聲音在接點前後淡出／淡入（FADE 秒），新錄音本身也有淡入淡出：接點不會「啪」一聲
  const FADE = Math.round(0.012 * RATE);
  const copy = (from, to, { fadeIn = false, fadeOut = false } = {}) => {
    const buf = Buffer.alloc(1 << 23);
    for (let s = from; s < to;) {
      const n = Math.min(buf.length / BPS, to - s);
      const got = fs.readSync(fin, buf, 0, n * BPS, s * BPS);
      if (!got) break;
      const cnt = got / BPS;
      for (let k = 0; k < cnt; k++) {
        const abs = s + k;
        let g = 1;
        if (fadeIn && abs - from < FADE) g = Math.min(g, (abs - from) / FADE);
        if (fadeOut && to - abs <= FADE) g = Math.min(g, (to - abs - 1) / FADE);
        if (g < 1) for (let c = 0; c < 2; c++) { const o = k * BPS + c * 2; buf.writeInt16LE(Math.round(buf.readInt16LE(o) * Math.max(0, g)), o); }
      }
      fs.writeSync(fout, buf, 0, got);
      s += cnt;
    }
  };
  try {
    let pos = 0;
    for (const x of list) {
      const a = Math.round(x.a * RATE), b = Math.round(x.b * RATE), n = Math.round(x.L * RATE);
      copy(pos, Math.min(a, total), { fadeIn: pos > 0, fadeOut: true });
      const r = run(['-i', x.file, '-ac', '2', '-ar', String(RATE), '-af', `apad=whole_len=${n},atrim=end_sample=${n}`, '-f', 's16le', 'pipe:1'], { maxBuffer: 1 << 28 });
      fs.writeSync(fout, r.stdout);
      pos = b;
    }
    copy(pos, total, { fadeIn: pos > 0 });
  } finally { fs.closeSync(fin); fs.closeSync(fout); try { fs.rmSync(oldRaw, { force: true }); } catch { /* 留著也沒關係 */ } }
  return newRaw;
}

// 新的 rough.mp4（整支重新編碼；rebuildRoughFast 不行時的退路）：聲音先在 PCM 上接好，畫面用 setpts＋fps 一次重新編碼
export async function rebuildRough(src, dst, list, { work, fps = 30, onProgress = () => {} } = {}) {
  const newRaw = spliceAudioRaw(src, list, work);
  const script = path.join(work, 'video.filter');
  fs.writeFileSync(script, `[0:v]setpts='${setptsExpr(list)}',fps=${fps}[v]`);
  const expect = r3(Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]).stdout) + list.reduce((s, x) => s + x.d, 0));
  const args = ['-y', '-v', 'error', '-progress', 'pipe:1', '-i', src, '-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', newRaw,
    '-/filter_complex', script, '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps),
    '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', dst];
  await new Promise((ok, bad) => {
    const p = spawn('ffmpeg', args, { windowsHide: true });
    let err = '', last = -1;
    p.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_ms=(\d+)/g);
      if (m) { const t = Number(m[m.length - 1].split('=')[1]) / 1e6, pct = Math.min(99, Math.floor(t / expect * 100)); if (pct !== last) { last = pct; onProgress(pct); } }
    });
    p.stderr.on('data', (d) => { err += d; if (err.length > 8000) err = err.slice(-4000); });
    p.on('close', (code) => (code === 0 ? ok() : bad(new Error(`重做初剪失敗（ffmpeg ${code}）：${err.trim().slice(-400)}`))));
    p.on('error', bad);
  });
  try { fs.rmSync(newRaw, { force: true }); } catch { /* 留著也沒關係 */ }
  const got = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dst]).stdout);
  if (!(Math.abs(got - expect) < 0.2)) throw new Error(`新的初剪長度 ${got}s，預期 ${expect}s → 沒有換掉原本的 rough.mp4`);
  return { duration: r3(got), expect };
}

// 快的做法（只重編換掉的那幾秒）：聲音照樣在 PCM 上接好、編一次 AAC；畫面沒變的地方 stream copy（逐位元搬過去），
// 只有新錄音長度和原本不同的那幾處，從前一個關鍵影格到後一個關鍵影格（rough.mp4 每秒一個）重新編碼、照比例拉長或縮短。
// 長度一樣的（塞進原本長度）畫面完全不動。接好後驗總格數、時間戳連續、SPS/PPS 相同（incremental.mjs spliceFinal），
// 不對就丟例外：呼叫的人改用 rebuildRough 整支重做。
const runAsync = (cmd, args) => new Promise((ok) => {
  const p = spawn(cmd, args, { windowsHide: true });
  const out = [], err = [];
  p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
  p.on('close', (code) => ok({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
  p.on('error', (e) => ok({ code: -1, stdout: '', stderr: String(e.message) }));
});
export async function rebuildRoughFast(src, dst, list, { work, fps = 30, onProgress = () => {} } = {}) {
  fs.mkdirSync(work, { recursive: true });
  onProgress(2);
  const newRaw = spliceAudioRaw(src, list, work);
  const audio = path.join(work, 'audio-new.m4a');
  // 整條聲音編 AAC（51 分鐘約 1 分鐘，最久的一步）和下面重編畫面同時跑；aac_coder fast 比預設快約四成，講話聽不出差別
  const audioJob = runAsync('ffmpeg', ['-y', '-v', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', newRaw, '-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '192k', audio]);
  let r;
  onProgress(10);
  const base = await probeVideo(src);
  const old = base.packets.length, keys = base.packets.filter((x) => x.key).map((x) => Math.round(x.pts * base.tb * fps)).sort((a, b) => a - b);
  const fr = (t) => Math.round(t * fps);
  // 要動畫面的：長度不同的那幾處，擴到前後的關鍵影格；重疊或相接的併成一個窗
  const wins = [];
  for (const x of list) {
    const dF = Math.round(x.d * fps);
    if (!dF) continue;
    const A = Math.max(0, ...keys.filter((k) => k <= fr(x.a))), Bk = keys.find((k) => k >= fr(x.b));
    const B = Bk ?? old;
    const w = wins[wins.length - 1];
    if (w && A <= w.B) { w.B = Math.max(w.B, B); w.items.push(x); } else wins.push({ A, B, items: [x] });
  }
  const parts = [], runs = [];
  let cur = 0, acc = 0;   // cur：舊片排到第幾格；acc：之前的窗累積多出來的格數
  for (const [i, w] of wins.entries()) {
    if (w.A > cur) runs.push({ from: cur, to: w.A, n: acc });
    const dF = w.items.reduce((sum, x) => sum + Math.round(x.d * fps), 0);
    const n = w.B - w.A + dF, lo = w.A / fps;
    const local = w.items.map((x) => ({ ...x, a: r3(x.a - lo), b: r3(x.b - lo) }));
    const out = path.join(work, `win-${i}.mp4`);
    r = await runAsync('ffmpeg', ['-y', '-v', 'error', '-ss', lo.toFixed(6), '-t', ((w.B - w.A) / fps).toFixed(6), '-i', src, '-an',
      '-vf', `setpts='${setptsExpr(local)}',fps=${fps},tpad=stop_mode=clone:stop_duration=1`, '-frames:v', String(n),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps), out]);
    if (r.code !== 0) throw new Error(`重編第 ${i + 1} 段畫面失敗：${r.stderr.slice(-300)}`);
    parts.push({ file: out, start: (w.A + acc) / fps, end: (w.A + acc + n) / fps });
    acc += dF; cur = w.B;
    onProgress(10 + Math.round(20 * (i + 1) / wins.length));
  }
  r = await audioJob;
  try { fs.rmSync(newRaw, { force: true }); } catch { /* 留著也沒關係 */ }
  if (r.code !== 0) throw new Error(`編聲音失敗：${r.stderr.slice(-300)}`);
  onProgress(85);
  if (cur < old) runs.push({ from: cur, to: old, n: acc });
  const frames = old + acc;
  await spliceRough({ src, base, dst, parts, runs, audio, frames, fps, work });
  try { fs.rmSync(audio, { force: true }); for (const p of parts) fs.rmSync(p.file, { force: true }); } catch { /* 留著也沒關係 */ }
  onProgress(95);
  const got = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dst]).stdout);
  const expect = r3(frames / fps);
  if (!(Math.abs(got - expect) < 0.2)) throw new Error(`新的初剪長度 ${got}s，預期 ${expect}s`);
  return { duration: r3(got), expect, fast: true, windows: wins.length };
}

// rough.mp4 有 B 影格（has_b_frames 2）：concat 的 outpoint 看的是解碼時間，關鍵影格會比它的顯示時間早 2 格解出來，
// 照顯示時間切會多帶 2 格 → outpoint 用「下一段第一個關鍵影格的解碼時間」。（incremental.mjs 的 spliceFinal 接的是沒有 B 影格的完成影片，不共用）
async function probeVideo(file) {
  const r = await runAsync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=time_base,extradata_hash:packet=pts,dts,flags', '-show_data_hash', 'md5', '-of', 'json', file]);
  if (r.code !== 0) throw new Error(`ffprobe 失敗：${r.stderr.slice(-200)}`);
  const j = JSON.parse(r.stdout), st = j.streams?.[0];
  if (!st) throw new Error(`${path.basename(file)} 沒有影像`);
  const [n, d] = String(st.time_base).split('/').map(Number);
  return { tb: n / d, den: d, extra: st.extradata_hash ?? null, packets: (j.packets || []).map((x) => ({ pts: Number(x.pts), dts: Number(x.dts), key: String(x.flags || '').includes('K') })) };
}
async function spliceRough({ src, base, dst, parts, runs, audio, frames, fps, work }) {
  const esc = (f) => path.resolve(f).split(path.sep).join('/').replace(/'/g, "'\\''");
  const byFrame = new Map(base.packets.map((x) => [Math.round(x.pts * base.tb * fps), x]));
  const tUs = (sec) => sec.toFixed(6);
  const segs = [...runs.map((r) => ({ at: r.from + r.n, r })), ...parts.map((x) => ({ at: Math.round(x.start * fps), p: x }))].sort((a, b) => a.at - b.at);
  const lines = [];
  for (const sg of segs) {
    if (sg.p) {
      const pi = await probeVideo(sg.p.file);
      if (pi.extra !== base.extra) throw new Error(`重編的片段 SPS/PPS 和 rough.mp4 不同（${pi.extra} vs ${base.extra}）`);
      if (pi.den !== base.den) throw new Error(`重編的片段 time base 不同（1/${pi.den} vs 1/${base.den}）`);
      lines.push(`file '${esc(sg.p.file)}'`);
      continue;
    }
    lines.push(`file '${esc(src)}'`, `inpoint ${tUs(sg.r.from / fps)}`);
    if (sg.r.to < base.packets.length) {
      const k = byFrame.get(sg.r.to);
      if (!k?.key) throw new Error(`第 ${sg.r.to} 格不是關鍵影格`);
      // outpoint 照解碼時間切；下一段接在哪照 duration（顯示的長度＝格數／fps），不然下一段會提早 2 格、時間戳重疊
      lines.push(`outpoint ${tUs(k.dts * base.tb)}`, `duration ${tUs((sg.r.to - sg.r.from) / fps)}`);
    }
  }
  const list = path.join(work, 'concat.txt');
  fs.writeFileSync(list, `${lines.join('\n')}\n`);
  const r = await runAsync('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-f', 'concat', '-safe', '0', '-auto_convert', '0', '-i', list, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-video_track_timescale', String(base.den), '-movflags', '+faststart', dst]);
  if (r.code !== 0) throw new Error(`接回去失敗：${r.stderr.slice(-300)}`);
  const after = await probeVideo(dst);
  if (after.packets.length !== frames) throw new Error(`接好的總格數不對（${after.packets.length}，應該 ${frames}）`);
  const pts = after.packets.map((x) => x.pts).sort((a, b) => a - b), step = 1 / fps / after.tb;
  for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i] - pts[i - 1] - step) > 1.5) throw new Error(`接好的時間戳在第 ${i} 格跳動`);
}
