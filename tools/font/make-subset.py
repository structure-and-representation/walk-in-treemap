#!/usr/bin/env python3
"""Noto Sans JP Bold から、必要な文字だけを抜き出して .woff にする。

使い方:
  python3 tools/font/make-subset.py SRC.otf CHARS.txt OUT.woff

- troika-three-text は .ttf/.otf/.woff を読める（.woff2 は読めない）ので、出力は .woff。
- ヒンティングと GSUB/GPOS 等のレイアウト機能は落とす（横書きの固定表示では不要。字詰め・縦書きは使わない）。
- OFL 1.1 では「サブセット化＝改変版」になるため、フォント名を変更し（Reserved Font Name は 'Source'、
  Noto は Google の商標でもある）、著作権・ライセンス情報（nameID 0, 13, 14）は残す。
  OFL.txt を同じ場所（docs/fonts/）に置くこと。
"""
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

src, chars_file, dst = sys.argv[1:4]

text = open(chars_file, encoding='utf-8').read().replace('\n', '').replace('\r', '')
opts = subset.Options()
opts.flavor = 'woff2' if dst.endswith('.woff2') else ('woff' if dst.endswith('.woff') else None)
opts.hinting = False
opts.desubroutinize = True
opts.notdef_outline = True
opts.layout_features = []
opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17]
opts.drop_tables += ['DSIG']

font = TTFont(src)
ss = subset.Subsetter(opts)
ss.populate(text=text)
ss.subset(font)

style = 'Bold' if 'Bold' in os.path.basename(src) else 'Regular'
family = 'WalkSansJP'
for rec in font['name'].names:
    if rec.nameID == 1:
        rec.string = family
    if rec.nameID == 4:
        rec.string = f'{family} {style}'
    if rec.nameID == 6:
        rec.string = f'{family}-{style}'
    if rec.nameID in (16, 17):
        rec.string = family if rec.nameID == 16 else style
font['name'].setName(f'Subset of Noto Sans JP {style} (SIL OFL 1.1) made for walk-in-treemap', 10, 3, 1, 0x409)

font.flavor = opts.flavor
os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
font.save(dst)
n = len(font.getBestCmap())
print(f'{dst}: {os.path.getsize(dst):,} bytes, {n} codepoints')
