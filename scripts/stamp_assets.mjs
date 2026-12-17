#!/usr/bin/env node
/**
 * 统一静态资源版本戳，解决子模块强缓存问题。
 *
 * 问题：上一轮只给 index.html 里的入口 main.js 和 CSS 加了 ?v=，main.js 里
 * import 的 controller.js、theme.js 等子模块没有版本参数。手机 Safari 会把
 * 入口刷成新版、子模块继续用旧缓存，出现新旧代码混跑。
 *
 * 做法：每次发版前运行本脚本，把 web/ 下**所有**本地 JS/CSS 的版本戳统一改写：
 *   - web/index.html 里 link[href] / script[src] 的 ?v=
 *   - web/js 下所有 .js 里相对导入（import / export … from / import()）的 ?v=
 * CDN 地址（https://…）不动。
 *
 * 用法：
 *   node scripts/stamp_assets.mjs                # 用本地时间 YYYYMMDDHHMM 生成戳并写入
 *   node scripts/stamp_assets.mjs 20261214c      # 指定戳并写入
 *   node scripts/stamp_assets.mjs --check        # 只校验：所有本地资源戳一致、无遗漏
 *
 * Node 侧兼容：tests/parity 直接 import 的 core 模块内部也带 ?v=，
 * Node ESM 支持 file URL 带 query，不影响对拍导入。
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const HTML = path.join(WEB, 'index.html');
const JS_DIR = path.join(WEB, 'js');

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const argStamp = args.find((a) => !a.startsWith('--'));
const STAMP_RE = /^[0-9A-Za-z_-]{6,20}$/;

function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

/** 校验模式下以 index.html 入口脚本的戳为基准。 */
function stampFromHtml() {
  const m = readFileSync(HTML, 'utf-8').match(/src="js\/main\.js\?v=([^"]+)"/);
  return m ? m[1] : null;
}

const stamp = argStamp || (checkOnly ? stampFromHtml() : localStamp());
if (!STAMP_RE.test(stamp)) {
  console.error(`版本戳格式不合法：${stamp}（只允许 6~20 位字母数字 _ -）`);
  process.exit(2);
}

/** index.html：本地 link/script 的 ?v=（含图标 svg/png） */
const HTML_RE = /(\b(?:href|src))="([^"#:?]+\.(?:css|js|webmanifest|svg|png))(?:\?v=[^"]*)?"/g;

/** JS：相对导入说明符（带或不带 ?v=） */
const SPEC_RE = /(['"])(\.{1,2}\/[^'"\s]+?\.m?js)(\?v=[^'"]*)?\1/g;
const IMPORT_LINE_RE = /\bfrom\s*['"]|import\s*\(|^\s*(?:import|export)\b|new\s+URL\s*\(/;

function walkJs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walkJs(p, out);
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

const problems = [];
const changed = [];

// ---- index.html
{
  let html = readFileSync(HTML, 'utf-8');
  let count = 0;
  html = html.replace(HTML_RE, (m, attr, file) => {
    count += 1;
    return `${attr}="${file}?v=${stamp}"`;
  });
  if (count === 0) problems.push('web/index.html 没有匹配到任何本地 css/js/webmanifest 引用');
  if (!checkOnly && html !== readFileSync(HTML, 'utf-8')) {
    writeFileSync(HTML, html, 'utf-8');
    changed.push(rel(HTML));
  }
  // 校验：没有漏网的本地引用
  const after = readFileSync(HTML, 'utf-8');
  for (const m of after.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const u = m[1];
    if (/^https?:/.test(u) || u.startsWith('data:') || u.startsWith('#')) continue;
    const clean = u.split('?')[0].split('#')[0];
    // 只校验静态资源，导航链接（如品牌首页 href="./"）不参与版本戳
    if (!/\.(?:css|js|webmanifest|svg|png)$/.test(clean)) continue;
    if (!u.includes('?v=')) problems.push(`web/index.html 本地引用缺少版本戳：${u}`);
    else if (!u.endsWith(`?v=${stamp}`)) problems.push(`web/index.html 版本戳不一致：${u}（期望 ?v=${stamp}）`);
  }
}

// ---- web/js/**/*.js
const SW_REG_RE = /(serviceWorker\.register\(\s*['"]\.\/sw\.js)(\?v=[^'"]*)?(['"](?:\s*,\s*\{[^)]*\})?\s*\))/g;

for (const file of walkJs(JS_DIR)) {
  const src = readFileSync(file, 'utf-8');
  let touched = false;
  const out = src.split('\n').map((line) => {
    let next = line;
    if (next.includes('serviceWorker.register') && next.includes('./sw.js')) {
      touched = true;
      next = next.replace(SW_REG_RE, (m, head, oldQ, tail) => `${head}?v=${stamp}${tail}`);
    }
    if (IMPORT_LINE_RE.test(next)) {
      next = next.replace(SPEC_RE, (m, q, spec, old) => {
        touched = true;
        return `${q}${spec}?v=${stamp}${q}`;
      });
    }
    return next;
  }).join('\n');
  if (touched && !checkOnly && out !== src) {
    writeFileSync(file, out, 'utf-8');
    changed.push(rel(file));
  }
  if (touched) {
    for (const m of out.matchAll(SPEC_RE)) {
      if (m[3] !== `?v=${stamp}`) {
        problems.push(`${rel(file)} 版本戳不一致：${m[2]}${m[3] || '（无）'}`);
      }
    }
    for (const m of out.matchAll(SW_REG_RE)) {
      if (m[2] !== `?v=${stamp}`) {
        problems.push(`${rel(file)} Service Worker 注册版本戳不一致：sw.js${m[2] || '（无）'}`);
      }
    }
  }
}

// ---- web/sw.js：离线缓存版本与静态资源戳保持一致
const SW_FILE = path.join(WEB, 'sw.js');
if (statSync(SW_FILE, { throwIfNoEntry: false })) {
  const swSrc = readFileSync(SW_FILE, 'utf-8');
  const swNext = swSrc.replace(/const VERSION = '[^']*';/, `const VERSION = '${stamp}';`);
  if (!checkOnly && swNext !== swSrc) {
    writeFileSync(SW_FILE, swNext, 'utf-8');
    changed.push(rel(SW_FILE));
  }
  const finalSw = readFileSync(SW_FILE, 'utf-8');
  if (!finalSw.includes(`const VERSION = '${stamp}';`)) {
    problems.push(`web/sw.js 缓存版本不一致（期望 '${stamp}'）`);
  }
}

// ---- 汇总
if (checkOnly) {
  if (problems.length) {
    console.error(`版本戳校验失败（期望统一为 ?v=${stamp}）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`版本戳校验通过：所有本地 JS/CSS/manifest 均为 ?v=${stamp}`);
} else {
  console.log(`版本戳已写入 ?v=${stamp}`);
  for (const c of changed) console.log(`  ${c}`);
  if (problems.length) {
    console.error('但仍有问题：');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
}
