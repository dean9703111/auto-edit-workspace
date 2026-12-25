// type: "media"：插入螢幕錄影或圖片（plan.json 的一段）
//
//   checkMediaSeg(seg, { projectDir, probe, err, warn }) → media 描述（src、種類、素材資訊、in／speed／fit／volume／enter／exit）或 null
//   validateMedia(it, { cues, tm, pipAt, icons, steps, canvas, badge, err, warn }) → { summary, json }（badge＝小節角標在畫面上的框 { box, side }，plan.json 有 sections 才傳）
//                                                          段落時間定案後：畫面位置、錄影片段（cut 會切開）、運鏡、紅框（含跟捲動）、放大鏡、
//                                                          說明卡 callouts、聚光燈 spot、STEP 步驟 steps（直式膠囊、066 橫式跟著操作的標籤）、箭頭 arrows（resolveMedia＝過渡期別名）
//                                                          內部（032 C10）：validateMedia 只算畫面幾何、組 mc，之後每一節是收 mc 的小函式（mediaPieces、mediaRetime、
//                                                          markRects、mediaLenses、placeCallouts、mediaArrows、placeStepTags、badgeCollisions、mediaReport…），照呼叫順序排在後面
//   newStepState()                                         STEP 編號狀態（整份 plan.json 一個）
//   mediaJobs(it)                                          build 要準備的素材檔（轉檔、複製、放大鏡逐格）
//   mediaParts(it, { off, lim, base, nextTrack, mediaDb, edit, outDur }) → { html, tl[] }（主合成用；off＝--test 起點）
//
//   pipShift(G)、pipRect(shift)                             橫式錄影段的子母畫面移進素材右下角（m.pipShift；m.frame.pip 跟著移）
//   mediaFrame(canvas, { panel })                          版式的畫面幾何（可見區、標註安全區、避讓區、STEP 位置、放大鏡範圍）；
//                                                          canvas＝lib/canvas.mjs 的 canvasOf(format)（不傳＝橫式，輸出和原本逐位元組相同）；
//                                                          直式 panel＝下半有講者面板（pipAt 在段內任一取樣點為真），沒有時用 containFull／coverFull
//
// 座標一律是素材本身的像素（media.mjs frame --grid 讀）；畫面上的位置由這裡換算。
// 錄影 <video> 放在主合成（root），不放子合成（pitfalls §38）；放大鏡用逐格 JPG 畫進 <canvas>，不用第二個 <video>。

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseTime, cueSeconds, r3, FPS, clock2, textWidth } from './time.mjs';
import { isJump, probeMedia, blackBars, VIDEO_EXT, IMAGE_EXT } from './ff.mjs';
import { splitAtJoins, dB } from './edit.mjs';
import { visibleLen, nearest, loadIcons } from './scenes.mjs';
import { CANVAS } from './canvas.mjs';
import { fitWin } from './screen-frame.mjs';
import { fitAll, liveAll, redactAll, FIT } from './mark-fit.mjs';

export const MEDIA_KEYS = ['id', 'type', 'src', 'from', 'to', 'duration', 'anchor', 'in', 'out', 'speed', 'hold', 'retime', 'redact', 'fit', 'pip', 'volume', 'enter', 'exit', 'kenburns', 'start', 'moves', 'marks', 'lens', 'sfx', 'sfxVolume', 'callouts', 'spot', 'steps', 'arrows', 'clicks', 'sfxExtra', 'stepsSide', 'side', 'wait', 'caption', 'switches', 'crop', 'badge', 'note'];
export const MEDIA_DIRS = ['assets/screen/', 'assets/images/'];
export const TRANSITIONS = ['cut', 'fade', 'slide', 'zoom', 'whip'];
export const ENTER = { cut: 0, fade: 0.5, slide: 0.6, zoom: 0.5, whip: 0.3, tape: 0.6, tilt: 0.65 };
// 只能當進場：tape＝圖片縮小貼在全幕背景上，落下貼平、兩條紙膠帶貼上兩個上角（015）；tilt＝面板從透視斜躺擺平
export const ENTER_ONLY = ['tape', 'tilt'];
export const EXIT = { cut: 0, fade: 0.5, slide: 0.6, zoom: 0.4, whip: 0.3 };
// whip（甩鏡）：整層橫向甩進／甩出畫布寬（進場從右邊來、出場往左邊走），水平拉長 1.15 倍＋模糊 24px 在最快的那幾格，
//   進場 expo.out 減速、出場 expo.in 加速（模糊跟著速度：越快越糊）；只用 transform＋filter，不配音效
export const WHIP = { stretch: 1.15, blur: 24 };
// tilt（斜躺擺平）：整層 0.25 秒淡入；面板（#mgr）以底邊為軸從透視斜躺（rotateX 22°、rotateY −8°、下沉 40、0.94 倍）擺平，
//   0.65 秒 power3.out；透視 1800px 放在整層上、消失點對準面板中心，擺平後回到 2D（不留 3D 圖層）
export const TILT = { rx: 22, ry: -8, dy: 40, scale: 0.94, fade: 0.25, persp: 1800 };
// contain：放在字幕帶上方（y 0–940，和作者錄影段「可見區不碰字幕帶」同理）；cover：鋪滿 1920×1080
export const VIEW = { contain: [0, 0, 1920, 940], cover: [0, 0, 1920, 1080] };
export const PIP_ZONE = CANVAS.landscape.pip.zone;   // 子母畫面外框禁入區 x1, y1, x2, y2
const CAPTION_Y = 920;
const MAX_FILE = [3840, 2160];
const SEAM_MARK = 0.2;   // 096 紅框出現後還被上一段的退場蓋住超過幾秒才提醒
const MARK = { pad: 6, sw: 4, draw: 0.4, out: 0.3, min: 0.5, hold: 1, max: 2, rx: 6 };
const LENS = { delay: 0.28, pop: 0.6, back: 0.32, fade: 0.1, min: 1.2, zoom: 2, maxW: 1600, maxH: 720, cx: 960, cy: 450, border: 3, pad: 10, dflt: 3 };
// 運鏡節奏（參考專案作者：「跳來跳去，眼睛受不了」→ 改慢推）：推近／拉回 ≥ 1.5 s，倍率 ≥ 2 時 ≥ 2.2 s；一段 ≤ 2 次（直式 portraitMax 次，start 不算）；相鄰兩框倍率比 ≤ 1.4
// 055 Q2：拿掉「第一次運鏡離段起點 ≥ 0.8 s（先看全景）」；一開始就要在重點上寫 start（起始鏡位）。startEps：moves[0] 在段起點這麼近、dur 也這麼短＝其實是起始鏡位
const MOVE = { dur: 1.5, durBig: 2.2, big: 2, warnZoom: 4, warnPixel: 2.5, max: 2, portraitMax: 1, ratio: 1.4, startEps: 0.3 };
// 066 橫式先全景再推近（作者：「先全畫面，有需要再縮放，這樣比較容易理解」）：start（和段起點的硬推 moves[0]）段頭先停全景 hold 秒，
// 再用一般運鏡的速度（MOVE.dur／durBig）推過去；推近要在第一個要鏡頭靜止的東西（callouts、arrows、lens、spot、第一個 moves）之前結束，
// 推完在那一塊至少停 stay 秒。放不下先縮 hold（≥ holdMin）、再縮推的秒數（≥ durMin），還是放不下就不推（停在全景）＋⚠。直式照舊（第一格就在那一塊）
// 107 運鏡要穩：放大不到 min 倍看不出變大、只看到晃 → 自動不推（停在全景）；同一段從一個放大的位置換到另一個，倍率差不到 ratio 倍 → ⚠ 合成一個框
const STEADY = { min: 1.25, off: 60 };
const OPEN = { hold: 1.2, holdMin: 0.5, durMin: 0.8, stay: 1 };
// 055 錄影段檢查（specs/054 G11–G16、055 N8）的門檻
// C10 直式第一格：上半資訊窗（y 240–900）沒被錄影蓋到的比例上限
const BLACK_MAX = 0.1;
// C12 推近切掉整頁：換頁事件的版面框寬 ≥ 錄影寬 page，推近後看得到的寬度不到版面寬的 keep
const CUT_BLOCK = { page: 0.6, keep: 0.85 };
// C13 工具頁從頁首開始：起點那一格離最近一次換頁已往下捲超過 px（素材像素），或正在往下捲；建議的起點留 hold 秒給頁首
const PAGE_TOP = { px: 80, hold: 1 };
// C14 紅框跟捲動：框出現期間捲動超過幾 px（素材像素）才算；C15 紅框綁詞：at 寫「+秒」「#N+秒」、偏移 ≥ bind 秒才提醒
const MARK_SCROLL = { px: 40, bind: 1 };
// 畫面事件偵測（lib/events.mjs）在一塊還在變（例：圖表畫出來）時開始捲，捲的頭幾格會算進那個變化、捲動要等它變完（settled）才記：
// 捲動的 from 和前一個相交的變化的 settled 相差 ≤ near 秒時，紅框（C14、D3）把捲動當成最早從 from − back 秒開始（settle 0.4 秒＋一格取樣）
const HIDDEN_SCROLL = { near: 0.15, back: 0.5 };
// D3 最後一框多停的 1 秒碰到捲動、retime 快轉（> fast 倍）或跳接就停在那之前
const MARK_STOP = { fast: 1.5, min: 0.05 };
// C16 隱私：打碼框蓋住隱私框的比例下限；露出不到 tol 秒不算（取樣誤差）
const PRIVACY = { cover: 0.9, part: 0.8, tol: 0.1, step: 0.1 };
// C17 慢放捲動：retime／speed 慢到 speed 倍以下、在完成影片裡捲了至少 min 秒。錄影本身格數多（60 fps）時慢到 30÷fps 倍以下才會少格（每格重複），門檻取小的
const SLOW_SCROLL = { speed: 0.8, min: 0.5 };
// N8 錄影停住太久：定格（retime 兩點 src 一樣）超過 max 秒、或慢放到 slow 倍以下又沒有畫面事件超過 slowMax 秒，那段有人講話（字幕至少 speech 秒），
//   而且沒有紅框、說明卡、步驟、箭頭、放大鏡、聚光燈、運鏡在動
const MEDIA_HOLD = { max: 2.5, slow: 0.5, slowMax: 4, speech: 0.5, step: 0.05 };
const KB = 1.05;
const DECLICK = 0.02;
// 動態 v2（specs/010-motion-v2/design-system.md §5、§7）：從講者進來的錄影面板由小視窗位置長出（P.grow，0.3 s 起、kit 預設 0.8 s expo.out）；
// 標註一個接一個出現時，先出現、還在畫面上的壓暗到 0.5（P.dim 0.4 s），最後一個出現後 2.6 s（或段尾前 1.4 s、最後那個收掉前，取早的）回均衡
export const GROW = { at: 0.3, from: 'pip' };
export const FOCUS = { dim: 0.5, dur: 0.4, eq: 2.6, tail: 1.4, out: 0.3 };

// ---------- 標註（callouts／spot／steps／arrows／marks.path；數字出處見 specs/contracts/media.md §2）----------
const SAFE = [40, 40, 1880, 900];   // 標註文字、箭頭的安全區 x1, y1, x2, y2（字幕區 920 − 20）
// 橫式的畫面幾何（就是上面這些常數）；直式由 mediaFrame() 從 canvas.mjs 算（specs/009-vertical/spec.md FR-080、FR-081）
const LAND = {
  format: 'landscape', W: 1920, H: 1080, view: VIEW, focus: VIEW.contain, screen: [0, 0, 1920, 1080], safe: SAFE, avoid: [],
  pip: PIP_ZONE, pipWhy: '壓到右下角子母畫面', bottom: CAPTION_Y, bottomWhy: '壓到字幕區', top: null,
  step: { left: 48, top: 40 }, lens: { maxW: 1600, maxH: 720, cx: 960, cy: 450, top: 40, bottom: 900, pipLeft: 1320 },
};
const xywh = (r) => [r[0], r[1], r[2] - r[0], r[3] - r[1]];
// 061 錄影畫面框（lib/screen-frame.mjs 解析好的 frame）：可見區＝WIN（contain、cover 都放進框裡，超出的裁掉），字幕在框外不用再避；
//   標註安全區、STEP 膠囊、放大鏡都在框裡、離框邊 inset（和小節角標同一個標準）；放大鏡的尺寸照原本 1920×940 的比例縮
export function framedView(fr) {
  const [x, y, w, h] = fr.win, x2 = x + w, y2 = y + h, k = fr.inset, L = LAND.lens;
  return {
    ...LAND, view: { contain: fr.win, cover: fr.win }, focus: fr.win, screen: [x, y, x2, y2], safe: [x + k, y + k, x2 - k, y2 - k],
    bottom: Infinity, win: fr.win, inset: k, radius: fr.radius, step: { left: x + k, top: y + k },
    lens: { maxW: Math.round(L.maxW * fr.scale), maxH: Math.round(L.maxH * fr.scale), cx: Math.round(x + w / 2), cy: Math.round(y + (h * L.cy) / VIEW.contain[3]), top: y + k, bottom: y2 - k, pipLeft: L.pipLeft, left: x + k },
  };
}
export function mediaFrame(canvas = null, { panel = true } = {}) {
  if (!canvas || canvas.format !== 'portrait') return LAND;
  const v = canvas.media.view, pad = 20;
  const contain = xywh(panel ? v.contain : v.containFull), cover = xywh(panel ? v.cover : v.coverFull);
  const ts = canvas.textSafe, top = canvas.unsafe[0][3];                       // 上方平台介面 y 0–240
  const bottom = panel ? canvas.pip.box[1] : canvas.caption.zone[1];          // 有講者面板：面板頂 900；沒有：字幕區頂
  const safe = [Math.min(...ts.map((r) => r[0])), top + pad, Math.max(...ts.map((r) => r[2])), bottom - pad];
  // 右側平台按鈕（unsafe 第三塊）：只有沒有講者面板、可見區伸到下面時才碰得到
  const avoid = canvas.unsafe.slice(2).filter((b) => b[1] < safe[3]).map((b) => ({ box: b, why: `壓到右側平台按鈕區（x ${b[0]}–${b[2]}、y ${b[1]}–${b[3]}）` }));
  const L = 2 * (LENS.border + LENS.pad);
  return {
    format: 'portrait', panel, W: canvas.W, H: canvas.H, view: { contain, cover }, focus: contain, screen: [0, 0, canvas.W, panel ? bottom : canvas.H], safe, avoid,
    pip: null, pipWhy: '壓到下半的講者面板', bottom: panel ? bottom : canvas.caption.zone[1], bottomWhy: panel ? '壓到下半的講者面板' : '壓到字幕區', top,
    step: { left: safe[0], top: safe[1] },
    lens: { maxW: safe[2] - safe[0] - L, maxH: safe[3] - safe[1] - L, cx: canvas.W / 2, cy: (safe[1] + safe[3]) / 2, top: safe[1], bottom: safe[3], pipLeft: null },
  };
}
const READ = 1.2, READ_QUICK = 0.8;   // 完整可讀（定案：一般 1.2s、quick 0.8s）
const CALLOUT = { gap: 56, gapV: 40, h: 96, padL: 14, padR: 32, padPlain: 32, icon: 64, iconGap: 20, border: 2, full: 40, half: 24, maxLen: 12,
  edge: 8, lineAt: 0.3, lineDur: 0.25, cardAt: 0.45, cardDur: 0.4, drift: 16, ready: 0.85, quick: 0.25, out: 0.3, elbow: 24, dot: 5 };
const SPOT = { alpha: 0.35, pad: 8, rx: 12, fade: 0.4 };
// 右側步驟清單（seg.side）：錄影放左邊 view（x 120、寬 720，置中；高 846＝字幕帶以上 940 的 90%、上下各留 47：
//   minimax-ep1 r22／r30 作者「手機錄影的片段可以90%，現在太貼齊上面了」「不應該完全置頂，這會導致畫面擁擠」），清單卡 x 840、寬 960，在 y 160–880（有講者小視窗：160–560）裡垂直置中
// （使用者：「直式的可以靠左，右邊用動畫講解不是更好？」）
// enter "tape"：截圖縮小放在這一區（上面留給膠帶、下面不碰字幕帶），紙白邊 12、膠帶 132×40
export const TAPE = { view: [200, 90, 1520, 790], w: 132, out: 36, up: 20, drop: 0.35, gap: 0.1, dur: 0.15 };
const TAPE_PIP_GAP = 48;   // 072 有講者小視窗時，截圖區右緣離小視窗禁入區（PIP_ZONE 左緣）幾 px
// 069 tape 截圖下方一行字（caption，作者：「這個部落格當成截圖，然後下方放網址就好」）：截圖區下緣讓出 band px，膠囊（說明卡的樣式、圓角）離截圖 gap px、水平置中
// 069 tape 截圖下方一行字。r7 作者：「部落格可以往下一點…連結的字太小，並且要與上方有一點間隔」→ 截圖區往下 40（y 130–765）、
//   膠囊放大（高 116、字 56、圖示圓 80）、離截圖 44（紙白邊 12 之外還有 32），膠囊下緣 925 不碰字幕帶
const CAPTION = { view: [200, 130, 1520, 635], gap: 44, h: 116, full: 56, half: 34, padL: 18, padR: 40, padPlain: 40, icon: 80, iconGap: 24, border: 2, maxLen: 30, in: 0.4, rise: 16 };
const capWidth = (text, hasIcon) => CAPTION.border * 2 + (hasIcon ? CAPTION.padL + CAPTION.icon + CAPTION.iconGap : CAPTION.padPlain)
  + [...String(text)].reduce((a, ch) => a + (ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) <= 0x7e ? CAPTION.half : CAPTION.full), 0) + CAPTION.padR;
export const SIDE = { view: [120, 47, 720, 846], x: 840, w: 960, top: 160, bottom: 880, pipBottom: 560, bar: 112, row: 100, pad: 32, maxItems: 5, title: 12, text: 14, gap: 0.8, hi: 0.3, dim: 0.4, done: 0.7 };
const STEP = { left: 48, top: 40, inset: 32, h: 80, extra: 118, maxLen: 12, in: 0.5, inX: -24, swOut: 0.25, swIn: 0.35, swDelay: 0.1, swReady: 0.45, carry: 0.1 };
// 069 箭頭固定動畫（作者：「箭頭可以設計成固定使用的動畫，可以更有藝術感，外圍有輕微紅光，可以參考剪映」）：箭身由粗漸細（baseW→tailW）、外圍紅光（kit/media.css），
// 沿箭身從 back px 外彈進來（enter 秒），到位後往目標點輕戳（poke px、單程 pokeDur 秒），until 前 exit 秒淡出。
// 接力（作者：「箭頭是跟著我說的系統呈現」「盡量同一側」）：下一支的 at 貼著上一支的 until（差 ≤ touch 秒）＝同一支箭頭換目標，
// 同方向、同長度就滑過去（glide 秒），否則上一支 swap 秒淡出、下一支照常彈進來；接力的每一支 ≥ link 秒，整串合起來 ≥ 2×fade＋READ
const ARROW = { gap: 9, lens: [120, 96], head: 30, halfW: 3.5, sample: 2, fade: 0.5, dflt: 3, max: 1, pad: 4, ring: 2,
  baseW: 5.5, tailW: 2.5, enter: 0.4, back: 40, exit: 0.3, poke: 8, pokeDur: 0.4, glide: 0.4, swap: 0.25, touch: 0.05, link: 0.6 };
const PATH = { dur: 0.4, min: 0.2, max: 2 };
const SIDES = ['right', 'left', 'bottom', 'top'];
const DIRS = { n: [0, -1], ne: [0.7071, -0.7071], e: [1, 0], se: [0.7071, 0.7071], s: [0, 1], sw: [-0.7071, 0.7071], w: [-1, 0], nw: [-0.7071, -0.7071] };
const AUTO_DIRS = ['ne', 'nw', 'se', 'sw', 'e', 'w', 'n', 's'];
const ANN_KEYS = ['callouts', 'spot', 'arrows'];
const FREEZE_WARN = 15;   // 定格超過幾秒提醒
// 等待卡（031，作者剪映定剪的「等待段三件套」：加載中＋說明卡＋秒針）：錄影快轉 ×5 以上、至少 2 秒、那幾秒沒人講話 → 畫面壓暗，
// 中央一張卡：計時圈（跑完一圈＝等完）＋圈裡的數字是實際經過的時間＋「在等什麼」一兩行＋快轉倍數。圈跑完那一刻（結束前 lead 秒）變綠、
// 卡片收掉露出結果；音效（秒針響到那一刻、接一顆 ding）在 lib/plan.mjs。fast／short：跳過等待的快轉上限（short 秒以內可到 ×fast）
// lead：計時圈跑完到等待結束的秒數。有音效時由 lib/plan.mjs 算（「滴」的尾巴＋0.1 秒：滴響完再過 0.1 秒人聲才回來，2026-11-12 作者），
// 快轉提早跑完、剩下的時間停在結果那一格（retime 才做得到；整段用 out 快轉的照 0.2 秒）；minCard：卡片至少露多久
// 071 錄影換畫面疊化（作者：「螢幕錄影再切換畫面時（輸入指令切換到完成畫面）可以有轉場，視覺比較好看，全片檢查」）：
//   build 算錄影每一格和前一格差多少（ffmpeg scene 分數 0–1，ff.mjs sceneScores），整個換掉（≥ th）而且換之前 look 秒內停著（< calm；捲動、播影片不算）
//   ＝換畫面；那一格疊上前一格（舊畫面）dur 秒淡出＋模糊 blur px。兩處至少隔 gap 秒；離段頭、段尾 edge 秒內不做（段落本身有轉場）
export const SWITCH = { th: 0.28, calm: 0.12, look: 0.5, gap: 1, edge: 0.6, dur: 0.45, blur: 10 };
// scores＝[[檔案秒數, 分數]]（照時間排）→ 換畫面那一格的檔案秒數
export function pickSwitches(scores) {
  const out = [];
  for (const [t, v] of scores) {
    if (v < SWITCH.th || (out.length && t - out[out.length - 1] < SWITCH.gap)) continue;
    const pre = scores.filter(([x]) => x < t - 1e-6 && x > t - SWITCH.look);
    if (pre.length < 3 || Math.max(...pre.map(([, y]) => y)) >= SWITCH.calm) continue;
    out.push(t);
  }
  return out;
}
// 換畫面的檔案秒數 → 完成影片秒數（照 m.pieces；剪掉的、離段頭段尾 edge 秒內的不要）
export function switchTimes(it, ts) {
  const out = [];
  for (const t of ts) {
    const p = (it.media.pieces || []).find((q) => t >= q.fms - 1e-6 && t < q.fms + (q.e - q.s) - 1e-6);
    if (!p) continue;
    const at = r3(p.s + (t - p.fms));
    if (at - it.start < SWITCH.edge || it.end - at < SWITCH.edge + SWITCH.dur) continue;
    out.push(at);
  }
  return out;
}

export const WAIT = { speed: 5, minLen: 3, speech: 0.3, lead: 0.2, minCard: 1.8, in: 0.3, out: 0.2, dim: 0.5, maxLen: 12, minW: 560, maxW: 880, padX: 56, title: 56, sub: 44, fast: 600, short: 5 };

// 錄影段裡的「等待」（完成影片秒數）：retime 兩點之間、或整段用 out 快轉，×5 以上、至少 2 秒、而且那幾秒沒人講話；連著的併成一段。
// 回傳 [{ a, b, real（實際經過幾秒＝素材被跳過的長度）, speed }]。邊錄邊講、在剪輯清單勾了的等待（10 秒以上）就是這種；一邊講一邊快轉的不算。
// toOut：rough 秒數 → 完成影片秒數
export function waitSpans(it, toOut = (x) => x, cues = [], tm = null) {
  const m = it.media;
  if (!m || m.kind !== 'video') return [];
  const spans = [];
  if (m.retime) {
    const r0 = it.rough0 ? it.rough0[0] : it.start, k = m.retime.knots, fl = flowOf(tm), unfl = unflowOf(tm);
    m.retime.speeds.forEach((sp, i) => {
      if (!(sp >= WAIT.speed - 0.05)) return;
      const a = toOut(unfl(fl(r0) + k[i][0])), b = toOut(unfl(fl(r0) + k[i + 1][0])), real = k[i + 1][1] - k[i][1], l = spans[spans.length - 1];
      if (l && a - l.b < 0.05) { l.b = b; l.real += real; l.j = i + 1; } else spans.push({ a, b, real, i, j: i + 1 });
    });
  } else if (m.out != null && m.speed >= WAIT.speed - 0.05) spans.push({ a: it.start, b: it.end, real: m.out - (m.in ?? 0) });
  const speech = (w) => (cues || []).reduce((s, c) => s + Math.max(0, Math.min(w.b, c.end) - Math.max(w.a, c.start)), 0);
  return spans.filter((w) => w.b - w.a >= WAIT.minLen - 1e-6 && speech(w) < WAIT.speech)
    .map((w) => ({ a: r3(w.a), b: r3(w.b), real: r3(w.real), speed: r3(w.real / (w.b - w.a)), ...(w.i != null ? { knots: [w.i, w.j] } : {}) }));
}
// 等待的快轉提早 lead 秒跑完，剩下的時間停在結果那一格：knots 第 i–j 點之間照比例擠到前面，後面補一個「src 一樣」的點（定格）
function holdResult(rt, i, j, lead) {
  const t0 = rt.knots[i][0], t1 = rt.knots[j][0], k = (t1 - lead - t0) / (t1 - t0);
  for (let q = i + 1; q <= j; q++) rt.knots[q][0] = r3(t0 + (rt.knots[q][0] - t0) * k);
  rt.knots.splice(j + 1, 0, [t1, rt.knots[j][1]]);
  rt.speeds = rt.knots.slice(1).map((p, q) => r3((p[1] - rt.knots[q][1]) / (p[0] - rt.knots[q][0])));
}
// 實際經過的時間：「20 秒」「3 分 12 秒」（報告用）；卡片上的數字是 m:ss
const realText = (sec) => { const t = Math.round(sec); return t < 60 ? `${t} 秒` : `${Math.floor(t / 60)} 分${t % 60 ? ` ${t % 60} 秒` : ''}`; };
const TEMPLATE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let iconCache = null;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const fmt = clock2;
const n3 = (x) => String(r3(x));
const even = (x) => Math.max(2, Math.floor(x / 2) * 2);
const inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const ascii = (s) => s.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 24) || 'media';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// --list 的 media 欄位表（build.mjs 的文字與 --list --json 共用；契約 specs/contracts/media.md §5）
export const MEDIA_FIELDS = [
  ['src', '"assets/screen/<檔名>" 或 "assets/images/<檔名>"', '必填', `相對專案資料夾；影片 .mp4 .mov .m4v .webm、圖片 .jpg .jpeg .png .webp（先跑 media.mjs scan）`],
  ['from／to／duration／anchor', '同其他段', 'to 或 duration 必填', 'rough.srt 的句號或秒數'],
  ['in', '秒數', '0', '錄影從第幾秒開始播；in＋段長×speed 不能超過錄影長度'],
  ['out', '秒數', '—', '錄影播到第幾秒：speed 自動＝(out−in)÷段長（不用寫 speed）；段 ≤ 5 秒時可到 600 倍（快轉跳過等待）'],
  ['speed', '0.5–4', '1', '播放速度（2＝兩倍速）'],
  ['hold', '秒數', '—', '定格：整段停在錄影第幾秒那一格（in／out／speed 不用寫）；標註、放大鏡、運鏡照常'],
  ['retime', '[{ "at", "src" }]', '—', '同一段裡變速、定格：講到 at 時錄影要在第 src 秒，兩點之間自動算速度，src 一樣＝定格；運鏡、紅框跨整段不會斷。第一點之前、最後一點之後是正常速度（錄影用完就停在最後一格）；不保留原聲。和 in／out／speed／hold 擇一'],
  ['redact', '[{ "at", "until", "box": [x,y,w,h] }]', '—', '打碼：框裡的東西模糊後燒進影片（金鑰、密碼、個資）；at、until 不寫＝整段。放大鏡也看不到原文；框要蓋住這段時間裡它會出現的所有位置'],
  ['fit', '"contain"／"cover"', '"contain"', 'contain＝整張看得到、放在字幕帶上方（16:9 縮到 87%），四周純黑（plan.json／shared/setting.json 的 screenBg 寫 "white"＝純白）；cover＝鋪滿畫面，多的裁掉（圖片上下多出來的裁在下面，上緣對齊）。有錄影畫面框（plan.json 第一層 screenFrame）時兩種都放進框裡'],
  ['crop', '[x, y, w, h]／false', '手機直式自動裁', '只留素材的這一塊（素材原尺寸的像素）。長寬比 ≥ 1.9 的直式素材不寫就裁掉狀態列、導覽列；false＝不裁；marks、moves 的座標照素材原尺寸'],
  ['pip', 'true／false', '橫式 false、直式 true', '右下角子母畫面露臉（055：橫式錄影、圖片段預設不放，要露臉寫 true）；只有聲音的區間自動不放'],
  ['volume', 'null 或 −60～+12（dB）', 'null', 'null＝素材靜音；寫數字＝保留素材原聲'],
  ['enter／exit', TRANSITIONS.map((x) => `"${x}"`).join('／') + '（enter 另有 "tape"／"tilt"）', '"fade"', '進場／出場；接在別的整張幕後面時 fade 自動變 cut；"whip"＝0.3 秒橫向甩進／甩出（有水平動態模糊）；"tape"＝圖片縮小貼在全幕背景上、紙膠帶貼兩角（只給圖片、fit "contain"、橫式）；"tilt"＝面板從透視斜躺擺平（錄影、圖片都可以，fit "contain"，直式也可以）'],
  ['start', '[x,y,w,h]', '—', `起始鏡位：橫式段頭先看全景 ${OPEN.hold} 秒，再推到這一塊（推完要在第一個說明卡、箭頭、放大鏡、聚光燈、moves 之前，放不下自動縮短，再不行就不推）；直式第一格就推在這一塊、沒有推的動作。框比畫面高時撐滿寬度、框的上緣對齊畫面上緣（裁掉左右空白）。有 start 的圖片不慢推；之後的 moves 從這裡推，"full" 拉回全景`],
  ['moves', '[{ "at", "to": [x,y,w,h] 或 "full", "dur" }]', '—', `運鏡：推近到框、"full" 拉回全景；dur 預設 1 秒。一段最多 ${MOVE.max} 次（直式 start 以外最多 ${MOVE.portraitMax} 次）。圖片沒寫 moves、start 時自動慢推（"kenburns": false 關掉）`],
  ['marks', '[{ "at", "until", "box": [x,y,w,h], "path": [{ "at", "box", "dur" }], "fit" }]', '—', '紅框：實線 4px、描線進場；框線壓到字、貼太緊會自動貼齊（不要就寫 "fit": false）；同時最多 2 個（callouts 的框也算）、停留 < 0.5s 的拿掉、最後一框多停 1s（碰到捲動、快轉、跳接就停在那之前）；until 不寫＝到段尾。at 建議綁講到的詞（#N@詞）。path＝錄影捲動時框跟著移（dur 預設 0.4 秒）'],
  ['lens', '[{ "at", "until", "box": [x,y,w,h], "zoom" }]', '—', '放大鏡：從框的位置彈出到畫面中央偏上，zoom 預設 2（1.2–4）；至少 1.2 秒，until 不寫＝at＋3 秒'],
  ['callouts', '[{ "at", "until", "box": [x,y,w,h], "text", "icon", "side", "quick" }]', '—', '標註：紅框＋引線＋說明卡（text 1–12 字、icon 選填）；side 不寫＝自動挑放得下的那邊；完整可讀 ≥ 1.2s（quick ≥ 0.8s）；期間不能有運鏡'],
  ['spot', '[{ "at", "until", "box": [x,y,w,h] }]', '—', '聚光燈：其他地方壓暗 35%，只留框的地方；至少 2 秒、一次一個、不和放大鏡同時'],
  ['side', '{ "title", "items": [{ "at", "text" }] }', '—', '右側步驟清單（橫式、直式／窄的錄影）：錄影靠左（左邊 720 寬），右邊一張卡＝標題（1–12 字）＋1–5 條步驟（每條 1–14 字），一開始淡淡列著、講到 at 那條亮起；有講者小視窗時清單在小視窗上方（最多 2 條）'],
  ['steps', '[{ "at", "text" }]', '—', '步驟標籤（text 1–12 字）：橫式每一步貼在這一步操作的東西旁邊（依序找紅框、箭頭、說明卡、放大鏡、推近的框，跟著運鏡移動），找不到就放錄影可見區左下角；直式是錄影左上的 STEP 膠囊（壓到紅框自動換右上，"stepsSide": "right" 指定右上）；號碼在同一個小節裡累加（右上角標換小節就從 1 重數），同字沿用；相鄰兩步 ≥ 1.65 秒'],
  ['arrows', '[{ "at", "until", "to": [x,y], "from" }]', '—', '箭頭：箭尖離 to 9px，from＝箭尾方向（n／ne／e／se／s／sw／w／nw，不寫＝自動）；放不下就拿掉；一次一支、至少 2.2 秒，until 不寫＝at＋3 秒；接力＝下一支的 at 寫成上一支的 until（同一個 from 就滑過去，每支 ≥ 0.6 秒、整串 ≥ 2.2 秒）'],
  ['switches', 'false', '自動', '錄影裡整個換畫面（例：送出指令後換到完成畫面）時，build 自動在那一格做 0.45 秒模糊疊化（換之前要停著，捲動、播影片不算；段頭段尾 0.6 秒內不做）；寫 false＝這段不做'],
  ['caption', '{ "text", "icon", "at" }', '—', '只給 enter "tape" 的圖片：截圖下方一行字（網址或一句說明，1–30 字、半形算半個）；icon 不寫＝link（"none" 不放），at 不寫＝截圖貼好就浮上來'],
  ['wait', '"在等什麼" 或 false', '—', `等待卡的說明：錄影快轉 ×${WAIT.speed} 以上、至少 ${WAIT.minLen} 秒、那幾秒沒人講話時，工具自動壓暗畫面、放等待卡（計時圈＋實際經過的時間＋快轉倍數）並配秒針接 ding。這裡寫在等什麼，1–2 行、用「｜」分行、每行 1–${WAIT.maxLen} 字（例 "AI 逐張辨識收據｜寫入 Excel"）；false＝不要等待卡也不要秒針`],
  ['badge', 'false', '顯示', '這段先不顯示右上角的小節角標（104）：紅框、放大鏡、游標要點的東西就在右上角時用；下一段自動回來'],
  ['clicks', '["#21@安裝", "+3.2"]', '—', '錄影裡看得到游標按下的時間，一下配一顆 click 附加音效（不受 3 秒規則）；時間寫法同 at，要落在這段裡；"sfxExtra": false 會一起關掉'],
  ['sfx', '音效名稱或 null', '不配', '錄影段預設不配'],
  ['sfxVolume', '−60～+12（dB）', '0', '這段音效的音量（每一種段落都能寫）'],
];

function listDir(projectDir, dir) {
  const abs = path.join(projectDir, ...dir.split('/').filter(Boolean));
  return fs.existsSync(abs) ? fs.readdirSync(abs).filter((f) => !f.startsWith('.')).map((f) => `${dir}${f}`) : [];
}

// ---------- 幾何（純函式；測試直接驗 specs/contracts/media.md §1.1 的例題）----------

// 素材 info（width、height）放進可見區（橫式 contain：字幕帶上方 1920×940；cover：鋪滿 1920×1080；直式見 mediaFrame）
//   top（046，圖片＋cover）：上下多出來的全部裁在下面，圖的上緣貼著可見區上緣（使用者：「螢幕類型如果是圖片，應該要置頂」：網頁截圖的頁首要看得到）
//   073 錄影自帶黑邊（info.content＝[x0, y0, x1, y1] 來源像素）：照黑邊裡的畫面放；left／top／width／height 是看得到的畫面，
//   ox／oy＝黑邊（來源像素，stageOf 換算時扣掉），el＝整個檔案（含黑邊）的位置（render 的 video／img 用；黑邊落在框外被裁掉）
// 手機直式畫面（錄影、截圖）上方的狀態列（時間、電量）、下方的導覽列（□ ○ ◁）不是內容，預設裁掉（使用者 2026-12-04：「使用手機畫面時，上面的電量跟下面的操作是多餘的」）
//   長寬比 ≥ 1.9 的直式素材算手機畫面；高度照 dp 換算：畫面寬約 411 dp，狀態列 30 dp、導覽列 48 dp（Android 三鍵；手勢列比較矮，會多裁一點點）
//   seg.crop：不寫＝手機畫面自動裁；false＝不裁；[x, y, w, h]＝素材原尺寸的像素，只留這一塊。回傳 [x0, y0, x1, y1] 或 null
export const PHONE_BARS = { top: 30, bottom: 48, dpw: 411, ratio: 1.9 };
export function phoneCrop({ width: W, height: H } = {}) {
  if (!(W > 0 && H / W >= PHONE_BARS.ratio)) return null;
  const dp = W / PHONE_BARS.dpw;
  return [0, Math.round(PHONE_BARS.top * dp), W, H - Math.round(PHONE_BARS.bottom * dp)];
}
export function mediaGeometry(info, fit = 'contain', F = LAND, { top = false } = {}) {
  const [x0, y0, x1, y1] = info.content || [0, 0, info.width, info.height], W = x1 - x0, H = y1 - y0;
  const [vx, vy, vw, vh] = F.view[fit];
  const k0 = fit === 'cover' ? Math.max(vw / W, vh / H) : Math.min(vw / W, vh / H);
  const dw = Math.round(W * k0), dh = Math.round(H * k0);
  const G = { kx: dw / W, ky: dh / H, left: Math.round(vx + (vw - dw) / 2), top: top && dh > vh ? vy : Math.round(vy + (vh - dh) / 2), width: dw, height: dh };
  if (!info.content) return G;
  return { ...G, ox: x0, oy: y0, el: [Math.round(G.left - x0 * G.kx), Math.round(G.top - y0 * G.ky), Math.round(info.width * G.kx), Math.round(info.height * G.ky)] };
}
// 橫式錄影段的小節角標（plan.mjs、main.mjs）：w×h＝角標大小，dflt＝平常的位置 [右緣 x, 上緣 y]；回傳角標右緣 x 與上緣 y
//   錄影旁邊放得下（窄的錄影、直式手機畫面）：放在空白處，不壓錄影（使用者：「有空間的狀態下，沒必要讓標題跟畫面重疊」）
//   放不下：貼著錄影畫面的右上角、離右／上緣 BADGE_INSET，盡量少蓋到錄影的內容（「靠右上一些，減少與下方資訊的重疊」）
//   061 有錄影畫面框（frame）：一律貼框的右上角，離框上緣、右緣都是 frame.inset（整集同一個標準）；072 橫向素材的框照素材比例縮（fitWin），貼的是縮好的框
const BADGE_INSET = 16, BADGE_GAP = 24;
export function mediaCorner(info, fit = 'contain', { w = 0, h = 80, dflt = [1824, 56], frame = null } = {}) {
  if (frame) { const [x, y, w] = fitWin(frame.win, info, fit); return { right: x + w - frame.inset, top: y + frame.inset }; }
  const G = mediaGeometry(info, fit, LAND), R = [G.left, G.top, G.left + G.width, G.top + G.height];
  if (inter([dflt[0] - w, dflt[1], dflt[0], dflt[1] + h], R) <= 0) return { right: dflt[0], top: dflt[1] };
  const right = Math.min(LAND.W - BADGE_INSET, Math.round(R[2]) + BADGE_GAP + w);
  if (right - w >= R[2] + BADGE_GAP - 1e-6 && LAND.W - R[2] >= w + BADGE_GAP + BADGE_INSET) return { right, top: dflt[1] };
  return { right: Math.min(LAND.W - BADGE_INSET, Math.round(R[2]) - BADGE_INSET), top: Math.max(BADGE_INSET, Math.round(R[1]) + BADGE_INSET) };
}
// 橫式錄影段的子母畫面要落在錄影裡面（使用者：「右下的子母畫面要在螢幕錄影範圍內」）：
//   跨在錄影邊上 → 移進錄影右下角，外框離錄影邊 BADGE_INSET（右緣和小節角標對齊）；回傳 [dx, dy]＝相對畫布右下的位移
//   只碰到邊邊（手機直式、正方形的圖、很扁的橫幅）→ null：留在原位，移進去反而蓋掉素材一大塊；本來就在裡面（鋪滿）→ null
const [PX, PY, PW, PH] = CANVAS.landscape.pip.box, PIP_BODY = [PX, PY, PX + PW, PY + PH], PIP_RING = 9;   // 本體（canvas.mjs 的 pip.box）；外框比本體多 9 px（brand.mjs drawPipFrame）
const PIP_KEEP = 0.25;                                   // 小視窗重疊素材不到這個比例算「只碰到邊邊」
//   061 有錄影畫面框（fr）：一律移進框的右下角，外框離框右緣、下緣 fr.inset（右緣和小節角標對齊）
export function pipShift(G, fr = null) {
  const R = [G.left, G.top, G.left + G.width, G.top + G.height];
  const frame = [PIP_BODY[0] - PIP_RING, PIP_BODY[1] - PIP_RING, PIP_BODY[2] + PIP_RING, PIP_BODY[3] + PIP_RING];
  if (fr) {
    const dx = fr.win[0] + fr.win[2] - fr.inset - frame[2], dy = fr.win[1] + fr.win[3] - fr.inset - frame[3];
    return dx || dy ? [dx, dy] : null;
  }
  const overX = Math.min(frame[2], R[2]) - Math.max(frame[0], R[0]), overY = Math.min(frame[3], R[3]) - Math.max(frame[1], R[1]);
  if (overX < PIP_KEEP * (frame[2] - frame[0]) || overY < PIP_KEEP * (frame[3] - frame[1])) return null;
  const dx = Math.min(0, Math.round(R[2]) - BADGE_INSET - frame[2]), dy = Math.min(0, Math.round(R[3]) - BADGE_INSET - frame[3]);
  return dx || dy ? [dx, dy] : null;
}
// 小視窗本體在畫布上的位置 [x, y, w, h]（P.grow 從這裡長出來）
export const pipRect = (shift) => [PIP_BODY[0] + (shift?.[0] || 0), PIP_BODY[1] + (shift?.[1] || 0), PIP_BODY[2] - PIP_BODY[0], PIP_BODY[3] - PIP_BODY[1]];
// STEP 膠囊和小節角標重複（「設定錄影資料夾」vs「STEP 1｜設定錄影資料夾、新增專案」）：去掉「STEP N」與標點後，一邊包含另一邊
const stepCore = (s) => String(s).replace(/STEP\s*\d+/gi, '').replace(/[\s｜|、，,。：:．.]/g, '');
export const dupStep = (text, name) => { const a = stepCore(text), b = stepCore(name); return a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)); };
// 素材像素 [x, y, w, h] → stage（沒有運鏡時的畫面座標）
const stageOf = (G, [x, y, w, h]) => [G.left + (x - (G.ox || 0)) * G.kx, G.top + (y - (G.oy || 0)) * G.ky, w * G.kx, h * G.ky];
export { stageOf as toStage };
// stage 矩形 → 畫面（cam＝那一刻的運鏡 { z, x, y }）
export const toScreen = (r, c) => [c.x + c.z * r[0], c.y + c.z * r[1], c.z * r[2], c.z * r[3]];
// 卡片寬度估算：全形 40px、半形 24px（偏保守），加圖示與內距、框線
export const textPx = (s) => [...String(s)].reduce((a, ch) => a + (ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) <= 0x7e ? CALLOUT.half : CALLOUT.full), 0);
export const cardWidth = (text, hasIcon) => CALLOUT.border * 2 + (hasIcon ? CALLOUT.padL + CALLOUT.icon + CALLOUT.iconGap : CALLOUT.padPlain) + textPx(text) + CALLOUT.padR;

const xyxy = (r) => [r[0], r[1], r[0] + r[2], r[1] + r[3]];
const grow = (b, d) => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
// 箭頭（m.arrows 的一支）占的畫面範圍 x1, y1, x2, y2：箭尖、箭尾、三角形兩角，外擴到箭尖指的那一點
const arrowBox = (a) => { const q = [a.tip, a.tail, a.c1, a.c2]; return grow([Math.min(...q.map((p) => p[0])), Math.min(...q.map((p) => p[1])), Math.max(...q.map((p) => p[0])), Math.max(...q.map((p) => p[1]))], ARROW.gap); };
const hits = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const inSafe = (b, S = SAFE) => b[0] >= S[0] - 1e-6 && b[1] >= S[1] - 1e-6 && b[2] <= S[2] + 1e-6 && b[3] <= S[3] + 1e-6;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ri = (v) => Math.round(v);
const safeWhy = (b, S = SAFE) => `超出安全區（x ${S[0]}–${S[2]}、y ${S[1]}–${S[3]}；卡片 ${ri(b[0])}–${ri(b[2])}, ${ri(b[1])}–${ri(b[3])}）`;

// 說明卡位置：R＝紅框矩形（畫面座標 [x, y, w, h]）、w＝估算卡寬、side＝指定或 null、avoid＝[{ box: [x1,y1,x2,y2], why }]（已只留時間重疊的）
// → { side, card: [x1,y1,x2,y2], anchor, x, top, lead: { d, dot } } 或 { fail: { right: [原因…], … } }
export function placeCallout({ R, w, side = null, avoid = [], F = LAND }) {
  const H = CALLOUT.h, SAFE = F.safe;
  const cy = R[1] + R[3] / 2, cx = R[0] + R[2] / 2;
  const pos = (sd) => {
    if (sd === 'right' || sd === 'left') {
      const T = clamp(cy - H / 2, SAFE[1], SAFE[3] - H);
      const L = sd === 'right' ? R[0] + R[2] + CALLOUT.gap : R[0] - CALLOUT.gap - w;
      return { sd, L, T, C: L + w / 2 };
    }
    const T = sd === 'bottom' ? R[1] + R[3] + CALLOUT.gapV : R[1] - CALLOUT.gapV - H;
    const C = w / 2 > (SAFE[2] - SAFE[0]) / 2 ? cx : clamp(cx, SAFE[0] + w / 2, SAFE[2] - w / 2);
    return { sd, L: C - w / 2, T, C };
  };
  const why = (p) => {
    const b = [p.L, p.T, p.L + w, p.T + H];
    const r = inSafe(b, SAFE) ? [] : [safeWhy(b, SAFE)];
    for (const a of avoid) if (hits(b, a.box) && !r.includes(a.why)) r.push(a.why);
    return r;
  };
  const fail = {};
  const order = side ? [side, ...SIDES.filter((x) => x !== side)] : SIDES;
  for (const sd of order) {
    const p = pos(sd), r = why(p);
    if (r.length) { fail[sd] = r; continue; }
    if (side && sd !== side) return { fail, alt: sd };
    return { side: sd, ...finishCallout(R, p, w, F.W) };
  }
  return { fail, alt: null };
}

function finishCallout(R, p, w, CW = 1920) {
  const H = CALLOUT.h, e = CALLOUT.edge, sd = p.sd;
  const x1 = R[0], y1 = R[1], x2 = R[0] + R[2], y2 = R[1] + R[3];
  let pts;
  if (sd === 'right' || sd === 'left') {
    const fx = sd === 'right' ? x2 : x1, cxEdge = sd === 'right' ? p.L : p.L + w;
    const a = Math.max(y1 + e, p.T + e), b = Math.min(y2 - e, p.T + H - e);
    if (a <= b) pts = [[fx, (a + b) / 2], [cxEdge, (a + b) / 2]];
    else {
      const y0 = (y1 + y2) / 2, mx = sd === 'right' ? cxEdge + CALLOUT.elbow : cxEdge - CALLOUT.elbow;
      pts = [[fx, y0], [mx, y0], [mx, y0 < p.T ? p.T : p.T + H]];
    }
  } else {
    const fy = sd === 'bottom' ? y2 : y1, cyEdge = sd === 'bottom' ? p.T : p.T + H;
    const x = clamp(p.C, x1 + e, x2 - e);
    if (Math.abs(x - p.C) <= w / 2 - e) pts = [[x, fy], [x, cyEdge]];
    else {
      const x0 = (x1 + x2) / 2, my = p.T + H / 2;
      pts = [[x0, fy], [x0, my], [x0 < p.C ? p.L : p.L + w, my]];
    }
  }
  pts = pts.map(([x, y]) => [ri(x), ri(y)]);
  const d = pts.map(([x, y], k) => `${k ? 'L' : 'M'}${x} ${y}`).join(' ');
  const anchor = sd === 'right' ? 'left' : sd === 'left' ? 'right' : 'center';
  const x = anchor === 'left' ? ri(p.L) : anchor === 'right' ? ri(CW - (p.L + w)) : ri(p.C);
  return { card: [p.L, p.T, p.L + w, p.T + H], anchor, x, top: ri(p.T), lead: { d, dot: pts[0] } };
}

// 箭頭位置：P＝目標點（畫面座標）、from＝指定方向或 null、avoid＝[{ box, why }]（卡片、膠囊，已外擴）、rings＝[{ box, why }]（紅框矩形，線上 ±2px 不能碰）、pip＝子母畫面禁入區或 null
// → { ok: true, from, len, tip, base, tail, c1, c2, u, alt（指定方向放不下時，放得下的那個）, why } 或 { ok: false, why: { ne: [原因…], … } }
export function placeArrow({ P, from = null, avoid = [], rings = [], pip = null, F = LAND }) {
  const SAFE = F.safe;
  const order = from ? [from, ...AUTO_DIRS.filter((d) => d !== from)] : AUTO_DIRS;
  const fail = {};
  for (const d of order) {
    let first = null;
    for (const L of ARROW.lens) {
      const g = arrowShape(P, d, L);
      const r = [];
      const out = (q) => q[0] < SAFE[0] || q[0] > SAFE[2] || q[1] < SAFE[1] || q[1] > SAFE[3];
      const inBox = (q, b) => q[0] >= b[0] && q[0] <= b[2] && q[1] >= b[1] && q[1] <= b[3];
      if (g.pts.some(out)) r.push('超出安全區');
      if (pip && g.pts.some((q) => inBox(q, pip))) r.push(F.pipWhy);
      for (const a of avoid) if (g.pts.some((q) => inBox(q, a.box)) && !r.includes(a.why)) r.push(a.why);
      for (const a of rings) {
        const o = grow(a.box, ARROW.ring), i = grow(a.box, -ARROW.ring);
        if (g.pts.some((q) => inBox(q, o) && !(i[0] < i[2] && i[1] < i[3] && q[0] > i[0] && q[0] < i[2] && q[1] > i[1] && q[1] < i[3])) && !r.includes(a.why)) r.push(a.why);
      }
      if (!r.length) return { ok: true, from: d, len: L, ...g, alt: from && d !== from ? d : null, why: fail };
      if (!first) first = r;
    }
    fail[d] = first;
  }
  return { ok: false, why: fail };
}

function arrowShape(P, d, L) {
  const u = DIRS[d], n = [-u[1], u[0]];
  const at = (k, m = 0) => [P[0] + u[0] * k + n[0] * m, P[1] + u[1] * k + n[1] * m];
  const tip = at(ARROW.gap), base = at(ARROW.gap + ARROW.head), tail = at(ARROW.gap + L);
  const c1 = at(ARROW.gap + ARROW.head, ARROW.head / 2), c2 = at(ARROW.gap + ARROW.head, -ARROW.head / 2);
  const pts = [tip, c1, c2];
  for (let k = ARROW.gap + ARROW.head; k <= ARROW.gap + L + 1e-6; k += ARROW.sample) pts.push(at(k, ARROW.halfW), at(k, -ARROW.halfW));
  pts.push(at(ARROW.gap + L, ARROW.halfW), at(ARROW.gap + L, -ARROW.halfW));
  const r2 = (q) => q.map((v) => +v.toFixed(2));
  // 畫出來的形狀（069）：箭頭三角形＋由粗漸細的箭身，一個多邊形；碰撞照舊用 pts（halfW 取樣）
  const kb = ARROW.gap + ARROW.head, kt = ARROW.gap + L;
  const body = [tip, c1, at(kb, ARROW.baseW), at(kt, ARROW.tailW), at(kt, -ARROW.tailW), at(kb, -ARROW.baseW), c2].map((q) => r2(q).join(',')).join(' ');
  return { u, tip: r2(tip), base: r2(base), tail: r2(tail), c1: r2(c1), c2: r2(c2), body, pts };
}

// STEP 膠囊的編號狀態：整份 plan.json 一個，依段落起點順序傳給每個 media 段
export const newStepState = () => ({ n: 0, byText: new Map(), last: null });

// ---------- 第一輪：欄位檢查（時間還沒定案）----------

export function checkMediaSeg(seg, { projectDir, probe = probeMedia, err, warn }) {
  const src = typeof seg.src === 'string' ? seg.src.trim().replace(/\\/g, '/').replace(/^\.\//, '') : '';
  if (!src || !MEDIA_DIRS.some((d) => src.startsWith(d)) || src.split('/').includes('..')) {
    err(`src 要寫專案資料夾裡 assets/screen/ 或 assets/images/ 底下的檔案，例如 "assets/screen/操作示範.mp4"，現在是 ${JSON.stringify(seg.src)}`);
    return null;
  }
  const ext = path.extname(src).toLowerCase();
  const kind = VIDEO_EXT.includes(ext) ? 'video' : IMAGE_EXT.includes(ext) ? 'image' : null;
  if (!kind) { err(`src：「${ext || '沒有副檔名'}」不支援 → 影片用 ${VIDEO_EXT.join(' ')}，圖片用 ${IMAGE_EXT.join(' ')}`); return null; }
  if (!projectDir) { err('media 段要知道專案資料夾：build 加 --project projects/<專案>'); return null; }
  const abs = path.join(projectDir, ...src.split('/'));
  if (!fs.existsSync(abs)) {
    const have = MEDIA_DIRS.flatMap((d) => listDir(projectDir, d));
    err(`src：找不到 ${src} → 檔名要和專案的 assets/ 資料夾裡一模一樣（現有：${have.join('、') || 'assets/screen/、assets/images/ 都是空的'}）`);
    return null;
  }
  let info;
  try { info = probe(abs); } catch (e) { err(`src：${e.message}`); return null; }
  if (!info.width || !info.height) { err(`src：${src} 讀不到畫面（不是影片或圖片）`); return null; }
  if (kind === 'video' && !(info.duration > 0)) { err(`src：${src} 讀不到影片長度`); return null; }
  // 073 錄影檔自帶黑邊：記下黑邊裡的畫面（info.content），版面、角標、小視窗都照它排（mediaGeometry）
  if (kind === 'video') { const box = blackBars(abs, info, path.join(projectDir, 'work', 'hyperframes', '.cache', 'media-bars.json')); if (box) info = { ...info, content: box }; }
  // 裁切（crop）：手機畫面預設裁掉狀態列與導覽列；和黑邊取交集（座標照舊寫素材原尺寸的像素）
  {
    let c = null, how = null;
    if (seg.crop === false) c = null;
    else if (Array.isArray(seg.crop)) {
      const [x, y, w, h] = seg.crop;
      if (seg.crop.length !== 4 || ![x, y, w, h].every(isNum) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > info.width + 0.5 || y + h > info.height + 0.5) err(`crop 要寫 [x, y, w, h]（素材原尺寸的像素，只留這一塊；${info.width}×${info.height} 以內），不裁寫 false，現在是 ${JSON.stringify(seg.crop)}`);
      else { c = [x, y, x + w, y + h]; how = 'crop'; }
    } else if (seg.crop != null) err(`crop 只能是 [x, y, w, h] 或 false（手機直式畫面不寫就自動裁掉狀態列與導覽列），現在是 ${JSON.stringify(seg.crop)}`);
    else { c = phoneCrop(info); how = c ? 'phone' : null; }
    if (c) {
      const b = info.content || [0, 0, info.width, info.height];
      const box = [Math.max(b[0], c[0]), Math.max(b[1], c[1]), Math.min(b[2], c[2]), Math.min(b[3], c[3])];
      if (box[2] - box[0] > 8 && box[3] - box[1] > 8) info = { ...info, content: box, crop: { how, bars: info.content || null } };
    }
  }

  // 有說明卡、聚光燈、箭頭時畫面要停住對準：圖片預設不慢推
  const hasAnn = ANN_KEYS.some((k) => Array.isArray(seg[k]) && seg[k].length > 0);
  const m = { src, abs, kind, ext, info, in: 0, speed: 1, fit: 'contain', volume: null, enter: 'fade', exit: 'fade', kenburns: kind === 'image' && !hasAnn, hasAnn };
  if (seg.in != null) {
    if (kind === 'image') warn('in：圖片沒有起點，已忽略');
    else if (!isNum(seg.in) || seg.in < 0) err(`in 要是 ≥ 0 的秒數（錄影從第幾秒開始播），現在是 ${JSON.stringify(seg.in)}`);
    else if (seg.in >= info.duration) err(`in：第 ${seg.in}s 已經超過錄影長度 ${info.duration}s`);
    else m.in = r3(seg.in);
  }
  if (seg.speed != null) {
    if (kind === 'image') warn('speed：圖片沒有速度，已忽略');
    else if (!isNum(seg.speed) || seg.speed < 0.5 || seg.speed > 4) err(`speed 要是 0.5–4 的數字（2＝兩倍速），現在是 ${JSON.stringify(seg.speed)}`);
    else m.speed = seg.speed;
  }
  if (seg.out != null) {
    if (kind === 'image') warn('out：圖片沒有終點，已忽略');
    else if (seg.speed != null) err('out 和 speed 擇一：寫 out 時速度由 (out−in)÷段長自動算');
    else if (!isNum(seg.out) || seg.out <= m.in || seg.out > info.duration + 1e-6) err(`out 要是比 in（${m.in}s）大、不超過錄影長度 ${info.duration}s 的秒數（錄影播到第幾秒），現在是 ${JSON.stringify(seg.out)}`);
    else m.out = r3(seg.out);
  }
  if (seg.fit != null) {
    if (!['contain', 'cover'].includes(seg.fit)) err(`fit 只能是 "contain"（整張看得到，放在字幕帶上方）或 "cover"（鋪滿畫面、多的裁掉），現在是 ${JSON.stringify(seg.fit)}`);
    else m.fit = seg.fit;
  }
  if (seg.badge != null && seg.badge !== false) err(`badge 只能寫 false（這段先不顯示右上角的小節角標），現在是 ${JSON.stringify(seg.badge)} → 改成 false，或刪掉（＝照常顯示）`);
  if (seg.pip != null && typeof seg.pip !== 'boolean') err(`pip 只能寫 true（右下角子母畫面露臉；直式預設）或 false（整段不露臉；橫式預設），現在是 ${JSON.stringify(seg.pip)}`);
  if (seg.volume != null) {
    if (!isNum(seg.volume) || seg.volume < -60 || seg.volume > 12) err(`volume 要寫 null（靜音，預設）或 −60～+12 的 dB 數字（保留素材原聲），現在是 ${JSON.stringify(seg.volume)}`);
    else if (kind === 'image' || !info.hasAudio) warn(`volume：${kind === 'image' ? '圖片' : `${src} 本身`}沒有聲音，已忽略`);
    else m.volume = r3(seg.volume);
  }
  // 定格：整段停在素材第 hold 秒那一格，build 抽成一張圖、當圖片放（標註、放大鏡、運鏡照常）
  if (seg.hold != null) {
    if (kind === 'image') warn('hold：圖片本來就不動，已忽略');
    else if (!isNum(seg.hold) || seg.hold < 0 || seg.hold >= info.duration) err(`hold 要是 0 到錄影長度 ${info.duration}s 之間的秒數（定格在錄影第幾秒那一格），現在是 ${JSON.stringify(seg.hold)}`);
    else {
      if (['in', 'out', 'speed', 'volume'].some((k) => seg[k] != null)) warn('hold：定格不播放，in／out／speed／volume 已忽略');
      Object.assign(m, { hold: r3(seg.hold), in: 0, out: null, speed: 1, volume: null, kenburns: false });
    }
  }
  // 同一段裡變速、定格：at 要等字幕時間才算得出來，這裡只檢查形狀（validateMedia 算成 m.retime）
  if (seg.retime != null) {
    if (kind === 'image') warn('retime：圖片不用變速，已忽略');
    else if (!Array.isArray(seg.retime) || seg.retime.length < 2 || !seg.retime.every((k) => k && typeof k === 'object' && !Array.isArray(k) && k.at != null && isNum(k.src))) err(`retime 要寫 [{ "at": "#N@詞", "src": 秒數 }, …]，至少 2 點（講到 at 時錄影在第 src 秒），現在是 ${JSON.stringify(seg.retime)}`);
    else if (['in', 'out', 'speed', 'hold'].some((k) => seg[k] != null)) err('retime 和 in／out／speed／hold 擇一：每個點已經寫了錄影在第幾秒 → 拿掉 in／out／speed／hold');
    else {
      const badSrc = seg.retime.find((k) => k.src < 0 || k.src > info.duration + 1e-6);
      if (badSrc) err(`retime：src ${badSrc.src} 超出錄影長度 ${info.duration}s（要是錄影的第幾秒）`);
      else {
        if (seg.volume != null) warn('retime：變速段不保留原聲，volume 已忽略');
        Object.assign(m, { retimeRaw: seg.retime, in: 0, out: null, speed: 1, volume: null });
      }
    }
  }
  for (const k of ['enter', 'exit']) {
    if (seg[k] == null) continue;
    const ok = k === 'enter' ? [...TRANSITIONS, ...ENTER_ONLY] : TRANSITIONS;
    if (!ok.includes(seg[k])) err(`${k} 只能是 ${ok.map((x) => `"${x}"`).join('、')}，現在是 ${JSON.stringify(seg[k])}`);
    else if (seg[k] === 'tape' && kind !== 'image') err('enter "tape"（紙膠帶貼上）只給圖片用 → 錄影改 "zoom" 或 "fade"');
    else if (seg[k] === 'tape' && m.fit === 'cover') err('enter "tape" 要配 fit "contain"（截圖縮小貼在背景上；cover 鋪滿畫面沒地方貼）→ 拿掉 fit 或換 enter');
    else if (seg[k] === 'tilt' && m.fit === 'cover') err('enter "tilt"（斜躺擺平）要配 fit "contain"（斜躺的是一塊面板；cover 鋪滿畫面，斜躺時四邊會露出黑底）→ 拿掉 fit 或換 enter');
    else m[k] = seg[k];
  }
  // 071 switches：false＝這段錄影不做換畫面疊化（偵測錯了、或想要硬切）
  if (seg.switches !== undefined) {
    if (seg.switches !== false) err(`switches 只能寫 false（這段錄影換畫面時不疊化），現在是 ${JSON.stringify(seg.switches)} → 改成 false，或刪掉（＝自動找）`);
    else m.noSwitch = true;
  }
  // 069 caption：tape 截圖下方一行字（網址）
  if (seg.caption != null) {
    const c = seg.caption, ok = c && typeof c === 'object' && !Array.isArray(c);
    const text = ok && typeof c.text === 'string' ? c.text.trim() : '';
    if (seg.enter !== 'tape') err('caption（截圖下方一行字）只給 enter "tape" 的圖片用 → 加 "enter": "tape"，或拿掉 caption');
    else if (!ok || Object.keys(c).some((k) => !['text', 'at', 'icon'].includes(k))) err(`caption 要寫 { "text": "…", "at": "#N@詞", "icon": "link" }（at、icon 選填），現在是 ${JSON.stringify(c)} → 照這個格式改`);
    else if (!text || /[\r\n]/.test(text) || textWidth(text) > CAPTION.maxLen) err(`caption.text 要寫一行、1–${CAPTION.maxLen} 字（網址或一句說明，半形字算半個），現在是 ${JSON.stringify(c.text)} → 改短`);
    else m.caption = { text, icon: c.icon ?? 'link', at: c.at ?? null };
  }
  if (seg.kenburns != null) {
    if (typeof seg.kenburns !== 'boolean') err(`kenburns 只能寫 true 或 false，現在是 ${JSON.stringify(seg.kenburns)}`);
    else if (seg.kenburns && hasAnn) warn('kenburns：有 callouts／spot／arrows 時不做慢推（標註要對準不動的畫面），已忽略');
    else m.kenburns = seg.kenburns;
  }
  // 起始鏡位（055 Q2）：形狀在這裡驗，座標範圍等畫面幾何定了在 validateMedia 驗
  m.startBox = null;
  if (seg.start != null) {
    if (!Array.isArray(seg.start) || seg.start.length !== 4 || !seg.start.every(isNum) || seg.start[2] <= 0 || seg.start[3] <= 0) err(`start 要寫 [x, y, w, h]（第一格就推在這一塊；素材本身的像素座標，用 media.mjs frame --grid 讀），現在是 ${JSON.stringify(seg.start)}`);
    else m.startBox = seg.start;
  }
  m.projectDir = projectDir;   // 讀 work/media/<檔名>/events.json、work/media/notes/（055 檢查）
  for (const k of ['moves', 'marks', 'lens', 'callouts', 'spot', 'steps', 'arrows']) if (seg[k] != null && !Array.isArray(seg[k])) err(`${k} 要寫成陣列（[{ … }, { … }]）`);
  // 等待卡的說明（wait）：1–2 行，「｜」或換行分行；false＝不要等待卡
  m.waitOff = seg.wait === false; m.waitLines = null;
  if (seg.wait != null && seg.wait !== false) {
    const lines = typeof seg.wait === 'string' ? seg.wait.split(/[｜\n]/).map((x) => x.trim()).filter(Boolean) : [];
    if (typeof seg.wait !== 'string' || !lines.length || lines.length > 2 || lines.some((x) => visibleLen(x) > WAIT.maxLen)) err(`wait 要寫在等什麼：1–2 行、用「｜」分行、每行 1–${WAIT.maxLen} 字（例 "AI 逐張辨識收據｜寫入 Excel"），或 false（不要等待卡），現在是 ${JSON.stringify(seg.wait)}`);
    else if (kind !== 'video') warn('wait：等待卡只給錄影的快轉用，圖片沒有，已忽略');
    else m.waitLines = lines;
  }
  // 轉檔尺寸（只縮不放；yuv420p 要偶數）
  const fsx = Math.min(1, MAX_FILE[0] / info.width, MAX_FILE[1] / info.height);
  m.file = kind === 'video' ? { w: even(info.width * fsx), h: even(info.height * fsx) } : { w: info.width, h: info.height };
  m.file.sx = m.file.w / info.width; m.file.sy = m.file.h / info.height;
  if (m.hold != null) m.kind = 'image';
  return m;
}

// ---------- 第二輪：時間定案後 ----------

// 回傳 { summary（--check 報告那一列的括號內文字）, json（--check --json 的 items[].out.annotations）}，契約 specs/contracts/media.md §4.1
// 「0–5s ×2、5–8s 定格、8–12s ×1」：回報與分鏡表用
export function retimeText(r) {
  const t = (v) => String(Math.round(v * 10) / 10);
  return r.speeds.map((sp, i) => `${t(r.knots[i][0])}–${t(r.knots[i + 1][0])}s ${sp === 0 ? '定格' : `×${sp}`}`).join('、');
}
// 段內第幾秒 ↔ 素材第幾秒；圖片沒有
export function sourceKnots(m, len) {
  if (m.retime) return m.retime.knots;
  if (m.hold != null) return [[0, m.hold], [len, m.hold]];
  if (m.kind !== 'video') return null;
  return [[0, m.in], [len, r3(m.in + len * m.speed)]];
}

// 素材帳本：這段用到素材的哪一段 [起, 迄]（秒）。圖片、定格沒有長度，回 null
function usedRange(it, nextStart) {
  const m = it.media;
  if (!m || m.kind !== 'video' || m.hold != null) return null;
  if (m.retime) { const v = m.retime.knots.map((k) => k[1]); return [Math.min(...v), Math.max(...v)]; }
  // 疊化時前段會多播一點，那不算「用了」：算到下一段開始
  const end = nextStart != null ? Math.min(it.end, nextStart) : it.end;
  const k = sourceKnots(m, r3(end - it.start));
  return k ? [k[0][1], k[k.length - 1][1]] : null;
}
// 同一段素材放了兩次（≥ 1 秒）：items 依起點排序；回傳 [{ it, other, src, from, to }]。圖片：不相鄰的兩段用同一張也算
export const OVERLAP_MIN = 1;
export function mediaOverlaps(items) {
  const list = items.filter((x) => x.type === 'media' && x.media);
  const out = [];
  list.forEach((it, i) => {
    const r = usedRange(it, list[i + 1]?.start);
    for (let j = 0; j < i; j++) {
      const o = list[j];
      if (o.media.src !== it.media.src) continue;
      if (it.media.kind === 'image' && it.media.hold == null) {
        if (o.media.kind === 'image' && o.media.hold == null && o.end < it.start - 0.1) { out.push({ it, other: o, src: it.media.src, from: null, to: null }); break; }
        continue;
      }
      const q = usedRange(o, list[j + 1]?.start);
      if (!r || !q) continue;
      const a = Math.max(r[0], q[0]), b = Math.min(r[1], q[1]);
      if (b - a >= OVERLAP_MIN - 1e-6) { out.push({ it, other: o, src: it.media.src, from: r3(a), to: r3(b) }); break; }
    }
  });
  return out;
}
const SHOWN_EXT = [...VIDEO_EXT, ...IMAGE_EXT];
// assets/screen/、assets/images/ 用了幾個、哪些沒用到（--review 印）
export function assetUsage(projectDir, scenes) {
  const used = new Set((scenes || []).filter((x) => x?.type === 'media' && x.src).map((x) => String(x.src).replace(/\\/g, '/').replace(/^\.\//, '')));
  const one = (dir) => {
    const all = listDir(projectDir, dir).filter((f) => SHOWN_EXT.includes(path.extname(f).toLowerCase()));
    return { total: all.length, used: all.filter((f) => used.has(f)).length, unused: all.filter((f) => !used.has(f)).map((f) => path.basename(f)) };
  };
  return { screen: one('assets/screen/'), images: one('assets/images/') };
}

const BADGE_WHY = '壓到右上角的小節角標';   // 說明卡、箭頭的位置避開小節角標時的理由
export function validateMedia(it, { cues, tm, pipAt = () => false, icons = null, steps: stepState = null, canvas = null, badge = null, frame = null, screenBg = 'black', waitLead = WAIT.lead, seamIn = null, xout = null, err, warn }) {
  const m = it.media, seg = it.seg;
  m.bg = screenBg === 'white' ? 'white' : 'black';   // 070 錄影四周的底色（tape 的紙底不受影響）
  const s = it.start, e = it.end;
  const W = m.info.width, H = m.info.height;

  // 版式：直式時講者面板（下半）在不在決定可見區（FR-080）；橫式＝原本的常數
  const cv = canvas || it.canvas || null;
  let F = m.frame = mediaFrame(cv, { panel: [s, (s + e) / 2, e - 0.01].some((t) => pipAt(t)) });
  // 右側步驟清單：錄影改放左邊、清單卡的位置（條數決定高度；有講者小視窗時在小視窗上方）
  const sd = seg.side;
  m.side = null;
  if (sd != null) {
    const n = Array.isArray(sd?.items) ? sd.items.length : 0;
    if (F.format === 'portrait') err('side（右側步驟清單）只在橫式用：直式畫面放不下左右兩欄 → 拿掉 side');
    else if (m.fit === 'cover') err('side 要配 fit "contain"（cover 鋪滿畫面，右邊沒有空位）→ 拿掉 fit 或拿掉 side');
    else if (!sd || typeof sd !== 'object' || Array.isArray(sd)) err(`side 要寫成 { "title": "…", "items": [{ "at": "#N@詞", "text": "…" }] }，現在是 ${JSON.stringify(sd)}`);
    else if (n < 1 || n > SIDE.maxItems) err(`side.items 要寫 1–${SIDE.maxItems} 條 [{ "at": "#N@詞", "text": "…" }]，現在是 ${JSON.stringify(sd.items)}`);
    else {
      const pipOn = [s, (s + e) / 2, e - 0.01].some((t) => pipAt(t));
      const bottom = pipOn ? SIDE.pipBottom : SIDE.bottom, h = SIDE.bar + n * SIDE.row + 2 * SIDE.pad;
      if (h > bottom - SIDE.top) err(`side 有 ${n} 條放不下（${pipOn ? '有講者小視窗，清單在小視窗上方，' : ''}最多 ${Math.floor((bottom - SIDE.top - SIDE.bar - 2 * SIDE.pad) / SIDE.row)} 條）→ 合併幾條`);
      else {
        const box = [SIDE.x, Math.round(SIDE.top + (bottom - SIDE.top - h) / 2), SIDE.w, h];
        m.side = { title: '', items: [], box };
        F = m.frame = { ...F, view: { contain: SIDE.view, cover: SIDE.view }, focus: SIDE.view, avoid: [...(F.avoid || []), { box: [box[0], box[1], box[0] + box[2], box[1] + box[3]], why: '壓到右側步驟清單' }] };
      }
    }
  } else if (it.enterFx === 'tape' && F.format === 'portrait') {
    warn('enter "tape" 只在橫式用（直式畫面太窄，縮小貼上看不清楚）→ 這段改用 "zoom" 進場');
    it.enterFx = 'zoom';
  } else if (it.enterFx === 'tape') {
    let v = m.caption ? CAPTION.view : TAPE.view;
    // 072（作者：「圖片可以往左，不需要被右下壓住，可以適當縮小」）：有講者小視窗時截圖區右緣停在小視窗禁入區左邊 TAPE_PIP_GAP
    //   （截圖往左、太寬才縮小；下方的字跟著截圖置中）
    const pipOnSeg = it.pipPieces ? it.pipPieces.length > 0 : [s, (s + e) / 2, e - 0.01].some((t) => pipAt(t));
    if (pipOnSeg) v = [v[0], v[1], Math.min(v[2], PIP_ZONE[0] - TAPE_PIP_GAP - v[0]), v[3]];
    F = m.frame = { ...F, view: { ...F.view, contain: v }, focus: v };
  } else if (F.format !== 'portrait' && m.fit !== 'cover' && W / H < 0.8) {
    warn(`直式錄影（${W}×${H}）在橫式影片只佔中間一條、兩邊空著 → 加 "side": { "title": "…", "items": [{ "at": "#N@詞", "text": "…" }] }：錄影靠左、右邊列步驟，講到哪一條亮哪一條`);
  }
  // 061 錄影畫面框：橫式全畫面的錄影、圖片（右側步驟清單、tape 各有自己的版面，不套）
  // 072 橫向素材的框照素材比例縮（fitWin）：看得到的錄影邊＝框邊，角標、子母畫面、標註安全區都照縮好的框
  if (frame && F.format !== 'portrait' && !m.side && it.enterFx !== 'tape') F = m.frame = framedView({ ...frame, win: fitWin(frame.win, m.info, m.fit) });
  // 畫面位置（stage 座標＝沒有運鏡時的畫面座標：橫式 1920×1080、直式 1080×1920）
  const G = m.geo = mediaGeometry(m.info, m.fit, F, { top: m.kind === 'image' && m.fit === 'cover' });
  // 子母畫面移進錄影裡（右側步驟清單：錄影靠左，小視窗在清單下面；tape：圖片貼在全幕背景上，小視窗和全畫面段一樣在畫布右下）
  const hasPip = it.pipPieces ? it.pipPieces.length > 0 : [s, (s + e) / 2, e - 0.01].some((t) => pipAt(t));
  m.pipShift = F.format !== 'portrait' && hasPip && !m.side && it.enterFx !== 'tape' ? pipShift(G, F.win ? { ...frame, win: F.win } : null) : null;
  if (m.pipShift) {
    const [dx, dy] = m.pipShift;
    F = m.frame = { ...F, pip: [F.pip[0] + dx, F.pip[1] + dy, F.pip[2] + dx, F.pip[3] + dy], lens: { ...F.lens, pipLeft: F.lens.pipLeft + dx } };
  }
  const [VX, VY, VW, VH] = F.view[m.fit], [FX, FY, FW, FH] = F.focus;
  const toStage = (b) => stageOf(G, b);
  // 後面各節拆成收 mc 的小函式（032 C10）：段落、素材、畫面位置與共用的換算都放這裡，各節算出來的再掛回 mc。
  // 順序不能換：後面的節讀前面寫在 m 上的值（pieces、cams、marks、lenses…），✖／⚠ 的先後也照這個順序
  const mc = { it, m, seg, sd, s, e, seamIn, xout, W, H, F, G, VX, VY, VW, VH, FX, FY, FW, FH, toStage, cues, tm, pipAt, icons, stepState, badge, waitLead, err, warn };

  mediaPieces(mc);
  Object.assign(mc, mediaHelpers(mc));        // tAt、inSeg、boxOf、keysOk
  mediaRetime(mc);
  Object.assign(mc, mediaSource(mc));         // srcAt、segAt、ev（events.json）、markScrolls、stopSpans（055）
  mediaRedact(mc);
  mediaSideItems(mc);
  if (m.caption) mediaCaption(mc);
  Object.assign(mc, mediaMoves(mc));          // camAt、moving
  mc.marks = parseMarks(mc);
  liveMarks(mc);
  fitMarks(mc);
  redactEdges(mc);
  mc.callouts = parseCallouts(mc);
  shareMarks(mc);
  keepMarks(mc);
  markRects(mc);
  zoomCenter(mc);
  mediaLenses(mc);
  Object.assign(mc, mediaSteps(mc));          // stepList、capAt、capsule
  Object.assign(mc, annotationHelpers(mc));   // ov、camErr、cutWarn、lensAt、pipOn、scrBox、offScreen、markBoxes…
  capsuleSide(mc);
  placeCallouts(mc);
  mediaSpots(mc);
  mc.dropped = mediaArrows(mc);
  placeStepTags(mc);
  capsuleCollisions(mc);
  badgeCollisions(mc);
  mediaWaits(mc);
  mediaGuards(mc);
  return mediaReport(mc);
}

// validateMedia 的一節：錄影切成幾片（m.pieces；out 換算速度 m.speed）
function mediaPieces({ it, m, s, e, tm, err, warn }) {
  // 錄影片段：接點（cut）切開，檔案的第 t 秒＝素材的第 t×speed 秒
  if (m.kind === 'video' && !m.retimeRaw) {
    const r0 = tm.unmapStart(s), fl = flowOf(tm);
    const [rs, re] = it.rough0 || [r0, tm.unmapEnd(e)];
    // out：速度由素材起訖與段長算；段 ≤ 3 秒的快轉（跳過等待）可到 64 倍
    if (m.out != null) {
      const len = r3(fl(re) - fl(rs)), sp = r3((m.out - m.in) / len);
      if (sp < 0.5) err(`out：素材 ${m.in}–${m.out}s 只有 ${r3(m.out - m.in)}s，放進 ${len}s 的段要慢到 ×${sp}（下限 0.5）→ out 改大，或段落縮短`);
      else if (sp > WAIT.fast || (sp > 4 && len > WAIT.short)) err(`out：素材 ${m.in}–${m.out}s 放進 ${len}s 的段要 ×${sp}（一般上限 4；段 ≤ ${WAIT.short} 秒的快轉上限 ${WAIT.fast}）→ 拆成兩段、中間等待的部分另開一段短的快轉`);
      else {
        if (sp > 4) warn(`out：×${sp} 快轉 ${len}s（跳過等待）；確定畫面只是在等，不是要看的操作`);
        m.speed = sp;
      }
    }
    const fileDur = m.info.duration / m.speed;
    const pieces = splitAtJoins(s, e, tm, [], { stretch: false }).map((p) => ({ s: p.s, e: p.e, fms: r3(m.in / m.speed + (fl(p.ms) - fl(r0))) }));
    const need = r3(m.in + (fl(re) - fl(rs)) * m.speed);
    if (need > m.info.duration + 1 / FPS + 1e-6) {
      err(`素材 ${m.src} 長 ${m.info.duration}s；從第 ${m.in}s 起播 ${r3(fl(re) - fl(rs))}s${m.speed !== 1 ? `（×${m.speed}）` : ''} 要用到第 ${need}s → to 提早、in 改小，或 speed 改小`);
    }
    m.pieces = [];
    for (const p of pieces) {
      const room = r3(fileDur - 1 / FPS - p.fms);
      if (room <= 0.05) continue;
      m.pieces.push({ s: p.s, e: r3(Math.min(p.e, p.s + room)), fms: p.fms });
    }
  }
}

// validateMedia 共用的換算：時間（tAt、inSeg）、素材座標（boxOf）、欄位（keysOk）；寫錯就 err
function mediaHelpers({ s, e, cues, W, H, F, err }) {
  // 時間：#N／#Ne／+秒（本段起點後）
  const tAt = (v, what) => {
    const t = parseTime(v);
    if (t.error) { err(`${what}：${t.error}`); return null; }
    // 原文照 cli-005 §3.3：建議值＝寫的秒數 − 本段起點（算出來是負的就給格式範例）
    if (t.kind === 'abs') { const off = r3(t.sec - s); err(`${what}：不能寫絕對秒數「${t.raw}」→ 改成 "+${off >= 0 ? off : 3.2}"（本段起點後幾秒）或 "#N"（綁字幕句）`); return null; }
    if (t.kind === 'rel') return r3(s + t.off);
    const c = cueSeconds(t, cues);
    if (c.error) { err(`${what}：${c.error}`); return null; }
    return c.sec;
  };
  const inSeg = (t, what) => {
    if (t < s - 1e-6 || t > e + 1e-6) { err(`${what}（${fmt(t)}）不在這段 ${fmt(s)}–${fmt(e)} 裡 → 改成這段範圍內的句號或 +秒數`); return false; }
    return true;
  };
  const boxOf = (b, what) => {
    if (!Array.isArray(b) || b.length !== 4 || !b.every(isNum) || b[2] <= 0 || b[3] <= 0) {
      err(`${what} 要寫 [x, y, w, h]（素材本身的像素座標，用 media.mjs frame --grid 截格線圖讀），現在是 ${JSON.stringify(b)}`);
      return null;
    }
    const [x, y, w, h] = b;
    if (x < -2 || y < -2 || x + w > W + 2 || y + h > H + 2) {
      err(`${what} [${b.join(', ')}] 超出素材範圍 ${W}×${H} → 座標是素材原尺寸的像素（不是 ${F.W}×${F.H} 的畫面座標），用 media.mjs frame --grid 重讀`);
      return null;
    }
    const cx = Math.max(0, x), cy = Math.max(0, y);
    return [cx, cy, Math.min(W, x + w) - cx, Math.min(H, y + h) - cy];
  };
  const keysOk = (o, what, keys) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) { err(`${what} 要是物件`); return false; }
    let ok = true;
    for (const k of Object.keys(o)) if (!keys.includes(k)) { err(`${what}.${k}：沒有這個欄位（可用：${keys.join('、')}）`); ok = false; }
    return ok;
  };
  return { tAt, inSeg, boxOf, keysOk };
}

// validateMedia 的一節：同一段裡變速、定格（m.retime、m.pieces）
function mediaRetime({ it, m, s, e, tm, tAt, inSeg, err }) {
  // --- 同一段裡變速、定格（retime）：檔案就是這一段，長度＝段長，第 t 秒＝照 knots 內插的素材秒數 ---
  m.retime = null;
  if (m.kind === 'video' && m.retimeRaw) {
    const r0 = tm.unmapStart(s), fl = flowOf(tm);
    const [, re] = it.rough0 || [r0, tm.unmapEnd(e)];
    const len = r3(fl(re) - fl(r0));
    const pts = [];
    let bad = false, clipped = false;
    m.retimeRaw.forEach((k, i) => {
      if (clipped) return;
      const t = tAt(k.at, `retime[${i}].at`);
      if (t == null) { bad = true; return; }
      const rel = r3(fl(tm.unmapStart(t)) - fl(r0)), prev = pts[pts.length - 1];
      // 段被調短（剪輯台拖邊緣）：相對時間 +秒 超過段尾的點，改成段尾那一格，速度不變
      if (/^\+/.test(String(k.at)) && t > e + 1e-6 && prev && rel > prev[0]) {
        pts.push([len, r3(prev[1] + (k.src - prev[1]) * (len - prev[0]) / (rel - prev[0])), i]);
        clipped = true;
        return;
      }
      if (inSeg(t, `retime[${i}].at`)) pts.push([rel, r3(k.src), i]); else bad = true;
    });
    let ok = !bad;
    for (let i = 1; ok && i < pts.length; i++) {
      if (pts[i][0] <= pts[i - 1][0] + 0.05) { err(`retime[${pts[i][2]}].at 要比前一點晚 → 照講的順序寫，兩點至少隔 0.1 秒`); ok = false; }
      else if (pts[i][1] < pts[i - 1][1] - 1e-6) { err(`retime[${pts[i][2]}].src（${pts[i][1]}s）比前一點（${pts[i - 1][1]}s）小：錄影不能倒帶 → src 要一路變大，一樣＝定格`); ok = false; }
    }
    if (ok) {
      const knots = pts.map(([t, src]) => [t, src]);
      // 第一點之前、最後一點之後：正常速度；素材不夠就停在那一格
      if (knots[0][0] > 0.01) knots.unshift([0, r3(Math.max(0, knots[0][1] - knots[0][0]))]);
      const last = knots[knots.length - 1];
      if (last[0] < len - 0.01) knots.push([len, r3(Math.min(m.info.duration, last[1] + (len - last[0])))]);
      const speeds = [];
      for (let i = 1; i < knots.length; i++) {
        const dt = knots[i][0] - knots[i - 1][0], sp = r3((knots[i][1] - knots[i - 1][1]) / dt);
        speeds.push(sp);
        if (sp > 0 && sp < 0.25) err(`retime：第 ${r3(knots[i - 1][0])}–${r3(knots[i][0])} 秒要慢到 ×${sp}（下限 0.25，太慢畫面會一格一格跳）→ src 拉開，或改成定格（src 一樣）`);
        else if (sp > WAIT.fast || (sp > 16 && dt > WAIT.short + 1e-6)) err(`retime：第 ${r3(knots[i - 1][0])}–${r3(knots[i][0])} 秒要 ×${sp}（上限 ×16，${WAIT.short} 秒內的跳過等待可到 ×${WAIT.fast}）→ 多留一點時間給這段，或 src 改小`);
      }
      m.retime = { knots, speeds, len };
      m.pieces = splitAtJoins(s, e, tm, [], { stretch: false }).map((p) => ({ s: p.s, e: p.e, fms: r3(fl(p.ms) - fl(r0)) }));
    } else m.pieces = [];
  }
}

// ---------- 055：錄影的畫面事件與隱私筆記（media.mjs scan 寫的 events.json、盤點子代理寫的 work/media/notes/*.json）----------
const jsonCache = new Map();
function readJsonCached(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const hit = jsonCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.data;
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = null; }
  jsonCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
  return data;
}
// work/media/<檔名>/events.json（檔名去掉副檔名；和工具資料夾撞名時是完整檔名，同 lib/rough/scan.mjs）；沒掃過、分析失敗回 null
export function screenEventsOf(projectDir, src) {
  if (!projectDir || !src) return null;
  for (const d of [path.basename(src, path.extname(src)), path.basename(src)]) {
    const ev = readJsonCached(path.join(projectDir, 'work', 'media', d, 'events.json'));
    if (ev && !ev.failed && Array.isArray(ev.events)) return { events: ev.events, scrolls: ev.scrolls || [], waits: ev.waits || [] };
  }
  return null;
}
// 盤點筆記裡這個素材的 privacy：[{ from, to, box, what }]（錄影的秒數、素材像素；圖片或沒寫 from／to＝整段）。
// 錄影的筆記是一個物件、圖片一批是陣列，都用 file 對素材
export function privacyOf(projectDir, src) {
  if (!projectDir || !src) return [];
  const dir = path.join(projectDir, 'work', 'media', 'notes');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    const j = readJsonCached(path.join(dir, f));
    for (const n of Array.isArray(j) ? j : j ? [j] : []) {
      if (!n || String(n.file ?? '').replace(/\\/g, '/').replace(/^\.\//, '') !== src || !Array.isArray(n.privacy)) continue;
      for (const p of n.privacy) {
        if (p && Array.isArray(p.box) && p.box.length === 4 && p.box.every(isNum)) out.push({ from: isNum(p.from) ? p.from : null, to: isNum(p.to) ? p.to : null, box: p.box, what: String(p.what || '個資') });
      }
    }
  }
  return out;
}

// validateMedia 的一節（055）：段內時間 ↔ 錄影秒數（srcAt、segAt）、這支錄影的畫面事件（ev）、
// 最後一框多停的那 1 秒不能落進去的區間（stopSpans：捲動、retime 快轉、跳接；完成影片秒數）
const TM_ID = { unmapStart: (x) => x, map: (x) => x };
// 錄影的經過時間（rough 秒數 r0 → x）：補錄的變速段照新錄音的長度算（tm.flow），錄影照常速連續播
const flowOf = (tm) => (tm?.flow ? tm.flow : (x) => x);
const unflowOf = (tm) => (tm?.unflow ? tm.unflow : (y) => y);   // 沒有剪接表（單元測試）＝完成影片秒數就是 rough 秒數
function mediaSource({ m, s, e, tm: tm0 }) {
  const tm = tm0 || TM_ID;
  const r0 = tm.unmapStart(s), fl = flowOf(tm), unfl = unflowOf(tm);
  const segOf = (rel) => r3(tm.map(unfl(fl(r0) + rel)));
  const k = m.retime?.knots;
  const isRec = m.hold != null || m.kind === 'video';
  // 完成影片第 t 秒是錄影的第幾秒（圖片 null；定格＝hold）
  const srcAt = (t) => {
    if (m.hold != null) return m.hold;
    if (m.kind !== 'video') return null;
    const rel = fl(tm.unmapStart(t)) - fl(r0);
    if (!k) return r3(m.in + rel * m.speed);
    if (rel <= k[0][0]) return k[0][1];
    for (let i = 1; i < k.length; i++) if (rel <= k[i][0] + 1e-9) return isJump(k[i - 1], k[i]) && rel < k[i][0] - 1e-6 ? k[i - 1][1] : r3(k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (rel - k[i - 1][0]) / (k[i][0] - k[i - 1][0]));
    return k[k.length - 1][1];
  };
  // 錄影第 src 秒第一次出現在段裡的哪一刻（段外、定格、圖片回 null）
  const segAt = (src) => {
    if (m.hold != null || m.kind !== 'video') return null;
    let t = null;
    if (!k) { const rel = (src - m.in) / m.speed; if (rel >= -1e-6) t = segOf(rel); }
    else if (src >= k[0][1] - 1e-6) {
      if (src <= k[0][1] + 1e-6) t = segOf(k[0][0]);
      else for (let i = 1; i < k.length; i++) if (src <= k[i][1] + 1e-6 && k[i][1] > k[i - 1][1]) { t = segOf(k[i - 1][0] + (k[i][0] - k[i - 1][0]) * (src - k[i - 1][1]) / (k[i][1] - k[i - 1][1])); break; }
    }
    return t != null && t <= e + 1e-6 ? t : null;
  };
  const ev = isRec ? screenEventsOf(m.projectDir, m.src) : null;
  // 紅框用的捲動（HIDDEN_SCROLL：緊接在變化之後記到的捲動，起點往前推）
  // 直接切過去的那一小段（isJump）錄影沒有播出來，那一段的捲動不算（121）
  const skipped = k ? k.slice(1).map((x, i) => [k[i], x]).filter(([a, b]) => isJump(a, b)).map(([a, b]) => [a[1], b[1]]) : [];
  const played = (sc) => skipped.reduce((ps, [a, b]) => ps.flatMap(([f, t]) => [[f, Math.min(t, a)], [Math.max(f, b), t]].filter(([x, y]) => y - x > 0.05)), [[sc.from, sc.to]])
    .map(([from, to]) => ({ ...sc, from, to, px: sc.px * (to - from) / Math.max(1e-6, sc.to - sc.from) }));
  const markScrolls = (ev?.scrolls || []).flatMap(played).map((sc) => {
    const pre = ev.events.find((x) => x.t < sc.from && Math.abs(x.settled - sc.from) <= HIDDEN_SCROLL.near + 1e-6 && x.box && hits(xyxy(x.box), xyxy(sc.box)));
    return pre ? { ...sc, from: r3(Math.max(pre.t, sc.from - HIDDEN_SCROLL.back)) } : sc;
  });
  const stopSpans = [];
  if (m.kind === 'video' && m.hold == null) {
    const a0 = srcAt(s), b0 = srcAt(e);
    for (const sc of markScrolls) {
      if (Math.abs(sc.px) < MARK_SCROLL.px || sc.to <= a0 || sc.from >= b0) continue;
      stopSpans.push([segAt(Math.max(sc.from, a0)) ?? s, segAt(Math.min(sc.to, b0)) ?? e]);
    }
    if (k) m.retime.speeds.forEach((sp, i) => { if (sp > MARK_STOP.fast) stopSpans.push([segOf(k[i][0]), segOf(k[i + 1][0])]); });
    for (const p of (m.pieces || []).slice(1)) stopSpans.push([p.s, p.s]);
  }
  return { srcAt, segAt, segOf, ev, markScrolls, stopSpans };
}

// validateMedia 的一節：打碼（m.redact）
function mediaRedact({ m, seg, s, tm, keysOk, boxOf, tAt, inSeg, err, warn }) {
  // --- 打碼（redact）：框的座標換成轉出來的檔案尺寸，時間換成檔案的秒數，轉檔時燒進去 ---
  m.redact = [];
  if (Array.isArray(seg.redact)) {
    const r0 = tm.unmapStart(s), fl = flowOf(tm);
    const fileAt = (t) => (m.retime ? r3(fl(tm.unmapStart(t)) - fl(r0)) : r3(m.in / m.speed + (fl(tm.unmapStart(t)) - fl(r0))));
    seg.redact.forEach((rd, i) => {
      const what = `redact[${i}]`;
      if (!keysOk(rd, what, ['at', 'until', 'box'])) return;
      const box = boxOf(rd.box, `${what}.box`);
      if (!box) return;
      let at = null, until = null, t0 = null, t1 = null;
      if (m.kind === 'video' && m.hold == null) {
        if (rd.at != null) { const t = tAt(rd.at, `${what}.at`); if (t != null && inSeg(t, `${what}.at`)) { at = fileAt(t); t0 = t; } }
        if (rd.until != null) { const t = tAt(rd.until, `${what}.until`); if (t != null && inSeg(t, `${what}.until`)) { until = fileAt(t); t1 = t; } }
      } else if (rd.at != null || rd.until != null) warn(`${what}：這段畫面不會動，at／until 已忽略（整段都打碼）`);
      const sx = m.file.sx, sy = m.file.sy;
      m.redact.push({ i, at, until, t0, t1, src: box, box: [box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy].map((v) => Math.round(v)) });
    });
  } else if (seg.redact != null) err('redact 要寫成陣列（[{ "box": [x, y, w, h] }]）');
}

// validateMedia 的一節：右側步驟清單的標題與每一條（m.side）
function mediaSideItems({ m, sd, keysOk, tAt, inSeg, err, warn }) {
  // --- 右側步驟清單：標題、每一條的字與時間 ---
  if (m.side) {
    if (keysOk(sd, 'side', ['title', 'items'])) {
      const title = typeof sd.title === 'string' ? sd.title.trim() : '';
      if (!title || visibleLen(title) > SIDE.title) err(`side.title 要寫 1–${SIDE.title} 字（這一段在做什麼，例「配對手機」），現在是 ${JSON.stringify(sd.title)}`);
      m.side.title = title;
    }
    sd.items.forEach((x, i) => {
      const what = `side.items[${i}]`;
      if (!keysOk(x, what, ['at', 'text'])) return;
      const text = typeof x.text === 'string' ? x.text.trim() : '';
      if (!text || visibleLen(text) > SIDE.text) { err(`${what}.text 要寫 1–${SIDE.text} 字，現在是 ${JSON.stringify(x.text)} → 縮短`); return; }
      const at = tAt(x.at, `${what}.at`);
      if (at == null || !inSeg(at, `${what}.at`)) return;
      const prev = m.side.items[m.side.items.length - 1];
      if (prev && at <= prev.at + 1e-6) { err(`${what}.at（${fmt(at)}）要晚於前一條（${fmt(prev.at)}）→ 照講的順序排`); return; }
      if (prev && at - prev.at < SIDE.gap - 1e-6) warn(`${what} 和前一條只差 ${r3(at - prev.at)}s（< ${SIDE.gap}s）→ 亮起來馬上又換，合併成一條或把 at 往後挪`);
      m.side.items.push({ i, at, text });
    });
  }
}

// validateMedia 的一節：運鏡、慢推（m.cams、m.kb、m.kbTo；回傳 camAt(t)：那一刻的鏡頭、moving(a, b)：那段期間有沒有在動）
function mediaMoves({ m, seg, s, e, F, G, W, H, VX, VY, VW, VH, FX, FY, FW, FH, cues, toStage, keysOk, tAt, inSeg, boxOf, err, warn }) {
  // --- 運鏡 ---
  const ID = { z: 1, x: 0, y: 0 };
  const land = F.format !== 'portrait';   // 066：橫式的起始鏡位先看全景再推近（m.open）
  // 框放進畫面（可見區 focus 置中）；zf＝指定倍率、top＝框的上緣對齊可見區上緣（起始鏡位撐滿寬度時）
  const camFor = (box, { zf = null, top = false } = {}) => {
    const [X, Y, Wd, Ht] = toStage(box);
    let z = zf ?? Math.min(FW / Wd, FH / Ht);
    if (z < 1) z = 1;
    let tx = FX + FW / 2 - z * (X + Wd / 2), ty = top ? FY - z * Y : FY + FH / 2 - z * (Y + Ht / 2);
    const mw = z * G.width, mh = z * G.height;
    tx = mw >= VW ? Math.min(VX - z * G.left, Math.max(VX + VW - z * (G.left + G.width), tx)) : VX + (VW - mw) / 2 - z * G.left;
    ty = mh >= VH ? Math.min(VY - z * G.top, Math.max(VY + VH - z * (G.top + G.height), ty)) : VY + (VH - mh) / 2 - z * G.top;
    return { z: +z.toFixed(4), x: +tx.toFixed(1), y: +ty.toFixed(1) };
  };
  const zoomWarn = (what, want) => {
    if (want > MOVE.warnZoom) warn(`${what} 要放大 ${r3(want)} 倍，畫面會糊 → 框大一點，或改用放大鏡 lens`);
    else if (want * G.kx > MOVE.warnPixel) warn(`${what} 放大後素材每個像素變 ${r3(want * G.kx)} 倍（素材 ${W}×${H}，超過 ${MOVE.warnPixel} 倍），字會糊 → 框大一點，或錄影時用更高的解析度`);
  };
  // 起始鏡位（055 Q2）：第一格就推在這一塊、沒有推的動作。框照 moves.to 的算法放進畫面；
  // 框比可見區高、照比例放不進去（「框比畫面還大，推不近」）時改成撐滿寬度、框的上緣對齊可見區上緣：裁掉左右空白，上下多的裁在下面
  m.start = null;
  if (m.startBox) {
    const box = boxOf(m.startBox, 'start');
    if (box) {
      const [, , Wd, Ht] = toStage(box);
      const fit = Math.min(FW / Wd, FH / Ht), wide = FW / Wd;
      if (fit >= 1 - 1e-6) { m.start = camFor(box); zoomWarn('start', fit); }
      else if (wide > 1 + 1e-3) { m.start = camFor(box, { zf: wide, top: true }); m.start.cropped = true; zoomWarn('start', wide); }
      else warn(`start 的框 [${m.startBox.join(', ')}] 寬高都比畫面大，推不近（${land ? '整段和沒寫 start 一樣是全景' : '第一格和沒寫 start 一樣'}）→ 只框要看的那一塊（至少比畫面窄），或拿掉 start`);
      if (m.start) m.start.box = box;
    }
  }
  // S0＝moves 出發的鏡位（推到起始鏡位之後）；橫式段頭是全景，開場推近（m.open）在下面迴圈後排
  // 107 放大不到 STEADY.min 倍：不推（橫式；直式要裁掉左右空白，照舊）
  const still = () => { m.still = (m.still || 0) + 1; };
  if (land && m.start && !m.start.cropped && m.start.z < STEADY.min - 1e-6) { m.start = null; still(); }
  const S0 = m.start ? { z: m.start.z, x: m.start.x, y: m.start.y } : ID;
  let lead = m.start ? { cam: S0, box: m.start.box, src: 'start' } : null;   // 066 開場推近的目標
  m.cams = [];
  let prevBox = m.start?.box ?? null;   // 107 上一個推近的位置框的是哪一塊
  let prev = S0, prevEnd = -Infinity;
  (seg.moves || []).forEach((mv, i) => {
    const what = `moves[${i}]`;
    if (!keysOk(mv, what, ['at', 'to', 'dur'])) return;
    const at = tAt(mv.at, `${what}.at`);
    if (at == null || !inSeg(at, `${what}.at`)) return;
    let dur = null;
    if (mv.dur != null) {
      if (!isNum(mv.dur) || mv.dur < 0.2 || mv.dur > 5) { err(`${what}.dur 要是 0.2–5 的秒數，現在是 ${JSON.stringify(mv.dur)}`); return; }
      dur = mv.dur;
    }
    let to, box = null;
    if (mv.to === 'full') to = ID;
    else {
      box = boxOf(mv.to, `${what}.to`);
      if (!box) return;
      to = camFor(box);
      const [, , Wd, Ht] = toStage(box);
      const want = Math.min(FW / Wd, FH / Ht);
      if (want < 1) warn(`${what}.to 的框比畫面還大，推不近（已維持原大小）→ 框小一點，或寫 "full"${i === 0 && FW / Wd > 1 + 1e-3 ? (land ? '；要裁掉左右空白，改寫成 "start"（框比畫面高時撐滿寬度；橫式段頭先看全景再推過去）' : '；要一開始就裁掉左右空白，改寫成 "start"（框比畫面高時撐滿寬度）') : ''}`);
      else zoomWarn(`${what}.to`, want);
      if (land && want >= 1 && to.z < STEADY.min - 1e-6) { if (prev === ID) { still(); return; } to = ID; }
    }
    const zoom = Math.max(prev.z, to.z), slow = zoom >= MOVE.big - 1e-6 ? MOVE.durBig : MOVE.dur;
    // 段一開始就推、推得很快（0.2 秒硬推）：其實是起始鏡位（055 Q2）→ 建議改寫成 start，不算在運鏡次數裡
    const asStart = i === 0 && !m.start && box && at < s + MOVE.startEps + 1e-6 && dur != null && dur <= MOVE.startEps + 1e-6;
    if (dur == null) dur = slow;
    else if (asStart && land) {
      // 066：橫式不硬推，照起始鏡位處理（段頭先看全景再推過去，下面的開場推近）
      warn(`${what} 在段起點就推（${dur}s）：橫式改成段頭先看全景 ${OPEN.hold} 秒、再推到這一塊（和 "start" 一樣）→ 改寫成 "start": [${mv.to.join(', ')}]、拿掉這個 moves`);
      m.start = { ...to, box };
      lead = { cam: to, box, src: what };
      prev = to;
      return;
    } else if (asStart) warn(`${what} 在段起點就推（${dur}s），其實是起始鏡位 → 改寫成 "start": [${mv.to.join(', ')}]、拿掉這個 moves（第一格就在那一塊，沒有推的動作）`);
    else if (dur < slow - 1e-6) warn(`${what} ${dur}s 太快（${r3(zoom)} 倍要 ≥ ${slow}s），看的人眼睛跟不上 → dur 改 ${slow}，或不寫用預設`);
    if (land && prev !== ID && to !== ID && prevBox && Math.max(prev.z, to.z) / Math.min(prev.z, to.z) <= MOVE.ratio + 1e-6) {
      const a = prevBox, U = [Math.min(a[0], box[0]), Math.min(a[1], box[1]), Math.max(a[0] + a[2], box[0] + box[2]), Math.max(a[1] + a[3], box[1] + box[3])], one = [U[0], U[1], U[2] - U[0], U[3] - U[1]];
      warn(`${what} 從一個推近的位置換到另一個（${r3(prev.z)} → ${r3(to.z)} 倍），畫面會晃 → ${camFor(one).z >= STEADY.min ? `兩塊合成一個框，只推一次："to": [${one.map(Math.round).join(', ')}]（${r3(camFor(one).z)} 倍）` : '兩塊離太遠，整段不要推近（拿掉 start、moves），用紅框指就好'}`);
    } else if (prev !== ID && to !== ID && Math.max(prev.z, to.z) / Math.min(prev.z, to.z) > MOVE.ratio + 1e-6) warn(`${what} 從 ${r3(prev.z)} 倍直接換到 ${r3(to.z)} 倍，跳太大 → 先 "full" 拉回，或拆成兩段硬切`);
    if (at < prevEnd - 1e-6) { err(`${what}.at（${fmt(at)}）在上一個運鏡還沒結束（${fmt(prevEnd)}）時開始 → 往後挪，或把上一個的 dur 改短`); return; }
    if (at + dur > e + 1e-6) { warn(`${what} 在段尾之後才結束，dur 已縮成 ${r3(e - at)}s`); dur = r3(e - at); }
    if (dur < 0.2) return;
    m.cams.push({ i, t0: at, dur: r3(dur), from: prev, to, box, asStart });
    prev = to; prevEnd = at + dur; prevBox = to === ID ? null : box;
  });
  // 066 橫式開場推近：段頭停全景 hold 秒 → 推 dur 秒到起始鏡位（m.open，排在 m.cams 第一個，camAt／moving／紅框線寬都照它算）
  m.open = null;
  if (land && lead) {
    const firstMove = m.cams[0] || null;
    // 第一個要鏡頭靜止的東西：這裡只讀時間（格式錯的由後面各節自己報 ✖，這裡不重複報）
    const quiet = (v) => {
      const t = parseTime(v);
      if (t.error || t.kind === 'abs') return null;
      if (t.kind === 'rel') return r3(s + t.off);
      const c = cueSeconds(t, cues);
      return c.error ? null : c.sec;
    };
    const still = firstMove ? [{ t: firstMove.t0, what: `moves[${firstMove.i}]` }] : [];
    for (const k of ['callouts', 'arrows', 'spot', 'lens']) {
      (Array.isArray(seg[k]) ? seg[k] : []).forEach((x, i) => {
        let t = quiet(x?.at);
        if (t == null || t < s - 1e-6 || t > e + 1e-6) return;
        if (k === 'lens') t = r3(s + Math.round((t - s) * FPS) / FPS);   // 和 mediaLenses 一樣對齊到格
        still.push({ t, what: `${k}[${i}]` });
      });
    }
    const first = still.sort((a, b) => a.t - b.t)[0] || null;
    const stayEnd = (firstMove ? firstMove.t0 : e) - OPEN.stay;
    const room = Math.min(first ? first.t : Infinity, stayEnd) - s;
    let hold = OPEN.hold, dur = lead.cam.z >= MOVE.big - 1e-6 ? MOVE.durBig : MOVE.dur;
    if (hold + dur > room + 1e-6) hold = Math.max(OPEN.holdMin, r3(room - dur));
    if (hold + dur > room + 1e-6) dur = Math.max(OPEN.durMin, r3(room - hold));
    if (hold + dur <= room + 1e-6) {
      m.open = { i: -1, t0: r3(s + hold), dur: r3(dur), hold: r3(hold), from: ID, to: lead.cam, box: lead.box, open: true, src: lead.src };
      m.cams.unshift(m.open);
    } else {
      const need = r3(OPEN.holdMin + OPEN.durMin);
      let why, fix;
      if (first && first.t < stayEnd + 1e-6) {
        why = `${first.what} 在 ${fmt(first.t)} 就開始（那時畫面要靜止），先停全景 ${OPEN.holdMin} 秒再推 ${OPEN.durMin} 秒也來不及`;
        fix = `要推近就把 ${first.what} 往後挪到 ${fmt(s + need)} 之後`;
      } else if (firstMove) {
        why = `moves[${firstMove.i}] 在 ${fmt(firstMove.t0)} 就開始，先停全景再推完，在那一塊停不到 ${OPEN.stay} 秒`;
        fix = `要推近就把 moves[${firstMove.i}] 往後挪到 ${fmt(s + need + OPEN.stay)} 之後`;
      } else {
        why = `這段只有 ${r3(e - s)}s，先停全景再推完，在那一塊停不到 ${OPEN.stay} 秒（最短要 ${r3(need + OPEN.stay)} 秒）`;
        fix = '要看那一塊就把段拉長，或改用紅框 marks、放大鏡 lens 指出來';
      }
      warn(`${lead.src} 的開場推近（橫式段頭先看全景 ${OPEN.hold} 秒再推近）放不下：${why} → 這段停在全景${firstMove ? `到 moves[${firstMove.i}]` : ''}、不推；${fix}`);
      m.start = null;
      if (firstMove && firstMove.from === lead.cam) firstMove.from = ID;
    }
  }
  // 次數不算 start、開場推近、也不算段一開始的硬推（asStart）；直式畫面小，動兩次就晃（055 C11）
  const counted = m.cams.filter((c) => !c.asStart && !c.open), nMoves = counted.length;
  // 一開始（1 秒內）就從全景推近的那一個，其實是起始鏡位
  const early = !m.start && counted[0]?.box && counted[0].from === ID && counted[0].t0 - s <= 1 + 1e-6 ? counted[0] : null;
  if (F.format === 'portrait' && nMoves > MOVE.portraitMax) warn(`moves 直式一段有 ${nMoves} 次運鏡（start 以外最多 ${MOVE.portraitMax} 次），畫面小、動兩次就晃 → ${early ? `moves[${early.i}] 一開始就推近，改寫成 "start": [${early.box.join(', ')}]；` : ''}留內容換位置的那一次，其他用紅框，或拆成兩段`);
  else if (nMoves > MOVE.max) warn(`moves 一段有 ${nMoves} 次運鏡（建議 ≤ ${MOVE.max}），畫面跳來跳去 → 留最重要的推近，其他改放大鏡 lens 或拆段`);
  m.kb = m.kenburns && !m.cams.length && !m.start && !lead;
  if (m.kenburns && m.cams.some((c) => !c.open) && seg.kenburns === true) warn('kenburns：有 moves 時不做慢推（Ken Burns），已忽略');
  else if (m.kenburns && lead && seg.kenburns === true) warn('kenburns：有 start 時不做慢推（Ken Burns），已忽略');
  const kbTo = m.kbTo = { z: KB, x: +((G.left + G.width / 2) * (1 - KB)).toFixed(1), y: +((G.top + G.height / 2) * (1 - KB)).toFixed(1) };
  const camAt = (t) => {
    if (m.kb) { const p = Math.min(1, Math.max(0, (t - s) / Math.max(0.001, e - s))); return { z: 1 + (KB - 1) * p, x: kbTo.x * p, y: kbTo.y * p }; }
    let c = land ? ID : S0;   // 橫式段頭一律是全景（有起始鏡位時 m.cams 第一個是開場推近）
    for (const mv of m.cams) {
      if (t < mv.t0) break;
      if (t >= mv.t0 + mv.dur) { c = mv.to; continue; }
      const p = (t - mv.t0) / mv.dur;
      return { z: mv.from.z + (mv.to.z - mv.from.z) * p, x: mv.from.x + (mv.to.x - mv.from.x) * p, y: mv.from.y + (mv.to.y - mv.from.y) * p };
    }
    return c;
  };
  const moving = (a, b) => m.kb ? false : m.cams.some((mv) => mv.t0 < b - 1e-6 && mv.t0 + mv.dur > a + 1e-6);
  return { camAt, moving };
}

// validateMedia 的一節：紅框的欄位與時間（回傳 marks；位置等說明卡驗完再算）
function parseMarks({ seg, s, e, cues, stopSpans, keysOk, tAt, inSeg, boxOf, err, warn }) {
  // --- 紅框 ---
  const marks = [], loose = [];
  (seg.marks || []).forEach((mk, i) => {
    const what = `marks[${i}]`;
    if (!keysOk(mk, what, ['at', 'until', 'box', 'path', 'fit'])) return;
    if (mk.fit != null && typeof mk.fit !== 'boolean') { err(`${what}.fit 要是 true／false（false＝這一框不自動貼齊），現在是 ${JSON.stringify(mk.fit)}`); return; }
    const at = tAt(mk.at, `${what}.at`);
    if (at == null || !inSeg(at, `${what}.at`)) return;
    // 055 C15：at 寫秒數（"+秒"、"#N+秒"）、離句子開頭（或段起點）≥ 1 秒 → 建議綁講到的詞
    const pt = parseTime(mk.at);
    if ((pt.kind === 'rel' || (pt.kind === 'cue' && pt.kw == null)) && Math.abs(pt.off) >= MARK_SCROLL.bind - 1e-6) loose.push({ i, raw: String(mk.at).trim(), at, n: pt.kind === 'cue' ? pt.n : null });
    let until = mk.until != null ? tAt(mk.until, `${what}.until`) : e;
    if (until == null) return;
    const box = boxOf(mk.box, `${what}.box`);
    if (!box) return;
    if (until > e) until = e;
    if (until <= at + 1e-6) { err(`${what}.until（${fmt(until)}）要晚於 at（${fmt(at)}）`); return; }
    if (until - at < MARK.min - 1e-6) { warn(`${what} 只停 ${r3(until - at)}s（< ${MARK.min}s，閃一下就不見），已拿掉 → 要留就把 until 往後延`); return; }
    // 跟捲動：同一個框依序移到新位置
    const path = [];
    if (mk.path != null) {
      if (!Array.isArray(mk.path)) err(`${what}.path 要寫成陣列 [{ "at", "box": [x,y,w,h], "dur" }] → 一步一個物件，照時間先後排`);
      else mk.path.forEach((p, k) => {
        const pw = `${what}.path[${k}]`;
        if (!keysOk(p, pw, ['at', 'box', 'dur'])) return;
        const pa = tAt(p.at, `${pw}.at`);
        if (pa == null || !inSeg(pa, `${pw}.at`)) return;
        const pb = boxOf(p.box, `${pw}.box`);
        if (!pb) return;
        let dur = PATH.dur;
        if (p.dur != null) {
          if (!isNum(p.dur) || p.dur < PATH.min || p.dur > PATH.max) { err(`${pw}.dur 要是 ${PATH.min}–${PATH.max} 的秒數（預設 ${PATH.dur}；跟捲動用錄影捲動的秒數），現在是 ${JSON.stringify(p.dur)} → 改成這個範圍的秒數，或刪掉 dur`); return; }
          dur = p.dur;
        }
        path.push({ k, at: pa, box: pb, dur: r3(dur) });
      });
    }
    marks.push({ i, at, until, box, path, fit: mk.fit !== false });
  });
  if (marks.length) {
    // 段尾最後一框講完再多停 1s；碰到捲動、retime 快轉（> ×1.5）、跳接就停在那之前（055 D3：多停的那 1 秒常落在快轉裡，框停在空的地方）
    const last = marks.reduce((a, b) => (b.until > a.until ? b : a));
    if (last.until < e - 1e-6) {
      let end = Math.min(e, last.until + MARK.hold);
      for (const [a, b] of stopSpans || []) if (b > last.until + 1e-6 && a < end) end = Math.max(last.until, a);
      if (end - last.until >= MARK_STOP.min - 1e-6) last.until = r3(end);
    }
  }
  if (loose.length) {
    const hint = loose.map((x) => { const w = wordNear(cues, x.at, x.n); return `marks[${x.i}] "${x.raw}"${w ? `（約講到 "${w}"）` : ''}`; });
    warn(`${hint.join('、')} 的 at 寫秒數 → 紅框建議綁講到的詞（"#N@詞"），講到那個東西時框才出現，改字幕時間也跟得上`);
  }
  for (const mk of marks) {
    let prevEnd = mk.at + MARK.draw;
    mk.path = mk.path.filter((p) => {
      const pw = `marks[${mk.i}].path[${p.k}]`;
      if (p.at < mk.at + MARK.draw - 1e-6 || p.at + p.dur > mk.until - MARK.out + 1e-6) {
        err(`${pw}.at（${fmt(p.at)}）要在紅框描完（${fmt(mk.at + MARK.draw)}）之後、${fmt(mk.until - MARK.out - p.dur)} 之前到 → 改 at，或把 marks[${mk.i}].until 往後延`);
        return false;
      }
      if (p.at < prevEnd - 1e-6) { err(`${pw}.at（${fmt(p.at)}）在上一次移動還沒結束（${fmt(prevEnd)}）時開始 → 往後挪，或把上一次的 dur 改短`); return false; }
      prevEnd = p.at + p.dur;
      return true;
    });
  }
  return marks;
}

// 完成影片第 t 秒大概講到哪個詞（照字數比例估）→ "#N@詞"；找不到回 null（055 C15 的建議）。n＝寫的句號（t 落在別句時用 t 那一句）
const PUNCT = /[\s，。、！？：；,.!?:;「」『』（）()〈〉《》…—-]/;
export function wordNear(cues, t, n = null) {
  const list = cues || [];
  const c = list.find((x) => t >= x.start - 1e-6 && t < x.end) || (n != null ? list.find((x) => x.n === n) : null);
  if (!c || !(c.end > c.start) || !c.text) return null;
  const chars = [...String(c.text)], total = textWidth(c.text);
  if (!total) return null;
  const p = Math.min(1, Math.max(0, (t - c.start) / (c.end - c.start))) * total;
  let acc = 0, i = 0;
  for (; i < chars.length - 1; i++) { const w = textWidth(chars[i]); if (acc + w > p) break; acc += w; }
  while (i < chars.length - 1 && PUNCT.test(chars[i])) i++;
  const alnum = (ch) => /[A-Za-z0-9]/.test(ch);
  let a = i, b;
  if (alnum(chars[i])) { while (a > 0 && alnum(chars[a - 1])) a--; b = i; while (b < chars.length && alnum(chars[b])) b++; }
  else { b = a; while (b < chars.length && b - a < 2 && !PUNCT.test(chars[b]) && !alnum(chars[b])) b++; if (b - a < 2 && a > 0 && !PUNCT.test(chars[a - 1]) && !alnum(chars[a - 1])) a--; }
  const w = chars.slice(a, b).join('');
  return w ? `#${c.n}@${w}` : null;
}

// validateMedia 的一節：說明卡的欄位與時間（回傳 callouts；位置等運鏡、膠囊定了再擺）
function parseCallouts({ seg, e, icons, keysOk, tAt, inSeg, boxOf, err }) {
  // --- 說明卡：先驗欄位與時間（紅框數要一起算）；位置等運鏡、膠囊定了再擺 ---
  const callouts = [];
  if (Array.isArray(seg.callouts)) seg.callouts.forEach((co, i) => {
    const what = `callouts[${i}]`;
    if (!keysOk(co, what, ['at', 'until', 'box', 'text', 'icon', 'side', 'quick'])) return;
    const at = tAt(co.at, `${what}.at`);
    if (at == null || !inSeg(at, `${what}.at`)) return;
    let until = co.until != null ? tAt(co.until, `${what}.until`) : e;
    if (until == null) return;
    if (until > e) until = e;
    if (until <= at + 1e-6) { err(`${what}.until（${fmt(until)}）要晚於 at（${fmt(at)}）→ until 往後延，或不寫（預設到段尾）`); return; }
    const box = boxOf(co.box, `${what}.box`);
    if (!box) return;
    const text = typeof co.text === 'string' ? co.text.trim() : '';
    if (!text || /[\r\n]|(?<!:)\/\//.test(text)) { err(`${what}.text 要寫 1–${CALLOUT.maxLen} 字的說明（名詞或一句重點），現在是 ${JSON.stringify(co.text)} → 補上畫面上要強調的名詞或動作`); return; }
    const len = visibleLen(text);
    if (len > CALLOUT.maxLen) { err(`${what}.text「${text}」有 ${len} 字（上限 ${CALLOUT.maxLen}）→ 縮成名詞或一句重點，細節交給講解`); return; }
    let iconSvg = null;
    if (co.icon != null && co.icon !== 'none') {
      const lib = icons || (iconCache ||= loadIcons(TEMPLATE_DIR));
      iconSvg = typeof co.icon === 'string' ? lib.get(co.icon) : null;
      if (!iconSvg) { err(`${what}.icon：找不到圖示「${co.icon}」（kit/icons.json；相近：${nearest(String(co.icon), lib.names).join('、')}）→ 改成相近的名稱，或拿掉 icon`); return; }
    }
    if (co.side != null && !SIDES.includes(co.side)) { err(`${what}.side 只能是 "right"、"left"、"top"、"bottom"（不寫＝自動挑放得下的那一邊），現在是 ${JSON.stringify(co.side)} → 改成這四個之一，或刪掉 side`); return; }
    if (co.quick != null && typeof co.quick !== 'boolean') { err(`${what}.quick 只能寫 true（框、線、卡一起淡入 ${CALLOUT.quick} 秒，給短句用）或 false → 改成 true 或 false（不加引號）`); return; }
    const quick = co.quick === true;
    const ready = r3(at + (quick ? CALLOUT.quick : CALLOUT.ready));
    const read = r3(until - CALLOUT.out - ready), need = quick ? READ_QUICK : READ;
    if (read < need - 1e-6) {
      err(`${what} 完整可讀只有 ${read}s（要 ≥ ${need}s：${quick ? 'quick 在' : '卡片在'} at＋${quick ? CALLOUT.quick : CALLOUT.ready}s 到位、until 前 ${CALLOUT.out}s 開始淡出）→ until 延到 ${fmt(ready + need + CALLOUT.out)} 之後${quick ? '' : '，或寫 "quick": true'}`);
      return;
    }
    callouts.push({ i, at, until, box, text, iconSvg, side: co.side ?? null, quick, ready });
  });
  return callouts;
}

// validateMedia 的一節：同一時間的紅框數、紅框在畫面上的位置與全程查擋到（m.marks）
// 121 紅框對畫面（只改這次產生的畫面，不改 plan.json；跟捲動的 path 不動）：
//   ① 接下一段是疊化：框在疊化開始前收完（以前會跟著舊畫面一起淡，ppa-02-4～03-4 有 14 處）
//   ② 框住的畫面還沒換好就先畫 → 等換好那一格才開始畫（最多等 LIVE_MARK.wait 秒）；快換掉了 → 在換掉之前收完（框多留 ≤ LIVE_MARK.over 秒的）
//   ③ 收不下（剩不到 LIVE_MARK.least 秒）、框留在換掉的畫面上更久、描完停不到 LIVE_MARK.stay 秒的只提醒
//   m.lives＝調了幾個，報告印一行
const LIVE_MARK = { wait: 0.6, over: 1.5, least: 0.9, stay: 0.3, tol: 0.07, slow: 0.2 };
function liveMarks({ m, seg, marks, xout, srcAt, warn }) {
  const lives = [];
  const cut = (mk, to, why) => { mk.until = r3(to); lives.push({ i: mk.i, why }); };
  if (xout != null) for (const mk of marks) {
    if (mk.until > xout + 1e-6 && xout - mk.at >= LIVE_MARK.least && !mk.path.some((p) => p.at + p.dur > xout - MARK.out)) cut(mk, xout, '疊化前收完');
  }
  // 說明卡沿用的框（同一塊）跟著說明卡，不在這裡收
  const kept = (mk) => (Array.isArray(seg.callouts) ? seg.callouts : []).some((c) => Array.isArray(c?.box) && c.box.every((v, k) => Math.abs(v - mk.box[k]) < 40));
  const list = m.kind === 'video' && m.hold == null && m.abs && fs.existsSync(m.abs) && fs.statSync(m.abs).size ? marks.filter((mk) => !mk.path.length && !kept(mk)) : [];
  if (list.length) {
    const work = path.join(m.projectDir, 'work'), step = 1 / FPS;
    const res = liveAll(list.map((mk) => ({ file: m.abs, box: mk.box.map(Math.round), at: Array.from({ length: Math.max(3, Math.floor((mk.until - mk.at) / step + 1e-6)) }, (_, k) => srcAt(mk.at + k * step)) })), { cacheFile: fs.existsSync(work) ? path.join(work, '.jobs', 'mark-fit.json') : null });
    list.forEach((mk, n) => {
      const r = res[n];
      if (!r) return;
      const head = r3(r.head * step), gone = r3(mk.at + r.tail * step), over = r3(mk.until - gone);
      let at = mk.at;
      if (head > LIVE_MARK.tol && head <= LIVE_MARK.wait && Math.min(gone, mk.until) - (mk.at + head) >= LIVE_MARK.least) { at = r3(mk.at + head); lives.push({ i: mk.i, why: `等畫面換好晚 ${head}s 畫` }); }
      else if (head > LIVE_MARK.slow) warn(`marks[${mk.i}] 開始畫的時候，框住的畫面還沒換好（晚 ${head}s 才換好）→ at 往後 ${head}s，或讓那一頁早一點出現（前一段停短一點）`);
      if (r.tail < r.n && over > 0) {
        const rest = `框住的畫面在 ${fmt(gone)} 就換掉了，紅框${over > LIVE_MARK.over ? '還' : '只剩 ' + r3(gone - at) + 's 可以停、會'}留到 ${fmt(mk.until)}`;
        if (over <= LIVE_MARK.over && gone - at >= LIVE_MARK.least) cut(mk, gone, `早 ${over}s 收`);
        else if (over > LIVE_MARK.tol) warn(`marks[${mk.i}] ${rest} → ${over > LIVE_MARK.over ? 'until 改早到換掉之前；框的是輸入框、內容本來就會變就不用改' : 'at 提早，或用 retime 讓那一頁多停一下'}`);
      }
      mk.at = at;
    });
  }
  const short = marks.filter((mk) => mk.until - MARK.out - (mk.at + MARK.draw) < LIVE_MARK.stay - 1e-6);
  if (short.length) warn(`${short.map((mk) => `marks[${mk.i}]（${r3(mk.until - mk.at)}s）`).join('、')} 描完停不到 ${LIVE_MARK.stay}s，看不清楚框了什麼 → until 往後延，或和旁邊的框併成一個`);
  if (lives.length) m.lives = lives;
}

// 121 打碼的邊切到旁邊的字、圖示：每一塊看開頭、中間、結尾三個時間點（停不到 REDACT_EDGE.least 秒的是換頁那一下，不看）
const REDACT_EDGE = { least: 0.5, in: 0.15 };
function redactEdges({ m, s, e, camAt, srcAt, warn }) {
  const video = m.kind === 'video' && m.hold == null;
  if (!m.redact?.length || !m.abs || !fs.existsSync(m.abs) || !fs.statSync(m.abs).size) return;
  const jobs = [];
  for (const rd of m.redact) {
    const a = rd.t0 ?? s, b = rd.t1 ?? e;
    if (b - a < REDACT_EDGE.least) continue;
    for (const t of video ? [a + REDACT_EDGE.in, (a + b) / 2, b - REDACT_EDGE.in] : [a]) jobs.push({ rd, t, job: { file: m.abs, sec: srcAt(t), box: rd.src.map(Math.round), k: m.geo.kx * camAt(t).z } });
  }
  if (!jobs.length) return;
  const work = path.join(m.projectDir, 'work');
  const out = redactAll(jobs.map((x) => x.job), { cacheFile: fs.existsSync(work) ? path.join(work, '.jobs', 'mark-fit.json') : null });
  for (const rd of m.redact) {
    const own = jobs.map((x, i) => i).filter((i) => jobs[i].rd === rd), bad = own.filter((i) => out[i]?.cut.length), n = bad[0];
    if (bad.length >= Math.min(2, own.length) && bad.length) warn(`redact[${rd.i}] 打碼的${out[n].cut.join('、')}邊切到旁邊的字或圖示（${fmt(jobs[n].t)}），半個字糊掉 → ${out[n].box ? `照 "box": [${out[n].box.join(', ')}] 改（在打碼裡的整個包住、在外面的讓開）` : '打開 qc.mjs marks 的總表看那一格，把 box 的那一邊移到兩個字中間'}；這一塊前後位置不一樣就拆成兩塊`);
  }
}

// 107 紅框貼合（lib/mark-fit.mjs）：框線切到字、離內容太近的，自動貼齊（一邊最多移 FIT.move 畫面 px，只改這次產生的畫面，不改 plan.json）；
// 要移更多、或旁邊擠到放不下一條線的只提醒。跟捲動的（path）和 "fit": false 的不動。m.fits＝貼齊了幾個，報告印一行
const ROW = 3;   // 一邊壓到 ≥ 3 塊＝一整排字，不是滑鼠游標
function fitMarks({ m, marks, camAt, srcAt, warn }) {
  const fits = [], off = [], over = [], list = marks.filter((mk) => !mk.path.length);
  if (!list.length || !m.abs || !fs.existsSync(m.abs)) return;
  const jobs = list.map((mk) => {
    const a = Math.min(mk.at + MARK.draw, mk.until), b = Math.max(a, mk.until - MARK.out - 0.1), sa = srcAt(a), sb = srcAt(b);
    return { file: m.abs, secs: sa == null ? [null] : sb - sa > 0.3 ? [sa, sb] : [sa], box: mk.box.map(Math.round), k: m.geo.kx * camAt((a + b) / 2).z };   // 121 倍率照框停著的中間那一刻：鏡頭還在推近時量，會以為夠鬆（ppa-03-4 m0402）
  });
  const work = path.join(m.projectDir, 'work');
  const out = fitAll(jobs, { cacheFile: fs.existsSync(work) ? path.join(work, '.jobs', 'mark-fit.json') : null });
  list.forEach((mk, n) => {
    const r = out[n];
    if (!mk.fit) {   // 121：關掉自動貼齊的也要看（ppa-02-4～03-4 有 159 個框離字只剩 2–4 px，都寫了 fit: false）
      if (Math.max(0, ...(r?.row || [])) >= ROW) warn(`marks[${mk.i}] 紅框${r.cut.join('、')}邊壓過一整排字（寫了 "fit": false，所以沒有自動貼齊） → ${r.box ? `"box": [${r.box.join(', ')}]，` : '重讀座標，'}拿掉 "fit": false`);
      else if (r?.cut.length) over.push(mk.i);
      else if (r?.box && r.moved <= FIT.move && !r.left.length && r.tight.length && r.box.some((v, c) => Math.abs(v - mk.box[c]) * jobs[n].k >= 3)) off.push(mk.i);
      return;
    }
    if (!r?.box) { if (r?.cut.length && !r.C) warn(`marks[${mk.i}] 紅框${r.cut.join('、')}邊切過字，框裡沒有一整個東西 → 看 qc.mjs marks 的總表，重讀座標框整個；壓到的是滑鼠游標就寫 "fit": false`); return; }
    const why = [r.cut.length ? `${r.cut.join('、')}邊壓到字` : '', r.tight.length ? `${r.tight.join('、')}邊貼太緊` : '', r.odd?.length ? `${r.odd.join('、')}邊留白不均` : ''].filter(Boolean).join('，');
    if (r.moved <= FIT.move && !r.left.length) { mk.box = r.box; fits.push({ i: mk.i, why, box: r.box }); return; }
    if (!r.cut.length) return;
    warn(`marks[${mk.i}] 紅框${why} → 看 qc.mjs marks 的總表：${r.left.length ? '旁邊太擠、放不下框線，換成框整塊' : `框整個東西的話 "box": [${r.box.join(', ')}]`}；壓到的是滑鼠游標就寫 "fit": false`);
  });
  if (off.length) warn(`${off.map((i) => `marks[${i}]`).join('、')} 寫了 "fit": false，框線貼著字 → 拿掉 "fit": false，build 會自動貼齊（四邊留 8–14 px）；壓到的是滑鼠游標才留著`);
  if (over.length) m.over = over;   // 框線上有一小塊東西：游標就沒事，報告列出來讓人看圖
  if (fits.length) m.fits = fits;
}

// 110 紅框一律留在看得到的範圍裡（作者：「必須要在螢幕可見的範圍內」；ppa-01-3 m0206 貼齊時往外推，上邊、左邊被裁掉）：
// 111 說明卡和紅框框同一個東西：沿用原本的紅框，只加引線和卡片，不再畫第二個框（作者：「紅框沿用，但是標記「移除」這個概念」；ppa-01-2 m0309）。
// 紅框在說明卡出現前就淡出（或中途消失）時沿用不了，提醒把 until 延過去。co.ref＝沿用的那個框（marks 或 path 的一步）、co.refI＝第幾個紅框
const SAME = { iou: 0.8, near: 1 };
function shareMarks({ marks, callouts, warn }) {
  const same = (a, b) => { const A = xyxy(a), B = xyxy(b), n = inter(A, B); return n / (a[2] * a[3] + b[2] * b[3] - n) >= SAME.iou; };
  for (const co of callouts) for (const mk of marks) {
    const ref = mk.path.filter((p) => p.at + p.dur <= co.at + 1e-6).pop() || mk;
    if (!same(ref.box, co.box) || mk.at > co.at + 1e-6 || mk.until < co.at - SAME.near || mk.path.some((p) => p.at + p.dur > co.at + 1e-6 && p.at < co.until)) continue;
    if (mk.until >= co.until - 1e-6) { co.ref = ref; co.refI = mk.i; break; }
    warn(`callouts[${co.i}]「${co.text}」和 marks[${mk.i}] 框同一個東西，紅框先消失、又再畫一個新的 → marks[${mk.i}] 的 until 延到和 callouts[${co.i}] 一樣，就會沿用原本的框、只加說明`);
  }
}

// marks、path 每一步、callouts 的框，線離錄影邊 KEEP.gap 以上；超出的那一邊收進來（只改這次產生的畫面，不改 plan.json）。
// 看的是框出現、鏡頭停下來那一刻；整個在外面的不收（markRects 會 ⚠）。收進來後壓到字、或框的東西有一截在畫面外的提醒。m.kept＝收了幾個
const KEEP = { gap: 6, part: 22, min: 20 };
function keepMarks({ m, marks, callouts, F, W, H, camAt, srcAt, toStage, warn }) {
  const [x0, y0, x1, y1] = m.info.content || [0, 0, W, H], kept = [], again = [];
  const keep = (box, t, off, name) => {
    const cam = m.cams.find((c) => c.t0 < t + 1e-6 && c.t0 + c.dur > t + 1e-6), c = camAt(cam ? cam.t0 + cam.dur : t);
    const full = xyxy(toScreen(toStage([x0, y0, x1 - x0, y1 - y0]), c)), b = xyxy(toScreen(toStage(box), c));
    const V = F.screen.map((v, k) => (k < 2 ? Math.max(v, full[k]) : Math.min(v, full[k])));
    if (Math.min(b[2], V[2]) - Math.max(b[0], V[0]) < KEEP.min || Math.min(b[3], V[3]) - Math.max(b[1], V[1]) < KEEP.min) return null;
    const over = b.map((v, k) => Math.max(0, (k < 2 ? V[k] - v : v - V[k]) + off + KEEP.gap));
    if (Math.max(...over) <= 0.5) return null;
    const kx = m.geo.kx * c.z, ky = m.geo.ky * c.z;
    const l = over[0] ? Math.ceil(box[0] + over[0] / kx) : box[0], u = over[1] ? Math.ceil(box[1] + over[1] / ky) : box[1];
    const r = over[2] ? Math.floor(box[0] + box[2] - over[2] / kx) : box[0] + box[2], d = over[3] ? Math.floor(box[1] + box[3] - over[3] / ky) : box[1] + box[3];
    if (r - l < 1 || d - u < 1) return null;
    const out = b.map((v, k) => (k < 2 ? V[k] - v : v - V[k])), k = out.indexOf(Math.max(...out));
    if (out[k] > KEEP.part) warn(`${name} 框的東西有一截在畫面外（${'左上右下'[k]}邊超出 ${Math.round(out[k])}px），紅框已經收進畫面裡、但框不到整個東西 → 調整 moves 或 crop 讓它整個露出來，或 box 改框看得到的那一塊`);
    kept.push(name);
    return { box: [l, u, r - l, d - u], sides: over.map((v, j) => (v > 0.5 ? '左上右下'[j] : '')).filter(Boolean), z: c.z };
  };
  const off = MARK.pad + MARK.sw / 2;
  for (const mk of marks) {
    const k = keep(mk.box, mk.at, off, `marks[${mk.i}]`);
    if (k) { mk.box = k.box; if (mk.fit && !mk.path.length) again.push({ mk, k }); }
    for (const p of mk.path) { const q = keep(p.box, p.at + p.dur, off, `marks[${mk.i}].path[${p.k}]`); if (q) p.box = q.box; }
  }
  for (const co of callouts) { if (co.ref) continue; const k = keep(co.box, co.at, CALLOUT.edge, `callouts[${co.i}]`); if (k) co.box = k.box; }
  if (kept.length) m.kept = kept;
  if (!again.length || !m.abs || !fs.existsSync(m.abs)) return;
  const work = path.join(m.projectDir, 'work');
  const res = fitAll(again.map(({ mk, k }) => ({ file: m.abs, secs: [srcAt(Math.min(mk.at + MARK.draw, mk.until))], box: mk.box.map(Math.round), k: m.geo.kx * k.z })), { cacheFile: fs.existsSync(work) ? path.join(work, '.jobs', 'mark-fit.json') : null });
  again.forEach(({ mk, k }, n) => {
    const hit = (res[n]?.cut || []).filter((s) => k.sides.includes(s));
    if (hit.length) warn(`marks[${mk.i}] 要框的東西太靠近畫面邊，紅框收進畫面後${hit.join('、')}邊壓到字 → crop 往${hit.join('、')}多留一點（或調整 moves），讓框外面還有空間；壓到的是底色、游標就不用改`);
  });
}

// 107 推近的那一塊有沒有置中：推近期間的紅框合起來占畫面一半寬以上、中心卻離畫面中心 > STEADY.off → 框偏了
function zoomCenter({ m, marks, camAt, toStage, F, warn }) {
  if (F.format === 'portrait') return;
  for (const c of m.cams) {
    if (!c.box || c.to.z < STEADY.min) continue;
    const end = m.cams.find((x) => x.t0 > c.t0)?.t0 ?? Infinity;
    const on = marks.filter((mk) => mk.at >= c.t0 + c.dur - 0.3 && mk.at < end).map((mk) => toScreen(toStage(mk.box), c.to));
    if (!on.length) continue;
    const l = Math.min(...on.map((r) => r[0])), r = Math.max(...on.map((x) => x[0] + x[2])), mid = F.win ? (F.screen[0] + F.screen[2]) / 2 : F.W / 2;
    const off = Math.round((l + r) / 2 - mid);
    if (r - l < F.W / 2 || Math.abs(off) <= STEADY.off) continue;
    const dx = Math.round(off / c.to.z / m.geo.kx);
    warn(`${c.open ? c.src : `moves[${c.i}]`} 推近後要看的東西偏${off < 0 ? '左' : '右'} ${Math.abs(off)}px，沒有左右置中 → 框改成 [${[c.box[0] + dx, ...c.box.slice(1)].map(Math.round).join(', ')}]`);
  }
}

function markRects({ it, m, s, seamIn, F, marks, callouts, camAt, toStage, pipAt, err, warn }) {
  // 同一時間的紅框（marks＋callouts 的框）≤ 2
  const frames = [...marks.map((x) => ({ at: x.at, until: x.until, co: false })), ...callouts.filter((x) => !x.ref).map((x) => ({ at: x.at, until: x.until, co: true }))];
  const crowded = new Set();
  for (const a of frames) {
    const on = frames.filter((b) => b.at <= a.at + 1e-6 && b.until > a.at + 1e-6);
    const n = on.length;
    if (n > MARK.max && !crowded.has(n)) { crowded.add(n); err(`marks：${fmt(a.at)} 同時有 ${n} 個紅框（最多 ${MARK.max} 個）${on.some((b) => b.co) ? '；callouts 的框也算在內' : ''} → 位置相近的合成一個大框，或錯開 at／until`); }
  }
  m.marks = marks.map((mk, n) => {
    const c = camAt(mk.at);
    const off = (MARK.pad + MARK.sw / 2) / c.z;
    const one = Math.abs(c.z - 1) < 1e-6;
    const q = (v) => (one ? Math.round(v) : +v.toFixed(2));
    const rectOf = (box) => { const [X, Y, Wd, Ht] = toStage(box); return [q(X - off), q(Y - off), q(Wd + 2 * off), q(Ht + 2 * off)]; };
    const rect = rectOf(mk.box);
    const told = new Set();
    const once = (key, text) => { if (!told.has(key)) { told.add(key); warn(text); } };
    // 096 一部分在外面：寫出哪一邊、超出多少、box 要縮多少。110 起算到線的外緣：線被裁掉一點就提醒（出現那一刻的 keepMarks 已經收好，會報的是之後運鏡推出去的）
    const cutOff = (name, when, over, where, cam) => {
      const k = over.indexOf(Math.max(...over)), px = over[k];
      if (px <= 0.5) return;
      const src = Math.ceil(px / cam.z / (k % 2 ? m.geo.ky : m.geo.kx));
      once(`${name}o`, `${name}${when} 的${['左', '上', '右', '下'][k]}邊超出${where} ${Math.round(px)}px，框線被裁掉、缺一邊 → box 的${k % 2 ? '高' : '寬'}縮 ${src}px${k < 2 ? `（${k ? 'y' : 'x'} 也加 ${src}）` : ''}讓整個框在${where}裡，或調整 moves`);
    };
    const check = (r, t, name, when = '', cut = true) => {
      const c0 = camAt(t);
      const scr = toScreen(r, c0), hw = (MARK.sw / 2 / c.z) * c0.z;
      const sb = [scr[0], scr[1], scr[0] + scr[2], scr[1] + scr[3]];
      if (F.pip && pipAt(t) && inter(sb, F.pip) > 0) once(`${name}p`, `${name}${when} 在畫面上會被右下角的子母畫面擋住 → 這段寫 "pip": false，或用 moves 把那一塊推到畫面中間`);
      else if (sb[3] > F.bottom) once(`${name}b`, `${name}${when} ${F.bottomWhy}（畫面 y > ${F.bottom}）→ 用 moves 把那一塊往上推，或換 fit`);
      else if (F.top != null && sb[1] < F.top) once(`${name}t`, `${name}${when} 在上方平台介面區（畫面 y < ${F.top}）→ 用 moves 把那一塊往下推，或改 fit "contain"`);
      // 061 錄影畫面框：框外的會被裁掉（下緣也算，字幕在框外）
      const S = F.win ? F.screen : null;
      if (S) {
        if (sb[2] <= S[0] || sb[0] >= S[2] || sb[3] <= S[1] || sb[1] >= S[3]) once(`${name}o`, `${name}${when} 整個跑到錄影框外（運鏡把它推出去了，紅框看不到）→ 調整 moves，或紅框的 until 提早到運鏡之前`);
        else if (cut) cutOff(name, when, [S[0] - sb[0] + hw, S[1] - sb[1] + hw, sb[2] + hw - S[2], sb[3] + hw - S[3]], '錄影框', c0);
      } else if (sb[2] <= 0 || sb[0] >= F.W || sb[3] <= 0 || sb[1] >= F.H) once(`${name}o`, `${name}${when} 整個跑到畫面外（運鏡把它推出去了，紅框看不到）→ 調整 moves，或紅框的 until 提早到運鏡之前`);
      else if (cut) cutOff(name, when, [hw - sb[0], hw - sb[1], sb[2] + hw - F.W, 0], '畫面', c0);
    };
    // 096：出現那一刻運鏡還在走（紅框描 0.4 秒，鏡頭 0.3 秒後就停）→「一部分在外面」等鏡頭停了再判（EP2 m1302、m1801：停下來框就完整，以前照出現那一瞬間報）
    const moving = m.cams.find((c) => c.t0 < mk.at - 1e-6 && c.t0 + c.dur > mk.at + 1e-6);
    check(rect, mk.at, `marks[${mk.i}]`, '', !moving);
    // 096 紅框出現時上一段的退場還蓋著（EP2 m0905：上一段的擦出和這段重疊 0.45 秒，紅框在第 0.015 秒出現、在畫面右邊，前 0.4 秒被蓋住）。
    //   退場由左往右擦開、大致等速：框的右緣露出來的時刻＝重疊 × 右緣在畫面的比例；框出現後還要被蓋 SEAM_MARK 秒以上才提醒（框在左邊很快就露出來，不算）
    if (seamIn && mk.at < seamIn.end - 1e-6) {
      const scr = toScreen(rect, camAt(mk.at)), right = Math.min(F.W, Math.max(0, scr[0] + scr[2]));
      const open = r3(s + (seamIn.end - s) * (right / F.W));
      if (open - mk.at >= SEAM_MARK - 1e-6) warn(`marks[${mk.i}]（${fmt(mk.at)}）出現時上一段 ${seamIn.id} 的退場還蓋著它（要到 ${fmt(open)} 才整個露出來），紅框前 ${r3(open - mk.at)} 秒看不到 → at 延到 ${fmt(open)} 之後（這段開頭 +${Math.ceil((open - s) * 100) / 100} 秒；綁詞的話往後加，例："#N@詞+0.4"）`);
    }
    const path = mk.path.map((p) => {
      const r = rectOf(p.box);
      check(r, r3(p.at + p.dur), `marks[${mk.i}].path[${p.k}]`);
      return { k: p.k, at: p.at, dur: p.dur, rect: r };
    });
    // 全程查：運鏡、跟捲動之後紅框可能被擋或跑出畫面，不是只有出現那一刻（框已經淡出的不算）
    const rectAt = (t) => { let r = rect; for (const p of path) { if (t < p.at) break; r = t >= p.at + p.dur ? p.rect : r.map((v, j) => v + (p.rect[j] - v) * ((t - p.at) / p.dur)); } return r; };
    const lastT = mk.until - MARK.out;
    const times = [...m.cams.filter((c) => c.t0 + c.dur > mk.at && c.t0 + c.dur < lastT).map((c) => c.t0 + c.dur)];
    if (moving && moving.t0 + moving.dur >= lastT) times.push(r3(Math.max(mk.at, lastT - 0.01)));   // 鏡頭到框淡出都沒停：照淡出前那一刻判
    for (let t = mk.at + 0.5; t < lastT; t += 0.5) times.push(t);
    for (const t of times.sort((a, b) => a - b)) check(rectAt(t), t, `marks[${mk.i}]`, ` 在 ${fmt(t)}`);
    return { id: `mmk-${it.id}-${n + 1}`, i: mk.i, at: mk.at, until: mk.until, rect, sw: +(MARK.sw / c.z).toFixed(3), rx: +(MARK.rx / c.z).toFixed(2), path };
  });
}

// validateMedia 的一節：放大鏡（m.lenses）
function mediaLenses({ it, m, seg, s, e, F, camAt, moving, toStage, pipAt, keysOk, tAt, inSeg, boxOf, err, warn }) {
  // --- 放大鏡 ---
  m.lenses = [];
  const frameSnap = (t) => r3(s + Math.round((t - s) * FPS) / FPS);
  (seg.lens || []).forEach((ln, i) => {
    const what = `lens[${i}]`;
    if (!keysOk(ln, what, ['at', 'until', 'box', 'zoom'])) return;
    let la = tAt(ln.at, `${what}.at`);
    if (la == null || !inSeg(la, `${what}.at`)) return;
    let lb = ln.until != null ? tAt(ln.until, `${what}.until`) : la + LENS.dflt;
    if (lb == null) return;
    lb = Math.min(lb, e);
    la = frameSnap(la); lb = frameSnap(lb);
    if (lb - la < LENS.min - 1e-6) { err(`${what} 只有 ${r3(lb - la)}s，放大鏡至少要 ${LENS.min}s（彈出 0.6＋縮回 0.32＋看清楚的時間）→ until 往後延`); return; }
    const box = boxOf(ln.box, `${what}.box`);
    if (!box) return;
    let zoom = LENS.zoom;
    if (ln.zoom != null) {
      if (!isNum(ln.zoom) || ln.zoom < 1.2 || ln.zoom > 4) { err(`${what}.zoom 要是 1.2–4 的倍數（預設 2），現在是 ${JSON.stringify(ln.zoom)}`); return; }
      zoom = ln.zoom;
    }
    if (m.lenses.some((o) => o.la < lb - 1e-6 && o.lb > la + 1e-6)) { err(`${what} 和前一個放大鏡時間重疊 → 一次只放一個，錯開 at／until`); return; }
    if (moving(la, lb)) warn(`${what} 期間有運鏡，鏡片位置是用 ${fmt(la)} 那一刻的畫面算的 → 運鏡和放大鏡錯開`);
    const c = camAt(la);
    const R = toScreen(toStage(box), c);
    let Cw = R[2] * zoom, Ch = R[3] * zoom;
    const f = Math.min(1, F.lens.maxW / Cw, F.lens.maxH / Ch);
    if (f < 1) {
      Cw *= f; Ch *= f;
      if (zoom * f < 1.2) warn(`${what}.box 太大，放大鏡只能放大 ${r3(zoom * f)} 倍 → 只框要看清的那一小塊（或改用 moves 推近）`);
    }
    Cw = even(Cw); Ch = even(Ch);
    const ow = Cw + 2 * (LENS.border + LENS.pad), oh = Ch + 2 * (LENS.border + LENS.pad);
    let left = Math.round(F.lens.cx - ow / 2), top = Math.round(F.lens.cy - oh / 2);
    top = Math.max(F.lens.top, Math.min(top, F.lens.bottom - oh));
    const box2 = () => [left, top, left + ow, top + oh];
    if (F.pip && [la, (la + lb) / 2, lb - 0.01].some((t) => pipAt(t)) && inter(box2(), F.pip) > 0) {
      if (F.lens.pipLeft - ow >= (F.lens.left ?? 40)) left = F.lens.pipLeft - ow;
      else warn(`${what} 的鏡片會壓到子母畫面 → 這段寫 "pip": false，或 zoom 改小`);
    }
    const ocx = left + ow / 2, ocy = top + oh / 2;
    const back = { x: +(R[0] + R[2] / 2 - ocx).toFixed(2), y: +(R[1] + R[3] / 2 - ocy).toFixed(2), scaleX: +(R[2] / Cw).toFixed(5), scaleY: +(R[3] / Ch).toFixed(5) };
    // 逐格：第 k 張＝完成影片 la＋k/30 那一格的錄影
    const N = Math.max(1, Math.round((lb - la) * FPS));
    const ranges = [];
    if (m.kind === 'video') {
      for (let k = 0; k < N; k++) {
        const t = la + k / FPS;
        const p = m.pieces.find((x) => t < x.e - 1e-6) || m.pieces[m.pieces.length - 1];
        if (!p) break;
        const ft = r3(p.fms + Math.max(0, t - p.s));
        const lastR = ranges[ranges.length - 1];
        if (lastR && lastR.piece === p) lastR.frames++;
        else ranges.push({ piece: p, at: ft, frames: 1 });
      }
    }
    const crop = [box[0] * m.file.sx, box[1] * m.file.sy, box[2] * m.file.sx, box[3] * m.file.sy];
    m.lenses.push({
      id: `${it.id}-l${m.lenses.length + 1}`, i, la, lb, N, R: R.map((v) => +v.toFixed(2)), C: [Cw, Ch], outer: [left, top, ow, oh], back,
      crop, ranges: ranges.map(({ at, frames }) => ({ at, frames })), map: null, urls: null,
    });
  });
}

// validateMedia 的一節：STEP 步驟（m.steps；回傳 stepList、capAt(side)：直式膠囊放左／右的框、capsule：直式的膠囊，橫式 null）
function mediaSteps({ m, seg, s, e, F, G, badge, stepState, keysOk, tAt, inSeg, err, warn }) {
  // --- STEP 膠囊（編號全片累加、同字沿用；和前一段相接、同字時不重播進場）---
  const st = stepState || newStepState();
  const stepList = [];
  if (Array.isArray(seg.steps)) {
    seg.steps.forEach((sp, i) => {
      const what = `steps[${i}]`;
      if (!keysOk(sp, what, ['at', 'text'])) return;
      const at = tAt(sp.at, `${what}.at`);
      if (at == null || !inSeg(at, `${what}.at`)) return;
      const text = typeof sp.text === 'string' ? sp.text.trim() : '';
      if (!text || /[\r\n]|(?<!:)\/\//.test(text)) { err(`${what}.text 要寫 1–${STEP.maxLen} 字（這一步在做什麼），現在是 ${JSON.stringify(sp.text)} → 補上這一步的動作`); return; }
      const len = visibleLen(text);
      if (len > STEP.maxLen) { err(`${what}.text「${text}」有 ${len} 字（上限 ${STEP.maxLen}）→ 縮短`); return; }
      const dup = (badge?.names || []).find((n) => dupStep(text, n));
      if (dup) { warn(`${what}「${text}」和右上角的小節角標「${dup}」重複（畫面上下兩個角各寫一次）→ 刪掉這個 step，角標已經寫了在哪一步；要分更細的步驟再寫不同的字（這次不畫這顆膠囊）`); return; }
      const prev = stepList[stepList.length - 1];
      if (prev && at <= prev.at + 1e-6) { err(`${what}.at（${fmt(at)}）要晚於 steps[${prev.i}]（${fmt(prev.at)}）→ 照時間先後排列`); return; }
      const need = STEP.swReady + READ;
      if (prev && at - prev.at < need - 1e-6) { err(`${what} 和前一步只差 ${r3(at - prev.at)}s（要 ≥ ${need}s：換步 ${STEP.swReady}＋停 ${READ}）→ 合併成一步，或把 at 往後挪到 ${fmt(prev.at + need)} 之後`); return; }
      stepList.push({ i, at, text });
    });
    const last = stepList[stepList.length - 1];
    const need = STEP.swReady + READ;
    if (last && e - last.at < need - 1e-6) err(`steps[${last.i}] 在段尾前 ${r3(e - last.at)}s 才出現（要 ≥ ${need}s）→ 提早 at，或移到下一段`);
  }
  let carry = false;
  if (stepList.length) {
    const f = stepList[0];
    carry = !!(st.last && f.at <= s + STEP.carry + 1e-6 && Math.abs(st.last.end - s) <= STEP.carry + 1e-6 && st.last.text === f.text);
    for (const sp of stepList) {
      if (!st.byText.has(sp.text)) st.byText.set(sp.text, ++st.n);
      sp.n = st.byText.get(sp.text);
    }
    stepList.forEach((sp, k) => { sp.carry = k === 0 && carry; sp.ready = r3(k === 0 ? (carry ? sp.at : sp.at + STEP.in) : sp.at + STEP.swReady); });
    const last = stepList[stepList.length - 1];
    st.last = { end: e, text: last.text, n: last.n };
  } else st.last = null;
  const capW = stepList.length ? Math.max(...stepList.map((x) => textPx(x.text))) + STEP.extra : 0;
  // 膠囊放在錄影可見區裡（離錄影左／上緣 32px，不跨在錄影邊上；參考專案作者：「沒有考量到實際螢幕錄影的上方與右側邊界」）
  // 直式照 FR-024 固定在左上 y 260（右邊＝安全區右緣）
  // 061 有錄影畫面框：貼框的左上（右上）角，離框上緣、左（右）緣 inset，和小節角標同一個標準
  const capAt = (side) => {
    if (F.win) { const left = side === 'right' ? F.safe[2] - capW : F.step.left; return [left, F.step.top, left + capW, F.step.top + STEP.h]; }
    const port = F.format === 'portrait';
    const top = port ? F.step.top : Math.max(F.step.top, Math.round(G.top) + STEP.inset);
    const left = side === 'right' ? (port ? F.safe[2] : Math.min(F.safe[2], Math.round(G.left + G.width) - STEP.inset)) - capW : port ? F.step.left : Math.max(F.step.left, Math.round(G.left) + STEP.inset);
    return [left, top, left + capW, top + STEP.h];
  };
  // 066 橫式：沒有固定的膠囊，每一步一個標籤貼在操作的東西旁邊（placeStepTags，說明卡、箭頭擺好之後才放）；stepsSide 只有直式用
  const port = F.format === 'portrait';
  if (!port && seg.stepsSide != null) warn('stepsSide 橫式不用寫了：步驟標籤改成貼在這一步操作的東西旁邊（紅框、箭頭、說明卡、放大鏡、推近的框），沒有就放錄影左下角 → 拿掉 stepsSide');
  else if (seg.stepsSide != null && !['left', 'right'].includes(seg.stepsSide)) err(`stepsSide 只能是 "left"（預設）或 "right"，現在是 ${JSON.stringify(seg.stepsSide)}`);
  const from = stepList.length ? (carry ? s : stepList[0].at) : null;
  const capsule = port && stepList.length ? { box: capAt(seg.stepsSide === 'right' ? 'right' : 'left'), side: seg.stepsSide === 'right' ? 'right' : 'left', from, to: e } : null;
  m.steps = { list: stepList, carry, capsule, from };
  return { stepList, capAt, capsule };
}

// validateMedia 說明卡、聚光燈、箭頭共用的判斷（時間重疊、運鏡、接點、放大鏡、子母畫面、畫面座標、紅框占的範圍）
function annotationHelpers({ m, F, camAt, toStage, pipAt, err, warn }) {
  // --- 說明卡、聚光燈、箭頭共用 ---
  const ov = (a1, b1, a2, b2) => a1 < b2 - 1e-6 && a2 < b1 - 1e-6;
  const moveIn = (a, b) => m.cams.findIndex((mv) => ov(a, b, mv.t0, mv.t0 + mv.dur));
  const camErr = (what, a, b) => {
    const j = moveIn(a, b);
    if (j < 0) return false;
    err(`${what}（${fmt(a)}–${fmt(b)}）期間有運鏡 ${m.cams[j].open ? `${m.cams[j].src} 的開場推近` : `moves[${m.cams[j].i}]`} → 標註期間畫面不能動：運鏡移到標註之前結束，或標註移到運鏡之後`);
    return true;
  };
  const cutWarn = (what, a, b) => {
    const t = (m.pieces || []).slice(1).map((p) => p.s).find((x) => x > a + 1e-6 && x < b - 1e-6);
    if (t != null) warn(`${what} 期間錄影有接點（${fmt(t)}，edit.cuts 切開），畫面會跳、框可能對不上 → at／until 避開這個時間`);
  };
  const lensAt = (a, b) => m.lenses.findIndex((L) => ov(a, b, L.la, L.lb));
  const pipOn = (a, b) => [a, (a + b) / 2, b - 0.01].some((t) => pipAt(t));
  const scrBox = (box, t) => xyxy(toScreen(toStage(box), camAt(t)));
  const offScreen = (b) => b[2] <= F.screen[0] || b[0] >= F.screen[2] || b[3] <= F.screen[1] || b[1] >= F.screen[3];
  // 紅框在 [a, b] 期間占到的畫面矩形（含跟捲動的每一步）
  const markBoxes = (mk, a, b) => {
    const out = [];
    const steps2 = [{ at: mk.at, end: mk.path.length ? mk.path[0].at + mk.path[0].dur : mk.until, rect: mk.rect }, ...mk.path.map((p, k) => ({ at: p.at, end: k + 1 < mk.path.length ? mk.path[k + 1].at + mk.path[k + 1].dur : mk.until, rect: p.rect }))];
    for (const x of steps2) if (ov(a, b, x.at, x.end)) out.push(xyxy(toScreen(x.rect, camAt(Math.max(a, x.at)))));
    return out;
  };
  return { ov, moveIn, camErr, cutWarn, lensAt, pipOn, scrBox, offScreen, markBoxes };
}

// validateMedia 的一節：STEP 膠囊壓到紅框、沒寫 stepsSide → 換到右邊（改 capsule）
function capsuleSide({ m, seg, badge, capsule, capAt, markBoxes }) {
  // 膠囊壓到紅框、沒寫 stepsSide → 換到右邊（右邊也壓到、或右上有小節角標就留左邊，下面的碰撞檢查會 ⚠）
  if (capsule && seg.stepsSide == null) {
    const hitAt = (box) => m.marks.some((mk) => markBoxes(mk, capsule.from, capsule.to).some((b) => hits(box, b)));
    const right = capAt('right');
    if (hitAt(capsule.box) && !hitAt(right) && !(badge && hits(right, badge.box))) Object.assign(capsule, { box: right, side: 'right' });
  }
}

// validateMedia 的一節：說明卡擺位置（m.callouts）
function placeCallouts({ m, F, badge, callouts, capsule, camErr, scrBox, offScreen, lensAt, cutWarn, pipOn, ov, markBoxes, err, warn }) {
  // --- 說明卡：擺位置（運鏡、紅框、膠囊都定了）---
  m.callouts = [];
  for (const co of callouts) {
    const what = `callouts[${co.i}]`;
    if (camErr(what, co.at, co.until)) continue;
    const bx = scrBox(co.ref ? co.ref.box : co.box, co.at);
    if (offScreen(bx)) { err(`${what}.box 在畫面外（fit "cover" 裁掉了）→ 改 fit "contain"，或框畫面上看得到的地方`); continue; }
    const j = lensAt(co.at, co.until);
    if (j >= 0) warn(`${what} 和放大鏡 lens[${m.lenses[j].i}] 同時出現，卡片會被壓暗 → 錯開時間`);
    cutWarn(what, co.at, co.until);
    if (F.pip && pipOn(co.at, co.until) && inter(bx, F.pip) > 0.3 * (bx[2] - bx[0]) * (bx[3] - bx[1])) warn(`${what} 的框被右下角的子母畫面擋住（卡片指的東西看不到）→ 這段寫 "pip": false，或先用 moves 把那一塊推到畫面中間`);
    const e8 = co.ref ? MARK.pad + MARK.sw / 2 : CALLOUT.edge;
    const R = [bx[0] - e8, bx[1] - e8, bx[2] - bx[0] + 2 * e8, bx[3] - bx[1] + 2 * e8];
    const avoid = [...F.avoid];
    if (F.pip && pipOn(co.at, co.until)) avoid.push({ box: F.pip, why: F.pipWhy });
    if (capsule && ov(co.at, co.until, capsule.from, capsule.to)) avoid.push({ box: capsule.box, why: '壓到 STEP 膠囊' });
    if (badge) avoid.push({ box: badge.box, why: BADGE_WHY });
    for (const o of m.callouts) if (ov(co.at, co.until, o.at, o.until)) avoid.push({ box: o.card, why: `壓到 callouts[${o.i}]` }, { box: xyxy(o.R), why: `壓到 callouts[${o.i}]` });
    for (const mk of m.marks) if (ov(co.at, co.until, mk.at, mk.until)) for (const b of markBoxes(mk, co.at, co.until)) avoid.push({ box: grow(b, 2), why: `壓到 marks[${mk.i}] 的紅框` });
    const w = cardWidth(co.text, !!co.iconSvg);
    const p = placeCallout({ R, w, side: co.side, avoid, F });
    if (!p.side) {
      const sd = co.side || SIDES[0];
      const why = (p.fail[sd] || []).join('、');
      err(`${what} 的卡片放 ${sd} 會${why} → ${p.alt ? `改 "side": "${p.alt}"（放得下）` : '四邊都放不下：text 縮短、拿掉 icon，或先用 moves 把那一塊推到畫面中間（運鏡要在標註之前結束）'}`);
      continue;
    }
    m.callouts.push({ ...co, k: m.callouts.length + 1, R: R.map(ri), side: p.side, card: p.card, anchor: p.anchor, x: p.x, top: p.top, lead: p.lead });
  }
}

// validateMedia 的一節：聚光燈（m.spots）
function mediaSpots({ m, seg, e, F, ov, lensAt, camErr, scrBox, offScreen, cutWarn, pipOn, keysOk, tAt, inSeg, boxOf, err, warn }) {
  // --- 聚光燈 ---
  m.spots = [];
  if (Array.isArray(seg.spot)) seg.spot.forEach((sp, i) => {
    const what = `spot[${i}]`;
    if (!keysOk(sp, what, ['at', 'until', 'box'])) return;
    const at = tAt(sp.at, `${what}.at`);
    if (at == null || !inSeg(at, `${what}.at`)) return;
    let until = sp.until != null ? tAt(sp.until, `${what}.until`) : e;
    if (until == null) return;
    if (until > e) until = e;
    if (until <= at + 1e-6) { err(`${what}.until（${fmt(until)}）要晚於 at（${fmt(at)}）→ until 往後延，或不寫（預設到段尾）`); return; }
    const box = boxOf(sp.box, `${what}.box`);
    if (!box) return;
    const need = 2 * SPOT.fade + READ;
    if (until - at < need - 1e-6) { err(`${what} 只有 ${r3(until - at)}s（要 ≥ ${need}s：淡入 ${SPOT.fade}＋停 ${READ}＋淡出 ${SPOT.fade}）→ until 延到 ${fmt(at + need)} 之後`); return; }
    const o = m.spots.find((x) => ov(at, until, x.at, x.until));
    if (o) { err(`${what} 和 spot[${o.i}] 時間重疊 → 一次只放一個聚光燈，錯開 at／until`); return; }
    const j = lensAt(at, until);
    if (j >= 0) { err(`${what} 和放大鏡 lens[${m.lenses[j].i}] 時間重疊（會壓暗兩層）→ 錯開，或只留一個`); return; }
    if (camErr(what, at, until)) return;
    const bx = scrBox(box, at);
    if (offScreen(bx)) { err(`${what}.box 在畫面外（fit "cover" 裁掉了）→ 改 fit "contain"，或框畫面上看得到的地方`); return; }
    cutWarn(what, at, until);
    const hole = [ri(bx[0] - SPOT.pad), ri(bx[1] - SPOT.pad), ri(bx[2] - bx[0] + 2 * SPOT.pad), ri(bx[3] - bx[1] + 2 * SPOT.pad)];
    const holeBox = xyxy(hole);
    if (F.pip && pipOn(at, until) && inter(holeBox, F.pip) > 0.3 * hole[2] * hole[3]) warn(`${what} 的亮區被右下角的子母畫面擋住（全畫面變暗卻看不到重點）→ 這段寫 "pip": false，或先用 moves 把那一塊推到畫面中間`);
    m.spots.push({ i, k: m.spots.length + 1, at, until, hole, ready: r3(at + SPOT.fade) });
  });
}

// validateMedia 的一節：069 tape 截圖下方一行字（m.caption）：出現時間、圖示、位置（截圖下緣下面 gap、水平置中），標註要避開它
function mediaCaption({ m, s, F, icons, tAt, inSeg, err }) {
  const c = m.caption, G = m.geo;
  const at = c.at == null ? r3(s + TAPE.drop + TAPE.gap + TAPE.dur) : tAt(c.at, 'caption.at');
  if (at == null || (c.at != null && !inSeg(at, 'caption.at'))) { m.caption = null; return; }
  let iconSvg = null;
  if (c.icon !== 'none') {
    const lib = icons || (iconCache ||= loadIcons(TEMPLATE_DIR));
    iconSvg = typeof c.icon === 'string' ? lib.get(c.icon) : null;
    if (!iconSvg) { err(`caption.icon：找不到圖示「${c.icon}」（kit/icons.json；相近：${nearest(String(c.icon), lib.names).join('、')}）→ 改成相近的名稱，或寫 "none"`); m.caption = null; return; }
  }
  const w = capWidth(c.text, !!iconSvg), top = Math.round(G.top + G.height + CAPTION.gap), left = Math.round(G.left + G.width / 2 - w / 2);
  m.caption = { ...c, at, iconSvg, box: [left, top, left + w, top + CAPTION.h] };
  F.avoid = [...(F.avoid || []), { box: grow(m.caption.box, ARROW.pad), why: '壓到截圖下方的字（caption）' }];
}

// validateMedia 的一節：箭頭（m.arrows；回傳拿掉了幾支）
function mediaArrows({ m, seg, s, cues, e, W, H, F, capsule, badge, ov, lensAt, camErr, cutWarn, camAt, toStage, pipOn, markBoxes, keysOk, tAt, inSeg, err, warn }) {
  // --- 箭頭 ---
  m.arrows = [];
  let dropped = 0;
  // 069 接力：先安靜地算每一支的 [at, until]（寫錯的留給下面逐支檢查時報），看前後一支是不是貼著它
  const quiet = (v) => {
    if (v == null) return null;
    const t = parseTime(v);
    if (t.error || t.kind === 'abs') return null;
    if (t.kind === 'rel') return r3(s + t.off);
    const c = cueSeconds(t, cues);
    return c.error ? null : c.sec;
  };
  const span = (Array.isArray(seg.arrows) ? seg.arrows : []).map((ar) => {
    const a = quiet(ar?.at), u = ar?.until != null ? quiet(ar.until) : a == null ? null : r3(a + ARROW.dflt);
    return a == null || u == null ? null : [a, Math.min(u, e)];
  });
  const touches = (x, y) => !!(x && y && Math.abs(y[0] - x[1]) <= ARROW.touch + 1e-6);
  const need = 2 * ARROW.fade + READ;
  if (Array.isArray(seg.arrows)) seg.arrows.forEach((ar, i) => {
    const what = `arrows[${i}]`;
    if (!keysOk(ar, what, ['at', 'until', 'to', 'from'])) return;
    const at = tAt(ar.at, `${what}.at`);
    if (at == null || !inSeg(at, `${what}.at`)) return;
    let until = ar.until != null ? tAt(ar.until, `${what}.until`) : r3(at + ARROW.dflt);
    if (until == null) return;
    if (until > e) until = e;
    if (until <= at + 1e-6) { err(`${what}.until（${fmt(until)}）要晚於 at（${fmt(at)}）→ until 往後延，或不寫（預設 at＋3 秒）`); return; }
    const to = ar.to;
    if (!Array.isArray(to) || to.length !== 2 || !to.every(isNum)) { err(`${what}.to 要寫 [x, y]（箭頭要指的點，素材本身的像素座標，用 media.mjs frame --grid 讀），現在是 ${JSON.stringify(to)} → 改成兩個數字的陣列`); return; }
    if (to[0] < -2 || to[1] < -2 || to[0] > W + 2 || to[1] > H + 2) { err(`${what}.to [${to.join(', ')}] 超出素材範圍 ${W}×${H} → 座標是素材原尺寸的像素（不是 ${F.W}×${F.H} 的畫面座標），用 media.mjs frame --grid 重讀`); return; }
    if (ar.from != null && !Object.hasOwn(DIRS, ar.from)) { err(`${what}.from 只能是 ${Object.keys(DIRS).map((d) => `"${d}"`).join('、')}（箭尾在箭尖的哪個方向；不寫＝自動挑），現在是 ${JSON.stringify(ar.from)} → 改成這 8 個之一，或刪掉 from`); return; }
    const linked = touches(span[i - 1], span[i]) || touches(span[i], span[i + 1]);
    if (linked && until - at < ARROW.link - 1e-6) { err(`${what} 只有 ${r3(until - at)}s（接力的每一支要 ≥ ${ARROW.link}s：彈進來或滑過來 ${ARROW.enter}＋停一下）→ at 提早或 until 延到 ${fmt(at + ARROW.link)} 之後`); return; }
    if (!linked && until - at < need - 1e-6) { err(`${what} 只有 ${r3(until - at)}s（要 ≥ ${need}s：淡入 ${ARROW.fade}＋停 ${READ}＋淡出 ${ARROW.fade}）→ until 延到 ${fmt(at + need)} 之後，或不寫 until（預設 at＋${ARROW.dflt} 秒）；要跟著講到的東西換目標，下一支的 at 寫成這一支的 until（接力）`); return; }
    const j = lensAt(at, until);
    if (j >= 0) { warn(`${what} 在放大鏡 lens[${m.lenses[j].i}] 期間，已拿掉（放大鏡會蓋住）`); dropped++; return; }
    const o = m.arrows.find((x) => ov(at, until, x.at, x.until) && Math.abs(at - x.until) > ARROW.touch + 1e-6);
    if (o) { err(`${what} 和 arrows[${o.i}] 時間重疊 → 一次只放一支箭頭，錯開 at／until`); return; }
    if (camErr(what, at, until)) return;
    cutWarn(what, at, until);
    const c = camAt(at), sp = toStage([to[0], to[1], 0, 0]);
    const P = [c.x + c.z * sp[0], c.y + c.z * sp[1]];
    const avoid = [...F.avoid], rings = [];
    if (capsule && ov(at, until, capsule.from, capsule.to)) avoid.push({ box: grow(capsule.box, ARROW.pad), why: '壓到 STEP 膠囊' });
    if (badge) avoid.push({ box: grow(badge.box, ARROW.pad), why: BADGE_WHY });
    for (const co of m.callouts) if (ov(at, until, co.at, co.until)) { avoid.push({ box: grow(co.card, ARROW.pad), why: `壓到 callouts[${co.i}]` }); rings.push({ box: xyxy(co.R), why: '壓到紅框' }); }
    for (const mk of m.marks) if (ov(at, until, mk.at, mk.until)) for (const b of markBoxes(mk, at, until)) rings.push({ box: b, why: '壓到紅框' });
    const p = placeArrow({ P, from: ar.from ?? null, avoid, rings, pip: F.pip && pipOn(at, until) ? F.pip : null, F });
    if (!p.ok) {
      const why = [...new Set(Object.values(p.why).flat())].join('、');
      warn(`${what} 找不到不擋字的位置（${why}），已拿掉（作者規則：找不到位置就不放）→ 換一個 to（目標已有紅框時改指紅框外緣），或只用紅框 marks`);
      dropped++;
      return;
    }
    if (p.alt) { err(`${what} 從 "${ar.from}" 方向放會${p.why[ar.from].join('、')} → 改 "from": "${p.alt}"（放得下）`); return; }
    m.arrows.push({ i, k: m.arrows.length + 1, at, until, from: p.from, len: p.len, u: p.u, tip: p.tip, base: p.base, tail: p.tail, c1: p.c1, c2: p.c2, body: p.body, ready: r3(at + ARROW.enter) });
  });
  // 069 接力：貼著的兩支串起來（上一支的 until 對齊下一支的 at）；同方向、同長度的下一支是滑過來的
  for (let k = 0; k + 1 < m.arrows.length; k++) {
    const a = m.arrows[k], b = m.arrows[k + 1];
    if (Math.abs(b.at - a.until) > ARROW.touch + 1e-6) continue;
    a.until = b.at; a.next = b.k; b.prev = a.k; b.glide = a.from === b.from && a.len === b.len;
    if (b.glide) b.ready = r3(b.at + ARROW.glide);
  }
  for (const a of m.arrows) {
    if (a.prev) continue;
    let z = a; const ids = [a.i];
    while (z.next) { z = m.arrows[z.next - 1]; ids.push(z.i); }
    if (z.until - a.at >= need - 1e-6) continue;
    if (ids.length > 1) err(`arrows[${ids[0]}]–arrows[${ids.at(-1)}] 接力合起來只有 ${r3(z.until - a.at)}s（要 ≥ ${need}s，觀眾才看得清箭頭指到哪）→ 最後一支的 until 延到 ${fmt(a.at + need)} 之後`);
    else err(`arrows[${a.i}] 只有 ${r3(a.until - a.at)}s（要 ≥ ${need}s：淡入 ${ARROW.fade}＋停 ${READ}＋淡出 ${ARROW.fade}）→ 接力的另一支被拿掉了：until 延到 ${fmt(a.at + need)} 之後`);
  }
  return dropped;
}

// 066 橫式步驟標籤（作者：「左邊跟右邊都有步驟，也會讓人產生混亂…原則上建議保存右上，左邊的或許是跟著操作移動」）：
// 每一步找它 at 到下一步 at（或段尾）之間出現的、正在操作的東西：紅框 → 箭頭 → 說明卡 → 放大鏡 → 這一步期間推近的框（同一種取最早出現的；
// 比這一步早 early 秒內出現的也算，前一步就在的不算；在這一步裡至少露 show 秒），標籤貼在它外側（左上外緣 → 下緣 → 右側，離框 gap），用錄影座標放、跟著運鏡移動；
// 整個標籤露出的期間都要在可見區裡（安全區／框內 inset ∩ 錄影），不壓小節角標、子母畫面、說明卡、紅框、箭頭、放大鏡的鏡片。
// 找不到、或三邊都放不下 → 錄影可見區左下角（離框邊 inset，和角標同一個標準），不跟運鏡
const TAG = { gap: 12, show: 0.5, early: 0.5, sides: ['top', 'bottom', 'right'] };
function placeStepTags({ m, s, e, F, G, stepList, badge, camAt, toStage, pipOn, ov }) {
  if (F.format === 'portrait' || !stepList.length) return;
  const h = STEP.h;
  const inv = (r, c) => [(r[0] - c.x) / c.z, (r[1] - c.y) / c.z, r[2] / c.z, r[3] / c.z];   // 畫面 [x, y, w, h] → stage
  // 紅框（跟捲動）在 t 那一刻的 stage 矩形（移動中算還沒移）
  const markRect = (mk, t) => { let r = mk.rect; for (const p of mk.path) if (t >= p.at + p.dur - 1e-6) r = p.rect; return r; };
  // 可見區（畫面座標，t 那一刻）：安全區（有錄影畫面框＝框內 inset）∩ 錄影本身
  const region = (t) => { const R = xyxy(toScreen([G.left, G.top, G.width, G.height], camAt(t))); return [Math.max(F.safe[0], R[0]), Math.max(F.safe[1], R[1]), Math.min(F.safe[2], R[2]), Math.min(F.safe[3], R[3])]; };
  const corner = (w) => {
    const left = F.win ? F.step.left : Math.max(F.step.left, Math.round(G.left) + STEP.inset);
    const bottom = F.win ? F.safe[3] : Math.min(F.safe[3], Math.round(G.top + G.height) - STEP.inset);
    return [left, bottom - h, left + w, bottom];
  };
  stepList.forEach((sp, k) => {
    const next = stepList[k + 1];
    const a = sp.at, b = next ? next.at : e;
    const v0 = sp.carry ? s : sp.at, v1 = next ? Math.min(e, next.at + STEP.swOut) : e;   // 標籤露出的期間
    const w = textPx(sp.text) + STEP.extra;
    const shown = (x0, x1) => x0 >= a - TAG.early - 1e-6 && x0 < b - 1e-6 && Math.min(x1, b) - Math.max(x0, a) >= Math.min(TAG.show, (b - a) / 2) - 1e-6;
    const earliest = (xs) => xs.filter((x) => shown(x.a, x.b)).sort((p, q) => p.a - q.a)[0] || null;
    const target = earliest(m.marks.map((mk) => ({ a: mk.at, b: mk.until, name: `marks[${mk.i}]`, rect: markRect(mk, Math.max(a, mk.at)) })))
      || earliest(m.arrows.map((ar) => ({ a: ar.at, b: ar.until, name: `arrows[${ar.i}]`, rect: inv(xywh(arrowBox(ar)), camAt(ar.at)) })))
      || earliest(m.callouts.map((co) => ({ a: co.at, b: co.until, name: `callouts[${co.i}]`, rect: inv(co.R, camAt(co.at)) })))
      || earliest(m.lenses.map((L) => ({ a: L.la, b: L.lb, name: `lens[${L.i}]`, rect: inv(L.R, camAt(L.la)) })))
      || earliest(m.cams.map((c, j) => ({ c, end: m.cams[j + 1]?.t0 ?? e })).filter(({ c }) => c.box).map(({ c, end }) => ({ a: c.t0, b: end, name: c.open ? c.src : `moves[${c.i}]`, rect: toStage(c.box) })));
    let tag = null;
    if (target) {
      // 檢查的時間點：露出的那一刻、期間每個運鏡停下來的那一刻、最後一刻（運鏡是線性內插，端點都在可見區裡，中間也在）
      const ts = [v0, ...m.cams.map((c) => c.t0 + c.dur).filter((t) => t > v0 + 1e-6 && t < v1 - 1e-6), Math.max(v0, v1 - 0.01)];
      const fixed = [...F.avoid];
      if (badge) fixed.push({ box: badge.box, why: BADGE_WHY });
      if (F.pip && pipOn(v0, v1)) fixed.push({ box: F.pip, why: F.pipWhy });
      for (const co of m.callouts) if (ov(v0, v1, co.at, co.until)) fixed.push({ box: co.card }, { box: xyxy(co.R) });
      for (const ar of m.arrows) if (ov(v0, v1, ar.at, ar.until)) fixed.push({ box: arrowBox(ar) });
      for (const L of m.lenses) if (ov(v0, v1, L.la, L.lb)) fixed.push({ box: xyxy(L.outer) });
      const marksOn = m.marks.filter((mk) => ov(v0, v1, mk.at, mk.until));
      const blocked = (bx, t) => fixed.some((x) => hits(bx, x.box)) || marksOn.some((mk) => hits(bx, grow(xyxy(toScreen(markRect(mk, t), camAt(t))), 2)));
      const [X, Y, Wd, Ht] = target.rect, R0 = xyxy(toScreen(target.rect, camAt(v0))), g0 = region(v0);
      const dx = Math.min(Math.max(R0[0], g0[0]), g0[2] - w) - R0[0], dy = Math.min(Math.max(R0[1], g0[1]), g0[3] - h) - R0[1];
      const opts = { top: { anchor: [X, Y], off: [dx, -TAG.gap - h] }, bottom: { anchor: [X, Y + Ht], off: [dx, TAG.gap] }, right: { anchor: [X + Wd, Y], off: [TAG.gap, dy] } };
      for (const side of TAG.sides) {
        const o = opts[side];
        const boxAt = (t) => { const c = camAt(t), x = c.x + c.z * o.anchor[0] + o.off[0], y = c.y + c.z * o.anchor[1] + o.off[1]; return [x, y, x + w, y + h]; };
        const fits = ts.every((t) => { const bx = boxAt(t), g = region(t); return bx[0] >= g[0] - 1e-6 && bx[1] >= g[1] - 1e-6 && bx[2] <= g[2] + 1e-6 && bx[3] <= g[3] + 1e-6 && !blocked(bx, t); });
        if (fits) { tag = { side, target: target.name, anchor: o.anchor.map((v) => +v.toFixed(2)), off: o.off.map((v) => +v.toFixed(2)), box: boxAt(v0).map(ri) }; break; }
      }
    }
    sp.tag = { ...(tag || { side: 'corner', target: null, anchor: null, off: null, box: corner(w) }), from: r3(v0), to: r3(v1) };
  });
}

// validateMedia 的一節：STEP 膠囊（直式）壓到說明卡的框、亮區、紅框（⚠）；066 橫式改查放在左下角的步驟標籤（貼著東西的那些擺位置時已經避開）
function capsuleCollisions({ m, capsule, stepList, ov, markBoxes, warn }) {
  // --- 橫式步驟標籤（左下角）碰撞（⚠）---
  for (const sp of stepList) {
    if (sp.tag?.side !== 'corner') continue;
    const bx = sp.tag.box, told = new Set();
    const hit = (b, a, b2, name) => {
      if (told.has(name) || !ov(sp.tag.from, sp.tag.to, a, b2) || !hits(bx, b)) return;
      told.add(name);
      warn(`steps[${sp.i}] 的步驟標籤「${sp.text}」（錄影左下角 x ${bx[0]}–${bx[2]}、y ${bx[1]}–${bx[3]}）在 ${fmt(Math.max(sp.tag.from, a))} 壓到 ${name} → 加一個紅框 marks 指出這一步在操作哪裡（標籤會貼在紅框旁邊），或錯開時間`);
    };
    for (const co of m.callouts) { hit(xyxy(co.R), co.at, co.until, `callouts[${co.i}] 的紅框`); hit(co.card, co.at, co.until, `callouts[${co.i}] 的卡片`); }
    for (const s2 of m.spots) hit(xyxy(s2.hole), s2.at, s2.until, `spot[${s2.i}] 的亮區`);
    for (const ar of m.arrows) hit(arrowBox(ar), ar.at, ar.until, `arrows[${ar.i}]`);
    for (const mk of m.marks) for (const b of markBoxes(mk, sp.tag.from, sp.tag.to)) hit(b, mk.at, mk.until, `marks[${mk.i}] 的紅框`);
  }
  // --- 膠囊碰撞（⚠）---
  if (capsule) {
    const told = new Set();
    const hit = (b, a, b2, name) => {
      if (told.has(name) || !ov(capsule.from, capsule.to, a, b2) || !hits(capsule.box, b)) return;
      told.add(name);
      warn(`STEP 膠囊（x ${capsule.box[0]}–${ri(capsule.box[2])}、y ${capsule.box[1]}–${capsule.box[3]}）在 ${fmt(Math.max(capsule.from, a))} 壓到 ${name} → 換 side／from、用 moves 把那一塊往下推，或錯開時間`);
    };
    for (const co of m.callouts) hit(xyxy(co.R), co.at, co.until, `callouts[${co.i}] 的紅框`);
    for (const sp of m.spots) hit(xyxy(sp.hole), sp.at, sp.until, `spot[${sp.i}] 的亮區`);
    for (const mk of m.marks) for (const b of markBoxes(mk, capsule.from, capsule.to)) hit(b, mk.at, mk.until, `marks[${mk.i}] 的紅框`);
  }
}

// validateMedia 的一節：小節角標蓋到膠囊、說明卡的框、亮區、紅框（⚠）
function badgeCollisions({ m, badge, capsule, markBoxes, warn }) {
  // --- 小節角標碰撞（⚠）：膠囊指定放右上、紅框／亮區在角標底下（角標蓋在錄影上，z 55）---
  // 角標只有橫式有；橫式沒有膠囊（capsule null），步驟標籤擺位置時已經避開角標（placeStepTags）
  if (badge) {
    const told = new Set();
    const where = `x ${ri(badge.box[0])}–${ri(badge.box[2])}、y ${badge.box[1]}–${badge.box[3]}`;
    const hit = (b, a, name) => {
      if (told.has(name) || !hits(badge.box, b)) return;
      told.add(name);
      warn(`${name}在 ${fmt(a)} 被右上角的小節角標（${where}）蓋住 → 用 moves 把那一塊推到畫面中間，或這一段寫 "badge": false（先不顯示角標）`);
    };
    if (capsule && hits(capsule.box, badge.box)) hit(capsule.box, capsule.from, 'STEP 膠囊（"stepsSide": "right"）');
    for (const co of m.callouts) hit(xyxy(co.R), co.at, `callouts[${co.i}] 的紅框`);
    for (const sp of m.spots) hit(xyxy(sp.hole), sp.at, `spot[${sp.i}] 的亮區`);
    for (const mk of m.marks) for (const b of markBoxes(mk, mk.at, mk.until)) hit(b, mk.at, `marks[${mk.i}] 的紅框`);
    for (const L of m.lenses) hit(xyxy(L.R), L.la, `lens[${L.i}] 要放大的地方`);   // 104 放大鏡的框常常就是要點的按鈕
  }
}

// validateMedia 的一節：等待卡（m.waits）
function mediaWaits({ it, m, s, F, G, tm, cues, waitLead, warn }) {
  // --- 等待卡：沒人講話的 ×5 以上快轉（WAIT）；位置＝錄影可見區的中心，不壓到講者小視窗、右側步驟清單 ---
  m.waits = [];
  if (m.kind === 'video' && m.hold == null && !m.waitOff) {
    const lines = m.waitLines || ['處理中'];
    const px = (t, size) => [...t].reduce((a, ch) => a + (ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) <= 0x7e ? size * 0.6 : size), 0);
    const cardW = Math.min(WAIT.maxW, Math.max(WAIT.minW, Math.ceil(2 * WAIT.padX + Math.max(px(lines[0], WAIT.title), lines[1] ? px(lines[1], WAIT.sub) : 0))));
    const limR = m.side ? G.left + G.width - 16 : F.format !== 'portrait' && F.pip ? F.pip[0] - 24 : F.W - 40, limL = m.side ? G.left + 16 : F.win ? F.safe[0] : 40;
    const scale = Math.min(1, Math.round(((limR - limL) / cardW) * 1000) / 1000);
    const w = cardW * scale, cx = Math.round(Math.min(Math.max(G.left + G.width / 2, limL + w / 2), limR - w / 2)), cy = Math.round(G.top + G.height / 2);
    const spans = waitSpans(it, (x) => (tm.identity ? x : tm.map(x)), cues, tm);
    // 從最後一個往前處理：補定格會多一個 knot，前面的編號才不會跑掉
    m.waits = spans.map((x, k) => ({ x, k })).reverse().map(({ x, k }) => {
      const lead = x.knots && waitLead > WAIT.lead ? Math.max(WAIT.lead, Math.min(waitLead, r3(x.b - x.a - WAIT.minCard))) : WAIT.lead;
      if (x.knots && lead > WAIT.lead + 1e-6) holdResult(m.retime, x.knots[0], x.knots[1], lead);
      const end = r3(x.b - lead), speed = r3(x.real / (end - x.a));
      return { a: x.a, b: x.b, real: x.real, speed, k: k + 1, end, lines, cardW, scale, cx, cy, times: Math.max(WAIT.speed, Math.round(speed)) };
    }).reverse();
    if (m.waits.length && !m.waitLines) warn(`等待卡（${m.waits.map((x) => `${r3(x.a - s)}–${r3(x.b - s)}s，實際 ${realText(x.real)}`).join('、')}）沒有寫在等什麼，卡片上只會寫「處理中」→ 這段加 "wait": "在等什麼"（1–2 行、用「｜」分行、每行 ≤ ${WAIT.maxLen} 字，例 "AI 逐張辨識收據｜寫入 Excel"）；不要等待卡寫 "wait": false`);
    else if (!m.waits.length && m.waitLines) warn(`wait：這段沒有「×${WAIT.speed} 以上、至少 ${WAIT.minLen} 秒、沒人講話」的快轉，等待卡不會出現 → 確認 retime／out 的快轉夠快夠長、那幾秒沒有字幕；用不到就拿掉 wait`);
  }
}

// validateMedia 的一節（055，specs/054 G11–G16、055 N8）：錄影段的畫面檢查，都是 ⚠：
// 直式第一格黑底（C10）、推近切掉整頁（C12）、不是從頁首開始（C13）、紅框出現時在捲動（C14）、隱私沒打碼（C16）、慢放捲動（C17）、錄影停住太久（N8）
// events.json（media.mjs scan）、盤點筆記沒有時，用到它們的那幾條不量
function mediaGuards(mc) {
  mediaBlack(mc);
  mediaCutBlock(mc);
  mediaPageTop(mc);
  markScroll(mc);
  mediaPrivacy(mc);
  markUnderRedact(mc);
  slowScroll(mc);
  mediaHold(mc);
}
const r1 = (v) => Math.round(v * 10) / 10;
const scrollWord = (px) => `往${px > 0 ? '下' : '上'}捲 ${Math.round(Math.abs(px))} px`;

// C10：直式第一格（start 或全景），上半資訊窗（y 240–900）沒被錄影蓋到的比例 > 10%
function mediaBlack({ m, s, F, G, camAt, warn }) {
  if (F.format !== 'portrait' || !F.panel) return;
  const win = xyxy(F.focus), R = xyxy(toScreen([G.left, G.top, G.width, G.height], camAt(s)));
  const black = 1 - inter(R, win) / ((win[2] - win[0]) * (win[3] - win[1]));
  if (black > BLACK_MAX + 1e-6) warn(`上半第一格有 ${Math.round(black * 100)}% 是黑底（${m.kind === 'video' || m.hold != null ? '錄影' : '圖片'}只蓋到 x ${ri(Math.max(win[0], R[0]))}–${ri(Math.min(win[2], R[2]))}、y ${ri(Math.max(win[1], R[1]))}–${ri(Math.min(win[3], R[3]))}）→ 寫 "start": [x,y,w,h] 推到操作區，或 "fit": "cover"`);
}

// C12：推近（start、moves）後畫面上看得到的錄影寬度，不到那一刻整頁版面（換頁事件的框，寬 ≥ 錄影 60%）寬度的 85%，
// 而且停在這個鏡位的期間沒有紅框、說明卡、箭頭、聚光燈、放大鏡（＝在展示整頁，不是要看清某一塊）
function mediaCutBlock({ m, s, e, W, G, VX, VW, srcAt, ev, warn }) {
  if (!ev) return;
  const pages = ev.events.filter((x) => x.kind === '換頁' && x.box?.[2] >= CUT_BLOCK.page * W);
  if (!pages.length) return;
  // 066 橫式的起始鏡位要推完（m.open）才看得到那一塊：量推完那一刻
  const first = m.open ? { name: m.open.src, a: m.open.t0, t: r3(m.open.t0 + m.open.dur), cam: m.start } : m.start ? { name: 'start', a: s, t: s, cam: m.start } : null;
  const shots = [...(first ? [first] : []), ...m.cams.filter((c) => c.box && !c.open).map((c) => ({ name: `moves[${c.i}]`, a: c.t0, t: c.t0 + c.dur, cam: c.to }))];
  const ann = [...m.marks, ...m.callouts, ...m.arrows, ...m.spots].map((x) => [x.at, x.until]).concat(m.lenses.map((x) => [x.la, x.lb]));
  for (const x of shots) {
    if (x.cam.z <= 1 + 1e-3) continue;
    const next = m.cams.find((c) => c.t0 >= x.t - 1e-6), hold = [x.a, next ? next.t0 + next.dur : e];
    if (ann.some(([a, b]) => a < hold[1] - 1e-6 && b > hold[0] + 1e-6)) continue;
    const src = srcAt(x.t);
    const pg = src == null ? null : [...pages].reverse().find((p) => p.t <= src + 1e-6);
    if (!pg) continue;
    const x0 = ((VX - x.cam.x) / x.cam.z - G.left) / G.kx + (G.ox || 0), x1 = ((VX + VW - x.cam.x) / x.cam.z - G.left) / G.kx + (G.ox || 0);
    const [lx, , lw] = pg.box, keep = Math.max(0, Math.min(x1, lx + lw) - Math.max(x0, lx)) / lw;
    if (keep < CUT_BLOCK.keep - 1e-6) warn(`${x.name} 推近後只看得到整頁版面寬度的 ${Math.round(keep * 100)}%（錄影第 ${r1(src)}s 那一頁 [${pg.box.join(', ')}]），整頁被切掉、看起來像網頁破版 → 展示整頁不推近（拿掉這個${x.name === 'start' ? ' start' : '運鏡'}）；要看某一塊就框整欄`);
  }
}

// C13：段的起點那一格頁面正在往下捲（頁首一閃就不見）；或離最近一次換頁（沒有就從錄影開頭）已經往下捲超過 80 px、
// 而且這段沒有紅框、說明卡、箭頭、聚光燈、放大鏡（有指著下面某一塊時，從那裡開始是刻意的）→ 頁首看不到。
// 只算整頁的捲動（捲動框寬 ≥ 錄影 60%；視窗裡一小塊清單的捲動不算）；定格（hold、retime 一開始就停住）只看已經捲了多少
function mediaPageTop({ m, s, e, W, srcAt, ev, warn }) {
  const scrolls = (ev?.scrolls || []).filter((c) => c.box?.[2] >= CUT_BLOCK.page * W);
  if (!scrolls.length) return;
  const src0 = srcAt(s);
  if (src0 == null) return;
  // 捲動中途被標成「換頁」的（捲動時整片在變）不算換頁
  const pg = [...ev.events].reverse().find((p) => p.kind === '換頁' && p.t <= src0 + 1e-6 && !scrolls.some((c) => p.t > c.from + 1e-6 && p.t < c.to - 1e-6));
  const base = pg ? pg.t : 0, list = scrolls.filter((c) => c.from >= base - 1e-6 && c.from < src0 - 1e-6);
  const px = list.reduce((a, c) => a + c.px * (c.to > src0 ? (src0 - c.from) / Math.max(1e-6, c.to - c.from) : 1), 0);
  // 「正在捲」要錄影在起點真的往下播（定格、retime 一開始就停住的只看已經捲了多少）
  const plays = m.hold == null && srcAt(Math.min(e, s + 0.3)) > src0 + 0.05;
  const now = plays ? list.find((c) => c.to > src0 + 1e-6 && c.px > PAGE_TOP.px) : null;
  const pointed = [m.marks, m.callouts, m.arrows, m.spots, m.lenses].some((x) => x?.length);
  if ((px <= PAGE_TOP.px || pointed) && !now) return;
  const first = list[0], fix = r1(Math.min(first.from, Math.max(pg ? Math.min(pg.settled, pg.t + 0.5) : 0, first.from - PAGE_TOP.hold)));
  const what = !now ? `起點那一格（錄影第 ${r1(src0)}s）頁面已經往下捲了 ${Math.round(px)} px，頁首看不到` : `起點那一格（錄影第 ${r1(src0)}s）頁面正在往下捲（${now.from}–${now.to}s 捲 ${now.px} px），頁首一閃就不見`;
  warn(`${what}${pg ? `（${pg.t}s 換頁之後）` : ''} → ${m.retime ? 'retime 第一點的 src' : m.hold != null ? 'hold' : 'in'} 改成 ${fix}（換頁後、捲動前），網頁、工具頁從剛打開、停在最上方的那一格開始播`);
}

// C14：紅框出現期間（含最後一框多停的那段）錄影在捲動、捲動的範圍碰到紅框、紅框沒有 path → 框停在空的地方
function markScroll({ m, marks, srcAt, segAt, markScrolls, warn }) {
  if (!markScrolls?.length || m.kind !== 'video' || m.hold != null) return;
  for (const mk of marks) {
    if (mk.path.length) continue;
    const sa = srcAt(mk.at), sb = srcAt(mk.until);
    for (const sc of markScrolls) {
      if (sc.to <= sa + 1e-6 || sc.from >= sb - 1e-6 || !hits(xyxy(sc.box), xyxy(mk.box))) continue;
      const px = sc.px * Math.min(1, (Math.min(sc.to, sb) - Math.max(sc.from, sa)) / Math.max(1e-6, sc.to - sc.from));
      if (Math.abs(px) < MARK_SCROLL.px) continue;
      const t0 = segAt(Math.max(sc.from, sa)), t1 = segAt(Math.min(sc.to, sb));
      const fix = sc.from > sa + 1e-6 && t0 != null ? `until 收在 ${fmt(t0)} 之前` : `at 延到捲完（${fmt(t1 ?? mk.until)}）之後`;
      warn(`marks[${mk.i}]（${fmt(mk.at)}–${fmt(mk.until)}）出現期間錄影${scrollWord(px)}（錄影 ${r1(Math.max(sc.from, sa))}–${r1(Math.min(sc.to, sb))}s），框會停在空的地方 → 加 path 跟過去，或 ${fix}`);
      break;
    }
  }
}

// C16：盤點筆記記的隱私（帳號、家目錄路徑、頭像、email、通知），播到時在畫面上、又沒被 redact 蓋住（≥ 90%；或範圍裡已經拆成小塊遮，121）
function mediaPrivacy({ m, s, e, F, tm: tm0, srcAt, camAt, toStage, warn }) {
  const items = privacyOf(m.projectDir, m.src);
  if (!items.length) return;
  const tm = tm0 || TM_ID;
  const rec = m.kind === 'video' || m.hold != null, moving = m.kind === 'video' && m.hold == null;
  const r0 = tm.unmapStart(s), fl = flowOf(tm);
  const fileAt = (t) => (m.retime ? r3(fl(tm.unmapStart(t)) - fl(r0)) : r3(m.in / m.speed + (fl(tm.unmapStart(t)) - fl(r0))));
  const rdBox = (b) => xyxy([b[0] / m.file.sx, b[1] / m.file.sy, b[2] / m.file.sx, b[3] / m.file.sy]);
  for (const p of items) {
    const pb = xyxy(p.box), area = p.box[2] * p.box[3];
    let a = null, b = null, n = 0, sa = Infinity, sb = -Infinity;
    for (let t = s; t < e - 1e-6; t = r3(t + PRIVACY.step)) {
      const src = srcAt(t);
      if (rec && src != null && ((p.from != null && src < p.from - 1e-6) || (p.to != null && src > p.to + 1e-6))) continue;
      if (inter(xyxy(toScreen(toStage(p.box), camAt(t))), F.screen) <= 0) continue;   // 運鏡推走了，畫面上看不到
      const ft = moving ? fileAt(t) : null;
      if (m.redact.some((rd) => (ft == null || ((rd.at == null || ft >= rd.at - 0.05) && (rd.until == null || ft <= rd.until + 0.05))) && (inter(rdBox(rd.box), pb) >= PRIVACY.cover * area || inter(rdBox(rd.box), pb) >= PRIVACY.part * rd.box[2] / m.file.sx * rd.box[3] / m.file.sy))) continue;
      n++; a ??= t; b = Math.min(e, t + PRIVACY.step);
      if (src != null) { sa = Math.min(sa, src); sb = Math.max(sb, src); }
    }
    if (n * PRIVACY.step <= PRIVACY.tol + 1e-6) continue;
    warn(`${rec ? `錄影 ${r1(sa)}–${r1(sb)} 秒` : '圖片'}露出「${p.what}」[${p.box.join(', ')}]（完成影片 ${fmt(a)}–${fmt(b)}）沒有打碼 → 加 "redact": [{ "at": "+${r1(a - s)}", "until": "+${r1(b - s)}", "box": [${p.box.join(', ')}] }]（筆記記的是大概範圍：照要遮的那幾個字縮小，一塊只蓋一個名字）`);
  }
}

// 096 紅框框到糊掉的畫面、打碼太大（EP2 m0416：全螢幕模糊還沒收，紅框就框了底下的資料夾名；作者：「模糊只遮必要的部分」）
//   (1) 紅框出現期間（每 REDACT_MARK.step 秒看一次）有打碼蓋住它 ≥ cover，而且打碼框比紅框大 ratio 倍以上（紅框框的是大片模糊裡的一小塊）：超過 tol 秒才提醒。
//       紅框和打碼框差不多大＝故意框「這裡是配對碼（已遮）」（EP2 m1811），不提醒
//   (2) 一個打碼框 ≥ 畫面的 big、停 bigFor 秒以上：不用遮的也糊掉了（121，作者：「模糊比例略高，不涉及隱私的標題稍微揭露」「一開始先模糊全部，希望按照後面的方向」）；≥ 0.4 幾乎整個畫面都糊掉
export const REDACT_MARK = { cover: 0.5, ratio: 3, big: 0.12, bigFor: 1, step: 0.1, tol: 0.2 };
function markUnderRedact({ m, s, e, W, H, marks, tm: tm0, warn }) {
  if (!m.redact.length) return;
  const tm = tm0 || TM_ID, moving = m.kind === 'video' && m.hold == null;
  const r0 = tm.unmapStart(s), fl = flowOf(tm);
  const fileAt = (t) => (m.retime ? r3(fl(tm.unmapStart(t)) - fl(r0)) : r3(m.in / m.speed + (fl(tm.unmapStart(t)) - fl(r0))));
  const rdBox = (b) => xyxy([b[0] / m.file.sx, b[1] / m.file.sy, b[2] / m.file.sx, b[3] / m.file.sy]);
  const on = (rd, t) => { if (!moving) return true; const ft = fileAt(t); return (rd.at == null || ft >= rd.at - 0.05) && (rd.until == null || ft <= rd.until + 0.05); };
  for (const mk of marks || []) {
    const mb = xyxy(mk.box), area = mk.box[2] * mk.box[3];
    let worst = null;
    for (const rd of m.redact) {
      const rb = rdBox(rd.box), cov = inter(rb, mb) / area;
      if (cov < REDACT_MARK.cover || (rb[2] - rb[0]) * (rb[3] - rb[1]) < REDACT_MARK.ratio * area) continue;
      let a = null, b = null, n = 0;
      for (let t = mk.at; t < mk.until - 1e-6; t = r3(t + REDACT_MARK.step)) if (on(rd, t)) { n++; a ??= t; b = Math.min(mk.until, t + REDACT_MARK.step); }
      if (n * REDACT_MARK.step > REDACT_MARK.tol + 1e-6 && (!worst || cov > worst.cov)) worst = { rd, cov, a, b };
    }
    if (worst) warn(`marks[${mk.i}]（${fmt(mk.at)}–${fmt(mk.until)}）框的地方有 ${Math.round(worst.cov * 100)}% 被 redact[${worst.rd.i}] 打碼蓋住（${fmt(worst.a)}–${fmt(worst.b)}），框到的是糊掉的畫面 → redact[${worst.rd.i}] 的 until 收在紅框出現之前（"+${r1(mk.at - s)}" 之前），或把打碼框縮到只遮要遮的那一塊`);
  }
  for (const rd of m.redact) {
    const b = rdBox(rd.box), pct = ((b[2] - b[0]) * (b[3] - b[1])) / (W * H);
    if (pct >= 0.4) warn(`redact[${rd.i}] 蓋住畫面的 ${Math.round(pct * 100)}%（幾乎整個畫面都糊掉，觀眾看不到在操作什麼）→ 只遮必要的部分（帳號、金鑰、配對碼那一塊），而且要遮的內容出現時才遮；真的整個畫面都不能看就換一段素材`);
    else if (pct >= REDACT_MARK.big && (rd.t1 ?? e) - (rd.t0 ?? s) >= REDACT_MARK.bigFor) warn(`redact[${rd.i}] 一塊蓋住畫面的 ${Math.round(pct * 100)}%，不用遮的也糊掉了 → 拆成幾塊，一塊只蓋一個名字、Email 或主旨；同一頁前後都用同一組範圍（不要一開始先整塊糊、後面才縮小）`);
  }

}

// C17：慢放（retime 或 speed < ×0.8；60 fps 的錄影 < ×0.5）的那段錄影在捲動 → 看起來一格一格卡
function slowScroll({ m, s, e, srcAt, segAt, segOf, ev, warn }) {
  if (!ev?.scrolls.length || m.kind !== 'video' || m.hold != null) return;
  const lim = Math.min(SLOW_SCROLL.speed, FPS / Math.max(FPS, m.info.fps || FPS)), spans = [];
  if (m.retime) { const k = m.retime.knots; m.retime.speeds.forEach((sp, i) => { if (sp > 0 && sp < lim - 1e-6) spans.push({ sp, a: k[i][1], b: k[i + 1][1], at: (v) => segOf(k[i][0] + (v - k[i][1]) / sp) }); }); }   // at：同一秒前面還有定格時，不能從定格開頭算起（121）
  else if (m.speed < lim - 1e-6) spans.push({ sp: m.speed, a: srcAt(s), b: srcAt(e) });
  for (const x of spans) {
    for (const sc of ev.scrolls) {
      if (sc.from >= x.b - 1e-6 || sc.to <= x.a + 1e-6 || Math.abs(sc.px) < MARK_SCROLL.px) continue;
      const at = x.at ?? segAt, t0 = at(Math.max(sc.from, x.a)) ?? s, t1 = at(Math.min(sc.to, x.b)) ?? e;
      if (t1 - t0 < SLOW_SCROLL.min - 1e-6) continue;
      warn(`${fmt(t0)}–${fmt(t1)} 錄影慢放 ×${x.sp} 又在捲動（錄影 ${sc.from}–${sc.to}s ${scrollWord(sc.px)}），看起來一格一格卡 → 捲動照原速，要看的地方停住（retime 兩點同一個 src）用紅框帶`);
      break;
    }
  }
}

// N8：retime 定格超過 2.5 秒、或慢放到 ×0.5 以下而那段錄影沒有換頁、捲動（看起來也是停住）超過 4 秒；那段有人在講，
// 而且最長一段沒有紅框、說明卡、步驟、箭頭、放大鏡、聚光燈、運鏡、等待卡 → 畫面沒有在動
function mediaHold({ m, s, e, cues, segOf, ev, warn }) {
  if (!m.retime || m.side) return;
  const k = m.retime.knots;
  const still = (a, b) => ev && !ev.events.some((x) => x.t > a + 1e-6 && x.t <= b + 1e-6) && !ev.scrolls.some((c) => c.from < b - 1e-6 && c.to > a + 1e-6);
  const cand = [];
  m.retime.speeds.forEach((sp, i) => {
    const kind = sp === 0 ? 'freeze' : sp < MEDIA_HOLD.slow && still(k[i][1], k[i + 1][1]) ? 'slow' : null;
    if (!kind) return;
    const a = Math.max(s, segOf(k[i][0])), b = Math.min(e, segOf(k[i + 1][0])), last = cand[cand.length - 1];
    if (last && a - last.b < 0.05) { last.b = b; last.src2 = k[i + 1][1]; if (kind === 'slow') { last.kind = 'slow'; last.sp = Math.min(last.sp ?? sp, sp); } }
    else cand.push({ a, b, kind, src: k[i][1], src2: k[i + 1][1], ...(kind === 'slow' ? { sp } : {}) });
  });
  if (!cand.length) return;
  const busy = [
    ...m.marks.map((x) => [x.at, x.until]), ...m.callouts.map((x) => [x.at, x.until]), ...m.arrows.map((x) => [x.at, x.until]),
    ...m.spots.map((x) => [x.at, x.until]), ...m.lenses.map((x) => [x.la, x.lb]), ...m.cams.map((x) => [x.t0, x.t0 + x.dur]),
    ...m.waits.map((x) => [x.a, x.b]), ...(m.steps?.from != null ? [[m.steps.from, e]] : []),
  ].sort((p, q) => p[0] - q[0]);
  for (const c of cand) {
    let best = [c.a, c.a], at = c.a;
    for (const [p, q] of busy) {
      if (q <= at || p >= c.b) continue;
      if (p - at > best[1] - best[0]) best = [at, p];
      at = Math.max(at, q);
    }
    if (c.b - at > best[1] - best[0]) best = [at, c.b];
    const len = best[1] - best[0], lim = c.kind === 'freeze' ? MEDIA_HOLD.max : MEDIA_HOLD.slowMax;
    if (len <= lim + 1e-6) continue;
    const talk = (cues || []).reduce((acc, q) => acc + Math.max(0, Math.min(best[1], q.end) - Math.max(best[0], q.start)), 0);
    if (talk < MEDIA_HOLD.speech - 1e-6) continue;
    const how = c.kind === 'freeze' ? `停在同一格 ${r1(len)} 秒（錄影第 ${c.src}s）` : `${r1(len)} 秒慢放到 ×${c.sp}、這段錄影（${c.src}–${c.src2}s）沒有換頁或捲動，看起來停住`;
    warn(`錄影從 ${fmt(best[0])} 起${c.kind === 'freeze' ? '' : ' '}${how}，講者還在講、畫面沒有在動 → 接到下一段錄影的開頭（retime 的 src 往後接），或加紅框、說明卡`);
  }
}

// validateMedia 的一節：報告那一行（summary）與 --check --json 的 media 欄（json）；錄影沒有標註、定格太久 ⚠
function mediaReport({ m, seg, s, e, W, H, F, G, stepList, dropped, warn }) {
  // --- 報告與 JSON ---
  const pathN = m.marks.reduce((a, mk) => a + mk.path.length, 0);
  const nums = stepList.map((x) => x.n);
  const nCam = m.cams.filter((c) => !c.open).length;   // 066 開場推近不算運鏡次數
  const c = m.info.content;
  const parts = [
    c && m.info.crop ? `${m.info.crop.how === 'phone' ? '手機畫面裁掉狀態列、導覽列' : '裁切（crop）'}（上 ${c[1]}、下 ${m.info.height - c[3]}${c[0] || m.info.width - c[2] ? `、左 ${c[0]}、右 ${m.info.width - c[2]}` : ''} px）${m.info.crop.how === 'phone' ? '；不要裁寫 "crop": false' : ''}` : c ? `錄影自帶黑邊（左 ${c[0]}、右 ${m.info.width - c[2]}、上 ${c[1]}、下 ${m.info.height - c[3]} px），框照黑邊裡的畫面放` : '',
    m.start ? `起始鏡位 ${r3(m.start.z)} 倍${m.start.cropped ? '（撐滿寬度，框的下面裁掉）' : ''}${m.open ? `（先看全景 ${m.open.hold} 秒再推近）` : ''}` : '',
    nCam ? `運鏡 ${nCam}` : '', m.kb ? '慢推' : '',
    m.marks.length ? `紅框 ${m.marks.length}${pathN ? `（跟捲動 ${pathN} 次）` : ''}` : '',
    m.callouts.length ? `標註 ${m.callouts.length}` : '', m.spots.length ? `聚光燈 ${m.spots.length}` : '',
    stepList.length ? `STEP ${stepList.length}（第 ${Math.min(...nums)}${Math.max(...nums) !== Math.min(...nums) ? `–${Math.max(...nums)}` : ''} 步）` : '',
    m.arrows.length || dropped ? `箭頭 ${m.arrows.length}${dropped ? `（拿掉 ${dropped}）` : ''}` : '',
    m.lenses.length ? `放大鏡 ${m.lenses.length}` : '',
    m.waits.length ? `等待卡 ${m.waits.length}（${m.waits.map((x) => `快轉 ${x.times} 倍、實際 ${realText(x.real)}`).join('；')}）` : '',
  ].filter(Boolean);
  // 下限：錄影段 ≥ 4 秒（style.md「標註不要密」的平均間距）卻一個標註、運鏡都沒有
  if ((m.kind === 'video' || m.hold != null) && !parts.length && e - s >= 4) {
    warn(`錄影 ${r3(e - s)}s 沒有任何標註或運鏡 → 講解講到畫面上的東西（按鈕、欄位、選項、數字，或說「這邊」「點」「選」）那句加紅框 marks 或說明卡 callouts，一步一步的操作加 steps（auto-edit-screen 步驟 3）；真的沒有要指的東西，回報寫保留理由`);
  }
  if (m.retime) parts.unshift(`變速 ${retimeText(m.retime)}`);
  if (m.redact.length) parts.unshift(`打碼 ${m.redact.length} 處`);
  const frozen = m.hold != null ? r3(e - s) : m.retime ? Math.max(0, ...m.retime.speeds.map((sp, i) => (sp === 0 ? r3(m.retime.knots[i + 1][0] - m.retime.knots[i][0]) : 0))) : 0;
  if (frozen > FREEZE_WARN) warn(`定格 ${frozen}s（超過 ${FREEZE_WARN} 秒畫面像當掉）→ 中間換標註或運鏡，或講到下一件事就換畫面`);
  let summary = parts.join('、');
  if (m.kind === 'image' && m.hasAnn && seg.kenburns !== false && !m.cams.length) summary += `${summary ? '；' : ''}有標註，不做慢推`;
  const json = {
    marks: m.marks.map((mk) => ({ i: mk.i, at: mk.at, until: mk.until, ready: r3(mk.at + MARK.draw), path: mk.path.map((p) => ({ k: p.k, at: p.at, ready: r3(p.at + p.dur) })) })),
    callouts: m.callouts.map((co) => ({ i: co.i, at: co.at, until: co.until, ready: co.ready, side: co.side, text: co.text })),
    spot: m.spots.map((sp) => ({ i: sp.i, at: sp.at, until: sp.until, ready: sp.ready })),
    // 066 橫式多 tag：標籤貼在哪（side：top／bottom／right，貼不到或沒東西＝corner 左下角）、貼著誰（target）、露出那一刻的畫面框 box
    steps: stepList.map((sp) => ({ i: sp.i, at: sp.at, ready: sp.ready, n: sp.n, text: sp.text, carry: sp.carry, ...(sp.tag ? { tag: { side: sp.tag.side, target: sp.tag.target, box: sp.tag.box } } : {}) })),
    side: m.side ? { title: m.side.title, box: m.side.box, items: m.side.items.map((x) => ({ i: x.i, at: x.at, text: x.text })) } : null,
    arrows: m.arrows.map((a) => ({ i: a.i, at: a.at, until: a.until, ready: a.ready, from: a.from })),
    lens: m.lenses.map((L) => ({ i: L.i, at: L.la, until: L.lb, ready: r3(L.la + LENS.delay + LENS.pop) })),
    redact: m.redact.map((rd) => ({ i: rd.i })),
    waits: m.waits.map((x) => ({ k: x.k, at: x.a, until: x.b, real: x.real, speed: x.speed, text: x.lines.join('｜') })),
    // 段內第幾秒 ↔ 素材第幾秒（剪輯台的即時模擬、面板用；hold、out、speed 都換成這個）
    knots: sourceKnots(m, r3(e - s)),
  };
  // FR-082：錄影（含定格）畫面縮成原尺寸的幾倍、有幾個運鏡／放大鏡（qc storyboard：< 0.6、沒有 moves 和 lens、> 3 秒 ⚠ 介面字太小）
  // 直式只看橫的錄影；橫式也看（參考專案：3452×2016 的錄影縮到 1609×940，介面字只剩 8–10px，靠放大鏡補）
  // 有起始鏡位時 scale 是起始鏡位的倍率（素材縮放 × start 推近；直式是第一格，橫式是段頭全景之後推到的那一格）
  const rec = m.kind === 'video' || m.hold != null, scale = r3(G.kx * (m.start?.z ?? 1));
  if (F.format === 'portrait' && rec && W > H) json.view = { scale, moves: nCam, lens: m.lenses.length };
  else if (F.format !== 'portrait' && rec) json.view = { scale, moves: nCam, lens: m.lenses.length, landscape: true };
  // 066 橫式：at＝開始推的完成影片秒數（段頭先看全景）、dur＝推幾秒
  if (m.start) json.start = { z: m.start.z, x: m.start.x, y: m.start.y, ...(m.open ? { at: m.open.t0, dur: m.open.dur } : {}) };
  return { summary, json };
}

// 過渡期別名（002 改成呼叫 validateMedia 之前 build 照常能跑）
export const resolveMedia = validateMedia;

// 驗收截圖（055 k19）：每個紅框兩格，出現後 0.4 秒（描完）、開始淡出前 0.1 秒，框和錄影一起看（框有沒有貼齊、錄影有沒有捲走）。
// marks＝--check --json 的 annotations.marks（完成影片秒數）；兩格相距不到 merge 秒只截一格。qc.mjs storyboard、versions.mjs finish 共用
export const MARK_SHOT = { after: MARK.draw, before: MARK.out + 0.1, merge: 0.3 };
export function markShots(marks = []) {
  const out = [];
  for (const mk of marks || []) {
    const a = r3(mk.at + MARK_SHOT.after), b = r3(mk.until - MARK_SHOT.before);
    out.push({ at: a, why: `marks[${mk.i}] 出現後 ${MARK_SHOT.after} 秒` });
    if (b - a >= MARK_SHOT.merge - 1e-6) out.push({ at: b, why: `marks[${mk.i}] 消失前` });
  }
  return out.sort((x, y) => x.at - y.at);
}
// versions.mjs finish 的錄影段截圖時間（完成影片秒數）：有紅框就每框兩格，沒有就截那段中間。o＝--check --json 那一段的 out
export function mediaShotTimes(o) {
  const lo = o.start + 0.05, hi = o.end - 0.05;
  const ts = [...new Set(markShots(o.annotations?.marks).map((x) => r3(Math.min(hi, Math.max(lo, x.at)))))];
  return ts.length ? ts : [r3((o.start + o.end) / 2)];
}

// ---------- build 要準備的檔 ----------

// 121 打碼的時間貼齊換畫面：畫面停住、跳接到下一頁時，打碼早一點開始（晚一點結束）的那幾格糊到的是另一頁（「一開始先模糊一塊」）。
// 停住的那一頁有一格以上沒打碼＝那一頁沒有要遮的東西，才貼到換頁那一格；其他照寫的
const SNAP = 0.35, FR = 1 / 30;
export function snapRedact(redact, k) {
  const cuts = [];
  for (let i = 1; i < k.length; i++) if (isJump(k[i - 1], k[i])) cuts.push({ t: Math.round(k[i][0] * 30) / 30, a: i > 1 && k[i - 1][1] === k[i - 2][1] ? k[i - 2][0] : null, b: k[i + 1] && k[i + 1][1] === k[i][1] ? k[i + 1][0] : null });
  return redact.map((rd) => {
    const s = rd.at == null ? null : cuts.find((c) => c.a != null && rd.at < c.t && c.t - rd.at <= SNAP && rd.at >= c.a + FR && (rd.until == null || rd.until > c.t));
    const e = rd.until == null ? null : cuts.find((c) => c.b != null && rd.until > c.t && rd.until - c.t <= SNAP && rd.until <= c.b - FR && (rd.at == null || rd.at < c.t - FR));
    return { ...rd, at: s ? r3(s.t - 0.01) : rd.at, until: e ? r3(e.t - 0.02) : rd.until };
  });
}

// have({ rel, key })→ 這個檔已經在 assets/media/ 而且記錄對得上（舊版變速檔沿用，121）
export function mediaJobs(it, { have = null } = {}) {
  const m = it.media;
  const st = fs.statSync(m.abs);
  const stem = ascii(path.basename(m.src, m.ext));
  const sig = { src: m.abs, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  const jobs = { main: null, lenses: [] };
  const redact = (m.redact || []).length ? m.redact.map((rd) => ({ at: rd.at, until: rd.until, box: rd.box })) : null;
  const red = redact ? { redact } : {};
  const hdrKey = m.info?.hdr ? { sdr: m.info.hdr } : {};   // HDR 素材轉成 SDR 的版本（舊版沒轉的要重做）
  if (m.hold != null) {
    const key = { ...sig, hold: m.hold, w: m.file.w, h: m.file.h, ...red, ...hdrKey, v: 1 };
    const h = createHash('sha1').update(JSON.stringify(key)).digest('hex').slice(0, 8);
    jobs.main = { type: 'still', rel: `assets/media/${stem}-${h}.jpg`, key, at: m.hold, w: m.file.w, h: m.file.h, redact };
  } else if (m.retime) {
    // v3（121）：每一小段對齊整數格。plan 沒改、檔案還在的舊版（v2）沿用：打碼的時間是照那個檔一格一格調過的（build.mjs prepareMedia）
    const snap = redact ? snapRedact(redact, m.retime.knots) : null;
    const mk = (v) => {
      const key = { ...sig, retime: m.retime.knots, w: m.file.w, h: m.file.h, ...(v < 3 || !redact ? red : { redact: snap, soft: 1 }), ...hdrKey, v };
      return { rel: `assets/media/${stem}-${createHash('sha1').update(JSON.stringify(key)).digest('hex').slice(0, 8)}.mp4`, key };
    };
    const old = mk(2), cur = have?.(old) ? old : mk(3);
    jobs.main = { type: 'video', ...cur, retime: m.retime, speed: 1, keepAudio: false, w: m.file.w, h: m.file.h, redact: snap };
  } else if (m.kind === 'video') {
    const key = { ...sig, speed: m.speed, w: m.file.w, h: m.file.h, ...red, ...hdrKey, v: 1 };
    const h = createHash('sha1').update(JSON.stringify(key)).digest('hex').slice(0, 8);
    jobs.main = { type: 'video', rel: `assets/media/${stem}-${h}.mp4`, key, speed: m.speed, keepAudio: !!m.info.hasAudio, w: m.file.w, h: m.file.h, redact };
  } else {
    const key = redact ? { ...sig, ...red, v: 1 } : sig;
    const h = createHash('sha1').update(JSON.stringify(key)).digest('hex').slice(0, 8);
    jobs.main = { type: 'image', rel: `assets/media/${stem}-${h}${m.ext === '.jpeg' ? '.jpg' : m.ext}`, key, redact };
  }
  m.asset = jobs.main.rel;
  for (const L of m.lenses || []) {
    const key = { main: jobs.main.rel, ranges: L.ranges, crop: L.crop.map((v) => +v.toFixed(2)), size: L.C, image: m.kind === 'image', v: 1 };
    jobs.lenses.push({ lens: L, dir: `assets/media/${L.id}`, key });
  }
  return jobs;
}

// ---------- 主合成 ----------

// 標註的焦點（§7）：ev＝[{ sel, at, until }]（完成影片秒）→ [{ sel, at, to }]，照時間排序
// 後一個出現時，前面出現、還會留 ≥ 0.4 s 的壓暗到 0.5；同一刻一起出現的不互相壓暗；回均衡只對還在畫面上的做
// keep（111）＝說明卡沿用的紅框：不被這張說明卡壓暗，之前被壓暗的跟著亮回來
export function focusPlan(ev, end) {
  const E = [...ev].sort((a, b) => a.at - b.at), out = [], dimmed = new Set();
  for (let k = 1; k < E.length; k++) {
    for (let j = 0; j < k; j++) {
      if (E[k].keep && E[j].sel === E[k].keep) { if (dimmed.delete(j)) out.push({ sel: E[j].sel, at: E[k].at, to: 1 }); continue; }
      if (dimmed.has(j) || E[j].at >= E[k].at - 1e-6 || E[j].until <= E[k].at + FOCUS.dur + 1e-6) continue;
      out.push({ sel: E[j].sel, at: E[k].at, to: FOCUS.dim }); dimmed.add(j);
    }
  }
  if (dimmed.size) {
    const L = E[E.length - 1], T = r3(Math.min(L.at + FOCUS.eq, end - FOCUS.tail, L.until - FOCUS.out));
    if (T >= L.at + FOCUS.dur - 1e-6) for (const j of dimmed) if (E[j].until > T + FOCUS.dur + 1e-6) out.push({ sel: E[j].sel, at: T, to: 1 });
  }
  return out.sort((a, b) => a.at - b.at);
}

const vol = (db) => +Math.min(3.98, Math.max(0, dB(db))).toFixed(3);

export function mediaParts(it, { off = 0, lim = Infinity, base = '', nextTrack, mediaDb = 0, edit = null, outDur = Infinity }) {
  const m = it.media, id = it.id;
  const sh = (t) => n3(t - off);
  const s = it.start, e = Math.min(it.end, lim);
  const G = m.geo;
  const F = m.frame || LAND, CW = F.W, CH = F.H, port = F.format === 'portrait';
  const vb = `0 0 ${CW} ${CH}`;
  const tl = [];
  const html = [];
  const style = `left:${G.left}px;top:${G.top}px;width:${G.width}px;height:${G.height}px`;
  // 073 錄影自帶黑邊、手機狀態列／導覽列（crop）：video／img 照整個檔案放（G.el），看得到的那一塊以外用 clip-path 裁在元素自己身上
  //   （裁切跟著運鏡一起放大、移動；推近時畫面可以超出原本的框，和沒有裁切的錄影一樣，不會被面板的框擋掉一半）
  const clipIn = G.el ? [G.top - G.el[1], G.el[0] + G.el[2] - G.left - G.width, G.el[1] + G.el[3] - G.top - G.height, G.left - G.el[0]].map((v) => Math.max(0, Math.round(v))) : null;
  const elStyle = G.el ? `left:${G.el[0]}px;top:${G.el[1]}px;width:${G.el[2]}px;height:${G.el[3]}px;clip-path:inset(${clipIn.map((v) => `${v}px`).join(" ")})` : style;
  // 直式：畫面座標的層（.mstage／.mmarks／.mann／.mlreg）寬高吃 --cw／--ch（kit/media.css 預設 1920×1080）
  // tilt：透視放在整層上、消失點對準面板中心（面板擺平後是 2D，不留 3D 圖層）
  // 061 錄影畫面框：面板＝框（WIN：圓角、淡陰影、超出的裁掉），框外是主題的純底色（不放背景圖：作者「有螢幕錄影全畫面時，不需要放背景，這樣畫面很衝突」）
  const win = F.win || null, PR = win || [G.left, G.top, G.width, G.height];
  const winStyle = win ? `left:${win[0]}px;top:${win[1]}px;width:${win[2]}px;height:${win[3]}px;border-radius:${F.radius}px` : '';
  const persp = it.enterFx === 'tilt' ? `;perspective:${TILT.persp}px;perspective-origin:${Math.round(PR[0] + PR[2] / 2)}px ${Math.round(PR[1] + PR[3] / 2)}px` : '';
  html.push(`  <div id="el-${id}" class="mlayer" style="z-index:${it.z}${port ? `;--cw:${CW}px;--ch:${CH}px` : ''}${persp}">`);
  const taped = it.enterFx === 'tape';
  html.push(`    <div id="mbg-${id}" class="clip mbg${taped ? ' mbg--paper' : `${win ? ' mbg--frame' : ''}${m.bg === 'white' ? ' mbg--white' : ''}`}" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}"></div>`);
  // 面板：不計時的外框，大小＝錄影可見區（P.grow 從小視窗長成它）；運鏡層放在裡面、位移抵回去，座標還是畫面座標
  html.push(`    <div id="mgr-${id}" class="mgrow${win ? ' mgrow--frame' : ''}" style="${win ? winStyle : style}" data-layout-allow-overflow>`);
  // 框裡的黑底要計時：面板（.mgrow）不計時、整支片都在，底色和框線放在這個 clip 上（不然每一段的框都會疊在全片上）
  if (win) html.push(`    <div id="mwb-${id}" class="clip mwin${m.bg === 'white' ? ' mwin--white' : ''}" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}"></div>`);
  html.push(`    <div id="mst-${id}" class="mstage" style="left:${-PR[0]}px;top:${-PR[1]}px" data-layout-allow-overflow>`);
  if (m.kind === 'video') {
    const audio = m.volume != null && m.info.hasAudio;
    const enterD = it.enterFx === 'cut' ? DECLICK : ENTER[it.enterFx];
    const exitD = it.exitFx === 'cut' ? DECLICK : EXIT[it.exitFx];
    const pcs = m.pieces.filter((p) => p.s < lim - 1e-6);
    pcs.forEach((p, n) => {
      const pe = Math.min(p.e, lim);
      let attrs = audio ? ` data-has-audio="true" data-volume="${vol(m.volume + mediaDb)}"` : ' muted';
      if (audio) {
        let fi = n === 0 ? enterD : DECLICK, fo = n === pcs.length - 1 && pe >= it.end - 1e-6 ? exitD : DECLICK;
        if (edit?.fadeIn && p.s < edit.fadeIn) fi = Math.max(fi, edit.fadeIn - p.s);
        if (edit?.fadeOut && pe > outDur - edit.fadeOut) fo = Math.max(fo, pe - (outDur - edit.fadeOut));
        attrs += ` data-fade-in="${n3(Math.min(fi, pe - p.s))}" data-fade-out="${n3(Math.min(fo, pe - p.s))}"`;
      }
      html.push(`      <video id="mv-${id}${n ? `-${n + 1}` : ''}" src="${base}${m.asset}" data-start="${sh(p.s)}" data-duration="${n3(pe - p.s)}" data-media-start="${n3(p.fms)}"
             data-track-index="${nextTrack()}"${attrs} playsinline style="${elStyle}"></video>`);
    });
    // 071 換畫面疊化：換掉的那一格疊上前一格（build 抽好的 jpg），淡出＋模糊（跟著運鏡，在 stage 裡）
    (m.swaps || []).filter((x) => x.at + SWITCH.dur <= lim + 1e-6).forEach((x, k) => {
      html.push(`      <img id="mxf-${id}-${k + 1}" class="clip mxf" src="${base}${x.rel}" alt="" data-start="${sh(x.at)}" data-duration="${SWITCH.dur}" data-track-index="${nextTrack()}" style="${elStyle}">`);
      tl.push(`tl.fromTo('#mxf-${id}-${k + 1}', { opacity: 1, filter: 'blur(0px)' }, { opacity: 0, filter: 'blur(${SWITCH.blur}px)', duration: ${SWITCH.dur}, ease: 'sine.in', immediateRender: false }, ${sh(x.at)});`);
    });
    // 072 錄影後面沒有多的、下一段動畫擦入：錄影播完後最後一格定格墊到擦完（build 抽好的 jpg；跟著運鏡，在 stage 裡）
    if (it.freezeTail && m.tail) {
      const t0 = r3(it.end - it.freezeTail);
      if (t0 < lim - 1e-6) html.push(`      <img id="mft-${id}" class="clip mxf" src="${base}${m.tail}" alt="" data-start="${sh(t0)}" data-duration="${n3(Math.min(it.end, lim) - t0)}" data-track-index="${nextTrack()}" style="${elStyle}">`);
    }
  } else {
    html.push(`      <img id="mi-${id}" class="clip mimg${taped ? ' mimg--paper' : ''}" src="${base}${m.asset}" alt="" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" style="${elStyle}">`);
  }
  // 紙膠帶：貼在圖片兩個上角（stage 座標，跟著運鏡一起動）；進場時彈上去。要計時（和圖片同一段）：不計時的話段落結束後還留在畫面上（minimax-ep1 r17、r30 尾段左上的貼紙）
  if (taped) [[G.left - TAPE.out, -34], [G.left + G.width + TAPE.out - TAPE.w, 34]].forEach(([x, r], k) => html.push(`      <i id="mtp-${id}-${k + 1}" class="clip mtape" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" style="left:${Math.round(x)}px;top:${Math.round(G.top - TAPE.up)}px;rotate:${r}deg" data-layout-allow-overlap></i>`));
  if (m.marks.length) {
    html.push(`      <svg id="mmk-${id}" class="clip mmarks" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" viewBox="${vb}" data-layout-allow-overlap>`);
    for (const mk of m.marks) html.push(`        <g id="fo-${mk.id}"><rect id="${mk.id}" class="mmark" x="${mk.rect[0]}" y="${mk.rect[1]}" width="${mk.rect[2]}" height="${mk.rect[3]}" rx="${mk.rx}" pathLength="1" style="stroke-width:${mk.sw}px"/></g>`);
    html.push('      </svg>');
  }
  html.push('    </div>');
  html.push('    </div>');
  // --- 標註（畫在運鏡層外面：卡片的字不會被推近放大；兩個計時容器都直接放在 #el 底下）---
  const vis = (x) => x.at < lim - 1e-6;
  const cos = (m.callouts || []).filter(vis), sps = (m.spots || []).filter(vis), ars = (m.arrows || []).filter(vis);
  const stl = (m.steps?.list || []).filter(vis);
  if (cos.length || sps.length || ars.length) {
    html.push(`    <svg id="man-${id}" class="clip mann" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" viewBox="${vb}" data-layout-allow-overlap>`);
    for (const p of sps) {
      const [x, y, w, h] = p.hole;
      html.push(`      <g id="msp-${id}-${p.k}" class="mspot"><mask id="mspm-${id}-${p.k}"><rect width="${CW}" height="${CH}" fill="#ffffff"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${SPOT.rx}" fill="#000000"/></mask><rect class="mspot-dim" ${win ? `x="${win[0]}" y="${win[1]}" width="${win[2]}" height="${win[3]}" rx="${F.radius}"` : `width="${CW}" height="${CH}"`} mask="url(#mspm-${id}-${p.k})"/></g>`);
    }
    // 標註外面各包一層焦點容器（fo-…）：壓暗只動它的 opacity，不和標註自己的進出場補間打架
    for (const c of cos) {
      const [x, y, w, h] = c.R;
      html.push(`      <g id="fo-mc-${id}-${c.k}">${c.ref ? '' : `<rect id="mcb-${id}-${c.k}" class="mcbox" x="${x}" y="${y}" width="${w}" height="${h}" rx="${MARK.rx}" pathLength="1"/>`}`);
      html.push(`      <g id="mcl-${id}-${c.k}" class="mclead"><path d="${c.lead.d}" pathLength="1"/><circle cx="${c.lead.dot[0]}" cy="${c.lead.dot[1]}" r="${CALLOUT.dot}"/></g></g>`);
    }
    for (const a of ars) html.push(`      <g id="fo-mar-${id}-${a.k}"><g id="mar-${id}-${a.k}" class="marrow"><polygon points="${a.body}"/></g></g>`);
    html.push('    </svg>');
  }
  if (stl.length || cos.length) {
    html.push(`    <div id="mcd-${id}" class="clip mcards" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" data-layout-allow-overlap>`);
    if (stl.length && !port) {
      // 066 橫式步驟標籤：每一步一顆；外層 .mtag 放位置、跟著運鏡移動，裡面的膠囊做進出場
      stl.forEach((p, k) => html.push(`      <div id="mtag-${id}-${k + 1}" class="mtag" style="left:${p.tag.box[0]}px;top:${p.tag.box[1]}px"><div id="msteps-${id}-${k + 1}" class="msteps"><div id="mstep-${id}-${k + 1}" class="mstep"><span class="mnum">${p.n}</span><span class="mtxt">${esc(p.text)}</span></div></div></div>`));
    } else if (stl.length) {
      const cb = m.steps.capsule.box;
      html.push(`      <div id="msteps-${id}" class="msteps"${port || cb[0] !== STEP.left || cb[1] !== STEP.top ? ` style="left:${cb[0]}px;top:${cb[1]}px"` : ''}>`);
      stl.forEach((p, k) => html.push(`        <div id="mstep-${id}-${k + 1}" class="mstep"><span class="mnum">${p.n}</span><span class="mtxt">${esc(p.text)}</span></div>`));
      html.push('      </div>');
    }
    for (const c of cos) {
      const pos = c.anchor === 'right' ? `right:${c.x}px` : `left:${c.x}px`;
      html.push(`      <div id="fo-mcc-${id}-${c.k}" class="mfo"><div id="mcc-${id}-${c.k}" class="mcard mcard--${c.side}${c.iconSvg ? '' : ' mcard--plain'}" style="${pos};top:${c.top}px">${c.iconSvg ? `<span class="mic">${c.iconSvg}</span>` : ''}<span class="mtxt">${esc(c.text)}</span></div></div>`);
    }
    html.push('    </div>');
  }
  // 右側步驟清單（m.side）：一張卡＝標題列＋步驟；整段都在（跟著錄影進出場），講到 at 那條亮起（.mside__hi 底色＋字變實），前一條變淡
  const sdi = m.side ? m.side.items.filter(vis) : [];
  if (m.side) {
    const [bx, by, bw, bh] = m.side.box;
    html.push(`    <div id="msd-${id}" class="clip mside" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" style="left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px">`);
    html.push(`      <div class="mside__bar">${esc(m.side.title)}</div>`);
    html.push('      <div class="mside__list">');
    m.side.items.forEach((x, k) => html.push(`        <div id="msdi-${id}-${k + 1}" class="mside__item"><i id="msdh-${id}-${k + 1}" class="mside__hi"></i><span class="mside__num">${k + 1}</span><span class="mside__txt">${esc(x.text)}</span></div>`));
    html.push('      </div>');
    html.push('    </div>');
  }
  for (const L of m.lenses) {
    if (L.la >= lim - 1e-6) continue;
    const [left, top, ow, oh] = L.outer;
    const R = L.R;
    const ts = `data-start="${sh(L.la)}" data-duration="${n3(Math.min(L.lb, lim) - L.la)}"`;
    // 外層不計時（巢狀的計時 div 會被 lint 當成要拆子合成）；壓暗層、描框、鏡片各自計時
    html.push(`    <div id="mlz-${L.id}" class="mlz">`);
    html.push(`      <div id="mdim-${L.id}" class="clip mdim" ${ts} data-track-index="${nextTrack()}"${win ? ` style="${winStyle}"` : ''}></div>`);
    html.push(`      <svg id="mlg-${L.id}" class="clip mlreg" ${ts} data-track-index="${nextTrack()}" viewBox="${vb}"><rect id="mlr-${L.id}" x="${Math.round(R[0] - 4)}" y="${Math.round(R[1] - 4)}" width="${Math.round(R[2] + 8)}" height="${Math.round(R[3] + 8)}" rx="6" pathLength="1"/></svg>`);
    // 鏡片不計時：CSS 預設 opacity 0，時間軸自己淡入淡出（計時 div 裡放 canvas 會被 lint 當成要拆子合成）
    html.push(`      <div id="mlens-${L.id}" class="mlens" data-layout-allow-overlap style="left:${left}px;top:${top}px;width:${ow}px;height:${oh}px"><canvas id="mlc-${L.id}" width="${L.C[0]}" height="${L.C[1]}"></canvas></div>`);
    html.push(`      <div id="mlsrc-${L.id}" class="mlsrc">${(L.urls || []).map((u) => `<img src="${base}${u}" alt="">`).join('')}</div>`);
    html.push('    </div>');
  }
  // 等待卡：壓暗層計時、卡片不計時；卡片的進出場、計時圈、數字都掛在時間軸上
  const wts = (m.waits || []).filter((x) => x.a < lim - 1e-6);
  for (const x of wts) {
    const wid = `${id}-${x.k}`, ts = `data-start="${sh(x.a)}" data-duration="${n3(Math.min(x.b, lim) - x.a)}"`;
    html.push(`    <div id="mwz-${wid}" class="mwz">`);
    // 只壓暗錄影那一塊（右側步驟清單、四周的黑底不動）
    html.push(`      <div id="mwd-${wid}" class="clip mdim" ${ts} data-track-index="${nextTrack()}" style="${win ? winStyle : style}"></div>`);
    // 卡片不計時：CSS 預設 opacity 0，時間軸自己淡入淡出（計時 div 裡再放有 id 的 div 會被 lint 當成要拆子合成，和放大鏡的鏡片一樣）
    html.push(`      <div id="mwc-${wid}" class="mwait" data-layout-allow-overlap style="left:${x.cx}px;top:${x.cy}px${x.scale < 1 ? `;scale:${x.scale}` : ''}">`);
    html.push(`        <div id="mwk-${wid}" class="mwait__card" style="width:${x.cardW}px">`);
    html.push(`          <div class="mwait__dial"><svg viewBox="0 0 168 168"><circle class="mwait__track" cx="84" cy="84" r="72"/><circle id="mwr-${wid}" class="mwait__arc" cx="84" cy="84" r="72" pathLength="1" transform="rotate(-90 84 84)"/><circle id="mwg-${wid}" class="mwait__done" cx="84" cy="84" r="72"/></svg><span id="mwt-${wid}" class="mwait__time">0:00</span></div>`);
    html.push(`          <div class="mwait__title">${esc(x.lines[0])}</div>`);
    if (x.lines[1]) html.push(`          <div class="mwait__sub">${esc(x.lines[1])}</div>`);
    html.push(`          <div class="mwait__ff"><svg viewBox="0 0 24 24"><path d="M3 5.5v13l8.5-6.5zM12.5 5.5v13L21 12z"/></svg><span>快轉 ${x.times} 倍</span></div>`);
    html.push('        </div>');
    html.push('      </div>');
    html.push('    </div>');
  }
  // 069 tape 截圖下方一行字：計時的外層＋不計時的膠囊（說明卡樣式；CSS 預設 opacity 0，時間軸淡入、跟著整層出場）
  if (m.caption) {
    const c = m.caption;
    html.push(`    <div id="mcw-${id}" class="clip mcapw" data-start="${sh(s)}" data-duration="${n3(e - s)}" data-track-index="${nextTrack()}" data-layout-allow-overlap>`);
    html.push(`      <div id="mcap-${id}" class="mcard mcard--cap${c.iconSvg ? '' : ' mcard--plain'}" style="left:${c.box[0]}px;top:${c.box[1]}px">${c.iconSvg ? `<span class="mic">${c.iconSvg}</span>` : ''}<span class="mtxt">${esc(c.text)}</span></div>`);
    html.push('    </div>');
  }
  html.push('  </div>');

  // --- 等待卡的動作：壓暗＋卡片進場 → 計時圈跑一圈、數字從 0:00 跑到實際經過的時間（等速）→ 跑完那一刻圈變綠、卡片放大淡出、壓暗收掉 ---
  if (wts.length) {
    const wm = [];
    for (const x of wts) {
      const wid = `${id}-${x.k}`, run = n3(x.end - x.a);
      tl.push(`tl.fromTo('#mwd-${wid}', { opacity: 0 }, { opacity: ${WAIT.dim}, duration: ${WAIT.in}, ease: 'sine.out' }, ${sh(x.a)});`);
      tl.push(`tl.fromTo('#mwk-${wid}', { opacity: 0, scale: 0.94, y: 16 }, { opacity: 1, scale: 1, y: 0, duration: ${WAIT.in}, ease: 'power3.out' }, ${sh(x.a)});`);
      tl.push(`tl.fromTo('#mwr-${wid}', { strokeDashoffset: 1 }, { strokeDashoffset: 0, autoRound: false, duration: ${run}, ease: 'none' }, ${sh(x.a)});`);
      wm.push(`M.count('#mwt-${wid}', ${sh(x.a)}, { from: 0, to: ${Math.round(x.real)}, dur: ${run}, ease: 'none', clock: true });`);
      if (x.end < lim - 1e-6) {
        tl.push(`tl.fromTo('#mwg-${wid}', { opacity: 0 }, { opacity: 1, duration: 0.08, ease: 'none' }, ${sh(x.end)});`);
        tl.push(`tl.fromTo('#mwk-${wid}', { opacity: 1, scale: 1 }, { opacity: 0, scale: 1.04, duration: ${WAIT.out}, ease: 'power2.in', immediateRender: false }, ${sh(x.end)});`);
        tl.push(`tl.fromTo('#mwd-${wid}', { opacity: ${WAIT.dim} }, { opacity: 0, duration: ${WAIT.out}, ease: 'sine.in', immediateRender: false }, ${sh(x.end)});`);
      }
    }
    tl.push(`{ const M = SceneMotion(tl, document.getElementById('el-${id}'));\n  ${wm.join('\n  ')}\n}`);
  }

  // --- 進出場（整層＋子母畫面）---
  const pipSel = (it.pipIds || []).join(', ');
  const layer = `#el-${id}`;
  const both = pipSel ? `${layer}, ${pipSel}` : layer;
  const fullEnd = it.end <= lim + 1e-6;
  const ent = it.enterFx, ext = it.exitFx;
  if (ent === 'fade') tl.push(`tl.fromTo('${both}', { opacity: 0 }, { opacity: 1, duration: ${ENTER.fade}, ease: 'sine.out' }, ${sh(s)});`);
  else if (ent === 'slide') {
    tl.push(`tl.fromTo('${layer}', { x: ${CW} }, { x: 0, duration: ${ENTER.slide}, ease }, ${sh(s)});`);
    if (pipSel) tl.push(`tl.fromTo('${pipSel}', { opacity: 0 }, { opacity: 1, duration: ${ENTER.fade}, ease: 'sine.out' }, ${sh(s)});`);
  } else if (ent === 'tape') {
    // 整層 0.2 秒淡入；面板從 1.05 倍、多轉 3° 落下貼平（0.35 秒）；兩條膠帶依序啪地貼上
    tl.push(`tl.fromTo('${layer}', { opacity: 0 }, { opacity: 1, duration: 0.2, ease: 'sine.out' }, ${sh(s)});`);
    tl.push(`tl.fromTo('#mgr-${id}', { scale: 1.05, rotation: 3 }, { scale: 1, rotation: 0, duration: ${TAPE.drop}, ease: 'power3.out' }, ${sh(s)});`);
    [1, 2].forEach((k) => tl.push(`tl.fromTo('#mtp-${id}-${k}', { opacity: 0, scale: 1.4 }, { opacity: 1, scale: 1, duration: ${TAPE.dur}, ease: 'power2.out' }, ${sh(s + TAPE.drop + (k - 1) * TAPE.gap)});`));
    if (pipSel) tl.push(`tl.fromTo('${pipSel}', { opacity: 0 }, { opacity: 1, duration: ${ENTER.fade}, ease: 'sine.out' }, ${sh(s)});`);
  } else if (ent === 'zoom') {
    tl.push(`tl.fromTo('${layer}', { opacity: 0, scale: 1.06 }, { opacity: 1, scale: 1, duration: ${ENTER.zoom}, ease: 'power2.out' }, ${sh(s)});`);
    if (pipSel) tl.push(`tl.fromTo('${pipSel}', { opacity: 0 }, { opacity: 1, duration: ${ENTER.fade}, ease: 'sine.out' }, ${sh(s)});`);
  } else if (ent === 'whip') {
    // 甩進：整層從右邊一個畫布寬甩進來，拉長＋模糊在最快的頭幾格（expo.out），到位後拿掉 filter
    tl.push(`tl.fromTo('${layer}', { x: ${CW}, scaleX: ${WHIP.stretch}, filter: 'blur(${WHIP.blur}px)' }, { x: 0, scaleX: 1, filter: 'blur(0px)', duration: ${ENTER.whip}, ease: 'expo.out' }, ${sh(s)});`);
    tl.push(`tl.set('${layer}', { filter: 'none' }, ${sh(s + ENTER.whip)});`);
    if (pipSel) tl.push(`tl.fromTo('${pipSel}', { opacity: 0 }, { opacity: 1, duration: ${ENTER.whip}, ease: 'sine.out' }, ${sh(s)});`);
  } else if (ent === 'tilt') {
    // 斜躺擺平：整層 0.25 秒淡入；面板以底邊為軸從斜躺擺平（force3D:false：擺平後回到 2D）
    tl.push(`tl.fromTo('${layer}', { opacity: 0 }, { opacity: 1, duration: ${TILT.fade}, ease: 'sine.out' }, ${sh(s)});`);
    tl.push(`tl.fromTo('#mgr-${id}', { rotationX: ${TILT.rx}, rotationY: ${TILT.ry}, y: ${TILT.dy}, scale: ${TILT.scale}, transformOrigin: '50% 100%' }, { rotationX: 0, rotationY: 0, y: 0, scale: 1, transformOrigin: '50% 100%', duration: ${ENTER.tilt}, ease: 'power3.out', force3D: false }, ${sh(s)});`);
    if (pipSel) tl.push(`tl.fromTo('${pipSel}', { opacity: 0 }, { opacity: 1, duration: ${ENTER.fade}, ease: 'sine.out' }, ${sh(s)});`);
  }
  if (fullEnd) {
    // 出場一律 immediateRender:false（同一個屬性進場時已經補間過，見 pitfalls §22）
    const pipOut = () => { if (pipSel) tl.push(`tl.fromTo('${pipSel}', { opacity: 1 }, { opacity: 0, duration: ${EXIT.fade}, ease: 'sine.in', immediateRender: false }, ${sh(it.end - EXIT.fade)});`); };
    if (ext === 'fade') tl.push(`tl.fromTo('${both}', { opacity: 1 }, { opacity: 0, duration: ${EXIT.fade}, ease: 'sine.in', immediateRender: false }, ${sh(it.end - EXIT.fade)});`);
    else if (ext === 'slide') { tl.push(`tl.fromTo('${layer}', { x: 0 }, { x: -${CW}, duration: ${EXIT.slide}, ease, immediateRender: false }, ${sh(it.end - EXIT.slide)});`); pipOut(); }
    else if (ext === 'zoom') { tl.push(`tl.fromTo('${layer}', { opacity: 1, scale: 1 }, { opacity: 0, scale: 0.96, duration: ${EXIT.zoom}, ease: 'power2.in', immediateRender: false }, ${sh(it.end - EXIT.zoom)});`); pipOut(); }
    // 甩出：往左甩一個畫布寬，越後面越快、越糊（expo.in），露出底下的講者
    else if (ext === 'whip') { tl.push(`tl.fromTo('${layer}', { x: 0, scaleX: 1, filter: 'blur(0px)' }, { x: -${CW}, scaleX: ${WHIP.stretch}, filter: 'blur(${WHIP.blur}px)', duration: ${EXIT.whip}, ease: 'expo.in', immediateRender: false }, ${sh(it.end - EXIT.whip)});`); pipOut(); }
  }

  // --- 右側步驟清單：亮起／變淡（第一個補間 immediateRender:false，之前照 CSS 的淡色）---
  sdi.forEach((x, k) => {
    const it1 = `#msdi-${id}-${k + 1}`, hi = `#msdh-${id}-${k + 1}`, nx = sdi[k + 1];
    tl.push(`tl.fromTo('${it1}', { opacity: ${SIDE.dim} }, { opacity: 1, duration: ${SIDE.hi}, ease: 'sine.out', immediateRender: false }, ${sh(x.at)});`);
    tl.push(`tl.fromTo('${hi}', { opacity: 0 }, { opacity: 1, duration: ${SIDE.hi}, ease: 'sine.out', immediateRender: false }, ${sh(x.at)});`);
    if (nx) {
      tl.push(`tl.fromTo('${it1}', { opacity: 1 }, { opacity: ${SIDE.done}, duration: ${SIDE.hi}, ease: 'sine.in', immediateRender: false }, ${sh(nx.at)});`);
      tl.push(`tl.fromTo('${hi}', { opacity: 1 }, { opacity: 0, duration: ${SIDE.hi}, ease: 'sine.in', immediateRender: false }, ${sh(nx.at)});`);
    }
  });

  // --- 動態 v2：面板從小視窗長出（從講者進來的 fade 才長；slide／zoom／cut 照舊）、標註焦點（§7）---
  const v2 = [];
  if (ent === 'fade' && s + GROW.at < lim - 1e-6) v2.push(`M.grow('#mgr-${id}', ${sh(s + GROW.at)}, { from: ${m.pipShift ? JSON.stringify(pipRect(m.pipShift)) : `'${GROW.from}'`} });`);
  const fev = [
    ...m.marks.filter(vis).map((mk) => ({ sel: `#fo-${mk.id}`, at: mk.at, until: mk.until })),
    ...cos.map((c) => ({ sel: `#fo-mc-${id}-${c.k}, #fo-mcc-${id}-${c.k}`, at: c.at, until: c.until, keep: c.ref && `#fo-${m.marks.find((x) => x.i === c.refI).id}` })),
    ...ars.map((a) => ({ sel: `#fo-mar-${id}-${a.k}`, at: a.at, until: a.until })),
  ];
  for (const f of focusPlan(fev, it.end)) if (f.at < lim - 1e-6) v2.push(`M.dim('${f.sel}', ${sh(f.at)}, { to: ${f.to} });`);
  if (v2.length) tl.push(`{ const M = SceneMotion(tl, document.getElementById('el-${id}'));\n  ${v2.join('\n  ')}\n}`);

  // --- 運鏡（全部掛在 paused timeline：seek 到哪裡都一樣）---
  const st = `#mst-${id}`;
  const cam = (c) => `{ x: ${c.x}, y: ${c.y}, scale: ${c.z} }`;
  // 起始鏡位（055 Q2）：直式段的第一格就在那裡（沒有推的動作）；之後的 moves 從這裡推。
  // 066 橫式：段頭是全景，開場推近（m.open）是 m.cams 的第一個，下面和一般運鏡一樣補間
  if (m.start && !m.open) tl.push(`tl.set('${st}', { x: ${m.start.x}, y: ${m.start.y}, scale: ${m.start.z}, force3D: false }, ${sh(s)});`);
  if (m.kb) tl.push(`tl.fromTo('${st}', { x: 0, y: 0, scale: 1 }, { x: ${m.kbTo.x}, y: ${m.kbTo.y}, scale: ${KB}, duration: ${n3(it.end - s)}, ease: 'none', force3D: false }, ${sh(s)});`);
  m.cams.forEach((mv, n) => {
    tl.push(`tl.fromTo('${st}', ${cam(mv.from)}, { x: ${mv.to.x}, y: ${mv.to.y}, scale: ${mv.to.z}, duration: ${n3(mv.dur)}, ease: 'power2.inOut', force3D: false${n ? ', immediateRender: false' : ''} }, ${sh(mv.t0)});`);
  });

  // --- 紅框：描線 0.4s → 描完閉環（pitfalls §50）→ 退場淡出 0.3s ---
  for (const mk of m.marks) {
    tl.push(`tl.fromTo('#${mk.id}', { strokeDashoffset: 1 }, { strokeDashoffset: 0, autoRound: false, duration: ${MARK.draw}, ease: 'power2.inOut' }, ${sh(mk.at)});`);
    tl.push(`tl.set('#${mk.id}', { strokeDasharray: 'none' }, ${sh(mk.at + MARK.draw)});`);
    tl.push(`tl.fromTo('#${mk.id}', { opacity: 1 }, { opacity: 0, duration: ${MARK.out}, ease: 'sine.in', immediateRender: false }, ${sh(mk.until - MARK.out)});`);
  }

  // --- 紅框線寬：框在運鏡層裡會跟著放大，反向補間讓畫面上一直是 4px（運鏡是 power2.inOut，線寬照同一條曲線分 8 小段）---
  for (const mk of m.marks) {
    for (const mv of m.cams) {
      const a = Math.max(mv.t0, mk.at), b = Math.min(mv.t0 + mv.dur, mk.until);
      if (b - a < 1e-3 || mv.from.z === mv.to.z) continue;
      const swAt = (t) => { const p = Math.min(1, Math.max(0, (t - mv.t0) / mv.dur)), e = p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2; return +(MARK.sw / (mv.from.z + (mv.to.z - mv.from.z) * e)).toFixed(3); };
      const N = 8, d = (b - a) / N;
      for (let k = 0; k < N; k++) {
        const t = a + k * d;
        if (t >= lim - 1e-6) break;
        tl.push(`tl.fromTo('#${mk.id}', { strokeWidth: ${swAt(t)} }, { strokeWidth: ${swAt(t + d)}, autoRound: false, duration: ${n3(d)}, ease: 'none', immediateRender: false }, ${sh(t)});`);
      }
    }
  }

  // --- 紅框跟捲動：同一個 <rect> 補間位置與大小（框在運鏡層裡，有運鏡也貼得住）---
  for (const mk of m.marks) {
    let r0 = mk.rect;
    for (const p of mk.path || []) {
      if (p.at >= lim - 1e-6) break;
      const a = (r) => `{ x: ${r[0]}, y: ${r[1]}, width: ${r[2]}, height: ${r[3]} }`;
      tl.push(`tl.fromTo('#${mk.id}', { attr: ${a(r0)} }, { attr: ${a(p.rect)}, duration: ${n3(p.dur)}, ease: 'power2.inOut', immediateRender: false }, ${sh(p.at)});`);
      r0 = p.rect;
    }
  }

  // --- 說明卡：紅框描線 → 引線 → 卡片滑入；退場三者一起淡出（quick：一起淡入）---
  const DRIFT = { right: [CALLOUT.drift, 0], left: [-CALLOUT.drift, 0], bottom: [0, CALLOUT.drift], top: [0, -CALLOUT.drift] };
  for (const c of cos) {
    const b = c.ref ? '' : `#mcb-${id}-${c.k}, `, l = `#mcl-${id}-${c.k}`, cd = `#mcc-${id}-${c.k}`;
    // 上、下的卡靠 CSS translate:-50% 置中。GSAP 接手時把它換成 px，再用「四捨五入的寬度的一半」猜是不是 -50%：
    // 寬度帶小數（例 604.766）會猜錯，接著 x:0 就把置中蓋掉、卡片往右偏半個卡寬。所以這裡明講 xPercent，不讓它猜
    const mid = c.side === 'top' || c.side === 'bottom' ? 'xPercent: -50, ' : '';
    if (c.quick) {
      if (mid) tl.push(`tl.set('${cd}', { xPercent: -50, x: 0 }, ${sh(c.at)});`);
      tl.push(`tl.set('${b}${l} path', { strokeDasharray: 'none' }, ${sh(c.at)});`);
      tl.push(`tl.fromTo('${b}${l}, ${cd}', { opacity: 0 }, { opacity: 1, duration: ${CALLOUT.quick}, ease: 'power2.out' }, ${sh(c.at)});`);
      tl.push(`tl.set('${l} circle', { opacity: 1 }, ${sh(c.at)});`);
    } else {
      const [dx, dy] = DRIFT[c.side];
      if (!c.ref) tl.push(`tl.fromTo('#mcb-${id}-${c.k}', { strokeDashoffset: 1 }, { strokeDashoffset: 0, autoRound: false, duration: ${MARK.draw}, ease: 'power2.inOut' }, ${sh(c.at)});`);
      if (!c.ref) tl.push(`tl.set('#mcb-${id}-${c.k}', { strokeDasharray: 'none' }, ${sh(c.at + MARK.draw)});`);
      tl.push(`tl.set('${l} circle', { opacity: 1 }, ${sh(c.at + CALLOUT.lineAt)});`);
      tl.push(`tl.fromTo('${l} path', { strokeDashoffset: 1 }, { strokeDashoffset: 0, autoRound: false, duration: ${CALLOUT.lineDur}, ease: 'power1.inOut' }, ${sh(c.at + CALLOUT.lineAt)});`);
      tl.push(`tl.set('${l} path', { strokeDasharray: 'none' }, ${sh(c.at + CALLOUT.lineAt + CALLOUT.lineDur)});`);
      tl.push(`tl.fromTo('${cd}', { opacity: 0, ${mid}x: ${dx}, y: ${dy} }, { opacity: 1, ${mid}x: 0, y: 0, duration: ${CALLOUT.cardDur}, ease: 'power2.out' }, ${sh(c.at + CALLOUT.cardAt)});`);
    }
    tl.push(`tl.fromTo('${b}${l}, ${cd}', { opacity: 1 }, { opacity: 0, duration: ${CALLOUT.out}, ease: 'sine.in', immediateRender: false }, ${sh(c.until - CALLOUT.out)});`);
  }

  // --- 聚光燈 ---
  for (const p of sps) {
    tl.push(`tl.fromTo('#msp-${id}-${p.k}', { opacity: 0 }, { opacity: 1, duration: ${SPOT.fade}, ease: 'power1.inOut' }, ${sh(p.at)});`);
    tl.push(`tl.fromTo('#msp-${id}-${p.k}', { opacity: 1 }, { opacity: 0, duration: ${SPOT.fade}, ease: 'power1.inOut', immediateRender: false }, ${sh(p.until - SPOT.fade)});`);
  }

  // --- 069 tape 截圖下方一行字：從下面浮上來（出場跟著整層）---
  if (m.caption && m.caption.at < lim - 1e-6) tl.push(`tl.fromTo('#mcap-${id}', { opacity: 0, y: ${CAPTION.rise} }, { opacity: 1, y: 0, duration: ${CAPTION.in}, ease: 'power2.out' }, ${sh(m.caption.at)});`);

  // --- 箭頭（069 固定動畫）：沿箭身從 back px 外彈進來 → 到位後往目標輕戳 → until 前淡出；接力的下一支同方向同長度就整支滑過去，到了換成下一支（形狀一樣，看不出換）---
  const arByK = new Map(ars.map((a) => [a.k, a]));
  for (const a of ars) {
    const sel = `#mar-${id}-${a.k}`, org = `svgOrigin: '${a.tip[0]} ${a.tip[1]}'`;
    const xy = (k) => `x: ${+(k * a.u[0]).toFixed(2)}, y: ${+(k * a.u[1]).toFixed(2)}`;
    const prev = a.prev ? arByK.get(a.prev) : null, next = a.next ? arByK.get(a.next) : null;
    if (prev && a.glide) tl.push(`tl.set('${sel}', { opacity: 1, x: 0, y: 0 }, ${sh(a.ready)});`);
    else tl.push(`tl.fromTo('${sel}', { opacity: 0, ${xy(ARROW.back)}, scale: 0.7, ${org} }, { opacity: 1, x: 0, y: 0, scale: 1, ${org}, duration: ${ARROW.enter}, ease: 'back.out(2)' }, ${sh(a.at)});`);
    const stop = next ? next.at : a.until - ARROW.exit;
    const n = Math.floor((stop - a.ready - 0.05) / (2 * ARROW.pokeDur));
    if (n >= 1) tl.push(`tl.fromTo('${sel}', { x: 0, y: 0 }, { ${xy(-ARROW.poke)}, duration: ${ARROW.pokeDur}, ease: 'sine.inOut', yoyo: true, repeat: ${2 * n - 1}, immediateRender: false }, ${sh(a.ready)});`);
    if (next && next.glide) {
      tl.push(`tl.fromTo('${sel}', { x: 0, y: 0 }, { x: ${+(next.tip[0] - a.tip[0]).toFixed(2)}, y: ${+(next.tip[1] - a.tip[1]).toFixed(2)}, duration: ${ARROW.glide}, ease: 'power2.inOut', immediateRender: false }, ${sh(next.at)});`);
      tl.push(`tl.set('${sel}', { opacity: 0 }, ${sh(next.ready)});`);
    } else if (next) tl.push(`tl.fromTo('${sel}', { opacity: 1 }, { opacity: 0, duration: ${ARROW.swap}, ease: 'sine.in', immediateRender: false }, ${sh(next.at)});`);
    else tl.push(`tl.fromTo('${sel}', { opacity: 1 }, { opacity: 0, duration: ${ARROW.exit}, ease: 'sine.in', immediateRender: false }, ${sh(a.until - ARROW.exit)});`);
  }

  // --- 066 橫式步驟標籤：第一步滑入（接續上一段時直接出現）；換步舊的那顆淡出、新的那顆淡入（節奏和直式膠囊一樣）---
  // 貼著東西的標籤跟著運鏡：位置＝錄影座標的一點（anchor）在畫面上的位置＋固定位移（off）；運鏡是 x、y、倍率一起照同一條曲線走，
  // 那一點在畫面上也是同一條曲線，所以每個運鏡配一個同時間、同 ease 的 x／y 補間（相對露出那一刻的位置 box）
  if (!port) stl.forEach((p, k) => {
    const pill = `#msteps-${id}-${k + 1}`, tg = `#mtag-${id}-${k + 1}`;
    if (k === 0) {
      if (p.carry) tl.push(`tl.set('${pill}', { opacity: 1 }, ${sh(s)});`);
      else tl.push(`tl.fromTo('${pill}', { opacity: 0, x: ${STEP.inX} }, { opacity: 1, x: 0, duration: ${STEP.in}, ease: 'power2.out' }, ${sh(p.at)});`);
    } else {
      tl.push(`tl.fromTo('#msteps-${id}-${k}', { opacity: 1 }, { opacity: 0, duration: ${STEP.swOut}, ease: 'power1.in', immediateRender: false }, ${sh(p.at)});`);
      tl.push(`tl.fromTo('${pill}', { opacity: 0 }, { opacity: 1, duration: ${STEP.swIn}, ease: 'power2.out' }, ${sh(p.at + STEP.swDelay)});`);
    }
    if (!p.tag.anchor) return;
    const [AX, AY] = p.tag.anchor, [ox, oy] = p.tag.off, [L, T] = p.tag.box;
    const xy = (c) => `x: ${+(c.x + c.z * AX + ox - L).toFixed(2)}, y: ${+(c.y + c.z * AY + oy - T).toFixed(2)}`;
    for (const mv of m.cams) {
      if (mv.t0 >= Math.min(p.tag.to, lim) - 1e-6 || mv.t0 + mv.dur <= p.tag.from + 1e-6) continue;
      tl.push(`tl.fromTo('${tg}', { ${xy(mv.from)} }, { ${xy(mv.to)}, duration: ${n3(mv.dur)}, ease: 'power2.inOut', immediateRender: false }, ${sh(mv.t0)});`);
    }
    if (m.kb) tl.push(`tl.fromTo('${tg}', { ${xy({ z: 1, x: 0, y: 0 })} }, { ${xy(m.kbTo)}, duration: ${n3(it.end - s)}, ease: 'none', immediateRender: false }, ${sh(s)});`);
  });

  // --- STEP 膠囊（直式）：第一步整顆滑入（接續上一段時直接出現）；換步舊的淡出、新的淡入 ---
  if (port) stl.forEach((p, k) => {
    const me = `#mstep-${id}-${k + 1}`;
    if (k === 0) {
      if (p.carry) { tl.push(`tl.set('#msteps-${id}', { opacity: 1 }, ${sh(s)});`); tl.push(`tl.set('${me}', { opacity: 1 }, ${sh(s)});`); }
      else { tl.push(`tl.fromTo('#msteps-${id}', { opacity: 0, x: ${STEP.inX} }, { opacity: 1, x: 0, duration: ${STEP.in}, ease: 'power2.out' }, ${sh(p.at)});`); tl.push(`tl.set('${me}', { opacity: 1 }, ${sh(p.at)});`); }
      return;
    }
    tl.push(`tl.fromTo('#mstep-${id}-${k}', { opacity: 1 }, { opacity: 0, duration: ${STEP.swOut}, ease: 'power1.in', immediateRender: false }, ${sh(p.at)});`);
    tl.push(`tl.fromTo('${me}', { opacity: 0 }, { opacity: 1, duration: ${STEP.swIn}, ease: 'power2.out' }, ${sh(p.at + STEP.swDelay)});`);
  });

  // --- 放大鏡（motion-recipes §7）---
  for (const L of m.lenses) {
    if (L.la >= lim - 1e-6) continue;
    const b = L.back;
    const back = `{ x: ${b.x}, y: ${b.y}, scaleX: ${b.scaleX}, scaleY: ${b.scaleY} }`;
    const home = '{ x: 0, y: 0, scaleX: 1, scaleY: 1 }';
    const p0 = L.la + LENS.delay;
    tl.push(`tl.fromTo('#mlr-${L.id}', { strokeDashoffset: 1 }, { strokeDashoffset: 0, autoRound: false, duration: 0.4, ease: 'power2.inOut' }, ${sh(L.la)});`);
    tl.push(`tl.fromTo('#mlr-${L.id}', { opacity: 1 }, { opacity: 0, duration: 0.3, ease: 'sine.in', immediateRender: false }, ${sh(p0)});`);
    tl.push(`tl.fromTo('#mdim-${L.id}', { opacity: 0 }, { opacity: 0.5, duration: 0.3, ease: 'sine.out' }, ${sh(p0)});`);
    tl.push(`tl.fromTo('#mlens-${L.id}', { opacity: 0 }, { opacity: 1, duration: 0.05, ease: 'none' }, ${sh(p0)});`);
    tl.push(`tl.fromTo('#mlens-${L.id}', ${back}, { x: 0, y: 0, scaleX: 1, scaleY: 1, duration: ${LENS.pop}, ease: 'back.out(1.4)', force3D: false }, ${sh(p0)});`);
    tl.push(`tl.fromTo('#mlens-${L.id}', ${home}, { x: ${b.x}, y: ${b.y}, scaleX: ${b.scaleX}, scaleY: ${b.scaleY}, duration: ${LENS.back}, ease: 'power2.in', force3D: false, immediateRender: false }, ${sh(L.lb - LENS.back)});`);
    tl.push(`tl.fromTo('#mlens-${L.id}', { opacity: 1 }, { opacity: 0, duration: ${LENS.fade}, ease: 'none', immediateRender: false }, ${sh(L.lb - LENS.fade)});`);
    tl.push(`tl.fromTo('#mdim-${L.id}', { opacity: 0.5 }, { opacity: 0, duration: ${LENS.back}, ease: 'sine.in', immediateRender: false }, ${sh(L.lb - LENS.back)});`);
    tl.push(`MediaKit.lens(tl, '#mlc-${L.id}', '#mlsrc-${L.id} img', ${JSON.stringify(L.map || [0])}, ${sh(L.la)}, ${n3(L.lb - L.la)});`);
  }
  return { html: html.join('\n'), tl };
}
