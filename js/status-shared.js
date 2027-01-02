(function () {
  'use strict';

  // 从 status.js / status-public.js 平移的公共 DOM 文本工具：
  // 统一空值安全与 HTML 转义实现，避免管理页与公网页各写一份。
  function setText(id, val) {
    var el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  window.HmStatusShared = { setText: setText, escapeHtml: escapeHtml };
})();
