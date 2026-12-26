# kit 的 `P.*` 語法速查

給手改模板動畫（`x-<模板>-<段>.html`）用，以及對照 `shared/template/BEATS.md` §2 語彙表「對應」欄的 `P.*`。內容設計動畫（`x-design-<段>.html`）直接寫 GSAP（`design.md`），只在要用現成動作時查這份的那一列；要用也可以，兩種寫法可以混在同一個檔。

不用去讀 `kit/scene-motion.js`。`sel` 是選擇器字串，`at` 是段內秒數（`const T1 = P.at('#13@跑到')`），大括號都是選填。`sel` 不要從最外層的 id 開始（`'#x-crowd-s05 .xcrd-p'`）：完成影片裡最外層的 id 會被拿掉，pop、dim、rack、spot 這類找不到元素，audit 會 ✖；寫 class（`'.xcrd-p'`）或元素自己的 id。

| 動態 | 寫法 |
|---|---|
| 擦開、擦掉 | `P.wipe(sel, at, {dir, dur})`（dir：left、right、up、down）、`P.wipeOut(sel, at, {dir})` |
| 滑入 | `P.drift(sel, at, {dx, dur, stagger})`（dx 預設 16，左側元件寫 -16） |
| 彈出、錯拍彈出 | `P.pop(sel, at, {from, dy, to, dur, stagger})`（to 是落地亮度，預設 1） |
| 貼上、撕走 | `P.stick(sel, at, {rot})`、`P.peel(sel, at, {rot})`：元素加 `class="sc-sticker"`（白邊＋落影）；rot 是貼好後的角度（預設 -4），兩個要寫一樣 |
| 長出 | `P.grow(sel, at)`（卡片要固定寬高） |
| 抽屜 | `P.slide(sel, at, {from})`、`P.slideOut(sel, at, {to})`（外層 overflow:hidden） |
| 淡入、淡出、換圖 | `P.in(sel, at, {dur, stagger})`、`P.out(sel, at)`（0.3 秒；從 `T2 - 0.3` 開始，T2 剛好淡完）、`P.swap(舊, 新, at)`（同一個位置換圖：人物換姿勢、圖示換狀態，新舊接著疊化） |
| 換字 | `P.retext(舊, 新, at)`：同一個位置換字、換數字；舊的提早 0.3 秒開始淡，`at` 那一刻剛好退完、新的進來，帶一點模糊。兩個元素疊在同一個位置 |
| 變形 | `P.shape(來源, 目標, at, {dur, ease})`：來源（圖示 `data-icon`、`<svg>`、形狀）變成目標的形狀，預設 0.6 秒；目標會自動藏起來、只當參考。兩個要同樣的 viewBox、形狀不要帶 transform；顏色照來源的。接著再變下一個就再寫一行，來源一樣 |
| 逐字 | `P.chars(sel, at, {mode, stagger})`（mode：rise、pop、drop） |
| 打字 | `P.type(sel, at, {cps})` |
| 逐詞壓印 | `P.press(sel, at, {stagger})`：詞從放大、微糊壓到定位（每詞 0.14 秒；沒寫 `<wbr>` 就自動斷詞，`<span>` 整個一個詞）；at 給陣列＝每個詞一個時刻；`P.pressDone`＝最後一個詞落定的秒數 |
| 翻面 | `P.flip(卡片, T − P.FLIP_LEAD)`：卡片裡兩個子元素 `data-flip="front"`、`data-flip="back"`，背面剛好在 T 露出；一張卡只翻一次 |
| 括號揭示 | `P.brace(sel, at, {open})`：`class="sc-brace"`（固定寬高）裡放 `.sc-brace__l`、`.sc-brace__r` 兩條括號 svg 和 `.sc-brace__text`（樣子照抄 `scenes/06-concept/template.html` 的 `@body-full`）；at 描出、open（預設 at＋0.45）彈開 |
| 數字滾動 | `P.count(sel, at, {from, to, dur, prefix, suffix, ease})`（一格一格跳寫 `ease: 'none'`） |
| 描線 | 整個插圖畫出來 `P.draw(sel, at, {dur})`；單一線條 `P.stroke(sel, at, {dur, stagger})` |
| 彗星描線 | `P.comet(線, at, {dur})`（描完是實線；沒有 stagger，錯拍就分開呼叫） |
| 圖示描線、描圈打勾 | `P.icon(圖示容器, at)`、`P.check(圖示容器, at)`（圖示用 circle-check；最短 0.55 秒） |
| 劃掉、量條 | `P.strike(sel, at, {wave})`、`P.bar(sel, at, {from, to})` |
| 光澤、螢光筆 | `P.sheen(sel, at)`（元素要 overflow:hidden）、`P.marker(sel, at)` |
| 重拍、漣漪 | `P.punch(sel, at)`、`P.ripple(sel, at, {to})`（to 是元素大小的倍數，預設 2.1） |
| 蓋章 | `P.stamp(sel, at, {on})`：印章 `class="sc-stamp"`，on 是被蓋的元素，兩者是兄弟 |
| 聚焦、回均衡、預覽態 | `P.spot(ALL, sel, at, {scale, lift, dim, done, glow})`、`P.spot(ALL, null, at)`、`P.spot(ALL, 'none', at)`（ALL 是選擇器字串，只放已經進場的元素；新進場的元素 0.6 秒後才聚焦）。預設只做明暗（放大一點、其他壓暗），不加框；`glow: true` 才加亮框，作者預設不要 |
| 退焦 | `P.dim(sel, at, {to})`（`{to: 1}` 回來） |
| 換焦點（柔焦） | `P.rack(ALL, sel, at, {blur, dim})`：sel 變清楚、ALL 裡其他的模糊（blur 6）稍淡（dim 0.75），0.45 秒；`P.rack(ALL, null, at)` 全部回清楚。一拍寫一行，照時間先後寫；同一組要輪流放大改用聚焦 |
| 鏡頭 | 慢推 `P.cam('#xd<段 id>-group', T1 + 1.7, {scale: 1.04})`；跟焦點 `P.cam('#xd<段 id>-group', T3 - 0.2, {to: '#xd<段 id>-s3', k: 0.12})`；回正 `P.cam('#xd<段 id>-group', T5, {x: 0, y: 0, scale: 1})`。sel 只能是沒有底色、框線、陰影的群組 |
| 游標移動 | `P.morph(sel, at, {left, top}, {from: {left, top}, dur})`（一定要帶 from，下一次的 from＝這次的終點）；沿線走 `P.along(sel, 線, at, {from, to, dur})` |
| 換插圖狀態 | `P.swap('#a .il-qr', '#a .il-content', T1)`（class 是 `.il-<狀態>`，video 是 `.il-content`） |

**進場前藏起來**：`P.*` 的進場會在這個元素第一個動作之前先把它藏好。程式照時間先後寫，進場那行寫在它的聚焦、退焦、淡出前面；有底或有框的盒子對盒子本身做進場；只做強調（螢光筆、重拍、光澤、漣漪）或數字滾動的元素開場就看得到，要晚出現就先加一行 `P.in`。不要用 CSS `opacity: 0` 藏，擦開、抽屜、逐字、描線不會把它調回來。

**版面宣告**（模板檔大多用這個）：有 `data-layout="row|col|cols-2|grid-2x2"` 的容器會把每個 `data-slot` 改成 `position:absolute`，再寫上它算好的 left、top，class 或 style 寫的位置都會被蓋掉；`data-layout="free"` 不排，裡面自己寫 `position:absolute`、left、top。連接線 `<svg data-links="xdID-a>xdID-b" xmlns="http://www.w3.org/2000/svg"></svg>`。
