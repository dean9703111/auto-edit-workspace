// 122 還沒錄音就先做旁白的動畫：專案底下多一個小專案 預製/，用電腦語音念講稿排出時間，動畫照平常的方式做在裡面；真的錄完、剪乾淨之後照字換到正式的字幕。
// 正式專案的 work/ 完全不動（sync 講稿、status 判斷進度都看 work/），套用之前預製只是參考。
//
//   preDir(project)                       → <專案>/預製
//   scriptRows(md, marks)                 → [{ text, sec, h2, h3, who, shot }]：講稿的每一句＋誰念、配哪支錄影（marks＝口播分段.json；沒有就全部當旁白）
//   blocksOf(rows, secs, { min })         → [{ a, b, who, shot, kind }]（第幾句到第幾句；kind：talk 講者、shot 有錄影、voice 要做動畫）；太短的旁白併進旁邊的錄影
//   parseScenes(list, spans)              → { scenes, chapters, errors }：分鏡草稿（work/drafts/*.json）檢查過、補成 plan 的段；chapters＝縮短的章名
//   carry(prePlan, oldCues, newCues)      → { scenes, sections, notes, changed, mapper }：照字換到正式字幕；changed＝字不一樣的段（舊字、新字）
//   makeCmd／fillCmd／checkCmd／applyCmd  → pre.mjs 的四個指令，回傳結束碼
//   preInfo(project)                      → { total, done, applied, stale } 或 null（status.mjs 用）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parseSrt } from './srt.mjs';
import { normText, parseTime, clock1, r3, textWidth } from './time.mjs';
import { readScript } from './script-file.mjs';
import { writeAtomic } from './atomic.mjs';
import { scriptLines, srtAlign, timeWarp, remapPlanByText, captionMax } from './rough/align.mjs';
import { mapRefStr, remapCustomRefs, remapBeatTable } from './beat-remap.mjs';
import { designFileOf, isBlankDesign } from './custom-fill.mjs';
import { chapterSegments } from './scaffold.mjs';
import { sectionChaptersOn, cardTitle, PRE_DIR, PRE_NOTE } from './section-chapters.mjs';
import { run } from './ff.mjs';
import { htmlShot, pool } from './raster.mjs';
import { findChrome } from './audit-browser.mjs';
import { ok, warn, fail, next, dispatch, cmdLine } from './say.mjs';

export { PRE_DIR };
export const MARKS_FILE = '口播分段.json';
export const preDir = (project) => path.join(project, PRE_DIR);
export const RATE = 4.4;         // 沒有電腦語音時的估計語速：一秒幾個字（英文一個詞算一個字；作者 4 個單元的錄音實測）
const SR = 24000;
const GAP = { line: 0.25, block: 0.45, chapter: 3, lead: 0, tail: 1 };   // 秒；章節前 3 秒＝初剪留給章節卡的停頓
export const MIN_BLOCK = 5;      // 秒；比這短的旁白不值得一段動畫，畫面沿用旁邊的錄影
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readOpt = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
export const spokenUnits = (t) => (String(t).match(/[㐀-鿿]/g) || []).length + (String(t).match(/[A-Za-z0-9][A-Za-z0-9.-]*/g) || []).length;

// ---------- 講稿 → 每一句 ----------

// 「STEP 1｜貼上提示詞」是畫面上的小標，錄音時不念
const SILENT = /^\s*STEP\s*\d+\s*[｜|]/i;
export const spokenMd = (md) => String(md).split(/\r?\n/).filter((l) => !SILENT.test(l)).join('\n');

export function scriptRows(md, marks = null) {
  const rows = [];
  let h2 = '', h3 = '', sec = 0, buf = [];
  const flush = () => { for (const text of scriptLines(buf.join('\n'))) rows.push({ text, sec, h2, h3, who: '旁白', shot: '' }); buf = []; };
  let fence = false;
  for (const l of spokenMd(md).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && l.match(/^(##|###)\s+(.+)$/);
    if (!m) { buf.push(l); continue; }
    flush();
    if (m[1] === '##') { h2 = m[2].trim(); h3 = ''; } else h3 = m[2].trim();
    sec++;
  }
  flush();
  if (marks) {
    let k = 0, last = null;
    for (const r of rows) {
      const j = marks.findIndex((x, i) => i >= k && x.text === r.text);
      if (j >= 0) { last = marks[j]; k = j + 1; } else r.unknown = true;
      if (last) { r.who = last.who || '旁白'; r.shot = last.shot || ''; }
    }
  }
  return rows;
}

export function blocksOf(rows, secs, { min = MIN_BLOCK } = {}) {
  const out = [];
  rows.forEach((r, i) => {
    const kind = r.shot ? 'shot' : r.who === '旁白' ? 'voice' : 'talk', p = out[out.length - 1];
    if (p && p.sec === r.sec && p.kind === kind && p.shot === r.shot) { p.b = i; return; }
    out.push({ a: i, b: i, sec: r.sec, who: r.who, shot: r.shot, kind });
  });
  const len = (x) => { let s = 0; for (let i = x.a; i <= x.b; i++) s += secs[i]; return s; };
  for (let i = 0; i < out.length; i++) {
    const x = out[i];
    if (x.kind !== 'voice' || len(x) >= min) continue;
    const near = [out[i - 1], out[i + 1]].filter((y) => y && y.kind === 'shot' && y.sec === x.sec);
    if (!near.length) continue;
    const y = near[0];
    y.a = Math.min(y.a, x.a); y.b = Math.max(y.b, x.b);
    out.splice(i, 1);
    i--;
  }
  return out;
}

// ---------- 暫時的旁白 ----------

function macVoice(want) {
  if (process.platform !== 'darwin' || want === 'none') return null;
  const names = String(run('say', ['-v', '?']).stdout).split('\n').filter((l) => /zh_TW/.test(l)).map((l) => l.split(/\s{2,}|\s\(/)[0].trim());
  return names.includes(want) ? want : names.includes('Meijia') ? 'Meijia' : names[0] ?? null;
}

function pcmOf(file) {
  const b = fs.readFileSync(file);
  let p = 12;
  while (p + 8 <= b.length) {
    const id = b.toString('latin1', p, p + 4), n = b.readUInt32LE(p + 4);
    if (id === 'data') { const end = Math.min(b.length, p + 8 + n); return Int16Array.from({ length: (end - p - 8) >> 1 }, (_, i) => b.readInt16LE(p + 8 + i * 2)); }
    p += 8 + n + (n & 1);
  }
  throw new Error(`${file} 不是 WAV`);
}
function trimPcm(x, floor = 180) {
  let a = 0, z = x.length - 1;
  while (a < z && Math.abs(x[a]) < floor) a++;
  while (z > a && Math.abs(x[z]) < floor) z--;
  return x.subarray(Math.max(0, a - 240), Math.min(x.length, z + 1200));
}
// 沒有電腦語音：用小聲的單音代替，工具才分得出哪裡在講話、哪裡是停頓
const tone = (sec) => Int16Array.from({ length: Math.round(sec * SR) }, (_, i) => Math.round(2600 * Math.sin(i * 2 * Math.PI * 180 / SR)));

// macOS 的 say 會隨機卡住不結束（一次開好幾個、一次念很長都更容易）：一次只開一個、一批 5 句、句子之間插固定靜音再切開；
// 8 秒沒好就關掉，換成一句一句念，每句最多試 4 次
const SLNC = 1.2;
export function splitSilence(x, { sr = SR, gap = SLNC * 0.7, floor = 180 } = {}) {
  const out = [], need = Math.round(gap * sr);
  let from = -1, quiet = 0;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) >= floor) { if (from < 0) from = i; quiet = 0; } else if (from >= 0 && ++quiet >= need) { out.push(x.subarray(from, i - quiet + 1)); from = -1; quiet = 0; }
  }
  if (from >= 0) out.push(x.subarray(from, x.length - quiet));
  return out;
}
function say(voice, text, tries = 1) {
  for (let k = 1; ; k++) { try { return sayOnce(voice, text); } catch (e) { if (k >= tries) throw e; } }
}
function sayOnce(voice, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-say-')), src = path.join(dir, 'a.txt'), wav = path.join(dir, 'a.wav');
  try {
    fs.writeFileSync(src, text);
    const r = spawnSync('say', ['-v', voice, '-r', '200', '-f', src, '-o', wav, '--data-format=LEI16@24000'], { encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL' });
    if (r.status !== 0) throw new Error(`電腦語音念不出來：${String(r.error?.message || r.stderr).trim().slice(-160)}（改用估計的語速：加 --voice none）`);
    return pcmOf(wav);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function speak(rows, voice, dir) {
  if (!voice) return rows.map((r) => tone(Math.max(0.6, spokenUnits(r.text) / RATE)));
  fs.mkdirSync(dir, { recursive: true });
  const fileOf = (t) => path.join(dir, `${crypto.createHash('sha1').update(`${voice}|200|${t}`).digest('hex').slice(0, 16)}.wav`);
  const todo = [...new Set(rows.map((r) => r.text))].filter((t) => !fs.existsSync(fileOf(t)));
  for (let i = 0; i < todo.length; i += 5) {
    const part = todo.slice(i, i + 5);
    let cut = [];
    try { cut = splitSilence(say(voice, part.map((t) => `${t} [[slnc ${SLNC * 1000}]]`).join('\n'))); } catch { /* 卡住：下面一句一句念 */ }
    part.forEach((t, k) => fs.writeFileSync(fileOf(t), wavOf(cut.length === part.length ? cut[k] : say(voice, t, 4))));
  }
  return rows.map((r) => trimPcm(pcmOf(fileOf(r.text))));
}

function wavOf(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length * 2, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2)]);
}

// 一句的時間照字數分給每個字（英文一個詞算一個）：P.at('#N@詞') 用
const wordsOf = (text, a, b) => {
  const t = String(text).match(/[A-Za-z0-9][A-Za-z0-9.-]*|[^\s]/g) || [], w = t.map((x) => (/[\p{P}\p{S}]/u.test(x) ? 0 : 1)), sum = w.reduce((s, x) => s + x, 0) || 1;
  let at = a;
  return t.map((x, i) => { const e = at + (b - a) * w[i] / sum, o = { text: x, start: r3(at), end: r3(e) }; at = e; return o; });
};

// ---------- 句子 ↔ 字幕 ----------

const endOf = (cues, n) => cues.find((c) => c.n === n);
// 一段佔到哪幾則字幕（to 寫 "#20" 是到第 20 則開頭為止＝第 19 則；"#20e" 含第 20 則）
export function cueSpan(seg, cues) {
  const f = parseTime(String(seg.from ?? seg.at ?? '')), t = seg.to ? parseTime(String(seg.to)) : null;
  if (f?.n == null) return null;
  const last = !t ? f.n : t.n == null ? null : t.end || t.kw || t.off > 0.3 ? t.n : t.n - 1;
  return last == null ? null : [f.n, Math.max(f.n, last)];
}
export const spanText = (span, cues) => (span ? cues.filter((c) => c.n >= span[0] && c.n <= span[1]).map((c) => c.text).join('') : '');

// ---------- 分鏡草稿 ----------

export function parseScenes(list, spans) {
  const errors = [], scenes = [], chapters = new Map(), taken = new Map(), voice = spans.filter((s) => s.kind === 'voice');
  for (const s of list) {
    const id = String(s?.id ?? ''), at = (m) => errors.push(`${id || '（沒有 id）'}：${m}`);
    if (/^c\d{2}$/.test(id)) { chapters.set(id, { ...(s.title ? { title: s.title } : {}), ...(s.sub ? { sub: s.sub } : {}) }); continue; }   // 章名太長：{ id: 'c01', title, sub }
    if (!/^x\d{4}$/.test(id)) { at('id 要寫 x＋四個數字（例 x0201：第 02 章第 01 段）'); continue; }
    if (scenes.some((x) => x.id === id)) { at('id 重複'); continue; }
    const f = parseTime(String(s.from ?? '')), t = parseTime(String(s.to ?? ''));
    if (f?.n == null || f.kw || f.end || f.off) { at(`from 要寫一則字幕的開頭（"#N"），現在是 ${JSON.stringify(s.from)}`); continue; }
    if (t?.n == null || t.kw || t.off) { at(`to 要寫 "#N"（到第 N 則開頭）或 "#Ne"（第 N 則講完），現在是 ${JSON.stringify(s.to)}`); continue; }
    const span = [f.n, t.end ? t.n : t.n - 1], home = voice.find((v) => span[0] >= v.from && span[1] <= v.to);
    if (span[1] < span[0]) { at(`${s.from}–${s.to} 是空的`); continue; }
    if (!home) { at(`${s.from}–${s.to} 不在同一塊旁白裡（旁白：${voice.map((v) => `#${v.from}–#${v.to}`).join('、')}）`); continue; }
    if (!s.story?.idea || !s.story?.say) { at('story 要有 say（在講什麼）和 idea（畫面構想）'); continue; }
    for (let n = span[0]; n <= span[1]; n++) { if (taken.has(n)) at(`#${n} 和 ${taken.get(n)} 重疊`); taken.set(n, id); }
    scenes.push({ id, type: 'custom', design: true, from: s.from, to: s.to, anchor: '', layout: 'fullscreen', story: { say: s.story.say, idea: s.story.idea, why: s.story.why || '' } });
  }
  for (const v of voice) {
    const miss = [];
    for (let n = v.from; n <= v.to; n++) if (!taken.has(n)) miss.push(`#${n}`);
    if (miss.length) errors.push(`旁白 #${v.from}–#${v.to} 還有 ${miss.join('、')} 沒有畫面`);
  }
  return { scenes, chapters, errors };
}

const nOf = (s) => parseTime(String(s.at ?? s.from ?? ''))?.n ?? 1e9;
const order = (list) => [...list].sort((a, b) => nOf(a) - nOf(b) || (a.scene === 'chapter' ? -1 : 0) - (b.scene === 'chapter' ? -1 : 0));

// ---------- 照字換到正式字幕 ----------

// 只留不一樣的那一截，前後各帶 8 個字
export function diffText(a, b) {
  const A = [...String(a)], B = [...String(b)];
  let i = 0, j = 0;
  while (i < A.length && i < B.length && A[i] === B[i]) i++;
  while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
  const cut = (X) => `${i > 8 ? '…' : ''}${X.slice(Math.max(0, i - 8), i).join('')}【${X.slice(i, X.length - j).join('')}】${X.slice(X.length - j, X.length - j + 8).join('')}${j > 8 ? '…' : ''}`;
  return [cut(A), cut(B)];
}

// 一份文字裡所有的 #N 換成新的句號（只換號碼，不加偏移）
const renumber = (text, mapper) => text.replace(/#\d+/g, (r) => mapRefStr(r, mapper, '').replace(/[+-][\d.]+$/, ''));

export function carry(prePlan, oldCues, newCues) {
  const src = (prePlan.scenes || []).filter((s) => s.design || s.scene === 'chapter');
  const warp = timeWarp(oldCues, newCues);
  const r = remapPlanByText({ scenes: src, ...(prePlan.sections ? { sections: prePlan.sections } : {}) }, oldCues, newCues, { warp });
  const changed = [], lost = [];
  const scenes = r.plan.scenes.map((s, i) => {
    if (!s.design) return s;
    const was = spanText(cueSpan(src[i], oldCues), oldCues), span = cueSpan(s, newCues), now = spanText(span, newCues);
    if (!now || overlap(normText(was), normText(now)) < 0.35) { lost.push({ id: s.id, was, now }); return null; }
    if (normText(was) !== normText(now)) changed.push({ id: s.id, was, now });
    return s;
  }).filter(Boolean);
  return { scenes, sections: r.plan.sections, notes: r.notes, changed, lost, cover: warp.cover, mapper: r.mapper };
}
// 兩段字有幾成的兩字組一樣（整段被刪掉時，內插出來的位置會落在別的句子上）
function overlap(a, b) {
  const g = (s) => { const m = new Set(); for (let i = 0; i + 2 <= s.length; i++) m.add(s.slice(i, i + 2)); return m; };
  const x = g(a), y = g(b);
  return x.size ? [...x].filter((k) => y.has(k)).length / x.size : 0;
}

// ---------- 指令 ----------

const marksOf = (project) => { const j = readJson(path.join(project, MARKS_FILE)); return Array.isArray(j) ? j : null; };
const planOf = (D) => path.join(D, 'work', 'hyperframes', 'plan.json');
const slate = (title, sub, tag) => `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:1920px;height:1080px;background:#1d2027;color:#fff;font-family:"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif}
main{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:36px;text-align:center}
i{font-style:normal;font-size:36px;color:#9aa3b2;letter-spacing:.1em}b{font-size:84px;max-width:1500px;line-height:1.3}p{margin:0;font-size:44px;color:#c6ccd8;max-width:1400px;line-height:1.5}</style><main><i>${tag}</i><b>${title}</b><p>${sub}</p></main>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function makeCmd(project, { label, templateDir, scenesList, voice: want = 'Meijia', log = console.log }) {
  const scriptFile = path.join(project, '講稿.md');
  if (!fs.existsSync(scriptFile)) { log(fail('沒有 講稿.md', '先把講稿放進專案')); return 1; }
  const D = preDir(project), W = path.join(D, 'work'), md = spokenMd(readScript(scriptFile)), marks = marksOf(project), rows = scriptRows(md, marks);
  if (!rows.length) { log(fail('講稿.md 讀不到要念的句子')); return 1; }
  const unknown = rows.filter((r) => r.unknown);
  if (unknown.length) log(warn(`${unknown.length} 句在 ${MARKS_FILE} 找不到（講稿改過、那份還沒重產），先照前一句的`, unknown.slice(0, 3).map((r) => `「${r.text}」`).join('、')));
  const plan = readJson(planOf(D)), before = (plan?.scenes || []).filter((s) => s.design), oldCues = plan ? parseSrt(readOpt(path.join(W, 'rough.srt'))) : [];
  for (const d of ['voice', 'camera', 'screen', 'images']) fs.mkdirSync(path.join(D, 'assets', d), { recursive: true });
  fs.mkdirSync(path.join(W, 'drafts'), { recursive: true });
  for (const f of ['setting.json']) if (fs.existsSync(path.join(project, f)) && !fs.existsSync(path.join(D, f))) fs.copyFileSync(path.join(project, f), path.join(D, f));
  writeAtomic(path.join(D, '講稿.md'), md);

  // 1. 暫時的旁白：一句一個檔（字沒變就不重念），排成一條
  const voice = macVoice(want), clips = speak(rows, voice, path.join(W, '.voice'));
  const secs = clips.map((c) => c.length / SR), blocks = blocksOf(rows, secs), blockAt = rows.map((_, i) => blocks.findIndex((b) => i >= b.a && i <= b.b));
  let t = GAP.lead;
  const at = rows.map((r, i) => {
    if (i) t += r.sec !== rows[i - 1].sec ? GAP.chapter : blockAt[i] !== blockAt[i - 1] ? GAP.block : GAP.line;
    t = Math.ceil(t * 30) / 30;
    const s = t; t += secs[i];
    return [s, t];
  });
  const total = Math.ceil((t + GAP.tail) * 30) / 30, pcm = new Int16Array(Math.round(total * SR));
  clips.forEach((c, i) => pcm.set(c, Math.round(at[i][0] * SR)));
  const wav = path.join(W, '.voice.wav'), rough = path.join(W, 'rough.mp4');
  fs.writeFileSync(wav, wavOf(pcm));
  const srtFile = path.join(W, 'rough.srt'), tj = path.join(W, 'transcript.json');
  const enc = run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=black:s=1920x1080:r=30:d=${total}`, '-i', wav, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-b:a', '160k', '-t', String(total), '-movflags', '+faststart', rough]);
  if (enc.status !== 0) throw new Error(`ffmpeg 做不出暫時的初剪：${String(enc.stderr).trim().slice(-300)}`);
  fs.copyFileSync(wav, path.join(D, 'assets', 'voice', '暫時旁白.wav'));
  fs.rmSync(wav, { force: true });
  writeAtomic(path.join(W, 'main.json'), `${JSON.stringify({ clips: [{ file: 'assets/voice/暫時旁白.wav', kind: 'voice', start: 0, end: r3(total) }], order: 'assets/voice/暫時旁白.wav', pre: true }, null, 2)}\n`);
  writeAtomic(tj, `${JSON.stringify(rows.flatMap((r, i) => wordsOf(r.text, ...at[i])))}\n`);

  // 2. 斷句（和正式的一樣）；已經有動畫時句號、動畫檔的綁句一起換
  const P = { project: D, templateDir };
  const said = [], res = srtAlign(P, { remapPlan: !!plan, max: captionMax(P, null, () => {}), log: (l) => said.push(l) });
  for (const l of said.filter((x) => /^[⚠✖]/.test(x))) log(l);
  const cues = res.cues, lineOf = (n) => (res.info[n - 1]?.lines?.[0] ?? 1) - 1;
  const spans = blocks.map((b) => { const ns = cues.filter((c) => { const i = lineOf(c.n); return i >= b.a && i <= b.b; }).map((c) => c.n); return { ...b, from: ns[0], to: ns[ns.length - 1], h: rows[b.a].h3 || rows[b.a].h2 }; }).filter((b) => b.from != null);

  // 3. 佔位圖：講者、錄影的段先放一張字卡，預覽時知道這裡之後是什麼
  const chrome = findChrome({}), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-')), shots = new Map();
  for (const s of spans.filter((x) => x.kind !== 'voice')) {
    const key = s.kind === 'talk' ? '講者' : s.shot;
    if (!shots.has(key)) shots.set(key, `佔位-${key.replace(/\.[^.]+$/, '').replace(/[^\w㐀-鿿-]+/g, '_')}.png`);
  }
  try {
    await pool([...shots], 1, async ([key, png]) => {
      const out = path.join(D, 'assets', 'images', png);
      if (fs.existsSync(out)) return;
      const html = path.join(tmp, `${crypto.randomUUID()}.html`);
      fs.writeFileSync(html, key === '講者' ? slate('講者對鏡頭', '錄好之後換成真人畫面', '這裡先佔位') : slate(esc(key.replace(/\.[^.]+$/, '')), '錄好之後換成這支素材', '這裡先佔位'));
      htmlShot({ chrome, file: html, out, width: 1920, height: 1080 });
    });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  // 4. plan.json：章節卡、佔位段照講稿重排；做好的動畫段留著
  const cur = readJson(planOf(D)) ?? { version: 1 };
  const on = sectionChaptersOn(project);
  // 章節從講稿的句子直接對到字幕（斷句和講稿同一份，不用找字）；## 緊接 ### 的只有一張，用 ### 的名稱
  const cueAt = (i) => cues.find((c) => lineOf(c.n) >= i)?.n;
  const starts = rows.map((r, i) => ({ ...r, i })).filter((r) => r.i === 0 || r.sec !== rows[r.i - 1].sec);
  const heads2 = (on ? starts : starts.filter((r, k) => k === 0 || r.h2 !== starts[k - 1].h2)).filter((r) => r.h2 || r.h3).map((r) => ({ raw: (on && r.h3) || r.h2, n: cueAt(r.i) }));
  const ch = chapterSegments(heads2.map((x) => ({ ...x, title: on ? cardTitle(x.raw) : x.raw })), cues, { videoDur: total, scenes: scenesList(), sectionChapters: on });
  const olds = new Map((cur.scenes || []).filter((s) => s.scene === 'chapter' && s.note).map((s) => [s.note, s]));   // 縮短過的章名留著（同一個標題）
  for (const s of ch.segs) {
    const note = `標題：${heads2.find((x) => `#${x.n}` === (s.at ?? s.from))?.raw}`, o = olds.get(note);
    s.note = note;
    if (o) { const { at, from, slots, ...rest } = o; Object.assign(s, rest, { id: s.id, slots: { ...slots, num: s.slots.num } }); }
  }
  const heads = new Set(ch.segs.map((s) => nOf(s)));
  const { shortSection } = await import('./flow.mjs');
  const hold = spans.map((s, i) => {
    if (s.kind === 'voice') return null;
    const nx = spans[i + 1];
    return { id: `k${String(i + 1).padStart(2, '0')}`, type: 'media', src: `assets/images/${shots.get(s.kind === 'talk' ? '講者' : s.shot)}`, from: `#${s.from}`, to: !nx ? `#${s.to}e+${GAP.tail}` : heads.has(nx.from) ? `#${s.to}e+0.2` : `#${nx.from}`, note: `佔位：${s.kind === 'talk' ? '講者對鏡頭' : s.shot}` };
  }).filter(Boolean);
  const kept = (cur.scenes || []).filter((s) => s.design);
  // 草稿、視覺語言裡的句號也換成新的（plan.json 和動畫檔在 srtAlign 換過了）
  if (oldCues.length && oldCues.map((c) => c.text).join('\n') !== cues.map((c) => c.text).join('\n')) {
    fs.rmSync(path.join(W, 'briefs'), { recursive: true, force: true });   // 工具寫的，句號和秒數都舊了；下次 --check 重寫
    const { mapper } = remapPlanByText({ scenes: [] }, oldCues, cues), dirs = [path.join(W, 'drafts'), path.join(W, '分鏡素材')];
    for (const f of dirs.flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((x) => /\.(json|md)$/.test(x)).map((x) => path.join(d, x)) : []))) writeAtomic(f, renumber(readOpt(f), mapper));
  }
  const out = { ...cur, sections: on ? ch.segs.map((s) => ({ at: s.at ?? s.from, name: s.slots.title })) : starts.filter((r) => r.h3).map((r) => ({ at: `#${cueAt(r.i)}`, name: shortSection(cardTitle(r.h3).split('：')[0]) })), scenes: order([...ch.segs, ...hold, ...kept]) };
  if (!out.sections.length) delete out.sections;
  fs.mkdirSync(path.dirname(planOf(D)), { recursive: true });
  writeAtomic(planOf(D), `${JSON.stringify(out, null, 2)}\n`);
  writeAtomic(path.join(W, '分段.json'), `${JSON.stringify(spans.map(({ kind, who, shot, from, to, h }) => ({ kind, who, shot, from, to, h })), null, 1)}\n`);
  writeAtomic(path.join(W, '分段.md'), segMd(spans, cues));
  const long = ch.warn.filter((w) => !ch.segs.some((s) => olds.has(s.note) && w.startsWith(s.id)));
  for (const w of long) log(warn(w));
  const v = spans.filter((s) => s.kind === 'voice'), vs = v.reduce((n, s) => n + endOf(cues, s.to).end - endOf(cues, s.from).start, 0);
  log(ok(`${label}/${PRE_DIR}：${rows.length} 句、${cues.length} 則字幕、${clock1(total)}（${voice ? `電腦語音 ${voice}` : '沒有電腦語音，用估計的語速'}）；要做動畫的旁白 ${v.length} 塊、共 ${clock1(vs)}`));
  // 5. 講稿改過：哪幾段的字變了
  if (before.length) {
    const drift = before.flatMap((s) => { const n = kept.find((x) => x.id === s.id); const a = spanText(cueSpan(s, oldCues), oldCues), b = n ? spanText(cueSpan(n, cues), cues) : ''; return normText(a) === normText(b) ? [] : [{ id: s.id, was: a, now: b }]; });
    log(drift.length ? warn(`${before.length} 段動畫裡，${drift.length} 段的字變了（其他只換了時間）`, '看下面，需要改畫面的才改') : ok(`${before.length} 段動畫的字都沒變，只換了時間`));
    for (const d of drift) { const [a, b] = diffText(d.was, d.now); log(`  ${d.id}｜原本：${a}\n  ${' '.repeat(d.id.length)}｜現在：${d.now ? b : '（這段不見了）'}`); }
  }
  const plate = cmdLine('pre.mjs', ['fill', '--project', label]);
  if (!kept.length) for (const l of next(`照 ${label}/${PRE_DIR}/work/分段.md 寫分鏡（${PRE_DIR}/work/drafts/scenes.json，寫法在 .agents/skills/auto-edit-longform/references/pre-design.md），寫好跑下一行`, plate)) log(l);
  else for (const l of next('重新 build', cmdLine('build.mjs', ['--project', `${label}/${PRE_DIR}`]))) log(l);
  return 0;
}

function segMd(spans, cues) {
  const L = ['# 分段：哪裡要做動畫', '', '★＝旁白、沒有錄影可配，要做動畫；其他是講者對鏡頭或有錄影，不用做。', ''];
  let h = null;
  for (const s of spans) {
    if (s.h !== h) { h = s.h; L.push(`## ${h}`, ''); }
    const a = endOf(cues, s.from).start, b = endOf(cues, s.to).end;
    L.push(`${s.kind === 'voice' ? '★ 旁白' : s.kind === 'talk' ? '講者' : `錄影 ${s.shot}`}｜#${s.from}–#${s.to}｜${(b - a).toFixed(1)} 秒`, '');
    for (const c of cues.filter((x) => x.n >= s.from && x.n <= s.to)) L.push(`- #${c.n}（${(c.end - c.start).toFixed(1)}）${c.text}`);
    L.push('');
  }
  return `${L.join('\n')}`;
}

// 把分鏡草稿收進 plan.json（預製裡的），接著 build 產生空白畫布、build --check 寫 work/briefs/
export function fillCmd(project, { label, log = console.log }) {
  const D = preDir(project), W = path.join(D, 'work'), plan = readJson(planOf(D)), spans = readJson(path.join(W, '分段.json'));
  if (!plan || !spans) { log(fail(`還沒有 ${label}/${PRE_DIR}`, cmdLine('pre.mjs', ['make', '--project', label]))); return 1; }
  const dir = path.join(W, 'drafts'), files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(), list = [];
  for (const f of files) { const j = readJson(path.join(dir, f)); if (!Array.isArray(j)) { log(fail(`${PRE_DIR}/work/drafts/${f} 不是 JSON 陣列`)); return 1; } list.push(...j); }
  if (!list.length) { log(fail(`${PRE_DIR}/work/drafts/ 沒有分鏡草稿`)); return 1; }
  const { scenes, chapters, errors } = parseScenes(list, spans);
  const cues = parseSrt(readOpt(path.join(W, 'rough.srt')));
  for (const s of scenes) s.anchor = [...(cues[parseTime(s.from).n - 1]?.text || '')].slice(0, 6).join('').trim();   // 正式字幕重新斷句時，用這幾個字找回段落開頭
  for (const s of (plan.scenes || []).filter((x) => x.scene === 'chapter')) {
    const t = { ...s.slots, ...chapters.get(s.id) };
    for (const [k, name, max] of [['title', '標題', 10], ['sub', '副標', 12]]) if (t[k] && textWidth(t[k]) > max) errors.push(`${s.id} 章節卡${name}「${t[k]}」超過 ${max} 個字 → 在草稿最前面加 { "id": "${s.id}", "title": "…", "sub": "…" }`);
  }
  if (errors.length) { for (const e of errors) log(fail(e)); return 1; }
  const old = new Map((plan.scenes || []).filter((s) => s.design).map((s) => [s.id, s]));
  plan.scenes = order([...(plan.scenes || []).filter((s) => !s.design).map((s) => (chapters.has(s.id) ? { ...s, slots: { ...s.slots, ...chapters.get(s.id) } } : s)), ...scenes.map((s) => ({ ...old.get(s.id), ...s }))]);
  for (const c of plan.scenes.filter((s) => s.scene === 'chapter')) for (const x of plan.sections || []) if (x.at === (c.at ?? c.from)) x.name = c.slots.title;
  writeAtomic(planOf(D), `${JSON.stringify(plan, null, 2)}\n`);
  log(ok(`${label}/${PRE_DIR}：${scenes.length} 段動畫排進 plan.json`));
  for (const l of next('build（產生空白畫布），再 --check（寫每段的 brief）', cmdLine('build.mjs', ['--project', `${label}/${PRE_DIR}`]), cmdLine('build.mjs', ['--project', `${label}/${PRE_DIR}`, '--check']))) log(l);
  for (const l of dispatch(`上面兩行過了之後，一段派一個設計師，照抄、換掉 <段>：${scenes.map((s) => s.id).join('、')}`, `你是設計師，負責 ${label}/${PRE_DIR} 的內容設計動畫 <段>。照 .agents/skills/auto-edit-motion/references/design.md 寫鏡位腳本、接著做動畫（不用等確認）。`)) log(l);
  return 0;
}

// 做預製那時的講稿和現在的講稿差幾句
export function staleLines(project) {
  const a = scriptLines(readOpt(path.join(preDir(project), '講稿.md'))), b = scriptLines(spokenMd(readOpt(path.join(project, '講稿.md'))));
  const A = new Set(a.map(normText)), B = new Set(b.map(normText));
  return { gone: a.filter((l) => !B.has(normText(l))), added: b.filter((l) => !A.has(normText(l))) };
}

const reportOf = (project) => path.join(project, 'work', 'reports', '預製.md');
export function preInfo(project) {
  const D = preDir(project), plan = readJson(planOf(D));
  if (!plan) return null;
  const segs = (plan.scenes || []).filter((s) => s.design);
  const has = (s) => { const h = readOpt(path.join(D, 'work', 'hyperframes', designFileOf(s))); return !!h && !isBlankDesign(h); };
  const st = staleLines(project);
  return { total: segs.length, done: segs.filter(has).length, applied: fs.existsSync(reportOf(project)), stale: st.gone.length + st.added.length };
}

export function checkCmd(project, { label, log = console.log }) {
  const i = preInfo(project);
  if (!i) { log(fail(`還沒有 ${label}/${PRE_DIR}`, cmdLine('pre.mjs', ['make', '--project', label]))); return 1; }
  log(ok(`預製動畫 ${i.done}／${i.total} 段做好${i.applied ? '，已經套進正式專案' : ''}`));
  const st = staleLines(project);
  if (!i.stale) { log(ok('講稿和做動畫那時一樣')); return 0; }
  log(warn(`講稿在做動畫之後改過：拿掉或改掉 ${st.gone.length} 句、新的 ${st.added.length} 句`));
  for (const l of st.gone) log(`  － ${l}`);
  for (const l of st.added) log(`  ＋ ${l}`);
  for (const l of next('照新的講稿重排一次（做好的動畫留著，會列出哪幾段的字變了）', cmdLine('pre.mjs', ['make', '--project', label]))) log(l);
  return 0;
}

const cloneDir = (from, to, skip = () => false) => {
  let n = 0;
  if (!fs.existsSync(from)) return 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (skip(a)) continue;
    if (e.isDirectory()) n += cloneDir(a, b, skip);
    else if (!fs.existsSync(b)) { fs.mkdirSync(to, { recursive: true }); fs.copyFileSync(a, b, fs.constants.COPYFILE_FICLONE); n++; }
  }
  return n;
};

export function applyCmd(project, { label, dryRun = false, log = console.log }) {
  const D = preDir(project), prePlan = readJson(planOf(D)), spans = readJson(path.join(D, 'work', '分段.json')) || [];
  if (!prePlan) { log(fail(`還沒有 ${label}/${PRE_DIR}`, '這個專案沒有預先做的動畫，照平常的流程排分鏡')); return 1; }
  const srt = path.join(project, 'work', 'rough.srt');
  if (!fs.existsSync(srt)) { log(fail('還沒有 work/rough.srt', '先剪乾淨（auto-edit-rough），字幕好了再套用')); return 1; }
  const oldCues = parseSrt(readOpt(path.join(D, 'work', 'rough.srt'))), newCues = parseSrt(readOpt(srt));
  const plan = readJson(planOf(project)) ?? { version: 1 };
  const ready = (s) => { const h = readOpt(path.join(D, 'work', 'hyperframes', designFileOf(s))); return !!h && !isBlankDesign(h); };
  const blank = (prePlan.scenes || []).filter((s) => s.design && !ready(s)).map((s) => s.id);
  const c = carry({ ...prePlan, scenes: (prePlan.scenes || []).filter((s) => !s.design || ready(s)) }, oldCues, newCues);
  const have = new Set((plan.scenes || []).map((s) => s.id)), chapterAt = new Set((plan.scenes || []).filter((s) => s.scene === 'chapter').map((s) => s.at));
  const add = c.scenes.filter((s) => !have.has(s.id) && !(s.scene === 'chapter' && chapterAt.has(s.at)));
  const designs = add.filter((s) => s.design);
  for (const s of designs) s.note = PRE_NOTE;
  // 還要自己排的：講者、錄影（只列出來；起點、快轉、紅框要看著錄影排）
  const oldSpan = spans.filter((s) => s.kind !== 'voice'), todo = [];
  const refs = carryRefs(oldSpan, c.mapper);
  const files = fs.existsSync(path.join(project, 'assets')) ? ['screen', 'images'].flatMap((d) => { try { return fs.readdirSync(path.join(project, 'assets', d)).map((f) => `assets/${d}/${f}`); } catch { return []; } }) : [];
  refs.forEach((s) => {
    const src = s.shot && files.find((f) => path.basename(f) === s.shot);
    todo.push(`${s.from}–${s.to}｜${s.kind === 'talk' ? '講者對鏡頭' : `錄影 ${s.shot}${src ? '（檔案到了）' : '（還沒有這支檔案）'}`}`);
  });
  log(ok(`${Math.round(c.cover * 100)}% 的字對得上正式的字幕；${designs.length} 段動畫、${add.length - designs.length} 張章節卡換到新的句號`));
  if (have.size && add.length < c.scenes.length) log(`  plan.json 已經有的段不動（略過 ${c.scenes.length - add.length} 段）`);
  if (blank.length) log(warn(`${blank.length} 段還是空白畫布，沒有帶過去：${blank.join('、')}`));
  for (const d of c.lost) log(warn(`${d.id} 沒有帶過去：那幾句正式的字幕裡沒有了`, `原本：${d.was}`));
  for (const d of c.changed) { const [a, b] = diffText(d.was, d.now); log(warn(`${d.id} 的字和做動畫那時不一樣`, `原本：${a}｜現在：${b}`)); }
  for (const n of c.notes) log(warn(n));
  if (dryRun) { log('--dry-run：只印不寫'); return 0; }
  const H = path.join(D, 'work', 'hyperframes'), R = path.join(project, 'work', 'hyperframes');
  for (const s of designs) {
    const f = designFileOf(s), dst = path.join(R, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    writeAtomic(dst, remapCustomRefs(readOpt(path.join(H, f)), c.mapper, s.id));
    const m = path.join(D, 'work', 'designs', `${s.id}.md`);
    if (fs.existsSync(m)) { fs.mkdirSync(path.join(project, 'work', 'designs'), { recursive: true }); writeAtomic(path.join(project, 'work', 'designs', `${s.id}.md`), remapBeatTable(readOpt(m), c.mapper, s.id)); }
  }
  for (const d of ['assets', 'illus-local', 'compositions/components']) cloneDir(path.join(H, d), path.join(R, d), (a) => /(^|\/)assets\/(media|sfx|music|images)$/.test(a.split(path.sep).join('/')) || (d === 'assets' && path.dirname(a) === path.join(H, 'assets') && fs.statSync(a).isFile()));
  const vis = path.join(D, 'work', '分鏡素材', '視覺語言.md'), visTo = path.join(project, 'work', '分鏡素材', '視覺語言.md');
  if (fs.existsSync(vis) && !fs.existsSync(visTo)) { fs.mkdirSync(path.dirname(visTo), { recursive: true }); writeAtomic(visTo, renumber(readOpt(vis), c.mapper)); }
  const top = Object.fromEntries(Object.entries(prePlan).filter(([k]) => !['scenes', 'sections', 'version'].includes(k) && plan[k] === undefined));
  const out = { ...plan, ...top, ...(plan.sections || !c.sections ? {} : { sections: c.sections }), scenes: order([...(plan.scenes || []), ...add]) };
  fs.mkdirSync(R, { recursive: true });
  if (fs.existsSync(planOf(project))) fs.copyFileSync(planOf(project), `${planOf(project)}.bak-pre`);
  writeAtomic(planOf(project), `${JSON.stringify(out, null, 2)}\n`);
  const rep = reportOf(project);
  fs.mkdirSync(path.dirname(rep), { recursive: true });
  writeAtomic(rep, ['# 預製動畫套用紀錄', '', `帶過來 ${designs.length} 段：${designs.map((s) => s.id).join('、')}`, '', '## 字變了，要看畫面對不對', '', ...(c.changed.length ? c.changed.map((d) => { const [a, b] = diffText(d.was, d.now); return `- ${d.id}\n  - 原本：${a}\n  - 現在：${b}`; }) : ['（沒有）']), '', '## 沒帶過來', '', ...(c.lost.length || blank.length ? [...c.lost.map((d) => `- ${d.id}：${d.was}`), ...blank.map((b) => `- ${b}：空白畫布`)] : ['（沒有）']), '', '## 還要排的（講者、錄影）', '', ...todo.map((x) => `- ${x}`), ''].join('\n'));
  log(ok(`寫進 ${label}/work/hyperframes/plan.json（原本的備份成 plan.json.bak-pre）；細節 ${label}/work/reports/預製.md`));
  log(`還要排的 ${todo.length} 塊（講者、錄影）：`);
  for (const x of todo) log(`  ${x}`);
  for (const l of next('照平常的流程排其他段（講者、錄影）；這些段會留著，不用再寫草稿', cmdLine('status.mjs', ['--project', label]))) log(l);
  return 0;
}
// 分段表的起訖換到正式句號
function carryRefs(spans, mapper) {
  return spans.map((s) => ({ ...s, from: mapRefStr(`#${s.from}`, mapper, 'k').replace(/[+-][\d.]+$/, ''), to: mapRefStr(`#${s.to}e`, mapper, 'k').replace(/[+-][\d.]+$/, '') }));
}
