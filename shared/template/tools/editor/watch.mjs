// 輸出預覽（116）的字幕：讀 SRT、找現在該顯示哪一則。瀏覽器（watch.js）和測試共用，沒有 DOM。
//   parseSrt(text)    → [{ a, z, text }]（秒；照開始時間排；沒有字、結束不比開始晚的略過）
//   cueAt(cues, t)    → t 秒要顯示的那一則的索引（a ≤ t < z）；沒有回 -1

const sec = (t) => { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(t); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000 : null; };
export function parseSrt(text) {
  return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n{2,}/).map((b) => {
    const L = b.trim().split('\n'), i = L.findIndex((l) => l.includes('-->'));
    if (i < 0) return null;
    const [a, z] = L[i].split('-->').map(sec);
    const body = L.slice(i + 1).join('\n').trim();
    return a != null && z != null && z > a && body ? { a, z, text: body } : null;
  }).filter(Boolean).sort((x, y) => x.a - y.a);
}
export function cueAt(cues, t) {
  let lo = 0, hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < cues[mid].a) hi = mid - 1; else if (t >= cues[mid].z) lo = mid + 1; else return mid;
  }
  return -1;
}
