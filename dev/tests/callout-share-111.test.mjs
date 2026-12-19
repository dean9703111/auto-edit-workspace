// 111 說明卡和紅框框同一個東西：沿用原本的紅框，只加引線和卡片（ppa-01-2 m0309：作者「紅框沿用，但是標記「移除」這個概念」）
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co111-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'assets', 'screen'), { recursive: true }); fs.writeFileSync(path.join(dir, 'assets', 'screen', 'v.mp4'), '');
  const errs = [], warns = [], s = { id: 'v01', type: 'media', src: 'assets/screen/v.mp4', ...seg };
  const media = M.checkMediaSeg(s, { projectDir: dir, probe: () => ({ width: 1920, height: 1080, duration: 60, hasAudio: false }), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  assert.ok(media, errs.join('\n'));
  M.validateMedia({ id: s.id, seg: s, media, start: 10, end: 20, z: 20, enterFx: 'fade', exitFx: 'fade' }, { cues: [], tm: timeMap([], 120), canvas: canvasOf('landscape'), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  return { m: media, e: errs.join('\n'), w: warns.filter((x) => /框同一個東西/.test(x)) };
};
const A = [500, 300, 400, 200], near = [505, 295, 405, 205], B = [1100, 300, 400, 200];
const co = (box, o) => ({ at: '+4', until: '+8', box, text: '移除', ...o });

test('111 紅框還在：說明卡沿用它的框（位置、大小照紅框），不算第二個框', (t) => {
  const { m, e, w } = run(t, { marks: [{ at: '+1', until: '+8', box: A }, { at: '+1', until: '+8', box: B }], callouts: [co(near)] });
  assert.equal(e, '');   // 兩個紅框＋沿用的說明卡＝2 個，不超過上限
  assert.ok(m.callouts[0].ref); assert.deepEqual(m.callouts[0].R, m.marks[0].rect); assert.deepEqual(w, []);
});

test('111 紅框移過去之後框同一個東西：沿用移到的那一步；框別的東西照舊自己畫', (t) => {
  const a = run(t, { marks: [{ at: '+1', until: '+8', box: B, path: [{ at: '+2', box: A }] }], callouts: [co(near)] }).m;
  assert.deepEqual(a.callouts[0].R, a.marks[0].path[0].rect);
  assert.equal(run(t, { marks: [{ at: '+1', until: '+8', box: B }], callouts: [co(A)] }).m.callouts[0].ref, undefined);
});

test('111 紅框先淡出又重畫同一個：提醒延長 until', (t) => {
  for (const until of ['+3.5', '+5']) {
    const { m, w } = run(t, { marks: [{ at: '+1', until, box: A }], callouts: [co(near)] });
    assert.equal(m.callouts[0].ref, undefined); assert.match(w[0], /callouts\[0\]「移除」和 marks\[0\] 框同一個東西.*until 延到和 callouts\[0\] 一樣/);
  }
});

test('111 沿用的紅框不被自己的說明卡壓暗；之前被別的標註壓暗的亮回來；後面再出現別的照舊壓暗', () => {
  const a = { sel: '#a', at: 1, until: 9 }, c = { sel: '#c', at: 4, until: 8.8, keep: '#a' };
  assert.deepEqual(M.focusPlan([a, c], 10), []);
  assert.deepEqual(M.focusPlan([a, { sel: '#b', at: 2, until: 3.5 }, c], 10), [{ sel: '#a', at: 2, to: 0.5 }, { sel: '#a', at: 4, to: 1 }]);
  assert.deepEqual(M.focusPlan([a, c, { sel: '#b', at: 6, until: 6.5 }], 10), [{ sel: '#a', at: 6, to: 0.5 }, { sel: '#c', at: 6, to: 0.5 }]);
});
