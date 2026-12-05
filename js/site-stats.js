(function() {
  var statsEl = document.getElementById('cf-stats');
  if (!statsEl) return;

  // 1. 获取路径并判断是否在首页
  // 注意：这里去掉了尾部斜杠，所以 /blog/ 和 /blog 都能匹配
  var path = window.location.pathname.replace(/\/$/, "");
  var isHome = path === '' || path === '/index.html' || path === '/blog';

  // 全站都显示统计条（由于我们用了 Flex 布局，这里必须设为 flex）
  statsEl.style.display = 'flex';

  // 2. 固定上报的主域名，保证所有数据合并
  var recordUrl = 'https://www.wng409.indevs.in/'; 
  var workerUrl = 'https://db.wng409.indevs.in';

  // 3. 拼接请求 URL
  var fetchUrl = workerUrl + '/?url=' + encodeURIComponent(recordUrl);
  
  // 如果不在首页，告诉 Worker "只读取，不要 +1" (需 Worker 配合支持 action 参数)
  if (!isHome) {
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
      // 如果加载失败，也把统计条隐藏，避免显示“0 次浏览”的尴尬
      statsEl.style.display = 'none';
    });
})();