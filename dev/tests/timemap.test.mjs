// 094 時間對應：片長變了（剪掉一段、插入停頓、片尾加長）之後，舊的完成影片哪些畫面搬個位置還能用。
// lib/timemap.mjs（對應表、舊內容換算到新時間軸）＋lib/incremental.mjs 的 diffStates（shift）、planShift、spliceFinal（runs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp, fixture } from './helpers.mjs';

const I = await imp('lib/incremental.mjs');
const T = await imp('lib/timemap.mjs');

const ffmpegOk = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffSkip = ffmpegOk ? false : '要 ffmpeg';

// build 產生的主合成（只留判定會看的部分）。foot：[[片子第幾秒, 多長, 底片第幾秒]…]；segs：[[id, 開始, 多長]…]；caps：[[字, 開, 關]…]
function index({ film = 100, foot = [[0, 100, 0]], segs = [['s1', 10, 5], ['s2', 50, 5]], tween = '', chb = '', cueTimes = null } = {}) {
  const vids = foot.map(([s, d, ms], i) => `<video id="rough${i ? `-${i + 1}` : ''}" src="assets/rough.mp4" data-start="${s}" data-duration="${d}" data-media-start="${ms}" data-track-index="0" data-has-audio="true" playsinline></video>`).join('\n');
  const cues = { segs: Object.fromEntries(segs.map(([id, s, d]) => [id, { start: s, D: d, refs: { '#1@詞': s + 1 } }])), cues: cueTimes || Object.fromEntries(segs.map(([, s], i) => [i + 1, [s, s + 2]])) };
  return `<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="kit/brand.css"><script>window.__cues = ${JSON.stringify(cues)};</script></head>
<body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${film}" data-width="1920" data-height="1080">
<div id="footage">
${vids}
</div>
<div id="chb">${chb}</div>
${segs.map(([id, s, d], i) => `<div id="el-${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${s}" data-duration="${d}" data-track-index="${3 + i}"></div>`).join('\n')}
<div id="el-captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${film}" data-track-index="9"></div>
<audio id="bed" src="assets/bed.wav" data-start="0" data-duration="${film}" data-track-index="30" data-volume="0.2"></audio>
<audio id="sfx0" src="assets/sfx/a.wav" data-start="${segs[0][1]}" data-track-index="31" data-volume="0.5"></audio>
</div>
<script>
(function(){
const tl = gsap.timeline({ paused: true });
${segs.map(([id, s]) => `tl.fromTo('#el-${id}', { opacity: 0 }, { opacity: 1, duration: 0.3 }, ${s});`).join('\n')}
${tween}
tl.set({}, {}, ${film});
window.__timelines['main'] = tl;
})();
</script>
</body></html>`;
}
const captions = (list) => `<template id="captions-template"><div data-composition-id="captions"><style>.cg{color:#fff}</style>
${list.map(([t], i) => `<div class="cg" id="cg-${i}" style="opacity:0">${t}</div>`).join('\n')}
<script>
const tl = gsap.timeline({ paused: true });
${list.map(([, a, b], i) => `  tl.set('#cg-${i}', { opacity: 1 }, ${a});\n  tl.set('#cg-${i}', { opacity: 0 }, ${b});`).join('\n')}
</script></div></template>`;
const SIGS = { 'hyperframes.json': 'h', 'kit/brand.css': 'k', 'assets/rough.mp4': 'r', 'assets/sfx/a.wav': 'sa', 'assets/bed.wav': 'bed', 'compositions/s1.html': 'c1', 'compositions/s2.html': 'c2', 'compositions/x.html': 'cx', 'compositions/captions.html': 'cc' };
const state = ({ sigs = {}, caps = [['第一句', 10, 12], ['第二句', 50, 52]], extra = {}, ...idx } = {}) => ({ v: 1, quality: 'looks', fps: 30, hf: '0.9.3', index: index(idx), captions: captions(caps), sigs: { ...SIGS, ...sigs }, ...extra });

// 剪掉底片第 30–31.079 秒（1.079 秒＝32.37 格）：後面的東西全部提早 1.079 秒
const CUT = 1.079;
const afterCut = (o = {}) => state({ film: 98.921, foot: [[0, 30, 0], [30, 68.921, 31.079]], segs: [['s1', 10, 5], ['s2', 48.921, 5]], caps: [['第一句', 10, 12], ['第二句', 48.921, 50.921]], ...o });

test('buildMap：剪掉一段 → 前面不動、後面搬整數格（差多少記在 eps，不超過半格）；被剪掉的時間落在剪點上', () => {
  const m = T.buildMap(state().index, afterCut().index, { fps: 30 });
  assert.equal(m.full, undefined);
  assert.equal(m.pieces.length, 2);
  assert.deepEqual([m.pieces[0].o1, m.pieces[0].o2, m.pieces[0].d, m.pieces[0].n, m.pieces[0].eps], [0, 30, 0, 0, 0]);
  const p = m.pieces[1];
  assert.ok(Math.abs(p.o1 - 31.079) < 1e-9 && Math.abs(p.o2 - 100) < 1e-9 && Math.abs(p.d + CUT) < 1e-9);
  assert.equal(p.n, -32);
  assert.ok(Math.abs(p.eps - (-CUT + 32 / 30)) < 1e-6 && Math.abs(p.eps) <= 1 / 60);
  assert.equal(T.mapTime(m, 20), 20);
  assert.ok(Math.abs(T.mapTime(m, 30.5) - 30) < 1e-9, '剪掉的那段：落在剪點');
  assert.ok(Math.abs(T.mapTime(m, 60) - 58.921) < 1e-9);
  assert.deepEqual(T.uncovered(m), [], '剪掉一段：新片每一秒都有舊畫面可以搬');
  // 讀不懂、底片的設定不一樣 → 整支
  assert.match(T.buildMap('<html></html>', afterCut().index).full, /讀不懂/);
  assert.match(T.buildMap(state().index, afterCut().index.replace(/ playsinline/g, ' playsinline style="filter:blur(2px)"')).full, /底片的設定/);
});

test('diffStates：剪掉一段、後面的內容只是提早 → 不用整支；聲音重混，畫面沒有要重畫的範圍（剪點附近由 planShift 補）', () => {
  const d = I.diffStates(state(), afterCut());
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, []);
  assert.equal(d.audio, true);
  assert.equal(d.map.pieces.length, 2);
  assert.match(d.why[0], /片長變了.*-1\.079 秒/);
  // 關掉（092 以前的行為）：整支
  assert.match(I.diffStates(state(), afterCut(), { shift: false }).full, /片長變了/);
});

test('diffStates：片長變了又改了別的 → 只重畫改到的；沒跟著搬的、跨過剪點的也重畫', () => {
  // 後面那段的合成檔也改了
  let d = I.diffStates(state(), afterCut({ sigs: { 'compositions/s2.html': 'c2x' } }));
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges.map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)]), [[48.921, 53.921]]);
  // 字幕改字：只有那一則
  d = I.diffStates(state(), afterCut({ caps: [['第一句', 10, 12], ['第二句改', 48.921, 50.921]] }));
  assert.deepEqual(d.ranges.map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)]), [[48.921, 50.921]]);
  // 後面那段沒有跟著提早（還在第 50 秒）：舊畫面搬過去的位置、新的位置都要重畫
  d = I.diffStates(state(), afterCut({ segs: [['s1', 10, 5], ['s2', 50, 5]] }));
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges.map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)]), [[48.921, 55]]);
  // 跨過剪點的段（第 28–34 秒）：整段重畫
  const X = ['x', 28, 6];
  d = I.diffStates(state({ segs: [['s1', 10, 5], X, ['s2', 50, 5]] }), afterCut({ segs: [['s1', 10, 5], ['x', 28, 6], ['s2', 48.921, 5]], cueTimes: { 1: [10, 12], 2: [28, 30], 3: [48.921, 50.921] } }));
  assert.equal(d.full, null);
  assert.ok(d.ranges.some(([a, b]) => a <= 28 + 1e-6 && b >= 34 - CUT - 1e-6), `跨過剪點的段要重畫：${JSON.stringify(d.ranges)}`);
  // 全域的東西變了：照樣整支，原因裡看得到兩件事
  d = I.diffStates(state(), afterCut({ sigs: { 'kit/brand.css': 'k2' } }));
  assert.match(d.full, /片長變了.*kit\/brand\.css 變了/);
  // 底片檔重做過、沒有新舊對應的紀錄 → 整支
  d = I.diffStates(state(), afterCut({ sigs: { 'assets/rough.mp4': 'r2' } }));
  assert.match(d.full, /底片檔也重做過/);
});

test('diffStates：底片插入一段停頓（底片檔重做，有新舊對應）→ 只有插入的那段沒有舊畫面；片尾加長 → 只畫多出來的', () => {
  // 底片第 30 秒插入 0.7 秒：後面全部晚 0.7 秒（21 格，剛好整格）
  const ins = state({ film: 100.7, foot: [[0, 100.7, 0]], segs: [['s1', 10, 5], ['s2', 50.7, 5]], caps: [['第一句', 10, 12], ['第二句', 50.7, 52.7]], sigs: { 'assets/rough.mp4': 'r2' },
    extra: { roughFrom: { sig: 'r', map: [{ r1: 0, r2: 30, d: 0 }, { r1: 30, r2: 1e9, d: 0.7 }] } } });
  let d = I.diffStates(state(), ins);
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges.map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)]), [[30, 30.7]]);
  assert.deepEqual(d.map.pieces.map((p) => [p.n, p.eps]), [[0, 0], [21, 0]]);
  // 對應紀錄不是從這支舊底片來的 → 整支
  assert.match(I.diffStates(state({ sigs: { 'assets/rough.mp4': 'r0' } }), ins).full, /底片檔也重做過/);
  // 片尾加長 3 秒（底片沒變）
  d = I.diffStates(state(), state({ film: 103 }));
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, [[100, 103]]);
  // 片尾本來就有 5 秒、內容沒變，前面剪掉一段：片尾跟著底片的最後一格搬
  const tailOld = state({ film: 105, segs: [['s1', 10, 5], ['s2', 50, 5], ['x', 100, 5]] });
  const tailNew = afterCut({ film: 103.921, segs: [['s1', 10, 5], ['s2', 48.921, 5], ['x', 98.921, 5]], cueTimes: { 1: [10, 12], 2: [48.921, 50.921], 3: [98.921, 100.921] } });
  d = I.diffStates(tailOld, tailNew);
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, []);
});

test('planShift：沿用的 GOP＋重畫的時間窗剛好鋪滿新片（不重疊、沒有洞）；要重畫的地方不沿用；太短的窗併掉旁邊的 GOP', () => {
  const keys = Array.from({ length: 13 }, (_, i) => i * 8);   // 舊片每 8 秒一個關鍵影格，100 秒＝3000 格
  const d = I.diffStates(state(), afterCut());
  let p = I.planShift(d.ranges, d.map, keys, 3000, { fps: 30 });
  assert.equal(p.frames, 2968);
  // 第 24–32 秒那個 GOP 跨過剪點：不能搬，重畫 24–30.933 秒（208 格）
  assert.deepEqual(p.runs, [{ from: 0, to: 720, n: 0 }, { from: 960, to: 3000, n: -32 }]);
  assert.deepEqual(p.windows.map(([a, b]) => [Math.round(a * 30), Math.round(b * 30)]), [[720, 928]]);
  const tiles = (pl) => { let at = 0; const segs = [...pl.runs.map((r) => [r.from + r.n, r.to + r.n]), ...pl.windows.map(([a, b]) => [Math.round(a * 30), Math.round(b * 30)])].sort((x, y) => x[0] - y[0]); for (const [a, b] of segs) { assert.equal(a, at); at = b; } return at; };
  assert.equal(tiles(p), 2968);
  // 後面那段改了（新片 48.921–53.921 秒）：蓋到它的 GOP 不沿用
  const d2 = I.diffStates(state(), afterCut({ sigs: { 'compositions/s2.html': 'c2x' } }));
  p = I.planShift(d2.ranges, d2.map, keys, 3000, { fps: 30 });
  assert.equal(tiles(p), 2968);
  const dirty = [Math.floor(48.921 * 30), Math.ceil(53.921 * 30)];
  for (const r of p.runs) assert.ok(r.to + r.n <= dirty[0] || r.from + r.n >= dirty[1], `沿用的畫面不能蓋到改過的段：${JSON.stringify(r)}`);
  // 時間窗一次最多 maxWindow 秒
  p = I.planShift([[0, 98]], d.map, keys, 3000, { fps: 30, maxWindow: 40 });
  assert.ok(p.windows.every(([a, b]) => b - a <= 40 + 1e-9));
  assert.equal(tiles(p), 2968);
  // 半格誤差不同的兩小段之間差一格：那一格不單獨重畫，把旁邊的 GOP 一起重畫
  const m = { pieces: [{ o1: 0, o2: 48, d: 0, n: 0, eps: 0 }, { o1: 48, o2: 100, d: 0.02, n: 1, eps: -0.0133 }], oldDur: 100, newDur: 100.02, fps: 30 };
  p = I.planShift([], m, keys, 3000, { fps: 30 });
  assert.equal(tiles(p), p.frames);
  assert.ok(p.windows.every(([a, b]) => b - a >= 1 - 1e-9), `沒有不到 1 秒的窗：${JSON.stringify(p.windows)}`);
});

test('半格誤差不累積：上次留下的 eps 算進這次要搬的格數，永遠不超過半格', () => {
  let phase = [];
  let old = state();
  let total = 0;
  for (let i = 0; i < 12; i++) {
    // 每次都在底片的最前面再多剪 0.02 秒（0.6 格）：後面的畫面一共搬了 (i+1)×0.6 格
    total += 0.02;
    const film = +(100 - total).toFixed(3);
    const now = state({ film, foot: [[0, film, +total.toFixed(3)]], segs: [['s1', +(10 - total).toFixed(3), 5], ['s2', +(50 - total).toFixed(3), 5]], caps: [['第一句', +(10 - total).toFixed(3), +(12 - total).toFixed(3)], ['第二句', +(50 - total).toFixed(3), +(52 - total).toFixed(3)]] });
    const d = I.diffStates({ ...old, phase }, now);
    assert.equal(d.full, null, `第 ${i + 1} 次：${d.full}`);
    for (const p of d.map.pieces) assert.ok(Math.abs(p.eps) <= 1 / 60 + 1e-6, `第 ${i + 1} 次 eps=${p.eps}`);
    const frames = Math.ceil((100 - total + 0.02) * 30 - 1e-6);
    const plan = I.planShift(d.ranges, d.map, [0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 96], frames, { fps: 30 });
    phase = T.carryPhase(d.map, plan.runs, 30);
    for (const [, , e] of phase) assert.ok(Math.abs(e) <= 1 / 60 + 1e-6);
    old = now;
  }
  // 12 次一共 7.2 格：沿用的畫面和內容的差距還是不到半格
  assert.ok(phase.length > 0);
});

test('remapIndex：寫了秒數的地方都換算（元素、動畫、綁句表、章節角標、片長），聲音和字幕的殼不算跨過剪點', () => {
  const a = state({ chb: '<div id="chb-1" data-chapter-badge="40–90"></div>', tween: "P.wipe('#chb-1', 40, { dir: 'right', dur: 0.35 });\nMediaKit.lens(tl, '#a', '#b img', [0,1,2], 60.5, 1.2);" });
  const b = afterCut();
  const m = T.buildMap(a.index, b.index, { fps: 30 });
  const r = T.remapIndex(a.index, m, b.index);
  assert.match(r.html, /data-composition-id="main" data-start="0" data-duration="98\.921"/);
  assert.match(r.html, /id="el-s2"[^>]*data-start="48\.921"/);
  assert.match(r.html, /data-chapter-badge="38\.921–88\.921"/);
  assert.match(r.html, /P\.wipe\('#chb-1', 38\.921, /);
  assert.match(r.html, /MediaKit\.lens\(tl, '#a', '#b img', \[0,1,2\], 59\.421, 1\.2\);/);
  assert.match(r.html, /tl\.fromTo\('#el-s2', \{ opacity: 0 \}, \{ opacity: 1, duration: 0\.3 \}, 48\.921\);/);
  assert.match(r.html, /tl\.set\(\{\}, \{\}, 98\.921\);/);
  assert.match(r.html, /"s2":\{"start":48\.921,"D":5,"refs":\{"#1@詞":49\.921\}\}/);
  assert.match(r.html, /id="el-captions"[^>]*data-duration="98\.921"/);
  assert.deepEqual(r.broken, [], '整條的配樂、字幕的殼、root 不算跨過剪點');
  assert.equal(T.tweenTime("tl.fromTo('#x', { x: 0 }, { x: 1, duration: 0.4, yoyo: true, repeat: 3 }, 12.5);").dur, 1.6);
  assert.equal(T.tweenTime('const tl = gsap.timeline({ paused: true });'), null);
});

// ---------- 真的 ffmpeg：舊畫面搬位置 ----------

function encode(dst, seconds, seed) {
  // 和 HyperFrames 的設定一樣：沒有 B 格、closed GOP、固定關鍵影格（每 2 秒）；seed 不同畫面不同
  const make = (f) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=30,hue=h=${seed}`, '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-bf', '0', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', f]); assert.equal(r.status, 0, String(r.stderr)); };
  fs.copyFileSync(fixture(`inc-${seconds}s-h${seed}.mp4`, make), dst);
}
const runner = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); return Promise.resolve({ code: r.status, stdout: r.stdout, stderr: r.stderr }); };
const frameMd5 = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:v:0', '-f', 'framemd5', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
const audioMd5 = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:a:0', '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).stdout.trim();

test('spliceFinal（runs）：舊片的 GOP 搬到新的位置逐格相同、中間接上重畫的片段、聲音換成新的；排不滿就丟例外', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-shift-splice-'));
  try {
    const base = path.join(root, 'base.mp4'), part = path.join(root, 'part.mp4'), audio = path.join(root, 'audio.mp4'), dest = path.join(root, 'dest.mp4');
    encode(base, 10, 0);    // 300 格，關鍵影格在 0、60、120、180、240
    encode(part, 2, 90);    // 重畫的 60 格
    encode(audio, 8, 45);   // 新的聲音（8 秒）
    // 新片 240 格：舊片 0–119 不動、120–179 重畫、舊片 240–299 提早 60 格（舊片 120–239 整個不要了）
    const runs = [{ from: 0, to: 120, n: 0 }, { from: 240, to: 300, n: -60 }];
    await I.spliceFinal({ base, dest, parts: [{ file: part, start: 4, end: 6 }], audio, run: runner, fps: 30, tmp: root, runs, frames: 240 });
    const a = frameMd5(base), b = frameMd5(dest), p = frameMd5(part);
    assert.equal(b.length, 240);
    assert.deepEqual(b.slice(0, 120), a.slice(0, 120));
    assert.deepEqual(b.slice(120, 180), p);
    assert.deepEqual(b.slice(180, 240), a.slice(240, 300));
    assert.equal(audioMd5(dest), audioMd5(audio));
    // 往後搬（插入）：舊片 0–59、重畫 60 格、舊片 60–299 晚 60 格 → 360 格
    const dest2 = path.join(root, 'dest2.mp4'), audio2 = path.join(root, 'audio2.mp4');
    encode(audio2, 12, 45);
    await I.spliceFinal({ base, dest: dest2, parts: [{ file: part, start: 2, end: 4 }], audio: audio2, run: runner, fps: 30, tmp: root, runs: [{ from: 0, to: 60, n: 0 }, { from: 60, to: 300, n: 60 }], frames: 360 });
    const c = frameMd5(dest2);
    assert.equal(c.length, 360);
    assert.deepEqual(c.slice(0, 60), a.slice(0, 60));
    assert.deepEqual(c.slice(60, 120), p);
    assert.deepEqual(c.slice(120), a.slice(60));
    // 排不滿（中間有洞）、總格數不對 → 丟例外（呼叫端退回整支）
    await assert.rejects(I.spliceFinal({ base, dest: path.join(root, 'x.mp4'), parts: [], audio, run: runner, fps: 30, tmp: root, runs, frames: 240 }), /排不起來/);
    await assert.rejects(I.spliceFinal({ base, dest: path.join(root, 'y.mp4'), parts: [{ file: part, start: 4, end: 6 }], audio, run: runner, fps: 30, tmp: root, runs, frames: 250 }), /排不起來/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('diffStates：合成檔只有「在第幾秒」的註解不同（norm 一樣）不算改；聲音檔、素材快取索引變了不重畫畫面；補錄台的對應紀錄一筆一筆接起來', () => {
  // 合成檔開頭的註解寫著它在第幾秒（t0=…）：前面剪掉一段，後面每個合成檔的原始雜湊都會變，內容其實沒變
  const N = { 'compositions/s1.html': 'n1', 'compositions/s2.html': 'n2' };
  const a = state({ extra: { norm: N } });
  let b = afterCut({ sigs: { 'compositions/s2.html': 'c2-t0' }, extra: { norm: N } });
  let d = I.diffStates(a, b);
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, [], '兩邊都有 norm：照 norm 比，沒有要重畫的');
  // 內容真的改了：norm 也不同 → 重畫那一段
  d = I.diffStates(a, afterCut({ sigs: { 'compositions/s2.html': 'c2-t0' }, extra: { norm: { ...N, 'compositions/s2.html': 'n2x' } } }));
  assert.deepEqual(d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]), [[48.921, 53.921]]);
  // 舊紀錄沒有 norm（這個功能以前輸出的）：照原始雜湊比，保守地重畫
  d = I.diffStates(state(), b);
  assert.deepEqual(d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]), [[48.921, 53.921]]);

  // 底樂照片長重做（檔名、內容都換）、音效檔換了：只重混聲音
  d = I.diffStates(state(), state({ sigs: { 'assets/bed.wav': 'bed2', 'assets/sfx/a.wav': 'sa2' } }));
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, []);
  assert.equal(d.audio, true);
  // build 的素材快取索引：不看
  d = I.diffStates(state({ sigs: { 'assets/media/index.json': 'i1' } }), state({ sigs: { 'assets/media/index.json': 'i2' } }));
  assert.equal(d.full, null);
  assert.deepEqual([d.ranges, d.audio], [[], false]);

  // 補錄台套用兩次（第 30 秒插 0.7 秒、再在新的第 60 秒插 0.3 秒）：A → B → C 的紀錄接起來
  const lineage = [
    { from: 'A', to: 'B', map: [{ r1: 0, r2: 30, d: 0 }, { r1: 30, r2: 1e9, d: 0.7 }] },
    { from: 'B', to: 'C', map: [{ r1: 0, r2: 60, d: 0 }, { r1: 60, r2: 1e9, d: 0.3 }] },
  ];
  const old = state({ extra: { roughSrc: 'A' } });
  const two = (extra) => state({ film: 101, foot: [[0, 101, 0]], segs: [['s1', 10, 5], ['s2', 50.7, 5]], caps: [['第一句', 10, 12], ['第二句', 50.7, 52.7]], sigs: { 'assets/rough.mp4': 'r3' }, extra });
  d = I.diffStates(old, two({ roughSrc: 'C', lineage }));
  assert.equal(d.full, null);
  assert.deepEqual(d.map.pieces.map((p) => p.n), [0, 21, 30], '三段：不動、晚 21 格、晚 30 格');
  assert.deepEqual(d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]), [[30, 30.7], [60, 60.3]], '只有兩段插入的停頓沒有舊畫面');
  // 少一筆紀錄、調光設定也變了、舊紀錄不知道自己的底片是哪一支 → 整支
  assert.match(I.diffStates(old, two({ roughSrc: 'C', lineage: lineage.slice(1) })).full, /底片檔也重做過/);
  assert.match(I.diffStates(old, two({ roughSrc: 'C', lineage, look: { v: 2 } })).full, /底片檔也重做過/);
  assert.match(I.diffStates(state(), two({ roughSrc: 'C', lineage })).full, /底片檔也重做過/);
});

test('diffStates：人物去背層（assets/matte/）算在用到它的那一段——底片重做後去背檔換了檔名，只重畫那幾段，不整支', () => {
  const matte = (html, list) => html.replace('<div id="el-captions"', () => `${list.map(([id, file, s, d]) => `<video id="mattev-${id}" src="assets/matte/${file}" data-start="${s}" data-duration="${d}" data-media-start="0" data-track-index="8" muted playsinline></video>`).join('\n')}\n<div id="el-captions"`);
  const withMatte = (st, list) => ({ ...st, index: matte(st.index, list), sigs: { ...st.sigs, ...Object.fromEntries(list.map(([, file]) => [`assets/matte/${file}`, `m-${file}`])) } });
  const round = (d) => d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]);
  const old = withMatte(state({ extra: { roughSrc: 'A' } }), [['s1', 's1-aaa.webm', 10, 5], ['s2', 's2-bbb.webm', 50, 5]]);
  // 補錄台在第 30 秒插入 0.7 秒：底片重做，兩段的去背都照新底片重做（檔名換了、舊檔刪掉）
  const lineage = [{ from: 'A', to: 'B', map: [{ r1: 0, r2: 30, d: 0 }, { r1: 30, r2: 1e9, d: 0.7 }] }];
  const ins = (list) => withMatte(state({ film: 100.7, foot: [[0, 100.7, 0]], segs: [['s1', 10, 5], ['s2', 50.7, 5]], caps: [['第一句', 10, 12], ['第二句', 50.7, 52.7]], sigs: { 'assets/rough.mp4': 'r2' }, extra: { roughSrc: 'B', lineage } }), list);
  let d = I.diffStates(old, ins([['s1', 's1-ccc.webm', 10, 5], ['s2', 's2-ddd.webm', 50.7, 5]]));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[10, 15], [30, 30.7], [50.7, 55.7]], '兩段去背＋插入的停頓');
  assert.ok(d.why.some((w) => /mattev-s1/.test(w)) && d.why.some((w) => /mattev-s2/.test(w)), d.why.join('｜'));
  // 去背檔沿用（檔名、內容都沒變）：只有插入的停頓
  d = I.diffStates(old, ins([['s1', 's1-aaa.webm', 10, 5], ['s2', 's2-bbb.webm', 50.7, 5]]));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[30, 30.7]]);
  // 片長沒變，同一個檔名換了內容：那一段
  d = I.diffStates(old, { ...old, sigs: { ...old.sigs, 'assets/matte/s1-aaa.webm': 'm2' } });
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[10, 15]]);
  // 換了內容但 index.html 沒有哪一段用到它：不知道影響哪裡 → 整支
  d = I.diffStates({ ...old, sigs: { ...old.sigs, 'assets/matte/zz.webm': 'z1' } }, { ...old, sigs: { ...old.sigs, 'assets/matte/zz.webm': 'z2' } });
  assert.match(d.full, /assets\/matte\/zz\.webm 換了內容/);
});

test('diffStates：章節角標只是時間不一樣（插入停頓、章節卡跟著移動）→ 只重畫那幾秒；角標的字變了、動畫對不上 → 整支', () => {
  const badge = (end, name = '第一章') => `<div id="chb-1" class="sc-secwrap" data-chapter-badge="5–${end}" style="opacity:0"><div id="chb-1-n1" class="sc-sectag">${name}</div></div>`;
  const tw = (out, back, more = '') => [`tl.set('#chb-1', { opacity: 1 }, 5);`, `P.wipe('#chb-1-n1', 5, { dir: 'right', dur: 0.35 });`, `P.wipeOut('#chb-1-n1', ${out}, { dir: 'right' });`,
    `tl.fromTo('#chb-1', { x: -104, y: -20 }, { x: 0, y: 0, duration: 0.35, ease: 'sine.inOut', immediateRender: false }, ${back});`, more].join('\n');
  const round = (d) => d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]);
  const a = state({ chb: badge(40), tween: tw(39.7, 40.5) });
  // 片長沒變：角標晚 0.35 秒收（顯示範圍、收掉的動畫、歸位的動畫都晚 0.35 秒）
  let d = I.diffStates(a, state({ chb: badge(40.35), tween: tw(40.05, 40.85) }));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[39.2, 41.7]], '從最早動到的前半秒，到最晚的動畫做完後半秒');
  assert.ok(d.why.includes('章節角標的時間'), d.why.join('｜'));
  // 沒變：沒有要重畫的
  assert.deepEqual(I.diffStates(a, state({ chb: badge(40), tween: tw(39.7, 40.5) })).ranges, []);
  // 補錄台在底片第 30 秒插入 0.7 秒，角標只晚 0.35 秒收（照對應表應該晚 0.7 秒）→ 插入的停頓＋角標那幾秒，後面照搬
  const ins = state({ film: 100.7, foot: [[0, 100.7, 0]], segs: [['s1', 10, 5], ['s2', 50.7, 5]], caps: [['第一句', 10, 12], ['第二句', 50.7, 52.7]], sigs: { 'assets/rough.mp4': 'r2' }, chb: badge(40.35), tween: tw(40.05, 40.85),
    extra: { roughFrom: { sig: 'r', map: [{ r1: 0, r2: 30, d: 0 }, { r1: 30, r2: 1e9, d: 0.7 }] } } });
  d = I.diffStates(a, ins);
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[30, 30.7], [39.55, 42.05]], '舊的換算過去是 40.7／40.4／41.2，新的是 40.35／40.05／40.85：最早 40.05 的前半秒，到 41.2 那個 0.35 秒的動畫做完後半秒');
  assert.deepEqual(d.map.pieces.map((p) => p.n), [0, 21]);
  // 角標的字變了、多一個動畫（不是一行對一行）、同一個角標在挪動的時間裡還有別的動畫、底片運鏡變了 → 整支
  assert.match(I.diffStates(a, state({ chb: badge(40, '改名'), tween: tw(39.7, 40.5) })).full, /章節角標或其他常駐元素/);
  assert.match(I.diffStates(a, state({ chb: badge(40), tween: tw(39.7, 40.5, `tl.set('#chb-1', { opacity: 0 }, 41);`) })).full, /章節角標/);
  assert.match(I.diffStates(a, state({ chb: badge(40), tween: tw(4, 40.5) })).full, /章節角標/, '收掉的動畫挪到進場之前：先後順序換了');
  assert.match(I.diffStates(state({ tween: `tl.to('#footage', { scale: 1.1, duration: 1 }, 20);` }), state({ tween: `tl.to('#footage', { scale: 1.2, duration: 1 }, 20);` })).full, /底片運鏡/);
});

test('remapIndex：底片檔重做過時，#footage 以外用底片的標籤（子母畫面）「從底片第幾秒開始」跟著換；用到的底片跨過插入點就重畫', () => {
  const pip = (html, list) => html.replace('<div id="el-captions"', () => `${list.map(([id, s, d, ms]) => `<video id="pipv-${id}" src="assets/rough.mp4" data-start="${s}" data-duration="${d}" data-media-start="${ms}" data-track-index="7" muted playsinline></video>`).join('\n')}\n<div id="el-captions"`);
  const withPip = (st, list) => ({ ...st, index: pip(st.index, list) });
  const round = (d) => d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]);
  const roughFrom = { sig: 'r', map: [{ r1: 0, r2: 30, d: 0 }, { r1: 30, r2: 1e9, d: 0.7 }] };
  const ins = (list) => withPip(state({ film: 100.7, foot: [[0, 100.7, 0]], segs: [['s1', 10, 5], ['s2', 50.7, 5]], caps: [['第一句', 10, 12], ['第二句', 50.7, 52.7]], sigs: { 'assets/rough.mp4': 'r2' }, extra: { roughFrom } }), list);
  // 插入點之前的不動；之後的：片子的時間、底片的時間都晚 0.7 秒 → 都不用重畫
  let d = I.diffStates(withPip(state(), [['a', 12, 3, 12], ['b', 60, 5, 60]]), ins([['a', 12, 3, 12], ['b', 60.7, 5, 60.7]]));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[30, 30.7]]);
  // 新的沒有跟著換（還指著舊的秒數＝畫面內容不一樣）→ 那一段重畫
  d = I.diffStates(withPip(state(), [['b', 60, 5, 60]]), ins([['b', 60.7, 5, 60]]));
  assert.deepEqual(round(d), [[30, 30.7], [60.7, 65.7]]);
  // 子母畫面放的是插入點前後的底片（第 28–33 秒）：中間多了一段停頓，舊畫面不能用
  d = I.diffStates(withPip(state(), [['c', 70, 5, 28]]), ins([['c', 70.7, 5, 28]]));
  assert.deepEqual(round(d), [[30, 30.7], [70.7, 75.7]]);
  // 底片檔沒重做（只是剪掉一段）：從底片第幾秒開始不換
  const cut = withPip(afterCut(), [['b', 58.921, 5, 60]]);
  d = I.diffStates(withPip(state(), [['b', 60, 5, 60]]), cut);
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(d.ranges, []);
});

test('diffStates：底片層的位移和縮放（半畫面、側邊欄把講者推到一邊）只重畫值不一樣的時間；immediateRender 寫不寫不算改；讀不懂的寫法、疊在一起 → 整支', () => {
  const inAt = (t, first = false) => `tl.fromTo('#footage', { x: 0 }, { x: 540, duration: 0.7, ease${first ? '' : ', immediateRender: false'} }, ${t});`;
  const outAt = (t) => `tl.fromTo('#footage', { x: 540 }, { x: 0, duration: 0.7, ease, immediateRender: false }, ${t});`;
  const reset = (t) => `tl.set('#footage', { x: 0 }, ${t});`;
  const zoom = (a, b) => [`tl.fromTo('#footage', { scale: 1 }, { scale: 1.25, duration: 0.2, ease: 'expo.out', immediateRender: false }, ${a});`, `tl.set('#footage', { scale: 1 }, ${b});`];
  const st = (...lines) => state({ tween: lines.flat().join('\n') });
  const round = (d) => d.ranges.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]);
  // 上次：片尾前把講者推到右邊（80 秒進、90 秒回）。build 只有第一個位移不寫 immediateRender: false
  const a = st(inAt(80, true), outAt(90));
  // 這次前面多一段半畫面（20 秒進、30 秒直接歸位）：原本那一行變成第二個，多了 immediateRender: false——那一行不算改，只重畫 20–30 秒
  let d = I.diffStates(a, st(inAt(20, true), reset(30), inAt(80), outAt(90)));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[19.9, 30.1]], '位移開始的前 0.1 秒到歸位後 0.1 秒');
  assert.ok(d.why.includes('底片位移或縮放的時間'), d.why.join('｜'));
  // 反過來（拿掉那一段）也一樣；只有 immediateRender 不同、完全沒變：沒有要重畫的
  assert.deepEqual(round(I.diffStates(st(inAt(20, true), reset(30), inAt(80), outAt(90)), a)), [[19.9, 30.1]]);
  d = I.diffStates(a, st(inAt(80), outAt(90)));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(d.ranges, []);
  assert.deepEqual(I.diffStates(a, st(inAt(80, true), outAt(90))).ranges, []);
  // 回來的時間晚 2 秒：舊的 90 開始回、新的 92 才回 → 90 到 92.7 都不一樣
  assert.deepEqual(round(I.diffStates(a, st(inAt(80, true), outAt(92)))), [[89.9, 92.8]]);
  // 推出去的距離變了：從那個動畫開始，到回來的動畫做完為止（回來的起點也跟著變）
  d = I.diffStates(a, st(inAt(80, true).replace('x: 540', 'x: 480'), outAt(90).replace('x: 540', 'x: 480')));
  assert.deepEqual(round(d), [[79.9, 90.8]]);
  // 縮放是另一條：加一段放大（40–42 秒）
  d = I.diffStates(a, st(inAt(80, true), outAt(90), zoom(40, 42)));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[39.9, 42.1]]);
  // 片長變了（底片第 30 秒插入 0.7 秒）：舊的位移換算過去剛好就是新的 → 只有插入的停頓；再多一段半畫面 → 加上那幾秒
  const ins = (...lines) => state({ film: 100.7, foot: [[0, 100.7, 0]], segs: [['s1', 10, 5], ['s2', 50.7, 5]], caps: [['第一句', 10, 12], ['第二句', 50.7, 52.7]], sigs: { 'assets/rough.mp4': 'r2' }, tween: lines.flat().join('\n'),
    extra: { roughFrom: { sig: 'r', map: [{ r1: 0, r2: 30, d: 0 }, { r1: 30, r2: 1e9, d: 0.7 }] } } });
  d = I.diffStates(a, ins(inAt(80.7, true), outAt(90.7)));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[30, 30.7]]);
  d = I.diffStates(a, ins(inAt(20, true), reset(25), inAt(80.7), outAt(90.7)));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(round(d), [[19.9, 25.1], [30, 30.7]]);
  // 整支：不認得的寫法（就算那一行沒變）、歸位落在位移還沒做完的時候、同一個時間兩個、一建好就套上的起點不是預設值
  assert.match(I.diffStates(st(inAt(80, true), outAt(90), `tl.to('#footage', { y: 10, duration: 1 }, 5);`), st(inAt(80, true), outAt(92), `tl.to('#footage', { y: 10, duration: 1 }, 5);`)).full, /底片運鏡/);
  assert.match(I.diffStates(a, st(inAt(20, true), reset(20.3), inAt(80), outAt(90))).full, /底片運鏡/);
  assert.match(I.diffStates(a, st(inAt(80, true), outAt(90), reset(90))).full, /底片運鏡/);
  assert.match(I.diffStates(a, st(inAt(80, true), `tl.fromTo('#footage', { x: 540 }, { x: 0, duration: 0.7, ease }, 90);`)).full, /底片運鏡/);
});

test('diffStates：新加的素材、檔名帶內容雜湊（片尾換圖）不算全片的改動，用到它的元素自己會被比出來；沒帶雜湊、舊內容提過它、同名換內容、被拿掉 → 整支', () => {
  const withImg = (st, file, sigs) => ({ ...st, index: st.index.replace('<div id="el-captions"', () => `<img id="end-img" class="clip" src="assets/brand/${file}" data-start="95" data-duration="5" data-track-index="8">\n<div id="el-captions"`), sigs: { ...st.sigs, ...sigs } });
  const OLD = 'ending-0720da7c75.png', NEW = 'ending-427994710d.jpg';
  const a = withImg(state(), OLD, { [`assets/brand/${OLD}`]: 'e1' });
  // 換片尾圖：新檔進來、舊檔還留著，片尾那個元素改用新檔 → 只重畫片尾
  let d = I.diffStates(a, withImg(state(), NEW, { [`assets/brand/${OLD}`]: 'e1', [`assets/brand/${NEW}`]: 'e2' }));
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(d.ranges, [[95, 100]]);
  assert.ok(d.why.some((w) => /end-img/.test(w)), d.why.join('｜'));
  // 新檔進來但沒有人用：不用重畫
  d = I.diffStates(a, { ...a, sigs: { ...a.sigs, [`assets/brand/${NEW}`]: 'e2' } });
  assert.equal(d.full, null, String(d.full));
  assert.deepEqual(d.ranges, []);
  // 整支：檔名沒帶雜湊（kit 的樣式可能早就寫了這個檔名）、舊的 index.html 已經提過它（上次是缺檔的狀態）、同一個檔名換了內容、舊檔被拿掉
  assert.match(I.diffStates(a, { ...a, sigs: { ...a.sigs, 'assets/brand/logo.png': 'l1' } }).full, /assets\/brand\/logo\.png 變了/);
  const broken = withImg(state(), NEW, { [`assets/brand/${OLD}`]: 'e1' });
  assert.match(I.diffStates(broken, { ...broken, sigs: { ...broken.sigs, [`assets/brand/${NEW}`]: 'e2' } }).full, /ending-427994710d\.jpg 變了/);
  assert.match(I.diffStates(a, { ...a, sigs: { ...a.sigs, [`assets/brand/${OLD}`]: 'e9' } }).full, /ending-0720da7c75\.png 變了/);
  const gone = { ...a, sigs: { ...a.sigs } };
  delete gone.sigs[`assets/brand/${OLD}`];
  assert.match(I.diffStates(a, gone).full, /ending-0720da7c75\.png 變了/);
});

test('diffStates：疊上去的補錄（原本那一句的底片切成不出聲的一支、多一條新錄音）→ 畫面一格都不用重畫，聲音重混；和剪掉一段同時發生也一樣；底片多了別的屬性 → 整支', () => {
  const RETAKE = '<audio id="retake-mA" src="assets/retakes/mA-0123456789.wav" data-start="40" data-duration="3.1" data-track-index="32" data-volume="1"></audio>';
  const overlay = (st, parts) => {
    const vids = parts.map(([s, d, ms, how], i) => `<video id="rough${i ? `-${i + 1}` : ''}" src="assets/rough.mp4" data-start="${s}" data-duration="${d}" data-media-start="${ms}" data-track-index="0"${how === 'mute' ? ' muted' : ` data-has-audio="true"${how || ''}`} playsinline></video>`).join('\n');
    const index = st.index.replace(/<div id="footage">[\s\S]*?<\/div>/, `<div id="footage">\n${vids}\n</div>`).replace('<audio id="bed"', `${RETAKE}\n<audio id="bed"`);
    return { ...st, index, sigs: { ...st.sigs, 'assets/retakes/mA-0123456789.wav': 'take' } };
  };
  const SPLIT = [[0, 40, 0, ' data-fade-out="0.02"'], [40, 3, 40, 'mute'], [43, 57, 43, ' data-fade-in="0.02"']];
  const b = overlay(state(), SPLIT);
  const d = I.diffStates(state(), b);
  assert.equal(d.full, null);
  assert.deepEqual(d.ranges, [], '畫面沒有要重畫的');
  assert.equal(d.audio, true);
  assert.match(d.why[0], /補錄疊上去；畫面沒變/);
  assert.deepEqual(d.map.pieces.map((p) => [p.o1, p.o2, p.d]), [[0, 100, 0]], '切開的三支還是同一條畫面');
  // 聲音可以直接混：不出聲的那一支不算，新錄音算一軌
  const mix = I.audioOnlyHtml(b.index).mix;
  assert.deepEqual(mix.map((x) => x.id), ['rough', 'rough-3', 'retake-mA', 'bed', 'sfx0']);
  assert.deepEqual(mix.filter((x) => x.id.startsWith('rough')).map((x) => [x.start, x.dur, x.from, x.fadeIn, x.fadeOut]), [[0, 40, 0, 0, 0.02], [43, 57, 43, 0.02, 0]]);
  // 還原補錄（三支接回一支）：一樣不用重畫
  const back = I.diffStates(b, state());
  assert.equal(back.full, null);
  assert.deepEqual(back.ranges, []);
  // 補錄＋後面剪掉一段：照剪掉一段的規則搬，補錄那幾秒不用另外重畫
  const cut = overlay(afterCut(), [[0, 30, 0, ' data-fade-out="0.02"'], [30, 10, 31.079, ' data-fade-in="0.02" data-fade-out="0.02"'], [40, 3, 41.079, 'mute'], [43, 55.921, 44.079, ' data-fade-in="0.02"']]);
  const d2 = I.diffStates(state(), cut);
  assert.equal(d2.full, null);
  assert.deepEqual(d2.ranges, []);
  assert.equal(d2.map.pieces.length, 2);
  // 底片的標籤多了不認得的屬性（不是聲音的）：照舊整支
  const odd = { ...b, index: b.index.replace(' muted playsinline', ' muted playsinline style="opacity:.5"') };
  assert.match(I.diffStates(state(), odd).full, /底片的設定變了/);
});
