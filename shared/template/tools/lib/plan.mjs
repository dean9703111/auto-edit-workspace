// plan.json → 每段的起迄、長度、圖層性質、子合成內容、音效（規格 §C.3、§B.5、§B.6）
//
//   resolvePlan({ plan, cues, videoDur, lib, outDir, sfxDir, projectDir, voiceOnly, cutpoints, probe, projectRel, canvas })
//     canvas：lib/canvas.mjs 的版式設定（build 照 resolveFormat 決定後傳入；沒傳就看 plan.json 的 format）。結果多 format、canvas；
//     直式：座標檢查用 1080×1920、講者面板（pipGeometry 第三個參數）、03／05 ✖、footprint 與角標照 canvas、臉超出講者面板 ⚠（FR-041）
//     → { items, errors, warnings, globals, edit, editActive, tm, outDur, cuesOut, voiceOnly, voiceOut, voiceGaps, footage, editFx,
//         rhythm, uncovered, spokenLen, chapters, blackout, sfxBudget, outro, ending, finalDur, theme }
//     （rhythm／uncovered／chapters／blackout／outro／theme：specs/002-pipeline-timing；sfxBudget：005 的 lib/audio.mjs）
//     ending＝片尾模板（033，lib/ending.mjs；shared/setting.json 沒設定＝null）；finalDur＝完成影片總長＝outDur＋片尾卡秒數（沒有片尾卡＝outDur）
//     theme＝"light"（預設）或 "dark"（specs/010-motion-v2/design-system.md §10；build 換 bg-*-dark.jpg、所有合成的 <html> 加 data-theme="dark"）
//     style＝風格包名稱（shared/template/styles/<名稱>/ 或自己的 styles-local/<名稱>/，lib/styles.mjs；不寫＝shared/template/ 目前的主色與背景）；這裡只檢查型別，包在不在由 build 查
//     lib = { scenes, icons, fx, consts, sfx, accent }
//     cues／videoDur／voiceOnly／cutpoints 都是 rough.mp4 的秒數；有 edit.cuts 時，items、cuesOut、outDur、footage 一律是「完成影片」秒數
//     （rough → 完成影片用 tm.map，反過來用 tm.unmapStart／unmapEnd）。沒有 edit 時兩者相同，輸出和舊版逐位元組一樣。
//     items（依起點排序）：{ id, type, key, label, start, end, D, opaque, pip, pipPieces, side, z, fadeIn, fadeOut, exitFade,
//                          footageReset, scene?, fxDef?, vars?, media?, compId, file, resolved?, chapter?, sfx?, sfxExtra[], errors[], warnings[] }
//                          sfx＝主音效 { name, at, volume, event }；sfxExtra＝跟動畫節拍的附加音效（同格式的陣列）
//     footage＝底片要切成幾支 <video>（edit 有效時才有）；editFx＝dip／punch／整支淡入淡出
//     userSfx＝使用者在剪輯台自己加的音效（edit.sfx，050）[{ i, name, at, event, volume }]，完成影片秒數；一顆都沒有就沒有這個鍵
//     內部（032 C10）：resolvePlan 只做第一層檢查、時間對應、組 ctx，之後每一節是收 ctx 的小函式（resolveSegment、opaqueSeams、segmentSfx、
//     moodsAndSfxBudget、resolveOutro、resolveBed、chapterBadges…），照呼叫順序排在 resolvePlan 後面；加一條規則只要讀那一節
//     055（specs/055-feedback-guards-impl/C.md）：slotRepeats（標籤和大字重複）、imageBursts（連續圖片快切）、cutSeams（剪點旁的停頓與短字幕）；
//     moodsAndSfxBudget 多了情緒點讓給動畫音效、同一顆不連響、兩顆疊在一起、上限拿掉的列出來；橫式 media 段預設不放小視窗
//   sceneSfxCues({ scene, resolved, D, tone, override, extraOn, sfxConf }) → { main, extra, errors }（rel＝相對段起點的畫面事件秒數）
//   pipGeometry(pipCrop, speakerBox, canvas, centerX) → { crop:{x,y,w,h}, style:{left,top,width,height}[, box] }（canvas 直式時是講者面板，多回傳 box＝pip.box）
//   formatReport(result, { videoDur, tail }) → 文字報告（每段一列：id｜情境｜起–迄｜長度｜音效時間｜警告；之後是長度、節奏、沒有畫面的區間、只有聲音、音效次數、轉場與主題）
//   jsonItems(result)／jsonTop(result, { clip }) → --check --json 的 items 與第一層新欄位（specs/contracts/check-json.md schema 2）
//   outroClip(outro, len, finalDur)／outroLine(outro, clip) → 結尾配樂的起播點與報告行（finalDur＝含片尾卡的總長）
//   子母畫面片段 pipPieces[] 帶 enter（fly／fade／none）、exit（layer／fade／none）、exitDur、slideFrom（接上一段時從哪滑過來）；擦入擦出 wipeIn／wipeOut、preroll／postroll；media 疊化 xfade

import { captionTextFindings } from './caption-text.mjs';
import { HAND } from './hand-hold.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { findScene, suggestScenes, resolveScene, fullScene, mapScene, chapterMapCtx, MAP } from './scenes.mjs';
import { readCustom } from './assemble.mjs';
import { findCue, norm, cueByN } from './srt.mjs';
import { parseTime, cueSeconds, r3, floorFrame, TIME_HELP, FPS, normText, wordTime, textWidth, onVoice, voicedAt } from './time.mjs';
import { normalizeEdit, timeMap, remapCues, splitAtJoins, subtract, dB, PUNCH, SFX_MIN_LEN, SFX_TRIM_FADE, COVER, leadOf } from './edit.mjs';
import { MEDIA_KEYS, ENTER, WAIT, checkMediaSeg, validateMedia, newStepState, textPx, mediaCorner, mediaOverlaps } from './media.mjs';
import { SFX_RULES, SFX_SWAP, rotateSfx, sfxBudget, thinMainSfx, LOUD } from './audio.mjs';
import { LOCAL_ROLES, sfxActual, wavSeconds } from './sfx-local.mjs';
import { BED, LIB_LUFS } from './music.mjs';
import { validateMoods, moodCues, moodSound, zoomSpans, MOOD_KINDS } from './moods.mjs';
import { sanitizeCaptionStyle, resolveCaptionStyle, describeCaptionStyle, resolveCaptionMarks, describeCaptionMarks } from './caption-style.mjs';
import { resolveScreenFrame, frameLine, SCREEN_BGS } from './screen-frame.mjs';
import { validateLook } from './look.mjs';
import { FORMATS, CANVAS, canvasOf, LAYOUT } from './canvas.mjs';
import { parseBeatSheets, sheetPlanFindings } from './audit-beats.mjs';
import { floorRules, atConsts, faceZone, coverWarn, FACE_WARN } from './audit-rules.mjs';
import { sectionChaptersOn, sectionsAsChapters } from './section-chapters.mjs';
import { layoutFindings, stayFindings, modeOfLayout, portraitFindings, portraitRuns, portraitLine } from './layout-rhythm.mjs';
import { sideLayout, SIDES } from './speaker-side.mjs';
import { readScript } from './script-file.mjs';
import { resolveEnding } from './ending.mjs';
import { matteItems } from './matte.mjs';
import { readFillSpec } from './custom-fill.mjs';
import { isShortCaption, CAPTION as CAPTION_MIN } from './captions.mjs';

// plan.json 第一層（順序＝文件與剪輯台存檔的順序；specs/contracts/plan-fields.md §1）
const TOP_KEYS = ['version', 'format', 'frame', 'speakerBox', 'speakerCenter', 'speakerSide', 'chapterCards', 'sideShift', 'pipCrop', 'avoid', 'rhythm', 'outro', 'bed', 'ending', 'chapterBadge', 'chapterMap', 'sections', 'check', 'look', 'theme', 'captionStyle', 'captionMarks', 'screenFrame', 'screenBg', 'style', 'edit', 'moods', 'scenes'];
const RHYTHMS = ['continuous', 'spaced'];
const THEMES = ['light', 'dark'];
const OUTRO_KEYS = ['from', 'music', 'volume', 'fadeOut'];
const BED_KEYS = ['music', 'volume'];
const KEYS = {
  scene: ['id', 'type', 'scene', 'from', 'to', 'duration', 'at', 'anchor', 'slots', 'beats', 'tone', 'sfx', 'sfxExtra', 'css', 'chtag', 'pip', 'full', 'enter', 'sfxVolume', 'note', 'story'],
  fx: ['id', 'type', 'fx', 'from', 'to', 'duration', 'anchor', 'bg', 'vars', 'sfx', 'sfxExtra', 'sfxVolume', 'note', 'story'],
  custom: ['id', 'type', 'src', 'template', 'design', 'slots', 'layout', 'from', 'to', 'duration', 'anchor', 'sfx', 'sfxExtra', 'pip', 'enter', 'sfxVolume', 'clicks', 'note', 'story'],
  media: [...MEDIA_KEYS, 'story'],
};
const DECLICK = 0.02;      // 剪接點兩側的人聲淡入淡出（避免爆音）
const VOICE_ERR = 1;       // 只有聲音的區間沒被蓋住超過 1 秒就 ✖
const VOICE_WARN = 0.1;      // 沒被蓋住超過 0.1 秒就 ⚠（舊值 0.5）
const PIP_MIN = 0.5;        // 子母畫面片段短於 0.5 秒就不放（只會閃一下）
export const FX_MIN = 2.5;  // 字卡動態至少這麼長（進場約 0.5、看完 1.2、退場 0.4；動畫本身 3–6 秒）。089：文字對時的自動修把 from 往後挪，一張打字機只剩 1.2 秒也沒人提醒
const FULL_AT = 0.5;        // 034：有全幕版的疊加字卡，一半以上的時間落在只有聲音的區間就自動換成全幕版
const SCREEN_SETTLE = 0.7;  // 034：全畫面段進場後 0.7 秒內不推畫面（進場還在動）
const PUSH_NEAR = 1.0;      // 034：小節的第一句在這一段起點前後 1 秒內＝這一段是小節開頭（前後都是全畫面就用上推）
const FADE = 0.5;          // 不透明幕淡入淡出
const FX_REPEAT_MAX = 2;    // 同一張字卡動態一集最多幾次（shared/style.md「節奏」）
const TEMPLATE_MAX = { 'x-wordcut': 1, 'x-wall': 2, 'x-magazine': 1, 'x-breakout': 1 };   // 吸睛的模板動畫一集最多幾次（shared/style.md「節奏」）
const HANDOFF = 0.4;       // 下方字卡換卡：前一張延到後一張起點＋0.4
const SFX_GAP = SFX_RULES.gapSec;          // 主音效之間的間隔（additive 的不算，005 的 contracts/sfx.md §4）
const EXTRA_GAP = SFX_RULES.extraGapSec;   // 同一段內兩個音效起點的最小間隔（附加音效太近就丟掉後者）
const CH_CENTER = 2.8;     // 章節前空檔 ≥ 2.8 秒就置中（2.5＋前後各 0.15）
const CH_MIN = 2.0;        // 舊版不足空檔的警告門檻；可讀的短空檔先走自動縮時
const CH_SHORT_MIN = 1.5;  // 可讀的短章節：至少 1.5 秒空檔，前後各留 0.05 秒
const CH_SHORT_PAD = 0.05;
// 102（作者 ppa-01-1 r7 s0113：「在切換章節的時候，下面還是有一個輕微的手往前伸、碰到電腦的動作」）：
//   章節卡開始斜擦後 CH_LEAD 秒蓋滿、一路蓋到下一句開口 → 停頓裡按暫停、扶眼鏡的動作看不到（什麼時候開始擦：107）。
//   以前講完才開始擦（或在長空檔裡置中），斜擦前 0.2 秒幾乎沒蓋到，講者一講完就伸手的那幾格會露出來
const CH_LEAD = 0.35;
// 107（作者聽 PPA 01-1～01-5：「人聲講完後，接下來直接出現換章節的聲音，這樣有點太局促，至少要有 0.5 秒間隔」）：
//   換章音效在人聲真正講完（cues.pauses 量的，不是字幕結尾）後 CH_SFX_AFTER 秒才響，章節卡跟著晚擦；字幕結尾本來就留得更久的照舊。
//   少於 CH_SFX_MIN（停頓太短、剪輯台把音效往前拖）⚠
const CH_SFX_AFTER = 0.6;
const CH_SFX_MIN = 0.5;
const CH_TITLE_AT = 0.45;  // 01 章名落定＝章節音效的峰值（kit/sfx.json chapter 的 event）
const CH_CARD_MIN = 1.0;   // 停頓再短，章節卡也至少留 1 秒
const CH_READ_MIN = 1.5;   // 章節卡不到 1.5 秒來不及看 → ⚠
const CH_PIP_CUT = 0.2;    // 102 斜擦掃過右下角的時間：前一段的小視窗（在章節卡上層）在這一刻直接收掉，不疊在章節卡上淡出
const CH_BRIDGE = 1.0;     // 章節和前後不透明幕相隔 ≤ 1 秒就墊底（不露出講者）
const CH_IN = 0.45;        // 章節幕斜擦進來的秒數（＝ main.mjs V2TX.chapter）
const CH_OUT = 0.62;       // 章節自己往左擦掉的秒數（＝ main.mjs V2TX.wipe：和下一段色帶擦入同一個速度）
const UNCOVERED_MIN = 1.0; // 沒有畫面的區間 > 1 秒才報
const SWEEP_MIN = 1.0;     // 章節擦過：章節起點在片頭 1 秒後才掃（013）
const FLASH = [0.05, 1.0]; // 兩段之間空 0.05–1 秒：講者會閃一下
const PIP_FLY_MIN = 1.0;   // 子母畫面片段 ≥ 1 秒才飛入（太短就原地淡入）
const PIP_RISE_MIN = 1.6;  // 037 直式講者上浮：片段 ≥ 1.6 秒才上浮（飛入 0.75＋上浮 0.75 不重疊；太短照舊跟著幕淡出）
const PIP_FADE = 0.4;      // 子母畫面原地淡入淡出
const HEAD = 1.5;          // 052 片頭：整張幕（上下分割、全畫面）在影片開頭 1.5 秒內開始 → 從第 0 格就是這個版面，不做進場
const WIPE = 0.45;         // 旁白段擦入擦出
const ROLL = 0.5;          // 擦入擦出時底下的錄影多播／提早播
const XFADE = 0.47;        // 相鄰兩段 media 之間的疊化
const LOWER = new Set(['lower-third']);
// 055（specs/055-feedback-guards-impl/C.md）
const BURST_RUN = 3;        // k15：連續幾段圖片快切算一串
const BURST_MAX = 2.5;      // k15：每張 ≤ 幾秒算快切
const BURST_JOIN = 0.1;     // k15：前一張結束到下一張開始最多空幾秒還算連續
const BURST_OK = [undefined, 'fade'];   // 108：相鄰圖片預設就是疊化（XFADE），只有這個不報
const SFX_STACK = 0.4;      // k24：兩顆音效（拿掉之後還出聲的）峰值相距不到 0.4 秒＝疊在一起
const CUT_PAUSE = 0.2;      // k27：剪點兩邊還留著超過 0.2 秒的停頓就 ⚠
const CUT_NEAR = 0.3;       // k27：剪點到那段停頓之間最多幾秒的聲音（剪剩的殘字）
const REPEAT_ZH = 2;        // k7：中文連續幾個字算一個詞
const REPEAT_EN = 3;        // k7：英文幾個字母以上算一個詞
const REPEAT_LABELS = ['tag', 'eyebrow', 'lead'];   // k7：標籤那幾欄（和同一張卡的其他欄比）
// k7：詞裡不算的虛字（「的事」「這堂」不算重複）；標籤只有幾個字，比單字時連「一、不、要、大、小」也不算
const REPEAT_FUNC = new Set([...'的了是在和與及或就都也把被讓給對為而但從個這那嗎呢吧啊們著過之其所於並且每各你我他她它']);
const REPEAT_TAG_FUNC = new Set([...REPEAT_FUNC, ...'一不沒有要會能可上下中大小多少好來去做說看想再又還已經得用到']);
const LS = CANVAS.landscape;   // 032 C7：橫式畫布、下方字卡、置中卡、角標、子母畫面的數字只寫在 lib/canvas.mjs
// 各情境大約佔的畫面範圍（§B.6；只用來提醒和講者框的碰撞，最後以 snapshot 為準）
export const FOOTPRINT = {
  'lower-third': [[...LS.lowerThird.rect]], summary: [[...LS.centerCard.rect]], quote: [[...LS.centerCard.rect]],
  keywords: LAYOUT.landscape.footprint.keywords, 'chapter-tag': [[...LS.badge.rect]], 'two-sides': LAYOUT.landscape.footprint['two-sides'],
};

// 常駐章節角標（F1）：位置同 02 章節角標（右緣 1824、頂 56、高 112）；淡入淡出 0.3 秒，進場 0.5 秒（同 02 的 P.drift）
// 疊加情境量過的範圍（模板的實際座標）：和角標重疊才隱藏。05 兩側右卡頂 211 > 角標底 168、03 側邊欄面板 x ≤ 960 < 角標左 1200 → 都不衝突
export const BADGE = {
  rect: [...LS.badge.rect], fade: 0.3, enter: 0.5, minGap: 0.6, minShow: 0.3, z: 25,
  zones: LAYOUT.landscape.badgeZones,
};
// 直式（FR-052）：footprint 與角標位置照 canvas.mjs（下方字卡帶 lowerThird.rect、置中卡 centerCard.rect、12 改成卡片帶內橫排、角標左上）；
// 03／05 直式不提供（決定 4），不用算；角標在 y 250–362、卡片帶在 880 起 → 沒有要隱藏角標的疊加情境
const footprintsOf = (C) => (C.format === 'portrait'
  ? { 'lower-third': [C.lowerThird.rect], summary: [C.centerCard.rect], quote: [C.centerCard.rect], keywords: [C.lowerThird.rect], 'chapter-tag': [C.badge.rect] }
  : FOOTPRINT);
const badgeOf = (C) => (C.format === 'portrait' ? { ...BADGE, rect: C.badge.rect, zones: LAYOUT.portrait.badgeZones } : BADGE);
// 小節角標（plan.json sections）：角標改成「章號＋目前小節」的膠囊（高 80、頂 56 → 底 136，全幕卡片頂 y 152 之上；寬度跟著當下的小節名），
// 子母畫面、全幕、錄影段也露出（z 55：情境 ≤ 40、子母畫面框 41 之上，字幕 60 之下）；只在章節轉場、疊加情境撞到時隱藏
export const SECTION = { h: 80, z: 55, name: 12, extra: 124 };   // extra：號板 8＋64＋間距 20＋右內距 32（小節名 40px，寬照 media.mjs textPx）
// 講稿的小節：### 標題＋底下第一句講解（略過的行同 media.mjs scriptLines）；給 sections 的建議用
export function scriptSections(md) {
  const out = [];
  let fence = false, cur = null;
  for (const raw of String(md ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) { fence = !fence; continue; }
    if (fence || !l) continue;
    const m = l.match(/^###\s+(.+)$/);
    if (m) { cur = { title: m[1].trim(), first: null }; out.push(cur); continue; }
    if (l.startsWith('#')) { cur = null; continue; }
    if (cur && cur.first == null && !l.startsWith('>') && !l.startsWith('<!--') && !l.includes('`') && !/^[-*_]{3,}$/.test(l) && !/^[（(].*[）)]$/.test(l)) cur.first = l;
  }
  return out.filter((x) => x.first);
}
// 096 講稿的章（## 標題）：{ heads: [{ title, first }], lead }。first＝這一章第一句要講的話（### 小節標題跳過）；lead＝第一個 ## 之前有沒有要講的話
export function scriptChapterHeads(md) {
  const heads = [];
  let fence = false, cur = null, lead = false;
  for (const raw of String(md ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) { fence = !fence; continue; }
    if (fence || !l) continue;
    const m = l.match(/^##\s+(.+)$/);
    if (m) { cur = { title: m[1].trim(), first: null }; heads.push(cur); continue; }
    if (l.startsWith('#')) continue;
    if (l.startsWith('>') || l.startsWith('<!--') || l.includes('`') || /^[-*_]{3,}$/.test(l) || /^[（(].*[）)]$/.test(l)) continue;
    if (!heads.length) lead = true;
    else if (cur && cur.first == null) cur.first = l;
  }
  return { heads, lead };
}
// 096 講稿有幾章、plan.json 就該有幾張章節卡（EP2：分鏡把 ## 全漏了，build 沒說，是使用者看預覽才發現「## 是不是都漏掉章節切換的設計了」）。
//   講稿一開頭就是第一個 ##（開場）時那一章不用卡；少了才 ⚠（多的不管）。哪一章少了：照那一章第一句對到的字幕，看前一章第一句之後到這一句之間有沒有章節卡
function chapterCountWarning({ timed, cues, plan, projectDir, warnings }) {
  if (!projectDir || !Array.isArray(plan.scenes) || !plan.scenes.length || plan.chapterCards === false) return;
  let md = '';
  try { md = readScript(path.join(projectDir, '講稿.md')); } catch { return; }
  const sectionsOn = sectionChaptersOn(projectDir);   // 106 ### 也當章節
  const { heads, lead } = scriptChapterHeads(sectionsOn ? sectionsAsChapters(md) : md);
  if (heads.length < 2) return;
  const cards = [];
  for (const x of timed.filter((t) => t.key === 'chapter' || t.key === 'chapter-tag').sort((a, b) => a.start - b.start)) {
    const prev = cards[cards.length - 1];
    if (x.key === 'chapter-tag' && prev && String(prev.seg.slots?.num ?? '') === String(x.seg.slots?.num ?? '')) continue;   // 02 段和前一章同號：同一章
    cards.push(x);
  }
  const skip = lead ? 0 : 1, want = heads.length - skip;
  if (cards.length >= want) return;
  let from = 0;
  const at = heads.map((h) => {
    const key = normText(h.first ?? '').slice(0, 6);
    const k = key ? cues.findIndex((c, j) => j >= from && normText(c.text).includes(key)) : -1;
    if (k >= 0) from = k + 1;
    return k;
  });
  const miss = [];
  let lo = -Infinity;
  heads.forEach((h, i) => {
    if (at[i] < 0) return;
    const t = cues[at[i]].start;
    if (i >= skip && !cards.some((c) => c.start > lo + 1 && c.start <= t + 1)) miss.push(`「${h.title}」（第一句 #${cues[at[i]].n}）`);
    lo = t;
  });
  warnings.push(`講稿有 ${heads.length} 章（${sectionsOn ? '## 和 ###' : '##'}）${skip ? '，扣掉一開頭的那一章' : ''}要 ${want} 張章節卡，plan.json 只有 ${cards.length} 張（01 章節轉場）${miss.length ? ` → 少了：${miss.slice(0, 8).join('、')}${miss.length > 8 ? ` 等 ${miss.length} 章` : ''}` : ''} → 在那一句前面加一段 { "scene": "chapter", "at": "#N", "slots": { "num", "title", "sub" } }（寫法見 USAGE.md 的 01 章節轉場）；這一集刻意不放章節卡就在第一層寫 "chapterCards": false`);
}

// 決定 4：直式不提供的情境 → 建議替代（scene.json "portrait": "none"）
const PORTRAIT_ALT = { 'side-panel': '04a 全畫面條列（直式是上下分割）或 13 標題條列', 'two-sides': '13 標題條列，或情境動畫 x-versus' };

const FAMILY_RUN = 5;   // 連續幾段同一個版面家族就 ⚠
const FAMILY_ZH = { 'lower-third': '下方字卡', fullscreen: '全畫面', edge: '貼邊', panel: '側邊欄', chapter: '章節' };
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const LAYOUT_ZH = { overlay: '疊加', side: '半畫面', pip: '子母畫面', full: '全幕' };
const LAYOUT_ZH_PORTRAIT = { ...LAYOUT_ZH, pip: '上下分割' };   // FR-042：直式只有 疊加／上下分割／全幕
const fmt = (t) => (t == null ? '—' : `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`);

// 直式（FR-040）：講者面板 canvas.pip.box（1080×1020，寬高比 pip.aspect）；"auto"＝頭頂落在面板頂端下方 40 px、
// 裁切寬 clamp(講者框寬 × 1.3, 540, 1080)；手寫 [x, y, w, h] 是畫布座標。回傳多一個 box（面板位置）
function pipGeometryPortrait(pipCrop, speakerBox, C, centerX = null) {
  const [bx, by, bw0, bh0] = C.pip.box, AR = C.pip.aspect;
  let crop;
  if (Array.isArray(pipCrop)) {
    const [x, y, w, h] = pipCrop;
    crop = { x, y, w, h };
  } else if (!speakerBox) {
    const w = C.W, h = w / AR;
    crop = { x: 0, y: Math.max(0, (C.H - h) / 2), w, h };
  } else {
    const w = Math.min(C.W, Math.max(LAYOUT.portrait.pipCropMinW, (speakerBox[2] - speakerBox[0]) * 1.3)), h = w / AR;
    const cx = centerX ?? (speakerBox[0] + speakerBox[2]) / 2;
    crop = { x: Math.min(Math.max(cx - w / 2, 0), C.W - w), y: Math.min(Math.max(speakerBox[1] - 40 * (w / bw0), 0), C.H - h), w, h };
  }
  const s = bw0 / crop.w;
  return { crop, box: C.pip.box, style: { left: Math.round(-crop.x * s) + 0, top: Math.round(-crop.y * s) + 0, width: Math.round(C.W * s), height: Math.round(C.H * s) } };
}
// FR-041：臉（speakerBox 上緣＋框高 30 %）放進講者面板後的 y 範圍；超出 pip.face 就給 pipCrop 建議值
function faceInPanel(geo, speakerBox, C) {
  const s = C.pip.box[2] / geo.crop.w, y = (v) => Math.round(C.pip.box[1] + (v - geo.crop.y) * s);
  const top = speakerBox[1], chin = speakerBox[1] + 0.3 * (speakerBox[3] - speakerBox[1]);
  return [y(top), y(chin)];
}

// 096 centerX：plan.json 的 speakerCenter（講者頭部中心的 x）。"auto" 照它水平置中；沒有就照講者框中心（講者框含手勢，手常比向一邊時人會偏）
export function pipGeometry(pipCrop, speakerBox, canvas = null, centerX = null) {
  if (canvas?.format === 'portrait') return pipGeometryPortrait(pipCrop, speakerBox, canvas, centerX);
  const { W, H } = LS, PW = LS.pip.box[2], AR = LS.pip.aspect;   // 子母畫面本體 432×324（4:3）
  let crop;
  if (Array.isArray(pipCrop)) {
    const [x, y, w, h] = pipCrop;
    crop = { x, y, w, h };
  } else if (!speakerBox) {
    const h = 0.66 * H, w = h * AR;
    crop = { x: (W - w) / 2, y: 0.02 * H, w, h };
  } else {
    const bw = speakerBox[2] - speakerBox[0], bh = speakerBox[3] - speakerBox[1];
    const cx = centerX ?? (speakerBox[0] + speakerBox[2]) / 2, cy = (speakerBox[1] + speakerBox[3]) / 2;
    let h = Math.min(H, Math.max(bh * 1.15, bw * 1.15 / AR));
    let w = h * AR;
    if (w > W) { w = W; h = w / AR; }
    crop = { x: Math.min(Math.max(cx - w / 2, 0), W - w), y: Math.min(Math.max(cy - h / 2, 0), H - h), w, h };
  }
  const s = PW / crop.w;
  return { crop, style: { left: Math.round(-crop.x * s), top: Math.round(-crop.y * s), width: Math.round(W * s), height: Math.round(H * s) } };
}

const inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

// scene.json 的 sfx.*.at 表達式 → 相對段起點的秒數陣列：start｜end｜<beat>｜<清單>[i]｜<清單>[i:]，可接 ± 秒數
function evalSfxAt(expr, resolved, D) {
  const m = String(expr ?? '').match(/^\s*([A-Za-z_]\w*)(?:\[\s*(\d+)\s*(:)?\s*\])?\s*(?:([+-])\s*(\d+(?:\.\d+)?))?\s*$/);
  if (!m) throw new Error('文法要是 start／end／<beat 名>／<清單名>[i]／<清單名>[i:]，後面可接 + 秒數 或 - 秒數');
  const [, name, idx, colon, sign, num] = m;
  const off = sign ? (sign === '-' ? -1 : 1) * Number(num) : 0;
  const beats = resolved?.beats || {}, lt = resolved?.listTimes || {};
  let base;
  if (idx === undefined) {
    if (name === 'start') base = [0];
    else if (name === 'end') base = [D];
    else if (name in beats) base = [beats[name]];
    else throw new Error(`沒有「${name}」這個時間點（可用：start、end、${Object.keys(beats).join('、') || '無 beat'}；清單要寫 ${Object.keys(lt)[0] || '清單名'}[i]）`);
  } else {
    if (!(name in lt)) throw new Error(`沒有「${name}」這個清單（可用：${Object.keys(lt).join('、') || '無'}）`);
    const i = Number(idx);
    base = colon ? lt[name].slice(i) : lt[name].slice(i, i + 1);
  }
  return base.map((t) => r3(t + off));
}

// 一個情境的音效 cue（畫面事件秒數，相對段起點）。override：plan 的 sfx（undefined＝照 scene.json；null＝不配；字串＝換名稱）
export function sceneSfxCues({ scene, resolved, D, tone = null, override, extraOn = true, sfxConf }) {
  const errors = [];
  const def = scene.sfx || {};
  const peakOf = (n) => sfxConf[n]?.peak || 0;
  let name = override;
  if (name === undefined) {
    const snd = def.main?.sound ?? null;
    name = snd && typeof snd === 'object' ? (snd[tone] ?? snd.default ?? null) : snd;
    for (const v of snd && typeof snd === 'object' ? Object.values(snd) : [snd]) {
      if (v && !sfxConf[v]) errors.push(`音效 main（情境 ${scene.key}）：sfx.json 沒有「${v}」`);
    }
  }
  const mainAt = def.main?.at ?? 'start';
  const evalAt = (what, expr) => {
    try { return evalSfxAt(expr, resolved, D); } catch (e) { errors.push(`音效 ${what}（情境 ${scene.key}）的 at「${expr}」：${e.message}`); return []; }
  };
  let main = null;
  if (name && sfxConf[name]) {
    const [rel] = evalAt('main', mainAt);
    if (rel != null) main = { name, rel };
  }
  const extra = [];
  if (extraOn) {
    const kept = main ? [main.rel - peakOf(main.name)] : [];
    const cues = [];
    (def.extra || []).forEach((c, n) => {
      if (!sfxConf[c.sound]) { errors.push(`音效 extra[${n}]（情境 ${scene.key}）：sfx.json 沒有「${c.sound}」`); return; }
      for (const rel of evalAt(`extra[${n}]`, c.at)) if (rel < D) cues.push({ name: c.sound, rel, vol: c.volume ?? 1 });
    });
    for (const c of cues.sort((a, b) => a.rel - peakOf(a.name) - (b.rel - peakOf(b.name)))) {
      const st = c.rel - peakOf(c.name);
      if (kept.some((k) => Math.abs(k - st) < EXTRA_GAP - 1e-9)) continue;
      kept.push(st);
      extra.push(c);
    }
  }
  return { main, extra, errors };
}

// 段上能寫的音效名稱：這台機器有的＋自備角色（沒放會改用內建的）；tick 是工具自動配在等待快轉上的，不能自己寫
const sfxNames = (conf) => [...new Set([...Object.keys(conf).filter((k) => conf[k]?.kind !== 'bgm'), ...Object.keys(LOCAL_ROLES)])].filter((k) => !LOCAL_ROLES[k]?.auto);
const sfxOk = (n, conf) => (n in conf || n in LOCAL_ROLES) && !LOCAL_ROLES[n]?.auto;
const AUTO_SFX_MSG = (n) => `「${n}」（${LOCAL_ROLES[n].zh}）是工具自動配的（${LOCAL_ROLES[n].use.split('：')[0]}），不能自己寫 → 拿掉`;

const bgmNames = (conf) => Object.keys(conf).filter((k) => conf[k]?.kind === 'bgm');

// ---------- 文字對時（F4）：卡片的主文字出現時間 vs 講到那個詞的時間 ----------
// 每個情境的主文字欄 → 出現時間由誰決定：'@start'＝段起點（改 from）；其他字串＝beat 名稱（改 beats.<名>）；'[]'＝清單每一項的 at（改 slots.<欄>[i].at）；'[0]<beat>'＝整欄一起進，看第一項（改 beats.<beat>）
export const TEXT_BEATS = {
  'side-panel': { title: 'head', items: '[]' },
  'fs-list': { title: '@start', items: '[]' },
  'fs-compare': { title: '@start', left: '[0]leftAt', right: '[0]rightAt' },   // 整欄一起進：只看第一項，改那一欄的 beat
  'fs-flow': { title: '@start', nodes: '[]' },
  'fs-table': { title: '@start', rows: '[]' },
  'two-sides': { cards: '[]' },
  concept: { text: 'in' },
  'key-point': { lead: '@start', key: 'keyAt' },
  steps: { steps: '[]' },
  qa: { q: 'in', a: 'aAt' },
  tips: { title: 'in', desc: 'in' },
  summary: { text: 'in' },
  keywords: { items: '[]' },
  'title-list': { title: '@start', items: '[]' },
  quote: { text: 'in' },
};
export const TEXT_SYNC = { warn: 0.6, error: 1.5, window: 15, minMatch: 3, maxKw: 4 };

// 正規化（去空白標點、小寫）＋每個正規化字元對回原文的位置
// 數量詞兩邊寫法不同（卡片「1 小時」、字幕「一個小時」）：中文數字 零〇一二兩三四五六七八九 當成 0–9，數字後面的「個」不算
const CN_DIGIT = { 零: '0', 〇: '0', 一: '1', 二: '2', 兩: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9' };
function normMap(s) {
  const out = [], idx = [];
  const chars = [...String(s ?? '')];
  let pos = 0;
  for (const ch of chars) {
    for (const n0 of normText(ch)) {
      const n = CN_DIGIT[n0] ?? n0;
      if ((n === '個' || n === '个') && /[0-9]/.test(out[out.length - 1] || '')) continue;
      out.push(n); idx.push(pos);
    }
    pos += ch.length;
  }
  return { n: out, idx, raw: String(s ?? '') };
}
const plainText = (s) => String(s ?? '').replace(/\*\*/g, '').replace(/\/\//g, ' ');

// 比對單位：中文（和其他非英數）一個字一個單位、權重 1；英文／數字一整個 token（原文相連的 [a-z0-9]）一個單位、權重＝字數
function units(s) {
  const m = normMap(s), out = [];
  const isAsc = (ch) => /[a-z0-9]/.test(ch);
  for (let k = 0; k < m.n.length; k++) {
    const last = out[out.length - 1];
    if (isAsc(m.n[k]) && last?.asc && m.idx[k] === m.idx[k - 1] + 1) { last.s += m.n[k]; last.w++; last.i1 = k; continue; }
    out.push({ s: m.n[k], w: 1, asc: isAsc(m.n[k]), i0: k, i1: k });
  }
  return { m, u: out };
}
// 單位的最長共同子串（權重和最大）→ { w, len（單位數）, bt（b 裡的起點）}
function lcsUnits(a, b) {
  let best = { w: 0, len: 0, bt: 0 };
  let prev = new Array(b.length + 1).fill(null);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(null);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1].s !== b[j - 1].s) continue;
      const p = prev[j - 1] || { w: 0, len: 0 };
      cur[j] = { w: p.w + b[j - 1].w, len: p.len + 1 };
      if (cur[j].w > best.w) best = { w: cur[j].w, len: cur[j].len, bt: j - cur[j].len };
    }
    prev = cur;
  }
  return best;
}

// 一個欄位的文字對到哪一句、哪個詞、講到的秒數（完成影片）；找不到回 null（不報）
// 對到的字至少 TEXT_SYNC.minMatch（3）：中文要連續 3 字以上，英文／數字只算整個 token（「AI」2、「Podcast」7、「1 小時」3）；
// 取權重最大、一樣大取離出現時間最近的句。2 字的「字幕」「工具」到處都有，不猜
export function spokenAt(text, cues, { near, from = -Infinity, to = Infinity, minMatch = TEXT_SYNC.minMatch } = {}) {
  const f = units(plainText(text));
  if (f.u.reduce((s, x) => s + x.w, 0) < minMatch) return null;
  let best = null;
  for (const c of cues) {
    if (c.end - c.start < 1e-6 || c.start < from || c.start > to) continue;
    const g = units(c.text);
    const r = lcsUnits(f.u, g.u);
    if (r.w < minMatch) continue;
    const d = Math.abs(c.start - near);
    if (!best || r.w > best.r.w || (r.w === best.r.w && d < best.d)) best = { c, g, r, d };
  }
  if (!best) return null;
  const { c, g: { m, u }, r } = best;
  // 詞最多 4 個字寬（中文 1、英數每字 0.5）；英文／數字 token 不從中間切，至少一個單位
  let len = 0, w = 0;
  while (len < r.len) {
    const x = u[r.bt + len], xw = x.asc ? x.w * 0.5 : 1;
    if (len > 0 && w + xw > TEXT_SYNC.maxKw + 1e-9) break;
    w += xw; len++;
  }
  const a = m.idx[u[r.bt].i0], z = m.idx[u[r.bt + len - 1].i1];
  const kw = m.raw.slice(a, z + [...m.raw.slice(z)][0].length).trim();
  const real = wordTime(cues.words, c, kw);
  let sec = real;
  // 和 cueSeconds 同一套：落在停頓裡對到開口，字數估的只分給有在說話的時間（cues.pauses，lib/time.mjs）
  if (sec == null) {
    const total = textWidth(c.text), frac = total > 0 ? textWidth(c.text.slice(0, a)) / total : 0;
    sec = (cues.pauses && voicedAt(frac, c, cues.pauses)) ?? r3(c.start + frac * (c.end - c.start));
  } else if (cues.pauses) sec = onVoice(sec, c, cues.pauses) ?? sec;
  return { n: c.n, kw, sec, real: real != null };
}

// 每段的主文字欄：出現時間比講到早／晚 > TEXT_SYNC.error 秒 ✖，TEXT_SYNC.warn 以上 ⚠（custom 段由 003 的 audit 檢查）
export function textSyncIssues(it, cues) {
  const out = [];
  const fields = [];
  if (it.type === 'scene' && it.resolved && TEXT_BEATS[it.key]) {
    const ctx = it.resolved.ctx || {}, beats = it.resolved.beats || {}, lists = it.resolved.listTimes || {};
    for (const [f, how] of Object.entries(TEXT_BEATS[it.key])) {
      if (how.startsWith('[0]')) {
        const x = Array.isArray(ctx[f]) ? ctx[f][0] : null, beat = how.slice(3);
        const txt = x?.text_text ?? x?.text ?? Object.values(x || {}).find((v) => typeof v === 'string');
        if (txt && isNum(lists[f]?.[0])) fields.push({ name: `${f}[0]`, text: txt, at: r3(it.start + lists[f][0]), fix: `beats.${beat}` });
      } else if (how === '[]') {
        (Array.isArray(ctx[f]) ? ctx[f] : []).forEach((x, i) => {
          const txt = x?.text_text ?? x?.text ?? Object.values(x || {}).find((v) => typeof v === 'string');
          if (txt && isNum(lists[f]?.[i])) fields.push({ name: `${f}[${i}]`, text: txt, at: r3(it.start + lists[f][i]), fix: `slots.${f}[${i}].at` });
        });
      } else {
        const txt = ctx[`${f}_text`] ?? ctx[f];
        if (typeof txt !== 'string' || !txt) continue;
        if (how === '@start') fields.push({ name: f, text: txt, at: r3(it.start), fix: 'from' });
        else if (isNum(beats[how])) fields.push({ name: f, text: txt, at: r3(it.start + beats[how]), fix: `beats.${how}` });
      }
    }
  } else if (it.type === 'fx' && it.vars?.text) fields.push({ name: 'vars.text', text: it.vars.text, at: r3(it.start), fix: 'from', fx: true });
  for (const fd of fields) {
    const s = spokenAt(fd.text, cues, { near: fd.at, from: it.start - TEXT_SYNC.window, to: it.end + TEXT_SYNC.window });
    if (!s) continue;
    const diff = r3(fd.at - s.sec);
    if (Math.abs(diff) < TEXT_SYNC.warn - 1e-9) continue;
    const head = `${it.id} 的${fd.fx ? ' fx ' : ' '}${fd.name}「${plainText(fd.text).trim()}」在 ${fmt(fd.at)} 出現`;
    const body = diff < 0 ? `「${s.kw}」${fmt(s.sec)}（#${s.n}）才講到` : `「${s.kw}」${fmt(s.sec)}（#${s.n}）就講到了，晚了 ${Math.abs(diff).toFixed(2)}s`;
    // 089 字卡動態：把 from 挪到講到的地方，這張卡剩不到 FX_MIN 秒（只會閃一下）→ 不叫人挪（也不自動挪：fix 給 null），改卡上的字
    const left = fd.fx && diff < 0 && isNum(it.end) ? r3(it.end - s.sec) : null, flash = left != null && left < FX_MIN - 1e-6;
    const how = flash ? `卡上的字換成這段前半句講到的詞，或 to 也往後延（from 挪到「${s.kw}」${left > 0 ? `這張卡只剩 ${left}s` : '就超過這段的結尾'}，字卡動態至少 ${FX_MIN}s）` : `${fd.fix} 寫 "#${s.n}@${s.kw}"`;
    const msg = `${head}，${body} → ${how}${s.real ? '' : cues.words?.length ? '（逐字稿裡找不到這個詞，講到的秒數用字數比例估）' : '（沒有詞級逐字稿，講到的秒數用字數比例估）'}`;
    out.push({ level: Math.abs(diff) > TEXT_SYNC.error + 1e-9 ? 'error' : 'warn', msg, field: fd.name, fix: flash ? null : fd.fix, shown: fd.at, spoken: s.sec, n: s.n, kw: s.kw, real: s.real, diff });
  }
  return out;
}

// 情境動畫檔是從哪支範例複製的：<title>x-<名稱> <說明></title> 的說明和範例相同（改名四處只換 x-<名稱>）；找不到回 null
export function templateFor(html, customDir) {
  const desc = (h) => (String(h).match(/<title>\s*x-[\w-]+\s+([^<]+?)\s*<\/title>/) || [])[1] || null;
  const d = desc(html);
  if (!d || !customDir) return null;
  let files = [];
  try { files = fs.readdirSync(customDir).filter((f) => /^x-[\w-]+\.html$/.test(f)).sort(); } catch { return null; }
  for (const f of files) {
    const t = fs.readFileSync(path.join(customDir, f), 'utf8');
    if (desc(t) === d) return { file: f, html: t };
  }
  return null;
}

// 情境動畫檔和 shared/template/custom/ 的同名範例一字不差＝剛複製、還沒做
export function untouchedSample(file, customDir) {
  if (!customDir) return false;
  const sample = path.join(customDir, path.basename(file));
  try { return fs.readFileSync(file, 'utf8') === fs.readFileSync(sample, 'utf8'); } catch { return false; }
}

export function resolvePlan({ plan, cues, videoDur, lib, outDir, sfxDir, projectDir = null, voiceOnly = [], cutpoints = [], probe, projectRel = 'projects/<專案>', canvas = null, retakes = [], motionOf = null, cover = false }) {
  const errors = [], warnings = [];
  const { scenes, icons, fx, consts, sfx: sfxConf = {}, accent = '#FFD400' } = lib;
  // 等待卡：「滴」響完再過 afterDing 秒人聲才回來（2026-11-12 作者）→ 計時圈跑完（滴的峰值）要比等待結束早「滴的尾巴＋afterDing」
  const dingLen = sfxConf.ding ? (sfxConf.ding.seconds ?? (sfxDir ? wavSeconds(path.join(sfxDir, 'ding.wav')) : null)) : null;
  const waitLead = dingLen ? r3(Math.max(WAIT.lead, dingLen - (sfxConf.ding.peak || 0) + SFX_RULES.afterDing + 1 / FPS)) : WAIT.lead;   // ＋1 格：音效的峰值排在畫面事件後一格
  // 065 音效檔有幾秒（裁前後、剪輯台畫方塊的長度；自備的量過、記在 sfxConf 的 seconds；讀不到＝null）
  const lenCache = new Map();
  const sfxLen = (n) => { if (!lenCache.has(n)) lenCache.set(n, sfxConf[n]?.seconds ?? (sfxDir && n ? wavSeconds(path.join(sfxDir, `${n}.wav`)) : null)); return lenCache.get(n); };
  const roughDur = videoDur;
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return { items: [], errors: ['plan.json 要是一個物件 { "version": 1, "scenes": [...] }'], warnings, globals: {} };
  for (const k of Object.keys(plan)) if (!TOP_KEYS.includes(k)) errors.push(`plan.json 第一層沒有「${k}」這個欄位（可用：${TOP_KEYS.join('、')}）`);
  if (plan.version !== 1) errors.push(`version 要寫 1（現在是 ${JSON.stringify(plan.version)}）`);
  errors.push(...validateMoods(plan.moods, lib.sfx || {}));
  // 版式（009）：build 照 --format > plan.json > 開工決策表 > 主軌 決定後傳 canvas 進來；沒傳就看 plan.json
  if (plan.format !== undefined && !FORMATS.includes(plan.format)) errors.push(`format 只能是 "landscape" 或 "portrait"（現在是 ${JSON.stringify(plan.format)}）→ 直式寫 "portrait"，橫式刪掉這個欄位`);
  const C = canvas || canvasOf(FORMATS.includes(plan.format) ? plan.format : 'landscape');
  const portrait = C.format === 'portrait';
  const FOOT = footprintsOf(C), BAD = badgeOf(C);
  const rhythm = plan.rhythm ?? 'continuous';
  if (!RHYTHMS.includes(rhythm)) errors.push(`rhythm 只能是 "continuous"（預設，照 style.md 連續覆蓋）或 "spaced"（要留露臉空檔），現在是 ${JSON.stringify(plan.rhythm)} → 刪掉 rhythm，或改成 "continuous"／"spaced"`);
  if (plan.chapterMap !== undefined && typeof plan.chapterMap !== 'boolean') errors.push(`chapterMap 只能是 true（每個 01 章節轉場換成本集地圖）或 false，現在是 ${JSON.stringify(plan.chapterMap)} → 不要地圖就刪掉這個欄位`);
  if (plan.chapterBadge !== undefined && typeof plan.chapterBadge !== 'boolean') errors.push(`chapterBadge 只能是 true 或 false（不寫＝true：章節角標自動常駐右上角），現在是 ${JSON.stringify(plan.chapterBadge)} → 不要常駐角標就寫 false，否則刪掉這個欄位`);
  const badgeOn = plan.chapterBadge !== false;
  if (plan.theme !== undefined && !THEMES.includes(plan.theme)) errors.push(`theme 只能是 "light"（預設，米白底、白卡）或 "dark"（石墨黑底、玻璃卡），現在是 ${JSON.stringify(plan.theme)} → 改成 "light"／"dark"，或刪掉這個欄位（＝亮色）`);
  const theme = plan.theme === 'dark' ? 'dark' : 'light';
  // 035 字幕樣式（這一集；以後每集的預設在 shared/setting.json 的 captions，build 合起來，lib/caption-style.mjs）
  if (plan.captionStyle !== undefined) errors.push(...sanitizeCaptionStyle(plan.captionStyle, 'captionStyle').errors.map((e) => `${e} → 改好，或刪掉這個欄位（＝用預設）`));
  const capRes = resolveCaptionStyle({ plan, settings: { captions: lib.captionDefault ?? undefined }, format: C.format });
  if (capRes.errors.length && (plan.captionStyle === undefined || plan.captionStyle === null)) warnings.push(...capRes.errors.map((e) => `${e} → 先用原本的字幕樣式；用 brand.mjs captions 重設預設`));
  warnings.push(...capRes.notes.map((n) => `字幕樣式：${n}`));
  // 061 錄影畫面框（這一集 plan.json screenFrame → 預設 shared/setting.json screenFrame；auto 照上面這組字幕樣式量，lib/screen-frame.mjs）
  const sfRes = resolveScreenFrame({ plan, settings: { screenFrame: lib.screenFrameDefault ?? undefined }, capStyle: capRes.style, canvas: C, projectRel });
  errors.push(...sfRes.errors); warnings.push(...sfRes.warnings);
  const screenFrame = sfRes.frame;
  // 070 錄影四周的底色：這一集 plan.json screenBg → 預設 shared/setting.json screenBg（brand.mjs screen-bg）→ 黑底
  const bgBad = (v) => v !== undefined && v !== null && !SCREEN_BGS.includes(v);
  if (bgBad(plan.screenBg)) errors.push(`screenBg 只能是 "black"（預設，錄影、圖片四周黑底）或 "white"（白底），現在是 ${JSON.stringify(plan.screenBg)} → 改成 "black"／"white"，或刪掉這個欄位（＝照 shared/setting.json，沒設定＝黑底）`);
  if (bgBad(lib.screenBgDefault)) warnings.push(`shared/setting.json 的 screenBg 只能是 "black" 或 "white"，現在是 ${JSON.stringify(lib.screenBgDefault)}，先用黑底 → node shared/template/tools/brand.mjs screen-bg black`);
  const screenBg = SCREEN_BGS.includes(plan.screenBg) ? plan.screenBg : SCREEN_BGS.includes(lib.screenBgDefault) ? lib.screenBgDefault : 'black';
  const screenBgFrom = SCREEN_BGS.includes(plan.screenBg) ? 'plan' : SCREEN_BGS.includes(lib.screenBgDefault) ? 'setting' : 'default';
  // 038 重點字幕（captionMarks：["#6", "#7"]，lib/caption-style.mjs）：那幾則字幕用重點樣式。句號照 rough.srt（剪輯台剪掉的句子本來就不顯示）；
  // 直式一則都沒標的 ⚠ 等排了段落才提醒（還沒寫分鏡時不催）
  const markRes = resolveCaptionMarks(plan.captionMarks, cues, { portrait, hasScenes: Array.isArray(plan.scenes) && plan.scenes.length > 0, projectRel });
  errors.push(...markRes.errors); warnings.push(...markRes.warnings);
  if (plan.style !== undefined && (typeof plan.style !== 'string' || !plan.style.trim())) errors.push(`style 要寫風格包的名稱（shared/template/styles/ 或 styles-local/ 底下的資料夾名，例 "預設"），現在是 ${JSON.stringify(plan.style)} → 改成名稱，或刪掉這個欄位（＝用 shared/template/ 目前的主色與背景）`);
  const style = typeof plan.style === 'string' && plan.style.trim() ? plan.style.trim() : null;
  // check：只給示意／預覽用的 plan 關規則（示意卡的文字跟字幕無關）；正式 plan.json 寫了 build 會 ⚠
  if (plan.check !== undefined) {
    const c = plan.check;
    if (!c || typeof c !== 'object' || Array.isArray(c)) errors.push(`check 要是物件（例 "check": { "textSync": false }），現在是 ${JSON.stringify(c)} → 正式 plan.json 不用寫這個欄位，刪掉`);
    else {
      for (const k of Object.keys(c)) if (k !== 'textSync') errors.push(`check 沒有「${k}」這個欄位（只有 textSync）→ 刪掉`);
      if (c.textSync !== undefined && typeof c.textSync !== 'boolean') errors.push(`check.textSync 只能是 true 或 false，現在是 ${JSON.stringify(c.textSync)} → 正式 plan.json 刪掉這個欄位`);
    }
  }
  const textSyncOn = plan.check?.textSync !== false;
  errors.push(...validateLook(plan.look));

  // --- edit（剪輯台）：rough.mp4 秒數 → 完成影片秒數。沒有 cuts 時是恆等對應，下面所有計算和舊版一樣 ---
  const ne = normalizeEdit(plan.edit, { videoDur: roughDur, cutpoints });
  errors.push(...ne.errors); warnings.push(...ne.warnings);
  const edit = ne.edit;
  // 126 片頭封面（cover＝這一集有封面圖）：封面先停 hold 秒、漸隱 fade 秒，之後聲音、字幕、動畫才開始 → 整條時間軸往後 lead 秒
  if (cover) edit.cover ??= { hold: COVER.hold, fade: COVER.fade }; else delete edit.cover;
  const lead = leadOf(edit);
  const tm = timeMap(edit.cuts, roughDur, edit.stretch, lead);   // edit.stretch：補錄放不進原位的那幾句，畫面照比例變速
  const roughCues = cues;
  if (!tm.identity) {
    cues = remapCues(cues, tm);
    // 詞級逐字稿跟著換成完成影片秒數（落在剪掉範圍裡的詞拿掉）
    if (roughCues.words) cues.words = roughCues.words.filter((w) => !tm.cuts.some(([a, b]) => w.start >= a - 1e-6 && w.end <= b + 1e-6)).map((w) => ({ ...w, start: tm.map(w.start), end: tm.map(w.end) }));
    cues.wordsWhy = roughCues.wordsWhy; cues.approx = roughCues.approx; cues.voiceMoved = roughCues.voiceMoved;
    // 停頓也換成完成影片秒數（剪掉的部分縮掉）
    if (roughCues.pauses) cues.pauses = roughCues.pauses.map(([a, b]) => [tm.map(a), tm.map(b)]).filter(([a, b]) => b - a > 0.05);
    // rough 長度已對齊到格；cuts 是毫秒，r3 的誤差不能讓完成影片少掉最後一格
    videoDur = floorFrame(tm.outDur + 0.001);
  }
  const mapAbs = (x) => (tm.identity ? x : tm.map(x));
  const voiceOut = voiceOnly.map(([a, b]) => [mapAbs(a), mapAbs(b)]).filter(([a, b]) => b - a > 0.05);
  let speakerBox = plan.speakerBox ?? null;
  if (speakerBox != null && !(Array.isArray(speakerBox) && speakerBox.length === 4 && speakerBox.every(isNum) && speakerBox[0] < speakerBox[2] && speakerBox[1] < speakerBox[3])) {
    errors.push(`speakerBox 要寫 [x1, y1, x2, y2]（四個數字、左上到右下，${C.W}×${C.H} 座標），現在是 ${JSON.stringify(speakerBox)}`);
    speakerBox = null;
  }
  // 096 speakerCenter：講者頭部中心的 x（qc.mjs speaker --write 量的）；不在講者框裡就不用（⚠，不擋）
  let speakerCenter = plan.speakerCenter ?? null;
  if (speakerCenter != null && !(isNum(speakerCenter) && speakerBox && speakerCenter > speakerBox[0] && speakerCenter < speakerBox[2])) {
    warnings.push(`speakerCenter（講者頭部中心的 x）要是講者框 x 範圍內的數字${speakerBox ? `（${speakerBox[0]}–${speakerBox[2]}）` : ''}，現在是 ${JSON.stringify(plan.speakerCenter)} → 這次不用它（子母畫面照講者框中心置中）；跑 node shared/template/tools/qc.mjs speaker --project ${projectRel ?? 'projects/<專案>'} --write --force 重量，或刪掉這個欄位`);
    speakerCenter = null;
  }
  if (speakerBox == null && !errors.length) warnings.push('沒寫 speakerBox：看場地照框出講者頭、身體與手勢（外擴 40px），build 才能檢查右移與碰撞');
  // 027 講者位置（lib/speaker-side.mjs）：講者在左／中／右決定字卡靠哪邊、半螢幕的面板從哪邊推入、講者移多少。
  //   sideShift 不寫＝照講者框算（在右就不用移那麼多；在中間和以前一樣 480）；plan.json 可以寫死 speakerSide、sideShift
  if (plan.speakerSide !== undefined && !SIDES.includes(plan.speakerSide)) errors.push(`speakerSide 只能是 "left"、"center"、"right"（不寫＝照講者框的位置算），現在是 ${JSON.stringify(plan.speakerSide)}`);
  const sl = sideLayout(portrait ? null : speakerBox, C, { side: SIDES.includes(plan.speakerSide) ? plan.speakerSide : null, shift: isNum(plan.sideShift) ? plan.sideShift : null });
  const sideShift = plan.sideShift ?? Math.abs(sl.shift);
  if (portrait && plan.sideShift !== undefined) warnings.push('直式不用 sideShift（沒有半畫面）→ 刪掉這個欄位');
  if (!isNum(sideShift) || sideShift < 0 || sideShift > LAYOUT.landscape.sideShift.max) errors.push(`sideShift 要是 0–${LAYOUT.landscape.sideShift.max} 的數字（不寫＝照講者的位置算，講者在中間是 ${LAYOUT.landscape.sideShift.center}），現在是 ${JSON.stringify(plan.sideShift)}`);
  if (plan.frame != null) {
    const fr = plan.frame;
    if (!(Array.isArray(fr) && fr.length === 4 && fr.every(isNum) && fr[0] >= 0 && fr[1] >= 0 && fr[2] > 0 && fr[3] > 0 && fr[0] + fr[2] <= C.W && fr[1] + fr[3] <= C.H))
      errors.push(`frame 要寫 [x, y, w, h]（${C.W}×${C.H} 座標、在畫面內），現在是 ${JSON.stringify(fr)} → 跑 qc.mjs framing 看建議值`);
    else if (Math.abs(fr[2] / fr[3] - C.framing.aspect) > 0.01) errors.push(`frame 的寬高比要是 ${portrait ? '9:16' : '16:9'}（現在 ${fr[2]}×${fr[3]}）→ 照 qc.mjs framing 印的值寫`);
    else if (C.W / fr[2] > 1.5) warnings.push(`frame 放大 ${(C.W / fr[2]).toFixed(2)} 倍，畫質會明顯變軟（建議 ≤ 1.3）`);
  }
  const pipCrop = plan.pipCrop ?? 'auto';
  if (pipCrop !== 'auto' && !(Array.isArray(pipCrop) && pipCrop.length === 4 && pipCrop.every(isNum) && pipCrop[2] > 0 && pipCrop[3] > 0 && pipCrop[0] >= 0 && pipCrop[1] >= 0 && pipCrop[0] + pipCrop[2] <= C.W && pipCrop[1] + pipCrop[3] <= C.H)) {
    errors.push(`pipCrop 要寫 "auto" 或 [x, y, w, h]（裁切框在 ${C.W}×${C.H} 內），現在是 ${JSON.stringify(plan.pipCrop)}`);
  }
  const avoid = plan.avoid ?? [];
  if (!Array.isArray(avoid)) errors.push('avoid 要寫成陣列，例如 ["two-sides"]');
  const avoidSet = new Set((Array.isArray(avoid) ? avoid : []).map((a) => findScene(scenes, a)?.key || a));
  if (plan.scenes !== undefined && !Array.isArray(plan.scenes)) { errors.push('scenes 要寫成陣列'); return { items: [], errors, warnings, globals: {} }; }
  // 量完講者框還沒排段落：--check 照樣檢查 frame、speakerBox（build 才要求要有段落）
  warnings.push(...captionTextFindings(cues, lib.wording).map((m) => `字幕用字：${m}`));   // 121
  if (plan.scenes === undefined) warnings.push('還沒排段落（plan.json 沒有 scenes）→ 跑 build.mjs --scaffold 拿分鏡素材，照它寫 scenes');

  const ids = new Set();
  const customSrc = new Map();
  const fxCount = {};
  const segCtx = { ids, customSrc, fxCount, scenes, fx, accent, avoidSet, portrait, C, lib, outDir, projectDir, probe, projectRel, cues, roughCues, tm, mapAbs, videoDur, sfxConf, retakes };
  const items = (plan.scenes ?? []).map((seg, idx) => resolveSegment(seg, idx, segCtx));

  const timed = items.filter((it) => it.start != null && it.end != null && it.opaque !== undefined).sort((a, b) => a.start - b.start || a.idx - b.idx);
  // 後面各節拆成收 ctx 的小函式（032 C10）：要用的值都放在這裡，各節算出來的再掛回 ctx。
  // 順序不能換：後面的節讀前面寫在各段上的值（end、pipPieces、sfx…），✖／⚠ 的先後也照這個順序
  const ctx = { plan, lib, icons, consts, sfxConf, sfxDir, outDir, projectDir, projectRel, cutpoints, errors, warnings, items, timed, cues, roughCues, videoDur, tm, ne, edit, mapAbs, voiceOut, retakes, speakerBox, speakerCenter, sideShift, pipCrop, sl, C, portrait, FOOT, BAD, rhythm, badgeOn, textSyncOn, waitLead, screenFrame, screenBg, sfxLen };
  // 全幕版（034）、起迄、接縫、轉場、子母畫面
  fullCards(ctx);
  chapterMapCards(ctx);
  chapterTagCovered(ctx);
  lowerThirdHandoff(ctx);
  opaqueSeams(ctx);
  settleEdges(ctx);
  assignTransitions(timed, videoDur);
  pipPieces(ctx);
  wideLayout(ctx);
  // 小節角標、章節、每一段的內容
  ctx.sections = parseSections(ctx);
  pushSeams(ctx);
  diveSeams(ctx);
  ctx.secBadgeFor = sectionBadgeBox(ctx);
  ctx.chapters = chapterHeads(ctx);
  segmentContent(ctx);
  mediaLedger(ctx);
  // 音效、情緒點
  segmentSfx(ctx);
  const own = ctx.own = userSfx(ctx);
  const { moodItems, budget } = moodsAndSfxBudget(ctx);
  Object.assign(ctx, { moodItems, budget });
  const chapterGaps = chapterVoiceGaps(ctx);
  const holds = chapterHolds(ctx, motionOf);
  if (lead) holds.unshift({ id: 'cover-open', at: tm.unmapStart(lead), s: 0, e: lead });   // 封面漸隱時露出的是講者的第一格（定格，人和聲音一起開始）
  // 跨段檢查
  mediaSurfaceOverlaps(ctx);
  imageBursts(ctx);
  cutSeams(ctx);
  const voiceGaps = voiceOnlyGaps(ctx);
  const { uncovered, spokenLen } = crossSegmentWarnings(ctx);
  // 剪輯台、講者推近、文字對時
  const { footage, editFx, retakeCues } = editFootage(ctx);
  ctx.editFx = editFx;
  const zooms = moodZooms(ctx);
  textSyncPass(ctx);
  // 章節、配樂、角標
  const { chapterList, blackout } = chapterSpans(ctx);
  ctx.chapterList = chapterList;
  const ending = ctx.ending = resolveEnding(ctx);
  // 049 片尾停留：完成影片多 hold＋fade 秒。剪輯台設了片尾淡出（edit.fadeOut）、後面接片尾卡（它們自己會暗下來）就不加
  const tailItem = timed.find((a) => a.tailFade);
  //   052 最後是講者（沒有動畫到片尾）也一樣漸暗（作者：「結尾都是要用漸隱，要根據最後情境來決定」）；118 橫式也算（以前只有直式，PPA 11 支結尾硬切）
  const tail = ctx.tail = (tailItem || speakerBox) && !(ending?.dur > 0) && !(edit.fadeOut > 0) ? { id: tailItem?.id ?? null, hold: TAIL_HOLD, fade: TAIL_FADE, dur: r3(TAIL_HOLD + TAIL_FADE), voiceFade: TAIL_VOICE_FADE } : null;
  const outro = ctx.outro = resolveOutro(ctx);
  const bed = resolveBed(ctx);
  const badges = chapterBadges(ctx);
  chapterCountWarning(ctx);   // 096
  // 子母畫面的動作、最後幾則提醒
  pipMotion(timed, { tm, voiceOut, punches: editFx?.punches || [], portrait, videoDur });
  approxWordsWarning(ctx);
  const pip = speakerPip(ctx);
  layoutRhythmWarnings(ctx);

  const all = items.flatMap((x) => x.errors);
  return {
    items: timed, allItems: items, errors: [...errors, ...all], warnings: [...warnings, ...items.flatMap((x) => x.warnings), ...moodItems.flatMap((x) => x.warnings)],
    globals: { speakerBox, sideShift, pipCrop, pip, speakerSide: sl.side, panelSide: sl.panelSide, cardSide: sl.cardSide, sideLine: !portrait && speakerBox ? sl.zh : null },
    edit, editActive: ne.active, tm, outDur: videoDur, roughDur, cuesOut: cues, voiceOnly, voiceOut, voiceGaps, footage, editFx, cutpoints, voiceMoved: [...(cues.voiceMoved || [])],
    moods: moodItems.map((m) => ({ i: m.mood.i, kind: m.mood.kind, event: m.mood.event, zoom: m.mood.zoom, sfx: m.sfx, dropped: m.sfxDropped?.name ?? null, off: m.mood.sfxOff, ...(m.sfxOff ? { sfxOff: m.sfxOff[0] } : {}) })), zooms,
    ...(own.cues.length ? { userSfx: own.cues } : {}),   // 050 作者在剪輯台自己加的音效（完成影片秒數）；沒有就沒有這個鍵
    ...(retakeCues.length ? { retakes: retakeCues } : {}),   // 疊上去的補錄 [{ id, at, len, file, gainDb }]（完成影片秒數）；沒有就沒有這個鍵
    rhythm: RHYTHMS.includes(rhythm) ? rhythm : 'continuous', uncovered, spokenLen, chapters: chapterList, chapterGaps, ...(holds.length ? { holds } : {}), blackout, sfxBudget: budget, outro, bed,
    ending, tail, portraitLayout: ctx.portraitLayout ?? null, finalDur: r3(videoDur + (ending?.dur || 0) + (tail?.dur || 0)),
    chapterBadge: badgeOn, badges, theme, style, format: C.format, canvas: C, screenBg, screenBgFrom,
    captionStyle: capRes.isDefault ? null : capRes.style, captionFrom: capRes.from, captionMarks: markRes.marks, captionWords: markRes.words,
    // 061 錄影畫面框：沒設定時不放這兩個鍵（結果和原本一樣）
    ...(screenFrame ? { screenFrame, screenFrameRecord: sfRes.record } : {}),
  };
}

// resolvePlan 的一節：一段 plan.json scenes[idx] → it（種類、起迄、anchor、音效欄位的格式；✖／⚠ 在 it.errors／it.warnings）。
// ids、customSrc、fxCount 是各段共用的帳（id 重複、同一支 x 檔、字卡動態第幾張）
function resolveSegment(seg, idx, { ids, customSrc, fxCount, scenes, fx, accent, avoidSet, portrait, C, lib, outDir, projectDir, probe, projectRel, cues, roughCues, tm, mapAbs, videoDur, sfxConf, retakes = [] }) {
  const it = { idx, id: seg?.id, seg, errors: [], warnings: [] };
  const where = `[${seg?.id ?? `scenes[${idx}]`}${seg?.scene ? ` ${seg.scene}` : seg?.fx ? ` fx ${seg.fx}` : seg?.type === 'media' ? ' media' : seg?.type === 'custom' ? ' custom' : ''}]`;
  it.where = where;
  const err = (m) => it.errors.push(`${where} ${m}`);
  const warn = (m) => it.warnings.push(`${where} ${m}`);
  if (!seg || typeof seg !== 'object') { err('每一段要是一個物件'); return it; }
  if (typeof seg.id !== 'string' || !/^[a-z][a-z0-9_]*$/i.test(seg.id)) err(`id 要是英文開頭的英數字（例如 "s01"、"x01"），現在是 ${JSON.stringify(seg.id)}`);
  else if (ids.has(seg.id)) err(`id「${seg.id}」重複了 → 每段 id 要唯一`);
  ids.add(seg.id);
  const type = seg.type ?? 'scene';
  it.type = type;
  if (!KEYS[type]) { err(`type 只能是 "scene"（預設）、"fx"、"custom" 或 "media"，現在是「${type}」→ 改成其中一個（第一層情境不寫 type）`); return it; }
  for (const k of Object.keys(seg)) if (!KEYS[type].includes(k)) err(`沒有「${k}」這個欄位（type=${type} 可用：${KEYS[type].join('、')}）`);
  // 036 穿窗：只寫在後一段；接縫合不合（前後都是全畫面）在 diveSeams 判斷
  if (type !== 'media' && seg.enter !== undefined && seg.enter !== 'dive') err(`enter 只能寫 "dive"（穿窗：前一段最後聚焦的元素變成一扇窗、長成這一段），現在是 ${JSON.stringify(seg.enter)} → 不要穿窗就刪掉 enter`);

  // --- 種類 ---
  if (type === 'scene') {
    const scene = findScene(scenes, seg.scene);
    if (!scene) { err(`scene：找不到情境「${seg.scene}」（相近：${suggestScenes(scenes, String(seg.scene ?? '')).join('、')}；完整清單跑 build.mjs --list）`); return it; }
    it.scene = scene; it.key = scene.key; it.label = `${scene.num} ${scene.zh}`;
    if (avoidSet.has(scene.key)) err(`「${scene.zh}」在 avoid 名單（使用者說不要用）→ 換別的情境`);
    if (portrait && scene.portrait === 'none') err(`直式不提供「${scene.zh}」（1080 寬放不下${scene.key === 'side-panel' ? '側邊欄' : '兩側卡'}）→ 改用 ${PORTRAIT_ALT[scene.key] || '13 標題條列'}`);
    it.opaque = ['fullscreen', 'chapter'].includes(scene.family);
    it.pip = scene.family === 'fullscreen' && seg.pip !== false;
    if (seg.pip != null && scene.family !== 'fullscreen') warn('pip 只對全畫面家族（04a–d）有效，已忽略');
    it.side = scene.key === 'side-panel';
    it.lower = LOWER.has(scene.family);
    it.z = it.opaque ? 30 : 20;
    it.compId = `${seg.id}-${scene.key}`;
    it.file = `compositions/${it.compId}.html`;
    if (seg.chtag && !(scene.addons || []).includes('chtag')) err(`chtag：「${scene.zh}」不能加章節角標`);
    if (seg.full !== undefined && typeof seg.full !== 'boolean') err(`full 只能是 true（換成全幕版）或 false（不自動換），現在是 ${JSON.stringify(seg.full)}`);
    else if (seg.full === true && !scene.hasFull) err(`full：「${scene.zh}」沒有全幕版（有的：${scenes.filter((s) => s.hasFull).map((s) => `${s.num} ${s.zh}`).join('、')}）→ 拿掉 full，或換成全畫面的模板`);
  } else if (type === 'fx') {
    const def = fx.find((f) => f.no === Number(seg.fx));
    if (!def) { err(`fx：沒有第 ${JSON.stringify(seg.fx)} 號字卡動態（1–40，清單跑 build.mjs --list）`); return it; }
    it.fxDef = def; it.key = `fx-${def.id}`; it.label = `fx ${def.id} ${def.zh}`;
    // 009 FR-060：滿版流動字（catalog.json portrait: "band"）直式縮 0.5625 倍後只剩中間一條
    if (portrait && def.portrait === 'band') {
      const alt = fx.filter((f) => f.category === def.category && f.portrait !== 'band').map((f) => f.id);
      warn(`fx-${def.id}（${def.zh}）直式只剩中間一條 → 換成 portrait: "ok" 的特效（${alt.length ? `同類可用：${alt.join('、')}` : `同類 ${def.category} 都是滿版，換別類`}）或拿掉`);
    } else if (portrait && def.portraitMinPx != null && def.portraitMinPx < C.minTextPx) {
      // 055 k1（054 C02）：catalog.json portraitMinPx＝直式畫面上最小那行字（縮 0.5625 倍後）；低於直式字級下限 → 換一支
      const alt = fx.filter((f) => f.category === def.category && f.portrait !== 'band' && (f.portraitMinPx ?? 0) >= C.minTextPx).map((f) => f.id);
      warn(`fx-${def.id}（${def.zh}）直式的小字只有 ${def.portraitMinPx}px（< ${C.minTextPx}px）→ 換成 portraitMinPx ≥ ${C.minTextPx} 的特效（${alt.length ? `同類可用：${alt.join('、')}` : `同類 ${def.category} 沒有，換別類`}）或拿掉`);
    }
    // 056：滿版流動字（catalog portrait: "band"）在橫式透明時會被 027 的 fxStage 縮到講者旁、被子合成的框裁成方框
    //   → 橫式 bg 不寫就用這張卡自己的底色（catalog 的 bg，不透明的整張幕、不蓋臉）；直式照舊（band 直式已經 ⚠）
    const bg = seg.bg ?? (!portrait && def.portrait === 'band' && ['dark', 'light', 'accent'].includes(def.bg) ? def.bg : 'none');
    if (!portrait && bg === 'none' && def.portrait === 'band') warn(`fx-${def.id}（${def.zh}）是滿版流動字，透明（bg: "none"）會縮到講者旁邊、邊被切成方框 → 拿掉 bg（橫式預設用這張卡自己的底色，整張幕）或換不是滿版的特效`);
    if (!['none', 'dark', 'light', 'accent'].includes(bg)) err(`bg 只能是 "none"（透明疊在講者上）、"dark"、"light"、"accent"（不透明整張幕），現在是「${bg}」`);
    it.bg = bg;
    it.opaque = bg !== 'none';
    it.pip = false; it.side = false; it.lower = false;
    it.z = it.opaque ? 30 : 50;
    const declared = new Set(def.vars.map((v) => v.id));
    const vars = {};
    for (const [k, v] of Object.entries(seg.vars || {})) {
      if (['bg', 'accent'].includes(k)) { err(`vars.${k}：不用寫，${k === 'bg' ? '寫在外層 "bg"' : '主色由 kit/brand.css 決定'}`); continue; }
      if (!declared.has(k)) { err(`vars.${k}：fx ${def.id} 沒有這個變數（可用：${[...declared].filter((x) => !['bg', 'accent'].includes(x)).join('、')}）`); continue; }
      vars[k] = String(v);
    }
    if (!('text' in vars) && declared.has('text') && !Object.keys(vars).length) warn(`vars 沒寫，會顯示預設文字「${def.vars.find((v) => v.id === 'text')?.default}」→ 寫 vars.text`);
    it.vars = { ...vars, bg, accent };
    fxCount[def.id] = (fxCount[def.id] || 0) + 1;
    it.compId = `card-${def.id}-${fxCount[def.id]}`;
    it.file = `compositions/${def.fileName}`;
  } else if (type === 'media') {
    const m = checkMediaSeg(seg, { projectDir, probe, err, warn });
    it.key = 'media'; it.label = `media ${seg.src ? path.basename(String(seg.src)) : '?'}`;
    if (!m) return it;
    it.media = m;
    it.label = `media ${path.basename(m.src)}`;
    it.opaque = true;
    // 055 Q1（054 D1）：橫式的錄影、圖片段預設不放講者小視窗（擋住畫面、紅框畫不準），要露臉寫 "pip": true；直式的下半講者面板照舊
    it.pip = portrait ? seg.pip !== false : seg.pip === true;
    it.side = false; it.lower = false;
    it.z = 30;
  } else {
    const src = String(seg.src ?? '');
    it.key = 'custom'; it.label = `custom ${path.basename(src)}`;
    if (!/^compositions\/x-[\w-]+\.html$/.test(src)) err(`src 要寫成 "compositions/x-<名稱>.html"（第二層動畫放在 work/hyperframes/compositions/），現在是「${src}」`);
    else if (seg.__fillErrors) {
      // 模板段的 slots 有錯（lib/custom-fill.mjs）：報這些，不用再讀檔
      seg.__fillErrors.forEach((e) => err(e));
      it.compId = path.basename(src, '.html'); it.file = src; it.refList = []; it.sfxBeats = [];
    } else {
      const expect = path.basename(src, '.html');
      const r = readCustom(path.join(outDir, src), expect);
      r.errors.forEach((e) => err(`src（${src}）：${e}`));
      it.compId = expect; it.file = src;
      it.refList = r.refs || [];
      it.sfxBeats = r.sfx || [];
      // 剛從 shared/template/custom/ 複製、還沒改的範例：句號是範例的，算得到的照算、算不到的不報 ✖（停點 ③ 前先 build 截圖、派工前 build 一次都要能過）
      if (seg.__blank) {
        it.sample = true;
        warn(`內容設計動畫還沒做（${src} 是空白畫布）→ 停點 ③ 確認鏡位腳本後照 auto-edit-motion 做`);
      } else if (untouchedSample(path.join(outDir, src), lib.customDir)) {
        it.sample = true;
        warn(`src（${src}）還是範例原文（還沒做）→ 停點 ③ 確認動畫分鏡後照 auto-edit-motion 改；在那之前畫面是範例、時間不準`);
      }
      const dup = customSrc.get(src);
      if (dup) err(`src「${src}」已經給 ${dup} 用了 → 複製成另一個檔名（例 ${expect}-2.html，template id 與 data-composition-id 一起改），兩段各用一支`);
      else customSrc.set(src, seg.id);
    }
    if (portrait && seg.__noPortrait) err(`直式不提供 ${seg.template}（它照橫式的講者位置排版）→ 改用 ${seg.__noPortrait}`);
    if (!['overlay', 'fullscreen', 'side'].includes(seg.layout)) err(`layout 要寫 "overlay"（透明、疊在講者上）、"fullscreen"（不透明，自動加子母畫面）或 "side"（半畫面：講者右移、左半邊是動畫自己的面板），現在是 ${JSON.stringify(seg.layout)}`);
    else if (seg.layout === 'side' && portrait) err('直式沒有半畫面（layout "side"）→ 改成 "overlay" 或 "fullscreen"');
    it.opaque = seg.layout === 'fullscreen';
    it.pip = it.opaque && seg.pip !== false;
    // 半畫面：底片層照 03 側邊欄右移 sideShift（main.mjs），面板由動畫自己畫（.sc-side＋P.sideIn／P.sideOut）
    it.side = seg.layout === 'side' && !portrait; it.lower = false;
    it.z = it.opaque ? 30 : 20;
  }

  // --- 起迄 ---
  const abs = (v, what) => {
    const t = parseTime(v);
    if (t.error) { err(`${what}：${t.error}`); return null; }
    if (t.kind === 'rel') { err(`${what}：from／to 不能寫「${t.raw}」（+x 只用在 at／beats）→ 要固定長度改寫 "duration": ${t.off}`); return null; }
    if (t.kind === 'abs') return mapAbs(t.sec);   // 絕對秒數是 rough.mp4 的秒數
    const c = cueSeconds(t, cues);
    if (c.error) { err(`${what}：${c.error}`); return null; }
    return c.sec;
  };
  const scene = it.scene;
  if (scene && scene.bindsSrt === false) {
    const fixed = scene.duration?.fixed ?? scene.duration?.default ?? 2.5;
    if (seg.to != null || seg.duration != null) warn(`「${scene.zh}」固定 ${fixed}s，to／duration 已忽略`);
    it.D = fixed;
    if (seg.at != null) {
      const t = parseTime(seg.at);
      if (t.error || t.kind !== 'cue' || t.end || t.off || t.kw) err(`at：章節轉場只寫 "#N"（該章第一句，不加 e、@詞、±秒），現在是 ${JSON.stringify(seg.at)}`);
      else {
        const c = cueByN(cues, t.n);
        if (!c) err(`at：字幕沒有第 ${t.n} 句`);
        else {
          const prev = [...cues].filter((x) => x.start < c.start).sort((a, b) => b.end - a.end)[0];
          // 空檔 ≥ 1.5 s：講完隔一下（107）開始擦，一路蓋到下一句開口，剩不到 2.5 秒就縮時；空檔更短保留警告。
          const said = prev ? prev.end : 0;
          const gap = r3(c.start - said), g2 = gap.toFixed(2);
          const lead = r3(prev ? Math.min(CH_LEAD, Math.max(0, said - prev.start)) : 0);
          // 107：base＝章節卡蓋滿的那一刻（以前＝上一句字幕的結尾）；往後挪到音效離人聲 CH_SFX_AFTER 秒
          const voiceEnd = prev && gap >= CH_SHORT_MIN - 1e-6 ? chapterVoiceEnd({ cues, prev, next: c, retakes, mapAbs }) : null;
          const base = voiceEnd == null ? said : r3(chapterStart({ from: said - lead, voiceEnd, next: c.start, fixed, peak: sfxConf.chapter?.peak || 0 }) + lead);
          const room = r3(c.start - base);
          const late = voiceEnd == null ? 0 : r3(base - lead - voiceEnd);
          const cover = voiceEnd == null ? `從上一句講完前 ${lead.toFixed(2)}s 開始擦，講完就蓋滿` : `講完${late >= 0 ? `後 ${late.toFixed(2)}` : `前 ${(-late).toFixed(2)}`}s 開始擦`;
          let placement;
          if (room >= CH_CENTER - 1e-6) {
            placement = 'centered';
            it.start = r3(base - lead); it.D = r3(c.start - it.start);
            it.chapterNote = `蓋住 #${t.n} 前的整段空檔（${g2}s）：${cover}`;
          } else if (gap >= CH_SHORT_MIN - 1e-6 && room < fixed - 1e-6) {
            placement = 'shortened';
            it.start = r3(base - lead);
            it.D = r3(c.start - CH_SHORT_PAD - it.start);
            it.chapterNote = `蓋住 #${t.n} 前的整段空檔（${g2}s）：${cover}，章節長 ${it.D.toFixed(2)}s`;
            if (it.D < CH_READ_MIN - 1e-6) warn(`章節卡只有 ${it.D.toFixed(2)}s（< ${CH_READ_MIN}s），來不及看章名：#${t.n} 前的停頓只有 ${r3(c.start - (voiceEnd ?? said)).toFixed(2)}s → 回剪乾淨把這個停頓留到 3 秒`);
          } else if (room >= CH_MIN - 1e-6) {
            placement = 'flush';
            it.start = r3(base - lead); it.D = r3(c.start - it.start);
            it.chapterNote = `蓋住 #${t.n} 前的整段空檔（${g2}s）：${cover}，結尾貼齊 #${t.n}`;
          } else {
            placement = 'cover';
            it.start = c.start;
            it.chapterNote = `空檔 ${g2}s < 2s，從 #${t.n} 起點開始蓋 ${fixed}s`;
            warn(`#${t.n} 前的空檔只有 ${g2}s（< 2s），章節 ${fixed}s 會壓到 #${t.n} 的人聲 → 回剪乾淨保留 3 秒停頓：cuts.md 的章節空檔表加這一章，再跑 node shared/template/tools/media.mjs ng-snap --project ${projectRel}，照它印的指令重剪`);
          }
          it.chInfo = { cue: t.n, gap, placement, duration: it.D, lead: placement === 'cover' ? 0 : lead, voiceEnd };
        }
      }
    } else if (seg.from != null) it.start = abs(seg.from, 'from');
    else err('at：章節轉場要寫 "at": "#N"（該章第一句）');
    if (it.start != null) it.end = r3(it.start + it.D);
  } else {
    if (seg.at != null) err('at：只有章節轉場（chapter）用 at；其他情境寫 from／to');
    if (seg.from == null) err(`from：沒有寫起點 → 寫 "from": "#N"（講到這張卡的那一句）。${TIME_HELP}`);
    else it.start = abs(seg.from, 'from');
    if (it.start != null) {
      if (seg.to != null) it.end = abs(seg.to, 'to');
      else if (seg.duration != null) {
        if (!isNum(seg.duration) || seg.duration <= 0) err(`duration 要是正數秒數，現在是 ${JSON.stringify(seg.duration)}`);
        else it.end = r3(it.start + seg.duration);
      } else it.end = r3(it.start + (scene?.duration?.default ?? (type === 'fx' ? 3 : 0)));
      if ((type === 'custom' || type === 'media') && seg.to == null && seg.duration == null) { err(`${type} 要寫 to 或 duration`); it.end = null; }
      if (it.end != null && it.end <= it.start) {
        // 有 cuts 時，整段落在剪掉的範圍裡 → 起迄收到同一點：拿掉並提醒（不是寫錯）
        if (!tm.identity && it.end === it.start && (seg.to != null || seg.duration == null)) { it.cutAway = true; warn('整段都在 edit.cuts 剪掉的範圍裡，已拿掉 → 不要這段就從 plan.json 刪掉；要留就到剪輯台改 cuts'); }
        else err(`to（${it.end}s）在 from（${it.start}s）之前或相同 → to 要寫在 from 之後，例如 "#Ne"（第 N 句結尾）`);
        it.end = null;
      }
    }
  }
  if (it.start != null && it.start >= videoDur) {
    if (!tm.identity && it.start >= videoDur - 1e-6 && seg.from != null) { it.cutAway = true; warn('整段都在 edit.cuts 剪掉的範圍裡，已拿掉 → 不要這段就從 plan.json 刪掉；要留就到剪輯台改 cuts'); }
    else err(`起點 ${r3(it.start)}s 超過影片長度 ${videoDur}s → 改成影片內的句號`);
    it.start = null;
  }
  if (it.start != null && it.end != null) {
    it.planEnd = Math.min(it.end, videoDur);   // plan.json 寫的迄點（換卡、接縫自動延長之前）；--check --json 給剪輯台拖曳用
    it.rough0 = tm.identity ? [it.start, it.end] : [tm.unmapStart(it.start), tm.unmapEnd(it.end)];
    if (!tm.identity) { const cut = r3(it.rough0[1] - it.rough0[0] - (it.end - it.start)); if (cut > 0.01) it.cutTrim = cut; }
  }

  // --- anchor ---
  if (seg.anchor != null) {
    const ft = parseTime(type === 'scene' && scene?.bindsSrt === false ? seg.at : seg.from);
    let n = !ft.error && ft.kind === 'cue' ? ft.n : null;
    // from 是秒數（剪輯台拖過時間會寫成秒數）：anchor 對那個時間點所在或緊接的句子
    if (!ft.error && ft.kind === 'abs') {
      const near = roughCues.filter((c) => ft.sec >= c.start - 1 && ft.sec <= c.end + 0.5);
      const hit = near.find((c) => norm(c.text).includes(norm(seg.anchor)));
      n = hit ? hit.n : near[0]?.n ?? null;
    }
    const c = n != null ? cueByN(cues, n) : null;
    if (!c || !norm(c.text).includes(norm(seg.anchor))) {
      const best = findCue(cues, String(seg.anchor));
      const bc = best != null ? cueByN(cues, best) : null;
      warn(`anchor「${seg.anchor}」不在 ${n != null ? `#${n}「${c?.text ?? '（沒有這句）'}」` : '起點那句'}裡${bc ? ` → 最可能是 #${best}「${bc.text}」，句號可能位移了` : '，整份字幕也找不到相近的句子'}`);
    }
  }
  const sfxObj = seg.sfx !== null && typeof seg.sfx === 'object';
  if (sfxObj && (Array.isArray(seg.sfx) || typeof seg.sfx.name !== 'string' || seg.sfx.at == null || Object.keys(seg.sfx).some((k) => !['name', 'at'].includes(k)))) err(`sfx 寫成物件時要有 name 和 at：{ "name": "success", "at": "#12e-0.1" }（at 寫法同 marks），現在是 ${JSON.stringify(seg.sfx)}`);
  else if (LOCAL_ROLES[sfxObj ? seg.sfx.name : seg.sfx]?.auto) err(`sfx：${AUTO_SFX_MSG(sfxObj ? seg.sfx.name : seg.sfx)}`);
  else if (sfxObj && !sfxOk(seg.sfx.name, sfxConf)) err(`sfx.name：只能是 ${sfxNames(sfxConf).join('／')}，現在是「${seg.sfx.name}」→ 改成清單裡的名稱`);
  else if (!sfxObj && seg.sfx !== undefined && seg.sfx !== null && !sfxOk(seg.sfx, sfxConf)) err(`sfx：只能是 ${sfxNames(sfxConf).join('／')} 或 null，現在是「${seg.sfx}」→ 改成清單裡的名稱（跑 build.mjs --list 看每顆的用途），或寫 null 不放音效`);
  else if (seg.sfx && sfxConf[sfxObj ? seg.sfx.name : seg.sfx]?.kind === 'bgm') err(`sfx：「${seg.sfx}」是配樂，不能當段落音效 → 結尾配樂寫在 plan.json 第一層的 "outro"（例 "outro": { "from": "#120" }）`);
  if (seg.clicks !== undefined && !Array.isArray(seg.clicks)) err('clicks 要寫成陣列，例如 ["+3.2", "#21@安裝"] → 一顆點擊一個元素，只有一顆也要加 [ ]');
  if (seg.sfxVolume !== undefined && !(typeof seg.sfxVolume === 'number' && Number.isFinite(seg.sfxVolume) && seg.sfxVolume >= -60 && seg.sfxVolume <= 12)) err(`sfxVolume 要是 −60～+12 的 dB 數字（這段音效的音量，0＝預設），現在是 ${JSON.stringify(seg.sfxVolume)}`);
  if (seg.sfxExtra !== undefined && typeof seg.sfxExtra !== 'boolean') err(`sfxExtra 只能寫 false（關掉這段的附加音效）或 true，現在是 ${JSON.stringify(seg.sfxExtra)}`);
  slotRepeats(it, lib);
  return it;
}

// 055 k7（054 C07）：同一張模板卡的標籤和大字講了同一個詞（作者：「上下都是『課程』，資訊重複了啊」）→ ⚠。
//   比的是「標籤」那幾欄（REPEAT_LABELS：tag、eyebrow、lead）和同一張卡其他 text／rich 欄位（情境 scene.json、模板 custom/<模板>.fill.json）。
//   大字和大字、單位和單位（x-numbers 的 unitA／unitB）、一句拆成幾段的（x-prompt）、清單項目（標題和項目本來就會用同一個詞）不比。
//   詞＝連續 2 個中文字（不含虛字）、3 個字母以上的英文；tag 只有幾個字，有一個實字出現在別的欄位就算（「課程」和「這堂課」）
function slotRepeats(it, lib) {
  const seg = it.seg;
  if (!seg?.slots || typeof seg.slots !== 'object' || Array.isArray(seg.slots)) return;
  let decls = null;
  if (it.type === 'scene' && it.scene) decls = it.scene.slots || {};
  else if (it.type === 'custom' && typeof seg.template === 'string' && lib.customDir) { try { decls = readFillSpec(lib.customDir, seg.template)?.slots ?? null; } catch { decls = null; } }
  if (!decls) return;
  const plain = (v) => String(v ?? '').replace(/\*\*|\/\//g, '').trim();
  const fields = [];
  for (const [k, d] of Object.entries(decls)) {
    if (!['text', 'rich'].includes(d?.type || 'text')) continue;
    let v = seg.slots[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) v = v.text ?? v.value;
    if (typeof v === 'string' && plain(v)) fields.push({ k, text: plain(v) });
  }
  if (!fields.some((f) => REPEAT_LABELS.includes(f.k)) || fields.length < 2) return;
  const zh = (t) => (t.match(/[\u3400-\u9fff]+/g) || []).join(' ');
  const words = (t) => {
    const out = new Set();
    for (const run of t.match(/[\u3400-\u9fff]+/g) || []) for (let i = 0; i + REPEAT_ZH <= run.length; i++) { const w = run.slice(i, i + REPEAT_ZH); if (![...w].some((ch) => REPEAT_FUNC.has(ch))) out.add(w); }
    for (const w of t.match(new RegExp(`[A-Za-z]{${REPEAT_EN},}`, 'g')) || []) out.add(w.toLowerCase());
    return out;
  };
  const short = (x) => (x.length > 14 ? `${x.slice(0, 14)}…` : x);
  const done = new Set();
  for (const a of fields.filter((f) => REPEAT_LABELS.includes(f.k))) {
    for (const b of fields) {
      const pair = [a.k, b.k].sort().join('|');
      if (b === a || done.has(pair)) continue;
      done.add(pair);
      const wb = words(b.text);
      let hit = [...words(a.text)].find((w) => wb.has(w));
      // tag 只有幾個字：一個實字出現在另一欄就算
      if (!hit && a.k === 'tag' && zh(a.text).replace(/ /g, '').length <= 6) hit = [...zh(a.text).replace(/ /g, '')].find((c) => !REPEAT_TAG_FUNC.has(c) && b.text.includes(c));
      if (!hit) continue;
      it.warnings.push(`${it.where} slots.${a.k}「${short(a.text)}」和 slots.${b.k}「${short(b.text)}」都有「${hit}」，同一張卡講了兩次 → slots.${a.k} 換成別的詞（例：行動、重點、提醒），或 slots.${b.k} 拿掉「${hit}」，上下兩行要互補`);
    }
  }
}

// resolvePlan 的一節：02 章節角標整段被整張幕蓋住（⚠）
function chapterTagCovered({ timed }) {
  for (const it of timed.filter((x) => x.key === 'chapter-tag')) {
    const cover = timed.find((x) => x !== it && x.opaque && x.start <= it.start + 0.05 && x.end >= it.end - 0.05);
    if (cover) it.warnings.push(`${it.where} 02 章節角標整段（${fmt(it.start)}–${fmt(it.end)}）被 ${cover.id} 蓋住，畫面看不到，只當章節起點用 → 要看到角標就把它的 from 移到疊加段，或刪掉這段只留 chapterBadge`);
  }
}

// resolvePlan 的一節：下方字卡換卡（前一張延長、記 handoff）
function lowerThirdHandoff({ timed }) {
  // --- 換卡：下方字卡相接時前一張延到後一張起點＋0.4 ---
  for (let i = 0; i < timed.length; i++) {
    const a = timed[i];
    if (!a.lower) continue;
    const b = timed.slice(i + 1).find((x) => x.lower);
    if (b && b.start > a.start && b.start < a.end + 0.1) {
      a.end = r3(b.start + HANDOFF);
      a.handoff = b.id;
    }
  }
}

// 107 換章前人聲真正講完的那一刻（完成影片秒數）：上一句到這一句之間最長的停頓（cues.pauses）從哪裡開始；
//   量不到就用上一句字幕的結尾。疊在上一句的補錄比原本的長，就算到補錄播完
function chapterVoiceEnd({ cues, prev, next, retakes = [], mapAbs }) {
  const p = (cues.pauses || []).filter(([a, b]) => a >= prev.start && a < next.start && b > prev.end).sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0];
  const tails = (retakes || []).map((r) => [mapAbs(r.from), mapAbs(r.from) + r.len]).filter(([a]) => a >= prev.start - 0.1 && a < next.start - 0.05).map(([, b]) => b);
  return r3(Math.max(p ? p[0] : prev.end, ...tails));
}

// 107 章節卡開始擦的秒數：音效（章名落定那一格對峰值；縮時的章節跟著縮）離人聲至少 CH_SFX_AFTER 秒；from＝原本的起點，只會往後挪
function chapterStart({ from, voiceEnd, next, fixed, peak }) {
  let start = from;
  for (let i = 0; i < 8; i++) {
    const scale = Math.min(1, (next - CH_SHORT_PAD - start) / fixed);
    start = Math.max(from, voiceEnd + CH_SFX_AFTER - (CH_TITLE_AT * scale - peak + 1 / 30));
  }
  return Math.max(from, Math.min(start, next - CH_SHORT_PAD - CH_CARD_MIN));
}

// resolvePlan 的一節：107 人聲講完到換章音效至少 CH_SFX_MIN 秒（音效都定案後才量：剪輯台拖過的也算）→ [{ id, gap }]，報告印一行
function chapterVoiceGaps({ timed }) {
  const out = [];
  for (const ch of timed) {
    const end = ch.key === 'chapter' ? ch.chInfo?.voiceEnd : null;
    if (end == null || !ch.sfx) continue;
    const gap = r3(ch.sfx.at - end);
    out.push({ id: ch.id, gap });
    if (gap < CH_SFX_MIN - 1e-6) ch.warnings.push(`${ch.where} 人聲 ${fmt(end)} 講完，${gap < 0 ? `還沒講完換章音效就響了（早 ${(-gap).toFixed(2)} 秒）` : `${gap.toFixed(2)} 秒後就響換章音效`}（至少要隔 ${CH_SFX_MIN} 秒）→ 剪輯台拖過這顆音效就往後拖；沒拖過就回剪乾淨把 #${ch.chInfo.cue} 前的停頓留到 3 秒`);
  }
  return out;
}

// resolvePlan 的一節：107 講完伸手、扶眼鏡（lib/hand-hold.mjs 量動作）→ 講完那一格定格到章節卡蓋滿 → [{ id, at（rough 秒）, s, e（完成影片秒）, pct }]
// 蓋在底片和小視窗的畫面上（main.mjs），聲音照播；講者沒露臉的地方上面本來就有別的畫面，不影響
const HOLD_COVER = 0.6;   // 章節卡從起點算，最多幾秒後一定蓋滿
function chapterHolds({ timed, tm }, motionOf) {
  if (!motionOf) return [];
  const list = timed.filter((x) => x.key === 'chapter' && x.chInfo?.voiceEnd != null).map((x) => {
    const s = x.chInfo.voiceEnd, e = r3(x.start + HOLD_COVER), times = [];
    for (let t = s + 0.1; t < e; t += 0.1) times.push(r3(tm.unmapStart(t)));
    return { id: x.id, s, e, at: r3(tm.unmapEnd(s)), times };
  }).filter((x) => x.times.length && Math.max(...x.times) - x.at < 10);
  const got = motionOf(list.map(({ id, at, times }) => ({ id, at, times })));
  return list.flatMap((x, i) => (got[i]?.pct >= HAND.pct && got[i].pct < HAND.cut ? [{ id: x.id, at: x.at, s: x.s, e: x.e, pct: got[i].pct }] : []));
}

// resolvePlan 的一節：接不透明幕、章節墊底、疊化、擦入擦出（各段寫 fadeIn、fadeOut、holdFor、seamTo、wipeIn／wipeOut…）
function opaqueSeams({ timed, tm: { lead } }) {
  // --- 接不透明幕：前段停在完成態（不透明接不透明＝接縫不淡）---
  for (const a of timed) { a.fadeIn = a.opaque; a.fadeOut = a.opaque; a.exitFade = true; a.notes = []; }
  // 052 片頭：前面沒有畫面可以接，開場就擦開、講者飛進下半只會晃 → 從第 0 格就在版面上（段裡的動畫照做）。章節幕、錄影段照舊
  for (const a of timed) {
    if (!a.opaque || a.type === 'media' || a.key === 'chapter' || a.start > lead + HEAD + 1e-9) continue;
    if (a.start > lead) { a.start = lead; a.notes.push('片頭：從第 0 格就是這個版面（不擦開、講者不飛入）'); }
    a.fadeIn = false; a.headStart = true;
  }
  // 章節墊底：章節和前後的不透明幕相隔 ≤ 1 秒 → 前一段墊在章節下面、章節照常淡入；章節墊在後一段下面、後一段照常淡入
  for (const ch of timed.filter((x) => x.key === 'chapter')) {
    const chEnd = ch.end;
    const a = timed.filter((x) => x !== ch && x.opaque && x.key !== 'chapter' && x.start < ch.start && x.end <= ch.start + (ch.chInfo?.lead || 0) + 0.1 && ch.start - x.end <= CH_BRIDGE + 1e-6).sort((p, q) => q.end - p.end)[0];
    if (a && !a.holdFor) {
      const hold = `墊在 ${ch.id} 章節下面 ${FADE.toFixed(2)}s（不淡出）`;
      if (a.type !== 'media') {
        a.end = r3(ch.start + FADE); a.holdFor = ch.id; a.fadeOut = false; a.exitFade = false; a.pipEnd = r3(ch.start + CH_PIP_CUT); a.pipCut = true;
        a.notes.push(hold);
      } else {
        // 錄影：不改 end，底下多播（post-roll）到章節淡入完
        const need = r3(ch.start + FADE - a.end), room = rollRoom(a, 'post');
        a.holdFor = ch.id; a.fadeOut = false; a.pipEnd = r3(ch.start + CH_PIP_CUT); a.pipCut = true;
        a.postroll = r3(Math.max(0, Math.min(need, room)));
        if (room < need - 1e-3 && a.media.kind === 'video') {
          // 107：後面沒有多的（變速段的檔案就是這一段）→ 最後一格定格墊在下面（同 072），不然章節卡擦入前會露出講者
          a.postroll = need; a.freezeTail = need;
          a.notes.push(`${hold}（錄影後面沒有多的：最後一格定格 ${need.toFixed(2)}s）`);
        } else a.notes.push(room >= need - 1e-3 ? hold : `錄影只剩 ${Math.max(0, room).toFixed(2)}s，章節淡入時硬切`);
      }
    }
    const b = timed.filter((x) => x !== ch && x.opaque && x.start >= chEnd - 0.1 && x.start - chEnd <= CH_BRIDGE + 1e-6).sort((p, q) => p.start - q.start)[0];
    // 章節的出場一律是「色帶從右往左擦、露出下一段」（使用者 2026-12-14：「不管是切換章節卡進去還是出來的時候，應該都要是統一的」）：
    //   下一段是全畫面動畫幕 → 章節墊在它下面、它自己色帶擦入（縮時的章節也一樣；以前縮時的不墊，接什麼都硬切）；
    //   下一段是錄影、別種幕、透明卡或講者 → 章節自己往左擦掉（chExit；main.mjs 同一條色帶、同一個速度），下一段在底下照原本的時間開始、不另外進場
    if (b && b.type !== 'media' && fsSurface(b)) {
      ch.end = r3(b.start + FADE); ch.holdFor = b.id; ch.fadeOut = false; ch.exitFade = false;
      ch.notes.push(`墊在 ${b.id} 下面 ${FADE.toFixed(2)}s（不淡出，${b.id} 色帶擦入）`);
    } else {
      ch.chExit = r3(ch.end); ch.end = r3(ch.end + CH_OUT); ch.fadeOut = false; ch.exitFade = false;
      ch.notes.push(`往左擦掉 ${CH_OUT}s、色帶帶路，露出${b ? ` ${b.id}` : '講者'}（和接全畫面動畫時同一個樣子）`);
    }
  }
  for (const a of timed) {
    if (!a.opaque) continue;
    const b = timed.find((x) => x !== a && x.opaque && x.start > a.start && x.start <= a.end + 0.1);
    if (!b || a.holdFor === b.id) continue;
    a.fadeOut = false;
    if (!(b.key === 'chapter' && (b.chInfo?.placement === 'shortened' || b.chInfo?.lead > 0))) b.fadeIn = false;
    if (b.start > a.end) a.end = b.start;
    // 101（ppa-01-1 r6 x0509）：前一段延到章節底下時，它的小視窗（z 40）會一路蓋在章節卡上 → 章節擦到它的那一刻收掉（剩不到 PIP_MIN 秒就整片不放）
    if (b.key === 'chapter') { a.pipEnd = Math.min(a.pipEnd ?? a.end, b.fadeIn ? r3(b.start + CH_PIP_CUT) : b.start); a.pipCut = true; }
    // 後面的素材用 slide／zoom／whip／tape／tilt 進場：前一段要墊在底下直到進場完成，不然中間會露出講者；
    //   小視窗在接縫交棒（不然墊底那 0.3–0.65 秒會同時有兩個小視窗）
    //   前一段是從錄影擦入的幕（z 31）時，素材提到同一層：同 z 照 DOM 先後疊，後面的在上（不然進場那幾格被幕蓋住、看起來像直接出現）
    if (b.type === 'media' && ['slide', 'zoom', 'whip', 'tape', 'tilt'].includes(b.media.enter)) { a.end = Math.max(a.end, r3(b.start + ENTER[b.media.enter])); a.pipEnd = b.start; if (b.z < a.z) b.z = a.z; }
    a.seamTo = b.id;
    // 同一支錄影接著播（後段的起點接上前段的終點）：硬接。疊化會有 0.47 秒鬼影，還會多播前段的畫面
    if (a.type === 'media' && b.type === 'media' && continuesMedia(a, b)) {
      if (b.media.enter === 'fade') b.media.enter = 'cut';
      if (a.media.exit === 'fade') a.media.exit = 'cut';
      a.pipEnd = b.start;
      b.notes.push(`和 ${a.id} 是同一支錄影接著播：硬接`);
    }
    // 相鄰兩段 media（進場是預設的 fade）：後一段疊化 0.47 s，前一段墊在下面；子母畫面在接縫接續
    if (a.type === 'media' && b.type === 'media' && b.media.enter === 'fade') {
      b.xfade = XFADE; a.end = Math.max(a.end, r3(b.start + XFADE)); a.pipEnd = b.start;
      b.notes.push(`和 ${a.id} 疊化 ${XFADE}s`);
    }
    // 一邊是 media 一邊是動畫幕（情境動畫、全畫面卡、字卡動態）、都不是章節 → 擦入／擦出（底下的錄影多播或提早 0.5 s）；
    // 有講者小視窗時小視窗在上層（z 40）照常接續，只擦後面的畫面
    const seam = b.start;
    if (a.key === 'chapter' || b.key === 'chapter' || (a.type === 'media') === (b.type === 'media')) continue;
    if (a.type === 'media') {
      if (!['fade', 'cut'].includes(a.media.exit)) continue;
      const room = rollRoom(a, 'post');
      if (room >= WIPE - 1e-6) {
        b.wipeIn = true; b.z = 31; a.postroll = r3(Math.min(ROLL, room));
        b.notes.push(`從 ${a.id} 擦入 ${WIPE}s（${a.id} 錄影多播 ${a.postroll.toFixed(2)}s）`);
      } else if (a.media.kind === 'video') {
        // 072（作者：「從上一個黑色到白色的畫面，應該要設計轉場，視覺才不會突兀，這個需要設計為全部的通例」）：
        //   錄影後面沒有多的（變速段的檔案就是這一段）原本硬切，暗的錄影直接跳成亮的動畫。改成錄影最後一格定格 WIPE 秒墊在下面，動畫照樣擦入
        //   （和反方向「動畫停在完成態蓋住錄影開頭再擦開」對稱）；build 抽最後一格（media.tail），main.mjs 不把錄影本身往後延
        b.wipeIn = true; b.z = 31; a.postroll = WIPE; a.freezeTail = WIPE;
        b.notes.push(`從 ${a.id} 擦入 ${WIPE}s（${a.id} 的錄影後面沒有多的：最後一格定格 ${WIPE}s 墊在下面）`);
      } else b.notes.push(`不擦入：${a.id} 的錄影只剩 ${Math.max(0, room).toFixed(2)}s → 錄影要多 0.5s 才有擦入（現在硬切）`);
    } else {
      if (!['fade', 'cut'].includes(b.media.enter)) continue;
      const room = rollRoom(b, 'pre');
      if (room >= WIPE - 1e-6) {
        a.wipeOut = true; a.z = 31; a.end = seam; b.preroll = r3(Math.min(ROLL, room));
        a.notes.push(`擦出到 ${b.id} ${WIPE}s（${b.id} 錄影提早 ${b.preroll.toFixed(2)}s 開始）`);
      } else {
        // 錄影前面沒有多的（in 太小）：動畫停在完成態多留 WIPE 秒，蓋在錄影開頭上擦出（錄影照原時間開始，開頭 0.45 s 被擦開）
        a.wipeOut = true; a.wipeLate = true; a.z = 31; a.end = r3(seam + WIPE); a.pipEnd = seam;
        a.notes.push(`擦出到 ${b.id} ${WIPE}s（${b.id} 的 in 只有 ${r3(b.media.in).toFixed(2)}s 不能提早 → 停在完成態蓋住錄影開頭 ${WIPE}s 再擦開）`);
      }
    }
  }
  // 章節的上下層（2026-12-14：有兩章的章節斜擦被前一段蓋住，看起來像硬切）：
  //   前一段墊在章節下面時章節要在它上面（從錄影擦入的幕是 z 31，章節原本 30）；同一層照 DOM 先後，章節在後
  //   章節墊在下一段下面時下一段要在章節上面（它色帶擦入）；章節自己擦掉（chExit）時章節要在擦的這段時間開始的段上面（色帶 z 35 以上的不算）
  const byId = new Map(timed.map((x) => [x.id, x]));
  for (const ch of timed.filter((x) => x.key === 'chapter')) {
    for (const a of timed) if (a.holdFor === ch.id && a.z > ch.z) ch.z = a.z;
    if (ch.chExit != null) {
      for (const b of timed) if (b !== ch && b.start >= ch.chExit - 0.1 && b.start < ch.end && b.z < 35 && b.z >= ch.z) ch.z = b.z + 1;
    } else if (ch.holdFor) {
      const b = byId.get(ch.holdFor);
      if (b && b.z < ch.z) b.z = ch.z;
    }
  }
}

// resolvePlan 的一節：素材的實際進出場、透明卡被整張幕蓋過、超過片長截短（各段寫 enterFx、exitFx、end、D…）
function settleEdges({ timed, videoDur }) {
  // 素材的實際進出場：接不透明幕的那一側不淡（停在完成態），slide／zoom 照做
  for (const a of timed) {
    if (a.type !== 'media') continue;
    a.enterFx = a.fadeIn ? a.media.enter : a.media.enter === 'fade' ? 'cut' : a.media.enter;
    a.exitFx = a.fadeOut ? a.media.exit : 'cut';
  }
  for (const a of timed) {
    if (a.opaque) continue;
    // 透明卡接整張幕：停在完成態、被幕蓋過（章節放寬到相隔 1 秒）
    const b = timed.find((x) => x.opaque && x.start > a.start && x.start <= a.end + (x.key === 'chapter' ? CH_BRIDGE : 0.1));
    if (!b) continue;
    a.exitFade = false;
    const covered = r3(b.start + (b.fadeIn ? (b.type === 'media' ? ENTER[b.enterFx] : FADE) : 0));
    if (a.end < covered) a.end = covered;
    if (a.side) a.footageReset = covered;
    a.coveredBy = b.id;
  }
  for (const a of timed) {
    if (a.end > videoDur + 1e-6) {
      if (a.end - videoDur > 0.05) a.warnings.push(`${a.where} 結尾 ${r3(a.end)}s 超過影片長度 ${videoDur}s，已截短`);
      a.end = videoDur;
    }
    a.D = r3(a.end - a.start);
  }
}

// resolvePlan 的一節（034）：疊加字卡的全幕版。有全幕版的情境（template.html 有 @style-full／@body-full／@timeline-full）
// 一半以上的時間落在只有聲音的區間、或寫了 "full": true，就換成全幕版：不透明的整張畫面，和 04 家族同一層、同一套接法（換卡不換景、擦入擦出、上推）。
// plan.json、分鏡、剪輯台照舊寫原本的情境；it.scene 換成全幕版的複本（family fullscreen、直式用舞台縮放、底是 fs 底），後面各節照全畫面處理
function fullCards({ timed, voiceOut, portrait }) {
  for (const it of timed) {
    if (it.type !== 'scene' || !it.scene.hasFull || it.seg.full === false) continue;
    const len = it.end - it.start;
    const dark = voiceOut.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, it.end) - Math.max(a, it.start)), 0);
    if (it.seg.full !== true && !(len > 0 && dark / len >= FULL_AT)) continue;
    it.scene = fullScene(it.scene);
    // 053 直式：全幕版縮進上半、下面照樣是講者（＝切一半）；橫式照舊整張畫面、沒有小視窗
    it.full = true; it.opaque = true; it.pip = portrait ? it.seg.pip !== false : false; it.lower = false; it.z = 30;
    it.label = `${it.label}（全幕版）`;
    it.pipNote = it.seg.full === true ? '全幕版（"full": true）' : '全幕版（這段沒有講者）';
  }
}

// resolvePlan 的一節（036）：本集地圖。第一層 "chapterMap": true → 每一個 01 章節轉場換成地圖版：整集的章排在一張平面地圖上，
// 鏡頭從上一章推到這一章（章名、章號從各個 01 段收；版面數字 scenes.mjs chapterMapCtx）。章數不在 3–8 ⚠ 照舊
function chapterMapCards({ plan, timed, warnings, portrait }) {
  if (plan.chapterMap !== true) return;
  if (portrait) { warnings.push('chapterMap：直式不做本集地圖（地圖是照橫式排的），照舊用一般的章節轉場 → 刪掉 chapterMap'); return; }
  const heads = timed.filter((x) => x.type === 'scene' && x.key === 'chapter' && x.scene?.hasMap && x.start != null).sort((a, b) => a.start - b.start);
  if (heads.length < MAP.min || heads.length > MAP.max) {
    warnings.push(`chapterMap：這一集有 ${heads.length} 個 01 章節轉場，本集地圖要 ${MAP.min}–${MAP.max} 章，照舊用一般的章節轉場 → ${heads.length < MAP.min ? '章太少不用地圖' : '章太多排不下'}，刪掉 chapterMap`);
    return;
  }
  const list = heads.map((x) => ({ num: x.seg.slots?.num, title: String(x.seg.slots?.title ?? '') }));
  heads.forEach((it, k) => {
    it.scene = mapScene(it.scene);
    Object.defineProperty(it, 'mapCtx', { value: chapterMapCtx(list, k), enumerable: false, configurable: true });
    it.label = `${it.label}（本集地圖 ${k + 1}／${heads.length}）`;
  });
}

// resolvePlan 的一節：子母畫面切成幾片（各段寫 pipPieces、pipNote）
function pipPieces({ timed, tm, voiceOut, videoDur }) {
  // --- 子母畫面的片段：只有聲音的區間不顯示（那裡沒有講者），接點（cut）切開讓 data-media-start 跟著跳 ---
  for (const a of timed) {
    if (!a.pip) { a.pipPieces = []; continue; }
    const pe = Math.min(a.pipEnd ?? a.end, videoDur);
    if (tm.identity && !voiceOut.length) { a.pipPieces = pe - a.start >= PIP_MIN ? [{ s: a.start, e: pe, ms: a.start }] : []; continue; }
    a.pipPieces = subtract([a.start, pe], voiceOut).flatMap(([s, e]) => splitAtJoins(s, e, tm)).filter((p) => p.e - p.s >= PIP_MIN);
    if (!a.pipPieces.length) a.pipNote = '整段在只有聲音的區間，不放子母畫面';
    else if (voiceOut.some(([s, e]) => s < pe && e > a.start)) a.pipNote = '只有聲音的區間不放子母畫面';
  }
}

// resolvePlan 的一節：全寬版型（各段寫 wide、pipNote）
function wideLayout({ timed, portrait }) {
  // 全寬版型：橫式、不透明的全畫面段（04 家族、custom fullscreen）整段沒有子母畫面小視窗 → 主卡 1680（main.mjs 寫 data-wide、kit/scene-motion.js widen）
  for (const a of timed) {
    if (portrait || !a.opaque || a.pipPieces.length || !(a.type === 'custom' || (a.type === 'scene' && a.scene?.family === 'fullscreen'))) continue;
    a.wide = true;
    if (a.full) continue;   // 全幕版本來就是整張畫面的排法，pipNote 在 fullCards 寫好了
    a.pipNote = `${a.pipNote ? `${a.pipNote}；` : ''}全寬版型（主卡 1680、內容區 1676×580：插圖放大、站距拉開，style.md「全寬」）`;
    if (a.type === 'scene' && a.scene.key === 'fs-list' && !a.seg.slots?.visual) a.warnings.push(`${a.where} 全寬（沒有子母畫面小視窗）的清單右半邊會空 → slots 加 "visual": "<畫廊插圖元件>"（右邊的主視覺，講到每一項重拍一下；例 "laptop"、"phone"）`);
  }
}

// resolvePlan 的一節：小節角標 sections 的格式（回傳 sections；✖／⚠ 推進 ctx.errors／ctx.warnings）
function parseSections({ plan, cues, errors, warnings }) {
  // 小節角標（sections）：用完成影片秒數（剪輯台剪過之後的字幕）
  const sections = [];
  if (plan.sections !== undefined) {
    if (!Array.isArray(plan.sections)) errors.push(`sections 要寫成陣列，例如 "sections": [{ "at": "#121", "name": "STEP 1｜設定資料夾" }] → 照例子改；不要小節角標就刪掉這個欄位`);
    else plan.sections.forEach((x, i) => {
      const w = `sections[${i}]`;
      if (!x || typeof x !== 'object' || typeof x.name !== 'string' || !x.name.trim()) { errors.push(`${w} 要寫 { "at": "#N", "name": "小節名" }，現在是 ${JSON.stringify(x)}`); return; }
      const t = parseTime(x.at);
      if (t.error || t.kind !== 'cue' || t.end || t.off || t.kw) { errors.push(`${w}.at：只寫 "#N"（這個小節的第一句），現在是 ${JSON.stringify(x.at)}`); return; }
      const c = cueByN(cues, t.n);
      if (!c) { errors.push(`${w}.at：字幕沒有第 ${t.n} 句`); return; }
      const name = x.name.trim(), len = textWidth(name);
      if (len > SECTION.name) warnings.push(`${w}.name「${name}」${len} 字，超過 ${SECTION.name} 字 → 縮短（角標字太多會蓋到畫面；例「STEP 1｜設定資料夾」）`);
      if (sections.length && c.start <= sections[sections.length - 1].at + 1e-6) { errors.push(`${w}.at：#${t.n} 不在前一個小節之後 → sections 照時間先後寫，一個句號只放一個小節`); return; }
      sections.push({ i, n: t.n, at: r3(c.start), name });
    });
  }
  return sections;
}

// resolvePlan 的一節（034）：上推。前後都是全畫面（換卡不換景）、後一段是小節（sections）的開頭 → 改成上推：
// 新的一頁連底色從下緣推上來、把前一頁頂出去（main.mjs）。同一小節裡照舊換卡不換景；不新增 plan.json 欄位
function pushSeams({ timed, sections }) {
  if (!sections.length) return;
  const byId = new Map(timed.map((x) => [x.id, x]));
  for (const a of timed) {
    const b = a.txOut === 'swap' ? byId.get(a.seamTo) : null;
    if (!b || b.txIn !== 'swap' || !sections.some((s) => Math.abs(s.at - b.start) <= PUSH_NEAR)) continue;
    a.txOut = 'push'; b.txIn = 'push';
  }
}

// resolvePlan 的一節（036）：穿窗。後一段寫 "enter": "dive"、接縫是全畫面接全畫面（換卡不換景或上推）→ 前一段最後聚焦的元素變成一扇窗、長成後一段（main.mjs）。
// 一集最多 DIVE_MAX 次、相鄰兩個接縫不都穿窗、直式不做（舞台縮放的座標對不上），不合的 ⚠ 照舊
const DIVE_MAX = 3;
function diveSeams({ timed, warnings, portrait }) {
  let n = 0;
  for (const b of timed) {
    if (b.seg?.enter !== 'dive') continue;
    const a = timed.find((x) => x.seamTo === b.id);
    const w = (m) => warnings.push(`${b.where} enter "dive"：${m}`);
    if (portrait) { w('直式不做穿窗，照舊換卡 → 刪掉 enter'); continue; }
    if (!a || !['swap', 'push'].includes(a.txOut) || !['swap', 'push'].includes(b.txIn)) { w('前一段要是全畫面、而且直接接上這一段（沒有講者、中間沒有空檔），這裡不是，照舊 → 刪掉 enter，或把前一段的 to 接到這一段的 from'); continue; }
    if (a.txIn === 'dive') { w(`${a.id} 已經是穿窗進來的，相鄰兩個接縫不都穿窗，照舊 → 刪掉其中一個的 enter`); continue; }
    if (++n > DIVE_MAX) { w(`一集最多穿窗 ${DIVE_MAX} 次，這是第 ${n} 次，照舊 → 只留最重要的 ${DIVE_MAX} 個`); continue; }
    a.txOut = 'dive'; b.txIn = 'dive';
  }
}

// resolvePlan 的一節：小節角標在每一段的框（回傳 secBadgeFor(it) → { box, side, names } 或 null；錄影段、全寬段的位置算一次就記住）
function sectionBadgeBox({ badgeOn, sections, portrait, timed, BAD, screenFrame }) {
  // 小節角標在橫式錄影段也露出（右上）：錄影段的步驟標籤、說明卡、箭頭要避開，紅框被蓋到要 ⚠。框寬照這段期間會出現的小節名（最寬那個）
  const secBadgeFor = (it) => {
    if (!badgeOn || !sections.length || portrait || it.seg?.badge === false) return null;
    const heads = timed.filter((x) => (x.key === 'chapter' || x.key === 'chapter-tag') && x.start <= it.start + 1e-6).sort((p, q) => p.start - q.start);
    const ch = heads[heads.length - 1];
    if (!ch) return null;
    const chName = String((ch.key === 'chapter' ? ch.seg.slots?.title : ch.seg.slots?.name) ?? '');
    const inCh = sections.filter((x) => x.at >= ch.start - 1e-6);
    const cur = [...inCh].reverse().find((x) => x.at <= it.start + 1e-6);
    const names = [cur ? cur.name : chName, ...inCh.filter((x) => x.at > it.start + 1e-6 && x.at < it.end - 1e-6).map((x) => x.name)];
    const w = Math.max(...names.map((n) => textPx(n))) + SECTION.extra;
    // 錄影段：角標移到錄影旁的空白處或錄影畫面的右上角（media.mjs mediaCorner；main.mjs 照 badges[].spots 做）
    const spot = secSpot(it, w);
    const [x1, y0] = spot ? [spot.right, spot.top] : [BAD.rect[2], BAD.rect[1]];
    return { box: [x1 - w, y0, x1, y0 + SECTION.h], side: 'right', names };
  };
  // 全寬段（沒有講者）的角標放在和錄影段同一個位置：錄影和動畫接來接去，角標才不用滑來滑去。
  // 位置照這支片最長的橫向錄影算；沒有錄影照 16:9（縮到 87%：1671×940、右緣 1796）
  let frameCache = null;
  const frameInfo = () => {
    if (frameCache) return frameCache;
    const tally = new Map();
    for (const x of timed) {
      const i = x.type === 'media' && x.media?.fit !== 'cover' ? x.media?.info : null;
      if (!i?.width || i.width / i.height < 1.2 || x.seg?.side) continue;
      const k = `${i.width}x${i.height}${i.content ? `@${i.content.join(',')}` : ''}`;   // 073 錄影自帶黑邊：照黑邊裡的畫面算
      tally.set(k, { width: i.width, height: i.height, ...(i.content ? { content: i.content } : {}), d: (tally.get(k)?.d || 0) + x.end - x.start });
    }
    return (frameCache = [...tally.values()].sort((p, q) => q.d - p.d)[0] || { width: LS.W, height: LS.H });
  };
  // 橫式的小節角標位置；跟畫布右上一樣就不用移
  function secSpot(it, w) {
    if (portrait) return null;
    const opt = { w, h: SECTION.h, dflt: [BAD.rect[2], BAD.rect[1]] };
    // 061 錄影畫面框：錄影段、全寬段的角標都貼框的右上角（tape 有自己的版面，照舊）
    const fr = screenFrame && !(it.type === 'media' && it.enterFx === 'tape') ? { frame: screenFrame } : {};
    let c = null;
    if (it.wide) c = mediaCorner(frameInfo(), 'contain', { ...opt, ...fr });
    else if (it.type === 'media' && it.media?.info?.width && !it.seg?.side) c = mediaCorner(it.media.info, it.media.fit, { ...opt, ...fr });   // 右側步驟清單：錄影靠左，角標留在畫布右上（清單卡頂 ≥ 160）
    return c && !(c.right === BAD.rect[2] && c.top === BAD.rect[1]) ? c : null;
  }
  return secBadgeFor;
}

// resolvePlan 的一節：章節轉場（沒有副標 ⚠；回傳 chapters：給 chtag 的章號與章名）
function chapterHeads({ timed }) {
  // 章節轉場沒有副標：只剩章號和章名（「結語」兩個字），畫面很空（本集地圖版不放副標，不提醒）
  for (const ch of timed.filter((x) => x.key === 'chapter' && !x.mapCtx && !String(x.seg.slots?.sub ?? '').trim())) {
    ch.warnings.push(`${ch.where} 沒有副標（slots.sub）：只有章號和章名，畫面很空 → 補一句 ≤ 12 字、講這一章要做什麼（講稿 ## 章名冒號後面那句可以直接用）`);
  }
  // --- 章節（給 chtag）---
  const chapters = timed.filter((x) => x.key === 'chapter').map((x) => ({ start: x.start, num: String(x.seg.slots?.num ?? ''), name: String(x.seg.slots?.title ?? ''), sub: String(x.seg.slots?.sub ?? '') }));
  return chapters;
}

// resolvePlan 的一節：每一段的內容（情境套 slots、錄影的標註與運鏡、情境動畫綁句與動畫分鏡）；✖／⚠ 推進各段
function segmentContent({ timed, cues, icons, consts, chapters, badgeOn, tm, C, secBadgeFor, waitLead, outDir, lib, screenFrame, screenBg, sections }) {
  // --- 內容 ---
  const steps = newStepState();   // media 的 STEP 編號跨段接續（依起點順序）
  // 換小節（右上角標換字）就從 1 重數：不然片子後半段會出現「35 手機下載 App」，和角標的 STEP 3 對不上（作者：左右兩邊都有步驟會混亂）
  let stepSec;
  for (const it of timed) {
    // 字卡動態太短（⚠，不擋：舊的 plan 不會因此不能 build；--autofix 看到多出一則提醒就不會把 from 往後挪成這樣）
    if (it.type === 'fx' && it.fxDef && it.D < FX_MIN - 1e-6) it.warnings.push(`${it.where} 段長 ${it.D}s，字卡動態至少 ${FX_MIN}s（只會閃一下，字來不及看）→ to 往後延到至少 ${fmt(it.start + FX_MIN)}；是 from 為了對到卡上的字才往後挪的，就把卡上的字換成這段前半句講到的詞`);
    if (it.type === 'scene') {
      const sc = it.scene;
      if (sc.duration?.min && sc.bindsSrt !== false && it.D < sc.duration.min - 1e-6) it.errors.push(`${it.where} 段長 ${it.D}s，「${sc.zh}」至少 ${sc.duration.min}s → to 往後延到至少 ${fmt(it.start + sc.duration.min)}（${r3(it.start + sc.duration.min)}s）或換情境`);
      const r = resolveScene({ scene: sc, seg: it.seg, cues, icons, consts, t0: it.start, D: it.chInfo?.placement === 'shortened' ? sc.duration.fixed : it.D, where: it.where });
      if (it.chInfo?.placement === 'shortened') r.ctx.chapterTimeScale = it.chInfo.duration / (sc.duration?.fixed ?? 2.5);
      if (it.mapCtx) Object.assign(r.ctx, it.mapCtx);   // 036 本集地圖：各站、路線、鏡頭
      it.resolved = r;
      it.errors.push(...r.errors);
      it.warnings.push(...r.warnings);
      it.chapter = [...chapters].reverse().find((c) => c.start <= it.start + 1e-6) || null;
      if (it.seg.chtag && badgeOn) it.warnings.push(`${it.where} chtag：不用寫，角標現在自動常駐 → 刪掉 "chtag": true（要舊的附件角標，plan.json 第一層寫 "chapterBadge": false）`);
      else if (it.seg.chtag && !it.chapter) it.errors.push(`${it.where} chtag：前面沒有章節轉場（chapter），角標不知道要寫哪一章 → 在這段前面加 01 章節轉場，或刪掉 "chtag": true`);
    } else if (it.type === 'media') {
      const sec = [...(sections || [])].reverse().find((x) => x.at <= it.start + 1e-6) || null;
      if (sec !== stepSec) { stepSec = sec; steps.n = 0; steps.byText.clear(); steps.last = null; }
      const pipAt = (t) => it.pipPieces.some((p) => t >= p.s - 1e-6 && t < p.e);
      // 096：上一段（動畫、字卡）的退場和這段重疊到幾秒（錄影接錄影不算：前一支不會蓋住紅框）
      const before = timed.find((x) => x.seamTo === it.id && x.type !== 'media' && x.end - it.start >= 0.1 - 1e-6);
      it.mediaReport = validateMedia(it, { cues, tm, pipAt, icons, steps, canvas: C, badge: secBadgeFor(it), frame: screenFrame, screenBg, seamIn: before ? { id: before.id, end: before.end } : null, xout: timed.find((x) => x.xfade && it.seamTo === x.id)?.start ?? null, waitLead: it.seg.sfxExtra === false ? WAIT.lead : waitLead, err: (m) => it.errors.push(`${it.where} ${m}`), warn: (m) => it.warnings.push(`${it.where} ${m}`) });
    } else if (it.type === 'custom') {
      // 情境動畫綁句：x-*.html 裡的 P.at('#N…') 預先算成完成影片秒數（specs/contracts/cues.md §3）
      it.cueRefs = {};
      for (const ref of it.refList || []) {
        const t = parseTime(ref);
        const head = `${it.where} ${it.file} 的 P.at('${ref}')`;
        if (t.error || t.kind !== 'cue') { it.errors.push(`${head}：只能寫句號（#N、#Ne、#N±秒、#N@詞）→ 秒數直接寫數字 P.in(sel, 3.2)，要綁句就寫 P.at('#18')`); continue; }
        const c = cueSeconds(t, cues);
        if (c.error && it.sample) continue;   // 範例原文：句號是範例的，這集沒有就不算
        if (c.error) {
          const inSeg = cues.filter((x) => x.start >= it.start - 1e-6 && x.start < it.end - 1e-6);
          it.errors.push(`${head}：${c.error}${inSeg.length ? ` → 改成這段範圍內的句號（#${inSeg[0].n}–#${inSeg[inSeg.length - 1].n}）` : ' → 改成這段範圍內的句號'}`);
          continue;
        }
        it.cueRefs[ref] = r3(c.sec);
        if (!it.sample && (c.sec < it.start - 0.05 || c.sec > it.end + 0.05)) it.warnings.push(`${it.where} P.at('${ref}') 在 ${fmt(c.sec)}，不在這段 ${fmt(it.start)}–${fmt(it.end)} 裡 → 改綁這段裡的句子，或把 plan.json 這段的 to 延長`);
      }
      // 這段拍點正本的「#### 動畫分鏡 <段 id>」排不排得下：拍序照講解、範例檔頭【D 下限】（停點 ③ 前就抓，不用等動畫做完）。
      // 032 B6：只讀正本——build 的 attachBeats 已照 owner 設好 __sheet（模板段＝slots 產生的、手寫段＝work/designs/<段>.md），不讀 storyboard.md 的副本
      const sheet = it.seg?.__sheet ? parseBeatSheets(it.seg.__sheet).get(it.seg.id) ?? null : null;
      if (sheet) {
        let tplRules = [], endExtra = 0;
        try {
          const html = fs.readFileSync(path.join(outDir, it.file), 'utf8'), tpl = templateFor(html, lib.customDir);
          if (tpl) tplRules = floorRules(tpl.html);
          // 沒有「總結那一句」：回均衡排在最後一拍之後（kit 最多提早到 1 秒後），段尾要多留這 1 秒，不然最後一幕停不夠
          if (tplRules.some((r) => r.lhs === 'D' && r.rhs === 'ALL') && !atConsts(html).ALL) endExtra = 1;
        } catch { /* 檔還沒複製：只比拍序 */ }
        for (const f of sheetPlanFindings({ item: it, sheet, cues, tplRules, endExtra })) it.warnings.push(`${it.where} 動畫分鏡：${f.msg} → ${f.fix}`);
      }
    }
  }
}

// resolvePlan 的一節：素材帳本（⚠ 推進那一段）
function mediaLedger({ timed }) {
  // --- 素材帳本：同一段素材放了兩次 ---
  for (const o of mediaOverlaps(timed)) {
    const name = path.basename(o.src), nf = (v) => String(Math.round(v * 10) / 10);
    o.it.warnings.push(o.from == null
      ? `${o.it.where} 和 ${o.other.id} 用同一張 ${name}（觀眾會看到同一張圖兩次）→ 故意的就留著，不然換一張`
      : `${o.it.where} 和 ${o.other.id} 重疊 ${name} ${nf(o.from)}–${nf(o.to)}s（同一段畫面放了兩次）→ 故意重播就留著，不然換一段素材或改 in`);
  }
}

// resolvePlan 的一節：每一段的主音效、附加音效、等待卡的秒針與滴、這段的音量（寫在各段的 sfx／sfxExtra）
function segmentSfx({ timed, sfxConf, sfxDir, cues, videoDur, tm }) {
  // --- 音效 ---
  const frame = 1 / FPS;
  const r2 = (x) => Math.round(x * 100) / 100;
  for (const it of timed) {
    it.sfxExtra = [];
    const seg = it.seg;
    let main = null, extra = [];
    // "+秒"（段內秒數）或 "#N…"（綁字幕）→ 完成影片秒數；不在這段裡 ✖
    const evOf = (v, what) => {
      const t = parseTime(v);
      let ev = null;
      if (t.error) it.errors.push(`${it.where} ${what}：${t.error}`);
      else if (t.kind === 'abs') it.errors.push(`${it.where} ${what}：不能寫絕對秒數「${t.raw ?? v}」→ 改成 "+3.2"（本段起點後幾秒）或 "#N"（綁字幕句）`);
      else if (t.kind === 'rel') ev = it.start + t.off;
      else { const c = cueSeconds(t, cues); if (c.error) it.errors.push(`${it.where} ${what}：${c.error}`); else ev = c.sec; }
      if (ev == null) return null;
      if (ev < it.start - 1e-6 || ev > it.end + 1e-6) { it.errors.push(`${it.where} ${what}（${fmt(ev)}）不在這段 ${fmt(it.start)}–${fmt(it.end)} 裡 → 改成這段範圍內的句號或 +秒數`); return null; }
      return ev;
    };
    const obj = seg.sfx !== null && typeof seg.sfx === 'object';
    // 自備角色（checkin、question、wow）這台機器沒放：改用它的 fallback（null＝不出聲）
    const act = (n) => (typeof n === 'string' && !sfxConf[n] && n in LOCAL_ROLES ? sfxActual(n, sfxConf) : n);
    const segName = act(obj ? seg.sfx.name : seg.sfx);
    if (it.type === 'scene') {
      // 字卡：主音效照情境的拍點；寫成 { name, at } 就放在那一刻（踩坑句、結果句），附加音效照舊
      const c = sceneSfxCues({ scene: it.scene, resolved: it.resolved, D: it.D, tone: it.resolved?.tone ?? null, override: obj ? undefined : segName, extraOn: seg.sfxExtra !== false, sfxConf });
      it.errors.push(...c.errors.map((m) => `${it.where} ${m}`));
      main = c.main; extra = c.extra;
      if (it.resolved?.ctx.chapterTimeScale < 1) {
        const scale = it.resolved.ctx.chapterTimeScale;
        if (main) main = { ...main, rel: r3(main.rel * scale) };
        extra = extra.map((s) => ({ ...s, rel: r3(s.rel * scale) }));
      }
      if (obj && segName && sfxConf[segName]) { const ev = evOf(seg.sfx.at, 'sfx.at'); main = ev != null ? { name: segName, rel: r3(ev - it.start) } : null; }
      else if (obj && segName === null) main = null;
    } else {
      const def = it.fxDef?.sfx;
      const name = seg.sfx === undefined ? (def?.sound ?? null) : segName;
      if (name && !sfxConf[name] && seg.sfx === undefined) it.errors.push(`${it.where} 音效 fx ${it.seg.fx}：sfx.json 沒有「${name}」`);
      if (name && sfxConf[name]) {
        // { name, at }：主音效放在那一刻（錄影段的踩坑句、結果句）；沒寫 at 的照舊放段起點
        const ev = obj ? evOf(seg.sfx.at, 'sfx.at') : null;
        if (!obj || ev != null) main = { name, rel: obj ? r3(ev - it.start) : it.type === 'fx' ? (def?.at ?? 0) : 0 };
      }
      // clicks：看得到游標按下的地方，一下一顆 click（附加音效；"+秒" 是段內秒數、"#N…" 綁字幕）
      if (Array.isArray(seg.clicks) && seg.sfxExtra !== false) {
        seg.clicks.forEach((v, n) => {
          const ev = evOf(v, `clicks[${n}]`);
          if (ev != null && sfxConf.click) extra.push({ name: 'click', rel: r3(ev - it.start), vol: 1 });
        });
      }
      // 情境動畫的 P.sfx('名', '#N…', off)（motion.md §5）：附加音效，時間＝ref 的完成影片秒數＋off；sfxExtra: false 整段關掉、sfxVolume 一起調；
      // 不受主音效 3 秒規則（作者排好的拍點），但算進每集上限與每分鐘密度（additive 的 click 除外）
      if (it.type === 'custom' && seg.sfxExtra !== false) {
        for (const b of it.sfxBeats || []) {
          const head = `${it.where} ${it.file} 的 P.sfx('${b.name}', '${b.ref}')`;
          if (LOCAL_ROLES[b.name]?.auto) { it.errors.push(`${head}：${AUTO_SFX_MSG(b.name)}`); continue; }
          const bn = act(b.name);
          if (bn === null) continue;   // 自備角色沒放、也沒有替代的：不出聲
          if (!sfxConf[bn] || sfxConf[bn].kind === 'bgm') { it.errors.push(`${head}：kit/sfx.json 沒有「${b.name}」這顆音效 → 改成 ${sfxNames(sfxConf).join('、')} 其中一個`); continue; }
          const at = it.cueRefs?.[b.ref];
          if (at == null) continue;   // ref 寫錯：上面的綁句檢查已經 ✖
          const ev = r3(at + b.off);
          if (ev < it.start - 0.05 || ev > it.end + 0.05) { if (!it.sample) it.warnings.push(`${head}${b.off ? ` +${b.off}` : ''} 在 ${fmt(ev)}，不在這段 ${fmt(it.start)}–${fmt(it.end)} 裡，已拿掉 → 改綁這段裡的句子`); continue; }
          // 同一下點擊，段上的 clicks 和動畫檔的 P.sfx('click') 都寫了（舊的 plan.json）：只留一顆
          if (sfxConf[bn].additive && extra.some((c) => c.name === bn && Math.abs(c.rel - (ev - it.start)) < 0.1)) continue;
          extra.push({ name: bn, rel: r3(ev - it.start), vol: 1, beat: true, decl: b.name });
        }
      }
    }
    if (sfxDir) {
      for (const n of new Set([main?.name, ...extra.map((c) => c.name)].filter(Boolean))) {
        if (!sfxConf[n]?.local && !fs.existsSync(path.join(sfxDir, `${n}.wav`))) it.errors.push(`${it.where} 音效檔 shared/sfx/${n}.wav 不存在 → shared/sfx/ 要有完整的 ${Object.keys(sfxConf).length} 個檔（kit/sfx.json 列的每一顆；見 shared/template/USAGE-reference.md R5.2）`);
      }
    }
    // 065 每一顆的 id（剪輯台拖過、裁過的記在 edit.sfxAdjust，照它對）：主音效＝段 id；附加的＝「段:名稱」，同名第二顆起「段:名稱:N」
    //   （動畫的 P.sfx 用動畫檔裡寫的名稱，自備角色換成替代音效也不變）。it.sfxKeys＝這段產生過的全部 id（後面被規則拿掉的也算）
    const seen = {};
    const keyOf = (n) => { seen[n] = (seen[n] || 0) + 1; return seen[n] > 1 ? `${it.id}:${n}:${seen[n]}` : `${it.id}:${n}`; };
    const mk = (c, vol, key) => {
      const conf = sfxConf[c.name];
      const event = it.start + c.rel;
      return { name: c.name, at: r3(Math.max(tm.lead, event - (conf.peak || 0) + frame)), volume: vol, event: r3(event), ...(c.beat ? { beat: true } : {}), key };
    };
    if (main) {
      const cue = mk(main, sfxConf[main.name].volume ?? 0.5, it.id);
      if (cue.at >= videoDur) it.warnings.push(`${it.where} 音效 ${cue.name} 在 ${cue.at}s，超過影片長度，已拿掉`);
      else it.sfx = cue;
    }
    it.sfxExtra = extra.map((c) => mk(c, r2((sfxConf[c.name].volume ?? 0.5) * c.vol), keyOf(c.decl ?? c.name))).filter((c) => c.at < videoDur);
    // 等待卡（lib/media.mjs 的 WAIT：沒人講話的 ×5 以上快轉）：秒針從卡片出現響到計時圈跑完（結束前 0.2 秒），那一刻接一顆 ding＝結果出現
    // （作者的剪映定剪 10 次有 10 次這樣配，specs/031）。秒針要使用者自備了 tick 才有；ding 是內建的，一定有
    if (it.type === 'media' && seg.sfxExtra !== false) {
      for (const w of it.media?.waits || []) {
        const end = r3(Math.min(w.end, videoDur)), tc = sfxConf.tick, dc = sfxConf.ding;
        if (!(end - w.a > 0.3)) continue;
        if (tc) it.sfxExtra.push({ name: 'tick', at: w.a, dur: r3(end - w.a), from: r3(Math.max(0, (tc.peak || 0) - 0.05)), volume: tc.volume ?? 1, event: w.a, wait: true, key: keyOf('tick') });
        if (dc && dc.kind !== 'bgm' && end < videoDur) it.sfxExtra.push({ name: 'ding', at: r3(Math.max(0, end - (dc.peak || 0) + frame)), volume: dc.volume ?? 0.5, event: end, wait: true, key: keyOf('ding') });
      }
    }
    it.sfxKeys = [...(main ? [it.id] : []), ...Object.entries(seen).flatMap(([n, k]) => Array.from({ length: k }, (_, j) => (j ? `${it.id}:${n}:${j + 1}` : `${it.id}:${n}`)))];
    // 這段的音效音量（sfxVolume，dB）：主音效＋附加音效一起調
    if (typeof seg.sfxVolume === 'number' && Number.isFinite(seg.sfxVolume) && seg.sfxVolume !== 0) {
      const g = dB(seg.sfxVolume);
      for (const c of [it.sfx, ...it.sfxExtra]) if (c) c.volume = r3(Math.min(3.98, c.volume * g));
    }
  }
}

// resolvePlan 的一節：作者在剪輯台自己加的音效（edit.sfx，050）：at 是 rough.mp4 的秒數，那一刻聽到（峰值對齊，和其他音效同一條公式）。
// 3 秒規則、每分鐘上限、每集上限、音效比例都不管它（那些管的是工具配的）；吃 edit.volume.sfx 和整支的淡入淡出。
// 回傳 { cues: [{ i（edit.sfx 的第幾個）, name, at, event, volume }]（完成影片秒數）, total, silent: [不出聲的原因…] }
function userSfx({ edit, sfxConf, sfxDir, tm, videoDur, errors, warnings, sfxLen }) {
  const list = edit.sfx || [], cues = [];
  const quiet = { cut: 0, late: 0, none: 0 };   // 落在剪掉的範圍裡、排到片尾之後、自備角色這台機器沒放也沒有替代
  const env = (t) => Math.max(0, Math.min(1, edit.fadeIn > 0 ? (t - tm.lead) / edit.fadeIn : 1, edit.fadeOut > 0 ? (videoDur - t) / edit.fadeOut : 1));
  list.forEach((s, i) => {
    const where = `edit.sfx[${i}]（rough ${fmt(s.at)} 的 ${s.sound}）`;
    if (!sfxOk(s.sound, sfxConf) || sfxConf[s.sound]?.kind === 'bgm') { errors.push(`${where}：這台機器沒有「${s.sound}」這顆音效（可用：${sfxNames(sfxConf).join('、')}）→ 在剪輯台對它按右鍵換一顆或移除（這是使用者在剪輯台加的，不要自己改名稱）`); return; }
    const name = sfxConf[s.sound] ? s.sound : sfxActual(s.sound, sfxConf);   // 自備角色這台機器沒放：改用它的替代（null＝不出聲）
    if (!name) { quiet.none++; return; }
    const conf = sfxConf[name];
    if (sfxDir && !conf.local && !fs.existsSync(path.join(sfxDir, `${name}.wav`))) { errors.push(`${where}：音效檔 shared/sfx/${name}.wav 不存在 → shared/sfx/ 要有完整的 ${Object.keys(sfxConf).length} 個檔（kit/sfx.json 列的每一顆；見 shared/template/USAGE-reference.md R5.2）`); return; }
    if (tm.cuts.some(([a, b]) => s.at >= a - 1e-6 && s.at < b - 1e-6)) { quiet.cut++; return; }
    const event = tm.identity ? s.at : tm.map(s.at);
    const at = r3(Math.max(tm.lead, event - (conf.peak || 0) + 1 / FPS));
    if (at >= videoDur) { quiet.late++; return; }
    const c = { i, name, at, event: r3(event), volume: r3(Math.min(3.98, (conf.volume ?? 0.5) * dB(s.db ?? 0) * dB(edit.volume.sfx) * env(at))) };
    // 065 裁前後：檔案照舊對齊（峰值在 at），只是前段、後段不播
    if (s.trimIn > 0 || s.trimOut > 0) {
      const t = trimCue(c, s.trimIn || 0, s.trimOut || 0, sfxLen(name));
      if (t) warnings.push(`${where}：${t} → 在剪輯台把這顆的兩端拉開一點`);
    }
    cues.push(c);
  });
  const silent = [quiet.cut && `${quiet.cut} 顆落在剪掉的範圍裡`, quiet.late && `${quiet.late} 顆排到片尾之後`, quiet.none && `${quiet.none} 顆是這台機器沒放的自備音效`].filter(Boolean);
  return { cues, total: list.length, silent };
}

// 065 裁一顆音效的前段／後段（c 就地改）：c.at 變成開始響的時間、c.from＝從檔案第幾秒播、c.dur＝播幾秒，裁過的那一端淡入／淡出 SFX_TRIM_FADE 秒；
//   c.fileAt＝檔案原本的起點（峰值、疊在一起照它算）；裁過的不輪替變體（變體長度不一樣，裁的是本尊）。
//   len＝裁之前能播幾秒（等待卡的秒針本來就只播一段＝那一段）；讀不到長度時後段裁不了。回傳沒做的原因（做了＝null）
function trimCue(c, ti, to, len) {
  if (len != null && len - ti - to < SFX_MIN_LEN - 1e-9) return `裁完只剩 ${r3(Math.max(0, len - ti - to))} 秒（${c.name} 長 ${len} 秒），不到 ${SFX_MIN_LEN} 秒，已略過裁剪`;
  if (len == null && to > 0) return `量不到 ${c.name} 有多長，裁後段略過`;
  c.fileAt = c.at;
  c.at = r3(c.at + ti);
  if (ti > 0) { c.from = r3((c.from || 0) + ti); c.fadeIn = SFX_TRIM_FADE; }
  if (len != null) c.dur = r3(len - ti - to);
  if (to > 0) c.fadeOut = SFX_TRIM_FADE;
  c.trimmed = true;
  return null;
}

// resolvePlan 的一節（065）：剪輯台拖過、裁過的 AI 音效（edit.sfxAdjust，照 c.key 對；段落的主音效、附加音效、動畫拍點、等待卡、情緒點都算）。
//   每一顆先記 base（沒拖之前檔案的起點，完成影片秒數）、len（裁之前能播幾秒），剪輯台照它畫方塊。
//   shift＝rough.mp4 秒數的位移（有剪段時照 rough 時間軸換算，落在剪掉的範圍裡會收到接點上）。
//   擋下來的（⚠ 並略過那一項）：段落的音效拖出那一段（剪映素材每段一支，拖出去那支就沒有這顆）、情緒點拖出影片、裁完不到 SFX_MIN_LEN 秒、
//   對不到任何一顆（AI 改過那段的音效或動畫）。被 3 秒規則、每分鐘上限拿掉的那一顆不出聲，覆寫留著不報
function applySfxAdjust({ edit, items, tm, videoDur, sfxLen, warnings }) {
  const live = new Map(), known = new Set();
  for (const it of items) {
    for (const k of it.sfxKeys || []) known.add(k);
    for (const c of [it.sfx, ...(it.sfxExtra || [])]) {
      if (!c) continue;
      c.base = c.at; c.len = c.dur > 0 ? c.dur : sfxLen(c.name);
      if (c.key) live.set(c.key, { it, c });
    }
  }
  for (const a of edit.sfxAdjust || []) {
    const where = `edit.sfxAdjust 的 ${a.id}`, x = live.get(a.id);
    if (!x) { if (!known.has(a.id)) warnings.push(`${where}：對不到任何一顆音效（那段的音效或動畫改過了？），已略過 → 在剪輯台重新拖，或刪掉這一筆`); continue; }
    const { it, c } = x, mood = it.type === 'mood';
    if (a.shift) {
      const na = r3(Math.max(tm.lead, tm.identity ? c.at + a.shift : tm.map(tm.unmapStart(c.at) + a.shift)));
      const ti = a.trimIn || 0, start = na + ti, cur = c.at + ti;
      const [lo, hi] = mood ? [tm.lead, videoDur] : [Math.min(it.start, cur), Math.max(it.end, cur + 1e-3)];
      if (start < lo - 1e-6 || start >= hi - 1e-6) warnings.push(`${where}：往${a.shift > 0 ? '後' : '前'}移 ${Math.abs(a.shift)} 秒會${mood ? '超出影片' : `跑出 ${it.id}（${fmt(it.start)}–${fmt(it.end)}）`}，已略過位移 → 在剪輯台拖回${mood ? '影片裡' : '這一段裡'}`);
      else { c.event = r3((c.event ?? c.at) + na - c.at); c.at = na; }
    }
    if (a.trimIn > 0 || a.trimOut > 0) {
      const t = trimCue(c, a.trimIn || 0, a.trimOut || 0, c.len);
      if (t) warnings.push(`${where}：${t} → 在剪輯台把兩端拉開一點`);
    }
    c.adjusted = true;
    // 120 使用者在剪輯台刪掉的那一顆：不出聲，記在 sfxOff（剪輯台畫成灰的，按一下就回來）。放在「留哪幾顆」之後，別的音效不會因此補上來
    if (a.off) {
      if (it.sfx === c) it.sfx = null; else it.sfxExtra = it.sfxExtra.filter((y) => y !== c);
      (it.sfxOff ||= []).push(c);
    }
  }
}

// resolvePlan 的一節：情緒點的音效、3 秒規則、每分鐘上限、每集上限、剪輯台音量、輪替、音效政策（回傳 { moodItems, budget }）
function moodsAndSfxBudget({ plan, cues, sfxConf, sfxDir, videoDur, timed, ne, edit, errors, warnings, own, tm, sfxLen }) {
  const frame = 1 / FPS;
  // --- 情緒點（moods，specs/023）：音效照講者的情緒，峰值對齊詞的開口 ---
  const moodRes = moodCues(Array.isArray(plan.moods) && !validateMoods(plan.moods, sfxConf).length ? plan.moods : [], { cues, sfxConf, videoDur, frame });
  errors.push(...moodRes.errors);
  // 065：情緒點的音效 id＝"mood:<第幾個>"（剪輯台拖過、裁過的記在 edit.sfxAdjust）
  const moodItems = moodRes.list.map((x) => ({ id: `mood${x.i + 1}`, where: x.where, type: 'mood', mood: x, sfx: x.sfx && { ...x.sfx, key: `mood:${x.i + 1}` }, sfxKeys: x.sfx ? [`mood:${x.i + 1}`] : [], sfxExtra: [], warnings: [], errors: [], seg: {} }));
  const moodNotes = [];
  // 030：模板的固定配對（章節、重點卡、提醒卡、總結）不再整分鐘讓位給情緒點（作者的定剪：結構型音效全數保留）；
  //   只有和情緒點相距不到 3 秒才讓（下面的 3 秒規則）。sfxYielded＝因為離情緒點太近拿掉的模板預設音效
  let sfxYielded = 0;
  // 反應音效（踩坑 alert、解法 success）不在動畫段裡時，打在那一句的句尾前 0.2 秒：結果講完那一拍才響，不搶話；
  //   在動畫段裡照舊對齊那個詞（畫面上的事件綁在同一個詞）。作者的筆記「反應音效打在句尾」「有動畫的段對畫面事件」
  for (const m of moodItems) {
    const x = m.mood;
    if (!m.sfx || !(x.kind === 'pain' || x.kind === 'win') || !(m.sfx.name === 'alert' || m.sfx.name === 'success') || x.cueEnd == null) continue;
    if (timed.some((it) => it.type === 'custom' && it.start - 0.3 <= x.event && x.event <= it.end)) continue;
    const at = r3(Math.min(videoDur - 0.05, Math.max(m.sfx.at, x.cueEnd - SFX_RULES.tailLead)));
    if (at > m.sfx.at) { m.sfx = { ...m.sfx, at, tail: true }; }
  }
  // 055 k23（054 D4）：情緒點和動畫的 P.sfx 相距不到 3 秒 → 情緒點不出聲（推近照留）。兩邊各自都對、合起來就是兩顆
  //   （短影片4：情緒點 #5@焦慮 的 alert 加上動畫 P.sfx('alert', '#6@每個都要學')，作者：「一個就夠了吧」）。動畫拍點對齊畫面事件，留它
  const beatCues = timed.flatMap((it) => (it.sfxExtra || []).filter((c) => c.beat && !sfxConf[c.name]?.additive).map((c) => ({ it, c })));
  const yielded = [];
  for (const m of moodItems) {
    if (!m.sfx) continue;
    const near = beatCues.filter((b) => Math.abs(b.c.at - m.sfx.at) < SFX_GAP).sort((p, q) => Math.abs(p.c.at - m.sfx.at) - Math.abs(q.c.at - m.sfx.at))[0];
    if (!near) continue;
    yielded.push(`${m.where}→${near.it.id} 的 ${near.c.name}（${fmt(near.c.event)}，相距 ${r3(Math.abs(near.c.at - m.sfx.at))} 秒）`);
    m.sfxDropped = m.sfx; m.sfx = null;
  }
  // 3 秒規則只管主音效；additive（click）疊在別的聲音上，不算。
  // 優先序：段上明寫的 sfx、章節 ＞ 情緒點（金句、反轉 ＞ 痛點、解法 ＞ 落定）＞ 模板預設；同一級留前一個
  const sfxPrio = (x) => (x.type === 'mood' ? 10 + x.mood.rank : x.seg?.sfx != null || x.sfx?.name === 'chapter' ? 100 : 0);
  const kept = [];
  for (const it of [...timed, ...moodItems].filter((x) => x.sfx && !sfxConf[x.sfx.name]?.additive).sort((a, b) => a.sfx.at - b.sfx.at)) {
    const near = kept.filter((k) => it.sfx.at - k.sfx.at < SFX_GAP);
    if (!near.length) { kept.push(it); continue; }
    if (near.every((k) => sfxPrio(k) < sfxPrio(it))) {
      for (const k of near) {
        if (k.type === 'mood') moodNotes.push(`${k.where} 的音效讓給 ${it.where}（相距不到 ${SFX_GAP} 秒，留情緒比較強的）`);
        else if (it.type !== 'mood') k.warnings.push(`${k.where} 音效 ${k.sfx.name}（${k.sfx.at}s）和 ${it.id} 明寫的音效只差 ${r3(it.sfx.at - k.sfx.at)}s（< ${SFX_GAP}s），已拿掉（段上明寫的優先）`);
        else sfxYielded++;
        k.sfxDropped = k.sfx; k.sfx = null; kept.splice(kept.indexOf(k), 1);
      }
      kept.push(it);
      continue;
    }
    const last = near[near.length - 1];
    if (it.type === 'mood') {
      if (last.type === 'mood') moodNotes.push(`${it.where} 的音效讓給 ${last.where}（相距不到 ${SFX_GAP} 秒）`);
      else it.warnings.push(`${it.where} 的音效和 ${last.id} 明寫的音效只差 ${r3(it.sfx.at - last.sfx.at)}s（< ${SFX_GAP}s），已拿掉 → 想留情緒點，就把 ${last.id} 的 sfx 拿掉；不然這個情緒點寫 "sfx": null`);
    } else if (last.type === 'mood') sfxYielded++;
    else it.warnings.push(`${it.where} 音效 ${it.sfx.name}（${it.sfx.at}s）和 ${last.id} 的音效只差 ${r3(it.sfx.at - last.sfx.at)}s（< ${SFX_GAP}s），已拿掉（只保留前一個） → 想留這顆，就在 ${last.id} 寫 "sfx": null`);
    it.sfxDropped = it.sfx; it.sfx = null;
  }
  // 055 k23：同一顆非 additive 音效 3 秒內響兩次（不管來源：段上、模板、動畫 P.sfx、等待卡、情緒點）→ 拿掉後面那顆、⚠。
  //   秒針（tick，有 dur 的連續音）不算；edit.sfx（作者在剪輯台自己加的）不動
  const sounding = () => [...timed, ...moodItems].flatMap((it) => [it.sfx && { it, c: it.sfx }, ...(it.sfxExtra || []).map((c) => ({ it, c }))])
    .filter((x) => x && !sfxConf[x.c.name]?.additive && !(x.c.dur > 0)).sort((a, b) => a.c.at - b.c.at);
  const dropCue = (it, c) => { if (it.sfx === c) { it.sfxDropped = c; it.sfx = null; } else it.sfxExtra = (it.sfxExtra || []).filter((x) => x !== c); };
  const kindOf = (x) => (x.it.type === 'mood' ? '情緒點' : x.c === x.it.sfx ? '段上的音效' : x.c.beat ? '動畫的 P.sfx' : x.c.wait ? '等待卡' : '模板的附加音效');
  const nameOf = (x) => (x.it.type === 'mood' ? x.it.where : x.it.id);
  const fixOf = (x) => (x.it.type === 'mood' ? `在 ${x.it.where.replace(/（.*$/, '')} 寫 "sfx": null` : x.c === x.it.sfx ? `在 ${x.it.id} 寫 "sfx": null` : x.c.beat ? `在 ${x.it.file ?? x.it.id} 拿掉那個 P.sfx` : `在 ${x.it.id} 寫 "sfxExtra": false`);
  const lastSame = new Map();
  for (const x of sounding()) {
    const prev = lastSame.get(x.c.name);
    if (prev && x.c.at - prev.c.at < SFX_GAP) {
      x.it.warnings.push(`${x.it.where} 的 ${x.c.name}（${kindOf(x)}，${fmt(x.c.event ?? x.c.at)}）和 ${nameOf(prev)} 的 ${x.c.name}（${fmt(prev.c.event ?? prev.c.at)}）相距 ${r3(x.c.at - prev.c.at)} 秒（< ${SFX_GAP} 秒），同一顆音效連響兩次，已拿掉後面這顆 → 兩顆都要就把其中一顆換成別的音效；不要這顆就${fixOf(x)}`);
      dropCue(x.it, x.c);
      continue;
    }
    lastSame.set(x.c.name, x);
  }
  // 任一分鐘最多 SFX_RULES.perMinute 顆主音效：工具照優先序留（情緒點照強弱），不用人一段一段寫 "sfx": null
  //   055 k23：密度照實際出聲的算（上面讓位、重複拿掉的不算）；拿掉了誰列在報告（「每分鐘上限拿掉」那一行）
  const beforeThin = [...timed, ...moodItems].flatMap((it) => [it.sfx && { it, c: it.sfx }, ...(it.sfxExtra || []).map((c) => ({ it, c }))]).filter(Boolean);
  const sfxThinned = thinMainSfx([...timed, ...moodItems], sfxConf, undefined, { outDur: videoDur });
  const thinnedList = beforeThin.filter((x) => x.it.sfx !== x.c && !(x.it.sfxExtra || []).includes(x.c));
  for (const m of moodItems) if (m.sfxThinned) moodNotes.push(`${m.where} 的音效被每分鐘 ${SFX_RULES.perMinute} 顆的上限拿掉（那一分鐘有更強的）`);
  // 每集上限（sparkle 6、shine 3、thunder 3）：情緒點超過的，從後面的開始換成替代音效（shine、sparkle → ding；thunder → alert）
  const cnt = {};
  for (const x of [...timed, ...moodItems]) if (x.sfx) cnt[x.sfx.name] = (cnt[x.sfx.name] || 0) + 1;
  for (const m of [...moodItems].filter((x) => x.sfx).sort((a, b) => b.sfx.at - a.sfx.at)) {
    // 自備角色（question、wow、checkin）超過的：換成它的 fallback，沒有就照這個情緒點的類別配
    const n = m.sfx.name, max = sfxConf[n]?.maxPerVideo, to = SFX_SWAP[n] ?? (n in LOCAL_ROLES ? LOCAL_ROLES[n].fallback ?? moodSound(m.mood.kind) : null);
    if (max == null || !(cnt[n] > max) || !to || to === n || !sfxConf[to]) continue;
    cnt[n]--; cnt[to] = (cnt[to] || 0) + 1;
    m.sfx = { ...m.sfx, name: to, at: r3(Math.max(tm.lead, m.sfx.event - (sfxConf[to].peak || 0) + frame)), volume: sfxConf[to].volume ?? 0.5 };
    moodNotes.push(`${m.where} 的 ${n} 超過每集 ${max} 次，換成 ${to}`);
  }
  // 065 剪輯台拖過、裁過的（edit.sfxAdjust）：上面「留哪幾顆」都照原本的位置決定完才套；下面的疊在一起、密度、音效比例照新的位置算
  applySfxAdjust({ edit, items: [...timed, ...moodItems], tm, videoDur, sfxLen, warnings });
  // 055 k24（054 C19）：拿掉之後還有兩顆音效的峰值相距不到 0.4 秒（例：模板的固定配對＋動畫音效）→ ⚠ 疊在一起
  const live = sounding().map((x) => ({ ...x, peak: r3(Math.max(x.c.at, (x.c.fileAt ?? x.c.at) + (sfxConf[x.c.name]?.peak || 0))) })).sort((a, b) => a.peak - b.peak);   // 065 裁過前段的：檔案原本的起點＋峰值（峰值被裁掉＝開始響的那一刻）
  for (let i = 1; i < live.length; i++) {
    const a = live[i - 1], b = live[i];
    if (b.peak - a.peak >= SFX_STACK - 1e-9 || (a.it === b.it && a.c === b.c)) continue;
    b.it.warnings.push(`${b.it.where} 的 ${b.c.name}（${kindOf(b)}，${fmt(b.peak)}）和 ${nameOf(a)} 的 ${a.c.name}（${kindOf(a)}）只差 ${r3(b.peak - a.peak)} 秒，兩顆音效疊在一起 → 留一顆：${fixOf(a) === fixOf(b) ? fixOf(b).replace('那個', '其中一個') : `${fixOf(b)}，或${fixOf(a)}`}`);
  }
  // edit：音效總增益＋整支淡入淡出期間跟著變小（音效很短，用起點那一刻的增益）
  if (ne.active && (edit.volume.sfx !== 0 || edit.fadeIn > 0 || edit.fadeOut > 0)) {
    const g = dB(edit.volume.sfx);
    const env = (t) => Math.max(0, Math.min(1, edit.fadeIn > 0 ? (t - tm.lead) / edit.fadeIn : 1, edit.fadeOut > 0 ? (videoDur - t) / edit.fadeOut : 1));
    const adj = (c) => { if (c) c.volume = r3(Math.min(3.98, c.volume * g * env(c.at))); };
    for (const it of [...timed, ...moodItems]) { adj(it.sfx); (it.sfxExtra || []).forEach(adj); }
  }
  rotateSfx([...timed, ...moodItems].flatMap((it) => [it.sfx, ...(it.sfxExtra || [])]), sfxConf, (f) => !sfxDir || fs.existsSync(path.join(sfxDir, `${f}.wav`)));
  // 音效政策：每集上限、每分鐘密度、和人聲的比例（005 的 sfxBudget；訊息原文 contracts/cli-005.md §3）
  const budgetCues = [...timed, ...moodItems].flatMap((it) => [it.sfx && { id: it.id, name: it.sfx.name, at: it.sfx.at, volume: it.sfx.volume, main: true },
    ...(it.sfxExtra || []).map((c) => ({ id: it.id, name: c.name, at: c.at, volume: c.volume, main: !!c.beat }))].filter(Boolean));
  // 音效稀疏的空檔裡，列出情境動畫與錄影段（這兩種要自己配：動畫寫 P.sfx、錄影寫 sfx；字卡照情境預設）
  const gapNote = (g) => { const ids = timed.filter((x) => (x.type === 'custom' || x.type === 'media') && x.start < g.to && x.end > g.from).map((x) => x.id); return ids.length > 8 ? `${ids.slice(0, 8).join('、')}…等 ${ids.length} 段` : ids.join('、'); };
  const budget = sfxBudget(budgetCues, sfxConf, { voiceDb: edit.volume?.voice ?? 0, outDur: videoDur, fmt, gapNote, thinned: sfxThinned, moods: Array.isArray(plan.moods), own: own.cues.map((c) => c.event) });
  if (thinnedList.length) {
    const ls = thinnedList.map((x) => `${x.it.type === 'mood' ? x.it.where : x.it.id} 的 ${x.c.name} ${fmt(x.c.event ?? x.c.at)}${x.c.beat ? '（動畫拍點）' : ''}`);
    budget.lines.push(`音效上限拿掉的：${ls.slice(0, 8).join('、')}${ls.length > 8 ? `…等 ${ls.length} 顆` : ''} → 想留哪一顆，就把同一分鐘別段的音效拿掉（段上寫 "sfx": null）；動畫拍點不要就在那段寫 "sfxExtra": false，結果才不會每次 build 不一樣`);
  }
  if (yielded.length) budget.lines.push(`情緒點讓給動畫音效：${yielded.slice(0, 4).join('；')}${yielded.length > 4 ? `…等 ${yielded.length} 個` : ''}（和動畫的 P.sfx 相距不到 ${SFX_GAP} 秒只出一顆；推近照留）`);
  if (own.total) budget.lines.push(`自己加的音效：${own.cues.length} 顆（使用者在剪輯台加的 edit.sfx；不算進上面的次數、密度，也不受 ${SFX_GAP} 秒間隔限制${own.silent.length ? `；另外 ${own.silent.join('、')}，不出聲` : ''}）`);
  if (Array.isArray(plan.moods)) {
    const withSfx = moodItems.filter((m) => m.sfx).length;
    budget.lines.push(`情緒點：${moodItems.length} 個（音效 ${withSfx} 顆${moodItems.length - withSfx ? `、不出聲 ${moodItems.length - withSfx} 個` : ''}；模板預設音效讓位 ${sfxYielded} 顆）${moodNotes.length ? `；${moodNotes.slice(0, 4).join('；')}${moodNotes.length > 4 ? `…等 ${moodNotes.length} 則` : ''}` : ''}`);
  }
  warnings.push(...budget.warnings.map((w) => w.replace(/^[⚠✖]\s*/, '')));
  return { moodItems, budget };
}

// resolvePlan 的一節（055 k15，054 C18）：連續 3 張以上的圖片快切（每張 ≤ 2.5 秒），第二張起不是疊化 → ⚠（build.mjs --autofix 自動拿掉 enter）。
//   作者：「這連續五個圖片的切換，應該要有轉場動畫，否則太生硬」（短影片1 r4）。只看整張幕這一層（疊在上面的透明字卡不打斷）。
//   108：原本第二張起寫甩鏡；作者看 ppa-01-1 說「不要用現在滑入的，用轉場銜接比較好，不然眼睛不舒服」「一律使用疊化」→ 不寫 enter（前後兩張疊化 0.47 秒），橫式直式都一樣
function imageBursts({ timed }) {
  const layer = timed.filter((x) => x.opaque && x.start != null && x.end != null);
  const isShot = (x) => x.type === 'media' && x.media?.kind === 'image' && (x.planEnd ?? x.end) - x.start <= BURST_MAX + 1e-6;
  for (let i = 0; i < layer.length;) {
    let j = i;
    while (isShot(layer[j] ?? {}) && j + 1 < layer.length && isShot(layer[j + 1]) && layer[j + 1].start <= layer[j].end + BURST_JOIN) j++;
    const run = isShot(layer[i]) ? layer.slice(i, j + 1) : [];
    if (run.length >= BURST_RUN) {
      run.slice(1).forEach((x, k) => {
        const e = x.seg.enter;
        if (BURST_OK.includes(e)) return;
        x.warnings.push(`${x.where} 是連續 ${run.length} 張快切圖片的第 ${k + 2} 張（每張 ≤ ${BURST_MAX} 秒），進場寫 "${e}"，${e === 'cut' ? '換圖太生硬' : '一張張動進來眼睛不舒服'} → 拿掉 enter（前後兩張自動疊化；build.mjs --autofix 會自動拿掉）`);
      });
    }
    i = Math.max(j, i) + 1;
  }
}

// resolvePlan 的一節（055 k27）：剪輯台剪掉一段（edit.cuts）之後，剪點旁邊剩下的毛病 → ⚠（--check、build 都印）
//   (a) 某則字幕被剪到只剩不到 0.6 秒（和 qc.mjs F8 同一個判斷；本來就短的由 captionWarnings 報）
//   (b) 剪點兩邊還留著超過 0.2 秒的停頓（中間最多隔 0.3 秒剪剩的殘字）：人聲能量量到的停頓（cues.pauses），沒有就用詞級逐字稿的空檔
function cutSeams({ tm, roughCues, cues, warnings }) {
  if (!tm || tm.identity) return;
  const roughEnd = tm.keep?.length ? tm.keep[tm.keep.length - 1][1] : Infinity;
  const r2 = (x) => (Math.round(x * 100) / 100).toFixed(2);
  const cutOf = (a, b) => tm.cuts.find(([x, y]) => x < b - 1e-6 && y > a + 1e-6);
  const cw = (c) => `[${c[0]}, ${c[1]}]`;
  cues.forEach((c, i) => {
    const r = roughCues[i];
    if (!r || !(c.end - c.start > 1e-3) || !isShortCaption(c) || isShortCaption(r)) return;
    const k = cutOf(r.start, r.end);
    if (!k) return;
    warnings.push(`字幕 #${c.n}「${String(c.text).slice(0, 12)}」剪掉一段（edit.cuts ${cw(k)}）後只剩 ${r2(c.end - c.start)} 秒（< ${CAPTION_MIN.minDur} 秒）→ 在剪輯台把它併到相鄰那則，或把剪點收到字幕開頭（rough ${fmt(r.start)}）`);
  });
  let pauses = Array.isArray(roughCues.pauses) ? roughCues.pauses : null;
  if (!pauses && Array.isArray(roughCues.words) && roughCues.words.length > 1) {
    const w = roughCues.words;
    pauses = w.slice(1).map((x, i) => [w[i].end, x.start]).filter(([a, b]) => b - a > 0.02);
  }
  if (!pauses?.length) return;
  for (const k of tm.cuts) {
    const [a, b] = k, at = fmt(tm.map(a));
    if (a <= 1e-6 || b >= roughEnd - 1e-6) continue;   // 片頭片尾的 cut 只是裁掉，不是接點（和 timeMap 的 joinsOut 一樣）
    const pb = pauses.find(([s, e]) => s < a - 1e-6 && e > a - CUT_NEAR && Math.min(e, a) - s > CUT_PAUSE + 1e-6);
    if (pb) warnings.push(`剪點 ${at}（edit.cuts ${cw(k)}）前面${pb[1] < a - 0.02 ? `隔 ${r2(a - pb[1])} 秒` : ''}還有 ${r2(Math.min(pb[1], a) - pb[0])} 秒停頓 → 剪點的起點提早到 ${r3(pb[0] + 0.05)}（cuts 改成 [${r3(pb[0] + 0.05)}, ${b}]），停頓跟著剪掉`);
    const pa = pauses.find(([s, e]) => e > b + 1e-6 && s < b + CUT_NEAR && e - Math.max(s, b) > CUT_PAUSE + 1e-6);
    if (pa) warnings.push(`剪點 ${at}（edit.cuts ${cw(k)}）後面${pa[0] > b + 0.02 ? `隔 ${r2(pa[0] - b)} 秒` : ''}還有 ${r2(pa[1] - Math.max(pa[0], b))} 秒停頓 → 剪點的迄點延到 ${r3(pa[1] - 0.05)}（cuts 改成 [${a}, ${r3(pa[1] - 0.05)}]），${pa[0] > b + 0.02 ? '剪剩的殘字和' : ''}停頓跟著剪掉`);
  }
}

// resolvePlan 的一節：插入素材和其他段的時間關係（✖／⚠ 推進各段）
function mediaSurfaceOverlaps({ timed }) {
  // --- 插入素材（media）和其他段的關係：和不透明幕一樣是整張幕（z 30），同一時間只能有一張 ---
  const overlapSeen = new Set();
  for (const md of timed.filter((x) => x.type === 'media')) {
    for (const x of timed) {
      if (x === md) continue;
      if (x.opaque) {
        const [a, b] = x.start < md.start || (x.start === md.start && x.idx < md.idx) ? [x, md] : [md, x];
        if (b.start >= a.end - 1e-6 || overlapSeen.has(`${a.id}|${b.id}`)) continue;
        // slide／zoom 進場、疊化、章節墊底：前一段刻意墊在底下，容許那一段重疊；章節自己往左擦掉（chExit）：擦的那 CH_OUT 秒章節刻意蓋在下一段上面
        const allow = a.holdFor === b.id ? FADE : a.chExit != null && b.start >= a.chExit - 0.1 - 1e-6 ? r3(a.end - b.start) : b.xfade && a.seamTo === b.id ? b.xfade : a.wipeLate && a.seamTo === b.id ? WIPE : b.type === 'media' && ['slide', 'zoom', 'whip', 'tape', 'tilt'].includes(b.enterFx) ? ENTER[b.enterFx] : 0;
        const ov = r3(Math.min(a.end, b.end) - b.start);
        if (ov > allow + 0.1) {
          overlapSeen.add(`${a.id}|${b.id}`);
          b.errors.push(`${b.where} 和 ${a.id} 時間重疊 ${ov}s：整張幕（插入素材、全畫面、章節轉場、不透明字卡）同一時間只能有一張 → ${a.id} 的 to 提早到 ${b.id} 開始之前（或剛好接上），或把 ${b.id} 的 from 往後挪`);
        }
      } else if (x.start >= md.start - 1e-6 && x.start < md.end - 0.05) {
        if (x.type === 'fx') x.warnings.push(`${x.where} 疊在插入素材 ${md.id} 上 → 確認沒擋到錄影裡在講的地方（snapshot 看）`);
        else x.errors.push(`${x.where} 在插入素材 ${md.id}（${fmt(md.start)}–${fmt(md.end)}）播放期間出現，會被素材蓋住看不到 → 移到 ${md.id} 之前或之後，或把 ${md.id} 拆成兩段`);
      }
    }
  }
}

// resolvePlan 的一節：只有聲音的區間有沒有被蓋住（回傳 voiceGaps；✖／⚠ 推進 ctx.errors／ctx.warnings）
function voiceOnlyGaps({ timed, voiceOut, tm, projectDir, projectRel, errors, warnings }) {
  // --- 只有聲音的區間（rough.mp4 全黑）：沒有講者，一定要被 media 段或不透明的全畫面蓋住 ---
  const opaqueSpans = timed.filter((x) => x.opaque).map((x) => [x.start, x.end]).sort((a, b) => a[0] - b[0]);
  const voiceGaps = [];
  // 有邊錄邊講的螢幕錄影（media.mjs screen-sync 算好了）：先把那幾段放進 plan.json，不用自己配
  const syncReady = !!projectDir && fs.existsSync(path.join(projectDir, 'work', 'screen-sync.json'));
  for (const v of voiceOut) {
    for (const [a, b] of subtract(v, opaqueSpans)) {
      const len = r3(b - a);
      const ra = tm.identity ? a : tm.unmapStart(a), rb = tm.identity ? b : tm.unmapEnd(b);
      if (len <= VOICE_WARN + 1e-9) continue;
      voiceGaps.push({ start: a, end: b, len, level: len > VOICE_ERR ? 'error' : 'warn' });
      const where = `只有聲音的區間 ${fmt(a)}–${fmt(b)}${tm.identity ? '' : `（rough.mp4 ${r3(ra)}–${r3(rb)}s）`}`;
      const fix = syncReady && !timed.some((x) => /^sync\d+$/.test(x.id))
        ? `→ 邊錄邊講的螢幕錄影還沒放進 plan.json：跑 node shared/template/tools/media.mjs screen-sync --project ${projectRel} --write-plan`
        : `→ 跑 node shared/template/tools/media.mjs scan --project ${projectRel}，看 work/media/ 的 contact sheet，配一段螢幕錄影或圖片（"type": "media"，from／to 蓋住這段），或用不透明的全畫面情境蓋住`;
      // 這裡排的是疊在講者上的字卡：沒有講者，底下是黑的。直接講是哪一段，不用去猜
      const ov = timed.filter((x) => !x.opaque && x.key !== 'chapter-tag' && x.start < b - 0.05 && x.end > a + 0.05);
      const overlays = ov.map((x) => `${x.id}（${x.label || x.key}）`);
      const fullable = ov.filter((x) => x.scene?.hasFull).map((x) => x.id);   // 034：有全幕版的寫 "full": true 就好
      const swap = overlays.length ? `（${overlays.slice(0, 4).join('、')}${overlays.length > 4 ? ` 等 ${overlays.length} 段` : ''}疊在講者上，這裡沒有講者，要換成全畫面的模板或內容設計動畫${fullable.length ? `；${fullable.join('、')} 有全幕版，那一段加 "full": true` : ''}）` : '';
      if (len > VOICE_ERR) errors.push(`${where} 有 ${len}s 沒有畫面（全黑，講者不在）${swap}${fix}`);
      else {
        // 前後有沒有不透明段（A-06）：前面沒有 → 把後一段的 from 提早到區間起點；後面沒有 → 把前一段的 to 延到區間終點
        const before = timed.filter((x) => x.opaque && x.end <= a + 1e-6).pop(), after = timed.find((x) => x.opaque && x.start >= b - 1e-6);
        const tip = before && after ? '把前一段的 to 延到下一段的 from（0 秒相接）'
          : after ? `把 ${after.id} 的 from 提早到 ${fmt(a)}（${r3(ra)}s）`
          : before ? `把 ${before.id} 的 to 延到 ${fmt(b)}（${r3(rb)}s）` : '用 media 段或不透明的全畫面情境蓋住';
        warnings.push(`${where} 有 ${len}s 是黑畫面 → ${tip}`);
      }
    }
  }
  return voiceGaps;
}

// resolvePlan 的一節：跨段提醒（節奏、沒有畫面的區間、重疊、同一個模板、版面家族、講者框碰撞；回傳 { uncovered, spokenLen }）
function crossSegmentWarnings({ rhythm, timed, cues, voiceOut, warnings, speakerBox, sideShift, sl, C, portrait, FOOT }) {
  // --- 跨段提醒 ---
  // rhythm：continuous（預設）＝每段講解都要有畫面 → 報「沒有畫面的區間」與「講者會閃一下」；spaced＝留露臉空檔 → 報舊的兩條
  const spaced = rhythm === 'spaced';
  const shown = timed.filter((x) => x.key !== 'chapter-tag');
  let prevEnd = null, prevItem = null;
  for (const it of shown) {
    const gap = prevItem ? r3(it.start - prevEnd) : null;
    if (spaced && prevItem && it.start > prevEnd + 0.01 && it.start - prevEnd < 3 && prevItem.key !== 'chapter') it.warnings.push(`${it.where} 和前一段 ${prevItem.id} 之間只露臉 ${r3(it.start - prevEnd)}s（< 3s）→ 合併成一張或拉開`);
    if (!spaced && prevItem && prevItem.key !== 'chapter' && gap > FLASH[0] + 1e-9 && gap <= FLASH[1] + 1e-9 && !(prevItem.holdFor === it.id && (prevItem.postroll || 0) >= gap)) {
      it.warnings.push(`${it.where} 和前一段 ${prevItem.id} 之間只空 ${gap.toFixed(2)}s，講者會閃一下 → ${prevItem.id} 改 "to": ${JSON.stringify(it.seg.from ?? it.seg.at ?? r3(it.start))}（0 秒相接），或拉開到 ${FLASH[1].toFixed(1)}s 以上`);
    }
    if (prevEnd == null || it.end > prevEnd) { prevEnd = it.end; prevItem = it; }
  }
  // 沒有畫面的區間：[第一句起點, 最後一句結尾] 扣掉每段實際顯示的範圍與只有聲音的區間（那些另外報），> 1 秒的列出
  const spoken = cues.filter((c) => c.end > c.start + 1e-6);
  let uncovered = [], spokenLen = 0;
  if (spoken.length) {
    const span = [Math.min(...spoken.map((c) => c.start)), Math.max(...spoken.map((c) => c.end))];
    spokenLen = r3(span[1] - span[0]);
    uncovered = subtract(span, [...shown.map((x) => [x.start, x.end]), ...voiceOut])
      .filter(([a, b]) => b - a > UNCOVERED_MIN + 1e-9).map(([a, b]) => ({ start: r3(a), end: r3(b), len: r3(b - a) }));
  }
  if (!spaced && uncovered.length) {
    const tot = uncovered.reduce((s, u) => s + u.len, 0);
    warnings.push(`沒有畫面的區間共 ${uncovered.length} 段、${tot.toFixed(2)}s → 照 style.md「連續覆蓋」補卡片或情境動畫，或把前一段的 to 延到下一段的 from（0 秒相接）；故意留給講者的就在 plan.json 寫 "rhythm": "spaced"`);
  }
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i], b = timed[j];
      if (b.start >= a.end - 1e-6) continue;
      const ov = r3(Math.min(a.end, b.end) - b.start);
      const isFxNone = (x) => x.type === 'fx' && !x.opaque;
      if ((isFxNone(a) && b.lower) || (isFxNone(b) && a.lower)) b.warnings.push(`${b.where} 字卡動態和下方字卡（${a.id}）同時出現 ${ov}s → 兩個強調會互搶，錯開或擇一`);
      else if (!a.opaque && !b.opaque && a.key !== 'chapter-tag' && b.key !== 'chapter-tag' && a.handoff !== b.id && ov > 0.05) b.warnings.push(`${b.where} 和 ${a.id} 時間重疊 ${ov}s → 一段只放一個情境`);
    }
  }
  // 同一個模板：模板動畫看 template，其他 custom 看 src（不同的情境動畫不算同一個，B-11 c）；相鄰兩段就提醒
  const kindOf = (x) => (x.key === 'custom' ? (x.seg.template ? `tpl:${x.seg.template}` : `custom:${x.seg.src}`) : x.key);
  for (let i = 1; i < timed.length; i++) {
    if (timed[i].key && !['media', 'chapter', 'chapter-tag'].includes(timed[i].key) && kindOf(timed[i]) === kindOf(timed[i - 1])) timed[i].warnings.push(`${timed[i].where} 和前一段（${timed[i - 1].id}）用同一個模板 → 換一個模板或併成一段`);
  }
  // 吸睛的模板動畫一集有上限（TEMPLATE_MAX）：超過的那幾段提醒
  const tplSeen = {};
  for (const x of timed) {
    const tpl = x.key === 'custom' ? x.seg.template : null, max = tpl ? TEMPLATE_MAX[tpl] : 0;
    if (!max) continue;
    tplSeen[tpl] = (tplSeen[tpl] || 0) + 1;
    if (tplSeen[tpl] > max) x.warnings.push(`${x.where} ${tpl} 一集最多 ${max} 次，這是第 ${tplSeen[tpl]} 次 → 換成 15 金句字卡或 07 重點字卡`);
  }
  // 同一張字卡動態一集最多 FX_REPEAT_MAX 次（29 數字計數是資料卡，不算）：第 3 次起提醒換同類的另一張
  const fxSeen = {};
  for (const x of timed) {
    if (x.type !== 'fx' || x.fxDef?.no === 29) continue;
    const n = x.fxDef?.no;
    fxSeen[n] = (fxSeen[n] || 0) + 1;
    if (fxSeen[n] > FX_REPEAT_MAX) x.warnings.push(`${x.where} 字卡動態 ${String(n).padStart(2, '0')} 這一集已經用了 ${fxSeen[n] - 1} 次 → 換一張同類的（清單：node shared/template/tools/build.mjs --list，看「適合的語意」）`);
  }
  // 連續 ≥ 5 段同一個版面家族（例：06／07／11 都是下方字卡）：畫面太單調
  const famRun = timed.filter((x) => !['chapter', 'chapter-tag'].includes(x.key));
  const famOf = (x) => (x.type === 'scene' ? x.scene.family : x.type);
  for (let i = 0, run = 1; i < famRun.length; i++, run++) {
    if (i && famOf(famRun[i]) !== famOf(famRun[i - 1])) run = 1;
    if (run === FAMILY_RUN && famRun[i].type === 'scene') {
      const seq = famRun.slice(i - FAMILY_RUN + 1, i + 1);
      famRun[i].warnings.push(`${famRun[i].where} 連續 ${FAMILY_RUN} 段都是${FAMILY_ZH[famRun[i].scene.family] || famRun[i].scene.family}（${seq.map((x) => x.id).join('、')}）→ 中間換一段情境動畫（style.md「情境動畫優先」）或別的版面`);
    }
  }
  // 107 同一支錄影接著播：上一段停在推近的位置，這一段又從全景重新推近 → 畫面跳一下（ppa-01-1 r8 m0506「視覺上跳來跳去」）
  for (let i = 1; i < timed.length && !portrait; i++) {
    const a = timed[i - 1], b = timed[i];
    if (a.type !== 'media' || b.type !== 'media' || a.media?.src !== b.media?.src || b.start - a.end > 0.3) continue;
    const za = a.media.cams?.at(-1)?.to.z ?? 1, c = b.media.cams?.find((x) => x.to.z > 1.01);
    if (za > 1.01 && c && c.t0 - b.start < 3) b.warnings.push(`${b.where} 和上一段 ${a.id} 是同一支錄影，上一段停在 ${r3(za)} 倍，這一段又從全景推到 ${r3(c.to.z)} 倍，畫面會跳來跳去 → 併成一段接著播，或兩段都用全畫面（拿掉 start、moves）`);
  }
  const early = timed.filter((x) => x.start < 30 && x.type !== 'media');
  if (spaced && early.length > 1) early[1].warnings.push(`${early[1].where} 開場前 30 秒已經有 ${early.length} 張（建議最多一張）`);
  if (speakerBox) {
    for (const it of timed) {
      if (it.side && sideShift > 0 && sl.panelSide === 'left' && speakerBox[2] + sideShift > C.W) it.warnings.push(`${it.where} 講者右移 ${sideShift} 後右緣到 ${speakerBox[2] + sideShift}，超出畫面 → plan.json 設 "sideShift": 0（講者本來就在面板外），或改用 04a 全畫面清單`);
      if (it.side && sideShift > 0 && sl.panelSide === 'right' && speakerBox[0] - sideShift < 0) it.warnings.push(`${it.where} 講者左移 ${sideShift} 後左緣到 ${speakerBox[0] - sideShift}，超出畫面 → plan.json 設 "sideShift": 0（講者本來就在面板外），或改用 04a 全畫面清單`);
      let fam = it.scene && !it.full ? (FOOT[it.key] || FOOT[it.scene.family]) : null;   // 全幕版蓋住講者是故意的，不比碰撞
      if (!fam) continue;
      // 027：講者在左時，下方字卡、關鍵詞靠右、半螢幕的面板在右 → 版位左右鏡像
      const mirrored = !portrait && (it.side ? sl.panelSide === 'right' : sl.cardSide === 'right' && (it.lower || it.key === 'keywords'));
      if (mirrored) fam = fam.map(([x0, y0, x1, y1]) => [C.W - x1, y0, C.W - x0, y1]);
      if (portrait && fam.some((r) => C.unsafe.some((u) => inter(r, u) > 0))) it.warnings.push(`${it.where} 「${it.scene.zh}」會壓到平台介面的範圍（上 240、下 480、右側按鈕列）→ 用 snapshot 確認，被蓋到就換情境`);
      // 模板固定的版位只壓到講者框下半身（身體）不報；蓋到臉的位置、或蓋住講者框四成以上（手勢多半會被擋）才報（門檻和 audit 的「壓到講者」一樣）
      const area = (speakerBox[2] - speakerBox[0]) * (speakerBox[3] - speakerBox[1]);
      const hit = fam.reduce((s, r) => s + inter(r, speakerBox), 0) / area;
      const fz = faceZone(speakerBox), fzArea = (fz[2] - fz[0]) * (fz[3] - fz[1]);
      const face = fzArea > 0 ? fam.reduce((s, r) => s + inter(r, fz), 0) / fzArea : 0;
      if (coverWarn(hit, face)) it.warnings.push(`${it.where} 「${it.scene.zh}」大約會蓋到講者框 ${Math.round(hit * 100)}%${face >= FACE_WARN ? `，臉的位置也蓋到 ${Math.round(face * 100)}%` : '（超過四成，手勢多半會被擋）'} → 看 --storyboard 的截圖確認，擋到臉或手勢就換情境（例：12 關鍵詞條列、04 全畫面）`);
    }
  }
  return { uncovered, spokenLen };
}

// resolvePlan 的一節：剪輯台的底片切片、dip／punch、整支淡入淡出（回傳 { footage, editFx }；沒有 edit 時都是 null）
// 疊上去的補錄（retakes：[{ id, from, to, len, file }]，rough.mp4 秒數）：原本那一句 [from, to] 的底片切成獨立的一支、不出聲（mute），
// 新錄音從 from 起另外放一條聲音（retakeCues）。整句都被剪掉（edit.cuts）的不放
function editFootage({ ne, edit, tm, videoDur, mapAbs, cutpoints, speakerBox, portrait, C, retakes = [], warnings = [] }) {
  // --- edit：底片切成幾支 <video>（cut、dip 的位置），人聲淡入淡出用 HF 原生的 data-fade-in／out ---
  let footage = null, editFx = null;
  const inCut = (x) => tm.cuts.some(([a, b]) => x >= a - 1e-6 && x < b - 1e-6);
  const mutes = retakes.filter((m) => m.to > m.from && !inCut(m.from)).map((m) => ({ ...m, a: mapAbs(m.from), b: mapAbs(m.to) })).filter((m) => m.b - m.a > 1e-3 && m.a < videoDur);
  // 套用之後又在這一句裡剪掉一段：成片裡的位置變短，新錄音會壓到下一句（錄音時量的長度已經扣過當時剪掉的；句尾最多借 0.5 秒停頓）
  for (const m of mutes) if (m.len > m.b - m.a + 0.55) warnings.push(`補錄 ${m.id}（成片第 ${r3(m.a)} 秒）的新錄音 ${m.len} 秒，成片裡那一句只剩 ${r3(m.b - m.a)} 秒（套用之後又剪掉了一段），尾巴會壓到下一句 → 在補錄台把這一處按「還原」，重新處理一次`);
  const retakeCues = mutes.map((m) => ({ id: m.id, at: m.a, len: r3(Math.min(m.len, videoDur - m.a)), file: m.file, gainDb: edit.volume.voice + (edit.gains.find((g) => m.from >= g.from - 1e-6 && m.from < g.to - 1e-6)?.db ?? 0) }));
  if (ne.active || mutes.length || tm.lead) {
    const dips = edit.joins.filter((j) => j.type === 'dip').map((j) => ({ at: tm.map(j.at), dur: j.dur })).filter((d) => d.at > 0 && d.at < videoDur);
    // 局部音量（gains）的邊界也切開，每一支用原生 data-volume
    const gainPts = edit.gains.flatMap((g) => [mapAbs(g.from), mapAbs(g.to)]).filter((p) => p > 0 && p < videoDur);
    const gainAt = (ms) => edit.gains.find((g) => ms >= g.from - 1e-6 && ms < g.to - 1e-6)?.db ?? 0;
    const mutePts = mutes.flatMap((m) => [m.a, m.b]).filter((p) => p > 0 && p < videoDur);
    const mutedAt = (s, e) => mutes.some((m) => (s + e) / 2 > m.a && (s + e) / 2 < m.b);   // 這一支的中點落在哪一處補錄裡（邊界切在同一個毫秒，不用怕四捨五入）
    const clips = splitAtJoins(tm.lead, videoDur, tm, [...dips.map((d) => d.at), ...gainPts, ...mutePts]).map((c) => {
      const db = edit.volume.voice + gainAt(c.ms);
      return { ...c, fadeIn: 0, fadeOut: 0, volume: db !== 0 ? r3(Math.min(3.98, dB(db))) : null, gainDb: db, ...(mutedAt(c.s, c.e) || c.rate ? { mute: true } : {}) };   // 變速段一定不出聲（那裡放新錄音）
    });
    if (clips.length) {
      clips[0].fadeIn = edit.fadeIn;
      clips[clips.length - 1].fadeOut = edit.fadeOut;
      for (let i = 0; i < clips.length - 1; i++) {
        const p = clips[i].e;
        const dip = dips.find((d) => Math.abs(d.at - p) < 1e-3);
        // 只因為音量不同而切開的地方（同一段連續的人聲）不淡，免得聲音掉一下
        const isCut = tm.joinsOut.some((j) => Math.abs(j - p) < 1e-3);
        const muteEdge = !!clips[i].mute !== !!clips[i + 1].mute;   // 補錄的頭尾：原本的聲音淡出、淡入（和剪接點一樣）
        if (!dip && !isCut && !muteEdge) continue;
        const half = dip ? r3(dip.dur / 2) : DECLICK;
        clips[i].fadeOut = Math.max(clips[i].fadeOut, half);
        clips[i + 1].fadeIn = Math.max(clips[i + 1].fadeIn, half);
      }
    }
    footage = { clips };
  }
  if (ne.active) {
    const dips = edit.joins.filter((j) => j.type === 'dip').map((j) => ({ at: tm.map(j.at), dur: j.dur })).filter((d) => d.at > 0 && d.at < videoDur);
    // punch：接點後放大 1.08，到下一個接點（cut、cutpoints、joins 的位置都算接點）
    const points = [...new Set([...tm.joinsOut, ...cutpoints.map((c) => c.at).filter((x) => Number.isFinite(x)).map(mapAbs), ...edit.joins.map((j) => tm.map(j.at))])]
      .filter((p) => p > 0 && p < videoDur).sort((a, b) => a - b);
    const punches = [];
    for (const j of edit.joins.filter((x) => x.type === 'punch')) {
      const a = tm.map(j.at);
      const b = points.find((p) => p > a + 1e-3) ?? videoDur;
      const last = punches[punches.length - 1];
      if (last && Math.abs(last.b - a) < 1e-3) last.b = b; else punches.push({ a, b });
    }
    const box = speakerBox;
    const origin = box ? `${Math.round((box[0] + box[2]) / 2)}px ${Math.round(box[1] + (box[3] - box[1]) * 0.3)}px` : `${LAYOUT[C.format].pushOrigin[0]}px ${LAYOUT[C.format].pushOrigin[1]}px`;
    editFx = { ...(tm.lead ? { start: tm.lead } : {}), fadeIn: edit.fadeIn, fadeOut: edit.fadeOut, dips, punches, scale: PUNCH, origin, mediaDb: edit.volume.media };
  }
  return { footage, editFx, retakeCues };
}

// resolvePlan 的一節：情緒點的講者推近（回傳 zooms；推近的次數補一行進 budget.lines）
function moodZooms({ moodItems, timed, voiceOut, tm, cutpoints, mapAbs, edit, videoDur, cues, speakerBox, portrait, C, editFx, budget, outDir }) {
  // --- 情緒點的講者爆衝推近（moods[].zoom，specs/023）：詞開口 0.2 秒推到 1.25 倍，停到句尾（遇到接點、整張幕提早收）---
  let zooms = null;
  if (moodItems.some((m) => m.mood.zoom)) {
    const covers = (x, t) => (x.opaque || x.side) && x.start <= t + 1e-9 && t < x.end - 1e-9;
    const speakerVisible = (t) => t >= 0 && !timed.some((x) => covers(x, t)) && !voiceOut.some(([s0, e0]) => t >= s0 - 1e-9 && t < e0);
    const blockedUntil = (a, b) => {
      const starts = [...timed.filter((x) => (x.opaque || x.side) && x.start > a + 1e-6 && x.start < b).map((x) => x.start), ...voiceOut.map(([s0]) => s0).filter((s0) => s0 > a + 1e-6 && s0 < b)];
      return starts.length ? Math.min(...starts) : null;
    };
    const cutPts = [...new Set([...tm.joinsOut, ...cutpoints.map((c) => c.at).filter((x) => Number.isFinite(x)).map(mapAbs), ...(edit.joins || []).map((j) => tm.map(j.at))])]
      .filter((p) => p > 0 && p < videoDur).sort((p, q) => p - q);
    // 034 畫面推近：講者看不到、整段落在同一個沒有子母畫面的全畫面段（情境、情境動畫；不含章節、錄影段）裡、離進場 ≥ 0.7 秒才推（橫式）
    const screenAt = (a, b) => (portrait ? null : timed.find((x) => x.opaque && (x.type === 'scene' || x.type === 'custom') && x.key !== 'chapter' && !x.pipPieces?.length && x.start + SCREEN_SETTLE <= a + 1e-9 && b <= x.end + 1e-9)?.id ?? null);
    // 119：幕擦進來的時候底下的講者還看得到，太早切回會先縮一下；幕上有講者小視窗、去背層的不算（從原本大小飛進去，底下不能還是放大的）
    const coveredAt = (b) => {
      const x = timed.find((q) => q.opaque && q.start >= b - 1e-6 && q.start <= b + 0.5 && !q.pipPieces?.some((p) => p.s - q.start < 1e-3) && !matteItems([q], outDir).length);
      return x ? r3(x.start + (x.txIn === 'chapter' ? CH_IN : bgSettle(x))) : null;
    };
    const zr = zoomSpans(moodItems.map((m) => m.mood), { cues, cutPoints: cutPts, videoDur, speakerVisible, blockedUntil, coveredAt, screenAt });
    const box = speakerBox;
    const origin = box ? `${Math.round((box[0] + box[2]) / 2)}px ${Math.round(box[1] + (box[3] - box[1]) * 0.3)}px` : `${LAYOUT[C.format].pushOrigin[0]}px ${LAYOUT[C.format].pushOrigin[1]}px`;
    const punches = editFx?.punches || [];
    zooms = { origin, list: zr.zooms.map((z) => (z.screen ? z : { ...z, base: punches.some((p) => z.a >= p.a - 1e-9 && z.a < p.b) ? PUNCH : 1 })) };
    const sp = zr.zooms.filter((z) => !z.screen), sc = zr.zooms.filter((z) => z.screen);
    budget.lines.push(`講者爆衝推近：${sp.length} 次${sp.length ? `（${sp.map((z) => fmt(z.a)).join('、')}）` : ''}${sc.length ? `；畫面推近 ${sc.length} 次（${sc.map((z) => `${fmt(z.a)} ${z.screen}`).join('、')}）` : ''}${zr.notes.length ? `；${zr.notes.slice(0, 3).join('；')}${zr.notes.length > 3 ? `…等 ${zr.notes.length} 則` : ''}` : ''}`);
  }
  return zooms;
}

// resolvePlan 的一節：文字對時（✖／⚠ 推進各段的 errors／warnings）
function textSyncPass({ textSyncOn, timed, cues }) {
  // --- 文字對時（F4）：卡片主文字的出現時間 vs 講到那個詞的時間 ---
  if (textSyncOn) for (const it of timed) for (const x of textSyncIssues(it, cues)) (x.level === 'error' ? it.errors : it.warnings).push(`文字對時：${x.msg}`);
}

// resolvePlan 的一節：章節轉場的位置與字幕避開（回傳 { chapterList, blackout }；角標那一節會再往 chapterList 加 02 章節角標）
function chapterSpans({ timed, cues }) {
  // --- 章節：位置、字幕避開（章節的 2.5 秒內不放字幕；墊底延長的部分不算）---
  const chapterList = [];
  const blackout = [];
  for (const ch of timed.filter((x) => x.key === 'chapter')) {
    const len = ch.chInfo?.duration ?? ch.scene.duration?.fixed ?? ch.scene.duration?.default ?? 2.5;
    const bs = r3(ch.start + (ch.chInfo?.lead || 0)), be = r3(ch.start + len);   // 102：上一句的字幕留到講完（字幕在章節卡上層）
    blackout.push([bs, be]);
    const clipped = [], words = [];
    for (const c of cues) {
      if (c.end - c.start < 1e-6 || c.end <= bs + 0.05 || c.start >= be - 0.05) continue;
      clipped.push(c.n);
      if (c.start < bs) words.push(`#${c.n} 提早 ${(Math.min(c.end, be) - bs).toFixed(2)}s 收`);
      else if (c.end > be) words.push(`#${c.n} 晚 ${(be - c.start).toFixed(2)}s 出現`);
      else words.push(`#${c.n} 整句不顯示`);
    }
    if (words.length) ch.notes.push(`字幕避開章節：${words.join('、')}`);
    chapterList.push({ id: ch.id, kind: 'chapter', num: String(ch.seg.slots?.num ?? ''), cue: ch.chInfo?.cue ?? null, title: String(ch.seg.slots?.title ?? ''), start: bs, end: be, gap: ch.chInfo?.gap ?? null, placement: ch.chInfo?.placement ?? null, captionsClipped: clipped, badge: [] });
  }
  return { chapterList, blackout };
}

// resolvePlan 的一節：結尾配樂（回傳 outro；角標停在 outro 起點，所以也掛在 ctx.outro）
// 曲名沒寫＝工作區預設（shared/setting.json 的 music.outro，music.mjs outro 寫的；033）；from 沒寫＝只播片尾最後 OUTRO_AUTO 秒（含片尾卡，auto: true）
export const OUTRO_AUTO = 30;
function resolveOutro({ plan, lib, sfxConf, sfxDir, cues, videoDur, ending, tail = null, edit, errors, warnings }) {
  // --- 結尾配樂 outro（005 的 contracts/sfx.md §6；長度要量 wav，build 用 outroClip() 算起播點）---
  const finalDur = r3(videoDur + (ending?.dur || 0) + (tail?.dur || 0));
  const dflt = lib.outroDefault ?? null;
  const o = plan.outro !== undefined ? plan.outro : dflt ? {} : undefined;
  if (o === undefined) return null;
  if (!o || typeof o !== 'object' || Array.isArray(o)) { errors.push(`outro 要寫成物件，例如 "outro": { "from": "#120" }，現在是 ${JSON.stringify(o)} → 照例子改，不要結尾配樂就寫 "outro": { "music": null }`); return null; }
  for (const k of Object.keys(o)) if (!OUTRO_KEYS.includes(k)) errors.push(`outro 不能有「${k}」→ 只能寫 ${OUTRO_KEYS.join('、')}`);
  const fromSetting = o.music === undefined;
  const music = fromSetting ? dflt : o.music;   // 沒寫曲名也沒有工作區預設＝不配（2026-11-02 作者）
  let ok = true;
  if (music !== null && sfxConf[music]?.kind !== 'bgm') {
    ok = false;
    if (fromSetting) warnings.push(`結尾配樂：工作區預設的「${music}」不是曲庫裡的配樂（可用：${bgmNames(sfxConf).join('、') || '沒有'}），這一集沒配 → node shared/template/tools/music.mjs outro <曲名> 重新設定，或 music.mjs outro none 取消`);
    else errors.push(`outro.music：「${music}」不是配樂（可用：${bgmNames(sfxConf).join('、') || '（kit/sfx.json 沒有 kind: "bgm"）'}）→ 改成可用的配樂名稱，或寫 null 不配`);
  }
  let start = null;
  const auto = o.from === undefined;
  if (auto) start = r3(Math.max(0, finalDur - OUTRO_AUTO));
  else {
    const t = parseTime(o.from);
    if (t.error || t.kind !== 'cue' || t.end || t.off) { ok = false; errors.push(`outro.from：要寫 "#N" 或 "#N@詞"（結語金句講完後那一句），現在是 ${JSON.stringify(o.from)} → 改成收尾那一句的句號，例 "#120"；不寫＝只播片尾最後 ${OUTRO_AUTO} 秒`); }
    else { const c = cueSeconds(t, cues); if (c.error) { ok = false; errors.push(`outro.from：${c.error}`); } else start = r3(c.sec); }
  }
  if (o.volume !== undefined && !(isNum(o.volume) && o.volume >= -20 && o.volume <= 6)) { ok = false; errors.push(`outro.volume 要是 −20～+6 的 dB 數字（0＝預設），現在是 ${JSON.stringify(o.volume)} → 改成 −20～+6 之間的數字，或刪掉這個欄位用預設`); }
  if (o.fadeOut !== undefined && !(isNum(o.fadeOut) && o.fadeOut >= 0 && o.fadeOut <= 10)) { ok = false; errors.push(`outro.fadeOut 要是 0–10 的秒數（不寫＝用 kit/sfx.json 的 fadeOut），現在是 ${JSON.stringify(o.fadeOut)} → 改成 0–10 之間的秒數，或刪掉這個欄位用預設`); }
  if (music && ok && sfxDir && !fs.existsSync(sfxConf[music].file || path.join(sfxDir, `${music}.wav`))) { ok = false; errors.push(`outro：音效檔 shared/sfx/${music}.wav 不存在 → shared/sfx/ 要有完整的 ${Object.keys(sfxConf).length} 個檔（kit/sfx.json 列的每一顆；見 shared/template/USAGE-reference.md R5.2）`); }
  if (music === null) return { music: null };
  if (!ok || start == null) return null;
  const conf = sfxConf[music];
  return { music, file: conf.file ?? null, credit: conf.credit ?? null, from: auto ? null : String(o.from), auto, source: fromSetting ? '工作區預設' : 'plan.json',
    start, end: finalDur, span: r3(finalDur - start), fadeIn: conf.fadeIn ?? 0,
    fadeOut: Math.max(o.fadeOut ?? conf.fadeOut ?? 0, ending?.dur > 0 ? 0 : edit.fadeOut || 0), gain: (conf.volume ?? 1) * dB(o.volume ?? 0) * dB(edit.volume?.sfx ?? 0),
    relDb: r3((conf.targetDb ?? 0) + (o.volume ?? 0) + (edit.volume?.sfx ?? 0) - (edit.volume?.voice ?? 0)) };
}

// resolvePlan 的一節：底樂（回傳 bed；錯誤、提醒推進 ctx.errors／ctx.warnings）
function resolveBed({ plan, lib, sfxConf, sfxDir, edit, errors, warnings }) {
  // --- 底樂 bed（選用）：整支片墊一首配樂，講話時壓低（lib/music.mjs）。plan.json 沒寫就用工作區預設（shared/setting.json 的 music.bed，music.mjs use 寫的）---
  let bed = null;
  const bedIn = plan.bed !== undefined ? plan.bed : lib.musicDefault ? { music: lib.musicDefault } : undefined;
  if (bedIn !== undefined) {
    const b = bedIn, fromPlan = plan.bed !== undefined;
    if (!b || typeof b !== 'object' || Array.isArray(b)) errors.push(`bed 要寫成物件，例如 "bed": { "music": "<曲名>" }，現在是 ${JSON.stringify(b)} → 照例子改，這一集不要底樂寫 "bed": { "music": null }`);
    else {
      for (const k of Object.keys(b)) if (!BED_KEYS.includes(k)) errors.push(`bed 不能有「${k}」→ 只能寫 ${BED_KEYS.join('、')}`);
      const music = b.music === undefined ? null : b.music, conf = music ? sfxConf[music] : null;
      if (music === null) bed = { music: null };
      else if (conf?.kind !== 'bgm') {
        const msg = `「${music}」不是曲庫裡的配樂（可用：${bgmNames(sfxConf).join('、') || '沒有'}）`;
        if (fromPlan) errors.push(`bed.music：${msg} → 改成可用的曲名（node shared/template/tools/music.mjs list），或寫 null 不配`);
        else warnings.push(`底樂：工作區預設的${msg}，這一集沒配 → node shared/template/tools/music.mjs use <曲名> 重新設定，或 music.mjs use none 取消預設`);
      } else if (b.volume !== undefined && !(isNum(b.volume) && b.volume >= BED.volume[0] && b.volume <= BED.volume[1])) errors.push(`bed.volume 要是 −40～+6 的 dB 數字（0＝曲庫檔原本的音量，−40＝靜音），現在是 ${JSON.stringify(b.volume)} → 改成數字或拿掉`);
      else {
        const file = conf.file || (sfxDir ? path.join(sfxDir, `${music}.wav`) : null);
        if (file && !fs.existsSync(file)) errors.push(`bed：配樂檔 ${music}.wav 不存在 → node shared/template/tools/music.mjs list 看曲庫，換一首或重新生成`);
        else {
          // 檔案本身的響度（LUFS）＝ −14 ＋ targetDb − 音量倍數換成的 dB（片尾配樂的設定反推回去；曲庫的檔都是 LIB_LUFS）。
          // 057 第二輪：bed.volume＝套在曲庫檔上的 dB（0＝原本的音量）＝沒人講話時的音量，講話時再壓低 BED.lift；不跟著「音效」（剪輯台有自己的背景音樂軌）
          // relDb＝沒人講話時比人聲（−14 LUFS＋edit.volume.voice）大幾 dB；volume 是最小值＝靜音（muted，完成影片不放）
          const fileLufs = LOUD.I + (conf.targetDb ?? 0) - 20 * Math.log10(conf.volume || 1), volume = b.volume ?? 0;
          const relDb = r3(LIB_LUFS + volume - LOUD.I - (edit.volume?.voice ?? 0));
          bed = { music, file, from: fromPlan ? 'plan.json' : '工作區預設', credit: conf.credit ?? null, volume, relDb, gainDb: r3(LIB_LUFS + volume - fileLufs),
            ...(volume <= BED.volume[0] ? { muted: true } : {}) };
        }
      }
    }
  }
  return bed;
}

// resolvePlan 的一節：常駐章節角標（回傳 badges；02 章節角標補進 ctx.chapterList、全畫面段寫 badgeBox、小節記 used）
function chapterBadges({ timed, secBadgeFor, badgeOn, sections, BAD, portrait, videoDur, outro, chapterList, warnings, plan, projectDir, cues }) {
  // --- 常駐章節角標（F1）：章節起點（01 章節轉場結束；沒有 01 時是獨立 02 段的起點）→ 下一章起點、outro 起點或片尾 ---
  //     子母畫面、全幕（不透明的段）期間淡出 0.3 秒、回到疊加／半畫面再淡入；疊加情境和角標重疊（BADGE.zones）才隱藏
  // 全畫面段：右上角標的框（audit 量有沒有壓到、設計師的 brief 寫給他看）
  for (const x of timed) if (x.opaque && x.key !== 'chapter') x.badgeBox = secBadgeFor(x)?.box ?? null;
  const badges = [];
  if (badgeOn) {
    const starts = [];
    for (const x of timed) {
      if (x.key === 'chapter') starts.push({ id: x.id, kind: 'chapter', cut: x.start, at: x.end, num: String(x.seg.slots?.num ?? ''), name: String(x.seg.slots?.title ?? '') });
      else if (x.key === 'chapter-tag') { x.noHost = true; starts.push({ id: x.id, kind: 'tag', cut: x.start, at: x.start, num: String(x.seg.slots?.num ?? ''), name: String(x.seg.slots?.name ?? ''), seg: x }); }
    }
    starts.sort((a, b) => a.cut - b.cut);
    const chs = [];
    for (const s of starts) {
      const prev = chs[chs.length - 1];
      if (s.kind === 'tag' && prev && prev.num === s.num) continue;   // 02 段和前一章同號：同一章，不另起
      chs.push(s);
      if (s.kind === 'tag') chapterList.push({ id: s.id, kind: 'tag', num: s.num, cue: null, title: s.name, start: s.seg.start, end: s.seg.end, gap: null, placement: null, captionsClipped: [], badge: [] });
    }
    // 有 sections：膠囊（底 136），子母畫面、全幕、橫式錄影段照樣露出（錄影段的步驟標籤、說明卡避開它，media.mjs）；章節轉場、疊加情境撞到才隱藏
    const sec = sections.length > 0, rect = sec ? [BAD.rect[0], BAD.rect[1], BAD.rect[2], BAD.rect[1] + SECTION.h] : BAD.rect;
    const zoneHit = (x) => (BAD.zones[x.key] || []).some((r) => inter(r, rect) > 0);
    const hides = (x) => x.seg?.badge === false || (sec ? x.key === 'chapter' || (portrait && x.key === 'media') : x.opaque) || zoneHit(x);   // 直式的錄影段：角標和 STEP 膠囊同在左上，膠囊接手
    const hideAll = timed.filter((x) => x.key !== 'chapter-tag' && hides(x)).map((x) => [x.start, x.end]).sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [a, b] of hideAll) { const l = merged[merged.length - 1]; if (l && a - l[1] <= BADGE.minGap + 1e-9) l[1] = Math.max(l[1], b); else merged.push([a, b]); }
    chs.forEach((c, i) => {
      const nextCut = chs[i + 1]?.cut ?? videoDur;
      const stop = outro?.start != null && !outro.auto && outro.start > c.at + 1e-6 ? outro.start : videoDur;   // 只播最後 30 秒的（沒寫 from）不是內容的段落，角標照常到片尾
      const s = r3(c.at), e = r3(Math.min(nextCut, stop, videoDur));
      if (e - s < BADGE.minShow) return;
      const hide = merged.map(([a, b]) => [r3(Math.max(a, s)), r3(Math.min(b, e))]).filter(([a, b]) => b - a > 1e-3);
      const show = subtract([s, e], hide).filter(([a, b]) => b - a >= BADGE.minShow - 1e-9).map(([a, b]) => [r3(a), r3(b)]);
      if (!show.length) return;
      // 章節擦過（013）：沒有 01 章節幕、由 02 起頭的章（短片），章節起點露著講者時，主色色帶掃過一次再進角標；片頭 1 秒內的章不掃
      const sweep = c.kind === 'tag' && s >= SWEEP_MIN && Math.abs(show[0][0] - s) < 1e-6;
      // 小節：從這一章的章節轉場起點（cut）到下一章之間開講的；章節轉場蓋到小節第一句時，從角標起點算
      const subs = sec ? sections.filter((x) => x.at >= c.cut - 1e-6 && x.at < e - 1e-6).map((x) => (x.used = true, { at: r3(Math.max(x.at, s)), name: x.name })) : null;
      // 錄影段：外框移到錄影畫面的右上角（dx、dy＝相對畫布右上的位移）
      const spots = sec ? timed.filter((x) => (x.type === 'media' || x.wide) && x.start < e - 1e-6 && x.end > s + 1e-6).map((x) => ({ x, bx: secBadgeFor(x)?.box }))
        .filter(({ bx }) => bx && (bx[2] !== BAD.rect[2] || bx[1] !== BAD.rect[1]))
        .map(({ x, bx }) => ({ id: x.id, a: r3(x.start), z: r3(x.end), dx: bx[2] - BAD.rect[2], dy: bx[1] - BAD.rect[1] }))
        .reduce((list, p) => {   // 同一個位置、中間只隔不到 1 秒：接起來，角標不要滑出去又滑回來
          const l = list[list.length - 1];
          if (l && l.dx === p.dx && l.dy === p.dy && p.a - l.z < 1) l.z = p.z; else list.push({ ...p });
          return list;
        }, []) : [];
      badges.push({ id: c.id, k: badges.length + 1, num: c.num, name: c.name, start: s, end: e, hide, show, ...(sweep ? { sweep: true } : {}), ...(sec ? { subs } : {}), ...(spots.length ? { spots } : {}) });
      const entry = chapterList.find((x) => x.id === c.id);
      if (entry) entry.badge = show;
    });
    chapterList.sort((a, b) => a.start - b.start);
    for (const x of sections) if (!x.used) warnings.push(`sections[${x.i}]（#${x.n}「${x.name}」）不在任何一章裡（第一章之前沒有章節角標），不會顯示 → 刪掉這一個`);
    // 講稿有 ### 小節、plan.json 沒寫 sections：印一行可以直接貼的建議（#N 照第一句講解對字幕；第一章之前的不列）
    if (plan.sections === undefined && chs.length && projectDir) {
      let md = '';
      try { md = readScript(path.join(projectDir, '講稿.md')); } catch { /* 沒有講稿，或編碼不對（prep 已經擋過） */ }
      const first = Math.min(...chs.map((c) => c.cut));
      let from = 0;
      const sug = [];
      for (const x of scriptSections(md)) {
        const key = normText(x.first).slice(0, 6);
        const k = key ? cues.findIndex((c, j) => j >= from && normText(c.text).includes(key)) : -1;
        if (k < 0) continue;
        from = k + 1;
        if (cues[k].start >= first - 1e-6) sug.push({ at: `#${cues[k].n}`, name: x.title });
      }
      if (sug.length) warnings.push(`講稿有 ${sug.length} 個小節（###），plan.json 沒有 sections，觀眾只看得到章名 → 第一層加 "sections": ${JSON.stringify(sug)}（name 超過 ${SECTION.name} 字的自己縮短）`);
    }
  }
  return badges;
}

// resolvePlan 的一節：#N@詞 用字數比例估的（⚠ 推進 ctx.warnings）
function approxWordsWarning({ cues, projectRel, warnings }) {
  // #N@詞 退回字數比例估的（cueSeconds 記在 cues.approx）：一則 ⚠
  if (cues.approx?.size) {
    const list = [...cues.approx];
    const fix = cues.wordsWhy
      ? `對 rough.mp4 重轉詞級逐字稿：npx hyperframes transcribe ${projectRel}/work/rough.mp4 -d ${projectRel}/work --model small --language zh --json`
      : '詞照字幕原文挑 2–4 個字；逐字稿聽成別的字時換相鄰的詞';
    const heard = cues.words?.length ? list.slice(0, 3).map((r) => {
      const c = cues.find((x) => `#${x.n}` === String(r).replace(/@.*$/, '').replace(/e$/, ''));
      if (!c) return null;
      const said = cues.words.filter((w) => w.start < c.end && w.end > c.start).map((w) => w.text ?? w.word ?? '').join('').trim();
      return said ? `#${c.n} 逐字稿聽成「${said}」` : null;
    }).filter(Boolean) : [];
    warnings.push(`#N@詞 有 ${list.length} 個用字數比例估（${cues.wordsWhy || '詞級逐字稿在那句附近找不到這些詞'}），可能差 1 秒：${list.slice(0, 6).join('、')}${list.length > 6 ? '…' : ''}${heard.length ? `（${heard.join('；')}）` : ''} → ${fix}`);
  }
}

// resolvePlan 的一節：子母畫面（直式＝講者面板）的裁切，直式量臉在不在面板裡（回傳 pip）
function speakerPip({ pipCrop, speakerBox, speakerCenter = null, portrait, C, timed, errors, warnings }) {
  const pip = pipGeometry(pipCrop === 'auto' || errors.some((e) => e.startsWith('pipCrop')) ? 'auto' : pipCrop, speakerBox, portrait ? C : null, speakerCenter);
  // FR-041：直式上下分割時，臉要落在講者面板的 y 940–1280（字幕框在下面）
  if (portrait && speakerBox && timed.some((x) => x.pipPieces?.length)) {
    const [f0, f1] = faceInPanel(pip, speakerBox, C), [lo, hi] = C.pip.face;
    if (f0 < lo || f1 > hi) {
      const fit = pipGeometry('auto', speakerBox, C, speakerCenter), [g0, g1] = faceInPanel(fit, speakerBox, C);
      const sug = g0 >= lo && g1 <= hi && Array.isArray(pipCrop) ? `改回 "pipCrop": "auto"（${[fit.crop.x, fit.crop.y, fit.crop.w, fit.crop.h].map(Math.round).join(', ')}）`
        : `plan.json 寫 "pipCrop": [${[fit.crop.x, Math.max(0, fit.crop.y - (g0 - lo) * fit.crop.w / C.pip.box[2]), fit.crop.w, fit.crop.h].map(Math.round).join(', ')}]，再看 qc.mjs storyboard 的上下分割段`;
      warnings.push(`講者面板的臉超出 y ${lo}–${hi}（估計 y ${f0}–${f1}，字幕框在 ${C.caption.box[1]} 起）→ ${g1 - g0 > hi - lo ? '講者在畫面裡太大，面板放不下整張臉：拍遠一點，或 ' : ''}${sug}`);
    }
  }
  return pip;
}

// resolvePlan 的一節：版面節奏（⚠ 推進 ctx.warnings）
function layoutRhythmWarnings(ctx) {
  const { portrait, speakerBox, timed, voiceOut, warnings, videoDur, tm: { lead } } = ctx;
  const S = (t) => (t <= lead + 1e-6 ? 0 : t);   // 片頭封面那幾秒算進開場第一個版面
  // 053 直式：「切一半」（整張幕）和「全身」（講者滿版）進入一種至少停 12 秒、1 分鐘最多切 3 次
  if (portrait && speakerBox) {
    const total = r3(videoDur + (ctx.tail?.dur || 0));   // 片尾停留（049）的定格也是最後那個版面
    const segs = timed.map((x) => ({ id: x.id, start: S(x.start), end: x.id === ctx.tail?.id ? total : x.end, split: !!(x.opaque || x.side) }));
    ctx.portraitLayout = portraitLine(portraitRuns(segs, { total }));
    for (const f of portraitFindings(segs, { total })) warnings.push(`版面節奏（直式）：${f.msg} → ${f.fix}`);
  }
  // 027 版面節奏（lib/layout-rhythm.mjs）：有講者的橫式，開頭 30 秒字卡、半螢幕 ≥ 15 秒、子母畫面 ≥ 45 秒。
  // 大綱那一步（--outline）是 ✖；這裡是 ⚠：之後在剪輯台、修改單改過的段也量得到，但不擋 build
  if (!portrait && speakerBox) {
    const lay = timed.filter((x) => x.type !== 'media' || !x.media?.sync).map((x) => ({ id: x.id, start: S(x.start), end: x.end, mode: modeOfLayout(x.side ? 'side' : x.opaque ? 'pip' : 'overlay', x.key) }));
    // 103 每一種畫面至少停 10 秒：邊錄邊講的錄影段也算（講者不在畫面上或縮在錄影裡）
    const stay = timed.filter((x) => modeOfLayout('pip', x.key)).map((x) => ({ id: x.id, start: S(x.start), end: x.end, mode: modeOfLayout(x.side ? 'side' : x.opaque ? 'pip' : 'overlay', x.key), win: (x.pipPieces || []).length > 0 }));
    const chapters = timed.filter((x) => x.key === 'chapter').map((x) => ({ id: x.id, start: x.start, end: x.end, mode: null }));
    for (const f of [...layoutFindings(lay, { voice: voiceOut }), ...stayFindings([...stay, ...chapters], { total: videoDur, voice: voiceOut })]) warnings.push(`版面節奏：${f.msg} → ${f.fix}`);
  }
}

// 後段接著前段的素材時間往下播（差 ≤ 0.25 秒）
function continuesMedia(a, b) {
  const A = a.media, B = b.media;
  if (A.src !== B.src || !A.info?.duration) return false;
  const endOf = (it) => { const m = it.media; if (m.hold != null) return m.hold; if (m.retimeRaw) return m.retimeRaw[m.retimeRaw.length - 1].src; if (m.out != null) return m.out; return m.in + (it.end - it.start) * m.speed; };
  const startOf = (m) => (m.hold != null ? m.hold : m.retimeRaw ? m.retimeRaw[0].src : m.in);
  return Math.abs(endOf(a) - startOf(B)) <= 0.25;
}

// 片子沒切開的地方（rough 的秒數不跳）
function rollRoom(it, side) {
  const m = it.media;
  if (m.kind !== 'video') return ROLL;
  if (m.retimeRaw) return 0;   // 變速段的檔案就是這一段，前後沒有多的
  const sp = m.speed || 1;
  if (side === 'pre') return r3(m.in / sp);
  return r3((m.info.duration - m.in) / sp - (it.end - it.start));
}

// 轉場語彙（specs/010-motion-v2/design-system.md §5）：每段的進場 txIn／退場 txOut，main.mjs 照這兩個值做，--check --json 的 items[].out.tx 報出來
//   txIn ：band（疊加卡進場）｜wipe（色帶帶路擦開＋講者飛進子母畫面）｜swap（換卡不換景：背景不動，新卡在段內進場）｜push（034 上推：小節開頭，新的一頁連底色從下面推上來）
//          ｜chapter（主色色塊從左下斜擦）｜side（側推）｜fade（淡入：不透明字卡動態）｜media（素材自己的 enter）｜wipeIn（旁白段擦入）｜cut｜overlay（其他透明段，模板自己進場）
//   txOut：band（卡片收回、講者推回）｜retract（色帶反向收、子母畫面淡出）｜swap（舊卡擦掉）｜push（被下一頁頂出去）｜cover（停在完成態被下一張幕蓋過）｜chapter（章節卡自己往左擦掉、色帶帶路，露出底下的下一段；和下一段色帶擦入同一個樣子）｜hold（墊在下一段下面）
//          ｜handoff（下方字卡換卡）｜fade｜media｜wipeOut｜side｜cut｜overlay
//          ｜rise（037 直式講者上浮：上下分割結束、接著講者滿版 → 講者面板往上浮回原位蓋過資訊幕，不做色帶收回；pipMotion 決定）
export const TX_IN = ['band', 'wipe', 'swap', 'push', 'dive', 'chapter', 'side', 'fade', 'media', 'wipeIn', 'cut', 'overlay'];
export const TX_OUT = ['band', 'retract', 'rise', 'swap', 'push', 'dive', 'cover', 'hold', 'chapter', 'handoff', 'fade', 'media', 'wipeOut', 'side', 'cut', 'overlay'];
// it.prev：給模板與情境動畫選進場（host 與情境子合成 root 的 data-prev、window.__cues.segs[id].prev；contracts/motion.md §3.1）
//   speaker＝前面露講者（色帶擦開，卡從小視窗長出 P.grow）｜fullscreen＝前一段也是全畫面、同背景（換卡不換景）｜pip＝前一段是別的幕（插入素材、不透明字卡動態、章節），小視窗已在
export const PREVS = ['speaker', 'fullscreen', 'pip'];
const fsSurface = (x) => (x.type === 'custom' && x.opaque) || (x.type === 'scene' && x.scene?.family === 'fullscreen');
// 片尾 TAIL 秒內結束的色帶收回：擦出做不完、最後一格會停在擦到一半 → 不收（tailFade）：這一段延到片尾、停在完成態，main.mjs 讓整個畫面漸暗、在片尾前一格暗完
const TAIL = 1;
// 049 片尾停留：最後一段動畫到片尾（tailFade）時，講完再停 TAIL_HOLD 秒（畫面凍結在最後一格）才漸暗 FADE 秒
export const TAIL_HOLD = 0;
// 052 片尾：講完接原始錄影 TAIL_FADE 秒（不定格），畫面和聲音一起在這 TAIL_FADE 秒內淡出（作者：「結束後聲音跟畫面在一秒慢慢消失，而非畫面定格」）
export const TAIL_FADE = 1;
// 052 片尾停留時人聲最後 TAIL_VOICE_FADE 秒淡出：底片在最後一個字的尾音還沒收完的地方切掉，硬停會像聲音被剪斷
export const TAIL_VOICE_FADE = 0.2;
function assignTransitions(timed, videoDur = Infinity) {
  const byId = new Map(timed.map((x) => [x.id, x]));
  for (const b of timed) {
    const a = timed.find((x) => x.seamTo === b.id);
    b.txIn = b.type === 'media' ? 'media' : b.wipeIn ? 'wipeIn' : b.side ? 'side' : b.key === 'chapter' ? (b.fadeIn ? 'chapter' : 'cut')
      : b.opaque ? (b.fadeIn ? (fsSurface(b) ? 'wipe' : 'fade') : a && fsSurface(a) && fsSurface(b) ? 'swap' : 'cut')
      : b.lower ? 'band' : 'overlay';
    b.prev = b.txIn === 'swap' ? 'fullscreen' : b.opaque && b.txIn === 'cut' ? 'pip' : 'speaker';
  }
  for (const a of timed) {
    const next = a.seamTo ? byId.get(a.seamTo) : null;
    a.txOut = a.type === 'media' ? 'media' : a.wipeOut ? 'wipeOut' : a.chExit != null ? 'chapter' : a.holdFor ? 'hold' : a.handoff ? 'handoff' : a.coveredBy ? 'cover' : a.side ? 'side'
      : a.opaque ? (a.fadeOut ? (fsSurface(a) ? 'retract' : 'fade') : next?.txIn === 'swap' ? 'swap' : 'cut')
      : a.lower ? 'band' : 'overlay';
    if (a.txOut === 'retract' && videoDur - a.end <= TAIL + 1e-6) {
      a.txOut = 'fade'; a.tailFade = true;
      // 046：停在完成態到片尾，main.mjs 讓整個畫面漸暗（使用者：「結尾如果有動畫，應該是要全部漸暗，而不是回到原本的畫面」）
      if (a.end < videoDur) { a.end = videoDur; a.D = r3(a.end - a.start); }
    } else if (a.txOut === 'overlay' && a.type === 'custom' && videoDur - a.end <= TAIL + 1e-6) {
      a.tailFade = true;   // 118 疊在講者身上的動畫也一樣停在完成態，跟著整個畫面漸暗（以前講完那一刻直接不見）
      if (a.end < videoDur) { a.end = videoDur; a.D = r3(a.end - a.start); }
    }
  }
}

// 101：這一段的底色要幾秒才進場完（小視窗等它進場完才淡入）；秒數和 main.mjs 畫的進場一樣
//   錄影段＝素材自己的進場（ENTER）｜從錄影擦入＝WIPE｜色帶擦開（章節之後）＝CH_OUT（＝ V2TX.wipe）｜淡入＝FADE｜其他（硬切、接上一段）＝0
function bgSettle(a) {
  if (a.type === 'media') return ENTER[a.enterFx] || 0;
  if (a.wipeIn) return WIPE;
  if (!a.fadeIn) return 0;
  return a.txIn === 'wipe' ? CH_OUT : a.txIn === 'fade' ? FADE : 0;
}

// 子母畫面每個片段的進場（fly／fade／none）與出場（layer／fade／none）（spec FR-022、FR-026）
function pipMotion(timed, { tm, voiceOut, punches = [], portrait = false, videoDur = Infinity }) {
  const frame = 1 / FPS;
  const all = timed.flatMap((a) => (a.pipPieces || []).map((p) => ({ a, p })));
  const near = (x, y) => Math.abs(x - y) <= 0.001 + 1e-9;
  const isJoin = (t) => tm.joinsOut.some((j) => Math.abs(j - t) < 1e-3);
  // 這一刻講者是不是滿版（沒被整張幕蓋住、不是只有聲音、沒有側邊欄、沒有 punch 放大）
  const speakerFull = (t) => t >= 0
    && !timed.some((x) => x.opaque && x.start <= t + 1e-9 && t < x.end - 1e-9)
    && !voiceOut.some(([s, e]) => t >= s - 1e-9 && t < e)
    && !timed.some((x) => x.side && x.start <= t + 1e-9 && t < x.end - 1e-9)
    && !punches.some((p) => t >= p.a - 1e-9 && t < p.b);
  // r7（作者：「右下的人不需要漸隱」）：剪接點落在兩段之間時，接點到下一段起點那一小片（< PIP_MIN）被濾掉，兩段的小視窗差 1 格
  //   就變成淡出再淡入 → 下一段的片段往前接到接點（data-media-start 跟著往前；接點之後就是下一段的畫面），當成接續
  for (const { a, p } of all) {
    const q = all.find((x) => x.a !== a && isJoin(x.p.e) && p.s > x.p.e + 1e-9 && p.s - x.p.e < PIP_MIN && !all.some((y) => y.p !== p && y.p.s >= x.p.e - 1e-9 && y.p.s < p.s));
    if (q) { const d = r3(p.s - q.p.e); p.s = q.p.e; p.ms = r3(p.ms - d); }
  }
  for (const { a, p } of all) {
    const pieces = a.pipPieces, last = p === pieces[pieces.length - 1];
    const before = all.find((q) => q.a !== a && near(q.p.e, p.s));
    if (before) {
      p.enter = 'none';
      // 從上一段接過來：錄影段的小視窗在錄影裡（media.mjs pipShift），位置不同就滑過去（main.mjs）
      const [x0, y0] = before.a.media?.pipShift || [0, 0], [x1, y1] = a.media?.pipShift || [0, 0];
      if (x0 !== x1 || y0 !== y1) p.slideFrom = [x0, y0];
    } else if (p.s > a.start + 1e-3 && isJoin(p.s)) p.enter = 'none';
    else if (a.headStart && near(p.s, a.start)) p.enter = 'none';   // 052 片頭：講者第 0 格就在面板裡
    // 甩鏡、斜躺擺平進場的錄影段：小視窗原地淡入（講者整張飛過去會蓋住進場）
    else if (p.e - p.s >= PIP_FLY_MIN - 1e-9 && speakerFull(r3(p.s - frame)) && !(near(p.s, a.start) && ['whip', 'tilt'].includes(a.enterFx))) p.enter = 'fly';
    else {
      p.enter = 'fade';
      // 101（作者 ppa-01-1 r6 s0207、x0509：「子母畫面應該是等到底色都渲染出來時才會出現」）：
      //   在這一段起點原地淡入的小視窗，等這一段的底色進場完（從錄影擦入、章節後色帶擦開、素材自己的進場、淡入）才淡入
      const wait = near(p.s, a.start) ? bgSettle(a) : 0;
      if (wait > 0 && p.e - p.s - wait >= PIP_MIN - 1e-9) { p.s = r3(p.s + wait); p.ms = r3(p.ms + wait); }
    }
    p.exitDur = 0;
    if (all.some((q) => q.a !== a && near(q.p.s, p.e))) p.exit = 'none';
    else if (!last && isJoin(p.e)) p.exit = 'none';
    else if (last && a.pipCut) p.exit = 'none';
    else if (last && a.pipExit) { p.exit = 'fade'; p.exitDur = a.pipExit; }
    // 037 講者上浮（直式）：這一段結束後講者是滿版 → 講者面板往上浮回原位（main.mjs），資訊幕不收、被面板蓋過去。
    //   片尾 TAIL 秒內結束的段不做（畫面要停在完成態）；錄影段只接預設的淡出（slide／zoom／whip 照舊）
    else if (portrait && last && near(p.e, a.end) && a.fadeOut && !a.tailFade && videoDur - a.end > TAIL + 1e-6
      && (a.type === 'media' ? a.exitFx === 'fade' : a.txOut === 'retract')
      && p.e - p.s >= PIP_RISE_MIN - 1e-9 && speakerFull(r3(p.e + frame))) {
      p.exit = 'rise';
      if (a.type === 'media') a.exitFx = 'cut'; else a.txOut = 'rise';
      a.riseOut = true;
    }
    else if (last && near(p.e, a.end) && a.fadeOut) p.exit = 'layer';
    else { p.exit = 'fade'; p.exitDur = PIP_FADE; }
  }
}

// 結尾配樂的實際起播點與長度（len＝配樂檔長度；specs/contracts/sfx.md §6.2）
export function outroClip(outro, len, finalDur) {
  if (!outro?.music || !(len > 0)) return null;
  const aligned = len >= outro.span - 1e-3 ? 'from' : 'end';
  const at = aligned === 'from' ? outro.start : r3(Math.max(0, finalDur - len));
  const dur = r3(aligned === 'from' ? outro.span : Math.min(len, finalDur));
  return { at, dur, from: 0, aligned, fadeIn: r3(Math.min(outro.fadeIn, dur / 3)), fadeOut: r3(Math.min(outro.fadeOut, dur / 3)), gain: outro.gain, len: r3(len) };
}

// 「結尾配樂：…」那一行（原文 specs/contracts/cli-005.md §3.4）
export function outroLine(outro, clip) {
  // 沒寫 outro（沒人決定過）也印一行：停點回報貼這行，使用者才知道可以配片尾配樂
  if (!outro) return '結尾配樂：沒配（預設不配；每一集都配：node shared/template/tools/music.mjs outro <曲名>；只配這一集：build.mjs --set "outro.music=<曲名>"，從結語金句講完那一句起播再加 outro.from=#N；確定不配：--set outro.music=none）';
  if (!outro.music) return '結尾配樂：這一集不配（outro.music 寫了 null，或 outro 沒寫曲名、工作區也沒有預設）';
  if (!clip) return null;
  const credit = outro.credit ? `；這首要在影片說明欄標示出處：${outro.credit}` : '';
  const name = outro.source === '工作區預設' ? `${outro.music}（工作區預設）` : `${outro.music} `;
  if (clip.aligned === 'end') return `結尾配樂：${name}只有 ${clip.len.toFixed(1)} 秒，比${outro.auto ? `片尾最後 ${OUTRO_AUTO} 秒短（沒寫 outro.from）` : ` outro.from（${outro.from}，${fmt(outro.start)}）到片尾的 ${outro.span.toFixed(1)} 秒短`}，改從 ${fmt(clip.at)} 起播、對齊片尾${credit}`;
  const why = outro.auto ? `沒寫 outro.from，只播片尾最後 ${OUTRO_AUTO} 秒；要從結語金句講完那一句起播：build.mjs --set "outro.from=#N"；` : '';
  return `結尾配樂：${name}從 ${fmt(clip.at)} 起播 ${clip.dur.toFixed(1)} 秒（${why}淡入 ${String(+clip.fadeIn.toFixed(2))} 秒、淡出 ${String(+clip.fadeOut.toFixed(2))} 秒，比人聲小 ${(-outro.relDb).toFixed(1)} dB${clip.boost > 0 ? `；播的這一段比整首小聲，已補 ${clip.boost} dB` : ''}）${credit}`;
}

// --check --json 的 items：時間換回 rough.mp4 的秒數（剪輯台用 rough.mp4 的時間軸）。
// end＝plan.json 寫的迄點（剪輯台拖邊緣用這個）；shownEnd＝畫面上實際停到哪裡（自動延長或提早收時才有）
// 一顆音效給 --check --json：at（開始響，rough 秒數）、dur（只播一段時）；065 key＝edit.sfxAdjust 用的 id、base＝沒拖之前檔案的起點（rough）、len＝裁之前能播幾秒
const jsonCue = (c, back) => ({ name: c.name, at: back(c.at), volume: c.volume, db: c.volume > 0 ? +(20 * Math.log10(c.volume)).toFixed(1) : null, ...(c.dur > 0 ? { dur: c.dur } : {}),
  ...(c.key ? { key: c.key, base: back(c.base ?? c.at) } : {}), ...(c.len != null ? { len: c.len } : {}) });
export function jsonItems(res) {
  const tm = res.tm;
  const back = (t, end) => (!tm || tm.identity ? r3(t) : end ? tm.unmapEnd(t) : tm.unmapStart(t));
  return res.items.map((it) => {
    const o = {
      id: it.id, type: it.type, label: it.label, start: back(it.start), end: back(it.planEnd ?? it.end, true),
      sfx: [it.sfx, ...(it.sfxExtra || [])].filter(Boolean).map((c) => jsonCue(c, back)),
      ...(it.sfxOff ? { sfxOff: it.sfxOff.map((c) => jsonCue(c, back)) } : {}),   // 120 使用者刪掉的那幾顆
      warnings: it.warnings.length,
    };
    // 畫面上實際停到哪裡（下方字卡換卡、接不透明幕時會自動延長或提早收）；和 end 一樣時不寫
    if (it.planEnd != null && Math.abs(it.planEnd - it.end) > 1e-3) o.shownEnd = back(it.end, true);
    if (it.type === 'media') { o.src = it.media.src; o.enter = it.media.enter; o.exit = it.media.exit; o.volume = it.media.volume; o.kind = it.media.kind; o.pip = !!it.pip; }   // pip：這段要不要講者小視窗（055 Q1：橫式預設不要；qc.mjs F2 照這個判）
    const layout = it.side ? 'side' : it.opaque && it.pipPieces?.length ? 'pip' : it.opaque ? 'full' : 'overlay';
    const lists = Object.values(it.resolved?.listTimes || {}).flat().filter(isNum).map((t) => r3(it.start + t)).sort((a, b) => a - b);
    return {
      id: o.id, type: o.type, label: o.label,
      key: it.type === 'scene' ? (it.scene.dir ? path.basename(it.scene.dir) : it.scene.key) : it.type === 'fx' ? it.fxDef.id : it.type === 'custom' ? path.basename(String(it.seg.src ?? '')) : it.media.src,
      family: it.type === 'scene' ? it.scene.family : it.type,
      layout, layoutZh: (res.format === 'portrait' ? LAYOUT_ZH_PORTRAIT : LAYOUT_ZH)[layout], opaque: !!it.opaque,
      ...o,
      out: {
        start: r3(it.start), end: r3(it.end), lists,
        annotations: it.type === 'media' ? (it.mediaReport?.json ?? null) : null,
        pip: (it.pipPieces || []).map((p) => ({ start: r3(p.s), end: r3(p.e), enter: p.enter ?? 'fade', exit: p.exit ?? 'layer' })),
        pipShift: it.media?.pipShift ?? null,
        wipe: { in: !!it.wipeIn, out: !!it.wipeOut, preroll: it.preroll || 0, postroll: it.postroll || 0 },
        refs: it.cueRefs || {},
        tx: { in: it.txIn ?? 'cut', out: it.txOut ?? 'cut', prev: it.prev ?? 'speaker' },
        wide: !!it.wide, badgeBox: it.badgeBox ?? null,
        // 061 錄影畫面框 [x, y, w, h]：套了框的錄影段、全寬段才有（沒設定時沒有這個鍵）
        ...((it.type === 'media' ? it.media?.frame?.win : it.wide && res.screenFrame?.win) ? { frame: it.type === 'media' ? it.media.frame.win : res.screenFrame.win } : {}),
      },
    };
  });
}

// --check --json 第一層的新欄位（schema 2，specs/contracts/check-json.md §2）；clip＝outroClip() 的結果（沒量長度時 null）
export function jsonTop(res, { clip = null } = {}) {
  const tm = res.tm;
  const back = (t, end) => (!tm || tm.identity ? r3(t) : end ? tm.unmapEnd(t) : tm.unmapStart(t));
  const span = (u, extra = {}) => ({ start: back(u.start), end: back(u.end, true), outStart: r3(u.start), outEnd: r3(u.end), len: r3(u.end - u.start), ...extra });
  const b = res.sfxBudget;
  return {
    rhythm: res.rhythm ?? 'continuous',
    theme: res.theme ?? 'light',
    voiceUncovered: (res.voiceGaps || []).map((g) => span(g, { level: g.level })),
    uncovered: (res.uncovered || []).map((u) => span(u)),
    chapters: (res.chapters || []).map((c) => ({ id: c.id, kind: c.kind ?? 'chapter', num: c.num ?? '', cue: c.cue, title: c.title, start: back(c.start), end: back(c.end, true), outStart: r3(c.start), outEnd: r3(c.end), gap: c.gap, placement: c.placement, captionsClipped: c.captionsClipped,
      badge: (c.badge || []).map(([a, b]) => [back(a), back(b, true)]), outBadge: (c.badge || []).map(([a, b]) => [r3(a), r3(b)]) })),
    sfxCount: b?.count ?? {},
    sfxBudget: b ? {
      perMinuteAvg: b.perMinuteAvg,
      over: b.over.map((x) => ({ ...x, cues: x.cues.map((c) => ({ ...c, at: back(c.at) })) })),
      dense: b.dense,
      loud: b.loud.map((x) => ({ ...x, at: back(x.at) })),
    } : { perMinuteAvg: 0, over: [], dense: [], loud: [] },
    // 076 剪輯台的片尾配樂：outStart／outEnd（完成影片秒數，含片尾卡那幾秒）、fadeIn／fadeOut（秒）、relDb（比人聲大幾 dB，負＝小）、auto（沒寫 outro.from）
    outro: res.outro?.music && clip ? { music: res.outro.music, start: back(clip.at), dur: clip.dur, aligned: clip.aligned,
      outStart: clip.at, outEnd: r3(clip.at + clip.dur), fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, relDb: res.outro.relDb ?? null, auto: !!res.outro.auto } : null,
    // 情緒點（plan.json moods，023）：i＝moods 的第幾個；at＝rough.mp4 秒數；sfx＝最後出聲的音效（被取捨拿掉的是 null，dropped 寫原本那顆）
    moods: (res.moods || []).map((m) => ({ i: m.i, kind: m.kind, at: back(m.event), outAt: r3(m.event), sfx: m.sfx?.name ?? null, dropped: m.sfx ? null : m.dropped, off: !!m.off,
      zoom: !!(res.zooms?.list || []).find((z) => z.i === m.i), cue: m.sfx ? jsonCue(m.sfx, back) : null, ...(m.sfxOff ? { cueOff: jsonCue(m.sfxOff, back) } : {}) })),   // 065 cue＝那一顆音效（剪輯台畫方塊、拖曳用）
  };
}

export function formatReport(res, { videoDur, tail = [] } = {}) {
  const lines = ['id｜情境｜起–迄｜長度｜音效時間｜警告'];
  for (const it of res.items) {
    let s = it.sfx ? `${it.sfx.name} ${fmt(it.sfx.at)}` : it.sfxDropped ? `（${it.sfxDropped.name} 已拿掉）` : '—';
    const cnt = {};
    for (const c of it.sfxExtra || []) cnt[c.name] = (cnt[c.name] || 0) + 1;
    const ex = Object.entries(cnt).map(([n, k]) => `＋${n}×${k}`).join(' ');
    if (ex) s += ` ${ex}`;
    const notes = [];
    if (it.handoff) notes.push(`換卡到 ${it.handoff}`);
    if (it.coveredBy) notes.push(`停在完成態，被 ${it.coveredBy} 蓋過`);
    if (it.seamTo) notes.push(`接縫不淡到 ${it.seamTo}`);
    if (it.chapterNote) notes.push(it.chapterNote);
    notes.push(...(it.notes || []));
    const refs = Object.keys(it.cueRefs || {});
    if (refs.length) notes.push(`綁句 ${refs.length} 個（${refs.join('、')}）`);
    const tm = res.tm;
    if (tm && !tm.identity) notes.push(`rough ${fmt(tm.unmapStart(it.start))}–${fmt(tm.unmapEnd(it.end))}${it.cutTrim ? `，cuts 剪掉 ${it.cutTrim}s` : ''}`);
    if (it.media) {
      const m = it.media;
      if (m.kind === 'video' && !m.retime) notes.push(`素材 ${m.in}s 起${m.speed !== 1 ? ` ×${m.speed}` : ''}${m.volume != null ? `、原聲 ${m.volume}dB` : ''}`);
      if (m.hold != null) notes.push(`定格 素材第 ${m.hold}s`);
      if (it.mediaReport?.summary) notes.push(it.mediaReport.summary);
      if (it.enterFx && it.enterFx !== 'fade') notes.push(`進場 ${it.enterFx}`);
    }
    if (it.pipNote) notes.push(it.pipNote);
    lines.push(`${it.id}｜${it.label}｜${fmt(it.start)}–${fmt(it.end)}｜${it.D}s｜${s}｜${it.warnings.length ? `⚠ ${it.warnings.length}` : '—'}${notes.length ? `（${notes.join('；')}）` : ''}`);
  }
  if (res.tm?.lead) lines.push(`片頭封面 ${res.tm.lead}s（停 ${res.edit.cover.hold}s${res.edit.cover.fade ? `、漸隱 ${res.edit.cover.fade}s` : '、不漸隱'}），之後才開始有聲音：字幕、動畫、章節的時間都往後 ${res.tm.lead}s`);
  if (res.tm && !res.tm.identity) {
    const cut = r3(res.tm.cuts.reduce((s, [a, b]) => s + b - a, 0));
    const st = res.tm.stretch || [], grow = r3(st.reduce((s, x) => s + x.len - (x.to - x.from), 0));
    lines.push(`影片長度 ${fmt(res.outDur)}（${res.outDur}s）＝ ${res.tm.lead ? `片頭封面 ${res.tm.lead}s ＋ ` : ''}rough.mp4 ${res.roughDur}s − cuts ${cut}s（${res.tm.cuts.length} 段）${st.length ? `${grow >= 0 ? '＋' : '−'} 補錄變長短 ${Math.abs(grow)}s（${st.length} 句，畫面照比例變速）` : ''}；上表時間是完成影片的秒數（rough.mp4 的秒數寫在括號）`);
  } else if (videoDur != null) lines.push(`影片長度 ${fmt(videoDur)}（${videoDur}s）`);
  if (res.ending?.dur > 0) lines.push(`片尾卡 ${res.ending.dur}s 接在影片後面：完成影片總長 ${fmt(res.finalDur)}（${res.finalDur}s）`);
  if (res.portraitLayout) lines.push(`版面（直式）：${res.portraitLayout}（切一半、全身各至少停 12 秒，1 分鐘最多切 3 次）`);
  if (res.tail) lines.push(`片尾：${res.tail.id ? `最後一段動畫（${res.tail.id}）停在完成態，` : ''}講完${res.tail.live === false ? `最後一格定格 ${res.tail.dur}s（接不上原始錄影；人聲最後 ${res.tail.voiceFade}s 淡出）` : res.tail.avail < res.tail.dur ? `接原始錄影 ${res.tail.avail}s（錄影到這裡就沒了，剩下的定格）` : `接原始錄影 ${res.tail.dur}s（不定格）`}，畫面和聲音一起在 ${res.tail.fade}s 內淡出：完成影片總長 ${fmt(res.finalDur)}（${res.finalDur}s）；要自己決定怎麼收就在剪輯台設片尾淡出（edit.fadeOut）`);
  // 節奏與沒有畫面的區間（原文 specs/contracts/cli-002.md §1.3）
  lines.push(res.rhythm === 'spaced'
    ? '節奏：spaced（留露臉空檔：開場前 30 秒最多一張、兩段之間至少露臉 3 秒）'
    : '節奏：continuous（連續覆蓋：每段講解都要有畫面；要留露臉空檔就在 plan.json 寫 "rhythm": "spaced"）');
  const unc = res.uncovered || [];
  if (!unc.length) lines.push(`沒有畫面的區間（> ${UNCOVERED_MIN.toFixed(1)}s）：無`);
  else {
    const tm = res.tm, cutOn = tm && !tm.identity;
    const tot = unc.reduce((s, u) => s + u.len, 0);
    const pct = res.spokenLen > 0 ? ((tot / res.spokenLen) * 100).toFixed(1) : '0.0';
    lines.push(`沒有畫面的區間（> ${UNCOVERED_MIN.toFixed(1)}s）：${unc.map((u) => `${fmt(u.start)}–${fmt(u.end)}（${u.len.toFixed(2)}s）${cutOn ? `（rough.mp4 ${fmt(tm.unmapStart(u.start))}–${fmt(tm.unmapEnd(u.end))}）` : ''}`).join('、')}；共 ${tot.toFixed(2)}s，佔講解 ${pct}%`);
  }
  for (const [a, b] of res.voiceOnly || []) {
    const gap = (res.voiceGaps || []).filter((g) => g.start < (res.tm ? res.tm.map(b) : b) && g.end > (res.tm ? res.tm.map(a) : a));
    lines.push(`只有聲音（rough.mp4 ${fmt(a)}–${fmt(b)}，${r3(b - a)}s）：${gap.length ? `${gap.map((g) => `${g.level === 'error' ? '✖' : '⚠'} ${fmt(g.start)}–${fmt(g.end)}`).join('、')} 沒被蓋住` : '已被 media 段或全畫面蓋住，子母畫面自動不顯示'}`);
  }
  const fits = res.items.filter((x) => x.media?.fits?.length), still = res.items.filter((x) => x.media?.still);
  const kept = res.items.filter((x) => x.media?.kept?.length);
  const lives = res.items.filter((x) => x.media?.lives?.length);
  if (lives.length) lines.push(`紅框對畫面 ${lives.reduce((n, x) => n + x.media.lives.length, 0)} 次（畫面換好才畫、換掉或疊化前收完）：${lives.map((x) => `${x.id} ${x.media.lives.map((v) => `第 ${v.i + 1} 框${v.why}`).join('、')}`).join('；')}`);
  if (kept.length) lines.push(`紅框收進畫面裡 ${kept.reduce((n, x) => n + x.media.kept.length, 0)} 個（本來貼到或超出錄影邊）：${kept.map((x) => `${x.id} ${x.media.kept.join('、')}`).join('；')}`);
  const over = res.items.filter((x) => x.media?.over?.length);
  if (over.length) lines.push(`紅框寫了 "fit": false、線上壓到東西 ${over.reduce((n, x) => n + x.media.over.length, 0)} 個：${over.map((x) => `${x.id} 第 ${x.media.over.map((v) => v + 1).join('、')} 框`).join('；')} → 看 qc.mjs marks 的總表：是滑鼠游標就沒事，不是就拿掉 "fit": false`);
  if (fits.length) lines.push(`紅框自動貼齊 ${fits.reduce((n, x) => n + x.media.fits.length, 0)} 個（壓到字、貼太緊的往外或往內移到留白均勻）：${fits.map((x) => `${x.id} 第 ${x.media.fits.map((v) => v.i + 1).join('、')} 框`).join('；')}`);
  if (still.length) lines.push(`推近不到 1.25 倍，改成全畫面不動（看不出變大、只會晃）：${still.map((x) => x.id).join('、')}`);
  const chHolds = (res.holds || []).filter((x) => x.pct != null);
  if (chHolds.length) lines.push(`換章前自動定格 ${chHolds.length} 處（講完有伸手、扶眼鏡這類大動作，停在講完那一格到章節卡蓋滿）：${chHolds.map((x) => x.id).join('、')}`);
  if (res.chapterGaps?.length) {
    const g = res.chapterGaps.map((x) => x.gap), bad = res.chapterGaps.filter((x) => x.gap < CH_SFX_MIN - 1e-6);
    lines.push(`換章間隔：${g.length} 張章節卡，人聲講完到換章音效 ${Math.min(...g).toFixed(2)}–${Math.max(...g).toFixed(2)} 秒${bad.length ? `；⚠ ${bad.map((x) => x.id).join('、')} 不到 ${CH_SFX_MIN} 秒` : `（都 ≥ ${CH_SFX_MIN} 秒）`}`);
  }
  // 只是告知（不用改）：逐字稿給的時間落在停頓裡的 #N@詞，已經對到開口（lib/time.mjs onVoice）
  if (res.voiceMoved?.length) lines.push(`綁詞對準開口：${res.voiceMoved.length} 個 #N@詞 原本落在停頓裡（那一刻沒在說話），已移到開口那一刻：${res.voiceMoved.slice(0, 6).join('、')}${res.voiceMoved.length > 6 ? '…' : ''}`);
  if (res.globals?.sideLine) lines.push(res.globals.sideLine);
  if (res.sfxBudget) lines.push(...res.sfxBudget.lines);
  // 轉場與主題（design-system.md §5、§10；每段的值在 --check --json 的 items[].out.tx）
  const txCount = (k, v) => res.items.filter((it) => it[k] === v).map((it) => it.id);
  const txParts = [['txIn', 'wipe', '色帶擦開'], ['txIn', 'swap', '換卡不換景'], ['txIn', 'push', '上推'], ['txIn', 'dive', '穿窗'], ['txOut', 'retract', '色帶收回'], ['txOut', 'rise', '講者上浮'], ['txIn', 'band', '疊加卡'], ['txIn', 'chapter', '章節擦入']]
    .map(([k, v, zh]) => [zh, txCount(k, v)]).filter(([, ids]) => ids.length).map(([zh, ids]) => `${zh} ${ids.length}（${ids.join('、')}）`);
  lines.push(`轉場：${txParts.join('；') || '無'}｜主題：${res.theme === 'dark' ? '暗色（theme: "dark"）' : '亮色'}${res.style ? `｜風格包：${res.style}` : ''}`);
  if (res.captionStyle) lines.push(`字幕樣式：${describeCaptionStyle(res.captionStyle)}（${res.captionFrom === 'plan' ? '這一集 plan.json captionStyle' : '預設 shared/setting.json captions'}）`);
  if (res.captionMarks?.length || res.captionWords?.length) lines.push(`重點字幕：${describeCaptionMarks(res.captionMarks || [], res.captionWords || [])}`);
  if (res.screenFrame) lines.push(frameLine(res.screenFrame));
  if (res.screenBg) lines.push(`錄影四周：${res.screenBg === 'white' ? '白底' : '黑底'}（${res.screenBgFrom === 'plan' ? '這一集 plan.json screenBg' : res.screenBgFrom === 'setting' ? '預設 shared/setting.json screenBg' : '預設；換白底：brand.mjs screen-bg white'}）`);
  lines.push(...tail.filter(Boolean));
  return lines.join('\n');
}

