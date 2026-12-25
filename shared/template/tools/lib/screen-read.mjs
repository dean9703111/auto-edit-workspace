// 121 錄影露出檢查：把打好碼的錄影逐格做文字辨識，找出還讀得到的 Email、用量通知、自己列的字（qc.mjs screen、deliver.mjs 用）。
//   打碼的時間晚 1–4 格、或漏掉一頁，用眼睛看抽樣圖看不出來（ppa-02-1～02-4、03-3 都發生過），只能每一格都讀。
//
//   ocrTool()                         → { bin } 或 { why }：macOS 內建的 Vision（第一次用 clang 編譯，存在使用者的快取）；別的系統回 why（檢查改成提醒）
//   readScreen(file, { from, len })   → Promise<[{ a, b, s, box }]>：字 s 在檔案第 a–b 秒看得到，box＝[x, y, w, h]（0–1）。畫面沒變的格子只讀一次
//   privacyOf(sharedDir, project)     → { words, ok }：shared/setting.json 與這支影片 setting.json 的 "privacy" 合起來
//   leaksOf(rows, privacy)            → [{ a, b, s, why, box }]：露出的字，相鄰的併成一筆
//   adviceOf(leak, …)                 → 要加哪一塊 redact、或哪一塊的時間要補
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSettings, writeSetting } from './settings.mjs';
import { writeAtomic } from './atomic.mjs';
import { r3 } from './time.mjs';

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const SCREEN = { v: 1, per: 9, procs: 4, near: 0.5, iou: 0.3, lead: 0.2, tail: 0.1, pad: 14 };
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ocr.m');

export function ocrTool() {
  if (process.env.AUTO_EDIT_OCR) return process.env.AUTO_EDIT_OCR === 'off' ? { why: '關掉了（AUTO_EDIT_OCR=off）' } : { bin: process.env.AUTO_EDIT_OCR };
  if (process.platform !== 'darwin') return { why: '文字辨識用的是 macOS 內建的功能，這台電腦沒有' };
  const bin = path.join(os.homedir(), 'Library', 'Caches', 'auto-edit', `ocr-${createHash('sha1').update(fs.readFileSync(SRC)).digest('hex').slice(0, 8)}`);
  if (fs.existsSync(bin)) return { bin };
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  const r = spawnSync('clang', ['-O2', '-fobjc-arc', '-framework', 'Foundation', '-framework', 'Vision', SRC, '-o', `${bin}.${process.pid}`], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return { why: '編譯不了文字辨識（少了 Xcode Command Line Tools）' };
  fs.renameSync(`${bin}.${process.pid}`, bin);
  return { bin };
}

const go = (cmd, args) => new Promise((ok, no) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }), o = [], e = [];
  p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d));
  p.on('error', no); p.on('close', (status) => ok({ status, out: Buffer.concat(o).toString('utf8'), err: Buffer.concat(e).toString('utf8') }));
});

export async function readScreen(file, { from = 0, len = null, bin, image = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-read-'));
  try {
    let times = [0], files = [file];
    if (!image) {
      const r = await go('ffmpeg', ['-nostdin', '-hide_banner', '-y', ...(from > 0 ? ['-ss', String(from)] : []), ...(len ? ['-t', String(len)] : []), '-i', file, '-an', '-vf', 'mpdecimate,showinfo', '-fps_mode', 'passthrough', '-q:v', '3', path.join(dir, '%06d.jpg')]);
      if (r.status !== 0) throw new Error(`${path.basename(file)} 抽不到畫面：${r.err.trim().slice(-200)}`);
      times = [...r.err.matchAll(/pts_time:\s*([\d.]+)/g)].map((x) => Number(x[1]));
      files = fs.readdirSync(dir).sort().map((f) => path.join(dir, f));
    }
    const n = files.length, end = len ?? (times[n - 1] ?? 0) + 1 / 30, seen = Array.from({ length: n }, () => []);
    const groups = Array.from({ length: Math.ceil(n / SCREEN.per) }, (_, i) => files.slice(i * SCREEN.per, (i + 1) * SCREEN.per));
    const at = new Map(files.map((f, i) => [path.basename(f), i]));
    await Promise.all(Array.from({ length: SCREEN.procs }, async () => {
      for (let g = groups.shift(); g; g = groups.shift()) {
        const r = await go(bin, g);
        if (r.status !== 0) throw new Error(`文字辨識失敗：${r.err.trim().slice(-200)}`);
        for (const l of r.out.split('\n')) { const [f, s, b] = l.split('\t'); if (b && s !== '!') seen[at.get(f)]?.push({ s, box: b.split(',').map(Number) }); }
      }
    }));
    // 同一個字連著好幾格都在：併成一筆
    const rows = [], open = new Map();
    seen.forEach((list, i) => {
      const a = r3(from + (times[i] ?? 0)), b = r3(from + (times[i + 1] ?? end)), now = new Map();
      for (const x of list) {
        const k = `${x.s}|${x.box.map((v) => Math.round(v * 100)).join()}`, old = open.get(k);
        if (old) old.b = b; else rows.push({ a, b, s: x.s, box: x.box });
        now.set(k, old || rows[rows.length - 1]);
      }
      open.clear(); for (const [k, v] of now) open.set(k, v);
    });
    return rows;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const isObj = (j) => j && typeof j === 'object' && !Array.isArray(j);
const list = (v, where) => { if (v == null) return []; if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw new Error(`${where} 要寫成字的清單，例：["王小明"]`); return v; };
const projectFile = (project) => path.join(project, 'setting.json');
export function privacyOf(sharedDir, project) {
  const own = fs.existsSync(projectFile(project)) ? readJson(projectFile(project))?.privacy : null, all = readSettings(sharedDir).data.privacy;
  for (const [v, w] of [[own, `${path.basename(project)}/setting.json`], [all, 'shared/setting.json']]) if (v != null && !isObj(v)) throw new Error(`${w} 的 privacy 看不懂 → 只能寫 { "words": ["一定要遮的字"], "ok": ["可以露出的字"] }`);
  return { words: [...list(all?.words, 'shared/setting.json 的 privacy.words'), ...list(own?.words, 'setting.json 的 privacy.words')], ok: [...list(all?.ok, 'shared/setting.json 的 privacy.ok'), ...list(own?.ok, 'setting.json 的 privacy.ok')] };
}
// qc.mjs screen --hide（每支影片都要遮）、--allow（這支影片可以露出）
export function addPrivacy({ sharedDir, project, hide = null, allow = null }) {
  if (hide) { const p = readSettings(sharedDir).data.privacy || {}; writeSetting(sharedDir, 'privacy', { ...p, words: [...new Set([...(p.words || []), hide])] }); }
  if (allow) {
    const f = projectFile(project), j = fs.existsSync(f) ? readJson(f) : {}, p = j.privacy || {};
    writeAtomic(f, `${JSON.stringify({ ...j, privacy: { ...p, ok: [...new Set([...(p.ok || []), allow])] } }, null, 2)}\n`);
  }
}

// 辨識會把點看成空格、多一個逗號：比對前先拿掉空白，英文不分大小寫
const flat = (s) => String(s).replace(/\s+/g, '').replace(/＠/g, '@').toLowerCase();
const MAIL = /[a-z0-9._%+,，-]{2,}@([a-z0-9.-]*[a-z]{2,})/g, DOMAIN = /\.|com|org|net|edu|gov|tw|mail/;   // @ 後面不像網域的是認錯的網址
// 不是個資：練習資料（example 網域）、輸入框的提示字（name@company.com、you@yourcompany.com）、系統寄件（no-reply@…）
const PUBLIC = /@.*([ec]xam|[.@]exa[mnr]|a[mn]ple\.(org|com))|(^|[^a-z0-9])(no-?reply|name|you)@|@(your)?company\.com|@accounts\.google\.com/;
// 用量通知要有「用掉多少、到上限了、什麼時候重置」；只寫 usage limits apply、every week 的是官網價目表，放行
const USAGE = /limitreached|(reached|hit)your.{0,14}limit|(usage|weekly)limits?.{0,10}(\d+%|resets)|每週限制.{0,6}\d|已使用.{0,4}每週限制|達到.{0,6}上限|(用量|額度).{0,12}(\d[%％]|重[置設])|\d[%％].{0,6}(已使用|用量)|used\d+%|\d+%(used|ofyour)/;
export function whyLeak(s, { words = [], ok = [] } = {}) {
  let t = flat(s);
  for (const w of ok) t = t.split(flat(w)).join('');
  const word = words.find((w) => t.includes(flat(w)));
  if (word) return `「${word}」`;
  // 連後面 24 個字一起看（到下一個 @ 為止）：捲動時 example.org 會認成 exar/me.org、e）anple.org
  if ([...t.matchAll(MAIL)].some((m) => DOMAIN.test(m[1]) && !PUBLIC.test(m[0] + t.slice(m.index + m[0].length).split('@')[0].slice(0, 24)))) return 'Email';
  return USAGE.test(t) ? '用量通知' : null;
}

const iou = (a, b) => { const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]), h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]); return w > 0 && h > 0 ? (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h) : 0; };
const join = (a, b) => { const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]); return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y]; };
export function leaksOf(rows, privacy) {
  const out = [];
  for (const r of [...rows].sort((a, b) => a.a - b.a)) {
    const why = whyLeak(r.s, privacy);
    if (!why) continue;
    const old = out.find((x) => x.why === why && r.a - x.b <= SCREEN.near && iou(x.box, r.box) >= SCREEN.iou);
    if (old) { old.b = Math.max(old.b, r.b); old.box = join(old.box, r.box); } else out.push({ ...r, why });
  }
  return out;
}

// leak 的時間已經換成段內秒。redact＝這段已經有的打碼（段內秒、素材像素）。回傳一句「怎麼改」
export function adviceOf({ a, b, box }, { redact = [], W, H }) {
  const px = [box[0] * W - SCREEN.pad, box[1] * H - SCREEN.pad, box[2] * W + 2 * SCREEN.pad, box[3] * H + 2 * SCREEN.pad].map(Math.round);
  const [x, y] = [Math.max(0, px[0]), Math.max(0, px[1])], put = [x, y, Math.min(W, px[0] + px[2]) - x, Math.min(H, px[1] + px[3]) - y];
  const inside = (r) => { const w = Math.min(r[0] + r[2], put[0] + put[2]) - Math.max(r[0], put[0]), h = Math.min(r[1] + r[3], put[1] + put[3]) - Math.max(r[1], put[1]); return w > 0 && h > 0 && (w * h) / (put[2] * put[3]) >= 0.7; };
  const late = redact.find((r) => inside(r.box) && r.at >= a - 0.05 && r.at - b <= SCREEN.near), early = redact.find((r) => inside(r.box) && r.until <= b + 0.05 && a - r.until <= SCREEN.near);
  if (late) return `redact[${late.i}] 太晚開始 → "at" 改成 "+${r3(Math.max(0, a - SCREEN.lead))}"`;
  if (early) return `redact[${early.i}] 太早結束 → "until" 改成 "+${r3(b + SCREEN.tail)}"`;
  return `redact 加一塊 { "at": "+${r3(Math.max(0, a - SCREEN.lead))}", "until": "+${r3(b + SCREEN.tail)}", "box": [${put.join(', ')}] }`;
}

// items＝build --check 的段（resolvePlan 的 items）；out＝work/hyperframes。讀過的檔記在 work/.jobs/screen.json（檔名帶內容雜湊，沒重轉就不重讀）
export async function screenRun({ project, out, items, only = null, sharedDir, bin, onSeg = () => {} }) {
  const { mediaJobs } = await import('./media.mjs');
  const idx = readJson(path.join(out, 'assets', 'media', 'index.json')) || {}, cacheFile = path.join(project, 'work', '.jobs', 'screen.json');
  const old = readJson(cacheFile), cache = old?.v === SCREEN.v ? old.files : {}, next = only ? { ...cache } : {}, privacy = privacyOf(sharedDir, project);
  const have = (x) => idx[path.basename(x.rel)]?.key === JSON.stringify(x.key) && fs.existsSync(path.join(out, x.rel));
  const segs = items.filter((it) => it.type === 'media' && it.media?.abs && (!only || only.has(it.id))), leaks = [], missing = [];
  let read = 0;
  for (const it of segs) {
    const m = it.media, main = mediaJobs(it, { have }).main, file = path.join(out, main.rel), image = main.type !== 'video';
    if (!have(main)) { missing.push(it.id); continue; }
    const parts = image ? [{ s: it.start, from: 0, len: null }] : (m.pieces || []).map((p, i, L) => ({ s: p.s, from: p.fms, len: r3(p.e - p.s + (i === L.length - 1 ? 0.5 : 0)) }));   // 0.5：疊化多播的那一小段也看
    const rows = [];
    for (const p of parts) {
      const k = `${path.basename(main.rel)}@${p.from}+${p.len ?? 'img'}`;
      if (!cache[k]) { onSeg(it.id, segs.length); cache[k] = await readScreen(file, { from: p.from, len: p.len, bin, image }); read++; }
      next[k] = cache[k];
      for (const r of cache[k]) rows.push(image ? { ...r, a: 0, b: r3(it.end - it.start) } : { ...r, a: r3(p.s - it.start + r.a - p.from), b: r3(p.s - it.start + r.b - p.from) });
    }
    const W = m.info.width, H = m.info.height, c = m.info.content;
    const redact = (m.redact || []).map((rd) => ({ i: rd.i, at: rd.at, until: rd.until, box: rd.box }));
    for (const l of leaksOf(rows, privacy)) {
      const x = (l.box[0] + l.box[2] / 2) * W, y = (l.box[1] + l.box[3] / 2) * H;
      if (c && (x < c[0] || x > c[2] || y < c[1] || y > c[3])) continue;   // 裁掉的地方看不到
      leaks.push({ id: it.id, at: r3(it.start + l.a), until: r3(it.start + l.b), why: l.why, frames: Math.max(1, Math.round((l.b - l.a) * 30)), fix: adviceOf(l, { redact, W, H }) });
    }
  }
  if (read || !only) { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); writeAtomic(cacheFile, JSON.stringify({ v: SCREEN.v, files: next })); }
  return { segs: segs.length, read, leaks, missing };
}
