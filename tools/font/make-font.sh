#!/bin/sh
# 共有のフォント（Noto Sans JP Bold のサブセット）を作る。立方体の版（docs/）と平屋の版（docs/flat/）が同じ1つのフォントを使う。
#   入力：docs/data/budget.json の title・name、tools/font/extra-chars.txt（平屋の版の文言）、tools/cube/extra-chars.txt（立方体の版の文言）
#   出力：docs/fonts/WalkSansJP-Bold.subset.woff と OFL.txt（同梱済み）
#         docs/flat/js/text/metrics.js（平屋の版：収録文字と字幅）、docs/js/fontChars.js（立方体の版：収録文字の一覧）
# 原本は tools/font/src-fonts/NotoSansJP-Bold.otf（無ければ tools/font で npm run font:fetch）。
# 3D に出す文言を足したら、tools/cube/extra-chars.txt（または tools/font/extra-chars.txt）に書いて、これを実行する。
set -e
cd "$(dirname "$0")/../.."
node tools/font/collect-chars.mjs --out tools/font/chars.txt docs/data/budget.json tools/font/extra-chars.txt tools/cube/extra-chars.txt
python3 tools/font/make-subset.py tools/font/src-fonts/NotoSansJP-Bold.otf tools/font/chars.txt docs/fonts/WalkSansJP-Bold.subset.woff
python3 tools/font/make-metrics.py docs/fonts/WalkSansJP-Bold.subset.woff docs/flat/js/text/metrics.js
python3 - <<'PY'
import json
from fontTools.ttLib import TTFont
f = TTFont('docs/fonts/WalkSansJP-Bold.subset.woff')
cmap = f.getBestCmap()
chars = ''.join(sorted(chr(c) for c in cmap if c >= 0x20))
want = open('tools/font/chars.txt', encoding='utf-8').read().replace('\n', '')
miss = [c for c in want if ord(c) not in cmap and c not in ' 　']
open('docs/js/fontChars.js', 'w', encoding='utf-8').write(
  '// 自動生成（tools/font/make-font.sh）。共有のフォント（docs/fonts/）の収録文字。\nexport const FONT_CHARS = ' + json.dumps(chars, ensure_ascii=False) + ';\n')
print(f'{len(chars)} 字を収録。足りない文字: {"".join(miss) or "なし"}')
PY
ls -la docs/fonts
