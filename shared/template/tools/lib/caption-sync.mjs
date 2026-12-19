// 109：字幕、逐字稿的時間有沒有對上聲音
// 起因（ppa-01-1 9:46 到片尾，作者：「字幕跟聲音沒有對上」）：換章前留的長停頓之後，whisper 把後面 20 句的時間整段往前拉約 1 秒；
//   字幕（srt-align）和動畫的 #N@詞 都用這份時間，一起早 1 秒，build、audit、qc 都沒量，所以沒抓到。兩道：
//   driftRuns(cues, pauses) → 不用辨識，只比「字幕起點」和「停頓後開口」：連續幾句整段挪 N 秒才對得上，就是整段偏了（build ⚠、qc final ✖，每次都跑）
//   heardChars(mp4) → retimeWords／cueStarts：照停頓切成短片段逐片辨識（誤差不會累積），算出每個字真正的時間
//     初剪轉完逐字稿自動校正（rough-flow）；media.mjs srt-check 逐句比對字幕，--fix 一起改 rough.srt 和 transcript.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { spawnP } from './proc.mjs';
import { parseSrt } from './srt.mjs';
import { clock2, r3Round as r3 } from './time.mjs';
import { envelope, pickThreshold, speechFromEnvelope, ENV } from './speech.mjs';
import { alignChars, charsOfCues, charsOfWords, findWhisperCli, modelsDir } from './voicecheck.mjs';
import { rewriteSrtTimes } from './rough/snap.mjs';

// ---------- 不用辨識：整段偏了沒 ----------
// 五集實測（約 1140 句）：正常的 0 處誤報；人工把 15 句挪 −1.2／−0.8／+0.8 秒，159 次抓到 147 次
export const DRIFT = { win: 6, tol: 0.15, max: 2, step: 0.05, min: 0.45, gain: 3, share: 0.6, lead: [0, -0.2, -0.35] };   // lead：字幕本來就可以比開口早一點點

// cues：[{ start, text }]；pauses：speechPauses 的 [[停頓起, 停頓迄], …]。回 [{ from, to（cues 的索引）, shift（字幕減聲音，負＝字幕早） }]
export function driftRuns(cues, pauses, opt = {}) {
  const o = { ...DRIFT, ...opt }, on = (pauses || []).map((p) => p[1]);
  if (on.length < o.win || cues.length < o.win) return [];
  const near = (t) => {
    let a = 0, b = on.length;
    while (a < b) { const m = (a + b) >> 1; if (on[m] < t) a = m + 1; else b = m; }
    return Math.min(a < on.length ? on[a] - t : Infinity, a > 0 ? t - on[a - 1] : Infinity) <= o.tol + 1e-9;
  };
  const hits = (w, d) => w.reduce((n, c) => n + (near(c.start - d) ? 1 : 0), 0);
  const shifts = [];
  for (let d = 0; d <= o.max + 1e-9; d += o.step) { shifts.push(r3(d)); if (d) shifts.push(r3(-d)); }   // 從小的開始試：一樣好就選挪得少的
  const runs = [];
  for (let i = 0; i + o.win <= cues.length; i++) {
    const w = cues.slice(i, i + o.win);
    let best = { n: -1, d: 0 };
    for (const d of shifts) { const n = hits(w, d); if (n > best.n) best = { n, d }; }
    if (Math.abs(best.d) < o.min || best.n < Math.ceil(o.win * o.share) || best.n - Math.max(...o.lead.map((d) => hits(w, d))) < o.gain) continue;
    const last = runs.at(-1);
    if (last && i <= last.to + 1 && Math.sign(last.ds[0]) === Math.sign(best.d)) { last.to = i + o.win - 1; last.ds.push(best.d); } else runs.push({ from: i, to: i + o.win - 1, ds: [best.d] });
  }
  return runs.map(({ from, to, ds }) => ({ from, to, shift: ds.sort((a, b) => a - b)[ds.length >> 1] }));
}

export const driftText = (cues, run, project = 'projects/<專案>') => `字幕沒對上聲音：#${cues[run.from].n}–#${cues[run.to].n}（初剪 ${clock2(cues[run.from].start)}–${clock2(cues[run.to].end ?? cues[run.to].start)}）整段比聲音${run.shift < 0 ? '早' : '晚'}約 ${Math.abs(run.shift).toFixed(1)} 秒，動畫的 #N@詞 也會一起偏 → node shared/template/tools/media.mjs srt-check --project ${project} --fix`;

// ---------- 逐片辨識 ----------
const PIECE = { max: 11, join: 1.2, pre: 0.1, post: 0.15, pad: 0.5 };
export function piecesOf(speech, dur, opt = {}) {
  const o = { ...PIECE, ...opt }, out = [];
  for (const [a, b] of speech) {
    const l = out.at(-1);
    if (l && b - l[0] <= o.max && a - l[1] < o.join) l[1] = b; else out.push([a, b]);
  }
  return out.map(([a, b]) => [r3(Math.max(0, a - o.pre)), r3(Math.min(dur, b + o.post))]);
}

// whisper-cli -ojf 的一片 → [{ text, at }]（at：這一片開頭算起的秒數）；一個中文字可能拆成好幾個 token，位元組湊齊才算一個字
export function tokensOf(buf) {
  const j = JSON.parse(Buffer.from(buf).toString('latin1')), out = [];
  let hold = Buffer.alloc(0), at = null;
  for (const s of j.transcription || []) for (const k of s.tokens || []) {
    const raw = Buffer.from(String(k.text ?? ''), 'latin1');
    if (raw.toString('latin1').startsWith('[_')) continue;
    at ??= k.t_dtw >= 0 ? k.t_dtw / 100 : (k.offsets?.from ?? 0) / 1000;
    hold = Buffer.concat([hold, raw]);
    const text = hold.toString('utf8');
    if (text.includes('�')) continue;
    if (text.trim()) out.push({ text: text.trim(), at });
    hold = Buffer.alloc(0); at = null;
  }
  return out;
}

const wavOf = (pcm) => {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(ENV.rate, 24); h.writeUInt32LE(ENV.rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};

// mp4 → { heard: [{ text, start, end }], onsets }；沒有 whisper-cli 或模型時丟錯（呼叫端決定擋不擋）
export async function heardWords(mp4, { env = process.env } = {}) {
  const cli = findWhisperCli(), model = path.join(modelsDir(), 'ggml-small.bin');
  if (!cli || !fs.existsSync(model)) throw new Error(`找不到 ${cli ? '辨識模型 ggml-small.bin' : 'whisper-cli'} → 跑 npx hyperframes doctor 檢查 whisper`);
  const e = envelope(mp4), speech = speechFromEnvelope(e, pickThreshold(e.db).threshold);
  const r = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', mp4, '-vn', '-ac', '1', '-ar', String(ENV.rate), '-f', 's16le', 'pipe:1'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`解不出 ${path.basename(mp4)} 的聲音`);
  const pcm = r.stdout, dur = pcm.length / 2 / ENV.rate, pieces = piecesOf(speech, dur);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caption-sync-'));
  try {
    const files = pieces.map(([a, b], i) => {
      const f = path.join(dir, `${i}.wav`);
      fs.writeFileSync(f, wavOf(Buffer.concat([pcm.subarray(Math.round(a * ENV.rate) * 2, Math.round(b * ENV.rate) * 2), Buffer.alloc(ENV.rate * 2 * PIECE.pad)])));
      return f;
    });
    const w = await spawnP(cli, ['-m', model, '-l', 'zh', '-t', '4', '-dtw', 'small', '-nfa', '-ojf', '-np', '--prompt', '以下是繁體中文的句子。', ...files.flatMap((f) => ['-f', f])], { env: { ...env, ...(process.platform === 'darwin' && env.GGML_METAL_BF16_DISABLE == null ? { GGML_METAL_BF16_DISABLE: '1' } : {}) }, tail: 2000 });
    if (w.error || w.status !== 0) throw new Error(`逐片辨識失敗：${w.error?.message || String(w.stderr).trim().split(/\r?\n/).pop()}`);
    const heard = pieces.flatMap(([a, b], i) => {
      const f = `${files[i]}.json`;
      if (!fs.existsSync(f)) return [];
      const t = tokensOf(fs.readFileSync(f));
      return t.map((x, k) => ({ text: x.text, start: r3(a + x.at), end: r3(Math.max(a + x.at + 0.05, Math.min(b, a + (t[k + 1]?.at ?? x.at + 0.35)))) }));
    });
    return { heard, onsets: speech.map((s) => s[0]), speech, dur };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---------- 校正 ----------
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

// 逐字稿的詞對到逐片辨識的時間；前後 3 個字的中位差 > min 秒才動（零星對錯字的不動），沒對到的字照前後內插
export function retimeWords(words, heard, { min = 0.4 } = {}) {
  const own = [], A = [], At = [];
  words.forEach((w, k) => { const c = charsOfWords([w]); c.C.forEach((x, i) => { A.push(x); At.push(c.S[i]); own.push(k); }); });
  const B = charsOfWords(heard), to = new Map();
  for (const o of alignChars(A, At, B.C, B.S, 8)) if (o.op === '=' && !to.has(own[o.i]) && (o.i === 0 || own[o.i - 1] !== own[o.i])) to.set(own[o.i], B.S[o.j]);
  const ks = [...to.keys()], gap = ks.map((k) => to.get(k) - words[k].start);
  const moved = new Map();
  ks.forEach((k, q) => { if (Math.abs(median(gap.slice(Math.max(0, q - 1), q + 2))) > min && Math.abs(gap[q]) > min / 2) moved.set(k, to.get(k)); });
  if (!moved.size) return { words, moved: 0 };
  // 夾在兩個動過的字中間、沒對到的字：照前後內插
  const ms = [...moved.keys()];
  for (let q = 0; q + 1 < ms.length; q++) {
    const [a, b] = [ms[q], ms[q + 1]];
    if (b - a > 6) continue;
    for (let k = a + 1; k < b; k++) if (!to.has(k)) moved.set(k, moved.get(a) + (moved.get(b) - moved.get(a)) * (k - a) / (b - a));
  }
  const out = words.map((w, k) => (moved.has(k) ? { ...w, start: moved.get(k), end: moved.get(k) + Math.min(0.45, Math.max(0.05, w.end - w.start)) } : { ...w }));
  // 動過的和沒動的交界：順序不倒退、不重疊
  for (let k = 1; k < out.length; k++) if (out[k].start <= out[k - 1].start) out[k].start = out[k - 1].start + 0.02;
  for (let k = 0; k < out.length; k++) { const n = out[k + 1]; out[k].end = Math.max(out[k].start + 0.01, n ? Math.min(Math.max(out[k].end, out[k].start + 0.01), n.start) : out[k].end); }
  return { words: out.map((w) => ({ ...w, start: r3(w.start), end: r3(w.end) })), moved: moved.size };
}

// 每則字幕真正開口的時間：第一、二個字對到的時間，前 0.35 秒到後 0.15 秒內有開口點就用開口點（辨識的時間只會偏晚；往後吸會吸到下一個停頓，ppa-01-2 #170）；對不到回 null
export function cueStarts(cues, heard, onsets) {
  const A = charsOfCues(cues), B = charsOfWords(heard), hit = new Map();
  for (const o of alignChars(A.C, A.T, B.C, B.S, 8)) if (o.op === '=' && A.I[o.i] <= 1 && !hit.has(A.K[o.i])) hit.set(A.K[o.i], B.S[o.j] - A.I[o.i] * 0.18);
  return cues.map((_, k) => {
    if (!hit.has(k)) return null;
    const t = hit.get(k), near = onsets.filter((x) => x - t >= -0.35 && x - t <= 0.15).sort((x, y) => Math.abs(x - t) - Math.abs(y - t))[0];
    return r3(near ?? t);
  });
}

// 差 ≥ min 秒的字幕挪到開口；結尾：和下一則相連的跟著走，其餘收在說話結束＋0.15 秒。回 rewriteSrtTimes 用的列
export function fixCues(cues, starts, speech, { min = 0.4, dur = Infinity } = {}) {
  const ns = cues.map((c, k) => (starts[k] != null && Math.abs(c.start - starts[k]) >= min ? starts[k] : c.start));
  const bad = new Set(cues.map((_, k) => k).filter((k) => ns[k] !== cues[k].start));
  // 只有這一句差很多、而且起點旁邊就是停頓：多半是那一句開頭的字沒聽出來，用停頓後的開口（ppa-01-2 #170「只有…」聽漏，差點挪過頭 0.6 秒）
  for (const k of [...bad]) {
    const p = pausesOf(speech).find(([a, b]) => cues[k].start >= a - LEAD.before && cues[k].start < b);
    if (k && p && starts[k] - p[1] > 0.2 && starts[k] - p[1] < 1 && ![k - 1, k + 1].some((x) => bad.has(x) && Math.abs(ns[x] - cues[x].start) > 0.6)) { ns[k] = r3(p[1]); if (Math.abs(ns[k] - cues[k].start) < 0.05) { ns[k] = cues[k].start; bad.delete(k); } }
  }
  // 撞到鄰居（順序亂掉）的退回原值
  for (const k of bad) if ((k > 0 && ns[k] - ns[k - 1] < 0.3) || (k + 1 < ns.length && ns[k + 1] - ns[k] < 0.3)) { ns[k] = cues[k].start; bad.delete(k); }
  const rows = cues.map((c, k) => {
    const next = ns[k + 1] ?? dur;
    if (!bad.has(k) && !bad.has(k + 1)) return { n: c.n, start: c.start, end: c.end };
    const said = speech.filter((s) => s[0] < next - 0.05).at(-1)?.[1] ?? c.end;
    return { n: c.n, start: ns[k], end: r3(Math.max(ns[k] + 0.3, Math.min(next, next - said < 0.6 ? next : said + 0.15))) };
  });
  return { rows, changed: [...bad].sort((a, b) => a - b).map((k) => ({ n: cues[k].n, text: cues[k].text, was: cues[k].start, now: ns[k] })) };
}

// 固定早一點點（ppa-01-2、01-3 每句早約 0.34 秒）：whisper 把句間停頓算進下一句的第一個字，字幕在上一句尾音就切過去。
// 起點落在停頓裡、或停頓開始前 0.15 秒內的，挪到停頓結束（開口）；和上一則相連的，上一則跟著延到那裡
// 停頓「之前」的只有整集都這樣（≥ 15% 的句子）才挪：零星一兩句多半是第一個字真的在停頓前面
export const LEAD = { before: 0.15, min: 0.15, max: 0.9, share: 0.15 };
export function snapLead(cues, pauses, opt = {}) {
  const o = { ...LEAD, ...opt };
  const cand = cues.map((c, k) => {
    const p = k ? (pauses || []).find(([a, b]) => c.start >= a - o.before && c.start < b) : null;
    return p && p[1] - c.start >= o.min && p[1] - c.start <= o.max && c.end - p[1] >= 0.3 ? { to: r3(p[1]), early: c.start < p[0] } : null;
  });
  const all = cand.filter((x) => x?.early).length >= cues.length * o.share;
  const ns = cues.map((c, k) => (cand[k] && (all || !cand[k].early) ? cand[k].to : c.start));
  const rows = cues.map((c, k) => ({ n: c.n, start: ns[k], end: k + 1 < cues.length && ns[k + 1] !== cues[k + 1].start && Math.abs(c.end - cues[k + 1].start) < 0.05 ? ns[k + 1] : c.end }));
  return { rows, moved: cues.map((c, k) => ({ n: c.n, was: c.start, now: ns[k] })).filter((x) => x.was !== x.now) };
}
// 字幕挪了，逐字稿裡那一句的第一個詞也挪過去（#N@詞 綁句首時一起對）
export function leadWords(words, moved) {
  const out = words.map((w) => ({ ...w }));
  let n = 0;
  for (const m of moved) {
    const k = out.findIndex((w) => Math.abs(w.start - m.was) <= 0.06);
    if (k < 0 || (out[k + 1] && out[k + 1].start <= m.now)) continue;
    out[k].start = m.now; out[k].end = r3(Math.max(m.now + 0.01, Math.min(out[k + 1]?.start ?? Infinity, Math.max(out[k].end, m.now + 0.05)))); n++;
  }
  return { words: out, moved: n };
}
export const pausesOf = (speech) => speech.slice(1).map((s, i) => [speech[i][1], s[0]]);

// media.mjs srt-check [--fix]
export async function srtCheck(P, { fix = false, log = console.log, now = new Date(), hear = heardWords } = {}) {
  const work = path.join(P.project, 'work'), srt = path.join(work, 'rough.srt'), tj = path.join(work, 'transcript.json'), mp4 = path.join(work, 'rough.mp4');
  for (const f of [srt, mp4]) if (!fs.existsSync(f)) throw new Error(`找不到 work/${path.basename(f)} → 先跑 node shared/template/tools/media.mjs rough --project <專案>`);
  const text = fs.readFileSync(srt, 'utf8'), cues = parseSrt(text);
  const { heard, onsets, speech, dur } = await hear(mp4);
  const starts = cueStarts(cues, heard, onsets), gaps = cues.map((c, k) => (starts[k] == null ? null : c.start - starts[k])).filter((x) => x != null);
  // 整集都早一點點（中位差 ≥ 0.2 秒）：門檻放低，不要有的對、有的還早
  const all = gaps.length > 0 && Math.abs(median(gaps)) >= 0.2, res = fixCues(cues, starts, speech, { dur, min: all ? 0.2 : 0.4 });
  const words = fs.existsSync(tj) ? JSON.parse(fs.readFileSync(tj, 'utf8')) : null;
  // 整集都早一點點時，句中的詞也一起校正：只挪句首，動畫的第一拍會離段落起點太近（ppa-01-2 有 4 段 ✖）
  const tw = Array.isArray(words) ? retimeWords(words, heard, { min: all ? 0.15 : 0.4 }) : { words, moved: 0 };
  // 大的挪完，再收固定早一點點的
  const after = cues.map((c, k) => ({ ...c, start: res.rows[k].start, end: res.rows[k].end })), lead = snapLead(after, pausesOf(speech), all ? { share: 0 } : {});
  res.rows = lead.rows;
  const lw = Array.isArray(words) ? leadWords(tw.words, lead.moved) : { words, moved: 0 };
  for (const r of res.changed) log(`  #${r.n}  ${clock2(r.was)} → ${clock2(r.now)}  ${r.was < r.now ? '早' : '晚'} ${Math.abs(r.now - r.was).toFixed(2)} 秒  ${r.text}`);
  const miss = starts.filter((x) => x == null).length;
  const sum = `字幕 ${cues.length} 句${miss ? `（${miss} 句沒聽清楚，沒比）` : ''}：和聲音沒對上的 ${res.changed.length} 句、上一句尾音就先切過去的 ${lead.moved.length} 句；逐字稿要校正 ${tw.moved} 個詞`;
  if (!res.changed.length && !tw.moved && !lead.moved.length) { log(`✓ ${sum}`); return { ...res, lead: lead.moved, moved: 0, written: false }; }
  if (!fix) { log(`⚠ ${sum} → 要改就加 --fix（字幕和逐字稿一起改，舊檔會備份）`); return { ...res, lead: lead.moved, moved: tw.moved, written: false }; }
  const p2 = (n) => String(n).padStart(2, '0'), tag = `sync-${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
  if (res.changed.length || lead.moved.length) { fs.copyFileSync(srt, `${srt}.bak-${tag}`); fs.writeFileSync(srt, rewriteSrtTimes(text, res.rows)); }
  if (tw.moved || lw.moved) { fs.copyFileSync(tj, `${tj}.bak-${tag}`); fs.writeFileSync(tj, JSON.stringify(lw.words, null, 1) + '\n'); }
  log(`✓ 校正好了：${sum}（備份 .bak-${tag}）→ 重跑 build，動畫的拍點會跟著對`);
  return { ...res, lead: lead.moved, moved: tw.moved, written: true };
}
