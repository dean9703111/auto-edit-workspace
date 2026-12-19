// 109：字幕沒對上聲音（ppa-01-1 9:46 到片尾早約 1 秒；ppa-01-2、01-3 每句早約 0.34 秒）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = new URL('../../shared/template/tools/', import.meta.url);
const S = await import(new URL('lib/caption-sync.mjs', T));
const { judge } = await import(new URL('qc.mjs', T));

// 30 句，每句長短不一、句間停 0.3 秒；第 15 句之前是換章的長停頓（3 秒）
const LEN = [1.7, 2.3, 1.2, 2.9, 1.5, 2.1, 3.2, 1.4, 2.6, 1.9];
const speech = []; { let t = 0.2; for (let i = 0; i < 30; i++) { if (i === 15) t += 2.7; speech.push([+t.toFixed(2), +(t + LEN[i % 10]).toFixed(2)]); t += LEN[i % 10] + 0.3; } }
const pauses = S.pausesOf(speech), WORDS = '天地玄黃宇宙洪荒日月盈昃辰宿列張寒來暑往秋收冬藏閏餘';
const cuesAt = (off) => speech.map(([a], i) => ({ n: i + 1, text: `${WORDS[i % 26]}${WORDS[(i * 7 + 3) % 26]}第${i}句`, start: +(a + off(i)).toFixed(3), end: +((speech[i + 1]?.[0] ?? speech[i][1]) + (speech[i + 1] ? off(i + 1) : 0)).toFixed(3) }));

test('整段偏了：長停頓後早 1 秒的抓得到、報出句號和方向；對得上、固定早 0.3 秒、零星一句錯的不報', () => {
  const bad = cuesAt((i) => (i >= 15 ? -1 - (i % 3) * 0.1 : 0)), runs = S.driftRuns(bad, pauses);
  assert.equal(runs.length, 1);
  assert.ok(runs[0].from >= 13 && runs[0].from <= 16 && runs[0].to === 29, JSON.stringify(runs));
  assert.ok(Math.abs(runs[0].shift + 1.1) < 0.2);
  assert.match(S.driftText(bad, runs[0], 'projects/x'), /字幕沒對上聲音：#\d+–#30（.*整段比聲音早約 1\.\d 秒.*srt-check --project projects\/x --fix/);
  assert.equal(S.driftRuns(cuesAt((i) => (i >= 15 ? 0.9 : 0)), pauses)[0].shift > 0, true, '晚的也抓');
  for (const off of [() => 0, () => -0.3, (i) => (i === 20 ? -1 : 0)]) assert.deepEqual(S.driftRuns(cuesAt(off), pauses), []);
  assert.deepEqual(S.driftRuns(bad, []), [], '量不出停頓就不判');
});

const wordsOf = (cues, starts) => cues.flatMap((c, k) => [...c.text].map((x, i) => ({ text: x, start: +(starts[k] + i * 0.2).toFixed(3), end: +(starts[k] + i * 0.2 + 0.18).toFixed(3), id: `w${k}-${i}` })));

test('校正：字幕挪到開口、文字不動；逐字稿的詞一起對，前面沒偏的不動，順序不倒退', () => {
  const bad = cuesAt((i) => (i >= 15 ? -1.1 : 0)), real = speech.map((s) => s[0]);
  const heard = wordsOf(bad, real);
  const fixed = S.fixCues(bad, S.cueStarts(bad, heard, real), speech);
  assert.deepEqual(fixed.changed.map((x) => x.n), Array.from({ length: 15 }, (_, i) => i + 16));
  fixed.rows.forEach((r, i) => assert.ok(Math.abs(r.start - real[i]) < 0.06, `#${r.n}`));
  fixed.rows.forEach((r, i, a) => assert.ok(r.end > r.start && (!a[i + 1] || r.end <= a[i + 1].start + 1e-9), `#${r.n} 不重疊`));
  const words = wordsOf(bad, bad.map((c) => c.start)), w = S.retimeWords(words, heard);
  assert.ok(w.moved > 0);
  w.words.forEach((x, i) => { assert.ok(Math.abs(x.start - heard[i].start) < 0.06, x.id); assert.equal(x.id, words[i].id); if (i) assert.ok(x.start > w.words[i - 1].start); });
  assert.equal(S.retimeWords(heard, heard).moved, 0);
});

test('只有一句差很多、起點旁邊就是停頓：開頭的字沒聽出來 → 用停頓後的開口，不挪過頭', () => {
  const cues = cuesAt((i) => (i === 8 ? -0.3 : 0)), real = speech.map((s) => s[0]), heardAt = real.map((t, i) => (i === 8 ? t + 0.57 : t));
  const r = S.fixCues(cues, heardAt, speech);
  assert.ok(Math.abs(r.rows[8].start - real[8]) < 0.01, String(r.rows[8].start - real[8]));
});

test('開口的字夾在兩個停頓中間：用前面的開口，不吸到後面那個停頓', () => {
  const c = [{ n: 1, start: 0.4, end: 3, text: '只有客戶' }];
  assert.deepEqual(S.cueStarts(c, [{ text: '只', start: 0.95, end: 1 }, { text: '有', start: 1.1, end: 1.2 }], [0.7, 1.27]), [0.7]);
});

test('固定早一點點：整集都落在上一句尾音 → 挪到開口、上一句跟著延、第一個詞一起挪；只有一句這樣不動', () => {
  const early = cuesAt((i) => (i ? -0.38 : 0)), r = S.snapLead(early, pauses);
  assert.equal(r.moved.length, 29, '第 1 句不動，其餘都挪（含換章停頓後那一句）');
  r.rows.slice(1).forEach((x, i) => { assert.ok(Math.abs(x.start - speech[i + 1][0]) < 0.01, `#${x.n}`); });
  assert.equal(r.rows[3].end, r.rows[4].start);
  const w = S.leadWords(wordsOf(early, early.map((c) => c.start)).filter((x) => x.id.endsWith('-0')), r.moved);
  assert.equal(w.moved, 29);
  assert.deepEqual(S.snapLead(cuesAt((i) => (i === 8 ? -0.38 : 0)), pauses).moved, []);
});

test('whisper-cli 的一片：中文字拆成兩個 token 也接得回來；[_BEG_] 這類不算', () => {
  const han = Buffer.from('聲');
  const tok = (b, t) => Buffer.concat([Buffer.from('{"text":"'), b, Buffer.from(`","t_dtw":${t},"offsets":{"from":0}}`)]);
  const buf = Buffer.concat([Buffer.from('{"transcription":[{"tokens":['), tok(Buffer.from('[_BEG_]'), 0), Buffer.from(','), tok(han.subarray(0, 2), 50), Buffer.from(','), tok(han.subarray(2), 60), Buffer.from(','), tok(Buffer.from('音'), 80), Buffer.from(']}]}')]);
  assert.deepEqual(S.tokensOf(buf), [{ text: '聲', at: 0.5 }, { text: '音', at: 0.8 }]);
});

test('srt-check：預設只看不改；--fix 一起改字幕時間和逐字稿、留備份、文字不動；改完再跑沒有要改的', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap109-')), work = path.join(dir, 'work');
  fs.mkdirSync(work);
  try {
    const bad = cuesAt((i) => (i >= 15 ? -1.1 : 0)), real = speech.map((s) => s[0]), log = [];
    const st = (t) => new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace('.', ',');
    const srt = `${bad.map((c) => `${c.n}\n${st(c.start)} --> ${st(c.end)}\n${c.text}`).join('\n\n')}\n`;
    fs.writeFileSync(path.join(work, 'rough.srt'), srt); fs.writeFileSync(path.join(work, 'rough.mp4'), '');
    fs.writeFileSync(path.join(work, 'transcript.json'), JSON.stringify(wordsOf(bad, bad.map((c) => c.start))));
    const hear = async () => ({ heard: wordsOf(bad, real), onsets: real, speech, dur: speech.at(-1)[1] + 0.3 });
    const opt = { hear, log: (...a) => log.push(a.join(' ')) };
    assert.equal((await S.srtCheck({ project: dir }, opt)).written, false);
    assert.equal(fs.readFileSync(path.join(work, 'rough.srt'), 'utf8'), srt);
    assert.match(log.at(-1), /⚠ .*沒對上的 15 句.*--fix/);
    assert.equal((await S.srtCheck({ project: dir }, { ...opt, fix: true })).written, true);
    const now = fs.readFileSync(path.join(work, 'rough.srt'), 'utf8');
    assert.equal(now.replace(/.*-->.*/g, ''), srt.replace(/.*-->.*/g, ''));
    assert.equal(fs.readdirSync(work).filter((f) => f.includes('.bak-sync-')).length, 2);
    await S.srtCheck({ project: dir }, opt);
    assert.match(log.at(-1), /^✓ 字幕 30 句：和聲音沒對上的 0 句/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('qc final：整段偏掉是 ✖、對得上是 ✓、量不出來不出現', () => {
  const at = (capDrift) => judge({ width: 1920, height: 1080, fps: 30, hasAudio: true, dur: 10, expected: 10, items: [], cuts: [], capDrift }).checks.filter((c) => c.key === 'sync');
  assert.equal(at(['字幕沒對上聲音：#1–#6'])[0].level, 'error');
  assert.equal(at([])[0].level, 'ok');
  assert.deepEqual(at(null), []);
});
