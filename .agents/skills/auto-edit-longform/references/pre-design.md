# 還沒錄音，先把旁白的動畫做好

講稿定稿了、還沒錄音時用。先用電腦語音念出講稿，把「只有旁白、沒有講者對鏡頭也沒有錄影可配」的句子做成動畫；真人錄完、剪乾淨後，工具照字把時間換過去，直接能用。

全部放在 `projects/<專案>/預製/`（一個完整的小專案），不動正式的 `work/`。工具：`node shared/template/tools/pre.mjs`（`--help` 看全部）。

## 錄音之前

**1. 建小專案**

```
node shared/template/tools/pre.mjs make --project projects/<專案>
```

它念講稿、排字幕和章節卡，寫 `預製/work/分段.md`：逐句列出來，★＝要做動畫的旁白。哪幾句是講者、哪幾句配錄影，看專案裡的 `口播分段.json`（`[{ "text": 一句, "who": "講者" 或 "旁白", "shot": "錄影檔名" }]`）；沒有這個檔就全部當旁白，先問我要不要分。

**2. 寫分鏡**：`預製/work/drafts/scenes.json`，一個陣列。一個單元一份，可以一個單元派一個子代理。

```json
[
  { "id": "c01", "title": "寫進專案的極限", "sub": "換個地方就失效" },
  { "id": "x0101", "from": "#30", "to": "#33e",
    "story": { "say": "觀眾要記住的一句話", "idea": "畫面長怎樣、講到哪個詞出現什麼、最後停在什麼樣子", "why": "為什麼這樣演比列字清楚" } }
]
```

- `id`＝x＋章號兩位＋第幾段兩位。`from` 寫 `"#N"`；`to` 寫下一段的 `"#N"`，整塊最後一段寫 `"#Ne"`（那一句講完）。
- 一段 8–20 秒，不跨出同一塊 ★ 旁白；★ 的每一句都要有畫面。
- `c01…`＝縮短的章名（標題 ≤ 10 字、副標 ≤ 12 字；工具說太長才要寫）。
- 全片一致的長相寫 `預製/work/分鏡素材/視覺語言.md`（格式同 auto-edit-storyboard），設計師的 brief 會帶進去。

**3. 收進來、build、派設計師**

```
node shared/template/tools/pre.mjs fill --project projects/<專案>
node shared/template/tools/build.mjs --project projects/<專案>/預製
node shared/template/tools/build.mjs --project projects/<專案>/預製 --check
```

`fill` 印派工（一段一位；連著演的段可以給同一位）。之後 build、audit、預覽都把 `--project` 寫成 `projects/<專案>/預製`。做法和正式的一樣：`.agents/skills/auto-edit-motion/references/design.md`。
完成判準：`pre.mjs check` 印「預製動畫 N／N 段做好」，`build.mjs --review` 沒有 ✖。
看成果：`--review` 印的完成影片預覽網址；好幾個專案的預製都開著時，頁首點專案名稱可以切換。
常見錯誤：動作寫死秒數 → 一律 `P.at('#N@詞')`，不然真人講得比較快時會對不上。

## 講稿改過

```
node shared/template/tools/pre.mjs check --project projects/<專案>
node shared/template/tools/pre.mjs make --project projects/<專案>
```

`check` 列出改了哪幾句；`make` 照新講稿重排，做好的動畫留著，印出字變了的段。只改那幾段，其他不動。

## 錄完之後

照平常的流程剪乾淨。`status.mjs` 會在該套用的時候印這一條：

```
node shared/template/tools/pre.mjs apply --project projects/<專案>
```

動畫、鏡位腳本、章節卡、圖都帶進正式專案，句號和綁的詞照字換；先看結果不寫檔加 `--dry-run`。它印的 ⚠：

| 印什麼 | 做法 |
|---|---|
| `x0102 的字和做動畫那時不一樣` | 看【】裡改了什麼：只是語氣不同就不用動；講的事變了才改那一段（畫面上的字、綁的詞） |
| `x0302 沒有帶過去：那幾句正式的字幕裡沒有了` | 那幾句沒錄，這段不用 |
| `N 段還是空白畫布` | 還沒做的，照正常流程做 |

套完接著排講者和錄影的段，照平常的流程；寫分鏡草稿的人會看到「已經有動畫的句子」，不用再排，合併時這些段會留著。之後 build、audit：真人語速不同，拍點擠在一起的段 audit 會列 ✖／⚠，改那幾段就好。
