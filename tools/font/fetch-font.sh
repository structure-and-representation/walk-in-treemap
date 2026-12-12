#!/bin/sh
# Noto Sans JP の Bold（日本語向けサブセットOTF, Version 2.004, SIL OFL 1.1）を tools/font/src-fonts/ に取得する。
# 出典: https://github.com/notofonts/noto-cjk/tree/main/Sans/SubsetOTF/JP
# src-fonts/ は .gitignore 済み（約4.6MB）。すでにあれば何もしない（FORCE=1 で取り直す）。
set -eu
dir="$(cd "$(dirname "$0")" && pwd)/src-fonts"
mkdir -p "$dir"
if [ -f "$dir/NotoSansJP-Bold.otf" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "src-fonts/NotoSansJP-Bold.otf はすでにあります（取り直すなら FORCE=1）"
  exit 0
fi
curl -fsSL -o "$dir/NotoSansJP-Bold.otf" \
  "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/JP/NotoSansJP-Bold.otf"
curl -fsSL -o "$dir/LICENSE-NotoCJK-OFL.txt" "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/LICENSE"
ls -la "$dir"
