// 123 換字（P.retext）、變形（P.shape）用的 kit 檔：有用到的片子才放進專案、才寫進 index.html；沒用到的片子產生的檔案和以前一樣（不會因為 kit 多了檔就整支重畫）
//   swapKitOf(items, outDir) → 這支片子要載入的檔名（照載入順序；[]＝都沒用到）
//   withSwapKit(html)        → audit 量之前把兩個檔都補進 <head>：設計師剛寫好、還沒重新 build 也量得到
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SWAP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'kit');
export const SWAP_FILES = ['MorphSVGPlugin.min.js', 'scene-swap.js'];   // 外掛要先載入
export function swapKitOf(items, outDir) {
  let text = false, shape = false;
  for (const it of items || []) {
    if (it.type !== 'custom' || !it.file) continue;
    let html;
    try { html = fs.readFileSync(path.join(outDir, it.file), 'utf8'); } catch { continue; }
    text ||= /\bP\.retext\s*\(/.test(html);
    shape ||= /\bP\.shape\s*\(/.test(html);
  }
  return shape ? SWAP_FILES : text ? SWAP_FILES.slice(1) : [];
}
export const swapScripts = (base, files) => files.map((f) => `\n  <script src="${base}kit/${f}"></script>`).join('');
export function withSwapKit(html) {
  return String(html).replace(/<script src="([^"]*)kit\/scene-motion\.js"><\/script>(?:\s*<script src="[^"]*kit\/(?:MorphSVGPlugin\.min|scene-swap)\.js"><\/script>)*/, (all, base) => `<script src="${base}kit/scene-motion.js"></script>${swapScripts(base, SWAP_FILES)}`);
}
