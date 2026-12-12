#!/usr/bin/env python3
"""サブセット済みフォントが、必要な文字をすべて持っているか確認する（CI 向け）。
使い方: python3 tools/font/check-coverage.py FONT.woff CHARS.txt
足りない文字があると exit 1。足りないまま公開すると、troika は不足分を
jsDelivr（CDN）のフォールバックフォントで補おうとして、外部通信が発生する。
"""
import sys

from fontTools.ttLib import TTFont

font, chars_file = sys.argv[1:3]
cmap = TTFont(font).getBestCmap()
need = {c for c in open(chars_file, encoding='utf-8').read() if c not in '\n\r'}
missing = sorted(c for c in need if ord(c) not in cmap)
print(f'font:check (データ・基本セット) {len(need)} 文字を確認、不足 {len(missing)} 文字 {"".join(missing)}')
sys.exit(1 if missing else 0)
