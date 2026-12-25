// 122 還沒錄音先做旁白的動畫：分塊、草稿檢查、照字換到正式字幕、整條 make → fill → apply（不用電腦語音，CI 的 Windows 也能跑）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scriptRows, blocksOf, parseScenes, carry, diffText, splitSilence, PRE_DIR } from '../../shared/template/tools/lib/pre.mjs';
import { sectionChaptersOn, isPre, PRE_NOTE } from '../../shared/template/tools/lib/section-chapters.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(ROOT, 'shared', 'template', 'tools');
const node = (tool, ...args) => spawnSync(process.execPath, [path.join(TOOL, tool), ...args], { encoding: 'utf8', timeout: 120000 });

const SCRIPT = `## 開場｜先說結論

大家好，今天來聊怎麼整理檔案

我們先看一個例子，等一下再說做法

## ① 為什麼會亂：檔案散在各處

因為每個人存檔的習慣都不一樣

有人存在桌面，有人存在雲端，也有人直接放在信件裡

等到要用的時候，誰都不知道哪一份才是最新的

接下來打開資料夾給大家看

這裡有三個檔名幾乎一樣的檔案
`;
const MARKS = [
  { text: '大家好，今天來聊怎麼整理檔案', who: '講者' }, { text: '我們先看一個例子，等一下再說做法', who: '講者' },
  { text: '因為每個人存檔的習慣都不一樣', who: '旁白' }, { text: '有人存在桌面，有人存在雲端，也有人直接放在信件裡', who: '旁白' },
  { text: '等到要用的時候，誰都不知道哪一份才是最新的', who: '旁白' },
  { text: '接下來打開資料夾給大家看', who: '旁白', shot: '1-1-01_資料夾.mov' }, { text: '這裡有三個檔名幾乎一樣的檔案', who: '旁白', shot: '1-1-01_資料夾.mov' },
];

test('講稿分成講者、旁白、錄影三種塊；太短的旁白併進旁邊的錄影', () => {
  const rows = scriptRows(SCRIPT, MARKS), secs = rows.map((r) => r.text.length / 4.4);
  assert.deepEqual(blocksOf(rows, secs).map((b) => b.kind), ['talk', 'voice', 'shot']);
  const short = [{ text: '好', sec: 1, h2: 'a', h3: '', who: '旁白', shot: '' }, { text: '打開資料夾', sec: 1, h2: 'a', h3: '', who: '旁白', shot: 'x.mov' }];
  assert.deepEqual(blocksOf(short, [0.6, 4]).map((b) => b.kind), ['shot']);
  assert.ok(scriptRows(SCRIPT, MARKS.slice(1)).some((r) => r.unknown), '標記檔裡沒有的句子要標出來');
});

test('分鏡草稿：id、範圍、重疊、漏掉的句子都要擋', () => {
  const spans = [{ kind: 'talk', from: 1, to: 2 }, { kind: 'voice', from: 3, to: 6 }], story = { say: 's', idea: 'i' };
  const good = parseScenes([{ id: 'c01', title: '短章名' }, { id: 'x0101', from: '#3', to: '#5', story }, { id: 'x0102', from: '#5', to: '#6e', story }], spans);
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.scenes.map((s) => [s.id, s.type, s.design, s.layout]), [['x0101', 'custom', true, 'fullscreen'], ['x0102', 'custom', true, 'fullscreen']]);
  assert.deepEqual(good.chapters.get('c01'), { title: '短章名' });
  const errs = (list) => parseScenes(list, spans).errors.join('\n');
  assert.match(errs([{ id: 'a1', from: '#3', to: '#6e', story }]), /id 要寫/);
  assert.match(errs([{ id: 'x0101', from: '#1', to: '#4', story }]), /不在同一塊旁白/);
  assert.match(errs([{ id: 'x0101', from: '#3', to: '#5', story }]), /#5、#6 沒有畫面/);
  assert.match(errs([{ id: 'x0101', from: '#3', to: '#6e', story }, { id: 'x0102', from: '#5', to: '#6e', story }]), /重疊/);
  assert.match(errs([{ id: 'x0101', from: '#3@詞', to: '#6e', story }]), /from 要寫/);
});

test('照字換到正式字幕：句號跟著字走，字變了、沒錄到的列出來', () => {
  const cue = (list) => list.map((text, i) => ({ n: i + 1, start: i * 3, end: i * 3 + 2.8, text }));
  const old = cue(['大家好今天聊整理檔案', '因為每個人存檔的習慣都不一樣', '有人存在桌面有人存在雲端', '等到要用的時候不知道哪一份最新', '這樣很容易出錯', '最後補充一個小提醒']);
  const real = cue(['大家好今天聊整理檔案', '先講一個我自己的故事', '因為每個人存檔的習慣都不一樣', '有人存在桌面有人存在雲端', '等到真的要用的時候不知道哪一份最新', '這樣很容易出錯']);
  const plan = { scenes: [{ id: 'x0101', design: true, from: '#2', to: '#4', anchor: '因為每個人' }, { id: 'x0102', design: true, from: '#4', to: '#5e', anchor: '等到要用的' }, { id: 'x0103', design: true, from: '#6', to: '#6e', anchor: '最後補充' }] };
  const r = carry(plan, old, real);
  assert.deepEqual(r.scenes.map((s) => [s.id, s.from, s.to]), [['x0101', '#3', '#5'], ['x0102', '#5', '#6e']]);
  assert.deepEqual(r.changed.map((c) => c.id), ['x0102']);
  assert.deepEqual(r.lost.map((c) => c.id), ['x0103']);
});

test('字變了只印不一樣的那一截', () => {
  assert.deepEqual(diffText('把提示詞放進每個專案當中嗎', '把提示詞一個一個放進每個專案嗎'), ['把提示詞【放進每個專案當中】嗎', '把提示詞【一個一個放進每個專案】嗎']);
  assert.deepEqual(diffText('前面', '前面多一句'), ['前面【】', '前面【多一句】']);
});

test('一次念好幾句的聲音照靜音切開', () => {
  const sr = 1000, loud = (n) => Array(n).fill(5000), quiet = (n) => Array(n).fill(0);
  const x = Int16Array.from([...quiet(50), ...loud(300), ...quiet(200), ...loud(100), ...quiet(1200), ...loud(400), ...quiet(1200)]);
  assert.deepEqual(splitSilence(x, { sr }).map((c) => c.length), [600, 400], '句子中間 0.2 秒的停頓不切');
});

test('預製/ 裡的章節規則跟著專案', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pre122-'));
  fs.writeFileSync(path.join(d, 'setting.json'), '{"sectionChapters":["ppa-0"]}');
  assert.equal(sectionChaptersOn(path.join('projects', 'ppa-04-1_x', PRE_DIR), d), true);
  assert.equal(sectionChaptersOn(path.join('projects', 'other', PRE_DIR), d), false);
  fs.rmSync(d, { recursive: true, force: true });
});

test('整條：make → fill → build → apply，再改講稿重排', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('沒有 ffmpeg');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pre122-')), project = path.join(tmp, 'demo'), D = path.join(project, PRE_DIR), pre = (...a) => node('pre.mjs', ...a, '--project', project);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, '講稿.md'), SCRIPT);
  fs.writeFileSync(path.join(project, '口播分段.json'), JSON.stringify(MARKS));
  let r = pre('make', '--voice', 'none');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const spans = JSON.parse(fs.readFileSync(path.join(D, 'work', '分段.json'), 'utf8')), v = spans.find((s) => s.kind === 'voice');
  assert.deepEqual(spans.map((s) => s.kind), ['talk', 'voice', 'shot']);
  assert.match(fs.readFileSync(path.join(D, 'work', '分段.md'), 'utf8'), /★ 旁白/);
  assert.ok(!fs.existsSync(path.join(project, 'work')), '不能動正式的 work/');

  // 收分鏡：漏一句要擋，寫對才進 plan.json
  const drafts = path.join(D, 'work', 'drafts', 'scenes.json'), seg = (to) => JSON.stringify([{ id: 'x0101', from: `#${v.from}`, to, story: { say: '檔案散在各處', idea: '三個地方各放一個檔案' } }]);
  fs.writeFileSync(drafts, seg(`#${v.to}`));
  r = pre('fill');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /沒有畫面/);
  fs.writeFileSync(drafts, seg(`#${v.to}e`));
  r = pre('fill');
  assert.equal(r.status, 0, r.stdout);
  const planFile = path.join(D, 'work', 'hyperframes', 'plan.json'), readPlan = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const x = readPlan(planFile).scenes.find((s) => s.id === 'x0101');
  assert.ok(x.anchor.length >= 2, '自動補 anchor');
  assert.match(r.stdout, /--check/, '印出寫 brief 的那一步');

  // 畫布：當成設計師做好了
  const html = path.join(D, 'work', 'hyperframes', 'compositions', 'x-design-x0101.html');
  fs.mkdirSync(path.dirname(html), { recursive: true });
  fs.writeFileSync(html, `<template><script>var T = P.at('#${v.from}@每個人');</script></template>`);
  fs.mkdirSync(path.join(D, 'work', 'designs'), { recursive: true });
  fs.writeFileSync(path.join(D, 'work', 'designs', 'x0101.md'), `#### 動畫分鏡 x0101\n\n| 拍 | 講到（綁句） | 畫面上出現什麼 | 動態（設計系統語彙） | 焦點 | 音效拍點 |\n|---|---|---|---|---|---|\n| 1 | \`#${v.from}@每個人\` | 三個人 | 彈出 | 人 | — |\n`);
  assert.match(pre('check').stdout, /1／1 段做好[\s\S]*講稿和做動畫那時一樣/);

  // 正式錄音：前面多講一句，句號整個往後移
  const cues = fs.readFileSync(path.join(D, 'work', 'rough.srt'), 'utf8').trim().split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/).slice(2).join(''));
  const real = ['先跟大家打聲招呼', ...cues], ts = (s) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`;
  fs.mkdirSync(path.join(project, 'work'), { recursive: true });
  fs.writeFileSync(path.join(project, 'work', 'rough.srt'), real.map((c, i) => `${i + 1}\n${ts(i * 3)} --> ${ts(i * 3 + 3)}\n${c}\n`).join('\n'));
  assert.equal(pre('apply', '--dry-run').status, 0);
  assert.ok(!fs.existsSync(path.join(project, 'work', 'hyperframes', 'plan.json')), '--dry-run 不寫檔');
  r = pre('apply');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const got = readPlan(path.join(project, 'work', 'hyperframes', 'plan.json')).scenes.find((s) => s.id === 'x0101');
  assert.equal(got.from, `#${v.from + 1}`);
  assert.equal(got.note, PRE_NOTE);
  assert.ok(isPre(got));
  assert.match(fs.readFileSync(path.join(project, 'work', 'hyperframes', 'compositions', 'x-design-x0101.html'), 'utf8'), new RegExp(`#${v.from + 1}@每個人`));
  assert.match(fs.readFileSync(path.join(project, 'work', 'designs', 'x0101.md'), 'utf8'), new RegExp(`#${v.from + 1}@每個人`));
  assert.match(r.stdout, /錄影 1-1-01_資料夾\.mov/);
  assert.match(pre('check').stdout, /已經套進正式專案/);

  // 講稿改過：動畫留著，只列字變了的段
  fs.writeFileSync(path.join(project, '講稿.md'), SCRIPT.replace('誰都不知道哪一份才是最新的', '根本沒有人知道哪一份才是最新的'));
  assert.match(pre('check').stdout, /拿掉或改掉 1 句、新的 1 句/);
  r = pre('make', '--voice', 'none');
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /1 段的字變了/);
  assert.match(fs.readFileSync(html, 'utf8'), /P\.at/, '做好的動畫不能被蓋掉');
});

test('--merge-drafts：預製的段留著；草稿又排到同一句的略過；預製段不算「plan 被改過」', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'pre122-')), W = path.join(project, 'work'), plan = path.join(W, 'hyperframes', 'plan.json');
  fs.mkdirSync(path.join(W, 'drafts'), { recursive: true });
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  const ts = (s) => `00:00:${String(s).padStart(2, '0')},000`;
  fs.writeFileSync(path.join(W, 'rough.srt'), Array.from({ length: 12 }, (_, i) => `${i + 1}\n${ts(i * 3)} --> ${ts(i * 3 + 3)}\n第${i + 1}句字幕的內容\n`).join('\n'));
  fs.writeFileSync(plan, JSON.stringify({ scenes: [{ id: 'x0101', type: 'custom', file: 'x-design-x0101.html', design: true, note: PRE_NOTE, from: '#5', to: '#7e', story: { say: '預製的' } }] }));
  const seg = (id, from, to) => ({ id, scene: 'key-point', from, to, slots: { key: '草稿的字' } });
  fs.writeFileSync(path.join(W, 'drafts', 'ch01.json'), JSON.stringify({ segments: [seg('s01', '#1', '#3e'), seg('s02', '#6', '#7e'), seg('s03', '#8', '#10e')] }));
  for (let k = 0; k < 2; k++) {   // 第二次：草稿沒改、plan 只多了預製段，照樣可以再合併
    const r = node('build.mjs', '--project', project, '--merge-drafts', '--no-storyboard');
    assert.deepEqual(JSON.parse(fs.readFileSync(plan, 'utf8')).scenes.map((s) => s.id), ['s01', 'x0101', 's03'], r.stdout);
    assert.match(r.stdout, /預製動畫 1 段留在 plan\.json/);
    assert.match(r.stdout, /s02 和預製動畫 x0101 是同一句/);
  }
  fs.rmSync(project, { recursive: true, force: true });
});
