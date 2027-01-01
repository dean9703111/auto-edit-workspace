// 093 補錄台（/retake）：聲音檢查找到的地方一處一處處理——聽原本、補錄、試聽比較、字幕改成錄音講的、剪掉多講的、沒問題。
// 資料都在專案的 work/voice-check.json（聲音檢查）與 work/retakes/（決定、錄音）；邏輯在 lib/retake.mjs，這裡只接 HTTP。
//
//   retakeState(ctx)                 → 頁面要的全部狀態
//   retakeClip(ctx, from, to)        → 原本錄音那一段的 wav（work/rough.mp4 的聲音，快取在 work/retakes/.clips/）
//   retakeDecide(ctx, body)          → { id, action, texts?, cut?, use?, say? }
//   retakeTake(ctx, body)            → { id, wav: base64, device }：存一次錄音、處理、檢查
//   retakeDeleteTake(ctx, body)      → { id, n }
//   retakeManual(ctx, body)          → { from, to }：剪輯台選的字幕加一處
//   retakeShrink(ctx, body)          → { id, end: 'first'|'last' }：一起錄的範圍從頭或尾拿掉一句
//   retakeApply(ctx, deps)           → 套用；有完成影片就在背景更新預覽（deps.build）
//   retakeRevert(ctx, body)          → { id }
//   retakeFile(ctx, id, name)        → take-N.wav
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkTakeText, pendingChecks, mergeInto, checkApplied, shrinkItem, setTakeMode, readState, editSubtitle, setMark, exportMarks, listItems, decide, addTake, deleteTake, addManual, undoLast, revertItem, summary, takeFile, retakeDir, RT } from '../../lib/retake.mjs';
import { whisper } from '../../lib/rough-flow.mjs';
import { applySave, writeSrt, parseSrtBlocks } from './write.mjs';
import { probeDuration } from '../../lib/ff.mjs';
import { readCheck, MODEL } from '../../lib/voicecheck.mjs';
import { captionMax } from '../../lib/rough/align.mjs';
import { finalLead } from '../../lib/cover-open.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const durOf = (ctx) => { try { return ctx.P && fs.existsSync(ctx.P.video) ? probeDuration(ctx.P.video) : null; } catch { return null; } };

// 補錄台的畫面：只有聲音的段落底片是黑的，完成影片比較看得出在講哪裡。完成影片的時間和 rough.mp4 一樣（沒有 edit.cuts）才用它；有片頭封面的差 at 秒（126）
export function retakePicture(ctx, fallback) {
  const P = ctx.P, fin = path.join(P.project, 'output', 'final.mp4');
  let cuts = [];
  try { cuts = JSON.parse(fs.readFileSync(P.plan, 'utf8')).edit?.cuts || []; } catch { cuts = []; }
  const at = !cuts.length && fs.existsSync(fin) ? finalLead(P.project, P.out) : null;
  if (at != null) return { file: fin, kind: '完成影片', at };
  return fallback ? { file: fallback, kind: '初剪', at: 0 } : null;
}
export function retakeState(ctx) {
  const P = ctx.P, name = path.basename(P.project);
  if (!fs.existsSync(P.video) || !fs.existsSync(P.srt)) return { ready: false, project: name, message: '還沒有初剪（work/rough.mp4、work/rough.srt）：先「剪乾淨」，再「檢查聲音」' };
  resumeChecks(ctx);
  const { items, check, speed } = listItems(P);
  return {
    ready: true, project: name, items, check, speed, summary: summary(P), capMax: (() => { try { return captionMax(P, null, () => {}); } catch { return 18; } })(),
    duration: durOf(ctx), video: '/retake/video', picture: retakePicture(ctx, ctx.P.video)?.kind ?? null, pictureAt: retakePicture(ctx, ctx.P.video)?.at ?? 0, limits: { maxTempo: RT.maxTempo, maxTakeSec: RT.maxTakeSec },
    hasCheck: !!readCheck(P.project),
    hint: readCheck(P.project) ? null : `這一集還沒檢查聲音：跟 AI 說「檢查聲音」（約 ${Math.max(2, Math.ceil((durOf(ctx) ?? 0) / 60 * 0.3))} 分鐘），找到的會列在這裡。也可以在剪輯台選字幕按「補錄」。`,
    job: retakeJobState(ctx), canUndo: !!(readState(P.project).batches || []).length,
  };
}

export function retakeClip(ctx, from, to) {
  const P = ctx.P;
  if (!isNum(from) || !isNum(to) || to <= from || to - from > 180) throw fail('範圍不對');
  const a = Math.max(0, Math.round(from * 1000) / 1000), b = Math.round(to * 1000) / 1000;
  const dir = path.join(retakeDir(P.project), '.clips');
  const file = path.join(dir, `${a.toFixed(3)}-${b.toFixed(3)}.wav`);
  const src = fs.statSync(P.video);
  if (fs.existsSync(file) && fs.statSync(file).mtimeMs >= src.mtimeMs) return file;
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(a), '-to', String(b), '-i', P.video, '-vn', '-ac', '1', '-ar', String(RT.rate), '-c:a', 'pcm_s16le', file], { windowsHide: true });
  if (r.status !== 0) throw fail(`抽不出這一段的聲音：${String(r.stderr).trim().slice(-200)}`, 500);
  return file;
}

export const retakeDecide = (ctx, body) => {
  if (typeof body?.id !== 'string') throw fail('要給 id');
  return { ok: true, state: decide(ctx.P, body.id, body), summary: summary(ctx.P) };
};

// 聽寫檢查在背景跑（一次一個：同時跑好幾個 whisper 會互搶 CPU）：錄完不到 1 秒就能聽，檢查結果幾秒後補上（頁面自己更新）。
// ctx.retakeAsr：{ id/n → 那一次的 Promise }；套用前等它們做完（換掉的那一段要用新錄音的詞）
const transcriber = (ctx) => ctx.retakeTranscribe ?? (async (file, dir) => { fs.mkdirSync(dir, { recursive: true }); return whisper(ctx.P, file, { dir }); });
export function startCheck(ctx, id, n) {
  ctx.retakeAsr ??= new Map();
  const k = `${id}/${n}`;
  if (ctx.retakeAsr.has(k)) return ctx.retakeAsr.get(k);
  const prev = ctx.retakeAsrTail ?? Promise.resolve();
  const p = prev.then(() => checkTakeText(ctx.P, id, n, transcriber(ctx))).catch(() => null).finally(() => { if (ctx.retakeAsr.get(k) === p) ctx.retakeAsr.delete(k); });
  ctx.retakeAsr.set(k, p);
  ctx.retakeAsrTail = p;
  return p;
}
// 剪輯台重開過（背景檢查跟著斷了）：還在等的重新排進去
function resumeChecks(ctx) { try { for (const x of pendingChecks(ctx.P.project)) startCheck(ctx, x.id, x.n); } catch { /* 下次再接 */ } }
export const waitChecks = (ctx) => Promise.allSettled([...(ctx.retakeAsr?.values() || [])]);

export async function retakeTake(ctx, body) {
  if (typeof body?.id !== 'string' || typeof body?.wav !== 'string') throw fail('要給 id 和 wav');
  const buf = Buffer.from(body.wav, 'base64');
  const take = await addTake(ctx.P, body.id, buf, { device: body.device || '', transcribe: transcriber(ctx), defer: true });
  if (take.asr === 'pending') startCheck(ctx, body.id, take.n);
  return { ok: true, take, items: listItems(ctx.P).items.filter((x) => x.id === body.id), summary: summary(ctx.P) };
}

export async function retakeTakeMode(ctx, body) {
  const take = await setTakeMode(ctx.P, body?.id, body?.n, body?.mode, { transcribe: transcriber(ctx), defer: true });
  if (take.asr === 'pending') startCheck(ctx, body.id, take.n);
  return { ok: true, take, summary: summary(ctx.P) };
}
export const retakeDeleteTake = (ctx, body) => ({ ok: true, state: deleteTake(ctx.P, body?.id, Number(body?.n)), summary: summary(ctx.P) });

export function retakeManual(ctx, body) {
  const from = Number(body?.from), to = Number(body?.to ?? body?.from);
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) throw fail('要給字幕的句號 { from, to }');
  if (body?.join) checkApplied(ctx.P, { from, to });   // 「＋ 一起錄」只包到別處已經套用的補錄的一部分：擋下來（套用會疊兩層聲音）
  const id = addManual(ctx.P, { from, to, mark: !!body?.mark, note: body?.note || '' });
  const before = readState(ctx.P.project).items;
  const merged = body?.join ? mergeInto(ctx.P, id) : [];
  const replacing = merged.filter((x) => before[x]?.applied?.retake);   // 收進來的已經套用的補錄：照常播，新的套用時換掉
  return { ok: true, id, merged, replacing, summary: summary(ctx.P) };
}

// 「－上一句／－下一句」：一起錄的範圍從頭（first）或尾（last）拿掉一句
export function retakeShrink(ctx, body) {
  if (typeof body?.id !== 'string') throw fail('要給 id');
  return { ok: true, id: shrinkItem(ctx.P, body.id, body.end), summary: summary(ctx.P) };
}

export function retakeMark(ctx, body) {
  if (typeof body?.id !== 'string') throw fail('要給 id');
  return { ok: true, state: setMark(ctx.P, body.id, { on: body.on !== false, note: body.note || '' }), summary: summary(ctx.P) };
}
export const retakeExport = (ctx) => exportMarks(ctx.P);
export function retakeMarkCue(ctx, body) {
  const n = Number(body?.n), on = body?.on !== false;
  if (!Number.isInteger(n)) throw fail('要給字幕的句號');
  const { items } = listItems(ctx.P);
  const hit = items.find((x) => (x.ns || []).includes(n));
  if (!on) { for (const x of items.filter((y) => y.state.mark && (y.ns || []).includes(n))) setMark(ctx.P, x.id, { on: false }); return { ok: true, on: false, summary: summary(ctx.P) }; }
  const id = hit ? hit.id : addManual(ctx.P, { from: n, to: n, mark: true });
  if (hit) setMark(ctx.P, id, { on: true, note: hit.state.mark?.note || '' });
  return { ok: true, on: true, id, summary: summary(ctx.P) };
}
export function retakeSubtitle(ctx, body) {
  const r = editSubtitle(ctx.P, { n: Number(body?.n), text: body?.text }, deps(ctx));
  ctx.report = null;   // 剪輯台的檢查結果要重算
  return { ok: true, ...r };
}

const deps = (ctx) => ({ save: applySave, writeSrt, parseSrtBlocks, videoDur: durOf(ctx) });

// 套用：跑 media.mjs retake apply（補錄都疊上去、長度不一樣的畫面變速，幾秒就好；變速超出 0.1–10 倍才接進初剪、重做整支初剪，長片幾分鐘）；進度從 work/.jobs/retake-apply.progress.json 讀。
// 好了而且有完成影片：接著在背景更新預覽
const MEDIA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'media.mjs');
const progressFile = (ctx) => path.join(ctx.P.project, 'work', '.jobs', 'retake-apply.progress.json');
const readProgress = (ctx) => { try { return JSON.parse(fs.readFileSync(progressFile(ctx), 'utf8')); } catch { return null; } };
const tail = (t) => String(t || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
function afterApply(ctx, msg, { build, built }) {
  if (!(built && build)) { ctx.retakeJob = { running: false, ok: true, message: msg }; return; }
  // 新錄音接進初剪（放不進原本位置的）才要重新處理底片、去背；疊上去的只重新產生合成檔
  ctx.retakeJob = { running: true, ok: null, step: /接進初剪|還原了上一次/.test(msg) ? '更新預覽（底片重新處理，長片要十幾分鐘）' : '更新預覽', pct: null, message: msg };
  Promise.resolve().then(build).then(([, o]) => {
    ctx.retakeJob = { running: false, ok: !!o?.ok, message: o?.ok ? `${msg}；預覽更新好了（完成影片要重新輸出才會換）` : `${msg}；更新預覽失敗：${tail(o?.message || o?.log).slice(-2).join(' ')}` };
  }, (e) => { ctx.retakeJob = { running: false, ok: false, message: `${msg}；更新預覽失敗：${e.message}` }; });
}
export function retakeApply(ctx, { build = null, built = false } = {}) {
  if (ctx.retakeJob?.running) throw fail('正在套用，等它跑完', 409);
  if (!summary(ctx.P).pending) throw fail('沒有待套用的');
  try { fs.rmSync(progressFile(ctx), { force: true }); } catch { /* 沒有就算了 */ }
  ctx.retakeJob = { running: true, ok: null, step: '準備', pct: 0, message: '套用中…' };
  // 還有錄音在做聽寫檢查：等它做完再套用（字幕時間要用新錄音的詞），通常幾秒
  if (ctx.retakeAsr?.size) { ctx.retakeJob.step = '等聽寫檢查做完'; waitChecks(ctx).then(() => runApply(ctx, { build, built })); }
  else runApply(ctx, { build, built });
  return { ok: true, message: '開始套用…', job: ctx.retakeJob, summary: summary(ctx.P) };
}
function runApply(ctx, { build, built }) {
  const child = (ctx.retakeSpawn || spawn)(process.execPath, [MEDIA, 'retake', 'apply', '--project', ctx.P.project, '--wait', '7200'], { cwd: ctx.P.root, windowsHide: true });
  let out = '';
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { out += d; });
  child.on('close', (code) => {
    const lines = tail(out);
    if (code === 0) afterApply(ctx, (lines.find((l) => l.startsWith('✓ 套用')) || lines.find((l) => l.startsWith('補錄台沒有')) || '套用好了').replace(/^✓ /, ''), { build, built });
    else ctx.retakeJob = { running: false, ok: false, message: `套用失敗：${(lines.filter((l) => l.startsWith('✖')).pop() || lines.pop() || `結束碼 ${code}`).replace(/^✖ /, '')}` };
  });
  child.on('error', (e) => { ctx.retakeJob = { running: false, ok: false, message: `套用失敗：${e.message}` }; });
}
export function retakeJobState(ctx) {
  const j = ctx.retakeJob;
  if (!j) return null;
  if (j.running && !String(j.step).startsWith('更新預覽')) { const p = readProgress(ctx); if (p) return { ...j, step: p.step, pct: p.pct }; }
  return j;
}
export function retakeUndo(ctx, { build = null, built = false } = {}) {
  if (ctx.retakeJob?.running) throw fail('正在套用，等它跑完', 409);
  const r = undoLast(ctx.P);
  afterApply(ctx, `還原了上一次套用（${r.restored} 處回到「待套用」）`, { build, built });
  return { ok: true, ...r, message: ctx.retakeJob.message, summary: summary(ctx.P) };
}

export function retakeRevert(ctx, body, { build = null, built = false } = {}) {
  if (typeof body?.id !== 'string') throw fail('要給 id');
  if (ctx.retakeJob?.running) throw fail('正在套用，等它跑完', 409);
  const r = revertItem(ctx.P, body.id, deps(ctx));
  // 還原的是套用過的（疊上去的補錄、剪掉、改字幕）：預覽裡還是套用後的樣子，接著在背景更新（初剪沒動，幾秒）
  if (r.reverted) afterApply(ctx, '還原了這一處', { build, built });
  return { ok: true, ...r, job: ctx.retakeJob ?? null, summary: summary(ctx.P) };
}

export const retakeFile = (ctx, id, name) => takeFile(ctx.P.project, id, name);
export { MODEL };
