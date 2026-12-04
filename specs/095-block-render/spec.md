# 095 區塊輸出：照段落切成區塊、畫好的留著，改一段只重畫那一塊

## 作者原話（2026-12-04）

- 「檢查為什麼影片會輸出失敗，並思考為什麼輸出時間會這麼久，檢討所有原因後進行對應的優化。我希望影片長度多長，就應該在多短的時間內處理完，請從不同面向去做設計。並且要考量到多個影片在做區塊時，如果調整不同區塊進行設計，改動某一片段時應該只有該區塊需要重新渲染，以此來做不同段落的間隔。」
- 「70% Failed: [Render] capture_disk stalled: no progress for 300000ms (stuck at 92814). Last phase per worker: worker 0 frame_capture, worker 1 frame_capture.」
- 「如果發現這些問題，都是需要 test 補充，最後推上一版」

## 這次失敗的原因（EP2，51:34，92814 格）

| # | 原因 | 修法 | 測試 |
|---|---|---|---|
| 1 | 補錄台的音量對齊（`edit.gains`）在底片的 `<video>` 上寫 `data-volume`。`audioOnlyHtml` 看到這個屬性就回 null（「聲音不能單獨做」），長片的分段輸出（092）因此整個關掉，退回一個 Chrome 截完整支：跑了 4 小時 52 分，截完最後一格（92814）卡住 5 分鐘被判失敗 | 直接混（`audiomix`）和 HyperFrames 的 `<audio>` 本來就認 `data-volume`：照樣單獨做。只有錄影段自己帶聲音才回 null | `blocks.test.mjs`「失敗原因 1」、`incremental.test.mjs`「audioOnlyHtml」 |
| 2 | 同一個屬性讓「沿用上一支的畫面」（094）的 `buildMap` 判成「底片的設定變了」→ 整支重新輸出 | `footageStyle` 比底片的樣子時不看 `data-volume`（聲音的事） | `blocks.test.mjs`「失敗原因 2」 |
| 3 | 修掉 1、2 之後，094 還是回「整支重新輸出：片長變了，而且 compositions/x-design-x1908.html 變了，但沒有對應的段落」。拿上一支完成影片來比的做法，只要有一項比不出來就整支重來 | 改成下面的區塊存檔：每一塊自己算內容鍵，不靠「和上一支比」 | `blocks.test.mjs`「blockKeys」兩支 |
| 4 | 長片沒有任何一條路保證不退回「一個 Chrome 截完整支」 | 區塊輸出失敗就停下來（畫好的留著、再跑一次接著做），不退回整支；只有區塊切不出來、聲音不能單獨做才照 092 分段 | `blocks.test.mjs`「renderBlocks」第一支 |

## 為什麼慢（實測，Windows ARM64、20 核心、64 GB）

| 現象 | 量到的 | 處理 |
|---|---|---|
| HyperFrames 帶的 chrome-headless-shell 和 ffmpeg 是 x64 的，在 ARM64 上用模擬跑 | 三個時間窗同時跑：x64 207 秒、系統的 ARM64 Chrome 175 秒（截圖合計每秒 34 → 43 格）；兩種瀏覽器畫出來 PSNR 平均 56.8 dB、最低 50.9 dB | `nativeBrowser()`：Windows ARM64 找系統的 Chrome／Edge，讀 PE 檔頭確認是 ARM64 版才用（`HYPERFRAMES_BROWSER_PATH`）；`AUTO_EDIT_BROWSER=shell` 關掉。用哪一種算進內容鍵，不混用 |
| 每個時間窗開工前的固定開銷 | 30 秒的窗：編譯 26 秒＋其他約 20 秒才開始截圖。時間窗專案的 index.html 還帶著整支片的錄影段元素、2800 行動畫、全部字幕 | `slimWindow`：窗外的錄影段連元素、`{ const M = … }` 區塊、動畫一起拿掉；`captionsWindow`：字幕只留窗內的（前後多留 1 秒）。編譯 26 秒 → 0.6 秒，開始截圖 46 秒 → 15 秒，整個窗 93.5 秒 → 47.9 秒；和沒瘦身的比，差異只在單格邊緣 1 px（平均 54.8 dB） |
| 分段的存檔用整支片的指紋當鍵 | 改任何一個字，做好的段全部作廢 | 每個區塊自己的內容鍵 |
| 影片太多的時間窗（HyperFrames 暫存超過 2 GB）要先失敗一次才切兩半 | EP2 第 3 塊白跑 79 秒 | 切過的區塊記在 `index.json` 的 `big`，下次直接切 |
| 截圖本身吃滿 CPU | 同時跑 3 個和 5 個合計速度一樣（每秒 27–28 格）；硬體 GPU、NVENC 都沒有幫助（編碼每秒 263 格，不是瓶頸） | 這一項是上限：第一次整支輸出大約一個片長；之後靠「只重畫改到的區塊」 |

試過沒採用：把每個區塊重新對時成從 0 秒開始的獨立合成（走 HyperFrames 一般的 render 路）。畫面對得上（PSNR 平均 48 dB），但沒有比較快，而且要靠 HyperFrames 內部怎麼 seek，放棄。

## 定案

| # | 題目 | 定案 |
|---|---|---|
| 1 | 區塊怎麼切 | `planBlocks`：切點只落在段落的起點（`el-*`）。累積到 90 秒切一刀；換章（段落編號前兩碼不同）一定切，除非前一塊還不到 20 秒；超過 120 秒的再切；最後不到 20 秒的併進前一塊。EP2：39 塊，24–108 秒，平均 79 秒 |
| 2 | 內容鍵 | `blockKeys`：整支共用的（kit、畫質、fps、HyperFrames 版本、底片檔、字幕樣式、用哪種瀏覽器）＋這一塊的（段落的元素與合成檔簽名、用到的素材、動畫、字幕、角標、轉場色帶、底片的位置與位移）。時間一律換成「離這一塊起點幾秒」，所以前面剪掉幾秒，後面的區塊鍵不變。聲音的屬性（哪一支出聲、音量、淡入淡出）不算。`debug: true` 回每一項，查「為什麼這一塊要重畫」 |
| 3 | 存檔 | `work/render-cache/blocks/`：一塊一個 mp4（只有畫面，8 秒一個關鍵影格），`index.json` 記鍵、格數、相位（第一格比區塊起點晚幾格）。上限 8 GB、14 天沒用到的清掉，這次用到的一定留 |
| 4 | 哪幾塊沿用 | `layoutBlocks`：從頭排，鍵相同、相位差不到 1 格就整塊照搬；否則重畫，下一塊起點無條件進位到整格。最後一塊要剛好到片尾。沿用的誤差不累積（每一塊的相位各自和當初畫的比） |
| 5 | 怎麼畫 | 重畫的區塊走 094 的時間窗（`pruneIndex`＋`slimWindow`＋`excerptRough`＋`materializeWindow`＋`hyperframes render --start/--end`），同時跑 `renderParallel()` 個；畫好一塊就寫 `index.json`，中途失敗、取消，再跑一次接著做；同一塊自動再試一次 |
| 6 | 聲音 | 每次整條重混（`makeAudio`，直接混約 20 秒），和畫面同時做 |
| 7 | 接起來 | `concatParts` stream copy，檢查總格數 |
| 8 | 和 094 怎麼分工 | 輸出先用 `planOnly` 看存檔：要重畫的不到四成就直接走區塊；否則先試 094（沿用上一支完成影片），它說整支才走區塊。`--force` 不用存檔、全部重畫。預先 render（`--prerender`）也走區塊、共用同一個存檔 |
| 9 | 開關 | `AUTO_EDIT_BLOCKS=off` 改回 092 的分段；`AUTO_EDIT_CHUNK_SEC=0` 連分段也關；4K、`--no-captions` 照舊整支 |

## 檔案

- `shared/template/tools/lib/blocks.mjs`（新）：`planBlocks`、`blockKeys`、`layoutBlocks`、`slimWindow`、`captionsWindow`、`nativeBrowser`、`readCache`／`writeCache`／`pruneCache`、`planOnly`、`renderSpan`、`renderBlocks`、`mmss`
- `lib/deliver.mjs`：`deliverPaths().blocks`；`runDeliver`、`runPrerender` 先走區塊
- `lib/incremental.mjs`：`audioOnlyHtml` 不再因為 `data-volume` 回 null；幾個小工具改成 export
- `lib/timemap.mjs`：`footageStyle` 不看 `data-volume`
- `dev/tests/blocks.test.mjs`（新）

## 實測（EP2）

| 情境 | 結果 |
|---|---|
| 存檔是空的，整支輸出（2026-12-05） | 39 塊全部重畫，同時跑 3 個：`deliver.mjs` 從頭到尾 47 分 38 秒（片長 51:34；含 build、測試片段、驗收）。上一次成功的分段輸出是 72 分 50 秒，再上一次（整支一次）4 小時 52 分後失敗 |
| 驗收 | `qc final` ✓ 8 項、⚠ 11 項、✖ 0 項；⚠ 都是螢幕錄影本身靜止（上一次輸出也有同樣那幾段） |
| 改一段（片尾前的設計動畫 s2011） | 38 塊沿用、重畫 1 塊（1:38）：168 秒。沿用的部分和原本的位元流相同（前 120 秒 md5 一樣），重畫的那一塊和原本的 PSNR 平均 57.5 dB、最低 46.7 dB，總格數 92814 |
| 內容沒變、只重混聲音 | 0 塊重畫：111 秒（整條聲音＋接 39 塊） |
| 區塊接縫 | 1:32 的接縫前後四格連續 |

第一次整支輸出大約一個片長，是這台機器截圖速度的上限（CPU 100%）；之後每次修改只付改到的區塊。

## 還沒做

- 內容沒變時的 111 秒：整條聲音也照內容存起來就能省掉大半。
- HyperFrames 的 ffmpeg 還是 x64 模擬（抽影格、編碼）；換成 ARM64 原生版要另外裝，沒有動。
- 剪映主軌（`capcut.mjs`）還是 092 的分段。
