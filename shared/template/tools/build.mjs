#!/usr/bin/env node
/**
 * 主合成產生器：plan.json ＋ rough.srt ＋ rough.mp4 → projects/<專案>/work/hyperframes/（HyperFrames 專案）
 *
 *   node shared/template/tools/build.mjs --project projects/<專案>          產生整個專案（預設 plan=work/hyperframes/plan.json、
 *                                                     srt=work/rough.srt、video=work/rough.mp4、out=work/hyperframes，都在專案資料夾裡）
 *   node shared/template/tools/build.mjs --project projects/<專案> --check  只檢查 plan.json，不寫檔（分鏡定稿後先跑；只會寫偵測快取 work/hyperframes/.cache/）
 *   node shared/template/tools/build.mjs --project projects/<專案> --check --json
 *                                                     同上，stdout 只印一個 JSON（剪輯台讀；時間都是 rough.mp4 的秒數，格式見 USAGE-reference.md R2.6）
 *   node shared/template/tools/build.mjs --list [--json] 印出 18 情境＋40 字卡動態的 key、何時用、slots 與上限，以及插入素材（type: "media"）的欄位
 *   node shared/template/tools/build.mjs --project projects/<專案> --scaffold
 *                                                     產生 work/分鏡素材/（共用.md、語意.md＋每份 chNN.md）：字幕編號、章節、情境對照、每種情境的寫法；順便在背景預先處理底片。
 *                                                     分份照字數：有 ## 照章切，一份最多約 2,000 字（去標點），不到 600 字的份併到相鄰那份（shared/style.md「分章」）
 *   node shared/template/tools/build.mjs --project projects/<專案> --map ch03   第一回合：驗 work/drafts/ch03.map.md（語意地圖，一組句子一行：句號範圍 | 語意 | 級 | 在講什麼 | 特徵或 A 的理由）；
 *                                                     全片校正通過後再跑，印每一行可以用的模板（照語意縮好的）
 *   node shared/template/tools/build.mjs --project projects/<專案> --map-merge   合併各份地圖成 work/分鏡素材/語意地圖.md，主代理全片校正（A 名單、視覺語言.md、統一標法）；通過才印第二回合的派工
 *   node shared/template/tools/build.mjs --project projects/<專案> --design-status   內容設計動畫做到哪：每段「還沒動手／腳本寫好／動畫做了、audit 過沒」；空白畫布超過 20 分鐘沒進度就印重派的派工訊息
 *   node shared/template/tools/build.mjs --project projects/<專案> --design-canvas s0105   內容設計動畫的空白畫布不見了就補一份（已經有內容的不動；好幾段用逗號）；加 --reset＝這一段從頭重做：舊的動畫檔、鏡位腳本備份到 work/designs/.old/，畫布換回空白
 *   node shared/template/tools/build.mjs --project projects/<專案> --outline ch03   讀 work/drafts/ch03.outline.md（一段一行：id | from | to | 模板 | 在講什麼 | 候選構想），檢查段長、相鄰模板、接縫、候選數量，產生要填的草稿骨架 work/drafts/ch03.json（填過的段留著）
 *   node shared/template/tools/build.mjs --project projects/<專案> --check-draft work/drafts/ch03.json   只驗一份草稿（不受別章影響）
 *   node shared/template/tools/build.mjs --project projects/<專案> --merge-drafts   合併 work/drafts/ch*.json 成 plan.json 的 scenes，寫內容設計動畫的派工資料（work/briefs/）；
 *                                                     草稿的 at: auto 用字幕補成 #N@詞、中文圖示換英文；通過又沒有要先寫的鏡位腳本就接著產生分鏡表（同 --storyboard，停在停點 ③；--no-storyboard 不接）
 *   node shared/template/tools/build.mjs --project projects/<專案> --storyboard [--only s05,s12]   build＋截圖＋產生 work/storyboard.md，停在停點 ③
 *   node shared/template/tools/build.mjs --project projects/<專案> --apply-storyboard [--said "使用者原話"]   把網頁改的字、音效、金句套回 plan.json，記 ③ 通過
 *   node shared/template/tools/build.mjs --project projects/<專案> --review   build＋audit＋完成態拼圖，停在停點 ④（預覽不 render；內容沒變的段沿用上次的量測和截圖；--no-reuse 全部重做；--prerender 順便在背景先 render）
 *   node shared/template/tools/build.mjs --project projects/<專案> --autofix [--only s05,s12]
 *                                                     工具知道答案的 ⚠／✖ 自動改進 plan.json（文字對時、小重疊、清單第一項比標題早、≤ 3 秒的空檔、停留太短、音效太密；
 *                                                     一處一處試、重跑檢查，沒有變好就退回；改之前備份 plan.json.bak-autofix-<時間>）。--merge-drafts、--apply-storyboard 會自動跑；
 *                                                     回饋輪只修自己這輪改的段：加 --only（別段是使用者在剪輯台改過的，不能動）。--keep-sfx s05：這幾段的音效不拿掉
 *   --table：--check、build 印完整的逐段表（超過 30 段預設省略）
 *   node shared/template/tools/build.mjs --project projects/<專案> --test 41,4
 *                                                     另外產生 compositions/test-clip.html：41 秒起的 4 秒
 *                                                     （再到 work/hyperframes 跑 npx hyperframes render -c compositions/test-clip.html --quality draft）
 *   node shared/template/tools/build.mjs --project projects/<專案> --test 41,4 --nocaps
 *                                                     再產生 compositions/final-nocaps.html（整支、不燒字幕）和 final-nocaps.srt（畫面上實際顯示的時間）：
 *                                                     deliver.mjs --no-captions 用（render -c compositions/final-nocaps.html）
 *   node shared/template/tools/build.mjs --project projects/<專案> --capcut
 *                                                     另外產生剪映素材的合成：每段一支 compositions/capcut-<段>.html（透明底、沒有字幕與主軌聲音）
 *                                                     和主軌 compositions/capcut-main.html，清單寫 work/hyperframes/capcut.json（render 交給 capcut.mjs）
 *   node shared/template/tools/build.mjs --force      覆寫手改過的產生檔
 *   node shared/template/tools/build.mjs --project projects/<專案> --reencode   底片（assets/rough.mp4）壞了：重新編碼
 *   底片要重新編碼時走背景工作（work/.jobs/prepare.*，同時只有一條在寫）：前景最多等 --wait <秒>（預設 540），超過結束碼 75，再跑一次同一條會接著等
 *   node shared/template/tools/build.mjs --no-loudnorm  重新編碼底片時不做人聲響度標準化（預設調到 −14 LUFS、true peak ≤ −1 dBTP）
 *   node shared/template/tools/build.mjs --no-declick   重新編碼底片時不在剪接點（work/cutpoints.json）做 15 ms 微淡化
 *   node shared/template/tools/build.mjs --project projects/<專案> --spec key-point   查字卡或模板的寫法（欄位、限制；一次查好幾個用逗號：--spec key-point,x-scene）
 *   node shared/template/tools/build.mjs --project projects/<專案> --icons 手機,雲端    查圖示名稱
 *   node shared/template/tools/build.mjs --project projects/<專案> --pics 手機,雲端     查圖庫（常用物件的線稿，附使用時機）；--pics 不帶詞印目錄、--pics <類別> 印那一類
 *   node shared/template/tools/build.mjs --project projects/<專案> --words 28-41       看這幾句的字幕與逐字稿（挑 @詞 用）
 *   node shared/template/tools/build.mjs --project projects/<專案> --show s05,x03      只看這幾段的 plan（不用整份讀 plan.json）
 *   node shared/template/tools/build.mjs --project projects/<專案> --show 1:15        也收時間（1:15、1:15.2、75＝完成影片第幾秒）：先印那一秒所在的段（和 --check 報告的「起–迄」同一套），再印那一段
 *   node shared/template/tools/build.mjs --project projects/<專案> --set "theme=dark;look.slim=0.6"
 *                                                     只改 plan.json 第一層的設定（每次重新讀檔、只動這幾個鍵、照原本的縮排寫回），印「✓ plan.json：theme＝dark（原本 light）」和下一步：
 *                                                     theme（light／dark）、style（風格包名稱：shared/template/styles/ 或 styles-local/ 的資料夾名）、format（portrait／landscape）、speakerSide（left／center／right）、
 *                                                     chapterBadge（true／false）、chapterMap（true／false：每個 01 章節轉場換成本集地圖）、look（off）、look.color（0–1）、look.slim（0–1.2）、look.beauty（0–1）、look.belly（0–1：瘦小腹）、
 *                                                     bed.music（曲庫的曲名；none＝這一集不配）、bed.volume（−40～+6 dB，0＝曲庫檔原本的音量、−40＝靜音）、outro.from（#N）、outro.music（曲名；none＝不配）、
 *                                                     captionMarks（重點字幕的句號，逗號隔開，例 --set "captionMarks=#6,#7@關鍵詞,#13"：#N＝這一則字幕用主色底的重點樣式、#N@詞＝只有那幾個字；整份換掉；全部拿掉用 --unset captionMarks）、
 *                                                     screenFrame.scale（錄影畫面框：橫式錄影、圖片段縮到畫面的幾倍，0.6–1 或 auto＝照字幕量到剛好不碰到）、screenFrame.inset（角標、子母畫面離框邊幾 px，0–80，預設 24），
 *                                                     例 --set "screenFrame.scale=0.88;screenFrame.inset=24"；拿掉用 --unset screenFrame（回到 shared/setting.json 的預設，沒有預設＝不加框）。
 *                                                     鍵或值不對 ✖ 並列出能寫的。還沒有 plan.json 時 theme、style、format、look* 會先建 { "version": 1 } 再寫
 *   node shared/template/tools/build.mjs --project projects/<專案> --unset "style;format"   拿掉這幾個設定（回到預設）；另外收 bed、outro、captionStyle、screenFrame（整個拿掉：回到工作區預設）
 *   錄影畫面框（plan.json screenFrame）：這一集沒寫、shared/setting.json 有 screenFrame 時，build（不是 --check）第一次把解析好的值（auto 寫成量到的數字）記進 plan.json；
 *                                                     build／--check 的摘要印「錄影畫面框：縮到 N%…」；字幕改了、框會疊到字幕時 ⚠ 並印重新量測的指令
 *   node shared/template/tools/build.mjs --project projects/<專案> --to-design s05,s12
 *                                                     把這幾段換成內容設計動畫（拿掉模板與欄位，先備份 plan.json）、補 work/briefs/、驗收次數歸零、build，印派工那一行；
 *                                                     已經是內容設計動畫的段不重做
 *   node shared/template/tools/build.mjs --project projects/<專案> --framing
 *                                                     停點 ② 一條做完：講者瘦臉過期先跑（還在背景跑結束碼 75，再跑同一條）、量構圖（work/構圖預覽.jpg）、開構圖台、記 ② 待回覆，
 *                                                     最後印回報段（建議倍率、調光瘦臉、素材盤點）＋停點 ② 那兩行。沒有講者（只有聲音、邊錄邊講的螢幕錄影）印「不用構圖」，直接產生分鏡素材（同 --scaffold）
 *   node shared/template/tools/build.mjs --project projects/<專案> --framing-done [--use suggested｜<倍率>] [--said "使用者原話"]
 *                                                     停點 ② 回覆後一條做完：不帶 --use＝「調好了」（構圖台已經存好）；suggested＝寫入建議的框；倍率（1–2，例 1.15）＝寫入那個倍率的框。
 *                                                     接著記 ② 通過（② 最後一筆已經是通過就不再記）、瘦臉過期先跑（還在背景跑結束碼 75，再跑同一條）、量講者框、
 *                                                     產生分鏡素材（同 --scaffold，最後印它的下一步；分鏡素材已經切好、構圖框沒變就不重切）
 *   node shared/template/tools/build.mjs --project projects/<專案> --migrate-beats [--dry-run]
 *                                                     拍點正本的遷移（032 B6；每個專案第一次跑 build／audit／versions 會自動做一次，記在 work/hyperframes/.cache/beats-v2.json）：
 *                                                     手改過的模板段、內容設計動畫的拍點表放進 work/designs/<段>.md，模板段的表和 plan.json 不同就印一行。不看標記重跑；--dry-run 只印不寫
 *   --said "使用者原話"：--apply-storyboard、--framing-done 記進停點紀錄（也收 --say；--said="…" 的值裡有 = 也照收）
 *   一次只跑一個模式（--check、--scaffold、--storyboard、--review、--set／--unset、--framing…上面每一條指令的主旗標）：寫了兩個 ✖「不能一起用」；
 *   --only、--force、--json、--table、--said、--wait、--format、路徑旗標這類修飾照常搭配。值旗標後面接的是另一個旗標（--project --check）也 ✖
 *   node shared/template/tools/build.mjs --gallery    （作者用）重新產生 shared/template/preview/*.html（情境動畫另出直式 x-<名稱>-v.html，和直式講者示意 speaker-v.jpg、speaker-v-dark.jpg）
 *   --format landscape|portrait（或 橫式|直式）：蓋過版式（預設照 plan.json "format" > work/製作進度.md 開工決策表「版式」> 主軌寬高比；lib/canvas.mjs）
 *
 * --project：專案資料夾（projects/example，或只寫名稱 example）。沒寫時：目前資料夾在某個專案裡就用它；
 *   projects/ 底下只有一個專案就用那個；都不是就出錯並列出現有專案。
 * 路徑旗標（選填，相對目前資料夾，會蓋過 --project 的預設）：--plan --srt --video --out --sfx；測試用：--template <shared/template 資料夾>
 * 需要 Node 22 以上、ffmpeg／ffprobe（npx hyperframes doctor 會檢查）。
 * 也會讀：work/cutpoints.json（剪接點，edit.joins 對照用，重新編碼底片時也在這些點做微淡化）；rough.mp4 全黑的區間＝只有聲音（ffmpeg blackdetect，快取在 work/hyperframes/.cache/）。
 * 報告開頭印版式（「版式：直式 1080×1920（來源：plan.json）」）與 HyperFrames 版本（和工作區根目錄 package.json 釘的版本不同時 ⚠）。
 * 版式兩個來源（plan.json、開工決策表）不同、或主軌方向和版式不合（直式專案給橫拍素材）時 ✖；build 結尾印字幕保留帶的 hyperframes check --caption-zone 指令。
 * plan 有情境動畫（type: "custom"）時，index.html 的 <head> 會多一段 window.__cues（字幕時間與每段起點、段長），
 * 情境動畫用 P.at('#N') 綁句、P.end() 撐到段長，不用手算秒數（寫法見 shared/template/USAGE-reference.md R7.3）。
 * --check 的節奏照 plan.json 的 rhythm（不寫＝continuous，列出沒有畫面的區間）。
 * plan.json 寫 "style": "<名稱>" 時，主色、子母畫面外框、背景圖改用那個風格包的（內建 shared/template/styles/<名稱>/、自己的 styles-local/<名稱>/；缺的檔退回 shared/template/ 目前那一份）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseSrt, formatSrt } from './lib/srt.mjs';
import { floorFrame, r3, clock2, clock2r } from './lib/time.mjs';
import { resolveScene, sampleSeg, fullScene, mapScene, chapterMapCtx } from './lib/scenes.mjs';
import { assembleScene, sceneParts, hashOf, verifyHash } from './lib/assemble.mjs';
import { buildCaptions, captionWarnings } from './lib/captions.mjs';
import { CAP_FONTS, EXTRA_FONT_FILES, fontFiles, fontLicense } from './lib/caption-style.mjs';
import { resolvePlan, formatReport, pipGeometry, sceneSfxCues, jsonItems, jsonTop, outroClip, outroLine } from './lib/plan.mjs';
import { SWAP_FILES, swapKitOf } from './lib/swap-kit.mjs';
import { buildMain, buildPreview, KIT_LINKS, withTheme } from './lib/main.mjs';
import { prepareTail, liveSource } from './lib/tail.mjs';
import { run, probeDuration, probeMedia, useProbeCache, saveProbeCache, encodeFootage, encodeMedia, encodeRetime, redactImage, blackDetect, extractFrames, rawFrame, writeJpg, transcriptFresh, sceneScores } from './lib/ff.mjs';
import { speechPauses } from './lib/speech.mjs';
import { hfShim } from './lib/hf.mjs';
import { mediaJobs, MEDIA_KEYS, MEDIA_FIELDS, SWITCH, pickSwitches, switchTimes } from './lib/media.mjs';
import { DEFAULT_EDIT } from './lib/edit.mjs';
import { readSpeaker, applySpeaker, speakerIssues } from './lib/speaker.mjs';
import { encodeFootagePolished, audioKey, readStamp, stampMatches, audioReportLines, renderBgmClip, LOUD_TEXT } from './lib/audio.mjs';
import { appliedRetakes, retakeKey, overlayRetakes, overlayAssets } from './lib/retake.mjs';
import { parseSrtBlocks, writeSrt } from './editor/server/write.mjs';
import { cjkSpace } from './editor/text.mjs';
import { bedPlan, renderBedClip, bedLine, bedDucks, bedJson, bedDips, writeBedInfo, writeEndInfo, partBoostDb } from './lib/music.mjs';
import { soundOf, liveFingerprint, LIVE_INFO, LIVE_INFO_V } from './editor/live-sound.mjs';
import { prepareEnding, endingLines } from './lib/ending.mjs';
import { openCover, prepareOpenCover, openCoverLine, writeOpenInfo } from './lib/cover-open.mjs';
import { ensureLook, lookCheck, lookKey } from './lib/look.mjs';
import { ensureMattes } from './lib/matte.mjs';
import { residualWarnings } from './lib/rough/residual.mjs';   // 055 C20：--check 印初剪後還沒剪的重講、試講
import { hyperframesVersion, versionLine } from './caps.mjs';
import { canvasOf, resolveFormat, formatLine, formatErrors, probeDims, captionZoneArg } from './lib/canvas.mjs';
import { packDir, PACK_KIT, copyIfDiff } from './lib/styles.mjs';
const packRelOf = (templateDir, dir) => path.relative(path.resolve(templateDir, '..', '..'), dir).split(path.sep).join('/');
import { appliedDesign } from './lib/project-design.mjs';
import { picsCmd } from './lib/pics.mjs';
import { localSfxDir, LOCAL_ROLES } from './lib/sfx-local.mjs';
import { runScaffold, mapCmd, mapMergeCmd, checkDraft, outlineCmd, designStatusCmd, designCanvasCmd, mergeDrafts, storyboardCmd, applyCmd, reviewCmd, groupWarnings, specCmd, iconsCmd, wordsCmd, showCmd, backupPlan, ensureBriefs } from './lib/flow.mjs';
import { autofixPlan, summaryLines } from './lib/autofix.mjs';
import { handMotion } from './lib/hand-hold.mjs';
import { writeAtomic } from './lib/atomic.mjs';
import { jobState, runJob, isJobChild, DEFAULT_WAIT, STILL_RUNNING } from './lib/job.mjs';
import { materializeFills, readFillSpec, renderSheet } from './lib/custom-fill.mjs';
import { checkShots, prepareShots, shotHint, designImages, prepareDesignImages } from './lib/shots.mjs';
import { splitFlag, valueOf, oneOf, saidOf, isMain } from './lib/cli.mjs';
import { ok, fail, next as nextLines } from './lib/say.mjs';
import { readSettings } from './lib/settings.mjs';
import { frameForPlan } from './lib/screen-frame.mjs';
import { planSetCmd, toDesignCmd, setPlan } from './lib/plan-set.mjs';
import { framingCmd, framingDoneCmd } from './lib/framing-flow.mjs';
import { attachBeats, ensureBeatsV2, migrateBeats } from './lib/beat-source.mjs';
import { findProject, pathsFrom, loadLib, hasVoiceSource, projectLabel, fromRoot } from './lib/project.mjs';
import { markStep } from './lib/progress.mjs';
import { coveredPips } from './lib/pip-check.mjs';
import { driftRuns, driftText } from './lib/caption-sync.mjs';
import { withTimes, shiftHand } from './lib/hand-shift.mjs';

export { probeDuration, encodeFootage };
// 032 C9：專案路徑與模板庫搬到 lib/project.mjs，這裡照舊匯出（別的工具、測試不用改）
export { findProject, pathsFrom, loadLib, hasVoiceSource, projectLabel };

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 第二層情境動畫的預覽頁（003 的 lib/custom-preview.mjs；檔還沒出現前 --gallery 照常跑，只是不產生 preview/x-*.html）
const CUSTOM_PREVIEW = path.join(HERE, 'lib', 'custom-preview.mjs');
const customPreview = fs.existsSync(CUSTOM_PREVIEW) ? await import(pathToFileURL(CUSTOM_PREVIEW).href) : null;
const TEST_FILE = 'compositions/test-clip.html';
const NOCAPS_FILE = 'compositions/final-nocaps.html', NOCAPS_SRT = 'final-nocaps.srt';
// 字幕照畫面上實際顯示的時間（切開的區段各一則）寫成 SRT：剪映素材、不燒字幕的完成影片共用
const captionSrt = (captions, lead = 0) => { let n = 0; return formatSrt(captions.items.flatMap((c) => c.spans.map(([a, b]) => ({ n: ++n, start: r3(a - lead), end: r3(b - lead), text: c.text })))); };
const CAPCUT_RE = /^compositions\/capcut-[^/]+\.html$/;
const OUTPUT_DIRS = ['output', path.join('output', 'test-clips'), path.join('output', 'qc')];
const VALUE_FLAGS = ['project', 'plan', 'srt', 'video', 'out', 'sfx', 'template', 'test', 'only', 'format', 'check-draft', 'outline', 'map', 'said', 'say', 'spec', 'icons', 'words', 'show', 'wait', 'keep-sfx', 'design-canvas', 'set', 'unset', 'to-design', 'use'];

export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`看不懂的參數「${a}」（用 --help 看用法）`);
    // 只在第一個 = 切：--set "a=b;c=d"、--said="…=…" 的值裡也有 =
    const [k, inline] = splitFlag(a);
    if (k === 'pics') { const v = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : null); flags.pics = v ?? true; }   // 不帶詞＝印圖庫目錄
    else if (VALUE_FLAGS.includes(k)) { try { [flags[k], i] = valueOf(argv, i, k, inline); } catch (e) { throw new Error(`${e.message} → 在 --${k} 後面補上值（用 --help 看用法）`); } }
    else if (['check', 'list', 'scaffold', 'map-merge', 'merge-drafts', 'no-storyboard', 'design-status', 'storyboard', 'apply-storyboard', 'review', 'prepare', 'reencode', 'prerender', 'no-prerender', 'no-reuse', 'all-sheets', 'table', 'json', 'force', 'gallery', 'help', 'no-loudnorm', 'no-declick', 'capcut', 'nocaps', 'autofix', 'reset', 'framing', 'framing-done', 'migrate-beats', 'dry-run'].includes(k)) flags[k] = true;
    else throw new Error(`沒有 --${k} 這個參數（用 --help 看用法）`);
  }
  return flags;
}

// 一次只做一件事：這些是「模式」，寫了兩個以前只靜靜跑第一個，現在 ✖。其他旗標是可以搭配的修飾
// （--only、--force、--json、--table、--said／--say、--wait、--format、--use、--reset、--keep-sfx、--no-storyboard、--no-reuse、--prerender、
//   --all-sheets、--test、--nocaps、--capcut、--reencode、--no-loudnorm、--no-declick、路徑旗標）。--set、--unset 是同一件事，可以一起寫
export const MODES = ['list', 'gallery', 'framing', 'framing-done', 'set', 'unset', 'to-design', 'scaffold', 'spec', 'icons', 'pics', 'words', 'show', 'autofix',
  'map', 'map-merge', 'outline', 'design-status', 'design-canvas', 'check-draft', 'merge-drafts', 'storyboard', 'apply-storyboard', 'review', 'prepare', 'check', 'migrate-beats'];
export const modeOf = (flags) => oneOf({ ...flags, unset: flags.set != null ? undefined : flags.unset }, MODES);

const rel = (p) => path.relative(process.cwd(), p) || '.';

// ---------- 寫檔與保護 ----------

function readManifest(out) {
  const f = path.join(out, '.build-manifest.json');
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return { version: 1, files: {} }; }
}

function makeWriter(out, manifest, force) {
  const res = { written: [], same: [], skipped: [] };
  const isUntouched = (relp, cur) => {
    const known = manifest.files[relp];
    if (known) return hashOf(cur) === known;
    const v = verifyHash(cur);
    return v.stamped && v.ok;
  };
  const write = (relp, content) => {
    const abs = path.join(out, relp);
    if (fs.existsSync(abs)) {
      const cur = fs.readFileSync(abs, 'utf8');
      if (cur === content) { manifest.files[relp] = hashOf(content); res.same.push(relp); return 'same'; }
      if (!force && !isUntouched(relp, cur)) { res.skipped.push(relp); return 'skip'; }
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    manifest.files[relp] = hashOf(content);
    res.written.push(relp);
    return 'written';
  };
  return { write, isUntouched, res };
}

function copyIfChanged(src, dst) {
  if (fs.existsSync(dst)) {
    const a = fs.statSync(src), b = fs.statSync(dst);
    if (a.size === b.size && a.mtimeMs <= b.mtimeMs) return false;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return true;
}
function copyDir(src, dst, skip = []) {
  let n = 0;
  for (const name of fs.readdirSync(src)) {
    if (skip.includes(name) || name.startsWith('.')) continue;
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) n += copyDir(s, d, skip);
    else if (copyIfChanged(s, d)) n++;
  }
  return n;
}

// ---------- --list ----------

const limitOf = (d) => {
  const p = [];
  if (d.required) p.push('必填');
  if (d.type === 'rich') p.push('rich');
  if (d.type === 'icon') p.push('圖示名');
  if (d.type === 'shot') p.push(shotHint(d));
  if (d.max != null) p.push(`≤${d.max}`);
  if (d.maxLines != null) p.push(`≤${d.maxLines} 行`);
  if (d.maxLine != null) p.push(`每行 ≤${d.maxLine}`);
  if (d.type === 'list') p.push(`${d.min ?? 0}–${d.maxItems ?? '∞'} 項`);
  if (d.default !== undefined) p.push(`預設 ${Array.isArray(d.default) ? d.default.join('/') : d.default}`);
  return p.join('、');
};
function slotSummary(scene) {
  return Object.entries(scene.slots || {}).map(([k, d]) => {
    let s = `${k}（${[d.label, limitOf(d), d.note].filter(Boolean).join('：')}）`;
    if (d.type === 'list') {
      const it = d.item || { text: { type: 'text' } };
      const wholeList = /^\{\{\w+\}\}$/.test(String(scene.lists?.[k]?.at ?? ''));   // 整欄一起進（fs-compare）：單項 at 不生效
      s += ` 每項 { ${Object.entries(it).map(([fk, fd]) => `${fk}${limitOf(fd) ? ` ${limitOf(fd)}` : ''}`).join(', ')}${wholeList ? '' : ', at?'} }`;
    }
    return s;
  }).join('；');
}
function sfxSummary(scene) {
  const sd = scene.sfx || {};
  const sound = sd.main?.sound;
  const name = sound && typeof sound === 'object' ? Object.values(sound).join('／') : sound;
  const compact = (a) => String(a).replace(/\s+/g, '');
  const parts = [];
  if (name) parts.push(`${name} @ ${compact(sd.main.at)}`);
  for (const c of sd.extra || []) parts.push(`${c.sound} ×${compact(c.at)}${c.volume != null && c.volume !== 1 ? `（音量 ×${c.volume}）` : ''}`);
  return parts.join('；') || '—';
}
export function listText(lib) {
  const PORTRAIT_ZH = { move: '可（換位置）', stage: '可（縮進上半）', none: '不提供' };
  const lines = ['# 情境（type 不寫＝scene；"scene" 填 key；直式＝plan.json "format": "portrait" 時能不能用）', '', '| # | key | 中文 | 組別 | 直式 | 長度（秒） | 綁句 | slots（上限） | beats | 音效 | 什麼時候用 | 不要用在 |', '|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const s of lib.scenes) {
    const d = s.duration || {};
    const len = s.key === 'chapter' ? `預設 ${d.fixed}；空檔 1.5–2.5 自動縮時` : d.fixed != null ? `固定 ${d.fixed}` : `預設 ${d.default}${d.min ? `、最短 ${d.min}` : ''}`;
    const beats = Object.entries(s.beats || {}).map(([k, b]) => `${k}（${b.label}，預設 ${b.default}）`).join('；') || '—';
    lines.push(`| ${s.num} | ${s.key} | ${s.zh} | ${s.family} | ${PORTRAIT_ZH[s.portrait] || '—'} | ${len} | ${s.bindsSrt === false ? 'at: "#N"' : 'from／to'} | ${slotSummary(s)}${s.tone ? '；tone: warn／good' : ''} | ${beats} | ${sfxSummary(s)} | ${s.when} | ${s.avoid || '—'} |`);
  }
  lines.push('', '# 字卡動態（"type": "fx", "fx": 編號；bg 預設 none＝透明疊在講者上；dark／light／accent＝不透明整張幕）', '', '| # | 中文 | 英文 | 類別 | vars | 音效 | 看到什麼句子用它 | 適合的語意 |', '|---|---|---|---|---|---|---|---|');
  for (const f of lib.fx) {
    const vars = f.vars.filter((v) => !['bg', 'accent'].includes(v.id)).map((v) => `${v.id}（${v.label}）`).join('、');
    lines.push(`| ${f.id} | ${f.zh} | ${f.en} | ${f.category} | ${vars} | ${f.sfx ? `${f.sfx.sound} @ ${f.sfx.at ?? 'start'}` : '—'} | ${f.when} | ${f.sem?.length ? f.sem.join('、') : '—'} |`);
  }
  const tags = (v) => [v.additive ? '附加' : '', v.maxPerVideo != null ? `每集 ≤ ${v.maxPerVideo}` : ''].filter(Boolean).map((x) => `，${x}`).join('');
  lines.push('', '# 音效（"sfx"）：' + Object.entries(lib.sfx).filter(([k, v]) => v.kind !== 'bgm' && !LOCAL_ROLES[k]?.auto).map(([k, v]) => `${k}（${v.zh || k}，音量 ${v.volume}${tags(v)}）`).join('、') + '、null（不配）；"sfxExtra": false 可關掉該段的附加音效（跟動畫節拍的、等待快轉的秒針）；不寫＝用上表音效欄的預設');
  // 自備角色：這台機器沒放的也能寫（改用箭頭後面那一顆）；tick 是工具自動配在等待快轉上的
  const roles = Object.entries(LOCAL_ROLES).filter(([, r]) => !r.auto).map(([k, r]) => `${k}（${r.zh}，每集 ≤ ${r.maxPerVideo}${lib.sfx[k] ? '' : `；這台機器沒放 → ${r.fallback ?? '不出聲，情緒點照類別配'}`}）`);
  lines.push(`自備角色（shared/sfx-local/ 放了才有那個聲音，用法見 shared/style.md「情緒點」）：${roles.join('、')}；等待快轉的秒針（tick）${lib.sfx.tick ? '已放，工具自動配' : '沒放，不配'}`);
  const bgms = Object.keys(lib.sfx).filter((k) => lib.sfx[k].kind === 'bgm');
  if (bgms.length) lines.push(`結尾配樂（plan.json "outro"）：${bgms.join('、')}`);
  lines.push('', '# 插入素材（"type": "media"：螢幕錄影或圖片，整張幕＋右下角子母畫面；用法見 shared/template/USAGE.md 第 5 節）', '',
    '| 欄位 | 值 | 預設 | 說明 |', '|---|---|---|---|');
  for (const r of MEDIA_FIELDS) lines.push(`| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} |`);
  lines.push('', '錄影畫面框（plan.json 第一層 "screenFrame": { "scale": 0.6–1 或 "auto", "inset": 24 }，不寫在段裡）：橫式的錄影、圖片段（side、tape 以外）縮進一個置中的框、框外是主題背景，角標離框上、右各 inset px，子母畫面在框的右下角；auto＝照字幕量到剛好不碰到。這一集：build.mjs --set "screenFrame.scale=auto;screenFrame.inset=24"；以後每集的預設：brand.mjs screen-frame');
  return lines.join('\n');
}

// --list 的 media 欄位表：lib/media.mjs 的 MEDIA_FIELDS（004 擁有；文字與 --json 共用）
export { MEDIA_FIELDS };

// ---------- 風格包、剪映素材 ----------

// plan.json "style" 指的風格包要在 shared/template/styles/ 或 styles-local/ 裡
function styleErrors(P, res) {
  if (!res.style) return [];
  try { packDir(P.templateDir, res.style); return []; } catch (e) { return [`style：${e.message}`]; }
}

const LAYOUT = { overlay: '疊加', side: '半畫面', pip: '子母畫面', full: '全幕' };
// 每段一支（時間窗＝那一段；有 noHost 又沒有子母畫面的段畫面上沒東西，略過），加一支主軌；字幕照畫面上實際顯示的時間寫 SRT
export function capcutParts(res, { mainOpts, outDur, captions, format }) {
  const comps = [], segs = [], lead = res.tm?.lead || 0;   // 126 剪映素材不放片頭封面：主軌、每一段、字幕都照「沒有封面」的時間
  for (const it of res.items) {
    if (it.noHost && !it.pipPieces?.length) continue;
    const t0 = r3(it.start), len = r3(Math.min(it.end, outDur) - it.start);
    if (len < 1 / 30) continue;
    const m = buildMain({ ...mainOpts, test: { t0, len }, cut: { kind: 'seg', id: it.id, keepFootage: !!it.side } });
    const file = `compositions/capcut-${it.id}.html`;
    comps.push({ file, html: m.html });
    const layout = it.side ? 'side' : it.opaque && it.pipPieces?.length ? 'pip' : it.opaque ? 'full' : 'overlay';
    const sfx = [it.sfx, ...(it.sfxExtra || [])].filter((c) => c && c.at >= t0 - 1e-6 && c.at < t0 + m.duration).length;
    segs.push({ id: it.id, file, label: it.label || it.id, layout, layoutZh: format === 'portrait' && layout === 'pip' ? '上下分割' : LAYOUT[layout],
      start: r3(t0 - lead), end: r3(t0 - lead + m.duration), duration: m.duration, footage: !!it.side, sfx });
  }
  const mm = buildMain({ ...mainOpts, test: { t0: lead, len: r3(outDur - lead) }, cut: { kind: 'main' } });
  comps.push({ file: 'compositions/capcut-main.html', html: mm.html });
  return { comps, segs, main: { file: 'compositions/capcut-main.html', duration: mm.duration }, srt: captionSrt(captions, lead) };
}

// ---------- --gallery ----------

// 直式預覽頁的講者示意圖 preview/speaker-v.jpg（1080×1920）：speaker.jpg（1920×1080）裁講者那一塊（寬 900，約講者框 × 1.3＝pipCrop auto 的裁法）
// 放大到 1080 寬，貼在 y 120，上下露出的部分用同一張圖模糊壓暗補滿。custom-preview 的講者面板用 object-position 50% 20%（顯示 y 180–1200），
// 這樣頭頂落在面板頂端下約 40 px（和 build 的 pipCrop "auto" 一樣）。speaker.jpg 的講者臉＋手勢在 x 780–1320，裁切中心取寬度的 53%；
// speaker-v.jpg 比 speaker.jpg 新就不重做。暗色主題用的 speaker-dark.jpg（書櫃版）同樣裁出 speaker-v-dark.jpg（kit/style-switch.js 換圖）
const SPEAKER_V = { cx: 0.53, fgH: 1296, top: 120 };
export function speakerPortrait(outDir, name = 'speaker') {
  const src = path.join(outDir, `${name}.jpg`), dst = path.join(outDir, name.replace(/^speaker/, 'speaker-v') + '.jpg');
  if (!fs.existsSync(src)) return {};
  if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(src).mtimeMs) return {};
  const m = probeMedia(src), { W, H } = canvasOf('portrait');
  const cw = Math.round((m.height * W) / SPEAKER_V.fgH / 2) * 2;
  const x = Math.max(0, Math.min(m.width - cw, Math.round(m.width * SPEAKER_V.cx - cw / 2)));
  const fc = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=30:2,eq=brightness=-0.12[bg];`
    + `[0:v]crop=${cw}:${m.height}:${x}:0,scale=${W}:${SPEAKER_V.fgH}:flags=lanczos[fg];[bg][fg]overlay=0:${SPEAKER_V.top}`;
  const r = run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-filter_complex', fc, '-frames:v', '1', '-q:v', '3', dst]);
  return r.status === 0 ? { made: dst } : { error: `preview/${path.basename(dst)} 產生失敗：${String(r.stderr).trim().slice(-200)}` };
}

export function runGallery(templateDir, { only = null } = {}) {
  const lib = loadLib(templateDir);
  const outDir = path.join(templateDir, 'preview');
  fs.mkdirSync(outDir, { recursive: true });
  const pipStyle = pipGeometry('auto', null).style;
  const made = [], problems = [];
  const sfxScenes = {};
  for (const scene of lib.scenes) {
    if (only && !only.includes(scene.key)) continue;
    const seg = sampleSeg(scene);
    const D = seg.duration;
    const r = resolveScene({ scene, seg, cues: [], icons: lib.icons, consts: lib.consts, t0: 0, D, where: `[預覽 ${scene.key}]` });
    if (r.errors.length) { problems.push(...r.errors); continue; }
    const parts = sceneParts({ scene, ctx: r.ctx, beats: r.beats, id: 'pv', D, tone: null, exitFade: true });
    const file = path.join(outDir, `${scene.num}-${scene.key}.html`);
    const sc = sceneSfxCues({ scene, resolved: r, D, tone: null, sfxConf: lib.sfx });
    problems.push(...sc.errors);
    const cues = [...(sc.main ? [{ sound: sc.main.name, at: sc.main.rel }] : []), ...sc.extra.map((c) => ({ sound: c.name, at: c.rel, volume: c.vol }))];
    sfxScenes[scene.key] = { zh: scene.zh, no: scene.num, main: sc.main ? { sound: sc.main.name, at: sc.main.rel } : null, extra: sc.extra.map((c) => ({ sound: c.name, at: c.rel })) };
    fs.writeFileSync(file, buildPreview({ scene, parts, D, sub: scene.sample?.sub, pipStyle, cues }));
    made.push(file);
    // 全寬版型示意（只有聲音的段沒有講者小視窗：主卡 1680）：04 家族各一張 <編號>-<key>-wide.html；有主視覺欄位的（04a）放筆電
    if (scene.family === 'fullscreen') {
      const wseg = { ...seg, slots: { ...seg.slots, ...(scene.slots?.visual ? { visual: 'laptop' } : {}) } };
      const w = resolveScene({ scene, seg: wseg, cues: [], icons: lib.icons, consts: lib.consts, t0: 0, D, where: `[預覽 ${scene.key} 全寬]` });
      if (w.errors.length) { problems.push(...w.errors); continue; }
      const wparts = sceneParts({ scene, ctx: w.ctx, beats: w.beats, id: 'pv', D, tone: null, exitFade: true });
      const wfile = path.join(outDir, `${scene.num}-${scene.key}-wide.html`);
      fs.writeFileSync(wfile, buildPreview({ scene, parts: wparts, D, sub: scene.sample?.sub, pipStyle, cues, wide: true }));
      made.push(wfile);
    }
    // 034 全幕版示意（這段沒有講者時 build 自動換）：15、09、06、11 各一張 <編號>-<key>-full.html
    if (scene.hasFull) {
      const fs2 = fullScene(scene);
      const fparts = sceneParts({ scene: fs2, ctx: r.ctx, beats: r.beats, id: 'pv', D, tone: null, exitFade: true });
      const ffile = path.join(outDir, `${scene.num}-${scene.key}-full.html`);
      fs.writeFileSync(ffile, buildPreview({ scene: fs2, parts: fparts, D, sub: scene.sample?.sub, pipStyle, cues, wide: true }));
      made.push(ffile);
    }
    // 036 本集地圖示意（plan.json "chapterMap": true）：01 一張 <編號>-<key>-map.html（四章的第二章：上一章打勾、鏡頭推到這一章）
    if (scene.hasMap) {
      const ms = mapScene(scene);
      const chs = [{ num: '01', title: '錄影準備' }, { num: '02', title: String(seg.slots?.title ?? '') }, { num: '03', title: '剪好看' }, { num: '04', title: '輸出影片' }];
      const mparts = sceneParts({ scene: ms, ctx: { ...r.ctx, ...chapterMapCtx(chs, 1) }, beats: r.beats, id: 'pv', D, tone: null, exitFade: true });
      const mfile = path.join(outDir, `${scene.num}-${scene.key}-map.html`);
      fs.writeFileSync(mfile, buildPreview({ scene: ms, parts: mparts, D, sub: scene.sample?.sub, pipStyle, cues, wide: true }));
      made.push(mfile);
    }
  }
  // 第二層情境動畫（custom/x-*.html）的預覽頁：003 的 buildCustomPreview（還沒有時略過）
  const customDir = path.join(templateDir, 'custom');
  if (customPreview?.buildCustomPreview && fs.existsSync(customDir)) {
    for (const f of fs.readdirSync(customDir).filter((x) => /^x-[\w-]+\.html$/.test(x)).sort()) {
      const name = path.basename(f, '.html');
      if (only && !only.includes(name)) continue;
      try {
        const src = fs.readFileSync(path.join(customDir, f), 'utf8');
        const html = customPreview.buildCustomPreview({ name, html: src, pipStyle, kitLinks: KIT_LINKS });
        fs.writeFileSync(path.join(outDir, f), html);
        made.push(path.join(outDir, f));
        // 009 FR-073：直式預覽頁 x-<名稱>-v.html（1080×1920：上半舞台縮放的動畫、下半講者面板示意）
        const vFile = path.join(outDir, `${name}-v.html`);
        fs.writeFileSync(vFile, customPreview.buildCustomPreview({ name, html: src, kitLinks: KIT_LINKS, format: 'portrait' }));
        made.push(vFile);
      } catch (e) { problems.push(`custom/${f}：${e.message}`); }
    }
    for (const name of ['speaker', 'speaker-dark']) {
      const sv = speakerPortrait(outDir, name);
      if (sv.error) problems.push(sv.error);
      else if (sv.made) made.push(sv.made);
    }
  }
  if (!only) {
    const fxData = {};
    for (const f of lib.fx) if (f.sfx) fxData[f.id] = { sound: f.sfx.sound, at: f.sfx.at ?? 0 };
    const data = { generated: new Date().toISOString(), sounds: lib.sfx, scenes: sfxScenes, fx: fxData };
    const dataFile = path.join(outDir, 'sfx-data.js');
    fs.writeFileSync(dataFile, `// build.mjs --gallery 產生，不要手改\nwindow.__SFX_DATA = ${JSON.stringify(data, null, 2)};\n`);
    made.push(dataFile);
  }
  return { made, problems };
}

// ---------- 主流程 ----------

// 詞級逐字稿：work/transcript.json（剪乾淨第 6 步對 rough.mp4 轉的，[{ text, start, end }]）。
// 不比 rough.mp4 舊、最後一個詞和 rough.srt 最後一句差 ≤ 2 秒才掛上 cues.words（#N@詞 用真實時間）；否則記原因在 cues.wordsWhy
export function attachWords(cues, { transcript, video = null } = {}) {
  cues.approx = new Set();
  cues.voiceMoved = new Set();
  if (!transcript || !fs.existsSync(transcript)) { cues.wordsWhy = '沒有 work/transcript.json（rough.mp4 的詞級逐字稿）'; return cues; }
  let words;
  try { words = JSON.parse(fs.readFileSync(transcript, 'utf8')); } catch { cues.wordsWhy = 'work/transcript.json 不是合法的 JSON'; return cues; }
  if (Array.isArray(words?.words)) words = words.words;
  if (!Array.isArray(words) || !words.length || !words.every((w) => w && typeof w.text === 'string' && Number.isFinite(+w.start) && Number.isFinite(+w.end))) { cues.wordsWhy = 'work/transcript.json 的格式不是 [{ text, start, end }]'; return cues; }
  if (!transcriptFresh(transcript, video)) { cues.wordsWhy = 'work/transcript.json 比 rough.mp4 舊（不是這支初剪轉的）'; return cues; }
  const lastW = Math.max(...words.map((w) => +w.end)), lastC = cues.length ? Math.max(...cues.map((c) => c.end)) : 0;
  if (Math.abs(lastW - lastC) > 2) { cues.wordsWhy = `work/transcript.json 的長度（${r3(lastW)}s）和 rough.srt（${r3(lastC)}s）對不上`; return cues; }
  cues.words = words.map((w) => ({ text: w.text, start: +w.start, end: +w.end })).sort((a, b) => a.start - b.start);
  return cues;
}

// 061 錄影畫面框：這一集還沒有 plan.json screenFrame、shared/setting.json 有 → 第一次 build 把解析好的值（auto 寫成量到的數字）記進 plan.json，
//   之後照這一集的（以影片為單位記錄）。--check 不寫；直式不套；測試用 AUTO_EDIT_NO_LOCAL_BRAND=1 不看本機設定（和字幕樣式的預設一樣）
function recordScreenFrame(P, flags, log) {
  if (process.env.AUTO_EDIT_NO_LOCAL_BRAND === '1' || !fs.existsSync(P.plan)) return;
  let plan;
  try { plan = JSON.parse(fs.readFileSync(P.plan, 'utf8')); } catch { return; }   // 壞掉的 plan.json 交給 loadInputs 報
  if (!plan || typeof plan !== 'object' || plan.screenFrame !== undefined || !Array.isArray(plan.scenes)) return;
  const settings = readSettings(path.resolve(P.templateDir, '..')).data;
  if (settings.screenFrame == null) return;
  const r = frameForPlan({ plan, settings, format: resolveFormat({ projectDir: P.project, plan, flag: flags.format ?? null }).format });
  if (!r.record) return;
  const ch = setPlan(P.project, { 'screenFrame.scale': r.record.scale, 'screenFrame.inset': r.record.inset }, { templateDir: P.templateDir, plan: P.plan });
  if (ch.length) log(ok(`plan.json：screenFrame＝${JSON.stringify(r.record)}（照 shared/setting.json 的 screenFrame 記下來${r.frame.auto ? `，量字幕上緣 y ${r.frame.capTop}` : ''}；之後這一集照這一份，要改用 build.mjs --set "screenFrame.scale=…"）`));
}

// rough.srt 每一則：中文和英文、數字之間補半形空格（只改有缺的那幾則，其他原封不動）→ 補了幾則
function fixCjkSpaces(srtFile) {
  const text = fs.readFileSync(srtFile, 'utf8');
  const B = parseSrtBlocks(text);
  const cues = B.blocks.map(({ n, start, end, text: t }, i) => ({ n, start, end, text: cjkSpace(t), src: i }));
  const n = cues.filter((c, i) => c.text !== B.blocks[i].text).length;
  if (n) fs.writeFileSync(srtFile, writeSrt(text, cues));
  return n;
}

function loadInputs(P) {
  if (!fs.existsSync(P.plan)) throw new Error(`找不到 ${rel(P.plan)} → 先跑 build.mjs --scaffold 拿分鏡素材、寫草稿，再 --merge-drafts（格式見 shared/template/USAGE.md 3.2）`);
  let plan;
  const planText = fs.readFileSync(P.plan, 'utf8');
  try { plan = JSON.parse(planText); } catch (e) { throw new Error(`${rel(P.plan)} 不是合法的 JSON：${e.message}（JSON 不能有註解、最後一項後面不能有逗號）`); }
  if (!fs.existsSync(P.srt)) throw new Error(`找不到字幕 ${rel(P.srt)}`);
  const srtText = fs.readFileSync(P.srt, 'utf8');
  const cues = parseSrt(srtText);
  if (!cues.length) throw new Error(`${rel(P.srt)} 讀不到任何字幕句（格式要是 SRT）→ 跑 media.mjs rough --again 重新產生 work/rough.srt`);
  attachWords(cues, { transcript: path.join(path.dirname(P.srt), 'transcript.json'), video: P.video });
  // 說話中的停頓（rough.mp4 量一次、快取）：#N@詞 落在停頓裡就對到開口（lib/time.mjs）
  if (P.video && fs.existsSync(P.video)) { const sp = speechPauses(P.video, path.join(P.out, '.cache', 'speech-pauses.json')); if (sp) cues.pauses = sp.pauses; }
  return { plan, cues, planText, srtText };
}

// 058 上一次 build 做進 index.html 的聲音和指紋（work/hyperframes/.cache/live.json；剪輯台 editor.mjs 讀）：
// index 記那時 index.html 的修改時間，對不上（index.html 後來又被換過）剪輯台就不用它
const sha1 = (s) => createHash('sha1').update(s).digest('hex');
function writeLiveInfo(outDir, { fp, sound }) {
  const f = path.join(outDir, LIVE_INFO);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${JSON.stringify({ v: LIVE_INFO_V, index: Math.floor(fs.statSync(path.join(outDir, 'index.html')).mtimeMs), fp, sound })}\n`);
}

// 長片的輸出會進模型的上下文：超過 30 段就不印逐段表、⚠ 最多 40 則（--table 看全部）
const LONG_PLAN = 30, MAX_WARN = 40;
function printIssues(res, log, flags = {}) {
  for (const e of res.errors) log(`✖ ${e}`);
  const long = res.items?.length > LONG_PLAN && !flags.table;
  const warns = long ? groupWarnings(res.warnings) : res.warnings;
  for (const w of long ? warns.slice(0, MAX_WARN) : warns) log(`⚠ ${w}`);
  if (long && warns.length > MAX_WARN) log(`（還有 ${warns.length - MAX_WARN} 個 ⚠，加 --table 看全部）`);
}
// 子母畫面一行：不用為了這件事跑 --check --json（長片 15 萬字）
export function pipLine(items = []) {
  const want = items.filter((it) => it.pip);
  if (!want.length) return null;
  const empty = want.filter((it) => !it.pipPieces?.length && !it.pipNote);
  return empty.length
    ? `⚠ 子母畫面的講者小視窗是空的：${empty.map((it) => it.id).join('、')} → 先跑 media.mjs verify-rough，不要改版面繞過去`
    : `子母畫面的講者小視窗：${want.length} 段都有`;
}

function reportText(res, opts, flags = {}) {
  const pip = pipLine(res.items);
  const text = [formatReport(res, opts), ...(pip ? [pip] : [])].join('\n');
  if (!(res.items?.length > LONG_PLAN) || flags.table) return text;
  const ids = new Set(res.items.map((it) => it.id));
  const lines = text.split('\n');
  const kept = lines.filter((l, i) => { if (i === 0) return false; const m = l.match(/^([^｜]+)｜/); return !(m && ids.has(m[1])); });
  return [`（逐段表省略 ${res.items.length} 段，⚠ 都在上面；要看全部加 --table，只看一段用 --show <段>）`, ...kept].join('\n');
}

// 剪接點：剪乾淨第 7 步存的 work/cutpoints.json（edit.joins 要對到這些點）
// 講者框是 1920×1080 座標；底片不是 1080p（例如 640×360 的手機錄影）而講者框整個落在底片尺寸內，多半是直接用底片截圖的像素量的
// 直式（canvas）：畫布 1080×1920，門檻照比例（寬 > 畫布寬 × 0.75 才算原尺寸）
export function speakerBoxScaleWarning(box, dims, C = canvasOf('landscape')) {
  if (!Array.isArray(box) || box.length !== 4 || !dims?.width || !dims?.height) return null;
  const { width: w, height: h } = dims;
  if ((w === C.W && h === C.H) || w > C.W * 0.75) return null;
  if (!(box[2] <= w && box[3] <= h)) return null;
  const k = C.W / w;
  const fixed = box.map((v) => Math.round(v * k));
  return `speakerBox ${JSON.stringify(box)} 整個落在 ${w}×${h} 以內，底片是 ${w}×${h}：看起來是用原尺寸截圖的像素量的，但 speakerBox 要寫 ${C.W}×${C.H} 座標 → 每個數字乘 ${r3(k)}（例：${JSON.stringify(fixed)}）；講者真的在左上角就忽略這則`;
}
// check.textSync false 只給示意／預覽用的 plan；寫在專案正式的 work/hyperframes/plan.json 就提醒
export function textSyncOffWarnings(P, plan) {
  if (plan?.check?.textSync !== false || !P.project) return [];
  if (path.resolve(P.plan) !== path.join(P.project, 'work', 'hyperframes', 'plan.json')) return [];
  return ['plan.json 寫了 "check": { "textSync": false }，這次沒檢查「文字對時」→ 這只給示意／預覽用的 plan；正式 plan.json 刪掉 check，照 --check 的「文字對時」改時間'];
}
const boxWarnings = (plan, file, C) => {
  try { const w = speakerBoxScaleWarning(plan.speakerBox, probeMedia(file), C); return w ? [w] : []; } catch { return []; }
};

export function readCutpoints(P) {
  const file = P.project ? path.join(P.project, 'work', 'cutpoints.json') : path.join(path.dirname(P.video), 'cutpoints.json');
  if (!fs.existsSync(file)) return { list: [], warnings: [] };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = (Array.isArray(j?.cuts) ? j.cuts : []).filter((c) => c && Number.isFinite(c.at)).map((c) => ({ at: +Number(c.at).toFixed(3), kind: c.kind === 'ng' ? 'ng' : 'pause' })).sort((a, b) => a.at - b.at);
    return { list, warnings: Array.isArray(j?.cuts) ? [] : ['work/cutpoints.json 沒有 "cuts" 陣列 → 格式是 { "cuts": [ { "at": 12.34, "kind": "ng" } ] }（`media.mjs cutpoints`）'] };
  } catch (e) {
    return { list: [], warnings: [`work/cutpoints.json 不是合法的 JSON：${e.message} → 跑 media.mjs cutpoints 重新產生`] };
  }
}

// 只有聲音的區間＝rough.mp4 全黑的地方（聲音檔接進主軌時配的純黑畫面）；結果快取在 work/hyperframes/.cache/
export function voiceOnlyOf(P, videoFile, log = () => {}) {
  return blackDetect(videoFile, path.join(P.out, '.cache', 'blackdetect.json'), () => log('偵測只有聲音的區間（rough.mp4 全黑的地方；第一次會花一點時間，之後用快取）…'));
}

// rough.mp4 有全黑區間、專案卻沒有只有聲音的素材 → 初剪壞了（auto-editor 剪手機原檔的已知問題），不能當成「只有聲音」默默拿掉小視窗
// → { voiceOnly（給 resolvePlan 用）, black（併好的全黑區間）, errors }；相鄰 ≤ 0.1 秒的黑段併成一段
export function roughBlackCheck(projectDir, voiceOnly, projectRel = 'projects/<專案>') {
  if (!projectDir || !voiceOnly?.length || !fs.existsSync(path.join(projectDir, 'assets')) || hasVoiceSource(projectDir)) return { voiceOnly: voiceOnly || [], black: [], errors: [] };
  const black = [];
  for (const [a, b] of [...voiceOnly].sort((x, y) => x[0] - y[0])) { const l = black[black.length - 1]; if (l && a - l[1] <= 0.1 + 1e-9) l[1] = Math.max(l[1], b); else black.push([a, b]); }
  const clock = clock2r;
  const where = black.map(([a, b]) => `${clock(a)}–${clock(b)}`).join('、');
  return { voiceOnly: [], black, errors: [`work/rough.mp4 在 ${where} 是全黑，但素材沒有純聲音檔 → 初剪壞了：跑 node shared/template/tools/media.mjs verify-rough --project ${projectRel}`] };
}

// media 段的 src 相對專案資料夾：有 --project 就用它；只給 --plan／--out 等路徑時，從 --out（<專案>/work/hyperframes）往上找有 assets/ 的資料夾
export function mediaRoot(P) {
  if (P.project) return P.project;
  for (const base of [P.out && path.resolve(P.out, '..', '..'), P.video && path.resolve(path.dirname(P.video), '..')]) {
    if (base && fs.existsSync(path.join(base, 'assets'))) return base;
  }
  return null;
}

const posix = (p) => p.split(path.sep).join('/');
// 107 換章前的定格（resolvePlan().holds）：從初剪抽講完那一格 → assets/hold/auto-*.jpg；沒用到的舊檔刪掉
function prepareHolds(list, video, P, log) {
  const dir = path.join(P.out, 'assets', 'hold');
  const ver = list.length ? Math.round(fs.statSync(video).mtimeMs).toString(36) : '';
  const out = list.map((x) => ({ ...x, file: `assets/hold/auto-${x.id}-${Math.round(x.at * 1000)}-${ver}.jpg` }));
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (f.startsWith('auto-') && !out.some((x) => x.file.endsWith(`/${f}`))) fs.rmSync(path.join(dir, f), { force: true });
  for (const x of out) {
    const abs = path.join(P.out, x.file);
    if (fs.existsSync(abs)) continue;
    log(`換章前定格：${x.id}（底片第 ${x.at}s）→ ${x.file}`);
    const info = probeMedia(video);
    writeJpg({ w: info.width, h: info.height, data: rawFrame(video, { at: x.at, width: info.width, height: info.height }) }, abs, 2);
  }
  return out;
}

// 插入素材：轉檔（30fps CFR、每秒一個關鍵影格、speed 做進檔案）／複製圖片／放大鏡逐格；簽章沒變就不重做，沒用到的舊檔刪掉
function prepareMedia(items, out, log) {
  const dir = path.join(out, 'assets', 'media');
  const idxFile = path.join(dir, 'index.json');
  let idx = {};
  try { idx = JSON.parse(fs.readFileSync(idxFile, 'utf8')); } catch { idx = {}; }
  const media = items.filter((x) => x.type === 'media');
  if (!media.length && !fs.existsSync(dir)) return 0;
  const next = {};
  let made = 0;
  const swapLog = [];
  for (const it of media) {
    const jobs = mediaJobs(it, { have: (x) => idx[path.basename(x.rel)]?.key === JSON.stringify(x.key) && fs.existsSync(path.join(out, x.rel)) });
    const main = jobs.main;
    const abs = path.join(out, main.rel);
    const name = path.basename(main.rel);
    const key = JSON.stringify(main.key);
    if (!next[name]) {
      if (idx[name]?.key !== key || !fs.existsSync(abs)) {
        if (main.type === 'video') {
          log(`轉檔 ${it.media.src} → ${main.rel}（30fps、每秒一個關鍵影格${main.retime ? '、變速' : main.speed !== 1 ? `、×${main.speed}` : ''}${main.redact ? '、打碼' : ''}）…`);
          if (main.retime) encodeRetime(it.media.abs, abs, { knots: main.retime.knots, width: main.w, height: main.h, redact: main.redact });
          else encodeMedia(it.media.abs, abs, { speed: main.speed, keepAudio: main.keepAudio, width: main.w, height: main.h, redact: main.redact });
        } else if (main.type === 'still') {
          log(`定格 ${it.media.src} 第 ${main.at}s → ${main.rel}`);
          writeJpg({ w: main.w, h: main.h, data: rawFrame(it.media.abs, { at: main.at, width: main.w, height: main.h, hdr: it.media.info?.hdr ?? null }) }, abs, 2);
          if (main.redact) redactImage(abs, main.redact, main.w, main.h);
        } else {
          fs.mkdirSync(dir, { recursive: true });
          fs.copyFileSync(it.media.abs, abs);
          if (main.redact) redactImage(abs, main.redact, it.media.file.w, it.media.file.h);
        }
        made++;
      }
      next[name] = { key };
    }
    // 071 錄影換畫面疊化：找整個換掉的那一格、抽前一格當舊畫面（同一份錄影、同一段範圍不重算）
    if (main.type === 'video' && !it.media.noSwitch) {
      const ranges = (it.media.pieces || []).map((p) => [p.fms, Math.round((p.e - p.s) * 1000) / 1000]);
      const skey = JSON.stringify({ key, ranges, v: SWITCH });
      const ck = `${name}#${it.id}.switches`;
      let ts = idx[ck]?.skey === skey ? idx[ck].ts : null;
      try {
        if (!ts) { log(`找 ${it.id} 錄影換畫面的地方…`); ts = pickSwitches(sceneScores(abs, ranges)); }
        next[ck] = { skey, ts };
        it.media.swaps = [];
        ts.forEach((t) => {
          const at = switchTimes(it, [t])[0];
          if (at == null) return;
          const jpg = `${name.replace(/\.[^.]+$/, '')}-x${String(Math.round(t * 1000)).padStart(7, '0')}.jpg`, jabs = path.join(dir, jpg);
          if (idx[jpg]?.key !== key || !fs.existsSync(jabs)) {
            writeJpg({ w: main.w, h: main.h, data: rawFrame(abs, { at: Math.max(0, t - 1 / 30 - 0.005), width: main.w, height: main.h }) }, jabs, 3);
            made++;
          }
          next[jpg] = { key };
          it.media.swaps.push({ at, rel: `assets/media/${jpg}` });
        });
        if (it.media.swaps.length) swapLog.push(`${it.id} ${it.media.swaps.length}`);
      } catch (err) { log(`⚠ ${it.id} 找錄影換畫面失敗，這段不疊化：${err.message}`); }
    }
    // 072 下一段動畫要擦入、錄影後面沒有多的（plan.mjs freezeTail）：抽錄影最後一格，播完後定格墊在下面
    if (main.type === 'video' && it.freezeTail && it.media.pieces?.length) {
      const p = it.media.pieces[it.media.pieces.length - 1];
      let t = p.fms + (p.e - p.s) - 1 / 30 - 0.005;
      try { t = Math.min(t, probeDuration(abs) - 0.08); } catch { /* 量不到長度就照算的 */ }   // 變速檔最後一格的時間可能比算的早一點
      t = Math.max(0, Math.round(t * 1000) / 1000);
      const jpg = `${name.replace(/\.[^.]+$/, '')}-${it.id}-tail${String(Math.round(t * 1000)).padStart(7, '0')}.jpg`, jabs = path.join(dir, jpg);
      try {
        if (idx[jpg]?.key !== key || !fs.existsSync(jabs)) { writeJpg({ w: main.w, h: main.h, data: rawFrame(abs, { at: t, width: main.w, height: main.h }) }, jabs, 3); made++; }
        next[jpg] = { key };
        it.media.tail = `assets/media/${jpg}`;
      } catch (err) { log(`⚠ ${it.id} 抽最後一格失敗，接下一段動畫時錄影停在黑底上：${err.message}`); }
    }
    for (const lj of jobs.lenses) {
      const L = lj.lens;
      const ldir = path.join(out, lj.dir);
      const lname = path.basename(lj.dir);
      const lkey = JSON.stringify(lj.key);
      let map = idx[lname]?.key === lkey ? idx[lname].map : null;
      const count = map ? Math.max(...map) + 1 : 0;
      const file = (i) => `${String(i + 1).padStart(4, '0')}.jpg`;
      if (!map || !Array.from({ length: count }, (_, i) => fs.existsSync(path.join(ldir, file(i)))).every(Boolean)) {
        fs.rmSync(ldir, { recursive: true, force: true });
        const tmp = path.join(ldir, '.tmp');
        const image = it.media.kind === 'image';
        const files = extractFrames({ file: abs, ranges: image ? [{ at: 0, frames: 1 }] : L.ranges, crop: L.crop, size: L.C, dir: tmp, image });
        // 同一張畫面（錄影停著不動）只留一份，map 記第幾格用第幾張
        const seen = new Map();
        map = files.map((f) => {
          const h = createHash('sha1').update(fs.readFileSync(f)).digest('hex');
          if (!seen.has(h)) { seen.set(h, seen.size); fs.copyFileSync(f, path.join(ldir, file(seen.size - 1))); }
          return seen.get(h);
        });
        fs.rmSync(tmp, { recursive: true, force: true });
        made++;
      }
      next[lname] = { key: lkey, map };
      L.map = map;
      L.urls = Array.from({ length: Math.max(...map) + 1 }, (_, i) => `${lj.dir}/${file(i)}`);
    }
  }
  if (swapLog.length) log(`錄影換畫面疊化：${swapLog.reduce((a, x) => a + Number(x.split(' ')[1]), 0)} 處（${swapLog.join('、')}）→ 哪一段不要：那一段寫 "switches": false`);
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f !== 'index.json' && !f.startsWith('.') && !next[f]) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  if (media.length) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(idxFile, JSON.stringify(next, null, 2) + '\n'); }
  else if (fs.existsSync(idxFile)) fs.rmSync(idxFile);
  return made;
}

// --autofix：同一份輸入（影片長度、只有聲音的區間、版式、字幕）反覆檢查改過的 plan，不寫檔。
// 情境動畫段（模板填好的、內容設計動畫）由 materializeFills 補在段上的 src、layout 與標記照段 id 帶過去；#N@詞 用字數估的清單每次重算
function checkerOf({ base, filled, speaker, cues }) {
  const fill = new Map((filled.scenes || []).filter((s) => s?.type === 'custom' && s.id).map((s) => [s.id, s]));
  const specs = new Map();
  const specOf = (t) => { if (!specs.has(t)) { let sp = null; try { sp = readFillSpec(base.lib.customDir, t); } catch { sp = null; } specs.set(t, sp); } return specs.get(t); };
  return (pl) => {
    const plan = structuredClone(pl);
    for (const s of plan.scenes || []) {
      const f = s?.type === 'custom' ? fill.get(s.id) : null;
      if (!f) continue;
      if (f.src !== undefined) s.src = f.src;
      if (s.layout == null && f.layout != null) s.layout = f.layout;
      for (const k of ['__fillErrors', '__blank', '__beatOwner']) if (f[k] !== undefined) Object.defineProperty(s, k, { value: f[k], enumerable: false, configurable: true });
      // 動畫分鏡照這一次的 slots 重算：autofix 改了拍綁的詞（併拍、文字對時），沿用一開始算的表，那則提醒會一直在（032）
      // 只有拍點正本是 slots 的段（owner plan）要重算；手寫段的表在 work/designs/，autofix 改不到也不用重算（032 B6）
      if (f.__sheet !== undefined) {
        const spec = s.template && (f.__beatOwner ?? 'plan') === 'plan' ? specOf(s.template) : null;
        let sheet = f.__sheet;
        if (spec) try { sheet = renderSheet(spec, s.slots, s.id); } catch { /* 算不出來就沿用開始時的表 */ }
        Object.defineProperty(s, '__sheet', { value: sheet, enumerable: false, configurable: true });
      }
    }
    cues.approx = new Set();
    cues.voiceMoved = new Set();
    const res = resolvePlan({ ...base, plan });
    const spk = speakerIssues(speaker, res);
    return { errors: [...spk.errors, ...res.errors], warnings: [...spk.warnings, ...res.warnings], res };
  };
}

// --autofix：lib/autofix.mjs 的機械修法寫回 plan.json（只有真的改了才備份、寫檔）。
// 寫回之前 plan.json 被別人改過（剪輯台剛好存檔）就不寫：不能蓋掉使用者的修改
// --autofix --json：不寫檔，stdout 印 { fixes, plan }（--check-draft 用：草稿先在暫存檔修掉，只回報剩下要自己改的）
export function autofixCmd(P, flags, { log = console.log } = {}) {
  if (flags.json) { const out = log; log = () => {}; const r = autofixDry(P, flags); out(JSON.stringify(r)); return r.error ? 1 : 0; }
  const raw = fs.readFileSync(P.plan, 'utf8');
  let plan;
  try { plan = JSON.parse(raw); } catch (e) { log(`✖ ${rel(P.plan)} 不是合法的 JSON：${e.message} → 修好再跑`); return 1; }
  if (!Array.isArray(plan.scenes) || !plan.scenes.length) { log('自動修正：plan.json 還沒有段落，略過'); return 0; }
  const list = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : null);
  const { check } = build({ ...flags, check: true, json: false }, { log: () => {}, resolver: true });
  const out = autofixPlan(plan, check, { only: list(flags.only), keepSfx: list(flags['keep-sfx']) || [] });
  for (const l of summaryLines(out.fixes)) log(l);
  if (!out.fixes.length) return 0;
  if (fs.readFileSync(P.plan, 'utf8') !== raw) { log('⚠ plan.json 在自動修正途中被改過（剪輯台存檔？），這次沒有寫回 → 再跑一次 build.mjs --autofix'); return 1; }
  const indent = (raw.match(/\n([ \t]+)"/) || [])[1] || '  ';
  const nl = raw.includes('\r\n') ? '\r\n' : '\n';
  const bak = backupPlan(P.plan, 'autofix');
  writeAtomic(P.plan, `${JSON.stringify(out.plan, null, indent).replace(/\n/g, nl)}${nl}`);
  log(`（改之前的 plan.json 備份在 ${rel(bak)}）`);
  return 0;
}

function autofixDry(P, flags) {
  let plan;
  try { plan = JSON.parse(fs.readFileSync(P.plan, 'utf8')); } catch (e) { return { error: e.message, fixes: [] }; }
  if (!Array.isArray(plan.scenes) || !plan.scenes.length) return { fixes: [], plan };
  const list = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : null);
  const { check } = build({ ...flags, check: true, json: false }, { log: () => {}, resolver: true });
  const out = autofixPlan(plan, check, { only: list(flags.only), keepSfx: list(flags['keep-sfx']) || [] });
  return { fixes: out.fixes, plan: out.plan };
}

// resolver：--check 準備好輸入後不檢查，改回傳 check(plan)（lib/autofix.mjs 反覆驗證改過的 plan 用；不寫檔）
export function build(flags, opts = {}) {
  try { return buildNow(flags, opts); } finally { saveProbeCache(); }   // 這次問過 ffprobe 的檔記下來，下次 build 不用再問
}
function buildNow(flags, { log = console.log, delegateEncode = false, resolver = false } = {}) {
  const P = pathsFrom(flags);
  if (P.out) useProbeCache(path.join(P.out, '.cache', 'probe.json'));
  const json = !!(flags.check && flags.json);
  if (json) log = () => {};
  if (P.project) log(`專案：${rel(P.project)}`);
  if (!flags.check && !flags.prepare) recordScreenFrame(P, flags, log);
  // 093 字幕中文和英文、數字之間的半形空格：build 直接補進 rough.srt（#N@詞 找詞時不看空白，補了不影響）；--check 不寫檔
  if (!flags.check && !resolver && fs.existsSync(P.srt)) { const n = fixCjkSpaces(P.srt); if (n) log(`✓ 字幕補半形空格 ${n} 則（中文和英文、數字之間；寫回 ${rel(P.srt)}）`); }
  const { plan, cues, planText, srtText } = loadInputs(P);
  if (!flags.check && !flags.prepare && plan.scenes === undefined) throw new Error('plan.json 還沒有 scenes → 先跑 build.mjs --scaffold，照 work/分鏡素材/ 寫段落');
  // 背景的底片處理還在跑：等它，不要重複編碼（--scaffold 開的；長片約幾分鐘）。
  // 最多等 --wait 秒（預設 DEFAULT_WAIT），到了回 stillRunning，由 buildCli 印「⏳ 還在跑」、結束碼 75（032）
  if (!flags.check && !flags.prepare && P.project && jobState(P.project, 'prepare').state === 'running') {
    log('底片還在背景處理，等它做完…');
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const sec = Number(flags.wait ?? DEFAULT_WAIT);
    const until = Date.now() + (sec >= 0 ? sec : DEFAULT_WAIT) * 1000;
    while (jobState(P.project, 'prepare').state === 'running') {
      if (Date.now() >= until) return { ok: false, stillRunning: true };
      Atomics.wait(wait, 0, 0, Math.max(1, Math.min(1000, until - Date.now())));
    }
  }
  // 版式（009 FR-003）：--format > plan.json > 開工決策表 > 主軌寬高比；之後的幾何一律讀 canvas
  const fmt = resolveFormat({ projectDir: P.project, plan, flag: flags.format ?? null });
  const C = canvasOf(fmt.format);
  log(formatLine(fmt));
  const fmtErrors = formatErrors({ projectDir: P.project, plan, format: fmt.format, dims: fs.existsSync(P.video) ? probeDims(P.video) : null });
  // HyperFrames 版本（環境問題，只印這一行、不進 warnings；--check --json 看 versions）
  const hfv = hyperframesVersion(P.root);
  log(versionLine(hfv));
  const versions = { hyperframes: { pinned: hfv.pinned, installed: hfv.installed, ok: hfv.ok } };
  const lib = loadLib(P.templateDir, P.project);
  if (!lib.scenes.length) throw new Error(`找不到情境模板：${rel(path.join(P.templateDir, 'scenes'))}`);
  // 講者資料（shared/setting.json）：14 講者介紹的姓名、頭銜與 15 金句的出處預設值；沒設定就用 scene.json 的示範人物並提醒
  const speaker = readSpeaker(P.templateDir);
  lib.scenes = applySpeaker(lib.scenes, speaker);
  // 情境動畫模板段（template＋slots）：產生 compositions/<模板>-<段>.html，之後和手寫的 x 檔走同一條路（lib/custom-fill.mjs）
  const fills = materializeFills({ plan, outDir: P.out, lib, prune: !flags.check, format: fmt.format });
  // 036 截圖欄位（slot type shot）：圖片檔、前面某一段的完成態截圖；檔在不在、段對不對在這裡查，轉檔在下面 prepareShots
  const shots = checkShots({ plan, lib, projectDir: P.project });
  fills.errors.push(...shots.errors);
  fills.warnings.push(...shots.warnings);
  // 042 內容設計動畫裡的素材圖片（<img src="assets/images/…">）：圖在不在這裡查，縮圖在下面 prepareDesignImages
  const designImgs = designImages({ plan, projectDir: P.project, outDir: P.out });
  fills.errors.push(...designImgs.errors);
  // 032 B6：每段的動畫分鏡照拍點正本（模板段＝slots，手寫段＝work/designs/<段>.md），手改模板段第一次被發現就建鏡位腳本
  for (const n of attachBeats({ plan, P, lib, prune: !flags.check }).notes) log(n);
  const planHash = createHash('sha1').update(fs.readFileSync(P.plan)).digest('hex').slice(0, 8);
  // 講者調光＋瘦臉（006 的 ensureLook）：build 才做；瘦臉底片過期而且能跑時丟錯停下來（裁決 D4，contracts/look.md §3；✖ 原文是 006 的）
  const look = !flags.check && P.project ? ensureLook({ projectDir: P.project, plan, log, templateDir: P.templateDir, strict: true }) : null;
  const footSrc = look && path.resolve(look.footage) !== path.resolve(P.project, 'work', 'rough.mp4') ? look.footage : P.video;
  const assetVideo = path.join(P.out, 'assets', 'rough.mp4');
  const cp = readCutpoints(P);
  // 聲音處理（響度標準化＋剪接點微淡化）的戳記：來源、剪接點、參數任一變了就重新編碼底片
  const audioOpts = { loudnorm: !flags['no-loudnorm'], declick: !flags['no-declick'], level: plan.edit?.level === true };
  // 093 補錄：套用過的新錄音在重新編碼底片時接進人聲（換了就重新編碼）
  const retakes = P.project ? appliedRetakes(P.project) : [];
  const retakeSig = P.project ? retakeKey(P.project) : null;
  // 125 影片開頭的封面：assets/cover/ 的那張（或封面台選定、而且勾了「放到影片開頭」的）；放了兩張就停下來，不猜用哪一張
  let cover = P.project ? openCover(P.project) : null;   // 126 有封面＝整條時間軸往後（resolvePlan 的 cover）
  const coverErr = cover?.problem ? [cover.problem] : [];
  const stampFile = path.join(P.out, '.cache', 'footage-audio.json');
  const stamp = readStamp(stampFile);
  const wantKey = fs.existsSync(footSrc) ? audioKey({ src: footSrc, cutpoints: cp.list.map((c) => c.at), ...audioOpts, frame: plan.frame ?? null, look: look?.key ?? null, format: C.format, retakes: retakeSig }) : null;
  // 戳記也記底片本身的大小與時間：對不上（被別的行程寫過）就重新編碼。舊專案的戳記沒有這一欄，照舊算數
  const assetSame = (st) => { if (!st?.asset) return true; const a = fs.statSync(assetVideo); return a.size === st.asset.size && Math.abs(a.mtimeMs - st.asset.mtimeMs) < 2; };
  const fresh = !flags.reencode && fs.existsSync(assetVideo) && (!fs.existsSync(footSrc) || (fs.statSync(assetVideo).mtimeMs >= fs.statSync(footSrc).mtimeMs && stampMatches(stamp, wantKey) && assetSame(stamp)));
  if (!fresh && !fs.existsSync(P.video)) throw new Error(`找不到影片 ${rel(P.video)}`);
  if (!fresh && delegateEncode) return { ok: false, needEncode: true };   // cli 走背景工作（同時只有一條在寫、前景等太久結束碼 75）
  const projectDir = mediaRoot(P);
  const projectRel = projectDir ? projectLabel(P, projectDir) : 'projects/<專案>';
  // 疊上去的補錄（補錄台套用、放得進原本位置的）：不進底片——原本那一句靜音、新錄音另外放一條聲音（resolvePlan 的 retakes）
  const overlayList = P.project ? overlayRetakes(P.project) : [];
  const ctx = (videoDur, voiceOnly) => ({ plan, cues, videoDur, lib, outDir: P.out, sfxDir: P.sfx, projectDir, voiceOnly, cutpoints: cp.list, projectRel, canvas: C, retakes: overlayList, cover: !!cover?.file,
    motionOf: P.video ? (list) => handMotion(P.video, list, path.join(P.out, '.cache', 'hand-motion.json')) : null });

  // --check：不寫檔（只寫偵測快取）
  if (flags.check) {
    const src = fresh ? assetVideo : P.video;
    // 和 build 同一個長度：不超過 rough.mp4（重新編碼的音軌尾巴可能多約 0.1s）
    const videoDur = floorFrame(src === P.video || !fs.existsSync(P.video) ? probeDuration(src) : Math.min(probeDuration(src), probeDuration(P.video)));
    const rb = roughBlackCheck(projectDir, voiceOnlyOf(P, fs.existsSync(P.video) ? P.video : assetVideo, log), projectRel);
    const voiceOnly = rb.voiceOnly;
    if (resolver) return { P, check: checkerOf({ base: ctx(videoDur, voiceOnly), filled: plan, speaker, cues }) };
    const res = resolvePlan(ctx(videoDur, voiceOnly));
    const spk = speakerIssues(speaker, res);
    res.errors.unshift(...fmtErrors, ...rb.errors, ...styleErrors(P, res), ...spk.errors, ...coverErr);
    const capW = captionWarnings(cues, C, res.captionStyle);
    res.errors.unshift(...fills.errors);
    res.warnings.unshift(...fills.warnings, ...cp.warnings, ...boxWarnings(plan, src, C), ...textSyncOffWarnings(P, plan), ...spk.warnings, ...residualWarnings(P.project, plan), ...driftRuns(cues, cues.pauses).map((r) => driftText(cues, r, projectRel)));
    if (P.project && res.tm) {
      const lc = lookCheck({ projectDir: P.project, plan, templateDir: P.templateDir });
      res.errors.push(...lc.errors.filter((e) => !res.errors.includes(e)));
      // C-14 的決定：「build 會停下來：…」在 --check 維持 ⚠（--check 檢查的是 plan.json；check-json.md §2.7）
      res.warnings.push(...lc.warnings);
    }
    const clip = outroClipOf(res, P);
    if (res.tm) for (const b of ensureBriefs(P, plan, jsonItems(res))) if (!json) log(`補寫 ${b.brief}（${b.id} 是內容設計動畫，還沒有 brief；設計師照它的畫布和段內秒數做）`);
    if (json) {
      const top = res.tm ? jsonTop(res, { clip }) : jsonTop({ theme: res.theme }, {});
      const report = {
        schema: 2, ok: !res.errors.length, errors: res.errors, warnings: [...res.warnings, ...capW],
        planHash, rhythm: top.rhythm, theme: top.theme, format: C.format, canvas: [C.W, C.H], formatSource: fmt.source, versions,
        videoDur, outputDur: res.finalDur ?? res.outDur ?? videoDur, ending: endingJson(res),
        // 061 錄影畫面框（沒設定＝null）：win＝[x, y, w, h]；capTop＝量到的字幕底板上緣；from＝plan（這一集）／setting（預設、還沒記進 plan）
        screenFrame: res.screenFrame ? (({ scale, inset, auto, win, capTop, from }) => ({ scale, inset, auto, win, capTop, from }))(res.screenFrame) : null,
        voiceOnly, roughBlack: rb.black, voiceUncovered: top.voiceUncovered, uncovered: top.uncovered, cutpoints: cp.list, chapters: top.chapters,
        items: res.tm ? jsonItems(res) : [],
        sfxCount: top.sfxCount, sfxBudget: top.sfxBudget, outro: top.outro, bed: res.tm ? bedJsonOf(res, clip, cues, lib.outroGap) : null, moods: top.moods ?? [],
        edit: res.edit ?? DEFAULT_EDIT(),
        paths: { project: projectDir ? projectLabel(P, projectDir) : null, video: fromRoot(P, fs.existsSync(P.video) ? P.video : src), plan: fromRoot(P, P.plan), out: fromRoot(P, P.out) },
      };
      return { ok: report.ok, res, json: report };
    }
    printIssues(res, log, flags);
    for (const w of capW) log(`⚠ ${w}`);
    log('', reportText(res, { videoDur, tail: [outroLine(res.outro, clip), ...bedTail(res, clip, lib.chapterFade, lib.outroGap), ...endingLines(res.ending), openCoverLine(cover, P.project, res.edit)] }, flags));
    log(res.errors.length ? `\n未通過：${res.errors.length} 個錯誤（✖），${res.warnings.length + capW.length} 個提醒（⚠）。照 → 後面的建議改 plan.json 再跑一次。` : `\n通過：${res.items.length} 段，${res.warnings.length + capW.length} 個提醒（⚠）。`);
    return { ok: !res.errors.length, res };
  }

  // 構圖裁切 plan.frame＝[x, y, w, h]（畫布座標：橫式 1920×1080、16:9；直式 1080×1920、9:16）→ 換成來源影片的像素
  function frameCrop(pl, src) {
    if (!Array.isArray(pl.frame)) return null;
    const m = probeMedia(src), k = (m.width || C.W) / C.W, ev = (v) => Math.round(v * k / 2) * 2;
    const [x, y, w, h] = pl.frame;
    return { x: ev(x), y: ev(y), w: ev(w), h: ev(h) };
  }
  // 底片：專案的 work/rough.mp4 比較新才重新編碼
  let encoded = false, audioInfo = null;
  if (look) for (const l of look.report) log(l);
  if (!fresh) {
    log(`重新編碼底片 → ${rel(assetVideo)}（30fps、每秒一個關鍵影格${audioOpts.loudnorm ? `、人聲調到 ${LOUD_TEXT}` : ''}${audioOpts.declick && cp.list.length ? '、剪接點微淡化' : ''}${audioOpts.level ? '、人聲大小聲拉平' : ''}${retakes.length ? `、${retakes.length} 處補錄` : ''}）…`);
    audioInfo = encodeFootagePolished(footSrc, assetVideo, { cacheDir: path.join(P.out, '.cache'), cutpoints: cp.list.map((c) => c.at), ...audioOpts, retakes, crop: frameCrop(plan, footSrc), lut: look?.lut ?? null, canvas: C,
      onMeasure: () => log('量人聲響度（第一次會花一點時間，之後用快取）…') });
    fs.mkdirSync(path.dirname(stampFile), { recursive: true });
    const assetSt = fs.statSync(assetVideo);
    fs.writeFileSync(stampFile, JSON.stringify({ key: wantKey, info: audioInfo, asset: { size: assetSt.size, mtimeMs: assetSt.mtimeMs } }, null, 2) + '\n');
    encoded = true;
  } else if (stamp?.info) audioInfo = stamp.info;   // 沒重新編碼：報告用上次的數字
  const rawDur = probeDuration(assetVideo);
  // 完成影片長度不超過 rough.mp4：人聲響度標準化（loudnorm）會讓音軌尾巴多約 0.1s，容器長度跟著變長，最後幾格會沒有畫面
  const srcDur = fs.existsSync(P.video) ? probeDuration(P.video) : rawDur;
  const videoDur = floorFrame(Math.min(rawDur, srcDur));
  if (encoded) {
    const drift = r3(rawDur - srcDur);
    log(`底片長度：原檔 ${r3(srcDur)}s → 重新編碼 ${r3(rawDur)}s（差 ${drift}s）${Math.abs(drift) > 0.1 ? ' ⚠ 差超過 0.1s，字幕可能對不準' : ''}`);
  }
  if (flags.prepare) { log('底片處理好了'); return { ok: true }; }
  const rb = roughBlackCheck(projectDir, voiceOnlyOf(P, fs.existsSync(P.video) ? P.video : assetVideo, log), projectRel);
  const res = resolvePlan(ctx(videoDur, rb.voiceOnly));
  const spk = speakerIssues(speaker, res);
  res.errors.unshift(...fills.errors, ...fmtErrors, ...rb.errors, ...styleErrors(P, res), ...spk.errors, ...coverErr);
  res.warnings.unshift(...fills.warnings, ...cp.warnings, ...boxWarnings(plan, assetVideo, C), ...textSyncOffWarnings(P, plan), ...spk.warnings);
  // 人聲響度、音效比例（005 的 sfxBudget）、剪接點微淡化；音效比例的 ⚠ 已在 warnings 裡就不重印
  for (const l of audioReportLines(audioInfo, { ...audioOpts, cutpointsExist: cp.list.length > 0, sfx: res.sfxBudget })) {
    if (!(l.startsWith('⚠ ') && res.warnings.includes(l.slice(2)))) log(l);
  }
  printIssues(res, log, flags);
  for (const w of captionWarnings(cues, C, res.captionStyle)) log(`⚠ ${w}`);
  if (res.errors.length) {
    log(`\n未通過：${res.errors.length} 個錯誤，沒有產生任何檔案。照 → 後面的建議改 plan.json 再跑一次。`);
    return { ok: false, res };
  }
  const outDur = res.outDur;
  const capCues = res.cuesOut;

  // 產生內容（先全部組好，組不出來就不寫檔）
  const files = [];
  const sceneOf = new Map();   // 055 N4：情境檔 → 段（手改檔照起點平移用）
  for (const it of res.items) {
    if (it.type !== 'scene' || it.noHost) continue;   // noHost：02 章節角標段由常駐角標取代（音效照放）
    try {
      const a = assembleScene({ scene: it.scene, ctx: it.resolved.ctx, beats: it.resolved.beats, id: it.id, D: it.D, tone: it.resolved.tone, exitFade: it.exitFade, chapter: it.chapter, css: it.seg.css || '', chtag: !!it.seg.chtag && !res.chapterBadge, prev: it.prev, format: C.format });
      files.push([a.file, withTimes(a.html, it.start, it.D)]);   // 檔頭記產生時的段起點與段長（不算在雜湊裡）
      sceneOf.set(a.file, it);
    } catch (e) { res.errors.push(`${it.where} ${e.message}`); }
  }
  if (res.errors.length) { printIssues({ errors: res.errors.slice(-1), warnings: [] }, log); return { ok: false, res }; }
  const fxDir = path.join(P.templateDir, 'fx', 'effects');
  const fxUsed = [...new Set(res.items.filter((x) => x.type === 'fx').map((x) => x.fxDef.fileName))];
  for (const f of fxUsed) files.push([`compositions/${f}`, fs.readFileSync(path.join(fxDir, f), 'utf8')]);
  if (fxUsed.length) {
    const kit = fs.readFileSync(path.join(fxDir, 'fx-kit.js'), 'utf8');
    files.push(['compositions/fx-kit.js', kit]);
    // 字卡動態裡寫的是相對路徑 fx-kit.js：render 以子合成檔的位置解析（compositions/），HyperFrames 播放器以專案根目錄解析，兩處都放
    files.push(['fx-kit.js', kit]);
  }
  const capStyle = res.captionStyle;   // 035 字幕樣式（預設＝null）
  const capMarks = res.captionMarks || [];   // 038 重點字幕的句號（沒標＝空的，輸出和以前一樣）
  const capWords = res.captionWords || [];   // 047 只標幾個字的 [{ n, word }]
  const cap =buildCaptions(capCues, { duration: outDur, blackout: res.blackout || [], canvas: C, style: capStyle, marks: capMarks, words: capWords });
  files.push([cap.file, cap.html]);
  const bgOne = fs.existsSync(path.join(P.templateDir, 'bg.jpg'));
  // 風格包（plan.json "style"）：包裡有的檔先用，沒有的退回 shared/template/ 目前那一份
  const pack = res.style ? packDir(P.templateDir, res.style) : null;
  const localDesign = appliedDesign(P.project);
  const srcOf = (f) => (localDesign && fs.existsSync(path.join(localDesign.dir, f)) ? path.join(localDesign.dir, f) : pack && fs.existsSync(path.join(pack, f)) ? path.join(pack, f) : path.join(P.templateDir, f));
  if (localDesign) log(`本集風格：work/design/drafts/${localDesign.id}（主色 ${localDesign.color}）`);
  const has = (f) => fs.existsSync(srcOf(f));
  // 暗色（plan.json "theme": "dark"）先用 bg-*-dark.jpg；沒有那張就退回亮色那張並 ⚠
  const dark = res.theme === 'dark';
  const bgMissDark = [];
  const bgPick = (f) => {
    const d = f.replace(/\.jpg$/, '-dark.jpg');
    if (dark && has(d)) return d;
    if (dark) bgMissDark.push(d);
    return has(f) ? f : bgOne ? 'bg.jpg' : null;
  };
  const bgMap = { fs: bgPick('bg-fs.jpg'), side: bgPick('bg-side.jpg'), ch: bgPick('bg-ch.jpg') };
  if (pack) {
    const own = [...PACK_KIT, ...Object.values(bgMap).filter(Boolean)].filter((f) => fs.existsSync(path.join(pack, f)));
    const miss = [...PACK_KIT, ...Object.values(bgMap).filter(Boolean)].filter((f) => !fs.existsSync(path.join(pack, f)));
    log(`風格包：${res.style}（${packRelOf(P.templateDir, pack)}/：${own.join('、') || '沒有檔'}${miss.length ? `；${miss.join('、')} 用 shared/template/ 目前的` : ''}）`);
  }
  const bg = bgMap.fs || bgMap.side || bgMap.ch ? bgMap : false;
  if (dark) log(`主題：暗色（plan.json "theme": "dark"）：背景 ${Object.values(bgMap).filter(Boolean).join('、') || '無'}；主合成與每個子合成的 <html> 加 data-theme="dark"`);
  if (bgMissDark.length && pack) log(`⚠ 暗色背景圖 ${bgMissDark.map((f) => `${packRelOf(P.templateDir, pack)}/${f}`).join('、')} 不存在，先用亮色那張 → 暗色三張補進這個風格包，或這支改回亮色`);
  else if (bgMissDark.length) log(`⚠ 暗色背景圖 ${bgMissDark.map((f) => `shared/template/${f}`).join('、')} 不存在，先用亮色那張 → 換風格時暗色三張一起放進 shared/template/`);
  // 插入素材的檔（放大鏡的逐格要先抽好，主合成才知道每一格用哪一張）
  const mediaN = prepareMedia(res.items, P.out, log);
  const holds = prepareHolds(res.holds || [], assetVideo, P, log);
  try { prepareShots({ jobs: shots.jobs, out: P.out, log }); prepareDesignImages({ jobs: designImgs.jobs, out: P.out, log }); } catch (e) { log(`✖ ${e.message} → 換一張圖（.png .jpg .webp）`); return { ok: false, res }; }
  // 片尾模板（033）：片尾卡的圖複製進 assets/brand/、訂閱動畫轉成透明 webm（同檔不重做）
  let ending;
  try { ending = prepareEnding(res.ending, P.out); } catch (e) { log(`✖ 片尾：${e.message} → 換一個檔：node shared/template/tools/brand.mjs ending --subscribe <檔>，或這一集不要片尾：build.mjs --set ending=false`); return { ok: false, res }; }
  try { cover = prepareOpenCover(cover && { ...cover, ...res.edit.cover, lead: res.tm.lead }, P.out, { W: C.W, H: C.H }); } catch (e) { log(`✖ 影片開頭的封面：${e.message} → 換一張 JPG、PNG 或 WebP`); return { ok: false, res }; }
  if (cover?.note) log(`⚠ ${cover.note}`);
  // 片尾（052）：講完接原始錄影 tail.dur 秒（不定格），主合成讓畫面和聲音一起淡出；原始錄影接不上（或講者有瘦臉底片）才凍結最後一格；兩種都做不出來就照舊在片尾暗掉
  let tail = null;
  if (res.tail) {
    const last = res.footage?.clips?.at(-1);
    const roughEnd = last ? last.ms + (last.e - last.s) : outDur;
    const lookFoot = path.resolve(footSrc) !== path.resolve(P.video);
    const src = P.project && !lookFoot ? liveSource({ projectDir: P.project, roughEnd, dur: res.tail.dur }) : { why: lookFoot ? '講者用的是瘦臉底片，原始錄影接上去臉會變' : '沒有專案資料夾' };
    const live = src.source ? { source: src.source, from: src.from, avail: src.avail, crop: frameCrop(plan, src.source), lut: look?.lut ?? null, canvas: C, gainDb: audioInfo?.gainDb ?? 0 } : null;
    const base = { asset: assetVideo, outDir: P.out, at: r3(roughEnd - 1 / 30), dur: res.tail.dur };
    let made = prepareTail({ ...base, live });
    if (made.error && made.retry) { log(`⚠ 片尾接原始錄影做不出來（${made.error}）→ 改成最後一格定格再淡出`); made = prepareTail(base); }
    else if (!live) log(`⚠ 片尾接不上原始錄影（${src.why}）→ 最後一格定格再淡出`);
    if (made.error) { log(`⚠ 片尾做不出來（${made.error}）→ 這次照舊在片尾最後 ${res.tail.fade} 秒暗掉`); res.finalDur = r3(res.finalDur - res.tail.dur); res.tail = null; }
    else {
      res.tail = { ...res.tail, live: made.live, avail: made.live ? live.avail : 0, voiceFade: made.live ? 0 : res.tail.voiceFade };
      if (made.made) log(`片尾：${made.live ? `接原始錄影 ${res.tail.avail} 秒${res.tail.avail < res.tail.dur ? '，再停在最後一格' : ''}` : `最後一格定格 ${res.tail.dur} 秒`} → ${rel(path.join(P.out, made.file))}`);
      tail = { ...res.tail, file: made.file };
    }
  }
  const finalDur = res.finalDur ?? outDur;
  // 結尾配樂：量 wav 長度決定起播點，淡入淡出與增益烤進檔案（005 的 renderBgmClip，同參數不重做）
  const clip = outroClipOf(res, P);
  // 底樂（選用）：鋪滿整支片（含片尾卡）、照人聲壓低；有剪輯台剪段時主軌的時間對不上，改成整段固定音量；靜音（bed.volume 最小值）＝不放
  const bp = res.bed?.muted ? null : bedPlanOf(res, clip, lib.outroGap);
  let bed = null;
  if (bp) {
    let r;
    // 094 章節卡那幾秒底樂收掉（只聽章節音效）：卡片開始前淡出完、結束後淡入
    res.bedDips = chapterDips(res, bp, lib.chapterFade);
    try { r = renderBedClip(res.bed.file, path.join(P.out, 'assets'), { dur: bp.dur, gainDb: res.bed.gainDb, key: res.tm?.cuts?.length ? null : assetVideo, fadeIn: bp.fadeIn, fadeOut: bp.fadeOut, dips: res.bedDips, dipFade: lib.chapterFade }); }
    catch (e) { log(`✖ 底樂（${res.bed.music}）：${e.message}；這一集不要底樂就在 plan.json 第一層寫 "bed": { "music": null }`); return { ok: false, res }; }
    bed = { file: posix(path.relative(P.out, r.file)), at: bp.at, dur: r.dur };
  }
  let outro = null;
  if (clip) {
    const r = renderBgmClip(res.outro.file || path.join(P.sfx, `${res.outro.music}.wav`), path.join(P.out, 'assets'), { from: clip.from, dur: clip.dur, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, gain: clip.gain });
    outro = { file: posix(path.relative(P.out, r.file)), at: clip.at, dur: r.dur };
  }
  // 人物去背層：規格寫 "matte": true 的模板動畫（x-wall…），把那一段的講者去背、疊在動畫上（lib/matte.mjs；檔在就沿用）
  const mt = ensureMattes({ outDir: P.out, root: path.resolve(HERE, '..', '..', '..'), items: res.items, tm: res.tm, assetVideo, log, speakerBox: res.globals.speakerBox });
  if (mt.made || mt.reused) log(`人物去背層：${mt.made + mt.reused} 段（新做 ${mt.made}、沿用 ${mt.reused}）`);
  if (mt.problems.length) { for (const x of mt.problems) log(`✖ [${x.id}] ${x.msg}`); return { ok: false, res }; }
  const swapKit = swapKitOf(res.items, P.out);   // 123 換字、變形：有用到才載入
  const mainOpts = { holds, swapKit, items: res.items, videoDur: outDur, pip: res.globals.pip, sideShift: res.globals.sideShift, panelSide: res.globals.panelSide, cardSide: res.globals.cardSide, speakerSide: res.globals.speakerSide, speakerBox: res.globals.speakerBox, bg, footage: res.footage, editFx: res.editFx, cues: res.cuesOut, outro, bed, badges: res.badges || [], canvas: C, moods: res.moods || [], zooms: res.zooms || null, ending, cover, tail, userSfx: res.userSfx || [], retakes: res.retakes?.length ? overlayAssets({ outDir: P.out, cues: res.retakes, list: overlayList, rough: P.video, asset: assetVideo, log }) : [] };
  if (mainOpts.retakes.length) log(`補錄：${mainOpts.retakes.length} 處新錄音疊在原本那一句上（初剪、底片都沒動）`);
  const main = buildMain({ ...mainOpts, captions: cap });
  let test = null;
  if (flags.test) {
    const m = String(flags.test).match(/^\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*$/);
    if (!m) throw new Error('--test 要寫成「起點,秒數」，例如 --test 41,4');
    const t0 = Number(m[1]), len = Number(m[2]);
    if (t0 >= outDur) throw new Error(`--test 起點 ${t0}s 超過影片長度 ${outDur}s`);
    const capT = buildCaptions(capCues, { duration: r3(Math.min(len, outDur - t0)), offset: t0, compId: 'captions-test', blackout: res.blackout || [], canvas: C, style: capStyle, marks: capMarks, words: capWords });
    files.push([capT.file, capT.html]);
    test = buildMain({ ...mainOpts, captions: capT, test: { t0, len } });
    test.t0 = t0;
  }
  // 不燒字幕的完成影片（--nocaps，deliver.mjs --no-captions）：整支、拿掉字幕層；放 compositions/ 底下（根目錄會變第二個 root），路徑同測試片段
  const nocaps = flags.nocaps ? buildMain({ ...mainOpts, captions: null, test: { t0: 0, len: finalDur } }) : null;
  // 剪映素材（--capcut）：每段一支透明底的合成（時間窗＝那一段），加一支主軌；render 交給 capcut.mjs
  const capcut = flags.capcut ? capcutParts(res, { mainOpts, outDur, captions: cap, format: C.format }) : null;
  if (capcut) for (const c of capcut.comps) files.push([c.file, c.html]);
  // 暗色：主合成、測試片段、build 產生的子合成（情境、字卡動態、字幕）都加 data-theme="dark"；情境動畫 x-*.html 不是 build 產生的，跟著主合成的 <html> 走
  if (dark) {
    for (const e of files) if (e[0].endsWith('.html')) e[1] = withTheme(e[1], 'dark');
    main.html = withTheme(main.html, 'dark');
    if (test) test.html = withTheme(test.html, 'dark');
    if (nocaps) nocaps.html = withTheme(nocaps.html, 'dark');
  }
  const projectJson = fs.readFileSync(path.join(HERE, 'project', 'hyperframes.json'), 'utf8');
  files.push(['hyperframes.json', projectJson]);
  files.push(['meta.json', JSON.stringify({ id: 'hyperframes', name: 'auto-edit' }, null, 2) + '\n']);

  // 保護：index.html 被改過就整個停下來
  const manifest = readManifest(P.out);
  const W = makeWriter(P.out, manifest, !!flags.force);
  const idx = path.join(P.out, 'index.html');
  if (!flags.force && fs.existsSync(idx)) {
    const cur = fs.readFileSync(idx, 'utf8');
    if (cur !== main.html && !W.isUntouched('index.html', cur)) {
      throw new Error(`${rel(idx)} 被手改過（可能是舊專案在 Studio 存檔）：把想要的改動搬進 plan.json（時間、slots、css），再加 --force 重跑；直接覆寫會蓋掉手改`);
    }
  }
  // 055 N4：手改過的情境檔（下面不覆寫）：plan.json 的起點或段長改了 → 秒數照起點差平移、const D 換新段長（lib/hand-shift.mjs）；認不出的寫法 ✖
  if (!flags.force) {
    const shiftErr = [];
    for (const [f, content] of files) {
      const it = sceneOf.get(f), abs = path.join(P.out, f);
      if (!it || !fs.existsSync(abs)) continue;
      const cur = fs.readFileSync(abs, 'utf8');
      if (cur === content || W.isUntouched(f, cur)) continue;
      const r = shiftHand({ hand: cur, fresh: content, t0: it.start, d: it.D, id: it.id, file: f, where: it.where });
      if (r.html != null && r.html !== cur) fs.writeFileSync(abs, r.html);   // 還是手改檔（雜湊對不上），下面照樣不覆寫
      if (r.line) log(r.line);
      shiftErr.push(...r.errors);
    }
    if (shiftErr.length) {
      for (const e of shiftErr) log(`✖ ${e}`);
      log(`\n未通過：${shiftErr.length} 個錯誤，其他檔案都沒有產生。照 → 後面的建議改好再跑一次。`);
      return { ok: false, res };
    }
  }

  // 寫檔（完成影片的資料夾先建好，render 的 -o 才寫得進去）
  fs.mkdirSync(P.out, { recursive: true });
  if (P.project) for (const d of OUTPUT_DIRS) fs.mkdirSync(path.join(P.project, d), { recursive: true });
  // kit 的畫廊與給工人看的風格說明不進專案（illus-gallery.jpg 1.7 MB）；illus.js／illus.css 照常複製
  const kitSkip = ['icons.json', 'illus-gallery.html', 'illus-gallery.jpg', 'illus-style.md', 'style-switch.js'];
  // 035：字幕另外的字體只複製這一集選到的那一個（每個 3–17 MB），授權檔也一樣
  const capFont = capStyle ? CAP_FONTS[capStyle.font] : null;
  const capKeep = new Set([...fontFiles(capStyle, { bold: capMarks.length > 0 || capWords.length > 0 }).map((x) => x.file), ...(capFont?.files.length ? [fontLicense(capFont)] : [])]);
  const fontSkip = EXTRA_FONT_FILES.filter((f) => !capKeep.has(f));
  let kitN = copyDir(path.join(P.templateDir, 'kit'), path.join(P.out, 'kit'), [...kitSkip, ...PACK_KIT, ...fontSkip, ...SWAP_FILES.filter((f) => !swapKit.includes(f))]);
  // 主色與外框：風格包的（沒有就 shared/template/kit/ 的）；比內容，換包時同樣大小的 brand.css 也會換
  for (const f of PACK_KIT) {
    const src = localDesign && fs.existsSync(path.join(localDesign.dir, f)) ? path.join(localDesign.dir, f) : pack && fs.existsSync(path.join(pack, f)) ? path.join(pack, f) : path.join(P.templateDir, 'kit', f);
    if (fs.existsSync(src) && copyIfDiff(src, path.join(P.out, 'kit', f))) kitN++;
  }
  // 自備音效蓋過內建的同名檔（--sfx 指到別的資料夾時不套；測試用 AUTO_EDIT_NO_LOCAL_SFX=1 關掉）
  const localSfx = localSfxDir(path.resolve(P.templateDir, '..'));
  const useLocal = !flags.sfx && process.env.AUTO_EDIT_NO_LOCAL_SFX !== '1' && fs.existsSync(localSfx);
  const mine = useLocal ? fs.readdirSync(localSfx).filter((x) => /^[a-z][a-z0-9-]*\.wav$/.test(x)) : [];
  // 被自備蓋掉的就不先抄內建的：不然每次 build 都抄兩次、修改時間一直變，deliver 以為音效換了、整支重畫
  if (fs.existsSync(P.sfx)) for (const f of fs.readdirSync(P.sfx).filter((x) => x.endsWith('.wav') && !mine.includes(x))) copyIfChanged(path.join(P.sfx, f), path.join(P.out, 'assets', 'sfx', f));
  if (useLocal) {
    for (const f of mine) copyIfChanged(path.join(localSfx, f), path.join(P.out, 'assets', 'sfx', f));
    if (mine.length) log(`自備音效 ${mine.length} 顆（shared/sfx-local/）：${mine.map((f) => f.slice(0, -4)).join('、')}`);
  }
  if (hfShim(P.out)) log('專案在工作區外面：寫了 work/hyperframes/node_modules/.bin/hyperframes，npx hyperframes 會用工作區釘住的版本');
  if (bg) for (const f of new Set(Object.values(bg).filter(Boolean))) copyIfDiff(srcOf(f), path.join(P.out, 'assets', f));
  const generated = new Set();
  for (const [f, c] of files) { W.write(f, c); generated.add(f); }
  // 108：整段畫面疊在講者小視窗上面＝小視窗裡沒有人（ppa-01-1 3:14–3:39）；有就是工具的上下層算錯，不寫出去
  const hid = coveredPips(main.html);
  if (hid.length) throw new Error(`講者小視窗被蓋住、看不到人：${hid.slice(0, 6).map((x) => `${x.id}（${clock2(x.start)}–${clock2(x.end)}，被 ${x.by} 蓋住）`).join('、')} → 這是工具的上下層問題，不要改版面繞過去，把這行回報`);
  W.write('index.html', main.html); generated.add('index.html');
  // 057 剪輯台的背景音樂軌：記下這次做進 index.html 的底樂和做進去的音量（滑桿即時試聽只補差的 dB）；靜音不動它（取消靜音時快速試聽還有上一條可以播）
  if (!res.bed?.muted) writeBedInfo(P.out, bed && { file: bed.file, music: res.bed.music, volume: res.bed.volume ?? 0, at: bed.at, dur: bed.dur });
  // 076 剪輯台的片尾：記下這次做進 index.html 的片尾配樂（烤好淡入淡出與音量的那一段）和片尾卡（圖、金句、接在影片後面幾秒），快速試聽照它播
  writeEndInfo(P.out, {
    outro: outro && { file: outro.file, music: res.outro.music, at: outro.at, dur: outro.dur, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut },
    ending: ending?.card?.file && ending.dur > 0 ? { at: outDur, dur: ending.dur, image: ending.card.file, quote: ending.card.quote?.lines ?? [], motion: ending.card.motion ?? null } : null,
  });
  writeOpenInfo(P.out, cover);   // 125 這次做進去的是哪一張：封面換了，剪輯台的預覽要更新
  // index.html 的修改時間＝最後一次 build：內容沒變也更新時間（剪輯台「完成影片預覽是舊的」、audit、status、qc 都拿它和 plan.json 比；
  //   剪輯台存檔時已經重新產生過，再跑 build 不重寫 index.html，舊時間會讓它們誤報「plan.json 比 index.html 新」）
  if (W.res.same.includes('index.html')) { const now = new Date(); fs.utimesSync(path.join(P.out, 'index.html'), now, now); }
  // 058 剪輯台的即時生效：記下這次做進去的聲音（人聲、音效、素材原聲、背景音樂、範圍音量、各段的音量）和「拿掉這些欄位、字幕樣式、整則重點字幕之後」的指紋。
  //   剪輯台拿它算完成影片預覽要補多少（只補差的倍數）、判斷「跟上次 build 比只差直接套得上的欄位」（聲音、字幕樣式、重點字幕；不用按更新預覽）。
  //   用 build 開頭讀到的那一份 plan.json、字幕（build 途中被改過也是記這次做進去的）；index＝這一份對到的 index.html 時間
  const planIn = JSON.parse(planText);
  let lookIn;
  try { lookIn = lookKey({ plan: planIn, templateDir: P.templateDir }); } catch { lookIn = undefined; }   // 和剪輯台同一個退路：照 plan.json 原樣
  writeLiveInfo(P.out, { fp: liveFingerprint(planIn, srtText, sha1, { bedDefault: lib.musicDefault, look: lookIn }), sound: soundOf(planIn) });
  if (test) { W.write(TEST_FILE, test.html); generated.add(TEST_FILE); }
  if (nocaps) { W.write(NOCAPS_FILE, nocaps.html); generated.add(NOCAPS_FILE); fs.writeFileSync(path.join(P.out, NOCAPS_SRT), captionSrt(cap)); }
  if (capcut) {
    fs.writeFileSync(path.join(P.out, 'capcut.json'), JSON.stringify({ v: 1, planHash, format: C.format, duration: capcut.main.duration, segs: capcut.segs, main: capcut.main }, null, 2) + '\n');
    fs.writeFileSync(path.join(P.out, 'capcut.srt'), capcut.srt);
  }
  // 舊的產生檔（plan 拿掉的段）：沒被手改才刪
  const removed = [];
  for (const f of Object.keys(manifest.files)) {
    if (generated.has(f) || [TEST_FILE, NOCAPS_FILE, 'compositions/captions-test.html'].includes(f) || CAPCUT_RE.test(f)) continue;
    const abs = path.join(P.out, f);
    if (!fs.existsSync(abs)) { delete manifest.files[f]; continue; }
    if (W.isUntouched(f, fs.readFileSync(abs, 'utf8'))) { fs.unlinkSync(abs); delete manifest.files[f]; removed.push(f); }
  }
  manifest.planHash = planHash;   // 和 --check --json 的 planHash 相同（004 的 qc storyboard 用來判斷截圖是不是最新的）
  fs.writeFileSync(path.join(P.out, '.build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  // 032 C10：寫完專案的 index.html 記一筆（一般 build、--storyboard、--review 都走這裡）；--out 指到別處時不是這個專案的產物，不記
  if (P.project && path.resolve(P.out) === path.join(P.project, 'work', 'hyperframes')) markStep(P.project, 'build');

  log('', reportText(res, { videoDur, tail: [outroLine(res.outro, clip), ...bedTail(res, clip, lib.chapterFade, lib.outroGap), ...endingLines(res.ending), openCoverLine(cover, P.project, res.edit)] }, flags));
  log(`\n產生：${W.res.written.length} 個檔（沒變 ${W.res.same.length}）；kit 更新 ${kitN} 個檔${mediaN ? `；插入素材更新 ${mediaN} 個` : ''}${removed.length ? `；刪掉舊檔 ${removed.join('、')}` : ''}`);
  if (W.res.skipped.length) log(`⚠ 這些檔被手改過，沒有覆寫：${W.res.skipped.join('、')} → 把改動搬進 plan.json 後加 --force`);
  if (test) {
    const clip = path.relative(P.out, path.join(P.project || path.resolve(P.out, '..', '..'), 'output', 'test-clips', 'test-clip.mp4')).split(path.sep).join('/');
    log(`測試片段：${rel(path.join(P.out, TEST_FILE))}（${test.t0}s 起 ${test.duration}s）→ cd ${rel(P.out)} && npx hyperframes render -c ${TEST_FILE} --quality draft -o ${clip}`);
    for (const it of test.skipped) log(`⚠ ${it.id} 在 ${it.start}s 就開始了，測試片段不含這段（要看完整段，把起點改成 ${it.start}）`);
  }
  // FR-032：字幕保留帶照版式（直式 y 1280–1420，不是畫面底部）
  log(`字幕保留帶檢查：cd ${rel(P.out)} && npx hyperframes check --caption-zone "${captionZoneArg(C)}"`);
  return { ok: true, res, written: W.res.written, skipped: W.res.skipped, removed };
}

async function cli() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n?/, '').replace(/^ \* ?/gm, '')); return 0; }
  modeOf(flags);
  const P = pathsFrom(flags, process.cwd(), { needProject: !flags.list && !flags.gallery });
  if (flags.list) {
    const lib = loadLib(P.templateDir, P.project);
    if (flags.json) console.log(JSON.stringify({ sounds: Object.fromEntries(Object.entries(lib.sfx).map(([k, v]) => [k, { ...v, file: `shared/sfx/${k}.wav`, exists: fs.existsSync(path.join(P.sfx, `${k}.wav`)) }])), scenes: lib.scenes.map(({ template, dir, ...s }) => s), fx: lib.fx.map(({ file, ...f }) => f),
      media: { keys: MEDIA_KEYS, fields: MEDIA_FIELDS.map(([field, values, dflt, note]) => ({ field, values, default: dflt, note })) } }, null, 2));
    else console.log(listText(lib));
    return 0;
  }
  if (flags.gallery) {
    const r = runGallery(P.templateDir, { only: flags.only ? flags.only.split(',') : null });
    for (const f of r.made) console.log(`→ ${rel(f)}`);
    for (const e of r.problems) console.log(`✖ ${e}`);
    return r.problems.length ? 1 : 0;
  }
  if (flags.template) P.templateArg = ['--template', flags.template];
  // --check --json：印 lib/check-project.mjs 的 checkProject（qc、versions、deliver 在行程內直接呼叫同一個；拍點正本遷移在它裡面做）
  // （--use 不能和 --check 一起用：留給下面照舊丟錯）
  if (flags.check && flags.json && flags.use == null) {
    const j = (await import('./lib/check-project.mjs')).checkProject(flags.project, flags);
    console.log(JSON.stringify(j, null, 2));
    return j.ok ? 0 : 1;
  }
  // 032 B6：拍點正本的遷移，每個專案第一次跑 build 自動做一次（--migrate-beats 是作者手動檢查用，不看標記）
  const beatLib = () => loadLib(P.templateDir, P.project);
  if (flags['migrate-beats']) {
    const r = migrateBeats(P, { lib: beatLib(), dryRun: !!flags['dry-run'] });
    console.log(`拍點正本遷移${flags['dry-run'] ? '（--dry-run：只印、不寫檔）' : ''}：${r.lines.length ? `${r.lines.length} 段` : '沒有要動的段'}`);
    for (const l of r.lines) console.log(`  ${l}`);
    return 0;
  }
  if (P.project) { const mig = ensureBeatsV2(P, { lib: beatLib }); if (!flags.json) for (const l of mig.lines) console.log(l); }
  if (flags.say != null && flags.said == null) flags.said = saidOf(flags);
  if (flags.use != null && !flags['framing-done']) throw new Error('--use 只能和 --framing-done 一起用 → 例 --framing-done --use suggested');
  const label = P.project ? projectLabel(P, P.project) : 'projects/<專案>';
  if (flags.framing || flags['framing-done']) {
    const deps = { label, scaffold: () => { runScaffold(P, flags, { loadLib, slotSummary, voiceOnlyOf }); return 0; } };
    return flags.framing ? framingCmd(P, flags, deps) : framingDoneCmd(P, flags, deps);
  }
  if (flags.set != null || flags.unset != null) return planSetCmd(P, flags, { label });
  if (flags['to-design']) return toDesignCmd(P, flags['to-design'], { label, templateArg: P.templateArg || [] });
  if (flags.scaffold) { runScaffold(P, flags, { loadLib, slotSummary, voiceOnlyOf }); return 0; }
  if (flags.spec) return specCmd(P, flags.spec);
  if (flags.icons) return iconsCmd(flags.icons, { loadLib, templateDir: P.templateDir });
  if (flags.pics) return picsCmd(flags.pics, { kitDir: path.join(P.templateDir, 'kit') });
  if (flags.words) return wordsCmd(P, flags.words);
  if (flags.show) return showAt(P, flags);
  if (flags.autofix) return autofixCmd(P, flags);
  if (flags.map) return mapCmd(P, flags.map);
  if (flags['map-merge']) return mapMergeCmd(P);
  if (flags.outline) return outlineCmd(P, flags.outline);
  if (flags['design-status']) return designStatusCmd(P);
  if (flags['design-canvas']) return designCanvasCmd(P, flags['design-canvas'], { reset: !!flags.reset });
  if (flags['check-draft']) return checkDraft(P, flags['check-draft']);
  if (flags['merge-drafts']) return mergeDrafts(P, flags, { loadLib });
  if (flags.storyboard) return storyboardCmd(P, flags, { loadLib });
  if (flags['apply-storyboard']) return applyCmd(P, flags, { loadLib });
  if (flags.review) return reviewCmd(P, flags, { loadLib });
  // 底片先在背景處理（--scaffold 會自動開）；同一支正在跑就等它，不要重複編碼
  if (flags.prepare) return runJob({ project: P.project, name: 'prepare', argv: process.argv.slice(1), waitSec: 0, again: true, log: () => {}, run: async () => (build(flags).ok ? 0 : 1) });
  return buildCli(flags, P);
}

// 真的產生檔案的 build：底片要重新編碼時交給背景工作 prepare，同一個專案同時只有一條在寫，shell 逾時也不會留下寫到一半的檔。--check 不編碼，直接跑
async function buildCli(flags, P) {
  const viaJob = !!P.project && !flags.check && !isJobChild('prepare');
  const waitSec = flags.wait != null ? Number(flags.wait) : DEFAULT_WAIT;
  if (!(waitSec >= 0)) throw new Error(`--wait 要是秒數，現在是「${flags.wait}」`);
  const argv = [fileURLToPath(import.meta.url), '--project', P.project, '--prepare',
    ...['template', 'format', 'plan', 'srt', 'video', 'out', 'sfx'].flatMap((k) => (flags[k] ? [`--${k}`, flags[k]] : [])),
    ...['no-loudnorm', 'no-declick', 'reencode'].filter((k) => flags[k]).map((k) => `--${k}`)];
  const sameCmd = () => `node ${rel(fileURLToPath(import.meta.url))} ${process.argv.slice(2).map((a) => (/^[\w./:@=-]+$/.test(a) ? a : `"${a}"`)).join(' ')}`;
  const job = async () => {
    const code = await runJob({ project: P.project, name: 'prepare', argv, again: true, waitSec, log: console.log, run: () => 1 });
    if (code === STILL_RUNNING) console.log(sameCmd());
    return code;
  };
  // build() 裡等背景底片處理等到 --wait 上限還沒好：和 runJob 逾時同一種訊息、結束碼 75
  const still = () => {
    const st = jobState(P.project, 'prepare');
    console.log(`\n⏳ prepare 還在跑（${st.startedAt ? `已經 ${Math.round((Date.now() - st.startedAt) / 1000)} 秒，` : ''}背景繼續，不用重開）`);
    for (const l of nextLines('再跑一次同一條指令會接著等，不會重跑', sameCmd())) console.log(l);
    return STILL_RUNNING;
  };
  // 別條指令開的還在跑：接著等（失敗也沒關係，下面會照現在的 plan 重新判斷）
  if (viaJob && jobState(P.project, 'prepare').state === 'running' && await job() === STILL_RUNNING) return STILL_RUNNING;
  let r = build(flags, { delegateEncode: viaJob });
  if (r.stillRunning) return still();
  if (r.needEncode) {
    const code = await job();
    if (code !== 0) return code;
    r = build({ ...flags, reencode: false });
    if (r.stillRunning) return still();
  }
  if (r.json) console.log(JSON.stringify(r.json, null, 2));
  return r.ok ? 0 : 1;
}

// ---------- --show 收時間（032 A9④）----------
// 使用者說「第 75 秒那張卡」：先換成那一秒所在的段再交給 showCmd。秒數是完成影片的（--check --json 的 out.start／out.end，
// 和 --check 報告的「起–迄」欄同一套）
const CLOCK_RE = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/;
export function parseClock(s) {
  const m = String(s ?? '').trim().match(CLOCK_RE);
  return m ? (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]) : null;
}
const clockOf = clock2;
// → { hit: [那一秒在畫面上的段（疊加段會有好幾段）], prev, next（前後最近的段） }
export function segsAt(items, t) {
  const list = items.filter((it) => it?.out && Number.isFinite(it.out.start) && Number.isFinite(it.out.end));
  const hit = list.filter((it) => it.out.start <= t + 1e-6 && t < it.out.end - 1e-6);
  const prev = list.filter((it) => it.out.end <= t + 1e-6).sort((a, b) => b.out.end - a.out.end)[0] || null;
  const next = list.filter((it) => it.out.start > t + 1e-6).sort((a, b) => a.out.start - b.out.start)[0] || null;
  return { hit, prev, next };
}
const segDesc = (it) => `${it.id}（${it.label || it.key || it.type}｜${clockOf(it.out.start)}–${clockOf(it.out.end)}）`;

function showAt(P, flags) {
  const toks = String(flags.show).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  if (!toks.some((x) => parseClock(x) != null)) return showCmd(P, flags.show, { loadLib });
  let items;
  try { items = build({ ...flags, show: undefined, check: true, json: true }, { log: () => {} }).json?.items || []; } catch (e) { console.log(fail(e.message)); return 1; }
  if (!items.length) { console.log(fail('算不出每一段在完成影片的時間（plan.json 還有 ✖ 或還沒有段落）', '先跑 build.mjs --check 照 → 修好，或直接用段 id：--show s05')); return 1; }
  const ids = [];
  let bad = 0;
  for (const tok of toks) {
    const t = parseClock(tok);
    if (t == null) { ids.push(tok); continue; }
    const r = segsAt(items, t);
    if (!r.hit.length) { bad++; console.log(fail(`完成影片 ${clockOf(t)} 沒有段落`, `前後最近的段：${[r.prev, r.next].filter(Boolean).map(segDesc).join('、') || '沒有'}（時間看 build.mjs --check 報告的「起–迄」欄）`)); continue; }
    console.log(`${tok} → ${r.hit.map(segDesc).join('、')}`);
    ids.push(...r.hit.map((it) => it.id));
  }
  if (!ids.length) return 1;
  const code = showCmd(P, [...new Set(ids)].join(','), { loadLib });
  return bad ? 1 : code;
}

// --check --json 出錯時也印齊 schema 2 的鍵（specs/contracts/check-json.md §5）
export function errorJson(message) {
  return { schema: 2, ok: false, errors: [message], warnings: [], planHash: null, rhythm: null, theme: null, format: null, canvas: null, formatSource: null,
    versions: { hyperframes: { pinned: null, installed: null, ok: false } },
    videoDur: null, outputDur: null, ending: null, screenFrame: null, voiceOnly: [], roughBlack: [], voiceUncovered: [], uncovered: [], cutpoints: [],
    chapters: [], items: [], sfxCount: {}, sfxBudget: { perMinuteAvg: 0, over: [], dense: [], loud: [] },
    outro: null, bed: null, moods: [], edit: null, paths: {} };
}

// 底樂的報告行：有設定（plan.json 的 bed 或工作區預設）才印，沒設定的人看不到這一行
// 126 有片頭封面時底樂從封面結束才開始：bedPlan、bedDips 都用「底樂自己的秒數」算，at＝在完成影片的起點
const bedPlanOf = (res, clip, gap) => {
  const lead = res.tm?.lead || 0, p = bedPlan(res.bed, { outDur: r3((res.finalDur ?? res.outDur) - lead), outroAt: clip ? r3(clip.at - lead) : null, gap });
  return p && { ...p, at: r3(p.at + lead) };
};
const chapterDips = (res, bp, fade) => (bp ? bedDips(res.items.filter((x) => x.key === 'chapter' && x.start != null).map((x) => (bp.at ? { ...x, start: r3(x.start - bp.at), end: r3(x.end - bp.at) } : x)), { fade, dur: bp.dur }) : []);
function bedTail(res, clip, fade = 0, gap = 0) {
  if (!res.bed) return [];
  const bp = bedPlanOf(res, clip, gap);
  return [bedLine(res.bed, bp, { ducked: !res.tm?.cuts?.length, dips: res.bed.music && !res.bed.muted ? chapterDips(res, bp, fade) : [], dipFade: fade, outroGap: clip ? gap : null })];
}
// --check --json 的 bed（057 剪輯台的背景音樂軌）：鋪的範圍、淡入淡出和上面那一行同一套算法；壓低的區間照字幕與 rough.mp4 量的說話停頓
function bedJsonOf(res, clip, cues, gap = 0) {
  if (!res.bed) return null;
  const ducked = !res.tm?.cuts?.length;
  return bedJson(res.bed, bedPlanOf(res, clip, gap),
    { tm: res.tm, ducked, ducks: ducked && res.bed.music ? bedDucks(cues, cues.pauses) : [] });
}

// --check --json 的 ending（033）：qc 用 at、dur 排除片尾卡的靜止與無聲；停點 ③ 用 quote、subscribe 問使用者
function endingJson(res) {
  const e = res.ending;
  if (!e || e.off) return null;
  return { at: res.outDur, dur: e.dur, quote: e.card?.quote?.lines.join(e.card.quote.manual ? '／' : '，') ?? null, quoteLines: e.card?.quote?.lines ?? null, quoteManual: !!e.card?.quote?.manual, quoteFrom: e.card?.quote?.from ?? null, motion: e.card?.quote ? e.card.motion ?? null : null, subscribe: e.subscribe?.n ?? null, notes: e.notes };   // motion＝片尾金句的文字動畫（077）
}

// 結尾配樂的起播點：量 shared/sfx/<music>.wav 的長度（一次 ffprobe）
function outroClipOf(res, P) {
  if (!res.outro?.music) return null;
  const f = res.outro.file || path.join(P.sfx, `${res.outro.music}.wav`);
  if (!fs.existsSync(f)) return null;
  const clip = outroClip(res.outro, probeDuration(f), res.finalDur ?? res.outDur);
  // 080 只播的那一段比整首小聲（前奏）：補回來，增益和報告的「比人聲小 N dB」才是聽到的那一段
  const boost = clip ? partBoostDb(f, clip, path.join(P.out, '.cache')) : 0;
  return clip && boost > 0 ? { ...clip, gain: clip.gain * Math.pow(10, boost / 20), boost } : clip;
}

// 用 realpath 比對（lib/cli.mjs）：從 symlink 路徑執行時（例如 shared/template 是連結）也要跑，不能靜默 exit 0
if (isMain(import.meta.url)) {
  const wantJson = process.argv.includes('--json') && process.argv.includes('--check');
  cli().then((code) => { process.exitCode = code; }, (e) => {
    // --check --json：出錯也只印 JSON（剪輯台讀 stdout）
    if (wantJson) console.log(JSON.stringify(errorJson(e.message), null, 2));
    else console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  });
}
