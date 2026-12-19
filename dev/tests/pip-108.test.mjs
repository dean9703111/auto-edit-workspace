// 108：講者小視窗裡沒有人（ppa-01-1 3:14–3:39）。連續很多段全畫面動畫時，換卡的上下層一段比一段高，蓋過小視窗
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const T = new URL('../../shared/template/tools/', import.meta.url);
const { coveredPips, missingPips, pipPiecesOf, alike } = await import(new URL('lib/pip-check.mjs', T));
const { buildMain } = await import(new URL('lib/main.mjs', T));
const { judge } = await import(new URL('qc.mjs', T));

const PIP = { style: { left: -106, top: 0, width: 578, height: 325 } };
// n 段全畫面動畫一段接一段（換卡不換景），每段都有小視窗
const chain = (n) => Array.from({ length: n }, (_, i) => ({
  id: `x${i + 1}`, type: 'custom', key: `x${i + 1}`, compId: `x${i + 1}`, file: `compositions/x${i + 1}.html`, opaque: true, pip: true, z: 30,
  start: i * 5, end: (i + 1) * 5, D: 5, fadeIn: i === 0, fadeOut: i === n - 1, txIn: i ? 'retract' : 'wipe', txOut: i < n - 1 ? 'swap' : 'fade', ...(i < n - 1 ? { seamTo: `x${i + 2}` } : {}),
  pipPieces: [{ s: i * 5, e: (i + 1) * 5, ms: i * 5 }], notes: [], warnings: [],
}));

test('連續 20 段全畫面動畫：每一段的小視窗都在最上面；換卡那一刻前一段還是疊在後一段上面', () => {
  const { html } = buildMain({ items: chain(20), videoDur: 100, captions: null, pip: PIP, speakerBox: null });
  assert.equal(pipPiecesOf(html).length, 20);
  assert.deepEqual(coveredPips(html), []);
  assert.ok(html.includes("tl.set('#el-x1', { zIndex: 31 }, 5);"));
  assert.ok(html.includes("tl.set('#el-x19', { zIndex: 31 }, 95);"));
});

const doc = (z) => `<style>\n    .pip { position: absolute; left: 1424px; top: 594px; width: 432px; height: 324px; overflow: hidden; z-index: 40; }\n</style>
  <div id="el-a" data-composition-id="a" data-start="0" data-duration="10" style="z-index:${z}"></div>
  <div id="el-s" data-composition-id="s" data-start="0" data-duration="10" style="z-index:50"></div>
  <div class="pip" id="pip-a" data-layout-allow-overflow>
    <video id="pipv-a" src="assets/rough.mp4" data-start="0" data-duration="10" data-media-start="2" muted playsinline style="left:-72px;top:0px;width:576px;height:324px"></video>
  </div>`;

test('build 的檢查：整段畫面疊在小視窗上面就列出來；同一層在後面的小視窗在上、透明字卡（z 50）不算', () => {
  assert.deepEqual(coveredPips(doc(42)), [{ id: 'a', by: 'a', z: 42, start: 0, end: 10 }]);
  assert.deepEqual(coveredPips(doc(40)), []);
  assert.deepEqual(coveredPips(doc(30)), []);
});

test('驗收量畫面：小視窗有人的不報；後半只剩空框的報出時間', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pip108-')), f = (n) => path.join(dir, n);
  const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);
  try {
    ff('-f', 'lavfi', '-i', 'testsrc2=s=960x540:r=10:d=13', '-pix_fmt', 'yuv420p', f('rough.mp4'));
    const make = (out, enable) => ff('-f', 'lavfi', '-i', 'color=0xfff8f0:s=1920x1080:r=10:d=10', '-ss', '2', '-i', f('rough.mp4'),
      '-filter_complex', `[1]scale=576:324,crop=432:324:72:0[p];[0][p]overlay=1424:594:enable='${enable}'`, '-t', '10', '-pix_fmt', 'yuv420p', out);
    make(f('ok.mp4'), '1'); make(f('bad.mp4'), 'lt(t,5)');
    const run = (n) => missingPips({ html: doc(30), final: f(n), rough: f('rough.mp4') });
    assert.deepEqual(await run('ok.mp4'), { checked: 1, missing: [] });
    const bad = await run('bad.mp4');
    assert.equal(bad.missing.length, 1);
    assert.ok(Math.abs(bad.missing[0].start - 5) <= 0.5 && Math.abs(bad.missing[0].end - 9.5) <= 0.5, JSON.stringify(bad));
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('alike：同一塊＝1、整塊空白＝0', () => {
  const a = [10, 80, 30, 200];
  assert.ok(alike(a, a) > 0.999);
  assert.equal(alike([250, 250, 250, 250], a), 0);
});

test('qc final：小視窗沒有人是 ✖；都有是 ✓；沒量（沒有合成檔）不出現', () => {
  const base = { width: 1920, height: 1080, fps: 30, hasAudio: true, dur: 10, expected: 10, items: [], cuts: [] };
  const pip = (pipSeen) => judge({ ...base, pipSeen }).checks.filter((c) => c.key === 'pip');
  const [bad] = pip({ checked: 2, missing: [{ id: 'x0301', start: 195.5, end: 210.5, like: -0.03 }] });
  assert.equal(bad.level, 'error');
  assert.match(bad.text, /^3:15\.5–3:30\.5 講者小視窗裡沒有講者（x0301；/);
  assert.equal(pip({ checked: 2, missing: [] })[0].level, 'ok');
  assert.deepEqual(pip(null), []);
});
