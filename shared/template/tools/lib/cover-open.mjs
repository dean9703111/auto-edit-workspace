// 影片開頭的封面（125、126）：0:00 先放封面圖 hold 秒，再漸隱 fade 秒露出講者，之後才開始有聲音（整條時間軸往後 hold＋fade 秒，lib/edit.mjs timeMap 的 lead）。
// 秒數、要不要漸隱在 plan.json 的 edit.cover（剪輯台時間軸最前面那一塊「封面」可以改）；沒寫＝停 2.5 秒、漸隱 0.3 秒。
// 一支影片只有一張生效：
//   1. projects/<專案>/assets/cover/ 裡的那張圖（自己放的，或在封面台上傳的：上傳就是放進這個資料夾）
//   2. 資料夾沒有圖：封面台選定的 output/cover/cover.jpg，而且勾了「放到影片開頭」（cover.json 的 open）。只按「選這張」是縮圖，不放進影片（作者 2027-01-01：「不然怕會搞錯」）
//   資料夾裡有兩張以上不猜用哪一張：build 停下來（✖），封面台也會說
//
//   openCover(project)                      → null（沒有封面）｜{ file, from: 'folder'|'studio' }｜{ problem }
//   openCoverKey(cover)                     → 這張圖的指紋（換了圖就不一樣；剪輯台拿它判斷預覽是不是舊的）
//   prepareOpenCover(cover, outDir, { W, H }) → 加上 out（相對 work/hyperframes/）、note（比例不合時的 ⚠）；同一張圖不重做
//   openCoverParts(cover, { t0, DUR, base, nextTrack, under }) → { html, tl }（main.mjs 主合成）；cover.hold／fade／lead＝resolvePlan().edit.cover、tm.lead；
//     under＝開場就是整張動畫時，封面底下先墊那一張的底色（class），漸隱時不會露出後面的講者
//   openCoverLine(cover, project, edit)     → 報告那一行
//   writeOpenInfo(outDir, cover)／readOpenInfo(outDir)  上一次 build 做進去的是哪一張（指紋；沒有＝null）
//   finalLead(project, outDir)              → output/final.mp4 前面有幾秒封面；不知道＝null
//   coverLead(project, plan)                → 片頭封面佔幾秒（沒有封面＝0）
//   putOpenCover(project, bytes, ext)       → 上傳：驗過是圖才換進資料夾，原本的移到 work/cover/replaced/
//   useStudioCover(project, on)             → 勾／取消「把選定的那張放到影片開頭」
//   dropOpenCover(project)                  → 影片開頭不放封面：資料夾的圖移到 work/cover/replaced/（不刪），選定的那張取消勾選（縮圖還在）
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { probeMedia, run } from './ff.mjs';
import { r3 } from './time.mjs';
import { coverDir, coverOut, readCover, writeCover } from './cover.mjs';
import { COVER, leadOf } from './edit.mjs';

export const COVER_DIR = 'assets/cover';
const Z = 90;   // 蓋過字幕（60）、淡入淡出（70）、片尾卡（80）
const EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const n3 = (x) => String(r3(x));
const posix = (p) => p.split(path.sep).join('/');
const folderOf = (project) => path.join(project, 'assets', 'cover');

// 資料夾裡看得到的檔（.DS_Store、Thumbs.db 這類系統檔不算）
function filesIn(project) {
  try { return fs.readdirSync(folderOf(project), { withFileTypes: true }).filter((d) => !d.isDirectory() && !/^\.|^(?:thumbs\.db|desktop\.ini)$/i.test(d.name)).map((d) => d.name).sort(); } catch { return []; }
}
const isImage = (name) => EXT.includes(path.extname(name).toLowerCase());

export function openCover(project) {
  const files = filesIn(project), images = files.filter(isImage);
  if (images.length > 1) return { problem: `${COVER_DIR}/ 有 ${images.length} 張圖（${images.join('、')}），影片開頭只能放一張 → 留要用的那一張，其他移到別的地方` };
  if (images.length) return { file: path.join(folderOf(project), images[0]), from: 'folder' };
  if (files.length) return { problem: `${COVER_DIR}/${files[0]} 不能當封面 → 換成 JPG、PNG 或 WebP，或把它移走` };
  const picked = path.join(coverOut(project), 'cover.jpg'), { pick, open } = readCover(project);
  return pick && open === true && fs.existsSync(picked) ? { file: picked, from: 'studio' } : null;
}

// 片頭封面佔幾秒（沒有封面＝0）：plan.json 的 edit.cover，沒寫用預設
export const coverLead = (project, plan) => (openCover(project)?.file ? leadOf({ cover: { hold: COVER.hold, fade: COVER.fade, ...plan?.edit?.cover } }) : 0);

export function openCoverKey(cover) {
  if (!cover?.file) return null;
  const st = fs.statSync(cover.file);
  return createHash('sha1').update(`${path.basename(cover.file)}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 10);
}

// 做成和畫布一樣大的 JPG：整張都放得進去，比例不合時空的地方用同一張放大模糊補滿（不裁掉封面上的字，也不留黑邊）
export function prepareOpenCover(cover, outDir, { W, H }) {
  if (!cover?.file) return cover;
  const { width, height } = probeMedia(cover.file);
  const out = path.join('assets', 'brand', `cover-${W}x${H}-${openCoverKey(cover)}.jpg`), dst = path.join(outDir, out);   // 結尾是內容雜湊：增量輸出認得，換封面只重畫開頭（incremental.mjs HASHED_NAME）
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.tmp.jpg`;
    const r = run('ffmpeg', ['-y', '-v', 'error', '-i', cover.file, '-filter_complex',
      `[0:v]format=rgba,split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=40[bg];[b]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuvj420p`,
      '-frames:v', '1', '-q:v', '2', tmp]);
    if (r.status !== 0) { fs.rmSync(tmp, { force: true }); throw new Error(`${path.basename(cover.file)} 讀不了：${String(r.stderr).trim().slice(-200)}`); }
    fs.renameSync(tmp, dst);
  }
  const off = Math.abs((width / height) / (W / H) - 1) > 0.02;
  return { ...cover, out: posix(out), note: off ? `影片開頭的封面是 ${width}×${height}，和影片（${W}×${H}）比例不一樣：整張都放進去，空的地方用同一張模糊補滿 → 要滿版就換一張 ${W}×${H} 的` : null };
}

export function openCoverParts(cover, { t0 = 0, DUR, base = '', nextTrack, under = null }) {
  const end = r3((cover?.lead ?? 0) - t0);
  if (!cover?.out || end <= 0) return { html: '', tl: [] };
  const fade = cover.fade > 0 ? cover.fade : 0, at = r3(end - fade), box = `class="clip" data-layout-ignore data-start="0" data-duration="${n3(Math.min(end, DUR))}"`;
  return {
    html: `${under && fade ? `  <div id="cover-under" ${box} data-track-index="${nextTrack()}" style="position:absolute;inset:0;z-index:${Z - 1};pointer-events:none"><div class="${under}" style="position:absolute;inset:0"></div></div>\n` : ''}  <div id="cover-open" ${box} data-track-index="${nextTrack()}" style="position:absolute;inset:0;z-index:${Z};pointer-events:none"><img src="${base}${cover.out}" alt="" style="position:absolute;inset:0;width:100%;height:100%"></div>`,
    tl: fade ? [`tl.fromTo('#cover-open', { opacity: ${at >= 0 ? 1 : n3(end / fade)} }, { opacity: 0, duration: ${n3(Math.min(fade, end))}, ease: 'sine.inOut' }, ${n3(Math.max(0, at))});`] : [],
  };
}

export const openCoverLine = (cover, project, edit) => (cover?.file && edit?.cover ? `影片開頭的封面：${posix(path.relative(project, cover.file))}（秒數、要不要漸隱：剪輯台時間軸最前面的「封面」，或 build.mjs --set edit.cover.hold=<秒>、edit.cover.fade=<秒，0＝不漸隱>）` : null);

const infoFile = (outDir) => path.join(outDir, '.cache', 'cover-open.json');
export function writeOpenInfo(outDir, cover) {
  const f = infoFile(outDir), key = openCoverKey(cover);
  if (!key) { fs.rmSync(f, { force: true }); return; }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const text = `${JSON.stringify({ v: 1, key, lead: cover.lead ?? 0 })}\n`;
  if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== text) fs.writeFileSync(f, text);   // 沒變就不寫：修改時間＝片頭封面最後一次改的時間（finalLead 用）
}
export function readOpenInfo(outDir) {
  try { return JSON.parse(fs.readFileSync(infoFile(outDir), 'utf8')).key ?? null; } catch { return null; }
}
// 上一次 build 做進完成影片預覽的封面幾秒（沒有封面＝0；126 以前做的＝null）
export function builtLead(outDir) {
  try { const { lead } = JSON.parse(fs.readFileSync(infoFile(outDir), 'utf8')); return typeof lead === 'number' ? lead : null; } catch { return 0; }
}
// output/final.mp4 前面有幾秒封面（126，補錄台拿完成影片當畫面時要加這幾秒）；這支是改片頭封面之前輸出的、或 126 以前做的＝null（不知道，不能用）
export function finalLead(project, outDir) {
  if (!openCover(project)?.file) return fs.existsSync(infoFile(outDir)) ? null : 0;
  try {
    const f = infoFile(outDir), { lead } = JSON.parse(fs.readFileSync(f, 'utf8'));
    return typeof lead === 'number' && fs.statSync(path.join(project, 'output', 'final.mp4')).mtimeMs > fs.statSync(f).mtimeMs ? lead : null;
  } catch { return null; }
}

// ---------- 換、拿掉（封面台）----------

// 換下來的圖移到 work/cover/replaced/（同名就加編號）：使用者的檔不刪
function setAside(project, file) {
  const dir = path.join(coverDir(project), 'replaced'), { name, ext } = path.parse(file);
  fs.mkdirSync(dir, { recursive: true });
  let dst = path.join(dir, name + ext);
  for (let i = 2; fs.existsSync(dst); i++) dst = path.join(dir, `${name}-${i}${ext}`);
  fs.copyFileSync(file, dst);
  fs.rmSync(file);
  return posix(path.relative(project, dst));
}

export function putOpenCover(project, bytes, ext) {
  const dir = folderOf(project), tmp = path.join(dir, `.upload.${ext}`);   // 點開頭：還沒驗過之前不算資料夾裡的圖
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, bytes);
  try {
    if (run('ffmpeg', ['-v', 'error', '-nostdin', '-i', tmp, '-frames:v', '1', '-f', 'null', '-']).status !== 0) throw new Error('這個檔讀不出圖片，請換一張 JPG、PNG 或 WebP。');
    for (const f of filesIn(project)) setAside(project, path.join(dir, f));
    fs.renameSync(tmp, path.join(dir, `cover.${ext}`));
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function useStudioCover(project, on) {
  const { open, ...rest } = readCover(project);
  if (on || open != null) writeCover(project, on ? { ...rest, open: true } : rest);
}

export function dropOpenCover(project) {
  useStudioCover(project, false);
  return filesIn(project).map((f) => setAside(project, path.join(folderOf(project), f)));
}
