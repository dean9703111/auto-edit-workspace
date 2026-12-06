// 096 修改單加強（EP2 的教訓）：「剪聲音」標籤、每段帶前後段、圖片／影片拖進修改單變成路徑
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp, tmpDir, TEMPLATE, missingTools } from './helpers.mjs';

const M = await imp('lib/requests-md.mjs');
const R = await imp('editor/server/requests.mjs');

test('096 修改單格式：三組標籤都有「剪聲音」；勾了多一行怎麼剪（只勾它就不寫「在現有的動畫上改」）；每段帶前後段', () => {
  for (const k of ['anim', 'media', 'gap']) assert.equal(M.RQ_TAGS[k].at(-1), M.RQ_SOUND, k);
  const list = [{ id: 's03', start: 20, what: '資訊卡 quote', out: [20, 25] }, { id: 's01', start: 0, what: '資訊卡 concept', out: [0, 8] }, { id: 'm02', start: 8, what: '螢幕錄影 a.mp4', out: [8, 20] }];
  assert.deepEqual(M.rqAround(list, 'm02'), { prev: { id: 's01', what: '資訊卡 concept', time: '0:00.0–0:08.0' }, next: { id: 's03', what: '資訊卡 quote', time: '0:20.0–0:25.0' } });
  assert.deepEqual(M.rqAround(list, 's01').prev, null);
  assert.deepEqual(M.rqAround(list, 's03').next, null);
  assert.deepEqual(M.rqAround(list, 'zzz'), { prev: null, next: null });
  const base = { label: '第二段', what: '資訊卡 concept', file: null, out: [8, 20], span: '#2 → #2e', gap: false, kind: 'anim', subs: [{ n: 2, text: '這些這些功能' }] };
  const md = M.rqMarkdown({ project: 'projects/ep', stamp: '2026-12-05 10:00', items: [
    { id: 's02', ...base, ...M.rqAround(list, 'm02'), tags: [M.RQ_SOUND], note: '前面多了一次「這些」' },
    { id: 's03', ...base, prev: { id: 'm02', what: '螢幕錄影 a.mp4', time: '0:08.0–0:20.0' }, next: null, tags: ['更有質感', M.RQ_SOUND], note: '' },
    { id: 's04', ...base, tags: ['更有質感'], note: '' },
  ] });
  const secs = md.split(/^## \d+\. /m).slice(1);
  assert.match(secs[0], /^- 前後：前一段 s01（資訊卡 concept，0:00\.0–0:08\.0）｜後一段 s03（資訊卡 quote，0:20\.0–0:25\.0）$/m);
  assert.match(secs[0], /^- 要改：剪聲音（講重複、多講了）\n- 聲音：使用者標了「剪聲音」＝這裡有講重複或多講的話，不是改畫面。.*edit\.cuts 加一筆 \[起, 迄\]（rough\.mp4 的秒數）剪掉；描述沒有另外要求就不動這段的動畫\n- 描述：前面多了一次「這些」$/m);
  assert.doesNotMatch(secs[0], /- 做法：/, '只勾剪聲音：不寫「在現有的動畫上改」');
  assert.match(secs[1], /^- 前後：前一段 m02（螢幕錄影 a\.mp4，0:08\.0–0:20\.0）$/m);
  assert.match(secs[1], /- 做法：在現有的動畫上改/);
  assert.match(secs[1], /^- 聲音：/m);
  assert.doesNotMatch(secs[2], /- 前後：|- 聲音：/);
  // 「要改」「描述」兩行的位置沒變：versions.mjs requestNotes 照舊讀得到
  assert.match(secs[0], /^- 要改：(.+)$/m);
});

test('096 路徑插進描述：反引號包起來、前後留空格，插在游標；沒給游標＝最後', () => {
  assert.deepEqual(M.rqInsertPath('', 'projects/ep/assets/images/a.png'), { note: '`projects/ep/assets/images/a.png`', caret: 33 });
  assert.deepEqual(M.rqInsertPath('換成這張', 'p/a.png'), { note: '換成這張 `p/a.png`', caret: 14 });
  const r = M.rqInsertPath('左邊放右邊不動', 'p/a.png', 3);
  assert.equal(r.note, '左邊放 `p/a.png` 右邊不動');
  assert.equal(r.note.slice(0, r.caret), '左邊放 `p/a.png` ');
  assert.equal(M.rqInsertPath('一 二', 'p/a.png', 2).note, '一 `p/a.png` 二', '已經有空格不重複加');
  assert.equal(M.rqInsertPath('abc', 'p/a.png', 99).note, 'abc `p/a.png`');
});

test('096 拖進修改單的檔：只找路徑、不複製——專案裡同名同大小的回工作區路徑；專案外面（桌面、下載…）的回完整路徑，同名同大小有好幾個看修改時間；找不到回 found: false；不收別種檔、什麼都不寫', (t) => {
  const root = tmpDir(t, 'rq-attach-'), project = path.join(root, 'projects/ep'), ctx = { P: { root, project } };
  const home = tmpDir(t, 'rq-home-'), slash = (f) => f.split(path.sep).join('/');
  fs.mkdirSync(path.join(project, 'assets/images/sub'), { recursive: true });
  fs.mkdirSync(path.join(project, 'work/feedback'), { recursive: true });
  fs.writeFileSync(path.join(project, 'assets/images/sub/Logo.PNG'), Buffer.alloc(10, 1));
  fs.writeFileSync(path.join(project, 'work/feedback/shot.png'), Buffer.alloc(7, 1));
  for (const d of ['Desktop/a', 'Downloads', 'OneDrive - 公司/桌面', 'Other', 'Downloads/node_modules']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, 'Desktop/a/ref.mp4'), Buffer.alloc(20, 1));
  fs.writeFileSync(path.join(home, 'Downloads/ref.mp4'), Buffer.alloc(20, 2));
  fs.utimesSync(path.join(home, 'Desktop/a/ref.mp4'), new Date(1700000000000), new Date(1700000000000));
  fs.utimesSync(path.join(home, 'Downloads/ref.mp4'), new Date(1750000000000), new Date(1750000000000));
  fs.writeFileSync(path.join(home, 'OneDrive - 公司/桌面/雲端 圖.jpg'), Buffer.alloc(5, 1));
  fs.writeFileSync(path.join(home, 'Other/hidden.png'), Buffer.alloc(9, 1));
  fs.writeFileSync(path.join(home, 'Downloads/node_modules/dep.png'), Buffer.alloc(8, 1));
  const tree = (d) => fs.readdirSync(d, { recursive: true }).sort().join();
  const before = [tree(root), tree(home)];
  const find = (body) => R.attachFind(ctx, body, { home });
  // 專案裡：檔名不分大小寫、大小要一樣；assets/ 底下的標 assets: true
  assert.deepEqual(find({ name: 'logo.png', size: 10 }), [200, { found: true, path: 'projects/ep/assets/images/sub/Logo.PNG', name: 'logo.png', assets: true }]);
  assert.deepEqual(find({ name: 'shot.png', size: 7 }), [200, { found: true, path: 'projects/ep/work/feedback/shot.png', name: 'shot.png', assets: false }]);
  assert.deepEqual(find({ name: 'logo.png', size: 11 }), [200, { found: false, name: 'logo.png' }]);
  assert.deepEqual(find({ name: 'C:\\Users\\me\\Desktop\\logo.png', size: 10 })[1].found, true, '只看最後一段檔名');
  // 專案外面：完整路徑；同名同大小兩個，修改時間對得上的那個；沒給修改時間＝先找到的（桌面）
  assert.deepEqual(find({ name: 'ref.mp4', size: 20, modified: 1750000000000 })[1], { found: true, path: slash(path.join(home, 'Downloads/ref.mp4')), name: 'ref.mp4', assets: false });
  assert.equal(find({ name: 'ref.mp4', size: 20, modified: 1700000000500 })[1].path, slash(path.join(home, 'Desktop/a/ref.mp4')));
  assert.equal(find({ name: 'ref.mp4', size: 20 })[1].path, slash(path.join(home, 'Desktop/a/ref.mp4')));
  assert.equal(find({ name: 'ref.mp4', size: 20, modified: 1 })[1].path, slash(path.join(home, 'Desktop/a/ref.mp4')), '修改時間都對不上：還是回同名同大小的第一個');
  assert.equal(find({ name: '雲端 圖.jpg', size: 5 })[1].path, slash(path.join(home, 'OneDrive - 公司/桌面/雲端 圖.jpg')), 'OneDrive 資料夾也找');
  // 不在會找的資料夾、node_modules 裡：找不到
  assert.deepEqual(find({ name: 'hidden.png', size: 9 })[1], { found: false, name: 'hidden.png' });
  assert.deepEqual(find({ name: 'dep.png', size: 8 })[1], { found: false, name: 'dep.png' });
  // 不收的檔、空的檔
  assert.equal(find({ name: 'run.exe', size: 10 })[0], 400);
  assert.match(find({ name: 'notes.txt', size: 10 })[1].message, /修改單只收圖片、影片、聲音檔/);
  assert.equal(find({ name: 'a.png', size: 0 })[0], 400);
  assert.equal(find({ name: '.png', size: 3 })[0], 400);
  // 什麼都沒寫（不複製、不建資料夾）；也沒有存檔的函式了
  assert.deepEqual([tree(root), tree(home)], before);
  assert.equal(R.attachSave, undefined);
});

const noUi = await missingTools('chrome', 'ffmpeg', 'puppeteer');
test('096 剪輯台：修改單顯示前後段（點了跳過去）；圖片拖進修改單 → 只把找到的路徑寫進描述（不存檔）、找不到的提示自己貼路徑；複製出來的修改單有前後段、剪聲音那一行', { skip: noUi, timeout: 120000 }, async (t) => {
  const { startEditor } = await import('../../shared/template/tools/editor.mjs');
  const { findChrome } = await import('../../shared/template/tools/lib/audit-browser.mjs');
  const puppeteer = (await import('puppeteer-core')).default;
  const root = tmpDir(t, 'rq-096-ui-');
  const project = path.join(root, 'projects/example'), work = path.join(project, 'work');
  fs.mkdirSync(path.join(work, 'hyperframes'), { recursive: true });
  fs.mkdirSync(path.join(project, 'assets/images'), { recursive: true });
  fs.mkdirSync(path.join(root, 'shared'));
  fs.symlinkSync(TEMPLATE, path.join(root, 'shared/template'), 'junction');
  fs.writeFileSync(path.join(work, 'hyperframes/plan.json'), JSON.stringify({ version: 1, scenes: [
    { id: 's01', scene: 'concept', from: '#1', to: '#1e', slots: { text: '第一段' } },
    { id: 's02', scene: 'concept', from: '#2', to: '#2e', slots: { text: '第二段' } },
    { id: 's03', scene: 'concept', from: '#3', to: '#3e', slots: { text: '第三段' } },
  ] }));
  fs.writeFileSync(path.join(work, 'rough.srt'), '1\n00:00:00,500 --> 00:00:02,500\n第一段字幕\n\n2\n00:00:03,000 --> 00:00:05,000\n第二段字幕\n\n3\n00:00:05,500 --> 00:00:07,500\n第三段字幕\n');
  const have = Buffer.from('已經在專案裡的圖');
  fs.writeFileSync(path.join(project, 'assets/images/have.png'), have);
  const media = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-t', '8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(work, 'rough.mp4')]);
  assert.equal(media.status, 0, String(media.stderr));
  // 伺服器會找使用者的桌面、下載…：測試換成暫存的家目錄，不碰真的
  const home = tmpDir(t, 'rq-096-home-'), envOld = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  fs.mkdirSync(path.join(home, 'Desktop'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Desktop/參考 圖.png'), Buffer.from([137, 80, 78, 71, 9, 9]));
  t.after(() => { for (const [k, v] of Object.entries(envOld)) { if (v == null) delete process.env[k]; else process.env[k] = v; } });
  const deskPath = path.join(home, 'Desktop/參考 圖.png').split(path.sep).join('/');
  const editor = await startEditor({ cwd: root, flags: { project, template: path.join(root, 'shared/template') }, port: 0, writeState: false });
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: findChrome(), headless: true });
    process.env.USERPROFILE = home; process.env.HOME = home;   // Chrome 開好之後才換（它開的時候要用真的家目錄）
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1800, height: 1000 });
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('editor-requests-open', '1');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.copiedRequest = text; } } });
    });
    await page.goto(editor.url);
    await page.waitForSelector('[data-rq="copy"]');
    await page.evaluate(() => { document.querySelector('#coach').hidden = true; });
    const drop = (name, bytes) => page.evaluate((name, bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], name));
      document.querySelector('#rqBody').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, name, bytes);
    // 還沒選段：提示先點一段，不存檔
    await drop('new.png', [1, 2, 3]);
    await page.waitForFunction(() => /先在時間軸點一段/.test(document.querySelector('#toasts').textContent));
    assert.equal(fs.existsSync(path.join(work, 'feedback/attachments')), false);
    // 選 s02：顯示前後段，點「前一段」跳到 s01
    await page.evaluate(() => window.__editor.select({ kind: 'item', id: 's02' }));
    await page.waitForSelector('.rq-near');
    assert.match(await page.$eval('.rq-near', (el) => el.textContent.replace(/\s+/g, ' ')), /前一段 s01 資訊卡 concept.*後一段 s03 資訊卡 concept/);
    await page.click('.rq-near-go[data-id="s01"]');
    await page.waitForFunction(() => window.__editor.selection?.id === 's01');
    await page.evaluate(() => window.__editor.select({ kind: 'item', id: 's02' }));
    await page.waitForFunction(() => document.querySelector('#rqTop').dataset.id === 's02');
    // 專案外面的檔（桌面）：完整路徑進描述，不複製
    await drop('參考 圖.png', [137, 80, 78, 71, 9, 9]);
    const both = '`' + deskPath + '` `projects/example/assets/images/have.png`';
    await page.waitForFunction(() => (document.querySelector('#rqNote')?.value || '').includes('參考 圖.png'));
    assert.equal(await page.$eval('#rqNote', (el) => el.value), '`' + deskPath + '`');
    // 專案裡的檔：從工作區根目錄寫起的路徑
    await drop('have.png', [...have]);
    await page.waitForFunction(() => (document.querySelector('#rqNote')?.value || '').includes('assets/images/have.png'));
    assert.equal(await page.$eval('#rqNote', (el) => el.value), both);
    // 找不到的檔：提示自己貼路徑，描述不變
    await drop('nowhere.png', [1, 2, 3, 4]);
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('找不到 nowhere.png 放在這台電腦的哪裡'));
    assert.equal(await page.$eval('#rqNote', (el) => el.value), both);
    assert.equal(fs.existsSync(path.join(work, 'feedback/attachments')), false, '不存檔');
    // 不收的檔：提示，不寫進描述
    await drop('notes.txt', [1]);
    await page.waitForFunction(() => /修改單只收圖片、影片、聲音檔/.test(document.querySelector('#toasts').textContent));
    // 勾剪聲音、複製
    await page.evaluate(() => [...document.querySelectorAll('[data-rq="tag"]')].find((b) => b.dataset.t.startsWith('剪聲音')).click());
    await page.waitForFunction(() => document.querySelector('[data-rq="copy"]')?.textContent.includes('1 段待改'));
    await page.click('[data-rq="copy"]');
    await page.waitForFunction(() => !!window.copiedRequest);
    const md = fs.readFileSync(path.join(work, 'feedback/editor-requests.md'), 'utf8');
    assert.match(md, /^## 1\. s02/m);
    assert.match(md, /^- 前後：前一段 s01（資訊卡 concept（.+?），0:00\.5–0:02\.5）｜後一段 s03（資訊卡 concept（.+?），0:05\.5–0:07\.5）$/m);
    assert.match(md, /^- 要改：剪聲音（講重複、多講了）\n- 聲音：使用者標了「剪聲音」/m);
    assert.doesNotMatch(md, /- 做法：/);
    assert.ok(md.split('\n').includes('- 描述：' + both), md);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await editor.close?.(); }
});
