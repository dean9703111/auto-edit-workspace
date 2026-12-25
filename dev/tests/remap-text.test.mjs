// 096 換聲音、變速、剪法變了之後重新對時：rough.mp4 的時間軸換了，plan.json 的句號照字換（照時間換會整片錯位）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp, tmpDir, hasFfmpeg, TOOLS } from './helpers.mjs';

const M = await imp('media.mjs');

// 12 句，每句 3 秒、中間停 1 秒；每句的字都不一樣
const TEXT = ['今天要介紹自動剪輯的流程', '第一步先把錄影放進資料夾', '接著請助理幫忙剪掉停頓', '然後確認剪輯清單有沒有錯', '第二步是挑選螢幕錄影素材', '把每一段對到講解的句子',
  '第三步讓設計師畫出動畫', '每張卡片都要跟講的話對齊', '最後輸出完成影片並驗收', '如果有唸錯可以打開補錄台', '補錄完再輸出一次就完成了', '謝謝收看我們下次見'];
const cuesOf = (texts, { t0 = 0, len = 3, gap = 1, rate = 1 } = {}) => texts.map((text, i) => ({ n: i + 1, start: (t0 + i * (len + gap)) * rate, end: (t0 + i * (len + gap) + len) * rate, text }));
const plan = () => ({ version: 1, edit: { cuts: [[9.5, 10.5]], gains: [{ from: 20, to: 23, db: 3 }], joins: [{ at: 10, type: 'dip' }], sfx: [{ at: 24.5, sound: 'ding' }] },
  captionMarks: ['#5'], outro: { from: '#12' },
  scenes: [
    { id: 's01', scene: 'concept', from: '#2', to: '#3e', anchor: '第一步先把錄影', slots: { text: '放進資料夾' } },
    { id: 's02', scene: 'concept', from: '#5@螢幕錄影', to: '#6e', slots: { text: '挑素材', items: [{ text: '對句子', at: '#6+2' }] } },
    { id: 'x03', type: 'custom', template: 'x-steps', from: '#7', to: '#8e', beats: { a: '#7@設計師', b: '#8+0.6' } },
    { id: 's04', scene: 'quote', from: 32.0, to: '#9e', slots: { text: '輸出' } },
  ] });

test('096 timeWarp：時間軸沒換（只是重新斷句）＝same；整份 1.1 倍速、前面多剪一句、換成另一份錄音都照字換算', () => {
  const old = cuesOf(TEXT);
  // 一樣的時間、重新斷句（第 2 句拆兩半）
  const split = [old[0], { n: 2, start: 4, end: 5.5, text: '第一步先把錄影' }, { n: 3, start: 5.5, end: 7, text: '放進資料夾' }, ...old.slice(2).map((c) => ({ ...c, n: c.n + 1 }))];
  let w = M.timeWarp(old, split);
  assert.equal(w.same, true, JSON.stringify(w));
  assert.equal(w.cover, 1);
  // 1.1 倍速
  w = M.timeWarp(old, cuesOf(TEXT, { rate: 1 / 1.1 }));
  assert.equal(w.same, false);
  assert.ok(Math.abs(w.rate - 1 / 1.1) < 0.002, String(w.rate));
  for (const T of [0, 4, 5.5, 20, 47, 60]) assert.ok(Math.abs(w.map(T) - T / 1.1) < 0.02, `${T} → ${w.map(T)}`);
  // 前面多剪掉第 1 句（後面全部往前 4 秒）
  const cut = cuesOf(TEXT.slice(1)), wc = M.timeWarp(old, cut);
  assert.equal(wc.same, false);
  assert.ok(Math.abs(wc.map(8) - 4) < 0.02 && Math.abs(wc.map(40.5) - 36.5) < 0.02, `${wc.map(8)} ${wc.map(40.5)}`);
  assert.ok(wc.cover > 0.85 && wc.cover < 1);
  // 只在片尾多剪一刀（最後一句往前 1 秒）：一半以上的字沒動，還是要看得出來
  const tail = old.map((c) => (c.n === 12 ? { ...c, start: c.start - 1, end: c.end - 1 } : c)), wt = M.timeWarp(old, tail);
  assert.deepEqual([wt.same, wt.shift, wt.moved], [false, 0, 0.083]);
  // 句子開頭只差 0.2 秒（對停頓微調）：算沒換
  assert.equal(M.timeWarp(old, old.map((c) => ({ ...c, start: c.start + 0.2 }))).same, true);
  // 換成另一份錄音：每句長度不一樣（2–4 秒）、停頓 0.5 秒
  let t = 1; const other = TEXT.map((text, i) => { const len = 2 + (i % 3); const c = { n: i + 1, start: t, end: t + len, text }; t += len + 0.5; return c; });
  const wo = M.timeWarp(old, other);
  for (const i of [0, 3, 7, 11]) { assert.ok(Math.abs(wo.map(old[i].start) - other[i].start) < 0.02, `#${i + 1} 開頭 ${wo.map(old[i].start)} ≠ ${other[i].start}`); assert.ok(Math.abs(wo.map(old[i].end) - other[i].end) < 0.02, `#${i + 1} 結尾`); }
  // 完全不一樣的字：沒有控制點，原樣回傳
  const none = M.timeWarp(old, [{ n: 1, start: 0, end: 5, text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' }]);
  assert.deepEqual([none.cover, none.points, none.map(7)], [0, 0, 7]);
});

test('096 remapPlanByText：前面多剪一句＋重新斷句 → 句號跟著字走（照時間換會錯位）；偏移、秒數起訖、edit 的秒數一起換算並列出來', () => {
  const old = cuesOf(TEXT);
  // 新的：第 1 句剪掉（後面往前 4 秒），原本的第 6 句拆成兩則
  const base = cuesOf(TEXT.slice(1));
  const c6 = base[4];   // 原 #6「把每一段對到講解的句子」
  const next = [...base.slice(0, 4), { ...c6, end: c6.start + 1.5, text: '把每一段對到' }, { ...c6, start: c6.start + 1.5, text: '講解的句子' }, ...base.slice(5)].map((c, i) => ({ ...c, n: i + 1 }));
  const r = M.remapPlanByText(plan(), old, next);
  const seg = (id) => r.plan.scenes.find((s) => s.id === id);
  assert.deepEqual([seg('s01').from, seg('s01').to], ['#1', '#2e'], '原 #2、#3e → 少一句');
  assert.deepEqual([seg('s02').from, seg('s02').to], ['#4@螢幕錄影', '#6e'], '原 #6 拆成 #5、#6：句尾在 #6');
  assert.equal(seg('s02').slots.items[0].at, '#6+0.4', '原 #6 的第 2 秒（11 個字的第 7.3 個）→ 拆開後第二則的第 1.3 個字');
  assert.deepEqual(seg('x03').beats, { a: '#7@設計師', b: '#8+0.6' });
  assert.deepEqual([seg('x03').from, seg('x03').to], ['#7', '#8e']);
  assert.equal(seg('s04').from, 28, '寫成秒數的起點：32 → 28');
  assert.equal(seg('s04').to, '#9e');
  assert.deepEqual(r.plan.captionMarks, ['#4']);
  assert.equal(r.plan.outro.from, '#12');
  assert.deepEqual(r.plan.edit, { cuts: [[5.5, 6.5]], gains: [{ from: 16, to: 19, db: 3 }], joins: [{ at: 6, type: 'dip' }], sfx: [{ at: 20.5, sound: 'ding' }] });
  assert.ok(r.notes.some((n) => /寫成秒數的起訖照字換算到新時間軸：s04\.from/.test(n)), r.notes.join('\n'));
  assert.ok(r.notes.some((n) => /edit 的秒數照字換算到新時間軸：cuts 1 筆、gains 1 筆、joins 1 筆、sfx 1 筆/.test(n)), r.notes.join('\n'));
  // 同一份資料照時間換：s01 還停在舊的秒數（4 秒）＝新的 #2，錯一句
  const byTime = M.remapPlanByTime(plan(), old, next).plan.scenes.find((s) => s.id === 's01');
  assert.notEqual(byTime.from, '#1');
});

test('096 remapPlanByText：整份 1.1 倍速 → 句號不變，"#N+秒" 的偏移跟著縮；剪掉的那一段新的錄音裡沒有 → 那一筆 cuts 拿掉；字對不上一半以上 ⚠', () => {
  const old = cuesOf(TEXT), fast = cuesOf(TEXT, { rate: 1 / 1.1 });
  const r = M.remapPlanByText(plan(), old, fast);
  const seg = (id) => r.plan.scenes.find((s) => s.id === id);
  assert.deepEqual([seg('s01').from, seg('s01').to, seg('s02').from, seg('x03').from], ['#2', '#3e', '#5@螢幕錄影', '#7']);
  assert.equal(seg('s02').slots.items[0].at, '#6+1.818');
  assert.equal(seg('x03').beats.b, '#8+0.545');
  assert.deepEqual(r.plan.edit.cuts, [[8.636, 9.545]]);
  // 換了錄音：舊的 #3、#4 之間多講的一句（被 edit.cuts 剪掉的）新的錄音裡沒有 → 兩句直接相接，那一筆換算後是 0 秒
  const oldX = [...old.slice(0, 3), { n: 4, start: 12, end: 15, text: '接著請助理幫忙' }, ...old.slice(3).map((c) => ({ ...c, n: c.n + 1, start: c.start + 4, end: c.end + 4 }))];
  const newX = old.map((c) => (c.n >= 4 ? { ...c, start: c.start - 1, end: c.end - 1 } : c));   // #3 結尾 11 秒，#4 緊接著 11 秒開始
  const rx = M.remapPlanByText({ version: 1, edit: { cuts: [[12, 15]] }, scenes: [{ id: 's01', scene: 'concept', from: '#5', to: '#5e', slots: { text: 'x' } }] }, oldX, newX);
  assert.deepEqual(rx.plan.edit.cuts, []);
  assert.ok(rx.notes.some((n) => n.includes('cuts 0 筆（另外 1 筆拿掉了：那一段新的錄音不一樣長，原本剪掉的重複多半已經不在；舊時間 0:12.00–0:15.00 → 還聽得到重複就再剪一次）')), rx.notes.join('|'));
  assert.equal(rx.plan.scenes[0].from, '#4');
  // 講稿改很多
  const low = M.remapPlanByText(plan(), old, [...old.slice(0, 4), ...old.slice(4).map((c) => ({ ...c, text: `完全改寫過的內容第${c.n}段落不一樣的字` }))]);
  assert.match(low.notes[0], /新舊字幕只有 \d+% 的字對得上/);
});

test('096 srt-align（rough 重剪：remapFrom＝重剪前的字幕）：時間軸換了就照字換 plan.json，印新舊差多少；時間軸沒換照舊照時間換', { skip: !hasFfmpeg() && '沒有 ffmpeg' }, (t) => {
  const project = path.join(tmpDir(t, 'remap-text-'), 'projects', 'p'), work = path.join(project, 'work');
  fs.mkdirSync(path.join(work, 'hyperframes'), { recursive: true });
  const P = { project };
  const texts = TEXT.slice(0, 5);
  // 新的 rough.mp4：每句 3 秒、停 1 秒，從 0.5 秒開始（舊的從 4.5 秒開始、前面多一句）
  const now = cuesOf(texts, { t0: 0.5 });
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='0.05*sin(2*PI*220*t)*(${now.map((c) => `between(t,${c.start},${c.end})`).join('+')})+0.0005*sin(2*PI*50*t)':s=48000:d=21`,
    '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=21', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', path.join(work, 'rough.mp4')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const stamp = (s) => { const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  const srt = (cues) => cues.map((c) => `${c.n}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');
  const setup = () => {
    fs.writeFileSync(path.join(work, 'rough.srt'), srt(now));
    fs.writeFileSync(path.join(work, 'hyperframes/plan.json'), JSON.stringify({ version: 1, scenes: [{ id: 's01', scene: 'concept', from: '#3', to: '#4e', slots: { text: '剪掉停頓' } }] }, null, 2));
  };
  const planNow = () => JSON.parse(fs.readFileSync(path.join(work, 'hyperframes/plan.json'), 'utf8')).scenes[0];
  // 重剪前：前面多一句「開場白先講一段廢話」，所以舊的 #3 是「第一步…」、#4 是「接著請助理…」
  const before = [{ n: 1, start: 0.5, end: 3.5, text: '開場白先講一段廢話再開始' }, ...cuesOf(texts, { t0: 4.5 }).map((c) => ({ ...c, n: c.n + 1 }))];
  setup();
  let lines = [];
  M.srtAlign(P, { remapPlan: true, remapFrom: before, log: (l) => lines.push(String(l)) });
  assert.deepEqual([planNow().from, planNow().to], ['#2', '#3e'], lines.join('\n'));
  assert.ok(lines.some((l) => /plan\.json 的句號照字換到新字幕（rough\.mp4 的時間軸換了：100% 的句子開頭移了超過 0\.5 秒、差的中位數 4 秒、快慢 ×1，\d+% 的字對得上）；原檔備份在 /.test(l)), lines.join('\n'));
  // 沒給 remapFrom（有講稿時 rough 走這條）：重剪之前的字幕就是還在檔案裡的那一份，一樣看得出時間軸換了
  setup();
  fs.writeFileSync(path.join(work, 'rough.srt'), srt(before));
  fs.writeFileSync(path.join(work, 'transcript.json'), JSON.stringify(now.flatMap((c) => [...c.text].map((ch, k, a) => ({ text: ch, start: c.start + k * (c.end - c.start) / a.length, end: c.start + (k + 1) * (c.end - c.start) / a.length })))));
  fs.writeFileSync(path.join(project, '講稿.md'), `${texts.join('\n')}\n`);
  lines = [];
  M.srtAlign(P, { remapPlan: true, log: (l) => lines.push(String(l)) });
  assert.deepEqual([planNow().from, planNow().to], ['#2', '#3e'], lines.join('\n'));
  assert.ok(lines.some((l) => /plan\.json 的句號照字換到新字幕/.test(l)), lines.join('\n'));
  fs.rmSync(path.join(work, 'transcript.json')); fs.rmSync(path.join(project, '講稿.md'));
  // 時間軸沒換（remapFrom 和現在同一份）：照舊
  setup(); lines = [];
  M.srtAlign(P, { remapPlan: true, remapFrom: now, log: (l) => lines.push(String(l)) });
  assert.deepEqual([planNow().from, planNow().to], ['#3', '#4e']);
  assert.ok(lines.some((l) => /plan\.json 的句號照時間換到新字幕/.test(l)));
});

// ---------- 旁白變速（--voice-speed）----------
test('096 --voice-speed：assets/voice/ 的聲音檔接進主軌時變速（真人錄影不變），記在 main.json；不寫沿用、寫 1 改回原速；倍數換了要重接；補錄的語速照它', { skip: !hasFfmpeg() && '沒有 ffmpeg', timeout: 120000 }, async (t) => {
  const MT = await imp('lib/rough/main-track.mjs');
  const { speedOf } = await imp('lib/voicecheck.mjs');
  assert.deepEqual(['1.1', 'x1.25', '1.5倍', 1, null, ''].map(MT.parseVoiceSpeed), [1.1, 1.25, 1.5, 1, null, null]);
  for (const bad of ['0.2', '3', 'fast']) assert.throws(() => MT.parseVoiceSpeed(bad), /--voice-speed 要寫 0\.5–2 的倍數（例 --voice-speed 1\.1）/);
  const project = path.join(tmpDir(t, 'voice-speed-'), 'projects', 'p'), P = { project };
  fs.mkdirSync(path.join(project, 'assets/voice'), { recursive: true });
  fs.mkdirSync(path.join(project, 'assets/camera'), { recursive: true });
  const ff = (args) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  ff(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(project, 'assets/camera/a-開頭.mp4')]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', path.join(project, 'assets/voice/b-旁白.wav')]);
  const main = () => JSON.parse(fs.readFileSync(path.join(project, 'work/main.json'), 'utf8'));
  const dur = (c) => Math.round((c.end - c.start) * 100) / 100;
  const quiet = () => {};
  // 原速
  MT.joinMain(P, { log: quiet });
  assert.deepEqual(main().clips.map((c) => [c.kind, dur(c), c.speed ?? null]), [['camera', 2, null], ['voice', 4, null]]);
  assert.equal('voiceSpeed' in main(), false);
  assert.equal(speedOf(project), 1);
  assert.equal(MT.mainIsCurrent(P, null, null), true);
  assert.equal(MT.mainIsCurrent(P, null, 1.25), false, '倍數換了要重接');
  // 1.25 倍：聲音檔 4 → 3.2 秒，真人錄影不變
  const lines = [];
  const r = MT.joinMain(P, { voiceSpeed: 1.25, log: (l) => lines.push(l) });
  assert.deepEqual(main().clips.map((c) => [c.kind, dur(c), c.speed ?? null]), [['camera', 2, null], ['voice', 3.2, 1.25]]);
  assert.equal(main().voiceSpeed, 1.25);
  assert.ok(Math.abs(r.duration - 5.2) < 0.1, String(r.duration));
  assert.ok(lines.some((l) => /b-旁白\.wav（聲音，配純黑畫面，1\.25 倍速）（3\.2s）/.test(l)), lines.join('\n'));
  assert.equal(speedOf(project), 1.25, '補錄的語速照主軌的倍數');
  assert.equal(MT.mainIsCurrent(P, null, null), true, '不寫＝沿用');
  assert.equal(MT.mainIsCurrent(P, null, 1.25), true);
  assert.equal(MT.mainIsCurrent(P, null, 1), false);
  // 變速後聲音還在（不是靜音）、音高沒變（440 Hz 附近）
  const a = spawnSync('ffmpeg', ['-v', 'error', '-ss', '2.5', '-t', '2', '-i', path.join(project, 'work/main.mp4'), '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 1 << 24 });
  const pcm = new Int16Array(a.stdout.buffer, a.stdout.byteOffset, a.stdout.length >> 1);
  let cross = 0, peak = 0;
  for (let i = 1; i < pcm.length; i++) { if ((pcm[i - 1] < 0) !== (pcm[i] < 0)) cross++; peak = Math.max(peak, Math.abs(pcm[i])); }
  const hz = cross / 2 / (pcm.length / 8000);
  assert.ok(peak > 1000, `靜音？peak ${peak}`);
  assert.ok(Math.abs(hz - 440) < 25, `音高 ${hz} Hz`);
  // 不寫：沿用 1.25
  MT.joinMain(P, { log: quiet });
  assert.equal(main().voiceSpeed, 1.25);
  assert.equal(dur(main().clips[1]), 3.2);
  // 寫 1：改回原速
  MT.joinMain(P, { voiceSpeed: 1, log: quiet });
  assert.deepEqual(main().clips.map((c) => [c.kind, dur(c), c.speed ?? null]), [['camera', 2, null], ['voice', 4, null]]);
  assert.equal('voiceSpeed' in main(), false);
  // 指令列：media.mjs main --voice-speed 讀得到值（帶值的參數）；寫錯的倍數 ✖、不動主軌
  const cli = (...a) => spawnSync(process.execPath, [path.join(TOOLS, 'media.mjs'), 'main', '--project', project, ...a], { encoding: 'utf8', cwd: path.dirname(path.dirname(project)) });
  const ok = cli('--voice-speed', '1.25');
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.deepEqual([main().voiceSpeed, dur(main().clips[1])], [1.25, 3.2]);
  const bad = cli('--voice-speed', '3');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /✖ --voice-speed 要寫 0\.5–2 的倍數/);
  assert.equal(main().voiceSpeed, 1.25, '寫錯不動');
  MT.joinMain(P, { voiceSpeed: 1, log: quiet });
  // 沒有聲音檔：提醒沒用到
  fs.rmSync(path.join(project, 'assets/voice/b-旁白.wav'));
  const r2 = MT.joinMain(P, { voiceSpeed: 1.1, log: quiet });
  assert.ok(r2.warnings.some((w) => /--voice-speed 1\.1 沒有用到：主軌裡沒有 assets\/voice\/ 的聲音檔/.test(w)), r2.warnings.join('\n'));
});

test('122 前後兩句都有同一個詞、字幕一句接一句：綁詞留在原本那一句，不會換到前一句', () => {
  const old = cuesOf(['儘管手上有備份改壞了還能重來', '但前提是你要先發現它改壞了', '還有要刪除的檔案怎麼處理', '如果任務會改到檔案的內容'], { gap: 0 });
  const scenes = [{ id: 'x01', type: 'custom', template: 'x-a', from: '#1', to: '#4e', beats: { a: '#1@改壞了', b: '#2@改壞了', c: '#3@檔案', d: '#4@檔案' } }];
  const beats = (now) => Object.values(M.remapPlanByText({ version: 1, scenes }, old, now).plan.scenes[0].beats);
  // 前面多一句、語速快 15%
  assert.deepEqual(beats(cuesOf(['先講一句開場白', ...old.map((c) => c.text)], { gap: 0, rate: 0.85 })), ['#2@改壞了', '#3@改壞了', '#4@檔案', '#5@檔案']);
  // 時間沒換（照時間換那一條路）也一樣
  assert.deepEqual(Object.values(M.remapPlanByTime({ version: 1, scenes }, old, old).plan.scenes[0].beats), ['#1@改壞了', '#2@改壞了', '#3@檔案', '#4@檔案']);
});
