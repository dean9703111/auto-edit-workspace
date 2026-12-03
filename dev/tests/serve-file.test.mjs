// 剪輯台送檔不佔著檔（lib/serve-file.mjs）、暫存檔換上正式檔會重試（lib/ff.mjs replaceFile）。
// 起因：補錄台套用之後「更新預覽失敗：EPERM … rename '.rough.<pid>.tmp.mp4' -> 'rough.mp4'」——剪輯台自己開著 assets/rough.mp4。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { imp } from './helpers.mjs';

const S = await imp('lib/serve-file.mjs');
const F = await imp('lib/ff.mjs');
const E = await imp('editor.mjs');
const WIN = process.platform === 'win32';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'serve-file-'));
const bytes = (n, seed = 7) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };
const collect = (stream) => new Promise((resolve, reject) => { const out = []; stream.on('data', (c) => out.push(c)); stream.on('end', () => resolve(Buffer.concat(out))); stream.on('error', reject); });

test('fileChunks：整個檔、一段範圍、剛好落在塊的邊界都和原檔一樣；空檔、範圍超過檔尾不會卡住', async () => {
  const dir = tmpDir(), file = path.join(dir, 'a.bin'), data = bytes(10_000);
  fs.writeFileSync(file, data);
  const stat = fs.statSync(file);
  assert.deepEqual(await collect(S.fileChunks(file, { end: data.length - 1, stat, chunk: 4096 })), data);
  assert.deepEqual(await collect(S.fileChunks(file, { chunk: 4096 })), data, '沒給 end：讀到檔尾');
  assert.deepEqual(await collect(S.fileChunks(file, { start: 100, end: 4195, stat, chunk: 4096 })), data.subarray(100, 4196), '剛好一塊');
  assert.deepEqual(await collect(S.fileChunks(file, { start: 4096, end: 8191, stat, chunk: 4096 })), data.subarray(4096, 8192));
  assert.deepEqual(await collect(S.fileChunks(file, { start: 9000, end: 9000, stat, chunk: 4096 })), data.subarray(9000, 9001), '一個位元組');
  assert.deepEqual(await collect(S.fileChunks(file, { start: 9000, end: 20_000, chunk: 4096 })), data.subarray(9000), '範圍超過檔尾：讀到檔尾就結束');
  const empty = path.join(dir, 'empty.bin');
  fs.writeFileSync(empty, '');
  assert.equal((await collect(S.fileChunks(empty, { end: -1, stat: fs.statSync(empty) }))).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fileChunks：讀到一半停著（瀏覽器暫停的 <video>）不佔著檔——這時候正式檔換得掉；換掉之後這個串流中斷，不會把兩個版本接在一起', async () => {
  const dir = tmpDir(), dst = path.join(dir, 'rough.mp4'), tmp = path.join(dir, '.rough.1.tmp.mp4');
  fs.writeFileSync(dst, bytes(300_000));
  fs.writeFileSync(tmp, bytes(200_000, 9));
  const stream = S.fileChunks(dst, { end: 299_999, stat: fs.statSync(dst), chunk: 65_536 });
  await new Promise((r) => stream.once('data', () => { stream.pause(); r(); }));
  await new Promise((r) => setTimeout(r, 100));          // 已經預讀的那一塊讀完、關檔
  fs.renameSync(tmp, dst);                                // 以前用 createReadStream：Windows 在這裡 EPERM
  assert.equal(fs.statSync(dst).size, 200_000);
  const err = await new Promise((r) => { stream.once('error', r); stream.once('end', () => r(null)); stream.resume(); });
  assert.match(String(err?.message), /被換掉/, '新檔的內容不能接在舊檔後面送出去');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sendFile（剪輯台的靜態檔）：Range 和整個檔的內容照舊；瀏覽器收到一半停著時，檔案換得掉', async () => {
  const dir = tmpDir(), dst = path.join(dir, 'rough.mp4'), data = bytes(3_000_000);
  fs.writeFileSync(dst, data);
  const server = http.createServer((req, res) => E.sendFile(req, res, dst, { type: 'video/mp4' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  try {
    let r = await fetch(base, { headers: { Range: 'bytes=1000-1999' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), `bytes 1000-1999/${data.length}`);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), data.subarray(1000, 2000));
    r = await fetch(base);
    assert.equal(r.status, 200);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), data);
    // 收了開頭就不再讀（連線掛著），這時候換檔
    const held = await new Promise((resolve) => http.get(base, (res) => res.once('data', () => { res.pause(); resolve(res); })));
    await new Promise((r2) => setTimeout(r2, 200));
    const tmp = path.join(dir, '.rough.2.tmp.mp4');
    fs.writeFileSync(tmp, bytes(1000, 3));
    F.replaceFile(tmp, dst, { tries: 4, gap: 50 });
    assert.equal(fs.statSync(dst).size, 1000, '連線還掛著，檔案照樣換上去');
    held.destroy();
  } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('replaceFile：換上正式檔；Windows 上正式檔被別的行程開著就等它放開再換，等不到就刪掉暫存檔、說是哪個檔被開著', { timeout: 60_000 }, async () => {
  const dir = tmpDir(), dst = path.join(dir, 'rough.mp4'), tmp = (n) => path.join(dir, `.rough.${n}.tmp.mp4`);
  fs.writeFileSync(dst, bytes(100_000));
  fs.writeFileSync(tmp(1), 'one');
  F.replaceFile(tmp(1), dst);
  assert.equal(fs.readFileSync(dst, 'utf8'), 'one');
  assert.equal(fs.existsSync(tmp(1)), false);
  // 另一個行程用 createReadStream 開著正式檔（讀一塊就停），過一會兒結束
  const hold = (ms) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', 'const fs=require("fs");const s=fs.createReadStream(process.argv[1],{highWaterMark:2});s.once("data",()=>{s.pause();console.log("held");});setTimeout(()=>process.exit(0),Number(process.argv[2]));', dst, String(ms)], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.once('data', () => resolve(child));
  });
  let child = await hold(1500);
  fs.writeFileSync(tmp(2), 'two');
  const t0 = Date.now();
  F.replaceFile(tmp(2), dst, { tries: 80, gap: 100 });
  assert.equal(fs.readFileSync(dst, 'utf8'), 'two');
  if (WIN) assert.ok(Date.now() - t0 > 500, `等到那個行程放開才換上（等了 ${Date.now() - t0} ms）`);
  await new Promise((r) => child.once('exit', r));
  if (WIN) {
    child = await hold(4000);
    fs.writeFileSync(tmp(3), 'three');
    assert.throws(() => F.replaceFile(tmp(3), dst, { tries: 2, gap: 50 }), /換不上 rough\.mp4：有別的程式開著它/);
    assert.equal(fs.existsSync(tmp(3)), false, '換不上：暫存檔不留');
    assert.equal(fs.readFileSync(dst, 'utf8'), 'two', '正式檔沒動');
    child.kill();
    await new Promise((r) => child.once('exit', r));
  }
  // 不是「被開著」的錯（目的資料夾不存在）：照原樣丟，暫存檔也清掉
  fs.writeFileSync(tmp(4), 'four');
  assert.throws(() => F.replaceFile(tmp(4), path.join(dir, 'nope', 'rough.mp4')), (e) => e.code === 'ENOENT');
  assert.equal(fs.existsSync(tmp(4)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
