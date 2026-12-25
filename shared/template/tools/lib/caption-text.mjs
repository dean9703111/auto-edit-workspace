// 字幕的字（121）：引號有沒有成對、用了不要的寫法（shared/setting.json 的 "wording"：{ "身份": "身分" }，每個人自己列）
//   captionTextFindings(cues, wording) → [msg]（build --check 的 ⚠）
//   saveWording(sharedDir, "身份=身分") → 整張表；右邊空白＝拿掉那一條（status.mjs --wording）
// 為什麼不自動改：字幕的字以作者為準（剪輯台、work/rough.srt），這裡只指出來。
import { readSettings, writeSetting } from './settings.mjs';

const PAIRS = { '「': '」', '『': '』', '（': '）', '《': '》' }, CLOSE = new Set(Object.values(PAIRS));

export function captionTextFindings(cues, wording = {}) {
  const out = [];
  let open = null;
  for (const c of cues) {
    for (const ch of c.text) {
      if (PAIRS[ch]) {
        if (open) out.push(`#${open.n}「${open.text}」的 ${open.ch} 沒有收尾 → 在話講完那一句補上 ${PAIRS[open.ch]}`);
        open = { ch, n: c.n, text: c.text };
      } else if (CLOSE.has(ch)) {
        if (open && PAIRS[open.ch] === ch) open = null;
        else out.push(`#${c.n}「${c.text}」多一個 ${ch} → 在話開始那一句補上 ${Object.keys(PAIRS).find((k) => PAIRS[k] === ch)}，或拿掉`);
      }
    }
  }
  if (open) out.push(`#${open.n}「${open.text}」的 ${open.ch} 沒有收尾 → 在話講完那一句補上 ${PAIRS[open.ch]}`);
  for (const [bad, good] of Object.entries(wording || {})) {
    const hit = cues.filter((c) => c.text.includes(bad));
    if (hit.length) out.push(`「${bad}」要寫成「${good}」：${hit.slice(0, 5).map((c) => `#${c.n}`).join('、')}${hit.length > 5 ? `…共 ${hit.length} 句` : ''} → 改 work/rough.srt 那幾句（畫面上的字也要一起看）`);
  }
  return out;
}

export function saveWording(sharedDir, text) {
  const m = String(text).match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
  if (!m) throw new Error(`--wording 看不懂「${text}」→ 寫成 "不要的寫法=要的寫法"，例：--wording "身份=身分"`);
  const w = { ...(readSettings(sharedDir).data.wording || {}) };
  if (m[2]) w[m[1]] = m[2]; else delete w[m[1]];
  writeSetting(sharedDir, 'wording', Object.keys(w).length ? w : undefined);
  return w;
}
