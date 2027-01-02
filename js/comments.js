// ============================================================
// 前台文章详情页「评论区」
// ------------------------------------------------------------
// 硬约束（与后台评论管理保持一致）：
//   1. CSP script-src 'self' + script-src-attr 'none'：本文件之外不允许任何内联
//      <script> / onclick，所有交互一律 addEventListener + 事件委托；
//   2. 所有用户数据只用 textContent / 属性赋值渲染，绝不 innerHTML 拼接；
//   3. 提交评论必须从 <meta name="csrf-token"> 读取 Token，放进 x-csrf-token 请求头；
//   4. 未登录时不渲染输入框，只给登录入口。
//
// 数据来源：
//   GET  /api/comments/:postId  → { loggedIn, user, items: [楼中楼树] }
//   POST /api/comments/:postId  → { ok, id, status: approved|pending }
// ============================================================
(function () {
  'use strict';

  // 静态镜像站：export.js 会注入 <script type="application/json" id="static-comments-data">
  // 存在该节点时说明是 SSG 页面：不发起任何 Fetch，直接解析 JSON 复用同一套安全渲染。
  var staticDataEl = document.getElementById('static-comments-data');
  var isStatic = !!staticDataEl;
  var root = document.getElementById(isStatic ? 'static-comment-root' : 'comment-root');
  if (!root) return;

  var postId = isStatic ? '' : (root.getAttribute('data-post-id') || '');
  if (!isStatic && !/^\d+$/.test(postId)) return;

  // 私密文章（/private/* 或 #comment-root[data-private="1"]）：评论始终可用，
  // 不受全局评论模式（关闭 / 严格）影响——服务端已用 id=1 + 内网做权限兜底。
  var isPrivatePage = root.getAttribute('data-private') === '1'
    || /^\/private\//.test(window.location.pathname);

  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  var csrfToken = csrfMeta ? (csrfMeta.getAttribute('content') || '') : '';

  var MAX_LENGTH = 1000;

  var state = {
    loggedIn: false,
    user: null,
    items: [],
    total: 0,             // 服务端 COUNT(*) 的真实总数（列表本身可能截断到 500）
    replyTo: null,        // { id, username }
    submitting: false,
    loading: false
  };

  // ==================== DOM 骨架（全部 createElement） ====================

  var panel = document.createElement('section');
  panel.className = 'comment-panel';
  panel.setAttribute('aria-labelledby', 'commentPanelTitle');

  // 标题直接挂在评论容器上，不再额外包一层 head（避免嵌套白框与多余分割线）
  var title = document.createElement('h2');
  title.className = 'comment-panel-title';
  title.id = 'commentPanelTitle';
  title.textContent = '评论';

  var countEl = document.createElement('span');
  countEl.className = 'comment-count';
  countEl.textContent = '(0)';
  title.appendChild(document.createTextNode(' '));
  title.appendChild(countEl);

  panel.appendChild(title);

  var formWrap = document.createElement('div');
  formWrap.className = 'comment-form-wrap';
  panel.appendChild(formWrap);

  var list = document.createElement('div');
  list.className = 'comment-list';
  list.setAttribute('aria-live', 'polite');
  panel.appendChild(list);

  var empty = document.createElement('div');
  empty.className = 'comment-empty';
  empty.hidden = true;
  empty.textContent = '还没有评论，来说两句吧。';
  panel.appendChild(empty);

  var loadingEl = document.createElement('div');
  loadingEl.className = 'comment-loading';
  loadingEl.textContent = '评论加载中…';
  panel.appendChild(loadingEl);

  root.appendChild(panel);

  // ==================== 工具 ====================

  // 前台统一使用 /js/toast.js 的顶部居中提示，不再在输入框下方渲染提示条
  function notify(type, message) {
    if (typeof window.showToast !== 'function') return;
    var title = type === 'error' ? '错误' : '提示';
    window.showToast(title, message || '', type === 'error' ? 'error' : 'success', null, 'top');
  }

  function setLoading(loading) {
    state.loading = !!loading;
    loadingEl.hidden = !state.loading;
  }

  // SQLite 存的是 UTC（无时区后缀），转换为浏览器本地时间展示
  function formatTime(value) {
    if (!value) return '';
    var iso = String(value).trim();
    if (!iso) return '';
    if (iso.indexOf('T') === -1) iso = iso.replace(' ', 'T');
    // 已带时区后缀（Z / ±HH:MM）时不追加 Z；旧写法只认 Z 与正号，会漏掉负偏移
    if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso)) iso += 'Z';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return String(value);
    try {
      return date.toLocaleString('zh-CN', { hour12: false });
    } catch (e) {
      return date.toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  function roleLabel(role) {
    if (role === 'admin') return '管理员';
    if (role === 'editor') return '编辑';
    return '';
  }

  // 评论区统一展示署名（服务端按 users.display_name 补齐为 displayName），缺省回退用户名
  function displayNameOf(comment) {
    if (!comment) return '匿名';
    return comment.displayName || comment.username || '匿名';
  }

  // root 管理员（users.id=1）评论显示「站长」标签（其他管理员仍显示「管理员」）
  function isRootAuthor(comment) {
    return !!comment && Number(comment.userId) === 1;
  }

  // ==================== 评论管理菜单（⋯，仅动态站渲染） ====================
  // 规则（与服务端 /api/comments/manage 对齐）：
  //   admin（id=1 或 role=admin）：撤回审核 / 禁言 1h·1d·forever / 删除；
  //   评论作者本人：仅删除；主评论已有回复时禁用「删除」并提示联系管理员；
  //   静态镜像站（isStatic）与游客：不渲染任何管理按钮。
  var manageMenuEl = null;
  var manageMenuBtn = null;

  function closeManageMenu() {
    if (manageMenuEl) {
      if (window.HmPopover) window.HmPopover.close(manageMenuEl, { restore: false });
      if (manageMenuEl.parentNode) manageMenuEl.parentNode.removeChild(manageMenuEl);
    }
    manageMenuEl = null;
    if (manageMenuBtn) manageMenuBtn.classList.remove('is-active');
    manageMenuBtn = null;
    document.removeEventListener('click', onDocClickMenu, true);
    document.removeEventListener('keydown', onEscMenu, true);
  }
  function onDocClickMenu(e) {
    if (manageMenuEl && !manageMenuEl.contains(e.target) && manageMenuBtn && !manageMenuBtn.contains(e.target)) {
      closeManageMenu();
    }
  }
  function onEscMenu(e) { if (e.key === 'Escape') closeManageMenu(); }

  function isCommentAdminUser() {
    return !!(state.user && (Number(state.user.id) === 1 || String(state.user.role) === 'admin'));
  }

  function buildManageMenuItems(comment) {
    var items = [];
    if (isCommentAdminUser()) {
      // 自己的评论 / 管理员评论 / 游客评论：不可禁言（与服务端校验一致）
      var canMute = !!comment.userId
        && Number(comment.userId) !== Number(state.user.id)
        && String(comment.role) !== 'admin';
      items.push({ icon: 'fa-clock-rotate-left', text: '撤回审核', tone: 'caution', action: 'repend' });
      items.push({ icon: 'fa-ban', text: '禁言 1 小时', tone: 'caution', action: 'mute', duration: '1h', disabled: !canMute });
      items.push({ icon: 'fa-ban', text: '禁言 1 天', tone: 'caution', action: 'mute', duration: '1d', disabled: !canMute });
      items.push({ icon: 'fa-ban', text: '永久禁言', tone: 'danger', action: 'mute', duration: 'forever', disabled: !canMute });
      items.push({ icon: 'fa-trash-can', text: '删除评论', tone: 'danger', action: 'delete' });
      return items;
    }
    // 作者：仅删除；有回复时禁用（防止级联误删他人回复）
    if (comment.children && comment.children.length) {
      items.push({ icon: 'fa-lock', text: '有回复，请联系管理员删除', disabled: true });
    } else {
      items.push({ icon: 'fa-trash-can', text: '删除评论', tone: 'danger', action: 'delete' });
    }
    return items;
  }

  function openManageMenu(anchorBtn, comment, openEvent) {
    closeManageMenu();
    var menu = document.createElement('ul');
    menu.className = 'comment-menu';
    buildManageMenuItems(comment).forEach(function (it) {
      var li = document.createElement('li');
      li.className = (it.tone === 'danger' ? 'is-danger ' : it.tone === 'caution' ? 'is-caution ' : '') +
        (it.disabled ? 'is-disabled' : '');
      var icon = document.createElement('i');
      icon.className = 'fas ' + it.icon;
      icon.setAttribute('aria-hidden', 'true');
      li.appendChild(icon);
      li.appendChild(document.createTextNode(it.text));
      if (it.disabled) {
        li.setAttribute('aria-disabled', 'true');
      } else {
        li.addEventListener('click', function () {
          closeManageMenu();
          runManageAction(comment, it);
        });
      }
      menu.appendChild(li);
    });
    anchorBtn.parentNode.appendChild(menu);
    manageMenuEl = menu;
    manageMenuBtn = anchorBtn;
    anchorBtn.classList.add('is-active');
    if (window.HmPopover) {
      // 移动端按锚点按钮左右侧简单判断（默认侧优先、遮挡/越界换另一侧，始终在屏幕无裁切区内），不再基于触点；
      // 菜单移到 body 避免祖先裁切，桌面端仍按锚点矩形定位。
      window.HmPopover.open(menu, anchorBtn, {
        openClass: 'is-open',
        restore: false,
        obstacles: ['header', '.mobile-bottom-bar', '.admin-sidebar']
      });
    } else {
      // 旧浏览器兜底：仅在定位脚本缺失时保留原来的向上翻转。
      var rect = menu.getBoundingClientRect();
      if (rect.bottom > window.innerHeight - 12) menu.classList.add('drop-up');
      requestAnimationFrame(function () { menu.classList.add('is-open'); });
    }
    setTimeout(function () {
      document.addEventListener('click', onDocClickMenu, true);
      document.addEventListener('keydown', onEscMenu, true);
    }, 0);
  }

  function manageCommentApi(comment, action, duration) {
    if (!csrfToken) {
      notify('error', '页面已过期，请刷新页面后重试');
      return Promise.resolve();
    }
    var payload = { action: action };
    if (duration) payload.duration = duration;
    return fetch('/api/comments/manage/' + encodeURIComponent(comment.id), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { res: res, data: data };
        });
      })
      .then(function (result) {
        if (result.res.ok && result.data.ok) {
          var msg = action === 'delete' ? '评论已删除'
            : action === 'repend' ? '评论已撤回至后台待审'
            : '该用户已被禁言';
          notify('success', msg);
          return loadComments();
        }
        if (result.res.status === 403 && result.data.code === 'HAS_REPLIES') {
          notify('error', result.data.error || '该评论已有回复，请联系管理员删除');
          return;
        }
        notify('error', (result.data && result.data.error) || '操作失败，请稍后重试');
      })
      .catch(function () {
        notify('error', '网络异常，操作失败');
      });
  }

  function runManageAction(comment, item) {
    var who = comment.displayName || comment.username || '该用户';
    if (item.action === 'delete') {
      var replyN = (comment.children || []).length;
      var desc = '将删除 ' + who + ' 的这条评论' +
        (replyN > 0 ? '，其下 ' + replyN + ' 条回复将一并删除' : '') + '，删除后不可恢复。';
      return confirmDanger(desc, '删除评论', '删除').then(function (ok) {
        if (ok) return manageCommentApi(comment, 'delete');
      });
    }
    if (item.action === 'repend') {
      return confirmNormal('将把 ' + who + ' 的这条评论打回待审核，前台立即隐藏，可在后台重新审核。', '撤回审核', '确认撤回', '暂不撤回')
        .then(function (ok) {
          if (ok) return manageCommentApi(comment, 'repend');
        });
    }
    if (item.action === 'mute') {
      var durText = item.duration === '1h' ? '1 小时' : item.duration === '1d' ? '1 天' : '永久';
      return confirmNormal('禁言后，' + who + ' 在 ' + durText + ' 内将无法发表任何评论。', '禁言用户', '禁言')
        .then(function (ok) {
          if (ok) return manageCommentApi(comment, 'mute', item.duration);
        });
    }
    return Promise.resolve();
  }

  // 确认弹窗：走全站真实的 hm-ui.js（window.hmConfirm），不在本文件复刻弹窗
  function confirmDanger(desc, title, okText) {
    if (typeof window.hmConfirm !== 'function') return Promise.resolve(true);
    return window.hmConfirm(desc, title || '危险操作', { type: 'danger', okText: okText || '确认', cancelText: '取消' });
  }
  function confirmNormal(desc, title, okText, cancelText) {
    if (typeof window.hmConfirm !== 'function') return Promise.resolve(true);
    return window.hmConfirm(desc, title || '请确认', { okText: okText || '确认', cancelText: cancelText || '取消' });
  }

  // ==================== 登录态 / 表单 ====================

  function buildForm() {
    var form = document.createElement('form');
    form.className = 'comment-form pc-only';
    form.setAttribute('novalidate', 'novalidate');

    var textarea = document.createElement('textarea');
    textarea.className = 'comment-input';
    textarea.name = 'content';
    textarea.rows = 4;
    textarea.maxLength = MAX_LENGTH;
    textarea.placeholder = '友善发言，理性讨论…';
    textarea.setAttribute('aria-label', '评论内容');

    var foot = document.createElement('div');
    foot.className = 'comment-form-foot';

    var replyHint = document.createElement('div');
    replyHint.className = 'comment-reply-hint';
    replyHint.hidden = true;

    var replyLabel = document.createElement('span');
    replyLabel.className = 'comment-reply-text';
    replyHint.appendChild(replyLabel);

    var cancelReply = document.createElement('button');
    cancelReply.type = 'button';
    cancelReply.className = 'comment-reply-cancel';
    cancelReply.setAttribute('data-action', 'cancel-reply');
    cancelReply.textContent = '取消回复';
    replyHint.appendChild(cancelReply);

    var counter = document.createElement('span');
    counter.className = 'comment-counter';
    counter.textContent = '0 / ' + MAX_LENGTH;

    var submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'comment-submit';
    submit.textContent = '发表评论';

    foot.appendChild(replyHint);
    foot.appendChild(counter);
    foot.appendChild(submit);

    form.appendChild(textarea);
    form.appendChild(foot);

    formWrap.textContent = '';
    formWrap.appendChild(form);

    form.__textarea = textarea;
    form.__submit = submit;
    form.__replyHint = replyHint;
    form.__replyLabel = replyLabel;
    form.__counter = counter;

    return form;
  }

  function buildLoginTip() {
    var tip = document.createElement('div');
    tip.className = 'comment-login-tip';
    tip.appendChild(document.createTextNode('登录后即可参与评论。'));

    var link = document.createElement('a');
    link.href = '/admin/login';
    link.className = 'comment-login-link';
    link.textContent = '去登录';
    tip.appendChild(link);

    formWrap.textContent = '';
    formWrap.appendChild(tip);
  }

  function updateReplyHint() {
    var form = formWrap.querySelector('.comment-form');
    if (form) {
      if (state.replyTo) {
        form.__replyLabel.textContent = '正在回复 @' + state.replyTo.username;
        form.__replyHint.hidden = false;
      } else {
        form.__replyHint.hidden = true;
        form.__replyLabel.textContent = '';
      }
    }
    if (mobileCancelReply) mobileCancelReply.hidden = !state.replyTo;
  }

  // 清除回复目标（桌面端提示、移动端取消按钮与面板标题统一收口）
  function clearReplyTarget() {
    state.replyTo = null;
    updateReplyHint();
    if (mobilePanelTitle) mobilePanelTitle.textContent = '发表评论';
  }

  function focusInput() {
    var form = formWrap.querySelector('.comment-form');
    if (!form) return;
    form.__textarea.focus();
  }

  // ==================== 渲染 ====================

  function buildCommentNode(comment, parentUsername) {
    var article = document.createElement('article');
    article.className = 'comment-item';
    article.setAttribute('data-id', String(comment.id));

    // 第一行：用户名 + 角色标签 + （回复对象）+ 时间 + 回复按钮
    var meta = document.createElement('div');
    meta.className = 'comment-item-meta';

    var name = document.createElement('span');
    name.className = 'comment-author';
    name.textContent = displayNameOf(comment);
    meta.appendChild(name);

    var owner = isRootAuthor(comment);
    var role = owner ? '站长' : roleLabel(comment.role);
    if (role) {
      var roleEl = document.createElement('span');
      roleEl.className = 'comment-role' + ((owner || comment.role === 'admin') ? ' comment-role-admin' : '');
      roleEl.textContent = role;
      meta.appendChild(roleEl);
    }

    if (parentUsername) {
      var replyTo = document.createElement('span');
      replyTo.className = 'comment-reply-to';
      replyTo.textContent = '回复 @' + parentUsername;
      meta.appendChild(replyTo);
    }

    var time = document.createElement('time');
    time.className = 'comment-time';
    time.textContent = formatTime(comment.createdAt);
    if (comment.createdAt) time.setAttribute('datetime', String(comment.createdAt));
    meta.appendChild(time);

    var replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'comment-act-reply';
    replyBtn.setAttribute('data-action', 'reply');
    replyBtn.setAttribute('data-id', String(comment.id));
    replyBtn.setAttribute('data-username', displayNameOf(comment));
    replyBtn.textContent = '回复';
    meta.appendChild(replyBtn);

    // ⋯ 管理按钮：仅动态站 + admin / 评论作者可见（游客与静态镜像站不渲染）
    var showManage = !isStatic && state.user &&
      (isCommentAdminUser() || (comment.userId != null && Number(comment.userId) === Number(state.user.id)));
    if (showManage) {
      var moreWrap = document.createElement('span');
      moreWrap.className = 'comment-menu-anchor';
      var moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'comment-act-more';
      moreBtn.setAttribute('aria-label', '更多操作');
      moreBtn.setAttribute('aria-haspopup', 'true');
      moreBtn.setAttribute('aria-expanded', 'false');
      var moreIcon = document.createElement('i');
      moreIcon.className = 'fas fa-ellipsis';
      moreIcon.setAttribute('aria-hidden', 'true');
      moreBtn.appendChild(moreIcon);
      moreBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (manageMenuBtn === moreBtn) { closeManageMenu(); return; }
        openManageMenu(moreBtn, comment, e);
        moreBtn.setAttribute('aria-expanded', 'true');
      });
      moreWrap.appendChild(moreBtn);
      meta.appendChild(moreWrap);
    }

    article.appendChild(meta);

    // 第二行：正文，只用 textContent（换行由 CSS white-space: pre-wrap 保留）
    var content = document.createElement('div');
    content.className = 'comment-content';
    content.textContent = comment.content || '';
    article.appendChild(content);

    var children = Array.isArray(comment.children) ? comment.children : [];
    if (children.length) {
      var childList = document.createElement('div');
      childList.className = 'comment-children';
      children.forEach(function (child) {
        // 只渲染两层：children 的 children 在服务端已被拍平，这里再兜一层防御
        if (Array.isArray(child.children) && child.children.length) child.children = [];
        childList.appendChild(buildCommentNode(child, displayNameOf(comment)));
      });
      article.appendChild(childList);
    }

    return article;
  }

  function countTree(items) {
    var n = 0;
    (Array.isArray(items) ? items : []).forEach(function (item) {
      n += 1 + (Array.isArray(item.children) ? item.children.length : 0);
    });
    return n;
  }

  function renderComments() {
    list.textContent = '';

    var items = Array.isArray(state.items) ? state.items : [];
    var treeCount = countTree(items);
    // 动态站用服务端 COUNT(*)（列表最多 500 条不影响总数）；静态站用注入的全量树计数
    var displayTotal = (typeof state.total === 'number' && state.total >= 0) ? state.total : treeCount;

    countEl.textContent = '(' + displayTotal + ')';
    empty.hidden = displayTotal > 0 || treeCount > 0;

    items.forEach(function (comment) {
      list.appendChild(buildCommentNode(comment, null));
    });
  }

  // 静态镜像站：解析 export.js 注入的 JSON，不发起 Fetch、不渲染输入框
  function renderStaticComments() {
    var data = [];
    try {
      data = JSON.parse(staticDataEl.textContent || '[]');
    } catch (e) {
      data = [];
    }
    state.items = Array.isArray(data) ? data : [];
    state.total = countTree(state.items);
    state.loggedIn = false;
    formWrap.hidden = true;
    renderComments();
  }

  // ==================== 数据 ====================

  function loadComments() {
    if (state.loading) return Promise.resolve();
    setLoading(true);

    return fetch('/api/comments/' + encodeURIComponent(postId), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json' }
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { res: res, data: data };
        });
      })
      .then(function (result) {
        var res = result.res;
        var data = result.data || {};

        if (res.status === 404) {
          // 私密文章伪装 404：不暴露任何细节；同时清空旧列表，避免残留上一篇文章的评论
          state.items = [];
          state.total = 0;
          list.textContent = '';
          empty.hidden = true;
          countEl.textContent = '(0)';
          formWrap.textContent = '';
          notify('error', '评论不可用：文章不存在或无权访问');
          return;
        }
        if (!res.ok || !data.ok) {
          notify('error', data.error || '评论加载失败，请稍后重试');
          return;
        }

        state.loggedIn = !!data.loggedIn;
        state.user = data.user || null;
        state.items = Array.isArray(data.items) ? data.items : [];
        // 修复 5：total 来自服务端 COUNT(*)，列表即使被截断到 500 条也显示真实总数
        state.total = (typeof data.total === 'number' && data.total >= 0)
          ? data.total
          : countTree(state.items);

        // 私密页（id=1 + 内网）始终渲染输入框，不受全局评论模式影响
        if ((state.loggedIn || isPrivatePage) && csrfToken) {
          if (!formWrap.querySelector('.comment-form')) buildForm();
          updateReplyHint();
        } else {
          buildLoginTip();
        }

        renderComments();
      })
      .catch(function () {
        notify('error', '网络异常，评论加载失败');
      })
      .finally(function () {
        setLoading(false);
      });
  }

  function submitComment(textarea, submitBtn, onSuccess) {
    var content = String(textarea.value || '').trim();
    if (!content) {
      notify('error', '评论内容不能为空');
      textarea.focus();
      return;
    }
    if (Array.from(content).length > MAX_LENGTH) {
      notify('error', '评论最多 ' + MAX_LENGTH + ' 个字符');
      return;
    }
    if (!csrfToken) {
      notify('error', '页面已过期，请刷新页面后重试');
      return;
    }

    var payload = { content: content };
    if (state.replyTo) payload.parentId = state.replyTo.id;

    state.submitting = true;
    var originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = '提交中…';

    fetch('/api/comments/' + encodeURIComponent(postId), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { res: res, data: data };
        });
      })
      .then(function (result) {
        var res = result.res;
        var data = result.data || {};

        if (res.status === 201 && data.ok) {
          textarea.value = '';
          if (textarea === mobileInput) {
            updateMobileCounter();
          } else {
            updateCounter(textarea);
          }
          state.replyTo = null;
          updateReplyHint();
          if (mobilePanelTitle) mobilePanelTitle.textContent = '发表评论';
          if (data.status === 'pending') {
            notify('warn', data.message || '评论已提交，等待审核后展示');
          } else {
            notify('success', '评论发布成功');
          }
          if (typeof onSuccess === 'function') onSuccess();
          return loadComments();
        }

        if (res.status === 401) {
          state.loggedIn = false;
          buildLoginTip();
          notify('error', data.error || '登录状态已失效，请重新登录');
          return;
        }

        if (res.status === 429) {
          var extra = '';
          if (data.retryAfterMs) extra = '（约 ' + Math.ceil(Number(data.retryAfterMs) / 1000) + ' 秒后可重试）';
          notify('error', (data.error || '操作太频繁') + extra);
          return;
        }

        notify('error', data.error || ('提交失败（HTTP ' + res.status + '）'));
      })
      .catch(function () {
        notify('error', '网络异常，评论未提交，请稍后重试');
      })
      .finally(function () {
        state.submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
      });
  }

  function updateCounter(textarea) {
    var form = formWrap.querySelector('.comment-form');
    if (!form) return;
    var length = Array.from(String(textarea.value || '')).length;
    form.__counter.textContent = length + ' / ' + MAX_LENGTH;
    form.__counter.classList.toggle('is-over', length > MAX_LENGTH);
  }

  // ==================== 事件委托（不依赖任何内联事件） ====================

  root.addEventListener('submit', function (e) {
    var form = e.target && e.target.closest ? e.target.closest('.comment-form') : null;
    if (!form) return;
    e.preventDefault();
    if (state.submitting) return;
    submitComment(form.__textarea, form.__submit);
  });

  root.addEventListener('input', function (e) {
    var textarea = e.target;
    if (!textarea || !textarea.classList || !textarea.classList.contains('comment-input')) return;
    updateCounter(textarea);
  });

  root.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!btn) return;

    var action = btn.getAttribute('data-action');

    if (action === 'reply') {
      var id = parseInt(btn.getAttribute('data-id'), 10);
      if (!Number.isInteger(id) || id <= 0) return;
      state.replyTo = { id: id, username: btn.getAttribute('data-username') || '匿名' };
      updateReplyHint();
      // 移动端：打开底部悬浮输入面板；PC 端：聚焦内嵌输入框
      if (isMobileViewport()) openMobilePanel();
      else focusInput();
      return;
    }

    if (action === 'cancel-reply') {
      clearReplyTarget();
      if (isMobileViewport() && mobilePanel && mobilePanel.classList.contains('active')) {
        if (mobileInput) mobileInput.focus();
      } else {
        focusInput();
      }
    }
  });

  // ==================== 移动端底部悬浮输入 ====================

  var mobileBar = document.getElementById('mobileBottomBar');
  var mobileMask = document.getElementById('mobileMask');
  var mobilePanel = document.getElementById('mobilePanel');
  var mobileInput = document.getElementById('mobileCommentInput');
  var mobileSend = document.getElementById('mobileSendBtn');
  var mobileClose = document.getElementById('mobilePanelClose');
  var mobileCharCount = document.getElementById('mobileCharCount');
  var mobilePanelTitle = document.getElementById('mobilePanelTitle');
  var mobileCancelReply = document.getElementById('mobileCancelReply');
  var footerSentinel = document.getElementById('footer-sentinel');

  function isMobileViewport() {
    return window.matchMedia('(max-width: 768px)').matches;
  }

  function updateMobileCounter() {
    if (!mobileInput) return;
    var len = Array.from(String(mobileInput.value || '')).length;
    if (mobileCharCount) mobileCharCount.textContent = len + ' / ' + MAX_LENGTH;
    if (mobileSend) mobileSend.disabled = len === 0;
  }

  function openMobilePanel() {
    if (!mobilePanel || !isMobileViewport()) return;
    if (!state.loggedIn && !isPrivatePage) {
      notify('error', '请先登录后再评论');
      return;
    }
    if (mobileMask) mobileMask.classList.add('active');
    mobilePanel.classList.add('active');
    if (mobileBar) mobileBar.classList.add('hidden');
    if (mobilePanelTitle) {
      mobilePanelTitle.textContent = state.replyTo ? ('回复 @' + state.replyTo.username) : '发表评论';
    }
    // 延迟聚焦：等面板动画开始，避免 iOS 键盘闪烁
    setTimeout(function () {
      if (mobileInput) mobileInput.focus();
    }, 100);
  }

  function closeMobilePanel() {
    if (!mobilePanel) return;
    if (mobileInput) mobileInput.blur();
    if (mobileMask) mobileMask.classList.remove('active');
    mobilePanel.classList.remove('active');
    mobilePanel.style.setProperty('--keyboard-height', '0px');
    // 关闭面板即取消本次回复目标，避免下次「写评论」仍沿用旧的回复对象
    clearReplyTarget();

    // 关闭面板后按「哨兵是否可见 / 是否触底」统一恢复显隐
    updateBottomBarVisibility();
  }

  // 键盘吸附：visualViewport 高度差 → --keyboard-height
  if (window.visualViewport && mobilePanel) {
    window.visualViewport.addEventListener('resize', function () {
      if (!mobilePanel.classList.contains('active')) return;
      var gap = Math.max(0, window.innerHeight - window.visualViewport.height);
      mobilePanel.style.setProperty('--keyboard-height', gap > 80 ? gap + 'px' : '0px');
      if (gap > 80) window.scrollTo(0, document.body.scrollHeight);
    });
  }

  // ==================== 悬浮条显隐（哨兵 + 触底兜底） ====================
  // 只靠哨兵会漏掉「已经滑到页面真正底部、哨兵被顶出视口上方」的情况，
  // 这里用触底判断兜底，两者任一成立都隐藏悬浮条。
  let isSentinelVisible = false;
  let isAtBottom = false;
  let scrollTicking = false;

  function updateBottomBarVisibility() {
    const bottomBar = document.getElementById('mobileBottomBar');
    if (!bottomBar) return;

    // 输入面板打开期间必须保持隐藏，避免和面板叠在一起
    if (mobilePanel && mobilePanel.classList.contains('active')) {
      bottomBar.classList.add('hidden');
      return;
    }

    const shouldHide = isSentinelVisible === true || isAtBottom === true;
    bottomBar.classList.toggle('hidden', shouldHide);
  }

  function computeIsAtBottom() {
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const scrollBottom = document.documentElement.scrollHeight - scrollY - window.innerHeight;
    isAtBottom = scrollBottom < 50;   // 50px 容差，避免 iOS 地址栏/安全区抖动误判
    updateBottomBarVisibility();
  }

  // 滚动用 rAF 合帧，一次滚动只计算一次，避免 scroll 回调造成卡顿
  function onScrollFrame() {
    if (scrollTicking) return;
    scrollTicking = true;
    window.requestAnimationFrame(function () {
      scrollTicking = false;
      computeIsAtBottom();
    });
  }

  // 哨兵：只记录可见状态，显隐统一交给 updateBottomBarVisibility()
  if (footerSentinel && 'IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      const entry = entries[0];
      if (!entry) return;
      isSentinelVisible = entry.isIntersecting;
      updateBottomBarVisibility();
    }, { threshold: 0 }).observe(footerSentinel);
  }

  if (mobileBar) {
    window.addEventListener('scroll', onScrollFrame, { passive: true });
    window.addEventListener('resize', onScrollFrame, { passive: true });
    // 首屏内容不足一屏时也视为触底，直接隐藏悬浮条
    computeIsAtBottom();
  }

  if (mobileBar) mobileBar.addEventListener('click', openMobilePanel);
  if (mobileMask) mobileMask.addEventListener('click', closeMobilePanel);
  if (mobileClose) mobileClose.addEventListener('click', closeMobilePanel);
  if (mobileCancelReply) {
    mobileCancelReply.addEventListener('click', function () {
      clearReplyTarget();
      if (mobileInput) mobileInput.focus();
    });
  }
  if (mobileInput) mobileInput.addEventListener('input', updateMobileCounter);
  if (mobileSend) {
    mobileSend.addEventListener('click', function () {
      if (state.submitting) return;
      submitComment(mobileInput, mobileSend, closeMobilePanel);
    });
  }

  // ==================== 初始化 ====================
  if (isStatic) {
    // 静态镜像站：只渲染注入的历史评论，不挂任何网络请求
    renderStaticComments();
    return;
  }
  loadComments();
})();