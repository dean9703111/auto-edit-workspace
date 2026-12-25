#!/usr/bin/env node
// 官網首頁的字體子集（作者維護用；剪片時不要跑）。首頁文字改多了再跑一次。
//
//   node dev/tools/site-font.mjs
//
// 完整的思源黑體＋Google Sans Flex 共 6.7 MB，首頁只用到其中一千多個字：抽出來存成 dev/site/fonts/*.woff2，並把字的範圍寫回 dev/site/fonts.css。
// 之後首頁多了新的字也不會破：fonts.css 還留著完整字體，瀏覽器遇到子集沒有的字才去下載它。
// 需要 pyftsubset（brew install fonttools）；WOFF2 的壓縮用 Node 內建的 brotli，不用另外裝 Python 套件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = path.join(WS, 'dev', 'site'), KIT = path.join(WS, 'shared', 'template', 'kit', 'fonts'), OUT = path.join(SITE, 'fonts');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-font-'));
const nodeZ = (fn) => `subprocess.run([${JSON.stringify(process.execPath)}, "-e", ${JSON.stringify(`const z=require('node:zlib'),c=[];process.stdin.on('data',d=>c.push(d)).on('end',()=>process.stdout.write(z.${fn}(Buffer.concat(c))))`)}], input=bytes(data), stdout=subprocess.PIPE, check=True).stdout`;
fs.writeFileSync(path.join(tmp, 'brotli.py'), `import subprocess\nMODE_FONT = 2\nerror = Exception\ndef compress(data, *a, **k):\n    return ${nodeZ('brotliCompressSync')}\ndef decompress(data, *a, **k):\n    return ${nodeZ('brotliDecompressSync')}\n`);
const py = (cmd, args) => execFileSync(cmd, args, { env: { ...process.env, PYTHONPATH: tmp }, stdio: ['ignore', 'inherit', 'inherit'] });

const chars = [...new Set(fs.readFileSync(path.join(SITE, 'index.html'), 'utf8'))].map((c) => c.codePointAt(0)).filter((c) => c >= 0x20);
// 這個字體有哪些字（ttx 印出的 cmap 表）
const has = (file) => {
  const xml = execFileSync('fonttools', ['ttx', '-q', '-t', 'cmap', '-o', '-', file], { env: { ...process.env, PYTHONPATH: tmp }, maxBuffer: 1 << 28, encoding: 'utf8' });
  return new Set([...xml.matchAll(/code="(0x[0-9a-f]+)"/g)].map((m) => Number(m[1])));
};
const FLEX = path.join(KIT, 'GoogleSansFlex-VF.woff2'), TC = path.join(KIT, 'NotoSansTC-VF.woff2');
const inFlex = has(FLEX), inTc = has(TC);
const ascii = Array.from({ length: 0x7f - 0x20 }, (_, i) => 0x20 + i);
// 和網頁的字體順序一樣：Google Sans Flex 有的字給它，剩下的給思源黑體；兩個都沒有的符號（▶ 之類）用系統字體，不放進範圍，免得瀏覽器為了找它去下載完整字體
const latin = [...new Set([...ascii, ...chars.filter((c) => inFlex.has(c))])].sort((a, b) => a - b);
const cjk = chars.filter((c) => !latin.includes(c) && inTc.has(c)).sort((a, b) => a - b);
const range = (list) => { const out = []; for (const c of list) { const l = out.at(-1); if (l && c === l[1] + 1) l[1] = c; else out.push([c, c]); } return out.map(([a, b]) => `U+${a.toString(16)}${b > a ? `-${b.toString(16)}` : ''}`).join(','); };
fs.mkdirSync(OUT, { recursive: true });
const flex = path.join(tmp, 'flex.ttf');
// 首頁只用到粗細和自動的光學尺寸（opsz），其他軸固定在預設值
py('fonttools', ['varLib.instancer', FLEX, 'wdth=drop', 'slnt=drop', 'ROND=drop', '-q', '-o', flex]);
const subset = (src, list, name) => py('pyftsubset', [src, `--unicodes=${range(list)}`, '--flavor=woff2', '--layout-features=*', `--output-file=${path.join(OUT, name)}`]);
subset(flex, latin, 'home-latin.woff2');
subset(TC, cjk, 'home-tc.woff2');

const full = 'shared/template/kit/fonts';
fs.writeFileSync(path.join(SITE, 'fonts.css'), `/* node dev/tools/site-font.mjs 產生，不要手改。子集沒有的字才會用到後面的完整字體（SIL OFL 1.1） */
@font-face { font-family: "Noto Sans TC"; src: url("${full}/NotoSansTC-VF.woff2") format("woff2"); font-weight: 100 900; font-display: swap; unicode-range: U+2e80-9fff,U+f900-faff,U+ff00-ffef,U+20000-2ffff; }
@font-face { font-family: "Noto Sans TC"; src: url("fonts/home-tc.woff2") format("woff2"); font-weight: 100 900; font-display: swap; unicode-range: ${range(cjk)}; }
@font-face { font-family: "Google Sans Flex"; src: url("fonts/home-latin.woff2") format("woff2"); font-weight: 100 1000; font-display: swap; unicode-range: ${range(latin)}; }
`);
for (const f of ['home-latin.woff2', 'home-tc.woff2']) console.log(`✔ dev/site/fonts/${f} ${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0)} KB`);
fs.rmSync(tmp, { recursive: true, force: true });
