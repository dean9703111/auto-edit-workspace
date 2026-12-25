---
name: auto-edit-review
description: 分鏡表確認後的定稿與審查：build、audit、完成態拼圖、開完成影片預覽給使用者看；使用者看完給修改時開回饋輪 rN（先備份 plan.json、記原話與分類、改到的段存版本）；要一段重新設計時先出分鏡提案（work/versions/<段>/v<N>/）給使用者確認再做；退回某一版；使用者說「打開剪輯台」「調好了」時開關剪輯台；整理這集的調整給 AI 學習慣（選擇頁，勾了才寫進偏好）；發布手機確認頁。當分鏡表剛確認完，或使用者說「s05 的金句卡往左移」「這張卡…」「s12 的動畫想更完善」「s12 重新設計」「s12 用 v1」「打開剪輯台」「調好了」「照修改單改」「整理這集的調整給 AI」「照這集的調整紀錄學我的習慣」「手機確認頁」「把每一段動畫最後一格發布成網頁」時使用。還沒有確認分鏡表時不要用（改用 auto-edit-storyboard）；要輸出完成影片時不要用（改用 auto-edit-deliver）。
version: 0.2.0
---
# 定稿、審查、回饋輪、剪輯台

規則在 AGENTS.md；本檔只寫這一階段的指令、判準、停點、退路。

| 輸入 | 指令 | 產出 | 完成判準 | 停點 |
|---|---|---|---|---|
| ③ 通過、內容設計動畫都做完 | 流程 A | 完成態拼圖、完成影片預覽網址 | build 0 個 ✖、audit 0 個 ✖、拼圖沒有 FAIL | ④ 完成影片預覽 |
| ④ 的修改；「照修改單改」（流程 F） | 流程 B | `work/feedback/r<N>.md`、改到的段的新版本 | `versions.mjs finish` 印停點 ④ | ④ 完成影片預覽 |
| ④ 之後一段要重新設計（D）、退回舊版（E） | 流程 D、E | D：`work/versions/<段>/v<N>/分鏡.md` → 做好的 v<N>；E：那段換回舊版 | D：使用者確認過分鏡；E：build 0 個 ✖ | D：③ 分鏡表（<段> v<N>）→ ④；E：④ |
| 「打開剪輯台」 | 流程 C | 剪輯台網址 | `editor.mjs --status` 印出網址 | ⑤ 剪輯台 |
| 「整理這集的調整給 AI」、貼上「照這集的調整紀錄學我的習慣…」 | 流程 G | `work/feedback/learn.md`、選擇頁 | 勾了「照做」的偏好都寫進 `shared/偏好.md` | — |
| 「手機確認頁」「把每一段動畫最後一格發布成網頁」 | 流程 H | `work/site/index.html`（發布成網頁） | 網址（或檔案路徑）給了使用者 | — |

審查門檻的唯一定義：`shared/template/REVIEW.md`（數字照 style.md「審查門檻」）。

## 開始前

| 條件（看得到的事實） | 做法 |
|---|---|
| 停點紀錄 ③ 沒有「通過」 | 改用 `auto-edit-storyboard` |
| 內容設計動畫還是空白畫布（`--check` 印「內容設計動畫還沒做」） | 先照 `auto-edit-motion` 做完 |
| 剪輯台開著（`editor.mjs --status` 有網址） | 改 plan.json 或 rough.srt 前先重新讀要改的那一段（plan.json 用 `build.mjs --show <段>`），不要蓋掉剪輯台存的設定 |

## 步驟

**A. 定稿 → 停點 ④**

```
node shared/template/tools/build.mjs --project projects/<專案> --review
```

一條做完：build、量全部動畫、完成態拼圖、開完成影片預覽（不 render）、記停點，最後印回報段（停點 ④ 那兩行在最後）。內容沒變的段會沿用上次的量測和截圖；懷疑沒量到加 `--no-reuse`。**同一則回覆一次打開它印的所有拼圖頁**，只找 FAIL（REVIEW.md §2），不用每段寫 PASS。
完成判準：印 `audit：✖ 0`、停點 ④ 那兩行；拼圖沒有 FAIL，或 FAIL 都修好重跑過。內容設計動畫段的 ✖ 把原文交回做那段的子代理。使用者要求看全片逐格才跑：`(cd projects/<專案>/work/hyperframes && npx hyperframes snapshot --review)`（長片要好幾分鐘）。

**B. 回饋輪**（停點 ④ 收到修改時。**流程 F**＝使用者說「照修改單改」、貼上「照剪輯台修改單改這 N 段（…）」或「# 剪輯台修改單」：一樣走 B，第 1 行改用 `node shared/template/tools/versions.mjs begin --project projects/<專案> --requests`，改法照 `work/feedback/editor-requests.md` 直接做、不出提案、不停 ③，要手改動畫的段一段一個子代理；剪輯台的「生成中」「已改完」「失敗」由 `begin`、`finish` 自己標；標籤解讀、派工、回報讀 `references/editor-requests.md`）

```
node shared/template/tools/versions.mjs begin --project projects/<專案> --seg <段,段> --said "使用者原話"
node shared/template/tools/versions.mjs finish --project projects/<專案>
```

三步：① `begin` 備份、存改前版本、開 `work/feedback/r<N>.md`，只印這幾段的 plan（不用讀整份）。② 改那幾段（文字、位置、時間改 plan.json；模板動畫改 `slots`；模板換成內容設計動畫用 `node shared/template/tools/build.mjs --project projects/<專案> --to-design <段>`，照它「→ 派工：」下面那一行派設計師；內容設計動畫檔裡的東西、`slots` 做不到的模板改動，一段派一個子代理照 `.agents/skills/auto-edit-motion/references/worker-brief.md` 改，全部回來才跑 ③；主代理不自己改動畫檔）。「s05」直接找 id；「1:10 那段」「這段」跑 `node shared/template/tools/build.mjs --project projects/<專案> --show 1:10` 找段 id。③ `finish` build、量、存改後版本、寫驗證、記停點，印要看的那張圖，打開看一次，最後印回報段。有 ✖ 它會停，改完再跑一次 `finish`。
完成判準：`finish` 印停點 ④ 那兩行；要看的那張圖看過；流程 F 修改單每一段在 r<N>.md「改了哪幾段」都有一列 `- <段 id>：<做了什麼或沒做的理由>`。
只改使用者點名的段和那一個問題：一句回饋是針對那一段，不要自己推成「全片都要這樣」重做其他段；看起來是通則的，先列出同類的段讓使用者選。改版以使用者看過、說好的那一版為底改，不要從頭重做。`finish` 印「沒點名卻改到動畫檔」→ 先還原那幾段。
常見錯誤：「規則」類的回饋（「以後金句都放左邊」）去改了 `shared/` → 只記在 r<N>.md 的「建議改規則」；使用者沒說怎麼改、只說要更好 → 改走流程 D；不知道怎麼歸類 → `references/feedback-round.md`。

**換模板時的兩個坑（流程 B／D 都要先想）**：① 換模板會換版面——`fs-flow`（04a–04d）和 custom 情境動畫都是子母畫面，換完要對一次版面節奏：子母畫面一次連續要 ≥ 45 秒（`build.mjs --check --json` 每段的 `layoutZh`＝子母畫面），湊不到就把前後相鄰的段也換成同一個版面，或把這段改成疊在講者上的字卡；湊不出來就寫進回報讓使用者選，不要自己砍。② `slots` 的文字第一次就要綁到講者真的說過的那句（`#N@詞`）：fs-flow 的 `title`、每個節點的 `at` 都是；綁錯會是 ✖「文字對時」，會讓整輪 `finish` 失敗。改完照 `--autofix --only <段>` 讓工具先修，剩下的再手改。

**C. 剪輯台 → 停點 ⑤**（EDITOR.md「一、給 AI」；剪輯台會改哪些欄位看其中「3. 剪輯台會寫哪些欄位」）

```
node shared/template/tools/editor.mjs --project projects/<專案>
node shared/template/tools/editor.mjs --status --project projects/<專案>
```

第 1 行在背景啟動；第 2 行確認網址。使用者說「調好了」：直接跑流程 A（`--review` 會讀剪輯台存的最新檔，不用整份重讀 plan.json、rough.srt）；之後要改哪一段，再用 `build.mjs --show <段>` 讀那一段（剪輯台增刪字幕時會重對 plan.json 的句號）。不要關剪輯台，停點 ④ 的網址就是它。
完成判準：`--status` 印出網址；「調好了」之後 `--review` 0 個 ✖。

**D. 改版**（使用者指名一段要重新設計、更完善、換個動畫；步驟在 `references/revise.md`）

```
node shared/template/tools/versions.mjs new --project projects/<專案> --seg <段> --note "使用者原話"
```

沒有開著的回饋輪會自己開一輪；存現在的樣子、開提案 `work/versions/<段>/v<N>/分鏡.md`、記停點 ③（<段> v<N>）待回覆，最後印停點那兩行。提案寫在那份分鏡.md，停點 ③ 確認才動手。**重新設計要回到內容，不是換一支模板**：設計師照 `.agents/skills/auto-edit-motion/references/design.md` 重想這段要傳達什麼。沒指名段（「動畫都更細節一點」）先列出動畫段、每段一句可以改的方向，問要改哪幾段。
完成判準：分鏡.md 沒有範本那一行「（寫 1–5 條」；回覆最後兩行是改版的停點 ③。
常見錯誤：直接改了 storyboard.md 或 x 檔 → 提案只寫在 v<N>/分鏡.md，使用者說「可以」後才 `accept`。

**E. 退回某一版**（「s12 用 v1」「退回上一版」）

```
node shared/template/tools/versions.mjs use --project projects/<專案> --seg <段> --ver v1 --said "使用者原話"
```

沒有開著的回饋輪：一條做完（自己開一輪、換回去、`finish`），最後印回報段和停點 ④ 那兩行。回饋輪開著（同一輪還有別的修改）：只換回去，其他改完再跑 `versions.mjs finish`。不確定有哪幾版先跑 `node shared/template/tools/versions.mjs list --project projects/<專案> --seg <段>`（「上一版」＝標「← 目前」的前一版）；use 會先把現在的樣子存起來再換回去。
完成判準：工具印「退回 v1」；0 個 ✖，印停點 ④ 那兩行。
常見錯誤：印 `⚠ 字幕在 v1 之後改過` → 看 `finish` 的「文字對時」，先跑 `node shared/template/tools/build.mjs --project projects/<專案> --autofix --only <段>` 讓工具照 → 改，剩下的 ✖ 再手改那段的 `#N@詞`。

**G. 整理這集的調整給 AI**（剪輯台輸出後的按鈕、`deliver.mjs` 回報裡那一行：「照這集的調整紀錄學我的習慣…」；步驟在 `references/learn-habits.md`）

```
node shared/template/tools/versions.mjs learn --project projects/<專案>
node shared/template/tools/versions.mjs learn --project projects/<專案> --page
```

第 1 行寫 `work/feedback/learn.md`；照它寫候選規則 `work/feedback/learn-rules.json`，第 2 行做成選擇頁給使用者勾。貼回答案後，照做的偏好用 `status.mjs --prefs-add` 寫，改預設、程式檢查類只記成給工具作者的回饋，不自己改 `shared/`。
完成判準：選擇頁給了使用者；答案回來後，勾「照做」的偏好都在 `shared/偏好.md`「照做」。

**H. 發布手機確認頁**（「手機確認頁」「把每一段動畫最後一格發布成網頁」；細節在 `references/mobile-site.md`）

```
node shared/template/tools/versions.mjs site --project projects/<專案>
```

只放這一輪改的段加 `--round`、指定段加 `--only s01,s02`。把 `work/site/index.html` 這一個檔發布成網頁（平台的網頁發布功能），不要自己寫版面。貼回來的修改單照流程 F 做。
完成判準：印 `✓ 手機確認頁`；網址（不能發布就是檔案路徑）給了使用者。

## 停點

| 停點 | 使用者回 | 做什麼 |
|---|---|---|
| ④、⑤ | 「s05 的金句卡往左移」這類修改／「照修改單改」 | 流程 B／流程 F |
| ④ | 「s12 的動畫想更完善」「s12 重新設計」／「s12 用 v1」 | 流程 D → 停點 ③（<段> v<N>）／流程 E → 停點 ④ |
| ③（<段> v<N>） | 「可以」／要改的拍 | `references/revise.md`／改那份分鏡.md → 重貼停點 ③ |
| ④ | 「可以了，輸出完成影片」／「打開剪輯台」 | 交 `auto-edit-deliver`／流程 C |
| ⑤ | 「調好了」 | 直接跑流程 A（不用整份重讀 plan.json、rough.srt；剪輯台不關） |

## 自我核對

- [ ] 拼圖一次看完，有 FAIL 的修好了
- [ ] 換過模板的段：版面節奏（子母畫面 ≥ 45 秒）與文字對時都過了（`finish` 0 個 ✖ 才算過）

## 退路表

| 症狀（工具原文） | 做法 | 第二次還失敗 |
|---|---|---|
| `⚠ 這些檔被手改過，沒有覆寫：… → 把改動搬進 plan.json 後加 --force` | 看改了什麼，搬進 plan.json，再加 `--force`（USAGE.md 2.6） | 停下來回報：指令、錯誤原文、已經試過什麼 |
| 預覽網址打不開、`✖ 剪輯沒有啟動成功` | `editor.mjs --status`，沒開就重開；還是不行讀它印的 log 最後幾行 | 停下來回報 log 原文 |
| 完成影片預覽按鈕是灰的 | 看按鈕提示：還沒 build 就跑 build；找不到播放器就在根目錄 `npm install`，再 `--stop` 後重開 | 停下來回報 |
| audit `✖ … 綁句失敗`、`未定位頂層`、`標題壓到內容` | 把那幾行原文交回做那段的子代理；模板動畫就是 slots 字太多，縮文案 | 停下來回報 |
| `字幕沒對上聲音：#…`（build ⚠、qc final ✖），或使用者說字幕和聲音沒對上 | `node shared/template/tools/media.mjs srt-check --project projects/<專案> --fix`（字幕和逐字稿的時間一起改、文字不動、會備份），再跑 `finish` | 停下來回報那一行原文 |
| `✖ 文字對時：… 才講到 → beats.keyAt 寫 "#20@到電腦"` | 先跑 `node shared/template/tools/build.mjs --project projects/<專案> --autofix --only <這輪改的段>`（工具照 → 自動改，改不好會退回；一定要加 `--only`：別段是使用者在剪輯台改過的，不能動），剩下的照 → 一則一則改；⚠ 也照改（USAGE-reference.md R2.8） | 停下來回報那幾則原文 |
| `✖ work/rough.mp4 在 … 是全黑，但素材沒有純聲音檔 → 初剪壞了…` | 不要改 plan.json 繞過；照訊息跑 `verify-rough`，照它印的重做初剪 | 停下來回報 |
| `⚠ build 會停下來：瘦臉底片不是最新的（…）→ 先跑 … look.mjs run …` | 照它的 → 跑 `look.mjs`，再跑一次 | 停下來回報 |
| `✖ <段> 的 v<N> 分鏡還在等使用者確認 → …` | 使用者已經說「可以」就照 → 跑 accept；不改了就照 → 跑 use | 停下來回報 |

## 回報格式

流程 A（`--review`）、流程 B 和 E（`finish`、`use`）：照貼工具最後印的「── 回報（照貼；要你判斷的另外補一行）──」那一段，停點 ④ 那兩行在最後，不改字。只補它要你判斷的：

- ⚠ 逐項寫「改了」或保留的理由。
- 「拼圖：」那一行：看完寫 FAIL 的段與問題；沒有就寫「沒有 FAIL」。
- 流程 D 做完：再加「這版要改什麼」那幾條。

沒有回報段的（流程 C 開剪輯台、流程 D 開提案）：

```
剪輯台開好了：<剪輯台網址>（流程 C）／<段> 改版提案 v<N>：<「這版要改什麼」那幾條>（流程 D）
<停點 ⑤，或停點 ③（<段> v<N>）那兩行原文>
```

流程 G（選擇頁）、流程 H（手機確認頁）：最後兩行照 `references/learn-habits.md`、`references/mobile-site.md` 寫的。

## 什麼時候讀 references/

- `references/feedback-round.md`：不確定修改該歸哪一類時才讀。
- `references/revise.md`：流程 D 改版時才讀。
- `references/editor-requests.md`：流程 F 照修改單改時才讀。
- `references/reviewer-brief.md`：使用者要求逐格抽查、要派子代理看全片截圖時才讀。
- `references/learn-habits.md`：流程 G 整理這集的調整給 AI 時才讀。
- `references/mobile-site.md`：流程 H 發布手機確認頁時才讀。
