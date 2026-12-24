// 輸出預覽（116）：輸出之後在網頁看 output/final.mp4，疊上 output/final.srt，左上選集數。只讀檔，不寫任何東西。
// 清單＝和這個專案放在同一個資料夾（projects/）、有 output/final.mp4 的專案，照資料夾名稱排；外接碟沒掛載的讀不到，就不列。
//   watchList(ctx)              → { here（這個剪輯台的專案）, items: [{ name, size, at, v, subs, stale }] }
//   watchFile(ctx, name, file)  → 那一集的 final.mp4／final.srt 的路徑；不在清單裡、不是這兩個檔回 null
//   watchCaption(ctx, name)     → 那一集的字幕樣式（和影片裡同一套：lib/caption-style.mjs），頁面照它畫字幕；不在清單裡回 null
import fs from 'node:fs';
import path from 'node:path';
import { deliverPaths } from '../../lib/deliver.mjs';
import { readSettings } from '../../lib/settings.mjs';
import { resolveFormat, canvasOf } from '../../lib/canvas.mjs';
import { resolveCaptionStyle, captionRootVars, captionFontFace } from '../../lib/caption-style.mjs';

const FILES = { 'final.mp4': 'final', 'final.srt': 'srt' };
const STALE_MS = 2000;   // 字幕檔是影片輸出好之後才存的；比影片舊這麼多＝影片是後來重新輸出的（可能已經燒了字幕）

const statOf = (f) => { try { return fs.statSync(f); } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const parentOf = (ctx) => path.dirname(ctx.P.project);
const tag = (st) => `${Math.floor(st.mtimeMs).toString(36)}${st.size.toString(36)}`;

function itemOf(parent, name) {
  const F = deliverPaths(path.join(parent, name));
  const v = statOf(F.final);
  if (!v?.isFile()) return null;
  const s = statOf(F.srt);
  return { name, size: v.size, at: Math.floor(v.mtimeMs), v: tag(v), subs: !!s?.isFile(), stale: !!s && s.mtimeMs < v.mtimeMs - STALE_MS };
}

export function watchList(ctx) {
  const parent = parentOf(ctx);
  let names = [];
  try { names = fs.readdirSync(parent).filter((n) => !n.startsWith('.')); } catch { /* 資料夾讀不到＝沒有東西可以看 */ }
  const items = names.map((n) => itemOf(parent, n)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
  return { here: path.basename(ctx.P.project), items };
}

// name 只認清單裡有的那幾個（逐字比對資料夾名稱），不拿它去組別的路徑
const known = (ctx, name) => watchList(ctx).items.some((it) => it.name === name);

export function watchFile(ctx, name, file) {
  if (!FILES[file] || !known(ctx, name)) return null;
  const f = deliverPaths(path.join(parentOf(ctx), name))[FILES[file]];
  return statOf(f)?.isFile() ? f : null;
}

export function watchCaption(ctx, name, { settingsDir = null } = {}) {
  if (!known(ctx, name)) return null;
  const dir = path.join(parentOf(ctx), name);
  const plan = readJson(path.join(dir, 'work', 'hyperframes', 'plan.json')) || {};
  const format = resolveFormat({ projectDir: dir, plan }).format;
  const settings = settingsDir ? readSettings(settingsDir).data : {};
  const { style } = resolveCaptionStyle({ plan, settings, format });
  const canvas = canvasOf(format);
  const root = captionRootVars(style, canvas);   // 預設樣式是 null：kit/captions.css 原本的樣子
  return { format, canvas: { W: canvas.W, H: canvas.H }, look: root?.look ?? null, vars: root?.vars ?? [], fontFace: captionFontFace(style, '/kit/fonts/') };
}
