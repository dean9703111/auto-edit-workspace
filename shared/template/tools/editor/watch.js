// 輸出預覽（116）：播 output/final.mp4，把 output/final.srt 照影片裡的字幕樣式畫在同一個位置，左上選集數。
// 清單、檔案、字幕樣式都由剪輯台的服務給（server/watch.mjs）；這一頁只讀不寫。字幕檔怎麼讀、現在該顯示哪一則在 watch.mjs（測試共用）。
import { parseSrt, cueAt } from './watch.mjs';

const $ = (s) => document.querySelector(s);

const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const fmtWhen = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const fmtTime = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n) => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

start();

function start() {
  const v = $('#v'), pick = $('#pick'), subs = $('#subs'), view = $('#view'), stage = $('#stage'), cap = $('#cap'), capText = $('#capText'), seek = $('#seek'), rate = $('#rate');
  let items = [], at = -1, cues = [], shown = -2, canvas = { W: 1920, H: 1080 }, wantSubs = true, dragging = false, turn = 0;

  // 字幕那一層對到畫面實際顯示的位置（影片在框裡是等比例置中的）
  function fit() {
    const bw = view.clientWidth, bh = view.clientHeight;
    const vw = v.videoWidth || canvas.W, vh = v.videoHeight || canvas.H;
    const k = Math.min(bw / vw, bh / vh), pw = vw * k, ph = vh * k;
    const s = pw / canvas.W;
    stage.style.width = `${canvas.W}px`;
    stage.style.height = `${ph / s}px`;
    stage.style.transform = `translate(${(bw - pw) / 2}px, ${(bh - ph) / 2}px) scale(${s})`;
  }
  function applyCaption(c) {
    canvas = c?.canvas?.W ? c.canvas : { W: 1920, H: 1080 };
    stage.removeAttribute('style');
    if (c?.format === 'portrait') stage.dataset.format = 'portrait'; else delete stage.dataset.format;
    if (c?.look) stage.dataset.cap = c.look; else delete stage.dataset.cap;
    for (const [k, val] of c?.vars || []) stage.style.setProperty(k, val);
    $('#capFont').textContent = c?.fontFace || '';
    fit();
  }
  function render() {
    const t = v.currentTime || 0, d = v.duration || 0;
    $('#time').textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    if (!dragging) seek.value = String(t);
    const i = subs.checked ? cueAt(cues, t) : -1;
    if (i === shown) return;
    shown = i;
    cap.hidden = i < 0;
    if (i >= 0) capText.textContent = cues[i].text;
  }
  function setSubs(on) {
    subs.checked = on;
    shown = -2;
    render();
  }

  async function show(i) {
    const it = items[i];
    if (!it) return;
    const my = ++turn;
    at = i;
    pick.value = it.name;
    $('#count').textContent = `${i + 1}／${items.length}`;
    document.title = `${it.name}｜輸出預覽`;
    const q = new URLSearchParams(location.search);
    q.set('p', it.name);
    history.replaceState(null, '', `${location.pathname}?${q}`);
    cues = [];
    subs.disabled = true;
    setSubs(false);
    const base = `/watch/${encodeURIComponent(it.name)}/`;
    const head = `${fmtSize(it.size)}｜${fmtWhen(it.at)} 輸出`;
    $('#info').textContent = head;
    $('#play').textContent = '▶';
    v.src = `${base}final.mp4?v=${it.v}`;
    const [c, srt] = await Promise.all([
      fetch(`${base}caption.json`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      it.subs ? fetch(`${base}final.srt?v=${it.v}`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '') : '',
    ]);
    if (my !== turn) return;   // 等的時候又換了一集
    applyCaption(c);
    cues = parseSrt(srt);
    subs.disabled = !cues.length;
    setSubs(!!cues.length && !it.stale && wantSubs);
    const sub = !it.subs ? '沒有字幕檔（字幕已經燒進影片）'
      : !cues.length ? '<span class="warn">final.srt 讀不到字幕</span>'
        : it.stale ? '<span class="warn">final.srt 比影片舊，先不顯示（影片可能已經燒了字幕）</span>'
          : `<b>final.srt</b> ${cues.length} 則`;
    $('#info').innerHTML = `${esc(head)}｜${sub}`;
  }

  function fill(list, here) {
    items = list;
    pick.replaceChildren(...items.map((it) => new Option(it.name, it.name)));
    pick.disabled = !items.length;
    $('#player').hidden = !items.length;
    $('#empty').hidden = !!items.length;
    if (here) { $('#back').title = `回「${here}」的剪輯台`; }
    if (!items.length) { $('#info').textContent = ''; $('#count').textContent = ''; }
  }
  const load = () => fetch('/api/watch', { cache: 'no-store' }).then((r) => r.json());

  const toggle = () => { if (v.paused) v.play().catch(() => {}); else v.pause(); };
  const jump = (d) => { v.currentTime = Math.min(v.duration || 0, Math.max(0, v.currentTime + d)); };
  const full = () => { if (document.fullscreenElement) document.exitFullscreen(); else $('#player').requestFullscreen?.().catch(() => {}); };

  pick.addEventListener('change', () => { show(items.findIndex((it) => it.name === pick.value)); pick.blur(); });
  subs.addEventListener('change', () => { wantSubs = subs.checked; setSubs(subs.checked); subs.blur(); });
  view.addEventListener('click', toggle);
  $('#play').addEventListener('click', (e) => { toggle(); e.currentTarget.blur(); });
  $('#full').addEventListener('click', (e) => { full(); e.currentTarget.blur(); });
  rate.addEventListener('change', () => { v.playbackRate = Number(rate.value) || 1; rate.blur(); });
  seek.addEventListener('pointerdown', () => { dragging = true; });
  // 放開就算拖完：只按一下圓點、位置沒變時不會有 change，不在這裡解除的話進度列就不再跟著時間走
  for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, () => { dragging = false; });
  seek.addEventListener('input', () => { v.currentTime = Number(seek.value); $('#time').textContent = `${fmtTime(Number(seek.value))} / ${fmtTime(v.duration)}`; });
  seek.addEventListener('change', () => { dragging = false; seek.blur(); });
  v.addEventListener('loadedmetadata', () => { seek.max = String(v.duration || 0); v.playbackRate = Number(rate.value) || 1; fit(); render(); });
  v.addEventListener('play', () => { $('#play').textContent = '⏸'; $('#play').setAttribute('aria-label', '暫停'); });
  v.addEventListener('pause', () => { $('#play').textContent = '▶'; $('#play').setAttribute('aria-label', '播放'); });
  v.addEventListener('error', () => { if (items[at]) $('#info').innerHTML = `<span class="warn">影片讀不到（檔案被搬走，或外接硬碟沒接上）</span>`; });
  for (const ev of ['timeupdate', 'seeked', 'seeking']) v.addEventListener(ev, render);
  // 字幕跟著畫面的每一格換（timeupdate 一秒只有四次，會慢半拍）
  if ('requestVideoFrameCallback' in v) { const tick = () => { render(); v.requestVideoFrameCallback(tick); }; v.requestVideoFrameCallback(tick); }
  new ResizeObserver(fit).observe(view);
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.tagName === 'SELECT' || !items.length) return;
    const k = e.key;
    if (k === ' ') toggle();
    else if (k === 'ArrowLeft') jump(-5);
    else if (k === 'ArrowRight') jump(5);
    else if (k === 'c' || k === 'C') { if (!subs.disabled) { wantSubs = !subs.checked; setSubs(wantSubs); } }
    else if (k === 'f' || k === 'F') full();
    else if (k === '[') show(Math.max(0, at - 1));
    else if (k === ']') show(Math.min(items.length - 1, at + 1));
    else return;
    e.preventDefault();
  });
  // 切回這個分頁時重新掃一次：剛輸出好的那一集會出現在清單裡（正在看的那一集不動）
  window.addEventListener('focus', async () => {
    try {
      const d = await load(), cur = items[at]?.name;
      if (JSON.stringify(d.items.map((it) => it.name)) === JSON.stringify(items.map((it) => it.name))) return;
      fill(d.items, d.here);
      at = items.findIndex((it) => it.name === cur);
      if (at >= 0) { pick.value = cur; $('#count').textContent = `${at + 1}／${items.length}`; } else if (items.length) show(0);
    } catch { /* 服務關了：留著現在的畫面 */ }
  });

  load().then((d) => {
    fill(d.items, d.here);
    if (!items.length) return;
    const want = new URLSearchParams(location.search).get('p');
    const i = items.findIndex((it) => it.name === want), h = items.findIndex((it) => it.name === d.here);
    show(i >= 0 ? i : h >= 0 ? h : 0);
  }).catch(() => { $('#info').innerHTML = '<span class="warn">讀不到清單：剪輯台的服務可能關了</span>'; });
}
