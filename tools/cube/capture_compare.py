"""見た目の前後比較・暗さの測定用の撮影（立方体の版 docs/）。

    python3 -m http.server 8777 --directory docs &
    python3 tools/cube/capture_compare.py --out notes/screens/before-noframe        # 直す前の画（一度だけ）
    python3 tools/cube/capture_compare.py --out /tmp/after                           # いまの画（暗さの段 0・1 の両方）
    python3 tools/cube/capture_compare.py --compose notes/screens/before-noframe /tmp/after   # 比較画像を作る

同じ場面を暗さの段0・段1 で撮り（{場面}-d0.png / -d1.png。UI つき）、同じ場面の UI なしの画（{場面}-d{n}-raw.png）の画素から、
暗さの測定値（平均の L*、95 パーセンタイルの L*、L*>50 の画素の割合）を measure.json に書く。
"""
import argparse, json, pathlib, sys
import numpy as np
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import capture as C  # noqa: E402
from capture import ARGS, ev, open_page, font  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
HIDE_UI = "body > *:not(#stage) { visibility: hidden !important; } #stage { cursor: default; }"

PICK2 = C.PICK + """
"""
# 壁1面にハッチがいちばん多い部屋と面
MANY = """
const L = __cube.L, cnt = new Map();
for (const h of L.hatches) { if (h.kind !== 'wall') continue; const k = h.from + '|' + h.axisIndex + '|' + h.normal[h.axisIndex]; if (!cnt.has(k)) cnt.set(k, []); cnt.get(k).push(h); }
let best = null; for (const [k, v] of cnt) if (!best || v.length > best.v.length) best = { k, v };
const hs = best.v.slice().sort((a, b) => (a.center[0] + a.center[2] + a.center[1] * 0.01) - (b.center[0] + b.center[2] + b.center[1] * 0.01));
return { room: hs[0].from, n: hs.length, mid: hs[Math.floor(hs.length / 2)].id, name: L.byId.get(hs[0].from).name };
"""

# (名前, 見出し, JS)。各場面は {pick, many} を引数 a で受ける
def scenes(pick, many):
    P = json.dumps(pick, ensure_ascii=False)
    M = json.dumps(many, ensure_ascii=False)
    return [
        ("yobi", "予備費（最初の部屋）", "await __cube.goto('予備費');"),
        ("largest", f"いちばん大きい部屋（{pick['largestName']}）", f"await __cube.goto({json.dumps(pick['largest'])});"),
        ("smallest", f"いちばん小さい部屋（{pick['smallestName']}）", f"await __cube.goto({json.dumps(pick['smallest'])});"),
        ("plate", f"板のように薄い部屋（{pick['plateName']}）", f"await __cube.goto({json.dumps(pick['plate'])});"),
        ("many", f"ハッチが多く並ぶ壁（{many['name']}、{many['n']}か所。部屋の中ほどからそのうち1つの方を向く）",
         f"await __cube.goto({json.dumps(many['room'])}); const r = __cube.state().room; await __cube.walkTo((r.inner.min[0]+r.inner.max[0])/2, (r.inner.min[2]+r.inner.max[2])/2); await __cube.lookAtHatch({json.dumps(many['mid'])}, {{ pitchOffset: 0 }});"),
        ("manywall", f"ハッチが多く並ぶ壁を正面から（{many['name']}。直す前の画はなし）",
         f"await __cube.goto({json.dumps(many['room'])}); const r = __cube.state().room; await __cube.walkTo((r.inner.min[0]+r.inner.max[0])/2, (r.inner.min[2]+r.inner.max[2])/2); await __cube.lookAtHatch({json.dumps(many['mid'])}, {{ back: 0 }}); await __cube.look(__cube.state().yaw, 8);"),
        ("hover", "カーソルを重ねたハッチ（予備費）",
         "await __cube.goto('予備費'); const h = __cube.hatches().filter(x => x.kind === 'wall' && x.screen.onScreen).sort((a, b) => a.screen.x - b.screen.x)[0]; await __cube.hover(h.id, { x: h.screen.x, y: h.screen.y });"),
        ("keysel", "キーボード（Tab）で選んだハッチ（予備費）",
         "await __cube.goto('予備費'); document.getElementById('stage').focus(); return 'tab';"),
        ("marks", "通ったハッチ・訪れた部屋へのハッチ（予備費）", "MARKS"),
        ("outside", "外から見た全体像", "await __cube.goto('予備費'); for (const id of __cube.rooms().slice(0, 12).map(r => r.id)) await __cube.goto(id); await __cube.exit(); await __cube.orbit(35, 24);"),
        ("unit-large", f"1兆円の枠：大きい部屋（{pick['largestName']}）", f"await __cube.goto({json.dumps(pick['largest'])}); await __cube.lookAtUnit();"),
        ("unit-yobi", "1兆円の枠：予備費", "await __cube.goto('予備費'); await __cube.lookAtUnit({ pitch: -4 });"),
        ("unit-mid", f"1兆円の枠：1兆円より小さい部屋（{pick['midName']}）", f"await __cube.goto({json.dumps(pick['mid'])}); await __cube.lookAtUnit();"),
    ]


def run_scene(pg, name, js):
    if name == "keysel":
        ev(pg, js)
        pg.keyboard.press("Tab")
        pg.wait_for_timeout(200)
        sel = ev(pg, "return __cube.state().selected;")
        ev(pg, "await __cube.select(a);", sel)
        return {"selected": sel}
    if name == "marks":
        ev(pg, "await __cube.goto('予備費');")
        ab = ev(pg, "const hs = __cube.hatches().filter(x => x.kind === 'wall' && x.screen.onScreen).sort((a, b) => a.screen.x - b.screen.x); return hs.map(h => ({ id: h.id, to: h.to }));")
        A, B = ab[0], ab[1]
        ev(pg, "await __cube.goto(a); await __cube.goto('予備費');", B["to"])
        ev(pg, "await __cube.move(a);", A["id"])
        back = ev(pg, "return __cube.hatches().find(h => h.to === '予備費').id;")
        ev(pg, "await __cube.move(a);", back)
        ev(pg, "await __cube.goto('予備費');")
        return {}
    ev(pg, js)
    return {}


def lstar(a):
    """sRGB(0-255) → L*"""
    c = a.astype(np.float64) / 255
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    Y = 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]
    return np.where(Y > 216 / 24389, 116 * np.cbrt(Y) - 16, 903.3 * Y), Y


def stats(path):
    a = np.asarray(Image.open(path).convert("RGB"))
    Ls, Y = lstar(a)
    return {"meanL": round(float(Ls.mean()), 1), "p95L": round(float(np.percentile(Ls, 95)), 1), "frac50": round(float((Ls > 50).mean()), 4), "meanY": round(float(Y.mean()), 4)}


def capture(out, base, vp, levels, only=None, touch=False, suffix=""):
    out.mkdir(parents=True, exist_ok=True)
    logs, meas = [], {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        for lv in levels:
            kw = dict(has_touch=True, is_mobile=True, device_scale_factor=2) if touch else {}
            pg = open_page(b, base, vp, logs, query=f"&dark={lv}", **kw)
            pick = ev(pg, C.PICK)
            many = ev(pg, MANY)
            for name, cap, js in scenes(pick, many):
                if only and name not in only:
                    continue
                run_scene(pg, name, js)
                f = out / f"{name}{suffix}-d{lv}.png"
                pg.screenshot(path=str(f))
                st = pg.add_style_tag(content=HIDE_UI)
                raw = out / f"{name}{suffix}-d{lv}-raw.png"
                pg.screenshot(path=str(raw))
                pg.evaluate("(el) => el.remove()", st)
                meas[f"{name}{suffix}-d{lv}"] = {"caption": cap, **stats(raw)}
                print(f"  {f.name}: {cap}  meanL*={meas[f'{name}{suffix}-d{lv}']['meanL']}")
            pg.close()
        b.close()
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed")]
    for l in logs:
        print("  console:", l)
    return meas, errs


def compose(before, after, out, names, cols_spec, w=480):
    """cols_spec: [(dir, 段, 列見出し)]。行は場面"""
    sc = {n: cap for n, cap, _ in scenes(json.loads((after / "pick.json").read_text()), json.loads((after / "many.json").read_text()))}
    cap_h, top = 26, 34
    f, fb = font(15), font(19)
    cells = {}
    h = 0
    for n in names:
        for ci, (d, lv, _) in enumerate(cols_spec):
            im = Image.open(d / f"{n}-d{lv}.png").convert("RGB")
            im = im.resize((w, int(im.height * w / im.width)))
            cells[(n, ci)] = im
            h = max(h, im.height)
    rows = len(names)
    sh = Image.new("RGB", (w * len(cols_spec), top + rows * (h + cap_h)), (255, 255, 255))
    dr = ImageDraw.Draw(sh)
    for ci, (_, _, t) in enumerate(cols_spec):
        dr.text((ci * w + 8, 6), t, fill=(20, 24, 31), font=fb)
    for ri, n in enumerate(names):
        y = top + ri * (h + cap_h)
        dr.text((8, y + 4), sc[n], fill=(20, 24, 31), font=f)
        for ci in range(len(cols_spec)):
            sh.paste(cells[(n, ci)], (ci * w, y + cap_h))
    sh.save(out)
    print(f"→ {out}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8777/")
    ap.add_argument("--out")
    ap.add_argument("--levels", default="0,1")
    ap.add_argument("--phone", action="store_true")
    ap.add_argument("--only")
    ap.add_argument("--compose", nargs=2)
    a = ap.parse_args()
    if a.compose:
        before, after = map(pathlib.Path, a.compose)
        S = ROOT / "notes" / "screens"
        allN = ["yobi", "largest", "smallest", "plate", "many", "hover", "keysel", "marks", "outside", "unit-large", "unit-yobi", "unit-mid"]
        compose(before, after, S / "cube-noframe-compare.png", allN,
                [(before, 1, "直す前（既定の段）"), (after, 0, "直した後：段0（基準）"), (after, 1, "直した後：段1（既定・暗い）")])
        compose(after, after, S / "cube-dark-compare.png", ["yobi", "largest", "smallest", "plate", "manywall", "unit-large", "unit-yobi", "unit-mid", "outside"],
                [(after, 0, "段0（基準の暗さ）"), (after, 1, "段1（既定・はっきり暗い）")], w=640)
        return
    out = pathlib.Path(a.out)
    levels = [int(x) for x in a.levels.split(",")]
    meas, errs = capture(out, a.base, (390, 844) if a.phone else (1280, 720), levels, only=a.only.split(",") if a.only else None, touch=a.phone, suffix="-phone" if a.phone else "")
    mp = out / ("measure-phone.json" if a.phone else "measure.json")
    mp.write_text(json.dumps(meas, ensure_ascii=False, indent=1))
    # compose 用に場面の選び方を残す
    if not a.phone:
        with sync_playwright() as p:
            b = p.chromium.launch(args=ARGS)
            pg = open_page(b, a.base, (1280, 720), [])
            (out / "pick.json").write_text(json.dumps(ev(pg, C.PICK), ensure_ascii=False))
            (out / "many.json").write_text(json.dumps(ev(pg, MANY), ensure_ascii=False))
            b.close()
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
