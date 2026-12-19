// 版面節奏（027）：人像口播的畫面不要一直切。作者 2026-11-12 定的三條：
//   1. 開頭 INTRO 秒以字卡為主（講者滿版露臉，卡疊在講者上），讓觀眾先認識講者
//   2. 半螢幕一次連續至少 HALF 秒
//   3. 子母畫面（講者縮成小視窗，含中間的全幕）一次連續至少 PIP 秒
// 作者 2026-12-18 加的一條（103）：講者滿版、半螢幕、子母畫面、全螢幕（沒有小視窗的錄影、動畫）每一種一次至少連續 STAY 秒，不能閃一下就換（stayFindings）
// 這份是純函式：--check（lib/plan.mjs）、--outline、--map（lib/flow.mjs、lib/semantic-map.mjs）都用它，數字只有這一份。
//
//   modeOfHead(head)                      → 規格那一條第一行（.spec.md）是哪一種版面：card｜half｜pip｜full｜null
//   modeOfLayout(layout, key)             → --check 的 items[].layout（overlay｜side｜pip｜full）換成 card｜half｜pip｜null（章節幕、章節角標不算）
//   layoutRuns(segs)                      → 連續同一種版面的區塊 [{ mode, start, end, ids }]（segs＝[{ id, start, end, mode }]，mode 是 null 的不算）
//   layoutFindings(segs, { voice })       → 違反三條規則的地方 [{ rule, ids, start, end, secs, msg, fix }]；voice＝只有聲音的區間（那裡本來就沒有講者，不算）
//                                           秒數比較留 TOL 秒容差；segs 帶了 from／to（大綱的句號）時，fix 寫可以照抄的改法（延哪一段的 to、併哪幾段）
//   stayFindings(segs, { total, voice }) → 停不到 STAY 秒就換的地方（同上的格式，rule 'stay'）；segs 多帶 win（這一段有沒有講者小視窗，不帶＝有）；沒有段蓋住的空檔算講者滿版
//   planLayout(rows, { startOf, secsOf, modesOf }) → 每一行地圖該用哪一種版面 [{ mode, merge }]（照三條規則排；merge＝這一行沒有全畫面模板，併進前一段）
//   layoutPlanLine(rows, plan, { startOf, secsOf })  → 「0:00–0:31 字卡｜0:31–1:25 子母畫面（#15–#38）｜…」

export const RHYTHM = { intro: 30, half: 15, pip: 45, stay: 10, join: 1, absorb: 10 };
// 連續秒數差這麼一點不報（032 實跑：子母畫面 44.9 秒被 ✖，改大綱只為了湊 0.1 秒）
export const TOL = 0.5;
export const MODE_ZH = { card: '字卡', half: '半螢幕', pip: '子母畫面' };

const fmt = (t) => { const m = Math.floor(t / 60); return `${m}:${String(Math.floor(t - m * 60)).padStart(2, '0')}`; };
const r1 = (n) => Math.round(n * 10) / 10;

export function modeOfHead(head) {
  const h = String(head || '').split('\n')[0];
  if (/^\*\*media\*\*/.test(h)) return 'pip';
  if (/^\*\*fx \d/.test(h)) return 'card';                      // 字卡動態預設透明疊在講者上（寫 bg 才是整張幕）
  const tag = h.match(/^\*\*[^*]+\*\*（([^）]*)）/)?.[1] || '';
  if (/全幕/.test(tag)) return 'full';
  if (/半畫面|半螢幕/.test(tag)) return 'half';
  if (/子母畫面|全畫面/.test(tag)) return 'pip';
  if (/疊加|字卡/.test(tag)) return 'card';
  return null;
}

// 章節角標（02）不算一種版面：它是疊在別段上面的角落小標，可以和別段重疊（089：放在子母畫面中間，被當成「切回字卡」把子母畫面切成兩塊）
export const modeOfLayout = (layout, key = '') => (key === 'chapter' || key === 'chapter-tag' ? null : layout === 'overlay' ? 'card' : layout === 'side' ? 'half' : layout === 'pip' || layout === 'full' ? 'pip' : null);

export function layoutRuns(segs, { join = RHYTHM.join } = {}) {
  const runs = [];
  for (const s of [...segs].filter((x) => x.mode && x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = runs[runs.length - 1];
    if (last && last.mode === s.mode && s.start - last.end <= join + 1e-6) { last.end = Math.max(last.end, s.end); last.ids.push(s.id); }
    else runs.push({ mode: s.mode, start: s.start, end: s.end, ids: [s.id] });
  }
  return runs;
}

const inVoice = (a, b, voice) => voice.some(([x, y]) => Math.min(b, y) - Math.max(a, x) >= (b - a) * 0.6);

export function layoutFindings(segs, { voice = [], R = RHYTHM } = {}) {
  const out = [];
  const list = segs.filter((s) => s.mode && !inVoice(s.start, s.end, voice));
  // 1. 開頭 30 秒以字卡為主
  const early = list.filter((s) => s.mode !== 'card' && s.start < R.intro - 1e-6);
  if (early.length) {
    out.push({ rule: 'intro', ids: early.map((s) => s.id), start: early[0].start, end: early[early.length - 1].end, secs: null,
      msg: `開頭 ${R.intro} 秒要讓觀眾先認識講者：${early.map((s) => `${s.id}（${fmt(s.start)}，${MODE_ZH[s.mode]}）`).join('、')} 把講者縮小或推到一邊了`,
      fix: `這幾段換成疊在講者上的字卡（下方字卡、字卡動態、疊加的模板），或把起點延到 ${fmt(R.intro)} 之後` });
  }
  // 2、3. 半螢幕、子母畫面一次要連續夠久
  for (const run of layoutRuns(list)) {
    const need = run.mode === 'half' ? R.half : run.mode === 'pip' ? R.pip : 0, secs = r1(run.end - run.start);
    if (!need || secs >= need - TOL) continue;
    const ids = run.ids.length > 3 ? `${run.ids[0]}–${run.ids[run.ids.length - 1]}` : run.ids.join('、');
    const how = stretchFix(segs, run, need, R);
    out.push({ rule: run.mode, ids: run.ids, start: run.start, end: run.end, secs,
      msg: `${MODE_ZH[run.mode]}只連續 ${secs} 秒（${ids}，${fmt(run.start)}–${fmt(run.end)}），至少要 ${need} 秒：切進去馬上又切回講者，畫面會晃`,
      fix: how ? `${how}；不想併就把這幾段改成疊在講者上的字卡` : run.mode === 'pip'
        ? `把前後相鄰的段也換成全畫面的模板（或併成一段），讓子母畫面連續 ≥ ${need} 秒；湊不到就把這幾段改成疊在講者上的字卡`
        : `把這一段拉長到 ≥ ${need} 秒（併進前後一行），或改成疊在講者上的字卡` });
  }
  return out;
}

// 103：每一種畫面一次至少停 STAY 秒。和上面的區塊不一樣的地方：兩段中間露出講者的空檔也算一種（講者滿版），沒有小視窗的錄影、動畫和有小視窗的分開算
//   章節幕（mode 是 null）不算一種，前後各算各的；只有聲音的區間沒有講者，跳過；最後 join 秒內的空檔是片尾收尾，併進最後一種
const STAY_ZH = { speaker: '講者滿版', half: '半螢幕', pip: '子母畫面', full: '全螢幕' };
export function stayFindings(segs, { total, voice = [], R = RHYTHM } = {}) {
  const runs = [], list = [...segs].filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  const add = (state, start, end, id) => {
    const last = runs[runs.length - 1];
    if (last && last.state === state) { last.end = end; if (id) last.ids.push(id); } else runs.push({ state, start, end, ids: id ? [id] : [] });
  };
  let t = 0;
  for (const s of list) {
    if (s.start > t + 0.05) { add('speaker', t, s.start); t = s.start; }
    if (s.end <= t) continue;
    add(!s.mode ? null : s.mode === 'card' ? 'speaker' : s.mode === 'half' ? 'half' : s.win === false ? 'full' : 'pip', t, s.end, s.id);
    t = s.end;
  }
  if (total > t + R.join) add('speaker', t, total);
  return runs.filter((r) => r.state && r.end - r.start < R.stay - TOL && !inVoice(r.start, r.end, voice) && runs.length > 1).map((r) => {
    const k = runs.indexOf(r), prev = runs[k - 1]?.ids.slice(-1)[0], next = runs[k + 1]?.ids[0], secs = r1(r.end - r.start);
    const gap = r.state === 'speaker' && !r.ids.length;
    return { rule: 'stay', ids: r.ids, start: r.start, end: r.end, secs,
      msg: `${STAY_ZH[r.state]}只停 ${secs} 秒（${gap ? `${[prev, next].filter(Boolean).join(' 和 ')} 中間的空檔` : r.ids.join('、')}，${fmt(r.start)}–${fmt(r.end)}），每一種畫面至少要 ${R.stay} 秒：畫面會跳來跳去`,
      fix: gap ? `${prev ? `把 ${prev} 的 to 往後延` : ''}${prev && next ? '、' : ''}${next ? `把 ${next} 的 from 提早` : ''}，中間接起來不留空檔（接的地方不要先出現空卡）`
        : r.state === 'full' ? `錄影、圖片加 "pip": true 接上前後的子母畫面（小視窗擋到重點就不要加），或拉長到 ≥ ${R.stay} 秒`
          : `拉長到 ≥ ${R.stay} 秒，或換成和前後一樣的畫面接在一起` };
  });
}

// 不夠長的區塊：往後（或往前）併最少幾段就夠長，寫成照抄就能改的一句（大綱的 from／to 是句號；沒帶就回 ''，用通用的說法）
//   往後：區塊最後一段的 to 改成被併那幾段最後一段的 to；往前：區塊第一段的 from 改成被併那一段的 from
//   不跨過章節、整張幕（mode 是 null 的段），往前不併進開頭的字卡區
function stretchFix(segs, run, need, R) {
  const all = [...segs].filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  const first = all.findIndex((s) => s.id === run.ids[0]), last = all.findIndex((s) => s.id === run.ids[run.ids.length - 1]);
  if (first < 0 || last < 0 || !all[first].from || !all[last].to) return '';
  const ok = (a, b) => b - a >= need - TOL;
  // 併到第 k 段之後，再過去緊接著的同一種版面的段會接成同一個區塊，一起算
  const reachFwd = (k) => { let e = all[k].end; for (let i = k + 1; i < all.length && all[i].mode === run.mode && all[i].start - e <= R.join + 1e-6; i++) e = Math.max(e, all[i].end); return e; };
  const reachBack = (k) => { let s = all[k].start; for (let i = k - 1; i >= 0 && all[i].mode === run.mode && s - all[i].end <= R.join + 1e-6; i--) s = Math.min(s, all[i].start); return s; };
  const tries = [];
  // 併段最多併 2 段（再多一段畫面要撐太久）；子母畫面另外可以把相鄰的段換成全畫面的模板（最多 3 段）
  for (let k = last + 1; k < all.length && k - last <= 3 && all[k].to && all[k].mode; k++) {
    const end = reachFwd(k);
    if (!ok(run.start, end)) continue;
    const eat = all.slice(last + 1, k + 1).map((s) => s.id), secs = r1(end - run.start);
    if (eat.length <= 2) tries.push({ n: eat.length, text: `把 ${all[last].id} 的 to 改成 ${all[k].to}（併進 ${eat.join('、')}，那${eat.length > 1 ? '幾' : '一'}行從大綱刪掉），${MODE_ZH[run.mode]}就連續 ${secs} 秒` });
    if (run.mode === 'pip') tries.push({ n: eat.length + 0.5, text: `把 ${eat.join('、')} 也換成全畫面的模板（照 --map 那一行〔子母畫面〕的模板），子母畫面就連續 ${secs} 秒` });
    break;
  }
  for (let k = first - 1; k >= 0 && first - k <= 3 && all[k].from && all[k].mode && all[k].start >= R.intro - 1e-6; k--) {
    const start = reachBack(k);
    if (!ok(start, run.end)) continue;
    const eat = all.slice(k, first).map((s) => s.id), secs = r1(run.end - start);
    if (eat.length <= 2) tries.push({ n: eat.length, text: `把 ${all[first].id} 的 from 改成 ${all[k].from}（併進 ${eat.join('、')}，那${eat.length > 1 ? '幾' : '一'}行從大綱刪掉），${MODE_ZH[run.mode]}就連續 ${secs} 秒` });
    if (run.mode === 'pip') tries.push({ n: eat.length + 0.5, text: `把 ${eat.join('、')} 也換成全畫面的模板（照 --map 那一行〔子母畫面〕的模板），子母畫面就連續 ${secs} 秒` });
    break;
  }
  return tries.sort((a, b) => a.n - b.n).slice(0, 2).map((x) => x.text).join('；或') || '';
}

// 每一行地圖該用哪一種版面。modesOf(row) → { any: [這一行的語意有哪幾種版面的模板], first: 首選模板的版面 }
//   不看這一行自己的秒數放不放得下：同一個區塊裡的行本來就可以併成一段（--map 會說併哪一行就放得下）
export function planLayout(rows, { startOf, secsOf, modesOf, R = RHYTHM } = {}) {
  const info = rows.map((r) => { const m = modesOf(r) || {}; return { t: startOf(r) ?? 0, d: secsOf(r) ?? 0, any: m.any || [], first: m.first ?? null }; });
  const n = info.length, plan = info.map(() => ({ mode: 'card', merge: false }));
  const can = (i) => info[i].any.includes('pip');
  let k = 0;
  while (k < n && info[k].t < R.intro - 1e-6) k++;             // 開頭 30 秒開始的行：字卡
  while (k < n) {
    if (!can(k)) { k++; continue; }
    // 從這一行往後長一個子母畫面區塊：有全畫面模板的行直接收；夾在中間、沒有全畫面模板的行（重點、轉場）連續合計 ≤ absorb 秒可以併進前一段
    let j = k, end = k, pend = [], pendSecs = 0;
    const merged = [];
    while (j < n) {
      if (can(j)) { merged.push(...pend); pend = []; pendSecs = 0; end = j; j++; }
      else if (pendSecs + info[j].d <= R.absorb + TOL) { pend.push(j); pendSecs += info[j].d; j++; }   // 089：和別條一樣留 TOL 秒（10.3 秒的一行讓整支片排不出子母畫面）
      else break;
    }
    const span = info.slice(k, end + 1).reduce((s, x) => s + x.d, 0);
    const lead = info.slice(k, end + 1).reduce((s, x) => s + (x.first === 'pip' ? x.d : 0), 0);   // 首選就是全畫面模板的行有多少秒
    if (span >= R.pip - 0.05 && lead >= span * 0.5 - 0.05) for (let i = k; i <= end; i++) plan[i] = { mode: 'pip', merge: merged.includes(i) };
    k = end + 1;
  }
  // 半螢幕：字卡區裡，首選是半螢幕、而且這一行自己就夠 15 秒
  for (let i = 0; i < n; i++) if (plan[i].mode === 'card' && info[i].t >= R.intro - 1e-6 && info[i].first === 'half' && info[i].d >= R.half - 0.05) plan[i] = { mode: 'half', merge: false };
  return plan;
}

export function layoutPlanLine(rows, plan, { startOf, secsOf } = {}) {
  const blocks = [];
  rows.forEach((r, i) => {
    const a = startOf(r) ?? 0, b = a + (secsOf(r) ?? 0), last = blocks[blocks.length - 1];
    if (last && last.mode === plan[i].mode) { last.end = b; last.z = r.z; }
    else blocks.push({ mode: plan[i].mode, start: a, end: b, a: r.a, z: r.z });
  });
  return blocks.map((b) => `${fmt(b.start)}–${fmt(b.end)} ${MODE_ZH[b.mode]}${b.mode === 'card' ? '' : `（#${b.a}–#${b.z}）`}`).join('｜');
}

// 053 直式版面節奏：直式短影片只有兩種版面，「切一半」（上面資訊、下面講者：上下分割、全畫面縮進上半、錄影段）和「全身」（講者滿版，卡疊在講者身上）。
// 作者 2026-11-15：「不要一直交叉使用，若進入一個情境，至少要停留 12 秒，然後 1 分鐘最多切換 3 次，否則觀感上會不舒服」
//   portraitRuns(segs, { total })     → 從 0 到 total 的版面區塊 [{ state: split｜full, start, end, ids }]；segs＝[{ id, start, end, split }]（split＝這一段是整張幕）
//                                       整張幕之間只隔 ≤ join 秒的當成同一個「切一半」（中間那一下講者滿版不算一次切換）
//   portraitFindings(segs, { total }) → 違反兩條的地方 [{ rule: 'stay'｜'switch', msg, fix }]
export const PORTRAIT_RHYTHM = { stay: 12, switches: 3, window: 60, join: 1 };
export const STATE_ZH = { split: '切一半', full: '全身' };

export function portraitRuns(segs, { total, R = PORTRAIT_RHYTHM } = {}) {
  const splits = [];
  for (const s of [...segs].filter((x) => x.split && x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = splits[splits.length - 1];
    if (last && s.start - last.end <= R.join + 1e-6) { last.end = Math.max(last.end, s.end); last.ids.push(s.id); }
    else splits.push({ state: 'split', start: s.start, end: s.end, ids: [s.id] });
  }
  const full = (a, b) => ({ state: 'full', start: a, end: b, ids: segs.filter((x) => !x.split && x.start < b - 1e-6 && x.end > a + 1e-6).map((x) => x.id) });
  const runs = [];
  let t = 0;
  for (const s of splits) {
    // 片頭 join 秒內就開始的切一半：從第 0 格算
    if (s.start - t > R.join + 1e-6) runs.push(full(t, s.start), { ...s }); else runs.push({ ...s, start: t });
    t = s.end;
  }
  const end = Number.isFinite(total) ? total : t;
  if (end - t > 1e-6) {
    const last = runs[runs.length - 1];
    if (last && last.state === 'split' && end - t <= R.join + 1e-6) last.end = end; else runs.push(full(t, end));
  }
  return runs;
}

export function portraitFindings(segs, { total, R = PORTRAIT_RHYTHM } = {}) {
  const runs = portraitRuns(segs, { total, R }), out = [];
  const ids = (r) => (r.ids.length > 3 ? `${r.ids[0]}–${r.ids[r.ids.length - 1]}` : r.ids.join('、') || '沒有段');
  runs.forEach((r, i) => {
    const secs = r1(r.end - r.start);
    if (runs.length < 2 || secs >= R.stay - TOL) return;
    const other = STATE_ZH[r.state === 'split' ? 'full' : 'split'];
    const fix = r.state === 'split'
      ? `把 ${ids(r)} 換成疊在講者身上的（全身：疊加的模板、字卡、"layout": "overlay" 的設計段），或把前後相鄰的段也做成切一半、連成 ≥ ${R.stay} 秒`
      : `把 ${ids(r)} 也做成切一半（上下分割）、和前後接成一塊，或把前後的切一半改成疊在講者身上，讓全身連續 ≥ ${R.stay} 秒`;
    out.push({ rule: 'stay', start: r.start, end: r.end, secs,
      msg: `${STATE_ZH[r.state]}只停 ${secs} 秒（${fmt(r.start)}–${fmt(r.end)}，${ids(r)}）就切回${other}，至少要 ${R.stay} 秒`, fix });
  });
  const at = runs.slice(1).map((r) => r.start);
  for (let i = 0; i + R.switches < at.length; i++) {
    if (at[i + R.switches] - at[i] >= R.window - 1e-6) continue;
    const n = at.filter((x) => x >= at[i] - 1e-6 && x < at[i] + R.window).length;
    out.push({ rule: 'switch', start: at[i], end: at[i + R.switches], secs: null,
      msg: `${fmt(at[i])} 起 1 分鐘內切換 ${n} 次（${runs.slice(1).filter((r) => r.start >= at[i] - 1e-6 && r.start < at[i] + R.window).map((r) => `${fmt(r.start)}→${STATE_ZH[r.state]}`).join('、')}），最多 ${R.switches} 次`,
      fix: '把中間短的那一塊併進前後同一種版面（例：夾在兩個切一半中間的全身段也做成切一半），少切幾次' });
    break;
  }
  return out;
}

export const portraitLine = (runs) => runs.map((r) => `${fmt(r.start)}–${fmt(r.end)} ${STATE_ZH[r.state]}`).join('｜');
