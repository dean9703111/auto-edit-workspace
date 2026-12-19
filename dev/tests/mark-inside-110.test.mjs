// 110 紅框一律留在看得到的錄影畫面裡（ppa-01-3 m0206：自動貼齊把框往外推，上邊、左邊被裁掉，build 沒有說）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'shared', 'template', 'tools', 'lib');
const imp = (f) => import(pathToFileURL(path.join(LIB, f)).href);
const M = await imp('media.mjs'), { canvasOf } = await imp('canvas.mjs'), { timeMap } = await imp('edit.mjs');

const run = (t, seg) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk110-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'assets', 'screen'), { recursive: true }); fs.writeFileSync(path.join(dir, 'assets', 'screen', 'v.mp4'), '');
  const errs = [], warns = [], s = { id: 'v01', type: 'media', src: 'assets/screen/v.mp4', ...seg };
  const media = M.checkMediaSeg(s, { projectDir: dir, probe: () => ({ width: 1920, height: 1080, duration: 60, hasAudio: false }), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  assert.ok(media, errs.join('\n'));
  M.validateMedia({ id: s.id, seg: s, media, start: 10, end: 20, z: 20, enterFx: 'fade', exitFx: 'fade' }, { cues: [], tm: timeMap([], 120), canvas: canvasOf('landscape'), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  assert.deepEqual(errs, []);
  return { m: media, w: warns.join('\n') };
};
// 錄影看得到的範圍（stage 座標）；線的外緣（中心 ± 2）都要在裡面
const view = (m) => [m.geo.left, m.geo.top, m.geo.left + m.geo.width, m.geo.top + m.geo.height];
const inside = (r, V, gap = 4) => assert.ok(r[0] >= V[0] + gap - 1 && r[1] >= V[1] + gap - 1 && r[0] + r[2] <= V[2] - gap + 1 && r[1] + r[3] <= V[3] - gap + 1, `框 ${r}，畫面 ${V}`);

test('110 貼著四邊、四角的紅框都收進畫面裡；"fit": false 也一樣；中間的框一格都不動', (t) => {
  for (const box of [[0, 0, 600, 1080], [0, 0, 300, 80], [1700, 1000, 220, 80], [0, 0, 1920, 1080]]) for (const fit of [true, false]) {
    const { m } = run(t, { marks: [{ at: '+1', until: '+5', box, fit }] });
    inside(m.marks[0].rect, view(m));
    assert.deepEqual(m.kept, ['marks[0]']);
  }
  const mid = run(t, { marks: [{ at: '+1', until: '+5', box: [500, 300, 400, 200] }] }).m, k = mid.geo;
  assert.equal(mid.kept, undefined);
  assert.deepEqual(mid.marks[0].rect, [k.left + 500 * k.kx - 8, k.top + 300 * k.ky - 8, 400 * k.kx + 16, 200 * k.ky + 16].map(Math.round));
});

test('110 跟捲動的每一步、說明卡的框也收進來', (t) => {
  const a = run(t, { marks: [{ at: '+1', until: '+6', box: [500, 300, 400, 200], path: [{ at: '+3', box: [0, 880, 400, 200] }] }] }).m;
  inside(a.marks[0].path[0].rect, view(a));
  assert.deepEqual(a.kept, ['marks[0].path[0]']);
  const b = run(t, { callouts: [{ at: '+1', until: '+6', box: [0, 300, 300, 80], text: '打開設定' }] }).m;
  assert.ok(b.callouts[0].R[0] >= view(b)[0] + 4, `說明卡的框 ${b.callouts[0].R}`);
});

test('110 推近以後照推近的畫面收；東西有一截在外面 ⚠；整個在外面的照舊 ⚠、不硬收', (t) => {
  const z = { moves: [{ at: '+1', to: [0, 270, 960, 540], dur: 1 }] };
  const a = run(t, { ...z, marks: [{ at: '+4', until: '+8', box: [900, 400, 400, 200] }] });
  assert.deepEqual(a.m.kept, ['marks[0]']);
  assert.match(a.w, /marks\[0\] 框的東西有一截在畫面外（右邊超出 \d+px），紅框已經收進畫面裡/);
  assert.doesNotMatch(a.w, /框線被裁掉/);
  const b = run(t, { ...z, marks: [{ at: '+4', until: '+8', box: [1500, 400, 300, 200] }] });
  assert.equal(b.m.kept, undefined);
  assert.match(b.w, /marks\[0\].*整個跑到畫面外/);
});

test('110 框出現以後鏡頭才推走、線被裁掉一點也 ⚠', (t) => {
  const { w } = run(t, { marks: [{ at: '+1', until: '+8', box: [900, 400, 400, 200] }], moves: [{ at: '+3', to: [0, 270, 960, 540], dur: 1.5 }] });
  assert.match(w, /marks\[0\] 在 .*右邊超出畫面 \d+px，框線被裁掉、缺一邊/);
});
