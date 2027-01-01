// plan.json 第一層設定的單點寫入（032 A1）：build.mjs --set／--unset、--to-design，status.mjs --init --format 也呼叫 setPlan。
// AI 手改 plan.json 常常整份重寫、蓋掉剪輯台剛存的修改，或把 "theme": "暗" 這種值寫進去：改由工具每次重新讀檔、只動那個鍵、檢查值。零依賴。
//
//   setPlan(project, { <鍵>: <值>, … }, opts)   → [{ key, from, to }]（只回傳有變的鍵；鍵或值不對丟 Error，訊息以 ✖ 開頭、附「→ 能寫的：…」）
//   unsetPlan(project, [<鍵>, …], opts)         → 同上（to 是 undefined）
//   parsePairs('theme=dark;look.slim=0.6')      → { theme: 'dark', 'look.slim': '0.6' }
//   planSetCmd(P, flags, { label })             → build.mjs --set／--unset：印每一個改動和下一步，回傳結束碼
//   toDesignCmd(P, spec, { label, templateArg }) → build.mjs --to-design：換成內容設計動畫、補 brief、驗收次數歸零、build、印派工
//   opts：{ templateDir（預設這份 shared/template）, plan（plan.json 路徑，預設 <專案>/work/hyperframes/plan.json） }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomic } from './atomic.mjs';
import { listPacks } from './styles.mjs';
import { loadMusic, BED } from './music.mjs';
import { LOOK_LIMITS } from './look.mjs';
import { COVER } from './edit.mjs';
import { CAP_LOOKS, CAP_FONTS, CAP_SIZE, CAP_WEIGHTS, CAP_LIFT, fmtCaptionMarks, parseCaptionMarks } from './caption-style.mjs';
import { readSettings } from './settings.mjs';
import { ENDING_MOTIONS } from './ending.mjs';
import { QUOTE_SIZE } from '../editor/ending-layout.mjs';
import { FRAME, sanitizeScreenFrame } from './screen-frame.mjs';
import { ok, fail, next, cmdLine } from './say.mjs';
import { runToolUntilDoneSync } from './job.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');
const DEFAULT_TEMPLATE = path.resolve(TOOLS, '..');
export const planFileOf = (project) => path.join(project, 'work', 'hyperframes', 'plan.json');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readOpt = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const BAD = Symbol('bad');

const num = (lo, hi) => (v) => {
  const s = String(v).trim();
  const n = typeof v === 'number' ? v : s === '' ? NaN : Number(s);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : BAD;
};
const pick = (list, alias = {}) => (v) => { const s = String(v).trim(); const m = alias[s] ?? s; return list.includes(m) ? m : BAD; };
const track = (v, c) => (v === null || v === 'none' ? null : c.bgm().includes(String(v).trim()) ? String(v).trim() : BAD);
const trackHint = (c) => [...c.bgm(), 'none'].join('／');

// early：還沒有 plan.json 時也能寫（構圖台、換風格這幾步在分鏡之前；剪輯台構圖台也是先建 { "version": 1 }）
const KEYS = {
  theme: { hint: () => 'light／dark', parse: pick(['light', 'dark']), early: true },
  // 070 錄影、圖片段四周的底色（這一集；以後每集的預設用 brand.mjs screen-bg）
  screenBg: { hint: () => 'black（錄影四周黑底，預設）／white（白底）', parse: pick(['black', 'white']), early: true },
  style: { hint: (c) => c.packs().join('／') || '（shared/template/styles/、styles-local/ 都是空的）', parse: (v, c) => (c.packs().includes(String(v).trim()) ? String(v).trim() : BAD), early: true },
  format: { hint: () => 'portrait／landscape', parse: pick(['portrait', 'landscape'], { 直式: 'portrait', 橫式: 'landscape' }), early: true },
  speakerSide: { hint: () => 'left／center／right', parse: pick(['left', 'center', 'right']) },
  chapterBadge: { hint: () => 'true／false', parse: (v) => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : BAD) },
  chapterMap: { hint: () => 'true／false', parse: (v) => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : BAD) },   // 036 本集地圖
  look: { hint: () => 'off', parse: (v) => (v === false || v === 'off' ? false : BAD), early: true },
  'look.color': { hint: () => `${LOOK_LIMITS.color.join('–')}`, parse: num(...LOOK_LIMITS.color), early: true },
  'look.slim': { hint: () => `${LOOK_LIMITS.slim.join('–')}`, parse: num(...LOOK_LIMITS.slim), early: true },
  'look.beauty': { hint: () => `${LOOK_LIMITS.beauty.join('–')}`, parse: num(...LOOK_LIMITS.beauty), early: true },
  'look.belly': { hint: () => `${LOOK_LIMITS.belly.join('–')}`, parse: num(...LOOK_LIMITS.belly), early: true },
  'bed.music': { hint: trackHint, parse: track },
  'bed.volume': { hint: () => '−40–6 dB，0＝原本的音量、−40＝靜音', parse: num(...BED.volume) },
  'outro.from': { hint: () => '#N＝結語金句講完後那一句（不寫＝只播片尾最後 30 秒）', parse: (v) => (/^#\d+(@\S+)?$/.test(String(v).trim()) ? String(v).trim() : BAD) },
  'outro.music': { hint: trackHint, parse: track },
  // 片尾模板（033，lib/ending.mjs）：工作區在 shared/setting.json 設定，這裡只做這一集的例外
  'edit.level': { hint: () => 'true＝拉平人聲大小聲（關掉用 --unset edit.level）', parse: (v) => (v === true || v === 'true' || v === 'on' ? true : BAD) },
  // 126 片頭封面（有封面圖才有作用；剪輯台時間軸最前面的「封面」也能調）
  'edit.cover.hold': { hint: () => `片頭封面停幾秒 ${COVER.holdRange.join('–')}（預設 ${COVER.hold}）`, parse: num(...COVER.holdRange) },
  'edit.cover.fade': { hint: () => `片頭封面漸隱幾秒 ${COVER.fadeRange.join('–')}（預設 ${COVER.fade}，0＝不漸隱）`, parse: num(...COVER.fadeRange) },
  ending: { hint: () => 'false＝這一集不要片尾', parse: (v) => (v === false || v === 'false' || v === 'off' ? false : BAD) },
  'ending.quote': { hint: () => '片尾金句的字／none＝這一集不放', parse: (v) => (v === null || v === 'none' ? null : String(v).trim() ? String(v).trim() : BAD) },
  'ending.motion': { hint: () => `片尾金句的文字動畫：${ENDING_MOTIONS.map((m) => `${m.id}（${m.zh}）`).join('／')}`, parse: (v) => (ENDING_MOTIONS.some((m) => m.id === v) ? v : BAD) },
  // 082 片尾金句的位置、字級（剪輯台拖的；整數 px）
  'ending.x': { hint: () => '片尾金句框的左邊（畫布 px，預設 1300）', parse: num(0, 1920) },
  'ending.y': { hint: () => '片尾金句框的上緣（畫布 px，預設 575）', parse: num(0, 1080) },
  'ending.size': { hint: () => `片尾金句的字級 ${QUOTE_SIZE.min}–${QUOTE_SIZE.max}（預設 48）`, parse: num(QUOTE_SIZE.min, QUOTE_SIZE.max) },
  'ending.w': { hint: () => '片尾金句的框寬（畫布 px，預設 580 跟著字級等比例；一段太長照框寬自動換行）', parse: num(QUOTE_SIZE.min, 1920) },
  'ending.lineSpacing': { hint: () => '片尾金句的行間距（剪映的單位，0–1，預設 0.07：行高＝字級 ×（1.448＋行間距））', parse: num(0, 1) },
  'ending.gap': { hint: () => '片尾金句段與段之間空幾行：0–2（預設 1，可以有小數）', parse: num(0, 2) },
  'ending.subscribe': { hint: () => '#N＝講到「訂閱」的那一句／none＝這一集不放', parse: (v) => (v === null || v === 'none' ? null : /^#\d+$/.test(String(v).trim()) ? String(v).trim() : BAD) },
  // 字幕樣式（035，lib/caption-style.mjs）：以後每集的預設用 brand.mjs captions；這裡只改這一集，沒寫的欄位照預設
  'captionStyle.look': { hint: () => Object.keys(CAP_LOOKS).join('／'), parse: pick(Object.keys(CAP_LOOKS)), early: true },
  'captionStyle.font': { hint: () => Object.keys(CAP_FONTS).join('／'), parse: pick(Object.keys(CAP_FONTS)), early: true },
  'captionStyle.size': { hint: () => `${CAP_SIZE.min}–${CAP_SIZE.max}`, parse: num(CAP_SIZE.min, CAP_SIZE.max), early: true },
  'captionStyle.weight': { hint: () => Object.keys(CAP_WEIGHTS).join('／'), parse: (v) => (CAP_WEIGHTS[Number(v)] ? Number(v) : BAD), early: true },
  'captionStyle.lift': { hint: () => `往上移幾 px（往下寫負的）：橫式 ${CAP_LIFT.landscape.min}–${CAP_LIFT.landscape.max}、直式 ${CAP_LIFT.portrait.min}–${CAP_LIFT.portrait.max}，0＝原位`, parse: (v) => { const n = num(CAP_LIFT.portrait.min, CAP_LIFT.landscape.max)(v); return n === BAD ? BAD : Math.round(n); }, early: true },
  // 錄影畫面框（061，lib/screen-frame.mjs）：這一集的；以後每集的預設用 brand.mjs screen-frame。全部拿掉（回到預設）用 --unset screenFrame
  'screenFrame.scale': { hint: () => `auto（照字幕量到剛好不碰到）或 ${FRAME.min}–${FRAME.max}（取到 ${FRAME.step}）`, parse: (v) => { const s = String(v).trim(); const r = sanitizeScreenFrame({ scale: s === 'auto' ? 'auto' : s === '' ? NaN : Number(s) }); return r.errors.length ? BAD : r.frame.scale; }, early: true },
  'screenFrame.inset': { hint: () => `角標、子母畫面離框邊幾 px，${FRAME.insetMin}–${FRAME.insetMax}（預設 ${FRAME.inset}）`, parse: (v) => { const s = String(v).trim(); const r = sanitizeScreenFrame({ inset: s === '' ? NaN : Number(s) }); return r.errors.length ? BAD : r.frame.inset; }, early: true },
  // 重點字幕（038）：整份換掉；全部拿掉用 --unset captionMarks。句號在不在字幕裡由 build 檢查（⚠ 並略過）
  // 047 只標幾個字：#N@詞（詞裡有空白也可以，所以有 @ 的時候只用逗號、頓號分開；同一則又寫整則又寫幾個字時整則為準）
  captionMarks: { hint: () => '字幕句號，逗號隔開，例 #6,#7@關鍵詞,#13（#N＝整則用重點樣式、#N@詞＝只有那幾個字；整份換掉；全部拿掉用 --unset captionMarks）', parse: (v) => {
    const raw = Array.isArray(v) ? v : String(v).split(String(v).includes('@') ? /[,，、]+/ : /[,，、\s]+/);
    const parts = raw.map((x) => String(x).trim()).filter(Boolean).map((x) => (x.startsWith('#') ? x : `#${x}`));
    if (!parts.length || parts.some((x) => !/^#[1-9]\d*(?:@.*\S.*)?$/.test(x))) return BAD;
    const p = parseCaptionMarks(parts);
    return p.errors.length ? BAD : fmtCaptionMarks(p.marks, p.words);
  } },
};
// --unset 另外收整個 bed、outro、captionStyle、screenFrame（回到工作區預設的底樂、片尾配樂、字幕樣式、錄影畫面框）；ending 本身就在 KEYS（--unset ending＝回到工作區的片尾設定）
const UNSET_ONLY = ['bed', 'outro', 'captionStyle', 'screenFrame'];

function context(templateDir, project) {
  let packs = null, bgm = null;
  return {
    packs: () => (packs ??= listPacks(templateDir).map((p) => p.dir)),
    // 曲庫：kit/sfx.json 的 kind: "bgm"＋工作區與這一集的 music.json（和 build 的 loadLib 同一套）
    bgm: () => (bgm ??= Object.entries({ ...(readJson(path.join(templateDir, 'kit', 'sfx.json')) || {}), ...loadMusic({ sharedDir: path.resolve(templateDir, '..'), projectDir: project }) })
      .filter(([, v]) => v?.kind === 'bgm').map(([k]) => k)),
  };
}
const allowed = (c, keys = Object.keys(KEYS)) => keys.map((k) => `${k}（${KEYS[k].hint(c)}）`).join('、');

export function parsePairs(text) {
  const out = {};
  for (const part of String(text ?? '').split(/[;；]/).map((s) => s.trim()).filter(Boolean)) {
    const i = part.search(/[=＝]/);
    if (i <= 0) throw new Error(`✖ 「${part}」要寫成「鍵=值」，多個用分號隔開（例 --set "theme=dark;look.slim=0.6"）→ 能寫的：${Object.keys(KEYS).join('、')}`);
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
const splitKeys = (text) => String(text ?? '').split(/[;；,，]/).map((s) => s.trim()).filter(Boolean);

const getPath = (plan, key) => key.split('.').reduce((o, k) => (isObj(o) ? o[k] : undefined), plan);
// 新的第一層鍵放在 scenes 前面（scenes 很長，放後面人和 --show 都找不到）
function setTop(plan, key, value) {
  if (key in plan || !('scenes' in plan)) { plan[key] = value; return plan; }
  const out = {};
  for (const [k, v] of Object.entries(plan)) { if (k === 'scenes') out[key] = value; out[k] = v; }
  return out;
}
function setPath(plan, key, value) {
  const [p, ...rest] = key.split('.');
  const put = (o, ks) => (ks.length ? { ...(isObj(o) ? o : {}), [ks[0]]: put(isObj(o) ? o[ks[0]] : undefined, ks.slice(1)) } : value);
  return setTop(plan, p, put(plan[p], rest));
}
function delPath(plan, key) {
  const i = key.lastIndexOf('.');
  if (i < 0) { delete plan[key]; return; }
  const up = key.slice(0, i), o = getPath(plan, up);
  if (!isObj(o)) return;
  delete o[key.slice(i + 1)];
  if (!Object.keys(o).length) delPath(plan, up);   // 空的 bed／outro 不留：{} 的意思和沒寫不一樣
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function applyPlan(project, { set = {}, unset = [] }, { templateDir = DEFAULT_TEMPLATE, plan: file = planFileOf(project) } = {}) {
  const c = context(templateDir, project);
  // 先全部檢查完，一個不對就整個不寫
  for (const k of unset) if (!KEYS[k] && !UNSET_ONLY.includes(k)) throw new Error(`✖ plan.json 沒有「${k}」這個設定可以拿掉 → 能寫的：${[...Object.keys(KEYS), ...UNSET_ONLY].join('、')}`);
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const vals = {};
  for (const [k, v] of Object.entries(set)) {
    if (!KEYS[k]) throw new Error(`✖ plan.json 沒有「${k}」這個設定可以寫 → 能寫的：${allowed(c)}`);
    const p = KEYS[k].parse(v, c);
    if (p === BAD) throw new Error(`✖ ${k} 不能是「${v}」→ 能寫的：${allowed(c, [k])}`);
    if (raw == null && !KEYS[k].early) throw new Error(`✖ 還沒有 plan.json，${k} 要等產生分鏡素材（build.mjs --scaffold）之後才能寫 → 能寫的：${allowed(c, Object.keys(KEYS).filter((x) => KEYS[x].early))}`);
    vals[k] = p;
  }
  let plan;
  if (raw == null) { if (!Object.keys(vals).length) return []; plan = { version: 1 }; }
  else {
    try { plan = JSON.parse(raw); } catch (e) { throw new Error(`✖ ${path.basename(file)} 不是合法的 JSON：${e.message} → 修好再跑（JSON 不能有註解、最後一項後面不能有逗號）`); }
    if (!isObj(plan)) throw new Error(`✖ ${path.basename(file)} 要是一個物件 { … } → 修好再跑`);
  }
  const changes = [];
  for (const k of unset) {
    const from = getPath(plan, k);
    if (from === undefined) continue;
    delPath(plan, k);
    changes.push({ key: k, from, to: undefined });
  }
  for (const [k, v] of Object.entries(vals)) {
    const from = getPath(plan, k);
    if (same(from, v)) continue;
    plan = setPath(plan, k, v);
    changes.push({ key: k, from, to: v });
  }
  // plan.json 的 bed 整個蓋過預設：只寫音量會把工作區預設的底樂關掉，這裡先補齊或擋下（outro 只寫音量照樣用工作區預設的曲名，033）
  if ('bed.volume' in vals && isObj(plan.bed) && plan.bed.music === undefined) {
    const dflt = readSettings(path.resolve(templateDir, '..')).data?.music?.bed;
    if (!dflt) throw new Error(`✖ 這一集還沒有底樂，bed.volume 沒有對象 → 能寫的：先寫 ${allowed(c, ['bed.music'])}，例 --set "bed.music=<曲名>;bed.volume=3"`);
    plan.bed = { music: dflt, ...plan.bed };
    changes.push({ key: 'bed.music', from: undefined, to: dflt });
  }
  if (!changes.length) return [];
  // 縮排、換行照原檔（和 build.mjs --autofix 寫回同一套）
  const indent = (raw?.match(/\n([ \t]+)"/) || [])[1] || '  ';
  const nl = raw?.includes('\r\n') ? '\r\n' : '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, `${JSON.stringify(plan, null, indent).replace(/\n/g, nl)}${nl}`);
  return changes;
}

export const setPlan = (project, pairs, opts = {}) => applyPlan(project, { set: pairs || {} }, opts);
export const unsetPlan = (project, keys, opts = {}) => applyPlan(project, { unset: [].concat(keys || []) }, opts);

const show = (v) => (v === undefined ? '沒寫' : v === null ? 'null（不配）' : typeof v === 'string' ? v : JSON.stringify(v));
export const changeLine = (c) => ok(c.to === undefined ? `plan.json：拿掉 ${c.key}（原本 ${show(c.from)}）` : `plan.json：${c.key}＝${show(c.to)}（原本 ${show(c.from)}）`);

export function planSetCmd(P, flags, { label }) {
  if (!P.project) { console.log(fail('--set／--unset 要指定專案', '加 --project projects/<專案>')); return 1; }
  const opts = { templateDir: P.templateDir, plan: P.plan };
  let changes;
  try {
    const set = flags.set ? parsePairs(flags.set) : {};
    const unset = flags.unset ? splitKeys(flags.unset) : [];
    if (!Object.keys(set).length && !unset.length) throw new Error(`✖ --set／--unset 後面沒有鍵 → 例 --set "theme=dark"、--unset "style"；能寫的：${allowed(context(P.templateDir, P.project))}`);
    changes = applyPlan(P.project, { set, unset }, opts);
  } catch (e) { console.log(e.message); return 1; }
  for (const c of changes) console.log(changeLine(c));
  if (!changes.length) { console.log('plan.json 沒有改（值和原本一樣）'); return 0; }
  const plan = readJson(P.plan) || {};
  const fmt = changes.find((c) => c.key === 'format');
  // 版式有兩個來源（plan.json、開工決策表），不一樣 build 會 ✖：決策表交給 status.mjs --init 改
  if (fmt) for (const l of next('開工決策表的「版式」跟著改', cmdLine('status.mjs', ['--project', label, '--init', '--format', plan.format || 'landscape']))) console.log(l);
  else if (Array.isArray(plan.scenes) && plan.scenes.length) for (const l of next('重跑 build，改的設定才會生效', cmdLine('build.mjs', ['--project', label]))) console.log(l);
  else for (const l of next('還沒有段落：設定先存著，之後 build 時生效；照專案進度往下', cmdLine('status.mjs', ['--project', label]))) console.log(l);
  return 0;
}

// ---------- --to-design：換成內容設計動畫（③ 勾選、修改單「重新設計」、revise 流程原本都要手改 plan.json） ----------

// 真的產生檔案的 build：底片要重新編碼時走背景工作，結束碼 75 就再等（和 lib/flow.mjs 的 buildTool 一樣；總等待有上限，lib/job.mjs）
const buildQuiet = (P, templateArg) => runToolUntilDoneSync(path.join(TOOLS, 'build.mjs'), ['--project', P.project, ...templateArg]);

export async function toDesignCmd(P, spec, { label, templateArg = [] }) {
  const F = await import('./flow.mjs');
  const { toDesign } = await import('./storyboard-gen.mjs');
  const { designFileOf, isBlankDesign } = await import('./custom-fill.mjs');
  const ids = [...new Set(String(spec ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) { console.log(fail('--to-design 要寫段 id', '例 --to-design s05,s12（段 id 看 build.mjs --check 的報告）')); return 1; }
  const raw = fs.existsSync(P.plan) ? fs.readFileSync(P.plan, 'utf8') : '';
  let plan;
  try { plan = JSON.parse(raw); } catch (e) { console.log(fail(`plan.json 讀不到或不是合法的 JSON：${e.message}`, '修好再跑')); return 1; }
  if (!Array.isArray(plan?.scenes) || !plan.scenes.length) { console.log(fail('plan.json 還沒有段落', '先照分鏡流程合併草稿（build.mjs --merge-drafts）')); return 1; }
  const designsDir = path.join(P.project, 'work', 'designs');
  const notStarted = (s) => !fs.existsSync(path.join(designsDir, `${s.id}.md`)) && isBlankDesign(readOpt(path.join(P.out, designFileOf(s))));
  const conv = [], todo = [], bad = [];
  for (const id of ids) {
    const k = plan.scenes.findIndex((s) => s?.id === id), seg = plan.scenes[k];
    if (!seg) bad.push(fail(`plan.json 沒有「${id}」`, '段 id 看 build.mjs --check 的報告'));
    else if (seg.design) {
      // 不重做；上次換好、還沒派出去的（例：build 沒過）照樣派
      if (notStarted(seg)) { console.log(`${id} 已經是內容設計動畫（不重做）；還沒開始做，一起派工`); todo.push(id); }
      else console.log(`${id} 已經是內容設計動畫，不重做（要整段從空白重畫：build.mjs --project ${label} --design-canvas ${id} --reset）`);
    } else if (seg.type === 'media') bad.push(fail(`${id} 是插入素材（螢幕錄影／圖片），不能換成內容設計動畫`, '要換畫面就改 plan.json 那一段的 media，或請使用者決定拿掉這段'));
    else if (!seg.from || !seg.to) bad.push(fail(`${id} 沒有 from／to，換不成內容設計動畫`, '先補這一段的起訖句（from、to）再跑'));
    else conv.push(k);
  }
  if (bad.length) { for (const l of bad) console.log(l); return 1; }
  if (conv.length) {
    const { retireScript } = await import('./beat-source.mjs');
    for (const k of conv) {
      const seg = plan.scenes[k];
      // 032 B6：手改過的模板段有工具建的鏡位腳本（拍點正本）：重新設計要從空白想，先搬到 .old/，不然會被當成「腳本已經寫好」
      const old = retireScript(P, seg.id);
      if (old) console.log(`${seg.id} 原本的拍點表搬到 ${old}（重新設計從空白開始）`);
      // toDesign 讀 story.designIdea（③ 的候選才有）；直接指名的段用草稿的 idea／say 當構想，設計師可以推翻
      const story = { ...(seg.story || {}), designIdea: seg.story?.designIdea || seg.story?.idea || seg.story?.say || '' };
      plan.scenes[k] = toDesign({ ...seg, story });
      console.log(ok(`plan.json：${seg.id} 換成內容設計動畫（原本 ${seg.template || seg.scene || seg.fx || seg.type || '—'}）`));
      todo.push(seg.id);
    }
    const bak = F.backupPlan(P.plan, 'to-design');
    const indent = (raw.match(/\n([ \t]+)"/) || [])[1] || '  ', nl = raw.includes('\r\n') ? '\r\n' : '\n';
    writeAtomic(P.plan, `${JSON.stringify(plan, null, indent).replace(/\n/g, nl)}${nl}`);
    console.log(`（改之前的 plan.json 備份在 ${path.relative(process.cwd(), bak)}）`);
  }
  if (!todo.length) return 0;
  // 設計師照 brief 的畫布和段內秒數做；接手的人換了，驗收次數歸零（第一次 0 個 ✖ 不該就印「可以交件」）
  for (const b of F.ensureBriefs(P, plan)) console.log(`補寫 ${b.brief}`);
  F.resetRuns(P, todo);
  // 032 B6：分鏡表那幾段的動畫分鏡從正本重產（模板的拍換成「拍點正本」那一行，等設計師寫 work/designs/<段>.md）；
  // 使用者在網頁改到一半（dirty）就不寫，印一行
  const { refreshStoryboard } = await import('./beat-source.mjs');
  const rf = refreshStoryboard(P, plan, { only: todo });
  if (rf.skipped === 'dirty') console.log(rf.line);
  // 設計師（子代理）不跑 build：先 build，他們 audit 量到的才是新的畫面
  const b = buildQuiet(P, templateArg);
  if (b.status !== 0) {
    for (const l of `${b.stdout || ''}\n${b.stderr || ''}`.split('\n')) if (/^✖|Error/.test(l)) console.log(l);
    for (const l of next('照 ✖ 改 plan.json，再跑同一條（換好的段不會重換，會接著派工）', cmdLine('build.mjs', ['--project', label, '--to-design', todo.join(','), ...templateArg]))) console.log(l);
    return 1;
  }
  console.log(ok('build 好了（設計師驗收量的是新的畫面）'));
  // 派工那一行：和 --apply-storyboard 同一份（lib/flow.mjs dispatchLines；它也會記派工的那一刻，B5）
  for (const l of F.dispatchLines(P, todo)) console.log(l);
  // 回饋輪開著（修改單、改版）：做完用 versions.mjs finish 收；不然是分鏡之後的定稿
  const { openRound } = await import('../versions.mjs');
  if (openRound(P.project)) { console.log('全部回來後收這一輪（build、量、存版本）：'); console.log(cmdLine('versions.mjs', ['finish', '--project', label])); }
  else { console.log('全部回來後定稿：'); console.log(cmdLine('build.mjs', ['--project', label, '--review'])); }
  return 0;
}
