// 主合成 index.html／test.html（規格 §B.2、§B.6）與情境預覽頁 preview/NN-key.html（§F.3）
//
//   buildMain({ items, videoDur, captions, pip, sideShift, bg, test, footage, editFx, cues, outro, badges, canvas, speakerBox, ending }) → { html, skipped, duration }
//     canvas    lib/canvas.mjs 的版式設定（預設橫式；橫式輸出和沒有這個參數時逐位元組相同）。直式（009 FR-021–026）：
//               root／viewport／底片／字幕 host 1080×1920；window.__regions 注入具名區域；舞台縮放的幕（01、04 家族、全畫面情境動畫、
//               字卡動態）host 帶 stageTransform 的 CSS transform＋data-layout-allow-overflow，下面墊一層整張畫布的純色底（#bd-<id>，
//               同起迄、同進退場）；疊加情境與 overlay 情境動畫 host 1080×1920；講者面板 pip.box（上緣 6px 主色線）；角標左上；色帶掃過 1080 寬
//     items     resolvePlan().items（起點排序；已有 compId／file／start／end／fade 資訊；media 段由 lib/media.mjs 產生）
//     videoDur  完成影片長度（有 edit.cuts 時已扣掉剪掉的範圍）
//     footage／editFx  resolvePlan() 的同名欄位（沒有 edit 時是 null，輸出和舊版逐位元組相同）
//     captions  { compId, file }
//     pip       pipGeometry() 結果
//     test      { t0, len }：產生測試片段（root 長度＝len，底片 data-media-start＝t0，全部平移 −t0）
//     cues      完成影片秒數的字幕（resolvePlan().cuesOut）：有 custom 段時注入 window.__cues（specs/contracts/cues.md §2）
//     outro     { file, at, dur }：結尾配樂（build 用 renderBgmClip 做好的 wav；at 是完成影片秒數）
//     cover     lib/cover-open.mjs prepareOpenCover() 的結果：影片開頭的封面（hold／fade／lead 秒；items 等時間都已經往後 lead 秒）；cut 時不放
//     ending    lib/ending.mjs prepareEnding() 的結果：片尾卡接在 videoDur 之後（root 長度＝videoDur＋ending.dur；底片、字幕只到 videoDur）、訂閱動畫；cut 時不放
//     badges    resolvePlan().badges：常駐章節角標 [{ k, num, name, start, end, show: [[s, e]] }]（完成影片秒數；plan.json "chapterBadge": false 時是空陣列）
//               02 章節角標段（it.noHost）不放 host，只留音效
//   v2 轉場（specs/010-motion-v2/design-system.md §5、§7；用哪一種看 plan.mjs 的 it.txIn／it.txOut）：
//     wipe   色帶帶路擦開：主色帶 150、墨色細帶 48 由右往左 0.62s（expo.inOut），新的幕緊跟細帶右緣（host clip-path）；講者 0.75s 飛進子母畫面、0.62s 外框彈出
//     retract 色帶反向由左往右收 0.5s、子母畫面 0.3s 淡出（片尾 1 秒內結束的段不收：停在完成態、整個畫面 0.5s 漸暗、片尾前一格暗完：plan.mjs 的 tailFade）；swap 換卡不換景：舊的幕多留 0.3s 疊在新的幕上，只留內容區、向左擦掉（新卡由段內 P.wipe＋P.pop）
//     chapter 主色色塊從左下斜擦滿版 0.45s，章節幕晚 0.08s 跟上；band 疊加卡進場時講者不縮放（不做慢推）
//     rise   037 直式講者上浮（plan.mjs pipMotion：片段 exit＝'rise'）：上下分割結束、接著講者滿版 → 講者面板 0.75s 往上浮回原位（飛入的反向），
//            面板的裁切框同時往四周打開到整張畫面，落位那一格和底下的講者逐像素重合；資訊幕不收、不淡出（被面板蓋過去，段結束時直接拿掉）
//     主時間軸對 host 只動 opacity、clip-path（不動 x／y／scale：009 直式的舞台縮放寫在 host 的 CSS transform）；034 上推、畫面推近只動 CSS 變數 --ty／--pz（host 的 translate／scale 個別屬性）；常駐角標用 kit 的 P.wipe／P.pop／P.chars（同 02 模板）
//   withTheme(html, theme)：theme＝"dark" 時在第一個 <html 加 data-theme="dark"（主合成與 build 產生的每個子合成都套；亮色原樣回傳）
//   子母畫面片段的 enter（fly／fade／none）、exit（layer／fade／none）由 plan.mjs 的 pipMotion 決定；擦入擦出 wipeIn／wipeOut 是 host 的 clip-path
//   buildPreview({ scene, parts, D, sub, pipStyle, cues, wide }) → html（獨立頁，不是 HF 合成；cues＝[{ sound, at, volume? }] 畫面事件秒數，給父頁排音效；wide＝全寬版型示意）

import { swapScripts } from './swap-kit.mjs';
import { r3, FPS } from './time.mjs';
import { SCOPE_P } from './assemble.mjs';
import { mediaParts, EXIT } from './media.mjs';
import { CANVAS, stageTransform, regionsScript } from './canvas.mjs';
import { fxStage } from './speaker-side.mjs';
import { endingParts } from './ending.mjs';
import { openCoverParts } from './cover-open.mjs';
import { captionFontFace } from './caption-style.mjs';

const FADE = 0.5;
const PUSH = 0.7;
const PIP_FADE = 0.4;      // 子母畫面原地淡入
const WIPE = 0.45;         // 旁白段擦入擦出
export const V2TX = {
  wipe: 0.62, bandA: 150, bandB: 48,   // 色帶擦開（expo.inOut）
  retract: 0.5, pipOut: 0.3,           // 色帶收回、子母畫面淡出
  swapOut: 0.3,                        // 換卡不換景：舊卡擦掉（power2.in）
  chapter: 0.45,     // 章節幕斜擦（不加色塊：換背景會衝突）
  fly: 0.75, land: 0.62, pop: 0.35,    // 子母畫面飛入（power3.inOut）、外框淡入
  rise: 0.75, riseLine: 0.2,           // 037 直式講者上浮（power3.inOut，飛入的反向）、面板上緣主色線淡出
  pipSlide: 0.6,                       // 全畫面段和錄影段相接：小視窗滑進／滑出錄影（power3.inOut）
  push: 0.87,                          // 034 上推：新的一頁連底色從下緣推上來（expo.out：0.4 秒到 95%，「哐」一聲落位）
  dive: 1.33,                          // 036 穿窗：窗從前一段的元素長成全畫面（power3.inOut：先慢後快再慢，短於 1 秒看不出鑽進去）
};
// 036 穿窗：新的一段從 0.42 倍長到 1（和窗同一個進度），舊的一段朝窗放大到 2.4 倍（鏡頭鑽進去）；窗框一圈主色＋落影（兩幕同底色時看得出是窗）
const DIVE = { from: 0.42, zoom: 2.4, ease: 'power3.inOut', ring: 'box-shadow: 0 0 0 3px var(--brand), 0 18px 60px color-mix(in srgb, var(--sc-fs-ink) 28%, transparent)' };
// 034 上推、畫面推近寫在 host 的 CSS 個別屬性 translate／scale（變數 --ty、--pz），不碰 host 的 transform（直式的舞台縮放）
const PUSH_SHADOW = 'box-shadow: 0 -12px 56px color-mix(in srgb, var(--sc-fs-ink) 22%, transparent)';
const PUNCH_ORIGIN = '960px 470px';   // 畫面推近找不到目標時的中心：全寬內容區（y 40–900）的中心
// 畫面推近推向「講到的那個元素」（作者 2026-11-14 驗收單 punchAim=target）：那一段的時間軸裡，詞開口前 2.5 秒到後 0.25 秒內
//   最後開始的 tween（不算 0.01 秒以下的 set、淡出到 0 的、蓋住大半個畫面的容器），它的元素（多個元素取聯集）中心就是推近的中心。
//   位置用 offsetLeft／offsetTop 一路加到最外層（不受元素自己的 transform 影響）→ 哪一格先算都一樣；找不到用 PUNCH_ORIGIN。
//   在推近那一格第一次被畫到時才量（tl.set 的函式值），子合成那時已經掛好。
export const PUNCH_AIM_JS = `  function punchAim(id, t) {
    var host = document.getElementById('el-' + id), sub = host && window.__timelines[host.getAttribute('data-composition-id')];
    if (!sub || !sub.getChildren) return '${PUNCH_ORIGIN}';
    // 跳到這一格時播放器可能還沒把這一段顯示出來（display: none 量不到大小）：量的時候先打開，量完還原
    var shown = host.style.display, hidden = getComputedStyle(host).display === 'none';
    if (hidden) host.style.display = 'block';
    try { return aimAt(host, sub, t); } finally { if (hidden) host.style.display = shown; }
  }
  function aimAt(host, sub, t) {
    var best = aimBox(host, sub, t, 2.5);
    if (!best) return '${PUNCH_ORIGIN}';
    var cx = Math.max(0, Math.min(1920, (best[0] + best[2]) / 2)), cy = Math.max(0, Math.min(1080, (best[1] + best[3]) / 2));
    return Math.round(cx) + 'px ' + Math.round(cy) + 'px';
  }
  // 036 穿窗的窗：前一段結尾前 4 秒內最後開始動的元素（同上的規則）；同一段只量一次（亂序跳格也一樣）
  var diveMemo = {};
  function diveAt(id, t) {
    if (diveMemo[id]) return diveMemo[id];
    var host = document.getElementById('el-' + id), sub = host && window.__timelines[host.getAttribute('data-composition-id')], b = null;
    if (sub && sub.getChildren) {
      var shown = host.style.display, hidden = getComputedStyle(host).display === 'none';
      if (hidden) host.style.display = 'block';
      try { b = aimBox(host, sub, t, 4); } finally { if (hidden) host.style.display = shown; }
    }
    var x = b ? Math.max(0, Math.min(1920, (b[0] + b[2]) / 2)) : 960, y = b ? Math.max(0, Math.min(1080, (b[1] + b[3]) / 2)) : 470;
    var r0 = b ? Math.max(48, Math.min(360, Math.sqrt(Math.pow(b[2] - b[0], 2) + Math.pow(b[3] - b[1], 2)) / 2)) : 120;
    var far = Math.max(Math.hypot(x, y), Math.hypot(1920 - x, y), Math.hypot(x, 1080 - y), Math.hypot(1920 - x, 1080 - y));
    return (diveMemo[id] = { x: Math.round(x) + 'px', y: Math.round(y) + 'px', r0: Math.round(r0) + 'px', r1: Math.ceil(far + 16) + 'px' });
  }
  function aimBox(host, sub, t, back) {
    var abs = function (n) { var x = 0, y = 0; while (n) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; } return [x, y]; };
    var h0 = abs(host), best = null, bt = -1e9;
    sub.getChildren(true, true, false).forEach(function (tw) {
      if (tw.duration() < 0.01 || (!tw.vars.runBackwards && (tw.vars.opacity === 0 || tw.vars.autoAlpha === 0))) return;   // from() 的 vars 是起始值，不算淡出
      var s = tw.startTime(), p = tw.parent;
      while (p && p !== sub) { s = p.startTime() + s / (p.timeScale() || 1); p = p.parent; }
      if (s > t + 0.25 || s < t - back || s < bt) return;
      var u = null;
      tw.targets().forEach(function (el) {
        while (el && el.nodeType === 1 && !(el instanceof HTMLElement)) el = el.parentNode;
        if (!el || el.nodeType !== 1 || el === host || !host.contains(el)) return;
        var w = el.offsetWidth, hh = el.offsetHeight;
        if (!w || !hh || w * hh > 0.45 * 1920 * 1080) return;
        var o = abs(el), x0 = o[0] - h0[0], y0 = o[1] - h0[1];
        u = u ? [Math.min(u[0], x0), Math.min(u[1], y0), Math.max(u[2], x0 + w), Math.max(u[3], y0 + hh)] : [x0, y0, x0 + w, y0 + hh];
      });
      if (u) { best = u; bt = s; }
    });
    return best;
  }
`;
const SWAP_KEEP = 'inset(96px 516px 136px 96px)', SWAP_GONE = 'inset(96px 1824px 136px 96px)';   // 換卡：只留內容區 x 96–1404、y 96–944（122：全螢幕的內容可以做到字幕上緣，留到 894 會先露出下一段最底下那幾 px），再往左擦掉
const TRI0 = 'polygon(0% 100%, 0% 100%, 0% 100%)', TRI1 = 'polygon(0% 100%, 0% -100%, 200% 100%)';   // 從左下角斜擦滿版
const CHX0 = 'polygon(0% 0%, 110.4% 0%, 110.4% 100%, 0% 100%)', CHX1 = 'polygon(0% 0%, 0% 0%, 0% 100%, 0% 100%)';   // 章節卡往左擦掉：右緣從 2120px（細帶右緣，同 EDGE）收到 0

// media 段的 pre-roll／post-roll（擦入擦出、章節墊底時底下的錄影提早或多播）與疊化：給 mediaParts 一份調過起迄的複本
function rolled(it, t0) {
  const pre = Math.min(it.preroll || 0, Math.max(0, it.start - t0)), post = it.postroll || 0;
  if (!pre && !post && !it.xfade) return it;
  const m = it.media;
  let pieces = m.pieces;
  if (m.kind === 'video' && pieces?.length) {
    pieces = pieces.map((p) => ({ ...p }));
    if (pre) { pieces[0].s = r3(pieces[0].s - pre); pieces[0].fms = r3(Math.max(0, pieces[0].fms - pre)); }
    if (post && !it.freezeTail) pieces[pieces.length - 1].e = r3(pieces[pieces.length - 1].e + post);   // 072 定格：錄影照原本播完，後面墊最後一格（mediaParts mft-）
  }
  return { ...it, start: r3(it.start - pre), end: r3(it.end + post), enterFx: it.xfade ? 'cut' : it.enterFx, media: { ...m, pieces } };
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attrJson = (o) => JSON.stringify(o).replace(/&/g, '&amp;').replace(/'/g, '&#39;');
const n3 = (x) => String(r3(x));
const indent = (s, n) => s.replace(/\s+$/, '').split('\n').map((l) => (l ? ' '.repeat(n) + l : l)).join('\n');

// illus.css／illus.js：011 的示意插圖元件（specs/contracts/illus.md）；主合成、--gallery 預覽頁、情境動畫預覽頁都載
export const KIT_LINKS = ['kit/fonts.css', 'kit/brand.css', 'kit/scene.css', 'kit/illus.css', 'kit/theme.css', 'kit/captions.css'];

// 背景圖：每種版面各一張（bg-fs.jpg 全畫面（插入素材是黑底，kit/media.css .mbg）、bg-side.jpg 側邊欄面板 960×1080、bg-ch.jpg 章節轉場），沒有的那張退回 bg.jpg
export const BG_FILES = { fs: "bg-fs.jpg", side: "bg-side.jpg", ch: "bg-ch.jpg" };
// 暗色主題（plan.json "theme": "dark"）：kit/scene.css 的 :root[data-theme="dark"] 換 token；已經寫了 data-theme 的不動
export function withTheme(html, theme) {
  return theme === 'dark' ? html.replace(/<html\b(?![^>]*\bdata-theme=)/, '<html data-theme="dark"') : html;
}
const WIDE_BG = '[data-wide] .sc-surface-fs { background-image: var(--sc-fs-pattern); }';
// 045 直式上緣的裝飾：全畫面的幕縮放後，上半面板頂端（平台介面區 y 0–240）只剩墊底的純色，看起來是一塊沒設計的留白。
//   幕的上面疊一層主色線條 #bdt-<id>（圓弧、點陣、視窗與手機的線稿，和橫式背景圖同一套語彙）：用遮罩畫，顏色是 var(--brand)，
//   換主色、換亮暗主題都跟著變；全部畫在 y 240 以內，不會壓到內容。章節轉場（主色底）和字卡動態的底不放。
const BD_TOP_SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='1080' height='300' viewBox='0 0 1080 300' fill='none' stroke='black' stroke-width='3' stroke-linecap='round'>"
  + "<circle cx='0' cy='0' r='118' fill='black' fill-opacity='.13' stroke='none'/><path d='M196 0A196 196 0 0 1 0 196' stroke-opacity='.8'/><circle cx='139' cy='139' r='9' fill='black' stroke='none'/>"
  + "<rect x='232' y='44' width='16' height='16' rx='3' fill='black' stroke='none'/><rect x='258' y='70' width='11' height='11' rx='2' fill='black' fill-opacity='.45' stroke='none'/>"
  + "<g stroke-opacity='.8'><rect x='318' y='52' width='188' height='118' rx='12'/><path d='M318 82H506'/><path d='M340 108H452M340 130H420' stroke-opacity='.55'/></g>"
  + "<circle cx='337' cy='67' r='4.5' fill='black' stroke='none'/><circle cx='352' cy='67' r='4.5' fill='black' fill-opacity='.5' stroke='none'/><circle cx='367' cy='67' r='4.5' fill='black' fill-opacity='.3' stroke='none'/>"
  + "<g stroke-opacity='.8'><rect x='606' y='62' width='66' height='116' rx='13'/><path d='M628 166H650'/></g><circle cx='639' cy='78' r='4' fill='black' stroke='none'/>"
  + "<rect x='708' y='150' width='13' height='13' rx='2.5' fill='black' fill-opacity='.5' stroke='none'/><rect x='730' y='128' width='9' height='9' rx='2' fill='black' fill-opacity='.3' stroke='none'/>"
  + `<g fill='black' fill-opacity='.7' stroke='none'>${[0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4, 5].map((c) => `<circle cx='${776 + c * 22}' cy='${58 + r * 22}' r='3.5'/>`).join('')).join('')}</g>`
  + "<circle cx='1080' cy='0' r='104' fill='black' fill-opacity='.13' stroke='none'/><path d='M902 0A178 178 0 0 0 1080 178' stroke-opacity='.8'/><circle cx='954' cy='126' r='8' fill='black' stroke='none'/></svg>";
export const BD_TOP_CSS = `.bd-top { position: absolute; left: 0; top: 0; width: 1080px; height: 300px; background: var(--brand); -webkit-mask: url("data:image/svg+xml,${BD_TOP_SVG}") no-repeat 0 0 / 1080px 300px; mask: url("data:image/svg+xml,${BD_TOP_SVG}") no-repeat 0 0 / 1080px 300px; pointer-events: none; }`;
// portrait（直式）：全畫面的幕是整張 1920×1080 縮小放進上半面板，背景圖頂端的裝飾線會變成橫在面板上的一條線、和上下墊的純色底接不起來
//   → 直式的全畫面只用底色（和墊底 #bd-<id> 同一個 --sc-fs-bg），不放背景圖
export function bgCss(prefix, bg = { fs: "bg.jpg", side: "bg.jpg", ch: "bg.jpg" }, { portrait = false } = {}) {
  const out = [];
  if (bg.fs && portrait) out.push('.sc-surface-fs { background-image: none; }');
  else if (bg.fs) out.push(`.sc-surface-fs { background-image: url("${prefix}${bg.fs}"); background-size: cover; background-position: center; }`);
  // 全寬段（沒有講者）的內容用滿整個畫面，背景圖右上的裝飾會和內容打架：只留底色
  if (bg.fs && !portrait) out.push(WIDE_BG);
  if (bg.ch) out.push(`.sc-surface-ch { background-image: url("${prefix}${bg.ch}"); background-size: cover; background-position: center; }`);
  if (bg.side) out.push(bg.side === "bg.jpg"
    ? `.sc-surface-side { background-image: url("${prefix}bg.jpg"); background-size: 1920px auto; background-position: 0 50%; }`
    : `.sc-surface-side { background-image: url("${prefix}${bg.side}"); background-size: cover; background-position: center; }`);
  return out.join("\n");
}

// 常駐章節角標的動態：進場（章節起點）同 02 模板（由右擦開＋號碼彈出＋章名逐字，kit 的 P.*）；版面切到子母畫面／全幕時淡出 0.3 秒、回來淡入 0.3 秒；章節結束前 0.3 秒向右擦掉
const BADGE_FADE = 0.3, BADGE_Z = 25, SECTION_Z = 55, SECTION_SWAP = 0.25, SECTION_MOVE = 0.35;   // SECTION_MOVE：錄影段滑到錄影畫面右上角；SECTION_Z 同 plan.mjs 的 SECTION.z（小節角標要蓋過全幕情境）
// 角標不是 clip（HF lint：有子元素的 clip 要做成子合成），露出與否全由 GSAP 的 opacity 決定：時間 0 先設好、章節前是 0
function badgeParts(b, { t0, DUR, C = CANVAS.landscape, hold = false }) {
  const id = `chb-${b.k}`;
  const s = r3(b.start - t0), e = r3(Math.min(b.end - t0, DUR));
  if (e <= 0 || s >= DUR) return null;
  const st = Math.max(0, s);
  const ev = [];
  // 第一次露出（章節起點，或章節開頭被全畫面蓋住時第一次回到講者）做完整進場；之後版面切回來只淡入
  for (const [i, [a, z]] of b.show.entries()) {
    ev.push(i === 0 ? { at: a, kind: 'enter' } : { at: a, kind: 'in' });
    if (hold && Math.abs(z - b.end) < 1e-6) continue;   // 118 到片尾的角標不擦掉，跟著整個畫面漸暗（以前正好停在擦到一半）
    ev.push(Math.abs(z - b.end) < 1e-6 ? { at: r3(Math.max(a, z - BADGE_FADE)), kind: 'last' } : { at: z, kind: 'out' });
  }
  // 小節角標（plan.json sections）：一章一個外框（露出／隱藏、章節進退場照下面），裡面每個小節一顆「章號＋小節名」膠囊，寬度跟著自己的字；
  // 講到下一節時舊的擦掉（0.25 秒）、新的擦開（0.35 秒）。整段都在角標露出前（或測試片段起點前）就結束的小節不放（沒擦開過會整顆露著）
  const dir = C.format === 'portrait' ? 'left' : 'right', shown0 = b.show[0][0];
  const caps = b.subs ? (!b.subs.length || b.subs[0].at > b.start + 1e-6 ? [{ at: b.start, name: b.name }] : []).concat(b.subs)
    .map((x, k, a) => ({ ...x, end: a[k + 1]?.at ?? b.end }))
    .filter((x) => x.end > shown0 + 1e-6 && x.end - t0 > 1e-6)
    .map((x, k) => ({ ...x, cid: `${id}-n${k + 1}` })) : null;
  const capAt = (t) => caps.find((x) => t >= x.at - 1e-6 && t < x.end - 1e-6) || caps[caps.length - 1];
  const tl = [];
  const live = ev.filter((x) => x.at - t0 >= st - 1e-6 && x.at - t0 < DUR);
  const first = live[0], lastEv = live.find((x) => x.kind === 'last');
  const shownAt = (t) => b.show.some(([a, z]) => t >= a - 1e-6 && t < z - 1e-6);
  const init = st > 1e-6 ? 0 : first && Math.abs(first.at - t0) < 1e-6 ? (['out', 'last'].includes(first.kind) ? 1 : 0) : shownAt(t0) ? 1 : 0;
  tl.push(`tl.set('#${id}', { opacity: ${init} }, 0);`);
  for (const x of live) {
    const at = n3(x.at - t0);
    // 進場同 02 模板（design-system §5「任何 → 章節角標」）：由右擦開 0.35 → 0.12 號碼彈出 → 0.2 章名逐字；章節結束向右擦掉
    if (x.kind === 'enter' && b.subs) tl.push(`tl.set('#${id}', { opacity: 1 }, ${at});`);   // 膠囊的擦開在下面（小節各一顆）
    else if (x.kind === 'enter') tl.push(`tl.set('#${id}', { opacity: 1 }, ${at});`, `P.wipe('#${id}', ${at}, { dir: 'right', dur: 0.35 });`, `P.pop('#${id} .sc-chtag__num', ${n3(x.at - t0 + 0.12)}, { from: 0.4, dy: 0 });`, `P.chars('#${id} .sc-chtag__name', ${n3(x.at - t0 + 0.2)});`);
    else if (x.kind === 'last' && caps) continue;   // 章節結束：擦掉當下那顆膠囊（下面，要排在它的擦開之後：同一元素第一個 clipPath 補間會先套用初始狀態）
    else if (x.kind === 'last') tl.push(`P.wipeOut('#${id}', ${at}, { dir: 'right' });`);
    else if (x.kind === 'in') tl.push(`tl.fromTo('#${id}', { opacity: 0 }, { opacity: 1, duration: ${BADGE_FADE}, ease: 'sine.out', immediateRender: false }, ${at});`);
    else tl.push(`tl.fromTo('#${id}', { opacity: 1 }, { opacity: 0, duration: ${BADGE_FADE}, ease: 'sine.in', immediateRender: false }, ${at});`);
  }
  // 直式：左上（canvas.mjs 的 badge.rect；右上是平台按鈕列）
  const pos = C.format === 'portrait' ? `left:${C.badge.rect[0]}px;top:${C.badge.rect[1]}px` : 'right:96px;top:56px';
  if (caps) {
    for (const x of caps) {
      const inAt = r3(Math.max(x.at, shown0) - t0), enter = x.at <= shown0 + 1e-6;
      if (inAt >= 0 && inAt < DUR) {
        const at = enter ? inAt : r3(inAt + SECTION_SWAP);
        tl.push(`P.wipe('#${x.cid}', ${n3(at)}, { dir: '${dir}', dur: 0.35 });`);
        if (enter) tl.push(`P.pop('#${x.cid} .sc-sectag__num', ${n3(at + 0.12)}, { from: 0.4, dy: 0 });`);
      }
      const outAt = r3(x.end - t0);
      if (x.end < b.end - 1e-6 && x.end > shown0 + 1e-6 && outAt >= 0 && outAt < DUR) tl.push(`P.wipeOut('#${x.cid}', ${n3(outAt)}, { dir: '${dir}', dur: ${SECTION_SWAP} });`);
      if (lastEv && capAt(lastEv.at) === x) tl.push(`P.wipeOut('#${x.cid}', ${n3(lastEv.at - t0)}, { dir: '${dir}' });`);
    }
    // 橫式錄影段（plan.mjs badges[].spots）：外框滑到錄影畫面的右上角、段落結束滑回（相鄰兩段錄影直接滑到下一個位置）
    if (b.spots) {
      const pos = (t) => b.spots.find((p) => t >= p.a - 1e-6 && t < p.z - 1e-6) || { dx: 0, dy: 0 };
      const marks = [...new Set(b.spots.flatMap((p) => [p.a, p.z]))].sort((p, q) => p - q);
      const p0 = pos(t0);
      if (p0.dx || p0.dy) tl.push(`tl.set('#${id}', { x: ${p0.dx}, y: ${p0.dy} }, 0);`);
      for (const t of marks) {
        const at = r3(t - t0), f = pos(t - 1e-3), g = pos(t);
        if (at < 0 || at >= DUR || (f.dx === g.dx && f.dy === g.dy)) continue;
        tl.push(`tl.fromTo('#${id}', { x: ${f.dx}, y: ${f.dy} }, { x: ${g.dx}, y: ${g.dy}, duration: ${SECTION_MOVE}, ease: 'sine.inOut', immediateRender: false }, ${n3(at)});`);
      }
    }
    const html = `  <div id="${id}" class="sc-secwrap${dir === 'left' ? ' sc-secwrap--left' : ''}" data-chapter-badge="${n3(st)}–${n3(e)}" style="${pos};z-index:${SECTION_Z};opacity:0">
${caps.map((x) => `    <div id="${x.cid}" class="sc-sectag"><span class="sc-sectag__num">${esc(b.num)}</span><span class="sc-sectag__name">${esc(x.name)}</span></div>`).join('\n')}
  </div>`;
    return { html, tl };
  }
  // 056 直式：章名 44 → 56（不縮放，畫面上就是 56；和號碼同大，帶高 112 不變）；橫式照舊
  const nameCss = C.format === 'portrait' ? ' style="font-size:56px;line-height:72px"' : '';
  const html = `  <div id="${id}" class="sc-chtag" data-chapter-badge="${n3(st)}–${n3(e)}" style="${pos};z-index:${BADGE_Z};opacity:0">
    <div class="sc-chtag__shell"><span class="sc-chtag__num">${esc(b.num)}</span></div>
    <div class="sc-chtag__band"><span class="sc-chtag__name"${nameCss}>${esc(b.name)}</span></div>
  </div>`;
  return { html, tl };
}

// 直式字卡動態的底色（fx/effects/fx-kit.js 的 --fx-bg；accent＝主色）
const FX_BG = { dark: '#232733', light: 'var(--fx-light-bg, #f3efe6)', accent: 'var(--brand)' };

// cut（剪映素材，capcut.mjs）：要和 test 一起給（時間窗）
//   { kind: 'seg', id, keepFootage }  只放這一段（含它的子母畫面與音效）；透明底、沒有字幕、角標、主軌聲音、剪輯台過黑／淡入淡出；
//                                      keepFootage＝側邊欄段（講者被推到右邊）連底片一起放（靜音），剪映疊上去才對得起來
//   { kind: 'main' }                  主軌：只有底片＋人聲＋剪輯台（跳接放大、過黑、淡入淡出、使用者自己加的音效）＋片尾配樂；沒有情境、字幕、角標、段落音效
export function buildMain({ panelSide = 'left', cardSide = 'left', speakerSide = null, items, videoDur, captions, pip, sideShift = 480, bg = false, test = null, footage = null, editFx = null, cues = null, outro = null, bed = null, badges = [], canvas = null, cut = null, moods = [], zooms = null, speakerBox = null, ending = null, cover = null, tail = null, userSfx = [], retakes = [], holds = [], swapKit = [] }) {
  const C = canvas || CANVAS.landscape, portrait = C.format === 'portrait', W = C.W, H = C.H;
  const segCut = cut?.kind === 'seg', mainCut = cut?.kind === 'main';
  // 027 講者位置：面板在右時底片往左移；容器帶 data-panel-side／data-card-side，kit/scene.css、scene-motion.js 照它鏡像（預設在左時不加屬性，輸出和以前一樣）
  const footX = !portrait && panelSide === 'right' ? -sideShift : sideShift;
  const sideAttr = (it) => (portrait ? '' : it.side && panelSide === 'right' ? ' data-panel-side="right"' : cardSide === 'right' && (it.lower || it.key === 'keywords') ? ' data-card-side="right"' : '');
  if (cut) {
    items = segCut ? items.filter((it) => it.id === cut.id) : [];
    badges = [];
    captions = null;
    if (segCut) { outro = null; bed = null; editFx = editFx && { ...editFx, punches: [], dips: [], fadeIn: 0, fadeOut: 0 }; zooms = null; }
    moods = [];
    if (segCut) userSfx = [];   // 自己加的音效（050）不屬於任何一段：跟著主軌走
    if (segCut) retakes = [];   // 疊上去的補錄是人聲：跟著主軌走
    ending = null;   // 剪映素材不放片尾模板（作者剪映的預設組合裡已經有）
    cover = null;    // 封面也不放（剪映有自己的「設定封面」）
    tail = null;     // 剪映素材也不做片尾停留（每段一支透明影片，沒有「整個畫面」）
  }
  const compName = segCut ? `capcut-${cut.id}` : mainCut ? 'capcut-main' : test ? 'test-clip' : 'main';
  const PB = C.pip.box;   // 子母畫面本體（橫式 1424,594、432×324）／講者面板（直式 0,900、1080×1020）
  const t0 = test ? test.t0 : 0;
  // 測試片段放在 compositions/test-clip.html（放在專案根目錄會被 lint 當成第二個 root：multiple_root_compositions，
  // 正式 render 還可能重複播音）。data-composition-src 以專案根目錄為準，其他相對路徑以檔案位置為準，所以 kit／assets 前面加 ../
  const base = test ? '../' : '';
  // root 不用 id="root"：字卡動態（fx-*.html）子合成的根就叫 #root，主合成寫 #root { background:#000 } 會套到它身上、把底片整個蓋黑
  const rootId = cut ? 'capcut-root' : test ? 'test-root' : 'main-root';
  // 片尾卡（033，lib/ending.mjs）接在影片後面：合成多 ending.dur 秒；底片、字幕照舊只到影片結束（FOOT）
  // 片尾停留（049，plan.mjs 的 tail＋build 做好的 tail.file）：講完再停 tail.hold 秒（底片、講者面板凍結在最後一格，最後一段動畫停在完成態）才漸暗 tail.fade 秒
  if (!tail?.file) tail = null;
  const END = r3(videoDur + (ending?.dur > 0 ? ending.dur : 0) + (tail ? tail.dur : 0));
  const DUR = test ? r3(Math.min(test.len, END - t0)) : END;
  const FOOT = r3(Math.min(DUR, videoDur - t0));
  const skipped = [];
  // 測試片段：只收起點落在 [t0, t0+len) 的段；起點在 t0 之前、還在播的段略過並回報
  const list = [];
  for (const it of items) {
    if (!test) { list.push({ ...it, s: it.start, e: it.end, fullEnd: true }); continue; }
    if (it.start >= t0 - 1e-6 && it.start < t0 + DUR) list.push({ ...it, s: r3(it.start - t0), e: r3(Math.min(it.end - t0, DUR)), fullEnd: it.end - t0 <= DUR + 1e-6 });
    else if (it.start < t0 && it.end > t0) skipped.push(it);
  }
  let track = 2;
  const hosts = [], pips = [], tl = [];
  const footTweens = [];
  let tailDark = null;   // 046 片尾漸暗：最後一段動畫（plan.mjs 的 tailFade）暗完的時間
  const hasMedia = list.some((it) => it.type === 'media');
  const hasLens = list.some((it) => it.type === 'media' && it.media.lenses?.length);
  // 子母畫面飛入的起點：容器（左上 1424,594、432×324）放大 K 倍、平移到 pipCrop 的位置 → 第一格和底下的講者逐像素重合（plan.md P-05）
  const crop = pip.crop || { x: PB[0], y: PB[1], w: PB[2] };
  const FLY = { x: r3(crop.x - PB[0]), y: r3(crop.y - PB[1]), k: r3(crop.w / PB[2]) };
  const bands = [];   // 色帶（z 35，在子母畫面 40、字幕 60 之下）
  const bandPair = (at, dir) => {
    const k = bands.length;
    const [a0, a1, b0, b1] = dir === 'in' ? [W, -(V2TX.bandA + V2TX.bandB), W + V2TX.bandA, -V2TX.bandB] : [-(V2TX.bandA + V2TX.bandB), W, -V2TX.bandB, W + V2TX.bandA];
    const dur = dir === 'in' ? V2TX.wipe : V2TX.retract;
    const hh = portrait ? `;height:${H}px` : '';   // .v2-tx 的 CSS 高 1080
    bands.push(`  <i id="tx${k}a" class="v2-tx v2-tx--a" style="left:0;transform:translateX(${a0}px)${hh}"></i>\n  <i id="tx${k}b" class="v2-tx v2-tx--b" style="left:0;transform:translateX(${b0}px)${hh}"></i>`);
    tl.push(`tl.fromTo('#tx${k}a', { x: ${a0} }, { x: ${a1}, duration: ${dur}, ease: 'expo.inOut' }, ${n3(at)});`);
    tl.push(`tl.fromTo('#tx${k}b', { x: ${b0} }, { x: ${b1}, duration: ${dur}, ease: 'expo.inOut' }, ${n3(at)});`);
  };
  // 換卡不換景（x04→x05→x06）：退場那 0.3 秒前一張要疊在後一張上面（只有 DOM 順序時後一張會蓋住前一張的退場）→ 到退場那一刻才墊高一層。
  // 108：以前整段都墊、一段比一段高，連續 11 段以上就蓋過講者小視窗（z 40），小視窗裡沒有人（ppa-01-1 3:14–3:39）
  const byId = new Map(list.map((x) => [x.id, x]));
  const swapZ = (it) => Math.max(it.z, byId.get(it.seamTo)?.z ?? 0) + 1;
  const EDGE = 110.4;   // 新畫面的左緣跟著細帶右緣：起點 2120px＝畫面寬的 110.4%（細帶 2070＋48，留 2px）
  // 直式：舞台縮放的幕（FR-022／023）；字卡動態 bg none 縮到下面一點、不墊底
  const stageOf = (it) => {
    // 027 橫式：透明的字卡動態縮小放到講者旁邊（或下方字卡的位置），不蓋到臉（lib/speaker-side.mjs 的 fxStage）；沒有講者框就不動
    if (!portrait) return it.type === 'fx' && !it.opaque && speakerBox ? fxStage(speakerBox, C, { side: speakerSide }) : null;
    if (it.type === 'media') return null;
    if (it.type === 'fx') return stageTransform('fx', C, { clear: !it.opaque });
    if (it.type === 'scene' && it.full) return stageTransform('full', C);   // 053 全幕版縮進上半（下面是講者）
    if (it.type === 'scene') return it.scene.portrait === 'stage' ? stageTransform(it.key === 'chapter' ? 'ch' : 'fs', C) : null;
    return it.type === 'custom' && it.opaque ? stageTransform('fs', C) : null;
  };
  // 全寬版型：橫式、不透明的全畫面段（04 家族、custom fullscreen）整段沒有子母畫面小視窗（只有聲音的區間）→ 主卡拉到 1680（kit/scene-motion.js widen）
  let aimJs = false;   // 有畫面推近、穿窗才在主時間軸的 script 放 punchAim／diveAt（PUNCH_AIM_JS）
  const screenZ = new Set((zooms?.list || []).filter((z) => z.screen).map((z) => z.screen));   // 034 畫面推近的段
  const wideOf = (it, pieces) => !portrait && it.opaque && !pieces.length && (it.type === 'custom' || (it.type === 'scene' && it.scene?.family === 'fullscreen'));
  for (const it of list) {
    if (it.noHost) continue;
    const d = r3(it.e - it.s);
    // 049：片尾的那一段跟著停留多留 tailExt 秒（停在完成態）
    const tailExt = tail && it.tailFade && it.fullEnd ? r3(Math.max(0, Math.min(tail.dur, DUR - it.e))) : 0;
    // 子母畫面：只有聲音的區間不放、接點（cut）切開；沒有這些時就是整段一支（和舊版相同）
    const pieces = [];
    if (it.pip) {
      for (const p of it.pipPieces || [{ s: it.start, e: it.end, ms: it.start }]) {
        const s = test ? r3(p.s - t0) : p.s;
        const e = test ? r3(Math.min(p.e - t0, DUR)) : p.e;
        if (s >= DUR - 1e-6 || e - s < 1e-3) continue;
        pieces.push({ s, d: r3(e - s), ms: p.ms, rate: p.rate || null, sfx: pieces.length ? `-${pieces.length + 1}` : '', enter: p.enter ?? 'fade', exit: p.exit ?? 'layer', exitDur: p.exitDur || 0, full: !test || p.e - t0 <= DUR + 1e-6, slideFrom: p.slideFrom || null });
      }
    }
    const ids = (p) => [`#pip-${it.id}${p.sfx}`, `#pipf-${it.id}${p.sfx}`];
    // 037 講者上浮：這一段的講者面板往上浮回滿版（直式；測試片段切到一半的不做）
    const isRise = (p) => portrait && p.exit === 'rise' && p.full;
    const rising = pieces.some(isRise);
    // 出場 layer 的片段跟幕一起淡出（三層一起，不做放大回原位）
    const layerPip = pieces.filter((p) => p.exit === 'layer').flatMap(ids);
    const st = stageOf(it), bd = st && (it.type !== 'fx' || it.opaque);
    // 045 直式上緣的裝飾（BD_TOP_CSS）：章節轉場（主色底）、字卡動態、穿窗的段不放
    const bdTop = bd && it.type !== 'fx' && it.key !== 'chapter' && it.txIn !== 'dive' && it.txOut !== 'dive';
    const sel = bd ? `#el-${it.id}, #bd-${it.id}${bdTop ? `, #bdt-${it.id}` : ''}` : `#el-${it.id}`;   // 不透明幕的進退場（直式連底、連上緣的裝飾一起）
    if (it.type === 'media') {
      const mp = mediaParts({ ...rolled(it, t0), pipIds: [], ...(rising ? { exitFx: 'cut' } : {}) }, { off: t0, lim: t0 + DUR, base, nextTrack: () => track++, mediaDb: editFx?.mediaDb ?? 0, edit: editFx, outDur: videoDur, ...(portrait ? { canvas: C } : {}) });
      hosts.push(mp.html);
      tl.push(...mp.tl);
      // 相鄰兩段 media：後一段疊化進來
      if (it.xfade) tl.push(`tl.fromTo('#el-${it.id}', { opacity: 0 }, { opacity: 1, duration: ${it.xfade}, ease: 'sine.inOut' }, ${n3(it.s)});`);
      if (layerPip.length && it.fullEnd && it.exitFx && it.exitFx !== 'cut') tl.push(`tl.fromTo('${layerPip.join(', ')}', { opacity: 1 }, { opacity: 0, duration: ${EXIT.fade}, ease: 'sine.in', immediateRender: false }, ${n3(it.e - EXIT.fade)});`);
    } else {
      const varAttr = it.type === 'fx' ? `\n       data-variable-values='${attrJson(it.vars)}'` : '';
      // 換卡不換景：舊的幕多留 0.3s、疊在新的幕上面（z＋連鎖深度）擦掉舊卡
      const swapOut = it.txOut === 'swap' && it.fullEnd ? r3(Math.min(V2TX.swapOut, DUR - it.e)) : 0;
      // 034 上推：被頂出去的那一頁多留 0.87s（和新的一頁一起往上走）
      const pushOut = it.txOut === 'push' && it.fullEnd ? r3(Math.min(V2TX.push, DUR - it.e)) : 0;
      const pushed = it.txIn === 'push' || pushOut > 0, punched = screenZ.has(it.id);
      // 036 穿窗：被鑽進去的那一頁多留 1.33 秒（朝窗放大、被窗蓋過去）；新的一頁裁成圓窗、從 0.42 倍長大
      const diveOut = it.txOut === 'dive' && it.fullEnd ? r3(Math.min(V2TX.dive, DUR - it.e)) : 0;
      const diveFrom = it.txIn === 'dive' ? byId.get(list.find((x) => x.seamTo === it.id)?.id) || null : null;
      const dv = '--dx, 960px) var(--dy, 470px';
      const diveCss = it.txIn === 'dive' ? `; clip-path: circle(calc(var(--dR, 0px) / var(--dk, 1)) at var(${dv})); scale: var(--dk, 1); transform-origin: var(${dv})`
        : diveOut > 0 && !punched ? `; scale: var(--dz, 1); transform-origin: var(${dv})` : '';
      const motionCss = `${pushed ? '; translate: 0 var(--ty, 0px)' : ''}${it.txIn === 'push' ? `; ${PUSH_SHADOW}` : ''}${punched ? `; scale: var(--pz, 1); --po: ${PUNCH_ORIGIN}; transform-origin: var(--po)` : ''}${diveCss}`;
      // 直式：舞台縮放的幕下面墊整張畫布的純色底（縮放後露出的頂端；spike D-1：同一張背景圖兩種比例會出現兩次裝飾線，所以不用圖）
      if (bd) hosts.push(`  <div id="bd-${it.id}" class="clip" data-start="${n3(it.s)}" data-duration="${n3(d + pushOut + tailExt)}" data-track-index="${track++}" style="position:absolute;left:0;top:0;width:${W}px;height:${H}px;background:${it.type === 'fx' ? FX_BG[it.bg] : it.key === 'chapter' ? 'var(--sc-ch-bg)' : 'var(--sc-fs-bg)'};z-index:${it.z - 1}${pushed ? '; translate: 0 var(--ty, 0px)' : ''}"></div>`);
      const [hw, hh] = portrait && !st ? [W, H] : [1920, 1080];
      hosts.push(`  <div id="el-${it.id}" data-composition-id="${it.compId}" data-composition-src="${it.file}"${varAttr}
       data-start="${n3(it.s)}" data-duration="${n3(d + swapOut + pushOut + diveOut + tailExt)}" data-track-index="${track++}" data-width="${hw}" data-height="${hh}"${it.prev ? ` data-prev="${it.prev}"` : ''}${sideAttr(it)}${st ? ` ${st.attr}` : ''} style="z-index:${it.z}${st ? `; ${st.css}` : ''}${motionCss}"${wideOf(it, pieces) ? ' data-wide' : ''}></div>`);   // 沒有小視窗的全畫面段用全寬版型（kit widen）
      // 045：幕自己的底是不透明的，裝飾要疊在幕上面才看得到整條；只畫在平台介面區（y 0–240），內容不會排到那裡
      if (bdTop) hosts.push(`  <div id="bdt-${it.id}" class="clip bd-top" data-layout-ignore data-start="${n3(it.s)}" data-duration="${n3(d + pushOut + tailExt)}" data-track-index="${track++}" style="z-index:${it.z}${pushed ? '; translate: 0 var(--ty, 0px)' : ''}"></div>`);
      // 人物去背層（lib/matte.mjs）：這一段的講者（帶透明通道）疊在動畫上面，動畫就在講者後面；外層 div 不帶時間屬性（影片本身的 opacity 會被框架蓋掉）
      if (it.matte?.file) hosts.push(`  <div id="matte-${it.id}" data-layout-ignore style="position:absolute;left:0;top:0;width:${W}px;height:${H}px;z-index:${it.z + 1};pointer-events:none${it.matte.clip ? `;clip-path:${it.matte.clip}` : ''}">
    <video id="mattev-${it.id}" src="${base}${it.matte.file}" data-start="${n3(it.s)}" data-duration="${n3(d)}" data-media-start="${n3(Math.max(0, it.s + (test ? t0 : 0) - it.start))}" data-track-index="${track++}" muted playsinline style="position:absolute;left:0;top:0;width:${W}px;height:${H}px"></video>
  </div>`);
      if (it.txIn === 'dive') {
        // 窗的位置、大小：播放到這一格才量前一段（diveAt，PUNCH_AIM_JS）；窗框是另一層，墊在新的一頁下面
        const aId = diveFrom?.id, at = diveFrom ? n3(r3(diveFrom.e - diveFrom.s)) : '0', q = (k) => `() => diveAt('${aId}', ${at}).${k}`;
        hosts.push(`  <div id="dvr-${it.id}" class="clip" data-layout-ignore data-start="${n3(it.s)}" data-duration="${n3(V2TX.dive)}" data-track-index="${track++}" style="position:absolute;left:calc(var(--dx, 960px) - var(--dR, 0px));top:calc(var(--dy, 470px) - var(--dR, 0px));width:calc(2 * var(--dR, 0px));height:calc(2 * var(--dR, 0px));border-radius:50%;${DIVE.ring};z-index:${it.z};pointer-events:none"></div>`);
        const targets = [`#el-${it.id}`, `#dvr-${it.id}`, ...(diveFrom ? [`#el-${aId}`] : [])].join(', ');
        tl.push(`tl.set('${targets}', { '--dx': ${q('x')}, '--dy': ${q('y')} }, ${n3(it.s)});`);
        tl.push(`tl.fromTo('#el-${it.id}, #dvr-${it.id}', { '--dR': ${q('r0')}, '--dk': ${DIVE.from} }, { '--dR': ${q('r1')}, '--dk': 1, duration: ${V2TX.dive}, ease: '${DIVE.ease}', immediateRender: false }, ${n3(it.s)});`);
        aimJs = true;
      }
      if (diveOut > 0 && !punched) tl.push(`tl.fromTo('#el-${it.id}', { '--dz': 1 }, { '--dz': ${DIVE.zoom}, duration: ${diveOut}, ease: '${DIVE.ease}', immediateRender: false }, ${n3(it.e)});`);
      if (it.txIn === 'push') tl.push(`tl.fromTo('${sel}', { '--ty': '${H}px' }, { '--ty': '0px', duration: ${V2TX.push}, ease: 'expo.out', immediateRender: false }, ${n3(it.s)});`);
      if (pushOut > 0) tl.push(`tl.fromTo('${sel}', { '--ty': '0px' }, { '--ty': '-${H}px', duration: ${pushOut}, ease: 'expo.out', immediateRender: false }, ${n3(it.e)});`);
      if (swapOut > 0) {
        tl.push(`tl.set('#el-${it.id}', { zIndex: ${swapZ(it)} }, ${n3(it.e)});`);
        tl.push(`tl.fromTo('#el-${it.id}', { clipPath: 'inset(0px 0px 0px 0px)' }, { clipPath: '${SWAP_KEEP}', duration: 0.001, ease: 'none', immediateRender: false }, ${n3(it.e)});`);
        tl.push(`tl.fromTo('#el-${it.id}', { clipPath: '${SWAP_KEEP}' }, { clipPath: '${SWAP_GONE}', duration: ${swapOut}, ease: 'power2.in', immediateRender: false }, ${n3(it.e + 0.001)});`);
      }
    }
    // 錄影段的小視窗在錄影裡面（media.mjs pipShift）
    const [sdx, sdy] = (!portrait && it.media?.pipShift) || [0, 0], shifted = !!(sdx || sdy);
    for (const p of pieces) {
      const ps = pip.style, vTrack = track++;
      // 049：一路到片尾那一段結束的這一片 → 講者面板（小視窗）跟著停留，換成凍結在最後一格的那一小段
      const pTail = tailExt > 0 && Math.abs(p.s + p.d - it.e) < 0.02 ? tailExt : 0;
      // 直式的講者面板外框：上緣一條 6px 主色線（CSS，跟著 --brand；不用 png）
      const frame = portrait ? `<div id="pipf-${it.id}${p.sfx}" class="clip pip-frame" data-start="${n3(p.s)}" data-duration="${n3(p.d + pTail)}" data-track-index="${track++}"
       style="position:absolute;left:${PB[0]}px;top:${PB[1] - 3}px;width:${PB[2]}px;height:6px;background:var(--brand)"></div>`
        : `<img id="pipf-${it.id}${p.sfx}" class="clip pip-frame" src="${base}kit/pip-frame.png" alt=""
       data-start="${n3(p.s)}" data-duration="${n3(p.d + pTail)}" data-track-index="${track++}"${shifted ? ` data-layout-allow-overflow style="position:absolute;left:${sdx}px;top:${sdy}px"` : ''}>`;
      pips.push(`  <div class="pip${isRise(p) ? ' pip--rise' : ''}" id="pip-${it.id}${p.sfx}" data-layout-allow-overflow${shifted ? ` style="left:${PB[0] + sdx}px;top:${PB[1] + sdy}px"` : ''}>
    <video id="pipv-${it.id}${p.sfx}" src="${base}assets/rough.mp4" data-start="${n3(p.s)}" data-duration="${n3(p.d)}" data-media-start="${n3(p.ms)}"${p.rate ? ` data-playback-rate="${p.rate}"` : ''}
           data-track-index="${vTrack}" muted playsinline style="left:${ps.left}px;top:${ps.top}px;width:${ps.width}px;height:${ps.height}px"></video>${pTail ? `
    <video id="pipt-${it.id}${p.sfx}" src="${base}${tail.file}" data-start="${n3(p.s + p.d)}" data-duration="${n3(pTail)}"
           data-track-index="${track++}" muted playsinline style="left:${ps.left}px;top:${ps.top}px;width:${ps.width}px;height:${ps.height}px"></video>` : ''}${holds.map((x) => [x, Math.max(r3(x.s - t0), p.s), Math.min(r3(x.e - t0), p.s + p.d)]).filter(([, s, e]) => e - s > 1e-3).map(([x, s, e]) => `
    <img id="pipv-${it.id}${p.sfx}-${x.id}" class="clip" src="${base}${x.file}" alt="" data-start="${n3(s)}" data-duration="${n3(e - s)}" data-track-index="${track++}"
           style="position:absolute;left:${ps.left}px;top:${ps.top}px;width:${ps.width}px;height:${ps.height}px">`).join('')}
  </div>
  ${frame}`);
      const [P, F] = ids(p);
      if (p.enter === 'fly') {
        // 講者由原位飛進子母畫面（0.75s power3.inOut），0.62s 外框淡入（不縮放）
        const ff = { x: r3(FLY.x - sdx), y: r3(FLY.y - sdy), k: FLY.k };
        tl.push(`tl.fromTo('${P}', { x: ${ff.x}, y: ${ff.y}, scale: ${ff.k}, transformOrigin: '0 0' }, { x: 0, y: 0, scale: 1, duration: ${V2TX.fly}, ease: 'power3.inOut' }, ${n3(p.s)});`);
        tl.push(`tl.fromTo('${F}', { opacity: 0 }, { opacity: 1, duration: ${V2TX.pop}, ease: 'sine.out' }, ${n3(p.s + V2TX.land)});`);
      } else if (p.enter === 'fade') tl.push(`tl.fromTo('${P}, ${F}', { opacity: 0 }, { opacity: 1, duration: ${PIP_FADE}, ease: 'sine.out' }, ${n3(p.s)});`);
      if (p.slideFrom) tl.push(`tl.fromTo('${P}, ${F}', { x: ${r3(p.slideFrom[0] - sdx)}, y: ${r3(p.slideFrom[1] - sdy)} }, { x: 0, y: 0, duration: ${r3(Math.min(V2TX.pipSlide, p.d))}, ease: 'power3.inOut' }, ${n3(p.s)});`);
      if (isRise(p)) {
        // 面板連裡面的講者回到滿版的位置（飛入的反向）；裁切框從面板大小往四周打開到整支影片 → 上緣一路蓋過資訊幕
        const at = r3(Math.max(p.s, p.s + p.d - V2TX.rise));
        const open = `inset(${ps.top}px ${r3(PB[2] - ps.left - ps.width)}px ${r3(PB[3] - ps.top - ps.height)}px ${ps.left}px)`;
        tl.push(`tl.fromTo('${P}', { x: 0, y: 0, scale: 1, transformOrigin: '0 0', clipPath: 'inset(0px 0px 0px 0px)' }, { x: ${FLY.x}, y: ${FLY.y}, scale: ${FLY.k}, transformOrigin: '0 0', clipPath: '${open}', duration: ${V2TX.rise}, ease: 'power3.inOut', immediateRender: false }, ${n3(at)});`);
        tl.push(`tl.fromTo('${F}', { opacity: 1 }, { opacity: 0, duration: ${V2TX.riseLine}, ease: 'sine.in', immediateRender: false }, ${n3(at)});`);
      }
      if (p.exit === 'fade' && p.full) tl.push(`tl.fromTo('${P}, ${F}', { opacity: 1 }, { opacity: 0, duration: ${p.exitDur}, ease: 'sine.in', immediateRender: false }, ${n3(Math.max(p.s, p.s + p.d - p.exitDur))});`);
    }
    if (it.opaque && it.type !== 'media') {
      if (it.fadeIn && it.txIn === 'wipe') {
        tl.push(`tl.fromTo('${sel}', { clipPath: 'inset(0% 0% 0% ${EDGE}%)' }, { clipPath: 'inset(0% 0% 0% 0%)', duration: ${V2TX.wipe}, ease: 'expo.inOut' }, ${n3(it.s)});`);
        bandPair(it.s, 'in');
      } else if (it.fadeIn && it.txIn === 'chapter') {
        tl.push(`tl.fromTo('${sel}', { clipPath: '${TRI0}' }, { clipPath: '${TRI1}', duration: ${V2TX.chapter}, ease: 'expo.inOut' }, ${n3(it.s)});`);
      } else if (it.fadeIn) tl.push(`tl.fromTo('${sel}', { opacity: 0 }, { opacity: 1, duration: ${FADE}, ease: 'sine.out' }, ${n3(it.s)});`);
      if (it.txOut === 'chapter' && it.chExit != null) {
        // 章節卡出場（plan.mjs chExit）：自己往左擦掉、色帶帶路，露出底下的下一段——右緣跟著色帶，和下一段色帶擦入（txIn wipe）同一條曲線、同一個速度
        const at = r3(it.chExit - (test ? t0 : 0));
        if (at >= it.s && at < it.e) {
          tl.push(`tl.fromTo('${sel}', { clipPath: '${CHX0}' }, { clipPath: '${CHX1}', duration: ${V2TX.wipe}, ease: 'expo.inOut', immediateRender: false }, ${n3(at)});`);
          bandPair(at, 'in');
        }
      }
      if (it.fadeOut && it.fullEnd && it.txOut === 'retract') {
        const at = Math.max(it.s, it.e - V2TX.retract);
        tl.push(`tl.fromTo('${sel}', { clipPath: 'inset(0% 0% 0% 0%)' }, { clipPath: 'inset(0% 0% 0% ${EDGE}%)', duration: ${V2TX.retract}, ease: 'expo.inOut', immediateRender: false }, ${n3(at)});`);
        bandPair(at, 'out');
        if (layerPip.length) tl.push(`tl.fromTo('${layerPip.join(', ')}', { opacity: 1 }, { opacity: 0, duration: ${V2TX.pipOut}, ease: 'sine.in', immediateRender: false }, ${n3(at)});`);
      } else if (it.fadeOut && it.fullEnd && it.txOut !== 'rise') {
        // 片尾的段（plan.mjs 的 tailFade：原本是色帶收回）：幕和子母畫面停在完成態，整個畫面漸暗（下面的 #tail-dark），在片尾前一格暗完；
        // 剪映素材（每段一支透明影片）沒有「整個畫面」，照舊這一段自己淡出
        const end = it.tailFade ? Math.min(it.e, r3(videoDur - t0 - 1 / FPS)) : it.e;
        if (it.tailFade && !cut) tailDark = end;
        else tl.push(`tl.to('${[sel, ...layerPip].join(', ')}', { opacity: 0, duration: ${FADE}, ease: 'sine.in' }, ${n3(Math.max(it.s, end - FADE))});`);
      }
    }
    // 旁白段擦入擦出：host 的 clip-path（z 31，壓在錄影上面）
    if (it.wipeIn) tl.push(`tl.fromTo('#el-${it.id}', { clipPath: 'inset(0% 100% 0% 0%)' }, { clipPath: 'inset(0% 0% 0% 0%)', duration: ${WIPE}, ease: 'sine.out' }, ${n3(it.s)});`);
    if (it.wipeOut && it.fullEnd) tl.push(`tl.fromTo('#el-${it.id}', { clipPath: 'inset(0% 0% 0% 0%)' }, { clipPath: 'inset(0% 0% 0% 100%)', duration: ${WIPE}, ease: 'sine.in', immediateRender: false }, ${n3(Math.max(it.s, it.e - WIPE))});`);
    if (it.side && sideShift > 0) {
      footTweens.push({ at: it.s, kind: 'in' });
      if (it.exitFade && it.fullEnd) footTweens.push({ at: r3(it.e - PUSH), kind: 'out' });
      else if (it.footageReset != null && it.footageReset - t0 < DUR) footTweens.push({ at: r3(it.footageReset - t0), kind: 'reset' });
    }
  }
  // 常駐章節角標（z 25：在一般情境 20 之上、不透明幕 30 之下）
  const badgeEls = [];
  for (const b of badges) {
    // 章節擦過（plan.mjs 的 badge.sweep：由 02 起頭的章）：色帶擦開那一對色帶，只掃過、後面沒有新的幕，角標同時由右擦開
    if (b.sweep && b.start - t0 >= 0 && b.start - t0 < DUR) bandPair(r3(b.start - t0), 'in');
    const bp = badgeParts(b, { t0, DUR, C, hold: !!tail && Math.abs(b.end - videoDur) < 1e-3 });
    if (!bp) continue;
    badgeEls.push(bp.html);
    tl.push(...bp.tl);
  }
  // 側邊欄：底片層右移 sideShift，和面板 P.sideIn 同一條 9 點曲線、0.7 秒（§B.6）
  footTweens.sort((a, b) => a.at - b.at).forEach((f, i) => {
    const ir = i === 0 ? '' : ', immediateRender: false';
    if (f.kind === 'in') tl.push(`tl.fromTo('#footage', { x: 0 }, { x: ${footX}, duration: ${PUSH}, ease${ir} }, ${n3(f.at)});`);
    else if (f.kind === 'out') tl.push(`tl.fromTo('#footage', { x: ${footX} }, { x: 0, duration: ${PUSH}, ease${ir} }, ${n3(f.at)});`);
    else tl.push(`tl.set('#footage', { x: 0 }, ${n3(f.at)});`);
  });

  // 剪輯台（edit）：punch 放大跳接、dip 過黑、整支淡入淡出（畫面用 GSAP；聲音在 <video>／<audio> 的 data-fade-*）
  const overlays = [];
  let footCss = '';
  if (editFx) {
    if (editFx.punches.length) footCss = `    #footage { transform-origin: ${editFx.origin}; }\n`;
    for (const p of editFx.punches) {
      const a = r3(p.a - t0), b = r3(p.b - t0);
      if (b <= 0 || a >= DUR) continue;
      tl.push(`tl.set('#footage', { scale: ${editFx.scale} }, ${n3(Math.max(0, a))});`);
      if (b < DUR) tl.push(`tl.set('#footage', { scale: 1 }, ${n3(b)});`);
    }
    let dips = 0;
    for (const dp of editFx.dips) {
      const h = r3(dp.dur / 2), a = r3(dp.at - h - t0);
      if (a < 0 || a >= DUR) continue;
      tl.push(`tl.fromTo('#edit-dip', { opacity: 0 }, { opacity: 1, duration: ${h}, ease: 'sine.in', immediateRender: false }, ${n3(a)});`);
      tl.push(`tl.fromTo('#edit-dip', { opacity: 1 }, { opacity: 0, duration: ${h}, ease: 'sine.out', immediateRender: false }, ${n3(a + h)});`);
      dips++;
    }
    if (dips) overlays.push('  <div id="edit-dip"></div>');
    let fades = 0;
    const in0 = r3((editFx.start || 0) - t0), past = Math.max(0, -in0);   // 126 有片頭封面時從封面結束開始淡入
    if (editFx.fadeIn > 0 && past < editFx.fadeIn) {
      tl.push(`tl.fromTo('#edit-fade', { opacity: ${n3(1 - past / editFx.fadeIn)} }, { opacity: 0, duration: ${n3(editFx.fadeIn - past)}, ease: 'none' }, ${n3(Math.max(0, in0))});`);
      fades++;
    }
    if (editFx.fadeOut > 0) {
      const st = r3(videoDur - editFx.fadeOut - t0);
      if (st < DUR) {
        const from = st >= 0 ? 0 : r3(-st / editFx.fadeOut);
        tl.push(`tl.fromTo('#edit-fade', { opacity: ${from} }, { opacity: 1, duration: ${n3(editFx.fadeOut + Math.min(0, st))}, ease: 'none'${fades ? ', immediateRender: false' : ''} }, ${n3(Math.max(0, st))});`);
        fades++;
      }
    }
    if (fades) overlays.push('  <div id="edit-fade"></div>');
  }
  // 046 片尾漸暗：整個畫面（連字幕）FADE 秒暗到全黑。剪輯台設了片尾淡出（#edit-fade）、後面接片尾卡（#end-card 自己先暗下來）就不另外做
  //   有片尾停留（049）時：講完先停 tail.hold 秒才開始暗，在整支的最後一格前暗完
  if (tail) tailDark = r3(END - t0 - 1 / FPS);   // 052 直式最後是講者全身：沒有 tailFade 的段也照樣定格後漸暗
  if (tailDark != null && tailDark > 0 && tailDark - FADE < DUR && !(editFx?.fadeOut > 0) && !(ending?.dur > 0)) {
    overlays.push('  <div id="tail-dark" data-layout-ignore style="position:absolute;inset:0;background:#000000;opacity:0;z-index:70;pointer-events:none"></div>');
    const tf = tail ? tail.fade : FADE;   // 052 片尾：畫面和聲音一起在 tail.fade 秒內淡出
    tl.push(`tl.fromTo('#tail-dark', { opacity: 0 }, { opacity: 1, duration: ${n3(Math.min(tf, tailDark))}, ease: '${tail ? 'none' : 'sine.in'}' }, ${n3(Math.max(0, tailDark - tf))});`);
  }
  // 情緒點的講者爆衝推近（plan.json moods[].zoom）：0.2 秒推到 1.25 倍，停到句尾直接切回（punch 放大中的回到 1.08）
  if (zooms?.list?.length) {
    let n = 0;
    for (const z of zooms.list) {
      const a = r3(z.a - t0), b = r3(z.b - t0);
      if (b <= 0 || a >= DUR) continue;
      // 034 畫面推近：推那一段的 host（--pz，字幕、角標在外面不動）；測試片段沒收那一段就不推
      if (z.screen) {
        const host = list.find((x) => x.id === z.screen);
        if (!host || a < 0) continue;
        const sel = `#el-${z.screen}`, back = r3(a + z.dur + z.hold);
        // 推近的中心：那一段在詞開口那一刻剛進場的元素（PUNCH_AIM_JS；第一次播到這一格才量，子合成那時已經掛好）
        tl.push(`tl.set('${sel}', { '--po': () => punchAim('${z.screen}', ${n3(r3((z.event ?? z.a) - t0 - host.s))}) }, ${n3(a)});`);
        aimJs = true;
        tl.push(`tl.fromTo('${sel}', { '--pz': 1 }, { '--pz': ${z.scale}, duration: ${n3(z.dur)}, ease: 'expo.out', immediateRender: false }, ${n3(a)});`);
        if (back < DUR) tl.push(`tl.fromTo('${sel}', { '--pz': ${z.scale} }, { '--pz': 1, duration: ${n3(z.out)}, ease: 'power3.inOut', immediateRender: false }, ${n3(back)});`);
        continue;
      }
      if (a >= 0) tl.push(`tl.fromTo('#footage', { scale: ${z.base} }, { scale: ${z.scale}, duration: ${n3(z.dur)}, ease: 'expo.out', immediateRender: false }, ${n3(a)});`);
      else tl.push(`tl.set('#footage', { scale: ${z.scale} }, 0);`);
      if (b < DUR) tl.push(`tl.set('#footage', { scale: ${z.base} }, ${n3(b)});`);
      // 去背層疊在講者原畫面上：要用同一個中心一起推，不然會看到兩個講者（minimax-ep1 s0102b）
      for (const m of list.filter((x) => x.matte?.file && x.s < b && x.e > Math.max(0, a))) {
        const sel = `#matte-${m.id}`, org = `transformOrigin: '${zooms.origin}'`;
        if (a >= 0) tl.push(`tl.fromTo('${sel}', { scale: ${z.base}, ${org} }, { scale: ${z.scale}, ${org}, duration: ${n3(z.dur)}, ease: 'expo.out', immediateRender: false }, ${n3(a)});`);
        else tl.push(`tl.set('${sel}', { scale: ${z.scale}, ${org} }, 0);`);
        if (b < DUR) tl.push(`tl.set('${sel}', { scale: ${z.base}, ${org} }, ${n3(b)});`);
      }
      n++;
    }
    if (n && !footCss) footCss = `    #footage { transform-origin: ${zooms.origin}; }\n`;
  }
  const needCss = hasMedia || overlays.length > 0;

  const sfx = [];
  // 只播一段：dur／from（等待快轉的秒針：從第 from 秒播 dur 秒，lib/plan.mjs waitSpans；065 剪輯台裁過前後的也是），裁過的那一端 fadeIn／fadeOut（plan.mjs trimCue）
  const clipAttrs = (c) => `${c.dur > 0 ? ` data-duration="${n3(c.dur)}"` : ''}${c.from > 0 ? ` data-media-start="${n3(c.from)}"` : ''}${c.fadeIn > 0 ? ` data-fade-in="${n3(c.fadeIn)}"` : ''}${c.fadeOut > 0 ? ` data-fade-out="${n3(c.fadeOut)}"` : ''}`;
  // 情緒點的音效（plan.json moods）：不屬於任何一段，id 用 sfx-mood<N>
  for (const m of moods) {
    const c = m.sfx;
    if (!c) continue;
    const at = r3((c.srcAt ?? c.at) - t0);
    if (at < 0 || at >= DUR) continue;
    sfx.push(`  <audio id="sfx-mood${m.i + 1}" src="${base}assets/sfx/${c.src ?? c.name}.wav" data-start="${n3(at)}"${clipAttrs(c)} data-track-index="${track++}" data-volume="${c.srcVolume ?? c.volume}"></audio>`);
  }
  // 使用者在剪輯台自己加的音效（plan.json edit.sfx，050）：不屬於任何一段，id 用 sfx-own<N>（N＝edit.sfx 的第幾個）
  for (const c of userSfx) {
    const at = r3(c.at - t0);
    if (at < 0 || at >= DUR) continue;
    sfx.push(`  <audio id="sfx-own${c.i + 1}" src="${base}assets/sfx/${c.name}.wav" data-start="${n3(at)}"${clipAttrs(c)} data-track-index="${track++}" data-volume="${c.volume}"></audio>`);
  }
  for (const it of items) {
    const cues = [[`sfx-${it.id}`, it.sfx], ...(it.sfxExtra || []).map((c, n) => [`sfx-${it.id}-e${n + 1}`, c])];
    for (const [id, c] of cues) {
      if (!c) continue;
      const at = r3((c.srcAt ?? c.at) - t0);   // src＝同類變體輪到的檔（lib/audio.mjs rotateSfx）
      if (at < 0 || at >= DUR) continue;
      sfx.push(`  <audio id="${id}" src="${base}assets/sfx/${c.src ?? c.name}.wav" data-start="${n3(at)}"${clipAttrs(c)} data-track-index="${track++}" data-volume="${c.srcVolume ?? c.volume}"></audio>`);
    }
  }
  // 疊上去的補錄（resolvePlan().retakes，file 換成 assets/retakes/ 裡對好音量的那一份）：原本那一句的底片不出聲（下面 footage.clips 的 mute），新錄音放在這裡
  for (const c of retakes) {
    const at = r3(c.at - t0);
    if (at >= DUR || at + c.len <= 0) continue;
    const ms = at < 0 ? r3(-at) : 0, st = Math.max(0, at), du = r3(Math.min(c.len - ms, DUR - st));
    if (du > 0) sfx.push(`  <audio id="retake-${c.id}" src="${base}${c.file}" data-start="${n3(st)}" data-duration="${n3(du)}"${ms ? ` data-media-start="${n3(ms)}"` : ''} data-track-index="${track++}" data-volume="${c.volume ?? 1}"></audio>`);
  }
  // 底樂（選用；整支片一條，--test 的片段從中間開始時用 data-media-start 接上）
  if (bed) {
    const at = r3(bed.at - t0);
    if (at < DUR) {
      const ms = at < 0 ? r3(-at) : 0, st = Math.max(0, at), du = r3(Math.min(bed.dur - ms, DUR - st));
      if (du > 0) sfx.push(`  <audio id="bgm-bed" src="${base}${bed.file}" data-start="${n3(st)}" data-duration="${n3(du)}"${ms ? ` data-media-start="${n3(ms)}"` : ''} data-track-index="${track++}" data-volume="1"></audio>`);
    }
  }
  // 結尾配樂（--test 的片段從中間開始時用 data-media-start 接上）
  if (outro) {
    const at = r3(outro.at - t0);
    if (at < DUR) {
      const ms = at < 0 ? r3(-at) : 0, st = Math.max(0, at), du = r3(Math.min(outro.dur - ms, DUR - st));
      if (du > 0) sfx.push(`  <audio id="bgm-outro" src="${base}${outro.file}" data-start="${n3(st)}" data-duration="${n3(du)}"${ms ? ` data-media-start="${n3(ms)}"` : ''} data-track-index="${track++}" data-volume="1"></audio>`);
    }
  }
  // 片尾模板（033）：訂閱動畫＋片尾卡（黑底蓋過字幕與剪輯台的淡出）
  const endP = endingParts(ending, { t0, DUR, videoDur, base, W, H, nextTrack: () => track++ });
  tl.push(...endP.tl);
  // 影片開頭的封面（125、126）：蓋在最上層，停 hold 秒、漸隱 fade 秒，之後才開始有聲音
  const openP = openCoverParts(cover, { t0, DUR, base, nextTrack: () => track++, under: !portrait && cover && list.some((it) => it.headStart && Math.abs(it.start - cover.lead) < 1e-3) ? 'sc-surface-fs' : null });
  tl.push(...openP.tl);
  // 情境動畫綁句：句子時間＋每個 custom 段的起點、段長、預先算好的 P.at 秒數（和 host data-start 同一基準）
  let cueScript = '';
  const customs = list.filter((it) => it.type === 'custom');
  if (customs.length && cues) {
    const obj = {
      v: 1,
      ...(speakerBox ? { speaker: [speakerBox[0], speakerBox[1], speakerBox[2] - speakerBox[0], speakerBox[3] - speakerBox[1]] } : {}),   // 講者框 [x, y, w, h]：疊在講者上的情境動畫用 P.region('speaker') 讀
      cues: Object.fromEntries(cues.map((c) => [String(c.n), [r3(c.start - t0), r3(c.end - t0)]])),
      segs: Object.fromEntries(customs.map((it) => [it.id, { comp: it.compId, start: r3(it.s), D: r3(it.end - it.start), ...(it.prev ? { prev: it.prev } : {}), refs: Object.fromEntries(Object.entries(it.cueRefs || {}).map(([k, v]) => [k, r3(v - t0)])) }])),
    };
    cueScript = `  <script>window.__cues = ${JSON.stringify(obj).replace(/</g, '\\u003c')};</script>\n`;
  }
  // 底片：沒有 edit 時整支一個 <video>；有 cuts／dip 時切成幾支（data-media-start 跳過剪掉的範圍）
  // 補錄的變速段（edit.stretch）：那一支寫 data-playback-rate（畫面照比例變速、不出聲，新錄音另外一條 <audio>）
  // 049 片尾停留：底片播完接凍結在最後一格的那一小段（同一層、同一套位置；沒有聲音）
  const tailAt = tail ? r3(videoDur - t0) : null;
  const tailVideo = tail && !segCut && tailAt < DUR ? `
    <video id="rough-tail" src="${base}${tail.file}" data-start="${n3(Math.max(0, tailAt))}" data-duration="${n3(r3(Math.min(tail.dur, DUR - Math.max(0, tailAt))))}" data-track-index="${track++}"${tail.live ? ` data-has-audio="true" data-fade-out="${n3(tail.fade)}"` : ' muted'} playsinline></video>` : '';   // 052：接原始錄影時帶聲音，聲音在 tail.fade 秒內淡出
  // 052 片尾停留：人聲最後 voiceFade 秒淡出（底片切在尾音還沒收完的地方，硬停像聲音被剪斷）
  const voiceEnd = tail?.voiceFade > 0 && t0 + FOOT >= videoDur - 1e-3;
  let footVideo;
  if (segCut && !cut.keepFootage) footVideo = '';
  else if (!footage) {
    footVideo = `    <video id="rough" src="${base}assets/rough.mp4" data-start="0" data-duration="${n3(FOOT)}"${test ? ` data-media-start="${n3(t0)}"` : ''}
           data-track-index="0" data-has-audio="true"${voiceEnd ? ` data-fade-out="${n3(tail.voiceFade)}"` : ''} playsinline></video>`;
  } else {
    const v = [];
    for (const c of footage.clips) {
      const s = Math.max(c.s, t0), e = Math.min(c.e, t0 + DUR);
      if (e - s < 1e-3) continue;
      const fi = Math.abs(s - c.s) < 1e-6 && c.fadeIn > 0 ? ` data-fade-in="${n3(c.fadeIn)}"` : '';
      const cFade = voiceEnd && Math.abs(c.e - videoDur) < 1e-3 ? Math.max(c.fadeOut, tail.voiceFade) : c.fadeOut;
      const fo = Math.abs(e - c.e) < 1e-6 && cFade > 0 ? ` data-fade-out="${n3(cFade)}"` : '';
      const vol = c.volume != null ? ` data-volume="${c.volume}"` : '';
      v.push(`    <video id="rough${v.length ? `-${v.length + 1}` : ''}" src="${base}assets/rough.mp4" data-start="${n3(s - t0)}" data-duration="${n3(e - s)}" data-media-start="${n3(c.ms + (s - c.s) * (c.rate || 1))}"${c.rate ? ` data-playback-rate="${c.rate}"` : ''}
           data-track-index="0"${c.mute ? ' muted' : ` data-has-audio="true"${vol}${fi}${fo}`} playsinline></video>`);
    }
    footVideo = v.join('\n');
  }
  // 107 換章前的定格：講完那一格蓋在底片上（同一層，跟著一起位移、縮放）
  if (!segCut) for (const x of holds) {
    const s = Math.max(x.s, t0), e = Math.min(x.e, t0 + DUR);
    if (e - s > 1e-3) footVideo += `\n    <img id="hold-${x.id}" class="clip" src="${base}${x.file}" alt="" data-start="${n3(s - t0)}" data-duration="${n3(e - s)}" data-track-index="${track++}">`;
  }
  // 側邊欄段的底片只是畫面：聲音留給主軌
  if (segCut && footVideo) footVideo = footVideo.replace(/ data-has-audio="true"/g, ' muted');
  const capTrack = captions ? track++ : null;
  const bgColor = segCut ? 'transparent' : '#000';
  // 035 字幕樣式：選了另外的字體（文楷、粉圓…）才在這裡宣告 @font-face（檔案 build 只複製選到的那一個進 kit/fonts/）
  const capFace = captions?.style ? captionFontFace(captions.style, `${base}kit/fonts/`, { bold: captions.marks?.length > 0 || captions.words?.length > 0 }) : '';
  const html = `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=${W}, height=${H}">
  <title>${segCut ? `剪映素材 ${cut.id}（${t0}s 起 ${DUR}s）` : mainCut ? '剪映主軌' : test ? `測試片段 ${t0}s 起 ${DUR}s` : '完成影片'}</title>
  <script src="${base}kit/gsap.min.js"></script>
  <script src="${base}kit/qsmemo.js"></script>
${KIT_LINKS.map((l) => `  <link rel="stylesheet" href="${base}${l}">`).join('\n')}${needCss ? `\n  <link rel="stylesheet" href="${base}kit/media.css">` : ''}
${cueScript}${portrait ? `  ${regionsScript(C)}\n` : ''}  <script src="${base}kit/scene-motion.js"></script>${swapScripts(base, swapKit)}
  <script src="${base}kit/illus.js"></script>
  <script src="${base}kit/scene-layout.js"></script>${hasLens ? `\n  <script src="${base}kit/media.js"></script>` : ''}
  <style>
    ${segCut ? 'html, ' : ''}body { margin: 0; background: ${bgColor}; }
    #${rootId} { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; background: ${bgColor}; }
    #footage { position: absolute; inset: 0; z-index: 0; }
${footCss}    #footage video${holds.length ? ', #footage img' : ''} { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; object-fit: cover; }
${portrait ? `    /* 講者面板 x 0–1080、y 900–1920（lib/canvas.mjs 的 pip.box，決定 1：分割線 y 900） */
    .pip { position: absolute; left: ${PB[0]}px; top: ${PB[1]}px; width: ${PB[2]}px; height: ${PB[3]}px; overflow: hidden; z-index: 40; }`
    : `    /* 子母畫面本體 x ${PB[0]}–${PB[0] + PB[2]}、y ${PB[1]}–${PB[1] + PB[3]}（${PB[2]}×${PB[3]}，4:3），和 lib/media.mjs 的 PIP_ZONE、pip-frame.png 同一組數字 */
    .pip { position: absolute; left: ${PB[0]}px; top: ${PB[1]}px; width: ${PB[2]}px; height: ${PB[3]}px; overflow: hidden; border-radius: 6px; z-index: 40; }`}
    .pip video { position: absolute; }
    /* 037 講者上浮：裁切改用 clip-path（上浮時往四周打開；overflow 打不開） */
    .pip--rise { overflow: visible; clip-path: inset(0px 0px 0px 0px); }
    .pip-frame { z-index: 41; }
${portrait ? `    ${BD_TOP_CSS}\n` : ''}${bg ? indent(bgCss(`${base}assets/`, bg, { portrait }), 4) + '\n' : ''}${endP.css}${capFace ? indent(capFace, 4) + '\n' : ''}  </style>
</head>
<body>
<!-- build.mjs 產生；要改請改 plan.json 再重跑 build（手改會被雜湊保護擋下）-->
<div id="${rootId}" data-composition-id="${compName}" data-start="0" data-duration="${n3(DUR)}" data-width="${W}" data-height="${H}" data-fps="30">

  <!-- L0 底片 -->
  <div id="footage">
${footVideo}${tailVideo}
  </div>

  <!-- L1／L2 情境與字卡動態（z-index：一般 20、不透明 30、透明字卡動態 50）-->
${hosts.join('\n')}

${bands.length ? `  <!-- v2 轉場色帶（色帶擦開／收回）-->\n${bands.join('\n')}\n\n` : ''}${badgeEls.length ? `  <!-- 章節角標（常駐；plan.json "chapterBadge": false 可關）-->\n  <div id="chb">\n${badgeEls.join('\n')}\n  </div>\n\n` : ''}  <!-- 子母畫面：靜音主軌複本＋外框 png -->
${pips.join('\n')}

${captions ? `  <!-- L3 字幕 -->
  <div id="el-captions" data-composition-id="${captions.compId}" data-composition-src="${captions.file}"
       data-track-kind="captions" data-start="0" data-duration="${n3(FOOT)}" data-track-index="${capTrack}"
       data-width="${W}" data-height="${H}" style="z-index:60"></div>
` : ''}${overlays.length ? `\n  <!-- 剪輯台：dip 過黑（字幕下面）、整支淡入淡出（連字幕一起）；片尾漸暗 -->\n${overlays.join('\n')}\n` : ''}${endP.html.length ? `\n  <!-- 片尾模板：訂閱動畫、片尾卡（shared/setting.json 的 ending；lib/ending.mjs）-->\n${endP.html.join('\n')}\n` : ''}${openP.html ? `\n  <!-- 影片開頭的封面（lib/cover-open.mjs）-->\n${openP.html}\n` : ''}
  <!-- L4 音效 -->
${sfx.join('\n')}
</div>
<script>
(function () {
  window.__timelines = window.__timelines || {};
  const tl = gsap.timeline({ paused: true });
  const ease = SceneMotion.pushEase;
${aimJs ? PUNCH_AIM_JS : ''}${badgeEls.length ? "  const P = SceneMotion(tl, document.getElementById('chb'));\n" : ''}${indent(tl.join('\n'), 2)}
  tl.set({}, {}, ${n3(DUR)});
  window.__timelines['${compName}'] = tl;
})();
</script>
</body>
</html>
`;
  return { html, skipped, duration: DUR };
}

// ---------- 預覽頁（--gallery）----------

export function buildPreview({ scene, parts, D, sub, pipStyle, cues = [], wide = false }) {
  const opaque = ['fullscreen', 'chapter'].includes(scene.family);
  const pip = scene.family === 'fullscreen' && !wide;   // wide：全寬版型示意（只有聲音的段：沒有講者小視窗、主卡 1680）
  const side = scene.key === 'side-panel';
  const tl = [];
  if (opaque) {
    tl.push(`tl.fromTo('#scene${pip ? ', #pip, #pipf' : ''}', { opacity: 0 }, { opacity: 1, duration: ${FADE}, ease: 'sine.out' }, 0);`);
    tl.push(`tl.to('#scene${pip ? ', #pip, #pipf' : ''}', { opacity: 0, duration: ${FADE}, ease: 'sine.in' }, ${n3(D - FADE)});`);
  }
  if (side) {
    tl.push(`tl.fromTo('#footage', { x: 0 }, { x: 480, duration: ${PUSH}, ease: SceneMotion.pushEase }, 0);`);
    tl.push(`tl.fromTo('#footage', { x: 480 }, { x: 0, duration: ${PUSH}, ease: SceneMotion.pushEase, immediateRender: false }, ${n3(D - PUSH)});`);
  }
  const st = pipStyle;
  const PB = CANVAS.landscape.pip.box;   // 子母畫面本體（032 C7：數字只在 lib/canvas.mjs）
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`${scene.num} ${scene.zh}${wide ? '（全寬）' : ''}｜預覽`)}</title>
<!-- build.mjs --gallery 產生：用 scene.json 的 sample 填模板，講者是 speaker.jpg；換主色或放 ../bg-fs.jpg、../bg-side.jpg、../bg-ch.jpg（或單一 ../bg.jpg）後重新整理就會更新 -->
${KIT_LINKS.map((l) => `<link rel="stylesheet" href="../${l}">`).join('\n')}
<script src="../kit/style-switch.js"></script>
<script src="../kit/gsap.min.js"></script>
<script src="../kit/scene-motion.js"></script>
<script src="../kit/illus.js"></script>
<script src="../kit/scene-layout.js"></script>
<style>
  html, body { margin: 0; height: 100%; background: #000; overflow: hidden; }
  #stage { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; overflow: hidden; background: #000; transform-origin: 0 0; }
  #footage { position: absolute; inset: 0; }
  #footage img { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; object-fit: cover; }
  .fill { position: absolute; inset: 0; }
  #scene { position: absolute; inset: 0; z-index: ${opaque ? 30 : 20}; }
  #pip { position: absolute; left: ${PB[0]}px; top: ${PB[1]}px; width: ${PB[2]}px; height: ${PB[3]}px; overflow: hidden; border-radius: 6px; z-index: 40; }
  #pip img { position: absolute; left: ${st.left}px; top: ${st.top}px; width: ${st.width}px; height: ${st.height}px; }
  #pipf { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; z-index: 41; }
  #cap { z-index: 60; }
  /* 背景圖：各版面先用自己的 ../bg-*.jpg，沒有就用 ../bg.jpg，都沒有只顯示底紋（不必重新產生預覽頁） */
  .sc-surface-fs { background-image: url("../bg-fs.jpg"), url("../bg.jpg"), var(--sc-fs-pattern); background-size: cover, cover, 1920px 1080px; background-position: center, center, 0 0; background-repeat: no-repeat; }
  ${WIDE_BG}
  .sc-surface-ch { background-image: url("../bg-ch.jpg"), url("../bg.jpg"), var(--sc-ch-pattern); background-size: cover, cover, 1920px 1080px; background-position: center, center, 0 0; background-repeat: no-repeat; }
  .sc-surface-side { background-image: url("../bg-side.jpg"), url("../bg.jpg"), var(--sc-side-pattern); background-size: cover, 1920px auto, 960px 1080px; background-position: center, 0 50%, 0 0; background-repeat: no-repeat; }
${indent(parts.style, 2)}
</style>
</head>
<body>
<div id="stage">
  <div id="footage"><img src="speaker.jpg" alt=""></div>
  <div id="scene"${wide ? ' data-wide' : ''}>
    <div id="${parts.compId}" class="fill">
${indent(parts.body, 6)}
    </div>
  </div>
${pip ? `  <div id="pip"><img src="speaker.jpg" alt=""></div>\n  <img id="pipf" src="../kit/pip-frame.png" alt="">\n` : ''}  <div class="cg" id="cap"><span>${esc(sub || '')}</span></div>
</div>
<script>
window.__PREVIEW = ${JSON.stringify({ key: scene.key, duration: r3(D), cues: [...cues].sort((a, b) => a.at - b.at) })};
</script>
<script>
(function () {
  var stage = document.getElementById('stage');
  function fit() { var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080); stage.style.transform = 'scale(' + s + ')'; }
  window.addEventListener('resize', fit); fit();
  var $q = function (s) { return typeof s === 'string' ? Array.prototype.slice.call(document.querySelectorAll(s)) : s; };
  var start = function () {
    const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.2 });
    var pv = window.__PREVIEW;
${parts.body.includes('data-illus') ? `    ILLUS.mount(document.getElementById('${parts.compId}'));\n` : ''}    const P = SceneMotion(tl, document.getElementById('${parts.compId}'));
${indent(SCOPE_P, 4)}
    const D = ${n3(D)};
${indent(parts.timeline, 4)}
${indent(tl.join('\n'), 4)}
    P.end(D);
    // 截圖用：網址加 ?t=秒數 就停在那一刻（例：03-side-panel.html?t=3）
    var t = Number(new URLSearchParams(location.search).get('t'));
    if (t > 0) tl.pause(t);
    // 重播協定：父頁（音效預覽）送 hf-preview-replay → 從頭播，並回 hf-preview-started
    window.addEventListener('message', function (e) {
      if (!e.data || e.data.type !== 'hf-preview-replay') return;
      tl.restart();
      (e.source || parent).postMessage({ type: 'hf-preview-started', key: pv.key }, '*');
    });
    parent.postMessage({ type: 'hf-preview-ready', key: pv.key, duration: pv.duration, cues: pv.cues }, '*');
  };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(start); else start();
})();
</script>
</body>
</html>
`;
}
