// 圖片欄位（127）：fill.json 的 "type": "pic"，一個欄位可以放圖片檔、官方標誌、圖庫線稿、線條圖示
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEMPLATE, imp } from './helpers.mjs';

const { resolvePic, validateSlots, fillTemplate, readFillSpec } = await imp('lib/custom-fill.mjs');
const { designImages } = await imp('lib/shots.mjs');
const { loadIcons } = await imp('lib/scenes.mjs');
const KIT = path.join(TEMPLATE, 'kit'), CUSTOM = path.join(TEMPLATE, 'custom'), icons = loadIcons(TEMPLATE);
const spec = readFillSpec(CUSTOM, 'x-side-cards'), html = fs.readFileSync(path.join(CUSTOM, 'x-side-cards.html'), 'utf8');
const card = (pic) => ({ pic, text: '測試', at: '#1@測' });

test('照順序認：圖片檔 → 官方標誌 → 圖庫 → 圖示；前面加 logo:／pic:／icon: 可以指定', () => {
  const kind = (v) => resolvePic(v, { icons, kitDir: KIT })?.kind ?? null;
  assert.equal(kind('assets/images/書封.png'), 'image');
  assert.equal(kind('assets/images/mascot.svg'), 'image');
  assert.equal(kind('claude'), 'logo');
  assert.equal(kind('robot'), 'pic');
  assert.equal(kind('circle-check'), 'pic', '圖庫和圖示同名時圖庫優先');
  assert.equal(kind('icon:circle-check'), 'icon');
  assert.equal(kind('chevron-right'), 'icon');
  assert.equal(kind('沒有這張'), null);
  assert.equal(kind('logo:robot'), null, '指定了種類就只找那一種');
});

test('官方標誌：單色的填品牌色，自己有顏色的（-color）照原樣', () => {
  assert.match(resolvePic('claude', { kitDir: KIT }).html, /^<svg viewBox="0 0 24 24"[^>]* fill="#[0-9A-Fa-f]{6}"[^>]*><path /);
  const multi = resolvePic('claudecode-color', { kitDir: KIT }).html;
  assert.doesNotMatch(multi.match(/^<svg[^>]*>/)[0], / fill=/);
  assert.doesNotMatch(multi, /<title>/);
});

test('填模板：換成那張圖，外面那一層標 data-pic；清單另一項不受影響', () => {
  const r = fillTemplate({ spec, html, id: 't1', slots: { cards: [card('claude'), card('assets/x/a.png')] }, icons, kitDir: KIT });
  assert.deepEqual(r.errors, []);
  assert.match(r.html, /<span class="xsdt1-pic sc-pic" data-pic="logo"><svg viewBox="0 0 24 24"/);
  assert.match(r.html, /<span class="xsdt1-pic sc-pic" data-pic="image"><img src="assets\/x\/a\.png" alt=""><\/span>/);
  const r2 = fillTemplate({ spec, html, id: 't2', slots: { cards: [card('mail'), card('icon:mail')] }, icons, kitDir: KIT });
  assert.match(r2.html, /data-pic="pic"><i data-illus-src="kit\/pics\/comm\/mail\.svg"/);
  assert.match(r2.html, /data-pic="icon"><svg /);
  assert.equal((r2.html.match(/data-pic="/g) || []).length, 2, '模板原本的 data-pic 要換掉，不重複');
});

test('查不到的圖 ✖，訊息列出可以寫什麼；圖片檔要在 work/hyperframes/ 或專案素材裡', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pic-slot-')), out = path.join(dir, 'work', 'hyperframes');
  fs.mkdirSync(path.join(out, 'assets', 'brand'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'images'), { recursive: true });
  fs.writeFileSync(path.join(out, 'assets', 'brand', 'a.png'), '');
  fs.writeFileSync(path.join(dir, 'assets', 'images', 'b.png'), '');
  const err = (pic) => validateSlots(spec, { cards: [card(pic)] }, { icons, kitDir: KIT, outDir: out });
  assert.deepEqual(err('assets/brand/a.png'), []);
  assert.deepEqual(err('assets/images/b.png'), []);
  assert.match(err('assets/images/沒有.png')[0], /找不到圖片檔/);
  assert.match(err('b.png')[0], /assets\/ 開頭/);
  assert.match(err('robott')[0], /找不到圖「robott」.*圖庫（相近的：robot/);
  // 專案素材的圖：build 要備圖（和內容設計動畫的 <img> 同一條路）
  const plan = { scenes: [{ id: 's1', type: 'custom', template: 'x-side-cards', slots: { cards: [card('assets/images/b.png'), card('assets/brand/a.png')] } }] };
  assert.deepEqual([...designImages({ plan, projectDir: dir, outDir: out }).jobs.keys()], ['assets/images/b.png']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('127 舞台標 data-layout-grow 的模板：垂直平衡只量完成態；沒標的模板中間拍照舊量', async () => {
  const R = await imp('lib/audit-rules.mjs');
  const el = (rect, allowGrow) => ({ i: 0, tag: 'div', desc: { id: 'c', cls: '', text: '', near: '' }, rect, inner: rect, painted: true, box: true, text: false, textRect: null, inkRect: null, fontSize: 52, scale: 1,
    whiteSpace: 'normal', media: false, full: false, bg: false, clipX: false, clipY: false, clips: [], parent: -1, anc: [], moving: false, alpha: 1, pad: [0, 0, 0, 0], bw: [0, 0, 0, 0], own: [], chars: 0, allowGrow });
  const lay = (allowGrow, kind) => R.judgeLayout({ host: { start: 10 }, els: [el([200, 120, 1200, 600], allowGrow)] },
    { item: { id: 'x01', type: 'custom', label: 'x', start: 10, end: 18, D: 8, seg: { layout: 'fullscreen' } }, t: 14, kind, layout: 'fullscreen' }).filter((f) => f.rule === 'vbalance');
  assert.equal(lay(false, 'mid').length, 1, '沒標：中間拍照舊報');
  assert.deepEqual(lay(true, 'mid'), [], '有標：中間拍不報');
  assert.deepEqual(lay(true, 'still'), [], '有標：靜止區間不報');
  assert.equal(lay(true, 'done').length, 1, '有標：完成態照樣量');
});
