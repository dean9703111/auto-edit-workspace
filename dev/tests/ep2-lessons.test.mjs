// 096：EP2 做完以後回頭整理的幾個工具問題（子母畫面講者偏一邊、半畫面推移量卡在 480、…）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { imp } from './helpers.mjs';

const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), name)); tmps.push(d); return d; };

// ---------- 子母畫面照講者的頭置中（speakerCenter） ----------
test('096 headCenterX：動作範圍最上面那一帶的加權中位數；手比到一邊不會把中心拉走；動作太少回 null', async () => {
  const Q = await imp('qc.mjs');
  const W = 400, H = 300, dev = new Uint8Array(W * H);
  const paint = (x1, y1, x2, y2) => { for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) dev[y * W + x] = 200; };
  paint(220, 20, 280, 70);     // 頭：x 220–280（中心 250）
  paint(60, 120, 300, 280);    // 身體＋往左比的手：x 60–300（中心 180）
  const box = [60, 20, 300, 280];
  assert.equal(Q.headCenterX(dev, W, H, box), 250, '頭的中心，不是框的中心 180');
  assert.equal(Q.headCenterX(new Uint8Array(W * H), W, H, box), null);
  assert.equal(Q.headCenterX(dev, W, H, null), null);
});

test('096 qc.mjs speaker --write：頭和講者框中心差 24px 以上才寫 speakerCenter（接在 speakerBox 後面）；差不多、重量後不偏了就拿掉', async () => {
  const Q = await imp('qc.mjs');
  const p = tmp('hf-center-'), plan = path.join(p, 'work', 'hyperframes', 'plan.json');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, JSON.stringify({ version: 1, frame: [0, 0, 1920, 1080], scenes: [] }));
  const P = { project: p, plan };
  const w = Q.writeSpeakerBox(P, [489, 11, 1303, 942], { center: 970 });
  assert.deepEqual([w.wrote, w.center], [true, 970]);
  let j = JSON.parse(fs.readFileSync(plan, 'utf8'));
  assert.deepEqual(Object.keys(j), ['version', 'frame', 'scenes', 'speakerBox', 'speakerCenter']);
  assert.equal(j.speakerCenter, 970);
  assert.match(Q.speakerWriteLines(P, w).join('\n'), /speakerCenter 970 已寫進 .*講者的頭在 x 970，和講者框中心（x 896）不一樣/);
  // 已經有講者框：不覆寫，speakerCenter 也不動
  assert.equal(Q.writeSpeakerBox(P, [500, 0, 1300, 900], { center: 905 }).reason, 'exists');
  assert.equal(JSON.parse(fs.readFileSync(plan, 'utf8')).speakerCenter, 970);
  // --force 重量：這次頭在框中間（差 < 24）→ 舊的 speakerCenter 拿掉
  const w2 = Q.writeSpeakerBox(P, [500, 0, 1300, 900], { force: true, center: 910 });
  j = JSON.parse(fs.readFileSync(plan, 'utf8'));
  assert.deepEqual([w2.center, 'speakerCenter' in j, j.speakerBox], [null, false, [500, 0, 1300, 900]]);
});

test('096 pipGeometry：有 speakerCenter 時 "auto" 照它水平置中（橫式、直式）；手寫的 pipCrop 不受影響', async () => {
  const { pipGeometry } = await imp('lib/plan.mjs');
  const { canvasOf } = await imp('lib/canvas.mjs');
  const box = [489, 11, 1303, 942];
  const a = pipGeometry('auto', box), b = pipGeometry('auto', box, null, 970);
  assert.equal(Math.round(a.crop.x + a.crop.w / 2), 896, '以前：講者框中心');
  assert.equal(Math.round(b.crop.x + b.crop.w / 2), 970, '現在：頭的中心');
  assert.deepEqual([b.crop.w, b.crop.h, b.crop.y], [a.crop.w, a.crop.h, a.crop.y], '大小、上下不變');
  assert.deepEqual(pipGeometry([256, 0, 1427, 1070], box, null, 970).crop, { x: 256, y: 0, w: 1427, h: 1070 });
  // 靠邊時夾在畫面裡
  const e = pipGeometry('auto', [1200, 100, 1900, 1000], null, 1880);
  assert.ok(e.crop.x + e.crop.w <= 1920 + 1e-6);
  const C = canvasOf('portrait'), pbox = [300, 500, 800, 1700];
  const pa = pipGeometry('auto', pbox, C), pb = pipGeometry('auto', pbox, C, 600);
  assert.equal(Math.round(pa.crop.x + pa.crop.w / 2), 550);
  assert.equal(Math.round(pb.crop.x + pb.crop.w / 2), 600);
});

// ---------- 半畫面推移量 ----------
test('096 sideLayout：講者框偏向面板那一邊、要移超過 480 時，推過去框還在畫面裡就照算的移（EP2：544）；放不下停在 480；正中間照舊 480', async () => {
  const S = await imp('lib/speaker-side.mjs');
  const C = { W: 1920 };
  assert.equal(S.sideLayout([489, 11, 1303, 942], C).shift, 544, 'EP2：框中心 896 → 右半的中間 1440，右緣 1303+544=1847 還在畫面裡');
  assert.equal(S.sideLayout([700, 100, 1220, 1000], C).shift, 480, '正中間：和以前一樣');
  assert.equal(S.sideLayout([300, 100, 1500, 1000], C).shift, 480, '框太寬（右緣 1500，只剩 420）：停在 480');
  assert.equal(S.sideLayout([420, 100, 1380, 1000], C).shift, 536, '要移 540、右邊剩 540：照算（貼齊 8 的倍數）');
  // 講者在左（面板在右）：鏡像
  assert.equal(S.sideLayout([540, 100, 1500, 1000], C, { side: 'left' }).shift, -536);
  assert.equal(S.sideLayout([100, 100, 500, 1000], C, { side: 'center' }).shift, 960, '最多半個畫面寬（面板蓋得住）');
});

// ---------- 版面檢查補三條：太貼近角標、圓形徽章沒上下置中、框線被蓋住 ----------
const R = await imp('lib/audit-rules.mjs');
let n = 0;
const el = (o) => ({
  i: o.i ?? n++, tag: o.tag || 'div', desc: { id: '', cls: '', text: '', near: '', ...(o.desc || {}) },
  rect: o.rect, inner: o.inner || o.rect, text: !!o.textRect, textRect: o.textRect || null, inkRect: o.inkRect || null,
  fontSize: o.fontSize ?? 52, scale: 1, whiteSpace: 'normal', painted: !!o.painted, box: !!o.box, media: !!o.media, full: !!o.full, bg: !!o.bg, shaped: false,
  clipX: false, clipY: false, sw: 0, cw: 0, sh: 0, ch: 0, constraint: -1, clips: [], parent: o.parent ?? -1, moving: !!o.moving, allowOverflow: !!o.allowOverflow, allowCaption: false,
  pad: [0, 0, 0, 0], bw: o.bw || [0, 0, 0, 0], anc: o.anc || (o.parent != null && o.parent >= 0 ? [o.parent] : []), title: false, frame: !!o.frame, own: o.own || [], chars: o.chars ?? 0, ownFont: null,
  round: !!o.round, kit: !!o.kit, centered: false, widthShared: false, alpha: o.alpha ?? 1, shapeRect: null, allowOverlap: !!o.allowOverlap, allowSlack: false, allowTight: !!o.allowTight, pos: o.pos || 'static',
});
const item = (o = {}) => ({ id: 'x01', type: 'custom', label: 'custom x-a.html', start: 10, end: 18, D: 8, opaque: true, pip: false, seg: { layout: 'fullscreen' }, ...o });
const only = (fs_, rule) => fs_.filter((x) => x.rule === rule);

test('096 audit 太貼近角標：沒壓到但離右上角小節角標 < 16px ⚠（只報最近的）；夠遠不報；壓到照舊只報 ✖', () => {
  const badge = [1560, 56, 1860, 136];
  const js = (els) => R.judgeSample({ host: { start: 10 }, els }, { item: item(), t: 17.4, kind: 'done', layout: 'fullscreen', pipOn: false, speakerBox: null, sideShift: 0, badgeBox: badge });
  const card = (rect, id) => el({ rect, painted: true, desc: { id } });
  // 上緣 y 142：離角標下緣 6px，而且左右範圍有重疊
  const near = only(js([card([1200, 142, 1700, 400], 'a'), card([1300, 148, 1650, 300], 'b')]), 'badge-near');
  assert.equal(near.length, 1);
  assert.equal(near[0].level, 'warn');
  assert.match(near[0].msg, /太貼近右上角的小節角標：#a .*只有 6px/);
  assert.match(near[0].fix, /整組往下移 ≥ 10px（上緣 y ≥ 152）/);
  // 在角標左邊 8px
  assert.match(only(js([card([1000, 60, 1552, 130], 'c')]), 'badge-near')[0].fix, /往左移 ≥ 8px（右緣 ≤ 1544）/);
  // 夠遠（24px：y 160 起跳的版面）、在動、滿版底：不報
  assert.equal(only(js([card([1200, 160, 1700, 400], 'd')]), 'badge-near').length, 0);
  assert.equal(only(js([el({ rect: [1200, 142, 1700, 400], painted: true, moving: true })]), 'badge-near').length, 0);
  assert.equal(only(js([el({ rect: [0, 0, 1920, 1080], painted: true, full: true })]), 'badge-near').length, 0);
  // 壓到：只有 ✖
  const hit = js([card([1200, 100, 1700, 400], 'e')]);
  assert.deepEqual([only(hit, 'badge').length, only(hit, 'badge-near').length], [1, 0]);
});

test('096 audit 圓形徽章沒上下置中：圓裡的字靠上、圓在膠囊那一列裡靠上都 ⚠；置中、角落的小圓點、絕對定位的不報', () => {
  const lay = (els) => only(R.judgeLayout({ host: { start: 10 }, els }, { item: item(), t: 17.4, kind: 'done', layout: 'fullscreen' }), 'vcenter');
  // (1) 圓 48×48，數字墨水框 y 104–128（上 4、下 20）
  const up = lay([el({ i: 100, rect: [200, 100, 248, 148], round: true, painted: true, frame: true, textRect: [215, 100, 233, 140], inkRect: [215, 104, 233, 128], desc: { id: 'n1', text: '1' } })]);
  assert.equal(up.length, 1);
  assert.match(up[0].msg, /圓形徽章的字沒有上下置中：#n1.* 字上方 4px、下方 20px/);
  assert.match(up[0].fix, /字往下移 8px/);
  // 字在子元素裡也認得
  const kid = lay([el({ i: 110, rect: [200, 100, 248, 148], round: true, painted: true, frame: true, desc: { id: 'n2' } }), el({ i: 111, parent: 110, rect: [215, 100, 233, 140], textRect: [215, 100, 233, 140], inkRect: [215, 104, 233, 128], desc: { text: '2' } })]);
  assert.equal(kid.length, 1);
  // 置中（上 12、下 12）不報
  assert.equal(lay([el({ i: 120, rect: [200, 100, 248, 148], round: true, painted: true, frame: true, textRect: [215, 104, 233, 144], inkRect: [215, 112, 233, 136], desc: { text: '3' } })]).length, 0);
  // (2) 膠囊 72 高，圓 48：貼上（上 4、下 20）
  const pill = (i) => el({ i, rect: [100, 300, 700, 372], painted: true, frame: true, desc: { id: `pill${i}` } });
  const dot = (i, parent, y, o = {}) => el({ i, parent, rect: [116, y, 164, y + 48], round: true, painted: true, frame: true, desc: { id: `dot${i}` }, ...o });
  const row = lay([pill(130), dot(131, 130, 304)]);
  assert.equal(row.length, 1);
  assert.match(row[0].msg, /圓形徽章在 #pill130 裡沒有上下置中：上方 4px、下方 20px/);
  assert.match(row[0].fix, /徽章往下移 8px：那一列用 display: flex; align-items: center/);
  assert.equal(lay([pill(140), dot(141, 140, 312)]).length, 0, '置中');
  assert.equal(lay([pill(150), dot(151, 150, 304, { pos: 'absolute' })]).length, 0, '絕對定位：刻意放的');
  assert.equal(lay([pill(160), el({ i: 161, parent: 160, rect: [680, 304, 696, 320], round: true, painted: true, frame: true })]).length, 0, '角落的小圓點（比那一列矮很多）');
  assert.equal(lay([el({ i: 170, rect: [100, 300, 700, 700], painted: true, frame: true }), dot(171, 170, 304)]).length, 0, '大卡片左上角的頭像：不是一列');
});

test('096 audit 框線被蓋住：流內的子元素比父層內容區寬，蓋到父層的框線 ⚠（EP2 x0818）；剛好貼齊、絕對定位、父層沒有框線不報', () => {
  const lay = (els) => only(R.judgeLayout({ host: { start: 10 }, els }, { item: item(), t: 17.4, kind: 'done', layout: 'fullscreen' }), 'border-cover');
  // 視窗被 flex 擠成 520 寬（含 4px 框線，內容區 x 104–616），裡面的畫面寫死 520 寬 → 蓋到右框線 4px 再超出 4px
  const win = (i) => el({ i, rect: [100, 100, 620, 500], painted: true, frame: true, bw: [4, 4, 4, 4], desc: { id: `win${i}` } });
  const f = lay([win(200), el({ i: 201, parent: 200, rect: [104, 180, 624, 472], media: true, tag: 'img', desc: { id: 'screen' } })]);
  assert.equal(f.length, 1);
  assert.match(f[0].msg, /框線被蓋住：#win200 的右框線（4px）被裡面的 #screen 蓋到 4px/);
  assert.match(f[0].fix, /#screen 的寬度減 8px，或 #win200 寫 box-sizing: border-box/);
  assert.equal(lay([win(210), el({ i: 211, parent: 210, rect: [104, 180, 616, 472], media: true })]).length, 0, '剛好貼齊內容區');
  assert.equal(lay([win(220), el({ i: 221, parent: 220, rect: [104, 180, 624, 472], media: true, pos: 'absolute' })]).length, 0, '絕對定位');
  assert.equal(lay([el({ i: 230, rect: [100, 100, 620, 500], painted: true, frame: true }), el({ i: 231, parent: 230, rect: [104, 180, 624, 472], media: true })]).length, 0, '沒有框線');
});

test('096 audit 框線被蓋住：流內那一層自己沒有底、裡面的圖蓋到框線也算（x0818 的 #screen 包 img）；裡面的圖沒超出不報', () => {
  const lay = (els) => only(R.judgeLayout({ host: { start: 10 }, els }, { item: item(), t: 17.4, kind: 'done', layout: 'fullscreen' }), 'border-cover');
  const win = (i) => el({ i, rect: [100, 100, 620, 500], painted: true, frame: true, bw: [4, 4, 4, 4], desc: { id: `win${i}` } });
  const scr = (i, parent) => el({ i, parent, rect: [104, 180, 624, 472], pos: 'relative', desc: { id: 'screen' } });
  const f = lay([win(300), scr(301, 300), el({ i: 302, parent: 301, anc: [301, 300], rect: [104, 180, 624, 472], media: true, tag: 'img', pos: 'absolute' })]);
  assert.equal(f.length, 1);
  assert.match(f[0].msg, /#win300 的右框線（4px）被裡面的 #screen 蓋到 4px/);
  assert.equal(lay([win(310), scr(311, 310), el({ i: 312, parent: 311, anc: [311, 310], rect: [104, 180, 600, 472], media: true, pos: 'absolute' })]).length, 0, '外層比較寬但看得見的圖沒碰到框線');
});

// ---------- 實際開瀏覽器量：三條檢查用到的欄位（round、pos、bw、inkRect、anc）頁面量測真的有給 ----------
const B = await imp('lib/audit-browser.mjs');
const { TEMPLATE } = await import('./helpers.mjs');
let chrome = null, runtime = null;
try { chrome = B.chromeCandidates()[0] || null; runtime = B.findRuntime({}).file; } catch { /* 沒裝 */ }
test('096 瀏覽器實量：框線被蓋住（x0818 的寫法）、圓形徽章在膠囊裡靠上、圓裡的字靠上都抓得到；改好的寫法不報', { skip: !(chrome && runtime) && '找不到 HyperFrames 的 Chrome 或 runtime（先跑 npx hyperframes browser ensure）', timeout: 60000 }, async () => {
  const dir = tmp('hf-096-page-');
  fs.mkdirSync(path.join(dir, 'kit'));
  fs.mkdirSync(path.join(dir, 'compositions'));
  for (const f of ['gsap.min.js', 'scene-motion.js']) fs.copyFileSync(path.join(TEMPLATE, 'kit', f), path.join(dir, 'kit', f));
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head><meta charset="UTF-8"><script src="kit/gsap.min.js"></script><script src="kit/scene-motion.js"></script>
<style>*{margin:0;padding:0;box-sizing:border-box}body{background:#000}#main-root{position:relative;width:1920px;height:1080px;overflow:hidden}</style></head><body>
<div id="main-root" data-composition-id="main" data-start="0" data-duration="4" data-width="1920" data-height="1080" data-fps="30">
  <div id="el-x01" data-composition-id="x-t" data-composition-src="compositions/x-t.html" data-start="0.5" data-duration="3" data-track-index="1" data-width="1920" data-height="1080" style="z-index:20"></div>
</div>
<script>(function(){ window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.set({}, {}, 4); window.__timelines['main'] = tl; })();</script>
</body></html>`);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  fs.writeFileSync(path.join(dir, 'compositions', 'x-t.html'), `<!doctype html><html lang="zh-Hant"><head><meta charset="UTF-8"><title>x-t</title></head><body>
<template id="x-t-template">
  <style>
    #x-t { position: absolute; inset: 0; }
    #x-t .win { position: absolute; top: 160px; width: 520px; border: 4px solid #111; border-radius: 18px; background: #fff; }
    #x-t .bar { height: 78px; border-bottom: 4px solid #111; }
    #x-t .screen { position: relative; height: 292px; overflow: hidden; }
    #x-t .screen img { position: absolute; left: 0; top: 0; height: 292px; display: block; }
    #x-t .pill { position: absolute; left: 120px; width: 600px; height: 72px; display: flex; gap: 16px; padding: 0 16px; background: #fff; border: 4px solid #111; border-radius: 36px; }
    #x-t .dot { width: 44px; height: 44px; border-radius: 50%; background: #111; color: #fff; font-size: 28px; text-align: center; }
  </style>
  <div id="x-t" data-composition-id="x-t" data-width="1920" data-height="1080" data-duration="3">
    <div class="win" id="w-bad" style="left:120px"><div class="bar"></div><div class="screen" id="s-bad" style="width:520px"><img src="${png}" style="width:520px"></div></div>
    <div class="win" id="w-ok" style="left:760px;width:528px"><div class="bar"></div><div class="screen" id="s-ok" style="width:520px"><img src="${png}" style="width:520px"></div></div>
    <div class="pill" id="p-bad" style="top:600px;align-items:flex-start"><div class="dot" id="d-bad" style="line-height:30px">1</div></div>
    <div class="pill" id="p-ok" style="top:720px;align-items:center"><div class="dot" id="d-ok" style="display:flex;align-items:center;justify-content:center;line-height:1">2</div></div>
  </div>
  <script>(function () { const tl = gsap.timeline({ paused: true }); tl.fromTo('#w-bad', { opacity: 0 }, { opacity: 1, duration: 0.3 }, 0); tl.set({}, {}, 3); window.__timelines['x-t'] = tl; })();</script>
</template></body></html>`);
  const S = await B.openSession({ dir, chrome, runtime });
  try {
    await S.seek(2.9);
    const m = await S.measure({ hostId: 'el-x01', W: 1920, H: 1080 });
    const f = R.judgeLayout(m, { item: { id: 'x01', label: 'custom x-t.html', type: 'custom', compId: 'x-t', start: 0.5, end: 3.5, D: 3 }, t: 2.9, kind: 'done', layout: 'fullscreen' });
    const bc = only(f, 'border-cover'), vc = only(f, 'vcenter');
    assert.deepEqual(bc.map((x) => x.el.id), ['w-bad'], JSON.stringify(bc.map((x) => x.msg)));
    assert.match(bc[0].msg, /#w-bad 的右框線（4px）被裡面的 #s-bad 蓋到 4px/);
    assert.deepEqual(vc.map((x) => x.el.id), ['d-bad'], JSON.stringify(vc.map((x) => x.msg)));
  } finally { await S.close(); }
});

// ---------- 章節卡數量比對 ----------
test('096 build：講稿有幾章（##）就要有幾張章節卡，少了 ⚠ 並指出哪一章、第一句是 #幾；一開頭的那一章不用；"chapterCards": false 不提醒', async () => {
  const { resolvePlan, scriptChapterHeads } = await imp('lib/plan.mjs');
  const { parseSrt } = await imp('lib/srt.mjs');
  const { lib, makeSrt } = await import('./helpers.mjs');
  const L = await lib(), cues = parseSrt(makeSrt({ n: 12 }));
  const md = '# 片名\n\n## 開場\n\n第 1 句字幕內容\n\n## ① 痛點\n\n### 小節\n\n> 畫面：示意\n\n第 4 句字幕內容\n\n## ② 做法\n\n第 7 句字幕內容\n\n## 結語\n\n第 10 句字幕內容\n';
  assert.deepEqual(scriptChapterHeads(md), { heads: [{ title: '開場', first: '第 1 句字幕內容' }, { title: '① 痛點', first: '第 4 句字幕內容' }, { title: '② 做法', first: '第 7 句字幕內容' }, { title: '結語', first: '第 10 句字幕內容' }], lead: false });
  assert.equal(scriptChapterHeads('先講一段\n\n## 一\n\n內容').lead, true);
  const pd = tmp('ch-count-');
  fs.writeFileSync(path.join(pd, '講稿.md'), md);
  const ch = (id, at, num, title) => ({ id, scene: 'chapter', at, slots: { num, title, sub: '副標' } });
  const card = { id: 's01', scene: 'quote', from: '#2', to: '#3e', slots: { text: '一句話' } };
  const run = (scenes, extra = {}) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, ...extra }, cues, videoDur: 44, lib: L, outDir: os.tmpdir(), projectDir: pd });
  const hit = (r) => r.warnings.filter((w) => w.startsWith('講稿有 4 章'));
  // 三張都有：不提醒
  const full = run([card, ch('c1', '#4', '01', '痛點'), ch('c2', '#7', '02', '做法'), ch('c3', '#10', '03', '結語')]);
  assert.deepEqual([full.errors, hit(full)], [[], []], full.errors.join('\n'));
  // 少中間那一章
  const one = hit(run([card, ch('c1', '#4', '01', '痛點'), ch('c3', '#10', '03', '結語')]));
  assert.equal(one.length, 1);
  assert.match(one[0], /^講稿有 4 章（##），扣掉一開頭的那一章要 3 張章節卡，plan\.json 只有 2 張（01 章節轉場） → 少了：「② 做法」（第一句 #7） → 在那一句前面加一段 \{ "scene": "chapter", "at": "#N"/);
  // 全漏（EP2 當時的狀況）
  assert.match(hit(run([card]))[0], /只有 0 張（01 章節轉場） → 少了：「① 痛點」（第一句 #4）、「② 做法」（第一句 #7）、「結語」（第一句 #10）/);
  // 刻意不放
  assert.deepEqual(hit(run([card], { chapterCards: false })), []);
  // 沒有講稿、講稿只有一章：不提醒
  const pd2 = tmp('ch-count-');
  assert.ok(!resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [card] }, cues, videoDur: 44, lib: L, outDir: os.tmpdir(), projectDir: pd2 }).warnings.some((w) => w.includes('張章節卡')));
});

// ---------- speakerCenter 在 build 裡 ----------
test('096 build：plan.json 的 speakerCenter 讓子母畫面 "auto" 照頭置中；不在講者框裡 ⚠ 並不用；講者框偏左時半畫面推移量照算（不卡 480）', async () => {
  const { resolvePlan } = await imp('lib/plan.mjs');
  const { parseSrt } = await imp('lib/srt.mjs');
  const { lib, makeSrt } = await import('./helpers.mjs');
  const L = await lib(), cues = parseSrt(makeSrt({ n: 12 }));
  const scenes = [{ id: 's01', scene: 'quote', from: '#2', to: '#3e', slots: { text: '一句話' } }];
  const run = (extra) => resolvePlan({ plan: { version: 1, speakerBox: [489, 11, 1303, 942], scenes, ...extra }, cues, videoDur: 44, lib: L, outDir: os.tmpdir() });
  const mid = (r) => Math.round(r.globals.pip.crop.x + r.globals.pip.crop.w / 2);
  const a = run({}), b = run({ speakerCenter: 970 }), c = run({ speakerCenter: 1500 });
  assert.deepEqual([a.errors, b.errors, c.errors], [[], [], []]);
  assert.deepEqual([mid(a), mid(b), mid(c)], [896, 970, 896]);
  assert.ok(c.warnings.some((w) => w.startsWith('speakerCenter（講者頭部中心的 x）要是講者框 x 範圍內的數字（489–1303），現在是 1500')));
  assert.ok(!b.warnings.some((w) => w.startsWith('speakerCenter')));
  assert.equal(a.globals.sideShift, 544);
  assert.equal(run({ sideShift: 480 }).globals.sideShift, 480, '寫死的照舊');
});

// ---------- 紅框／模糊自動檢查（螢幕錄影段） ----------
// EP2 全片 177 個紅框人工看了一輪，7 個不對：3 個缺一邊（build 有 ⚠，但和 4 個「運鏡還沒停」的誤報混在一起）、
// 1 個框在全螢幕模糊上、1 個出現時被上一段的退場蓋住——後兩種以前完全不報
const { missingTools } = await import('./helpers.mjs');
const noFf = await missingTools('ffmpeg');
test('096 螢幕錄影：紅框缺一邊寫出超出幾 px、要縮多少；出現那一刻運鏡還沒停不報；紅框框在大片打碼上、打碼太大、上一段退場還蓋著都 ⚠', { skip: noFf && `缺 ${noFf}` }, async () => {
  const { spawnSync } = await import('node:child_process');
  const L = await imp('lib/media.mjs');
  const { canvasOf } = await imp('lib/canvas.mjs');
  const { timeMap } = await imp('lib/edit.mjs');
  const root = tmp('hf-096-media-'), proj = path.join(root, 'projects', 'p1');
  fs.mkdirSync(path.join(proj, 'assets', 'screen'), { recursive: true });
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=30', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', path.join(proj, 'assets', 'screen', 'a.mp4')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const tm = timeMap([], 60);
  const run = (seg, opts = {}) => {
    const errs = [], warns = [];
    const s = { id: 'v01', type: 'media', pip: false, ...seg, src: 'assets/screen/a.mp4' };
    const media = L.checkMediaSeg(s, { projectDir: proj, err: (x) => errs.push(x), warn: (x) => warns.push(x) });
    assert.ok(media, errs.join('\n'));
    const it = { id: s.id, seg: s, media, start: 10, end: 20, z: 20, enterFx: 'cut', exitFx: 'cut' };
    L.validateMedia(it, { cues: [], tm, pipAt: () => false, canvas: canvasOf('landscape'), err: (x) => errs.push(x), warn: (x) => warns.push(x), ...opts });
    assert.deepEqual(errs, []);
    return warns.join('\n');
  };
  // 推近到左半（×2）以後，右半的框有一大段在畫面外
  const cut = run({ marks: [{ at: '+4', until: '+8', box: [400, 200, 200, 100] }], moves: [{ at: '+1', to: [0, 135, 480, 270], dur: 1 }] });
  assert.match(cut, /marks\[0\] 框的東西有一截在畫面外（右邊超出 \d+px），紅框已經收進畫面裡、但框不到整個東西 → 調整 moves 或 crop/);
  // 同一個框，出現時鏡頭正要拉回全景（0.3 秒後就停）：停下來框完整，不報
  const settle = run({ start: [0, 135, 480, 270], marks: [{ at: '+4', until: '+8', box: [400, 200, 200, 100] }], moves: [{ at: '+3.3', to: [0, 0, 960, 540], dur: 1 }] });
  assert.doesNotMatch(settle, /超出畫面|在畫面外/, settle);
  // 紅框框在一大片打碼上（打碼框比紅框大 3 倍以上）
  const blur = run({ marks: [{ at: '+2', until: '+4', box: [300, 200, 120, 40] }], redact: [{ at: '+0', until: '+5', box: [100, 100, 700, 300] }] });
  assert.match(blur, /marks\[0\]（0:12\.00–0:15\.00）框的地方有 100% 被 redact\[0\] 打碼蓋住（0:12\.00–0:15\.00），框到的是糊掉的畫面 → redact\[0\] 的 until 收在紅框出現之前（"\+2" 之前）/);
  assert.match(blur, /redact\[0\] 蓋住畫面的 41%（幾乎整個畫面都糊掉/);
  // 打碼在紅框出現前就收掉、紅框和打碼差不多大（故意框「這裡已遮」）：不報
  // （121：29% 的一整塊改成提醒拆小塊，作者「一開始有先模糊全部，我希望按照後面模糊的方向設計」）
  const early = run({ marks: [{ at: '+2', until: '+4', box: [300, 200, 120, 40] }], redact: [{ at: '+0', until: '+1.8', box: [100, 100, 500, 300] }] });
  assert.doesNotMatch(early, /打碼蓋住/);
  assert.match(early, /redact\[0\] 一塊蓋住畫面的 29%/);
  assert.doesNotMatch(run({ marks: [{ at: '+2', until: '+4', box: [300, 200, 120, 40] }], redact: [{ box: [296, 196, 128, 48] }] }), /打碼蓋住|蓋住畫面的/);
  // 上一段的退場和這段重疊到 10.45 秒：右邊的框前 0.4 秒看不到；左邊的框很快露出來；沒有重疊不報
  const seam = { seamIn: { id: 'x09', end: 10.45 } };
  const right = run({ marks: [{ at: '+0.02', until: '+3', box: [700, 200, 200, 100] }] }, seam);
  assert.match(right, /marks\[0\]（0:10\.02）出現時上一段 x09 的退場還蓋著它（要到 0:10\.4\d 才整個露出來），紅框前 0\.\d+ 秒看不到 → at 延到 0:10\.4\d 之後（這段開頭 \+0\.4\d? 秒/);
  assert.doesNotMatch(run({ marks: [{ at: '+0.02', until: '+3', box: [40, 200, 200, 100] }] }, seam), /退場還蓋著/);
  assert.doesNotMatch(run({ marks: [{ at: '+0.5', until: '+3', box: [700, 200, 200, 100] }] }, seam), /退場還蓋著/);
  assert.doesNotMatch(run({ marks: [{ at: '+0.02', until: '+3', box: [700, 200, 200, 100] }] }), /退場還蓋著/);
});

test('096 qc.mjs marks：每個紅框一格（出現後 0.4 秒；不到 0.45 秒的框取消失前），標第幾個框與那一刻的字幕；--only 只列那幾段', async () => {
  const Q = await imp('qc.mjs');
  const items = [
    { id: 'x01', type: 'custom' },
    { id: 'm02', type: 'media', media: { marks: [{ i: 0, at: 10, until: 12 }, { i: 1, at: 13, until: 13.3 }] } },
    { id: 'm03', type: 'media', media: { marks: [] } },
    { id: 'm04', type: 'media', media: { marks: [{ i: 0, at: 20.5, until: 24 }] } },
  ];
  const cues = [{ start: 9, end: 12.5, text: '先點這個按鈕' }, { start: 12.5, end: 15, text: '一二三四五六七八九十一二三四五六七八九十一二三四五' }, { start: 21, end: 25, text: '再看右邊' }];
  assert.deepEqual(Q.marksList(items, cues), [
    { id: 'm02', i: 0, at: 10.4, text: '框 1｜先點這個按鈕' },
    { id: 'm02', i: 1, at: 13.25, text: '框 2｜一二三四五六七八九十一二三四五六七八九十一二…' },
    { id: 'm04', i: 0, at: 20.9, text: '框 1｜一二三四五六七八九十一二三四五六七八九十一二…' },   // 兩句之間：用前一句
  ]);
  assert.deepEqual(Q.marksList(items, cues, new Set(['m04'])).map((x) => x.id), ['m04']);
  assert.deepEqual(Q.marksList([{ id: 'x01', type: 'custom' }], cues), []);
});

// ---------- 段的頭尾：開頭一閃、退場沒跟上 ----------
test('096 瀏覽器實量：開頭看得到 0.35 秒就不見的內容 ⚠（正常進場的不報）；段尾半畫面面板收回去、不在面板裡的內容留在原地 ⚠（面板裡的不報）', { skip: !(chrome && runtime) && '找不到 HyperFrames 的 Chrome 或 runtime（先跑 npx hyperframes browser ensure）', timeout: 60000 }, async () => {
  const dir = tmp('hf-096-edge-');
  fs.mkdirSync(path.join(dir, 'kit'));
  fs.mkdirSync(path.join(dir, 'compositions'));
  for (const f of ['gsap.min.js', 'scene-motion.js']) fs.copyFileSync(path.join(TEMPLATE, 'kit', f), path.join(dir, 'kit', f));
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head><meta charset="UTF-8"><script src="kit/gsap.min.js"></script><script src="kit/scene-motion.js"></script>
<style>*{margin:0;padding:0;box-sizing:border-box}body{background:#000}#main-root{position:relative;width:1920px;height:1080px;overflow:hidden}</style></head><body>
<div id="main-root" data-composition-id="main" data-start="0" data-duration="6" data-width="1920" data-height="1080" data-fps="30">
  <div id="el-x01" data-composition-id="x-t" data-composition-src="compositions/x-t.html" data-start="0.5" data-duration="5" data-track-index="1" data-width="1920" data-height="1080" style="z-index:20"></div>
</div>
<script>(function(){ window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.set({}, {}, 6); window.__timelines['main'] = tl; })();</script>
</body></html>`);
  fs.writeFileSync(path.join(dir, 'compositions', 'x-t.html'), `<!doctype html><html lang="zh-Hant"><head><meta charset="UTF-8"><title>x-t</title></head><body>
<template id="x-t-template">
  <style>
    #x-t { position: absolute; inset: 0; }
    #x-t .sc-side { position: absolute; left: 0; top: 0; width: 960px; height: 1080px; background: #fff; }
    #x-t .card { position: absolute; width: 300px; height: 120px; background: #0b1020; color: #fff; font-size: 40px; }
  </style>
  <div id="x-t" data-composition-id="x-t" data-width="1920" data-height="1080" data-duration="5">
    <div class="sc-side" id="panel"><div class="card" id="in-panel" style="left:80px;top:700px">面板裡</div></div>
    <div class="card" id="flash" style="left:1080px;top:100px">載入中</div>
    <div class="card" id="old" style="left:1480px;top:100px">舊圖</div>
    <div class="card" id="normal" style="left:1080px;top:300px">正常進場</div>
    <div class="card" id="stay" style="left:480px;top:500px">沒跟上</div>
  </div>
  <script>(function () { const tl = gsap.timeline({ paused: true });
    tl.fromTo('#flash', { opacity: 0 }, { opacity: 1, duration: 0.1 }, 0.2);              // 0.2 秒進場
    tl.to('#flash', { opacity: 0, duration: 0.1 }, 0.9);                                  // 1 秒就不見：開頭一閃
    tl.to('#old', { opacity: 0, duration: 0.1 }, 0.5);                                    // 段一開始就在、換掉：起始畫面，不報
    tl.fromTo('#normal', { opacity: 0 }, { opacity: 1, duration: 0.3 }, 0.6);
    tl.fromTo('#panel', { x: 0 }, { x: -960, duration: 0.7, ease: 'none', immediateRender: false }, 4.3);   // 段尾面板往左收
    tl.set({}, {}, 5); window.__timelines['x-t'] = tl; })();</script>
</template></body></html>`);
  const S = await B.openSession({ dir, chrome, runtime });
  try {
    const at = async (t) => { await S.seek(t); return S.measure({ hostId: 'el-x01', W: 1920, H: 1080 }); };
    const it = { id: 'x01', label: 'custom x-t.html', type: 'custom', compId: 'x-t', start: 0.5, end: 5.5, D: 5 };
    const starts = []; for (const t of R.EDGE.starts) starts.push({ t, m: await at(it.start + t) });
    const d = await at(4.5), x = await at(it.end - R.EDGE.x);
    const f = R.judgeEdges({ starts, d, x }, { item: it, tX: it.end - R.EDGE.x });
    assert.deepEqual(f.map((z) => [z.level, z.rule, z.el.id]), [['warn', 'flash', 'flash'], ['warn', 'exit-stay', 'stay']], JSON.stringify(f.map((z) => z.msg)));
    assert.ok(f[0].msg.startsWith('開頭一閃：#flash「載入中」 在段開頭 0.35 秒進場，1.1 秒就不見了'), f[0].msg);
    assert.match(f[1].msg, /退場沒跟上：段尾半畫面面板往左收了 \d+px，#stay「沒跟上」 還留在原地/);
    // 缺量測、不是 custom：不判
    assert.deepEqual(R.judgeEdges({ starts: starts.slice(0, 2), d, x: null }, { item: it }), []);
    assert.deepEqual(R.judgeEdges({ starts, d, x }, { item: { ...it, type: 'scene' } }), []);
  } finally { await S.close(); }
});

// ---------- 講者中心、半畫面推移量：剪輯台換構圖、設計說明也跟著 ----------
test('096 剪輯台換構圖：speakerCenter 和 speakerBox 一樣跟著新的框換算，只改那幾個鍵、其他排版不動；沒有 speakerCenter 的不會多寫', async () => {
  const W = await imp('editor/server/write.mjs');
  const ctx = { canvas: { W: 1920, H: 1080 }, srtText: '' };
  const text = '{\n  "version": 1,\n  "frame": [182, 144, 1664, 936],\n  "speakerBox": [600, 200, 1400, 1000],\n  "speakerCenter": 1000,\n  "scenes": [\n    { "id": "s01", "scene": "quote", "from": "#1", "to": "#1e", "slots": { "text": "一行寫完的段" } }\n  ]\n}\n';
  const r = W.applySave(text, { frame: null }, ctx);
  assert.deepEqual(r.errors || [], []);
  assert.equal(r.text, text.replace('  "frame": [182, 144, 1664, 936],\n', '').replace('[600, 200, 1400, 1000]', '[702, 317, 1395, 1011]').replace('"speakerCenter": 1000', '"speakerCenter": 1049'), '182 + 1000 × 1664 ÷ 1920 = 1049');
  assert.deepEqual(r.notes, ['speakerBox 跟著新的框換算：[600, 200, 1400, 1000] → [702, 317, 1395, 1011]', 'speakerCenter 跟著新的框換算：1000 → 1049']);
  // 換一個框（不是拿掉）：換到新框裡的座標
  const r2 = W.applySave(text, { frame: [0, 0, 1664, 936] }, ctx);
  assert.equal(r2.plan.speakerCenter, 1210, '(182 + 866.67) × 1920 ÷ 1664');
  // 沒有 speakerCenter：不多寫
  const bare = W.applySave(text.replace('  "speakerCenter": 1000,\n', ''), { frame: null }, ctx);
  assert.equal('speakerCenter' in bare.plan, false);
  assert.equal(bare.notes.length, 1);
});

test('096 設計說明（brief）的半畫面畫布：講者右移幾 px 和 build 同一個算法（EP2 框偏左 → 544，不是寫死 480）；plan.json 寫了 sideShift 照它', async () => {
  const F = await imp('lib/flow.mjs');
  const brief = (top) => {
    const p = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-brief96-'));
    fs.mkdirSync(path.join(p, 'work'), { recursive: true });
    const srt = path.join(p, 'work', 'rough.srt');
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:05,000\n第一句\n');
    const plan = { ...top, scenes: [{ id: 'd1', design: true, layout: 'side', from: '#1', to: '#1e' }] };
    assert.deepEqual(F.ensureBriefs({ project: p, srt, templateDir: TEMPLATE }, plan, [{ id: 'd1', start: 0, end: 5, out: {} }]).map((x) => x.id), ['d1']);
    const b = fs.readFileSync(path.join(p, 'work', 'briefs', 'd1.md'), 'utf8');
    fs.rmSync(p, { recursive: true, force: true });
    return b;
  };
  assert.match(brief({ speakerBox: [489, 11, 1303, 942] }), /## 畫布：半畫面[\s\S]*講者右移 544，在 x 1033–1847（右半邊），不要畫到那裡。/);
  assert.match(brief({ speakerBox: [700, 100, 1220, 1000] }), /講者右移 480，在 x 1180–1700（右半邊）/);
  assert.match(brief({ speakerBox: [489, 11, 1303, 942], sideShift: 400 }), /講者右移 400，在 x 889–1703（右半邊）/);
  assert.match(brief({}), /講者右移到右半邊，不要畫到那裡。/);
});
