#!/usr/bin/env bash
set -euo pipefail

page="docs/delivery-loop.html"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

test -s "$page" || fail "$page 不存在或为空"
grep -qi '<!DOCTYPE html' "$page" || fail "缺少 HTML doctype"
grep -q 'lang="zh-CN"' "$page" || fail "缺少 lang=zh-CN"
grep -qi 'charset="utf-8"' "$page" || fail "缺少 UTF-8 charset"

for section_id in hero intro structure usage; do
  grep -q "id=\"$section_id\"" "$page" || fail "缺少 #$section_id 区块"
done

for keyword in 介绍 结构 使用说明 触发 规划 用户决策 评审 实施 验证 交付; do
  grep -q "$keyword" "$page" || fail "缺少必要内容：$keyword"
done

grep -q '@keyframes' "$page" || fail "缺少 CSS keyframes 动画"
grep -q 'IntersectionObserver' "$page" || fail "缺少滚动显示逻辑"
grep -q 'prefers-reduced-motion' "$page" || fail "缺少减少动态效果保护"
grep -Eq "['\"]IntersectionObserver['\"] in window" "$page" || fail "必须先检测 IntersectionObserver 能力"

if grep -q 'setInterval' "$page"; then
  script_content="$(sed -n '/<script>/,/<\/script>/p' "$page")"
  grep -q 'matchMedia' <<<"$script_content" || fail "JS 定时器必须检查 matchMedia"
  grep -q 'prefers-reduced-motion' <<<"$script_content" || fail "JS 定时器必须遵守 reduced motion"
fi

if grep -Eqi '<link([[:space:]>])|<script[^>]+src=|<img[^>]+src=' "$page" \
  || grep -Eqi 'src="https?://|href="https?://' "$page" \
  || grep -Eqi "src='https?://|href='https?://" "$page"; then
  fail "页面不得加载外部资源"
fi

test -s README.md || fail "README.md 不存在或为空"
grep -q 'docs/delivery-loop.html' README.md || fail "README.md 未链接动态介绍页"

echo "OK"
