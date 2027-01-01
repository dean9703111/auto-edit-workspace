// 影片開頭的封面（125、126）：一支影片只有一張生效、上傳與拿掉不刪使用者的檔、封面台的面板；
// 126 封面插在影片前面（停幾秒＋漸隱，沒有聲音），字幕、動畫、章節、驗收、剪輯台的時間都往後移；剪映素材不放；沒有封面的影片輸出一字不差
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEMPLATE, imp, lib, makeSrt, missingTools, needs, tmpDir } from './helpers.mjs';

const O = await imp('lib/cover-open.mjs');
const CV = await imp('lib/cover.mjs');
const { buildMain } = await imp('lib/main.mjs');
const { diffStates } = await imp('lib/incremental.mjs');
const { listAssets } = await imp('lib/assets-manifest.mjs');
const noUi = await missingTools('chrome', 'ffmpeg', 'puppeteer');

const project = (t, files = {}) => {
  const p = tmpDir(t, 'cover-open-');
  for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(p, f)), { recursive: true }); fs.writeFileSync(path.join(p, f), body); }
  return p;
};
const pic = (file, size = '640x360', color = 'orange') => { fs.mkdirSync(path.dirname(file), { recursive: true }); assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=${size}`, '-frames:v', '1', file]).status, 0); return file; };
const names = (p, dir) => { try { return fs.readdirSync(path.join(p, dir)).sort(); } catch { return []; } };

test('125、128 只有一張生效：資料夾的優先；封面台選的要另外勾才放；系統檔不算；兩張以上、不能用的格式要說清楚', (t) => {
  assert.equal(O.openCover(project(t)), null, '什麼都沒放');
  const picked = { 'work/cover/cover.json': JSON.stringify({ pick: 'mock', open: true, covers: {} }), 'output/cover/cover.jpg': 'x' };
  assert.equal(O.openCover(project(t, { ...picked, 'work/cover/cover.json': JSON.stringify({ pick: 'mock', covers: {} }) })), null, '只選定＝縮圖，不放進影片');
  assert.equal(O.openCover(project(t, { ...picked, 'work/cover/cover.json': JSON.stringify({ open: true, covers: {} }) })), null, '勾了但沒有選定的圖');
  assert.deepEqual([O.openCover(project(t, picked))].map((c) => [c.from, path.basename(c.file)])[0], ['studio', 'cover.jpg']);
  assert.equal(O.openCover(project(t, { 'output/cover/cover.jpg': 'x' })), null, '沒有選定就不放');
  const both = O.openCover(project(t, { ...picked, 'assets/cover/我的.PNG': 'x', 'assets/cover/.DS_Store': 'x', 'assets/cover/Thumbs.db': 'x', 'assets/cover/原稿.psd': 'x' }));
  assert.deepEqual([both.from, path.basename(both.file)], ['folder', '我的.PNG']);
  assert.match(O.openCover(project(t, { ...picked, 'assets/cover/a.jpg': 'x', 'assets/cover/b.webp': 'x' })).problem, /assets\/cover\/ 有 2 張圖（a\.jpg、b\.webp），影片開頭只能放一張 → /);
  assert.match(O.openCover(project(t, { 'assets/cover/a.heic': 'x' })).problem, /a\.heic 不能當封面 → 換成 JPG、PNG 或 WebP/);
});

test('125 上傳：放進 assets/cover/，原本的移到 work/cover/replaced/ 不刪；不是圖片就不換；拿掉一次就沒有封面，縮圖還在', async (t) => {
  if (!(await needs(t, 'ffmpeg'))) return;
  const p = project(t, { 'assets/cover/a.jpg': 'A', 'assets/cover/b.png': 'B', 'work/cover/cover.json': JSON.stringify({ pick: 'mock', open: true, at: 3, covers: {} }), 'output/cover/cover.jpg': 'P' });
  assert.throws(() => O.putOpenCover(p, Buffer.from('not an image'), 'png'), /讀不出圖片/);
  assert.deepEqual(names(p, 'assets/cover'), ['a.jpg', 'b.png'], '讀不出來：原本的都沒動，也沒留下暫存');
  const bytes = fs.readFileSync(pic(path.join(p, 'new.png')));
  O.putOpenCover(p, bytes, 'png');
  assert.deepEqual(names(p, 'assets/cover'), ['cover.png']);
  assert.deepEqual(names(p, 'work/cover/replaced').map((f) => fs.readFileSync(path.join(p, 'work/cover/replaced', f), 'utf8')), ['A', 'B']);
  O.putOpenCover(p, bytes, 'png');
  O.putOpenCover(p, bytes, 'png');
  assert.deepEqual(names(p, 'work/cover/replaced'), ['a.jpg', 'b.png', 'cover-2.png', 'cover.png'], '同名加編號，不互蓋');
  // 拿掉：資料夾的移走、選定的取消勾選；選定的縮圖本身不動
  assert.deepEqual(O.dropOpenCover(p), ['work/cover/replaced/cover-3.png']);
  assert.equal(O.openCover(p), null);
  assert.deepEqual(CV.readCover(p), { pick: 'mock', at: 3, covers: {} }, '只取消勾選，其他內容都在');
  assert.equal(fs.readFileSync(path.join(p, 'output/cover/cover.jpg'), 'utf8'), 'P');
  assert.deepEqual(O.dropOpenCover(p), []);
});

test('125 備圖：做成和畫布一樣大；比例合就不提醒，不合 ⚠；同一張不重做、換了圖檔名就換', async (t) => {
  if (!(await needs(t, 'ffmpeg'))) return;
  const { probeMedia } = await imp('lib/ff.mjs');
  const p = project(t), out = path.join(p, 'out'), src = path.join(p, 'assets/cover/a.png');
  pic(src);
  const wide = O.prepareOpenCover(O.openCover(p), out, { W: 1920, H: 1080 });
  assert.equal(wide.note, null);
  assert.match(wide.out, /^assets\/brand\/cover-1920x1080-[0-9a-f]{10}\.jpg$/);
  const mt = fs.statSync(path.join(out, wide.out)).mtimeMs;
  assert.equal(O.prepareOpenCover(O.openCover(p), out, { W: 1920, H: 1080 }).out, wide.out);
  assert.equal(fs.statSync(path.join(out, wide.out)).mtimeMs, mt);
  const tall = O.prepareOpenCover(O.openCover(p), out, { W: 1080, H: 1920 }), m = probeMedia(path.join(out, tall.out));
  assert.deepEqual([m.width, m.height], [1080, 1920]);
  assert.match(tall.note, /640×360，和影片（1080×1920）比例不一樣[\s\S]* → /);
  // 剪輯台拿指紋判斷預覽是不是舊的
  O.writeOpenInfo(out, wide);
  assert.equal(O.readOpenInfo(out), O.openCoverKey(O.openCover(p)));
  pic(src, '1280x720', 'navy');
  assert.notEqual(O.readOpenInfo(out), O.openCoverKey(O.openCover(p)));
  O.writeOpenInfo(out, null);
  assert.equal(O.readOpenInfo(out), null);
  fs.writeFileSync(src, 'broken');
  assert.throws(() => O.prepareOpenCover(O.openCover(p), out, { W: 1920, H: 1080 }));
});

// ---------- 126 插在影片前面 ----------
const { resolvePlan, jsonItems, formatReport } = await imp('lib/plan.mjs');
const { normalizeEdit, timeMap, COVER, leadOf } = await imp('lib/edit.mjs');
const { buildCaptions } = await imp('lib/captions.mjs');
const { parseSrt } = await imp('lib/srt.mjs');
const { capcutParts } = await imp('build.mjs');
const QC = await imp('qc.mjs');
const M = await imp('editor/model.mjs');
const W = await imp('editor/server/write.mjs');
const L = await lib();
const VD = 44, LEAD = 2.8, cues = parseSrt(makeSrt({ n: 12 }));
const SCENES = [
  { id: 's01', scene: 'concept', from: '#2', to: '#3e', sfx: 'ding', slots: { text: '一般字卡' } },
  { id: 's02', scene: 'fs-list', from: '#6', to: '#7e', slots: { title: '清單', items: ['一', '二', '三'] } },
];
const run = (edit, cover = true, scenes = SCENES) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], ...(edit !== undefined ? { edit } : {}), scenes }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), cover });
const pictureOf = (key) => ({ file: '/x.jpg', out: `assets/brand/cover-1920x1080-${key}.jpg` });
const mainOpts = (res, key) => ({ items: res.items, videoDur: res.outDur, captions: { compId: 'captions', file: 'compositions/captions.html' }, pip: res.globals.pip, sideShift: res.globals.sideShift, footage: res.footage, editFx: res.editFx, cover: key ? { ...pictureOf(key), ...res.edit.cover, lead: res.tm.lead } : null });
const main = (res, key, test = null) => buildMain({ ...mainOpts(res, key), test });
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.02, `${msg ?? ''} ${a} ≠ ${b}`);

test('126 沒有封面：寫了 edit.cover 也不留，主合成和沒寫時一字不差', () => {
  const a = run(undefined, false), b = run({ cover: { hold: 4, fade: 1 } }, false);
  assert.deepEqual([a.errors, b.errors, a.tm.lead, b.tm.lead, a.outDur, b.outDur], [[], [], 0, 0, VD, VD]);
  assert.equal(main(b).html, main(a).html);
  assert.ok(!main(a).html.includes('cover-'));
});

test('126 有封面：預設停 2.5 秒＋漸隱 0.3 秒；影片、字幕、動畫、音效整個往後 2.8 秒，底下是講者第一格、沒有聲音', () => {
  const a = run(undefined, false), b = run();
  assert.deepEqual(b.errors, []);
  assert.deepEqual([b.edit.cover, b.tm.lead, b.outDur], [{ hold: 2.5, fade: 0.3 }, LEAD, VD + LEAD]);
  for (const it of a.items) {
    const x = b.items.find((y) => y.id === it.id);
    near(x.start, it.start + LEAD, `${it.id} 起點`); near(x.end, it.end + LEAD, `${it.id} 終點`);
    if (it.sfx) near(x.sfx.at, it.sfx.at + LEAD, `${it.id} 音效`);
  }
  b.cuesOut.forEach((c, i) => near(c.spans?.[0]?.[0] ?? c.start, (a.cuesOut[i].spans?.[0]?.[0] ?? a.cuesOut[i].start) + LEAD, `#${i + 1}`));
  // 檢查報告給剪輯台的時間照舊是 rough 秒數
  assert.deepEqual(jsonItems(b).map((x) => [x.id, x.start, x.end]), jsonItems(a).map((x) => [x.id, x.start, x.end]));
  const { html, duration } = main(b, 'aaaaaaaaaa');
  assert.equal(duration, VD + LEAD);
  assert.match(html, /<video id="rough" src="assets\/rough\.mp4" data-start="2\.8" data-duration="44" data-media-start="0"/);
  assert.deepEqual(b.holds.map((h) => [h.id, h.at, h.s, h.e]), [['cover-open', 0, 0, LEAD]], '封面漸隱時露出的是講者的第一格');
  assert.match(html, /<div id="cover-open" class="clip" data-layout-ignore data-start="0" data-duration="2\.8" [^>]*z-index:90;/);
  assert.ok(html.includes("tl.fromTo('#cover-open', { opacity: 1 }, { opacity: 0, duration: 0.3, ease: 'sine.inOut' }, 2.5);"));
  assert.doesNotMatch(html.slice(0, html.indexOf('<script>')).replace(/<video id="rough"[\s\S]*$/, ''), /data-has-audio="true"/, '封面那幾秒沒有任何出聲的元素');
  assert.match(formatReport(b), /片頭封面 2\.8s（停 2\.5s、漸隱 0\.3s）/);
});

test('126 秒數可調、可以不漸隱；超出範圍擋下並說怎麼寫；淡入從封面結束開始', () => {
  const b = run({ cover: { hold: 4, fade: 0 }, fadeIn: 1 });
  assert.deepEqual([b.errors, b.tm.lead, b.outDur], [[], 4, VD + 4]);
  const html = main(b, 'aaaaaaaaaa').html;
  assert.ok(!html.includes("fromTo('#cover-open'"), '不漸隱＝直接切');
  assert.match(html, /id="cover-open"[^>]* data-duration="4"/);
  assert.equal(b.editFx.start, 4);
  for (const cover of [{ hold: 0.1 }, { hold: 20 }, { fade: 3 }, { hold: '2' }, 5]) {
    const { errors } = normalizeEdit({ cover }, { videoDur: VD });
    assert.equal(errors.length, 1, JSON.stringify(cover)); assert.match(errors[0], /edit\.cover/);
  }
});

test('126 和剪接一起：片頭剪掉、中間剪掉都先放封面；來回換算對得上；測試片段也照新的時間', () => {
  const cuts = [[0, 0.5], [20, 21]], b = run({ cuts });
  assert.deepEqual(b.errors, []);
  near(b.outDur, VD - 1.5 + LEAD);
  const tm = timeMap(cuts, VD, [], LEAD);
  for (const t of [0.5, 5, 19.9, 22, 43]) near(tm.unmapStart(tm.map(t)), t, '來回');
  near(tm.map(0.5), LEAD); near(tm.map(21), 19.5 + LEAD);
  const html = main(b, 'aaaaaaaaaa').html;
  assert.match(html, /<video id="rough" [^>]*data-start="2\.8" data-duration="19\.5" data-media-start="0\.5"/);
  assert.match(main(b, 'aaaaaaaaaa', { t0: 0, len: 4 }).html, /<img src="\.\.\/assets\/brand\/cover-/, '開頭的測試片段有封面');
  assert.ok(!main(b, 'aaaaaaaaaa', { t0: 3, len: 4 }).html.includes('id="cover-open"'), '過了封面的測試片段沒有');
});

test('126 剪映素材不放封面：主軌、每一段、字幕的時間都和沒有封面時一樣', () => {
  const parts = (res, key) => capcutParts(res, { mainOpts: mainOpts(res, key), outDur: res.outDur, captions: buildCaptions(res.cuesOut, { duration: res.outDur }), format: 'landscape' });
  const a = run(undefined, false), b = run(), A = parts(a, null), B = parts(b, 'aaaaaaaaaa');
  assert.equal(B.main.duration, A.main.duration);
  assert.equal(B.srt, A.srt);
  assert.deepEqual(B.segs.map((s) => [s.id, s.start, s.end]), A.segs.map((s) => [s.id, s.start, s.end]));
  for (const c of B.comps) assert.ok(!c.html.includes('id="cover-open"') && !c.html.includes('hold-cover-open'), c.file);
});

test('126 換封面圖：增量輸出只重畫封面那幾秒，聲音不重混', () => {
  const res = run(), state = (key) => ({ v: 1, quality: 'looks', fps: 30, hf: 'x', index: main(res, key).html, captions: null, sigs: { 'assets/brand/cover-1920x1080-aaaaaaaaaa.jpg': '1', ...(key === 'bbbbbbbbbb' ? { 'assets/brand/cover-1920x1080-bbbbbbbbbb.jpg': '2' } : {}) } });
  const d = diffStates(state('aaaaaaaaaa'), state('bbbbbbbbbb'));
  assert.deepEqual([d.full, d.ranges, d.audio], [null, [[0, LEAD]], false]);
});

test('126 驗收：完成影片秒數換回 rough 要扣掉封面；封面那幾秒靜止、沒聲音不算問題', () => {
  const edit = { cuts: [[20, 21]], cover: { hold: 3.2, fade: 0.3 } }, T = QC.timingOf(edit);
  near(QC.finalToRough(1, T), 0); near(QC.finalToRough(3.5 + 10, T), 10); near(QC.finalToRough(3.5 + 25, T), 26);
  const facts = { expected: 46.5, items: [{ id: 'a', start: 0, end: 44, opaque: false }], cuts: T, freezes: [[0, 3.3]], silences: [[0, 3.5]], blacks: [], duration: 46.5 };
  assert.equal(QC.freezeIssues(facts.freezes, facts.items, T, 3, [[0, 3.65]]).length, 0);
});

test('126 剪輯台：常數和 build 同一組；封面那幾秒是負的 rough 秒數，來回對得上、和 build 的換算一致；漸隱曲線', () => {
  assert.deepEqual(M.COVER, COVER);
  for (const cover of [{ hold: 2.5, fade: 0.3 }, { hold: 3.33, fade: 0 }, { hold: 0.5, fade: 2 }]) assert.equal(M.leadOf({ cover }), leadOf({ cover }));
  const edit = { cuts: [[0, 0.5], [20, 21]], stretch: [{ from: 30, to: 32, len: 3 }], cover: { hold: 2.5, fade: 0.3 } }, T = M.timing(edit), tm = timeMap(edit.cuts, VD, edit.stretch, LEAD);
  assert.equal(edit.cuts.lead, undefined, '不能改到 edit.cuts 本身');
  for (const t of [0.5, 5, 22, 29, 33, 43]) { near(M.outOf(t, T), tm.map(t), `outOf ${t}`); near(M.roughOf(M.outOf(t, T), T), t, `roughOf ${t}`); }
  for (const o of [0, 1, 2.7]) { near(M.roughOf(o, T), o - LEAD, '封面裡'); near(M.outOf(M.roughOf(o, T), T), o); }
  assert.equal(M.timing({ cuts: edit.cuts }), edit.cuts, '沒有封面：和以前同一個陣列');
  assert.deepEqual([M.coverAt(0, edit), M.coverAt(2.5, edit), M.coverAt(2.8, edit), M.coverAt(9, edit), M.coverAt(0, { cuts: [] })], [1, 1, 0, 0, 0]);
  near(M.coverAt(2.65, edit), 0.5);
  assert.deepEqual(M.normEdit({}).cover, undefined);
  assert.deepEqual(M.normEdit({ cover: { hold: 99 } }).cover, { hold: 10, fade: 0.3 });
});

test('126 存檔：和預設一樣就不寫；超出範圍整筆退回', () => {
  const save = (cover) => W.sanitizeEdit({ cuts: [], cover }, { videoDur: VD });
  assert.equal(save({ hold: 2.5, fade: 0.3 }).edit?.cover, undefined);
  assert.deepEqual(save({ hold: 4, fade: 0 }).edit.cover, { hold: 4, fade: 0 });
  assert.match(save({ hold: 40, fade: 0 }).errors.join(), /edit\.cover/);
});

test('126 命令列也能調：--set edit.cover.hold／fade 只動那個鍵；--unset 回到預設、不留空殼', async (t) => {
  const { setPlan, unsetPlan } = await imp('lib/plan-set.mjs');
  const p = project(t, { 'work/hyperframes/plan.json': JSON.stringify({ version: 1, edit: { cuts: [[1, 2]] }, scenes: [] }) }), read = () => JSON.parse(fs.readFileSync(path.join(p, 'work/hyperframes/plan.json'), 'utf8'));
  setPlan(p, { 'edit.cover.hold': '4', 'edit.cover.fade': '0' });
  assert.deepEqual(read().edit, { cuts: [[1, 2]], cover: { hold: 4, fade: 0 } });
  assert.throws(() => setPlan(p, { 'edit.cover.hold': '99' }), /0\.5–10/);
  unsetPlan(p, ['edit.cover.hold', 'edit.cover.fade']);
  assert.deepEqual(read().edit, { cuts: [[1, 2]] });
});

test('126 補錄台拿完成影片當畫面：知道前面有幾秒封面才用；改過封面還沒輸出就不用', (t) => {
  const p = project(t, { 'assets/cover/a.png': 'x', 'output/final.mp4': 'v' }), out = path.join(p, 'work/hyperframes');
  assert.equal(O.finalLead(p, out), null, '還沒 build 過');
  O.writeOpenInfo(out, { file: path.join(p, 'assets/cover/a.png'), lead: LEAD });
  const f = path.join(p, 'output/final.mp4'), later = new Date(Date.now() + 5000), old = new Date(Date.now() - 60000);
  fs.utimesSync(f, later, later);
  assert.equal(O.finalLead(p, out), LEAD);
  fs.utimesSync(f, old, old);
  assert.equal(O.finalLead(p, out), null, '輸出之後又改過封面');
  assert.equal(O.finalLead(project(t, { 'output/final.mp4': 'v' }), out.replace(p, '/nope')), 0, '沒有封面');
  assert.equal(O.coverLead(p, {}), LEAD); assert.equal(O.coverLead(p, { edit: { cover: { hold: 5 } } }), 5.3);
});

test('125 素材清單不看封面：剪乾淨之後換封面，不會被說成「素材被改過」', (t) => {
  const p = project(t, { 'assets/camera/a.mp4': 'x', 'assets/cover/a.png': 'x' });
  assert.deepEqual(listAssets(p).map((f) => f.path), ['assets/camera/a.mp4']);
});

test('125、128 封面台：選定只存縮圖、勾了才放進開頭；上傳、只有一張生效、拿掉、放了兩張會說；換了封面，預覽要更新', { skip: noUi }, async (t) => {
  const puppeteer = (await import('puppeteer-core')).default;
  const { startEditor } = await imp('editor.mjs');
  const { findChrome } = await imp('lib/audit-browser.mjs');
  const root = tmpDir(t, 'cover-open-ui-'), p = path.join(root, 'projects/demo'), work = path.join(p, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(root, 'shared'));
  fs.symlinkSync(TEMPLATE, path.join(root, 'shared/template'), 'junction');
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=640x360:rate=10', '-t', '4', '-pix_fmt', 'yuv420p', path.join(work, 'rough.mp4')]).status, 0);
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify({ version: 1, scenes: [] }));
  fs.writeFileSync(path.join(out, 'index.html'), '<html></html>');
  CV.writeCover(p, { covers: { mock: { title: '標題', mock: { kind: 'chat', bubbles: [{ text: '一' }] } } } });
  pic(CV.coverJpg(p, 'mock'), '192x108', 'black');
  const mine = pic(path.join(root, '我的封面.png'), '1920x1080', 'teal');
  const editor = await startEditor({ cwd: root, flags: { project: p, template: path.join(root, 'shared/template') }, port: 0, writeState: false });
  const stale = async () => (await (await fetch(new URL('/api/version', editor.url))).json()).stale;
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: findChrome(), headless: true });
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1500, height: 1000 });
    await page.goto(new URL('/cover', editor.url).href);
    const text = (id) => page.$eval(id, (el) => el.textContent);
    const until = (id, re) => page.waitForFunction((i, s) => new RegExp(s).test(document.querySelector(i).textContent), {}, id, re.source);
    await until('#openShot', /還沒有封面/);
    assert.equal(await page.$eval('#openRemove', (el) => el.hidden), true);
    assert.equal(await stale(), false);
    assert.equal(await page.$eval('#openPickedRow', (el) => el.hidden), true, '還沒選定：沒有東西可以勾');
    // 選定：只存縮圖，影片開頭還是沒有封面
    await page.waitForSelector('.cv-card[data-scene="mock"] [data-act="pick"]:not([disabled])');
    await page.click('.cv-card[data-scene="mock"] [data-act="pick"]');
    await until('.cv-card[data-scene="mock"] .cv-msg', /這是縮圖，不會放進影片/);
    assert.ok(fs.existsSync(path.join(p, 'output/cover/cover.jpg')));
    assert.match(await text('#openShot'), /還沒有封面/);
    assert.equal(await stale(), false, '影片沒有變');
    assert.deepEqual(await page.$eval('#openPickedRow', (el) => [el.hidden, el.textContent.trim(), el.querySelector('input').checked]), [false, '把選定的「情境模擬」放到影片開頭', false]);
    // 勾了才放進去；取消就拿掉；重新整理還記得
    await page.click('#openPicked');
    await until('#openNow', /下面選的「情境模擬」/);
    await until('#openMsg', /會放到影片開頭/);
    assert.equal(await stale(), true, '封面換了，完成影片預覽是舊的');
    await page.click('#openPicked');
    await until('#openShot', /還沒有封面/);
    assert.equal(await stale(), false);
    await page.click('#openPicked');
    await until('#openNow', /下面選的「情境模擬」/);
    await page.reload();
    await until('#openNow', /下面選的「情境模擬」/);
    assert.equal(await page.$eval('#openPicked', (el) => el.checked), true);
    // 上傳：蓋過選定的，圖真的看得到
    await (await page.$('#openFile')).uploadFile(mine);
    await until('#openNow', /assets\/cover\/cover\.png/);
    await until('#openMsg', /已放進 assets\/cover\//);
    await page.waitForFunction(() => document.querySelector('#openShot img')?.naturalWidth === 1920);
    assert.equal(await text('#openUpload'), '換一張');
    assert.equal(await page.$eval('#openPickedRow', (el) => el.hidden), true, '放了自己的圖就用那張');
    // 不是圖片：說清楚，原本的還在
    const bad = path.join(root, 'bad.png');
    fs.writeFileSync(bad, 'nope');
    await (await page.$('#openFile')).uploadFile(bad);
    await until('#openMsg', /讀不出圖片/);
    assert.deepEqual(names(p, 'assets/cover'), ['cover.png']);
    // 自己在資料夾多放一張：輪詢就會說
    pic(path.join(p, 'assets/cover/第二張.jpg'));
    await until('#openMsg', /有 2 張圖（cover\.png、第二張\.jpg）/);
    await until('#openShot', /還不能決定放哪一張/);
    // 拿掉：按一次就沒有封面，選定的縮圖還在
    await page.click('#openRemove');
    await until('#openShot', /還沒有封面/);
    assert.deepEqual(names(p, 'work/cover/replaced'), ['cover.png', '第二張.jpg']);
    assert.ok(await page.$('.cv-card[data-scene="mock"].picked'));
    assert.equal(await page.$eval('#openPicked', (el) => el.checked), false);
    assert.equal(await stale(), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await editor.close();
  }
});
