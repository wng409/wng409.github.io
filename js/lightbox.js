/**
 * 全站通用图片灯箱（lightbox.js）
 * ------------------------------------------------------------
 * 纯增强脚本：不改 Markdown 输出结构、不包裹图片，仅通过 document 级事件委托接管点击。
 *
 * 覆盖范围：
 *   1. 文章详情 / 私密详情正文：.article-body img（兼容 .post-content img），
 *      同一正文容器内的图片按 DOM 顺序组成 gallery；
 *   2. 动态九宫格 / 首页最新动态：[data-lightbox-group][data-images] 容器内的
 *      [data-lightbox-trigger][data-index]，data-images 为该条动态的完整图片数组
 *      （元素可为 URL 字符串或 { src, alt?, width?, height? }）。
 *
 * UI 契约（仅保留退出 ✗ 与底部圆点 ·，其他控件一律不渲染）：
 *   - 右上角关闭按钮 ✗（.lightbox-close）；
 *   - 底部圆点（.lightbox-dots / .lightbox-dot，单图自动隐藏，可点击跳张）；
 *   - 失败提示文字（.lightbox-msg，非控件）；
 *   - 无上一张/下一张箭头、无计数、无 alt 说明、无「查看原图」链接、无缩放按钮。

 * 排除规则：
 *   - [data-no-lightbox] 内、.emoji 类或 .emoji 后代、download 链接内图片；
 *   - 固有尺寸或渲染尺寸宽高都小于 48px 的小图（表情、徽章、图标）；
 *   - 非 http(s) 图片地址（javascript: / data: 等一律拒绝）。

 * 动画与性能策略（防闪烁 / 防卡顿）：
 *   1. FLIP 起止值统一从「屏幕真实位置」计算（getBoundingClientRect → 舞台坐标）：
 *      关闭 / 重排即使发生在打开过渡或放大平移途中，也从当前视觉位置无缝接续，不跳变；
 *   2. 所有过渡开始前先结束（finish 而非中途 cancel 后回跳）上一轮切换动画，
 *      再隐藏离场图层；图片无 CSS transition，杜绝 WAAPI 与 CSS 过渡叠加抢帧；
 *   3. 切换前确保目标图尺寸已知（已显示的缩略图 / DOM 尺寸直接用；隐藏图先预载解码
 *      再滑入，未到不闪旧图）；顺序令牌忽略过期异步回调；
 *   4. 同一轮打开 / 关闭的全部 DOM 同步变更在同一 JS task 内完成后再触发 WAAPI，
 *      浏览器只绘制完成态，避免未定位首帧闪现；
 *   5. 图片去掉大模糊 box-shadow，避免缩放/位移时的重绘开销；
 *   6. 手势 transform 写入用 requestAnimationFrame 合帧（wheel / touchmove / mousemove），
 *      逻辑状态同步更新、DOM 每帧最多写一次；平移范围计算用缓存的舞台尺寸，不做逐帧布局读取；
 *      is-zoomed 类只在跨越 1 倍阈值时切换一次。
 *
 * 其他：
 *   - 原生 <dialog> top layer 盖过 toast / header；Esc 关闭、←/→ 切换；
 *   - 放大：双击 / 双指轻点（2.2x）、滚轮、双指捏合（最大 3x），放大后拖拽平移；
 *   - 支持 prefers-reduced-motion / 无 WAAPI 直接切换；
 *   - 全部节点用 createElement + textContent，无 innerHTML；
 *   - 图片在 <a> 内时普通左键 preventDefault，Ctrl/Cmd/Shift/Alt 与中键放行；
 *   - 深色遮罩写死、底部安全区、锁滚动并恢复 scrollY、焦点进 dialog 关闭回触发图；
 *   - 全站与静态导出（dist/js/lightbox.js 随 public 拷贝）通用，无服务端依赖。
 */
(function () {
  'use strict';

  if (window.__lightboxReady) return;
  window.__lightboxReady = true;

  var DIALOG_ID = 'lightbox-dialog';
  var MIN_SIZE = 48;
  var SWIPE_MIN = 40;
  var MAX_ZOOM = 3;
  var TOGGLE_ZOOM = 2.2;
  var DOUBLE_TAP_MS = 320;
  var DOUBLE_TAP_DIST = 32;
  var OPEN_MS = 280;
  var CLOSE_MS = 260;
  var NAV_MS = 240;
  var EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
  var CLOSE_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
  var TRACK_EASE = 'cubic-bezier(0.2, 0, 0, 1)';
  var IDENTITY = 'translate3d(0,0,0) scale(1,1)';
  var META_TIMEOUT_MS = 500;

  var dlg = null;
  var els = null;
  var dotsCount = -1;
  var preloaded = {};
  var preloadedCount = 0;
  var dimsCache = new Map();

  var state = {
    open: false,
    closing: false,
    items: [],
    index: 0,          // 已提交展示索引
    targetIndex: 0,    // 用户意图目标索引（连续快速切图时基于它递增）
    trigger: null,
    group: null,
    savedScrollY: 0,
    metrics: { cw: 0, ch: 0, pl: 0, pr: 0, pt: 0, pb: 0 },
    base: null,        // 当前激活图未变换时的基础盒（舞台坐标）
    needRelayout: false,
    zoom: 1,
    tx: 0,
    ty: 0,
    zoomClassOn: false,
    rafId: 0,
    dragging: false,
    dragOffset: 0,
    dragBaseTx: 0,
    snapAnim: null,
    activeEl: null,
    spareEl: null,
    openAnim: null,
    navAnim: null,
    navTimer: null,
    closeTimer: null,
    closeDone: null,
    navSeq: 0,
    openSeq: 0,
    mouseDrag: null,
    touchMode: '',
    touchStartX: 0,
    touchStartY: 0,
    touchMoved: false,
    panStartX: 0,
    panStartY: 0,
    panStartTx: 0,
    panStartTy: 0,
    panMoved: false,
    pinchStartDist: 1,
    pinchStartZoom: 1,
    pinchBaseX: 0,
    pinchBaseY: 0,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
    lastTouchTime: 0,
    suppressClickUntil: 0
  };

  /* ============================ 基础工具 ============================ */

  function sanitizeSrc(value) {
    if (typeof value !== 'string') return '';
    var raw = value.trim();
    if (!raw) return '';
    try {
      var u = new URL(raw, window.location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch (err) {
      return '';
    }
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (err) {
      return false;
    }
  }

  function canAnimate() {
    return !prefersReducedMotion() &&
      typeof Element !== 'undefined' &&
      Element.prototype &&
      typeof Element.prototype.animate === 'function';
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function cacheDims(src, w, h) {
    if (!src || !(w > 0) || !(h > 0)) return;
    if (dimsCache.size >= 300) {
      var oldest = dimsCache.keys().next();
      if (!oldest.done) dimsCache.delete(oldest.value);
    }
    dimsCache.set(src, { width: w, height: h });
  }

  function cachedDims(src) {
    return dimsCache.get(src) || null;
  }

  function cancelAnim(a) {
    if (!a) return;
    try { a.cancel(); } catch (err) { /* ignore */ }
  }

  function finishAndCancelAnim(a) {
    if (!a) return;
    try { a.finish(); } catch (err) { /* ignore */ }
    try { a.cancel(); } catch (err) { /* ignore */ }
  }

  function isExcludedImage(img) {
    if (!img || img.tagName !== 'IMG') return true;
    if (typeof img.closest !== 'function') return true;
    if (img.closest('[data-no-lightbox]')) return true;
    if (img.closest('.emoji')) return true;
    if (img.classList && img.classList.contains('emoji')) return true;
    if (img.classList && img.classList.contains('no-lightbox')) return true;

    var nw = img.naturalWidth || 0;
    var nh = img.naturalHeight || 0;
    if (nw && nh && nw < MIN_SIZE && nh < MIN_SIZE) return true;
    var rw = img.clientWidth || img.width || 0;
    var rh = img.clientHeight || img.height || 0;
    if (rw && rh && rw < MIN_SIZE && rh < MIN_SIZE) return true;
    return false;
  }

  function collectArticleImages(container) {
    var imgs = container.querySelectorAll('img');
    var out = [];
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (isExcludedImage(img)) continue;
      if (img.closest('a[download]')) continue;
      var src = sanitizeSrc(img.currentSrc || img.getAttribute('src') || '');
      if (!src) continue;
      out.push({
        el: img,
        thumb: img,
        src: src,
        alt: img.getAttribute('alt') || '',
        width: img.naturalWidth || img.width || 0,
        height: img.naturalHeight || img.height || 0,
        intrinsic: !!(img.naturalWidth && img.naturalHeight)
      });
    }
    return out;
  }

  function parseGroupImages(group) {
    var raw = group.getAttribute('data-images');
    if (!raw) return [];
    var list;
    try {
      list = JSON.parse(raw);
    } catch (err) {
      return [];
    }
    if (!Array.isArray(list)) return [];

    // 收集组内触发器：仅在内部缩略图 URL 与目标 URL 完全一致时才复用其解码信息，
    // 避免 +N 蒙层所在格（展示的是第 3 张）把尺寸错配给第 4 张。
    var triggers = group.querySelectorAll('[data-lightbox-trigger]');
    var triggerByIndex = {};
    for (var t = 0; t < triggers.length; t++) {
      var idxAttr = triggers[t].getAttribute('data-index');
      var ti = parseInt(idxAttr, 10);
      if (isNaN(ti)) ti = t;
      if (!triggerByIndex[ti]) triggerByIndex[ti] = triggers[t];
    }

    var out = [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var rawSrc = typeof entry === 'string' ? entry : (entry && typeof entry.src === 'string' ? entry.src : '');
      var src = sanitizeSrc(rawSrc);
      if (!src) continue;
      var alt = entry && typeof entry === 'object' && typeof entry.alt === 'string' ? entry.alt : '';
      var w = entry && typeof entry === 'object' ? Number(entry.width) || 0 : 0;
      var h = entry && typeof entry === 'object' ? Number(entry.height) || 0 : 0;
      var intrinsic = w > 0 && h > 0;
      var thumb = null;

      var tr = triggerByIndex[i];
      if (tr) {
        var tint = tr.tagName === 'IMG' ? tr : (tr.querySelector ? tr.querySelector('img') : null);
        if (tint && tint.src === src) {
          thumb = tint;
          if (!w || !h) {
            w = tint.naturalWidth || tint.width || 0;
            h = tint.naturalHeight || tint.height || 0;
          }
        }
      }

      var cd = cachedDims(src);
      if (cd) { w = cd.width; h = cd.height; intrinsic = true; }

      out.push({ src: src, alt: alt, width: w, height: h, intrinsic: intrinsic, thumb: thumb, el: null });
    }
    return out;
  }

  function itemDims(item) {
    if (item && item.width > 0 && item.height > 0) return { w: item.width, h: item.height };
    if (item && item.thumb && item.thumb.src === item.src && item.thumb.naturalWidth > 0) {
      item.width = item.thumb.naturalWidth;
      item.height = item.thumb.naturalHeight;
      return { w: item.width, h: item.height };
    }
    return { w: 0, h: 0 };
  }

  // 尺寸未知时预载目标图（解码完成后立即返回，超时兜底防卡死），保证滑入的图不再半路变尺寸
  function loadItemDims(item) {
    var known = itemDims(item);
    if (known.w > 0 && known.h > 0) return Promise.resolve(known);
    var cd = cachedDims(item.src);
    if (cd) {
      item.width = cd.width;
      item.height = cd.height;
      return Promise.resolve(cd);
    }
    if (typeof window.Image !== 'function') return Promise.resolve(known);

    return new Promise(function (resolve) {
      var done = false;
      var im = new window.Image();
      var timer = setTimeout(function () { finish(0, 0); }, META_TIMEOUT_MS);

      function finish(w, h) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (w > 0 && h > 0) {
          item.width = w;
          item.height = h;
          cacheDims(item.src, w, h);
        }
        resolve({ w: w || item.width || 0, h: h || item.height || 0 });
      }

      im.onload = function () { finish(im.naturalWidth || 0, im.naturalHeight || 0); };
      im.onerror = function () { finish(0, 0); };
      try { im.src = item.src; } catch (err) { finish(0, 0); return; }
      if (typeof im.decode === 'function') {
        try {
          im.decode().then(function () {
            finish(im.naturalWidth || 0, im.naturalHeight || 0);
          }, function () { /* 失败交给 onerror 或超时 */ });
        } catch (err) { /* ignore */ }
      }
    });
  }

  function preloadItem(item) {
    if (!item || !item.src || preloaded[item.src]) return;
    if (typeof window.Image !== 'function') return;
    if (preloadedCount >= 200) {
      preloaded = {};
      preloadedCount = 0;
    }
    preloaded[item.src] = true;
    preloadedCount++;
    try {
      var im = new window.Image();
      im.src = item.src;
    } catch (err) { /* ignore */ }
  }

  function preloadAround() {
    if (state.items.length <= 1) return;
    var total = state.items.length;
    preloadItem(state.items[(state.targetIndex + 1) % total]);
    preloadItem(state.items[(state.targetIndex - 1 + total) % total]);
  }

  function focusElement(el) {
    if (!el || !el.isConnected || typeof el.focus !== 'function') return;
    var added = false;
    if (!el.hasAttribute('tabindex') && el.tabIndex < 0) {
      el.setAttribute('tabindex', '-1');
      added = true;
    }
    try {
      el.focus({ preventScroll: true });
    } catch (err) {
      try { el.focus(); } catch (e2) { /* ignore */ }
    }
    if (added) {
      var cleanup = function () {
        el.removeAttribute('tabindex');
        el.removeEventListener('blur', cleanup);
      };
      el.addEventListener('blur', cleanup);
    }
  }

  /* ============================ DOM 构建（仅 ✗ 与底部圆点） ============================ */

  function makeIcon(className) {
    var i = document.createElement('i');
    i.className = className;
    i.setAttribute('aria-hidden', 'true');
    return i;
  }

  function createStageImg() {
    var img = document.createElement('img');
    img.className = 'lightbox-img';
    img.alt = '';
    img.setAttribute('draggable', 'false');
    return img;
  }

  function ensureDialog() {
    if (dlg) return dlg;

    var d = document.createElement('dialog');
    d.id = DIALOG_ID;
    d.className = 'lightbox-dialog';
    d.setAttribute('aria-label', '图片预览');

    var backdrop = document.createElement('div');
    backdrop.className = 'lightbox-backdrop';

    var stage = document.createElement('div');
    stage.className = 'lightbox-stage';

    var imgA = createStageImg();
    var imgB = createStageImg();

    var msg = document.createElement('p');
    msg.className = 'lightbox-msg';
    msg.hidden = true;
    msg.textContent = '图片加载失败';

    stage.appendChild(imgA);
    stage.appendChild(imgB);
    stage.appendChild(msg);

    var btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'lightbox-close';
    btnClose.setAttribute('aria-label', '关闭图片预览');
    btnClose.appendChild(makeIcon('fas fa-xmark'));

    var dots = document.createElement('div');
    dots.className = 'lightbox-dots';

    d.appendChild(backdrop);
    d.appendChild(stage);
    d.appendChild(btnClose);
    d.appendChild(dots);

    els = {
      dialog: d,
      backdrop: backdrop,
      stage: stage,
      imgA: imgA,
      imgB: imgB,
      msg: msg,
      close: btnClose,
      dots: dots
    };

    [imgA, imgB].forEach(function (img) {
      img.addEventListener('load', function () { handleImgLoad(img); });
      img.addEventListener('error', function () { handleImgError(img); });
    });

    // 点击遮罩 / 舞台空白关闭（点击图片、圆点或关闭按钮不关闭）
    d.addEventListener('click', function (e) {
      if (Date.now() < state.suppressClickUntil) return;
      if (e.target === d || e.target === backdrop || e.target === stage || e.target === msg) {
        close();
      }
    });

    btnClose.addEventListener('click', function () { close(); });

    // 原生 Esc：走统一 close() 清理滚动锁、焦点并做缩回动画
    d.addEventListener('cancel', function (e) {
      e.preventDefault();
      close();
    });
    d.addEventListener('close', function () {
      if (state.open) finalizeClose();
    });

    // 双击放大 / 还原（触摸后的 dblclick 忽略，交给双指轻点逻辑）
    d.addEventListener('dblclick', function (e) {
      if (!state.open || state.closing) return;
      if (Date.now() - state.lastTouchTime < 600) return;
      var t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('button')) return;
      if (t !== state.activeEl && t !== stage && t !== backdrop) return;
      e.preventDefault();
      toggleZoomAt(e.clientX, e.clientY);
    });

    // 滚轮缩放（rAF 合帧写 DOM）
    d.addEventListener('wheel', function (e) {
      if (!state.open || state.closing || !state.activeEl) return;
      e.preventDefault();
      var p = toStagePoint(e.clientX, e.clientY);
      var factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      setZoom(state.zoom * factor, p.x, p.y, false);
    }, { passive: false });

    // 鼠标拖拽平移（仅放大状态）
    d.addEventListener('mousedown', function (e) {
      if (!state.open || state.closing || state.zoom <= 1 || e.button !== 0) return;
      if (e.target !== state.activeEl) return;
      e.preventDefault();
      state.mouseDrag = { startX: e.clientX, startY: e.clientY, tx: state.tx, ty: state.ty };
      d.classList.add('is-dragging');
    });

    // 触摸：横滑切换 / 双指捏合 / 放大后单指平移 / 双指轻点放大还原
    d.addEventListener('touchstart', function (e) {
      state.lastTouchTime = Date.now();
      if (!state.open || state.closing) return;
      var t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('button')) return;
      var touches = e.touches || [];
      if (touches.length === 2) {
        state.touchMode = 'pinch';
        state.pinchStartDist = touchDist(touches[0], touches[1]) || 1;
        state.pinchStartZoom = state.zoom;
        var mid = touchMid(touches[0], touches[1]);
        var base = state.base;
        if (base) {
          var cx = base.left + base.width / 2;
          var cy = base.top + base.height / 2;
          state.pinchBaseX = (mid.x - cx - state.tx) / state.zoom;
          state.pinchBaseY = (mid.y - cy - state.ty) / state.zoom;
        }
        state.touchMoved = true;
      } else if (touches.length === 1) {
        var p = touches[0];
        state.touchStartX = p.clientX;
        state.touchStartY = p.clientY;
        state.touchMoved = false;
        if (state.zoom > 1) {
          state.touchMode = 'pan';
          state.panStartX = p.clientX;
          state.panStartY = p.clientY;
          state.panStartTx = state.tx;
          state.panStartTy = state.ty;
          state.panMoved = false;
        } else {
          state.touchMode = 'swipe';
          state.dragging = false;
          state.dragOffset = 0;
        }
      }
    }, { passive: true });

    d.addEventListener('touchmove', function (e) {
      if (!state.open || state.closing) return;
      var touches = e.touches || [];
      if (state.touchMode === 'pinch' && touches.length === 2) {
        e.preventDefault();
        var dist = touchDist(touches[0], touches[1]) || 1;
        var ratio = dist / state.pinchStartDist;
        var z = clamp(state.pinchStartZoom * ratio, 1, MAX_ZOOM);
        var mid = touchMid(touches[0], touches[1]);
        var base = state.base;
        if (base) {
          var cx = base.left + base.width / 2;
          var cy = base.top + base.height / 2;
          if (z <= 1) {
            state.zoom = 1;
            state.tx = 0;
            state.ty = 0;
          } else {
            state.zoom = z;
            state.tx = mid.x - cx - state.pinchBaseX * z;
            state.ty = mid.y - cy - state.pinchBaseY * z;
            clampPan();
          }
          scheduleTransform();
        }
      } else if (state.touchMode === 'pan' && touches.length === 1) {
        e.preventDefault();
        var p = touches[0];
        var dx = p.clientX - state.panStartX;
        var dy = p.clientY - state.panStartY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) state.panMoved = true;
        state.tx = state.panStartTx + dx;
        state.ty = state.panStartTy + dy;
        clampPan();
        scheduleTransform();
      } else if (state.touchMode === 'swipe' && touches.length === 1) {
        var sp = touches[0];
        var sdx = sp.clientX - state.touchStartX;
        var sdy = sp.clientY - state.touchStartY;
        if (!state.dragging && Math.abs(sdx) > 8 && Math.abs(sdx) > Math.abs(sdy) * 1.15) {
          state.dragging = true;
          // 冻结当前视觉位置（含正在播放的切换/打开/回弹动画），从当前像素位置接着跟手
          state.dragBaseTx = freezeActiveInline();
          state.dragOffset = state.dragBaseTx;
        }
        if (state.dragging) {
          state.touchMoved = true;
          var maxD = state.metrics.cw || window.innerWidth || 400;
          var rawOffset = state.dragBaseTx + sdx;
          // 单图给 0.3 阻尼提示到头；多图 1:1 跟手并限制在屏宽内
          var nextOffset = state.items.length <= 1 ? rawOffset * 0.3 : clamp(rawOffset, -maxD, maxD);
          state.dragOffset = nextOffset;
          scheduleDragTransform();
        }
      }
    }, { passive: false });

    d.addEventListener('touchend', function (e) {
      state.lastTouchTime = Date.now();
      if (!state.open) { state.touchMode = ''; return; }
      var changed = (e.changedTouches && e.changedTouches[0]) || null;
      var remaining = e.touches || [];

      if (state.touchMode === 'pinch') {
        if (remaining.length === 0) {
          if (state.zoom <= 1.02) {
            state.zoom = 1;
            state.tx = 0;
            state.ty = 0;
            scheduleTransform();
          }
          state.touchMode = '';
          state.suppressClickUntil = Date.now() + 350;
        } else if (remaining.length === 1) {
          var p = remaining[0];
          state.touchStartX = p.clientX;
          state.touchStartY = p.clientY;
          state.panStartX = p.clientX;
          state.panStartY = p.clientY;
          state.panStartTx = state.tx;
          state.panStartTy = state.ty;
          state.panMoved = true;
          state.touchMode = state.zoom > 1 ? 'pan' : 'swipe';
        }
        return;
      }

      if (state.touchMode === 'swipe') {
        var dx = changed ? changed.clientX - state.touchStartX : 0;
        var dy = changed ? changed.clientY - state.touchStartY : 0;
        var wasDragging = state.dragging;
        state.dragging = false;
        flushDragTransform();
        if (wasDragging) {
          state.suppressClickUntil = Date.now() + 120;
          if (state.items.length > 1 && Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > Math.abs(dy) * 1.1) {
            state.touchMode = '';
            step(dx < 0 ? 1 : -1);
            return;
          }
          snapBackActive();
          if (remaining.length === 0) state.touchMode = '';
          return;
        }
        if (!state.touchMoved && changed && Math.abs(dx) < 12 && Math.abs(dy) < 12) {
          registerTap(changed.clientX, changed.clientY);
        }
        if (remaining.length === 0) state.touchMode = '';
        return;
      }

      if (state.touchMode === 'pan') {
        if (!state.panMoved && changed) registerTap(changed.clientX, changed.clientY);
        if (remaining.length === 0) state.touchMode = '';
      }
    }, { passive: true });

    d.addEventListener('touchcancel', function () {
      if (state.dragging) {
        state.dragging = false;
        flushDragTransform();
        snapBackActive();
      }
      state.touchMode = '';
      state.panMoved = false;
      state.touchMoved = false;
    }, { passive: true });

    if (document.body) document.body.appendChild(d);
    dlg = d;
    return d;
  }

  /* ============================ 圆点与变换渲染 ============================ */

  function buildDots(total) {
    if (!els || !els.dots) return;
    var dots = els.dots;
    while (dots.firstChild) dots.removeChild(dots.firstChild);
    if (total <= 1) {
      dots.hidden = true;
      dotsCount = total;
      return;
    }
    dots.hidden = false;
    for (var i = 0; i < total; i++) {
      (function (idx) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'lightbox-dot';
        b.setAttribute('aria-label', '第 ' + (idx + 1) + ' 张图片');
        b.addEventListener('click', function () { goTo(idx); });
        dots.appendChild(b);
      })(i);
    }
    dotsCount = total;
  }

  function updateDots() {
    if (!els || !els.dots) return;
    var total = state.items.length;
    if (dotsCount !== total) buildDots(total);
    if (!els.dots.hidden) {
      var dotEls = els.dots.children;
      for (var i = 0; i < dotEls.length; i++) {
        var active = i === state.index;
        dotEls[i].classList.toggle('is-active', active);
        if (active) dotEls[i].setAttribute('aria-current', 'true');
        else dotEls[i].removeAttribute('aria-current');
      }
    }
  }

  function flushTransform() {
    if (state.rafId) {
      var cancelRaf = window.cancelAnimationFrame || clearTimeout;
      cancelRaf(state.rafId);
      state.rafId = 0;
    }
    if (!state.activeEl) return;
    if (state.dragging) {
      state.activeEl.style.transform = 'translate3d(' + Math.round(state.dragOffset) + 'px,0px,0) scale(1,1)';
      return;
    }
    var img = state.activeEl;
    if (state.zoom === 1 && state.tx === 0 && state.ty === 0) {
      img.style.transform = '';
    } else {
      img.style.transform = 'translate3d(' + state.tx + 'px,' + state.ty + 'px,0) scale(' + state.zoom + ')';
    }
    var zoomed = state.zoom > 1;
    if (state.zoomClassOn !== zoomed) {
      state.zoomClassOn = zoomed;
      if (dlg) dlg.classList.toggle('is-zoomed', zoomed);
    }
  }

  function flushDragTransform() {
    if (state.rafId) {
      var cancelRaf = window.cancelAnimationFrame || clearTimeout;
      cancelRaf(state.rafId);
      state.rafId = 0;
    }
    if (!state.activeEl) return;
    state.activeEl.style.transform = 'translate3d(' + Math.round(state.dragOffset) + 'px,0px,0) scale(1,1)';
  }

  function scheduleDragTransform() {
    if (state.rafId) return;
    var raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); };
    state.rafId = raf(function () {
      state.rafId = 0;
      if (!state.open || state.closing || !state.dragging || !state.activeEl) return;
      state.activeEl.style.transform = 'translate3d(' + Math.round(state.dragOffset) + 'px,0px,0) scale(1,1)';
    });
  }

  function scheduleTransform() {
    if (state.rafId) return;
    var raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); };
    state.rafId = raf(function () {
      state.rafId = 0;
      if (!state.open || state.closing || !state.activeEl) return;
      var img = state.activeEl;
      img.style.transform = (state.zoom === 1 && state.tx === 0 && state.ty === 0)
        ? ''
        : 'translate3d(' + state.tx + 'px,' + state.ty + 'px,0) scale(' + state.zoom + ')';
      var zoomed = state.zoom > 1;
      if (state.zoomClassOn !== zoomed) {
        state.zoomClassOn = zoomed;
        if (dlg) dlg.classList.toggle('is-zoomed', zoomed);
      }
    });
  }

  /* ============================ 几何与 FLIP ============================ */

  function measureStage() {
    var stage = els.stage;
    var cs = null;
    try { cs = window.getComputedStyle(stage); } catch (err) { cs = null; }
    var cw = stage.clientWidth || window.innerWidth || 1024;
    var ch = stage.clientHeight || window.innerHeight || 768;
    state.metrics = {
      cw: cw,
      ch: ch,
      pl: cs ? parseFloat(cs.paddingLeft) || 0 : 0,
      pr: cs ? parseFloat(cs.paddingRight) || 0 : 0,
      pt: cs ? parseFloat(cs.paddingTop) || 0 : 0,
      pb: cs ? parseFloat(cs.paddingBottom) || 0 : 0
    };
  }

  // 纯计算，不读 DOM 布局
  function computeBase(w, h) {
    var m = state.metrics;
    var availW = Math.max(40, m.cw - m.pl - m.pr);
    var availH = Math.max(40, m.ch - m.pt - m.pb);
    if (!w || !h) { w = 4; h = 3; }
    var fit = Math.min(availW / w, availH / h, 1);
    var bw = Math.max(1, Math.round(w * fit));
    var bh = Math.max(1, Math.round(h * fit));
    return {
      left: Math.round(m.pl + (availW - bw) / 2),
      top: Math.round(m.pt + (availH - bh) / 2),
      width: bw,
      height: bh
    };
  }

  function placeEl(el, base) {
    el.style.left = base.left + 'px';
    el.style.top = base.top + 'px';
    el.style.width = base.width + 'px';
    el.style.height = base.height + 'px';
  }

  function resetElStyle(el) {
    if (!el) return;
    el.style.display = 'none';
    el.style.left = '';
    el.style.top = '';
    el.style.width = '';
    el.style.height = '';
    el.style.transform = '';
    el.style.opacity = '';
    el.classList.remove('is-error');
  }

  function hideEl(el) {
    if (!el) return;
    resetElStyle(el);
  }

  function setImageSrc(el, item) {
    if (!el || !item) return;
    if ((el.getAttribute('src') || '') !== item.src) el.src = item.src;
    el.alt = item.alt || '';
  }

  function toStagePoint(clientX, clientY) {
    var left = 0, top = 0;
    if (els && els.stage && typeof els.stage.getBoundingClientRect === 'function') {
      var r = els.stage.getBoundingClientRect();
      left = r.left || 0;
      top = r.top || 0;
    }
    return { x: (clientX || 0) - left, y: (clientY || 0) - top };
  }

  function stageRectOf(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    var r = el.getBoundingClientRect();
    if (!r || (!r.width && !r.height)) return null;
    var sr = (els && els.stage && els.stage.getBoundingClientRect) ? els.stage.getBoundingClientRect() : { left: 0, top: 0 };
    return {
      left: r.left - (sr.left || 0),
      top: r.top - (sr.top || 0),
      width: r.width,
      height: r.height
    };
  }

  // 把未变换盒 base 映射到任意屏幕矩形 rect 的 transform（视觉位置真值）
  function transformForRect(rect, base) {
    if (!rect || !base || !base.width || !base.height) return IDENTITY;
    var dx = (rect.left + rect.width / 2) - (base.left + base.width / 2);
    var dy = (rect.top + rect.height / 2) - (base.top + base.height / 2);
    var sx = rect.width / base.width;
    var sy = rect.height / base.height;
    return 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sx + ',' + sy + ')';
  }

  function cancelOpenAnim() {
    if (state.openAnim) {
      cancelAnim(state.openAnim);
      state.openAnim = null;
    }
  }

  function cancelSnapAnim() {
    if (state.snapAnim) {
      cancelAnim(state.snapAnim);
      state.snapAnim = null;
    }
  }

  // 把当前激活图「此刻屏幕上的位置」钉成 inline transform，再取消它上面的所有 WAAPI 动画。
  // 这样无论取消前动画播到哪一帧，取消前后画面逐像素一致，不会出现回弹到中心的闪帧。
  function freezeActiveInline() {
    var el = state.activeEl;
    if (!el) return 0;
    var base = state.base;
    var visual = stageRectOf(el);
    var cxOff = (visual && base) ? ((visual.left + visual.width / 2) - (base.left + base.width / 2)) : 0;
    var cxOffY = (visual && base) ? ((visual.top + visual.height / 2) - (base.top + base.height / 2)) : 0;

    if (state.navTimer) {
      clearTimeout(state.navTimer);
      state.navTimer = null;
    }
    if (state.navAnim) {
      var nav = state.navAnim;
      state.navAnim = null;
      hideEl(nav.oldEl); // 先 display:none 再 cancel 其动画，离场图绝无回弹闪现机会
      for (var i = 0; i < nav.anims.length; i++) cancelAnim(nav.anims[i]);
    }
    cancelOpenAnim();
    cancelSnapAnim();
    try {
      if (typeof el.getAnimations === 'function') el.getAnimations().forEach(cancelAnim);
    } catch (err) { /* ignore */ }

    el.style.opacity = '1';
    el.style.transform = (Math.abs(cxOff) < 0.5 && Math.abs(cxOffY) < 0.5)
      ? ''
      : 'translate3d(' + Math.round(cxOff) + 'px,' + Math.round(cxOffY) + 'px,0) scale(1,1)';
    return cxOff;
  }

  function settleNav() {
    if (state.navTimer) {
      clearTimeout(state.navTimer);
      state.navTimer = null;
    }
    var nav = state.navAnim;
    if (!nav) return;
    state.navAnim = null;
    hideEl(nav.oldEl);
    for (var i = 0; i < nav.anims.length; i++) cancelAnim(nav.anims[i]);
    // newEl 的 inline 在 runSwitch 开始时已被写成它的起始状态，这里不覆盖；无 nav 直接调用者（open/finalize）会自行重置
  }

  // 确保备用 <img> 上的目标位图已经解码完成（而不是保留上一张旧位图）再开始滑入
  function whenElementImageReady(el, timeoutMs) {
    if (!el) return Promise.resolve();
    var srcAttr = el.getAttribute('src') || '';
    if (!srcAttr) return Promise.resolve();
    // 无 decode 支持的环境（如测试 DOM）按 complete 直接同步就绪
    if (typeof el.decode !== 'function') {
      if (el.complete) return Promise.resolve();
      return new Promise(function (resolve) {
        var done = false;
        var finish = function () { if (!done) { done = true; resolve(); } };
        var t = setTimeout(finish, timeoutMs || 100);
        var wrap = function () { clearTimeout(t); finish(); };
        el.addEventListener('load', wrap, { once: true });
        el.addEventListener('error', wrap, { once: true });
      });
    }
    return new Promise(function (resolve) {
      var settled = false;
      var finish = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      var timer = setTimeout(finish, timeoutMs || 100);
      try {
        el.decode().then(finish, finish);
      } catch (err) {
        finish();
      }
    });
  }

  function cleanupSettledImgAnims(el, inlineTransform) {
    if (!el) return;
    el.style.opacity = '';
    el.style.transform = inlineTransform || '';
    try {
      if (typeof el.getAnimations === 'function') el.getAnimations().forEach(cancelAnim);
    } catch (err) { /* ignore */ }
  }

  function resolveReturnTrigger() {
    var item = state.items[state.index];
    if (item && item.el && item.el.isConnected) return item.el;
    if (state.group) {
      var triggers = state.group.querySelectorAll('[data-lightbox-trigger]');
      for (var i = 0; i < triggers.length; i++) {
        var idxAttr = triggers[i].getAttribute('data-index');
        var idx = idxAttr === null || idxAttr === '' ? i : parseInt(idxAttr, 10);
        if (idx === state.index && triggers[i].isConnected) return triggers[i];
      }
    }
    return state.trigger;
  }

  /* ============================ 图像加载 / 重排 ============================ */

  function handleImgLoad(img) {
    if (!els || !state.open || state.closing || !img || img !== state.activeEl) return;
    var item = state.items[state.index];
    if (!item) return;
    els.msg.hidden = true;
    img.classList.remove('is-error');
    var nw = img.naturalWidth || 0;
    var nh = img.naturalHeight || 0;
    if (nw > 0 && nh > 0 && !item.intrinsic) {
      item.intrinsic = true;
      if (Math.abs(nw - (item.width || 0)) > 1 || Math.abs(nh - (item.height || 0)) > 1) {
        item.width = nw;
        item.height = nh;
        if (state.navAnim || state.openAnim || state.dragging || state.snapAnim) state.needRelayout = true;
        else relayoutActive();
      }
    }
  }

  function handleImgError(img) {
    if (!els || !state.open || state.closing || !img || img !== state.activeEl) return;
    img.classList.add('is-error');
    els.msg.hidden = false;
  }

  function relayoutActive() {
    var img = state.activeEl;
    var item = state.items[state.index];
    if (!img || !item || !state.base) return;
    measureStage();
    // 先取当前视觉矩形，再取消过渡动画，避免动画途中重排跳回
    var visual = stageRectOf(img);
    cancelOpenAnim();
    try {
      if (typeof img.getAnimations === 'function') {
        img.getAnimations().forEach(cancelAnim);
      }
    } catch (err) { /* ignore */ }

    var newBase = computeBase(item.width, item.height);
    state.base = newBase;
    state.zoom = 1;
    state.tx = 0;
    state.ty = 0;
    state.zoomClassOn = false;
    if (dlg) dlg.classList.remove('is-zoomed');
    placeEl(img, newBase);
    img.style.transform = '';

    if (visual && canAnimate()) {
      try {
        var from = transformForRect(visual, newBase);
        if (from !== IDENTITY) {
          img.style.transform = from;
          var aRel = img.animate([{ transform: from }, { transform: IDENTITY }], { duration: 180, easing: 'ease-out', fill: 'forwards' });
          var settleRel = function () {
            if (img.style.transform !== from) return; // 已被新的拖动/动画接管
            cleanupSettledImgAnims(img, '');
          };
          if (aRel.finished && typeof aRel.finished.then === 'function') aRel.finished.then(settleRel, function () {});
          setTimeout(settleRel, 240);
        }
      } catch (err) { /* ignore */ }
    }
  }

  function onWindowResize() {
    if (!state.open || state.closing || !state.activeEl) return;
    var item = state.items[state.index];
    if (!item) return;
    measureStage();
    state.base = computeBase(item.width, item.height);
    placeEl(state.activeEl, state.base);
    state.zoom = 1;
    state.tx = 0;
    state.ty = 0;
    flushTransform();
  }

  /* ============================ 切换 ============================ */

  function animateOpen(trigger) {
    if (!canAnimate() || !trigger || !state.base || !state.activeEl) return;
    var rect = stageRectOf(trigger);
    if (!rect) return;
    try {
      var img = state.activeEl;
      var from = transformForRect(rect, state.base);
      // 先把 inline 起始 transform 写好，WAAPI 首帧下发合成器前先按起始位置画，不会先画中心帧
      img.style.transform = from;
      var self = img.animate([
        { transform: from },
        { transform: IDENTITY }
      ], { duration: OPEN_MS, easing: EASE, fill: 'forwards' });
      state.openAnim = self;
      var settleOpen = function () {
        if (state.openAnim !== self) return;
        state.openAnim = null;
        if (!state.closing) cleanupSettledImgAnims(img, '');
        if (state.needRelayout && state.open && !state.closing && !state.navAnim && !state.dragging) {
          state.needRelayout = false;
          relayoutActive();
        }
      };
      if (self && self.finished && typeof self.finished.then === 'function') {
        self.finished.then(settleOpen, function () {});
      }
      setTimeout(settleOpen, OPEN_MS + 80);

      if (els.backdrop && typeof els.backdrop.animate === 'function') {
        var bAnim = els.backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OPEN_MS - 60, easing: 'ease-out', fill: 'forwards' });
        if (bAnim && bAnim.finished) {
          bAnim.finished.then(function () {
            try { bAnim.cancel(); } catch (e) { /* ignore */ } // backdrop CSS opacity 默认 1，与终态一致
          }, function () {});
        }
      }
    } catch (err) {
      if (state.activeEl) state.activeEl.style.transform = '';
      state.openAnim = null;
    }
  }

  // 跟手拖动中途松手但不足切换阈值：从当前 inline 位置弹回原位（不跳回中心再弹）
  function snapBackActive() {
    var el = state.activeEl;
    if (!el || !state.base || !state.open || state.closing) return;
    var visual = stageRectOf(el);
    var from = (visual && state.base) ? transformForRect(visual, state.base) : (el.style.transform || IDENTITY);
    cancelSnapAnim();
    el.style.transform = from;
    if (!canAnimate()) {
      el.style.transform = '';
      if (state.needRelayout) { state.needRelayout = false; relayoutActive(); }
      return;
    }
    try {
      var self = el.animate([
        { transform: from },
        { transform: IDENTITY }
      ], { duration: 200, easing: TRACK_EASE, fill: 'forwards' });
      state.snapAnim = self;
      var done = function () {
        if (state.snapAnim !== self) return;
        state.snapAnim = null;
        if (!state.closing && !state.dragging) cleanupSettledImgAnims(el, '');
        if (state.needRelayout && state.open && !state.closing && !state.dragging && !state.navAnim) {
          state.needRelayout = false;
          relayoutActive();
        }
      };
      if (self.finished && typeof self.finished.then === 'function') self.finished.then(done, function () {});
      setTimeout(done, 260);
    } catch (err) {
      el.style.transform = '';
      state.snapAnim = null;
    }
  }

  // 同步轨道滑动（执行前提：item 尺寸已知、newEl 位图已解码）：纯位移、无透明度交叉淡化
  function runSwitch(next, dir, item) {
    if (!state.open || state.closing) return;
    var total = state.items.length;
    if (!total) return;
    next = ((next % total) + total) % total;
    if (next === state.index) {
      state.targetIndex = state.index;
      return;
    }

    var oldEl = state.activeEl;
    var newEl = state.spareEl;
    if (!oldEl || !newEl) return;
    var oldBase = state.base;

    // 先捕获旧图此刻在屏幕上的视觉矩形（含跟手位移 / 打开或上一轮滑动中途的位置）
    var visualOld = stageRectOf(oldEl);
    var startOldTransform = oldBase ? transformForRect(visualOld, oldBase) : (oldEl.style.transform || IDENTITY);
    var curX = (visualOld && oldBase)
      ? ((visualOld.left + visualOld.width / 2) - (oldBase.left + oldBase.width / 2))
      : 0;
    curX = Math.round(curX);

    // 先清理旧动画，再把 inline 钉回起始视觉位置（顺序不可反：settleNav 不动 activeEl inline，保险起见最后再写一次）
    if (state.dragging) {
      state.dragging = false;
    }
    freezeActiveInline();
    try {
      if (typeof oldEl.getAnimations === 'function') oldEl.getAnimations().forEach(cancelAnim);
    } catch (err) { /* ignore */ }

    var dims = itemDims(item);
    state.index = next;
    state.targetIndex = next;
    state.zoom = 1;
    state.tx = 0;
    state.ty = 0;
    state.zoomClassOn = false;
    state.mouseDrag = null;
    state.dragOffset = 0;
    if (dlg) dlg.classList.remove('is-zoomed', 'is-dragging');

    measureStage();
    var base = computeBase(dims.w, dims.h);
    state.base = base;

    // 新图层起始位：与旧图在同一轨道（差一个视口宽度 S），inline 先写成起点再 display:block
    var S = Math.max(240, Math.round(state.metrics.cw || window.innerWidth || 390));
    var outEnd = 'translate3d(' + Math.round(curX - dir * S) + 'px,0px,0) scale(1,1)';
    var inStart = 'translate3d(' + Math.round(curX + dir * S) + 'px,0px,0) scale(1,1)';

    resetElStyle(newEl);
    placeEl(newEl, base);
    newEl.style.transform = inStart;
    newEl.style.opacity = '1';
    newEl.style.display = 'block';
    setImageSrc(newEl, item); // src 已在 prepareSpareBitmap 中设置并解码，这里相同不再触发重载

    oldEl.style.transform = startOldTransform;
    oldEl.style.opacity = '1';

    state.activeEl = newEl;
    state.spareEl = oldEl;

    if (els.msg) els.msg.hidden = true;
    updateDots();
    preloadAround();

    if (!canAnimate()) {
      hideEl(oldEl);
      newEl.style.transform = '';
      newEl.style.opacity = '';
      return;
    }

    var outAnim = null, inAnim = null;
    try {
      outAnim = oldEl.animate([
        { transform: startOldTransform },
        { transform: outEnd }
      ], { duration: NAV_MS, easing: TRACK_EASE, fill: 'forwards' });
      inAnim = newEl.animate([
        { transform: inStart },
        { transform: IDENTITY }
      ], { duration: NAV_MS, easing: TRACK_EASE, fill: 'forwards' });
    } catch (err) {
      hideEl(oldEl);
      newEl.style.transform = '';
      return;
    }

    var nav = { oldEl: oldEl, newEl: newEl, anims: [outAnim, inAnim] };
    state.navAnim = nav;
    var cleanup = function () {
      if (state.navAnim !== nav) return;
      if (state.navTimer) {
        clearTimeout(state.navTimer);
        state.navTimer = null;
      }
      state.navAnim = null;
      // 先写终态 inline 再 cancel fill:forwards 动画：回退目标就是终态本身，零回跳
      newEl.style.transform = '';
      newEl.style.opacity = '';
      cancelAnim(inAnim);
      hideEl(oldEl);
      cancelAnim(outAnim);
      if (state.needRelayout && state.open && !state.closing && !state.dragging) {
        state.needRelayout = false;
        relayoutActive();
      }
    };
    if (inAnim.finished && typeof inAnim.finished.then === 'function') {
      inAnim.finished.then(cleanup, function () {});
    }
    state.navTimer = setTimeout(cleanup, NAV_MS + 60);
  }

  // 准备备用图层位图：在隐藏状态下换 src 并等 decode，绝不在可见状态显示上一张位图
  function prepareSpareBitmap(item, token, cb) {
    var el = state.spareEl;
    if (!el) { cb(false); return; }
    if (el.getAttribute('src') !== item.src) setImageSrc(el, item);
    el.alt = item.alt || '';
    whenElementImageReady(el, 100).then(function () {
      cb(token === state.navSeq && state.open && !state.closing);
    });
  }

  function goTo(index, dirHint) {
    if (!state.open || state.closing) return;
    var total = state.items.length;
    if (!total) return;
    var next = ((index % total) + total) % total;
    if (next === state.index) {
      state.targetIndex = state.index;
      state.navSeq++;
      snapBackActive();
      return;
    }
    var dir = dirHint || (next > state.targetIndex ? 1 : -1);
    state.targetIndex = next;
    state.navSeq = (state.navSeq || 0) + 1;
    var seq = state.navSeq;

    var item = state.items[next];
    var dims = itemDims(item);

    var afterDims = function () {
      if (seq !== state.navSeq || !state.open || state.closing) return;
      if (next === state.index) { state.targetIndex = state.index; return; }
      prepareSpareBitmap(item, seq, function (ok) {
        if (!ok || seq !== state.navSeq || state.closing) return;
        runSwitch(next, dir, item);
      });
    };

    if (dims.w > 0 && dims.h > 0) {
      // 已有尺寸时仍需等备用图 decode（Promise 微任务，几毫秒内完成），进入异步段前先冻结当前图位置不丢失
      freezeActiveInline();
      afterDims();
      return;
    }

    loadItemDims(item).then(afterDims);
  }

  function step(delta) {
    if (!state.open || state.closing) return;
    if (state.items.length <= 1) return;
    goTo(state.targetIndex + delta, delta);
  }

  /* ============================ 缩放 / 平移 ============================ */

  function clampPan() {
    if (!state.base) return;
    var cw = state.metrics.cw || window.innerWidth || 1024;
    var ch = state.metrics.ch || window.innerHeight || 768;
    var maxX = Math.max(0, (state.base.width * state.zoom - cw) / 2);
    var maxY = Math.max(0, (state.base.height * state.zoom - ch) / 2);
    state.tx = clamp(state.tx, -maxX, maxX);
    state.ty = clamp(state.ty, -maxY, maxY);
  }

  function setZoom(z, pointX, pointY, syncFlush) {
    if (!state.base || !state.activeEl) return;
    var cw = state.metrics.cw || window.innerWidth || 1024;
    var ch = state.metrics.ch || window.innerHeight || 768;
    var base = state.base;
    var cx = base.left + base.width / 2;
    var cy = base.top + base.height / 2;
    var px = typeof pointX === 'number' ? pointX : cw / 2;
    var py = typeof pointY === 'number' ? pointY : ch / 2;
    var z1 = clamp(z, 1, MAX_ZOOM);
    var dx = (px - cx - state.tx) / state.zoom;
    var dy = (py - cy - state.ty) / state.zoom;
    state.zoom = z1;
    if (z1 <= 1) {
      state.zoom = 1;
      state.tx = 0;
      state.ty = 0;
    } else {
      state.tx = px - cx - dx * z1;
      state.ty = py - cy - dy * z1;
      clampPan();
    }
    if (syncFlush !== false) flushTransform();
    else scheduleTransform();
  }

  function toggleZoomAt(clientX, clientY) {
    if (!state.base || !state.activeEl) return;
    var p = toStagePoint(clientX, clientY);
    if (state.zoom > 1) setZoom(1, p.x, p.y, true);
    else setZoom(TOGGLE_ZOOM, p.x, p.y, true);
  }

  function registerTap(clientX, clientY) {
    var now = Date.now();
    if (now - state.lastTapTime < DOUBLE_TAP_MS &&
        Math.abs(clientX - state.lastTapX) < DOUBLE_TAP_DIST &&
        Math.abs(clientY - state.lastTapY) < DOUBLE_TAP_DIST) {
      state.lastTapTime = 0;
      state.suppressClickUntil = now + 350;
      toggleZoomAt(clientX, clientY);
    } else {
      state.lastTapTime = now;
      state.lastTapX = clientX;
      state.lastTapY = clientY;
    }
  }

  function touchDist(a, b) {
    var dx = a.clientX - b.clientX;
    var dy = a.clientY - b.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function touchMid(a, b) {
    return toStagePoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  }

  /* ============================ 打开 / 关闭 ============================ */

  // 同步打开（dims 已确定），同一 task 内完成 showModal、定位、设图、FLIP，避免首帧闪
  function openNow(items, index, trigger, group) {
    if (!items || !items.length || !document.body || state.open) return;
    var d = ensureDialog();

    state.items = items;
    state.index = clamp(index || 0, 0, items.length - 1);
    state.targetIndex = state.index;
    state.trigger = trigger && trigger.nodeType === 1 ? trigger : null;
    state.group = group || null;
    state.open = true;
    state.closing = false;
    state.zoom = 1;
    state.tx = 0;
    state.ty = 0;
    state.zoomClassOn = false;
    state.savedScrollY = window.scrollY || window.pageYOffset || 0;
    state.touchMode = '';
    state.mouseDrag = null;
    state.dragging = false;
    state.dragOffset = 0;
    state.snapAnim = null;
    state.navAnim = null;
    state.openAnim = null;
    state.navSeq = 0;
    state.needRelayout = false;
    state.lastTapTime = 0;

    resetElStyle(els.imgA);
    resetElStyle(els.imgB);
    dotsCount = -1;
    els.msg.hidden = true;

    document.documentElement.classList.add('lightbox-open');

    if (typeof d.showModal === 'function') {
      try {
        if (!d.open) d.showModal();
      } catch (err) {
        d.setAttribute('open', '');
        d.classList.add('lightbox-fallback');
      }
    } else {
      d.setAttribute('open', '');
      d.classList.add('lightbox-fallback');
    }

    // showModal 之后再测量舞台真实尺寸，仍属同一同步 task，不会画出中间态
    measureStage();
    var item = state.items[state.index];
    var dims = itemDims(item);
    state.base = computeBase(dims.w || 4, dims.h || 3);
    state.activeEl = els.imgA;
    state.spareEl = els.imgB;
    placeEl(state.activeEl, state.base);
    state.activeEl.style.display = 'block';
    setImageSrc(state.activeEl, item);

    updateDots();
    preloadAround();
    animateOpen(state.trigger);
    focusElement(els.close);
  }

  function open(items, index, trigger, group) {
    if (!items || !items.length || !document.body || state.open) return;
    var idx = clamp(index || 0, 0, items.length - 1);
    var item = items[idx];
    var dims = itemDims(item);
    if (dims.w > 0 && dims.h > 0) {
      openNow(items, idx, trigger, group);
      return;
    }
    // 目标图尺寸未知（例如首页 +N 直接指向隐藏的第 4 张）：先预载尺寸再一次性打开
    state.openSeq = (state.openSeq || 0) + 1;
    var seq = state.openSeq;
    loadItemDims(item).then(function () {
      if (seq !== state.openSeq || state.open) return;
      openNow(items, idx, trigger, group);
    });
  }

  function close() {
    if (!state.open || state.closing) return;
    if (state.rafId) {
      var cancelRaf = window.cancelAnimationFrame || clearTimeout;
      cancelRaf(state.rafId);
      state.rafId = 0;
    }
    // 只在跟手拖动或缩放平移态落盘 transform，避免清掉 open/snap 已写入的 inline 起始变换
    if (state.dragging) flushDragTransform();
    else if (state.zoom !== 1 || state.tx !== 0 || state.ty !== 0) flushTransform();

    var img = state.activeEl;
    var base = state.base;
    var returnEl = resolveReturnTrigger();
    // 在取消任何动画前读取真实视觉位置（涵盖跟手拖动偏移、切换中途、缩放、打开中途）
    var visual = img ? stageRectOf(img) : null;
    var startTransform = (visual && base) ? transformForRect(visual, base) : (img && img.style.transform ? img.style.transform : IDENTITY);
    var targetRect = returnEl ? stageRectOf(returnEl) : null;
    var ch = state.metrics.ch || window.innerHeight || 800;
    // 目标缩略图在可视区内：FLIP 缩回缩略图位置，尾段同步淡出到 0（由底层缩略图无缝接棒）；
    // 目标缩略图不在可视区：保持当前位置，整段随遮罩一起淡出到 0，杜绝末帧满不透明硬切消失。
    var canReturnToThumb = !!(targetRect && base && targetRect.top > 64 && targetRect.bottom < ch - 40);
    var endTransform = canReturnToThumb ? transformForRect(targetRect, base) : (img && img.style.transform ? img.style.transform : IDENTITY);
    var closeDuration = canReturnToThumb ? CLOSE_MS : 200;

    state.dragging = false;
    state.touchMode = '';
    state.mouseDrag = null;
    settleNav();
    cancelOpenAnim();
    cancelSnapAnim();
    state.navSeq++;
    state.openSeq++;

    if (canAnimate() && img && base) {
      state.closing = true;
      if (dlg) {
        dlg.classList.add('is-closing');
        dlg.classList.remove('is-zoomed', 'is-dragging');
      }
      // 关键：先把起始变换写到 inline，并给 WAAPI 设 fill:forwards ——
      // 保证首帧（合成器未接管前）和末帧（动画结束后、dlg.close() 前）都不会回跳。
      img.style.opacity = '1';
      img.style.transform = startTransform;
      var aImg = null, aBg = null, aOp = null;
      try {
        if (canReturnToThumb) {
          // transform 与 opacity 拆两条 WAAPI：互不干扰，opacity 只在前 65% 保持 1、最后 35% 淡到 0
          aOp = img.animate([
            { opacity: 1, offset: 0 },
            { opacity: 1, offset: 0.65 },
            { opacity: 0, offset: 1 }
          ], { duration: closeDuration, easing: 'ease-in', fill: 'forwards' });
          aImg = img.animate([
            { transform: startTransform },
            { transform: endTransform }
          ], { duration: closeDuration, easing: CLOSE_EASE, fill: 'forwards' });
        } else {
          aImg = img.animate([
            { transform: startTransform, opacity: 1 },
            { transform: endTransform, opacity: 0 }
          ], { duration: closeDuration, easing: 'ease-out', fill: 'forwards' });
        }
        if (els.backdrop && typeof els.backdrop.animate === 'function') {
          aBg = els.backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: closeDuration, easing: 'ease-out', fill: 'forwards' });
        }
      } catch (err) {
        aImg = null;
      }
      state.closeDone = false;
      var done = function () {
        if (state.closeDone) return;
        state.closeDone = true;
        finalizeClose();
      };
      if (aImg && aImg.finished && typeof aImg.finished.then === 'function') {
        aImg.finished.then(done, done);
      }
      state.closeTimer = setTimeout(done, closeDuration + 80);
      return;
    }
    finalizeClose();
  }

  function finalizeClose() {
    if (!state.open && !state.closing) return;
    var returnEl = state.trigger;
    try {
      var candidate = resolveReturnTrigger();
      if (candidate) returnEl = candidate;
    } catch (err) { /* ignore */ }

    state.open = false;
    state.closing = false;

    if (state.closeTimer) {
      clearTimeout(state.closeTimer);
      state.closeTimer = null;
    }
    state.closeDone = true;
    cancelOpenAnim();
    settleNav();

    [els.imgA, els.imgB].forEach(function (img) {
      if (!img) return;
      try {
        if (typeof img.getAnimations === 'function') img.getAnimations().forEach(cancelAnim);
      } catch (err) { /* ignore */ }
      resetElStyle(img);
    });
    if (els.backdrop && typeof els.backdrop.getAnimations === 'function') {
      try { els.backdrop.getAnimations().forEach(cancelAnim); } catch (err) { /* ignore */ }
    }
    if (els.msg) els.msg.hidden = true;

    if (els.dots) {
      while (els.dots.firstChild) els.dots.removeChild(els.dots.firstChild);
      els.dots.hidden = true;
    }
    dotsCount = -1;

    if (dlg) {
      dlg.classList.remove('is-closing', 'is-zoomed', 'is-dragging', 'lightbox-fallback');
      try {
        if (typeof dlg.close === 'function' && dlg.open) dlg.close();
        else dlg.removeAttribute('open');
      } catch (err) {
        try { dlg.removeAttribute('open'); } catch (e2) { /* ignore */ }
      }
    }

    document.documentElement.classList.remove('lightbox-open');

    var savedY = state.savedScrollY;
    try {
      var currentY = window.scrollY || window.pageYOffset || 0;
      if (currentY !== savedY && typeof window.scrollTo === 'function') window.scrollTo(0, savedY);
    } catch (err) { /* ignore */ }

    state.items = [];
    state.index = 0;
    state.targetIndex = 0;
    state.trigger = null;
    state.group = null;
    state.zoom = 1;
    state.tx = 0;
    state.ty = 0;
    state.zoomClassOn = false;
    state.base = null;
    state.activeEl = null;
    state.spareEl = null;
    state.navAnim = null;
    state.openAnim = null;
    state.navSeq = 0;
    state.openSeq = 0;
    state.needRelayout = false;
    state.mouseDrag = null;
    state.touchMode = '';
    state.dragging = false;
    state.dragOffset = 0;
    state.touchMoved = false;
    state.panMoved = false;
    cancelSnapAnim();
    if (state.rafId) {
      var cancelRaf = window.cancelAnimationFrame || clearTimeout;
      cancelRaf(state.rafId);
      state.rafId = 0;
    }

    focusElement(returnEl);
  }

  /* ============================ 全局事件 ============================ */

  function handleClick(e) {
    if (e.defaultPrevented) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    var target = e.target;
    if (!target || target.nodeType !== 1) return;
    if (dlg && dlg.contains(target)) return;

    var trigger = typeof target.closest === 'function' ? target.closest('[data-lightbox-trigger]') : null;
    if (trigger) {
      var group = trigger.closest('[data-lightbox-group]');
      var items = group ? parseGroupImages(group) : [];
      if (!items.length) return;
      var idx = parseInt(trigger.getAttribute('data-index'), 10);
      if (isNaN(idx)) {
        var all = group.querySelectorAll('[data-lightbox-trigger]');
        idx = 0;
        for (var k = 0; k < all.length; k++) {
          if (all[k] === trigger) { idx = k; break; }
        }
      }
      if (idx < 0 || idx >= items.length) idx = 0;
      e.preventDefault();
      e.stopPropagation();
      open(items, idx, trigger, group);
      return;
    }

    if (target.tagName !== 'IMG') return;
    var img = target;
    var article = typeof img.closest === 'function' ? img.closest('.article-body, .post-content') : null;
    if (!article || isExcludedImage(img)) return;
    var anchor = img.closest('a');
    if (anchor && anchor.hasAttribute('download')) return;

    var gallery = collectArticleImages(article);
    var imgIdx = -1;
    for (var i = 0; i < gallery.length; i++) {
      if (gallery[i].el === img) { imgIdx = i; break; }
    }
    if (imgIdx < 0) return;

    e.preventDefault();
    e.stopPropagation();
    open(gallery, imgIdx, img, null);
  }

  function onKeydown(e) {
    if (!state.open || state.closing) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      step(1);
    }
  }

  function onMouseMove(e) {
    if (!state.mouseDrag || !state.open || state.closing) return;
    var drag = state.mouseDrag;
    state.tx = drag.tx + (e.clientX - drag.startX);
    state.ty = drag.ty + (e.clientY - drag.startY);
    clampPan();
    scheduleTransform();
  }

  function onMouseUp() {
    if (!state.mouseDrag) return;
    state.mouseDrag = null;
    flushTransform();
    if (dlg) dlg.classList.remove('is-dragging');
  }

  // 捕获阶段委托：先于 hm-ui 的外链提示与 <a> 默认跳转
  document.addEventListener('click', handleClick, true);
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
})();
