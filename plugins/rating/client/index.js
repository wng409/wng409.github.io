(function () {
  'use strict';
  if (!window.BlogPlugins) return;

  function readCsrf() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? (meta.getAttribute('content') || '') : '';
  }

  window.BlogPlugins.register('rating', {
    mount: function (el, args, ctx) {
      if (ctx.isStatic || ctx.isPrivate) return; // 静态站为服务端烘焙只读评分
      var postId = Number(el.getAttribute('data-post-id') || ctx.postId);
      if (!Number.isInteger(postId) || postId <= 0) return;
      var api = (ctx.config && ctx.config.api) || '/api/plugins/ratings';
      var starsEl = el.querySelector('[data-rating-stars]');
      var metaEl = el.querySelector('[data-rating-meta]');
      if (!starsEl || !metaEl) return;

      var state = { count: 0, average: 0, myScore: null };
      var busy = false;

      function render() {
        starsEl.textContent = '';
        var rounded = state.myScore || Math.round(Number(state.average) || 0);
        var interactive = !!ctx.isLoggedIn;
        for (var i = 1; i <= 5; i++) {
          var node;
          if (interactive) {
            node = document.createElement('button');
            node.type = 'button';
            node.setAttribute('aria-label', '评 ' + i + ' 星');
            node.addEventListener('click', (function (score) {
              return function () { submit(score); };
            })(i));
          } else {
            node = document.createElement('span');
          }
          node.className = 'plugin-rating-star' + (i <= rounded ? ' is-on' : '');
          node.textContent = i <= rounded ? '★' : '☆';
          starsEl.appendChild(node);
        }
        starsEl.classList.toggle('is-interactive', interactive);

        var text = state.count > 0
          ? '平均 ' + Number(state.average).toFixed(1) + ' 分 · ' + state.count + ' 人评分'
          : '暂无评分';
        if (state.myScore) text += ' · 我的评分 ' + state.myScore + ' 星';
        if (!ctx.isLoggedIn) text += ' · 登录后可评分';
        metaEl.textContent = '';
        metaEl.appendChild(document.createTextNode(text));
        if (!ctx.isLoggedIn) {
          metaEl.appendChild(document.createTextNode(' '));
          var a = document.createElement('a');
          a.href = '/admin/login';
          a.textContent = '去登录';
          metaEl.appendChild(a);
        }
      }

      function apply(summary) {
        if (!summary || typeof summary !== 'object') return;
        state.count = Number(summary.count) || 0;
        state.average = Number(summary.average) || 0;
        state.myScore = summary.myScore ? Number(summary.myScore) : null;
        render();
      }

      function load() {
        fetch(api + '?postId=' + encodeURIComponent(postId), {
          credentials: 'same-origin', headers: { 'Accept': 'application/json' }
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) apply(data.data);
        }).catch(function () { metaEl.textContent = '评分加载失败'; });
      }

      function submit(score) {
        if (busy) return;
        if (!ctx.isLoggedIn) { render(); return; }
        var csrf = readCsrf();
        if (!csrf) { metaEl.textContent = '页面凭证已失效，请刷新重试'; return; }
        busy = true;
        fetch(api, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'Accept': 'application/json' },
          body: JSON.stringify({ postId: postId, score: score })
        }).then(function (r) {
          return r.json().then(function (data) { return { status: r.status, data: data }; });
        }).then(function (res) {
          busy = false;
          var data = res.data || {};
          if (res.status === 200 && data.ok) { apply(data.data); return; }
          if (res.status === 401) { ctx.isLoggedIn = false; render(); return; }
          if (res.status === 403 && data.code === 'ACCOUNT_SETUP_REQUIRED') {
            metaEl.textContent = (data.error || '请先完成账号初始化') + '（前往 /admin/profile）';
            return;
          }
          metaEl.textContent = data.error || '评分失败，请稍后再试';
        }).catch(function () {
          busy = false;
          metaEl.textContent = '网络异常，请稍后再试';
        });
      }

      render();
      load();
    }
  });
})();
