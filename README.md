# CCM Delivery Smoke

Disposable repository for real Claude Code Manager Delivery Loop validation.

## Delivery Loop 演示页

这是一个零依赖的静态中文展示页，集中呈现 CCM Delivery Loop 的使用说明、交互式操作预览、全部功能和动态效果。页面支持明暗主题、命令复制、流程模拟、滚动渐入、数字动画与响应式布局。

### 本地查看

直接在浏览器中打开 `index.html`，或在项目根目录启动本地服务器：

页面也能在浏览器存储被禁用或通过 `file:` 地址直接打开时正常运行；此时主题选择仅在当前页面有效，刷新后不会保留。

```sh
python3 -m http.server 8000
```

然后访问 `http://localhost:8000`。

### 运行测试

需要 Node.js 18 或更高版本，无需安装任何依赖：

```sh
node --test test/*.test.mjs
```
