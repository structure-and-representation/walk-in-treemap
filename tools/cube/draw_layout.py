"""3Dツリーマップの分割（docs/cube/js/layout3d.js）を、断面図と層ごとの平面図にする。ブラウザなしで動く。

使い方（リポジトリ直下で）:
    python3 tools/cube/draw_layout.py                       # → notes/screens/cube-layout-sections.png, cube-layout-layers.png
    python3 tools/cube/draw_layout.py --module /tmp/old.js --out notes/screens/cube-layout-before --title 改良前

- 断面図（sections）：予備費の中心を通る3つの断面。上から（水平の断面、y = 予備費の中心の高さ）、正面から（z = 一定）、横から（x = 一定）。
- 平面図（layers）：高さ 4m から 8m おきの水平の断面。
部屋は区分の色（docs/js/palette.js）、名前と縦横高さの比を書く。比が3を超える部屋は赤い字、予備費は朱の太枠。
"""
import argparse, json, pathlib, subprocess
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
FONTS = ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
         "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]


def font(size):
    for f in FONTS:
        if pathlib.Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


DUMP = r"""
const [mod, minOku] = process.argv.slice(1);
const { buildRooms } = await import(mod);
const { sectionColor, roomColor } = await import(process.env.PALETTE);
const fs = await import('node:fs');
const data = JSON.parse(fs.readFileSync(process.env.DATA, 'utf8'));
const L = buildRooms(data, minOku ? { minOku: Number(minOku) } : {});
const secIndex = new Map(L.sections.map((s) => [s.id, s.index]));
console.log(JSON.stringify({ edge: L.edge, rooms: L.rooms.map((r) => ({ id: r.id, name: r.name, section: r.sectionName,
  box: r.box, aspect: r.aspect, color: roomColor(sectionColor(r.sectionName, secIndex.get(r.sectionId)), r.variant % 4, 'room') })) }));
"""


def load(module, min_oku=None):
    env = {"PALETTE": str(ROOT / "docs/js/palette.js"), "DATA": str(ROOT / "docs/data/budget.json"), "PATH": "/usr/bin:/bin:/usr/local/bin"}
    import os
    env = {**os.environ, **env}
    out = subprocess.run(["node", "--input-type=module", "-e", DUMP, str(module), str(min_oku or "")], capture_output=True, text=True, env=env, check=True)
    return json.loads(out.stdout)


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def lighten(rgb, t):
    return tuple(int(c + (255 - c) * t) for c in rgb)


def panel(L, axis, at, title, px=560, pad=34):
    """axis の座標が at の断面。返すのは画像。横軸・縦軸は（上から：x, z）（正面：x, y）（横：z, y）。"""
    E = L["edge"]
    if axis == 1:
        hx, vy, flip_v = 0, 2, False   # 上から：x 右、z 下（手前 +z が下）
        names = ("x →", "z ↓（下が手前 +z）")
    elif axis == 2:
        hx, vy, flip_v = 0, 1, True    # 正面から（+z 側）：x 右、y 上
        names = ("x →", "y ↑")
    else:
        hx, vy, flip_v = 2, 1, True    # 横から（+x 側）：z 左向き… 見やすさのため z を右へ
        names = ("z →（右が手前 +z）", "y ↑")
    lo = [-E / 2, 0, -E / 2]
    s = px / E
    W, H = px + pad * 2, px + pad * 2 + 30
    im = Image.new("RGB", (W, H), (250, 250, 248))
    d = ImageDraw.Draw(im)
    f_t, f_n, f_s = font(17), font(12), font(10)
    d.text((pad, 6), title, fill=(30, 30, 30), font=f_t)
    d.text((pad, 30 + pad - 16), f"横：{names[0]}　縦：{names[1]}", fill=(90, 90, 90), font=f_s)

    def X(v):
        return pad + (v - lo[hx]) * s

    def Y(v):
        return 30 + pad + ((E - (v - lo[vy])) if flip_v else (v - lo[vy])) * s

    hit = [r for r in L["rooms"] if r["box"]["min"][axis] <= at < r["box"]["max"][axis]]
    for r in hit:
        b = r["box"]
        x0, x1 = X(b["min"][hx]), X(b["max"][hx])
        y0, y1 = sorted((Y(b["min"][vy]), Y(b["max"][vy])))
        col = lighten(hex_rgb(r["color"]), 0.25)
        d.rectangle([x0, y0, x1, y1], fill=col, outline=(40, 40, 40), width=1)
    for r in hit:
        b = r["box"]
        x0, x1 = X(b["min"][hx]), X(b["max"][hx])
        y0, y1 = sorted((Y(b["min"][vy]), Y(b["max"][vy])))
        if r["name"] == "予備費":
            d.rectangle([x0 + 1, y0 + 1, x1 - 1, y1 - 1], outline=(230, 60, 20), width=4)
        w, h = x1 - x0, y1 - y0
        bad = r["aspect"] > 3
        if w > 34 and h > 22:
            name = r["name"]
            maxc = max(2, int(w / 12.5))
            if len(name) > maxc:
                name = name[:maxc - 1] + "…"
            d.text((x0 + 3, y0 + 2), name, fill=(20, 20, 20), font=f_n)
            d.text((x0 + 3, y0 + 16), f"{r['aspect']:.1f}", fill=(200, 20, 20) if bad else (70, 70, 70), font=f_s)
        elif w > 14 and h > 11:
            d.text((x0 + 2, y0 + 1), f"{r['aspect']:.1f}", fill=(200, 20, 20) if bad else (70, 70, 70), font=f_s)
    d.rectangle([pad, 30 + pad, pad + px, 30 + pad + px], outline=(0, 0, 0), width=2)
    # 10m の目盛り
    for k in range(0, int(E) + 1, 10):
        d.line([X(lo[hx] + k), 30 + pad + px, X(lo[hx] + k), 30 + pad + px + 5], fill=(0, 0, 0))
        d.text((X(lo[hx] + k) - 6, 30 + pad + px + 6), f"{k}", fill=(90, 90, 90), font=f_s)
    return im


def sheet(panels, cols, title):
    w, h = panels[0].size
    rows = (len(panels) + cols - 1) // cols
    im = Image.new("RGB", (w * cols, h * rows + 34), (255, 255, 255))
    ImageDraw.Draw(im).text((10, 6), title, fill=(0, 0, 0), font=font(20))
    for i, p in enumerate(panels):
        im.paste(p, ((i % cols) * w, 34 + (i // cols) * h))
    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--module", default=str(ROOT / "docs/cube/js/layout3d.js"))
    ap.add_argument("--out", default=str(ROOT / "notes/screens/cube-layout"))
    ap.add_argument("--title", default="改良後")
    ap.add_argument("--minOku", type=float, default=None)
    ap.add_argument("--no-layers", action="store_true")
    a = ap.parse_args()
    L = load(a.module, a.minOku)
    E = L["edge"]
    cube = next((r for r in L["rooms"] if r["name"] == "予備費"), None)
    c = [(cube["box"]["min"][k] + cube["box"]["max"][k]) / 2 for k in range(3)] if cube else [0, E / 2, 0]
    over3 = sum(r["aspect"] > 3 for r in L["rooms"])
    worst = max(r["aspect"] for r in L["rooms"])
    head = f"{a.title}：部屋 {len(L['rooms'])}、縦横高さの比の最悪値 {worst:.2f}、比が3を超える部屋 {over3}（赤い数字）。朱の太枠が予備費。数字は部屋の比"
    ps = [panel(L, 1, c[1], f"上から（高さ y = {c[1]:.1f}m の水平断面）"),
          panel(L, 2, c[2], f"正面から（z = {c[2]:.1f}m の断面）"),
          panel(L, 0, c[0], f"横から（x = {c[0]:.1f}m の断面）")]
    sheet(ps, 3, head + "　— 予備費の中心を通る断面").save(a.out + "-sections.png")
    print(a.out + "-sections.png")
    if not a.no_layers:
        hs = [4 + 8 * i for i in range(7) if 4 + 8 * i < E]
        ps = [panel(L, 1, y, f"高さ {y:.0f}m の平面（上から）", px=420, pad=26) for y in hs]
        sheet(ps, 4, head + "　— 層ごとの平面図").save(a.out + "-layers.png")
        print(a.out + "-layers.png")


if __name__ == "__main__":
    main()
