// 時間對應（094）：片長變了（剪掉一段、插入停頓、片尾加長）之後，舊的完成影片大部分畫面還能用，只是出現的時間不一樣。
// 底片是整條時間軸的底：同一格底片在舊片第幾秒、在新片第幾秒，就是「舊片 → 新片」的時間對應。疊在上面的東西（段落、動畫、字幕、綁句）
// 先照這張對應表換算到新時間軸，再交給 diffStates 原本那套保守的比對：換算後和新內容一模一樣的才算沒變。零依賴、純文字處理。
//
//   footagePieces(indexHtml)                 → [{ s, d, ms, rate? }]｜null：#footage 裡每支底片在片子的第幾秒（s）、多長（d）、從底片第幾秒開始（ms）
//   buildMap(oldHtml, newHtml, o)            → { pieces: [{ o1, o2, d, n, eps }], oldDur, newDur }｜{ full: 原因 }
//                                              舊片 [o1, o2) 的內容＝新片 [o1+d, o2+d)；畫面搬 n 格（n/fps 和 d 最多差半格，差多少記在 eps）
//   mapTime(map, t)                          舊片第 t 秒 → 新片第幾秒（被剪掉的時間落在剪點上）
//   remapIndex(html, map, newHtml)           → { html, broken: [[a, b]…] }：舊的 index.html 換算到新時間軸；broken＝跨過剪點的東西在新時間軸佔的範圍（一定要重畫）
//   remapCaptions(text, map, newText)        → { text, broken }：compositions/captions.html 同樣處理
//   uncovered(map)                           → [[a, b]…]：新時間軸上沒有舊畫面可以用的範圍（插入的停頓、剪點附近）
//   carryPhase(map, runs, fps)               → [[a, b, eps]…]：這次接好的片子，哪幾段畫面和內容差了不到半格（下次再搬時算進去，誤差不會累積）
//
// 半格的由來：剪掉的長度常常不是整格（例：1.079 秒＝32.37 格），畫面只能搬整數格。搬 32 格的話，沿用的畫面比內容早 0.37 格（12 毫秒）出現：
// 聲音永遠照新內容重混，所以這是影音同步上不到半格的誤差（人眼對嘴形的容忍度約 45 毫秒）。eps 每次都照「上次留下的＋這次的」重新取最近的整數格，永遠不超過半格。
import { r3 } from './time.mjs';

const num = (tag, key) => { const m = new RegExp(`\\sdata-${key}="(-?[\\d.]+)"`).exec(tag); return m ? Number(m[1]) : null; };
const EPS = 1e-6;
const FOOTAGE_RE = /<div id="footage"[^>]*>[\s\S]*?<\/div>/;

export function footagePieces(html) {
  const block = FOOTAGE_RE.exec(html || '')?.[0];
  if (!block) return null;
  const out = [];
  for (const m of block.matchAll(/<video\s[^>]*>/g)) {
    if (!/\ssrc="assets\/rough\.mp4"/.test(m[0])) return null;
    const s = num(m[0], 'start'), d = num(m[0], 'duration'), ms = num(m[0], 'media-start') ?? 0;
    if (s == null || d == null || !(d > 0)) return null;
    const rate = num(m[0], 'playback-rate') ?? 1;   // 補錄的變速段：底片照倍速播（這一支不拿來搬，那幾秒重畫）
    out.push({ s, d, ms, ...(rate !== 1 ? { rate } : {}) });
  }
  return out.sort((x, y) => x.s - y.s);
}

// 底片標籤除了時間、聲音（淡入淡出；出不出聲——疊上去的補錄把原本那一句切成不出聲的一支，畫面還是同一條）、編號以外的屬性：不一樣就不是同一種底片
const footageStyle = (html) => {
  const block = FOOTAGE_RE.exec(html || '')?.[0] || '';
  const tags = [...block.matchAll(/<video\s[^>]*>/g)].map((m) => m[0].replace(/\s(?:id|data-start|data-duration|data-media-start|data-playback-rate|data-fade-in|data-fade-out|data-volume|data-track-index|data-has-audio)="[^"]*"/g, '').replace(/\smuted(?=[\s>])/g, '').replace(/\s+/g, ' '));
  return [block.replace(/<video\s[^>]*><\/video>/g, '').replace(/\s+/g, ' '), [...new Set(tags)].sort().join('|')].join('#');
};

const rootDurOf = (html) => { const m = /<div\s[^>]*data-composition-id="main"[^>]*>/.exec(html || ''); return m ? num(m[0], 'duration') : null; };

// o：fps；roughMap＝底片檔重做過時「舊底片第幾秒 → 新底片第幾秒」的對應 [{ r1, r2, d }]（沒重做不用給）；phase＝舊片留下的半格誤差 [[a, b, eps]…]
export function buildMap(oldHtml, newHtml, { fps = 30, roughMap = null, phase = [] } = {}) {
  const fo = footagePieces(oldHtml), fn = footagePieces(newHtml);
  const oldDur = rootDurOf(oldHtml), newDur = rootDurOf(newHtml);
  if (!fo || !fn || !fo.length || !fn.length || !(oldDur > 0) || !(newDur > 0)) return { full: '讀不懂底片的時間' };
  if (footageStyle(oldHtml) !== footageStyle(newHtml)) return { full: '底片的設定變了' };
  const rm = roughMap || [{ r1: -Infinity, r2: Infinity, d: 0 }];
  const raw = [];
  for (const a of fo) {
    if (a.rate) continue;   // 變速的那一支（舊片）：畫面和底片不是一格對一格，不搬
    for (const k of rm) {
      // 舊底片 [x1, x2) 這段在這支標籤裡、也在這段對應裡
      const x1 = Math.max(a.ms, k.r1), x2 = Math.min(a.ms + a.d, k.r2);
      if (!(x2 > x1 + EPS)) continue;
      for (const b of fn) {
        if (b.rate) continue;   // 新片變速的那一支：重畫
        const y1 = Math.max(x1 + k.d, b.ms), y2 = Math.min(x2 + k.d, b.ms + b.d);
        if (!(y2 > y1 + EPS)) continue;
        const o1 = a.s + (y1 - k.d - a.ms), o2 = a.s + (y2 - k.d - a.ms);
        raw.push({ o1, o2, d: (b.s + (y1 - b.ms)) - o1 });
      }
    }
  }
  // 底片之後的片尾（底片播完到片長）：接著最後一格底片走
  const endOld = Math.max(...fo.map((p) => p.s + p.d)), endNew = Math.max(...fn.map((p) => p.s + p.d));
  if (oldDur > endOld + EPS && newDur > endNew + EPS) raw.push({ o1: endOld, o2: oldDur, d: endNew - endOld });
  raw.sort((x, y) => x.o1 - y.o1);
  // 舊片、新片都要照順序往後走（同一段底片用了兩次、前後對調：不處理）
  const pieces = [];
  for (const p of raw) {
    const last = pieces[pieces.length - 1];
    if (last && (p.o1 < last.o2 - 1e-4 || p.o1 + p.d < last.o2 + last.d - 1e-4)) return { full: '底片的順序變了' };
    if (last && Math.abs(last.o2 - p.o1) < 1e-4 && Math.abs(last.d - p.d) < 1e-4) { last.o2 = p.o2; continue; }   // 接得起來又搬一樣多：同一段
    pieces.push({ ...p });
  }
  if (!pieces.length) return { full: '新舊底片沒有相同的部分' };
  // 畫面只能搬整數格：照舊片留下的誤差切開，每一小段各自取最近的整數格
  const out = [];
  for (const p of pieces) {
    const cuts = [p.o1, p.o2];
    for (const [a, b] of phase) { if (a > p.o1 + EPS && a < p.o2 - EPS) cuts.push(a); if (b > p.o1 + EPS && b < p.o2 - EPS) cuts.push(b); }
    cuts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const o1 = cuts[i], o2 = cuts[i + 1];
      if (!(o2 > o1 + EPS)) continue;
      const mid = (o1 + o2) / 2;
      const e0 = phase.find(([a, b]) => mid >= a && mid < b)?.[2] ?? 0;
      const n = Math.round((p.d + e0) * fps) + 0;   // ＋0：不要 -0
      out.push({ o1, o2, d: p.d, n, eps: +(p.d + e0 - n / fps).toFixed(6) + 0 });
    }
  }
  return { pieces: out, oldDur, newDur, fps, ...(roughMap ? { rough: roughMap } : {}) };
}

export function mapTime(map, t) {
  const ps = map.pieces;
  let prev = null;
  for (const p of ps) {
    if (t < p.o1 - EPS) return prev ? Math.max(prev.o2 + prev.d, p.o1 + p.d) : t + p.d;   // 落在兩段之間（被剪掉的時間）：算在後面那段的開頭
    if (t < p.o2 - EPS) return t + p.d;
    prev = p;
  }
  return t + prev.d;   // 最後一段之後
}
// 舊片 [s, e] 是不是完整落在同一段對應裡（跨過剪點、插入點的東西，舊畫面不能用）
function inOnePiece(map, s, e) {
  for (const p of map.pieces) if (s >= p.o1 - 1e-4 && e <= p.o2 + 1e-4) return true;
  // 同一個搬動量、中間沒有缺口的相鄰小段（只是半格誤差不同）也算
  let d = null, end = null;
  for (const p of map.pieces) {
    if (p.o2 <= s + 1e-4) continue;
    if (d == null) { if (p.o1 > s + 1e-4) return false; d = p.d; end = p.o2; }
    else { if (Math.abs(p.o1 - end) > 1e-4 || Math.abs(p.d - d) > 1e-4) return false; end = p.o2; }
    if (end >= e - 1e-4) return true;
  }
  return false;
}

// 新內容裡出現過的秒數（±1.5 毫秒內就當成同一個數字：兩邊算的路徑不同，尾數可能差 1 毫秒）
function snapper(texts) {
  const set = new Set();
  for (const t of texts) for (const m of String(t || '').matchAll(/-?\d+(?:\.\d+)?/g)) set.add(Number(m[0]));
  const arr = [...set].sort((x, y) => x - y);
  return (v) => {
    let lo = 0, hi = arr.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
    let best = v;
    for (const i of [lo - 1, lo]) if (i >= 0 && i < arr.length && Math.abs(arr[i] - v) <= 0.0015 && (best === v || Math.abs(arr[i] - v) < Math.abs(best - v))) best = arr[i];
    return best;
  };
}
const fmt = (v) => String(r3(v));

// 主時間軸一行動畫的時間：{ at: 字串裡的位置, len, t, dur }；不認得的寫法回 null（照原樣留著：內容一樣就一樣，不一樣 diffStates 會抓到）
// tl.xxx(…, 秒)；P.xxx('#id', 秒, …)／M.xxx('#id', 秒, …)；MediaKit.lens(tl, a, b, [..], 秒, 長度)
export function tweenTime(line) {
  let m;
  if ((m = /^MediaKit\.\w+\(.*\],\s*(-?[\d.]+),\s*([\d.]+)\);\s*$/.exec(line))) {
    const at = line.lastIndexOf(m[1], line.length - m[2].length - 4);
    return { at, len: m[1].length, t: Number(m[1]), dur: Number(m[2]) };
  }
  if ((m = /^(?:P|M)\.\w+\('[^']*',\s*(-?[\d.]+)\s*[,)]/.exec(line))) {
    const at = m[0].lastIndexOf(m[1]);
    const dur = Number(/\bdur:\s*([\d.]+)/.exec(line)?.[1] ?? 2);
    return { at, len: m[1].length, t: Number(m[1]), dur: Math.max(dur, 2) };   // 沒寫長度的效果：當成 2 秒
  }
  if ((m = /^tl\.\w+\(.*,\s*(-?[\d.]+)\);\s*$/.exec(line))) {
    const at = line.lastIndexOf(m[1]);
    const dur = Number(/\bduration:\s*([\d.]+)/.exec(line)?.[1] ?? 0);
    const rep = Number(/\brepeat:\s*(\d+)/.exec(line)?.[1] ?? 0), delay = Number(/\brepeatDelay:\s*([\d.]+)/.exec(line)?.[1] ?? 0);
    const stag = /\bstagger:/.test(line) ? 5 : 0;   // stagger 的總長讀不出來：多算 5 秒
    return { at, len: m[1].length, t: Number(m[1]), dur: dur * (rep + 1) + delay * rep + stag };
  }
  return null;
}

// 舊的 index.html 換算到新時間軸。newHtml：拿它的底片區塊、片長、出現過的秒數
export function remapIndex(html, map, newHtml) {
  const snap = snapper([newHtml]);
  const broken = [];
  const mt = (t) => snap(mapTime(map, t));
  const span = (s, e) => { if (!inOnePiece(map, s, e)) broken.push([mapTime(map, s), mapTime(map, e)]); };
  const newFoot = FOOTAGE_RE.exec(newHtml)?.[0], oldFoot = FOOTAGE_RE.exec(html)?.[0];
  if (!newFoot || !oldFoot) throw new Error('index.html 沒有底片');
  const newCap = /<div\b[^>]*\sid="el-captions"[^>]*>/.exec(newHtml)?.[0] || null;
  const HOLD = '\u0000FOOTAGE\u0000';
  let out = html.replace(oldFoot, HOLD);
  const bodyAt = out.indexOf('<body');
  const rootOpen = /<div\s[^>]*data-composition-id="main"[^>]*>/.exec(out);
  if (bodyAt < 0 || !rootOpen) throw new Error('index.html 不是 build 產生的主合成');
  const scriptAt = out.indexOf('<script>', rootOpen.index);
  const scriptEnd = out.indexOf('</script>', scriptAt);
  if (scriptAt < 0 || scriptEnd < 0) throw new Error('index.html 沒有時間軸');
  // 1. head 的綁句表
  let head = out.slice(0, bodyAt).replace(/<script>window\.__cues = ([\s\S]*?);<\/script>/, (all, j) => {
    const c = JSON.parse(j);
    for (const k of Object.keys(c.cues || {})) { const [s, e] = c.cues[k]; c.cues[k] = [mt(s), mt(e)]; }   // 句子跨過剪點：它的時間本來就變了，用到它的段落會被比出來
    for (const seg of Object.values(c.segs || {})) {
      if (typeof seg.start === 'number') { if (typeof seg.D === 'number') span(seg.start, seg.start + seg.D); seg.start = mt(seg.start); }
      for (const k of Object.keys(seg.refs || {})) if (typeof seg.refs[k] === 'number') seg.refs[k] = mt(seg.refs[k]);
    }
    return `<script>window.__cues = ${JSON.stringify(c)};</script>`;
  });
  // 2. 元素：每個 data-start（同一個標籤的 data-duration 就是它佔的範圍）；root 的片長換成新的
  const newDur = map.newDur;
  let body = out.slice(bodyAt, scriptAt).replace(/<[a-zA-Z][^<>]*?\sdata-start="(-?[\d.]+)"[^<>]*>/g, (tag, s0) => {
    if (/\sdata-composition-id="main"/.test(tag)) return tag.replace(/(\sdata-duration=")[\d.]+"/, `$1${fmt(newDur)}"`);
    const s = Number(s0), d = num(tag, 'duration') ?? 0;
    // 字幕的殼：從頭蓋到尾，長度跟著片長走（字幕本身一則一則另外比）
    if (/\sid="el-captions"/.test(tag)) return newCap ? tag.replace(/(\sdata-duration=")[\d.]+"/, `$1${num(newCap, 'duration')}"`) : tag;
    if (!/^<audio\b/.test(tag)) span(s, s + d);   // 聲音不影響畫面（整條另外重混）
    let moved = tag.replace(/(\sdata-start=")-?[\d.]+"/, `$1${fmt(mt(s))}"`);
    // 底片檔重做過（補錄台插入停頓）：#footage 以外也用底片的標籤（子母畫面的講者）「從底片第幾秒開始」跟著換；用到的那段底片跨過插入點就重畫
    const ms = map.rough && /\ssrc="assets\/rough\.mp4"/.test(tag) ? num(tag, 'media-start') : null;
    if (ms != null) {
      const k = map.rough.find((x) => ms >= x.r1 - 1e-4 && ms + d <= x.r2 + 1e-4);
      if (k) moved = moved.replace(/(\sdata-media-start=")-?[\d.]+"/, `$1${fmt(snap(ms + k.d))}"`);
      else broken.push([mapTime(map, s), mapTime(map, s + d)]);
    }
    return moved;
  }).replace(/(\sdata-chapter-badge=")([\d.]+)–([\d.]+)"/g, (all, a, x, y) => `${a}${fmt(mt(Number(x)))}–${fmt(mt(Number(y)))}"`);   // 章節角標顯示的範圍（動畫另外有 tween）
  // 3. 主時間軸
  const lines = out.slice(scriptAt, scriptEnd).split('\n').map((raw) => {
    const l = raw.trim();
    if (/^tl\.set\(\{\}, \{\}, [\d.]+\);/.test(l)) return raw.replace(/tl\.set\(\{\}, \{\}, [\d.]+\);/, `tl.set({}, {}, ${fmt(newDur)});`);
    const tw = tweenTime(l);
    if (!tw) return raw;
    span(tw.t, tw.t + tw.dur);
    const lead = raw.length - raw.trimStart().length;
    return raw.slice(0, lead + tw.at) + fmt(mt(tw.t)) + raw.slice(lead + tw.at + tw.len);
  });
  out = `${head}${body}${lines.join('\n')}${out.slice(scriptEnd)}`.replace(HOLD, newFoot);
  return { html: out, broken };
}

export function remapCaptions(text, map, newText) {
  if (text == null) return { text, broken: [] };
  const snap = snapper([newText]);
  // 字幕合成自己的長度（跟著片長走）：換成新的；一則一則的開關時間照對應表
  const CAP_ROOT = /(<div id="captions"[^>]*\sdata-duration=")([\d.]+)"/, CAP_END = /(tl\.set\(\{\}, \{\}, )([\d.]+)(\);)/;
  const rootDur = CAP_ROOT.exec(newText || '')?.[2], endAt = CAP_END.exec(newText || '')?.[2];
  let out = text.replace(/(tl\.set\('#cg-\d+',[^;]*?,\s*)([\d.]+)(\);)/g, (all, a, t, c) => `${a}${fmt(snap(mapTime(map, Number(t))))}${c}`);
  if (rootDur != null) out = out.replace(CAP_ROOT, `$1${rootDur}"`);
  if (endAt != null) out = out.replace(CAP_END, `$1${endAt}$3`);
  return { text: out, broken: [] };   // 字幕跨過剪點：開和關的時間各自換算，和新的不一樣就會被比出來
}

// 新時間軸上沒有舊畫面可以搬的範圍
export function uncovered(map) {
  const out = [];
  let cur = 0;
  for (const p of map.pieces) {
    const a = p.o1 + p.d, b = p.o2 + p.d;
    if (a > cur + 1e-4) out.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (cur < map.newDur - 1e-4) out.push([cur, map.newDur]);
  return out;
}

// runs：這次真的沿用的舊畫面 [{ from, to, n }]（舊片的格數 [from, to)，搬 n 格）。回傳新片的半格誤差表
export function carryPhase(map, runs, fps = 30) {
  const out = [];
  for (const r of runs) {
    for (const p of map.pieces) {
      if (p.n !== r.n || !p.eps) continue;
      const a = Math.max(r.from / fps, p.o1), b = Math.min(r.to / fps, p.o2);
      if (b > a + EPS) out.push([r3(a + r.n / fps), r3(b + r.n / fps), p.eps]);
    }
  }
  return out;
}
