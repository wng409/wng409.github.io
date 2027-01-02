// 前台动态点赞（只负责点赞；图片灯箱由 lightbox.js 统一接管，不在此重复实现）
// API 固定 page key：/moments/<id>（动态站首页、/moments 与静态站共享同一份计数）
(function () {
  'use strict';
  if (window.__momentsReady) return;
  window.__momentsReady = true;

  var API = 'https://api.wng409.indevs.in/v1/likes';
  var CID_KEY = 'plugin_likes_cid';
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  var memCid = '';

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    var bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  // 与文章点赞插件共用同一访客身份（localStorage 键 plugin_likes_cid）
  function getClientId() {
    try {
      var stored = localStorage.getItem(CID_KEY);
      if (UUID_RE.test(stored || '')) return stored;
      var id = uuid();
      localStorage.setItem(CID_KEY, id);
      return id;
    } catch (e) {
      if (!memCid) memCid = uuid();
      return memCid;
    }
  }

  function request(url, options) {
    return fetch(url, options).then(function (r) {
      return r.json().then(
        function (data) { return { status: r.status, data: data }; },
        function () { return { status: r.status, data: null }; }
      );
    });
  }

  function paint(btn, count, liked) {
    var countEl = btn.querySelector('.feed-like-count');
    if (countEl) countEl.textContent = String(count);
    btn.classList.toggle('liked', !!liked);
    btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
    btn.dataset.liked = liked ? '1' : '0';
  }

  function markError(btn) {
    btn.classList.add('is-error');
    setTimeout(function () { btn.classList.remove('is-error'); }, 500);
  }

  function initButton(btn) {
    if (!btn || btn.dataset.momentsReady === '1') return;
    btn.dataset.momentsReady = '1';
    var id = btn.getAttribute('data-moment-like');
    if (!id) return;
    var page = '/moments/' + id;
    var cid = getClientId();
    var loaded = false;
    var busy = false;
    btn.dataset.liked = '0';

    function load() {
      if (loaded) return;
      loaded = true;
      request(API + '?page=' + encodeURIComponent(page) + '&client_id=' + encodeURIComponent(cid), {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      }).then(function (res) {
        if (res.status === 200 && res.data && res.data.ok && res.data.data) {
          paint(btn, Number(res.data.data.count) || 0, !!res.data.data.liked);
        } else {
          var countEl = btn.querySelector('.feed-like-count');
          if (countEl) countEl.textContent = '—';
        }
      }).catch(function () {
        var countEl = btn.querySelector('.feed-like-count');
        if (countEl) countEl.textContent = '—';
      });
    }

    btn.addEventListener('click', function () {
      if (busy) return;
      busy = true;
      btn.classList.add('is-loading');
      var liked = btn.dataset.liked === '1';
      var action = liked ? 'unlike' : 'like';
      request(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ page: page, client_id: cid, action: action })
      }).then(function (res) {
        busy = false;
        btn.classList.remove('is-loading');
        if (res.status === 200 && res.data && res.data.ok && res.data.data) {
          // 以服务端返回值为准（5 分钟窗口内重复请求会返回原状态）
          paint(btn, Number(res.data.data.count) || 0, !!res.data.data.liked);
        } else {
          markError(btn);
        }
      }).catch(function () {
        busy = false;
        btn.classList.remove('is-loading');
        markError(btn);
      });
    });

    // 首次进入视口再拉取计数；无 IntersectionObserver 时立即拉取
    if (typeof IntersectionObserver === 'function') {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            io.unobserve(entry.target);
            load();
          }
        });
      });
      io.observe(btn);
    } else {
      load();
    }
  }

  function initAll() {
    var buttons = document.querySelectorAll('[data-moment-like]');
    Array.prototype.forEach.call(buttons, initButton);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }
})();
