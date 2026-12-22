// 093 聲音檢查與補錄：比對（兩次都聽到才列、辨識工具的問題不算）、長度怎麼對、聽寫檢查、套用與還原、接進人聲
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imp } from './helpers.mjs';

const VC = await imp('lib/voicecheck.mjs');
const RT = await imp('lib/retake.mjs');
const W = await imp('editor/server/write.mjs');
const r3 = (x) => Math.round(x * 1000) / 1000;

// 一則字幕 → 照字數平均排的詞（模擬辨識結果）
const wordsOf = (cues, replace = {}) => cues.flatMap((c) => {
  const text = replace[c.n] ?? c.text;
  return [{ text, start: c.start, end: c.end }];
});
const cues = [
  { n: 1, start: 0, end: 3, text: '大家好我是鼎淵' },
  { n: 2, start: 3.5, end: 7, text: '因為規則是寫在專案的文件裡' },
  { n: 3, start: 7.5, end: 10, text: '我會用 Claude Code 示範' },
  { n: 4, start: 10.5, end: 13, text: '這兩個工具到官網下載桌面版' },
  { n: 5, start: 13.5, end: 16, text: '確認沒問題後直接跟 AI 說' },
  { n: 6, start: 16.5, end: 19, text: '① 一套裝好的 AI 剪輯環境' },
  { n: 7, start: 19.5, end: 22, text: '這堂課會分成七個章節' },
];

test('voicecheck：兩次都聽到才列；同音字、Claude→cloud、清單編號、數字寫法不算', () => {
  const heard = {
    2: '因為規則是寫在轉案的文件裡',           // 發音：兩次都聽成轉案
    3: '我會用 cloud code 示範',               // 辨識拼法
    4: '這兩個工具到官網下載桌面板',           // 同音字
    5: '確認沒問題後直接跟AI說根據清單選項繼續', // 多講一段
    6: '一套裝好的AI剪輯環境',                 // 清單編號不唸
    7: '這堂課會分成7個章節',                  // 數字寫法
  };
  const A = wordsOf(cues, heard), B = wordsOf(cues, { ...heard, 5: '確認沒問題後直接跟AI說根據清單選項繼續' });
  const items = VC.findIssues(cues, A, B);
  assert.deepEqual(items.map((x) => x.cues[0]), [2, 5]);
  const [p, c] = items;
  assert.equal(p.kind, 'pron');
  assert.deepEqual(p.words, [{ sub: '專', heard: '轉' }]);
  assert.match(p.why, /「專」聽起來像「轉」/);
  assert.equal(c.kind, 'content');
  assert.match(c.why, /錄音多講了「根據清單選項繼續」/);
  assert.ok(c.diff[0].some((g) => g.t === '+' && g.s.includes('根據')));
  // 只有一次聽到的不列
  assert.deepEqual(VC.findIssues(cues, A, wordsOf(cues)).map((x) => x.cues[0]), []);
});

test('voicecheck：連續幾則合成一處、真人入鏡建議只改字幕', () => {
  const heard = { 2: '因為規則是寫在轉案的文件裡', 3: '我會用張三示範' };
  const A = wordsOf(cues, heard);
  const items = VC.findIssues(cues, A, A, { camera: [[0, 12]] });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].cues, [2, 3]);
  assert.equal(items[0].camera, true);
  assert.equal(items[0].suggest, 'text');
});

test('voicecheck：中文數字、同音字判斷', () => {
  assert.equal(VC.zhNumber('十八'), 18);
  assert.equal(VC.zhNumber('二十一'), 21);
  assert.equal(VC.zhNumber('三點五'), 3.5);
  assert.equal(VC.zhNumber('專案'), null);
  assert.ok(VC.ignorable('它', '他'));
  assert.ok(VC.ignorable('e', ''));
  assert.ok(!VC.ignorable('專', '轉'));
  assert.ok(!VC.ignorable('cursor', 'antigravity'));
});

test('voicecheck：whisper-cli 的 JSON 換成詞、繁體', () => {
  const words = VC.parseWhisperJson(JSON.stringify({ transcription: [{ text: '这堂课', offsets: { from: 0, to: 1200 } }, { text: '', offsets: { from: 1200, to: 1300 } }] }));
  assert.deepEqual(words, [{ text: '這堂課', start: 0, end: 1.2 }]);
});

test('ripple：時間對應（長了後面往後、短了往前、換掉的那一段照比例）', async () => {
  const RP = await imp('lib/retake-ripple.mjs');
  const list = RP.snapList([{ id: 'x', a: 10, b: 12, L: 3 }, { id: 'y', a: 20, b: 23, L: 2 }], 30);
  const S = RP.rippleMap(list);
  assert.equal(S(5), 5);
  assert.equal(S(11), 11.5);    // 換掉的那一段：照比例
  assert.equal(S(12), 13);      // 之後 +1
  assert.equal(S(19), 20);
  assert.equal(S(23), 23);      // +1 −1
  assert.equal(S(30), 30);
  assert.equal(S.total, 0);
  const plan = RP.shiftPlan({ version: 1, edit: { cuts: [[15, 16]], gains: [{ from: 14, to: 15, db: 2 }] }, scenes: [{ id: 'm1', type: 'media', from: '13', to: '#5' }] }, S);
  assert.deepEqual(plan.edit.cuts, [[16, 17]]);
  assert.deepEqual(plan.edit.gains[0], { from: 15, to: 16, db: 2 });
  assert.equal(plan.scenes[0].from, '14');
  assert.equal(plan.scenes[0].to, '#5');   // #N 跟著字幕走，不用改
  assert.ok(RP.setptsExpr(list).startsWith('(if(lt(T'));
});

test('ripple：字幕、逐字稿照 S 移；換掉的那一段用新錄音的詞', async () => {
  const RP = await imp('lib/retake-ripple.mjs');
  const S = RP.rippleMap(RP.snapList([{ id: 'x', a: 3.5, b: 7, L: 4.5 }]));
  const srt = cues.map((c) => [c.n, W.srtStamp(c.start) + ' --> ' + W.srtStamp(c.end), c.text].join('\n')).join('\n\n') + '\n';
  const out = W.parseSrtBlocks(RP.shiftSrtText(srt, S, W)).blocks;
  assert.deepEqual([out[0].start, out[0].end], [0, 3]);
  assert.deepEqual([out[1].start, out[1].end], [3.5, 8]);
  assert.deepEqual([out[2].start, out[2].end], [8.5, 11]);
  const words = RP.shiftWords([{ text: '大家', start: 0, end: 1 }, { text: '舊的', start: 4, end: 6 }, { text: '我會', start: 7.5, end: 8 }], S, [{ a: 3.5, b: 7, L: 4.5, words: [{ text: '新的', start: 0.2, end: 1 }] }]);
  assert.deepEqual(words.map((w) => [w.text, w.start]), [['大家', 0], ['新的', 3.7], ['我會', 8.5]]);
});

test('retake：聽寫檢查（少字、多字、標過的詞）', () => {
  const ok = RT.textCheck('因為規則是寫在專案的文件裡', '因為規則是寫在專案的文件裡', ['專案']);
  assert.equal(ok.ok, true); assert.equal(ok.words[0].ok, true);
  const bad = RT.textCheck('因為規則是寫在專案的文件裡', '規則是寫在轉案的文件裡喔', ['專案']);
  assert.equal(bad.ok, false); assert.equal(bad.words[0].ok, false);
  assert.ok(bad.missRuns.includes('因为') || bad.missRuns.some((r) => r.includes('因')));
});

// 迷你專案：rough.srt＋voice-check.json＋plan.json（不用 ffmpeg：只測決定與套用）
function miniProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retake-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work'), out = path.join(work, 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  const srt = cues.map((c) => `${c.n}\n${W.srtStamp(c.start)} --> ${W.srtStamp(c.end)}\n${c.text}`).join('\n\n') + '\n';
  fs.writeFileSync(path.join(work, 'rough.srt'), srt);
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify({ version: 1, scenes: [{ id: 's01', scene: '05-quote', from: '#2@專案', to: '#3e', slots: { quote: '專案' } }] }, null, 2) + '\n');
  const A = wordsOf(cues, { 2: '因為規則是寫在轉案的文件裡', 5: '確認沒問題後直接跟AI說根據清單選項繼續' });
  const items = VC.findIssues(cues, A, A);
  fs.writeFileSync(path.join(work, 'voice-check.json'), JSON.stringify({ version: 1, createdAt: 'x', cues: cues.length, passes: [{ label: 'a' }, { label: 'b' }], items }));
  const P = { project: dir, root: dir, srt: path.join(work, 'rough.srt'), plan: path.join(out, 'plan.json'), video: path.join(work, 'rough.mp4'), out };
  return { P, items };
}
const deps = { save: W.applySave, writeSrt: W.writeSrt, parseSrtBlocks: W.parseSrtBlocks, videoDur: 30 };

test('retake：決定 → 套用（改字幕、剪掉寫進 edit.cuts）→ 還原', async (t) => {
  const { P, items } = miniProject(t);
  const [pron, extra] = items;
  assert.equal(RT.listItems(P).items.length, 2);
  RT.decide(P, pron.id, { action: 'text', texts: ['因為規則是寫在專案的文件裡呀'] });
  RT.decide(P, extra.id, { action: 'cut', cut: { from: 15, to: 16 } });
  assert.deepEqual(RT.summary(P), { total: 2, todo: 0, pending: 2, applied: 0, done: 0, marked: 0 });
  const r = await RT.applyPending(P, deps);
  assert.deepEqual(r.applied.sort(), [pron.id, extra.id].sort());
  assert.match(fs.readFileSync(P.srt, 'utf8'), /寫在專案的文件裡呀/);
  const plan = JSON.parse(fs.readFileSync(P.plan, 'utf8'));
  assert.deepEqual(plan.edit.cuts, [[15, 16]]);
  assert.equal(plan.scenes[0].from, '#2@專案');   // 字還在：#N@詞 不動
  assert.equal(RT.summary(P).applied, 2);
  // 還原剪掉的
  RT.revertItem(P, extra.id, deps);
  assert.deepEqual(JSON.parse(fs.readFileSync(P.plan, 'utf8')).edit.cuts, []);
  RT.revertItem(P, pron.id, deps);
  assert.doesNotMatch(fs.readFileSync(P.srt, 'utf8'), /文件裡呀/);
  assert.equal(RT.summary(P).todo, 2);
});

test('retake：沒問題的不再列；還原後又會列', (t) => {
  const { P, items } = miniProject(t);
  RT.decide(P, items[0].id, { action: 'ok' });
  assert.equal(RT.listItems(P).items.find((x) => x.id === items[0].id).state.status, 'done');
  RT.revertItem(P, items[0].id, deps);
  assert.equal(RT.listItems(P).items.find((x) => x.id === items[0].id).state.status, 'todo');
});

test('retake：手動加一處（剪輯台選的字幕）', (t) => {
  const { P } = miniProject(t);
  const id = RT.addManual(P, { from: 6, to: 7 });
  const it = RT.listItems(P).items.find((x) => x.id === id);
  assert.deepEqual(it.cues, [6, 7]);
  assert.equal(it.kind, 'manual');
});

test('retake：－上一句／－下一句（只從兩端拿；原本那一處放回來、標記帶過去）', (t) => {
  const { P, items } = miniProject(t);
  const pron = items[0], n0 = pron.ns[0];
  const ids = () => RT.listItems(P).items.map((x) => x.id);
  // ＋下一句：原本那一處收進一起錄的範圍
  const j = RT.addManual(P, { from: n0, to: n0 + 2 });
  assert.deepEqual(RT.mergeInto(P, j), [pron.id]);
  RT.setMark(P, j, { on: true, note: '重來' });
  assert.ok(!ids().includes(pron.id));
  // －上一句：剩兩句，原本那一處（第一句）放回來、不在新範圍裡；標記帶到新的那一處
  const a = RT.shrinkItem(P, j, 'first');
  const A = RT.listItems(P).items.find((x) => x.id === a);
  assert.deepEqual(A.ns, [n0 + 1, n0 + 2]);
  assert.equal(A.state.mark?.note, '重來');
  assert.ok(ids().includes(pron.id) && !ids().includes(j));
  // 再加回上一句、拿掉下一句兩次：剩一句時直接回到原本那一處
  const b = RT.addManual(P, { from: n0, to: n0 + 2 }); RT.mergeInto(P, b);
  assert.equal(b, j);   // 同樣的字幕＝同一個 id，收起來過也要重新列出來
  assert.ok(ids().includes(b) && !ids().includes(pron.id));
  const c = RT.shrinkItem(P, RT.shrinkItem(P, b, 'last'), 'last');
  assert.equal(c, pron.id);
  assert.ok(!ids().includes(b));
  // 只剩一句不能再拿；end 寫錯也擋
  assert.throws(() => RT.shrinkItem(P, c, 'last'), /只剩一句/);
  assert.throws(() => RT.shrinkItem(P, c, 'middle'), /first.*last/);
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
test('retake：補錄接進人聲（原本那一段靜音、新錄音放進去、頭尾淡化）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rate = 48000, ch = 2, n = rate * 2;
  const raw = new Float32Array(n * ch).fill(0.5);
  const rawFile = path.join(dir, 'a.f32');
  fs.writeFileSync(rawFile, Buffer.from(raw.buffer));
  const take = path.join(dir, 'take.wav');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc=-0.25:s=${rate}:d=0.5`, '-ac', '1', take]);
  RT.spliceRetakes(rawFile, [{ id: 'x', from: 0.5, to: 1.0, len: 0.5, file: take }], { channels: ch, rate });
  const out = new Float32Array(fs.readFileSync(rawFile).buffer.slice(0));
  const at = (sec) => out[Math.round(sec * rate) * ch];
  assert.ok(Math.abs(at(0.2) - 0.5) < 1e-6, '之前不動');
  assert.ok(Math.abs(at(0.75) + 0.25) < 0.01, '中間換成新錄音');
  assert.ok(Math.abs(at(1.5) - 0.5) < 1e-6, '之後不動');
  assert.ok(Math.abs(at(1.0)) < 0.05, '接點淡化');
});

test('retake：build 重新編碼底片時接進補錄（encodeFootagePolished）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const AU = await imp('lib/audio.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'footage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'rough.mp4'), dst = path.join(dir, 'out.mp4'), take = path.join(dir, 'take.wav');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '1', take]);   // 新錄音＝1 秒靜音
  const info = AU.encodeFootagePolished(src, dst, { cacheDir: path.join(dir, '.cache'), loudnorm: false, declick: false, retakes: [{ id: 'x', from: 1.5, to: 2.5, len: 1, file: take }] });
  assert.equal(info.retakes, 1);
  const vol = (a, b) => Number(String(spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(a), '-to', String(b), '-i', dst, '-af', 'volumedetect', '-f', 'null', '-']).stderr).match(/mean_volume:\s*(-?[\d.]+)/)?.[1]);
  assert.ok(vol(1.7, 2.3) < -60, `補錄那一段應該是新錄音（靜音），現在 ${vol(1.7, 2.3)} dB`);
  assert.ok(vol(0.2, 1.2) > -30, '前面還是原本的聲音');
  assert.ok(vol(2.8, 3.6) > -30, '後面還是原本的聲音');
  assert.notDeepEqual(AU.audioKey({ src, retakes: 'abc' }), AU.audioKey({ src }));
});

test('retake：標記講錯 → 匯出純文字（第幾句、上下句、備註）', (t) => {
  const { P, items } = miniProject(t);
  RT.setMark(P, items[0].id, { note: '專案要唸清楚' });
  const id = RT.addManual(P, { from: 6, to: 7, mark: true });
  assert.equal(RT.summary(P).marked, 2);
  const r = RT.exportMarks(P);
  assert.equal(r.count, 2);
  assert.equal(fs.readFileSync(r.file, 'utf8'), r.text);
  assert.equal(r.text, [
    '第 2 句（0:03）', '上一句：大家好我是鼎淵', '要重錄：因為規則是寫在專案的文件裡', '下一句：我會用 Claude Code 示範', '備註：專案要唸清楚', '',
    '第 6–7 句（0:16）', '上一句：確認沒問題後直接跟 AI 說', '要重錄：① 一套裝好的 AI 剪輯環境', '要重錄：這堂課會分成七個章節', '',
  ].join('\n'));
  RT.setMark(P, id, { on: false });
  assert.equal(RT.exportMarks(P).count, 1);
});

test('retake：補錄台直接改字幕（馬上存、#N@詞 跟著字、上下句帶在清單裡）', (t) => {
  const { P, items } = miniProject(t);
  const it = RT.listItems(P).items.find((x) => x.id === items[0].id);
  assert.deepEqual([it.prev.n, it.next.n], [1, 3]);
  const r = RT.editSubtitle(P, { n: 2, text: '因為規則都寫在專案的文件裡' }, deps);
  assert.equal(r.text, '因為規則都寫在專案的文件裡');
  assert.match(fs.readFileSync(P.srt, 'utf8'), /規則都寫在專案/);
  assert.equal(JSON.parse(fs.readFileSync(P.plan, 'utf8')).scenes[0].from, '#2@專案');
  // 改過字之後這一處還找得到（照句號）
  const again = RT.listItems(P).items.find((x) => x.id === items[0].id);
  assert.deepEqual(again.textNow, ['因為規則都寫在專案的文件裡']);
  assert.throws(() => RT.editSubtitle(P, { n: 2, text: '  ' }, deps), /不能是空的/);
});

test('ripple：重做初剪（新錄音比原本長，後面整段往後移、長度對）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const RP = await imp('lib/retake-ripple.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'rough.mp4'), dst = path.join(dir, 'new.mp4'), take = path.join(dir, 'take.wav');
  // 6 秒：前 2 秒 440 Hz、2–3 秒原本那一句（880 Hz）、3–6 秒 440 Hz
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=6', '-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*if(between(t,2,3),880,440)*t)*0.5':s=48000:d=6", '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '2', take]);   // 新錄音 2 秒（靜音）
  const list = RP.snapList([{ id: 'x', a: 2, b: 3, L: 2, file: take }]);
  const r = await RP.rebuildRough(src, dst, list, { work: path.join(dir, 'w') });
  assert.ok(Math.abs(r.duration - 7) < 0.15, `新長度 ${r.duration}`);
  const vol = (a, b) => Number(String(spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(a), '-to', String(b), '-i', dst, '-af', 'volumedetect', '-f', 'null', '-']).stderr).match(/mean_volume:\s*(-?[\d.]+)/)?.[1]);
  assert.ok(vol(2.3, 3.7) < -60, '換掉的那一段是新錄音（靜音）');
  assert.ok(vol(4.2, 6.5) > -20, '後面的聲音往後移了一秒還在');
  assert.ok(vol(0.2, 1.8) > -20, '前面不動');
});

test('ripple：快的做法（只重編長度變了的那幾秒，其他畫面 stream copy；編碼設定不同就丟例外）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const RP = await imp('lib/retake-ripple.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-fast-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mk = (file, extra) => spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=12', '-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*if(between(t,4,5),880,440)*t)*0.5':s=48000:d=12", '-shortest', ...extra, '-c:a', 'aac', file]);
  const ROUGH = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', '-g', '30'];   // 和 rebuildRough 一樣（rough.mp4 每秒一個關鍵影格）
  const src = path.join(dir, 'rough.mp4'); mk(src, ROUGH);
  const take = path.join(dir, 'take.wav');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '2', take]);
  const frames = (f) => String(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', f]).stdout).trim();
  const vol = (f, a, b) => Number(String(spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(a), '-to', String(b), '-i', f, '-af', 'volumedetect', '-f', 'null', '-']).stderr).match(/mean_volume:\s*(-?[\d.]+)/)?.[1]);
  // 長了一秒：只重編 4–5 秒附近的關鍵影格之間，後面往後一秒
  const longer = path.join(dir, 'longer.mp4');
  const r = await RP.rebuildRoughFast(src, longer, RP.snapList([{ id: 'x', a: 4, b: 5, L: 2, file: take }]), { work: path.join(dir, 'w1') });
  assert.equal(r.fast, true); assert.equal(r.windows, 1);
  assert.equal(frames(longer), '390');
  assert.ok(vol(longer, 4.3, 5.7) < -60, '換掉的那一段是新錄音（靜音）');
  assert.ok(vol(longer, 6.2, 12.8) > -20, '後面的聲音往後移了一秒還在');
  // 一樣長（塞進原本長度）：畫面完全不重編
  const same = path.join(dir, 'same.mp4');
  const s = await RP.rebuildRoughFast(src, same, RP.snapList([{ id: 'y', a: 4, b: 6, L: 2, file: take }]), { work: path.join(dir, 'w2') });
  assert.equal(s.windows, 0); assert.equal(frames(same), '360');
  assert.ok(vol(same, 4.3, 5.7) < -60);
  // 舊的 rough.mp4 編碼設定不同（SPS/PPS 不一樣）：丟例外，交給整支重做
  const other = path.join(dir, 'other.mp4'); mk(other, ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-r', '30', '-g', '30']);
  await assert.rejects(RP.rebuildRoughFast(other, path.join(dir, 'x.mp4'), RP.snapList([{ id: 'z', a: 4, b: 5, L: 2, file: take }]), { work: path.join(dir, 'w3') }), /SPS\/PPS/);
});

// ---------- 疊上去：補錄放得進原本位置的，不重做初剪（原本那一句靜音、新錄音另外放一條聲音）----------
// 22 秒的初剪：每一則字幕的時間有「人聲」（220 Hz，振幅 0.3），句子之間 0.5 秒安靜
function toneProject(t) {
  const { P, items } = miniProject(t);
  const mask = cues.map((c) => `between(t,${c.start},${c.end})`).join('+');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=22', '-f', 'lavfi', '-i', `aevalsrc='sin(2*PI*220*t)*0.3*(${mask})':s=48000:d=22`, '-shortest', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', P.video]);
  fs.writeFileSync(path.join(P.project, 'work', 'transcript.json'), JSON.stringify(wordsOf(cues)));
  return { P, items };
}
// 新錄音：頭尾各 0.4 秒安靜，中間 sec 秒的聲音（330 Hz，振幅 amp）
const takeWav = (dir, sec, amp = 0.1) => {
  const f = path.join(dir, `in-${sec}-${amp}.wav`);
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='sin(2*PI*330*t)*${amp}*between(t,0.4,${0.4 + sec})':s=48000:d=${sec + 0.8}`, '-ac', '1', '-c:a', 'pcm_s16le', f]);
  return fs.readFileSync(f);
};
const meanDb = (file, a = null, b = null) => Number(String(spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...(a != null ? ['-ss', String(a), '-to', String(b)] : []), '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']).stderr).match(/mean_volume:\s*(-?[\d.]+)/)?.[1]);

test('疊上去：長度盡量放進原本的位置（放慢、用掉句尾的停頓）；放不進去才接進初剪；音量對齊前後句', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;   // 第 2 則（3.5–7 秒，3.5 秒長；後面停 0.5 秒）
  const add = (sec, amp) => RT.addTake(P, id, takeWav(P.project, sec, amp));
  const a = await add(3.3);
  assert.equal(a.mode, 'fit');
  assert.equal(a.overlay, true, '短一點：放慢到剛好');
  assert.equal(a.delta, 0);
  assert.ok(Math.abs(a.len - a.target) < 0.03 && a.tempo < 1 && a.tempo > 0.9, `放慢到和原本一樣長（${a.len}／${a.target}，${a.tempo} 倍）`);
  assert.ok(Math.abs(a.gainDb - 9.5) < 1.5, `新錄音比前後句小聲 9.5 dB：補回來（實際 ${a.gainDb}）`);
  const takeFile = (x) => path.join(P.project, 'work', 'retakes', id, x.file);
  assert.ok(Math.abs(meanDb(takeFile(a)) - meanDb(P.video, 0.5, 2.5)) < 1.5, '處理好的新錄音和前一句差不多大聲');
  const b = await add(3.8);
  assert.equal(b.overlay, true, '長一點：用掉句尾後面的停頓');
  assert.equal(b.tempo, 1, '停頓夠用就不加速');
  assert.ok(b.len > b.target + 0.2 && b.len <= b.room + 0.02, `比原本長、沒超過可以放的長度（${b.len}／${b.room}）`);
  assert.equal(b.delta, 0, '後面不用移');
  assert.match(b.checks.map((c) => c.text).join('｜'), /用掉句尾後面 [\d.]+ 秒的停頓/);
  const c = await add(4.6);
  assert.equal(c.overlay, true);
  assert.ok(c.tempo > 1.1 && c.tempo <= 1.5 && Math.abs(c.len - c.room) < 0.03, `停頓不夠：再加速到剛好（${c.tempo} 倍）`);
  const d = await add(7);
  assert.equal(d.mode, 'natural', '加速超過 1.5 倍才放得進去：照正常語速');
  assert.equal(d.overlay, false);
  assert.ok(d.delta > 2.5, '後面要往後移');
  assert.match(d.checks.map((x) => x.text).join('｜'), /畫面照比例變速成新錄音的長度/);
  const e = await add(2);
  assert.equal(e.overlay, false, '短太多（句尾會空超過 0.5 秒）：後面往前移');
  assert.ok(e.delta < -0.5);
  const f = await add(3.0);
  assert.equal(f.overlay, true, '短一些：放慢到 0.9 倍，句尾多停一下');
  assert.equal(f.tempo, 0.9);
  assert.equal(f.delta, 0);
  // 使用者自己選正常語速：不疊（後面跟著移）
  const g = await RT.setTakeMode(P, id, a.n, 'natural');
  assert.equal(g.overlay, false);
  const h = await RT.setTakeMode(P, id, a.n, 'fit');
  assert.equal(h.overlay, true);
});

// 句尾邊界（使用者 2026-12-14：補錄完接下一段「似乎有吃掉一點點下一段的開頭」）：
// 第 2 則講到 6.70，下一句第一個字 6.74–6.90，停 0.06 秒再講下去；逐字稿把下一句的第一個字辨識成 6.95 才開口（晚了 0.2 秒）
function tightProject(t, adlib = null, prevEnd = 3) {
  const { P, items } = miniProject(t);
  const spans = [[0, prevEnd], [3.5, 6.7], [6.74, 6.9], [6.96, 10], [10.5, 13], [13.5, 16], [16.5, 19], [19.5, 22]];
  const mask = spans.map(([a, b]) => `between(t,${a},${b})`).join('+');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=22', '-f', 'lavfi', '-i', `aevalsrc='sin(2*PI*220*t)*0.3*(${mask})':s=48000:d=22`, '-shortest', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', P.video]);
  const words = [
    { text: cues[0].text, start: 0, end: 3 }, { text: cues[1].text, start: 3.5, end: 6.7 },
    ...(adlib ? [{ text: adlib, start: 6.74, end: 6.9 }] : []),   // 講稿沒有的即興話：逐字稿有、字幕沒有
    { text: cues[2].text, start: 6.95, end: 10 },
    ...cues.slice(3).map((c) => ({ text: c.text, start: c.start, end: c.end })),
  ];
  fs.writeFileSync(path.join(P.project, 'work', 'transcript.json'), JSON.stringify(words));
  return { P, items };
}

test('補錄的句尾：停在原本最後一個字講完的地方，不把下一句的第一個字一起靜音；講完到下一句開口至少留 0.1 秒', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = tightProject(t);
  const it = items[0];   // 第 2 則（字幕 3.5–7 秒）
  const bnd = RT.lineBounds(P, it, { dir: P.project });
  assert.ok(bnd.srcB >= 6.69 && bnd.srcB <= 6.735, `句尾停在 6.70 講完之後、6.74 下一句開口之前（實際 ${bnd.srcB}；只挑最安靜的會停在 6.9 之後，吃掉下一句的第一個字）`);
  assert.ok(bnd.gapAfter != null && bnd.gapAfter < 0.06, `原本兩句幾乎連著講（${bnd.gapAfter}）`);
  // 空檔裡逐字稿有詞（即興話）：字幕時間涵蓋那幾個詞，照舊一起換掉
  const ad = tightProject(t, '你可以');
  const b2 = RT.lineBounds(ad.P, ad.items[0], { dir: ad.P.project });
  assert.ok(b2.srcB > 6.85, `即興話跟著這一處一起換掉（${b2.srcB}）`);
  // 錄一次：講話的部分放進去時讓出空隙，後面補安靜，講完到下一句開口 ≥ 0.1 秒
  const take = await RT.addTake(P, it.id, takeWav(P.project, 3.0));
  assert.equal(take.overlay, true);
  assert.equal(take.srcB, bnd.srcB);
  assert.ok(Math.abs(take.tail - r3(0.1 - bnd.gapAfter)) < 0.002, `句尾補 ${take.tail} 秒（0.1 − 原本的 ${bnd.gapAfter}）`);
  assert.ok(take.len <= take.target + 0.02, `沒超過原本的位置（${take.len}／${take.target}）`);
  const f = path.join(P.project, 'work', 'retakes', it.id, take.file);
  const dur = Number(String(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).stdout).trim());
  assert.ok(Math.abs(dur - take.len) < 0.03, `檔案長度含補的安靜（${dur}／${take.len}）`);
  assert.ok(meanDb(f, r3(dur - take.tail + 0.015), dur) < -60, '最後補的是安靜');
  assert.ok(meanDb(f, 0.5, 2.5) > -30, '前面是新錄音');
  const voicedEnd = take.srcA + take.len - take.tail, nextOnset = bnd.srcB + bnd.gapAfter;
  assert.ok(nextOnset - voicedEnd >= 0.099, `講完 ${r3(voicedEnd)}、下一句 ${r3(nextOnset)} 開口`);
  assert.match(take.checks.map((c) => c.text).join('｜'), /講完先留 0\.1 秒再接下一句/);
  assert.equal(take.lead, undefined, '和上一句之間原本就停 0.5 秒：前面不用補');
});

test('補錄的句頭：上一句講完到新錄音開口至少留 0.1 秒（原本連著講的：前面補安靜）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = tightProject(t, null, 3.46);   // 上一句講到 3.46，第 2 則 3.5 開口（只停 0.04 秒）
  const it = items[0];
  const bnd = RT.lineBounds(P, it, { dir: P.project });
  assert.ok(bnd.gapBefore != null && bnd.gapBefore < 0.06, `原本和上一句幾乎連著講（${bnd.gapBefore}）`);
  const take = await RT.addTake(P, it.id, takeWav(P.project, 3.0));
  assert.equal(take.overlay, true);
  assert.ok(Math.abs(take.lead - r3(0.1 - bnd.gapBefore)) < 0.002, `句頭補 ${take.lead} 秒（0.1 − 原本的 ${bnd.gapBefore}）`);
  assert.ok(take.len <= take.target + 0.02);
  const f = path.join(P.project, 'work', 'retakes', it.id, take.file);
  assert.ok(meanDb(f, 0, r3(take.lead - 0.01)) < -60, '開頭補的是安靜');
  assert.ok(meanDb(f, r3(take.lead + 0.05), r3(take.lead + 1)) > -30, '接著是新錄音');
  assert.ok(take.srcA + take.lead - (take.srcA - bnd.gapBefore) >= 0.099, '上一句講完到新錄音開口 ≥ 0.1 秒');
  assert.match(take.checks.map((c) => c.text).join('｜'), /開口前先留 0\.1 秒/);
});

test('錄音結尾的按鍵聲（0.02 秒）離講完剛好 0.3 秒也拿掉：句尾不留底噪和喀一聲', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const f = path.join(P.project, 'click.wav');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*330*t)*0.1*between(t,0.4,3.4)+sin(2*PI*2000*t)*0.3*between(t,3.7,3.72)':s=48000:d=4.2", '-ac', '1', '-c:a', 'pcm_s16le', f]);
  const take = await RT.addTake(P, items[0].id, fs.readFileSync(f));
  assert.ok(take.natural < 3.15, `只留講話的 3 秒（實際 ${take.natural}；留著按鍵聲會到 3.3 秒以上）`);
});

test('響度：單聲道的補錄當成左右都放，和立體聲的底片比得起來（左右一樣的立體聲 = 同一段單聲道）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lufs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mono = path.join(dir, 'mono.wav'), stereo = path.join(dir, 'stereo.mp4');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*220*t)*0.2':s=48000:d=4", '-ac', '1', '-c:a', 'pcm_s16le', mono]);
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', mono, '-af', 'pan=stereo|c0=c0|c1=c0', '-c:a', 'aac', '-b:a', '192k', stereo]);
  const m = RT.lufsOf(mono), s = RT.lufsOf(stereo), sr = RT.lufsOf(stereo, [[0.5, 1.5], [2, 3.5]]), mr = RT.lufsOf(mono, [[0.5, 1.5], [2, 3.5]]);
  assert.ok(Math.abs(m - s) < 0.3, `單聲道 ${m}、左右一樣的立體聲 ${s}：一樣大聲（以前差 3 dB，補錄被多加 3 dB）`);
  assert.ok(Math.abs(mr - sr) < 0.3, `只量幾段也一樣（${mr}／${sr}）`);
});

test('疊上去：套用不重做初剪（只記在 retakes.json、逐字稿換成新錄音的詞）；build 用的清單、對好音量的檔；還原一處', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;
  const take = await RT.addTake(P, id, takeWav(P.project, 3.3), { transcribe: async () => ({ words: [{ text: '因為規則是寫在', start: 0.1, end: 1.5 }, { text: '專案的文件裡', start: 1.6, end: 3.3 }] }) });
  assert.equal(take.overlay, true);
  RT.decide(P, id, { action: 'retake', use: take.n });
  const before = fs.statSync(P.video), RP = await imp('lib/retake-ripple.mjs');
  let rebuilt = 0;
  const r = await RT.applyPending(P, { ...deps, ripple: { ...RP, rebuildRough: async () => { rebuilt++; throw new Error('不該重做初剪'); }, rebuildRoughFast: async () => { rebuilt++; throw new Error('不該重做初剪'); } } });
  assert.deepEqual(r.applied, [id]);
  assert.equal(r.retakes, 1);
  assert.equal(r.overlays, 1);
  assert.equal(r.shift, null, '後面沒有移');
  assert.equal(rebuilt, 0);
  const after = fs.statSync(P.video);
  assert.ok(after.size === before.size && after.mtimeMs === before.mtimeMs, 'rough.mp4 沒動');
  assert.equal(fs.existsSync(path.join(P.project, 'work', 'retakes', r.backup, 'rough.mp4')), false, '不用備份初剪');
  const rec = JSON.parse(fs.readFileSync(RT.stateFile(P.project), 'utf8')).items[id].applied.retake;
  assert.equal(rec.overlay, true);
  assert.ok(Math.abs(rec.from - 3.5) < 0.1 && Math.abs(rec.to - 7) < 0.1 && Math.abs(rec.len - (rec.to - rec.from)) < 0.03, JSON.stringify(rec));
  const words = JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8'));
  assert.deepEqual(words.filter((w) => w.start >= 3.4 && w.start < 7).map((w) => w.text), ['因為規則是寫在', '專案的文件裡'], '逐字稿那一句換成新錄音聽到的詞');
  assert.equal(words.length, cues.length + 1);
  // build 用：舊做法的清單（接進底片）是空的，底片戳記不變；疊上去的清單有這一處
  assert.deepEqual(RT.appliedRetakes(P.project), []);
  assert.equal(RT.retakeKey(P.project), null, '底片不用重新編碼');
  const list = RT.overlayRetakes(P.project);
  assert.equal(list.length, 1);
  assert.ok(list[0].id === id && list[0].from === rec.from && list[0].to === rec.to && fs.existsSync(list[0].file));
  // 底片的人聲比 rough.mp4 大 6 dB（調過響度）：新錄音疊上去時照底片前後句對齊
  const asset = path.join(P.out, 'assets', 'rough.mp4');
  fs.mkdirSync(path.dirname(asset), { recursive: true });
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', P.video, '-c:v', 'copy', '-af', 'volume=6dB', '-c:a', 'aac', '-b:a', '192k', asset]);
  const logs = [];
  const cuesIn = [{ id, at: rec.from, len: rec.len, file: list[0].file, gainDb: 0 }];
  const out = RT.overlayAssets({ outDir: P.out, cues: cuesIn, list, rough: P.video, asset, log: (l) => logs.push(l) });
  assert.equal(out.length, 1);
  assert.match(out[0].file, new RegExp(`^assets/retakes/${id}-[0-9a-f]{10}\\.wav$`));
  assert.equal(out[0].volume, 1);
  assert.ok(Math.abs(out[0].gainDb - 6) < 1.5, `補 6 dB（實際 ${out[0].gainDb}）`);
  assert.ok(Math.abs(meanDb(path.join(P.out, out[0].file)) - meanDb(asset, 0.5, 2.5)) < 1.5, '放進合成的新錄音和底片的前一句差不多大聲');
  assert.equal(logs.length, 1);
  // 沒變：不重量、不重做檔
  const m1 = fs.statSync(path.join(P.out, out[0].file)).mtimeMs;
  const again = RT.overlayAssets({ outDir: P.out, cues: cuesIn, list, rough: P.video, asset, log: (l) => logs.push(l) });
  assert.equal(again[0].file, out[0].file);
  assert.equal(fs.statSync(path.join(P.out, out[0].file)).mtimeMs, m1);
  assert.equal(logs.length, 1);
  // 剪輯台把人聲調大 3 dB：一起算進去（另一個檔名）
  const louder = RT.overlayAssets({ outDir: P.out, cues: [{ ...cuesIn[0], gainDb: 3 }], list, rough: P.video, asset });
  assert.notEqual(louder[0].file, out[0].file);
  assert.ok(Math.abs(louder[0].gainDb - out[0].gainDb - 3) < 0.01);
  // 還原一處：不用整批還原；逐字稿放回原本的詞
  assert.deepEqual(RT.revertItem(P, id, deps), { reverted: true });
  assert.deepEqual(RT.overlayRetakes(P.project), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8')), wordsOf(cues));
  assert.equal(RT.summary(P).todo, 2);
});

test('疊上去：之後有別處接進初剪（noStretch 退路，後面跟著移），疊上去的那一處也跟著移；同一批裡兩種各走各的', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const RP = await imp('lib/retake-ripple.mjs');
  const [first, second] = items;   // 第 2 則（3.5–7）、第 5 則（13.5–16）
  const late = await RT.addTake(P, second.id, takeWav(P.project, 2.3));
  assert.equal(late.overlay, true);
  const early = await RT.addTake(P, first.id, takeWav(P.project, 7));   // 放不進去：接進初剪，後面往後移
  assert.equal(early.overlay, false);
  RT.decide(P, second.id, { action: 'retake', use: late.n });
  RT.decide(P, first.id, { action: 'retake', use: early.n });
  const r = await RT.applyPending(P, { ...deps, ripple: RP, videoDur: 22, noStretch: true });
  assert.equal(r.retakes, 2);
  assert.equal(r.overlays, 1);
  assert.ok(r.shift && r.shift.count === 1 && r.shift.total > 2.5, JSON.stringify(r.shift));
  const st = JSON.parse(fs.readFileSync(RT.stateFile(P.project), 'utf8'));
  const o = st.items[second.id].applied.retake;
  assert.equal(o.overlay, true);
  assert.ok(Math.abs(o.from - (late.srcA + r.shift.total)) < 0.01 && Math.abs(o.to - (late.srcB + r.shift.total)) < 0.01, `疊上去的那一處跟著往後移（${o.from}–${o.to}，移了 ${r.shift.total}）`);
  assert.equal(st.items[first.id].applied.retake.baked, true);
  assert.equal(RT.overlayRetakes(P.project).length, 1);
});

test('疊上去：build 把原本那一句的底片切成不出聲的一支、頭尾淡化，新錄音另外一條 <audio>；沒有補錄時輸出一個字都不變；剪掉的段也對得上', async (t) => {
  const { lib, makeSrt, WORKSPACE } = await import('./helpers.mjs');
  const { resolvePlan } = await imp('lib/plan.mjs');
  const { buildMain } = await imp('lib/main.mjs');
  const { parseSrt } = await imp('lib/srt.mjs');
  const L = await lib();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-plan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'work', 'hyperframes');
  fs.mkdirSync(out, { recursive: true });
  const VD = 44;
  const run = (plan, retakes) => {
    const res = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [{ id: 's01', scene: 'quote', from: '#5', to: '#6e', slots: { text: '一句話' } }], ...plan }, cues: parseSrt(makeSrt({ n: 12 })), videoDur: VD, lib: L,
      outDir: out, sfxDir: path.join(WORKSPACE, 'shared', 'sfx'), projectDir: dir, probe: () => null, projectRel: 'projects/x', ...(retakes ? { retakes } : {}) });
    assert.deepEqual(res.errors, []);
    const clips = (res.retakes || []).map((c) => ({ ...c, file: `assets/retakes/${c.id}-0123456789.wav`, volume: 1 }));
    const html = buildMain({ items: res.items, videoDur: res.outDur, pip: res.globals.pip, sideShift: res.globals.sideShift, speakerBox: res.globals.speakerBox, footage: res.footage, editFx: res.editFx, cues: res.cuesOut, captions: null, retakes: clips }).html;
    return { res, html };
  };
  const RK = [{ id: 'mA', from: 8.2, to: 10.9, len: 2.95, file: '/x/take-1.wav' }];
  // 沒有 edit、沒有補錄：一支底片；傳空的清單也一樣
  const plain = run({}, null);
  assert.equal(plain.res.footage, null);
  assert.equal(plain.res.retakes, undefined);
  assert.equal(run({}, []).html, plain.html, '沒有補錄：輸出不變');
  // 沒有 edit、有補錄：底片切三支，中間那一支不出聲；前後的人聲在接點淡出、淡入 0.02 秒；editFx 還是沒有
  const a = run({}, RK);
  assert.equal(a.res.editFx, null);
  assert.deepEqual(a.res.footage.clips.map((c) => [c.s, c.e, c.ms, !!c.mute, c.fadeIn, c.fadeOut]), [[0, 8.2, 0, false, 0, 0.02], [8.2, 10.9, 8.2, true, 0.02, 0.02], [10.9, VD, 10.9, false, 0.02, 0]]);
  assert.deepEqual(a.res.retakes, [{ id: 'mA', at: 8.2, len: 2.95, file: '/x/take-1.wav', gainDb: 0 }]);
  const vids = [...a.html.matchAll(/<video id="rough[^>]*>/g)].map((m) => m[0].replace(/\s+/g, ' '));
  assert.equal(vids.length, 3);
  assert.match(vids[0], /data-start="0" data-duration="8\.2" data-media-start="0" data-track-index="0" data-has-audio="true" data-fade-out="0\.02"/);
  assert.match(vids[1], /data-start="8\.2" data-duration="2\.7" data-media-start="8\.2" data-track-index="0" muted playsinline/);
  assert.doesNotMatch(vids[1], /data-has-audio|data-fade|data-volume/);
  assert.match(vids[2], /data-start="10\.9" data-duration="33\.1" data-media-start="10\.9" data-track-index="0" data-has-audio="true" data-fade-in="0\.02"/);
  assert.match(a.html, /<audio id="retake-mA" src="assets\/retakes\/mA-0123456789\.wav" data-start="8\.2" data-duration="2\.95" data-track-index="\d+" data-volume="1"><\/audio>/);
  assert.equal(a.html.replace(/<div id="footage"[\s\S]*?<\/div>/, '').replace(/\s*<audio id="retake-mA"[^>]*><\/audio>/, '').replace(/data-track-index="\d+"/g, ''), plain.html.replace(/<div id="footage"[\s\S]*?<\/div>/, '').replace(/data-track-index="\d+"/g, ''), '除了底片那一層和新錄音那一條，其他都一樣');
  // 前面剪掉 2 秒（1.5–3.5）、人聲整支調大 3 dB、這一句另外調 −2 dB：位置跟著往前 2 秒，音量帶在 gainDb（build 烤進檔案）
  const b = run({ edit: { cuts: [[1.5, 3.5]], volume: { voice: 3 }, gains: [{ from: 8, to: 11, db: -2 }] } }, RK);
  assert.deepEqual(b.res.retakes, [{ id: 'mA', at: 6.2, len: 2.95, file: '/x/take-1.wav', gainDb: 1 }]);
  const muted = b.res.footage.clips.filter((c) => c.mute);
  assert.deepEqual(muted.map((c) => [c.s, c.e, c.ms]), [[6.2, 8.9, 8.2]]);
  assert.match(b.html, /<audio id="retake-mA"[^>]*data-start="6\.2"/);
  // 整句都被剪掉：不放新錄音，也沒有不出聲的那一支
  const c = run({ edit: { cuts: [[8, 11]] } }, RK);
  assert.equal(c.res.retakes, undefined);
  assert.equal(c.res.footage.clips.some((x) => x.mute), false);
  assert.doesNotMatch(c.html, /retake-mA/);
  // 剪映素材：每段一支的不帶人聲（跟著主軌走）
  const seg = buildMain({ items: a.res.items, videoDur: a.res.outDur, pip: a.res.globals.pip, sideShift: a.res.globals.sideShift, speakerBox: a.res.globals.speakerBox, footage: a.res.footage, editFx: null, cues: a.res.cuesOut, captions: null, retakes: [{ ...a.res.retakes[0], file: 'assets/retakes/mA-0123456789.wav', volume: 1 }], test: { t0: 8, len: 4 }, cut: { kind: 'seg', id: 's01' } }).html;
  assert.doesNotMatch(seg, /retake-mA/);
  const main = buildMain({ items: a.res.items, videoDur: a.res.outDur, pip: a.res.globals.pip, sideShift: a.res.globals.sideShift, speakerBox: a.res.globals.speakerBox, footage: a.res.footage, editFx: null, cues: a.res.cuesOut, captions: null, retakes: [{ ...a.res.retakes[0], file: 'assets/retakes/mA-0123456789.wav', volume: 1 }], test: { t0: 0, len: VD }, cut: { kind: 'main' } }).html;
  assert.match(main, /retake-mA/);
  // --test 的片段從新錄音中間開始：接著播剩下的
  const mid = buildMain({ items: a.res.items, videoDur: a.res.outDur, pip: a.res.globals.pip, sideShift: a.res.globals.sideShift, speakerBox: a.res.globals.speakerBox, footage: a.res.footage, editFx: null, cues: a.res.cuesOut, captions: null, retakes: [{ ...a.res.retakes[0], file: 'assets/retakes/mA-0123456789.wav', volume: 1 }], test: { t0: 9.2, len: 4 } }).html;
  assert.match(mid, /<audio id="retake-mA"[^>]*data-start="0" data-duration="1\.95" data-media-start="1"/);
});

test('疊上去：那一句中間有剪輯台剪掉的（edit.cuts）→ 長度照成片裡實際的長度放；套用之後又剪到那一句，build 提醒', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;   // 第 2 則（3.5–7 秒）；中間 5.5–6.2 被剪掉 0.7 秒，句尾的停頓 7.2–7.5 也剪掉
  const plan = JSON.parse(fs.readFileSync(P.plan, 'utf8'));
  fs.writeFileSync(P.plan, JSON.stringify({ ...plan, edit: { cuts: [[5.5, 6.2], [7.2, 7.5]] } }, null, 2));
  const a = await RT.addTake(P, id, takeWav(P.project, 2.75));
  assert.ok(Math.abs(a.slot - (a.target - 0.7)) < 0.011, `成片裡這一句 ${a.slot} 秒（rough.mp4 裡 ${a.target} 秒）`);
  assert.equal(a.overlay, true);
  assert.ok(Math.abs(a.len - a.slot) < 0.03, `放進成片裡的長度（${a.len}／${a.slot}）`);
  assert.ok(a.room - a.slot < 0.1, `句尾的停頓大半被剪掉了，能借的只剩一點（${a.room - a.slot}）`);
  const b = await RT.addTake(P, id, takeWav(P.project, 3.4));
  assert.equal(b.overlay, true);
  assert.ok(b.tempo > 1.1 && b.len <= b.room + 0.02, `照成片的長度加速（${b.tempo} 倍，${b.len}／${b.room}）；照 rough.mp4 的長度就不會加速、尾巴壓到下一句`);
  // build：新錄音比成片裡那一句長太多（套用之後又剪掉一段）→ ⚠
  const { lib, makeSrt, WORKSPACE } = await import('./helpers.mjs');
  const { resolvePlan } = await imp('lib/plan.mjs');
  const { parseSrt } = await imp('lib/srt.mjs');
  const L = await lib();
  const run = (cuts, len) => { const r = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [{ id: 's01', scene: 'quote', from: '#5', to: '#6e', slots: { text: '一句話' } }], edit: { cuts } }, cues: parseSrt(makeSrt({ n: 12 })), videoDur: 44, lib: L, outDir: P.out, sfxDir: path.join(WORKSPACE, 'shared', 'sfx'), projectDir: P.project, probe: () => null, projectRel: 'projects/x', retakes: [{ id: 'mA', from: 8.2, to: 10.9, len, file: '/x/take.wav' }] }); return r.warnings.filter((w) => w.includes('補錄 mA')); };
  assert.deepEqual(run([[9, 9.6]], 2.1), [], '錄音時扣過剪掉的：不提醒');
  assert.deepEqual(run([[9, 9.3]], 2.9), [], '借句尾的停頓（半秒內）：不提醒');
  const w = run([[9, 10]], 2.7);
  assert.equal(w.length, 1);
  assert.ok(w[0].includes('只剩 1.7 秒') && w[0].includes('還原'), w[0]);
});

test('疊上去：補錄台「還原一處」之後接著更新預覽（預覽裡還是新錄音）；有接進初剪的那一步才說要重新處理底片', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const SRV = await imp('editor/server/retake.mjs');
  const { P, items } = toneProject(t);
  const id = items[0].id;
  const take = await RT.addTake(P, id, takeWav(P.project, 3.3));
  RT.decide(P, id, { action: 'retake', use: take.n });
  await RT.applyPending(P, { ...deps, videoDur: 22 });
  const ctx = { P };
  let builds = 0;
  const build = async () => { builds++; return [200, { ok: true }]; };
  // 沒有完成影片的設定（built: false）：不用更新預覽
  const r0 = SRV.retakeRevert(ctx, { id }, { built: false, build });
  assert.equal(r0.reverted, true);
  assert.equal(ctx.retakeJob.running, false);
  assert.equal(builds, 0);
  // 再套用一次、再還原：有完成影片就接著更新預覽；這一步叫「更新預覽」（疊上去的不用重新處理底片）
  RT.decide(P, id, { action: 'retake', use: take.n });
  await RT.applyPending(P, { ...deps, videoDur: 22 });
  const r1 = SRV.retakeRevert(ctx, { id }, { built: true, build });
  assert.equal(r1.reverted, true);
  assert.deepEqual([r1.job.running, r1.job.step], [true, '更新預覽']);
  assert.equal(SRV.retakeJobState(ctx).step, '更新預覽');
  assert.throws(() => SRV.retakeRevert(ctx, { id }, { built: true, build }), /正在套用/);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(builds, 1);
  assert.deepEqual([ctx.retakeJob.running, ctx.retakeJob.ok], [false, true]);
  assert.ok(ctx.retakeJob.message.includes('還原了這一處') && ctx.retakeJob.message.includes('預覽更新好了'), ctx.retakeJob.message);
  // 還沒套用的那一處按還原（只是清掉決定）：不更新預覽
  const r2 = SRV.retakeRevert(ctx, { id }, { built: true, build });
  assert.equal(r2.reverted, false);
  assert.equal(builds, 1);
});

// ---------- 音量照響度（LUFS）對齊、聽寫檢查在背景跑 ----------
// 原本的人聲比較亮（220 Hz＋3 kHz），新錄音比較悶（只有 220 Hz）：只比能量的話，新錄音聽起來會小（EP2 實測小約 2 dB）
function brightProject(t) {
  const { P, items } = miniProject(t);
  const mask = cues.map((c) => `between(t,${c.start},${c.end})`).join('+');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=22', '-f', 'lavfi', '-i', `aevalsrc='(sin(2*PI*220*t)*0.15+sin(2*PI*3000*t)*0.15)*(${mask})':s=48000:d=22`, '-shortest', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', P.video]);
  fs.writeFileSync(path.join(P.project, 'work', 'transcript.json'), JSON.stringify(wordsOf(cues)));
  return { P, items };
}
const dullWav = (dir, sec, amp = 0.1) => {
  const f = path.join(dir, `dull-${sec}-${amp}.wav`);
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='sin(2*PI*220*t)*${amp}*between(t,0.4,${0.4 + sec})':s=48000:d=${sec + 0.8}`, '-ac', '1', '-c:a', 'pcm_s16le', f]);
  return fs.readFileSync(f);
};

test('音量對齊照響度（LUFS）：新錄音音色比較悶，聽起來也和前後句一樣大聲；太短量不到響度才照平均能量', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = brightProject(t);
  const id = items[0].id;   // 第 2 則：3.5–7 秒
  const take = await RT.addTake(P, id, dullWav(P.project, 3.3));
  assert.equal(take.gainBy, 'lufs');
  const file = path.join(P.project, 'work', 'retakes', id, take.file);
  const near = RT.lufsOf(P.video, [[take.srcA - 3, take.srcA - 0.05], [take.srcB + 0.05, take.srcB + 3]]), got = RT.lufsOf(file);
  assert.ok(Math.abs(got - near) < 0.5, `處理好的新錄音和前後句的響度差不到 0.5 dB（新錄音 ${got}、前後 ${near}）`);
  // 只比能量（舊的做法）會差很多：這個測試的素材真的有「音色不同」這件事
  assert.ok(Math.abs((meanDb(file) - meanDb(P.video, 0.5, 2.5)) - (got - near)) > 1, '能量一樣大 ≠ 聽起來一樣大');
  assert.match(take.checks.map((c) => c.text).join('｜'), /照響度 LUFS/);
  // 量不到響度（不到 0.4 秒）：回 null
  assert.equal(RT.lufsOf(file, [[0.1, 0.3]]), null);
});

const maxDb = (file) => Number(String(spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']).stderr).match(/max_volume:\s*(-?[\d.]+)/)?.[1]);
test('音量加大不爆音：錄完處理、build 對底片再對一次，尖峰都壓在 −1.5 dB，音量照加（不再「怕爆音就少加」）', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;
  // 新錄音很小聲、尖峰是平均的 4 倍（一般說話）：要加很多 dB
  const f = path.join(P.project, 'peaky.wav');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='sin(2*PI*330*t)*0.03*between(t,0.4,3.7)+0.12*between(mod(t,0.25),0,0.002)*between(t,0.4,3.7)':s=48000:d=4.1`, '-ac', '1', '-c:a', 'pcm_s16le', f]);
  const take = await RT.addTake(P, id, fs.readFileSync(f));
  const file = path.join(P.project, 'work', 'retakes', id, take.file);
  assert.ok(take.gainDb > 6, `要加很多（${take.gainDb} dB）`);
  assert.ok(maxDb(file) <= -1.4, `錄完處理好的尖峰壓住了（${maxDb(file)} dB）`);
  // build：底片的人聲比 rough.mp4 大 4 dB（調過響度）→ 再加約 4 dB，尖峰一樣壓住，音量不打折
  RT.decide(P, id, { action: 'retake', use: take.n });
  await RT.applyPending(P, { ...deps, videoDur: 22 });
  const asset = path.join(P.project, 'asset.mp4');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', P.video, '-c:v', 'copy', '-af', 'volume=4dB', '-c:a', 'aac', '-b:a', '192k', asset]);
  const list = RT.overlayRetakes(P.project);
  const out = RT.overlayAssets({ outDir: P.out, cues: [{ id, at: list[0].from, len: list[0].len, file: list[0].file, gainDb: 0 }], list, rough: P.video, asset });
  assert.ok(out[0].gainDb >= 3.5, `照加（底片大 4 dB，加了 ${out[0].gainDb} dB；以前怕爆音只會加到尖峰碰 −1 dB）`);
  const built = path.join(P.out, out[0].file);
  assert.ok(maxDb(built) <= -1.4, `build 的檔尖峰壓住了（${maxDb(built)} dB）`);
  const near = RT.lufsOf(asset, [[list[0].from - 3, list[0].from - 0.05], [list[0].to + 0.05, list[0].to + 3]]);
  assert.ok(Math.abs(RT.lufsOf(built) - near) < 1, `和底片前後句一樣大聲（${RT.lufsOf(built)}／${near}）`);
});

test('聽寫檢查晚一點補上（defer）：先回結果、檢查做完寫回那一次錄音；中間被刪掉就不寫', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;
  let calls = 0;
  const transcribe = async () => { calls++; return { words: [{ text: '因為規則是寫在', start: 0.1, end: 1.5 }, { text: '專案的文件裡', start: 1.6, end: 3.3 }] }; };
  const a = await RT.addTake(P, id, takeWav(P.project, 3.3), { transcribe, defer: true });
  assert.equal(calls, 0, '錄完不等聽寫');
  assert.equal(a.asr, 'pending');
  assert.ok(a.checks.some((c) => c.pending));
  assert.deepEqual(RT.pendingChecks(P.project), [{ id, n: a.n }]);
  const done = await RT.checkTakeText(P, id, a.n, transcribe);
  assert.equal(calls, 1);
  assert.equal(done.asr, undefined);
  assert.match(done.checks[0].text, /字都對/);
  assert.ok(!done.checks.some((c) => c.pending), '「檢查中」那一行換掉');
  assert.ok(done.checks.some((c) => /音量已對齊/.test(c.text)), '其他檢查留著');
  assert.equal(done.words.length, 2);
  assert.deepEqual(RT.pendingChecks(P.project), []);
  assert.equal(await RT.checkTakeText(P, id, a.n, transcribe), null, '做過了不再做');
  // 檢查還沒回來就刪掉那一次：不寫回
  const b = await RT.addTake(P, id, takeWav(P.project, 3.3), { transcribe, defer: true });
  let release; const slow = async () => { await new Promise((r) => { release = r; }); return transcribe(); };
  const p = RT.checkTakeText(P, id, b.n, slow);
  await new Promise((r) => setTimeout(r, 10));
  RT.deleteTake(P, id, b.n);
  release();
  assert.equal(await p, null);
  assert.ok(!RT.readState(P.project).items[id].takes.some((x) => x.n === b.n));
});

test('補錄台：錄完馬上回（聽寫在背景、一次一個）；套用等聽寫做完才開始', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const SRV = await imp('editor/server/retake.mjs');
  const { P, items } = toneProject(t);
  const id = items[0].id;
  let release, running = 0, maxRunning = 0;
  const gate = new Promise((r) => { release = r; });
  const ctx = { P, retakeTranscribe: async () => { running++; maxRunning = Math.max(maxRunning, running); await gate; running--; return { words: [{ text: '因為規則是寫在專案的文件裡', start: 0.1, end: 3.3 }] }; } };
  const wav = takeWav(P.project, 3.3).toString('base64');
  const r1 = await SRV.retakeTake(ctx, { id, wav });
  const r2 = await SRV.retakeTake(ctx, { id, wav });
  assert.equal(r1.take.asr, 'pending', '回應時聽寫還沒做');
  assert.equal(ctx.retakeAsr.size, 2);
  RT.decide(P, id, { action: 'retake', use: r2.take.n });
  let spawned = 0;
  ctx.retakeSpawn = () => { spawned++; const ee = new (require_events())(); ee.stdout = null; ee.stderr = null; setTimeout(() => ee.emit('close', 0), 0); return ee; };
  const ap = SRV.retakeApply(ctx);
  assert.equal(ap.job.step, '等聽寫檢查做完');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(spawned, 0, '聽寫還沒做完：還沒開始套用');
  release();
  await SRV.waitChecks(ctx);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(spawned, 1, '做完才套用');
  assert.equal(maxRunning, 1, '一次只跑一個聽寫');
  assert.deepEqual(RT.pendingChecks(P.project), []);
  assert.match(RT.readState(P.project).items[id].takes.find((x) => x.n === r2.take.n).checks[0].text, /字都對/);
});
const { EventEmitter } = await import('node:events');
function require_events() { return EventEmitter; }

// ---------- 第二步：放不進原本位置的補錄走剪輯層（edit.stretch），不重做初剪 ----------
const E = await imp('lib/edit.mjs');
const M = await imp('editor/model.mjs');

test('變速段（edit.stretch）：時間對應、反推、切片的倍速；剪輯台的換算和 build 一樣', () => {
  const tm = E.timeMap([[10, 12]], 100, [{ from: 20, to: 22, len: 3 }]);
  assert.equal(tm.outDur, 99);
  assert.deepEqual([0, 10, 12, 20, 21, 22, 30].map(tm.map), [0, 10, 10, 18, 19.5, 21, 29]);
  assert.equal(tm.unmapStart(19.5), 21);
  assert.deepEqual(E.splitAtJoins(0, 99, tm), [{ s: 0, e: 10, ms: 0 }, { s: 10, e: 18, ms: 12 }, { s: 18, e: 21, ms: 20, rate: 0.666667 }, { s: 21, e: 99, ms: 22 }]);
  assert.deepEqual(E.splitAtJoins(0, 99, tm, [], { stretch: false }).map((p) => [p.s, p.e]), [[0, 10], [10, 99]], '錄影段：變速段不切');
  // flow：錄影照新錄音的長度連續播
  assert.deepEqual([10, 20, 21, 22, 30].map(tm.flow), [10, 20, 21.5, 23, 31]);
  for (const y of [5, 20.7, 22.9, 40]) assert.ok(Math.abs(tm.flow(tm.unflow(y)) - y) < 1e-3);
  // 沒有變速段：和以前一樣
  const t0 = E.timeMap([[10, 12]], 100);
  assert.equal(t0.flow(50), 50);
  assert.deepEqual(E.splitAtJoins(0, 98, t0), [{ s: 0, e: 10, ms: 0 }, { s: 10, e: 98, ms: 12 }]);
  // 剪輯台（editor/model.mjs）
  const edit = { cuts: [[10, 12], [40, 41]], stretch: [{ from: 20, to: 22, len: 3 }, { from: 30, to: 33, len: 2 }] };
  const tm2 = E.timeMap(edit.cuts, 100, edit.stretch), T = M.timing(edit);
  for (let x = 0; x <= 100; x += 0.25) assert.ok(Math.abs(M.outOf(x, T) - tm2.map(x)) < 2e-3, `outOf ${x}`);
  for (let o = 0; o <= tm2.outDur; o += 0.25) assert.ok(Math.abs(M.roughOf(o, T) - tm2.unmapStart(o)) < 2e-3, `roughOf ${o}`);
  assert.deepEqual(M.normEdit(edit).stretch, edit.stretch, '剪輯台讀進來不會丟掉');
  // normalizeEdit：檢查、裡面原本剪掉的不再算、超出倍速 ✖
  const n = E.normalizeEdit({ cuts: [[19, 21], [50, 51]], stretch: [{ from: 20, to: 22, len: 3, id: 'm1' }] }, { videoDur: 100 });
  assert.deepEqual(n.edit.cuts, [[19, 20], [50, 51]]);
  assert.deepEqual(n.errors, []);
  assert.equal(n.active, true);
  assert.equal(E.normalizeEdit({ stretch: [{ from: 1, to: 2, len: 20 }] }, { videoDur: 100 }).errors.length, 1);
});

test('變速段：剪輯台存檔不會蓋掉 edit.stretch（補錄台寫的）', () => {
  const plan = { version: 1, edit: { cuts: [[1, 2]], stretch: [{ from: 5, to: 7, len: 3, id: 'm1' }] }, scenes: [] };
  const r = W.applySave(JSON.stringify(plan, null, 2), { edit: { cuts: [[1, 2], [9, 10]] } }, { videoDur: 30 });
  assert.deepEqual(r.errors || [], []);
  const out = JSON.parse(r.text);
  assert.deepEqual(out.edit.cuts, [[1, 2], [9, 10]]);
  assert.deepEqual(out.edit.stretch, plan.edit.stretch);
});

test('放不進原本位置的補錄：套用不重做初剪（寫 edit.stretch、逐字稿照比例放）；build 畫面變速、後面跟著移；還原一處拿掉', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;   // 第 2 則（3.5–7）
  const take = await RT.addTake(P, id, takeWav(P.project, 7), { transcribe: async () => ({ words: [{ text: '新的', start: 0.2, end: 3 }, { text: '一句話', start: 3.2, end: 6.8 }] }) });
  assert.equal(take.overlay, false);
  RT.decide(P, id, { action: 'retake', use: take.n });
  const before = fs.statSync(P.video), RP = await imp('lib/retake-ripple.mjs');
  let rebuilt = 0;
  const t0 = Date.now();
  const r = await RT.applyPending(P, { ...deps, ripple: { ...RP, rebuildRough: async () => { rebuilt++; throw new Error('不該重做初剪'); }, rebuildRoughFast: async () => { rebuilt++; throw new Error('不該重做初剪'); } } });
  assert.ok(Date.now() - t0 < 5000, '幾秒就好');
  assert.equal(rebuilt, 0);
  assert.equal(r.stretched, 1);
  assert.equal(r.shift, null);
  const after = fs.statSync(P.video);
  assert.ok(after.size === before.size && after.mtimeMs === before.mtimeMs, 'rough.mp4 沒動');
  const rec = JSON.parse(fs.readFileSync(RT.stateFile(P.project), 'utf8')).items[id].applied.retake;
  assert.equal(rec.overlay, true);
  assert.equal(rec.stretch, true);
  const plan = JSON.parse(fs.readFileSync(P.plan, 'utf8'));
  assert.deepEqual(plan.edit.stretch, [{ from: rec.from, to: rec.to, len: rec.len, id }]);
  // 逐字稿：新詞照比例放在 rough 秒數裡，換成完成影片秒數剛好是新錄音的時間
  const words = JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8'));
  const tm = E.timeMap([], 22, plan.edit.stretch);
  const nw = words.filter((w) => w.text === '一句話')[0];
  assert.ok(nw.end <= rec.to + 1e-3, '新詞都在原本那一句的範圍裡');
  assert.ok(Math.abs(tm.map(nw.start) - (tm.map(rec.from) + Math.min(rec.len, 3.2))) < 0.01, `${tm.map(nw.start)}`);
  // build：底片那一句切成變速、不出聲的一支，後面往後移；新錄音一條 <audio>
  const { lib, WORKSPACE } = await import('./helpers.mjs');
  const { resolvePlan } = await imp('lib/plan.mjs');
  const { buildMain } = await imp('lib/main.mjs');
  const { parseSrt } = await imp('lib/srt.mjs');
  const res = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [{ id: 's01', scene: 'quote', from: '#4', to: '#5e', slots: { text: '一句話' } }], edit: plan.edit },
    cues: parseSrt(fs.readFileSync(P.srt, 'utf8')), videoDur: 22, lib: await lib(), outDir: P.out, sfxDir: path.join(WORKSPACE, 'shared', 'sfx'), projectDir: P.project, probe: () => null, projectRel: 'projects/x', retakes: RT.overlayRetakes(P.project) });
  assert.deepEqual(res.errors, []);
  const grow = rec.len - (rec.to - rec.from);
  assert.ok(Math.abs(res.outDur - (22 + grow)) < 0.04, `片長多了 ${grow} 秒（${res.outDur}）`);
  const sc = res.footage.clips.find((c) => c.rate);
  assert.ok(sc && sc.mute && Math.abs(sc.s - rec.from) < 1e-3 && Math.abs(sc.e - sc.s - rec.len) < 1e-3, JSON.stringify(sc));
  assert.ok(Math.abs(sc.rate - (rec.to - rec.from) / rec.len) < 1e-5);
  const nextClip = res.footage.clips[res.footage.clips.indexOf(sc) + 1];
  assert.ok(Math.abs(nextClip.ms - rec.to) < 1e-3 && !nextClip.mute, '後面的底片從原本那一句的結尾接著播、有聲音');
  assert.ok(Math.abs(res.items.find((x) => x.id === 's01').start - (res.cuesOut.find((c) => c.n === 4).start)) < 1e-3);
  assert.ok(res.cuesOut.find((c) => c.n === 4).start > 7 + grow - 0.01, '後面的字幕往後移');
  assert.deepEqual(res.retakes.map((c) => [c.id, c.at, c.len]), [[id, rec.from, rec.len]]);
  const html = buildMain({ items: res.items, videoDur: res.outDur, pip: res.globals.pip, sideShift: res.globals.sideShift, speakerBox: res.globals.speakerBox, footage: res.footage, editFx: res.editFx, cues: res.cuesOut, captions: null, retakes: res.retakes.map((c) => ({ ...c, file: 'assets/retakes/x.wav', volume: 1 })) }).html;
  const v = [...html.matchAll(/<video id="rough[^>]*>/g)].map((m) => m[0].replace(/\s+/g, ' ')).find((x) => /data-playback-rate/.test(x));
  assert.ok(v, '底片有一支變速');
  assert.match(v, /muted/);
  assert.doesNotMatch(v, /data-has-audio/);
  // 094 重用：變速的那一支不拿來搬，但讀得懂
  const TMAP = await imp('lib/timemap.mjs');
  const fp = TMAP.footagePieces(html);
  assert.equal(fp.filter((p) => p.rate).length, 1);
  // 還原一處：edit.stretch 拿掉、逐字稿放回
  assert.deepEqual(RT.revertItem(P, id, deps), { reverted: true });
  assert.equal(JSON.parse(fs.readFileSync(P.plan, 'utf8')).edit?.stretch, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8')), wordsOf(cues));
});

test('變速段：錄影段照新錄音的長度連續播（不跟著講者畫面變速），段落、底片時間窗都對', async () => {
  const INC = await imp('lib/incremental.mjs');
  const html = `<!doctype html><html><body><div id="main-root" data-composition-id="main" data-start="0" data-duration="10">
  <div id="footage">
    <video id="rough" src="assets/rough.mp4" data-start="0" data-duration="2" data-media-start="0" data-track-index="0" muted playsinline></video>
    <video id="rough-2" src="assets/rough.mp4" data-start="2" data-duration="4" data-media-start="2" data-playback-rate="0.5" data-track-index="0" muted playsinline></video>
    <video id="rough-3" src="assets/rough.mp4" data-start="6" data-duration="4" data-media-start="4" data-track-index="0" muted playsinline></video>
  </div>
</div>
<script>window.__timelines=window.__timelines||{};(function(){const tl=gsap.timeline({paused:true});tl.set({}, {}, 10);window.__timelines['main']=tl;})();</script></body></html>`;
  assert.deepEqual(INC.roughSpan(html), [0, 8]);
  const p = INC.pruneIndex(html, 3, 4, { pad: 0 });
  assert.match(p.html, /data-start="3" data-duration="1" data-media-start="2\.5" data-playback-rate="0\.5"/, '時間窗從變速段中間開始：底片的起點照倍速算');
});

test('一處有好幾句字幕：分句時間照新錄音的字重排（找不到字就照字數比例；變速段照比例換回 rough 秒數；還原放回原本的時間）', () => {
  const srt = '1\r\n00:00:00,000 --> 00:00:03,000\r\n大家好\r\n\r\n2\r\n00:00:03,500 --> 00:00:05,000\r\n第一句話在這裡\r\n\r\n3\r\n00:00:05,000 --> 00:00:07,000\r\n然後第二句\r\n\r\n4\r\n00:00:07,500 --> 00:00:09,000\r\n下一句\r\n';
  const words = [{ text: '第一句話', start: 0.1, end: 1 }, { text: '在這裡', start: 1, end: 2 }, { text: '然後', start: 2.6, end: 3 }, { text: '第二句', start: 3, end: 3.8 }];
  const r = RT.retimeCues(srt, [2, 3], words, 3.5, 1, 4);
  assert.deepEqual(r.old, { 2: [3.5, 5], 3: [5, 7] });
  assert.match(r.text, /2\r\n00:00:03,500 --> 00:00:06,100\r\n第一句話在這裡\r\n\r\n3\r\n00:00:06,100 --> 00:00:07,000\r\n然後第二句/, '第 3 句從新錄音講「然後」那一刻開始；第一句起點、最後一句終點不動；CRLF 照留');
  assert.match(r.text, /4\r\n00:00:07,500 --> 00:00:09,000/, '別句不動');
  // 變速段：新錄音 4 秒放進 rough 的 3.5 秒（k＝3.5/4），「然後」在新錄音第 2.6 秒＝rough 3.5＋2.275
  const s = RT.retimeCues(srt, [2, 3], words, 3.5, 3.5 / 4, 4);
  assert.match(s.text, /00:00:05,775\r\n然後第二句|00:00:05,775 --> 00:00:07,000/);
  // 聽寫的字和字幕不一樣：照字數比例
  const p = RT.retimeCues(srt, [2, 3], [{ text: '完全不同的一段話講了很久', start: 0, end: 4 }], 3.5, 1, 4);
  assert.ok(p.old && /3\r\n00:00:0[56],\d{3} -->/.test(p.text));
  // 那一句中間被剪輯台剪掉 0.5 秒（4.6–5.1）：新錄音是照成片長度錄的，第 2.6 秒＝rough 3.5＋2.6＋0.5
  const c = RT.retimeCues(srt, [2, 3], words, 3.5, 1, 4, [[1, 2], [4.6, 5.1]]);
  assert.match(c.text, /00:00:06,600 --> 00:00:07,000\r\n然後第二句/);
  // 只有一句、沒有詞：不動
  assert.equal(RT.retimeCues(srt, [2], words, 3.5).old, null);
  assert.equal(RT.retimeCues(srt, [2, 3], [], 3.5).old, null);
});

test('重錄已經套用的一處：再錄、選用新的那一次 → 套用時換掉舊的（疊上去的先還原）；選回原本那一次＝不重錄；整批還原回到重錄前', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  const id = items[0].id;
  const st = () => JSON.parse(fs.readFileSync(RT.stateFile(P.project), 'utf8')).items[id];
  const a = await RT.addTake(P, id, takeWav(P.project, 3.3), { transcribe: async () => ({ words: [{ text: '第一次', start: 0.1, end: 3.2 }] }) });
  RT.decide(P, id, { action: 'retake', use: a.n });
  await RT.applyPending(P, deps);
  assert.equal(st().status, 'applied');
  // 套用過還能再錄（以前會擋：要先還原）
  const b = await RT.addTake(P, id, takeWav(P.project, 3.4), { transcribe: async () => ({ words: [{ text: '第二次', start: 0.1, end: 3.3 }] }) });
  assert.equal(st().status, 'applied', '錄完還是已套用（還沒選用）');
  await assert.rejects(RT.setTakeMode(P, id, a.n, 'natural'), /已經套用/, '套用中的那一次不能改長度');
  assert.throws(() => RT.decide(P, id, { action: 'text', texts: ['x'] }), /要改成別的處理先按「還原」/);
  // 選回原本那一次：不算重錄
  RT.decide(P, id, { action: 'retake', use: a.n });
  assert.equal(st().status, 'applied');
  // 選新的那一次：待套用（重錄）
  RT.decide(P, id, { action: 'retake', use: b.n });
  assert.equal(st().status, 'pending');
  assert.equal(st().redo, true);
  const r = await RT.applyPending(P, deps);
  assert.deepEqual(r.applied, [id]);
  const s = st();
  assert.equal(s.status, 'applied');
  assert.equal(s.applied.retake.take, b.n, '換成第二次');
  assert.equal(s.history.length, 1);
  assert.equal(s.history[0].retake.take, a.n, '舊的那一次記在 history');
  const list = RT.overlayRetakes(P.project);
  assert.equal(list.length, 1, '只有一條新錄音（舊的拿掉了）');
  assert.match(list[0].file, new RegExp(`take-${b.n}\.wav$`));
  const words = JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8'));
  assert.deepEqual(words.filter((w) => w.start >= 3.4 && w.start < 7).map((w) => w.text), ['第二次'], '逐字稿換成第二次的詞（不是疊兩層）');
  // 整批還原：回到套用前（第一次還是套用中、第二次回到待套用）
  RT.undoLast(P);
  assert.equal(st().status, 'pending');
  assert.equal(st().applied.retake.take, a.n);
  assert.equal(RT.overlayRetakes(P.project)[0].file.endsWith(`take-${a.n}.wav`), true, 'build 用回第一次');
  // 刪掉重錄選的那一次 → 回到已套用
  RT.deleteTake(P, id, b.n);
  assert.equal(st().status, 'applied');
  assert.equal(st().use, a.n);
});

test('已經套用的一處連上下句一起重錄（＋ 一起錄）：舊的照常播到新的套用才換掉；整批還原回到套用前；還原新的那一處＝舊的放回待套用', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P } = toneProject(t);
  const S = () => JSON.parse(fs.readFileSync(RT.stateFile(P.project), 'utf8')).items;
  const listed = (id) => RT.listItems(P).items.find((x) => x.id === id);
  const words = () => JSON.parse(fs.readFileSync(path.join(P.project, 'work', 'transcript.json'), 'utf8')).filter((w) => w.start >= 7.3 && w.start < 13.2).map((w) => w.text);
  // #3 先補錄、套用
  const one = RT.addManual(P, { from: 3, to: 3 });
  const a = await RT.addTake(P, one, takeWav(P.project, 2.3), { transcribe: async () => ({ words: [{ text: '只錄第三句', start: 0.1, end: 2.2 }] }) });
  RT.decide(P, one, { action: 'retake', use: a.n });
  await RT.applyPending(P, deps);
  assert.equal(S()[one].status, 'applied');
  assert.deepEqual(words(), ['只錄第三句', '這兩個工具到官網下載桌面版']);
  // ＋下一句：範圍 #3–#4，已經套用的 #3 收進來但照常播（以前收不進來，新的套用後兩層一起播）
  RT.checkApplied(P, { from: 3, to: 4 });   // 整個包住：不擋
  const two = RT.addManual(P, { from: 3, to: 4 });
  assert.deepEqual(RT.mergeInto(P, two), [one]);
  assert.equal(S()[one].status, 'applied', '還沒錄新的：舊的還是套用中');
  assert.equal(RT.overlayRetakes(P.project).length, 1, 'build 還放舊的那一條');
  assert.ok(!listed(one), '舊的那一處收起來（不列）');
  assert.deepEqual(listed(two).replaces, [{ id: one, ns: [3], done: false }], '新的那一處看得到會換掉 #3');
  // 錄好、套用：舊的換掉（還原舊的再套新的，不疊兩層）
  const b = await RT.addTake(P, two, takeWav(P.project, 5.2), { transcribe: async () => ({ words: [{ text: '第三句', start: 0.1, end: 2.4 }, { text: '連第四句', start: 2.6, end: 5.1 }] }) });
  RT.decide(P, two, { action: 'retake', use: b.n });
  const r = await RT.applyPending(P, deps);
  assert.deepEqual(r.applied, [two]);
  assert.equal(S()[one].applied, undefined);
  assert.equal(S()[one].mergedInto, two);
  assert.equal(S()[one].replaced.use, a.n, '記著原本用哪一次');
  assert.equal(S()[one].history.at(-1).retake.take, a.n);
  const list = RT.overlayRetakes(P.project);
  assert.deepEqual(list.map((x) => x.id), [two], '只剩新的那一條');
  assert.deepEqual(words(), ['第三句', '連第四句'], '逐字稿是新錄音的詞（不是兩層）');
  assert.deepEqual(listed(two).replaces, [{ id: one, ns: [3], done: true }]);
  // 整批還原：回到套用前（#3 套用中、收在新的那一處裡；新的那一處待套用）
  RT.undoLast(P);
  assert.equal(S()[one].status, 'applied');
  assert.equal(S()[two].status, 'pending');
  assert.deepEqual(RT.overlayRetakes(P.project).map((x) => x.id), [one]);
  await RT.applyPending(P, deps);
  // 還原新的那一處：#3 放回清單、待套用（用回原本那一次），按套用就回到原本
  const v = RT.revertItem(P, two, deps);
  assert.deepEqual(v.restored, [one]);
  assert.equal(listed(one).state.status, 'pending');
  assert.equal(listed(one).state.use, a.n);
  assert.equal(RT.overlayRetakes(P.project).length, 0);
  await RT.applyPending(P, deps);
  assert.deepEqual(RT.overlayRetakes(P.project).map((x) => x.id), [one]);
  assert.deepEqual(words(), ['只錄第三句', '這兩個工具到官網下載桌面版']);
});

test('只包到已經套用的補錄的一部分：「＋ 一起錄」、匯入先擋；剪輯台選的幾句套用時跳過（不疊兩層）；已套用的不能「－ 不一起錄」', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P } = toneProject(t);
  const S = () => JSON.parse(fs.readFileSync(RT.stateFile(P.project), 'utf8')).items;
  const pair = RT.addManual(P, { from: 3, to: 4 });
  const a = await RT.addTake(P, pair, takeWav(P.project, 5.2), { transcribe: async () => ({ words: [{ text: '第三第四', start: 0.1, end: 5.1 }] }) });
  RT.decide(P, pair, { action: 'retake', use: a.n });
  await RT.applyPending(P, deps);
  assert.throws(() => RT.checkApplied(P, { from: 4, to: 5 }), /#3–#4 已經套用了補錄，這個範圍只包到它的一部分/);
  assert.throws(() => RT.shrinkItem(P, pair, 'last'), /要連上下句一起重錄按「＋ 一起錄」/);
  // 剪輯台選 #4–#5 按補錄（沒有一起錄的檢查）：錄好選用，套用時跳過、說原因
  const sel = RT.addManual(P, { from: 4, to: 5 });
  const b = await RT.addTake(P, sel, takeWav(P.project, 5.2), { transcribe: async () => ({ words: [{ text: '第四第五', start: 0.1, end: 5.1 }] }) });
  RT.decide(P, sel, { action: 'retake', use: b.n });
  const r = await RT.applyPending(P, deps);
  assert.deepEqual(r.applied, []);
  assert.equal(r.skipped[0].id, sel);
  assert.match(r.skipped[0].why, /#3–#4 已經套用了補錄/);
  assert.equal(S()[sel].status, 'pending', '留著，範圍改好再套用');
  assert.deepEqual(RT.overlayRetakes(P.project).map((x) => x.id), [pair]);
});

test('匯入的錄音包住已經套用的補錄：收進來、套用時換掉；只包到一部分就擋', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P } = toneProject(t);
  const one = RT.addManual(P, { from: 4, to: 4 });
  const a = await RT.addTake(P, one, takeWav(P.project, 2.3), { transcribe: async () => ({ words: [{ text: '第四句', start: 0.1, end: 2.2 }] }) });
  RT.decide(P, one, { action: 'retake', use: a.n });
  await RT.applyPending(P, deps);
  const file = (name, sec) => { const f = path.join(P.project, name); fs.writeFileSync(f, takeWav(P.project, sec)); return f; };
  // 錄了 #4–#5：包住 #4
  const r = await RT.importTake(P, file('0_11.wav', 5.2), { transcribe: async () => ({ words: [{ text: '這兩個工具到官網下載桌面版確認沒問題後直接跟 AI 說', start: 0, end: 5 }] }) });
  assert.deepEqual(r.cues.map((c) => c.n), [4, 5]);
  assert.deepEqual(r.replacing.map((x) => x.ns), [[4]]);
  assert.ok(!RT.listItems(P).items.some((x) => x.id === one), '#4 收進匯入的那一處');
  await RT.applyPending(P, deps);
  assert.deepEqual(RT.overlayRetakes(P.project).map((x) => x.id), [r.id], '換掉，不疊兩層');
  // 再錄 #5–#6：只包到 #4–#5 的一部分 → 擋
  await assert.rejects(RT.importTake(P, file('0_14.wav', 5.2), { transcribe: async () => ({ words: [{ text: '確認沒問題後直接跟 AI 說① 一套裝好的 AI 剪輯環境', start: 0, end: 5 }] }) }), /#4–#5 已經套用了補錄/);
});

// ---------- 114 匯入錄好的音檔 ----------
test('匯入：檔名＝完成影片的時間（0_29、0-29、0:29、1851＝18:51、001＝0:01、1_02_03；秒數超過 59 不算）', () => {
  const cases = { '0_29': 29, '0-29': 29, '0:29': 29, '1851': 1131, '001': 1, '0_01': 1, '1_02_03': 3723, '12': 12, '7.5': 7.5 };
  for (const [s, v] of Object.entries(cases)) assert.equal(RT.parseAt(s), v, s);
  for (const s of ['1875', '0_75', '1299', 'abc', '', null]) assert.equal(RT.parseAt(s), null, String(s));
});

test('匯入：聽寫的字對到哪幾句（局部對齊）；開頭少講幾個字＝只換一部分；離指定時間太遠找不到', () => {
  const whole = RT.matchCues(cues, '因為規則是寫在專案的文件裡', 4);
  assert.deepEqual(whole.cues.map((c) => c.n), [2]);
  assert.equal(whole.i0, 0); assert.equal(whole.tailSkip, 0);
  const part = RT.matchCues(cues, '寫在專案的文件裡', 5);
  assert.deepEqual(part.cues.map((c) => c.n), [2]);
  assert.equal(part.i0, 5, '前面「因為規則是」沒講');
  const two = RT.matchCues(cues, '這兩個工具到官網下載桌面版確認沒問題後', 13);
  assert.deepEqual(two.cues.map((c) => c.n), [4, 5]);
  assert.ok(two.tailSkip >= 3, `第 5 句後面沒講（${two.tailSkip}）`);
  const typo = RT.matchCues(cues, '這堂課會分成7個章節', 20);   // 聽寫寫法不同也對得到
  assert.deepEqual(typo.cues.map((c) => c.n), [7]);
  assert.equal(RT.matchCues(cues, '這堂課會分成七個章節', 60), null, '指定時間前後 20 秒沒有字幕');
});

test('匯入：整理（拿掉頭上的按鍵聲、中間長停頓縮短）→ 對到字幕 → 疊上去、選用；只講到一句的後半＝只換那一半；檔名看不懂、時間對不到就擋', { skip: !hasFfmpeg && '沒有 ffmpeg' }, async (t) => {
  const { P, items } = toneProject(t);
  // 手機錄音：0.2–0.4 秒按鍵聲，1.5–3.2、4.2–5.9 秒講話（中間停 1 秒），6.5 秒結束
  const phone = (name) => {
    const f = path.join(P.project, name);
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='sin(2*PI*330*t)*0.1*(between(t,0.2,0.4)+between(t,1.5,3.2)+between(t,4.2,5.9))':s=48000:d=6.5`, '-ac', '1', '-c:a', 'pcm_s16le', f]);
    return f;
  };
  let said = '因為規則是寫在專案的文件裡';
  const transcribe = async () => ({ words: [{ text: said, start: 0, end: 3 }] });
  const r = await RT.importTake(P, phone('0_04.wav'), { transcribe });
  assert.equal(r.at, 4);
  assert.deepEqual(r.cues.map((c) => c.n), [2]);
  assert.equal(r.part, null, '整句都講了');
  assert.equal(r.tidy.gaps, 1, '中間停 1 秒縮短');
  assert.ok(Math.abs(r.tidy.before - 6.5) < 0.05 && Math.abs(r.tidy.after - 4.3) < 0.1, `按鍵聲拿掉、停頓縮成 0.25 秒（${r.tidy.before} → ${r.tidy.after}）`);
  assert.equal(r.take.overlay, true, `放進原本的位置（${JSON.stringify(r.take)}）`);
  const it = RT.listItems(P).items.find((x) => x.id === r.id);
  assert.equal(r.id, items[0].id, '這一句已經列在清單上（聲音檢查找到的）：錄音加在同一處');
  assert.equal(it.state.action, 'retake'); assert.equal(it.state.status, 'pending', '選用、待套用'); assert.equal(it.state.use, r.take.n);
  // 只講後半句：只換那一半，前面「因為規則是」留原本的聲音
  said = '寫在專案的文件裡';
  const p = await RT.importTake(P, phone('x.wav'), { at: '0:05', transcribe });
  assert.ok(p.part && p.part.from > 3.6 && p.part.from < 6.5 && p.part.to === 7, `只換後半（${JSON.stringify(p.part)}）`);
  assert.equal(p.keep.head, '因為規則是');
  assert.notEqual(p.id, r.id, '和整句的那一處分開');
  const pi = RT.listItems(P).items.find((x) => x.id === p.id);
  assert.equal(pi.part.text, '寫在專案的文件裡');
  assert.equal(pi.why, '匯入 x.wav');
  // 擋下來的
  await assert.rejects(RT.importTake(P, phone('abc.wav'), { transcribe }), /不知道「abc\.wav」要換哪裡/);
  await assert.rejects(RT.importTake(P, phone('5_00.wav'), { transcribe }), /對不到字幕/);
  await assert.rejects(RT.importTake(P, phone('0_04.wav'), { at: '1:75', transcribe }), /看不懂時間/);
});
