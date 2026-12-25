// 121 錄影的紅框、打碼：根因修正（變速對齊整數格、靜止段抓對畫面）＋紅框對畫面＋露出檢查
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { TOOLS, missingTools, skipAll } from './helpers.mjs';

const test = skipAll(nodeTest, await missingTools('ffmpeg'));
const imp = (f) => import(pathToFileURL(path.join(TOOLS, 'lib', f)).href);
const FF = await imp('ff.mjs'), LV = await imp('mark-live.mjs'), SR = await imp('screen-read.mjs'), M = await imp('media.mjs'), DL = await imp('deliver.mjs');
const { canvasOf } = await imp('canvas.mjs'), { timeMap } = await imp('edit.mjs');
const ff = (args, input) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { input, maxBuffer: 1 << 28 }); assert.equal(r.status, 0, String(r.stderr)); return r.stdout; };

let dir, count;
const W = 352, H = 32, BITS = 11;
const code = (n) => { const f = Buffer.alloc(W * H); for (let b = 0; b < BITS; b++) if ((n >> b) & 1) for (let y = 0; y < H; y++) f.fill(235, y * W + b * 32, y * W + b * 32 + 32); return f; };
const readCodes = (file) => { const o = ff(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']), out = []; for (let i = 0; i + W * H <= o.length; i += W * H) { let v = 0; for (let b = 0; b < BITS; b++) if (o[i + 16 * W + b * 32 + 16] > 120) v |= 1 << b; out.push(v); } return out; };
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg121-'));
  count = path.join(dir, 'count.mp4');   // 每一格把自己是第幾格寫成條碼
  ff(['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', '30', '-i', '-', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-g', '300', '-pix_fmt', 'yuv420p', count], Buffer.concat(Array.from({ length: 1300 }, (_, i) => code(i))));
});
after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

test('121 變速：接了 48 小段，每一格和該有的畫面最多差一格（以前累積偏 5 格）；短的快轉跳接不閃中間的畫面', () => {
  const k = [[0, 2.013]];
  let t = 0, s = 2.013;
  const add = (dt, ds) => { t += dt; s += ds; k.push([+t.toFixed(3), +s.toFixed(3)]); };
  for (let i = 0; i < 16; i++) { add(0.83 + 0.013 * i, 0); add(0.1, 1.9); add(0.371, 0.371); }
  const dst = path.join(dir, 'rt.mp4');
  FF.encodeRetime(count, dst, { knots: k, width: W, height: H });
  const got = readCodes(dst);
  assert.equal(got.length, Math.round(t * 30));
  let j = 1;
  got.forEach((v, i) => {
    while (j < k.length - 1 && i >= Math.round(k[j][0] * 30)) j++;
    const [a, x] = k[j - 1], [b, y] = k[j], sp = (y - x) / (b - a), want = (FF.isJump(k[j - 1], k[j]) ? x : x + sp * (i / 30 - a)) * 30;
    assert.ok(Math.abs(v - want) <= 1.05, `第 ${i} 格是錄影第 ${v} 格，應該是 ${want.toFixed(1)}`);
  });
});

test('121 可變影格率：靜止的那幾秒抓到的是正在顯示的畫面，不是之後才換的那一格', () => {
  const vfr = path.join(dir, 'vfr.mov');   // 第 0–30 格連續；第 30 格停 6 秒；接著第 31 格起
  ff(['-i', count, '-vf', "select='lt(n,60)',setpts='if(lt(N,31),N/30,6+N/30)/TB'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-qp', '0', '-g', '300', '-video_track_timescale', '3000', vfr]);
  assert.equal(FF.probeMedia(vfr).vfr, true);
  const [gap] = FF.stillGaps(vfr);
  assert.ok(Math.abs(gap[0] - 1) < 0.02 && Math.abs(gap[1] - 7.033) < 0.05, String(gap));
  assert.ok(Math.abs(FF.seekAt(vfr, 4) - 1) < 0.02);
  assert.equal(FF.seekAt(vfr, 0.5), 0.5);
  const dst = path.join(dir, 'hold.mp4');
  FF.encodeRetime(vfr, dst, { knots: [[0, 5], [1, 5]], width: W, height: H });
  assert.deepEqual([...new Set(readCodes(dst))], [30]);
  assert.deepEqual(FF.stillGaps(count), []);   // 固定影格率的檔照舊
});

test('121 舊版變速檔還在就沿用（打碼時間照它調過）；沒有才轉新的', () => {
  const it = { media: { abs: count, src: 'assets/screen/a.mp4', ext: '.mp4', kind: 'video', retime: { knots: [[0, 1], [2, 3]] }, file: { w: W, h: H }, info: {} } };
  assert.equal(M.mediaJobs(it).main.key.v, 3);
  const old = M.mediaJobs(it, { have: (x) => x.key.v === 2 }).main;
  assert.equal(old.key.v, 2);
  assert.notEqual(old.rel, M.mediaJobs(it).main.rel);
});

test('121 紅框裡的畫面：前面幾格還沒換好、第幾格被換掉；打字、滑鼠經過不算', () => {
  const w = 40, h = 20, page = (f) => Uint8Array.from({ length: w * h }, (_, i) => (f(i % w, (i / w) | 0) ? 30 : 240));
  const A = page((x, y) => y % 5 === 1 && x > 4 && x < 30), B = page((x, y) => y % 5 === 3 && x > 8), typed = page((x, y) => (y % 5 === 1 && x > 4 && x < 30) || (y === 18 && x < 20));
  const seq = (...p) => p.flatMap(([f, n]) => Array(n).fill(f));
  assert.deepEqual(LV.liveOf(seq([A, 45]), w, h), { head: 0, tail: 45, n: 45 });
  assert.deepEqual(LV.liveOf(seq([B, 6], [A, 30], [B, 9]), w, h), { head: 6, tail: 36, n: 45 });
  assert.deepEqual(LV.liveOf(seq([A, 25], [typed, 20]), w, h), { head: 0, tail: 45, n: 45 });
  assert.deepEqual(LV.liveOf(seq([A, 25], [B, 5], [A, 15]), w, h), { head: 0, tail: 45, n: 45 });   // 閃一下又回來：不收
});

const run = (t, seg, opt = {}) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mk121-')); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, 'assets', 'screen'), { recursive: true });
  if (opt.file) fs.copyFileSync(opt.file, path.join(d, 'assets', 'screen', 'v.mp4')); else fs.writeFileSync(path.join(d, 'assets', 'screen', 'v.mp4'), '');
  opt.prep?.(d);
  const errs = [], warns = [], s = { id: 'v01', type: 'media', src: 'assets/screen/v.mp4', ...seg };
  const media = M.checkMediaSeg(s, { projectDir: d, probe: () => ({ width: 640, height: 360, duration: 12, hasAudio: false }), err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  M.validateMedia({ id: s.id, seg: s, media, start: 10, end: 20, z: 20, enterFx: 'fade', exitFx: 'fade' }, { cues: [], tm: timeMap([], 120), canvas: canvasOf('landscape'), xout: opt.xout ?? null, err: (x) => errs.push(x), warn: (x) => warns.push(x) });
  assert.deepEqual(errs, []);
  return { m: media, w: warns.join('\n') };
};
test('121 接下一段疊化：紅框在疊化開始前收完；沒有疊化照舊', (t) => {
  const seg = { marks: [{ at: '+5', until: '+10', box: [100, 100, 200, 60] }] };
  const a = run(t, seg, { xout: 19.53 }).m;
  assert.equal(a.marks[0].until, 19.53);
  assert.match(a.lives[0].why, /疊化前收完/);
  assert.equal(run(t, seg).m.marks[0].until, 20);
  assert.match(run(t, { marks: [{ at: '+5', until: '+5.8', box: [100, 100, 200, 60] }, { at: '+7', box: [100, 100, 200, 60] }] }).w, /描完停不到 0\.3s/);
});
test('121 頁面換掉前收框、換好才畫；收不下的 ⚠', (t) => {
  // 0–3 秒一頁、3–6 秒另一頁、6 秒後第三頁（框裡的條紋位置不同）
  const f = path.join(dir, 'pages.mp4');
  const strip = (y) => `drawbox=x=60:y=${y}:w=240:h=10:color=black:t=fill:enable`;
  ff(['-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=30:d=12', '-vf', `${strip(100)}='lt(t,3)',${strip(125)}='between(t,3,5.999)',${strip(145)}='gte(t,6)'`, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', f]);
  const box = [50, 90, 260, 70];
  const { m, w } = run(t, { marks: [{ at: '+1', until: '+3.6', box }, { at: '+5.8', until: '+8', box }] }, { file: f });
  assert.ok(Math.abs(m.marks[0].until - 13) < 0.05, `第 1 框收在 ${m.marks[0].until}`);
  assert.ok(Math.abs(m.marks[1].at - 16) < 0.05, `第 2 框從 ${m.marks[1].at} 開始畫`);
  assert.equal(w.includes('框住的畫面'), false);
  assert.match(run(t, { marks: [{ at: '+2.2', until: '+4', box }, { at: '+7', box }] }, { file: f }).w, /marks\[0\] 框住的畫面在 .* 就換掉了，紅框只剩 0\.8s 可以停/);
});

test('121 敏感字：真的 Email、用量通知、自己列的字要擋；example 網域、允許的字放行', () => {
  const p = { words: ['王小明'], ok: ['open@channel.tw'] };
  assert.equal(SR.whyLeak('寄件者 someone.real @ gmail.com', p), 'Email');
  assert.equal(SR.whyLeak('sung.yu@mail.example.org', p), null);
  assert.equal(SR.whyLeak('合作請寄 open@channel.tw', p), null);
  for (const x of ['name@company.com', 'school account (you@yourcompany.com) or', 'Google（no-reply@accounts.google.com）', 'reply@accounts.google.com）', 'ai/plugin 016FVk@5W26B3Bim6vo2t@U/permissions']) assert.equal(SR.whyLeak(x, p), null, x);
  assert.equal(SR.whyLeak('noname@company.co', p), 'Email');
  assert.equal(SR.whyLeak('real.one@gmail.com real.two@gmail.com', p), 'Email');
  for (const x of ['fang95@mail.e）Anple.org →', 'fang95@mail.exar/me.org', 'fang95@mail,example.org）', '98517sl@cxample.com.tw']) assert.equal(SR.whyLeak(x, p), null, x);   // 捲動時認錯的練習信箱
  assert.equal(SR.whyLeak('real.one@gmail.com fang95@example.com', p), 'Email', '真的信箱旁邊有練習信箱，照樣要擋');
  assert.equal(SR.whyLeak('你已使用 92% 的用量', p), '用量通知');
  for (const x of ['您已使用每週限制的 84%', "You've used 92% of your weekly limit", 'You’ve hit your usage limit', 'Weekly limit resets Mon 9:00', '5-hour limit reached']) assert.equal(SR.whyLeak(x, p), '用量通知', x);
  for (const x of ['*Usage limits apply.', '5x Pro usage every 5 hours', 'and every week*', 'No 5-hour limit', '也會更快消耗您的用量上限']) assert.equal(SR.whyLeak(x, p), null, x);   // 官網價目表
  assert.equal(SR.whyLeak('毛利率 92%', p), null);
  assert.equal(SR.whyLeak('王 小明', p), '「王小明」');
});
test('121 露出的說明：晚開始、早結束的講要補多少，沒遮到的給整塊座標', () => {
  const box = [0.1, 0.1, 0.2, 0.05], redact = [{ i: 0, at: 5, until: 8, box: [80, 90, 260, 80] }], o = { redact, W: 1000, H: 1000 };
  assert.match(SR.adviceOf({ a: 4.9, b: 5, box }, o), /redact\[0\] 太晚開始 → "at" 改成 "\+4\.7"/);
  assert.match(SR.adviceOf({ a: 8, b: 8.1, box }, o), /redact\[0\] 太早結束 → "until" 改成 "\+8\.2"/);
  assert.match(SR.adviceOf({ a: 1, b: 2, box }, o), /"at": "\+0\.8", "until": "\+2\.1", "box": \[86, 86, 228, 78\]/);
  const l = SR.leaksOf([{ a: 1, b: 1.1, s: 'a.b@real.com', box }, { a: 1.1, b: 2, s: 'a.b@real.com.', box }, { a: 5, b: 6, s: 'a.b@real.com', box }], {});
  assert.deepEqual(l.map((x) => [x.a, x.b]), [[1, 2], [5, 6]]);
});
test('121 setting.json：只寫 privacy 不影響輸出選項；--allow 記在這支、--hide 記在工作區', () => {
  const shared = path.join(dir, 'shared'), proj = path.join(dir, 'p1');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'setting.json'), '{ "output": { "captions": "off" } }');
  SR.addPrivacy({ sharedDir: shared, project: proj, hide: '王小明', allow: '公開頻道' });
  assert.deepEqual(SR.privacyOf(shared, proj), { words: ['王小明'], ok: ['公開頻道'] });
  assert.deepEqual(DL.projectOutput(proj), { captions: 'off' });
  fs.writeFileSync(path.join(proj, 'setting.json'), '{ "privacy": { "ok": ["a"] } }');
  assert.deepEqual(DL.projectOutput(proj), {});
  fs.writeFileSync(path.join(proj, 'setting.json'), '{ "privacy": ["a"] }');
  assert.throws(() => SR.privacyOf(shared, proj), /privacy 看不懂/);
});

test('121 打碼的邊切到字：一半以上在裡面往外包住、不到一半往內讓開；沒切到不提', async () => {
  const MF = await imp('mark-fit.mjs'), w = 400, h = 200;
  const img = (...rows) => { const g = new Uint8Array(w * h).fill(245); for (const [x0, y0, y1] of rows) for (let x = x0; x < 300; x += 14) for (let y = y0; y < y1; y++) for (let i = 0; i < 9; i++) if (i < 2 || i > 6 || y - y0 < 2 || y1 - y < 3) g[y * w + x + i] = 20; return g; };
  const two = img([60, 60, 80], [60, 110, 130]);   // 兩行字：60–80、110–130
  assert.equal(MF.redactCut(two, w, h, [50, 50, 260, 42], { k: 1 }), null);
  const inside = MF.redactCut(two, w, h, [50, 50, 260, 26], { k: 1 });   // 第一行蓋到 76：往外包住
  assert.deepEqual(inside.cut, ['下']);
  assert.ok(inside.box[1] + inside.box[3] >= 80 && inside.box[1] + inside.box[3] <= 100, String(inside.box));
  const out = MF.redactCut(two, w, h, [50, 50, 260, 66], { k: 1 });   // 碰到第二行上緣：往內讓開
  assert.deepEqual(out.cut, ['下']);
  assert.ok(out.box[1] + out.box[3] >= 80 && out.box[1] + out.box[3] <= 110, String(out.box));
});
test('121 換頁那一下打碼貼齊換頁的那一格：不會先糊到前一頁、也不會晚一格才遮', () => {
  const k = [[0, 5], [2, 5], [2.1, 20], [4, 20], [4.1, 40], [6, 40]];
  const [a, b, c] = M.snapRedact([{ i: 0, at: 1.8, until: 4.3, box: [0, 0, 9, 9] }, { i: 1, at: 0, until: 2.2, box: [0, 0, 9, 9] }, { i: 2, at: 1.0, until: 3, box: [0, 0, 9, 9] }], k);
  assert.ok(Math.abs(a.at - 2.09) < 0.02 && Math.abs(a.until - 4.08) < 0.03, JSON.stringify(a));
  assert.deepEqual([b.at, Math.abs(b.until - 2.08) < 0.03], [0, true]);
  assert.deepEqual([c.at, c.until], [1.0, 3]);   // 離換頁超過 0.35 秒：照寫的
});
test('121 打碼蓋住 12% 以上提醒拆小塊；盤點筆記的大範圍裡已經拆成小塊的不再叫你整塊蓋', (t) => {
  const big = run(t, { redact: [{ box: [100, 60, 260, 150] }] }).w;
  assert.match(big, /蓋住畫面的 17%.*拆成幾塊/s);
  assert.doesNotMatch(run(t, { redact: [{ box: [100, 60, 260, 30] }] }).w, /蓋住畫面/);
  const note = (d) => { const o = path.join(d, 'work', 'media', 'notes'); fs.mkdirSync(o, { recursive: true }); fs.writeFileSync(path.join(o, 'v.json'), JSON.stringify({ file: 'assets/screen/v.mp4', privacy: [{ box: [80, 50, 400, 250], what: '其他專案名稱' }] })); };
  assert.match(run(t, {}, { prep: note }).w, /露出「其他專案名稱」.*照要遮的那幾個字縮小/s);
  assert.match(run(t, { redact: [{ box: [500, 10, 60, 20] }] }, { prep: note }).w, /露出「其他專案名稱」/);   // 遮在別的地方：照樣提醒
  assert.doesNotMatch(run(t, { redact: [{ box: [100, 60, 150, 20] }, { box: [100, 120, 180, 20] }] }, { prep: note }).w, /露出/);
});
test('121 直接切過去、沒播出來的捲動不算在捲', (t) => {
  const f = path.join(dir, 'still.mp4');
  ff(['-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=30:d=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', f]);
  const ev = (d) => { const o = path.join(d, 'work', 'media', 'v'); fs.mkdirSync(o, { recursive: true }); fs.writeFileSync(path.join(o, 'events.json'), JSON.stringify({ fps: 10, events: [], waits: [], scrolls: [{ from: 4, to: 6, px: 900, box: [50, 50, 500, 280] }] })); };
  const seg = (retime) => ({ retime, marks: [{ at: '+1', until: '+4', box: [100, 100, 200, 60] }] });
  assert.match(run(t, seg([{ at: '+0', src: 1 }, { at: '+10', src: 11 }]), { file: f, prep: ev }).w, /出現期間錄影往下捲/);
  assert.doesNotMatch(run(t, seg([{ at: '+0', src: 3 }, { at: '+2', src: 3.9 }, { at: '+2.1', src: 7 }, { at: '+10', src: 9 }]), { file: f, prep: ev }).w, /出現期間錄影/);
});
test('121 "fit": false 的紅框離字太近也提醒；壓到的不能修（滑鼠）就不提', (t) => {
  const f = path.join(dir, 'word.mp4');
  const bars = Array.from({ length: 12 }, (_, i) => `drawbox=x=${200 + i * 16}:y=150:w=10:h=22:color=black:t=2`).join(',');
  ff(['-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=30:d=12', '-vf', bars, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', f]);
  assert.match(run(t, { marks: [{ at: '+1', until: '+4', box: [203, 153, 180, 16], fit: false }] }, { file: f }).w, /寫了 "fit": false/);
  // 偏了半行、壓過一整排字：偏得再多也要提醒（ppa-03-4 m0405：要移 27px，以前超過自動貼齊的上限就不說）
  assert.match(run(t, { marks: [{ at: '+1', until: '+4', box: [190, 168, 210, 40], fit: false }] }, { file: f }).w, /marks\[0\] 紅框上邊壓過一整排字/);
  assert.doesNotMatch(run(t, { marks: [{ at: '+1', until: '+4', box: [198, 148, 192, 26], fit: false }] }, { file: f }).w, /寫了 "fit": false/);
});
