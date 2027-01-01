// 剪輯台記住播放位置（要瀏覽器）：換到補錄台再回來、重新整理，都停在剛剛看的地方；網址有 ?t 的照網址；新開的分頁從頭開始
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

test('換到補錄台再回剪輯台、重新整理：停在剛剛看的秒數', { timeout: 180000 }, async (t) => {
  const root = tmpDir(t, 'editor-resume-ui-'), shared = path.join(root, 'shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.symlinkSync(TEMPLATE, path.join(shared, 'template'), 'dir');
  fs.writeFileSync(path.join(shared, 'setting.json'), JSON.stringify({ editor: { seen: ['coach-rough.v1', 'coach-final.v1', 'coach.v3'] } }));
  const project = path.join(root, 'projects', 'example'), work = path.join(project, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify({ version: 1, scenes: [{ id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '字卡' } }] }, null, 2)}\n`);
  fs.writeFileSync(path.join(work, 'rough.srt'), makeSrt({ n: 10 }));
  assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '37', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(work, 'rough.mp4')]).status, 0);
  const ed = await startEditor({ cwd: root, flags: { project, template: path.join(shared, 'template') }, port: 0, writeState: false, speakerTemplate: path.join(shared, 'template') });
  t.after(() => ed.close());
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width: 1600, height: 950 });
  const open = async (p, q = '?view=sim') => {
    await p.goto(`${ed.url}${q}`, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => window.__editor?.started && window.__editor.reportReady, { timeout: 60000 });
    return p.evaluate(() => window.__editor.t);
  };
  const near = (a, b) => Math.abs(a - b) <= 0.06;
  assert.ok(near(await open(page), 0), '第一次打開：從頭');
  await page.evaluate(() => window.__editor.seek(12.3));
  await page.goto(String(new URL('/retake', ed.url)), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#backBtn');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#backBtn')]);   // 補錄台的「回剪輯台」
  await page.waitForFunction(() => window.__editor?.started && window.__editor.reportReady, { timeout: 60000 });
  assert.ok(near(await page.evaluate(() => window.__editor.t), 12.3), '從補錄台回來：停在 12.3 秒');
  assert.ok(await page.evaluate(() => { const T = window.__editor.timeline; return T.t0 <= 12.3 && 12.3 <= T.t0 + T.span(); }), '時間軸看得到播放頭');
  await page.evaluate(() => window.__editor.seek(20));
  assert.ok(near(await open(page), 20), '重新整理：停在 20 秒');
  assert.ok(near(await open(page, '?view=sim&t=0:05'), 5), '網址指定了 ?t：照網址');
  const page2 = await browser.newPage();
  assert.ok(near(await open(page2), 0), '新開的分頁：從頭');
  assert.deepEqual(errors, []);
});
