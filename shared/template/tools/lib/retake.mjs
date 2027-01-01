// 093 補錄：聲音檢查找到的地方（work/voice-check.json）＋使用者在補錄台的決定與錄音（work/retakes/retakes.json）。
// 時間都是 rough.mp4 的秒數。剪掉多講的寫進 plan.json 的 edit.cuts（剪輯台的剪掉，完成影片、字卡、字幕都會跟著接起來）。
//
//   補錄（2026-12-03 起預設「疊上去」）：新錄音先加速成這集的語速（檔名 _x1.1）、音量對齊前後句，再盡量變速成放得進原本那一句的位置——
//     比原本長：先用掉句尾後面的停頓（RT.spareMax），還不夠才加速（最多 RT.maxFit 倍）；比原本短：放慢（最多到 RT.minFit 倍），句尾多停一下（最多 RT.blankMax 秒）。
//     和上一句、下一句之間都至少留 RT.headGap／RT.tailGap 秒（原本連著講的：講話的部分放快一點、前後補安靜；2026-12-14）。
//     放得進去（take.overlay）：套用時只記在 retakes.json（applied.retake.overlay），rough.mp4、底片、去背都不動；build 把原本那一句的底片切成不出聲的一支、
//     新錄音另外放一條 <audio>（overlayRetakes → lib/plan.mjs editFootage → overlayAssets 對底片的前後句再對一次音量）。後面的字卡、動畫都不用移。
//     放不進去、或使用者選「正常語速」（2026-12-03 晚起）：一樣疊上去，另外在 plan.json 的 edit.stretch 記一筆——完成影片裡那一句的畫面照比例變速成
//     新錄音的長度（data-playback-rate），後面跟著移；rough.mp4、底片都不重做，套用幾秒就好。逐字稿的新詞照比例放回 rough 秒數。
//     變速超出 0.1–10 倍時才照舊接進 rough.mp4（lib/retake-ripple.mjs；要重做初剪和底片）。
//
//   readState(project) / writeState(project, st)       work/retakes/retakes.json
//   listItems(P)                    → 補錄台的清單：聲音檢查的每一處＋手動加的，帶上決定與錄音
//   addManual(P, { from: n, to: n }) → 手動加一處（剪輯台選幾句字幕按補錄）
//   decide(P, id, body)             → { action: 'retake'|'text'|'cut'|'ok'|null, texts?, cut?, use? }：記決定（還沒套用）
//   addTake(P, id, wavBuf, opts)    → 存一次錄音、處理（去頭尾、加速、對音量、對齊長度）、檢查 → take
//   importTake(P, file, opts)       → 114 匯入錄好的音檔（手機、別的軟體錄的）：照聽寫找到是哪幾句（檔名＝完成影片時間），只講到一句的一部分就只換那一部分；處理同 addTake
//   applyPending(P, opts)           → 套用所有決定好的：字幕、edit.cuts、補錄清單、逐字稿；回傳摘要
//   revertItem(P, id)               → 還原一處（已套用的拿掉）
//   appliedRetakes(project)         → build 用：[{ id, from, to, len, file }]
//   retakeKey(project)              → 底片戳記用（補錄換了就重新編碼）
//   spliceRetakes(raw, list, opts)  → 就地改 f32le PCM：原本那一段靜音（頭尾淡化）、新錄音放進去
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseSrt } from './srt.mjs';
import { normText, r3, clock1 } from './time.mjs';
import { timeMap } from './edit.mjs';
import { coverLead } from './cover-open.mjs';
import { foldZh, toTrad } from './zh.mjs';
import { envelope } from './speech.mjs';
import { readCheck, speedOf, alignChars, charsOfCues, charsOfWords } from './voicecheck.mjs';
import { writeAtomic } from './atomic.mjs';
import { cjkSpace } from '../editor/text.mjs';

export const RT = Object.freeze({
  fade: 0.015,       // 接點淡入淡出（和剪接點微淡化一樣 15 ms）
  pad: 0.08,         // 新錄音頭尾去掉空白後留多少
  maxTempo: 1.15,    // （舊）
  autoFit: 1.25,     // 加速超過這麼多才放得進去：照樣放進去，但提醒聽起來可能會趕
  maxFit: 1.5,       // 新錄音變速放進原本的長度：最多加速幾倍（再快就放不進去：改照正常語速，後面跟著移）
  spareMax: 0.5,     // 新錄音比原本長：先用掉句尾後面的停頓，最多用這麼多秒
  blankMax: 0.5,     // 新錄音比原本短：放慢之後句尾最多多停這麼多秒（再短就後面往前移）
  endDb: 28,         // 最大聲往下幾 dB 算講完（新錄音、原本都用這個，字尾才收得一樣快）
  minFit: 0.9,       // 最多放慢到幾倍（再慢聽得出來拖拍；再短就後面往前移，不留空白）
  slackCut: 0.25,    // 短了多少秒以上才把空白剪掉
  breath: 0.12,      // 剪空白時留一點換氣
  pauseKeep: 0.15,   // 用掉後面的停頓時，和下一句之間至少留多少
  tailGap: 0.1,      // 新錄音講完到下一句開口至少留這麼多秒（原本連著講、中間停不到這麼久時，新錄音放快一點把空隙讓出來；使用者 2026-12-14：「至少要有 0.1 秒左右的空隙」）
  clickMax: 0.06,    // 錄音頭尾短過這麼多秒的聲音是按鍵、滑鼠聲（一個字最短也有 0.08 秒左右）：去頭尾時拿掉
  headGap: 0.1,      // 上一句講完到新錄音開口至少留這麼多秒（同上；使用者 2026-12-14：「距離前面是否也需要 0.1 秒呢」）
  rate: 48000,
  maxGain: 18,       // 音量對齊最多調幾 dB
  limitDb: -1.5,     // 對齊音量之後尖峰壓到這裡（限幅器，整體響度不變）：原本的人聲壓得比較平，新錄音的尖峰加大就會爆音
  nearSec: 3,        // 音量對齊看前後各幾秒的人聲
  nearMin: 0.6,      // 前後真的在講話的時間不到這麼多秒：改對原本那一句
  maxTakeSec: 120,
});
export const ACTIONS = ['retake', 'text', 'cut', 'ok'];
const r1 = (x) => Math.round(x * 10) / 10;
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export const retakeDir = (project) => path.join(project, 'work', 'retakes');
export const stateFile = (project) => path.join(retakeDir(project), 'retakes.json');
export function readState(project) {
  try { const s = JSON.parse(fs.readFileSync(stateFile(project), 'utf8')); if (s && typeof s.items === 'object') return s; } catch { /* 沒有或壞了就從頭 */ }
  return { version: 1, items: {}, ignored: [] };
}
export function writeState(project, st) {
  fs.mkdirSync(retakeDir(project), { recursive: true });
  writeAtomic(stateFile(project), `${JSON.stringify(st, null, 2)}\n`);
}
const cuesOf = (P) => (fs.existsSync(P.srt) ? parseSrt(fs.readFileSync(P.srt, 'utf8')) : []);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// 這一處現在的字幕（句號可能因為分割、合併變了：用文字找回來，找不到就用原本的句號）
function locate(cues, it) {
  const want = (it.text || []).map((t) => normText(t));
  if (want.length) {
    for (let k = 0; k + want.length <= cues.length; k++) {
      if (want.every((w, i) => normText(cues[k + i].text) === w)) return cues.slice(k, k + want.length);
    }
  }
  const a = it.cues?.[0], b = it.cues?.[1] ?? a;
  return cues.filter((c) => c.n >= a && c.n <= b);
}

// 補錄台的清單
export function listItems(P) {
  const st = readState(P.project), vc = readCheck(P.project), cues = cuesOf(P), words = wordsOf(P);
  const ignored = new Set(st.ignored || []);
  const out = [];
  const seen = new Set();
  for (const x of vc?.items || []) {
    const s = st.items[x.id];
    if (!s && ignored.has(x.sig)) continue;
    if (s?.mergedInto) continue;   // 已經併進「連上下句一起錄」的那一處   // 之前說過「沒問題」的同一個差異，不再列
    out.push(merge(x, s, cues, words));
    seen.add(x.id);
  }
  for (const [id, s] of Object.entries(st.items)) if (!seen.has(id) && s.item && !s.mergedInto) out.push(merge(s.item, s, cues, words));
  // 手動加、還是空白的處（沒錄、沒決定、沒標記）和別處是同一句：不列（以前會重複加）
  const key = (x) => JSON.stringify(x.ns || x.cues);
  const busy = (x) => x.state.takes.length || x.state.action || x.state.mark || x.state.status !== 'todo';
  // 也包括整個包在別處裡面的（例：#1077 已經在 #1076–#1077 一起處理）
  const inside = (x, y) => (x.ns || []).length && (x.ns || []).every((n) => (y.ns || []).includes(n));
  const keep = out.filter((x) => !(x.kind === 'manual' && !x.part && !busy(x) && out.some((y) => y !== x && (key(y) === key(x) || inside(x, y)))));   // 只換一部分的（114 匯入）不算重複
  out.length = 0; out.push(...keep);
  // 收進這一處的已經套用的補錄：還在播、套用這一處時換掉（done＝已經換掉了；還原這一處會放回待套用）
  const folded = Object.entries(st.items).filter(([, s]) => s.mergedInto && (s.applied?.retake || s.replaced));
  for (const x of folded.length ? out : []) {
    const r = folded.filter(([, s]) => s.mergedInto === x.id).map(([id, s]) => {
      const def = vc?.items.find((v) => v.id === id) || s.item, y = def ? merge(def, s, cues) : null;
      return { id, ns: y?.ns || [], done: !s.applied };
    });
    if (r.length) x.replaces = r;
  }
  out.sort((a, b) => a.from - b.from);
  return { items: out, check: vc ? { createdAt: vc.createdAt, passes: vc.passes, total: vc.items.length } : null, speed: speedOf(P.project) };
}
// 字幕和字幕之間，錄音還講了沒有字幕的話（例：唸出提示詞）：補錄台要讓人看得到，前後聽才不會覺得對不上
let wordsCache = null;
function wordsOf(P) {
  const f = path.join(P.project, 'work', 'transcript.json');
  try { const m = fs.statSync(f).mtimeMs; if (wordsCache?.f !== f || wordsCache.m !== m) wordsCache = { f, m, w: JSON.parse(fs.readFileSync(f, 'utf8')) }; return wordsCache.w; } catch { return []; }
}
function unsubtitled(words, a, b) {
  if (!(b - a > 0.6)) return null;
  const t = words.filter((w) => +w.start >= a - 0.05 && +w.end <= b + 0.05).map((w) => w.text).join('');
  return [...normText(t)].length >= 4 ? toTrad(t) : null;
}
function merge(x, s, cues, words = []) {
  const cur = locate(cues, x);
  const k0 = cur.length ? cues.indexOf(cur[0]) : -1, k1 = cur.length ? cues.indexOf(cur[cur.length - 1]) : -1;
  const pick = (c) => (c ? { n: c.n, text: c.text, start: c.start, end: c.end } : null);
  // 114 只換一句的一部分（x.part，rough 秒數）：起點在第一句裡、終點在最後一句裡，其他照整句
  const c0 = cur[0], c1 = cur[cur.length - 1], p = x.part;
  const from = c0 && p?.from != null ? Math.min(Math.max(p.from, c0.start), c0.end) : c0?.start;
  const to = c1 && p?.to != null ? Math.max(Math.min(p.to, c1.end), c1.start) : Math.max(c1?.end ?? 0, x.to ?? 0);
  const now = cur.length ? { cues: [c0.n, c1.n], ns: cur.map((c) => c.n), from, to, textNow: cur.map((c) => c.text), prev: pick(cues[k0 - 1]), next: pick(cues[k1 + 1]) } : {};
  if (now.prev) now.beforeExtra = unsubtitled(words, now.prev.end, now.from);
  if (now.next) now.afterExtra = unsubtitled(words, now.to, now.next.start);
  return { ...x, ...now, state: s ? publicState(s) : { status: 'todo', action: null, takes: [] } };
}
const publicState = (s) => ({ mark: s.mark?.on ? { note: s.mark.note || '', at: s.mark.at } : null, status: s.status || 'todo', action: s.action ?? null, texts: s.texts ?? null, cut: s.cut ?? null, use: s.use ?? null, takes: s.takes || [], applied: s.applied ? { at: s.applied.at, baked: !!s.applied.retake?.baked, take: s.applied.retake?.take ?? null } : null, redo: !!s.redo, say: s.say ?? null, error: s.error ?? null });

// 剪輯台選幾句字幕按「補錄」：手動加一處
// part（114 匯入音檔用）：{ from, to, text }＝只換第一句後半起、最後一句前半止（rough 秒數；text＝那一部分的字，聽寫檢查照它比），沒給＝整句
export function addManual(P, { from, to, mark = false, note = '', part = null, why = null }) {
  const cues = cuesOf(P).filter((c) => c.n >= from && c.n <= (to ?? from));
  if (!cues.length) throw fail(`字幕沒有第 ${from} 句`);
  const text = cues.map((c) => c.text);
  const same = part ? null : listItems(P).items.find((x) => !x.part && JSON.stringify(x.ns || [x.cues?.[0]]) === JSON.stringify(cues.map((c) => c.n)));
  if (same) { if (mark) setMark(P, same.id, { on: true, note }); return same.id; }   // 不重複加
  const id = `m${createHash('sha1').update(text.join('／') + (part ? `@${r3(part.from)}-${r3(part.to)}` : '')).digest('hex').slice(0, 8)}`;
  const st = readState(P.project);
  st.items[id] ??= { status: 'todo', takes: [] };
  delete st.items[id].mergedInto;   // 同一段字幕以前加過又收起來（移掉一句後再加回）：重新列出來
  if (mark) st.items[id].mark = { on: true, note: String(note || '').slice(0, 200), at: new Date().toISOString() };
  st.items[id].item = { id, sig: id, cues: [cues[0].n, cues[cues.length - 1].n], ns: cues.map((c) => c.n), from: part ? r3(part.from) : cues[0].start, to: part ? r3(part.to) : cues[cues.length - 1].end, kind: 'manual', camera: false, text, heard: '', words: [], why: why || '在剪輯台選的', suggest: 'retake', cut: null, diff: text.map((t) => [{ t: '=', s: t }]) };
  if (part) st.items[id].item.part = { from: r3(part.from), to: r3(part.to), text: String(part.text || '') };
  writeState(P.project, st);
  return id;
}

// 補錄台直接改字幕（馬上存，和剪輯台改字一樣：#N@詞 跟著字走）。deps 同 applyPending
export function editSubtitle(P, { n, text }, deps) {
  const t = cjkSpace(String(text ?? '').trim());   // 中文和英文、數字之間補半形空格
  if (!Number.isInteger(n)) throw fail('要給字幕的句號');
  if (!t) throw fail('字幕不能是空的');
  const srtText = fs.readFileSync(P.srt, 'utf8');
  const planText = fs.existsSync(P.plan) ? fs.readFileSync(P.plan, 'utf8') : null;
  const r = deps.save(planText ?? '{ "version": 1 }\n', { srt: { ops: [{ op: 'set', n, text: t }] } }, { videoDur: deps.videoDur ?? null, srtText });
  if (r.errors?.length) throw fail(r.errors.join('；'));
  // 寫之前再看一次：期間被別人（剪輯台、AI）改過就不寫
  if (fs.readFileSync(P.srt, 'utf8') !== srtText || (planText != null && fs.readFileSync(P.plan, 'utf8') !== planText)) throw fail('字幕或 plan.json 剛被別的地方改過 → 重新整理補錄台再改一次', 409);
  if (planText != null && r.text != null) writeAtomic(P.plan, r.text);
  if (r.srtText != null) writeAtomic(P.srt, r.srtText);
  const cue = (r.cues || []).find((c) => c.n === n);
  return { n, text: cue?.text ?? t, anchors: r.anchors?.length || 0 };
}

// 已經套用的補錄（還在播的，包括收進別處、等新的那一處套用才換掉的）：[{ id, ns, from, to }]（rough 秒數；錄音的範圍可能比字幕寬，取兩者的聯集）
function liveRetakes(P, st = readState(P.project)) {
  const vc = readCheck(P.project), cues = cuesOf(P), out = [];
  for (const [id, s] of Object.entries(st.items)) {
    const r = s.applied?.retake;
    if (!r) continue;
    const def = vc?.items.find((x) => x.id === id) || s.item;
    if (!def) continue;
    const x = merge(def, s, cues);
    if (!(x.ns || []).length) continue;
    const a = r.baked ? x.from : Math.min(x.from, r.from ?? x.from), b = r.baked ? x.to : Math.max(x.to, r.to ?? x.to);
    out.push({ id, ns: x.ns, from: a, to: b });
  }
  return out;
}
const COVER_TOL = 0.15;
// y 整個在 nu 的範圍裡：句號都在裡面；nu 只換一句的一部分（part，114 匯入）時，時間也要在裡面
function inside(y, nu) {
  const ns = new Set(nu.ns || []);
  if (!(y.ns || []).length || !y.ns.every((n) => ns.has(n))) return false;
  return !nu.part || (y.from >= nu.from - COVER_TOL && y.to <= nu.to + COVER_TOL);
}
const touches = (y, nu) => (y.ns || []).some((n) => (nu.ns || []).includes(n));
const nsLabel = (ns) => `#${ns[0]}${ns.length > 1 ? `–#${ns[ns.length - 1]}` : ''}`;
const overlapMsg = (list) => `${list.map((y) => nsLabel(y.ns)).join('、')} 已經套用了補錄，這個範圍只包到它的一部分（套用會疊兩層聲音）→ 範圍要把它整個包進來，或先在補錄台還原那一處`;
// 要加的範圍（句號 from–to；part＝只換一部分）只包到已經套用的補錄的一部分：擋下來（「＋ 一起錄」、匯入用；整個包住的沒關係，套用時換掉）
export function checkApplied(P, { from, to = from, part = null }) {
  const cs = cuesOf(P).filter((c) => c.n >= from && c.n <= to);
  if (!cs.length) return;
  const nu = { ns: cs.map((c) => c.n), from: part ? part.from : cs[0].start, to: part ? part.to : cs[cs.length - 1].end, part };
  const bad = liveRetakes(P).filter((y) => touches(y, nu) && !inside(y, nu));
  if (bad.length) throw fail(overlapMsg(bad), 409);
}

// 標記講錯（先不錄，之後匯出 txt 交給別人或 AI 重錄）
// 「連上下句一起錄」：新的那一處包住的原本幾處收起來（不列、取消待套用；錄音檔留著）
//   已經套用的補錄也收進來，但照常播：新的那一處錄好、套用時才換掉（applyPending）；改字幕、剪掉的套用不動
//   nu 只換一部分（part）：時間沒整個在裡面的那幾處留著（那一句沒換到的部分可能還要處理）
export function mergeInto(P, newId) {
  const { items } = listItems(P);
  const nu = items.find((x) => x.id === newId);
  if (!nu) return [];
  const range = new Set(nu.ns || []);
  const st = readState(P.project), done = [];
  const live = new Map(liveRetakes(P, st).map((y) => [y.id, y]));
  for (const x of items) {
    if (x.id === newId || !(x.ns || []).length || !x.ns.every((n) => range.has(n))) continue;
    const s = st.items[x.id] ??= { status: 'todo', takes: [] };
    if (s.applied) {
      if (!live.has(x.id) || !inside(live.get(x.id), nu)) continue;
      if (s.redo) { delete s.redo; s.status = 'applied'; s.action = s.applied.action ?? 'retake'; s.use = s.applied.retake?.take ?? s.use; }   // 已套用又選了重錄的：改成一起錄，重錄取消
    } else if (nu.part && !inside({ ns: x.ns, from: x.from, to: x.to }, nu)) continue;
    if (s.mark && !st.items[newId]?.mark) (st.items[newId] ??= { status: 'todo', takes: [] }).mark = s.mark;   // 標記帶過去
    s.mergedInto = newId; if (s.status === 'pending') { s.status = 'todo'; s.use = null; s.action = null; }
    done.push(x.id);
  }
  writeState(P.project, st);
  return done;
}

// 「－上一句／－下一句」：一起錄的範圍從頭或尾拿掉一句（只能從兩端拿，中間不會空一句）。
//   收起來的原本幾處先放回來，再照新的範圍：一句以上＝手動一處（範圍內的原本幾處再收進去）；剩一句而原本就有那一句的處＝直接用它。
//   舊的這一處：手動加、沒錄過的刪掉；其他（聲音檢查找到的、錄過的）收進新的那一處（錄音檔留著）。標記帶過去。回傳新的 id
export function shrinkItem(P, id, end) {
  if (end !== 'first' && end !== 'last') throw fail('要說拿掉哪一端：first（上一句）或 last（下一句）');
  const x = listItems(P).items.find((y) => y.id === id);
  if (!x) throw fail('找不到這一處（重新整理補錄台再試）', 404);
  const ns = x.ns || [];
  if (ns.length < 2) throw fail('這一處只剩一句，不能再拿掉');
  if (x.state.applied) throw fail('這一處已經套用了：要連上下句一起重錄按「＋ 一起錄」；要拿掉一句先按「還原」');
  const keep = end === 'first' ? ns.slice(1) : ns.slice(0, -1);
  const st = readState(P.project);
  const old = st.items[id] ??= { status: 'todo', takes: [] };
  for (const s of Object.values(st.items)) if (s.mergedInto === id) delete s.mergedInto;
  const mark = old.mark;
  if (old.item?.kind === 'manual' && !(old.takes || []).length) delete st.items[id];
  else { old.mergedInto = '_shrunk'; delete old.mark; if (old.status === 'pending') { old.status = 'todo'; old.use = null; old.action = null; } }
  writeState(P.project, st);
  const one = keep.length === 1 ? listItems(P).items.find((y) => JSON.stringify(y.ns || []) === JSON.stringify(keep)) : null;
  const nid = one ? one.id : addManual(P, { from: keep[0], to: keep[keep.length - 1] });
  if (!one && keep.length > 1) mergeInto(P, nid);
  if (mark?.on) setMark(P, nid, { on: true, note: mark.note || '' });
  return nid;
}

export function setMark(P, id, { on = true, note = '' } = {}) {
  findItem(P, id);
  const st = readState(P.project);
  const s = st.items[id] ??= { status: 'todo', takes: [] };
  if (on) s.mark = { on: true, note: String(note || '').slice(0, 200), at: s.mark?.at || new Date().toISOString() };
  else delete s.mark;
  writeState(P.project, st);
  return publicState(s);
}
export const marksFile = (project) => path.join(project, 'work', 'reports', '補錄標記.txt');
// 匯出標記：純文字，每一處一段——第一行「第 N 句（時間）」記是哪一句，接著上一句、標記的句子、下一句，最後一行是備註（有寫才有）
export function exportMarks(P) {
  const cues = cuesOf(P), idx = new Map(cues.map((c, i) => [c.n, i]));
  const { items } = listItems(P);
  const marked = items.filter((x) => x.state.mark);
  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const blocks = marked.map((x) => {
    const a = idx.get(x.ns?.[0] ?? x.cues[0]), b = idx.get(x.ns?.at(-1) ?? x.cues[1]);
    if (a == null || b == null) return null;
    const L = [`第 ${cues[a].n}${b > a ? `–${cues[b].n}` : ''} 句（${clock(cues[a].start)}）`];
    if (a > 0) L.push(`上一句：${cues[a - 1].text}`);
    for (let i = a; i <= b; i++) L.push(`要重錄：${cues[i].text}`);
    if (b < cues.length - 1) L.push(`下一句：${cues[b + 1].text}`);
    if (x.state.mark.note) L.push(`備註：${x.state.mark.note}`);
    return L.join('\n');
  }).filter(Boolean);
  const text = blocks.join('\n\n') + (blocks.length ? '\n' : '');
  const file = marksFile(P.project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return { file, text, count: blocks.length };
}

function findItem(P, id) {
  const { items } = listItems(P);
  const it = items.find((x) => x.id === id);
  if (!it) throw fail('找不到這一處（聲音檢查重跑過？重新整理補錄台）', 404);
  return it;
}

// 記決定：action＝retake（補錄，要選一次錄音）、text（字幕改成 texts）、cut（剪掉 cut.from–cut.to）、ok（沒問題，不再列）、null（還沒決定）
export function decide(P, id, body = {}) {
  const it = findItem(P, id);
  const st = readState(P.project);
  const s = st.items[id] ??= { status: 'todo', takes: [] };
  // 已經套用的：可以再錄、改選新錄的那一次（使用者 2026-12-04：「補錄完成確定的，可以自己再要求補錄」），套用時換掉舊的；改成別種處理才要先還原
  if (s.status === 'applied') {
    const use = body.use ?? null, now = s.applied?.retake?.take ?? null;
    if (body.action === 'retake' && (use == null || use === now)) { delete s.redo; s.use = now ?? s.use; writeState(P.project, st); return publicState(s); }   // 選回原本套用的那一次＝不重錄
    if (body.action !== 'retake' || !s.takes.some((x) => x.n === use)) throw fail('這一處已經套用了：要重錄就再錄一次、選用新的那一次（套用時換掉）；要改成別的處理先按「還原」', 409);
    s.redo = true;
  }
  const action = body.action ?? null;
  if (action != null && !ACTIONS.includes(action)) throw fail(`沒有「${action}」這種處理方式`);
  s.action = action;
  if (body.say != null) s.say = String(body.say).slice(0, 400);
  if (action === 'text') {
    const texts = Array.isArray(body.texts) ? body.texts.map((t) => String(t ?? '').trim()) : null;
    if (!texts || texts.length !== (it.ns?.length ?? 1) || texts.some((t) => !t)) throw fail(`要給 ${it.ns?.length ?? 1} 句字幕的新文字（不能是空的）`);
    s.texts = texts;
  }
  if (action === 'cut') {
    const c = body.cut ?? it.cut;
    if (!c || !isNum(c.from) || !isNum(c.to) || c.to - c.from < 0.1) throw fail('要剪的範圍不對（至少 0.1 秒）');
    s.cut = { from: r3(c.from), to: r3(c.to) };
  }
  if (action === 'retake') {
    const use = body.use ?? s.use;
    if (use != null && !s.takes.some((t) => t.n === use)) throw fail(`沒有 Take ${use}`);
    if (use != null) s.use = use;
    if (s.use == null) { s.status = s.applied ? 'applied' : 'todo'; delete s.redo; writeState(P.project, st); return publicState(s); }
    const t = s.takes.find((x) => x.n === s.use);
    if (t && !t.fits) throw fail(`Take ${t.n} 太長，放不進原本的位置（${t.why}）→ 再錄一次，講快一點或少講幾個字`);
  }
  if (action === 'ok') {
    st.ignored = [...new Set([...(st.ignored || []), it.sig])];
    s.status = 'done';
  } else if (action === 'text' && body.now) s.status = 'done';   // 字幕已經直接改好了（補錄台的「字幕改成錄音講的」），不用再套用
  else s.status = action ? 'pending' : 'todo';
  writeState(P.project, st);
  return publicState(s);
}

// ---------- 錄音處理 ----------
const ff = (args) => {
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { maxBuffer: 1 << 28, windowsHide: true });
  if (r.error) throw r.error.code === 'ENOENT' ? new Error('找不到 ffmpeg') : r.error;
  if (r.status !== 0) throw new Error(`ffmpeg 失敗：${String(r.stderr).trim().slice(-300)}`);
  return r;
};
// 一段聲音的「說話音量」（說話那幾格的平均 dB）與底噪（第 10 百分位）
export function levels(db) {
  if (!db.length) return { speech: -100, floor: -100, start: 0, end: 0 };
  const sorted = Float32Array.from(db).sort();
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const peak = q(0.97), floor = q(0.1);
  const th = Math.max(floor + 0.35 * (peak - floor), peak - 30);
  const voiced = [...db].filter((v) => v > th);
  const speech = voiced.length ? 10 * Math.log10(voiced.reduce((s, v) => s + 10 ** (v / 10), 0) / voiced.length) : -100;
  let start = 0, end = db.length;
  while (start < db.length && db[start] <= th) start++;
  while (end > start && db[end - 1] <= th) end--;
  return { speech: r3(speech), floor: r3(floor), peak: r3(peak), start, end, th };
}
const envOf = (file, from = null, to = null, tmpDir) => {
  if (from == null) return envelope(file);
  const clip = path.join(tmpDir, `.ctx-${process.pid}-${Date.now()}.wav`);
  try { ff(['-ss', String(Math.max(0, from)), '-to', String(to), '-i', file, '-vn', '-ac', '1', '-ar', '16000', clip]); return envelope(clip); } finally { try { fs.rmSync(clip, { force: true }); } catch { /* 留著也沒關係 */ } }
};
// 前後句的說話音量：file 的 [from − RT.nearSec, to + RT.nearSec]，扣掉 [from, to] 本身（要換掉的那一句常常就是念得小聲、含糊的那一句，不拿它當標準）
// → { speech, floor, voiced（前後真的在講話的秒數）, all（含那一句的整段，量底噪用）}
export function nearLevels(file, from, to, tmpDir) {
  const c0 = Math.max(0, from - RT.nearSec), env = envOf(file, c0, to + RT.nearSec, tmpDir);
  const out = [];
  for (let i = 0; i < env.db.length; i++) { const t = c0 + i * env.hop; if (t < from - 0.05 || t > to + 0.05) out.push(env.db[i]); }
  const l = levels(out);
  return { speech: l.speech, floor: l.floor, voiced: r3(out.filter((v) => v > l.th).length * env.hop), all: levels(env.db) };
}
// 響度（LUFS：K 加權＋閘門，和平台、耳朵的聽感一樣）：file 的幾段（[[起, 迄], …]；不給＝整個檔）接起來量（單聲道當左右都放）。
// 「說話那幾格的平均能量」不管音色：換了麥克風（原本的人聲比較亮、新錄音比較悶）能量一樣、聽起來還是小約 2 dB，所以音量對齊改用這個。
// 量不到（太短：不到 0.4 秒、太安靜）回 null：呼叫的地方退回舊的量法
export function lufsOf(file, ranges = null) {
  const segs = ranges ? ranges.map(([a, b]) => [Math.max(0, a), b]).filter(([a, b]) => b - a > 0.05) : null;
  if (ranges && !segs.length) return null;
  const args = ['-hide_banner', '-nostats'];
  // 單聲道當成左右兩聲道都放（dualmono：補錄的單聲道在成片裡就是左右都放），立體聲照原樣量——兩邊才比得起來。
  //   （2026-12-14 以前是「轉單聲道再量」，但 aformat 接 ebur128 時沒有真的轉：立體聲的底片照兩聲道量、單聲道的補錄照一聲道量，
  //    差 3 dB，補錄就被多加 3 dB，比前後句大聲；使用者：「響度沒有跟前後句相符」）
  const EBU = 'ebur128=framelog=quiet:dualmono=true';
  if (!segs) args.push('-i', file, '-vn', '-af', EBU);
  else {
    for (const [a, b] of segs) args.push('-ss', String(r3(a)), '-t', String(r3(b - a)), '-i', file);
    args.push('-filter_complex', `${segs.map((_, i) => `[${i}:a:0]`).join('')}concat=n=${segs.length}:v=0:a=1,${EBU}`);
  }
  args.push('-f', 'null', '-');
  const r = spawnSync('ffmpeg', args, { windowsHide: true, maxBuffer: 1 << 26 });
  const m = String(r.stderr).match(/I:\s+(-?[\d.]+) LUFS/g);
  const v = m ? Number(m[m.length - 1].match(/-?[\d.]+/)[0]) : NaN;
  return Number.isFinite(v) && v > -69 ? v : null;
}
// 前後句（各 RT.nearSec 秒，不含 [from, to] 本身）的響度
// 限幅器：尖峰壓到 RT.limitDb，不會爆音，也不用為了怕爆音少加音量（那樣補錄會比前後小聲）；latency：不讓聲音晚 5 ms
const LIMITER = () => `alimiter=limit=${(10 ** (RT.limitDb / 20)).toFixed(4)}:level=false:latency=true`;
const nearLufs = (file, from, to) => lufsOf(file, [[from - RT.nearSec, from - 0.05], [to + 0.05, to + RT.nearSec]]);
const peakOf = (file) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { windowsHide: true });
  const m = String(r.stderr).match(/max_volume:\s*(-?[\d.]+) dB/);
  return m ? Number(m[1]) : null;
};

// 唸的字和要講的字比：少了哪些、多了哪些、標過的詞聽不聽得到
export function textCheck(say, heard, flagged = []) {
  const A = [...normText(say)], B = [...normText(heard)];
  // 顯示用：和比對用的一樣長（normText 一個字換一個字），只是不折成簡體
  const show = (t, n) => { const d = [...String(t ?? '').normalize('NFKC').toLowerCase().replace(/[sp{P}p{S}]/gu, '')].map((c) => toTrad(c)); return d.length === n ? d : null; };
  const SA = show(say, A.length) || A, SB = show(heard, B.length) || B.map((c) => toTrad(c));
  const ops = alignChars(A, A.map((_, i) => i), B, B.map((_, j) => j * (A.length / Math.max(1, B.length))), 1e9);
  let miss = '', extra = '';
  const missRuns = [], extraRuns = [];
  for (const o of ops) {
    if (o.op === '=') { if (miss) missRuns.push(miss); if (extra) extraRuns.push(extra); miss = ''; extra = ''; continue; }
    if (o.op === 'd' || o.op === 's') miss += SA[o.i];
    if (o.op === 'i' || o.op === 's') extra += SB[o.j];
  }
  if (miss) missRuns.push(miss); if (extra) extraRuns.push(extra);
  const fh = foldZh(normText(heard));
  const words = flagged.map((w) => ({ word: w, ok: fh.includes(foldZh(normText(w))) }));
  return { missRuns, extraRuns, words, ok: !missRuns.length && !extraRuns.length };
}

// 聽寫檢查：file 轉文字和要念的字比，結果推進 checks → { heard, words }。辨識失敗不丟例外（寫一行「請自己聽一次」）
async function textCheckOf(s, it, file, asrDir, transcribe, checks) {
  const say = (s.say ?? (it.part?.text || it.text.join(''))).trim();
  let heard = '', words = null;
  try {
    const r = await transcribe(file, asrDir);
    words = (r.words || []).map((w) => ({ text: toTrad(String(w.text)), start: r3(Number(w.start)), end: r3(Number(w.end)) })).filter((w) => Number.isFinite(w.start));
    heard = words.map((w) => w.text).join('');
    const tc = textCheck(say, heard, (it.words || []).map((w) => w.sub));
    if (tc.ok) checks.push({ ok: true, text: `字都對（聽到：${heard}）` });
    else {
      if (tc.missRuns.length) checks.push({ ok: false, text: `少了「${tc.missRuns.join('」「')}」` });
      if (tc.extraRuns.length) checks.push({ ok: false, text: `多了「${tc.extraRuns.join('」「')}」` });
    }
    for (const w of tc.words) checks.push(w.ok ? { ok: true, text: `「${w.word}」這次聽得出來` } : { ok: false, text: `「${w.word}」還是聽不太出來` });
  } catch (e) { checks.push({ ok: null, text: `聽寫檢查沒做成（${String(e.message).slice(0, 80)}），請自己聽一次` }); }
  return { heard, words };
}
// 補上之後才做的聽寫檢查（addTake 的 defer）：做完寫回那一次錄音（這段時間被刪掉、重新處理過就不寫）→ 更新後的那一次錄音，或 null
export async function checkTakeText(P, id, n, transcribe) {
  const it = findItem(P, id);
  const t0 = readState(P.project).items[id]?.takes.find((t) => t.n === n);
  if (!t0 || t0.asr !== 'pending') return null;
  const dir = path.join(retakeDir(P.project), id), checks = [];
  const { heard, words } = await textCheckOf(readState(P.project).items[id], it, path.join(dir, t0.file), path.join(dir, `asr-${n}`), transcribe, checks);
  // 讀、改、寫之間沒有 await：同一個程序裡其他寫 retakes.json 的動作不會被蓋掉
  const st = readState(P.project), t = st.items[id]?.takes.find((x) => x.n === n && x.at === t0.at);
  if (!t) return null;
  t.heard = heard; t.words = words; t.checks = [...checks, ...(t.checks || []).filter((c) => !c.pending)];
  delete t.asr;
  writeState(P.project, st);
  return t;
}
// 還在等聽寫檢查的錄音：[{ id, n }]
export const pendingChecks = (project) => Object.entries(readState(project).items).flatMap(([id, s]) => (s.takes || []).filter((t) => t.asr === 'pending').map((t) => ({ id, n: t.n })));

// 存一次錄音、處理、檢查。wav：瀏覽器錄的 WAV（48 kHz 單聲道）。transcribe(file, dir) → { words }（測試可以不給：不做聽寫檢查）
// mode：'fit'＝變速塞進原本的長度、'natural'＝照正常語速（後面跟著移）、null＝自動（差不多就塞、要加速太多就照正常語速）
// replaceN：重新處理已經錄好的第 N 次（切換長度用；wav 不用給）
// 底噪：第 3 百分位（新錄音、原本都用這個）
const q3 = (db) => Float32Array.from(db).sort()[Math.floor(db.length * 0.03)];
// 原本那一句的頭尾邊界（rough 秒數）：邊界只在字幕起迄前後 0.25 秒內找「最安靜的那一刻」（兩句之間；不會越過前後句），
// 邊界之間真的在講話的部分才換掉，原本句子前後的停頓保持原樣（停頓不會變長、變短）
// → { srcA, srcB, gapBefore, gapAfter（和前後句之間停多久；量不到＝null）, thQ, W0, db, hop, lo }
export function lineBounds(P, it, { dir, cues = cuesOf(P) } = {}) {
  const from = it.from, to = it.to;
  const W0 = Math.max(0, from - 0.4), envO = envOf(P.video, W0, to + 0.4, dir), lo = levels(envO.db);
  const db = envO.db, hop = envO.hop, idx = (t) => Math.max(0, Math.min(db.length - 1, Math.round((t - W0) / hop)));
  const sm = db.map((_, i) => (db[Math.max(0, i - 1)] + db[i] + db[Math.min(db.length - 1, i + 1)]) / 3);
  const dip = (lo2, hi2) => { let best = idx(lo2); for (let i = idx(lo2); i <= idx(hi2); i++) if (sm[i] < sm[best]) best = i; return best; };
  // 不越過上一句最後一個字、下一句第一個字（字幕時間不準，句子之間又常沒停頓：只看能量會把隔壁的字頭字尾算進來）
  const nb = neighborBounds(P, it, cues);
  const lowA = Math.max(from - 0.25, nb.prevEnd != null ? nb.prevEnd - 0.01 : -Infinity), highB = Math.min(to + 0.25, nb.nextStart != null ? nb.nextStart + 0.01 : Infinity);
  // 句尾：逐字稿在這一句最後一個字講完、下一句第一個字開口之間看得到空檔（≥ 0.05 秒）時，只在最後一個字講完前後 0.1 秒內找
  //   （辨識給的開口時間常常太晚、講完的時間比較準；2026-12-14 實例：兩句只隔 0.04 秒，下一句的第一個字被辨識成晚 0.17 秒開口，
  //    它和第二個字之間又比較安靜，找到字幕交界會把下一句的第一個字一起靜音掉）。兩個字黏在一起（沒有空檔）時這個時間沒有用：照舊找到字幕交界；
  //    空檔裡逐字稿還有詞（講稿沒有的即興話，例：「分開擺｜你可以看到｜四種」）：字幕時間涵蓋那幾個詞，照舊一起換掉；
  //    那 0.2 秒裡原本的聲音沒有安靜下來（逐字稿對不上原本的聲音，例：重錄時逐字稿已經是上一次補錄的詞）：照舊
  const quiet = q3(db) ?? lo.floor, thQ = Math.max(quiet + 0.12 * (lo.peak - quiet), lo.peak - RT.endDb);
  const quietNear = (t) => { for (let k = idx(t - 0.1); k <= idx(t + 0.1); k++) if (db[k] <= thQ) return true; return false; };
  const tailAt = nb.lastEnd != null && nb.nextStart != null && nb.nextStart - nb.lastEnd >= 0.05 && nb.tailWords === 0 && quietNear(nb.lastEnd) ? nb.lastEnd : null;
  const hiB = tailAt != null ? Math.min(highB, tailAt + 0.1) : highB;
  const lowB = Math.min(hiB - 0.02, to - 0.15, tailAt != null ? tailAt - 0.1 : Infinity);
  const iA = dip(lowA, Math.max(lowA + 0.02, from + 0.15)), iB = dip(lowB, hiB);
  let i = iA; while (i < iB && db[i] <= thQ) i++;
  let j = iB; while (j > i && db[j - 1] <= thQ) j--;
  const srcA = r3(Math.max(lowA, j > i ? Math.max(W0 + iA * hop, W0 + i * hop - 0.02) : from));
  const srcB = r3(Math.min(highB, j > i ? Math.min(W0 + iB * hop, W0 + j * hop + 0.02) : to));
  // 和前後句之間停多久：不到 0.25 秒＝原本連著講（字幕在句子中間斷開），單獨重錄會像講完一句、停一下
  let kb = iA; while (kb > 0 && db[kb] <= thQ) kb--;
  let ka = iB; while (ka < db.length - 1 && db[ka] <= thQ) ka++;
  const gapBefore = kb > 0 ? r3(srcA - (W0 + kb * hop)) : null, gapAfter = ka < db.length - 1 ? r3(W0 + ka * hop - srcB) : null;
  return { srcA, srcB, gapBefore, gapAfter, thQ, W0, db, hop, lo };
}

export async function addTake(P, id, wav, { device = '', transcribe = null, defer = false, now = new Date(), mode = null, replaceN = null } = {}) {
  const it = findItem(P, id);
  if (replaceN == null && (!Buffer.isBuffer(wav) || wav.length < 1000 || wav.toString('ascii', 0, 4) !== 'RIFF')) throw fail('錄音檔不是 WAV');
  if (replaceN == null && (wav.readUInt32LE(24) < 8000 || wav.readUInt16LE(22) < 1)) throw fail('錄音檔壞了（取樣率不對）→ 重新整理補錄台再錄一次');
  const dir = path.join(retakeDir(P.project), id);
  fs.mkdirSync(dir, { recursive: true });
  const st = readState(P.project);
  const s = st.items[id] ??= { status: 'todo', takes: [] };
  if (s.status === 'applied' && replaceN != null && replaceN === s.applied?.retake?.take) throw fail('這一次已經套用了，不能重新處理 → 再錄一次新的', 409);
  const old = replaceN != null ? s.takes.find((t) => t.n === replaceN) : null;
  if (replaceN != null && !old?.raw) throw fail(`第 ${replaceN} 次沒有原始錄音，不能重新處理`);
  const n = old ? old.n : Math.max(0, ...s.takes.map((t) => t.n)) + 1;
  const raw = path.join(dir, `take-${n}.raw.wav`), out = path.join(dir, `take-${n}.wav`);
  if (!old) fs.writeFileSync(raw, wav);
  if (old) device = old.device;
  const cues = cuesOf(P);
  // 原本那一段：這幾句字幕的開頭到結尾；後面的停頓到下一句開頭
  const from = it.from, to = it.to;
  const speed = speedOf(P.project, from);
  // 新錄音：去掉頭尾空白、量說話音量與底噪
  const envT = envelope(raw);
  const lt = levels(envT.db);
  if (lt.peak < -50 || lt.end <= lt.start) { fs.rmSync(raw, { force: true }); throw fail('這次錄音幾乎沒有聲音 → 確認麥克風選對、沒有靜音'); }
  const rawDur = envT.db.length * envT.hop;
  if (rawDur > RT.maxTakeSec) throw fail(`錄音太長（${Math.round(rawDur)} 秒）`);
  // 新錄音頭尾：底噪（第 3 百分位）往上 12% 就算有聲音——小聲的字頭、字尾的鼻音都留著；頭尾只多留 0.02 秒
  // 新錄音和原本用同一個標準判斷「講完了」：最大聲往下 28 dB（新錄音比較小聲、底噪又低，用底噪的比例算會收得比原本慢）
  const qT = q3(envT.db) ?? lt.floor, thT = Math.max(qT + 0.12 * (lt.peak - qT), lt.peak - RT.endDb);
  // 先找真正講話的幾段（底噪往上 35%），頭尾那種很短（< 0.15 秒）、和講話隔了 0.3 秒以上的聲音是按停止的空白鍵、滑鼠聲，不算；
  // 短到不像一個字（< RT.clickMax 秒）的，和講話隔多遠都不算（2026-12-14 實例：0.02 秒的按鍵聲離講完剛好 0.30 秒，沒被拿掉，連同中間的底噪留在句尾）；
  // 再往外延到字頭字尾真的收掉（底噪往上 12%），最多延 0.25 秒——講完到按停止之間的安靜不會被留下來
  const thS = qT + 0.35 * (lt.peak - qT), hopT = envT.hop, segs = [];
  for (let i = 0, s0 = null; i <= envT.db.length; i++) {
    const on = i < envT.db.length && envT.db[i] > thS;
    if (on && s0 == null) s0 = i;
    if (!on && s0 != null) { const last = segs[segs.length - 1]; if (last && (s0 - last[1]) * hopT < 0.25) last[1] = i; else segs.push([s0, i]); s0 = null; }
  }
  const len = (g) => (g[1] - g[0]) * hopT;
  const noise = (g, gap) => len(g) < RT.clickMax || (len(g) < 0.15 && gap > 0.3);
  while (segs.length > 1 && noise(segs[segs.length - 1], (segs[segs.length - 1][0] - segs[segs.length - 2][1]) * hopT)) segs.pop();
  while (segs.length > 1 && noise(segs[0], (segs[1][0] - segs[0][1]) * hopT)) segs.shift();
  let ti = segs.length ? segs[0][0] : 0, tj = segs.length ? segs[segs.length - 1][1] : envT.db.length;
  const maxExt = Math.round(0.25 / hopT);
  for (let k = 0; k < maxExt && ti > 0 && envT.db[ti - 1] > thT; k++) ti--;
  for (let k = 0; k < maxExt && tj < envT.db.length && envT.db[tj] > thT; k++) tj++;
  const a = Math.max(0, ti * envT.hop - 0.02), b = Math.min(rawDur, tj * envT.hop + 0.01);
  const { srcA, srcB, gapBefore, gapAfter, thQ, W0, db, hop, lo } = lineBounds(P, it, { dir, cues });
  const target = r3(srcB - srcA);
  // 音量：對齊前後句的人聲（前後各 RT.nearSec 秒，不含要換掉的這一句）；前後幾乎沒人講話才對原本那一句
  //   先用響度（LUFS）比；太短、太安靜量不到才退回「說話那幾格的平均能量」
  const near = nearLevels(P.video, srcA, srcB, dir), ctx = near.all;
  const useNear = near.voiced >= RT.nearMin && near.speech > -90;
  const refSpeech = useNear ? near.speech : lo.speech;
  const refL = useNear ? nearLufs(P.video, srcA, srcB) : lufsOf(P.video, [[srcA, srcB]]), takeL = lufsOf(raw, [[a, b]]);
  const gainBy = refL != null && takeL != null ? 'lufs' : 'rms';
  const gainDb = Math.max(-RT.maxGain, Math.min(RT.maxGain, r3(gainBy === 'lufs' ? refL - takeL : refSpeech - lt.speech)));
  // 長度（疊上去）：加速成這集的語速之後，盡量變速成放得進原本那一句的位置——新錄音疊在原本那一句上，初剪和後面的時間都不動。
  //   比原本長：先用掉句尾後面的停頓（最多 RT.spareMax 秒，和下一句之間留 RT.pauseKeep），還不夠才加速（最多 RT.maxFit 倍）
  //   比原本短：放慢（最多到 RT.minFit 倍），還是短就讓句尾多停一下（最多 RT.blankMax 秒）
  //   放不進去（要加速超過 RT.maxFit 倍、短了超過 RT.blankMax 秒）或使用者選「正常語速」：照新錄音的長度放，那一句的畫面變速、後面跟著移（套用時寫 edit.stretch，初剪不動）
  // 句尾後面安靜多久：量的範圍（字幕結尾後 0.4 秒）裡等不到下一句開口，就從句尾再往後量一小段
  // 剪輯台剪掉的（plan.json 的 edit.cuts）落在這一句裡面、句尾的停頓裡：成片裡就沒有那幾秒，新錄音要放進去的是成片裡的長度（slot）
  let planCuts = [];
  try { planCuts = (JSON.parse(fs.readFileSync(P.plan, 'utf8')).edit?.cuts || []).filter((c) => Array.isArray(c) && c[1] > c[0]); } catch { planCuts = []; }
  const cutIn = (x, y) => r3(planCuts.reduce((n, [p, q]) => n + Math.max(0, Math.min(q, y) - Math.max(p, x)), 0));
  const slot = r3(Math.max(0.05, target - cutIn(srcA, srcB)));
  let quietAfter = gapAfter;
  if (quietAfter == null) {
    try { const e2 = envOf(P.video, srcB, srcB + RT.spareMax + RT.pauseKeep + 0.3, dir); let k = 0; while (k < e2.db.length && e2.db[k] <= thQ) k++; quietAfter = r3(k * e2.hop); }
    catch { quietAfter = Math.max(0, r3(W0 + (db.length - 1) * hop - srcB)); }
  }
  const spare = r3(Math.max(0, Math.min(RT.spareMax, quietAfter - cutIn(srcB, srcB + quietAfter) - RT.pauseKeep)));
  const room = r3(slot + spare);
  // 句尾留白（tail）：原本和下一句之間停不到 RT.tailGap 秒，新錄音講完後面補安靜補到 RT.tailGap（算在長度裡：放進去時講話的部分就短一點、快一點）
  // 句頭留白（lead）：原本和上一句之間停不到 RT.headGap 秒，新錄音前面補安靜補到 RT.headGap（一樣算在長度裡）
  //   疊上去的：原本那一句到 srcB 都靜音，下一句從原本的位置開口；變速段（edit.stretch）：補的安靜也在變速的長度裡，後面照樣跟著移
  const tail = gapAfter != null ? r3(Math.max(0, RT.tailGap - gapAfter)) : 0;
  const lead = gapBefore != null ? r3(Math.max(0, RT.headGap - gapBefore)) : 0;
  const slotV = r3(Math.max(0.05, slot - tail - lead)), roomV = r3(Math.max(0.05, room - tail - lead));
  const L0 = (b - a) / speed, need = L0 > roomV ? L0 / roomV : L0 < slotV ? L0 / slotV : 1;
  const useMode = mode ?? (need > RT.maxFit ? 'natural' : 'fit');
  const fit = useMode === 'natural' ? 1 : Math.min(RT.maxFit, Math.max(RT.minFit, need));
  const tempo = r3(speed * fit), Lv = r3((b - a) / tempo), L = r3(lead + Lv + tail);
  const overlay = useMode === 'fit' && L <= room + 0.02 && slot - L <= RT.blankMax;
  const delta = overlay || Math.abs(L - target) < 0.02 ? 0 : r3(L - target);
  const blank = Math.max(0, r3(slot - L)), over = Math.max(0, r3(L - slot));
  const chain = [`atrim=start=${r3(a)}:end=${r3(b)}`, 'asetpts=PTS-STARTPTS'];
  for (let t = tempo; Math.abs(t - 1) > 1e-3;) { const step = Math.min(2, Math.max(0.5, t)); chain.push(`atempo=${r3(step)}`); t = t / step; }
  chain.push(`volume=${gainDb}dB`, LIMITER(), `afade=t=in:d=${RT.fade}`, `afade=t=out:st=${Math.max(0, r3(Lv - RT.fade))}:d=${RT.fade}`);
  if (lead > 0) chain.push(`adelay=${Math.round(lead * 1000)}:all=1`);
  if (tail > 0) chain.push(`apad=pad_dur=${tail}`);
  ff(['-i', raw, '-af', chain.join(','), '-ac', '1', '-ar', String(RT.rate), '-c:a', 'pcm_s16le', out]);
  // 檢查
  // 聽寫檢查（whisper，2 秒的錄音要 7–8 秒）：defer＝先回結果讓人聽，檢查之後用 checkTakeText 補上（補錄台在背景跑）
  const checks = [];
  let heard = '', words = null;
  const deferCheck = !!(defer && transcribe);
  if (transcribe && !deferCheck) ({ heard, words } = await textCheckOf(s, it, out, path.join(dir, `asr-${n}`), transcribe, checks));
  if (deferCheck) checks.push({ ok: null, pending: true, text: '正在聽寫檢查字對不對…（幾秒後出來，可以先聽）' });
  const pk = peakOf(raw);
  if (pk != null && pk > -0.3) checks.push({ ok: false, text: '有爆音（錄音太大聲）→ 離麥克風遠一點或調小增益再錄' });
  else checks.push({ ok: true, text: `音量已對齊前後${gainBy === 'lufs' ? '（照響度 LUFS' : '（太短量不到響度，照平均音量'}，調了 ${gainDb >= 0 ? '+' : ''}${r1(gainDb)} dB）` });
  if (lt.floor - ctx.floor > 10) checks.push({ ok: false, text: `底噪比原本大 ${Math.round(lt.floor - ctx.floor)} dB，接起來聽得出換了地方 → 換回原本錄音的地方或關掉風扇再錄` });
  const f2 = (x) => Math.round(x * 100) / 100;
  const SLOW = '那一句的畫面照比例變速成新錄音的長度（初剪不動，套用一樣幾秒）';
  const spareText = over > 0.02 ? `用掉句尾後面 ${f2(over)} 秒的停頓` : '';
  if (useMode === 'natural') checks.push({ ok: true, text: `照正常語速${need > 1 ? `（要加速 ${f2(need)} 倍才放得進原本的位置，會太趕）` : ''}：套用後，後面${delta >= 0 ? '往後' : '往前'}移 ${r1(Math.abs(delta))} 秒${delta < 0 ? '（不留空白）' : ''}；${SLOW}` });
  else if (need > RT.maxFit) checks.push({ ok: false, text: `太長：要加速到 ${f2(need)} 倍才放得進原本的位置（超過 ${RT.maxFit} 倍聽得出來）→ 建議講快一點或少講幾個字再錄；照用的話加速到 ${RT.maxFit} 倍，後面往後移 ${r1(delta)} 秒，${SLOW}` });
  else if (!overlay) checks.push({ ok: true, text: `比原本短很多：放慢到 ${RT.minFit} 倍（再慢會拖拍）還短 ${r1(blank)} 秒，後面往前移 ${r1(-delta)} 秒（不留空白）；${SLOW}` });
  else if (need < 1 && blank >= 0.05) checks.push({ ok: true, text: `比原本短：放慢成 ${f2(fit)} 倍，句尾多停 ${f2(blank)} 秒（後面不用移）` });
  else if (need < 1 - 0.03) checks.push({ ok: true, text: `放慢成 ${f2(fit)} 倍，剛好放進原本的 ${r1(slot)} 秒（後面不用移）` });
  else if (need > 1 + 0.03) checks.push({ ok: true, text: `加速成 ${f2(fit)} 倍${spareText ? `、${spareText}` : ''}，剛好放得進去（後面不用移）` });
  else checks.push({ ok: true, text: spareText ? `${spareText}，不用變速（${r1(L)} 秒，後面不用移）` : `長度剛好（${r1(L)} 秒），後面不用移` });
  if (overlay && fit > RT.autoFit) checks.push({ ok: false, text: `加速到 ${f2(fit)} 倍，聽起來可能會趕 → 講快一點或少講幾個字再錄一次；或改「正常語速」（後面跟著移，${SLOW}）` });
  if (L > target * 2.5 + 3) checks.push({ ok: false, text: `長了很多（${r1(L)} 秒，原本 ${r1(target)} 秒）→ 確定是同一句嗎？` });
  if (lead >= 0.01) checks.push({ ok: true, text: `開口前先留 ${RT.headGap} 秒（原本和上一句之間只停 ${f2(Math.max(0, gapBefore))} 秒；不會貼著上一句）` });
  if (tail >= 0.01) checks.push({ ok: true, text: `講完先留 ${RT.tailGap} 秒再接下一句（原本兩句之間只停 ${f2(Math.max(0, gapAfter))} 秒；不會蓋到下一句的第一個字）` });
  if (gapAfter != null && gapAfter < 0.15) checks.push({ ok: false, text: `原本這句和下一句連著講（中間只停 ${r1(gapAfter)} 秒）：單獨重錄，句尾容易像講完一句、停一下 → 按上面的「＋連下一句一起錄」` });
  if (gapBefore != null && gapBefore < 0.05) checks.push({ ok: false, text: `原本這句和上一句連著講（中間只停 ${r1(gapBefore)} 秒）：接起來可能不自然 → 按上面的「＋連上一句一起錄」` });
  if (it.camera) checks.push({ ok: false, text: '這幾句是真人入鏡：換聲音後嘴型對不上、畫面也會跟著拉長或縮短' });
  const take = { n, file: path.basename(out), raw: path.basename(raw), rawDur: r3(rawDur), len: L, tempo, gainDb, fits: true, why: '', from, to, srcA, srcB, target, delta, gapBefore, gapAfter, heard, words, checks, device: String(device).slice(0, 120), at: now.toISOString() };
  take.mode = useMode; take.need = r3(need); take.natural = r3(L0); take.gainBy = gainBy;
  if (deferCheck) take.asr = 'pending';
  take.overlay = overlay; take.room = room;   // overlay：套用時疊上去（不重做初剪）；room：不用移後面，最長可以放多長
  if (tail > 0) take.tail = tail;              // 句尾補的安靜（秒，算在 len 裡）：講完到下一句開口至少 RT.tailGap
  if (lead > 0) take.lead = lead;              // 句頭補的安靜（秒，算在 len 裡）：上一句講完到新錄音開口至少 RT.headGap
  if (slot !== target) take.slot = slot;       // 這一句裡面有剪輯台剪掉的：成片裡實際多長
  if (old) s.takes[s.takes.indexOf(old)] = take; else s.takes.push(take);
  if (s.action == null) s.action = 'retake';
  writeState(P.project, st);
  return take;
}

// 093 換一個詞（例：整支影片的「專案」換成另外錄的那一段）：file＝處理好的單聲道 wav（已經去頭尾、加速、對音量），
// 換掉原本 [srcA, srcB]；當成這一處的一次錄音，選用、待套用
export function addPreparedTake(P, id, file, { srcA, srcB, label = '', heard = '', checks = [], use = true, now = new Date() } = {}) {
  findItem(P, id);
  const st = readState(P.project);
  const s = st.items[id] ??= { status: 'todo', takes: [] };
  if (s.status === 'applied') throw fail('這一處已經套用了', 409);
  const n = Math.max(0, ...s.takes.map((t) => t.n)) + 1;
  const dir = path.join(retakeDir(P.project), id);
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `take-${n}.wav`);
  fs.copyFileSync(file, out);
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out], { windowsHide: true });
  const L = r3(Number(String(r.stdout).trim()));
  const target = r3(srcB - srcA);
  const overlay = L <= target + 0.02 && target - L <= RT.blankMax;   // 放得進原本的位置：疊上去（不重做初剪）
  s.takes.push({ n, file: path.basename(out), raw: null, rawDur: L, len: L, tempo: 1, gainDb: 0, fits: true, why: '', from: srcA, to: srcB, srcA: r3(srcA), srcB: r3(srcB), target, delta: overlay ? 0 : r3(L - target), overlay, heard, words: heard ? [{ text: heard, start: 0, end: L }] : null, checks, device: label, at: now.toISOString() });
  if (use) { s.action = 'retake'; s.use = n; s.status = 'pending'; }
  writeState(P.project, st);
  return n;
}

// ---------- 114 匯入錄好的音檔 ----------
// 使用者在手機、別的軟體錄好的重錄（例：0_29.aac、1851.aac），不用在補錄台對著麥克風再錄一次。
// 檔名＝完成影片的時間（剪輯台、完成影片預覽看到的時間）：0_29、0-29、0:29＝0:29；1851＝18:51；001＝0:01；1_02_03＝1:02:03；只有一兩位數＝秒
export function parseAt(s) {
  const t = String(s ?? '').trim();
  let m = /^(\d+)[_:-](\d{1,2})[_:-](\d{1,2}(?:\.\d+)?)$/.exec(t);
  if (m) return +m[2] < 60 && +m[3] < 60 ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
  m = /^(\d+)[_:-](\d{1,2}(?:\.\d+)?)$/.exec(t);
  if (m) return +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
  m = /^(\d{1,3})(\d{2})$/.exec(t);
  if (m) return +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
  return /^\d{1,2}(?:\.\d+)?$/.test(t) ? +t : null;
}
export const IMPORT = Object.freeze({
  win: 20,       // 在指定時間前後幾秒的字幕裡找
  partMin: 3,    // 一句的開頭（或結尾）少講了幾個字以上，才算「只換這一句的一部分」（少一兩個字多半是聽寫漏字）
  matchMin: 0.6, // 聽寫的字至少要有這麼多比例對得上字幕
  blipMax: 0.7,  // 頭尾短於這麼多秒的聲音……
  blipGap: 0.5,  // ……又和講話隔這麼多秒以上：按下錄音、碰到手機、吸氣，拿掉
  pauseMax: 0.4, // 中間停超過這麼多秒……
  pauseKeep: 0.25, // ……縮成這麼多秒
});
// 聽寫的字（heard）在字幕裡是哪一段：rough 時間 t 前後 win 秒的字幕，局部對齊（對上 +2、換字／多字／少字 −1），同分取離 t 近的
// → { cues（對到的那幾句）, i0（第一句從第幾個字開始）, tailSkip（最後一句後面還有幾個字沒講）, chars（對到的字幕字）, matched, heardLen } 或 null
export function matchCues(cues, heard, t, { win = IMPORT.win } = {}) {
  const H = [...normText(heard)];
  const near = cues.filter((c) => c.end >= t - win && c.start <= t + win);
  if (!H.length || !near.length) return null;
  const W = charsOfCues(near), n = H.length, m = W.C.length;
  if (!m) return null;
  const S = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  const sc = (i, j) => (H[i - 1] === W.C[j - 1] ? 2 : -1);
  let best = null;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const v = Math.max(0, S[i - 1][j - 1] + sc(i, j), S[i - 1][j] - 1, S[i][j - 1] - 1);
      S[i][j] = v;
      if (v > 0 && H[i - 1] === W.C[j - 1]) { const d = Math.abs(W.T[j - 1] - t); if (!best || v > best.v || (v === best.v && d < best.d)) best = { v, i, j, d }; }
    }
  }
  if (!best) return null;
  let i = best.i, j = best.j, matched = 0;
  while (i > 0 && j > 0 && S[i][j] > 0) {
    const v = S[i][j];
    if (v === S[i - 1][j - 1] + sc(i, j)) { if (H[i - 1] === W.C[j - 1]) matched++; i--; j--; }
    else if (v === S[i - 1][j] - 1) i--;
    else j--;
  }
  const j0 = j, j1 = best.j - 1, k0 = W.K[j0], k1 = W.K[j1];
  const lenOf = (k) => W.K.filter((x) => x === k).length;
  return { cues: near.slice(k0, k1 + 1), i0: W.I[j0], i1: W.I[j1], tailSkip: lenOf(k1) - 1 - W.I[j1], chars: W.C.slice(j0, j1 + 1).join(''), matched, heardLen: n };
}
// 一句字幕裡第 idx 個字（比對用的字，見 charsOfCues）前面（side＝'head'）或後面（'tail'）的交界在 rough 的第幾秒：
// 照逐字稿（work/transcript.json）的字時間，取前後兩個字中間；對不到逐字稿就照字數比例
function charEdge(P, cue, idx, side) {
  const a = charsOfCues([cue]), N = a.C.length;
  try {
    const words = JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8')).filter((w) => +w.end > cue.start - 1 && +w.start < cue.end + 1);
    const b = charsOfWords(words);
    if (b.C.length) {
      const ops = alignChars(a.C, a.T, b.C, b.T, 30);
      const at = (i) => ops.find((o) => (o.op === '=' || o.op === 's') && o.i === i)?.j;
      if (side === 'head') {
        const jj = at(idx), jp = at(idx - 1);
        if (jj != null && jp != null && b.S[jj] >= b.E[jp]) return r3((b.E[jp] + b.S[jj]) / 2);
        if (jj != null) return r3(b.S[jj] - 0.03);
      } else {
        const jj = at(idx), jn = at(idx + 1);
        if (jj != null && jn != null && b.S[jn] >= b.E[jj]) return r3((b.E[jj] + b.S[jn]) / 2);
        if (jj != null) return r3(b.E[jj] + 0.03);
      }
    }
  } catch { /* 沒有逐字稿：照字數比例 */ }
  return r3(cue.start + (cue.end - cue.start) * (side === 'head' ? idx : idx + 1) / Math.max(1, N));
}
// 字幕原文裡，比對用的第 i0..i1 個字（normText 之後）是哪一段原文（顯示用；對不起來就回傳比對用的字）
function sliceText(text, i0, i1, fallback) {
  let k = -1, a = null, b = null;
  const chars = [...String(text)];
  chars.forEach((ch, x) => { if (normText(ch)) { k++; if (k === i0) a = x; if (k === i1) b = x; } });
  return a != null && b != null ? chars.slice(a, b + 1).join('').trim() : fallback;
}
// 匯入的錄音先整理（使用者 2026-12-21：「去除空白」）：
//   頭尾離講話很遠的短聲音（按下錄音、碰到手機、吸氣：短於 IMPORT.blipMax 秒、和講話隔 IMPORT.blipGap 秒以上）拿掉——
//   addTake 的去頭尾只拿掉 0.15 秒以下的按鍵聲，手機錄音開頭常有兩三個靠在一起的小聲音，加起來比較長，會被當成講話留下來，新錄音就變得太長、放不進原本的位置；
//   中間停超過 IMPORT.pauseMax 秒的縮成 IMPORT.pauseKeep 秒。→ 寫 out，回傳 { before, after, gaps }（秒數、縮了幾個停頓）；聽不到講話＝null
function tidyImport(file, out) {
  const env = envelope(file), db = env.db, hop = env.hop, lt = levels(db);
  const q = q3(db) ?? lt.floor, th = q + 0.35 * (lt.peak - q);
  const segs = [];
  for (let i = 0, s0 = null; i <= db.length; i++) {
    const on = i < db.length && db[i] > th;
    if (on && s0 == null) s0 = i;
    if (!on && s0 != null) { const last = segs[segs.length - 1]; if (last && (s0 - last[1]) * hop < 0.25) last[1] = i; else segs.push([s0, i]); s0 = null; }
  }
  const sec = segs.map(([a, b]) => [a * hop, b * hop]);
  const blip = (k) => sec[k][1] - sec[k][0] < IMPORT.blipMax;
  while (sec.length > 1 && blip(0) && sec[1][0] - sec[0][1] >= IMPORT.blipGap) sec.shift();
  while (sec.length > 1 && blip(sec.length - 1) && sec[sec.length - 1][0] - sec[sec.length - 2][1] >= IMPORT.blipGap) sec.pop();
  if (!sec.length) return null;
  const dur = db.length * hop, half = IMPORT.pauseKeep / 2, keep = [];
  let a = Math.max(0, sec[0][0] - 0.3);
  for (let k = 0; k + 1 < sec.length; k++) {
    const g0 = sec[k][1], g1 = sec[k + 1][0];
    if (g1 - g0 > IMPORT.pauseMax) { keep.push([a, g0 + half]); a = g1 - half; }
  }
  keep.push([a, Math.min(dur, sec[sec.length - 1][1] + 0.35)]);
  const f = 0.01;
  const parts = keep.map(([x, y], i) => `[0:a]atrim=start=${r3(x)}:end=${r3(y)},asetpts=PTS-STARTPTS${keep.length > 1 ? `,afade=t=in:d=${f},afade=t=out:st=${r3(Math.max(0, y - x - f))}:d=${f}` : ''}[k${i}]`);
  ff(['-i', file, '-filter_complex', `${parts.join(';')};${keep.map((_, i) => `[k${i}]`).join('')}concat=n=${keep.length}:v=0:a=1[o]`, '-map', '[o]', '-ac', '1', '-ar', String(RT.rate), '-c:a', 'pcm_s16le', '-map_metadata', '-1', '-fflags', '+bitexact', out]);
  return { before: r3(dur), after: r3(keep.reduce((n, [x, y]) => n + y - x, 0)), gaps: keep.length - 1 };
}
// 匯入一個音檔：轉成 WAV（48 kHz 單聲道，和補錄台錄的一樣）→ 整理（tidyImport）→ 聽寫 → 在完成影片時間 at（沒給就看檔名）前後找是哪幾句 →
// 加一處（只講到一句的一部分就只換那一部分）→ 照補錄台的錄音處理（addTake：去頭尾空白和按鍵聲、變速放進原本的位置、音量對齊前後句、前後留 0.1 秒）→ 選用、待套用
// transcribe(file, dir) → { words }（同補錄台）。回傳 { id, at, t, heard, cues, part, take, item }
export async function importTake(P, file, { at = null, transcribe, now = new Date() } = {}) {
  if (!file || !fs.existsSync(file)) throw fail(`找不到音檔：${file}`);
  if (typeof transcribe !== 'function') throw fail('匯入要聽寫（找它講的是哪幾句）');
  const name = path.basename(file), base = path.basename(file, path.extname(file));
  const atSec = at != null && at !== '' ? parseAt(at) : parseAt(base);
  if (atSec == null) throw fail(at != null ? `看不懂時間「${at}」：寫 18:51、0:29 這種完成影片的時間` : `不知道「${name}」要換哪裡：檔名寫完成影片的時間（0_29、1851＝18:51），或加 --at 18:51`);
  const stat = fs.statSync(file);
  const dir = path.join(retakeDir(P.project), '.import', createHash('sha1').update(`${path.resolve(file)}|${stat.size}|${stat.mtimeMs}`).digest('hex').slice(0, 10));
  fs.mkdirSync(dir, { recursive: true });
  const wav = path.join(dir, 'in.wav');
  ff(['-i', file, '-vn', '-ac', '1', '-ar', String(RT.rate), '-c:a', 'pcm_s16le', '-map_metadata', '-1', '-fflags', '+bitexact', wav]);
  const tidyFile = path.join(dir, 'tidy.wav'), tidy = tidyImport(wav, tidyFile);
  if (!tidy) throw fail(`「${name}」聽不到講話 → 確認檔案有聲音`);
  const r = await transcribe(wav, path.join(dir, 'asr'));
  const heard = (r?.words || []).map((w) => toTrad(String(w.text))).join('').trim();
  if (!normText(heard)) throw fail(`「${name}」聽不到任何字 → 確認檔案有聲音`);
  // 完成影片的時間 → rough.mp4 的時間（片頭封面、剪輯台剪掉的、變速的都算進去）
  let plan = {};
  try { plan = JSON.parse(fs.readFileSync(P.plan, 'utf8')); } catch { plan = {}; }
  // 影片長度給有限的數（Infinity 會讓最後一段的比例變成 Infinity/Infinity＝NaN）：比最後一句字幕晚一小時，夠用
  const cues = cuesOf(P), endAll = cues.reduce((x, c) => Math.max(x, c.end), 0) + 3600;
  const t = timeMap(plan.edit?.cuts || [], endAll, plan.edit?.stretch || [], coverLead(P.project, plan)).unmapStart(atSec);
  const hit = matchCues(cues, heard, t);
  if (!hit || hit.matched < Math.max(2, Math.ceil(IMPORT.matchMin * hit.heardLen))) throw fail(`對不到字幕：完成影片 ${clock1(atSec)} 前後 ${IMPORT.win} 秒找不到「${heard}」→ 確認時間（檔名或 --at）`);
  const c0 = hit.cues[0], c1 = hit.cues[hit.cues.length - 1];
  const head = hit.i0 >= IMPORT.partMin, tail = hit.tailSkip >= IMPORT.partMin;
  let part = null;
  const keep = { head: head ? sliceText(c0.text, 0, hit.i0 - 1, '') : '', tail: tail ? sliceText(c1.text, hit.i1 + 1, [...normText(c1.text)].length - 1, '') : '' };
  if (head || tail) {
    const one = hit.cues.length === 1;
    const text = one ? sliceText(c0.text, hit.i0, hit.i1, hit.chars)
      : [sliceText(c0.text, hit.i0, [...normText(c0.text)].length - 1, ''), ...hit.cues.slice(1, -1).map((c) => c.text), sliceText(c1.text, 0, hit.i1, '')].filter(Boolean).join('');
    part = { from: head ? charEdge(P, c0, hit.i0, 'head') : c0.start, to: tail ? charEdge(P, c1, hit.i1, 'tail') : c1.end, text: text || hit.chars };
  }
  checkApplied(P, { from: c0.n, to: c1.n, part });   // 只蓋到已經套用的補錄的一部分：擋下來（會疊兩層）
  const id = addManual(P, { from: c0.n, to: c1.n, part, why: `匯入 ${name}` });
  const before = readState(P.project).items;
  const replacing = mergeInto(P, id).filter((x) => before[x]?.applied?.retake);   // 整個包住的已經套用的補錄：套用時換掉
  const take = await addTake(P, id, fs.readFileSync(tidyFile), { device: `匯入：${name}`, transcribe, defer: false, now });
  decide(P, id, { action: 'retake', use: take.n });
  const item = findItem(P, id);
  return { id, at: atSec, t, heard, cues: hit.cues, part, head, tail, keep, tidy, take, item, replacing: (item.replaces || []).filter((r) => replacing.includes(r.id)) };
}

export async function setTakeMode(P, id, n, mode, opts = {}) {
  if (!['fit', 'natural'].includes(mode)) throw fail('長度只有 fit（塞進原本長度）、natural（正常語速）');
  const st = readState(P.project), s = st.items[id];
  if (s?.applied && Number(n) === s.applied.retake?.take) throw fail('這一次已經套用了，不能改長度 → 再錄一次新的', 409);
  return addTake(P, id, null, { ...opts, mode, replaceN: Number(n) });
}

export function deleteTake(P, id, n) {
  const st = readState(P.project), s = st.items[id];
  if (!s) throw fail('找不到這一處', 404);
  if (s.status === 'applied' && s.use === n) throw fail('這一次已經套用了：要刪先按「還原」', 409);
  s.takes = s.takes.filter((t) => t.n !== n);
  if (s.use === n) {
    if (s.applied) { s.use = s.applied.retake?.take ?? null; s.status = 'applied'; delete s.redo; }
    else { s.use = null; if (s.action === 'retake') s.status = 'todo'; }
  }
  writeState(P.project, st);
  return publicState(s);
}

// 上一句最後一個字講完、下一句第一個字開口的時間（逐字稿 work/transcript.json 和字幕逐字對齊）：補錄的範圍不能越過這兩個點；
// 這一處自己最後一個字講完（lastEnd）：找句尾邊界時往這裡靠
export function neighborBounds(P, it, cues = cuesOf(P)) {
  try {
    const ns = it.ns || [it.cues?.[0]], k0 = cues.findIndex((c) => c.n === ns[0]), k1 = cues.findIndex((c) => c.n === ns[ns.length - 1]);
    if (k0 < 0 || k1 < 0) return {};
    const prev = cues[k0 - 1], next = cues[k1 + 1], list = [prev, ...cues.slice(k0, k1 + 1), next].filter(Boolean);
    const words = JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8')).filter((w) => +w.end > list[0].start - 1 && +w.start < list[list.length - 1].end + 1);
    const a = charsOfCues(list), b = charsOfWords(words), ops = alignChars(a.C, a.T, b.C, b.T, 30);
    const hit = (cueIdx) => ops.filter((o) => (o.op === '=' || o.op === 's') && a.K[o.i] === cueIdx);
    const ph = prev ? hit(0) : [], nh = next ? hit(list.length - 1) : [];
    // 這一處自己最後一個字講完（找句尾邊界的錨點）；它和下一句開口之間逐字稿還有沒有詞（講稿沒有的即興話：照舊算在這一處裡）
    const lh = hit(list.length - 1 - (next ? 1 : 0));
    const prevEnd = ph.length ? b.E[ph[ph.length - 1].j] : null, nextStart = nh.length ? b.S[nh[0].j] : null, lastEnd = lh.length ? b.E[lh[lh.length - 1].j] : null;
    const tailWords = lastEnd != null && nextStart != null ? words.filter((w) => (+w.start + +w.end) / 2 > lastEnd + 0.02 && (+w.start + +w.end) / 2 < nextStart - 0.02).length : null;
    return { prevEnd, nextStart, lastEnd, tailWords };
  } catch { return {}; }
}

export const takeFile = (project, id, name) => {
  if (!/^[\w-]+$/.test(id) || !/^take-\d+(\.raw)?\.wav$/.test(name)) return null;
  const f = path.join(retakeDir(project), id, name);
  return fs.existsSync(f) ? f : null;
};

// ---------- 套用 ----------
// deps.save(planText, body, ctx) → applySave 的結果（editor/server/write.mjs；從外面給，lib 不依賴剪輯台）
// deps.writeSrt(srtText, cues)、deps.parseSrtBlocks(text)
// 補錄：放得進原本位置的（take.overlay）疊上去——只記在 retakes.json，build 把原本那一句靜音、新錄音另外放一條聲音，初剪不動；
// 放不進去的（比原本長或短）也疊上去，另外在 plan.json 的 edit.stretch 記一筆：完成影片裡那一句的畫面照比例變速成新錄音的長度，
// 後面跟著移（剪輯層的時間對應，lib/edit.mjs timeMap）——rough.mp4、底片都不重做，套用只要幾秒。
// 變速超出 0.1–10 倍（HyperFrames 的上限）或 deps.bakeAll 時才照舊接進初剪（lib/retake-ripple.mjs，要重做初剪和底片）。
// 套用前整批備份在 work/retakes/backup-<時間>/，可以整批還原（undoLast）
const takeOverlays = (t) => t.overlay ?? (t.mode !== 'natural' && !t.delta && Math.abs((t.len ?? 0) - (t.target ?? -1)) < 0.03);   // 舊的錄音沒有 overlay 欄：長度剛好的才疊
// 逐字稿（[{ text, start, end }]）裡 [a, b] 那幾個詞換成 words（從 a 起算的秒數；最長到 len；k＝秒數換成 rough 秒數的比例，變速段是 (b−a)/len）；
// 回傳 { words: 新的整份, old: 被換掉的（從 a 起算） }
// 新錄音第 x 秒（成片的秒數，從 a 起算）→ rough 秒數：疊上去的（k＝1）中間有剪輯台剪掉的，要把剪掉的加回去；變速段照比例（裡面不算剪掉的）
function roughFrom(a, k, cuts = []) {
  const list = k === 1 ? [...(cuts || [])].filter((c) => Array.isArray(c) && c[1] > a + 1e-6).sort((p, q) => p[0] - q[0]) : [];
  return (x) => {
    let r = a + x * k;
    for (const [c0, c1] of list) { if (c0 < r - 1e-9) r += c1 - Math.max(c0, a); else break; }
    return r3(r);
  };
}
function swapWords(all, a, b, words, len, k = 1, cuts = []) {
  const inside = (w) => Number(w.start) >= a - 1e-6 && Number(w.end) <= b + 1e-6;
  const old = all.filter(inside).map((w) => ({ ...w, start: r3(Number(w.start) - a), end: r3(Number(w.end) - a) }));
  const at = roughFrom(a, k, cuts);
  const put = (words || []).map((w) => ({ ...w, start: at(Math.min(len, Number(w.start))), end: at(Math.min(len, Number(w.end))) }));
  return { words: [...all.filter((w) => !inside(w)), ...put].sort((p, q) => p.start - q.start), old };
}
// plan.json 的 edit.stretch 加／拿掉幾筆（補錄台自己寫：剪輯台存檔不會改它）
const RATE_LO = 0.1, RATE_HI = 10;   // lib/edit.mjs 的 RATE_MIN／RATE_MAX（HyperFrames data-playback-rate 的範圍）
function withStretch(planText, add = [], dropIds = []) {
  const plan = JSON.parse(planText);
  const drop = new Set([...dropIds, ...add.map((x) => x.id)]);
  const list = [...(plan.edit?.stretch || []).filter((x) => !drop.has(x?.id)), ...add].sort((p, q) => p.from - q.from);
  const edit = { ...(plan.edit || {}) };
  if (list.length) edit.stretch = list; else delete edit.stretch;
  if (!('edit' in plan) && !list.length) return planText;
  const out = {};
  if ('edit' in plan) { for (const [k, v] of Object.entries(plan)) out[k] = k === 'edit' ? edit : v; } else { Object.assign(out, plan); out.edit = edit; }
  return `${JSON.stringify(out, null, 2)}\n`;
}
// ---------- 一處有好幾句字幕：分句時間照新錄音重排 ----------
// 原本的分句是舊錄音的時間；換成新錄音（語速、停頓都不一樣）後，第二句以後的字幕會早或晚半秒以上，只綁 #N 的動畫也跟著偏。
// 照新錄音聽寫到的字（take.words，從新錄音開頭算的秒數）找每一句的頭幾個字；找不到就照字數比例。第一句的起點、最後一句的終點不動。
// a＝新錄音在 rough.mp4 的起點、k＝新錄音秒數換成 rough 秒數的比例（變速段 (b−a)/len，其他 1）。回傳 { text, old: { n: [起, 迄] } }
const SRT_TS = /(\d\d):(\d\d):(\d\d)[,.](\d{3})/;
const tsSec = (s) => { const m = SRT_TS.exec(s); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : null; };
const secTs = (x) => { const ms = Math.max(0, Math.round(x * 1000)), p = (n, w = 2) => String(n).padStart(w, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
const plainChars = (s) => String(s || '').replace(/[\s，。、！？「」『』：；,.!?:;（）()…—\-–"'“”‘’]/g, '').toLowerCase();
// 第 n 則：1 前置換行、2「n＋換行」、3 起、4 迄、5 換行、6 字幕文字（到空行為止）
const blockRe = (n) => new RegExp(`(^|\\n)(${n}\\r?\\n)(\\d\\d:\\d\\d:\\d\\d[,.]\\d{3}) --> (\\d\\d:\\d\\d:\\d\\d[,.]\\d{3})(\\r?\\n)((?:[^\\r\\n]+(?:\\r?\\n|$))*)`);
const putTimes = (text, n, s, e) => text.replace(blockRe(n), (m0, pre, head, s0, e0, eol, body) => `${pre}${head}${secTs(s)} --> ${secTs(e)}${eol}${body}`);
// cuts：plan.json 的 edit.cuts（疊上去的那一句中間有剪掉的，新錄音的秒數要加回去才是 rough 秒數）
export function retimeCues(srtText, ns, words, a, k = 1, len = Infinity, cuts = []) {
  if (!Array.isArray(ns) || ns.length < 2 || !words?.length) return { text: srtText, old: null };
  const cues = ns.map((n) => { const m = blockRe(n).exec(srtText); return m ? { n, start: tsSec(m[3]), end: tsSec(m[4]), text: m[6] } : null; });
  if (cues.some((c) => !c || c.start == null || c.end == null)) return { text: srtText, old: null };
  const chars = [];
  for (const w of words) { const s = plainChars(w.text), ws = Number(w.start), we = Number(w.end); for (let i = 0; i < s.length; i++) chars.push({ c: s[i], t: ws + (we - ws) * i / s.length }); }
  if (!chars.length) return { text: srtText, old: null };
  const all = chars.map((x) => x.c).join(''), lens = cues.map((c) => plainChars(c.text).length), total = lens.reduce((p, q) => p + q, 0) || 1;
  const end = Math.min(len, Number(words[words.length - 1].end) || len);
  const at = [];
  let pos = 0, cum = 0;
  for (let i = 1; i < cues.length; i++) {
    cum += lens[i - 1];
    const head = plainChars(cues[i].text);
    let idx = -1;
    for (const h of [head.slice(0, 3), head.slice(0, 2)]) { if (h.length < 2) continue; const k0 = all.indexOf(h, pos); if (k0 >= 0 && k0 - pos <= Math.max(6, lens[i - 1] * 2)) { idx = k0; break; } }
    if (idx < 0) idx = Math.min(chars.length - 1, Math.round(cum / total * chars.length));
    pos = idx + 1;
    let tt = chars[idx].t;
    const lo = (at.length ? at[at.length - 1] : 0) + 0.3, hi = end - 0.3 * (cues.length - i);
    at.push(Math.max(lo, Math.min(hi, tt)));
  }
  const old = {};
  let text = srtText;
  const set = (c, s, e) => {
    old[c.n] = [c.start, c.end];
    text = putTimes(text, c.n, s, e);
  };
  const toRough = roughFrom(a, k, cuts), r = at.map(toRough);
  for (let i = 0; i < cues.length; i++) {
    const s = i === 0 ? cues[0].start : r[i - 1];
    const e = i === cues.length - 1 ? cues[i].end : r[i] - (cues[i + 1].start - cues[i].end > 0.05 ? Math.min(0.3, cues[i + 1].start - cues[i].end) : 0);
    if (e - s < 0.2) return { text: srtText, old: null };   // 排出來太擠：照舊
    if (Math.abs(s - cues[i].start) > 0.005 || Math.abs(e - cues[i].end) > 0.005) set(cues[i], s, e);
  }
  return { text, old: Object.keys(old).length ? old : null };
}
// 還原：照記下的時間放回去（那一句還在才放）
function restoreCueTimes(srtText, old) {
  let text = srtText;
  for (const [n, [s, e]] of Object.entries(old || {})) text = putTimes(text, n, s, e);
  return text;
}
const BACKUP_FILES = ['rough.srt', 'transcript.json', 'cutpoints.json', 'voice-check.json', 'retakes/retakes.json', 'hyperframes/plan.json'];
const sha = (t) => createHash('sha1').update(t ?? '').digest('hex').slice(0, 12);
const readOr = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
export async function applyPending(P, deps, { now = new Date(), onProgress = () => {}, only = null, _backup = null } = {}) {
  const st = readState(P.project);
  const { items } = listItems(P);
  const todo = items.filter((x) => st.items[x.id]?.status === 'pending' && (!only || only.includes(x.id)));   // only：只套用這幾處
  if (!todo.length) return { applied: [], skipped: [], message: '沒有待套用的' };
  const work = path.join(P.project, 'work');
  // 整批備份（還原上一次套用用）
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const bdir = _backup || path.join(retakeDir(P.project), `backup-${stamp}`);
  const backup = () => {
    fs.mkdirSync(bdir, { recursive: true });
    for (const rel of BACKUP_FILES) { const src = path.join(work, ...rel.split('/')); if (fs.existsSync(src)) { const d = path.join(bdir, ...rel.split('/')); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(src, d); } }
    if (!fs.existsSync(P.plan)) fs.writeFileSync(path.join(bdir, 'no-plan'), '');
  };
  // 重錄（已經套用過、又選了新錄的那一次；使用者 2026-12-04：「補錄完成確定的，可以自己再要求補錄」）：
  //   先備份，再換掉舊的：疊上去的先還原那一處（靜音、變速、字幕分句、逐字稿都放回去）；接進初剪的不用拆，新錄音直接疊在上面
  //   整批還原會回到重錄之前（舊的那一次還在）
  // 已經套用的補錄被這次要套用的補錄整個包住（「＋ 一起錄」連上下句重錄、匯入、剪輯台選了好幾句）：換掉舊的；
  //   只包到一部分的不套用（會疊兩層聲音），寫在 skipped
  const live = liveRetakes(P, st).filter((y) => !todo.some((x) => x.id === y.id));
  const replace = [], skipped = [];
  for (const x of todo) {
    if (st.items[x.id].action !== 'retake') continue;
    const bad = live.filter((y) => touches(y, x) && !inside(y, x));
    if (bad.length) { skipped.push({ id: x.id, why: overlapMsg(bad) }); continue; }
    for (const y of live) if (inside(y, x) && !replace.some((r) => r.id === y.id)) replace.push({ id: y.id, by: x.id });
  }
  const go = todo.filter((x) => !skipped.some((k) => k.id === x.id));
  if (!go.length) return { applied: [], skipped, message: '沒有待套用的' };
  const redo = go.filter((x) => st.items[x.id].applied);
  if ((redo.length || replace.length) && !_backup) {
    onProgress({ step: '備份', pct: 0 });
    backup();
    const keep = {};
    for (const x of redo) {
      const s = st.items[x.id];
      keep[x.id] = { use: s.use, action: 'retake', history: [...(s.history || []), s.applied] };
      if (!s.applied.retake?.baked) revertItem(P, x.id, deps, { keepReplaced: true });
    }
    // 被換掉的：收進新的那一處（不列）；記著原本用哪一次，新的那一處還原時放回待套用
    for (const y of replace) {
      const s = st.items[y.id];
      keep[y.id] = { status: 'todo', action: null, use: null, mergedInto: y.by, replaced: { by: y.by, use: s.applied.retake?.take ?? s.use, at: now.toISOString() }, history: [...(s.history || []), s.applied] };
      if (!s.applied.retake?.baked) revertItem(P, y.id, deps, { keepReplaced: true });
    }
    const st2 = readState(P.project);
    for (const [id, k] of Object.entries(keep)) { const s = st2.items[id]; delete s.applied; delete s.redo; Object.assign(s, { status: 'pending' }, k); }
    writeState(P.project, st2);
    return applyPending(P, deps, { now, onProgress, only, _backup: bdir });
  }
  const planText = fs.existsSync(P.plan) ? fs.readFileSync(P.plan, 'utf8') : `${JSON.stringify({ version: 1 }, null, 2)}\n`;
  const plan = JSON.parse(planText);
  let srtText = fs.readFileSync(P.srt, 'utf8');
  const ops = [], cuts = [...(plan.edit?.cuts || [])], applied = [], ripple = [], overlays = [], stretch = [];
  for (const it of go) {
    const s = st.items[it.id];
    // 改成改字幕、剪掉的：收進來的已經套用的補錄不換掉，放回清單（它還在播，要看得到）
    if (s.action !== 'retake') for (const v of Object.values(st.items)) if (v.mergedInto === it.id && v.applied) delete v.mergedInto;
    const rec = { at: now.toISOString(), action: s.action, cuts: [], texts: null, retake: null, oldTexts: it.textNow ?? it.text, ns: it.ns };
    if (s.action === 'text') {
      s.texts.forEach((t, i) => { if (it.ns?.[i] != null && t !== (it.textNow ?? it.text)[i]) ops.push({ op: 'set', n: it.ns[i], text: t }); });
      rec.texts = s.texts;
    } else if (s.action === 'cut') {
      cuts.push([s.cut.from, s.cut.to]); rec.cuts.push([s.cut.from, s.cut.to]);
    } else if (s.action === 'retake') {
      const t = s.takes.find((x) => x.n === s.use);
      if (!t) { skipped.push({ id: it.id, why: '還沒選用哪一次錄音' }); continue; }
      const a = t.srcA ?? t.from, b = t.srcB ?? t.to;
      const rate = b > a && t.len > 0 ? (b - a) / t.len : 0;
      if (takeOverlays(t) && !deps.bakeAll) {
        rec.retake = { from: a, to: b, len: t.len, file: `${it.id}/${t.file}`, take: t.n, overlay: true };
        overlays.push({ id: it.id, a, b, L: t.len, words: t.words || null, ns: it.ns, rec: rec.retake });
      } else if (!deps.bakeAll && !deps.noStretch && rate >= RATE_LO && rate <= RATE_HI) {   // noStretch：一定要接進初剪（測試、退路）
        // 放不進原本位置：一樣疊上去，那一句的畫面照比例變速成新錄音的長度（edit.stretch），後面跟著移；初剪不動
        rec.retake = { from: a, to: b, len: t.len, file: `${it.id}/${t.file}`, take: t.n, overlay: true, stretch: true };
        overlays.push({ id: it.id, a, b, L: t.len, k: (b - a) / t.len, words: t.words || null, ns: it.ns, rec: rec.retake });
        stretch.push({ from: r3(a), to: r3(b), len: r3(t.len), id: it.id });
      } else {
        rec.retake = { a, b, len: t.len, file: `${it.id}/${t.file}`, take: t.n, baked: true };
        ripple.push({ id: it.id, a, b, L: t.len, file: path.join(retakeDir(P.project), it.id, t.file), words: t.words || null });
      }
      const say = s.say?.trim();
      if (say && it.ns?.length === 1 && say !== (it.textNow ?? it.text)[0]) ops.push({ op: 'set', n: it.ns[0], text: say });
    }
    s.applied = rec;
    s.status = 'applied';
    applied.push(it.id);
  }
  if (!applied.length) return { applied, skipped, message: '沒有待套用的' };
  // 整批備份（還原上一次套用用）
  if (!_backup) { onProgress({ step: '備份', pct: 0 }); backup(); }   // 重錄的已經在還原舊的之前備份過
  if (ripple.length) fs.copyFileSync(P.video, path.join(bdir, 'rough.mp4'));
  // 1) 字幕文字、edit.cuts：照剪輯台存檔的規則（#N@詞 會跟著字走），還是舊的時間
  const body = {};
  if (ops.length) body.srt = { ops };
  if (cuts.length !== (plan.edit?.cuts || []).length) body.edit = { ...(plan.edit || {}), cuts };
  let planOut = null;
  if (Object.keys(body).length) {
    const r = deps.save(planText, body, { videoDur: deps.videoDur ?? null, srtText });
    if (r.errors?.length) throw fail(`套用失敗：${r.errors.join('；')}`);
    planOut = r.text;
    if (r.srtText != null) srtText = r.srtText;
  }
  if (stretch.length) planOut = withStretch(planOut ?? planText, stretch);
  // 2a) 疊上去的補錄：逐字稿那一句換成新錄音聽到的詞（字幕標重點、文字對時跟著新錄音走）；被換掉的詞記著，還原一處時放回去
  if (overlays.length) {
    const tj = path.join(work, 'transcript.json');
    let all = null;
    try { all = JSON.parse(fs.readFileSync(tj, 'utf8')); } catch { all = null; }
    if (Array.isArray(all)) {
      for (const x of overlays) { if (!x.words?.length) continue; const r = swapWords(all, x.a, x.b, x.words, x.L, x.k || 1, cuts); all = r.words; x.rec.oldWords = r.old; }
      if (overlays.some((x) => x.rec.oldWords)) { writeAtomic(tj, JSON.stringify(all, null, 2)); deps.noteTranscript?.(tj, P.video); }
    }
    // 一處有好幾句字幕：分句時間照新錄音重排（字幕、只綁 #N 的動畫才對得上新錄音）
    for (const x of overlays) { const r = retimeCues(srtText, x.ns, x.words, x.a, x.k || 1, x.L, cuts); if (r.old) { srtText = r.text; x.rec.cueTimes = r.old; } }
  }
  // 2b) 放不進原本位置的補錄：重做 rough.mp4，所有時間照 S 移
  let shift = null;
  if (ripple.length) {
    const R = deps.ripple;
    const fps = deps.fps || 30;
    const list = R.snapList(ripple, fps);
    const tmp = path.join(retakeDir(P.project), '.build', 'rough.new.mp4');
    // 先用快的：只換聲音、畫面只重編長度變了的那幾秒（其他 stream copy）；接不起來才整支重新編碼
    const step = (name) => (pct) => onProgress({ step: name, pct: Math.max(1, Math.min(95, pct)) });
    let res = null;
    if (R.rebuildRoughFast && !deps.fullRough) {
      onProgress({ step: '接進新錄音（只重編改到的地方）', pct: 1 });
      try { res = await R.rebuildRoughFast(P.video, tmp, list, { work: path.dirname(tmp), fps, onProgress: step('接進新錄音（只重編改到的地方）') }); }
      catch (e) { onProgress({ step: `快的做法接不起來（${String(e.message).slice(0, 120)}）→ 整支重做初剪`, pct: 1 }); fs.rmSync(tmp, { force: true }); }
    }
    if (!res) {
      onProgress({ step: '重做初剪（接進新錄音）', pct: 1 });
      res = await R.rebuildRough(P.video, tmp, list, { work: path.dirname(tmp), fps, onProgress: step('重做初剪（接進新錄音）') });
    }
    onProgress({ step: '移動字幕、逐字稿、字卡的時間', pct: 96 });
    const S = R.rippleMap(list);
    const sigOf = (file) => { try { const st = fs.statSync(file); return `${st.size}:${Math.floor(st.mtimeMs)}`; } catch { return null; } };
    const roughBefore = sigOf(P.video);
    try { fs.renameSync(tmp, P.video); } catch { fs.copyFileSync(tmp, P.video); fs.rmSync(tmp, { force: true }); }   // 剪輯台開著 rough.mp4 時 rename 會被擋：直接覆寫內容
    // 094：新舊底片的時間對應記下來，輸出完成影片時舊畫面才知道搬到哪（沒記到就是下次整支重新輸出）
    try { if (R.noteLineage && R.ripplePieces) R.noteLineage(path.join(work, '.jobs'), { from: roughBefore, to: sigOf(P.video), map: R.ripplePieces(list), at: new Date().toISOString() }); } catch { /* 同上 */ }
    srtText = R.shiftSrtText(srtText, S, deps);
    const tj = path.join(work, 'transcript.json');
    if (fs.existsSync(tj)) { writeAtomic(tj, JSON.stringify(R.shiftWords(JSON.parse(fs.readFileSync(tj, 'utf8')), S, list), null, 2)); deps.noteTranscript?.(tj, P.video); }
    const cpf = path.join(work, 'cutpoints.json');
    if (fs.existsSync(cpf)) writeAtomic(cpf, `${JSON.stringify(R.shiftCutpoints(JSON.parse(fs.readFileSync(cpf, 'utf8')), S), null, 2)}\n`);
    if (planOut != null || fs.existsSync(P.plan)) planOut = `${JSON.stringify(R.shiftPlan(JSON.parse(planOut ?? planText), S), null, 2)}\n`;
    const vcf = path.join(work, 'voice-check.json'), vc = readCheck(P.project);
    if (vc) { for (const x of vc.items) { x.from = S(x.from); x.to = S(x.to); if (x.cut) x.cut = { ...x.cut, from: S(x.cut.from), to: S(x.cut.to) }; } writeAtomic(vcf, `${JSON.stringify(vc, null, 2)}\n`); }
    for (const v of Object.values(st.items)) {
      if (v.item) { v.item.from = S(v.item.from); v.item.to = S(v.item.to); }
      if (v.cut && v.status !== 'applied') v.cut = { from: S(v.cut.from), to: S(v.cut.to) };
      for (const t of v.takes || []) if (!(v.applied?.retake && v.applied.retake.take === t.n)) for (const k of ['from', 'to', 'srcA', 'srcB']) if (Number.isFinite(t[k])) t[k] = S(t[k]);
    }
    for (const x of list) { const s2 = st.items[x.id]; if (s2?.applied?.retake) Object.assign(s2.applied.retake, { newA: S(x.a), newB: r3(S(x.a) + x.L), d: x.d }); }
    // 之前套用過、還沒接進初剪的補錄（舊做法，build 時才接）：時間跟著移；之前接進初剪的，記錄的新位置也跟著移
    for (const [id, v] of Object.entries(st.items)) {
      const r = v.applied?.retake; if (!r || list.some((x) => x.id === id)) continue;
      if (!r.baked) { r.from = S(r.from); r.to = S(r.to); }   // 疊上去的（overlay）也是這一種：跟著移到新的位置
      else if (r.newA != null) { r.newA = S(r.newA); r.newB = S(r.newB); }
      if (Array.isArray(v.applied.cuts)) v.applied.cuts = v.applied.cuts.map(([p, q]) => [S(p), S(q)]);
    }
    shift = { total: S.total, count: list.length, duration: res.duration };
  }
  // 寫檔：plan.json、rough.srt、retakes.json
  if (planOut != null) { fs.mkdirSync(path.dirname(P.plan), { recursive: true }); writeAtomic(P.plan, planOut); }
  writeAtomic(P.srt, srtText);
  (st.batches ??= []).push({ at: now.toISOString(), backup: path.basename(bdir), ids: applied, after: { srt: sha(srtText), plan: sha(readOr(P.plan)) }, shift });
  writeState(P.project, st);
  onProgress({ step: '完成', pct: 100 });
  return { applied, skipped, cuts: cuts.length - (plan.edit?.cuts || []).length, retakes: ripple.length + overlays.length, overlays: overlays.length, stretched: stretch.length, texts: ops.length, shift, backup: path.basename(bdir) };
}

// 還原上一次套用：整批放回備份（套用之後字幕、plan.json 又被改過就不動，免得蓋掉）
export function undoLast(P) {
  const st = readState(P.project), b = st.batches?.at(-1);
  if (!b) throw fail('沒有可以還原的套用');
  const work = path.join(P.project, 'work'), bdir = path.join(retakeDir(P.project), b.backup);
  if (!fs.existsSync(bdir)) throw fail(`找不到備份 ${b.backup}`);
  if (sha(readOr(P.srt)) !== b.after.srt || sha(readOr(P.plan)) !== b.after.plan) throw fail('套用之後字幕或 plan.json 又改過了，整批還原會蓋掉那些修改 → 在剪輯台自己改回來，或請 AI 處理', 409);
  if (fs.existsSync(path.join(bdir, 'rough.mp4'))) { try { fs.copyFileSync(path.join(bdir, 'rough.mp4'), P.video); } catch (e) { throw fail(`還原 rough.mp4 失敗：${e.message}`); } }
  for (const rel of BACKUP_FILES) {
    const src = path.join(bdir, ...rel.split('/')), dst = path.join(work, ...rel.split('/'));
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
    else if (rel === 'hyperframes/plan.json' && fs.existsSync(path.join(bdir, 'no-plan')) && fs.existsSync(dst)) fs.rmSync(dst);
  }
  // 備份裡的 retakes.json 是套用前的：那幾處回到「待套用」；之後錄的不會不見（套用後沒有再錄才走得到這裡以外的情況，保留新的錄音檔）
  return { restored: b.ids.length, backup: b.backup };
}

// 還原一處：拿掉它加的剪掉、補錄；字幕改回原本的字
export function revertItem(P, id, deps, { keepReplaced = false } = {}) {
  const st = readState(P.project), s = st.items[id];
  if (!s?.applied) {
    if (s) { s.status = 'todo'; s.action = null; st.ignored = (st.ignored || []).filter((x) => x !== (s.item?.sig ?? null)); }
    const vc = readCheck(P.project)?.items.find((x) => x.id === id);
    if (vc) st.ignored = (st.ignored || []).filter((x) => x !== vc.sig);
    writeState(P.project, st);
    return { reverted: false };
  }
  const rec = s.applied;
  if (rec.retake?.baked) throw fail('這一處的新錄音已經接進初剪（後面都跟著移了）→ 要還原請按「還原上一次套用」（整批）', 409);
  const planText = fs.existsSync(P.plan) ? fs.readFileSync(P.plan, 'utf8') : null;
  const srtText = fs.readFileSync(P.srt, 'utf8');
  const body = {};
  if (planText && rec.cuts?.length) {
    const plan = JSON.parse(planText);
    const drop = new Set(rec.cuts.map((c) => c.join(',')));
    body.edit = { ...(plan.edit || {}), cuts: (plan.edit?.cuts || []).filter((c) => !drop.has(c.join(','))) };
  }
  if (rec.texts && rec.ns) body.srt = { ops: rec.ns.map((n, i) => ({ op: 'set', n, text: rec.oldTexts[i] })).filter((o) => o.text) };
  let planNow = planText;
  if (planText && Object.keys(body).length) {
    const r = deps.save(planText, body, { videoDur: deps.videoDur ?? null, srtText });
    if (r.errors?.length) throw fail(`還原失敗：${r.errors.join('；')}`);
    if (r.text != null) { writeAtomic(P.plan, r.text); planNow = r.text; }
    if (r.srtText != null) writeAtomic(P.srt, r.srtText);
  }
  // 變速段（放不進原本位置的補錄）：plan.json 的 edit.stretch 拿掉這一筆
  if (planNow && rec.retake?.stretch) { const next = withStretch(planNow, [], [id]); if (next !== planNow) writeAtomic(P.plan, next); }
  // 分句時間重排過的：放回原本的時間
  if (rec.retake?.cueTimes) { const cur = fs.readFileSync(P.srt, 'utf8'), back = restoreCueTimes(cur, rec.retake.cueTimes); if (back !== cur) writeAtomic(P.srt, back); }
  // 疊上去的補錄：逐字稿那一句放回原本的詞
  if (rec.retake?.overlay && rec.retake.oldWords) {
    const tj = path.join(P.project, 'work', 'transcript.json');
    try {
      const all = JSON.parse(fs.readFileSync(tj, 'utf8'));
      const end = rec.retake.stretch ? rec.retake.to : Math.max(rec.retake.to, rec.retake.from + rec.retake.len);   // 變速段的新詞都在 [from, to] 裡
      if (Array.isArray(all)) { writeAtomic(tj, JSON.stringify(swapWords(all, rec.retake.from, end, rec.retake.oldWords, Infinity).words, null, 2)); deps.noteTranscript?.(tj, P.video); }
    } catch { /* 逐字稿不在或壞了：不影響還原 */ }
  }
  delete s.applied;
  s.status = 'todo';
  // 這一處套用時換掉了別處已經套用的補錄（連上下句一起重錄）：那幾處放回清單、待套用（用回原本那一次），按套用就回到原本的樣子
  //   keepReplaced：套用重錄時先還原舊的那一步（新的馬上又會套上去），不放回
  const restored = [];
  if (!keepReplaced) for (const [oid, v] of Object.entries(st.items)) {
    if (v.replaced?.by !== id) continue;
    delete v.mergedInto;
    if ((v.takes || []).some((t) => t.n === v.replaced.use)) Object.assign(v, { status: 'pending', action: 'retake', use: v.replaced.use });
    delete v.replaced;
    restored.push(oid);
  }
  writeState(P.project, st);
  return restored.length ? { reverted: true, restored } : { reverted: true };
}

// ---------- build ----------
// 套用過的補錄有三種接法（applied.retake）：
//   overlay＝疊上去：build 把原本那一句靜音、新錄音另外放一條聲音（初剪、底片、去背都不動，套用完不用重做任何影片檔）
//     stretch＝長度和原本不一樣的：plan.json 的 edit.stretch 有同一個 id 的一筆，那一句的畫面照比例變速、後面跟著移
//   baked＝接進初剪：rough.mp4 重做過、後面整段跟著移（新錄音比原本那一句長、塞不進去時才用）
//   兩個都沒有＝最早的做法：build 重新編碼底片時接進人聲（appliedRetakes；底片戳記 retakeKey 只看這一種）
export function appliedRetakes(project) {
  const st = readState(project), out = [];
  for (const [id, s] of Object.entries(st.items)) {
    const r = s.applied?.retake;
    if (!r || r.baked || r.overlay) continue;   // 已經接進初剪的不用再接；疊上去的不進底片
    const file = path.join(retakeDir(project), ...r.file.split('/'));
    if (fs.existsSync(file)) out.push({ id, from: r.from, to: r.to, len: r.len, file });
  }
  return out.sort((a, b) => a.from - b.from);
}
// 疊上去的補錄（build 用）：[{ id, from, to, len, file }]，時間是 rough.mp4 的秒數；[from, to]＝原本那一句（靜音），新錄音從 from 起播 len 秒
export function overlayRetakes(project) {
  const st = readState(project), out = [];
  for (const [id, s] of Object.entries(st.items)) {
    const r = s.applied?.retake;
    if (!r?.overlay || !(r.to > r.from)) continue;
    const file = path.join(retakeDir(project), ...r.file.split('/'));
    if (fs.existsSync(file)) out.push({ id, from: r.from, to: r.to, len: r.len, file });
  }
  return out.sort((a, b) => a.from - b.from);
}
// build 用：疊上去的補錄放進 work/hyperframes/assets/retakes/。底片的人聲調過響度（和 rough.mp4 不一樣大），所以在這裡對底片再對一次音量：
// 底片前後句（各 RT.nearSec 秒）的響度 − 新錄音的響度（量到的記在 .cache/retake-gain.json，底片、初剪、錄音沒換就不重量），
// 連同剪輯台的人聲音量（cue.gainDb）一起烤進檔案（data-volume 留 1）；尖峰用限幅器壓到 RT.limitDb。檔名帶內容雜湊：沒變就沿用
// cues：resolvePlan().retakes；list：overlayRetakes() → [{ id, at, len, file: 'assets/retakes/<id>-<雜湊>.wav', volume: 1, gainDb }]
export function overlayAssets({ outDir, cues, list, rough, asset, log = () => {} }) {
  if (!cues?.length) return [];
  const dir = path.join(outDir, 'assets', 'retakes'), cacheFile = path.join(outDir, '.cache', 'retake-gain.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  const sig = (f) => { try { const s = fs.statSync(f); return `${s.size}:${Math.floor(s.mtimeMs)}`; } catch { return null; } };
  const base = `${sig(asset)}|${sig(rough)}`;
  let cache = {};
  try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c?.base === base && c.db) cache = c.db; } catch { /* 沒有或壞了就重量 */ }
  const byId = new Map(list.map((x) => [x.id, x]));
  const out = [];
  let measured = 0;
  for (const c of cues) {
    const r = byId.get(c.id);
    if (!r || !fs.existsSync(r.file)) continue;
    const st = fs.statSync(r.file);
    const key = `lufs2|${r.from}|${r.to}|${st.size}:${Math.round(st.mtimeMs)}`;   // lufs2|：響度改成單聲道當左右都放（2026-12-14）之前量的不沿用
    if (cache[key] == null) {
      // 底片前後句的響度 − 新錄音的響度（量不到響度才用說話那幾格的平均能量）；
      // 前後幾乎沒人講話：改用「底片比 rough.mp4 大幾 dB」（新錄音錄的時候對過 rough.mp4）
      let db = 0;
      try {
        const near = nearLevels(asset, r.from, r.to, dir);
        if (near.voiced >= RT.nearMin && near.speech > -90) {
          const nl = nearLufs(asset, r.from, r.to), tl = lufsOf(r.file);
          if (nl != null && tl != null) db = nl - tl;
          else { const take = levels(envelope(r.file).db); if (take.speech > -90) db = near.speech - take.speech; }
        } else {
          const a0 = r.from - RT.nearSec, b0 = r.to + RT.nearSec, la = lufsOf(asset, [[a0, b0]]), lr = lufsOf(rough, [[a0, b0]]);
          if (la != null && lr != null) db = la - lr;
          else { const lr2 = nearLevels(rough, r.from, r.to, dir); if (near.all.speech > -90 && lr2.all.speech > -90) db = near.all.speech - lr2.all.speech; }
        }
      } catch { db = 0; }
      cache[key] = r3(Math.max(-RT.maxGain, Math.min(RT.maxGain, db)));
      measured++;
    }
    // 音量照加，尖峰用限幅器壓（以前是「會爆音就少加一點」：底片的人聲調過響度、通常要加好幾 dB，補錄就會比前後小聲）
    const gain = r3(cache[key] + (c.gainDb || 0));
    const name = `${c.id}-${createHash('sha1').update(JSON.stringify([st.size, Math.round(st.mtimeMs), gain, 'lim', RT.limitDb])).digest('hex').slice(0, 10)}.wav`;
    const dst = path.join(dir, name);
    if (!fs.existsSync(dst)) {
      const tmp = path.join(dir, `.${process.pid}-${name}`);
      try { ff(['-i', r.file, '-af', `volume=${gain}dB,${LIMITER()}`, '-ac', '1', '-ar', String(RT.rate), '-c:a', 'pcm_s16le', tmp]); fs.renameSync(tmp, dst); } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* 留著也沒關係 */ } }
    }
    out.push({ ...c, file: `assets/retakes/${name}`, volume: 1, gainDb: gain });
  }
  if (measured) { try { fs.writeFileSync(cacheFile, JSON.stringify({ base, db: cache })); } catch { /* 下次再量 */ } log(`補錄：量了 ${measured} 處前後句的人聲音量（新錄音照它對齊）`); }
  return out;
}
export function retakeKey(project) {
  const list = appliedRetakes(project);
  if (!list.length) return null;
  return createHash('sha1').update(JSON.stringify(list.map((r) => { const s = fs.statSync(r.file); return [r.from, r.to, r.len, path.basename(r.file), s.size, Math.round(s.mtimeMs)]; }))).digest('hex').slice(0, 12);
}

// 就地改 f32le 交錯 PCM：[from, to] 靜音（頭尾 fade 秒淡出淡入），新錄音（單聲道，複製到每個聲道）從 from 放進去
export function spliceRetakes(rawFile, list, { channels = 2, rate = RT.rate, fade = RT.fade } = {}) {
  if (!list.length) return 0;
  const fd = fs.openSync(rawFile, 'r+');
  try {
    const total = fs.fstatSync(fd).size / 4 / channels;
    for (const r of list) {
      const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', r.file, '-ac', '1', '-ar', String(rate), '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28, windowsHide: true });
      if (dec.status !== 0) throw new Error(`補錄 ${r.id} 讀不了：${String(dec.stderr).trim().slice(-200)}`);
      const take = new Float32Array(dec.stdout.buffer.slice(dec.stdout.byteOffset, dec.stdout.byteOffset + dec.stdout.length));
      const a = Math.max(0, Math.round(r.from * rate)), b = Math.min(total, Math.round(r.to * rate));
      if (b <= a) continue;
      const nf = Math.max(1, Math.round(fade * rate));
      // 前後各多讀 nf 個樣本做淡出／淡入
      const s0 = Math.max(0, a - nf), s1 = Math.min(total, b + nf);
      const buf = Buffer.alloc((s1 - s0) * channels * 4);
      fs.readSync(fd, buf, 0, buf.length, s0 * channels * 4);
      const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
      for (let i = s0; i < s1; i++) {
        let g;
        if (i < a) g = (a - i) / nf;           // 原本的聲音在接點前淡出
        else if (i >= b) g = (i - b) / nf;     // 接點後淡入
        else g = 0;
        const k = i - a, v = k >= 0 && k < take.length ? take[k] : 0;
        for (let c = 0; c < channels; c++) { const p = (i - s0) * channels + c; f[p] = f[p] * g + v; }
      }
      fs.writeSync(fd, buf, 0, buf.length, s0 * channels * 4);
    }
  } finally { fs.closeSync(fd); }
  return list.length;
}

// 補錄台的整體狀態（數字給頁首、status.mjs）
export function summary(P) {
  const { items } = listItems(P);
  const c = { total: items.length, todo: 0, pending: 0, applied: 0, done: 0, marked: 0 };
  for (const x of items) { c[x.state.status] = (c[x.state.status] || 0) + 1; if (x.state.mark) c.marked++; }
  return c;
}
