#!/usr/bin/env node
'use strict';
/**
 * 部署期域名替换（GitHub Action 的 CF Worker 部署步骤在 wrangler deploy 前调用）。
 *
 * - 读取环境变量 SITE_URL_FROM / SITE_URL_TO：缺一或相同 → 跳过（exit 0），便于本地复用同一 workflow。
 * - 只替换已生成的 dist/sitemap.xml 与 dist/rss.xml（其余文件一律不动）。
 * - TARGET_DIR 可覆盖目标目录（Action 中传 out，本地默认 dist）。
 * - 零依赖，Node 内置模块；GitHub Pages 保持原始 SITE_URL，不做替换（由本脚本只在 CF 步骤调用保证）。
 */
const fs = require('fs');
const path = require('path');

const FROM = process.env.SITE_URL_FROM;
const TO = process.env.SITE_URL_TO;
const TARGET_DIR = path.resolve(process.env.TARGET_DIR || path.join(__dirname, '..', 'dist'));
const FILES = ['sitemap.xml', 'rss.xml'];

if (!FROM || !TO) {
  console.log('[rewrite-site-url] 未设置 SITE_URL_FROM / SITE_URL_TO，跳过域名替换');
  process.exit(0);
}
if (FROM === TO) {
  console.log('[rewrite-site-url] SITE_URL_FROM 与 SITE_URL_TO 相同，跳过域名替换');
  process.exit(0);
}

let changed = 0;
for (const name of FILES) {
  const file = path.join(TARGET_DIR, name);
  if (!fs.existsSync(file)) {
    console.log('[rewrite-site-url] 跳过（不存在）：' + name);
    continue;
  }
  const before = fs.readFileSync(file, 'utf8');
  const after = before.split(FROM).join(TO);
  if (after === before) {
    console.log('[rewrite-site-url] 无需替换：' + name);
    continue;
  }
  fs.writeFileSync(file, after);
  changed += 1;
  console.log('[rewrite-site-url] 已替换 ' + name + '：' + FROM + ' → ' + TO);
}

console.log('[rewrite-site-url] 完成（' + changed + ' 个文件被替换，目标目录 ' + TARGET_DIR + '）');
