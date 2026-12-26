// 124 漸隱：消失太快、換圖中間空一下（audit，只量新畫布）；P.retext 提早淡；空白畫布的記號
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEMPLATE, imp, hasChrome } from './helpers.mjs';

const R = await imp('lib/audit-rules.mjs'), AB = await imp('lib/audit-browser.mjs'), CF = await imp('lib/custom-fill.mjs'), A = await imp('audit.mjs');
let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fade124-')); });
after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const NEW = '<div id="xdx1-stage" data-autofit data-soft-exit></div>', OLD = '<div id="xdx1-stage" data-autofit></div>';

test('124 只量新畫布（舞台有 data-soft-exit）：之前做好的動畫一條都不報；太小的、聚焦微動不算', () => {
  const item = { id: 'x1', label: 'x1', start: 100 };
  const tw = (fade, o = {}) => ({ start: 3, end: 3.2, kind: 'change', gone: true, fade, targets: [{ key: 'a', desc: { id: 'card', cls: '', text: '', near: '' }, emph: false, box: [0, 0, 400, o.h || 300] }], ...o });
  const run = (html, tweens, gaps = []) => R.fadeFindings({ tweens }, { item, html, crowd: { gaps } }).map((x) => [x.level, x.rule, x.t]);
  const gap = [{ at: 5, len: 0.2, out: '#a', in: '#b' }];
  assert.deepEqual(run(OLD, [tw(0.1)], gap), []);
  assert.deepEqual(run(NEW, [tw(0.1)], gap), [['warn', 'swap-gap', 105], ['warn', 'fade-fast', 103]]);
  assert.deepEqual(run(NEW, [tw(0.2)]), []);
  assert.deepEqual(run(NEW, [tw(0.1, { h: 20 })]), [], '40 px 的小東西');
  assert.deepEqual(run(NEW, [tw(0.1, { role: 'focus' })]), []);
  assert.deepEqual(R.fadeFindings(null, { item, html: NEW }), []);
});

test('124 舊的提早退、新的進場時剛好退完，也算同位置換內容（不多算一個新元素）；早就退完的不算', () => {
  const t = (key, kind, start, end) => ({ start, end, kind, targets: [{ key, parentKey: 'p', box: [0, 0, 300, 100], chain: [], emph: false }] });
  const n = (outAt) => R.motionUnits({ tweens: [t('a', 'exit', outAt, outAt + 0.4), t('b', 'enter', 2, 2.3)] }).length;
  assert.deepEqual([n(1.6), n(2), n(1.2)], [0, 0, 1]);
});

test('124 空白畫布帶記號；之前的空白畫布（沒有記號）還是空白就換成新的，設計師動過的不動', () => {
  const lib = { customDir: path.join(TEMPLATE, 'custom'), icons: new Map() }, seg = { id: 'd01', type: 'custom', design: true, story: { idea: '一個構想' } };
  const file = path.join(dir, 'cf', 'compositions', 'x-design-d01.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = CF.blankFor(lib.customDir, seg, { stage: 'v2' });
  assert.match(before, /data-autofit>/);
  assert.doesNotMatch(before, /data-soft-exit/);
  const fill = () => { CF.materializeFills({ plan: { scenes: [{ ...seg }] }, outDir: path.join(dir, 'cf'), lib }); return fs.readFileSync(file, 'utf8'); };
  fs.writeFileSync(file, before);
  assert.match(fill(), /id="xdd01-stage" data-autofit data-soft-exit>/);
  const mine = before.replace(/<div id="xdd01-idea"[\s\S]*?<\/div>/, '<b id="xdd01-a">字</b>');
  fs.writeFileSync(file, mine);
  assert.equal(fill(), mine);
});

test('124 這幾條第一次驗收就要修（MUST_FIX）：消失太快、換圖中間空一下、主角讓位、卡片長高、閃一下就不見', () => {
  const rep = (rule) => A.nextLine({ only: ['d01'], segments: [{ id: 'd01', samples: [] }], errors: [], warnings: [], notes: [], findings: [{ id: 'd01', level: 'warn', rule }], sheets: [], nth: 1 });
  for (const [rule, name] of [['fade-fast', '消失太快'], ['swap-gap', '換圖中間空一下'], ['steady-yield', '主角讓位'], ['steady-grow', '卡片長高'], ['steady-flash', '閃一下就不見']]) assert.match(rep(rule), new RegExp(`用 edit 修掉「${name}」`));
});

const PIC = (id, c = '#c33') => `<svg id="${id}" viewBox="0 0 10 10"><rect width="10" height="10" fill="${c}"/></svg>`;
test('124 瀏覽器：0.2 秒 power2.in 抓得到、手冊教的寫法和 P.out 不報；換圖先退再進抓得到、P.swap 和「新的先出來」不報；整塊一起換、故事要的不報', async (t) => {
  if (!await hasChrome()) return t.skip('沒有 HyperFrames 的 Chrome');
  const d = path.join(dir, 'page');
  fs.mkdirSync(path.join(d, 'compositions'), { recursive: true });
  fs.mkdirSync(path.join(d, 'kit'), { recursive: true });
  for (const f of ['gsap.min.js', 'scene-motion.js']) fs.copyFileSync(path.join(TEMPLATE, 'kit', f), path.join(d, 'kit', f));
  const two = (x) => PIC(`${x}1`) + PIC(`${x}2`, '#36c');
  const seg = {
    a: ['<i id="a1"></i>', `tl.to('#a1', { opacity: 0, duration: 0.2, ease: 'power2.in' }, 2);`, ['fade-fast']],
    i: ['<i id="i1" data-allow-move></i>', `tl.to('#i1', { opacity: 0, duration: 0.05, ease: 'none' }, 2);`, []],
    b: ['<i id="b1"></i>', `tl.to('#b1', { opacity: 0, duration: 0.4, ease: 'sine.inOut' }, 2 - 0.4);`, []],
    c: ['<i id="c1"></i>', `P.out('#c1', 2);`, []],
    d: [two('d'), `tl.to('#d1', { opacity: 0, duration: 0.4, ease: 'sine.inOut' }, 1.6); tl.from('#d2', { opacity: 0, duration: 0.3, ease: 'power2.out' }, 2.1);`, ['swap-gap']],
    e: [two('e'), `P.swap('#e1', '#e2', 2);`, []],
    f: [two('f'), `tl.from('#f2', { opacity: 0, duration: 0.12, ease: 'none' }, 2); tl.to('#f1', { opacity: 0, duration: 0.1, ease: 'none' }, 2.1);`, []],
    g: [`<div id="g1">${PIC('g3')}</div>${PIC('g2', '#36c')}`, `tl.to('#g1', { opacity: 0, duration: 0.4, ease: 'sine.inOut' }, 1.6); tl.from('#g2', { opacity: 0, duration: 0.3 }, 2.1);`, []],
    h: [two('h').replace('id="h1"', 'id="h1" data-allow-move'), `tl.to('#h1', { opacity: 0, duration: 0.4, ease: 'sine.inOut' }, 1.6); tl.from('#h2', { opacity: 0, duration: 0.3 }, 2.1);`, []],
  };
  const ids = Object.keys(seg);
  fs.writeFileSync(path.join(d, 'index.html'), `<!doctype html><html><head><meta charset="UTF-8"><script src="kit/gsap.min.js"></script>
<script>window.__cues = { v: 1, fps: 30, cues: {}, segs: { ${ids.map((k) => `x${k}: { comp: 'x-${k}', start: 0, D: 5 }`).join(', ')} } };</script>
<script src="kit/scene-motion.js"></script></head><body>
<div id="main-root" data-composition-id="main" data-start="0" data-duration="5" data-width="1920" data-height="1080" data-fps="30">
${ids.map((k, i) => `<div id="el-x${k}" data-composition-id="x-${k}" data-composition-src="compositions/x-${k}.html" data-start="0" data-duration="5" data-track-index="${i + 1}" data-width="1920" data-height="1080"></div>`).join('\n')}
</div><script>(function(){ window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.set({}, {}, 5); window.__timelines['main'] = tl; })();</script></body></html>`);
  ids.forEach((k) => fs.writeFileSync(path.join(d, 'compositions', `x-${k}.html`), `<!doctype html><html><head><meta charset="UTF-8"></head><body><template id="x-${k}-template">
<style>#x-${k} i, #x-${k} svg { position: absolute; left: 400px; top: 300px; width: 300px; height: 300px; } #x-${k} i { background: #c33; } #x-${k} #g1 { position: absolute; left: 0; top: 0; width: 1200px; height: 800px; }</style>
<div id="x-${k}" data-composition-id="x-${k}" data-width="1920" data-height="1080" data-duration="5">${seg[k][0]}</div>
<script>(function () { const tl = gsap.timeline({ paused: true }); const P = SceneMotion(tl, document.getElementById('x-${k}')); ${seg[k][1]} window.__timelines['x-${k}'] = tl; })();</script></template></body></html>`));
  const S = await AB.openSession({ dir: d, chrome: AB.findChrome(), runtime: AB.findRuntime({}).file });
  try {
    await S.seek(2.5);
    const got = {}, want = {};
    for (const k of ids) {
      const at = { hostId: `el-x${k}`, compId: `x-${k}` };
      got[k] = R.fadeFindings(await S.motion(at), { item: { id: k, label: k, start: 0 }, html: NEW, crowd: await S.crowd(at) }).map((x) => x.rule);
      want[k] = seg[k][2];
    }
    assert.deepEqual(got, want);
  } finally { await S.close(); }
});
