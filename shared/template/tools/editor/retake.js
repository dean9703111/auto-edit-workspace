// 093 補錄台：聲音檢查找到的地方一處一處處理。資料在後端（/api/retake），這裡只管畫面、播放、錄音。
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const r1 = (x) => Math.round(x * 10) / 10;
const KIND = { content: '內容不同', pron: '發音', manual: '自己選的' };
const ACT = { retake: '補錄', text: '字幕改成錄音講的', cut: '剪掉多講的', ok: '沒問題' };

const S = {
  data: null, cur: null, fState: 'todo', fKind: 'all', choice: null, texts: null, cut: null,
  mic: JSON.parse(localStorage.getItem('retake.mic') || 'null'), opts: JSON.parse(localStorage.getItem('retake.opts') || '{"preroll":true,"autostop":true}'),
  rec: null, busy: false, msg: '', msgErr: false, sel: null, editSay: false, mics: [],
};
const saveOpts = () => localStorage.setItem('retake.opts', JSON.stringify(S.opts));

// ---------- 資料 ----------
async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return j;
}
function setState(state, txt) { const el = $('#saveState'); el.dataset.state = state; el.querySelector('.txt').textContent = txt; }
async function load(keep = true) {
  const d = await api('/api/retake');
  S.data = d;
  $('#projName').textContent = d.project;
  if (!d.ready || (!d.items.length)) {
    $('#grid').hidden = true; $('#empty').hidden = false;
    $('#empty').innerHTML = esc(d.ready ? (d.hint || '聲音檢查沒有找到要處理的地方。') : d.message).replace(/\n/g, '<br>');
    setState('saved', '沒有要處理的');
    renderTop();
    return;
  }
  $('#grid').hidden = false; $('#empty').hidden = true;
  const want = keep && S.cur ? S.cur : (location.hash.slice(1) || localStorage.getItem(`retake.cur.${d.project}`));
  const list = visible();
  S.cur = d.items.some((x) => x.id === want) ? want : (list[0]?.id ?? d.items[0].id);
  setState('saved', '已自動存');
  renderAll();
  watchChecks();
}
const item = () => S.data?.items.find((x) => x.id === S.cur) ?? null;
const picAt = () => S.data?.pictureAt || 0;   // 畫面放的是完成影片、前面有片頭封面：差封面那幾秒（126）
const stateOf = (x) => x.state.status;
function visible() {
  const d = S.data; if (!d) return [];
  return d.items.filter((x) => (S.fState === 'all' || (S.fState === 'mark' ? !!x.state.mark : S.fState === 'todo' ? ['todo', 'pending'].includes(stateOf(x)) : ['applied', 'done'].includes(stateOf(x)))) && (S.fKind === 'all' || x.kind === S.fKind));
}

// ---------- 畫面 ----------
function renderAll() { renderTop(); renderFilters(); renderList(); renderMain(); renderRec(); }
function renderTop() {
  const s = S.data?.summary || { total: 0, todo: 0, pending: 0, applied: 0, done: 0 };
  const done = s.applied + s.done, w = (n) => (s.total ? `${(n / s.total) * 100}%` : '0');
  $('#prog').innerHTML = s.total ? `<span class="bar"><i style="width:${w(done)};background:var(--good)"></i><i style="width:${w(s.pending)};background:var(--accent)"></i></span>處理好 ${done}／${s.total}${s.pending ? `，待套用 ${s.pending}` : ''}` : '';
  const ab = $('#applyBtn');
  const job = S.data?.job;
  ab.disabled = !s.pending || !!job?.running;
  ab.textContent = job?.running ? '套用中…' : s.pending ? `套用 ${s.pending} 處` : '套用';
  const ub = $('#undoBtn'); if (ub) { ub.hidden = !S.data?.canUndo; ub.disabled = !!job?.running; }
  renderJob(job);
  const eb = $('#exportBtn'); if (eb) { eb.textContent = s.marked ? `匯出標記 txt（${s.marked}）` : '匯出標記 txt'; eb.disabled = !s.marked; }
}
function renderJob(job) {
  const el = $('#job'); if (!el) return;
  if (!job) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `rt-job${job.ok === false ? ' err' : !job.running ? ' done' : ''}`;
  if (job.running) {
    const pct = Number.isFinite(job.pct) ? job.pct : null;
    el.innerHTML = `<span class="spin" aria-hidden="true"></span><b>${esc(job.step || '套用中')}${pct != null ? ` ${pct}%` : '…'}</b><span class="bar ${pct == null ? 'ind' : ''}"><i style="width:${pct ?? 0}%"></i></span><span class="rt-hint">${job.step?.startsWith('重做初剪') ? '新錄音接進初剪、後面整段跟著移；長片要幾分鐘，可以先錄別處' : job.step?.startsWith('更新預覽（底片') ? '有新錄音接進初剪：底片和人物去背要重新處理，可以先錄別處。跑完之前，完成影片預覽的字幕會和聲音差一點（底片先換、字幕後換），跑完就對上' : ''}</span>`;
  } else el.innerHTML = `<b>${job.ok === false ? '✖' : '✓'}</b><span>${esc(job.message || '')}</span><span style="flex:1"></span><button class="small ghost" id="jobClose">知道了</button>`;
}
function renderFilters() {
  const d = S.data, n = (f) => d.items.filter(f).length;
  const st = [['todo', '待處理', n((x) => ['todo', 'pending'].includes(stateOf(x)))], ['done', '已處理', n((x) => ['applied', 'done'].includes(stateOf(x)))], ['mark', '🔖 標記', n((x) => !!x.state.mark)], ['all', '全部', d.items.length]];
  $('#fState').innerHTML = st.map(([k, l, c]) => `<button class="chip" data-f="${k}" aria-pressed="${S.fState === k}">${l} ${c}</button>`).join('');
  const kinds = [['all', '全部種類', d.items.length], ...Object.entries(KIND).map(([k, l]) => [k, l, n((x) => x.kind === k)]).filter(([, , c]) => c)];
  $('#fKind').innerHTML = kinds.map(([k, l, c]) => `<button class="chip" data-k="${k}" aria-pressed="${S.fKind === k}">${l} ${c}</button>`).join('');
}
function hintOf(x) {
  const s = x.state;
  if (s.status === 'applied') return ['已套用：' + (ACT[s.action] || ''), 'var(--good-kw)'];
  if (s.status === 'done') return [s.action === 'text' ? '字幕已改成錄音講的' : '沒問題', 'var(--mute)'];
  if (s.status === 'pending') return [`${ACT[s.action]}${s.action === 'retake' && s.use ? `（Take ${s.use}）` : ''}，待套用`, 'var(--accent-text)'];
  if (s.takes?.length) return [`錄了 ${s.takes.length} 次，還沒選`, 'var(--accent-text)'];
  return [`建議：${ACT[x.suggest] || '補錄'}`, 'var(--mute)'];
}
function renderList() {
  const list = visible();
  $('#items').innerHTML = list.map((x) => {
    const st = stateOf(x), [h, c] = hintOf(x);
    const dot = st === 'applied' ? '✓' : st === 'done' ? '–' : st === 'pending' ? '●' : '';
    return `<li><button class="rt-item ${st === 'done' || st === 'applied' ? 'done' : ''}" data-id="${esc(x.id)}" aria-current="${x.id === S.cur}">
      <span class="rt-dot ${st}">${dot}</span>
      <span style="display:grid;gap:3px;min-width:0;flex:1">
        <span class="rt-meta"><span class="t">${clock(x.from)}</span><span>#${x.cues[0]}${x.cues[1] !== x.cues[0] ? `–${x.cues[1]}` : ''}</span><span style="flex:1"></span>${x.state.mark ? '<span class="tag mark">🔖 標記</span>' : ''}${x.camera ? '<span class="tag cam">真人</span>' : ''}<span class="tag ${x.kind}">${KIND[x.kind] || ''}</span></span>
        <span class="rt-line">${esc((x.textNow || x.text).join('／'))}</span>
        <span class="rt-hint" style="color:${c}">${esc(h)}</span>
      </span></button></li>`;
  }).join('') || '<li class="rt-hint" style="padding:12px">這個篩選沒有東西</li>';
  $('#items [aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
}
function diffHtml(segs) { return segs.map((g) => (g.t === '=' ? esc(g.s) : g.t === '+' ? `<span class="d-add">${esc(g.s)}</span>` : `<span class="d-del">${esc(g.s)}</span>`)).join(''); }
function renderMain() {
  const x = item(), d = S.data;
  if (!x) { $('#main').innerHTML = ''; return; }
  localStorage.setItem(`retake.cur.${d.project}`, x.id);
  if (location.hash.slice(1) !== x.id) history.replaceState(null, '', `#${x.id}`);
  const list = visible(), i = list.findIndex((y) => y.id === x.id);
  const s = x.state, ch = S.choice ?? s.action ?? null;
  const texts = x.textNow || x.text;
  const heardParts = String(x.heard || '').split('／');
  const choices = [
    ['retake', 'R', '補錄', x.camera ? '畫面看得到你在講話，換聲音會對不上嘴型' : '照字幕重念，換掉原本的聲音', false],
    ['text', 'E', '字幕改成錄音講的', '不動聲音，只改字幕', false],
    ['cut', 'X', '剪掉多講的', x.cut ? (x.cut.risky ? `小心：${x.cut.reason}（${r1(x.cut.len)} 秒）` : `剪掉 ${r1(x.cut.len)} 秒錄音多講的`) : '這一處沒有整段多講的', !x.cut],
    ['ok', 'S', '沒問題', '辨識聽錯或你覺得可以，之後不再列', false],
  ];
  const portrait = (S.vw && S.vh && S.vh > S.vw);
  $('#main').innerHTML = `
    <div class="rt-head"><span class="n">第 ${i + 1}／${list.length} 處</span><h1>#${x.cues[0]}${x.cues[1] !== x.cues[0] ? `–#${x.cues[1]}` : ''}　${clock(x.from)}</h1>
      <span class="tag ${x.kind}">${KIND[x.kind] || ''}</span>${x.camera ? '<span class="tag cam">真人入鏡</span>' : ''}${s.status === 'applied' ? `<span class="tag" style="background:var(--good);color:#06210F">已套用</span> ${s.applied?.baked ? '' : '<button class="small" id="revertBtn">還原</button>'}${s.action === 'retake' ? (s.redo ? '<span class="rt-hint">重錄：套用時換掉原本那一次</span>' : '<span class="rt-hint">要重錄：直接再錄一次，選用新的那一次，套用時換掉</span>') : ''}` : ''}<span style="flex:1"></span><span class="rt-tools" role="group" aria-label="這一處"><button class="small markBtn" id="markBtn" aria-pressed="${!!s.mark}" title="標記講錯：先不錄，之後匯出 txt 交給別人或 AI 重錄（M）">🔖 ${s.mark ? '已標記' : '標記'}</button></span></div>
    ${replacesHint(x)}
    ${s.mark ? `<div class="rt-mark"><span>🔖 已標記</span><input type="text" id="markNote" maxlength="200" placeholder="備註（選填）：例如「專案」要唸清楚、整句換說法" value="${esc(s.mark.note)}"></div>` : ''}
    <div class="rt-stage">
      <div class="rt-video ${portrait ? 'portrait' : ''}" id="vbox"><video id="vid" muted playsinline preload="auto" src="${esc(d.video)}"></video>${d.picture === '完成影片' ? '' : `<div class="cap"><span id="capText">${esc(texts[0])}</span></div>`}<span class="badge" id="vbadge" hidden></span></div>
      <div class="rt-side">
        <button id="playOrig">聽原本 <span class="kbd">O</span></button>
        <button id="playCtx" class="ghost">連前後 3 秒一起聽 <span class="kbd">Shift O</span></button>
        <button id="stopPlay" class="ghost" hidden>停止播放 <span class="kbd">空白</span></button>
        <div class="rt-hint" style="line-height:1.6">先聽一次再決定：辨識也可能聽錯，覺得沒問題就選「沒問題」。</div>
      </div>
    </div>
    <div class="rt-subs" aria-label="字幕">
      <div class="rt-hint">字幕：直接改，Enter 或點別處就存（和剪輯台改字一樣，跟著字的字卡、動畫會一起走；不用按套用）</div>
      ${x.prev ? subRow(x.prev, '上一句', 'ctx', null, rangeBtn('joinPrev', x)) : ''}
      ${texts.map((t, i) => subRow({ n: x.ns?.[i], text: t }, i === 0 ? '這一處' : '', 'main', heardParts[i] && heardParts[i] !== t ? i : null, rangeBtn(i === 0 ? 'dropFirst' : i === texts.length - 1 ? 'dropLast' : '', x))).join('')}
      ${x.next ? subRow(x.next, '下一句', 'ctx', null, rangeBtn('joinNext', x)) : ''}
    </div>
    <div class="rt-diff">
      <span class="lab">錄音聽到的</span><span>${x.diff?.length ? x.diff.map(diffHtml).join('／') : esc(x.heard || '')}</span>
      ${x.beforeExtra ? `<span class="lab">前面還講了</span><span class="bad">「${esc(x.beforeExtra)}」（沒有字幕；前後聽會聽到這段）→ 按「＋連上一句一起錄」，這段會一起換掉、後面自動往前移</span>` : ''}
      ${x.afterExtra ? `<span class="lab">後面還講了</span><span class="bad">「${esc(x.afterExtra)}」（沒有字幕）→ 按「＋連下一句一起錄」，這段會一起換掉</span>` : ''}
      <span class="why">${esc(x.why || '')}${x.kind === 'content' ? '（綠底＝錄音多講的，紅色刪除線＝字幕有、錄音沒講）' : ''}</span>
    </div>
    <div style="display:grid;gap:6px"><div class="rt-hint">這一處怎麼處理</div>
      <div class="rt-choices" role="radiogroup" aria-label="處理方式">${choices.map(([k, key, t, note, off]) => `<button class="rt-choice" role="radio" data-c="${k}" aria-checked="${ch === k}" ${off || s.status === 'applied' ? 'disabled' : ''}><b>${t}<span class="kbd">${key}</span></b><small>${esc(note)}</small></button>`).join('')}</div>
    </div>
    <div id="panel"></div>
    <div class="rt-msg ${S.msgErr ? 'err' : ''}" id="msg" role="status" aria-live="polite">${esc(S.msg)}</div>`;
  const v = $('#vid');
  v.addEventListener('loadedmetadata', () => { S.vw = v.videoWidth; S.vh = v.videoHeight; v.currentTime = x.from + 0.05 + picAt(); if (v.videoHeight > v.videoWidth) $('#vbox').classList.add('portrait'); }, { once: true });
  renderPanel(x, ch, heardParts);
}
const lenOf = (s) => { let n = 0; for (const ch of String(s)) n += ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) <= 0x7e ? 0.5 : 1; return Math.ceil(n); };
function subRow(c, label, cls, fillIdx = null, act = '') {
  if (c?.n == null) return '';
  const max = S.data?.capMax || 18, len = lenOf(c.text);
  return `<div class="sub-row ${cls}"><span class="sn">${label ? `${label}<br>` : ''}#${c.n}</span><input type="text" data-sub="${c.n}" data-orig="${esc(c.text)}" value="${esc(c.text)}" aria-label="第 ${c.n} 句字幕"><span class="cnt ${len > max ? 'over' : ''}" data-cnt="${c.n}">${len}／${max} 字</span>${fillIdx != null ? `<button class="small ghost" data-fill="${fillIdx}" data-n="${c.n}" title="換成辨識聽到的字（錯字請再改）">照錄音填入</button>` : '<span></span>'}${act || '<span></span>'}</div>`;
}
// 這一處包住了已經套用的補錄（連上下句一起重錄）：還沒套用＝舊的照常播、套用時換掉；套用了＝已經換掉（還原這一處會放回待套用）
function replacesHint(x) {
  const r = x.replaces || [];
  if (!r.length) return '';
  const lab = (y) => `#${y.ns[0]}${y.ns.length > 1 ? `–#${y.ns[y.ns.length - 1]}` : ''}`;
  const wait = r.filter((y) => !y.done), done = r.filter((y) => y.done);
  return `<div class="rt-hint" role="note">${wait.length ? `${wait.map(lab).join('、')} 之前套用過補錄：現在照舊播，這一處錄好、套用時才換掉。` : ''}${done.length ? `已經換掉之前套用的 ${done.map(lab).join('、')}（按「還原」會放回待套用）。` : ''}</div>`;
}
// 字幕列右邊的範圍按鈕：上一句、下一句「＋ 一起錄」；這一處兩句以上時頭尾那句「－ 不一起錄」（只能從兩端拿，中間不會空一句）
//   套用過的也能「＋ 一起錄」（連上下句重錄：舊的照常播，新的錄好、套用時才換掉）；套用過的不能「－ 不一起錄」（舊的錄音包含那一句，拿不掉）
function rangeBtn(kind, x) {
  if (!kind) return '';
  const ns = x.ns || [], done = !!x.state.applied;
  if (kind === 'joinPrev' || kind === 'joinNext') return `<button class="small ghost rt-range add" id="${kind}" title="${done ? `連這一句一起重錄（已經套用的先照舊播，新的錄好、套用時才換掉）` : `這一句也一起錄（範圍往${kind === 'joinPrev' ? '上' : '下'}多一句）`}">＋ 一起錄</button>`;
  if (done || ns.length < 2) return '';
  return `<button class="small ghost rt-range drop" id="${kind}" title="這一句不要一起錄（從範圍${kind === 'dropFirst' ? '最上面' : '最下面'}拿掉）">－ 不一起錄</button>`;
}
async function saveSub(input) {
  const n = Number(input.dataset.sub), text = input.value.trim();
  if (!text || text === input.dataset.orig) { if (!text) input.value = input.dataset.orig; return; }
  try {
    setState('saving', '存檔中…');
    const j = await api('/api/retake/subtitle', { n, text });
    input.dataset.orig = j.text;
    input.closest('.sub-row')?.classList.add('saved');
    setState('saved', '已自動存');
    say(`第 ${n} 句字幕存好了${j.anchors ? `（${j.anchors} 個字卡、動畫跟著調整）` : ''}。完成影片預覽要更新後才會換`);
    const cur = document.activeElement?.dataset?.sub;
    await load();
    if (cur) document.querySelector(`[data-sub="${cur}"]`)?.focus();
  } catch (e) { setState('error', '沒存成'); say(`字幕沒存成：${e.message}`, true); input.value = input.dataset.orig; }
}
function renderPanel(x, ch, heardParts) {
  const p = $('#panel'), s = x.state, texts = x.textNow || x.text;
  if (ch === 'text') {
    const cur = s.texts || texts.map((t, i) => (heardParts[i] && heardParts[i].length ? heardParts[i] : t));
    p.innerHTML = `<div class="rt-panel"><div class="rt-hint">改成錄音講的（已經照辨識結果先填好，錯字請改；只改這幾句字幕，不動聲音）</div>
      ${texts.map((t, i) => `<label>#${x.ns?.[i] ?? ''}（原本：${esc(t)}）<input type="text" data-ti="${i}" value="${esc(cur[i] ?? t)}"></label>`).join('')}
      <div class="row"><button class="primary" id="saveText">改好字幕，下一處 <span class="kbd">Enter</span></button>${s.action === 'text' && s.status === 'done' ? '<span class="ok">✓ 字幕已經改好了</span>' : s.status === 'pending' && s.action === 'text' ? '<span class="ok">✓ 已記下（待套用）</span>' : ''}</div></div>`;
  } else if (ch === 'cut') {
    const c = S.cut || s.cut || x.cut;
    p.innerHTML = `<div class="rt-panel"><div class="rt-hint">剪掉錄音多講的那一段（rough.mp4 的秒數；可以微調，先聽剪掉後的樣子）</div>
      <div class="row">從 <input type="number" step="0.05" id="cutA" value="${c.from}"> 到 <input type="number" step="0.05" id="cutB" value="${c.to}"> 秒（${r1(c.to - c.from)} 秒）
      <button id="playCut">聽剪掉後</button><button id="playCutPart" class="ghost">只聽要剪的</button></div>
      ${x.cut?.risky ? `<div class="bad">⚠ ${esc(x.cut.reason)}：剪了可能接不順，聽過再決定</div>` : ''}
      <div class="row"><button class="primary" id="saveCut">記下來，下一處 <span class="kbd">Enter</span></button>${s.status === 'pending' && s.action === 'cut' ? '<span class="ok">✓ 已記下（待套用）</span>' : ''}</div></div>`;
  } else if (ch === 'ok') {
    p.innerHTML = `<div class="rt-panel"><div class="row">${s.status === 'done' ? '<span class="ok">✓ 標成沒問題了</span><button class="small" id="undoOk">改回還沒處理</button>' : '<button class="primary" id="saveOk">沒問題，下一處 <span class="kbd">Enter</span></button>'}</div></div>`;
  } else if (ch === 'retake') {
    p.innerHTML = `<div class="rt-panel"><div class="rt-hint">右邊錄音：照著念、錄好聽一次，選一次「用這次」。${x.camera ? '<br><span class="bad">⚠ 這幾句是真人入鏡：換聲音會對不上嘴型。</span>' : ''}</div></div>`;
  } else p.innerHTML = '';
}

// ---------- 右邊：錄音 ----------
// 一句字幕一行（照字幕原本的斷行，比較好念）；比對錄音時會去掉空白換行，存回去不受影響
function sayText(x) { return (x.state.say ?? (x.textNow || x.text).join('\n')); }
// 錄完送出後的處理動畫：一步一步亮（後端一次做完，這裡照平常要的時間往下走，最後一步等到好）
const BUSY_STEPS = ['送出錄音', '去掉頭尾空白', '加速成這集的語速', '音量對齊前後'];
function busyHtml() {
  const k = Math.min(BUSY_STEPS.length - 1, Math.floor((performance.now() - (S.busyAt || 0)) / 900));
  return `<div class="rt-busy" id="busyBox"><div class="h"><span class="spin" aria-hidden="true"></span>處理這次錄音…</div><ol>${BUSY_STEPS.map((t, i) => `<li class="${i < k ? 'ok' : i === k ? 'now' : ''}">${i < k ? '✓ ' : ''}${t}</li>`).join('')}</ol></div>`;
}
setInterval(() => { const b = document.getElementById('busyBox'); if (b && S.busy) b.outerHTML = busyHtml(); }, 300);
// 接了兩支以上的麥克風：名字那一格是下拉選單，直接換（聲道、保留原音在旁邊的「設定」）
function micPickHtml() {
  if (S.mics.filter((d) => d.deviceId !== 'default').length < 2) return `<span style="font-size:14px">${esc(S.mic?.label || '系統預設麥克風')}</span>`;
  const cur = S.mic?.deviceId ?? 'default';
  return `<select id="micSel" aria-label="麥克風" style="font-size:14px;min-width:0;max-width:60%" ${S.rec || starting ? 'disabled' : ''}>${S.mics.some((d) => d.deviceId === cur) ? '' : '<option value="" selected>系統預設麥克風</option>'}${S.mics.map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === cur ? 'selected' : ''}>${esc(d.label || `麥克風 ${i + 1}`)}</option>`).join('')}</select>`;
}
function renderRec() {
  const x = item(), el = $('#rec');
  if (!x) { el.innerHTML = ''; return; }
  const s = x.state, ch = S.choice ?? s.action;
  const on = ch === 'retake' && (s.status !== 'applied' || s.action === 'retake') && !S.noMic;   // 套用過的補錄也能再錄（套用時換掉）
  const speed = S.data.speed || 1, target = (x.to - x.from) * speed;
  let say = esc(sayText(x));
  for (const w of x.words || []) say = say.split(esc(w.sub)).join(`<mark>${esc(w.sub)}</mark>`);
  const selN = S.sel ?? s.use ?? s.takes.at(-1)?.n ?? null;
  el.classList.toggle('off', !on);
  el.innerHTML = `
    ${!on ? `<div class="rt-off-msg">${S.noMic ? esc(S.noMic) : s.status === 'applied' ? '這一處已經套用了。要改成別的處理先按左邊的「還原」。' : '選「補錄」（或按 R）才會開始錄音。'}</div>` : ''}
    <div class="rt-mic"><span>🎙</span>${micPickHtml()}<span class="meter"><i id="liveMeter"></i></span><button id="micBtn" class="small ghost" title="試音量、選聲道（輸入 1／2）、保留原音">設定</button></div>
    <div class="rt-prompt">
      <div class="sub"><span>照著念</span><a href="#" id="editSay">${S.editSay ? '完成' : '改字'}</a></div>
      ${S.editSay ? `<textarea id="sayBox" rows="${Math.max(3, sayText(x).split('\n').length)}">${esc(sayText(x))}</textarea>` : `<p class="say">${say}</p>`}
      <div class="sub"><span>${x.words?.length ? `黃底＝聲音檢查標出來的詞：${x.words.map((w) => `「${w.sub}」像「${w.heard}」`).join('、')}` : ''}</span></div>
    </div>
    <div style="display:grid;gap:8px">
      <div class="rt-timer"><span class="big" id="recTime">0:00.0</span><span class="tg">目標約 ${r1(target)} 秒（錄完自動變速剛好放進原本的長度；要超過 1.5 倍才會提醒）</span></div>
      <div class="rt-track"><i id="recBar" style="width:0"></i></div>
      <canvas class="wave" id="wave" width="600" height="52"></canvas>
    </div>
    <button id="recBtn" class="${S.rec ? 'rec' : ''}">${S.rec ? '■ 停止 <span class="kbd">空白</span>' : s.takes.length ? '● 再錄一次 <span class="kbd">R</span>' : '● 開始錄 <span class="kbd">R</span>'}</button>
    ${S.rec ? '<button id="recCancel" class="ghost">放棄這次 <span class="kbd">Esc</span></button>' : ''}
    ${S.busy ? busyHtml() : ''}
    <ol class="rt-takes">${[...s.takes].reverse().map((t) => `
      <li class="rt-take ${t.n === selN ? 'on' : ''}" data-n="${t.n}">
        <div class="h"><input type="radio" name="take" ${t.n === selN ? 'checked' : ''} aria-label="Take ${t.n}"><b>Take ${t.n}</b><small>${r1(t.rawDur)} 秒 → ${r1(t.len)} 秒</small>${s.use === t.n && ['pending', 'applied'].includes(s.status) ? '<small class="ok">用這次</small>' : ''}<span style="flex:1"></span>
          <button class="small ghost" data-play="${t.n}" title="只聽新錄">▶</button><button class="small ghost" data-del="${t.n}" title="刪掉" ${s.status === 'applied' && s.use === t.n ? 'disabled' : ''}>🗑</button></div>
        ${t.need && !(s.applied && t.n === s.applied.take) ? `<div class="row" style="display:flex;gap:6px;flex-wrap:wrap;padding-left:26px" role="group" aria-label="長度"><button class="small ${t.mode === 'fit' ? 'primary' : 'ghost'}" data-mode="fit" data-n="${t.n}" title="變速剛好放進原本的長度，後面不用移">塞進原本長度（${t.need >= 1 ? '加速' : '放慢'} ${Math.round(Math.min(1.5, Math.max(0.9, t.need)) * 100) / 100} 倍）</button><button class="small ${t.mode === 'natural' ? 'primary' : 'ghost'}" data-mode="natural" data-n="${t.n}" title="照正常語速，那一句的畫面照比例變速成新錄音的長度，後面的聲音、字幕、字卡跟著移（初剪不動，套用一樣幾秒）">正常語速（後面${t.natural - t.target >= 0 ? '往後' : '往前'} ${Math.abs(Math.round((t.natural - t.target) * 10) / 10)} 秒）</button></div>` : ''}
        <ul>${t.checks.map((c) => `<li class="${c.pending ? 'unk pending' : c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'unk'}">${c.pending ? '⏳' : c.ok === true ? '✓' : c.ok === false ? '⚠' : '?'} ${esc(c.text)}</li>`).join('')}</ul>
      </li>`).join('')}</ol>
    ${s.takes.length ? `<div style="display:grid;gap:8px">
      <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button id="playTakeCtx">放進前後聽</button><button id="playTakeOnly" class="ghost">只聽新錄</button><span class="rt-hint">播放中按 <span class="kbd">A</span> 原本／新錄來回切</span></div>
      <button class="primary" id="useTake" ${selN == null || (s.status === 'applied' && s.applied && selN === s.applied.take) ? 'disabled' : ''}>用 Take ${selN ?? ''}${s.applied && selN !== s.applied.take ? '（換掉已套用的）' : ''}，下一處 <span class="kbd">Enter</span></button></div>` : ''}
    <div class="rt-opts">
      <label><input type="checkbox" id="optPre" ${S.opts.preroll ? 'checked' : ''}> 開始前先播上一句（要戴耳機）</label>
      <label><input type="checkbox" id="optAuto" ${S.opts.autostop ? 'checked' : ''}> 講完停 1.5 秒自動停止</label>
    </div>`;
  if (S.rec) drawWave();
}

// ---------- 播放 ----------
let AC = null;
const ac = () => (AC ??= new AudioContext());
const clipCache = new Map();
async function clipBuf(from, to) {
  const a = Math.max(0, Math.round(from * 1000) / 1000), b = Math.round(to * 1000) / 1000;
  const k = `${a}-${b}`;
  if (!clipCache.has(k)) clipCache.set(k, fetch(`/retake/clip?from=${a}&to=${b}`).then((r) => { if (!r.ok) throw new Error('抽不出聲音'); return r.arrayBuffer(); }).then((ab) => ac().decodeAudioData(ab)));
  return clipCache.get(k);
}
const takeCache = new Map();
async function takeBuf(id, t) {
  const k = `${id}/${t.file}/${t.at}`;
  if (!takeCache.has(k)) takeCache.set(k, fetch(`/retake/take/${id}/${t.file}`).then((r) => r.arrayBuffer()).then((ab) => ac().decodeAudioData(ab)));
  return takeCache.get(k);
}
let playing = null;   // { nodes, t0, segs, mode, video }
function stopPlay() {
  if (playing) { for (const n of playing.nodes) try { n.stop(); } catch { /* 已停 */ } playing = null; }
  const v = $('#vid'); if (v) v.pause();
  $('#stopPlay') && ($('#stopPlay').hidden = true);
  const b = $('#vbadge'); if (b) b.hidden = true;
}
// segs：[{ buf, at（影片秒數，畫面跟著跳）, label }]：一段接一段播
async function playSegs(segs, { offset = 0, mode = null } = {}) {
  stopPlay();
  const ctx = ac(); await ctx.resume();
  const bufs = await Promise.all(segs.map((s) => s.buf));
  const nodes = [];
  let t = ctx.currentTime + 0.05, acc = 0;
  const plan = [];
  bufs.forEach((b, i) => {
    const seg = segs[i], s0 = seg.from ?? 0, s1 = Math.min(b.duration, seg.to ?? b.duration), len = Math.max(0, s1 - s0);
    const skip = Math.max(0, Math.min(len, offset - acc));
    acc += len;
    if (skip >= len) return;
    // 淡入淡出：不會「啪」一聲切掉（前導播放結尾淡出比較長）
    const n = ctx.createBufferSource(), g = ctx.createGain(), dur = len - skip, fin = Math.min(seg.fadeIn ?? 0.015, dur / 3), fout = Math.min(seg.fadeOut ?? 0.015, dur / 3);
    n.buffer = b; n.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + fin);
    g.gain.setValueAtTime(1, t + dur - fout); g.gain.linearRampToValueAtTime(0, t + dur);
    n.start(t, s0 + skip, dur);
    nodes.push(n); plan.push({ t, seg, skip: s0 + skip, dur }); t += dur;
  });
  playing = { nodes, t0: ctx.currentTime + 0.05 - offset, segs, mode, total: acc };
  const v = $('#vid'), badge = $('#vbadge');
  $('#stopPlay') && ($('#stopPlay').hidden = false);
  for (const p of plan) {
    setTimeout(() => {
      if (!playing || !playing.nodes.length) return;
      if (v && p.seg.at != null) { v.currentTime = p.seg.at + p.skip + picAt(); v.play().catch(() => {}); }
      if (badge) { badge.hidden = !p.seg.label; badge.textContent = p.seg.label || ''; badge.classList.toggle('new', !!p.seg.isNew); }
      if (p.seg.cap != null && $('#capText')) $('#capText').textContent = p.seg.cap;
    }, Math.max(0, (p.t - ctx.currentTime) * 1000));
  }
  const endMs = (t - ctx.currentTime) * 1000;
  const me = playing;
  setTimeout(() => { if (playing === me) stopPlay(); }, endMs + 60);
}
const curOffset = () => (playing ? ac().currentTime - playing.t0 : 0);
// 前導播放的範圍：從上一句開頭（最多往前 4 秒）到這一句開頭附近最安靜的地方
async function prerollRange(x) {
  const a = Math.max(0, x.prev ? Math.max(x.prev.start, x.from - 4) : x.from - 2.5), b = x.from + 0.4;
  if (b - a < 0.3) return null;
  const buf = await clipBuf(a, b);
  const d = buf.getChannelData(0), sr = buf.sampleRate, win = Math.round(0.04 * sr);
  const energy = (s) => { let e = 0; for (let i = s; i < s + win && i < d.length; i++) e += d[i] * d[i]; return e; };
  let best = null;
  for (let t = Math.max(0.3, x.from - 0.6 - a); t <= b - a - 0.05; t += 0.02) { const v = energy(Math.round(t * sr)); if (!best || v < best.v * 0.98) best = { t, v }; }
  return { buf, at: a, from: 0, to: best ? best.t + 0.02 : x.from - a };
}
function playOrig(ctx3 = false) {
  const x = item(); if (!x) return;
  const a = ctx3 ? Math.max(0, x.from - 3) : x.from, b = ctx3 ? x.to + 3 : x.to;
  playSegs([{ buf: clipBuf(a, b), at: a, label: ctx3 ? '原本（連前後 3 秒）' : '原本' }], { mode: 'orig' });
}
function selTake(x) { const s = x.state; const n = S.sel ?? s.use ?? s.takes.at(-1)?.n; return s.takes.find((t) => t.n === n) || null; }
function playTake(ctxAround = true, offset = 0) {
  const x = item(), t = x && selTake(x); if (!t) return;
  // 套用後就是這樣接：原本講話那一段（srcA–srcB）換成新錄音，前後照舊、後面跟著移
  const a = t.srcA ?? t.from, b = t.srcB ?? (t.from + Math.max(t.len, t.target));
  const segs = ctxAround
    ? [{ buf: clipBuf(Math.max(0, a - 2), a), at: Math.max(0, a - 2), label: '前 2 秒（原本）' }, { buf: takeBuf(x.id, t), at: a, label: `新錄 Take ${t.n}`, isNew: true }, { buf: clipBuf(b, b + 2), at: b, label: '後 2 秒（原本，套用後跟著移）' }]
    : [{ buf: takeBuf(x.id, t), at: a, label: `新錄 Take ${t.n}`, isNew: true }];
  playSegs(segs, { mode: ctxAround ? 'newctx' : 'new', offset });
}
// A：原本／新錄來回切，位置不變
function toggleAB() {
  if (!playing) return;
  const x = item(), t = x && selTake(x); if (!t) return;
  const off = curOffset();
  if (playing.mode === 'orig' || playing.mode === 'origctx') {
    const base = playing.mode === 'origctx' ? Math.max(0, t.from - 2) : t.from;
    const rel = off - (t.from - base);
    playTake(playing.mode === 'origctx', playing.mode === 'origctx' ? off : Math.max(0, rel));
  } else {
    const ctxMode = playing.mode === 'newctx';
    const a = ctxMode ? Math.max(0, t.from - 2) : t.from, b = ctxMode ? t.to + 2 : t.to;
    playSegs([{ buf: clipBuf(a, b), at: a, label: '原本' }], { mode: ctxMode ? 'origctx' : 'orig', offset: off });
  }
}
function playCut(only = false) {
  const x = item(); const a = Number($('#cutA').value), b = Number($('#cutB').value);
  if (!(b > a)) return say('剪的範圍不對', true);
  if (only) return playSegs([{ buf: clipBuf(a, b), at: a, label: '要剪掉的' }]);
  playSegs([{ buf: clipBuf(Math.max(0, a - 3), a), at: Math.max(0, a - 3), label: '剪掉後' }, { buf: clipBuf(b, Math.max(b + 3, x.to)), at: b, label: '剪掉後' }]);
}

// ---------- 麥克風 ----------
const constraints = (deviceId, raw = S.mic?.raw !== false) => ({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw, channelCount: { ideal: 2 } } });
let live = null;   // { stream, analyser, raf }
const listMics = async () => (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'audioinput' && x.deviceId !== 'communications');
function pickMic(id) {
  const dv = S.mics.find((d) => d.deviceId === id);
  S.mic = dv ? { deviceId: dv.deviceId, label: dv.label || '麥克風', channel: 'mix', raw: S.mic?.raw !== false } : null;
  if (S.mic) localStorage.setItem('retake.mic', JSON.stringify(S.mic)); else localStorage.removeItem('retake.mic');
  openLive().then(() => renderRec());
}
async function openLive() {
  closeLive();
  if (!navigator.mediaDevices?.getUserMedia) { S.noMic = `這個網址不能用麥克風：瀏覽器只在本機網址開放麥克風。請在這台電腦用 http://localhost:${location.port}/retake 打開。`; return null; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints(S.mic?.deviceId));
    S.mics = await listMics();   // 拿到權限之後才有名稱
    const ctx = ac(), src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
    an.fftSize = 1024; src.connect(an);
    live = { stream, an, src };
    const buf = new Float32Array(an.fftSize);
    const tick = () => { if (!live) return; an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; const db = 10 * Math.log10(s / buf.length + 1e-12); const m = $('#liveMeter'); if (m) m.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`; live.raf = requestAnimationFrame(tick); };
    tick();
    S.noMic = null;
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (S.rec) { stopRec(true, '麥克風斷線了：已經停止，錄到的存成一次。插回去或換一支再錄'); } });
    return live;
  } catch (e) {
    if (S.mic?.deviceId && /NotFound|Overconstrained/i.test(e.name)) { say(`找不到上次用的麥克風「${S.mic.label}」，改用系統預設`, true); S.mic = null; localStorage.removeItem('retake.mic'); return openLive(); }
    S.noMic = e.name === 'NotAllowedError' ? '瀏覽器不讓這一頁用麥克風：網址列左邊的鎖頭 → 允許麥克風，再重新整理' : `開不了麥克風：${e.message}`;
    return null;
  }
}
function closeLive() { if (live) { cancelAnimationFrame(live.raf); live.stream.getTracks().forEach((t) => t.stop()); live = null; } }

// 選麥克風的對話框：每一支都開著看音量
let dlg = null;
async function openMicDialog() {
  const d = $('#micDlg');
  if (!navigator.mediaDevices?.getUserMedia) { S.noMic = `這個網址不能用麥克風：請在這台電腦用 http://localhost:${location.port}/retake 打開`; renderRec(); return; }
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); } catch (e) { say(`瀏覽器不讓這一頁用麥克風（${e.name}）：網址列左邊的鎖頭 → 允許麥克風`, true); return; }
  closeLive();
  dlg = { pick: S.mic?.deviceId ?? null, channel: S.mic?.channel ?? 'mix', streams: [], raf: 0 };
  $('#micRaw').checked = S.mic?.raw !== false;
  await fillMics();
  d.showModal();
}
async function fillMics() {
  for (const s of dlg.streams) s.stream.getTracks().forEach((t) => t.stop());
  dlg.streams = [];
  const devs = S.mics = await listMics();
  if (!dlg.pick || !devs.some((x) => x.deviceId === dlg.pick)) dlg.pick = devs.find((x) => x.deviceId === 'default')?.deviceId ?? devs[0]?.deviceId ?? null;
  const ctx = ac();
  for (const dv of devs) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints(dv.deviceId, $('#micRaw').checked));
      const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
      const set = stream.getAudioTracks()[0].getSettings();
      dlg.streams.push({ dv, stream, an, ch: set.channelCount || 1, rate: set.sampleRate || ctx.sampleRate });
    } catch { dlg.streams.push({ dv, stream: { getTracks: () => [] }, an: null, ch: 1, err: true }); }
  }
  const lastId = S.mic?.deviceId;
  $('#micList').innerHTML = dlg.streams.map((s, i) => `<li class="mic-row ${s.dv.deviceId === dlg.pick ? 'on' : ''}" data-i="${i}">
    <input type="radio" name="mic" ${s.dv.deviceId === dlg.pick ? 'checked' : ''} aria-label="${esc(s.dv.label)}">
    <span class="nm"><b>${esc(s.dv.label || `麥克風 ${i + 1}`)}</b><small>${s.err ? '開不了' : `${s.ch} 聲道${s.rate ? `、${Math.round(s.rate / 1000)} kHz` : ''}`}${s.dv.deviceId === lastId ? '・上次用的' : ''}${s.dv.deviceId === 'default' ? '・系統預設' : ''}</small>
      ${s.ch > 1 ? `<select data-ch="${i}" aria-label="聲道"><option value="mix">兩個輸入混在一起</option><option value="0" ${dlg.channel === '0' && s.dv.deviceId === dlg.pick ? 'selected' : ''}>輸入 1</option><option value="1" ${dlg.channel === '1' && s.dv.deviceId === dlg.pick ? 'selected' : ''}>輸入 2</option></select>` : ''}</span>
    <span class="meter"><i data-m="${i}"></i></span></li>`).join('') || '<li class="rt-msg">找不到麥克風：插上之後這裡會自動更新</li>';
  cancelAnimationFrame(dlg.raf);
  const buf = new Float32Array(1024);
  const tick = () => {
    if (!dlg) return;
    dlg.streams.forEach((s, i) => { if (!s.an) return; s.an.getFloatTimeDomainData(buf); let e = 0; for (const v of buf) e += v * v; const db = 10 * Math.log10(e / buf.length + 1e-12); const m = document.querySelector(`[data-m="${i}"]`); if (m) m.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`; });
    dlg.raf = requestAnimationFrame(tick);
  };
  tick();
}
function closeMicDialog(keep) {
  if (!dlg) return;
  if (keep) {
    const s = dlg.streams.find((x) => x.dv.deviceId === dlg.pick);
    if (s) { S.mic = { deviceId: s.dv.deviceId, label: s.dv.label || '麥克風', channel: s.ch > 1 ? dlg.channel : 'mix', raw: $('#micRaw').checked }; localStorage.setItem('retake.mic', JSON.stringify(S.mic)); }
  }
  cancelAnimationFrame(dlg.raf);
  for (const s of dlg.streams) s.stream.getTracks().forEach((t) => t.stop());
  dlg = null;
  $('#micDlg').close();
  renderTop(); renderRec();
  if ((S.choice ?? item()?.state.action) === 'retake') openLive().then(() => renderRec());
}
async function micTest() {
  const s = dlg?.streams.find((x) => x.dv.deviceId === dlg.pick); if (!s?.an) return;
  $('#micTestMsg').textContent = '錄 3 秒，請講話…';
  const chunks = [], buf = new Float32Array(1024), t0 = performance.now();
  await new Promise((ok) => { const iv = setInterval(() => { s.an.getFloatTimeDomainData(buf); chunks.push(Float32Array.from(buf)); if (performance.now() - t0 > 3000) { clearInterval(iv); ok(); } }, 20); });
  const dbs = chunks.map((c) => { let e = 0; for (const v of c) e += v * v; return 10 * Math.log10(e / c.length + 1e-12); }).sort((a, b) => a - b);
  const floor = dbs[Math.floor(dbs.length * 0.1)], peak = dbs[Math.floor(dbs.length * 0.95)];
  $('#micTestMsg').textContent = `講話 ${Math.round(peak)} dB、底噪 ${Math.round(floor)} dB${peak > -3 ? '（太大聲，會爆音：離遠一點或調小增益）' : peak < -35 ? '（太小聲：靠近一點或調大增益）' : '（剛好）'}${peak - floor < 25 ? '；底噪偏大，原本錄音的地方比較安靜就到那裡錄' : ''}`;
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (dlg) return fillMics(); listMics().then((m) => { S.mics = m; if (!S.rec && !S.editSay) renderRec(); }); });

// ---------- 錄音 ----------
const WORKLET = `class Rec extends AudioWorkletProcessor{constructor(){super();this.on=true;this.port.onmessage=(e)=>{if(e.data==='stop')this.on=false;}}process(inputs){if(!this.on)return false;const ch=inputs[0];if(ch&&ch.length)this.port.postMessage(ch.map((c)=>c.slice(0)));return true;}}registerProcessor('retake-rec',Rec);`;
let workletReady = null;
let starting = false;   // 連按、按住 R：前一次還在開麥克風，不再起第二輪（會倒數兩次、錄兩份）
async function startRec() {
  const x = item(); if (!x || S.rec || S.busy || starting) return;
  if (x.state.status === 'applied' && x.state.action !== 'retake') return say('這一處已經套用了：要改先按「還原」', true);
  if (x.camera && S.choice !== 'retake' && !confirm('這幾句畫面看得到你在講話，換聲音會對不上嘴型。還是要錄？')) return;
  if (S.choice !== 'retake') { S.choice = 'retake'; renderMain(); }
  let ctx;
  starting = true;
  try {
    if (!live) await openLive();
    renderRec();
    if (!live) return;
    stopPlay();
    ctx = ac(); await ctx.resume();
    workletReady ??= ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
    await workletReady;
    S.rec = { phase: 'pre', chunks: [], rms: [], t: 0, cancel: false, rate: ctx.sampleRate };
  } finally { starting = false; }
  const rec = S.rec;   // 這一輪自己的：放棄後馬上再按，舊的那一輪醒來看到的是新的 S.rec，要自己收掉
  renderRec();
  // 前導：上一句（最多 4 秒，要戴耳機）→ 倒數 3、2、1。字幕之間的空檔補滿了，字幕的交界常常還在講話：
  // 停在交界前後最安靜的那一刻、慢慢淡出，不會切在字的中間
  if (S.opts.preroll && x.from > 0.5) {
    const pr = await prerollRange(x);
    if (pr && S.rec === rec) await new Promise((ok) => { playSegs([{ buf: Promise.resolve(pr.buf), from: pr.from, to: pr.to, at: pr.at + pr.from, label: '前一句', fadeIn: 0.08, fadeOut: 0.2 }]).then(() => setTimeout(ok, (pr.to - pr.from) * 1000 + 250)); });
  }
  if (S.rec !== rec) return;
  const box = $('#vbox');
  for (const n of [3, 2, 1]) {
    if (S.rec !== rec) return;
    const c = document.createElement('div'); c.className = 'rt-count'; c.textContent = n; box?.append(c);
    await new Promise((ok) => setTimeout(ok, 700)); c.remove();
  }
  if (S.rec !== rec) return;
  const node = new AudioWorkletNode(ctx, 'retake-rec');
  live.src.connect(node);
  const ch = S.mic?.channel ?? 'mix';
  let floor = null, spoke = false, quietSince = null;
  node.port.onmessage = (e) => {
    const chans = e.data; if (S.rec !== rec || rec.phase !== 'rec') return;   // 093 修：舊的收音節點、還在前導播放時送來的都不收
    const n = chans[0].length, mono = new Float32Array(n);
    if (ch === 'mix' || chans.length === 1) { for (const c of chans) for (let i = 0; i < n; i++) mono[i] += c[i] / chans.length; }
    else mono.set(chans[Math.min(chans.length - 1, Number(ch))]);
    S.rec.chunks.push(mono);
    let e2 = 0; for (const v of mono) e2 += v * v;
    const db = 10 * Math.log10(e2 / n + 1e-12);
    S.rec.rms.push(db);
    S.rec.t += n / ctx.sampleRate;
    // 自動停：講過話之後安靜 1.5 秒
    const k = S.rec.rms.length;
    if (k === Math.round(0.3 * ctx.sampleRate / n)) floor = [...S.rec.rms].sort((a, b) => a - b)[Math.floor(k / 2)];
    const th = Math.max((floor ?? -60) + 12, -48);
    if (db > th) { spoke = true; quietSince = null; } else if (spoke && quietSince == null) quietSince = S.rec.t;
    if (S.opts.autostop && spoke && quietSince != null && S.rec.t - quietSince > 1.5) stopRec(false);
  };
  S.rec.node = node; S.rec.phase = 'rec'; S.rec.rate = ctx.sampleRate;
  const v = $('#vid'); if (v) { v.currentTime = x.from + picAt(); v.play().catch(() => {}); }
  renderRec();
  const target = (x.to - x.from) * (S.data.speed || 1);
  const tick = () => {
    if (!S.rec || S.rec.phase !== 'rec') return;
    $('#recTime') && ($('#recTime').textContent = clock(S.rec.t).replace(/^(\d+):/, '$1:'));
    $('#recBar') && ($('#recBar').style.width = `${Math.min(100, S.rec.t / Math.max(0.5, target) * 100)}%`);
    drawWave();
    if (S.rec.t > (S.data.limits?.maxTakeSec || 120)) stopRec(false);
    requestAnimationFrame(tick);
  };
  tick();
}
function drawWave() {
  const c = $('#wave'); if (!c || !S.rec) return;
  const g = c.getContext('2d'), W = c.width, H = c.height, rms = S.rec.rms;
  g.clearRect(0, 0, W, H); g.fillStyle = '#FF8A8D';
  const step = 3, n = Math.floor(W / step), from = Math.max(0, rms.length - n * 4);
  for (let i = 0; i < n; i++) {
    const seg = rms.slice(from + i * 4, from + i * 4 + 4); if (!seg.length) break;
    const db = Math.max(...seg), h = Math.max(2, (db + 60) / 60 * H);
    g.fillRect(i * step, (H - h) / 2, 2, h);
  }
}
async function stopRec(cancel, why = '') {
  const r = S.rec; if (!r) return;
  r.cancel = cancel; S.rec = null;
  try { r.node?.port.postMessage('stop'); if (r.node && live?.src) live.src.disconnect(r.node); r.node?.disconnect(); if (r.node) r.node.port.onmessage = null; } catch { /* 已斷 */ }
  r.phase = 'done';
  document.querySelectorAll('.rt-count').forEach((c) => c.remove());
  $('#vid')?.pause();
  if (cancel || !r.chunks.length) { renderRec(); if (why) say(why, true); return; }
  const x = item();
  S.busy = true; S.busyAt = performance.now(); renderRec();
  try {
    const wav = encodeWav(r.chunks, r.rate || ac().sampleRate);
    const j = await api('/api/retake/take', { id: x.id, wav: b64(wav), device: S.mic?.label || '' });
    S.sel = j.take.n;
    await load();
    say(j.take.fits ? `Take ${j.take.n} 好了：聽一次，可以就按「用 Take ${j.take.n}」${j.take.asr === 'pending' ? '（字對不對還在檢查，幾秒後出來）' : ''}` : `Take ${j.take.n} 太長了：${j.take.why}`, !j.take.fits);
    if (why) say(why, true);
  } catch (e) { say(`這次錄音沒存成：${e.message}`, true); }
  S.busy = false; renderRec();
}
function encodeWav(chunks, rate) {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) { const s = Math.max(-1, Math.min(1, c[i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Uint8Array(buf);
}
function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }

// ---------- 決定 ----------
function say(m, err = false) { S.msg = m; S.msgErr = err; const el = $('#msg'); if (el) { el.textContent = m; el.classList.toggle('err', err); } }
async function decideNow(body, { advance = true } = {}) {
  const x = item();
  try {
    setState('saving', '存檔中…');
    await api('/api/retake/decide', { id: x.id, ...body });
    S.choice = null; S.cut = null; S.sel = null; S.editSay = false;
    await load();
    say(body.action === 'ok' ? '標成沒問題（之後不再列）' : body.action ? `記下來了：${ACT[body.action]}（待套用）` : '');
    if (advance) go(1, true);
  } catch (e) { setState('error', '沒存成'); say(e.message, true); }
}
function go(d, skipDone = false) {
  const list = visible(); if (!list.length) return;
  let i = list.findIndex((x) => x.id === S.cur);
  for (let k = 0; k < list.length; k++) {
    i = (i + d + list.length) % list.length;
    if (!skipDone || ['todo'].includes(stateOf(list[i])) || k === list.length - 1) break;
  }
  select(list[i].id);
}
function select(id) {
  stopPlay();
  if (S.rec) stopRec(true);
  S.cur = id; S.choice = null; S.cut = null; S.sel = null; S.editSay = false; S.msg = '';
  renderList(); renderMain(); renderRec();
  if (item()?.state.action === 'retake' && !live) openLive().then(() => renderRec());
}
function choose(c) {
  const x = item(); if (!x || (x.state.status === 'applied' && !(c === 'retake' && x.state.action === 'retake'))) return;
  if (c === 'cut' && !x.cut) return;
  if (c === 'retake' && x.camera && !confirm('這幾句畫面看得到你在講話，換聲音會對不上嘴型。還是要補錄？')) return;
  S.choice = c; renderMain(); renderRec();
  if (c === 'retake' && !live) { if (!S.mic && !S.askedMic) { S.askedMic = true; openMicDialog(); } else openLive().then(() => renderRec()); }
  if (c === 'text') setTimeout(() => $('#panel input')?.focus(), 0);
}
function enter() {
  const x = item(); if (!x) return;
  const c = S.choice ?? x.state.action;
  if (c === 'text') return $('#saveText')?.click();
  if (c === 'cut') return $('#saveCut')?.click();
  if (c === 'ok') return $('#saveOk')?.click();
  if (c === 'retake') return $('#useTake')?.click();
}

// ---------- 事件 ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, a, .mic-row, .rt-take');
  if (!t) return;
  if (t.dataset.f) { S.fState = t.dataset.f; renderFilters(); renderList(); return; }
  if (t.dataset.k) { S.fKind = t.dataset.k; renderFilters(); renderList(); return; }
  if (t.dataset.id) return select(t.dataset.id);
  if (t.dataset.c) return choose(t.dataset.c);
  if (t.classList.contains('mic-row')) { dlg.pick = dlg.streams[Number(t.dataset.i)].dv.deviceId; document.querySelectorAll('.mic-row').forEach((r) => r.classList.toggle('on', r === t)); t.querySelector('input').checked = true; return; }
  if (t.dataset.fill != null) { const parts = String(item()?.heard || '').split('／'); const inp = document.querySelector(`[data-sub="${t.dataset.n}"]`); if (inp && parts[Number(t.dataset.fill)]) { inp.value = parts[Number(t.dataset.fill)]; inp.focus(); inp.dispatchEvent(new Event('input', { bubbles: true })); say('換成辨識聽到的字了：錯字改一改，按 Enter 存'); } return; }
  if (t.dataset.mode) { if (t.classList.contains('primary')) return; S.busy = true; S.busyAt = performance.now(); renderRec(); try { await api('/api/retake/take/mode', { id: S.cur, n: Number(t.dataset.n), mode: t.dataset.mode }); S.sel = Number(t.dataset.n); await load(); say(t.dataset.mode === 'fit' ? '改成塞進原本長度了' : '改成正常語速了：套用後後面跟著移'); } catch (er) { say(er.message, true); } S.busy = false; renderRec(); return; }
  if (t.dataset.play) { S.sel = Number(t.dataset.play); renderRec(); return playTake(false); }
  if (t.dataset.del) { if (!confirm(`刪掉 Take ${t.dataset.del}？`)) return; try { await api('/api/retake/take/delete', { id: S.cur, n: Number(t.dataset.del) }); S.sel = null; await load(); } catch (er) { say(er.message, true); } return; }
  if (t.classList.contains('rt-take')) { if (e.target.closest('button')) return; S.sel = Number(t.dataset.n); renderRec(); return; }
  switch (t.id) {
    case 'playOrig': return playOrig(false);
    case 'playCtx': return playOrig(true);
    case 'stopPlay': return stopPlay();
    case 'recBtn': return S.rec ? stopRec(false) : startRec();
    case 'recCancel': return stopRec(true);
    case 'playTakeCtx': return playTake(true);
    case 'playTakeOnly': return playTake(false);
    case 'useTake': { const x = item(), tk = selTake(x); if (!tk) return; if (!tk.fits) return say(`Take ${tk.n} 太長了：${tk.why}，再錄一次`, true); return decideNow({ action: 'retake', use: tk.n }); }
    case 'saveText': {
      // 和上面的字幕同一套：直接改字幕、馬上存，這一處標成處理好了
      const x = item(), cur = x.textNow || x.text, inputs = [...document.querySelectorAll('[data-ti]')], texts = inputs.map((i) => i.value.trim());
      if (texts.some((v) => !v)) return say('字幕不能是空的', true);
      try {
        setState('saving', '存檔中…');
        for (let i = 0; i < texts.length; i++) if (x.ns?.[i] != null && texts[i] !== cur[i]) await api('/api/retake/subtitle', { n: x.ns[i], text: texts[i] });
        await api('/api/retake/decide', { id: x.id, action: 'text', texts, now: true });
        S.choice = null; await load(); say('字幕改好了（上面的字幕也換了）'); go(1, true);
      } catch (er) { setState('error', '沒存成'); say(er.message, true); }
      return;
    }
    case 'saveCut': return decideNow({ action: 'cut', cut: { from: Number($('#cutA').value), to: Number($('#cutB').value) } });
    case 'playCut': return playCut(false);
    case 'playCutPart': return playCut(true);
    case 'saveOk': return decideNow({ action: 'ok' });
    case 'undoOk': try { await api('/api/retake/revert', { id: S.cur }); await load(); } catch (er) { say(er.message, true); } return;
    case 'revertBtn': if (!confirm('還原這一處？加的剪掉、補錄都會拿掉，字幕改回原本的字（預覽會接著更新）。')) return; try { const j = await api('/api/retake/revert', { id: S.cur }); await load(); say(j.restored?.length ? `還原了：之前換掉的那 ${j.restored.length} 處放回清單、待套用（按「套用」就回到原本的錄音）` : '還原了'); if (S.data?.job?.running) poll(); } catch (er) { say(er.message, true); } return;
    case 'editSay': e.preventDefault(); if (S.editSay) { const v = $('#sayBox').value.trim(); S.editSay = false; if (v) { try { await api('/api/retake/decide', { id: S.cur, action: item().state.action ?? 'retake', say: v }); await load(); } catch (er) { say(er.message, true); } } } else S.editSay = true; renderRec(); return;
    case 'applyBtn': return applyAll();
    case 'jobClose': S.data.job = null; $('#job').hidden = true; return;
    case 'undoBtn': if (!confirm('還原上一次套用？初剪、字幕、逐字稿、plan.json 都放回套用前的樣子，那幾處回到「待套用」。')) return; try { const j = await api('/api/retake/undo', {}); S.data.job = j.job || { running: false, ok: true, message: j.message }; await load(); poll(); } catch (er) { say(er.message, true); } return;
    case 'markBtn': return toggleMark();
    case 'joinPrev': case 'joinNext': {
      const x = item(); const body = t.id === 'joinNext' ? { from: x.cues[0], to: x.next.n, join: true } : { from: x.prev.n, to: x.cues[1], join: true };
      try { const j = await api('/api/retake/manual', body); S.fState = 'all'; await load(); select(j.id); say(`改成一起錄：#${body.from}–#${body.to}（原本的${j.merged?.length || 1}處收起來了${j.replacing?.length ? '；已經套用的先照舊播，這一處錄好、套用時才換掉' : ''}）`); } catch (er) { say(er.message, true); }
      return;
    }
    case 'dropFirst': case 'dropLast': {
      const x = item(), first = t.id === 'dropFirst', n = first ? x.ns[0] : x.ns[x.ns.length - 1];
      if (x.state.takes.length && !confirm(`這一處已經錄了 ${x.state.takes.length} 次（含 #${n}）。拿掉 #${n} 之後要重錄，舊的錄音不會用到。繼續？`)) return;
      try { const j = await api('/api/retake/shrink', { id: x.id, end: first ? 'first' : 'last' }); S.fState = 'all'; await load(); select(j.id); const k = first ? x.ns.slice(1) : x.ns.slice(0, -1); say(`#${n} 拿掉了：這一處改成 #${k[0]}${k.length > 1 ? `–#${k[k.length - 1]}` : ''}`); } catch (er) { say(er.message, true); }
      return;
    }
    case 'exportBtn': location.href = '/retake/marks.txt'; say('已匯出標記（也存了一份在 work/reports/補錄標記.txt）'); return;
    case 'micBtn': return openMicDialog();
    case 'micOk': return closeMicDialog(true);
    case 'micCancel': return closeMicDialog(false);
    case 'micTest': return micTest();
    default:
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'optPre') { S.opts.preroll = e.target.checked; saveOpts(); }
  if (e.target.id === 'optAuto') { S.opts.autostop = e.target.checked; saveOpts(); }
  if (e.target.id === 'micSel') pickMic(e.target.value);
  if (e.target.id === 'micRaw' && dlg) fillMics();
  if (e.target.dataset.ch != null && dlg) { dlg.pick = dlg.streams[Number(e.target.dataset.ch)].dv.deviceId; dlg.channel = e.target.value; }
  if (e.target.dataset?.sub != null) saveSub(e.target);
  if (e.target.id === 'markNote') api('/api/retake/mark', { id: S.cur, on: true, note: e.target.value }).then(() => { const x = item(); if (x?.state.mark) x.state.mark.note = e.target.value; say('備註存好了'); }, (er) => say(er.message, true));
  if (e.target.id === 'cutA' || e.target.id === 'cutB') S.cut = { from: Number($('#cutA').value), to: Number($('#cutB').value) };
  if (e.target.name === 'take') { const li = e.target.closest('.rt-take'); S.sel = Number(li.dataset.n); renderRec(); }
});
document.addEventListener('input', (e) => {
  if (e.target.dataset?.ti != null) { const x = item(), n = x?.ns?.[Number(e.target.dataset.ti)]; const row = n != null ? document.querySelector(`[data-sub="${n}"]`) : null; if (row) row.value = e.target.value; return; }
  if (e.target.dataset?.sub == null) return;
  const max = S.data?.capMax || 18, len = lenOf(e.target.value), c = document.querySelector(`[data-cnt="${e.target.dataset.sub}"]`);
  if (c) { c.textContent = `${len}／${max} 字`; c.classList.toggle('over', len > max); }
  e.target.closest('.sub-row')?.classList.remove('saved');
});
$('#micDlg').addEventListener('cancel', (e) => { e.preventDefault(); closeMicDialog(false); });
document.addEventListener('keydown', (e) => {
  if ($('#micDlg').open) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'radio';
  if (typing && e.target.dataset.sub != null) { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } if (e.key === 'Escape') { e.target.value = e.target.dataset.orig; e.target.blur(); } return; }
  if (typing) { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type === 'text') { e.preventDefault(); enter(); } if (e.key === 'Escape') e.target.blur(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (e.key === ' ') { e.preventDefault(); if (S.rec) stopRec(false); else stopPlay(); return; }
  if (e.key === 'Escape') { if (S.rec) stopRec(true); else stopPlay(); return; }
  if (e.key === 'Enter') { e.preventDefault(); return enter(); }
  if (k === 'n') return go(1);
  if (k === 'p') return go(-1);
  if (k === 'o') return playOrig(e.shiftKey);
  if (k === 'r') return S.rec ? null : startRec();
  if (k === 'a') return toggleAB();
  if (k === 'e') return choose('text');
  if (k === 'x') return choose('cut');
  if (k === 's') return choose('ok');
  if (k === 'm') return toggleMark();
});

async function toggleMark() {
  const x = item(); if (!x) return;
  try {
    await api('/api/retake/mark', { id: x.id, on: !x.state.mark, note: x.state.mark?.note || '' });
    await load();
    say(item()?.state.mark ? '標記了（右上「匯出標記 txt」可以匯出）' : '取消標記');
    if (item()?.state.mark) setTimeout(() => $('#markNote')?.focus(), 0);
  } catch (e) { say(e.message, true); }
}
async function applyAll() {
  const s = S.data?.summary; if (!s?.pending) return;
  if (!confirm(`套用 ${s.pending} 處？\n・補錄：放得進原本位置的直接疊上去（原本那一句靜音、新錄音另外放，初剪不動，幾秒就好）\n・放不進去、或選了「正常語速」的：也疊上去，那一句的畫面照比例放慢／加快成新錄音的長度，後面跟著移（初剪不動，一樣幾秒就好）\n・改字幕、剪掉的一起寫進專案\n套用前會整批備份，可以「還原上一次套用」。`)) return;
  try {
    $('#applyBtn').disabled = true;
    const j = await api('/api/retake/apply', {});
    S.data.job = j.job; renderTop();
    await load();
    poll();
  } catch (e) { say(e.message, true); renderTop(); }
}
// 聽寫檢查在背景跑：有錄音還在等結果就每 1.5 秒問一次，結果出來只重畫錄音區和清單（不動影片、不打斷播放）；錄音中、改字中先不重畫
let checkT = 0;
const hasPending = () => !!S.data?.items?.some((x) => x.state.takes.some((t) => t.asr === 'pending'));
function watchChecks() {
  clearTimeout(checkT);
  if (!hasPending()) return;
  checkT = setTimeout(async () => {
    if (!(S.rec || S.busy || S.editSay)) {
      try {
        const d = await api('/api/retake');
        const byId = new Map((d.items || []).map((y) => [y.id, y]));
        let changed = false;
        S.data.items = S.data.items.map((x) => { const y = byId.get(x.id); if (y && JSON.stringify(y.state.takes) !== JSON.stringify(x.state.takes)) { changed = true; return { ...x, state: y.state }; } return x; });
        S.data.summary = d.summary;
        if (changed && !(S.rec || S.busy || S.editSay)) { renderList(); renderRec(); }
      } catch { /* 下一輪再問 */ }
    }
    watchChecks();
  }, 1500);
}
let pollT = 0;
function poll() {
  clearTimeout(pollT);
  pollT = setTimeout(async () => {
    try {
      const d = await api('/api/retake'); S.data.job = d.job; S.data.summary = d.summary; S.data.canUndo = d.canUndo; renderTop();
      if (d.job?.running) poll(); else { await load(); }
    } catch { poll(); }
  }, 1500);
}

load(false).then(() => { if (S.data?.job?.running) poll(); if (item()?.state.action === 'retake' && !live) openLive().then(() => renderRec()); }).catch((e) => { setState('error', '讀不到'); $('#empty').hidden = false; $('#empty').textContent = `讀不到補錄台的資料：${e.message}`; });
