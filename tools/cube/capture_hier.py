"""階層の見せ方の2つの案（?hier=a / ?hier=b）を、いまのまま と同じ場面で撮って並べる。

    python3 -m http.server 8777 --directory docs &
    python3 tools/cube/capture_hier.py                 # → notes/screens/cube-hier-compare.png（PC 1280×720、3列）
                                                       #   notes/screens/cube-hier-compare-phone.png（スマホ 390×844、案A・案B）
    python3 tools/cube/capture_hier.py --only pc

?still=1 で開き、__cube の関数で同じ部屋・同じ立ち位置・同じ向きにしてから1フレームずつ描いて撮る。
案A では部屋の座標が少し変わる（全体を広げてから区分を縮める）ので、立ち位置は部屋の内側の割合で決める。
コンソールの error・pageerror・読み込み失敗があれば終了コード 1。
"""
import argparse, json, pathlib, sys
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from capture import ARGS, IGNORE, font  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "notes" / "screens"
SHOTS = OUT / "hier"
MODES = [("none", "前の既定（階層の表現なし）"), ("ab", "新しい既定（区分の中は見通す＋区分の境は厚い壁）")]

# 部屋の内側の割合 (fx, fz) の床に立ち、yaw・pitch を向く
STAND = "const r = __cube.L.byId.get(a.room); const x = r.inner.min[0] + (r.inner.max[0] - r.inner.min[0]) * a.fx, z = r.inner.min[2] + (r.inner.max[2] - r.inner.min[2]) * a.fz; await __cube.goto(a.room); await __cube.walkTo(x, z); await __cube.look(a.yaw, a.pitch);"
# 別の区分への壁の開口（予備費 → 生活扶助等社会福祉費）の正面、d m 手前に立つ
HATCH = "const h = __cube.L.hatches.find(x => x.from === '予備費' && x.to === a.to); await __cube.goto('予備費'); const r = __cube.L.byId.get('予備費'); const p = h.center.map((v, k) => v - h.normal[k] * (a.d + (h.tunnel ? h.tunnel.from : 0.2))); await __cube.standAndLook(p[0], p[2], [h.center[0], __cube.standEye('予備費') - 0.15, h.center[2]]); return h.id;"
TRANSIT = HATCH + ""

SCENES = [
    ("1-social", "(1) 大きな区分の中の部屋（社会保障関係費／医療給付費。生活扶助等・介護給付費の側を向く）",
     STAND, {"room": "社会保障関係費/医療給付費", "fx": 0.5, "fz": 0.12, "yaw": 180, "pitch": 6}),
    ("2-hatch", "(2) 区分の境にある開口の前（予備費 → 社会保障関係費／生活扶助等社会福祉費）",
     HATCH, {"to": "社会保障関係費/生活扶助等社会福祉費", "d": 3.4}),
    ("3-transit", "(3) その開口をくぐる途中（穴に入って0.15m。前を見る）", "TRANSIT", {"to": "社会保障関係費/生活扶助等社会福祉費", "d": 2.2}),
    ("4-other", "(4) 小さな部屋が多い区分の中の部屋（その他の事項経費／裁判所）",
     STAND, {"room": "その他の事項経費/裁判所", "fx": 0.3, "fz": 0.15, "yaw": 160, "pitch": -4}),
    ("5a-up", "(5) 上下に部屋が重なる所で見上げる（公共事業関係費／農林水産基盤整備事業費）",
     STAND, {"room": "公共事業関係費/農林水産基盤整備事業費", "fx": 0.55, "fz": 0.5, "yaw": 90, "pitch": 62}),
    ("5b-down", "(5) 同じ所で見下ろす（下に港湾空港鉄道等・公園水道等・災害復旧等）",
     STAND, {"room": "公共事業関係費/農林水産基盤整備事業費", "fx": 0.55, "fz": 0.5, "yaw": 90, "pitch": -62}),
    ("6-outside", "(6) 外から見た全体像", "OUTSIDE", {}),
]
PHONE = ["1-social", "3-transit", "4-other", "5b-down"]


def open_page(browser, base, vp, logs, q, **ctx):
    pg = browser.new_context(viewport={"width": vp[0], "height": vp[1]}, **ctx).new_page() if ctx else browser.new_page(viewport={"width": vp[0], "height": vp[1]})
    pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and not any(s in m.text for s in IGNORE) else None)
    pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    pg.on("requestfailed", lambda r: logs.append(("requestfailed", r.url)))
    pg.goto(base + "?still=1" + (f"&hier={q}" if q else ""))
    pg.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=180000)
    return pg


def ev(pg, js, arg=None):
    return pg.evaluate("async (a) => { " + js + " }", arg)


def shoot(pg, key, js, arg, path):
    info = {}
    if js == "OUTSIDE":
        ev(pg, "for (const id of ['予備費', '社会保障関係費/生活扶助等社会福祉費', '社会保障関係費/医療給付費', '社会保障関係費/年金給付費', '国債費/債務償還費', 'その他の事項経費/裁判所']) await __cube.goto(id); await __cube.exit(); await __cube.orbit(35, 24);")
    elif js == "TRANSIT":
        hid = ev(pg, HATCH, arg)
        # 穴に入って 0.15m の所（今の部屋の面から）：案A はトンネルの奥まで見える、ほかは 0.4m の壁の厚みの中
        d = ev(pg, "const h = __cube.L.hatches.find(x => x.id === a); return -(h.tunnel ? h.tunnel.from : 0.2) + 0.15;", hid)
        u = ev(pg, "return __cube.transitU(a.id, a.d);", {"id": hid, "d": d})
        info = ev(pg, "return await __cube.transitAt(a.id, a.u);", {"id": hid, "u": u})
    else:
        ev(pg, js, arg)
    pg.screenshot(path=str(path))
    st = pg.evaluate("() => ({ s: __cube.state(), p: __cube.perf() })")
    if js == "TRANSIT":
        ev(pg, "__cube._restore && __cube._restore();")
    return {"room": st["s"]["roomId"], "pos": [round(v, 2) for v in st["s"]["pos"]], "yaw": round(st["s"]["yaw"], 1), "pitch": round(st["s"]["pitch"], 1),
            "drawCalls": st["p"]["drawCalls"], "triangles": st["p"]["triangles"], "visibleRooms": st["p"]["visibleRooms"], **({"transit": info} if info else {})}


def compose(rows, cols_titles, out, w):
    """各画の上に「場面名 — 案の名前」。行 = 場面、列 = 案。余白のマスは作らない"""
    cap_h = 46
    f1, f2 = font(15), font(17)
    ims = [[Image.open(p) for p, _ in r[1]] for r in rows]
    h = int(ims[0][0].height * w / ims[0][0].width)
    sheet = Image.new("RGB", (w * len(cols_titles), (h + cap_h) * len(rows)), (255, 255, 255))
    d = ImageDraw.Draw(sheet)
    for i, (title, cells) in enumerate(rows):
        for j, (p, mode) in enumerate(cells):
            x, y = j * w, i * (h + cap_h)
            d.text((x + 8, y + 4), mode, fill=(176, 52, 20) if j else (20, 24, 31), font=f2)
            d.text((x + 8, y + 25), title, fill=(20, 24, 31), font=f1)
            sheet.paste(ims[i][j].resize((w, h), Image.LANCZOS), (x, y + cap_h))
    sheet.save(out)
    print(f"→ {out.relative_to(ROOT)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8777/")
    ap.add_argument("--only", choices=["pc", "phone"])
    a = ap.parse_args()
    SHOTS.mkdir(parents=True, exist_ok=True)
    logs, meta = [], {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        if a.only != "phone":
            for q, label in MODES:
                pg = open_page(b, a.base, (1280, 720), logs, q)
                ev(pg, "document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '#toast { display: none !important; }' }));")
                for key, title, js, arg in SCENES:
                    path = SHOTS / f"{key}-{q or 'now'}.png"
                    meta[f"{key}-{q or 'now'}"] = shoot(pg, key, js, arg, path)
                    print(f"  {path.name}: {meta[f'{key}-{q or chr(110) + chr(111) + chr(119)}']}")
                meta[f"hier-{q or 'now'}"] = pg.evaluate("() => __cube.hierInfo")
                pg.close()
            rows = [(title, [(SHOTS / f"{key}-{q or 'now'}.png", label) for q, label in MODES]) for key, title, _, _ in SCENES]
            compose(rows, [m[1] for m in MODES], OUT / "cube-hier-final.png", 640)
        if a.only != "pc":
            for q, label in MODES[1:]:
                pg = open_page(b, a.base, (390, 844), logs, q, has_touch=True, is_mobile=True, device_scale_factor=2)
                ev(pg, "document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '#toast { display: none !important; }' }));")
                for key, title, js, arg in SCENES:
                    if key not in PHONE:
                        continue
                    path = SHOTS / f"m-{key}-{q}.png"
                    meta[f"m-{key}-{q}"] = shoot(pg, key, js, arg, path)
                    print(f"  {path.name}")
                pg.close()
            # スマホ：行 = 場面、列 = 案A・案B
            rows = [(title, [(SHOTS / f"m-{key}-{q}.png", label) for q, label in MODES[1:]]) for key, title, _, _ in SCENES if key in PHONE]
            compose([(t.split("（")[0], c) for t, c in rows], [m[1] for m in MODES[1:]], OUT / "cube-hier-final-phone.png", 360)
        b.close()
    (SHOTS / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed")]
    print(f"コンソール: エラー {len(errs)} {errs[:5]}、警告 {len([l for l in logs if l[0] == 'warning'])}")
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
