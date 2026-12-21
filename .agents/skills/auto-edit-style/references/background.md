# 換背景：選路、生成、驗證、套用（`auto-edit-style` 步驟 2–4 的做法）

只有要換背景圖、做風格包時才讀。指令和完成判準在 SKILL.md 的步驟 2–4；這裡是每一步怎麼做、常見的狀況。每條生圖路線的指令在 `image-routing.md`，派工人照 `bg-worker.md`。

## 2. 背景：選路

把能力表貼給使用者。選路：走 caps.mjs 最後印的「這次生圖走：<路線>」那一條，它已經照 `shared/setting.json` 的設定和這台能用的工具算好，不要自己換別條；印「認不出現在是哪個 Agent」時，走它下面那幾行裡你這個 Agent 的那一行。使用者說要換（「生圖改用 Codex」）才跑 `node shared/template/tools/brand.mjs image <路線>`，再重跑 caps.mjs。直式專案先沿用三張橫式背景（取中間），不用另做直式背景。

常見錯誤：想幫使用者安裝 codex／mmx／agy 或登入 → 不要，沒裝不裝、沒登入不登入，照 caps.mjs 印的走（它已經退到 HTML）（AGENTS.md 規則 3、工具注意事項）；使用者也要換暗色背景（`bg-fs-dark.jpg`、`bg-side-dark.jpg`、`bg-ch-dark.jpg`）→ HTML 路線還不能做暗色，走 mmx（`references/image-routing.md` 第 3 節的暗色提示詞）或使用者的圖，亮、暗各三張一起過停點 ⑥；沒有 mmx 也沒有使用者的圖，亮色三張照常換，暗色沿用目前的，回報寫「暗色背景沒換，要 mmx 或你給圖」。

## 3. 生成到暫存資料夾、驗證、預覽

生圖很久，有能派子代理的工具就照 `references/bg-worker.md` 每張圖派一個工人；全部回來後由你跑 `brand.mjs bg --verify`。沒有才自己一張一張做。

每條路最後都是 `brand.mjs bg` 寫出 `bg-<種類>.jpg`：HTML 路線用 `--html`（USAGE-reference.md R9.4）；使用者的圖、生圖路線的成品（尺寸不對也一樣）用 `--image`，它會縮放裁成對的尺寸。`--out` 一律是暫存資料夾，不能是 `shared/template/` 裡面。三張都有了才跑 `--verify`。

## 4. ⑥ 同意後：存成風格包、套用，重跑 build

第 1 行把主色、外框、三張背景（暫存資料夾有 `bg-*-dark.jpg` 也一起）存進 `shared/template/styles-local/<名稱>/`（自己的風格包，不進版控）；第 2 行換掉整個工作區（使用者只要這一集就跳過，改照步驟 7 用 `--set style=<名稱>`）。這兩行就是「同意後放進 shared/template/」，不要另外 cp 背景圖。包名：使用者有說就用；沒說用「<主色名>-<YYYYMMDD>」（例 `綠色-20261109`），回報寫出來。沒換主色就拿掉 `--color`。`use` 遇到目前的設定不屬於任何包，會先自動存成「原本-<YYYYMMDD>」再換，把它印的存在哪一句寫進回報。

常見錯誤：使用者說「重做」→ 回步驟 3，只重派要重做的那張；同一條路重做 2 次還不行就換下一條路（R9.3）。
