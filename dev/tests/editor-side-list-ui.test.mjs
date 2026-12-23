// 114 右側「字幕」清單不自己跳走：用真人的按法（按住 120 毫秒才放開）點下面的句子、標補錄、播放中捲走
// （瞬間點擊抓不到：清單重畫排在 60 毫秒後，剛好落在按下和放開之間）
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
const N = 80, wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tc = (s) => `00:0${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')},${s % 1 ? '500' : '000'}`;

test('字幕清單：改字時點下面那句會選到它、清單不跳；標補錄停在原地；播放中捲走不拉回；點時間軸才捲過去', { timeout: 120000 }, async (t) => {
  const root = tmpDir(t, 'editor-side-list-');
  const project = path.join(root, 'projects/example'), work = path.join(project, 'work');
  fs.mkdirSync(path.join(work, 'hyperframes'), { recursive: true });
  fs.mkdirSync(path.join(root, 'shared'));
  fs.symlinkSync(TEMPLATE, path.join(root, 'shared/template'), 'junction');
  fs.writeFileSync(path.join(work, 'hyperframes/plan.json'), JSON.stringify({ version: 1, scenes: [{ id: 's01', scene: 'concept', from: '#1', to: '#1e', slots: { text: '第一段' } }] }));
  fs.writeFileSync(path.join(work, 'rough.srt'), Array.from({ length: N }, (_, i) => `${i + 1}\n${tc(i * 2 + 0.5)} --> ${tc(i * 2 + 2)}\n第${i + 1}句字幕\n`).join('\n'));
  const media = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-t', String(N * 2 + 1), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(work, 'rough.mp4')]);
  assert.equal(media.status, 0, String(media.stderr));
  const editor = await startEditor({ cwd: root, flags: { project, template: path.join(root, 'shared/template') }, port: 0, writeState: false });
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: findChrome(), headless: true });
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1800, height: 1000 });
    await page.goto(editor.url);
    await page.waitForFunction(() => window.__editor?.server);
    await page.evaluate(() => { for (const id of ['#coach', '#coachRough']) document.querySelector(id).hidden = true; });
    await page.click('.side-tabs [data-side="cues"]');
    await page.waitForSelector('#cueList [data-cue="3"]', { visible: true });
    await wait(1000);   // 開頁 0.8 秒後會載補錄標記、重畫一次
    const state = () => page.evaluate(() => ({ top: Math.round(document.querySelector('#cueList').scrollTop), edit: document.querySelector('#cueList .cue-edit')?.closest('[data-cue]').dataset.cue ?? null, sel: window.__editor.selection?.id ?? null }));
    const point = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    const press = async (sel) => { await page.mouse.move(...await point(sel)); await page.mouse.down(); await wait(120); await page.mouse.up(); await wait(200); };
    const wheelDown = async () => { await page.mouse.move(...await point('#cueList')); await page.mouse.wheel({ deltaY: 1200 }); await page.waitForFunction(() => document.querySelector('#cueList').scrollTop > 1000); await wait(150); };
    const visibleCue = () => page.evaluate(() => { const b = document.querySelector('#cueList').getBoundingClientRect(); return Number([...document.querySelectorAll('#cueList [data-cue]')].find((r) => r.getBoundingClientRect().top > b.top + 300).dataset.cue); });

    // 正在改第 3 句，捲下去點下面那句
    await press('#cueList [data-cue="3"] .x');
    assert.deepEqual(await state(), { top: 0, edit: '3', sel: 3 });
    await wheelDown();
    const before = await state(), n = await visibleCue();
    await press(`#cueList [data-cue="${n}"] .x`);
    assert.deepEqual(await state(), { top: before.top, edit: String(n), sel: n }, '選到點的那一句，清單停在原地');

    // 從時間軸選別句（不是在清單上點）：清單要捲過去
    await page.evaluate(() => { document.activeElement.blur(); window.__editor.seek(4.6); window.__editor.select({ kind: 'cue', id: 3 }, { lane: 'cap' }); });
    await page.waitForFunction(() => document.querySelector('#cueList').scrollTop < 200);

    // 捲下去標「補錄」：重畫，但停在原地
    await wait(200);
    await wheelDown();
    const top = (await state()).top, m = await visibleCue();
    await press(`#cueList [data-cue="${m}"] [data-retake]`);
    await page.waitForFunction((k) => document.querySelector(`#cueList [data-cue="${k}"] [data-retake]`).getAttribute('aria-pressed') === 'true', {}, m);
    assert.equal((await state()).top, top, '標補錄不跳回現在那一句');

    // 播放中捲走：換到下一句也不拉回來；捲回去看得到現在那一句就繼續跟
    const nowCue = () => page.$eval('#cueList .side-row.now', (r) => Number(r.dataset.cue)).catch(() => null);
    await page.evaluate(() => { document.querySelector('#cueList').scrollTop = 0; window.__editor.seek(1); });
    await wait(200);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__editor.t > 1.2);
    await wheelDown();
    const away = (await state()).top;
    await page.waitForFunction(() => Number(document.querySelector('#cueList .side-row.now')?.dataset.cue) >= 3, { timeout: 15000 });
    assert.equal((await state()).top, away, `播放中捲走不拉回（現在第 ${await nowCue()} 句）`);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await editor.close();
  }
});
