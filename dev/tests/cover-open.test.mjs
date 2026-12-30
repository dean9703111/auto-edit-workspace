// 影片開頭的封面（125）：一支影片只有一張生效、上傳與拿掉不刪使用者的檔、主合成只疊開頭一秒、換封面只重畫開頭、封面台的面板。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEMPLATE, imp, missingTools, needs, tmpDir } from './helpers.mjs';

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

test('125 只有一張生效：資料夾的優先，沒有才用封面台選的；系統檔不算；兩張以上、不能用的格式要說清楚', (t) => {
  assert.equal(O.openCover(project(t)), null, '什麼都沒放');
  const picked = { 'work/cover/cover.json': JSON.stringify({ pick: 'mock', covers: {} }), 'output/cover/cover.jpg': 'x' };
  assert.deepEqual([O.openCover(project(t, picked))].map((c) => [c.from, path.basename(c.file)])[0], ['studio', 'cover.jpg']);
  assert.equal(O.openCover(project(t, { 'output/cover/cover.jpg': 'x' })), null, '沒有選定就不放');
  const both = O.openCover(project(t, { ...picked, 'assets/cover/我的.PNG': 'x', 'assets/cover/.DS_Store': 'x', 'assets/cover/Thumbs.db': 'x', 'assets/cover/原稿.psd': 'x' }));
  assert.deepEqual([both.from, path.basename(both.file)], ['folder', '我的.PNG']);
  assert.match(O.openCover(project(t, { ...picked, 'assets/cover/a.jpg': 'x', 'assets/cover/b.webp': 'x' })).problem, /assets\/cover\/ 有 2 張圖（a\.jpg、b\.webp），影片開頭只能放一張 → /);
  assert.match(O.openCover(project(t, { 'assets/cover/a.heic': 'x' })).problem, /a\.heic 不能當封面 → 換成 JPG、PNG 或 WebP/);
});

test('125 上傳：放進 assets/cover/，原本的移到 work/cover/replaced/ 不刪；不是圖片就不換；拿掉一次拿一張', async (t) => {
  if (!(await needs(t, 'ffmpeg'))) return;
  const p = project(t, { 'assets/cover/a.jpg': 'A', 'assets/cover/b.png': 'B', 'work/cover/cover.json': JSON.stringify({ pick: 'mock', at: 3, covers: {} }), 'output/cover/cover.jpg': 'P' });
  assert.throws(() => O.putOpenCover(p, Buffer.from('not an image'), 'png'), /讀不出圖片/);
  assert.deepEqual(names(p, 'assets/cover'), ['a.jpg', 'b.png'], '讀不出來：原本的都沒動，也沒留下暫存');
  const bytes = fs.readFileSync(pic(path.join(p, 'new.png')));
  O.putOpenCover(p, bytes, 'png');
  assert.deepEqual(names(p, 'assets/cover'), ['cover.png']);
  assert.deepEqual(names(p, 'work/cover/replaced').map((f) => fs.readFileSync(path.join(p, 'work/cover/replaced', f), 'utf8')), ['A', 'B']);
  O.putOpenCover(p, bytes, 'png');
  O.putOpenCover(p, bytes, 'png');
  assert.deepEqual(names(p, 'work/cover/replaced'), ['a.jpg', 'b.png', 'cover-2.png', 'cover.png'], '同名加編號，不互蓋');
  // 拿掉：先拿資料夾的（改放封面台選的），再按一次連選定也取消
  assert.deepEqual(O.dropOpenCover(p), ['work/cover/replaced/cover-3.png']);
  assert.equal(O.openCover(p).from, 'studio');
  O.dropOpenCover(p);
  assert.equal(O.openCover(p), null);
  assert.deepEqual(CV.readCover(p), { at: 3, covers: {} }, '只拿掉選定，其他內容都在');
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

const VD = 44;
const opts = (cover) => ({ items: [], videoDur: VD, captions: { compId: 'captions', file: 'compositions/captions.html' }, pip: { crop: null, style: {} }, cover });
const cover = (key) => ({ file: '/x.jpg', out: `assets/brand/cover-1920x1080-${key}.jpg` });

test('125 主合成：0:00 就在、蓋過字幕、一秒內淡完、片長不變；沒有封面和以前一字不差；剪映素材不放', () => {
  const plain = buildMain(opts(undefined));
  assert.equal(buildMain(opts(null)).html, plain.html);
  const { html, duration } = buildMain(opts(cover('aaaaaaaaaa')));
  assert.equal(duration, plain.duration);
  assert.match(html, /<div id="cover-open" class="clip" data-layout-ignore data-start="0" data-duration="1" [^>]*z-index:90;[^>]*><img src="assets\/brand\/cover-1920x1080-aaaaaaaaaa\.jpg"/);
  assert.ok(html.includes("tl.fromTo('#cover-open', { opacity: 1 }, { opacity: 0, duration: 0.4, ease: 'sine.inOut' }, 0.6);"));
  assert.ok(!buildMain({ ...opts(cover('aaaaaaaaaa')), test: { t0: 0, len: VD }, cut: { kind: 'main' } }).html.includes('cover-open'));
  assert.match(buildMain({ ...opts(cover('aaaaaaaaaa')), test: { t0: 0, len: 4 } }).html, /<img src="\.\.\/assets\/brand\/cover-/, '測試片段也有');
  assert.ok(!buildMain({ ...opts(cover('aaaaaaaaaa')), test: { t0: 1, len: 4 } }).html.includes('cover-open'), '過了開頭的測試片段沒有');
});

test('125 加上、換掉、拿掉封面：增量輸出只重畫開頭一秒，聲音不重混', () => {
  const state = (key) => ({ v: 1, quality: 'looks', fps: 30, hf: 'x', index: buildMain(opts(key ? cover(key) : null)).html, captions: null, sigs: { 'assets/brand/cover-1920x1080-aaaaaaaaaa.jpg': '1', ...(key === 'bbbbbbbbbb' ? { 'assets/brand/cover-1920x1080-bbbbbbbbbb.jpg': '2' } : {}) } });
  const none = { ...state(null), sigs: {} };
  for (const [a, b] of [[none, state('aaaaaaaaaa')], [state('aaaaaaaaaa'), state('bbbbbbbbbb')], [state('aaaaaaaaaa'), state(null)]]) {
    const d = diffStates(a, b);
    assert.deepEqual([d.full, d.ranges, d.audio], [null, [[0, 1]], false]);
  }
});

test('125 素材清單不看封面：剪乾淨之後換封面，不會被說成「素材被改過」', (t) => {
  const p = project(t, { 'assets/camera/a.mp4': 'x', 'assets/cover/a.png': 'x' });
  assert.deepEqual(listAssets(p).map((f) => f.path), ['assets/camera/a.mp4']);
});

test('125 封面台：上傳、只有一張生效、拿掉、選定的自動放進開頭、放了兩張會說；換了封面，預覽要更新', { skip: noUi }, async (t) => {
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
    // 選定的那張自動放進開頭
    await page.waitForSelector('.cv-card[data-scene="mock"] [data-act="pick"]:not([disabled])');
    await page.click('.cv-card[data-scene="mock"] [data-act="pick"]');
    await until('#openNow', /下面選的「情境模擬」/);
    await until('.cv-card[data-scene="mock"] .cv-msg', /影片開頭也會放這張/);
    assert.equal(await stale(), true, '封面換了，完成影片預覽是舊的');
    // 上傳：蓋過選定的，圖真的看得到
    await (await page.$('#openFile')).uploadFile(mine);
    await until('#openNow', /assets\/cover\/cover\.png/);
    await until('#openMsg', /已放進 assets\/cover\//);
    await page.waitForFunction(() => document.querySelector('#openShot img')?.naturalWidth === 1920);
    assert.equal(await text('#openUpload'), '換一張');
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
    // 拿掉：資料夾清空，改放選定的那張；再按一次就沒有封面
    await page.click('#openRemove');
    await until('#openNow', /下面選的「情境模擬」/);
    assert.deepEqual(names(p, 'work/cover/replaced'), ['cover.png', '第二張.jpg']);
    await page.click('#openRemove');
    await until('#openShot', /還沒有封面/);
    assert.equal(await page.$('.cv-card.picked'), null);
    assert.equal(await stale(), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await editor.close();
  }
});
