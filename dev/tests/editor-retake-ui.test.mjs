// 補錄台的錄音區（要瀏覽器；麥克風用 Chrome 的假裝置：系統預設＋兩支）
//   開始錄連按兩下：只起一輪（倒數 3、2、1 各一次）
//   倒數到一半放棄、馬上再按：舊的那一輪自己收掉，畫面上同時只有一個數字
//   接了兩支以上的麥克風：名字那一格是下拉選單，選了就換、這台電腦記住；只剩一支就變回名字
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEditor } from '../../shared/template/tools/editor.mjs';
import { findChrome } from '../../shared/template/tools/lib/audit-browser.mjs';
import { TEMPLATE, makeSrt, missingTools, skipAll, tmpDir } from './helpers.mjs';

const noUi = await missingTools('chrome', 'ffmpeg', 'puppeteer');
const test = skipAll(nodeTest, noUi);
const puppeteer = noUi ? null : (await import('puppeteer-core')).default;
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

async function setup(t) {
  const root = tmpDir(t, 'editor-retake-ui-'), shared = path.join(root, 'shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.symlinkSync(TEMPLATE, path.join(shared, 'template'), 'dir');
  fs.writeFileSync(path.join(shared, 'setting.json'), JSON.stringify({ editor: { seen: ['coach-rough.v1', 'coach-final.v1', 'coach.v3'] } }));
  const project = path.join(root, 'projects', 'example'), work = path.join(project, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify({ version: 1, scenes: [] }, null, 2)}\n`);
  fs.writeFileSync(path.join(work, 'rough.srt'), makeSrt({ n: 5 }));
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(work, 'rough.mp4')]).status, 0);
  const ed = await startEditor({ cwd: root, flags: { project, template: path.join(shared, 'template') }, port: 0, writeState: false, speakerTemplate: path.join(shared, 'template') });
  t.after(() => ed.close());
  const r = await fetch(new URL('/api/retake/manual', ed.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 2, to: 2 }) });
  assert.equal(r.status, 200, '手動加一處');
  // 這一處已經選了補錄：打開頁面就停在補錄
  const r2 = await fetch(new URL('/api/retake/decide', ed.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: (await r.json()).id, action: 'retake', say: '第 2 句字幕內容' }) });
  assert.equal(r2.status, 200, await r2.text());
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  // 不播前一句、不自動停：只看倒數；記下每個倒數數字，和畫面上同時最多幾個
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('retake.opts', '{"preroll":false,"autostop":false}');
    window.__counts = []; window.__maxCounts = 0;
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('rt-count')) window.__counts.push(n.textContent);
      window.__maxCounts = Math.max(window.__maxCounts, document.querySelectorAll('.rt-count').length);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.setViewport({ width: 1600, height: 950 });
  await page.goto(String(new URL('/retake', ed.url)), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#recBtn', { timeout: 60000 });
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await page.evaluate(fn)) return; await wait(100); } assert.fail(what); };
  const press = (id) => page.evaluate((id) => document.querySelector(id).click(), id);
  return { page, errors, until, press };
}

test('開始錄：連按只起一輪；放棄後馬上再按，舊的那一輪自己收掉', { timeout: 120000 }, async (t) => {
  const { page, errors, until, press } = await setup(t);
  await page.evaluate(() => { for (let i = 0; i < 4; i++) document.querySelector('#recBtn').click(); });   // 第一下還在開麥克風
  await until(() => document.querySelector('#recBtn.rec') && document.querySelector('#recTime').textContent !== '0:00.0', '沒有開始錄');
  assert.deepEqual(await page.evaluate(() => window.__counts), ['3', '2', '1'], '倒數只有一輪');
  await press('#recCancel');
  await until(() => !document.querySelector('#recBtn.rec'), '沒有停');

  await page.evaluate(() => { window.__counts = []; window.__maxCounts = 0; });
  await press('#recBtn');
  await until(() => window.__counts.length === 1, '沒有開始倒數');
  await press('#recBtn');   // 倒數中再按＝放棄
  await press('#recBtn');   // 馬上再開始
  await until(() => document.querySelector('#recBtn.rec') && document.querySelector('#recTime').textContent !== '0:00.0', '沒有開始錄');
  await wait(1600);         // 舊的那一輪如果還活著，這時候會多倒數
  assert.deepEqual(await page.evaluate(() => window.__counts), ['3', '3', '2', '1'], '舊的那一輪沒有繼續倒數');
  assert.equal(await page.evaluate(() => window.__maxCounts), 1, '畫面上同時只有一個倒數數字');
  await press('#recCancel');
  assert.deepEqual(errors, []);
});

test('麥克風：兩支以上是下拉選單，選了就換、記住；只剩一支變回名字', { timeout: 120000 }, async (t) => {
  const { page, errors, until } = await setup(t);
  await until(() => document.querySelector('#micSel') && !document.querySelector('#micSel').disabled, '打開頁面（還沒按錄）就要有下拉選單');
  await page.keyboard.press('r');
  await until(() => document.querySelector('#recBtn.rec') && document.querySelector('#micSel')?.disabled, '錄音中下拉選單要鎖住');
  await page.keyboard.press('Escape');
  await until(() => !document.querySelector('#recBtn.rec') && !document.querySelector('#micSel').disabled, '沒有停');
  const opts = await page.$$eval('#micSel option', (os) => os.map((o) => ({ value: o.value, label: o.textContent, selected: o.selected })));
  assert.ok(opts.filter((o) => o.value !== 'default').length >= 2, JSON.stringify(opts));
  assert.equal(opts.find((o) => o.selected).value, 'default', '還沒選過：停在系統預設');
  const pick = opts.filter((o) => o.value !== 'default').at(-1);
  await page.select('#micSel', pick.value);
  await until(() => !!localStorage.getItem('retake.mic'), '沒有記住');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('retake.mic')));
  assert.deepEqual([saved.deviceId, saved.label, saved.channel, saved.raw], [pick.value, pick.label, 'mix', true]);
  assert.equal(await page.$('.rt-top #micBtn, #micName'), null, '換麥克風只有錄音區這一處');
  await wait(300);
  assert.equal(await page.$eval('#micSel', (el) => el.value), pick.value, '重畫之後還是選這支');
  if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, '補錄台-麥克風下拉.png') });
  // 拔到只剩一支：變回名字
  await page.evaluate((keep) => {
    const real = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
    navigator.mediaDevices.enumerateDevices = async () => (await real()).filter((d) => d.kind !== 'audioinput' || d.deviceId === 'default' || d.deviceId === keep);
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  }, pick.value);
  await until(() => !document.querySelector('#micSel'), '只剩一支還是下拉選單');
  assert.match(await page.$eval('.rt-mic', (el) => el.textContent), new RegExp(pick.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(errors, []);
});
