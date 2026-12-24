// 字幕的修改、新增、分割、合併、刪除，以及 plan.json 句號重新對應（純函式，沒有 I/O；剪輯頁面與 server 共用這一份）
//
// 時間寫法含 "#N@詞"（詞在第 N 句的位置；規則同 lib/time.mjs，找詞與字數算法放在 text.mjs 兩邊對照測試）
//
// 字幕 cue：{ n, start, end, text, src? }（n＝句號；src＝原檔第幾個區塊，寫回時沒改的句子原封不動）
// 操作 op（照順序重播；n／after 是「做這一步的當下」的句號）：
//   { op: 'set',    n, start?, end?, text? }     改文字／起訖時間（句號不變）
//   { op: 'split',  n, at, pos? }                在 at 秒、文字第 pos 個字的地方切成兩句（pos 不寫＝照時間比例找最近的標點）
//   { op: 'insert', after, start, end, text }    在第 after 句後面新增一句（after＝0：放在最前面）；只能放在 ≥ 0.5 秒的空檔
//   { op: 'merge',  n }                          第 n 句和第 n+1 句合成一句
//   { op: 'delete', n, bind? }                   刪掉第 n 句；綁著它的時間自動留在原本那一刻（085；bind 'prev'／'next' 是舊的寫法：整個改綁前／後一句的開頭）
//
// 句號重新對應（契約第 5 節）：句數一變就把字幕重新編號 1…N，plan.json 的時間欄位（任何物件的 from／to／at／until、
// beats 的值、清單項目的 at，含「#N±秒」）、slots 裡整串是句號寫法的字串（模板的 openAt、hitAt…）、plan.moods 的 at、
// 整串都是句號寫法的陣列（media 的 clicks）、段落的 sfx 物件、第一層的 outro／sections…（085）照新句號改寫；
// slots 裡的文字（夾著「#1」的也一樣）、vars 一律不動。
//   分割第 k 句：#k 不變、#ke → #(k+1)e、> k 的 +1
//   在第 k 句後新增：> k 的 +1
//   合併 k、k+1：#(k+1) → #k+（k+1 起點 − k 起點）、#ke → #k+（k 結尾 − k 起點）、#(k+1)e → #ke、> k+1 的 −1
//   刪除第 k 句：#k／#ke 留在原本那一刻，寫成前一句結尾＋秒數或後一句開頭−秒數（比較近的那邊）；> k 的 −1
// 085 使用者不用懂句號：改字、刪句之後 "#N@詞" 的詞不見了，就綁還留著的開頭幾個字，再不行就綁在原本那一刻（stepRef）
// 起點那句的 anchor 本來對得上、改完對不上了 → 換成新起點那句的開頭幾個字。

import { findKw, textWidth, cjkSpace } from './text.mjs';

export const RULES = Object.freeze({ minGap: 0.5, minHalf: 0.3, minCue: 0.3, capMax: 18 });
const EPS = 0.0005;
const r3 = (n) => Math.round(n * 1000) / 1000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const STRUCT = new Set(['split', 'insert', 'merge', 'delete']);

// ---------- 時間寫法 ----------

const REF = /^#(\d+)(e?)\s*(?:([+-])\s*(\d+(?:\.\d+)?))?$/;
const REF_KW = /^#(\d+)(e?)@(.+)$/;   // "#12@詞"、"#12e@詞"、"#12@詞+0.2"（規則同 lib/time.mjs）
export function parseRef(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let m = s.match(REF_KW);
  if (m) {
    const tail = m[3].trim();
    const o = tail.match(/^(.+?)\s*([+-])\s*(\d+(?:\.\d+)?)$/);
    if (!tail) return null;
    return { n: Number(m[1]), end: m[2] === 'e', off: o ? (o[2] === '-' ? -1 : 1) * Number(o[3]) : 0, off0: o ? (o[2] === '-' ? -1 : 1) * Number(o[3]) : 0, kw: o ? o[1] : tail, kwFull: tail };
  }
  m = s.match(REF);
  return m ? { n: Number(m[1]), end: m[2] === 'e', off: m[3] ? (m[3] === '-' ? -1 : 1) * Number(m[4]) : 0 } : null;
}
export function fmtRef({ n, end, off = 0, kw, kwFull, off0 }) {
  const o = r3(off);
  if (kw != null) {
    // 秒數沒動就原樣寫回整串（詞本身有 +／- 時才不會被拆壞）
    if (kwFull != null && Math.abs(o - (off0 ?? o)) < EPS) return `#${n}${end ? 'e' : ''}@${kwFull}`;
    return `#${n}${end ? 'e' : ''}@${kw}${o ? `${o > 0 ? '+' : '-'}${String(r3(Math.abs(o)))}` : ''}`;
  }
  return `#${n}${end ? 'e' : ''}${o ? `${o > 0 ? '+' : '-'}${String(r3(Math.abs(o)))}` : ''}`;
}
const sameRef = (a, b) => a.n === b.n && a.end === b.end && Math.abs((a.off || 0) - (b.off || 0)) < EPS && a.kw === b.kw;

// "#N"、"#Ne"、"#N±秒"、"#N@詞" 或秒數 → 秒數（字幕沒有那一句、或那一句沒有這個詞回 null）
export function refTime(v, cues) {
  if (isNum(v)) return v;
  const r = parseRef(v);
  if (!r) return null;
  const c = cues.find((q) => q.n === r.n);
  if (!c) return null;
  if (r.kw != null) {
    let hit = findKw(c.text, r.kwFull), off = 0;
    if (!hit && r.kw !== r.kwFull) { hit = findKw(c.text, r.kw); off = r.off; }
    if (!hit) return null;
    const total = textWidth(c.text);
    return r3(c.start + (total > 0 ? textWidth(c.text.slice(0, hit.i + (r.end ? hit.len : 0))) / total : 0) * (c.end - c.start) + off);
  }
  return r3((r.end ? c.end : c.start) + r.off);
}

// ---------- 比對（跟 build.mjs 的 anchor 檢查同一種正規化）----------

export function norm(s) {
  return String(s).replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}
// 句子開頭幾個字（anchor 用）：斷在 3–10 字之間的第一個標點，否則取前 8 個字
export function anchorFor(text) {
  const chars = [...String(text).trim()];
  for (let i = 3; i <= Math.min(10, chars.length - 1); i++) if (/[\p{P}\s]/u.test(chars[i])) return chars.slice(0, i).join('').trim();
  return chars.slice(0, 8).join('').replace(/[\p{P}\s]+$/u, '').trim() || chars.slice(0, 8).join('');
}

// 分割的預設文字位置：照時間比例，往最近的標點後面靠（±4 字內）
export function splitPos(text, frac) {
  const chars = [...String(text)];
  if (chars.length < 2) return 1;
  const base = Math.min(chars.length - 1, Math.max(1, Math.round(chars.length * frac)));
  for (let d = 0; d <= 4; d++) {
    for (const p of [base + d, base - d]) if (p >= 1 && p <= chars.length - 1 && /[\p{P}\s]/u.test(chars[p - 1])) return p;
  }
  return base;
}
// 合併兩句：接縫兩邊都是英數，或一邊中文一邊英數（086：「安裝」＋「AI 也會」→「安裝 AI 也會」）就隔一個半形空格
const joinText = (a, b) => (/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b)) || cjkSpace(`${a.slice(-1)}${b.slice(0, 1)}`).length > 2 ? `${a} ${b}` : `${a}${b}`;

// ---------- 能不能做（按鈕停用時的原因）----------

export function gapAround(cues, after, videoDur = null) {
  const k = after === 0 ? -1 : cues.findIndex((c) => c.n === after);
  if (after !== 0 && k < 0) return null;
  const prev = cues[k] || null, next = cues[k + 1] || null;
  const lo = prev ? prev.end : 0;
  const hi = next ? next.start : isNum(videoDur) ? videoDur : lo + 5;
  return { lo: r3(lo), hi: r3(hi), gap: r3(hi - lo), prev, next };
}
export function canInsert(cues, after, videoDur = null) {
  const g = gapAround(cues, after, videoDur);
  if (!g) return { ok: false, why: `字幕沒有第 ${after} 句` };
  if (g.gap < RULES.minGap - EPS) return { ok: false, why: `${g.prev ? `第 ${g.prev.n} 句` : '開頭'}和${g.next ? `第 ${g.next.n} 句` : '結尾'}之間只有 ${g.gap.toFixed(2)} 秒空檔（要 ≥ ${RULES.minGap} 秒才能新增）`, ...g };
  return { ok: true, ...g };
}
export function canSplit(cue, at) {
  if (!cue) return { ok: false, why: '先選一句字幕' };
  if (!isNum(at) || at <= cue.start + EPS || at >= cue.end - EPS) return { ok: false, why: `播放頭不在第 ${cue.n} 句裡（把播放頭移到要切開的地方）` };
  if (at - cue.start < RULES.minHalf - EPS || cue.end - at < RULES.minHalf - EPS) return { ok: false, why: `切開後有一半不到 ${RULES.minHalf} 秒（前 ${(at - cue.start).toFixed(2)} 秒、後 ${(cue.end - at).toFixed(2)} 秒）` };
  if ([...cue.text.trim()].length < 2) return { ok: false, why: '這句只有一個字，不能再切' };
  return { ok: true };
}
export function canMerge(cues, n) {
  const k = cues.findIndex((c) => c.n === n);
  if (k < 0) return { ok: false, why: `字幕沒有第 ${n} 句` };
  if (k === cues.length - 1) return { ok: false, why: '這是最後一句，後面沒有可以合併的句子' };
  return { ok: true };
}

// ---------- 單一步驟：字幕 ----------

const renumber = (list) => list.map((c, j) => (c.n === j + 1 ? c : { ...c, n: j + 1 }));
const cleanText = (s) => String(s ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();

export function applyCueOp(cues, op, { videoDur = null } = {}) {
  const fail = (why) => ({ cues, error: why });
  if (!isObj(op) || typeof op.op !== 'string') return fail('字幕操作要寫成 { "op": "set|split|insert|merge|delete", … }');
  const where = (n) => `第 ${n} 句字幕`;
  if (op.op === 'insert') {
    if (!Number.isInteger(op.after) || op.after < 0) return fail('新增字幕要寫 after（放在第幾句後面，0＝最前面）');
    const g = canInsert(cues, op.after, videoDur);
    if (!g.ok) return fail(`不能新增字幕：${g.why}`);
    if (!isNum(op.start) || !isNum(op.end)) return fail('新增的字幕要有 start、end（秒數）');
    if (op.start < g.lo - EPS || op.end > g.hi + EPS) return fail(`新增的字幕 ${r3(op.start)}–${r3(op.end)} 秒會壓到前後句（空檔是 ${g.lo}–${g.hi} 秒）`);
    if (op.end - op.start < RULES.minCue - EPS) return fail(`新增的字幕至少要 ${RULES.minCue} 秒`);
    const text = cjkSpace(cleanText(op.text));   // 086 新增的一句一次寫好；改字（set）不動，打字時游標才不會跳
    if (!text) return fail('新增的字幕不能是空的');
    const k = op.after === 0 ? -1 : cues.findIndex((c) => c.n === op.after);
    const list = [...cues.slice(0, k + 1), { n: 0, start: r3(op.start), end: r3(op.end), text }, ...cues.slice(k + 1)];
    return { cues: renumber(list), error: null };
  }
  const k = cues.findIndex((c) => c.n === op.n);
  if (k < 0) return fail(`字幕沒有第 ${op.n} 句`);
  const c = cues[k];
  if (op.op === 'set') {
    for (const key of Object.keys(op)) if (!['op', 'n', 'start', 'end', 'text'].includes(key)) return fail(`${where(c.n)}不能改「${key}」→ 只能改 text、start、end`);
    const start = op.start ?? c.start, end = op.end ?? c.end;
    if (!isNum(start) || !isNum(end) || start < 0) return fail(`${where(c.n)}的時間要是秒數（現在 ${start}–${end}）`);
    const timeChanged = Math.abs(start - c.start) > EPS || Math.abs(end - c.end) > EPS;
    if (timeChanged && end - start < RULES.minCue - EPS) return fail(`${where(c.n)}至少要 ${RULES.minCue} 秒（現在 ${r3(end - start)} 秒）`);
    if (end <= start) return fail(`${where(c.n)}的結束要晚於開始`);
    const prev = cues[k - 1], next = cues[k + 1];
    if (timeChanged && prev && start < prev.end - EPS) return fail(`${where(c.n)}的開始（${r3(start)}s）比上一句的結束（${prev.end}s）還早 → 字幕不能重疊`);
    if (timeChanged && next && end > next.start + EPS) return fail(`${where(c.n)}的結束（${r3(end)}s）比下一句的開始（${next.start}s）還晚 → 字幕不能重疊`);
    if (timeChanged && isNum(videoDur) && end > videoDur + 0.05) return fail(`${where(c.n)}的結束（${r3(end)}s）超過影片長度 ${videoDur}s`);
    const text = op.text === undefined ? c.text : cleanText(op.text);
    if (!text) return fail(`${where(c.n)}的文字不能是空的 → 不要的句子用「刪除」`);
    const list = cues.slice();
    list[k] = { ...c, start: r3(start), end: r3(end), text };
    return { cues: list, error: null };
  }
  if (op.op === 'split') {
    const chk = canSplit(c, op.at);
    if (!chk.ok) return fail(`不能分割${where(c.n)}：${chk.why}`);
    const chars = [...c.text];
    const pos = op.pos == null ? splitPos(c.text, (op.at - c.start) / (c.end - c.start)) : op.pos;
    if (!Number.isInteger(pos) || pos < 1 || pos > chars.length - 1) return fail(`不能分割${where(c.n)}：文字位置要在第 1–${chars.length - 1} 個字之間`);
    const a = chars.slice(0, pos).join('').trim(), b = chars.slice(pos).join('').trim();
    if (!a || !b) return fail(`不能分割${where(c.n)}：切開後有一半沒有文字`);
    const list = [...cues.slice(0, k), { n: c.n, start: c.start, end: r3(op.at), text: a }, { n: 0, start: r3(op.at), end: c.end, text: b }, ...cues.slice(k + 1)];
    return { cues: renumber(list), error: null };
  }
  if (op.op === 'merge') {
    const chk = canMerge(cues, c.n);
    if (!chk.ok) return fail(`不能合併${where(c.n)}：${chk.why}`);
    const d = cues[k + 1];
    const list = [...cues.slice(0, k), { n: c.n, start: c.start, end: d.end, text: joinText(c.text, d.text) }, ...cues.slice(k + 2)];
    return { cues: renumber(list), error: null };
  }
  if (op.op === 'delete') {
    if (cues.length <= 1) return fail('只剩一句字幕，不能刪');
    return { cues: renumber([...cues.slice(0, k), ...cues.slice(k + 1)]), error: null };
  }
  return fail(`看不懂的字幕操作「${op.op}」→ 只能是 set、split、insert、merge、delete`);
}

// ---------- 單一步驟：句號重新對應 ----------

// 一個時間 ref 在這一步之後變成什麼（cues＝這一步之前的字幕）
export function remapRef(ref, op, cues) {
  if (!STRUCT.has(op.op)) return ref;
  const idx = cues.findIndex((c) => c.n === ref.n);
  if (idx < 0) return ref;                     // 本來就對不到的句號：不動（build 會出錯）
  if (ref.kw != null) return remapKwRef(ref, op, cues, idx);
  const at = (i, end = ref.end, off = ref.off) => ({ n: i + 1, end, off });
  if (op.op === 'split') {
    const k = cues.findIndex((c) => c.n === op.n);
    if (idx === k && ref.end) return at(k + 1);
    return at(idx > k ? idx + 1 : idx);
  }
  if (op.op === 'insert') {
    const k = op.after === 0 ? -1 : cues.findIndex((c) => c.n === op.after);
    return at(idx > k ? idx + 1 : idx);
  }
  if (op.op === 'merge') {
    const k = cues.findIndex((c) => c.n === op.n);
    const a = cues[k], b = cues[k + 1];
    if (idx === k + 1) return ref.end ? at(k, true) : at(k, false, ref.off + (b.start - a.start));
    if (idx === k && ref.end) return at(k, false, ref.off + (a.end - a.start));
    return at(idx > k + 1 ? idx - 1 : idx);
  }
  // delete
  const k = cues.findIndex((c) => c.n === op.n);
  if (idx === k) {
    if (op.bind === 'prev' || op.bind === 'next') return op.bind === 'prev' ? at(k - 1) : at(k);
    return keepMoment((ref.end ? cues[k].end : cues[k].start) + ref.off, k, cues) ?? at(k);
  }
  return at(idx > k ? idx - 1 : idx);
}
// 刪掉第 k 句時，綁在它身上的時間 t 留在原地：寫成比較近的那一邊——前一句結尾＋秒數（#(k−1)e+…）或後一句開頭−秒數；回傳刪完之後的句號
function keepMoment(t, k, cues) {
  const p = cues[k - 1], q = cues[k + 1];
  if (!isNum(t) || (!p && !q)) return null;
  if (p && (!q || t - p.end <= q.start - t)) return { n: k, end: true, off: r3(t - p.end) };
  return { n: k + 1, end: false, off: r3(t - q.start) };
}

// "#N@詞" 的句號重新對應：詞跟著文字走，不是跟著時間走
//   分割第 k 句：詞在前半就留 #k、在後半改 #(k+1)；詞跨在切口上留 #k（build 找不到會報 ✖）
//   合併 k、k+1：兩句的詞都改綁 #k（合併後的原文包含兩句，詞的位置照整句重算；同一個詞前後句都有時會綁到前面那個）
//   刪除第 k 句：前一句或後一句有這個詞就綁過去（重複的字幕刪掉一則最常見）；都沒有就留在原本那一刻（keepMoment）
function remapKwRef(ref, op, cues, idx) {
  const keep = (i, extra = {}) => ({ ...ref, n: i + 1, ...extra });
  const k = op.op === 'insert' ? (op.after === 0 ? -1 : cues.findIndex((c) => c.n === op.after)) : cues.findIndex((c) => c.n === op.n);
  if (op.op === 'insert') return keep(idx > k ? idx + 1 : idx);
  if (op.op === 'split') {
    if (idx !== k) return keep(idx > k ? idx + 1 : idx);
    const c = cues[k], pos = op.pos ?? splitPos(c.text, (op.at - c.start) / (c.end - c.start));
    const hit = findKw(c.text, ref.kwFull) || findKw(c.text, ref.kw);
    return keep(hit && hit.i >= [...c.text].slice(0, pos).join('').length ? k + 1 : k);
  }
  if (op.op === 'merge') {
    if (idx === k + 1) return keep(k);
    return keep(idx > k + 1 ? idx - 1 : idx);
  }
  // delete
  if (idx === k) {
    if (op.bind === 'prev' || op.bind === 'next') {
      const o = remapRef({ n: ref.n, end: false, off: 0 }, op, cues);
      return { n: o.n, end: ref.end, off: 0 };
    }
    for (const j of [k - 1, k + 1]) if (hasKw(cues[j], ref)) return keep(j > k ? j - 1 : j);
    return keepMoment(refTime(fmtRef(ref), cues) ?? cues[k].start, k, cues) ?? keep(k);
  }
  return keep(idx > k ? idx - 1 : idx);
}

// 074：只改字把詞搬到隔壁句（「…要你點頭」｜「它才往下做」→「…」｜「都要你點頭它才往下做」）時，"#N@詞" 跟著詞走：
// 第 N 句（這串操作做完之後）已經沒有這個詞、而前一句或後一句只有一句有，就改綁那一句。兩句都有、都沒有就不動（build 會報 ✖）
const hasKw = (c, r) => !!c && !!(findKw(c.text, r.kwFull) || (r.kw !== r.kwFull && findKw(c.text, r.kw)));
export function followKw(ref, cues) {
  if (!ref || ref.kw == null) return ref;
  const k = cues.findIndex((c) => c.n === ref.n);
  if (k < 0 || hasKw(cues[k], ref)) return ref;
  const near = [cues[k - 1], cues[k + 1]].filter((c) => hasKw(c, ref));
  return near.length === 1 ? { ...ref, n: near[0].n } : ref;
}
// 這一步有沒有可能讓詞換句：增刪字幕，或改了某一句的字
export const movesWords = (op) => isObj(op) && (STRUCT.has(op.op) || (op.op === 'set' && op.text !== undefined));
// 每做一步字幕操作就跟一次（頁面 doSrtOp／setCue、replay、beat-remap.mjs opsMapper 同一個時機，頁面算的和存檔算的才一樣）。cues＝這一步之後的字幕
export function followPlanKw(plan, op, cues) {
  return movesWords(op) ? mapPlanTimes(plan, (r) => followKw(r, cues)) : plan;
}
// 115 句子頭尾的那個詞（不含空白標點）：英數整個字、中文最多 4 個字；不到 2 個字回 null（"#N@詞" 的詞不能帶 +／-，英數只取字母數字）
const WORD_CH = /[^\s\p{P}\p{S}]/u, ALNUM = /[A-Za-z0-9]/;
function edgeWord(text, atEnd) {
  const ch = [...String(text ?? '').trim()];
  if (atEnd) ch.reverse();
  let i = 0;
  while (i < ch.length && !WORD_CH.test(ch[i])) i++;
  const out = [];
  if (i < ch.length && ALNUM.test(ch[i])) while (i < ch.length && ALNUM.test(ch[i])) out.push(ch[i++]);
  else while (i < ch.length && out.length < 4 && WORD_CH.test(ch[i]) && !ALNUM.test(ch[i])) out.push(ch[i++]);
  if (atEnd) out.reverse();
  return out.length >= 2 ? out.join('') : null;
}
// s0 去掉開頭（atEnd：結尾）幾個字之後，剩下的還在 s1 的開頭（atEnd：結尾）→ 去掉的那一段原文（另一頭同時多了字也算，例如
// 「可以修改圖片的細節 素材剪輯」→「素材美化可以修改圖片的細節」）；剩下不到 4 成就不算（整句改寫），不是這種改法回 null。比對時不管空白標點
function droppedEdge(s0, s1, atEnd) {
  const ch = [...String(s0)], n1 = norm(s1), min = Math.max(2, Math.ceil(norm(s0).length * 0.4));
  if (!n1) return null;
  for (let k = 1; k < ch.length; k++) {
    const rest = norm((atEnd ? ch.slice(0, ch.length - k) : ch.slice(k)).join(''));
    if (rest.length < min) break;
    if (atEnd ? n1.endsWith(rest) : n1.startsWith(rest)) return (atEnd ? ch.slice(ch.length - k) : ch.slice(0, k)).join('');
  }
  return null;
}
// 115 只改字把詞搬過句子邊界（「…素材畫板」｜「能把…」→「…」｜「素材畫板能把…」）時，綁句子開頭／結尾的 "#N"、"#N±秒"、"#Ne" 改綁那一刻講的詞，
// 時間跟著內容走、不跟著句子邊界走（之後再拖邊界也不會偏）：
//   開頭的字被拿掉（搬到前一句）→ "#N@拿掉的詞"（詞跟著搬過去，074）；前面多了字 → "#N@原本開頭的詞"。結尾同理寫成 "#Ne@詞"
//   開頭（結尾）沒變、或字被改掉（他→它）就不動
function bindEdgeRef(ref, op, before, after) {
  if (!ref || ref.kw != null || op?.op !== 'set' || op.text === undefined || ref.n !== op.n) return ref;
  const c0 = before.find((c) => c.n === op.n), c1 = after.find((c) => c.n === op.n);
  if (!c0 || !c1) return ref;
  const n0 = norm(c0.text), n1 = norm(c1.text);
  if (!n0 || n0 === n1) return ref;
  const key = ref.end ? n0.slice(-4) : n0.slice(0, 4);
  if (ref.end ? n1.endsWith(key) : n1.startsWith(key)) return ref;
  const gone = droppedEdge(c0.text, c1.text, ref.end);
  let w = gone != null ? edgeWord(gone, ref.end) : null;
  if (gone == null) { const e = edgeWord(c0.text, ref.end); if (e && findKw(c1.text, e)) w = e; }
  if (!w) return ref;
  const o = r3(ref.off || 0);
  return parseRef(`#${ref.n}${ref.end ? 'e' : ''}@${w}${o ? `${o > 0 ? '+' : '-'}${String(Math.abs(o))}` : ''}`) || ref;
}
// 一步字幕操作之後，一個時間變成什麼（頁面、存檔重播、鏡位腳本／動畫檔都用這一個）：句號重新對應 → 句子頭尾改綁詞（115）→ 詞跟到隔壁句（074）。before／after＝這一步之前／之後的字幕
export function stepRef(ref, op, before, after) {
  const y = bindEdgeRef(remapRef(ref, op, before), op, before, after);
  return movesWords(op) ? followKw(y, after) : y;
}
export function stepPlan(plan, op, before, after) {
  return remapPlanMarks(mapPlanTimes(plan, (r) => stepRef(r, op, before, after)), op, before);
}
// 085 一次存檔的字幕操作都做完之後（不是每一步：詞可能下一步才搬到隔壁句）："#N@詞" 的詞在第 N 句找不到了（字改掉了），
// 綁那一句還留著的開頭幾個字（≥ 2 字），再不行就綁在原本那一刻（orig＝存檔前的寫法，cues0＝存檔前的字幕）。build 就不會因為找不到詞 ✖
//   115 開頭幾個字要落在原本那一刻附近（± 0.6 秒或這句長度的 3 成）才算：「素材畫板」搬走了，不能綁到同一句開頭另一個「素材」
export function settleRef(ref, orig, cues0, cues) {
  if (!ref || ref.kw == null) return ref;
  const c = cues.find((q) => q.n === ref.n);
  if (!c || hasKw(c, ref)) return ref;
  const t = orig ? refTime(fmtRef(orig), cues0) : null;
  const tol = Math.max(0.6, 0.3 * (c.end - c.start));
  const w = [...ref.kw];
  for (let L = w.length - 1; L >= 2; L--) {
    const p = w.slice(0, L).join('').trim();
    if ([...p].length < 2 || (L < w.length - 1 && p === w.slice(0, L + 1).join('').trim()) || !findKw(c.text, p)) continue;
    const o = { n: ref.n, end: ref.end, off: ref.off, kw: p };
    const tp = refTime(fmtRef(o), cues);
    if (t == null || (tp != null && Math.abs(tp - t) <= tol)) return o;
  }
  return t == null ? ref : { n: ref.n, end: false, off: r3(t - c.start) };
}
// 整份 plan.json 照 settleRef 收尾：同一個位置（JSON 路徑）存檔前的值當 orig；captionMarks（重點字幕只標幾個字）、vars、note 不動
// track（陣列）：115 收尾改到的每一個位置記成 { path, from（收尾前，詞還找不到的寫法）, to（寫進檔案的寫法）}，下一次存檔用 restoreSettled 換回來再重播
export function settlePlan(plan0, plan, cues0, cues, track = null) {
  const walk = (v, v0, path) => {
    if (typeof v === 'string') {
      const r = parseRef(v);
      if (!r || r.kw == null) return v;
      const o = settleRef(r, typeof v0 === 'string' ? parseRef(v0) : null, cues0, cues);
      if (o === r) return v;
      const s = fmtRef(o);
      if (track && s !== v) track.push({ path, from: v, to: s });
      return s;
    }
    if (Array.isArray(v)) { const a = v.map((x, i) => walk(x, Array.isArray(v0) ? v0[i] : undefined, [...path, i])); return a.some((x, i) => x !== v[i]) ? a : v; }
    if (!isObj(v)) return v;
    let out = null;
    for (const [k, x] of Object.entries(v)) {
      if (k === 'captionMarks' || k === 'vars' || k === 'note') continue;
      const nx = walk(x, isObj(v0) ? v0[k] : undefined, [...path, k]);
      if (nx !== x) { out ??= { ...v }; out[k] = nx; }
    }
    return out ?? v;
  };
  return walk(plan, plan0, []);
}
// 115 剪輯台每停手一秒就存一次：「剪下這句的詞」和「貼到隔壁句」常常分在兩次存檔。上一次收尾（settlePlan）換掉的位置，
// 值還是當時寫進去的那個（沒被別的修改蓋掉）就換回收尾前的 "#N@詞"，這一次重播時詞才跟得過去（074）；跟不過去會再收尾一次
export const getIn = (o, path) => path.reduce((v, k) => (v == null ? undefined : v[k]), o);
function setIn(o, path, val) {
  if (!path.length) return val;
  const [k, ...rest] = path;
  const cur = o?.[k];
  const nx = setIn(cur, rest, val);
  if (nx === cur) return o;
  if (Array.isArray(o)) { const a = [...o]; a[k] = nx; return a; }
  return { ...o, [k]: nx };
}
export function restoreSettled(plan, entries) {
  let out = plan;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || !Array.isArray(e.path) || typeof e.from !== 'string' || getIn(out, e.path) !== e.to) continue;
    out = setIn(out, e.path, e.from);
  }
  return out;
}

const TIME_KEYS = new Set(['from', 'to', 'at', 'until']);
const SKIP_KEYS = new Set(['vars', 'note', 'anchor', 'css', 'src', 'label', 'id', 'type', 'scene', 'fx', 'layout']);
// media 的 clicks：["#236+0.2", "#240"]；093：混著相對秒數（"+0.6"、"12.5"）也算——裡面的 #N 要跟著換，相對秒數原樣留著
const isRefList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && (parseRef(x) || /^[+-]?\d+(\.\d+)?$/.test(x.trim()))) && v.some((x) => parseRef(x));
const ATTRS_TAIL = /\s*[｜|]\s*((?:[\w.-]+=(?:"[^"]*"|\S+)\s*)+)$/;
const ATTR_AT = /(^|\s|[｜|])at=(?:"([^"]*)"|(\S+))/;   // at="#12@Claude Code"（有空格的詞要加引號）

function mapTimeValue(v, fn) {
  const r = parseRef(v);
  if (!r) return v;
  const o = fn(r);
  return !o || sameRef(o, r) ? v : fmtRef(o);
}
// 清單項目寫成字串時，at 寫在「｜at=#19」裡
function mapAttrAt(s, fn) {
  const m = String(s).match(ATTRS_TAIL);
  if (!m) return s;
  const head = s.slice(0, m.index), tail = s.slice(m.index);
  const t2 = tail.replace(ATTR_AT, (all, pre, qv, bare) => (qv !== undefined ? `${pre}at="${mapTimeValue(qv, fn)}"` : `${pre}at=${mapTimeValue(bare, fn)}`));
  return t2 === tail ? s : head + t2;
}
function mapItem(item, fn) {
  if (typeof item === 'string') return mapAttrAt(item, fn);
  if (!isObj(item)) return item;
  let out = null;
  for (const [k, v] of Object.entries(item)) {
    // at 這類時間欄位，和整串剛好是句號寫法的字串欄位（fill.json type "at" 的 noteAt…）；夾在文字裡的 #1 不動
    if (!TIME_KEYS.has(k) && typeof v !== 'string') continue;
    const nv = mapTimeValue(v, fn);
    if (nv !== v) { out ??= { ...item }; out[k] = nv; }
  }
  return out ?? item;
}
function mapSlots(slots, fn) {
  let out = null;
  for (const [k, v] of Object.entries(slots)) {
    let nv = v;
    if (Array.isArray(v)) { const a = v.map((x) => mapItem(x, fn)); if (a.some((x, i) => x !== v[i])) nv = a; }
    else if (isObj(v)) nv = mapItem(v, fn);             // 例如 QA 的 "a": { "text": "…", "at": "#14" }
    // 字串：整串剛好是句號寫法（#N、#Ne、#N±秒、#N@詞）＝模板的時間欄位（fill.json type "at"：openAt、hitAt、path、flow…），
    // 和清單項目的 at 用同一個對應（032 P3d：以前漏掉，剪輯台改字幕後模板段的拍指到錯的句子）。文字裡夾著「#1」不動
    else if (typeof v === 'string') nv = mapTimeValue(v, fn);
    if (nv !== v) { out ??= { ...slots }; out[k] = nv; }
  }
  return out ?? slots;
}
function mapSeg(o, fn) {
  if (Array.isArray(o)) { const a = o.map((x) => mapSeg(x, fn)); return a.some((x, i) => x !== o[i]) ? a : o; }
  if (!isObj(o)) return o;
  let out = null;
  for (const [k, v] of Object.entries(o)) {
    let nv = v;
    if (TIME_KEYS.has(k)) nv = mapTimeValue(v, fn);
    else if (k === 'beats' && isObj(v)) {
      const b = Object.fromEntries(Object.entries(v).map(([bk, bv]) => [bk, mapTimeValue(bv, fn)]));
      nv = Object.keys(b).some((bk) => b[bk] !== v[bk]) ? b : v;
    } else if (k === 'slots' && isObj(v)) nv = mapSlots(v, fn);
    else if (SKIP_KEYS.has(k) || k === 'edit') nv = v;
    else if (isRefList(v)) { const a = v.map((x) => mapTimeValue(x, fn)); nv = a.some((x, i) => x !== v[i]) ? a : v; }
    else if (v && typeof v === 'object') nv = mapSeg(v, fn);   // media 的 moves／marks／lens
    if (nv !== v) { out ??= { ...o }; out[k] = nv; }
  }
  return out ?? o;
}
// fn(ref, segId) → 新 ref（或 null＝不動）；沒變的物件原樣回傳（=== 比得出來）
// plan.moods（第一層的情緒點，lib/moods.mjs）的 at 也換（032 P3d）；segId 寫成 moods[i]
// 085：第一層其他欄位（outro.from、sections[].at 本集地圖…）也照同一套換；segId 寫成欄位名稱。edit（秒數）、captionMarks（remapPlanMarks）不在這裡
const TOP_OWN = new Set(['scenes', 'moods', 'captionMarks', 'edit']);
export function mapPlanTimes(plan, fn) {
  if (!isObj(plan) || !Array.isArray(plan.scenes)) return plan;
  let top = null;
  for (const [k, v] of Object.entries(plan)) {
    if (TOP_OWN.has(k) || !v || typeof v !== 'object') continue;
    const nv = mapSeg(v, (r) => fn(r, k));
    if (nv !== v) { top ??= {}; top[k] = nv; }
  }
  if (top) plan = { ...plan, ...top };
  const scenes = plan.scenes.map((s) => mapSeg(s, (r) => fn(r, isObj(s) ? s.id : null)));
  const moods = Array.isArray(plan.moods) ? plan.moods.map((m, i) => {
    if (!isObj(m) || typeof m.at !== 'string') return m;
    const at = mapTimeValue(m.at, (r) => fn(r, `moods[${i}]`));
    return at === m.at ? m : { ...m, at };
  }) : plan.moods;
  const scenesChanged = scenes.some((s, i) => s !== plan.scenes[i]);
  const moodsChanged = Array.isArray(moods) && moods.some((m, i) => m !== plan.moods[i]);
  if (!scenesChanged && !moodsChanged) return plan;
  return { ...plan, ...(scenesChanged ? { scenes } : {}), ...(moodsChanged ? { moods } : {}) };
}
// 038 重點字幕（plan.captionMarks 的句號）在這一步之後變成什麼：marks＝[6, 7, 13]（數字），cues＝這一步之前的字幕
//   分割第 k 句：兩半都是重點；插入：後面的順延；合併 k、k+1：任一句是重點，合併後就是重點；刪除第 k 句：標記拿掉
// 沒變回傳同一個陣列（=== 比得出來）；本來就對不到的句號不動
export function remapMarks(marks, op, cues) {
  if (!Array.isArray(marks) || !marks.length || !STRUCT.has(op?.op)) return marks;
  const k = op.op === 'insert' ? (op.after === 0 ? -1 : cues.findIndex((c) => c.n === op.after)) : cues.findIndex((c) => c.n === op.n);
  if (k < 0 && op.op !== 'insert') return marks;
  const out = [];
  for (const n of marks) {
    const idx = cues.findIndex((c) => c.n === n);
    if (idx < 0) out.push(n);
    else if (op.op === 'split') out.push(...(idx === k ? [k + 1, k + 2] : [idx > k ? idx + 2 : idx + 1]));
    else if (op.op === 'insert') out.push(idx > k ? idx + 2 : idx + 1);
    else if (op.op === 'merge') out.push(idx > k ? idx : idx + 1);
    else if (idx !== k) out.push(idx > k ? idx : idx + 1);
  }
  const next = [...new Set(out)].sort((a, b) => a - b);
  return next.length === marks.length && next.every((n, i) => n === marks[i]) ? marks : next;
}
// 047 只標幾個字（"#N@詞"）在這一步之後變成什麼：詞跟著文字走（和綁句的 "#N@詞" 同一套 remapKwRef：分割時跟到有那幾個字的那一半）；
// 那一句被刪掉就拿掉。w＝{ n, word }；回傳 { n, word } 或 null
export function remapWordMark(w, op, cues) {
  if (!STRUCT.has(op?.op)) return w;
  const idx = cues.findIndex((c) => c.n === w.n);
  if (idx < 0) return w;
  if (op.op === 'delete' && idx === cues.findIndex((c) => c.n === op.n)) return null;
  return { n: remapKwRef({ n: w.n, end: false, off: 0, kw: w.word, kwFull: w.word }, op, cues, idx).n, word: w.word };
}
const MARK = /^#(\d+)(?:@(.+))?$/;
// plan.json 的寫法（["#6", "#7@關鍵詞"]）照同一套換；全部被刪掉時拿掉整個欄位。格式不對的不動（build 會報 ✖）
function remapPlanMarks(plan, op, cuesBefore) {
  const v = plan?.captionMarks;
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && MARK.test(x))) return plan;
  const hit = v.map((x) => MARK.exec(x));
  const nums = hit.filter((m) => m[2] === undefined).map((m) => Number(m[1]));
  const words = hit.filter((m) => m[2] !== undefined).map((m) => ({ n: Number(m[1]), word: m[2] }));
  const next = remapMarks(nums, op, cuesBefore);
  const nextW = words.map((w) => remapWordMark(w, op, cuesBefore));
  if (next === nums && nextW.every((w, i) => w && w.n === words[i].n)) return plan;
  // 照句號排回一份清單：同一則整則的在前（和 lib/caption-style.mjs 的 fmtCaptionMarks 同一個順序）
  const list = [...next.map((n) => ({ n, text: `#${n}`, k: 0 })), ...nextW.filter(Boolean).map((w, i) => ({ n: w.n, text: `#${w.n}@${w.word}`, k: 1 + i }))]
    .sort((x, y) => x.n - y.n || x.k - y.k).map((x) => x.text);
  const { captionMarks, ...rest } = plan;
  return list.length ? { ...plan, captionMarks: list } : rest;
}
export function remapPlan(plan, op, cuesBefore) {
  if (!STRUCT.has(op.op)) return plan;
  return remapPlanMarks(mapPlanTimes(plan, (r) => remapRef(r, op, cuesBefore)), op, cuesBefore);
}
// plan.json 裡綁到第 n 句（#n、#ne、含 ±秒）的地方 → [{ id, ref }]
export function refsTo(plan, n) {
  const hits = [];
  mapPlanTimes(plan, (r, id) => { if (r.n === n) hits.push({ id, ref: fmtRef(r) }); return null; });
  return hits;
}

const startRefOf = (seg) => parseRef(seg?.from ?? seg?.at);
export function fixAnchors(planBefore, planAfter, cuesBefore, cuesAfter) {
  if (!Array.isArray(planAfter?.scenes)) return { plan: planAfter, changed: [] };
  const changed = [];
  const scenes = planAfter.scenes.map((s, i) => {
    const b = planBefore?.scenes?.[i];
    if (!isObj(s) || typeof s.anchor !== 'string' || !s.anchor.trim()) return s;
    const rb = startRefOf(b), ra = startRefOf(s);
    if (!rb || !ra) return s;
    const cb = cuesBefore.find((c) => c.n === rb.n), ca = cuesAfter.find((c) => c.n === ra.n);
    const na = norm(s.anchor);
    if (!cb || !ca || !na || !norm(cb.text).includes(na) || norm(ca.text).includes(na)) return s;
    const anchor = anchorFor(ca.text);
    if (!anchor || anchor === s.anchor) return s;
    changed.push(s.id);
    return { ...s, anchor };
  });
  return { plan: changed.length ? { ...planAfter, scenes } : planAfter, changed };
}

// ---------- 整串重播 ----------

// cues0＋plan0＋ops → { cues, plan, errors, structural, anchors }
export function replay(cues0, plan0, ops, { videoDur = null } = {}) {
  let cues = cues0, plan = plan0;
  const errors = [], anchors = new Set();
  let structural = false;
  if (!Array.isArray(ops)) return { cues, plan, errors: ['srt.ops 要是陣列'], structural, anchors: [] };
  for (const [j, op] of ops.entries()) {
    if (isObj(op) && op.op === 'delete' && op.bind != null) {
      // 085 不寫 bind＝綁著的時間留在原地；舊的寫法 prev／next 照舊
      const k = cues.findIndex((c) => c.n === op.n);
      if (!['prev', 'next'].includes(op.bind)) { errors.push('delete 的 bind 只能是 "prev"、"next"，或不寫（綁著的時間留在原本那一刻）'); break; }
      if (refsTo(plan, op.n).length) {
        if (op.bind === 'prev' && k === 0) { errors.push(`第 ${op.n} 句是第一句，沒有前一句可以改綁 → 改綁後一句`); break; }
        if (op.bind === 'next' && k === cues.length - 1) { errors.push(`第 ${op.n} 句是最後一句，沒有後一句可以改綁 → 改綁前一句`); break; }
      }
    }
    const r = applyCueOp(cues, op, { videoDur });
    if (r.error) { errors.push(ops.length > 1 ? `第 ${j + 1} 個字幕操作：${r.error}` : r.error); break; }
    if (STRUCT.has(op.op)) structural = true;
    const next = stepPlan(plan, op, cues, r.cues);   // 085：句號重新對應＋詞跟著走（074）＋詞不見了綁原本那一刻
    const fx = fixAnchors(plan, next, cues, r.cues);
    fx.changed.forEach((id) => anchors.add(id));
    plan = fx.plan;
    cues = r.cues;
  }
  return { cues, plan, errors, structural, anchors: [...anchors] };
}
