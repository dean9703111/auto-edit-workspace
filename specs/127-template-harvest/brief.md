# 127 做一支新模板（給做模板的子代理）

你要做一支新的情境動畫模板：`shared/template/custom/<名稱>.html` 和 `<名稱>.fill.json`。這是工作區作者的維護工作，不是剪片；工具原始碼可以讀。

這批模板是從 PPA 課程 593 段「專門設計」的動畫歸納出來的：同一種畫面骨架反覆出現，做成模板之後，分鏡只要填資料。盤點在 `specs/127-template-harvest/survey.md`（不用讀完）。

## 你只寫這兩個檔

- `shared/template/custom/<名稱>.html`
- `shared/template/custom/<名稱>.fill.json`

其他檔都不要改（工具、`kit/`、`SITUATIONS.md`、測試、預覽頁、別支模板）。工具或 `kit/` 不夠用時不要自己改，寫在回報裡。不要 commit。截圖放 `<你的暫存資料夾>`（派工訊息會給）。

## 先看這些（照順序）

1. `shared/template/custom/x-side-cards.html` 和 `x-side-cards.fill.json`：這批的範本，寫法、檔頭、標記都照它。
2. 你那一支的參考段（`specs/127-template-harvest/data/exemplars.json` 裡你的候選 id 那幾筆）：用看圖工具看 `sheet` 那張拼圖，知道原本長什麼樣、怎麼動；`html` 是原始檔，尺寸、字級可以參考。**那些是 PPA 專用的圖和文字，模板不能出現 PPA 的圖、人物、課程內容**；你做的是骨架，範例內容要換成任何頻道都會講的事（剪片、寫報告、整理信件、AI 工具…）。
3. 用到才查：`shared/template/kit/scene-motion.js` 檔頭（`P.*` 動作的清單）、`shared/template/tools/lib/custom-fill.mjs` 檔頭（`fill.json` 和標記的語法）、`shared/template/kit/scene.css` 最後一段（`.sc-pic` 圖片框、`.sc-mark` 判定章）。

## 畫面規則（作者的品味，驗收會量）

- **扁平**：白卡 `var(--sc-fs-card)`＋3px 框 `var(--sc-fs-card-line)`＋圓角 24–32，不加陰影、不發光。不用舊的主卡（`.sc-wcard`）。顏色只用 token：`var(--brand)`（只給當下的重點）、`var(--sc-fs-ink)`、`var(--sc-fs-mute)`、`var(--sc-fs-card)`、`var(--sc-fs-card-line)`、`var(--sc-good)`（做對、完成）、`var(--sc-warn)`（錯、危險）。不寫色碼。
- **字要大**（觀眾用手機看）：標籤、卡片上的字 72px，最小 60px；最想讓人記住的詞、數字、結論 96–120px。字只當標籤（一格 ≤ 10 字），整句話交給字幕。放不下就降字數上限，不縮字。
- **圖是主角**：主要的圖長邊 240–400px。圖一律用圖片欄位（下面「圖片欄位」）。
- **一拍一個焦點，同一時間只有一處在動**：講到某個詞，畫面變一次。一拍的動作 1 秒內做完，然後靜止到下一拍。一組東西依序出現寫在同一個呼叫用 `stagger`。
- **定位**：卡片、主角一進場就在最後的位置和大小，整段不讓位、不長高。字多的卡片，標題和每一列的格子一開始就在，講到哪一列才填字。講過的留在畫面上（可以壓暗），不要閃一下就收。
- **進場**：`P.pop`（彈出：`{ from: 0.92, dy: 20 }`）、`P.in`（淡入）、`P.rise`、`P.wipe`、`P.chars`、`P.stroke`（描線）、`P.count`（數字滾動）。不做大位移飛入、不轉角度、不做放大再縮回的強調（`P.punch` 不要用）。
- **換焦點**：講哪個亮哪個，其他用 `P.dim` 壓暗，或 `P.focus`。不補間顏色；要換顏色就疊一層淡入（像 `x-side-cards` 的判定框）。同一個位置換內容（字或圖）用 `P.swap('#舊的', '#新的', t)`，兩個疊在同一個位置。
- **退場**：要消失的東西一律 0.4 秒慢慢淡掉（`P.out(sel, t, { dur: 0.4 })`）。全螢幕的模板結尾停在完成態，不用自己退場（build 會處理）；疊在講者上的（overlay）自己在段尾前 0.4 秒淡出。
- **排法**：整組左右平衡、上下置中。各組之間至少留 40px。流程從左往右。列舉三件以上用 1 2 3 編號、卡片同寬。卡片貼著內容，線不穿過字和卡片。
- 完成態太空就放大主角，不要加東西湊滿。

## 全螢幕模板的骨架

```html
<div id="x-名稱" data-composition-id="x-名稱" data-width="1920" data-height="1080" data-duration="12" data-cues-sample='{…}'>
  <div class="sc-surface-fs fill"></div>
  <div id="前綴-stage" data-wide-zoom="1.2"> … 內容 … </div>
</div>
```

```css
#x-名稱 { position: absolute; inset: 0; }
#x-名稱 .fill { position: absolute; inset: 0; }
/* 舞台：內容區 x 120–1300（右下角留給講者小視窗）。kit 會把它往下移 42px（畫面上 y 192–900）；整段沒有講者小視窗時 kit 把它放大 1.2 倍置中 */
#x-名稱 #前綴-stage { position: absolute; left: 120px; top: 150px; width: 1180px; height: 708px; display: flex; flex-direction: column; align-items: center; justify-content: center; }
```

- 內容全部放在舞台裡，用 flex／grid 排，不自己算 top。**最多項、最長字的時候也要在 1180×708 裡面**。
- 直式不用另外寫：直式會把這個舞台縮 0.85 倍放在上半。所以字級 72 以上（畫面上還有 61）就直接能用。寬高用得太滿、直式會太擠的，在 `fill.json` 寫 `portraitMax`（清單最多幾項、文字最多幾個字）。
- 內容從第 0.5 秒（build 的淡入做完）之後才開始動。第 0 拍（段起點）畫面上要有東西：標題、骨架的空格子，或第一個主角。

疊在講者上的模板（overlay）照 `x-side-cards`：沒有底、沒有舞台，位置讀 `P.region('speaker')` 算，`fill.json` 寫 `"layout": "overlay"`、`"portrait": "none"`、`"portraitAlt"`。

## 圖片欄位（這批新增的）

`fill.json` 的欄位寫 `"type": "pic"`，分鏡填的值可以是四種圖，工具自己認：

| 填什麼 | 例 | 變成 |
|---|---|---|
| 圖片檔（`assets/` 開頭，.png .jpg .webp .svg） | `assets/images/書封.png` | `<img>`，`data-pic="image"` |
| 官方標誌（`shared/logos/ai/` 的檔名） | `claude`、`notion`、`openai` | 填好品牌色的 `<svg>`，白底圓角方塊，`data-pic="logo"` |
| 圖庫線稿（`shared/template/kit/pics/`，444 張） | `notes`、`robot`、`clock` | `<i data-illus-src="kit/pics/…">`，`data-pic="pic"` |
| 線條圖示（`kit/icons.json`） | `mail`、`icon:mail` | 主色的 `<svg>`，`data-pic="icon"` |

模板裡這樣寫（盒子一定用 `span`，邊長寫 `--pic`）：

```html
<span class="前綴-pic sc-pic" data-pic="pic" data-fill="items.1.pic"><i data-illus-src="kit/pics/file/notes.svg" style="display:block;width:100%;height:100%"></i></span>
```

- 範例（`sample`）只能用 repo 裡有的圖：圖庫線稿、官方標誌、線條圖示。圖庫有什麼：`node shared/template/tools/build.mjs --project projects/example --pics <詞>`（不帶詞印目錄）；圖示：同一條換成 `--icons <詞>`。查不到就讀 `shared/template/kit/pics/<類別>.json`。
- 模板原文裡範例的圖要和 `sample` 的值對得上：圖庫就是上面那一行；官方標誌要把工具產生的 `<svg>` 原樣貼進去（跑一次下面的「看填出來的樣子」取得）；圖示同理。
- 用了圖庫的圖，`<script>` 第一行要有 `ILLUS.mount(document.getElementById('x-名稱'));`。
- 判定章（綠勾／紅叉）用 `.sc-mark`，寫法照 `x-side-cards`。

## `fill.json` 和標記（踩過的坑）

- 清單的索引從 1 開始：`data-fill="items.1.text"`。欄位名是平的（`title`、`items`），不能巢狀（`left.title` 不行）；清單的每一項也只能放平的欄位，不能再放清單。
- `data-fill` 的元素裡不能再有同名標籤（`<div data-fill>` 裡不能有 `<div>`）。
- **`sample` 用不到的行不能留在模板裡**：驗收會用 `sample` 填回去，要和「拿掉標記的模板」一字不差。所以不能寫「有 A 用這行、沒 A 用那行」兩行並存；改用 `// @sub 條件: 換成這一行`（條件不成立時留原本那一行）。
- 條件：`// @if n>=3`（n＝第一個清單的項數）、`@if items.2.sub`、`@if !title`、`&&`。字串比較不支援（`mark=="good"` 不行）：要把值寫進屬性就用 `@sub always: <div data-mark="{{items.1.mark}}">`。
- 綁句：清單每一項的 `at` 寫 `"ref": "T{n}"`，script 裡要有 `T1 = P.at('…')`、`T2 = …`；不在清單裡的 `at` 寫 `"ref": "TA"` 這類名稱。`P.at` 的括號裡一定是字串字面值。
- 白卡上緣貼齊的標題列會被量成「內距不足」：卡片加 `data-layout-allow-tight`。刻意疊在別的東西上的（圓章）加 `data-layout-allow-overlap`。
- `sheet`（分鏡表）每一列照講的先後排；`moves` 只能用這些名稱（括號寫對象，多個用「；」）：擦開、滑入、彈出、錯拍彈出、長出、淡入、貼上、逐字上浮、打字、數字滾動、換字、描線、描圈打勾、劃掉、進度推進、量條、螢光筆、聚焦、退焦、回均衡、換焦點、淡出、開場。
- `data-cues-sample` 的句號、詞和 `sample` 的 `at` 要一致；D（整段秒數）給夠：每一拍之間 ≥ 2 秒，最後一拍之後 ≥ 2.5 秒。
- 檔頭的說明照 `x-side-cards` 那幾節寫：【適用的講解】【不要用在哪裡】【要改的地方】【綁句欄位】【D 下限】【版面】。`fill.json` 的 `when` 一句話寫什麼時候用；`beat` 寫 BEATS 的拍型字母（A 流程、B 前後、C 對照、D 清單、E 數字、F 重點；不確定看 `shared/template/BEATS.md` §3）。
- 欄位的字數上限（`max`）要是「這個字級真的放得下」的數字：全形字算 1、半形 0.5。

## 登記用的格式（`dev/tests/examples.test.mjs` 每一支都查，收尾前逐條對）

1. **句號區段**：`data-cues-sample` 的句號、`P.at('#N…')`、`sample` 的 `at` 都只能用派給你的那一段號碼（x-side-cards 611–619、x-side-list 621–629、x-compare-cards 631–639、x-steps 641–649、x-pipeline 651–659、x-cards-row 661–669、x-list-demo 671–679、x-prompt-sheet 681–689、x-hub 691–699、x-grid-count 701–709、x-table-marks 711–719）。`data-cues-sample` 的 `start` 是 0，每句的 [起, 迄] 在 0–D 內；至少綁兩句。
2. **根元素**這一行的屬性順序照抄：`<div id="x-名稱" data-composition-id="x-名稱" data-width="1920" data-height="1080" data-duration="<和 sample 的 D 一樣>"`，不加 class。
3. **script 的固定幾行**從 `x-side-cards.html` 原樣複製（只換名稱）：`var $q = …`、兩行 `[ … ].forEach(…)`、`const tl = …`、`const P = SceneMotion(tl, document.getElementById('x-名稱'));`、`P.end();`、`window.__timelines['x-名稱'] = tl;`。
4. **動畫只用 `P.*`**，而且是 `shared/template/kit/scene-motion.js` 裡有的（`P.retext`、`P.shape` 不在裡面，不能用）。不寫 `tl.to／from／fromTo／set`、`gsap.to…`、`setTimeout`、`Math.random`。用字串選擇器呼叫的 `P.xxx('選擇器', 時間, …)`，時間只能是數字、`const X = P.at('…')` 的常數、由它們加減算出來的常數、`P.dur()`；這樣的呼叫至少 5 個，最早的不能早於 0.5 秒。
5. **檔頭**：`<!--` 裡第一行寫 `x-名稱：……（第二層 custom，layout: "fullscreen"；……）`（overlay 就寫 `layout: "overlay"`）；六節照順序。【要改的地方】裡要有「這支沒有圖示」這幾個字（意思是沒有 `.sc-icon`：圖都走圖片欄位），內容裡不要用 `sc-icon` 這個 class。`<title>x-名稱 中文說明</title>`，說明不能和別支一樣。
6. **【D 下限】**至少三行，寫成 `T1 ≥ 0.5`、`T2 ≥ T1 + 2.0`、`D ≥ T3 + 2.5` 這種形式（後面可以用全形括號加說明）；左右兩邊的名稱都要是 script 裡 `const 名稱 = P.at('…')` 的常數（或 `D`），而且 `sample` 的秒數要滿足每一行。一定要有一行 `D ≥ …`。
7. **id、class** 都用你的前綴開頭（`前綴-…`），或 `sc-…`、`fill`。**CSS 每一條選擇器都以 `#x-名稱` 開頭**（逗號分開的每一個都要）。
8. **CSS 不能寫**：色碼（`#fff`）、`rgb()`、顏色名稱、`font-family`、`transition`、`animation`、`gradient(`、`blur(`、`drop-shadow(`；`filter`、`box-shadow` 只能 `none` 或 `var(--v2-…)`；left／top／width／height／margin／padding／gap／border 的 px 要整數。元素的 `style="…"` 裡不能有 `color`、`background`。用 `sc-tNN` 字級 class 的話 NN ≥ 38。
9. **全螢幕模板的舞台**：CSS 要有一條 `#x-名稱 #前綴-stage { position: absolute; left: 120px; top: 150px; width: 1180px; height: 708px; … }`（`left`、`width` 寫在這一條裡）。

## 驗收（做到 ✓ 為止）

```
node dev/tools/custom-check.mjs <名稱> --stress --shots <你的暫存資料夾>
```

- ✖ 全部修掉。⚠ 看一輪：是模板的問題就修（內距、重疊、出界、同時好幾處在動、消失太快、字太小）；「和前一段用同一個模板」「畫面沒有變化」（最少項那一段太長）是測試環境造成的，不用管。
- 它存三張完成態截圖：`<名稱>-x1.png`（最多項）、`-x2.png`（最少項）、`-x3.png`（每格填到字數上限）。**三張都用看圖工具打開看**：左右平衡、上下置中、字夠大、沒有擠在一起或空一大片、最少項不會孤零零、最長字沒有破版。截圖的底是測試用的彩條或預設底，只看你的內容。不好看就改到好看，這一步比 ✓ 重要。
- 想看中間某一拍：加 `--keep`，它印暫存專案的路徑，在那裡跑 `node shared/template/tools/audit.mjs --project <路徑> --only x1 --shots --sheet`，看它印的拼圖。
- 看填出來的樣子（確認別種圖、取得標誌的 `<svg>`）：

```
node --input-type=module -e "
import fs from 'node:fs';
const { readFillSpec, fillTemplate } = await import('./shared/template/tools/lib/custom-fill.mjs');
const { loadIcons } = await import('./shared/template/tools/lib/scenes.mjs');
const T = 'shared/template', name = '<名稱>';
const r = fillTemplate({ spec: readFillSpec(T + '/custom', name), html: fs.readFileSync(T + '/custom/' + name + '.html', 'utf8'), id: 't1', slots: { /* 你要試的值 */ }, icons: loadIcons(T), kitDir: T + '/kit' });
console.log(r.errors, r.html);"
```

## 回報（只回這幾行）

```
<名稱> ✓（⚠ N）｜欄位：<一句話列出欄位與上限>
畫面：<一句話：完成態長什麼樣>
留下的 ⚠：<哪幾條、為什麼留>
工具不夠用的地方：<沒有就寫「無」>
適合寫進 SITUATIONS.md 的一列：<講者會怎麼說（例句）｜不要用在哪>
```
