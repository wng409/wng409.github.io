(function () {
  'use strict';
  if (!window.BlogPlugins) return;

  function readCsrf() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? (meta.getAttribute('content') || '') : '';
  }

  window.BlogPlugins.register('vote', {
    mount: function (el, args, ctx) {
      if (ctx.isStatic || ctx.isPrivate) return; // 静态站为服务端烘焙只读结果；私密文章不支持投票
      var pollKey = el.getAttribute('data-poll-key') || '';
      var api = (ctx.config && ctx.config.api) || '/api/plugins/votes';
      var optionEls = el.querySelectorAll('.plugin-vote-option[data-option-key]');
      if (!pollKey || optionEls.length === 0) return;

      var totalEl = el.querySelector('[data-vote-total]');
      var hintEl = el.querySelector('[data-vote-hint]');
      var state = { counts: Object.create(null), total: 0, myVote: null };
      var busy = false;

      function setHint(text, href) {
        if (!hintEl) return;
        hintEl.textContent = '';
        if (text) hintEl.appendChild(document.createTextNode(text));
        if (href) {
          if (hintEl.childNodes.length) hintEl.appendChild(document.createTextNode(' '));
          var a = document.createElement('a');
          a.href = href;
          a.textContent = '前往处理';
          a.rel = 'noopener';
          hintEl.appendChild(a);
        }
      }

      function render() {
        Array.prototype.forEach.call(optionEls, function (li) {
          var key = li.getAttribute('data-option-key');
          var n = Number(state.counts[key] || 0);
          var countEl = li.querySelector('[data-option-count]');
          if (countEl) countEl.textContent = String(n);
          li.classList.toggle('is-selected', !!state.myVote && state.myVote === key);
        });
        if (totalEl) totalEl.textContent = '共 ' + Number(state.total || 0) + ' 票';
        if (!ctx.isLoggedIn) {
          setHint('登录后参与投票', '/admin/login');
        } else if (state.myVote) {
          setHint('已投票，点击其它选项可改票');
        } else {
          setHint('点击选项投票');
        }
      }

      function apply(data) {
        if (!data || typeof data !== 'object') return;
        state.counts = Object.create(null);
        var counts = data.counts || {};
        Object.keys(counts).forEach(function (k) {
          state.counts[k] = Number(counts[k]) || 0;
        });
        state.total = Number(data.total) || 0;
        state.myVote = typeof data.myVote === 'string' ? data.myVote : null;
        render();
      }

      function load() {
        var url = api + '?postId=' + encodeURIComponent(ctx.postId) + '&pollKey=' + encodeURIComponent(pollKey);
        fetch(url, { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
          .then(function (r) { return r.json(); })
          .then(function (data) { if (data && data.ok) apply(data.data); })
          .catch(function () { /* 静默降级，保留服务端占位 */ });
      }

      function cast(optionKey) {
        if (busy) return;
        if (!ctx.isLoggedIn) { setHint('登录后参与投票', '/admin/login'); return; }
        var csrf = readCsrf();
        if (!csrf) { setHint('页面凭证已失效，请刷新重试'); return; }
        busy = true;
        fetch(api, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'Accept': 'application/json' },
          body: JSON.stringify({ postId: ctx.postId, pollKey: pollKey, optionKey: optionKey })
        }).then(function (r) {
          return r.json().then(function (data) { return { status: r.status, data: data }; });
        }).then(function (res) {
          busy = false;
          var data = res.data || {};
          if (res.status === 200 && data.ok) { apply(data.data); return; }
          if (res.status === 401) { ctx.isLoggedIn = false; setHint('登录后参与投票', '/admin/login'); return; }
          if (res.status === 403 && data.code === 'ACCOUNT_SETUP_REQUIRED') {
            setHint(data.error || '请先完成账号初始化', data.redirect || '/admin/profile');
            return;
          }
          setHint(data.error || '投票失败，请稍后再试');
        }).catch(function () {
          busy = false;
          setHint('网络异常，请稍后再试');
        });
      }

      Array.prototype.forEach.call(optionEls, function (li) {
        li.classList.add('is-clickable');
        li.addEventListener('click', function () { cast(li.getAttribute('data-option-key')); });
      });

      render();
      load();
    }
  });
})();
