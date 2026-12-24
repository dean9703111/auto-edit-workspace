// 輸出預覽（116）：/watch 頁、/api/watch 的清單（同一個 projects/ 底下有 output/final.mp4 的專案）、別集的 final.mp4／final.srt 由同一個服務送、
// 字幕樣式照那一集的設定、editor.mjs --watch（不用指定專案）、讀 SRT 與找現在那一則（純函式）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEMPLATE, imp, tmpDir } from './helpers.mjs';

const { startEditor, editorPages } = await imp('editor.mjs');
const { parseSrt, cueAt } = await imp('editor/watch.mjs');

const SRT = '1\n00:00:00,100 --> 00:00:01,810\n嗨！大家好\n\n2\n00:00:01,810 --> 00:00:03,210\n第二句\n';
// 一集：output/final.mp4（內容是假的，服務只管送檔），要字幕檔就一起寫；srtAgo＝字幕檔比影片舊幾毫秒
function episode(root, name, { srt = false, srtAgo = 0, plan = null } = {}) {
  const dir = path.join(root, 'projects', name), out = path.join(dir, 'output');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(dir, 'work', 'hyperframes'), { recursive: true });
  fs.writeFileSync(path.join(out, 'final.mp4'), `mp4-${name}-0123456789`);
  if (srt) {
    fs.writeFileSync(path.join(out, 'final.srt'), SRT);
    if (srtAgo) { const at = new Date(Date.now() - srtAgo); fs.utimesSync(path.join(out, 'final.srt'), at, at); }
  }
  if (plan) fs.writeFileSync(path.join(dir, 'work', 'hyperframes', 'plan.json'), JSON.stringify(plan));
  return dir;
}

test('/api/watch 只列有成品的專案、照名稱排；別集的影片與字幕檔由同一個服務送，清單以外的檔一律 404', async (t) => {
  const root = tmpDir(t, 'hf-editor-watch-');
  episode(root, 'ep-10', { srt: true });
  episode(root, 'ep-2', {});
  episode(root, 'ep-3', { srt: true, srtAgo: 60000 });
  episode(root, '.hidden', { srt: true });
  const host = path.join(root, 'projects', 'no-output');
  fs.mkdirSync(path.join(host, 'work'), { recursive: true });
  fs.writeFileSync(path.join(root, 'projects', '筆記.txt'), '不是專案資料夾');
  const ed = await startEditor({ flags: { project: host, template: TEMPLATE, light: true }, cwd: root, port: 0, writeState: false });
  try {
    const get = (p, init) => fetch(new URL(p, ed.url), init);
    const list = await (await get('/api/watch')).json();
    assert.equal(list.here, 'no-output');
    assert.deepEqual(list.items.map((it) => [it.name, it.subs, it.stale]), [['ep-2', false, false], ['ep-3', true, true], ['ep-10', true, false]], '數字照大小排；字幕檔比影片舊的標 stale');
    assert.ok(list.items.every((it) => it.size === fs.statSync(path.join(root, 'projects', it.name, 'output', 'final.mp4')).size && typeof it.v === 'string' && it.at > 0));

    const html = await (await get('/watch')).text();
    assert.match(html, /<script type="module" src="\/editor\/watch\.js"><\/script>/);
    assert.match(html, /<select id="pick" aria-label="選集數"/);
    assert.match(html, /<link rel="stylesheet" href="\/kit\/captions\.css">/, '字幕用影片裡同一份樣式');
    for (const f of ['watch.js', 'watch.mjs']) assert.match((await get(`/editor/${f}`)).headers.get('content-type'), /^text\/javascript/, f);
    assert.equal(editorPages(ed.url).watch, new URL('watch', ed.url).href);

    const part = await get('/watch/ep-10/final.mp4', { headers: { Range: 'bytes=0-5' } });
    assert.deepEqual([part.status, await part.text(), part.headers.get('content-type')], [206, 'mp4-ep', 'video/mp4'], '可以拖進度（Range）');
    const srt = await get('/watch/ep-10/final.srt');
    assert.deepEqual([srt.status, await srt.text()], [200, SRT]);
    assert.match(srt.headers.get('content-type'), /^text\/plain; charset=utf-8/);
    for (const p of ['/watch/ep-2/final.srt', '/watch/no-output/final.mp4', '/watch/.hidden/final.mp4', '/watch/ep-10/youtube.txt', '/watch/ep-10/qc/qc-sheet.jpg', '/watch/..%2Fprojects%2Fep-10/final.mp4', '/watch/nope/caption.json']) {
      assert.equal((await get(p)).status, 404, p);
    }
  } finally { await ed.close(); }
});

test('字幕樣式照那一集的：沒設定＝原本的樣子（不帶變數）；plan.json 有 captionStyle、直式就給那一套', async (t) => {
  const root = tmpDir(t, 'hf-editor-watch-');
  const host = episode(root, 'plain', { srt: true });
  episode(root, 'styled', { srt: true, plan: { version: 1, format: 'portrait', captionStyle: { look: 'outline', font: 'wenkai', size: 72, weight: 700, lift: 120 } } });
  const ed = await startEditor({ flags: { project: host, template: TEMPLATE, light: true }, cwd: root, port: 0, writeState: false });
  try {
    const cap = async (name) => (await fetch(new URL(`/watch/${name}/caption.json`, ed.url))).json();
    assert.deepEqual(await cap('plain'), { format: 'landscape', canvas: { W: 1920, H: 1080 }, look: null, vars: [], fontFace: '' });
    const s = await cap('styled');
    assert.deepEqual([s.format, s.canvas, s.look], ['portrait', { W: 1080, H: 1920 }, 'outline']);
    const vars = Object.fromEntries(s.vars);
    assert.equal(vars['--cap-size'], '72px');
    assert.equal(vars['--cap-weight'], '700');
    assert.match(vars['--cap-bottom'], /^\d+px$/);
    assert.match(s.fontFace, /@font-face \{ font-family: "LXGW WenKai TC"; src: url\("\/kit\/fonts\//, '另外的字體從剪輯台的 /kit/fonts/ 載');
  } finally { await ed.close(); }
});

test('editor.mjs --watch：不用指定專案，挑第一集有成品的在背景開（不先算波形和檢查），印輸出預覽的網址；沒有成品就說先輸出', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-editor-watch-cli-'));
  fs.mkdirSync(path.join(root, 'shared'), { recursive: true });
  fs.symlinkSync(TEMPLATE, path.join(root, 'shared', 'template'), 'dir');
  const editor = path.join(root, 'shared', 'template', 'tools', 'editor.mjs');
  const run = (...args) => spawnSync(process.execPath, [editor, ...args, '--template', 'shared/template'], { cwd: root, encoding: 'utf8', timeout: 60000 });
  fs.mkdirSync(path.join(root, 'projects', 'a-draft', 'work'), { recursive: true });
  try {
    const none = run('--watch');
    assert.equal(none.status, 1);
    assert.match(none.stderr, /✖ 還沒有輸出過的影片（projects\/<專案>\/output\/final\.mp4）→ 先輸出完成影片，再開輸出預覽/);

    episode(root, 'b-done', { srt: true });
    episode(root, 'c-done', {});
    const r = run('--watch');
    assert.equal(r.status, 0, r.stderr);
    const m = /^輸出預覽：(http:\/\/127\.0\.0\.1:\d+\/watch)\n可以看 2 支（左上選集數）。已在背景執行（專案 projects\/b-done）。關閉：node shared\/template\/tools\/editor\.mjs --stop --project projects\/b-done\n$/.exec(r.stdout);
    assert.ok(m, r.stdout);
    const list = await (await fetch(new URL('/api/watch', m[1]))).json();
    assert.deepEqual([list.here, list.items.map((it) => it.name)], ['b-done', ['b-done', 'c-done']]);
    assert.equal((await fetch(m[1])).status, 200);
    // 已經有剪輯台開著：用它的，不另外開
    const again = run('--watch');
    assert.ok(again.stdout.startsWith(`輸出預覽：${m[1]}\n`), again.stdout);
    assert.match(again.stdout, /用的是已經開著的剪輯台（專案 projects\/b-done）/);
    assert.match(run('--watch', '--stop').stderr, /--watch.*--stop|--stop.*--watch/, '--watch 是一種模式，不能和 --stop 一起');
  } finally {
    run('--stop', '--project', 'projects/b-done');   // 先關剪輯台再刪資料夾
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('parseSrt：時間換成秒、照開始時間排、BOM 與 CRLF 都吃；cueAt：a ≤ t < z，空檔回 -1', () => {
  const cues = parseSrt(`\uFEFF2\r\n00:00:03,500 --> 00:00:05,000\r\n第二句\r\n\r\n1\r\n00:00:00,100 --> 00:00:01,810\r\n嗨！大家好\r\n\r\n3\r\n01:00:00.250 --> 01:00:02.000\r\n兩行\r\n的字幕\r\n\r\n4\r\n00:00:09,000 --> 00:00:09,000\r\n長度是 0 的略過\r\n\r\n沒有時間的一段`);
  assert.deepEqual(cues, [{ a: 0.1, z: 1.81, text: '嗨！大家好' }, { a: 3.5, z: 5, text: '第二句' }, { a: 3600.25, z: 3602, text: '兩行\n的字幕' }]);
  assert.deepEqual([0, 0.1, 1.8, 1.81, 3.5, 4.999, 5, 3601, 9999].map((t) => cueAt(cues, t)), [-1, 0, 0, -1, 1, 1, -1, 2, -1]);
  assert.deepEqual(parseSrt(''), []);
  assert.equal(cueAt([], 3), -1);
});
