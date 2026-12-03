// 094 交付用的聲音（lib/audiolimit.mjs）：true-peak 限幅器（照 HyperFrames 的 hf-truepeak 移植）、分段壓 AAC、
// 量 true peak、「壓 → 量 → 超過就限幅再壓」最多三次
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp } from './helpers.mjs';

const L = await imp('lib/audiolimit.mjs');
const ffmpegOk = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;
const ffSkip = ffmpegOk ? false : '要 ffmpeg';
const runner = (cmd, args) => new Promise((res) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); res({ code: r.status, stdout: r.stdout, stderr: r.stderr }); });
const RATE = 48000;

// 參考答案：HyperFrames 的 hf-truepeak 處理器原樣（一格一格算，沒有捷徑），外面包成「輸入後面補延遲的長度、輸出丟掉前面那一段」
function reference(x, ceilingDb = -1) {
  const TP_OS = 4, TP_DELAY = 16, TP_HALF = TP_OS * TP_DELAY, TP_BRANCH = 2 * TP_DELAY + 1;
  const besselI0 = (v) => { let sum = 1, term = 1; for (let k = 1; k < 40; k++) { term *= (v / (2 * k)) * (v / (2 * k)); sum += term; } return sum; };
  const branches = [];
  for (let p = 0; p < TP_OS; p++) {
    const taps = new Float64Array(TP_BRANCH);
    let sum = 0;
    for (let j = 0; j < TP_BRANCH; j++) {
      const k = p + TP_OS * j;
      if (k > 2 * TP_HALF) continue;
      const t = (k - TP_HALF) / TP_OS, sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t), r = (k - TP_HALF) / TP_HALF;
      taps[j] = sinc * (besselI0(6 * Math.sqrt(Math.max(0, 1 - r * r))) / besselI0(6));
      sum += taps[j];
    }
    for (let j = 0; j < TP_BRANCH; j++) taps[j] /= sum;
    branches.push(taps);
  }
  const look = Math.max(1, Math.round(3 * RATE / 1000)), delayLen = look + TP_DELAY, frames = x.length / 2;
  const ceiling = Math.pow(10, ceilingDb / 20), relCoef = 1 - Math.exp(-1 / (RATE * 0.08));
  const ch = [0, 1].map(() => ({ delay: new Float32Array(delayLen), w: 0, hist: new Float32Array(TP_BRANCH * 2), pos: 0 }));
  let rel = 1, dqHead = 0, dqTail = 0, t = 0, avgPos = 0, avgSum = look + 1;
  const dqIdx = new Int32Array(look + 2), dqVal = new Float64Array(look + 2), avgRing = new Float64Array(look + 1).fill(1);
  const out = new Float32Array(x.length), o = new Float32Array(2);
  for (let n = 0; n < frames + delayLen; n++) {
    let peak = 0;
    for (let c = 0; c < 2; c++) {
      const s = ch[c], v = n < frames ? x[n * 2 + c] : 0;
      s.pos = (s.pos + 1) % TP_BRANCH; s.hist[s.pos] = v; s.hist[s.pos + TP_BRANCH] = v;
      const base = s.pos + TP_BRANCH;
      for (let p = 0; p < TP_OS; p++) { let acc = 0; for (let j = 0; j < TP_BRANCH; j++) acc += branches[p][j] * s.hist[base - j]; const a = acc < 0 ? -acc : acc; if (a > peak) peak = a; }
    }
    const need = peak > ceiling ? ceiling / peak : 1, cap = dqIdx.length;
    while (dqTail !== dqHead && dqVal[(dqTail + cap - 1) % cap] >= need) dqTail = (dqTail + cap - 1) % cap;
    dqIdx[dqTail] = t; dqVal[dqTail] = need; dqTail = (dqTail + 1) % cap;
    while (dqIdx[dqHead] <= t - (look + 1)) dqHead = (dqHead + 1) % cap;
    t++;
    const m = dqVal[dqHead];
    avgSum += m - avgRing[avgPos]; avgRing[avgPos] = m; avgPos = (avgPos + 1) % avgRing.length;
    const target = Math.min(1, avgSum / avgRing.length), released = rel + (1 - rel) * relCoef;
    rel = released < target ? released : target;
    if (target >= 1 && rel > 0.9999999) rel = 1;
    for (let c = 0; c < 2; c++) { const s = ch[c]; o[c] = s.delay[s.w] * rel; s.delay[s.w] = n < frames ? x[n * 2 + c] : 0; s.w = (s.w + 1) % delayLen; }
    if (n >= delayLen) { out[(n - delayLen) * 2] = o[0]; out[(n - delayLen) * 2 + 1] = o[1]; }
  }
  return out;
}
// 測試訊號：小聲的底噪＋幾個超過上限的突波（有的只有一邊聲道、有的貼著開頭／結尾、有的連在一起），中間有很長的安靜段
function signal(sec = 12) {
  const n = sec * RATE, x = new Float32Array(n * 2);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  for (let i = 0; i < n; i++) { const v = 0.2 * Math.sin(2 * Math.PI * 220 * i / RATE) + 0.05 * rnd(); x[i * 2] = v; x[i * 2 + 1] = 0.8 * v + 0.02 * rnd(); }
  const burst = (at, len, amp, chans) => { for (let i = 0; i < len * RATE; i++) { const k = Math.round(at * RATE) + i; if (k >= n) break; const e = amp * Math.sin(2 * Math.PI * 997 * i / RATE) * Math.exp(-3 * i / (len * RATE)); for (const c of chans) x[k * 2 + c] += e; } };
  burst(0.001, 0.05, 1.1, [0, 1]);
  burst(2, 0.3, 1.2, [0, 1]);
  burst(2.4, 0.2, 1.05, [1]);
  burst(6, 0.02, 0.95, [0]);
  burst(sec - 0.004, 0.004, 1.3, [0, 1]);
  return x;
}
const f32 = (file) => { const b = fs.readFileSync(file); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const write = (file, x) => fs.writeFileSync(file, Buffer.from(x.buffer, x.byteOffset, x.byteLength));

test('limitTruePeak：和 HyperFrames 的處理器逐點相同（捷徑不改結果）；沒超過上限的地方原樣；長度不變；上限可以改', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audiolimit-'));
  try {
    const x = signal(), src = path.join(root, 'in.f32'), dst = path.join(root, 'out.f32');
    write(src, x);
    for (const ceilingDb of [-1, -1.45]) {
      const r = await L.limitTruePeak({ src, dst, ceilingDb });
      assert.equal(r.frames, x.length / 2);
      const y = f32(dst), ref = reference(x, ceilingDb);
      assert.equal(y.length, x.length, '長度不變');
      let diff = 0, first = -1;
      for (let i = 0; i < y.length; i++) if (y[i] !== ref[i]) { diff++; if (first < 0) first = i; }
      assert.equal(diff, 0, `上限 ${ceilingDb}：有 ${diff} 個樣本和參考答案不一樣（第一個在第 ${(first / 2 / RATE).toFixed(4)} 秒）`);
      const lim = Math.pow(10, ceilingDb / 20);
      let peak = 0, changed = 0, quietSame = true;
      for (let i = 0; i < y.length; i++) { const v = Math.abs(y[i]); if (v > peak) peak = v; if (y[i] !== x[i]) changed++; }
      assert.ok(peak <= lim * 1.02, `峰值 ${peak} 要壓到上限 ${lim} 附近`);
      assert.ok(changed > 1000 && changed < y.length / 2, `只動到突波附近：${changed}`);
      for (let i = 8 * RATE * 2; i < 11 * RATE * 2; i++) if (y[i] !== x[i]) { quietSame = false; break; }
      assert.ok(quietSame, '離突波很遠的地方逐點相同');
      assert.ok(r.touched > 0);
    }
    // 整段都沒超過：原樣
    const q = x.map((v) => v * 0.3);
    write(src, q);
    const r = await L.limitTruePeak({ src, dst });
    assert.equal(r.touched, 0);
    assert.deepEqual(f32(dst), q);
    // 取消：往外丟
    await assert.rejects(L.limitTruePeak({ src, dst, check: () => { throw Object.assign(new Error('已取消'), { canceled: true }); } }), /已取消/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('planSegments：照格數分段，段前多壓 469 格、段後多 8 格；第一段前面不夠就補靜音；不到兩分鐘只有一段', () => {
  assert.equal(L.aacSegmentCount(59), 1);
  assert.equal(L.aacSegmentCount(125), 2);
  assert.equal(L.aacSegmentCount(3105.27), 8);
  const total = 3105.266667, plan = L.planSegments(total, 8);
  const packets = Math.ceil(Math.round(total * RATE) / 1024) + 1;
  assert.equal(packets, 145561);
  assert.equal(plan.length, 8);
  assert.equal(plan.reduce((s, p) => s + p.keepTo - p.keepFrom, 0), packets, '留下來的格數加起來＝整條');
  assert.equal(plan[0].trim, `atrim=end_sample=${(18195 + 8) * 1024},adelay=delays=${469 * 1024}S:all=1`);
  assert.deepEqual([plan[0].keepFrom, plan[0].keepTo], [469, 469 + 18195]);
  assert.equal(plan[1].trim, `atrim=start_sample=${(18195 - 469) * 1024}:end_sample=${(36390 + 8) * 1024}`);
  assert.equal(plan[7].trim, `atrim=start_sample=${(127366 - 469) * 1024}`, '最後一段到檔尾');
  assert.ok(plan.slice(1).every((p) => p.keepFrom === 469));
});

test('encodeAac（分段）＋measureTruePeak＋deliverAac：分段壓的和一次壓的聽起來一樣、接縫沒有雜音；超過 −1 dBTP 就限幅到不超過，沒超過不動', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audiolimit-enc-'));
  try {
    // 130 秒（分 2 段）：前 100 秒小聲，後面有超過上限的突波
    const sec = 130, x = new Float32Array(sec * RATE * 2);
    for (let i = 0; i < sec * RATE; i++) { const v = 0.25 * Math.sin(2 * Math.PI * 330 * i / RATE) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.7 * i / RATE)); x[i * 2] = v; x[i * 2 + 1] = v; }
    const quiet = path.join(root, 'quiet.f32');
    write(quiet, x);
    const dec = (f) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:a:0', '-f', 'f32le', '-ac', '2', '-ar', '48000', '-'], { maxBuffer: 1 << 28 }); assert.equal(r.status, 0); return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.length)); };
    const seg = path.join(root, 'seg.m4a'), one = path.join(root, 'one.m4a');
    let r = await L.encodeAac({ run: runner, pcm: quiet, out: seg, total: sec, tmp: root });
    assert.deepEqual([r.ok, r.segments], [true, 2], r.why);
    r = await L.encodeAac({ run: runner, pcm: quiet, out: one, total: sec, tmp: root, segments: 1 });
    assert.deepEqual([r.ok, r.segments], [true, 1], r.why);
    const a = dec(seg), b = dec(one);
    assert.equal(a.length, sec * RATE * 2, '分段壓的長度剛好是片長');
    assert.ok(Math.abs(b.length - a.length) <= 2048 * 2, '一次壓的長度差不到一格');
    // 和原本的訊號比：整條、接縫（第 65 秒）前後 0.2 秒的誤差都很小（沒有喀一聲）
    const err = (y, s, e) => { let q = 0; for (let i = Math.round(s * RATE) * 2; i < Math.round(e * RATE) * 2; i++) { const d = y[i] - x[i]; q += d * d; } return 10 * Math.log10(q / ((e - s) * RATE * 2) + 1e-20); };
    assert.ok(err(a, 1, sec - 1) < -45, `分段壓的誤差 ${err(a, 1, sec - 1).toFixed(1)} dB`);
    assert.ok(err(a, 64.8, 65.2) < -45, `接縫附近的誤差 ${err(a, 64.8, 65.2).toFixed(1)} dB`);
    assert.ok(Math.abs(err(a, 1, sec - 1) - err(b, 1, sec - 1)) < 3, '和一次壓的差不多');
    assert.equal(fs.readdirSync(root).filter((f) => f.startsWith('aac-')).length, 0, '暫存不留');

    // 量 true peak：分段量和整條量一樣
    const whole = await L.measureTruePeak(runner, seg);
    const parts = await L.measureTruePeak(runner, seg, { total: sec });
    assert.equal(parts, whole);
    assert.ok(whole < -10 && whole > -14, `峰值 ${whole}`);
    assert.equal(await L.measureTruePeak(runner, path.join(root, 'nope.m4a')), null);

    // 沒超過：不限幅
    let d = await L.deliverAac({ run: runner, pcm: quiet, out: path.join(root, 'd1.m4a'), total: sec, tmp: root });
    assert.deepEqual([d.ok, d.passes, d.ceiling], [true, 0, null]);
    assert.equal(d.peak, whole);
    // 超過：限幅到不超過 −1 dBTP，其他地方不變
    const loud = Float32Array.from(x);
    for (const at of [20, 70, 110.5]) for (let i = 0; i < 0.2 * RATE; i++) { const e = 1.1 * Math.sin(2 * Math.PI * 440 * i / RATE) * Math.exp(-4 * i / (0.2 * RATE)); loud[(at * RATE + i) * 2] += e; loud[(at * RATE + i) * 2 + 1] += e; }
    const loudFile = path.join(root, 'loud.f32');
    write(loudFile, loud);
    await L.encodeAac({ run: runner, pcm: loudFile, out: one, total: sec, tmp: root });
    const before = await L.measureTruePeak(runner, one, { total: sec });
    assert.ok(before > -1, `限幅前 ${before} dBTP`);
    d = await L.deliverAac({ run: runner, pcm: loudFile, out: path.join(root, 'd2.m4a'), total: sec, tmp: root });
    assert.equal(d.ok, true, d.why);
    assert.ok(d.passes >= 1 && d.passes <= 3, `限幅 ${d.passes} 次`);
    assert.ok(d.peak <= L.TP_MAX, `限幅後 ${d.peak} dBTP`);
    assert.ok(d.ceiling <= -1 && d.ceiling >= -3);
    const y = dec(path.join(root, 'd2.m4a'));
    assert.equal(y.length, sec * RATE * 2);
    assert.ok(err(y, 30, 60) < -45, '沒有突波的地方和原本一樣');
    assert.equal(fs.readdirSync(root).filter((f) => f.startsWith('limited-')).length, 0, '限幅的暫存不留');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
