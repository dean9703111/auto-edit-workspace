// 123：P.retext（換字）、P.shape（變形）。接在 scene-motion.js 後面載入；build 只在這一集有段用到時才把這個檔（變形再加 MorphSVGPlugin.min.js）放進專案，
//   沒用到的專案產生的檔案和以前一樣。動畫都寫進時間軸，跳到任何一秒畫面都固定。
//     P.retext(舊, 新, at)   同一個位置換字：舊的提早 0.3 秒開始淡，at 那一刻剛好退完、新的才進（0.26 秒），兩邊都帶一點模糊。插圖換狀態用 P.swap（要交叉淡化才不會空一下）
//     P.shape(來源, 目標, at, {dur, ease})  來源（圖示、SVG 形狀，或包著它的元素）直接變成目標的形狀；目標只當參考，會自動藏起來。
//       好幾條線的圖示會先併成一條再變；顏色、線寬照來源的（要換色另外寫 tl.to）
(function () {
  var base = window.SceneMotion;
  if (!base) throw new Error('scene-swap.js 要放在 scene-motion.js 後面');
  var GONE = 0.3, COME = 0.26, DUR = 0.6, SHAPES = 'path,rect,circle,ellipse,line,polyline,polygon', NCALL = 0;
  var els = function (x) { return gsap.utils.toArray(x); };
  var nameOf = function (x) { return typeof x === 'string' ? x : x && x.id ? '#' + x.id : String(x); };
  // 來源、目標的形狀：全部轉成 path，併成一條（每條線是裡面的一段）
  var pathOf = function (x, who) {
    var el = els(x)[0];
    if (!el) throw new Error('P.shape 找不到' + who + ' ' + nameOf(x) + ' → 檢查選擇器');
    var list = el.matches(SHAPES) ? [el] : Array.prototype.slice.call(el.querySelectorAll(SHAPES)).filter(function (n) { return !n.closest('defs'); });
    if (!list.length) throw new Error('P.shape 的' + who + ' ' + nameOf(x) + ' 裡沒有 SVG 形狀 → 指到 <svg>、圖示（data-icon）或形狀本身');
    if (list.some(function (n) { return n.hasAttribute('transform'); })) throw new Error('P.shape 的' + who + ' ' + nameOf(x) + ' 有形狀帶 transform → 把位置直接寫進座標，拿掉 transform');
    return { el: el, list: list.map(function (n) { return n.tagName.toLowerCase() === 'path' ? n : MorphSVGPlugin.convertToPath(n)[0]; }) };
  };
  var join = function (list) { return list.map(function (n) { return MorphSVGPlugin.rawPathToString(MorphSVGPlugin.stringToRawPath(n.getAttribute('d'))); }).join(' '); };   // 轉成絕對座標再接，相對座標（m、l）接起來才不會跑掉

  var wrap = function (tl, root) {
    var P = base(tl, root);
    var tag = function (fn, role) { return { sc: fn + (++NCALL), role: role, fn: fn }; };
    P.retext = function (oldSel, newSel, at) {
      var t = Math.max(0, at - GONE), out = els(oldSel), inn = els(newSel);
      if (!out.length || !inn.length) throw new Error('P.retext 找不到 ' + nameOf(out.length ? newSel : oldSel) + ' → 檢查選擇器');
      var fs = parseFloat(getComputedStyle(inn[0]).fontSize) || 48, blur = 'blur(' + Math.round(Math.min(10, Math.max(3, fs * 0.09))) + 'px)', dy = Math.round(Math.min(10, Math.max(4, fs * 0.1)));
      var fresh = inn.filter(function (e) { return !tl.getTweensOf(e).length; }), again = inn.filter(function (e) { return fresh.indexOf(e) < 0; });
      tl.fromTo(out, { opacity: 1, y: 0, filter: 'blur(0px)' }, { opacity: 0, y: -dy, filter: blur, duration: GONE, ease: 'sine.inOut', immediateRender: false, data: tag('retext', 'enter') }, t);
      var come = tag('retext', 'enter');
      [[fresh, true], [again, false]].forEach(function (g) {
        if (g[0].length) tl.fromTo(g[0], { opacity: 0, y: dy, filter: blur }, { opacity: 1, y: 0, filter: 'blur(0px)', duration: COME, ease: 'power2.out', immediateRender: g[1], data: come }, t + GONE);
      });
      return P;
    };
    P.shape = function (from, to, at, o) {
      if (typeof MorphSVGPlugin === 'undefined') throw new Error('P.shape 要有 kit/MorphSVGPlugin.min.js → 用 build 產生的 index.html 看');
      o = o || {};
      var a = pathOf(from, '來源'), b = pathOf(to, '目標'), va = a.list[0].ownerSVGElement, vb = b.list[0].ownerSVGElement;
      if (va !== vb && (va.getAttribute('viewBox') || '') !== (vb.getAttribute('viewBox') || '')) throw new Error('P.shape 的來源和目標 viewBox 不一樣（' + va.getAttribute('viewBox') + '／' + vb.getAttribute('viewBox') + '）→ 兩個畫在同一個大小的 viewBox');
      // 起點、終點的路徑先算好（點數補到一樣多）寫進時間軸，不讓外掛播到才記起點：從哪一秒開始跳，畫出來都一樣
      var p = a.list[0], pair = [p.__shape || join(a.list), join(b.list)], again = !!p.__shape;
      p.__shape = pair[1];   // 同一個來源接著再變：從上一次變成的樣子開始
      a.list.slice(1).forEach(function (n) { n.remove(); });
      b.el.style.display = 'none';
      MorphSVGPlugin.pathFilter(pair);
      tl.fromTo(p, { attr: { d: pair[0] } }, { attr: { d: pair[1] }, duration: o.dur || DUR, ease: o.ease || 'power2.inOut', immediateRender: !again, data: tag('shape', 'enter') }, Math.max(0, at));
      return P;
    };
    return P;
  };
  Object.keys(base).forEach(function (k) { wrap[k] = base[k]; });
  window.SceneMotion = wrap;   // scene-motion.js 之後寫的 SceneMotion.marks、sfx 也落在這裡
  if (typeof MorphSVGPlugin !== 'undefined') gsap.registerPlugin(MorphSVGPlugin);
})();
