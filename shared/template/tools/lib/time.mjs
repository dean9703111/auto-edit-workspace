// 時間語法與換算（plan.json 的 from／to／at／beats）
//
//   #N        cue N 起點                 from／to／at／beats
//   #Ne       cue N 結尾                 同上
//   #N+0.3    cue N 起點再加 0.3 秒（也可 #Ne-0.2）
//   #N@詞     cue N 裡「詞」開頭的位置：有詞級逐字稿（cues.words，build 讀 work/transcript.json）時用那個詞的真實起點；
//             沒有、或那句附近找不到這個詞 → 起點 + 詞前面的字數 ÷ 全句字數 × 句長（全形 1、半形 0.5，同 visibleLen），並記在 cues.approx
//   #Ne@詞    同一個詞「結尾」的位置（to 用：卡片講完這個詞就收）
//   #N@詞+0.2 詞的位置再加 0.2 秒（也可 #N@詞-0.2；詞本身有 +／- 時先整串當詞找，找不到才拆出秒數）
//   12.5      絕對秒數                   只能用在 from／to
//   +1.2      本段起點後 1.2 秒          只能用在 at／beats
//
//   parseTime(v)              → { kind:'cue', n, end, off, kw?, kwFull? } | { kind:'abs', sec } | { kind:'rel', off } | { error }
//   cueSeconds(t, cues)       → { sec, word?, approx? } | { error }（kind 必須是 cue；有 kw 時用 cue.text 找詞，找不到回 error 並附原文；
//                              approx＝退回字數比例的原因）
//   wordTime(words, cue, kw, { end, guess })  → 秒數 | null（詞級逐字稿裡、這句前後 1.5 秒內，kw 第一個字的起點／最後一個字的結尾；去掉空白標點、不分大小寫逐字連續比對；
//                              整個詞找不到時找詞裡最長的一段（≥ 2 字）再推回詞頭；有幾個符合取最接近 guess 的）
//   onVoice(sec, cue, pauses, { end })  → 秒數 | null：詞的起點落在這句裡的停頓（0.15–2 秒）中＝那一刻沒在說話 → 停頓結束（開口）；
//                              詞的結尾落在停頓裡 → 停頓開始。pauses＝cues.pauses（build 用 ffmpeg 從 rough.mp4 量的 [起, 迄]，lib/ff.mjs speechPauses）
//   voicedAt(frac, cue, pauses) → 秒數 | null：用字數估的位置（frac＝詞前面的字數 ÷ 全句字數）只分給這句裡有在說話的時間（跳過停頓）
//   cueSeconds 有 cues.pauses 時兩個都用：真實時間落在停頓裡就對到開口（記在 cues.voiceMoved），字數估的照說話時間分
//   normText(s)               → 去掉空白、標點、符號，轉小寫（NFKC）
//   findKw(text, kw)          → { i, len } | null（字元位置；先精確、再不分大小寫、再忽略空白）
//   textWidth(s)              → 字數（全形 1、半形 0.5，不四捨五入）
//   r3(x)                     → 四捨五入到毫秒
//   r3Round(x)                → 四捨五入到毫秒的另一種算法（見下面的說明；兩種不能互換）
//   clock1(t)／clock2(t)      → 「分:秒.1 位」／「分:秒.2 位」（不先四捨五入）；clock2r(t) 先四捨五入到 0.01 秒再拆分秒
//   floorFrame(x, fps)        → 往下對齊到 1/fps 秒

import { foldZh } from './zh.mjs';
import { cueByN } from './srt.mjs';

export const FPS = 30;
// 032 C9：四捨五入到毫秒的唯一出處，兩種算法都在這裡（工具裡原本各抄一份，約 20 份）。
//   r3：照數字在電腦裡的真值（toFixed）：1.2345 存成 1.23449999…，得 1.234
//   r3Round：先乘 1000 再 Math.round：1.2345×1000 剛好是 1234.5，得 1.235；負數的 .5 往大的那邊（−0.0625 → −0.062，r3 是 −0.063）
// 兩種只在「剛好落在 0.0005 邊界附近」的值不一樣（例如兩個毫秒值的中點），但寫進檔案、印給人看的數字就會差 1 毫秒：
// 每支工具照它原本用的那一種匯入，不要互換（dev/tests/032-p3d.test.mjs 逐位元組比對）
export const r3 = (n) => +Number(n).toFixed(3);
export const r3Round = (n) => Math.round(n * 1000) / 1000;
// 捨去到整格，再捨去到毫秒（092）：HyperFrames 的總格數是 Math.ceil(片長 × fps)。92498 格＝3083.26667 秒，四捨五入成 3083.267 會變 92499 格，
// 多出來的那一格底片沒有影格，render 截完最後一格就卡住（capture_disk stalled … stuck at 92499）。捨去成 3083.266 → ceil 正好 92498。
// 容差 0.05 格：捨去到毫秒最多少 0.03 格，再算一次還是同一格（floorFrame(floorFrame(t)) 不會少一格）
// 正好是整毫秒的（8.3 秒＝249 格）浮點數乘回去是 249.00000000000003，ceil 變 250：這種再少 1 毫秒（8.299）
export const floorFrame = (t, fps = FPS) => {
  const f = Math.floor(t * fps + 0.05);
  let ms = Math.floor((f / fps) * 1000 + 1e-6);
  while (ms > 0 && Math.ceil((ms / 1000) * fps) > f) ms--;
  return ms / 1000;
};
// 時間碼（給人看的）：不先四捨五入，59.96 秒印成 0:60.0（照舊，不改輸出）；clock2r 先四捨五入到 0.01 秒，59.996 → 1:00.00
export const clock1 = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
export const clock2 = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
export const clock2r = (t) => { const r = Math.round(t * 100) / 100; return `${Math.floor(r / 60)}:${(r % 60).toFixed(2).padStart(5, '0')}`; };

export const TIME_HELP = '時間寫法：#12（第 12 句開頭）、#12e（第 12 句結尾）、#12+0.3、+1.2（本段起點後 1.2 秒，只用在 at／beats）、12.5（秒數，只用在 from／to）、#12@詞（第 12 句裡「詞」開口的位置，#12e@詞＝詞講完）';

export function parseTime(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? { kind: 'abs', sec: v, raw: String(v) } : { error: `時間「${v}」不是有效秒數` };
  if (typeof v !== 'string') return { error: `時間要寫成字串或數字，現在是 ${JSON.stringify(v)}。${TIME_HELP}` };
  const s = v.trim();
  let m;
  if ((m = s.match(/^#(\d+)(e?)@(.+)$/))) {
    // 關鍵詞：@ 後面整串＝kwFull；尾巴若是 +／-秒數，拆開的詞＝kw、秒數＝off（詞本身有 +／- 時 cueSeconds 先試 kwFull）
    const tail = m[3].trim();
    const o = tail.match(/^(.+?)\s*([+-])\s*(\d+(?:\.\d+)?)$/);
    if (!tail) return { error: `「${s}」@ 後面要寫詞，例如 #12@剪輯清單。${TIME_HELP}` };
    return { kind: 'cue', n: Number(m[1]), end: m[2] === 'e', off: o ? (o[2] === '-' ? -1 : 1) * Number(o[3]) : 0, kw: o ? o[1] : tail, kwFull: tail, raw: s };
  }
  if ((m = s.match(/^#(\d+)(e?)\s*(?:([+-])\s*(\d+(?:\.\d+)?))?$/))) {
    return { kind: 'cue', n: Number(m[1]), end: m[2] === 'e', off: m[3] ? (m[3] === '-' ? -1 : 1) * Number(m[4]) : 0, raw: s };
  }
  if ((m = s.match(/^\+\s*(\d+(?:\.\d+)?)$/))) return { kind: 'rel', off: Number(m[1]), raw: s };
  if ((m = s.match(/^\d+(?:\.\d+)?$/))) return { kind: 'abs', sec: Number(s), raw: s };
  return { error: `看不懂的時間「${s}」。${TIME_HELP}` };
}

// 字數：全形 1、半形 0.5（同 scenes.mjs 的 visibleLen，但不四捨五入，算比例用）
export const textWidth = (str) => { let n = 0; for (const ch of String(str)) n += ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) <= 0x7e ? 0.5 : 1; return n; };

// 在字幕原文裡找詞：精確 → 不分大小寫 → 忽略空白（srt-enhancer 會在中英之間加空格，AI 寫詞時常漏掉）；回傳原文的字元位置
export function findKw(text, kw) {
  const t = String(text), k = String(kw);
  if (!k) return null;
  let i = t.indexOf(k);
  if (i >= 0) return { i, len: k.length };
  i = t.toLowerCase().indexOf(k.toLowerCase());
  if (i >= 0 && t.toLowerCase().length === t.length) return { i, len: k.length };
  const keep = [];
  for (let p = 0; p < t.length; p++) if (!/\s/.test(t[p])) keep.push(p);
  const flat = keep.map((p) => t[p]).join('').toLowerCase(), fk = k.replace(/\s+/g, '').toLowerCase();
  const j = fk ? flat.indexOf(fk) : -1;
  return j >= 0 ? { i: keep[j], len: keep[j + fk.length - 1] - keep[j] + 1 } : null;
}

// ---------- 詞級逐字稿（work/transcript.json：[{ text, start, end }]，rough.mp4 秒數）----------
// cues.words＝詞陣列（和 cues 同一個時間基準）；cues.wordsWhy＝沒有掛上去的原因；cues.approx＝Set，退回字數比例的 #N@詞
// 只去標點、不折繁簡：要印給人看的文字（和 normText 一個字對一個字）
export const plainText = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
// 繁簡折成同一種：whisper 有時轉成簡體，「不滿意」和「不满意」要對得上（一個字換一個字，長度不變）
export const normText = (s) => foldZh(String(s ?? '').normalize('NFKC').toLowerCase()).replace(/[\s\p{P}\p{S}]/gu, '');
const charCache = new WeakMap();
function wordChars(words) {
  let out = charCache.get(words);
  if (out) return out;
  out = [];
  for (const w of words) {
    const chs = [...normText(w.text)];
    const d = (w.end - w.start) / Math.max(1, chs.length);
    chs.forEach((ch, i) => out.push({ ch, s: w.start + d * i, e: w.start + d * (i + 1) }));
  }
  charCache.set(words, out);
  return out;
}
export function wordTime(words, c, kw, { end = false, guess = null, pad = 1.5 } = {}) {
  const k = [...normText(kw)];
  if (!k.length || !Array.isArray(words) || !words.length || !c) return null;
  const win = wordChars(words).filter((x) => x.s >= c.start - pad && x.s <= c.end + pad);
  if (!win.length) return null;
  const durs = win.map((x) => x.e - x.s).sort((a, b) => a - b);
  const per = durs[Math.floor(durs.length / 2)] || 0.2;   // 一個字大約幾秒（這段的中位數）
  // 先找整個詞；找不到再找詞裡最長的一段（≥ 2 字，逐字稿聽成別的字時），起點往前推「前面少的字數 × 每字秒數」
  for (let len = k.length; len >= Math.min(2, k.length); len--) {
    let best = null;
    for (let o = 0; o + len <= k.length; o++) {
      for (let i = 0; i + len <= win.length; i++) {
        let ok = true;
        for (let j = 0; j < len && ok; j++) ok = win[i + j].ch === k[o + j];
        if (!ok) continue;
        // 逐字稿聽錯時，一整句可能擠在零點幾秒裡，這種時間不能信（一個字不到 0.04 秒，人講不了這麼快），當作找不到，退回字數比例
        // 英文三個字母算一個字：「Python」0.23 秒是正常語速，當成聽錯就會抓到隔壁句的同一個詞
        if ((win[i + len - 1].e - win[i].s) / k.slice(o, o + len).reduce((n, ch) => n + (/[a-z]/.test(ch) ? 1 / 3 : 1), 0) < 0.04) continue;
        const t = end ? win[i + len - 1].e + (k.length - o - len) * per : win[i].s - o * per;
        const d = guess == null ? 0 : Math.abs(t - guess);
        if (!best || d < best.d - 1e-9) best = { t, d };
      }
    }
    if (best) return r3(Math.max(0, best.t));
  }
  return null;
}

const PAUSE_IN = [0.15, 2.0], PAUSE_EDGE = 0.05, PAUSE_NEAR = 0.3;
export function onVoice(sec, c, pauses, { end = false } = {}) {
  if (!Array.isArray(pauses) || !c) return null;
  const g = pauses.find(([a, b]) => b - a >= PAUSE_IN[0] && b - a <= PAUSE_IN[1] && sec > a + PAUSE_EDGE && sec < b - PAUSE_EDGE
    && a >= c.start - PAUSE_NEAR && b <= c.end + PAUSE_NEAR);
  return g ? r3(end ? g[0] : g[1]) : null;
}
export function voicedAt(frac, c, pauses) {
  if (!Array.isArray(pauses) || !c || !(c.end > c.start)) return null;
  let voiced = [[c.start, c.end]];
  for (const [a, b] of pauses) {
    if (b <= c.start || a >= c.end) continue;
    voiced = voiced.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, Math.max(x, a)], [Math.min(y, b), y]].filter(([p, q]) => q - p > 1e-3)));
  }
  const V = voiced.reduce((s, [x, y]) => s + y - x, 0);
  if (V < 0.3 * (c.end - c.start)) return null;   // 量到的停頓佔掉大半句：不可信，照舊用整句
  let need = Math.min(1, Math.max(0, frac)) * V;
  for (const [x, y] of voiced) { if (need <= y - x + 1e-9) return r3(x + need); need -= y - x; }
  return r3(voiced[voiced.length - 1][1]);
}

export function cueSeconds(t, cues) {
  const c = cueByN(cues, t.n);
  if (!c) {
    const last = cues.length ? cues[cues.length - 1].n : 0;
    return { error: `字幕沒有第 ${t.n} 句（rough.srt 共 ${cues.length} 句，句號 1–${last}）` };
  }
  if (t.kw != null) {
    let hit = findKw(c.text, t.kwFull), off = 0, word = t.kwFull;
    if (!hit && t.kw !== t.kwFull) { hit = findKw(c.text, t.kw); off = t.off; word = t.kw; }
    if (!hit) return { error: `#${t.n} 找不到詞「${t.kwFull}」→ 第 ${t.n} 句原文是「${c.text}」；詞要跟字幕寫法一致（或改用 #${t.n} 不指定詞）` };
    const total = textWidth(c.text);
    const at = textWidth(c.text.slice(0, hit.i + (t.end ? hit.len : 0)));
    const prop = c.start + (total > 0 ? at / total : 0) * (c.end - c.start);
    let sec = prop, approx = null, real = null;
    if (cues.words?.length) {
      real = wordTime(cues.words, c, word, { end: t.end, guess: prop });
      if (real != null) sec = real; else approx = '詞級逐字稿在這句附近找不到這個詞';
    } else if (cues.wordsWhy) approx = cues.wordsWhy;
    if (cues.pauses) {
      // 那一刻沒在說話（逐字稿的時間常常早一點、落在前一個停頓裡）→ 對到開口；字數估的只分給有在說話的時間
      if (real == null) { const v = voicedAt(total > 0 ? at / total : 0, c, cues.pauses); if (v != null) sec = v; }
      else { const v = onVoice(sec, c, cues.pauses, { end: t.end }); if (v != null) { sec = v; cues.voiceMoved?.add(`#${t.n}${t.end ? 'e' : ''}@${word}`); } }
    }
    if (approx && cues.approx) cues.approx.add(`#${t.n}${t.end ? 'e' : ''}@${word}`);
    return { sec: r3(sec + off), word, ...(approx ? { approx } : {}) };
  }
  return { sec: r3((t.end ? c.end : c.start) + t.off) };
}
