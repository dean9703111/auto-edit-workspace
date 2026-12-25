// 092 長片分段輸出（lib/incremental.mjs 的 planChunks、concatParts、renderChunked）與片長捨去到整格（lib/time.mjs floorFrame）。
// renderChunked 用假的 render（ffmpeg 直接產生那段的片段）測流程：分段、失敗再試、做好的段留著下次接著做、指紋換了清掉舊段、接起來的總格數。
// 走 deliver.mjs 的實跑在最後（真的 render，分段的成品和整支一次 render 比 PSNR、聲音逐位元相同）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TOOLS, imp, hasChrome, fixture } from './helpers.mjs';

const I = await imp('lib/incremental.mjs');
process.env.AUTO_EDIT_AUDIO_MIX = 'hf';   // 這一支測的是 HyperFrames 那條路怎麼排（假的 render 產生聲音）；聲音直接混（094）在 audiomix.test.mjs
const T = await imp('lib/time.mjs');

const ffmpegOk = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffSkip = ffmpegOk ? false : '要 ffmpeg';

test('floorFrame：捨去到整格再捨去到毫秒，Math.ceil(片長 × 30) 正好是底片的格數（EP2：92498 格不會變 92499）', () => {
  assert.equal(T.floorFrame(92498 / 30), 3083.266);
  assert.equal(Math.ceil(T.floorFrame(92498 / 30) * 30), 92498);
  assert.equal(T.floorFrame(3083.267), 3083.266, '已經四捨五入過的也拉回來');
  let bad = 0;
  for (let n = 1; n < 120000; n++) {
    const a = T.floorFrame(n / 30);
    if (Math.ceil(a * 30) !== n || Math.round(a * 30) !== n || T.floorFrame(a) !== a || a > n / 30 + 1e-9) bad++;   // 1e-9：浮點數誤差（21/30 存成 0.69999…）
  }
  assert.equal(bad, 0, '每個格數都對得上、算兩次不會少一格、不會超過真正的長度');
  assert.equal(T.floorFrame(12.5), 12.5);
  assert.equal(T.floorFrame(8.3), 8.299, '8.3 × 30 在浮點數是 249.00000000000003，ceil 會多一格：少 1 毫秒');
  assert.equal(T.floorFrame(10.049), 10.033, '不到一格的捨去');
});

test('planChunks：每段一樣長、落在整秒，最後一段到片尾；太短的尾巴併進前一段', () => {
  const c = I.planChunks(3083.266);
  assert.equal(c.length, 26);
  assert.deepEqual(c[0], [0, 120]);
  assert.deepEqual(c.at(-1), [3000, 3083.266]);
  assert.deepEqual(I.planChunks(250), [[0, 120], [120, 250]], '尾巴 10 秒併進前一段');
  assert.deepEqual(I.planChunks(100), [[0, 100]]);
  assert.deepEqual(I.planChunks(20, { chunkSec: 8 }), [[0, 8], [8, 16], [16, 20]], '段長短時尾巴門檻是段長的四分之一');
  assert.deepEqual(I.planChunks(17, { chunkSec: 8 }), [[0, 8], [8, 17]]);
  for (const [a, b] of c) assert.ok(b - a <= I.MAX_WINDOW_SEC + I.CHUNK_TAIL_MERGE, '每段都在時間窗專案的上限內');
});

// ---------- 真的 ffmpeg ----------

// 和 HyperFrames 的片段一樣：沒有 B 格、固定關鍵影格；seed 不同畫面不同
function encode(dst, seconds, seed, { audio = true, extra = [] } = {}) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=30,hue=h=${seed}`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000'] : []), '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac'] : []), '-movflags', '+faststart', ...extra, dst], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
const runner = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); return Promise.resolve({ code: r.status, stdout: r.stdout, stderr: r.stderr }); };
const frameMd5 = (f, map = '0:v:0') => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', map, '-f', 'framemd5', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
const audioMd5 = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:a:0', '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).stdout.trim();

test('concatParts：幾段接成一支，畫面逐格就是那幾段，聲音用整條的；總格數不對、設定不同都丟例外', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-chunk-concat-'));
  try {
    const p = [0, 1, 2].map((i) => path.join(root, `p${i}.mp4`));
    encode(p[0], 2, 0);
    encode(p[1], 2, 90);
    encode(p[2], 1.5, 180);
    const audio = path.join(root, 'a.mp4'), dest = path.join(root, 'dest.mp4');
    encode(audio, 5.5, 0, { extra: ['-af', 'volume=0.5'] });
    await I.concatParts({ parts: p, audio, dest, run: runner, fps: 30, tmp: root, frames: 165 });
    const v = frameMd5(dest);
    assert.deepEqual(v, [...frameMd5(p[0]), ...frameMd5(p[1]), ...frameMd5(p[2])]);
    assert.equal(audioMd5(dest), audioMd5(audio));
    await assert.rejects(I.concatParts({ parts: p, audio, dest: path.join(root, 'd2.mp4'), run: runner, fps: 30, tmp: root, frames: 166 }), /總格數不對/);
    const bad = path.join(root, 'bad.mp4');
    encode(bad, 2, 0, { extra: ['-s', '160x90'] });
    await assert.rejects(I.concatParts({ parts: [p[0], bad], audio, dest: path.join(root, 'd3.mp4'), run: runner, fps: 30, tmp: root }), /SPS/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 假的時間窗專案：一支底片＋音效（audioOnlyHtml 做得出來）
function fakeProject(root, film) {
  const hfDir = path.join(root, 'hf');
  for (const d of ['compositions', 'kit', 'assets']) fs.mkdirSync(path.join(hfDir, d), { recursive: true });
  fs.copyFileSync(fixture(`chunk-rough-${film}s.mp4`, (f) => encode(f, film, 30)), path.join(hfDir, 'assets', 'rough.mp4'));
  fs.writeFileSync(path.join(hfDir, 'index.html'), `<!doctype html><html><head><meta charset="UTF-8"></head>
<body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${film}" data-width="320" data-height="180">
<div id="footage"><video id="v0" src="assets/rough.mp4" data-start="0" data-duration="${film}" data-track-index="0" data-has-audio="true" playsinline></video></div>
<div id="el-s1" data-composition-id="s1" data-composition-src="compositions/s1.html" data-start="3" data-duration="4" data-track-index="3"></div>
<audio id="sfx0" src="assets/sfx/a.wav" data-start="5" data-track-index="20" data-volume="0.5"></audio>
</div>
<script>
(function(){
const tl = gsap.timeline({ paused: true });
tl.fromTo('#el-s1', { opacity: 0 }, { opacity: 1, duration: 0.3 }, 3);
tl.set({}, {}, ${film});
window.__timelines['main'] = tl;
})();
</script>
</body></html>
`);
  return hfDir;
}

// 假的 render：照 --start/--end 產生那段（每段畫面不同）；-c inc-audio 產生整條聲音。failAt：第幾段（從 1 算）要失敗幾次
function fakeRender({ failAt = {}, film, tooBig = () => false, failIf = () => false } = {}) {
  const calls = [], spans = [];
  const render = async (args, o) => {
    const v = (k) => args[args.indexOf(k) + 1];
    const out = v('--output');
    if (args.includes('-c')) { encode(out, film, 0, { extra: ['-af', 'volume=0.7'] }); calls.push('audio'); return { code: 0, stdout: '', stderr: '' }; }
    const a = Number(v('--start')), b = Number(v('--end'));
    const n = Math.round(a / 8) + 1;
    calls.push(n);
    spans.push([a, b]);
    if (tooBig(a, b)) return { code: 1, stdout: '', stderr: '@hf-diagnostic {"code":"RENDER_FAILED"}\n   [plan] planDir size 3.30 GiB exceeds the configured ceiling 2.00 GiB (PLAN_TOO_LARGE).' };
    assert.ok(fs.existsSync(path.join(o.cwd, 'index.html')), '時間窗專案有 index.html');
    if (failIf(a, b) || failAt[n] > 0) { if (failAt[n] > 0) failAt[n]--; return { code: 1, stdout: '', stderr: `Error: capture_disk stalled（第 ${n} 段故意失敗）` }; }
    o.onPercent?.(50);
    encode(out, b - a, n * 40, { audio: false });
    return { code: 0, stdout: '', stderr: '' };
  };
  return { render, calls, spans };
}

test('renderChunked：分段、同一段失敗自動再試一次；再失敗就停、做好的段留著，下次只做還沒好的；指紋換了舊段清掉', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-chunk-render-'));
  try {
    const film = 20;
    const hfDir = fakeProject(root, film), cacheDir = path.join(root, 'parts'), dest = path.join(root, 'final.mp4');
    const base = { hfDir, dest, run: runner, cacheDir, chunkSec: 8, fps: 30, parallel: 1 };
    const said = [];
    const pct = [];

    // 第 2 段失敗兩次：自動再試一次還是失敗 → 停，第 1 段留著
    let f = fakeRender({ film, failAt: { 2: 2 } });
    let r = await I.renderChunked({ ...base, key: 'k1', render: f.render, say: (s) => said.push(s), onPercent: (p) => pct.push(p) });
    assert.match(r.failed, /第 2 段（8–16 秒）render 失敗：.*stalled/);
    assert.equal(r.done, 1);
    assert.equal(r.total, 3);
    assert.deepEqual(f.calls, [1, 2, 2]);
    assert.equal(fs.existsSync(dest), false);
    assert.match(said[0], /3 段/);
    assert.ok(pct.every((p, i) => i === 0 || p >= pct[i - 1]), '進度只往上走');

    // 再跑一次：第 1 段直接用，只做 2、3 段和聲音
    f = fakeRender({ film });
    said.length = 0;
    r = await I.renderChunked({ ...base, key: 'k1', render: f.render, say: (s) => said.push(s) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.reused, 1);
    assert.deepEqual(f.calls, [2, 3, 'audio']);
    assert.match(said[0], /上次做好的 1 段直接用/);
    const v = frameMd5(dest);
    assert.equal(v.length, film * 30);
    assert.equal(fs.existsSync(path.join(cacheDir, 'k1')), false, '接好了段落就清掉');
    assert.ok(!fs.readdirSync(hfDir).length || !fs.existsSync(path.join(hfDir, I.AUDIO_COMP)), '暫時的聲音合成不留');

    // 指紋不同：上一次的段落不能用、會被清掉
    f = fakeRender({ film, failAt: { 3: 2 } });
    r = await I.renderChunked({ ...base, key: 'k2', render: f.render });
    assert.ok(r.failed);
    assert.ok(fs.existsSync(path.join(cacheDir, 'k2')));
    f = fakeRender({ film });
    r = await I.renderChunked({ ...base, key: 'k3', render: f.render });
    assert.equal(r.ok, true);
    assert.deepEqual(f.calls, [1, 2, 3, 'audio'], '換了指紋全部重做');
    assert.deepEqual(fs.readdirSync(cacheDir), [], 'k2 的舊段清掉了');

    // 段落檔被動過（大小不同）：那一段重做
    f = fakeRender({ film, failAt: { 3: 2 } });
    r = await I.renderChunked({ ...base, key: 'k4', render: f.render });
    fs.appendFileSync(path.join(cacheDir, 'k4', 'part-000000000.mp4'), 'x');
    f = fakeRender({ film });
    r = await I.renderChunked({ ...base, key: 'k4', render: f.render });
    assert.equal(r.ok, true);
    assert.deepEqual(f.calls, [1, 3, 'audio']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('renderChunked：一段的影片太多（PLAN_TOO_LARGE）就切成兩半、記在 manifest，再跑一次照切過的接著做', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-chunk-split-'));
  try {
    const film = 20;
    const hfDir = fakeProject(root, film), cacheDir = path.join(root, 'parts'), dest = path.join(root, 'final.mp4');
    const base = { hfDir, dest, run: runner, cacheDir, chunkSec: 8, fps: 30, key: 'k', parallel: 1 };
    const said = [];
    // 8–16 秒太大（切一次就好），最後一段失敗兩次 → 停
    let f = fakeRender({ film, tooBig: (a, b) => a === 8 && b === 16, failIf: (a) => a === 16 });
    let r = await I.renderChunked({ ...base, render: f.render, say: (s) => said.push(s) });
    assert.deepEqual(f.spans, [[0, 8], [8, 16], [8, 12], [12, 16], [16, 20], [16, 20]]);
    assert.ok(said.some((s) => /第 2 段（8–16 秒）的影片太多.*切成兩段：8–12、12–16 秒/.test(s)), said.join(' / '));
    assert.equal(r.done, 3);
    assert.equal(r.total, 4);
    assert.match(r.failed, /第 4 段（16–20 秒）render 失敗：Error: capture_disk stalled/);
    // 再跑一次：照切過的版面，前 3 段直接用
    f = fakeRender({ film });
    said.length = 0;
    r = await I.renderChunked({ ...base, render: f.render, say: (s) => said.push(s) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.chunks, 4);
    assert.equal(r.reused, 3);
    assert.match(said[0], /分段輸出：4 段.*上次做好的 3 段直接用/);
    assert.deepEqual(f.spans, [[16, 20]]);
    assert.equal(frameMd5(dest).length, film * 30);
    // 錯誤訊息不拿 @hf-diagnostic 那一行，拿真正的原因；切到太短就不再切
    f = fakeRender({ film, tooBig: () => true });
    r = await I.renderChunked({ ...base, key: 'k2', render: f.render });
    assert.match(r.failed, /PLAN_TOO_LARGE/);
    assert.ok(f.spans.every(([a, b]) => b - a >= 4), JSON.stringify(f.spans));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('renderChunked：聲音不能單獨做（錄影帶聲音）→ { full }，不 render；底片調音量照樣分段（095）；取消丟 canceled', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-chunk-full-'));
  try {
    const film = 20;
    const hfDir = fakeProject(root, film);
    const idx = path.join(hfDir, 'index.html');
    const html = fs.readFileSync(idx, 'utf8');
    fs.writeFileSync(idx, html.replace('</video></div>', '</video></div><video id="rec" src="assets/media/rec.mp4" data-start="9" data-duration="2" data-track-index="5" data-has-audio="true" playsinline></video>'));
    let f = fakeRender({ film });
    let r = await I.renderChunked({ hfDir, dest: path.join(root, 'x.mp4'), run: runner, cacheDir: path.join(root, 'parts'), key: 'k', chunkSec: 8, render: f.render });
    assert.match(r.full, /聲音不能單獨做/);
    assert.deepEqual(f.calls, []);
    // 底片調了音量（補錄台的音量對齊）：照樣分段。以前這裡也回 full，長片退回整支一次 render（EP2 跑了 4 小時 52 分後卡在最後一格）
    fs.writeFileSync(idx, html.replace('<video id="v0" ', '<video id="v0" data-volume="0.8" '));
    f = fakeRender({ film });
    r = await I.renderChunked({ hfDir, dest: path.join(root, 'x.mp4'), run: runner, cacheDir: path.join(root, 'parts'), key: 'k', chunkSec: 8, render: f.render, parallel: 1 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(f.spans.length, 3);
    fs.writeFileSync(idx, html);
    await assert.rejects(I.renderChunked({ hfDir, dest: path.join(root, 'x.mp4'), run: runner, cacheDir: path.join(root, 'parts'), key: 'k', chunkSec: 8, render: f.render, isCanceled: () => true }), (e) => e.canceled === true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---------- 實跑：走 deliver.mjs ----------

const chrome = await hasChrome();
const realSkip = !ffmpegOk || !chrome ? '要 ffmpeg 和 HyperFrames 的 Chrome' : false;
const DELIVER = path.join(TOOLS, 'deliver.mjs');
const STOP_LOG = ['# 製作進度', '', '## 停點紀錄', '', '| 時間 | 停點 | 狀態 | 使用者原話 | 寫回哪裡 |', '|---|---|---|---|---|', '| 2026-12-01 10:00 | ④ 完成影片預覽 | 待回覆 | — | — |', '', '## 回饋輪', ''].join('\n');

function realProject({ film = 20 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-chunk-real-'));
  const project = path.join(root, 'projects', 'demo'), work = path.join(project, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  // 片長不是整格的毫秒數（20.5 秒＝615 格；四捨五入的舊寫法會多一格）
  const src = fixture(`chunk-real-640x360-${film}s.mp4`, (f) => { const ff = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', String(film), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-keyint_min', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f], { encoding: 'utf8' }); assert.equal(ff.status, 0, ff.stderr); });
  fs.copyFileSync(src, path.join(work, 'rough.mp4'));
  const stamp = (t) => `00:00:${String(Math.floor(t)).padStart(2, '0')},${String(Math.round((t % 1) * 1000)).padStart(3, '0')}`;
  const n = Math.floor((film - 1) / 3);
  fs.writeFileSync(path.join(work, 'rough.srt'), Array.from({ length: n }, (_, i) => `${i + 1}\n${stamp(1 + i * 3)} --> ${stamp(3.5 + i * 3)}\n第${i + 1}句字幕\n`).join('\n'));
  const scenes = [
    { id: 's01', scene: 'concept', from: 2, to: 6, slots: { text: '**第一段**：跨過第一個接縫' }, sfx: 'click' },
    { id: 's02', scene: 'concept', from: 13, to: 18, slots: { text: '**第二段**：跨過第二個接縫' } },
  ];
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify({ version: 1, speakerBox: [700, 200, 1220, 1000], look: { color: 0, slim: 0 }, check: { textSync: false }, scenes }));
  fs.writeFileSync(path.join(work, '製作進度.md'), STOP_LOG);
  return { root, project, work, out, final: path.join(project, 'output', 'final.mp4') };
}
const cli = (R, args = [], env = {}) => spawnSync(process.execPath, [DELIVER, '--project', R.project, ...args], { cwd: R.root, encoding: 'utf8', timeout: 540000, env: { ...process.env, PRODUCER_MAX_WORKERS: '2', ...env } });
const ok = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);
const psnr = (a, b) => { const r = spawnSync('ffmpeg', ['-v', 'info', '-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' }); const m = /average:([\d.]+|inf)/.exec(r.stderr); return m ? (m[1] === 'inf' ? Infinity : Number(m[1])) : NaN; };

test('實跑（real-deliver）：分段輸出接起來的總格數、聲音和整支一次 render 一樣，畫面 PSNR ≥ 40 dB；片長不是整格也不會卡在最後一格', { skip: realSkip, timeout: 1500000 }, () => {
  const R = realProject({ film: 20.5 });
  try {
    let r = cli(R, [], { AUTO_EDIT_CHUNK_SEC: '8', AUTO_EDIT_CHUNK_MIN_FILM: '0', AUTO_EDIT_BLOCKS: 'off' });   // 095 之後長片預設走區塊（blocks.test.mjs）；這裡測關掉時的 092 分段
    ok(r);
    assert.match(r.stdout, /分段輸出：3 段/);
    assert.match(r.stdout, /✓ 完成影片/);
    const chunked = path.join(R.root, 'chunked.mp4');
    fs.copyFileSync(R.final, chunked);
    const v = frameMd5(chunked);
    assert.equal(v.length, 645, '20.5 秒＋結尾漸隱多的 1 秒（118）＝645 格，不多不少');
    assert.deepEqual(fs.readdirSync(path.join(R.work, 'render-parts')), [], '接好了段落就清掉');

    r = cli(R, ['--force'], { AUTO_EDIT_CHUNK_SEC: '0' });
    ok(r);
    assert.doesNotMatch(r.stdout, /分段輸出/);
    assert.equal(frameMd5(R.final).length, 645);
    assert.equal(audioMd5(R.final), audioMd5(chunked), '聲音逐位元相同');
    const db = psnr(R.final, chunked);
    assert.ok(db >= 40, `分段和整支的畫面 PSNR ${db} dB`);
  } finally { fs.rmSync(R.root, { recursive: true, force: true }); }
});

// ---------- 剪映主軌分段（compSource、compWindow）----------

const CAPCUT_MAIN = `<!doctype html><html><head>
  <script src="../kit/gsap.min.js"></script><link rel="stylesheet" href="../kit/fonts.css">
  <style>.sc-surface-fs { background-image: url("../assets/bg-fs.jpg"); }</style>
</head><body>
<div id="capcut-root" data-composition-id="capcut-main" data-start="0" data-duration="3083.266" data-width="1920" data-height="1080" data-fps="30">
  <div id="footage">
    <video id="rough" src="../assets/rough.mp4" data-start="0" data-duration="3083.266" data-media-start="0"
           data-track-index="0" data-has-audio="true" playsinline></video>
  </div>
  <div class="pip"><video id="pip" src="../assets/rough.mp4" data-start="100" data-duration="20" data-media-start="100" data-track-index="1" muted playsinline></video></div>
  <audio id="bgm-bed" src="../assets/bed.wav" data-start="0" data-duration="3083.266" data-track-index="2" data-volume="1"></audio>
</div>
<script>(function(){const tl = gsap.timeline({ paused: true }); tl.set({}, {}, 3083.266); window.__timelines['capcut-main'] = tl;})();</script>
</body></html>`;

test('compSource／compWindow：剪映主軌搬到根目錄、聲音拿掉另外做、底片只留時間窗；底片聲音有調整就不分段', () => {
  const s = I.compSource(CAPCUT_MAIN);
  assert.equal(s.full, undefined);
  assert.equal(s.film, 3083.266);
  assert.equal(s.audio.frames, 46249, '3083.266 秒＝92498 格 → 聲音合成用 15 fps');
  assert.match(s.audio.html, /<audio id="rough" src="\.\.\/assets\/rough\.mp4" data-start="0" data-duration="3083\.266"/);
  assert.doesNotMatch(s.audio.html, /data-media-start/);
  assert.match(s.audio.html, /<audio id="bgm-bed" src="\.\.\/assets\/bed\.wav"/);

  const w = I.compWindow(CAPCUT_MAIN, 2880, 3000);
  assert.doesNotMatch(w, /\.\.\//, '路徑都搬到根目錄');
  assert.match(w, /src="kit\/gsap\.min\.js"/);
  assert.match(w, /url\("assets\/bg-fs\.jpg"\)/);
  assert.doesNotMatch(w, /<audio/);
  assert.doesNotMatch(w, /data-has-audio/);
  assert.doesNotMatch(w, /id="pip"/, '時間窗外的子母畫面拿掉');
  assert.deepEqual(I.roughSpan(w), [2879, 3001]);
  const w2 = I.compWindow(CAPCUT_MAIN, 2880, 3000, { offset: 2876.5 });
  assert.match(w2, /id="rough" src="assets\/rough\.mp4" data-start="2879" data-duration="122" data-media-start="2\.5"/);
  assert.match(I.compWindow(CAPCUT_MAIN, 90, 210), /id="pip"[^>]*data-start="100" data-duration="20" data-media-start="100"/);

  assert.ok(I.compSource(CAPCUT_MAIN.replace('data-has-audio="true"', 'data-has-audio="true" data-volume="0.8"')).full);
  assert.ok(I.compSource(CAPCUT_MAIN.replace('src="../assets/rough.mp4" data-start="100"', 'src="../assets/media/a.mp4" data-start="100"')).full);
  assert.ok(I.compSource(CAPCUT_MAIN.replace('id="pip" src="../assets/rough.mp4" data-start="100" data-duration="20" data-media-start="100" data-track-index="1" muted', 'id="pip" src="../assets/rough.mp4" data-start="100" data-duration="20" data-media-start="100" data-track-index="1" data-has-audio="true"')).full, '兩支帶聲音的底片');
});

const CAPCUT = path.join(TOOLS, 'capcut.mjs');
const capcutCli = (R, args = [], env = {}) => {
  let r;
  for (let i = 0; i < 20; i++) {
    r = spawnSync(process.execPath, [CAPCUT, '--project', R.project, ...args], { cwd: R.root, encoding: 'utf8', timeout: 600000, env: { ...process.env, PRODUCER_MAX_WORKERS: '2', ...env } });
    if (r.status !== 75) break;
  }
  return r;
};

test('實跑（capcut-main）：剪映主軌分段輸出和整支一次 render 的總格數、聲音一樣，畫面 PSNR ≥ 40 dB', { skip: realSkip, timeout: 2400000 }, () => {
  const R = realProject({ film: 20.5 });
  try {
    const main = path.join(R.project, 'output', 'capcut', '主軌.mp4');
    let r = capcutCli(R, [], { AUTO_EDIT_CHUNK_SEC: '8', AUTO_EDIT_CHUNK_MIN_FILM: '0' });
    const log = () => { try { return fs.readFileSync(path.join(R.project, 'output', 'capcut', 'capcut.log'), 'utf8'); } catch { return ''; } };
    assert.equal(r.status, 0, r.stdout + r.stderr + log());
    assert.match(log(), /分段輸出：3 段/);
    assert.match(log(), /3 段接好/);
    const chunked = path.join(R.root, 'chunked-main.mp4');
    fs.copyFileSync(main, chunked);
    assert.equal(frameMd5(chunked).length, 615, '20.5 秒＝615 格');
    assert.deepEqual(fs.readdirSync(path.join(R.work, 'render-parts-capcut')), [], '接好了段落就清掉');

    r = capcutCli(R, ['--force'], { AUTO_EDIT_CHUNK_SEC: '0' });
    assert.equal(r.status, 0, r.stdout + r.stderr + log());
    assert.doesNotMatch(log(), /分段輸出/);
    assert.equal(frameMd5(main).length, 615);
    assert.equal(audioMd5(main), audioMd5(chunked), '聲音逐位元相同');
    const db = psnr(main, chunked);
    assert.ok(db >= 40, `分段和整支的畫面 PSNR ${db} dB`);
  } finally { fs.rmSync(R.root, { recursive: true, force: true }); }
});

// ---------- 剪輯台分章預覽（previewWindows、previewIndex）----------

function longIndex({ film, chapters = [], segs = [] }) {
  const el = (id, src, s, d) => `<div id="${id}" data-composition-id="${id}" data-composition-src="${src}" data-start="${s}" data-duration="${d}" data-track-index="3"></div>`;
  return `<!doctype html><html><head><meta charset="UTF-8"></head>
<body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${film}" data-width="1920" data-height="1080">
<div id="footage"><video id="v0" src="assets/rough.mp4" data-start="0" data-duration="${film}" data-track-index="0" data-has-audio="true" data-volume="1.2" playsinline></video></div>
${chapters.map((s, i) => el(`el-c${i}`, `compositions/c${i}-chapter.html`, s, 3)).join('\n')}
${segs.map((s, i) => el(`el-s${i}`, `compositions/s${i}.html`, s, 5)).join('\n')}
<div id="el-captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${film}" data-track-index="9"></div>
<audio id="sfx0" src="assets/sfx/a.wav" data-start="100" data-track-index="20" data-volume="0.5"></audio>
<audio id="sfx1" src="assets/sfx/b.wav" data-start="2000" data-track-index="21" data-volume="0.5"></audio>
</div>
<script>
(function(){
const tl = gsap.timeline({ paused: true });
${segs.map((s, i) => `tl.fromTo('#el-s${i}', { opacity: 0 }, { opacity: 1, duration: 0.3 }, ${s});`).join('\n')}
tl.set({}, {}, ${film});
window.__timelines['main'] = tl;
})();
</script>
</body></html>
`;
}

test('previewWindows：章節卡切開、相鄰的併到不超過 12 分鐘、太長的一章在段落起點切開；短片不分章', () => {
  assert.deepEqual(I.previewWindows(longIndex({ film: 600, chapters: [300] })), [], '15 分鐘以內整支載入');
  const segs = Array.from({ length: 300 }, (_, i) => 10 + i * 10);
  const w = I.previewWindows(longIndex({ film: 3083.266, chapters: [200, 400, 1900], segs }));
  assert.equal(w[0].a, 0);
  assert.equal(w.at(-1).b, 3083.266);
  for (let i = 1; i < w.length; i++) assert.equal(w[i].a, w[i - 1].b, '接起來蓋滿整支');
  for (const x of w) assert.ok(x.b - x.a <= 720 + 1e-6, `每章不超過 12 分鐘：${x.a}–${x.b}`);
  assert.deepEqual(w.slice(0, 1), [{ a: 0, b: 400 }], '0–200、200–400 併成一章');
  assert.ok(w.some((x) => x.a === 1900), '章節卡的起點是切點');
  assert.ok(w.filter((x) => x.a > 400 && x.a < 1900).every((x) => segs.includes(x.a)), '太長的一章切在段落起點');
});

test('previewIndex：只留這一章的段落與音效（前後多 2 秒），影片不靜音、音量照舊；片長不變', () => {
  const segs = [100, 500, 1000, 2000];
  const html = longIndex({ film: 3000, chapters: [900], segs });
  const out = I.previewIndex(html, 900, 1500);
  assert.match(out, /id="el-s2"/);
  assert.doesNotMatch(out, /id="el-s0"|id="el-s1"|id="el-s3"/);
  assert.doesNotMatch(out, /tl\.fromTo\('#el-s1'/, '窗外段落的動畫也拿掉');
  assert.match(out, /id="el-captions"/, '字幕留著');
  assert.doesNotMatch(out, /id="sfx0"|id="sfx1"/, '窗外的音效拿掉');
  assert.match(I.previewIndex(html, 0, 900), /id="sfx0"/, '窗內的音效留著');
  assert.match(out, /data-has-audio="true"/, '人聲不靜音');
  assert.match(out, /data-volume="1.2"/);
  assert.equal(I.parseIndex(out).rootDur, 3000, '時間基準、片長不變');
  // render 的時間窗照舊：音效全部拿掉、影片靜音
  const r = I.pruneIndex(html, 900, 1500).html;
  assert.doesNotMatch(r, /<audio/);
  assert.match(r, / muted/);
});

test('renderChunked（094）：同時跑好幾段——每段自己的資料夾和暫存、不排隊、聲音一起跑；成品和一段一段跑逐格相同；有一段失敗，其他做好的照樣留著', { skip: ffSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-chunk-par-'));
  try {
    const film = 40;
    const hfDir = fakeProject(root, film), cacheDir = path.join(root, 'parts'), dest = path.join(root, 'final.mp4');
    const base = { hfDir, dest, run: runner, cacheDir, chunkSec: 8, fps: 30 };
    const watch = (f) => {
      const w = { live: 0, peak: 0, envs: [], cwds: [] };
      w.render = async (args, o) => {
        w.live++; w.peak = Math.max(w.peak, w.live); w.envs.push(o.env || {}); w.cwds.push(o.cwd);
        await new Promise((r) => setTimeout(r, 60));
        try { return await f.render(args, o); } finally { w.live--; }
      };
      return w;
    };
    const said = [];
    let f = fakeRender({ film }), w = watch(f);
    let r = await I.renderChunked({ ...base, key: 'p', parallel: 3, render: w.render, say: (s) => said.push(s) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(w.peak, 3, '同時最多 3 個');
    assert.match(said[0], /5 段.*同時跑 3 段/);
    assert.ok(w.envs.every((e) => e.HYPERFRAMES_RENDER_LOCK === 'off'), '同時跑：不排 HyperFrames 的隊');
    assert.equal(f.calls[0], 'audio', '聲音排第一個，和畫面一起跑');
    assert.equal(new Set(w.cwds).size, 6, '5 段各自的資料夾＋聲音');
    const tmps = w.envs.map((e) => e.TEMP || e.TMPDIR).filter(Boolean);
    assert.equal(new Set(tmps).size, 5, '每段自己的暫存');
    const v = frameMd5(dest);
    assert.equal(v.length, film * 30);
    // 一段一段跑：不關 HyperFrames 的鎖，成品逐格相同
    const dest2 = path.join(root, 'final2.mp4');
    f = fakeRender({ film }); w = watch(f);
    r = await I.renderChunked({ ...base, dest: dest2, key: 'q', parallel: 1, render: w.render });
    assert.equal(r.ok, true);
    assert.equal(w.peak, 1);
    assert.ok(w.envs.every((e) => e.HYPERFRAMES_RENDER_LOCK === undefined));
    assert.deepEqual(frameMd5(dest2), v);
    // 第 2 段一直失敗：不再開新的段，已經做好的留著；再跑一次只做剩下的
    f = fakeRender({ film, failAt: { 2: 2 } }); w = watch(f);
    r = await I.renderChunked({ ...base, key: 'r', parallel: 3, render: w.render });
    assert.match(r.failed, /第 2 段（8–16 秒）render 失敗/);
    assert.ok(r.done >= 2 && r.done < 5, `做好的留著：${r.done}`);
    f = fakeRender({ film }); w = watch(f);
    r = await I.renderChunked({ ...base, key: 'r', parallel: 3, render: w.render });
    assert.equal(r.ok, true);
    assert.ok(r.reused >= 2);
    assert.deepEqual(frameMd5(dest), v);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('renderParallel（094）：照核心數和記憶體決定同時跑幾個 render；環境變數可以指定', () => {
  const G = 1024 ** 3;
  assert.equal(I.renderParallel({ cpus: 20, totalmem: 64 * G, env: {} }), 3);
  assert.equal(I.renderParallel({ cpus: 12, totalmem: 32 * G, env: {} }), 2);
  assert.equal(I.renderParallel({ cpus: 8, totalmem: 16 * G, env: {} }), 1);
  assert.equal(I.renderParallel({ cpus: 20, totalmem: 16 * G, env: {} }), 1, '記憶體不夠就不同時跑');
  assert.equal(I.renderParallel({ cpus: 4, totalmem: 8 * G, env: {} }), 1);
  assert.equal(I.renderParallel({ cpus: 20, totalmem: 64 * G, env: { AUTO_EDIT_RENDER_PARALLEL: '1' } }), 1);
  assert.equal(I.renderParallel({ cpus: 4, totalmem: 8 * G, env: { AUTO_EDIT_RENDER_PARALLEL: '2' } }), 2);
});

test('renderParallelPlan（095）：還看現在剩多少記憶體——一個 render 約用 10 GB、留 4 GB；少跑的時候講原因', () => {
  const G = 1024 ** 3, big = { cpus: 20, totalmem: 64 * G, env: {} };
  let p = I.renderParallelPlan({ ...big, freemem: 36 * G });
  assert.deepEqual([p.n, p.usual, p.note], [3, 3, ''], '記憶體夠：照平常');
  assert.equal(I.renderParallelPlan({ ...big, freemem: 34 * G }).n, 3);
  p = I.renderParallelPlan({ ...big, freemem: 25 * G });
  assert.deepEqual([p.n, p.usual], [2, 3]);
  assert.match(p.note, /可用的記憶體只有 25 GB.*同時跑 2 個、不是平常的 3 個/);
  assert.equal(I.renderParallelPlan({ ...big, freemem: 20 * G }).n, 1);
  assert.equal(I.renderParallelPlan({ ...big, freemem: 2 * G }).n, 1, '再少也跑一個');
  assert.equal(I.renderParallelPlan({ cpus: 8, totalmem: 16 * G, freemem: 3 * G, env: {} }).note, '', '本來就一個：不用講');
  // 指定了就照指定的；在問另一台機器（給了 totalmem 沒給 freemem）不看這台剩多少
  p = I.renderParallelPlan({ ...big, freemem: 5 * G, env: { AUTO_EDIT_RENDER_PARALLEL: '3' } });
  assert.deepEqual([p.n, p.note], [3, '']);
  assert.equal(I.renderParallelPlan(big).freeGb, null);
  assert.equal(I.renderParallel({ ...big, freemem: 25 * G }), 2, 'renderParallel 是同一個數字');
  // 自己量只在 Windows（macOS 的 os.freemem() 只算完全沒人用的，會低估）
  assert.equal(I.renderParallelPlan({ platform: 'darwin', env: {} }).freeGb, null);
  assert.equal(typeof I.renderParallelPlan({ platform: 'win32', env: {} }).freeGb, 'number');
});
