// 配樂（選用）：曲庫登錄、底樂的鋪法與混音、music.mjs 的指令（要 ffmpeg；不需要 ACE-Step）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TOOLS, imp, needs } from './helpers.mjs';

const M = await imp('lib/music.mjs');
const { probeDuration } = await imp('lib/ff.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-music-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const tone = (file, secs, freq = 220) => {
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=f=${freq}:d=${secs}`, '-af', 'tremolo=f=2:d=0.5', '-ac', '2', '-ar', '48000', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return file;
};

test('bedPlan：鋪滿整支片；有片尾配樂就淡出 2 秒、在它起播前 2 秒淡完（100）；gap 0＝兩首交疊、起播後 3 秒內淡完；music 是 null 或影片太短不鋪', () => {
  assert.deepEqual(M.bedPlan({ music: 'a' }, { outDur: 120 }), { at: 0, dur: 120, fadeIn: 2, fadeOut: 3 });
  assert.deepEqual(M.bedPlan({ music: 'a' }, { outDur: 120, outroAt: 100 }), { at: 0, dur: 98, fadeIn: 2, fadeOut: 2 }, '預設空 2 秒');
  assert.equal(M.bedPlan({ music: 'a' }, { outDur: 120, outroAt: 100, gap: 3.5 }).dur, 96.5);
  assert.deepEqual(M.bedPlan({ music: 'a' }, { outDur: 120, outroAt: 100, gap: 0 }), { at: 0, dur: 103, fadeIn: 2, fadeOut: 3 }, '交疊：100 以前的做法');
  assert.equal(M.bedPlan({ music: 'a' }, { outDur: 120, outroAt: 119, gap: 0 }).dur, 120, '不超過片長');
  assert.equal(M.bedPlan({ music: 'a' }, { outDur: 120, outroAt: 2.5 }), null, '片尾配樂太早起播：底樂太短就不鋪');
  assert.equal(M.bedPlan({ music: null }, { outDur: 120 }), null);
  assert.equal(M.bedPlan(null, { outDur: 120 }), null);
  assert.equal(M.bedPlan({ music: 'a' }, { outDur: 0.5 }), null);
});

test('曲庫：registerTrack 寫登錄檔、已經有的曲名不覆寫、曲名格式不對丟錯；loadMusic 這一集的蓋過工作區同名的，欄位補成片尾配樂能用的', () => {
  const shared = path.join(tmp, 'shared'), project = path.join(tmp, 'proj');
  const d = M.musicDirs({ sharedDir: shared, projectDir: project });
  M.registerTrack(d.shared, 'bed-a', { kind: 'bgm', zh: '工作區的' });
  M.registerTrack(d.shared, 'bed-b', { kind: 'bgm', zh: '只有工作區', credit: 'Music: X' });
  M.registerTrack(d.project, 'bed-a', { kind: 'bgm', zh: '這一集的' });
  assert.throws(() => M.registerTrack(d.shared, 'bed-a', {}), /曲庫已經有「bed-a」/);
  assert.throws(() => M.registerTrack(d.shared, 'Bad Name', {}), /小寫英文開頭/);
  const lib = M.loadMusic({ sharedDir: shared, projectDir: project });
  assert.deepEqual(Object.keys(lib).sort(), ['bed-a', 'bed-b']);
  assert.equal(lib['bed-a'].scope, 'project');
  assert.equal(lib['bed-a'].file, path.join(d.project, 'bed-a.wav'));
  assert.equal(lib['bed-b'].kind, 'bgm');
  assert.equal(lib['bed-b'].targetDb, M.OUTRO_DB);
  assert.equal(lib['bed-b'].credit, 'Music: X');
  assert.deepEqual(Object.keys(M.loadMusic({ sharedDir: shared })), ['bed-a', 'bed-b']);
  assert.deepEqual(M.loadMusic({ sharedDir: path.join(tmp, 'none') }), {});
});

test('normalizeTrack：48 kHz 立體聲、響度調到 −20 LUFS；renderBedClip：比影片短就循環鋪滿、音量照給的 dB、同參數不重做、太短的曲子丟錯', async (t) => {
  if (!(await needs(t, 'ffmpeg'))) return;
  const src = tone(path.join(tmp, 'src.wav'), 30);
  const lib = path.join(tmp, 'lib.wav');
  const n = M.normalizeTrack(src, lib);
  assert.ok(Math.abs(n.lufs - M.LIB_LUFS) <= 0.5, `響度 ${n.lufs}`);
  assert.ok(Math.abs(n.dur - 30) < 0.2);
  const out = path.join(tmp, 'assets');
  const a = M.renderBedClip(lib, out, { dur: 75, gainDb: -14 });
  assert.ok(Math.abs(probeDuration(a.file) - 75) < 0.05, '循環鋪滿 75 秒');
  assert.equal(a.ducked, false);
  const lufs = M.measureLufs(a.file);
  assert.ok(Math.abs(lufs - (M.LIB_LUFS - 14)) <= 1.5, `沒有人聲時整段固定音量：${lufs}`);
  const m1 = fs.statSync(a.file).mtimeMs;
  assert.equal(M.renderBedClip(lib, out, { dur: 75, gainDb: -14 }).file, a.file);
  assert.equal(fs.statSync(a.file).mtimeMs, m1, '同參數不重做');
  // 有人聲（這裡用另一個音當 key）：沒人講話時是 gainDb（＝固定音量那一版），講話時壓低，所以整體比固定音量小、最多小 lift 上下（057 第二輪）
  const key = tone(path.join(tmp, 'key.wav'), 75, 440);
  const b = M.renderBedClip(lib, out, { dur: 75, gainDb: -14, key });
  assert.equal(b.ducked, true);
  assert.notEqual(b.file, a.file);
  const d = M.measureLufs(b.file) - lufs;
  assert.ok(d < -1 && d > -(M.BED.lift + 1.5), `壓低後和固定音量差 ${d.toFixed(1)} dB`);
  const short = tone(path.join(tmp, 'short.wav'), 8);
  assert.throws(() => M.renderBedClip(short, out, { dur: 30, gainDb: -14 }), /當底樂至少要 20 秒/);
});

test('renderBedClip 調大不爆音：曲庫檔 +6 dB（bed.volume 上限）時限幅，輸出的 true peak ≤ −1；沒超過的不動', async (t) => {
  if (!(await needs(t, 'ffmpeg'))) return;
  const { parseLoudnorm } = await imp('lib/audio.mjs');
  const meas = (f) => parseLoudnorm(spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', f, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], { encoding: 'utf8' }).stderr);
  // 尖峰多的曲子：小聲的底音＋每 0.5 秒一下 3 ms 的高音（響度調到 −20 LUFS 之後，尖峰頂到曲庫的上限 −2）
  const raw = path.join(tmp, 'peaky-raw.wav'), lib = path.join(tmp, 'peaky.wav');
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.1*sin(2*PI*220*t)+0.9*sin(2*PI*1000*t)*lt(mod(t,0.5),0.003)':s=48000:d=30", '-ac', '2', raw], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  M.normalizeTrack(raw, lib);
  const src = meas(lib);
  assert.ok(src.tp + 6 > M.BED.tp + 4, `這首加 6 dB 不限幅會超過：曲庫檔 true peak ${src.tp}`);
  const out = path.join(tmp, 'assets-tp');
  for (const gainDb of [0, 6]) {
    const m = meas(M.renderBedClip(lib, out, { dur: 40, gainDb }).file);
    assert.ok(m.tp <= M.BED.tp + 0.05, `+${gainDb} dB：true peak ${m.tp}`);
    if (gainDb === 0) assert.ok(Math.abs(m.tp - src.tp) < 0.3 && Math.abs(m.i - src.i) < 0.5, `0 dB＝原本的音量，不動：${JSON.stringify(m)}（曲庫檔 ${JSON.stringify(src)}）`);
  }
});

test('music.mjs：沒有子指令印說明；list 空曲庫說怎麼放；gen 風格打錯、keep 沒有候選、use 不在曲庫都 ✖ 並說怎麼改', () => {
  const run = (...a) => spawnSync(process.execPath, [path.join(TOOLS, 'music.mjs'), ...a], { encoding: 'utf8' });
  assert.match(run().stdout, /music\.mjs gen/);
  const g = run('gen', '--style', '沒有這種');
  assert.equal(g.status, 1);
  assert.match(g.stdout, /沒有「沒有這種」這個風格 → 可用：輕快科技、溫暖敘事、沉穩專業、活力教學/);
  const k = run('keep', '1', '--name', 'x-y', '--from', path.join(tmp, 'no-candidates'));
  assert.equal(k.status, 1);
  assert.match(k.stdout, /找不到候選/);
  const u = run('use', 'no-such-song-xyz');
  assert.equal(u.status, 1);
  assert.match(u.stdout, /工作區曲庫沒有「no-such-song-xyz」/);
  assert.equal(run('nope').status, 1);
});

// ---------- 094 章節卡那幾秒底樂收掉 ----------

test('chapterFadeOf：沒寫、true＝1.5 秒；0、false＝不收；範圍外或不是數字當沒寫。bedDips：一張卡一段、太近的併起來、超出底樂的裁掉', () => {
  assert.equal(M.BED.chapterFade, 1.5);
  assert.equal(M.chapterFadeOf(undefined), 1.5);
  assert.equal(M.chapterFadeOf({}), 1.5);
  assert.equal(M.chapterFadeOf({ chapterFade: true }), 1.5);
  assert.equal(M.chapterFadeOf({ chapterFade: 0 }), 0);
  assert.equal(M.chapterFadeOf({ chapterFade: false }), 0);
  assert.equal(M.chapterFadeOf({ chapterFade: 0.8 }), 0.8);
  assert.equal(M.chapterFadeOf({ chapterFade: 99 }), 1.5);
  assert.equal(M.chapterFadeOf({ chapterFade: '2' }), 1.5);

  const ch = (start, end) => ({ start, end });
  assert.deepEqual(M.bedDips([ch(30, 33), ch(10, 13)], { fade: 1.5, dur: 100 }), [[10, 13], [30, 33]], '照時間排');
  assert.deepEqual(M.bedDips([ch(10, 13), ch(16.9, 19)], { fade: 1.5, dur: 100 }), [[10, 19]], '中間只有 3.9 秒，放不下淡入＋1 秒＋淡出 → 併成一段');
  assert.deepEqual(M.bedDips([ch(10, 13), ch(17, 19)], { fade: 1.5, dur: 100 }), [[10, 13], [17, 19]], '剛好 4 秒放得下');
  assert.deepEqual(M.bedDips([ch(95, 104), ch(120, 123)], { fade: 1.5, dur: 100 }), [[95, 100]], '超出底樂的裁掉、整個在外面的不要');
  assert.deepEqual(M.bedDips([ch(10, 13)], { fade: 0, dur: 100 }), [], '關掉＝沒有');
  assert.deepEqual(M.bedDips([], { fade: 1.5, dur: 100 }), []);
});

test('renderBedClip 的 dips：章節卡期間靜音、卡片開始前淡出完、結束後淡入；離卡片遠的地方和沒收的逐點相同；長度不變；沒有 dips 時檔名和以前一樣', async (t) => {
  if (!(await needs(t, 'ffmpeg'))) return;
  const src = tone(path.join(tmp, 'dip-src.wav'), 30);
  const lib = path.join(tmp, 'dip-lib.wav');
  M.normalizeTrack(src, lib);
  const out = path.join(tmp, 'dip-assets');
  const plain = M.renderBedClip(lib, out, { dur: 60, gainDb: 0 });
  assert.equal(M.renderBedClip(lib, out, { dur: 60, gainDb: 0, dips: [], dipFade: 1.5 }).file, plain.file, '沒有章節卡：同一個檔');
  const dips = [[0, 2], [20, 23], [40, 42.5]];   // 第一張貼著片頭（前面沒有東西可以淡出）
  const dip = M.renderBedClip(lib, out, { dur: 60, gainDb: 0, dips, dipFade: 1.5 });
  assert.notEqual(dip.file, plain.file);
  assert.notEqual(M.renderBedClip(lib, out, { dur: 60, gainDb: 0, dips, dipFade: 1 }).file, dip.file, '秒數不同＝不同的檔');
  const pcm = (f) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 's16le', '-ac', '2', '-ar', '48000', '-'], { maxBuffer: 1 << 28 }); assert.equal(r.status, 0); return new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length >> 1); };
  const a = pcm(plain.file), b = pcm(dip.file);
  assert.equal(a.length, b.length, '長度不變');
  const at = (sec) => Math.round(sec * 48000) * 2;
  const peak = (x, s, e) => { let m = 0; for (let i = at(s); i < at(e); i++) m = Math.max(m, Math.abs(x[i])); return m; };
  const same = (s, e) => { for (let i = at(s); i < at(e); i++) if (a[i] !== b[i]) return false; return true; };
  assert.ok(peak(a, 20, 23) > 1000, '沒收的那一版卡片期間有聲音');
  for (const [s, e] of dips) assert.equal(peak(b, s + 0.01, e - 0.01), 0, `卡片 ${s}–${e} 期間靜音`);
  assert.ok(same(4, 18) && same(25, 38) && same(44.5, 56), '離卡片 1.5 秒以外的地方逐點相同');
  // 淡出：卡片前 1.5 秒內越來越小；淡入：卡片後 1.5 秒內越來越大
  const rms = (x, s, e) => { let q = 0; for (let i = at(s); i < at(e); i++) q += x[i] * x[i]; return Math.sqrt(q / (at(e) - at(s))); };
  assert.ok(rms(b, 18.5, 19) > rms(b, 19, 19.5) && rms(b, 19, 19.5) > rms(b, 19.5, 20), '淡出');
  assert.ok(rms(b, 23, 23.5) < rms(b, 23.5, 24) && rms(b, 23.5, 24) < rms(b, 24, 24.5), '淡入');
  assert.ok(rms(b, 18.5, 20) < rms(a, 18.5, 20) && rms(b, 23, 24.5) < rms(a, 23, 24.5));
  assert.ok(rms(b, 2, 3.5) < rms(a, 2, 3.5), '貼著片頭的那張：結束後一樣淡入');
});

test('bedLine：有章節卡收掉時多一句（幾處、幾秒、怎麼關）；沒有就和以前一樣', () => {
  const bed = { music: 'bed-x', from: 'plan.json', volume: 0, relDb: -6 }, clip = { dur: 100, fadeIn: 2, fadeOut: 3 };
  const plain = M.bedLine(bed, clip);
  assert.doesNotMatch(plain, /章節卡/);
  const line = M.bedLine(bed, clip, { dips: [[10, 13], [50, 53]], dipFade: 1.5 });
  assert.ok(line.startsWith(plain));
  assert.match(line, /；章節卡 2 處前後各 1\.5 秒收掉再進來（不要：node shared\/template\/tools\/music\.mjs chapter-fade off）$/);
});

test('outroGapOf：沒寫、true＝2 秒；0、false＝0（交疊）；範圍外或不是數字當沒寫。bedLine：有片尾配樂時多說空幾秒、怎麼改回交疊', () => {
  assert.equal(M.outroGapOf(undefined), 2);
  assert.equal(M.outroGapOf({}), 2);
  assert.equal(M.outroGapOf({ outroGap: true }), 2);
  assert.equal(M.outroGapOf({ outroGap: 0 }), 0);
  assert.equal(M.outroGapOf({ outroGap: false }), 0);
  assert.equal(M.outroGapOf({ outroGap: 3.5 }), 3.5);
  assert.equal(M.outroGapOf({ outroGap: 99 }), 2);
  assert.equal(M.outroGapOf({ outroGap: '3' }), 2);
  const bed = { music: 'bed-x', from: 'plan.json', volume: 0, relDb: -6 }, clip = { dur: 98, fadeIn: 2, fadeOut: 2 };
  const plain = M.bedLine(bed, clip);
  assert.doesNotMatch(plain, /片尾配樂/);
  assert.match(M.bedLine(bed, clip, { outroGap: 2 }), /淡出 2 秒，淡完空 2 秒再接片尾配樂（要兩首交疊：node shared\/template\/tools\/music\.mjs outro-gap off）$/);
  assert.equal(M.bedLine(bed, clip, { outroGap: 0 }), plain, '交疊時和以前一樣');
});

test('music.mjs outro-gap：秒數不對、沒給都 ✖ 並說怎麼寫（不寫設定檔）', () => {
  const run = (...a) => spawnSync(process.execPath, [path.join(TOOLS, 'music.mjs'), ...a], { encoding: 'utf8' });
  for (const bad of [[], ['abc'], ['11'], ['0.1'], ['-1']]) {
    const r = run('outro-gap', ...bad);
    assert.equal(r.status, 1, bad.join(' '));
    assert.match(r.stdout, bad.length ? /秒數要是 0\.2–10 的數字/ : /要給秒數或 on／off/);
  }
  assert.match(run().stdout, /music\.mjs outro-gap <秒數>\|on\|off/);
});

test('music.mjs chapter-fade：秒數不對、沒給都 ✖ 並說怎麼寫（不寫設定檔）', () => {
  const run = (...a) => spawnSync(process.execPath, [path.join(TOOLS, 'music.mjs'), ...a], { encoding: 'utf8' });
  for (const bad of [[], ['abc'], ['9'], ['0.1'], ['-1']]) {
    const r = run('chapter-fade', ...bad);
    assert.equal(r.status, 1, bad.join(' '));
    assert.match(r.stdout, bad.length ? /秒數要是 0\.2–5 的數字/ : /要給秒數或 on／off/);
  }
  assert.match(run().stdout, /music\.mjs chapter-fade <秒數>\|on\|off/);
});
