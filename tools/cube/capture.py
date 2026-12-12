"""cube（docs/cube/）の撮影：主要な画を notes/screens/cube-*.png に撮り、一覧画像 cube-sheet.png にまとめる。

使い方（リポジトリ直下で）:
    python3 -m http.server 8777 --directory docs &     # 別の端末で
    python3 tools/cube/capture.py                      # PC（1280×720）とスマホ（390×844）
    python3 tools/cube/capture.py --only pc

?still=1 で開き（描画ループを止める）、__cube の関数で状態を決めて1フレームずつ描いてから撮る。
コンソールの error・pageerror・読み込み失敗があれば終了コード 1。
"""
import argparse, json, pathlib, random, sys
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "notes" / "screens"
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
IGNORE = ("GPU stall", "GL Driver Message")
FONT_CANDIDATES = ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
                   "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]


def font(size):
    for f in FONT_CANDIDATES:
        if pathlib.Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def open_page(browser, base, vp, logs):
    pg = browser.new_page(viewport={"width": vp[0], "height": vp[1]})
    pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and not any(s in m.text for s in IGNORE) else None)
    pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    pg.on("requestfailed", lambda r: logs.append(("requestfailed", r.url)))
    pg.goto(base + "?still=1")
    pg.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=180000)
    return pg


def ev(pg, js, arg=None):
    return pg.evaluate("async (a) => { " + js + " }", arg)


def snap(pg, name, caption, shots):
    path = OUT / f"cube-{name}.png"
    pg.screenshot(path=str(path))
    st = pg.evaluate("() => __cube.state()")
    shots.append({"name": name, "file": path.name, "caption": caption, "room": st["roomId"], "mode": st["mode"],
                  "yaw": round(st["yaw"], 1), "pitch": round(st["pitch"], 1), "pos": [round(v, 2) for v in st["pos"]]})
    print(f"  {path.name}: {caption}")


FIRST_WALL = "const h = __cube.hatches().filter(x => x.kind === 'wall' && x.screen.onScreen).sort((a, b) => b.toValue - a.toValue)[0]; "


def pc(browser, base, logs, shots):
    pg = open_page(browser, base, (1280, 720), logs)
    snap(pg, "01-start", "予備費の部屋の正面（最初の画。案内つき）", shots)
    ev(pg, "await __cube.look(__cube.state().yaw, 62);")
    snap(pg, "02-up", "予備費の部屋で見上げる（天井のハッチの向こうに上の部屋）", shots)
    ev(pg, "await __cube.look(__cube.state().yaw, -58);")
    snap(pg, "03-down", "予備費の部屋で見下ろす（床の文字と人影）", shots)
    ev(pg, "await __cube.goto('予備費');")
    ev(pg, FIRST_WALL + "await __cube.hover(h.id, { x: h.screen.x, y: h.screen.y });")
    snap(pg, "04-hover", "ハッチにカーソルを重ねる（縁が強調され、行き先が読める）", shots)
    ev(pg, "await __cube.hover(null);")
    info = ev(pg, FIRST_WALL + "return { id: h.id, ...__cube.transitInfo(h.id) };")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": info["id"], "u": info["uWall"]})
    snap(pg, "05-through-wall", f"ハッチをくぐる途中（壁の中心面の0.9m手前、u={info['uWall']:.2f}／{info['duration']:.1f}秒）", shots)
    ev(pg, "__cube._restore();")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": info["id"], "u": info["uBefore"]})
    snap(pg, "06-approach", f"ハッチへ向かう（2m 手前、u={info['uBefore']:.2f}）", shots)
    ev(pg, "__cube._restore();")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": info["id"], "u": info["uAfter"]})
    snap(pg, "06b-after", f"くぐり抜けた直後（u={info['uAfter']:.2f}）", shots)
    ev(pg, "__cube._restore();")
    up = ev(pg, "const h = __cube.hatches().find(x => x.kind === 'up'); return { id: h.id, ...__cube.transitInfo(h.id) };")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": up["id"], "u": up["uBefore"]})
    snap(pg, "07-going-up", "天井のハッチへ上がっていく途中", shots)
    ev(pg, "__cube._restore();")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": up["id"], "u": up["uAfter"]})
    snap(pg, "08-up-arrive", "上の部屋（防衛本省、高さ35m）へ抜けたところ", shots)
    ev(pg, "__cube._restore();")
    ev(pg, "await __cube.goto('社会保障関係費/年金給付費');")
    snap(pg, "09-largest", "いちばん大きい部屋（年金給付費 13.9兆円）", shots)
    ev(pg, "await __cube.look(__cube.state().yaw + 150, 12);")
    snap(pg, "10-largest-back", "年金給付費の部屋を振り返る（遠い壁の目盛り10m）", shots)
    ev(pg, "await __cube.goto('社会保障関係費/雇用労災対策費');")
    snap(pg, "11-small", "小さい部屋（雇用労災対策費 456億円、幅2.9m×奥行2.1m×高さ7.3m）", shots)
    ev(pg, "await __cube.goto('恩給関係費');")
    snap(pg, "12-small-onkyu", "小さい部屋（恩給関係費 493億円。内訳4費目の一覧）", shots)
    r = ev(pg, "const r = __cube.rooms().find(x => x.name.startsWith('その他（27')); await __cube.goto(r.id); return r.id;")
    ev(pg, "await __cube.lookAtList();")
    snap(pg, "13-merged-list", "まとめた部屋（食料安定供給関係費のその他27費目）の一覧", shots)
    # 歩いてから外へ
    ev(pg, "await __cube.goto('予備費');")
    rnd = random.Random(3)
    for i in range(10):
        hs = ev(pg, "return __cube.hatches();")
        vis = set(ev(pg, "return [...__cube.S.visited];"))
        cand = [h for h in hs if h["to"] not in vis] or hs
        h = rnd.choice(cand)
        ev(pg, "await __cube.move(a);", h["id"])
    snap(pg, "14-after-walk", f"10回移動したあと（{ev(pg, 'return __cube.state().room.name;')}）", shots)
    ev(pg, "await __cube.exit();")
    snap(pg, "15-outside", "外へ出る：全体像（訪れた部屋は濃く、道筋は線）", shots)
    ev(pg, "await __cube.orbit(225, 28);")
    snap(pg, "16-outside-rotated", "全体像を回したところ（角の立方体が予備費）", shots)
    ev(pg, "await __cube.enter();")
    snap(pg, "17-back-inside", "中へ戻る（もとの部屋・向き）", shots)
    pg.close()


def phone(browser, base, logs, shots):
    pg = open_page(browser, base, (390, 844), logs)
    snap(pg, "m1-start", "スマホ縦：予備費の部屋（最初の画）", shots)
    ev(pg, FIRST_WALL.replace("x.screen.onScreen", "x.screen.onScreen") + "await __cube.select(h.id);")
    snap(pg, "m2-select", "スマホ縦：ハッチを選んだところ（Tab と同じ）", shots)
    ev(pg, "await __cube.select(null); await __cube.goto('社会保障関係費/年金給付費');")
    snap(pg, "m3-largest", "スマホ縦：年金給付費の部屋", shots)
    ev(pg, "await __cube.exit();")
    snap(pg, "m4-outside", "スマホ縦：外から見た全体像", shots)
    pg.close()


def sheet(shots, names, out, cols=3, w=640):
    pick = [s for s in shots if s["name"] in names]
    pick.sort(key=lambda s: names.index(s["name"]))
    ims = [Image.open(OUT / s["file"]) for s in pick]
    cap_h = 34
    cells = []
    for s, im in zip(pick, ims):
        scale = w / im.width
        cells.append(im.resize((int(im.width * scale), int(im.height * scale))))
    cw = w
    ch = max(c.height for c in cells) + cap_h
    rows = (len(cells) + cols - 1) // cols
    sh = Image.new("RGB", (cw * cols, ch * rows), (255, 255, 255))
    d = ImageDraw.Draw(sh)
    f = font(17)
    for i, (s, c) in enumerate(zip(pick, cells)):
        x, y = (i % cols) * cw, (i // cols) * ch
        sh.paste(c, (x + (cw - c.width) // 2, y))
        d.text((x + 8, y + c.height + 6), f"{s['name']}  {s['caption']}", fill=(20, 24, 31), font=f)
    sh.save(out)
    print(f"→ {out.relative_to(ROOT)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8777/cube/")
    ap.add_argument("--only", choices=["pc", "phone"])
    a = ap.parse_args()
    logs, shots = [], []
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        if a.only != "phone":
            pc(b, a.base, logs, shots)
        if a.only != "pc":
            phone(b, a.base, logs, shots)
        b.close()
    (OUT / "cube-shots.json").write_text(json.dumps(shots, ensure_ascii=False, indent=2))
    if a.only is None:
        sheet(shots, ["01-start", "02-up", "03-down", "04-hover", "06-approach", "05-through-wall", "07-going-up", "08-up-arrive", "09-largest", "11-small", "13-merged-list", "15-outside"], OUT / "cube-sheet.png")
        sheet(shots, ["m1-start", "m2-select", "m3-largest", "m4-outside"], OUT / "cube-sheet-phone.png", cols=4, w=390)
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed")]
    for l in logs:
        print("  console:", l)
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
