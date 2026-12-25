// plan.json 解析：起迄、換卡延長、接不透明幕、音效間隔、錯誤訊息、主合成與 --test 平移
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lib, imp, makeSrt, cueStart, cueEnd, tmpDir } from './helpers.mjs';

const { resolvePlan, pipGeometry, formatReport } = await imp('lib/plan.mjs');
const { buildMain } = await imp('lib/main.mjs');
const { buildCaptions } = await imp('lib/captions.mjs');
const { parseSrt } = await imp('lib/srt.mjs');
const L = await lib();
const cues = parseSrt(makeSrt({ n: 12 }));
const VD = 44;
const run = (scenes, extra = {}, outDir = os.tmpdir()) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, ...extra }, cues, videoDur: VD, lib: L, outDir });
// 2026-11-02 起版型預設不配 pop／tick／swipe／whoosh（作者拿掉）。音效機制（主音效、跟節拍的附加音效、3 秒規則、報告欄）
// 改用測試自己的預設驗：主＝ding（原 pop）、附加＝click（原 tick，同樣 additive）、側邊欄＝impact（原 swipe）、全幕＝alert（原 whoosh）
const FIX = {
  'side-panel': { main: { sound: 'impact', at: 'start' }, extra: [{ sound: 'click', at: 'items[0:]' }] },
  keywords: { main: { sound: 'ding', at: 'items[0]' }, extra: [{ sound: 'click', at: 'items[1:]' }] },
  concept: { main: { sound: 'ding', at: 'in + 0.1' }, extra: [] },
  'fs-list': { main: { sound: 'alert', at: 'start - 0.15' }, extra: [{ sound: 'click', at: 'items[0:]' }] },
};
const LF = { ...L, scenes: L.scenes.map((sc) => (FIX[sc.key] ? { ...sc, sfx: FIX[sc.key] } : sc)) };
const runF = (scenes, extra = {}, outDir = os.tmpdir()) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, ...extra }, cues, videoDur: VD, lib: LF, outDir });
const byId = (res, id) => res.items.find((x) => x.id === id);
const r3 = (x) => +x.toFixed(3);

test('02 章節角標整段被不透明段蓋住才警告（容許 0.05 s 誤差）', () => {
  const od = fs.mkdtempSync(path.join(os.tmpdir(), 'chapter-tag-cover-'));
  try {
    fs.mkdirSync(path.join(od, 'compositions'));
    fs.writeFileSync(path.join(od, 'compositions/x-cover.html'), '<template id="x-cover-template"><div id="x-cover" data-composition-id="x-cover"></div><script>window.__timelines["x-cover"] = 1;</script></template>');
    const go = (from, to) => run([
      { id: 'x01', type: 'custom', src: 'compositions/x-cover.html', layout: 'fullscreen', from: 0, to: 10 },
      { id: 'c1', scene: 'chapter-tag', from, to, slots: { num: '01', name: '開始' } },
    ], {}, od);
    const covered = go(2, 5);
    // 題定的 2–5／12–15 秒只有 3 秒，仍會觸發既有的 3.5 秒最短段長檢查。
    assert.equal(covered.errors.length, 1, covered.errors.join('\n'));
    assert.match(covered.errors[0], /章節角標.*至少 3.5s/);
    assert.ok(covered.warnings.includes('[c1 chapter-tag] 02 章節角標整段（0:02.00–0:05.00）被 x01 蓋住，畫面看不到，只當章節起點用 → 要看到角標就把它的 from 移到疊加段，或刪掉這段只留 chapterBadge'));
    const visible = go(12, 15);
    assert.equal(visible.errors.length, 1);
    assert.match(visible.errors[0], /章節角標.*至少 3.5s/);
    assert.ok(!visible.warnings.some((w) => w.includes('02 章節角標整段')));
    assert.ok(go(0, 10.04).warnings.some((w) => w.includes('02 章節角標整段')));
    assert.ok(!go(0, 10.06).warnings.some((w) => w.includes('02 章節角標整段')));
  } finally {
    fs.rmSync(od, { recursive: true, force: true });
  }
});

test('from／to 綁句號：#N 起點、#Ne 結尾；沒寫 to 用預設長度', () => {
  const res = run([
    { id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一般字卡' } },
    { id: 's02', scene: 'key-point', from: '#6', slots: { key: '重點' } },
  ]);
  assert.deepEqual(res.errors, []);
  assert.equal(byId(res, 's01').start, cueStart(2));
  assert.equal(byId(res, 's01').end, cueEnd(3));
  assert.equal(byId(res, 's02').D, 5);   // key-point duration.default
});

test('相接的下方字卡：前一張的結尾改成後一張起點＋0.4（同時退場進場）', () => {
  const res = run([
    { id: 's01', scene: 'concept', from: '#2', to: '#4e', slots: { text: '第一張' } },
    { id: 's02', scene: 'summary', from: '#4', to: '#6e', slots: { text: '第二張' } },
  ]);
  assert.deepEqual(res.errors, []);
  const a = byId(res, 's01');
  assert.equal(a.end, r3(cueStart(4) + 0.4));
  assert.equal(a.handoff, 's02');
  assert.ok(!res.warnings.some((w) => w.includes('時間重疊')), '換卡不算重疊');
  // 沒相接（隔 0.5 秒以上）就不動
  const res2 = run([
    { id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '第一張' } },
    { id: 's02', scene: 'summary', from: '#5', to: '#6e', slots: { text: '第二張' } },
  ]);
  assert.equal(byId(res2, 's01').end, cueEnd(3));
});

test('音效：3 秒內只留第一個，被拿掉的列進警告；起點＝事件時間−峰值＋1 格', () => {
  const res = runF([
    { id: 's01', scene: 'keywords', from: 5.5, to: 9.5, slots: { items: ['一', '二'] } },
    { id: 's02', scene: 'key-point', from: '#3', to: '#4e', slots: { key: '二' } },
    { id: 's03', scene: 'concept', from: '#6', to: '#7e', slots: { text: '三' }, sfx: 'success' },
  ]);
  assert.deepEqual(res.errors, []);
  const s1 = byId(res, 's01'), s2 = byId(res, 's02'), s3 = byId(res, 's03');
  assert.equal(s1.sfx.name, 'ding');
  // keywords（測試預設）：主 ding 落在 items[0]（0.2）
  assert.equal(s1.sfx.at, r3(5.5 + 0.2 - L.sfx.ding.peak + 1 / 30));
  assert.equal(s2.sfx, null);
  assert.equal(s2.sfxDropped.name, 'impact');
  assert.ok(s2.warnings.some((w) => /< 3s）.*已拿掉/.test(w)));
  assert.equal(s3.sfx.name, 'success');
  // 預設：07 tone warn＝alert；章節＝chapter（章名落定 titleAt＝起點＋0.45）；fx 10 的 catalog sfx 是 null → 不配
  const res2 = run([
    { id: 's01', scene: 'key-point', tone: 'warn', from: '#2', to: '#3e', slots: { key: '注意' } },
    { id: 's02', scene: 'chapter', at: '#6', slots: { num: '01', title: '章' } },
    { id: 's03', type: 'fx', fx: 10, from: '#9', to: '#9e', vars: { text: '重點' } },
  ]);
  assert.equal(byId(res2, 's01').sfx.name, 'alert');
  assert.equal(byId(res2, 's02').sfx.name, 'chapter');
  assert.equal(byId(res2, 's02').sfx.event, r3(byId(res2, 's02').start + 0.45));
  assert.equal(byId(res2, 's02').sfx.at, r3(byId(res2, 's02').start + 0.45 - L.sfx.chapter.peak + 1 / 30));
  // 14 講者介紹＝sparkle；15 金句 tone warn＝thunder、其他＝sparkle；04a 不配（2026-11-02 拿掉 whoosh）
  const res3 = run([
    { id: 's01', scene: 'quote', tone: 'warn', from: '#2', to: '#3e', slots: { text: '壓力好大' } },
    { id: 's02', scene: 'quote', from: '#5', to: '#6e', slots: { text: '慢慢來' } },
    { id: 's03', scene: 'fs-list', from: '#8', to: '#10e', slots: { title: '清單', items: ['一', '二', '三'] } },
  ]);
  assert.equal(byId(res3, 's01').sfx.name, 'thunder');
  assert.equal(byId(res3, 's02').sfx.name, 'sparkle');
  assert.equal(byId(res3, 's03').sfx ?? null, null);
  assert.equal(byId(res2, 's03').sfx, undefined);
});

test('章節轉場：空檔 3 s、2.5 s 蓋到下一句開口（107：講完 0.6 秒後才響換章音效，卡片跟著晚擦）；0.5 s 從該句起點蓋＋⚠（含 ng-snap 指令與專案名）', () => {
  const gapCues = parseSrt('1\n00:00:01,000 --> 00:00:04,000\n第一句\n\n2\n00:00:07,000 --> 00:00:10,000\n第二句\n\n3\n00:00:10,500 --> 00:00:13,000\n第三句\n\n4\n00:00:15,500 --> 00:00:17,000\n第四句\n');
  const mk = (at) => resolvePlan({ plan: { version: 1, scenes: [{ id: 'c1', scene: 'chapter', at, slots: { num: '01', title: '開始' } }] }, cues: gapCues, videoDur: 20, lib: L, outDir: os.tmpdir(), projectRel: 'projects/example' });
  const a = mk('#2');
  // 107（「人聲講完後，接下來直接出現換章節的聲音，這樣有點太局促，至少要有 0.5 秒間隔」）：#1 到 4 秒講完 → 音效 4.6、卡片提早 0.46 秒開始擦，蓋到 #2 開口
  assert.ok(Math.abs(byId(a, 'c1').sfx.at - 4.6) < 0.002, JSON.stringify(byId(a, 'c1').sfx));
  assert.deepEqual([byId(a, 'c1').start, byId(a, 'c1').chExit], [4.138, 7]);
  assert.deepEqual(a.chapterGaps, [{ id: 'c1', gap: 0.6 }]);
  assert.match(formatReport(a), /換章間隔：1 張章節卡，人聲講完到換章音效 0\.60–0\.60 秒（都 ≥ 0\.5 秒）/);
  assert.equal(byId(a, 'c1').fadeIn, true);
  assert.equal(byId(a, 'c1').chapterNote, '蓋住 #2 前的整段空檔（3.00s）：講完後 0.14s 開始擦，結尾貼齊 #2');
  assert.deepEqual(a.blackout, [[4.488, 7]], '上一句的字幕留到講完');
  assert.deepEqual(a.chapters.map((c) => [c.cue, c.placement, c.gap]), [[2, 'flush', 3]]);
  const f = mk('#4');
  assert.deepEqual([byId(f, 'c1').start, byId(f, 'c1').chExit], [13.179, 15.45]);   // 空檔 2.5 秒：晚擦之後不到 2.5 秒，章節動畫跟著縮時
  assert.equal(byId(f, 'c1').chapterNote, '蓋住 #4 前的整段空檔（2.50s）：講完後 0.18s 開始擦，章節長 2.27s');
  const c = mk('#3');
  assert.equal(byId(c, 'c1').start, 10.5);   // 空檔 0.5 秒：從 #3 起點開始
  // 後面沒有全畫面動畫：章節自己往左擦掉（2026-12-14 出場統一），元素多留 0.62 秒擦的時間；字幕避開仍只算 2.5 秒
  assert.equal(byId(c, 'c1').chExit, 13);
  assert.equal(byId(c, 'c1').end, 13.62);
  assert.equal(byId(c, 'c1').txOut, 'chapter');
  assert.equal(byId(c, 'c1').chapterNote, '空檔 0.50s < 2s，從 #3 起點開始蓋 2.5s');
  assert.ok(c.warnings.includes('[c1 chapter] #3 前的空檔只有 0.50s（< 2s），章節 2.5s 會壓到 #3 的人聲 → 回剪乾淨保留 3 秒停頓：cuts.md 的章節空檔表加這一章，再跑 node shared/template/tools/media.mjs ng-snap --project projects/example，照它印的指令重剪'), c.warnings.join('\n'));
  assert.ok(!formatReport(c).includes('人聲在下面繼續'));
  // 字幕避開章節：#3（10.5–13.0）整句被章節蓋住
  assert.deepEqual(c.blackout, [[10.5, 13]]);
  assert.deepEqual(c.chapters[0].captionsClipped, [3]);
  assert.match(formatReport(c), /字幕避開章節：#3 整句不顯示/);
});

test('短章節自動放進停頓：動畫與音效縮時、不裁字幕；出場和一般章節一樣（接全幕＝墊在下面讓它擦入，沒接＝自己往左擦掉）', () => {
  for (const gap of [1.5, 1.9, 2, 2.49]) for (const next of [false, true]) {
    const at = 4 + gap;
    const gapCues = [{ n: 1, start: 1, end: 4, text: '上一章' }, { n: 2, start: at, end: 10, text: '新章第一句' }, { n: 3, start: 15, end: 18, text: '下一句' }];
    const scenes = [
      { id: 'prev', scene: 'fs-list', from: '#1', to: '#2', slots: { title: '上章', items: ['一', '二', '三'] } },
      { id: 'c1', scene: 'chapter', at: '#2', slots: { num: '01', title: '開始', sub: '說明下一章' } },
    ];
    if (next) scenes.push({ id: 's1', scene: 'fs-list', from: '#2', to: '#3', slots: { title: '重點', items: ['一', '二', '三'] } });
    const res = resolvePlan({ plan: { version: 1, scenes }, cues: gapCues, videoDur: 20, lib: L, outDir: os.tmpdir() });
    const ch = byId(res, 'c1'), span = res.chapters[0];
    assert.deepEqual(res.errors, []);
    assert.equal(span.placement, 'shortened');
    assert.ok(Math.abs(ch.sfx.at - 4.6) < 0.003, `107：講完（4.0）0.6 秒後才響，現在 ${ch.sfx.at}`);
    assert.equal(span.start, r3(ch.start + 0.35));
    assert.equal(span.end, r3(at - 0.05));
    // 2026-12-14（使用者：「不管是切換章節卡進去還是出來的時候，應該都要是統一的」）：以前縮時的章節不墊、接什麼都硬切
    if (next) assert.deepEqual([ch.holdFor, ch.end, byId(res, 's1').txIn], ['s1', r3(at + 0.5), 'wipe']);
    else assert.deepEqual([ch.chExit, ch.end, ch.txOut], [span.end, r3(span.end + 0.62), 'chapter']);
    assert.equal(ch.fadeIn, true, '章節進場保留斜擦，不能被前一張全幕卡改成硬切');
    assert.deepEqual(span.captionsClipped, []);
    assert.deepEqual(res.blackout, [[span.start, span.end]]);
    const scale = ch.chInfo.duration / 2.5;
    assert.equal(ch.chInfo.duration, r3(at - 0.05 - ch.start));
    assert.equal(res.warnings.some((w) => w.includes('來不及看章名')), ch.chInfo.duration < 1.5);
    assert.equal(ch.resolved.ctx.chapterTimeScale, scale);
    const normalSfx = 0.45 * Math.min(1, scale);
    assert.ok(Math.abs(ch.sfx.event - (ch.start + normalSfx)) < 0.002, JSON.stringify(ch.sfx));
    assert.ok(!res.warnings.some((w) => /會壓到.*人聲/.test(w)));
  }
});

test('換章間隔（107）：照量到的人聲結尾算，不照字幕；字幕留得更久的照舊；補錄比較長算到補錄播完；音效太近 ⚠', () => {
  const mk = ({ end = 4, pauses = null, edit, retakes = [], prev = null } = {}) => {
    const cues = [{ n: 1, start: 1, end, text: '上一章' }, { n: 2, start: 7, end: 10, text: '新章第一句' }];
    if (pauses) cues.pauses = pauses;
    const scenes = [...(prev ? [prev] : []), { id: 'c1', scene: 'chapter', at: '#2', slots: { num: '01', title: '開始', sub: '說明' } }];
    return resolvePlan({ plan: { version: 1, scenes, ...(edit ? { edit } : {}) }, cues, videoDur: 20, lib: L, outDir: os.tmpdir(), retakes });
  };
  const at = (r) => byId(r, 'c1').sfx.at;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.003, `${a} ≠ ${b}`);
  near(at(mk({ pauses: [[2, 2.3], [4.2, 7]] })), 4.8);   // 字幕 4.0 就收，人聲到 4.2
  near(at(mk({ pauses: [[3.8, 7]] })), 4.4);             // 人聲 3.8 就講完
  const kept = mk({ end: 5, pauses: [[4, 7]] });          // 字幕留到 5.0 → 照舊從 4.65 開始擦
  assert.equal(byId(kept, 'c1').start, 4.65);
  assert.ok(kept.chapterGaps[0].gap > 0.9);
  near(at(mk({ pauses: [[4, 7]], retakes: [{ id: 'r1', from: 1, to: 4, len: 3.4, file: 'x.wav' }] })), 5);   // 補錄播到 4.4
  for (const r of [mk(), kept]) assert.ok(!r.warnings.some((w) => w.includes('換章音效')), r.warnings.join('\n'));
});

test('換章間隔（107）：停頓太短、章節卡留不到 1 秒時音效會太近 → ⚠，報告列出是哪一張', () => {
  // 上一句字幕 4 秒就收、補錄播到 5.9 → 到下一句只剩 1.1 秒
  const cues = [{ n: 1, start: 1, end: 4, text: '上一章' }, { n: 2, start: 7, end: 10, text: '新章第一句' }];
  const r = resolvePlan({ plan: { version: 1, scenes: [{ id: 'c1', scene: 'chapter', at: '#2', slots: { num: '01', title: '開始', sub: '說明' } }] }, cues, videoDur: 20, lib: L, outDir: os.tmpdir(), retakes: [{ id: 'r1', from: 1, to: 4, len: 4.9, file: 'x.wav' }] });
  assert.ok(r.chapterGaps[0].gap < 0.5, JSON.stringify(r.chapterGaps));
  assert.ok(r.warnings.some((w) => w.startsWith('[c1 chapter] 人聲 0:05.90 講完，') && w.includes('至少要隔 0.5 秒')), r.warnings.join('\n'));
  assert.match(formatReport(r), /換章間隔：1 張章節卡.*；⚠ c1 不到 0\.5 秒/);
});

test('接不透明幕：側邊欄停在完成態、延到幕淡入結束，底片在那時歸位；全畫面接全畫面接縫不淡', () => {
  const res = run([
    { id: 's01', scene: 'side-panel', from: '#2', to: '#4e', slots: { title: '標題', items: ['一', '二', '三'] } },
    { id: 's02', scene: 'fs-list', from: '#4', to: '#6e', slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 's03', scene: 'fs-table', from: '#7', to: '#9e', slots: { title: '表格', head: ['甲 / 乙'], rows: ['一 / 二', '三 / 四'] } },
  ]);
  assert.deepEqual(res.errors, []);
  const side = byId(res, 's01'), fs1 = byId(res, 's02'), fs2 = byId(res, 's03');
  assert.equal(side.exitFade, false);
  assert.ok(side.end >= r3(cueStart(4) + 0.5), '至少延到全畫面淡入結束');
  assert.equal(side.footageReset, r3(cueStart(4) + 0.5));
  assert.equal(fs1.fadeIn, true);
  assert.equal(fs1.fadeOut, true);    // #6e 和 #7 差 0.5 秒（> 0.1）：不是接縫，照常淡出
  assert.equal(fs2.fadeIn, true);
});

test('全畫面接全畫面（間隔 ≤ 0.1 秒）：前段不淡出、後段不淡入，空隙補起來', () => {
  const res = run([
    { id: 's02', scene: 'fs-list', from: '#4', to: 18, slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 's03', scene: 'fs-table', from: 18.05, to: '#9e', slots: { title: '表格', head: ['甲 / 乙'], rows: ['一 / 二', '三 / 四'] } },
  ]);
  assert.deepEqual(res.errors, []);
  const a = byId(res, 's02'), b = byId(res, 's03');
  assert.equal(a.fadeOut, false);
  assert.equal(b.fadeIn, false);
  assert.equal(a.end, 18.05);
  assert.equal(a.pip && b.pip, true);
});

test('錯誤訊息寫明段落、欄位、怎麼改', () => {
  const res = run([
    { id: 's01', scene: 'concpet', from: '#2' },
    { id: 's02', scene: 'concept', from: '#99', slots: { text: '一' } },
    { id: 's02', scene: 'concept', from: '#3', to: '#2', slots: { text: '一' } },
    { id: 's04', scene: 'two-sides', from: '#5', slots: { cards: [] } },
    { id: 's05', scene: 'concept', from: '#2', colour: 'red', slots: { text: '一' } },
    { id: 's06', scene: 'concept', from: '#2', to: '+3', slots: { text: '一' } },
  ], { avoid: ['two-sides'] });
  const all = res.errors.join('\n');
  assert.match(all, /\[s01 concpet\] scene：找不到情境「concpet」（相近：concept/);
  assert.match(all, /\[s02 concept\] from：字幕沒有第 99 句（rough\.srt 共 12 句/);
  assert.match(all, /id「s02」重複了/);
  assert.match(all, /to（.*）在 from（.*）之前或相同/);
  assert.match(all, /「兩側」在 avoid 名單/);
  assert.match(all, /沒有「colour」這個欄位/);
  assert.match(all, /from／to 不能寫「\+3」.*"duration": 3/);
});

test('時間超過影片長度：起點出錯、結尾截短', () => {
  const res = run([{ id: 's01', scene: 'concept', from: 45, slots: { text: '一' } }, { id: 's02', scene: 'concept', from: 40, to: 50, slots: { text: '二' } }]);
  assert.match(res.errors.join('\n'), /起點 45s 超過影片長度 44s/);
  const r2 = run([{ id: 's02', scene: 'concept', from: 40, to: 50, slots: { text: '二' } }]);
  assert.equal(byId(r2, 's02').end, 44);
  assert.match(r2.warnings.join('\n'), /超過影片長度 44s，已截短/);
});

test('anchor 不符時警告並指出最可能的句號', () => {
  const res = run([{ id: 's01', scene: 'concept', from: '#2', anchor: '第 5 句', slots: { text: '一' } }]);
  assert.match(res.warnings.join('\n'), /anchor「第 5 句」不在 #2.*最可能是 #5/);
});

test('fx 字卡動態：host id 唯一（card-NN-k）、vars 檢查、bg 決定是否不透明', () => {
  const res = run([
    { id: 'f1', type: 'fx', fx: 29, from: '#2', to: '#2e', vars: { number: '18', label: '字' } },
    { id: 'f2', type: 'fx', fx: 29, from: '#6', to: '#6e', bg: 'dark', vars: { number: '3' } },
    { id: 'f3', type: 'fx', fx: 29, from: '#9', to: '#9e', vars: { nope: '1' } },
  ]);
  assert.equal(byId(res, 'f1').compId, 'card-29-1');
  assert.equal(byId(res, 'f2').compId, 'card-29-2');
  assert.equal(byId(res, 'f1').opaque, false);
  assert.equal(byId(res, 'f1').z, 50);
  assert.equal(byId(res, 'f2').opaque, true);
  assert.equal(byId(res, 'f1').vars.accent, L.accent);
  assert.match(res.errors.join('\n'), /vars\.nope：fx 29 沒有這個變數（可用：.*number/);
});

test('custom：檔案要存在、data-composition-id 和檔名一致', (t) => {
  const dir = tmpDir(t, 'hf-custom-');
  fs.mkdirSync(path.join(dir, 'compositions'));
  fs.writeFileSync(path.join(dir, 'compositions', 'x-flow.html'), `<!doctype html><html><body><template><div id="x-flow" data-composition-id="x-flow2"></div><script>window.__timelines['x-flow2'] = 1;</script></template></body></html>`);
  const res = run([
    { id: 'x01', type: 'custom', src: 'compositions/x-flow.html', layout: 'fullscreen', from: '#2', to: '#4e' },
    { id: 'x02', type: 'custom', src: 'compositions/x-none.html', layout: 'overlay', from: '#6', to: '#7e' },
  ], {}, dir);
  const all = res.errors.join('\n');
  assert.match(all, /data-composition-id 是「x-flow2」，要和檔名一致改成「x-flow」/);
  assert.match(all, /找不到 .*x-none\.html/);
  assert.equal(byId(res, 'x01').pip, true);
});

test('子母畫面裁切：講者置中用預設框，偏右時以講者框為中心（432×324，4:3）', () => {
  assert.deepEqual(pipGeometry('auto', [700, 200, 1220, 1000]).style, { left: -122, top: -49, width: 676, height: 380 });
  const g = pipGeometry('auto', [1000, 300, 1600, 980]);
  assert.ok(g.crop.x + g.crop.w <= 1920 && g.crop.y + g.crop.h <= 1080);
  assert.ok(Math.abs(g.crop.w / g.crop.h - 4 / 3) < 1e-6);
  assert.equal(pipGeometry([0, 0, 1920, 1080]).style.width, 432);
});

test('主合成：底片、子合成 host、子母畫面、字幕、音效、底片右移都在', () => {
  const res = runF([
    { id: 's01', scene: 'side-panel', from: '#2', to: '#4e', slots: { title: '標題', items: ['一', '二', '三'] } },
    { id: 's02', scene: 'fs-list', from: '#6', to: '#8e', slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 's03', type: 'fx', fx: 29, from: '#10', to: '#10e', vars: { number: '3' } },
  ]);
  assert.deepEqual(res.errors, []);
  const cap = buildCaptions(cues, { duration: VD });
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, sideShift: 480 });
  assert.match(html, /<video id="rough" src="assets\/rough\.mp4" data-start="0" data-duration="44"\s+data-track-index="0" data-has-audio="true" playsinline>/);
  assert.match(html, /id="el-s02" data-composition-id="s02-fs-list" data-composition-src="compositions\/s02-fs-list\.html"/);
  assert.match(html, /<video id="pipv-s02" src="assets\/rough\.mp4" data-start="18\.5" data-duration="[\d.]+" data-media-start="18\.5"[\s\S]*?muted playsinline/);
  assert.match(html, /<img id="pipf-s02" class="clip pip-frame" src="kit\/pip-frame\.png"/);
  assert.match(html, /data-variable-values='\{"number":"3","bg":"none","accent":"#[0-9A-Fa-f]{6}"\}'/);
  assert.match(html, /data-track-kind="captions"/);
  assert.match(html, /<audio id="sfx-s02" src="assets\/sfx\/alert\.wav"/);
  assert.match(html, /tl\.fromTo\('#footage', \{ x: 0 \}, \{ x: 480, duration: 0\.7, ease \}, 4\.5\);/);
  // v2 轉場（design-system §5）：全畫面由色帶帶路擦開（host clip-path＋兩條色帶 0.62 s expo.inOut），子母畫面不跟著擦；
  // 前一格講者滿版 → 子母畫面從講者原位飛入（0.75 s power3.inOut），0.62 s 外框彈出落地；段尾色帶反向收、子母畫面 0.3 s 淡出
  assert.match(html, /tl\.fromTo\('#el-s02', \{ clipPath: 'inset\(0% 0% 0% 110\.4%\)' \}, \{ clipPath: 'inset\(0% 0% 0% 0%\)', duration: 0\.62, ease: 'expo\.inOut' \}, 18\.5\);/);
  assert.match(html, /tl\.fromTo\('#tx0a', \{ x: 1920 \}, \{ x: -198, duration: 0\.62, ease: 'expo\.inOut' \}, 18\.5\);/);
  assert.match(html, /<i id="tx0b" class="v2-tx v2-tx--b" style="left:0;transform:translateX\(2070px\)"><\/i>/);
  const c = res.globals.pip.crop, k = (x) => String(r3(x)).replace('.', '\\.');
  assert.match(html, new RegExp(`tl\\.fromTo\\('#pip-s02', \\{ x: ${k(c.x - 1424)}, y: ${k(c.y - 594)}, scale: ${k(c.w / 432)}, transformOrigin: '0 0' \\}, \\{ x: 0, y: 0, scale: 1, duration: 0\\.75, ease: 'power3\\.inOut' \\}, 18\\.5\\);`));
  assert.match(html, /tl\.fromTo\('#pipf-s02', \{ opacity: 0 \}, \{ opacity: 1, duration: 0\.35, ease: 'sine\.out' \}, 19\.12\);/, '外框只淡入，不縮放');
  const s2 = byId(res, 's02'), back = r3(s2.end - 0.5);
  assert.ok(html.includes(`tl.fromTo('#el-s02', { clipPath: 'inset(0% 0% 0% 0%)' }, { clipPath: 'inset(0% 0% 0% 110.4%)', duration: 0.5, ease: 'expo.inOut', immediateRender: false }, ${back});`));
  assert.ok(html.includes(`tl.fromTo('#pip-s02, #pipf-s02', { opacity: 1 }, { opacity: 0, duration: 0.3, ease: 'sine.in', immediateRender: false }, ${back});`));
  assert.deepEqual([s2.txIn, s2.txOut], ['wipe', 'retract']);
  assert.deepEqual(byId(res, 's02').pipPieces.map((p) => [p.enter, p.exit]), [['fly', 'layer']]);
  assert.doesNotMatch(html, /id="root"/, '主合成的 root 不能叫 root（fx 子合成的根也叫 #root）');
  // DOM 順序：底片 → 情境 → 子母畫面 → 字幕 → 音效
  const order = ['id="footage"', 'id="el-s01"', 'id="pip-s02"', 'id="el-captions"', 'id="sfx-s02"'].map((k) => html.indexOf(k));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(formatReport(res), /s02｜04a 全畫面清單｜/);
});

test('--test 平移：root 長度＝秒數、底片 data-media-start＝起點、情境與音效往前移；放在 compositions/ 用 ../ 路徑', () => {
  const res = runF([
    { id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一' } },
    { id: 's02', scene: 'concept', from: '#6', to: '#7e', slots: { text: '二' } },
  ]);
  const t0 = cueStart(6) - 1, len = 6;
  const cap = buildCaptions(cues, { duration: len, offset: t0, compId: 'captions-test' });
  const { html, skipped, duration } = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, test: { t0, len } });
  assert.equal(duration, 6);
  assert.match(html, /data-composition-id="test-clip" data-start="0" data-duration="6"/);
  assert.match(html, /src="\.\.\/assets\/rough\.mp4" data-start="0" data-duration="6" data-media-start="17\.5"/);
  assert.match(html, /id="el-s02"[^>]*\n\s+data-start="1"/);
  assert.doesNotMatch(html, /el-s01/);
  assert.match(html, /<audio id="sfx-s02" src="\.\.\/assets\/sfx\/ding(?:-[23])?\.wav" data-start="1\.\d+"/);
  assert.match(html, /href="\.\.\/kit\/scene\.css"/);
  assert.match(html, /data-composition-src="compositions\/s02-concept\.html"/, 'data-composition-src 以專案根目錄為準，不加 ../');
  assert.deepEqual(skipped, []);
  // 起點落在某段中間：該段略過並回報
  const mid = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, test: { t0: cueStart(2) + 1, len: 4 } });
  assert.deepEqual(mid.skipped.map((x) => x.id), ['s01']);
  // 字幕平移
  assert.match(cap.html, /tl\.set\('#cg-6', \{ opacity: 1, visibility: 'visible' \}, 1\);/);
});

// ---------- 音效 v2：scene.json 宣告主音效＋跟節拍的附加音效 ----------
const F = 1 / 30;
const atOf = (start, rel, name) => r3(Math.max(0, start + rel - L.sfx[name].peak + F));

test('音效：版型預設——02–06、08、10–13 不配（2026-11-02）；09 只有答案 ding；測試預設的主音效落在 in+0.1', () => {
  const quiet = run([
    { id: 'a', scene: 'side-panel', from: '#2', to: '#3e', slots: { title: '標題', items: ['一', '二'] } },
    { id: 'b', scene: 'concept', from: '#5', to: '#6e', slots: { text: '一' } },
    { id: 'c', scene: 'keywords', from: '#8', to: '#10e', slots: { items: ['一', '二', '三'] } },
  ]);
  for (const id of ['a', 'b', 'c']) { assert.equal(byId(quiet, id).sfx ?? null, null, id); assert.deepEqual(byId(quiet, id).sfxExtra, [], id); }
  const s = byId(runF([{ id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一' } }]), 's01');
  assert.equal(s.sfx.name, 'ding');
  assert.equal(s.sfx.event, r3(s.start + 0.1));
  assert.equal(s.sfx.at, atOf(s.start, 0.1, 'ding'));
  assert.deepEqual(s.sfxExtra, []);
});

test('音效：07 key-point 依 tone 選 impact（重點句配咚咚，030）／alert／success', () => {
  const res = run([
    { id: 's01', scene: 'key-point', from: '#1', duration: 5, slots: { key: '一' } },
    { id: 's02', scene: 'key-point', tone: 'warn', from: '#4', duration: 5, slots: { key: '二' } },
    { id: 's03', scene: 'key-point', tone: 'good', from: '#7', duration: 5, slots: { key: '三' } },
  ]);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(['s01', 's02', 's03'].map((id) => { const it = byId(res, id); return (it.sfx || it.sfxDropped).name; }), ['impact', 'alert', 'success']);
  assert.equal(byId(res, 's01').sfx.name, 'impact', '一分鐘 3 顆在上限（5 顆）內，都留');
  assert.equal(byId(res, 's02').sfx.name, 'alert');
});

test('音效：side-panel 3 項（測試預設）→ 主 impact＋附加 click 3 顆，時間 1.3＋i×0.6', () => {
  const s = byId(runF([{ id: 's01', scene: 'side-panel', from: '#2', to: '#4e', slots: { title: '標題', items: ['一', '二', '三'] } }]), 's01');
  assert.equal(s.sfx.name, 'impact');
  assert.deepEqual(s.sfxExtra.map((c) => c.name), ['click', 'click', 'click']);
  assert.deepEqual(s.sfxExtra.map((c) => c.at), [0, 1, 2].map((i) => atOf(s.start, 1.3 + i * 0.6, 'click')));
  assert.deepEqual(s.sfxExtra.map((c) => c.volume), [1, 2, 3].map(() => Math.round(L.sfx.click.volume * 100) / 100));
});

test('音效：keywords 3 項（測試預設）→ 主 ding 在 items[0]，附加 click 2 顆', () => {
  const s = byId(runF([{ id: 's01', scene: 'keywords', from: '#2', to: '#4e', slots: { items: ['一', '二', '三'] } }]), 's01');
  assert.equal(s.sfx.event, r3(s.start + 0.2));
  assert.deepEqual(s.sfxExtra.map((c) => c.event), [r3(s.start + 0.7), r3(s.start + 1.2)]);
});

test('音效：09 qa 的 ding 在 aAt，音量＝ding 預設音量×0.8', () => {
  const s = byId(run([{ id: 's01', scene: 'qa', from: '#2', to: '#4e', slots: { q: '問', a: '答' } }]), 's01');
  assert.equal(s.errors.length, 0, s.errors.join('\n'));
  assert.equal(s.sfxExtra.length, 1);
  assert.equal(s.sfxExtra[0].name, 'ding');
  assert.equal(s.sfxExtra[0].event, r3(s.start + s.resolved.beats.aAt));
  assert.equal(s.sfxExtra[0].volume, Math.round(L.sfx.ding.volume * 0.8 * 100) / 100);
});

test('音效：sfxExtra:false 關附加；sfx:null 只關主；sfx:"alert" 換名稱落點不變', () => {
  const seg = { scene: 'side-panel', from: '#2', to: '#4e', slots: { title: '標題', items: ['一', '二', '三'] } };
  const res = runF([{ id: 's01', ...seg, sfxExtra: false }, { id: 's02', ...seg, from: '#6', to: '#8e', sfx: null }, { id: 's03', ...seg, from: '#10', to: '#12e', sfx: 'alert' }]);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(byId(res, 's01').sfxExtra, []);
  assert.equal(byId(res, 's01').sfx.name, 'impact');
  assert.equal(byId(res, 's02').sfx, undefined);
  assert.equal(byId(res, 's02').sfxExtra.length, 3);
  const s3 = byId(res, 's03');
  assert.equal(s3.sfx.name, 'alert');
  assert.equal(s3.sfx.event, s3.start);
  const bad = run([{ id: 's01', ...seg, sfxExtra: 'no' }]);
  assert.ok(bad.errors.some((e) => /sfxExtra/.test(e)));
});

test('音效：不存在的名稱 → ✖ 列出 kit/sfx.json 的段落音效（不含配樂）；配樂寫在段落 ✖', () => {
  const res = run([{ id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一' }, sfx: 'boom' }]);
  const e = res.errors.find((x) => /sfx：只能是/.test(x));
  assert.ok(e);
  const names = Object.keys(L.sfx).filter((k) => L.sfx[k].kind !== 'bgm');
  for (const n of names) assert.ok(e.includes(n), n);
  assert.ok(!e.includes('bgm-cylinder-five'));
  const r2 = run([{ id: 's05', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一' }, sfx: 'bgm-cylinder-five' }]);
  assert.ok(r2.errors.includes('[s05 concept] sfx：「bgm-cylinder-five」是配樂，不能當段落音效 → 結尾配樂寫在 plan.json 第一層的 "outro"（例 "outro": { "from": "#120" }）'), r2.errors.join('\n'));
});

test('音效：3 秒間隔只管主 cue；同段附加 cue 不受影響，起點相距 < 0.2 才丟', () => {
  const res = runF([
    { id: 's01', scene: 'side-panel', from: '#2', to: '#3e', slots: { title: '標題', items: ['一', '二', '三'] } },
    { id: 's02', scene: 'concept', from: 6, to: '#4e', slots: { text: '二' } },
  ]);
  assert.equal(byId(res, 's02').sfx, null);
  assert.equal(byId(res, 's02').sfxDropped.name, 'ding');
  assert.equal(byId(res, 's01').sfxExtra.length, 3);
  // 兩顆附加音效事件只差 0.1 秒 → 丟後者
  const close = runF([{ id: 's01', scene: 'fs-list', from: '#2', to: '#4e', slots: { title: '清單', items: [{ text: '一', at: '+1' }, { text: '二', at: '+1.1' }, { text: '三', at: '+1.5' }] } }]);
  assert.deepEqual(close.errors, []);
  assert.deepEqual(byId(close, 's01').sfxExtra.map((c) => r3(c.event - byId(close, 's01').start)), [1, 1.5]);
});

test('音效：fx 預設來自 catalog 的 sfx，plan 的 sfx 換名稱；custom 只有寫 sfx 才配', () => {
  const fx2 = L.fx.map((f) => (f.no === 1 ? { ...f, sfx: { sound: 'impact', at: 0.3 } } : f));
  const L2 = { ...L, fx: fx2 };
  const mk = (scenes) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes }, cues, videoDur: VD, lib: L2, outDir: os.tmpdir() });
  const res = mk([
    { id: 's01', type: 'fx', fx: 1, from: '#2', to: '#2e', vars: { text: '重點' } },
    { id: 's02', type: 'fx', fx: 1, from: '#6', to: '#6e', vars: { text: '重點' }, sfx: 'alert' },
    { id: 's03', type: 'fx', fx: 10, from: '#9', to: '#9e', vars: { text: '重點' } },  // fx 10 的 catalog sfx 是 null
  ]);
  assert.deepEqual(res.errors, []);
  const a = byId(res, 's01'), b = byId(res, 's02');
  assert.equal(a.sfx.name, 'impact');
  assert.equal(a.sfx.event, r3(a.start + 0.3));
  assert.equal(b.sfx.name, 'alert');
  assert.equal(b.sfx.event, r3(b.start + 0.3));
  assert.equal(byId(res, 's03').sfx, undefined);
  assert.match(formatReport(res), /impact \d+:\d\d\.\d\d/);
});

test('音效：報告欄位 impact 12.55 ＋click×3；只有附加時 — ＋click×3', () => {
  const res = runF([
    { id: 's01', scene: 'side-panel', from: '#2', to: '#4e', slots: { title: '標題', items: ['一', '二', '三'] } },
    { id: 's02', scene: 'fs-list', from: '#8', to: '#10e', sfx: null, slots: { title: '清單', items: ['一', '二', '三'] } },
  ]);
  const rep = formatReport(res);
  assert.match(rep, /s01｜.*｜impact \d+:\d\d\.\d\d ＋click×3｜/);
  assert.match(rep, /s02｜.*｜— ＋click×3｜/);
});

test('音效名稱檢查：scene.json 的 main.sound（含 tone 物件）與 catalog 的 fx sfx.sound 拼錯都 ✖', () => {
  const mk = (Lx, scenes) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes }, cues, videoDur: VD, lib: Lx, outDir: os.tmpdir() });
  const L1 = { ...L, scenes: L.scenes.map((s) => (s.key === 'concept' ? { ...s, sfx: { ...s.sfx, main: { ...s.sfx?.main, sound: 'popp' } } } : s)) };
  const r1 = mk(L1, [{ id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一般字卡' } }]);
  assert.ok(r1.errors.some((e) => /\[s01 concept\] 音效 main（情境 concept）：sfx\.json 沒有「popp」/.test(e)), r1.errors.join('\n'));
  const L2 = { ...L, scenes: L.scenes.map((s) => (s.key === 'key-point' ? { ...s, sfx: { ...s.sfx, main: { ...s.sfx?.main, sound: { default: 'ding', warn: 'alertt' } } } } : s)) };
  const r2 = mk(L2, [{ id: 's01', scene: 'key-point', from: '#2', slots: { key: '重點' } }]);
  assert.ok(r2.errors.some((e) => /sfx\.json 沒有「alertt」/.test(e)), r2.errors.join('\n'));
  const L3 = { ...L, fx: L.fx.map((f) => (f.no === 1 ? { ...f, sfx: { sound: 'impactt', at: 0.3 } } : f)) };
  const r3_ = mk(L3, [{ id: 's01', type: 'fx', fx: 1, from: '#2', to: '#2e', vars: { text: '重點' } }]);
  assert.ok(r3_.errors.some((e) => /\[s01 fx 1\] 音效 fx 1：sfx\.json 沒有「impactt」/.test(e)), r3_.errors.join('\n'));
});

// ---------- 002 pipeline-timing（specs/002-pipeline-timing/tasks.md）----------
const { outroClip, outroLine, jsonItems, jsonTop } = await imp('lib/plan.mjs');
const { parseTime, cueSeconds } = await imp('lib/time.mjs');

test('第一層 rhythm／outro／look 是認得的欄位；rhythm 寫錯 ✖ 原文；look 型別錯 ✖', () => {
  const ok = run([], { rhythm: 'spaced', look: false, outro: { from: '#11' } });
  assert.ok(!ok.errors.some((e) => /第一層沒有/.test(e)), ok.errors.join('\n'));
  assert.ok(run([], { rhythm: 'dense' }).errors.includes('rhythm 只能是 "continuous"（預設，照 style.md 連續覆蓋）或 "spaced"（要留露臉空檔），現在是 "dense" → 刪掉 rhythm，或改成 "continuous"／"spaced"'));
  assert.ok(run([], { look: true }).errors.some((e) => e.startsWith('plan.json 的 look 要是物件或 false')));
});

test('continuous：沒有畫面的區間、講者閃一下 ⚠（附 to）；0.03 s 不報；spaced 時改報舊的兩條', () => {
  const scenes = [
    { id: 's01', scene: 'concept', from: '#1', to: '#2e', slots: { text: '一' } },
    { id: 's02', scene: 'concept', from: '#3', to: '#4e', slots: { text: '二' } },
    { id: 's03', scene: 'key-point', from: 14.53, to: '#6e', slots: { key: '三' } },
  ];
  const c = run(scenes);
  assert.equal(c.rhythm, 'continuous');
  assert.ok(c.warnings.includes('[s02 concept] 和前一段 s01 之間只空 0.50s，講者會閃一下 → s01 改 "to": "#3"（0 秒相接），或拉開到 1.0s 以上'), c.warnings.join('\n'));
  assert.ok(!c.warnings.some((w) => w.startsWith('[s03') && /閃一下/.test(w)), '0.03 s 不報');
  assert.deepEqual(c.uncovered, [{ start: 21.5, end: 42.5, len: 21 }]);
  assert.ok(c.warnings.some((w) => w.startsWith('沒有畫面的區間共 1 段、21.00s → 照 style.md「連續覆蓋」')));
  assert.ok(!c.warnings.some((w) => /只露臉|開場前 30 秒/.test(w)));
  const rep = formatReport(c, { videoDur: VD });
  assert.match(rep, /\n節奏：continuous（連續覆蓋：每段講解都要有畫面；要留露臉空檔就在 plan\.json 寫 "rhythm": "spaced"）\n沒有畫面的區間（> 1\.0s）：0:21\.50–0:42\.50（21\.00s）；共 21\.00s，佔講解 50\.6%/);
  const s = run(scenes, { rhythm: 'spaced' });
  assert.ok(s.warnings.some((w) => /\[s02 concept\] 和前一段 s01 之間只露臉 0\.5s/.test(w)));
  assert.ok(s.warnings.some((w) => /開場前 30 秒已經有 3 張/.test(w)));
  assert.ok(!s.warnings.some((w) => /閃一下|沒有畫面的區間共/.test(w)));
  assert.match(formatReport(s), /節奏：spaced（留露臉空檔：開場前 30 秒最多一張、兩段之間至少露臉 3 秒）/);
  // 補到 0 秒相接、蓋滿：沒有區間
  const full = run([{ id: 's01', type: 'fx', fx: 29, bg: 'dark', from: '#1', to: '#12e', vars: { number: '1' } }]);
  assert.deepEqual(full.uncovered, []);
  assert.match(formatReport(full), /沒有畫面的區間（> 1\.0s）：無/);
});

test('只有聲音：沒蓋住 0.3 s ⚠、1.2 s ✖；報告行寫 ⚠／✖；JSON voiceUncovered 有 level', () => {
  const res = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [
    { id: 'f1', type: 'fx', fx: 29, bg: 'dark', from: 20, to: 25, vars: { number: '1' } },
    { id: 'f2', type: 'fx', fx: 29, bg: 'dark', from: 25.3, to: 28.8, vars: { number: '2' } },
  ] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), voiceOnly: [[20, 30]] });
  assert.ok(res.warnings.includes('只有聲音的區間 0:25.00–0:25.30 有 0.3s 是黑畫面 → 把前一段的 to 延到下一段的 from（0 秒相接）'), res.warnings.join('\n'));
  assert.ok(res.errors.some((e) => e.startsWith('只有聲音的區間 0:28.80–0:30.00 有 1.2s 沒有畫面')));
  assert.match(formatReport(res), /只有聲音（rough\.mp4 0:20\.00–0:30\.00，10s）：⚠ 0:25\.00–0:25\.30、✖ 0:28\.80–0:30\.00 沒被蓋住/);
  assert.deepEqual(jsonTop(res).voiceUncovered.map((g) => [g.start, g.end, g.level]), [[25, 25.3, 'warn'], [28.8, 30, 'error']]);
});

test('全寬版型：整段只有聲音的全畫面段 host 寫 data-wide、報告註明；04a 沒寫 visual ⚠、visual 要是畫廊元件；不寫背景環境開關', () => {
  const go = (visual) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [
    { id: 's01', scene: 'fs-list', from: '#1', to: '#2e', slots: { title: 'A', items: ['一', '二', '三'] } },
    { id: 's02', scene: 'fs-list', from: 20, to: 25, slots: { title: 'B', items: ['一', '二', '三'] } },
    { id: 's03', scene: 'fs-list', from: 25, to: 30, slots: { title: 'C', items: ['一', '二', '三'], visual } },
  ] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), voiceOnly: [[20, 30]] });
  const res = go('laptop');
  assert.deepEqual(res.errors, []);
  assert.deepEqual(['s01', 's02', 's03'].map((id) => !!byId(res, id).wide), [false, true, true], '有講者小視窗的不算全寬');
  assert.ok(res.warnings.some((w) => w.startsWith('[s02 fs-list] 全寬（沒有子母畫面小視窗）的清單右半邊會空 → slots 加 "visual"')), res.warnings.join('\n'));
  assert.ok(!res.warnings.some((w) => w.startsWith('[s03 fs-list] 全寬')), '寫了主視覺就不提醒');
  assert.match(formatReport(res), /s02｜[^\n]*全寬版型（主卡 1680、內容區 1676×580/);
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: buildCaptions(cues, { duration: VD }), pip: res.globals.pip, badges: res.badges });
  assert.doesNotMatch(html, /data-ambient/, '背景環境已拿掉');
  assert.match(html, /id="el-s02"[^>]*style="[^"]*" data-wide><\/div>/);
  assert.ok(go('robot').errors.some((e) => e.includes('「robot」不是畫廊的插圖元件')));
});

test('章節出場統一：後面接講者（不是全畫面動畫）＝章節自己往左擦掉，右緣跟著同一對色帶、同一個速度（0.62 秒）', () => {
  const res = run([
    { id: 's03', scene: 'fs-list', from: '#5', to: '#7e', slots: { title: 'B', items: ['一', '二', '三'] } },
    { id: 'c1', scene: 'chapter', at: '#8', slots: { num: '01', title: '章' } },
  ]);
  assert.deepEqual(res.errors, []);
  const c1 = byId(res, 'c1');
  assert.deepEqual([c1.txIn, c1.txOut, c1.chExit, c1.end], ['chapter', 'chapter', 28, 28.62]);
  assert.match(formatReport(res), /c1｜.*往左擦掉 0\.62s、色帶帶路，露出講者/);
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: buildCaptions(cues, { duration: VD }), pip: res.globals.pip });
  assert.match(html, /tl\.fromTo\('#el-c1', \{ clipPath: 'polygon\(0% 0%, 110\.4% 0%, 110\.4% 100%, 0% 100%\)' \}, \{ clipPath: 'polygon\(0% 0%, 0% 0%, 0% 100%, 0% 100%\)', duration: 0\.62, ease: 'expo\.inOut', immediateRender: false \}, 28\);/);
  assert.match(html, /tl\.fromTo\('#tx\d+a', \{ x: 1920 \}, \{ x: -198, duration: 0\.62, ease: 'expo\.inOut' \}, 28\);/);
});

test('子母畫面進場／出場＋章節墊底：透明卡→04a＝fly；04a→04a＝none；04a→章節（相隔 0.5 s）＝墊底、小視窗在章節卡擦到時收掉；章節→04a（相隔 1 s）＝章節墊底、fade', () => {
  const res = run([
    { id: 's01', scene: 'concept', from: '#1', to: '#2e', slots: { text: '一' } },
    { id: 's02', scene: 'fs-list', from: '#3', to: '#5', slots: { title: 'A', items: ['一', '二', '三'] } },
    { id: 's03', scene: 'fs-list', from: '#5', to: '#7e', slots: { title: 'B', items: ['一', '二', '三'] } },
    { id: 'c1', scene: 'chapter', at: '#8', slots: { num: '01', title: '章' } },
    { id: 's04', scene: 'fs-list', from: '#9', to: '#10e', slots: { title: 'C', items: ['一', '二', '三'] } },
  ]);
  assert.deepEqual(res.errors, []);
  const m = (id) => byId(res, id).pipPieces.map((p) => [p.enter, p.exit, p.exitDur]);
  assert.deepEqual(m('s02'), [['fly', 'none', 0]]);
  assert.deepEqual(m('s03'), [['none', 'none', 0]]);   // 102：章節卡擦到小視窗那一刻直接收掉，不疊在章節卡上淡出
  assert.deepEqual(m('s04'), [['fade', 'layer', 0]]);
  const s03 = byId(res, 's03'), c1 = byId(res, 'c1'), s04 = byId(res, 's04');
  assert.equal(c1.start, 25.5);
  assert.deepEqual([s03.end, s03.fadeOut, s03.holdFor, c1.fadeIn], [26, false, 'c1', true]);
  assert.deepEqual([c1.end, c1.fadeOut, c1.holdFor, s04.fadeIn], [29.5, false, 's04', true]);
  const rep = formatReport(res);
  assert.match(rep, /s03｜.*墊在 c1 章節下面 0\.50s（不淡出）/);
  assert.match(rep, /c1｜.*墊在 s04 下面 0\.50s（不淡出，s04 色帶擦入）/);
  // JSON：layout 與 out.pip
  const j = jsonItems(res);
  assert.deepEqual(j.find((x) => x.id === 's02').out.pip, [{ start: 8, end: 15, enter: 'fly', exit: 'none' }]);
  assert.deepEqual(['s01', 's02', 'c1'].map((id) => j.find((x) => x.id === id).layoutZh), ['疊加', '子母畫面', '全幕']);
  assert.deepEqual(jsonTop(res).chapters.map((c) => [c.id, c.cue, c.start, c.end, c.placement]), [['c1', 8, 25.5, 28, 'cover']]);
});

test('擦入擦出：media↔動畫幕（只有聲音或有講者小視窗都擦）；in 0.2 → 動畫多留 0.45 s 蓋住錄影開頭再擦出；圖片可以；相鄰 media 疊化 0.47 s；章節不擦', () => {
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-wipe-'));
  for (const f of ['assets/images/a.png', 'assets/images/b.png', 'assets/screen/v.mp4']) { fs.mkdirSync(path.dirname(path.join(pdir, f)), { recursive: true }); fs.writeFileSync(path.join(pdir, f), ''); }
  const probe = (f) => (f.endsWith('.mp4') ? { width: 1920, height: 1080, duration: 30, hasAudio: false } : { width: 1920, height: 1080 });
  const go = (scenes) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pdir, probe, voiceOnly: [[10, 30]] });
  const base = (vin) => [
    { id: 'm1', type: 'media', src: 'assets/images/a.png', from: 10, to: 20 },
    { id: 'f1', type: 'fx', fx: 29, bg: 'dark', from: 20, to: 25, vars: { number: '1' } },
    { id: 'm2', type: 'media', src: 'assets/screen/v.mp4', from: 25, to: 30, in: vin },
  ];
  const a = go(base(2));
  assert.deepEqual(a.errors, []);
  const f1 = byId(a, 'f1'), m1 = byId(a, 'm1'), m2 = byId(a, 'm2');
  assert.deepEqual([f1.wipeIn, f1.wipeOut, f1.z, f1.end, m1.postroll, m2.preroll], [true, true, 31, 25, 0.5, 0.5]);
  const rep = formatReport(a);
  assert.match(rep, /從 m1 擦入 0\.45s（m1 錄影多播 0\.50s）/);
  assert.match(rep, /擦出到 m2 0\.45s（m2 錄影提早 0\.50s 開始）/);
  assert.deepEqual(jsonItems(a).find((x) => x.id === 'f1').out.wipe, { in: true, out: true, preroll: 0, postroll: 0 });
  // in 太小（錄影不能提早）：動畫停在完成態多留 0.45 s，蓋在錄影開頭上擦出；不算重疊
  const b = go(base(0.2));
  assert.deepEqual(b.errors, []);
  assert.deepEqual([byId(b, 'f1').wipeOut, byId(b, 'f1').end, byId(b, 'm2').preroll], [true, 25.45, undefined]);
  assert.match(formatReport(b), /擦出到 m2 0\.45s（m2 的 in 只有 0\.20s 不能提早 → 停在完成態蓋住錄影開頭 0\.45s 再擦開）/);
  // 相鄰兩段 media：疊化，前一段墊在底下 0.47 s，不算整張幕重疊
  const c = go([{ id: 'm1', type: 'media', src: 'assets/images/a.png', from: 10, to: 20 }, { id: 'm3', type: 'media', src: 'assets/images/b.png', from: 20, to: 30 }]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual([byId(c, 'm3').xfade, byId(c, 'm1').end, byId(c, 'm1').wipeOut, byId(c, 'm3').wipeIn], [0.47, 20.47, undefined, undefined]);
  // 講者段（有子母畫面小視窗）也擦；章節不擦
  const d = go([{ id: 'm1', type: 'media', src: 'assets/images/a.png', from: 4, to: 8 }, { id: 'f1', type: 'fx', fx: 29, bg: 'dark', from: 8, to: 9.5, vars: { number: '1' } }]);
  assert.equal(byId(d, 'f1').wipeIn, true);
  // 072 變速錄影（retime：檔案後面沒有多的）接動畫：原本硬切 → 錄影最後一格定格 0.45 s 墊在下面，動畫照樣擦入
  const e = go([{ id: 'm1', type: 'media', src: 'assets/screen/v.mp4', from: 10, to: 20, retime: [{ at: '+0', src: 0 }, { at: '+10', src: 5 }] }, base(2)[1], { id: 'm2', type: 'media', src: 'assets/images/b.png', from: 25, to: 30 }]);
  assert.deepEqual(e.errors, []);
  assert.deepEqual([byId(e, 'f1').wipeIn, byId(e, 'm1').postroll, byId(e, 'm1').freezeTail], [true, 0.45, 0.45]);
  assert.match(formatReport(e), /從 m1 擦入 0\.45s（m1 的錄影後面沒有多的：最後一格定格 0\.45s 墊在下面）/);
  // 107 變速錄影接章節卡：章節卡講完 0.2 秒後才擦入，錄影沒有多的 → 最後一格定格到章節卡蓋滿，不露出講者、不報「講者會閃一下」
  const gap = [{ n: 1, start: 1, end: 20, text: '第一句' }, { n: 2, start: 23, end: 30, text: '第二句' }];
  const h = resolvePlan({ plan: { version: 1, scenes: [{ id: 'm1', type: 'media', src: 'assets/screen/v.mp4', from: 10, to: 20, retime: [{ at: '+0', src: 0 }, { at: '+10', src: 5 }] }, { id: 'c1', scene: 'chapter', at: '#2', slots: { num: '01', title: '開始', sub: '說明' } }] }, cues: gap, videoDur: 40, lib: L, outDir: pdir, projectDir: pdir, probe });
  assert.deepEqual(h.errors, []);
  assert.equal(byId(h, 'm1').holdFor, 'c1');
  assert.equal(r3(20 + byId(h, 'm1').freezeTail), r3(byId(h, 'c1').start + 0.5));
  assert.ok(!h.warnings.some((w) => w.includes('講者會閃一下')), h.warnings.join('\n'));
  fs.rmSync(pdir, { recursive: true });
});

test('情境動畫綁句：P.at 的句號換成秒數；註解不算；不是句號 ✖、找不到 ✖、段外 ⚠；同一支 src 兩段 ✖；報告 note', () => {
  const od = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-cue-'));
  fs.mkdirSync(path.join(od, 'compositions'));
  fs.writeFileSync(path.join(od, 'compositions', 'x-flow.html'), `<!doctype html><html><body><template id="x-flow-template"><div id="x-flow" data-composition-id="x-flow"></div><script>
  // 例：P.at('#77')
  const tl = gsap.timeline({ paused: true }); /* P.at('#66') */
  P.in('#a', P.at('#3')); P.in('#b', P.at("#3@字幕", 0.2)); P.in('#c', P.at('#99')); P.in('#d', P.at('3.2')); P.in('#e', P.at('#11'));
  window.__timelines['x-flow'] = tl;
  </script></template></body></html>`);
  const res = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [
    { id: 'x01', type: 'custom', src: 'compositions/x-flow.html', layout: 'overlay', from: '#2', to: '#4e' },
    { id: 'x02', type: 'custom', src: 'compositions/x-flow.html', layout: 'overlay', from: '#6', to: '#7e' },
  ] }, cues, videoDur: VD, lib: L, outDir: od });
  const x01 = res.allItems.find((x) => x.id === 'x01');
  assert.deepEqual(x01.cueRefs, { '#3': 8, '#3@字幕': r3(cueSeconds(parseTime('#3@字幕'), cues).sec), '#11': 36 });
  assert.ok(res.errors.some((e) => e.startsWith("[x01 custom] compositions/x-flow.html 的 P.at('#99')：") && e.includes('字幕沒有第 99 句')), res.errors.join('\n'));
  assert.ok(res.errors.includes("[x01 custom] compositions/x-flow.html 的 P.at('3.2')：只能寫句號（#N、#Ne、#N±秒、#N@詞）→ 秒數直接寫數字 P.in(sel, 3.2)，要綁句就寫 P.at('#18')"));
  assert.ok(res.warnings.includes("[x01 custom] P.at('#11') 在 0:36.00，不在這段 0:04.50–0:14.50 裡 → 改綁這段裡的句子，或把 plan.json 這段的 to 延長"));
  assert.ok(res.errors.includes('[x02 custom] src「compositions/x-flow.html」已經給 x01 用了 → 複製成另一個檔名（例 x-flow-2.html，template id 與 data-composition-id 一起改），兩段各用一支'));
  assert.ok(!Object.keys(x01.cueRefs).includes('#77') && !Object.keys(x01.cueRefs).includes('#66'));
  assert.match(formatReport(res), /綁句 3 個（#3、#3@字幕、#11）/);
  fs.rmSync(od, { recursive: true });
});

test('outro：錯誤原文 5 種；起點、對齊片尾、淡入淡出取 min；報告行', () => {
  const e = (o) => run([], { outro: o }).errors;
  // 可用清單後面可能接本機曲庫（shared/music/，git 不追蹤）的配樂
  assert.ok(e({ from: '#11', music: 'ding' }).some((x) => /^outro\.music：「ding」不是配樂（可用：bgm-cylinder-five(、[^）]+)?）→ 改成可用的配樂名稱，或寫 null 不配$/.test(x)));
  assert.ok(e({ from: '12' }).includes('outro.from：要寫 "#N" 或 "#N@詞"（結語金句講完後那一句），現在是 "12" → 改成收尾那一句的句號，例 "#120"；不寫＝只播片尾最後 30 秒'));
  assert.ok(e({ from: '#11', volume: 9 }).includes('outro.volume 要是 −20～+6 的 dB 數字（0＝預設），現在是 9 → 改成 −20～+6 之間的數字，或刪掉這個欄位用預設'));
  assert.ok(e({ from: '#11', fadeOut: 11 }).includes('outro.fadeOut 要是 0–10 的秒數（不寫＝用 kit/sfx.json 的 fadeOut），現在是 11 → 改成 0–10 之間的秒數，或刪掉這個欄位用預設'));
  assert.ok(e({ from: '#11', gain: 1 }).includes('outro 不能有「gain」→ 只能寫 from、music、volume、fadeOut'));
  // 2026-11-02 起預設不配：沒寫 music＝null
  const none = run([], { outro: { from: '#11' } });
  assert.deepEqual(none.errors, []);
  assert.equal(none.outro.music, null);
  assert.equal(outroLine(none.outro, null), '結尾配樂：這一集不配（outro.music 寫了 null，或 outro 沒寫曲名、工作區也沒有預設）');
  const res = run([], { outro: { from: '#11', music: 'bgm-cylinder-five' } });
  assert.deepEqual(res.errors, []);
  const B = L.sfx['bgm-cylinder-five'];
  assert.deepEqual([res.outro.music, res.outro.start, res.outro.span, res.outro.fadeIn, res.outro.fadeOut, res.outro.credit], ['bgm-cylinder-five', 36, 9, B.fadeIn, B.fadeOut, B.credit], '到片尾：含最後 1 秒漸隱（118 橫式也有）');
  const long = outroClip(res.outro, 40, VD + 1);
  assert.deepEqual([long.aligned, long.at, long.dur, long.fadeIn, long.fadeOut], ['from', 36, 9, 3, Math.min(B.fadeOut, 3)]);
  const short = outroClip(res.outro, 5, VD + 1);
  assert.deepEqual([short.aligned, short.at, short.dur], ['end', 40, 5]);
  assert.equal(outroLine(res.outro, short), `結尾配樂：bgm-cylinder-five 只有 5.0 秒，比 outro.from（#11，0:36.00）到片尾的 9.0 秒短，改從 0:40.00 起播、對齊片尾；這首要在影片說明欄標示出處：${B.credit}`);
  assert.match(outroLine(res.outro, long), /^結尾配樂：bgm-cylinder-five 從 0:36\.00 起播 9\.0 秒（淡入 3 秒、淡出 1\.85 秒，比人聲小 11\.0 dB）；這首要在影片說明欄標示出處：Music: "Cylinder Five" by Chris Zabriskie/);
  assert.equal(outroLine(run([], { outro: { from: '#11', music: null } }).outro, null), '結尾配樂：這一集不配（outro.music 寫了 null，或 outro 沒寫曲名、工作區也沒有預設）');
});

test('custom 的 clicks：+秒與句號各一顆 click（附加音效）；超出段 ✖；sfxExtra false 不加', () => {
  const od = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-click-'));
  fs.mkdirSync(path.join(od, 'compositions'));
  fs.writeFileSync(path.join(od, 'compositions', 'x-c.html'), `<template><div id="x-c" data-composition-id="x-c"></div><script>window.__timelines['x-c'] = gsap.timeline({ paused: true });</script></template>`);
  const go = (extra) => resolvePlan({ plan: { version: 1, scenes: [{ id: 'x01', type: 'custom', src: 'compositions/x-c.html', layout: 'overlay', from: '#2', to: '#4e', ...extra }] }, cues, videoDur: VD, lib: L, outDir: od });
  const a = go({ clicks: ['+1', '#3'] });
  const x = a.allItems[0];
  assert.deepEqual(x.sfxExtra.map((c) => [c.name, c.event]), [['click', 5.5], ['click', 8]]);
  assert.ok(go({ clicks: ['+20'] }).errors.includes('[x01 custom] clicks[0]（0:24.50）不在這段 0:04.50–0:14.50 裡 → 改成這段範圍內的句號或 +秒數'));
  assert.ok(go({ clicks: '+1' }).errors.some((e) => e.endsWith('clicks 要寫成陣列，例如 ["+3.2", "#21@安裝"] → 一顆點擊一個元素，只有一顆也要加 [ ]')));
  assert.deepEqual(go({ clicks: ['+1'], sfxExtra: false }).allItems[0].sfxExtra, []);
  fs.rmSync(od, { recursive: true });
});

// ---------- round 2：F1 常駐章節角標 ----------
test('常駐章節角標（F1）：02 段起點→下一章；子母畫面／全幕期間隱藏；chapters[] 把 02 段也算章節；chtag ⚠；chapterBadge:false 關掉', () => {
  const scenes = [
    { id: 'c01', scene: 'chapter-tag', from: '#2', to: '#3e', sfx: 'impact', slots: { num: '01', name: '痛點' } },   // 02 預設不配（2026-11-02），這裡自己寫一顆驗「不放 host、音效照放」
    { id: 's01', scene: 'concept', from: '#2', to: '#3e', chtag: true, slots: { text: '甲乙丙丁' } },
    { id: 's02', scene: 'fs-list', from: '#4', to: '#5e', slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 's03', scene: 'concept', from: '#6', to: '#7e', slots: { text: '戊己庚辛' } },
    { id: 's04', scene: 'chapter', at: '#9', slots: { num: '02', title: '解法' } },
    { id: 's05', scene: 'concept', from: '#10', to: '#11e', slots: { text: '壬癸子丑' } },
  ];
  const res = run(scenes);
  assert.deepEqual(res.errors, []);
  const c01 = byId(res, 'c01'), s02 = byId(res, 's02'), ch = byId(res, 's04');
  assert.equal(c01.noHost, true);
  assert.equal(res.chapterBadge, true);
  assert.deepEqual(res.chapters.map((c) => [c.id, c.kind, c.num]), [['c01', 'tag', '01'], ['s04', 'chapter', '02']]);
  assert.deepEqual(res.chapters[0].badge, [[c01.start, s02.start], [s02.end, ch.start]]);
  assert.deepEqual(res.chapters[1].badge, [[ch.end, VD]]);
  assert.ok(byId(res, 's01').warnings.some((w) => w.includes('chtag：不用寫，角標現在自動常駐 → 刪掉 "chtag": true（要舊的附件角標，plan.json 第一層寫 "chapterBadge": false）')));
  // 主合成：c01 不放 host（音效照放）、角標一個 clip、在子母畫面段淡出 0.3 秒
  const cap = buildCaptions(cues, { duration: VD });
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, badges: res.badges });
  assert.ok(!html.includes('id="el-c01"'));
  assert.ok(html.includes('id="sfx-c01"'));
  // 章節擦過（013）：由 02 起頭、起點露著講者的章，在起點掃過一次色帶（色帶擦開那一對）；01 章節幕的章不掃；--test 從章節起點之後開始就不掃
  assert.deepEqual(res.badges.map((b) => [b.id, !!b.sweep]), [['c01', true], ['s04', false]]);
  const sweepRe = /tl\.fromTo\('#tx\d+a', \{ x: 1920 \}, \{ x: -198, duration: 0\.62, ease: 'expo\.inOut' \}, 4\.5\);/;
  assert.match(html, sweepRe);
  assert.doesNotMatch(buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, badges: res.badges, test: { t0: 5, len: 3 } }).html, /\}, -0\.5\);/);
  assert.match(html, /<div id="chb-1" class="sc-chtag" data-chapter-badge="4\.5–[\d.]+" style="right:96px;top:56px;z-index:25;opacity:0">/);
  assert.ok(html.includes("tl.set('#chb-1', { opacity: 0 }, 0);"), '時間 0 先透明（不是 clip，靠 opacity）');
  assert.ok(html.includes(`tl.fromTo('#chb-1', { opacity: 1 }, { opacity: 0, duration: 0.3, ease: 'sine.in', immediateRender: false }, ${s02.start});`));
  // 第一次露出同 02 模板：由右擦開 0.35 → 0.12 號碼彈出 → 0.2 章名逐字（kit 的 P.*，root＝#chb）
  for (const x of ["tl.set('#chb-1', { opacity: 1 }, 4.5);", "P.wipe('#chb-1', 4.5, { dir: 'right', dur: 0.35 });", "P.pop('#chb-1 .sc-chtag__num', 4.62, { from: 0.4, dy: 0 });", "P.chars('#chb-1 .sc-chtag__name', 4.7);", "const P = SceneMotion(tl, document.getElementById('chb'));"]) assert.ok(html.includes(x), x);
  // 第二次（子母畫面段之後回來）只淡入；章節結束向右擦掉
  assert.ok(html.includes(`tl.fromTo('#chb-1', { opacity: 0 }, { opacity: 1, duration: 0.3, ease: 'sine.in', immediateRender: false }, ${s02.end});`.replace("'sine.in'", "'sine.out'")));
  assert.ok(html.includes(`P.wipeOut('#chb-1', ${r3(ch.start - 0.3)}, { dir: 'right' });`));
  assert.match(html, /<span class="sc-chtag__num">02<\/span>/);
  // --test 從子母畫面中間開始：角標一開始就是透明的
  const mid = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, badges: res.badges, test: { t0: s02.start + 1, len: 3 } });
  assert.ok(mid.html.includes("tl.set('#chb-1', { opacity: 0 }, 0);"));
  // 關掉：沒有角標、02 段照舊放 host、chtag 不 ⚠
  const off = run(scenes, { chapterBadge: false });
  assert.deepEqual(off.badges, []);
  assert.ok(!byId(off, 'c01').noHost);
  assert.ok(!off.warnings.some((w) => w.includes('chtag：不用寫')));
  assert.deepEqual(off.chapters.map((c) => c.id), ['s04']);
  assert.ok(run(scenes, { chapterBadge: 'yes' }).errors.includes('chapterBadge 只能是 true 或 false（不寫＝true：章節角標自動常駐右上角），現在是 "yes" → 不要常駐角標就寫 false，否則刪掉這個欄位'));
});

test('小節角標（sections）：每個小節一顆章號＋小節名膠囊（寬度跟著字）、全幕也露出；講到那句換一顆；格式錯 ✖、太長／第一章之前 ⚠；講稿有 ### 沒寫 sections → 印可貼的建議', () => {
  const scenes = [
    { id: 'c01', scene: 'chapter-tag', from: '#2', to: '#3e', slots: { num: '01', name: '痛點' } },
    { id: 's02', scene: 'fs-list', from: '#4', to: '#5e', slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 's03', scene: 'concept', from: '#6', to: '#7e', slots: { text: '戊己庚辛' } },
  ];
  const res = run(scenes, { sections: [{ at: '#4', name: '第一節' }, { at: '#6', name: '第二節' }] });
  assert.deepEqual(res.errors, []);
  const b = res.badges[0];
  assert.deepEqual(b.subs, [{ at: cueStart(4), name: '第一節' }, { at: cueStart(6), name: '第二節' }]);
  assert.deepEqual(b.show, [[b.start, b.end]], '全幕清單期間不藏（沒有 sections 時會藏，見上一個測試）');
  const cap = buildCaptions(cues, { duration: VD });
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, badges: res.badges });
  // 一章一個外框（露出／隱藏），每個小節一顆膠囊（寬度跟著自己的字）；講到下一節：舊的擦掉 0.25 秒、新的接著擦開
  assert.match(html, /<div id="chb-1" class="sc-secwrap" data-chapter-badge="[\d.–]+" style="right:96px;top:56px;z-index:55;opacity:0">/);
  assert.ok(html.includes('<div id="chb-1-n1" class="sc-sectag"><span class="sc-sectag__num">01</span><span class="sc-sectag__name">痛點</span></div>'), '章名那顆在最前面');
  assert.ok(html.includes('<div id="chb-1-n3" class="sc-sectag"><span class="sc-sectag__num">01</span><span class="sc-sectag__name">第二節</span></div>'));
  assert.ok(html.includes(`P.wipe('#chb-1-n1', ${b.start}, { dir: 'right', dur: 0.35 });`) && html.includes(`P.pop('#chb-1-n1 .sc-sectag__num', ${r3(b.start + 0.12)}, { from: 0.4, dy: 0 });`), '章節起點：第一顆擦開、號碼彈出');
  assert.ok(html.includes(`P.wipeOut('#chb-1-n1', ${cueStart(4)}, { dir: 'right', dur: 0.25 });`));
  assert.ok(html.includes(`P.wipe('#chb-1-n2', ${r3(cueStart(4) + 0.25)}, { dir: 'right', dur: 0.35 });`));
  const iIn = html.indexOf("P.wipe('#chb-1-n3'"), iLast = html.indexOf(`P.wipeOut('#chb-1-n3', ${r3(b.end - 0.3)}, { dir: 'right' });`);
  assert.ok(iIn >= 0 && iLast > iIn, '章節結束擦掉最後一顆，排在它的擦開之後（同一元素第一個 clipPath 補間先套用初始狀態）');
  assert.ok(!/P\.wipe(Out)?\('#chb-1',/.test(html), '外框不擦（只管露出／隱藏）');
  // 格式與提醒
  assert.ok(run(scenes, { sections: '#4' }).errors.some((e) => e.startsWith('sections 要寫成陣列')));
  assert.ok(run(scenes, { sections: [{ at: '#4@字幕', name: '甲' }] }).errors.some((e) => e.startsWith('sections[0].at：只寫 "#N"')));
  assert.ok(run(scenes, { sections: [{ at: '#6', name: '甲' }, { at: '#4', name: '乙' }] }).errors.some((e) => e.startsWith('sections[1].at：#4 不在前一個小節之後')));
  assert.ok(run(scenes, { sections: [{ at: '#4', name: '一二三四五六七八九十一二三四五六七' }] }).warnings.some((w) => w.includes('17 字，超過 12 字')));
  assert.ok(run(scenes, { sections: [{ at: '#1', name: '開場' }] }).warnings.some((w) => w.startsWith('sections[0]（#1「開場」）不在任何一章裡')));
  // 建議：講稿 ### 底下第一句對字幕；第一章之前的不列
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  fs.writeFileSync(path.join(pd, '講稿.md'), '## 開場\n\n### 開頭\n\n第 1 句字幕內容\n\n## 痛點\n\n第 2 句字幕內容\n\n### 第一節\n\n第 4 句字幕內容\n\n### 第二節\n\n```\n不是講解\n```\n第 6 句字幕內容\n');
  const sug = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pd });
  assert.ok(sug.warnings.includes('講稿有 2 個小節（###），plan.json 沒有 sections，觀眾只看得到章名 → 第一層加 "sections": [{"at":"#4","name":"第一節"},{"at":"#6","name":"第二節"}]（name 超過 12 字的自己縮短）'), sug.warnings.join('\n'));
  fs.rmSync(pd, { recursive: true });
});

test('小節角標在橫式錄影段：放不下就貼錄影畫面右上角（離右／上緣 16）、段落結束滑回；直式窄錄影放旁邊空白處；STEP 和小節名重複 ⚠ 不畫', () => {
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-secspot-'));
  fs.mkdirSync(path.join(pdir, 'assets/screen'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'assets/screen/v.mp4'), '');
  let dims = { width: 1920, height: 1080 };
  const probe = () => ({ ...dims, duration: 30, hasAudio: false });
  const scenes = [
    { id: 'c01', scene: 'chapter-tag', from: '#2', to: '#3e', slots: { num: '01', name: '痛點' } },
    { id: 'm1', type: 'media', src: 'assets/screen/v.mp4', from: '#4', to: '#5e', steps: [{ at: '#4', text: '設定資料夾' }] },
  ];
  const go = () => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, sections: [{ at: '#4', name: 'STEP 1｜設定資料夾' }] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pdir, probe });
  const res = go();
  assert.deepEqual(res.errors, []);
  const m1 = byId(res, 'm1');
  // 1920×1080 contain 在 1920×940 裡：寬 1671、左 125 → 右緣 1796 − 16 = 1780；上緣 0 → 16
  assert.deepEqual(res.badges[0].spots, [{ id: 'm1', a: m1.start, z: m1.end, dx: 1780 - 1824, dy: 16 - 56 }]);
  assert.ok(m1.warnings.some((w) => w.includes('steps[0]「設定資料夾」和右上角的小節角標「STEP 1｜設定資料夾」重複')), m1.warnings.join('\n'));
  assert.equal(m1.media.steps.list.length, 0, '重複的步驟不畫');
  const cap = buildCaptions(cues, { duration: VD });
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: cap, pip: res.globals.pip, badges: res.badges });
  assert.ok(html.includes(`tl.fromTo('#chb-1', { x: 0, y: 0 }, { x: -44, y: -40, duration: 0.35, ease: 'sine.inOut', immediateRender: false }, ${m1.start});`), '錄影段開始滑過去');
  assert.ok(html.includes(`tl.fromTo('#chb-1', { x: -44, y: -40 }, { x: 0, y: 0, duration: 0.35, ease: 'sine.inOut', immediateRender: false }, ${m1.end});`), '錄影段結束滑回');
  // 104 要點的東西在右上角：放大鏡的框被角標蓋到 ⚠；這段寫 "badge": false → 角標先收起來、下一段回來，也不再 ⚠
  const m = scenes[1];
  delete m.steps; m.lens = [{ at: '#4', until: '#4+2', box: [1780, 20, 100, 60] }];
  assert.ok(byId(go(), 'm1').warnings.some((w) => /lens\[0\] 要放大的地方在 .*被右上角的小節角標.*"badge": false/.test(w)));
  m.badge = false;
  const off = go();
  assert.deepEqual(off.errors, []);
  assert.deepEqual(byId(off, 'm1').warnings.filter((w) => w.includes('小節角標')), []);
  assert.deepEqual(off.badges[0].hide, [[m1.start, m1.end]]);
  assert.equal(off.badges[0].show.at(-1)[0], m1.end, '下一段角標回來');
  m.badge = true;
  assert.ok(go().errors.some((e) => e.includes('badge 只能寫 false')));
  delete m.badge; delete m.lens;
  // 直式手機畫面（1080×2410）：只有 421 寬、在畫面中間 → 角標放右邊空白處（平常的位置），不移
  dims = { width: 1080, height: 2410 };
  assert.equal(go().badges[0].spots, undefined);
  fs.rmSync(pdir, { recursive: true });
});

test('步驟標籤號碼：同一個小節裡累加，換小節（右上角標換字）從 1 重數；沒有 sections 時整份累加', () => {
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-stepsec-'));
  fs.mkdirSync(path.join(pdir, 'assets/screen'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'assets/screen/v.mp4'), '');
  const probe = () => ({ width: 1920, height: 1080, duration: 60, hasAudio: false });
  const scenes = [
    { id: 'c01', scene: 'chapter-tag', from: '#2', to: '#3e', slots: { num: '01', name: '痛點' } },
    { id: 'm1', type: 'media', src: 'assets/screen/v.mp4', from: '#4', to: '#5e', steps: [{ at: '#4', text: '開資料夾' }, { at: '#5', text: '選檔案' }] },
    { id: 'm2', type: 'media', src: 'assets/screen/v.mp4', from: '#6', to: '#7e', steps: [{ at: '#6', text: '按輸出' }] },
    { id: 'm3', type: 'media', src: 'assets/screen/v.mp4', from: '#8', to: '#9e', steps: [{ at: '#8', text: '等它跑完' }] },
  ];
  const nums = (sections) => {
    const res = resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, ...(sections ? { sections } : {}) }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pdir, probe });
    assert.deepEqual(res.errors, []);
    return ['m1', 'm2', 'm3'].map((id) => byId(res, id).media.steps.list.map((x) => x.n));
  };
  assert.deepEqual(nums([{ at: '#4', name: '第一節' }, { at: '#8', name: '第二節' }]), [[1, 2], [3], [1]], '第二節的第一步從 1 開始');
  assert.deepEqual(nums(null), [[1, 2], [3], [4]], '沒有 sections：整份累加（舊行為）');
  fs.rmSync(pdir, { recursive: true });
});

test('右側步驟清單（錄影段 side）：直式錄影靠左、清單卡在右邊（有小視窗時在小視窗上方）、講到那條亮起；直式錄影沒寫 side ⚠；條數太多 ✖', () => {
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-side-'));
  fs.mkdirSync(path.join(pdir, 'assets/images'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'assets/images/p.png'), '');
  const probe = () => ({ width: 1080, height: 2410 });
  const go = (extra, voiceOnly = []) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [{ id: 'm1', type: 'media', src: 'assets/images/p.png', from: '#4', to: '#6e', crop: false, ...extra }] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pdir, probe, voiceOnly });
  const side = { title: '配對手機', items: [{ at: '#4', text: '打開 App' }, { at: '#5', text: '掃 QR Code' }] };
  // 055 Q1：橫式錄影段預設不放小視窗，要露臉寫 pip: true
  const a = go({ side, pip: true });
  assert.deepEqual(a.errors, []);
  const m1 = byId(a, 'm1');
  // 1080×2410 放進左邊 [120, 47, 720, 846]（r30：90%、不貼頂）：379×846、左 291；兩條、有講者小視窗 → 卡高 112＋200＋64＝376，在 y 160–560 置中
  assert.equal(m1.media.geo.top, 47);
  assert.deepEqual([m1.media.geo.left, m1.media.geo.width, m1.media.geo.height], [291, 379, 846]);
  assert.deepEqual(m1.media.side.box, [840, 172, 960, 376]);
  assert.deepEqual(m1.media.side.items.map((x) => x.text), ['打開 App', '掃 QR Code']);
  const cap = buildCaptions(cues, { duration: VD });
  const { html } = buildMain({ items: a.items, videoDur: VD, captions: cap, pip: a.globals.pip, badges: a.badges });
  assert.ok(html.includes('<div id="msd-m1" class="clip mside"') && html.includes('<span class="mside__txt">掃 QR Code</span>'));
  assert.ok(html.includes(`tl.fromTo('#msdi-m1-2', { opacity: 0.4 }, { opacity: 1, duration: 0.3, ease: 'sine.out', immediateRender: false }, ${cueStart(5)});`), '講到第二條亮起');
  assert.ok(html.includes(`tl.fromTo('#msdi-m1-1', { opacity: 1 }, { opacity: 0.7, duration: 0.3, ease: 'sine.in', immediateRender: false }, ${cueStart(5)});`), '前一條變淡');
  // 只有聲音（沒有小視窗）：卡在 y 160–880 置中；沒寫 pip（橫式預設不放）也一樣
  assert.deepEqual(byId(go({ side, pip: true }, [[0, VD]]), 'm1').media.side.box, [840, 332, 960, 376]);
  assert.deepEqual(byId(go({ side }), 'm1').media.side.box, [840, 332, 960, 376]);
  // 沒寫 side：⚠ 提醒；有小視窗時三條放不下 ✖
  assert.ok(byId(go({}), 'm1').warnings.some((w) => w.includes('直式錄影（1080×2410）在橫式影片只佔中間一條')));
  const c = go({ pip: true, side: { title: '配對手機', items: [{ at: '#4', text: '一' }, { at: '#5', text: '二' }, { at: '#6', text: '三' }] } });
  assert.ok(c.errors.some((x) => x.includes('side 有 3 條放不下（有講者小視窗，清單在小視窗上方，最多 2 條）')), c.errors.join('\n'));
  fs.rmSync(pdir, { recursive: true });
});

test('手機直式錄影：自動裁掉上面狀態列、下面導覽列（crop）；crop: false 不裁；自己給 [x,y,w,h]；橫式不裁', () => {
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-crop-'));
  fs.mkdirSync(path.join(pdir, 'assets/images'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'assets/images/p.png'), '');
  const go = (extra, size = { width: 1080, height: 2448 }) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes: [{ id: 'm1', type: 'media', src: 'assets/images/p.png', from: '#4', to: '#6e', ...extra }] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pdir, probe: () => size, voiceOnly: [] });
  const info = (r) => byId(r, 'm1').media.info;
  const a = go({});
  assert.deepEqual(a.errors, []);
  assert.deepEqual(info(a).content, [0, 79, 1080, 2322], '1080×2448：上裁 79（狀態列）、下裁 126（導覽列）；content 是 [x0, y0, x1, y1]');
  assert.equal(info(a).crop.how, 'phone');
  assert.equal(info(go({ crop: false })).content, undefined, 'crop: false 不裁');
  assert.deepEqual(info(go({ crop: [0, 100, 1080, 2000] })).content, [0, 100, 1080, 2100]);
  assert.ok(go({ crop: [0, 100, 1080, 9000] }).errors.some((x) => x.includes('crop')), '超出錄影範圍 ✖');
  assert.equal(info(go({}, { width: 1920, height: 1080 })).content, undefined, '橫式不裁');
  fs.rmSync(pdir, { recursive: true });
});

// 範例專案第一次試剪（2026-10-31，projects/example/work.trial1）的固定檔：plan.json（sha1 931c64f3…）、rough.srt、transcript.json、3 支情境動畫
// 回歸測試：F1 角標覆蓋、F4 回饋表 13 列都要 ✖（不依賴 live 專案）
const EX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'example-trial1', 'work');
const exRun = async () => {
  const { attachWords } = await imp('build.mjs');
  const cs = attachWords(parseSrt(fs.readFileSync(path.join(EX, 'rough.srt'), 'utf8')), { transcript: path.join(EX, 'transcript.json') });
  return resolvePlan({ plan: JSON.parse(fs.readFileSync(path.join(EX, 'hyperframes', 'plan.json'), 'utf8')), cues: cs, videoDur: 153.543, lib: L, outDir: path.join(EX, 'hyperframes'), projectRel: 'projects/example' });
};

test('範例 c01–c04（F1）：每章的角標區間蓋到這章所有疊加段（扣掉不透明段）', async () => {
  const res = await exRun();
  const tags = res.chapters.filter((c) => c.kind === 'tag');
  assert.deepEqual(tags.map((c) => c.id), ['c01', 'c02', 'c03', 'c04']);
  const opaque = res.items.filter((x) => x.opaque).map((x) => [x.start, x.end]);
  tags.forEach((c, i) => {
    const end = tags[i + 1]?.start ?? res.outro?.start ?? VD;
    for (const it of res.items.filter((x) => !x.opaque && x.key !== 'chapter-tag' && x.start >= c.start - 1e-6 && x.start < end)) {
      // 這段實際露出的部分（扣掉不透明段、限在本章）都要在角標區間裡
      let parts = [[Math.max(it.start, c.start), Math.min(it.end, end)]];
      for (const [a, b] of opaque) parts = parts.flatMap(([s, e]) => (b <= s || a >= e ? [[s, e]] : [[s, a], [b, e]].filter(([x, y]) => y - x > 1e-3)));
      for (const [s, e] of parts) assert.ok(c.badge.some(([a, b]) => s >= a - 1e-6 && e <= b + 1e-6), `${c.id} 的角標 ${JSON.stringify(c.badge)} 沒蓋到 ${it.id} ${s}–${e}`);
    }
  });
});

// ---------- round 2：F4 文字對時 ----------
test('文字對時（F4）：主文字比講到早 > 1.5 s ✖、0.6–1.5 s ⚠，訊息直接給 #N@詞；綁好就不報；2 字的詞到處都有時不猜', () => {
  const cs = parseSrt('1\n00:00:01,000 --> 00:00:04,000\n手機畫面太小\n\n2\n00:00:04,500 --> 00:00:08,000\n一定要放到電腦才看得出問題\n\n3\n00:00:08,500 --> 00:00:12,000\n第三句\n');
  const go = (seg) => resolvePlan({ plan: { version: 1, scenes: [{ id: 's07', scene: 'key-point', from: '#1', to: '#2e', slots: { lead: '手機畫面太小', key: '放到電腦才看得出' }, ...seg }] }, cues: cs, videoDur: 20, lib: L, outDir: os.tmpdir() });
  const all = (r) => [...r.errors, ...r.warnings].filter((m) => m.startsWith('文字對時'));
  const bad = go({});
  assert.deepEqual(all(bad), ['文字對時：s07 的 key「放到電腦才看得出」在 0:01.15 出現，「放到電腦」0:05.31（#2）才講到 → beats.keyAt 寫 "#2@放到電腦"（沒有詞級逐字稿，講到的秒數用字數比例估）']);
  assert.ok(bad.errors.includes(all(bad)[0]));
  assert.deepEqual(all(go({ beats: { keyAt: '#2@放到電腦' } })), []);
  const w = go({ beats: { keyAt: '#2@放到電腦-1' } });
  assert.deepEqual(w.errors, []);
  assert.ok(w.warnings.includes('文字對時：s07 的 key「放到電腦才看得出」在 0:04.31 出現，「放到電腦」0:05.31（#2）才講到 → beats.keyAt 寫 "#2@放到電腦"（沒有詞級逐字稿，講到的秒數用字數比例估）'));
  // makeSrt 每句都有「字幕」：只對到 2 個字而且不只一句 → 不報
  assert.ok(!run([{ id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '轉字幕' } }]).errors.some((m) => m.startsWith('文字對時')));
});

test('文字對時：至少對到 3 字（中文連續 3 字、英文／數字整個 token、中文數字＝阿拉伯數字）才報；plan 第一層 "check": { "textSync": false } 整條跳過', async () => {
  const { spokenAt } = await imp('lib/plan.mjs');
  const cs = parseSrt('1\n00:00:01,000 --> 00:00:04,000\n這是我常用的 AI 工具\n\n2\n00:00:04,500 --> 00:00:08,000\nPodcast 錄一小時\n\n3\n00:00:08,500 --> 00:00:12,000\n字幕會出現在這個位置\n');
  const at = (t) => spokenAt(t, cs, { near: 0 });
  assert.equal(at('工具'), null, '中文 2 字不報');
  assert.equal(at('AI'), null, '英文 2 字的 token 不報');
  assert.equal(at('Podc'), null, '英文不從 token 中間對');
  assert.deepEqual([at('AI 工具').kw, at('Podcast').kw, at('一小時').kw], ['AI 工具', 'Podcast', '一小時']);
  assert.equal(at('重點會疊在這個位置').kw, '在這個位');
  // 數量詞：中文數字當 0–9、數字後的「個」不算（範例 s22「1 小時」↔「一個小時」）
  assert.equal(at('1 小時').kw, '一小時');
  assert.equal(spokenAt('3 個步驟', parseSrt('1\n00:00:01,000 --> 00:00:04,000\n總共三個步驟\n'), { near: 0 }).kw, '三個步驟');
  // 示意 plan：關掉文字對時；check 只收 textSync（布林）
  const plan = (extra) => ({ version: 1, ...extra, scenes: [{ id: 'c1', scene: 'key-point', from: '#1', to: '#3e', slots: { lead: '示意', key: '重點會疊在這個位置' } }] });
  const go = (extra) => resolvePlan({ plan: plan(extra), cues: cs, videoDur: 20, lib: L, outDir: os.tmpdir() });
  assert.ok(go({}).errors.some((m) => m.startsWith('文字對時：c1 的 key')));
  const off = go({ check: { textSync: false } });
  assert.ok(![...off.errors, ...off.warnings].some((m) => m.startsWith('文字對時')), off.errors.join('\n'));
  assert.deepEqual(go({ check: { textSync: 'no', x: 1 } }).errors.filter((m) => m.startsWith('check')), ['check 沒有「x」這個欄位（只有 textSync）→ 刪掉', 'check.textSync 只能是 true 或 false，現在是 "no" → 正式 plan.json 刪掉這個欄位']);
  assert.ok(go({ check: [] }).errors.includes('check 要是物件（例 "check": { "textSync": false }），現在是 [] → 正式 plan.json 不用寫這個欄位，刪掉'));
});

test('範例的 13 列（F4 回饋表）：--check 全部 ✖', async () => {
  const res = await exRun();
  const rows = [['s03', 'key'], ['s06', 'key'], ['s07', 'key'], ['s11', 'text'], ['s13', 'text'], ['s14', 'text'], ['s17', 'key'], ['s18', 'text'],
    ['s21', 'items[0]'], ['s21', 'items[1]'], ['s22', 'fx vars.text'], ['s23', 'items[0]'], ['s24', 'fx vars.text']];
  for (const [id, f] of rows) assert.ok(res.errors.some((e) => e.startsWith(`文字對時：${id} 的 ${f}「`)), `${id} ${f} 沒有 ✖`);
  assert.ok(res.errors.includes('文字對時：s07 的 key「放到電腦才看得出」在 0:28.84 出現，「到電腦」0:34.84（#20）才講到 → beats.keyAt 寫 "#20@到電腦"'));
  // 089：把 from 挪到 #64 這張字卡動態只剩 1 秒（to 是 #63e）→ 不叫人挪 from，改叫人換字或延 to
  assert.ok(res.errors.includes('文字對時：s22 的 fx vars.text「1 小時」在 2:08.78 出現，「一個小時」2:12.87（#64）才講到 → 卡上的字換成這段前半句講到的詞，或 to 也往後延（from 挪到「一個小時」這張卡只剩 1s，字卡動態至少 2.5s）'), '中文數字＝阿拉伯數字');
});

test('v2 轉場（design-system §5）：txIn／txOut 分類；換卡不換景（舊的幕多留 0.3 s、z＋1、只留內容區往左擦掉）；章節幕斜擦、不加色塊；--check 報 items[].out.tx 與「轉場：」一行', async () => {
  const { jsonItems, TX_IN, TX_OUT } = await imp('lib/plan.mjs');
  const res = run([
    { id: 's01', scene: 'concept', from: '#1', to: '#3', slots: { text: '甲乙丙丁' } },
    { id: 'a01', scene: 'fs-list', from: '#3', to: '#5', slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 'a02', scene: 'fs-compare', from: '#5', to: '#6e', slots: { title: '比較', leftHead: '左', rightHead: '右', left: ['一', '二'], right: ['三', '四'] } },
    { id: 'c01', scene: 'chapter', from: '#8', slots: { num: '01', title: '第一章' } },
    { id: 's02', scene: 'concept', from: '#10', to: '#11e', slots: { text: '戊己庚辛' } },
  ]);
  assert.deepEqual(res.errors, []);
  const tx = (id) => [byId(res, id).txIn, byId(res, id).txOut];
  assert.deepEqual(tx('s01'), ['band', 'cover']);
  assert.deepEqual(tx('a01'), ['wipe', 'swap']);
  assert.deepEqual(tx('a02'), ['swap', 'retract']);
  assert.deepEqual(tx('c01')[0], 'chapter');
  assert.deepEqual(tx('s02'), ['band', 'band']);
  for (const it of res.items) { assert.ok(TX_IN.includes(it.txIn), it.txIn); assert.ok(TX_OUT.includes(it.txOut), it.txOut); }
  assert.deepEqual(jsonItems(res).find((x) => x.id === 'a01').out.tx, { in: 'wipe', out: 'swap', prev: 'speaker' });
  // prev（給 04 家族與 custom 選進場）：前面露講者＝speaker、前一段也是全畫面＝fullscreen
  assert.deepEqual(['s01', 'a01', 'a02', 'c01'].map((id) => byId(res, id).prev), ['speaker', 'speaker', 'fullscreen', 'speaker']);
  const { assembleScene } = await imp('lib/assemble.mjs');
  const a02 = byId(res, 'a02');
  const asm = assembleScene({ scene: a02.scene, ctx: a02.resolved.ctx, beats: a02.resolved.beats, id: 'a02', D: a02.D, tone: a02.resolved.tone, exitFade: a02.exitFade, chapter: a02.chapter, prev: a02.prev });
  assert.match(asm.html, /<div id="a02-fs-compare" data-composition-id="a02-fs-compare"[^>]* data-prev="fullscreen">/);
  assert.match(formatReport(res), /\n轉場：色帶擦開 1（a01）；換卡不換景 1（a02）；色帶收回 1（a02）；疊加卡 2（s01、s02）；章節擦入 1（c01）｜主題：亮色$/m);
  const a01 = byId(res, 'a01'), c01 = byId(res, 'c01');
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: buildCaptions(cues, { duration: VD }), pip: res.globals.pip, speakerBox: res.globals.speakerBox });
  // 換卡：a01 的 host 多 0.3 s、退場時 z 31；接縫那一刻只留內容區，再 0.3 s power2.in 往左擦掉（之前沒有 clip）
  assert.match(html, new RegExp(`id="el-a01"[^>]*data-duration="${r3(a01.end - a01.start + 0.3)}"[^>]*data-prev="speaker" style="z-index:30"`));
  assert.ok(html.includes(`tl.set('#el-a01', { zIndex: 31 }, ${a01.end});`), '108：退場那一刻才墊高一層');
  assert.match(html, /id="el-a02"[^>]*data-prev="fullscreen"/);
  assert.ok(html.includes(`tl.fromTo('#el-a01', { clipPath: 'inset(0px 0px 0px 0px)' }, { clipPath: 'inset(96px 516px 186px 96px)', duration: 0.001, ease: 'none', immediateRender: false }, ${a01.end});`));
  assert.ok(html.includes(`tl.fromTo('#el-a01', { clipPath: 'inset(96px 516px 186px 96px)' }, { clipPath: 'inset(96px 1824px 186px 96px)', duration: 0.3, ease: 'power2.in', immediateRender: false }, ${r3(a01.end + 0.001)});`));
  assert.doesNotMatch(html, /tl\.fromTo\('#el-a02', \{ (opacity|clipPath: 'inset\(0% 0% 0% 110)/, '換卡的新幕不淡入、不擦開（新卡由段內進場）');
  // 章節：章節幕直接從左下斜擦 0.45 s，不加主色色塊（換背景會衝突）
  assert.doesNotMatch(html, /txc-c01|v2-tx-ch/);
  assert.ok(html.includes(`tl.fromTo('#el-c01', { clipPath: 'polygon(0% 100%, 0% 100%, 0% 100%)' }, { clipPath: 'polygon(0% 100%, 0% -100%, 200% 100%)', duration: 0.45, ease: 'expo.inOut' }, ${c01.start});`));
  // 主時間軸對 host 只動 opacity／clip-path（009 直式的舞台縮放寫在 host 的 CSS transform）
  for (const m of html.matchAll(/tl\.(?:fromTo|to|set)\('(#el-[^']+)'[^;]*;/g)) assert.doesNotMatch(m[0], /\b(x|y|scale|xPercent|yPercent|rotation):/, m[0]);
});

test('講者不做慢推、子母畫面外框不縮放：疊加卡期間底片不動（沒有 #footage-push）；子母畫面從講者原位（pipCrop）飛入', () => {
  const res = run([
    { id: 's01', scene: 'concept', from: '#1', to: '#3', slots: { text: '甲乙丙丁' } },
    { id: 'a01', scene: 'fs-list', from: '#3', to: '#4e', slots: { title: '清單', items: ['一', '二', '三'] } },
    { id: 's02', scene: 'concept', from: '#7', to: '#8e', slots: { text: '戊己庚辛' } },
  ]);
  assert.deepEqual(res.errors, []);
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: buildCaptions(cues, { duration: VD }), pip: res.globals.pip });
  assert.doesNotMatch(html, /footage-push/);
  assert.doesNotMatch(html, /tl\.(fromTo|to|set)\('#footage', \{[^}]*scale/, '底片沒有縮放（只有使用者在剪輯台選 punch 跳接時才有）');
  assert.match(html, /<div id="footage">\s*<video id="rough"/);
  const c = res.globals.pip.crop;
  assert.ok(html.includes(`tl.fromTo('#pip-a01', { x: ${r3(c.x - 1424)}, y: ${r3(c.y - 594)}, scale: ${r3(c.w / 432)}, transformOrigin: '0 0' }`), '飛入起點＝原位的裁切框');
  assert.doesNotMatch(html, /#pipf-a01', \{ opacity: 0, scale/, '外框只淡入');
});

test('直式（009 FR-040–043、FR-052）：講者面板 pipGeometry、臉超出面板 ⚠＋pipCrop 建議、format 寫錯 ✖、座標檢查用 1080×1920、footprint 照 canvas、版面中文', async () => {
  const { CANVAS } = await imp('lib/canvas.mjs');
  const V = CANVAS.portrait;
  // auto：裁切寬 clamp(講者框寬 × 1.3, 540, 1080)、頭頂落在面板頂端下方 40px
  const g = pipGeometry('auto', [300, 500, 780, 1100], V);
  assert.deepEqual(g.box, [0, 900, 1080, 1020]);
  assert.equal(g.crop.w, 624);
  assert.ok(Math.abs(g.crop.w / g.crop.h - 1080 / 1020) < 1e-9);
  assert.ok(Math.abs((500 - g.crop.y) * (1080 / g.crop.w) - 40) < 1e-6, '頭頂在面板頂端下 40px');
  assert.deepEqual(g.style, { left: -395, top: -825, width: 1869, height: 3323 });
  assert.equal(pipGeometry('auto', [500, 500, 600, 700], V).crop.w, 540, '最窄 540');
  assert.equal(pipGeometry('auto', [0, 0, 1080, 1900], V).crop.w, 1080, '最寬 1080');
  assert.deepEqual(pipGeometry([0, 0, 1080, 1020], null, V).style, { left: 0, top: 0, width: 1080, height: 1920 });
  // 橫式不受影響（沒傳 canvas＝橫式）
  assert.deepEqual(pipGeometry('auto', [700, 200, 1220, 1000]).style, { left: -122, top: -49, width: 676, height: 380 });
  const fs04 = { id: 's01', scene: 'fs-list', from: '#2', to: '#3e', slots: { title: '清單', items: ['一', '二', '三'] } };
  const P = (extra) => resolvePlan({ plan: { version: 1, format: 'portrait', scenes: [fs04], ...extra }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), canvas: V });
  // 臉放得進 940–1280：沒有 ⚠；講者框太高（臉＝上緣＋30% 框高）：⚠ 附建議
  assert.ok(!P({ speakerBox: [300, 500, 780, 1100] }).warnings.some((w) => w.includes('講者面板的臉')));
  const big = P({ speakerBox: [300, 500, 780, 1500] });
  assert.ok(big.warnings.some((w) => /^講者面板的臉超出 y 940–1280（估計 y 940–1459，字幕框在 1291 起）→ 講者在畫面裡太大，面板放不下整張臉：拍遠一點，或 plan\.json 寫 "pipCrop": \[/.test(w)), big.warnings.join('\n'));
  assert.equal(big.format, 'portrait');
  // 座標檢查用 1080×1920
  assert.ok(P({ speakerBox: [300, 500, 1200, 1100] }).errors.length === 0, 'speakerBox 超過 1080 不算格式錯（只有 pipCrop／frame 檢查範圍）');
  assert.ok(P({ pipCrop: [0, 0, 1500, 900] }).errors.some((e) => e.includes('pipCrop 要寫 "auto" 或 [x, y, w, h]（裁切框在 1080×1920 內）')));
  assert.ok(P({ frame: [0, 0, 1080, 1080] }).errors.some((e) => e.includes('frame 的寬高比要是 9:16（現在 1080×1080）')));
  // format 寫錯 ✖
  assert.ok(run([], { format: 'square' }).errors.some((e) => e === 'format 只能是 "landscape" 或 "portrait"（現在是 "square"）→ 直式寫 "portrait"，橫式刪掉這個欄位'));
  // footprint：直式的下方字卡帶 60–940 × 880–1240；講者框在帶裡就 ⚠，在帶上面就沒事
  const lt = { id: 's01', scene: 'concept', from: '#2', to: '#3e', slots: { text: '一句話' } };
  const Q = (box) => resolvePlan({ plan: { version: 1, format: 'portrait', speakerBox: box, scenes: [lt] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), canvas: V });
  assert.ok(Q([100, 850, 900, 1250]).warnings.some((w) => w.includes('「一般字卡」大約會蓋到講者框')));
  assert.ok(!Q([100, 300, 900, 800]).warnings.some((w) => w.includes('大約會蓋到講者框')));
  // 05 兩側：直式 ✖
  const two = resolvePlan({ plan: { version: 1, format: 'portrait', scenes: [{ id: 's09', scene: 'two-sides', from: '#2', to: '#3e', slots: { left: '一', right: '二' } }] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), canvas: V });
  assert.ok(two.errors.some((e) => e.startsWith('[s09 two-sides] 直式不提供') && e.endsWith('→ 改用 13 標題條列，或情境動畫 x-versus')), two.errors.join('\n'));
});

test('直式（009 FR-060）：fx/catalog.json portrait: "band" 的特效 ⚠「直式只剩中間一條」附同類可用的編號；"ok" 不報；橫式不報', async () => {
  const { CANVAS } = await imp('lib/canvas.mjs');
  const V = CANVAS.portrait;
  const bands = L.fx.filter((f) => f.portrait === 'band').map((f) => f.id);
  assert.deepEqual(bands, ['07', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '21', '31', '33']);
  const seg = (fx, id) => ({ id, type: 'fx', fx, from: '#2', to: '#2e', vars: { text: '重點' } });
  const R = (fx, format) => resolvePlan({ plan: { version: 1, ...(format ? { format } : {}), scenes: [seg(fx, 'f1')] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), ...(format ? { canvas: V } : {}) });
  const band = (r) => r.warnings.filter((w) => w.includes('直式只剩中間一條'));
  // 07（IMPACT）：同類有 ok 的卡 → 列出來
  assert.deepEqual(band(R(7, 'portrait')), ['[f1 fx 7] fx-07（' + L.fx.find((f) => f.id === '07').zh + '）直式只剩中間一條 → 換成 portrait: "ok" 的特效（同類可用：01、02、03、04、05、06、08）或拿掉']);
  // 10（FLOW）：同類全是 band → 換別類
  assert.match(band(R(10, 'portrait'))[0], /fx-10（.+）直式只剩中間一條 → 換成 portrait: "ok" 的特效（同類 FLOW 都是滿版，換別類）或拿掉$/);
  assert.deepEqual(band(R(1, 'portrait')), [], 'portrait: "ok" 不報');
  assert.deepEqual(band(R(7)), [], '橫式不報');
});

// 056：滿版流動字（band）橫式不寫 bg → 用 catalog 的底色（不透明整張幕，不再縮到講者旁被裁成方框）；明寫 "none" ⚠；直式、不是 band 的照舊透明
test('056 band 字卡動態：橫式 bg 不寫＝catalog 的底色（不透明）；明寫 none ⚠；直式與 ok 類照舊透明', () => {
  const seg = (fx, extra = {}) => ({ id: 'f1', type: 'fx', fx, from: '#2', to: '#2e', vars: { text: '重點' }, ...extra });
  const R = (s, portrait) => resolvePlan({ plan: { version: 1, ...(portrait ? { format: 'portrait' } : {}), scenes: [s] }, cues, videoDur: VD, lib: L, outDir: os.tmpdir() });
  const it = (r) => r.items.find((x) => x.id === 'f1');
  for (const f of L.fx.filter((x) => x.portrait === 'band')) {
    const r = R(seg(f.no));
    assert.deepEqual([it(r).bg, it(r).opaque], [f.bg, true], `fx-${f.id}`);
    assert.ok(!r.warnings.some((w) => w.includes('滿版流動字')), `fx-${f.id} 不寫 bg 不報`);
  }
  const none = R(seg(12, { bg: 'none' }));
  assert.equal(it(none).opaque, false);
  assert.ok(none.warnings.some((w) => /fx-12（.+）是滿版流動字，透明（bg: "none"）會縮到講者旁邊/.test(w)), none.warnings.join('\n'));
  assert.equal(it(R(seg(12, { bg: 'dark' }))).bg, 'dark', '明寫的照寫的');
  assert.equal(it(R(seg(1))).opaque, false, 'ok 類照舊透明');
});

test('025 只做橫式的模板動畫（規格 portrait: none）：四支新的疊加模板都標了、有替代建議', () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'shared', 'template', 'custom');
  for (const n of ['x-tags', 'x-wall', 'x-magazine', 'x-breakout']) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, `${n}.fill.json`), 'utf8'));
    assert.equal(s.portrait, 'none', n);
    assert.ok(s.portraitAlt && s.layout === 'overlay', n);
  }
});

test('025 同一張字卡動態一集最多 2 次：第 3 次 ⚠；29 數字計數不算', () => {
  const fxs = (id, n, no, vars) => ({ id, type: 'fx', fx: no, from: `#${n}`, to: `#${n}e`, vars });
  const out = run([fxs('f1', 1, 4, { text: '甲' }), fxs('f2', 2, 4, { text: '乙' }), fxs('f3', 3, 4, { text: '丙' }), fxs('n1', 4, 29, { label: '做了', number: '1', unit: '支' }), fxs('n2', 5, 29, { label: '做了', number: '2', unit: '支' }), fxs('n3', 6, 29, { label: '做了', number: '3', unit: '支' })]);
  assert.ok(byId(out, 'f3').warnings.some((w) => /字卡動態 04 這一集已經用了 2 次/.test(w)), byId(out, 'f3').warnings.join('\n') + (out.errors || []).join('\n'));
  assert.ok(!byId(out, 'f2').warnings.some((w) => /已經用了/.test(w)));
  assert.ok(!byId(out, 'n3').warnings.some((w) => /已經用了/.test(w)));
});

test('025 吸睛的模板動畫一集有上限：x-wordcut 第 2 次 ⚠，第 1 次不報', () => {
  const wc = (id, from, to) => ({ id, type: 'custom', template: 'x-wordcut', from, to, slots: { word: '剪片', openAt: from, hitAt: `${to.slice(0, -1)}@開場` } });
  const out = run([wc('x1', '#1', '#2e'), { id: 's2', scene: 'concept', from: '#3', to: '#4e', slots: { term: '名詞', desc: '說明' } }, wc('x3', '#5', '#6e')]);
  assert.ok(byId(out, 'x3').warnings.some((w) => /x-wordcut 一集最多 1 次，這是第 2 次/.test(w)), byId(out, 'x3').warnings.join('\n') + '\n' + out.errors?.join('\n'));
  assert.ok(!byId(out, 'x1').warnings.some((w) => /一集最多/.test(w)));
});

test('文字對時：fs-compare 整欄一起進，只看每欄第一項，改 beats（不叫人寫單項 at）', async () => {
  const { textSyncIssues } = await imp('lib/plan.mjs');
  const cues = [{ n: 1, start: 0, end: 2, text: '開場白' }, { n: 2, start: 5, end: 8, text: '用手勢控制開始' }, { n: 3, start: 8, end: 11, text: '很難同時啟動' }];
  const it = { type: 'scene', key: 'fs-compare', id: 's01', start: 0, end: 12, resolved: { ctx: { left: [{ text: '用手勢控制開始' }, { text: '很難同時啟動' }], right: [] }, beats: {}, listTimes: { left: [1, 1] } } };
  const out = textSyncIssues(it, cues);
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.match(out[0].msg, /left\[0\].*→ beats\.leftAt 寫 "#2@/);
});

test('相鄰兩段用同一個模板 ⚠（換一個或併成一段）；不同模板、media 不報', () => {
  const kp = (id, from, to, key) => ({ id, scene: 'key-point', from, to, slots: { lead: '前句', key } });
  const same = run([kp('s1', '#1', '#2e', '甲'), kp('s2', '#3', '#4e', '乙')]);
  assert.ok(byId(same, 's2').warnings.some((w) => /和前一段（s1）用同一個模板/.test(w)), byId(same, 's2').warnings.join('\n'));
  assert.ok(!byId(same, 's1').warnings.some((w) => /同一個模板/.test(w)));
  const apart = run([kp('s1', '#1', '#2e', '甲'), { id: 's2', scene: 'concept', from: '#3', to: '#4e', slots: { term: '名詞', desc: '說明' } }, kp('s3', '#5', '#6e', '丙')]);
  assert.ok(!apart.items.some((it) => it.warnings.some((w) => /同一個模板/.test(w))));
});

test('052／053 直式：片頭 1.5 秒內的整張幕從第 0 格開始、不做進場；全幕版縮進上半、留講者；版面節奏 ⚠ 與報告那一行', async () => {
  const { CANVAS } = await imp('lib/canvas.mjs');
  const V = CANVAS.portrait;
  const fs04 = (id, from, to) => ({ id, scene: 'fs-list', from, to, slots: { title: '清單', items: ['一', '二', '三'] } });
  const P = (scenes, plan = {}) => resolvePlan({ plan: { version: 1, format: 'portrait', speakerBox: [300, 500, 780, 1100], scenes, ...plan }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), canvas: V });
  const head = P([fs04('s01', '#1', '#4e')]);
  const s01 = head.items.find((x) => x.id === 's01');
  assert.deepEqual([s01.start, s01.fadeIn, s01.txIn, s01.pipPieces[0].enter], [0, false, 'cut', 'none']);
  assert.ok(s01.notes.some((n) => /片頭/.test(n)) || cues[0].start === 0);
  // 全幕版：直式 pip 保留（下面是講者）
  const card = P([{ id: 's01', scene: 'concept', full: true, from: '#2', to: '#4e', slots: { text: '**X**：一句定義' } }]);
  const c01 = card.items.find((x) => x.id === 's01');
  assert.deepEqual([c01.full, c01.opaque, c01.pip], [true, true, true]);
  // 版面節奏：切一半 #2–#4e 太短、又切回全身 → ⚠；報告有「版面（直式）」
  assert.ok(card.warnings.some((w) => /版面節奏（直式）：切一半只停/.test(w)));
  assert.match(card.portraitLayout, /切一半/);
});

test('037 直式講者上浮：上下分割結束、接著講者滿版 → 片段 exit＝rise、txOut＝rise，主合成做面板上浮、不做色帶收回；片尾的段、後面接別的幕、橫式都照舊', async () => {
  const { CANVAS } = await imp('lib/canvas.mjs');
  const V = CANVAS.portrait;
  const fs04 = (id, from, to) => ({ id, scene: 'fs-list', from, to, slots: { title: '清單', items: ['一', '二', '三'] } });
  const P = (scenes) => resolvePlan({ plan: { version: 1, format: 'portrait', speakerBox: [300, 500, 780, 1100], scenes }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), canvas: V });
  // 中間的段：後面是講者滿版 → 上浮
  const res = P([fs04('s01', '#2', '#4e')]);
  assert.deepEqual(res.errors, []);
  const s1 = byId(res, 's01');
  assert.deepEqual(s1.pipPieces.map((p) => [p.enter, p.exit]), [['fly', 'rise']]);
  assert.deepEqual([s1.txIn, s1.txOut, s1.riseOut], ['wipe', 'rise', true]);
  const { html } = buildMain({ items: res.items, videoDur: VD, captions: null, pip: res.globals.pip, canvas: V });
  const g = res.globals.pip, at = String(Math.round((s1.end - 0.75) * 1000) / 1000).replace('.', '\\.');
  // 面板回到滿版的位置（飛入的反向）＋裁切框打開到整支影片；上緣主色線淡出；資訊幕不擦、不淡
  const open = `inset\\(${g.style.top}px [-\\d.]+px [-\\d.]+px ${g.style.left}px\\)`;
  assert.match(html, new RegExp(`tl\\.fromTo\\('#pip-s01', \\{ x: 0, y: 0, scale: 1, transformOrigin: '0 0', clipPath: 'inset\\(0px 0px 0px 0px\\)' \\}, \\{ x: [-\\d.]+, y: [-\\d.]+, scale: [\\d.]+, transformOrigin: '0 0', clipPath: '${open}', duration: 0\\.75, ease: 'power3\\.inOut', immediateRender: false \\}, ${at}\\);`));
  assert.match(html, new RegExp(`tl\\.fromTo\\('#pipf-s01', \\{ opacity: 1 \\}, \\{ opacity: 0, duration: 0\\.2, ease: 'sine\\.in', immediateRender: false \\}, ${at}\\);`));
  assert.match(html, /<div class="pip pip--rise" id="pip-s01"/);
  assert.match(html, /\.pip--rise \{ overflow: visible; clip-path: inset\(0px 0px 0px 0px\); \}/);
  assert.doesNotMatch(html, /tl\.fromTo\('#el-s01, #bd-s01', \{ clipPath: 'inset\(0% 0% 0% 0%\)' \}, \{ clipPath: 'inset\(0% 0% 0% 110\.4%\)'/, '不做色帶收回');
  assert.doesNotMatch(html, /tl\.to\('#el-s01, #bd-s01[^']*', \{ opacity: 0/, '資訊幕不淡出（被面板蓋過去）');
  assert.match(formatReport(res), /轉場：.*講者上浮 1（s01）/);
  // 片尾 1 秒內結束的段：不上浮，延到片尾、停在完成態（046：主合成讓整個畫面漸暗）
  const tail = byId(resolvePlan({ plan: { version: 1, format: 'portrait', speakerBox: [300, 500, 780, 1100], scenes: [fs04('s01', '#11', '#12e')] }, cues, videoDur: cueEnd(12) + 0.5, lib: L, outDir: os.tmpdir(), canvas: V }), 's01');
  assert.deepEqual([tail.pipPieces.map((p) => p.exit), tail.txOut, !!tail.riseOut, tail.tailFade, tail.end], [['layer'], 'fade', false, true, cueEnd(12) + 0.5]);
  // 049 → 052 片尾：講完接 1 秒（build 接原始錄影；接不上才定格）一起淡出，總長多 1；剪輯台設了片尾淡出就不加
  const tailPlan = { version: 1, format: 'portrait', speakerBox: [300, 500, 780, 1100], scenes: [fs04('s01', '#11', '#12e')] };
  const tr = resolvePlan({ plan: tailPlan, cues, videoDur: cueEnd(12) + 0.5, lib: L, outDir: os.tmpdir(), canvas: V });
  assert.deepEqual([tr.tail, tr.finalDur], [{ id: 's01', hold: 0, fade: 1, dur: 1, voiceFade: 0.2 }, cueEnd(12) + 1.5]);
  const tf = resolvePlan({ plan: { ...tailPlan, edit: { fadeOut: 1 } }, cues, videoDur: cueEnd(12) + 0.5, lib: L, outDir: os.tmpdir(), canvas: V });
  assert.deepEqual([tf.tail, tf.finalDur], [null, cueEnd(12) + 0.5]);
  // 052：最後一段離片尾超過 1 秒（照舊收回到講者）也一樣講完定格再漸暗，只是不是哪一段動畫停著（id null）
  assert.deepEqual(P([fs04('s01', '#2', '#4e')]).tail, { id: null, hold: 0, fade: 1, dur: 1, voiceFade: 0.2 }, '最後是講者全身：講完接 1 秒再漸暗');
  // 後面直接接另一張全畫面：小視窗不動（none）
  const two = P([fs04('s01', '#2', '#4e'), fs04('s02', '#5', '#7e')]);
  assert.equal(byId(two, 's01').pipPieces.at(-1).exit === 'rise', byId(two, 's01').end < byId(two, 's02').start - 1e-6, '中間有露出講者才上浮');
  // 橫式不受影響
  const ls = byId(run([fs04('s01', '#2', '#4e')]), 's01');
  assert.deepEqual([ls.pipPieces.map((p) => p.exit), ls.txOut], [['layer'], 'retract']);
});

// ---------- 055（specs/055-feedback-guards-impl/C.md）----------
const mediaDir = () => {
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-055-'));
  fs.mkdirSync(path.join(pdir, 'assets/images'), { recursive: true });
  fs.mkdirSync(path.join(pdir, 'assets/screen'), { recursive: true });
  for (const n of ['a', 'b', 'c', 'd', 'e']) fs.writeFileSync(path.join(pdir, `assets/images/${n}.png`), '');
  return pdir;
};
const probeImg = () => ({ width: 1920, height: 1080 });
const runM = (pdir, scenes, extra = {}, canvas = null) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, ...extra }, cues, videoDur: VD, lib: L, outDir: os.tmpdir(), projectDir: pdir, probe: probeImg, ...(canvas ? { canvas } : {}) });

test('055 Q1（054 D1）：橫式的錄影、圖片段預設不放講者小視窗，寫 pip: true 才放；直式照舊有講者面板；--check --json 的 media 段帶 pip', async () => {
  const { jsonItems } = await imp('lib/plan.mjs');
  const { CANVAS } = await imp('lib/canvas.mjs');
  const pdir = mediaDir();
  const m = (extra = {}) => [{ id: 'm1', type: 'media', src: 'assets/images/a.png', from: '#3', to: '#4e', ...extra }];
  const def = runM(pdir, m());
  assert.deepEqual(def.errors, []);
  assert.equal(byId(def, 'm1').pip, false);
  assert.deepEqual(byId(def, 'm1').pipPieces, []);
  assert.equal(jsonItems(def).find((x) => x.id === 'm1').pip, false);
  assert.equal(jsonItems(def).find((x) => x.id === 'm1').layout, 'full');
  const on = runM(pdir, m({ pip: true }));
  assert.equal(byId(on, 'm1').pip, true);
  assert.ok(byId(on, 'm1').pipPieces.length > 0);
  assert.equal(jsonItems(on).find((x) => x.id === 'm1').pip, true);
  // 錄影以外的子母畫面照舊（全畫面家族沒寫 pip 一樣有小視窗）
  const fs04 = runM(pdir, [{ id: 's1', scene: 'fs-list', from: '#3', to: '#4e', slots: { title: '三件事', items: ['一', '二', '三'] } }]);
  assert.equal(byId(fs04, 's1').pip, true);
  // 直式：下半講者面板照舊
  const v = runM(pdir, m(), { format: 'portrait' }, CANVAS.portrait);
  assert.equal(byId(v, 'm1').pip, true);
  assert.equal(byId(runM(pdir, m({ pip: false }), { format: 'portrait' }, CANVAS.portrait), 'm1').pip, false);
  // qc.mjs F2：pip: false 的錄影段不算「該有小視窗」
  const Q = await imp('qc.mjs');
  assert.deepEqual(Q.pipCoverage(jsonItems(def), []).map((c) => c.id), []);
  assert.deepEqual(Q.pipCoverage(jsonItems(on), []).map((c) => [c.id, c.state]), [['m1', '有']]);
  fs.rmSync(pdir, { recursive: true });
});

test('055 k1（054 C02）：直式用到 portraitMinPx 低於直式字級下限的字卡動態 ⚠，列同類可用的；band 的照舊只報一條；橫式不報', async () => {
  const { CANVAS } = await imp('lib/canvas.mjs');
  const V = CANVAS.portrait;
  for (const f of L.fx) assert.ok(Number.isInteger(f.portraitMinPx) && f.portraitMinPx > 0, `fx-${f.id} 要有 portraitMinPx`);
  const low = L.fx.filter((f) => f.portrait !== 'band' && f.portraitMinPx < V.minTextPx).map((f) => f.id);
  assert.deepEqual(low, [], '056 起沒有低於下限的（22 文字軌道直式中間字放大到 52px）');
  // 規則本身：拿 22 當例子，假裝它的直式小字只有 42px
  const L2 = { ...L, fx: L.fx.map((f) => (f.id === '22' ? { ...f, portraitMinPx: 42 } : f)) };
  const seg = (fx) => [{ id: 'f1', type: 'fx', fx, from: '#2', to: '#2e', vars: { text: '重點' } }];
  const R = (fx, portrait) => resolvePlan({ plan: { version: 1, ...(portrait ? { format: 'portrait' } : {}), scenes: seg(fx) }, cues, videoDur: VD, lib: L2, outDir: os.tmpdir(), ...(portrait ? { canvas: V } : {}) });
  const small = (r) => r.warnings.filter((w) => w.includes('直式的小字只有'));
  const def = L2.fx.find((f) => f.id === '22');
  const alt = L2.fx.filter((f) => f.category === def.category && f.portrait !== 'band' && f.portraitMinPx >= V.minTextPx).map((f) => f.id);
  assert.deepEqual(small(R(22, true)), [`[f1 fx 22] fx-22（${def.zh}）直式的小字只有 ${def.portraitMinPx}px（< ${V.minTextPx}px）→ 換成 portraitMinPx ≥ ${V.minTextPx} 的特效（同類可用：${alt.join('、')}）或拿掉`]);
  assert.deepEqual(small(R(22, false)), [], '橫式不報');
  assert.deepEqual(small(R(1, true)), [], '01 夠大');
  assert.deepEqual(small(R(21, true)), [], 'band 的只報「直式只剩中間一條」');
});

test('055 k7（054 C07）：同一張模板卡的標籤（tag、eyebrow、lead）和別欄講同一個詞 ⚠（tag 一個實字也算）；虛字、大字之間、清單不比', () => {
  const c = (slots, id = 's1') => ({ id, scene: 'concept', from: '#3', to: '#4e', slots });
  const dup = (r) => r.warnings.filter((w) => w.includes('同一張卡講了兩次'));
  // 短影片5 s0106 v2（作者：「上下都是『課程』，資訊重複了啊」）→ 報；v3 換成「行動」→ 不報
  assert.deepEqual(dup(run([c({ tag: '課程', icon: 'graduation-cap', text: '想了解怎麼做到？**加入這堂課**' })])),
    ['[s1 concept] slots.tag「課程」和 slots.text「想了解怎麼做到？加入這堂課」都有「課」，同一張卡講了兩次 → slots.tag 換成別的詞（例：行動、重點、提醒），或 slots.text 拿掉「課」，上下兩行要互補']);
  assert.deepEqual(dup(run([c({ tag: '行動', icon: 'graduation-cap', text: '想了解怎麼做到？**加入這堂課**' })])), []);
  // 兩個中文字的詞、英文 3 字母以上（不分大小寫）
  assert.match(dup(run([c({ tag: '課程', text: '現在就**加入課程**' })]))[0] ?? '', /都有「課程」/);
  assert.match(dup(run([{ id: 's2', scene: 'key-point', from: '#3', to: '#4e', slots: { lead: 'Token 不夠用？', key: '省 token 的三招' } }]))[0] ?? '', /slots\.lead「Token 不夠用？」和 slots\.key「省 token 的三招」都有「token」/);
  // 虛字組成的詞不算（「的事」）；AI 兩個字母不算
  assert.deepEqual(dup(run([{ id: 's3', scene: 'key-point', from: '#3', to: '#4e', slots: { lead: 'AI 交代的事', key: 'AI 大小事的夥伴' } }])), []);
  // 清單（標題和項目本來就會用同一個詞）不比
  assert.deepEqual(dup(run([{ id: 's4', scene: 'fs-list', from: '#3', to: '#4e', slots: { title: '自動化三件事', items: ['自動整理信件', '回信', '排程'] } }])), []);
  // 模板動畫（custom-fill 的 slots；text 型別才比，icon 名稱不算）
  const x = run([{ id: 'x07', type: 'custom', template: 'x-point', layout: 'overlay', from: '#3', to: '#4e', slots: { tag: '這堂課', key: '讓 AI 成為懂你', sub: '能分擔大小事的夥伴', icon: 'handshake', at: '#3' } }]);
  assert.deepEqual(dup(x), [], '主宣傳片 x0107 現在的版本');
  const x2 = run([{ id: 'x07', type: 'custom', template: 'x-point', layout: 'overlay', from: '#3', to: '#4e', slots: { tag: '課程', key: '加入課程', icon: 'handshake', at: '#3' } }]);
  assert.match(dup(x2)[0] ?? '', /^\[x07 custom\] slots\.tag「課程」和 slots\.key「加入課程」都有「課程」/);
  // 大字和大字（單位、一句拆成幾段）不比
  const n = run([{ id: 'x08', type: 'custom', template: 'x-numbers', layout: 'fullscreen', from: '#3', to: '#4e', slots: { title: '每週花的時間', nameA: '手動整理', unitA: '小時', nameB: '自動整理', unitB: '小時' } }]);
  assert.deepEqual(dup(n), []);
});

test('055 k15（054 C18）：連續 3 張以上圖片快切（每張 ≤ 2.5 秒），第二張起寫 cut、whip、zoom 這類 → ⚠（108：一律疊化）；不寫、寫 fade、兩張、太長的不報', () => {
  const pdir = mediaDir();
  const img = (id, n, from, to, enter) => ({ id, type: 'media', src: `assets/images/${n}.png`, from, to, ...(enter ? { enter } : {}) });
  const burst = (enters) => runM(pdir, ['a', 'b', 'c', 'd'].map((n, i) => img(`m${i + 1}`, n, `#3+${i * 1.5}`, `#3+${(i + 1) * 1.5}`, enters[i])));
  const ws = (r) => r.warnings.filter((w) => w.includes('張快切圖片'));
  // ppa-01-1 m0201–m0206：第二張起甩鏡 → 報；硬切也報
  const tip = ' → 拿掉 enter（前後兩張自動疊化；build.mjs --autofix 會自動拿掉）';
  assert.deepEqual(ws(burst(['cut', 'cut', 'whip', 'zoom'])), [
    `[m2 media] 是連續 4 張快切圖片的第 2 張（每張 ≤ 2.5 秒），進場寫 "cut"，換圖太生硬${tip}`,
    `[m3 media] 是連續 4 張快切圖片的第 3 張（每張 ≤ 2.5 秒），進場寫 "whip"，一張張動進來眼睛不舒服${tip}`,
    `[m4 media] 是連續 4 張快切圖片的第 4 張（每張 ≤ 2.5 秒），進場寫 "zoom"，一張張動進來眼睛不舒服${tip}`,
  ]);
  // 不寫、寫 fade：疊化，不報
  const soft = burst(['cut', undefined, 'fade', undefined]);
  assert.deepEqual(ws(soft), []);
  assert.deepEqual(['m2', 'm3', 'm4'].map((id) => byId(soft, id).xfade), [0.47, 0.47, 0.47]);
  // 只有兩張、每張超過 2.5 秒：不報
  assert.deepEqual(ws(runM(pdir, [img('m1', 'a', '#3', '#3+1.5'), img('m2', 'b', '#3+1.5', '#3+3')])), []);
  assert.deepEqual(ws(runM(pdir, ['a', 'b', 'c'].map((n, i) => img(`m${i + 1}`, n, `#3+${i * 3}`, `#3+${(i + 1) * 3}`)))), []);
  fs.rmSync(pdir, { recursive: true });
});

test('089 字卡動態太短：段長不到 2.5 秒 ⚠（只會閃一下），2.5 秒以上不報', () => {
  const res = run([
    { id: 'f1', type: 'fx', fx: 29, from: '#2+1.8', to: '#2e', vars: { number: '18', label: '字' } },   // 1.2 秒
    { id: 'f2', type: 'fx', fx: 29, from: '#6', to: '#6e', vars: { number: '3' } },                    // 3 秒
  ]);
  const w = res.warnings.filter((x) => /字卡動態至少/.test(x));
  assert.equal(w.length, 1, res.warnings.join('\n'));
  assert.match(w[0], /^\[f1 fx 29[^\]]*\] 段長 1\.2s，字卡動態至少 2\.5s（只會閃一下，字來不及看）→ to 往後延到至少 0:\d\d\.\d\d；是 from 為了對到卡上的字才往後挪的，就把卡上的字換成這段前半句講到的詞$/);
});

test('118 橫式結尾也漸隱：最後是講者就多 1 秒；疊在講者身上的動畫延到片尾停在完成態、角標不擦掉；有片尾卡、剪輯台設了片尾淡出的不加', () => {
  const tag = { id: 'c01', scene: 'chapter-tag', from: '#2', to: '#3e', slots: { num: '01', name: '開始' } };
  const own = (to) => ({ id: 'x01', type: 'custom', src: 'compositions/x-c.html', layout: 'overlay', from: '#11', to });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-118-'));
  fs.mkdirSync(path.join(outDir, 'compositions'));
  fs.writeFileSync(path.join(outDir, 'compositions', 'x-c.html'), `<template><div id="x-c" data-composition-id="x-c"></div><script>window.__timelines['x-c'] = gsap.timeline({ paused: true });</script></template>`);
  const end = cueEnd(12) + 0.5;
  const go = (scenes, extra = {}) => resolvePlan({ plan: { version: 1, speakerBox: [700, 200, 1220, 1000], scenes, ...extra }, cues, videoDur: end, lib: L, outDir });
  const T = (id) => ({ id, hold: 0, fade: 1, dur: 1, voiceFade: 0.2 });
  const res = go([tag, own('#12e')]);
  assert.deepEqual(res.errors, []);
  const x = byId(res, 'x01');
  assert.deepEqual([res.tail, res.finalDur, x.tailFade, x.end, x.D], [T('x01'), end + 1, true, end, r3(end - cueStart(11))]);
  assert.deepEqual([go([tag, own('#11e')]).tail, byId(go([tag, own('#11e')]), 'x01').end], [T(null), cueEnd(11)], '離片尾超過 1 秒的照舊收掉');
  assert.equal(go([tag, own('#12e')], { edit: { fadeOut: 1 } }).tail, null);
  const main = (tail) => buildMain({ items: res.items, videoDur: end, captions: null, pip: res.globals.pip, badges: res.badges, tail }).html;
  const html = main({ ...res.tail, file: 'assets/tail-0123456789.mp4', live: true });
  assert.match(html, new RegExp(`id="el-x01"[^>]*\\n?[^>]*data-duration="${String(r3(x.D + 1)).replace('.', '\\.')}"`), '動畫多留 1 秒');
  assert.doesNotMatch(html, /P\.wipeOut\('#chb-1/, '角標留著一起暗');
  assert.match(main(null), /P\.wipeOut\('#chb-1/, '沒有漸隱時照舊擦掉');
  fs.rmSync(outDir, { recursive: true, force: true });
});
