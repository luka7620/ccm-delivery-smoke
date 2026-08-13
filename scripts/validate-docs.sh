#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

require_file() {
  [[ -s "$1" ]] || fail "$1 不存在或为空"
}

require_fixed() {
  grep -Fq "$2" "$1" || fail "$1 缺少内容标记：$2"
}

html=${1:-'docs/delivery-loop.html'}

require_file 'README.md'
require_fixed 'README.md' 'docs/delivery-loop.html'
require_file "$html"

grep -Eiq '<!DOCTYPE[[:space:]]+html>' "$html" || fail 'HTML 缺少 <!DOCTYPE html>'
grep -Eiq "<html[^>]+lang=[\"']zh" "$html" || fail 'HTML 缺少中文 lang 属性'
grep -Eiq "<meta[^>]+charset=[\"']?utf-8" "$html" || fail 'HTML 缺少 utf-8 charset'
grep -Eiq '</html[[:space:]]*>' "$html" || fail 'HTML 缺少 </html>'

for marker in 'Planning' 'Coding' 'Pre-review' 'Publish PR' 'PR Monitor' '结构' '使用步骤' '结果查看' '下一轮'; do
  require_fixed "$html" "$marker"
done

for marker in '@keyframes' 'IntersectionObserver' 'prefers-reduced-motion' "classList.add('js')"; do
  require_fixed "$html" "$marker"
done

if grep -Eiq "(src|href|srcset|poster|data|action)[[:space:]]*=[[:space:]]*[\"']?[[:space:]]*(https?:)?//" "$html"; then
  fail 'HTML 包含外部资源属性引用'
fi
if grep -Eiq "url\\([[:space:]]*[\"']?[[:space:]]*(https?:)?//" "$html"; then
  fail 'HTML 包含外部 CSS url() 引用'
fi
if grep -Eiq "<script[^>]*[[:space:]]src[[:space:]]*=|<link[^>]+rel[[:space:]]*=[[:space:]]*[\"']?[[:space:]]*stylesheet|@import" "$html"; then
  fail 'HTML 包含外部脚本、样式表或 @import'
fi

style_count=$({ grep -Eio '<style([[:space:]>])' "$html" || true; } | wc -l | tr -d '[:space:]')
script_count=$({ grep -Eio '<script([[:space:]>])' "$html" || true; } | wc -l | tr -d '[:space:]')
[[ "$style_count" == '1' ]] || fail "HTML 必须恰有一个 <style> 块，实际为 $style_count"
[[ "$script_count" == '1' ]] || fail "HTML 必须恰有一个 <script> 块，实际为 $script_count"

printf '%s\n' 'OK: README、HTML 结构、中文内容、动态增强、自包含与单块约束全部通过'
