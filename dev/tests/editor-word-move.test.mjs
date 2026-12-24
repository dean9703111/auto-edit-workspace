// 115 剪輯台改斷句（把詞搬到隔壁句）時，plan.json、動畫檔的時間要跟著講的內容走（editor/subtitles.mjs、editor/server/write.mjs）：
//   1. 剪下、貼上分在兩次自動存檔：第一次存檔的收尾不能把 "#N@素材畫板" 綁到同一句開頭的「素材」（差好幾秒、build ✖），第二次存檔詞要跟得過去
//   2. 綁句子開頭／結尾的 "#N"、"#N+秒"、"#Ne"：詞搬過句子邊界時改綁那個詞，不跟著拖過的邊界跑
// 情境照一支真實長片：第 301–304 句的斷句從「…好點子 素材畫板｜能把…」改成「…好點子｜素材畫板能把…」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imp } from './helpers.mjs';

const S = await imp('editor/subtitles.mjs');
const { opsMapper } = await imp('lib/beat-remap.mjs');
const { applySave } = await imp('editor/server/write.mjs');

const stamp = (t) => { const ms = Math.round(t * 1000), p = (x, w = 2) => String(x).padStart(w, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
const srtOf = (cs) => cs.map((c) => `${c.n}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');

const cues = () => [
  { n: 296, start: 721.867, end: 725.237, text: '叫做 DemoTool 它用 ImgX 生成圖片' },
  { n: 297, start: 725.237, end: 728.267, text: '再用 Vid 把圖片做成影片 這兩個模型' },
  { n: 298, start: 728.267, end: 730.277, text: '都已經放在這台電腦裡' },
  { n: 299, start: 730.277, end: 731.357, text: '打開一個專案' },
  { n: 300, start: 731.357, end: 735.317, text: '上面有四個分頁 剛好對應創作的四個階段' },
  { n: 301, start: 735.317, end: 738.507, text: '素材清單用來發想好點子 素材畫板' },
  { n: 302, start: 738.507, end: 741.787, text: '能把手繪的草稿變成圖 素材美化' },
  { n: 303, start: 741.787, end: 744.937, text: '可以修改圖片的細節 素材剪輯' },
  { n: 304, start: 744.937, end: 746.877, text: '則是讓圖片動起來' },
  { n: 305, start: 746.877, end: 749.277, text: '如果對結果不滿意就再生一次' },
];
const plan = () => ({
  version: 1,
  scenes: [
    { id: 'a', type: 'media', src: 'assets/screen/a.mp4', from: '#300', to: '#301@素材畫板', callouts: [{ at: '#300', until: '#301@素材畫板', box: [0, 0, 10, 10], text: '素材清單' }] },
    { id: 'b', type: 'media', src: 'assets/screen/a.mp4', from: '#301@素材畫板', to: '#302@素材美化', retime: [{ at: '#301@素材畫板', src: 5.2 }, { at: '#302@素材美化', src: 28.5 }] },
    { id: 'c', type: 'media', src: 'assets/screen/a.mp4', from: '#302@素材美化', to: '#303@素材剪輯' },
    { id: 'd', type: 'media', src: 'assets/screen/a.mp4', from: '#303@素材剪輯', to: '#304', retime: [{ at: '#303@素材剪輯', src: 10.2 }, { at: '#303+2.45', src: 12.2 }, { at: '#304', src: 13.12 }] },
    { id: 'd2', type: 'media', src: 'assets/screen/a.mp4', from: '#304', to: '#305', callouts: [{ at: '#304', until: '#303e', box: [0, 0, 10, 10], text: 'x' }] },
  ],
});
// 使用者一句一句改：每一句改字、拖邊界之後停手一秒＝一次存檔
const steps = [
  [{ op: 'set', n: 301, text: '素材清單用來發想好點子' }, { op: 'set', n: 301, end: 737.567 }],
  [{ op: 'set', n: 302, text: '素材畫板能把手繪的草稿變成圖' }, { op: 'set', n: 302, start: 737.567 }, { op: 'set', n: 302, end: 740.867 }],
  [{ op: 'set', n: 303, text: '素材美化可以修改圖片的細節' }, { op: 'set', n: 303, start: 740.867 }, { op: 'set', n: 303, end: 743.767 }],
  [{ op: 'set', n: 304, text: '素材剪輯則是讓圖片動起來' }, { op: 'set', n: 304, start: 743.767 }],
];
// 照 editor.mjs doSave 的方式連著存：上一次回傳的 kwPending 只有在 plan.json 還是那次寫的內容時才帶進下一次
function saveAll(batches, { carry = true } = {}) {
  let text = JSON.stringify(plan(), null, 2) + '\n', srt = srtOf(cues()), pending = null;
  const after = [];
  for (const ops of batches) {
    const r = applySave(text, { srt: { ops } }, { srtText: srt, videoDur: 1300, kwPending: carry ? pending : null });
    assert.deepEqual(r.errors, []);
    text = r.text ?? text; srt = r.srtText ?? srt; pending = r.kwPending;
    after.push({ plan: JSON.parse(text), cues: r.cues, pending });
  }
  return after;
}
// build 找不到詞會 ✖：每一個 "#N@詞" 都要在第 N 句找得到
function allRefsResolve(p, cs) {
  const bad = [];
  const walk = (v) => { if (typeof v === 'string') { const r = S.parseRef(v); if (r && S.refTime(v, cs) == null) bad.push(v); } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(p.scenes);
  return bad;
}

test('剪下、貼上分在兩次存檔：第一次不綁到同一句開頭的「素材」（留在原本那一刻），第二次詞跟到下一句', () => {
  const t0 = S.refTime('#301@素材畫板', cues());
  const [s1, s2] = saveAll(steps);
  const b1 = s1.plan.scenes[1];
  assert.notEqual(b1.from, '#301@素材', '不能綁到「素材清單」的「素材」（差 2 秒多）');
  assert.ok(Math.abs(S.refTime(b1.from, s1.cues) - t0) < 0.01, `第一次存檔留在原本那一刻：${b1.from}`);
  assert.deepEqual(allRefsResolve(s1.plan, s1.cues), [], 'build 不會找不到詞');
  assert.ok(s1.pending.some((e) => e.from === '#301@素材畫板'), '記著收尾前的寫法');
  const b2 = s2.plan.scenes[1];
  assert.equal(b2.from, '#302@素材畫板');
  assert.equal(b2.retime[0].at, '#302@素材畫板');
  assert.equal(s2.plan.scenes[0].to, '#302@素材畫板');
  assert.equal(s2.plan.scenes[0].callouts[0].until, '#302@素材畫板');
});

test('四句一句一句改完：每個綁詞的都跟到新的那一句，綁句子開頭的改綁原本開頭的詞，結尾的跟著搬走的詞', () => {
  const last = saveAll(steps).at(-1);
  const [a, b, c, d, d2] = last.plan.scenes;
  assert.equal(a.to, '#302@素材畫板');
  assert.equal(b.to, '#303@素材美化');
  assert.equal(b.retime[1].at, '#303@素材美化');
  assert.equal(c.from, '#303@素材美化');
  assert.equal(c.to, '#304@素材剪輯');
  assert.equal(d.from, '#304@素材剪輯');
  // 本來綁第 304 句開頭（講到「則是」那一刻）：前面多了「素材剪輯」，改綁「則是讓圖」，不跟著拖早的邊界跑
  assert.equal(d.to, '#304@則是讓圖');
  assert.equal(d.retime[2].at, '#304@則是讓圖');
  assert.equal(d2.from, '#304@則是讓圖');
  // 第 303 句開頭多了「素材美化」：+2.45 秒照原本開頭的「可以修改」算
  assert.equal(d.retime[1].at, '#303@可以修改+2.45');
  // 第 303 句結尾的「素材剪輯」搬到第 304 句：#303e 跟著詞走，還是講完「素材剪輯」那一刻
  assert.equal(d2.callouts[0].until, '#304e@素材剪輯');
  assert.deepEqual(allRefsResolve(last.plan, last.cues), []);
  assert.deepEqual(last.pending, [], '都跟過去了，沒有還記著的');
});

test('一次存檔改完（打字途中沒停手）和分四次存檔結果一樣', () => {
  const once = saveAll([steps.flat()]).at(-1);
  const split = saveAll(steps).at(-1);
  assert.deepEqual(once.plan.scenes, split.plan.scenes);
});

test('兩次存檔之間 plan.json 被別人改過（不帶 kwPending）：留在原本那一刻，不會亂綁', () => {
  const t0 = S.refTime('#301@素材畫板', cues());
  const [, s2] = saveAll(steps.slice(0, 2), { carry: false });
  const b = s2.plan.scenes[1];
  assert.ok(!/^#30[12]@素材$/.test(b.from), b.from);
  assert.ok(Math.abs(S.refTime(b.from, s2.cues) - t0) < 0.01, `${b.from} 留在原本那一刻`);
});

test('收尾後被剪輯改掉的位置不再換回來', () => {
  const text = JSON.stringify(plan(), null, 2) + '\n';
  const r1 = applySave(text, { srt: { ops: steps[0] } }, { srtText: srtOf(cues()), videoDur: 1300 });
  const settled = JSON.parse(r1.text).scenes[1].from;
  const r2 = applySave(r1.text, { segments: { b: { from: '#300' } } }, { srtText: r1.srtText, videoDur: 1300, kwPending: r1.kwPending });
  assert.deepEqual(r2.errors, []);
  assert.ok(!r2.kwPending.some((e) => e.path.join('.') === 'scenes.1.from'), `使用者把 from 改成 #300（原本 ${settled}），不再記著`);
  assert.ok(r2.kwPending.some((e) => e.path.join('.') === 'scenes.1.retime.0.at'), '沒被改的照樣記著');
});

test('只改錯字、開頭結尾沒變：綁句子開頭結尾的 #N、#Ne 不動', () => {
  const p = { version: 1, scenes: [{ id: 'x', type: 'media', src: 'a.mp4', from: '#304', to: '#304e' }] };
  const r = S.replay(cues(), p, [{ op: 'set', n: 304, text: '則是讓圖片都動起來' }]);
  assert.equal(r.plan.scenes[0].from, '#304');
  assert.equal(r.plan.scenes[0].to, '#304e');
  // 開頭的字被改掉（不是搬走）：也不動
  const r2 = S.replay(cues(), p, [{ op: 'set', n: 304, text: '就是讓圖片動起來' }]);
  assert.equal(r2.plan.scenes[0].from, '#304');
});

test('開頭的字搬到前一句：#N 綁搬走的那個詞，跟到前一句（還是講到那個詞的那一刻）', () => {
  const p = { version: 1, scenes: [{ id: 'x', type: 'media', src: 'a.mp4', from: '#304', to: '#305' }] };
  const r = S.replay(cues(), p, [
    { op: 'set', n: 304, text: '讓圖片動起來' },
    { op: 'set', n: 303, text: '可以修改圖片的細節 素材剪輯則是' },
  ]);
  assert.equal(r.plan.scenes[0].from, '#303@則是');
});

test('改字之後詞只改了後半（還在原本的位置）：照舊綁留著的開頭幾個字', () => {
  const cs = [{ n: 1, start: 0, end: 3, text: '把 Claude Code 打開' }, { n: 2, start: 3, end: 5, text: '下一句' }];
  const p = { version: 1, scenes: [{ id: 'x', type: 'media', src: 'a.mp4', from: '#1@把 Claude', to: '#2' }] };
  const r = applySave(JSON.stringify(p), { srt: { ops: [{ op: 'set', n: 1, text: '把 Claude 打開' }] } }, { srtText: srtOf(cs), videoDur: 10 });
  assert.deepEqual(r.errors, []);
  assert.equal(JSON.parse(r.text ?? JSON.stringify(p)).scenes[0].from, '#1@把 Claude');
  const p2 = { version: 1, scenes: [{ id: 'x', type: 'media', src: 'a.mp4', from: '#1@Claude Code', to: '#2' }] };
  const r2 = applySave(JSON.stringify(p2), { srt: { ops: [{ op: 'set', n: 1, text: '把 Claude 打開' }] } }, { srtText: srtOf(cs), videoDur: 10 });
  assert.equal(JSON.parse(r2.text).scenes[0].from, '#1@Claude');
});

test('動畫檔、鏡位腳本（opsMapper）同一套：#298 前面多了「這兩個模型」改綁「都已經放」，#297e 跟著「兩個模型」到下一句', () => {
  const ops = [
    { op: 'set', n: 297, text: '再用 Vid 把圖片做成影片' }, { op: 'set', n: 297, end: 727.467 },
    { op: 'set', n: 298, text: '這兩個模型都已經放在這台電腦裡' }, { op: 'set', n: 298, start: 727.467 },
  ];
  const mp = opsMapper(cues(), ops);
  assert.equal(S.fmtRef(mp.map(S.parseRef('#298'))), '#298@都已經放');
  assert.equal(S.fmtRef(mp.map(S.parseRef('#297e'))), '#298e@兩個模型');
  assert.equal(S.fmtRef(mp.map(S.parseRef('#297@Vid'))), '#297@Vid');
});
