(function () {
  'use strict';
  if (!window.BlogPlugins) return;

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

  window.BlogPlugins.register('likes', {
    mount: function (el, args, ctx) {
      var api = (ctx.config && ctx.config.api) || '';
      var page = el.getAttribute('data-page') || '';
      var btn = el.querySelector('[data-likes-btn]');
      var countEl = el.querySelector('[data-likes-count]');
      if (!api || !page || !btn || !countEl) return;

      var cid = getClientId();
      var liked = false;
      var count = 0;
      var busy = false;

      function paint() {
        countEl.textContent = String(count);
        btn.classList.toggle('is-liked', liked);
        btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
      }

      function request(url, options) {
        return fetch(url, options).then(function (r) {
          return r.json().then(function (data) { return { status: r.status, data: data }; });
        });
      }

      request(api + '?page=' + encodeURIComponent(page) + '&client_id=' + encodeURIComponent(cid), {
        method: 'GET', headers: { 'Accept': 'application/json' }
      }).then(function (res) {
        if (res.status === 200 && res.data && res.data.ok && res.data.data) {
          count = Number(res.data.data.count) || 0;
          liked = !!res.data.data.liked;
          paint();
        } else {
          countEl.textContent = '—';
        }
      }).catch(function () { countEl.textContent = '—'; });

      btn.addEventListener('click', function () {
        if (busy) return;
        busy = true;
        request(api, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ page: page, client_id: cid, action: liked ? 'unlike' : 'like' })
        }).then(function (res) {
          busy = false;
          if (res.status === 200 && res.data && res.data.ok && res.data.data) {
            count = Number(res.data.data.count) || 0;
            liked = !!res.data.data.liked;
            paint();
          } else {
            el.classList.add('is-error');
          }
        }).catch(function () {
          busy = false;
          el.classList.add('is-error');
        });
      });
    }
  });
})();
