// 四頁共用的流程列：① 剪輯清單 → ② 構圖 → ③ 分鏡表 → ④ 完成影片。放在每一頁的頁首，標出這一頁、走過的步驟、現在等你回覆的那一步。
// 讀不到 /api/flow（官網示範頁、舊服務）就不顯示，不影響頁面。
// 剪輯台還沒排段落時是「字幕預覽」（app.js 設 body 的 data-flow-here），不是完成影片
const PAGE = { '/cuts': 'cuts', '/cuts.html': 'cuts', '/framing': 'framing', '/framing.html': 'framing', '/storyboard': 'storyboard', '/storyboard.html': 'storyboard', '/cover': 'cover', '/cover.html': 'cover', '/retake': 'retake', '/retake.html': 'retake' };
const hereNow = () => document.body.dataset.flowHere || PAGE[location.pathname] || 'final';

// 主要按鈕的字色：照主色算白字或深字，對比至少 4.5（白字配橘色只有 3.1）
export function inkFor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const c = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return 1.05 / (L + 0.05) >= 4.5 ? '#FFFFFF' : '#0B1020';
}
const ink = inkFor(getComputedStyle(document.documentElement).getPropertyValue('--brand'));
if (ink) document.documentElement.style.setProperty('--on-accent', ink);
const POLL_MS = 10000;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORD = { done: '已經確認', waiting: '等你回覆', none: '還沒走到' };

let last = '', lastFlow = null;
function render(flow) {
  lastFlow = flow;
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  const here = hereNow();
  let nav = document.getElementById('flowbar');
  if (!nav) {
    nav = document.createElement('nav');
    nav.id = 'flowbar';
    nav.className = 'flowbar';
    nav.setAttribute('aria-label', '製作流程');
    const after = bar.querySelector('.save-state');
    if (after) after.after(nav); else bar.append(nav);
  }
  // 字幕預覽接在剪輯清單後面，不算一個要回覆的步驟
  const steps = here === 'rough' ? flow.steps.flatMap((s) => (s.id === 'cuts' ? [s, { id: 'rough', no: '·', label: '字幕預覽', state: 'none', ready: true, url: '/' }] : [s])) : flow.steps;
  const main = flow.steps.filter((s) => !s.optional), at = main.findIndex((s) => s.id === here);   // 091 封面不算步數
  const count = at >= 0 ? `<span class="fb-count">第 ${at + 1}／${main.length} 步</span>` : '';
  const html = steps.map((s) => {
    const on = s.id === here;
    const cls = [on ? 'on' : '', s.state, s.ready ? '' : 'off'].filter(Boolean).join(' ');
    const tip = `${s.no} ${s.label}：${s.ready ? WORD[s.state] : '還沒有內容'}`;
    const inner = `<span class="fb-no" aria-hidden="true">${s.state === 'done' ? '✓' : esc(s.no)}</span><span class="fb-label">${esc(s.label)}</span>`;
    // 還沒有內容的步驟不給點；這一頁自己也不用連
    if (on || !s.ready) return `<span class="fb-step ${cls}" title="${esc(tip)}"${on ? ' aria-current="step"' : ''}>${inner}</span>`;
    return `<a class="fb-step ${cls}" href="${esc(s.url)}" title="${esc(tip)}">${inner}</a>`;
  }).map((h, i) => (i === 0 ? h : `<span class="fb-sep${steps[i].optional ? ' opt' : ''}" aria-hidden="true">${steps[i].optional ? '｜' : '›'}</span>${h}`)).join('') + count;
  if (html !== last) { nav.innerHTML = html; last = html; }
  fitSoon();
}

// 097 頂列放不下就只留符號（.tight）：以前只看視窗寬度（1320px 以下），字型比較寬（Windows）、多了「講者還沒設定」時 1440 寬也放不下，
//   整頁被撐寬、右邊的按鈕跑到畫面外。每次先拿掉 .tight、.wrap 量原本的樣子，放不下才加回去（不會來回跳）
function fit() {
  const bar = document.querySelector('.topbar'), nav = document.getElementById('flowbar');
  if (!bar || !nav) return;
  const over = (n) => !!n && n.scrollWidth > n.clientWidth + 1;
  bar.classList.remove('tight', 'wrap');
  if (!(over(nav) || over(bar) || over(bar.querySelector('.next-step')))) return;
  bar.classList.add('tight');
  if (over(bar)) bar.classList.add('wrap');   // 只留符號還放不下：折成兩列
}
let fitQueued = false;
function fitSoon() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => { fitQueued = false; fit(); });
}
window.addEventListener('resize', fitSoon);
document.fonts?.ready?.then(fitSoon);
{
  // 頂列的東西變了（存檔狀態換字、下一步出現、提醒鈕出現、收起來或換樣式）也重量；頂列自己的 class 是 fit 改的，不算
  const bar = document.querySelector('.topbar');
  if (bar) new MutationObserver((recs) => { if (recs.some((r) => !(r.type === 'attributes' && r.target === bar))) fitSoon(); }).observe(bar, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class'] });
}
window.addEventListener('flow-here', () => { if (lastFlow) render(lastFlow); });

async function refresh() {
  try {
    const r = await fetch('/api/flow', { cache: 'no-store' });
    if (r.ok) { const flow = await r.json(); render(flow); window.dispatchEvent(new CustomEvent('flow-state', { detail: flow })); }
  } catch { /* 服務關了：留著上一次的樣子，存檔狀態另外會講 */ }
}
refresh();
setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
