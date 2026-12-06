// 093 聲音檢查：人聲軌用兩種設定各辨識一次，逐字對照 work/rough.srt，兩次都聽到不一樣才列（純函式在上面，檔案與辨識在 runVoiceCheck）。
//
//   charsOfCues(cues)                    → { C: 比對用的字, T: 每個字的秒數, K: 第幾則, I: 那則裡的第幾個字 }（字幕的字照則內字數平均排時間）
//   charsOfWords(words)                  → { C, T, S: 每個字的起, E: 每個字的迄 }（辨識結果；一個詞的時間照字數平均分）
//   alignChars(A, At, B, Bt, band)       → [{ op: '=' | 's' | 'd' | 'i', i?, j? }]：字幕字 A 和辨識字 B 的編輯距離對齊（只在前後 band 秒內找，長片才算得動）
//   cueDiffs(cues, a, b, ops)            → 每則：{ miss: Set<字幕字的位置>, subs: [{ at, del, add }], adds: [{ at, add, from, to }] }
//   ignorable(del, add)                  → 這組差異是辨識工具的問題（Claude→cloud、數字寫法、語助詞），不是錄音的問題
//   findIssues(cues, passA, passB, opts) → [{ id, cues, from, to, kind, text, heard, words, why, camera, suggest, cut, diff }]：兩次都聽到才列，連續幾則合成一處
//   cameraRanges(project)                → rough.mp4 上真人入鏡（assets/camera）的區間
//   reportMd(result, opts)               → work/reports/聲音檢查.md
//   runVoiceCheck(P, opts)               → 跑兩次辨識、找差異、寫 work/voice-check.json 與報告
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parseSrt } from './srt.mjs';
import { normText, clock1, r3 } from './time.mjs';
import { foldZh, toTrad } from './zh.mjs';
import { keptSegments, sourceToRough } from './transcript-map.mjs';

export const VC = Object.freeze({
  band: 15,          // 對齊時只在前後幾秒內找
  gapJoin: 1.0,      // 相鄰兩則都有問題、中間停不到這麼久：合成一處（一次補錄）
  maxCues: 4,        // 一處最多幾則
  contentRun: 3,     // 連續幾個字不一樣算「內容不同」（以下算發音）
  cutMinChars: 6,    // 錄音多講幾個字以上才提議「剪掉多講的」
  cutMinSec: 1.2,    // 多講的那段至少幾秒才提議剪
  cutEdge: 0.25,     // 多講的那段前後這麼近還有字幕的字＝夾在句子中間，剪了會斷
  wordPad: 0.05,     // 剪的範圍前後多留
});

// 語助詞、虛詞：只差這些不算（兩邊都只有這些字時）
const SOFT = new Set([...'的地得了啊阿呢吧嗎嘛呀哦喔噢欸誒耶啦囉喲唷嗯恩哈那這就也都還再又很蠻滿把被給讓跟和與及並且而']);
// 辨識工具固定會聽錯的（比對前都折成簡體、小寫、去掉空白標點）
const ASR_PAIRS = [['claude', 'cloud'], ['claude', 'clod'], ['claude', 'clou'], ['claudecode', 'cloudcode'], ['skill', 'skiu'], ['ai', '爱'], ['ai', 'a'], ['ok', '欧克']];
const PAIRS = new Set(ASR_PAIRS.map(([a, b]) => `${foldZh(a)}|${foldZh(b)}`));
// 同音字（含辨識常混的近音）：一個字換成同一組的另一個字不算——那是辨識工具挑字，不是發音。
// 「專→轉」「堂→樣」這種聽起來真的不一樣的不在這裡
const SAME_SOUND = ['他她它牠祂', '在再', '的得地', '版板闆', '做作坐座', '嚕囉', '訂定', '爆暴', '候後', '那哪', '象像相', '須需', '已以', '型形行',
  '映印', '近進', '移一', '簡剪減', '終中鐘', '紀記', '制製', '合和', '週周', '裡里理', '分份', '帳賬', '即急', '副付', '部步', '畫話化', '式是事試視示',
  '錄路', '跟根', '其起', '至致', '採彩', '帶代', '布佈', '幫邦', '並併', '摸模', '吧把', '嗎麻', '喔哦噢', '欸誒', '呀啊', '背備被', '附覆復', '界介'];
const SOUND = new Map();
SAME_SOUND.forEach((g, i) => { for (const c of g) SOUND.set(foldZh(c), i); });
const sameSound = (x, y) => SOUND.has(x) && SOUND.get(x) === SOUND.get(y);
const LATIN = /^[a-z0-9]+$/;
const ZH_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const ZH_UNIT = { 十: 10, 百: 100, 千: 1000, 萬: 10000, 万: 10000 };

// 中文數字 → 阿拉伯數字（「十八」→ 18、「二十一」→ 21、「三點五」→ 3.5）；不是純數字回 null
export function zhNumber(s) {
  const t = String(s);
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (!t || ![...t].every((c) => c in ZH_DIGIT || c in ZH_UNIT || c === '點' || c === '点')) return null;
  const [ip, fp] = t.split(/[點点]/);
  let total = 0, cur = 0;
  for (const c of ip) {
    if (c in ZH_DIGIT) cur = ZH_DIGIT[c];
    else { total += (cur || 1) * ZH_UNIT[c]; cur = 0; }
  }
  total += cur;
  if (fp) total = Number(`${total}.${[...fp].map((c) => ZH_DIGIT[c] ?? '').join('')}`);
  return total;
}

export function ignorable(del, add) {
  const d = foldZh(String(del ?? '')), a = foldZh(String(add ?? ''));
  if (d === a) return true;
  if (PAIRS.has(`${d}|${a}`)) return true;
  const nd = zhNumber(d), na = zhNumber(a);
  if (nd != null && na != null && nd === na) return true;
  // 只差語助詞、虛詞
  if ([...d, ...a].every((c) => SOFT.has(c) || SOFT.has(toTrad(c)))) return true;
  // 一個字換一個字、同音：辨識挑字
  const dc = [...d], ac = [...a];
  if (dc.length === ac.length && dc.length <= 2 && dc.every((c, i) => c === ac[i] || sameSound(c, ac[i]))) return true;
  // 英文拼法差一兩個字母（Claude→cloud、Sonnet→Sonet、STEP→STP）：辨識拼法，不是錄音；整個字換掉（Cursor→Antigravity）還是會列
  if ((!d || LATIN.test(d)) && (!a || LATIN.test(a)) && dc.length <= 2 && ac.length <= 2) return true;
  return false;
}

// ---------- 字的序列 ----------
// 字幕裡不唸出來的：①②③ 這種清單編號
const unspoken = (s) => String(s ?? '').replace(/[①-⑳❶-❿⓫-⓴]/g, '');
const plainChars = (s) => [...normText(unspoken(s))];
export function charsOfCues(cues) {
  const C = [], T = [], K = [], I = [];
  cues.forEach((c, k) => {
    const ch = plainChars(c.text);
    ch.forEach((x, i) => { C.push(x); T.push(c.start + (c.end - c.start) * (i + 0.5) / ch.length); K.push(k); I.push(i); });
  });
  return { C, T, K, I };
}
export function charsOfWords(words) {
  const C = [], T = [], S = [], E = [], O = [];
  for (const w of words) {
    const ch = plainChars(w.text), a = Number(w.start), b = Number(w.end);
    if (!ch.length || !Number.isFinite(a) || !Number.isFinite(b)) continue;
    // 顯示用的原字（繁體、保留大小寫）：和 ch 一樣長才用，對不上就用比對用的字
    const raw = [...String(w.text).normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '')];
    const disp = raw.length === ch.length ? raw.map((x) => toTrad(x)) : ch;
    ch.forEach((x, k) => {
      const s = a + (b - a) * k / ch.length, e = a + (b - a) * (k + 1) / ch.length;
      C.push(x); T.push((s + e) / 2); S.push(s); E.push(e); O.push(disp[k]);
    });
  }
  return { C, T, S, E, O };
}

// 編輯距離對齊：A[i] 只和時間在 ±band 秒內的 B[j] 比（帶狀 DP；51 分鐘、1 萬多字也只要一兩秒）
export function alignChars(A, At, B, Bt, band = VC.band) {
  const n = A.length, m = B.length;
  if (!n) return B.map((_, j) => ({ op: 'i', j }));
  if (!m) return A.map((_, i) => ({ op: 'd', i }));
  const lo = new Int32Array(n + 1), hi = new Int32Array(n + 1);
  let jl = 0;
  for (let i = 1; i <= n; i++) {
    while (jl < m && Bt[jl] < At[i - 1] - band) jl++;
    let jh = jl;
    while (jh < m && Bt[jh] < At[i - 1] + band) jh++;
    lo[i] = jl;
    hi[i] = Math.min(m, jh + 1);
  }
  lo[0] = 0; lo[1] = 0; hi[0] = hi[1];
  // 帶子要單調（hi 不倒退），最後一列到 m（結尾多聽到的字也算進來）
  // lo 不能跳過上一列的 hi（字幕中間隔很久、那段又有沒字幕的話時，帶子會斷開，整條變不可能）
  for (let i = 1; i <= n; i++) { if (hi[i] < hi[i - 1]) hi[i] = hi[i - 1]; if (lo[i] > hi[i - 1]) lo[i] = hi[i - 1]; if (lo[i] > hi[i]) lo[i] = hi[i]; }
  hi[n] = m;
  const INF = 1e9;
  let prev = new Int32Array(m + 1).fill(INF);
  for (let j = 0; j <= hi[0]; j++) prev[j] = j;
  const tb = [];
  for (let i = 1; i <= n; i++) {
    const cur = new Int32Array(m + 1).fill(INF), L = lo[i], H = hi[i], t = new Uint8Array(H - L + 1);
    for (let j = L; j <= H; j++) {
      let best = prev[j] + 1, op = 1;   // 1＝字幕的字沒聽到（d）
      if (j > 0) {
        const s = prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1);
        if (s < best) { best = s; op = 0; }   // 0＝對上或換字
        if (j - 1 >= L && cur[j - 1] + 1 < best) { best = cur[j - 1] + 1; op = 2; }   // 2＝多聽到的字（i）
      }
      cur[j] = best; t[j - L] = op;
    }
    tb.push(t); prev = cur;
  }
  const out = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i === 0) { out.push({ op: 'i', j: --j }); continue; }
    const L = lo[i], H = hi[i];
    if (j > H) { out.push({ op: 'i', j: --j }); continue; }
    if (j < L) { out.push({ op: 'd', i: --i }); continue; }
    const op = tb[i - 1][j - L];
    if (op === 0 && j > 0) { i--; j--; out.push({ op: A[i] === B[j] ? '=' : 's', i, j }); }
    else if (op === 2 && j > 0) out.push({ op: 'i', j: --j });
    else out.push({ op: 'd', i: --i });
  }
  return out.reverse();
}

// 每則字幕的差異：哪些字沒聽到或聽成別的字（miss）、換成什麼（subs）、多聽到什麼（adds，掛在前一個字幕字的那一則）
export function cueDiffs(cues, a, b, ops) {
  const per = cues.map(() => ({ miss: new Set(), subs: [], adds: [], heard: [] }));
  let lastK = 0, lastI = -1;
  let run = null;   // 進行中的一段差異 { k, at, del, add, from, to }
  const flush = () => {
    if (!run) return;
    const p = per[run.k];
    if (run.del) p.subs.push({ at: run.at, del: run.del, add: run.add, from: run.from, to: run.to });
    else if (run.add) p.adds.push({ at: run.at, add: run.add, from: run.from, to: run.to });
    run = null;
  };
  for (const o of ops) {
    if (o.op === '=') { flush(); lastK = a.K[o.i]; lastI = a.I[o.i]; per[lastK].heard.push(b.O[o.j]); continue; }
    if (o.op === 's' || o.op === 'd') {
      const k = a.K[o.i];
      if (run && run.k !== k) flush();
      per[k].miss.add(a.I[o.i]);
      if (!run) run = { k, at: a.I[o.i], del: '', add: '', from: null, to: null };
      run.del += cues[k].textChars?.[a.I[o.i]] ?? a.C[o.i];
      if (o.op === 's') { run.add += b.O[o.j]; run.from ??= b.S[o.j]; run.to = b.E[o.j]; per[k].heard.push(b.O[o.j]); }
      lastK = k; lastI = a.I[o.i];
      continue;
    }
    // 'i'：多聽到的字，掛在前一個字幕字的那一則
    const k = lastK;
    if (run && run.k !== k) flush();
    if (!run) run = { k, at: lastI + 1, del: '', add: '', from: null, to: null };
    run.add += b.O[o.j]; run.from ??= b.S[o.j]; run.to = b.E[o.j];
    per[k].heard.push(b.O[o.j]);
  }
  flush();
  return per;
}

// 這一則真的有問題的差異（扣掉辨識工具的問題）
const realDiffs = (d) => ({
  subs: d.subs.filter((s) => !ignorable(s.del, s.add)),
  adds: d.adds.filter((s) => !ignorable('', s.add)),
});
const runLen = (s) => Math.max([...(s.del ?? '')].length, [...(s.add ?? '')].length);

// 顯示用的差異：字幕的字照順序，沒聽到的標 -、多聽到的標 +（用第一次辨識）
function diffSegments(textChars, d) {
  const out = [];
  const push = (t, s) => { if (!s) return; const last = out[out.length - 1]; if (last && last.t === t) last.s += s; else out.push({ t, s }); };
  const subsAt = new Map(d.subs.map((s) => [s.at, s])), addsAt = new Map();
  for (const x of d.adds) addsAt.set(x.at, (addsAt.get(x.at) || '') + x.add);
  for (let i = 0; i <= textChars.length; i++) {
    if (addsAt.has(i)) push('+', addsAt.get(i));
    if (i === textChars.length) break;
    const s = subsAt.get(i);
    if (s) {
      const len = [...s.del].length;
      push('-', textChars.slice(i, i + len).join(''));
      push('+', s.add);
      i += len - 1;
    } else push('=', textChars[i]);
  }
  return out;
}

const overlap = (x, y) => [...x].some((v) => y.has(v));
const sig = (s) => createHash('sha1').update(s).digest('hex').slice(0, 8);

// 兩次辨識都聽到不一樣才列。passA、passB：詞級逐字稿（rough.mp4 秒數）
export function findIssues(cues, passA, passB, { camera = [], opts = VC } = {}) {
  const textChars = cues.map((c) => {
    const raw = [...unspoken(c.text).normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '')];
    return raw.length === plainChars(c.text).length ? raw : plainChars(c.text);
  });
  const withChars = cues.map((c, k) => ({ ...c, textChars: textChars[k] }));
  const a = charsOfCues(cues);
  const diffOf = (words) => {
    const b = charsOfWords(words);
    return cueDiffs(withChars, a, b, alignChars(a.C, a.T, b.C, b.T, opts.band));
  };
  const dA = diffOf(passA), dB = passB ? diffOf(passB) : null;
  const flagged = [];
  cues.forEach((c, k) => {
    const ra = realDiffs(dA[k]);
    if (!ra.subs.length && !ra.adds.length) return;
    if (dB) {
      const rb = realDiffs(dB[k]);
      if (!rb.subs.length && !rb.adds.length) return;
      // 兩次差在同一個地方：沒聽到的字有重疊，或多聽到的字落在差不多的位置
      const missA = new Set(ra.subs.flatMap((s) => [...Array([...s.del].length).keys()].map((x) => s.at + x)));
      const missB = new Set(rb.subs.flatMap((s) => [...Array([...s.del].length).keys()].map((x) => s.at + x)));
      const addNear = ra.adds.some((x) => rb.adds.some((y) => Math.abs(x.at - y.at) <= 2) || rb.subs.some((y) => Math.abs(x.at - y.at) <= 2));
      if (!overlap(missA, missB) && !addNear) return;
    }
    const longest = Math.max(0, ...ra.subs.map(runLen), ...ra.adds.map(runLen));
    const kind = longest >= opts.contentRun || ra.adds.length || ra.subs.some((s) => !s.add) ? 'content' : 'pron';
    flagged.push({ k, ra, kind, longest });
  });
  // 連續幾則合成一處
  const groups = [];
  for (const f of flagged) {
    const g = groups[groups.length - 1];
    const prevK = g?.items[g.items.length - 1].k;
    if (g && prevK === f.k - 1 && cues[f.k].start - cues[prevK].end < opts.gapJoin && g.items.length < opts.maxCues) g.items.push(f);
    else groups.push({ items: [f] });
  }
  const inCamera = (t) => camera.some(([x, y]) => t >= x && t < y);
  return groups.map(({ items }) => {
    const ks = items.map((x) => x.k), first = cues[ks[0]], last = cues[ks[ks.length - 1]];
    const kind = items.some((x) => x.kind === 'content') ? 'content' : 'pron';
    const subs = items.flatMap((x) => x.ra.subs), adds = items.flatMap((x) => x.ra.adds.map((y) => ({ ...y, k: x.k })));
    const words = kind === 'pron' ? subs.filter((s) => s.add).map((s) => ({ sub: s.del, heard: s.add })) : [];
    const extra = [...adds].sort((x, y) => [...y.add].length - [...x.add].length)[0] || null;
    const missing = subs.filter((s) => !s.add).sort((x, y) => [...y.del].length - [...x.del].length)[0] || null;
    // 剪掉多講的：最長那段多講的字，前後這麼近還有字幕的字就是夾在句子中間
    let cut = null;
    if (extra && [...extra.add].length >= opts.cutMinChars && extra.from != null && extra.to - extra.from >= opts.cutMinSec) {
      const from = r3(Math.max(first.start, extra.from - opts.wordPad)), to = r3(extra.to + opts.wordPad);
      const k = extra.k, tc = textChars[k];
      const before = extra.at > 0, after = extra.at < tc.length;
      const risky = before && after;
      cut = { from, to, len: r3(to - from), risky, reason: risky ? '多講的字夾在句子中間，剪了會斷' : '' };
    }
    const end = Math.max(last.end, extra && extra.to != null ? extra.to : 0);
    const camera = inCamera((first.start + last.end) / 2);
    const why = kind === 'pron'
      ? words.map((w) => `「${w.sub}」聽起來像「${w.heard}」`).join('、')
      : extra && (!missing || [...extra.add].length >= [...missing.del].length) ? `錄音多講了「${short(extra.add)}」` : missing ? `字幕有「${short(missing.del)}」，錄音沒講` : '錄音和字幕講的不一樣（換了說法）';
    const suggest = camera ? 'text' : cut && !cut.risky && [...extra.add].length >= 8 ? 'cut' : 'retake';
    const text = items.map((x) => cues[x.k].text);
    const diff = items.map((x) => diffSegments(textChars[x.k], dA[x.k]));
    const heard = items.map((x) => dA[x.k].heard.join('')).join('／');
    return {
      id: `v${sig(text.join('／'))}`,
      sig: sig(`${text.join('／')}|${heard}`),
      cues: [first.n, last.n], ns: items.map((x) => cues[x.k].n), from: r3(first.start), to: r3(end),
      kind, camera, text, heard, words, why, suggest, cut, diff,
    };
  });
}
const short = (s, n = 24) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s);

// ---------- 真人入鏡的區間（work/main.json 的 camera 片段 → rough.mp4 秒數）----------
export function cameraRanges(project) {
  try {
    const main = JSON.parse(fs.readFileSync(path.join(project, 'work', 'main.json'), 'utf8'));
    const cams = (main.clips || []).filter((c) => c.kind === 'camera');
    if (!cams.length) return [];
    const v1f = path.join(project, 'work', 'cuts.v1.json');
    if (!fs.existsSync(v1f)) return cams.map((c) => [c.start, c.end]);
    const v1 = JSON.parse(fs.readFileSync(v1f, 'utf8'));
    const m = String(v1.timebase ?? '30/1').match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
    const kept = keptSegments(v1, m ? Number(m[1]) / Number(m[2]) : 30);
    return cams.map((c) => [r3(sourceToRough(kept, c.start)), r3(sourceToRough(kept, c.end))]).filter(([x, y]) => y > x);
  } catch { return []; }
}

// 主軌旁白的語速倍數：檔名 _x1.1（EP2 這樣命名）；沒有就 1
export function speedOf(project, at = null) {
  try {
    const main = JSON.parse(fs.readFileSync(path.join(project, 'work', 'main.json'), 'utf8'));
    const voices = (main.clips || []).filter((c) => c.kind === 'voice');
    const pick = voices.find((c) => at == null || (at >= c.start && at < c.end)) || voices[0];
    if (pick && Number.isFinite(pick.speed) && pick.speed > 0) return pick.speed;   // 096：--voice-speed 接主軌時變的速
    const m = pick && String(pick.file).match(/_x(\d+(?:\.\d+)?)\.[a-z0-9]+$/i);
    return m ? Number(m[1]) : 1;
  } catch { return 1; }
}

// ---------- 報告 ----------
export function reportMd(result, { project = 'projects/<專案>', date = new Date() } = {}) {
  const L = [];
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const { items, cues, passes } = result;
  L.push(`# 聲音檢查：錄音 vs 字幕`, '');
  L.push(`- 檢查日期：${day}；對象：${project}/work/rough.mp4 的人聲（時間＝剪輯台的時間，有剪掉的地方完成影片會早一點）`);
  L.push(`- 做法：${passes.length > 1 ? `辨識兩次（${passes.map((p) => p.label).join('、')}），**兩次都聽到和字幕不一樣**的才列` : `只辨識一次（${passes[0]?.label ?? ''}），可能有誤判`}，對照 work/rough.srt 的 ${cues} 則字幕。`);
  L.push('- 同音字、Claude→cloud、數字寫法、語助詞不列（那些是辨識工具的問題）。');
  L.push(`- 處理：在補錄台一處一處聽、選怎麼處理（補錄／字幕改成錄音講的／剪掉多講的／沒問題）。`, '');
  const sec = (title, list) => {
    L.push(`## ${title}（${list.length}）`, '');
    if (!list.length) { L.push('（沒有）', ''); return; }
    L.push('| 時間 | 字幕 # | 字幕寫的 | 錄音聽到的 | 說明 | 建議 |', '|---|---|---|---|---|---|');
    for (const x of list) L.push(`| ${clock1(x.from)} | #${x.cues[0]}${x.cues[1] !== x.cues[0] ? `–${x.cues[1]}` : ''} | ${x.text.join('／').replace(/\|/g, '｜')} | ${String(x.heard).replace(/\|/g, '｜')} | ${x.why.replace(/\|/g, '｜')}${x.camera ? '（真人入鏡）' : ''} | ${SUGGEST[x.suggest]} |`);
    L.push('');
  };
  sec('一、錄音和字幕講的內容不一樣', items.filter((x) => x.kind === 'content'));
  sec('二、發音聽起來不一樣', items.filter((x) => x.kind === 'pron'));
  return L.join('\n');
}
export const SUGGEST = Object.freeze({ retake: '補錄', text: '字幕改成錄音講的', cut: '剪掉多講的', ok: '沒問題' });

// ---------- 第二次辨識：whisper-cli＋large-v3-turbo（和第一次的 small 是不同模型，誤判不會剛好一樣）----------
export const MODEL = Object.freeze({
  file: 'ggml-large-v3-turbo-q5_0.bin', size: '約 550 MB',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
});
export const modelsDir = () => path.join(os.homedir(), '.cache', 'hyperframes', 'whisper', 'models');
export function findModel() {
  const dir = modelsDir();
  for (const f of [MODEL.file, 'ggml-large-v3-turbo.bin', 'ggml-large-v3.bin', 'ggml-medium.bin']) if (fs.existsSync(path.join(dir, f))) return path.join(dir, f);
  return null;
}
// HyperFrames 找 whisper-cli 的順序：HYPERFRAMES_WHISPER_PATH → PATH → Homebrew → 自己編譯的；Windows 再看 setup W7 裝的位置
export function findWhisperCli(env = process.env) {
  const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const cands = [];
  if (env.HYPERFRAMES_WHISPER_PATH) cands.push(env.HYPERFRAMES_WHISPER_PATH);
  for (const d of String(env.PATH || env.Path || '').split(path.delimiter)) if (d) cands.push(path.join(d, exe));
  if (process.platform === 'win32') {
    const la = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    cands.push(path.join(la, 'whisper-cpp', 'Release', exe), path.join(la, 'whisper-cpp', exe), path.join(la, 'whisper-cpp', 'bin', exe));
  } else {
    cands.push('/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli', path.join(os.homedir(), '.cache/hyperframes/whisper/whisper.cpp/build/bin/whisper-cli'), path.join(os.homedir(), '.cache/hyperframes/whisper/whisper.cpp/build/whisper-cli'));
  }
  return cands.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}

// whisper-cli -ojf 的結果 → [{ text, start, end }]（一段一個詞；字的時間在 charsOfWords 照字數分）
export function parseWhisperJson(text) {
  const j = JSON.parse(text);
  return (j.transcription || []).map((s) => ({ text: toTrad(String(s.text ?? '').trim()), start: (s.offsets?.from ?? 0) / 1000, end: (s.offsets?.to ?? 0) / 1000 })).filter((w) => w.text && w.end > w.start);
}

export function whisperCliPass({ cli, model, wav, outBase, threads = Math.max(2, Math.min(8, os.cpus().length - 1)) }) {
  const r = spawnSync(cli, ['-m', model, '-f', wav, '-l', 'zh', '-t', String(threads), '--prompt', '以下是繁體中文的句子。', '--carry-initial-prompt', '-ojf', '-of', outBase, '-np'], { maxBuffer: 1 << 26, windowsHide: true });
  if (r.error) throw new Error(`whisper-cli 跑不起來：${r.error.message}`);
  if (r.status !== 0 || !fs.existsSync(`${outBase}.json`)) throw new Error(`whisper-cli 失敗（結束碼 ${r.status}）：${String(r.stderr).trim().split(/\r?\n/).slice(-3).join(' ')}`);
  return parseWhisperJson(fs.readFileSync(`${outBase}.json`, 'utf8'));
}

// 下載第二次辨識的模型（使用者同意才跑：media.mjs voicecheck --setup）
export async function downloadModel(log = console.log) {
  const dst = path.join(modelsDir(), MODEL.file);
  if (fs.existsSync(dst)) { log(`✓ 模型已經有了：${dst}`); return dst; }
  fs.mkdirSync(modelsDir(), { recursive: true });
  log(`下載 ${MODEL.file}（${MODEL.size}）…`);
  const res = await fetch(MODEL.url);
  if (!res.ok || !res.body) throw new Error(`下載失敗：HTTP ${res.status} → 網路正常再跑一次`);
  const tmp = `${dst}.part`;
  const out = fs.createWriteStream(tmp);
  let got = 0, shown = 0;
  const total = Number(res.headers.get('content-length')) || 0;
  for await (const chunk of res.body) {
    out.write(chunk); got += chunk.length;
    if (total && got - shown > total / 10) { shown = got; log(`  ${Math.round(got / total * 100)}%`); }
  }
  await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
  fs.renameSync(tmp, dst);
  log(`✓ 下載好了：${dst}`);
  return dst;
}

// ---------- 整條 ----------
export const checkFile = (project) => path.join(project, 'work', 'voice-check.json');
export const reportFile = (project) => path.join(project, 'work', 'reports', '聲音檢查.md');
export const readCheck = (project) => { try { return JSON.parse(fs.readFileSync(checkFile(project), 'utf8')); } catch { return null; } };

// P：pathsFrom 的結果。deps：whisperSmall(file, dir)（第一次辨識，rough-flow 的 whisper）、log
// freshA：第一次辨識也重新聽（補錄接進初剪之後再檢查時用：逐字稿裡換掉的那幾段是錄音當下聽寫的，不是這支初剪）
export async function runVoiceCheck(P, { single = false, freshA = false, whisperSmall, log = console.log, now = new Date() } = {}) {
  const work = path.join(P.project, 'work'), dir = path.join(work, 'voicecheck');
  if (!fs.existsSync(P.srt)) throw new Error('找不到 work/rough.srt → 先「剪乾淨」做出字幕再檢查聲音');
  if (!fs.existsSync(P.video)) throw new Error('找不到 work/rough.mp4 → 先「剪乾淨」做出初剪再檢查聲音');
  const cues = parseSrt(fs.readFileSync(P.srt, 'utf8'));
  if (!cues.length) throw new Error('work/rough.srt 沒有字幕');
  fs.mkdirSync(dir, { recursive: true });
  const cli = single ? null : findWhisperCli(), model = single ? null : findModel();
  if (!single && !cli) throw new Error('找不到 whisper-cli → 先照 auto-edit-setup 裝好環境；或加 --single 只辨識一次（誤判會比較多）');
  if (!single && !model) throw new Error(`第二次辨識要 large-v3-turbo 模型（${MODEL.size}，只下載一次）→ 先問使用者，同意後跑 node shared/template/tools/media.mjs voicecheck --setup；或加 --single 只辨識一次（誤判會比較多）`);
  // 第一次：剪乾淨時轉的逐字稿是這支 rough.mp4 的就直接用，不是就重轉（small）
  const tj = path.join(work, 'transcript.json');
  const videoM = fs.statSync(P.video).mtimeMs;
  let passA = null, labelA = '剪乾淨的逐字稿（whisper small）';
  try { if (!freshA && fs.statSync(tj).mtimeMs >= videoM - 1000) passA = JSON.parse(fs.readFileSync(tj, 'utf8')); } catch { passA = null; }
  const lastEnd = passA?.length ? Number(passA[passA.length - 1].end) : 0;
  if (!Array.isArray(passA) || !passA.length || lastEnd < cues[cues.length - 1].end - 30) {
    log('第一次辨識（whisper small，約片長的 1/5）…');
    const a = await whisperSmall(P.video, path.join(dir, 'a'));
    passA = a.words; labelA = 'whisper small';
  } else log('第一次辨識：用剪乾淨時的逐字稿');
  let passB = null;
  const passes = [{ label: labelA }];
  if (!single) {
    const wav = path.join(dir, 'voice16k.wav');
    const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', P.video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { windowsHide: true });
    if (r.status !== 0) throw new Error(`ffmpeg 抽不出聲音：${String(r.stderr).trim().slice(-300)}`);
    log(`第二次辨識（${path.basename(model)}，長片要十幾分鐘）…`);
    passB = whisperCliPass({ cli, model, wav, outBase: path.join(dir, 'b') });
    try { fs.rmSync(wav, { force: true }); } catch { /* 刪不掉不影響 */ }
    passes.push({ label: path.basename(model).replace(/^ggml-|\.bin$/g, '') });
  }
  const camera = cameraRanges(P.project);
  const items = findIssues(cues, passA, passB, { camera });
  const srtHash = createHash('sha1').update(fs.readFileSync(P.srt)).digest('hex').slice(0, 12);
  const result = { version: 1, createdAt: now.toISOString(), srtHash, cues: cues.length, passes, camera, items };
  fs.writeFileSync(checkFile(P.project), `${JSON.stringify(result, null, 2)}\n`);
  const rf = reportFile(P.project);
  fs.mkdirSync(path.dirname(rf), { recursive: true });
  if (fs.existsSync(rf)) {
    const old = fs.readFileSync(rf, 'utf8');
    if (!old.startsWith('# 聲音檢查：錄音 vs 字幕')) fs.copyFileSync(rf, `${rf.slice(0, -3)}.bak-${now.toISOString().slice(0, 10)}.md`);   // 手寫的那一份先留著
  }
  fs.writeFileSync(rf, reportMd(result, { project: path.relative(P.root, P.project).split(path.sep).join('/'), date: now }));
  return result;
}
