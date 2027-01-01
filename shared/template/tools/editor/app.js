// 剪輯台主程式：載入狀態、以選取為中心的屬性面板、時間軸操作（裁剪、分割、音量線、字幕、音效）、右鍵選單（選單元件在 menu.js）、復原、自動存檔、更新預覽、鍵盤
import { groupIssues, issueId, hideKey, plainText, splitHidden } from './issues.mjs';
import {
  defaultEdit, normEdit, mergeCuts, cutTotal, outOf, cutIndexAt, joinPoints, joinFor, cleanJoins, joinOutTimes,
  fmt, fmtTC, fmtFine, parseTC, fmtSec, fmtDb, fmtDbShort, clamp, r3, dbToGain, gainAt, JOIN_TOL, DIP_DEFAULT, TC_FPS, lookCss, ownSfx, sortOwnSfx, ownSfxView,
  adjOf, adjMoved, setAdj, sfxSpan, SFX_MIN,
  bedLane, bedHasMusic, bedLiveDb, BED_VOL, bedMutedAt, endingLane, outroLane, roughOf, timing, leadOf, coverOf, COVER,
} from './model.mjs';
import { applyCueOp, stepPlan, remapMarks, remapWordMark, fixAnchors, refsTo, refTime, replay, canInsert, canSplit, canMerge, gapAround, splitPos, anchorFor, parseRef, RULES } from './subtitles.mjs';
import { visibleLen, richPlain, lineLens, splitItem, joinItem, parseAttrs, findSceneDef, findFxDef, toggleEmph } from './text.mjs';
import { Timeline, LANES, TRACK_NAMES } from './timeline.js';
import { SPEEDS, speedLabel, modelOf, fieldsOf, knotsOf, zoneAt, cutAt, setRate, freezeAt, joinAt, isPlain, trimModel } from './speed.mjs';
import { transitionOf, speedSummary } from './motion.mjs';
import { SimPreview, PlayerPreview } from './preview.js';
import { soundOf, liveStrip, liveOk } from './live-sound.mjs';
import { QUOTE, QUOTE_SIZE, QUOTE_LS, QUOTE_GAP, quoteParse, quoteBox, quoteHeight, quoteGap, quoteLineSpacing, quoteDefaultWidth, clampQuotePos, jySize, jyWidth } from './ending-layout.mjs';
import { openMenu, closeMenu } from './menu.js';
import { RQ_TAGS, RQ_REDO, RQ_REDO_NOTE, rqKindOf, rqTime, rqSpan, rqWhat, rqShown, rqFile, rqCommand as rqCommandOf, rqMarkdown as rqMarkdownOf, rqStamp, rqAround, rqInsertPath } from '/lib/requests-md.mjs';
import { CAP_LOOKS, CAP_FONTS, CAP_WEIGHTS, CAP_SIZE, CAP_DEFAULT, sanitizeCaptionStyle, resolveCaptionStyle, captionGeom, captionRootVars, captionFontFace, describeCaptionStyle, CAP_VARS, CAP_LIFT, clampLift, describeLift, parseCaptionMarks, fmtCaptionMarks, markWords } from '/lib/caption-style.mjs';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const r2 = (n) => Math.round(n * 100) / 100;
const TRANS = [['cut', '直接切'], ['fade', '淡入淡出'], ['slide', '滑入滑出'], ['zoom', '縮放'], ['whip', '甩鏡']];
const JOIN_TYPES = [['none', '無'], ['dip', '過黑'], ['punch', '放大']];
const KIND_ZH = { cut: '你剪掉的範圍', ng: 'NG 重錄（剪乾淨時剪掉）', pause: '停頓（剪乾淨時剪掉）' };
// 給人看的名詞只有三個：字卡（模板版面）、動畫、素材（錄影、圖片）。修改單給 AI 的那一行才寫內部名稱（rqInfo 的 what）
const TYPE_ZH = { scene: '字卡', fx: '字卡', custom: '動畫', media: '素材' };
const SEG_KEYS = { common: ['sfxVolume', 'sfx'], media: ['enter', 'exit', 'volume', 'from', 'to', 'in', 'out', 'speed', 'hold', 'retime', 'anchor'], scene: ['slots'], custom: ['slots'], fx: ['vars'] };
// 初剪預覽：plan.json 在了、還沒排段落。可以看字幕、改字；卡片和動畫要等分鏡
const roughStage = () => !!app.server?.plan?.exists && !app.server.plan.error && !app.scenes.some(isObj);
const SPEED_KEYS = ['in', 'out', 'speed', 'hold', 'retime'];   // 畫面速度的欄位：拿掉要明講（寫 null）
// 提示卡：元素 id → 代號（記在 shared/setting.json 的 editor.seen；localStorage 的鍵是 auto-edit-editor.<代號>）。改了內容、想讓看過的人再看一次就換版號
const HINTS = { coach: 'coach.v3', coachFinal: 'coach-final.v1', coachRough: 'coach-rough.v1' };
const AUTOSAVE_MS = 1000;   // 停手多久就自動存
const CHECK_MS = 4000;      // 存檔後多久跑檢查（長片一次要 9 秒，連續改的時候不要一直跑）

// ---------- 狀態 ----------
const app = {
  server: null, dur: 0, fps: 30,
  plan0: null, cues0: [], scenes: [], cues: [], srtOps: [],
  edit: defaultEdit(), savedEdit: defaultEdit(), base: null, sfxMemory: {}, canStash: false,
  splits: [], sel: { a: null, b: null }, selection: null, selLane: null,
  report: null, reportReady: false, auditIssues: null, hiddenChecks: new Set(), requests: [], items: [], itemsView: [], animRows: 1, itemsHint: '檢查中…', sfxView: [], moodView: [], pieces: [], points: [],
  voiceOnly: [], voiceUncovered: [], uncovered: [], look: null, savedLook: null, lookPrev: {}, lookCss: 'none', theme: 'light', savedTheme: 'light', cap: null, savedCap: null, capDefault: true, marks: [], savedMarks: [], words: [], savedWords: [], cutpoints: [], peaks: null, peaksHint: '波形計算中…', thumbs: {}, snapOn: true, tool: 'select',
  endMotion: 'type', savedEndMotion: 'type',   // 077 片尾金句的文字動畫（plan.json 的 ending.motion；沒寫＝工作區預設）
  endText: {}, savedEndText: {},   // 082 片尾金句的字、位置、字級（plan.json 的 ending.quote／x／y／size；沒有的鍵＝沒寫，用預設）
  lead: 0,   // 126 片頭封面幾秒（影片前面；時間軸上是負的秒數）
  endView: null, outroView: null, endDur: 0,   // 076 片尾：片尾卡（model.mjs endingLane）、片尾配樂（outroLane）、片尾卡接在影片後面幾秒（時間軸多畫這一段，只能看）
  bedVol: 0, savedBedVol: 0, bedView: null, bedPeaks: null,   // 057 背景音樂：plan.json 的 bed.volume、時間軸那一軌（model.mjs bedLane）、上一次 build 的 wav 波形
  tracks: { anim: {}, media: {}, main: {}, cap: {}, voice: {}, sfx: {}, bed: {} },
  undoStack: [], redoStack: [], savedSnap: '', lastCoalesce: null, gesture: null, busy: false, building: false,
  side: 'insp', t: 0, mode: 'sim', stopAt: null, outDur: 0, ver: 0, drawRequested: true, rate: 0, loud: null,
  // 畫布（009 FR-120）：/api/state 的 canvas（server 用 lib/canvas.mjs 算）；還沒載入時當橫式
  canvas() { return this.server?.canvas || { format: 'landscape', W: 1920, H: 1080, maxChars: RULES.capMax }; },
};
window.__editor = app;
const capMax = () => app.canvas().maxChars;
let rqLoaded = false;   // 除錯與實測用

// ---------- 小工具 ----------
async function api(method, url, body, { keepalive = false } = {}) {
  try {
    const r = await fetch(url, { method, keepalive, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { data = null; }
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: { message: '連不到剪輯台（可能已經關掉了）→ 請 AI 重新啟動剪輯台後重新整理頁面' } };
  }
}
function toast(msg, kind = 'ok', ms = 3200, { busy = false, actions = [] } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${busy ? 'busy' : kind}`;
  el.innerHTML = `<div class="msg"><span class="t"></span>${busy ? '<div class="bar"></div>' : ''}</div>`;
  el.querySelector('.t').textContent = msg;
  for (const [label, fn] of actions) { const b = document.createElement('button'); b.className = 'small'; b.textContent = label; b.addEventListener('click', () => { fn(); el.remove(); }); el.append(b); }
  $('#toasts').append(el);
  if (ms > 0) setTimeout(() => el.remove(), ms);
  return { el, set: (m) => { el.querySelector('.t').textContent = m; }, close: () => el.remove() };
}
function banner(html, kind = '', buttons = []) {
  const b = $('#banner');
  if (!html) { b.hidden = true; b.innerHTML = ''; return; }
  b.className = `banner ${kind}`;
  b.innerHTML = `<span class="grow">${html}</span>`;
  for (const [label, fn, cls] of buttons) { const btn = document.createElement('button'); btn.textContent = label; btn.className = cls || 'small'; btn.addEventListener('click', fn); b.append(btn); }
  b.hidden = false;
}
const frameSnap = (t) => r3(Math.round(t * app.fps) / app.fps);
const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 私密視窗等：不記也沒關係 */ } },
};
// 提示卡只跳第一次（044）：關掉過的記在這台機器的 shared/setting.json（/api/hints），每支影片、每個 port 的剪輯台讀同一份。
// 服務讀不到、寫不進去（還沒重開的舊服務、設定檔壞了）才退回這個瀏覽器自己記（localStorage，只管這個 port）；兩邊有一邊記了就不再跳
let hintsSeen = new Set();
const hintsReady = api('GET', '/api/hints').then((r) => { if (Array.isArray(r.data?.seen)) hintsSeen = new Set(r.data.seen); });
const hintSeen = (el) => hintsSeen.has(HINTS[el]) || !!storage.get(`auto-edit-editor.${HINTS[el]}`);
async function closeHint(el) {
  $(`#${el}`).hidden = true;
  hintsSeen.add(HINTS[el]);
  const r = await api('POST', '/api/hints', { seen: HINTS[el] }, { keepalive: true });
  if (!(r.ok && r.data?.ok)) storage.set(`auto-edit-editor.${HINTS[el]}`, '1');
}
const sceneById = (id) => app.scenes.find((s) => isObj(s) && s.id === id) || null;
// 一段在講什麼：時間軸、段落清單、現在這段都用這一句，不用檔名
const segTitle = (sc) => String(sc?.story?.say || sc?.story?.idea || '').trim();
const customDef = (sc) => app.server?.schema?.custom?.find((x) => x.template === sc?.template) || null;
// 這段是什麼：內容設計動畫、模板動畫：主體四周貼標籤、自訂動畫（AI 手寫的）
const customKind = (sc) => (sc?.design ? '動畫（為這段設計）' : sc?.template ? `動畫：${customDef(sc)?.zh || sc.template}` : '動畫');
// 時間綁在哪裡的白話：第 12 句、第 12 句結尾、第 12 句講到「手機」
function refZh(v) {
  if (typeof v !== 'string') return Number.isFinite(v) ? `${r2(v)} 秒` : '—';
  const m = /^#(\d+)(e?)(?:@(.+?))?(?:([+-])([\d.]+))?$/.exec(v);
  if (!m) return v;
  return `第 ${m[1]} 句${m[2] ? '結尾' : ''}${m[3] ? `講到「${m[3]}」` : ''}${m[4] ? `${m[4] === '+' ? '後' : '前'} ${m[5]} 秒` : ''}`;
}
const savedSceneById = (id) => (app.plan0?.scenes || []).find((s) => isObj(s) && s.id === id) || null;
const segType = (sc) => sc?.type ?? 'scene';
app.mediaSeg = (id) => app.server?.media.find((m) => m.id === id) || null;
app.requestDraw = () => { app.drawRequested = true; };
app.isCutRange = (a, b) => app.edit.cuts.some(([x, y]) => a >= x - 0.01 && b <= y + 0.01);
app.captionAt = (t) => {
  const c = app.cues;
  let lo = 0, hi = c.length - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (c[m].end <= t) lo = m + 1; else if (c[m].start > t) hi = m - 1; else return c[m]; }
  return null;
};
app.gapAt = (t) => {
  const k = app.cues.findIndex((c) => c.start > t);
  const after = k < 0 ? (app.cues.length ? app.cues[app.cues.length - 1].n : 0) : k === 0 ? 0 : app.cues[k - 1].n;
  const g = canInsert(app.cues, after, app.dur);
  return g.ok ? { after, lo: g.lo, hi: g.hi } : null;
};
app.trackLocked = (k) => !!app.tracks[k]?.lock;
app.trackMuted = (k) => (k === 'bed' ? bedHasMusic(app.bedView) && bedMutedAt(app.bedVol) : (k === 'voice' || k === 'sfx' || k === 'media') && app.edit.volume[k] <= -60);
// 057 背景音樂：即時試聽補幾 dB（音量和做進 wav 的差）；快速試聽播哪一條（曲子和這次的設定對得上才播：換了曲子、拿掉了要等更新預覽；靜音＝增益 0）
app.bedLiveDb = () => bedLiveDb(app.bedVol, app.server?.bed?.built);
app.bedPlay = () => {
  const b = app.server?.bed?.built, v = app.bedView;
  if (!b?.url || !bedHasMusic(v) || v.music !== b.music) return null;
  return { url: b.url, at: b.at || 0, dur: b.dur, gain: app.trackMuted('bed') ? 0 : dbToGain(app.bedLiveDb()) };
};
// 076 片尾配樂：快速試聽播上一次 build 烤好的那一段（淡入淡出、音量都在檔案裡）；曲子和這次的設定對得上才播（換了曲子要等更新預覽）
app.outroPlay = () => {
  const b = app.server?.end?.outro, v = app.outroView;
  if (!b?.url || !v || v.music !== b.music) return null;
  return { url: b.url, at: b.at || 0, dur: b.dur, gain: 1 };
};
// 片尾卡的示意（快速試聽走到片尾卡那幾秒時放）：圖和金句照上一次 build 的；還沒 build 過就只有字
app.endCard = () => {
  if (!app.endView) return null;
  const L = app.server?.end?.layout || null;
  return { dur: app.endView.dur, image: app.endView.image, lines: endLines(), layout: L && { ...L, quote: { ...L.quote, ...endBox() } }, motion: app.endMotion };
};
const ENDING_SHOW_AT = 6.5;   // 082 改字、改字級時把播放頭帶到片尾卡的這一秒（打字機 0.633＋5.23 秒打完，還沒淡出）
// 082 片尾金句現在的字：這一集改過的（null＝不放）；沒改過照檢查報告（講稿最後的 > 引言、金句字卡）
//   文字框照畫面上的分行放（一行一行）：框裡看到的＝畫面上的；有換行＝作者分的行，標點照留、不自動折行（ending-layout.mjs quoteParse）
const endParse = () => ('quote' in app.endText ? quoteParse(app.endText.quote) : { lines: app.endView?.lines || [], manual: !!app.endView?.manual });
const endQuoteText = () => ('quote' in app.endText ? app.endText.quote ?? '' : (app.endView?.lines || []).join('\n'));
const endLines = () => endParse().lines;
const endBox = () => quoteBox(app.endText, endParse());
app.endQuoteShown = () => { const q = endParse(); return q.lines.join(q.manual ? '／' : '，'); };   // 時間軸的片尾卡方塊、「現在」列、提示寫的金句（改過就是改過的）
// 完成影片預覽直接改金句框（preview.js applyEnding）：位置、字級；字和上次 build 的不一樣就先換成整段（文字動畫要更新預覽才照新的字排）
app.endLive = () => (app.endView ? { box: endBox(), lines: endLines(), built: app.server?.end?.ending?.quote || [] } : null);
// 126 片頭封面（plan.json edit.cover）：這一集有封面圖才有，沒有就不留（存檔時也不寫）
const withCover = (e) => { if (app.server?.cover) e.cover ??= coverOf(); else delete e.cover; return e; };
let coverImg = null;
app.coverImg = () => {
  const url = app.server?.cover?.url;
  if (!url) return null;
  if (coverImg?.dataset.url !== url) { coverImg = new Image(); coverImg.dataset.url = url; coverImg.onload = () => timeline.invalidate(); coverImg.src = url; }
  return coverImg;
};
app.startAt = () => (app.lead ? -app.lead : 0);   // 時間軸的開頭（含片頭封面，rough 秒數是負的）
app.endAt = () => app.dur + app.endDur;   // 時間軸的結尾（含片尾卡）
// 101 內部一律記 rough.mp4 秒數；畫面上寫的、使用者打的時間一律是完成影片的時間（扣掉剪掉的範圍，補錄變長變短也算），剪了馬上跟著變
const filmT = (t) => outOf(t, timing(app.edit));
const roughT = (o) => roughOf(o, timing(app.edit));
const roughEndT = (o) => r3(roughT(Math.max(0, o - 0.0005)) + 0.0005);   // 結束時間剛好在剪接處：停在剪掉的範圍前面，不跨過去
const fmtAt = (t, d = 1) => fmt(filmT(t), d);
const fmtFineAt = (t) => fmtFine(filmT(t));
const filmLen = (a, b) => fmtSec(filmT(b) - filmT(a));
const spanAt = (a, b) => (app.edit.cuts.some(([x, y]) => a >= x - 1e-6 && b <= y + 1e-6) ? `${fmtAt(a)}，整段剪掉了` : `${fmtAt(a)} – ${fmtAt(b)}`);
const spanFineAt = (a, b) => `${fmtFineAt(a)} – ${fmtFineAt(b)}`;
const cutAtText = ([a, b]) => `${fmtAt(a)} 剪掉 ${fmtSec(b - a)}`;   // 剪掉的範圍在完成影片裡只是一個點
app.isSelected = (kind, id) => app.selection?.kind === kind && app.selection.id === id;
app.headTail = () => {
  const c = app.edit.cuts;
  return { head: c.length && c[0][0] <= 0.001 ? c[0][1] : 0, tail: c.length && c[c.length - 1][1] >= app.dur - 0.001 ? c[c.length - 1][0] : app.dur };
};
app.nextPointAfter = (p) => {
  const o = outOf(p.at, timing(app.edit));
  for (const q of app.points) if (q !== p && outOf(q.at, timing(app.edit)) > o + 0.05) return q.at;
  return app.dur;
};
let fxCache = null;
app.fxCtx = () => {
  if (!fxCache || fxCache.ver !== app.ver) fxCache = { ver: app.ver, edit: app.edit, outDur: app.outDur, joinOuts: joinOutTimes(app.edit, app.points, app.outDur) };
  return fxCache;
};
let snapCache = null;
app.snapCandidates = ({ play = false } = {}) => {
  if (!snapCache || snapCache.ver !== app.ver) {
    const c = [];
    for (const q of app.cues) { c.push({ t: q.start, kind: 'cueStart', n: q.n }, { t: q.end, kind: 'cueEnd', n: q.n }); }
    for (const [a, b] of app.edit.cuts) c.push({ t: a, kind: 'cut' }, { t: b, kind: 'cut' });
    for (const p of app.points) if (p.kind !== 'cut') c.push({ t: p.at, kind: 'point' });
    for (const it of app.itemsView) c.push({ t: it.start, kind: 'item' }, { t: it.end, kind: 'item' });
    for (const t of app.splits) c.push({ t, kind: 'split' });
    snapCache = { ver: app.ver, list: c };
  }
  const extra = app.gesture && !play ? [] : [{ t: app.t, kind: 'play' }];   // 拖曳時預覽會跟著邊緣走，播放頭不當吸附點（065 拖音效時播放頭不動：play＝照樣吸）
  if (app.sel.a != null) extra.push({ t: app.sel.a, kind: 'item' });
  if (app.sel.b != null) extra.push({ t: app.sel.b, kind: 'item' });
  return snapCache.list.concat(extra);
};

// ---------- 快照、復原 ----------
const editableScenes = () => app.scenes;
// 快照記著它是對哪一版檔案算的（base）：自動存檔之後檔案已經往前走，復原時要先把檔案換回那一版
const snapshot = () => JSON.stringify({ base: app.base, edit: app.edit, scenes: editableScenes(), ops: app.srtOps, cues: app.cues, splits: app.splits, look: app.look, theme: app.theme, cap: app.cap, marks: app.marks, words: app.words, bedVol: app.bedVol, endMotion: app.endMotion, endText: app.endText });
const dirtySnap = () => JSON.stringify({ edit: app.edit, scenes: editableScenes(), ops: app.srtOps, look: app.look, theme: app.theme, cap: app.cap, marks: app.marks, words: app.words, bedVol: app.bedVol, endMotion: app.endMotion, endText: app.endText });
const isDirty = () => app.savedSnap !== '' && dirtySnap() !== app.savedSnap;
// 058 還沒存的修改是不是只有直接套得上的（聲音：人聲、音效、素材原聲、背景音樂、範圍音量、各段音量；字幕樣式；整則的重點字幕。
// editor/live-sound.mjs 的 liveStrip 拿掉的那幾個欄位；cap、marks、words 是頁面上的字幕樣式和重點字幕（整則的、只標幾個字的））
// 字幕只改字的操作（r8：完成影片預覽直接換字，preview.js applyText）；改時間、分割、合併、刪句不算
const textOnlyOp = (o) => o?.op === 'set' && Object.keys(o).every((k) => k === 'op' || k === 'n' || k === 'text');
const restSnap = (snap) => { const o = JSON.parse(snap), st = liveStrip({ edit: o.edit, scenes: o.scenes }); return JSON.stringify({ ...o, edit: st.edit, scenes: st.scenes, ops: (o.ops || []).filter((x) => !textOnlyOp(x)), bedVol: undefined, cap: undefined, marks: undefined, words: undefined, endText: endTextOnly(o.endText) }); };
const endTextOnly = (e) => (e && 'quote' in e ? { quote: e.quote } : {});   // 082 金句的位置、字級直接套；字要更新預覽
const dirtyLiveOnly = () => isDirty() && restSnap(dirtySnap()) === restSnap(app.savedSnap);
// 頁面上現在的聲音（還沒存的也算）：完成影片預覽照它和做進去的值（/api/state 的 preview.sound）的差改音量
let soundCache = null;
app.soundNow = () => {
  if (soundCache?.ver !== app.ver) soundCache = { ver: app.ver, v: soundOf({ edit: app.edit, scenes: app.scenes, bed: { volume: app.bedVol } }) };
  return soundCache.v;
};
// 還有改了、但完成影片預覽看不到的修改（「更新預覽」發光）：只差聲音、字幕樣式、重點字幕、字幕只改字的不算（預覽裡直接改音量、改字幕）。
// 做進去時是靜音、現在打開了（乘多少都還是靜音），或讀不到播放器裡的東西（退回原本的做法）時照樣要更新預覽
function previewPending() {
  const pv = app.server?.preview;
  if (!pv?.built) return true;
  const dirty = isDirty();
  if (!pv.stale && !dirty) return false;
  if (pv.stale && !pv.liveOnly) return true;
  if (dirty && !dirtyLiveOnly()) return true;
  if (app.mode === 'player' && player.live && !player.live.on) return true;
  return !liveOk(pv.sound, app.soundNow());
}
// r8 完成影片預覽能不能直接換字幕的字：每一則的時間和上次 build 一樣（伺服器說只差直接套得上的、還沒存的字幕操作都只改字）
app.textLive = () => { const pv = app.server?.preview; return !!pv?.built && (!pv.stale || pv.liveOnly) && app.srtOps.every(textOnlyOp); };
// 只差直接套得上的、已經套進完成影片預覽
const liveApplied = () => { const pv = app.server?.preview; return !!pv?.built && (pv.stale || isDirty()) && !previewPending(); };
// /api/state、/api/version、存檔、復原回來的預覽狀態（built、stale、liveOnly、sound）；有變回傳 true
function syncPreview(v) {
  const pv = app.server?.preview;
  if (!pv || !v) return false;
  const keys = ['built', 'stale', 'builtMtime', 'liveOnly', 'sound'];
  if (keys.every((k) => same(pv[k] ?? null, v[k] ?? null))) return false;
  for (const k of keys) pv[k] = v[k] ?? null;
  return true;
}

function normalize() {
  app.edit.cuts = mergeCuts(app.edit.cuts);
  cleanJoins(app.edit, app.cutpoints, app.dur);
  app.edit.gains = app.edit.gains.filter((g) => g.to - g.from >= 0.05).sort((a, b) => a.from - b.from);
  sortOwnSfx(app.edit.sfx);
  app.splits = [...new Set(app.splits.map(r3))].filter((t) => t > 0.001 && t < app.dur - 0.001 && cutIndexAt(t, app.edit.cuts) < 0 && !app.edit.cuts.some(([a, b]) => Math.abs(t - a) < 0.01 || Math.abs(t - b) < 0.01)).sort((a, b) => a - b);
}
// 復原、重做正在換檔案（等伺服器那一下）：先不收新的修改，不然回應到了會被換掉、重做也拿不回來
const historyBlocked = () => { if (!app.historyBusy) return false; toast('正在復原，等一下再改', 'warn', 1500); return true; };
function mutate(fn, { coalesce = null, inspector = false } = {}) {
  if (historyBlocked()) return false;
  const before = snapshot();
  const now = performance.now();
  const merge = coalesce && app.lastCoalesce?.key === coalesce && now - app.lastCoalesce.t < 1500;
  const res = fn();
  if (res === false) return false;
  normalize();
  if (snapshot() === before) return false;
  if (!merge) { app.undoStack.push(before); if (app.undoStack.length > 300) app.undoStack.shift(); }
  app.redoStack = [];
  app.lastCoalesce = coalesce ? { key: coalesce, t: now } : null;
  changed({ inspector });
  return true;
}
// 拖曳：開始時記快照，過程中直接改，放開時一次進復原清單
app.gestureBegin = () => { app.gesture = snapshot(); };
app.gestureEnd = (commit = true) => {
  const before = app.gesture;
  app.gesture = null;
  if (!before) return;
  if (!commit) { restore(before); return; }
  normalize();
  if (snapshot() !== before) { app.undoStack.push(before); app.redoStack = []; app.lastCoalesce = null; }
  changed({ inspector: true });
};
function restore(s) {
  const o = JSON.parse(s);
  app.edit = withCover(normEdit(o.edit));
  app.scenes = o.scenes; app.srtOps = o.ops; app.cues = o.cues; app.splits = o.splits || []; app.look = o.look ?? null; app.theme = o.theme ?? app.savedTheme; app.cap = 'cap' in o ? o.cap : app.savedCap; app.marks = o.marks ?? app.savedMarks; app.words = o.words ?? app.savedWords; app.bedVol = o.bedVol ?? app.savedBedVol; app.endMotion = o.endMotion ?? app.savedEndMotion; app.endText = o.endText ?? app.savedEndText;
  app.lastCoalesce = null;
  if (app.selection?.kind === 'cue' && !app.cues.some((c) => c.n === app.selection.id)) app.selection = null;
  changed({ inspector: true });
}
// 復原、重做：一次一步，照順序（換檔案要等伺服器）
let historyQueue = Promise.resolve();
const sameBase = (a, b) => !!a && !!b && a.hash === b.hash && (a.srtHash ?? null) === (b.srtHash ?? null);
async function stepHistory(from, to, done) {
  await savePromise;
  if (!from().length) return;
  if (app.gesture) { toast('放開滑鼠再復原', 'warn', 2000); return; }
  const target = from().pop(), o = JSON.parse(target);
  let here = snapshot();
  if (!sameBase(o.base, app.base)) {
    clearTimeout(saveTimer);
    app.busy = true;
    app.historyBusy = true;
    setSaveState('busy', '復原中…');
    let r;
    try { r = await api('POST', '/api/restore', { base: app.base, to: o.base }); } finally { app.busy = false; app.historyBusy = false; }
    // 等回應時還是動到了（例如中文選字剛好送出）：算進「回到這裡」，重做拿得回來，不會憑空不見
    here = snapshot();
    if (!r.ok) {
      // 檔案被別人改過、或版本已經不在：這一步（和更早的）回不去。其他（輸出中、一時連不到）等一下還能再按
      if (r.status === 410 || r.data?.error === 'conflict') from().length = 0;
      else from().push(target);
      renderHeader();
      toast(r.data?.message || '這一步回不去了', 'warn', 5000);
      return;
    }
    applySaved(r.data);
    app.saveSeq++;
    if (r.data?.preview) syncPreview(r.data.preview);   // 058：伺服器順便說是不是只差直接套得上的
    else if (app.server?.preview?.built) app.server.preview.stale = true;
    scheduleCheck();
  }
  to().push(here);
  restore(target);
  renderMode();
  toast(done, 'ok', 1200);
}
const historyFailed = (e) => { app.busy = false; renderHeader(); toast(`復原沒有成功：${e.message}`, 'err', 5000); };
function undo() { historyQueue = historyQueue.then(() => stepHistory(() => app.undoStack, () => app.redoStack, '已復原')).catch(historyFailed); return historyQueue; }
function redo() { historyQueue = historyQueue.then(() => stepHistory(() => app.redoStack, () => app.undoStack, '已重做')).catch(historyFailed); return historyQueue; }

// ---------- 衍生資料（時間軸畫的東西）----------
function recompute() {
  app.ver++;
  app.lead = app.dur > 0 ? leadOf(app.edit) : 0;
  app.points = joinPoints(app.edit, app.cutpoints, app.dur);
  app.outDur = Math.max(0, filmT(app.dur));   // 剪掉的、補錄變長變短的都算
  // 主軌片段：0、結尾、分割點、剪掉範圍的邊緣隔開
  const bs = [...new Set([0, app.dur, ...app.splits, ...app.edit.cuts.flat()].map(r3))].filter((t) => t >= 0 && t <= app.dur).sort((a, b) => a - b);
  app.pieces = [];
  for (let i = 0; i < bs.length - 1; i++) { const a = bs[i], b = bs[i + 1]; if (b - a > 0.001 && cutIndexAt((a + b) / 2, app.edit.cuts) < 0) app.pieces.push({ a, b, key: a.toFixed(3) }); }
  // 段落：檢查報告的位置（rough 秒數），本機改過的照新時間平移
  const list = [];
  const reportItems = app.items.length ? app.items : localItems();
  for (const it of reportItems) {
    const sc = sceneById(it.id), sb = savedSceneById(it.id);
    const o = { ...it, vend: it.shownEnd ?? it.end };
    if (sc && sb) {
      const ds = (refTime(sc.from ?? sc.at, app.cues) ?? 0) - (refTime(sb.from ?? sb.at, app.cues0) ?? 0);
      if (segType(sc) === 'media') {
        const s = refTime(sc.from, app.cues);
        let e = sc.to != null ? refTime(sc.to, app.cues) : Number.isFinite(sc.duration) ? (s ?? 0) + sc.duration : null;
        if (s != null) { o.start = r3(s); o.end = r3(e ?? s + (it.end - it.start)); o.vend = o.end; }
      } else if (Number.isFinite(ds) && Math.abs(ds) > 1e-4) {
        o.start = r3(it.start + ds);
        const de = sc.to != null && sb.to != null ? (refTime(sc.to, app.cues) ?? 0) - (refTime(sb.to, app.cues0) ?? 0) : ds;
        o.end = r3(it.end + (Number.isFinite(de) ? de : ds)); o.vend = r3(o.vend + (Number.isFinite(de) ? de : ds));
      } else if (sc.to != null && sb.to != null) {
        const de = (refTime(sc.to, app.cues) ?? 0) - (refTime(sb.to, app.cues0) ?? 0);
        if (Number.isFinite(de) && Math.abs(de) > 1e-4) { o.end = r3(it.end + de); o.vend = r3(o.vend + de); }
      }
      o.ds = Number.isFinite(ds) ? ds : 0;
      o.textDirty = !same(sc.slots, sb.slots) || !same(sc.vars, sb.vars);
    }
    if (o.type === 'media' && sc) {
      const m = app.mediaSeg(o.id);
      o.enterNow = same(sc.enter, sb?.enter) ? it.enter ?? null : sc.enter ?? null;
      o.exitNow = same(sc.exit, sb?.exit) ? it.exit ?? null : sc.exit ?? null;
      Object.assign(o, { in: Number.isFinite(sc.in) ? sc.in : 0, speed: Number.isFinite(sc.speed) ? sc.speed : 1, volume: sc.volume === undefined ? null : sc.volume,
        enter: sc.enter ?? null, exit: sc.exit ?? null, mediaKind: m?.kind || 'video', srcName: String(sc.src || '').split('/').pop(), srcDur: m?.info?.dur ?? null,
        knots: speedDirty(sc, sb) || !same(sc.from, sb?.from) || !same(sc.to, sb?.to) ? knotsOf(speedModel(sc, o.end - o.start, o.start, null), m?.info?.dur ?? null) : it.out?.annotations?.knots ?? null,
        pipShift: it.out?.pipShift ?? null });
    }
    o.inCut = app.edit.cuts.some(([a, b]) => o.start < b && o.end > a);
    o.title = segTitle(sc) || segFallback(sc, o);
    list.push(o);
  }
  list.sort((a, b) => a.start - b.start);
  const ends = [];
  for (const it of list) {
    if (it.type === 'media') continue;
    let r = ends.findIndex((e) => e <= it.start + 0.001);
    if (r < 0) { r = ends.length; ends.push(0); }
    ends[r] = it.vend ?? it.end;
    it.row = r;
  }
  app.animRows = Math.max(1, Math.min(3, ends.length));
  app.itemsView = list;
  // 音效標記
  const sv = [];
  for (const it of list) {
    const sc = sceneById(it.id), sb = savedSceneById(it.id);
    const savedMuted = sb?.sfx === null;
    const curMuted = sc?.sfx === null;
    const savedSegDb = Number.isFinite(sb?.sfxVolume) ? sb.sfxVolume : 0, curSegDb = Number.isFinite(sc?.sfxVolume) ? sc.sfxVolume : 0;
    const dGlobal = app.edit.volume.sfx - app.savedEdit.volume.sfx;
    // 050 剛換了一顆、還沒存：檢查報告還是舊的那一顆，先照新的名稱顯示和試聽（音量照那一顆的預設）
    const swap = sc && sb && !same(sc.sfx, sb.sfx) ? sfxNameOf(sc.sfx) : null;
    const swapDb = swap ? ownSfxView({ at: 0, db: curSegDb }, soundConf(swap), app.edit.volume.sfx).db : null;
    // 120 key 帶冒號的（"x0402:success"）是附加音效，不是這段的主音效；sfxOff＝使用者刪掉的那幾顆，畫成灰的
    [...(it.sfx || []), ...(it.sfxOff || [])].forEach((m, j) => {
      const main = j === 0 && !savedMuted && (!m.key || m.key === it.id);
      const now = main && swap && swap !== m.name;
      const db = now ? swapDb : m.db == null ? null : m.db - savedSegDb + curSegDb + dGlobal;
      // 065 拖過、裁過的：檢查報告的 base（沒拖之前檔案的起點）＋現在的 edit.sfxAdjust（還沒存的也算）；舊的報告沒有 key＝不能拖、不能裁
      const sp = sfxSpan(r3((m.key ? m.base ?? m.at : m.at) + (it.ds || 0)), now ? soundConf(swap)?.seconds ?? null : m.len ?? null, m.key ? adjOf(app.edit, m.key) : null);
      sv.push({ id: `${it.id}:${j}`, segId: it.id, key: m.key || null, name: now ? swap : m.name, at: sp.start, len: sp.dur, off: sp.off, span: sp, full: now ? soundConf(swap)?.seconds ?? null : m.len ?? null, main, muted: (main && curMuted) || !!adjOf(app.edit, m.key)?.off, db, gain: db == null ? 0 : dbToGain(db) });
    });
    if (sc && !sv.some((m) => m.segId === it.id && m.main)) {
      // 這段現在看不到主音效的標記：剛選了一顆（原本不放、或存檔時是靜音）→ 先放在段落開頭，檢查報告出來換成真的位置；
      // 存檔時已經靜音 → 在段落開頭放一顆灰色標記，點了可以取消靜音
      const mem = app.sfxMemory[it.id];
      if (swap) sv.push({ id: `${it.id}:new`, segId: it.id, name: swap, at: it.start, main: true, muted: false, db: swapDb, gain: dbToGain(swapDb) });
      else if (savedMuted && mem) sv.push({ id: `${it.id}:muted`, segId: it.id, name: sfxNameOf(mem.value) || '音效', at: it.start, main: true, muted: curMuted, db: null, gain: 0, ghost: true });
    }
  }
  // 050 自己加的音效（edit.sfx）：at 是聽到的那一刻，標記從音效檔開始播的地方畫起（和 AI 放的同一種畫法）
  app.edit.sfx.forEach((x, i) => {
    const v = ownSfxView(x, soundConf(x.sound), app.edit.volume.sfx), full = soundConf(x.sound)?.seconds ?? null, sp = sfxSpan(v.start, full, x);
    sv.push({ id: `own:${i}`, user: i, name: x.sound, at: sp.start, len: sp.dur, off: sp.off, span: sp, full, hit: x.at, main: false, muted: false, db: v.db, gain: dbToGain(v.db) });
  });
  // 065 情緒點的音效（檢查報告 moods[].cue）：和段落的音效一樣可以拖、可以裁（覆寫記在 edit.sfxAdjust 的 "mood:N"）；菱形照舊畫在情緒點上
  const dMood = app.edit.volume.sfx - app.savedEdit.volume.sfx;
  for (const m of app.moodView || []) {
    const c = m.cue || m.cueOff;
    if (!c?.key || !Number.isFinite(c.at)) continue;
    const sp = sfxSpan(c.base ?? c.at, c.len ?? null, adjOf(app.edit, c.key)), db = c.db == null ? null : c.db + dMood;
    sv.push({ id: c.key, key: c.key, mood: m.i, moodZh: m.zh, moodKind: m.kind, name: c.name, at: sp.start, len: sp.dur, off: sp.off, span: sp, full: c.len ?? null, main: false, muted: !!adjOf(app.edit, c.key)?.off, db, gain: db == null ? 0 : dbToGain(db) });
  }
  app.sfxView = sv.sort((a, b) => a.at - b.at);
  // 057 背景音樂軌：檢查報告的 bed（build 算的範圍、淡入淡出、壓低）；報告還沒好先看 plan.json
  app.bedView = bedLane(app.reportReady ? app.report?.data?.bed ?? null : undefined, app.server?.bed);
  // 076 片尾卡、片尾配樂：檢查報告的 ending／outro；報告還沒好先看上一次 build 做進預覽的（/api/state 的 end）
  const rep = app.reportReady ? app.report?.data ?? null : undefined;
  app.endView = endingLane(rep, app.server?.end);
  app.outroView = outroLane(rep, app.server?.end);
  const endDur = app.dur > 0 ? app.endView?.dur || 0 : 0;
  if (endDur !== app.endDur) { app.endDur = endDur; app.requestDraw?.(); }
}
// 這段沒有寫在講什麼時的名稱：不露檔名（x-design-d0101.html）和版型編號（07 重點字卡）
function segFallback(sc, o) {
  if (o.type === 'media') return o.srcName || o.label;
  if (o.type === 'custom') return sc?.template ? customDef(sc)?.zh || '動畫' : '動畫';
  return String(o.label || '').replace(/^\s*\S*\d\S*\s+/, '') || TYPE_ZH[o.type] || '';
}
// 檢查報告讀不到時：照 plan.json 自己算段落位置（章節轉場、預設長度不準，只是示意）
function localItems() {
  const out = [];
  for (const sc of app.plan0?.scenes || []) {
    if (!isObj(sc) || !sc.id) continue;
    const s = refTime(sc.from ?? sc.at, app.cues0);
    if (s == null) continue;
    let e = sc.to != null ? refTime(sc.to, app.cues0) : Number.isFinite(sc.duration) ? s + sc.duration : s + (sc.at && !sc.from ? 2.5 : 5);
    if (e == null || e <= s) e = s + 3;
    const type = segType(sc);
    const def = type === 'scene' ? findSceneDef(app.server?.schema?.scenes, sc.scene) : type === 'fx' ? findFxDef(app.server?.schema?.fx, sc.fx) : null;
    out.push({ id: sc.id, type, label: type === 'media' ? String(sc.src || '').split('/').pop() : def ? `${def.no ?? ''} ${def.zh}` : String(sc.scene ?? sc.fx ?? ''), start: r3(s), end: r3(e), sfx: [], warnings: 0, local: true });
  }
  return out;
}

// 正在屬性面板打字：不重畫（會丟游標、打斷注音）
function typingInInspector() {
  const a = document.activeElement;
  return !!a && $('#inspBody').contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['range', 'checkbox'].includes(a.type)));
}
function changed({ inspector = false } = {}) {
  recompute();
  if (timeline.setAnimRows(app.animRows)) rebuildHeads();
  updateLookCss();
  applyCapPreview();
  if (app.selection && !selectionExists(app.selection)) app.selection = null;
  renderHeader(); renderTimes(); renderStatus(); renderHeads(); renderCapButtons(); renderChapterSel();
  if (inspector && !typingInInspector()) renderInspector();
  renderSideSoon();
  timeline.invalidate();
  if (isDirty()) scheduleAutosave();
}
function selectionExists(s) {
  switch (s.kind) {
    case 'cue': return app.cues.some((c) => c.n === s.id);
    case 'item': case 'media': return app.itemsView.some((it) => it.id === s.id);
    case 'cut': return !!app.edit.cuts[s.id];
    case 'gain': return !!app.edit.gains[s.id];
    case 'piece': return app.pieces.some((p) => p.key === s.id);
    case 'join': return app.points.some((p) => Math.abs(p.at - s.id) < 1e-6);
    case 'sfx': return app.sfxView.some((m) => m.segId === s.id);
    case 'msfx': return app.sfxView.some((m) => m.key === s.id);
    case 'usfx': return !!app.edit.sfx[s.id];
    default: return true;
  }
}
app.select = (sel, { lane = null } = {}) => {
  app.selection = sel;
  if (lane) app.selLane = lane;
  if (sel && sel.kind !== 'range') app.sel = { a: null, b: null };
  sideReveal = true;
  renderInspector(); renderHeads(); renderCapButtons(); renderStatus(); renderRequests(); renderSideSoon();
  timeline.invalidate();
};

// ---------- 主軌：裁剪、分割 ----------
app.setSelection = (a, b, { live = false } = {}) => {
  app.sel = { a: a == null ? null : frameSnap(a), b: b == null ? null : frameSnap(b) };
  if (app.sel.a != null && app.sel.b != null && app.sel.b > app.sel.a) app.selection = { kind: 'range', id: 'range' };
  else if (app.selection?.kind === 'range') app.selection = null;
  if (!live) { renderInspector(); renderStatus(); }
  timeline.invalidate();
};
function tipMotion(it) {
  const tr = transitionOf(it), sp = speedSummary(it.knots);
  return `${tr.inText || tr.outText ? `\n進場 ${tr.inText || '—'}｜出場 ${tr.outText || '—'}` : ''}${sp ? `\n畫面速度：${sp}` : ''}`;
}
const selValid = () => app.sel.a != null && app.sel.b != null && app.sel.b - app.sel.a >= 1 / app.fps - 1e-6;
function setIn() { const a = frameSnap(app.t); app.setSelection(a, app.sel.b != null && app.sel.b > a ? app.sel.b : null); }
function setOut() { const b = frameSnap(app.t); app.setSelection(app.sel.a != null && app.sel.a < b ? app.sel.a : null, b); }
function cutRange(a, b) {
  b = Math.min(b, app.dur);
  if (b - a > app.dur - 0.6) { toast('不能把整支影片都剪掉', 'err'); return; }
  if (b - a < 1 / app.fps) return;
  mutate(() => { app.edit.cuts.push([r3(a), r3(b)]); });
  app.sel = { a: null, b: null };
  const i = app.edit.cuts.findIndex(([x, y]) => x <= a + 1e-6 && y >= b - 1e-6);
  app.select(i >= 0 ? { kind: 'cut', id: i } : null);
  toast(`已剪掉 ${fmtSec(b - a)}（⌘／Ctrl＋Z 可以復原）`);
}
function restoreCut(i) {
  const c = app.edit.cuts[i];
  if (!c) return;
  mutate(() => { app.edit.cuts.splice(i, 1); });
  app.select(null);
  toast(`已恢復 ${spanAt(c[0], c[1])}`);
}
// 主軌能不能在 t 切開（不能的原因：按 B 時跳提示，右鍵選單那一項灰掉）
function splitMainWhy(t = app.t) {
  t = frameSnap(t);
  if (cutIndexAt(t, app.edit.cuts) >= 0) return '播放頭在剪掉的範圍裡，不用再切';
  if (t <= 0.01 || t >= app.dur - 0.01) return '播放頭在開頭或結尾，沒有東西可以切';
  if (app.splits.some((x) => Math.abs(x - t) < 0.01)) return '這裡已經切開了';
  return '';
}
function splitMain(t = app.t) {
  t = frameSnap(t);
  const why = splitMainWhy(t);
  if (why) { toast(why, 'warn', why === '這裡已經切開了' ? 1500 : 3200); return; }
  mutate(() => { app.splits.push(t); });
  toast('已在播放頭切開主軌：點選要拿掉的那段，按 Delete', 'ok', 3500);
}

// ---------- 字幕 ----------
function pushSrtOp(op) {
  const last = app.srtOps[app.srtOps.length - 1];
  // 已經送出去存的那幾步不能再改（存好就從清單拿掉了）
  if (op.op === 'set' && last?.op === 'set' && last.n === op.n && app.srtOps.length > (app.opsInFlight || 0)) Object.assign(last, op);
  else app.srtOps.push(op);
}
function doSrtOp(op, { quiet = false } = {}) {
  const r = applyCueOp(app.cues, op, { videoDur: app.dur });
  if (r.error) { toast(r.error, 'err', 5000); return false; }
  return mutate(() => {
    const before = { scenes: app.scenes };
    const after = stepPlan(before, op, app.cues, r.cues);   // 和存檔重播同一個 stepPlan（句號重對、刪句留在原本那一刻、詞跟著走）
    const fx = fixAnchors(before, after, app.cues, r.cues);
    app.scenes = fx.plan.scenes;
    app.marks = remapMarks(app.marks, op, app.cues);   // 038 重點字幕跟著句號走（分割兩半都是、合併任一句是就是、刪除拿掉）
    app.words = remapWords(app.words, op, app.cues);   // 091 只標幾個字的跟著那幾個字走（分割跟到有那幾個字的那一半、刪除拿掉）
    app.cues = r.cues;
    pushSrtOp({ ...op });
    if (fx.changed.length && !quiet) toast(`${fx.changed.join('、')} 的出現時間已跟著字幕調整`, 'ok', 3500);
  }, { inspector: true });
}
const selectedCue = () => (app.selection?.kind === 'cue' ? app.cues.find((c) => c.n === app.selection.id) : null);
function capSplitInfo(c = selectedCue() || app.captionAt(app.t)) {
  if (!c) return { ok: false, why: '先點一句字幕，或把播放頭移到要切的那句', cue: null };
  const at = frameSnap(app.t);
  const chk = canSplit(c, at);
  return { ...chk, cue: c, at };
}
function splitCue() {
  const info = capSplitInfo();
  if (!info.ok) { toast(info.why, 'warn', 4000); return; }
  const ta = $('#capText');
  let pos = null;
  if (ta && app.selection?.kind === 'cue' && app.selection.id === info.cue.n && ta.dataset.caret) {
    const p = Number(ta.dataset.caret);
    const len = [...info.cue.text].length;
    const cp = [...ta.value.slice(0, p)].length;
    if (cp > 0 && cp < len) pos = cp;
  }
  if (pos == null) pos = splitPos(info.cue.text, (info.at - info.cue.start) / (info.cue.end - info.cue.start));
  if (doSrtOp({ op: 'split', n: info.cue.n, at: info.at, pos })) {
    const c = app.cues[app.cues.findIndex((q) => q.n === info.cue.n)];
    app.select({ kind: 'cue', id: c.n }, { lane: 'cap' });
    toast(`已把第 ${info.cue.n} 句在 ${fmtAt(info.at)} 切成兩句`, 'ok', 3000);
  }
}
function mergeCue(c = selectedCue()) {
  if (!c) { toast('先點一句字幕', 'warn'); return; }
  const chk = canMerge(app.cues, c.n);
  if (!chk.ok) { toast(chk.why, 'warn'); return; }
  if (doSrtOp({ op: 'merge', n: c.n })) { app.select({ kind: 'cue', id: c.n }, { lane: 'cap' }); toast(`已合併第 ${c.n}、${c.n + 1} 句`, 'ok'); }
}
function insertInfo(where = 'after', c = selectedCue()) {
  if (!c) {
    const g = app.gapAt(app.t);
    return g ? { ok: true, after: g.after, lo: g.lo, hi: g.hi } : { ok: false, why: '播放頭所在的地方沒有 ≥ 0.5 秒的空檔（新增字幕只能放在兩句之間的空檔）' };
  }
  const after = where === 'after' ? c.n : c.n - 1;
  const g = canInsert(app.cues, after, app.dur);
  return g.ok ? { ok: true, after, lo: g.lo, hi: g.hi } : { ok: false, why: g.why };
}
function insertCue(where = 'after', c = selectedCue(), at = null) {
  const info = at != null ? (() => { const g = app.gapAt(at); return g ? { ok: true, ...g } : { ok: false, why: '這裡沒有 ≥ 0.5 秒的空檔' }; })() : insertInfo(where, c);
  if (!info.ok) { toast(info.why, 'warn', 4000); return; }
  const margin = info.hi - info.lo >= 0.8 ? 0.05 : 0;
  let start = info.lo + margin;
  if (at != null && at - 0.2 > start && at + RULES.minCue < info.hi) start = at - 0.2;
  const end = Math.min(info.hi - margin, start + 3);
  if (doSrtOp({ op: 'insert', after: info.after, start: r3(start), end: r3(end), text: '新字幕' })) {
    const n = info.after + 1;
    app.select({ kind: 'cue', id: n }, { lane: 'cap' });
    app.seek(start + 0.01);
    setTimeout(() => openCapEditor(n), 30);
  }
}
// 085 直接刪：跟著這句的字卡、動畫、音效留在原本那一刻（stepPlan），不用選改綁哪一句
function deleteCue(c = selectedCue()) {
  if (!c) { toast('先點一句字幕', 'warn'); return; }
  if (app.cues.length <= 1) { toast('只剩一句字幕，不能刪', 'warn'); return; }
  const tied = refsTo({ scenes: app.scenes }, c.n).length > 0;
  const k = app.cues.findIndex((q) => q.n === c.n);
  if (doSrtOp({ op: 'delete', n: c.n })) {
    const nx = app.cues[Math.min(k, app.cues.length - 1)];
    app.select(nx ? { kind: 'cue', id: nx.n } : null, { lane: 'cap' });
    const short = [...c.text].length > 12 ? `${[...c.text].slice(0, 12).join('')}…` : c.text;
    toast(`已刪除「${short}」${tied ? '，跟著它的畫面留在原本的時間' : ''}（⌘／Ctrl＋Z 可以復原）`, 'ok', 3500);
  }
}
function setCue(n, patch, { coalesce = null } = {}) {
  const c = app.cues.find((q) => q.n === n);
  if (!c) return false;
  const op = { op: 'set', n, ...patch };
  const r = applyCueOp(app.cues, op, { videoDur: app.dur });
  if (r.error) { toast(r.error, 'err', 4000); return false; }
  return mutate(() => {
    const before = { scenes: app.scenes };
    const fx = fixAnchors(before, stepPlan(before, op, app.cues, r.cues), app.cues, r.cues);
    app.scenes = fx.plan.scenes;
    app.cues = r.cues;
    pushSrtOp(op);
  }, { coalesce });
}
// 時間軸上直接改字
function openCapEditor(n) {
  const c = app.cues.find((q) => q.n === n);
  if (!c) return;
  if (app.trackLocked('cap')) { toast('字幕軌已鎖定', 'warn'); return; }
  timeline.ensureVisible(c.start, false);
  timeline.draw();
  const ed = $('#capEditor');
  const xa = Math.max(0, timeline.xOf(c.start)), xb = Math.min(timeline.cssW, timeline.xOf(c.end));
  ed.style.left = `${xa}px`; ed.style.top = `${timeline.L.cap[0] + 3}px`;
  ed.style.width = `${Math.max(220, xb - xa)}px`;
  ed.value = c.text; ed.dataset.n = String(n); ed.hidden = false;
  ed.focus({ preventScroll: true }); ed.select();   // r8：原地改，不讓時間軸、頁面跟著捲
}
function closeCapEditor(commit) {
  const ed = $('#capEditor');
  if (ed.hidden) return;
  ed.hidden = true;
  const n = Number(ed.dataset.n);
  const c = app.cues.find((q) => q.n === n);
  if (commit && c && ed.value.trim() && ed.value.trim() !== c.text) { setCue(n, { text: ed.value }); renderInspector(); }
  else if (commit && !ed.value.trim()) toast('字幕不能是空的；不要這句請按 Delete 刪除', 'warn');
}

// ---------- 段落欄位 ----------
function setSeg(id, patch, opts = {}) {
  return mutate(() => {
    const i = app.scenes.findIndex((s) => isObj(s) && s.id === id);
    if (i < 0) return false;
    const o = { ...app.scenes[i] };
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete o[k]; else o[k] = v; }
    app.scenes = app.scenes.slice(); app.scenes[i] = o;
  }, opts);
}
// ---------- 音效（050：換一顆、還原、自己加） ----------
// 可以選的音效（/api/state 的 schema.sfx：shared/sfx 與 shared/sfx-local 裡這台機器有的；名稱、中文名、預設音量、峰值）
const soundList = () => app.server?.schema?.sfx || [];
const soundConf = (name) => soundList().find((x) => x.name === name) || null;
const soundZh = (name) => soundConf(name)?.zh || name;
const soundsWhy = () => (soundList().length ? '' : `讀不到音效清單${app.server?.schema?.error ? `（${app.server.schema.error}）` : ''} → 請 AI 看一下，修好後重新整理這一頁`);
const sfxNameOf = (v) => (typeof v === 'string' ? v : isObj(v) && typeof v.name === 'string' ? v.name : null);
// 伺服器記著的「剪輯台動手之前的值」（.editor/memory.json）：存檔裡現在的值不是剪輯台最後寫的那個（之後 AI 又改過）就不算數
function sfxMem(segId, sb = savedSceneById(segId)) {
  const m = app.sfxMemory[segId];
  return m && sb && 'sfx' in sb && same(sb.sfx, m.set ?? null) ? m : null;
}
// 這一段原本的主音效（AI 寫的）：音效名稱、{ name, at }、null（AI 設定不放）；undefined＝沒寫（照情境預設）
function sfxOrig(segId) {
  const sb = savedSceneById(segId), mem = sfxMem(segId, sb);
  if (mem) return mem.had ? mem.value : undefined;
  return sb && 'sfx' in sb ? sb.sfx : undefined;
}
function toggleSfxMute(segId) {
  const sc = sceneById(segId);
  if (!sc) return;
  if (sc.sfx === null) {
    const sb = savedSceneById(segId);
    const mem = sfxMem(segId, sb);
    // 還原：存檔前靜音的照原值還原；存檔後靜音的照伺服器記住的值（沒記到就拿掉 sfx＝情境預設音效）
    const orig = sb && sb.sfx !== null ? (('sfx' in sb) ? sb.sfx : undefined) : mem?.had ? mem.value ?? undefined : undefined;
    setSeg(segId, { sfx: orig }, { inspector: true });
    toast(`${segId} 的音效已取消靜音`, 'ok', 1800);
  } else { setSeg(segId, { sfx: null }, { inspector: true }); toast(`${segId} 的音效已靜音（Delete／雙擊可以切換）`, 'ok', 1800); }
}
// 120 只關掉（刪掉）這一顆：段落的附加音效、情緒點的音效。寫 edit.sfxAdjust 的 off，再按一次就回來；別的音效不動
function toggleCueOff(key) {
  const m = app.sfxView.find((x) => x.key === key);
  if (!m) return;
  const off = !adjOf(app.edit, key)?.off;
  if (!mutate(() => { setAdj(app.edit, key, { off }); }, { inspector: true })) return;
  toast(off ? `已刪掉 ${fmtAt(m.at)} 的「${soundZh(m.name)}」（再按一次 Delete 會放回來）` : `${fmtAt(m.at)} 的「${soundZh(m.name)}」放回來了`, 'ok', 2600);
}
const isExtra = (m) => !!m.key && m.key !== m.segId;   // 段落的附加音效、情緒點的音效：一顆一顆刪
// 換這一段的主音效：寫 plan.json 那一段的 "sfx": "<名稱>"；AI 原本指定了落點（{ name, at }）就只換名稱、落點照舊
function swapSegSfx(segId, name) {
  const sc = sceneById(segId);
  if (!sc) return;
  const keep = [sc.sfx, sfxOrig(segId)].find(isObj);
  if (setSeg(segId, { sfx: keep ? { name, at: keep.at } : name }, { inspector: true })) toast(`${segId} 的音效換成「${soundZh(name)}」（⌘／Ctrl＋Z 可以復原）`, 'ok', 2600);
  playSound(name, Number.isFinite(sc.sfxVolume) ? sc.sfxVolume : 0);
}
// 還原成 AI 原本放的（原本沒寫就拿掉欄位＝照情境預設；原本是 null 就回到不放）
function restoreSegSfx(segId) {
  const sc = sceneById(segId);
  if (!sc) return;
  const orig = sfxOrig(segId);
  if (same(sc.sfx, orig)) { toast('現在就是原本的音效', 'warn', 2000); return; }
  if (setSeg(segId, { sfx: orig }, { inspector: true })) toast(`${segId} 的音效已還原成原本的`, 'ok', 2000);
}
// 先聽聽看：選單的 ▶、選了之後、屬性的「試聽」。音量照那一顆的預設＋這一顆（這一段）的調整＋整支的音效音量
let auditionEl = null;
function playSound(name, db = 0) {
  app.auditioned = name;   // 實測用
  try { auditionEl?.pause(); } catch { /* 上一顆已經播完 */ }
  auditionEl = new Audio(`/sfx/${encodeURIComponent(name)}.wav`);
  auditionEl.volume = clamp((soundConf(name)?.volume ?? 0.5) * dbToGain(db + app.edit.volume.sfx), 0, 1);
  auditionEl.play().catch(() => { /* 找不到檔、或瀏覽器還不讓這一頁出聲：不擋操作 */ });
}
// 自己加的音效（edit.sfx）：在 t（rough.mp4 秒數）放一顆，那一刻聽到
function addOwnSfx(t, name) {
  const at = clamp(frameSnap(t), 0, app.dur);
  if (app.edit.sfx.some((x) => x.sound === name && Math.abs(x.at - at) < 0.05)) { toast(`這裡已經有一顆「${soundZh(name)}」了`, 'warn', 2500); return; }
  if (!mutate(() => { app.edit.sfx.push(ownSfx(at, name)); })) return;
  app.select({ kind: 'usfx', id: app.edit.sfx.findIndex((x) => x.sound === name && x.at === at) }, { lane: 'sfx' });
  playSound(name);
  toast(`已在 ${fmtAt(at)} 加一顆「${soundZh(name)}」：左右拖改時間、上下拖調音量，Delete 移除`, 'ok', 4000);
}
// 改自己加的那一顆（換一顆、改時間、調音量）：改完照時間重排，選取跟著那一顆走
function setOwnSfx(i, patch, opts = {}) {
  const x = app.edit.sfx[i];
  if (!x) return false;
  // 065 裁過的照留；換成比較短的一顆、裁完不到 SFX_MIN 秒就不裁
  const sound = patch.sound ?? x.sound, full = soundConf(sound)?.seconds ?? null;
  let trim = { trimIn: patch.trimIn ?? x.trimIn, trimOut: patch.trimOut ?? x.trimOut };
  if (full != null && full - (trim.trimIn || 0) - (trim.trimOut || 0) < SFX_MIN - 1e-9) trim = null;
  const next = ownSfx(clamp(patch.at ?? x.at, 0, app.dur), sound, patch.db ?? x.db ?? 0, trim);
  const ok = mutate(() => { delete x.db; delete x.trimIn; delete x.trimOut; Object.assign(x, next); }, opts);
  const k = app.edit.sfx.indexOf(x);
  if (ok && k >= 0 && k !== i && app.isSelected('usfx', i)) app.select({ kind: 'usfx', id: k }, { lane: 'sfx' });
  return ok;
}
// 065 還原拖過、裁過的：AI 配的（段落、情緒點）＝拿掉 edit.sfxAdjust 那一筆；自己加的＝不裁（時間是它自己的，沒有「原本的」）
function resetSfxAdj(key) {
  if (!adjOf(app.edit, key)) return;
  if (mutate(() => { setAdj(app.edit, key, { shift: 0, trimIn: 0, trimOut: 0 }); }, { inspector: true })) toast('已還原成 AI 原本放的位置和長度（⌘／Ctrl＋Z 可以復原）', 'ok', 2500);
}
const resetOwnTrim = (i) => setOwnSfx(i, { trimIn: 0, trimOut: 0 }, { inspector: true });
function swapOwnSfx(i, name) {
  const x = app.edit.sfx[i];
  if (!x) return;
  setOwnSfx(i, { sound: name }, { inspector: true });
  playSound(name, x.db || 0);
}
function removeOwnSfx(i) {
  const x = app.edit.sfx[i];
  if (!x) return;
  mutate(() => { app.edit.sfx.splice(i, 1); });
  app.select(null);
  toast(`已移除 ${fmtAt(x.at)} 的「${soundZh(x.sound)}」（⌘／Ctrl＋Z 可以復原）`, 'ok', 3000);
}

// ---------- 播放 ----------
const engine = () => (app.mode === 'player' ? player : sim);
app.seek = (t) => {
  app.t = clamp(t, app.startAt(), app.dur ? app.endAt() : t);   // 076 可以走進片尾卡那幾秒；126 也可以走進片頭封面
  engine().seek(app.t);
  if (!app.selection) refreshFaces();
  app.stopAt = null;
  renderTimes();
  app.requestDraw();
};
function stopShuttle() { if (app.shuttle) { clearInterval(app.shuttle); app.shuttle = null; } app.rate = 0; sim.v.playbackRate = 1; renderRate(); }
function togglePlay() {
  const e = engine();
  stopShuttle();
  if (e.playing) e.pause(); else { app.stopAt = null; e.play(); }
}
function playFrom(t, stopAt = null) { stopShuttle(); app.seek(Math.max(app.startAt(), t)); engine().play(); app.stopAt = stopAt; }
function step(d) { stopShuttle(); engine().pause(); app.seek(app.t + d); }
function shuttle(dir) {
  const e = engine();
  if (dir > 0) {
    if (app.shuttle) { clearInterval(app.shuttle); app.shuttle = null; }
    app.rate = app.rate > 0 ? Math.min(4, app.rate * 2) : 1;
    if (app.mode === 'sim') sim.v.playbackRate = app.rate;
    if (!e.playing) e.play();
  } else {
    e.pause();
    app.rate = app.rate < 0 ? Math.max(-4, app.rate * 2) : -1;
    if (!app.shuttle) app.shuttle = setInterval(() => { const nt = app.t + app.rate / 30; if (nt <= app.startAt()) { app.seek(app.startAt()); stopShuttle(); } else app.seek(nt); }, 1000 / 30);
  }
  renderRate();
}
function renderRate() { const el = $('#rate'); el.hidden = !app.rate || app.rate === 1; el.textContent = `${app.rate > 0 ? '▶' : '◀'} ${Math.abs(app.rate)}×`; }
function editPoints() {
  const s = new Set([app.startAt(), 0, app.dur, ...app.points.map((p) => p.at), ...app.edit.cuts.flat(), ...app.splits, ...app.itemsView.flatMap((it) => [it.start, it.end])].map(r3));
  return [...s].sort((a, b) => a - b);
}
function jumpPoint(dir) {
  const pts = editPoints();
  const t = dir > 0 ? pts.find((x) => x > app.t + 0.01) : [...pts].reverse().find((x) => x < app.t - 0.01);
  if (t != null) { step(0); app.seek(t); timeline.ensureVisible(t); }
}
app.onEnded = () => renderPlay();
let videoWait = null;
app.onVideoError = (m) => {
  if (videoWait) return;
  const show = (html) => { $('#stageEmpty').hidden = false; $('#stageEmpty').innerHTML = html; };
  const check = async () => {
    const r = await api('GET', '/api/state');
    const v = r.ok ? r.data?.video : null;
    // 處理好的版本出來了（網址會變）：換上去，接著看同一個位置
    if (v?.url && v.url !== app.server?.video?.url) {
      videoWait = null;
      app.server.video = v;
      $('#stageEmpty').hidden = true;
      sim.load(v.url);
      app.seek(app.t);
      return;
    }
    if (v?.preparing) {
      show('<div><b>影片處理中</b>好了會自動接上；字幕可以先改</div>');
      videoWait = setTimeout(check, 3000);
      return;
    }
    videoWait = null;
    show(`<div><b>播不了影片</b>${esc(m)}</div>`);
  };
  videoWait = setTimeout(check, 0);
};
app.onLiveSound = () => renderMode();   // 058 播放器裡的聲音接上了、或接不上（退回「按更新預覽才聽得到」）
// 092 分章預覽：載入了哪一章（預覽下面那一行講）
app.onPlayerWindow = () => renderModeNote();
// 092 章節下拉：build --check 的 chapters（編號、標題、rough 時間 start）；第一章不是從頭開始就多一個「開場」。不到兩項不顯示
function chapterList() {
  const ch = (app.reportReady ? app.report?.data?.chapters : null) || [];
  const list = ch.filter((c) => Number.isFinite(c?.start)).map((c) => ({ t: c.start, label: `${c.num ? `${c.num} ` : ''}${c.title || c.id || ''}` }));
  if (list.length && list[0].t > 1) list.unshift({ t: app.startAt(), label: '開場' });
  return list.length >= 2 ? list : [];
}
let chapterKey = '';
function renderChapterSel() {
  const sel = $('#chapterSel');
  if (!sel) return;
  const list = roughStage() ? [] : chapterList().map((c) => ({ ...c, at: filmT(c.t) })), key = JSON.stringify(list);
  if (key !== chapterKey) {
    chapterKey = key;
    sel.innerHTML = list.map((c, i) => `<option value="${i}">${esc(c.label)}（${mmssOf(c.at)}）</option>`).join('');
    sel._list = list;
    sel.dataset.at = '';
  }
  sel.hidden = !list.length;
  syncChapterSel();
}
// 播放頭在哪一章就選哪一章（使用者正在選的時候不動）
function syncChapterSel() {
  const sel = $('#chapterSel'), list = sel?._list;
  if (!list?.length || document.activeElement === sel) return;
  let i = 0;
  for (let k = 0; k < list.length; k++) if (app.t >= list[k].t - 0.05) i = k;
  if (sel.dataset.at !== String(i)) { sel.dataset.at = String(i); sel.value = String(i); }
}
app.onPlayerReady = () => { renderMode(); if (app.pendingFocus != null) { player.seek(app.pendingFocus); app.t = app.pendingFocus; app.pendingFocus = null; } };
app.onPlayerBlocked = () => toast('瀏覽器擋住了自動播放的聲音：在頁面上點一下，再按播放', 'warn', 5000);
app.onPlayerError = (m) => {
  toast(`完成影片預覽出錯：${m}`, 'err', 6000);
  banner(`完成影片預覽出錯：${esc(m)}。可以先用「快速試聽」；一直出錯就請 AI 檢查播放器（npm install 後重開剪輯台）。`, 'error', [['改用快速試聽', () => { banner(''); setMode('sim'); }]]);
};

// 音量表
let meterPeak = -120, meterHold = -120, holdT = 0, clipT = 0, clipCount = 0, clipToastT = 0;
function drawMeter() {
  const cv = $('#meterCanvas');
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  const db = engine().peakDb?.() ?? null;
  const now = performance.now();
  meterPeak = db == null ? Math.max(-120, meterPeak - 2) : Math.max(db, meterPeak - 1.2);
  if (meterPeak > meterHold || now - holdT > 1200) { meterHold = meterPeak; holdT = now; }
  if (db != null && db > 0) { clipT = now; clipCount++; }
  $('#meterClip').classList.toggle('on', now - clipT < 1500);
  if (db != null && db > 0 && clipCount > 6 && now - clipToastT > 8000) { clipToastT = now; clipCount = 0; toast('音量超過 0 dB，完成影片會爆音 → 把人聲或音效調小一點（點時間軸空白處看「整支影片」的音量）', 'warn', 5000); }
  const y = (d) => H - 4 - (clamp(d, -48, 6) + 48) / 54 * (H - 8);
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#0B1020'; g.fillRect(0, 0, W, H);
  const top = y(meterPeak);
  const grad = g.createLinearGradient(0, H, 0, 0);
  grad.addColorStop(0, '#2FB36B'); grad.addColorStop(0.68, '#4ADE9B'); grad.addColorStop(0.8, '#FFD400'); grad.addColorStop(0.89, '#FF8A3D'); grad.addColorStop(0.9, '#FF5A5F'); grad.addColorStop(1, '#FF5A5F');
  g.fillStyle = grad; g.fillRect(6, top, W - 12, H - 4 - top);
  g.fillStyle = meterHold > 0 ? '#FF5A5F' : '#fff'; g.fillRect(6, y(meterHold) - 1, W - 12, 2);
  g.font = '700 9px system-ui'; g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const d of [0, -6, -18]) { g.fillStyle = d === 0 ? '#FF5A5F' : 'rgba(255,255,255,0.55)'; g.fillRect(0, y(d), 5, 1); g.fillRect(W - 5, y(d), 5, 1); g.fillText(String(d), W - 1, y(d) - 6); }
}

let lastShown = '', lastStrip = '';
function frame() {
  const e = engine();
  e.tick();
  const t = e.time;
  if (Number.isFinite(t) && Math.abs(t - app.t) > 1e-4 && !app.shuttle) { app.t = t; app.drawRequested = true; }
  if (app.stopAt != null && e.playing && app.t >= app.stopAt) { e.pause(); app.stopAt = null; }
  if (e.playing && $('#follow').checked) timeline.ensureVisible(app.t);
  const shown = `${app.t.toFixed(3)}|${e.playing}`;
  if (shown !== lastShown) { lastShown = shown; renderTimes(); renderPlay(); syncChapterSel(); }
  if (app.drawRequested) { app.drawRequested = false; timeline.draw(); }
  if (shown !== lastStrip) { lastStrip = shown; tickSpeedStrip(); }
  drawMeter();
  requestAnimationFrame(frame);
}

async function setMode(m, { focus = null } = {}) {
  if (m === app.mode && focus == null) return;
  const pv = app.server?.preview;
  if (m === 'player') {
    if (!pv?.player?.available) { toast(pv?.player?.reason || '完成影片預覽不能用', 'warn', 6000); return; }
    if (!pv.built) { toast('還沒有完成影片可以預覽 → 先按「更新預覽」', 'warn', 5000); return; }
    stopShuttle();
    sim.pause(); sim.hide(true);
    $('#playerHost').hidden = false;
    app.mode = 'player';
    renderMode();
    try {
      app.pendingFocus = focus;
      await player.mount(`${pv.composition}?v=${Math.floor(pv.builtMtime || 0)}`);
      player.seek(focus ?? app.t);
    } catch (err) {
      toast(`完成影片預覽載入失敗：${err.message}，改用快速試聽`, 'err', 6000);
      return setMode('sim');
    }
  } else {
    player.pause(); player.unmount();
    $('#playerHost').hidden = true;
    sim.hide(false);
    app.mode = 'sim';
    sim.seek(app.t);
    renderMode();
  }
  // 面板裡的分鏡截圖只在快速試聽放（完成影片預覽已經看得到畫面）
  if (app.selection && !typingInInspector()) renderInspector();
}

// ---------- 載入 ----------
// keep：回應到了才算（等回應的時候可能又改了東西），回傳要保留的調整或 null
// waitSave：平常要等存檔做完再讀；存檔自己要重新載入（構圖頁剛存過）時不能等自己，不然會一直卡在「儲存中…」
// framing：只是構圖頁存了框和調光，字幕和字卡的字沒變：正在打的欄位不用關
async function loadState({ keep = null, waitSave = true, framing = false } = {}) {
  // 存檔途中讀到的是舊內容：等存完；等回應時又存了一次就再讀一次
  let r = null;
  for (let i = 0; i < 6; i++) {
    if (waitSave) await savePromise;
    const seq = app.saveSeq;
    r = await api('GET', '/api/state');
    if (seq === app.saveSeq && (!waitSave || !app.busy)) break;
  }
  if (!r.ok || !r.data) {
    setSaveState('error', '連不到剪輯台');
    $('#stageEmpty').hidden = false;
    $('#stageEmpty').innerHTML = `<div><b>連不到剪輯台</b>${esc(r.data?.message || '')}</div>`;
    return false;
  }
  const s = r.data;
  const prevVideo = app.server?.video?.url;
  // 檔案沒變（只是更新預覽、重新讀一次）：復原清單留著；檔案被別人改過：舊快照對不上，不能再回去
  const sameFiles = sameBase(app.base, { hash: s.plan.hash, srtHash: s.srt?.hash ?? null });
  // 檔案被別人改過：正在打的欄位是舊內容，不能接著寫回去（下一個字會把整格舊字蓋回去）；正在拖的也一樣。
  // 先離開欄位再算要保留的調整：中文選字在離開時才送出，那個字也要算進去
  if (!sameFiles && app.base) {
    if (!framing) {
      closeCapEditor(false);
      const a = document.activeElement;
      if (a?.matches?.('.cue-edit, #capText') || typingInInspector()) a.blur();
    }
    app.gesture = null;
  }
  const kept = keep ? keep() : null;
  closeMenu();   // 開著的右鍵選單是照舊資料列的：重新載入就收掉
  app.saveBlocked = false;
  app.server = s;
  app.clientAt ??= s.client;   // 073 這一頁載入的是哪一版程式（之後重新讀狀態也不換）
  app.hiddenChecks = new Set(Array.isArray(s.hiddenChecks) ? s.hiddenChecks : []);
  app.base = { mtime: s.plan.mtime, hash: s.plan.hash, srtHash: s.srt?.hash ?? null };
  app.fps = s.video?.fps || 30;
  app.dur = s.video?.dur || 0;
  app.plan0 = s.plan.data || { scenes: [] };
  app.cues0 = s.captions || [];
  app.cutpoints = s.cutpoints || [];
  app.sfxMemory = s.sfxMemory || {};
  app.savedEdit = withCover(normEdit(s.edit));
  app.edit = clone(app.savedEdit);
  app.savedLook = normLook(app.plan0.look);
  app.look = clone(app.savedLook);
  app.savedTheme = normTheme(app.plan0.theme);
  app.theme = app.savedTheme;
  app.savedCap = normCap(app.plan0.captionStyle);
  app.cap = clone(app.savedCap);
  app.savedBedVol = normBedVol(app.plan0.bed);
  app.bedVol = app.savedBedVol;
  app.savedEndMotion = normEndMotion(app.plan0);
  app.endMotion = app.savedEndMotion;
  app.savedEndText = normEndText(app.plan0);
  app.endText = clone(app.savedEndText);
  app.scenes = clone(Array.isArray(app.plan0.scenes) ? app.plan0.scenes : []);
  app.cues = clone(app.cues0);
  app.savedMarks = normMarks(app.plan0.captionMarks, app.cues0);
  app.marks = clone(app.savedMarks);
  app.savedWords = normWords(app.plan0.captionMarks, app.cues0);
  app.words = clone(app.savedWords);
  app.srtOps = [];
  app.savedSnap = dirtySnap();
  if (kept) applyKept(kept);
  if (!sameFiles) { app.undoStack = []; app.redoStack = []; if (!kept) app.splits = []; }
  document.title = `剪輯台｜${s.project.name}`;
  $('#projName').textContent = s.project.name;
  $('#projName').title = s.project.dir;
  if (s.video) {
    $('#stageEmpty').hidden = true;
    sim.load(s.video.url);
    if (prevVideo && prevVideo !== s.video.url) { app.peaks = null; sim.resetMedia(); app.thumbs = {}; }
  } else {
    $('#stageEmpty').hidden = false;
    $('#stageEmpty').innerHTML = `<div><b>還沒有影片可以剪</b>${esc(s.videoError || '')}</div>`;
  }
  if (!s.plan.exists) banner('分鏡還沒做好：現在可以先看影片，但改了存不起來。請 AI 先完成分鏡，再重新整理這一頁。', 'error');
  else if (s.plan.error) banner(`分鏡檔有錯：${esc(s.plan.error)} → 請 AI 修好再重新整理。`, 'error');
  else if (s.video && roughStage()) renderRoughBanner();
  else if (s.schema?.error) banner(esc(s.schema.error), '');
  else if (!kept) banner('');
  timeline.setDuration(app.dur, app.endDur);
  applyCanvas();
  renderOverlays();
  if (s.report.ready) applyReport(s.report); else { app.itemsHint = '檢查中…（第一次可能要幾秒）'; fetchReport(); }
  changed({ inspector: true });
  renderMode();
  renderSpeakerWarn();
  renderPrerender(s.prerender);
  syncOutsideBuild(s.build, null);
  // 修改單：第一次載入讀這個專案存在瀏覽器的清單與開關；之後重新載入（AI 改了 plan.json）只重畫
  // 初剪預覽是來校字幕的：開在字幕分頁，不是主題和調光
  loadRound();
  if (!rqLoaded) { rqLoaded = true; rqLoad().then(() => renderRequests()); let o = false; try { o = localStorage.getItem('editor-requests-open') === '1'; } catch { /* 預設收起 */ } setSide(roughStage() ? 'cues' : o ? 'rq' : 'insp', { open: false }); }
  else renderRequests();
  renderFlowHere();
  if (!app.peaks) fetchPeaks();
  fetchBedPeaks();
  pollExport();   // 順便更新「已輸出過」：內容改過就不算最新
  loadThumbs();
  sim.preloadSfx?.(s.schema?.sounds || []);
  // 工具更新後還沒重開的剪輯（舊版服務）狀態裡沒有 unsaved，也不認得存檔的 saveId、keep（會整筆拒收）：這時就不帶
  app.canStash = 'unsaved' in s;
  offerUnsaved(s.unsaved);
  return true;
}
// 拿掉的欄位在記憶體裡是 undefined，送到伺服器存著要換成記號（JSON 沒有 undefined）
const DEL = { $del: 1 };
const isDel = (v) => isObj(v) && v.$del === 1 && Object.keys(v).length === 1;
const keepForWire = (k) => ({ ...k, segs: Object.fromEntries(Object.entries(k.segs || {}).map(([id, p]) => [id, Object.fromEntries(Object.entries(p).map(([f, v]) => [f, v === undefined ? DEL : v]))])) });
// 保留使用者的調整：edit 只蓋使用者改過的那幾項（別的是 AI 剛改的，要留著）；字幕操作在字幕沒被改過時重播；段落欄位照 id 套回去
function applyKept(kept) {
  app.edit = withCover(normEdit({ ...app.savedEdit, ...(kept.edit || {}) }));
  if ('look' in kept) app.look = kept.look;
  if ('theme' in kept) app.theme = kept.theme;
  if ('cap' in kept) app.cap = kept.cap;
  if ('bedVol' in kept) app.bedVol = kept.bedVol;
  if ('endMotion' in kept) app.endMotion = kept.endMotion;
  if ('endText' in kept) app.endText = kept.endText;
  let opsOk = !kept.ops?.length;
  if (kept.ops?.length && kept.srtHash === app.base.srtHash) {
    // 重點字幕（038）一起重播：檔案裡的標記照這幾步字幕操作換句號
    const rr = replay(app.cues0, { scenes: app.scenes, captionMarks: fmtCaptionMarks(app.marks, app.words) }, kept.ops, { videoDur: app.dur });
    if (!rr.errors.length) { app.cues = rr.cues; app.scenes = rr.plan.scenes; app.marks = normMarks(rr.plan.captionMarks, rr.cues); app.words = normWords(rr.plan.captionMarks, rr.cues); app.srtOps = kept.ops; opsOk = true; } else toast(`字幕的修改套不上最新的檔案，已放棄：${rr.errors[0]}`, 'warn', 6000);
  } else if (kept.ops?.length) toast('字幕檔被改過，那次沒存的字幕修改套不回去（要重做）', 'warn', 6000);
  // 使用者標的重點字幕（句號是字幕操作做完之後的）：字幕檔被改過、或字幕操作套不回去時，句號對不上，跟著放棄
  if (Array.isArray(kept.marks) || Array.isArray(kept.words)) {
    if (opsOk && kept.srtHash === app.base.srtHash) {
      if (Array.isArray(kept.marks)) app.marks = kept.marks.filter((n) => app.cues.some((c) => c.n === n));
      if (Array.isArray(kept.words)) app.words = kept.words.filter((w) => app.cues.some((c) => c.n === w.n));
    } else if (!kept.ops?.length) toast('字幕檔被改過，還沒存的重點字幕標記套不回去（要重標）', 'warn', 6000);   // 有字幕操作時上面已經提示過
  }
  for (const [id, patch] of Object.entries(kept.segs || {})) {
    const i = app.scenes.findIndex((x) => isObj(x) && x.id === id);
    if (i < 0 || !isObj(patch)) continue;
    const o = { ...app.scenes[i] };
    for (const [k, v] of Object.entries(patch)) { if (v === undefined || isDel(v)) delete o[k]; else o[k] = v; }
    app.scenes[i] = o;
  }
}
// 上次關頁時正在存的那一筆被擋下來（檔案剛好被 AI 或構圖頁改過、正在輸出）：伺服器替關掉的頁面留著，這裡問要不要套回去
const UNSAVED_WHY = { conflict: '那時分鏡或字幕剛好被改過（可能是 AI 或構圖頁）', exporting: '那時正在輸出完成影片', invalid: '那次的修改有問題，伺服器沒有收' };
const unsavedSkip = new Set();
const forgetUnsaved = (id) => { unsavedSkip.add(id); api('POST', '/api/unsaved', { clear: id }); };
function offerUnsaved(u) {
  if (!u?.id || !isObj(u.keep) || unsavedSkip.has(u.id) || !app.server?.plan?.exists || app.server.plan.error) return;
  const when = new Date(u.at || Date.now());
  const segs = Object.keys(u.keep.segs || {}), ops = u.keep.ops?.length || 0;
  const what = [segs.length ? `${segs.slice(0, 4).join('、')}${segs.length > 4 ? ` 等 ${segs.length} 段` : ''}` : '', ops ? `${ops} 處字幕` : '', Object.keys(u.keep.edit || {}).length || 'look' in u.keep || 'theme' in u.keep || 'bedVol' in u.keep || 'endMotion' in u.keep ? '剪輯設定' : ''].filter(Boolean).join('、');
  // 不管套不套，伺服器那份都丟掉：套回去之後修改在這一頁上，照一般的自動存檔走（關頁沒存到會問）
  const done = () => { forgetUnsaved(u.id); banner(''); if (app.server?.video && roughStage()) renderRoughBanner(); };
  banner(`上次關掉這一頁時，最後一次修改沒存進去（${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}${what ? `，${esc(what)}` : ''}）：${UNSAVED_WHY[u.reason] || '那次沒存成功'}。要套回去嗎？`, 'error', [
    ['套回去（會自動存）', () => { done(); applyKept(u.keep); changed({ inspector: true }); toast('已套回去，會自動存', 'ok', 4000); }, 'small primary'],
    ['不要', done, 'small'],
  ]);
}
function renderRoughBanner() { banner('初剪預覽：字幕已經疊在畫面上，一邊聽一邊看。看到錯字，點右邊那一句直接改，會自動存。字卡和動畫要等分鏡做好才會出現。'); }
async function fetchReport(fresh = false) {
  const r = await api('GET', `/api/report${fresh ? '?fresh=1' : ''}`);
  if (r.ok && r.data) { applyReport(r.data); changed({ inspector: true }); tryDeepLink(); }
}
async function fetchPeaks() {
  app.peaksHint = '波形計算中…';
  const r = await api('GET', '/api/waveform');
  if (r.ok && r.data) { app.peaks = r.data.peaks?.length ? r.data : null; app.peaksHint = r.data.error ? `沒有波形：${r.data.error}` : '這支影片沒有聲音'; }
  else app.peaksHint = '波形讀取失敗';
  app.peakMax = null;
  renderHeads();
  timeline.invalidate();
}
// 057 背景音樂軌的波形：上一次 build 混好的 wav（完成影片時間，從 built.at 開始）；換了一條才重拿
async function fetchBedPeaks() {
  const b = app.server?.bed?.built;
  if (!b?.url) { app.bedPeaks = null; return; }
  if (app.bedPeaks?.url === b.url) return;
  const r = await api('GET', '/api/waveform?src=bed');
  if (app.server?.bed?.built?.url !== b.url) return;
  app.bedPeaks = r.ok && r.data?.peaks?.length ? { ...r.data, url: b.url, at: b.at || 0 } : null;
  timeline.invalidate();
}
async function loadThumbs() {
  const want = ['main', ...(app.server?.media || []).filter((m) => m.url).map((m) => m.id)];
  for (const id of want) {
    if (app.thumbs[id]?.img) continue;
    const m = id === 'main' ? null : app.mediaSeg(id);
    if (m?.kind === 'image') {
      const img = new Image();
      img.onload = () => { app.thumbs[id] = { img }; timeline.invalidate(); };
      img.src = m.url;
      continue;
    }
    pollThumb(id, 0);
  }
}
async function pollThumb(id, n) {
  const r = await api('GET', `/api/thumbs?src=${encodeURIComponent(id)}`);
  if (!r.ok || !r.data || r.data.error) return;
  if (r.data.pending) { if (n < 120) setTimeout(() => pollThumb(id, n + 1), 1000); return; }
  const img = new Image();
  img.onload = () => { app.thumbs[id] = { img, meta: r.data }; timeline.invalidate(); };
  img.src = r.data.url;
}
function applyReport(rep0) {
  // 初剪預覽：還沒排段落，「沒有畫面」「還沒排段落」這些是之後的事，現在只留跟字幕有關的
  const rough = roughStage();
  const onlyCaps = (list) => (list || []).filter((x) => /字幕/.test(String(x)));
  const rep = rough && rep0?.issues ? { ...rep0, issues: { errors: onlyCaps(rep0.issues.errors), warnings: onlyCaps(rep0.issues.warnings) } } : rep0;
  app.report = rep;
  app.saveErrors = null;
  const d = rep?.data;
  app.reportReady = !!d;
  app.items = (d?.items || []).filter((it) => Number.isFinite(it.start) && Number.isFinite(it.end))
    .map((it) => ({ id: it.id, type: it.type || 'scene', label: it.label || '', start: it.start, end: it.end, shownEnd: Number.isFinite(it.shownEnd) ? it.shownEnd : null, src: it.src || null, warnings: it.warnings || 0, sfx: Array.isArray(it.sfx) ? it.sfx : [], sfxOff: it.sfxOff, out: it.out || null, enter: it.enter ?? null, exit: it.exit ?? null }));   // out、enter、exit：實際的轉場和畫面速度，介面要照這個顯示
  app.voiceOnly = Array.isArray(d?.voiceOnly) ? d.voiceOnly.filter((v) => Array.isArray(v) && v.length === 2) : [];
  // 情緒點（plan.json moods，023）：音效軌上看得到，換哪一顆改在分鏡表或跟 AI 說；065 出聲的那一顆可以拖、可以裁，120 可以刪（edit.sfxAdjust）
  app.moodView = Array.isArray(d?.moods) ? d.moods.filter((m) => Number.isFinite(m?.at)).map((m) => ({ ...m, zh: MOOD_ZH[m.kind] || m.kind })) : [];
  // 002 的 check-json：voiceUncovered＝只有聲音、沒被蓋住（紅色斜線）；uncovered＝沒有任何卡片或素材的講解（灰色斜線）
  const spans = (arr) => (Array.isArray(arr) ? arr.filter((v) => Number.isFinite(v?.start) && Number.isFinite(v?.end) && v.end > v.start).map((v) => [v.start, v.end, v.level || null]) : []);
  app.voiceUncovered = spans(d?.voiceUncovered);
  renderChapterSel();
  app.uncovered = spans(d?.uncovered);
  if (rough) { app.voiceUncovered = []; app.uncovered = []; }
  if (Array.isArray(d?.cutpoints) && d.cutpoints.length) app.cutpoints = d.cutpoints.filter((c) => Number.isFinite(c?.at)).map((c) => ({ at: c.at, kind: c.kind === 'ng' ? 'ng' : 'pause' }));
  if (!app.dur && d?.videoDur) { app.dur = d.videoDur; timeline.setDuration(app.dur, app.endDur); }
  app.itemsHint = rough ? '分鏡做好後，字卡和動畫會排在這裡' : d ? '還沒有字卡或動畫' : '看不到段落位置：檢查報告讀不到（點左下角的檢查結果）';
  renderCheck();
}

// ---------- 自動存檔與更新預覽 ----------
function setSaveState(state, text) { const el = $('#saveState'); el.dataset.state = state; el.querySelector('.txt').textContent = text; }
// ---------- 輸出完成影片（019）：按鈕 → 伺服器跑更新預覽、測試片段、整支、驗收；視窗關掉照樣繼續 ----------
let exportTimer = null;
// 長時間的等待一律寫到分：459 秒沒有人算得出來
const fmtWait = (sec) => { const s = Math.max(0, Math.round(sec || 0)); return s < 60 ? `${s} 秒` : s < 600 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${Math.round(s / 60)} 分鐘`; };
const baseTitle = () => `剪輯台｜${app.server?.project?.name ?? ''}`;
function notifyDone(text) {
  if (!document.hidden) return;
  try { if (window.Notification?.permission === 'granted') new Notification(text, { icon: '/editor/favicon.svg' }); } catch { /* 不能通知也沒關係，分頁標題和頁面上都有寫 */ }
}
const fmtSize = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);
const optText = (o) => (o ? `${o.resolution === '4k' ? '4K' : '1080p'}、${o.captions === 'off' ? '字幕不燒進影片（另存 output/final.srt）' : '字幕燒進影片'}` : '');
// 視窗三個樣子：開始前選畫素與字幕（setup）→ 輸出中看整體進度 → 輸出好了引導打開資料夾
function renderExport(s) {
  const setup = !!app.exportSetup && !s.running;
  const at = s.steps.findIndex((x) => x.id === s.step);
  const done = !s.running && s.ok === true;
  $('#exportSetup').hidden = !setup;
  $('#exportProgress').hidden = !s.running;
  $('#exportResult').hidden = setup || !done || !s.final?.exists;
  $('#exportSteps').hidden = setup;
  $('#exportIssues').hidden = setup;
  $('#exportLogWrap').hidden = setup || !s.started;
  $('#exportStart').hidden = !setup;
  $('#exportClose').textContent = setup ? '取消' : '關閉';
  $('#exportClose').classList.toggle('primary', !setup && !done);
  $('#exportCancel').hidden = !s.running;
  // 輸出好了：主要動作是打開資料夾（檔案在哪），播放、驗收截圖放旁邊
  const ok = done && !!s.final?.exists && !setup;
  $('#exportReveal').hidden = !ok;
  $('#exportVideo').hidden = !ok || !s.final?.url;
  $('#exportWatch').hidden = !ok || !s.final?.url;
  $('#exportSheet').hidden = !ok || !s.final?.sheetUrl;
  $('#exportLearn').hidden = !ok;
  app.finalLinks = { video: s.final?.url || null, sheet: s.final?.sheetUrl || null };
  if (setup) {
    const c = app.canvas(), portrait = c.format === 'portrait';
    $('#exportTitle').textContent = '輸出完成影片';
    $('#exRes1080').textContent = `1080p（${portrait ? '1080×1920' : '1920×1080'}）`;
    $('#exRes4k').textContent = `4K（${portrait ? '2160×3840' : '3840×2160'}）`;
    const opts = exportChoice();
    const plain = opts.resolution === '1080p' && opts.captions === 'burn';
    $('#exportSub').textContent = plain && app.outDur > 0 ? `先做 4 秒測試片段確認有聲音，再輸出整支並驗收；整支大約要片長的 2 倍（這支約 ${fmtWait(app.outDur * 2)}）。` : '先做 4 秒測試片段確認有聲音，再輸出整支並驗收。';
    const pre = app.prerender;
    $('#exportSetupNote').textContent = opts.resolution === '4k' ? (opts.captions === 'off' ? '4K、不燒字幕要整支重新輸出，時間會比 1080p 久好幾倍，磁碟也要留比較多暫存空間（不夠會先告訴你）。' : '4K 第一次要整支畫，時間會比 1080p 久好幾倍；畫好的區塊會存著，之後只改幾段就只重畫那幾段。磁碟也要留比較多暫存空間（不夠會先告訴你）。')
      : !plain && pre?.fresh && pre.state !== 'none' ? '背景先算好的是 1080p、字幕燒進影片；選了別的就要整支重新輸出。' : '';
    return;
  }
  const pct = s.overall ?? 0;
  $('#exportTitle').textContent = s.running ? '正在輸出完成影片…' : s.canceled ? '已取消輸出' : s.ok ? '✓ 完成影片輸出好了' : s.started ? '✖ 沒有輸出成功' : '輸出完成影片';
  $('#exportBarFill').style.width = `${pct}%`;
  $('#exportPct').textContent = `${pct}%`;
  $('.export-bar').setAttribute('aria-valuenow', String(pct));
  const left = s.eta != null ? `還要約 ${fmtWait(s.eta)}` : s.options?.resolution === '4k' ? '4K 會比 1080p 久好幾倍' : `整支大約要片長的 2 倍（這支約 ${fmtWait((app.outDur || 0) * 2)}）`;
  // 標題已經寫「完成影片輸出好了」：下面那行不再重複（伺服器的訊息給 AI 讀，開頭照樣有）
  const msg = done ? (s.message || '').replace(/^完成影片輸出好了[，,]\s*(但)?/, '').replace(/（[^（）]*）$/, '') : s.message || '';
  $('#exportSub').textContent = s.running ? `${s.options ? `${optText(s.options)}。` : ''}已經 ${fmtWait(s.seconds)}，${left}。可以關掉這個視窗繼續看別的，按上方按鈕再打開；不要關閉剪輯台。` : msg;
  if (ok) {
    $('#exportFile').textContent = s.final.file;
    $('#exportFileMeta').textContent = [s.final.size ? fmtSize(s.final.size) : '', optText(s.options)].filter(Boolean).join('｜');
  }
  $('#exportSteps').innerHTML = s.steps.map((x, i) => {
    const state = done || (s.started && i < at) ? 'done' : i === at ? (s.running ? 'now' : s.canceled ? 'todo' : 'bad') : 'todo';
    const mark = { done: '✓', now: '…', bad: '✖', todo: '·' }[state];
    return `<li class="${state}"><span class="sym">${mark}</span>${esc(x.label)}${x.id === 'render' && state === 'now' && s.percent != null ? `（${s.percent}%）` : ''}</li>`;
  }).join('');
  $('#exportIssues').innerHTML = issueItems(s.errors, s.warnings, 30);
  $('#exportLog').textContent = s.log || '';
  if (!s.running && s.started && !s.ok && !s.canceled) $('#exportLogWrap').open = true;
  const btn = $('#btnExport');
  btn.textContent = s.running ? `輸出中 ${pct}%` : exportLabel();
  document.title = s.running ? `輸出中 ${pct}%｜${baseTitle()}` : baseTitle();
}
function exportChoice() {
  return { resolution: $('input[name="exRes"]:checked')?.value || '1080p', captions: $('input[name="exCaps"]:checked')?.value || 'burn' };
}
// 按鈕順便講背景先算到哪：算好了按下去只要跑驗收
function exportLabel() {
  const pre = app.prerender;
  if (app.exporting || !pre?.fresh) return '輸出完成影片';
  return pre.state === 'done' ? '輸出完成影片（已先算好）' : pre.state === 'running' ? `輸出完成影片（背景已算 ${pre.percent ?? 0}%）` : '輸出完成影片';
}
function renderPrerender(pre) {
  const was = app.prerender;
  app.prerender = pre || { state: 'none' };
  if (!app.exporting) $('#btnExport').textContent = exportLabel();
  $('#btnExport').dataset.tip = app.prerender.fresh && app.prerender.state !== 'none'
    ? '背景已經先在輸出這一版，按下去接著等或直接用；只改幾段會自動補上，改動大（換主題、片長變了…）才要重新輸出'
    : '輸出完成影片：先做 4 秒測試片段確認有聲音，再輸出整支並驗收（沒存的會先存）';
  // 存檔讓背景那份白算了（只改幾段不算，會自動補上）：講清楚，不要等到按輸出才發現要從頭等
  if (was?.fresh && was.state !== 'none' && !app.prerender.fresh) toast('內容改動比較大，背景先算的完成影片不能用了：按「輸出完成影片」時會重新輸出', 'warn', 8000);
}
async function pollExport() {
  const r = await api('GET', '/api/export');
  if (!r.ok || !r.data) { clearInterval(exportTimer); exportTimer = null; app.exporting = false; renderHeader(); return; }
  const s = r.data;
  renderExport(s);
  if (JSON.stringify(s.final ?? null) !== JSON.stringify(app.finalInfo ?? null)) { app.finalInfo = s.final; renderMode(); }
  if (s.running) {
    if (!app.exporting) { app.exporting = true; renderHeader(); }
    exportTimer ??= setInterval(pollExport, 1000);
    return;
  }
  clearInterval(exportTimer); exportTimer = null;
  if (app.exporting) {
    app.exporting = false;
    renderHeader();
    if (isDirty()) scheduleAutosave(0);   // 輸出中改的，現在可以存了
    if (!$('#dlgExport').open) toast(s.ok ? '完成影片輸出好了' : s.canceled ? '已取消輸出' : '輸出沒有成功', s.ok ? 'ok' : 'err', s.ok ? 6000 : 8000, { actions: [['看結果', () => $('#dlgExport').showModal()]] });
    notifyDone(s.ok ? '完成影片輸出好了' : s.canceled ? '已取消輸出' : '完成影片沒有輸出成功');
    fetchReport();
  }
}
// 按「輸出完成影片」：輸出中就打開進度；不然先打開選擇（畫素、字幕），按「開始輸出」才真的開始
async function startExportFlow() {
  if (app.exporting) { await pollExport(); $('#dlgExport').showModal(); return; }
  if (app.building) return;
  app.exportSetup = true;
  const r = await api('GET', '/api/export');
  // 118 這支影片的 setting.json 固定了輸出選項：先選好
  const own = r.data?.own || {};
  for (const [name, v] of [['exRes', own.resolution], ['exCaps', own.captions]]) if (v) $(`input[name="${name}"][value="${v}"]`).checked = true;
  renderExport(r.ok && r.data ? r.data : { steps: [], running: false });
  if (!$('#dlgExport').open) $('#dlgExport').showModal();
  $('#exportStart').focus();
}
async function beginExport({ confirmSpeaker = false } = {}) {
  if (app.exporting || app.building) return;
  await savePromise;
  if (isDirty() && !(await save())) return;
  const r = await api('POST', '/api/export', { ...exportChoice(), ...(confirmSpeaker ? { confirmSpeaker: true } : {}) });
  if (r.status === 409 && r.data?.error === 'speaker') { $('#dlgExport').close(); openSpeakerDialog(r.data.speaker, { exporting: true }); return; }
  if (!r.ok) { toast(r.data?.message || '不能輸出', 'err', 6000); return; }
  app.exportSetup = false;
  try { if (window.Notification?.permission === 'default') Notification.requestPermission().catch?.(() => {}); } catch { /* 瀏覽器不支援通知 */ }
  $('#exportLogWrap').open = false;
  app.exporting = true;
  renderHeader();
  renderExport(r.data);
  if (!$('#dlgExport').open) $('#dlgExport').showModal();
  exportTimer ??= setInterval(pollExport, 1000);
}
// ---------- 講者：畫面上還是示範人物時，頂端常駐提醒；輸出前一定跳這張確認卡 ----------
let speakerForExport = false;
function renderSpeakerWarn() {
  const sp = app.server?.speaker, btn = $('#btnSpeakerWarn');
  // 091 還沒設定（或 shared/setting.json 的講者格式不對）也提醒：這一集用不到講者介紹時是淡的（不擋輸出），畫面上真的會出現示範人物時是紅的
  const unset = sp?.state === 'unset' || sp?.state === 'bad';
  btn.hidden = !sp?.needed && !unset;
  btn.classList.toggle('soft', !sp?.needed);
  if (sp?.needed) btn.dataset.tip = `講者介紹（${sp.segments.join('、')}）現在會顯示示範人物「${sp.demo}」。點這裡填你的姓名與頭銜`;
  else if (unset) btn.dataset.tip = sp.state === 'bad' ? 'shared/setting.json 的講者設定格式不對。點這裡重新填姓名與頭銜' : `還沒設定講者的姓名與頭銜（每一集共用）。這一集${sp.used?.length ? '的講者介紹有寫姓名' : '沒有講者介紹段'}，畫面上不會出現示範人物；點這裡先填好`;
}
function openSpeakerDialog(sp, { exporting = false } = {}) {
  speakerForExport = exporting;
  if (sp && app.server) app.server.speaker = sp;
  const cur = app.server?.speaker || sp;
  renderSpeakerWarn();
  if (cur.needed) {
    $('#spkTitle').textContent = `畫面上的講者是示範人物「${cur.demo}」`;
    $('#spkMsg').textContent = `講者介紹（${cur.segments.join('、')}）還沒設定你的姓名，${exporting ? '現在輸出，影片裡會寫' : '現在畫面上寫的是'}「${cur.demo}」和「${cur.demoTitles.join('、')}」。`;
  } else {   // 091 隨時可以設定、修改（屬性面板「整支 → 講者」、頂端的提醒）
    $('#spkTitle').textContent = '講者的姓名與頭銜';
    $('#spkMsg').textContent = cur.state === 'set' ? `現在是「${cur.name}」${cur.titles.length ? `（${cur.titles.join('、')}）` : ''}。改了之後每一集的講者介紹都用新的。` : cur.state === 'off' ? '現在設定成不放講者介紹。填好存起來，之後的影片就會放講者介紹、用這組姓名與頭銜。' : `還沒設定。講者介紹（14 講者介紹）會用這組姓名與頭銜，每一集共用；沒設定時畫面上是示範人物「${cur.demo}」。`;
  }
  $('#spkName').value = cur.state === 'set' ? cur.name : '';
  $('#spkTitles').value = cur.state === 'set' ? cur.titles.join('、') : '';
  const shot = $('#spkShot');
  shot.hidden = !cur.shot;
  if (cur.shot) shot.src = cur.shot;
  const L = cur.limits;
  $('#spkName').placeholder = `最多 ${L.name} 字`;
  $('#spkTitles').placeholder = `最多 ${L.maxTitles} 個，用頓號分開，每個最多 ${L.titles} 字`;
  $('#spkErr').hidden = true;
  $('#spkSave').textContent = exporting ? '存好，繼續輸出' : '存好';
  const anyway = $('#spkAnyway');
  anyway.hidden = !exporting;
  anyway.textContent = `照樣輸出（影片裡是${cur.demo}）`;
  $('#dlgSpeaker').showModal();
}
async function saveSpeakerFromDialog() {
  const r = await api('POST', '/api/speaker', { name: $('#spkName').value, titles: $('#spkTitles').value });
  if (!r.ok) { const e = $('#spkErr'); e.textContent = r.data?.message || '沒有存到'; e.hidden = false; return; }
  app.server.speaker = r.data.speaker;
  renderSpeakerWarn();
  $('#dlgSpeaker').close();
  renderInspector();
  if (speakerForExport) { beginExport(); return; }
  const used = r.data.speaker?.used?.length > 0;
  toast(used ? '講者存好了：更新預覽後就會換上' : '講者存好了：之後有講者介紹的影片都會用這組', 'ok', 4000);
  if (used && app.server?.preview?.built) runBuild();   // 這一集沒有講者介紹段：畫面上沒有要換的，不用重做預覽
}
// 不能按的按鈕要講為什麼：用 is-disabled（滑鼠移上去看得到原因、點了也會講），不用 disabled
function setOff(sel, why) {
  const b = $(sel);
  b.classList.toggle('is-disabled', !!why);
  b.setAttribute('aria-disabled', String(!!why));
  b.dataset.why = why || '';
}
const lastBuildText = () => { const s = app.server?.build?.seconds; return s > 0 ? `（上次花 ${fmtWait(s)}）` : ''; };
function renderHeader() {
  renderChapterSel();   // 092：初剪預覽不顯示
  const canSave = !!app.server?.plan?.exists && !app.server?.plan?.error;
  const dirty = isDirty(), rough = roughStage(), pv = app.server?.preview;
  $('#btnUndo').disabled = !app.undoStack.length;
  $('#btnRedo').disabled = !app.redoStack.length;
  const buildingHere = app.building || !!app.buildOutside;   // 別的分頁或構圖頁也在更新預覽：這一頁也不能再按
  const noPlan = !app.server ? '載入中…' : !app.server.plan.exists ? '分鏡還沒做好' : app.server.plan.error ? '分鏡檔有錯，請 AI 修好' : '';
  setOff('#btnBuild', rough ? '分鏡做好才能用：現在還沒有字卡和動畫' : noPlan || (buildingHere ? '正在更新，等它跑完' : app.exporting ? '正在輸出完成影片' : ''));
  $('#btnBuild').textContent = buildingHere ? '更新中…' : '更新預覽';
  $('#btnBuild').dataset.tip = `把修改做進完成影片預覽${lastBuildText()}。通常幾十秒；換了構圖或瘦臉要重新處理底片，長片要十幾分鐘`;
  setOff('#btnExport', app.exporting ? '' : rough ? '分鏡做好才能輸出' : noPlan || (buildingHere ? '正在更新預覽，等它跑完' : ''));
  // 主要按鈕只有一個：預覽不是最新的＝更新預覽；是最新的＝輸出。
  // 058 只差聲音、字幕樣式、重點字幕（已經直接套進完成影片預覽）不算；還有要按才看得到的修改時，按鈕再加一圈慢慢呼吸的光（更新中不發光）
  const needBuild = !rough && canSave && !buildingHere && !app.exporting && previewPending();
  $('#btnBuild').classList.toggle('primary', needBuild);
  $('#btnBuild').classList.toggle('glow', needBuild);
  $('#btnExport').classList.toggle('primary', app.exporting || (!needBuild && !rough && canSave && !!pv?.built));
  renderLookPending();
  renderModeNote();
  if (app.busy || !app.server) return;
  if (app.saveBlocked) return;
  if (app.saveOffline) return;
  if (!canSave) setSaveState('error', app.server.plan.exists ? '分鏡檔有錯，請 AI 修' : '分鏡還沒做好');
  else if (app.exporting && dirty) setSaveState('dirty', '輸出完會自動存');
  else if (dirty) setSaveState('dirty', '自動存檔中…');
  else setSaveState('saved', '已自動存檔');
}
function editForSave() {
  const e = app.edit;
  return { cuts: e.cuts.map(([a, b]) => [r3(a), r3(b)]), fadeIn: e.fadeIn, fadeOut: e.fadeOut, volume: { ...e.volume }, gains: e.gains.map((g) => ({ ...g })), joins: e.joins.map((j) => ({ ...j })),
    ...(e.sfx.length ? { sfx: e.sfx.map((x) => ({ ...x })) } : {}), ...(e.sfxAdjust.length ? { sfxAdjust: e.sfxAdjust.map((x) => ({ ...x })) } : {}), ...(e.level ? { level: true } : {}), ...(e.cover ? { cover: { ...e.cover } } : {}) };   // 自己加的音效、拖過裁過的（065）：一筆都沒有就不寫這個欄位；拉平人聲：關著不寫
}
// 跟「存檔時的 plan.json＋目前的字幕操作」比，哪些段落欄位改了
function segmentDiff() {
  const base = app.srtOps.length ? replay(app.cues0, { scenes: app.plan0.scenes || [] }, app.srtOps, { videoDur: app.dur }).plan.scenes : app.plan0.scenes || [];
  const out = {}, raw = {};
  app.scenes.forEach((sc, i) => {
    if (!isObj(sc) || !sc.id) return;
    const b = base[i] || {};
    const type = segType(sc);
    const keys = [...SEG_KEYS.common, ...(type === 'media' ? SEG_KEYS.media : []), ...(type === 'scene' ? SEG_KEYS.scene : []), ...(type === 'custom' && sc.template ? SEG_KEYS.custom : []), ...(type === 'fx' ? SEG_KEYS.fx : [])];
    const d = {}, rd = {};
    for (const k of keys) {
      if (same(sc[k], b[k])) continue;
      rd[k] = sc[k];
      // 音效：靜音＝null；拿掉欄位、或改回原本的值＝還原（伺服器照它記的還原）；其他＝換一顆（050）
      if (k === 'sfx') d.sfx = sc.sfx === null ? null : sc.sfx === undefined || same(sc.sfx, sfxOrig(sc.id)) ? { restore: true } : sc.sfx;
      else if (sc[k] === undefined) { if (k === 'sfxVolume' || k === 'anchor' || SPEED_KEYS.includes(k)) d[k] = null; }
      else d[k] = sc[k];
    }
    if (Object.keys(d).length) out[sc.id] = d;
    if (Object.keys(rd).length) raw[sc.id] = rd;
  });
  return { segments: out, raw };
}
// 自動存檔：改了什麼停手一秒就存。拖曳中、中文選字中先等；存失敗不會丟，留在頁面上
let saveTimer = null, savePromise = Promise.resolve(), checkTimer = null;
function scheduleAutosave(delay = AUTOSAVE_MS) {
  if (app.saveBlocked || !app.server?.plan?.exists || app.server.plan.error) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosaveNow, delay);
}
function autosaveNow() {
  if (!isDirty() || app.saveBlocked || app.exporting) return;
  if (app.gesture || app.composing || app.busy) { scheduleAutosave(400); return; }
  save();
}
// 切回對話、關分頁之前先存：不能等那一秒
function flushNow() {
  closeCapEditor(true);   // 時間軸上正在打的字也算
  if (!isDirty() || app.saveBlocked || app.exporting || app.gesture || app.busy) return;
  clearTimeout(saveTimer);
  save();
}
// 把伺服器回來的檔案內容當成新的基準。keepLocal＝存檔途中又改了東西：畫面上的留著，已經送出去的字幕操作算進基準
function applySaved(d, { keepLocal = false, sentOps = 0, fallbackEdit = null } = {}) {
  app.base = { mtime: d.plan.mtime, hash: d.plan.hash, srtHash: d.srt?.hash ?? null };
  Object.assign(app.server.plan, { mtime: d.plan.mtime, hash: d.plan.hash, data: d.plan.data });
  app.server.srt = { ...app.server.srt, ...d.srt };
  app.plan0 = d.plan.data;
  app.cues0 = d.captions || [];
  app.sfxMemory = d.sfxMemory || {};
  app.savedEdit = withCover(normEdit(d.edit || fallbackEdit));
  app.savedLook = normLook(app.plan0.look);
  app.savedTheme = normTheme(app.plan0.theme);
  app.savedCap = normCap(app.plan0.captionStyle);
  app.savedMarks = normMarks(app.plan0.captionMarks, app.cues0);
  app.savedWords = normWords(app.plan0.captionMarks, app.cues0);
  app.savedBedVol = normBedVol(app.plan0.bed);
  app.savedEndMotion = normEndMotion(app.plan0);
  app.savedEndText = normEndText(app.plan0);
  if (d.look) app.server.look = d.look;
  if (d.captionStyle) app.server.captionStyle = d.captionStyle;
  if (keepLocal) {
    app.srtOps = app.srtOps.slice(sentOps);
    // 正在拖的快照也要換基準：沒拖動就放開會還原成快照，不能把已經存好的字幕操作再送一次
    if (app.gesture) { const g = JSON.parse(app.gesture); g.ops = g.ops.slice(sentOps); g.base = app.base; app.gesture = JSON.stringify(g); }
    app.savedSnap = JSON.stringify({ edit: app.savedEdit, scenes: app.plan0.scenes || [], ops: [], look: app.savedLook, theme: app.savedTheme, cap: app.savedCap, marks: app.savedMarks, words: app.savedWords, bedVol: app.savedBedVol, endMotion: app.savedEndMotion, endText: app.savedEndText });
    return;
  }
  app.edit = clone(app.savedEdit);
  app.look = clone(app.savedLook);
  app.theme = app.savedTheme;
  app.cap = clone(app.savedCap);
  app.marks = clone(app.savedMarks);
  app.words = clone(app.savedWords);
  app.bedVol = app.savedBedVol;
  app.endMotion = app.savedEndMotion;
  app.endText = clone(app.savedEndText);
  app.scenes = clone(app.plan0.scenes || []);
  app.cues = clone(app.cues0);
  app.srtOps = [];
  app.savedSnap = dirtySnap();
  app.lastCoalesce = null;
  if (app.selection?.kind === 'cue' && !app.cues.some((c) => c.n === app.selection.id)) app.selection = null;
}
async function save({ notify = false } = {}) {
  clearTimeout(saveTimer);
  if (app.busy) await savePromise;
  if (!app.server?.plan?.exists || app.server.plan.error) { if (notify) toast('分鏡檔不存在或有錯，沒辦法存：請 AI 修好', 'err'); return false; }
  if (notify) closeCapEditor(true);
  if (!isDirty()) { if (notify) toast('都存好了', 'ok', 1500); return true; }
  const job = saveOnce({ notify });
  savePromise = job.catch(() => {});
  return job;
}
let saveIds = 0;
async function saveOnce({ notify, retry = 0 }) {
  const { segments } = segmentDiff();
  const textChanged = Object.entries(segments).filter(([, d]) => 'slots' in d || 'vars' in d).map(([id]) => id);
  const saveId = `${Date.now().toString(36)}-${++saveIds}-${Math.random().toString(36).slice(2, 8)}`;
  const body = { quick: true, base: { ...app.base }, edit: editForSave(), ...(app.canStash ? { saveId } : {}) };
  if (Object.keys(segments).length) body.segments = segments;
  if (app.srtOps.length) body.srt = { ops: app.srtOps };
  if (!same(app.look, app.savedLook)) body.look = app.look ? { color: r2(app.look.color), slim: r2(app.look.slim), ...(app.look.beauty > 0 ? { beauty: r2(app.look.beauty) } : {}), ...(app.look.belly > 0 ? { belly: r2(app.look.belly) } : {}) } : null;   // 美顏 0＝關，不寫
  if (app.theme !== app.savedTheme) body.theme = app.theme;
  if (!same(app.cap, app.savedCap)) body.captionStyle = app.cap;
  const ending = endingForSave();   // 077 片尾金句的文字動畫、082 字、位置、字級（plan.json 的 ending；和工作區預設一樣的伺服器不寫）
  if (ending) body.ending = ending;
  if (app.bedVol !== app.savedBedVol) body.bed = { volume: app.bedVol };   // 057 背景音樂音量（plan.json 的 bed.volume；伺服器照 build.mjs --set 的規則檢查）
  // 重點字幕整份送（句號是字幕操作做完之後的）。同時有字幕操作時一定送：頁面上的句號已經換過，光和存檔時的清單比數字會比錯
  if (marksChanged()) body.captionMarks = fmtCaptionMarks(app.marks, liveWords());   // 091 只標幾個字的也整份送（字被改掉、找不到的那幾個不送＝拿掉）
  const sentSnap = dirtySnap(), sentOps = app.srtOps.length;
  app.busy = true;
  app.inFlight = true;
  app.opsInFlight = sentOps;
  setSaveState('busy', '儲存中…');
  renderHeader();
  // keepalive：送出去之後才關頁或換頁，這次存檔照樣會完成（瀏覽器限 64 KB）。連同這次改了什麼（keep）一起送：
  // 萬一頁面關掉之後才被擋下來（檔案剛好被改過、正在輸出），伺服器替它留著，下次打開問要不要套回去。太大的不送，關頁時會問
  const wire = app.canStash ? { ...body, keep: keepForWire(keepState()) } : body;
  app.sentSafe = new Blob([JSON.stringify(wire)]).size < 60000;
  app.sentSnap = sentSnap;
  const r = await api('POST', '/api/save', app.sentSafe ? wire : body, { keepalive: app.sentSafe });
  app.inFlight = false;
  app.opsInFlight = 0;
  // 被擋下來（409）要先問清楚是誰改的：這段期間還算存檔中，自動存檔、檢查版本不能插進來
  const settle = () => { app.busy = false; };
  if (!(r.status === 409 && r.data?.error === 'conflict')) settle();
  app.saveOffline = r.status === 0;
  // 頁面還開著，自己會處理：伺服器替關掉的頁面留的那份用不到（重新載入時也別拿來問）
  if (r.data?.stashed) forgetUnsaved(saveId);
  if (r.status === 0) {
    // 連不到服務：修改還在頁面上，連回來自動補存
    setSaveState('error', '連不到剪輯台，修改還留在這一頁');
    scheduleAutosave(5000);
    return false;
  }
  if (r.status === 409 && r.data?.error === 'exporting') {
    app.exporting = true;
    renderHeader();
    exportTimer ??= setInterval(pollExport, 1000);
    return false;
  }
  if (r.status === 409) {
    // 是構圖頁剛存的（同一個服務，只動構圖）：不是別人改的，載入新的、保留手上的修改，馬上再存一次。
    // 載入不能等「這一輪存檔做完」（loadState 平常會等），等的就是自己，會一直卡在「儲存中…」
    try {
      const ver = await api('GET', '/api/version');
      const fr = ver.data?.framingUpdate;
      if (ver.ok && fr?.hash && fr.hash === ver.data.plan?.hash && (ver.data.srt?.hash ?? null) === (app.base?.srtHash ?? null)) {
        const loaded = await loadState({ keep: keepState, waitSave: false, framing: true });
        settle();
        if (loaded && isDirty() && retry < 2) return saveOnce({ notify, retry: retry + 1 });
        renderHeader();
        return loaded && !isDirty();
      }
    } finally { settle(); }
    app.saveBlocked = true;
    renderHeader();
    setSaveState('error', r.data?.file === 'srt' ? '字幕檔被改過，這次沒有存' : '分鏡被改過，這次沒有存');
    $('#conflictMsg').textContent = '分鏡或字幕在你打開這一頁之後被改過（通常是 AI 剛改的）。為了不蓋掉那些修改，這次沒有存。';
    app.conflictFile = r.data?.file;
    if (!$('#dlgConflict').open) $('#dlgConflict').showModal();
    return false;
  }
  if (!r.ok) {
    renderHeader();
    setSaveState('error', '沒有存成功');
    app.saveErrors = r.data?.errors || [r.data?.message || `儲存失敗（${r.status}）`];
    renderCheck(); openIssues();
    toast('沒有存成功，修改還留在頁面上；原因寫在「檢查」分頁', 'err', 5000);
    return false;
  }
  const d = r.data;
  app.saveSeq = (app.saveSeq || 0) + 1;
  app.saveErrors = null;
  // 檢查還沒回來之前，時間軸上的段停在現在算好的位置（不會因為基準換了跳回去）
  const views = new Map(app.itemsView.map((v) => [v.id, v]));
  // 音效也一樣：照現在畫面上的標記（換過的名稱、新選的那一顆；靜音的主音效拿掉），主音效排第一個
  const marks = (id) => app.sfxView.filter((m) => m.segId === id && !(m.main && m.muted)).sort((a, b) => Number(b.main) - Number(a.main) || a.at - b.at);
  const shown = new Map(app.items.map((it) => [it.id, marks(it.id)]));
  // 存檔途中又改了（或正在拖曳）：畫面上的留著，下一輪再存
  const keepLocal = dirtySnap() !== sentSnap || !!app.gesture;
  applySaved(d, { keepLocal, sentOps, fallbackEdit: body.edit });
  // 標記的音量是「現在畫面上的」：扣掉還沒存的那一段調整（這段的音量、整支的音效音量），下次重算才不會多算一次
  const segDb = (x) => (Number.isFinite(x?.sfxVolume) ? x.sfxVolume : 0);
  app.items = app.items.map((it) => {
    const v = views.get(it.id);
    if (!v) return it;
    const unsaved = segDb(sceneById(it.id)) - segDb(savedSceneById(it.id)) + app.edit.volume.sfx - app.savedEdit.volume.sfx;
    return { ...it, start: v.start, end: v.end, shownEnd: it.shownEnd != null ? v.vend : null, sfx: shown.get(it.id).map((m) => ({ name: m.name, at: m.at, db: m.db == null ? null : m.db - unsaved, ...(m.key ? { key: m.key, base: r3(m.span.file - (adjOf(app.edit, m.key)?.shift || 0)), len: m.full } : {}) })), sfxOff: undefined };   // key：報告回來之前也認得是哪一顆（120 刪除、拖曳）
  });
  for (const id of textChanged) app.pendingAudit.add(id);
  if (d.preview) syncPreview(d.preview);   // 058：伺服器順便說是不是只差直接套得上的（舊版服務沒有，照舊當成預覽不是最新的）
  else if (app.server.preview.built) app.server.preview.stale = true;
  changed({ inspector: false });
  renderMode();
  if (notify) toast('存好了', 'ok', 1500);
  scheduleCheck();
  return true;
}
// 存檔不等檢查（長片要 9 秒）：停手幾秒才跑，同時只跑一個；好了更新左下角，有錯才提醒
function scheduleCheck(delay = CHECK_MS) { clearTimeout(checkTimer); app.checking = true; renderStatus(); checkTimer = setTimeout(checkAfterSave, delay); }
async function checkAfterSave() {
  if (app.checkRunning) { app.checkAgain = true; return; }
  app.checkRunning = true;
  app.checkAgain = false;
  const r = await api('GET', '/api/report?fresh=1');
  app.checkRunning = false;
  if (app.checkAgain) { scheduleCheck(500); return; }
  app.checking = false;
  pollExport();
  if (r.ok && r.data) {
    applyReport(r.data);
    changed({ inspector: false });
    const errs = r.data.issues?.errors?.length || 0;
    if (errs) toast(`檢查有 ${errs} 個錯誤（點左下角看）`, 'warn', 5000);
  } else renderStatus();
}
// 按「更新預覽」：改過字的段做完會量版面，播放頭帶到第一段。
// 要量哪幾段等存完再算：改完字不到一秒就按，那一段是這次存檔才記上的，不能漏掉
function buildFromButton() { return runBuild({ fromButton: true }); }
async function runBuild({ focus = null, focusId = null, audit = [], fromButton = false } = {}) {
  if (app.building) return;
  await savePromise;
  if (isDirty() && !(await save())) return;
  if (fromButton) {
    audit = [...app.pendingAudit];
    const it = audit.length ? app.itemsView.find((x) => x.id === audit[0]) : null;
    focus = it ? it.start + 0.4 : null; focusId = it?.id ?? null;
  }
  app.building = true;
  renderHeader();
  const t0 = performance.now();
  const tt = toast('更新預覽中…', 'ok', 0, { busy: true });
  const poll = setInterval(async () => {
    const s = await api('GET', '/api/build');
    tt.set(buildProgress(s.data, (performance.now() - t0) / 1000));
  }, 800);
  const r = await api('POST', '/api/build', audit.length ? { audit } : {});
  clearInterval(poll);
  tt.close();
  app.building = false;
  if (r.status === 409 && r.data?.error === 'busy') { app.buildOutside = true; renderHeader(); toast('已經在更新了，等它跑完', 'warn', 3000); return; }
  const d = r.data || {};
  app.auditIssues = d.audit || null;
  const iss = d.issues || { errors: [], warnings: [] };
  $('#logText').textContent = d.log || d.message || '';
  $('#logIssues').innerHTML = issueItems(iss.errors, iss.warnings, 30);
  await loadState({ keep: keepIfDirty });
  if (r.ok && d.ok) {
    for (const id of audit) app.pendingAudit.delete(id);   // 只拿掉這次量過的：更新途中又改字的段，留到下一次
    $('#logTitle').textContent = '✓ 預覽更新好了'; $('#logSub').textContent = `花了 ${fmtWait(d.seconds)}。`; $('#logWrap').open = false;
    const au = d.audit;
    const auErr = au ? splitHidden(au.errors, [], app.hiddenChecks).errors : [];
    if (auErr.length) { renderCheck(); openIssues(); toast(`預覽更新好了，但 ${au.ids.join('、')} 改字後版面有 ${auErr.length} 個錯誤（「檢查」分頁）：改短或改回原本的字`, 'err', 8000); }
    else toast(`預覽更新好了（${fmtWait(d.seconds)}）${au ? `，${au.ids.join('、')} 版面${au.warnings.length ? `有 ${au.warnings.length} 個提醒` : '沒問題'}` : ''}${focusId ? `，切到完成影片預覽看 ${focusId}` : ''}`, 'ok', 3500, { actions: [['訊息', () => $('#dlgLog').showModal()]] });
    if (focus != null) {
      if (app.server.preview.player.available) { await setMode('player', { focus }); app.seek(focus); if (focusId) app.select({ kind: segType(sceneById(focusId)) === 'media' ? 'media' : 'item', id: focusId }); }
      else toast('找不到播放器，沒辦法切到完成影片預覽（只能用快速試聽）', 'warn', 5000);
    } else if (app.mode === 'player' && app.server.preview.built) {
      try { await player.mount(`${app.server.preview.composition}?v=${Math.floor(app.server.preview.builtMtime || 0)}`); player.seek(app.t); } catch { setMode('sim'); }
    } else if (app.server.preview.built && app.server.preview.player.available) await setMode('player');   // 第一次做好：直接看成品
  } else {
    $('#logTitle').textContent = '✖ 預覽沒有更新成功'; $('#logSub').textContent = d.message || '照下面的訊息修改（看不懂就整段貼給 AI）。'; $('#logWrap').open = true;
    toast('預覽沒有更新成功', 'err', 8000, { actions: [['看訊息', () => $('#dlgLog').showModal()]] });
  }
  renderHeader();
}
// 更新預覽的進度文字：現在做哪一步、已經多久、上次花多久；不把工具的訊息原樣貼給使用者
function buildProgress(b, seconds) {
  const lead = `${b?.phase || '更新預覽中'}…（已經 ${fmtWait(seconds)}${b?.phase === '重新處理影片底片' && b.slowSeconds ? `，上次花 ${fmtWait(b.slowSeconds)}` : ''}）`;
  return b?.phase === '重新處理影片底片' && !b.slowSeconds ? `${lead}長片要十幾分鐘` : lead;
}
function keepState() {
  const { raw } = segmentDiff();
  const edit = {};
  for (const k of Object.keys(app.edit)) if (!same(app.edit[k], app.savedEdit[k])) edit[k] = clone(app.edit[k]);
  return { edit, segs: raw, ops: clone(app.srtOps), srtHash: app.base?.srtHash ?? null,
    ...(!same(app.look, app.savedLook) ? { look: clone(app.look) } : {}),
    ...(app.theme !== app.savedTheme ? { theme: app.theme } : {}),
    ...(!same(app.cap, app.savedCap) ? { cap: clone(app.cap) } : {}),
    ...(app.bedVol !== app.savedBedVol ? { bedVol: app.bedVol } : {}),
    ...(app.endMotion !== app.savedEndMotion ? { endMotion: app.endMotion } : {}),
    ...(!same(app.endText, app.savedEndText) ? { endText: clone(app.endText) } : {}),
    ...(marksChanged() ? { marks: clone(app.marks), words: clone(app.words) } : {}) };
}
const keepIfDirty = () => (isDirty() ? keepState() : null);

// 別的地方（構圖頁、別的分頁）正在更新預覽：這一頁的按鈕也要鎖，並講清楚在等什麼、等多久了
function syncOutsideBuild(b, framing) {
  const running = !!b?.running && !app.building;
  if (running !== !!app.buildOutside) { app.buildOutside = running; renderHeader(); }
  if (!running) {
    app.outsideToast?.close(); app.outsideToast = null;
    return;
  }
  const lead = framing?.running ? '正在把構圖做進預覽：' : '正在更新預覽：';
  app.outsideToast ??= toast(lead, 'ok', 0, { busy: true });
  app.outsideToast.set(`${lead}${buildProgress(b, b.seconds)}`);
}

// 外部改了 plan.json／rough.srt（通常是 AI）
async function pollVersion() {
  if (app.busy || app.building || app.pollingVersion || !app.server) return;
  app.pollingVersion = true;
  const seq = app.saveSeq;
  try {
    const r = await api('GET', '/api/version');
    if (!r.ok || !r.data) { setSaveState('error', '連不到剪輯台'); return; }
    if (seq !== app.saveSeq || app.busy) return;   // 等回應的時候自己存了檔：這份版本資訊已經舊了，不是別人改的
    const v = r.data;
    if (app.saveOffline) { app.saveOffline = false; renderHeader(); }
    // 073 剪輯台的程式更新了：這一頁還是舊的（修改單、狀態都可能不對），請使用者重新整理
    if (v.client && app.clientAt && v.client !== app.clientAt && !app.clientNoticed) {
      app.clientNoticed = true;
      banner('剪輯台的程式剛更新：重新整理這一頁才會用到新版（修改單、調整都存在專案裡，不會不見）', '', [['重新整理', () => {
        if (isDirty()) { toast('還有沒存好的調整：等上面顯示「已自動存檔」再按', 'warn', 4000); return; }
        location.reload();
      }, 'small primary']]);
    }
    const pv = app.server.preview;
    const rebuilt = v.built && pv.builtMtime !== v.builtMtime;
    if (syncPreview(v)) renderMode();
    if (rqLoaded && v.requestsList != null && v.requestsList !== rqRev) await rqRefresh();   // 072 別的分頁、別的瀏覽器存了修改單
    if (JSON.stringify(v.requests ?? null) !== JSON.stringify(app.server.requests ?? null)) {
      const was = app.server.requests?.states || {};
      app.server.requests = v.requests ?? null;
      renderRequests(); loadRound();
      rqAnnounce(was, v.requests?.states || {});
    }
    renderPrerender(v.prerender);
    syncOutsideBuild(v.build, v.framingUpdate);
    const changedOut = (v.plan.hash && app.base && v.plan.hash !== app.base.hash) || ((v.srt?.hash ?? null) !== (app.base?.srtHash ?? null));
    const framing = v.framingUpdate;
    const fromFraming = framing?.hash === v.plan.hash && (v.srt?.hash ?? null) === (app.base?.srtHash ?? null);
    const key = `${v.plan.hash}|${v.srt?.hash}`;
    if (changedOut && !$('#dlgConflict').open && app.noticed !== key) {
      if (fromFraming) { await loadState({ keep: keepIfDirty, framing: true }); toast('已套用構圖設定', 'ok', 2600); }
      else if (!isDirty()) { await loadState(); toast('分鏡或字幕有更新（可能是 AI 改的），已重新載入', 'ok', 4500); }
      else {
        banner('分鏡或字幕剛被改過（可能是 AI 改的），而你有還沒存的調整。', 'error', [
          ['重新載入，保留我的調整', async () => { banner(''); await loadState({ keep: keepState }); toast('已載入最新的檔案，你的調整還在，會自動存', 'ok', 5000); }, 'small primary'],
          ['重新載入，放棄我的調整', async () => { banner(''); await loadState(); }, 'small'],
        ]);
        app.noticed = key;
      }
    }
    if (framing && !framing.running) {
      if (framing.finishedAt && app.framingFinished !== framing.finishedAt) {
        app.framingFinished = framing.finishedAt;
        toast(framing.ok ? '構圖已套用，預覽已更新' : framing.message || '構圖存好了，但預覽更新失敗，請按「更新預覽」查看訊息', framing.ok ? 'ok' : 'err', 6000);
      }
    }
    // 播放器放的不是最新那一版就換上去。比網址，不能只看 builtMtime 有沒有變：
    // 上面的 loadState 如果剛好在 build 做完時讀到新時間，下一輪就看不出變過，播放器會一直停在舊的
    const stalePlayer = () => app.mode === 'player' && v.built && !v.build?.running && player.baseSrc && player.baseSrc !== `${app.server.preview.composition}?v=${Math.floor(app.server.preview.builtMtime || 0)}`;   // 092 分章預覽：比整支的網址（播放器的 src 多帶 &win=）
    if (rebuilt && (!changedOut || fromFraming || !isDirty())) {
      await loadState({ keep: keepIfDirty });
      if (app.mode !== 'player') sim.seek(app.t);
    }
    if (stalePlayer() && (!changedOut || fromFraming || !isDirty())) {
      try { await player.mount(`${app.server.preview.composition}?v=${Math.floor(app.server.preview.builtMtime || 0)}`); player.seek(app.t); }
      catch { setMode('sim'); }
    }
  } finally { app.pollingVersion = false; }
}

// ---------- 畫面：時間、狀態列、軌頭 ----------
// 平常看分秒；格數小一號放旁邊，精修才要看
function tcHtml(t) {
  const m = /^(.*):(\d\d)$/.exec(fmtFine(t));
  return m ? `${m[1]}<small>:${m[2]}</small>` : esc(fmtFine(t));
}
let tcShown = '';
function renderTimes() {
  if (document.activeElement !== $('#tcInput')) { const h = tcHtml(filmT(app.t)); if (h !== tcShown) { tcShown = h; $('#tc').innerHTML = h; } }
  $('#tcDur').textContent = fmt(app.outDur + app.endDur, 0);   // 076 含片尾卡那幾秒
  $('.tc-out').hidden = cutIndexAt(app.t, app.edit.cuts) < 0;
  renderNow();
}
function renderPlay() { const p = engine().playing || !!app.shuttle; const b = $('#btnPlay'); b.textContent = p ? '❚❚' : '▶'; b.setAttribute('aria-label', p ? '暫停' : '播放'); }
function renderStatus() {
  const { errors: es, warnings: ws } = currentIssues();
  const counts = groupIssues(es, ws).counts;
  const errs = counts.errors, warns = counts.author;   // ⚠＝要作者看的件數（同類合併）；給 AI 的細節不算
  $('#stIssues .e').textContent = `✖ ${errs}`; $('#stIssues .e').classList.toggle('has', !!errs);
  $('#stIssues .w').textContent = `⚠ ${warns}`; $('#stIssues .w').classList.toggle('has', !!warns);
  const vu = app.voiceUncovered.length;
  $('#stHint').textContent = app.checking ? '檢查中…（可以繼續改）' : vu ? `⚠ ${vu} 段只有聲音、沒被素材蓋住（主軌紅色斜線）` : '';
  const stNotes = [app.edit.cuts.length ? `剪掉 ${fmtSec(cutTotal(app.edit.cuts))}` : '', app.lead ? `含片頭封面 ${fmtSec(app.lead)}` : '', app.endDur ? `含片尾卡 ${fmtSec(app.endDur)}` : ''].filter(Boolean);
  $('#stOut').textContent = `完成影片 ${fmt(app.outDur + app.endDur, 0)}${stNotes.length ? `（${stNotes.join('、')}）` : ''}`;
  $('#stZoom').textContent = `時間軸一屏 ${fmtSpan(timeline.span())}　吸附${app.snapOn ? '開' : '關'}`;
  const s = app.selection;
  $('#stSel').textContent = s ? `已選：${selLabel(s)}` : '';
}
const fmtSpan = (sec) => (sec >= 90 ? `${Math.round(sec / 60)} 分鐘` : `${Math.round(sec)} 秒`);
function selLabel(s) {
  switch (s.kind) {
    case 'cue': return `字幕第 ${s.id} 句`;
    case 'item': case 'media': return s.id;
    case 'cut': return '剪掉的範圍';
    case 'piece': return '主軌片段';
    case 'range': return `範圍 ${fmtSec(app.sel.b - app.sel.a)}`;
    case 'join': return '剪接點';
    case 'gain': return '人聲範圍音量';
    case 'sfx': return `${s.id} 的音效`;
    case 'msfx': return '情緒點的音效';
    case 'usfx': return `自己加的音效「${soundZh(app.edit.sfx[s.id]?.sound)}」`;
    case 'gap': return '沒有字卡的講解';
    case 'cover': return '片頭封面';
    default: return '';
  }
}
function voicePeakMax() {
  if (app.peakMax != null && app.peakMaxVer === app.ver) return app.peakMax;
  const P = app.peaks;
  let m = -Infinity;
  if (P?.peaks?.length) {
    const sc = P.scale || 1000;
    for (let i = 0; i < P.peaks.length; i++) {
      const t = i / P.rate;
      if (!P.peaks[i] || cutIndexAt(t, app.edit.cuts) >= 0) continue;
      const db = 20 * Math.log10(P.peaks[i] / sc) + app.edit.volume.voice + gainAt(t, app.edit.gains);
      if (db > m) m = db;
    }
  }
  app.peakMax = Number.isFinite(m) ? m : null; app.peakMaxVer = app.ver;
  return app.peakMax;
}
const ICON_MUTE = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M2 6v4h2.5L8 13V3L4.5 6H2z"/><path stroke="currentColor" stroke-width="1.5" d="M10.5 6l3.5 4m0-4l-3.5 4" fill="none"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" d="M5 7V5a3 3 0 0 1 6 0v2"/><rect x="3.5" y="7" width="9" height="7" rx="1.5" fill="currentColor"/></svg>';
function renderHeads() {
  const el = $('#tlHeads');
  if (!el.dataset.built) {
    el.dataset.built = '1';
    el.innerHTML = (timeline.lanes || LANES).map(([k, h], i) => {
      const hh = h + 1;
      if (k === 'ov' || k === 'ruler') return `<div class="th" style="height:${hh}px" data-lane="${k}">${k === 'ruler' ? '<span class="nm"><small>時間</small></span>' : ''}</div>`;
      const vol = ['media', 'voice', 'sfx', 'bed'].includes(k);
      // 背景音樂（057）：數字＝plan.json 的 bed.volume（0＝曲庫檔原本的音量，−40＝靜音），一格 1 dB；其他軌是 edit.volume（−60＝靜音）
      const [lo, hi, st, tip] = k === 'bed' ? [...BED_VOL, 1, `背景音樂整首的音量（dB），0＝原本的音量，${BED_VOL[0]}＝靜音`] : [-60, 12, 0.5, `${TRACK_NAMES[k]}整條軌的音量（dB），−60＝靜音`];
      return `<div class="th" style="height:${hh}px" data-lane="${k}">
        <span class="nm">${TRACK_NAMES[k]}<small data-sub></small></span>
        ${k === 'voice' ? '<span class="warnico" data-clipwarn hidden data-tip="">!</span>' : ''}
        ${vol ? `<input class="db" type="number" step="${st}" min="${lo}" max="${hi}" data-db="${k}" aria-label="${TRACK_NAMES[k]}音量（dB）" data-tip="${tip}">
        <button class="mute" data-mute="${k}" aria-label="${TRACK_NAMES[k]}靜音" data-tip="靜音：這條軌整條不出聲，完成影片也一樣">${ICON_MUTE}</button>` : ''}
        ${k !== 'anim' ? `<button class="lock" data-lock="${k}" aria-label="鎖定${TRACK_NAMES[k]}軌" data-tip="鎖定：避免不小心拖到這條軌">${ICON_LOCK}</button>` : ''}
      </div>`;
    }).join('');
  }
  for (const k of ['media', 'voice', 'sfx', 'bed']) {
    const inp = el.querySelector(`[data-db="${k}"]`);
    if (!inp) continue;
    const none = k === 'bed' && !bedHasMusic(app.bedView);   // 沒有背景音樂：數字和靜音灰掉
    if (document.activeElement !== inp) inp.value = none ? '' : String(k === 'bed' ? app.bedVol : app.edit.volume[k]);
    inp.disabled = none; inp.placeholder = none ? '—' : '';
    const mb = el.querySelector(`[data-mute="${k}"]`);
    mb.classList.toggle('on', app.trackMuted(k)); mb.disabled = none;
  }
  for (const b of el.querySelectorAll('[data-lock]')) { const on = app.trackLocked(b.dataset.lock); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  for (const th of el.querySelectorAll('.th')) th.classList.toggle('sel', th.dataset.lane === app.selLane);
  const capSub = el.querySelector('[data-lane="cap"] [data-sub]');
  if (capSub) capSub.textContent = app.cues.length ? ` ${app.cues.length} 句` : '';
  const pk = voicePeakMax();
  const warn = el.querySelector('[data-clipwarn]');
  if (warn) { warn.hidden = !(pk != null && pk > 0); warn.dataset.tip = pk != null && pk > 0 ? `可能爆音：人聲最大峰值 ${fmtDb(r2(pk))}（超過 0 dB）→ 把人聲往下調，或用「人聲標準化」` : ''; }
}
function renderCapButtons() {
  const st = insertInfo('after'), b = $('#capAdd');
  b.classList.toggle('is-disabled', !st.ok);
  b.dataset.why = st.ok ? '' : st.why;
}
// 預覽框照畫布：比例（CSS 變數 --cw／--ch）、字幕圖層的位置、即時模擬的講者小視窗（直式是下半的講者面板）
function applyCanvas() {
  const c = app.canvas(), box = $('#stageBox');
  box.style.setProperty('--cw', String(c.W));
  box.style.setProperty('--ch', String(c.H));
  box.dataset.format = c.format;
  if (c.captionBottom != null) $('#simCaption').style.bottom = `${c.captionBottom}px`;
  if (Array.isArray(c.pip)) {
    const [x, y, w, h] = c.pip, pip = $('#simPip');
    Object.assign(pip.style, { left: `${(x / c.W) * 100}%`, top: `${(y / c.H) * 100}%`, width: `${(w / c.W) * 100}%`, height: `${(h / c.H) * 100}%` });
    if (pip.width !== w) pip.width = w;
    if (pip.height !== h) pip.height = h;
  }
  sim.fitCaps();
}
function renderOverlays() {
  const sb = app.plan0?.speakerBox, { W, H } = app.canvas();
  const ov = $('#ovSpeaker');
  if (Array.isArray(sb) && sb.length === 4) {
    const [x1, y1, x2, y2] = sb;
    Object.assign(ov.style, { left: `${(x1 / W) * 100}%`, top: `${(y1 / H) * 100}%`, width: `${((x2 - x1) / W) * 100}%`, height: `${((y2 - y1) / H) * 100}%` });
    $('#btnSpeaker').classList.remove('is-disabled');
  } else $('#btnSpeaker').classList.add('is-disabled');
  ov.hidden = !(app.showSpeaker && Array.isArray(sb));
  $('#ovSafe').hidden = !app.showSafe;
  $('#btnSafe').setAttribute('aria-pressed', String(!!app.showSafe));
  $('#btnSpeaker').setAttribute('aria-pressed', String(!!app.showSpeaker));
}
// 錯誤一則一則列；提醒照 issues.mjs 歸併成白話，給 AI 的收起來（原文可以整份複製）
const hideBtn = (raws) => `<button class="small chk-hide" data-chk-hide="${esc(JSON.stringify([...new Set(raws.map(hideKey))]))}" title="藏起來、不算進錯誤和提醒數；下面「已隱藏」可以還原">判斷錯了，隱藏</button>`;
function errorItem(s, { hide = false } = {}) {
  const id = issueId(s);
  const head = s.replace(/^\[[^\]]*\]\s*/, '');
  const j = head.indexOf('→');
  // 版面檢查（改字後量的）：問題寫白話（拿掉 CSS 選擇器），改法是寫給 AI 的，收起來
  const layout = /^版面/.test(head);
  const what = layout ? plainText(j >= 0 ? head.slice(0, j) : head).trim() : (j >= 0 ? head.slice(0, j) : head);
  const fix = j >= 0 ? head.slice(j + 1).trim() : '';
  const body = !fix ? esc(what) : layout ? `${esc(what)}<details class="chk-fix"><summary>給 AI 的改法</summary><span class="fix">${esc(fix)}</span></details>` : `${esc(what)}<span class="fix">→ ${esc(fix)}</span>`;
  return `<li class="err"${id ? ` data-id="${esc(id)}"` : ''}><span class="sym">✖</span>${id ? `<b class="chk-id">${esc(id)}</b> ` : ''}${body}${hide ? hideBtn([s]) : ''}</li>`;
}
function groupItem(g, { hide = false } = {}) {
  const many = g.ids.length > 1;
  const one = g.ids.length === 1 ? ` data-id="${esc(g.ids[0])}"` : '';
  const action = g.action === 'speaker' ? ' data-chk-act="speaker"' : '';
  const ids = many ? `<div class="chk-ids">${g.ids.slice(0, 80).map((id) => `<button class="chk-seg" data-seg="${esc(id)}">${esc(id)}</button>`).join('')}</div>` : '';
  // 字幕的問題：列出是哪幾句，點了跳過去（只有一句時整列都能點）
  const cue1 = g.cues?.length === 1 ? ` data-chk-cue="${g.cues[0]}"` : '';
  const cues = g.cues?.length ? `<div class="chk-ids">${g.cues.slice(0, 80).map((n) => `<button class="chk-seg" data-chk-cue="${n}">#${n}</button>`).join('')}</div>` : '';
  return `<li class="warn"${one}${action}${cue1}><span class="sym">⚠</span><b>${esc(g.title)}</b>${g.hint ? `<div class="chk-hint">${esc(g.hint)}</div>` : ''}${ids}${cues}${hide ? hideBtn(g.raw) : ''}</li>`;
}
function issueItems(errors = [], warnings = [], limit = 300, { hide = false } = {}) {
  const G = groupIssues(errors, warnings);
  const all = [...G.errors.map((s) => errorItem(s, { hide })), ...G.author.map((g) => groupItem(g, { hide }))];
  const ai = G.ai.length ? `<li class="chk-ai"><details><summary>給 AI 的細節（${G.counts.ai} 則）</summary><ul class="chk-ailist">${G.ai.map((g) => `<li><b>${esc(g.title)}</b>${g.ids.length ? `<span class="mute">　${esc(g.ids.slice(0, 8).join('、'))}${g.ids.length > 8 ? '…' : ''}</span>` : ''}</li>`).join('')}</ul><button class="small" data-chk-copy>複製原文給 AI</button></details></li>` : '';
  return all.slice(0, limit).join('') + (all.length > limit ? `<li>…還有 ${all.length - limit} 則</li>` : '') + ai;
}
// 作者按「判斷錯了，隱藏」的不算進錯誤、提醒數（hidden 另外列，可以還原）；存檔失敗的錯誤不能藏
function currentIssues() {
  const rep = app.report, au = app.saveErrors ? null : app.auditIssues;
  if (app.saveErrors) return { errors: app.saveErrors, warnings: [], hidden: [] };
  return splitHidden([...(au?.errors || []), ...(rep?.issues?.errors || [])], [...(au?.warnings || []), ...(rep?.issues?.warnings || [])], app.hiddenChecks);
}
function hiddenItems(hidden) {
  if (!hidden?.length) return '';
  const n = hidden.reduce((t, h) => t + h.n, 0);
  return `<li class="chk-hidden"><details><summary>已隱藏 ${n} 則（你判斷是錯的）</summary><ul class="chk-hiddenlist">${hidden.map((h) => `<li><span class="mute">${h.level === 'error' ? '✖' : '⚠'}</span> ${h.id ? `<b>${esc(h.id)}</b> ` : ''}${esc(h.text)}${h.n > 1 ? `<span class="mute">（同類 ${h.n} 則）</span>` : ''} <button class="small" data-chk-unhide="${esc(h.key)}">還原</button></li>`).join('')}</ul></details></li>`;
}
async function setHidden(keys, on) {
  const next = new Set(app.hiddenChecks);
  for (const k of keys) { if (on) next.add(k); else next.delete(k); }
  app.hiddenChecks = next;
  renderCheck();
  const r = await api('POST', '/api/check/hidden', { keys: [...next] });
  if (!r.ok) toast(`沒存到：${r.data?.message || '連不到剪輯台'}（重新整理後會再出現）`, 'warn', 5000);
  else toast(on ? '已隱藏，不算進錯誤數；在「已隱藏」裡可以還原' : '已還原', 'ok', 3000);
}
function renderCheck() {
  const rep = app.report;
  const sum = $('#checkSummary'), list = $('#checkList');
  const { errors, warnings, hidden } = currentIssues();
  const G = groupIssues(errors, warnings);
  // 給段落清單和時間軸用：只標作者要看的（給 AI 的細節不標）
  app.authorFlags = new Set([...G.errors.map(issueId).filter(Boolean), ...G.author.flatMap((g) => g.ids)]);
  if (app.saveErrors) sum.innerHTML = '<b class="err-ink">沒有存成功</b>：你的修改還留在頁面上，改好下面的問題就會自動存。';
  else if (!rep) sum.innerHTML = '<span class="mute">檢查中…</span>';
  else {
    const d = rep.data;
    const look = G.author.length ? `有 ${G.author.length} 件事可以看一下（不改也能輸出）。` : '沒有要你處理的事。';
    // 初剪還沒排段落：不寫「0 段」
    const facts = [(d.items || []).length ? `${d.items.length} 段` : '', Number.isFinite(d.outputDur) ? `完成影片 ${fmt(d.outputDur, 0)}` : ''].filter(Boolean).join('、');
    if (d) sum.innerHTML = errors.length ? `<b class="err-ink">${errors.length} 個錯誤</b>要先改好才能更新預覽；點一則跳到那一段。`
      : `<span class="ok-ink">✓ 可以輸出</span>${facts ? `：${facts}` : ''}。${look}`;
    else sum.innerHTML = `<b class="warn-ink">讀不到檢查報告</b>：${esc(rep.error || '')}${rep.log ? `<details><summary>訊息</summary><pre>${esc(rep.log)}</pre></details>` : ''}`;
  }
  // 剛在剪輯台改字的段：重新產生後量的版面（audit），放最前面
  const au0 = app.saveErrors ? null : app.auditIssues;
  const au = au0 && { ids: au0.ids, ...splitHidden(au0.errors, au0.warnings, app.hiddenChecks) };
  if (au && (au.errors.length || au.warnings.length)) {
    sum.innerHTML = `<b class="${au.errors.length ? 'err-ink' : 'warn-ink'}">剛改字的 ${esc(au.ids.join('、'))} 版面有 ${au.errors.length + au.warnings.length} 個問題</b>：改短一點或改回原本的字；要重新排版請寫進修改單給 AI。<br>${sum.innerHTML}`;
  }
  list.innerHTML = (issueItems(errors, warnings, 300, { hide: !app.saveErrors }) || (rep?.data ? '<li class="mute">沒有任何錯誤或提醒</li>' : '')) + hiddenItems(hidden);
  renderStatus();
  // 分頁上分清楚：✖＝要先改才能輸出，⚠＝看一下就好
  const tab = $('.side-tabs [data-side="issues"]');
  tab.textContent = errors.length ? `檢查 ✖${errors.length}` : G.author.length ? `檢查 ⚠${G.author.length}` : '檢查';
  timeline.invalidate();
}
function openIssues() { setSide('issues'); }
function renderMode() {
  const pv = app.server?.preview;
  const avail = !!pv?.player?.available, built = !!pv?.built;
  const pbtn = $('.seg [data-mode="player"]');
  pbtn.classList.toggle('is-disabled', !avail || !built);
  pbtn.dataset.tip = !avail ? `完成影片預覽不能用：${pv?.player?.reason || ''}（已退回快速試聽）` : !built ? '還沒有完成影片：先按「更新預覽」' : '看完整的成品：字卡、動畫、字幕、音效都有';
  for (const b of $$('.seg button')) { const on = b.dataset.mode === app.mode; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
  renderHeader();
}
// 預覽下面那一行（renderHeader 每次都重畫：058 改了聲音、改了瘦臉，這一行要跟著按鈕一起變，不能等存檔）
function renderModeNote() {
  const pv = app.server?.preview, note = $('#modeNote');
  const avail = !!pv?.player?.available, built = !!pv?.built;
  const fin = app.finalInfo;
  let html;
  if (roughStage()) html = '';   // 上面的提示已經講了
  else if (app.mode === 'player') {
    const live = player.live;
    const W = player.windows, w = player.win, wi = w ? W.indexOf(w) : -1;
    const part = wi >= 0 && W.length > 1 ? `<span class="mute" data-tip="長片的完成影片預覽一次只載入一段（以章為單位，最多 12 分鐘）；拖到別段、播到段尾會自動換下一段，也可以用左邊的章節選單跳">已載入 ${mmssOf(w.a)}–${mmssOf(w.b)}（${wi + 1}/${W.length}）</span> ` : '';
    html = part + (liveApplied() ? '已即時套用；輸出時會一起做進去'
      : pv?.stale || isDirty() ? `<span class="warn-ink">有新修改</span>，按「更新預覽」才看得到${live && !live.on ? `（不能即時套用：${esc(live.why)}）` : ''}${esc(lastBuildText())}`
        : fin?.exists && !fin.stale ? `已輸出過：<a href="#" data-play-final="1">播放完成影片</a>｜<a href="/watch">輸出預覽</a>` : '');
  } else {
    html = !avail ? '<span class="mute">找不到播放器，只能用快速試聽</span>'
      : !built ? `按「更新預覽」做一次，就看得到字卡和動畫${esc(lastBuildText())}` : '這裡沒有字卡和動畫，看完整畫面請切到完成影片預覽';
  }
  // 062：輸出過完成影片之後，把這集改過的地方整理給 AI（學你的習慣）
  if (!roughStage() && fin?.exists) html += `${html ? ' ' : ''}<button class="small ghost" data-learn data-tip="把這集你改過的地方（回饋、剪輯台手改、改版）整理成 work/feedback/learn.md，複製一行指令；貼給 AI，它會整理成以後每一集都照做的規則給你勾">整理這集的調整給 AI</button>`;
  if (app.server?.learnPage) html += ` <a class="small" href="/learn" data-tip="AI 整理好的學習清單：每條選「照做／不要／再想想」，按最下面「複製答案」貼回給 AI">打開學習清單</a>`;   // 091
  if (note.dataset.html !== html) { note.dataset.html = html; note.innerHTML = html; }
}
// 流程列要知道這一頁現在是字幕預覽，不是完成影片
function renderFlowHere() {
  const here = roughStage() ? 'rough' : '';
  if (document.body.dataset.flowHere !== here) { document.body.dataset.flowHere = here; window.dispatchEvent(new Event('flow-here')); }
  renderNext();
}
// 頂列常駐的下一步：看片、調整做完要去哪裡
let flowNow = null;
window.addEventListener('flow-state', (e) => { flowNow = e.detail; renderNext(); });
function renderNext() {
  const el = $('#next');
  if (!el || !app.server) return;
  const waitingFinal = flowNow?.stop?.startsWith('④'), waitingEditor = flowNow?.stop?.startsWith('⑤');
  const html = !app.server.plan.exists || app.server.plan.error ? ''
    : roughStage() ? '校完不用回報，<b>AI 會接著做</b>'
      : waitingFinal || (!waitingEditor && new URLSearchParams(location.search).get('view') === 'final') ? '沒問題按<b>輸出完成影片</b>；要改就寫修改單'
        : '調好後回對話說「<b>調好了</b>」';
  if (el.innerHTML !== html) { el.innerHTML = html; el.title = el.textContent; }
  el.hidden = !html;
}

// ---------- 字幕樣式（035；plan.json 第一層 "captionStyle"＝這一集，shared/setting.json 的 captions＝以後每集的預設；lib/caption-style.mjs）----------
// 一組設定管整支影片的每一則字幕。改了快速預覽、完成影片預覽馬上變（改字幕圖層的 data-cap 與 --cap-* 變數）；058 起不用「更新預覽」，輸出時一起做進去
// 上下位置（lift，px，往上為正）：在預覽畫面上直接拖字幕，或用滑桿；預設橫式、直式分開記（setting.json 的 captions.lift.landscape／portrait）
const normCap = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? sanitizeCaptionStyle(v).style ?? null : null);
const capSetting = () => app.server?.captionStyle?.setting ?? undefined;
const capFmt = () => (app.canvas().format === 'portrait' ? 'portrait' : 'landscape');
const capFmtZh = () => (capFmt() === 'portrait' ? '直式' : '橫式');
function capEff() { return resolveCaptionStyle({ plan: { captionStyle: app.cap ?? undefined }, settings: { captions: capSetting() }, format: capFmt() }).style; }
// 快速預覽（#simCapLayer）與完成影片預覽（preview.js 的 applyCaption）共用：root 的 data-cap、--cap-* 變數、字體的 @font-face
app.capPreview = () => { const st = capEff(); const c = app.canvas(); return { style: st, root: captionRootVars(st, c), face: captionFontFace(st, '/kit/fonts/', { bold: app.marks.length > 0 || liveWords().length > 0 }), geom: captionGeom(st, c) }; };
function applyCapPreview() {
  const L = $('#simCapLayer');
  if (!L) return;
  const p = app.capPreview();
  for (const k of CAP_VARS) L.style.removeProperty(k);
  if (p.root) { L.dataset.cap = p.root.look; for (const [k, v] of p.root.vars) L.style.setProperty(k, v); } else delete L.dataset.cap;
  let face = document.getElementById('capFace');
  if (!face) { face = document.createElement('style'); face.id = 'capFace'; document.head.appendChild(face); }
  if (face.textContent !== p.face) face.textContent = p.face;
  const cap = $('#simCaption');
  if (cap && app.canvas().captionBottom != null) cap.style.bottom = `${p.geom.bottom}px`;
  placeCapDrag(p.geom);
}
let capDefaultTimer = null;
function pushCapDefault() {
  clearTimeout(capDefaultTimer);
  if (!app.capDefault) return;
  capDefaultTimer = setTimeout(async () => {
    const r = await api('POST', '/api/caption-default', { style: capEff(), format: capFmt() });
    if (r.ok && r.data?.captionStyle) app.server.captionStyle = r.data.captionStyle;
    else toast(r.data?.message || '預設存不進 shared/setting.json', 'warn', 5000);
  }, 600);
}
function setCap(patch, opts = {}) {
  const r = sanitizeCaptionStyle({ ...capEff(), ...patch });
  if (!r.style) { toast(r.errors[0], 'warn', 5000); return; }
  for (const n of r.notes) toast(n, 'warn', 3500);
  if (mutate(() => { app.cap = r.style; }, { inspector: true, ...opts })) pushCapDefault();
  else renderInspector();
}
// 091 到字幕樣式：取消選取（屬性面板換成整支影片）、打開「字幕」那一區、捲到字幕樣式。字幕分頁的「字幕樣式」、選到字幕時屬性面板的「字幕樣式…」都走這裡
function showCapStyle() {
  app.folds.caps = true;
  app.select(null);
  setSide('insp');
  renderInspector();
  const sub = $('#capStyleSub');
  sub?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  sub?.closest('details')?.setAttribute('open', '');
}
function inspCapStyle() {
  const st = capEff(), c = app.canvas(), portrait = c.format === 'portrait', LL = CAP_LIFT[capFmt()];
  const font = CAP_FONTS[st.font];
  const looks = Object.entries(CAP_LOOKS).map(([k, v]) => `<button class="${st.look === k ? 'on' : ''}" data-act="capLook" data-v="${k}" aria-pressed="${st.look === k}" data-tip="${esc(v.note)}">${v.zh}</button>`).join('');
  const fonts = Object.entries(CAP_FONTS).map(([k, f]) => `<option value="${k}"${st.font === k ? ' selected' : ''}>${f.zh}</option>`).join('');
  const weights = Object.entries(CAP_WEIGHTS).map(([w, z]) => {
    const okW = font.weights.includes(Number(w));
    return `<button class="${st.weight === Number(w) ? 'on' : ''}${okW ? '' : ' is-disabled'}" data-act="capWeight" data-v="${w}" aria-pressed="${st.weight === Number(w)}" data-why="${okW ? '' : esc(`${font.zh}沒有「${z}」`)}" data-tip="${okW ? '' : esc(`${font.zh}沒有「${z}」`)}">${z}</button>`;
  }).join('');
  const from = app.cap ? '這一集' : capSetting() ? '預設（shared/setting.json）' : '原本的';
  return `<div class="ip-sub" id="capStyleSub">字幕樣式 <span class="dim">${from}</span></div>
    <div class="seg-btns cap-looks" role="group" aria-label="字幕樣式">${looks}</div>
    <div class="ip-row"><label>字體</label><select aria-label="字幕字體" data-f="capFont">${fonts}</select></div>
    ${sliderRow('大小', 'capSize', st.size, { min: CAP_SIZE.min, max: CAP_SIZE.max, step: 2, out: `${st.size} px`, def: CAP_SIZE.def, tip: `字級（px），預設 ${CAP_SIZE.def}${portrait ? `；直式最大 ${CAP_SIZE.portraitMax}（一則 10 字要放得下）` : ''}` })}
    <div class="ip-row"><label>粗細</label><div class="seg-btns cap-weights" role="group" aria-label="字幕粗細">${weights}</div></div>
    ${sliderRow('上下位置', 'capLift', st.lift, { min: LL.min, max: LL.max, step: 2, out: describeLift(st.lift), def: 0, tip: `往右＝往上。${capFmtZh()}可以 ${LL.min < 0 ? `往下 ${-LL.min}、` : ''}往上 ${LL.max} px；也可以在預覽畫面上直接拖字幕` })}
    <label class="ip-check"><input type="checkbox" data-f="capDefault"${app.capDefault ? ' checked' : ''}> 之後的影片也用這個（位置只記${capFmtZh()}）</label>
    <div class="ip-btns"><button class="small ghost" data-act="capLift0"${st.lift ? '' : ' disabled'} data-tip="上下位置回到原位（雙擊預覽畫面上的字幕也可以）">回到原位</button><button class="small ghost" data-act="capReset" data-tip="深底白字、思源黑體 76 px 一般、原位（照剪映量的）">回到原本的樣子</button></div>
    <p class="ip-note">整支影片的字幕一起變。字幕可以在預覽畫面上直接拖上下（方向鍵微調，Shift 一次 10 px）；橫式、直式的位置分開記。在完成影片預覽馬上看得到，輸出時會一起做進去。字體都是開源字體（SIL OFL），可以商用。</p>`;
}
// 預覽畫面上的字幕框（#capDrag）：滑過出現虛線框，拖上下＝改上下位置；放開才進復原清單、寫預設
function placeCapDrag(g) {
  const el = $('#capDrag');
  if (!el) return;
  const { H } = app.canvas(), LL = CAP_LIFT[capFmt()];
  el.style.top = `${((g.top - 12) / H) * 100}%`;
  el.style.height = `${((g.h + 24) / H) * 100}%`;
  const label = `字幕${describeLift(g.lift)}（${capFmtZh()}）`;
  el.firstElementChild.textContent = label;
  el.setAttribute('aria-valuemin', String(LL.min));
  el.setAttribute('aria-valuemax', String(LL.max));
  el.setAttribute('aria-valuenow', String(g.lift));
  el.setAttribute('aria-valuetext', label);
}
const capDrag = { start: null };
function capDragEnd(commit) {
  const d = capDrag.start;
  if (!d) return;
  capDrag.start = null;
  $('#capDrag').classList.remove('dragging');
  app.gestureEnd(commit);
  if (commit && capEff().lift !== d.lift) pushCapDefault();
}

// ---------- 重點字幕（038；plan.json 第一層 "captionMarks"：["#6", "#7@關鍵詞"]；kit/captions.css 的 .cg--em、em.cw）----------
// 指定的幾則字幕用重點樣式（主色底、粗體），其他照整支的字幕樣式。app.marks＝整則的句號（數字、由小到大）；增刪字幕時跟著句號走（subtitles.mjs remapMarks）。
// 091 只標幾個字（047 的 "#N@詞"）：app.words＝[{ n, word }]，那一則只有那幾個字是主色塊；增刪字幕時跟著那幾個字走（remapWordMark）。
//   同一則又標整則又標幾個字時整則為準（parseCaptionMarks）；這裡標幾個字時把那一則整則的取消，標整則時把那一則的字拿掉，兩種不會同時存在。
//   字被改掉、這一則找不到那幾個字的不顯示、存檔時拿掉（liveWords）；同一個詞出現兩次只標第一次（和 build 一樣）。
// 在哪裡切換：「字幕」分頁每一句右邊的「重點」、選到字幕時屬性面板的「重點字幕」、鍵盤 H（選到的那一句；沒選就是播放頭所在的那一句）。
//   正在改字（字幕分頁的改字框、屬性面板的「文字」、時間軸上雙擊改字）而且選了幾個字時，按「重點」或 ⌘B／Ctrl+B 只標那幾個字；
//   游標放在標過的字裡再按一次取消。沒選字照舊切換整則。
// 快速試聽、完成影片預覽馬上換（preview.js）；058 起不用「更新預覽」，輸出時一起做進去（上次 build 之後改過字的那幾則 applyMarks 不動，改字本身就要更新預覽）
const normMarks = (v, cues) => { const have = new Set((cues || []).map((c) => c.n)); return parseCaptionMarks(v).marks.filter((n) => have.has(n)); };
const normWords = (v, cues) => { const have = new Set((cues || []).map((c) => c.n)); return parseCaptionMarks(v).words.filter((w) => have.has(w.n)); };
const remapWords = (words, op, cues) => { if (!words.length) return words; const next = words.map((w) => remapWordMark(w, op, cues)).filter(Boolean); return same(next, words) ? words : next; };
// 字幕分頁、時間軸每一句都會問：照 words、cues、marks 這三份（換了就是新的陣列）記住上一次的結果
let liveCache = null;
const liveWords = () => {
  const k = liveCache;
  if (k && k.words === app.words && k.cues === app.cues && k.marks === app.marks) return k.v;
  const text = new Map(app.cues.map((c) => [c.n, c.text]));
  const v = app.words.filter((w) => !app.marks.includes(w.n) && text.get(w.n)?.includes(w.word));
  liveCache = { words: app.words, cues: app.cues, marks: app.marks, v, by: null };
  return v;
};
const wordsByCue = () => { const v = liveWords(); if (!liveCache.by) { liveCache.by = new Map(); for (const w of v) liveCache.by.set(w.n, [...(liveCache.by.get(w.n) || []), w.word]); } return liveCache.by; };
const marksChanged = () => !same(app.marks, app.savedMarks) || !same(app.words, app.savedWords) || (app.srtOps.length > 0 && (app.marks.length + app.savedMarks.length + app.words.length + app.savedWords.length) > 0);
app.isMark = (n) => app.marks.includes(n);
app.wordsOf = (n) => wordsByCue().get(n) || [];
app.hasWords = (n) => app.wordsOf(n).length > 0;
app.markKey = () => `${app.marks.join(',')}|${app.words.map((w) => `${w.n}@${w.word}`).join('\u0001')}|${app.cues.length}`;
const markedCount = () => new Set([...app.marks, ...liveWords().map((w) => w.n)]).size;
const markSummary = () => { const w = liveWords(); return [app.marks.length ? `整則 ${app.marks.length} 則（${app.marks.slice(0, 8).map((n) => `#${n}`).join('、')}${app.marks.length > 8 ? '…' : ''}）` : '', w.length ? `只標幾個字 ${new Set(w.map((x) => x.n)).size} 則（${w.slice(0, 6).map((x) => `#${x.n}「${x.word}」`).join('、')}${w.length > 6 ? '…' : ''}）` : ''].filter(Boolean).join('；'); };
// 屬性面板（選到字幕）的重點字幕那一區：在「文字」裡選字標重點時面板不整份重畫（游標會跑掉），syncMarkRows 只換這一區
const capMarkHtml = (c) => `<div class="ip-btns"><button class="small toggle" data-act="capMark" aria-pressed="${app.isMark(c.n)}" data-tip="這一則改用主色底的重點樣式，其他字幕不變；再按一次取消。分割後兩半都是重點，合併後也是。只要標幾個字：在上面的「文字」選那幾個字再按這裡（或 ${EMPH_KEY}）">重點字幕（H）</button><span class="dim">${app.isMark(c.n) ? '這一則用重點樣式' : app.hasWords(c.n) ? '這一則只標幾個字' : `整支 ${markedCount()} 則重點`}</span></div>
    ${app.hasWords(c.n) ? `<div class="ip-row"><span class="k">標了</span><span class="v chips">${app.wordsOf(c.n).map((w) => `<span class="chip-t">${esc(w)} <button type="button" class="small ghost" data-act="capWordDel" data-n="${c.n}" data-w="${esc(w)}" aria-label="取消「${esc(w)}」的重點" data-tip="取消這幾個字的重點">×</button></span>`).join('')}</span></div>` : ''}`;
const cueHtml = (c) => markWords(c.text, app.wordsOf(c.n));   // 字幕分頁那一句：標過的字是主色塊（HTML 跳脫過）
// 正在改字的那個框：{ el, n, a, b }（字幕分頁的改字框、屬性面板的「文字」、時間軸上雙擊改字）；沒在改字就是 null
function captionSel(el = document.activeElement) {
  if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName)) return null;
  const n = el.matches('.cue-edit') ? Number(el.closest('[data-cue]')?.dataset.cue) : el.id === 'capText' || (el.id === 'capEditor' && !el.hidden) ? Number(el.dataset.n) : NaN;
  if (!app.cues.some((c) => c.n === n)) return null;
  return { el, n, a: el.selectionStart ?? 0, b: el.selectionEnd ?? 0 };
}
// 選了幾個字：標成重點（再選同樣的字或游標放在標過的字裡：取消）。回傳 true＝處理掉了；false＝沒選字、游標也不在標過的字裡（照舊切換整則）
function toggleWordFromSel(s) {
  const c = app.cues.find((q) => q.n === s.n), v = s.el.value;
  const mine = app.words.filter((w) => w.n === s.n).map((w) => ({ w, at: v.indexOf(w.word) })).filter((x) => x.at >= 0);
  const hit = mine.find((x) => (s.a === s.b ? s.a >= x.at && s.a <= x.at + x.w.word.length : s.a >= x.at && s.b <= x.at + x.w.word.length));
  if (hit) {
    if (!mutate(() => { app.words = app.words.filter((w) => w !== hit.w); }, { inspector: true })) return true;
    syncMarkRows();
    toast(`第 ${s.n} 句「${hit.w.word}」取消重點`, 'ok', 1800);
    return true;
  }
  if (s.a === s.b) return false;
  const raw = v.slice(s.a, s.b), word = raw.trim();
  if (!word) return false;
  if (!c.text.includes(word)) { toast('這幾個字還沒存進字幕（時間軸上改字要先按 Enter），存好再選字標重點', 'warn', 4500); return true; }
  const first = c.text.indexOf(word), at = s.a + raw.indexOf(word);
  const whole = app.isMark(s.n);
  if (!mutate(() => {
    app.marks = app.marks.filter((x) => x !== s.n);
    app.words = [...app.words, { n: s.n, word }].sort((x, y) => x.n - y.n);
  }, { inspector: true })) return true;
  syncMarkRows();
  const note = v === c.text && first !== at ? '（這句裡「' + word + '」出現不只一次，只標第一次）' : '';
  toast(`第 ${s.n} 句只標「${word}」${whole ? '，整則的重點改成只標這幾個字' : ''}${note}`, 'ok', note ? 4500 : 2200);
  return true;
}
function toggleMark(n) {
  const s = captionSel();
  if (s && (n == null || s.n === n) && toggleWordFromSel(s)) return true;
  n ??= (selectedCue() || app.captionAt(app.t))?.n;
  if (!app.cues.some((c) => c.n === n)) { toast('先點一句字幕（或把播放頭移到那一句），再按「重點」', 'warn', 3500); return false; }
  const on = !app.isMark(n), had = app.wordsOf(n).length;
  if (!mutate(() => {
    app.marks = on ? [...app.marks, n].sort((a, b) => a - b) : app.marks.filter((x) => x !== n);
    if (on) app.words = app.words.filter((w) => w.n !== n);   // 整則為準：那一則只標幾個字的拿掉
  }, { inspector: true })) return false;
  syncMarkRows();
  toast(on ? `第 ${n} 句標成重點字幕${had ? '（整則，原本只標幾個字的拿掉）' : ''}（共 ${markedCount()} 則）` : `第 ${n} 句取消重點（剩 ${markedCount()} 則）`, 'ok', 1800);
  return true;
}
// 屬性面板「這一則標了」的 ×：拿掉那幾個字
function dropWord(n, word) {
  if (!mutate(() => { app.words = app.words.filter((w) => !(w.n === n && w.word === word)); }, { inspector: true })) return;
  syncMarkRows();
  toast(`第 ${n} 句「${word}」取消重點`, 'ok', 1800);
}
// 改字框裡 ⌘B／Ctrl+B：只標選到的那幾個字（沒選字、游標也不在標過的字裡就提示，不切換整則）
function capWordKey(e) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'b') return false;
  const s = captionSel(e.target);
  if (!s) return false;
  e.preventDefault(); e.stopPropagation();
  if (!toggleWordFromSel(s)) toast('先選要標成重點的字（已經標過的，游標放進去再按一次取消）', 'warn', 3500);
  return true;
}
// 字幕分頁正在改字時整份不重畫（游標會跑掉）：每一句的開關、標過的字和上面的「重點 N 則」直接在原地換
let marksOnly = false;   // 字幕分頁只看重點字幕（整則的和只標幾個字的）
function syncMarkRows() {
  for (const row of $$('#cueList [data-cue]')) {
    const n = Number(row.dataset.cue), on = app.isMark(n), w = app.hasWords(n);
    row.classList.toggle('em', on);
    row.classList.toggle('emw', w);
    row.querySelector('[data-mark]')?.setAttribute('aria-pressed', String(on || w));
    // 093 補錄的開關也原地換（改字時整份不重畫，不換的話要離開輸入框才看得到）
    const rt = row.querySelector('[data-retake]'), rtOn = retakeMarked.has(n), rtLabel = rtOn ? '🔖 補錄' : '補錄';
    if (rt) { rt.setAttribute('aria-pressed', String(rtOn)); if (rt.textContent !== rtLabel) rt.textContent = rtLabel; }
    const x = row.querySelector('.x'), c = app.cues.find((q) => q.n === n);
    if (x && c) { const h = cueHtml(c); if (x.innerHTML !== h) x.innerHTML = h; }
  }
  const box = $('#capMarkBox'), sc = selectedCue();
  if (box && sc) { const h = capMarkHtml(sc); if (box.innerHTML !== h) box.innerHTML = h; }
  const b = $('#cueMarksOnly');
  b.textContent = `重點 ${markedCount()} 則`;
  b.setAttribute('aria-pressed', String(marksOnly));
}

// ---------- 背景音樂（057；plan.json 第一層 bed.volume，−40～+6 dB，一格 1 dB，0＝曲庫檔原本的音量、−40＝靜音，規則和 build.mjs --set bed.volume 一樣）----------
// 時間軸「背景音樂」軌的軌頭（數字、🔇、🔒）和這個滑桿是同一個值
// 快速試聽拖的時候馬上跟著變（preview.js 播上一次 build 混好的 wav，只補差的 dB）；完成影片預覽也一樣馬上變（058：改播放器裡 bgm-bed 的 data-volume），輸出時重混。
// 點時間軸的「背景音樂」軌：右側跳到「整支 → 聲音」，這一列亮起來
function normBedVol(bed) { return isObj(bed) && Number.isFinite(bed.volume) ? clamp(bed.volume, ...BED_VOL) : 0; }
function bedSlider() {
  const on = bedHasMusic(app.bedView), v = app.bedVol;
  const tip = on ? `「${app.bedView.music}」整首一起調；0＝原本的音量，${BED_VOL[0]}＝靜音。快速試聽、完成影片預覽都馬上聽得到` : '這一集沒有背景音樂';
  return sliderRow('背景音樂', 'bedVol', v, { min: BED_VOL[0], max: BED_VOL[1], step: 1, out: on ? fmtDb(v) : '—', tip, cls: `${on ? '' : 'off'}${on && app.selLane === 'bed' ? ' hot' : ''}`.trim(), off: !on })
    + (on ? '' : '<p class="ip-note bed-none">這一集沒有背景音樂</p>');
}
function revealBedSlider() {
  app.folds.sound = true;
  setSide('insp');
  if (app.selection || !$('#inspBody [data-f="bedVol"]')) app.select(null, { lane: 'bed' });
  const row = $('#inspBody [data-f="bedVol"]')?.closest('.ip-slider');
  if (!row) return;
  const fold = row.closest('details');
  if (fold) fold.open = true;
  row.scrollIntoView({ block: 'center' });
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
}
function bedTip() {
  const B = app.bedView;
  if (!B || B.kind === 'none') return '沒有背景音樂\n要配：跟 AI 說「生成配樂」或「用我自己的音樂」';
  if (B.kind === 'off') return '這一集設定成不配背景音樂';
  if (B.kind !== 'on') return `背景音樂「${B.music}」\n${B.kind === 'short' ? '影片太短，沒有鋪' : '位置等檢查報告出來才畫得出來'}\n點一下調音量`;
  const vol = app.trackMuted('bed') ? '　靜音（完成影片不放）' : app.bedVol ? `　${fmtDb(app.bedVol)}` : '　0 dB（原本的音量）';
  return `背景音樂「${B.music}」${vol}　${fmtAt(B.start, 0)} – ${fmtAt(B.end, 0)}\n淡入 ${B.fadeIn} 秒、淡出 ${B.fadeOut} 秒${B.ducked ? '；講話時壓低（暗的地方）' : '；這一集有剪段，整段固定音量'}\n點一下調音量（右邊「整支 → 聲音」）`;
}

// 126 片頭封面的屬性：停幾秒、要不要漸隱（存進這一集 plan.json 的 edit.cover）。封面那幾秒沒有聲音，走完影片和聲音才開始，後面的時間都跟著移
function inspCover() {
  const c = app.edit.cover;
  if (!c) return '<section class="ip-sec"><p class="ip-note">這一集沒有片頭封面。要放的話到「做封面」那一頁上傳一張圖。</p></section>';
  const stale = app.server?.preview?.built && !same(c, app.savedEdit.cover) ? '<p class="ip-note">完成影片預覽要按「更新預覽」才會換成新的秒數；「快速試聽」已經是新的。</p>' : '';
  return `<section class="ip-sec"><h3>片頭封面</h3>
    ${sliderRow('停幾秒', 'coverHold', c.hold, { min: COVER.holdRange[0], max: COVER.holdRange[1], step: 0.1, out: coverOut(c.hold), def: COVER.hold, tip: '封面完整顯示幾秒（這幾秒沒有聲音）' })}
    <label class="ip-check"><input type="checkbox" data-f="coverFadeOn"${c.fade > 0 ? ' checked' : ''}> 漸隱露出影片</label>
    ${c.fade > 0 ? sliderRow('漸隱幾秒', 'coverFade', c.fade, { min: 0.1, max: COVER.fadeRange[1], step: 0.1, out: coverOut(c.fade), def: COVER.fade, tip: '封面用幾秒慢慢變透明，露出影片的第一個畫面' }) : ''}
    <p class="ip-note" data-out="coverLen">${coverLen()}</p>${stale}
    <div class="ip-btns"><button class="small" data-act="coverPlay">從封面開始播</button><button class="small ghost" data-act="coverPage">換一張封面</button></div>
  </section>`;
}
const coverOut = (v) => `${v.toFixed(1)} 秒`;
const coverLen = () => `影片和聲音從 ${fmt(app.lead, 1)} 開始；字幕、動畫、章節的時間都跟著移，不用自己調。`;
const setCover = (patch, opts) => mutate(() => { app.edit.cover = coverOf({ ...app.edit.cover, ...patch }); }, opts);

// 077 片尾卡的屬性：金句的文字動畫用下拉選單選（常見的幾種；選了存進這一集 plan.json 的 ending.motion，快速試聽馬上照新的示意，完成影片預覽要更新預覽）。
// 082 金句的字（文字框）、字級（滑桿）、位置（在預覽畫面上拖）：存進 ending.quote／size／x／y。位置、字級兩種預覽都馬上看得到；改字快速試聽馬上照新的字，
// 完成影片預覽先換成整段字，文字動畫要更新預覽才照新的字排。圖、秒數在這裡只能看
function inspEnding() {
  const E = app.endView;
  if (!E) return '<section class="ip-sec"><p class="ip-note">這一集沒有片尾卡。</p></section>';
  const dflt = endMotionDefault(), built = app.server?.end?.motionBuilt, lines = endLines(), b = endBox(), gap = quoteGap(app.endText.gap), ls = quoteLineSpacing(app.endText.lineSpacing);
  const opts = endMotions().map((m) => `<option value="${esc(m.id)}"${m.id === app.endMotion ? ' selected' : ''}>${esc(m.zh)}${m.id === dflt ? '（預設）' : ''}</option>`).join('');
  const now = endMotions().find((m) => m.id === app.endMotion);
  const stale = lines.length && built && built !== app.endMotion ? `<p class="ip-note">完成影片預覽裡還是「${esc(endMotionZh(built))}」：按「更新預覽」才會換；「快速試聽」已經是新的。</p>` : '';
  const builtLines = app.server?.end?.ending?.quote || [];
  const textStale = app.server?.preview?.built && lines.length && !same(lines, builtLines) ? '<p class="ip-note">完成影片預覽先放整段新的字；要照新的字跑文字動畫，按「更新預覽」。</p>' : '';
  const moved = ['x', 'y', 'size', 'w'].some((k) => k in app.endText);
  return `<section class="ip-sec"><h3>片尾金句</h3>
    <textarea class="ip-text end-quote-text" rows="3" aria-label="片尾金句的字" data-f="endQuote" placeholder="清空＝這一集不放金句">${esc(endQuoteText())}</textarea>
    <p class="ip-note">按 Enter 換一段（段與段之間的距離用下面的「段落間距」調），標點照留；一段太長照框寬自動換行。清空＝這一集不放金句，只有圖。</p>${textStale}
    ${lines.length ? `<div class="ip-row"><label>文字動畫</label><select aria-label="片尾金句的文字動畫" data-f="endMotion">${opts}</select></div>
    <p class="ip-note">${esc(now?.tip || '')}</p>${stale}
    ${sliderRow('字號', 'endSize', b.size, { min: QUOTE_SIZE.min, max: QUOTE_SIZE.max, step: 2, out: endSizeOut(b), def: QUOTE.size, tip: `剪映的字號（括號裡是畫面上的 px），你的剪映設定是 7（48 px）；框寬、行距跟著等比例變。也可以在預覽畫面上拖金句框的右下角` })}
    ${sliderRow('固定寬度', 'endW', b.width, { min: b.size * 2, max: Math.max(b.size * 2, app.canvas().W - b.left), step: 2, out: endWOut(b), def: quoteDefaultWidth(b.size), tip: '剪映的固定寬度（括號裡是 px），你的剪映設定是 290（580 px）；一段太長照這個寬自動換行。也可以在預覽畫面上拖金句框的右邊' })}
    ${sliderRow('行間距', 'endLs', ls, { min: QUOTE_LS.min, max: QUOTE_LS.max, step: 0.01, out: endLsOut(ls, b), def: QUOTE.lineSpacing, tip: '剪映的行間距（括號裡是行高 px），你的剪映設定是 0.07（73 px）：一段換行之後，行與行之間的距離' })}
    ${sliderRow('段落間距', 'endGap', gap, { min: QUOTE_GAP.min, max: QUOTE_GAP.max, step: 0.05, out: endGapOut(gap, b), def: QUOTE.gap, tip: '段與段之間空幾行（剪映裡你是空一行＝1）' })}
    <div class="ip-row"><label>位置</label><span class="ip-val" data-out="endPos">左 ${b.left}・上 ${b.top}</span></div>
    <div class="ip-btns"><button class="small ghost" data-act="endBox0"${moved ? '' : ' disabled'} data-tip="位置、字級、框寬回到原本的（書封右邊、48 px、580 px）；雙擊預覽畫面上的金句框也可以">回到原本的位置和大小</button></div>
    <p class="ip-note">播放頭在片尾卡時，預覽畫面上的金句有虛線框：拖框移動，拖右邊改框寬，拖右下角放大縮小，方向鍵微調（Shift 一次 10 px）。位置、大小、框寬、段落間距在完成影片預覽馬上看得到。</p>` : ''}
  </section>
  <section class="ip-sec"><p class="ip-note">片尾卡接在影片講完之後，圖和秒數在這裡不能改：要換請跟 AI 說（例：「片尾換這張圖」「這集不要片尾」）。每一集都用同一種文字動畫，也跟 AI 說。</p></section>`;
}

// 082 金句框的位置、字級：框不出畫面；和預設一樣的鍵拿掉（plan.json 不寫）
function endBoxPatch(patch) {
  const q = endParse(), b = quoteBox(app.endText, q), o = { ...app.endText };
  const p = clampQuotePos({ x: b.left, y: b.top, size: b.size, ...('w' in o ? { w: b.width } : {}), ...patch }, app.canvas(), q);
  const def = quoteBox({});
  for (const [k, d] of [['x', def.left], ['y', def.top], ['size', def.size]]) { if (p[k] === d) delete o[k]; else o[k] = p[k]; }
  if ('w' in p) { if (p.w === quoteDefaultWidth(p.size)) delete o.w; else o.w = p.w; }   // 框寬：和這個字級的預設寬一樣不寫
  if ('gap' in patch) { if (quoteGap(patch.gap) === QUOTE.gap) delete o.gap; else o.gap = quoteGap(patch.gap); }   // 段落間距：和預設一樣不寫
  if ('lineSpacing' in patch) { const v = quoteLineSpacing(patch.lineSpacing); if (v === QUOTE.lineSpacing) delete o.lineSpacing; else o.lineSpacing = v; }   // 行間距：和剪映的設定一樣不寫
  return o;
}
const setEndBox = (patch, opts = {}) => mutate(() => { app.endText = endBoxPatch(patch); }, opts);
function endBox0() { mutate(() => { const o = { ...app.endText }; delete o.x; delete o.y; delete o.size; delete o.w; app.endText = o; }, { inspector: true }); }
const endGapOut = (g, b) => `${g} 行（${b.gap} px）`;
// 剪映的單位（ending-layout.mjs JY）：字號、固定寬度、行間距；括號裡是畫面上的 px
const endSizeOut = (b) => `${jySize(b.size)}（${b.size} px）`;
const endWOut = (b) => `${jyWidth(b.width)}（${b.width} px）`;
const endLsOut = (v, b) => `${v.toFixed(2)}（${b.line} px）`;
// 拖框、改字級時順便更新屬性面板上的數字（不重畫整個面板，拖的時候滑桿才不會被換掉）
function endOuts() {
  const b = endBox(), set = (k, t) => { const o = $(`#inspBody [data-out="${k}"]`); if (o) o.textContent = t; };
  set('endPos', `左 ${b.left}・上 ${b.top}`); set('endSize', endSizeOut(b)); set('endW', endWOut(b));
  set('endLs', endLsOut(quoteLineSpacing(app.endText.lineSpacing), b)); set('endGap', endGapOut(quoteGap(app.endText.gap), b));
}
// 預覽畫面上的金句框（#endDrag）：播放頭在片尾卡、有金句時出現；框住整段打完的範圍（停在打字打到一半也一樣大）
function placeEndDrag() {
  const el = $('#endDrag');
  if (!el) return;
  const lines = endLines(), on = !!app.endView && app.endDur > 0 && app.t > app.dur + 1e-3 && lines.length > 0 && app.server?.canvas?.format !== 'portrait';
  if (el.hidden === on) el.hidden = !on;
  if (!on) return;
  const { W, H } = app.canvas(), b = endBox(), h = Math.max(b.line, quoteHeight(lines, b));
  const key = `${b.left},${b.top},${b.width},${b.size},${h},${W},${H}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  Object.assign(el.style, { left: `${(b.left / W) * 100}%`, top: `${(b.top / H) * 100}%`, width: `${(b.width / W) * 100}%`, height: `${(h / H) * 100}%` });
  el.firstElementChild.textContent = `片尾金句　左 ${b.left}・上 ${b.top}・字 ${b.size}・寬 ${b.width}`;
  endOuts();
}

// 076 片尾配樂、片尾卡的提示（滑上去、點一下都是這幾行）：在哪裡、多長、怎麼改
function outroTip() {
  const O = app.outroView;
  if (!O) return '沒有片尾配樂';
  const len = O.outEnd - O.outStart;
  let card = Math.max(0, Math.min(app.endDur, O.outEnd - app.outDur));   // 有幾秒落在片尾卡（影片長度取到格，差不到 0.1 秒就當整張片尾卡）
  if (app.endDur - card < 0.1) card = app.endDur;
  const rel = O.relDb == null ? '' : `，設定上比人聲${O.relDb < 0 ? '小' : '大'} ${Math.abs(O.relDb).toFixed(1)} dB`;
  return `片尾配樂「${O.music}」　${fmt(O.outStart, 0)} 起播 ${fmtSec(len)}${card > 0.05 ? `（最後 ${fmtSec(Math.min(card, len))}在片尾卡）` : ''}\n淡入 ${O.fadeIn} 秒、淡出 ${O.fadeOut} 秒${rel}${O.auto ? '；沒指定起播句，只播片尾最後 30 秒' : ''}\n要換曲子、改從哪一句起播、調音量：跟 AI 說（例：「片尾配樂從 #457 起播」「這集片尾不要配樂」）`;
}
function endingTip() {
  const E = app.endView;
  if (!E) return '沒有片尾卡';
  return `片尾卡 ${fmtSec(E.dur)}：影片講完後接黑底的圖${app.endQuoteShown() ? `＋片尾金句「${app.endQuoteShown()}」` : ''}\n這幾秒不在錄影裡，只能看、不能剪；「完成影片預覽」會播出來，「快速試聽」放示意\n金句的字、字級、文字動畫：點片尾卡在右邊「屬性」改；位置：播放頭停在片尾卡，在預覽畫面上拖金句\n要換圖、這一集不要片尾：跟 AI 說（例：「片尾換這張圖」「這集不要片尾」）`;
}

// ---------- 主題（亮／暗；plan.json 第一層 "theme"，specs/010-motion-v2/design-system.md §10）----------
// 不寫＝亮色。完成影片預覽在切換時直接改播放器 iframe 的 <html data-theme>（build 也是寫在主合成的 <html>），不用重新產生就看得到配色
// （只有卡片的顏色：背景圖 bg-*-dark.jpg 是 build 寫在 index.html 的 CSS，要更新預覽才會換，所以 058 主題改了「更新預覽」照樣發光）
const normTheme = (v) => (v === 'dark' ? 'dark' : 'light');
// 077 片尾金句的文字動畫：這一集 plan.json 的 ending.motion；沒寫（或不認得）＝工作區預設（/api/state 的 end.motionDefault，沒設定＝打字機）
const endMotions = () => app.server?.end?.motions || [];
const endMotionDefault = () => app.server?.end?.motionDefault || 'type';
const normEndMotion = (plan) => { const v = plan?.ending && typeof plan.ending === 'object' ? plan.ending.motion : undefined; return endMotions().some((m) => m.id === v) ? v : endMotionDefault(); };
const endMotionZh = (id) => endMotions().find((m) => m.id === id)?.zh || id;
// 082 這一集 plan.json 的 ending.quote／x／y／size／w／lineSpacing／gap（只留寫了的鍵；quote 寫 null＝不放）
function normEndText(plan) {
  const e = plan?.ending && typeof plan.ending === 'object' ? plan.ending : {}, o = {};
  if (typeof e.quote === 'string' || e.quote === null) o.quote = e.quote;
  for (const k of ['x', 'y', 'size', 'w', 'lineSpacing', 'gap']) if (Number.isFinite(e[k])) o[k] = e[k];
  return o;
}
// 存檔送的 ending：只送改過的（null＝拿掉回到預設；quote 空白伺服器存成 null＝不放）
function endingForSave() {
  const o = {}, a = app.endText, b = app.savedEndText;
  if (app.endMotion !== app.savedEndMotion) o.motion = app.endMotion;
  if ('quote' in a && a.quote !== b.quote) o.quote = a.quote;
  for (const k of ['x', 'y', 'size', 'w', 'lineSpacing', 'gap']) if (a[k] !== b[k]) o[k] = a[k] ?? null;
  return Object.keys(o).length ? o : null;
}
function inspTheme() {
  // 用屬性面板的 .seg-btns（不能用 .seg：預覽模式切換會把所有 .seg button 的 on 重設）
  const b = (v, label, tip) => `<button class="${app.theme === v ? 'on' : ''}" data-act="theme" data-v="${v}" aria-pressed="${app.theme === v}" data-tip="${esc(tip)}">${label}</button>`;
  return `<div class="seg-btns theme-seg" role="group" aria-label="主題">${b('light', '亮', '米白底、白卡（預設）')}${b('dark', '暗', '石墨黑底、玻璃卡')}</div>
    <p class="ip-note">字卡和全畫面動畫的配色。卡片的顏色在完成影片預覽馬上看得到；背景圖要按「更新預覽」才會換。</p>`;
}

// ---------- 講者（調光、瘦臉、美顏、瘦小腹；contracts/look.md §7、§9）----------
const lookKit = () => ({ beauty: 0, belly: 0, ...(app.server?.look?.kit || { color: 0.8, slim: 0.6 }) });
const LOOK_ON = { color: 0.8, slim: 0.6, beauty: 0.5, belly: 0.5 };   // 「打開」時沒有上一次的值、kit 也是 0 → 用這個
// plan.json 的 look → 剪輯的值（null＝沒寫，用 kit 預設；false＝兩個都 0）
function normLook(v) {
  if (v === undefined || v === null) return null;
  if (v === false) return { color: 0, slim: 0, beauty: 0, belly: 0 };
  if (!isObj(v)) return null;
  const k = lookKit();
  return { color: Number.isFinite(v.color) ? v.color : k.color, slim: Number.isFinite(v.slim) ? v.slim : k.slim, beauty: Number.isFinite(v.beauty) ? v.beauty : (k.beauty || 0), belly: Number.isFinite(v.belly) ? v.belly : (k.belly || 0) };
}
const lookEff = () => app.look || { ...lookKit() };
const lookOut = (k, v) => (v > 0 ? Number(v).toFixed(2) : '關');
function updateLookCss() { app.lookCss = lookCss(lookEff().color, app.server?.look?.baked?.color ?? 0); }
let faceTimer = null;
// 前／後對照圖：面板重畫時先放上一次拿到的圖（格子固定大小、不會先縮再撐開），新圖到了再換
const faceShown = { before: { url: '', src: '' }, after: { url: '', src: '' }, bodyBefore: { url: '', src: '' }, bodyAfter: { url: '', src: '' } };   // body＊＝瘦小腹的軀幹對照
const faceSrc = (k) => (faceShown[k].src ? ` src="${faceShown[k].src}"` : '');
function refreshFaces(delay = 300) {
  clearTimeout(faceTimer);
  faceTimer = setTimeout(() => {
    // 兩組對照：#lookFaces（臉：瘦臉、美顏）、#lookBody（軀幹：瘦小腹）；面板沒畫出來的那一組就沒有 img
    const imgs = [...document.querySelectorAll('#lookFaces img, #lookBody img')];
    if (!imgs.length || app.selection) return;
    const t = r3(app.t), e = lookEff(), s = r2(e.slim), bt = r2(e.beauty || 0), bl = r2(e.belly || 0);
    for (const img of imgs) {
      const k = img.dataset.k, after = k === 'after', boxId = img.closest('.look-faces').id;
      const url = k === 'bodyBefore' ? `/api/look/body?t=${t}&belly=0` : k === 'bodyAfter' ? `/api/look/body?t=${t}&belly=${bl}`
        : `/api/look/face?t=${t}&slim=${after ? s : 0}${after && bt > 0 ? `&beauty=${bt}` : ''}`;
      if (faceShown[k].url === url) continue;
      faceShown[k].url = url;
      // 格子一直在（固定大小）；新圖到了才換掉舊圖；這一格沒有臉就印一行原因、留著舊圖
      fetch(url).then(async (r) => {
        if (faceShown[k].url !== url) return;   // 已經有更新的請求
        if (r.ok) {
          const u = URL.createObjectURL(await r.blob());
          if (faceShown[k].src) URL.revokeObjectURL(faceShown[k].src);
          faceShown[k].src = u;
          const cur = document.getElementById(boxId);
          const el = cur?.querySelector(`img[data-k="${k}"]`);
          if (el) el.src = u;
          const msg = cur?.querySelector('.look-msg');
          if (msg) msg.textContent = '';
        } else { const j = await r.json().catch(() => ({})); const msg = document.getElementById(boxId)?.querySelector('.look-msg'); if (msg) msg.textContent = j.message || '這一格看不到臉'; }
      }).catch(() => {});
    }
    for (const img of imgs) img.style.filter = app.lookCss;
  }, delay);
}
// 091 講者的姓名與頭銜（shared/setting.json，每一集共用）：一直放在「整支 → 講者」最上面，不用等到畫面上出現示範人物才找得到
function inspSpeaker() {
  const sp = app.server?.speaker;
  if (!sp) return '';
  const v = sp.state === 'set' ? `${esc(sp.name)}${sp.titles.length ? `<span class="dim">｜${esc(sp.titles.join('、'))}</span>` : ''}` : sp.state === 'off' ? '不放講者介紹' : sp.state === 'bad' ? '<span class="warn-ink">設定檔格式不對</span>' : `<span class="warn-ink">還沒設定</span>${sp.needed ? `<span class="dim">（畫面上是示範人物${esc(sp.demo)}）</span>` : ''}`;
  return `<div class="ip-row"><span class="k">姓名與頭銜</span><span class="v">${v}</span></div>
    <div class="ip-btns"><button class="small" data-act="spkEdit" data-tip="講者介紹的姓名與頭銜，每一集共用（shared/setting.json）">${sp.state === 'set' ? '修改姓名與頭銜' : '設定姓名與頭銜'}</button></div>`;
}
function inspLook() {
  const L = app.server?.look;
  if (!L) return '';
  if (L.error) return `<p class="ip-warn">${esc(L.error)}</p>`;
  const e = { beauty: 0, belly: 0, ...lookEff() }, lim = { beauty: [0, 1], belly: [0, 1], ...(L.limits || { color: [0, 1], slim: [0, 1.2], step: 0.05 }) }, kit = lookKit();
  // 和構圖頁一樣：左邊勾選開關，右邊滑桿調強度
  const row = (k, label, max, tip) => `<div class="ip-slider look" data-tip="${esc(tip)}"><label><input type="checkbox" data-look-on="${k}"${e[k] > 0 ? ' checked' : ''} aria-label="${label}開關"> ${label}</label><input type="range" data-f="look.${k}" aria-label="${label}強度" min="0" max="${max}" step="${lim.step}" value="${e[k]}"><output data-out="look.${k}" class="${e[k] !== kit[k] ? 'changed' : ''}">${lookOut(k, e[k])}</output></div>`;
  const lm = L.landmarks || {};
  // 略過瘦臉（small／noface／rate）時只印一行原因，不放前後對照（重跑也一樣會略過）
  const skip = {
    small: `畫面裡的臉太小（臉寬約 ${Math.round(lm.medianFaceWidth || 0)} px），瘦臉看不出來，完成影片只調光。`,
    noface: '抽樣 12 格都沒偵測到臉，這支只調光；確定畫面裡有講者，請 AI 重新偵測臉部。',
    rate: `只有 ${Math.round((lm.rate || 0) * 100)}% 的格偵測到臉（不到 80%），自動關掉瘦臉，完成影片只調光；請 AI 看 work/look-preview.jpg。`,
  };
  const faces = !lm.ready ? (e.belly > 0 && !(e.slim > 0 || e.beauty > 0) ? '' : '<p class="ip-note">要看瘦臉的前後對照，先到「構圖」頁按「偵測臉部」（長片要二、三十分鐘，在背景跑）。</p>')   // 只開瘦小腹：不用偵測臉
    : lm.slimOk === false ? `<p class="ip-note">${esc(skip[lm.reason] || '這支略過瘦臉，完成影片只調光。')}</p>`
      : `<div id="lookFaces" class="look-faces"><figure><img data-k="before" alt="原本"${faceSrc('before')}><figcaption>前</figcaption></figure><figure><img data-k="after" alt="瘦臉後"${faceSrc('after')}><figcaption>後（瘦臉 ${lookOut('slim', e.slim)}${e.beauty > 0 ? `、美顏 ${lookOut('slim', e.beauty)}` : ''}）</figcaption></figure><p class="look-msg ip-note"></p></div>`;
  // 瘦小腹的軀幹前後對照：開了才放；還沒偵測姿勢、或這支略過時各印一行原因
  const po = L.pose || {};
  const body = !(e.belly > 0) ? '' : !po.ready ? '<p class="ip-note">要看瘦小腹的前後對照，先到「構圖」頁按「偵測臉部」（會一起偵測姿勢，在背景跑）。</p>'
    : po.bellyOk === false ? `<p class="ip-note">${esc(`這支略過瘦小腹：${po.why || '偵測不到姿勢'}。`)}</p>`
      : `<div id="lookBody" class="look-faces"><figure><img data-k="bodyBefore" alt="原本"${faceSrc('bodyBefore')}><figcaption>前</figcaption></figure><figure><img data-k="bodyAfter" alt="瘦小腹後"${faceSrc('bodyAfter')}><figcaption>後（瘦小腹 ${lookOut('belly', e.belly)}）</figcaption></figure><p class="look-msg ip-note"></p></div>`;
  setTimeout(() => refreshFaces(0), 0);
  return `${row('color', '調光', lim.color[1], '亮一點、膚色紅潤一點（剪映「智能調色」）；拖的時候畫面馬上變，是近似效果，完成影片會更準')}
    ${row('slim', '瘦臉', lim.slim[1], '臉頰到下巴的輪廓往內收；按「更新預覽」才會做進去（長片第一次要幾分鐘）')}
    ${row('beauty', '美顏', lim.beauty[1], '磨皮、膚色提亮、淡化黑眼圈，越往右越明顯；和瘦臉一起做進底片，按「更新預覽」才會做進去；快速試聽看不到，看下面「後」那張臉')}
    ${row('belly', '瘦小腹', lim.belly[1], '腰（肋骨下緣到髖）往身體中線收，建議 0.50；手擺在肚子前面會跟著窄一點、腰旁邊的東西會微微變形；和瘦臉一起做進底片，按「更新預覽」才會做進去')}
    ${lookPendingHtml()}
    <div class="ip-btns"><button class="small" data-act="lookReset"${app.look ? '' : ' disabled'} data-tip="回到每支影片共用的設定（調光 ${kit.color}、瘦臉 ${kit.slim}、美顏 ${kit.beauty}、瘦小腹 ${kit.belly}）">恢復預設</button></div>
    ${faces}${body}`;
}

// 058 講者的設定跟上次做進完成影片預覽的不一樣：滑桿下面一行提示＋一顆小的「更新預覽」（和右上角那顆做同一件事，也發光）。
// 做進去的值＝/api/state 的 look.baked（build 重新處理底片時記的）；這一支略過瘦臉（臉太小、偵測不到）、略過瘦小腹時，那幾項 build 也不會做，不算。
// 讀不到 baked（還沒有 build 過的底片）才退回「預覽不是最新的」
function lookPendingWhat() {
  const L = app.server?.look, pv = app.server?.preview;
  if (!L || L.error || !pv?.built) return [];
  const b = L.baked;
  if (!b) return (pv.stale && !pv.liveOnly) || !same(app.look, app.savedLook) ? ['講者的設定'] : [];
  const e = { beauty: 0, belly: 0, ...lookEff() }, lm = L.landmarks || {}, po = L.pose || {};
  const faceSkip = lm.ready && lm.slimOk === false, bellySkip = po.ready && po.bellyOk === false;
  const diff = (k) => Math.abs((Number(e[k]) || 0) - (Number(b[k]) || 0)) > 1e-3;
  return [diff('color') && '調光', !faceSkip && diff('slim') && '瘦臉', !faceSkip && diff('beauty') && '美顏', !bellySkip && diff('belly') && '瘦小腹'].filter(Boolean);
}
function lookPendingHtml() {
  const what = lookPendingWhat();
  if (!what.length) return '<div id="lookPending" hidden></div>';
  const busy = app.building || !!app.buildOutside, slow = app.server?.build?.slowSeconds;
  const why = busy ? '正在更新，等它跑完' : app.exporting ? '正在輸出完成影片' : '';   // 和右上角那顆同一套：不能按就不發光
  return `<div id="lookPending" class="look-pending"><p class="ip-note"><b>${esc(what.join('、'))}</b>還沒做進完成影片預覽：要重新處理影片底片，${slow ? `上次花 ${esc(fmtWait(slow))}` : '長片要十幾分鐘（第一次開瘦臉還要先偵測臉部）'}。</p>`
    + `<button class="small${why ? ' is-disabled' : ' primary glow'}" data-act="build" data-why="${esc(why)}" aria-disabled="${!!why}">${busy ? '更新中…' : '更新預覽'}</button></div>`;
}
// 頂列重畫時（存檔、更新中、更新好了）一起更新這一行；沒變就不動（按鈕不會被換掉）
let lookPendingShown = { box: null, html: '' };
function renderLookPending() {
  const box = $('#lookPending');
  if (!box) return;
  const html = lookPendingHtml();
  if (box === lookPendingShown.box && html === lookPendingShown.html) return;
  box.outerHTML = html;
  lookPendingShown = { box: $('#lookPending'), html };
}

// ---------- 屬性面板 ----------
const sliderRow = (label, f, v, { min = -60, max = 12, step = 0.5, out, def = 0, tip = '', cls = '', off = false } = {}) => `<div class="ip-slider${cls ? ` ${cls}` : ''}"${tip ? ` data-tip="${esc(tip)}"` : ''}><label>${label}</label><input type="range" aria-label="${esc(label)}" data-f="${f}" min="${min}" max="${max}" step="${step}" value="${v ?? def}"${off ? ' disabled' : ''}><output data-out="${f}" class="${(v ?? def) !== def ? 'changed' : ''}">${out}</output></div>`;
// 整支影片的設定一項一區，可以收起來；標題帶現在的值，收著也看得到（開合記著，重畫不會跳回去）
const FOLD_OPEN = { look: true, sound: true, caps: true };   // 091 字幕（樣式、重點字幕）也預設打開：收起來時使用者找不到字幕樣式
app.folds = {};
const foldSec = (key, title, body) => `<details class="ip-sec ip-fold" data-ipfold="${key}"${(app.folds[key] ?? FOLD_OPEN[key] ?? false) ? ' open' : ''}><summary>${esc(title)}</summary>${body}</details>`;
let inspKey = null;   // 屬性面板上一次畫的是哪一個（選取的種類和 id；沒選＝整支影片）
function renderInspector() {
  const s = app.selection;
  let kind = '整支影片', title = '整支影片的設定', chip = '', body = '';
  if (!s) body = inspWhole();
  else if (s.kind === 'cue') { const c = app.cues.find((q) => q.n === s.id); kind = '字幕'; title = `第 ${s.id} 句`; body = inspCue(c); }
  else if (s.kind === 'item' || s.kind === 'media') {
    const it = app.itemsView.find((x) => x.id === s.id), sc = sceneById(s.id);
    const type = segType(sc) || it?.type;
    kind = type === 'custom' ? customKind(sc) : (TYPE_ZH[type] || '段落'); chip = `var(--c-${type})`; title = it?.title || s.id;
    kind = `${kind}　${it ? `${fmt(outOf(it.start, timing(app.edit)), 0)}–${fmt(outOf(it.end, timing(app.edit)), 0)}　` : ''}${s.id}`;
    body = type === 'media' ? inspMedia(it, sc) : inspItem(it, sc);
  } else if (s.kind === 'cut') { kind = '剪掉的範圍'; title = cutAtText(app.edit.cuts[s.id]); body = inspCut(s.id); }
  else if (s.kind === 'piece') { const p = app.pieces.find((q) => q.key === s.id); kind = '主軌片段'; title = rangeTitle(p.a, p.b); body = inspRange(p.a, p.b, true); }
  else if (s.kind === 'range') { kind = '選取範圍'; title = rangeTitle(app.sel.a, app.sel.b); body = inspRange(app.sel.a, app.sel.b, false); }
  else if (s.kind === 'join') { const p = app.points.find((q) => Math.abs(q.at - s.id) < 1e-6); kind = '剪接點（轉場）'; title = `${fmtAt(p.at)}　${KIND_ZH[p.kind]}`; body = inspJoin(p); }
  else if (s.kind === 'gain') { const g = app.edit.gains[s.id]; kind = '人聲範圍音量'; title = rangeTitle(g.from, g.to); body = inspGain(s.id); }
  else if (s.kind === 'sfx') { const it = app.itemsView.find((x) => x.id === s.id); kind = `音效　${s.id}`; title = it?.title || s.id; body = inspSfxOnly(it, sceneById(s.id)); }
  else if (s.kind === 'msfx') { const m = app.sfxView.find((x) => x.key === s.id); kind = `情緒點　${m?.moodZh || ''}`; title = m ? `${soundZh(m.name)}　${fmtAt(m.at)}` : ''; body = m ? inspMoodSfx(m) : ''; }
  else if (s.kind === 'usfx') { const x = app.edit.sfx[s.id]; kind = '自己加的音效'; title = `${soundZh(x.sound)}　${fmtAt(x.at)}`; body = inspOwnSfx(s.id); }
  else if (s.kind === 'cover') { kind = '片頭封面'; title = app.edit.cover ? `影片前面 ${fmtSec(app.lead)}` : '這一集沒有片頭封面'; body = inspCover(); }
  else if (s.kind === 'ending') { kind = '片尾卡'; title = app.endView ? `影片講完後接 ${fmtSec(app.endView.dur)}` : '這一集沒有片尾卡'; body = inspEnding(); }
  else if (s.kind === 'gap') { const g = gapInfo(s.id); kind = '沒有字卡的講解'; title = rangeTitle(g.start, g.end); body = `<section class="ip-sec"><p class="ip-note">這段只有講者，沒有字卡或動畫。想加畫面就寫進修改單；留給講者不用管。</p><div class="ip-btns"><button class="small" data-act="gapReq">✎ 這裡想加畫面</button></div></section>`; }
  $('#inspKind').innerHTML = `${chip ? `<span class="chip" style="background:${chip}"></span>` : ''}${esc(kind)}`;
  $('#inspTitle').textContent = title;
  // 091 同一個東西重畫（換字幕樣式、調音量…）停在原本捲到的地方；換選取才回到最上面（作者：「調整完字幕樣式後，畫面會往上調」）
  const box = $('#inspBody'), key = s ? `${s.kind}|${s.id}` : 'whole', keep = key === inspKey ? box.scrollTop : 0;
  inspKey = key;
  box.innerHTML = body;
  box.scrollTop = keep;
}
const rangeTitle = (a, b) => `${spanAt(a, b)}（${filmLen(a, b)}）`;
function inspWhole() {
  const e = app.edit;
  const pk = voicePeakMax();
  const L = app.loud;
  const longCaps = app.cues.filter((c) => visibleLen(c.text) > capMax()).length;
  const lookNow = lookEff();
  const lookLabel = [lookNow.color > 0 && '調光', lookNow.slim > 0 && '瘦臉', lookNow.beauty > 0 && '美顏', lookNow.belly > 0 && '瘦小腹'].filter(Boolean).join('、') || '都關';
  return `${foldSec('look', `講者：${lookLabel}`, inspSpeaker() + inspLook())}${foldSec('sound', `聲音：人聲 ${fmtDb(e.volume.voice)}`, `
    ${sliderRow('人聲', 'vol.voice', e.volume.voice, { out: fmtDb(e.volume.voice), tip: '講者的聲音（主軌）整條的音量；快速試聽、完成影片預覽都馬上聽得到' })}
    ${sliderRow('音效', 'vol.sfx', e.volume.sfx, { out: fmtDb(e.volume.sfx), tip: '全部音效一起調；快速試聽、完成影片預覽都馬上聽得到' })}
    ${sliderRow('素材原聲', 'vol.media', e.volume.media, { out: fmtDb(e.volume.media), tip: '素材有開原聲的才算；快速試聽、完成影片預覽都馬上聽得到' })}
    ${bedSlider()}
    <label class="ip-check" data-tip="小聲的句子拉近大聲的，聽起來不會忽大忽小；按「更新預覽」重新處理底片後才聽得到"><input type="checkbox" data-f="level"${e.level ? ' checked' : ''}> 拉平人聲大小聲</label>
    <div class="ip-btns"><button data-act="loud" data-tip="量整支人聲的音量（剪掉的範圍不算），調到 YouTube 常用的標準（${app.server?.targetLufs ?? -14} LUFS）">把人聲調到 YouTube 標準音量</button></div>
    ${L ? `<div class="ip-result">${L.error ? `<span class="err-ink">${esc(L.error)}</span>` : `量到 <b>${L.integrated} LUFS</b>（峰值 ${L.truePeak ?? '—'} dBFS）→ 人聲設成 <b>${fmtDb(L.suggest)}</b>${L.raw !== L.suggest ? `（要 ${fmtDb(L.raw)}，超出範圍）` : ''}`}</div>` : ''}
    ${pk != null && pk > 0 ? `<p class="ip-warn">⚠ 可能爆音：人聲最大峰值 ${fmtDb(r2(pk))} → 把人聲往下調，或按上面的標準音量</p>` : ''}
    <p class="ip-note">只調某一段的人聲：在時間軸拖曳選一段範圍，再按「調整這段人聲音量」，或直接拖範圍裡的黃線。</p>`)}
  ${foldSec('theme', `主題：${app.theme === 'dark' ? '暗' : '亮'}`, inspTheme())}
  ${foldSec('fade', `淡入淡出：${e.fadeIn || e.fadeOut ? `${e.fadeIn ? `開頭 ${e.fadeIn.toFixed(1)} 秒` : ''}${e.fadeIn && e.fadeOut ? '、' : ''}${e.fadeOut ? `結尾 ${e.fadeOut.toFixed(1)} 秒` : ''}` : '不淡'}`, `
    ${sliderRow('開頭淡入', 'fadeIn', e.fadeIn, { min: 0, max: 5, step: 0.1, out: e.fadeIn ? `${e.fadeIn.toFixed(1)} 秒` : '不淡', def: 0 })}
    ${sliderRow('結尾淡出', 'fadeOut', e.fadeOut, { min: 0, max: 5, step: 0.1, out: e.fadeOut ? `${e.fadeOut.toFixed(1)} 秒` : '不淡', def: 0 })}`)}
  ${foldSec('joins', `轉場：${app.points.length} 個剪接點、${e.joins.length} 個有轉場`, `
    <div class="ip-btns"><button class="small" data-act="bulk" data-v="none">全部無</button><button class="small" data-act="bulk" data-v="dip">全部過黑</button><button class="small" data-act="bulk" data-v="alt" data-tip="第 2、4、6… 個剪接點放大：講解跳接時一近一遠">交替放大</button></div>
    <p class="ip-note">點主軌上緣的菱形可以單獨設定：空心＝無、白＝過黑、黃＝放大。</p>`)}
  ${foldSec('cuts', `剪掉的範圍：${e.cuts.length ? `${e.cuts.length} 段，共 ${fmtSec(cutTotal(e.cuts))}` : '沒有'}`, `
    <ol class="cut-list">${e.cuts.length ? e.cuts.map(([a, b], i) => `<li data-i="${i}"><span class="rng" data-act="gocut" data-i="${i}">${fmtAt(a)}</span><span class="dim">剪掉 ${fmtSec(b - a)}</span><button class="small ghost" data-act="restore" data-i="${i}">恢復</button></li>`).join('') : '<li class="empty">還沒有剪掉任何範圍</li>'}</ol>`)}
  ${foldSec('caps', `字幕：${app.cues.length} 句${longCaps ? `，${longCaps} 句太長` : ''}｜${describeCaptionStyle(capEff())}${markedCount() ? `｜重點 ${markedCount()} 則` : ''}`, `
    <div class="ip-row"><span class="k">句數</span><span class="v">${app.cues.length} 句${longCaps ? `，<span class="warn-ink">${longCaps} 句超過 ${capMax()} 字</span>` : ''}</span></div>
    <div class="ip-row"><span class="k">重點字幕</span><span class="v">${markedCount() ? markSummary() : '還沒標'}</span></div>
    <div class="ip-btns"><button class="small" data-act="find">尋找與取代</button><button class="small" data-act="marksShow" data-tip="到「字幕」分頁：點每一句右邊的「重點」，那一則改用主色底的重點樣式；只要標幾個字，點那一句、選字再按「重點」">${markedCount() ? '看重點字幕' : '標重點字幕'}</button></div>
    ${inspCapStyle()}`)}`;
}
function inspCue(c) {
  if (!c) return '';
  const len = visibleLen(c.text);
  const refs = refsTo({ scenes: app.scenes }, c.n);
  const sp = capSplitInfo(c), mg = canMerge(app.cues, c.n);
  const insA = insertInfo('after', c), insB = insertInfo('before', c);
  const btn = (act, label, st, cls = 'small') => `<button class="${cls}${st.ok ? '' : ' is-disabled'}" data-act="${act}" data-why="${esc(st.ok ? '' : st.why)}" data-tip="${esc(st.ok ? '' : st.why)}">${label}</button>`;
  return `<section class="ip-sec">
    <div class="field"><div class="fl"><span>文字</span><span class="cnt ${len > capMax() ? 'warn' : ''}" id="capCnt">${len > capMax() ? '⚠ ' : ''}${len} 字${len > capMax() ? `（建議 ≤ ${capMax()}）` : ''}</span></div>
      <textarea id="capText" class="cap" rows="2" data-n="${c.n}">${esc(c.text)}</textarea>
      <div class="hint">直接打字就會改，自動存。分割＝在播放頭的時間、文字游標的位置切成兩句。</div></div>
    <div class="ip-row"><label>開始</label><input class="tcv" aria-label="這句開始的時間" data-f="capStart" value="${fmtTC(filmT(c.start))}" data-tip="時:分:秒:格，或直接打秒數"></div>
    <div class="ip-row"><label>結束</label><input class="tcv" aria-label="這句結束的時間" data-f="capEnd" value="${fmtTC(filmT(c.end))}" data-tip="時:分:秒:格，或直接打秒數"></div>
    <div class="ip-row"><span class="k">長度</span><span class="v">${fmtSec(c.end - c.start)}</span></div>
    <div class="ip-btns">
      ${btn('capSplit', '✂ 分割（B）', sp)}${btn('capMerge', '與下一句合併', mg)}<button class="small danger" data-act="capDel">刪除</button>
    </div>
    <div class="ip-btns">${btn('capInsBefore', '＋ 前面新增', insB)}${btn('capInsAfter', '＋ 後面新增', insA)}<button class="small ghost" data-act="capPlay">▶ 播這句</button><button class="small" data-act="capRetake" data-tip="用麥克風重念這一句：到補錄台錄、試聽比較，可以再取代原本的聲音">🎙 補錄這句</button><button class="small" data-act="capFlag" data-tip="先標記這句講錯，不用馬上錄：補錄台可以把標記的句子匯出成 txt（第幾句、上下句），交給別人或 AI 重錄">🔖 標記講錯</button><button class="small ghost" data-act="capStyle" data-tip="整支影片的字幕樣式：深底白字、白字黑框…、字體、大小、粗細、上下位置（每一句一起變）">字幕樣式…</button></div>
    <div id="capMarkBox">${capMarkHtml(c)}</div>
  </section>
  <section class="ip-sec"><h3>跟著這句出現的畫面</h3>
    ${refs.length ? `<p class="ip-note">${[...new Set(refs.map((r) => r.id))].map((id) => `<b>${esc(id)}</b>`).join('、')}</p><p class="ip-note">改字、分割、合併、刪除都會自動跟著，不用另外調。</p>` : '<p class="ip-note">沒有字卡、動畫或素材跟著這句。</p>'}
  </section>`;
}
function sfxSection(it, sc) {
  if (!sc) return '';
  const marks = app.sfxView.filter((m) => m.segId === sc.id);
  const muted = sc.sfx === null;
  const v = Number.isFinite(sc.sfxVolume) ? sc.sfxVolume : 0;
  const mem = sfxMem(sc.id);
  const moved = marks.filter((m) => m.key && adjMoved(app.edit, m.key));   // 065 拖過、裁過的
  return `<section class="ip-sec"><h3>音效</h3>
    ${marks.length ? `<div class="chips">${marks.map((m) => `<span class="chip-t">${m.main ? '主' : '附加'}・${esc(m.name)}${m.muted ? '（靜音）' : ''} ${fmtAt(m.at)}${moved.includes(m) ? '（拖過）' : ''}</span>`).join('')}</div>` : `<p class="ip-note">${app.reportReady ? '這段沒有音效' : '音效位置要等檢查報告'}</p>`}
    ${moved.length ? `<div class="ip-btns"><button class="small ghost" data-act="sfxAdjReset" data-tip="拿掉你拖過、裁過的，回到 AI 原本放的位置和長度">還原位置和長度（${moved.length} 顆）</button></div>` : ''}
    <div class="ip-btns"><button class="small toggle${muted ? ' on' : ''}" data-act="sfxMute" aria-pressed="${muted}">${!muted ? '靜音主音效' : mem || savedSceneById(sc.id)?.sfx !== null ? '主音效已靜音（按一下還原）' : 'AI 設定這段不放主音效（按一下加回預設音效）'}</button></div>
    <div class="ip-btns"><button class="small${soundsWhy() ? ' is-disabled' : ''}" data-act="sfxSwap" data-why="${esc(soundsWhy())}" data-tip="換這段的主音效（可以先試聽），落點不變">換一顆音效…</button><button class="small ghost${same(sc.sfx, sfxOrig(sc.id)) ? ' is-disabled' : ''}" data-act="sfxRestore" data-why="現在就是原本的音效">還原成原本的</button></div>
    ${muted && mem?.had && sfxNameOf(mem.value) ? `<p class="ip-note">還原會換回 AI 原本寫的「${esc(sfxNameOf(mem.value))}」。</p>` : ''}
    ${sliderRow('這段音量', 'sfxVolume', v, { out: fmtDb(v), tip: '這段的主音效和附加音效一起調（疊在整支的音效音量上）' })}
  </section>`;
}
function inspSfxOnly(it, sc) { return `${sfxSection(it, sc)}<section class="ip-sec"><div class="ip-btns"><button class="small" data-act="selItem" data-id="${esc(sc?.id)}">看這段的其他屬性</button></div></section>`; }
// 120 情緒點的音效
function inspMoodSfx(m) {
  return `<section class="ip-sec"><div class="ip-btns"><button class="small ghost" data-act="cuePlay">▶ 試聽</button><button class="small${m.muted ? ' toggle on' : ' danger'}" data-act="cueOff">${m.muted ? '已刪掉（按一下放回來）' : '刪除（Delete）'}</button></div>
    <p class="ip-note">這顆是 AI 照你講話的情緒放的。左右拖改時間、拖兩端裁剪。</p></section>`;
}
// 050 自己加的音效（edit.sfx 的第 i 顆）
function inspOwnSfx(i) {
  const x = app.edit.sfx[i], db = x.db || 0;
  return `<section class="ip-sec">
    <div class="ip-row"><span class="k">音效</span><span class="v">${esc(soundZh(x.sound))}　<span class="dim">${esc(x.sound)}</span></span></div>
    <div class="ip-row"><label>時間</label><input class="tcv" aria-label="這顆音效的時間" data-f="ownAt" value="${fmtTC(filmT(x.at))}" data-tip="那一刻聽到這顆音效。時:分:秒:格，或直接打秒數"></div>
    ${sliderRow('音量', 'ownDb', db, { out: fmtDb(db), tip: '這一顆比預設再大聲或小聲多少（疊在整支的音效音量上）' })}
    ${x.trimIn || x.trimOut ? `<div class="ip-row"><span class="k">裁剪</span><span class="v">${x.trimIn ? `開頭裁 ${fmtSec(x.trimIn)}` : ''}${x.trimIn && x.trimOut ? '、' : ''}${x.trimOut ? `結尾裁 ${fmtSec(x.trimOut)}` : ''}　<button class="small ghost" data-act="ownTrimReset">不裁</button></span></div>` : ''}
    <div class="ip-btns"><button class="small${soundsWhy() ? ' is-disabled' : ''}" data-act="ownSwap" data-why="${esc(soundsWhy())}">換一顆音效…</button><button class="small ghost" data-act="ownPlay">▶ 試聽</button><button class="small danger" data-act="ownDel">移除（Delete）</button></div>
    ${cutIndexAt(x.at, app.edit.cuts) >= 0 ? '<p class="ip-warn">⚠ 這顆落在剪掉的範圍裡，完成影片不會出聲 → 拖到別的地方，或恢復那一段</p>' : ''}
    ${soundConf(x.sound) || soundsWhy() ? '' : `<p class="ip-warn">⚠ 這台電腦沒有「${esc(x.sound)}」這顆音效，完成影片會做不出來 → 換一顆，或移除</p>`}
    <p class="ip-note">這顆是你自己加的：不受「相距 3 秒」「每分鐘幾顆」的規則限制，AI 不會動它。在時間軸上左右拖改時間、拖兩端裁掉前段或後段、上下拖調音量；按右鍵可以換一顆。</p>
  </section>`;
}
// 這段實際的進場、出場（工具照前後段決定的）
function transitionRows(it) {
  const tr = it && transitionOf(it);
  if (!tr?.inText && !tr?.outText) return '';
  return `<section class="ip-sec" id="txSec"><h3>進場／出場</h3>
    <div class="ip-row"><span class="k">進場</span><span class="v">${esc(tr.inText || '—')}</span></div>
    <div class="ip-row"><span class="k">出場</span><span class="v">${esc(tr.outText || '—')}</span></div>
    <p class="ip-note">工具照前後段自動決定。想換寫進修改單。</p></section>`;
}
function inspItem(it, sc) {
  if (!sc) return '<p class="ip-note">找不到這段（可能被 AI 改名或刪掉了）</p>';
  const type = segType(sc);
  const def = type === 'scene' ? findSceneDef(app.server?.schema?.scenes, sc.scene) : type === 'fx' ? findFxDef(app.server?.schema?.fx, sc.fx) : null;
  const pv = app.server?.preview;
  // 快速試聽看不到字卡和動畫：面板放分鏡表的截圖，選了才知道它長什麼樣
  const shot = app.mode !== 'player' ? `<a class="ip-shot" href="/storyboard-preview/${encodeURIComponent(sc.id)}.png" target="_blank" rel="noopener" title="放大看"><img src="/storyboard-preview/${encodeURIComponent(sc.id)}.png" alt="${esc(sc.id)} 的畫面"></a>` : '';
  return `<section class="ip-sec">${shot}
    <div class="ip-row"><span class="k">綁在</span><span class="v">${esc(refZh(sc.from ?? sc.at))} → ${esc(sc.to != null ? refZh(sc.to) : sc.duration != null ? `${sc.duration} 秒後` : '預設長度')}</span></div>
    <div class="ip-btns">${pv?.player?.available && pv?.built && app.mode !== 'player' ? '<button class="small primary" data-act="playerItem">在完成影片預覽看</button>' : ''}<button class="small ghost" data-act="playItem">▶ 播這段</button><button class="small ghost" data-act="rqOpen" data-tip="換動畫、加字、重新排版：寫進右側修改單給 AI">✎ 寫進修改單</button></div>
  </section>
  <section class="ip-sec"><h3>文字${def ? `（${esc(def.zh)}）` : ''}</h3>${type !== 'custom' ? textFields(sc, def, type) : sc.template ? templateFields(sc) : '<p class="ip-note">這段動畫的字畫在動畫裡，要改請寫進修改單。</p>'}
    <p class="ip-note">${type === 'scene' ? '<code>**詞**</code> 套主色、<code>//</code> 換行（只有標「可強調」的欄位）。' : ''}${type !== 'custom' ? '在完成影片預覽打字，畫面上的字會跟著換；按「更新預覽」才會做進去並量版面，字太長會列在「檢查」分頁。清單只能刪項目。' : sc.template ? '按「更新預覽」才會做進去並量版面，字太長會列在「檢查」分頁。' : ''}要加項目、換動畫、重新排版：寫進修改單給 AI。</p>
  </section>
  ${transitionRows(it)}
  ${sfxSection(it, sc)}`;
}
// 只准改短或改錯字：上限＝min(模板上限, 原本字數)；加字請寫進修改單（server/write.mjs 也會擋）
function cnt(v, decl) {
  const n = visibleLen(v);
  const max = decl?.max;
  const lines = decl?.maxLine ? lineLens(v) : null;
  const overLine = lines && lines.some((x) => x > decl.maxLine);
  const overLines = decl?.maxLines && lines && lines.length > decl.maxLines;
  const over = (max != null && n > max) || overLine || overLines;
  const txt = `${over ? '✖ ' : ''}${n}${max != null ? `／${max}` : ''} 字${overLine ? `（每行 ≤ ${decl.maxLine}）` : ''}${overLines ? `（最多 ${decl.maxLines} 行）` : ''}`;
  return { over, txt };
}
// 可強調欄位的「重點」鈕：選字按它（或 ⌘B／Ctrl+B）包成 **詞**（主色），再按一次取消
const EMPH_KEY = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘B' : 'Ctrl+B';
const emphBtn = () => `<button type="button" class="small ghost emph-btn" data-emph data-tip="選字後按這裡（或 ${EMPH_KEY}）標成重點、變主色；游標放在重點裡再按一次取消">重點</button>`;
function textInput(path, v, decl, label) {
  const c = cnt(v, decl);
  const rich = decl?.type === 'rich';
  const long = (decl?.max ?? 0) > 16 || String(v).length > 16;
  const p = esc(JSON.stringify(path));
  return `<div class="field"><div class="fl"><span>${esc(label)}${rich ? ` <span class="chip-t">可強調</span>${emphBtn()}` : ''}</span><span class="cnt${c.over ? ' over' : ''}" data-cnt='${p}'>${c.txt}</span></div>
    ${long ? `<textarea rows="2" data-path='${p}' data-decl='${esc(JSON.stringify(decl || {}))}'>${esc(v)}</textarea>` : `<input data-path='${p}' data-decl='${esc(JSON.stringify(decl || {}))}' value="${esc(v)}">`}</div>`;
}
const isTextDecl = (d) => !d || !d.type || d.type === 'text' || d.type === 'rich';
const savedAt = (id, path) => path.reduce((x, k) => (x == null ? x : x[k]), savedSceneById(id));
function textFields(sc, def, type) {
  if (type === 'fx') {
    const vars = sc.vars || {};
    const keys = Object.keys(vars);
    if (!keys.length) return '<p class="ip-note">這段沒有寫 vars（用模板預設文字）；要改請跟 AI 說。</p>';
    return keys.map((k) => {
      const vd = def?.vars?.find((x) => x.id === k);
      const text = vd ? vd.type === 'string' : typeof vars[k] === 'string' && !['accent', 'bg'].includes(k);
      return text ? textInput(['vars', k], String(vars[k]), null, vd?.label || k) : `<div class="ip-row"><span class="k">${esc(vd?.label || k)}</span><span class="v"><code>${esc(JSON.stringify(vars[k]))}</code> <span class="dim">（請 AI 改）</span></span></div>`;
    }).join('');
  }
  const slots = sc.slots || {};
  const keys = Object.keys(slots);
  if (!keys.length) return '<p class="ip-note">這段用模板預設的文字；要改請寫進修改單。</p>';
  return keys.map((k) => {
    const decl = def?.slots?.[k];
    const v = slots[k];
    const label = decl?.label || k;
    if (typeof v === 'string' && isTextDecl(decl)) return textInput(['slots', k], v, decl, label);
    if (isObj(v) && typeof v.text === 'string' && isTextDecl(decl)) return textInput(['slots', k, 'text'], v.text, decl, `${label}${v.at ? `（${v.at} 出現）` : ''}`);
    if (Array.isArray(v) && (!decl || decl.type === 'list')) return listField(k, v, decl, label);
    return `<div class="ip-row"><span class="k">${esc(label)}</span><span class="v"><code>${esc(JSON.stringify(v))}</code> <span class="dim">（請 AI 改）</span></span></div>`;
  }).join('');
}
// 模板動畫的字（和分鏡表同一份欄位）：只有畫面上的字，圖示、時間不顯示；清單不能增刪
function templateFields(sc) {
  const def = customDef(sc), slots = sc.slots || {}, out = [];
  if (def?.generator === 'scene') {
    if (typeof slots.title === 'string') out.push(textInput(['slots', 'title'], slots.title, def.slots?.title, def.slots?.title?.label || '標題'));
    const walk = (parts, base) => (parts || []).forEach((p, i) => {
      if (Array.isArray(p.parts)) walk(p.parts, [...base, i, 'parts']);
      else if (typeof p.label === 'string') out.push(textInput([...base, i, 'label'], p.label, null, `元件 ${p.id ?? i + 1}`));
    });
    walk(slots.parts, ['slots', 'parts']);
  } else if (def) {
    for (const [k, d] of Object.entries(def.slots)) {
      const v = slots[k];
      if (d.type === 'list' && Array.isArray(v)) {
        v.forEach((it, i) => {
          const lb = `${d.label || k} ${i + 1}`;
          if (typeof it === 'string') out.push(textInput(['slots', k, i], it, null, lb));
          else if (isObj(it)) for (const [f, fd] of Object.entries(d.item || {})) if (isTextDecl(fd) && typeof it[f] === 'string' && it[f]) out.push(textInput(['slots', k, i, f], it[f], fd, f === 'text' ? lb : `${lb} ${fd.label || f}`));
        });
      } else if (isTextDecl(d) && typeof v === 'string' && v) out.push(textInput(['slots', k], v, d, d.label || k));
    }
  }
  return out.join('') || '<p class="ip-note">這段沒有可以直接改的字；要改請寫進修改單。</p>';
}
function listField(k, arr, decl, label) {
  const itemDecl = decl?.item || { text: { type: 'text' } };
  const fkeys = Object.keys(itemDecl);
  const textKeys = fkeys.filter((f) => isTextDecl(itemDecl[f]));
  const min = decl?.min ?? 1;
  const rows = arr.map((it, i) => {
    let cols = '', meta = '';
    if (typeof it === 'string') {
      const sp = splitItem(it, fkeys.length);
      const a = parseAttrs(sp.tail);
      cols = (fkeys.length >= 2 ? fkeys : [fkeys[0]]).filter((f) => isTextDecl(itemDecl[f])).map((f, j) => {
        const idx = fkeys.indexOf(f);
        const val = sp.cols[idx] ?? (fkeys.length >= 2 ? '' : sp.cols[0]);
        const od = itemDecl[f];
        const c = cnt(val, od);
        return `<input data-list='${esc(JSON.stringify({ k, i, col: idx, nf: fkeys.length }))}' data-decl='${esc(JSON.stringify(od || {}))}' value="${esc(val)}" placeholder="${esc(itemDecl[f]?.label || f)}" aria-label="${esc(`${label} 第 ${i + 1} 項`)}"><div class="cnt${c.over ? ' over' : ''}" data-cnt='${esc(JSON.stringify({ k, i, col: idx }))}'>${c.txt}</div>`;
      }).join('');
      meta = Object.entries(a).map(([x, y]) => `<span class="chip-t">${esc(x)}＝${esc(y)}</span>`).join('');
    } else if (isObj(it)) {
      cols = textKeys.filter((f) => f in it || itemDecl[f]?.required).map((f) => {
        const val = String(it[f] ?? '');
        const od = itemDecl[f];
        const c = cnt(val, od);
        return `<input data-path='${esc(JSON.stringify(['slots', k, i, f]))}' data-decl='${esc(JSON.stringify(od || {}))}' value="${esc(val)}" placeholder="${esc(itemDecl[f]?.label || f)}" aria-label="${esc(`${label} 第 ${i + 1} 項`)}"><div class="cnt${c.over ? ' over' : ''}" data-cnt='${esc(JSON.stringify(['slots', k, i, f]))}'>${c.txt}</div>`;
      }).join('');
      meta = Object.entries(it).filter(([x]) => !textKeys.includes(x)).map(([x, y]) => `<span class="chip-t">${esc(x)}＝${esc(typeof y === 'string' ? y : JSON.stringify(y))}</span>`).join('');
    }
    return `<div class="list-item"><span class="no">${i + 1}</span><div class="cols">${cols}${meta ? `<div class="chips meta">${meta}</div>` : ''}</div>
      <button class="small ghost${arr.length <= min ? ' is-disabled' : ''}" data-act="listDel" data-k="${esc(k)}" data-i="${i}" data-why="${arr.length <= min ? `至少要 ${min} 項` : ''}" data-tip="刪除這一項${arr.length <= min ? `（至少要 ${min} 項）` : ''}" aria-label="刪除第 ${i + 1} 項">✕</button></div>`;
  }).join('');
  const richList = Object.values(itemDecl).some((d) => d?.type === 'rich');
  return `<div class="field"><div class="fl"><span>${esc(label)}${richList ? ` <span class="chip-t">可強調</span>${emphBtn()}` : ''}</span><span class="cnt">${arr.length} 項（至少 ${min} 項）</span></div>
    <div class="list-items">${rows}</div></div>`;
}
function inspMedia(it, sc) {
  if (!sc) return '';
  const m = app.mediaSeg(sc.id);
  const isImg = m?.kind === 'image';
  const vol = sc.volume === undefined ? null : sc.volume;
  const srcDur = m?.info?.dur;
  const len = it ? it.end - it.start : null;
  const K = it?.knots?.length >= 2 ? it.knots : null;
  const used = it && !isImg ? (K ? K[K.length - 1][1] : (sc.in || 0) + len * (sc.speed || 1)) : null;
  const srcIn = K ? K[0][1] : (sc.in || 0);
  const speedNote = !K ? `×${sc.speed || 1}` : sc.hold != null ? '定格' : K.length === 2 ? `×${r2((K[1][1] - K[0][1]) / (K[1][0] - K[0][0]))}` : K.slice(1).map((k, i) => { const dt = k[0] - K[i][0], sp = (k[1] - K[i][1]) / dt; return `${r2(dt)} 秒${sp === 0 ? '定格' : ` ×${r2(sp)}`}`; }).join('、');
  const opt = (v, more = []) => [...TRANS, ...more].map(([k, l]) => `<option value="${k}"${(v ?? 'fade') === k ? ' selected' : ''}>${l}${k === 'fade' && v == null ? '（預設）' : ''}</option>`).join('');
  return `<section class="ip-sec">
    <div class="ip-row"><span class="k">素材</span><span class="v" style="word-break:break-all">${esc(sc.src || '（沒有寫 src）')}<span class="dim">　${isImg ? '圖片' : `影片${srcDur ? ` ${fmtSec(srcDur)}` : ''}`}</span></span></div>
    <div class="ip-btns"><button class="small ghost" data-act="playItem">▶ 播這段</button><button class="small ghost" data-act="rqOpen" data-tip="換錄影、加標註、推近、改成動畫：寫進右側修改單給 AI">✎ 寫進修改單</button></div>
  </section>
  <section class="ip-sec"><h3>時間（拖時間軸上的左右邊緣也可以）</h3>
    <div class="ip-row"><span class="k">起點</span><span class="v"><span class="tcv">${it ? fmtAt(it.start) : ''}</span>　<span class="dim">${esc(refZh(sc.from))}</span></span></div>
    <div class="ip-row"><span class="k">終點</span><span class="v"><span class="tcv">${it ? fmtAt(it.end) : ''}</span>　<span class="dim">${esc(sc.to != null ? refZh(sc.to) : sc.duration != null ? `${sc.duration} 秒後` : '—')}</span></span></div>
    <div class="ip-row"><span class="k">長度</span><span class="v">${len != null ? fmtSec(len) : '—'}</span></div>
    ${isImg ? '' : `<div class="ip-row"><label for="mIn">素材入點</label><span class="v">${sc.retime || sc.hold != null || sc.out != null ? `${r2(srcIn)} 秒` : `<input id="mIn" type="number" data-f="mediaIn" min="0" step="0.1" value="${r2(sc.in || 0)}" style="width:90px"> 秒`}<span class="dim">　速度 ${esc(speedNote)}</span></span></div>
    ${used != null && srcDur ? `<p class="${used > srcDur + 0.05 ? 'ip-err' : 'ip-note'}">用到素材 ${r2(srcIn)}–${r2(used)} 秒（素材共 ${r2(srcDur)} 秒）${used > srcDur + 0.05 ? ' ✖ 超過素材長度' : ''}</p>` : ''}`}
  </section>
  ${isImg || !it ? '' : speedSection(it, sc)}
  ${isImg ? '' : `<section class="ip-sec"><h3>原聲</h3>
    ${sc.retime || sc.hold != null ? '<p class="ip-note">變速、定格的段不保留原聲。</p>' : `<div class="ip-btns"><button class="small toggle${vol != null ? ' on' : ''}" data-act="mediaVolOn" aria-pressed="${vol != null}">${vol != null ? '保留原聲（按一下靜音）' : '原聲靜音（按一下保留）'}</button></div>
    ${vol != null ? sliderRow('原聲音量', 'mediaVol', vol, { out: fmtDb(vol) }) : ''}`}
  </section>`}
  <section class="ip-sec"><h3>進場／出場</h3>
    <div class="ip-row"><label>進場</label><select aria-label="進場" data-f="enter">${opt(sc.enter, [...(isImg ? [['tape', '紙膠帶貼上']] : []), ...(sc.fit === 'cover' ? [] : [['tilt', '斜躺擺平']])])}</select></div>
    <div class="ip-row"><label>出場</label><select aria-label="出場" data-f="exit">${opt(sc.exit)}</select></div>
    ${it ? (() => { const tr = transitionOf(it); return `<p class="ip-note" id="txNow">現在實際：${esc(tr.inText)}進場、${esc(tr.outText)}出場（接在別的整張幕後面時，工具會自動調整）。</p>`; })() : ''}
  </section>
  ${mediaNotes(it, sc)}
  ${sfxSection(it, sc)}`;
}
// ---------- 畫面速度：段內分區，每區一個倍速（editor/speed.mjs）---------- 講話的時間不變，只改畫面走多快
const speedAt = (at, start) => { const t = noteTime(at, { start }); return t == null ? null : t - start; };
function speedModel(sc, len, start, knots) { return modelOf(sc, len, { knots, resolveAt: (at) => speedAt(at, start) }); }
function speedDirty(sc, sb) { return SPEED_KEYS.some((k) => !same(sc[k], sb?.[k])); }
// 切開的點：前後還是同一個速度時 plan.json 寫不出來（同速就是同一區），先記在這裡，選了速度才真的寫進去
const speedCuts = {};
function speedNow(it, sc) {
  let m = speedModel(sc, it.end - it.start, it.start, it.knots);
  for (const t of speedCuts[it.id] || []) m = cutAt(m, t) || m;
  return m;
}
// 播放頭在這段裡的段內秒；不在這段就當段起點
function speedT(it) { return app.t >= it.start && app.t < it.end ? app.t - it.start : 0; }
function speedSection(it, sc) {
  const len = it.end - it.start;
  const model = speedNow(it, sc);
  const inside = app.t >= it.start && app.t < it.end;
  const cur = zoneAt(model, speedT(it));
  const strip = model.zones.map((z) => {
    const cls = z.rate === 0 ? 'hold' : z.rate > 1 ? 'fast' : z.rate < 1 ? 'slow' : 'plain';
    return `<button class="sp-zone sp-${cls}" data-act="spZone" data-t="${it.start + z.from}" style="flex:${Math.max(0.01, z.to - z.from)} 1 0" data-tip="${esc(`${fmtSec(z.to - z.from)} ${speedLabel(z.rate)}`)}"><span>${esc(speedLabel(z.rate))}</span></button>`;
  }).join('');
  const rates = SPEEDS.map((r) => `<button class="small toggle${cur.rate === r ? ' on' : ''}" data-act="spRate" data-r="${r}" aria-pressed="${cur.rate === r}">${esc(speedLabel(r))}</button>`).join('');
  const hasNotes = NOTE_KINDS.some(([k]) => Array.isArray(sc[k]) && sc[k].length);
  return `<section class="ip-sec" id="speedSec"><h3>畫面速度</h3>
    <div class="sp-strip" id="spStrip" data-start="${it.start}" data-len="${len}">${strip}<i class="sp-head" id="spHead"${inside ? '' : ' hidden'} style="left:${(speedT(it) / len) * 100}%"></i></div>
    <div class="ip-btns" id="spRates" aria-label="播放頭這一區的速度">${rates}</div>
    <div class="ip-btns">
      <button class="small ghost" data-act="spCut" data-tip="在播放頭切開，前後可以用不同速度">✂ 在這裡切開</button>
      <button class="small ghost" data-act="spFreeze" data-tip="畫面停在播放頭這一格 2 秒">⏸ 定格 2 秒</button>
      ${model.zones.length > 1 ? '<button class="small ghost" data-act="spJoin" data-tip="拿掉最靠近播放頭的切點">併掉切點</button>' : ''}
      ${isPlain(model) ? '' : '<button class="small ghost" data-act="spReset">恢復原速</button>'}
    </div>
    <p class="ip-note">選的是播放頭所在的那一區。講話的時間不變，只改畫面走多快。${hasNotes ? '變速後看一下紅框、說明卡還對不對得上畫面。' : ''}</p>
  </section>`;
}
function applySpeed(id, next, it, sc) {
  if (!next) return false;
  const dur = app.mediaSeg(id)?.info?.dur ?? null;
  const patch = fieldsOf(next, { dur, oldRetime: sc.retime, resolveAt: (at) => speedAt(at, it.start) });
  if (patch.retime || patch.hold != null) patch.volume = undefined;   // 變速、定格不保留原聲（不然 --check 會 ⚠）
  const end = next.start + next.zones.reduce((s, z) => s + (z.to - z.from) * z.rate, 0);
  if (dur != null && end > dur + 0.05) toast(`素材只到 ${r2(dur)} 秒，用完會停在最後一格`, 'warn', 3500);
  setSeg(id, patch, { inspector: true });
  return true;
}
function speedAction(act, b, s) {
  const it = app.itemsView.find((x) => x.id === s.id), sc = sceneById(s.id);
  if (!it || !sc) return;
  const model = speedNow(it, sc), t = speedT(it);
  if (act === 'spZone') { app.seek(Number(b.dataset.t)); return; }
  if (act === 'spReset') { delete speedCuts[it.id]; applySpeed(s.id, { start: model.start, zones: [{ from: 0, to: it.end - it.start, rate: 1 }] }, it, sc); return; }
  if (act === 'spRate') { const r = Number(b.dataset.r); if (!applySpeed(s.id, setRate(model, t, r), it, sc)) renderInspector(); return; }
  if (act === 'spJoin') {
    const next = joinAt(model, t);
    if (!next) return;
    // 併掉的切點如果還沒寫進 plan.json，從暫存拿掉就好
    const gone = model.zones.slice(1).map((z) => z.from).filter((f) => !next.zones.some((z) => Math.abs(z.from - f) < 1e-3));
    speedCuts[it.id] = (speedCuts[it.id] || []).filter((c) => !gone.some((f) => Math.abs(f - c) < 1e-3));
    if (!applySpeed(s.id, next, it, sc) || same(fieldsOf(next), fieldsOf(speedModel(sc, it.end - it.start, it.start, it.knots)))) renderInspector();
    return;
  }
  if (!(app.t >= it.start && app.t < it.end)) { toast('先把播放頭移到這一段裡', 'warn'); return; }
  const next = act === 'spCut' ? cutAt(model, t) : freezeAt(model, t, 2);
  if (!next) { toast(act === 'spCut' ? '離切點太近：每一區至少 0.3 秒' : '這一區已經是定格', 'warn'); return; }
  if (act === 'spCut') { speedCuts[it.id] = [...(speedCuts[it.id] || []), r3(t)]; renderInspector(); return; }
  applySpeed(s.id, next, it, sc);
}
// 播放頭移動時，面板上的速度條跟著走（不用重畫整個面板）
function tickSpeedStrip() {
  const strip = document.getElementById('spStrip');
  if (!strip) return;
  const start = Number(strip.dataset.start), len = Number(strip.dataset.len), head = document.getElementById('spHead');
  const inside = app.t >= start && app.t < start + len;
  if (head) { head.hidden = !inside; if (inside) head.style.left = `${((app.t - start) / len) * 100}%`; }
  const it = app.selection?.kind === 'media' ? app.itemsView.find((x) => x.id === app.selection.id) : null, sc = it && sceneById(it.id);
  if (!it || !sc) return;
  const cur = zoneAt(speedNow(it, sc), inside ? app.t - start : 0);
  document.querySelectorAll('#spRates button').forEach((x) => { const on = Number(x.dataset.r) === cur.rate; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
}

// 錄影段上有哪些標註：點一則跳到那個時間。這些要在完成影片預覽才看得到；要改寫進修改單
const NOTE_KINDS = [['moves', '運鏡'], ['marks', '紅框'], ['callouts', '說明卡'], ['steps', '步驟'], ['arrows', '箭頭'], ['lens', '放大鏡'], ['spot', '聚光燈'], ['redact', '打碼']];
function noteTime(v, it) {
  if (Number.isFinite(v)) return it.start + v;
  const rel = /^\+([\d.]+)$/.exec(String(v ?? ''));
  return rel ? it.start + Number(rel[1]) : v == null ? it.start : refTime(v, app.cues);
}
function mediaNotes(it, sc) {
  if (!it) return '';
  const rows = [];
  for (const [k, zh] of NOTE_KINDS) {
    for (const n of Array.isArray(sc[k]) ? sc[k] : []) {
      const t = noteTime(n?.at, it);
      if (t != null) rows.push({ t, zh, text: String(n?.text || n?.label || '').trim() });
    }
  }
  rows.sort((a, b) => a.t - b.t);
  return `<section class="ip-sec"><h3>標註${rows.length ? `（${rows.length}）` : ''}</h3>
    ${rows.length ? `<ul class="note-list">${rows.map((r) => `<li><button class="small ghost" data-act="seekAt" data-t="${r.t}"><span class="tcv">${mmssOf(outOf(r.t, timing(app.edit)))}</span> ${esc(r.zh)}${r.text ? `：${esc(r.text)}` : ''}</button></li>`).join('')}</ul>` : '<p class="ip-note">這段沒有紅框、說明卡或運鏡。</p>'}
    <p class="ip-note">標註在完成影片預覽才看得到。要加或要改標註：寫進修改單。</p></section>`;
}
function inspCut(i) {
  const [a, b] = app.edit.cuts[i];
  const p = app.points.find((q) => q.kind === 'cut' && Math.abs(q.at - a) < 1e-6);
  return `<section class="ip-sec">
    <div class="ip-row"><span class="k">長度</span><span class="v">${fmtSec(b - a)}</span></div>
    <div class="ip-btns"><button class="small" data-act="restore" data-i="${i}">恢復這段（Delete）</button><button class="small ghost" data-act="tryCut" data-i="${i}" data-tip="從接點前 2 秒播到後 2 秒">▶ 試聽接點</button></div>
    <p class="ip-note">拖紅色範圍的左右邊緣可以微調。</p>
  </section>${p ? `<section class="ip-sec"><h3>這個接點的轉場</h3>${joinButtons(p)}</section>` : ''}`;
}
function inspRange(a, b, piece) {
  return `<section class="ip-sec">
    <div class="ip-row"><span class="k">入點</span><span class="v tcv">${fmtFineAt(a)}</span></div>
    <div class="ip-row"><span class="k">出點</span><span class="v tcv">${fmtFineAt(b)}</span></div>
    <div class="ip-row"><span class="k">長度</span><span class="v">${filmLen(a, b)}</span></div>
    <div class="ip-btns"><button class="small danger" data-act="cutSel">✂ 剪掉這段（Delete）</button><button class="small ghost" data-act="playSel">▶ 播放</button></div>
    <div class="ip-btns"><button class="small" data-act="gainSel" data-tip="在這個範圍加一條人聲音量線，可以單獨調大聲或小聲">調整這段人聲音量</button><button class="small" data-act="retakeSel" data-tip="這段裡的字幕用麥克風重念：到補錄台錄、試聽比較，可以再取代原本的聲音">🎙 補錄這段的字幕</button><button class="small" data-act="markSel" data-tip="先標記這段的字幕講錯，之後在補錄台匯出 txt">🔖 標記講錯</button></div>
    ${piece ? '<p class="ip-note">這段是用分割（B）切出來的。剪掉之後播放會直接跳過。</p>' : '<p class="ip-note">按 I／O 可以用播放頭設入點、出點。</p>'}
  </section>`;
}
function joinButtons(p) {
  const j = joinFor(app.edit, p);
  const type = j?.type || 'none';
  return `<div class="seg-btns">${JOIN_TYPES.map(([v, l]) => `<button data-act="join" data-v="${v}" class="${v === type ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${type === 'dip' ? `<div class="ip-row"><label>過黑長度</label><span class="v"><input type="number" data-f="joinDur" min="0.05" max="2" step="0.05" value="${j.dur ?? DIP_DEFAULT}" style="width:80px"> 秒</span></div>` : ''}
    <p class="ip-note">過黑＝很快變黑再亮（換段落）；放大＝接點後畫面放大 1.08 倍到下一個剪接點（講解跳接常用）。</p>
    <div class="ip-btns"><button class="small ghost" data-act="tryJoin">▶ 試看這個接點</button></div>`;
}
function inspJoin(p) { return `<section class="ip-sec"><h3>轉場</h3>${joinButtons(p)}</section>`; }
function inspGain(i) {
  const g = app.edit.gains[i];
  return `<section class="ip-sec">
    ${sliderRow('音量', 'gainDb', g.db, { out: fmtDb(g.db), tip: '這段人聲比整條的人聲音量再加減多少' })}
    <div class="ip-row"><span class="k">實際</span><span class="v">${fmtDb(r2(app.edit.volume.voice + g.db))}（人聲 ${fmtDb(app.edit.volume.voice)} ${g.db >= 0 ? '＋' : '−'} ${Math.abs(g.db)} dB）</span></div>
    <div class="ip-btns"><button class="small danger" data-act="gainDel">刪除這段音量調整（Delete）</button><button class="small ghost" data-act="gainPlay">▶ 播放</button></div>
    <p class="ip-note">在時間軸上拖黃線調大小、拖兩端的圓點調範圍。</p>
  </section>`;
}

// 屬性面板的事件
function setPath(obj, path, v) {
  const o = clone(obj);
  let cur = o;
  for (let i = 0; i < path.length - 1; i++) cur = cur[path[i]];
  cur[path[path.length - 1]] = v;
  return o;
}
// 邊打字邊看：完成影片預覽（播放器 iframe）裡這段的舊字直接換成新字（靜態：逐字動畫、精確版面要存檔後重新產生）。
//   找的順序：這個欄位上次換過的元素（清空再打也找得到）→ 效果標了 data-live="<變數>" 的那一格（數字滾輪這種一位一格的，整格換成字）
//   → froms（畫面上可能的舊字：上一次打的、上次存檔的）最深一層字剛好相同的元素，不找 data-live 格子裡面（「1」會對到滾輪的一格）。
//   播放頭不在這段就跳到完成態
const livePlain = (s) => richPlain(s).replace(/\s+/g, '');
function livePatch(id, froms, to, rich, path = []) {
  if (app.mode !== 'player' || !player.ready) return;
  let host = null;
  try { host = player.p?.iframeElement?.contentDocument?.getElementById(`el-${id}`) || null; } catch { /* 不同源時讀不到 */ }
  if (!host) return;
  const key = JSON.stringify(path), field = path[0] === 'vars' && path.length === 2 ? String(path[1]) : '';
  let hits = path.length ? [...host.querySelectorAll(`[data-live-key="${CSS.escape(key)}"]`)] : [];
  if (!hits.length && field) hits = [...host.querySelectorAll(`[data-live="${CSS.escape(field)}"]`)];
  for (const from of froms) {
    if (hits.length) break;
    const want = typeof from === 'string' ? livePlain(from) : '';
    if (!want) continue;
    hits = [...host.querySelectorAll('*')].filter((e) => !e.closest('[data-live]') && livePlain(e.textContent) === want && ![...e.children].some((c) => livePlain(c.textContent) === want));
  }
  if (!hits.length) return;
  for (const e of hits) {
    if (path.length) e.dataset.liveKey = key;
    if (rich) e.innerHTML = esc(to).replace(/\*\*(.+?)\*\*/g, '<span class="sc-kw">$1</span>').replace(/(?<!:)\/\//g, '<br>');
    else e.textContent = to;
  }
  const it = app.itemsView.find((x) => x.id === id);
  if (it && (app.t < it.start || app.t > it.end)) app.seek(Math.max(it.start, it.end - 0.6));
}
function onInspInput(e) {
  const el = e.target;
  const s = app.selection;
  const f = el.dataset.f;
  const num = Number(el.value);
  const outEl = (k) => $(`#inspBody [data-out="${k}"]`);
  if (f?.startsWith('vol.')) { const k = f.slice(4); mutate(() => { app.edit.volume[k] = num; }, { coalesce: f }); outEl(f).textContent = fmtDb(num); outEl(f).classList.toggle('changed', num !== 0); app.loud = null; return; }
  if (f === 'bedVol') { if (!bedHasMusic(app.bedView)) return; mutate(() => { app.bedVol = clamp(Math.round(num), ...BED_VOL); }, { coalesce: f }); renderHeads(); outEl(f).textContent = fmtDb(app.bedVol); outEl(f).classList.toggle('changed', app.bedVol !== 0); return; }
  if (f === 'look.color' || f === 'look.slim' || f === 'look.beauty' || f === 'look.belly') {
    const k = f.slice(5);
    mutate(() => { app.look = { ...lookEff(), [k]: r2(num) }; }, { coalesce: f });
    outEl(f).textContent = lookOut(k, num); outEl(f).classList.toggle('changed', r2(num) !== lookKit()[k]);
    return;
  }
  if (f === 'capSize') { outEl(f).textContent = `${num} px`; outEl(f).classList.toggle('changed', num !== CAP_SIZE.def); setCap({ size: num }, { coalesce: f, inspector: false }); return; }
  if (f === 'capLift') { outEl(f).textContent = describeLift(num); outEl(f).classList.toggle('changed', num !== 0); setCap({ lift: num }, { coalesce: f, inspector: false }); return; }
  if (f === 'capFont') { setCap({ font: el.value }); return; }
  if (f === 'coverHold' || f === 'coverFade') {   // 126 片頭封面：播放頭帶到漸隱前一點點，馬上看得到
    const k = f === 'coverHold' ? 'hold' : 'fade';
    setCover({ [k]: num }, { coalesce: f }); outEl(f).textContent = coverOut(num); outEl(f).classList.toggle('changed', num !== COVER[k]); outEl('coverLen').textContent = coverLen();
    app.seek(f === 'coverHold' ? app.startAt() : -app.edit.cover.fade / 2);
    return;
  }
  if (f === 'coverFadeOn') { setCover({ fade: el.checked ? COVER.fade : 0 }, { inspector: true }); app.seek(el.checked ? -app.edit.cover.fade / 2 : app.startAt()); return; }
  if (f === 'endQuote') { const v = el.value.trim(); mutate(() => { app.endText = { ...app.endText, quote: v || null }; }, { coalesce: f }); if (app.t <= app.dur) app.seek(app.dur + ENDING_SHOW_AT); return; }   // 082 打字就帶到片尾卡（金句打完那一格），馬上看得到
  if (f === 'endLs') { setEndBox({ lineSpacing: num }, { coalesce: f }); endOuts(); outEl(f).classList.toggle('changed', quoteLineSpacing(num) !== QUOTE.lineSpacing); if (app.t <= app.dur) app.seek(app.dur + ENDING_SHOW_AT); return; }   // 082 行間距（剪映的單位）
  if (f === 'endGap') { setEndBox({ gap: num }, { coalesce: f }); endOuts(); outEl(f).classList.toggle('changed', quoteGap(num) !== QUOTE.gap); if (app.t <= app.dur) app.seek(app.dur + ENDING_SHOW_AT); return; }   // 082 段落間距（行）
  if (f === 'endW') { const b = endBox(); setEndBox({ w: num, size: b.size }, { coalesce: f }); endOuts(); outEl(f).classList.toggle('changed', 'w' in app.endText); if (app.t <= app.dur) app.seek(app.dur + ENDING_SHOW_AT); return; }   // 082 框寬
  if (f === 'endSize') { outEl(f).classList.toggle('changed', num !== QUOTE.size); const b = endBox(); setEndBox({ size: num, ...('w' in app.endText ? { w: Math.round((b.width * num) / b.size) } : {}) }, { coalesce: f }); endOuts(); if (app.t <= app.dur) app.seek(app.dur + ENDING_SHOW_AT); return; }
  if (f === 'endMotion') { if (!endMotions().some((m) => m.id === el.value)) return; mutate(() => { app.endMotion = el.value; }, { inspector: true }); if (app.t <= app.dur) app.seek(app.dur + 0.4); return; }   // 077 選了就把播放頭帶到片尾卡，馬上看得到
  if (f === 'capDefault') { app.capDefault = el.checked; if (el.checked) pushCapDefault(); return; }
  if (f === 'level') { mutate(() => { app.edit.level = el.checked; }); return; }
  if (f === 'fadeIn' || f === 'fadeOut') { mutate(() => { app.edit[f] = num; }, { coalesce: f }); outEl(f).textContent = num ? `${num.toFixed(1)} 秒` : '不淡'; return; }
  if (f === 'sfxVolume' && s) { setSeg(s.id, { sfxVolume: num === 0 ? undefined : num }, { coalesce: `sfxv-${s.id}` }); outEl(f).textContent = fmtDb(num); return; }
  if (f === 'mediaVol' && s) { setSeg(s.id, { volume: num }, { coalesce: `mv-${s.id}` }); outEl(f).textContent = fmtDb(num); return; }
  if (f === 'gainDb' && s) { mutate(() => { app.edit.gains[s.id].db = num; }, { coalesce: `g-${s.id}` }); outEl(f).textContent = fmtDb(num); return; }
  if (f === 'ownDb' && s?.kind === 'usfx') { setOwnSfx(s.id, { db: num }, { coalesce: `own-${s.id}` }); outEl(f).textContent = fmtDb(num); outEl(f).classList.toggle('changed', num !== 0); return; }
  if (el.id === 'capText') {
    const n = Number(el.dataset.n);
    const len = visibleLen(el.value);
    $('#capCnt').textContent = `${len > capMax() ? '⚠ ' : ''}${len} 字${len > capMax() ? `（建議 ≤ ${capMax()}）` : ''}`;
    $('#capCnt').classList.toggle('warn', len > capMax());
    if (el.value.trim()) setCue(n, { text: el.value }, { coalesce: `cap-${n}` });
    return;
  }
  if (el.dataset.path && s) {
    const path = JSON.parse(el.dataset.path);
    const sc = sceneById(s.id);
    const top = path[0];
    const prev = path.reduce((x, k) => (x == null ? x : x[k]), sc);
    const next = setPath(sc[top] || {}, path.slice(1), el.value);
    setSeg(s.id, { [top]: next }, { coalesce: `txt-${s.id}-${el.dataset.path}` });
    const decl = JSON.parse(el.dataset.decl || '{}');
    livePatch(s.id, [prev, savedAt(s.id, path)], el.value, decl.type === 'rich', path);
    const c = cnt(el.value, decl);
    const ce = el.nextElementSibling?.classList.contains('cnt') ? el.nextElementSibling : el.closest('.field')?.querySelector('.fl .cnt');
    if (ce) { ce.textContent = c.txt; ce.classList.toggle('over', c.over); }
    return;
  }
  if (el.dataset.list && s) {
    const L = JSON.parse(el.dataset.list);
    const sc = sceneById(s.id);
    const arr = clone(sc.slots[L.k]);
    const sp = splitItem(arr[L.i], L.nf);
    const cols = sp.cols.slice();
    while (cols.length <= L.col) cols.push('');
    const prev = cols[L.col];
    cols[L.col] = el.value;
    arr[L.i] = joinItem(L.nf >= 2 ? cols : [cols[0]], sp.tail);
    setSeg(s.id, { slots: { ...sc.slots, [L.k]: arr } }, { coalesce: `txt-${s.id}-${L.k}-${L.i}-${L.col}` });
    const decl = JSON.parse(el.dataset.decl || '{}'), saved = savedAt(s.id, ['slots', L.k, L.i]);
    livePatch(s.id, [prev, typeof saved === 'string' ? splitItem(saved, L.nf).cols[L.col] : null], el.value, decl.type === 'rich', ['slots', L.k, L.i, L.col]);
    const c = cnt(el.value, decl);
    const ce = el.nextElementSibling;
    if (ce?.classList.contains('cnt')) { ce.textContent = c.txt; ce.classList.toggle('over', c.over); }
  }
}
function onInspChange(e) {
  const el = e.target, f = el.dataset.f, s = app.selection;
  if (el.dataset.lookOn) {
    const k = el.dataset.lookOn, cur = lookEff();
    if (el.checked) mutate(() => { app.look = { ...cur, [k]: app.lookPrev[k] || lookKit()[k] || LOOK_ON[k] }; }, { inspector: true });
    else { app.lookPrev[k] = cur[k]; mutate(() => { app.look = { ...cur, [k]: 0 }; }, { inspector: true }); }
    return refreshFaces(0);
  }
  if (f === 'enter' || f === 'exit') setSeg(s.id, { [f]: el.value }, { inspector: true });
  else if (f === 'mediaIn') {
    const v = Math.max(0, Number(el.value) || 0);
    const it = app.itemsView.find((x) => x.id === s.id), m = app.mediaSeg(s.id);
    if (it && m?.info?.dur && v + (it.end - it.start) * (it.speed || 1) > m.info.dur + 0.05) { toast(`素材從 ${v} 秒開始播會超過素材長度 ${m.info.dur} 秒`, 'err'); renderInspector(); return; }
    setSeg(s.id, { in: r2(v) }, { inspector: true });
  } else if (f === 'capStart' || f === 'capEnd') {
    const t = parseTC(el.value);
    if (t == null) { toast('看不懂這個時間：寫成 00:00:12:05 或 12.2', 'warn'); renderInspector(); return; }
    setCue(s.id, f === 'capStart' ? { start: r3(roughT(t)) } : { end: roughEndT(t) });
    renderInspector();
  } else if (f === 'ownAt') {
    const o = parseTC(el.value), t = o == null ? null : roughT(o);
    if (t == null || t > app.dur) { toast(t == null ? '看不懂這個時間：寫成 00:00:12:05 或 12.2' : '超過影片長度了', 'warn'); renderInspector(); return; }
    setOwnSfx(s.id, { at: t });
    renderInspector();
  } else if (f === 'joinDur') {
    const p = app.points.find((q) => Math.abs(q.at - (s.kind === 'join' ? s.id : app.edit.cuts[s.id]?.[0])) < 1e-6);
    if (p) setJoin(p, 'dip', Number(el.value) || DIP_DEFAULT);
  } else if (el.id === 'capText' || el.dataset.path || el.dataset.list) renderCapButtons();
  if (f === 'look.slim' || f === 'look.color' || f === 'look.beauty' || f === 'look.belly') { renderInspector(); refreshFaces(0); }
  if (el.type === 'range') el.blur();
}
function onInspClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  if (b.classList.contains('is-disabled')) { if (b.dataset.why) toast(b.dataset.why, 'warn', 3500); return; }
  const act = b.dataset.act, s = app.selection;
  const it = s ? app.itemsView.find((x) => x.id === s.id) : null;
  switch (act) {
    case 'loud': return normalizeVoice();
    case 'build': return buildFromButton();   // 058 講者區那顆小的「更新預覽」
    case 'rqOpen': setRequestsOpen(true); setTimeout(() => $('#rqNote')?.focus(), 20); return;
    case 'gapReq': setRequestsOpen(true); break;
    case 'lookReset': mutate(() => { app.look = null; }, { inspector: true }); return refreshFaces(0);
    case 'theme': mutate(() => { app.theme = normTheme(b.dataset.v); }, { inspector: true }); return;
    case 'capLook': return setCap({ look: b.dataset.v });
    case 'capWeight': return setCap({ weight: Number(b.dataset.v) });
    case 'capReset': return setCap({ ...CAP_DEFAULT });
    case 'endBox0': return endBox0();
    case 'capLift0': return setCap({ lift: 0 });
    case 'bulk': return bulkJoins(b.dataset.v);
    case 'restore': return restoreCut(Number(b.dataset.i));
    case 'gocut': { const c = app.edit.cuts[Number(b.dataset.i)]; app.select({ kind: 'cut', id: Number(b.dataset.i) }); app.seek(c[0]); timeline.ensureVisible(c[0], false); return; }
    case 'tryCut': { const c = app.edit.cuts[Number(b.dataset.i)]; return playFrom(c[0] - 2, c[1] + 2); }
    case 'find': return openFind();
    case 'capSplit': return splitCue();
    case 'capMerge': return mergeCue();
    case 'capDel': return deleteCue();
    case 'capInsAfter': return insertCue('after');
    case 'capInsBefore': return insertCue('before');
    case 'capPlay': { const c = selectedCue(); if (c) playFrom(c.start, c.end); return; }
    // 093 補錄：選的字幕（或入出點範圍裡的字幕）加進補錄台，換到那一頁那一處
    // capFlag＝標記這一句講錯；capMark 是 091 的「重點」開關（同名的話先對到的贏，「重點」會變成標記講錯）
    case 'capFlag': case 'markSel': {
      const list = act === 'capFlag' ? [selectedCue()].filter(Boolean) : app.cues.filter((c) => c.end > app.sel.a && c.start < app.sel.b);
      if (!list.length) return;
      fetch('/api/retake/manual', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: list[0].n, to: list[list.length - 1].n, mark: true }) })
        .then((r) => r.json().then((j) => { if (!r.ok) throw new Error(j.message); b.textContent = '✓ 已標記'; toast(`已標記（共 ${j.summary?.marked ?? 1} 處）：到補錄台按「匯出標記 txt」`, 'ok', 3500); }))
        .catch((er) => toast(`標記不了：${er.message}`, 'warn', 4000));
      return;
    }
    case 'capRetake': case 'retakeSel': {
      const list = act === 'capRetake' ? [selectedCue()].filter(Boolean) : app.cues.filter((c) => c.end > app.sel.a && c.start < app.sel.b);
      if (!list.length) return;
      fetch('/api/retake/manual', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: list[0].n, to: list[list.length - 1].n }) })
        .then((r) => r.json().then((j) => { if (!r.ok) throw new Error(j.message); location.href = `/retake#${j.id}`; }))
        .catch((e) => alert(`加不進補錄台：${e.message}`));
      return;
    }
    case 'capMark': return toggleMark();
    case 'capWordDel': return dropWord(Number(b.dataset.n), b.dataset.w);
    case 'capStyle': return showCapStyle();
    case 'spkEdit': return openSpeakerDialog(null);
    case 'marksShow': marksOnly = markedCount() > 0; return setSide('cues');
    case 'playItem': if (it) playFrom(it.start, it.end); return;
    case 'coverPlay': playFrom(app.startAt()); return;
    case 'coverPage': location.href = '/cover'; return;
    case 'seekAt': { const t = Number(b.dataset.t); app.seek(t); timeline.ensureVisible(t, false); if (app.server?.preview?.built && app.mode !== 'player' && app.server.preview.player?.available) setMode('player', { focus: t }); return; }
    case 'playerItem': if (it) setMode('player', { focus: it.start + 0.3 }); return;
    case 'sfxMute': return toggleSfxMute(s.id);
    case 'sfxSwap': return menuBelow(b, soundItems(segSoundNow(s.id), (name) => swapSegSfx(s.id, name)), '換一顆音效', e.detail === 0);
    case 'sfxRestore': return restoreSegSfx(s.id);
    case 'sfxAdjReset': { const keys = app.sfxView.filter((m) => m.segId === s.id && m.key && adjMoved(app.edit, m.key)).map((m) => m.key); mutate(() => { for (const k of keys) setAdj(app.edit, k, { shift: 0, trimIn: 0, trimOut: 0 }); }, { inspector: true }); return; }
    case 'cueOff': return toggleCueOff(s.id);
    case 'cuePlay': return playSound(app.sfxView.find((m) => m.key === s.id).name);
    case 'ownTrimReset': return resetOwnTrim(s.id);
    case 'ownSwap': return menuBelow(b, soundItems(app.edit.sfx[s.id].sound, (name) => swapOwnSfx(s.id, name)), '換一顆音效', e.detail === 0);
    case 'ownPlay': { const x = app.edit.sfx[s.id]; return playSound(x.sound, x.db || 0); }
    case 'ownDel': return removeOwnSfx(s.id);
    case 'selItem': { const sc = sceneById(b.dataset.id); return app.select({ kind: segType(sc) === 'media' ? 'media' : 'item', id: b.dataset.id }); }
    case 'spZone': case 'spRate': case 'spCut': case 'spFreeze': case 'spJoin': case 'spReset': return speedAction(act, b, s);
    case 'mediaVolOn': { const sc = sceneById(s.id); return setSeg(s.id, { volume: sc.volume == null ? 0 : null }, { inspector: true }); }
    case 'listDel': return listDel(b.dataset.k, Number(b.dataset.i));
    case 'cutSel': return deleteSelection();
    case 'playSel': return s.kind === 'piece' ? (() => { const p = app.pieces.find((q) => q.key === s.id); playFrom(p.a, p.b); })() : playFrom(app.sel.a, app.sel.b);
    case 'gainSel': return addGainForSelection();
    case 'join': { const p = s.kind === 'join' ? app.points.find((q) => Math.abs(q.at - s.id) < 1e-6) : app.points.find((q) => q.kind === 'cut' && Math.abs(q.at - app.edit.cuts[s.id][0]) < 1e-6); if (p) setJoin(p, b.dataset.v); renderInspector(); return; }
    case 'tryJoin': { const p = s.kind === 'join' ? app.points.find((q) => Math.abs(q.at - s.id) < 1e-6) : app.points.find((q) => q.kind === 'cut' && Math.abs(q.at - app.edit.cuts[s.id][0]) < 1e-6); if (p) playFrom(p.at - 2, p.end + 2); return; }
    case 'gainDel': mutate(() => { app.edit.gains.splice(s.id, 1); }); app.select(null); return;
    case 'gainPlay': { const g = app.edit.gains[s.id]; return playFrom(g.from, g.to); }
    default:
  }
}
function listDel(k, i) {
  const s = app.selection, sc = sceneById(s.id);
  const arr = clone(sc.slots[k]);
  arr.splice(i, 1);
  setSeg(s.id, { slots: { ...sc.slots, [k]: arr } }, { inspector: true });
}
function setJoin(p, type, dur) {
  mutate(() => {
    app.edit.joins = app.edit.joins.filter((j) => !(Math.abs(j.at - p.at) <= JOIN_TOL || Math.abs(j.at - p.end) <= JOIN_TOL));
    if (type === 'dip') app.edit.joins.push({ at: r3(p.at), type: 'dip', dur: r3(clamp(dur ?? DIP_DEFAULT, 0.05, 2)) });
    else if (type === 'punch') app.edit.joins.push({ at: r3(p.at), type: 'punch' });
    app.edit.joins.sort((x, y) => x.at - y.at);
  }, { inspector: true });
}
function bulkJoins(kind) {
  if (!app.points.length) { toast('目前沒有剪接點', 'warn'); return; }
  mutate(() => {
    if (kind === 'none') app.edit.joins = [];
    else if (kind === 'dip') app.edit.joins = app.points.map((p) => ({ at: r3(p.at), type: 'dip', dur: DIP_DEFAULT }));
    else if (kind === 'alt') app.edit.joins = app.points.filter((_, i) => i % 2 === 1).map((p) => ({ at: r3(p.at), type: 'punch' }));
  }, { inspector: true });
}
async function normalizeVoice() {
  const tt = toast('量人聲響度中…', 'ok', 0, { busy: true });
  const r = await api('POST', '/api/loudness', { cuts: app.edit.cuts });
  tt.close();
  if (!r.ok) { app.loud = { error: r.data?.message || '量不到響度' }; renderInspector(); return; }
  app.loud = r.data;
  mutate(() => { app.edit.volume.voice = r.data.suggest; }, { inspector: true });
  toast(`人聲調了 ${fmtDb(r.data.suggest)}，達到 YouTube 常用的音量`, 'ok', 4000);
}
function addGainForSelection() {
  let a, b;
  if (app.selection?.kind === 'piece') { const p = app.pieces.find((q) => q.key === app.selection.id); a = p.a; b = p.b; } else { a = app.sel.a; b = app.sel.b; }
  if (a == null || b == null || b - a < 0.1) { toast('先在時間軸拖曳選一段範圍', 'warn'); return; }
  if (app.edit.gains.some((g) => g.from < b - 0.0005 && g.to > a + 0.0005)) { toast('這個範圍和已有的人聲音量調整重疊 → 先刪掉或縮小舊的', 'warn', 4000); return; }
  mutate(() => { app.edit.gains.push({ from: r3(a), to: r3(b), db: 3 }); });
  const i = app.edit.gains.findIndex((g) => Math.abs(g.from - a) < 0.001);
  app.sel = { a: null, b: null };
  app.select({ kind: 'gain', id: i }, { lane: 'voice' });
  toast('已加一段人聲音量 +3 dB：拖黃線調大小', 'ok', 3000);
}
function deleteSelection() {
  const s = app.selection;
  if (!s && selValid()) return cutRange(app.sel.a, app.sel.b);
  if (!s) { toast('先選一個東西：點主軌片段、字幕、剪掉的範圍或音效，或拖曳選範圍', 'warn', 3500); return; }
  switch (s.kind) {
    case 'piece': { const p = app.pieces.find((q) => q.key === s.id); return cutRange(p.a, p.b); }
    case 'range': return cutRange(app.sel.a, app.sel.b);
    case 'cut': return restoreCut(s.id);
    case 'cue': return deleteCue();
    case 'gain': mutate(() => { app.edit.gains.splice(s.id, 1); }); return app.select(null);
    case 'sfx': return s.key && s.key !== s.id ? toggleCueOff(s.key) : toggleSfxMute(s.id);
    case 'msfx': return toggleCueOff(s.id);
    case 'usfx': return removeOwnSfx(s.id);
    case 'join': { const p = app.points.find((q) => Math.abs(q.at - s.id) < 1e-6); if (p) setJoin(p, 'none'); return; }
    case 'media': case 'item': toast('字卡、動畫和素材不能在這裡刪 → 要拿掉請寫進修改單；只想不要它的聲音，可以把音效或原聲靜音', 'warn', 4500); return;
    default:
  }
}

// ---------- 時間軸互動（timeline.js 呼叫）----------
const snapT = (t, e, opts) => timeline.snap(t, e, opts);
function lockedToast(lane) { toast(`「${TRACK_NAMES[lane]}」軌已鎖定 → 點軌頭的鎖頭解鎖`, 'warn', 2500); }
// 選到時間軸上的那個東西、播放頭移過去（點一下、按右鍵都走這裡）
function selectHit(h) {
  const lane = h.lane;
  app.selLane = lane;
  app.seek(h.t);
  switch (h.kind) {
    case 'item': return app.select({ kind: 'item', id: h.item.id }, { lane });
    case 'media': case 'mediaL': case 'mediaR': case 'mediaVol': return app.select({ kind: 'media', id: h.item.id }, { lane });
    case 'join': return app.select({ kind: 'join', id: h.point.at }, { lane });
    case 'cut': case 'cutEdge': return app.select({ kind: 'cut', id: h.cutIndex ?? h.cut.i }, { lane });
    case 'piece': return app.select({ kind: 'piece', id: h.piece.key }, { lane });
    case 'cue': case 'capEdge': return app.select({ kind: 'cue', id: h.cue.n }, { lane });
    case 'gainVol': case 'gainEdge': case 'gainBody': return app.select({ kind: 'gain', id: h.gain }, { lane });
    case 'sfx': return app.select({ kind: 'sfx', id: h.sfx.segId, key: h.sfx.key }, { lane });
    case 'msfx': return app.select({ kind: 'msfx', id: h.sfx.key }, { lane });
    case 'usfx': return app.select({ kind: 'usfx', id: h.sfx.user }, { lane });
    case 'noCard': return app.select({ kind: 'gap', id: gapId(h.span[0]) }, { lane });
    case 'bed': app.folds.sound = true; app.select(null, { lane }); return revealBedSlider();
    // 076 片尾配樂、片尾卡：只能看；選起來（方塊亮白框）、說怎麼改
    case 'outro': app.selLane = 'outro'; app.select(null, { lane: 'outro' }); return toast(outroTip().split('\n').slice(0, 2).join('　'), 'ok', 6000);
    case 'cover': return app.select({ kind: 'cover', id: 'cover' }, { lane: 'cover' });   // 126 右邊「屬性」改停幾秒、要不要漸隱
    case 'ending': return app.select({ kind: 'ending', id: 'ending' }, { lane: 'ending' });   // 右邊「屬性」出片尾卡的設定（文字動畫）
    default: return app.select(null, { lane });
  }
}
app.tlClick = (h, e) => {
  const lane = h.lane;
  app.selLane = lane;
  if (h.kind === 'cover') return selectHit(h);   // 126 片頭封面那幾秒不能切
  if (h.kind === 'ending') return selectHit(h);   // 076 片尾卡那幾秒不能切
  if (app.tool === 'split' && (lane === 'main' || lane === 'voice')) { splitMain(snapT(h.t, e).t); return; }
  if (app.tool === 'split' && lane === 'cap' && h.cue) { app.seek(h.t); app.select({ kind: 'cue', id: h.cue.n }, { lane }); splitCue(); return; }
  selectHit(h);
};
app.tlDouble = (h) => {
  if (h.kind === 'cue') openCapEditor(h.cue.n);
  else if (h.kind === 'gap') { if (app.trackLocked('cap')) return lockedToast('cap'); insertCue('after', null, h.t); }
  else if (h.kind === 'msfx' || (h.kind === 'sfx' && isExtra(h.sfx))) toggleCueOff(h.sfx.key);
  else if (h.kind === 'sfx') toggleSfxMute(h.sfx.segId);
  else if (h.kind === 'item' || h.kind === 'media') { const it = h.item; app.seek(it.start); }
};
const MOOD_ZH = { quote: '金句', turn: '反轉', pain: '痛點', win: '解法', land: '落定' };
app.tlTip = (h) => {
  const lk = app.trackLocked(h.lane) ? '\n這條軌已鎖定' : '';
  switch (h.kind) {
    case 'item': return `${h.item.title || h.item.id}\n${h.item.type === 'custom' ? customKind(sceneById(h.item.id)) : TYPE_ZH[h.item.type] || ''}　${spanAt(h.item.start, h.item.end)}　${h.item.id}${tipMotion(h.item)}${app.authorFlags?.has(h.item.id) ? '\n⚠ 有事情要看（「檢查」分頁）' : ''}\n點一下看這段能改什麼`;
    case 'noCard': return `這裡只有講者，沒有字卡\n${spanAt(h.span[0], h.span[1])}\n點一下可以寫進修改單：這裡想加畫面`;
    case 'media': return `${h.item.srcName}　${h.item.id}\n${spanAt(h.item.start, h.item.end)}（${filmLen(h.item.start, h.item.end)}）${tipMotion(h.item)}\n拖中間移動、拖兩邊裁剪${lk}`;
    case 'mediaL': return `拖曳裁剪起點（素材內容不跑）${lk}`;
    case 'mediaR': return `拖曳裁剪終點${lk}`;
    case 'mediaVol': return `原聲音量 ${h.item.volume == null ? '靜音' : fmtDb(h.item.volume)}：上下拖${lk}`;
    case 'head': return `拖進來裁掉片頭${lk}`;
    case 'tail': return `拖進來裁掉片尾${lk}`;
    case 'cutEdge': return `拖曳調整剪掉的範圍${lk}`;
    case 'cut': { return `在 ${cutAtText(app.edit.cuts[h.cutIndex])}\n點選後按 Delete 恢復`; }
    case 'join': { const j = joinFor(app.edit, h.point); return `剪接點 ${fmtAt(h.point.at)}（${KIND_ZH[h.point.kind]}）\n轉場：${(JOIN_TYPES.find(([v]) => v === (j?.type || 'none')) || [])[1]}　點一下更改`; }
    case 'piece': return `主軌片段 ${spanAt(h.piece.a, h.piece.b)}\n點選後按 Delete 剪掉；拖曳選範圍${app.voiceOnly.some(([a, b]) => h.t >= a && h.t <= b) ? '\n這裡只有聲音（沒有講者畫面）' : ''}`;
    case 'cue': return `第 ${h.cue.n} 句　${h.cue.text}\n${spanAt(h.cue.start, h.cue.end)}　${visibleLen(h.cue.text)} 字${app.isMark(h.cue.n) ? '　重點字幕' : app.hasWords(h.cue.n) ? `　重點：${app.wordsOf(h.cue.n).join('、')}` : ''}\n雙擊直接改字`;
    case 'capEdge': return `拖曳調整第 ${h.cue.n} 句的${h.edge ? '結束' : '開始'}時間${lk}`;
    case 'gap': return `空檔 ${fmtSec(h.gap.hi - h.gap.lo)}：雙擊新增一句字幕`;
    case 'gainVol': return `這段人聲 ${fmtDb(app.edit.gains[h.gain].db)}：上下拖${lk}`;
    case 'gainEdge': return `拖曳調整範圍${lk}`;
    case 'voiceVol': return `人聲音量 ${fmtDb(app.edit.volume.voice)}：上下拖整條${selValid() && h.t >= app.sel.a && h.t <= app.sel.b ? '\n（在選取範圍裡拖＝只調這一段）' : ''}${lk}`;
    case 'voiceBody': return '拖曳選一段範圍（剪掉或單獨調音量）';
    case 'bed': return bedTip() + lk;
    case 'outro': return outroTip();
    case 'ending': return endingTip();
    case 'cover': return `片頭封面 ${fmtSec(app.lead)}（停 ${coverOut(app.edit.cover.hold)}${app.edit.cover.fade > 0 ? `、漸隱 ${coverOut(app.edit.cover.fade)}` : '、不漸隱'}），這幾秒沒有聲音\n點一下在右邊「屬性」改幾秒、要不要漸隱`;
    case 'mood': return `情緒點：${h.mood.zh}${h.mood.sfx ? `　音效「${h.mood.sfx}」` : h.mood.off ? '（不出聲）' : `（讓位給更強的音效${h.mood.dropped ? `，原本是 ${h.mood.dropped}` : ''}）`}${h.mood.zoom ? '　講者推近' : ''}\n要改：分鏡表的「情緒點」勾選表，或跟 AI 說（寫進修改單）`;
    case 'sfx': if (h.edge != null) return sfxEdgeTip(h) + lk; return `${h.sfx.segId} 的${h.sfx.main ? '主' : '附加'}音效「${h.sfx.name}」${h.sfx.muted ? '（靜音）' : h.sfx.db != null ? ` ${fmtDb(r2(h.sfx.db))}` : ''}${sfxAdjTip(h.sfx)}\n${h.sfx.key ? '左右拖改時間、拖兩端裁剪、' : ''}上下拖調這段音量、${isExtra(h.sfx) ? 'Delete 刪掉這一顆' : '雙擊靜音；按右鍵換一顆'}${lk}`;
    case 'usfx': { if (h.edge != null) return sfxEdgeTip(h) + lk; const x = app.edit.sfx[h.sfx.user]; return `自己加的音效「${soundZh(x.sound)}」　${fmtAt(x.at)}　${fmtDb(x.db || 0)}${sfxAdjTip(h.sfx)}\n左右拖改時間、拖兩端裁剪、上下拖調音量；Delete 移除、按右鍵換一顆${lk}`; }
    case 'msfx': if (h.edge != null) return sfxEdgeTip(h) + lk; return `情緒點「${h.sfx.moodZh}」的音效「${h.sfx.name}」${sfxAdjTip(h.sfx)}\n左右拖改時間、拖兩端裁剪、Delete 刪掉${h.sfx.muted ? '（已刪掉，再按一次放回來）' : ''}${lk}`;
    default: return null;
  }
};
app.tlDown = (h, e) => {
  const lane = h.lane;
  if (app.tool === 'split') return null;
  const editKinds = ['mediaL', 'mediaR', 'media', 'mediaVol', 'head', 'tail', 'cutEdge', 'capEdge', 'gainVol', 'gainEdge', 'voiceVol', 'sfx', 'usfx', 'msfx'];
  if (editKinds.includes(h.kind) && app.trackLocked(lane)) { return { move: () => null, up: (moved) => { if (moved) lockedToast(lane); } }; }
  if (editKinds.includes(h.kind) && app.historyBusy) { historyBlocked(); return { move: () => null, up: () => {} }; }
  switch (h.kind) {
    case 'mediaL': case 'mediaR': case 'media': return dragMedia(h, e);
    case 'mediaVol': return dragMediaVol(h);
    case 'head': case 'tail': return dragHeadTail(h.kind);
    case 'cutEdge': return dragCutEdge(h.cut.i, h.cut.edge);
    case 'capEdge': return dragCapEdge(h.cue, h.edge);
    case 'gainVol': return dragGainVol(h.gain);
    case 'gainEdge': return dragGainEdge(h.gain, h.edge);
    case 'voiceVol': return selValid() && h.t >= app.sel.a && h.t <= app.sel.b ? dragNewGain() : dragVoiceVol();
    case 'sfx': return h.edge != null ? dragSfxEdge(h) : dragSfx(h);
    case 'usfx': return h.edge != null ? dragSfxEdge(h) : dragOwnSfx(h);
    case 'msfx': return h.edge != null ? dragSfxEdge(h) : dragSfxMove(h);
    case 'piece': case 'voiceBody': case 'cut': case 'gainBody': return dragRange(h.t, e);
    default: return null;
  }
};
function dragRange(t0, e0) {
  const s0 = snapT(t0, e0).t;
  return {
    move(t, y, e) {
      const s = snapT(t, e, { exclude: [] }).t;
      app.setSelection(Math.min(s0, s), Math.max(s0, s), { live: true });
      return `${spanFineAt(app.sel.a, app.sel.b)}（${filmLen(app.sel.a, app.sel.b)}）`;
    },
    up(moved) { if (moved) { app.setSelection(app.sel.a, app.sel.b); renderCapButtons(); } },
  };
}
function dragMedia(h, e0) {
  const id = h.item.id, sc0 = clone(sceneById(id)), it = h.item;
  const mode = h.kind === 'mediaL' ? 'L' : h.kind === 'mediaR' ? 'R' : 'M';
  const speed = Number.isFinite(sc0.speed) ? sc0.speed : 1, in0 = Number.isFinite(sc0.in) ? sc0.in : 0;
  const srcDur = it.mediaKind === 'image' ? null : it.srcDur;
  const s0 = it.start, e0t = it.end, grab = h.t;
  const isImg = it.mediaKind === 'image';
  const speedy = sc0.retime != null || sc0.hold != null;   // 有變速、定格：裁剪時畫面內容不跑、每一區的速度不變
  const model0 = speedy ? speedModel(sc0, e0t - s0, s0, it.knots) : null;
  const rate0 = model0?.zones[0].rate ?? speed;
  app.gestureBegin();
  app.select({ kind: 'media', id }, { lane: 'media' });
  const refFor = (snap, kindWanted) => (snap && (snap.kind === 'cueStart' || snap.kind === 'cueEnd') ? `#${snap.n}${snap.kind === 'cueEnd' ? 'e' : ''}` : null);
  return {
    move(t, y, e) {
      let ns = s0, ne = e0t, fromRef = null, toRef = null;
      if (mode === 'L') {
        const r = snapT(t, e, { exclude: [s0] });
        ns = r.t;
        const lo = Math.max(0, isImg ? 0 : speedy ? (rate0 > 0 ? s0 - model0.start / rate0 : 0) : s0 - in0 / speed), hi = e0t - 1;
        if (ns < lo || ns > hi) { ns = clamp(ns, lo, hi); timeline.snapLine = null; } else fromRef = refFor(r.snap);
      } else if (mode === 'R') {
        const r = snapT(t, e, { exclude: [e0t] });
        ne = r.t;
        const hi = Math.min(app.dur, srcDur && !speedy ? s0 + (srcDur - in0) / speed : Infinity), lo = s0 + 1;
        if (ne < lo || ne > hi) { ne = clamp(ne, lo, hi); timeline.snapLine = null; } else toRef = refFor(r.snap);
      } else {
        const dt = t - grab;
        const len = e0t - s0;
        let cs = s0 + dt;
        const rs = snapT(cs, e, { exclude: [s0, e0t] });
        if (rs.snap) { cs = rs.t; fromRef = refFor(rs.snap); }
        else { const re = snapT(cs + len, e, { exclude: [s0, e0t] }); if (re.snap) { cs = re.t - len; toRef = refFor(re.snap); } }
        if (cs < 0 || cs + len > app.dur) { cs = clamp(cs, 0, app.dur - len); fromRef = null; toRef = null; timeline.snapLine = null; }
        ns = cs; ne = cs + len;
      }
      ns = r2(ns); ne = r2(ne);
      const sc = { ...sceneById(id) };
      if (mode !== 'R') {
        if (fromRef && Math.abs((refTime(fromRef, app.cues) ?? -1) - ns) < 0.006) { sc.from = fromRef; const n = parseRef(fromRef).n; const c = app.cues.find((q) => q.n === n); sc.anchor = c ? anchorFor(c.text) : undefined; if (!sc.anchor) delete sc.anchor; }
        else { sc.from = ns; delete sc.anchor; }
      }
      if (mode !== 'L') {
        if (toRef && Math.abs((refTime(toRef, app.cues) ?? -1) - ne) < 0.006) sc.to = toRef; else sc.to = ne;
        delete sc.duration;
      } else if (sc.to == null && Number.isFinite(sc.duration)) { sc.to = r2(e0t); delete sc.duration; }
      let srcFrom = null;
      if (speedy && mode !== 'M') {
        const m = trimModel(model0, ns - s0, ne - ns);
        srcFrom = m.start;
        for (const [k, v] of Object.entries(fieldsOf(m, { dur: srcDur }))) { if (v === undefined) delete sc[k]; else sc[k] = v; }
      } else if (mode === 'L' && !isImg) { sc.in = r2(Math.max(0, in0 + (ns - s0) * speed)); srcFrom = sc.in; }
      const i = app.scenes.findIndex((x) => x.id === id);
      app.scenes = app.scenes.slice(); app.scenes[i] = sc;
      recompute();
      const edgeT = mode === 'R' ? ne - 1 / app.fps : ns;
      app.seek(edgeT);
      const d = (ne - ns) - (e0t - s0);
      const lab = mode === 'L' ? `起點 ${fmtFineAt(ns)}${fromRef ? `（第 ${parseRef(fromRef).n} 句）` : ''}` : mode === 'R' ? `終點 ${fmtFineAt(ne)}${toRef ? `（第 ${parseRef(toRef).n} 句）` : ''}` : `${spanFineAt(ns, ne)}${fromRef ? `（第 ${parseRef(fromRef).n} 句）` : toRef ? `（第 ${parseRef(toRef).n} 句）` : ''}`;
      return `${lab}\n長度 ${fmtSec(ne - ns)}${Math.abs(d) > 0.004 ? `（${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(2)} 秒）` : ''}${mode === 'L' && !isImg && srcFrom != null ? `\n素材從 ${r2(srcFrom)} 秒開始` : ''}`;
    },
    up(moved) { app.gestureEnd(moved); },
    cancel() { app.gestureEnd(false); },
  };
}
function dragMediaVol(h) {
  const id = h.item.id;
  app.gestureBegin();
  app.select({ kind: 'media', id }, { lane: 'media' });
  return {
    move(t, y) {
      const db = timeline.dbOfY('media', y) - app.edit.volume.media;
      const v = db <= -59.5 ? null : clamp(r2(db), -60, 12);
      const i = app.scenes.findIndex((x) => x.id === id);
      app.scenes = app.scenes.slice(); app.scenes[i] = { ...app.scenes[i], volume: v };
      recompute();
      return `原聲 ${v == null ? '靜音' : fmtDb(v)}`;
    },
    up(moved) { app.gestureEnd(moved); },
  };
}
function dragHeadTail(which) {
  app.gestureBegin();
  let idx = null;
  return {
    move(t, y, e) {
      const r = snapT(t, e);
      const minLeft = 0.5;
      if (which === 'head') {
        const tail = app.headTail().tail;
        const nt = frameSnap(clamp(r.t, 1 / app.fps, tail - minLeft));
        if (idx == null) { if (app.edit.cuts.length && app.edit.cuts[0][0] <= 0.001) idx = 0; else { app.edit.cuts.unshift([0, nt]); idx = 0; } }
        app.edit.cuts[idx][1] = Math.max(nt, app.edit.cuts[idx][0] + 1 / app.fps);
        recompute();
        app.seek(nt);
        return `片頭剪掉 ${fmtSec(nt)}（完成影片剩 ${fmt(app.outDur + app.endDur, 0)}）`;
      }
      const head = app.headTail().head;
      const nt = frameSnap(clamp(r.t, head + minLeft, app.dur - 1 / app.fps));
      const last = app.edit.cuts.length - 1;
      if (idx == null) { if (last >= 0 && app.edit.cuts[last][1] >= app.dur - 0.001) idx = last; else { app.edit.cuts.push([nt, r3(app.dur)]); idx = app.edit.cuts.length - 1; } }
      app.edit.cuts[idx][0] = Math.min(nt, app.edit.cuts[idx][1] - 1 / app.fps);
      recompute();
      app.seek(Math.max(0, nt - 1 / app.fps));
      return `片尾剪掉 ${fmtSec(app.dur - nt)}（完成影片剩 ${fmt(app.outDur + app.endDur, 0)}）`;
    },
    up(moved) { app.gestureEnd(moved); if (moved) app.select({ kind: 'cut', id: which === 'head' ? 0 : app.edit.cuts.length - 1 }, { lane: 'main' }); },
  };
}
function dragCutEdge(i, edge) {
  app.gestureBegin();
  app.select({ kind: 'cut', id: i }, { lane: 'main' });
  return {
    move(t, y, e) {
      const c = app.edit.cuts[i];
      if (!c) return null;
      const r = snapT(t, e, { exclude: [c[edge]] });
      const min = 1 / app.fps;
      const nt = frameSnap(clamp(r.t, 0, app.dur));
      if (edge === 0) { const v = Math.min(nt, c[1] - min); for (const j of app.edit.joins) if (Math.abs(j.at - c[0]) <= JOIN_TOL) j.at = v; c[0] = v; }
      else c[1] = Math.max(nt, c[0] + min);
      recompute();
      app.seek(edge === 0 ? Math.max(0, c[0] - min) : c[1]);
      return `在 ${fmtFineAt(c[0])} 剪掉 ${fmtSec(c[1] - c[0])}`;
    },
    up(moved) { app.gestureEnd(moved); },
  };
}
function dragCapEdge(cue, edge) {
  const n = cue.n;
  app.gestureBegin();
  app.select({ kind: 'cue', id: n }, { lane: 'cap' });
  const k = app.cues.findIndex((q) => q.n === n);
  const prev = app.cues[k - 1], next = app.cues[k + 1];
  return {
    move(t, y, e) {
      const c = app.cues[k];
      const r = snapT(t, e, { exclude: [edge ? c.end : c.start] });
      let v = frameSnap(r.t);
      if (edge === 0) v = clamp(v, prev ? prev.end : 0, c.end - RULES.minCue);
      else v = clamp(v, c.start + RULES.minCue, next ? next.start : app.dur);
      const op = { op: 'set', n, ...(edge === 0 ? { start: r3(v) } : { end: r3(v) }) };
      const res = applyCueOp(app.cues, op, { videoDur: app.dur });
      if (res.error) return res.error;
      app.cues = res.cues;
      pushSrtOp(op);
      recompute();
      app.seek(edge === 0 ? v : Math.max(0, v - 1 / app.fps));
      const cc = app.cues[k];
      return `第 ${n} 句 ${spanFineAt(cc.start, cc.end)}（${filmLen(cc.start, cc.end)}）`;
    },
    up(moved) { app.gestureEnd(moved); },
  };
}
function dragVoiceVol() {
  app.gestureBegin();
  return {
    move(t, y) { const v = clamp(timeline.dbOfY('voice', y), -60, 12); app.edit.volume.voice = v; recompute(); renderHeads(); return `人聲 ${fmtDb(v)}`; },
    up(moved) { app.gestureEnd(moved); },
  };
}
function dragGainVol(i) {
  app.gestureBegin();
  app.select({ kind: 'gain', id: i }, { lane: 'voice' });
  return {
    move(t, y) { const v = clamp(r2(timeline.dbOfY('voice', y) - app.edit.volume.voice), -60, 12); app.edit.gains[i].db = Math.round(v * 2) / 2; recompute(); return `這段人聲 ${fmtDb(app.edit.gains[i].db)}`; },
    up(moved) { app.gestureEnd(moved); },
  };
}
function dragNewGain() {
  const a = app.sel.a, b = app.sel.b;
  if (app.edit.gains.some((g) => g.from < b - 0.0005 && g.to > a + 0.0005)) { toast('這個範圍和已有的人聲音量調整重疊', 'warn'); return null; }
  app.gestureBegin();
  app.edit.gains.push({ from: r3(a), to: r3(b), db: 0 });
  app.edit.gains.sort((x, y) => x.from - y.from);
  const i = app.edit.gains.findIndex((g) => Math.abs(g.from - a) < 0.001);
  app.sel = { a: null, b: null };
  return {
    move(t, y) { const v = clamp(r2(timeline.dbOfY('voice', y) - app.edit.volume.voice), -60, 12); app.edit.gains[i].db = Math.round(v * 2) / 2; recompute(); return `這段人聲 ${fmtDb(app.edit.gains[i].db)}`; },
    up(moved) { app.gestureEnd(moved); app.select({ kind: 'gain', id: i }, { lane: 'voice' }); },
  };
}
function dragGainEdge(i, edge) {
  app.gestureBegin();
  app.select({ kind: 'gain', id: i }, { lane: 'voice' });
  return {
    move(t, y, e) {
      const g = app.edit.gains[i];
      const r = snapT(t, e, { exclude: [edge ? g.to : g.from] });
      const prev = app.edit.gains[i - 1], next = app.edit.gains[i + 1];
      const v = frameSnap(r.t);
      if (edge === 0) g.from = clamp(v, prev ? prev.to : 0, g.to - 0.1); else g.to = clamp(v, g.from + 0.1, next ? next.from : app.dur);
      recompute();
      return `${spanFineAt(g.from, g.to)}（${filmLen(g.from, g.to)}）`;
    },
    up(moved) { app.gestureEnd(moved); },
  };
}
// AI 配的音效（段落的）：上下拖＝調這段的音效音量；065 左右拖＝改這一顆的時間（edit.sfxAdjust）；一次只動一個方向（先動的那個）
function dragSfx(h) {
  const m = h.sfx, id = m.segId;
  const sc = sceneById(id);
  const v0 = Number.isFinite(sc?.sfxVolume) ? sc.sfxVolume : 0;
  let y0 = null, axis = null, mover = null;
  app.gestureBegin();
  return {
    move(t, y, e, px) {
      axis ??= m.key && Math.abs(px - h.x) >= Math.abs(y - h.y) ? 'time' : 'db';
      if (axis === 'time') return (mover ??= sfxMover(h))(t, e);
      if (y0 == null) y0 = y;
      const v = clamp(Math.round((v0 + (y0 - y) / 2) * 2) / 2, -60, 12);
      const i = app.scenes.findIndex((x) => x.id === id);
      const o = { ...app.scenes[i] };
      if (v === 0) delete o.sfxVolume; else o.sfxVolume = v;
      app.scenes = app.scenes.slice(); app.scenes[i] = o;
      recompute();
      return `${id} 的音效 ${fmtDb(v)}（這段的主音效＋附加音效）`;
    },
    up(moved) { app.gestureEnd(moved); if (moved) app.select({ kind: 'sfx', id, key: h.sfx.key }, { lane: 'sfx' }); },
  };
}
// 050 自己加的音效：左右拖＝改時間（吸附字幕、段落邊緣）、上下拖＝調這一顆的音量；一次只動一個方向（先動的那個）
function dragOwnSfx(h) {
  const x = app.edit.sfx[h.sfx.user];
  const at0 = x.at, db0 = x.db || 0;
  let axis = null;
  app.gestureBegin();
  return {
    move(t, y, e, px) {
      axis ??= Math.abs(px - h.x) >= Math.abs(y - h.y) ? 'time' : 'db';
      let out = false;
      if (axis === 'time') { const v = frameSnap(snapT(at0 + (t - h.t), e, { exclude: [at0], play: true }).t); out = v < 0 || v > app.dur; x.at = clamp(v, 0, app.dur); }
      else { const v = clamp(Math.round((db0 + (h.y - y) / 2) * 2) / 2, -60, 12); if (v) x.db = v; else delete x.db; }
      recompute();
      return axis === 'time' ? `${soundZh(x.sound)} ${fmtFineAt(x.at)}${cutIndexAt(x.at, app.edit.cuts) >= 0 ? '\n這裡是剪掉的範圍：不會出聲' : ''}${out ? '\n不能拖出影片' : ''}` : `${soundZh(x.sound)} ${fmtDb(x.db || 0)}`;
    },
    // 放開：照時間重排之後，選取跟著這一顆走（沒拖動＝還原，順序沒變）
    up(moved) { app.gestureEnd(moved); const i = app.edit.sfx.indexOf(x); if (moved) app.select({ kind: 'usfx', id: i >= 0 ? i : h.sfx.user }, { lane: 'sfx' }); },
  };
}
// ---------- 065 音效拖曳、裁前後 ----------
// 一顆音效開始響的地方能拖到哪裡：段落的音效不能拖出那一段（剪映素材每段一支，拖出去那支就沒有這顆；build 也會擋），其他不能拖出影片。
//   原本就在範圍外一點的（峰值對齊、提早一點開始）照原本的位置算
function sfxRange(m) {
  const it = m.segId ? app.itemsView.find((x) => x.id === m.segId) : null;
  if (!it) return { lo: 0, hi: Math.max(0, app.dur - 1 / app.fps), it: null };
  return { lo: Math.min(it.start, m.at), hi: Math.max((it.vend ?? it.end) - 1 / app.fps, m.at), it };
}
const outWhy = (it) => (it ? `\n不能拖出 ${it.id}（${spanAt(it.start, it.vend ?? it.end)}）：這顆音效跟著這一段` : '\n不能拖出影片');
// 吸附（字幕邊界、段落邊界、剪接點、播放頭；拖音效時播放頭不跟著跑，所以也算）：那一刻聽到的地方（峰值，沒被裁掉時）、方塊的頭、方塊的尾，哪個離吸附點近吸哪個
function snapSfx(s, { ti, peak, dur }, e) {
  let best = null;
  for (const v of [peak >= ti ? s - ti + peak : null, s, dur ? s + dur : null]) {
    if (v == null) continue;
    const r = snapT(v, e, { play: true });
    if (r.snap && (!best || Math.abs(r.t - v) < best.d)) best = { d: Math.abs(r.t - v), ds: r.t - v, line: timeline.snapLine };
  }
  timeline.snapLine = best?.line ?? null;
  return best ? s + best.ds : s;
}
// 左右拖 AI 配的那一顆（段落的、情緒點的）：改 edit.sfxAdjust 的 shift（比 AI 原本的位置晚幾秒）。回傳 move(t, e) → 提示文字
function sfxMover(h) {
  const m = h.sfx, key = m.key, at0 = m.at, a0 = adjOf(app.edit, key) || {}, sh0 = a0.shift || 0;
  const peak = soundConf(m.name)?.peak || 0, { lo, hi, it } = sfxRange(m);
  return (t, e) => {
    let s = snapSfx(at0 + (t - h.t), { ti: a0.trimIn || 0, peak, dur: m.len }, e), why = '';
    if (s < lo - 1e-6 || s > hi + 1e-6) { s = clamp(s, lo, hi); timeline.snapLine = null; why = outWhy(it); }
    const sh = r3(sh0 + s - at0);
    setAdj(app.edit, key, { shift: sh });
    recompute();
    return `${soundZh(m.name)}　${fmtFineAt(s)} 開始響　${Math.abs(sh) < 0.005 ? '在 AI 原本的位置' : `比原本${sh > 0 ? '晚' : '早'} ${Math.abs(sh).toFixed(2)} 秒`}${cutIndexAt(s, app.edit.cuts) >= 0 ? '\n這裡是剪掉的範圍：完成影片會在接點上響' : ''}${why}`;
  };
}
// 情緒點的音效：只能左右拖（音量跟著整支的音效音量）
function dragSfxMove(h) {
  const mover = sfxMover(h);
  app.gestureBegin();
  return { move: (t, y, e) => mover(t, e), up(moved) { app.gestureEnd(moved); } };
}
// 拖方塊的左右邊緣＝裁掉音效檔的前段／後段：方塊變短，聲音從裁點開始、到裁點停（build 在裁過的那一端加 10 ms 淡入／淡出）。
//   AI 配的寫 edit.sfxAdjust 的 trimIn／trimOut，自己加的寫那一顆的 trimIn／trimOut；裁完至少留 SFX_MIN 秒；往外拖到底＝不裁
function dragSfxEdge(h) {
  const m = h.sfx, edge = h.edge, own = m.user != null, full = m.full, x = own ? app.edit.sfx[m.user] : null;
  const a0 = own ? x : adjOf(app.edit, m.key) || {}, ti0 = a0.trimIn || 0, to0 = a0.trimOut || 0, file = m.at - ti0;   // file＝檔案的起點（rough 秒數）
  const { hi, it } = sfxRange(m);
  app.gestureBegin();
  if (own) app.select({ kind: 'usfx', id: m.user }, { lane: 'sfx' }); else if (m.segId) app.select({ kind: 'sfx', id: m.segId, key: m.key }, { lane: 'sfx' });
  return {
    move(t, y, e) {
      const r = snapT(t, e, { play: true });
      let ti = ti0, to = to0, why = '';
      if (edge === 0) {
        const max = Math.min(full - to0 - SFX_MIN, hi - file);
        ti = r.t - file;
        if (ti < 0 || ti > max) { if (ti > max) why = full - to0 - SFX_MIN <= hi - file ? `\n最短 ${SFX_MIN} 秒` : outWhy(it); ti = clamp(ti, 0, Math.max(0, max)); timeline.snapLine = null; }
      } else {
        const max = full - ti0 - SFX_MIN;
        to = file + full - r.t;
        if (to < 0 || to > max) { if (to > max) why = `\n最短 ${SFX_MIN} 秒`; to = clamp(to, 0, Math.max(0, max)); timeline.snapLine = null; }
      }
      ti = r3(ti); to = r3(to);
      if (own) { for (const [k, v] of [['trimIn', ti], ['trimOut', to]]) if (v > 0) x[k] = v; else delete x[k]; }
      else setAdj(app.edit, m.key, edge === 0 ? { trimIn: ti } : { trimOut: to });
      recompute();
      return `${soundZh(m.name)}　${edge === 0 ? `開頭裁掉 ${ti.toFixed(2)} 秒` : `結尾裁掉 ${to.toFixed(2)} 秒`}　剩 ${(full - ti - to).toFixed(2)} 秒${why}`;
    },
    up(moved) { app.gestureEnd(moved); },
  };
}
const sfxEdgeTip = (h) => `拖曳裁掉「${soundZh(h.sfx.name)}」的${h.edge ? '結尾' : '開頭'}（往裡拖＝裁短，往外拖＝放回來）`;
// 滑上去看得到這一顆拖過、裁過多少
function sfxAdjTip(m) {
  const a = m.user != null ? app.edit.sfx[m.user] : adjOf(app.edit, m.key);
  if (!a) return '';
  const parts = [m.user == null && a.shift ? `比原本${a.shift > 0 ? '晚' : '早'} ${Math.abs(a.shift).toFixed(2)} 秒` : '', a.trimIn ? `開頭裁 ${a.trimIn.toFixed(2)} 秒` : '', a.trimOut ? `結尾裁 ${a.trimOut.toFixed(2)} 秒` : ''].filter(Boolean);
  return parts.length ? `\n${parts.join('、')}${m.user == null ? '（按右鍵可以還原）' : ''}` : '';
}

// ---------- 右鍵選單（050）----------
// 選單只是入口：每一項呼叫上面現有的同一個動作（同一條 mutate、同一套復原與自動存檔），這裡不另外做事。
// 現在不能做的灰掉、寫原因；沒有現成動作的（刪一段字卡、換一段素材）帶進修改單給 AI
const ROUGH_WHY = '初剪預覽階段還不能：分鏡做好、排了段落之後再來';
const KEY_FIND = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘F' : 'Ctrl+F';
const lockWhy = (lane) => (app.trackLocked(lane) ? `「${TRACK_NAMES[lane]}」軌已鎖定 → 點軌頭的鎖頭解鎖` : '');
const blockedToast = (why) => toast(`現在不能用：${why}`, 'warn', 3500);
const gainWhy = (a, b) => (b - a < 0.1 ? '範圍太短' : app.edit.gains.some((g) => g.from < b - 0.0005 && g.to > a + 0.0005) ? '這個範圍和已有的人聲音量調整重疊 → 先刪掉或縮小舊的' : '');
const cutWhy = (a, b) => (b - a > app.dur - 0.6 ? '不能把整支影片都剪掉' : '');
// 音效清單（子選單）：點一項＝選它；▶ 或空白鍵先聽聽看。cur＝現在用的那一顆（打勾）
function soundItems(cur, pick) {
  return soundList().map((x) => ({ label: x.zh, hint: x.name, check: x.name === cur, play: () => playSound(x.name), run: () => pick(x.name) }));
}
// 這一段現在響的主音效（靜音＝null；段上沒寫＝檢查報告裡的那一顆）
function segSoundNow(segId) {
  const sc = sceneById(segId);
  if (!sc || sc.sfx === null) return null;
  return sfxNameOf(sc.sfx) ?? app.sfxView.find((m) => m.segId === segId && m.main)?.name ?? null;
}
// 屬性面板的「換一顆音效…」：同一份音效清單，開在按鈕下面
function menuBelow(btn, items, head, focus = false) {
  const r = btn.getBoundingClientRect();
  openMenu({ x: r.left, y: r.bottom + 4, items, head, focus, blocked: blockedToast });
}
function focusInsp(sel) { setSide('insp'); setTimeout(() => { const f = $(`#inspBody ${sel}`); f?.focus(); if (f?.tagName === 'INPUT' && f.type !== 'range') f.select(); }, 30); }
// 把要求帶進修改單（tag＝修改單上現成的選項；note＝加一行描述），打開修改單讓使用者補充
function askInRequests(id, { tag = null, note = null } = {}) {
  if (tag || note) rqEdit(id, (r) => { if (tag && !r.tags.includes(tag)) r.tags = [...r.tags, tag]; if (note && !r.note.includes(note)) r.note = r.note.trim() ? `${r.note.trim()}\n${note}` : note; });
  setRequestsOpen(true);
  setTimeout(() => $('#rqNote')?.focus(), 20);
}
function askAtGap(lane, opts) {
  const id = gapId(app.t);
  app.select({ kind: 'gap', id }, { lane });
  askInRequests(id, opts);
}
const delCueItem = (m) => (m.muted ? { label: '放回這一顆', key: 'Delete', off: lockWhy('sfx'), run: () => toggleCueOff(m.key) } : { label: '刪掉這一顆', key: 'Delete', danger: true, off: lockWhy('sfx'), run: () => toggleCueOff(m.key) });
// 這一段的主音效：換一顆、靜音、還原成原本的（字卡／動畫上按右鍵、音效軌上按右鍵都是這三項）
function segSfxItems(segId, { delKey = false } = {}) {
  const sc = sceneById(segId);
  if (!sc) return [];
  const lk = lockWhy('sfx');
  return [
    { label: '換一顆音效', sub: soundItems(segSoundNow(segId), (name) => swapSegSfx(segId, name)), off: lk || soundsWhy() },
    { label: '靜音', check: sc.sfx === null, key: delKey ? 'Delete' : '', off: lk, run: () => toggleSfxMute(segId) },
    { label: '還原成原本的', off: lk || (same(sc.sfx, sfxOrig(segId)) ? '現在就是原本的音效' : ''), run: () => restoreSegSfx(segId) },
  ];
}
const joinItems = (p) => { const type = joinFor(app.edit, p)?.type || 'none', lk = lockWhy('main'); return JOIN_TYPES.map(([v, l]) => ({ label: l, check: v === type, off: lk, run: () => setJoin(p, v) })); };
// 空白處的選單最下面：這一軌的靜音、鎖定（和軌頭的按鈕同一個動作）
function trackItems(lane) {
  const out = [];
  if (['media', 'voice', 'sfx', 'bed'].includes(lane)) out.push({ label: '靜音這一軌', check: app.trackMuted(lane), off: lane === 'bed' && !bedHasMusic(app.bedView) ? '這一集沒有背景音樂' : '', run: () => toggleTrackMute(lane) });
  if (lane !== 'anim') out.push({ label: '鎖定這一軌', check: app.trackLocked(lane), run: () => toggleTrackLock(lane) });
  return out.length ? [{ sep: true }, ...out] : [];
}
// h＝timeline.hit() 的結果（或鍵盤開的時候照選取組出來的）；「這裡」＝播放頭（按右鍵時播放頭已經移到指標的位置）→ { head, items }
function ctxMenu(h, { range = false } = {}) {
  const lane = h.lane, rough = roughStage() ? ROUGH_WHY : '';
  const play = (a, b, label = '▶ 播放') => ({ label, run: () => playFrom(a, b) });
  const splitHere = { label: '在這裡分割', key: 'B', off: lockWhy('main') || splitMainWhy(app.t), run: () => splitMain(app.t) };
  if (range) {
    const { a, b } = app.sel;
    return { head: `選取範圍　${spanAt(a, b)}`, items: [
      { label: '剪掉這段', key: 'Delete', danger: true, off: lockWhy('main') || cutWhy(a, b), run: () => cutRange(a, b) },
      { label: '調整這段人聲音量', off: lockWhy('voice') || gainWhy(a, b), run: addGainForSelection },
      play(a, b),
    ] };
  }
  switch (h.kind) {
    case 'cue': case 'capEdge': {
      const c = h.cue, lk = lockWhy('cap'), why = (st) => lk || (st.ok ? '' : st.why);
      return { head: `字幕　第 ${c.n} 句`, items: [
        { label: '改字', key: 'Enter', off: lk, run: () => openCapEditor(c.n) },
        { label: '在播放頭分割', key: 'B', off: why(capSplitInfo(c)), run: splitCue },
        { label: '與下一句合併', off: why(canMerge(app.cues, c.n)), run: () => mergeCue(c) },
        { label: '在後面新增一句', off: why(insertInfo('after', c)), run: () => insertCue('after', c) },
        { label: '在前面新增一句', off: why(insertInfo('before', c)), run: () => insertCue('before', c) },
        { sep: true },
        { label: '重點字幕', check: app.isMark(c.n), key: 'H', off: lk, run: () => toggleMark(c.n) },
        play(c.start, c.end, '▶ 播這句'),
        { sep: true },
        { label: '刪除', key: 'Delete', danger: true, off: lk || (app.cues.length <= 1 ? '只剩一句字幕，不能刪' : ''), run: () => deleteCue(c) },
      ] };
    }
    case 'item': {
      const it = h.item, sc = sceneById(it.id), type = segType(sc);
      const noText = $('#inspBody [data-path], #inspBody [data-list]') ? '' : type === 'custom' && !sc?.template ? '這段動畫的字畫在動畫裡 → 要改請寫進修改單' : '這段沒有可以在這裡改的文字 → 要改請寫進修改單';
      return { head: `${type === 'custom' ? '動畫' : TYPE_ZH[type] || '段落'}　${it.id}`, items: [
        { label: '改這段的文字', off: noText, run: () => focusInsp('[data-path], #inspBody [data-list]') },
        { label: '寫進修改單…', run: () => askInRequests(it.id) },
        play(it.start, it.end, '▶ 播這段'),
        { sep: true }, { group: '這段的音效' },
        ...segSfxItems(it.id),
        { sep: true },
        { label: '換一種動畫（寫進修改單）', run: () => askInRequests(it.id, { tag: '換一種動畫' }) },
        { label: '拿掉這一段（寫進修改單）', run: () => askInRequests(it.id, { note: '拿掉這一段' }) },
      ] };
    }
    case 'noCard': return { head: '只有講者的講解', items: [{ label: '這裡想加畫面（寫進修改單）…', off: rough, run: () => askInRequests(gapId(h.span[0])) }] };
    case 'media': case 'mediaL': case 'mediaR': case 'mediaVol': {
      const it = h.item, img = it.mediaKind === 'image';
      return { head: `素材　${it.id}`, items: [
        { label: '看屬性', run: () => setSide('insp') },
        { label: '寫進修改單…', run: () => askInRequests(it.id) },
        play(it.start, it.end, '▶ 播這段'),
        { sep: true },
        { label: `換一${img ? '張圖片' : '段錄影'}（寫進修改單）`, run: () => askInRequests(it.id, img ? { note: '換一張圖片' } : { tag: '換一段錄影' }) },
        { label: '拿掉這一段（寫進修改單）', run: () => askInRequests(it.id, { note: '拿掉這一段' }) },
      ] };
    }
    case 'join': { const p = h.point; return { head: `剪接點　${fmtAt(p.at)}`, items: [{ group: '接點轉場' }, ...joinItems(p), { sep: true }, play(p.at - 2, p.end + 2, '▶ 試看這個接點')] }; }
    case 'cut': case 'cutEdge': {
      const i = h.cutIndex ?? h.cut.i, [a, b] = app.edit.cuts[i];
      const p = app.points.find((q) => q.kind === 'cut' && Math.abs(q.at - a) < 1e-6);
      return { head: `剪掉的範圍　${cutAtText([a, b])}`, items: [
        { label: '恢復這一段', key: 'Delete', off: lockWhy('main'), run: () => restoreCut(i) },
        { label: '接點轉場', sub: p ? joinItems(p) : [], off: p ? '' : '片頭、片尾的裁剪不算剪接點，沒有轉場' },
        play(a - 2, b + 2, '▶ 試聽接點'),
      ] };
    }
    case 'piece': {
      const p = h.piece;
      return { head: `主軌片段　${spanAt(p.a, p.b)}`, items: [
        splitHere,
        { label: '剪掉這一段', key: 'Delete', danger: true, off: lockWhy('main') || cutWhy(p.a, p.b), run: () => cutRange(p.a, p.b) },
        { label: '調整這段人聲音量', off: lockWhy('voice') || gainWhy(p.a, p.b), run: addGainForSelection },
        play(p.a, p.b),
        ...trackItems('main'),
      ] };
    }
    case 'gainVol': case 'gainEdge': case 'gainBody': {
      const g = app.edit.gains[h.gain], lk = lockWhy('voice');
      return { head: `人聲範圍音量　${spanAt(g.from, g.to)}`, items: [
        { label: '調整這段人聲音量', hint: fmtDb(g.db), off: lk, run: () => focusInsp('[data-f="gainDb"]') },
        { label: '清掉這段的調整', key: 'Delete', off: lk, run: deleteSelection },
        play(g.from, g.to),
      ] };
    }
    case 'sfx': {
      const m = h.sfx, v = sceneById(m.segId)?.sfxVolume, x = isExtra(m);
      return { head: `${m.segId} 的${m.main ? '主' : '附加'}音效　${m.name}`, items: [
        ...(m.main ? [] : x ? [delCueItem(m), { sep: true }] : [{ note: '這顆是附加音效（跟著畫面的拍點），檢查報告出來後才能刪；下面三項改的是這段的主音效' }, { sep: true }]),
        { group: '這段的主音效' },
        ...segSfxItems(m.segId, { delKey: !x }),
        { sep: true },
        { label: '調整這段音量', hint: fmtDb(Number.isFinite(v) ? v : 0), off: lockWhy('sfx'), run: () => focusInsp('[data-f="sfxVolume"]') },
        { label: '▶ 試聽', run: () => playSound(m.name) },
        ...(adjMoved(app.edit, m.key) ? [{ label: '還原這一顆的位置和長度', off: lockWhy('sfx'), run: () => resetSfxAdj(m.key) }] : []),   // 065 拖過、裁過才有
        { label: '看這段的其他屬性', run: () => { app.select({ kind: segType(sceneById(m.segId)) === 'media' ? 'media' : 'item', id: m.segId }); setSide('insp'); } },
      ] };
    }
    case 'usfx': {
      const i = h.sfx.user, x = app.edit.sfx[i], lk = lockWhy('sfx');
      return { head: `自己加的音效　${soundZh(x.sound)}`, items: [
        { label: '換一顆音效', sub: soundItems(x.sound, (name) => swapOwnSfx(i, name)), off: lk || soundsWhy() },
        { label: '調整音量', hint: fmtDb(x.db || 0), off: lk, run: () => focusInsp('[data-f="ownDb"]') },
        { label: '▶ 試聽', run: () => playSound(x.sound, x.db || 0) },
        ...(x.trimIn || x.trimOut ? [{ label: '不裁（放回整顆）', off: lk, run: () => resetOwnTrim(i) }] : []),   // 065 裁過才有
        { sep: true },
        { label: '移除', key: 'Delete', danger: true, off: lk, run: () => removeOwnSfx(i) },
      ] };
    }
    case 'msfx': {   // 065 情緒點的音效：拖過、裁過可以還原；120 可以刪掉這一顆
      const m = h.sfx;
      return { head: `情緒點：${m.moodZh}　${m.name}`, items: [
        { label: '▶ 試聽', run: () => playSound(m.name) },
        ...(adjMoved(app.edit, m.key) ? [{ label: '還原這一顆的位置和長度', off: lockWhy('sfx'), run: () => resetSfxAdj(m.key) }] : []),
        { sep: true },
        delCueItem(m),
      ] };
    }
    default:
  }
  // 空白處＝那一軌的選單
  if (lane === 'cap') return { head: '字幕軌', items: [
    { label: '在這裡新增一句', off: lockWhy('cap') || (app.gapAt(app.t) ? '' : '這裡沒有 ≥ 0.5 秒的空檔（新增字幕只能放在兩句之間的空檔）'), run: () => insertCue('after', null, app.t) },
    { label: '尋找與取代…', key: KEY_FIND, run: openFind },
    ...trackItems('cap'),
  ] };
  if (lane === 'anim') return { head: '字卡／動畫軌', items: [{ label: '這裡想加字卡或動畫（寫進修改單）…', off: rough, run: () => askAtGap('anim') }] };
  if (lane === 'media') return { head: '素材軌', items: [{ label: '這裡想放錄影或圖片（寫進修改單）…', off: rough, run: () => askAtGap('media', { tag: '放錄影或圖片' }) }, ...trackItems('media')] };
  if (lane === 'main') return { head: '主軌畫面軌', items: [splitHere, ...trackItems('main')] };
  if (lane === 'voice') return { head: '人聲軌', items: [
    { label: '調整這段人聲音量', off: lockWhy('voice') || '先在人聲軌拖曳選一段範圍（或按 I、O 設入點、出點），再對那一段按右鍵', run: addGainForSelection },
    { label: '把人聲調到 YouTube 標準音量', run: normalizeVoice },
    ...trackItems('voice'),
  ] };
  if (lane === 'bed') return { head: '背景音樂軌', items: [{ label: '調整背景音樂音量', off: lockWhy('bed') || (bedHasMusic(app.bedView) ? '' : '這一集沒有背景音樂'), run: revealBedSlider }, ...trackItems('bed')] };
  // 音效軌：空白處、情緒點（只能看）
  return { head: h.kind === 'mood' ? `情緒點：${h.mood.zh}` : '音效軌', items: [
    ...(h.kind === 'mood' ? [{ note: `情緒點的音效在這裡不能改 → 到分鏡表的「情緒點」取消勾選，或跟 AI 說「${mmssOf(outOf(h.mood.at, timing(app.edit)))} 的情緒點不要音效」` }, { sep: true }] : []),
    { label: '在這裡加音效', sub: soundItems(null, (name) => addOwnSfx(app.t, name)), off: lockWhy('sfx') || rough || (cutIndexAt(app.t, app.edit.cuts) >= 0 ? '這裡是剪掉的範圍，加了也不會出聲' : '') || soundsWhy() },
    ...trackItems('sfx'),
  ] };
}
// 在時間軸上按右鍵（timeline.js 呼叫）：先選到指標下的東西（和點一下一樣），再在指標旁開選單。
// 指標在拖出來的選取範圍裡（主軌、人聲）＝那個範圍的選單，不改選
app.tlContext = (h, e) => {
  if (!TRACK_NAMES[h.lane]) return;
  if (h.kind === 'ending' || h.kind === 'outro' || h.kind === 'cover') { selectHit(h); return; }   // 076 只能看，沒有選單
  closeCapEditor(true);
  const range = selValid() && (h.lane === 'main' || h.lane === 'voice') && h.t >= app.sel.a && h.t <= app.sel.b && ['piece', 'voiceBody', 'voiceVol', undefined].includes(h.kind);
  if (range) { app.selLane = h.lane; app.seek(h.t); renderHeads(); } else selectHit(h);
  openMenu({ x: e.clientX, y: e.clientY, ...ctxMenu(h, { range }), blocked: blockedToast });
};
// 鍵盤開選單（Shift＋F10、選單鍵）：照選到的東西組一個「點到的位置」；沒選東西就看選到的那一軌、播放頭的位置
function hitOfSelection() {
  const s = app.selection, near = (a, b) => (app.t >= a && app.t <= b ? app.t : a);
  if (!s) {
    const L = timeline.L[app.selLane];
    if (!TRACK_NAMES[app.selLane]) return null;
    timeline.ensureVisible(app.t, false);
    return timeline.hit(timeline.xOf(app.t), (L[0] + L[1]) / 2);
  }
  switch (s.kind) {
    case 'cue': { const c = selectedCue(); return c && { lane: 'cap', kind: 'cue', cue: c, t: near(c.start, c.end) }; }
    case 'item': case 'media': { const it = app.itemsView.find((x) => x.id === s.id); return it && { lane: s.kind === 'media' ? 'media' : 'anim', kind: s.kind, item: it, t: near(it.start, it.end) }; }
    case 'cut': { const c = app.edit.cuts[s.id]; return c && { lane: 'main', kind: 'cut', cutIndex: s.id, t: near(c[0], c[1]) }; }
    case 'piece': { const p = app.pieces.find((q) => q.key === s.id); return p && { lane: 'main', kind: 'piece', piece: p, t: near(p.a, p.b) }; }
    case 'range': return { lane: app.selLane === 'voice' ? 'voice' : 'main', range: true, t: near(app.sel.a, app.sel.b) };
    case 'join': { const p = app.points.find((q) => Math.abs(q.at - s.id) < 1e-6); return p && { lane: 'main', kind: 'join', point: p, t: p.at }; }
    case 'gain': { const g = app.edit.gains[s.id]; return g && { lane: 'voice', kind: 'gainBody', gain: s.id, t: near(g.from, g.to) }; }
    case 'msfx': { const m = app.sfxView.find((x) => x.key === s.id); return m && { lane: 'sfx', kind: 'msfx', sfx: m, t: m.at }; }
    case 'sfx': { const m = (s.key && app.sfxView.find((x) => x.key === s.key)) || app.sfxView.find((x) => x.segId === s.id && x.main) || app.sfxView.find((x) => x.segId === s.id); return m && { lane: 'sfx', kind: 'sfx', sfx: m, t: m.at }; }
    case 'usfx': { const m = app.sfxView.find((x) => x.user === s.id); return m && { lane: 'sfx', kind: 'usfx', sfx: m, t: m.at }; }
    case 'gap': { const g = gapInfo(s.id); return { lane: 'anim', kind: 'noCard', span: [g.start, g.end], t: near(g.start, g.end) }; }
    default: return null;
  }
}
let ctxKeyAt = 0;   // 剛用鍵盤開了自己的選單：瀏覽器跟著送來的 contextmenu 不再跳它自己的選單
function openSelMenu() {
  const h = hitOfSelection();
  if (!h) { toast('先點時間軸上的一個東西（或一條軌），再按 Shift＋F10 或選單鍵開選單', 'warn', 3500); return; }
  if (!app.selection) selectHit(h);
  timeline.ensureVisible(h.t, false);
  timeline.draw();
  const r = $('#tlCanvas').getBoundingClientRect(), box = $('.tl-body').getBoundingClientRect(), L = timeline.L[h.lane];
  ctxKeyAt = performance.now();
  openMenu({ x: r.left + clamp(timeline.xOf(h.t), 8, timeline.cssW - 8), y: clamp(r.top + (L[0] + L[1]) / 2, box.top + 4, box.bottom - 4), ...ctxMenu(h, { range: !!h.range }), focus: true, blocked: blockedToast });
}
document.addEventListener('contextmenu', (e) => { if (performance.now() - ctxKeyAt < 800) e.preventDefault(); });

// ---------- 尋找與取代 ----------
function openFind() { $('#dlgFind').showModal(); $('#findText').focus(); renderFind(); }
function findMatches() {
  const q = $('#findText').value;
  if (!q) return [];
  return app.cues.filter((c) => c.text.includes(q));
}
function renderFind() {
  const q = $('#findText').value, rp = $('#replText').value;
  const list = findMatches();
  $('#findCount').textContent = q ? (list.length ? `找到 ${list.length} 句` : '沒有找到') : '輸入要找的字';
  $('#findAll').disabled = !list.length || rp === q;
  const hl = (s) => esc(s).split(esc(q)).join(`<mark>${esc(q)}</mark>`);
  $('#findList').innerHTML = list.slice(0, 200).map((c) => `<li data-n="${c.n}"><span class="n">#${c.n}</span>${hl(c.text)}${rp !== q ? `<br><span class="n">→</span>${esc(c.text).split(esc(q)).join(`<ins>${esc(rp)}</ins>`)}` : ''}</li>`).join('');
}
function replaceAll() {
  const q = $('#findText').value, rp = $('#replText').value;
  const list = findMatches();
  if (!list.length) return;
  const bad = list.find((c) => !c.text.split(q).join(rp).trim());
  if (bad) { toast(`第 ${bad.n} 句取代後會變成空的 → 不要的句子用「刪除」`, 'err'); return; }
  mutate(() => {
    for (const c of list) {
      const op = { op: 'set', n: c.n, text: c.text.split(q).join(rp) };
      const r = applyCueOp(app.cues, op, { videoDur: app.dur });
      if (r.error) continue;
      const before = { scenes: app.scenes };
      app.scenes = fixAnchors(before, stepPlan(before, op, app.cues, r.cues), app.cues, r.cues).plan.scenes;
      app.cues = r.cues;
      app.srtOps.push(op);
    }
  }, { inspector: true });
  toast(`已取代 ${list.length} 句（⌘／Ctrl＋Z 可以復原）`);
  renderFind();
}

// ---------- 元件 ----------
const sim = new SimPreview({ root: $('#sim'), video: $('#simVideo'), black: $('#simBlack'), caption: $('#simCaption'), capLayer: $('#simCapLayer'), cutBadge: $('#simCutBadge'), hint: $('#simHint'), cover: $('#simCover'), end: $('#simEnd'), endLayer: $('#simEndLayer'), endImg: $('#simEndImg'), endQuote: $('#simEndQuote'), media: $('#simMedia'), pip: $('#simPip') }, app);
const player = new PlayerPreview($("#playerHost"), app);
app.player = player;   // 092 量測、除錯用（window.__editor.player）
const timeline = new Timeline($('#tlCanvas'), $('#tlTip'), app);
app.pendingAudit = new Set();   // 改過字、還沒更新預覽的段：更新時量版面
app.saveSeq = 0;
Object.assign(app, { loadState, keepIfDirty, timeline, sim, player, applyReport: (r) => { applyReport(r); changed({ inspector: true }); }, save, runBuild, splitMain, splitCue, insertCue, mergeCue, deleteCue, setCue, toggleSfxMute, normalizeVoice, deleteSelection, undo, redo, openCapEditor, closeCapEditor, setMode, recompute, changed });
app.onZoom = () => { const z = $('#zoom'); if (document.activeElement !== z) z.value = String(Math.round(timeline.zoom01() * 1000)); renderStatus(); };

// 工具與按鈕
function setTool(t) { app.tool = t; for (const [id, name] of [['#toolSelect', 'select'], ['#toolSplit', 'split']]) { const b = $(id), on = t === name; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } $('#tlCanvas').classList.toggle('razor', t === 'split'); $('#stHint').textContent = t === 'split' ? '分割工具：在主軌或人聲上點一下＝在那裡切開（按 V 回到選取）' : ''; }
function toggleSnap() { app.snapOn = !app.snapOn; $('#btnSnap').classList.toggle('on', app.snapOn); $('#btnSnap').setAttribute('aria-pressed', String(app.snapOn)); renderStatus(); toast(`吸附${app.snapOn ? '開' : '關'}`, 'ok', 1000); }
function bladeKey() {
  if (app.selection?.kind === 'cue' || app.selLane === 'cap') splitCue(); else splitMain();
}
document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.closest('#inspBody') && !b.closest('dialog')) b.blur(); });
const capBtn = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.currentTarget; if (b.classList.contains('is-disabled')) { toast(b.dataset.why, 'warn', 3500); return; } fn(); });
$('#btnPlay').addEventListener('click', togglePlay);
$('#btnPrevFrame').addEventListener('click', () => step(-1 / app.fps));
$('#btnNextFrame').addEventListener('click', () => step(1 / app.fps));
$('#btnHome').addEventListener('click', () => { step(0); app.seek(app.startAt()); timeline.ensureVisible(app.startAt()); });
$('#btnEnd').addEventListener('click', () => { step(0); app.seek(app.endAt()); timeline.ensureVisible(app.endAt()); });
$('#btnJ').addEventListener('click', () => shuttle(-1));
$('#btnL').addEventListener('click', () => shuttle(1));
$('#btnIn').addEventListener('click', setIn);
$('#btnOut').addEventListener('click', setOut);
capBtn('#btnBuild', buildFromButton);
// 092 章節下拉：跳到那一章的開頭（完成影片預覽會載入那一章）
$('#chapterSel').addEventListener('change', (e) => {
  const c = e.target._list?.[Number(e.target.value)];
  if (!c) return;
  e.target.dataset.at = e.target.value;
  app.seek(c.t);
  timeline.ensureVisible(c.t, false);
  e.target.blur();
});
capBtn('#btnExport', () => startExportFlow());
$('#btnSpeakerWarn').addEventListener('click', () => openSpeakerDialog(null));
$('#spkSave').addEventListener('click', saveSpeakerFromDialog);
$('#spkAnyway').addEventListener('click', () => { $('#dlgSpeaker').close(); beginExport({ confirmSpeaker: true }); });
$('#spkCancel').addEventListener('click', () => $('#dlgSpeaker').close());
$('#exportClose').addEventListener('click', () => $('#dlgExport').close());
$('#dlgExport').addEventListener('close', () => { app.exportSetup = false; });
$('#exportStart').addEventListener('click', () => beginExport());
for (const el of document.querySelectorAll('#exportSetup input')) el.addEventListener('change', () => renderExport({ steps: [], running: false }));
// 播放完成影片：用系統預設播放器開那支 mp4（不開網頁分頁；彈出式分頁會 ERR_FAILED）
async function playFinalVideo() {
  const r = await api('POST', '/api/export/play', {});
  if (!r.ok) toast(r.data?.message || '打不開影片', 'err', 5000);
}
$('#exportVideo').addEventListener('click', playFinalVideo);
$('#exportWatch').addEventListener('click', () => { location.href = '/watch'; });   // 116 輸出預覽：和封面台、補錄台一樣在這一頁換過去
$('#exportSheet').addEventListener('click', () => { if (app.finalLinks?.sheet) window.open(app.finalLinks.sheet, '_blank', 'noopener'); });
$('#btnCover').addEventListener('click', () => { location.href = '/cover'; });
$('#btnRetake')?.addEventListener('click', () => { location.href = '/retake'; });   // 093 補錄台   // 封面台（090；091 起和流程列的「◎ 封面」一樣在這一頁換過去，不另開網頁；修改都是自動存的）
$('#exportLearn').addEventListener('click', () => learnCopy());
$('#modeNote').addEventListener('click', (e) => { if (e.target.closest('[data-learn]')) { learnCopy(); return; } if (e.target.closest('[data-play-final]')) { e.preventDefault(); playFinalVideo(); } });
for (const sel of ['#logIssues', '#exportIssues']) $(sel).addEventListener('click', (e) => {
  const dlg = e.target.closest('dialog');
  if (e.target.closest('[data-chk-copy]')) { copyIssues(); return; }
  if (e.target.closest('summary, .chk-ai')) return;
  const cue = e.target.closest('[data-chk-cue]');
  if (cue) { dlg.close(); goToCue(Number(cue.dataset.chkCue)); return; }
  const li = e.target.closest('li'), seg = e.target.closest('[data-seg]');
  if (li?.dataset.chkAct === 'speaker') { dlg.close(); openSpeakerDialog(null); return; }
  const id = seg?.dataset.seg || li?.dataset.id;
  if (id) { dlg.close(); goToSeg(id); }
});
$('#exportReveal').addEventListener('click', async () => { const r = await api('POST', '/api/export/reveal', {}); if (!r.ok) toast(r.data?.message || '打不開資料夾', 'err', 5000); });
$('#exportCancel').addEventListener('click', async () => { const r = await api('POST', '/api/export/cancel', {}); if (!r.ok) toast(r.data?.message || '取消失敗', 'err', 5000); await pollExport(); });
pollExport();
$('#btnUndo').addEventListener('click', undo);
$('#btnRedo').addEventListener('click', redo);
$('#btnHelp').addEventListener('click', () => $('#dlgHelp').showModal());
$('#helpClose').addEventListener('click', () => $('#dlgHelp').close());
$('#logClose').addEventListener('click', () => $('#dlgLog').close());
$('#toolSelect').addEventListener('click', () => setTool('select'));
$('#toolSplit').addEventListener('click', () => setTool(app.tool === 'split' ? 'select' : 'split'));
$('#btnSnap').addEventListener('click', toggleSnap);
capBtn('#capAdd', () => insertCue('after'));
$('#capFind').addEventListener('click', openFind);
$('#capStyleBtn').addEventListener('click', showCapStyle);   // 091 字幕分頁 → 整支影片的字幕樣式
$('#btnSafe').addEventListener('click', () => { app.showSafe = !app.showSafe; renderOverlays(); });
$('#btnSpeaker').addEventListener('click', (e) => { if (e.currentTarget.classList.contains('is-disabled')) { toast('這支還沒量講者框：請 AI 量', 'warn'); return; } app.showSpeaker = !app.showSpeaker; renderOverlays(); });
$('#btnFull').addEventListener('click', () => { const s = $('#stage'); if (document.fullscreenElement) document.exitFullscreen(); else s.requestFullscreen?.().catch(() => toast('瀏覽器不讓這頁全螢幕', 'warn')); });
for (const b of $$('.seg button')) b.addEventListener('click', () => { if (b.classList.contains('is-disabled')) { toast(b.dataset.tip, 'warn', 5000); return; } setMode(b.dataset.mode); });
$('#stIssues').addEventListener('click', () => setSide('issues'));
$('#btnRecheck').addEventListener('click', async () => { app.report = null; app.saveErrors = null; renderCheck(); await fetchReport(true); toast('檢查完了', 'ok', 1500); });
function goToSeg(id, { show = false } = {}) {
  const it = app.itemsView.find((x) => x.id === id);
  if (!it) { toast(`時間軸上找不到 ${id}`, 'warn'); return; }
  app.seek(it.start); timeline.reveal(it.start, it.end);
  app.select({ kind: it.type === 'media' ? 'media' : 'item', id: it.id });
  // 從檢查結果點過來：要看的是畫面（有沒有擋到臉），不是只有聲音的快速試聽
  const pv = app.server?.preview;
  if (show && app.mode !== 'player' && pv?.built && pv?.player?.available) setMode('player', { focus: it.start + 0.3 });
}
// 從檢查結果點字幕句號：跳到那一句、選起來，打開「屬性」（合併、拉長都在那裡）
function goToCue(n) {
  const c = app.cues.find((x) => x.n === n);
  if (!c) { toast(`找不到第 ${n} 句字幕（可能已經改過，按「重新檢查」）`, 'warn'); return; }
  app.seek(c.start); timeline.reveal(c.start, c.end);
  app.select({ kind: 'cue', id: n }, { lane: 'cap' });
  setSide('insp');
}
// 複製原文給 AI：作者不用看懂，貼過去 AI 就知道要修什麼
async function copyIssues() {
  const { errors, warnings } = currentIssues();
  const text = `檢查結果（照 → 修，不用問我）：\n${[...errors.map((x) => `✖ ${x}`), ...groupIssues([], warnings).ai.flatMap((g) => g.raw.map((x) => `⚠ ${x}`))].join('\n')}`;
  try { await navigator.clipboard.writeText(text); toast('已複製，貼給 AI', 'ok', 2500); }
  catch { toast('瀏覽器不讓複製：請 AI 跑 build.mjs --check 看檢查結果', 'warn', 5000); }
}
$('#checkList').addEventListener('click', (e) => {
  const hb = e.target.closest('[data-chk-hide]');
  if (hb) { setHidden(JSON.parse(hb.dataset.chkHide), true); return; }
  const ub = e.target.closest('[data-chk-unhide]');
  if (ub) { setHidden([ub.dataset.chkUnhide], false); return; }
  if (e.target.closest('[data-chk-copy]')) { copyIssues(); return; }
  if (e.target.closest('summary, .chk-ai')) return;
  const cue = e.target.closest('[data-chk-cue]');
  if (cue) { goToCue(Number(cue.dataset.chkCue)); return; }
  const seg = e.target.closest('[data-seg]');
  if (seg) { goToSeg(seg.dataset.seg, { show: true }); return; }
  const li = e.target.closest('li');
  if (li?.dataset.chkAct === 'speaker') { openSpeakerDialog(null); return; }
  if (li?.dataset.id) goToSeg(li.dataset.id, { show: true });
});
$('#conflictKeep').addEventListener('click', async () => { $('#dlgConflict').close(); banner(''); await loadState({ keep: keepState }); toast('已載入最新的檔案，你的調整還在，會自動存', 'ok', 5000); });
$('#conflictDrop').addEventListener('click', async () => { $('#dlgConflict').close(); banner(''); await loadState(); toast('已載入最新的檔案'); });
$('#conflictCancel').addEventListener('click', () => $('#dlgConflict').close());
$('#findText').addEventListener('input', renderFind);
$('#replText').addEventListener('input', renderFind);
$('#findAll').addEventListener('click', replaceAll);
$('#findClose').addEventListener('click', () => $('#dlgFind').close());
$('#findList').addEventListener('click', (e) => { const li = e.target.closest('li[data-n]'); if (!li) return; const c = app.cues.find((q) => q.n === Number(li.dataset.n)); if (c) { app.seek(c.start); timeline.reveal(c.start, c.end); app.select({ kind: 'cue', id: c.n }, { lane: 'cap' }); } });
for (const el of Object.keys(HINTS)) $(`#${el}Close`).addEventListener('click', () => closeHint(el));
// 屬性面板
$('#inspBody').addEventListener('input', onInspInput);
// 重點（**詞**）：最後一個有焦點的可強調輸入框；按鈕按下去不搶焦點，選取範圍才留得住
let lastRich = null;
const isRichInput = (el) => el && /^(INPUT|TEXTAREA)$/.test(el.tagName) && (() => { try { return JSON.parse(el.dataset.decl || '{}').type === 'rich'; } catch { return false; } })();
function applyEmph(el) {
  if (!isRichInput(el)) return false;
  const r = toggleEmph(el.value, el.selectionStart ?? 0, el.selectionEnd ?? 0);
  if (!r) { toast('先選要標成重點的字（已經是重點的，游標放進去再按一次取消）', 'warn'); return true; }
  el.value = r.value;
  el.focus();
  el.setSelectionRange(r.a, r.b);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
$('#inspBody').addEventListener('focusin', (e) => { if (isRichInput(e.target)) lastRich = e.target; });
$('#inspBody').addEventListener('mousedown', (e) => { if (e.target.closest('[data-emph], [data-act="capMark"]')) e.preventDefault(); });   // 不搶焦點：選的字留得住（091 選字標重點）
$('#inspBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-emph]');
  if (!b) return;
  const field = b.closest('.field');
  const el = lastRich && field?.contains(lastRich) ? lastRich : field?.querySelector('input[data-decl], textarea[data-decl]');
  applyEmph(el);
});
$('#inspBody').addEventListener('keydown', (e) => {
  if (capWordKey(e)) return;   // 091 屬性面板「文字」：⌘B／Ctrl+B 只標選到的那幾個字
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b' && isRichInput(e.target)) { e.preventDefault(); e.stopPropagation(); applyEmph(e.target); }
});
$('#inspBody').addEventListener('change', onInspChange);
$('#inspBody').addEventListener('click', onInspClick);
$('#inspBody').addEventListener('toggle', (e) => { const k = e.target.dataset?.ipfold; if (k) { app.folds[k] = e.target.open; if (k === 'look' && e.target.open) refreshFaces(0); } }, true);
// 這段沒有分鏡截圖（AI 改過段、還沒截）：把位子收起來，不留破圖
$('#inspBody').addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.closest('.ip-shot')?.remove(); }, true);
$('#inspBody').addEventListener('dblclick', (e) => { const r = e.target.closest('input[type="range"]'); if (!r) return; r.value = r.dataset.f === 'fadeIn' || r.dataset.f === 'fadeOut' ? '0' : '0'; r.dispatchEvent(new Event('input', { bubbles: true })); });
const caretTrack = (e) => { if (e.target.id === 'capText') e.target.dataset.caret = String(e.target.selectionStart); };
for (const ev of ['keyup', 'click', 'select']) $('#inspBody').addEventListener(ev, caretTrack);
// 軌頭（靜音、鎖定：軌頭的按鈕和右鍵選單都呼叫這兩支）
function toggleTrackMute(k) {
  if (k === 'bed' && !bedHasMusic(app.bedView)) return toast('這一集沒有背景音樂', 'warn');
  const get = () => (k === 'bed' ? app.bedVol : app.edit.volume[k]), set = (v) => { if (k === 'bed') app.bedVol = v; else app.edit.volume[k] = v; };
  mutate(() => {
    if (app.trackMuted(k)) set(app.tracks[k].prev ?? 0);
    else { app.tracks[k].prev = get(); set(k === 'bed' ? BED_VOL[0] : -60); }
  }, { inspector: true });
  toast(`${TRACK_NAMES[k]}${app.trackMuted(k) ? '已靜音（完成影片也不會有）' : '取消靜音'}`, 'ok', 1500);
}
function toggleTrackLock(k) { app.tracks[k].lock = !app.tracks[k].lock; renderHeads(); timeline.invalidate(); }
$('#tlHeads').addEventListener('click', (e) => {
  const m = e.target.closest('[data-mute]'), l = e.target.closest('[data-lock]');
  if (m) toggleTrackMute(m.dataset.mute);
  else if (l) toggleTrackLock(l.dataset.lock);
  else { const th = e.target.closest('.th'); if (th && TRACK_NAMES[th.dataset.lane]) { app.selLane = th.dataset.lane; renderHeads(); timeline.invalidate(); } }
});
// 軌頭的 dB：上下拖＝調整（每 2px 0.5 dB），點一下＝輸入數字
$('#tlHeads').addEventListener('pointerdown', (e) => {
  const inp = e.target.closest('input.db');
  if (!inp || inp.disabled || e.button !== 0) return;
  const k = inp.dataset.db, bed = k === 'bed', y0 = e.clientY, v0 = bed ? app.bedVol : app.edit.volume[k];
  let moved = false;
  const mv = (ev) => {
    if (!moved && Math.abs(ev.clientY - y0) < 3) return;
    if (!moved) { moved = true; app.gestureBegin(); inp.blur(); }
    ev.preventDefault();
    // 背景音樂一格 1 dB（−40～+6）；其他軌一格 0.5 dB（−60～+12）
    const v = bed ? clamp(Math.round(v0 + (y0 - ev.clientY) / 4), ...BED_VOL) : clamp(Math.round((v0 + (y0 - ev.clientY) / 4) * 2) / 2, -60, 12);
    if (bed) app.bedVol = v; else app.edit.volume[k] = v;
    inp.value = String(v);
    recompute(); timeline.invalidate();
  };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (moved) { app.gestureEnd(true); renderHeads(); if (bed) renderInspector(); } };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
});
$('#tlHeads').addEventListener('change', (e) => {
  const k = e.target.dataset.db; if (!k) return;
  if (k === 'bed') { const v = clamp(Math.round(Number(e.target.value) || 0), ...BED_VOL); mutate(() => { app.bedVol = v; }, { inspector: true }); e.target.blur(); return; }
  const v = clamp(Number(e.target.value) || 0, -60, 12);
  mutate(() => { app.edit.volume[k] = v; }, { inspector: true });
  e.target.blur();
});
// 時間碼
$('#tc').addEventListener('click', () => { const i = $('#tcInput'); i.hidden = false; $('#tc').hidden = true; i.value = fmtTC(filmT(app.t)); i.focus(); i.select(); });
$('#tcInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const seg = app.itemsView.find((x) => x.id.toLowerCase() === e.target.value.trim().toLowerCase()); const t = seg ? null : parseTC(e.target.value); if (seg) goToSeg(seg.id); else if (t == null) toast('看不懂：寫時間（1:23、00:01:23:10）或段號（x0410）', 'warn'); else { const r = roughT(t); step(0); app.seek(r); timeline.ensureVisible(r, false); } e.target.blur(); }
  else if (e.key === 'Escape') e.target.blur();
  e.stopPropagation();
});
$('#tcInput').addEventListener('blur', () => { $('#tcInput').hidden = true; $('#tc').hidden = false; tcShown = ''; renderTimes(); });
// 時間軸上的字幕編輯框
$('#capEditor').addEventListener('keydown', (e) => { if (capWordKey(e)) return; if (e.key === 'Enter') { e.preventDefault(); closeCapEditor(true); } else if (e.key === 'Escape') { e.preventDefault(); closeCapEditor(false); } e.stopPropagation(); });
// 035 字幕上下拖曳：螢幕上移動幾 px 換成畫布 px（畫布高 ÷ 預覽框高），2 px 一格，離原位 12 px 內吸回原位；Esc 取消
{
  const el = $('#capDrag');
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || historyBlocked()) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.focus({ preventScroll: true });
    capDrag.start = { y: e.clientY, lift: capEff().lift, scale: app.canvas().H / ($('#stageBox').clientHeight || 1) };
    app.gestureBegin();
    el.classList.add('dragging');
  });
  el.addEventListener('pointermove', (e) => {
    const d = capDrag.start;
    if (!d) return;
    let lift = Math.round((d.lift + (d.y - e.clientY) * d.scale) / 2) * 2;
    if (Math.abs(lift) <= 12) lift = 0;
    lift = clampLift(lift, capFmt());
    if (lift === capEff().lift) return;
    app.cap = { ...capEff(), lift };
    applyCapPreview();
  });
  el.addEventListener('pointerup', () => capDragEnd(true));
  el.addEventListener('pointercancel', () => capDragEnd(true));
  el.addEventListener('lostpointercapture', () => capDragEnd(true));
  el.addEventListener('dblclick', () => setCap({ lift: 0 }));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && capDrag.start) { e.preventDefault(); e.stopPropagation(); capDragEnd(false); return; }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault(); e.stopPropagation();
    const step = (e.shiftKey ? 10 : 2) * (e.key === 'ArrowUp' ? 1 : -1);
    setCap({ lift: clampLift(capEff().lift + step, capFmt()) }, { coalesce: 'capLift' });
  });
}
$('#capEditor').addEventListener('blur', () => closeCapEditor(true));
// 082 片尾金句拖曳：拖框＝移動，拖右邊＝框寬（字照框寬換行），拖右下角＝放大縮小（字級 2 px 一格，框寬、行距跟著變）；螢幕 px 換成畫布 px（畫布寬 ÷ 預覽框寬）。Esc 取消、雙擊回原位
{
  const el = $('#endDrag');
  let d = null;
  const end = (commit) => { if (!d) return; d = null; el.classList.remove('dragging'); app.gestureEnd(commit); placeEndDrag(); };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || historyBlocked()) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.focus({ preventScroll: true });
    if (app.selection?.kind !== 'ending') app.select({ kind: 'ending', id: 'ending' }, { lane: 'ending' });   // 右邊屬性換成片尾卡（字、字級、文字動畫）
    d = { x: e.clientX, y: e.clientY, b: endBox(), sc: app.canvas().W / ($('#stageBox').clientWidth || 1), grip: !!e.target.closest('.end-drag-grip'), edge: !!e.target.closest('.end-drag-edge'), hasW: 'w' in app.endText };
    app.gestureBegin();
    el.classList.add('dragging');
  });
  el.addEventListener('pointermove', (e) => {
    if (!d) return;
    const dx = (e.clientX - d.x) * d.sc, dy = (e.clientY - d.y) * d.sc;
    let patch;
    if (d.edge) patch = { x: d.b.left, y: d.b.top, size: d.b.size, w: Math.round((d.b.width + dx) / 2) * 2 };
    else if (d.grip) {
      const size = Math.round(clamp((d.b.size * (d.b.width + dx)) / d.b.width, QUOTE_SIZE.min, QUOTE_SIZE.max) / 2) * 2;
      patch = { x: d.b.left, y: d.b.top, size, ...(d.hasW ? { w: Math.round((d.b.width * size) / d.b.size) } : {}) };   // 框寬拖過的：跟著字級等比例（一行放的字數不變）
    } else patch = { x: Math.round(d.b.left + dx), y: Math.round(d.b.top + dy), size: d.b.size, ...(d.hasW ? { w: d.b.width } : {}) };
    const next = endBoxPatch(patch);
    if (same(next, app.endText)) return;
    app.endText = next;   // 拖的過程直接改（兩種預覽每一格照它畫），放開才進復原清單、存檔
    placeEndDrag();   // 屬性面板的數字（字號、固定寬度…）在這裡一起更新（endOuts）
  });
  el.addEventListener('pointerup', () => end(true));
  el.addEventListener('pointercancel', () => end(true));
  el.addEventListener('lostpointercapture', () => end(true));
  el.addEventListener('dblclick', () => endBox0());
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && d) { e.preventDefault(); e.stopPropagation(); end(false); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir) return;
    e.preventDefault(); e.stopPropagation();
    const step = e.shiftKey ? 10 : 2, b = endBox();
    setEndBox({ x: b.left + dir[0] * step, y: b.top + dir[1] * step, ...('w' in app.endText ? { w: b.width } : {}) }, { coalesce: 'endPos', inspector: true });
  });
}
// 縮放
$('#zoom').addEventListener('input', (e) => timeline.setZoom01(Number(e.target.value) / 1000));
$('#zoom').addEventListener('change', (e) => e.target.blur());
$('#zoomIn').addEventListener('click', () => timeline.zoomTo(timeline.pps * 1.6));
$('#zoomOut').addEventListener('click', () => timeline.zoomTo(timeline.pps / 1.6));
$('#zoomFit').addEventListener('click', () => timeline.fit());
// 提示（data-tip；停用的按鈕也看得到原因）
let tipTimer = null, tipEl = null;
document.addEventListener('pointerover', (e) => {
  const el = e.target.closest('[data-tip], [data-why]');
  if (el === tipEl) return;
  tipEl = el; clearTimeout(tipTimer); $('#tipBox').hidden = true;
  if (!el) return;
  const txt = (el.classList.contains('is-disabled') && el.dataset.why) ? `現在不能用：${el.dataset.why}` : el.dataset.tip;
  if (!txt) return;
  tipTimer = setTimeout(() => {
    const box = $('#tipBox');
    box.textContent = txt; box.style.whiteSpace = 'pre-line'; box.hidden = false;
    const r = el.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    box.style.left = `${clamp(r.left + r.width / 2 - w / 2, 6, innerWidth - w - 6)}px`;
    box.style.top = `${r.bottom + 6 + h > innerHeight ? r.top - h - 6 : r.bottom + 6}px`;
  }, 380);
});
document.addEventListener('pointerdown', () => { clearTimeout(tipTimer); $('#tipBox').hidden = true; tipEl = null; });

// 鍵盤
// ---------- 修改單（右側抽屜）：選段 → 點想怎麼改、寫描述（直接存）→ 累積多段 → 複製一行指令給 AI（待改的完整內容存 work/feedback/editor-requests.md）----------
// 剪輯台只能改字、刪清單項目；要加項目、換動畫、重新排版都寫在這裡，AI 照「照剪輯台修改單改」直接改（每段一個子代理）
// 一段一筆 { id, tags, note, redo?（重新設計：從空白重畫，029）, t（最後改的時間）, done?: { round, note } }：有勾或有描述才算一筆；改了就變回待改
// 重新設計預設不勾：沒勾＝在現有的動畫上改（改資料、換模板、手改）；勾了＝設計師子代理從空白畫布重畫（比較貼講解、比較久）
// 標籤與修改單的文字格式在 lib/requests-md.mjs（手機確認頁共用同一份）
const rqKey = () => `editor-requests:${app.server?.project?.dir || ''}`;
const rqKind = (sc) => rqKindOf(sc ? segType(sc) : null);
let rqClearArm = false, rqMarks = '';
// 072 修改單存在專案裡（work/feedback/editor-requests-list.json，server/requests.mjs），換瀏覽器、剪輯台換埠號、開好幾個分頁都是同一份。
//   rqBase＝這個分頁上次和專案對齊時每段的樣子（JSON 字串）；存檔只送和它不一樣的段，帶著它當 base，專案裡那段被別的分頁改過就不蓋
let rqBase = new Map(), rqRev = 0, rqSaving = null;
const rqSnap = () => new Map(app.requests.map((r) => [r.id, JSON.stringify(r)]));
// 換上專案裡那一份；snap（對齊之前這個分頁每段的樣子）之後這個分頁又改的段照留，下一次存檔再送
function rqMerge(d, snap) {
  const local = new Map(app.requests.map((r) => [r.id, r])), server = new Set(d.list.map((x) => x.id));
  const mine = (id) => (local.has(id) ? JSON.stringify(local.get(id)) : null) !== (snap.get(id) ?? null);
  const out = [];
  for (const x of d.list) { if (!mine(x.id)) out.push(x); else if (local.has(x.id)) out.push(local.get(x.id)); }
  for (const r of app.requests) if (!server.has(r.id) && mine(r.id)) out.push(r);
  app.requests = out;
  rqBase = new Map(d.list.map((x) => [x.id, JSON.stringify(x)]));
  rqRev = d.rev;
}
async function rqLoad() {
  const r = await api('GET', '/api/requests/list');
  if (!r.ok || !r.data) { toast(`讀不到修改單：${r.data?.message || r.status}`, 'err', 6000); return; }
  rqMerge(r.data, new Map());
  // 072 之前只存在瀏覽器：這個瀏覽器存過、專案裡還沒有的段搬進專案；存到了才清掉瀏覽器那一份（不然刪掉的段下次又會長回來）
  let old = [];
  try { const v = JSON.parse(localStorage.getItem(rqKey()) || '[]'); if (Array.isArray(v)) old = v.filter((x) => isObj(x) && typeof x.id === 'string' && x.id && !rqBase.has(x.id)); } catch { /* 讀不到就算了 */ }
  if (old.length) {
    app.requests.push(...old);
    if (!(await rqStore())) return;
    toast(`這個瀏覽器存的 ${old.length} 段修改單已經搬進專案（換瀏覽器、重新打開都看得到）`, 'ok', 5000);
  }
  try { localStorage.removeItem(rqKey()); } catch { /* 無痕視窗 */ }
}
// 別的分頁（或別的瀏覽器）存了：換上專案裡那一份（輪詢看到 requestsList 換了才讀；自己正在存就等下一次）
async function rqRefresh() {
  if (rqSaving) return;
  const r = await api('GET', '/api/requests/list');
  if (!r.ok || !r.data || rqSaving) return;
  rqMerge(r.data, rqBase);
  renderRequests();
}
function rqOps() {
  const ops = [], ids = new Set();
  for (const r of app.requests) { ids.add(r.id); const s = JSON.stringify(r); if (rqBase.get(r.id) !== s) ops.push({ id: r.id, item: JSON.parse(s), base: rqBase.get(r.id) ?? null }); }
  for (const [id, b] of rqBase) if (!ids.has(id)) ops.push({ id, item: null, base: b });
  return ops;
}
async function rqFlush() {
  const ops = rqOps();
  if (!ops.length) return true;
  const snap = rqSnap();
  const r = await api('POST', '/api/requests/list', { ops });
  if (!r.ok || !r.data) { toast(`修改單沒有存到：${r.data?.message || r.status}`, 'err', 6000); return false; }
  rqMerge(r.data, snap);
  if (r.data.skipped?.length) toast(`${r.data.skipped.join('、')} 在別的分頁改過，換成那邊的版本`, 'warn', 5000);
  return true;
}
// 一次只送一份：送出去還沒回來又改了，回來之後再送一次（base 才會是最新的）。回傳存到了沒
function rqStore() {
  if (rqSaving) { rqSaving.again = true; return rqSaving.done; }
  const job = { again: false };
  rqSaving = job;
  job.done = (async () => {
    let ok = true;
    try { do { job.again = false; ok = await rqFlush(); } while (ok && job.again); } finally { rqSaving = null; }
    renderRequests();
    return ok;
  })();
  return job.done;
}
function rqSegOf(sel) { return sel && (sel.kind === 'item' || sel.kind === 'media' || sel.kind === 'sfx' || sel.kind === 'gap') ? sel.id : null; }
// 沒有卡片的講解也能寫進修改單：段號用 t＋起點秒數
const gapId = (t) => `t${Math.floor(t)}`;
function gapInfo(id) {
  const at = Number(id.slice(1));
  const span = app.uncovered.find(([a, b]) => at >= Math.floor(a) && at < b);
  const start = span ? span[0] : at, end = span ? span[1] : at + 5;
  return { start, end, subs: app.cues.filter((c) => c.end > start + 0.05 && c.start < end - 0.05) };
}
// 一段的資訊：名稱、動畫是什麼、完成影片時間、plan.json 的起訖、對應字幕
function rqNames(sc) {
  const type = segType(sc);
  const def = type === 'scene' ? findSceneDef(app.server?.schema?.scenes, sc.scene) : type === 'fx' ? findFxDef(app.server?.schema?.fx, sc.fx) : null;
  return { zh: def?.zh, customZh: customDef(sc)?.zh, image: type === 'media' ? app.mediaSeg(sc.id)?.kind === 'image' : undefined };
}
// 096 前後段：照時間排，這段（或這個空檔，start＝空檔起點）前面、後面那一段是什麼（修改單每段都帶，剪輯台也顯示、可以點過去）
function rqNear(id, start = null) {
  const tm = timing(app.edit);
  const L = app.itemsView.filter((x) => x.id !== id && sceneById(x.id)).map((x) => ({ id: x.id, start: x.start, end: x.end }));
  const me = app.itemsView.find((x) => x.id === id);
  L.push({ id, start: start ?? me?.start ?? 0, end: null });
  L.sort((a, b) => a.start - b.start);
  const i = L.findIndex((x) => x.id === id);
  const full = (x) => { const sc = sceneById(x.id); return { id: x.id, start: x.start, what: sc ? rqWhat(sc, rqNames(sc)) : '', out: x.end == null ? null : [outOf(x.start, tm), outOf(x.end, tm)] }; };
  return rqAround([L[i - 1], L[i], L[i + 1]].filter(Boolean).map(full), id);
}
function rqInfo(id) {
  const it = app.itemsView.find((x) => x.id === id), sc = sceneById(id);
  if (!sc && /^t\d+$/.test(id)) {
    const g = gapInfo(id);
    return { id, ...rqNear(id, g.start), it: { start: g.start, end: g.end }, sc: null, type: 'gap', gap: true, label: '這裡只有講者，想加畫面', what: '沒有卡片的講解（想加畫面）', shown: '這裡只有講者', file: null, out: [outOf(g.start, timing(app.edit)), outOf(g.end, timing(app.edit))], span: `${fmtTC(g.start)} → ${fmtTC(g.end)}`, subs: g.subs };
  }
  if (!sc) return null;
  const type = segType(sc), names = rqNames(sc);
  const subs = it ? app.cues.filter((c) => c.end > it.start + 0.05 && c.start < it.end - 0.05) : [];
  // 修改單寫從工作區根目錄起算的路徑（rqFile）：AI 在根目錄執行，不用猜相對誰
  return { id, ...rqNear(id), it, sc, type, label: it?.title || it?.label || '', what: rqWhat(sc, names), shown: rqShown(sc, names), file: rqFile(sc, app.server?.project?.dir || ''),
    out: it ? [outOf(it.start, timing(app.edit)), outOf(it.end, timing(app.edit))] : null, span: rqSpan(sc), subs };
}
// 存檔、剪貼簿複製、AI 生成是三件事，只有 API 的回報代表 AI 已開始。
// carried＝AI 還在改的時候又複製了新的修改單，舊那一版還在生成中的段（伺服器帶著走，照樣顯示生成中、改完記得到）
const rqExported = (r) => { const q = app.server?.requests; return !r.done && !!q && (q.ids.includes(r.id) || !!q.carried?.includes(r.id)) && q.at >= (r.t || 0); };
const rqProgress = (r) => rqExported(r) ? app.server.requests.states?.[r.id] : null;
function rqStatus(r) {
  const p = rqProgress(r);
  if (p?.state === 'generating') return { label: '生成中', detail: p.message || 'AI 正在生成這一段', cls: 'generating' };
  if (p?.state === 'failed') return { label: '生成失敗', detail: p.message || '請查看 AI 回報的原因後重試', cls: 'failed' };
  if (rqExported(r)) return r.copiedRevision === app.server.requests.revision
    ? { label: '已複製', detail: '已複製，請貼給 AI', cls: '' }
    : { label: '已存檔', detail: '修改單已存檔，請複製指令貼給 AI', cls: '' };
  return { label: '', detail: '待改：已存進修改單', cls: '' };
}
// 改完了沒：伺服器讀 r<N>.md「改了哪幾段」（比 editor-requests.md 新的才算）；送出後沒再改過的段才算數。
// 記在瀏覽器（r.done）：下次複製只送待改的，修改單檔換掉了也還記得哪些改完
function rqSync() {
  const q = app.server?.requests;
  if (!q) return;
  let ch = false;
  for (const r of app.requests) {
    const d = rqExported(r) ? q.done[r.id] : null;
    if (d) { r.done = { round: d.round, note: d.note }; ch = true; }
    // r8 已改完的段：修改單上寫的標籤、描述清空（作者：「完成的修改單，該段落的字應該要清空，而不是下次點到時還在」）。
    //   「已改完」分頁照 r<N>.md 列，不會少；要再改就從空白寫一筆新的待改
    if (r.done && (r.tags.length || r.note || r.redo)) { r.tags = []; r.note = ''; delete r.redo; ch = true; }
  }
  // 068：比最近一輪舊的已改完拿掉（紀錄在 r<N>.md）；修改單只留待改、生成中和這一輪的已改完
  const rn = Number(app.round?.round?.slice(1)) || 0;
  if (rn) {
    const n0 = app.requests.length;
    app.requests = app.requests.filter((r) => { const m = /^r(\d+)$/.exec(r.done?.round || ''); return !m || Number(m[1]) >= rn; });
    if (app.requests.length !== n0) ch = true;
  }
  if (ch) rqStore();
}
// 一段改好就跳提示（AI 每回來一段跑 versions.mjs done；作者：「完成一個就知道一個」）。剛打開頁面讀到的不算，只報這一頁看著它變的
function rqAnnounce(was, now) {
  const turned = (st) => Object.keys(now).filter((id) => now[id]?.state === st && was[id] && was[id].state !== st);
  for (const id of turned('done')) {
    const left = Object.values(now).filter((s) => s?.state === 'generating').length;
    toast(`${id} 改好了${left ? `（還有 ${left} 段在改）` : '（修改單的段都改好了）'}`, 'ok', 12000, { actions: [['▶ 看結果', () => {
      const it = app.itemsView.find((x) => x.id === id);
      if (!it) { toast('找不到這段（可能被 AI 改名或刪掉了）', 'warn'); return; }
      app.select({ kind: it.type === 'media' ? 'media' : 'item', id: it.id });
      setMode('player', { focus: it.start + 0.05 });
    }]] });
  }
  for (const id of turned('failed')) toast(`${id} 沒改成：${now[id].message || '看 AI 的回報'}`, 'warn', 12000);
}
// 生成中的段 AI 已經在改：不算待改、不再複製（不然同一段會送兩次）；失敗的算回待改，可以再送
const rqGenerating = (r) => !r.done && rqProgress(r)?.state === 'generating';
const rqPending = () => app.requests.filter((r) => !r.done && !rqGenerating(r));
// 時間軸標記（timeline.js 畫）：✎ 待改、✓ 已改完
app.rqMark = (id) => { const r = app.requests.find((x) => x.id === id); return r ? (r.done ? 'done' : 'todo') : null; };
// 直接存：點標籤或打字就寫進清單；勾選和描述都清空就拿掉；改過的已改完段變回待改
function rqEdit(id, fn) {
  let r = app.requests.find((x) => x.id === id);
  const made = !r;
  if (made) { r = { id, tags: [], note: '' }; app.requests.push(r); }
  fn(r); r.t = Date.now(); delete r.done; delete r.copiedRevision;
  if (!r.tags.length && !r.note.trim() && !r.redo) app.requests = app.requests.filter((x) => x !== r);
  else if (made) toast(`${id} 加進修改單（待改 ${rqPending().length} 段）`, 'ok', 1800);
  rqStore();
}
function rqStateHtml(id) {
  const r = app.requests.find((x) => x.id === id);
  if (!r) return '<p class="ip-note">點一個想怎麼改、或寫描述，就會存進修改單（不用按儲存）。</p>';
  const del = `<button class="small ghost" data-rq="del" data-id="${esc(id)}">拿掉這段</button>`;
  if (r.done) return `<div class="rq-state done"><div><span class="rq-done">✓ 已改完（${esc(r.done.round)}）</span><div class="what">${esc(r.done.note)}</div><p class="ip-note">要再改就點標籤或寫描述（從空白開始），會變成一筆新的待改。</p></div>
    <div class="ip-btns"><button class="small primary" data-rq="result" data-id="${esc(id)}">▶ 看結果</button>${del}</div></div>`;
  const status = rqStatus(r);
  return `<div class="rq-state ${status.cls}" role="status"><span class="ip-note">${esc(status.detail)}</span>${del}</div>`;
}
// 096 前後段（點了跳過去）：使用者要改的東西常常其實在隔壁那一段
function rqNearHtml(inf) {
  const one = (k, x) => (x ? `<span>${k} <button class="rq-near-go" data-rq="go" data-id="${esc(x.id)}" data-tip="跳到這一段">${esc(x.id)}</button> ${esc(x.what)}</span>` : '');
  return inf.prev || inf.next ? `<div class="rq-near">${one('前一段', inf.prev)}${one('後一段', inf.next)}</div>` : '';
}
function rqTopHtml(id) {
  const inf = id ? rqInfo(id) : null;
  if (!inf) return '<p class="ip-note">在時間軸或「段落」分頁點一段，在這裡點想怎麼改、或自己寫（直接存）；可以累積很多段，最後一起複製給 AI。</p>';
  const req = app.requests.find((x) => x.id === id), on = req?.tags || [];
  const redo = rqKind(inf.sc) === 'anim' ? `<label class="rq-redo"><input type="checkbox" data-rq="redo"${req?.redo ? ' checked' : ''}> ${RQ_REDO}</label>
    <p class="ip-note">${RQ_REDO_NOTE}</p>` : '';
  // 對應字幕預設收起：選項比字幕重要，小視窗也要一眼看到
  return `<div class="rq-seg"><div class="t">${esc(inf.it?.title || inf.label)}</div><div class="m">${esc(inf.shown)}<br>完成影片 ${rqTime(inf.out)}　${esc(inf.id)}</div>${rqNearHtml(inf)}</div>
    ${inf.subs.length ? `<details class="rq-subwrap"><summary>這段的字幕（${inf.subs.length} 句）</summary><ul class="rq-subs">${inf.subs.map((c) => `<li><span class="n">#${c.n}</span>${esc(c.text)}</li>`).join('')}</ul></details>` : '<p class="ip-note">這段時間沒有字幕</p>'}
    <div class="rq-tags" role="group" aria-label="想怎麼改">${RQ_TAGS[rqKind(inf.sc)].map((t) => `<button class="toggle small${on.includes(t) ? ' on' : ''}" data-rq="tag" data-t="${esc(t)}" aria-pressed="${on.includes(t)}">${esc(t)}</button>`).join('')}</div>
    ${redo}
    <textarea id="rqNote" rows="4" placeholder="自己描述（選填）：例如「三個步驟改成手機畫面一步步亮起」。圖片、影片可以直接拖進來，會變成路徑">${esc(app.requests.find((x) => x.id === id)?.note || '')}</textarea>
    <div id="rqState">${rqStateHtml(id)}</div>`;
}
// 三個分頁（待改／生成中／已改完）：貼齊面板上緣、三格等寬，一次只列一種，不用往下捲找（作者：要往下滑不好操作、要貼合上方不要懸浮）
// 「這段想改」的編輯區只在待改分頁；從「✎ 寫進修改單」這類入口進來切回待改；記住上次看的分頁
let rqTab = (() => { try { return ['pend', 'gen', 'done'].includes(localStorage.getItem('editor-requests-tab')) ? localStorage.getItem('editor-requests-tab') : 'pend'; } catch { return 'pend'; } })();
// 112 「已改完」記住捲到哪：切去待改寫一段、再切回來要在原本的位置（作者：很常不滿意，要來回切）。待改、生成中照舊回最上面
let rqDoneTop = 0;
function rqSetTab(k) { if (rqTab === 'done' && !$('#requests').hidden) rqDoneTop = $('#rqBody').scrollTop; rqTab = k; try { localStorage.setItem('editor-requests-tab', k); } catch { /* 只是記住分頁 */ } }
function rqTabsHtml() {
  const tabs = [['pend', '待改', rqPending().length], ['gen', '生成中', app.requests.filter(rqGenerating).length], ['done', '已改完', rqRoundRows().length]];
  return tabs.map(([k, t, n]) => `<button role="tab" data-rq="tab" data-tab="${k}" class="${k === rqTab ? 'on' : ''}" aria-selected="${k === rqTab}">${t}（${n}）</button>`).join('');
}
// 068 已改完＝最近一輪回饋的修改紀錄（伺服器讀 r<N>.md「改了哪幾段」、比對每段現在用哪一版），不是歷來全部；
// 每段可以「用上一版」退回這一輪改之前、退回後也能「改回」（作者：已改完如果不想採納，希望用上一個版本也是有彈性的）
let rqUseArm = '', roundLoading = null;
const rqRoundRows = () => (app.round?.round ? app.round.rows : []);
async function loadRound() {
  if (roundLoading) return roundLoading;
  roundLoading = (async () => {
    const was = app.round?.job;
    const r = await api('GET', '/api/round');
    if (r.ok && r.data) app.round = r.data;
    const j = app.round?.job;
    if (was?.state === 'running' && j && j.at === was.at && j.state !== 'running') toast(j.message, j.state === 'done' ? 'ok' : 'warn', j.state === 'done' ? 6000 : 15000);
    renderRequests();
    if (j?.state === 'running') setTimeout(loadRound, 2000);
  })().finally(() => { roundLoading = null; });
  return roundLoading;
}
function rqRoundHtml(cur) {
  const R = app.round;
  if (!R) return '<p class="ip-note">讀取中…（要比對每段現在用哪一版，長片要幾秒）</p>';
  if (!R.round) return '<p class="ip-note">還沒有改完的回饋輪</p>';
  const busy = R.job?.state === 'running' ? R.job : null;
  const why = busy ? `${busy.seg} 正在換版本，等它做完` : R.open ? `AI 正在改（${R.open} 還沒收尾），等它做完再換版本` : '';
  const btn = (x, ver, text, tip) => {
    if (busy?.seg === x.id) return '<span class="rq-sent generating" role="status">換版本中…</span>';
    const k = `${x.id}:${ver}`, armed = rqUseArm === k;
    return `<button class="small${armed ? ' primary' : ' ghost'}${why ? ' is-disabled' : ''}" data-rq="use" data-id="${esc(x.id)}" data-ver="${esc(ver)}" data-why="${esc(why)}" data-tip="${esc(tip)}">${armed ? `再按一次：換成 ${esc(ver)}` : text}</button>`;
  };
  const row = (x) => {
    const i = rqInfo(x.id);
    const lab = i ? esc(i.label) : '';
    const tag = x.kind === 'new' ? '<span class="chip-t">新的段</span>' : x.kind === 'removed' ? '<span class="chip-t">拿掉了</span>'
      : x.state === 'reverted' ? `<span class="rq-sent reverted" role="status">已退回 ${esc(x.before)}</span>` : x.state === 'later' ? '<span class="rq-sent" role="status" data-tip="這一輪之後又改過（剪輯台或 AI）">之後又改過</span>' : '';
    const see = i ? `<button class="small ghost" data-rq="result" data-id="${esc(x.id)}" data-tip="切到完成影片預覽，跳到這段開頭">▶ 看結果</button>` : '';
    // 112 不滿意：切到待改分頁、選好這段，直接寫想再怎麼調（寫了就是一筆新的待改）
    const again = i ? `<button class="small ghost" data-rq="again" data-id="${esc(x.id)}" data-tip="還不滿意：切到「待改」寫這段想再怎麼調（寫了就進待改）">✎ 再調整</button>` : '';
    const use = x.kind !== 'changed' || x.state === 'gone' || x.state === 'unknown' ? ''
      : x.state === 'reverted' ? btn(x, x.after, `↪ 改回 ${esc(R.round)} 的版本`, `換回 ${R.round} 改的那一版（${x.after}）`)
      : btn(x, x.before, '↩ 用上一版', `不採納 ${R.round} 的修改：換回改之前的 ${x.before}（現在的樣子會存成一版，可以再改回來；背景跑 build、audit 約 1 分鐘）`);
    return `<li class="rq-item done${x.state === 'reverted' ? ' reverted' : ''}${x.id === cur ? ' cur' : ''}"><div class="h"><b>${esc(x.id)}</b><span class="lab">${lab}</span>${tag}</div><div class="what" data-tip="${esc(x.note)}">${esc(x.note)}</div>${see || use ? `<div class="acts">${see}${again}${use}</div>` : ''}</li>`;
  };
  return `<p class="ip-note">${esc(R.round)}${R.time ? `（${esc(R.time)}）` : ''}改了 ${R.rows.length} 段。不採納就按「↩ 用上一版」：換回這一輪改之前的樣子，現在的樣子會留著，可以再改回來。${why ? `<br>${esc(why)}。` : ''}${R.listError ? `<br>讀不到各段的版本，先不能換：${esc(R.listError)}` : ''}</p><ul class="rq-list">${R.rows.map(row).join('')}</ul>`;
}
async function rqUse(b) {
  const k = `${b.dataset.id}:${b.dataset.ver}`;
  if (rqUseArm !== k) { rqUseArm = k; renderRequests(); return; }
  rqUseArm = '';
  const r = await api('POST', '/api/round/use', { seg: b.dataset.id, ver: b.dataset.ver });
  if (!r.ok) { toast(r.data?.message || '換版本失敗', 'warn', 6000); renderRequests(); return; }
  toast(`${b.dataset.id} 換成 ${b.dataset.ver}：背景跑 build、audit（約 1 分鐘），好了會通知`, 'ok', 5000);
  app.round = { ...app.round, job: r.data.job };
  renderRequests();
  setTimeout(loadRound, 2000);
}
function rqListsHtml(cur) {
  const pend = rqPending(), gen = app.requests.filter(rqGenerating), done = app.requests.filter((r) => r.done);
  const lab = (r) => { const i = rqInfo(r.id); return i ? esc(i.label) : '<span class="gone">找不到這段（可能被 AI 改名或刪掉了）</span>'; };
  const go = (r) => `<button class="small ghost" data-rq="go" data-id="${esc(r.id)}" data-tip="跳到這段">↗</button>`;
  const del = (r) => `<button class="small ghost" data-rq="del" data-id="${esc(r.id)}" data-tip="從修改單拿掉" aria-label="拿掉 ${esc(r.id)}">✕</button>`;
  const badge = (r) => { const s = rqStatus(r); return s.label ? `<span class="rq-sent ${s.cls}" role="status" data-tip="${esc(s.detail)}">${s.label}</span>` : ''; };
  const failedWhy = (r) => { const st = rqStatus(r); return st.cls === 'failed' ? `<div class="what err-ink">${esc(st.detail)}</div>` : ''; };
  // 099 上面「這段想改」正在編輯的段：清單只留一行「編輯中」，不再把標籤、描述重複一次（作者：填修改單時下面同步出現，感覺很怪）。
  //   段數、複製給 AI 照樣算它；狀態（已複製、生成失敗…）和「拿掉這段」都在上面那區。編輯區只在待改分頁
  const editing = rqTab === 'pend' && cur && rqInfo(cur) ? cur : null;
  const item = (r) => r.id === editing ? `<li class="rq-item cur editing"><div class="h"><b>${esc(r.id)}</b><span class="lab">${lab(r)}</span><span class="rq-editing" data-tip="這段的標籤、描述在上面編輯">編輯中</span></div></li>`
    : `<li class="rq-item${r.id === cur ? ' cur' : ''}"><div class="h"><b>${esc(r.id)}</b><span class="lab">${lab(r)}</span>${badge(r)}${go(r)}${del(r)}</div>${failedWhy(r)}
    ${r.tags.length || r.redo ? `<div class="chips">${r.redo ? '<span class="chip-t chip-redo">重新設計</span>' : ''}${r.tags.map((t) => `<span class="chip-t">${esc(t)}</span>`).join('')}</div>` : ''}${r.note.trim() ? `<div class="note">${esc(r.note.trim())}</div>` : ''}</li>`;
  const pi = pend.map(item).join(''), gi = gen.map(item).join('');
  const body = rqTab === 'gen' ? (gi ? `<p class="ip-note">AI 正在改，複製給 AI 不會再送這幾段；改了它的標籤或描述就回到待改</p><ul class="rq-list">${gi}</ul>` : '<p class="ip-note">沒有生成中的段</p>')
    : rqTab === 'done' ? rqRoundHtml(cur)
    : (pi ? `<ul class="rq-list">${pi}</ul>` : `<p class="ip-note">${gen.length ? '沒有新的待改（生成中的在「生成中」分頁）' : done.length ? '都改完了' : '還沒有'}</p>`);
  return `<section class="ip-sec rq-lists">${body}</section>`;
}
function renderRequests() {
  rqSync();
  const pend = rqPending();
  $('#rqCount').textContent = pend.length ? String(pend.length) : '';
  const marks = app.requests.map((r) => `${r.id}${r.done ? '✓' : '✎'}`).join();
  if (marks !== rqMarks) { rqMarks = marks; timeline.invalidate(); }
  const open = !$('#requests').hidden;
  $('#btnRequests').setAttribute('aria-pressed', String(open));
  const tab = $('.side-tabs [data-side="rq"]');
  tab.textContent = pend.length ? `修改單 ${pend.length}` : '修改單';
  if (!open) return;
  const id = rqSegOf(app.selection), top = $('#rqTop');
  // 正在打描述：不重畫輸入框（會丟游標、打斷注音），只更新狀態列
  if (document.activeElement?.id === 'rqNote' && top.dataset.id === (id || '')) $('#rqState').innerHTML = rqStateHtml(id);
  else { top.dataset.id = id || ''; top.innerHTML = rqTopHtml(id); }
  top.hidden = rqTab !== 'pend';
  $('#rqTabs').innerHTML = rqTabsHtml();
  $('#rqLists').innerHTML = rqListsHtml(id);
  $('#rqFoot').innerHTML = `<button class="primary${pend.length ? '' : ' is-disabled'}" data-rq="copy" data-why="${app.requests.length ? '沒有待改的段（生成中、已改完的不會再送）' : '修改單是空的'}">複製給 AI（${pend.length} 段待改）</button>
    <p class="ip-note" data-tip="完整內容存在 ${esc(app.server?.project?.dir || '')}/work/feedback/editor-requests.md">複製後貼給 AI；AI 開始改之後，這段會顯示「生成中」。</p>
    ${app.requests.length ? `<button class="small ghost" data-rq="clear">${rqClearArm ? '再按一次清空' : '清空修改單'}</button>` : ''}`;
}
// 複製給 AI 的只有這一行（待改的完整內容存在 editor-requests.md，AI 讀檔）
// 剪輯台的「生成中／已改完／失敗」由 versions.mjs begin --requests、finish 自己回報，這裡只給開輪那一條
const rqCommand = (pending = rqPending()) => rqCommandOf(app.server?.project?.dir || '', pending);
function rqMarkdown() {
  const items = rqPending().map((r) => {
    const i = rqInfo(r.id);
    return i ? { ...r, label: i.label, what: i.what, file: i.file, out: i.out, span: i.span, gap: !!i.gap, kind: rqKind(i.sc), subs: i.subs, prev: i.prev, next: i.next } : { ...r, missing: true };
  });
  return rqMarkdownOf({ project: app.server?.project?.dir || '', stamp: rqStamp(), items });
}
// 寫進剪貼簿：瀏覽器不讓用 clipboard API 時退回舊方法；兩個都不行回 false
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 下面退回舊方法 */ }
  const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
// 062：輸出過之後「整理這集的調整給 AI」：伺服器寫 work/feedback/learn.md（回饋輪、剪輯台手改、改版紀錄），剪貼簿只放一行指令
async function learnCopy() {
  const r = await api('POST', '/api/learn', {});
  if (!r.ok || !r.data?.line) { toast(`整理失敗：${r.data?.message || r.status}`, 'err', 7000); return; }
  const c = r.data.counts || {};
  const sum = `回饋 ${c.rounds ?? 0} 輪、剪輯台手改 ${c.edits ?? 0} 項、字幕 ${c.subtitles ?? 0} 處`;
  if (await copyText(r.data.line)) toast(`整理好了（${sum}），存在 ${r.data.file}；指令已複製 → 貼給 AI`, 'ok', 7000);
  else toast(`整理好了（${sum}），存在 ${r.data.file}，但沒辦法寫進剪貼簿 → 跟 AI 說「照這集的調整紀錄學我的習慣」`, 'warn', 8000);
}
// 先存檔（完整修改單），存成功才複製那一行指令：存失敗時剪貼簿不會指到舊檔
async function rqCopy() {
  const n = rqPending().length;
  const submitted = rqPending().map((r) => ({ ...r }));
  const snapshot = new Map(rqPending().map((r) => [r.id, r.t]));
  const r = await api('POST', '/api/requests', { markdown: rqMarkdown() });
  const saved = r.ok ? r.data?.file : null;
  if (!saved) { toast(`修改單存檔失敗：${r.data?.message || r.status}`, 'err', 7000); return; }
  app.server.requests = r.data.requests;
  // 複製等待期間若有編輯，保留原本那批的段與版本，不把新需求誤標成已複製。
  const cmd = rqCommand(submitted);
  const copied = await copyText(cmd);
  if (copied) {
    for (const item of app.requests) if (snapshot.has(item.id) && snapshot.get(item.id) === item.t) item.copiedRevision = r.data.requests.revision;
    rqStore();
    toast(`${n} 段存到 ${saved}，指令已複製 → 貼給 AI`, 'ok', 6000);
  }
  else toast(`${n} 段存到 ${saved}，但沒辦法寫進剪貼簿 → 跟 AI 說「照剪輯台修改單改」`, 'warn', 7000);
  renderRequests();
}
function onRqClick(e) {
  const b = e.target.closest('[data-rq]');
  if (!b) return;
  if (b.classList.contains('is-disabled')) { if (b.dataset.why) toast(b.dataset.why, 'warn', 3000); return; }
  const act = b.dataset.rq;
  if (act !== 'clear') rqClearArm = false;
  if (act === 'use') { rqUse(b); return; }
  if (rqUseArm) { rqUseArm = ''; renderRequests(); }
  if (act === 'tab') { rqSetTab(b.dataset.tab); renderRequests(); $('#rqBody').scrollTop = rqTab === 'done' ? rqDoneTop : 0; if (rqTab === 'done') loadRound(); return; }
  if (act === 'again') {
    const it = app.itemsView.find((x) => x.id === b.dataset.id);
    if (!it) { toast('找不到這段（可能被 AI 改名或刪掉了）', 'warn'); return; }
    rqSetTab('pend');
    app.select({ kind: it.type === 'media' ? 'media' : 'item', id: it.id }); app.seek(it.start + 0.05); timeline.ensureVisible(it.start, false);
    $('#rqBody').scrollTop = 0;
    setTimeout(() => $('#rqNote')?.focus(), 20);
    return;
  }
  if (act === 'tag') {
    const id = $('#rqTop').dataset.id, t = b.dataset.t;
    if (!id) return;
    rqEdit(id, (r) => { r.tags = r.tags.includes(t) ? r.tags.filter((x) => x !== t) : [...r.tags, t]; });
    renderRequests();
    return;
  }
  if (act === 'redo') {
    const id = $('#rqTop').dataset.id;
    if (!id) return;
    rqEdit(id, (r) => { if (b.checked) r.redo = true; else delete r.redo; });
    renderRequests();
    return;
  }
  if (act === 'del') { app.requests = app.requests.filter((x) => x.id !== b.dataset.id); rqStore(); renderRequests(); return; }
  if (act === 'go') {
    if (/^t\d+$/.test(b.dataset.id) && !sceneById(b.dataset.id)) { const g = gapInfo(b.dataset.id); app.seek(g.start); timeline.ensureVisible(g.start, false); app.select({ kind: 'gap', id: b.dataset.id }); return; }
    const it = app.itemsView.find((x) => x.id === b.dataset.id);
    if (!it) { toast('找不到這段（可能被 AI 改名或刪掉了）', 'warn'); return; }
    app.select({ kind: it.type === 'media' ? 'media' : 'item', id: it.id }); app.seek(it.start + 0.05); timeline.ensureVisible(it.start, false);
    return;
  }
  if (act === 'result') {
    if (/^t\d+$/.test(b.dataset.id) && !sceneById(b.dataset.id)) return setMode('player', { focus: gapInfo(b.dataset.id).start });
    const it = app.itemsView.find((x) => x.id === b.dataset.id);
    if (!it) { toast('找不到這段（可能被 AI 改名或刪掉了）', 'warn'); return; }
    app.select({ kind: it.type === 'media' ? 'media' : 'item', id: it.id });
    return setMode('player', { focus: it.start + 0.05 });
  }
  if (act === 'copy') return rqCopy();
  if (act === 'clear') {
    if (!rqClearArm) { rqClearArm = true; renderRequests(); return; }
    rqClearArm = false; app.requests = []; rqStore(); renderRequests();
  }
}
// write：從「寫進修改單」這類入口打開，切到待改分頁（上方「修改單」按鈕只是開關，留在上次看的分頁）
function setRequestsOpen(open, write = true) { if (open && write) rqSetTab('pend'); setSide(open ? 'rq' : 'insp', { open }); }
// 視窗窄時右側面板變抽屜：平常收起來，影片和時間軸都看得到
function setDrawer(open) {
  $('#inspector').classList.toggle('open', open);
  $('#btnSide').setAttribute('aria-pressed', String(open));
}
// 視窗矮時時間軸變薄，把高度留給影片；使用者也可以自己拖預覽和時間軸中間那條線（記在這個瀏覽器）
const LANE_KEY = 'auto-edit-editor.lane-scale';
function rebuildHeads() { $('#tlHeads').dataset.built = ''; renderHeads(); timeline.invalidate(); }
function fitLayout() {
  if (timeline.setCompact(window.innerHeight < 860)) rebuildHeads();
}
{
  const saved = Number(storage.get(LANE_KEY));
  if (saved > 0) timeline.setScale(saved);
  const grip = $('#tlResize');
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = timeline.totalH, s0 = timeline.scale;
    const mv = (ev) => { if (timeline.setScale(s0 * Math.max(0.2, (h0 + (y0 - ev.clientY)) / h0))) rebuildHeads(); };
    const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); storage.set(LANE_KEY, String(timeline.scale)); };
    grip.addEventListener('pointermove', mv);
    grip.addEventListener('pointerup', up);
  });
  grip.addEventListener('dblclick', () => { timeline.setScale(1); rebuildHeads(); storage.set(LANE_KEY, '1'); });
  grip.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 1.1, ArrowDown: 1 / 1.1 }[e.key];
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    if (timeline.setScale(timeline.scale * d)) { rebuildHeads(); storage.set(LANE_KEY, String(timeline.scale)); }
  });
}

// ---------- 右側面板的寬度（048）：預覽和面板中間那條線左右拖；記在這個瀏覽器，沒拖過＝樣式表的預設（372px，窄螢幕 300px） ----------
const INSP_KEY = 'auto-edit-editor.insp-w';
const INSP_W = { min: 280, max: 720, keep: 480, step: 16 };   // keep＝預覽至少留多寬
{
  const ws = $('#workspace'), grip = $('#inspResize'), insp = $('#inspector');
  const limit = () => Math.max(INSP_W.min, Math.min(INSP_W.max, window.innerWidth - INSP_W.keep));
  const apply = (w) => { if (w > 0) ws.style.setProperty('--insp-w', `${Math.round(clamp(w, INSP_W.min, limit()))}px`); else ws.style.removeProperty('--insp-w'); };
  const now = () => Math.round(insp.getBoundingClientRect().width);
  const save = () => storage.set(INSP_KEY, ws.style.getPropertyValue('--insp-w') ? String(now()) : '');
  apply(Number(storage.get(INSP_KEY)) || 0);
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('drag');
    const x0 = e.clientX, w0 = now();
    const mv = (ev) => apply(Math.max(INSP_W.min, w0 + (x0 - ev.clientX)));
    const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); grip.classList.remove('drag'); save(); };
    grip.addEventListener('pointermove', mv);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  grip.addEventListener('dblclick', () => { apply(0); save(); });
  grip.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: INSP_W.step, ArrowRight: -INSP_W.step }[e.key];
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    apply(Math.max(INSP_W.min, now() + d)); save();
  });
  // 視窗變窄：拖寬過的面板跟著縮，預覽不會被擠到看不見
  window.addEventListener('resize', () => { if (ws.style.getPropertyValue('--insp-w')) apply(Number(storage.get(INSP_KEY)) || now()); });
}

// ---------- 右側面板：屬性、段落、字幕、修改單同一欄切換 ----------
let sideTimer = null, sideReveal = false;   // sideReveal：下一次重畫清單時捲到「現在」那一列（114，規則在 markNowRow 上面）
function setSide(name, { open = true } = {}) {
  app.side = name;
  if (open) setDrawer(true);
  const panes = { insp: '#sideInsp', segs: '#sideSegs', cues: '#sideCues', rq: '#requests', issues: '#sideIssues' };
  for (const [k, sel] of Object.entries(panes)) $(sel).hidden = k !== name;
  for (const b of $$('.side-tabs [data-side]')) { const on = b.dataset.side === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
  try { localStorage.setItem('editor-requests-open', name === 'rq' ? '1' : '0'); } catch { /* 只是記住開關 */ }
  renderRequests();
  sideReveal = true;
  renderSide();
}
// 114 滑鼠還按在清單上就先不重畫：點別句時，正在改的那一格先失去焦點、排了重畫；放開前清單換掉的話，這一下點擊會落空
function renderSideSoon() { if (!sideTimer) sideTimer = setTimeout(() => { sideTimer = null; if ($('.side-list:active')) renderSideSoon(); else renderSide(); }, 60); }
function renderSide() { if (app.side === 'segs') renderSegList(); else if (app.side === 'cues') renderCueList(); }
const mmssOf = (t) => { const s = Math.max(0, Math.floor(t)), m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, '0')}`; };
const parseClock = (q) => { const m = /^(\d+):(\d{1,2})$/.exec(q.trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const segKind = (it) => (sceneById(it.id)?.design ? 'design' : it.type);
const isChapter = (sc) => segType(sc) === 'scene' && findSceneDef(app.server?.schema?.scenes, sc.scene)?.key === 'chapter';

function renderSegList() {
  const q = $('#segSearch').value.trim().toLowerCase(), at = parseClock(q);
  const sel = rqSegOf(app.selection);
  const out = [];
  let shown = 0, lastCh = null;
  for (const it of app.itemsView) {
    const sc = sceneById(it.id);
    const outT = outOf(it.start, timing(app.edit));
    if (sc && isChapter(sc)) lastCh = sc.slots?.title ? `${sc.slots.title}${sc.slots.sub ? `　${sc.slots.sub}` : ''}` : it.id;
    const hit = !q || (at != null ? at >= outT && at < outOf(it.end, timing(app.edit)) : `${it.id} ${it.title} ${segCues(it)}`.toLowerCase().includes(q));
    if (!hit) continue;
    if (lastCh && !q) { out.push(`<li class="side-ch">${esc(lastCh)}</li>`); lastCh = null; }
    const mark = app.rqMark?.(it.id);
    const isSel = sel === it.id;
    // 主標是時間＋在講什麼；段號放最後，跟 AI 說要改哪段時才用得到。⚠ 只標作者要看的
    out.push(`<li class="side-row k-${segKind(it)}${isSel ? ' sel' : ''}" data-seg="${esc(it.id)}"><span class="t">${mmssOf(outT)}</span><span class="x">${esc(it.title)}${it.type === 'media' && speedSummary(it.knots) ? `<small class="sp-note">${esc(speedSummary(it.knots))}</small>` : ''}</span><span class="i">${esc(it.id)}</span><span class="m">${mark === 'todo' ? '✎' : mark === 'done' ? '✓' : app.authorFlags?.has(it.id) ? '⚠' : ''}</span>${isSel ? `<div class="side-acts"><button class="small" data-seg-act="insp">看屬性</button><button class="small" data-seg-act="req">✎ 寫進修改單</button>${app.server?.preview?.built && app.mode !== 'player' ? '<button class="small" data-seg-act="final">在完成影片預覽看</button>' : ''}</div>` : ''}</li>`);
    shown++;
  }
  $('#segList').innerHTML = out.join('') || '<li class="side-ch">沒有符合的段</li>';
  $('#segCount').textContent = q ? `找到 ${shown} 段` : `${shown} 段`;
  markNowRow(true);
}
const segCues = (it) => app.cues.filter((c) => c.end > it.start + 0.05 && c.start < it.end - 0.05).map((c) => c.text).join(' ');

let cueEditing = null;   // 字幕分頁正在改哪一句（點那句才進去，離開輸入框就清掉）
// 093 字幕分頁的「補錄」：哪幾句標記了要重錄（補錄台的標記；照句號）
let retakeMarked = new Set();
async function loadRetakeMarks() {
  try {
    const d = await fetch('/api/retake', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
    retakeMarked = new Set((d?.items || []).filter((x) => x.state?.mark).flatMap((x) => x.ns || []));
    renderCueList();
  } catch { /* 補錄台不在（舊服務、示範頁）：按鈕照樣顯示 */ }
}
setTimeout(loadRetakeMarks, 800);
async function toggleRetakeMark(n) {
  try {
    const r = await fetch('/api/retake/mark-cue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n, on: !retakeMarked.has(n) }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message);
    if (j.on) retakeMarked.add(n); else retakeMarked.delete(n);
    renderCueList();
    toast(j.on ? `第 ${n} 句加進補錄台（共標記 ${j.summary?.marked ?? 1} 處）：頁首「補錄台」去錄，或在那裡匯出標記 txt` : `第 ${n} 句取消補錄標記`, 'ok', 3200);
  } catch (e) { toast(`標記不了：${e.message}`, 'warn', 4000); }
}
function renderCueList() {
  const raw = $('#cueSearch').value.trim(), q = raw.toLowerCase(), n = /^#?(\d+)$/.exec(raw)?.[1];
  const sel = app.selection?.kind === 'cue' ? app.selection.id : null;
  const list = app.cues.filter((c) => (!marksOnly || app.isMark(c.n) || app.hasWords(c.n)) && (!q || (n ? c.n === Number(n) : c.text.toLowerCase().includes(q))));
  const max = capMax();
  // 正在這一頁改字：不重畫，不然游標會跑掉（重點字幕的開關原地換）
  if (document.activeElement?.classList.contains('cue-edit')) { sideReveal = false; syncMarkRows(); return; }
  // 正在改的那一句：字原地換成輸入框（不多一行）；離開就換回字。每一句右邊是重點字幕的開關（038；實心＝重點，那一列左邊一條主色）
  $('#cueList').innerHTML = list.map((c) => {
    const isSel = sel === c.n, over = visibleLen(c.text) > max, em = app.isMark(c.n), emw = app.hasWords(c.n);
    const text = cueEditing === c.n ? `<input class="cue-edit${over ? ' over' : ''}" value="${esc(c.text)}" data-orig="${esc(c.text)}" aria-label="改第 ${c.n} 句字幕">` : `<span class="x${over ? ' over' : ''}">${cueHtml(c)}</span>`;
    return `<li class="side-row cue${isSel ? ' sel' : ''}${em ? ' em' : ''}${emw ? ' emw' : ''}" data-cue="${c.n}"><span class="t">${mmssOf(outOf(c.start, timing(app.edit)))}</span>${text}<button type="button" class="cue-mark" data-mark tabindex="-1" aria-pressed="${em || emw}" aria-label="第 ${c.n} 句重點字幕" data-tip="重點字幕：這一則改用主色底的重點樣式（選到這一句時按 H）。只要標幾個字：點這一句改字，選那幾個字再按這裡（或 ${EMPH_KEY}）">重點</button><button type="button" class="cue-mark cue-rt" data-retake tabindex="-1" aria-pressed="${retakeMarked.has(c.n)}" aria-label="第 ${c.n} 句標記補錄" data-tip="要重錄：標記起來加進補錄台（再按一次取消）。補錄台可以直接錄，或匯出標記 txt">${retakeMarked.has(c.n) ? '🔖 補錄' : '補錄'}</button></li>`;
  }).join('') || `<li class="side-ch">${marksOnly && !q ? '還沒有重點字幕：按上面的「重點」回到全部，點任何一句右邊的「重點」（只標幾個字：點那一句、選字再按「重點」）' : '沒有符合的字幕'}</li>`;
  $('#cueCount').textContent = q || marksOnly ? `找到 ${list.length} 句` : `${list.length} 句`;
  syncMarkRows();
  markNowRow(true);
}

// ---------- 現在播到哪一段 ----------
let nowKey = null, nowRowKey = null;
// 114 清單什麼時候自己捲到「現在」那一列：換選取、開分頁、搜尋（sideReveal），和播放中換到下一列。只是重畫（改完字、標補錄、存檔）停在原地；
// 播放中使用者把清單捲走（sideAway）就不拉回來，捲回看得到「現在」那一列、或點了任何一段才繼續跟
let sideAway = false;
for (const id of ['#segList', '#cueList']) $(id).addEventListener('wheel', () => { sideAway = true; }, { passive: true });
const rowInView = (row, list) => { const r = row.getBoundingClientRect(), b = list.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; };
function currentSeg(t) {
  // 差一格內也算（跳段時播放頭會對齊到格，可能落在起點前一點）；同類疊在一起時算最後開始的那段
  const on = app.itemsView.filter((it) => t >= it.start - 0.034 && t < (it.shownEnd ?? it.end));
  const rank = (it) => (it.type === 'media' ? 0 : it.type === 'custom' ? 1 : it.type === 'scene' ? 2 : 3);
  return on.sort((a, b) => rank(a) - rank(b) || b.start - a.start)[0] || null;
}
function renderNow() {
  placeEndDrag();
  const seg = currentSeg(app.t);
  const gap = seg ? null : app.uncovered.find(([a, b]) => app.t >= a && app.t < b);
  const voice = !seg && !gap && app.voiceOnly.some(([a, b]) => app.t >= a && app.t < b);
  const head = app.lead > 0 && app.t < -1e-3;   // 126 播放頭在片頭封面
  const card = !seg && !gap && app.endDur > 0 && app.t > app.dur + 1e-3;   // 076 播放頭在片尾卡那幾秒
  const key = seg ? `s:${seg.id}:${seg.title}` : gap ? `g:${gap[0]}` : card ? `end:${app.endQuoteShown()}` : head ? 'head' : voice ? 'voice' : 'none';
  markNowRow();
  if (key === nowKey) return;
  nowKey = key;
  const bar = $('#nowBar');
  if (seg) bar.innerHTML = `<span class="k">現在</span><span class="x" title="${esc(seg.title)}">${esc(seg.title)}</span><button class="i small ghost" data-now="go" data-tip="選這段，看能改什麼">${esc(seg.id)}</button><button class="small" data-now="req">✎ 這段想改</button>`;
  else if (gap) bar.innerHTML = `<span class="k">現在</span><span class="x">這裡只有講者，沒有字卡</span><button class="small" data-now="gap">✎ 這裡想加畫面</button>`;
  else if (card) bar.innerHTML = `<span class="k">現在</span><span class="x">片尾卡${app.endQuoteShown() ? `：${esc(app.endQuoteShown())}` : ''}</span>`;
  else if (head) bar.innerHTML = '<span class="k">現在</span><span class="x">片頭封面（還沒有聲音）</span><button class="small" data-now="cover">調秒數</button>';
  else bar.innerHTML = `<span class="k">現在</span><span class="x">${voice ? '這裡只有聲音' : '這裡只有講者'}</span>`;
}
function markNowRow(force = false) {
  if (app.side !== 'segs' && app.side !== 'cues') return;
  const isSeg = app.side === 'segs';
  const id = isSeg ? currentSeg(app.t)?.id : app.cues.find((c) => app.t >= c.start && app.t < c.end)?.n;
  const key = `${app.side}:${id}`;
  const moved = key !== nowRowKey, playing = engine().playing;
  if (!force && !moved) return;
  nowRowKey = key;
  const list = isSeg ? $('#segList') : $('#cueList'), old = list.querySelector('.side-row.now');
  if (sideReveal || (moved && !playing) || (old && rowInView(old, list))) sideAway = false;
  old?.classList.remove('now');
  const reveal = sideReveal;
  sideReveal = false;
  if (id == null) return;
  const row = list.querySelector(isSeg ? `[data-seg="${CSS.escape(String(id))}"]` : `[data-cue="${id}"]`);
  if (!row) return;
  row.classList.add('now');
  if (reveal || (playing && moved && !sideAway && !list.matches(':active'))) row.scrollIntoView({ block: 'nearest' });
}
function neighborSeg(dir) {
  const list = app.itemsView;
  if (!list.length) return;
  const cur = currentSeg(app.t);
  const i = cur ? list.indexOf(cur) : list.findIndex((it) => it.start > app.t) - (dir > 0 ? 1 : 0);
  const next = list[Math.max(0, Math.min(list.length - 1, i + dir))];
  if (next) goToSeg(next.id);
}
$('.side-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-side]'); if (b) setSide(b.dataset.side); });
$('#btnSide').addEventListener('click', () => setDrawer(!$('#inspector').classList.contains('open')));
$('#btnSideClose').addEventListener('click', () => setDrawer(false));
window.addEventListener('resize', fitLayout);
$('#segSearch').addEventListener('input', () => { sideReveal = true; renderSegList(); });
$('#cueSearch').addEventListener('input', () => { sideReveal = true; renderCueList(); });
for (const id of ['#segSearch', '#cueSearch']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; sideReveal = true; renderSide(); e.target.blur(); } if (e.key === 'Enter') { e.preventDefault(); const r = e.target.closest('.side-pane').querySelector('.side-row'); r?.click(); } });
$('#segList').addEventListener('click', (e) => {
  const row = e.target.closest('[data-seg]');
  if (!row) return;
  const id = row.dataset.seg, act = e.target.closest('[data-seg-act]')?.dataset.segAct;
  if (act === 'insp') { setSide('insp'); return; }
  if (act === 'req') { setRequestsOpen(true); return; }
  const it = app.itemsView.find((x) => x.id === id);
  if (act === 'final' && it) { setMode('player', { focus: it.start + 0.05 }); return; }
  goToSeg(id);
});
$('#cueMarksOnly').addEventListener('click', () => { marksOnly = !marksOnly; sideReveal = true; renderCueList(); });
// 點一句跳過去：停在那一句裡面（r8）。停在起點的話，播放器對齊到前一格，完成影片預覽顯示的是上一句，邊改邊看會對不上
const cueSeekT = (c) => Math.min(c.start + 0.05, (c.start + c.end) / 2);
// 重點字幕的開關：按下去不搶焦點（正在改字的那一句照樣可以標，游標留在原地）
$('#cueList').addEventListener('mousedown', (e) => { if (e.target.closest('[data-mark], [data-retake]')) e.preventDefault(); });
$('#cueList').addEventListener('click', (e) => {
  const row = e.target.closest('[data-cue]');
  if (!row || e.target.matches('.cue-edit')) return;
  const n = Number(row.dataset.cue), c = app.cues.find((x) => x.n === n);
  if (!c) return;
  if (e.target.closest('[data-retake]')) { toggleRetakeMark(n); return; }
  if (e.target.closest('[data-mark]')) {
    // 沒在播放就跳到那一句，預覽畫面上馬上看得到重點樣式；播放中不打斷
    if (!engine().playing && cueEditing == null) { app.seek(cueSeekT(c)); timeline.reveal(c.start, c.end); app.select({ kind: 'cue', id: n }, { lane: 'cap' }); }
    toggleMark(n);
    return;
  }
  app.seek(cueSeekT(c)); timeline.reveal(c.start, c.end);
  app.select({ kind: 'cue', id: n }, { lane: 'cap' });
  cueEditing = n;
  renderCueList();
  const i = $('#cueList .cue-edit');
  i?.focus({ preventScroll: true }); i?.setSelectionRange(i.value.length, i.value.length);   // r8：點了就原地改，清單不捲動（作者：「畫面會有往上跳的問題」）
});
// 字幕分頁改字：打一個字就算數（會自動存），和屬性面板一樣；只是點進來沒打字，什麼都不會寫。Esc 回到點進來時的字
const liveCue = (i) => { const n = Number(i.closest('[data-cue]').dataset.cue); if (i.value.trim()) setCue(n, { text: i.value }, { coalesce: `cap-${n}` }); };
$('#cueList').addEventListener('input', (e) => { if (e.target.matches('.cue-edit') && !e.isComposing) liveCue(e.target); });
$('#cueList').addEventListener('compositionend', (e) => { if (e.target.matches('.cue-edit')) liveCue(e.target); });
$('#cueList').addEventListener('keydown', (e) => {
  if (!e.target.matches('.cue-edit')) return;
  if (capWordKey(e)) return;   // 091 ⌘B／Ctrl+B：只標選到的那幾個字
  const i = e.target;
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); i.blur(); renderCueList(); }
  if (e.key === 'Escape') { if (i.value !== i.dataset.orig) { i.value = i.dataset.orig; liveCue(i); } i.blur(); renderCueList(); }
  e.stopPropagation();
});
$('#cueList').addEventListener('focusout', (e) => {
  if (!e.target.matches('.cue-edit')) return;
  const i = e.target;
  if (!i.value.trim()) { i.value = i.dataset.orig; liveCue(i); toast('字幕不能是空的，已經回到原本的字；不要這句請到「屬性」刪除', 'warn'); }
  cueEditing = null;   // 點別處、Enter、Esc 都會走到這裡：離開編輯，那句換回一般的字
  renderSideSoon();
});
$('#nowBar').addEventListener('click', (e) => {
  const act = e.target.closest('[data-now]')?.dataset.now;
  if (act === 'cover') { app.select({ kind: 'cover', id: 'cover' }, { lane: 'cover' }); return; }
  if (!act) return;
  if (act === 'gap') { const g = app.uncovered.find(([a, b]) => app.t >= a && app.t < b); if (g) app.select({ kind: 'gap', id: gapId(g[0]) }); setRequestsOpen(true); return; }
  const seg = currentSeg(app.t);
  if (!seg) return;
  app.select({ kind: seg.type === 'media' ? 'media' : 'item', id: seg.id });
  if (act === 'req') setRequestsOpen(true);
  else if (app.side === 'rq') renderRequests(); else setSide(app.side === 'segs' ? 'segs' : 'insp');
});

// 分鏡表的「在預覽看」、AI 給的網址：?seg=x0410 或 ?t=12:30 打開就停在那裡
function tryDeepLink() {
  const p = new URLSearchParams(location.search), seg = p.get('seg'), t = p.get('t');
  if (app.deepLinked || (!seg && !t)) return;
  if (seg) {
    if (!app.itemsView.some((x) => x.id === seg)) { if (app.reportReady) { app.deepLinked = true; toast(`找不到 ${seg}（可能被 AI 改名或刪掉了）`, 'warn', 5000); } return; }
    app.deepLinked = true;
    goToSeg(seg);
    return;
  }
  const o = parseTC(t), at = o == null ? null : roughT(o);
  app.deepLinked = true;
  if (at != null) { app.seek(at); timeline.reveal(at, at); }
}
$('#rqBody').addEventListener('click', onRqClick);
$('#rqTabs').addEventListener('click', onRqClick);
$('#rqFoot').addEventListener('click', onRqClick);
$('#rqBody').addEventListener('input', (e) => {
  const id = $('#rqTop').dataset.id;
  if (e.target.id !== 'rqNote' || !id) return;
  rqEdit(id, (r) => { r.note = e.target.value; });
  renderRequests();
});
$('#btnRequests').addEventListener('click', () => setRequestsOpen($('#requests').hidden, false));
// 096 圖片、影片拖進修改單：描述裡插入它的路徑。瀏覽器不給路徑，所以把檔名、大小、修改時間交給伺服器去找（專案資料夾 → 桌面、下載、文件、圖片、影片）；只找路徑，不複製、不存檔
const rqHasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let rqDragDepth = 0, rqAttaching = false;
async function rqAttach(files) {
  const id = $('#rqTop').dataset.id;
  if (!id) { toast('先在時間軸點一段，再把檔案拖進修改單', 'warn', 4500); return; }
  if (rqAttaching) { toast('上一個檔還在找，等它好了再拖', 'warn', 3000); return; }
  rqAttaching = true;
  const ta = $('#rqNote');
  let pos = ta && document.activeElement === ta ? ta.selectionStart : null, added = 0;
  try {
    for (const f of files) {
      const found = await api('POST', '/api/requests/attach/find', { name: f.name, size: f.size, modified: f.lastModified });
      if (!found.ok) { toast(`${f.name}：${found.data?.message || found.status}`, 'err', 8000); continue; }
      if (!found.data.found) { toast(`找不到 ${f.name} 放在這台電腦的哪裡（瀏覽器不給路徑；找過專案資料夾和桌面、下載、文件、圖片、影片）→ 把它的完整路徑貼進描述：檔案總管按住 Shift 按右鍵 →「複製路徑」，Mac 按住 Option 按右鍵 →「拷貝路徑名稱」`, 'warn', 14000); continue; }
      const file = found.data.path;
      const ins = rqInsertPath(app.requests.find((x) => x.id === id)?.note || '', file, pos);
      rqEdit(id, (r) => { r.note = ins.note; });
      pos = ins.caret; added++;
      toast(found.data.assets ? `${f.name}：路徑寫進描述了` : `${f.name}：路徑寫進描述了（給 AI 參考；要放進影片的素材，先放進專案的 assets/images/ 或 assets/screen/ 再拖）`, 'ok', found.data.assets ? 4000 : 8000);
    }
  } finally { rqAttaching = false; }
  if (!added) return;
  if (rqTab !== 'pend') rqSetTab('pend');
  $('#rqTop').dataset.id = '';   // 輸入框整個重畫（正在打字時 renderRequests 不動它）
  renderRequests();
  const t2 = $('#rqNote');
  if (t2 && pos != null) { t2.focus(); t2.setSelectionRange(pos, pos); }
}
{
  const pane = $('#requests');
  const off = () => { rqDragDepth = 0; pane.classList.remove('is-dragover'); };
  pane.addEventListener('dragenter', (e) => { if (!rqHasFiles(e)) return; e.preventDefault(); rqDragDepth++; pane.classList.add('is-dragover'); });
  pane.addEventListener('dragover', (e) => { if (!rqHasFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; });
  pane.addEventListener('dragleave', (e) => { if (!rqHasFiles(e)) return; if (--rqDragDepth <= 0) off(); });
  pane.addEventListener('drop', (e) => { if (!rqHasFiles(e)) return; e.preventDefault(); e.stopPropagation(); off(); rqAttach([...(e.dataTransfer?.files || [])]); });
  // 拖到修改單外面：不讓瀏覽器把整頁換成那個檔（沒存的修改會不見）
  document.addEventListener('dragover', (e) => { if (rqHasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => { if (!rqHasFiles(e)) return; e.preventDefault(); toast('檔案請拖到右邊的「修改單」（先點一段），會變成路徑寫進描述', 'warn', 4500); });
}

document.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  const typing = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !['range', 'checkbox'].includes(e.target.type));
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod && k === 's') { e.preventDefault(); save({ notify: true }); return; }
  if (mod && k === 'f' && !document.querySelector('dialog[open]')) { e.preventDefault(); openFind(); return; }
  if (mod && (k === 'z' || k === 'y') && !typing) { e.preventDefault(); if (k === 'y' || e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'b' && !typing) { e.preventDefault(); bladeKey(); return; }
  if (typing || mod || e.altKey) return;
  if (document.querySelector('dialog[open]') || !$('#coach').hidden || !$('#coachFinal').hidden || !$('#coachRough').hidden) return;
  switch (k) {
    case ' ': e.preventDefault(); togglePlay(); break;
    case 'k': stopShuttle(); engine().pause(); break;
    case 'j': shuttle(-1); break;
    case 'l': shuttle(1); break;
    case 'ArrowLeft': e.preventDefault(); step(e.shiftKey ? -1 : -1 / app.fps); break;
    case 'ArrowRight': e.preventDefault(); step(e.shiftKey ? 1 : 1 / app.fps); break;
    case 'ArrowUp': e.preventDefault(); jumpPoint(-1); break;
    case 'ArrowDown': e.preventDefault(); jumpPoint(1); break;
    case 'i': setIn(); break;
    case 'o': setOut(); break;
    case 'v': setTool('select'); break;
    case 'b': bladeKey(); break;
    case 's': toggleSnap(); break;
    case '[': neighborSeg(-1); break;
    case ']': neighborSeg(1); break;
    case 'f': $('#btnFull').click(); break;
    case 'Enter': if (selectedCue()) { e.preventDefault(); openCapEditor(selectedCue().n); } break;
    case 'h': toggleMark(); break;   // 038 重點字幕：選到的那一句（沒選就是播放頭所在的那一句）
    case 'Delete': case 'Backspace': e.preventDefault(); deleteSelection(); break;
    case 'ContextMenu': e.preventDefault(); openSelMenu(); break;   // 050 選單鍵、Shift＋F10：選到的東西的選單（和按右鍵同一份）
    case 'F10': if (!e.shiftKey) return; e.preventDefault(); openSelMenu(); break;
    case 'Escape': app.sel = { a: null, b: null }; app.select(null); setTool('select'); break;
    case '+': case '=': timeline.zoomTo(timeline.pps * 1.6); break;
    case '-': case '_': timeline.zoomTo(timeline.pps / 1.6); break;
    case 'z': if (e.shiftKey) timeline.fit(); break;
    case '?': $('#dlgHelp').showModal(); break;
    case 'Home': e.preventDefault(); step(0); app.seek(app.startAt()); timeline.ensureVisible(app.startAt()); break;
    case 'End': e.preventDefault(); step(0); app.seek(app.endAt()); timeline.ensureVisible(app.endAt()); break;
    default: return;
  }
});
document.addEventListener('compositionstart', () => { app.composing = true; });
document.addEventListener('compositionend', () => { app.composing = false; });
// 切回對話、關分頁：馬上存，不等那一秒。沒存到才擋關頁
document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); });
window.addEventListener('pagehide', flushNow);
// 換到補錄台、封面台、輸出預覽再回來、重新整理：停在剛剛看的地方（這個分頁自己記，一個專案一個）
const lastTKey = () => `editor-t:${app.server?.project?.dir || ''}`;
window.addEventListener('pagehide', () => { try { sessionStorage.setItem(lastTKey(), String(app.t)); } catch { /* 不記也沒關係 */ } });
window.addEventListener('beforeunload', (e) => {
  flushNow();
  // 最新的修改已經送出去（keepalive），換頁、關頁都會存好，不用問。只有真的存不到才問
  const sent = app.inFlight && app.sentSafe && dirtySnap() === app.sentSnap && !app.saveOffline && !app.saveErrors;
  if (isDirty() && !sent) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- 開始 ----------
(async () => {
  fitLayout();
  renderCheck(); renderMode();
  await loadState();
  if (app.lead) app.seek(app.startAt());   // 126 有片頭封面：打開就停在封面開頭
  try { const v = sessionStorage.getItem(lastTKey()); if (v != null && Number.isFinite(Number(v))) { app.seek(Number(v)); timeline.reveal(app.t, app.t); } } catch { /* 從頭開始 */ }   // 網址有 ?seg、?t 的照網址（tryDeepLink 在後面）
  requestAnimationFrame(frame);
  setInterval(pollVersion, 2500);
  // 有成品就開在完成影片預覽：來這裡多半是要看片。?view=sim 才開快速試聽；還沒做過、沒有播放器時留在快速試聽（?view=final 會講原因）
  const view = new URLSearchParams(location.search).get('view'), pv = app.server?.preview;
  if (view === 'final' || (view !== 'sim' && pv?.built && pv?.player?.available)) await setMode('player');
  // 這一頁的提示卡：字幕預覽、完成影片預覽、剪輯台各一張，看過（關掉過）就不再跳
  await hintsReady;
  const hint = roughStage() ? 'coachRough' : app.mode === 'player' ? 'coachFinal' : 'coach';
  if (!hintSeen(hint)) $(`#${hint}`).hidden = false;
  app.started = true;   // 實測用：開場做完了（提示卡要不要跳已經決定）
  tryDeepLink();
})();
