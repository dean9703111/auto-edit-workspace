---
name: auto-edit-style
description: 換工作區的主色、背景圖、講者調光瘦臉的預設，或換這一集的主題（亮／暗）、風格包：brand.mjs 換主色；背景圖有使用者的圖就縮放裁切，沒有就跑 caps.mjs、照它印的「這次生圖走」那條路生成（每個 Agent 走哪條記在 shared/setting.json，用 brand.mjs image 改），三張圖驗尺寸、出預覽，使用者同意才放進 shared/template/。風格包（shared/template/styles/<名稱>/）用 brand.mjs list／use／pack 試用、套用、存包。配樂照 references/music.md、拆參考片照 references/reference-video.md 做。當使用者說「換風格」「換成我的風格」「換主色」「換背景」「生成背景圖」「以後都要調光」「預設不要調光」「以後都要瘦小腹」「瘦小腹」「換暗色」「換主題」「有哪些風格」「這集用 XX 風格」「做一個風格包」「換字幕樣式」「字幕改白字黑框」「字幕大一點」「換字幕字體」「生圖改用…」「生圖改用 Codex」「用 Antigravity 生圖」「講者設定成…」「不要講者介紹」「設定片尾」「片尾換這張圖」「不要片尾」「生成配樂」「換配樂」「這集不要底樂」「片尾配樂」「用我自己的音樂」「拆這支參考片」時使用。只想移動某張卡的位置、改某一集的版面時不要用（改用 auto-edit-review）。
version: 0.1.0
---
# 換風格

規則在 AGENTS.md；本檔只寫這一階段的指令、判準、停點、退路。

| 輸入 | 指令 | 產出 | 完成判準 | 停點 |
|---|---|---|---|---|
| 色碼、色名或使用者的圖 | `brand.mjs`、`caps.mjs`、生圖、`brand.mjs bg` | `kit/brand.css`、`kit/pip-frame.png`、`bg-fs.jpg`、`bg-side.jpg`、`bg-ch.jpg`（＋`kit/look.json`） | `brand.mjs bg --verify` 0 個 ✖、使用者在停點 ⑥ 同意 | ⑥ 背景預覽 |
| 「換暗色」「換主題」 | 步驟 6 | 這一集 plan.json 第一層的 `theme` | build 0 個 ✖ | — |
| 「換字幕樣式」「字幕改白字黑框」「字幕大一點」「換字幕字體」「字幕往上移」 | 步驟 10 | 以後每集：`shared/setting.json` 的 `captions`；只有這一集：plan.json 第一層的 `captionStyle` | brand.mjs 印 `✓ 字幕樣式預設：…`；有專案時 build 印 `字幕樣式：…` | — |
| 「有哪些風格」「這集用 XX 風格」「整個換成 XX」 | 步驟 7 | 這一集 plan.json 第一層的 `style`，或 `brand.mjs use` 換掉 `shared/template/` 那幾個檔 | `brand.mjs list` 的 ● 是對的那包、build 0 個 ✖ | — |

生圖走哪條路照 `caps.mjs` 最後印的「這次生圖走」（每個 Agent 的預設、怎麼改：USAGE-reference.md R9.3）；背景圖規格與留空區：R9.2。這支 Skill 會動到 `shared/`，只透過工具寫這幾樣（AGENTS.md 規則 1）：`brand.mjs` 寫 `kit/brand.css`、`kit/pip-frame.png`、`kit/pip-frame-v.png`、`bg-*.jpg`，`brand.mjs pack` 新增 `shared/template/styles-local/<名稱>/`（自己的風格包，不進版控；已經有的包不改、不刪），`brand.mjs speaker`、`brand.mjs ending`、`brand.mjs captions`、`brand.mjs image` 寫 `shared/setting.json`（`ending` 另外把檔案複製進 `shared/brand/`），`look.mjs default` 寫 `kit/look.json`（步驟 5）。這一集的 plan.json 設定一律用 `build.mjs --set`／`--unset` 改，不手改。

## 開始前

| 條件（看得到的事實） | 做法 |
|---|---|
| 只換主色 | 只做步驟 1 |
| 使用者有上傳圖片 | 步驟 2 直接走「使用者的圖」那條路，不用探測 |
| 使用者說「以後都要調光」「預設瘦一點」「預設不要調光」「以後都要瘦小腹」「瘦小腹」「這集要瘦小腹」 | 只做步驟 5 |
| 使用者說「換暗色」「換主題」「改回亮色」 | 只做步驟 6 |
| 使用者說「有哪些風格」「這集用 XX 風格」「換回預設」 | 只做步驟 7 |
| 使用者說「做一個風格包」「換成我的風格」 | 步驟 1–4，第 4 步存成新的一包 |
| 使用者說「換字幕樣式」「字幕改白字黑框」「字幕大一點」「換字幕字體」 | 只做步驟 10 |
| 使用者說「錄影背景改白色」「錄影底改黑色」「錄影四周純白」 | 不做下面的步驟：以後每集 `node shared/template/tools/brand.mjs screen-bg white`（`black`＝純黑，預設；`off` 回到預設），只有這一集 `node shared/template/tools/build.mjs --project projects/<專案> --set screenBg=white`；有專案時重跑 build，回報 build 印的「錄影四周：…」那一行 |
| 使用者說「生圖改用 Codex」「用 Antigravity 生圖」「生圖改回預設」 | 不做下面的步驟：`node shared/template/tools/brand.mjs image <路線>`（`html`、`codex`、`antigravity`、`mmx`、`native`＝自己的生圖工具；改回預設寫 `off`）。印「認不出現在是哪個 Agent」就照它印的加 `--agent` 再跑一次。回報它印的 ✓ 那一行；使用者同時要生成背景才接著做步驟 2 |
| 使用者說「生成配樂」「做配樂」「換配樂」「加底樂」「這集不要底樂」「用我自己的音樂」 | 不做下面的步驟，改照 `references/music.md`（選用；沒人要求就不加底樂、不裝 ACE-Step） |
| 使用者說「拆這支參考片」「分析這支影片怎麼剪」 | 不做下面的步驟，改照 `references/reference-video.md`（只出報告，不改 `shared/`） |

## 步驟

**1. 主色**

```
node shared/template/tools/brand.mjs "#RRGGBB"
```

色名先轉成色碼，回報用了哪個色碼。brand.mjs 多印一行暗色主題跟著換的顏色（`kit/scene.css` 自動推，不用改）；直式的講者框 `kit/pip-frame-v.png` 一起重畫。
完成判準：brand.mjs 印的對比值與警告原文已貼給使用者。
常見錯誤：紅色系警告 → 明講「觀眾會分不出哪個是警告」（R9.1），由使用者決定；印 `⚠ 暗色主題標題列的白字對比只有…` → 把這行原文貼給使用者，建議換深一點的主色，或這支影片用亮色主題。

**2. 背景：選路**

```
node shared/template/tools/caps.mjs
```

做法、常見的狀況：`references/background.md`「2. 背景：選路」。
完成判準：能力表已貼；走的是它最後印的「這次生圖走」那條路。

**3. 生成到暫存資料夾、驗證、預覽 → 停點 ⑥**（每條路的指令在 `references/image-routing.md`）

```
node shared/template/tools/brand.mjs bg --tmp
node shared/template/tools/brand.mjs bg --verify <暫存資料夾>
```

第 1 行開暫存資料夾、印完整路徑（後面的 `<暫存資料夾>` 都換成它）；三張做好後跑第 2 行：驗尺寸、重做 zones 圖、量留空區、產生 `preview.jpg`，最後印回報段和停點 ⑥ 那兩行。做法、常見的狀況：`references/background.md`「3. 生成到暫存資料夾、驗證、預覽」。
完成判準：`--verify` 0 個 ✖、最後兩行是停點 ⑥；留空區有 ⚠ 照那一行的 → 做。

**4. ⑥ 同意後：存成風格包、套用，重跑 build**

```
node shared/template/tools/brand.mjs pack <名稱> --color "#RRGGBB" --bg <暫存資料夾> --note "<一句說明>"
node shared/template/tools/brand.mjs use <名稱>
node shared/template/tools/build.mjs --project projects/<專案>
```

做法、常見的狀況：`references/background.md`「4. ⑥ 同意後：存成風格包、套用，重跑 build」。
完成判準：回報改了哪些檔、走的是哪一條路；有專案時 build 0 個 ✖。

**5. 講者調光、瘦臉、瘦小腹的預設**（使用者說「以後都要調光」「預設瘦一點」「預設不要調光」「以後都要瘦小腹」時；預設都是 0＝關）

```
node shared/template/tools/look.mjs default --color 0.8 --slim 0.6
```

只寫使用者說的那幾個（`--color` 0–1、`--slim` 0–1.2、`--beauty` 0–1、`--belly` 0–1；0＝關；「以後都要瘦小腹」＝`node shared/template/tools/look.mjs default --belly 0.5`），它只改 `shared/template/kit/look.json` 那幾個鍵；不帶值＝印目前的預設。只想改這一集（「這集要調光、瘦臉」「瘦小腹」「這集要瘦小腹」）不要跑這條，改用 `node shared/template/tools/build.mjs --project projects/<專案> --set "look.color=0.8;look.slim=0.6"`（瘦小腹：`--set look.belly=0.5`；這集都不要：`--set look=off`）。改了瘦臉、美顏或瘦小腹，有專案時照 `node shared/template/tools/look.mjs status --project projects/<專案>` 印的「→ 下一步」重跑 `look.mjs run`。瘦小腹（`belly`）＝腰往身體中線收，建議 0.5；限制（手擺在肚子前面會跟著窄一點、腰旁邊的直線會微微彎、格紋衣服看得出來、半身取景不做）在 `shared/style.md`「講者畫面」，回報時告訴使用者，並請他看 `work/look-preview.jpg` 右邊兩欄。
完成判準：印 `✓ kit/look.json：…` 和「設定：…」那一行是新的值。
常見錯誤：`look.mjs status` 的下一步是「少姿勢偵測的檔（瘦小腹用）…」→ 照 AGENTS.md 規則 3 先告訴使用者要下載約 6 MB 的姿勢模型，同意才跑 `node shared/template/tools/look.mjs ensure --download`。

**6. 換主題（亮／暗）**（使用者說「換暗色」「換主題」「改回亮色」時）

```
node shared/template/tools/build.mjs --project projects/<專案> --set theme=dark
node shared/template/tools/build.mjs --project projects/<專案>
```

`dark`＝暗色（石墨黑底、玻璃卡）；改回亮色寫 `theme=light`。只換顏色 token，版面與動態不變；這一步不改 `shared/`，不用停點 ⑥。第 2 行照 `--set` 印的「→ 下一步」跑。
完成判準：印 `✓ plan.json：theme＝…`、build 0 個 ✖；回報寫改成哪個主題、改的是哪個專案。

**7. 風格包：列出、這一集用、整個工作區換**

```
node shared/template/tools/brand.mjs list
node shared/template/tools/brand.mjs use <名稱>
node shared/template/tools/build.mjs --project projects/<專案>
```

先跑 list 把清單貼給使用者（內建「預設」橘色、示範「藍圖」藍色；也可以請他打開 `shared/template/index.html`，上方「風格」選單可以直接預覽每一包、亮／暗）。只換這一集：`node shared/template/tools/build.mjs --project projects/<專案> --set style=<名稱>`（不跑 use；名稱照 list 抄）；換回工作區目前的：`--unset style`。整個工作區換：跑 use（之後每集都用它；目前的設定不屬於任何包時，它會先自動存成「原本-<YYYYMMDD>」）。這一步不用停點 ⑥（風格包已經是使用者同意過的檔）。
完成判準：只換一集時 build 印 `風格包：<名稱>`；整個換時 list 的 ● 在那一包；build 0 個 ✖。

**8. 講者資料**（使用者說「講者設定成 <姓名>，頭銜 …」「不要講者介紹」，或 `status.mjs`／`--check` 印「還沒設定講者」而使用者給了資料時）

```
node shared/template/tools/brand.mjs speaker --name "<姓名>" --titles "<頭銜1>,<頭銜2>" [--short "<金句出處>"]
node shared/template/tools/brand.mjs speaker
```

寫 `shared/setting.json`（不進版控；14 講者介紹不寫 `name`、`titles` 就用它，15 金句不寫 `by` 用 `short`）。頭銜用逗號或「、」分開；只改頭銜就只給 `--titles`。不要講者介紹：`brand.mjs speaker off`。姓名、頭銜一定是使用者給的，不要從講稿或頻道名猜；這一步不用停點 ⑥。
完成判準：第 2 行印 `講者：<姓名>…`；有專案時重跑 build 0 個 ✖、沒有「還沒設定講者」的 ⚠。
常見錯誤：`✖ 講者資料不對：… 最多 6 字` → 把超過的頭銜唸給使用者、請他給短一點的，不要自己縮。
常見錯誤：講者資料還沒設定就排了 14 講者介紹模板 → 那一段會顯示示範人物（林大寶），不是使用者。改用 `fx 19 文字圓柱` 呈現頻道名，或先請使用者設定講者（`auto-edit-storyboard` 步驟 5、8 也要照這件事）。

**9. 片尾模板**（使用者說「設定片尾」「片尾換這張圖」「片尾不要金句」「以後不要片尾」「這集不要片尾」「片尾金句改成…」）

```
node shared/template/tools/brand.mjs ending <圖檔> [--seconds 9.9] [--subscribe <動畫檔>|none] [--no-quote] [--motion <文字動畫>]
node shared/template/tools/brand.mjs ending
```

影片結束後接一張片尾卡（黑底、圖置中、右邊一個字一個字打出片尾金句），講到「訂閱」那句放訂閱動畫；檔案複製進 `shared/brand/`、寫 `shared/setting.json`（都不進版控）。預設沒有片尾。片尾金句每集自動取講稿最後的 `>` 引言，沒有就用最後一張金句字卡。只改一項就只給那個旗標；以後不要：`brand.mjs ending off`。只有這一集：`build.mjs --project projects/<專案> --set ending=false`（不要片尾）、`--set "ending.quote=<句子>"`（換金句；`none`＝不放）、`--set ending.subscribe=#N`（訂閱動畫跟哪一句）、`--set ending.motion=<名稱>`（片尾金句的文字動畫：`type` 打字機（預設）、`fade` 淡入、`rise` 逐行浮出、`wipe` 由左擦開、`none` 直接出現；使用者也可以在剪輯台點片尾卡自己選）。每一集都換文字動畫：`brand.mjs ending --motion <名稱>`。直式、剪映素材不放。這一步不用停點 ⑥。
完成判準：第 2 行印 `片尾卡：<圖>…`；有專案時重跑 build 印 `片尾卡：影片結束後接 … 秒`。

**10. 字幕樣式**（使用者說「換字幕樣式」「字幕改白字黑框」「字幕大一點」「字幕粗一點」「換字幕字體」「字幕往上移」「短影音字幕往上」）

```
node shared/template/tools/brand.mjs captions
node shared/template/tools/brand.mjs captions [--look outline] [--font wenkai] [--size 84] [--weight 700] [--lift-landscape 0] [--lift-portrait 120]
```

第 1 行印目前的預設和每個參數能寫的值；第 2 行只給使用者說要改的那幾項（「白字黑框」＝`--look outline`、「黃字」＝`yellow`、「白底」＝`light`、「主色底」＝`brand`；「大一點」＝目前的字級 ＋8，上限 96；「粗一點」＝往上一級；「往上移一點」＝目前的位置 ＋60 px，短影音、直式用 `--lift-portrait`，長片、橫式用 `--lift-landscape`，往下寫負的 `--lift-portrait=-80`）。整支影片的字幕一起變，寫 `shared/setting.json`，以後每集照它；上下位置橫式、直式分開記。只有這一集：`build.mjs --project projects/<專案> --set "captionStyle.look=outline"`（鍵：`captionStyle.look／font／size／weight／lift`；拿掉：`--unset captionStyle`）。回到原本：`brand.mjs captions off`。使用者想邊看邊調時，請他開剪輯台「整支 → 字幕」。這一步不用停點 ⑥。
完成判準：印 `✓ 字幕樣式預設：…`（或 `--set` 的 ✓）；有專案時重跑 build 印 `字幕樣式：…`，把那一行貼給使用者。

## 停點

停點 ⑥ 的兩行照抄 `brand.mjs bg --verify` 印的（暫存資料夾已經是完整路徑）；生成配樂（`references/music.md`）也停在 ⑥，照抄 `music.mjs gen` 印的。

| 使用者回 | 做什麼 |
|---|---|
| 「可以」 | 步驟 4 |
| 「重做」 | 步驟 3（只重派要重做的那張）；同一條路第 2 次還不行改走 HTML 路線 |

## 自我核對

- [ ] 沒有安裝工具、沒有幫使用者登入任何服務
- [ ] `preview.jpg` 親眼看過：三張像同一套、留空區的框裡沒有裝飾

## 退路表

| 症狀（工具原文） | 做法 | 第二次還失敗 |
|---|---|---|
| `這次生圖走：HTML（…，先改走 HTML）` | 照走 HTML，不安裝、不幫使用者登入；回報寫括號裡的原因 | — |
| `認不出現在是哪個 Agent` | 走它下面那幾行裡你這個 Agent 的那一行 | — |
| `這次生圖走：無（…）→ 背景圖只能用使用者上傳的圖` | 只換主色、保留目前的背景，告訴使用者原因，請他上傳圖片 | — |
| `⚠ 紅框（全畫面主卡）裡有 N% 的像素是裝飾` | 裝飾移到框外，重跑同一個 `brand.mjs bg` | 改走 HTML 路線 |
| `✖ 輸出資料夾不能在 shared/template/ 裡` | `--out` 改成暫存資料夾 | 停下來回報：指令、錯誤原文、已經試過什麼 |

## 工具呼叫預算

最多 15 次。超過就停下來回報卡在哪。

## 回報格式

```
主色：<色碼>（<色名>）；對比 <brand.mjs 原文>
能力表：<貼 caps.mjs 的表>
走的路：<使用者的圖，或 caps.mjs「這次生圖走：…」那一行照貼>
主題（只在換主題時）：<--set 印的 ✓ 那一行>；build ✖ 0
<brand.mjs bg --verify 印的回報段（三張背景、留空區、停點 ⑥ 那兩行），照貼>
```

⑥ 通過後：`存成風格包：shared/template/styles-local/<名稱>/；套用：<整個工作區（brand.mjs use）／只有這一集（plan.json style）>`＋`→ 重新打開 shared/template/index.html，上方「風格」選 <名稱> 預覽`。

## 什麼時候讀 references/

- `references/background.md`：步驟 2–4 換背景圖、做風格包時才讀（每一步怎麼做、常見的狀況）。
- `references/image-routing.md`：步驟 3 生成背景圖時才讀。
- `references/bg-worker.md`：步驟 3 要派工人同時生成時才讀。
- `references/music.md`：使用者要配樂（底樂、片尾配樂、生成、放自己的音樂）時才讀（照它做，不做本檔的步驟）。
- `references/reference-video.md`：使用者說「拆這支參考片」「分析這支影片怎麼剪」時才讀（照它做，不做本檔的步驟）。
