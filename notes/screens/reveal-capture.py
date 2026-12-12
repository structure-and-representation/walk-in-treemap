"""種明かしの確認ページ（docs/flat/dev/reveal.html）を時刻ごとに撮り、一覧画像と一致判定を出す。

使い方:
    cd docs && python3 -m http.server 8767     # 別の端末で
    python3 notes/screens/reveal-capture.py    # 既定：横長・縦長、wall2=1.1
    python3 notes/screens/reveal-capture.py --wall2 2.5 --route keep

出力（notes/screens/）:
    reveal-sheet-<向き>.png   2秒おき＋要所の一覧
    reveal-final-<向き>.png   最後のフレーム（重ね表示あり）
    reveal-final-canvas-<向き>.png  最後のフレーム（キャンバスのみ。画素の判定に使った画）
GPU のない環境なので SwiftShader で WebGL を動かし、描画ループは回さず（?still=1）、__dev.seek(u) で1フレームずつ描く。
コンソールの error・pageerror・読み込み失敗、または一致判定の不合格で終了コード 1。
"""
import argparse, io, json, pathlib, sys
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--base", default="http://localhost:8767/flat/dev/reveal.html")
ap.add_argument("--wall2", default="1.1")
ap.add_argument("--route", default="fade")
ap.add_argument("--sizes", default="landscape,portrait")
args = ap.parse_args()

OUT = pathlib.Path(__file__).parent
SIZES = {"landscape": (1280, 720, 1), "portrait": (390, 844, 2), "fullhd": (1920, 1080, 1)}
TIMES = [0, 2, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 26, 28, 30, 32]  # 2026-12-12 の時間割（斜めの区間 8〜12秒）に合わせた
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
PHASE = {"hold": "R0", "rise": "R1", "crane": "R2", "beat": "R2h", "flatten": "R3", "final": "R4", "end": "END"}


def font(size):
    for p in ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]:
        try:
            return ImageFont.truetype(p, size)
        except OSError:
            pass
    return ImageFont.load_default()


def fit_band(samp, k0, bw, ex, half=7):
    """3D 側（reveal.html の pixelCheck）と同じ帯のモデルで、線の中心を求める。"""
    def ov(a0, a1, b0, b1):
        return max(0.0, min(a1, b1) - max(a0, b0))
    best = None
    c = ex - half + 2
    while c <= ex + half - 2:
        rows = []
        for i, L in enumerate(samp):
            x0 = k0 + i
            rows.append(([ov(x0, x0 + 1, -1e9, c - bw / 2), ov(x0, x0 + 1, c - bw / 2, c + bw / 2), ov(x0, x0 + 1, c + bw / 2, 1e9)], L))
        A = [[sum(r[a] * r[b] for r, _ in rows) for b in range(3)] for a in range(3)]
        B = [sum(r[a] * L for r, L in rows) for a in range(3)]
        det = lambda M: M[0][0]*(M[1][1]*M[2][2]-M[1][2]*M[2][1]) - M[0][1]*(M[1][0]*M[2][2]-M[1][2]*M[2][0]) + M[0][2]*(M[1][0]*M[2][1]-M[1][1]*M[2][0])
        D = det(A)
        if abs(D) > 1e-9:
            sol = [det([[B[a] if b == j else A[a][b] for b in range(3)] for a in range(3)]) / D for j in range(3)]
            sse = sum((sum(r[k] * sol[k] for k in range(3)) - L) ** 2 for r, L in rows)
            if best is None or sse < best[1]:
                best = (c, sse, sol)
        c += 0.01
    if best is None or best[2][1] - max(best[2][0], best[2][2]) < 8:
        return None
    return best[0]


fail = 0
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    for name in args.sizes.split(","):
        w, h, dpr = SIZES[name]
        page = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr)
        logs = []
        page.on("console", lambda m, logs=logs: logs.append((m.type, m.text)) if m.type in ("error",) else None)
        page.on("pageerror", lambda e, logs=logs: logs.append(("pageerror", str(e))))
        page.on("requestfailed", lambda r, logs=logs: logs.append(("requestfailed", r.url)))
        page.on("response", lambda r, logs=logs: logs.append(("http", f"{r.status} {r.url}")) if r.status >= 400 else None)
        page.goto(f"{args.base}?still=1&wall2={args.wall2}&route={args.route}")
        page.wait_for_selector("body[data-ready='1'], body[data-error='1']", timeout=60000)
        if page.evaluate("document.body.dataset.error"):
            print(name, "ERROR", page.inner_text("#status"), logs)
            fail += 1
            continue
        page.wait_for_timeout(300)

        # ---- 一覧
        frames = []
        for t in TIMES:
            st = page.evaluate(f"(() => {{ const s = __dev.seek({t}); return {{ phase: s.phase, kind: s.camera.kind, y: s.camera.position[1], fov: s.camera.fov }}; }})()")
            png = page.screenshot()
            frames.append((t, st, Image.open(io.BytesIO(png)).convert("RGB")))
        cols = 5 if w > h else 7
        tw = 360 if w > h else 180
        th = round(tw * h / w)
        lab = 22
        rows = (len(frames) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * (tw + 6) + 6, rows * (th + lab + 6) + 6), (255, 255, 255))
        d = ImageDraw.Draw(sheet)
        fnt = font(14)
        for i, (t, st, im) in enumerate(frames):
            x = 6 + (i % cols) * (tw + 6)
            y = 6 + (i // cols) * (th + lab + 6)
            sheet.paste(im.resize((tw, th), Image.LANCZOS), (x, y + lab))
            extra = f" y={st['y']:.0f}m fov={st['fov']:.1f}" if st["kind"] == "perspective" else " ortho"
            d.text((x, y + 2), f"u={t:g}s {PHASE.get(st['phase'], st['phase'])}{extra}", fill=(30, 30, 30), font=fnt)
        sheet.save(OUT / f"reveal-sheet-{name}.png")

        # ---- 最後のフレーム：数値と画素
        page.evaluate("__dev.seek(__dev.duration - 4.5)")  # 終わりの画面の前（R4 余韻、u=27.5）
        page.screenshot(path=str(OUT / f"reveal-final-{name}.png"))
        num = page.evaluate("__dev.check()")
        pre = page.evaluate("(() => { __dev.seek(18 - 1/120); return __dev.check(); })()")
        page.evaluate("(() => { __dev.setOverlay(false); __dev.seek(27.5); })()")
        page.screenshot(path=str(OUT / f"reveal-final-canvas-{name}.png"))
        pix = page.evaluate("__dev.pixelCheck()")
        # 重ね表示（SVG）の区切り線だけを黒地で撮り、同じ方法で線の中心を求めて、3D の帯の中心と比べる
        page.add_style_tag(content="#stage{visibility:hidden} body{background:#000!important} .t2d-labels{display:none} #bar,#title,#endcard{visibility:hidden}")
        page.evaluate("__dev.setOverlay(true)")
        page.wait_for_timeout(100)
        svgimg = Image.open(io.BytesIO(page.screenshot())).convert("L")
        svg_w = page.evaluate("Math.max(0.3 * __dev.state().fit.s, 1)") * dpr
        diffs = []
        for pr in pix["probes"]:
            samp = [svgimg.getpixel((pr["along"], k) if pr["axis"] == "x" else (k, pr["along"])) for k in range(pr["k0"], pr["k1"] + 1)]
            c = fit_band(samp, pr["k0"], svg_w, pr["expected"])
            if c is not None:
                diffs.append((abs(c - pr["found"]), abs(c - pr["expected"]), pr["id"]))
        svgpix = {"measured": len(diffs), "max_svg_vs_3d": max(d[0] for d in diffs) if diffs else None,
                  "max_svg_vs_expected": max(d[1] for d in diffs) if diffs else None}
        page.evaluate("document.querySelectorAll('style').forEach((s) => { if (s.textContent.includes('#stage{visibility:hidden}')) s.remove(); })")
        # 決定性：別の時刻からシークしても同じ画
        a = page.evaluate("(() => { __dev.seek(0); __dev.seek(16.2); return __dev.renderer.domElement.toDataURL(); })()")
        bb = page.evaluate("(() => { __dev.seek(32); __dev.seek(16.2); return __dev.renderer.domElement.toDataURL(); })()")
        det = a == bb

        print(f"== {name} {w}x{h} dpr{dpr} wall2={args.wall2} route={args.route} console={logs or 'clean'}")
        print("   最後のフレーム（数値）:", json.dumps(num, ensure_ascii=False))
        print("   切替の直前（u=18-1/120）:", json.dumps({k: pre[k] for k in ('kind', 'floorErrPx', 'wallTopErrPx', 'switchFovDeg')}, ensure_ascii=False))
        print("   画素（区切り線の帯の中心 vs worldToScreen、デバイス px）:", json.dumps({k: pix[k] for k in ('dpr', 'measured', 'skipped', 'maxErr', 'medianErr')}))
        for wst in pix["worst"][:3]:
            print("     worst", json.dumps(wst, ensure_ascii=False))
        print("   画素（重ね表示の線の中心 vs 3D の帯の中心、デバイス px）:", json.dumps(svgpix))
        print("   決定性（0→16.2 と 32→16.2 の画素一致）:", det)
        bad = logs or num["floorErrPx"] > 0.01 or num["wallTopErrPx"] > 0.01 or num["svgErrPx"] > 0.5 \
            or pre["wallTopErrPx"] > 0.5 or pix["maxErr"] is None or pix["maxErr"] > 1.0 or not det \
            or svgpix["max_svg_vs_3d"] is None or svgpix["max_svg_vs_3d"] > 1.0
        if bad:
            fail += 1
            print("   NG")
        page.close()
    b.close()
sys.exit(1 if fail else 0)
