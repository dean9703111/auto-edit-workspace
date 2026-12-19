// 107：使用者反覆退回的四件事改成工具做：紅框壓到字、運鏡晃、框裡的字沒置中、講完伸手露出來
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { imp, tmpDir, lib } from './helpers.mjs';

const { markFit, fitAll, FIT } = await imp('lib/mark-fit.mjs');
const { handMotion, HAND } = await imp('lib/hand-hold.mjs');
const M = await imp('lib/media.mjs');
const R = await imp('lib/audit-rules.mjs');
const { timeMap } = await imp('lib/edit.mjs');
const { canvasOf } = await imp('lib/canvas.mjs');
const { resolvePlan, formatReport } = await imp('lib/plan.mjs');
const L = await lib();

// ---------- 紅框貼合 ----------
// 白底上畫「字」：每個字 24×28，裡面是直條（有筆畫邊緣）；一行字間隔 6
const W = 1000, H = 600;
const blank = () => new Uint8Array(W * H).fill(255);
const rect = (g, x, y, w, h, v = 0) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) g[j * W + i] = v; };
const word = (g, x, y, n) => { for (let k = 0; k < n; k++) { for (let s = 0; s < 4; s++) rect(g, x + k * 30 + s * 6, y, 3, 28); rect(g, x + k * 30, y + 12, 22, 3); } return [x, y, n * 30 - 8, 28]; };

// 框線內緣到某個範圍四邊各留多少 px（box 外 6px 是框線中心、線寬 4）
const gaps = (b, [x, y, w, h]) => [x - b[0], y - b[1], b[0] + b[2] - x - w, b[1] + b[3] - y - h].map((v) => v + FIT.line - FIT.sw / 2);
const near = (g, want, tol = 2) => assert.ok(g.every((v, i) => Math.abs(v - (want[i] ?? want)) <= tol), JSON.stringify(g));

test('107 紅框貼合：四邊留白剛好的不動；壓到字、貼太緊、一邊太寬的，移完四邊一樣寬（字高 × 0.3，8–14px）', () => {
  const g = blank(), T = word(g, 300, 200, 6), [x, y, w, h] = T;
  const fit = (box) => markFit(g, W, H, box, { k: 1 });
  assert.equal(fit([x - 5, y - 5, w + 10, h + 10]).box, null, '四邊都 9px');
  const a = fit([x - 12, y - 12, w + 24, 20]);   // 下邊切過字的中間
  assert.deepEqual(a.cut, ['下']); near(gaps(a.box, T), [8]);
  const b = fit([x + 1, y - 5, w + 4, h + 10]);  // 左邊貼著字
  assert.deepEqual([b.cut, b.tight], [[], ['左']]); near(gaps(b.box, T), [8]);
  assert.ok(b.moved <= FIT.move);
  const c = fit([x - 5, y - 5, w + 36, h + 10]); // 右邊太寬
  assert.deepEqual([c.cut, c.tight, c.odd], [[], [], ['右']]); near(gaps(c.box, T), [8]); assert.equal(c.moved, 0);
  assert.equal(fit([x - 80, y - 5, w + 160, h + 10]).box, null, '刻意框一大塊的不收');
});

test('107 紅框貼合：淡色底的按鈕框在底色外面；太寬那一邊有很淡的內容就不收；框外的細分隔線不算', () => {
  const g = blank(); rect(g, 280, 188, 220, 52, 246); const T = word(g, 300, 200, 6);
  for (const b of [[262, 170, 256, 88], [284, 192, 212, 44]]) near(gaps(markFit(g, W, H, b, { k: 1 }).box, [280, 188, 220, 52]), [8], 2.5);
  const f = blank(); word(f, 300, 200, 6); for (let k = 0; k < 4; k++) rect(f, 494 + k * 4, 205, 2, 18, 235);
  const r = markFit(f, W, H, [295, 195, 222, 38], { k: 1 });
  assert.ok(!r.box || r.box[0] + r.box[2] >= 510, JSON.stringify(r));
  const d = blank(); const U = word(d, 300, 200, 6); rect(d, 290, 241, 192, 2, 225);
  near(gaps(markFit(d, W, H, [295, 195, 212, 38], { k: 1 }).box, U), [8]);
  assert.ok(T);
});

test('107 紅框貼合：框句子裡的幾個字，左邊擠、右邊也跟著收，不會一邊 2px 一邊 30px', () => {
  const g = blank(); word(g, 300, 200, 10);
  const b = markFit(g, W, H, [388, 195, 122, 38], { k: 1 }).box, r = gaps(b, [390, 200, 112, 28]);
  assert.ok(Math.abs(r[0] - r[2]) <= FIT.least, JSON.stringify(r));
});

test('107 紅框貼合：旁邊有別的字就停在兩者正中間；卡片的長邊框線、單獨一個游標不算字；大標題也認得', () => {
  const g = blank();
  word(g, 300, 200, 6); word(g, 300, 244, 6);   // 兩行字只隔 16px
  const a = markFit(g, W, H, [290, 190, 194, 30], { k: 1 });
  const line = a.box[1] + a.box[3] + FIT.line;
  assert.ok(line > 229 && line < 243, `框線 ${line} 要在兩行中間`);
  assert.deepEqual(a.left, []);
  // 伸出框外的卡片長框線、壓在框線上的孤零零一個游標：不算
  const c = blank(); word(c, 300, 200, 6); rect(c, 100, 180, 800, 2); rect(c, 100, 180, 2, 300);
  for (let j = 0; j < 30; j++) rect(c, 700, 226 + j, Math.min(j + 1, 18), 1);
  assert.equal(markFit(c, W, H, [288, 188, 500, 52], { k: 1 }).cut.length, 0);
});

const ff = spawnSync('ffmpeg', ['-version']).status === 0;
const pgm = (dir, name, g) => { const p = path.join(dir, `${name}.pgm`), q = path.join(dir, `${name}.png`); fs.writeFileSync(p, Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), Buffer.from(g)])); spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', p, q]); return q; };
const project = (t) => { const dir = tmpDir(t, 'st-'); fs.mkdirSync(path.join(dir, 'assets', 'images'), { recursive: true }); fs.mkdirSync(path.join(dir, 'assets', 'screen'), { recursive: true }); fs.mkdirSync(path.join(dir, 'work')); fs.writeFileSync(path.join(dir, 'assets', 'screen', 'v.mp4'), ''); return dir; };
const run = (dir, seg, { start = 10, end = 20, probe } = {}) => {
  const errs = [], warns = [], s = { id: 'v01', type: 'media', src: 'assets/screen/v.mp4', ...seg };
  const media = M.checkMediaSeg(s, { projectDir: dir, ...(probe === null ? {} : { probe: probe || (() => ({ width: 1920, height: 1080, duration: 60, hasAudio: false })) }), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  assert.ok(media, errs.join('\n'));
  M.validateMedia({ id: s.id, seg: s, media, start, end, z: 20, enterFx: 'fade', exitFx: 'fade' }, { cues: [], tm: timeMap([], 120), canvas: canvasOf('landscape'), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  return { m: media, errs, w: warns.join('\n') };
};

test('107 build 自動貼齊：壓到字的框畫出來就是貼好的位置（plan 不改）、量過的記在 work/.jobs；"fit": false 不動；要移太多的只提醒＋建議的 box', { skip: !ff && '沒有 ffmpeg' }, (t) => {
  const dir = project(t), g = blank(); word(g, 300, 200, 6); word(g, 300, 400, 6);
  fs.renameSync(pgm(dir, 'a', g), path.join(dir, 'assets', 'images', 'a.png'));
  const seg = (mk) => ({ src: 'assets/images/a.png', kenburns: false, marks: [{ at: '+1', until: '+5', box: [288, 188, 196, 32], ...mk }] });
  const a = run(dir, seg({}), { probe: null }), raw = run(dir, seg({ fit: false }), { probe: null });
  assert.deepEqual([a.errs, raw.errs], [[], []]);
  assert.equal(a.m.fits.length, 1);
  assert.ok(a.m.marks[0].rect[3] > raw.m.marks[0].rect[3] + 5, '框往下長，包住整行字');
  assert.equal(raw.m.fits, undefined);
  const far = run(dir, seg({ box: [288, 188, 196, 24] }), { probe: null });
  assert.equal(far.m.fits, undefined);
  assert.match(far.w, /marks\[0\] 紅框下邊壓到字.* → .*"box": \[\d+, \d+, \d+, \d+\].*"fit": false/);
  assert.match(run(dir, seg({ box: [288, 188, 196, 20] }), { probe: null }).w, /marks\[0\] 紅框下邊切過字，框裡沒有一整個東西/);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'work', '.jobs', 'mark-fit.json'), 'utf8'))).length, 3);
  assert.match(run(dir, seg({ fit: 'no' }), { probe: null }).errs.join(), /marks\[0\]\.fit 要是 true／false/);
  assert.deepEqual(fitAll([{ file: path.join(dir, 'assets', 'images', 'a.png'), secs: [null], box: [10, 10, 50, 50], k: 1 }])[0].cut, []);
});

// ---------- 運鏡 ----------
test('107 運鏡：放大不到 1.25 倍自動不推；同一段換到另一個推近的位置 ⚠ 並給合成的框；要看的東西偏一邊 ⚠', (t) => {
  const dir = project(t), go = (seg) => run(dir, seg);
  const a = go({ moves: [{ at: '+2', to: [90, 50, 1740, 980] }] });
  assert.deepEqual([a.m.cams.length, a.m.still, a.errs], [0, 1, []]);
  const s = go({ start: [90, 50, 1740, 980] });
  assert.deepEqual([s.m.start, s.m.open, s.m.still], [null, null, 1]);
  const b = go({ moves: [{ at: '+1', to: [100, 100, 1100, 619] }, { at: '+5', to: [300, 200, 1200, 675] }] });
  assert.match(b.w, /moves\[1\] 從一個推近的位置換到另一個.*兩塊合成一個框，只推一次："to": \[100, 100, 1400, 775\]/);
  const far = go({ moves: [{ at: '+1', to: [0, 0, 1100, 619] }, { at: '+5', to: [820, 461, 1100, 619] }] });
  assert.match(far.w, /兩塊離太遠，整段不要推近/);
  assert.doesNotMatch(go({ moves: [{ at: '+1', to: [100, 100, 1100, 619] }, { at: '+5', to: 'full' }] }).w, /換到另一個/);
  const off = go({ moves: [{ at: '+1', to: [500, 200, 1200, 675] }], marks: [{ at: '+4', until: '+8', box: [520, 300, 800, 200] }] });
  assert.match(off.w, /moves\[0\] 推近後要看的東西偏左 \d+px，沒有左右置中 → 框改成 \[\d+, 200, 1200, 675\]/);
  assert.doesNotMatch(go({ moves: [{ at: '+1', to: [500, 200, 1200, 675] }], marks: [{ at: '+4', until: '+8', box: [700, 300, 800, 200] }] }).w, /左右置中/);
});

// ---------- 框裡的字置中 ----------
const el = (o) => ({ tag: 'div', desc: { id: '', cls: '', text: '' }, rect: [0, 0, 0, 0], bw: [0, 0, 0, 0], alpha: 1, anc: [], pos: 'static', own: [], chars: 0, ...o });
test('107 框裡的字：方塊裡的字偏下 ⚠ 並寫出要移幾 px；置中的、靠左的長條、裡面有圖示的、多行的不報', () => {
  const lay = (els) => R.judgeLayout({ host: { start: 10 }, els }, { item: { id: 'x1', type: 'custom', start: 10, end: 18, D: 8 }, t: 17.4, kind: 'done', layout: 'fullscreen' }).filter((x) => x.rule === 'center-text');
  const box = (ink, o = {}) => el({ i: 1, rect: [100, 100, 212, 212], painted: true, frame: true, text: true, fontSize: 80, centered: true, inkRect: ink, textRect: ink, ctr: ink, pad: [0, 0, 0, 0], fixBox: { sel: '#tile', lh: 112, flex: false, h: 112 }, desc: { id: 'tile', text: '3' }, ...o });
  const a = lay([box([133, 127, 179, 194])]);   // 上 27、下 18
  assert.equal(a.length, 1);
  assert.match(a[0].msg, /框裡的字沒有置中：#tile.*上 27px、下 18px/);
  assert.match(a[0].fix, /字往上移 5px：box-sizing: border-box; height: 112px; line-height: 103px/);
  assert.match(lay([box([133, 127, 179, 194], { pad: [20, 10, 20, 10] })])[0].data.css, /^padding-top: 5\.5px; padding-bottom: 14\.5px$/);
  assert.match(lay([box([133, 127, 179, 194], { fixBox: { sel: '#tile', lh: 80, flex: true, h: 112 } })])[0].data.css, /height: 112px; padding-bottom: 9px$/);
  assert.equal(lay([box([133, 123, 179, 190])]).length, 0, '上 23、下 22');
  assert.match(lay([box([115, 123, 161, 190])])[0].msg, /左 15px、右 51px/);
  assert.equal(lay([box([120, 123, 300, 190], { rect: [100, 100, 900, 212], centered: false })]).length, 0, '靠左的長條');
  assert.equal(lay([box([133, 127, 179, 194]), el({ i: 2, anc: [1], tag: 'svg', rect: [110, 110, 130, 130] })]).length, 0, '有圖示');
  assert.equal(lay([box([120, 110, 190, 205], { rect: [100, 100, 400, 400] })]).length, 0, '卡片不是一行的框');
});

test('107 --fix-center 寫進動畫檔：集中在一塊、再跑一次合併不重複', async () => {
  const { centerStyle } = await imp('audit.mjs');
  const a = centerStyle('<style>\n    #a { color: red; }\n  </style>\n<p></p>', new Map([['#a', 'height: 10px; line-height: 8px']]));
  assert.match(a, /107 自動置中.*\n    #a \{ height: 10px !important; line-height: 8px !important \}\n    \/\* 107 end \*\/\n  <\/style>/);
  const b = centerStyle(a, new Map([['#a', 'height: 10px; line-height: 7px'], ['#b > :nth-child(2)', 'padding-top: 1px']]));
  assert.equal(b.match(/107 自動置中/g).length, 1);
  assert.doesNotMatch(b, /8px/);
  assert.match(b, /#b > :nth-child\(2\) \{ padding-top: 1px !important \}/);
});

// ---------- 講完伸手 ----------
test('107 換章前定格：動作大（≥ 6%）的章節才定格、換畫面（≥ 60%）不算；時間從講完到章節卡蓋滿；報告列出來', () => {
  const cues = [{ n: 1, start: 1, end: 4, text: '上一章' }, { n: 2, start: 7, end: 10, text: '新章第一句' }];
  cues.pauses = [[4, 7]];
  const go = (pct, ask = []) => resolvePlan({ plan: { version: 1, scenes: [{ id: 'c1', scene: 'chapter', at: '#2', slots: { num: '01', title: '開始', sub: '說明' } }] }, cues, videoDur: 20, lib: L, outDir: os.tmpdir(), ...(pct == null ? {} : { motionOf: (l) => { ask.push(...l); return l.map((x) => ({ ...x, pct })); } }) });
  const ask = [], r = go(8.4, ask);
  assert.equal(r.holds.length, 1);
  assert.equal(r.holds[0].s, 4);
  assert.ok(r.holds[0].e > r.items.find((x) => x.id === 'c1').start + 0.5);
  assert.ok(ask[0].times[0] > 4 && ask[0].times.at(-1) < r.holds[0].e);
  assert.match(formatReport(r), /換章前自動定格 1 處.*：c1/);
  for (const p of [4.7, 98, null]) assert.equal(go(p).holds, undefined);
});

test('107 handMotion：真的影片，靜止的是 0、有東西大動的量得到；量過的用快取', { skip: !ff && '沒有 ffmpeg' }, (t) => {
  const dir = tmpDir(t, 'hm-'), f = path.join(dir, 'a.mp4'), c = path.join(dir, 'c.json');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=640x360:r=30:d=4', '-vf', "drawbox=x=100:y=60:w=200:h=160:color=white:t=fill:enable='gte(t,2.2)'", '-pix_fmt', 'yuv420p', f]);
  const [still, move] = handMotion(f, [{ id: 'a', at: 0.5, times: [0.6, 1] }, { id: 'b', at: 2, times: [2.1, 2.5] }], c);
  assert.ok(still.pct < 1 && move.pct > HAND.pct && move.pct < HAND.cut, JSON.stringify([still, move]));
  assert.ok(fs.existsSync(c));
});
