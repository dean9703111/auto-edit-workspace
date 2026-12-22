// 093 聲音檢查與補錄的指令（media.mjs voicecheck、media.mjs retake）：auto-edit-voice Skill 的每一步都是這裡的一條。
//   voicecheckCli(P, flags)  背景跑兩次辨識 → work/voice-check.json＋work/reports/聲音檢查.md → 開補錄台、記停點 ⑦、印回報段
//   retakeCli(P, flags)      apply（套用補錄台決定好的，接著 build）｜status（數字）｜revert --id <處>｜import --file <音檔> [--at <完成影片時間>]（114）
import fs from 'node:fs';
import path from 'node:path';
import { runJob, isJobChild, jobState, clearJob, STILL_RUNNING } from './job.mjs';
import { runVoiceCheck, downloadModel, readCheck, SUGGEST, MODEL } from './voicecheck.mjs';
import { applyPending, checkTakeText, pendingChecks, revertItem, undoLast, summary, listItems, exportMarks, importTake } from './retake.mjs';
import * as RIPPLE from './retake-ripple.mjs';
import { noteTranscript } from './ff.mjs';
import { applySave, writeSrt, parseSrtBlocks } from '../editor/server/write.mjs';
import { whisper } from './rough-flow.mjs';
import { editorUrlsSync } from './editor-urls.mjs';
import { appendStop, lastStopOf } from './progress.mjs';
import { STOP, stopLines } from './stops.mjs';
import { report, next, cmdLine } from './say.mjs';
import { saidOf } from './cli.mjs';
import { probeDuration } from './ff.mjs';
import { clock1 } from './time.mjs';

const relP = (P, f) => path.relative(P.root, f).split(path.sep).join('/');
const sameCommand = (args) => next('還在背景跑：再跑一次同一條指令會接著等，不會重跑', cmdLine('media.mjs', args));

export function retakeUrl(P, flags = {}) {
  if (flags['no-editor']) return null;
  const job = process.env.AUTO_EDIT_JOB;
  delete process.env.AUTO_EDIT_JOB;   // 背景子行程開的剪輯台不要被當成工作的一部分
  try { return editorUrlsSync(P.project, { template: flags.template })?.retake ?? null; } finally { if (job !== undefined) process.env.AUTO_EDIT_JOB = job; }
}

export async function voicecheckCli(P, flags) {
  if (flags.setup) { await downloadModel(); return 0; }
  // 已經檢查過（這支 rough.mp4 之後）：不重跑辨識，只開補錄台、重貼回報（「打開補錄台」）；--again 才重來
  const vc0 = readCheck(P.project);
  const fresh = vc0 && !flags.again && fs.existsSync(P.video) && Date.parse(vc0.createdAt) >= fs.statSync(P.video).mtimeMs - 1000;
  if (fresh && !isJobChild('voicecheck') && jobState(P.project, 'voicecheck').state !== 'running') { clearJob(P.project, 'voicecheck'); return voiceReport(P, flags); }
  const pj = relP(P, P.project);
  const args = ['voicecheck', '--project', pj, ...(flags.single ? ['--single'] : [])];
  const run = async () => {
    try {
      const r = await runVoiceCheck(P, { single: !!flags.single, freshA: !!flags.again, whisperSmall: (file, dir) => { fs.mkdirSync(dir, { recursive: true }); return whisper(P, file, { dir }); } });
      console.log(`✓ 聲音檢查：${r.cues} 則字幕，${r.items.length} 處要處理（work/voice-check.json）`);
      return 0;
    } catch (e) { console.log(`✖ ${e.message}`); return 1; }
  };
  const code = await runJob({ project: P.project, name: 'voicecheck', run, log: console.log, retryFailed: !!flags.again, ...(flags.wait != null ? { waitSec: Number(flags.wait) } : {}) });
  if (code === STILL_RUNNING) return code;   // runJob 已經印了「再跑一次同一條」
  if (code !== 0 || isJobChild('voicecheck')) return code;
  return voiceReport(P, flags);
}

// 停在補錄台：回報段＋停點 ⑦
export function voiceReport(P, flags = {}) {
  const vc = readCheck(P.project);
  if (!vc) { console.log('✖ 找不到 work/voice-check.json → 先跑 media.mjs voicecheck'); return 1; }
  const { items } = listItems(P);
  const c = { content: 0, pron: 0, camera: 0, cut: 0 };
  for (const x of items) { c[x.kind] = (c[x.kind] || 0) + 1; if (x.camera) c.camera++; if (x.suggest === 'cut') c.cut++; }
  const s = summary(P);
  const url = retakeUrl(P, flags);
  const lines = [
    `聲音檢查：${vc.cues} 則字幕，${items.length} 處要處理（${vc.passes.length > 1 ? '兩次辨識都聽到才列' : '只辨識一次，可能有誤判'}）`,
    `  內容不同 ${c.content || 0}｜發音聽起來不一樣 ${c.pron || 0}`,
    ...(c.camera ? [`  真人入鏡 ${c.camera} 處：換聲音會對不上嘴型，建議「${SUGGEST.text}」`] : []),
    ...(c.cut ? [`  錄音多講了一整段（例如唸出提示詞）${c.cut} 處：建議「${SUGGEST.cut}」`] : []),
    ...(s.pending || s.applied || s.done ? [`  已處理 ${s.done + s.applied}、待套用 ${s.pending}、還沒處理 ${s.todo}`] : []),
    `報告：${relP(P, path.join(P.project, 'work', 'reports', '聲音檢查.md'))}`,
    ...(url ? [] : ['⚠ 補錄台沒開成功：跑 node shared/template/tools/editor.mjs --project ' + relP(P, P.project) + ' 看錯誤']),
  ];
  const last = lastStopOf(P.project, STOP.retake)?.state;
  if (last !== '待回覆') appendStop(P.project, { stop: STOP.retake, state: '待回覆', said: saidOf(flags) });
  for (const l of report(lines, { stop: stopLines.retake(url || '<補錄台網址>') })) console.log(l);
  return 0;
}

export async function retakeCli(P, flags) {
  const sub = flags.arg ?? 'status';
  const pj = relP(P, P.project);
  if (sub === 'status') {
    const s = summary(P);
    console.log(`補錄台：${s.total} 處｜還沒處理 ${s.todo}｜待套用 ${s.pending}｜已套用 ${s.applied}｜沒問題 ${s.done}｜標記 ${s.marked}`);
    return 0;
  }
  if (sub === 'export') {
    const r = exportMarks(P);
    console.log(r.count ? `✓ 匯出 ${r.count} 處標記 → ${relP(P, r.file)}` : `還沒有標記（補錄台按「標記」或 M；剪輯台選字幕按「🔖 標記講錯」）→ ${relP(P, r.file)} 是空的`);
    return 0;
  }
  if (sub === 'import') return importCli(P, flags, pj);
  const deps = { save: applySave, writeSrt, parseSrtBlocks, videoDur: fs.existsSync(P.video) ? probeDuration(P.video) : null, ripple: RIPPLE, noteTranscript, fps: 30 };
  if (sub === 'undo') {
    const r = undoLast(P);
    console.log(`✓ 還原上一次套用（${r.restored} 處，備份 work/retakes/${r.backup}）：初剪、字幕、逐字稿、plan.json 都放回套用前的樣子，那幾處回到「待套用」`);
    return 0;
  }
  if (sub === 'revert') {
    if (!flags.id) throw new Error('要寫哪一處：--id <處的 id>（補錄台每一處的編號）');
    const r = revertItem(P, flags.id, deps);
    console.log(r.reverted ? `✓ 還原了 ${flags.id}：剪掉的、補錄的都拿掉，字幕改回原本的字` : `✓ ${flags.id} 改回「還沒處理」`);
    return 0;
  }
  if (sub !== 'apply') throw new Error(`retake 只有 apply、status、revert、undo、export、import（現在是「${sub}」）`);
  // 補錄都疊上去（長度不一樣的寫 edit.stretch，畫面變速），幾秒就好；變速超出 0.1–10 倍的才接進初剪、重做 rough.mp4（長片幾分鐘）。一律走背景工作，進度寫 work/.jobs/retake-apply.progress.json（補錄台讀）
  let r = null;
  const progressFile = path.join(P.project, 'work', '.jobs', 'retake-apply.progress.json');
  const run = async () => {
    try {
      // 補錄台關掉時還沒做完聽寫檢查的：先補做（換掉的那一段要用新錄音的詞）
      for (const x of pendingChecks(P.project)) await checkTakeText(P, x.id, x.n, async (file, dir) => { fs.mkdirSync(dir, { recursive: true }); return whisper(P, file, { dir }); });
      r = await applyPending(P, deps, { onProgress: (p) => { try { fs.mkdirSync(path.dirname(progressFile), { recursive: true }); fs.writeFileSync(progressFile, JSON.stringify({ ...p, at: Date.now() })); } catch { /* 寫不了進度不影響 */ } if (p.step && p.pct % 10 === 0) console.log(`  ${p.step} ${p.pct}%`); } });
      fs.writeFileSync(progressFile, JSON.stringify({ step: '完成', pct: 100, at: Date.now(), result: r }));
      return 0;
    } catch (e) { console.log(`✖ ${e.message}`); try { fs.writeFileSync(progressFile, JSON.stringify({ step: '失敗', pct: 0, error: e.message, at: Date.now() })); } catch { /* 同上 */ } return 1; }
  };
  const code = await runJob({ project: P.project, name: 'retake-apply', run, log: console.log, retryFailed: true, ...(flags.wait != null ? { waitSec: Number(flags.wait) } : {}) });
  if (code !== 0 || isJobChild('retake-apply')) return code;
  if (!r) { try { r = JSON.parse(fs.readFileSync(progressFile, 'utf8')).result; } catch { r = null; } }
  if (!r) { console.log('✖ 讀不到套用的結果 → 跑 media.mjs retake status 看看'); return 1; }
  if (!r.applied.length) {
    console.log(`補錄台沒有待套用的（${r.skipped.length ? `${r.skipped.length} 處跳過：${r.skipped.map((x) => `${x.id} ${x.why}`).join('；')}` : '都處理過了'}）`);
  } else console.log(`✓ 套用 ${r.applied.length} 處：補錄 ${r.retakes}、剪掉 ${r.cuts}、改字幕 ${r.texts} 則${r.overlays ? `（${r.overlays} 處新錄音疊在原本那一句上，初剪沒動${r.stretched ? `；其中 ${r.stretched} 處長度和原本不一樣：那一句的畫面照比例變速，後面跟著移` : '、後面的時間也沒動'}）` : ''}${r.shift ? `（${r.overlays ? `另外 ${r.shift.count} 處` : ''}新錄音接進初剪，後面整段${r.shift.total >= 0 ? '往後' : '往前'}移了 ${Math.abs(r.shift.total)} 秒）` : ''}${r.skipped.length ? `；跳過 ${r.skipped.length} 處（${r.skipped.map((x) => x.why).join('；')}）` : ''}；套用前的備份 work/retakes/${r.backup}`);
  if (r.applied.length) for (const x of r.skipped || []) console.log(`⚠ ${x.id} 沒有套用：${x.why}`);
  const st = lastStopOf(P.project, STOP.retake)?.state;
  if (['待回覆', '修改後重停'].includes(st)) appendStop(P.project, { stop: STOP.retake, state: '通過', said: saidOf(flags), back: 'work/retakes/retakes.json' });
  const hasPlan = fs.existsSync(P.plan) && (() => { try { return (JSON.parse(fs.readFileSync(P.plan, 'utf8')).scenes || []).length > 0; } catch { return false; } })();
  if (!r.applied.length) return 0;
  // 已經有完成影片的設定：重新 build（底片接上補錄、字幕重排），回到 ④；還在剪乾淨之後：照 status.mjs 往下
  if (hasPlan) for (const l of next(r.shift ? '重新 build（初剪換過了，底片要重新處理；字卡、動畫跟著字幕移好了），然後回到 ④ 完成影片預覽；輸出過的提醒使用者要重新輸出' : '重新 build（初剪和底片都沒動，很快），然後回到 ④ 完成影片預覽；輸出過的提醒使用者要重新輸出', cmdLine('build.mjs', ['--project', pj]), cmdLine('build.mjs', ['--project', pj, '--review']))) console.log(l);
  else for (const l of next('初剪已經換成接好新錄音的版本；照 status.mjs 繼續剪好看', cmdLine('status.mjs', ['--project', pj]))) console.log(l);
  return 0;
}

// 114 匯入錄好的音檔：一個檔一處，處理同補錄台的錄音，選用、待套用（還沒套用：先在補錄台試聽，確定再 retake apply）
async function importCli(P, flags, pj) {
  if (!flags.file) throw new Error('要給音檔：--file <音檔>（檔名寫完成影片的時間，例 0_29.aac、1851.aac＝18:51；或加 --at 18:51）');
  const file = path.resolve(flags.file);
  const transcribe = async (f, dir) => { fs.mkdirSync(dir, { recursive: true }); return whisper(P, f, { dir }); };
  let r;
  try { r = await importTake(P, file, { at: flags.at ?? null, transcribe }); }
  catch (e) { console.log(`✖ ${e.message}`); return 1; }
  const it = r.item, t = r.take, ns = it.ns || [];
  const nsTxt = ns.length > 1 ? `第 ${ns[0]}–${ns[ns.length - 1]} 句` : `第 ${ns[0]} 句`;
  console.log(`✓ 匯入 ${path.basename(file)} → 完成影片 ${clock1(r.at)}｜${nsTxt}（rough ${clock1(it.from)}–${clock1(it.to)}）`);
  console.log(`  原本：${r.cues.map((c) => c.text).join('／')}`);
  for (const x of r.replacing || []) console.log(`  #${x.ns[0]}${x.ns.length > 1 ? `–#${x.ns[x.ns.length - 1]}` : ''} 之前套用過補錄：套用這一次時換掉（還沒套用前照舊播）`);
  if (r.part) console.log(`  只換「${r.part.text}」${r.keep.head ? `：前面「${r.keep.head}」保留原本的聲音` : ''}${r.keep.tail ? `${r.keep.head ? '、' : '：'}後面「${r.keep.tail}」保留原本的聲音` : ''}`);
  if (r.tidy && r.tidy.before - r.tidy.after > 0.05) console.log(`  整理：錄音 ${r.tidy.before.toFixed(2)} 秒，去掉頭尾的空白和雜音（按下錄音、吸氣）${r.tidy.gaps ? `、縮短 ${r.tidy.gaps} 個停頓` : ''}，剩 ${r.tidy.after.toFixed(2)} 秒`);
  console.log(`  新錄音：去掉頭尾空白後 ${(t.natural ?? t.len).toFixed(2)} 秒 → 放進原本的 ${(t.slot ?? t.target).toFixed(2)} 秒（${t.tempo === 1 ? '不變速' : `${t.tempo} 倍`}${t.overlay ? '，疊在原本那幾句上，後面不用移' : '，那幾句的畫面跟著變速，後面跟著移'}）`);
  for (const c of t.checks || []) console.log(`  ${c.ok === false ? '⚠' : c.ok ? '✓' : '·'} ${c.text}`);
  const url = retakeUrl(P, flags);
  for (const l of next(`補錄台可以試聽比較（${url ? url : '剪輯台的 /retake'}）；確定就套用（全部匯入完一起套用就好）`, cmdLine('media.mjs', ['retake', 'apply', '--project', pj]))) console.log(l);
  return 0;
}

export { clock1 };
