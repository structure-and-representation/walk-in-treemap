#!/bin/sh
# cube 用のフォント（Noto Sans JP Bold のサブセット）を作る。共有の docs/fonts/ と docs/js/text/metrics.js は変えない。
#   入力：docs/data/budget.json の title・name、tools/font/extra-chars.txt、tools/cube/extra-chars.txt（cube の3D空間の文言）
#   出力：docs/cube/fonts/CubeSansJP-Bold.subset.woff、docs/cube/fonts/OFL.txt、docs/cube/js/fontChars.js（収録文字の一覧）
# 原本は tools/font/src-fonts/NotoSansJP-Bold.otf（無ければ tools/font で npm run font:fetch）。
# 3D に出す文言を足したら tools/cube/extra-chars.txt に書いて、これを実行する。
set -e
cd "$(dirname "$0")/../.."
mkdir -p docs/cube/fonts
node tools/font/collect-chars.mjs --out tools/cube/chars.txt docs/data/budget.json tools/font/extra-chars.txt tools/cube/extra-chars.txt
python3 tools/font/make-subset.py tools/font/src-fonts/NotoSansJP-Bold.otf tools/cube/chars.txt docs/cube/fonts/CubeSansJP-Bold.subset.woff
cp docs/fonts/OFL.txt docs/cube/fonts/OFL.txt
python3 - <<'PY'
import json
from fontTools.ttLib import TTFont
f = TTFont('docs/cube/fonts/CubeSansJP-Bold.subset.woff')
cmap = f.getBestCmap()
chars = ''.join(sorted(chr(c) for c in cmap if c >= 0x20))
want = open('tools/cube/chars.txt', encoding='utf-8').read().replace('\n', '')
miss = [c for c in want if ord(c) not in cmap and c not in ' 　']
open('docs/cube/js/fontChars.js', 'w', encoding='utf-8').write(
  '// 自動生成（tools/cube/make-font.sh）。cube 用フォントの収録文字。\nexport const FONT_CHARS = ' + json.dumps(chars, ensure_ascii=False) + ';\n')
print(f'{len(chars)} 字を収録。足りない文字: {"".join(miss) or "なし"}')
PY
ls -la docs/cube/fonts
