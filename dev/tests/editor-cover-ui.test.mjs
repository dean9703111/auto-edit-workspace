// 126 剪輯台調片頭封面（要瀏覽器）
//   時間軸最前面多畫封面那幾秒（負的 rough 秒數）：從 0:00 開始、時間含封面、播放頭走得進去、點得到；那幾秒不能切
//   屬性：停幾秒、要不要漸隱、漸隱幾秒 → 自動存進 plan.json 的 edit.cover（和預設一樣就不寫）；復原
//   快速試聽：先放封面（影片停著、沒有聲音）、漸隱，走完影片才開始播
//   沒有封面的影片：時間軸照舊從影片開頭開始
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
const ff = (...args) => assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', ...args]).status, 0);

async function setup(t, { cover = true } = {}) {
  const root = tmpDir(t, 'editor-cover-ui-'), shared = path.join(root, 'shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.symlinkSync(TEMPLATE, path.join(shared, 'template'), 'dir');
  fs.symlinkSync(path.join(WORKSPACE, 'shared', 'sfx'), path.join(shared, 'sfx'), 'dir');
  fs.writeFileSync(path.join(shared, 'setting.json'), JSON.stringify({ editor: { seen: ['coach-rough.v1', 'coach-final.v1', 'coach.v3'] } }));
  const project = path.join(root, 'projects', 'example'), work = path.join(project, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  const planFile = path.join(out, 'plan.json');
  fs.writeFileSync(planFile, `${JSON.stringify({ version: 1, scenes: [{ id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '字卡' } }] }, null, 2)}\n`);
  fs.writeFileSync(path.join(work, 'rough.srt'), makeSrt({ n: 10 }));
  ff('-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', String(VD), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(work, 'rough.mp4'));
  if (cover) { fs.mkdirSync(path.join(project, 'assets/cover'), { recursive: true }); ff('-f', 'lavfi', '-i', 'color=c=orange:size=1920x1080', '-frames:v', '1', path.join(project, 'assets/cover/封面.png')); }
  const ed = await startEditor({ cwd: root, flags: { project, template: path.join(shared, 'template') }, port: 0, writeState: false, speakerTemplate: path.join(shared, 'template') });
  t.after(() => ed.close());
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width: 1600, height: 950 });
  await page.goto(`${ed.url}?view=sim`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__editor?.started && window.__editor.reportReady, { timeout: 60000 });
  await wait(300);
  const app = (fn, ...args) => page.evaluate(fn, ...args);
  const until = async (fn, what) => { for (let i = 0; i < 150; i++) { if (await fn()) return; await wait(100); } assert.fail(typeof what === 'function' ? what() : what); };
  const pos = (lane, time) => app((lane, time) => { const T = window.__editor.timeline, r = document.querySelector('#tlCanvas').getBoundingClientRect(); return { x: r.left + T.xOf(time), y: r.top + (T.L[lane][0] + T.L[lane][1]) / 2 }; }, lane, time);
  const shot = async (name) => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, `${name}.png`) }); };
  return { page, project, errors, app, until, pos, shot, plan: () => JSON.parse(fs.readFileSync(planFile, 'utf8')) };
}
// 滑桿：直接給值（和拖到那裡一樣會送 input、change）
const slide = (page, f, v) => page.$eval(`#inspBody [data-f="${f}"]`, (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, v);

test('封面畫在時間軸最前面；點一下在屬性改秒數、關漸隱，自動存進 plan.json；快速試聽先放封面、走完才播影片', { timeout: 300000 }, async (t) => {
  const { page, errors, app, until, pos, shot, plan } = await setup(t);
  const near = (a, b, tol = 0.06) => Math.abs(a - b) <= tol;
  // 時間軸從封面開始；完成影片長度含封面；字幕的時間往後 2.8 秒
  assert.deepEqual(await app(() => { const A = window.__editor; return [A.lead, A.timeline.t0, A.outDur, document.querySelector('#tcDur').textContent]; }), [2.8, -2.8, VD + 2.8, '0:40']);
  assert.ok(near(await app(() => window.__editor.t), -2.8), '打開就停在封面開頭');
  assert.match(await app(() => document.querySelector('#stOut').textContent), /含片頭封面 2\.8/);
  await shot('1-開頭');
  const click = async (lane, time) => { const p = await pos(lane, time); await page.mouse.click(p.x, p.y); await wait(150); };
  await click('main', -1.5);
  assert.equal(await app(() => window.__editor.selection?.kind), 'cover');
  assert.equal(await app(() => document.querySelector('#inspKind').textContent), '片頭封面');
  assert.ok(near(await app(() => window.__editor.t), -1.5), '播放頭走得進封面');
  assert.equal(await app(() => document.querySelector('#simCover').style.opacity), '1');
  await shot('2-選封面');
  // 那幾秒不能切
  await app(() => { window.__editor.tool = 'split'; });
  await click('main', -1.5);
  await app(() => { window.__editor.tool = 'select'; });
  assert.deepEqual(await app(() => window.__editor.splits), []);
  // 停幾秒：時間軸、屬性、存檔
  await slide(page, 'coverHold', 4);
  assert.deepEqual(await app(() => { const A = window.__editor; return [A.lead, A.outDur]; }), [4.3, VD + 4.3]);
  await until(() => app(() => window.__editor.timeline.t0 === -4.3), '時間軸沒有跟著變長');
  assert.match(await app(() => document.querySelector('#inspBody [data-out="coverLen"]').textContent), /從 0:04\.3 開始/);
  await until(() => plan().edit?.cover?.hold === 4, () => `沒有存進 plan.json：${JSON.stringify(plan().edit)}`);
  assert.deepEqual(plan().edit.cover, { hold: 4, fade: 0.3 });
  // 關漸隱
  await page.click('#inspBody [data-f="coverFadeOn"]');
  assert.equal(await app(() => window.__editor.lead), 4);
  assert.equal(await page.$('#inspBody [data-f="coverFade"]'), null);
  await until(() => plan().edit?.cover?.fade === 0, '關漸隱沒有存');
  // 調回預設：plan.json 不留
  await page.click('#inspBody [data-f="coverFadeOn"]');
  await slide(page, 'coverHold', 2.5);
  await until(() => plan().edit?.cover === undefined, () => `和預設一樣還留著：${JSON.stringify(plan().edit)}`);
  // 復原：回到 4 秒
  await page.keyboard.down('Meta'); await page.keyboard.press('z'); await page.keyboard.up('Meta');
  await until(async () => near(await app(() => window.__editor.lead), 4.3, 0.31), '復原沒有回到調之前');
  await slide(page, 'coverHold', 1);
  // 從封面開始播：影片先停著；漸隱時看得到底下；走完影片才開始
  await page.click('#inspBody [data-act="coverPlay"]');
  await wait(400);
  const mid = await app(() => { const A = window.__editor, v = document.querySelector('#simVideo'); return { t: A.t, paused: v.paused, at: v.currentTime, op: document.querySelector('#simCover').style.opacity }; });
  assert.ok(mid.t < 0 && mid.paused && mid.at < 0.05 && mid.op === '1', JSON.stringify(mid));
  await until(() => app(() => { const o = Number(document.querySelector('#simCover').style.opacity); return o > 0.05 && o < 0.95; }), '沒有漸隱');
  await until(() => app(() => { const v = document.querySelector('#simVideo'); return !v.paused && v.currentTime > 0.2 && document.querySelector('#simCover').hidden && window.__editor.t > 0.2; }), '走完封面沒有接著播影片');
  // 按 End、Home：從封面開頭
  await page.keyboard.press(' ');
  await page.keyboard.press('End'); await page.keyboard.press('Home');
  assert.ok(near(await app(() => window.__editor.t), await app(() => -window.__editor.lead)));
  assert.equal(await app(() => document.querySelector('#tc').textContent.replace(/\s/g, '')), '0:00:00');
  // 播到一半拖回封面：從封面接著播
  assert.match(await app(() => document.querySelector('#nowBar').textContent), /片頭封面/);
  assert.deepEqual(errors, []);
});

test('沒有封面的影片：時間軸照舊從影片開頭開始，拖不到 0:00 之前', { timeout: 180000 }, async (t) => {
  const { errors, app, page, project } = await setup(t, { cover: false });
  assert.deepEqual(await app(() => { const A = window.__editor; A.seek(-5); return [A.lead, A.timeline.t0, A.t, A.outDur, A.edit.cover === undefined, document.querySelector('#simCover').hidden]; }), [0, 0, 0, VD, true, true]);
  await page.keyboard.press('Home');
  assert.equal(await app(() => window.__editor.t), 0);
  // 放一張進 assets/cover/ 再重新整理：時間軸前面就多出封面，檢查報告的時間也是新的
  const before = await (await fetch(new URL('/api/report', page.url()))).json();
  fs.mkdirSync(path.join(project, 'assets/cover'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'color=c=teal:size=1920x1080', '-frames:v', '1', path.join(project, 'assets/cover/a.png'));
  const after = await (await fetch(new URL('/api/report', page.url()))).json();
  const dur = (j) => j.data?.outputDur ?? j.report?.data?.outputDur ?? j.outputDur;
  assert.ok(Math.abs(dur(after) - dur(before) - 2.8) < 0.05, `${dur(before)} → ${dur(after)}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__editor?.started && window.__editor.reportReady, { timeout: 60000 });
  assert.equal(await app(() => window.__editor.lead), 2.8);
  assert.deepEqual(errors, []);
});
