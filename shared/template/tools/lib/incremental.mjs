// 增量輸出：改一段不用整支重 render。只重畫改到的時間窗，視訊 stream copy 接回舊的完成影片；聲音沒變就沿用，有變才重混。零依賴。
// 判定保守：看不懂、或改動不是局部的（kit、片長、字幕樣式、版式、主題、底片、角標…）一律回 full，交給整支 render。
//
//   captureState(P, { quality, fps, hf })   現在的內容（index.html、字幕、每個檔的簽名）；可以存成 JSON（work/.jobs/*-content.json）
//   diffStates(a, b)                        → { full: 原因|null, ranges: [[起, 迄]…], audio: bool, why: […] }
//   planWindows(ranges, keyframes, filmSec) → [[a, b]…]：擴到舊檔的關鍵影格，重疊的併起來，太長的切開（單支 plan 有 2 GB 上限）
//   pruneIndex(html, a, b, { rough })       → { html, removed, media }：只留時間窗的 index.html（時間基準不變，照常 --start/--end）
//   audioOnlyHtml(html)                     → { html, fps, frames } | null：只有聲音的 16×16 空白合成（重混聲音用）；底片切段（edit.cuts）也行；有錄影帶聲音時回 null（交給整支）
//   renderIncremental(o)                    → { ok:true, seconds, windows } 或 { full: 原因 }：真的做，成品寫到 o.dest
//   spliceFinal(o)                          接回去並驗證（總格數、時間戳連續、SPS/PPS 相同），不對就丟例外
//   reviewHashes(state, items, o)           → { global, segs }｜null：--review 判斷哪幾段內容沒變（沿用上次的量測和截圖）
//   planChunks(filmSec, o)                  → [[a, b]…]：分段輸出的時間窗（每段 CHUNK_SEC 秒，最後一段到片尾）
//   renderChunked(o)                        → { ok:true, … }｜{ failed: 訊息, done, total }｜{ full: 原因 }：長片分段輸出（092）
//
// 分段輸出（092）：同一個 Chrome 截一小時的片子越截越慢（EP2 51 分鐘：每 10% 從 4 分鐘拖到 58 分鐘），最後一格出事整支白做。
//   每段用自己的時間窗專案（和只重畫改到的段同一套：pruneIndex＋底片節錄）、自己的 Chrome，做好的段存在 cacheDir/<指紋>/，
//   失敗或被中斷再跑一次只做還沒好的段；聲音整條另外 render 一次（不分段編 AAC：每段開頭的 priming 會在接縫留空隙），最後視訊 stream copy 接起來。
//
// 為什麼要精簡專案（實測 31 分鐘片，HyperFrames 0.9.3）：
//   --start/--end 會把專案複製到暫存資料夾再抽影格，快取鍵含路徑所以每次都 miss，30 秒的範圍要抽整支（1009 秒），抽完 plan 資料夾超過 2 GB 就丟 PLAN_TOO_LARGE。
//   精簡後整段 42–65 秒；接好的成品只有重畫的封包不同，對整支 render 逐格 50 dB 以上，AAC 逐位元相同。
//   --start/--end 不理 --workers，要用 PRODUCER_MAX_WORKERS；切塊照權重分 16 塊、每塊重開 Chrome，所以 root 拉長（MIN_ROOT）讓窗內只剩 1–2 塊。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { r3 } from './time.mjs';
import { buildMap, remapIndex, remapCaptions, uncovered, carryPhase } from './timemap.mjs';
import { mixTracks, mixAudio } from './audiomix.mjs';
import { TP_MAX } from './audiolimit.mjs';

export const MAX_DIRTY_SHARE = 0.4;   // 要重畫的超過片長四成：整支重來比較划算
export const MAX_WINDOW_SEC = 120;    // 單一時間窗的上限（plan 資料夾上限 2 GB，影格最多約 400 KB）
export const MIN_ROOT_SEC = 2000;     // root 拉長到這麼久：切塊每塊都到 3600 格上限，窗內只剩 1–2 塊
export const WINDOW_PAD = 1;          // 時間窗前後多留的秒數（段落的進退場）
export const KEYFRAME_SEC = 8;        // 片段的關鍵影格間隔（不設的話片段只有第一格是關鍵影格，之後不好 seek）
export const AUDIO_COMP = 'compositions/inc-audio.html';

const sha = (b) => createHash('sha1').update(b).digest('hex').slice(0, 16);
const TEXT_EXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.srt', '.svg', '.txt', '.cube']);
const ROOT_FILES = ['hyperframes.json', 'meta.json', 'fx-kit.js'];
const RENDER_DIRS = ['compositions', 'kit', 'assets', 'illus-local'];
export const NOT_IN_FINAL = /^compositions\/(?:test-clip|captions-test|capcut-[^/]+|inc-audio|final-nocaps)\.html$/;   // 測試片段、剪映素材、重混聲音、不燒字幕的合成不進完成影片的指紋
const statOf = (f) => { try { return fs.statSync(f); } catch { return null; } };

function listFiles(root, rel = '') {
  let names;
  try { names = fs.readdirSync(path.join(root, rel)).sort(); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const r = rel ? `${rel}/${name}` : name;
    const st = statOf(path.join(root, r));
    if (st?.isDirectory()) out.push(...listFiles(root, r));
    else if (st) out.push(r);
  }
  return out;
}

// 簽名：文字檔算內容；影片、圖片、音效算大小＋修改時間（和 contentFingerprint 同一個判準）
function fileSig(file) {
  const st = statOf(file);
  if (!st) return null;
  return TEXT_EXT.has(path.extname(file).toLowerCase()) && st.size < 16 * 1024 * 1024 ? sha(fs.readFileSync(file)) : `${st.size}:${Math.floor(st.mtimeMs)}`;
}

// 094：roughSrc＝work/rough.mp4 的簽名、lineage＝補錄台重做底片時記的新舊對應、look＝調光瘦臉的設定（底片檔換了時，判斷舊畫面還能不能搬）
export function captureState(P, { quality = '', fps = 0, hf = '', look = null } = {}) {
  const sigs = {};
  for (const f of ROOT_FILES) { const s = fileSig(path.join(P.out, f)); if (s) sigs[f] = s; }
  for (const d of RENDER_DIRS) for (const f of listFiles(P.out, d)) if (!NOT_IN_FINAL.test(f)) sigs[f] = fileSig(path.join(P.out, f));
  const read = (f) => { try { return fs.readFileSync(path.join(P.out, f), 'utf8'); } catch { return null; } };
  // 094 norm：合成檔開頭的註解記了這段在片子的第幾秒（<!-- auto-edit: id=… t0=1217.865 … -->），段落只是搬位置時整個檔的雜湊也會變。
  // 另外記一份拿掉 t0 的雜湊；新舊紀錄都有 norm 時 diffStates 用它比（舊紀錄沒有就照舊比整個檔）
  const norm = {};
  for (const f of Object.keys(sigs)) {
    if (!/^compositions\/[^/]+\.html$/.test(f)) continue;
    const text = read(f);
    if (text != null) norm[f] = sha(text.replace(/(<!-- auto-edit:[^>]*?)\st0=-?[\d.]+/, '$1'));
  }
  let lineage = null;
  try { lineage = JSON.parse(fs.readFileSync(path.join(P.out, '..', '.jobs', 'rough-lineage.json'), 'utf8')); } catch { lineage = null; }
  const roughSrc = P.video ? fileSig(P.video) : null;
  return { v: 1, quality, fps, hf, index: read('index.html'), captions: read('compositions/captions.html'), sigs, norm, ...(roughSrc ? { roughSrc } : {}), ...(Array.isArray(lineage) && lineage.length ? { lineage } : {}), ...(look != null ? { look } : {}) };
}

export const readState = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
export function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
  fs.renameSync(`${file}.tmp`, file);
}

// ---------- 讀懂 index.html ----------

const VOID = new Set(['img', 'br', 'hr', 'meta', 'link', 'input', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr']);

// 從 at（'<' 的位置）讀一個標籤：屬性值裡的 > 不算結束
function readTag(html, at) {
  if (html.startsWith('<!--', at)) { const e = html.indexOf('-->', at); return { comment: true, end: e < 0 ? html.length : e + 3 }; }
  const close = html[at + 1] === '/';
  const m = /^[a-zA-Z][\w:-]*/.exec(html.slice(at + (close ? 2 : 1), at + 40));
  if (!m) return null;
  let i = at + (close ? 2 : 1) + m[0].length, q = null;
  for (; i < html.length; i++) {
    const c = html[i];
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
  }
  return { name: m[0].toLowerCase(), close, self: html[i - 1] === '/', end: i + 1, open: html.slice(at, i + 1) };
}

// [from, to) 的直接子節點：{ tag, id, open, start, end }；html.slice(start, end)＝整個元素
function scanChildren(html, from, to) {
  const out = [];
  let i = from, depth = 0, cur = null;
  while (i < to) {
    const lt = html.indexOf('<', i);
    if (lt < 0 || lt >= to) break;
    const t = readTag(html, lt);
    if (!t) { i = lt + 1; continue; }
    if (t.comment) { i = t.end; continue; }
    if (t.close) {
      depth--;
      if (depth === 0 && cur) { cur.end = t.end; out.push(cur); cur = null; }
      if (depth < 0) throw new Error('標籤對不起來');
      i = t.end;
      continue;
    }
    const leaf = t.self || VOID.has(t.name);
    if (depth === 0) {
      const node = { tag: t.name, id: /\sid="([^"]*)"/.exec(t.open)?.[1] ?? null, open: t.open, start: lt, end: t.end };
      if (leaf) out.push(node); else cur = node;
    }
    if (!leaf) {
      depth++;
      if (t.name === 'script' || t.name === 'style') {   // 內容不當標籤讀
        const e = html.indexOf(`</${t.name}>`, t.end);
        if (e < 0) throw new Error(`<${t.name}> 沒有結束`);
        i = e;
        continue;
      }
    }
    i = t.end;
  }
  if (depth !== 0 || cur) throw new Error('標籤對不起來');
  return out;
}

// 元素自己和底下所有 data-start／data-duration 的時間範圍；沒有就回 null
export function timeOf(outer) {
  let lo = Infinity, hi = -Infinity;
  for (const m of outer.matchAll(/<[a-zA-Z][^<>]*?\sdata-start="(-?[\d.]+)"[^<>]*>/g)) {
    const s = Number(m[1]), d = Number(/\sdata-duration="([\d.]+)"/.exec(m[0])?.[1] ?? 0);
    lo = Math.min(lo, s);
    hi = Math.max(hi, s + d);
  }
  return Number.isFinite(lo) ? [lo, hi] : null;
}

// data-track-index 只給時間軸介面看，render 不讀（HyperFrames 文件）：新增一段時後面的都會變號，不算改動
export const normTag = (s) => s.replace(/\s+data-track-index="\d+"/g, '').replace(/\s+/g, ' ').trim();
export const idsIn = (outer) => [...outer.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
export const BAND = /^tx\d+[ab]$/;

// 拆開 index.html；看不懂丟例外（呼叫端當成 full）
export function parseIndex(html) {
  if (typeof html !== 'string') throw new Error('沒有 index.html');
  const bodyAt = html.indexOf('<body');
  const rootOpen = /<div\s[^>]*data-composition-id="main"[^>]*>/.exec(html);
  if (bodyAt < 0 || !rootOpen) throw new Error('index.html 不是 build 產生的主合成');
  const rootStart = rootOpen.index, rootBodyAt = rootStart + rootOpen[0].length;
  const scriptAt = html.indexOf('<script>', rootBodyAt);
  if (scriptAt < 0) throw new Error('index.html 沒有時間軸');
  const closeAt = html.lastIndexOf('</div>', scriptAt);
  if (closeAt < rootBodyAt) throw new Error('index.html 的 root 對不起來');
  const nodes = scanChildren(html, rootBodyAt, closeAt);
  const rootDur = Number(/\sdata-duration="([\d.]+)"/.exec(rootOpen[0])?.[1]);
  if (!Number.isFinite(rootDur) || rootDur <= 0) throw new Error('讀不到片長');
  // 句子時間（綁句表）從 head 拿出來另外比
  const headRaw = html.slice(0, bodyAt);
  let cues = null;
  const head = headRaw.replace(/<script>window\.__cues = ([\s\S]*?);<\/script>/, (m, j) => { try { cues = JSON.parse(j); } catch { throw new Error('讀不懂綁句表'); } return '<cues/>'; });
  const script = html.slice(scriptAt, html.indexOf('</script>', scriptAt));
  const lines = script.split('\n').map((l) => l.trim()).filter(Boolean);
  const isTween = (l) => /^(?:tl|P|M)\.\w+\(|^\{ const M = |^MediaKit\.\w+\(/.test(l);
  const tweens = lines.filter(isTween).map((l) => l.replace(/#tx\d+([ab])/g, '#tx$1'));
  const shell = lines.filter((l) => !isTween(l) && l !== '}').join('\n');   // 其他腳本（宣告、收尾）；「}」是錄影段區塊的結尾，段數變了不算
  return { html, head, cues, nodes, rootOpen: rootOpen[0], rootStart, rootBodyAt, closeAt, scriptAt, rootDur, script, tweens, shell };
}

// 頂層節點分類：timed＝有時間的（段落、子母畫面、錄影段…）；audios＝會出聲的標籤；rest＝其他（比全文，變了就整支）
export function classify(p, sigs) {
  const timed = new Map(), owner = new Map(), audios = [], rest = [];
  let footage = '', capHost = null, chb = '';
  for (const n of p.nodes) {
    const outer = p.html.slice(n.start, n.end);
    if (n.id && BAND.test(n.id)) continue;   // 轉場色帶靠 tween 動，編號會隨前面的段變：比 tween，不比元素
    if (n.tag === 'audio') { audios.push(normTag(outer)); continue; }
    if (n.id === 'footage') { footage = normTag(outer); continue; }
    if (n.id === 'el-captions') { capHost = normTag(n.open); continue; }
    const t = n.id === 'chb' ? null : timeOf(outer);
    if (!t) { if (n.id === 'chb') chb = normTag(outer); rest.push(normTag(outer)); continue; }
    // 段落內容：host 標籤＋合成檔；錄影段用到的素材也算進去（換了素材就是這段髒）
    const refs = [...outer.matchAll(/\s(?:data-composition-src|src)="([^"]+)"/g)].map((m) => m[1]).filter((f) => f !== 'assets/rough.mp4');
    const extra = refs.map((f) => `${f}=${sigs?.[f] ?? ''}`).join('|');
    const key = n.id ?? `@${sha(normTag(outer))}`;
    timed.set(key, { start: t[0], end: t[1], sig: sha(`${normTag(outer)}\n${extra}`), refs, files: refs.filter((f) => f.startsWith('compositions/')) });
    for (const id of idsIn(outer)) owner.set(id, key);
    for (const v of outer.matchAll(/<video\s[^>]*data-has-audio="true"[^>]*>/g)) audios.push(normTag(v[0]));
  }
  return { timed, owner, audios: audios.sort(), rest: rest.join('\n'), footage, capHost, chb };
}

// 字幕：整份的殼（樣式、結構）＋一則一則（文字＋開關時間）；編號會隨前面的句子變，比內容不比編號
export function parseCaptions(text) {
  if (text == null) return null;
  const items = new Map();
  // 038 重點字幕（class="cg cg--em"）：標或取消只算那一則變了（鍵多一個 em），不是整份的殼變了
  for (const m of text.matchAll(/<div class="cg( cg--em)?" id="(cg-\d+)"[^>]*>([\s\S]*?)<\/div>/g)) items.set(m[2], { text: m[3], em: !!m[1], times: [] });
  for (const m of text.matchAll(/tl\.set\('#(cg-\d+)',[^;]*?,\s*([\d.]+)\);/g)) items.get(m[1])?.times.push(Number(m[2]));
  const shell = text.replace(/<div class="cg(?: cg--em)?"[\s\S]*?<\/div>\n?/g, '').replace(/^\s*tl\.set\('#cg-\d+'.*$\n?/gm, '').replace(/<!--[\s\S]*?-->/g, '');
  const keys = new Map();
  for (const it of items.values()) keys.set(`${it.text}|${it.em ? 'em|' : ''}${it.times.join(',')}`, it);
  return { shell, keys };
}

const addRange = (ranges, a, b) => { if (Number.isFinite(a) && Number.isFinite(b)) ranges.push([Math.min(a, b), Math.max(a, b)]); };
function mergeRanges(ranges) {
  const out = [];
  for (const r of [...ranges].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], r[1]); else out.push([...r]);
  }
  return out;
}

export const PERSISTENT = /#footage|#chb|#edit-|getElementById\('(?:footage|chb)/;   // 這些元素的狀態會往後延續，改了影響到不知道哪裡

// 094 章節角標只是時間不一樣（補錄台在章節前插入停頓，章節卡跟著移動，前一章的角標晚一點收）：只重畫時間變了的那幾秒。
// 角標的標記除了顯示範圍都要一樣；動畫要「同一行、只有時間不同」而且一行對一行；同一個角標在挪動的這段時間裡不能有別的動畫（先後順序會換）。
// 對不上回 null（呼叫端整支）
const CHB_PAD = 0.5, CHB_DUR = 1;   // 前後多畫半秒；沒寫長度的動畫（kit 的預設）當 1 秒
const BADGE = /\sdata-chapter-badge="([\d.]+)–([\d.]+)"/g;
function badgeRanges(a, b) {
  if (!a || !b || a.replace(BADGE, ' data-chapter-badge=""') !== b.replace(BADGE, ' data-chapter-badge=""')) return null;
  const A = [...a.matchAll(BADGE)], B = [...b.matchAll(BADGE)], out = [];
  for (let i = 0; i < A.length; i++) for (const j of [1, 2]) {
    const x = Number(A[i][j]), y = Number(B[i][j]);
    if (x !== y) out.push([Math.min(x, y) - CHB_PAD, Math.max(x, y) + CHB_PAD]);
  }
  return out;
}
export const badgeOnly = (l) => /#chb-\d/.test(l) && [...l.matchAll(/#([\w-]+)/g)].every((m) => /^chb-\d/.test(m[1])) && !/getElementById\(|stagger|repeat/.test(l);
function badgeTween(l) {
  const id = /#(chb-\d+)/.exec(l)?.[1];
  const dur = Number(/\bdur(?:ation)?:\s*([\d.]+)/.exec(l)?.[1] ?? CHB_DUR);
  let m = /^P\.\w+\('[^']*',\s*(-?[\d.]+)/.exec(l);   // P.wipe('#chb-1-n1', 186.727, { … })
  if (m) return { id, dur, t: Number(m[1]), key: `${m[0].slice(0, m[0].length - m[1].length)}@${l.slice(m[0].length)}` };
  m = /,\s*(-?[\d.]+)\);\s*$/.exec(l);                 // tl.set('#chb-1', { … }, 186.727);
  return m ? { id, dur, t: Number(m[1]), key: `${l.slice(0, m.index)}, @);` } : null;
}
function badgeTweenRanges(oldLines, newLines, allNew) {
  const group = (lines) => {
    const g = new Map();
    for (const l of lines) { const x = badgeTween(l); if (!x) return null; if (!g.has(x.key)) g.set(x.key, []); g.get(x.key).push(x); }
    for (const v of g.values()) v.sort((p, q) => p.t - q.t);
    return g;
  };
  const ga = group(oldLines), gb = group(newLines);
  if (!ga || !gb || ga.size !== gb.size) return null;
  const moved = new Set(newLines);
  const still = allNew.filter((l) => badgeOnly(l) && !moved.has(l)).map(badgeTween).filter(Boolean);
  const out = [];
  for (const [key, xs] of ga) {
    const ys = gb.get(key);
    if (!ys || ys.length !== xs.length) return null;
    for (let i = 0; i < xs.length; i++) {
      const lo = Math.min(xs[i].t, ys[i].t), hi = Math.max(xs[i].t, ys[i].t);
      if (still.some((o) => o.id === xs[i].id && o.t > lo + 1e-6 && o.t < hi - 1e-6)) return null;
      out.push([lo - CHB_PAD, hi + xs[i].dur + CHB_PAD]);
    }
  }
  return out;
}

// 094 底片層的位移和縮放（側邊欄、半畫面把講者推到一邊；放大）：狀態會往後延續，不能只看改了哪一行。
// 把新舊的動畫各排成「哪段時間是什麼值」（footIntervals），只重畫值不一樣的時間（footageRanges）。
// 只認 build 寫的那幾種寫法；別的寫法、同一個屬性兩個動畫疊在一起或同時開始、一建好就套上的起點不是預設值 → null（呼叫端整支）
const FOOT_BASE = { x: 0, scale: 1 }, FOOT_PAD = 0.1;
const FOOT_FROMTO = /^tl\.fromTo\('#footage', \{ (x|scale): (-?[\d.]+) \}, \{ \1: (-?[\d.]+), duration: ([\d.]+), (ease(?:: '[\w.]+')?)(, immediateRender: false)? \}, (-?[\d.]+)\);$/;
const FOOT_SET = /^tl\.set\('#footage', \{ (x|scale): (-?[\d.]+) \}, (-?[\d.]+)\);$/;
export const footOnly = (l) => FOOT_FROMTO.test(l) || FOOT_SET.test(l);
export function footIntervals(lines) {
  const ev = { x: [], scale: [] };
  for (const l of lines) {
    if (!/footage/.test(l)) continue;
    let m = FOOT_FROMTO.exec(l);
    if (m) {
      // 沒寫 immediateRender: false 的 fromTo 一建好就套上起點值：起點是預設值才等於沒套（build 只有第一個位移不寫）
      if (!m[6] && Number(m[2]) !== FOOT_BASE[m[1]]) return null;
      ev[m[1]].push({ t: Number(m[7]), dur: Number(m[4]), to: Number(m[3]), key: `${m[2]}>${m[3]}/${m[4]}/${m[5]}` });
      continue;
    }
    m = FOOT_SET.exec(l);
    if (!m) return null;
    ev[m[1]].push({ t: Number(m[3]), dur: 0, to: Number(m[2]), key: '' });
  }
  const out = {};
  for (const p of Object.keys(ev)) {
    const list = ev[p].sort((x, y) => x.t - y.t), iv = [];
    let at = 0, val = `=${FOOT_BASE[p]}`;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.t < 0 || (i && e.t < list[i - 1].t + Math.max(list[i - 1].dur, 1e-6))) return null;
      if (e.t > at) iv.push([at, e.t, val]);
      if (e.dur > 0) iv.push([e.t, e.t + e.dur, `~${e.t}/${e.key}`]);   // 動畫進行中：同一個時間開始、同樣的起點終點長度曲線才算一樣
      at = e.t + e.dur; val = `=${e.to}`;                               // 做完之後停在終點值，到下一個動畫開始為止
    }
    iv.push([at, Infinity, val]);
    out[p] = iv;
  }
  return out;
}
function footageRanges(oldLines, newLines) {
  const A = footIntervals(oldLines), B = footIntervals(newLines);
  if (!A || !B) return null;
  const out = [];
  for (const p of Object.keys(A)) {
    const P = A[p], Q = B[p];
    let i = 0, j = 0, at = 0;
    while (i < P.length && j < Q.length) {
      const end = Math.min(P[i][1], Q[j][1]);
      if (P[i][2] !== Q[j][2] && end > at) out.push([at - FOOT_PAD, end + FOOT_PAD]);
      at = end;
      if (P[i][1] <= end) i++;
      if (Q[j][1] <= end) j++;
    }
  }
  return out;
}

// 檔名帶內容雜湊的素材（片尾圖 ending-427994710d.jpg、生成的圖）：內容換了檔名就換
const HASHED_NAME = /-[0-9a-f]{8,}\.\w+$/;

// 兩份內容差在哪。full 不是 null＝要整支重 render，字串是給人看的原因
// shift（094）：片長或底片的時間變了（剪掉一段、插入停頓、片尾加長）時，先把舊內容照時間對應表換算到新時間軸再比（lib/timemap.mjs）：
// 回傳多一個 map（舊片哪幾段畫面搬幾格還能用），ranges 是新時間軸上要重畫的範圍。shift: false＝照 092 以前，一律整支
export function diffStates(a, b, { shift = true } = {}) {
  const why = [];
  const full = (reason) => ({ full: reason, ranges: [], audio: true, why });
  if (!a || !b) return full('沒有上次輸出時的內容紀錄');
  if (a.v !== b.v || a.quality !== b.quality || a.fps !== b.fps || a.hf !== b.hf) return full('畫質、fps 或 HyperFrames 版本變了');
  // 094：新舊紀錄都有 norm（合成檔拿掉「在第幾秒」註解的雜湊）就用它比合成檔
  if (a.norm && b.norm) { a = { ...a, sigs: { ...a.sigs, ...a.norm } }; b = { ...b, sigs: { ...b.sigs, ...b.norm } }; }
  let A, B;
  try { A = parseIndex(a.index); B = parseIndex(b.index); } catch (e) { return full(`看不懂 index.html（${e.message}）`); }
  if (A.head !== B.head) return full('版式、主題或 <head> 變了');
  if (shift && (A.rootDur !== B.rootDur || footageOf(a.index) !== footageOf(b.index))) return diffShifted(a, b, A, B);
  if (A.rootDur !== B.rootDur) return full(`片長變了（${A.rootDur} → ${B.rootDur} 秒），後面的影格全部位移`);
  if (A.rootOpen !== B.rootOpen) return full('畫布設定變了');
  if (A.shell !== B.shell) return full('主時間軸的腳本變了');
  // 全域檔：kit、背景圖、音效、底片。錄影素材（assets/media）算在用到它的段落上
  const keys = new Set([...Object.keys(a.sigs || {}), ...Object.keys(b.sigs || {})]);
  const changedComps = [], changedMedia = [];
  let audioFiles = false;
  for (const k of keys) {
    if (a.sigs?.[k] === b.sigs?.[k]) continue;
    if (k === 'assets/media/index.json') continue;   // 094 build 的素材快取索引（哪個檔是照什麼設定轉的）：畫面不讀它；錄影段跨過新的剪點時它會跟著變
    if (k.startsWith('compositions/')) changedComps.push(k);
    else if (k.startsWith('assets/') && AUDIO_EXT.test(k)) audioFiles = true;  // 094 聲音檔（底樂照片長重做、換音效檔）：不影響畫面，聲音整條重混
    // 094 人物去背層（assets/matte/）也是：底片重做後去背檔會重做、換檔名，只影響用到它的那幾段（index.html 的 mattev-<段> 直接引用）
    else if (k.startsWith('assets/media/') || k.startsWith('assets/shots/') || k.startsWith('assets/matte/')) { if (a.sigs?.[k] != null && b.sigs?.[k] != null) changedMedia.push(k); }   // 新增、拿掉的檔：有用到的段一定也變了
    // 新畫的線稿：舊內容沒用到它。094 新加的素材、檔名帶內容雜湊（片尾換圖）也一樣：舊的 index.html 和字幕沒提到它，
    // 舊畫面就不可能用到它；用到它的元素、合成檔自己會被比出來（kit 裡引用的話 kit 的簽名會變 → 整支）
    else if (!(a.sigs?.[k] == null && (k.startsWith('illus-local/') || (k.startsWith('assets/') && HASHED_NAME.test(k) && !a.index.includes(k) && !(a.captions || '').includes(k))))) return full(`${k} 變了`);
  }
  const CA = classify(A, a.sigs), CB = classify(B, b.sigs);
  let badge = [];
  if (CA.rest !== CB.rest) {
    // 094：只有章節角標顯示的範圍不同 → 範圍變了的那幾秒（badgeRanges）；其他常駐元素、角標的字或樣式變了 → 整支
    badge = CA.chb && CB.chb && CA.rest.replace(CA.chb, () => '') === CB.rest.replace(CB.chb, () => '') ? badgeRanges(CA.chb, CB.chb) : null;
    if (!badge) return full('章節角標或其他常駐元素變了');
  }
  if (CA.footage !== CB.footage) return full('底片的時間變了');
  if (CA.capHost !== CB.capHost) return full('字幕的設定變了');
  // 改了的合成檔一定要對得到頂層的段落；對不到（巢狀合成）就不知道影響到哪裡
  const hostFiles = new Set([...CA.timed.values(), ...CB.timed.values()].flatMap((t) => t.files));
  const capFile = 'compositions/captions.html';
  for (const c of changedComps) if (c !== capFile && !hostFiles.has(c)) return full(`${c} 變了，但沒有對應的段落`);
  // 同名換了內容的素材：index.html 直接引用的算在那段（簽名有帶到），合成檔裡引用的不知道是哪一段
  const hostRefs = new Set([...CA.timed.values(), ...CB.timed.values()].flatMap((t) => t.refs));
  for (const k of changedMedia) if (!hostRefs.has(k)) return full(`${k} 換了內容，但沒有對應的段落`);
  const ranges = [];
  // 段落：內容或時間不同 → 舊時段＋新時段都算髒
  for (const id of new Set([...CA.timed.keys(), ...CB.timed.keys()])) {
    const x = CA.timed.get(id), y = CB.timed.get(id);
    if (x && y && x.sig === y.sig) continue;
    for (const e of [x, y]) if (e) addRange(ranges, e.start, e.end);
    why.push(`${id.replace(/^el-/, '')} ${x && y ? '改了' : x ? '刪了' : '新增'}`);
  }
  // 主時間軸：tween 差集（多重集合）
  const count = (list) => { const m = new Map(); for (const l of list) m.set(l, (m.get(l) || 0) + 1); return m; };
  const ca = count(A.tweens), cb = count(B.tweens);
  const changed = [];
  for (const [l, n] of ca) if ((cb.get(l) || 0) < n) changed.push([l, CA]);
  for (const [l, n] of cb) if ((ca.get(l) || 0) < n) changed.push([l, CB]);
  const badgeOld = changed.filter(([l, C]) => C === CA && badgeOnly(l)).map(([l]) => l), badgeNew = changed.filter(([l, C]) => C === CB && badgeOnly(l)).map(([l]) => l);
  if (badge.length || badgeOld.length || badgeNew.length) {
    const moved = badgeTweenRanges(badgeOld, badgeNew, B.tweens);
    if (!moved) return full('底片運鏡、章節角標或過黑的動畫變了');
    for (const r of [...badge, ...moved]) addRange(ranges, Math.max(0, r[0]), Math.min(B.rootDur, r[1]));
    why.push('章節角標的時間');
  }
  // 094 底片層的位移、縮放：新舊「哪段時間是什麼值」不一樣的地方才重畫
  if (changed.some(([l]) => footOnly(l))) {
    const moved = footageRanges(A.tweens, B.tweens);
    if (!moved) return full('底片運鏡、章節角標或過黑的動畫變了');
    for (const r of moved) addRange(ranges, Math.max(0, r[0]), Math.min(B.rootDur, r[1]));
    if (moved.length) why.push('底片位移或縮放的時間');
  }
  for (const [l, C] of changed) {
    if (badgeOnly(l) || footOnly(l)) continue;
    if (PERSISTENT.test(l)) return full('底片運鏡、章節角標或過黑的動畫變了');
    const ids = [...l.matchAll(/(?:#|getElementById\(')([\w-]+)/g)].map((m) => m[1]).filter((id) => !/^tx[ab]$/.test(id));
    const bandOnly = !ids.length && /#tx[ab]/.test(l);
    if (bandOnly || ids.every((id) => C.owner.has(id) || CA.owner.has(id) || CB.owner.has(id))) {
      const pos = /,\s*(-?[\d.]+)\);\s*$/.exec(l)?.[1], dur = /duration:\s*([\d.]+)/.exec(l)?.[1];
      if (/stagger|repeat/.test(l)) return full('動畫的時間讀不懂（stagger／repeat）');
      if (bandOnly) {
        if (pos == null) return full('轉場色帶的時間讀不懂');
        addRange(ranges, Number(pos), Number(pos) + Number(dur || 0));
      }
      for (const id of ids) for (const K of [CA, CB]) { const t = K.timed.get(K.owner.get(id)); if (t) addRange(ranges, t.start, t.end); }
    } else return full('動畫改到不認得的元素');
  }
  // 綁句表：段落的（包含 P.at 算好的秒數）、句子的（時間變了，有用到的段落也可能變）
  const ca2 = A.cues, cb2 = B.cues;
  if (JSON.stringify(ca2) !== JSON.stringify(cb2)) {
    const segsA = ca2?.segs || {}, segsB = cb2?.segs || {};
    for (const id of new Set([...Object.keys(segsA), ...Object.keys(segsB)])) {
      if (JSON.stringify(segsA[id]) === JSON.stringify(segsB[id])) continue;
      for (const s of [segsA[id], segsB[id]]) if (s) addRange(ranges, s.start, s.start + s.D);
      why.push(`${id} 綁句變了`);
    }
    const cuesA = ca2?.cues || {}, cuesB = cb2?.cues || {};
    for (const n of new Set([...Object.keys(cuesA), ...Object.keys(cuesB)])) {
      if (JSON.stringify(cuesA[n]) === JSON.stringify(cuesB[n])) continue;
      for (const c of [cuesA[n], cuesB[n]]) {
        if (!c) continue;
        addRange(ranges, c[0], c[1]);
        for (const segs of [segsA, segsB]) for (const s of Object.values(segs)) if (s.start < c[1] && s.start + s.D > c[0]) addRange(ranges, s.start, s.start + s.D);
      }
      why.push(`第 ${n} 句時間變了`);
    }
  }
  // 字幕：一則一則
  const capA = parseCaptions(a.captions), capB = parseCaptions(b.captions);
  if ((capA == null) !== (capB == null)) return full('字幕加上或拿掉了');
  if (capA && capB) {
    if (capA.shell !== capB.shell) return full('字幕的樣式或結構變了');
    for (const [k, it] of capA.keys) if (!capB.keys.has(k) && it.times.length) { addRange(ranges, Math.min(...it.times), Math.max(...it.times)); why.push(`字幕「${it.text.replace(/<[^>]+>/g, '').slice(0, 10)}」`); }
    for (const [k, it] of capB.keys) if (!capA.keys.has(k) && it.times.length) addRange(ranges, Math.min(...it.times), Math.max(...it.times));
  }
  const audio = CA.audios.join('\n') !== CB.audios.join('\n') || CA.footage !== CB.footage || audioFiles;
  if (audio) why.push('聲音（音效、底樂）');
  return { full: null, ranges: mergeRanges(ranges), audio, why, phase0: Array.isArray(a.phase) ? a.phase : [] };
}

// 片長或底片的時間變了：照底片算出時間對應表，舊內容換算過去再比一次（這次不再換算）。
// 跨過剪點、插入點的東西（remapIndex 的 broken）和新時間軸上沒有舊畫面的範圍（uncovered）一定重畫；聲音一律重混
const footageOf = (html) => /<div id="footage"[^>]*>[\s\S]*?<\/div>/.exec(html || '')?.[0].replace(/\s+data-track-index="\d+"/g, '').replace(/\s+/g, ' ') ?? '';
// 底片檔換了：照補錄台記的對應（lineage）從舊的 work/rough.mp4 一路接到新的；接不起來、調光設定也變了 → null（整支）
// roughFrom：直接給對應（{ sig: 舊的 assets/rough.mp4 簽名, map }）
function roughMapOf(a, b) {
  if (b.roughFrom && b.roughFrom.sig === a.sigs?.['assets/rough.mp4'] && Array.isArray(b.roughFrom.map)) return b.roughFrom.map;
  if (!a.roughSrc || !b.roughSrc || a.roughSrc === b.roughSrc || JSON.stringify(a.look ?? null) !== JSON.stringify(b.look ?? null)) return null;
  let cur = a.roughSrc, map = [{ r1: -1e9, r2: 1e9, d: 0 }];
  const list = Array.isArray(b.lineage) ? b.lineage : [], used = new Set();
  while (cur !== b.roughSrc) {
    const e = list.find((x) => x && x.from === cur && Array.isArray(x.map) && !used.has(x));
    if (!e) return null;
    used.add(e);
    const next = [];
    for (const p of map) for (const q of e.map) { const r1 = Math.max(p.r1, q.r1 - p.d), r2 = Math.min(p.r2, q.r2 - p.d); if (r2 > r1 + 1e-6) next.push({ r1, r2, d: p.d + q.d }); }
    map = next;
    cur = e.to;
  }
  return map.length ? map : null;
}
function diffShifted(a, b, A, B) {
  const full = (reason) => ({ full: reason, ranges: [], audio: true, why: [] });
  const moved = A.rootDur !== B.rootDur ? `片長變了（${A.rootDur} → ${B.rootDur} 秒）` : '底片的時間變了';
  const ROUGH = 'assets/rough.mp4';
  const roughMap = a.sigs?.[ROUGH] !== b.sigs?.[ROUGH] ? roughMapOf(a, b) : null;
  if (a.sigs?.[ROUGH] !== b.sigs?.[ROUGH] && !roughMap) return full(`${moved}，底片檔也重做過（沒有新舊對應的紀錄）`);
  const map = buildMap(a.index, b.index, { fps: b.fps || 30, roughMap, phase: Array.isArray(a.phase) ? a.phase : [] });
  if (map.full) return full(`${moved}，${map.full}`);
  let ri, rc;
  try { ri = remapIndex(a.index, map, b.index); rc = remapCaptions(a.captions, map, b.captions); } catch (e) { return full(`${moved}，舊內容換算不過去（${e.message}）`); }
  const d = diffStates({ ...a, index: ri.html, captions: rc.text, sigs: { ...a.sigs, [ROUGH]: b.sigs?.[ROUGH] } }, b, { shift: false });
  if (d.full) return full(`${moved}，而且${d.full}`);
  const moves = [...new Set(map.pieces.map((p) => r3(p.d)))].filter((x) => x !== 0);
  return { full: null, ranges: mergeRanges([...d.ranges, ...ri.broken, ...uncovered(map)]), audio: true, map,
    // 片長沒變、畫面也沒搬：只是底片的聲音切法不一樣（疊上去的補錄把原本那一句切成不出聲的一支）
    why: [!moves.length && A.rootDur === B.rootDur ? '底片的聲音（補錄疊上去；畫面沒變）' : `${moved.replace(/（.*）/, '')}${moves.length ? `（後面的畫面搬 ${moves.slice(0, 3).map((x) => `${x > 0 ? '+' : ''}${x}`).join('、')} 秒${moves.length > 3 ? '…' : ''}）` : ''}`, ...d.why] };
}

// ---------- 定稿（--review）重用 ----------

// 整支共用的雜湊（global）＋每段的雜湊（segs）：沒變的段不用重量、重截。寧可多重算：這段時間內看得到的一切
// （疊在上面的段、子母畫面、字幕、動畫、綁句、合成檔用到的素材與線稿、plan 那段、分鏡表那段）有一個變了就算變；kit、背景、底片、模板、plan 其他欄變了全部重來。看不懂回 null
// readComp(檔名)：合成檔的文字（找它引用的素材）
export function reviewHashes(state, items, { scenes = [], sheets = {}, extra = {}, readComp = () => '' } = {}) {
  let p, c, cap;
  try { p = parseIndex(state.index); c = classify(p, state.sigs); cap = parseCaptions(state.captions); } catch { return null; }
  const byOwner = new Map(), bands = [], persistent = [];
  for (const l of p.tweens) {
    const ids = [...l.matchAll(/(?:#|getElementById\(')([\w-]+)/g)].map((m) => m[1]).filter((id) => !/^tx[ab]$/.test(id));
    if (!ids.length) { if (/#tx[ab]/.test(l)) bands.push(l); else persistent.push(l); continue; }
    const owners = new Set(ids.map((id) => c.owner.get(id)));
    if (owners.has(undefined)) { persistent.push(l); continue; }
    for (const o of owners) { if (!byOwner.has(o)) byOwner.set(o, []); byOwner.get(o).push(l); }
  }
  const hosted = new Set([...c.timed.values()].flatMap((t) => t.files));
  const perSeg = (k) => hosted.has(k) || k === 'compositions/captions.html' || k.startsWith('assets/media/') || k.startsWith('assets/shots/') || k.startsWith('illus-local/');   // 字幕：殼算共用（cap.shell），一則一則算在那個時間的段
  const common = Object.entries(state.sigs || {}).filter(([k]) => !perSeg(k)).sort((x, y) => (x[0] < y[0] ? -1 : 1));   // 沒對應段落的合成檔算共用
  const usedBy = (f) => [...String(readComp(f)).matchAll(/(?:assets\/media|illus-local)\/[^"'\s)]+/g)].map((m) => `${m[0]}=${state.sigs?.[m[0]] ?? ''}`);
  const global = sha(JSON.stringify([state.hf, p.head, p.rootOpen, p.shell, c.rest, c.footage, c.capHost, cap?.shell ?? null, common, persistent, extra]));
  const segs = {};
  const sceneOf = new Map(scenes.map((x) => [x.id, x]));
  for (const it of items) {
    const o = it.out || it, s = Number(o.start), e = Number(o.end);
    const parts = [JSON.stringify(sceneOf.get(it.id) ?? null), JSON.stringify(it), JSON.stringify(sheets[it.id] ?? null), JSON.stringify(p.cues?.segs?.[it.id] ?? null)];
    const hit = (a, b) => a < e + 0.01 && b > s - 0.01;
    for (const [id, t] of c.timed) if (hit(t.start, t.end)) parts.push(id, t.sig, ...(byOwner.get(id) || []), ...t.files.flatMap(usedBy));
    for (const l of bands) { const pos = Number(/,\s*(-?[\d.]+)\);\s*$/.exec(l)?.[1]), dur = Number(/duration:\s*([\d.]+)/.exec(l)?.[1] || 0); if (!Number.isFinite(pos) || hit(pos, pos + dur)) parts.push(l); }
    if (cap) for (const [k, x] of cap.keys) if (x.times.length && hit(Math.min(...x.times), Math.max(...x.times))) parts.push(k);
    for (const [n, c2] of Object.entries(p.cues?.cues || {})) if (hit(c2[0], c2[1])) parts.push(n, String(c2));
    segs[it.id] = sha(parts.join('\n'));
  }
  return { global, segs };
}

// ---------- 時間窗 ----------

// keyframes：舊檔的關鍵影格（秒，由小到大，含 0）。回傳要重畫的 [a, b)：a、b 都落在關鍵影格（或片尾）
export function planWindows(ranges, keyframes, filmSec, { maxWindow = MAX_WINDOW_SEC } = {}) {
  const spans = [];
  const eps = 1e-6;
  for (const [a0, b0] of mergeRanges(ranges)) {
    const a = Math.max(0, a0), b = Math.min(filmSec, b0);
    if (b <= a) continue;
    let lo = 0, hi = filmSec;
    for (const k of keyframes) { if (k <= a + eps) lo = k; if (k >= b - eps) { hi = k; break; } }
    const last = spans[spans.length - 1];
    if (last && lo <= last[1] + eps) last[1] = Math.max(last[1], hi); else spans.push([lo, hi]);
  }
  const out = [];
  for (const [a, b] of spans) {
    let s = a;
    while (b - s > maxWindow + eps) {
      const cut = keyframes.filter((k) => k > s + eps && k <= s + maxWindow + eps).pop();
      if (cut == null) break;
      out.push([s, cut]);
      s = cut;
    }
    out.push([s, b]);
  }
  return out;
}

// ---------- 只留時間窗的 index.html ----------

const overlaps = (t, a, b, pad) => t[0] < b + pad && t[1] > a - pad;

// rough：{ file: 'assets/rough.mp4', offset: K }＝底片換成從 K 秒開始的節錄，data-media-start 要扣掉 K
// sound：剪輯台的分章預覽（092）要聽得到：窗內的 <audio> 留著、影片不靜音（render 的時間窗聲音另外做，全部拿掉）
export function pruneIndex(html, a, b, { pad = WINDOW_PAD, minRoot = MIN_ROOT_SEC, offset = 0, sound = false } = {}) {
  const p = parseIndex(html);
  const removed = new Set();
  const kept = [];
  for (const n of p.nodes) {
    const outer = html.slice(n.start, n.end);
    if (n.tag === 'audio') {
      const t = sound ? timeOf(outer) : null;
      if (t && overlaps(t, a, b, pad)) kept.push(outer); else if (sound && n.id) removed.add(n.id);   // render 的時間窗照舊（只拿掉元素）
      continue;
    }
    const t = n.id === 'chb' || n.id === 'el-captions' || n.id === 'footage' ? null : timeOf(outer);
    if (t && !overlaps(t, a, b, pad)) {
      // 錄影段的時間軸有 SceneMotion 綁元素（拿掉 DOM 會出錯）：留著元素，只拿掉影片（窗外本來就看不到）
      if (/\sclass="mlayer"/.test(n.open)) { kept.push(outer.replace(/<video\s[^>]*><\/video>\s*/g, '')); continue; }
      if (n.id) { removed.add(n.id); for (const id of idsIn(outer)) removed.add(id); }
      continue;
    }
    kept.push(n.id === 'footage' ? pruneFootage(outer, a, b, pad) : outer);
  }
  // 留下的影片一律靜音（聲音另外處理）
  let body = sound ? kept.join('\n') : kept.join('\n').replace(/\s+data-has-audio="true"/g, ' muted').replace(/\s+data-(?:volume|fade-in|fade-out)="[^"]*"/g, '');
  if (offset) body = shiftRoughMedia(body, offset);
  const lines = html.slice(p.scriptAt, html.indexOf('</script>', p.scriptAt)).split('\n');
  const script = [];
  for (const raw of lines) {
    const l = raw.trim();
    const m = /^tl\.(?:fromTo|to|set)\('([^']+)'/.exec(l);
    if (!m) { script.push(raw); continue; }
    const ids = m[1].split(',').map((x) => x.trim().replace(/^#/, ''));
    if (ids.every((id) => BAND.test(id))) {   // 色帶：窗外的不用
      const pos = Number(/,\s*(-?[\d.]+)\);\s*$/.exec(l)?.[1]), dur = Number(/duration:\s*([\d.]+)/.exec(l)?.[1] || 0);
      if (Number.isFinite(pos) && (pos > b + pad || pos + dur < a - pad)) continue;
      script.push(raw);
      continue;
    }
    if (ids.every((id) => removed.has(id))) continue;
    const left = ids.filter((id) => !removed.has(id));
    script.push(left.length === ids.length ? raw : raw.replace(m[1], left.map((id) => `#${id}`).join(', ')));
  }
  const rootOpen = p.rootOpen.replace(/(\sdata-duration=")[\d.]+"/, `$1${Math.max(p.rootDur, minRoot)}"`);
  const tail = script.join('\n').replace(/tl\.set\(\{\}, \{\}, [\d.]+\);(\s*window\.__timelines\['main'\])/, `tl.set({}, {}, ${Math.max(p.rootDur, minRoot)});$1`);
  const out = `${html.slice(0, p.rootStart)}${rootOpen}\n${body}\n</div>\n${tail}${html.slice(html.indexOf('</script>', p.scriptAt))}`;
  return { html: out, removed: removed.size, kept: kept.length };
}

// 補錄的變速段（data-playback-rate）：底片經過的秒數＝完成影片秒數 × 倍速
const rateOf = (tag) => { const r = Number(/\sdata-playback-rate="([\d.]+)"/.exec(tag)?.[1]); return r > 0 ? r : 1; };
// 底片切成只剩時間窗：抽影格只抽這段（<video> 可能有好幾支：有 edit.cuts 時）
function pruneFootage(outer, a, b, pad) {
  return outer.replace(/<video\s[^>]*><\/video>/g, (tag) => {
    const s = Number(/\sdata-start="([\d.]+)"/.exec(tag)?.[1]), d = Number(/\sdata-duration="([\d.]+)"/.exec(tag)?.[1]);
    const ms = Number(/\sdata-media-start="([\d.]+)"/.exec(tag)?.[1] ?? 0);
    const e = s + d;
    if (!(s < b + pad && e > a - pad)) return '';
    const ns = Math.max(s, a - pad), ne = Math.min(e, b + pad);
    let t = tag.replace(/\sdata-start="[\d.]+"/, ` data-start="${r3(ns)}"`).replace(/\sdata-duration="[\d.]+"/, ` data-duration="${r3(ne - ns)}"`);
    const nm = r3(ms + (ns - s) * rateOf(tag));
    t = /\sdata-media-start=/.test(t) ? t.replace(/\sdata-media-start="[\d.]+"/, ` data-media-start="${nm}"`) : t.replace(/\sdata-duration="[^"]*"/, (x) => `${x} data-media-start="${nm}"`);
    return t;
  });
}

const ROUGH_SRC = 'assets/rough.mp4';
// 換成節錄的底片：所有 rough.mp4 的 data-media-start 扣掉節錄的起點
function shiftRoughMedia(body, offset) {
  return body.replace(/<video\s[^>]*src="assets\/rough\.mp4"[^>]*>/g, (tag) => {
    const ms = Number(/\sdata-media-start="([\d.]+)"/.exec(tag)?.[1] ?? 0);
    // 不能四捨五入到毫秒：起點常常正好在影格邊界上，差 0.3 毫秒就抽到隔壁格
    const nm = +(ms - offset).toFixed(6);
    return /\sdata-media-start=/.test(tag) ? tag.replace(/\sdata-media-start="[\d.]+"/, ` data-media-start="${nm}"`) : tag.replace(/\ssrc="[^"]*"/, (x) => `${x} data-media-start="${nm}"`);
  });
}

// 精簡後的 index.html 用到底片的哪一段（秒）；沒用到回 null
export function roughSpan(html) {
  let lo = Infinity, hi = -Infinity;
  for (const m of html.matchAll(/<video\s[^>]*src="assets\/rough\.mp4"[^>]*>/g)) {
    const ms = Number(/\sdata-media-start="([\d.]+)"/.exec(m[0])?.[1] ?? 0), d = Number(/\sdata-duration="([\d.]+)"/.exec(m[0])?.[1] ?? 0);
    lo = Math.min(lo, ms);
    hi = Math.max(hi, ms + d * rateOf(m[0]));
  }
  return Number.isFinite(lo) ? [lo, hi] : null;
}

// ---------- 只有聲音的合成 ----------

const gcd = (x, y) => (y ? gcd(y, x % y) : x);
// 聲音會裁／補到 frames/fps：f＝30/gcd(N,30) 讓 frames/f 正好等於片長。放在 compositions/（和 test-clip 一樣），路徑前面加 ../
// 支援「底片（一支，或 edit.cuts 切成好幾支）＋<audio>」：底片的 <video> 換成同樣屬性的 <audio>（data-media-start、淡入淡出照留；
// 093 實測：切段底片當 <video> 和當 <audio> 混出來的聲音逐點相同）。錄影段帶聲音時回 null
export function audioOnlyHtml(html) {
  const p = parseIndex(html);
  const audios = [];
  const foots = [];
  let audible = 0;
  for (const n of p.nodes) {
    const outer = html.slice(n.start, n.end);
    if (n.tag === 'audio') { audios.push(outer); continue; }
    const vids = [...outer.matchAll(/<video\s[^>]*>/g)].map((m) => m[0]).filter((v) => /\sdata-has-audio="true"/.test(v) && !/\smuted\b/.test(v));
    if (!vids.length) continue;
    audible += vids.length;
    if (n.id === 'footage') foots.push(...vids);
  }
  if (audible === 0) return buildAudioHtml(audios, [], p.rootDur);
  if (audible !== foots.length) return null;   // 錄影段帶聲音
  // 095：底片分段調音量（edit.gains 寫的 data-volume）照樣能單獨做：直接混（audiomix）和 HyperFrames 的 <audio> 都認 data-volume。
  // 以前這裡回 null，長片就退回整支一次 render（EP2：4 小時 52 分後卡在最後一格）
  if (foots.some((v) => !/\ssrc="assets\/rough\.mp4"/.test(v))) return null;
  return buildAudioHtml(audios, foots, p.rootDur);
}

function buildAudioHtml(audios, foots, D) {
  const N = Math.round(D * 30);
  if (Math.abs(N / 30 - D) > 0.002) return null;
  const fps = 30 / gcd(N, 30);
  const rel = (tag) => tag.replace(/\ssrc="(?!\.\.\/)/, ' src="../');
  const footTag = foots.map((foot) => rel(foot.replace(/^<video/, '<audio').replace(/\s+data-has-audio="true"/, '').replace(/\s+playsinline/, '').replace(/\s*>$/, '>')).replace(/\s+/g, ' ') + '</audio>');
  const html = `<!doctype html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=16, height=16">
<script src="../kit/gsap.min.js"></script><style>body{margin:0;background:#000}#audio-root{position:relative;width:16px;height:16px;overflow:hidden;background:#000}</style></head>
<body>
<div id="audio-root" data-composition-id="inc-audio" data-start="0" data-duration="${D}" data-width="16" data-height="16" data-fps="${fps}">
${[...footTag, ...audios.map(rel)].join('\n')}
</div>
<script>(function(){window.__timelines=window.__timelines||{};const tl=gsap.timeline({paused:true});tl.set({}, {}, ${D});window.__timelines['inc-audio']=tl;})();</script>
</body></html>
`;
  return { html, fps, frames: Math.round(D * fps), dur: D, mix: mixTracks([...foots, ...audios]) };   // mix：能直接混的話每一軌的參數（lib/audiomix.mjs，094）
}

// 整條聲音做成 out（AAC）：能直接混就直接混（lib/audiomix.mjs；EP2 51 分鐘 54 秒），不認得的寫法或失敗才交給 HyperFrames
// （同一支 6–11 分鐘，還要截一張空白畫面）。AUTO_EDIT_AUDIO_MIX=hf 可以指定走 HyperFrames。回 { ok: true, direct, sec }｜{ ok: false, why }
export async function makeAudio({ audioPlan, hfDir, tmp, out, run, render, env = {}, title, check = () => {}, say = () => {} }) {
  if (audioPlan.mix && process.env.AUTO_EDIT_AUDIO_MIX !== 'hf') {
    // 長度照聲音合成的格數（frames/fps＝畫面的長度），和 HyperFrames 混的一樣長
    const m = await mixAudio({ tracks: audioPlan.mix, dur: audioPlan.frames / audioPlan.fps, baseDir: hfDir, tmp, out, run, check });
    if (m.ok) {
      // HyperFrames 混完會量壓好的聲音：true peak 超過 −1 dBTP 就再限幅一次。直接混的峰值沒超過＝和它的成品同一份聲音；超過（或量不到）就交給它
      if (m.peak <= TP_MAX) return { ok: true, direct: true, sec: m.sec, peak: m.peak, passes: m.passes };
      say(`直接混的聲音限幅 ${m.passes} 次之後峰值還有 ${m.peak} dBTP（超過 ${TP_MAX}）→ 改用 HyperFrames 混`);
    } else say(`直接混聲音沒成功（${m.why}），改用 HyperFrames 混`);
  }
  const audioFile = path.join(hfDir, AUDIO_COMP);
  fs.writeFileSync(audioFile, audioPlan.html);
  const am = path.join(tmp, 'audio.mp4');
  let r;
  try { r = await render(['render', '-c', AUDIO_COMP, '--sdr', '--fps', String(audioPlan.fps), '--quality', 'draft', '--workers', '1', '--output', am], { cwd: hfDir, env, title }); }
  finally { fs.rmSync(audioFile, { force: true }); }
  check();
  if (r.code !== 0 || !statOf(am)) return { ok: false, why: `聲音 render 失敗：${String(`${r.stderr || ''}\n${r.stdout || ''}`).split('\n').filter((l) => /error|fail/i.test(l) && !l.startsWith('@hf-diagnostic')).pop()?.trim().slice(0, 200) || `結束代碼 ${r.code}`}` };
  const c = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-i', am, '-map', '0:a:0', '-c', 'copy', out], {});
  if (c.code !== 0) return { ok: false, why: `抽聲音失敗：${String(c.stderr).slice(-200)}` };
  return { ok: true, direct: false };
}

// ---------- 接回去 ----------

async function probeJson(run, args, cwd) {
  const r = await run('ffprobe', ['-v', 'error', ...args, '-of', 'json'], { cwd });
  if (r.code !== 0) throw new Error(`ffprobe 失敗：${String(r.stderr).slice(-200)}`);
  return JSON.parse(r.stdout);
}

async function videoInfo(run, file) {
  const j = await probeJson(run, ['-select_streams', 'v:0', '-show_entries', 'stream=time_base,extradata_hash', '-show_data_hash', 'md5', file]);
  const s = j.streams?.[0];
  if (!s) throw new Error(`${path.basename(file)} 沒有影像`);
  const [n, d] = String(s.time_base).split('/').map(Number);
  return { num: n, den: d, tb: n / d, extra: s.extradata_hash ?? null };
}

// [{ pts, key }]（整數，單位 time_base）
export async function packetsOf(run, file) {
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts,flags', '-of', 'csv=p=0', file], {});
  if (r.code !== 0) throw new Error(`ffprobe 失敗：${String(r.stderr).slice(-200)}`);
  const out = [];
  for (const l of String(r.stdout).split('\n')) {
    const [pts, flags] = l.trim().split(',');
    if (pts && /^-?\d+$/.test(pts)) out.push({ pts: Number(pts), key: !!flags?.includes('K') });
  }
  return out;
}

export async function keyframesOf(run, file) {
  const info = await videoInfo(run, file);
  const pk = await packetsOf(run, file);
  return { info, frames: pk.length, keys: pk.filter((p) => p.key).map((p) => p.pts * info.tb) };
}

// n/fps 常常除不盡：outpoint 無條件捨去（關鍵影格本身不能算進前一段）、inpoint 無條件進位（seek 才會落在這個關鍵影格）
const upUs = (t, fps) => (Math.ceil(Math.round(t * fps) / fps * 1e6) / 1e6).toFixed(6);
const downUs = (t, fps) => (Math.floor(Math.round(t * fps) / fps * 1e6) / 1e6).toFixed(6);

// parts：[{ file, start, end }]（秒，都落在 base 的關鍵影格）。視訊 stream copy，聲音從 audio（沒給就是 base）stream copy
// runs（094，片長變了）：[{ from, to, n }]＝base 的第 [from, to) 格搬 n 格（from、to 都是 base 的關鍵影格）；parts 的秒數是新片的；frames＝新片總格數
export async function spliceFinal({ base, dest, parts, audio = null, run, fps = 30, tmp, runs = null, frames = null }) {
  const info = await videoInfo(run, base);
  const before = await packetsOf(run, base);
  const dur = before.length / fps;
  const want = Math.round(1 / info.tb);
  const fixed = [];
  let n = 0;
  for (const part of [...parts].sort((x, y) => x.start - y.start)) {
    const pi = await videoInfo(run, part.file);
    if (pi.extra !== info.extra) throw new Error(`片段的 SPS/PPS 和舊檔不同（${pi.extra} vs ${info.extra}）`);
    let f = part.file;
    if (Math.round(1 / pi.tb) !== want) {   // concat 不換算 time base：只改容器，不動畫面
      f = path.join(tmp, `ts-${n++}.mp4`);
      const r = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-i', part.file, '-map', '0:v:0', '-c', 'copy', '-video_track_timescale', String(want), f], {});
      if (r.code !== 0) throw new Error(`換 timescale 失敗：${String(r.stderr).slice(-200)}`);
    }
    fixed.push({ ...part, file: f });
  }
  const esc = (p) => path.resolve(p).split(path.sep).join('/').replace(/'/g, "'\\''");
  const lines = [];
  if (runs) {
    // 094：舊畫面搬到新的位置。照新片的格數排：每一格都要有人負責，中間不能有洞、不能重疊
    const segs = [...runs.map((r) => ({ at: r.from + r.n, to: r.to + r.n, r })), ...fixed.map((p) => ({ at: Math.round(p.start * fps), to: Math.round(p.end * fps), p }))].sort((x, y) => x.at - y.at);
    let at = 0;
    for (const s of segs) {
      if (s.at !== at) throw new Error(`排不起來：第 ${at} 格之後接的是第 ${s.at} 格`);
      if (s.p) lines.push(`file '${esc(s.p.file)}'`);
      else {
        lines.push(`file '${esc(base)}'`, `inpoint ${upUs(s.r.from / fps, fps)}`);
        if (s.r.to < before.length) lines.push(`outpoint ${downUs(s.r.to / fps, fps)}`);
      }
      at = s.to;
    }
    if (at !== frames) throw new Error(`排不起來：排到第 ${at} 格，應該 ${frames} 格`);
  } else {
    let cur = 0;
    for (const part of fixed) {
      if (part.start > cur + 1e-6) lines.push(`file '${esc(base)}'`, `inpoint ${upUs(cur, fps)}`, `outpoint ${downUs(part.start, fps)}`);
      lines.push(`file '${esc(part.file)}'`);
      cur = part.end;
    }
    if (cur < dur - 1e-6) lines.push(`file '${esc(base)}'`, `inpoint ${upUs(cur, fps)}`);
  }
  const wantFrames = runs ? frames : before.length;
  const list = path.join(tmp, 'concat.txt');
  fs.writeFileSync(list, `${lines.join('\n')}\n`);
  // -auto_convert 0：不然每個關鍵影格會被塞 SPS/PPS，沒改的封包就不再逐位元相同
  const r = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-f', 'concat', '-safe', '0', '-auto_convert', '0', '-i', list, '-i', audio || base, '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '1', '-c', 'copy', '-movflags', '+faststart', dest], {});
  if (r.code !== 0) throw new Error(`接回去失敗：${String(r.stderr).slice(-300)}`);
  const after = await packetsOf(run, dest);
  if (after.length !== wantFrames) throw new Error(`接好的總格數不對（${after.length}，應該 ${wantFrames}）`);
  const di = await videoInfo(run, dest);
  const step = (1 / fps) / di.tb;
  for (let i = 1; i < after.length; i++) {
    if (Math.abs(after[i].pts - after[i - 1].pts - step) > 1.5) throw new Error(`接好的時間戳在第 ${i} 格跳動`);
  }
  return { frames: after.length };
}

// ---------- 做 ----------

const COPY_SKIP = new Set(['assets', 'compositions', 'node_modules', 'index.html', 'plan.json', 'renders']);
export function linkOrCopy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }   // exFAT 等不支援硬連結
}
function linkTree(srcDir, dstDir, skip = () => false) {
  for (const f of listFiles(srcDir)) if (!skip(f)) linkOrCopy(path.join(srcDir, f), path.join(dstDir, f));
}

// html 用到的子合成（連子合成再用到的）：只帶這些。HyperFrames 會把整個專案資料夾搬進暫存（plan 有 2 GB 上限）、全部編譯：
// EP2 一段帶全部 468 個子合成，編譯要 28 秒
function usedComps(hfDir, html) {
  const seen = new Set(), todo = [html];
  while (todo.length) {
    for (const m of todo.pop().matchAll(/compositions\/[^"'\s)]+\.html/g)) {
      const rel = m[0];
      if (seen.has(rel) || NOT_IN_FINAL.test(rel)) continue;
      seen.add(rel);
      try { todo.push(fs.readFileSync(path.join(hfDir, rel), 'utf8')); } catch { /* 不存在：HyperFrames 自己會報 */ }
    }
  }
  return seen;
}
const AUDIO_EXT = /\.(?:wav|mp3|m4a|aac|ogg|flac|opus)$/i;

// 時間窗專案：kit、背景圖用硬連結；子合成、錄影素材、聲音檔只帶用到的（底樂一支 590 MB，聲音另外做時用不到）；底片換節錄
export function materializeWindow(hfDir, dir, html) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(hfDir)) {
    if (name.startsWith('.') || COPY_SKIP.has(name) || /^plan\.json/.test(name)) continue;
    const st = statOf(path.join(hfDir, name));
    if (st?.isDirectory()) linkTree(path.join(hfDir, name), path.join(dir, name)); else if (st) linkOrCopy(path.join(hfDir, name), path.join(dir, name));
  }
  fs.mkdirSync(path.join(dir, 'compositions'), { recursive: true });
  const texts = [html];
  for (const rel of usedComps(hfDir, html)) {
    if (!statOf(path.join(hfDir, rel))) continue;
    linkOrCopy(path.join(hfDir, rel), path.join(dir, rel));
    texts.push(fs.readFileSync(path.join(hfDir, rel), 'utf8'));
  }
  const used = new Set();
  for (const t of texts) for (const m of t.matchAll(/assets\/[^"'\s)]+/g)) used.add(m[0]);
  linkTree(path.join(hfDir, 'assets'), path.join(dir, 'assets'), (f) => f === 'rough.mp4' || f.startsWith('sfx/') || ((f.startsWith('media/') || AUDIO_EXT.test(f)) && !used.has(`assets/${f}`)));
  fs.writeFileSync(path.join(dir, 'index.html'), html);
}

// 底片節錄（stream copy，不重新編碼）：關鍵影格起算，畫面和原檔逐格相同；回傳節錄從原檔第幾秒開始
export async function excerptRough(run, src, dst, lo, hi) {
  const from = Math.max(0, lo - 3);
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', `${from}%${lo + 0.1}`, '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', src], {});
  let K = null;
  for (const l of String(r.stdout).split('\n')) { const [t, f] = l.trim().split(','); if (f?.includes('K') && Number(t) <= lo + 1e-6) K = Number(t); }
  if (K == null) return null;   // 找不到關鍵影格：不節錄
  const k = Math.round(K * 30) / 30;   // pts_time 只有 6 位小數；底片是 30fps，用精確的影格時間
  if (Math.abs(k - K) > 1e-3) return null;
  // -ss 無條件進位到微秒：剛好落在這個關鍵影格、它的時間算成 0。多一點（例：2 毫秒）這一格就變負的，被 edit list 丟掉，後面全部差一格；少一點會退到上一個關鍵影格。
  // 也不加 -avoid_negative_ts：底片有 B 格，加了第一格會從 0.067 秒開始
  const c = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-ss', (Math.ceil(k * 1e6) / 1e6).toFixed(6), '-i', src, '-t', String(hi - k + 1), '-map', '0:v:0', '-c', 'copy', '-movflags', '+faststart', dst], {});
  return c.code === 0 ? k : null;
}

// ---------- 搬舊畫面（094）----------

// 舊片的 GOP（關鍵影格到下一個關鍵影格）是搬得動的最小單位：整個 GOP 落在同一段時間對應裡、搬過去的位置沒有要重畫的東西，就 stream copy 過去；
// 新時間軸上其他的範圍重畫。ranges：新時間軸上要重畫的範圍（秒）；keys：舊片關鍵影格的秒數；oldFrames：舊片總格數
// 回傳 { runs: [{ from, to, n }]（舊片的格數 [from, to) 搬 n 格）, windows: [[a, b]…]（新時間軸，秒，落在整格上）, frames: 新片總格數 }
export function planShift(ranges, map, keys, oldFrames, { fps = 30, maxWindow = MAX_WINDOW_SEC, minWindow = 1 } = {}) {
  const frames = Math.ceil(map.newDur * fps - 1e-6);
  const K = [...new Set([0, ...keys.map((k) => Math.round(k * fps))])].filter((k) => k >= 0 && k < oldFrames).sort((x, y) => x - y);
  // 前後多算一格：沿用的畫面和內容最多差半格
  const dirty = mergeRanges(ranges).map(([a, b]) => [Math.floor(a * fps + 1e-6) - 1, Math.ceil(b * fps - 1e-6) + 1]);
  const isDirty = (x, y) => dirty.some(([a, b]) => x < b && y > a);
  // 接得起來、搬一樣多格的相鄰小段當成一段
  const spans = [];
  for (const p of map.pieces) {
    const f1 = Math.ceil(p.o1 * fps - 1e-4), f2 = Math.ceil(p.o2 * fps - 1e-4);
    const last = spans[spans.length - 1];
    if (last && last.n === p.n && f1 <= last.f2) last.f2 = Math.max(last.f2, f2); else spans.push({ f1, f2, n: p.n });
  }
  let gops = [];
  let cur = 0;
  for (let i = 0; i < K.length; i++) {
    const g1 = K[i], g2 = i + 1 < K.length ? K[i + 1] : oldFrames;
    const p = spans.find((q) => g1 >= q.f1 && g2 <= q.f2);
    if (!p) continue;
    const a = g1 + p.n, b = g2 + p.n;
    if (a < cur || b > frames || isDirty(a, b)) continue;
    gops.push({ from: g1, to: g2, n: p.n });
    cur = b;
  }
  // 太短的時間窗（不到 minWindow 秒）：把旁邊的 GOP 也拿來重畫
  const gapsOf = (list) => {
    const out = [];
    let c = 0;
    list.forEach((g, i) => { if (g.from + g.n > c) out.push({ a: c, b: g.from + g.n, next: i }); c = g.to + g.n; });
    if (c < frames) out.push({ a: c, b: frames, next: list.length });
    return out;
  };
  for (;;) {
    const small = gapsOf(gops).find((w) => w.b - w.a < minWindow * fps);
    if (!small || !gops.length) break;
    gops.splice(small.next < gops.length ? small.next : small.next - 1, 1);
  }
  const runs = [];
  for (const g of gops) {
    const last = runs[runs.length - 1];
    if (last && last.n === g.n && last.to === g.from) last.to = g.to; else runs.push({ ...g });
  }
  const windows = [];
  const step = Math.round(maxWindow * fps);
  for (const w of gapsOf(runs)) for (let s = w.a; s < w.b; s += step) windows.push([s / fps, Math.min(w.b, s + step) / fps]);
  return { runs, windows, frames };
}

// 同時跑幾個 render（094）：每個 render 自己開 Chrome（一個 render 再開 6 個分工截圖）。
// 實測 20 核心 64 GB（EP2，6 個 80 秒的區塊）：同時 3 個每秒 41.1 格、4 個 41.0 格、6 個 35.9 格（變慢，記憶體也幾乎用滿）——3 個就到頂。
// 一個 render 大約多用 10 GB 記憶體（3 個 30 GB）。所以除了核心數、總記憶體，還看「現在」剩多少：別的程式佔著記憶體時少跑幾個，不然會開始換頁、整台變慢。
// 環境變數 AUTO_EDIT_RENDER_PARALLEL 可以指定（1＝照舊一個一個跑；指定了就不看剩多少記憶體）
export const RENDER_GB_EACH = 10, RENDER_GB_KEEP = 4;
// → { n, usual（不看剩多少記憶體時的數字）, freeGb（沒在看＝null）, note（因為記憶體少跑時給使用者看的一句話，否則 ''） }
// freemem：現在可用的記憶體（位元組）。只在 Windows 自己量（os.freemem() 在 Windows 是「可用」；macOS 只算完全沒人用的那一點，會低估）；
// 傳了 totalmem（在問另一台機器該跑幾個）而沒傳 freemem 就不看
export function renderParallelPlan({ cpus = os.cpus().length, totalmem, freemem, platform = process.platform, env = process.env } = {}) {
  const forced = Number(env.AUTO_EDIT_RENDER_PARALLEL);
  if (Number.isInteger(forced) && forced >= 1) { const n = Math.min(forced, 6); return { n, usual: n, freeGb: null, note: '' }; }
  if (freemem === undefined) freemem = totalmem === undefined && platform === 'win32' ? os.freemem() : null;
  if (totalmem === undefined) totalmem = os.totalmem();
  const GB = 1024 ** 3;
  const usual = Math.max(1, Math.min(3, Math.floor(cpus / 6), Math.floor(totalmem / GB / 12)));
  if (freemem == null || !Number.isFinite(freemem)) return { n: usual, usual, freeGb: null, note: '' };
  const freeGb = freemem / GB;
  const n = Math.max(1, Math.min(usual, Math.floor((freeGb - RENDER_GB_KEEP) / RENDER_GB_EACH)));
  const note = n < usual ? `現在可用的記憶體只有 ${Math.round(freeGb)} GB（同時畫一個約用 ${RENDER_GB_EACH} GB），這次同時跑 ${n} 個、不是平常的 ${usual} 個；關掉佔記憶體的程式再輸出會比較快` : '';
  return { n, usual, freeGb, note };
}
export function renderParallel(o) { return renderParallelPlan(o).n; }
// 一次最多 n 個；有一個丟例外或回 stop 就不再開新的（已經在跑的等它跑完）
const keepPhase = (phase, windows) => {
  let out = (Array.isArray(phase) ? phase : []).map((p) => [...p]);
  for (const [a, b] of windows) out = out.flatMap(([x, y, e]) => (y <= a || x >= b ? [[x, y, e]] : [[x, Math.min(y, a), e], [Math.max(x, b), y, e]].filter(([p, q]) => q > p + 1e-6)));
  return out;
};
async function pool(n, jobs, each) {
  let next = 0, stop = null;
  const out = new Array(jobs.length);
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, jobs.length)) }, async () => {
    while (!stop && next < jobs.length) {
      const i = next++;
      try { out[i] = await each(jobs[i], i); if (out[i]?.stop) stop = out[i]; } catch (e) { stop = { error: e }; }
    }
  }));
  if (stop?.error) throw stop.error;
  return { out, stop };
}
// 同時跑的 render 不排隊（HyperFrames 預設同一個帳號一次一個）
export const SIDE_BY_SIDE = { HYPERFRAMES_RENDER_LOCK: 'off' };
// Windows：時間窗每次都先試 BeginFrame、失敗再整段退回截圖（EP2 每段白花 13–20 秒）：直接用截圖
const WINDOW_ENV = process.platform === 'win32' ? { PRODUCER_FORCE_SCREENSHOT: 'true' } : {};
// 095：上面那個環境變數在 HyperFrames 0.9.28 的時間窗模式不管用（resolveDistributedEngineConfig 固定 forceScreenshot: false），
// 每個時間窗還是先開一輪瀏覽器試 BeginFrame、失敗再整段退回截圖（EP2 的輸出 log：54 次、共 374 秒）。
// 它編譯時看到主合成的 inline script 裡有 requestAnimationFrame( 就一開始選截圖模式——放一行不會執行的。
// 實測同一個時間窗有沒有這一行畫出來逐格相同（PSNR inf），30 秒的窗 45 → 42.5 秒。只在 Windows 加；AUTO_EDIT_CAPTURE_HINT=off 關掉
export function screenshotHint(html, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32' || env.AUTO_EDIT_CAPTURE_HINT === 'off') return html;
  const at = html.lastIndexOf('</body>');
  return at < 0 ? html : `${html.slice(0, at)}<script>if (false) requestAnimationFrame(function () {});</script>\n${html.slice(at)}`;
}

// 一個時間窗：精簡的專案（只留這段的元素、底片節錄）→ render → 回傳 { file }｜{ error }
async function renderWindow({ hfDir, srcHtml, a, b, tmp, tag, out, run, render, env, quality, fps, title, onPercent, windowOf = (x, y, offset) => pruneIndex(srcHtml, x, y, { offset }).html }) {
  const pruned0 = windowOf(a, b, 0);
  const span = roughSpan(pruned0);
  const jobTmp = path.join(tmp, `t-${tag}`);
  const dir = path.join(jobTmp, 'w');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const K = span ? await excerptRough(run, path.join(hfDir, ROUGH_SRC), path.join(dir, ROUGH_SRC), span[0], span[1]) : null;
  if (span && K == null) linkOrCopy(path.join(hfDir, ROUGH_SRC), path.join(dir, ROUGH_SRC));
  materializeWindow(hfDir, dir, screenshotHint(K != null ? windowOf(a, b, K) : pruned0));
  const tmpEnv = process.platform === 'win32' ? { TEMP: jobTmp, TMP: jobTmp } : { TMPDIR: jobTmp };
  const r = await render(['render', '--sdr', '--fps', String(fps), '--quality', quality, '--start', String(a), '--end', String(b), '--keyframe-interval', String(KEYFRAME_SEC), '--output', out], { cwd: dir, env: { ...WINDOW_ENV, ...env, ...tmpEnv }, title, onPercent });
  rmQuiet(jobTmp);   // 092：Windows 上 render 剛結束刪不掉（EPERM）不能讓整個輸出失敗
  return r;
}

// o：hfDir、base（舊檔）、diff（diffStates 的結果）、dest（成品）、run、render(args, { cwd, env, title })、say、onPercent、isCanceled、env、quality、fps、parallel（同時跑幾個 render）
// 做不到（改動太多、畫面參數對不上）回 { full: 原因 }；例外也當成 full。取消丟 { canceled: true }
// diff.map（094：片長變了）時舊畫面照對應表搬到新的位置；回傳多一個 phase（沿用的畫面和內容差不到半格的範圍，存進內容紀錄，下次再搬時算進去）
export async function renderIncremental(o) {
  const { hfDir, base, diff, dest, run, render, say = () => {}, onPercent = () => {}, isCanceled = () => false, env = {}, quality = 'looks', fps = 30, parallelPlan = renderParallelPlan(), parallel = parallelPlan.n } = o;
  const t0 = Date.now();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-render-inc-'));
  // 取消時 killTree 會照 owner.json 清掉（lib/deliver.mjs removeRenderTemp）
  fs.writeFileSync(path.join(tmp, 'owner.json'), JSON.stringify({ pid: process.pid }));
  const canceledCheck = () => { if (isCanceled()) throw Object.assign(new Error('已取消'), { canceled: true }); };
  const audioFile = path.join(hfDir, AUDIO_COMP);
  try {
    const kf = await keyframesOf(run, base);
    const indexHtml = fs.readFileSync(path.join(hfDir, 'index.html'), 'utf8');
    const film = parseIndex(indexHtml).rootDur;
    const map = diff.map || null;
    const oldFilm = map ? map.oldDur : film;
    if (kf.frames !== Math.ceil(oldFilm * fps - 1e-6)) return { full: `舊檔 ${kf.frames} 格，和片長 ${oldFilm} 秒對不上` };
    const shift = map ? planShift(diff.ranges, map, kf.keys, kf.frames, { fps }) : null;
    const windows = shift ? shift.windows : planWindows(diff.ranges, kf.keys, kf.frames / fps);
    const newSec = shift ? shift.frames / fps : kf.frames / fps;
    const dirtySec = windows.reduce((s, [a, b]) => s + b - a, 0);
    if (dirtySec > newSec * MAX_DIRTY_SHARE) return { full: `改到 ${Math.round(dirtySec)} 秒，超過片長四成` };
    const audioPlan = diff.audio ? audioOnlyHtml(indexHtml) : null;
    if (diff.audio && !audioPlan) return { full: '這支片子有錄影帶聲音，聲音要整支重混' };
    const side = Math.max(1, Math.min(parallel, windows.length + (audioPlan ? 1 : 0)));
    say(`${windows.length ? `只重畫改到的 ${dirtySec.toFixed(1)} 秒（${windows.length} 段${side > 1 ? `，同時跑 ${side} 個` : ''}）${diff.audio ? '＋重混聲音' : ''}` : '畫面不用重畫，只重混聲音'}${shift ? `，其他 ${(newSec - dirtySec).toFixed(1)} 秒的畫面照搬` : ''}：${diff.why.slice(0, 4).join('、')}${diff.why.length > 4 ? '…' : ''}`);
    if (o.parallel === undefined && parallelPlan.note && windows.length + (audioPlan ? 1 : 0) > parallel) say(parallelPlan.note);
    const sideEnv = side > 1 ? SIDE_BY_SIDE : {};
    let doneSec = 0;
    const jobs = windows.map(([a, b], i) => ({ kind: 'window', a, b, i }));
    if (audioPlan) jobs.unshift({ kind: 'audio' });   // 聲音排第一個、和畫面一起跑（EP2：聲音整條要 11 分鐘，排最後就要多等這麼久）
    let audio = null;
    const { out, stop } = await pool(side, jobs, async (job) => {
      canceledCheck();
      if (job.kind === 'audio') {
        const file = path.join(tmp, 'audio.m4a');
        const m = await makeAudio({ audioPlan, hfDir, tmp, out: file, run, render, env: { ...env, ...sideEnv }, title: '重混聲音', check: canceledCheck, say });
        canceledCheck();
        if (!m.ok) return { stop: true, full: /^抽聲音/.test(m.why) ? '抽聲音失敗' : '重混聲音失敗' };
        audio = file;
        return {};
      }
      const { a, b, i } = job;
      const part = path.join(tmp, `part${i}.mp4`);
      const r = await renderWindow({ hfDir, srcHtml: indexHtml, a, b, tmp, tag: `w${i}`, out: part, run, render, env: { ...env, ...sideEnv }, quality, fps, title: `只重畫 ${r3(a)}–${r3(b)} 秒` });
      canceledCheck();
      if (r.code !== 0 || !statOf(part)) return { stop: true, full: `時間窗 render 失敗：${String(r.stderr || r.stdout).split('\n').filter((l) => /error|fail/i.test(l)).pop()?.slice(0, 160) || `結束代碼 ${r.code}`}` };
      const pk = await packetsOf(run, part);
      const wantFrames = Math.round((b - a) * fps);
      if (pk.length !== wantFrames) return { stop: true, full: `時間窗 ${pk.length} 格，應該 ${wantFrames} 格` };
      doneSec += b - a;
      onPercent(Math.round(90 * doneSec / Math.max(dirtySec, 1e-3)));
      return { part: { file: part, start: a, end: b } };
    });
    if (stop) return { full: stop.full };
    const parts = out.map((x) => x?.part).filter(Boolean);
    onPercent(95);
    canceledCheck();
    if (shift) await spliceFinal({ base, dest, parts, audio, run, fps, tmp, runs: shift.runs, frames: shift.frames });
    else if (parts.length) await spliceFinal({ base, dest, parts, audio, run, fps, tmp });
    else {   // 只改聲音
      const r = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-i', base, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '0', '-c', 'copy', '-movflags', '+faststart', dest], {});
      if (r.code !== 0) throw new Error(`換聲音失敗：${String(r.stderr).slice(-200)}`);
    }
    // 半格誤差表：搬過的照對應表算；沒搬的（片長沒變）舊的照留，重畫的範圍拿掉
    const phase = shift ? carryPhase(map, shift.runs, fps) : keepPhase(diff.phase0, windows);
    return { ok: true, seconds: Math.round((Date.now() - t0) / 1000), dirtySec: r3(dirtySec), windows, phase, ...(shift ? { reusedSec: r3(newSec - dirtySec) } : {}) };
  } catch (e) {
    if (e.canceled) throw e;
    return { full: e.message };
  } finally {
    fs.rmSync(audioFile, { force: true });
    rmQuiet(tmp);
  }
}

// ---------- 分段輸出（092）----------

export const CHUNK_SEC = 120;        // 一段的長度：和 MAX_WINDOW_SEC 一樣（時間窗專案的影格暫存有 2 GB 上限）
export const CHUNK_MIN_FILM = 600;   // 片長超過這麼久才分段（短片一次 render 比較快：每段要多花半分鐘開 Chrome、量速度）
export const CHUNK_TAIL_MERGE = 20;  // 最後一段不到這麼久（段長短於 80 秒時是段長的四分之一）就併進前一段
const MANIFEST = 'manifest.json';
export const MIN_SPLIT_SEC = 4;             // 太大的段切一半；切到不到 8 秒就不再切（回報失敗）
// Windows：render 剛結束時 Chrome 還抓著檔案，刪暫存會丟 EPERM。刪不掉就算了（系統暫存，下一次 render 會掃 hf-render-*）
export const rmQuiet = (p) => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 留著 */ } };

// 時間窗都落在整秒（CHUNK_SEC 的倍數），最後一段到片尾
export function planChunks(filmSec, { chunkSec = CHUNK_SEC, tailMerge = Math.min(CHUNK_TAIL_MERGE, chunkSec / 4) } = {}) {
  const out = [];
  for (let a = 0; a < filmSec - 1e-6; a += chunkSec) out.push([a, Math.min(filmSec, a + chunkSec)]);
  if (out.length > 1 && out[out.length - 1][1] - out[out.length - 1][0] < tailMerge) { const last = out.pop(); out[out.length - 1][1] = last[1]; }
  return out;
}

// 剪映主軌（compositions/capcut-main.html）：只有底片（和子母畫面的靜音複本）＋<audio>＋推近。
// 分段時搬到根目錄當時間窗專案的 index.html（../ 拿掉），底片只留那一段；聲音照 index.html 的做法另外整條做
const rebaseComp = (html) => html.replace(/(\s(?:src|href)="|url\(["']?)\.\.\//g, '$1');
export function compSource(html) {
  const root = /<[a-z]+\s[^>]*data-composition-id="[^"]*"[^>]*>/.exec(html)?.[0] || '';
  const film = Number(/\sdata-duration="([\d.]+)"/.exec(root)?.[1]);
  if (!(film > 0)) return { full: '讀不到片長' };
  const vids = [...html.matchAll(/<video\s[^>]*>/g)].map((m) => m[0]);
  if (vids.some((v) => !/\ssrc="\.\.\/assets\/rough\.mp4"/.test(v))) return { full: '合成裡有底片以外的影片' };
  const audible = vids.filter((v) => /\sdata-has-audio="true"/.test(v) && !/\smuted\b/.test(v));
  const audios = [...html.matchAll(/<audio\s[^>]*>[\s\S]*?<\/audio>/g)].map((m) => m[0]);
  if (audible.length > 1) return { full: '底片切段（好幾支帶聲音的底片），聲音不能單獨做' };
  let foot = audible[0] || null;
  if (foot) {
    const num = (k) => Number(new RegExp(`\\sdata-${k}="([\\d.]+)"`).exec(foot)?.[1] ?? 0);
    if (/\sdata-(?:volume|fade-in|fade-out)=/.test(foot) || num('media-start') !== 0 || num('start') !== 0) return { full: '底片的聲音有調整，聲音不能單獨做' };
    foot = foot.replace(/\s+data-media-start="[\d.]+"/, '');
  }
  const audio = buildAudioHtml(audios, foot ? [foot] : [], film);
  return audio ? { film, audio } : { full: '片長不是整格，聲音不能單獨做' };
}
// 時間窗：聲音拿掉（另外做）、底片只留 a–b（前後多 pad 秒）；offset＝節錄的起點
export function compWindow(html, a, b, { pad = WINDOW_PAD, offset = 0 } = {}) {
  let out = pruneFootage(rebaseComp(html).replace(/<audio\s[^>]*>[\s\S]*?<\/audio>\s*/g, ''), a, b, pad)
    .replace(/\s+data-has-audio="true"/g, ' muted').replace(/\s+data-(?:volume|fade-in|fade-out)="[^"]*"/g, '');
  if (offset) out = shiftRoughMedia(out, offset);
  return out;
}

const readManifest = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')); } catch { return null; } };
const writeManifest = (dir, m) => { fs.writeFileSync(path.join(dir, `${MANIFEST}.tmp`), JSON.stringify(m, null, 2) + '\n'); fs.renameSync(path.join(dir, `${MANIFEST}.tmp`), path.join(dir, MANIFEST)); };

// 分段做好的片段接成一支：視訊 stream copy（全部同一組 SPS/PPS、同一個 time base），聲音從 audio stream copy；接好驗總格數與時間戳
export async function concatParts({ parts, audio, dest, run, fps = 30, tmp, frames }) {
  // 每一段問一次時間基準和 SPS/PPS：同時問 8 個（EP2 39 段一個一個問要 3.6 秒）
  const infos = (await pool(8, parts, (f) => videoInfo(run, f))).out;
  const first = infos[0];
  const want = Math.round(1 / first.tb);
  const fixed = [];
  for (let i = 0; i < parts.length; i++) {
    const pi = infos[i];
    if (pi.extra !== first.extra) throw new Error(`第 ${i + 1} 段的 SPS/PPS 和第 1 段不同（${pi.extra} vs ${first.extra}）`);
    let f = parts[i];
    if (Math.round(1 / pi.tb) !== want) {
      f = path.join(tmp, `ts-${i}.mp4`);
      const r = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-i', parts[i], '-map', '0:v:0', '-c', 'copy', '-video_track_timescale', String(want), f], {});
      if (r.code !== 0) throw new Error(`換 timescale 失敗：${String(r.stderr).slice(-200)}`);
    }
    fixed.push(f);
  }
  const esc = (p) => path.resolve(p).split(path.sep).join('/').replace(/'/g, "'\\''");
  const list = path.join(tmp, 'concat.txt');
  fs.writeFileSync(list, `${fixed.map((f) => `file '${esc(f)}'`).join('\n')}\n`);
  const r = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-f', 'concat', '-safe', '0', '-auto_convert', '0', '-i', list, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '1', '-c', 'copy', '-movflags', '+faststart', dest], {});
  if (r.code !== 0) throw new Error(`接起來失敗：${String(r.stderr).slice(-300)}`);
  const after = await packetsOf(run, dest);
  if (frames != null && after.length !== frames) throw new Error(`接好的總格數不對（${after.length}，應該 ${frames}）`);
  const di = await videoInfo(run, dest);
  const step = (1 / fps) / di.tb;
  const pts = after.map((p) => p.pts).sort((x, y) => x - y);   // 有 B 格：封包順序不是顯示順序
  for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i] - pts[i - 1] - step) > 1.5) throw new Error(`接好的時間戳在第 ${i} 格跳動`);
  return { frames: after.length };
}

// o：hfDir、dest、run、render(args, { cwd, env, title, onPercent })、say、onPercent、isCanceled、env、quality、fps、
//    cacheDir（做好的段存這裡，例 work/render-parts）、key（內容指紋：指紋不同的舊段不用、會清掉）、chunkSec、retries（同一段失敗自動再試幾次）、
//    comp（不是 index.html，是只有底片＋聲音的合成，例 compositions/capcut-main.html：剪映主軌）
// 回傳 { ok:true, seconds, chunks, reused }；某一段試過還是失敗回 { failed: 訊息, done: 做好幾段, total }（做好的段留著，再跑一次接著做）；
// 這支片子不能分段（聲音不能單獨做）回 { full: 原因 }。取消丟 { canceled: true }
export async function renderChunked(o) {
  const { hfDir, dest, run, render, say = () => {}, onPercent = () => {}, isCanceled = () => false, env = {}, quality = 'looks', fps = 30, cacheDir, key, chunkSec = CHUNK_SEC, retries = 1, comp = null, parallelPlan = renderParallelPlan(), parallel = parallelPlan.n } = o;
  const t0 = Date.now();
  const canceledCheck = () => { if (isCanceled()) throw Object.assign(new Error('已取消'), { canceled: true }); };
  const srcHtml = fs.readFileSync(path.join(hfDir, comp || 'index.html'), 'utf8');
  const cs = comp ? compSource(srcHtml) : null;
  if (cs?.full) return { full: cs.full };
  const film = comp ? cs.film : parseIndex(srcHtml).rootDur;
  if (!(film > 0)) return { full: '讀不到片長' };
  const frames = Math.ceil(film * fps - 1e-6);
  const audioPlan = comp ? cs.audio : audioOnlyHtml(srcHtml);
  if (!audioPlan) return { full: '這支片子有錄影帶聲音或底片切段，聲音不能單獨做' };
  const windowOf = (a, b, offset = 0) => (comp ? compWindow(srcHtml, a, b, { offset }) : pruneIndex(srcHtml, a, b, { offset }).html);
  const chunks = planChunks(film, { chunkSec });
  // 做好的段：同一個指紋才用；別的指紋的舊段清掉（一段 1080p 約 100–300 MB）
  fs.mkdirSync(cacheDir, { recursive: true });
  for (const name of fs.readdirSync(cacheDir)) if (name !== key) rmQuiet(path.join(cacheDir, name));
  const dir = path.join(cacheDir, key);
  fs.mkdirSync(dir, { recursive: true });
  let man = readManifest(dir);
  // 版面：照 planChunks；太大的段切過一半也算（切開的記在 manifest，再跑一次照切過的做）
  const refines = (cs) => {
    if (!cs?.length || cs[0].a !== 0 || Math.abs(cs[cs.length - 1].b - film) > 1e-9) return false;
    for (let k = 1; k < cs.length; k++) if (Math.abs(cs[k].a - cs[k - 1].b) > 1e-9) return false;
    const starts = new Set(cs.map((c) => c.a));
    return chunks.every(([a]) => starts.has(a));
  };
  const sameLayout = man && man.fps === fps && man.quality === quality && man.frames === frames && refines(man.chunks);
  if (!sameLayout) man = { v: 1, fps, quality, frames, chunks: chunks.map(([a, b]) => ({ a, b, file: null, size: null })), audio: null };
  const okFile = (rec) => rec?.file && statOf(path.join(dir, rec.file))?.size === rec.size;
  const doneFrames = () => man.chunks.reduce((n, c) => n + (okFile(c) ? Math.round((c.b - c.a) * fps) : 0), 0);
  const reused = man.chunks.filter(okFile).length;
  const todo = man.chunks.filter((c) => !okFile(c)).length + (okFile(man.audio) ? 0 : 1);
  const side = Math.max(1, Math.min(parallel, todo));
  say(`分段輸出：${man.chunks.length} 段，每段 ${chunkSec >= 60 ? `${r3(chunkSec / 60)} 分鐘` : `${chunkSec} 秒`}${side > 1 ? `，同時跑 ${side} 段` : ''}${reused ? `；上次做好的 ${reused} 段直接用` : ''}`);
  if (o.parallel === undefined && parallelPlan.note && todo > parallel) say(parallelPlan.note);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-render-chunk-'));
  fs.writeFileSync(path.join(tmp, 'owner.json'), JSON.stringify({ pid: process.pid }));
  const sideEnv = side > 1 ? SIDE_BY_SIDE : {};
  try {
    // 094：同時跑 side 段（每段自己的 Chrome、自己的暫存）；聲音排第一個、和畫面一起跑。有一段試過還是失敗就不再開新的，已經在跑的等它跑完（做好的都留著）
    const AUDIO = { audio: true };
    const undone = man.chunks.filter((c) => !okFile(c)), au = okFile(man.audio) ? [] : [AUDIO];
    const queue = side > 1 ? [...au, ...undone] : [...undone, ...au];   // 一次一個時聲音照舊排最後（前面的段失敗就不用白做）
    const flying = new Map();   // 正在跑的段 → 做了幾格
    const tick = () => onPercent(Math.min(94, Math.round(95 * (doneFrames() + [...flying.values()].reduce((x, y) => x + y, 0)) / frames)));
    let failed = null, nth = 0;
    const doAudio = async () => {
      const m = await makeAudio({ audioPlan, hfDir, tmp, out: path.join(dir, 'audio.m4a'), run, render, env: { ...env, ...sideEnv }, title: '整條聲音', check: canceledCheck, say });
      canceledCheck();
      if (!m.ok) return m.why;
      man.audio ={ file: 'audio.m4a', size: statOf(path.join(dir, 'audio.m4a')).size };
      writeManifest(dir, man);
      return null;
    };
    const doChunk = async (rec) => {
      const { a, b } = rec;
      const want = Math.round((b - a) * fps);
      const label = () => `第 ${man.chunks.indexOf(rec) + 1} 段`;
      let lastErr = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        canceledCheck();
        const name = `part-${String(Math.round(a * 1000)).padStart(9, '0')}.mp4`, part = path.join(dir, name), partTmp = path.join(dir, `${name}.tmp.mp4`);
        fs.rmSync(partTmp, { force: true });
        flying.set(rec, 0);
        const r = await renderWindow({
          hfDir, a, b, tmp, tag: `c${++nth}`, out: partTmp, run, render, env: { ...env, ...sideEnv }, quality, fps, windowOf,
          title: `第 ${man.chunks.indexOf(rec) + 1}/${man.chunks.length} 段 ${r3(a)}–${r3(b)} 秒${attempt ? '（再試一次）' : ''}`,
          onPercent: (p) => { flying.set(rec, want * Math.min(p, 100) / 100); tick(); },
        });
        flying.delete(rec);
        canceledCheck();
        if (r.code !== 0 || !statOf(partTmp)) {
          fs.rmSync(partTmp, { force: true });
          const out = `${r.stderr || ''}\n${r.stdout || ''}`;
          // 這一段的影片太多（每支影片都要抽影格）：HyperFrames 的暫存超過 2 GB。切成兩半再做，不算一次失敗
          if (/PLAN_TOO_LARGE/.test(out) && b - a >= 2 * MIN_SPLIT_SEC) {
            const m = a + Math.floor((b - a) / 2);
            const halves = [{ a, b: m, file: null, size: null }, { a: m, b, file: null, size: null }];
            say(`${label()}（${r3(a)}–${r3(b)} 秒）的影片太多（HyperFrames 暫存超過 2 GB），切成兩段：${r3(a)}–${r3(m)}、${r3(m)}–${r3(b)} 秒`);
            man.chunks.splice(man.chunks.indexOf(rec), 1, ...halves);
            writeManifest(dir, man);
            queue.unshift(...halves);
            return null;
          }
          const lines = out.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('@hf-diagnostic'));
          lastErr = `${label()}（${r3(a)}–${r3(b)} 秒）render 失敗：${(lines.find((l) => /PLAN_TOO_LARGE|stalled|\[Render\]|Error:/.test(l)) || lines.filter((l) => /error|fail/i.test(l)).pop() || `結束代碼 ${r.code}`).slice(0, 240)}`;
          continue;
        }
        const pk = await packetsOf(run, partTmp);
        if (pk.length !== want) { lastErr = `${label()} ${pk.length} 格，應該 ${want} 格`; fs.rmSync(partTmp, { force: true }); continue; }
        fs.renameSync(partTmp, part);
        Object.assign(rec, { file: name, size: statOf(part).size });
        writeManifest(dir, man);
        tick();
        return null;
      }
      return lastErr;
    };
    let crashed = null;
    await Promise.all(Array.from({ length: side }, async () => {
      while (!failed && !crashed && queue.length) {
        const job = queue.shift();
        try { const err = job === AUDIO ? await doAudio() : await doChunk(job); if (err) failed = failed || err; } catch (e) { crashed = crashed || e; }
      }
    }));
    if (crashed) throw crashed;
    if (failed) return { failed, done: man.chunks.filter(okFile).length, total: man.chunks.length };
    onPercent(96);
    canceledCheck();
    await concatParts({ parts: man.chunks.map((c) => path.join(dir, c.file)), audio: path.join(dir, man.audio.file), dest, run, fps, tmp, frames });
    // 接好了：段落用不到了（下次內容不同指紋也不同）
    rmQuiet(dir);
    onPercent(99);
    return { ok: true, seconds: Math.round((Date.now() - t0) / 1000), chunks: man.chunks.length, reused };
  } finally {
    rmQuiet(tmp);
  }
}

// ---------- 分章預覽（092）----------

export const PREVIEW_MAX_SEC = 720;    // 剪輯台的完成影片預覽一次最多載入 12 分鐘
export const PREVIEW_MIN_FILM = 900;   // 片長超過 15 分鐘才分章（短片整支載入就很快）

// 剪輯台完成影片預覽的分章：章節卡（*-chapter.html）的起點切開，相鄰的章併到不超過 maxSec；一章太長就在段落起點切成差不多長的幾份。
// 回傳 [{ a, b }]（秒，完成影片時間，接起來蓋滿整支）；片長不到 minFilm 回 []（整支載入）
export function previewWindows(html, { maxSec = PREVIEW_MAX_SEC, minFilm = PREVIEW_MIN_FILM } = {}) {
  const p = parseIndex(html);
  const film = p.rootDur;
  if (!(film > minFilm)) return [];
  const startOf = (open) => Number(/\sdata-start="(-?[\d.]+)"/.exec(open)?.[1]);
  const chapters = [], segs = [];
  for (const n of p.nodes) {
    const s = startOf(n.open);
    if (!Number.isFinite(s) || s <= 0 || s >= film) continue;
    if (/\sdata-composition-src="[^"]*chapter\.html"/.test(n.open)) chapters.push(s);
    else if (n.id?.startsWith('el-') && n.id !== 'el-captions') segs.push(s);
  }
  const cuts = [...new Set([0, ...chapters, film])].sort((x, y) => x - y);
  const seg = [...new Set(segs)].sort((x, y) => x - y);
  // 一章太長：切成 k 份，每個切點挑最接近理想位置的段落起點（離理想位置太遠就直接切在理想位置）
  const spans = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1], k = Math.ceil((b - a) / maxSec - 1e-9);
    let s = a;
    for (let j = 1; j < k; j++) {
      const ideal = a + ((b - a) * j) / k;
      const near = seg.filter((x) => x > s + 60 && x < b - 60 && x - s <= maxSec && Math.abs(x - ideal) <= 90).sort((x, y) => Math.abs(x - ideal) - Math.abs(y - ideal))[0];
      const c = near ?? Math.min(ideal, s + maxSec);
      spans.push([s, c]);
      s = c;
    }
    spans.push([s, b]);
  }
  // 相鄰的併起來，不超過 maxSec
  const out = [];
  for (const [a, b] of spans) {
    const last = out[out.length - 1];
    if (last && b - last.a <= maxSec + 1e-6) last.b = b; else out.push({ a, b });
  }
  return out.map((w) => ({ a: r3(w.a), b: r3(w.b) }));
}

// 剪輯台載入分章預覽用的 index.html：只留這一章（前後多留 pad 秒），時間基準、片長不變（播放器的時間就是完成影片時間）
export function previewIndex(html, a, b, { pad = 2 } = {}) {
  return pruneIndex(html, a, b, { pad, minRoot: 0, sound: true }).html;
}
