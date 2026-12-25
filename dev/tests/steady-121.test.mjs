// 121 畫面穩定：主角讓位、卡片長高、閃一下就不見（audit），沒點名卻改到動畫檔（versions finish）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imp } from './helpers.mjs';

const R = await imp('lib/audit-rules.mjs');
let k = 0;
const tg = (o = {}) => ({ key: o.key || `k${k++}`, parentKey: 'root', desc: { id: o.key || '', cls: '', text: '', near: '' }, chain: o.chain || [], emph: false, box: [600, 300, 400, 300], mv: [0, 0], hh: null, keep: false, all: '', ...o });
const tw = (start, end, kind, t, o = {}) => ({ start, end, kind, up: kind === 'enter', targets: Array.isArray(t) ? t : [t], ...o });
const run = (tweens, it = {}) => R.steadyFindings({ D: 12, marks: [], tweens }, { item: { id: 'x1', label: 'x1', type: 'custom', start: 100, end: 112, ...it } });
const rules = (f) => f.map((x) => x.rule);

test('121 主角停好之後移開、讓位給新東西 → ⚠；一開始就在定位、加了 data-allow-move、跟著別的東西一起動的不報', () => {
  const bot = (o) => tg({ key: 'bot', ...o });
  const yields = [tw(0.2, 0.8, 'enter', bot()), tw(4, 4.6, 'change', bot({ mv: [-320, 0] })), tw(4.3, 4.9, 'enter', tg({ key: 'card' }))];
  const f = run(yields);
  assert.deepEqual(rules(f), ['steady-yield']);
  assert.match(f[0].msg, /往左移 320px.*讓位給/);
  assert.equal(f[0].t, 104, '時間是整支影片的秒數');
  assert.deepEqual(run([yields[0], yields[2]]), [], '沒有移動');
  assert.deepEqual(run([yields[0], tw(4, 4.6, 'change', bot({ mv: [-320, 0], keep: true })), yields[2]]), [], '刻意的（data-allow-move）');
  assert.deepEqual(run([yields[0], yields[1]]), [], '移開之後沒有新東西進場');
  assert.deepEqual(run([yields[0], tw(1.5, 2, 'enter', tg({ key: 'desk' })), yields[1], yields[2]]), [], '畫面上本來就有別的東西，不是單獨的主角讓位');
  assert.deepEqual(run(yields, { type: 'scene' }), [], '只量內容設計動畫');
});

test('121 卡片進場之後又變高 ≥ 40px → ⚠；太窄的（進度條）、差一點點的不報', () => {
  const grow = (hh, w = 500) => run([tw(0.2, 0.8, 'enter', tg({ key: 'card' })), tw(5, 5.4, 'change', tg({ key: 'card', hh, box: [600, 300, w, hh[1]] }))]);
  assert.match(grow([368, 534])[0].msg, /卡片長高.*從高 368px 變成 534px/);
  assert.deepEqual(grow([368, 390]), []);
  assert.deepEqual(grow([100, 300], 60), []);
});

test('121 好幾行字的東西出來不到 1.5 秒就收掉 → ⚠；只有兩三個字的、留得夠久的不報', () => {
  const flash = (all, t) => run([tw(5.3, 5.7, 'enter', tg({ key: 'list', all })), tw(t - 0.3, t, 'change', tg({ key: 'list', all }), { gone: true })]);
  assert.match(flash('寫週報 1 列出進度 2 寫上心得', 6.4)[0].msg, /閃一下就不見.*1\.1s 就收掉/);
  assert.deepEqual(flash('寫週報', 6.4), []);
  assert.deepEqual(flash('寫週報 1 列出進度 2 寫上心得', 8), []);
});
