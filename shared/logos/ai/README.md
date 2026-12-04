# AI 工具標誌素材（單色 SVG）

2026-11-15 作者說：「工具要找實際存在的 AI Logo，這些可以作為素材保存，日後可能使用」。這個資料夾放真實 AI 工具與常搭配的自動化工具的標誌，給內容設計動畫當圖示用。

- 來源：[Simple Icons](https://simpleicons.org/) v16.37.0（`https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/<名稱>.svg`）。
- 授權：圖示檔本身是 CC0 1.0。**標誌是各家公司的商標**，用在介紹、教學、評論這類指名用途；不要改形狀、不要讓人以為是官方合作，各品牌另有規範的照它的規範。
- 格式：24×24 viewBox、單一路徑、沒有寫死顏色（跟著 `fill`／`currentColor` 走），放大不會糊。
- 顏色：`colors.json` 記每個標誌的品牌色（`{ 檔名: { title, hex } }`，取自 Simple Icons 的資料；OpenAI、Canva 是另外補的）。作者 2026-11-15：「Logo 不一定要單色，彩色也可以」→ 可以用品牌色填，也可以照影片主題用單色。原廠是多色或漸層的（Gemini、Google Cloud、Figma…）這裡只有單一色的版本，要原色得另外找官方素材。
- 用法（內容設計動畫）：把檔案裡的 `<path d="…">` 貼進動畫檔的 inline `<svg viewBox="0 0 24 24">`，顏色用 token（例 `fill: var(--sc-fs-ink)`），放在白底圓角方塊裡。不要用 `data-illus-src` 掛（那條路只收線稿畫風的圖）。

| 檔名 | 是什麼 |
|---|---|
| `openai.svg` | OpenAI（ChatGPT） |
| `anthropic.svg`、`claude.svg` | Anthropic、Claude |
| `googlegemini.svg`、`notebooklm.svg` | Google Gemini、NotebookLM |
| `perplexity.svg` | Perplexity |
| `githubcopilot.svg` | GitHub Copilot |
| `cursor.svg` | Cursor |
| `deepseek.svg`、`mistralai.svg`、`meta.svg`、`x.svg` | DeepSeek、Mistral AI、Meta（Meta AI）、X（Grok 所屬） |
| `huggingface.svg`、`ollama.svg`、`replicate.svg`、`langchain.svg`、`dify.svg`、`poe.svg` | Hugging Face、Ollama、Replicate、LangChain、Dify、Poe |
| `elevenlabs.svg`、`suno.svg` | ElevenLabs（語音）、Suno（音樂） |
| `notion.svg`、`canva.svg`、`figma.svg` | Notion、Canva、Figma（都有 AI 功能） |
| `zapier.svg`、`n8n.svg`、`make.svg` | Zapier、n8n、Make（自動化） |
| `googlecloud.svg` | Google Cloud |

這一版圖示庫沒有的（下載時 404，要用得另外找官方素材）：Midjourney、Runway、Gamma、Grok、Microsoft Copilot、Cohere、Groq、Stability AI。

## 2026-12-04 補充：課程常用的 AI 工具，一個工具只用一種標誌

作者 2026-12-04：「這堂課使用到 ChatGPT / Antigravity / Cursor / Claude Code 等 AI 工具時，Logo 請從網路抓取，並且要一致」。下面這幾個從 [LobeHub Icons](https://lobehub.com/icons)（`@lobehub/icons-static-svg` 1.107.0，MIT；`https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg@latest/icons/<名稱>.svg`）抓，和原本 Simple Icons 的是同一個圖形。**同一個工具每一段都用同一個檔、同一個顏色、同樣放在白底圓角方塊裡**：

| 講到 | 用哪個檔 | 顏色 |
|---|---|---|
| ChatGPT、OpenAI | `openai.svg` | 黑 `#000000`（深色主題用白） |
| Codex | `codex-color.svg` | 原檔的漸層，整個 svg 貼進去，不改色 |
| Claude（App、網頁） | `claude.svg` | `#D97757` |
| Claude Code | `claudecode-color.svg` | 原檔的 `#D97757`，整個 svg 貼進去 |
| Cursor | `cursor.svg` | 黑 `#000000`（深色主題用白） |
| Google Antigravity | `antigravity-color.svg` | 原檔的漸層，整個 svg 貼進去，不改色（單色版 `antigravity.svg`） |

- 只寫名字、沒放標誌的地方也要補上標誌（標誌在左、名字在右）。
- 漸層版裡的 `id`（`lobe-icons-…`）同一段用兩次以上時，第二個起把 `id` 和 `url(#…)` 一起改名（加 `-2`），不然會抓到同一組漸層。
