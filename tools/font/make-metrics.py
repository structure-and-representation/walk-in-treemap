#!/usr/bin/env python3
"""サブセット済みフォントから、文字の送り幅（em 単位）と収録文字の一覧を取り出して、
docs/flat/js/text/metrics.js（自動生成）を書く。レイアウトで文字列の幅を測るのと、
収録外の文字を3D空間に出さない（troika が CDN へ取りに行く）ための検査に使う。

使い方: python3 tools/font/make-metrics.py FONT.woff OUT.js
"""
import json
import sys

from fontTools.ttLib import TTFont

font_path, out_path = sys.argv[1:3]
f = TTFont(font_path)
upm = f['head'].unitsPerEm
cmap = f.getBestCmap()
hmtx = f['hmtx']
hhea = f['hhea']
os2 = f['OS/2']

advances = {}
chars = []
for cp in sorted(cmap):
    ch = chr(cp)
    chars.append(ch)
    adv = hmtx[cmap[cp]][0] / upm
    if abs(adv - 1.0) > 1e-9:
        advances[ch] = round(adv, 4)

lines = [
    '// 自動生成: tools/font/make-metrics.py（手で直さない）。フォントを作り直すと更新される。',
    f'// 元: {font_path.split("/")[-1]}（{len(chars)} 文字、unitsPerEm {upm}）',
    '',
    '/** 送り幅が 1em でない文字の幅（em 単位）。表にない文字は 1em（全角）。 */',
    'export const ADVANCES = ' + json.dumps(advances, ensure_ascii=False, separators=(',', ':')) + ';',
    '',
    '/** フォントに収録されている文字（これ以外を troika に渡すと、外部の CDN へフォントを取りに行く）。 */',
    'export const FONT_CHARS = ' + json.dumps(''.join(chars), ensure_ascii=False) + ';',
    '',
    '/** 縦方向の寸法（em 単位）。参考値。 */',
    f'export const VERTICAL = {{ ascender: {hhea.ascent / upm:.4f}, descender: {hhea.descent / upm:.4f}, capHeight: {getattr(os2, "sCapHeight", 0) / upm:.4f}, xHeight: {getattr(os2, "sxHeight", 0) / upm:.4f} }};',
    '',
]
open(out_path, 'w', encoding='utf-8').write('\n'.join(lines))
print(f'{out_path}: {len(chars)} chars, {len(advances)} with advance != 1em')
