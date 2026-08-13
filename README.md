# CCM Delivery Smoke

Disposable repository for real Claude Code Manager Delivery Loop validation.

## Delivery Loop 介绍页

[docs/delivery-loop.html](docs/delivery-loop.html) 以中文介绍 CCM Delivery Loop 的结构、阶段职责、使用步骤与结果查看方式。页面自包含、无外部依赖，克隆后用浏览器直接打开即可查看动态效果。

本地验证可运行 `bash scripts/validate-docs.sh` 完成静态检查，再运行 `npm ci && npx playwright install chromium && npm run test:browser` 完成浏览器级动态行为检查。
