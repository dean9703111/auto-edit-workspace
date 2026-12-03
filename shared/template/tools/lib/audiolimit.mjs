// 交付用的聲音（094，零依賴）：float32 的混音 → AAC，true peak 壓在 −1 dBTP 以下。照 HyperFrames 的做法移植
// （node_modules/hyperframes 的 audioDeliveryLimit、audioFxTruePeak、aacEncode），所以直接混的成品和它混的一樣：
//
//   1. 壓成 AAC，量壓好之後的 true peak（ffmpeg ebur128，0.1 dB 一格）。不超過 −1 dBTP 就完成。
//   2. 超過：原本的混音過一次 true-peak 限幅器（上限 −1 dBTP、往前看 3 毫秒、80 毫秒放開、4 倍內插估峰值、兩聲道連動），再壓、再量。
//      還是超過就把上限再降「超過的量＋0.05 dB」，從原本的混音重做；最多 3 次，上限最低 −3 dBTP。
//   3. 3 次之後還超過：回 peak，呼叫端決定（lib/incremental.mjs 的 makeAudio 交給 HyperFrames）。
//
// 壓 AAC 分段同時跑（51 分鐘一次壓完要 51 秒）：最多 8 段、每段至少 60 秒，段前多壓 469 格（10 秒）讓編碼器的狀態追上、
// 段後多 8 格，各自壓成 ADTS，照格數切掉多壓的再接起來。-cpuflags 0（不用 SIMD）讓每台機器壓出來的一樣。
//
//   limitTruePeak({ src, dst, ceilingDb, check })                 float32 雙聲道原始檔 → 限幅後的原始檔；回 { frames, touched }
//   encodeAac({ run, pcm, out, total, tmp })                      回 { ok, why? }
//   measureTruePeak(run, file, { total })                         dBFS｜null
//   deliverAac({ run, pcm, out, total, tmp, check })              回 { ok, peak, passes, ceiling }｜{ ok: false, why }
import fs from 'node:fs';
import path from 'node:path';

export const RATE = 48000;
export const TP_MAX = -1;                       // 交付的 true peak 上限（dBFS）
const CH = 2;
const LIMIT_PASSES = 3, LOWEST_CEILING = TP_MAX - 2, PASS_HEADROOM = 0.05;
const LOOKAHEAD_MS = 3, RELEASE_MS = 80;

// ---------- true-peak 限幅器 ----------

const TP_OS = 4, TP_DELAY = 16, TP_HALF = TP_OS * TP_DELAY, TP_BRANCH = 2 * TP_DELAY + 1;
function besselI0(x) {
  let sum = 1, term = 1;
  for (let k = 1; k < 40; k++) { term *= (x / (2 * k)) * (x / (2 * k)); sum += term; }
  return sum;
}
// Kaiser 窗的 sinc，每個內插位置一組係數（最新的樣本排第一個）
function tpBranches() {
  const beta = 6, norm = besselI0(beta), branches = [];
  for (let p = 0; p < TP_OS; p++) {
    const taps = new Float64Array(TP_BRANCH);
    let sum = 0;
    for (let j = 0; j < TP_BRANCH; j++) {
      const k = p + TP_OS * j;
      if (k > 2 * TP_HALF) continue;
      const t = (k - TP_HALF) / TP_OS;
      const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const r = (k - TP_HALF) / TP_HALF;
      taps[j] = sinc * (besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / norm);
      sum += taps[j];
    }
    for (let j = 0; j < TP_BRANCH; j++) taps[j] /= sum;
    branches.push(taps);
  }
  return branches;
}
const BRANCHES = tpBranches();
// 內插出來的峰值最多是「最近 33 個樣本的最大值」的幾倍：不到上限的地方不用算內插（結果一樣是「不用壓」）
const L1 = Math.max(...BRANCHES.map((t) => t.reduce((s, v) => s + Math.abs(v), 0))) * (1 + 1e-9);

// 每一格的增益 rel[j]（j＝讀到第幾個樣本）；輸出＝輸入延後 D 格再乘 rel，所以成品第 k 格＝輸入第 k 格 × rel[k + D]。
// 和 HyperFrames 的 hf-truepeak 逐步相同；只多兩條捷徑：峰值不可能超過上限時不算內插、整段都沒事時整塊照抄。
export async function limitTruePeak({ src, dst, ceilingDb = TP_MAX, check = () => {} }) {
  const look = Math.max(1, Math.round(LOOKAHEAD_MS * RATE / 1000)), D = look + TP_DELAY, ring = look + 1;
  const ceiling = Math.pow(10, ceilingDb / 20);
  const relCoef = 1 - Math.exp(-1 / (RATE * Math.max(1e-4, RELEASE_MS / 1000)));
  const frames = Math.floor(fs.statSync(src).size / (CH * 4));
  const cap = look + 2;
  const dqIdx = new Float64Array(cap), dqVal = new Float64Array(cap);
  let dqHead = 0, dqTail = 0, t = 0;
  const avgRing = new Float64Array(ring).fill(1);
  let avgPos = 0, avgSum = ring, rel = 1;
  const hist = [new Float32Array(TP_BRANCH * 2), new Float32Array(TP_BRANCH * 2)];
  let pos = 0;
  let quiet = ring * 2;                // 連續幾格「不用壓」（一開始就是）
  const SB = 256, CHUNK = SB * 256;    // 一次讀 65536 格
  const inFd = fs.openSync(src, 'r'), outFd = fs.openSync(dst, 'w');
  let touched = 0;
  try {
    const inBuf = new Float32Array((CHUNK + D) * CH);      // 前面 D 格是上一塊的尾巴
    const outBuf = new Float32Array(CHUNK * CH);
    const in8 = new Uint8Array(inBuf.buffer);
    let prevMax = 0;
    const total = frames + D;          // 輸入後面補 D 格靜音，把延遲線裡的倒出來
    for (let a = 0; a < total; a += CHUNK) {
      check();
      const n = Math.min(CHUNK, total - a);
      // inBuf[0, D)＝第 a−D … a−1 格；inBuf[D, D+n)＝第 a … a+n−1 格（超過檔尾補 0）
      if (a > 0) inBuf.copyWithin(0, CHUNK * CH, (CHUNK + D) * CH); else inBuf.fill(0, 0, D * CH);
      const have = Math.max(0, Math.min(n, frames - a));
      if (have > 0) fs.readSync(inFd, in8, D * CH * 4, have * CH * 4, a * CH * 4);
      if (have < CHUNK) inBuf.fill(0, (D + have) * CH, (D + CHUNK) * CH);
      let o = 0;                       // 這一塊寫出幾格
      for (let b = 0; b < n; b += SB) {
        const m = Math.min(SB, n - b);
        let mx = 0;
        for (let i = (D + b) * CH, e = (D + b + m) * CH; i < e; i++) { const v = inBuf[i] < 0 ? -inBuf[i] : inBuf[i]; if (v > mx) mx = v; }
        const hot = L1 * (mx > prevMax ? mx : prevMax) > ceiling;
        prevMax = mx;
        // 增益已經不會再動了嗎：照正常的一步算一次，結果和現在一樣才算
        let relFixed = false;
        if (!hot && quiet >= ring * 2) {
          const target = Math.min(1, avgSum / ring), released = rel + (1 - rel) * relCoef;
          let next = released < target ? released : target;
          if (target >= 1 && next > 0.9999999) next = 1;
          relFixed = next === rel;
        }
        if (relFixed) {
          // 整塊沒事：增益不變（1，或和 1 差不到 float32 分得出來的量），只把內插要用的最近 33 個樣本記下來
          // （逐格寫的話前面的都會被最後 33 格蓋掉，所以位置先跳到「最後 33 格之前」再逐格寫，結果一樣）
          const from = Math.max(0, m - TP_BRANCH);
          pos = (pos + from) % TP_BRANCH;
          for (let k = from; k < m; k++) {
            pos = (pos + 1) % TP_BRANCH;
            const i = (D + b + k) * CH;
            hist[0][pos] = hist[0][pos + TP_BRANCH] = inBuf[i];
            hist[1][pos] = hist[1][pos + TP_BRANCH] = inBuf[i + 1];
          }
          dqHead = dqTail = 0;
          t += m;
          avgPos = (avgPos + m) % ring;
          quiet += m;
          for (let k = 0; k < m; k++) {
            const j = a + b + k;       // 讀到第 j 格 → 寫出第 j − D 格
            if (j < D) continue;
            const i = (b + k) * CH;    // inBuf 裡第 j − D 格
            outBuf[o++] = inBuf[i] * rel;
            outBuf[o++] = inBuf[i + 1] * rel;
          }
          continue;
        }
        for (let k = 0; k < m; k++) {
          const i = (D + b + k) * CH;
          pos = (pos + 1) % TP_BRANCH;
          let need = 1;
          if (hot) {
            let peak = 0;
            for (let c = 0; c < CH; c++) {
              const h = hist[c], x = inBuf[i + c];
              h[pos] = x; h[pos + TP_BRANCH] = x;
              const base = pos + TP_BRANCH;
              for (let p = 0; p < TP_OS; p++) {
                const taps = BRANCHES[p];
                let acc = 0;
                for (let q = 0; q < TP_BRANCH; q++) acc += taps[q] * h[base - q];
                const v = acc < 0 ? -acc : acc;
                if (v > peak) peak = v;
              }
            }
            if (peak > ceiling) need = ceiling / peak;
          } else {
            hist[0][pos] = hist[0][pos + TP_BRANCH] = inBuf[i];
            hist[1][pos] = hist[1][pos + TP_BRANCH] = inBuf[i + 1];
          }
          // 最近 look+1 格裡要壓最多的那一格
          while (dqTail !== dqHead && dqVal[(dqTail + cap - 1) % cap] >= need) dqTail = (dqTail + cap - 1) % cap;
          dqIdx[dqTail] = t; dqVal[dqTail] = need; dqTail = (dqTail + 1) % cap;
          while (dqIdx[dqHead] <= t - (look + 1)) dqHead = (dqHead + 1) % cap;
          t++;
          const mn = dqVal[dqHead];
          avgSum += mn - avgRing[avgPos];
          avgRing[avgPos] = mn;
          avgPos = (avgPos + 1) % ring;
          const target = Math.min(1, avgSum / ring);
          const released = rel + (1 - rel) * relCoef;
          rel = released < target ? released : target;
          if (target >= 1 && rel > 0.9999999) rel = 1;
          quiet = need < 1 ? 0 : quiet + 1;
          const j = a + b + k;
          if (j < D) continue;
          const s = (b + k) * CH;
          if (rel !== 1) touched++;
          outBuf[o++] = inBuf[s] * rel;
          outBuf[o++] = inBuf[s + 1] * rel;
        }
      }
      if (o) fs.writeSync(outFd, new Uint8Array(outBuf.buffer, 0, o * 4));
      await new Promise((r) => setImmediate(r));
    }
  } finally { fs.closeSync(inFd); fs.closeSync(outFd); }
  return { frames, touched };
}

// ---------- 壓 AAC ----------

const FRAME = 1024, MIN_SEGMENT_SEC = 60, MAX_SEGMENTS = 8, PRE_ROLL = 469, POST_ROLL = 8;
const AAC_ARGS = ['-acodec', 'aac', '-b:a', '192k'];
const PCM_IN = (pcm) => ['-f', 'f32le', '-ar', String(RATE), '-ac', String(CH), '-i', pcm];
export const aacSegmentCount = (total) => Math.max(1, Math.min(MAX_SEGMENTS, Math.floor(total / MIN_SEGMENT_SEC)));
export function planSegments(total, count) {
  const packets = Math.ceil(Math.round(total * RATE) / FRAME) + 1;
  const cuts = Array.from({ length: count + 1 }, (_, k) => Math.round(k * packets / count));
  return cuts.slice(0, -1).map((cut, k) => {
    const next = cuts[k + 1], first = cut - PRE_ROLL;
    const end = k === count - 1 ? '' : `end_sample=${(next + POST_ROLL) * FRAME}`;
    const trim = first < 0 ? `${end && `atrim=${end},`}adelay=delays=${-first * FRAME}S:all=1` : `atrim=start_sample=${first * FRAME}${end && `:${end}`}`;
    return { trim, keepFrom: cut - first, keepTo: next - first };
  });
}
function splitAdts(bytes) {
  const frames = [];
  for (let at = 0; at < bytes.length;) {
    const len = ((bytes[at + 3] & 3) << 11) | (bytes[at + 4] << 3) | (bytes[at + 5] >> 5);
    if (bytes[at] !== 255 || (bytes[at + 1] & 240) !== 240 || len < 7) throw new Error(`第 ${at} 個位元組不是 ADTS 的開頭`);
    frames.push(bytes.subarray(at, at + len));
    at += len;
  }
  return frames;
}
let settsOk = null;
async function settsDuration(run) {
  if (settsOk == null) { const r = await run('ffmpeg', ['-hide_banner', '-h', 'bsf=setts'], {}); settsOk = r.code !== 0 || /duration/.test(String(r.stdout)); }
  return settsOk;
}
const onePass = async (run, pcm, out) => {
  const r = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', ...PCM_IN(pcm), '-af', `aresample=${RATE}`, ...AAC_ARGS, '-movflags', '+faststart', out], {});
  return r.code === 0 && fs.existsSync(out) ? { ok: true, segments: 1 } : { ok: false, why: `壓聲音失敗：${String(r.stderr).trim().slice(-160)}` };
};
export async function encodeAac({ run, pcm, out, total, tmp, segments = aacSegmentCount(total) }) {
  // 短片只有一段也走同一條路（前面補 469 格、壓成 ADTS、照格數切），和 HyperFrames 一樣；ffmpeg 太舊（setts 沒有 duration）才一次壓完
  if (!(await settsDuration(run))) return onePass(run, pcm, out);
  const dir = path.join(tmp, `aac-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const plan = planSegments(total, segments).map((s, k) => ({ ...s, file: path.join(dir, `${k}.aac`) }));
    const rs = await Promise.all(plan.map(({ trim, file }) => run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-cpuflags', '0', ...PCM_IN(pcm), '-af', `aresample=${RATE},${trim}`, ...AAC_ARGS, '-f', 'adts', file], {})));
    const bad = rs.find((r) => r.code !== 0);
    if (bad) return { ok: false, why: `壓聲音失敗：${String(bad.stderr).trim().slice(-160)}` };
    const parts = [];
    for (const { file, keepFrom, keepTo } of plan) {
      const fr = splitAdts(fs.readFileSync(file));
      if (fr.length < keepTo) return { ok: false, why: `聲音第 ${path.basename(file)} 段只有 ${fr.length} 格，要 ${keepTo} 格` };
      parts.push(...fr.slice(keepFrom, keepTo));
    }
    const joined = path.join(dir, 'joined.aac');
    fs.writeFileSync(joined, Buffer.concat(parts));
    const end = `setts=duration='if(gte((PTS+DURATION)*TB,${total}),round(${total}/TB-PTS),DURATION)'`;
    const m = await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-itsoffset', String(-FRAME / RATE), '-f', 'aac', '-i', joined, '-c', 'copy', '-bsf:a', end, '-movflags', '+faststart', out], {});
    if (m.code !== 0 || !fs.existsSync(out)) return { ok: false, why: `接聲音失敗：${String(m.stderr).trim().slice(-160)}` };
    return { ok: true, segments };
  } catch (e) { return { ok: false, why: `壓聲音出錯：${e.message}` }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---------- 量 true peak ----------

// 壓好的聲音的 true peak（dBFS；和 qc.mjs、HyperFrames 量的是同一個數字）。長的分段同時量（峰值＝各段的最大值，段和段重疊 1 秒）。量不到回 null
const PEAK_RE = new RegExp('^\\s*Peak:\\s*([+-]?(?:[\\d.]+|inf)) dBFS', 'gim');
export async function measureTruePeak(run, file, { total = 0, jobs = MAX_SEGMENTS } = {}) {
  const n = total > 0 ? Math.max(1, Math.min(jobs, Math.floor(total / MIN_SEGMENT_SEC))) : 1;
  const span = total / n;
  const rs = await Promise.all(Array.from({ length: n }, (_, k) => {
    const cut = n === 1 ? [] : ['-ss', String(Math.max(0, k * span - 1)), '-t', String(span + 2)];
    return run('ffmpeg', ['-hide_banner', '-nostats', ...cut, '-i', file, '-map', '0:a:0', '-vn', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], {});
  }));
  let peak = -Infinity;
  for (const r of rs) {
    if (r.code !== 0) return null;
    const v = [...String(r.stderr).matchAll(PEAK_RE)].at(-1)?.[1];
    if (v == null) return null;
    if (!/inf/.test(v)) peak = Math.max(peak, Number(v));
  }
  return peak;
}

// ---------- 整個流程 ----------

export async function deliverAac({ run, pcm, out, total, tmp, check = () => {} }) {
  let e = await encodeAac({ run, pcm, out, total, tmp });
  if (!e.ok) return e;
  check();
  let peak = await measureTruePeak(run, out, { total });
  if (peak == null) return { ok: false, why: '量不到聲音的峰值' };
  if (peak <= TP_MAX) return { ok: true, peak, passes: 0, ceiling: null };
  const limited = path.join(tmp, `limited-${process.pid}.f32`);
  let ceiling = TP_MAX, passes = 0;
  try {
    for (let pass = 0; pass < LIMIT_PASSES; pass++) {
      check();
      await limitTruePeak({ src: pcm, dst: limited, ceilingDb: ceiling, check });
      e = await encodeAac({ run, pcm: limited, out, total, tmp });
      if (!e.ok) return e;
      check();
      peak = await measureTruePeak(run, out, { total });
      if (peak == null) return { ok: false, why: '量不到聲音的峰值' };
      passes = pass + 1;
      if (peak <= TP_MAX || ceiling <= LOWEST_CEILING) break;
      if (pass < LIMIT_PASSES - 1) ceiling = Math.max(ceiling - (peak - TP_MAX) - PASS_HEADROOM, LOWEST_CEILING);
    }
  } finally { fs.rmSync(limited, { force: true }); }
  return { ok: true, peak, passes, ceiling };
}
