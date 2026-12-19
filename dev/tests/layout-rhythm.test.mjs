// 027 版面節奏：開頭 30 秒字卡、半螢幕 ≥ 15 秒、子母畫面 ≥ 45 秒（lib/layout-rhythm.mjs，純函式）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imp } from './helpers.mjs';

const L = await imp('lib/layout-rhythm.mjs');

test('版面類型：規格第一行、--check 的 layout 換成 字卡／半螢幕／子母畫面', () => {
  assert.equal(L.modeOfHead('**07 key-point**（重點字卡，疊加，最短 3.5 秒）：…'), 'card');
  assert.equal(L.modeOfHead('**03 side-panel**（半版側邊欄，半畫面，最短 5 秒）'), 'half');
  assert.equal(L.modeOfHead('**04a fs-list**（全畫面清單，子母畫面，最短 5 秒）'), 'pip');
  assert.equal(L.modeOfHead('**x-scene**（拍型 S，子母畫面）：講解在描述…'), 'pip');
  assert.equal(L.modeOfHead('**x-tags**（拍型 D，疊加）：講者露臉…'), 'card');
  assert.equal(L.modeOfHead('**01 chapter**（章節轉場，全幕，固定 2.5 秒）'), 'full');
  assert.equal(L.modeOfHead('**fx 03 印章蓋印**：判決句'), 'card');
  assert.equal(L.modeOfHead('**media**：螢幕錄影、圖片'), 'pip');
  assert.equal(L.modeOfHead('**x-old**（拍型 S）：舊的分鏡素材沒有標版面'), null);
  assert.deepEqual(['overlay', 'side', 'pip', 'full'].map((x) => L.modeOfLayout(x)), ['card', 'half', 'pip', 'pip']);
  assert.equal(L.modeOfLayout('full', 'chapter'), null, '章節幕不算切版面');
});

test('三條規則：開頭 30 秒不是字卡、子母畫面不到 45 秒、半螢幕不到 15 秒都報；連續的段合起來算；只有聲音的區間不算', () => {
  const seg = (id, start, end, mode) => ({ id, start, end, mode });
  // 今天早上的樣子：0:11 就進子母畫面、之後 30 秒切一次
  const bad = L.layoutFindings([seg('s1', 0, 11, 'card'), seg('s3', 11, 17, 'pip'), seg('s4', 17, 44, 'pip'), seg('s6', 44, 53, 'card'), seg('s8', 53, 83, 'pip'), seg('s9', 90, 100, 'half')]);
  assert.deepEqual(bad.map((f) => [f.rule, f.ids.join(','), f.secs]), [['intro', 's3,s4', null], ['pip', 's3,s4', 33], ['pip', 's8', 30], ['half', 's9', 10]]);
  assert.match(bad[1].msg, /子母畫面只連續 33 秒（s3、s4，0:11–0:44），至少要 45 秒/);
  assert.match(bad[1].fix, /換成全畫面的模板.*連續 ≥ 45 秒；湊不到就把這幾段改成疊在講者上的字卡/);
  // 合規：30 秒後進子母畫面、連續 50 秒（中間 0.5 秒的縫算連續）、半螢幕 16 秒
  assert.deepEqual(L.layoutFindings([seg('a', 0, 30, 'card'), seg('b', 30, 55, 'pip'), seg('c', 55.5, 80, 'pip'), seg('d', 80, 90, 'card'), seg('e', 90, 106, 'half')]), []);
  // 只有聲音的區間（那裡沒有講者，一定要蓋住）不算；mode 是 null（章節幕）不算
  assert.deepEqual(L.layoutFindings([seg('v', 5, 20, 'pip'), seg('ch', 40, 42.5, null)], { voice: [[4, 21]] }), []);
  assert.deepEqual(L.layoutRuns([seg('a', 0, 5, 'pip'), seg('b', 5, 9, 'pip'), seg('c', 12, 20, 'pip')]).map((r) => [r.start, r.end, r.ids.length]), [[0, 9, 2], [12, 20, 1]]);
});

test('排版面：開頭 30 秒字卡；有全畫面模板的行連成 ≥ 45 秒才進子母畫面，中間的重點行併進去；湊不到就全部字卡', () => {
  const rows = (list) => list.map(([a, t, d, first, any]) => ({ a, z: a, t, d, m: { first, any } }));
  const opt = { startOf: (r) => r.t, secsOf: (r) => r.d, modesOf: (r) => r.m };
  const P = ['pip'], C = ['card'];
  // 0–12 開場（字卡）、12–30 步驟（30 秒內：字卡）、30–42 列舉、42–48 重點（夾在中間，併）、48–62 情境、62–80 對比 → 30–80 子母畫面
  const r1 = rows([[1, 0, 12, 'card', C], [2, 12, 18, 'pip', P], [3, 30, 12, 'pip', P], [4, 42, 6, 'card', C], [5, 48, 14, 'pip', P], [6, 62, 18, 'pip', P], [7, 80, 8, 'card', C]]);
  const p1 = L.planLayout(r1, opt);
  assert.deepEqual(p1.map((x) => x.mode), ['card', 'card', 'pip', 'pip', 'pip', 'pip', 'card']);
  assert.deepEqual(p1.map((x) => x.merge), [false, false, false, true, false, false, false]);
  assert.equal(L.layoutPlanLine(r1, p1, opt), '0:00–0:30 字卡｜0:30–1:20 子母畫面（#3–#6）｜1:20–1:28 字卡');
  // 全畫面的內容只有 20 秒：不進子母畫面
  assert.deepEqual(L.planLayout(rows([[1, 0, 30, 'card', C], [2, 30, 20, 'pip', P], [3, 50, 30, 'card', C]]), opt).map((x) => x.mode), ['card', 'card', 'card']);
  // 夾在中間的字卡行連續超過 10 秒：區塊在那裡斷掉
  assert.deepEqual(L.planLayout(rows([[1, 30, 30, 'pip', P], [2, 60, 12, 'card', C], [3, 72, 30, 'pip', P]]), opt).map((x) => x.mode), ['card', 'card', 'card']);
  // 首選是半螢幕、自己就夠 15 秒 → 半螢幕
  assert.deepEqual(L.planLayout(rows([[1, 0, 30, 'card', C], [2, 30, 16, 'half', ['half', 'card']], [3, 46, 10, 'half', ['half']]]), opt).map((x) => x.mode), ['card', 'half', 'card']);
  assert.deepEqual([L.RHYTHM.intro, L.RHYTHM.half, L.RHYTHM.pip], [30, 15, 45]);
});

// 053 直式版面節奏：切一半／全身進入一種至少停 12 秒、1 分鐘最多切 3 次（作者 2026-11-15）
test('053 直式：區塊從 0 排到片尾；片頭 1 秒內開始的切一半從 0 算；整張幕相隔 ≤ 1 秒算同一塊', () => {
  const seg = (id, start, end, split) => ({ id, start, end, split });
  const runs = L.portraitRuns([seg('a', 0.15, 6.5, true), seg('b', 6.5, 12, false), seg('c', 12.4, 26, false), seg('d', 26.5, 37.5, true), seg('e', 38, 64, true)], { total: 64.8 });
  assert.deepEqual(runs.map((r) => [r.state, r.start, r.end]), [['split', 0, 6.5], ['full', 6.5, 26.5], ['split', 26.5, 64.8]]);
  assert.deepEqual(runs[1].ids, ['b', 'c']);
  // 最後 ≤ 1 秒沒有段（片尾停留）併進最後的切一半
  assert.equal(L.portraitRuns([seg('a', 0, 63.9, true)], { total: 64.5 }).length, 1);
  assert.equal(L.portraitLine(runs), '0:00–0:06 切一半｜0:06–0:26 全身｜0:26–1:04 切一半');
});

test('053 直式：停不到 12 秒、1 分鐘切超過 3 次都報；只有一種情境不報', () => {
  const seg = (id, start, end, split) => ({ id, start, end, split });
  const f = L.portraitFindings([seg('a', 0, 6.5, true), seg('b', 6.5, 26.5, false), seg('c', 26.5, 37.5, true), seg('d', 37.5, 53, false), seg('e', 53, 65, true)], { total: 65 });
  assert.deepEqual(f.filter((x) => x.rule === 'stay').map((x) => x.secs), [6.5, 11]);
  assert.ok(f.some((x) => x.rule === 'switch' && /切換 4 次/.test(x.msg)), '6.5、26.5、37.5、53 四次都在一分鐘內');
  assert.match(f.find((x) => x.rule === 'stay').fix, /疊在講者身上/);
  // 11.6 秒在容差內不報；三次切換剛好不報
  assert.deepEqual(L.portraitFindings([seg('a', 0, 11.6, true), seg('b', 11.6, 30, false), seg('c', 30, 50, true)], { total: 50 }), []);
  assert.deepEqual(L.portraitFindings([seg('a', 0, 40, false)], { total: 40 }), []);
  assert.deepEqual([L.PORTRAIT_RHYTHM.stay, L.PORTRAIT_RHYTHM.switches, L.PORTRAIT_RHYTHM.window], [12, 3, 60]);
});

// 089：範例專案重剪時遇到的兩件事
test('089 章節角標不算一種版面：放在子母畫面中間不會把它切成兩塊（角標是疊在別段上的小標，可以和別段重疊）', () => {
  assert.equal(L.modeOfLayout('overlay', 'chapter-tag'), null);
  const seg = (id, start, end, layout, key) => ({ id, start, end, mode: L.modeOfLayout(layout, key) });
  // 0:30 進子母畫面，1:14 換章（角標 5 秒，整段被下一段蓋住），到 1:48：連續 78 秒
  const segs = [seg('s1', 0, 30, 'overlay'), seg('x1', 30, 74, 'pip'), seg('c01', 74, 79, 'overlay', 'chapter-tag'), seg('x2', 74, 108, 'pip')];
  assert.deepEqual(L.layoutFindings(segs), []);
  assert.deepEqual(L.layoutRuns(segs).map((r) => [r.mode, r.start, r.end]), [['card', 0, 30], ['pip', 30, 108]]);
  // 角標在兩塊子母畫面之間、講者露臉 5 秒：兩塊還是各算各的（角標不會把它們接起來）
  const apart = L.layoutFindings([seg('x1', 30, 60, 'pip'), seg('c01', 60, 65, 'overlay', 'chapter-tag'), seg('x2', 65, 95, 'pip')]);
  assert.deepEqual(apart.map((f) => [f.rule, f.secs]), [['pip', 30], ['pip', 30]]);
});

test('089 排版面：夾在中間、沒有全畫面模板的一行剛好超過 10 秒一點點（10.3）照樣併進去（留 0.5 秒容差，和別條規則一樣）；12 秒還是斷', () => {
  const rows = (list) => list.map(([a, t, d, first, any]) => ({ a, z: a, t, d, m: { first, any } }));
  const opt = { startOf: (r) => r.t, secsOf: (r) => r.d, modesOf: (r) => r.m };
  const P = ['pip'], C = ['card'];
  // 範例專案的樣子：0:30 起 33.7 秒有全畫面模板、中間「提示詞放在部落格」10.3 秒（語意是「其他」，只有字卡）、後面 28 秒有全畫面模板
  const r = rows([[1, 0, 30, 'card', C], [15, 30.5, 33.7, 'pip', P], [28, 64.2, 10.3, 'card', C], [32, 74.5, 28, 'pip', P], [45, 102.5, 5.6, 'card', C]]);
  const p = L.planLayout(r, opt);
  assert.deepEqual(p.map((x) => x.mode), ['card', 'pip', 'pip', 'pip', 'card']);
  assert.deepEqual(p.map((x) => x.merge), [false, false, true, false, false]);
  r[2].d = 12;
  assert.deepEqual(L.planLayout(r, opt).map((x) => x.mode), ['card', 'card', 'card', 'card', 'card']);
});

// 103：作者 2026-12-18「不管是側邊半個畫面、子母畫面、全螢幕，都至少有 10 秒以上，否則視覺跳來跳去並不舒服」
test('103 每一種畫面至少停 10 秒：兩段中間露出講者的空檔、沒有小視窗的短錄影、片尾空檔都報；章節幕不算、只有聲音的區間跳過、片尾 1 秒收尾不報', () => {
  const seg = (id, start, end, mode, win) => ({ id, start, end, mode, win });
  // ppa-01-1 改之前的片尾：x0511 講完講者滿版 3 秒、下個單元 6.2 秒
  const before = L.stayFindings([seg('x0510', 560, 607, 'pip'), seg('x0511', 607.2, 618.9, 'pip'), seg('x0512', 621.9, 628.1, 'pip')], { total: 628.1 });
  assert.deepEqual(before.filter((f) => f.start > 600).map((f) => [f.ids.join(), f.secs]), [['', 0.2], ['', 3], ['x0512', 6.2]]);
  assert.match(before[1].msg, /講者滿版只停 3 秒（x0511 和 x0512 中間的空檔，10:18–10:21），每一種畫面至少要 10 秒/);
  assert.match(before[1].fix, /把 x0511 的 to 往後延、把 x0512 的 from 提早/);
  // 接起來就沒事；最後 1 秒的收尾不算
  assert.deepEqual(L.stayFindings([seg('a', 0, 40, 'card'), seg('b', 40, 60, 'pip'), seg('c', 60, 90, 'pip')], { total: 90.8 }), []);
  // 子母畫面中間插一段沒有小視窗的短錄影：報那一段，改法是加 pip；加了就接成同一塊
  const rec = (win) => [seg('a', 0, 20, 'card'), seg('b', 20, 50, 'pip', true), seg('m', 50, 52.6, 'pip', win), seg('c', 52.6, 80, 'pip', true)];
  assert.deepEqual(L.stayFindings(rec(false), { total: 80 }).map((f) => [f.ids.join(), /"pip": true/.test(f.fix)]), [['m', true]]);
  assert.deepEqual(L.stayFindings(rec(true), { total: 80 }), []);
  // 章節幕不算一種，前後各算各的；只有聲音的區間沒有講者，不報
  assert.deepEqual(L.stayFindings([seg('a', 0, 30, 'card'), seg('c1', 30, 32.6, null), seg('b', 32.6, 60, 'pip')], { total: 60 }), []);
  assert.deepEqual(L.stayFindings([seg('a', 0, 30, 'card'), seg('v', 30, 35, 'pip', false), seg('b', 35, 60, 'pip', true)], { total: 60, voice: [[29, 36]] }), []);
  assert.equal(L.RHYTHM.stay, 10);
});
