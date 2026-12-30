// 輸出預覽（116）的進度列：播放時跟著時間走；按一下圓點不拖（位置沒變，瀏覽器不會送 change）之後還是要跟著走
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEditor } from '../../shared/template/tools/editor.mjs';
import { findChrome } from '../../shared/template/tools/lib/audit-browser.mjs';
import { TEMPLATE, missingTools, skipAll, tmpDir } from './helpers.mjs';

const noUi = await missingTools('chrome', 'ffmpeg', 'puppeteer');
const test = skipAll(nodeTest, noUi);
const puppeteer = noUi ? null : (await import('puppeteer-core')).default;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('輸出預覽的進度列跟著時間走：播放中、按一下圓點不拖、點軌道、拖圓點之後都一樣', { timeout: 120000 }, async (t) => {
  const root = tmpDir(t, 'editor-watch-ui-');
  const project = path.join(root, 'projects/ep-1'), out = path.join(project, 'output');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(project, 'work'), { recursive: true });
  const media = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-t', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(out, 'final.mp4')]);
  assert.equal(media.status, 0, String(media.stderr));
  const editor = await startEditor({ cwd: root, flags: { project, template: TEMPLATE, light: true }, port: 0, writeState: false });
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(new URL('watch', editor.url).href);
    await page.waitForFunction(() => Number(document.querySelector('#seek').max) > 59);
    const state = () => page.evaluate(() => ({ t: document.querySelector('#v').currentTime, seek: Number(document.querySelector('#seek').value) }));
    // 圓點現在的位置（圓點寬約 16px，兩端各留半個）
    const thumb = () => page.$eval('#seek', (s) => { const r = s.getBoundingClientRect(); return { x: r.left + 8 + (r.width - 16) * (Number(s.value) / Number(s.max)), y: r.top + r.height / 2, left: r.left, width: r.width }; });
    const follows = async (what, { after = 0 } = {}) => {
      const from = (await state()).t;
      await page.waitForFunction((a) => document.querySelector('#v').currentTime > a + 1.2, { timeout: 15000 }, from);
      const s = await state();
      assert.ok(Math.abs(s.t - s.seek) < 0.5, `${what}：影片 ${s.t.toFixed(2)} 秒，進度列停在 ${s.seek.toFixed(2)} 秒`);
      assert.ok(s.t > after, `${what}：有跳到 ${after} 秒之後（現在 ${s.t.toFixed(2)}）`);
    };

    await page.evaluate(() => document.querySelector('#v').play());
    await follows('播放中');

    let th = await thumb();
    await page.mouse.move(th.x, th.y); await page.mouse.down(); await wait(120); await page.mouse.up();
    await follows('按一下圓點不拖');

    th = await thumb();
    await page.mouse.click(th.left + th.width / 2, th.y);
    await follows('點軌道中間', { after: 25 });

    th = await thumb();
    await page.mouse.move(th.x, th.y); await page.mouse.down(); await page.mouse.move(th.x + 200, th.y, { steps: 6 }); await page.mouse.up();
    await follows('拖圓點', { after: 35 });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await editor.close();
  }
});
