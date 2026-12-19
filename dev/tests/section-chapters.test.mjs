// 106 講稿的 ### 也當章節：章節空檔、補停頓、01 章節卡（只有 shared/setting.json 的 sectionChapters 列到的專案）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';

const imp = (f) => import(pathToFileURL(path.join(TEMPLATE, 'tools', 'lib', f)).href);
const S = await imp('section-chapters.mjs'), T = await imp('transcript-map.mjs'), C = await imp('rough/cuts.mjs'), N = await imp('rough/ngscan.mjs');
const { cutpointsFromV1 } = await imp('rough/cutpoints.mjs'), { roughToSource } = await imp('rough/verify.mjs'), { chapterSegments } = await imp('scaffold.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'section-ch-'));

const MD = ['## 開場｜一個月寫完一本書', '', '我先講開場', '', '### 沒有萬用指令，範例只是模板', '這幾年我去過許多企業', '', '## 三家 AI 差在哪', '', '---', '', '### ① 三家都有三種型態：網頁版、桌面版', '接下來跟大家分享', '```', '### 這是程式碼', '```', '### ② 為什麼比較強？看你給它什麼', '因為工具不同', '## 小結｜選一款，深入去用', '回到開頭'].join('\n');

test('開關：資料夾名稱開頭對得上才算；off 拿掉；空的丟錯；其他設定留著', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'setting.json'), '{"agents":4}');
  assert.equal(S.sectionChaptersOn('projects/ppa-01-1_x', d), false);
  assert.deepEqual(S.saveSectionChapters(d, 'ppa-0, ppa-1').list, ['ppa-0', 'ppa-1']);
  assert.equal(S.sectionChaptersOn('projects/ppa-01-1_x', d), true);
  assert.equal(S.sectionChaptersOn('projects/ppa-短影片1', d), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'setting.json'), 'utf8')).agents, 4);
  S.saveSectionChapters(d, 'off');
  assert.equal(S.sectionChaptersOn('projects/ppa-01-1_x', d), false);
  assert.throws(() => S.saveSectionChapters(d, ''), /--section-chapters 要寫/);
});

test('標題：去掉 ①、「小結｜」，從第一個逗號或問號拆成章名和副標；有冒號的照原本', () => {
  assert.equal(S.cardTitle('沒有萬用指令，範例只是模板'), '沒有萬用指令：範例只是模板');
  assert.equal(S.cardTitle('① 三家都有三種型態：網頁版、桌面版'), '三家都有三種型態：網頁版、桌面版');
  assert.equal(S.cardTitle('小結｜選一款，深入去用'), '選一款：深入去用');
  assert.equal(S.cardTitle('② 為什麼比較強？看你給它什麼'), '為什麼比較強？：看你給它什麼');
  assert.equal(S.cardTitle('AI 的答案為什麼會錯'), 'AI 的答案為什麼會錯');
});

test('講稿：### 也是章節；## 緊接 ### 只留 ### 那張；程式碼區塊不動；行數不變', () => {
  const out = S.sectionsAsChapters(MD);
  assert.equal(out.split('\n').length, MD.split('\n').length);
  assert.deepEqual(N.scriptChapters(out).chapters.map((c) => c.title), ['一個月寫完一本書', '沒有萬用指令：範例只是模板', '三家都有三種型態：網頁版、桌面版', '為什麼比較強？：看你給它什麼', '選一款：深入去用']);
  assert.deepEqual(N.scriptChapters(MD).chapters.map((c) => c.title), ['開場｜一個月寫完一本書', '三家 AI 差在哪', '小結｜選一款，深入去用'], '沒開的專案照舊只認 ##');
});

test('章節位置：旁白檔名和標題一樣、或第一句落在某支的開頭 → 接縫的秒數；不然 null', () => {
  const clips = [{ start: 0, end: 100, file: 'assets/camera/真人錄影.mp4' }, { start: 100, end: 160, file: 'assets/voice/① 婉拒信寫得到位，但藏著問題.mp3' }, { start: 160, end: 300, file: 'assets/camera/真人錄影.mp4', src: [100, 240] }];
  assert.equal(S.chapterEdge({ title: '婉拒信寫得到位：但藏著問題', t: 0.4 }, clips), 100, '逐字稿對錯地方也照檔名');
  assert.equal(S.chapterEdge({ title: '小結', t: 161.2 }, clips), 160);
  assert.equal(S.chapterEdge({ title: '中間的章', t: 220 }, clips), null);
});

test('chapterKeep：從某支開頭開始的只看接縫旁邊；不是的挑第一句旁邊最長的停頓；沒給 edge 照舊', () => {
  const sil = [[99.8, 100.1], [104, 104.2], [218, 219.4], [222, 222.1]];
  const [a] = C.chapterKeep([{ t: 100.4, edge: 100 }], sil, 0.15);
  assert.deepEqual(a.sil, [99.8, 100.1]);
  const [b] = C.chapterKeep([{ t: 219.6, edge: null }], sil, 0.15);
  assert.deepEqual(b.sil, [218, 219.4]);
  assert.equal(C.chapterKeep([{ t: 160, edge: 160 }], sil, 0.15)[0].none, true, '接縫旁邊沒有停頓：不往後找');
  assert.deepEqual(C.chapterKeep([{ t: 219.6 }], sil, 0.15)[0].sil, [222, 222.1], '沒開的專案照舊');
});

test('剪輯清單已經手動補過 ### 的：第一句只寫前幾個字、時間差一點也認得，不重複補', () => {
  const c = { title: '沒有萬用指令：範例只是模板', first: '這幾年我去過許多企業分享自己的經驗', t: 147.5 };
  assert.equal(N.sameChapter({ title: '沒有萬用指令，範例只是模板', first: '別的', t: 10 }, c), true);
  assert.equal(N.sameChapter({ title: '自己取的章名', first: '這幾年我去過', t: 10 }, c), true);
  assert.equal(N.sameChapter({ title: '自己取的章名', first: '對不到', t: 148.9 }, c), true);
  assert.equal(N.sameChapter({ title: '別章', first: '因為 ChatGPT', t: 300 }, c), false);
});

test('補停頓記進 v1：字幕、剪接點、黑畫面檢查都照它換算；落在剪掉的範圍就接在前一段後面', () => {
  const v1 = { version: '1', chunks: [[0, 300, 1], [300, 330, 99999], [330, 600, 1]] };
  const inside = S.padV1(v1, [{ at: 5, dur: 2, from: 4.8 }], 30);
  assert.deepEqual(inside.chunks, [[0, 150, 1], [150, 300, 1], [300, 330, 99999], [330, 600, 1]]);
  assert.deepEqual(inside.pads, [{ at: 150, frames: 60, from: 144 }]);
  assert.deepEqual(T.keptSegments(inside, 30).map((k) => k.at), [0, 7, 12]);
  const m = T.mapWords([{ text: '前句', start: 4, end: 5.4 }, { text: '這', start: 4.85, end: 4.95 }, { text: '章', start: 5.2, end: 5.5 }], inside, 30).words;
  assert.equal(m[0].end, 5, '前一句不跨過停頓');
  assert.ok(m[1].start >= 7 && m[1].end <= 7.2 + 1e-6, '標在停頓裡的詞排到停頓後面');
  assert.equal(+m[2].start.toFixed(3), 7.2);
  const cp = cutpointsFromV1(inside, 30);
  assert.deepEqual([cp.errors, cp.cuts.map((c) => c.at), cp.keptSec], [[], [12], 21]);
  assert.equal(roughToSource(inside, 30, 6), +(149 / 30).toFixed(3), '補的停頓對到前一段最後一格');
  assert.equal(roughToSource(inside, 30, 8), 6);
  assert.deepEqual(S.padV1(v1, [{ at: 10.5, dur: 1, from: 10.5 }], 30).pads, [{ at: 300, frames: 30, from: 315 }]);
  assert.equal(S.padV1(v1, [], 30), v1);
});

test('01 章節卡：### 也當章節的專案不到 3 分鐘也用 01；其他專案照舊用 02', () => {
  const cues = [{ n: 1, start: 0, end: 5, text: 'a' }, { n: 2, start: 8, end: 12, text: 'b' }], ch = [{ n: 2, title: '沒有萬用指令：範例只是模板' }];
  const on = chapterSegments(ch, cues, { videoDur: 90, sectionChapters: true }).segs[0];
  assert.deepEqual([on.scene, on.at, on.slots], ['chapter', '#2', { num: '01', title: '沒有萬用指令', sub: '範例只是模板' }]);
  assert.equal(chapterSegments(ch, cues, { videoDur: 90 }).segs[0].scene, 'chapter-tag');
});

test('padRough：補定格＋靜音，影片和聲音一樣長、補的地方沒有聲音', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 && '需要 ffmpeg' }, async () => {
  const d = tmp(), a = path.join(d, 'a.mp4'), b = path.join(d, 'b.mp4');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', a]);
  await S.padRough(a, b, [{ frame: 30, frames: 45 }, { frame: 90, frames: 15 }], { fps: 30 });
  const durs = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=duration', '-of', 'csv=p=0', b], { encoding: 'utf8' }).stdout.trim().split(/\s+/).map(Number);
  for (const x of durs) assert.ok(Math.abs(x - 6) < 0.08, String(durs));
  const sil = [...spawnSync('ffmpeg', ['-hide_banner', '-i', b, '-af', 'silencedetect=n=-40dB:d=0.3', '-vn', '-f', 'null', '-'], { encoding: 'utf8' }).stderr.matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  assert.equal(sil.length, 2, JSON.stringify(sil));
  assert.ok(Math.abs(sil[0][0] - 2.5) < 0.06 && Math.abs(sil[0][1] - 1.5) < 0.1 && Math.abs(sil[1][0] - 5) < 0.06, JSON.stringify(sil));
});
