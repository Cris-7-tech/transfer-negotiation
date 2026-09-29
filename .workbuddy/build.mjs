// 构建脚本：把 data/engine/app 合并为免服务器单文件 HTML
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// 项目根 = 脚本所在目录的上一级（本脚本固定在 <项目根>/.workbuddy/ 下）。
// ⚠️ 这里**不能写死绝对路径** —— 仓库被 clone 到任何位置都必须能构建（2026-09-30 由硬编码改为自适应）。
//    行为与原来完全等价：脚本永远在 <项目根>/.workbuddy/，`..` 就是项目根；
//    `verify-artifact.mjs` 的「产物可逐字节重建」判据也是从这个位置调用本脚本的。
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 第二个参数可指定输出路径（完整性校验用它构建到临时文件再与产物比对）
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(DIR, '五大联赛转会谈判.html');

let data = fs.readFileSync(path.join(DIR, 'data.js'), 'utf8');
let engine = fs.readFileSync(path.join(DIR, 'engine.js'), 'utf8');
let app = fs.readFileSync(path.join(DIR, 'app.js'), 'utf8');

// 剥离 ESM 语法
data = data.replace(/^export const /gm, 'const ');
engine = engine
  .replace(/^import .*$/gm, '')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ')
  .replace(/^export \{[^}]*\};?$/gm, '');
app = app.replace(/^import \{[\s\S]*?\} from '\.\/engine\.js';?$/m, '')
         .replace(/^import .*$/gm, '');

const bundle = [
  '/* ===== 数据层 ===== */', data,
  '/* ===== 引擎层 ===== */', engine,
  '/* ===== 界面层 ===== */', app,
].join('\n\n');

const css = fs.readFileSync(path.join(DIR, 'style.css'), 'utf8');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>转会谈判：关窗倒计时 · 2025-26 五大联赛夏窗</title>
<style>
${css}
</style>
</head>
<body>

<div class="topbar">
  <div class="topbar-inner">
    <div class="brand">转会谈判<span>2025-26 五大联赛夏季转会窗</span></div>
    <div class="stats" id="bar"></div>
  </div>
</div>

<div class="wrap">
  <div id="app"></div>
</div>

<script>
${bundle}
</script>
</body>
</html>`;

fs.writeFileSync(OUT, html);
const bytes = Buffer.byteLength(html, 'utf8');
console.log('构建完成:', OUT, (bytes / 1024).toFixed(1) + ' KB', `(${bytes} 字节 / ${html.length} 字符)`);
