import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = {
  html: path.join(root, 'index.html'),
  css: path.join(root, 'assets/styles.css'),
  js: path.join(root, 'assets/app.js')
};

const [html, css, js] = await Promise.all(Object.values(files).map((file) => readFile(file, 'utf8')));

test('核心页面文件存在且非空', async () => {
  for (const file of Object.values(files)) {
    assert.ok((await stat(file)).size > 0, `${path.relative(root, file)} 应为非空文件`);
  }
});

test('HTML 包含中文语言声明、完整分区与交互控件', () => {
  assert.match(html, /<html[^>]+lang="zh-CN"/);
  for (const id of ['hero', 'usage', 'preview', 'features', 'effects', 'theme-toggle', 'run-demo', 'demo-progress', 'demo-log', 'back-to-top']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(html, /href="assets\/styles\.css"/);
  assert.match(html, /src="assets\/app\.js"/);
});

test('HTML 包含全部要求的中文内容标题', () => {
  for (const heading of ['使用说明', '操作预览', '全部功能', '动态效果']) {
    assert.ok(html.includes(heading), `缺少“${heading}”`);
  }
});

test('页面资源完全自包含，不引用外部网络地址', () => {
  assert.doesNotMatch(html, /(?:src|href)\s*=\s*["']https?:\/\//i);
});

test('CSS 定义动画、滚动渐入和减少动态偏好', () => {
  assert.match(css, /@keyframes\s+[\w-]+/);
  assert.match(css, /prefers-reduced-motion\s*:\s*reduce/);
  assert.match(css, /\.reveal\s*\{/);
  assert.match(css, /\[data-theme="dark"\]/);
});

test('JavaScript 导出可独立测试的 Delivery Loop 逻辑', async () => {
  delete globalThis.CCMDemo;
  await import(`${pathToFileURL(files.js).href}?test=${Date.now()}`);
  const demo = globalThis.CCMDemo;
  assert.ok(demo, '应定义 CCMDemo 命名空间');
  assert.deepEqual([...demo.stages], ['计划', '实现', '测试', '审查', '交付']);
  assert.equal(demo.progressForStage(-1), 0);
  assert.equal(demo.progressForStage(0), 20);
  assert.equal(demo.progressForStage(demo.stages.length - 1), 100);
  assert.equal(demo.counterValue(0, 100), 0);
  assert.equal(demo.counterValue(1, 100), 100);
  assert.match(js, /typeof document === ['"]undefined['"]/);
});

test('主题存储只能通过安全助手访问，主内容可接收跳转焦点', () => {
  assert.doesNotMatch(js, /localStorage\s*\.\s*(getItem|setItem)/);
  assert.match(html, /<main(?=[^>]*\bid="main")(?=[^>]*\btabindex="-1")[^>]*>/);
});
