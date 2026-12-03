// 送檔案給瀏覽器，但不一直開著檔：每讀一塊開一次、讀完就關。
// 為什麼：Windows 不讓「正被開著的檔」被改名蓋掉。瀏覽器暫停的 <video>、拖曳時中斷的請求會讓連線掛著，用 fs.createReadStream 的話
// 檔案就跟著一直開著——build 把重新編碼好的底片換上 assets/rough.mp4 會 EPERM（補錄台套用之後「更新預覽失敗」就是這個）。
// 送到一半檔案被換掉（大小或修改時間不同）就中斷這個回應：兩個版本的位元組不能接在一起，瀏覽器會重新要。
import fs from 'node:fs';
import { Readable, pipeline } from 'node:stream';

export const CHUNK = 1 << 20;

// start、end：位元組位置，end 包含（和 HTTP Range 一樣）；沒給 end 就讀到檔尾。stat：開始送的時候 fs.statSync 的結果（用來認「是不是同一個檔」）
export function fileChunks(file, { start = 0, end = null, stat = null, chunk = CHUNK } = {}) {
  const last = end == null ? Infinity : end;
  let pos = start, busy = false;
  return new Readable({
    highWaterMark: chunk,
    read() {
      if (busy) return;
      if (pos > last) { this.push(null); return; }
      busy = true;
      const want = Number.isFinite(last) ? Math.min(chunk, last - pos + 1) : chunk;
      fs.open(file, 'r', (err, fd) => {
        if (err) { busy = false; this.destroy(err); return; }
        const done = (e, buf) => fs.close(fd, () => {
          busy = false;
          if (e) { this.destroy(e); return; }
          if (!buf) { this.push(null); return; }
          pos += buf.length;
          this.push(buf);
        });
        fs.fstat(fd, (e1, st) => {
          if (e1) return done(e1);
          if (stat && (st.size !== stat.size || Math.floor(st.mtimeMs) !== Math.floor(stat.mtimeMs))) return done(new Error('檔案在送的途中被換掉了'));
          const buf = Buffer.allocUnsafe(want);
          fs.read(fd, buf, 0, want, pos, (e2, n) => done(e2, e2 || !n ? null : n === want ? buf : buf.subarray(0, n)));
        });
      });
    },
  });
}

// 接到回應上：來源出錯（檔案被換掉、讀不到）就把連線斷掉；瀏覽器先斷線就停止讀
export function sendChunks(res, file, opts) {
  pipeline(fileChunks(file, opts), res, () => {});
}
