// 101 剪輯台的時間＝完成影片的時間（要瀏覽器）
//   剪掉一段之後，時間尺、目前位置、總長、提示、屬性欄馬上扣掉剪掉的範圍；復原就回來；打時間跳過去、改字幕時間也照完成影片的時間
//   補錄造成的變長變短（edit.stretch）也算進總長
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEditor } from '../../shared/template/tools/editor.mjs';
import { findChrome } from '../../shared/template/tools/lib/audit-browser.mjs';
import { TEMPLATE, WORKSPACE, makeSrt, missingTools, skipAll, tmpDir } from './helpers.mjs';

const noUi = await missingTools('chrome', 'ffmpeg', 'puppeteer');
const test = skipAll(nodeTest, noUi);
const puppeteer = noUi ? null : (await import('puppeteer-core')).default;
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const VD = 37;
const SCENES = [{ id: 's01', scene: 'concept', from: '#6', to: '#7e', slots: { text: '字卡' } }];

async function setup(t, edit) {
  const root = tmpDir(t, 'editor-cut-time-ui-');
  const shared = path.join(root, 'shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.symlinkSync(TEMPLATE, path.join(shared, 'template'), 'dir');
  fs.symlinkSync(path.join(WORKSPACE, 'shared', 'sfx'), path.join(shared, 'sfx'), 'dir');
  fs.writeFileSync(path.join(shared, 'setting.json'), JSON.stringify({ editor: { seen: ['coach-rough.v1', 'coach-final.v1', 'coach.v3'] } }));
  const project = path.join(root, 'projects', 'example'), work = path.join(project, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify({ version: 1, ...(edit ? { edit } : {}), scenes: SCENES }, null, 2)}\n`);
  fs.writeFileSync(path.join(work, 'rough.srt'), makeSrt({ n: 10 }));
  const made = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', String(VD), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(work, 'rough.mp4')]);
  assert.equal(made.status, 0, String(made.stderr));
  const ed = await startEditor({ cwd: root, flags: { project, template: path.join(shared, 'template') }, port: 0, writeState: false, speakerTemplate: path.join(shared, 'template') });
  t.after(() => ed.close());
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-first-run'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width: 1600, height: 950 });
  await page.goto(`${ed.url}?view=sim`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__editor?.started && window.__editor.reportReady, { timeout: 60000 });
  await wait(300);
  const app = (fn, ...args) => page.evaluate(fn, ...args);
  const shown = () => app(() => ({ tc: document.querySelector('#tc').textContent, dur: document.querySelector('#tcDur').textContent, st: document.querySelector('#stOut').textContent, inCut: !document.querySelector('.tc-out').hidden }));
  // 時間尺上寫了哪些時間、寫在時間軸的第幾秒（rough.mp4 秒數）
  const ruler = () => app(() => {
    const T = window.__editor.timeline, g = T.off.getContext('2d'), own = Object.hasOwn(g, 'fillText'), fill = g.fillText, list = [];
    g.fillText = function (s, x, y) { if (y === T.L.ruler[0] + 4) list.push([s, Math.round(T.tOf(x - 4) * 10) / 10]); return fill.call(this, s, x, y); };
    T.drawStatic();
    if (own) g.fillText = fill; else delete g.fillText;
    return Object.fromEntries(list);
  });
  const tip = (lane, time) => app((lane, time) => { const A = window.__editor, T = A.timeline, h = T.hit(T.xOf(time), (T.L[lane][0] + T.L[lane][1]) / 2); return A.tlTip(h); }, lane, time);
  const seek = (time) => app((time) => window.__editor.seek(time), time);
  return { page, errors, app, shown, ruler, tip, seek };
}

test('剪掉一段：時間尺、目前位置、總長、提示都換成完成影片的時間；打時間跳過去也是；復原就回來', { timeout: 300000 }, async (t) => {
  const { page, errors, app, shown, ruler, tip, seek } = await setup(t);
  await seek(20);
  assert.deepEqual(await shown(), { tc: '0:20:00', dur: '0:37', st: '完成影片 0:37', inCut: false });
  const before = await ruler();
  assert.equal(before['0:30'], 30);

  // 選 10–14 秒，按 Delete 剪掉 4 秒
  await app(() => window.__editor.setSelection(10, 14));
  await page.keyboard.press('Delete');
  await wait(300);
  assert.deepEqual(await app(() => window.__editor.edit.cuts), [[10, 14]]);
  assert.deepEqual(await shown(), { tc: '0:16:00', dur: '0:33', st: '完成影片 0:33（剪掉 4.00 秒）', inCut: false });
  const after = await ruler();
  assert.equal(after['0:05'], 5, '剪掉的前面不變');
  assert.equal(after['0:20'], 24, '剪掉的後面往前 4 秒');
  assert.equal(after['0:30'], 34);
  assert.equal(after['0:35'], undefined, '尺規不超過新的總長');
  assert.match(await tip('main', 12), /^在 0:10\.0 剪掉 4\.00 秒\n/);
  assert.match(await tip('main', 20), /^主軌片段 0:10\.0 – 0:33\.0\n/);

  await seek(12);
  assert.deepEqual([(await shown()).tc, (await shown()).inCut], ['0:10:00', true], '播放頭在剪掉的範圍裡要講');

  // 點時間打 0:20 → 完成影片的 20 秒＝rough 的 24 秒
  await page.click('#tc');
  await app(() => { document.querySelector('#tcInput').value = '0:20'; });
  await page.focus('#tcInput');
  await page.keyboard.press('Enter');
  await wait(200);
  assert.equal(await app(() => Math.round(window.__editor.t * 100) / 100), 24);
  assert.equal((await shown()).tc, '0:20:00');

  // 字幕的開始時間也寫完成影片的時間；改了存回 rough 秒數
  const cue = await app(() => { const A = window.__editor, c = A.cues.find((x) => x.start > 15); A.select({ kind: 'cue', id: c.n }); return { n: c.n, start: c.start, end: c.end }; });
  await wait(200);
  const ff = (s) => app((s) => { const p = s.split(':').map(Number); return p[0] * 3600 + p[1] * 60 + p[2] + p[3] / 30; }, s);
  assert.ok(Math.abs(await ff(await page.$eval('[data-f="capStart"]', (n) => n.value)) - (cue.start - 4)) < 0.02);
  await page.$eval('[data-f="capEnd"]', (n, v) => { n.value = v; n.dispatchEvent(new Event('change', { bubbles: true })); }, String(cue.end - 4 - 0.5));
  await wait(200);
  const end = await app((n) => window.__editor.cues.find((x) => x.n === n).end, cue.n);
  assert.ok(Math.abs(end - (cue.end - 0.5)) < 0.02, `結尾要是 ${cue.end - 0.5}，現在 ${end}`);

  // 恢復剪掉的那一段：總長和尺規回到原本
  await app(() => window.__editor.select({ kind: 'cut', id: 0 }));
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Delete');
  await wait(300);
  assert.equal((await shown()).dur, '0:37');
  assert.deepEqual(await ruler(), before);
  assert.deepEqual(errors, []);
});

test('補錄變長（edit.stretch）：總長和後面的時間跟著加', { timeout: 300000 }, async (t) => {
  const { errors, shown, ruler, seek } = await setup(t, { cuts: [[20, 25]], stretch: [{ from: 10, to: 12, len: 4 }] });
  await seek(30);
  assert.deepEqual([(await shown()).tc, (await shown()).dur], ['0:27:00', '0:34'], '37 − 5 ＋ 2');
  assert.equal((await ruler())['0:30'], 33);
  assert.deepEqual(errors, []);
});
