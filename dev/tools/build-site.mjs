#!/usr/bin/env node
// 組 GitHub Pages 官網（作者維護用；剪片時不要跑）。只用 Node 22 內建模組。
//
//   node dev/tools/build-site.mjs [--out <資料夾>]     預設 _site（.github/workflows/pages.yml 用同一支）
//
// 網站根目錄＝dev/site/ 的首頁（含 og-image.jpg 分享預覽圖、llms.txt 給 AI 搜尋的摘要）＋產生的 sitemap.xml、llms-full.txt；情境庫與音效照 repo 的路徑放（shared/template/、shared/sfx/），
// 情境庫裡的 ../sfx/、../../NOTICE.md 這些相對連結才連得到。shared/template/ 的 tools/、vendor/ 不上網站。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { storyboardOptions } from '../../shared/template/tools/editor/server/storyboard-options.mjs';

const WS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const i = process.argv.indexOf('--out');
const out = path.resolve(WS, i > 0 && process.argv[i + 1] ? process.argv[i + 1] : '_site');
const MARK = '.nojekyll';   // 也是「這個資料夾是本工具產生的」記號：沒有它又不是空資料夾就不清空
const fail = (msg) => { process.stderr.write(`✖ ${msg}\n`); process.exit(1); };

if (WS === out || WS.startsWith(out + path.sep)) fail(`--out ${out} 是工作區或它的上層 → 換一個新資料夾，例如 _site`);
if (fs.existsSync(out) && fs.readdirSync(out).length && !fs.existsSync(path.join(out, MARK))) fail(`${out} 已經有檔案、不是這支工具產生的 → 換一個空資料夾`);
fs.rmSync(out, { recursive: true, force: true });

const TPL = path.join(WS, 'shared', 'template');
const SKIP = new Set(['tools', 'vendor']);
fs.cpSync(path.join(WS, 'dev', 'site'), out, { recursive: true });
// 構圖台存的預覽參考圖（preview/speaker-local.jpg、speaker-v-local.jpg）是創作者自己的畫面，不上官網
const LOCAL = /-local\.jpg$/;
fs.cpSync(TPL, path.join(out, 'shared', 'template'), { recursive: true, filter: (src) => !SKIP.has(path.relative(TPL, src).split(path.sep)[0]) && !LOCAL.test(src) });
fs.cpSync(path.join(WS, 'shared', 'sfx'), path.join(out, 'shared', 'sfx'), { recursive: true });
for (const f of ['NOTICE.md', 'LICENSE']) fs.copyFileSync(path.join(WS, f), path.join(out, f));
// 示範頁（dev/site/demo/ 的 Markdown 與 API 模擬層已在上面複製）：頁面直接用剪輯服務真正的 HTML、CSS、JS，只把絕對路徑改成官網的相對路徑
const UI = path.join(TPL, 'tools', 'editor'), DEMO = path.join(out, 'demo');
for (const f of ['editor.css', 'favicon.svg', 'cuts.js', 'storyboard.js', 'storyboard-md.mjs', 'flow.js', 'project-switch.js', 'project-switch.mjs']) fs.copyFileSync(path.join(UI, f), path.join(DEMO, f));
fs.writeFileSync(path.join(DEMO, 'options.json'), JSON.stringify(storyboardOptions(TPL)));
for (const page of ['cuts', 'storyboard']) {
  const html = fs.readFileSync(path.join(UI, `${page}.html`), 'utf8')
    .replaceAll('"/kit/', '"../shared/template/kit/').replaceAll('"/editor/', '"')
    .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="robots" content="noindex">')
    .replace('<script type="module" src="', '<script type="module" src="demo-api.js"></script>\n<script type="module" src="');
  if (!html.includes('demo-api.js')) fail(`${page}.html 找不到要接模擬層的 script → 確認 shared/template/tools/editor/${page}.html 還是用 <script type="module">`);
  fs.writeFileSync(path.join(DEMO, `${page}.html`), html);
}
fs.writeFileSync(path.join(out, MARK), '');   // GitHub Pages 不跑 Jekyll（底線開頭的檔案才不會被略過）

// 常見問題的結構化資料（FAQPage）從頁面上的 <details> 產生：看得到的文字和給搜尋引擎、AI 讀的永遠是同一份
const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const home = path.join(out, 'index.html');
let html = fs.readFileSync(home, 'utf8');
const faq = [...html.matchAll(/<details><summary><h3>([\s\S]*?)<\/h3><\/summary>([\s\S]*?)<\/details>/g)].map(([, q, a]) => ({ '@type': 'Question', name: text(q), acceptedAnswer: { '@type': 'Answer', text: text(a) } }));
if (!faq.length || !html.includes('"@graph": [')) fail('dev/site/index.html 找不到常見問題的 <details><summary><h3> 或 JSON-LD 的 "@graph": [ → 確認寫法沒有改掉');
html = html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/, (_, j) => {
  const ld = JSON.parse(j);
  ld['@graph'].push({ '@type': 'FAQPage', '@id': 'https://deanlin.net/auto-edit-workspace/#faq', inLanguage: 'zh-Hant', mainEntity: faq });
  return `<script type="application/ld+json">\n${JSON.stringify(ld)}\n</script>`;
});
fs.writeFileSync(home, html);

// 圖庫頁補上搜尋與分享用的描述。只補在官網這一份：kit/ 裡的檔案一改，既有專案就會被判定素材變了、整支重新輸出
const pics = path.join(out, 'shared', 'template', 'kit', 'pics-gallery.html');
html = fs.readFileSync(pics, 'utf8');
const title = html.match(/<title>(圖庫：(\d+) 個[^<]*)<\/title>/);
if (!title) fail('shared/template/kit/pics-gallery.html 的 <title> 不是「圖庫：N 個…」→ 照新的標題改這裡');
const desc = `影片動畫用的 ${title[2]} 個線稿圖示：電腦、文件、人物、商店、交通等常用物件，可以搜尋、照主色上色，免費用在你的影片。`;
fs.writeFileSync(pics, html.replace(title[0], `<title>${title[1]}｜auto-edit-workspace</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="https://deanlin.net/auto-edit-workspace/shared/template/kit/pics-gallery.html">
<meta property="og:title" content="${title[1]}">
<meta property="og:description" content="${desc}">
<meta property="og:image" content="https://deanlin.net/auto-edit-workspace/og-image.jpg">`));

// llms-full.txt：給 AI 一次讀完的全文（llms.txt 是摘要與連結）
const DOCS = ['README.md', 'PROMPTS.md', 'CONTENTS.md', 'shared/template/EDITOR.md'];
const REPO = 'https://github.com/dean9703111/auto-edit-workspace/blob/main/';
fs.writeFileSync(path.join(out, 'llms-full.txt'), DOCS.map((f) => `<!-- 來源：${REPO}${f} -->\n\n${fs.readFileSync(path.join(WS, f), 'utf8').trim()}\n`).join('\n---\n\n'));

// SEO：sitemap.xml（網址是 deanlin.net 的正式網址；github.io 會 301 轉過去）。robots.txt 要放在網域根目錄（deanlin.net 那個 repo），這裡不放
const SITE = 'https://deanlin.net/auto-edit-workspace/';
const today = new Date().toISOString().slice(0, 10);
const pages = [['', '1.0'], ['shared/template/', '0.8'], ['shared/template/fx/', '0.6'], ['shared/template/kit/pics-gallery.html', '0.6']];
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(([p, pr]) => `  <url><loc>${SITE}${p}</loc><lastmod>${today}</lastmod><priority>${pr}</priority></url>`).join('\n')}\n</urlset>\n`);

const show = (p) => (p.startsWith(WS + path.sep) ? path.relative(WS, p) : p);
let n = 0, bytes = 0;
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { n++; bytes += fs.statSync(p).size; } } };
walk(out);
console.log(`✔ 官網組好：${show(out)}（${n} 個檔、${(bytes / 1048576).toFixed(1)} MB）`);
console.log(`→ 本機預覽：用靜態伺服器開 ${show(out)}（例：python3 -m http.server -d ${show(out)} 8765），直接雙擊 index.html 的話 iframe 預覽可能被瀏覽器擋`);
