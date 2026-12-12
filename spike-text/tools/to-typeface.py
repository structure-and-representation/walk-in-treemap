#!/usr/bin/env python3
"""【測定用】サブセット済みフォントを three.js の typeface.json 形式に変換する（facetype.js 相当）。
TextGeometry の「ファイルサイズ・三角形数」を実測するために使った。本番では使わない。
使い方: python3 tools/to-typeface.py fonts/WalkSansJP-Bold.subset.woff out/typeface-measure.json
"""
import json, sys
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import DecomposingRecordingPen

src, dst = sys.argv[1:3]
f = TTFont(src)
gs = f.getGlyphSet(); cmap = f.getBestCmap(); hmtx = f['hmtx']
r = lambda v: str(int(round(v)))
glyphs = {}
for cp, name in cmap.items():
    pen = DecomposingRecordingPen(gs); gs[name].draw(pen)
    o = []
    for op, args in pen.value:
        if op == 'moveTo':  o += ['m', *map(r, args[0])]
        elif op == 'lineTo': o += ['l', *map(r, args[0])]
        elif op == 'curveTo':  # cubic: 終点, 制御点1, 制御点2
            (c1, c2, e) = args; o += ['b', *map(r, e), *map(r, c1), *map(r, c2)]
        elif op == 'qCurveTo' and len(args) == 2:
            o += ['q', *map(r, args[1]), *map(r, args[0])]
    glyphs[chr(cp)] = {'ha': r(hmtx[name][0]), 'x_min': 0, 'x_max': 0, 'o': ' '.join(o)}
head, hhea = f['head'], f['hhea']
out = {'glyphs': glyphs, 'familyName': 'WalkSansJP', 'ascender': hhea.ascent, 'descender': hhea.descent,
       'underlinePosition': -100, 'underlineThickness': 50,
       'boundingBox': {'yMin': head.yMin, 'xMin': head.xMin, 'yMax': head.yMax, 'xMax': head.xMax},
       'resolution': f['head'].unitsPerEm, 'original_font_information': {}}
json.dump(out, open(dst, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(dst, len(glyphs), 'glyphs')
