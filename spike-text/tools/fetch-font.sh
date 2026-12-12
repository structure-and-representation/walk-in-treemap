#!/bin/sh
# Noto Sans JP（日本語向けサブセットOTF, Version 2.004, SIL OFL 1.1）を取得する。
# 出典: https://github.com/notofonts/noto-cjk/tree/main/Sans/SubsetOTF/JP
set -eu
dir="$(dirname "$0")/src-fonts"
mkdir -p "$dir"
for w in Bold Regular; do
  curl -fsSL -o "$dir/NotoSansJP-$w.otf" \
    "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/JP/NotoSansJP-$w.otf"
done
curl -fsSL -o "$dir/LICENSE-NotoCJK-OFL.txt" "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/LICENSE"
ls -la "$dir"
