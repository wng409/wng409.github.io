(function() {
  var statsEl = document.getElementById('cf-stats');
  if (!statsEl) return;

  // 0. 本地忽略开关：只影响“是否计数”，不影响读取显示
  //    localStorage.setItem('analytics_ignore', 'true');
  var ignore = localStorage.getItem('analytics_ignore') === 'true';

  // 1. 路径判断：去掉尾部斜杠，首页是 / 或 /index.html
  var path = window.location.pathname.replace(/\/$/, "");
  var isHome = path === '' || path === '/index.html';

  // 全站都显示统计条（Flex 布局）
  statsEl.style.display = 'flex';

  // 2. 固定上报的主域名，保证所有数据合并
  var recordUrl = 'https://www.wng409.indevs.in/';
  var workerUrl = 'https://db.wng409.indevs.in';

  // 3. 拼接请求 URL
  var fetchUrl = workerUrl + '/?url=' + encodeURIComponent(recordUrl);

  // 非首页，或自己开了忽略 → 只读不计数
  if (!isHome || ignore) {
    fetchUrl += '&action=stats';
  }

  // 4. 发送请求
  fetch(fetchUrl)
    .then(function(res) { return res.json(); })
    .then(function(data) {
      if (data.pv !== undefined) {
        document.getElementById('stats-pv').innerText = data.pv;
        document.getElementById('stats-uv').innerText = data.uv;
      }
    })
    .catch(function(e) {
      console.log('统计加载失败:', e);
      statsEl.style.display = 'none';
    });
})();