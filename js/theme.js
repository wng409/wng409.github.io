// ==================== 主题切换（跟随系统 / 浅色 / 深色） ====================
(function () {
  var STORAGE_KEY = 'theme';
  var mql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var closeTimer = null;

  function getTheme() {
    try {
      var t = localStorage.getItem(STORAGE_KEY);
      if (t === 'light' || t === 'dark') return t;
    } catch (e) { /* 存储不可用则回退到跟随系统 */ }
    return 'system';
  }

  function isDark(theme) {
    return theme === 'dark' || (theme === 'system' && !!mql && mql.matches);
  }

  function updateUI(theme) {
    var iconClass = theme === 'dark' ? 'fa-moon'
      : theme === 'light' ? 'fa-sun'
        : 'fa-circle-half-stroke';
    document.querySelectorAll('[data-theme-switch]').forEach(function (sw) {
      var icon = sw.querySelector('.theme-toggle-icon');
      if (icon) icon.className = 'theme-toggle-icon fas ' + iconClass;
      // 菜单打开时会被 portal 到 body，不再是 sw 的子节点；用 menuOf 取回缓存引用，
      // 否则切换主题后选中项高亮更新落空（表现为"文字高亮不动"）。
      var menu = menuOf(sw);
      if (menu) {
        menu.querySelectorAll('button[data-theme-value]').forEach(function (btn) {
          var active = btn.getAttribute('data-theme-value') === theme;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      }
    });
  }

  function applyTheme(theme) {
    document.documentElement.classList.toggle('dark', isDark(theme));
    document.documentElement.setAttribute('data-theme', theme);
    updateUI(theme);
  }

  function setTheme(theme) {
    try { localStorage.setItem(STORAGE_KEY, theme); } catch (e) { /* 忽略存储异常 */ }
    applyTheme(theme);
  }

  function menuOf(sw) {
    if (sw.__hmThemeMenu && sw.__hmThemeMenu.isConnected) return sw.__hmThemeMenu;
    var menu = sw.querySelector('.theme-menu');
    if (menu) sw.__hmThemeMenu = menu;
    return menu;
  }

  function ensurePill(menu) {
    if (!menu) return null;
    var pill = menu.querySelector('.theme-menu-pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'theme-menu-pill';
      pill.setAttribute('aria-hidden', 'true');
      menu.insertBefore(pill, menu.firstChild);
    }
    return pill;
  }

  function placePill(menu, target, animate) {
    var pill = ensurePill(menu);
    if (!pill || !target) return;
    if (!animate) pill.classList.add('no-anim');
    pill.style.width = target.offsetWidth + 'px';
    pill.style.height = target.offsetHeight + 'px';
    pill.style.transform = 'translate(' + target.offsetLeft + 'px,' + target.offsetTop + 'px)';
    pill.classList.add('is-ready');
    menu.classList.add('pill-ready');
    if (!animate) {
      void pill.offsetHeight;
      pill.classList.remove('no-anim');
    }
  }

  function closeAll() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    document.querySelectorAll('[data-theme-switch].open').forEach(function (sw) {
      var menu = menuOf(sw);
      if (menu && window.HmPopover) window.HmPopover.close(menu, { restore: true });
      sw.classList.remove('open');
      var btn = sw.querySelector('.theme-toggle');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }

  function initTheme() {
    applyTheme(getTheme());

    document.querySelectorAll('[data-theme-switch]').forEach(function (sw) {
      var toggle = sw.querySelector('.theme-toggle');
      if (toggle) {
        toggle.addEventListener('click', function (e) {
          e.stopPropagation();
          var willOpen = !sw.classList.contains('open');
          closeAll();
          if (willOpen) {
            var menu = menuOf(sw);
            sw.classList.add('open');
            toggle.setAttribute('aria-expanded', 'true');
            if (menu && window.HmPopover) {
              window.HmPopover.open(menu, toggle, {
                openClass: 'is-open',
                obstacles: ['header', '.mobile-bottom-bar', '.admin-sidebar']
              });
            }
            if (menu) {
              // 打开时高亮块无动画落在当前选中项上，不从第一项滑动
              placePill(menu, menu.querySelector('button.active') || menu.querySelector('button[data-theme-value]'), false);
            }
          }
        });
      }
      sw.querySelectorAll('.theme-menu button[data-theme-value]').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          if (closeTimer) {
            clearTimeout(closeTimer);
            closeTimer = null;
          }
          var menu = btn.closest('.theme-menu');
          // 立即同步选中态与主题属性；高亮滑块先平移到目标项，停顿片刻后再隐藏菜单
          setTheme(btn.getAttribute('data-theme-value'));
          placePill(menu, btn, true);
          closeTimer = setTimeout(function () {
            closeTimer = null;
            closeAll();
          }, 210);
        });
      });
    });

    document.addEventListener('click', closeAll);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeAll();
    });

    if (mql) {
      var onChange = function () { if (getTheme() === 'system') applyTheme('system'); };
      if (mql.addEventListener) mql.addEventListener('change', onChange);
      else if (mql.addListener) mql.addListener(onChange);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTheme);
  } else {
    initTheme();
  }
})();