// 118 片尾接原始錄影：剩不到 1 秒就先播剩下的、再停在錄影最後一格；一點都不剩才退回定格
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp, tmpDir, needs } from './helpers.mjs';

const { liveSource, prepareTail } = await imp('lib/tail.mjs');
const { CANVAS } = await imp('lib/canvas.mjs');

// 4 秒的錄影，留 0–keep 秒，後面剪掉
function project(t, keep) {
  const dir = tmpDir(t, 'tail-live-');
  fs.mkdirSync(path.join(dir, 'work'));
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, 'work', 'main.mp4')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const f = Math.round(keep * 30);
  fs.writeFileSync(path.join(dir, 'work', 'cuts.v1.json'), JSON.stringify({ chunks: f < 120 ? [[0, f, 1], [f, 120, 99999]] : [[0, 120, 1]] }));
  return dir;
}
const hashes = (file) => spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-an', '-f', 'framemd5', '-'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').at(-1).trim());

test('liveSource：夠 1 秒、剩一點、不剩', needs('ffmpeg'), (t) => {
  const at = (keep) => { const { source, ...r } = liveSource({ projectDir: project(t, keep), roughEnd: keep, dur: 1 }); return r; };
  assert.deepEqual(at(2), { from: 2, avail: 1 });
  assert.deepEqual(at(3.6), { from: 3.6, avail: 0.4 });
  assert.deepEqual(at(4), { why: '原始錄影在講完之後只剩 0.00s' });
});

test('prepareTail：剩 0.4 秒 → 還是 1 秒 30 格，前 12 格在動、後面停住', needs('ffmpeg'), (t) => {
  const dir = project(t, 3.6), out = path.join(dir, 'out');
  fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
  const live = { ...liveSource({ projectDir: dir, roughEnd: 3.6, dur: 1 }), crop: null, lut: null, canvas: CANVAS.landscape, gainDb: 0 };
  const r = prepareTail({ asset: path.join(dir, 'work', 'main.mp4'), outDir: out, at: 3.567, dur: 1, live });
  assert.deepEqual([r.error, r.live], [undefined, true]);
  // 重新編碼後停住的那幾格不一定逐位元相同：比前 12 格與最後一格的來源畫面
  const f = path.join(out, r.file), n = hashes(f).length;
  assert.equal(n, 30);
  const gray = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 }).stdout, S = 64 * 36;
  const diff = (a, b) => { let s = 0; for (let i = 0; i < S; i++) s += Math.abs(gray[a * S + i] - gray[b * S + i]); return s / S; };
  assert.ok(diff(0, 11) > 0.3, `前面在動 ${diff(0, 11)}`);
  assert.ok(diff(13, 29) < 0.3, `後面停住 ${diff(13, 29)}`);
});
