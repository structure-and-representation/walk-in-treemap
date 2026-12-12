#!/usr/bin/env python3
"""Noto Sans JP から必要な文字だけを抜き出して .woff にする。

使い方:
  python3 tools/make-subset.py NotoSansJP-Bold.otf chars.txt fonts/WalkSansJP-Bold.subset.woff

- 入力 .otf は https://github.com/notofonts/noto-cjk/tree/main/Sans/SubsetOTF/JP/ から取得する。
- troika-three-text は .ttf/.otf/.woff を読める（.woff2 は読めない）ため、出力は .woff。
- ヒンティングとGSUB/GPOS等のレイアウト機能は落とす（横書きの固定表示では不要）。
  ※縦書き(vert)・約物の詰め(palt/kern)・ルビ等が要る場合は --keep-layout で残せる。
- OFL 1.1 では「サブセット化＝改変版」になるため、フォント名を変更し、
  著作権・ライセンス情報(nameID 0,13,14)は残す。OFL.txt を同じ場所に置くこと。
"""
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

src, chars_file, dst = sys.argv[1:4]
keep_layout = '--keep-layout' in sys.argv

text = open(chars_file, encoding='utf-8').read()
opts = subset.Options()
opts.flavor = 'woff2' if dst.endswith('.woff2') else ('woff' if dst.endswith('.woff') else None)
opts.hinting = False
opts.desubroutinize = True
opts.notdef_outline = True
opts.layout_features = ['*'] if keep_layout else []
opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17]
opts.drop_tables += ['DSIG']

font = TTFont(src)
ss = subset.Subsetter(opts)
ss.populate(text=text)
ss.subset(font)

# 改変版としてフォント名を変更（Reserved Font Name は 'Source'。Notoは Google の商標でもある）
style = 'Bold' if 'Bold' in src else ('Medium' if 'Medium' in src else 'Regular')
family = 'WalkSansJP'
for rec in font['name'].names:
    if rec.nameID == 1:   rec.string = family
    if rec.nameID == 4:   rec.string = f'{family} {style}'
    if rec.nameID == 6:   rec.string = f'{family}-{style}'
    if rec.nameID in (16, 17): rec.string = family if rec.nameID == 16 else style
font['name'].setName(f'Subset of Noto Sans JP {style} (SIL OFL 1.1) made for walk-in-treemap', 10, 3, 1, 0x409)

font.flavor = opts.flavor
font.save(dst)
n = len(font.getBestCmap())
import os
print(f'{dst}: {os.path.getsize(dst):,} bytes, {n} codepoints')
