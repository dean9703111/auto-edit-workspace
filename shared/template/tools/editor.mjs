#!/usr/bin/env node
/**
 * 剪輯：在瀏覽器裡裁剪、調聲音、改字幕和卡片文字、設轉場，存回 plan.json／rough.srt（給使用者與 AI 的說明：shared/template/EDITOR.md）
 *
 *   node shared/template/tools/editor.mjs --project projects/<專案>   啟動並印出網址（只綁 127.0.0.1；預設 port 4400，被佔用就往後找）
 *                                      同一個服務有四頁：剪輯 /（停點 ⑤；加 ?view=final 直接開在完成影片預覽＝停點 ④）、剪輯清單 /cuts（停點 ①）、構圖 /framing（停點 ②）、分鏡表 /storyboard（停點 ③）
 *                                      非互動的 shell（AI 執行）會自己轉到背景：印出網址就結束，不用加 & 或 nohup；
 *                                      在終端機裡執行則留在前景，按 Ctrl+C 關閉
 *                                      同時開著兩個以上專案的剪輯台（各開各的、各佔一個 port）時，每一頁的頁首多一個「切換影片」選單
 *   node shared/template/tools/editor.mjs --watch [--open]          輸出預覽：在網頁看輸出好的影片（output/final.mp4，有 final.srt 就照影片裡的字幕樣式疊上去），左上選集數。
 *                                      不用指定專案：已經有剪輯台開著就用它的 /watch，都沒開就在背景開一個不先算波形和檢查的；印出網址就結束
 *   node shared/template/tools/editor.mjs --status [--project …]   查剪輯開著沒、網址是什麼
 *   node shared/template/tools/editor.mjs --stop [--project …]     關掉剪輯
 *   node shared/template/tools/editor.mjs --project … --json        給別的工具：沒開就在背景開，只印一行 JSON（{ main, cuts, framing, storyboard, final, … }），不印別的
 *   node shared/template/tools/editor.mjs --project … --requests-state generating --request-revision <版本> --ids s01,x02
 *                                      AI 逐段回報生成狀態；完成用 done（build、audit 後），失敗用 failed --message <原因>；查目前的版本與狀態用 --requests-state status
 *                                      --round r<N>：done 時記是哪一輪回饋改好的（剪輯台那段顯示「✓ 已改完（r<N>）」，「看結果」跳到那段）
 *                                      （versions.mjs begin --requests、finish 會自己回報這幾個狀態；這幾行是手動補報用）
 *   node shared/template/tools/editor.mjs --project … --design-request <需求 id> --design-state generating
 *                                      AI 背景生圖狀態；九張存檔後用 done，失敗用 failed --message <原因>，查詢用 --design-state status
 *
 * 選項：--port 4400、--open（順便開瀏覽器）、--foreground（一律前景）、--background（一律背景）；測試用：--template <shared/template 資料夾>
 * 給別的工具：import { ensureEditor } from './editor.mjs'；await ensureEditor(P) → { main, cuts, framing, storyboard, final, … }（沒開就在背景開，網址直接回傳、不印東西）；
 * 同步的呼叫端用 lib/editor-urls.mjs 的 editorUrlsSync(project)（跑上面的 --json）
 * 剪輯只寫：plan.json 的 edit（含使用者自己加的音效 edit.sfx）、media 段的 enter／exit／volume／from／to／in／out（只能拿掉）／speed／hold／retime／anchor、任何段的 sfxVolume 與 sfx（換一顆的名稱、null＝靜音）、
 * slots／vars 的文字值（含模板動畫的 slots）、第一層的 look（講者調光與瘦臉）、theme、captionStyle（字幕樣式）、captionMarks（重點字幕的句號）、bed.volume（背景音樂的音量）與 frame（構圖：/framing 拖框；換框時 speakerBox、pipCrop 跟著換算），以及 work/rough.srt（字幕文字、時間、增刪；增刪時 plan.json 的句號一起重新對應）。
 * 剪輯清單頁只寫 work/cuts.md NG 表的「剪」欄（[x]／[ ]；沒有這一欄就加在最前面），有 work/rough.mp4 之後只能看。
 * 分鏡表頁只寫 work/storyboard.md 改到的那幾行（段落內容、表格的格與列、整段原始 Markdown）；製作進度的停點 ③ 通過之後只能看。
 * 存檔前比對 plan.json 與 rough.srt，被別人（AI）改過就兩個都不寫。構圖在還沒有 plan.json 時（停點 ②）只存 frame，會先建一個 { "version": 1 }（直式加 format）。
 * --project 的找法和 build.mjs 一樣。需要 Node 22 以上、ffmpeg／ffprobe。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pathsFrom, projectLabel } from './lib/project.mjs';
import { PRE_DIR } from './lib/section-chapters.mjs';
import { splitFlag, valueOf, oneOf, isMain } from './lib/cli.mjs';
import { cmdLine } from './lib/say.mjs';
import { jobState, runToolUntilDone } from './lib/job.mjs';
import { LIMITS, defaultEdit, sanitizeEdit, sanitizeSegments, applySave, writeSrt, parseSrtBlocks, visibleLen, resolveTime, checkSlots, checkVars, checkTemplateSlots, remapScriptsAfterSave } from './editor/server/write.mjs';
import * as subtitles from './editor/subtitles.mjs';
import { ensureLook, resolveLook, readKitLook, readState, statePaths, faceImage, bodyImage, bellySkipWhy, faceOn, lookNeedsRun, LOOK_LIMITS, isRunning, ensureBlendedLut, lookNextStep, lookKey } from './lib/look.mjs';
import { footageVf, lut3dFilter } from './lib/ff.mjs';
import { sendChunks } from './lib/serve-file.mjs';
import { CANVAS } from './lib/canvas.mjs';
import { resolveFormat, canvasOf } from './lib/canvas.mjs';
import { mediaFrame, SIDE } from './lib/media.mjs';
import { frameForPlan } from './lib/screen-frame.mjs';
import { cutsState, saveCuts } from './editor/server/cuts.mjs';
import { storyboardState, saveStoryboard, storyboardImage } from './editor/server/storyboard.mjs';
import { startExport, cancelExport, exportState, exportBusy, exportFile, prerenderState, revealFinal, playFinal } from './editor/server/export.mjs';
import { speakerInfo, doSpeakerSave } from './editor/server/speaker.mjs';
import { readSettings, writeSetting } from './lib/settings.mjs';
import { CAP_DEFAULT, clampLift, sanitizeCaptionStyle } from './lib/caption-style.mjs';
import { flowState } from './editor/server/flow.mjs';
import { hintsInfo, doHintSeen } from './editor/server/hints.mjs';
import { storyboardOptions } from './editor/server/storyboard-options.mjs';
import { listFillSpecs } from './lib/custom-fill.mjs';
import { requestsInfo, doRequestsStatus, doRequests, requestsList, doRequestsList, attachFind } from './editor/server/requests.mjs';
import { roundInfo, startUse } from './editor/server/rounds.mjs';
import { writeLearn } from './lib/learn.mjs';
import { designState, designAsset, designPreviews, setDesignColor, uploadDesign, prepareDesignRequest, importDesignCandidate, restoreOriginalBackground, candidateAsset, applyDesign, discardDesign, removeReference, designRequestStatus, setDesignRequestStatus } from './editor/server/design.mjs';
import { retakeTakeMode, retakeMarkCue, retakeUndo, retakeSubtitle, retakeMark, retakeExport, retakePicture, retakeState, retakeClip, retakeDecide, retakeTake, retakeDeleteTake, retakeManual, retakeShrink, retakeApply, retakeRevert, retakeFile } from './editor/server/retake.mjs';
import { watchList, watchFile, watchCaption } from './editor/server/watch.mjs';
import { coverState, prepareCoverRequest, setCoverOptions, editCover, pickCoverChoice, uploadOpenCover, usePickedCover, removeOpenCover, coverAsset, coverVideo } from './editor/server/cover.mjs';
import { openCover, openCoverKey, readOpenInfo, builtLead } from './lib/cover-open.mjs';
import { r3 } from './lib/time.mjs';
import { LOUD } from './lib/audio.mjs';
import { LOCAL_ROLES, localSfxDir, wavSeconds } from './lib/sfx-local.mjs';
import { readBedInfo, readEndInfo } from './lib/music.mjs';
import { ENDING, ENDING_MOTIONS, ENDING_MOTION, MOTION, readEndingSetting } from './lib/ending.mjs';
import { soundOf, liveFingerprint, liveOk, LIVE_INFO, LIVE_INFO_V } from './editor/live-sound.mjs';
import { hideChildWindows } from './lib/hide-windows.mjs';
import { previewWindows, previewIndex } from './lib/incremental.mjs';
// 091 背景跑的剪輯台（Windows）沒有主控台：叫 ffprobe／ffmpeg 時不跳黑色視窗（lib/hide-windows.mjs）
if (process.env.AUTO_EDIT_EDITOR_CHILD) hideChildWindows();

export { LIMITS, defaultEdit, sanitizeEdit, sanitizeSegments, applySave, writeSrt, parseSrtBlocks, visibleLen, resolveTime, checkSlots, checkVars, checkTemplateSlots, subtitles };
export { requestsInfo, doRequestsStatus, doRequests };   // 修改單（實作在 editor/server/requests.mjs，versions.mjs 也用）

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, 'editor');
const BUILD = path.join(HERE, 'build.mjs');
const LOOK = path.join(HERE, 'look.mjs');
const AUDIT = path.join(HERE, 'audit.mjs');
const DEFAULT_PORT = 4400;
const PORT_TRIES = 20;
const PEAK_RATE = 100;          // 波形：每秒 100 個峰值
const BED_PEAK_RATE = 25;       // 背景音樂的波形：每秒 25 個就夠（只看大小起伏、壓低和淡入淡出）
const PEAK_SR = 8000;           // 算波形時先降到 8 kHz 單聲道
const TARGET_LUFS = LOUD.I;     // 人聲標準化的目標響度（lib/audio.mjs）
const THUMB_W = 160, THUMB_H = 90, THUMB_MAX = 400;   // 縮圖條：每格 160×90，一支影片最多 400 格
const VALUE_FLAGS = ['project', 'port', 'template', 'requests-state', 'request-revision', 'ids', 'message', 'round', 'design-state', 'design-request'];
const BOOL_FLAGS = ['stop', 'status', 'json', 'open', 'foreground', 'background', 'help', 'watch', 'light'];
const MODES = ['stop', 'status', 'json', 'requests-state', 'design-state', 'watch'];   // 一次只能做一件；--open、--port 這些修飾旗標照舊能搭配

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const posix = (p) => p.split(path.sep).join('/');

// 只在啟動時記下已載入的後端版本；重複開啟時不沿用載著舊程式的服務。
export function editorRevision() {
  const files = [fileURLToPath(import.meta.url), BUILD, LOOK, path.join(HERE, 'brand.mjs'), path.join(HERE, 'caps.mjs'), path.join(HERE, 'media.mjs'),
    ...['lib', 'editor/server'].flatMap((dir) => fs.readdirSync(path.join(HERE, dir)).filter((f) => f.endsWith('.mjs')).sort().map((f) => path.join(HERE, dir, f))),
    path.join(UI_DIR, 'subtitles.mjs'), path.join(UI_DIR, 'text.mjs'), path.join(UI_DIR, 'storyboard-md.mjs')];
  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(path.relative(HERE, file)).update(fs.readFileSync(file));
  return hash.digest('hex').slice(0, 16);
}
export const SERVER_REVISION = editorRevision();

export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`看不懂的參數「${a}」（用 --help 看用法）`);
    const [k, inline] = splitFlag(a);
    if (VALUE_FLAGS.includes(k)) [flags[k], i] = valueOf(argv, i, k, inline);
    else if (BOOL_FLAGS.includes(k)) flags[k] = true;
    else throw new Error(`沒有 --${k} 這個參數（用 --help 看用法）`);
  }
  oneOf(flags, MODES);
  if (flags.port != null) {
    const p = Number(flags.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`--port 要是 1–65535 的整數，現在是「${flags.port}」→ 例如 --port 4400`);
    flags.port = p;
  }
  return flags;
}

// ---------- 讀檔 ----------

function statOf(f) { try { return fs.statSync(f); } catch { return null; } }
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }

function readPlan(file) {
  const st = statOf(file);
  if (!st) return { exists: false, mtime: null, hash: null, data: null, error: null };
  const text = fs.readFileSync(file, 'utf8');
  let data = null, error = null;
  try { data = JSON.parse(text); } catch (e) { error = `plan.json 不是合法的 JSON：${e.message}`; }
  return { exists: true, mtime: st.mtimeMs, hash: sha(text), text, data, error };
}

function readSrt(file) {
  const st = statOf(file);
  if (!st) return { exists: false, mtime: null, hash: null, text: null, eol: null, cues: [] };
  const text = fs.readFileSync(file, 'utf8');
  const P = parseSrtBlocks(text);
  return { exists: true, mtime: st.mtimeMs, hash: sha(text), text, eol: P.eol === '\r\n' ? 'CRLF' : 'LF', cues: P.blocks.map(({ n, start, end, text: t }) => ({ n, start, end, text: t })) };
}

// 播放用的影片：work/hyperframes/assets/rough.mp4（build 重新編碼過，30fps、每秒一個關鍵影格，拖曳比較順）比較新就用它，否則用 work/rough.mp4
function pickVideo(P) {
  const asset = path.join(P.out, 'assets', 'rough.mp4');
  const a = statOf(asset), w = statOf(P.video);
  if (a && (!w || a.mtimeMs >= w.mtimeMs)) return asset;
  return w ? P.video : null;
}

const probeCache = new Map();
export function probeVideo(file) {
  const st = statOf(file);
  if (!st) return null;
  const key = `${file}:${st.size}:${st.mtimeMs}`;
  if (probeCache.has(key)) return probeCache.get(key);
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', file], { encoding: 'utf8' });
  if (r.error) throw new Error(r.error.code === 'ENOENT' ? '找不到 ffprobe → 先跑 npx hyperframes doctor 安裝 ffmpeg，或確認 ffprobe 在 PATH 裡' : r.error.message);
  let info;
  try { info = JSON.parse(r.stdout); } catch { throw new Error(`ffprobe 讀不到 ${file}：${String(r.stderr).trim().slice(0, 200)}`); }
  const v = (info.streams || []).find((s) => s.codec_type === 'video');
  const [fn, fd] = String(v?.avg_frame_rate || '30/1').split('/').map(Number);
  const fps = fn && fd ? Math.round((fn / fd) * 1000) / 1000 : 30;
  const out = {
    dur: r3(Number(info.format?.duration) || 0), width: v?.width ?? null, height: v?.height ?? null,
    fps: fps > 0 && fps < 241 ? fps : 30, hasAudio: (info.streams || []).some((s) => s.codec_type === 'audio'),
  };
  probeCache.set(key, out);
  return out;
}

// ---------- 波形（ffmpeg 解成 8 kHz 單聲道，每 1/100 秒取最大振幅，0–1000 整數）----------

export function computePeaks(file, { rate = PEAK_RATE } = {}) {
  return new Promise((resolve, reject) => {
    const per = Math.max(1, Math.round(PEAK_SR / rate));
    const p = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(PEAK_SR), '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1']);
    const peaks = [];
    let carry = null, n = 0, max = 0, err = '';
    p.stdout.on('data', (buf) => {
      if (carry) { buf = Buffer.concat([carry, buf]); carry = null; }
      const len = buf.length - (buf.length % 2);
      if (len < buf.length) carry = buf.subarray(len);
      for (let i = 0; i < len; i += 2) {
        const v = Math.abs(buf.readInt16LE(i));
        if (v > max) max = v;
        if (++n === per) { peaks.push(Math.min(1000, Math.round((max / 32768) * 1000))); n = 0; max = 0; }
      }
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('找不到 ffmpeg → 先跑 npx hyperframes doctor 安裝 ffmpeg') : e));
    p.on('close', (code) => {
      if (n > 0) peaks.push(Math.min(1000, Math.round((max / 32768) * 1000)));
      if (code !== 0 && !peaks.length) reject(new Error(`讀不到影片的聲音：${err.trim().slice(0, 200) || `ffmpeg 結束碼 ${code}`}`));
      else resolve({ rate, peaks, scale: 1000 });
    });
  });
}

// ---------- 響度（ffmpeg ebur128）：量主軌整體響度，剪掉的範圍不算 ----------

export function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', ...args]);
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    p.stdout.resume();
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('找不到 ffmpeg → 先跑 npx hyperframes doctor 安裝 ffmpeg') : e));
    p.on('close', (code) => resolve({ code, stderr: err }));
  });
}

export function parseLoudness(stderr) {
  const s = String(stderr);
  const i = s.lastIndexOf('Summary:');
  const tail = i >= 0 ? s.slice(i) : s;
  const I = tail.match(/I:\s*(-?[\d.]+|-inf)\s*LUFS/);
  const peak = tail.match(/Peak:\s*(-?[\d.]+|-inf)\s*dBFS/);
  const lra = tail.match(/LRA:\s*(-?[\d.]+)\s*LU/);
  const num = (m) => (m && m[1] !== '-inf' ? Number(m[1]) : null);
  return { integrated: num(I), truePeak: num(peak), lra: num(lra) };
}

export async function measureLoudness(file, cuts = []) {
  const keep = cuts.filter((c) => Array.isArray(c) && isNum(c[0]) && isNum(c[1]) && c[1] > c[0]);
  const sel = keep.length ? `aselect='not(${keep.map(([a, b]) => `between(t\\,${r3(a)}\\,${r3(b)})`).join('+')})',asetpts=N/SR/TB,` : '';
  const r = await runFfmpeg(['-i', file, '-map', '0:a:0', '-af', `${sel}ebur128=peak=true`, '-f', 'null', '-']);
  const out = parseLoudness(r.stderr);
  if (r.code !== 0 || out.integrated == null) throw new Error(`量不到響度：${r.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200) || `ffmpeg 結束碼 ${r.code}`}`);
  return out;
}

// ---------- 縮圖條（ffmpeg 抽格拼成一張 sprite，快取在 .editor/thumbs/）----------

// 每格的比例跟影片走（009 FR-120）：直拍 90×160，其他 160×90
export function thumbPlan(dur, { width = 16, height = 9 } = {}) {
  const interval = Math.max(1, Math.ceil((dur || 1) / THUMB_MAX));
  const count = Math.max(1, Math.ceil((dur || 1) / interval));
  const cols = Math.min(count, 20);
  const tall = height > width;
  return { interval, count, cols, rows: Math.ceil(count / cols), w: tall ? THUMB_H : THUMB_W, h: tall ? THUMB_W : THUMB_H };
}

async function makeThumbs(file, outFile, dur, dims) {
  const t = thumbPlan(dur, dims ?? undefined);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const tmp = `${outFile}.${process.pid}.tmp.jpg`;
  const vf = `fps=1/${t.interval}:round=down,scale=${t.w}:${t.h}:force_original_aspect_ratio=decrease,pad=${t.w}:${t.h}:(ow-iw)/2:(oh-ih)/2:color=black,tile=${t.cols}x${t.rows}`;
  const r = await runFfmpeg(['-y', ...(dur > 120 ? ['-skip_frame', 'nokey'] : []), '-i', file, '-an', '-vf', vf, '-frames:v', '1', '-q:v', '6', tmp]);
  if (r.code !== 0 || !statOf(tmp)) throw new Error(`做不出縮圖：${r.stderr.trim().split('\n').slice(-1)[0]?.slice(0, 200) || r.code}`);
  fs.renameSync(tmp, outFile);
  return t;
}

// ---------- 子處理程序：build.mjs ----------

function runNode(args, { cwd, onData } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }, windowsHide: true });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; onData?.(String(d)); });
    p.stderr.on('data', (d) => { stderr += d; onData?.(String(d)); });
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + e.message }));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

export function issuesFromText(text) {
  const errors = [], warnings = [];
  for (const l of String(text).split(/\r?\n/)) {
    const s = l.trim();
    if (s.startsWith('✖')) errors.push(s.replace(/^✖\s*/, ''));
    else if (s.startsWith('⚠')) warnings.push(s.replace(/^⚠\s*/, ''));
  }
  return { errors, warnings };
}

export function parseReport(stdout) {
  const s = String(stdout).trim();
  const tryParse = (x) => { try { const o = JSON.parse(x); return isObj(o) ? o : null; } catch { return null; } };
  let o = tryParse(s);
  if (!o) { const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i >= 0 && j > i) o = tryParse(s.slice(i, j + 1)); }
  return o && ('ok' in o || 'items' in o || 'errors' in o) ? o : null;
}

// ---------- HyperFrames 播放器（hyperframes-player＋runtime）：用工作區 node_modules 那一份（package.json 釘的版本），複製到 .editor/player/ ----------
// 不去 npx 快取挑最新版：快取裡常有別的版本，預覽會和 render 不一樣

export function findPlayer({ roots = [] } = {}) {
  for (const r of roots) {
    const nm = path.join(r, 'node_modules');
    const cand = [
      { player: path.join(nm, 'hyperframes', 'dist', 'hyperframes-player.global.js'), runtime: path.join(nm, 'hyperframes', 'dist', 'hyperframe.runtime.iife.js'), pkg: path.join(nm, 'hyperframes', 'package.json') },
      { player: path.join(nm, '@hyperframes', 'player', 'dist', 'hyperframes-player.global.js'), runtime: path.join(nm, '@hyperframes', 'core', 'dist', 'hyperframe.runtime.iife.js'), pkg: path.join(nm, '@hyperframes', 'player', 'package.json') },
    ];
    for (const c of cand) {
      if (statOf(c.player) && statOf(c.runtime)) return { ...c, version: readJson(c.pkg)?.version || '0.0.0' };
    }
  }
  return null;
}

function preparePlayer(ctx) {
  const dir = path.join(ctx.editorDir, 'player');
  const dst = { player: path.join(dir, 'hyperframes-player.global.js'), runtime: path.join(dir, 'hyperframe.runtime.iife.js'), info: path.join(dir, 'version.json') };
  try {
    const src = findPlayer({ roots: [ctx.P.root, ctx.P.out, ctx.P.project] });
    const have = readJson(dst.info);
    if (src && (!have || src.version !== have.version || !statOf(dst.player) || !statOf(dst.runtime))) {   // 版本不同就換（升級、降級都換）
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(src.player, dst.player);
      fs.copyFileSync(src.runtime, dst.runtime);
      fs.writeFileSync(dst.info, JSON.stringify({ version: src.version, from: path.dirname(src.player) }, null, 2) + '\n');
    }
    const info = readJson(dst.info);
    if (statOf(dst.player) && statOf(dst.runtime)) return { available: true, version: info?.version ?? null, file: dst.player, runtime: dst.runtime };
  } catch (e) {
    return { available: false, reason: `複製 HyperFrames 播放器失敗：${e.message}` };
  }
  return { available: false, reason: '找不到 HyperFrames 播放器（工作區的 node_modules/hyperframes）→ 在工作區根目錄跑 npm install，再重開剪輯' };
}

// ---------- HTTP ----------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.srt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const mimeOf = (f) => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';

function safeJoin(base, rel) {
  const f = path.resolve(base, '.' + path.sep + rel);
  return f === base || f.startsWith(base + path.sep) ? f : null;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

// 靜態檔：支援 Range（<video> 拖曳要用）、ETag
export function sendFile(req, res, file, { type = mimeOf(file), transform = null } = {}) {
  const st = statOf(file);
  if (!st || !st.isFile()) return sendText(res, 404, '找不到檔案');
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${transform ? '-t' : ''}"`;
  const base = { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: etag, 'Last-Modified': st.mtime.toUTCString() };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, base); return res.end(); }
  if (transform) {
    const body = Buffer.from(transform(fs.readFileSync(file, 'utf8')));
    res.writeHead(200, { ...base, 'Content-Length': body.length });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  const size = st.size;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    let start, end;
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
      else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
    }
    if (start == null || start > end || start >= size) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { ...base, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return sendChunks(res, file, { start, end, stat: st });   // 不用 createReadStream：Windows 上開著的檔換不掉（lib/serve-file.mjs）
  }
  res.writeHead(200, { ...base, 'Accept-Ranges': 'bytes', 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  sendChunks(res, file, { end: size - 1, stat: st });
}

function injectRuntime(html) {
  const tag = '<script src="/hf/runtime.js"></script>';
  const h = html.match(/<head\b[^>]*>/i);
  if (h) return html.slice(0, h.index + h[0].length) + tag + html.slice(h.index + h[0].length);
  const x = html.match(/<html\b[^>]*>/i);
  return x ? html.slice(0, x.index + x[0].length) + tag + html.slice(x.index + x[0].length) : tag + html;
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('送來的資料太大'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const s = Buffer.concat(chunks).toString('utf8');
      if (!s.trim()) return resolve({});
      try { resolve(JSON.parse(s)); } catch (e) { reject(Object.assign(new Error(`送來的不是合法的 JSON：${e.message}`), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

export function listenOnFreePort(server, start = DEFAULT_PORT, host = '127.0.0.1', tries = PORT_TRIES) {
  return new Promise((resolve, reject) => {
    let port = start;
    const attempt = () => {
      const onErr = (e) => {
        server.off('listening', onOk);
        if (e.code === 'EADDRINUSE' && port < Math.min(65535, start + tries - 1)) { port++; attempt(); }
        else reject(e.code === 'EADDRINUSE' ? new Error(`port ${start}–${port} 都被佔用了 → 加 --port 換一個，例如 --port 5400`) : e);
      };
      const onOk = () => { server.off('error', onErr); resolve(server.address().port); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(port, host);
    };
    attempt();
  });
}

// ---------- 剪輯本體 ----------

function makeContext(P) {
  const work = path.join(P.project, 'work');
  return {
    P, work, editorDir: path.join(P.out, '.editor'),
    cutpointsFile: path.join(work, 'cutpoints.json'), mainJson: path.join(work, 'main.json'),
    stateFile: path.join(P.out, '.editor', 'server.json'), memoryFile: path.join(P.out, '.editor', 'memory.json'), hiddenFile: path.join(P.out, '.editor', 'hidden-checks.json'),
    schema: null, schemaJob: null, thumbs: new Map(), loud: new Map(),
    token: crypto.randomBytes(16).toString('hex'),
    port: null, url: null, player: { available: false, reason: '還沒檢查' },
    report: null, reportJob: null, peaks: null, peaksJob: null, bedPeaks: null, bedPeaksJob: null,
    build: { running: false, log: '', code: null, ok: null, startedAt: null, finishedAt: null },
    framingUpdate: null, framingJob: null, framingPending: false,
    exportJob: null, exportDeps: null,
    onShutdown: null,
  };
}

const relRoot = (ctx, f) => posix(path.relative(ctx.P.root, f));

function readCutpoints(file) {
  const j = readJson(file);
  const list = Array.isArray(j?.cuts) ? j.cuts : Array.isArray(j) ? j : [];
  return list.filter((c) => isObj(c) && isNum(c.at)).map((c) => ({ at: r3(c.at), kind: c.kind === 'ng' ? 'ng' : 'pause' }));
}

function reportKey(ctx) {
  const P = ctx.P;
  const parts = [P.plan, P.srt, P.video, path.join(P.out, 'assets', 'rough.mp4'), ctx.cutpointsFile, ctx.mainJson, BUILD, path.join(path.dirname(BUILD), 'lib', 'plan.mjs'),
    statePaths(P.project).state, path.join(P.templateDir, 'kit', 'look.json')]
    .map((f) => { const s = statOf(f); return s ? `${s.size}:${s.mtimeMs}` : '-'; });
  return [...parts, openCoverKey(openCover(P.project)) ?? '-'].join('|');   // 126 放、換、拿掉片頭封面：完成影片的時間跟著變
}

async function getReport(ctx, { fresh = false } = {}) {
  const key = reportKey(ctx);
  if (!fresh && ctx.report && ctx.report.key === key) return ctx.report;
  if (ctx.reportJob && ctx.reportJob.key === key) return ctx.reportJob.promise;
  const P = ctx.P;
  const promise = (async () => {
    if (!statOf(P.plan)) return { key, report: null, error: `找不到 ${relRoot(ctx, P.plan)} → 請 AI 先寫 plan.json（格式見 shared/template/USAGE.md）`, issues: { errors: [], warnings: [] } };
    const r = await runNode([BUILD, '--project', P.project, '--template', P.templateDir, '--check', '--json'], { cwd: P.root });
    const report = parseReport(r.stdout);
    const text = `${r.stdout}\n${r.stderr}`;
    if (report) return { key, report, error: null, issues: { errors: report.errors || [], warnings: report.warnings || [] } };
    // build --check --json 不管 plan.json 對不對都印 JSON；讀不到只會是 build 本身出錯（當掉、被砍）
    return {
      key, report: null, log: text.trim().slice(-4000), issues: issuesFromText(text),
      error: 'build.mjs --check --json 沒有回傳報告（檢查途中出錯）→ 段落位置暫時看不到；按「更新預覽」看完整訊息，或請 AI 跑 build',
    };
  })();
  ctx.reportJob = { key, promise };
  const res = await promise;
  if (ctx.reportJob?.promise === promise) ctx.reportJob = null;
  if (reportKey(ctx) === key) ctx.report = res;
  return res;
}

// which：'main'＝主軌（人聲軌）；'bed'＝上一次 build 混好的背景音樂 wav（057，完成影片時間）
async function getPeaks(ctx, which = 'main') {
  const bed = which === 'bed';
  const file = bed ? bedFile(ctx) : pickVideo(ctx.P);
  const rate = bed ? BED_PEAK_RATE : PEAK_RATE;
  if (!file) return { rate, peaks: [], scale: 1000, error: bed ? '背景音樂還沒做進預覽（按「更新預覽」）' : '找不到 rough.mp4' };
  const st = statOf(file);
  const meta = { src: relRoot(ctx, file), size: st.size, mtimeMs: st.mtimeMs };
  const slot = bed ? 'bedPeaks' : 'peaks', jobSlot = `${slot}Job`;
  const cacheFile = path.join(ctx.editorDir, bed ? 'bed-waveform.json' : 'waveform.json');
  if (ctx[slot] && ctx[slot].src === meta.src && ctx[slot].size === meta.size && ctx[slot].mtimeMs === meta.mtimeMs) return ctx[slot];
  const disk = readJson(cacheFile);
  if (disk && disk.src === meta.src && disk.size === meta.size && disk.mtimeMs === meta.mtimeMs && Array.isArray(disk.peaks)) return (ctx[slot] = disk);
  const jobKey = `${meta.src}:${meta.size}:${meta.mtimeMs}`;
  if (ctx[jobSlot]?.key === jobKey) return ctx[jobSlot].promise;
  const promise = computePeaks(file, { rate }).then((r) => {
    const data = { ...meta, ...r };
    try { fs.mkdirSync(ctx.editorDir, { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(data)); } catch { /* 快取寫不進去也沒關係 */ }
    ctx[slot] = data;
    return data;
  }, (e) => ({ ...meta, rate, peaks: [], scale: 1000, error: e.message }));
  ctx[jobSlot] = { key: jobKey, promise };
  const res = await promise;
  if (ctx[jobSlot]?.promise === promise) ctx[jobSlot] = null;
  return res;
}

// 057 背景音樂：plan.json 的 bed（沒寫就是工作區預設 shared/setting.json 的 music.bed）＋上一次 build 做進 index.html 的那一條
//   { music, off（這一集寫了不配）, volume（plan.json 的 bed.volume）, built: { music, volume, at, dur, url } | null }
//   built 的 volume＝做進 wav 的 bed.volume：頁面拖滑桿、軌頭數字時只補現在和它的差
const bedDefaultOf = (P) => readSettings(path.resolve(P.templateDir, '..')).data?.music?.bed ?? null;
function bedFile(ctx) {
  const b = readBedInfo(ctx.P.out), f = b && safeJoin(ctx.P.out, b.file);
  return f && statOf(f) ? f : null;
}
// 076 片尾：上一次 build 做進 index.html 的片尾配樂與片尾卡（.cache/ending.json）；檔不在了就當沒有
//   { outro: { music, at, dur, fadeIn, fadeOut, url } | null, ending: { dur, quote: [行], image } | null }（at 是完成影片秒數；url、image 是 /composition/ 底下的網址）
// 片尾金句文字動畫的工作區預設（和 build 讀同一份：lib/project.mjs；測試關掉本機設定時＝打字機）
const endingMotionDefaultOf = (P) => (process.env.AUTO_EDIT_NO_LOCAL_BRAND === '1' ? ENDING_MOTION : readEndingSetting(path.resolve(P.templateDir, '..'))?.motion ?? ENDING_MOTION);
// 126 片頭封面（影片 0:00 插在最前面的那張圖）：時間軸、快速試聽、屬性面板用
function coverInfo(ctx) {
  const c = openCover(ctx.P.project);
  return c?.file ? { url: `/cover/file/open?v=${openCoverKey(c)}`, file: path.basename(c.file) } : null;
}
function endInfo(ctx) {
  const P = ctx.P, j = readEndInfo(P.out);
  const urlOf = (rel) => {
    const f = typeof rel === 'string' && rel ? safeJoin(P.out, rel) : null, st = f && statOf(f);
    return st ? `/composition/${rel.split('/').map(encodeURIComponent).join('/')}?v=${Math.floor(st.mtimeMs).toString(36)}` : null;
  };
  const o = isObj(j?.outro) ? j.outro : null, e = isObj(j?.ending) ? j.ending : null;
  const ou = o && urlOf(o.file), eu = e && urlOf(e.image);
  return {
    layout: { image: ENDING.image, quote: ENDING.quote, motion: MOTION },   // 快速試聽的片尾卡示意照這組數字排（lib/ending.mjs）
    // 077 片尾金句的文字動畫：下拉選單的選項、工作區的預設（shared/setting.json 的 ending.motion；這一集的在 plan.json 的 ending.motion）、上一次 build 做進去的
    motions: ENDING_MOTIONS, motionDefault: endingMotionDefaultOf(P), motionBuilt: e && typeof e.motion === 'string' ? e.motion : null,
    outro: ou && isNum(o.dur) && o.dur > 0 ? { music: o.music ?? null, at: isNum(o.at) ? o.at : 0, dur: o.dur, fadeIn: isNum(o.fadeIn) ? o.fadeIn : 0, fadeOut: isNum(o.fadeOut) ? o.fadeOut : 0, url: ou } : null,
    ending: e && isNum(e.dur) && e.dur > 0 ? { dur: e.dur, quote: Array.isArray(e.quote) ? e.quote.filter((x) => typeof x === 'string') : [], image: eu } : null,
  };
}
function bedInfo(ctx, plan) {
  const P = ctx.P, b = isObj(plan) ? plan.bed : undefined;
  const music = b === undefined ? bedDefaultOf(P) : isObj(b) && typeof b.music === 'string' && b.music ? b.music : null;
  const built = readBedInfo(P.out), file = bedFile(ctx);
  return {
    music, off: b !== undefined && !music, volume: isObj(b) && isNum(b.volume) ? b.volume : 0,
    built: built && file ? { music: built.music ?? null, volume: isNum(built.volume) ? built.volume : 0, at: isNum(built.at) ? built.at : 0, dur: isNum(built.dur) ? built.dur : null,
      url: `/composition/${built.file.split('/').map(encodeURIComponent).join('/')}?v=${Math.floor(statOf(file).mtimeMs).toString(36)}` } : null,
  };
}

// 模板動畫的欄位（custom/*.fill.json）與白話名稱：屬性面板依它列文字欄位、修改單和段落清單用名稱
function customSchema(P) {
  try {
    const names = new Map(storyboardOptions(P.templateDir).scenes.flatMap((g) => g.items).map((i) => [i.id, i.label]));
    return listFillSpecs(path.join(P.templateDir, 'custom')).map((f) => ({ template: f.template, generator: f.generator || null, slots: f.slots || {}, zh: names.get(f.template) || f.template }));
  } catch { return []; }
}

// 情境與字卡動態的欄位定義（build.mjs --list --json）：屬性面板依它列文字欄位與字數上限
async function getSchema(ctx) {
  const P = ctx.P;
  const key = [BUILD, path.join(P.templateDir, 'scenes'), path.join(P.templateDir, 'fx', 'catalog.json')].map((f) => statOf(f)?.mtimeMs ?? '-').join('|');
  if (ctx.schema?.key === key) return ctx.schema;
  if (ctx.schemaJob?.key === key) return ctx.schemaJob.promise;
  const promise = runNode([BUILD, '--list', '--json', '--template', P.templateDir], { cwd: P.root }).then((r) => {
    let j = null;
    try { j = JSON.parse(r.stdout); } catch { j = null; }
    const data = j && Array.isArray(j.scenes) ? {
      key, error: null,
      scenes: j.scenes.map((x) => ({ key: x.key, no: x.no, num: x.num, dirName: x.dirName, zh: x.zh, aliases: x.aliases || [], slots: x.slots || {} })),
      fx: (j.fx || []).map((x) => ({ no: x.no, id: x.id, zh: x.zh, vars: x.vars || [] })),
      // 配樂（kind: "bgm"，例如 bgm-cylinder-five）不是音效，不列進音效清單
      sounds: Object.entries(j.sounds || {}).filter(([, v]) => v?.kind !== 'bgm').map(([k]) => k),
      // 050 可以自己選的音效（換一顆、在任意時間加一顆）：名稱照 kit/sfx.json 與 shared/sfx-local；工具自動配的秒針不能自己選。volume、peak 給快速試聽和時間軸算音量、落點
      //   065 seconds＝檔案有幾秒（時間軸照它畫方塊的長度、裁前後；自備的量過，內建的讀檔頭）
      sfx: Object.entries(j.sounds || {}).filter(([k, v]) => v?.kind !== 'bgm' && !LOCAL_ROLES[k]?.auto).map(([k, v]) => ({ name: k, zh: v.zh || k, use: v.use || '', volume: v.volume ?? 0.5, peak: v.peak || 0, seconds: v.seconds ?? wavSeconds(path.join(P.sfx, `${k}.wav`)), ...(v.local ? { local: true } : {}) })),
      custom: customSchema(P),
    } : { key, error: `讀不到 build.mjs --list --json（${(r.stderr || r.stdout).trim().slice(0, 200)}）→ 卡片文字欄位先用 plan.json 原本有的欄位`, scenes: [], fx: [], sounds: [], sfx: [], custom: customSchema(P) };
    ctx.schema = data;
    return data;
  });
  ctx.schemaJob = { key, promise };
  const res = await promise;
  if (ctx.schemaJob?.promise === promise) ctx.schemaJob = null;
  return res;
}

function readMemory(ctx) { const m = readJson(ctx.memoryFile); return isObj(m?.sfx) ? m.sfx : {}; }

// media 段素材的長度（拖曳裁剪時 in＋段長×速度不能超過它）
function mediaInfo(ctx, src) {
  if (!src) return null;
  const f = safeJoin(ctx.P.project, String(src));
  if (!f || !statOf(f)) return null;
  if (mediaKind(src) === 'image') return { dur: null, width: null, height: null };
  try { const v = probeVideo(f); return v ? { dur: v.dur, width: v.width, height: v.height, hasAudio: v.hasAudio } : null; } catch { return null; }
}

async function getThumbs(ctx, which) {
  const P = ctx.P;
  let file, name;
  if (which === 'main') { file = pickVideo(P); name = 'main'; }
  else {
    const seg = (readPlan(P.plan).data?.scenes || []).find((x) => isObj(x) && x.type === 'media' && x.id === which);
    if (!seg?.src || mediaKind(seg.src) === 'image') return { error: '沒有這支影片' };
    file = safeJoin(P.project, String(seg.src));
    name = `m-${sha(String(seg.src)).slice(0, 10)}`;
  }
  const st = file && statOf(file);
  if (!st) return { error: '找不到影片' };
  const pv = probeVideo(file), dur = pv?.dur || 0;
  const out = path.join(ctx.editorDir, 'thumbs', `${name}.jpg`);
  const metaFile = `${out}.json`;
  const sig = `${st.size}:${st.mtimeMs}`;
  const meta = readJson(metaFile);
  const ready = (m) => ({ ...m, url: `/editor-cache/thumbs/${name}.jpg?v=${sha(sig).slice(0, 8)}` });
  if (meta?.sig === sig && statOf(out)) return ready(meta);
  const job = ctx.thumbs.get(name);
  if (job?.sig === sig) return job.error ? { error: job.error } : { pending: true };
  const j = { sig, error: null };
  ctx.thumbs.set(name, j);
  makeThumbs(file, out, dur, pv?.width && pv?.height ? { width: pv.width, height: pv.height } : null).then((t) => {
    fs.writeFileSync(metaFile, JSON.stringify({ ...t, sig, dur }));
    ctx.thumbs.delete(name);
  }, (e) => { j.error = e.message; });
  return { pending: true };
}

function mediaKind(src) {
  const e = path.extname(String(src)).toLowerCase();
  return ['.jpg', '.jpeg', '.png', '.webp'].includes(e) ? 'image' : 'video';
}

// 完成影片預覽是不是最新的：plan.json、字幕（058：改字幕的字也要更新預覽才看得到）、本集風格比 index.html 新就不是；影片開頭的封面換了、拿掉了也不是（125）。
// 058 liveOnly＝跟上一次 build 比只差直接套得上的欄位（聲音、字幕樣式、重點字幕；.cache/live.json 的指紋一樣、而且聲音的差在預覽裡套得上）：
// 頁面直接改播放器，不用按「更新預覽」；sound＝那一次做進去的聲音（頁面算要補多少倍）。live.json 對不上這一份 index.html（舊版 build 沒寫、被換過）就當沒有
// 092 分章預覽：長片的完成影片預覽一次只載入一章（最多 12 分鐘，lib/incremental.mjs previewWindows），index.html 沒變就沿用上次算的
function windowsOf(ctx) {
  const f = path.join(ctx.P.out, 'index.html'), st = statOf(f);
  if (!st) return [];
  const key = `${f}:${st.size}:${Math.floor(st.mtimeMs)}`;   // 帶路徑：換專案、換檔一定重算
  if (ctx.previewWin?.key !== key) {
    let list = [];
    try { list = previewWindows(fs.readFileSync(f, 'utf8')); } catch { /* 看不懂就整支載入 */ }
    ctx.previewWin = { key, list };
  }
  return ctx.previewWin.list;
}

function builtInfo(ctx, plan) {
  const P = ctx.P, idx = statOf(path.join(P.out, 'index.html'));
  const design = statOf(path.join(P.project, 'work', 'design', 'applied.json')), srt = statOf(P.srt);
  const coverChanged = !!idx && openCoverKey(openCover(P.project)) !== readOpenInfo(P.out);
  const stale = coverChanged || !!(idx && Math.max(plan.mtime || 0, srt?.mtimeMs || 0, design?.mtimeMs || 0) > idx.mtimeMs + 1);
  const info = idx ? readJson(path.join(P.out, LIVE_INFO)) : null;
  const ok = isObj(info) && info.v === LIVE_INFO_V && info.index === Math.floor(idx.mtimeMs) && isObj(info.sound) && typeof info.fp === 'string';
  let liveOnly = false;
  if (stale && !coverChanged && ok && isObj(plan.data) && !(design && design.mtimeMs > idx.mtimeMs + 1)) {
    const text = srt ? fs.readFileSync(P.srt, 'utf8') : '';
    let look;
    try { look = lookKey({ plan: plan.data, templateDir: P.templateDir }); } catch { look = undefined; }   // kit/look.json 讀不到：照 plan.json 原樣比
    liveOnly = liveFingerprint(plan.data, text, sha, { bedDefault: bedDefaultOf(P), look }) === info.fp && liveOk(info.sound, soundOf(plan.data));
  }
  return { built: !!idx, builtMtime: idx?.mtimeMs ?? null, coverLead: idx ? builtLead(P.out) : null, stale, liveOnly, sound: ok ? info.sound : null };
}

// 講者調光＋瘦臉（contracts/look.md §7.2）
function lookState(ctx, planData) {
  const P = ctx.P, plan = isObj(planData) ? planData : {};
  try {
    const kit = readKitLook(P.templateDir);
    const L = resolveLook({ plan, templateDir: P.templateDir });
    const lines = ensureLook({ projectDir: P.project, plan, templateDir: P.templateDir, strict: false }).report;
    let baked = null;
    if (pickVideo(P) === path.join(P.out, 'assets', 'rough.mp4')) {
      const k = readJson(path.join(P.out, '.cache', 'footage-audio.json'))?.key?.look;
      baked = isObj(k) ? { color: isNum(k.color) ? k.color : 0, slim: isNum(k.slim) ? k.slim : 0, beauty: isNum(k.beauty) ? k.beauty : 0, belly: isNum(k.belly) ? k.belly : 0 } : { color: 0, slim: 0, beauty: 0, belly: 0 };
    }
    const lst = readState(P.project), sum = lst.landmarks?.summary, psum = lst.pose?.summary;
    return {
      kit: { color: kit.color, slim: kit.slim, beauty: kit.beauty, belly: kit.belly }, plan: plan.look === undefined ? null : plan.look,
      effective: { color: L.color, slim: L.slim, beauty: L.beauty, belly: L.belly, source: L.source }, baked,
      limits: { color: LOOK_LIMITS.color, slim: LOOK_LIMITS.slim, beauty: LOOK_LIMITS.beauty, belly: LOOK_LIMITS.belly, step: LOOK_LIMITS.step },
      landmarks: sum ? { ready: true, rate: sum.rate, medianFaceWidth: sum.medianFaceWidth, slimOk: sum.slimOk !== false, reason: sum.reason ?? null } : { ready: false },
      // 瘦小腹用的姿勢偵測（work/pose-landmarks.json）；why＝略過的原因（給面板直接印）
      pose: psum ? { ready: true, rate: psum.rate, usable: psum.usable, bellyOk: psum.bellyOk !== false, why: psum.bellyOk === false ? bellySkipWhy(psum) : null } : { ready: false },
      lines,
    };
  } catch (e) { return { error: e.message, limits: { color: LOOK_LIMITS.color, slim: LOOK_LIMITS.slim, beauty: LOOK_LIMITS.beauty, belly: LOOK_LIMITS.belly, step: LOOK_LIMITS.step } }; }
}

// 構圖的瘦臉進度（打開瘦臉才偵測：按「偵測臉部」→ POST /api/look/run，之後每 2 秒 GET /api/look/status）
const LOOK_PHASE = { locate: '找臉', detect: '偵測臉部', render: '套用瘦臉、美顏', preview: '畫對照圖' };
function lookRunState(ctx) {
  const P = ctx.P, st = readState(P.project), run = st.run || null, running = isRunning(st);
  const plan = readPlan(P.plan).data;
  let line = '';
  if (running) {
    const p = run.total ? Math.floor((run.done / run.total) * 100) : 0;
    line = `${LOOK_PHASE[run.phase] || run.phase} ${p}%，剩約 ${Math.ceil((run.etaSec || 0) / 60)} 分`;
  } else if (run?.phase === 'failed') line = `上次失敗：${run.error}`;
  let next = null;
  try { next = lookNextStep({ projectDir: P.project, plan: isObj(plan) ? plan : {}, templateDir: P.templateDir }).note; } catch { next = null; }
  return { running, phase: run?.phase ?? null, line, next, look: lookState(ctx, plan) };
}
async function doLookRun(ctx) {
  const P = ctx.P;
  if (isRunning(readState(P.project))) return [200, { ok: true, already: true, ...lookRunState(ctx) }];
  const plan = readPlan(P.plan).data;
  const L = resolveLook({ plan: isObj(plan) ? plan : {}, templateDir: P.templateDir });
  if (!faceOn(L)) return [400, { error: 'noslim', message: '瘦臉、美顏、瘦小腹都是關的，不用偵測 → 先打開其中一個並儲存，再按「偵測臉部」' }];
  const r = await runNode([LOOK, 'run', '--project', P.project, '--template', P.templateDir, '--background'], { cwd: P.root });
  if (r.code !== 0) return [500, { error: 'look', message: (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join('\n') || `look.mjs run 結束碼 ${r.code}` }];
  return [200, { ok: true, ...lookRunState(ctx) }];
}

// 預覽參考圖（構圖「用這一格當預覽參考圖」）：rough.mp4 的第 t 秒，照構圖框裁切、縮放到畫布、套調光
//   → shared/template/preview/speaker-local.jpg（直式 speaker-v-local.jpg）。情境庫、風格預覽頁的講者改用它（kit/style-switch.js）；不進版控、不上官網
const refFile = (ctx, format) => path.join(ctx.previewDir || path.join(ctx.P.templateDir, 'preview'), format === 'portrait' ? 'speaker-v-local.jpg' : 'speaker-local.jpg');
function refInfo(ctx, format) {
  const f = refFile(ctx, format), st = statOf(f);
  return { exists: !!st, file: relRoot(ctx, f), mtime: st?.mtimeMs ?? null };
}
async function doRefFrame(ctx, body) {
  const P = ctx.P, src = path.join(P.project, 'work', 'rough.mp4');
  if (!statOf(src)) return [404, { error: 'novideo', message: `找不到 ${relRoot(ctx, src)}` }];
  const t = Number(body?.t), color = Number(body?.color ?? 0);
  if (!(t >= 0)) return [400, { error: 'invalid', message: 't 要是 ≥ 0 的秒數' }];
  if (!(color >= 0 && color <= 1)) return [400, { error: 'invalid', message: 'color 要在 0–1' }];
  const plan = readPlan(P.plan).data, cv = canvasInfo(P.project, plan), C = CANVAS[cv.format];
  const fr = Array.isArray(body?.frame) ? body.frame : null;
  let vf;
  try {
    const info = probeVideo(src), k = (info.width || C.W) / C.W, ev = (v) => Math.round((v * k) / 2) * 2;
    vf = footageVf({ crop: fr ? { x: ev(fr[0]), y: ev(fr[1]), w: ev(fr[2]), h: ev(fr[3]) } : null, canvas: C });
    if (!vf.some((s) => s.startsWith('scale='))) vf.push(`scale=${C.W}:${C.H}:flags=lanczos`);
    if (color > 0) {
      const L = resolveLook({ plan: { look: { color, slim: 0 } }, templateDir: P.templateDir });
      vf.push(lut3dFilter(ensureBlendedLut({ projectDir: P.project, lutFile: L.lutFile, color })));
    }
  } catch (e) { return [400, { error: 'invalid', message: e.message }]; }
  const out = refFile(ctx, cv.format), tmp = `${out}.${process.pid}.tmp.jpg`;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', vf.join(','), '-q:v', '3', tmp], { encoding: 'utf8', windowsHide: true });
  if (r.error || r.status !== 0 || !statOf(tmp)) {
    try { fs.unlinkSync(tmp); } catch { /* 沒產生 */ }
    return [500, { error: 'ffmpeg', message: r.error?.code === 'ENOENT' ? '找不到 ffmpeg → 先跑 npx hyperframes doctor 安裝 ffmpeg' : (r.stderr || '').trim().split('\n').slice(-2).join('\n') || '擷取畫面失敗' }];
  }
  fs.renameSync(tmp, out);
  return [200, { ok: true, t: r3(t), ref: refInfo(ctx, cv.format) }];
}

// 版式與畫布（009 FR-120）：和 build 同一套判斷（plan.json format > 製作進度.md「版式」> 主軌寬高比）；剪輯只讀，不寫 format
// media：插入素材的可見區 [x, y, w, h]（lib/media.mjs mediaFrame 的 view；panel＝直式有講者面板），即時模擬照這個放，和完成影片一樣不壓字幕帶
//   061 錄影畫面框（frame＝lib/screen-frame.mjs 解析好的；橫式才有）：可見區換成框 WIN，另外帶 media.frame＝[x, y, w, h]、media.radius
export function canvasInfo(projectDir, plan, frame = null) {
  const r = resolveFormat({ projectDir, plan: isObj(plan) ? plan : null });
  const c = canvasOf(r.format);
  const win = r.format !== 'portrait' && frame?.win ? frame.win : null, V = win ? { contain: win, cover: win } : null;
  const media = { panel: V || mediaFrame(c, { panel: true }).view, full: V || mediaFrame(c, { panel: false }).view, side: r.format === 'portrait' ? null : { contain: SIDE.view, cover: SIDE.view }, ...(win ? { frame: win, radius: frame.radius } : {}) };
  return { format: r.format, source: r.detail, W: c.W, H: c.H, maxChars: c.caption.maxChars, captionBottom: c.caption.bottom, pip: c.pip.box, media };
}

// 構圖（停點 ②、之後在剪輯改構圖）：沒裁切的 work/rough.mp4＋qc.mjs framing 的分析（講者動作範圍、黑邊、各倍率的框、建議），照 rough.mp4 與版式快取
async function getFraming(ctx) {
  const P = ctx.P, src = path.join(P.project, 'work', 'rough.mp4'), st = statOf(src);
  if (!st) return [404, { error: 'novideo', message: `找不到 ${relRoot(ctx, src)} → 請 AI 先完成「剪乾淨」，產生 work/rough.mp4` }];
  const plan = readPlan(P.plan);
  const cv = canvasInfo(P.project, plan.data);
  const key = `${st.mtimeMs}:${st.size}:${cv.format}`;
  if (ctx.framing?.key !== key) {
    try {
      const { framingAnalysis } = await import('./qc.mjs');
      const a = framingAnalysis(P, {});
      const sug = a.cands.find((c) => Math.abs(c.zoom - a.suggestion.zoom) < 1e-6) || a.cands[0];
      ctx.framing = { key, data: { srcSize: a.srcSize, motion: a.motion, content: a.content, cands: a.cands, suggestion: { zoom: sug.zoom, frame: sug.frame, none: a.suggestion.none }, chin: a.chin, lookLine: a.look?.line ?? null } };
    } catch (e) { return [500, { error: 'framing', message: e.message }]; }
  }
  const c = canvasOf(cv.format);
  return [200, { ...ctx.framing.data, canvas: { format: cv.format, source: cv.source, W: c.W, H: c.H, caption: c.caption.box, card: c.lowerThird.rect, pip: c.pip.box, safe: c.regions.safe, headTop: c.framing.headTop, chinMax: c.framing.chinMax ?? null },
    video: { url: `/media/source.mp4?v=${Math.floor(st.mtimeMs).toString(36)}${st.size.toString(36)}` }, limits: LIMITS.frame,
    plan: { exists: plan.exists, hash: plan.hash, mtime: plan.mtime, error: plan.error, frame: Array.isArray(plan.data?.frame) ? plan.data.frame : null, speakerBox: plan.data?.speakerBox ?? null,
      // 還沒決定過構圖（分鏡之前、沒存過）：頁面先把建議的框存起來，使用者看到什麼就是什麼
      decided: Array.isArray(plan.data?.frame) || !!statOf(framingDecidedFile(ctx)) || (Array.isArray(plan.data?.scenes) && plan.data.scenes.length > 0) },
    preview: builtInfo(ctx, plan),
    look: lookRunState(ctx), ref: refInfo(ctx, cv.format),
    project: { name: projName(P.project) } }];
}

// 073 頁面的程式（editor/ 底下的 js、css、html、mjs）最後改的時間：開著的分頁比對，換了就提示重新整理
//   （作者更新剪輯台之後，舊分頁還跑舊程式：修改單存在瀏覽器、狀態不更新）
function clientRev() {
  const dir = path.join(HERE, 'editor');
  let t = 0;
  try { for (const f of fs.readdirSync(dir)) if (/\.(m?js|css|html)$/.test(f)) t = Math.max(t, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* 讀不到就不提示 */ }
  return Math.round(t);
}

async function getState(ctx) {
  const P = ctx.P;
  const plan = readPlan(P.plan);
  const vfile = pickVideo(P);
  let video = null, videoError = null;
  if (vfile) {
    try {
      const info = probeVideo(vfile);
      const st = statOf(vfile);
      video = { ...info, file: relRoot(ctx, vfile), url: `/media/rough.mp4?v=${Math.floor(st.mtimeMs).toString(36)}${st.size.toString(36)}`, preparing: jobState(P.project, 'prepare').state === 'running' };
    } catch (e) { videoError = e.message; }
  } else videoError = `找不到 ${relRoot(ctx, P.video)} → 請 AI 先完成「剪乾淨」，產生 work/rough.mp4`;
  const srt = readSrt(P.srt);
  const scenes = Array.isArray(plan.data?.scenes) ? plan.data.scenes : [];
  const media = scenes.filter((s) => isObj(s) && s.type === 'media' && s.id).map((s) => ({
    id: s.id, src: s.src ?? null, kind: mediaKind(s.src), url: s.src ? `/file/${String(s.src).split('/').map(encodeURIComponent).join('/')}` : null,
    enter: s.enter ?? null, exit: s.exit ?? null, volume: s.volume === undefined ? null : s.volume,
    in: isNum(s.in) ? s.in : 0, speed: isNum(s.speed) ? s.speed : 1, pip: s.pip !== false, fit: s.fit === 'cover' ? 'cover' : 'contain', side: !!s.side, note: s.note || '',
    info: mediaInfo(ctx, s.src),
  }));
  const rel = posix(path.relative(P.root, P.project));
  const rep = ctx.report && ctx.report.key === reportKey(ctx) ? ctx.report : null;
  const schema = ctx.schema ?? await getSchema(ctx).catch(() => null);
  return {
    app: { port: ctx.port, url: ctx.url },
    hiddenChecks: readHidden(ctx),
    project: { name: projName(P.project), dir: rel },
    commands: {
      build: `node shared/template/tools/build.mjs --project ${rel}`,
      stop: `node shared/template/tools/editor.mjs --stop --project ${rel}`,
    },
    plan: { exists: plan.exists, file: relRoot(ctx, P.plan), mtime: plan.mtime, hash: plan.hash, error: plan.error, data: plan.data },
    srt: { exists: srt.exists, file: relRoot(ctx, P.srt), mtime: srt.mtime, hash: srt.hash, eol: srt.eol },
    edit: isObj(plan.data?.edit) ? plan.data.edit : null,
    bed: bedInfo(ctx, plan.data),
    end: endInfo(ctx),
    cover: coverInfo(ctx),   // 126 片頭封面的圖（沒有＝null）
    look: lookState(ctx, plan.data),
    canvas: canvasInfo(P.project, plan.data, screenFrameOf(ctx, plan.data)),
    media, video, videoError, captions: srt.cues,
    cutpoints: readCutpoints(ctx.cutpointsFile),
    sfxMemory: readMemory(ctx),
    schema: schema ? { scenes: schema.scenes, fx: schema.fx, sounds: schema.sounds, sfx: schema.sfx || [], custom: schema.custom || [], error: schema.error } : null,
    report: rep ? { ready: true, data: rep.report, error: rep.error, issues: rep.issues, log: rep.log ?? null } : { ready: false },
    requests: requestsInfo(P.project),
    client: clientRev(),
    unsaved: readUnsaved(ctx).at(-1) ?? null,
    speaker: speakerInfo(ctx, plan.data),
    learnPage: fs.existsSync(learnFile(P.project)),   // 091 學習清單做好了：頁面給「打開學習清單」
    captionStyle: captionInfo(ctx),
    preview: { player: { available: ctx.player.available, version: ctx.player.version ?? null, reason: ctx.player.reason ?? null }, composition: '/composition/index.html', windows: windowsOf(ctx), ...builtInfo(ctx, plan) },
    build: buildBrief(ctx),
    prerender: prerenderState(ctx),
    limits: LIMITS,
    targetLufs: TARGET_LUFS,
  };
}

const reportOut = (rep) => ({ ready: true, data: rep.report, error: rep.error, issues: rep.issues, log: rep.log ?? null });

// 035 字幕樣式：以後每集的預設（shared/setting.json 的 captions；上下位置 lift 橫式、直式分開記）；這一集的在 plan.json captionStyle（/api/save）
// 測試用 ctx.speakerTemplate 指到暫存的 shared/template（和講者資料一樣），不動真的 shared/setting.json
const capTemplate = (ctx) => ctx.speakerTemplate || ctx.P.templateDir;
// 061 錄影畫面框：和 build 同一套（plan.json screenFrame → shared/setting.json 的 screenFrame；auto 照這一集的字幕樣式量）；測試不看本機設定
function screenFrameOf(ctx, plan) {
  if (!isObj(plan)) return null;
  const local = process.env.AUTO_EDIT_NO_LOCAL_BRAND === '1' && !ctx.speakerTemplate ? {} : readSettings(path.resolve(capTemplate(ctx), '..')).data;
  const format = resolveFormat({ projectDir: ctx.P.project, plan }).format;
  return frameForPlan({ plan, settings: { screenFrame: local.screenFrame ?? undefined, captions: local.captions ?? undefined }, format }).frame;
}
function captionInfo(ctx) {
  const setting = process.env.AUTO_EDIT_NO_LOCAL_BRAND === '1' && !ctx.speakerTemplate ? null : readSettings(path.resolve(capTemplate(ctx), '..')).data.captions ?? null;
  return { setting };
}
// 預設：樣式（look／font／size／weight）整組換；lift 只換這一集版式的那一個，另一個版式的留著
function doCaptionDefault(ctx, body) {
  const sharedDir = path.resolve(capTemplate(ctx), '..');
  if (body?.style === null) { writeSetting(sharedDir, 'captions', undefined); return [200, { ok: true, captionStyle: captionInfo(ctx) }]; }
  const r = sanitizeCaptionStyle(body?.style);
  if (!r.style) return [400, { error: 'badstyle', message: r.errors[0] || '要送 { "style": {…}, "format": "landscape" } 或 { "style": null }' }];
  const fmt = body?.format === 'portrait' ? 'portrait' : 'landscape';
  const cur = readSettings(sharedDir).data.captions;
  const lift = { ...(isObj(cur?.lift) ? cur.lift : {}), [fmt]: clampLift(r.style.lift, fmt) };
  const clean = Object.fromEntries(Object.entries(r.style).filter(([k, v]) => k !== 'lift' && v !== CAP_DEFAULT[k]));
  const liftSet = Object.fromEntries(Object.entries(lift).filter(([, v]) => v));
  if (Object.keys(liftSet).length) clean.lift = liftSet;
  writeSetting(sharedDir, 'captions', Object.keys(clean).length ? clean : undefined);
  return [200, { ok: true, captionStyle: captionInfo(ctx) }];
}

async function doSave(ctx, rawBody, { deferBuild = false } = {}) {
  // quick：寫完檔就回，檢查（長片要 9 秒）由頁面另外要；不帶 quick（AI、測試）照舊附上檢查結果
  // keep／saveId：剪輯台每次存檔附上「這次改了什麼」，被擋下來時替可能已經關掉的頁面留著（見 stashUnsaved）
  const { quick = false, keep = null, saveId = null, ...body } = isObj(rawBody) ? rawBody : { body: rawBody };
  const reject = (status, out, reason) => (stashUnsaved(ctx, { saveId, keep, base: body?.base }, reason) ? [status, { ...out, stashed: true }] : [status, out]);
  const P = ctx.P;
  const st = statOf(P.plan);
  // 構圖在停點 ②（分鏡表之前，還沒有 plan.json）只存 frame：先建一個只有 version（直式加 format）的 plan.json
  //   構圖每次都帶 frame（不裁切是 null），也可能一起帶講者調光、瘦臉（look）；剪輯只存 look 時沒有 frame，照舊走下面的完整存檔
  const frameOnly = isObj(body) && body.frame !== undefined && Object.keys(body).every((k) => k === 'base' || k === 'frame' || k === 'look');
  if (!st && !frameOnly) return [404, { error: 'noplan', message: `找不到 ${relRoot(ctx, P.plan)} → 請 AI 先寫 plan.json，剪輯才有地方存` }];
  const cv = canvasInfo(P.project, st ? readPlan(P.plan).data : null);
  const text = st ? fs.readFileSync(P.plan, 'utf8') : JSON.stringify({ version: 1, ...(cv.format === 'portrait' ? { format: 'portrait' } : {}) }, null, 2) + '\n';
  const base = isObj(body?.base) ? body.base : {};
  const hash = st ? sha(text) : null;
  // 同一筆存檔送了兩次（關頁時瀏覽器先把第一次算失敗、頁面又補送一次；或一時連不到後重送）：第一次已經存好了，不是別人改的
  const sig = frameOnly ? null : sha(JSON.stringify([base.hash ?? null, base.srtHash ?? null, body.edit ?? null, body.segments ?? null, body.srt ?? null, body.look ?? null, body.theme ?? null, body.captionMarks ?? null, body.bed ?? null, body.ending ?? null]));
  const duplicate = () => !!sig && !!st && (ctx.recentSaves || []).includes(sig);
  const planConflict = (h, m) => (!st ? base.hash != null : base.hash != null ? base.hash !== h : base.mtime == null || base.mtime !== m);
  if (planConflict(hash, st?.mtimeMs) && duplicate()) return [200, savedNow(ctx)];
  if (planConflict(hash, st?.mtimeMs)) {
    return reject(409, { error: 'conflict', file: 'plan', mtime: st?.mtimeMs ?? null, hash,
      message: 'plan.json 在你打開剪輯之後被改過（通常是 AI 剛改了它）。為了不蓋掉那些修改，這次 plan.json 和字幕都沒有存 → 按「重新載入」拿最新的 plan.json，再存一次' }, 'conflict');
  }
  const srt = readSrt(P.srt);
  const wantSrt = Array.isArray(body?.srt?.ops) && body.srt.ops.length > 0;
  const srtConflict = (h) => ('srtHash' in base || wantSrt) && (base.srtHash ?? null) !== (h ?? null);
  if (srtConflict(srt.hash) && duplicate()) return [200, savedNow(ctx)];
  if (srtConflict(srt.hash)) {
    return reject(409, { error: 'conflict', file: 'srt', hash: srt.hash,
      message: 'work/rough.srt（字幕）在你打開剪輯之後被改過（通常是 AI 剛改了字幕）。為了不蓋掉那些修改，這次 plan.json 和字幕都沒有存 → 按「重新載入」拿最新的字幕，再存一次（還沒存的字幕修改要重做）' }, 'conflict');
  }
  let videoDur = null;
  try { const v = pickVideo(P); if (v) videoDur = probeVideo(v)?.dur ?? null; } catch { videoDur = null; }
  const schema = await getSchema(ctx).catch(() => null);
  const memory = readMemory(ctx);
  const durCache = new Map();
  const mediaDur = (src) => { if (!durCache.has(src)) durCache.set(src, mediaInfo(ctx, src)?.dur ?? null); return durCache.get(src); };
  // 構圖連續存：plan.json 從上一次構圖存檔之後沒被別人動過，就還是這一輪調框。換算一律從這一輪開始時的 speakerBox、pipCrop 算
  let frameOrigin = null;
  if (frameOnly && st) {
    if (ctx.frameSession?.hash === hash) frameOrigin = ctx.frameSession.origin;
    else { const d0 = readPlan(P.plan).data; frameOrigin = isObj(d0) ? { frame: d0.frame ?? null, speakerBox: d0.speakerBox ?? null, pipCrop: d0.pipCrop ?? null } : null; }
  }
  // 115：上一次存檔收尾換掉的 #N@詞（剪下、貼上分在兩次自動存檔）。plan.json 還是那次寫的內容才帶（AI 改過、復原過就不算）
  const kwPending = ctx.kwPending && ctx.kwPending.hash === hash ? ctx.kwPending.entries : null;
  const r = applySave(text, body, { videoDur, srtText: srt.text, mediaDur, schema, memory, canvas: cv, frameOrigin, bedDefault: bedDefaultOf(P), endingMotionDefault: endingMotionDefaultOf(P), kwPending });
  if (r.errors.length) return reject(400, { error: 'invalid', errors: r.errors, message: r.errors.join('\n') }, 'invalid');
  // plan.json 與 rough.srt 一起寫：兩個都先寫暫存檔；rename 之前再比對一次，任一個被改過就兩個都不寫
  const writes = [];
  if (r.text != null) writes.push([P.plan, r.text]);
  if (!st && r.text != null) fs.mkdirSync(path.dirname(P.plan), { recursive: true });
  if (r.srtText != null) writes.push([P.srt, r.srtText]);
  const tmps = [];
  try {
    for (const [f, t] of writes) { const tmp = `${f}.editor-${process.pid}.tmp`; fs.writeFileSync(tmp, t); tmps.push([tmp, f]); }
    const st2 = statOf(P.plan), now = st2 ? fs.readFileSync(P.plan, 'utf8') : null, srt2 = readSrt(P.srt);
    if ((now == null ? null : sha(now)) !== hash || (srt2.hash ?? null) !== (srt.hash ?? null)) {
      for (const [tmp] of tmps) try { fs.unlinkSync(tmp); } catch { /* 已經不在 */ }
      return reject(409, { error: 'conflict', file: (now == null ? null : sha(now)) !== hash ? 'plan' : 'srt', mtime: st2?.mtimeMs, message: '存檔的同時 plan.json 或字幕被改過了，這次兩個都沒有存 → 按「重新載入」再存一次' }, 'conflict');
    }
    for (const [tmp, f] of tmps) fs.renameSync(tmp, f);
  } catch (e) {
    for (const [tmp] of tmps) try { fs.unlinkSync(tmp); } catch { /* 已經不在 */ }
    throw e;
  }
  // B6：拆句、併句這類結構改動，拍點正本在 work/designs/<段>.md 的段（內容設計段、手改的模板段），鏡位腳本「講到」和動畫檔的 P.at 跟著換句號（各自先備份 .align-*）
  let scriptChanges = [];
  if (wantSrt && r.srtText != null) {
    try { scriptChanges = remapScriptsAfterSave(P, { planBefore: text, srtTextBefore: srt.text, ops: body.srt.ops, videoDur }).changes || []; } catch (e) { console.error(`⚠ 鏡位腳本、動畫檔的句號沒有跟著換（${e.message}）→ 跑 build.mjs --project ${posix(path.relative(P.root, P.project))} --review 看哪幾段要改`); }
  }
  if (JSON.stringify(r.memory || {}) !== JSON.stringify(memory)) {
    try { fs.mkdirSync(ctx.editorDir, { recursive: true }); fs.writeFileSync(ctx.memoryFile, JSON.stringify({ sfx: r.memory || {} }, null, 2) + '\n'); } catch { /* 記不住只影響「還原音效」 */ }
  }
  const nst = statOf(P.plan), nsrt = readSrt(P.srt);
  // 自動存檔之後還要能復原：存檔前後的檔案都記著（/api/restore）
  if (st) rememberVersion(ctx, hash, srt.hash, text, srt.text);
  if (nst) {
    const after = fs.readFileSync(P.plan, 'utf8');
    rememberVersion(ctx, sha(after), nsrt.hash, after, nsrt.text);
    ctx.kwPending = r.kwPending?.length ? { hash: sha(after), entries: r.kwPending } : null;
    // 074：這次存檔順便改了鏡位腳本、動畫檔的句號：記下來，復原／重做回到這兩個版本時跟著換回去
    if (scriptChanges.length && st) rememberScriptStep(ctx, versionKey(hash, srt.hash), versionKey(sha(after), nsrt.hash), scriptChanges);
  }
  if (frameOnly) {
    const hash = nst ? sha(fs.readFileSync(P.plan, 'utf8')) : null;
    if (frameOrigin) ctx.frameSession = { hash, origin: frameOrigin };
    // 使用者決定過構圖了（包括選「原畫面」）：之後打開頁面不再套建議的框
    try { fs.mkdirSync(ctx.editorDir, { recursive: true }); fs.writeFileSync(framingDecidedFile(ctx), `${Date.now()}\n`); } catch { /* 記不住只影響下次打開時的預設框 */ }
    if (r.text != null) {
      // running 照實寫：更新預覽跑到一半又存了一次框，頁面要繼續等，不能當成結束了
      ctx.framingUpdate = { hash, running: !!ctx.framingJob, ok: null, message: null, finishedAt: null };
      // 構圖頁自動存檔不帶起更新（deferBuild）：底片重新編碼很久，等使用者按「更新預覽」。AI 或沒帶 update:false 的呼叫照舊自動更新
      if (!deferBuild && builtInfo(ctx, readPlan(P.plan)).built) requestFramingBuild(ctx);
    }
    return [200, { ok: true, wrote: { plan: r.text != null, srt: false }, notes: r.notes || [], plan: { exists: !!nst, mtime: nst?.mtimeMs ?? null, hash, frame: Array.isArray(r.plan.frame) ? r.plan.frame : null, speakerBox: r.plan.speakerBox ?? null }, look: lookRunState(ctx), framingUpdate: ctx.framingUpdate }];
  }
  if (sig) ctx.recentSaves = [...(ctx.recentSaves || []).filter((x) => x !== sig), sig].slice(-8);
  const rep = quick ? null : await getReport(ctx, { fresh: true });
  return [200, { ok: true, look: lookState(ctx, r.plan), wrote: { plan: r.text != null, srt: r.srtText != null }, plan: { mtime: nst.mtimeMs, hash: sha(fs.readFileSync(P.plan, 'utf8')), data: r.plan },
    srt: { mtime: nsrt.mtime, hash: nsrt.hash, eol: nsrt.eol }, captions: nsrt.cues, notes: r.notes || [], edit: r.edit ?? r.plan.edit ?? null, anchors: r.anchors || [], sfxMemory: r.memory || {},
    preview: builtInfo(ctx, readPlan(P.plan)),   // 058：存完馬上知道是不是只差直接套得上的欄位（不用等下一次輪詢，按鈕才不會閃一下）
    ...(rep ? { report: reportOut(rep) } : {}) }];
}

// 重送的那一筆：照現在的檔案回「存好了」（和一般存檔回的一樣，頁面拿來當新的基準）
function savedNow(ctx) {
  const P = ctx.P, text = fs.readFileSync(P.plan, 'utf8'), nst = statOf(P.plan), nsrt = readSrt(P.srt);
  let plan;
  try { plan = JSON.parse(text); } catch { plan = readPlan(P.plan).data; }
  return { ok: true, duplicate: true, look: lookState(ctx, plan), wrote: { plan: false, srt: false }, plan: { mtime: nst.mtimeMs, hash: sha(text), data: plan },
    srt: { mtime: nsrt.mtime, hash: nsrt.hash, eol: nsrt.eol }, captions: nsrt.cues, notes: [], edit: plan.edit ?? null, anchors: [], sfxMemory: readMemory(ctx), preview: builtInfo(ctx, readPlan(P.plan)) };
}

// 關頁時正在存的那一筆被擋下來（檔案剛好被 AI 或構圖頁改過、正在輸出、內容有錯）：頁面可能已經不在了，
// 替它留著（work/hyperframes/.editor/unsaved.json，最多 5 筆），下次打開剪輯台問要不要套回去。頁面還開著的會馬上叫我們丟掉
const UNSAVED_MAX = 5;
const unsavedFile = (ctx) => path.join(ctx.editorDir, 'unsaved.json');
export function readUnsaved(ctx) {
  const j = readJson(unsavedFile(ctx));
  return Array.isArray(j?.items) ? j.items.filter((x) => isObj(x) && typeof x.id === 'string' && isObj(x.keep)) : [];
}
function writeUnsaved(ctx, items) {
  try {
    if (!items.length) { fs.rmSync(unsavedFile(ctx), { force: true }); return; }
    fs.mkdirSync(ctx.editorDir, { recursive: true });
    const tmp = `${unsavedFile(ctx)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2) + '\n');
    fs.renameSync(tmp, unsavedFile(ctx));
  } catch { /* 留不住只影響「關頁的同時被擋下來」這種少見情況 */ }
}
function stashUnsaved(ctx, { saveId, keep, base } = {}, reason) {
  if (!isObj(keep) || typeof saveId !== 'string' || !/^[\w.-]{1,80}$/.test(saveId)) return false;
  if (JSON.stringify(keep).length > 2 * 1024 * 1024) return false;
  const items = readUnsaved(ctx).filter((x) => x.id !== saveId);
  items.push({ id: saveId, at: Date.now(), reason, base: isObj(base) ? base : null, keep });
  writeUnsaved(ctx, items.slice(-UNSAVED_MAX));
  return true;
}
function clearUnsaved(ctx, id) {
  const items = readUnsaved(ctx), rest = items.filter((x) => x.id !== id);
  if (rest.length !== items.length) writeUnsaved(ctx, rest);
}

// 這個 session 存過的檔案版本（plan.json＋rough.srt）：復原、重做要回到某一次存檔前的樣子時用。只在記憶體，服務重開就沒了
const VERSION_BYTES = 80 * 1024 * 1024;
const versionKey = (planHash, srtHash) => `${planHash}|${srtHash ?? ''}`;
function rememberVersion(ctx, planHash, srtHash, plan, srt) {
  const key = versionKey(planHash, srtHash), V = (ctx.versions ??= new Map());
  V.delete(key);
  V.set(key, { plan, srt: srt ?? null });
  let total = 0;
  for (const v of V.values()) total += v.plan.length + (v.srt?.length || 0);
  for (const [k, v] of V) {
    if (total <= VERSION_BYTES || V.size <= 2) break;
    total -= v.plan.length + (v.srt?.length || 0);
    V.delete(k);
  }
}
// 074：存檔時順便重對過句號的鏡位腳本、動畫檔（work/designs/<段>.md、x-design-*.html）。plan.json、rough.srt 復原時，這些檔也要跟著回去，
// 不然「分割 → 復原 → 再分割」動畫檔的句號會多加一次。一步＝{ from, to, files: [{ file, before, after }] }（from／to 是 versionKey）
const SCRIPT_STEPS_MAX = 200;
function rememberScriptStep(ctx, from, to, files) {
  if (from === to) return;
  const S = (ctx.scriptSteps ??= []);
  S.push({ from, to, files: files.map(({ file, before, after }) => ({ file, before, after })) });
  if (S.length > SCRIPT_STEPS_MAX) S.splice(0, S.length - SCRIPT_STEPS_MAX);
}
// 從 cur 到 target 要經過哪幾步（往回走用 before、往前走用 after）；找不到回 []
function scriptPath(ctx, cur, target) {
  const S = ctx.scriptSteps || [];
  if (!S.length || cur === target) return [];
  const prev = new Map([[cur, null]]), queue = [cur];
  while (queue.length) {
    const k = queue.shift();
    if (k === target) break;
    for (const s of S) {
      for (const [a, b, back] of [[s.from, s.to, false], [s.to, s.from, true]]) {
        if (a !== k || prev.has(b)) continue;
        prev.set(b, { from: k, step: s, back });
        queue.push(b);
      }
    }
  }
  if (!prev.has(target)) return [];
  const path = [];
  for (let k = target; prev.get(k); k = prev.get(k).from) path.unshift(prev.get(k));
  return path;
}
// 照 scriptPath 換檔：檔案現在的內容要和那一步預期的一樣才換（AI 或別人之後又改過就不動，回報出來）
function restoreScripts(ctx, cur, target) {
  const restored = [], skipped = [];
  for (const { step, back } of scriptPath(ctx, cur, target)) {
    for (const f of step.files) {
      const want = back ? f.after : f.before, put = back ? f.before : f.after;
      let now = null;
      try { now = fs.readFileSync(f.file, 'utf8'); } catch { now = null; }
      const rel = posix(path.relative(ctx.P.project, f.file));
      if (now !== want) { if (!skipped.includes(rel)) skipped.push(rel); continue; }
      try { writeAtomicFile(f.file, put); if (!restored.includes(rel)) restored.push(rel); } catch { if (!skipped.includes(rel)) skipped.push(rel); }
    }
  }
  if (skipped.length) console.error(`⚠ 復原時這些檔的句號沒有跟著換回去（存檔之後被改過）：${skipped.join('、')} → 跑 build.mjs --project ${posix(path.relative(ctx.P.root, ctx.P.project))} --check 看哪幾段要改`);
  return { restored, skipped };
}
function writeAtomicFile(file, text) {
  const tmp = `${file}.editor-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// 把檔案換回存過的版本：現在的檔案要和頁面認知的一樣（base），不然就是有人（AI）改過，不能蓋掉
export function doRestore(ctx, body) {
  const P = ctx.P, base = isObj(body?.base) ? body.base : {}, to = isObj(body?.to) ? body.to : {};
  const st = statOf(P.plan);
  if (!st) return [404, { error: 'noplan', message: '找不到 plan.json' }];
  const text = fs.readFileSync(P.plan, 'utf8'), hash = sha(text), srt = readSrt(P.srt);
  if (base.hash !== hash || (base.srtHash ?? null) !== (srt.hash ?? null)) return [409, { error: 'conflict', file: base.hash !== hash ? 'plan' : 'srt', message: '檔案剛被改過（通常是 AI），這一步不能復原了' }];
  const v = ctx.versions?.get(versionKey(to.hash, to.srtHash));
  if (!v) return [410, { error: 'gone', message: '更早的步驟回不去了（剪輯台重開過，或改動太多）' }];
  rememberVersion(ctx, hash, srt.hash, text, srt.text);
  const writes = [[P.plan, v.plan], ...(v.srt != null && v.srt !== srt.text ? [[P.srt, v.srt]] : [])];
  const tmps = [];
  try {
    for (const [f, t] of writes) { const tmp = `${f}.editor-${process.pid}.tmp`; fs.writeFileSync(tmp, t); tmps.push([tmp, f]); }
    // 換檔之前再比對一次：寫暫存檔的這一下 AI 剛好改了檔案，就不能蓋掉（和存檔一樣）
    const now = statOf(P.plan) ? fs.readFileSync(P.plan, 'utf8') : null, srt2 = readSrt(P.srt);
    if ((now == null ? null : sha(now)) !== hash || (srt2.hash ?? null) !== (srt.hash ?? null)) {
      for (const [tmp] of tmps) try { fs.unlinkSync(tmp); } catch { /* 已經不在 */ }
      return [409, { error: 'conflict', file: (now == null ? null : sha(now)) !== hash ? 'plan' : 'srt', message: '檔案剛被改過（通常是 AI），這一步不能復原了' }];
    }
    for (const [tmp, f] of tmps) fs.renameSync(tmp, f);
  } catch (e) {
    for (const [tmp] of tmps) try { fs.unlinkSync(tmp); } catch { /* 已經不在 */ }
    throw e;
  }
  const scripts = restoreScripts(ctx, versionKey(hash, srt.hash), versionKey(to.hash, to.srtHash));   // 074
  ctx.report = null;
  const nst = statOf(P.plan), nsrt = readSrt(P.srt);
  let plan;
  try { plan = JSON.parse(v.plan); } catch { plan = readPlan(P.plan).data; }
  return [200, { ok: true, look: lookState(ctx, plan), plan: { mtime: nst.mtimeMs, hash: sha(v.plan), data: plan }, srt: { mtime: nsrt.mtime, hash: nsrt.hash, eol: nsrt.eol }, captions: nsrt.cues, edit: plan.edit ?? null, sfxMemory: readMemory(ctx),
    scripts, preview: builtInfo(ctx, readPlan(P.plan)) }];
}

async function doLoudness(ctx, body) {
  const file = pickVideo(ctx.P);
  if (!file) return [404, { error: 'novideo', message: '找不到 rough.mp4' }];
  const cuts = Array.isArray(body?.cuts) ? body.cuts.filter((c) => Array.isArray(c) && c.length === 2 && isNum(c[0]) && isNum(c[1])) : [];
  const st = statOf(file);
  const key = `${st.size}:${st.mtimeMs}:${JSON.stringify(cuts)}`;
  if (!ctx.loud.has(key)) ctx.loud.set(key, measureLoudness(file, cuts));
  try {
    const m = await ctx.loud.get(key);
    const gain = Math.round((TARGET_LUFS - m.integrated) * 10) / 10;
    return [200, { ok: true, ...m, target: TARGET_LUFS, suggest: Math.max(LIMITS.volume[0], Math.min(LIMITS.volume[1], gain)), raw: gain }];
  } catch (e) {
    ctx.loud.delete(key);
    return [500, { error: 'loudness', message: e.message }];
  }
}

// 改字後要量版面的段：plan.json 裡還在的、最多 12 段。字卡動態是刻意飛出畫面、裁一半、縮成小字的特效（版面由模板的 FXKit.fitSize 保證）、
// 插入素材不是版面：和 audit 的 pickItems 一樣不量（以前改了數字卡的字會量出「文字被 .fx-29-win 裁掉」這類誤判：滾輪本來就只露一格）
export function auditTargets(plan, ids) {
  const segs = (isObj(plan) && Array.isArray(plan.scenes) ? plan.scenes : []).filter(isObj);
  const ok = new Set(segs.filter((x) => !['fx', 'media'].includes(x.type)).map((x) => String(x.id)));
  return [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((x) => ok.has(x)).slice(0, 12);
}

// 檢查分頁「判斷錯了，隱藏」：作者藏起來的那幾則（editor/issues.mjs 的 hideKey）。只影響剪輯台顯示，不改檢查本身
const HIDDEN_MAX = 300;
export function readHidden(ctx) {
  const d = readJson(ctx.hiddenFile);
  return Array.isArray(d?.keys) ? d.keys.filter((k) => typeof k === 'string').slice(0, HIDDEN_MAX) : [];
}
export function saveHidden(ctx, body) {
  if (!Array.isArray(body?.keys) || !body.keys.every((k) => typeof k === 'string' && k.length <= 300)) return [400, { message: 'keys 要是字串陣列' }];
  const keys = [...new Set(body.keys)].slice(0, HIDDEN_MAX);
  fs.mkdirSync(path.dirname(ctx.hiddenFile), { recursive: true });
  fs.writeFileSync(ctx.hiddenFile, JSON.stringify({ keys, updatedAt: new Date().toISOString() }, null, 2) + '\n');
  return [200, { keys }];
}

// 剪輯改了卡片文字的段：build 成功後跑 audit --only 量版面，✖／⚠ 併進 issues（剪輯檢查清單標紅）
export function auditIssues(json) {
  const errors = [], warnings = [];
  let r;
  try { r = JSON.parse(json); } catch { return { errors: ['版面檢查（audit）沒有產出結果 → 請 AI 跑 audit.mjs --only 看原因'], warnings }; }
  for (const e of r.errors || []) errors.push(`版面檢查：${e}`);
  for (const w of r.warnings || []) warnings.push(`版面檢查：${w}`);
  for (const f of r.findings || []) (f.level === 'error' ? errors : warnings).push(`[${f.id}] 版面：${f.msg}${f.fix ? ` → ${f.fix}` : ''}`);
  return { errors, warnings };
}

// 同時有手動產生或連續存構圖時排隊，最後一定用最新設定再產生一次。
function requestFramingBuild(ctx) {
  ctx.framingPending = true;
  ctx.framingUpdate.running = true;
  if (ctx.framingJob) return;
  ctx.framingJob = (async () => {
    while (ctx.framingPending) {
      while (ctx.build.running) await sleep(250);
      ctx.framingPending = false;
      const [, result] = await doBuild(ctx);
      Object.assign(ctx.framingUpdate, { ok: result.ok, message: result.ok ? null : result.message || '預覽更新失敗，請在剪輯台按「更新預覽」查看訊息', finishedAt: Date.now() });
    }
  })().catch((e) => {
    Object.assign(ctx.build, { running: false, ok: false, finishedAt: Date.now() });
    Object.assign(ctx.framingUpdate, { ok: false, message: e.message, finishedAt: Date.now() });
  }).finally(() => {
    ctx.framingUpdate.running = false;
    ctx.framingJob = null;
  });
}

// 給頁面看的重新產生狀態：現在在做哪一步（白話）、已經多久、上次重新處理底片花多久（這台電腦、這支影片的實際值，沒有就不寫）
// 比對的是 build 的進度行（「重新編碼底片…」「量人聲響度…」），不是六行摘要（摘要只認 lib/build-summary.mjs）
const BUILD_PHASES = [[/偵測臉部|套用瘦臉|look\.mjs/, '偵測臉部、套用瘦臉'], [/重新編碼底片|量人聲響度/, '重新處理影片底片']];
const buildTimesFile = (ctx) => path.join(ctx.editorDir, 'build-times.json');
const framingDecidedFile = (ctx) => path.join(ctx.editorDir, 'framing-decided');
function buildBrief(ctx) {
  const b = ctx.build, log = String(b.log || '');
  // 從最後一行往回找：現在做到的那一步
  const phase = b.running ? (log.split('\n').reverse().map((l) => BUILD_PHASES.find(([re]) => re.test(l))?.[1]).find(Boolean) || '產生預覽') : null;
  return { running: !!b.running, seconds: b.startedAt ? r3(((b.finishedAt || Date.now()) - b.startedAt) / 1000) : 0, phase, slowSeconds: readJson(buildTimesFile(ctx))?.encodeSeconds ?? null };
}
function rememberBuildTime(ctx) {
  const b = ctx.build;
  if (!b.ok || !/重新編碼底片/.test(String(b.log || ''))) return;
  try { fs.writeFileSync(buildTimesFile(ctx), `${JSON.stringify({ encodeSeconds: Math.round((b.finishedAt - b.startedAt) / 1000) })}\n`); } catch { /* 只是給下次估時間用 */ }
}

// look.mjs run、build.mjs 在等自己的背景工作時回 75（前景最多等約 9 分鐘）：再跑同一條會接著等，不是失敗。
// 用 lib/job.mjs 的 runToolUntilDone 反覆跑到不是 75（有總上限，背景工作卡住不會永遠等）；輸出照樣接進重新產生的 log
async function untilDone(ctx, file, args) {
  const r = await runToolUntilDone(file, args, {
    cwd: ctx.P.root,
    run: (_node, a, o) => runNode(a, o),   // 沿用 runNode：關掉顏色碼，log 才解析得出 ✖／⚠
    onData: (s) => { ctx.build.log += s; },
    onWait: ({ sec }) => { ctx.build.log += `（${path.basename(file)} 還在跑，已經等了 ${Math.max(1, Math.round(sec / 60))} 分鐘，接著等）\n`; },
  });
  if (r.timedOut) ctx.build.log += `⚠ ${path.basename(file)} 等到上限還沒跑完 → 在對話跟 AI 說，請它跑 node shared/template/tools/${path.basename(file)} 看卡在哪\n`;
  return r;
}

async function doBuild(ctx, body = {}) {
  if (ctx.build.running) return [409, { error: 'busy', message: '已經在更新預覽了，等它跑完' }];
  const P = ctx.P;
  const auditIds = auditTargets(readPlan(P.plan).data, body?.audit);
  ctx.build = { running: true, log: '', code: null, ok: null, startedAt: Date.now(), finishedAt: null };
  // 瘦臉底片過期而且能跑：先跑 look.mjs run（偵測臉部＋套用瘦臉），成功才 build（contracts/cli-006.md §6）
  const planData = readPlan(P.plan).data;
  if (lookNeedsRun({ projectDir: P.project, plan: isObj(planData) ? planData : {}, templateDir: P.templateDir })) {
    ctx.build.log += '講者瘦臉：先偵測臉部、套用瘦臉（look.mjs run）…\n';
    const lr = await untilDone(ctx, LOOK, ['run', '--project', P.project, '--template', P.templateDir]);
    if (lr.code !== 0) {
      Object.assign(ctx.build, { running: false, code: lr.code, ok: false, finishedAt: Date.now() });
      return [200, { ok: false, code: lr.code, log: ctx.build.log, issues: issuesFromText(ctx.build.log), seconds: r3((ctx.build.finishedAt - ctx.build.startedAt) / 1000) }];
    }
  }
  const r = await untilDone(ctx, BUILD, ['--project', P.project, '--template', P.templateDir]);   // 底片還在編碼：接著等
  const issues = issuesFromText(ctx.build.log);
  let audit = null;
  if (r.code === 0 && auditIds.length) {
    ctx.build.log += `\n量版面（audit --only ${auditIds.join(',')}）…\n`;
    const a = await runNode([AUDIT, '--project', P.project, '--only', auditIds.join(','), '--json'], { cwd: P.root });
    audit = { ids: auditIds, ...auditIssues(a.stdout) };
    ctx.build.log += audit.errors.length || audit.warnings.length ? [...audit.errors.map((x) => `✖ ${x}`), ...audit.warnings.map((x) => `⚠ ${x}`)].join('\n') + '\n' : `✓ ${auditIds.join('、')} 版面沒有問題\n`;
    issues.errors.push(...audit.errors); issues.warnings.push(...audit.warnings);
  }
  Object.assign(ctx.build, { running: false, code: r.code, ok: r.code === 0, finishedAt: Date.now() });
  rememberBuildTime(ctx);
  ctx.report = null;
  ctx.player = preparePlayer(ctx);
  return [200, { ok: ctx.build.ok, code: r.code, log: ctx.build.log, issues, audit, seconds: r3((ctx.build.finishedAt - ctx.build.startedAt) / 1000) }];
}

function hostOk(ctx, req) {
  const h = String(req.headers.host || '');
  return h === `127.0.0.1:${ctx.port}` || h === `localhost:${ctx.port}`;
}
function postOk(ctx, req) {
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('application/json')) return false;
  const o = req.headers.origin;
  return !o || o === `http://127.0.0.1:${ctx.port}` || o === `http://localhost:${ctx.port}`;
}

async function handle(ctx, req, res) {
  if (!hostOk(ctx, req)) return sendText(res, 403, '剪輯只接受 127.0.0.1 的連線');
  const u = new URL(req.url, 'http://127.0.0.1');
  let p;
  try { p = decodeURIComponent(u.pathname); } catch { return sendText(res, 400, '網址格式不對'); }
  const P = ctx.P;
  const isGet = req.method === 'GET' || req.method === 'HEAD';

  if (req.method === 'POST') {
    if (!postOk(ctx, req)) return sendJson(res, 403, { error: 'forbidden', message: '只接受剪輯頁面送來的 JSON' });
    let body;
    try { body = await readBody(req, p === '/api/design/upload' || p === '/api/cover/open' ? 18 * 1024 * 1024 : p === '/api/retake/take' ? 32 * 1024 * 1024 : 4 * 1024 * 1024); } catch (e) { return sendJson(res, e.status || 400, { error: 'badbody', message: e.message }); }
    if (p.startsWith('/api/design/')) {
      try {
        if (p === '/api/design/request/status') return sendJson(res, 200, setDesignRequestStatus(ctx, body));
        const result = p === '/api/design/color' ? setDesignColor(ctx, body) : p === '/api/design/upload' ? await uploadDesign(ctx, body) : p === '/api/design/request' ? prepareDesignRequest(ctx, body) : p === '/api/design/import' ? await importDesignCandidate(ctx, body) : p === '/api/design/original' ? restoreOriginalBackground(ctx, body) : p === '/api/design/discard' ? discardDesign(ctx) : p === '/api/design/reference/remove' ? removeReference(ctx) : null;
        return result ? sendJson(res, 200, result) : sendJson(res, 404, { message: '找不到這個操作' });
      } catch (e) { return sendJson(res, e.status || 400, { message: e.message }); }
    }
    // 093 補錄台
    if (p.startsWith('/api/retake/')) {
      try {
        if (p === '/api/retake/take') return sendJson(res, 200, await retakeTake(ctx, body));
        if (p === '/api/retake/take/mode') return sendJson(res, 200, await retakeTakeMode(ctx, body));
        if (p === '/api/retake/apply') {
          if (exportBusy(ctx)) return sendJson(res, 409, { message: '正在輸出完成影片，等它跑完再套用補錄' });
          return sendJson(res, 200, retakeApply(ctx, { built: builtInfo(ctx, readPlan(P.plan)).built, build: () => doBuild(ctx) }));
        }
        if (p === '/api/retake/undo') return sendJson(res, 200, retakeUndo(ctx, { built: builtInfo(ctx, readPlan(P.plan)).built, build: () => doBuild(ctx) }));
        const result = p === '/api/retake/decide' ? retakeDecide(ctx, body) : p === '/api/retake/take/delete' ? retakeDeleteTake(ctx, body) : p === '/api/retake/manual' ? retakeManual(ctx, body) : p === '/api/retake/shrink' ? retakeShrink(ctx, body) : p === '/api/retake/revert' ? retakeRevert(ctx, body, { built: builtInfo(ctx, readPlan(P.plan)).built, build: () => doBuild(ctx) }) : p === '/api/retake/mark' ? retakeMark(ctx, body) : p === '/api/retake/subtitle' ? retakeSubtitle(ctx, body) : p === '/api/retake/mark-cue' ? retakeMarkCue(ctx, body) : null;
        return result ? sendJson(res, 200, result) : sendJson(res, 404, { message: '找不到這個操作' });
      } catch (e) { return sendJson(res, e.status || 400, { message: e.message }); }
    }
    if (p.startsWith('/api/cover/')) {
      try {
        const result = p === '/api/cover/request' ? prepareCoverRequest(ctx, body) : p === '/api/cover/options' ? setCoverOptions(ctx, body) : p === '/api/cover/edit' ? editCover(ctx, body) : p === '/api/cover/pick' ? pickCoverChoice(ctx, body) : p === '/api/cover/open' ? uploadOpenCover(ctx, body) : p === '/api/cover/open/picked' ? usePickedCover(ctx, body) : p === '/api/cover/open/remove' ? removeOpenCover(ctx) : null;
        return result ? sendJson(res, 200, result) : sendJson(res, 404, { message: '找不到這個操作' });
      } catch (e) { return sendJson(res, e.status || 400, { message: e.message }); }
    }
    if (exportBusy(ctx) && ['/api/save', '/api/restore', '/api/build', '/api/framing/save', '/api/framing/update'].includes(p)) {
      const out = { error: 'exporting', message: '正在輸出完成影片，等它跑完再存檔或更新預覽（也可以先取消輸出）' };
      if (p === '/api/save' && isObj(body) && stashUnsaved(ctx, body, 'exporting')) out.stashed = true;
      return sendJson(res, 409, out);
    }
    if (p === '/api/unsaved') {
      if (typeof body?.clear === 'string') clearUnsaved(ctx, body.clear);
      return sendJson(res, 200, { ok: true, unsaved: readUnsaved(ctx).at(-1) ?? null });
    }
    if (p === '/api/framing/save') {
      const { designId, update = true, ...frameBody } = body;
      if (designId && (ctx.designBusy || designState(ctx).draft?.id !== designId)) return sendJson(res, 409, { error: 'designbusy', message: '背景正在更新，請等預覽完成後再存。' });
      const [status, result] = await doSave(ctx, frameBody, { deferBuild: !!designId || !update });
      if (status === 200 && designId) {
        result.design = applyDesign(ctx, designId);
        ctx.framingUpdate = { hash: result.plan.hash, running: !!ctx.framingJob, ok: null, message: null, finishedAt: null };
        if (update && builtInfo(ctx, readPlan(P.plan)).built) requestFramingBuild(ctx);
        result.framingUpdate = ctx.framingUpdate;
      }
      if (status === 200) result.preview = builtInfo(ctx, readPlan(P.plan));
      return sendJson(res, status, result);
    }
    // 構圖頁的「更新預覽」：自動存檔不會帶起更新，要使用者按了才跑（底片重新編碼很久）
    if (p === '/api/framing/update') {
      const plan = readPlan(P.plan);
      if (!builtInfo(ctx, plan).built) return sendJson(res, 409, { message: '還沒有完成影片，不用更新' });
      // hash 留著上一次構圖存檔的值：這裡不算改檔，不能把別人（AI）的修改蓋章成構圖改的
      ctx.framingUpdate = { hash: ctx.framingUpdate?.hash ?? null, running: false, ok: null, message: null, finishedAt: null };
      requestFramingBuild(ctx);
      return sendJson(res, 200, { ok: true, framingUpdate: ctx.framingUpdate });
    }
    if (p === '/api/cuts/save') {
      try { return sendJson(res, 200, saveCuts(ctx, body)); } catch (e) { return sendJson(res, e.status || 400, { message: e.message, ...(e.extra || {}) }); }
    }
    if (p === '/api/storyboard/save') {
      try { return sendJson(res, 200, saveStoryboard(ctx, body)); } catch (e) { return sendJson(res, e.status || 400, { message: e.message, ...(e.extra || {}) }); }
    }
    if (p === '/api/save') { const [s, o] = await doSave(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/restore') { const [s, o] = doRestore(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/refframe') { const [s, o] = await doRefFrame(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/look/run') { const [s, o] = await doLookRun(ctx); return sendJson(res, s, o); }
    if (p === '/api/build') { const [s, o] = await doBuild(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/export') {
      const deps = { build: () => doBuild(ctx), report: () => getReport(ctx, { fresh: true }), requestStates: () => requestsInfo(P.project)?.states, speakerGate: () => speakerInfo(ctx), ...(ctx.exportDeps || {}) };
      const [s, o] = startExport(ctx, deps, body);
      return sendJson(res, s, o);
    }
    if (p === '/api/export/cancel') { const [s, o] = cancelExport(ctx); return sendJson(res, s, o); }
    if (p === '/api/export/reveal') { const [s, o] = revealFinal(ctx, ctx.exportDeps?.reveal ? { spawnFn: ctx.exportDeps.reveal } : {}); return sendJson(res, s, o); }
    if (p === '/api/export/play') { const [s, o] = playFinal(ctx, ctx.exportDeps?.reveal ? { spawnFn: ctx.exportDeps.reveal } : {}); return sendJson(res, s, o); }
    if (p === '/api/speaker') { const [s, o] = doSpeakerSave(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/caption-default') { const [s, o] = doCaptionDefault(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/hints') { const [s, o] = doHintSeen(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/requests') { const [s, o] = doRequests(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/requests/status') { const [s, o] = doRequestsStatus(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/requests/list') { const [s, o] = doRequestsList(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/requests/attach/find') { const [s, o] = attachFind(ctx, body); return sendJson(res, s, o); }
    // 068 已改完：換成這一輪改之前／之後那一版（versions.mjs use，背景跑；GET /api/round 看進度）
    if (p === '/api/round/use') { try { const [s, o] = await startUse(P, body); return sendJson(res, s, o); } catch (e) { return sendJson(res, 500, { message: e.message }); } }
    // 062：輸出過之後「整理這集的調整給 AI」：寫 work/feedback/learn.md，回傳要複製的那一行
    if (p === '/api/learn') {
      try { const r = writeLearn({ root: P.root, project: P.project }); return sendJson(res, 200, { ok: true, file: r.rel, line: r.line, counts: r.counts }); } catch (e) { return sendJson(res, 500, { error: 'learn', message: e.message }); }
    }
    if (p === '/api/loudness') { const [s, o] = await doLoudness(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/check') { const rep = await getReport(ctx, { fresh: true }); return sendJson(res, 200, reportOut(rep)); }
    if (p === '/api/check/hidden') { const [s, o] = saveHidden(ctx, body); return sendJson(res, s, o); }
    if (p === '/api/shutdown') {
      if (req.headers['x-editor-token'] !== ctx.token) return sendJson(res, 403, { error: 'forbidden', message: 'token 不對' });
      sendJson(res, 200, { ok: true });
      setImmediate(() => ctx.onShutdown?.());
      return;
    }
    return sendJson(res, 404, { error: 'notfound', message: `沒有 ${p} 這個 API` });
  }
  if (!isGet) return sendText(res, 405, '不支援這個方法');

  if (p === '/' || p === '/index.html') return sendFile(req, res, path.join(UI_DIR, 'index.html'));
  if (p === '/api/requests/status') return sendJson(res, 200, { requests: requestsInfo(P.project) });
  if (p === '/api/requests/list') return sendJson(res, 200, requestsList(P.project));
  // 068 已改完＝最近一輪回饋改了哪幾段、每段現在用哪一版
  if (p === '/api/round') { try { return sendJson(res, 200, await roundInfo(P)); } catch (e) { return sendJson(res, 500, { message: e.message }); } }
  if (p === '/api/export') return sendJson(res, 200, exportState(ctx));
  if (p === '/api/speaker') return sendJson(res, 200, speakerInfo(ctx));
  if (p === '/api/hints') return sendJson(res, 200, hintsInfo(ctx));
  if (p === '/api/flow') return sendJson(res, 200, flowState(ctx));
  if (p.startsWith('/output/')) {
    const f = exportFile(ctx, p.slice('/output/'.length));
    return f && statOf(f) ? sendFile(req, res, f) : sendText(res, 404, '找不到檔案');
  }
  if (p === '/api/design/request/status') return sendJson(res, 200, designRequestStatus(ctx));
  if (p === '/framing' || p === '/framing.html') return sendFile(req, res, path.join(UI_DIR, 'framing.html'));
  if (p === '/cuts' || p === '/cuts.html') return sendFile(req, res, path.join(UI_DIR, 'cuts.html'));
  if (p === '/cover' || p === '/cover.html') return sendFile(req, res, path.join(UI_DIR, 'cover.html'));
  // 116 輸出預覽：輸出之後在網頁看 output/final.mp4＋final.srt；清單是同一個 projects/ 底下有成品的專案（別集的檔也由這個服務送）
  if (p === '/watch' || p === '/watch.html') return sendFile(req, res, path.join(UI_DIR, 'watch.html'));
  if (p === '/api/watch') return sendJson(res, 200, watchList(ctx));
  if (p.startsWith('/watch/')) {
    const [name, file] = p.slice('/watch/'.length).split('/');
    if (file === 'caption.json') {
      const c = watchCaption(ctx, name, { settingsDir: process.env.AUTO_EDIT_NO_LOCAL_BRAND === '1' && !ctx.speakerTemplate ? null : path.resolve(capTemplate(ctx), '..') });
      return c ? sendJson(res, 200, c) : sendText(res, 404, '找不到這一集');
    }
    const f = watchFile(ctx, name, file);
    return f ? sendFile(req, res, f, file === 'final.srt' ? { type: 'text/plain; charset=utf-8' } : {}) : sendText(res, 404, '找不到檔案');
  }
  // 093 補錄台
  if (p === '/retake' || p === '/retake.html') return sendFile(req, res, path.join(UI_DIR, 'retake.html'));
  if (p === '/api/retake') { try { return sendJson(res, 200, retakeState(ctx)); } catch (e) { return sendJson(res, 500, { message: e.message }); } }
  if (p === '/retake/marks.txt') { try { const r = retakeExport(ctx); res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${path.basename(P.project)}-補錄標記.txt`)}`, 'cache-control': 'no-store' }); return res.end('﻿' + r.text); } catch (e) { return sendText(res, 500, e.message); } }
  if (p === '/retake/video') { const f = retakePicture(ctx, pickVideo(P))?.file; return f ? sendFile(req, res, f, { type: 'video/mp4' }) : sendText(res, 404, '找不到 work/rough.mp4'); }
  if (p === '/retake/clip') { try { return sendFile(req, res, retakeClip(ctx, Number(u.searchParams.get('from')), Number(u.searchParams.get('to'))), { type: 'audio/wav' }); } catch (e) { return sendText(res, e.status || 400, e.message); } }
  if (p.startsWith('/retake/take/')) { const [id, name] = p.slice('/retake/take/'.length).split('/'); const f = retakeFile(ctx, id, name); return f ? sendFile(req, res, f, { type: 'audio/wav' }) : sendText(res, 404, '找不到這次錄音'); }
  // 091 學習清單：AI 做好的選擇頁（一個檔、資料內嵌）；還沒做就說怎麼做
  if (p === '/learn' || p === '/learn.html') { const f = learnFile(P.project); return fs.existsSync(f) ? sendFile(req, res, f, { type: 'text/html; charset=utf-8' }) : sendText(res, 404, '這一集還沒有學習清單：在剪輯台按「整理這集的調整給 AI」，把複製的那一行貼給 AI，它做好選擇頁後這裡就打得開。'); }
  if (p === '/api/cover') return sendJson(res, 200, coverState(ctx));
  // 091 封面台的時間軸：和剪輯台同一支（pickVideo：build 重新編碼過、每秒一個關鍵影格的比較新就用它，拖曳跳格才不會解碼失敗；時間和 rough.mp4 一樣），都沒有才用 coverVideo（rough.mp4，再沒有就 main.mp4）
  if (p === '/cover/video') { const f = pickVideo(P) || coverVideo(ctx); return f ? sendFile(req, res, f, { type: 'video/mp4' }) : sendText(res, 404, '找不到 work/rough.mp4'); }
  if (p.startsWith('/cover/file/')) { const f = coverAsset(ctx, p.slice('/cover/file/'.length)); return f ? sendFile(req, res, f) : sendText(res, 404, '找不到這張圖'); }
  if (p === '/api/cuts') return sendJson(res, 200, cutsState(ctx));
  if (p === '/storyboard' || p === '/storyboard.html') return sendFile(req, res, path.join(UI_DIR, 'storyboard.html'));
  if (p === '/api/storyboard') return sendJson(res, 200, storyboardState(ctx));
  if (p.startsWith('/storyboard-preview/')) {
    const f = storyboardImage(ctx, p.slice('/storyboard-preview/'.length));
    return f ? sendFile(req, res, f) : sendText(res, 404, '找不到這張分鏡截圖');
  }
  if (p === '/api/design') {
    const format = canvasInfo(P.project, readPlan(P.plan).data).format;
    return sendJson(res, 200, { ...designState(ctx), format, previews: designPreviews(ctx, format) });
  }
  if (p.startsWith('/design/')) {
    const candidate = /^\/design\/request\/([a-f0-9-]{36})\/([ABC])\/(fs|side|ch)$/.exec(p);
    if (candidate) { const file = candidateAsset(ctx, candidate[1], candidate[2], candidate[3]); return file ? sendFile(req, res, file) : sendText(res, 404, '找不到候選背景'); }
    const m = /^\/design\/([a-f0-9-]{36}|draft|original)\/([\w.-]+)$/.exec(p);
    const file = m && designAsset(ctx, m[1], m[2]);
    return file ? sendFile(req, res, file) : sendText(res, 404, '找不到檔案');
  }
  if (p === '/gallery') { res.writeHead(302, { Location: '/gallery/' }); return res.end(); }
  if (p.startsWith('/gallery/')) {
    const rel = p.slice('/gallery/'.length) || 'index.html';
    // 情境庫唯讀：只供應預覽所需的靜態檔，不開放工具、文件或隱藏檔。
    if (rel.split('/').some((s) => s.startsWith('.'))) return sendText(res, 404, '找不到檔案');
    if (rel !== 'index.html' && !/^(?:(?:preview|kit|styles|gallery|fx)\/.*\.(?:html|css|js|json|jpg|jpeg|png|svg|webp|woff2?|ttf|mp4|wav)|bg(?:-[\w-]+)?\.jpg)$/i.test(rel)) return sendText(res, 404, '找不到檔案');
    const f = safeJoin(P.templateDir, rel);
    if (!f) return sendText(res, 404, '找不到檔案');
    const localSpeaker = /^preview\/speaker(-v)?-local\.jpg$/.exec(rel);
    if (localSpeaker) return sendFile(req, res, refFile(ctx, localSpeaker[1] ? 'portrait' : 'landscape'));
    if (rel === 'index.html') {
      const plan = readPlan(P.plan).data || {}, cv = canvasInfo(P.project, plan);
      const config = { project: path.basename(P.project), format: cv.format, style: plan.style || '', theme: plan.theme || 'light', ref: refInfo(ctx, cv.format),
        portraitPreviews: fs.readdirSync(path.join(P.templateDir, 'preview')).filter((n) => n.endsWith('-v.html')) };
      const script = `<script>window.__editorGallery=${JSON.stringify(config).replace(/</g, '\\u003c')};</script><script defer src="/editor/gallery.js"></script>`;
      // 專案風格與參考圖會變，不能沿用靜態 index.html 的 ETag。
      return sendText(res, 200, fs.readFileSync(f, 'utf8').replace('</head>', `${script}</head>`), 'text/html; charset=utf-8');
    }
    if (/^preview\/.*\.html$/.test(rel)) return sendFile(req, res, f, { transform: (html) => html.replace('</head>', '<script defer src="/editor/preview-bridge.js"></script></head>') });
    return sendFile(req, res, f);
  }
  if (p === '/api/ping') return sendJson(res, 200, { ok: true, app: 'auto-edit-editor', project: P.project, pid: process.pid, revision: SERVER_REVISION });
  if (p === '/api/editors') return sendJson(res, 200, { editors: await listEditors(ctx) });
  if (p === '/api/state') return sendJson(res, 200, await getState(ctx));
  if (p === '/api/framing') { const [s, o] = await getFraming(ctx); return sendJson(res, s, o); }
  if (p === '/api/look/status') return sendJson(res, 200, lookRunState(ctx));
  if (p === '/api/thumbs') return sendJson(res, 200, await getThumbs(ctx, u.searchParams.get('src') || 'main'));
  if (p.startsWith('/editor-cache/thumbs/')) {
    const f = safeJoin(path.join(ctx.editorDir, 'thumbs'), p.slice('/editor-cache/thumbs/'.length));
    return f && f.endsWith('.jpg') ? sendFile(req, res, f) : sendText(res, 404, '找不到檔案');
  }
  if (p.startsWith('/sfx/')) {
    // 即時模擬播音效、選音效前試聽用：只開放 shared/sfx/ 的 .wav；使用者自備的同名音效（shared/sfx-local/，030）先用，和 build 一樣
    const name = p.slice('/sfx/'.length);
    if (!/^[\w-]+\.wav$/.test(name)) return sendText(res, 404, '找不到檔案');
    const mine = path.join(localSfxDir(path.resolve(P.templateDir, '..')), name);
    return sendFile(req, res, process.env.AUTO_EDIT_NO_LOCAL_SFX !== '1' && statOf(mine) ? mine : path.join(P.sfx, name));
  }
  if (p === '/api/report') { const rep = await getReport(ctx, { fresh: u.searchParams.has('fresh') }); return sendJson(res, 200, reportOut(rep)); }
  if (p === '/api/waveform') return sendJson(res, 200, await getPeaks(ctx, u.searchParams.get('src') === 'bed' ? 'bed' : 'main'));
  if (p === '/api/look/face') {
    try {
      const out = faceImage({ projectDir: P.project, t: Number(u.searchParams.get('t')) || 0, slim: Number(u.searchParams.get('slim')) || 0, beauty: Number(u.searchParams.get('beauty')) || 0, cache: (ctx.lookCache ??= {}) });
      if (Buffer.isBuffer(out)) { res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': out.length }); return res.end(out); }
      return sendJson(res, 404, out);
    } catch (e) { return sendJson(res, 500, { error: 'look', message: e.message }); }
  }
  // 瘦小腹的單格前後對照（軀幹特寫）：belly＝0 是「前」
  if (p === '/api/look/body') {
    try {
      const out = bodyImage({ projectDir: P.project, t: Number(u.searchParams.get('t')) || 0, belly: Number(u.searchParams.get('belly')) || 0, cache: (ctx.lookCache ??= {}) });
      if (Buffer.isBuffer(out)) { res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': out.length }); return res.end(out); }
      return sendJson(res, 404, out);
    } catch (e) { return sendJson(res, 500, { error: 'look', message: e.message }); }
  }
  if (p === '/api/version') {
    const plan = readPlan(P.plan), srt = readSrt(P.srt);
    return sendJson(res, 200, { plan: { exists: plan.exists, mtime: plan.mtime, hash: plan.hash }, srt: { exists: srt.exists, hash: srt.hash }, ...builtInfo(ctx, plan), build: buildBrief(ctx), framingUpdate: ctx.framingUpdate, requests: requestsInfo(P.project), requestsList: requestsList(P.project).rev, prerender: prerenderState(ctx), client: clientRev() });
  }
  if (p === '/api/build') return sendJson(res, 200, { ...ctx.build, ...buildBrief(ctx) });
  if (p.startsWith('/editor/')) {
    const f = safeJoin(UI_DIR, p.slice('/editor/'.length));
    return f ? sendFile(req, res, f) : sendText(res, 404, '找不到檔案');
  }
  // 035：字幕樣式的表與幾何（沒有 node 的 import），剪輯台頁面和 build 用同一支
  if (p === '/lib/caption-style.mjs') return sendFile(req, res, path.join(HERE, 'lib', 'caption-style.mjs'), { type: 'text/javascript; charset=utf-8' });
  // 062／063：修改單的標籤與文字格式（手機確認頁內嵌同一支）
  if (p === '/lib/requests-md.mjs') return sendFile(req, res, path.join(HERE, 'lib', 'requests-md.mjs'), { type: 'text/javascript; charset=utf-8' });
  if (p.startsWith('/kit/')) {
    const f = safeJoin(path.join(P.templateDir, 'kit'), p.slice('/kit/'.length));
    return f ? sendFile(req, res, f) : sendText(res, 404, '找不到檔案');
  }
  if (p === '/media/source.mp4') {
    // 構圖：沒裁切的初剪（build 編碼過的底片已經照 frame 裁過）
    const f = path.join(P.project, 'work', 'rough.mp4');
    return statOf(f) ? sendFile(req, res, f, { type: 'video/mp4' }) : sendText(res, 404, '找不到 work/rough.mp4');
  }
  if (p === '/media/main.mp4') {
    // 剪輯清單頁試聽：剪乾淨步驟 1 的主軌（時間和 cuts.md 的時間碼一樣）
    const f = path.join(P.project, 'work', 'main.mp4');
    return statOf(f) ? sendFile(req, res, f, { type: 'video/mp4' }) : sendText(res, 404, '找不到 work/main.mp4');
  }
  if (p === '/media/rough.mp4') {
    const f = pickVideo(P);
    return f ? sendFile(req, res, f, { type: 'video/mp4' }) : sendText(res, 404, '找不到 rough.mp4');
  }
  if (p.startsWith('/file/')) {
    // 只開放專案的 assets/screen/ 與 assets/images/（media 段的素材）
    const rel = p.slice('/file/'.length);
    const f = safeJoin(P.project, rel);
    const r = f && posix(path.relative(P.project, f));
    if (!r || !(r.startsWith('assets/screen/') || r.startsWith('assets/images/'))) return sendText(res, 403, '只能讀 assets/screen/ 與 assets/images/ 裡的檔案');
    return sendFile(req, res, f);
  }
  if (p === '/hf/player.js' || p === '/hf/runtime.js') {
    if (!ctx.player.available) return sendText(res, 404, ctx.player.reason || '找不到 HyperFrames 播放器');
    return sendFile(req, res, p === '/hf/player.js' ? ctx.player.file : ctx.player.runtime, { type: 'text/javascript; charset=utf-8' });
  }
  if (p.startsWith('/composition/')) {
    const rel = p.slice('/composition/'.length) || 'index.html';
    if (rel.split('/').some((s) => s.startsWith('.'))) return sendText(res, 404, '找不到檔案');
    let f = safeJoin(P.out, rel);
    if (!f) return sendText(res, 404, '找不到檔案');
    // 子合成（compositions/fx-*.html）用相對路徑載入 fx-kit.js，被播放器併進主文件後會變成根目錄的 fx-kit.js（npx hyperframes play 也一樣 404）：
    // 根目錄找不到、compositions/ 裡有同名檔就用它
    if (!statOf(f) && !rel.includes('/')) { const alt = path.join(P.out, 'compositions', rel); if (statOf(alt)) f = alt; }
    // 092 分章預覽：/composition/index.html?win=起,迄 只留那一章（時間基準不變）
    const win = rel === 'index.html' && ctx.player.available ? /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(u.searchParams.get('win') || '') : null;
    if (win) {
      let html;
      try { html = previewIndex(fs.readFileSync(f, 'utf8'), Number(win[1]), Number(win[2])); } catch { html = null; }
      if (html != null) {
        const body = Buffer.from(injectRuntime(html));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
    }
    if (f.endsWith('.html') && ctx.player.available) return sendFile(req, res, f, { type: 'text/html; charset=utf-8', transform: injectRuntime });
    return sendFile(req, res, f);
  }
  if (p === '/favicon.ico') return sendFile(req, res, path.join(UI_DIR, 'favicon.svg'), { type: 'image/svg+xml' });
  if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'notfound', message: '找不到這個功能，請重新啟動剪輯服務後再試。' });
  return sendText(res, 404, '找不到這個頁面');
}

// 啟動（測試直接呼叫；CLI 也走這裡）→ { url, port, server, ctx, close() }
// previewDir：預覽參考圖寫到哪（預設 shared/template/preview；測試指到暫存資料夾，不蓋掉使用者的參考圖）
export async function startEditor({ flags = {}, cwd = process.cwd(), port, writeState = true, previewDir = null, exportDeps = null, speakerTemplate = null } = {}) {
  const P = pathsFrom(flags, cwd);
  if (!P.project) throw new Error('要指定專案：加 --project projects/<專案>');
  if (!statOf(UI_DIR)) throw new Error(`找不到剪輯頁面 ${UI_DIR} → 確認 shared/template/tools/editor/ 還在`);
  const ctx = makeContext(P);
  ctx.previewDir = previewDir || path.join(P.templateDir, 'preview');
  ctx.exportDeps = exportDeps;
  ctx.speakerTemplate = speakerTemplate;   // 測試指到暫存的 shared/template，不動真的 shared/setting.json
  const server = http.createServer((req, res) => {
    handle(ctx, req, res).catch((e) => { if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: e.message }); else res.end(); });
  });
  server.keepAliveTimeout = 5000;
  ctx.port = await listenOnFreePort(server, port ?? flags.port ?? DEFAULT_PORT);
  ctx.url = `http://127.0.0.1:${ctx.port}/`;
  fs.mkdirSync(ctx.editorDir, { recursive: true });
  ctx.player = preparePlayer(ctx);
  if (writeState) fs.writeFileSync(ctx.stateFile, JSON.stringify({ pid: process.pid, port: ctx.port, url: ctx.url, project: P.project, token: ctx.token, startedAt: new Date().toISOString() }, null, 2) + '\n');
  // 先在背景算波形與檢查報告，頁面打開時通常已經好了
  // --light（只為了看輸出預覽開的）不先算：這三樣都是用到才算，之後打開剪輯台照常有
  if (!flags.light) {
    getPeaks(ctx).catch(() => {});
    getReport(ctx).catch(() => {});
    getSchema(ctx).catch(() => {});
  }
  let closed = false;
  const close = () => new Promise((resolve) => {
    if (closed) return resolve();
    closed = true;
    if (exportBusy(ctx)) cancelExport(ctx);
    if (writeState) { const s = readJson(ctx.stateFile); if (s?.pid === process.pid && s?.port === ctx.port) try { fs.unlinkSync(ctx.stateFile); } catch { /* 已經不在 */ } }
    // 等背景的 build --check、波形算完再回：子處理程序還開著時，Windows 刪不掉專案資料夾（EBUSY）
    const jobs = [ctx.reportJob, ctx.schemaJob, ctx.peaksJob, ctx.bedPeaksJob].map((j) => j?.promise).filter(Boolean);
    server.close(() => Promise.allSettled(jobs).then(() => resolve()));
    server.closeAllConnections?.();
  });
  return { url: ctx.url, port: ctx.port, server, ctx, close };
}

// ---------- CLI ----------

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

async function ping(url, ms = 1500) {
  try {
    const r = await fetch(new URL('api/ping', url), { signal: AbortSignal.timeout(ms) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// 狀態檔裡的剪輯還活著嗎（活著回狀態，死了順便清掉狀態檔；prune: false 只看不清，列別的專案時用）
export async function runningEditor(stateFile, project, { prune = true } = {}) {
  const s = readJson(stateFile);
  if (!s?.url || !s?.pid) return null;
  if (pidAlive(s.pid)) {
    const p = await ping(s.url);
    if (p?.app === 'auto-edit-editor' && (!project || path.resolve(p.project) === path.resolve(project))) return { ...s, revision: p.revision ?? null };
  }
  if (prune) try { fs.unlinkSync(stateFile); } catch { /* 已經不在 */ }
  return null;
}

// 122 錄音前先做動畫的小專案（projects/<專案>/預製）：名稱帶上專案名，切換影片列的是其他專案的預製
const isPre = (dir) => path.basename(dir) === PRE_DIR;
const projName = (dir) => (isPre(dir) ? `${path.basename(path.dirname(dir))}（${PRE_DIR}）` : path.basename(dir));
// 039 切換影片：和這個專案放在同一個資料夾（projects/）、現在開著剪輯台的專案，含這一個；照資料夾名稱排。
// 別的專案看它自己的 .editor/server.json（--status 讀的那一份）：行程還在、那個網址回應的也是那個專案才算。
// 過期的狀態檔不列也不刪：對方只是一時沒回應的話，刪了它就再也找不到自己開著的剪輯台
export async function listEditors(ctx) {
  const P = ctx.P, pre = isPre(P.project), parent = path.dirname(pre ? path.dirname(P.project) : P.project), self = projName(P.project);
  const dirs = fs.readdirSync(parent).filter((n) => !n.startsWith('.')).map((n) => path.join(parent, n, ...(pre ? [PRE_DIR] : []))).filter((d) => projName(d) !== self);
  const others = await Promise.all(dirs.map(async (dir) => {
    const name = projName(dir);
    const s = await runningEditor(path.join(dir, 'work', 'hyperframes', '.editor', 'server.json'), dir, { prune: false });
    return s && { project: projectLabel(P, dir), name, url: s.url, current: false };
  }));
  return [{ project: projectLabel(P, P.project), name: self, url: ctx.url, current: true }, ...others.filter(Boolean)]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
}

export async function stopEditor(stateFile, project) {
  const s = await runningEditor(stateFile, project);
  if (!s) return null;
  try {
    await fetch(new URL('api/shutdown', s.url), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-editor-token': s.token }, body: '{}', signal: AbortSignal.timeout(2000) });
  } catch { /* 下面再用 kill */ }
  for (let i = 0; i < 30 && pidAlive(s.pid) && await ping(s.url, 300); i++) await sleep(100);
  if (pidAlive(s.pid) && await ping(s.url, 300)) { try { process.kill(s.pid); } catch { /* 已經結束 */ } }
  try { fs.unlinkSync(stateFile); } catch { /* 已經不在 */ }
  return s;
}

// 各頁網址（CLI 印的、ensureEditor 回傳的都是這一份）
export const editorPages = (url) => ({ main: url, cuts: new URL('cuts', url).href, framing: new URL('framing', url).href, storyboard: new URL('storyboard', url).href, final: new URL('?view=final', url).href, cover: new URL('cover', url).href, learn: new URL('learn', url).href, retake: new URL('retake', url).href, watch: new URL('watch', url).href });
// 091 學習清單（versions.mjs learn --page 寫的 work/feedback/learn-choices.html）：剪輯台的 /learn 直接給這一頁
const learnFile = (project) => path.join(project, 'work', 'feedback', 'learn-choices.html');
// 啟動、已經開著時印的各頁網址（封面一直有；學習清單做好了才印）
function printPages(u, project) {
  for (const [k, label] of [['cuts', '剪輯清單'], ['framing', '構圖'], ['storyboard', '分鏡表'], ['final', '完成影片預覽'], ['cover', '封面'], ['retake', '補錄台']]) if (u[k]) console.log(`${label}：${u[k]}`);
  if (u.learn && fs.existsSync(learnFile(project))) console.log(`學習清單：${u.learn}`);
  if (u.watch && fs.existsSync(path.join(project, 'output', 'final.mp4'))) console.log(`輸出預覽：${u.watch}`);
}

// 開著的剪輯台：後端是舊版就關掉（回傳原本的 port，重開時沿用，使用者開著的分頁網址不變）
async function liveEditor(stateFile, project) {
  const running = await runningEditor(stateFile, project);
  if (!running || running.revision === SERVER_REVISION) return { running, restarted: false, port: running?.port ?? null };
  await stopEditor(stateFile, project);
  return { running: null, restarted: true, port: running.port };
}

// 剪輯台沒開就在背景開（子行程跑 --foreground，寫好 .editor/server.json 才算開好），回傳各頁網址；不印東西。
// 別的工具要網址就呼叫這個（不用跑 editor.mjs 再比對它印的字）。開不起來丟 Error，訊息帶 log 最後幾行。
//   → { main, cuts, framing, storyboard, final, url, port, pid, started（這次才開的）, restarted（舊版後端換掉了）, log }
export async function ensureEditor(P, { port, light = false } = {}) {
  if (!P?.project) throw new Error('要指定專案：加 --project projects/<專案>');
  const stateFile = path.join(P.out, '.editor', 'server.json');
  const live = await liveEditor(stateFile, P.project);
  if (live.running) return { ...editorPages(live.running.url), url: live.running.url, port: live.running.port, pid: live.running.pid, started: false, restarted: false, log: null };
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const logFile = path.join(path.dirname(stateFile), 'editor.log');
  const usePort = port ?? live.port;
  const args = [fileURLToPath(import.meta.url), '--project', P.project, '--template', P.templateDir, ...(usePort ? ['--port', String(usePort)] : []), ...(light ? ['--light'] : []), '--foreground'];
  const fd = fs.openSync(logFile, 'w');
  const child = spawn(process.execPath, args, { cwd: P.root, detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env: { ...process.env, AUTO_EDIT_EDITOR_CHILD: '1' } });
  let exited = null;
  child.on('exit', (c) => { exited = c ?? 1; });
  child.unref();
  fs.closeSync(fd);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    await sleep(120);
    const s = readJson(stateFile);
    if (s?.pid === child.pid && s.url) return { ...editorPages(s.url), url: s.url, port: s.port, pid: s.pid, started: true, restarted: live.restarted, log: logFile };
    if (exited !== null) break;
  }
  let tail = '';
  try { tail = fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-8).join('\n'); } catch { /* 沒有 log */ }
  throw new Error(`剪輯沒有啟動成功${exited === null ? '（等了 20 秒）' : ''}${tail ? `：\n${tail}` : ''}`);
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref(); } catch { /* 開不了就算了，網址已經印出來 */ }
}

// 116 輸出預覽（--watch）：不用先開哪一集的剪輯台。已經有剪輯台開著就用它的 /watch；都沒開就挑第一集有成品的，開一個不先算波形和檢查的（--light）
async function watchCli(flags) {
  const cwd = process.cwd();
  const rel = (f) => posix(path.relative(cwd, f)) || '.';
  const given = flags.project ? pathsFrom(flags, cwd).project : null;
  const dir = given ? path.dirname(given) : path.join(pathsFrom(flags, cwd, { needProject: false }).root, 'projects');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true })) : [];
  const done = names.filter((n) => fs.existsSync(path.join(dir, n, 'output', 'final.mp4')));
  if (!done.length) { console.error(`✖ 還沒有輸出過的影片（${rel(dir)}/<專案>/output/final.mp4）→ 先輸出完成影片，再開輸出預覽`); return 1; }
  let project = given;
  for (const n of project ? [] : names) {
    if (await runningEditor(path.join(dir, n, 'work', 'hyperframes', '.editor', 'server.json'), path.join(dir, n), { prune: false })) { project = path.join(dir, n); break; }
  }
  project ??= path.join(dir, done[0]);
  let u;
  try { u = await ensureEditor(pathsFrom({ ...flags, project }, cwd), { port: flags.port, light: true }); } catch (e) { console.error(`✖ ${e.message}`); return 1; }
  console.log(`輸出預覽：${u.watch}`);
  console.log(`可以看 ${done.length} 支（左上選集數）。${u.started ? '已在背景執行' : '用的是已經開著的剪輯台'}（專案 ${rel(project)}）。關閉：${cmdLine('editor.mjs', ['--stop', '--project', rel(project)])}`);
  if (flags.open) openBrowser(u.watch);
  return 0;
}

async function cli() {
  const argv = process.argv.slice(2);
  const flags = parseArgs(argv);
  if (flags.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n?/, '').replace(/^ \* ?/gm, '')); return 0; }
  if (flags.watch) return watchCli(flags);
  const P = pathsFrom(flags, process.cwd());
  const rel = (f) => posix(path.relative(process.cwd(), f)) || '.';
  const stateFile = path.join(P.out, '.editor', 'server.json');
  const stopCmd = cmdLine('editor.mjs', ['--stop', '--project', rel(P.project)]);
  if (flags.json) {
    // 給同步的呼叫端（lib/editor-urls.mjs）：只印一行 JSON；開不起來印到 stderr、結束碼 1
    try { console.log(JSON.stringify(await ensureEditor(P, { port: flags.port }))); return 0; } catch (e) { console.error(`✖ ${e.message}`); return 1; }
  }
  if (flags['design-state']) {
    try {
      const result = flags['design-state'] === 'status' ? designRequestStatus({ P }) : setDesignRequestStatus({ P }, { requestId: flags['design-request'], state: flags['design-state'], message: flags.message });
      console.log(JSON.stringify(result));
      return 0;
    } catch (e) { console.error(e.message); return 1; }
  }
  if (flags['requests-state']) {
    if (flags['requests-state'] === 'status') { console.log(JSON.stringify({ requests: requestsInfo(P.project) })); return 0; }
    const [status, result] = doRequestsStatus({ P }, { state: flags['requests-state'], revision: flags['request-revision'], ids: flags.ids?.split(','), message: flags.message, round: flags.round });
    console.log(JSON.stringify(result));
    return status === 200 ? 0 : 1;
  }
  if (flags.status) {
    const s = await runningEditor(stateFile, P.project);
    console.log(s ? `剪輯開著：${s.url}（專案 ${rel(P.project)}，pid ${s.pid}）` : `剪輯沒有開（專案 ${rel(P.project)}）`);
    return 0;
  }
  if (flags.stop) {
    const s = await stopEditor(stateFile, P.project);
    console.log(s ? `已關閉剪輯（${s.url}）` : `剪輯本來就沒有開（專案 ${rel(P.project)}）`);
    return 0;
  }
  const live = await liveEditor(stateFile, P.project);
  if (live.restarted) { console.log('剪輯服務已有新版，正在更新並重新啟動…'); flags.port ??= live.port; }
  if (live.running) {
    const u = editorPages(live.running.url);
    console.log(`剪輯已經開著：${u.main}`);
    printPages(u, P.project);
    console.log(`專案：${rel(P.project)}（要重開先關掉：${stopCmd}）`);
    if (flags.open) openBrowser(live.running.url);
    return 0;
  }
  const background = !process.env.AUTO_EDIT_EDITOR_CHILD && (flags.background || (!flags.foreground && !process.stdout.isTTY));
  if (background) {
    let u;
    try { u = await ensureEditor(P, { port: flags.port }); } catch (e) { console.error(`✖ ${e.message}`); return 1; }
    console.log(`剪輯：${u.main}`);
    printPages(u, P.project);
    console.log(`專案：${rel(P.project)}`);
    console.log(`已在背景執行（log：${rel(u.log)}）。關閉：${stopCmd}`);
    if (flags.open) openBrowser(u.main);
    return 0;
  }
  const ed = await startEditor({ flags });
  const shutdown = async () => { await ed.close(); process.exit(0); };
  ed.ctx.onShutdown = shutdown;
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // 專案資料夾不見了（測試的暫存專案被清掉、專案被搬走）就自己結束：不然 server.json 跟著不見，--stop 找不到它，port 4400–4419 會被孤兒服務佔滿
  setInterval(() => { if (!fs.existsSync(P.project)) { console.log(`專案資料夾不見了（${P.project}），剪輯台自己關閉`); shutdown(); } }, Number(process.env.AUTO_EDIT_EDITOR_WATCH_MS) || 30000).unref();
  if (ed.port !== (flags.port ?? DEFAULT_PORT)) console.log(`port ${flags.port ?? DEFAULT_PORT} 被佔用，改用 ${ed.port}`);
  const u = editorPages(ed.url);
  console.log(`剪輯：${u.main}`);
  printPages(u, P.project);
  console.log(`專案：${rel(P.project)}`);
  console.log(ed.ctx.player.available ? `播放器：HyperFrames ${ed.ctx.player.version ?? ''}` : `播放器：不能用（${ed.ctx.player.reason}），只有即時模擬`);
  console.log(process.env.AUTO_EDIT_EDITOR_CHILD ? `背景執行中。關閉：${stopCmd}` : '按 Ctrl+C 關閉');
  if (flags.open) openBrowser(ed.url);
  return null;   // 留著讓 server 繼續跑
}

// 用 realpath 比對：從 symlink 路徑執行時（例如測試用的假工作區）也要跑得起來
if (isMain(import.meta.url)) {
  cli().then((code) => { if (code != null) process.exitCode = code; }, (e) => { console.error(`✖ ${e.message}`); process.exitCode = 1; });
}
