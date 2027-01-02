/* 文章详情页：分享海报弹窗（Canvas 手绘）+ 分享链接生成
 * 依赖：/vendor/qrcode-generator.js（先于本脚本加载）、页面内 #post-share-data JSON 数据块
 * 说明：分享 URL 不写死域名，由 location.origin + data.urlPath 生成，
 *      使动态站 / GitHub Pages / blog.wng409.indevs.in 镜像分别得到各自域名。
 */
(function () {
  'use strict';

  var dataEl = document.getElementById('post-share-data');
  var overlay = document.getElementById('posterOverlay');
  if (!dataEl || !overlay) return;

  var POST;
  try {
    POST = JSON.parse(dataEl.textContent || '{}');
  } catch (e) {
    POST = {};
  }

  var btnOpen = document.getElementById('openShare');
  var btnClose = document.getElementById('posterClose');
  var previewBox = document.getElementById('posterPreview');
  var btnCopy = document.getElementById('btnCopy');
  var btnSave = document.getElementById('btnSave');
  var copyLabel = document.getElementById('copyLabel');
  var copyIcon = document.getElementById('copyIcon');
  if (!btnOpen || !previewBox || !btnCopy || !btnSave) return;

  function buildShareUrl(d) {
    var urlPath = String((d && d.urlPath) || '');
    var origin = (window.location.origin && window.location.origin !== 'null')
      ? window.location.origin
      : window.location.href;
    if (urlPath) {
      try { return new URL(urlPath, origin).href; } catch (e) { /* fallthrough */ }
    }
    return window.location.href.split('#')[0].split('?')[0];
  }

  var shareUrl = buildShareUrl(POST);

  /* 许可卡片里的文章链接：相对 href 无 JS 也能双域名使用，这里补成当前域名的绝对地址 */
  var shareUrlNodes = document.querySelectorAll('[data-share-url]');
  Array.prototype.forEach.call(shareUrlNodes, function (node) {
    if (node.tagName === 'A') node.setAttribute('href', shareUrl);
    node.textContent = shareUrl;
  });

  /* ============================================================
     海报 Canvas 绘制（850 宽 / 2 倍图；强调色固定为鸿蒙蓝 #0a59f7）
     ============================================================ */
  var FONT = "'HarmonyOS_Sans', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";

  function readHmBlue() {
    var el = document.createElement('div');
    el.style.cssText = 'color: var(--hm-blue, #0a59f7); display: none;';
    document.body.appendChild(el);
    var color = getComputedStyle(el).color;
    el.remove();
    return color || '#0a59f7';
  }

  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function wrapText(ctx, text, maxWidth) {
    var lines = [];
    var line = '';
    var chars = Array.from(String(text || ''));
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (ch === '\n') {
        if (line) lines.push(line);
        line = '';
        continue;
      }
      if (line && ctx.measureText(line + ch).width > maxWidth) {
        lines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  function ellipsis(ctx, text, maxWidth) {
    var s = String(text || '');
    if (ctx.measureText(s).width <= maxWidth) return s;
    var out = s;
    while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1);
    return out + '…';
  }

  function formatDate(s) {
    var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[1] + '.' + m[2] + '.' + m[3] : String(s || '');
  }

  /* qrcode-generator → 200×200 临时画布（白底黑块，四边各留 1 模块） */
  function makeQrCanvas(text, size) {
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount();
    var margin = 1;
    var total = n + margin * 2;
    var cv = document.createElement('canvas');
    cv.width = cv.height = size;
    var c = cv.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, size, size);
    var cell = size / total;
    c.fillStyle = '#000000';
    for (var r = 0; r < n; r++) {
      for (var col = 0; col < n; col++) {
        if (qr.isDark(r, col)) {
          var x = (col + margin) * cell;
          var y = (r + margin) * cell;
          c.fillRect(Math.round(x), Math.round(y), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
    return cv;
  }

  function drawPoster(o) {
    var title = o.title, author = o.author, description = o.description;
    var pubDate = o.pubDate, siteTitle = o.siteTitle, primary = o.primary, qrCanvas = o.qrCanvas;
    var SCALE = 2;
    var W = 425 * SCALE;          // 850
    var PAD = 48;
    var LOGO = 44;
    var MAX_TEXT = 754;
    var TITLE_SIZE = 48, TITLE_LH = 60;
    var DESC_SIZE = 28, DESC_LH = 50, DESC_W = 722, DESC_MAX_LINES = 6;

    /* 测量标题 / 描述行数 */
    var m = document.createElement('canvas').getContext('2d');
    m.font = '700 ' + TITLE_SIZE + 'px ' + FONT;
    var titleLines = wrapText(m, title, MAX_TEXT);
    m.font = DESC_SIZE + 'px ' + FONT;
    var descLines = description ? wrapText(m, description, DESC_W).slice(0, DESC_MAX_LINES) : [];

    /* 高度：128(顶部条) + 48 + 标题 + 32 + 描述/16 + 32 + 160 + 24 */
    var topH = 64 * SCALE;
    var descH = descLines.length * DESC_LH;
    var H = topH + PAD
      + titleLines.length * TITLE_LH + 32
      + (description ? descH : 16) + 32
      + 160 + 24;

    var cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    var ctx = cv.getContext('2d');

    /* 0 圆角裁切：整张海报按圆角裁切后再绘制，导出 PNG 四角保留透明（与弹窗预览 border-radius 对齐；
       2 倍图取 12px × SCALE = 24px，画布初始透明，圆角外不填色） */
    var RADIUS = 12 * SCALE;
    ctx.save();
    roundRect(ctx, 0, 0, W, H, RADIUS);
    ctx.clip();

    /* 1 白底（海报恒为白底，不随深色模式变暗；仅填充圆角内区域） */
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    /* 2 装饰圆：鸿蒙蓝 10% */
    ctx.save();
    ctx.globalAlpha = .1;
    ctx.fillStyle = primary;
    ctx.beginPath(); ctx.arc(800, 50, 150, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(20, H - 20, 100, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    /* 3 顶部区：鸿蒙蓝 20% */
    ctx.save();
    ctx.globalAlpha = .2;
    ctx.fillStyle = primary;
    ctx.fillRect(0, 0, W, topH);
    ctx.restore();

    /* 4 顶部信息条：白色 76% */
    var barH = 64 * SCALE;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.76)';
    ctx.fillRect(0, 0, W, barH);

    /* 日期：右对齐 x=802 */
    var dateStr = formatDate(pubDate);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(31, 41, 55, 0.68)';
    ctx.font = '22px ' + FONT;
    var dateW = dateStr ? ctx.measureText(dateStr).width : 0;
    if (dateStr) ctx.fillText(dateStr, 802, barH / 2);

    /* 站点 logo：内嵌图标库 fa-code（Font Awesome 6 Free Solid） */
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = primary;
    ctx.font = '900 48px "Font Awesome 6 Free"';
    ctx.fillText('\uf121', PAD + LOGO / 2, barH / 2 + 2);
    ctx.restore();

    /* 站点名 */
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1f2937';
    ctx.font = '700 32px ' + FONT;
    var siteX = PAD + LOGO + 16;
    var siteMaxW = MAX_TEXT - (siteX - PAD) - (dateW > 0 ? dateW + 32 : 0);
    ctx.fillText(ellipsis(ctx, siteTitle, siteMaxW), siteX, barH / 2);

    /* 5 标题 */
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#111827';
    ctx.font = '700 ' + TITLE_SIZE + 'px ' + FONT;
    var y = topH + PAD;
    for (var i = 0; i < titleLines.length; i++) {
      ctx.fillText(titleLines[i], PAD, y);
      y += TITLE_LH;
    }
    y += 20;

    /* 6 描述：左侧 8px 竖条 + 28px 正文，最多 6 行 */
    if (description) {
      ctx.fillStyle = '#e5e7eb';
      roundRect(ctx, PAD, y - 16, 8, descH + 16, 4);
      ctx.fill();
      ctx.fillStyle = '#4b5563';
      ctx.font = DESC_SIZE + 'px ' + FONT;
      for (var j = 0; j < descLines.length; j++) {
        ctx.fillText(descLines[j], 80, y);
        y += DESC_LH;
      }
    } else {
      y += 16;
    }
    y += 16;

    /* 7 分割线 */
    ctx.beginPath();
    ctx.strokeStyle = '#f3f4f6';
    ctx.lineWidth = 2;
    ctx.moveTo(PAD, y);
    ctx.lineTo(802, y);
    ctx.stroke();
    y += 16;

    /* 8 底部：头像（root 管理员用站点设置头像，其余首字头像）+ 作者 + 二维码 */
    var Z = y;
    var tt = Z + 16;
    var initial = (Array.from(String(author || '匿').trim())[0] || '匿').toUpperCase();
    var avatarImg = o.avatarImg || null;

    if (avatarImg) {
      // 站点头像：独立样式，仅圆形裁切头像图片本身，不画主题色外圈/底色（居中铺满 object-fit: cover）
      ctx.save();
      ctx.beginPath();
      ctx.arc(112, tt + 64, 58, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      var iw = avatarImg.naturalWidth || avatarImg.width || 1;
      var ih = avatarImg.naturalHeight || avatarImg.height || 1;
      var side = Math.min(iw, ih);
      var sx = (iw - side) / 2;
      var sy = (ih - side) / 2;
      ctx.drawImage(avatarImg, sx, sy, side, side, 54, tt + 6, 116, 116);
      ctx.restore();
    } else {
      ctx.save();
      ctx.globalAlpha = .10;
      ctx.fillStyle = primary;
      ctx.beginPath(); ctx.arc(112, tt + 64, 68, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(112, tt + 64, 58, 0, Math.PI * 2);
      ctx.fillStyle = primary;
      ctx.fill();

      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 54px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initial, 112, tt + 67);
      ctx.restore();
    }

    var tx = PAD + 160;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#9ca3af';
    ctx.font = '24px ' + FONT;
    ctx.fillText('作者', tx, tt + 24);
    ctx.fillStyle = '#1f2937';
    ctx.font = '700 40px ' + FONT;
    ctx.fillText(ellipsis(ctx, author, 626 - tx), tx, tt + 72);

    /* 二维码白卡 128×128 */
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.05)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 4;
    roundRect(ctx, 674, Z, 128, 128, 12);
    ctx.fill();
    ctx.restore();

    ctx.drawImage(qrCanvas, 682, Z + 8, 112, 112);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#9ca3af';
    ctx.font = '20px ' + FONT;
    ctx.fillText('扫码阅读文章', 738, Z + 140);

    ctx.restore();   // 结束圆角裁切
    return cv.toDataURL('image/png');
  }

  async function ensureFonts() {
    if (!document.fonts || !document.fonts.load) return;
    try {
      await Promise.all([
        document.fonts.load('900 48px "Font Awesome 6 Free"', '\uf121'),
        document.fonts.load('700 48px "HarmonyOS_Sans"', POST.title || ''),
        document.fonts.load('400 28px "HarmonyOS_Sans"', POST.description || ''),
        document.fonts.load('700 32px "HarmonyOS_Sans"', POST.siteTitle || '')
      ]);
      await document.fonts.ready;
    } catch (e) { /* 字体加载失败退回系统字体 */ }
  }

  function loadAvatarImage(src) {
    return new Promise(function (resolve) {
      if (!src) { resolve(null); return; }
      try {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { resolve(null); };
        img.src = src;
      } catch (e) { resolve(null); }
    });
  }

  async function generatePoster() {
    await ensureFonts();
    var primary = readHmBlue();
    var qrCanvas = makeQrCanvas(shareUrl, 200);
    // root 管理员作者：加载站点设置头像渲染到海报（加载失败自动回退首字头像）
    var avatarImg = null;
    if (POST.authorIsRoot && POST.avatar) {
      avatarImg = await loadAvatarImage(POST.avatar);
    }
    return drawPoster({
      title: POST.title || '',
      author: POST.author || '匿名',
      description: POST.description || '',
      pubDate: POST.pubDate || '',
      siteTitle: POST.siteTitle || 'TechBlog',
      primary: primary,
      qrCanvas: qrCanvas,
      avatarImg: avatarImg
    });
  }

  /* ============================================================
     弹窗交互
     ============================================================ */
  var posterUrl = null;
  var lastFocus = null;
  var copiedTimer = null;

  function showLoading() {
    previewBox.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'poster-loading';
    box.innerHTML = '<div class="poster-spinner" aria-hidden="true"></div><span>正在生成海报…</span>';
    previewBox.appendChild(box);
  }

  function showError() {
    previewBox.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'poster-loading';
    box.textContent = '海报生成失败，请重试';
    previewBox.appendChild(box);
  }

  function showPoster(url) {
    previewBox.innerHTML = '';
    var img = document.createElement('img');
    img.alt = '文章分享海报';
    img.src = url;
    previewBox.appendChild(img);
  }

  function setCopied(flag) {
    clearTimeout(copiedTimer);
    btnCopy.classList.toggle('is-copied', flag);
    if (copyLabel) copyLabel.textContent = flag ? '已复制' : '复制链接';
    if (copyIcon) copyIcon.className = flag ? 'fas fa-check' : 'fas fa-link';
    if (flag) copiedTimer = setTimeout(function () { setCopied(false); }, 2000);
  }

  async function openModal() {
    lastFocus = document.activeElement;
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');
    posterUrl = null;
    btnSave.disabled = true;
    setCopied(false);
    showLoading();
    if (btnClose) btnClose.focus();

    try {
      var url = await generatePoster();
      posterUrl = url;
      showPoster(url);
      btnSave.disabled = false;
    } catch (err) {
      console.error('Failed to generate poster:', err);
      showError();
    }
  }

  function closeModal() {
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-open');
    setCopied(false);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  async function copyLink() {
    var ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(shareUrl);
        ok = true;
      }
    } catch (e) { /* fallthrough */ }
    if (!ok) {
      try {
        var ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (e) { ok = false; }
    }
    return ok;
  }

  btnOpen.addEventListener('click', openModal);
  if (btnClose) btnClose.addEventListener('click', closeModal);
  overlay.addEventListener('click', function (e) { if (e.target === overlay) closeModal(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && overlay.classList.contains('is-open')) closeModal();
  });

  btnCopy.addEventListener('click', async function () {
    var ok = await copyLink();
    if (ok) {
      setCopied(true);
    } else if (copyLabel) {
      copyLabel.textContent = '复制失败';
      setTimeout(function () { setCopied(false); }, 1500);
    }
  });

  btnSave.addEventListener('click', function () {
    if (!posterUrl) return;
    var a = document.createElement('a');
    a.href = posterUrl;
    a.download = 'poster-' + String(POST.title || 'post').replace(/[\\/:*?"<>|\s]+/g, '-') + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
})();
