// 123 一次只動一處：換字先退再進（P.retext）、一個形狀變成另一個（P.shape）、audit 的「同時好幾處在動」「換字時新舊疊在一起」
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEMPLATE, imp, hasChrome } from './helpers.mjs';

const R = await imp('lib/audit-rules.mjs'), K = await imp('lib/swap-kit.mjs'), AB = await imp('lib/audit-browser.mjs');
let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap123-')); });
after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

test('123 有用到才載入：沒寫 P.retext、P.shape 的影片，<head> 和 kit 都不多東西', () => {
  const put = (n, js) => { fs.writeFileSync(path.join(dir, `${n}.html`), `<script>${js}</script>`); return { type: 'custom', file: `${n}.html` }; };
  const old = put('old', "P.swap('#a', '#b', 1);"), text = put('text', "P.retext('#a', '#b', 1);"), shape = put('shape', "P.shape('#a', '#b', 1);");
  assert.deepEqual(K.swapKitOf([old, { type: 'scene' }, { type: 'custom', file: '不存在.html' }], dir), []);
  assert.deepEqual(K.swapKitOf([old, text], dir), ['scene-swap.js']);
  assert.deepEqual(K.swapKitOf([text, shape], dir), ['MorphSVGPlugin.min.js', 'scene-swap.js'], '外掛要在前面');
  assert.equal(K.swapScripts('', []), '');
  for (const f of K.SWAP_FILES) assert.ok(fs.existsSync(path.join(TEMPLATE, 'kit', f)), f);
  // audit 送頁面時兩個都補上，已經有的不重複
  const head = '<script src="kit/scene-motion.js"></script>\n<script src="kit/illus.js"></script>', once = K.withSwapKit(head);
  assert.match(once, /scene-motion\.js"><\/script>\s*<script src="kit\/MorphSVGPlugin\.min\.js"><\/script>\s*<script src="kit\/scene-swap\.js"><\/script>\s*<script src="kit\/illus\.js">/);
  assert.equal(K.withSwapKit(once), once);
});

test('123 crowdFindings：2 處 ≥ 0.5 秒、3 處（有東西在移動）≥ 0.2 秒才提醒；一起退場、換顏色不算；換字疊 < 0.06 秒不報', () => {
  const item = { id: 'x1', label: 'x1', start: 100 };
  const frames = (from, to, list) => { const o = []; for (let t = from; t <= to + 1e-9; t += 1 / 15) o.push([t, list]); return o; };
  const run = (f, swaps = []) => R.crowdFindings({ frames: f, swaps }, { item }).map((x) => [x.level, x.rule, x.t]);
  const two = [['in', '甲'], ['mv', '乙']], three = [...two, ['in', '丙']];
  assert.deepEqual(run(frames(2, 2.6, two)).map((x) => x.slice(0, 2)), [['warn', 'crowd']]);
  assert.deepEqual(run(frames(2, 2.3, two)), []);
  assert.deepEqual(run(frames(2, 2.3, three)).map((x) => x[1]), ['crowd']);
  assert.deepEqual(run(frames(2, 2.3, [['in', '甲'], ['in', '乙'], ['in', '丙']])), [], '三個都只是淡入、又很短');
  assert.deepEqual(run(frames(2, 3, [['out', '甲'], ['out', '乙']])), [], '一起退場');
  assert.deepEqual(run(frames(2, 3, [['in', '甲'], ['col', '乙']])), [], '換顏色不算');
  assert.deepEqual(run([], [{ from: 3, to: 3.2, out: '舊', in: '新' }]), [['warn', 'swap-over', 103]]);
  assert.deepEqual(run([], [{ from: 3, to: 3.04, out: '舊', in: '新' }]), []);
  assert.deepEqual(R.crowdFindings(null, { item }), []);
});

const ICON = (id, d) => `<svg id="${id}" viewBox="0 0 24 24" width="200" height="200" fill="none" stroke="#000" stroke-width="2">${d}</svg>`;
const LOCK = '<rect class="stroke-draw" width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>', OPEN = '<rect class="stroke-draw" width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>', CHECK = '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>';
test('123 瀏覽器：P.retext 新舊不相疊（P.swap 會）；P.shape 從哪一秒跳都一樣；兩邊同時動抓得到、依序動不報', async (t) => {
  if (!await hasChrome()) return t.skip('沒有 HyperFrames 的 Chrome');
  const d = path.join(dir, 'page');
  fs.mkdirSync(path.join(d, 'compositions'), { recursive: true });
  fs.mkdirSync(path.join(d, 'kit'), { recursive: true });
  for (const f of ['gsap.min.js', 'scene-motion.js']) fs.copyFileSync(path.join(TEMPLATE, 'kit', f), path.join(d, 'kit', f));   // 沒放 scene-swap.js：audit 自己補
  const seg = {
    a: [`<b id="a1">模板</b><b id="a2">我的版本</b>`, `P.retext('#a1', '#a2', 2);`],
    b: [`<b id="b1">模板</b><b id="b2">我的版本</b>`, `P.swap('#b1', '#b2', 2);`],
    c: [ICON('c1', LOCK) + ICON('c2', OPEN) + ICON('c3', CHECK), `P.shape('#c1', '#c2', 1); P.shape('#c1', '#c3', 3);`],
    d: [`<i id="d1"></i><i id="d2" class="z"></i>`, `tl.from('#d1', { x: -300, duration: 0.8 }, 1); tl.from('#d2', { opacity: 0, y: 200, duration: 0.8 }, 1);`],
    f: [ICON('f1', LOCK) + ICON('f2', OPEN) + '<b id="f3">說明文字</b>', `P.shape('#f1', '#f2', 1, { dur: 0.8 }); tl.from('#f3', { x: 900, duration: 0.8 }, 1);`],
    e: [`<i id="e1"></i><i id="e2"></i>`, `tl.from('#e1', { x: -300, duration: 0.8 }, 1); tl.from('#e2', { opacity: 0, duration: 0.4 }, 2);`],
  };
  const ids = Object.keys(seg);   // d：兩塊不同的東西一起動；f：變形也算在動；e：一個動完再換另一個
  fs.writeFileSync(path.join(d, 'index.html'), `<!doctype html><html><head><meta charset="UTF-8"><script src="kit/gsap.min.js"></script>
<script>window.__cues = { v: 1, fps: 30, cues: {}, segs: { ${ids.map((k) => `x${k}: { comp: 'x-${k}', start: 0, D: 5 }`).join(', ')} } };</script>
<script src="kit/scene-motion.js"></script></head><body>
<div id="main-root" data-composition-id="main" data-start="0" data-duration="5" data-width="1920" data-height="1080" data-fps="30">
${ids.map((k, i) => `<div id="el-x${k}" data-composition-id="x-${k}" data-composition-src="compositions/x-${k}.html" data-start="0" data-duration="5" data-track-index="${i + 1}" data-width="1920" data-height="1080"></div>`).join('\n')}
</div><script>(function(){ window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.set({}, {}, 5); window.__timelines['main'] = tl; })();</script></body></html>`);
  ids.forEach((k) => fs.writeFileSync(path.join(d, 'compositions', `x-${k}.html`), `<!doctype html><html><head><meta charset="UTF-8"></head><body><template id="x-${k}-template">
<style>#x-${k} b { position: absolute; left: 400px; top: 300px; font-size: 100px; } #x-${k} i { position: absolute; top: 300px; width: 300px; height: 300px; background: #c33; } #x-${k} i:nth-child(1) { left: 400px; } #x-${k} i:nth-child(2) { left: 1200px; }</style>
<div id="x-${k}" data-composition-id="x-${k}" data-width="1920" data-height="1080" data-duration="5">${seg[k][0]}</div>
<script>(function () { const tl = gsap.timeline({ paused: true }); const P = SceneMotion(tl, document.getElementById('x-${k}')); ${seg[k][1]} window.__timelines['x-${k}'] = tl; })();</script></template></body></html>`));
  const S = await AB.openSession({ dir: d, chrome: AB.findChrome(), runtime: AB.findRuntime({}).file });
  try {
    await S.seek(2.5);
    const got = {};
    for (const k of ids) got[k] = R.crowdFindings(await S.crowd({ hostId: `el-x${k}`, compId: `x-${k}` }), { item: { id: k, label: k, start: 0 } }).map((x) => x.rule);
    assert.deepEqual(got, { a: [], b: ['swap-over'], c: [], d: ['crowd'], f: ['crowd'], e: [] });
    // 換字：每 0.02 秒看一次，兩組字不會同時看得到；停住時就是原本的字（位置、模糊都歸零）
    const look = () => S.evaluate(`['a1', 'a2'].map((i) => { const c = getComputedStyle(document.getElementById(i)); return [Number(c.opacity), c.transform, c.filter]; })`);
    for (let x = 1.6; x < 2.5; x += 0.02) { await S.seek(x); const [o, n] = await look(); assert.ok(Math.min(o[0], n[0]) < 0.02, `${x.toFixed(2)} 秒兩組字都看得到：${o[0]}／${n[0]}`); }
    // 124：舊的提早淡，at 那一刻剛好退完；退到一半還看得到，不是啪一下不見
    await S.seek(1.86); assert.ok((await look())[0][0] > 0.3 && (await look())[0][0] < 0.8, '1.86 秒舊的淡到一半');
    await S.seek(4);
    const end = (await look())[1];
    assert.equal(end[0], 1);
    assert.match(end[1], /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
    assert.match(end[2], /^(none|blur\(0px\))$/);
    // 變形：照順序播和亂跳，路徑一字不差；最後真的變了；目標自己不露出來
    const at = async (x) => { await S.seek(x); return S.evaluate(`document.querySelector('#c1 path').getAttribute('d')`); };
    const times = [0, 0.9, 1.1, 1.3, 1.5, 2.4, 3.1, 3.3, 3.5, 4.8], A = {};
    for (const x of times) A[x] = await at(x);
    for (const x of [3.3, 0.9, 4.8, 1.3, 2.4, 0, 3.5, 1.1, 3.1, 1.5]) assert.equal(await at(x), A[x], `${x} 秒`);
    assert.equal(new Set([A[0], A[1.3], A[2.4], A[3.3], A[4.8]]).size, 5);
    assert.deepEqual(await S.evaluate(`['c1', 'c2', 'c3'].map((i) => getComputedStyle(document.getElementById(i)).display === 'none')`), [false, true, true]);
    assert.equal(await S.evaluate(`document.querySelectorAll('#c1 path, #c1 rect').length`), 1, '好幾條線併成一條再變');
    assert.deepEqual(await S.cueErrors(), []);
  } finally { await S.close(); }
});
