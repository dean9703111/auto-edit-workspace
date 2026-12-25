#!/usr/bin/env node
// 輸出完成影片（一條指令）：重新產生 → 4 秒測試片段確認有影音 → 整支 render → 成功才換成 output/final.mp4 → qc.mjs final → 記停點 ④ 通過。
// 流程和判準與剪輯台的「輸出完成影片」同一份（lib/deliver.mjs）。在背景跑（lib/job.mjs）：agent 的 shell 逾時也不影響，再跑一次同一條指令會接著等。
// 長片不用乾等：停點 ④ 時下 --prerender，使用者看預覽的時候先低優先權 render 起來；說「輸出」時內容沒變就直接接手。
// render 的 log 只寫 work/render.log（2:35 的片子 1200 行、120 KB），這裡每 10% 印一行。
// 預先 render 預設 2 個 worker（M2 Pro 10 核心、同一支 2:35 的片子，機器同時很忙、load 10–50）：workers 5 整支 136、156、285 秒，CPU 約 560 秒；
// workers 2 是 158、168、174 秒，CPU 約 480 秒；workers 2＋nice 10 是 137、188、196 秒，CPU 約 460 秒。差距比負載造成的誤差小；影音 md5 和自動 worker 相同。
import fs from 'node:fs';
import path from 'node:path';
import { pathsFrom } from './lib/project.mjs';
import { runJob, jobState, clearJob, isJobChild, DEFAULT_WAIT, STILL_RUNNING } from './lib/job.mjs';
import {
  runDeliver, runPrerender, projectOutput, isPlain, optionsLabel, cancelPrerender, prerenderInfo, prerenderBlocked, prerenderCanPatch, contentFingerprint, finalIsCurrent, lockHolder, killTree, reapRender,
  cliDeps, newJob, deliverPaths, QUALITY, FPS, PRERENDER, RESOLUTIONS,
} from './lib/deliver.mjs';
import { report, next, cmdLine } from './lib/say.mjs';
import { mainTry, stopLine } from './lib/tries.mjs';
import { splitFlag, valueOf, oneOf, saidOf, isMain } from './lib/cli.mjs';
import { isSummaryLine, isSfxWarn } from './lib/build-summary.mjs';
import { clock1 } from './lib/time.mjs';
import { editorUrlsSync } from './lib/editor-urls.mjs';
import { learnLine, projectRel } from './lib/learn.mjs';

const DELIVER_STALL_MIN = 20;   // render 一個百分比就要好幾分鐘（長片），比預設的 10 分鐘寬一點
const HELP = `輸出完成影片（一條指令跑完測試片段、整支、驗收；要 Node 22、ffmpeg、HyperFrames）

  node shared/template/tools/deliver.mjs --project projects/<專案>              輸出 output/final.mp4 並驗收（結束碼 0 做完、1 失敗、${STILL_RUNNING} 還在跑）
  node shared/template/tools/deliver.mjs --project projects/<專案> --prerender  停點 ④ 時下一次：低優先權在背景先 render（立刻返回），之後輸出不用再等一個片長
  node shared/template/tools/deliver.mjs --project projects/<專案> --cancel     取消背景的輸出和預先 render（連 Chrome 一起收，上一支 final.mp4 不動）

等待：前景最多等 ${DEFAULT_WAIT} 秒（--wait <秒> 可改）；超過時背景繼續，再跑一次同一條指令會接著等，不會重跑。進度每 10% 一行，render 全文在 work/render.log。
  log 和 work/render.log 超過 ${DELIVER_STALL_MIN} 分鐘沒有新內容時，「⏳ 還在跑」下面多一行 ⚠ 和取消指令。
做完：最後印回報段（照貼給使用者；每個 ⚠ 補「刻意／要修」），附 final.mp4 和驗收截圖。連續 4 次沒過印「→ 停手」。
內容沒變、上次驗收過（剪輯台按過「輸出完成影片」也算）：印「✓ 已經是最新的」和上次的驗收結果，不重新輸出、不重跑驗收。
選項： --quality looks（預設）； --fps 30（預設）； --force（內容沒變也重新 render、重跑驗收）； --said "<使用者原話>"（寫進停點紀錄；--say 也收）
畫素與字幕（使用者指定才加；預設 1080p、字幕燒進影片）： --resolution 4k（畫面更銳利，輸出時間和檔案大小都多好幾倍，磁碟要夠放影格暫存）；
  --no-captions（字幕不燒進影片，另存 output/final.srt）。加了這兩個就不接手預先 render、不走只重畫幾段，整支重新輸出。
  這支影片每次都要這樣：寫在 projects/<專案>/setting.json，例 { "output": { "captions": "off" } }，之後不用加參數（剪輯台的選項也會先選好）。
預先 render：--workers <N>（預設 ${PRERENDER.workers}）。內容的指紋（plan.json、rough.srt、合成、kit、assets）相同且做完 → 直接搬成 final.mp4、跑驗收；
相同還在跑 → 接著等；只改了幾段 → 跑完自動補上；其他改動 → 取消重來（kit、片長、字幕樣式、版式、主題這類改動使用者存檔後它會自己收掉，再下一次 --prerender 才重開）。失敗不影響正式輸出。
只改了幾段時，輸出和預先 render 都只重畫改到的時間窗、接回上一支（通常不到一分鐘）；不是局部改動就印一行原因、整支重新 render。--force 一律整支。
長片區塊輸出：片長超過 10 分鐘（1080p＋燒字幕）照段落的起點切成區塊（約 90 秒一塊，換章一定切），每塊自己開 Chrome、同時跑幾塊，
  畫好的區塊一直留在 work/render-cache/blocks/（照內容記，最多 8 GB、14 天沒用到的清掉）：之後改一段只重畫那一塊，前面剪掉幾秒後面的區塊整塊照搬，
  混好的整條聲音也照內容留著：聲音沒變（只改畫面）就沿用，聲音有變才整條重混；中途失敗或被中斷，再跑一次同一條指令只畫還沒好的區塊。
  回報會印「N 個沿用、要重畫 M 個」和重畫的是哪幾塊。
  AUTO_EDIT_BLOCKS=off 改回每 2 分鐘一段（做好的段存在 work/render-parts/）；Windows ARM64 自動改用系統的原生 Chrome／Edge 截圖（AUTO_EDIT_BROWSER=shell 關掉）。
記憶體 8 GB 以下、磁碟剩不到 20 GB 不跑。`;

const VALUE_FLAGS = ['project', 'template', 'quality', 'fps', 'wait', 'workers', 'said', 'say', 'resolution'];
const BOOL_FLAGS = ['prerender', 'cancel', 'force', 'help', 'no-captions'];
const QUALITIES = ['draft', 'looks', 'delivery', 'standard', 'high'];
const MODES = ['prerender', 'cancel'];   // 一次只能做一件；--force、--wait 這些修飾旗標照舊能搭配
const USAGE = '→ 看用法：node shared/template/tools/deliver.mjs --help';

export function parseDeliverArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`看不懂的參數「${a}」${USAGE}`);
    const [k, inline] = splitFlag(a);
    if (VALUE_FLAGS.includes(k)) {
      try { [flags[k], i] = valueOf(argv, i, k, inline); } catch (e) { throw new Error(`${e.message} ${USAGE}`); }
    } else if (BOOL_FLAGS.includes(k)) flags[k] = true;
    else throw new Error(`沒有 --${k} 這個參數 ${USAGE}`);
  }
  oneOf(flags, MODES);
  for (const k of ['wait', 'workers', 'fps']) if (flags[k] != null && !/^\d+$/.test(String(flags[k]))) throw new Error(`--${k} 要寫數字，現在是「${flags[k]}」→ 例：--${k} ${k === 'wait' ? 300 : k === 'fps' ? 30 : 2}`);
  if (flags.quality != null && !QUALITIES.includes(flags.quality)) throw new Error(`--quality 只能是 ${QUALITIES.join('、')}，現在是「${flags.quality}」→ 交付一律用 looks`);
  if (flags.resolution != null && !RESOLUTIONS.includes(String(flags.resolution).toLowerCase())) throw new Error(`--resolution 只能是 ${RESOLUTIONS.join('、')}，現在是「${flags.resolution}」`);
  if (flags.resolution) flags.resolution = String(flags.resolution).toLowerCase();
  if (flags.prerender && (flags.resolution || flags['no-captions'])) throw new Error('預先 render 只做 1080p＋燒字幕：--prerender 不能加 --resolution、--no-captions');
  return flags;
}

const relTo = (f) => path.relative(process.cwd(), f).split(path.sep).join('/') || '.';
const mmss = clock1;
const mb = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
const elapsed = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`; };

// build 報告裡 AGENTS.md 要求回報的那幾行（沒開、沒配也有一行）：六行摘要和音效的 ⚠ 怎麼認只有 lib/build-summary.mjs 那一份
export const buildSummary = (log) => String(log).split(/\r?\n/).filter((l) => isSummaryLine(l) || isSfxWarn(l));

const noMark = (s) => String(s).replace(/^✖\s*/, '');
const SOURCE = { render: '這次 render', incremental: '只重畫改到的地方，接回上一支', prerender: '預先 render（沒有重新 render）', same: '上次輸出的（內容沒變，沒有重新 render）' };

// 回報段（A3）：照 auto-edit-deliver 的「回報格式」，工具知道的都填好；每個 ⚠ 的「刻意／要修」留給 AI 補。沒有停點，最後一行是「→ 完成」
const shortWarn = (w) => { const s = String(w).replace(/^⚠\s*/, '').split(/\s*→\s/)[0]; return s.length > 90 ? `${s.slice(0, 89)}…` : s; };
function reportLines(P, job, { avFacts, built, watch }) {
  const F = deliverPaths(P.project), q = job.qc || {};
  const okN = (q.checks || []).filter((c) => c.level === 'ok').length;
  const lines = [
    `完成影片輸出完成：${relTo(F.final)}${q.duration?.actual != null ? `（${q.duration.actual.toFixed(1)}s）` : ''}`,
    `驗證：${avFacts.join('，') || '—'}；${SOURCE[job.source] || job.source || '—'}`,
    `qc final：${okN ? `✓ ${okN} 項、` : ''}⚠ ${q.warnings ?? job.warnings.length} 項、✖ ${q.errors ?? 0} 項${job.reused ? '（上次驗收的結果）' : ''}`,
    ...job.warnings.map((w) => `⚠ 說明：${shortWarn(w)}｜刻意／要修：<理由>`),
    built.length ? `${built.join('；')}（build 原文；和停點 ④ 報過的一樣就刪掉這行）` : null,
    q.sheet ? relTo(F.sheet) : null,
    job.youtube ? `YouTube 說明欄：${relTo(job.youtube.file)}（整段貼到說明欄）` : null,
    // 062：想讓之後的影片更像使用者，整理這集的調整給 AI（剪輯台輸出後的「整理這集的調整給 AI」複製的是同一行）
    `想讓之後的影片更像你，把這行貼給 AI：${learnLine(projectRel(P.root, P.project))}`,
    watch ? `看完成影片 ${watch}` : null,
  ].filter(Boolean);
  const done = job.warnings.length ? '→ 完成（有標「要修」的 ⚠ 時改寫：→ 下一個停點：④ 完成影片預覽（說「改 <段>」開始））' : '→ 完成';
  return report(lines, { assets: [F.final, q.sheet ? F.sheet : null].filter(Boolean).map((f) => path.resolve(f)), stop: done });
}

// built：build 摘要那幾行（buildSummary），放進回報段；watch：在瀏覽器播完成影片的網址（剪輯台的 /output/final.mp4）
export function finishLines(P, job, fileStat, { built = [], watch = null } = {}) {
  const F = deliverPaths(P.project), L = [''];
  const q = job.qc, fmt = q?.format;
  if (job.ok || q) {
    if (job.ok && job.reused) L.push('✓ 已經是最新的：output/final.mp4（內容沒變，不重新輸出；要強制重做加 --force）');
    const avFacts = [fmt ? `${fmt.width}×${fmt.height}、${Math.round(fmt.fps)}fps、${fmt.hasAudio ? '有音軌' : '沒有音軌'}` : null, fileStat ? mb(fileStat.size) : null].filter(Boolean);
    const facts = [q?.duration?.actual != null ? `${mmss(q.duration.actual)}（${q.duration.actual.toFixed(1)} 秒）` : null, ...avFacts];
    L.push(`${job.ok ? '✓' : '✖'} 完成影片：${relTo(F.final)}（${facts.filter(Boolean).join('，')}）`);
    if (job.source) L.push(`來源：${SOURCE[job.source] || job.source}；用了 ${elapsed(Date.now() - job.startedAt)}`);
    L.push(`驗收：${q?.errors ?? job.errors.length} 個 ✖、${q?.warnings ?? job.warnings.length} 個 ⚠`);
    for (const e of job.errors) L.push(`✖ ${noMark(e)}`);
    for (const w of job.warnings) L.push(`⚠ ${w}`);
    if (q?.sheet) L.push(`驗收截圖：${relTo(F.sheet)}`);
    if (job.ok && job.youtube) L.push(`YouTube 說明欄：${relTo(job.youtube.file)}（${[job.youtube.chapters ? `章節時間戳 ${job.youtube.chapters} 個` : null, job.youtube.credit ? '配樂出處' : null].filter(Boolean).join('、')}；整段貼到說明欄）`);
    if (job.ok) L.push(...reportLines(P, job, { avFacts, built, watch }));
    else L.push(`→ ${job.fix}`);
    return L;
  }
  L.push(`✖ ${job.message}`);
  for (const e of job.errors) L.push(`✖ ${noMark(e)}`);
  L.push(`→ ${job.fix || '照訊息修好，再跑一次這條指令'}`);
  return L;
}

// 背景子行程：真正做事，stdout 寫進 work/.jobs/deliver.log，由前景那條指令轉印
async function deliverChild(P, flags) {
  const job = newJob();
  const say = (s) => console.log(s);
  const deps = cliDeps(P, job, { say });
  let shown = 0, built = [];
  const t0 = Date.now();
  await runDeliver(P, job, {
    ...deps, say, by: 'cli', force: !!flags.force, checkJson: async () => (await import('./lib/check-project.mjs')).checkProject(P.project), said: saidOf(flags) || '輸出完成影片（deliver.mjs）',
    quality: flags.quality, fps: flags.fps ? Number(flags.fps) : undefined, resolution: flags.resolution, captions: flags['no-captions'] ? 'off' : undefined,
    renderEnv: { HYPERFRAMES_RENDER_DETACHED: '1' },    // 工作行程的爸爸（前景那條指令）會先結束；不加這個 render 會自己取消（render_cancelled_parent_exited）
    onBuilt: (log) => { built = buildSummary(log); for (const l of built) say(l); },
    onPercent: (p) => {
      const tens = Math.floor(p / 10) * 10;
      if (tens > shown) { shown = tens; say(`  ${tens}%（已 ${elapsed(Date.now() - t0)}）`); }
    },
  });
  const st = (() => { try { return fs.statSync(deliverPaths(P.project).final); } catch { return null; } })();
  // 做完附一個點了就能看片的網址（剪輯台沒開就在背景開；開不起來就只附檔案路徑）
  const main = job.ok && st ? editorUrlsSync(P.project)?.main : null;
  for (const l of finishLines(P, job, st, { built, watch: main ? new URL('output/final.mp4', main).href : null })) say(l);
  return job.ok ? 0 : 1;
}

async function prerenderChild(P, flags) {
  const job = newJob();
  const say = (s) => console.log(s);
  const deps = cliDeps(P, job, { nice: PRERENDER.nice, say });
  return runPrerender(P, job, { ...deps, say, quality: flags.quality, fps: flags.fps ? Number(flags.fps) : undefined, workers: flags.workers ? Number(flags.workers) : undefined, renderEnv: { HYPERFRAMES_RENDER_DETACHED: '1' } });
}

export async function startPrerender(P, flags, { log = console.log, argv = process.argv.slice(1) } = {}) {
  const opts = { quality: flags.quality || QUALITY, fps: flags.fps ? Number(flags.fps) : FPS };
  const holder = lockHolder(P);
  if (holder || jobState(P.project, 'deliver').state === 'running') { log(`正在正式輸出完成影片（${holder?.by === 'editor' ? '剪輯台' : 'deliver.mjs'}），不用預先 render`); return 0; }
  const blocked = prerenderBlocked(P);
  if (blocked) { log(`略過預先 render：${blocked}。不影響正式輸出，只是輸出時要等一個片長`); return 0; }
  const fp = contentFingerprint(P, opts);
  if (finalIsCurrent(P, fp)) { log('output/final.mp4 已經是現在的內容，不用預先 render'); return 0; }
  const info = prerenderInfo(P);
  if (info.state === 'running') {
    if (!info.fingerprint || info.fingerprint === fp) { log(`預先 render 已經在跑了${info.percent != null ? `（${info.percent}%）` : ''}，內容沒變，不用重開`); return 0; }
    if (prerenderCanPatch(P, opts)) { log(`預先 render 還在跑${info.percent != null ? `（${info.percent}%）` : ''}：只改了幾段，跑完會自動補上，不用重開`); return 0; }
    const { survivors } = await cancelPrerender(P);
    log(`內容改過了：取消舊的預先 render${survivors.length ? `（⚠ ${survivors.length} 個行程收不掉：${survivors.join('、')}）` : ''}，重新開始`);
  } else if (info.state === 'done' && info.fingerprint === fp) { log('預先 render 已經做好了，輸出時直接用'); return 0; } else if (info.state !== 'done' || !prerenderCanPatch(P, opts)) {
    // 上一次留下的狀態（失敗、內容改過）：清掉重來；做好了而且只差幾段就留著，下面補上
    await cancelPrerender(P);
  }
  clearJob(P.project, 'prerender');
  await runJob({ project: P.project, name: 'prerender', argv, waitSec: 0, log, run: () => 0 });
  log(`✓ 在背景預先 render（低優先權、${flags.workers || PRERENDER.workers} 個 worker，全文 log：${relTo(deliverPaths(P.project).log)}）`);
  log('→ 不用等它，照常停在停點 ④。使用者說「輸出」時跑 deliver.mjs 就會接手；只改幾段會自動補上，其他改動會自動取消重來');
  return 0;
}

async function cancelAll(P) {
  const F = deliverPaths(P.project);
  const js = jobState(P.project, 'deliver');
  let survivors = [], n = 0;
  if (js.state === 'running') { survivors = (await killTree(js.pid)).survivors; n++; }
  // 工作行程已經死了、render 還在跑（被 SIGKILL 時 render 不會跟著走）也要收
  if (await reapRender(P, 'final') && !n) n++;
  if (n) {
    // 工作狀態留著：別的 shell 還在等這條工作時，會看到「中途被結束了」而不是等到逾時
    try { fs.rmSync(F.tmp, { force: true }); fs.rmSync(F.lock, { force: true }); } catch { /* 下次會覆寫 */ }
  }
  const pi = prerenderInfo(P);
  if (pi.state !== 'none') {
    const res = await cancelPrerender(P);
    survivors = [...survivors, ...res.survivors]; if (pi.state === 'running') n++;
  }
  const holder = lockHolder(P);
  if (holder?.by === 'editor') console.log('剪輯台正在輸出 → 到剪輯台按取消（這條指令不動它）');
  console.log(n ? `已取消 ${n} 個背景工作；上一支 output/final.mp4 沒有被動到` : '現在沒有在背景輸出或預先 render');
  if (survivors.length) { console.log(`✖ 這些行程收不掉：${survivors.join('、')} → 回報這一行`); return 1; }
  return 0;
}

async function main() {
  const flags = parseDeliverArgs(process.argv.slice(2));
  if (flags.help) { console.log(HELP); return 0; }
  const P = pathsFrom(flags);
  // 118 這支影片自己的 setting.json：沒寫參數就照它（下面的指紋、背景行程都用同一組）
  const own = flags.cancel ? {} : projectOutput(P.project);
  if (flags.prerender && !isPlain(own)) { console.log(`略過預先 render：這支影片設定輸出「${optionsLabel(own)}」，背景先算的用不上`); return 0; }
  flags.resolution ??= own.resolution;
  if (own.captions === 'off') flags['no-captions'] = true;
  const name = flags.prerender ? 'prerender' : 'deliver';
  if (isJobChild('prerender') && flags.prerender) {
    return runJob({ project: P.project, name: 'prerender', run: () => prerenderChild(P, flags) });
  }
  if (flags.cancel) return cancelAll(P);
  if (!fs.existsSync(P.plan) && !isJobChild(name)) return counted(P, (console.log(`✖ 還沒有 ${relTo(P.plan)} → 先做到分鏡表確認（auto-edit-storyboard），才能輸出`), 1));
  if (flags.prerender) return startPrerender(P, flags);
  if (isJobChild(name)) return runJob({ project: P.project, name, run: () => deliverChild(P, flags) });
  const holder = lockHolder(P);
  if (holder?.by === 'editor') return counted(P, (console.log('✖ 剪輯台正在輸出完成影片 → 等它跑完或在剪輯台按取消，再跑一次這條指令'), 1));
  // 上次做完、結果沒印出來（等的那條指令被砍了），之後內容又改過：那個結果過期了，重新輸出，不要把舊的成功印出來
  const st = jobState(P.project, 'deliver');
  if (st.state === 'done' && st.reported === false && !finalIsCurrent(P, contentFingerprint(P, { quality: flags.quality || QUALITY, fps: flags.fps ? Number(flags.fps) : FPS, resolution: flags.resolution, captions: flags['no-captions'] ? 'off' : undefined }))) clearJob(P.project, 'deliver');
  const waitSec = flags.wait != null ? Number(flags.wait) : DEFAULT_WAIT;
  const F = deliverPaths(P.project);
  const code = await runJob({
    project: P.project, name, run: () => deliverChild(P, flags), waitSec, retryFailed: !!flags.force,
    stallMin: DELIVER_STALL_MIN, activity: [F.log, jobState(P.project, 'look').logFile], cancel: cmdLine('deliver.mjs', ['--project', relTo(P.project), '--cancel']),
  });
  if (code === STILL_RUNNING) {
    // job.mjs 等過才印「→ 下一步」那一行（下面接同一條指令）；沒等（--wait 0）就這裡印
    const again = cmdLine('deliver.mjs', process.argv.slice(2));
    for (const l of waitSec <= 0 ? next('再跑一次同一條指令會接著等，不會重跑', again) : [again]) console.log(l);
    return code;
  }
  return counted(P, code);
}

// 主代理連續沒過幾次就停手（A4）：還在跑（75）不算；到上限在最後印「→ 停手」
function counted(P, code) {
  const t = mainTry(P.project, 'deliver', code === 0);
  if (t.stop) console.log(stopLine(t.n, 'deliver.mjs '));
  return code;
}

if (isMain(import.meta.url)) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(`✖ ${e.message}`); process.exitCode = 1; });
}
