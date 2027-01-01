#!/usr/bin/env node
/**
 * 版面量測：在瀏覽器裡把 work/hyperframes/ 跳到每一段的中點、完成態（段尾前 0.6 秒）與每個靜止畫面，量出破版與節奏問題（零依賴，只用 Node 22 與 HyperFrames 的 Chrome）
 *
 *   node shared/template/tools/audit.mjs --project projects/<專案>               只量第二層 custom（x 開頭、type: "custom"）
 *   node shared/template/tools/audit.mjs --project projects/<專案> --all         連情境模板一起量（字卡動態、media 段不量）
 *   node shared/template/tools/audit.mjs --project projects/<專案> --fix-center    框裡的字沒上下置中的，直接把修法寫進內容設計動畫檔（可加 --only；框的大小、位置不變）
 *   node shared/template/tools/audit.mjs --project projects/<專案> --only x01,s03 只量這幾段（字卡動態要量就用這個指名）
 *   node shared/template/tools/audit.mjs --project projects/<專案> --json        stdout 只印一個 JSON
 *   node shared/template/tools/audit.mjs --project projects/<專案> --format portrait  照直式量（不寫就照 plan.json 的 format、製作進度.md 的「版式」列、主軌寬高比；第一行印版式與來源）
 *   node shared/template/tools/audit.mjs --project projects/<專案> --only x03 --shots --sheet  工人自查只跑這一條：這段的 --check 一行、⚠，加量測與截圖拼圖
 *     --only：其他段的 ✖ 只印一行「其他段有 N 個 ✖（不影響這段）」，只有這段自己的 ✖ 與全域的 ✖ 才量不了（平行工人互相不擋）
 *     --shots：每個取樣時刻（中點、靜止、完成態）存一張 work/audit-shots/<段 id>-<秒>.jpg（重跑先清掉這段的舊圖）
 *     --sheet：再把每段的截圖拼成一張 work/audit-shots/sheet-<段 id>.jpg，每格標時間，只印這張的路徑（--sheet 自動開 --shots）
 *   --jobs N：同時開幾個 Chrome 量（預設 4、最多 8；每 3 段開一個，段少就少開）；順序與結果和 --jobs 1 一樣
 *   --verbose：多印全表（每段的量測時間與結果）、每張截圖的路徑、節奏備註；預設只印 ✖、⚠ 與統計
 *
 * 量的是 build 產生的 work/hyperframes/index.html（只改了 custom 檔不用重 build）。plan.json 比 index.html 新時：沒帶 --only（主代理）會先 build 再量
 * （build 沒過就 ✖ 並印 build 的 ✖；底片要重新編碼就叫你先跑 build）；帶 --only（子代理不能 build）就 ✖、不量、不出拼圖，把那一行原文交回主代理。
 * --only 每跑一次記一次那幾段的心跳（work/.jobs/beats/，build --design-status 用來判斷子代理有沒有在動）。
 * 段落起迄取自 build.mjs --check（完成影片秒數，和完成影片預覽、snapshot 的秒數一樣）。完成態那一刻全部還在動（退場比 0.6 秒長）時，每次往前 0.3 秒找靜止的畫面。
 * custom 段另外讀時間軸，在每個停 ≥ 0.4 秒的靜止畫面再量一次（每段最多 8 次），並檢查節奏。
 * 和 npx hyperframes snapshot／check 用同一個 runtime 與 seek（__player.renderSeek），所以量到的就是 render 的版面；約 2–5 秒一段。
 *
 * ✖ 錯誤（一定要修，結束碼 1）
 *   文字撐破容器   文字超出最近的有底有框盒（卡片、膠囊、節點）
 *   內容被裁掉     文字或卡片超出 overflow:hidden／固定寬高的框，被切掉
 *   超出畫面       內容超出 1920×1080
 *   進字幕區       內容下緣 y > 920（R4.1；滿版底、從頂撐到底的面板不算）
 *   壓到子母畫面   全畫面版型（layout: "fullscreen"、04 家族）、這一刻有子母畫面時，內容進到 x 1424–1888、y 581–951
 *   ── 直式（版式是直式時；全畫面 custom、04 家族、01、字卡動態縮放進上半面板，量縮放前的 1920×1080 座標；其他段用 1080×1920 量）──
 *   直式會被切到   portrait-window：縮放的段裡帶 id 的絕對定位元素超出舞台窗 x 120–1300、y 130–880（01 是 x 160–1760、y 260–870）
 *   直式被介面蓋住 unsafe：不縮放的段，內容進到上方 y < 240、下方 y > 1440、右側按鈕列 x 940–1080 × y 840–1440
 *   進字幕區       不縮放的段改量直式字幕保留帶 y 1280–1420（超出畫面改量 1080×1920；不量子母畫面）
 *   ⚠ 鏡頭推會切到 portrait-cam：縮放的段裡 P.cam 每個停點（倍率＋位移）換算的鏡頭容器外框，超出舞台看得到的範圍 x 73–1347、y 130–909（完成態判一次）
 *   ⚠ 垂直不平衡   縮放的段內容區改成舞台窗 y 130–880
 *   script 出錯    custom 的 <script> 丟錯（時間軸沒建好，畫面停在初始狀態）
 *   對不上         index.html 的段落起點和 plan.json 不同（改了 plan.json 沒重跑 build）
 *   未定位頂層     custom 的 root 或 .fill 直接底下的元素不是 position: absolute（R7.3 骨架）
 *   標題壓到內容   custom 的標題列（.sc-wcard__bar、.sc-pill、data-audit-title）下緣蓋到下面的內容
 *   綁句失敗       custom 的 P.at 找不到句子、詞或這段的 cue 表
 *   拍在段尾之後   custom 的 P.at 落在淡出（沒有淡出就是段尾）之後，播出時看不到
 *   開場來不及     custom 檔頭【D 下限】的第一拍下限（例 T1 ≥ 3.1）不成立：開場的主卡、骨架還沒做完，站就先出來（換了開場就把檔頭那一行改成新的下限）
 *   示意元件讀不到 data-illus-src 的檔不在 work/hyperframes/illus-local/、data-illus 不是畫廊的 22 個元件也沒 ILLUS.register（畫面上是空的）
 *   大字被切掉     text-cut（055，只量內容設計段和手改過的模板檔）：data-layout-allow-overflow 的字一部分超出畫面左右下緣（直式縮放段：縮放後看得到的範圍）、或被會裁切的祖先切掉；allow-overflow 對字只放行頂到上緣；整列在框外（捲走了）、比框寬 1.5 倍（跑馬燈）不算
 * ⚠ 提醒
 *   壓到講者       透明版型（layout: "overlay"、下方字卡等）的內容蓋到 plan.json 的 speakerBox（面積比例；custom 與用 css 移位的段 ≥ 2%、
 *                  沒移位的模板 ≥ 40%；不管哪種段，蓋到臉的位置（框上緣往下約三成的中間，lib/audit-rules.mjs faceZone）≥ 5% 也報；
 *                  和 build 的碰撞提醒同門檻；03 側邊欄期間講者框加上 sideShift）
 *   字太小         文字 < 30px（橫式的內容設計動畫 < 60px；直式：畫面上 < 48px；縮放的段 字級 × 縮放倍率 < 48px，全畫面 custom 縮 0.8475 要寫 ≥ 57px；模板段改法是換內容設計動畫）
 *   半像素邊       有底或有框的元素邊緣離整數 px ≥ 0.2（直邊與框線會糊，R8.4）
 *   段長不符       custom 檔寫死的 data-duration／const D 和 --check 報告的段長不同（結尾用 P.end() 不帶參數就不檢查）
 *   ── 下面只量 custom（R8 #6、style.md〈節奏〉）──
 *   間距不足       標題到下面的內容 < 24px（目標 ≥ 40px）
 *   區塊重疊       兩個有底或有框的區塊（或圖片）互相蓋到（svg 線稿與連接線不算區塊）
 *   nowrap 餘裕不足 不換行的文字離框 < 7px
 *   右側空白過多   框裡內容最右緣到框內緣 > 80px（置中、撐滿父層的橫條、同一欄等寬的、data-width-shared 不算）
 *   垂直不平衡     全畫面的內容在 y 120–870 裡，上下留白差 > 40px（內容設計動畫、舞台標 data-layout-grow 的模板只量完成態）
 *   內距不足       文字框內距：左右 < max(24, 0.45×字級)、上下 < max(14, 0.28×字級)，容許 2px（圓形、≤ 2 字的徽章、kit 元件不算）
 *   行高不足       文字框裡 line-height < 1.25×字級（字級 ≥ 100px 的數字不算）
 *   太貼近角標     096：全畫面段的內容沒壓到右上角小節角標，但離它不到 16px（派工說明寫的「離它至少 16」）
 *   徽章沒上下置中 096：圓形徽章裡的字（1–3 字）、或圓形徽章在一列的容器（膠囊、步驟列）裡，上下留白差 > max(4px, 高的 10%)
 *   框線被蓋住     096：流內的子元素（圖片、影片、有底的區塊）蓋到父層的框線 ≥ 1px（父層被 flex 擠窄，或子元素寬度沒扣框線）
 *   開頭一閃       096：custom 段開頭 0.05 秒還沒有、0.7 秒內才進場的內容，1.5 秒前就整個不見（0.05、0.35、0.7、1.1、1.5 秒各量一次；量不到、或縮到不到 20%）
 *   退場沒跟上     096：段尾半畫面面板（.sc-side）收回去時，疊在面板上、不在面板裡的內容留在原地
 *   同一秒新元素太多 任何 1 秒內新出現 > 2 個元素（亮框、同位置換內容、跟著卡片 0.6 秒內一起出現的不算）
 *   間隔太短       兩個新元素出現的時間差 < 0.12 秒
 *   完成態停太短   兩個 P.at 綁句點之間，畫面最長的靜止 < 1.2 秒（拍前就開始的動作算到它結束為止）
 *   最後一幕太短   最後一個動作結束到淡出（或收尾退場）< 1.5 秒（段長以 plan.json 為準，排到段尾之後的動作不算）
 *   段尾不夠       custom 檔頭【D 下限】的「D ≥ T4 + 5.2」不成立（回均衡這類排在最後一拍之後的動作會落到段外；拍點常數照 P.at 算，用到的名字不是 P.at 就不驗）
 *   下限改過       custom 檔頭【D 下限】的開場、段長下限比範例原檔小或被刪掉（範例用 <title> 的說明對回 shared/template/custom/）
 *   字級比範例小   custom 的元素（id／class 去掉前綴對回範例）字級比範例小（sc-tNN、style、<style> 的 font-size）：字放不下要縮文案或加寬容器
 *   綁句對不上     custom 的 P.at('#N')、P.at('#N@詞') 那一拍出現的字（站名、項目），在這段的另一句才講到（數字、英文整個詞比，中文取 2–4 字；刪除線、底線、位移不算出現；找不到不報）
 *   畫面沒有變化   custom 段裡連續 > 6 秒沒有任何動作（進場、點亮、焦點切換、描線、數字變化、位移都算動作），而那段時間有字幕句在講
 *   主角讓位       121：custom 段裡大元素（≥ 90×90）停好之後又移開 ≥ 40px，讓位給接著進場的東西（移開那一刻畫面上沒有別的，標題不算）→ 一進場就放在最後的位置；故事要它走過去的加 data-allow-move
 *   卡片長高       121：寬 ≥ 200 的卡在進場之後又變高 ≥ 40px → 一開始就是最後的大小，每一列的格子先在
 *   閃一下就不見   121：有 8 個字以上的東西，從出來到收掉 < 1.5 秒 → 留在畫面上，下一組排旁邊
 *   同時好幾處在動 123：內容設計動畫、手改過的模板逐格量，同時 2 處在變 ≥ 0.5 秒、或 3 處（有東西在移動）≥ 0.2 秒 → 一次只動一處；故事要一起動的加 data-allow-move
 *   換字新舊疊在一起 123：同一個位置換字，舊的還看得見新的就出來了 → 用 P.retext（舊的先退乾淨、新的才進）；同樣的字換顏色不算
 *   消失太快       124：淡掉的過程（九成亮到一成）看得到不到 0.17 秒 → 0.4 秒 sine.inOut、提早 0.4 秒開始；只量舞台有 data-soft-exit 的（124 之後的空白畫布）；同一個位置已經有新的出來了、加了 data-allow-move 的不算
 *   換圖中間空一下 124：同一個位置換圖，舊的不見 0.13～0.5 秒後新的才出現 → P.swap；範圍同上；整個畫面一起換掉、加了 data-allow-move 的不算
 *   沒有動畫分鏡   這段的拍點正本沒有「#### 動畫分鏡 <段 id>」表（模板段照 plan.json 產生；內容設計動畫、手改過的模板段在 work/designs/<段 id>.md；拍型照 shared/template/BEATS.md §3）
 *   分鏡用了沒做的動作 分鏡「動態」欄寫了某個動作，custom 檔裡沒有對應的 P.*（例：寫「漣漪」卻沒有 P.ripple）
 *   分鏡沒寫的動作 custom 檔裡有 P.spot／P.dim／P.idle／P.cam，分鏡表一拍都沒寫聚焦、退焦、漂浮、鏡頭（多半是範例沒改到的殘留）
 *   ── 下面只量有示意插圖元件（kit/illus.js 的 .il）的段；量元件邊緣時描邊外擴 2px ──
 *   標籤太長       示意動畫裡標題列以外的字 > 10 字（字只當標籤，完整句子交給字幕）
 *   插圖太小       完成態所有元件的外框聯集 < 卡片內部（扣標題列）面積 50%（主角是圖）
 *   閃爍           同一個元素出現 → 退場 → 再出現超過 1 次（狀態依序換，不明滅來回）
 *   線比節點早     連接線開始描的時候還有元件在進場（先有節點再畫線）
 *   ── 版面（012；data-layout 容器，kit/scene-layout.js 的 SceneLayout.measure，版面座標、只量完成態；free 也量）──
 *   同一列沒對齊   layout-row-align：同列（上下範圍重疊）沒有標籤的元件，插圖中線 y 差 > 4px ⚠、> 16px ✖（data-align="middle" 全部量；沒有 data-layout 的段量手排的插圖，只報 ⚠）
 *   間距不一樣     layout-gap：同列（欄）≥ 3 個元件，相鄰間距最大差 > 8px
 *   內容群沒置中   layout-center：內容群在內容區左右留白差 > 16px（data-justify="start"／"end"：左／右留白不是 48±8px），或 data-align=center 時上下留白差 > 24px
 *   內距不夠       layout-pad：內容群到內容區邊 < 40px（左右）／< 32px（上下）
 *   標籤沒對齊插圖 layout-label：標籤中心和插圖中心差 > 4px（標籤在右邊的量上下）
 *   標籤不在同一條線 layout-label-row：同一列有標籤的元件，標籤上緣差 > 4px（row 預設底對齊；data-align="middle" 不量）
 *   連接線不對     layout-link：data-links 產生的與手寫的線（兩端各靠一個元件 ≤ 48px），端點離元件外框 < 4 或 > 32px、離邊中點（直線看兩個插圖重疊段的正中）> 8px、穿過別的元件
 *   ── 055 作者回饋（只量內容設計段 design: true 和手改過的模板動畫檔；工具產生的 x-* 範本不量；量的是畫面 px，直式縮放段先乘縮放倍率）──
 *   大字自動換行   text-wrap：字級 ≥ 120px、沒有 nowrap，排出來的行數比 <br> 多
 *   線穿過字／卡片 line-cross：svg 裡只描邊的線（長 ≥ 40px，每 8px 取一點）落在字（外擴 4px）或有底卡片（外擴 12px）裡；線頭、線尾接著卡片的連接線、總長 < 80px 的箭頭頭和勾勾不算
 *   卡片空太多     card-space：有底色的卡（≥ 300×200）裡字（含圖示）只占 < 30%，最大的字還能放大 ≥ 1.4 倍（完成態）
 *   卡片寬度不一致 sibling-width：同一個父層 ≥ 3 張同 class、裝字的卡（高 ≥ 100），寬度最大／最小 > 1.1（完成態；一路變寬／變窄的金字塔不算）
 *   內容沒置中     hcenter：完成態的卡、圖片、圖示（長寬 ≥ 40px）排成的一列（字不算），在色塊（寬 ≥ 240）裡左右留白差 > max(24, 寬 4%)；直式整組（連同排在旁邊的字）離舞台窗／安全區中心 > 48px
 *   大字被講者擋太多 matte-glyph：去背的疊加段字級 ≥ 120 的字在中點、完成態和講者遮罩比，被擋 > 10% 的字超過 1 個、或一個字被擋 > 50%（還沒有去背檔就不量）
 *   ── 055 下面三條：dup-word、text-heavy 也一樣（內容設計段、手改過的模板檔），bind-late 量所有 custom ──
 *   同一個詞出現兩次 dup-word：完成態同一張卡裡上下相鄰的兩行字有同一個詞（2 字中文、3 字母以上英文；同一組並排的項目不算）
 *   疊在講者身上的字太多 text-heavy：疊加段（不縮放）完成態 > 24 字（數字不算、英文一個詞算一字）
 *   卡上的字比講的晚 bind-late：P.at('#N@詞') 那一拍出現的字，在第 N 句比「詞」更早就開始講，差 > 0.5 秒
 * ✖ 分鏡對齊（custom，有「#### 動畫分鏡 <段 id>」表的段）
 *   分鏡表表頭不對 表頭要是「| 拍 | 講到（綁句） | 畫面上出現什麼 | 動態（設計系統語彙） | 焦點 | 音效拍點 |」（示意動畫段後面多「插圖元件（狀態） | 位置 |」兩欄）
 *   缺拍           分鏡某一拍的綁句（#N@詞＋偏移；同一個句號的幾拍算一組）±0.5 秒內沒有 P.at（「段起點 #N」那一拍是開場，不用 P.at）
 *   多出來的 P.at  檔裡用句號的 P.at 不在分鏡任何一拍 ±0.5 秒內
 *   語彙不存在     「動態」欄的動作不在 shared/template/BEATS.md §2 的名稱裡（括號裡的對象與參數、＋0.15 這類時間、「同拍 N」不算）
 *   插圖元件不存在 示意動畫的「插圖元件（狀態）」欄不是畫廊的 22 個、沒有 ILLUS.register、illus-local/ 也沒有那個 svg
 *   插圖清單不對   「#### 插圖清單 <段 id>」的來源不是畫廊／圖示組合／新建 SVG、寫畫廊但畫廊沒有、新建 SVG 還沒畫（illus-local/ 沒有檔）
 *   分鏡綁句算不出 分鏡的 #N@詞 在這段字幕裡找不到
 * v2 微動（漂浮、呼吸、虛線流動、背景環境、慢推）不算「動作」：完成態停留、最後一幕、畫面沒有變化、靜止取樣都排除；
 * 同一個 P.* 呼叫（錯拍群組、逐字）算 1 個新元素；彗星頭、漣漪、聚焦光、光澤、螢光筆、劃線、背景層不量版面。
 * 正在補間的元素（進場、退場途中）不判；刻意的例外標 data-layout-allow-overflow／data-layout-allow-caption-zone／data-layout-ignore
 * （和 npx hyperframes check 同一組標記），以及 data-layout-allow-overlap／data-layout-allow-slack／data-layout-allow-tight／data-width-shared、
 * data-allow-uneven（卡片不同寬）／data-allow-repeat（刻意重複的詞）／data-justify="start"／"end"（刻意靠一邊）（只有 audit 認得）。
 *
 * 選填：--chrome <路徑>（預設用 HyperFrames 下載的 chrome-headless-shell）、--runtime <hyperframe.runtime.iife.js>；測試用：--template <shared/template 資料夾>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, pathsFrom, projectLabel, loadLib } from './build.mjs';
import { findChrome, findRuntime, openSessions, openBrowser, freshRefsScript, matteAlphaAt } from './lib/audit-browser.mjs';
import { createHash } from 'node:crypto';
import { groupWarnings, runCount } from './lib/flow.mjs';
import { contactSheet, poolOn } from './lib/raster.mjs';
import { FULL, gateCheck, pickItems, sampleTimes, layoutOf, pipOnAt, speakerWarnOf, judgeSample, mergeFindings, formatFinding, customDuration, fmtT, CANVAS, portraitPlan,
  judgeLayout, judgeMotion, steadyFindings, crowdFindings, fadeFindings, stillTimes, cueFindings, motionUnits, busySpans, cueTextFindings, atNames, staticFindings, floorFindings, fontShrinkFindings, rootSelectorFindings,
  judgeFeedback, matteGlyphFindings, bindLateFindings, judgeEdges, EDGE } from './lib/audit-rules.mjs';
import { matteKindOf, matteFrontOf } from './lib/matte.mjs';
import { templateFor, formatReport as checkTable } from './lib/plan.mjs';
import { beatFindings, noSheetFinding, illusListFindings } from './lib/audit-beats.mjs';
import { loadPics, picOfSrc } from './lib/pics.mjs';
import { judgeIllus, illusMotionFindings, illusNameFindings, illusSrcOwners, designColorFindings, designRotateFindings } from './lib/audit-illus.mjs';
import { judgeLayoutRules } from './lib/audit-layout.mjs';
import { resolveFormat, formatLine, canvasOf } from './lib/canvas.mjs';
import { touchBeat, logAudit } from './lib/tries.mjs';
import { splitFlag, valueOf, isMain } from './lib/cli.mjs';
import { ensureBeatsV2, beatSourceOf, libOf } from './lib/beat-source.mjs';
import { fillStateOf } from './lib/custom-fill.mjs';
import { r3Round as r3 } from './lib/time.mjs';

const VALUE_FLAGS = ['project', 'only', 'chrome', 'runtime', 'template', 'format', 'jobs'];
export const JOBS = { default: 4, max: 8 };
const rel = (p) => path.relative(process.cwd(), p) || '.';

// --shots：量的每個取樣時刻（中點、靜止、完成態）各存一張截圖到 work/audit-shots/<段 id>-<秒>.jpg（子代理看不到 snapshot，用這個看自己那段；改完 x 檔不用 build）。用法寫在 auto-edit-motion 步驟 3、references/design.md、worker-brief.md
export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`看不懂的參數「${a}」（用 --help 看用法）`);
    const [k, inline] = splitFlag(a);   // 只在第一個 = 切
    if (VALUE_FLAGS.includes(k)) [flags[k], i] = valueOf(argv, i, k, inline);   // 缺值、或下一個是另一個旗標就丟錯
    else if (['all', 'json', 'help', 'shots', 'sheet', 'verbose', 'review', 'fix-center'].includes(k)) flags[k] = true;
    else throw new Error(`沒有 --${k} 這個參數（用 --help 看用法）`);
  }
  return flags;
}

export function jobsOf(v) {
  if (v == null) return JOBS.default;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > JOBS.max) throw new Error(`--jobs 要是 1–${JOBS.max} 的整數，現在是「${v}」→ 改成 1–${JOBS.max}，或不寫（預設 ${JOBS.default}）`);
  return n;
}

// 107 置中的修法集中在動畫檔第一個 </style> 前的一塊（再跑一次會合併，不會越疊越多）
export function centerStyle(html, fixes) {
  const A = '    /* 107 自動置中（audit.mjs --fix-center） */', Z = '    /* 107 end */', i = html.indexOf(A), all = new Map();
  let body = html;
  if (i >= 0) {
    const j = html.indexOf(Z, i);
    for (const m of html.slice(i, j).matchAll(/^ {4}([^{\n]+) \{ (.+) \}$/gm)) all.set(m[1], m[2]);
    body = html.slice(0, i) + html.slice(j + Z.length + 1);
  }
  for (const [sel, css] of fixes) all.set(sel, css.split('; ').map((x) => `${x} !important`).join('; '));
  const k = body.indexOf('</style>');
  if (k < 0 || !all.size) return html;
  const at = body.lastIndexOf('\n', k) + 1;
  return `${body.slice(0, at)}${A}\n${[...all].map(([s, c]) => `    ${s} { ${c} }`).join('\n')}\n${Z}\n${body.slice(at)}`;
}

// custom 檔寫死的長度要等於段長；不等時時間軸不是短了（最後一段沒被取樣）就是多了。結尾寫 P.end()（不帶參數）或用 P.dur() 的檔不檢查（長度自動等於段長）
export function durationWarnings(items, outDir) {
  const out = [];
  for (const it of items) {
    if (it.type !== 'custom' || !it.file) continue;
    const f = path.join(outDir, it.file);
    if (!fs.existsSync(f)) continue;
    const { duration, constD, autoEnd } = customDuration(fs.readFileSync(f, 'utf8'));
    if (autoEnd) continue;
    const bad = [['data-duration', duration], ['const D', constD]].filter(([, v]) => v != null && Math.abs(v - it.D) > 0.05);
    if (bad.length) out.push({ id: it.id, label: it.label, level: 'warn', rule: 'duration', el: null, at: [], t: null,
      msg: `段長不符：${it.file} 寫 ${bad.map(([k, v]) => `${k} ${v}`).join('、')}，--check 報告的段長是 ${it.D}s`, fix: `把結尾改成 P.end()（不帶參數，長度自動等於段長）並刪掉 const D；或把 data-duration 與 const D 都改成 ${it.D}` });
  }
  return out;
}

// 頁面的 JS 錯誤：量的那幾段的子合成出錯 → 那一段 ✖（時間軸沒建好，量到的是沒有動畫的初始狀態）；其他 → ⚠
// 011：「[ILLUS] 讀不到 data-illus-src=…」→ 用到那個檔的段 ✖（htmlOf(item) 回那段 custom 檔原文；契約 illus.md §4、§5.7）
export function scriptErrors(errors, items, htmlOf = () => '') {
  const findings = [], warnings = [];
  const seen = new Set();
  for (const e of errors) {
    const il = illusSrcOwners(e.text, items, htmlOf);
    if (il && il.items.length) {
      for (const it of il.items) {
        if (seen.has(`${it.id}|illus|${il.src}`)) continue;
        seen.add(`${it.id}|illus|${il.src}`);
        findings.push({ id: it.id, label: it.label, level: 'error', rule: 'illus-src', el: null, at: [], t: null, kind: 'illus',
          msg: `${it.file || it.compId} 的 data-illus-src="${il.src}" 讀不到（畫面上那個元件是空的）`, fix: `檔案放在 work/hyperframes/${il.src}（路徑相對主合成 index.html），照 shared/template/kit/illus-style.md 畫；或改用畫廊的元件 data-illus="…"` });
      }
      continue;
    }
    const m = String(e.text).match(/composition script error:\s*(\S+)\s+(.*)$/);
    const it = m && items.find((x) => x.compId === m[1]);
    const key = `${it ? it.id : ''}|${e.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (it) findings.push({ id: it.id, label: it.label, level: 'error', rule: 'script', el: null, at: [], t: null, kind: 'done',
      msg: `${it.file || it.compId} 的 script 出錯：${m[2]}（時間軸沒建好，畫面停在沒有動畫的初始狀態）`, fix: `修好 ${it.file || it.compId} 的 <script>（npx hyperframes check 會列出行號），再重跑 audit` });
    else warnings.push(`頁面 JS 錯誤：${e.text}${e.url && !e.url.includes('__audit') ? `（${e.url.replace(/^https?:\/\/[^/]+\//, '')}${e.line != null ? `:${e.line + 1}` : ''}）` : ''} → 跑 npx hyperframes check 看是哪一段`);
  }
  return { findings, warnings };
}

// --only：頁面上其他段的錯誤不算這段的（工人 A 的 x 檔改到一半丟錯，不要讓工人 B 看到）。回傳留下的錯誤與被濾掉的個數
export function splitPageErrors({ errors = [], cueErrs = [], others = [], htmlOf = () => '' }) {
  const hit = new Set();
  const owner = (name) => others.find((x) => x.id === name || x.compId === name);
  const keepE = errors.filter((e) => {
    const t = String(e.text);
    const m = t.match(/composition script error:\s*(\S+)\s/);
    const it = m && owner(m[1]);
    const il = !it && illusSrcOwners(t, others, htmlOf);
    const who = it || (il && il.items.length ? il.items[0] : null);
    if (who) hit.add(`${who.id}|${t}`);
    return !who;
  });
  const keepC = cueErrs.filter((raw) => {
    const m = String(raw).match(/^(\S+) P\.(?:at|dur)\(/);
    const it = m && owner(m[1]);
    if (it) hit.add(`${it.id}|${raw}`);
    return !it;
  });
  return { errors: keepE, cueErrs: keepC, others: hit.size, otherIds: [...new Set([...hit].map((k) => k.split('|')[0]))] };
}

// B3：主代理改了 plan.json 沒 build 就 audit → 先 build（build.mjs 的 build()，log 收起來，只回報 ✖）。
// 底片要重新編碼（構圖、瘦臉改了；長片要好幾分鐘）不在這裡做：交給 build 的背景工作，叫它先跑 build
export function rebuildFirst(flags, P, project, buildFn = build) {
  const lines = [];
  let r;
  try { r = buildFn({ project: flags.project, template: flags.template }, { log: (...a) => lines.push(a.join(' ')), delegateEncode: !!P.project }); }
  catch (e) { return { ok: false, errors: [`plan.json 比 index.html 新，先 build 失敗：${e.message}`] }; }
  if (r?.needEncode) return { ok: false, errors: [`plan.json 比 index.html 新，要先 build，而且底片要重新編碼（在背景跑）→ 跑 node shared/template/tools/build.mjs --project ${project}（印「還在跑」就再跑同一條），再跑這條 audit`] };
  if (r?.ok) return { ok: true };
  const bad = lines.flatMap((l) => String(l).split('\n')).filter((l) => /^\s*✖/.test(l)).map((l) => `build：${l.replace(/^\s*✖\s*/, '')}`);
  return { ok: false, errors: [`plan.json 比 index.html 新，先 build 沒過 → 照下面 build 的 → 改好 plan.json，再跑這條 audit`, ...bad] };
}

const SHOT_KIND = { done: '完成態', still: '靜止', mid: '中點' };

// 一段的截圖拼成一張（每格標時間與取樣種類）：平行工人各寫各的檔
async function shotSheets(G, P, shots, cv) {
  const byId = new Map();
  for (const s of shots) { if (!byId.has(s.id)) byId.set(s.id, []); byId.get(s.id).push(s); }
  const out = [];
  const fontsCss = pathToFileURL(path.join(P.templateDir, 'kit', 'fonts.css')).href;
  for (const [id, all] of byId) {
    // 連續相同的畫面只留一格（靜止取樣常常一模一樣）：看圖的 token 省下來
    const list = [];
    let last = null;
    for (const x of all) {
      let h = null;
      try { h = createHash('md5').update(fs.readFileSync(x.file)).digest('hex'); } catch { /* 讀不到就照放 */ }
      if (h && h === last) continue;
      last = h;
      list.push(x);
    }
    const n = list.length, portrait = cv.H > cv.W;
    // 固定欄寬（和定稿拼圖同級）：格子數少時整張圖就小，不會 2 格也 1920 寬
    const cols = portrait ? Math.max(4, Math.min(6, n)) : Math.min(4, Math.max(1, n));
    const tw = portrait ? Math.floor((1920 - (cols - 1) * 8) / cols) : 474, th = Math.round((tw * cv.H) / cv.W);
    const dir = path.dirname(list[0].file);
    const page = contactSheet({ fontsCss, title: `${id}｜${n} 張（中點、靜止、完成態）`, cols, tile: [tw, th], label: 34, fontSize: 20,
      cells: list.map((s) => ({ src: pathToFileURL(s.file).href, time: fmtT(s.t), id: null, text: SHOT_KIND[s.kind] || s.kind })) });
    const hf = path.join(dir, `.sheet-${id}.html`), jpg = path.join(dir, `sheet-${id}.jpg`);
    fs.writeFileSync(hf, page.html);
    try { await G.shot({ file: hf, out: jpg, width: page.width, height: page.height, quality: 85 }); } finally { fs.rmSync(hf, { force: true }); }
    out.push({ id, file: rel(jpg), count: n });
  }
  return out;
}

export async function audit(flags, { log = console.log } = {}) {
  const P = pathsFrom(flags);
  // 055：手改過的模板動畫檔（build 印「手改過」的 compositions/x-*.html）和內容設計段一樣量作者回饋那幾條；工具產生的範本不量
  const handMemo = new Map();
  const handTpl = (it) => {
    if (it.type !== 'custom' || it.seg?.design || !it.seg?.template) return false;
    if (!handMemo.has(it.id)) { let st = 'tool'; try { st = fillStateOf({ seg: it.seg, outDir: P.out, lib: libOf(P) }); } catch { st = 'tool'; } handMemo.set(it.id, st === 'hand'); }
    return handMemo.get(it.id);
  };
  const project = P.project ? projectLabel(P, P.project) : rel(P.out);
  const index = path.join(P.out, 'index.html');
  // 009：版式（--format > plan.json format > 製作進度.md「版式」列 > 主軌寬高比）；直式時舞台縮放的段量子合成座標、其他段用 1080×1920 量
  let planJson = null;
  try { planJson = JSON.parse(fs.readFileSync(P.plan, 'utf8')); } catch { planJson = null; }
  const fmt = resolveFormat({ projectDir: P.project, plan: planJson, flag: flags.format });
  const cv = canvasOf(fmt.format), portrait = fmt.format === 'portrait';
  const only = flags.only ? flags.only.split(',').map((x) => x.trim()).filter(Boolean) : null;
  const jobs = jobsOf(flags.jobs), wantShots = !!(flags.shots || flags.sheet);
  const report = { ok: false, project, format: fmt.format, canvas: [cv.W, cv.H], only, errors: [], warnings: [], notes: [], segments: [], findings: [], chrome: null, runtime: null };
  log(formatLine(fmt));
  // 032 B6：拍點正本的遷移（每個專案第一次自動做一次；之後 audit 只讀正本）
  if (P.project) report.notes.push(...ensureBeatsV2(P, { lib: () => loadLib(P.templateDir, P.project) }).lines);
  // B5：子代理每驗收一次碰一下心跳（build --design-status 看這次派工之後有沒有在動）；--review 是主代理重量變了的段，不算
  if (only && P.project && !flags.review) for (const id of only) touchBeat(P.project, id);
  if (!fs.existsSync(index)) { report.errors.push(`找不到 ${rel(index)} → 先跑 node shared/template/tools/build.mjs --project ${project}`); return report; }
  // B3：plan.json 比 index.html 新＝量到的會是舊版。主代理（沒帶 --only）先 build 再量；子代理不能 build，下面過了 --check 再 ✖ 交回主代理
  const stale = () => fs.existsSync(P.plan) && fs.statSync(P.plan).mtimeMs > fs.statSync(index).mtimeMs + 1;
  if (!only && stale()) {
    const b = rebuildFirst(flags, P, project);
    if (!b.ok) { report.errors.push(...b.errors); return report; }
    report.notes.push('plan.json 比 index.html 新：先 build 了，量的是最新版');
  }

  const chk = build({ project: flags.project, template: flags.template, check: true, json: true }, { log: () => {} });
  // 有 --only：其他段的 ✖ 不擋（平行工人各改各的）；這段自己的 ✖、全域的 ✖ 才量不了
  const gate = gateCheck(chk.res, only);
  report.others = { errors: gate.others, ids: gate.otherIds };
  if (gate.fatal.length) {
    report.errors.push(...gate.fatal.map((e) => `build --check：${e}`), only
      ? `--only ${only.join(',')} 量不了（上面是這段或全域的 ✖）→ 照 → 後面的建議改；custom 檔的問題改完直接重跑這條（不用 build），要動 plan.json 的改完重跑 build（子代理交回主代理）`
      : `build --check 有 ✖ → 先照 → 後面的建議改好 plan.json、重跑 build，再 audit`);
    return report;
  }
  const res = chk.res;
  const pick = pickItems(res.items, { only, all: !!flags.all });
  report.errors.push(...pick.errors);
  report.notes.push(...pick.skipped.map((s) => `不量 ${s}`));
  if (pick.errors.length) return report;
  // 工人只跑這一條：這段在 --check 表上那一行（段長、綁句）與它的 ⚠
  if (only) {
    const named = res.items.filter((x) => only.includes(x.id));
    report.checkRows = named.length ? checkTable({ ...res, items: named }, {}).split('\n').slice(1, 1 + named.length) : [];
    report.cueTimes = named.map((it) => ({ id: it.id, refs: Object.entries(it.cueRefs || {}).map(([ref, t]) => [ref, Math.round((t - it.start) * 100) / 100]) })).filter((x) => x.refs.length);
    report.checkWarnings = (res.allItems || res.items).filter((x) => only.includes(x.id)).flatMap((x) => x.warnings || []);
  }
  if (!pick.list.length) {
    report.ok = true;
    report.notes.push(flags.all ? 'plan.json 沒有可以量的段' : 'plan.json 沒有 custom 段（type: "custom"）→ 要量情境模板加 --all');
    return report;
  }
  // B3（子代理）：這段自己與全域的 ✖ 先照上面報（比較具體），都過了才看 index.html 是不是舊的
  if (only && stale()) { report.errors.push('plan.json 比 index.html 新，這次量不準（不出拼圖）→ 子代理不能 build：把這一行原文交回主代理，主代理跑完 build 再驗收'); return report; }
  const root = fs.readFileSync(index, 'utf8').match(/data-width="(\d+)"[^>]*data-height="(\d+)"/);
  if (root && (+root[1] !== cv.W || +root[2] !== cv.H)) report.warnings.push(`index.html 是 ${root[1]}×${root[2]}，版式是${portrait ? '直式' : '橫式'} ${cv.W}×${cv.H} → 用同一個版式重跑 build 再 audit（這次照 ${cv.W}×${cv.H} 的規則量）`);

  const dur = durationWarnings(pick.list, P.out);
  // 055 C05：去背層在 index.html 的哪一支影片、從第幾秒開始（main.mjs 寫的 <video id="mattev-<段>" src data-start … data-media-start>）
  const indexHtml = fs.readFileSync(index, 'utf8');
  const matteVideoOf = (id) => {
    const m = indexHtml.match(new RegExp(`<video id="mattev-${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" src="([^"]+)" data-start="([\\d.]+)"[^>]*?data-media-start="([\\d.]+)"`));
    return m ? { file: path.join(P.out, m[1]), start: Number(m[2]), ms: Number(m[3]) } : null;
  };
  const chrome = findChrome({ chrome: flags.chrome });
  const rt = findRuntime({ runtime: flags.runtime });
  report.chrome = chrome;
  report.runtime = rt.version;
  const nPages = Math.max(1, Math.min(jobs, Math.ceil(pick.list.length / 3)));   // 開一頁要載整支片：段少時不值得多開
  log(`專案：${project}`);
  log(`量 ${pick.list.length} 段（${flags.only ? `--only ${flags.only}` : flags.all ? '情境模板與 custom' : 'custom'}）；HyperFrames runtime ${rt.version}${nPages > 1 ? `；${nPages} 個 Chrome 併發` : ''}`);

  const segs = new Map(pick.list.map((it) => [it.id, { id: it.id, type: it.type, label: it.label, layout: layoutOf(it), start: it.start, end: it.end, samples: [] }]));
  const fresh = Object.fromEntries(res.items.filter((it) => it.type === 'custom' && it.cueRefs).map((it) => [it.id, it.cueRefs]));
  const G = await openSessions({ dir: P.out, chrome, runtime: rt.file, W: cv.W, H: cv.H, extraHead: freshRefsScript(fresh), count: nPages });
  const S0 = G.sessions[0];
  const plans = new Map();
  // custom 段：先讀時間軸（子合成掛上之後才有；第一次 seek 到第一段的起點），排靜止取樣、之後判節奏
  const motions = new Map(), crowds = new Map();
  const fxDone = new Map();   // 056：字卡動態的完成態（catalog 的 done，段內秒數）
  const customs = pick.list.filter((it) => it.type === 'custom' && it.compId);
  let cueErrs = [];
  try {
    if (portrait) {
      const regions = JSON.parse(await S0.evaluate('JSON.stringify(window.__regions || null)'));
      for (const it of pick.list) plans.set(it.id, portraitPlan(it, cv, regions));
    }
    if (customs.length) {
      await S0.seek(customs[0].start + 0.01);
      for (const it of customs) {
        let mo = await S0.motion({ hostId: `el-${it.id}`, compId: it.compId });
        if (!mo) { await S0.seek(it.start + 0.01); mo = await S0.motion({ hostId: `el-${it.id}`, compId: it.compId }); }
        motions.set(it.id, mo);
      }
    }
    for (const it of pick.list.filter((x) => x.type === 'fx')) {
      await S0.seek(it.start + 0.01);
      fxDone.set(it.id, await S0.fxDone({ hostId: `el-${it.id}`, D: r3(it.end - it.start), kind: it.fxDef?.done || 'timeline' }));
    }
  } catch (e) { await G.close(); throw e; }
  // 每段一組取樣（同一段都在同一頁量，段內照時間先後）；全部量完照時間排回去，順序和內容都和 --jobs 1 一樣
  const groups = pick.list.map((it) => {
    const ts = sampleTimes(it, { fxDone: fxDone.get(it.id) ?? null });
    const still = it.type === 'custom' ? stillTimes(motions.get(it.id), it) : [];
    return { it, jobs: [...ts.map((s) => ({ it, ...s, floor: ts[0].kind === 'mid' && s.kind === 'done' ? ts[0].t : it.start })), ...still.map((s) => ({ it, ...s, floor: it.start }))].sort((a, b) => a.t - b.t) };
  });
  // 「有靜止的內容」：背景層（滿版底、側邊欄面板）不算
  const hasStill = (m) => (m.els || []).some((e) => !e.moving && !e.bg && (e.text || e.painted || e.media));
  const shotsDir = path.join(P.project || P.out, 'work', 'audit-shots');
  // 重跑時先清掉這幾段的舊截圖（時間變了舊檔不會被蓋掉，工人會看到過期的圖）
  if (wantShots && fs.existsSync(shotsDir)) {
    const ids = new Set(pick.list.map((it) => it.id));
    for (const f of fs.readdirSync(shotsDir)) { const m = f.match(/^(.+)-\d+\.\d\d\.jpg$/); if (m && ids.has(m[1])) fs.rmSync(path.join(shotsDir, f), { force: true }); }
  }
  const measureJob = async (S, j) => {
    const pl = plans.get(j.it.id), seg = segs.get(j.it.id), out = { t0: j.t, shot: null, sample: null, raw: [] };
    const measureAt = async (t) => { await S.seek(t); return S.measure({ hostId: `el-${j.it.id}`, W: pl ? pl.W : CANVAS[0], H: pl ? pl.H : CANVAS[1], ...(pl && pl.unstage ? { unstage: true, ...(j.it.type === 'fx' ? { keepAllow: true } : {}) } : {}) }); };
    let m = await measureAt(j.t), at = j.t;
    // 完成態那一刻全部都在動（退場動畫比 0.6 秒長，例如 03 側邊欄推回 0.7 秒）：每次往前 0.3 秒找最後一個靜止的畫面，最多退到中點
    for (let k = 1; j.kind === 'done' && !m.missingHost && (m.els || []).length && !hasStill(m) && k <= 6; k++) {
      const t = r3(j.t - 0.3 * k);
      if (t <= j.floor + 0.05) break;
      const m2 = await measureAt(t);
      at = t;
      if (hasStill(m2)) { m = m2; j.t = t; }
    }
    if (wantShots) {
      if (at !== j.t) await S.seek(j.t);   // 往前找過但都還在動：截回取樣那一刻
      const f = path.join(shotsDir, `${j.it.id}-${j.t.toFixed(2)}.jpg`);
      await S.screenshot(f);
      out.shot = { file: f, id: j.it.id, t: j.t, kind: j.kind };
    }
    const still = (m.els || []).filter((e) => !e.moving);
    out.sample = { t: j.t, kind: j.kind, measured: still.length, moving: (m.els || []).length - still.length };
    out.id = j.it.id;
    if (j.kind === 'done') Object.defineProperty(out, 'm', { value: m, enumerable: false });   // 096：段的頭尾檢查拿完成態來比
    if (!m.missingHost && Math.abs(m.host.start - j.it.start) > 0.02) {
      out.raw.push({ id: j.it.id, label: j.it.label, level: 'error', rule: 'stale', el: null, t: j.t, kind: j.kind,
        msg: `index.html 和 plan.json 對不上：#el-${j.it.id} 在 index.html 從 ${m.host.start}s 開始，plan.json 算出來是 ${j.it.start}s`, fix: `重跑 node shared/template/tools/build.mjs --project ${project}` });
      return out;
    }
    out.raw.push(...judgeSample(m, { item: j.it, t: j.t, kind: j.kind, layout: seg.layout, pipOn: !pl && pipOnAt(j.it, j.t), badgeBox: pl ? null : j.it.badgeBox ?? null, speakerBox: matteKindOf(j.it, P.out) ? null : res.globals.speakerBox, sideShift: res.globals.panelSide === 'right' ? -res.globals.sideShift : res.globals.sideShift, speakerWarn: speakerWarnOf(j.it),
      W: pl ? pl.W : CANVAS[0], H: pl ? pl.H : CANVAS[1], ...(pl && pl.geo ? { geo: pl.geo } : {}), ...(pl && pl.stage ? { stage: pl.stage } : {}) }));
    out.raw.push(...judgeLayout(m, { item: j.it, t: j.t, kind: j.kind, layout: seg.layout, ...(pl && pl.stage && pl.stage.window ? { contentY: [pl.stage.window[1], pl.stage.window[3]] } : j.it.wide && j.it.seg?.design ? { contentY: FULL.y } : {}) }));
    // 012 版面：完成態量 data-layout 容器（SceneLayout.measure，版面座標）；有容器時 illus 的手排對齊交給它
    let lay = null;
    if (j.kind === 'done' && !m.missingHost) {
      const js = await S.evaluate(`(() => { const h = document.getElementById(${JSON.stringify(`el-${j.it.id}`)}); return h && window.SceneLayout ? JSON.stringify(window.SceneLayout.measure(h, { free: ${!!j.it.seg?.design} })) : 'null'; })()`);   // free：內容設計動畫（空白畫布）也量手寫的連接線
      lay = JSON.parse(js || 'null');
      out.raw.push(...judgeLayoutRules(lay, { item: j.it, t: j.t }));
    }
    out.raw.push(...judgeIllus(m, { item: j.it, t: j.t, kind: j.kind, hasLayout: !!(lay && lay.containers.length) }));
    // 055：作者回饋變成的檢查（大字被切／自己斷行、線穿過字、卡片空太多、卡片寬度不一致、沒置中、同一個詞兩次、疊在講者身上的字太多）
    const fctx = { item: j.it, hand: handTpl(j.it), t: j.t, kind: j.kind, layout: seg.layout, W: pl ? pl.W : CANVAS[0], H: pl ? pl.H : CANVAS[1], ...(pl && pl.geo ? { geo: pl.geo } : {}), ...(pl && pl.stage ? { stage: pl.stage } : {}) };
    out.raw.push(...judgeFeedback(m, fctx));
    // 055 C05：去背的疊加內容設計段，大字（≥ 120px）在中點、完成態和那一刻的講者遮罩比；還沒有去背檔就跳過、記一行（x-wall 這類講者站在字牆前的模板不量）
    if ((j.kind === 'done' || j.kind === 'mid') && j.it.type === 'custom' && (j.it.seg?.design || fctx.hand) && seg.layout === 'overlay' && (m.glyphs || []).length && matteKindOf(j.it, P.out) === 'full') {
      const v = matteVideoOf(j.it.id);
      if (!v || !fs.existsSync(v.file)) out.note = `${j.it.id}：還沒有去背檔（先 build），大字被講者擋多少沒量`;
      else {
        const a = matteAlphaAt(v.file, r3(j.t - v.start + v.ms));
        if (a) out.raw.push(...matteGlyphFindings(m.glyphs, { ...a, W: cv.W, H: cv.H, holes: matteFrontOf(j.it, P.out) || [] }, fctx));
      }
    }
    if (j.kind === 'done' && !m.missingHost && !hasStill(m)) {
      out.raw.push({ id: j.it.id, label: j.it.label, level: 'warn', rule: 'empty', el: null, t: j.t, kind: j.kind,
        msg: `完成態沒有量到任何內容（${(m.els || []).length ? '全部還在動畫中' : '畫面上是空的'}）`, fix: `這條加 --shots --sheet 看 ${j.t} 秒那一格；內容要在段尾前 0.6 秒停在完成態（R6）` });
    }
    return out;
  };
  const raw = [], shots = [];
  try {
    // 096 段的頭尾（只量 custom、段長夠的）：開頭 1.5 秒內量 EDGE.starts 那幾次、退場中多量一次，和完成態比（lib/audit-rules.mjs judgeEdges）；不截圖、不算進取樣數
    const edgeJob = async (S, it, outs) => {
      const D = r3(it.end - it.start), last = outs[outs.length - 1], dm = outs.find((o) => o.m)?.m ?? null;
      if (it.type !== 'custom' || !last || D < EDGE.starts[1] + EDGE.x + EDGE.tail || outs.some((o) => o.raw.some((f) => f.rule === 'stale'))) return;
      const pl = plans.get(it.id);
      const at = async (t) => { await S.seek(t); return S.measure({ hostId: `el-${it.id}`, W: pl ? pl.W : CANVAS[0], H: pl ? pl.H : CANVAS[1], ...(pl && pl.unstage ? { unstage: true } : {}) }); };
      const tX = r3(it.end - EDGE.x), starts = [];
      for (const s of EDGE.starts) if (s <= D - EDGE.x - EDGE.tail) starts.push({ t: s, m: await at(r3(it.start + s)) });   // 退場開始之後的不量
      const x = dm ? await at(tX) : null;
      last.raw.push(...judgeEdges({ starts, d: dm, x }, { item: it, tX, W: pl ? pl.W : CANVAS[0], H: pl ? pl.H : CANVAS[1] }));
    };
    // 123：逐格走一遍（約 0.2 秒一段），放在這一段最後做
    const crowdJob = async (S, it) => { if (it.type !== 'custom' || !(it.seg?.design || handTpl(it))) return; await S.seek(r3((it.start + it.end) / 2)); crowds.set(it.id, await S.crowd({ hostId: `el-${it.id}`, compId: it.compId })); };
    const done = await poolOn(G.sessions, groups, async (S, g) => { const out = []; for (const j of g.jobs) out.push(await measureJob(S, j)); await edgeJob(S, g.it, out); await crowdJob(S, g.it); return out; });
    for (const r of done.flat().sort((a, b) => a.t0 - b.t0)) {
      segs.get(r.id).samples.push(r.sample);
      raw.push(...r.raw);
      if (r.shot) shots.push(r.shot);
      if (r.note && !report.notes.includes(r.note)) report.notes.push(r.note);
    }
    if (shots.length) report.shots = shots.map((s) => rel(s.file));
    cueErrs = [...new Set((await Promise.all(G.sessions.map((S) => S.cueErrors()))).flat().map(String))].sort();
  } finally { await G.close(); }
  const htmlOf = (it) => { const f = it.file && path.join(P.out, it.file); return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  // 每頁都會遇到同一批頁面錯誤：去重、照字排，順序才和 --jobs 1 一樣
  const seenErr = new Set();
  let pageErrors = G.sessions.flatMap((S) => S.errors).filter((e) => { const k = `${e.text}|${e.url}|${e.line}`; if (seenErr.has(k)) return false; seenErr.add(k); return true; }).sort((a, b) => (String(a.text) < String(b.text) ? -1 : String(a.text) > String(b.text) ? 1 : 0));
  if (only) {
    // 有 --only：其他段的頁面錯誤（工人 A 的 x 檔改到一半）不算這段的，併進「其他段有 N 個 ✖」
    const notMine = res.items.filter((x) => !only.includes(x.id));
    const sp = splitPageErrors({ errors: pageErrors, cueErrs, others: notMine, htmlOf });
    pageErrors = sp.errors; cueErrs = sp.cueErrs;
    // --check 已經算到的段不重複算（同一個綁句錯誤，頁面上也會報一次）
    const added = sp.otherIds.filter((id) => !report.others.ids.includes(id));
    report.others = { errors: report.others.errors + added.length, ids: [...report.others.ids, ...added] };
  }
  const pageErrs = scriptErrors(pageErrors, pick.list, htmlOf);
  const ilDir = path.join(P.out, 'illus-local');
  const local = fs.existsSync(ilDir) ? fs.readdirSync(ilDir).filter((f) => /^[A-Za-z0-9]+\.svg$/.test(f)).map((f) => f.slice(0, -4)) : [];
  const picsLib = loadPics(path.join(P.templateDir, 'kit'));   // 圖庫（028）：data-illus-src="kit/pics/<類別>/<id>.svg" 也認
  report.warnings.push(...pageErrs.warnings);
  const cue = cueFindings(cueErrs, pick.list);
  report.warnings.push(...cue.warnings);
  const motion = [];
  for (const it of customs) {
    const r = judgeMotion(motions.get(it.id), { item: it, fadeOut: !!it.fadeOut });
    motion.push(...r.findings);
    const src = it.file && path.join(P.out, it.file);
    const atN = src && fs.existsSync(src) ? atNames(fs.readFileSync(src, 'utf8')) : {};
    motion.push(...cueTextFindings(motions.get(it.id), { item: it, cuesOut: res.cuesOut || [], names: atN }));
    motion.push(...bindLateFindings(motions.get(it.id), { item: it, cuesOut: res.cuesOut || [], names: atN }));   // 055 N7
    motion.push(...staticFindings(motions.get(it.id), { item: it, cuesOut: res.cuesOut || [] }));
    motion.push(...steadyFindings(motions.get(it.id), { item: it }));   // 121 主角讓位、卡片長高、閃一下就不見
    motion.push(...crowdFindings(crowds.get(it.id), { item: it }));   // 123 同時好幾處在動、換字新舊疊在一起
    if (it.seg?.design) motion.push(...fadeFindings(motions.get(it.id), { item: it, html: htmlOf(it), crowd: crowds.get(it.id) }));   // 124 消失太快、換圖中間空一下
    // 分鏡對齊：這段拍點正本的「#### 動畫分鏡 <段 id>」表和檔裡的 P.at 逐拍比（cli-003 §2.3d）。032 B6：只讀正本——
    // 模板段照 plan.json 的 slots 產生、手寫段讀 work/designs/<段>.md；不讀 storyboard.md（那是副本）、不比修改時間。手改模板段第一次被發現就建鏡位腳本
    const bs = it.seg ? beatSourceOf(P, it.seg, { seed: true }) : { owner: 'none', file: null, sheet: null, list: null };
    for (const n of [it.seg?.__beatNote, bs.seeded]) if (n && !report.notes.includes(n)) report.notes.push(n);
    const sheet = bs.sheet, mo = motions.get(it.id), html = htmlOf(it);
    // 範例檔頭【D 下限】：第一拍離段起點、段長；和範例原檔比：下限被改小、字級被縮小
    const tpl = (templateFor(html, path.join(P.templateDir, 'custom')) || {}).html || '';
    motion.push(...floorFindings({ item: it, html, cuesOut: res.cuesOut || [], file: it.file, tpl }));
    motion.push(...fontShrinkFindings({ item: it, html, tpl, file: it.file }));
    motion.push(...rootSelectorFindings({ item: it, html, file: it.file }));
    if (!sheet) motion.push(noSheetFinding(it, it.file, { owner: bs.owner, src: bs.file }));
    else if (mo) motion.push(...beatFindings({ item: it, sheet, marks: mo.marks || [], cuesOut: res.cuesOut || [], html, file: it.file, local, picIds: new Set((picsLib?.items || []).map((x) => x.id)), owner: bs.owner, src: bs.file }));
    // 011 示意動畫：元件名與 illus-local 檔、閃爍、先有節點再畫線
    motion.push(...illusNameFindings({ item: it, html, file: it.file, local, isPic: (s) => !!picOfSrc(picsLib, s) }));
    motion.push(...designColorFindings({ item: it, html, file: it.file }));
    motion.push(...designRotateFindings({ item: it, html, file: it.file }));
    if (bs.list) motion.push(...illusListFindings({ item: it, list: bs.list, html, local }));
    motion.push(...illusMotionFindings(mo, { item: it }));
    report.notes.push(...r.notes);
    const seg = segs.get(it.id);
    // cli-003 §5：units＝新元素個數；marks、busy 都是段內秒數
    if (mo && seg) seg.motion = { units: motionUnits(mo).length, marks: mo.marks, busy: busySpans(mo) };
  }
  const findings = [...pageErrs.findings, ...cue.findings, ...mergeFindings(raw), ...dur, ...motion];
  const order = [...segs.keys()];
  findings.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id) || (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  report.findings = findings;
  report.segments = [...segs.values()].map((s) => ({ ...s, errors: findings.filter((f) => f.id === s.id && f.level === 'error').length, warns: findings.filter((f) => f.id === s.id && f.level === 'warn').length }));
  report.ok = !report.errors.length && !findings.some((f) => f.level === 'error');
  // 107 --fix-center：框裡的字沒置中的，把修法寫進那幾段的動畫檔（只動內容設計動畫；框的大小、位置不變）
  if (flags['fix-center']) {
    const by = new Map();
    for (const f of findings) if (f.rule === 'center-text' && f.data?.css) { if (!by.has(f.id)) by.set(f.id, new Map()); by.get(f.id).set(f.data.sel, f.data.css); }
    report.centered = [];
    for (const [id, m] of by) {
      const it = pick.list.find((x) => x.id === id);
      if (!it?.seg?.design || !it.file) continue;
      const file = path.join(P.out, it.file), html = fs.readFileSync(file, 'utf8'), next = centerStyle(html, m);
      if (next !== html) { fs.writeFileSync(file, next); report.centered.push({ id, n: m.size }); }
    }
  }
  // 還有 ✖ 就不出拼圖：先修到過，交件前才看圖（一張圖約 2 千 token，每輪都看很貴）
  if (flags.sheet && shots.length) {
    if (!report.ok) report.notes.push('還有 ✖：修完再跑一次才出拼圖');
    else {
      const B = await openBrowser({ chrome, W: cv.W, H: cv.H });
      try { report.sheets = await shotSheets(B, P, shots, cv); } finally { await B.close(); }
    }
  }
  // ⚠ 只修一輪：同一段第 2 次起 0 個 ✖ 就可以交件，追 ⚠ 常常越改越多
  if (only && report.ok && P.out && !flags.review) {   // --review：build --review 只重量變了的段時帶，不算工人交件的次數
    const nth = Math.max(...only.map((id) => runCount(P, `audit:${id}`)));
    report.nth = nth;
    if (nth >= 2 && findings.length) report.settled = true;
  }
  // 026 驗收次數的上限由工具數（子代理不用自己數工具呼叫）：同一段驗收到第 AUDIT_TRY_MAX 次還有 ✖ 就叫它停手回報。
  // 重派、改版確認、回饋輪開始時 resetRuns 會歸零
  if (only && P.out && !flags.review) {
    const tries = Math.max(...only.map((id) => runCount(P, `audit-try:${id}`)));
    report.tries = tries;
    if (!report.ok && tries >= AUDIT_TRY_MAX) report.stop = tries;
  }
  // 059：每段驗收一次記一筆（時間、✖、⚠），--design-status、--review、finish 印「驗收 N 次、M 分鐘」
  if (only && P.project && !flags.review) for (const id of only) logAudit(P.project, id, { e: findings.filter((f) => f.id === id && f.level === 'error').length + report.errors.length, w: findings.filter((f) => f.id === id && f.level !== 'error').length });
  return report;
}

// 059：弱模型一輪（想、改、驗收）要 2–3 分鐘；工具量得出來的版面問題已經自動處理（舞台縮放、只量完成態），還有 ✖ 改 4 次就交回主代理
export const AUDIT_TRY_MAX = 4;
// 第一次 0 個 ✖ 時要順手修掉的 ⚠（畫面撐不起來、顏色不跟主題、畫面會跳會閃）；其他 ⚠ 寫進報告就好
const MUST_FIX = { 'design-sparse': '畫面太空', 'design-hero': '主角太小', 'design-color': '顏色寫死', 'design-rotate': '旋轉了非 90 度的角度', crowd: '同時好幾處在動', 'swap-over': '換字新舊疊在一起',
  'steady-yield': '主角讓位', 'steady-grow': '卡片長高', 'steady-flash': '閃一下就不見', 'fade-fast': '消失太快', 'swap-gap': '換圖中間空一下' };

// --only 的驗收最後一行：下一步只有一個，照做就好（弱模型看到「可以交件」還會再改一輪、再驗一次）
export function nextLine(r) {
  if (!r.only || !r.segments?.length) return null;
  if (r.stop) return `→ 停手：這一段已經驗收 ${r.stop} 次還有 ✖。不要再改，把上面還在的 ✖ 原文回報主代理（回報格式照你那份說明的「停手」那一行）。`;
  const ne = r.errors.length + r.findings.filter((f) => f.level === 'error').length;
  if (ne) return `→ 改：用 edit 改上面 ✖ 那幾處（不要整份重寫），再跑同一條驗收${r.tries ? `（這是第 ${r.tries} 次；第 ${AUDIT_TRY_MAX} 次還有 ✖ 就停手）` : ''}。`;
  const sheet = r.sheets?.[0]?.file;
  if ((r.nth || 1) >= 2) return '→ 交件：⚠ 不用再修，也不要再跑驗收。留下的 ⚠ 寫進報告（一個一行：規則名稱＋為什麼留著），照你那份說明的「回報」回一行。';
  const must = [...new Set(r.findings.filter((f) => MUST_FIX[f.rule]).map((f) => MUST_FIX[f.rule]))];
  // 059 A/B：haiku 沒打開拼圖、反而去修一般的 ⚠（漏看了整段從頭就露出來的卡片）→ 寫明用看圖的工具打開、一般的 ⚠ 不用修
  return `→ ${sheet ? `看拼圖：用看圖的工具打開 ${sheet} 看一次` : '看一次畫面'}${must.length ? `，用 edit 修掉「${must.join('」「')}」` : ''}：每一格的畫面和鏡位腳本那一拍對得上、有主角、最重要的詞一眼看得到、遮住字幕看得懂；${must.length ? '其他' : '上面的'} ⚠ 不用修。${must.length ? '改完再跑同一條驗收（下一次就是交件）' : '畫面不對就用 edit 改一次再跑同一條；都對就交件：留下的 ⚠ 寫進報告，照你那份說明的「回報」回一行，不用再跑'}。`;
}

// 預設只印 ✖、⚠ 與統計；verbose 才印全表、每張截圖、節奏備註（長片一段一行也有上百行）
export function formatReport(r, { verbose = false } = {}) {
  const L = [];
  for (const e of r.errors) L.push(`✖ ${e}`);
  // 長片一段一行太多：範例原文、節奏沒檢查的段各併成一行
  const notes = r.notes || [], tempo = /^\S+：(讀不到 window\.__timelines|沒有 P\.at 綁句)/;
  const samples = verbose ? [] : notes.filter((n) => /^不量 .*還是範例原文/.test(n));
  const unpaced = verbose ? [] : notes.filter((n) => tempo.test(n));
  for (const n of notes) if (!samples.includes(n) && !unpaced.includes(n)) L.push(n);
  if (samples.length) L.push(`不量 ${samples.length} 段（還是範例原文、還沒做）：${samples.map((n) => n.replace(/^不量 (\S+?)（.*$/, '$1')).join('、')}`);
  if (unpaced.length) L.push(`節奏沒檢查 ${unpaced.length} 段（${unpaced.map((n) => n.split('：')[0]).join('、')}）→ --verbose 看原因`);
  if (r.others?.errors) L.push(`其他段有 ${r.others.errors} 個 ✖（不影響這段）`);
  for (const row of r.checkRows || []) L.push(row);
  for (const c of r.cueTimes || []) L.push(`${c.id} 綁句（段內秒數）：${c.refs.map(([ref, t]) => `${ref} ${t.toFixed(2)}`).join('、')}`);
  for (const w of r.warnings) L.push(`⚠ ${w}`);
  for (const w of r.checkWarnings || []) L.push(`⚠ ${w}`);
  const lines = r.findings.map((f) => ({ f, text: formatFinding(f) }));
  for (const x of lines) if (x.f.level === 'error') L.push(x.text);
  const warnLines = lines.filter((x) => x.f.level !== 'error').map((x) => x.text.replace(/^\s*⚠\s*/, ''));
  for (const w of verbose || r.only ? warnLines : groupWarnings(warnLines)) L.push(`⚠ ${w}`);
  if (r.segments.length && verbose) {
    L.push('', 'id｜情境｜版型｜量測時間｜結果');
    for (const s of r.segments) {
      const times = s.samples.map((x) => `${fmtT(x.t)} ${x.kind === 'done' ? '完成態' : x.kind === 'still' ? '靜止' : '中點'}${x.moving ? `（${x.moving} 個在動畫中，不判）` : ''}`).join('、');
      L.push(`${s.id}｜${s.label}｜${s.layout}｜${times}｜${s.errors || s.warns ? [s.errors ? `✖ ${s.errors}` : '', s.warns ? `⚠ ${s.warns}` : ''].filter(Boolean).join(' ') : '✓'}`);
    }
  }
  const ne = r.errors.length + r.findings.filter((f) => f.level === 'error').length, nw = r.warnings.length + (r.checkWarnings || []).length + r.findings.filter((f) => f.level === 'warn').length;
  if (r.segments.length) {
    const looks = r.shots?.length ? '' : r.only ? '要看畫面：這條加 --shots --sheet。' : '要看畫面：qc.mjs storyboard --sheet。';
    L.push('', ne ? `未通過：${ne} 個錯誤（✖），${nw} 個提醒（⚠）。照 → 後面的改法改 custom 檔（或 plan.json 後重跑 build），再跑一次 audit。` : `通過：${r.segments.length} 段，${nw} 個提醒（⚠）。${r.settled ? '可以交件，⚠ 不用再修。' : ''}audit 量的是幾何，畫面對不對還要看圖。${looks}`);
    if (r.stop && !r.only) L.push(`→ 停手：這一段已經驗收 ${r.stop} 次還有 ✖。不要再改，把上面還在的 ✖ 原文回報主代理（回報格式照你那份說明的「停手」那一行）。`);
    const bad = [...new Set(r.findings.flatMap((f) => f.at || []))].sort((a, b) => a - b).slice(0, 12);
    // 有 --only 的是工人（不能跑 snapshot）：看圖用 --shots --sheet
    if (bad.length && !r.only && !r.shots?.length) L.push(`看畫面：cd ${r.project}/work/hyperframes && npx hyperframes snapshot --at ${bad.map((t) => r3(t)).join(',')} --no-end -o ../../output/qc`);
  } else if (ne) L.push('', `未通過：${ne} 個錯誤（✖）。`);
  if (r.sheets?.length) {
    L.push('', `截圖拼成${r.sheets.length === 1 ? '一張' : ` ${r.sheets.length} 張`}（每格標時間；用看圖的工具打開，對照分鏡看每個動作有沒有真的看得到）：`, ...(verbose || r.sheets.length <= 12 ? r.sheets.map((s) => `  ${s.file}（${s.count} 格）`) : [`  ${r.sheets[0].file} …（共 ${r.sheets.length} 張，每段一張 sheet-<段 id>.jpg，都在 ${path.dirname(r.sheets[0].file)}）`]));
    if (verbose && r.shots?.length) L.push(...r.shots.map((f) => `  ${f}`));
  } else if (r.shots?.length) L.push('', `截圖 ${r.shots.length} 張（用看圖的工具打開，對照分鏡看每個動作有沒有真的看得到）：`, ...(verbose || r.shots.length <= 12 ? r.shots : [...r.shots.slice(0, 3), `…（共 ${r.shots.length} 張，都在 ${path.dirname(r.shots[0])}；--verbose 全列，或加 --sheet 拼成一張）`]).map((f) => `  ${f}`));
  const nc = r.findings.filter((f) => f.rule === 'center-text' && f.data?.css).length;
  if (r.centered) L.push('', r.centered.length ? `✓ 自動置中 ${r.centered.reduce((a, x) => a + x.n, 0)} 處（${r.centered.map((x) => x.id).join('、')}）：已寫進動畫檔，再跑一次驗收看結果` : '沒有要自動置中的字');
  else if (nc) L.push('', `框裡的字沒置中 ${nc} 處，工具可以直接修：同一條指令加 --fix-center`);
  const nl = nextLine(r);
  if (nl) L.push('', nl);
  return L.join('\n');
}

async function cli() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n?/, '').replace(/^ \* ?/gm, '')); return 0; }
  const t0 = Date.now();
  const r = await audit(flags, { log: flags.json ? () => {} : console.log });
  r.elapsed = r3((Date.now() - t0) / 1000);
  if (flags.json) console.log(JSON.stringify(r, null, 2));
  else console.log(`${formatReport(r, { verbose: !!flags.verbose })}\n（${r.elapsed}s）`);
  return r.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  const wantJson = process.argv.includes('--json');
  cli().then((code) => { process.exitCode = code; }, (e) => {
    if (wantJson) console.log(JSON.stringify({ ok: false, errors: [e.message], warnings: [], segments: [], findings: [] }, null, 2));
    else console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  });
}
