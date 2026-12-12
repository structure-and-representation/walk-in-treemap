#!/usr/bin/env python3
"""サブセット済みフォントが、必要な文字をすべて持っているか確認する（CI向け）。
使い方: python3 tools/check-coverage.py fonts/WalkSansJP-Bold.subset.woff chars-project.txt
足りない文字があると exit 1。足りないまま公開すると、troika は不足分を
jsDelivr(CDN)のフォールバックフォントで補おうとして外部通信が発生する。
"""
import sys
from fontTools.ttLib import TTFont
font, chars_file = sys.argv[1:3]
cmap = TTFont(font).getBestCmap()
need = {c for c in open(chars_file, encoding='utf-8').read() if c not in '\n\r'}
missing = sorted(c for c in need if ord(c) not in cmap)
print(f'{len(need)} chars needed, {len(missing)} missing', ''.join(missing))
sys.exit(1 if missing else 0)
