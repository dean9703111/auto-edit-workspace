// 106 講稿的 ### 也當章節（作者 ppa-01-1 r2：「### 代表章節切換」；43 個單元靠 AI 每支手動補會漏）。
// 開關：shared/setting.json 的 sectionChapters＝專案資料夾名稱的開頭（例 ["ppa-0", "ppa-1"]），用 status.mjs --section-chapters 改；沒寫＝只有 ## 是章節（### 只做右上角的小節名）。
// 開著的專案：每個 ### 都有章節空檔和 01 章節卡（不分影片長短）；## 緊接 ### 只放一張，用 ### 的名稱；停頓不到 CUT.chPad 秒的，初剪時自動補到那麼長。
//
//   sectionChaptersOn(projectDir, sharedDir) → true／false
//   saveSectionChapters(sharedDir, v)        → { list, file }；v 是「開頭,開頭」或 off
//   sectionsAsChapters(md)                   → 講稿：### 換成 ##、標題整理成「章名：副標」（行數不變，原本讀 ## 的函式直接用）
//   cardTitle(title)                         → 去掉 ①、「小結｜」；沒有冒號就從第一個逗號（或問號）拆成章名和副標
//   chapterEdge({ title, t }, clips)         → 這一章剛好從某支旁白、錄影的開頭開始 → 那個接縫在 main.mp4 的秒數；不是就 null
//   padV1(v1, pads, fps)                     → 補的停頓記進 cuts.v1.json（pads: [{ at, frames, from }]，格數；at＝前一個保留段的終點）
//   padRough(file, out, pads, { fps })       → 在初剪裡補定格＋靜音（pads: [{ frame, frames }]，補之前的 rough 格數）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normText } from './time.mjs';
import { readSettings, writeSetting } from './settings.mjs';
import { spawnP } from './proc.mjs';

const SHARED = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const SECTION_KEY = 'sectionChapters';
export const PRE_DIR = '預製';   // 122 還沒錄音先做的動畫放在 <專案>/預製/（lib/pre.mjs）
export const PRE_NOTE = '預製';  // 套進正式 plan.json 的段記在 note：合併分鏡草稿時留著、分章寫草稿時跳過
export const isPre = (s) => !!s?.design && s.note === PRE_NOTE;

export function sectionChaptersOn(projectDir, sharedDir = SHARED) {
  const list = readSettings(sharedDir).data[SECTION_KEY];
  const dir = path.resolve(String(projectDir)), name = path.basename(path.basename(dir) === PRE_DIR ? path.dirname(dir) : dir);   // 122 專案底下的 預製/ 跟著專案
  return Array.isArray(list) && list.some((p) => typeof p === 'string' && p && name.startsWith(p));
}

export function saveSectionChapters(sharedDir, value) {
  const s = String(value === true ? '' : value ?? '').trim();
  const list = s === 'off' ? [] : s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  if (s !== 'off' && !list.length) throw new Error('--section-chapters 要寫專案資料夾名稱的開頭（例 "ppa-0,ppa-1"），或 off');
  return { list, file: writeSetting(sharedDir, SECTION_KEY, list.length ? list : undefined) };
}

export function cardTitle(title) {
  const t = String(title).trim().replace(/^[①-⑳]\s*/, '').replace(/^[^｜|：:]{1,4}[｜|]\s*(?=\S)/, '');
  return /[：:]/.test(t) ? t : t.replace(/^([^，？?]+)(，|[？?])(?=.)/, (_, a, p) => `${a}${p === '，' ? '' : p}：`);
}

const SAY = (l) => l && !l.startsWith('>') && !l.startsWith('<!--') && !l.includes('`') && !/^[-*_]{3,}$/.test(l) && !/^[（(].*[）)]$/.test(l);   // 要講的話（同 plan.mjs scriptChapterHeads）
export function sectionsAsChapters(md) {
  const out = [];
  let fence = false, held = -1;   // held＝上一個 ## 在第幾行、後面還沒有要講的話
  for (const raw of String(md ?? '').split(/\r?\n/)) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && l.match(/^(##|###)\s+(.+)$/);
    if (!m) { if (!fence && SAY(l)) held = -1; out.push(raw); continue; }
    if (m[1] === '###' && held >= 0) out[held] = '';
    held = m[1] === '##' ? out.length : -1;
    out.push(`## ${cardTitle(m[2])}`);
  }
  return out.join('\n');
}

const keyOf = (s) => normText(s).replace(/^\d+/, '');   // ① 經過 normText 會變成 1
export const EDGE = { before: 0.3, after: 2 };   // 第一句的時間落在接縫前 before～後 after 秒＝從這支開頭講起（逐字稿的時間會差到一兩秒）
export function chapterEdge({ title, t }, clips = []) {
  const key = keyOf(title);
  const named = key && clips.find((c) => c.start > 0 && !(c.src?.[0] > 0.05) && keyOf(path.basename(String(c.file ?? ''), path.extname(String(c.file ?? '')))) === key);
  if (named) return named.start;
  const near = t == null ? null : clips.find((c) => c.start > 0 && t >= c.start - EDGE.before && t <= c.start + EDGE.after);
  return near ? near.start : null;
}

export function padV1(v1, pads, fps) {
  const chunks = v1.chunks.map((c) => [...c]), list = [];
  for (const p of pads) {
    const f = Math.round(p.at * fps), frames = Math.round(p.dur * fps);
    const i = chunks.findIndex(([, e, sp]) => sp < 99999 && e >= f);
    if (i < 0 || frames <= 0) continue;
    let at = chunks[i][1];
    if (f <= chunks[i][0]) at = chunks.slice(0, i).filter((c) => c[2] < 99999).at(-1)?.[1];   // 落在剪掉的範圍：補在前一個保留段後面
    else if (f < at) { chunks.splice(i, 1, [chunks[i][0], f, chunks[i][2]], [f, at, chunks[i][2]]); at = f; }
    if (at != null) list.push({ at, frames, from: Math.round(p.from * fps) });
  }
  return list.length ? { ...v1, chunks, pads: list } : v1;
}

export async function padRough(file, out, pads, { fps = 30 } = {}) {
  const cut = [0, ...pads.map((p) => p.frame), null], f = [], n = pads.length + 1;
  f.push(`[0:v]split=${n}${Array.from({ length: n }, (_, i) => `[v${i}]`).join('')}`, `[0:a]asplit=${n}${Array.from({ length: n }, (_, i) => `[a${i}]`).join('')}`);
  for (let i = 0; i < n; i++) {
    const a = cut[i], b = cut[i + 1], pad = pads[i]?.frames ?? 0;
    f.push(`[v${i}]trim=start_frame=${a}${b == null ? '' : `:end_frame=${b}`},setpts=PTS-STARTPTS${pad ? `,tpad=stop_mode=clone:stop=${pad}` : ''}[V${i}]`);
    const len = b == null ? null : (b - a) / fps;
    f.push(`[a${i}]atrim=start=${a / fps}${b == null ? '' : `:end=${b / fps}`},asetpts=PTS-STARTPTS${i ? ',afade=t=in:d=0.03' : ''}${pad ? `,afade=t=out:st=${Math.max(0, len - 0.03)}:d=0.03,apad=whole_dur=${len + pad / fps}` : ''}[A${i}]`);
  }
  f.push(`${Array.from({ length: n }, (_, i) => `[V${i}][A${i}]`).join('')}concat=n=${n}:v=1:a=1[v][a]`);
  const r = await spawnP('ffmpeg', ['-y', '-v', 'error', '-i', file, '-filter_complex', f.join(';'), '-map', '[v]', '-map', '[a]', '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-g', String(Math.round(fps)), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', out], { tail: 2000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`章節停頓沒補成：${String(r.stderr).trim().slice(-300)} → 再跑一次同一條；還失敗就把這行回報`);
}
