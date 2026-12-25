// 095 區塊輸出（lib/blocks.mjs）：完成影片以段落的起點切成區塊，每塊各自 render、照內容存檔，改一段只重畫那一塊。
// 這一支也收 2026-12-04 EP2 輸出失敗找到的原因：底片加了分段音量（edit.gains 的 data-volume）之後聲音被判成不能單獨做，
// 長片退回整支一次 render，跑了 4 小時 52 分卡在最後一格；同一個屬性也讓「沿用上一支的畫面」整支重來。
// renderBlocks 用假的 render（ffmpeg 直接產生那段的片段）測流程：只畫沒有的、失敗留著下次接著做、片長變了後面的照搬。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp, fixture } from './helpers.mjs';

process.env.AUTO_EDIT_AUDIO_MIX = 'hf';   // 假的 render 產生聲音（直接混在 audiomix.test.mjs）
const B = await imp('lib/blocks.mjs');
const I = await imp('lib/incremental.mjs');
const TM = await imp('lib/timemap.mjs');
const AM = await imp('lib/audiomix.mjs');

const ffmpegOk = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffSkip = ffmpegOk ? false : '要 ffmpeg';
const r3 = (x) => Math.round(x * 1000) / 1000;

// ---------- 假的主合成 ----------

// 六段（兩章）＋一段錄影（mlayer）＋章節角標＋轉場色帶＋底片位移＋字幕。gap：{ at, d }＝片子第 at 秒起剪掉 d 秒（後面全部往前搬）
const SEGS = [['s0101', 2, 18], ['x0102', 20, 20], ['m0103', 40, 20], ['s0201', 60, 20], ['x0202', 80, 20], ['s0203', 100, 18]];
function film({ gap = null, vol = false, side = null, capText = '第三句', footSplit = false, extraTween = '' } = {}) {
  const d = gap ? gap.d : 0;
  const T = (t) => (gap && t >= gap.at ? r3(t - d) : t);
  const D = r3(120 - d);
  const dur = (s, len) => r3(T(s + len) - T(s));
  // 底片：剪掉的地方切成兩支；vol＝其中一段調了音量（切法不同、畫面一樣）
  let foot;
  if (gap) foot = `<video id="rough" src="assets/rough.mp4" data-start="0" data-duration="${gap.at}" data-media-start="0" data-track-index="0" data-has-audio="true" playsinline></video><video id="rough-2" src="assets/rough.mp4" data-start="${gap.at}" data-duration="${r3(D - gap.at)}" data-media-start="${r3(gap.at + d)}" data-track-index="0" data-has-audio="true" playsinline></video>`;
  else if (vol || footSplit) foot = `<video id="rough" src="assets/rough.mp4" data-start="0" data-duration="50" data-media-start="0" data-track-index="0" data-has-audio="true" playsinline></video><video id="rough-2" src="assets/rough.mp4" data-start="50" data-duration="5" data-media-start="50" data-track-index="0" ${vol ? 'data-has-audio="true" data-volume="1.365"' : 'muted'} playsinline></video><video id="rough-3" src="assets/rough.mp4" data-start="55" data-duration="65" data-media-start="55" data-track-index="0" data-has-audio="true" playsinline></video>`;
  else foot = `<video id="rough" src="assets/rough.mp4" data-start="0" data-duration="${D}" data-media-start="0" data-track-index="0" data-has-audio="true" playsinline></video>`;
  const hosts = SEGS.map(([id, s, len], i) => (id[0] === 'm'
    ? `<div id="el-${id}" class="mlayer" style="z-index:30">\n<div id="mbg-${id}" class="clip mbg" data-start="${T(s)}" data-duration="${dur(s, len)}" data-track-index="${10 + i}"></div>\n<video id="mv-${id}" src="assets/media/rec.mp4" data-start="${T(s)}" data-duration="${dur(s, len)}" data-media-start="3" data-track-index="${20 + i}" muted playsinline></video>\n<div id="fo-${id}" class="mfo"></div>\n</div>`
    : `<div id="el-${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${T(s)}" data-duration="${dur(s, len)}" data-track-index="${10 + i}"></div>`)).join('\n');
  const tw = SEGS.map(([id, s]) => (id[0] === 'm'
    ? `  { const M = SceneMotion(tl, document.getElementById('el-${id}'));\n    M.dim('#fo-${id}', ${T(s + 2)}, { to: 0.5 });\n  }\n  MediaKit.lens(tl, '#mbg-${id}', '#mbg-${id} img', [0,1,2], ${T(s + 5)}, 2);\n  tl.fromTo('#mbg-${id}', { opacity: 0 }, { opacity: 1, duration: 0.3 }, ${T(s)});`
    : `  tl.fromTo('#el-${id}', { opacity: 0 }, { opacity: 1, duration: 0.3 }, ${T(s)});`)).join('\n');
  const sideTw = side ? `  tl.fromTo('#footage', { x: 0 }, { x: 480, duration: 0.7, ease }, ${T(side)});\n  tl.fromTo('#footage', { x: 480 }, { x: 0, duration: 0.7, ease, immediateRender: false }, ${T(side + 10)});` : '';
  const cues = { v: 1, cues: { 1: [T(2), T(8)], 2: [T(20), T(30)], 3: [T(62), T(70)], 4: [T(101), T(110)] }, segs: Object.fromEntries(SEGS.map(([id, s, len]) => [id, { start: T(s), D: dur(s, len), refs: { a: T(s + 1) } }])) };
  const index = `<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="kit/brand.css"><script>window.__cues = ${JSON.stringify(cues)};</script></head>
<body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${D}" data-width="1920" data-height="1080">
<div id="footage">${foot}</div>
<div id="chb">
<div id="chb-1" data-chapter-badge="${T(2)}–${T(60)}"><div id="chb-1-n1">第一章</div></div>
<div id="chb-2" data-chapter-badge="${T(60)}–${T(118)}"><div id="chb-2-n1">第二章</div></div>
</div>
<i id="tx0a"></i><i id="tx0b"></i>
${hosts}
<div id="el-captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${D}" data-track-index="9"></div>
<audio id="sfx0" src="assets/sfx/a.wav" data-start="${T(61)}" data-track-index="90" data-volume="0.5"></audio>
</div>
<script>
(function () {
  window.__timelines = window.__timelines || {};
  const tl = gsap.timeline({ paused: true });
  const ease = SceneMotion.pushEase;
  const P = SceneMotion(tl, document.getElementById('chb'));
${tw}
  tl.fromTo('#tx0a', { x: 1920 }, { x: -198, duration: 0.62, ease: 'expo.inOut' }, ${T(60)});
  tl.fromTo('#tx0b', { x: 2070 }, { x: -48, duration: 0.62, ease: 'expo.inOut' }, ${T(60)});
  P.wipe('#chb-1-n1', ${T(2)}, { dir: 'right', dur: 0.35 });
  P.wipeOut('#chb-1-n1', ${T(59.5)}, { dir: 'right', dur: 0.25 });
  P.wipe('#chb-2-n1', ${T(60)}, { dir: 'right', dur: 0.35 });
${sideTw}
${extraTween}
  tl.set({}, {}, ${D});
  window.__timelines['main'] = tl;
})();
</script>
</body></html>
`;
  const caps = [['第一句', 2, 8], ['第二句', 20, 30], [capText, 62, 70], ['第四句', 101, 110]];
  const captions = `<template id="captions-template"><div id="captions" data-composition-id="captions" data-duration="${D}"><style>.cg{color:#fff}</style>
${caps.map(([t], i) => `<div class="cg" id="cg-${i}" style="opacity:0">${t}</div>`).join('\n')}
<script>
const tl = gsap.timeline({ paused: true });
${caps.map(([, a, b], i) => `  tl.set('#cg-${i}', { opacity: 1 }, ${T(a)});\n  tl.set('#cg-${i}', { opacity: 0 }, ${T(b)});`).join('\n')}
  tl.set({}, {}, ${D});
</script></div></template>`;
  return { index, captions, D };
}
const SIGS = { 'kit/brand.css': 'k1', 'hyperframes.json': 'h1', 'assets/rough.mp4': '100:1', 'assets/media/rec.mp4': '50:1', 'compositions/captions.html': 'c1', ...Object.fromEntries(SEGS.filter(([id]) => id[0] !== 'm').map(([id]) => [`compositions/${id}.html`, `sig-${id}`])) };
const state = (o = {}, sigs = {}) => { const f = film(o); return { v: 1, quality: 'looks', fps: 30, hf: '0.9.28', index: f.index, captions: f.captions, sigs: { ...SIGS, ...sigs } }; };
const OPT = { target: 30, max: 50, min: 10 };
const keysOf = (st) => { const { blocks } = B.planBlocks(st.index, OPT); const keys = B.blockKeys(st, blocks); return blocks.map((b, i) => ({ ...b, key: keys[i] })); };
const changed = (a, b) => b.filter((x) => !a.some((y) => y.key === x.key)).map((x) => x.ids[0]);

// ---------- 2026-12-04 的失敗原因 ----------

test('失敗原因 1：底片分段調音量（data-volume）聲音照樣能單獨做，長片才不會退回整支一次 render', () => {
  const st = state({ vol: true });
  const plan = I.audioOnlyHtml(st.index);
  assert.ok(plan, '以前這裡是 null → 「不分段，整支一次輸出」');
  assert.match(plan.html, /<audio id="rough-2" src="\.\.\/assets\/rough\.mp4"[^>]* data-volume="1\.365"><\/audio>/, 'HyperFrames 那條路：音量跟著換成 <audio>');
  const tracks = plan.mix;
  assert.ok(Array.isArray(tracks), '直接混（audiomix）認得每一軌');
  assert.equal(tracks.find((t) => t.id === 'rough-2').volume, 1.365);
  assert.equal(tracks.find((t) => t.id === 'rough').volume, 1);
  // 音量超過 2 倍直接混不做（交給 HyperFrames），但還是「能單獨做」
  const loud = I.audioOnlyHtml(st.index.replace('data-volume="1.365"', 'data-volume="2.5"'));
  assert.ok(loud && loud.mix === null);
  assert.equal(AM.mixTracks(['<audio id="a" src="a.wav" data-start="1" data-volume="2.5"></audio>']), null);
  // 錄影段自己帶聲音還是不行（聲音跟著那一段的畫面走）
  assert.equal(I.audioOnlyHtml(st.index.replace('data-media-start="3" data-track-index="22" muted', 'data-media-start="3" data-track-index="22" data-has-audio="true"')), null);
});

test('失敗原因 2：只是底片的音量切法不同，「沿用上一支的畫面」不再判成底片的設定變了', () => {
  const a = film(), b = film({ vol: true });
  const map = TM.buildMap(a.index, b.index, { fps: 30 });
  assert.equal(map.full, undefined, '以前回「底片的設定變了」→ 整支重新輸出');
  assert.deepEqual(map.pieces.map((p) => [p.o1, p.o2, p.d]), [[0, 120, 0]]);
  const d = I.diffStates(state(), state({ vol: true }));
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, [], '畫面不用重畫');
  assert.equal(d.audio, true, '聲音重混');
});

// ---------- 區塊怎麼切 ----------

test('planBlocks：落在段落起點；每一章從頭算；太長的再切、太短的尾巴併掉', () => {
  const { blocks, film: D } = B.planBlocks(film().index, OPT);
  assert.equal(D, 120);
  assert.deepEqual(blocks.map((b) => [b.t0, b.t1]), [[0, 40], [40, 60], [60, 100], [100, 120]]);
  assert.deepEqual(blocks.map((b) => b.ids), [['s0101', 'x0102'], ['m0103'], ['s0201', 'x0202'], ['s0203']]);
  // 尾巴不到 min：併進前一塊
  assert.deepEqual(B.planBlocks(film().index, { target: 20, max: 80, min: 25 }).blocks.map((b) => [b.t0, b.t1]), [[0, 20], [20, 40], [40, 60], [60, 80], [80, 120]]);
  // 換章但前一塊還不到 min：不切
  assert.deepEqual(B.planBlocks(film().index, { target: 30, max: 80, min: 25 }).blocks.map((b) => [b.t0, b.t1]), [[0, 40], [40, 80], [80, 120]]);
  // 一塊超過上限：從那一塊的起點每 max−20 秒切一刀
  const long = B.planBlocks(film().index, { target: 500, max: 50, min: 10 }).blocks.map((b) => [b.t0, b.t1]);
  assert.deepEqual(long, [[0, 30], [30, 60], [60, 90], [90, 120]]);
  for (const [a, b] of long) assert.ok(b - a <= 50);
  // 環境變數調大小
  assert.deepEqual(B.envBlockOpts({ AUTO_EDIT_BLOCK_SEC: '90' }), { target: 90, max: 120, min: 20 });
  assert.deepEqual(B.envBlockOpts({ AUTO_EDIT_BLOCK_SEC: '6' }), { target: 6, max: 8, min: 1 });
  assert.deepEqual(B.envBlockOpts({}), {});
  assert.deepEqual(B.planBlocks(film().index, B.envBlockOpts({ AUTO_EDIT_BLOCK_SEC: '45' })).blocks.map((b) => [b.t0, b.t1]), [[0, 60], [60, 120]]);
  // 前面剪掉 1.5 秒：區塊跟著段落走（後面每一塊的起點都早 1.5 秒），切法不變
  const cut = B.planBlocks(film({ gap: { at: 30, d: 1.5 } }).index, OPT).blocks;
  assert.deepEqual(cut.map((b) => [b.t0, b.t1]), [[0, 38.5], [38.5, 58.5], [58.5, 98.5], [98.5, 118.5]]);
});

// ---------- 內容鍵 ----------

test('blockKeys：改一段只有那一塊的鍵會變；聲音的改動不算；kit 變了全部重畫', () => {
  const base = keysOf(state());
  assert.equal(new Set(base.map((b) => b.key)).size, 4);
  assert.deepEqual(keysOf(state()).map((b) => b.key), base.map((b) => b.key), '同樣的內容算兩次一樣');
  // 改一段的合成檔
  assert.deepEqual(changed(base, keysOf(state({}, { 'compositions/x0202.html': 'new' }))), ['s0201']);
  // 換一支錄影素材（同名換內容）
  assert.deepEqual(changed(base, keysOf(state({}, { 'assets/media/rec.mp4': '51:2' }))), ['m0103']);
  // 改一句字幕
  assert.deepEqual(changed(base, keysOf(state({ capText: '第三句改了' }))), ['s0201']);
  // 那一段多了一個動畫
  assert.deepEqual(changed(base, keysOf(state({ extraTween: "  tl.to('#el-x0102', { opacity: 0.5, duration: 0.2 }, 35);" }))), ['s0101']);
  // 一段把講者推到旁邊（底片位移）：只有那 10 秒所在的區塊
  assert.deepEqual(changed(base, keysOf(state({ side: 82 }))), ['s0201']);
  // 聲音：底片切成幾支、哪幾支出聲、音量多少都不影響畫面
  assert.deepEqual(changed(base, keysOf(state({ vol: true }))), []);
  assert.deepEqual(changed(base, keysOf(state({ footSplit: true }))), [], '疊上去的補錄把原本那一句切成不出聲的一支');
  // 整支共用的東西
  assert.equal(changed(base, keysOf(state({}, { 'kit/brand.css': 'k2' }))).length, 4);
  assert.equal(changed(base, keysOf({ ...state(), quality: 'draft' })).length, 4);
  assert.equal(changed(base, keysOf(state({}, { 'assets/rough.mp4': '100:2' }))).length, 4, '底片檔重做過');
  // 用哪一種瀏覽器截圖算進去（extra）
  const { blocks } = B.planBlocks(state().index, OPT);
  assert.notDeepEqual(B.blockKeys(state(), blocks, { extra: 'native' }), B.blockKeys(state(), blocks, { extra: 'shell' }));
});

test('blockKeys：動畫裡用字串接出來的檔名，以它開頭的檔都算進那一塊；掛在常駐元素上的動畫區塊每一塊都算', () => {
  // EP2 s0105：im.setAttribute('href', 'assets/gen/s0105-f' + kind + '.png')——路徑只抓得到前半，原本算成「沒有這個檔」，換圖不會重畫
  const comp = { 'compositions/x0202.html': "<script>im.setAttribute('href', 'assets/gen/x0202-f' + kind + '.png');</script><p>影片放 assets/camera</p>" };
  const withFiles = (st) => { const { blocks } = B.planBlocks(st.index, OPT); const keys = B.blockKeys(st, blocks, { readFile: (f) => comp[f] ?? null }); return blocks.map((b, i) => ({ ...b, key: keys[i] })); };
  const gen = { 'assets/gen/x0202-fng.png': '10:1', 'assets/gen/x0202-ftalk.png': '11:1', 'assets/gen/s0203-a.png': '12:1' };
  const base = withFiles(state({}, gen));
  assert.deepEqual(changed(base, withFiles(state({}, { ...gen, 'assets/gen/x0202-fng.png': '10:2' }))), ['s0201'], '同名換了一張圖');
  assert.deepEqual(changed(base, withFiles(state({}, { ...gen, 'assets/gen/x0202-fpause.png': '9:1' }))), ['s0201'], '多了一張');
  assert.deepEqual(changed(base, withFiles(state({}, { ...gen, 'assets/gen/s0203-a.png': '12:2' }))), [], '沒有人引用的檔不算');
  // 沒有任何檔以它開頭（畫面上的字剛好長得像路徑）：照舊，鍵和沒有這條規則時一樣
  const plain = { 'compositions/x0202.html': '<p>影片放 assets/camera</p>' };
  const { blocks } = B.planBlocks(state().index, OPT);
  const k1 = B.blockKeys(state(), blocks, { readFile: (f) => plain[f] ?? null, debug: true });
  assert.ok(k1.some((d) => d.parts.nodes.some(([, deps]) => deps.includes('assets/camera=none'))));
  // 動畫區塊掛在不屬於任何段落的元素上（章節角標）：以前整段被丟掉，現在每一塊都算
  const loose = "  { const M = SceneMotion(tl, document.getElementById('chb'));\n    M.dim('#chb-1', 30, { to: 0.5 });\n  }";
  assert.equal(changed(base, withFiles(state({ extraTween: loose }, gen))).length, 4);
  const loose2 = loose.replace('to: 0.5', 'to: 0.8');
  assert.equal(changed(withFiles(state({ extraTween: loose }, gen)), withFiles(state({ extraTween: loose2 }, gen))).length, 4);
});

test('blockKeys：前面剪掉一段，剪點所在的那一塊重畫，後面的區塊整塊往前搬、鍵不變', () => {
  const base = keysOf(state());
  const cut = keysOf(state({ gap: { at: 30, d: 1.3 } }));
  assert.deepEqual(changed(base, cut), ['s0101'], '只有剪點所在的那一塊');
  for (const id of ['m0103', 's0201', 's0203']) {
    const a = base.find((b) => b.ids[0] === id), b = cut.find((x) => x.ids[0] === id);
    assert.equal(a.key, b.key, `${id} 那一塊`);
    assert.equal(r3(a.t0 - b.t0), 1.3);
  }
  // 不是整格的長度（0.695 秒＝20.85 格）也一樣
  assert.deepEqual(changed(base, keysOf(state({ gap: { at: 70, d: 0.695 } }))), ['s0201']);
  // debug：查「為什麼這一塊要重畫」
  const { blocks } = B.planBlocks(state().index, OPT);
  const dbg = B.blockKeys(state(), blocks, { debug: true });
  assert.equal(dbg[1].parts.len, 20);
  assert.deepEqual(dbg[1].parts.foot, [[0, 20, 40, 1]], '底片：離區塊起點幾秒、從底片第幾秒');
  assert.equal(dbg[1].parts.nodes.length, 1);
  assert.match(dbg[1].parts.nodes[0][0], /data-start="0"/, '節點的時間換成離區塊起點幾秒');
  assert.ok(dbg[1].parts.tweens[0].some((l) => /M\.dim\('#fo-m0103', 2,/.test(l)), '錄影段 { const M … } 裡的動畫歸給那一段');
});

test('mmss：四捨五入到整秒再拆成分秒（EP2 的回報印過「1:60–3:04」）', () => {
  assert.equal(B.mmss(119.9), '2:00');
  assert.equal(B.mmss(119.4), '1:59');
  assert.equal(B.mmss(59.5), '1:00');
  assert.equal(B.mmss(0), '0:00');
  assert.equal(B.mmss(3093.8), '51:34');
});

// ---------- 哪幾塊沿用 ----------

test('layoutBlocks：鍵相同、位置差不到一格就沿用；差太多、最後一塊對不上片尾就重畫；沿用的誤差不累積', () => {
  const blocks = [{ t0: 0, t1: 40, key: 'a' }, { t0: 40, t1: 60.05, key: 'b' }, { t0: 60.05, t1: 100, key: 'c' }];
  const frames = 3000;
  // 沒有存檔：照整支的格線（下一塊起點無條件進位到整格）
  const cold = B.layoutBlocks(blocks, [], { frames });
  assert.deepEqual(cold.map((x) => [x.S, x.E, !!x.use]), [[0, 1200, false], [1200, 1802, false], [1802, 3000, false]]);
  assert.equal(cold[2].phi, 0.5, '第三塊第一格比起點晚半格');
  const entries = cold.map((x, i) => ({ file: `f${i}`, key: x.key, n: x.E - x.S, phi: x.phi, size: 1 }));
  // 一樣的內容：全部沿用，位置一模一樣
  assert.deepEqual(B.layoutBlocks(blocks, entries, { frames }).map((x) => [x.S, x.E, x.use?.file]), [[0, 1200, 'f0'], [1200, 1802, 'f1'], [1802, 3000, 'f2']]);
  // 第一塊改了、短了 0.02 秒（0.6 格）：後面兩塊整塊搬 1 格，誤差 0.4 格，沿用
  const moved = [{ t0: 0, t1: 39.98, key: 'a2' }, { t0: 39.98, t1: 60.03, key: 'b' }, { t0: 60.03, t1: 99.98, key: 'c' }];
  const lay = B.layoutBlocks(moved, entries, { frames: 3000 });
  assert.deepEqual(lay.map((x) => [x.S, x.E, x.use?.file ?? null]), [[0, 1200, null], [1200, 1802, 'f1'], [1802, 3000, 'f2']]);
  assert.equal(lay[1].phi, 0.6);
  // 最後一塊沿用的話到不了片尾（片尾多了一格）：重畫
  assert.deepEqual(B.layoutBlocks(moved, entries, { frames: 3001 }).map((x) => [x.S, x.E, x.use?.file ?? null]), [[0, 1200, null], [1200, 1802, 'f1'], [1802, 3001, null]]);
  assert.ok(Math.abs(lay[1].phi - entries[1].phi) <= 1);
  // 鍵相同但位置差超過一格：重畫
  const far = [{ file: 'x', key: 'b', n: 602, phi: 1.6, size: 1 }];
  assert.equal(B.layoutBlocks(blocks, far, { frames })[1].use, null);
  // 第一格落在起點之前的存檔（前一塊的最後一瞬間也畫進去了）：前一塊的鍵要一樣才用
  const lead = [{ file: 'y', key: 'b', n: 602, phi: 0, size: 1, prev: 'zzz' }];
  assert.equal(B.layoutBlocks(blocks, lead, { frames })[1].use, null);
  assert.equal(B.layoutBlocks(blocks, [{ ...lead[0], prev: 'a' }], { frames })[1].use.file, 'y');
  // 同一個鍵有兩個存檔：挑位置最接近的
  const two = [{ file: 'p', key: 'c', n: 1198, phi: 1.2, size: 1 }, { file: 'q', key: 'c', n: 1198, phi: 0.5, size: 1 }];
  assert.equal(B.layoutBlocks(blocks, two, { frames })[2].use.file, 'q');
});

// ---------- 時間窗瘦身 ----------

test('slimWindow：窗外的錄影段連元素和動畫一起拿掉；窗內的原樣留著。captionsWindow：只留窗內的字幕', () => {
  const { index, captions } = film();
  const pruned = I.pruneIndex(index, 70, 100).html;
  assert.match(pruned, /id="el-m0103"/, 'pruneIndex 把窗外的錄影段留著（只拿掉影片）');
  const slim = B.slimWindow(pruned, 70, 100);
  assert.ok(slim.removed >= 3);
  assert.doesNotMatch(slim.html, /el-m0103|mbg-m0103|fo-m0103/, '元素、{ const M … } 區塊、MediaKit.lens、tl.fromTo 都拿掉');
  assert.match(slim.html, /tl\.fromTo\('#el-s0201'/);
  assert.match(slim.html, /P\.wipe\('#chb-2-n1'/);
  assert.equal((slim.html.match(/^\s*\}\s*$/gm) || []).length, 0, '區塊的結尾 } 也一起拿掉');
  I.parseIndex(slim.html);   // 還是看得懂的主合成
  assert.match(slim.html, /window\.__timelines\['main'\] = tl;/);
  // 窗內有錄影段：不動
  const inWin = I.pruneIndex(index, 40, 60).html;
  assert.equal(B.slimWindow(inWin, 40, 60).html, inWin);
  assert.equal(B.slimWindow(inWin, 40, 60).removed, 0);
  // 字幕
  const cap = B.captionsWindow(captions, 60, 100);
  assert.match(cap, /id="cg-2"/);
  assert.doesNotMatch(cap, /id="cg-0"|id="cg-1"|'#cg-0'|'#cg-1'/);
  assert.doesNotMatch(cap, /id="cg-3"/, '窗外 1 秒以上的不留');
  assert.match(cap, /tl\.set\('#cg-2', \{ opacity: 1 \}, 62\);/, '時間不動');
  assert.match(cap, /tl\.set\(\{\}, \{\}, 120\);/);
  assert.match(B.captionsWindow(captions, 60, 100.5), /id="cg-3"/, '前後多留 1 秒');
});

// ---------- 原生瀏覽器 ----------

test('nativeBrowser：Windows ARM64 才找系統的 Chrome／Edge，而且要是 ARM64 版；指定過、關掉就不找', () => {
  const env = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\L' };
  const chrome = path.join('C:\\PF', 'Google', 'Chrome', 'Application', 'chrome.exe'), edge = path.join('C:\\PF86', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  const on = { env, platform: 'win32', arch: 'arm64' };
  assert.equal(B.nativeBrowser({ ...on, exists: (f) => f === chrome, machineOf: () => 0xaa64 }), chrome);
  assert.equal(B.nativeBrowser({ ...on, exists: (f) => f === chrome || f === edge, machineOf: (f) => (f === edge ? 0xaa64 : 0x8664) }), edge, 'Chrome 是 x64 版就看 Edge');
  assert.equal(B.nativeBrowser({ ...on, exists: () => true, machineOf: () => 0x8664 }), null);
  assert.equal(B.nativeBrowser({ ...on, exists: () => false, machineOf: () => 0xaa64 }), null);
  assert.equal(B.nativeBrowser({ ...on, arch: 'x64', exists: () => true, machineOf: () => 0xaa64 }), null, 'x64 的電腦用 HyperFrames 自帶的就是原生的');
  assert.equal(B.nativeBrowser({ ...on, platform: 'darwin', exists: () => true, machineOf: () => 0xaa64 }), null);
  assert.equal(B.nativeBrowser({ ...on, env: { ...env, AUTO_EDIT_BROWSER: 'shell' }, exists: () => true, machineOf: () => 0xaa64 }), null);
  assert.equal(B.nativeBrowser({ ...on, env: { ...env, HYPERFRAMES_BROWSER_PATH: 'x' }, exists: () => true, machineOf: () => 0xaa64 }), null);
});

// ---------- 存檔 ----------

test('readCache／pruneCache：檔不見或大小不對的紀錄不算；太久沒用、超過總量的刪掉，這次用到的一定留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-blk-cache-'));
  try {
    const now = Date.now(), day = 86400e3;
    const mk = (name, bytes) => { fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes)); return bytes; };
    const man = { v: 1, entries: [
      { file: 'a.mp4', key: 'a', n: 10, phi: 0, size: mk('a.mp4', 100), at: now - 30 * day, used: now - 30 * day },
      { file: 'b.mp4', key: 'b', n: 10, phi: 0, size: mk('b.mp4', 100), at: now - 30 * day, used: now - 30 * day },
      { file: 'c.mp4', key: 'c', n: 10, phi: 0, size: mk('c.mp4', 100), at: now - day, used: now - day },
      { file: 'd.mp4', key: 'd', n: 10, phi: 0, size: mk('d.mp4', 100), at: now - 2 * day, used: now - 2 * day },
      { file: 'gone.mp4', key: 'e', n: 10, phi: 0, size: 100, at: now },
      { file: 'c.mp4', key: 'bad', n: 10, phi: 0, size: 999, at: now },
    ] };
    B.writeCache(dir, man);
    mk('leftover.mp4.tmp.mp4', 5);
    const read = B.readCache(dir);
    assert.deepEqual(read.entries.map((e) => e.key), ['a', 'b', 'c', 'd']);
    const r = B.pruneCache(dir, read, new Set(['a.mp4']), { now, maxBytes: 250, keepDays: 14 });
    assert.deepEqual(read.entries.map((e) => e.file).sort(), ['a.mp4', 'c.mp4'], 'a 這次用到；b 30 天沒用；d 超過總量（比 c 久沒用）');
    assert.equal(r.dropped, 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.mp4', 'c.mp4', 'index.json'], '沒登記的暫存檔也清掉');
    assert.deepEqual(B.readCache(path.join(dir, 'nope')).entries, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- renderBlocks：假的 render ----------

function encode(dst, seconds, seed, { audio = true, extra = [] } = {}) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=30,hue=h=${seed}`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000'] : []), '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac'] : []), '-movflags', '+faststart', ...extra, dst], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
const runner = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); return Promise.resolve({ code: r.status, stdout: r.stdout, stderr: r.stderr }); };
const frameCount = (f) => Number(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim());
const frameMd5 = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:v:0', '-f', 'framemd5', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());

function fakeProject(root, o = {}) {
  const hfDir = path.join(root, 'hf');
  for (const d of ['compositions', 'kit', 'assets/media']) fs.mkdirSync(path.join(hfDir, d), { recursive: true });
  const f = film(o);
  if (!fs.existsSync(path.join(hfDir, 'assets', 'rough.mp4'))) fs.copyFileSync(fixture('blk-rough-120s.mp4', (x) => encode(x, 120, 30)), path.join(hfDir, 'assets', 'rough.mp4'));
  fs.writeFileSync(path.join(hfDir, 'index.html'), f.index);
  fs.writeFileSync(path.join(hfDir, 'compositions', 'captions.html'), f.captions);
  for (const [id] of SEGS) if (id[0] !== 'm') fs.writeFileSync(path.join(hfDir, 'compositions', `${id}.html`), `<template><div data-composition-id="${id}">${id}</div></template>`);
  return { hfDir, D: f.D, state: (sigs = {}) => ({ v: 1, quality: 'looks', fps: 30, hf: '0.9.28', index: f.index, captions: f.captions, sigs: { ...SIGS, ...sigs } }) };
}
// 假的 render：照 --start/--end 產生那段；-c（聲音合成）產生整條聲音。failAt：{ 起點秒: 要失敗幾次 }
function fakeRender({ film: D, failAt = {}, tooBig = () => false } = {}) {
  const spans = [], checks = [];
  let audio = 0;
  const render = async (args, o) => {
    const v = (k) => args[args.indexOf(k) + 1];
    const out = v('--output');
    if (args.includes('-c')) { audio++; encode(out, D, 0, { extra: ['-af', 'volume=0.7'] }); return { code: 0, stdout: '', stderr: '' }; }
    const a = Number(v('--start')), b = Number(v('--end'));
    spans.push([r3(a), r3(b)]);
    if (tooBig(a, b)) return { code: 1, stdout: '', stderr: '   [plan] planDir size 3.30 GiB exceeds the configured ceiling 2.00 GiB (PLAN_TOO_LARGE).' };
    const html = fs.readFileSync(path.join(o.cwd, 'index.html'), 'utf8');
    checks.push({ a, html, cap: fs.readFileSync(path.join(o.cwd, 'compositions', 'captions.html'), 'utf8'), env: o.env, args });
    const k = String(Math.round(a));
    if (failAt[k] > 0) { failAt[k]--; return { code: 1, stdout: '', stderr: `Error: capture_disk stalled（${k} 秒那一塊故意失敗）` }; }
    o.onPercent?.(50);
    encode(out, b - a, Math.round(a) * 3 + 10, { audio: false });
    return { code: 0, stdout: '', stderr: '' };
  };
  return { render, spans, checks, audioCalls: () => audio };
}

test('renderBlocks：第一次全部畫；再跑一次全部沿用；改一段只畫那一塊；失敗的留著下次接著做', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-blk-render-'));
  try {
    const pj = fakeProject(root);
    const cacheDir = path.join(root, 'cache'), dest = path.join(root, 'final.mp4');
    const base = { hfDir: pj.hfDir, dest, cacheDir, run: runner, fps: 30, parallel: 2, blockOpts: OPT, browser: null };
    const said = [];
    // 第 2 塊（40 秒起）失敗兩次：自動再試一次還是失敗 → 停，畫好的留著
    let f = fakeRender({ film: 120, failAt: { 40: 2 } });
    let r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, say: (s) => said.push(s) });
    assert.match(r.failed, /第 2\/4 塊 0:40–1:00 render 失敗：.*stalled/);
    assert.ok(r.done >= 1 && r.done < 4);
    assert.ok(!fs.existsSync(dest), '沒做完不產生成品');
    assert.match(said[0], /區塊輸出：4 個區塊（以段落為界），要重畫 4 個（2:00），同時跑 2 個/);
    const kept = B.readCache(cacheDir).entries.length;
    assert.equal(kept, r.done, '畫好的區塊記在 index.json');
    // 再跑一次：只畫還沒好的
    f = fakeRender({ film: 120 });
    said.length = 0;
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, say: (s) => said.push(s) });
    assert.equal(r.ok, true);
    assert.equal(f.spans.length, 4 - kept);
    assert.equal(r.reused, kept);
    assert.equal(frameCount(dest), 3600);
    assert.equal(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', dest], { encoding: 'utf8' }).stdout.trim(), 'aac');
    const first = frameMd5(dest);
    // 時間窗專案：瘦身過（窗外的錄影段不在）、字幕只有那一段的
    const w = f.checks.find((c) => Math.round(c.a) !== 40) || f.checks[0];
    if (Math.round(w.a) !== 40) assert.doesNotMatch(w.html, /el-m0103/);
    assert.equal(B.readCache(cacheDir).entries.length, 4);
    // 內容沒變再輸出：一塊都不用畫，成品逐格相同（聲音照樣重做）
    f = fakeRender({ film: 120 });
    said.length = 0;
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, say: (s) => said.push(s) });
    assert.deepEqual(f.spans, []);
    assert.equal(f.audioCalls(), 1);
    assert.equal(r.reused, 4);
    assert.match(said[0], /4 個沿用上次畫好的（2:00），要重畫 0 個/);
    assert.deepEqual(frameMd5(dest), first);
    // 改了 x0202 的合成檔：只畫 60–100 秒那一塊
    f = fakeRender({ film: 120 });
    said.length = 0;
    // 沒指定同時跑幾個：照電腦現在的狀況（renderParallelPlan）；因為記憶體少跑的時候把原因講出來
    r = await B.renderBlocks({ ...base, parallel: undefined, parallelPlan: { n: 1, usual: 3, freeGb: 12, note: '現在可用的記憶體只有 12 GB' }, state: pj.state({ 'compositions/x0202.html': 'new' }), render: f.render, say: (s) => said.push(s) });
    assert.deepEqual(f.spans, [[60, 100]]);
    assert.equal(r.rendered, 1);
    assert.equal(r.renderedSec, 40);
    assert.match(said.join('\n'), /重畫的區塊：1:00–1:40/);
    assert.doesNotMatch(said[0], /同時跑/, '照 parallelPlan 一次一個');
    assert.ok(said.includes('現在可用的記憶體只有 12 GB'), '少跑的原因有講');
    const after = frameMd5(dest);
    assert.deepEqual(after.slice(0, 1800), first.slice(0, 1800), '前面兩塊逐格相同');
    assert.deepEqual(after.slice(3000), first.slice(3000), '最後一塊逐格相同');
    // fresh（--force）：存檔不用，全部重畫
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, fresh: true });
    assert.equal(f.spans.length, 4);
    // 原生瀏覽器：每個時間窗都帶 HYPERFRAMES_BROWSER_PATH，而且算進鍵裡（和自帶瀏覽器畫的不混用）
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, browser: 'C:\\chrome.exe' });
    assert.equal(f.spans.length, 4);
    assert.ok(f.checks.every((c) => c.env.HYPERFRAMES_BROWSER_PATH === 'C:\\chrome.exe' && c.env.HYPERFRAMES_RENDER_LOCK === 'off'));
    // Windows：每個時間窗的主合成多一行不會執行的 requestAnimationFrame(，HyperFrames 一開始就選截圖模式，
    // 不先白試一輪 BeginFrame 再整段退回（EP2 的輸出 log：54 次、共 374 秒）；其他平台不加。專案自己的 index.html 不動
    const HINT = /<script>if \(false\) requestAnimationFrame\(function \(\) \{\}\);<\/script>\n<\/body>/;
    assert.ok(f.checks.length && f.checks.every((c) => HINT.test(c.html) === (process.platform === 'win32')));
    assert.doesNotMatch(fs.readFileSync(path.join(pj.hfDir, 'index.html'), 'utf8'), /requestAnimationFrame/);
    const page = '<html><body><div id="main"></div>\n</body></html>';
    assert.match(I.screenshotHint(page, { platform: 'win32', env: {} }), HINT);
    assert.equal(I.screenshotHint(page, { platform: 'darwin', env: {} }), page);
    assert.equal(I.screenshotHint(page, { platform: 'win32', env: { AUTO_EDIT_CAPTURE_HINT: 'off' } }), page);
    assert.equal(I.screenshotHint('<p>沒有 body</p>', { platform: 'win32', env: {} }), '<p>沒有 body</p>');
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('renderBlocks：4K 每個時間窗帶 --resolution，區塊和 1080p 的各存各的（不混用）；4K 再輸出全部沿用、改一段只畫那一塊；1080p 的鍵不變', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-blk-4k-'));
  try {
    const pj = fakeProject(root);
    const cacheDir = path.join(root, 'cache'), dest = path.join(root, 'final.mp4');
    const base = { hfDir: pj.hfDir, dest, cacheDir, run: runner, fps: 30, parallel: 2, blockOpts: OPT, browser: null };
    // 先有 1080p 的區塊
    let f = fakeRender({ film: 120 });
    let r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render });
    assert.equal(r.ok, true);
    assert.ok(f.checks.every((c) => !c.args.includes('--resolution')), '1080p 不帶 --resolution');
    // 4K：1080p 的區塊不能拿來用，全部畫；每個時間窗都帶 --resolution landscape-4k
    const said = [];
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, resolution: 'landscape-4k', say: (s) => said.push(s) });
    assert.equal(r.ok, true);
    assert.equal(f.spans.length, 4);
    assert.ok(f.checks.length === 4 && f.checks.every((c) => c.args[c.args.indexOf('--resolution') + 1] === 'landscape-4k'));
    assert.match(said[0], /^區塊輸出（4K）：4 個區塊/);
    assert.equal(B.readCache(cacheDir).entries.length, 8, '1080p 四塊、4K 四塊都留著');
    // 4K 再輸出：全部沿用；改 x0202：只畫那一塊（也帶 --resolution）
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, resolution: 'landscape-4k' });
    assert.deepEqual(f.spans, []);
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state({ 'compositions/x0202.html': 'new' }), render: f.render, resolution: 'landscape-4k' });
    assert.deepEqual(f.spans, [[60, 100]]);
    assert.equal(f.checks[0].args[f.checks[0].args.indexOf('--resolution') + 1], 'landscape-4k');
    // 1080p 照舊沿用自己的（鍵沒有因為加了 4K 而變）
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render });
    assert.deepEqual(f.spans, []);
    assert.equal(B.blockExtra(null), 'shell');
    assert.equal(B.blockExtra('C:\\chrome.exe', 'landscape-4k'), 'native|landscape-4k');
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('renderBlocks：混好的整條聲音照內容存著——聲音沒變（只改畫面）就沿用；聲音變了、來源檔換了、--force 才重混；來源查不到簽名不存', { skip: ffSkip }, async () => {
  // EP2 實測：什麼都沒改再輸出一次 101 秒，其中 87 秒是聲音「壓 AAC → 量峰值 → 限幅再壓」來回 4 次；沿用之後 5 秒
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-blk-audio-'));
  try {
    const pj = fakeProject(root);
    const cacheDir = path.join(root, 'cache'), dest = path.join(root, 'final.mp4');
    const base = { hfDir: pj.hfDir, dest, cacheDir, run: runner, fps: 30, parallel: 2, blockOpts: OPT, browser: null };
    const SFX = { 'assets/sfx/a.wav': '5:1' };
    // 鍵：聲音合成＋每個來源檔的簽名
    const plan = I.audioOnlyHtml(pj.state().index);
    assert.equal(B.audioKey(plan, SIGS), null, '音效檔查不到簽名：不存、不沿用');
    assert.equal(B.audioKey(null, SIGS), null);
    const k1 = B.audioKey(plan, { ...SIGS, ...SFX }, {});
    assert.match(k1, /^[0-9a-f]{20}$/);
    assert.equal(B.audioKey(plan, { ...SIGS, ...SFX }, {}), k1);
    assert.notEqual(B.audioKey(plan, { ...SIGS, 'assets/sfx/a.wav': '5:2' }, {}), k1, '音效檔換過');
    assert.notEqual(B.audioKey(plan, { ...SIGS, ...SFX, 'assets/rough.mp4': '100:2' }, {}), k1, '底片重做過');
    assert.notEqual(B.audioKey(I.audioOnlyHtml(film({ vol: true }).index), { ...SIGS, ...SFX }, {}), k1, '底片調了音量');
    assert.equal(B.audioKey(I.audioOnlyHtml(film({ capText: '第三句改了' }).index), { ...SIGS, ...SFX }, {}), k1, '改字幕不影響聲音');
    assert.equal(B.audioKey(I.audioOnlyHtml(film({ side: 82 }).index), { ...SIGS, ...SFX }, {}), k1, '畫面的動畫不影響聲音');
    assert.notEqual(B.audioKey(plan, { ...SIGS, ...SFX }, { AUTO_EDIT_AUDIO_MIX: 'hf' }), k1, '指定走 HyperFrames 混的另外算');
    // 沒有簽名的時候照舊每次重混
    let f = fakeRender({ film: 120 });
    let r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render });
    assert.equal(r.audioReused, false);
    assert.equal(B.readCache(cacheDir).audio.length, 0);
    // 第一次：混好、存起來
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(SFX), render: f.render });
    assert.equal(r.ok, true);
    assert.equal(r.audioReused, false);
    assert.equal(f.audioCalls(), 1);
    assert.equal(B.readCache(cacheDir).audio.length, 1);
    const a1 = audioMd5(dest);
    // 內容沒變：一塊都不畫、聲音也不混，成品的聲音一樣
    f = fakeRender({ film: 120 });
    const said = [];
    r = await B.renderBlocks({ ...base, state: pj.state(SFX), render: f.render, say: (s) => said.push(s) });
    assert.equal(r.audioReused, true);
    assert.equal(f.audioCalls(), 0);
    assert.deepEqual(f.spans, []);
    assert.match(said.join('\n'), /整條聲音和上次一樣，沿用混好的/);
    assert.equal(audioMd5(dest), a1);
    assert.equal(frameCount(dest), 3600);
    // 只改畫面（一段的合成檔）：重畫那一塊，聲音沿用
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state({ ...SFX, 'compositions/x0202.html': 'new' }), render: f.render });
    assert.deepEqual(f.spans, [[60, 100]]);
    assert.equal(f.audioCalls(), 0);
    assert.equal(r.audioReused, true);
    // 音效檔換了：畫面全部沿用（畫面的鍵不看聲音），聲音重混
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state({ 'assets/sfx/a.wav': '5:2' }), render: f.render });
    assert.deepEqual(f.spans, []);
    assert.equal(f.audioCalls(), 1);
    assert.equal(r.audioReused, false);
    // --force：存檔不用，聲音也重混（混好的照樣存，取代同一個鍵的舊檔）
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state(SFX), render: f.render, fresh: true });
    assert.equal(f.audioCalls(), 1);
    assert.equal(r.audioReused, false);
    assert.equal(B.readCache(cacheDir).audio.filter((e) => e.key === B.audioKey(plan, { ...SIGS, ...SFX })).length, 1);
    // 只留最近的 AUDIO_KEEP 份；沒登記的 audio 檔清掉、登記的不會被當成暫存刪掉
    for (let i = 3; i < 9; i++) {
      f = fakeRender({ film: 120 });
      r = await B.renderBlocks({ ...base, state: pj.state({ 'assets/sfx/a.wav': `5:${i}` }), render: f.render });
      assert.equal(r.ok, true);
    }
    const man = B.readCache(cacheDir);
    assert.equal(man.audio.length, B.AUDIO_KEEP);
    assert.deepEqual(fs.readdirSync(cacheDir).filter((n) => n.startsWith('audio-')).sort(), man.audio.map((e) => e.file).sort());
    assert.ok(man.audio.some((e) => e.key === B.audioKey(plan, { ...SIGS, 'assets/sfx/a.wav': '5:8' })), '這次用的一定留著');
    // 存檔的聲音不見了（被手動刪掉）：當成沒有，重混
    for (const e of man.audio) fs.rmSync(path.join(cacheDir, e.file), { force: true });
    f = fakeRender({ film: 120 });
    r = await B.renderBlocks({ ...base, state: pj.state({ 'assets/sfx/a.wav': '5:8' }), render: f.render });
    assert.equal(r.audioReused, false);
    assert.equal(f.audioCalls(), 1);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('renderBlocks：前面剪掉 1.3 秒，只重畫剪點那一塊（和對不上片尾的最後一塊），中間的照搬；影片太多的區塊切兩半', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-blk-shift-'));
  try {
    let pj = fakeProject(root);
    const cacheDir = path.join(root, 'cache'), dest = path.join(root, 'final.mp4');
    const base = { hfDir: pj.hfDir, dest, cacheDir, run: runner, fps: 30, parallel: 1, blockOpts: OPT, browser: null };
    // 第一次：0–40 那一塊「影片太多」，切成兩半做再接起來，存成一個區塊
    let f = fakeRender({ film: 120, tooBig: (a, b) => b - a > 30 });
    const said = [];
    let r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, say: (s) => said.push(s) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(said.some((s) => /切成兩半做/.test(s)));
    assert.equal(frameCount(dest), 3600);
    assert.equal(B.readCache(cacheDir).entries.length, 4);
    assert.equal(B.readCache(cacheDir).entries.find((e) => e.n === 1200 && e.phi === 0)?.n, 1200);
    // 切過的區塊記下來：下次那一塊（內容改了要重畫時）直接切，不先白跑一次
    assert.deepEqual(B.readCache(cacheDir).big, ['s0101|x0102', 's0201|x0202']);
    assert.deepEqual(f.spans.filter(([a, b]) => b - a > 30), [[0, 40], [60, 100]], '第一次：整塊先試一次才切');
    const first = frameMd5(dest);
    // 30 秒的地方剪掉 1.3 秒（39 格）
    pj = fakeProject(root, { gap: { at: 30, d: 1.3 } });
    f = fakeRender({ film: pj.D });
    said.length = 0;
    r = await B.renderBlocks({ ...base, state: pj.state(), render: f.render, say: (s) => said.push(s) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(frameCount(dest), 3561);
    assert.deepEqual(f.spans, [[0, 19.367], [19.367, 38.7]], '第一塊上次切過，這次直接切兩半（沒有先跑整塊）；後面三塊（含最後一塊：格數剛好對得上片尾）都照搬');
    assert.match(said[0], /3 個沿用上次畫好的（1:20），要重畫 1 個（0:39）/);
    const after = frameMd5(dest);
    assert.deepEqual(after.slice(1161), first.slice(1200), '後面的畫面就是原本的畫面，往前搬 39 格');
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

// ---------- 實跑：走 deliver.mjs（真的 render）----------

const { TOOLS, hasChrome } = await import('./helpers.mjs');
const chrome = await hasChrome();
const realSkip = !ffmpegOk || !chrome ? '要 ffmpeg 和 HyperFrames 的 Chrome' : false;
const DELIVER = path.join(TOOLS, 'deliver.mjs');
const STOP_LOG = ['# 製作進度', '', '## 停點紀錄', '', '| 時間 | 停點 | 狀態 | 使用者原話 | 寫回哪裡 |', '|---|---|---|---|---|', '| 2026-12-01 10:00 | ④ 完成影片預覽 | 待回覆 | — | — |', '', '## 回饋輪', ''].join('\n');
const SCENES = (second = '**第二段**：跨過第二個接縫') => [
  { id: 's01', scene: 'concept', from: 2, to: 6, slots: { text: '**第一段**：跨過第一個接縫' }, sfx: 'click' },
  { id: 's02', scene: 'concept', from: 13, to: 18, slots: { text: second } },
];
function realProject({ film = 20.5 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-blk-real-'));
  const project = path.join(root, 'projects', 'demo'), work = path.join(project, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  const src = fixture(`blk-real-640x360-${film}s.mp4`, (f) => { const ff = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', String(film), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-keyint_min', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f], { encoding: 'utf8' }); assert.equal(ff.status, 0, ff.stderr); });
  fs.copyFileSync(src, path.join(work, 'rough.mp4'));
  const stamp = (t) => `00:00:${String(Math.floor(t)).padStart(2, '0')},${String(Math.round((t % 1) * 1000)).padStart(3, '0')}`;
  const n = Math.floor((film - 1) / 3);
  fs.writeFileSync(path.join(work, 'rough.srt'), Array.from({ length: n }, (_, i) => `${i + 1}\n${stamp(1 + i * 3)} --> ${stamp(3.5 + i * 3)}\n第${i + 1}句字幕\n`).join('\n'));
  const plan = (second) => fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify({ version: 1, speakerBox: [700, 200, 1220, 1000], look: { color: 0, slim: 0 }, check: { textSync: false }, scenes: SCENES(second) }));
  plan();
  fs.writeFileSync(path.join(work, '製作進度.md'), STOP_LOG);
  return { root, project, work, out, plan, final: path.join(project, 'output', 'final.mp4') };
}
const cli = (R, args = [], env = {}) => spawnSync(process.execPath, [DELIVER, '--project', R.project, ...args], { cwd: R.root, encoding: 'utf8', timeout: 540000, env: { ...process.env, PRODUCER_MAX_WORKERS: '2', AUTO_EDIT_AUDIO_MIX: '', ...env } });
const psnr = (a, b) => { const r = spawnSync('ffmpeg', ['-v', 'info', '-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' }); const m = /average:([\d.]+|inf)/.exec(r.stderr); return m ? (m[1] === 'inf' ? Infinity : Number(m[1])) : NaN; };
const audioMd5 = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:a:0', '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).stdout.trim();

test('實跑（real-deliver）：區塊輸出的總格數、聲音和整支一次 render 一樣，畫面 PSNR ≥ 40 dB；改第二段的字只重畫那一塊，前面的畫面逐格不變', { skip: realSkip, timeout: 1500000 }, () => {
  const R = realProject({ film: 20.5 });
  const BLK = { AUTO_EDIT_CHUNK_MIN_FILM: '0', AUTO_EDIT_BLOCK_SEC: '8' };
  try {
    let r = cli(R, [], BLK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /區塊輸出：(\d+) 個區塊（以段落為界），要重畫 \1 個/);
    assert.match(r.stdout, /✓ 完成影片/);
    const total = Number(/區塊輸出：(\d+) 個區塊/.exec(r.stdout)[1]);
    assert.ok(total >= 2);
    const first = path.join(R.root, 'first.mp4');
    fs.copyFileSync(R.final, first);
    const v1 = frameMd5(first);
    assert.equal(v1.length, 645, '20.5 秒＋結尾漸隱多的 1 秒（118）＝645 格');
    const cache = path.join(R.work, 'render-cache', 'blocks');
    assert.equal(B.readCache(cache).entries.length, total, '畫好的區塊留著');

    // 改第二段（13 秒起）的字：只重畫 13 秒那一塊
    R.plan('**第二段**：字改過了');
    r = cli(R, [], BLK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const m = /區塊輸出：\d+ 個區塊（以段落為界），(\d+) 個沿用上次畫好的（[\d:]+），要重畫 (\d+) 個/.exec(r.stdout);
    assert.ok(m, r.stdout);
    assert.equal(Number(m[1]), total - 1);
    assert.equal(Number(m[2]), 1);
    const v2 = frameMd5(R.final);
    assert.equal(v2.length, 645);
    assert.deepEqual(v2.slice(0, 13 * 30), v1.slice(0, 13 * 30), '13 秒以前逐格相同（照搬）');
    assert.notDeepEqual(v2.slice(14 * 30, 17 * 30), v1.slice(14 * 30, 17 * 30), '第二段的畫面變了');

    // 改回來：全部沿用（兩個版本的區塊都還在）
    R.plan();
    r = cli(R, [], BLK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /要重畫 0 個/);
    assert.deepEqual(frameMd5(R.final), v1);
    const blocksAudio = audioMd5(R.final);

    // 和整支一次 render 比
    r = cli(R, ['--force'], { AUTO_EDIT_CHUNK_SEC: '0' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /區塊輸出|分段輸出/);
    assert.equal(frameMd5(R.final).length, 645);
    assert.equal(audioMd5(R.final), blocksAudio, '聲音逐位元相同');
    const db = psnr(R.final, first);
    assert.ok(db >= 40, `區塊和整支的畫面 PSNR ${db} dB`);
  } finally { fs.rmSync(R.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('實跑（real-deliver 4K）：4K 也走區塊——每塊都是 3840×2160；改第二段只重畫那一塊；和整支一次 4K render 的畫面 PSNR ≥ 40 dB', { skip: realSkip, timeout: 2400000 }, () => {
  const R = realProject({ film: 20.5 });
  const BLK = { AUTO_EDIT_CHUNK_MIN_FILM: '0', AUTO_EDIT_BLOCK_SEC: '8' };
  const size = (f) => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim();
  try {
    let r = cli(R, ['--resolution', '4k'], BLK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /區塊輸出（4K）：(\d+) 個區塊（以段落為界），要重畫 \1 個/);
    assert.match(r.stdout, /✓ 完成影片/);
    assert.equal(size(R.final), '3840,2160');
    const total = Number(/區塊輸出（4K）：(\d+) 個區塊/.exec(r.stdout)[1]);
    const first = path.join(R.root, 'first.mp4');
    fs.copyFileSync(R.final, first);
    const v1 = frameMd5(first);
    assert.equal(v1.length, 645);
    // 改第二段：只重畫 13 秒那一塊，前面照搬
    R.plan('**第二段**：字改過了');
    r = cli(R, ['--resolution', '4k'], BLK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const m = /區塊輸出（4K）：\d+ 個區塊（以段落為界），(\d+) 個沿用上次畫好的（[\d:]+），要重畫 (\d+) 個/.exec(r.stdout);
    assert.ok(m, r.stdout);
    assert.equal(Number(m[1]), total - 1);
    assert.equal(Number(m[2]), 1);
    assert.equal(size(R.final), '3840,2160');
    assert.deepEqual(frameMd5(R.final).slice(0, 13 * 30), v1.slice(0, 13 * 30), '13 秒以前逐格相同（照搬）');
    // 1080p 照常輸出（區塊各存各的，不拿 4K 的來接）
    R.plan();
    r = cli(R, [], BLK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /區塊輸出：(\d+) 個區塊（以段落為界），要重畫 \1 個/);
    assert.equal(size(R.final), '1920,1080');
    // 和整支一次 4K render 比
    r = cli(R, ['--resolution', '4k', '--force'], { AUTO_EDIT_CHUNK_SEC: '0' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /區塊輸出|分段輸出/);
    assert.equal(size(R.final), '3840,2160');
    const db = psnr(R.final, first);
    assert.ok(db >= 40, `4K 區塊和整支的畫面 PSNR ${db} dB`);
  } finally { fs.rmSync(R.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
