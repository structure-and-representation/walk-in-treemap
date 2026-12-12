"""暗くしたあとの読みやすさの測定：撮影した画像の画素から、文字・1兆円の枠・壁の目盛りの線と背景の明暗の差を測る（計算の見積もりではなく）。

    python3 -m http.server 8777 --directory docs &
    python3 tools/cube/measure_contrast.py [--phone] [--json notes/screens/cube-contrast.json]

やり方：同じ場面を、(A) そのまま、(B) 文字を隠して、(C) 1兆円の枠を隠して、(D) 目盛りの線を隠して、UI なし（canvas のみ）で撮る。
A と B の画素が違う所が文字（縁取りを含む）、A と C が違う所が枠、A と D が違う所が線。
  ・文字：違う画素のつながり（ブロブ）ごとに、文字の中身の画素（背景 B との明るさの差が大きい上位 40%）の相対輝度と、そのブロブの背景（B の同じ画素）の平均の相対輝度から
    WCAG のコントラスト比 (Lhi+0.05)/(Llo+0.05) を出す。画素数が小さいブロブ（細かすぎて数えられない）は除く。
  ・枠・線：違う画素の A と C（または D）のコントラスト比の中央値。枠は壁の目盛りの線の何倍見えるか、も出す。
暗さの段 0・1 の両方、場面ごと。
"""
import argparse, json, pathlib, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import capture as C  # noqa: E402
import capture_compare as CC  # noqa: E402
from capture import ARGS, ev, open_page  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = pathlib.Path("/tmp/contrast")


def Y(a):
    c = a.astype(np.float64) / 255
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]


def shot(pg, name):
    f = OUT / f"{name}.png"
    pg.screenshot(path=str(f))
    return np.asarray(Image.open(f).convert("RGB"))


def measure_scene(pg, scene):
    st = pg.add_style_tag(content=CC.HIDE_UI)
    ev(pg, "await __cube.hideLayers({});")
    A = shot(pg, f"{scene}-A")
    ev(pg, "await __cube.hideLayers({ texts: true });")
    B = shot(pg, f"{scene}-B")
    ev(pg, "await __cube.hideLayers({ unit: true });")
    Cc = shot(pg, f"{scene}-C")
    ev(pg, "await __cube.hideLayers({ lines: true });")
    D = shot(pg, f"{scene}-D")
    ev(pg, "await __cube.hideLayers({});")
    pg.evaluate("(e) => e.remove()", st)
    YA, YB, YC, YD = Y(A), Y(B), Y(Cc), Y(D)
    out = {}
    # 文字
    diff = np.abs(YA - YB) > 0.004
    diff = ndi.binary_dilation(diff, iterations=1)
    lab, n = ndi.label(ndi.binary_dilation(diff, iterations=6))
    ratios, small = [], []  # 120 画素以上のブロブ（名前・金額・ハッチの文字など）と、30〜119 画素の小さいブロブ（目盛りの数字など）
    for i in range(1, n + 1):
        m = (lab == i) & diff
        if m.sum() < 30:
            continue
        ya, yb = YA[m], YB[m]
        d = np.abs(ya - yb)
        core = d >= np.percentile(d, 60)
        t_lum = float(np.median(ya[core]))
        bg_lum = float(np.mean(yb))
        hi, lo = max(t_lum, bg_lum), min(t_lum, bg_lum)
        ys, xs = np.nonzero(m)
        if xs.min() <= 1 or ys.min() <= 1 or xs.max() >= m.shape[1] - 2 or ys.max() >= m.shape[0] - 2:
            continue  # 画面の端で切れた文字は測らない
        (ratios if m.sum() >= 120 else small).append(((hi + 0.05) / (lo + 0.05), int(m.sum()), [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]))
    if ratios:
        rs = sorted(r[0] for r in ratios)
        out["text"] = {"blobs": len(rs), "min": round(rs[0], 2), "p10": round(float(np.percentile(rs, 10)), 2), "median": round(float(np.median(rs)), 2),
                       "small": ({"blobs": len(small), "min": round(min(r[0] for r in small), 2), "median": round(float(np.median([r[0] for r in small])), 2),
                                  "low": [{"ratio": round(r, 2), "px": n_, "bbox": bb} for r, n_, bb in sorted(small)[:3] if r < 3]} if small else None),
                       "low": [{"ratio": round(r, 2), "px": n_, "bbox": bb} for r, n_, bb in sorted(ratios)[:4] if r < 4.5]}
    else:
        out["text"] = {"blobs": 0}
    for key, Yx, label in (("unit", YC, "枠"), ("lines", YD, "線")):
        m = np.abs(YA - Yx) > 0.0015
        if m.sum() < 30:
            out[key] = {"pixels": int(m.sum()), "contrast": None}
            continue
        ya, yx = YA[m], Yx[m]
        # 枠・線の中心（差の大きい上位半分）
        d = np.abs(ya - yx)
        core = d >= np.median(d)
        hi = np.maximum(ya[core], yx[core]); lo = np.minimum(ya[core], yx[core])
        cr = (hi + 0.05) / (lo + 0.05)
        out[key] = {"pixels": int(m.sum()), "contrast": round(float(np.median(cr)), 3), "p90": round(float(np.percentile(cr, 90)), 3)}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8777/")
    ap.add_argument("--phone", action="store_true")
    ap.add_argument("--json")
    ap.add_argument("--levels", default="0,1")
    ap.add_argument("--scenes", default="yobi,largest,smallest,plate,many,manywall,unit-large,unit-yobi,unit-mid")
    a = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    only = a.scenes.split(",")
    res, logs = {}, []
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        for lv in [int(x) for x in a.levels.split(",")]:
            kw = dict(has_touch=True, is_mobile=True, device_scale_factor=1) if a.phone else {}
            pg = open_page(b, a.base, (390, 844) if a.phone else (1280, 720), logs, query=f"&dark={lv}", **kw)
            pick = ev(pg, C.PICK); many = ev(pg, CC.MANY)
            for name, cap, js in CC.scenes(pick, many):
                if name not in only:
                    continue
                CC.run_scene(pg, name, js)
                r = measure_scene(pg, f"{name}-d{lv}")
                res[f"{name}-d{lv}"] = {"caption": cap, **r}
                t = r["text"]; u = r["unit"]; l = r["lines"]
                sm = t.get("small")
                print(f"段{lv} {name:11s} 文字 {t.get('blobs')}か所 最小 {t.get('min')} 下位10% {t.get('p10')} 中央 {t.get('median')}"
                      + (f"（小さい文字 {sm['blobs']}か所 最小 {sm['min']}）" if sm else "") + f" | 枠 {u.get('contrast')} 線 {l.get('contrast')}")
            pg.close()
        b.close()
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed")]
    for l in logs:
        print("  console:", l)
    if a.json:
        pathlib.Path(a.json).write_text(json.dumps(res, ensure_ascii=False, indent=1))
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
