"""spike-cube-look の撮影：光の案（0=いま、A=天井の光、B=ハッチの漏れ光、AB=両方）を、同じ部屋・同じ向きで撮って並べる。

使い方（リポジトリ直下で）:
    python3 -m http.server 8790 --directory spike-cube-look &
    python3 spike-cube-look/tools/capture_look.py [--quick]

?still=1 で開き（描画ループを止める）、__cube の関数で状態を決めて1フレームずつ描いてから撮る。
"""
import argparse, json, pathlib, sys
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "notes" / "screens"
TMP = ROOT / "spike-cube-look" / "out"
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
IGNORE = ("GPU stall", "GL Driver Message")
FONTS = ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
         "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"]


def font(size):
    for f in FONTS:
        if pathlib.Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


LOOKS = [("0", "いま（照明なし）"), ("A", "A 天井の光"), ("B", "B ハッチの漏れ光"), ("AB", "A+B")]
# (名前, 部屋, 準備のJS, 説明)
VIEWS = [
    ("largest", "社会保障関係費/年金給付費", "await __cube.setEye(1.6, 8);", "年金給付費 27×18×29m（目の高さ1.6m、8°見上げる）"),
    ("largest-up", "社会保障関係費/年金給付費", "await __cube.setEye(1.6, 45);", "年金給付費 同じ位置で45°見上げる"),
    ("largest-back", "社会保障関係費/年金給付費", "await __cube.setEye(1.6, 5); await __cube.look(__cube.state().yaw + 110, 5);", "年金給付費 横の長い壁（27m）を見る"),
    ("small", "社会保障関係費/雇用労災対策費", "await __cube.setEye(1.6, 0);", "雇用労災対策費 2.9×2.1×7.3m（目の高さ1.6m）"),
    ("yobi", "予備費", "await __cube.setEye(1.6, 3);", "予備費 9.6×10×10m（最初の部屋、目の高さ1.6m）"),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8790/cube/")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--w", type=int, default=1280)
    ap.add_argument("--h", type=int, default=720)
    a = ap.parse_args()
    TMP.mkdir(parents=True, exist_ok=True)
    logs = []
    shots = {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        pg = b.new_page(viewport={"width": a.w, "height": a.h})
        pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and not any(s in m.text for s in IGNORE) else None)
        pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
        pg.goto(a.base + "?still=1")
        pg.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=180000)
        views = VIEWS[:1] + VIEWS[3:4] if a.quick else VIEWS
        for vname, room, prep, cap in views:
            for lk, lcap in LOOKS:
                pg.evaluate("async (a) => { await __cube.setLook(a.lk); await __cube.goto(a.room); " + prep + " await __cube.applyLookNow(); }", {"lk": lk, "room": room})
                path = TMP / f"{vname}-{lk}.png"
                pg.screenshot(path=str(path))
                shots[(vname, lk)] = path
                print("  ", path.name)
        b.close()
    for l in logs:
        print("  console:", l)
    # 一覧：行 = 部屋・向き、列 = 光の案
    def sheet(rows, looks, out, w=480):
        f, fh = font(16), font(15)
        ims = {k: Image.open(v) for k, v in shots.items()}
        any_im = next(iter(ims.values()))
        ch = int(any_im.height * w / any_im.width)
        head, cap_w = 28, 0
        sh = Image.new("RGB", (w * len(looks), head + (ch + 26) * len(rows)), (255, 255, 255))
        d = ImageDraw.Draw(sh)
        for j, (lk, lcap) in enumerate(looks):
            d.text((j * w + 8, 5), lcap, fill=(20, 24, 31), font=f)
        for i, (vname, room, prep, cap) in enumerate(rows):
            y = head + i * (ch + 26)
            for j, (lk, lcap) in enumerate(looks):
                im = ims.get((vname, lk))
                if im:
                    sh.paste(im.resize((w, ch)), (j * w, y))
            d.text((8, y + ch + 3), cap, fill=(20, 24, 31), font=fh)
        sh.save(out)
        print("→", out)
    rows = [v for v in VIEWS if (v[0], "0") in shots]
    sheet(rows, LOOKS[:3], OUT / "cube-look-sheet.png")
    sheet(rows, LOOKS, OUT / "cube-look-sheet-ab.png", w=400)
    for (vname, lk), path in shots.items():
        if vname in ("largest", "small", "largest-up", "largest-eye", "yobi"):
            pass
    sys.exit(1 if any(l[0] in ("error", "pageerror") for l in logs) else 0)


if __name__ == "__main__":
    main()
