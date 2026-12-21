// 風格包（零依賴）：一包＝主色＋子母畫面外框＋背景圖，放在兩個地方
//   shared/template/styles/<名稱>/        內建（進版控）：只放大家都能用的（「預設」「藍圖」）
//   shared/template/styles-local/<名稱>/  自己的（不進版控）：某一集、某個品牌、某門課專用的，brand.mjs pack 預設建在這裡
//   兩邊同名時用自己的那一包（和 shared/sfx-local/ 一樣，自己的優先）
//
//   一包的檔（都選填，缺的退回 shared/template/ 目前那一份）：
//     style.json      { "name", "brand": "#RRGGBB", "note" }（brand.mjs pack 寫）
//     brand.css       kit/brand.css 的同格式三行（--brand／--brand-ink／--brand-text）
//     pip-frame.png、pip-frame-v.png   子母畫面外框、直式講者面板分隔線
//     bg-fs.jpg、bg-side.jpg、bg-ch.jpg（＋暗色 bg-*-dark.jpg）
//
//   listPacks(templateDir)            → [{ dir, name, brand, note, files, local, path }]（兩邊合起來、照資料夾名排序，「預設」排第一）
//   packsIn(templateDir, { local })   → 只看其中一邊（不合併；寫 styles.js 用）
//   packDir(templateDir, name)        → 絕對路徑；找不到丟錯（列出現有的包）
//   packRel(p)                        → 訊息用的路徑，例 shared/template/styles-local/甲/
//   PACK_KIT／PACK_BG                 → 一包裡放進 kit/ 的檔、背景圖檔名
//   packsJs(packs, { local })         → styles/styles.js（STYLE_PACKS）或 styles-local/styles.js（STYLE_PACKS_LOCAL）的內容
//                                       （情境庫 index.html 用 <script> 讀，file:// 也能開）
//   samePack(templateDir, dir)        → 目前 shared/template/ 的主色、外框、背景圖是不是和這一包逐位元組相同
import fs from 'node:fs';
import path from 'node:path';

export const STYLES_DIR = 'styles';
export const LOCAL_STYLES_DIR = 'styles-local';
export const DEFAULT_PACK = '預設';
export const PACK_KIT = ['brand.css', 'pip-frame.png', 'pip-frame-v.png'];
export const PACK_BG = ['bg-fs.jpg', 'bg-side.jpg', 'bg-ch.jpg', 'bg-fs-dark.jpg', 'bg-side-dark.jpg', 'bg-ch-dark.jpg'];
// 一包的檔在 shared/template/ 的位置（brand.mjs use 複製用）
export const templatePathOf = (f) => (PACK_KIT.includes(f) ? path.join('kit', f) : f);
export const packRel = (p) => `shared/template/${p.local ? LOCAL_STYLES_DIR : STYLES_DIR}/${p.dir}/`;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const byName = (a, b) => (a.dir === DEFAULT_PACK ? -1 : b.dir === DEFAULT_PACK ? 1 : a.dir.localeCompare(b.dir, 'zh-Hant'));

export function packsIn(templateDir, { local = false } = {}) {
  const root = path.join(templateDir, local ? LOCAL_STYLES_DIR : STYLES_DIR);
  if (!fs.existsSync(root)) return [];
  const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
  return dirs.map((dir) => {
    const j = readJson(path.join(root, dir, 'style.json')) || {};
    const files = [...PACK_KIT, ...PACK_BG].filter((f) => fs.existsSync(path.join(root, dir, f)));
    return { dir, name: j.name || dir, brand: j.brand || null, note: j.note || '', files, local, path: path.join(root, dir) };
  }).sort(byName);
}

export function listPacks(templateDir) {
  const all = new Map();
  for (const p of [...packsIn(templateDir), ...packsIn(templateDir, { local: true })]) all.set(p.dir, p);
  return [...all.values()].sort(byName);
}

export function packDir(templateDir, name) {
  const n = String(name ?? '').trim();
  const packs = listPacks(templateDir);
  const p = !n || n.includes('/') || n.includes('\\') || n.startsWith('.') ? null : packs.find((x) => x.dir === n);
  if (!p) {
    throw new Error(`找不到風格包「${n}」→ 現有：${packs.map((x) => x.dir).join('、') || `（shared/template/${STYLES_DIR}/、${LOCAL_STYLES_DIR}/ 都是空的）`}；新的風格包用 node shared/template/tools/brand.mjs pack <名稱> 建`);
  }
  return p.path;
}

export function packsJs(packs, { local = false } = {}) {
  const rows = packs.map(({ dir, name, brand, note, files }) => ({ dir, name, brand, note, dark: PACK_BG.filter((f) => f.endsWith('-dark.jpg')).every((f) => files.includes(f)) }));
  return local
    ? `// brand.mjs 產生，不要手改：自己的風格包（不進版控），情境庫（index.html）的風格切換讀這份\nwindow.STYLE_PACKS_LOCAL = ${JSON.stringify(rows, null, 2)};\n`
    : `// brand.mjs 產生，不要手改：情境庫（index.html）的風格切換讀這份\nwindow.STYLE_PACKS = ${JSON.stringify(rows, null, 2)};\n`;
}

export function samePack(templateDir, dir) {
  for (const f of [...PACK_KIT, ...PACK_BG]) {
    const a = path.join(dir, f), b = path.join(templateDir, templatePathOf(f));
    if (!fs.existsSync(a)) continue;
    if (!fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b))) return false;
  }
  return true;
}

// 內容不同才複製（主色換包時 brand.css 大小常常一樣，不能只看大小與時間）
export function copyIfDiff(src, dst) {
  if (fs.existsSync(dst) && fs.readFileSync(src).equals(fs.readFileSync(dst))) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return true;
}
