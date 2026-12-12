"""順路の通し確認：最初から最後まで一定間隔で seek して撮り、時刻つきの一覧画像（コンタクトシート）にまとめる。

使い方（リポジトリ直下で）:
    python3 -m http.server 8765 --directory docs &      # 別の端末で
    python3 tools/playthrough.py                        # 1280×720、5秒ごと → notes/screens/playthrough-pc.png
    python3 tools/playthrough.py --step 2 --from 40 --to 80      # 区間を細かく
    python3 tools/playthrough.py --mobile               # 390×844（スマホ縦）
    python3 tools/playthrough.py --times 0 30.5 62 --name spot   # 指定した時刻だけ
    python3 tools/playthrough.py --checks               # 決定性（同じ t を2回撮って画素比較）と壁との距離の検査も行う
    python3 tools/playthrough.py --align --times 247    # 種明かしの最後の画：3D の区切り線と重ね表示（SVG）の線のずれ（デバイス px）
    （既定の時刻：順路は --step 秒ごと、種明かしの区間は --reveal-step 秒ごと、終わりの画面まで）
    python3 tools/playthrough.py --query "&wall2=2.5" --name wall25   # URL の追加クエリ

GPU のない環境では Chromium のソフトウェア描画（SwiftShader）で WebGL を動かす。
?still=1&t=0 で開き（開始画面を出さず、自動再生しない）、__wit.seek(t) で時刻を指定して1フレームずつ撮る。
コンソールの error・pageerror・読み込み失敗を集め、1件でもあれば終了コード 1。
"""
import argparse, io, json, pathlib, sys
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont, ImageChops

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "notes" / "screens"
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
FONT_CANDIDATES = ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
                   "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]


def font(size):
    for f in FONT_CANDIDATES:
        if pathlib.Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def mmss(t):
    m = int(t // 60)
    return f"{m}:{t - 60 * m:04.1f}"


def open_page(browser, base, vp, query, logs, dpr=None):
    page = browser.new_page(viewport=vp, **({"device_scale_factor": dpr} if dpr else {}))
    page.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and "GPU stall" not in m.text else None)
    page.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    page.on("requestfailed", lambda r: logs.append(("requestfailed", r.url)))
    page.goto(f"{base}?still=1&t=0{query}")
    page.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=180000)
    if page.evaluate("() => document.body.dataset.error === '1'"):
        raise SystemExit("ページの準備に失敗: " + page.inner_text("#status"))
    return page


SNAP = """(t) => { const s = __wit.seek(t); const cap = document.querySelector('.wit-caption');
  const txt = cap ? cap.innerText.trim() : '';
  return { t: s.t, roomId: s.roomId, fade: s.fade, pos: s.camera.position.map(v => +v.toFixed(2)), yaw: +(s.camera.yaw * 180 / Math.PI).toFixed(1), fov: s.camera.fov,
           clearance: +__wit.state().clearance.distance.toFixed(3), caption: txt }; }"""


def shoot(page, t):
    info = page.evaluate(SNAP, t)
    png = page.screenshot()
    return info, Image.open(io.BytesIO(png)).convert("RGB")


def contact_sheet(frames, cols, thumb_w, title):
    w0, h0 = frames[0][1].size
    th = round(thumb_w * h0 / w0)
    label_h = 40
    rows = (len(frames) + cols - 1) // cols
    head = 36
    sheet = Image.new("RGB", (cols * thumb_w + (cols + 1) * 6, head + rows * (th + label_h + 6) + 6), (245, 245, 245))
    d = ImageDraw.Draw(sheet)
    f1, f2 = font(15), font(12)
    d.text((8, 8), title, fill=(20, 20, 20), font=font(18))
    for i, (info, img) in enumerate(frames):
        r, c = divmod(i, cols)
        x, y = 6 + c * (thumb_w + 6), head + 6 + r * (th + label_h + 6)
        sheet.paste(img.resize((thumb_w, th), Image.LANCZOS), (x, y))
        room = (info.get("roomId") or "—").split("/")[-1]
        d.text((x + 2, y + th + 2), f"{mmss(info['t'])}  {room[:18]}", fill=(0, 0, 0), font=f1)
        extra = f"壁 {info['clearance']:.2f}m  yaw {info['yaw']:.0f}°" + (f"  暗 {info['fade']:.2f}" if info["fade"] > 0.001 else "")
        d.text((x + 2, y + th + 21), extra, fill=(90, 90, 90), font=f2)
    return sheet


def fit_band(samp, k0, bw, ex, half=7):
    """docs/flat/js/revealChecks.js の pixelCheck と同じ帯のモデル（床 | 幅 bw の線 | 床）で、線の中心を求める（デバイス px）。"""
    def ov(a0, a1, b0, b1):
        return max(0.0, min(a1, b1) - max(a0, b0))
    det = lambda M: M[0][0]*(M[1][1]*M[2][2]-M[1][2]*M[2][1]) - M[0][1]*(M[1][0]*M[2][2]-M[1][2]*M[2][0]) + M[0][2]*(M[1][0]*M[2][1]-M[1][1]*M[2][0])
    best, c = None, ex - half + 2
    while c <= ex + half - 2:
        rows = [([ov(k0 + i, k0 + i + 1, -1e9, c - bw / 2), ov(k0 + i, k0 + i + 1, c - bw / 2, c + bw / 2), ov(k0 + i, k0 + i + 1, c + bw / 2, 1e9)], L) for i, L in enumerate(samp)]
        A = [[sum(r[x] * r[y] for r, _ in rows) for y in range(3)] for x in range(3)]
        B = [sum(r[x] * L for r, L in rows) for x in range(3)]
        D = det(A)
        if abs(D) > 1e-9:
            sol = [det([[B[x] if y == j else A[x][y] for y in range(3)] for x in range(3)]) / D for j in range(3)]
            sse = sum((sum(r[k] * sol[k] for k in range(3)) - L) ** 2 for r, L in rows)
            if best is None or sse < best[1]:
                best = (c, sse, sol)
        c += 0.01
    if best is None or best[2][1] - max(best[2][0], best[2][2]) < 8:
        return None
    return best[0]


def align_check(page, t):
    """最後の画（終わりの画面の前）で、(1) 数値：床・壁の上端の四隅と SVG の矩形の位置、(2) 画素：キャンバスの壁の上面の帯の中心と
    worldToScreen の差、(3) 画素：SVG の線だけを黒地で撮った線の中心と、3D の帯の中心の差（いずれもデバイス px）。"""
    page.evaluate(f"__wit.seek({t})")
    num = page.evaluate("__wit.revealCheck()")
    page.evaluate("document.getElementById('overlay').style.visibility = 'hidden'")
    pix = page.evaluate("__wit.revealPixelCheck()")
    dpr = pix["dpr"]
    page.add_style_tag(content="#stage{visibility:hidden} body{background:#000!important} .t2d-labels{display:none} .wit-ui,#reveal-panel{visibility:hidden!important}")
    page.evaluate("document.getElementById('overlay').style.visibility = ''")
    page.wait_for_timeout(100)
    img = Image.open(io.BytesIO(page.screenshot())).convert("L")
    svg_w = page.evaluate("Math.max(0.3 * __wit.state().reveal.fit.s, 1)") * dpr
    diffs = []
    for pr in pix["probes"]:
        samp = [img.getpixel((pr["along"], k) if pr["axis"] == "x" else (k, pr["along"])) for k in range(pr["k0"], pr["k1"] + 1)]
        c = fit_band(samp, pr["k0"], svg_w, pr["expected"])
        if c is not None:
            diffs.append(abs(c - pr["found"]))
    page.evaluate("document.querySelectorAll('style').forEach((s) => { if (s.textContent.includes('#stage{visibility:hidden}')) s.remove(); })")
    page.evaluate(f"__wit.seek({t})")
    return {"t": t, "num": num, "dpr": dpr, "canvas_measured": pix["measured"], "canvas_vs_expected": pix["maxErr"],
            "svg_measured": len(diffs), "svg_vs_3d": max(diffs) if diffs else None}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8765/flat/")
    ap.add_argument("--step", type=float, default=5.0)
    ap.add_argument("--from", dest="t_from", type=float, default=0.0)
    ap.add_argument("--to", dest="t_to", type=float, default=None, help="既定は終わり（終わりの画面まで）")
    ap.add_argument("--reveal-step", type=float, default=2.0, help="種明かしの区間の間隔（秒）")
    ap.add_argument("--align", action="store_true", help="最後の画で 3D の区切り線と SVG の線の画素のずれを調べる")
    ap.add_argument("--dpr", type=float, default=None)
    ap.add_argument("--times", type=float, nargs="*")
    ap.add_argument("--mobile", action="store_true")
    ap.add_argument("--cols", type=int, default=None)
    ap.add_argument("--name", default=None)
    ap.add_argument("--query", default="")
    ap.add_argument("--checks", action="store_true")
    ap.add_argument("--frames", action="store_true", help="1枚ずつの画像も保存する（notes/screens/<name>/）")
    a = ap.parse_args()
    vp = {"width": 390, "height": 844} if a.mobile else {"width": 1280, "height": 720}
    name = a.name or ("playthrough-mobile" if a.mobile else "playthrough-pc")
    logs, result = [], {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        page = open_page(b, a.base, vp, a.query, logs, a.dpr)
        st = page.evaluate("() => { const s = __wit.state(); return { film: s.film, model: s.model, director: s.director }; }")
        film = st["film"]
        print(f"総時間 {film['duration']:.1f}秒（順路 {film['walkEnd']:.1f}秒＋種明かし {film['revealDuration']:.1f}秒）、人影 {st['model']['people']}、2階層目の壁 {st['model']['wallHeights']['2']}m")
        if a.times:
            times = a.times
        else:
            end = a.t_to if a.t_to is not None else film["duration"]
            we = film["walkEnd"]
            times, t = [], a.t_from
            while t < min(end, we) - 1e-6:
                times.append(round(t, 3)); t += a.step
            t = max(we, a.t_from)
            while t < end - 1e-6:
                times.append(round(t, 3)); t += a.reveal_step
            if not times or times[-1] < end - 1e-6:
                times.append(round(end, 3))
        frames = []
        for t in times:
            info, img = shoot(page, t)
            frames.append((info, img))
            print(f"  {mmss(info['t'])}  {(info['roomId'] or '—')[:34]:34}  壁 {info['clearance']:.2f}m  yaw {info['yaw']:6.1f}  fade {info['fade']:.2f}  {info['caption'][:40]}")
        if a.frames:
            (OUT / name).mkdir(parents=True, exist_ok=True)
            for info, img in frames:
                img.save(OUT / name / f"t{info['t']:06.1f}.png")
        cols = a.cols or (8 if a.mobile else 6)
        thumb = 150 if a.mobile else 300
        sheet = contact_sheet(frames, cols, thumb, f"walk-in-treemap 通し確認 {vp['width']}×{vp['height']}  {len(frames)}枚  {a.query}")
        OUT.mkdir(parents=True, exist_ok=True)
        sheet.save(OUT / f"{name}.png")
        print(f"→ {OUT / (name + '.png')}")

        if a.checks:
            # 決定性：同じ t を、別の時刻を挟んで2回撮り、画素を比べる
            det = []
            we = film["walkEnd"]
            for t in [0.8, 12.3, 61.0, 100.0, we - 3, we + 4, we + 10, we + 13.3, we + 16.5, we + 17.7, we + 24, film["duration"]]:
                _, i1 = shoot(page, t)
                shoot(page, (t * 7.3) % film["duration"])
                _, i2 = shoot(page, t)
                diff = ImageChops.difference(i1, i2).getbbox()
                det.append({"t": t, "same": diff is None})
            # 別のページで開き直しても同じ画か
            page2 = open_page(b, a.base, vp, a.query, logs, a.dpr)
            for t in [61.0, we + 11]:
                _, i3 = shoot(page2, t)
                _, i4 = shoot(page, t)
                det.append({"t": t, "same": ImageChops.difference(i3, i4).getbbox() is None, "note": "別のページで開き直す"})
            page2.close()
            rail = page.evaluate("() => __wit.checkRail({ dt: 0.02 })")
            result = {"determinism": det, "rail": {k: rail[k] for k in ("dt", "samples", "min", "at", "limit", "ok", "badCount")}}
            print("決定性:", json.dumps(det, ensure_ascii=False))
            print("壁との距離:", json.dumps(result["rail"], ensure_ascii=False))
        if a.align:
            result["align"] = align_check(page, film["duration"] - 1.0)
            print("一致（最後の画）:", json.dumps(result["align"], ensure_ascii=False))
        b.close()
    errs = [l for l in logs if l[0] != "warning"]
    for l in logs:
        print("   ", l[0], l[1][:240])
    print(f"コンソールのエラー {len(errs)} 件、警告 {len(logs) - len(errs)} 件")
    ok = not errs
    if "determinism" in result:
        ok = ok and all(d["same"] for d in result["determinism"]) and result["rail"]["ok"]
    if "align" in result:
        al = result["align"]
        ok = ok and al["num"]["floorErrPx"] <= 0.01 and al["num"]["wallTopErrPx"] <= 0.01 and al["num"]["svgErrPx"] <= 0.5 \
            and al["canvas_vs_expected"] is not None and al["canvas_vs_expected"] <= 1.0 and al["svg_vs_3d"] is not None and al["svg_vs_3d"] <= 1.0
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
