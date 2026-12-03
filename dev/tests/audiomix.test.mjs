// 094 聲音直接混（lib/audiomix.mjs）：每一軌的參數怎麼讀、混出來和 HyperFrames 那套 ffmpeg 濾鏡逐點相同、
// makeAudio 什麼時候直接混、什麼時候退回 HyperFrames
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp } from './helpers.mjs';

const A = await imp('lib/audiomix.mjs');
const I = await imp('lib/incremental.mjs');
const ffmpegOk = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;
const ffSkip = ffmpegOk ? false : '要 ffmpeg';
const runner = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); return Promise.resolve({ code: r.status, stdout: r.stdout, stderr: r.stderr }); };
const ff = (args) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
const fmt = (n) => Number(n.toFixed(6)).toString();

test('mixTracks：build 會寫的屬性都認得；沒寫長度＝播到檔尾；不認得的屬性、網址、超過範圍的音量回 null', () => {
  const t = A.mixTracks([
    '<video id="rough-2" src="assets/rough.mp4" data-start="605.581" data-duration="38.545" data-media-start="606.66"\n data-track-index="0" data-has-audio="true" data-fade-in="0.02" data-fade-out="0.02" playsinline>',
    '<audio id="sfx-c02" src="assets/sfx/chapter.wav" data-start="184.189" data-track-index="1000" data-volume="0.69"></audio>',
    '<audio id="bgm-bed" src="assets/bed.wav" data-start="0" data-duration="3106.566" data-track-index="1251" data-volume="1"></audio>',
  ]);
  assert.deepEqual(t, [
    { id: 'rough-2', src: 'assets/rough.mp4', start: 605.581, dur: 38.545, from: 606.66, volume: 1, fadeIn: 0.02, fadeOut: 0.02 },
    { id: 'sfx-c02', src: 'assets/sfx/chapter.wav', start: 184.189, dur: null, from: 0, volume: 0.69, fadeIn: 0, fadeOut: 0 },
    { id: 'bgm-bed', src: 'assets/bed.wav', start: 0, dur: 3106.566, from: 0, volume: 1, fadeIn: 0, fadeOut: 0 },
  ]);
  for (const bad of [
    '<audio id="a" src="a.wav" data-start="1" loop></audio>',
    '<audio id="a" src="a.wav" data-start="1" data-playback-rate="1.5"></audio>',
    '<audio id="a" src="a.wav" data-start="1" data-automation="x"></audio>',
    '<audio id="a" src="https://example.com/a.wav" data-start="1"></audio>',
    '<audio id="a" src="a.wav" data-start="1" data-volume="3"></audio>',
    '<audio id="a" src="a.wav" data-start="abc"></audio>',
    '<audio id="a" data-start="1"></audio>',
  ]) assert.equal(A.mixTracks([bad]), null, bad);
  assert.deepEqual(A.mixTracks([]), []);
});

// 素材：主軌（影片檔裡的 AAC 立體聲）、單聲道 44.1 kHz 的音效、立體聲 48 kHz 的底樂
function sources(root) {
  const dir = path.join(root, 'hf');
  fs.mkdirSync(path.join(dir, 'assets', 'sfx'), { recursive: true });
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '9', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-ac', '2', path.join(dir, 'assets', 'rough.mp4')]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100', '-t', '0.7', '-ac', '1', '-c:a', 'pcm_s16le', path.join(dir, 'assets', 'sfx', 'ding.wav')]);
  ff(['-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:amplitude=0.2:seed=7', '-t', '10', '-ac', '2', '-c:a', 'pcm_s16le', path.join(dir, 'assets', 'bed.wav')]);
  return dir;
}
const TAGS = [
  '<video id="rough" src="assets/rough.mp4" data-start="0" data-duration="3.2" data-media-start="0" data-track-index="0" data-has-audio="true" data-fade-out="0.02" playsinline>',
  '<video id="rough-2" src="assets/rough.mp4" data-start="3.2" data-duration="4.1" data-media-start="4.5" data-track-index="0" data-has-audio="true" data-fade-in="0.02" data-fade-out="0.5" playsinline>',
  '<audio id="sfx1" src="assets/sfx/ding.wav" data-start="0.333" data-track-index="10" data-volume="0.42"></audio>',
  '<audio id="sfx2" src="assets/sfx/ding.wav" data-start="3.1" data-track-index="11" data-volume="0.69"></audio>',
  '<audio id="sfx3" src="assets/sfx/ding.wav" data-start="7.6" data-track-index="12" data-volume="1"></audio>',
  '<audio id="bgm-bed" src="assets/bed.wav" data-start="0" data-duration="7.9" data-track-index="20" data-volume="1"></audio>',
];
const TOTAL = 7.9;

// 參考答案：HyperFrames 的做法（每軌解成 wav → atrim→volume→afade→adelay → amix normalize=0 → 裁到片長）
function reference(dir, tracks, total, out) {
  const tmp = path.join(path.dirname(out), 'ref');
  fs.mkdirSync(tmp, { recursive: true });
  const inputs = [], parts = [];
  tracks.forEach((t, i) => {
    const src = path.join(dir, t.src);
    const pr = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels:format=duration', '-of', 'csv=p=0', src], { encoding: 'utf8' });
    const [ch, fileDur] = pr.stdout.trim().split(/[\s,]+/).map(Number);
    const dur = t.dur ?? fileDur - t.from;
    const wav = path.join(tmp, `r${i}.wav`);
    ff(['-ss', fmt(t.from), '-t', fmt(dur), '-i', src, '-vn', '-acodec', 'pcm_s16le', '-ar', '48000', '-map', '0:a:0', ...(ch === 1 ? ['-af', 'pan=stereo|FL=FL+FC|FR=FR+FC'] : ['-ac', '2']), wav]);
    const fades = `${t.fadeIn > 0 ? `,afade=t=in:st=0:d=${fmt(t.fadeIn)}` : ''}${t.fadeOut > 0 ? `,afade=t=out:st=${fmt(Math.max(0, dur - t.fadeOut))}:d=${fmt(t.fadeOut)}` : ''}`;
    const ms = Math.round(t.start * 1e3);
    parts.push(`[${i}:a]atrim=0:${fmt(dur)},volume=${fmt(t.volume)}${fades},adelay=${ms}|${ms}[a${i}]`);
    inputs.push('-i', wav);
  });
  const graph = `${parts.join(';')};${tracks.map((_, i) => `[a${i}]`).join('')}amix=inputs=${tracks.length}:duration=longest:dropout_transition=0:normalize=0[mixed];[mixed]volume=1,apad,asetpts=N/SR/TB,atrim=0:${fmt(total)}[out]`;
  ff([...inputs, '-filter_complex', graph, '-map', '[out]', '-acodec', 'pcm_f32le', '-ar', '48000', '-t', fmt(total), '-f', 'f32le', out]);
}
const f32 = (file) => { const b = fs.readFileSync(file); return new Float32Array(b.buffer, b.byteOffset, b.length >> 2); };

test('mixAudio：和 HyperFrames 那套 ffmpeg 濾鏡混出來的逐點相同（切段底片的淡入淡出、單聲道音效、音量、播到檔尾、超過片長的尾巴裁掉）；成品是 AAC 48 kHz 雙聲道', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audiomix-'));
  try {
    const dir = sources(root);
    const tracks = A.mixTracks(TAGS);
    assert.equal(tracks.length, 6);
    const out = path.join(root, 'audio.m4a'), pcm = path.join(root, 'mine.f32'), ref = path.join(root, 'ref.f32');
    const r = await A.mixAudio({ tracks, dur: TOTAL, baseDir: dir, tmp: root, out, run: runner, pcm });
    assert.equal(r.ok, true, r.why);
    assert.equal(r.frames, Math.round(TOTAL * 48000));
    reference(dir, tracks, TOTAL, ref);
    const x = f32(ref), y = f32(pcm);
    assert.equal(y.length, Math.round(TOTAL * 48000) * 2);
    assert.equal(x.length, y.length, '樣本數一樣');
    let diff = 0, max = 0, loud = 0;
    for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); if (d > 0) diff++; if (d > max) max = d; if (Math.abs(y[i]) > 0.05) loud++; }
    assert.equal(diff, 0, `有 ${diff} 個樣本不一樣，最大差 ${max}`);
    assert.ok(loud > 48000, '不是一片靜音');
    const pr = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels:format=duration', '-of', 'csv=p=0', out], { encoding: 'utf8' });
    const [codec, rate, ch, d] = pr.stdout.trim().split(/[\s,]+/);
    assert.deepEqual([codec, rate, ch], ['aac', '48000', '2']);
    assert.ok(Math.abs(Number(d) - TOTAL) < 0.05, `長度 ${d}`);
    assert.equal(fs.existsSync(path.join(root, 'mix')), false, '暫存不留');

    // 找不到檔：不丟例外，回原因
    const bad = await A.mixAudio({ tracks: [...tracks, { ...tracks[2], src: 'assets/sfx/nope.wav' }], dur: TOTAL, baseDir: dir, tmp: root, out: path.join(root, 'x.m4a'), run: runner });
    assert.equal(bad.ok, false);
    assert.match(bad.why, /找不到 assets\/sfx\/nope\.wav/);
    // 取消：往外丟
    await assert.rejects(A.mixAudio({ tracks, dur: TOTAL, baseDir: dir, tmp: root, out: path.join(root, 'y.m4a'), run: runner, check: () => { throw Object.assign(new Error('已取消'), { canceled: true }); } }), /已取消/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('makeAudio：認得的寫法直接混、不叫 HyperFrames；素材讀不到或指定 AUTO_EDIT_AUDIO_MIX=hf 才退回 render', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audiomix-make-'));
  const was = process.env.AUTO_EDIT_AUDIO_MIX;
  try {
    delete process.env.AUTO_EDIT_AUDIO_MIX;
    const dir = sources(root);
    fs.mkdirSync(path.join(dir, 'compositions'), { recursive: true });
    const html = (extra = '') => `<!doctype html><html><head><meta charset="UTF-8"></head><body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${TOTAL}" data-width="320" data-height="180">
<div id="footage">
${TAGS.slice(0, 2).map((t) => `${t}</video>`).join('\n')}
</div>
${TAGS.slice(2).join('\n')}${extra}
</div>
<script>(function(){const tl = gsap.timeline({ paused: true });tl.set({}, {}, ${TOTAL});window.__timelines = { main: tl };})();</script>
</body></html>`;
    const calls = [];
    const render = async (args) => {
      calls.push(args.join(' '));
      ff(['-f', 'lavfi', '-i', 'color=black:size=16x16:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', String(TOTAL), '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', args[args.indexOf('--output') + 1]]);
      return { code: 0, stdout: '', stderr: '' };
    };
    const said = [];
    const base = { hfDir: dir, tmp: root, run: runner, render, say: (s) => said.push(s) };

    let plan = I.audioOnlyHtml(html());
    assert.equal(plan.mix.length, 6, '底片兩段＋四軌聲音');
    assert.equal(plan.dur, TOTAL);
    let r = await I.makeAudio({ ...base, audioPlan: plan, out: path.join(root, 'a1.m4a') });
    assert.deepEqual([r.ok, r.direct], [true, true]);
    assert.equal(calls.length, 0, '沒有叫 HyperFrames');
    assert.ok(fs.statSync(path.join(root, 'a1.m4a')).size > 1000);

    // 素材讀不到 → 說一聲、退回 render
    plan = I.audioOnlyHtml(html('\n<audio id="sfx9" src="assets/sfx/nope.wav" data-start="1" data-track-index="30" data-volume="0.5"></audio>'));
    r = await I.makeAudio({ ...base, audioPlan: plan, out: path.join(root, 'a2.m4a') });
    assert.deepEqual([r.ok, r.direct], [true, false]);
    assert.equal(calls.length, 1);
    assert.match(said.join('\n'), /直接混聲音沒成功（找不到 assets\/sfx\/nope\.wav），改用 HyperFrames 混/);
    assert.equal(fs.existsSync(path.join(dir, I.AUDIO_COMP)), false, '暫時的聲音合成不留');

    // 不認得的屬性（loop）→ mix 是 null → 直接走 render
    plan = I.audioOnlyHtml(html('\n<audio id="sfx9" src="assets/sfx/ding.wav" data-start="1" data-track-index="30" loop></audio>'));
    assert.equal(plan.mix, null);
    r = await I.makeAudio({ ...base, audioPlan: plan, out: path.join(root, 'a3.m4a') });
    assert.deepEqual([r.ok, r.direct, calls.length], [true, false, 2]);

    // 指定走 HyperFrames
    process.env.AUTO_EDIT_AUDIO_MIX = 'hf';
    r = await I.makeAudio({ ...base, audioPlan: I.audioOnlyHtml(html()), out: path.join(root, 'a4.m4a') });
    assert.deepEqual([r.ok, r.direct, calls.length], [true, false, 3]);
  } finally {
    if (was === undefined) delete process.env.AUTO_EDIT_AUDIO_MIX; else process.env.AUTO_EDIT_AUDIO_MIX = was;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 參考答案（超過 96 軌）：HyperFrames 的 sumInSlices——每 96 軌各自混成一條和片子一樣長的 float32，再一條一條疊到前面的總和上
function referenceSliced(dir, tracks, total, out) {
  const tmp = path.join(path.dirname(out), 'ref-slices');
  fs.mkdirSync(tmp, { recursive: true });
  let running = null;
  for (let at = 0; at < tracks.length; at += 96) {
    const slice = path.join(tmp, `slice${at}.f32`);
    reference(dir, tracks.slice(at, at + 96), total, slice);
    if (!running) { running = slice; continue; }
    const next = path.join(tmp, `sum${at}.f32`), raw = (f) => ['-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', f];
    ff([...raw(running), ...raw(slice), '-filter_complex', `[0:a][1:a]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[m];[m]apad,asetpts=N/SR/TB,atrim=0:${fmt(total)}[out]`, '-map', '[out]', '-acodec', 'pcm_f32le', '-ar', '48000', '-t', fmt(total), '-f', 'f32le', next]);
    running = next;
  }
  fs.copyFileSync(running, out);
}

test('mixAudio 超過 96 軌：相加的順序照 HyperFrames 分批（每 96 軌各自加總再疊上去），和它的做法逐點相同', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audiomix-many-'));
  try {
    const dir = sources(root);
    // 底片兩段＋230 顆互相重疊的音效（每 0.03 秒一顆、音量各不同）＋底樂排最後（落在第三批）
    const sfx = Array.from({ length: 230 }, (_, i) => `<audio id="s${i}" src="assets/sfx/ding.wav" data-start="${(0.2 + i * 0.03).toFixed(3)}" data-track-index="${10 + i}" data-volume="${(0.11 + (i % 17) * 0.013).toFixed(3)}"></audio>`);
    const tracks = A.mixTracks([...TAGS.slice(0, 2), ...sfx, TAGS[5]]);
    assert.equal(tracks.length, 233);
    const pcm = path.join(root, 'mine.f32'), ref = path.join(root, 'ref.f32'), flat = path.join(root, 'flat.f32');
    const r = await A.mixAudio({ tracks, dur: TOTAL, baseDir: dir, tmp: root, out: path.join(root, 'a.m4a'), run: runner, pcm });
    assert.equal(r.ok, true, r.why);
    referenceSliced(dir, tracks, TOTAL, ref);
    const x = f32(ref), y = f32(pcm);
    assert.equal(x.length, y.length);
    let diff = 0, max = 0;
    for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); if (d > 0) { diff++; if (d > max) max = d; } }
    assert.equal(diff, 0, `有 ${diff} 個樣本和分批加總的參考答案不一樣，最大差 ${max}`);
    // 對照：不分批、一次全部相加（96 軌以內的做法）在這裡會有末位的差別——所以順序一定要照分批的
    reference(dir, tracks, TOTAL, flat);
    const z = f32(flat);
    let other = 0;
    for (let i = 0; i < x.length; i++) if (x[i] !== z[i]) other++;
    assert.ok(other > 0, '這組測試資料要分得出兩種順序');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
