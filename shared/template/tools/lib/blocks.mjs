// 區塊輸出（095）：完成影片以「段落的起點」切成區塊，每個區塊各自 render、各自存檔（work/render-cache/blocks/）。
// 存檔的名字是內容算出來的（這段時間內看得到的一切，時間一律換成「離區塊起點幾秒」）：
//   改了哪一段，只有那一段所在的區塊算出來的名字會變 → 只重畫那個區塊；
//   前面剪掉或加長幾秒，後面的區塊只是整塊往前往後搬，名字不變 → 直接沿用；
//   輸出到一半失敗、被取消、電腦重開：做好的區塊都還在，再跑一次接著做。
// 聲音照現在的內容整條重混（lib/audiomix.mjs；EP2 51 分鐘 93 秒），混好的也照內容存著：聲音沒變（只改畫面）就沿用。最後視訊 stream copy 接起來。零依賴。
//
//   planBlocks(indexHtml, o)                 → { film, blocks: [{ t0, t1, ids }] }：區塊的起迄（秒；落在段落起點上）
//   blockKeys(state, blocks, o)              → [key…]：每個區塊的內容鍵（state＝incremental.mjs 的 captureState()）
//   layoutBlocks(blocks, entries, o)         → [{ t0, t1, key, S, E, use, phi }]：每個區塊佔第幾格到第幾格、沿用哪一個存檔（use＝null 要重畫）
//   slimWindow(html, a, b)／captionsWindow(text, a, b)   時間窗專案再瘦身：窗外的錄影段、字幕整個拿掉（compile 從 26 秒降下來）
//   nativeBrowser()                          Windows ARM64：用系統裝的原生 Chrome／Edge 截圖（HyperFrames 自帶的是 x64，靠模擬跑，慢約兩成）
//   renderBlocks(o)                          → { ok, seconds, blocks, reused, renderedSec, audioReused }｜{ failed, done, total }｜{ full: 原因 }
//   audioKey(audioPlan, sigs)                → 整條聲音的內容鍵（聲音沒變就沿用上次混好的；null＝不存）
//   planOnly(o)                              → 不 render，只回報這次要重畫幾個區塊、幾秒（deliver 用它決定走哪條路）
//   blockExtra(browser, resolution)          → 算進區塊鍵的其他設定（用哪一種瀏覽器截圖、4K）：4K 和 1080p 的區塊各存各的，聲音共用
//
// 半格的問題：段落的起點不一定落在整格上，而畫面只能一格一格接。重畫的區塊照整支片子的格線畫（和整支 render 逐格相同）；
// 沿用的區塊放的位置和它當初畫的位置最多差 PHASE_TOL 格（預設 1 格＝33 毫秒；聲音照新內容重混，所以這是影音同步上的誤差，
// 人對嘴形的容忍度約 45 毫秒）。超過就重畫那一塊，誤差不會累積。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { r3 } from './time.mjs';
import { tweenTime } from './timemap.mjs';
import {
  parseIndex, pruneIndex, roughSpan, excerptRough, materializeWindow, audioOnlyHtml, makeAudio, concatParts, renderParallelPlan,
  timeOf, normTag, idsIn, BAND, parseCaptions, footOnly, footIntervals, packetsOf, SIDE_BY_SIDE, screenshotHint, MIN_SPLIT_SEC, rmQuiet,
} from './incremental.mjs';

export const BLOCK_TARGET = 90;    // 區塊大概這麼長（秒）：短一點改一段要重畫的少，但每個區塊開 Chrome、compile 要多花半分鐘到一分鐘
export const BLOCK_MAX = 120;      // 上限（HyperFrames 時間窗的暫存有 2 GB 上限）
export const BLOCK_MIN = 20;       // 不到這麼長不單獨成一塊
export const PHASE_TOL = 1;        // 沿用的區塊最多可以差幾格
export const CACHE_MAX_BYTES = 8 * 1024 ** 3;   // 存檔總量上限：超過就從最久沒用到的刪
export const CACHE_KEEP_DAYS = 14;              // 這次沒用到、又超過這麼多天沒用的存檔刪掉
const VERSION = 'blk1';
const AUDIO_VERSION = 'aud1';       // 混音、限幅的做法改了就換（lib/audiomix.mjs、lib/audiolimit.mjs）
export const AUDIO_KEEP = 4;        // 混好的整條聲音留幾份
const EPS = 1e-6;
const ROUGH = 'assets/rough.mp4';
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 20);
const statOf = (f) => { try { return fs.statSync(f); } catch { return null; } };
const isTween = (l) => /^(?:tl|P|M)\.\w+\(|^MediaKit\.\w+\(/.test(l);
const M_OPEN = /^\{ const M = SceneMotion\(tl, document\.getElementById\('([^']+)'\)\)/;
const idsOf = (l) => [...l.matchAll(/(?:#|getElementById\(')([\w-]+)/g)].map((m) => m[1]).filter((id) => !BAND.test(id) && !/^tx[ab]$/.test(id));
const num = (tag, k) => { const m = new RegExp(`\\sdata-${k}="(-?[\\d.]+)"`).exec(tag); return m ? Number(m[1]) : null; };

// ---------- 區塊怎麼切 ----------

// 段落（el-<段>，字幕的殼不算）的起迄；group＝同一章（段落編號前兩碼）：每一章從頭算，前面的章加長、變短不會動到後面章節的切法
export function segmentsOf(p) {
  const out = [];
  for (const n of p.nodes) {
    if (!n.id || !/^el-/.test(n.id) || n.id === 'el-captions') continue;
    const t = timeOf(p.html.slice(n.start, n.end));
    if (!t) continue;
    out.push({ id: n.id, start: t[0], end: t[1], group: /^el-[a-z]+(\d{2})\d{2}/.exec(n.id)?.[1] ?? n.id });
  }
  return out.sort((x, y) => x.start - y.start);
}

// AUTO_EDIT_BLOCK_SEC：一塊大約幾秒（預設 90；上限＝4/3 倍、下限＝2/9 倍）。測試和試不同大小用
export function envBlockOpts(env = process.env) {
  const n = Number(env.AUTO_EDIT_BLOCK_SEC);
  return Number.isFinite(n) && n >= 2 ? { target: n, max: Math.round(n * 4 / 3), min: Math.max(1, Math.round(n * 2 / 9)) } : {};
}

export function planBlocks(html, { target = BLOCK_TARGET, max = BLOCK_MAX, min = BLOCK_MIN } = {}) {
  const p = typeof html === 'string' ? parseIndex(html) : html;
  const film = p.rootDur, segs = segmentsOf(p);
  const cuts = [0];
  let prev = null;
  for (const s of segs) {
    const last = cuts[cuts.length - 1];
    if (s.start > last + EPS && s.start < film - EPS) {
      const newGroup = prev && s.group !== prev.group;
      if ((newGroup && s.start - last >= min - EPS) || s.start - last >= target - EPS) cuts.push(r3(s.start));
    }
    prev = s;
  }
  if (cuts.length > 1 && film - cuts[cuts.length - 1] < min && film - cuts[cuts.length - 2] <= max) cuts.pop();   // 尾巴太短：併進前一塊
  cuts.push(film);
  // 太長的（一段就超過上限、或片頭片尾沒有段落）：從那一塊的起點每 max−20 秒切一刀（跟著那一塊走）
  const all = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    let a = cuts[i];
    const b = cuts[i + 1], step = Math.max(min, max - 20, max / 2);
    while (b - a > max + EPS) { all.push(a); a = r3(a + step); }
    all.push(a);
  }
  all.push(film);
  const blocks = [];
  for (let i = 0; i + 1 < all.length; i++) blocks.push({ t0: all[i], t1: all[i + 1], ids: segs.filter((s) => s.start >= all[i] - EPS && s.start < all[i + 1] - EPS).map((s) => s.id.replace(/^el-/, '')) });
  return { film, blocks };
}

// ---------- 內容鍵 ----------

const PATHS = /(?:assets|illus-local|compositions)\/[^"'\s)<>]+/g;
const depsIn = (text) => new Set([...String(text || '').matchAll(PATHS)].map((m) => m[0].replace(/[?#].*$/, '')));
// 畫面不看聲音：出不出聲、音量、淡入淡出不算（時間窗 render 時本來就全部靜音）
const mute = (s) => s.replace(/\s+data-has-audio="true"/g, '').replace(/\smuted(?=[\s>])/g, '').replace(/\s+data-(?:volume|fade-in|fade-out)="[^"]*"/g, '');
const relStarts = (s, t0) => s.replace(/(\sdata-start=")(-?[\d.]+)"/g, (all, a, x) => `${a}${r3(Number(x) - t0)}"`);
const relLine = (l, tw, t0) => (tw ? `${l.slice(0, tw.at)}${r3(tw.t - t0)}${l.slice(tw.at + tw.len)}` : l);
const blankLine = (l, tw) => (tw ? `${l.slice(0, tw.at)}@${l.slice(tw.at + tw.len)}` : l);
const LOOSE = Symbol('loose');
const BADGE = /(\sdata-chapter-badge=")([\d.]+)–([\d.]+)"/g;

// state：captureState() 的結果（index、captions、sigs、norm、hf、quality、fps）；readFile(相對路徑) → 文字或 null（合成檔、kit 裡引用的素材）
// extra：其他會影響畫面的設定（用哪一種瀏覽器截圖）。回傳每個區塊一個鍵；看不懂 index.html 丟例外
export function blockKeys(state, blocks, { readFile = () => null, extra = null, debug = false } = {}) {
  const p = parseIndex(state.index);
  const sigs = { ...(state.sigs || {}), ...(state.norm || {}) };   // 合成檔用拿掉「在第幾秒」註解的雜湊
  const cache = new Map();
  const text = (f) => { if (!cache.has(f)) cache.set(f, readFile(f)); return cache.get(f); };
  // 查不到簽名的路徑：動畫裡用字串接出來的檔名（'assets/gen/s0105-f' + kind + '.png'）只抓得到前半 → 以它開頭的檔都算進來
  // （EP2 s0105：三張圖這樣接，原本算成 none，換圖也不會重畫）。沒有任何檔以它開頭的（畫面上的字「影片放 assets/camera」）照舊記 none
  const sigNames = Object.keys(sigs).sort(), fams = new Map();
  const sigOf = (f) => {
    if (sigs[f] != null) return `${f}=${sigs[f]}`;
    if (!fams.has(f)) {
      const fam = sigNames.filter((k) => k.startsWith(f) && sigs[k] != null);
      fams.set(f, fam.length ? `${f}*=${sha(fam.map((k) => `${k}=${sigs[k]}`).join('|'))}` : `${f}=none`);
    }
    return fams.get(f);
  };
  // 一段文字用到的檔（合成檔再往裡面找一層層）
  const closure = (src) => {
    const seen = new Set(), todo = [...depsIn(src)];
    while (todo.length) {
      const f = todo.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      if (/^compositions\/[^/]+\.html$/.test(f)) for (const g of depsIn(text(f))) if (!seen.has(g)) todo.push(g);
    }
    return [...seen].sort().map(sigOf);
  };
  // 1. 頂層節點
  const timed = [], owner = new Map(), rest = [];
  let footOuter = '', capHost = '', chb = '';
  for (const n of p.nodes) {
    const outer = p.html.slice(n.start, n.end);
    if (n.id && BAND.test(n.id)) continue;      // 轉場色帶：看動畫
    if (n.tag === 'audio') continue;            // 聲音另外做
    if (n.id === 'footage') { footOuter = outer; continue; }
    if (n.id === 'el-captions') { capHost = normTag(n.open).replace(/\sdata-duration="[\d.]+"/, ''); continue; }
    if (n.id === 'chb') { chb = normTag(outer); continue; }
    const t = timeOf(outer);
    if (!t) { rest.push(normTag(outer)); continue; }
    const key = n.id ?? `@${sha(normTag(outer))}`;
    timed.push({ key, start: t[0], end: t[1], outer: mute(normTag(outer)), deps: closure(outer) });
    for (const id of idsIn(outer)) owner.set(id, key);
  }
  // 2. 主時間軸：每一行歸給它動到的段落；動到常駐元素（底片、角標…）的另外排
  const lines = p.script.split('\n').map((l) => l.trim()).filter(Boolean);
  const owned = new Map(), bands = [], persistent = [], footLines = [], shell = [];
  const give = (k, item) => { if (!owned.has(k)) owned.set(k, []); owned.get(k).push(item); };
  let mOwner = null;
  for (const raw of lines) {
    const mb = M_OPEN.exec(raw);
    if (mb) { mOwner = owner.get(mb[1]) ?? LOOSE; if (mOwner === LOOSE) persistent.push({ l: raw, tw: null }); else give(mOwner, { l: raw, tw: null }); continue; }
    if (raw === '}') { mOwner = null; continue; }
    if (!isTween(raw)) { shell.push(raw); continue; }
    const l = raw.replace(/#tx\d+([ab])/g, '#tx$1');
    const tw = tweenTime(l);
    if (mOwner === LOOSE) { persistent.push({ l, tw }); continue; }   // 掛在常駐元素上的動畫區塊：每一塊都算
    if (mOwner) { give(mOwner, { l, tw }); continue; }
    if (footOnly(l)) { footLines.push(l); continue; }
    const ids = idsOf(l);
    if (!ids.length && /#tx[ab]/.test(l)) { bands.push({ l, tw }); continue; }
    const owners = new Set(ids.map((id) => owner.get(id)));
    if (!ids.length || owners.has(undefined)) { persistent.push({ l, tw }); continue; }
    for (const k of owners) give(k, { l, tw });
  }
  const foot = footIntervals(footLines);
  if (!foot) for (const l of footLines) persistent.push({ l, tw: tweenTime(l) });   // 不認得的寫法：照常駐動畫處理
  // 3. 底片：每支在片子第幾秒、從底片第幾秒開始（接得起來的併成一支：補錄、分段音量只是切法不同，畫面一樣）
  const pieces = [];
  const footTags = new Set();
  for (const m of footOuter.matchAll(/<video\s[^>]*>/g)) {
    const tag = m[0], s = num(tag, 'start'), d = num(tag, 'duration'), ms = num(tag, 'media-start') ?? 0, rate = num(tag, 'playback-rate') ?? 1;
    if (s == null || !(d > 0)) throw new Error('讀不懂底片的時間');
    footTags.add(mute(normTag(tag)).replace(/\s(?:id|data-start|data-duration|data-media-start|data-playback-rate)="[^"]*"/g, ''));
    const last = pieces[pieces.length - 1];
    if (last && last.rate === rate && Math.abs(last.s + last.d - s) < 1.5e-3 && Math.abs(last.ms + last.d * rate - ms) < 1.5e-3) last.d = r3(s + d - last.s);
    else pieces.push({ s, d, ms, rate });
  }
  pieces.sort((x, y) => x.s - y.s);
  // 4. 字幕、綁句表
  const cap = parseCaptions(state.captions);
  const capShell = cap ? cap.shell.replace(/(\sdata-duration=")[\d.]+"/g, '$1"').replace(/tl\.set\(\{\}, \{\}, [\d.]+\)/g, 'tl.set({}, {}, @)') : null;
  const cues = p.cues || {};
  const { cues: cueTimes = {}, segs = {}, ...cuesRest } = cues;
  const segOf = new Map(Object.keys(segs).map((id) => [`el-${id}`, id]));
  const looseSegs = Object.keys(segs).filter((id) => !timed.some((t) => t.key === `el-${id}`)).sort().map((id) => [id, segs[id]]);
  // 5. 整支共用的：kit、<head>、畫布、常駐元素、字幕的殼…（這些變了全部重畫）
  const kitFiles = Object.keys(sigs).filter((f) => f.startsWith('kit/') || !f.includes('/')).sort();
  const kitDeps = new Set();
  for (const f of kitFiles) if (/\.(?:css|js|mjs|json|html)$/i.test(f)) for (const g of depsIn(text(f))) if (!g.startsWith('compositions/')) kitDeps.add(g);
  for (const g of depsIn(`${p.head}\n${rest.join('\n')}\n${chb}\n${shell.join('\n')}`)) kitDeps.add(g);
  const global = sha(JSON.stringify([
    VERSION, state.hf, state.quality, state.fps, extra, p.head, p.rootOpen.replace(/(\sdata-duration=")[\d.]+"/, '$1"'), shell, rest,
    chb.replace(BADGE, '$1"'), /<div id="footage"[^>]*>/.exec(footOuter)?.[0] ?? '', [...footTags].sort(), capHost, capShell, cuesRest, looseSegs,
    kitFiles.map((f) => `${f}=${sigs[f]}`), [...kitDeps].sort().map(sigOf),
  ]));
  const badgeRanges = [...chb.matchAll(BADGE)].map((m) => [Number(m[2]), Number(m[3])]);
  const capItems = cap ? [...cap.keys.values()].filter((x) => x.times.length).map((x) => ({ ...x, lo: Math.min(...x.times), hi: Math.max(...x.times) })).sort((x, y) => x.lo - y.lo) : [];
  const cueList = Object.entries(cueTimes).map(([n, c]) => [Number(n), c[0], c[1]]).sort((x, y) => x[0] - y[0]);

  return blocks.map(({ t0, t1 }) => {
    const hit = (s, e) => s < t1 - EPS && e > t0 + EPS;
    const rel = (x) => r3(x - t0);
    const side = (item) => { const { l, tw } = item; if (!tw) return l; return tw.t + Math.max(tw.dur, 0) <= t0 + EPS ? `<${blankLine(l, tw)}` : tw.t >= t1 - EPS ? `>${blankLine(l, tw)}` : relLine(l, tw, t0); };
    const here = timed.filter((n) => hit(n.start, n.end));
    const keys = new Set(here.map((n) => n.key));
    const parts = {
      len: rel(t1),
      rough: pieces.some((x) => hit(x.s, x.s + x.d)) ? sigs[ROUGH] ?? 'none' : null,
      foot: pieces.filter((x) => hit(x.s, x.s + x.d)).map((x) => { const s = Math.max(x.s, t0), e = Math.min(x.s + x.d, t1); return [rel(s), rel(e), r3(x.ms + (s - x.s) * x.rate), x.rate]; }),
      footTw: foot ? Object.fromEntries(Object.entries(foot).map(([k, iv]) => [k, iv.filter(([a, b]) => hit(a, b)).map(([a, b, v]) => [rel(Math.max(a, t0)), rel(Math.min(b, t1)), v.replace(/^~(-?[\d.]+)\//, (all, t) => `~${rel(Number(t))}/`)])])) : null,
      nodes: here.map((n) => [relStarts(n.outer, t0), n.deps]),
      tweens: here.map((n) => (owned.get(n.key) || []).map((x) => relLine(x.l, x.tw, t0))),
      bands: bands.filter((x) => !x.tw || hit(x.tw.t, x.tw.t + Math.max(x.tw.dur, 1e-3))).map((x) => relLine(x.l, x.tw, t0)),
      persistent: persistent.map(side),
      // 角標顯示的範圍只看落在這一塊裡的部分（章節從更早開始的話，起點離這一塊多遠不影響這一塊的畫面）
      badge: badgeRanges.map(([x, y]) => (y <= t0 ? '<' : x >= t1 ? '>' : `${rel(Math.max(x, t0))}–${rel(Math.min(y, t1))}`)),
      segs: here.filter((n) => segOf.has(n.key)).map((n) => {
        const sg = segs[segOf.get(n.key)] || {}, refs = {};
        for (const [k, v] of Object.entries(sg.refs || {})) refs[k] = typeof v === 'number' ? rel(v) : v;
        return { ...sg, ...(typeof sg.start === 'number' ? { start: rel(sg.start) } : {}), refs };
      }),
      cues: (() => { const hits = cueList.filter(([, s, e]) => hit(s, e)); return hits.map(([n, s, e]) => [n - hits[0][0], rel(s), rel(e)]); })(),
      caps: capItems.filter((x) => hit(x.lo, x.hi + 1e-3)).map((x) => [x.text, x.em, x.times.map(rel)]),
    };
    const key = sha(`${global}\n${JSON.stringify(parts)}`);
    return debug ? { key, global, parts } : key;   // debug：測試和查「為什麼這一塊要重畫」用
  });
}

// 整條聲音的內容鍵：聲音合成（每一軌的來源、起點、長度、音量、淡入淡出、片長）＋每個來源檔的簽名。
// 有來源檔查不到簽名就回 null（不存、不沿用：換了檔也看不出來的話寧可每次重混）。
// EP2：混一次 93 秒，其中 87 秒是「壓 AAC → 量峰值 → 限幅再壓」來回 4 次；只改畫面的時候這段可以整個省掉
export function audioKey(audioPlan, sigs = {}, env = process.env) {
  if (!audioPlan?.html) return null;
  const deps = [...depsIn(audioPlan.html)].sort();
  if (deps.some((f) => sigs?.[f] == null)) return null;
  return sha(JSON.stringify([AUDIO_VERSION, env.AUTO_EDIT_AUDIO_MIX === 'hf' ? 'hf' : 'mix', audioPlan.html, audioPlan.frames, audioPlan.fps, deps.map((f) => `${f}=${sigs[f]}`)]));
}

// ---------- 哪幾個區塊沿用、每個區塊佔第幾格 ----------

// entries：存檔的紀錄 [{ file, key, n（格數）, phi（畫的時候第一格比區塊起點晚幾格）, prev（第一格落在起點之前時，前一塊的鍵） }]
// 由前往後排：前一塊結束在第 S 格，這一塊有鍵相同、位置差不到 tol 格的存檔就沿用（佔它的格數）；沒有就重畫到下一塊起點的整格（最後一塊到片尾）
export function layoutBlocks(blocks, entries, { fps = 30, frames, tol = PHASE_TOL } = {}) {
  const byKey = new Map();
  for (const e of entries) { if (!byKey.has(e.key)) byKey.set(e.key, []); byKey.get(e.key).push(e); }
  const out = [];
  let S = 0;
  blocks.forEach((b, k) => {
    const last = k === blocks.length - 1, cur = S - b.t0 * fps;
    const prevKey = k ? blocks[k - 1].key : '';
    const canon = last ? frames : Math.ceil(b.t1 * fps - EPS);
    const ok = (byKey.get(b.key) || []).filter((e) => Math.abs(cur - e.phi) <= tol + EPS && (!e.prev || e.prev === prevKey) && e.n > 0
      && (last ? S + e.n === frames : Math.abs(S + e.n - b.t1 * fps) <= tol + 1 + EPS && S + e.n < frames));
    ok.sort((x, y) => Math.abs(cur - x.phi) - Math.abs(cur - y.phi) || (y.at || 0) - (x.at || 0));
    const use = ok[0] || null;
    const E = use ? S + use.n : Math.max(S + 1, canon);
    out.push({ ...b, S, E, use, phi: r3(cur) });
    S = E;
  });
  return out;
}

// ---------- 時間窗專案再瘦身 ----------

// pruneIndex 為了不讓時間軸出錯，把窗外的錄影段（mlayer）留著只拿掉影片；這裡連元素和它的動畫一起拿掉。
// EP2：時間窗的 index.html 從 766 KB 降到一百多 KB，HyperFrames compile 從 26 秒降下來
export function slimWindow(html, a, b, { pad = 1 } = {}) {
  const p = parseIndex(html);
  const gone = new Set(), keep = [];
  for (const n of p.nodes) {
    const outer = html.slice(n.start, n.end);
    if (/\sclass="mlayer"/.test(n.open)) {
      const t = timeOf(outer);
      if (!t || !(t[0] < b + pad && t[1] > a - pad)) { if (n.id) gone.add(n.id); for (const id of idsIn(outer)) gone.add(id); continue; }
    }
    keep.push(outer);
  }
  if (!gone.size) return { html, removed: 0 };
  const scriptEnd = html.indexOf('</script>', p.scriptAt);
  const out = [];
  let skip = false;
  for (const raw of html.slice(p.scriptAt, scriptEnd).split('\n')) {
    const l = raw.trim();
    const mb = M_OPEN.exec(l);
    if (mb) { skip = gone.has(mb[1]); if (!skip) out.push(raw); continue; }
    if (l === '}') { if (skip) skip = false; else out.push(raw); continue; }
    if (skip) continue;
    if (isTween(l)) { const ids = idsOf(l); if (ids.length && ids.every((id) => gone.has(id))) continue; }
    out.push(raw);
  }
  return { html: `${html.slice(0, p.rootBodyAt)}\n${keep.join('\n')}\n${html.slice(p.closeAt, p.scriptAt)}${out.join('\n')}${html.slice(scriptEnd)}`, removed: gone.size };
}

// 字幕合成只留時間窗裡的（時間不動）
export function captionsWindow(text, a, b, { pad = 1 } = {}) {
  const times = new Map();
  for (const m of text.matchAll(/tl\.set\('#(cg-\d+)',[^;]*?,\s*([\d.]+)\);/g)) { if (!times.has(m[1])) times.set(m[1], []); times.get(m[1]).push(Number(m[2])); }
  const keep = new Set();
  for (const [id, ts] of times) if (Math.min(...ts) < b + pad && Math.max(...ts) > a - pad) keep.add(id);
  return text
    .replace(/<div class="cg(?: cg--em)?" id="(cg-\d+)"[^>]*>[\s\S]*?<\/div>\n?/g, (all, id) => (keep.has(id) || !times.has(id) ? all : ''))
    .replace(/^[ \t]*tl\.set\('#(cg-\d+)',[^\n]*\n?/gm, (all, id) => (keep.has(id) ? all : ''));
}

// ---------- 原生瀏覽器 ----------

// Windows ARM64：HyperFrames 下載的 chrome-headless-shell 只有 x64 版，靠模擬跑。系統裝的 Chrome／Edge 是原生 ARM64 的話用它
// （EP2 實測同一段畫面逐格 56 dB，三段同時跑快約兩成）。AUTO_EDIT_BROWSER=shell 關掉；已經指定 HYPERFRAMES_BROWSER_PATH 就照指定的
export function nativeBrowser({ env = process.env, platform = process.platform, arch = process.arch, exists = (f) => !!statOf(f), machineOf = peMachine } = {}) {
  if (env.HYPERFRAMES_BROWSER_PATH || env.PRODUCER_HEADLESS_SHELL_PATH || env.AUTO_EDIT_BROWSER === 'shell') return null;
  if (platform !== 'win32' || arch !== 'arm64') return null;
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
  for (const rel of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) {
    for (const root of roots) {
      const f = path.join(root, ...rel);
      if (exists(f) && machineOf(f) === 0xaa64) return f;
    }
  }
  return null;
}
function peMachine(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(1024);
    fs.readSync(fd, b, 0, 1024, 0);
    const pe = b.readInt32LE(60);
    return pe > 0 && pe < 1000 ? b.readUInt16LE(pe + 4) : 0;
  } catch { return 0; } finally { if (fd != null) fs.closeSync(fd); }
}

// ---------- 存檔 ----------

const manFile = (dir) => path.join(dir, 'index.json');
export function readCache(dir) {
  let man = null;
  try { man = JSON.parse(fs.readFileSync(manFile(dir), 'utf8')); } catch { man = null; }
  const entries = (man?.v === 1 && Array.isArray(man.entries) ? man.entries : []).filter((e) => e && e.file && e.key && e.n > 0 && Number.isFinite(e.phi) && statOf(path.join(dir, e.file))?.size === e.size);
  // big：切過兩半才畫得出來的區塊（第一段|最後一段），下次直接切，不用先白跑一次（EP2：白跑一次 79 秒）
  // audio：混好的整條聲音 [{ key, file, size, at, used }]
  const audio = (man?.v === 1 && Array.isArray(man.audio) ? man.audio : []).filter((e) => e && e.file && e.key && statOf(path.join(dir, e.file))?.size === e.size);
  return { v: 1, entries, big: Array.isArray(man?.big) ? man.big.filter((x) => typeof x === 'string').slice(-200) : [], audio };
}
export function writeCache(dir, man) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${manFile(dir)}.tmp`, JSON.stringify(man));
  fs.renameSync(`${manFile(dir)}.tmp`, manFile(dir));
}
// 這次沒用到的：太久沒用的刪掉；還是超過總量上限就從最久沒用的刪。沒登記的檔（上次做到一半的暫存）也清掉
export function pruneCache(dir, man, usedFiles, { now = Date.now(), maxBytes = CACHE_MAX_BYTES, keepDays = CACHE_KEEP_DAYS } = {}) {
  const keep = [];
  let dropped = 0;
  for (const e of man.entries) {
    if (usedFiles.has(e.file) || now - (e.used || e.at || 0) < keepDays * 86400e3) keep.push(e);
    else { rmQuiet(path.join(dir, e.file)); dropped++; }
  }
  keep.sort((x, y) => (usedFiles.has(y.file) ? 1 : 0) - (usedFiles.has(x.file) ? 1 : 0) || (y.used || y.at || 0) - (x.used || x.at || 0));
  let total = 0;
  const out = [];
  for (const e of keep) {
    if (!usedFiles.has(e.file) && total + e.size > maxBytes) { rmQuiet(path.join(dir, e.file)); dropped++; continue; }
    total += e.size;
    out.push(e);
  }
  man.entries = out;
  // 混好的聲音：這次用到的一定留，其餘留最近用過的，總共 AUDIO_KEEP 份
  const aud = (man.audio || []).slice().sort((x, y) => (usedFiles.has(y.file) ? 1 : 0) - (usedFiles.has(x.file) ? 1 : 0) || (y.used || y.at || 0) - (x.used || x.at || 0));
  man.audio = aud.slice(0, AUDIO_KEEP);
  for (const e of aud.slice(AUDIO_KEEP)) { rmQuiet(path.join(dir, e.file)); dropped++; }
  const known = new Set([...out.map((e) => e.file), ...man.audio.map((e) => e.file)]);
  try { for (const name of fs.readdirSync(dir)) if (name !== 'index.json' && !known.has(name)) rmQuiet(path.join(dir, name)); } catch { /* 沒有資料夾 */ }
  return { dropped, bytes: total };
}

// ---------- 真的做 ----------

// 不 render：這次每個區塊怎麼排。回 { film, frames, layout, missSec, missBlocks }；看不懂丟例外
// 幾分幾秒：先四捨五入到整秒再拆（119.9 秒是 2:00，不是 1:60）
export const mmss = (s) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

export function planOnly({ hfDir, state, cacheDir, fps = 30, extra = null, fresh = false, blockOpts = envBlockOpts() }) {
  const html = state.index ?? fs.readFileSync(path.join(hfDir, 'index.html'), 'utf8');
  const p = parseIndex(html);
  const frames = Math.ceil(p.rootDur * fps - EPS);
  const { blocks } = planBlocks(p, blockOpts);
  const keys = blockKeys(state, blocks, { extra, readFile: (f) => { try { return fs.readFileSync(path.join(hfDir, f), 'utf8'); } catch { return null; } } });
  const man = readCache(cacheDir);
  const layout = layoutBlocks(blocks.map((b, i) => ({ ...b, key: keys[i] })), fresh ? [] : man.entries, { fps, frames });
  const miss = layout.filter((x) => !x.use);
  return { film: p.rootDur, frames, layout, man, missBlocks: miss.length, missSec: r3(miss.reduce((n, x) => n + (x.E - x.S) / fps, 0)) };
}

// 算進區塊鍵的其他設定：用哪一種瀏覽器截圖；4K（HyperFrames 的 --resolution）另外算，不和 1080p 的區塊混用（接起來的 SPS 也不一樣）。
// 1080p 照舊只有瀏覽器那一項：之前畫好的區塊照樣沿用
export const blockExtra = (browser, resolution = null) => `${browser ? 'native' : 'shell'}${resolution ? `|${resolution}` : ''}`;

// 一個時間窗 [a, b)（秒，落在整格上）→ out；PLAN_TOO_LARGE（這段的影片太多）就切兩半各做再接起來
export async function renderSpan(o) {
  const { hfDir, srcHtml, a, b, tmp, tag, out, run, render, env, quality, fps, title, onPercent, say, presplit = false, resolution = null } = o;
  const canSplit = b - a >= 2 * MIN_SPLIT_SEC;
  if (presplit && canSplit) return splitSpan(o);
  const jobTmp = path.join(tmp, `t-${tag}`), dir = path.join(jobTmp, 'w');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const build = (offset) => slimWindow(pruneIndex(srcHtml, a, b, { offset }).html, a, b).html;
  const pruned0 = build(0);
  const span = roughSpan(pruned0);
  const K = span ? await excerptRough(run, path.join(hfDir, ROUGH), path.join(dir, ROUGH), span[0], span[1]) : null;
  if (span && K == null) fs.copyFileSync(path.join(hfDir, ROUGH), path.join(dir, ROUGH));
  materializeWindow(hfDir, dir, screenshotHint(K != null ? build(K) : pruned0));   // Windows：一開始就選截圖模式，不先白試一輪 BeginFrame（lib/incremental.mjs）
  // 字幕只留這段的：materializeWindow 放的是硬連結，先拿掉連結再寫（直接寫會改到專案的檔）
  const capFile = path.join(dir, 'compositions', 'captions.html');
  if (statOf(capFile)) {
    const slim = captionsWindow(fs.readFileSync(capFile, 'utf8'), a, b);
    fs.rmSync(capFile, { force: true });
    fs.writeFileSync(capFile, slim);
  }
  const tmpEnv = process.platform === 'win32' ? { TEMP: jobTmp, TMP: jobTmp } : { TMPDIR: jobTmp };
  const r = await render(['render', '--sdr', '--fps', String(fps), '--quality', quality, ...(resolution ? ['--resolution', resolution] : []), '--start', String(a), '--end', String(b), '--keyframe-interval', '8', '--output', out], { cwd: dir, env: { ...env, ...tmpEnv }, title, onPercent });
  rmQuiet(jobTmp);
  const text = `${r.stderr || ''}\n${r.stdout || ''}`;
  if ((r.code !== 0 || !statOf(out)) && /PLAN_TOO_LARGE/.test(text) && canSplit) {
    say?.(`${title}：這段的影片太多（HyperFrames 暫存超過 2 GB），切成兩半做`);
    return splitSpan(o);
  }
  return r;
}
// 切兩半各做再接起來（一半還是太多會再切）；回傳多帶 split: true
async function splitSpan(o) {
  const { a, b, tag, out, run, fps, title, onPercent } = o;
  {
    const m = Math.round((a + (b - a) / 2) * fps) / fps;
    const halves = [[a, m], [m, b]], files = [];
    for (let i = 0; i < 2; i++) {
      const f = `${out}.h${i}.mp4`;
      const h = await renderSpan({ ...o, presplit: false, a: halves[i][0], b: halves[i][1], tag: `${tag}h${i}`, out: f, title: `${title}（${i + 1}/2）`, onPercent: (pct) => onPercent?.((i * 100 + pct) / 2) });
      if (h.code !== 0 || !statOf(f)) { for (const x of files) fs.rmSync(x, { force: true }); return h; }
      files.push(f);
    }
    const list = `${out}.txt`;
    const esc = (f) => path.resolve(f).split(path.sep).join('/').replace(/'/g, "'\\''");
    fs.writeFileSync(list, `${files.map((f) => `file '${esc(f)}'`).join('\n')}\n`);
    const c = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-f', 'concat', '-safe', '0', '-auto_convert', '0', '-i', list, '-map', '0:v:0', '-c', 'copy', '-movflags', '+faststart', out], {});
    for (const x of [...files, list]) fs.rmSync(x, { force: true });
    return c.code === 0 ? { code: 0, stdout: '', stderr: '', split: true } : { code: 1, stdout: '', stderr: `兩半接不起來：${String(c.stderr).slice(-200)}` };
  }
}

// o：hfDir、dest、state（captureState 的結果）、cacheDir、run、render(args, { cwd, env, title, onPercent })、say、onPercent、isCanceled、
//    env、quality、fps、parallel、retries、fresh（true＝不用存檔、全部重畫；--force）、browser（nativeBrowser() 的結果，null＝HyperFrames 自帶的）、
//    blockOpts（planBlocks 的 target／max／min；測試用）、resolution（HyperFrames 的 --resolution，例 landscape-4k；null＝1080p）
export async function renderBlocks(o) {
  const { hfDir, dest, state, cacheDir, run, render, say = () => {}, onPercent = () => {}, isCanceled = () => false, env = {}, quality = 'looks', fps = 30, parallelPlan = renderParallelPlan(), parallel = parallelPlan.n, retries = 1, fresh = false, browser = nativeBrowser(), blockOpts = envBlockOpts(), resolution = null } = o;
  const t0 = Date.now();
  const canceledCheck = () => { if (isCanceled()) throw Object.assign(new Error('已取消'), { canceled: true }); };
  const srcHtml = fs.readFileSync(path.join(hfDir, 'index.html'), 'utf8');
  const audioPlan = audioOnlyHtml(srcHtml);
  if (!audioPlan) return { full: '這支片子有錄影帶聲音，聲音不能單獨做' };
  const extra = blockExtra(browser, resolution);
  let plan;
  try { plan = planOnly({ hfDir, state: { ...state, index: srcHtml }, cacheDir, fps, extra, fresh, blockOpts }); } catch (e) { return { full: `區塊切不出來（${e.message}）` }; }
  const { frames, layout, man } = plan;
  fs.mkdirSync(cacheDir, { recursive: true });
  const todo = layout.filter((x) => !x.use);
  const reuseSec = layout.filter((x) => x.use).reduce((n, x) => n + (x.E - x.S) / fps, 0);
  const side = Math.max(1, Math.min(parallel, todo.length + 1));
  const mm = mmss;
  say(`區塊輸出${resolution ? '（4K）' : ''}：${layout.length} 個區塊（以段落為界）${layout.length - todo.length ? `，${layout.length - todo.length} 個沿用上次畫好的（${mm(reuseSec)}）` : ''}，要重畫 ${todo.length} 個（${mm(plan.missSec)}）${side > 1 ? `，同時跑 ${side} 個` : ''}${browser ? '；用系統的原生瀏覽器截圖' : ''}`);
  if (todo.length && todo.length <= 12) say(`  重畫的區塊：${todo.map((x) => `${mm(x.t0)}–${mm(x.t1)}`).join('、')}`);
  if (o.parallel === undefined && parallelPlan.note && todo.length + 1 > parallel) say(parallelPlan.note);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-render-blk-'));
  fs.writeFileSync(path.join(tmp, 'owner.json'), JSON.stringify({ pid: process.pid }));
  const jobEnv = { ...env, ...(side > 1 ? SIDE_BY_SIDE : {}), ...(browser ? { HYPERFRAMES_BROWSER_PATH: browser } : {}) };
  try {
    const AUDIO = { audio: true };
    const queue = [AUDIO, ...todo];
    const flying = new Map();
    const doneFrames = () => layout.reduce((n, x) => n + (x.use ? x.E - x.S : 0), 0);
    const tick = () => onPercent(Math.min(94, Math.round(95 * (doneFrames() + [...flying.values()].reduce((x, y) => x + y, 0)) / frames)));
    let audio = null, audioReused = false, failed = null, crashed = null, nth = 0;
    const aKey = audioKey(audioPlan, state.sigs);
    const doAudio = async () => {
      const hit = !fresh && aKey ? man.audio.find((e) => e.key === aKey) : null;
      if (hit) { audio = path.join(cacheDir, hit.file); hit.used = Date.now(); audioReused = true; say('整條聲音和上次一樣，沿用混好的'); return null; }
      const file = path.join(tmp, 'audio.m4a');
      const m = await makeAudio({ audioPlan, hfDir, tmp, out: file, run, render, env: jobEnv, title: '整條聲音', check: canceledCheck, say });
      canceledCheck();
      if (!m.ok) return m.why;
      audio = file;
      if (aKey) {
        // 存起來：下次聲音沒變（只改畫面）就不用再混。存不進去照用暫存的那一份
        try {
          const name = `audio-${aKey}-${Date.now().toString(36)}.m4a`;
          fs.copyFileSync(file, path.join(cacheDir, name));
          for (const e of man.audio.filter((x) => x.key === aKey)) rmQuiet(path.join(cacheDir, e.file));
          man.audio = man.audio.filter((x) => x.key !== aKey);
          man.audio.push({ key: aKey, file: name, size: statOf(path.join(cacheDir, name)).size, at: Date.now(), used: Date.now() });
          writeCache(cacheDir, man);
          audio = path.join(cacheDir, name);
        } catch { audio = file; }
      }
      return null;
    };
    const doBlock = async (blk) => {
      const k = layout.indexOf(blk), want = blk.E - blk.S, a = blk.S / fps, b = blk.E / fps;
      const label = `第 ${k + 1}/${layout.length} 塊 ${mm(blk.t0)}–${mm(blk.t1)}`;
      let lastErr = null;
      const bigKey = `${blk.ids?.[0]}|${blk.ids?.at(-1)}`;
      for (let attempt = 0; attempt <= retries; attempt++) {
        canceledCheck();
        const name = `${blk.key}-${want}-${Math.round(blk.phi * 1000)}-${Date.now().toString(36)}.mp4`, part = path.join(cacheDir, name), partTmp = path.join(cacheDir, `${name}.tmp.mp4`);
        flying.set(blk, 0);
        const r = await renderSpan({ hfDir, srcHtml, a, b, tmp, tag: `b${++nth}`, out: partTmp, run, render, env: jobEnv, quality, fps, say, presplit: man.big.includes(bigKey), resolution,
          title: `${label}${attempt ? '（再試一次）' : ''}`, onPercent: (pct) => { flying.set(blk, want * Math.min(pct, 100) / 100); tick(); } });
        flying.delete(blk);
        canceledCheck();
        if (r.code !== 0 || !statOf(partTmp)) {
          fs.rmSync(partTmp, { force: true });
          const lines = `${r.stderr || ''}\n${r.stdout || ''}`.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('@hf-diagnostic'));
          lastErr = `${label} render 失敗：${(lines.find((l) => /PLAN_TOO_LARGE|stalled|\[Render\]|Error:|接不起來/.test(l)) || lines.filter((l) => /error|fail/i.test(l)).pop() || `結束代碼 ${r.code}`).slice(0, 240)}`;
          continue;
        }
        if (r.split && !man.big.includes(bigKey)) man.big.push(bigKey);
        const pk = await packetsOf(run, partTmp);
        if (pk.length !== want) { lastErr = `${label} ${pk.length} 格，應該 ${want} 格`; fs.rmSync(partTmp, { force: true }); continue; }
        fs.renameSync(partTmp, part);
        const entry = { file: name, key: blk.key, n: want, phi: blk.phi, size: statOf(part).size, at: Date.now(), used: Date.now(), ...(blk.phi < -EPS ? { prev: k ? layout[k - 1].key : '' } : {}) };
        man.entries.push(entry);
        writeCache(cacheDir, man);   // 做好一塊記一塊：中途失敗、取消，下次接著做
        blk.use = entry;
        tick();
        return null;
      }
      return lastErr;
    };
    await Promise.all(Array.from({ length: side }, async () => {
      while (!failed && !crashed && queue.length) {
        const job = queue.shift();
        try { const err = job === AUDIO ? await doAudio() : await doBlock(job); if (err) failed = failed || err; } catch (e) { crashed = crashed || e; }
      }
    }));
    if (crashed) throw crashed;
    const done = layout.filter((x) => x.use).length;
    if (failed) return { failed, done, total: layout.length };
    onPercent(96);
    canceledCheck();
    await concatParts({ parts: layout.map((x) => path.join(cacheDir, x.use.file)), audio, dest, run, fps, tmp, frames });
    const used = new Set([...layout.map((x) => x.use.file), path.basename(audio)]);
    for (const e of man.entries) if (used.has(e.file)) e.used = Date.now();
    const pr = pruneCache(cacheDir, man, used);
    writeCache(cacheDir, man);
    onPercent(99);
    return { ok: true, seconds: Math.round((Date.now() - t0) / 1000), blocks: layout.length, reused: layout.length - todo.length, rendered: todo.length, renderedSec: plan.missSec, audioReused, cacheBytes: pr.bytes };
  } finally {
    rmQuiet(tmp);
  }
}
