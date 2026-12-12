"""cube（docs/cube/）のプログラムでの確認。

使い方（リポジトリ直下で）:
    python3 -m http.server 8777 --directory docs &     # 別の端末で
    python3 tools/cube/check_page.py                   # → notes/screens/cube-checks.json、失敗があれば終了コード 1
    python3 tools/cube/check_page.py --base http://localhost:8777/cube/

調べること:
  1. 3Dツリーマップの検査（node tools/cube/check_layout.mjs）：体積の合計＝総額、体積∝金額、重なりなし、孤立なし、ハッチの重なりなし
  2. ページの中で同じ検算（__cube.rooms() から）：体積の合計、比例、ハッチの両向き、すべての部屋へたどれる
  2b. ハッチの大きさ：すべて 1.2m 角（共有面が狭い組を除く）、同じ面のハッチが重ならない
  3. 全部屋めぐり：予備費から深さ優先で、ハッチをたどって全部屋を訪れ、戻る（移動は即座に完了）。
     毎回、移動の道筋が壁の穴の外を通らないか（probeTransit）、着いた位置が部屋の内側（壁から 0.3m 以上）で、床に立っているか（目の高さ・床の穴の上でない）。
     通ったハッチの印（朱色の帯）と、訪れた部屋へのハッチの見た目が、状態と合っているか
  3b. 向きのなめらかさ：すべてのハッチの移動（立つ位置 × 出口 × 始めの向き3通り）で、1フレーム（1/60秒）あたりの
      視線の変化と画面の上の向きの変化が上限（MAX_TURN）以内（R002-01）。床を歩く動きも同じ
  3c. 床を歩く：各部屋で、床のあちこち・壁の外・床の穴をめざして歩き、途中も止まる位置も部屋の内側・床の穴の上でない
  3d. 位置の図：いくつかの部屋・向きで、図に描かれた点（画素の重心）が、現在地を図の投影で写した位置と合うか
  4. 実時間の移動：描画ループを動かしたページで、ハッチを実際にクリックして10回以上連続で移動し、毎回部屋の内側に着くか。
     床を実際にクリックして歩き、部屋の内側で止まるか（かかった時間）。
     パネル（HUD・手引き・位置の図・案内）の下に来るようにしたハッチを、実際にクリックして移動できるか。
     キーボード（Tab → Enter、W で歩く）でも数回
  5. 外へ出る／中へ戻る：戻ったとき元の位置か
  6. コンソールの error・pageerror・読み込み失敗がないこと
GPU のない環境では Chromium のソフトウェア描画（SwiftShader）で WebGL を動かす。
"""
import argparse, json, pathlib, random, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "notes" / "screens" / "cube-checks.json"
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
IGNORE = ("GPU stall", "GL Driver Message")
MAX_TURN = 6.0   # 1フレーム（1/60秒）あたりの視線・画面の上の向きの変化の上限（度）。360°/秒


def open_page(browser, url, logs, vp=(1280, 720)):
    pg = browser.new_page(viewport={"width": vp[0], "height": vp[1]})
    pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and not any(s in m.text for s in IGNORE) else None)
    pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    pg.on("requestfailed", lambda r: logs.append(("requestfailed", r.url)))
    pg.goto(url)
    pg.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=180000)
    if pg.evaluate("() => document.body.dataset.error === '1'"):
        raise SystemExit("ページの準備に失敗: " + pg.inner_text("#status"))
    return pg


IN_PAGE = r"""() => {
  const rooms = __cube.rooms(), sum = __cube.layoutSummary();
  const byId = new Map(rooms.map(r => [r.id, r]));
  const vol = rooms.reduce((a, r) => a + r.volume, 0);
  let maxRel = 0;
  for (const r of rooms) maxRel = Math.max(maxRel, Math.abs(r.volume - r.value * sum.m3PerOku) / (r.value * sum.m3PerOku));
  const hs = __cube.L.hatches;
  const ids = new Set(hs.map(h => h.id));
  const oneWay = hs.filter(h => !ids.has(`${h.toIndex}>${h.fromIndex}`)).length;
  const seen = new Set(['予備費']); const q = ['予備費'];
  while (q.length) { const id = q.shift(); for (const h of hs.filter(x => x.from === id)) if (!seen.has(h.to)) { seen.add(h.to); q.push(h.to); } }
  return { rooms: rooms.length, volume: vol, expected: sum.statedOku * 0.1, relErr: Math.abs(vol - sum.statedOku * 0.1) / (sum.statedOku * 0.1),
           maxRelProportional: maxRel, oneWay, reachable: seen.size, hatchPairs: sum.hatchPairs, edge: sum.edge, warnings: sum.warnings };
}"""


def tour(pg, fails):
    """深さ優先で全部屋を回る移動の列を作って実行する"""
    rooms = pg.evaluate("() => __cube.rooms().map(r => ({ id: r.id, hatches: r.hatches }))")
    hatches = pg.evaluate("() => __cube.L.hatches.map(h => ({ id: h.id, from: h.from, to: h.to }))")
    out = {}
    for h in hatches:
        out.setdefault(h["from"], []).append(h)
    back = {(h["from"], h["to"]): h["id"] for h in hatches}
    seq, seen = [], {"予備費"}

    def dfs(u):
        for h in out.get(u, []):
            if h["to"] not in seen:
                seen.add(h["to"])
                seq.append(h["id"])
                dfs(h["to"])
                seq.append(back[(h["to"], u)])
    sys.setrecursionlimit(10000)
    dfs("予備費")
    back_of = {h["id"]: back[(h["to"], h["from"])] for h in hatches}
    stats = {"moves": 0, "badPath": 0, "notInside": 0, "minClearance": 99.0, "visited": 0, "durations": []}
    t0 = time.time()
    for hid in seq:
        probe = pg.evaluate("(id) => __cube.probeTransit(id)", hid)
        if probe["bad"]:
            stats["badPath"] += 1
            fails.append(f"移動の道筋が穴の外の壁を通る: {hid} ({probe['bad']} 点)")
        if not probe["end"]["standing"] or probe["end"]["overHole"]:
            fails.append(f"着く位置が床に立っていない／床の穴の上: {hid} {probe['end']}")
        s = pg.evaluate("async (id) => { const s = await __cube.move(id); return { roomId: s.roomId, inside: s.inside, clearance: s.clearance, visited: s.visited, duration: s.duration, standing: s.standing, overHole: s.overHole, eye: s.eyeAboveFloor }; }", hid)
        stats["moves"] += 1
        stats["minEye"] = min(stats.get("minEye", 99), s["eye"])
        if not s["standing"] or s["overHole"]:
            stats["notStanding"] = stats.get("notStanding", 0) + 1
            fails.append(f"着いたとき床に立っていない: {hid} → {s['roomId']} eye={s['eye']:.2f} overHole={s['overHole']}")
        # ハッチの印：訪れた部屋へのハッチは灰色、通ったハッチには朱色の帯
        hs = pg.evaluate("() => { const v = new Set(__cube.S.visited); return __cube.hatches().map(h => ({ id: h.id, to: h.to, vd: h.visitedDest, p: h.passed, ring: h.ring, vis: v.has(h.to) })); }")
        for h in hs:
            if h["vd"] != h["vis"] or h["ring"] != h["p"]:
                stats["badMarks"] = stats.get("badMarks", 0) + 1
                fails.append(f"ハッチの印が状態と合わない: {h}")
                break
        back_id = back_of.get(hid)
        if back_id and not next((h for h in hs if h["id"] == back_id), {}).get("ring"):
            stats["badMarks"] = stats.get("badMarks", 0) + 1
            fails.append(f"通ってきたハッチに印がない: {back_id}")
        stats["minClearance"] = min(stats["minClearance"], s["clearance"])
        stats["durations"].append(s["duration"])
        if not s["inside"] or s["clearance"] < 0.3:
            stats["notInside"] += 1
            fails.append(f"着いた位置が部屋の内側でない: {hid} → {s['roomId']} clearance={s['clearance']:.2f}")
        stats["visited"] = s["visited"]
    stats["seconds"] = round(time.time() - t0, 1)
    stats["allVisited"] = stats["visited"] == len(rooms)
    stats["minDuration"] = round(min(stats["durations"]), 2)
    stats["maxDuration"] = round(max(stats["durations"]), 2)
    del stats["durations"]
    if not stats["allVisited"]:
        fails.append(f"全部屋めぐりで訪れた部屋 {stats['visited']} / {len(rooms)}")
    return stats


def minimap_check(pg, fails):
    """位置の図の点が、現在地の投影と合うか（いくつかの部屋と向きで）。投影の式はここで別に書いて比べる"""
    import math
    out = []
    rooms = ["予備費", "社会保障関係費/年金給付費", "社会保障関係費/雇用労災対策費"]
    others = pg.evaluate("() => { const rs = __cube.rooms(); const lo = rs.reduce((a, r) => r.box.min[1] < a.box.min[1] ? r : a); const hi = rs.reduce((a, r) => r.box.min[1] > a.box.min[1] ? r : a); return [lo.id, hi.id]; }")
    for rid in rooms + others:
        for yaw in (0, 63, 150, 237, 315):
            pg.evaluate("async (a) => { await __cube.goto(a.r); await __cube.look(a.y, 0); }", {"r": rid, "y": yaw})
            m = pg.evaluate("() => __cube.minimap()")
            P = m["params"]
            pos, yw = m["pos"], m["yaw"] + P["side"]   # 図は少し斜め後ろ（side）から見下ろす
            rel = [pos[0] - P["center"][0], pos[1] - P["center"][1], pos[2] - P["center"][2]]
            f = (-math.sin(yw), -math.cos(yw)); r = (math.cos(yw), -math.sin(yw))
            sx = rel[0] * r[0] + rel[2] * r[1]
            sy = rel[1] * math.cos(P["elev"]) + (rel[0] * f[0] + rel[2] * f[1]) * math.sin(P["elev"])
            ex, ey = P["cx"] + sx * P["scale"], P["cy"] - sy * P["scale"]
            px = m["pixel"]
            err = math.hypot(px["x"] - ex, px["y"] - ey) if px else 99
            out.append({"room": rid, "yaw": yaw, "expected": [round(ex, 1), round(ey, 1)], "pixel": [round(px["x"], 1), round(px["y"], 1)] if px else None, "err": round(err, 2), "caption": m["caption"]})
            if err > 1.5:
                fails.append(f"位置の図の点がずれている: {rid} yaw={yaw} 期待 ({ex:.1f},{ey:.1f}) 画素 {px} 誤差 {err:.2f}px")
    return {"cases": len(out), "maxErr": max(o["err"] for o in out), "samples": out[:6]}


def realtime(browser, base, logs, fails, n=12, seed=7):
    """描画ループを動かしたページで、ハッチを実際にクリックして連続で移動する"""
    pg = open_page(browser, base, logs)
    rnd = random.Random(seed)
    res = []
    # パネルの下のハッチ：ハッチがパネル（案内・HUD・手引き・位置の図）の真ん中に来るように向きを変えてから、実際にクリックする
    panel_res = []
    panels = {p["id"]: p for p in pg.evaluate("() => __cube.panels()")}
    for p in panels.values():
        if p["id"] != "out" and p["pointerEvents"] != "none":
            fails.append(f"パネルがポインターを透過しない: {p['id']} {p['pointerEvents']}")
    targets = [("toast", None), ("hud", None), ("hint", None), ("mini", None), ("corner-bl", (14, 706)), ("corner-br", (1266, 706)), ("corner-tl", (14, 14))]
    for name, pt in targets:
        panels = {p["id"]: p for p in pg.evaluate("() => __cube.panels()")}
        if pt is None:
            p = panels[name]
            if p["hidden"]:
                panel_res.append({"panel": name, "skipped": "hidden"}); continue
            pt = ((p["left"] + p["right"]) / 2, (p["top"] + p["bottom"]) / 2)
        st0 = pg.evaluate("() => __cube.state()")
        hs = pg.evaluate("() => __cube.hatches()")
        ok = False
        for h in sorted(hs, key=lambda h: -h["toValue"])[:6]:
            got = pg.evaluate("async (a) => await __cube.aimHatch(a.id, a.x, a.y)", {"id": h["id"], "x": pt[0], "y": pt[1]})
            if abs(got["x"] - pt[0]) > 3 or abs(got["y"] - pt[1]) > 3 or not got["inFront"]:
                continue
            under = pg.evaluate("(p) => document.elementFromPoint(p[0], p[1])?.tagName", list(pt))
            pg.mouse.move(pt[0] + 1, pt[1] + 1); pg.wait_for_timeout(60)
            pg.mouse.move(pt[0], pt[1]); pg.wait_for_timeout(120)
            faded = pg.evaluate("(n) => [...document.querySelectorAll('.panel.is-faded')].map(e => e.id)", None)
            pg.mouse.click(pt[0], pt[1])
            try:
                pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=25000)
                ok = True
            except Exception:
                ok = False
            s = pg.evaluate("() => __cube.state()")
            panel_res.append({"panel": name, "at": [round(pt[0]), round(pt[1])], "hatch": h["id"], "elementUnder": under, "fadedWhileHover": faded, "moved": ok, "to": s["roomId"], "expected": h["to"], "inside": s["inside"]})
            if not ok or s["roomId"] != h["to"]:
                fails.append(f"パネルの下のハッチをクリックで選べない: {name} {h['id']} at {pt}")
            break
        else:
            panel_res.append({"panel": name, "skipped": "この部屋では、その位置にハッチを向けられない"})
    # 床をクリックして歩く：いくつかの部屋で、画面の下半分の床を実際にクリックする
    floor_res = []
    for rid in ["予備費", "社会保障関係費/年金給付費", "社会保障関係費/雇用労災対策費", None]:
        if rid:
            pg.evaluate("async (r) => { await __cube.goto(r); }", rid)
        for k in range(3):
            yaw = rnd.uniform(0, 360)
            pg.evaluate("async (a) => { await __cube.look(a.y, a.p); }", {"y": yaw, "p": rnd.choice([-20, -35, -55])})
            for _ in range(20):
                x, y = rnd.uniform(40, 1240), rnd.uniform(380, 700)
                fa = pg.evaluate("(a) => __cube.floorAt(a[0], a[1])", [x, y])
                pk = pg.evaluate("(a) => __cube.pickAt(a[0], a[1])", [x, y])
                if fa and not pk["hatch"] and not pg.evaluate("(a) => [-8, 8].some(dx => [-8, 8].some(dy => __cube.pickAt(a[0] + dx, a[1] + dy).hatch))", [x, y]):
                    break
            else:
                continue
            st0 = pg.evaluate("() => __cube.state()")
            t0 = time.time()
            pg.mouse.click(x, y)
            try:
                pg.wait_for_function("() => __cube.state().anim === 'walk'", timeout=3000)
                pg.wait_for_function("() => __cube.state().anim === null", timeout=30000)
            except Exception:
                fails.append(f"床をクリックしても歩かない／止まらない: {st0['roomId']} at ({x:.0f},{y:.0f})")
                continue
            dt = time.time() - t0
            s = pg.evaluate("() => __cube.state()")
            d = ((s["pos"][0] - st0["pos"][0]) ** 2 + (s["pos"][2] - st0["pos"][2]) ** 2) ** 0.5
            err = ((s["pos"][0] - fa["target"][0]) ** 2 + (s["pos"][2] - fa["target"][1]) ** 2) ** 0.5
            ok = s["inside"] and s["standing"] and not s["overHole"] and s["roomId"] == st0["roomId"] and s["floorClear"] >= min(s["floorMargin"], 0.3) - 1e-6 and err < 0.05
            floor_res.append({"room": s["room"]["name"], "click": [round(x), round(y)], "dist": round(d, 2), "seconds": round(dt, 2), "inside": s["inside"], "standing": s["standing"], "floorClear": round(s["floorClear"], 2), "targetErr": round(err, 3)})
            if not ok:
                fails.append(f"床のクリックで歩いた先が部屋の内側・床の上でない: {floor_res[-1]}")
        if rid is None:
            break
    pg.evaluate("async () => { await __cube.goto('予備費'); }")
    for i in range(n):
        st0 = pg.evaluate("() => __cube.state()")
        VIS = "() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')"
        hs = pg.evaluate(VIS)
        if not hs:
            # 見えるハッチがなければ、Tab で選んで（カメラがハッチを向く）からクリックする
            pg.keyboard.press("Tab")
            pg.wait_for_timeout(700)
            hs = pg.evaluate(VIS)
        if not hs:
            fails.append(f"実時間の移動 {i}: 画面に見えるハッチがない")
            break
        unvisited = [h for h in hs if h["to"] not in pg.evaluate("() => [...__cube.S.visited]")]
        h = rnd.choice(unvisited or hs)
        x, y = h["screen"]["x"], h["screen"]["y"]
        pg.mouse.move(x, y)
        pg.wait_for_timeout(120)
        tip = pg.evaluate("() => __cube.state().tip")
        t0 = time.time()
        pg.mouse.click(x, y)
        try:
            pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=20000)
        except Exception:
            fails.append(f"実時間の移動 {i}: クリックしても動かない {h['id']} at ({x:.0f},{y:.0f})")
            break
        dt = time.time() - t0
        s = pg.evaluate("() => __cube.state()")
        ok = s["inside"] and s["clearance"] >= 0.3 and s["roomId"] == h["to"]
        if not ok:
            fails.append(f"実時間の移動 {i}: {h['id']} → {s['roomId']}（期待 {h['to']}）inside={s['inside']} clearance={s['clearance']:.2f}")
        if not tip or h["toName"] not in tip:
            fails.append(f"カーソルを重ねても行き先が出ない: {h['id']} tip={tip!r}")
        res.append({"hatch": h["id"], "to": h["toName"], "kind": h["kind"], "seconds": round(dt, 2), "inside": s["inside"], "clearance": round(s["clearance"], 2)})
    # キーボード：Tab で選び Enter で移動（3回）
    kb = []
    pg.focus("#stage")
    for i in range(3):
        st0 = pg.evaluate("() => __cube.state()")
        pg.keyboard.press("Tab")
        pg.wait_for_timeout(600)
        sel = pg.evaluate("() => __cube.state().selected")
        pg.keyboard.press("Enter")
        try:
            pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=20000)
        except Exception:
            dbg = pg.evaluate("() => { const s = __cube.state(); return { room: s.roomId, sel: s.selected, mode: s.mode, hover: s.hover, active: document.activeElement && document.activeElement.id }; }")
            fails.append(f"キーボードの移動 {i}: Enter で動かない {dbg}")
            break
        s = pg.evaluate("() => __cube.state()")
        kb.append({"selected": sel, "room": s["roomId"], "inside": s["inside"]})
        if not sel or not s["inside"]:
            fails.append(f"キーボードの移動 {i}: selected={sel} inside={s['inside']}")
    # 矢印キーで見回す
    y0 = pg.evaluate("() => __cube.state().yaw")
    pg.keyboard.press("ArrowLeft"); pg.keyboard.press("ArrowLeft")
    y1 = pg.evaluate("() => __cube.state().yaw")
    if abs((y1 - y0) - 12) > 0.5:
        fails.append(f"矢印キーで見回せない: {y0} → {y1}")
    # ドラッグで見回す（上下も）
    p0 = pg.evaluate("() => __cube.state()")
    pg.mouse.move(640, 600); pg.mouse.down(); pg.mouse.move(700, 400, steps=8); pg.mouse.up()
    p1 = pg.evaluate("() => __cube.state()")
    if abs(p1["yaw"] - p0["yaw"]) < 1 or abs(p1["pitch"] - p0["pitch"]) < 1:
        fails.append(f"ドラッグで見回せない: yaw {p0['yaw']:.1f}→{p1['yaw']:.1f} pitch {p0['pitch']:.1f}→{p1['pitch']:.1f}")
    # 外へ出る／中へ戻る（ボタン）
    before = pg.evaluate("() => __cube.state()")
    pg.click("#out")
    pg.wait_for_function("() => __cube.state().mode === 'outside'", timeout=10000)
    pg.click("#out")
    pg.wait_for_function("() => __cube.state().mode === 'inside'", timeout=10000)
    after = pg.evaluate("() => __cube.state()")
    same = all(abs(a - b) < 1e-6 for a, b in zip(before["pos"], after["pos"])) and before["roomId"] == after["roomId"]
    if not same:
        fails.append("外から戻ったとき、元の部屋・位置に戻らない")
    # W で前へ歩く
    w0 = pg.evaluate("() => __cube.state()")
    pg.keyboard.press("w")
    try:
        pg.wait_for_function("() => __cube.state().anim === null && __cube.state().walks > 0", timeout=15000)
    except Exception:
        pass
    w1 = pg.evaluate("() => __cube.state()")
    walked_w = ((w1["pos"][0] - w0["pos"][0]) ** 2 + (w1["pos"][2] - w0["pos"][2]) ** 2) ** 0.5
    if walked_w < 0.2 or not w1["inside"]:
        fails.append(f"W で前へ歩けない: {walked_w:.2f}m inside={w1['inside']}")
    pg.close()
    return {"panelHatchClicks": panel_res, "floorClicks": floor_res, "keyW": round(walked_w, 2),
            "clicks": res, "keyboard": kb, "arrowYawDelta": round(y1 - y0, 2), "dragYawDelta": round(p1["yaw"] - p0["yaw"], 1),
            "dragPitchDelta": round(p1["pitch"] - p0["pitch"], 1), "outsideRoundTrip": same}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8777/cube/")
    ap.add_argument("--clicks", type=int, default=12)
    a = ap.parse_args()
    fails, logs = [], []
    report = {}
    # 1
    r = subprocess.run(["node", str(ROOT / "tools/cube/check_layout.mjs"), "--json"], capture_output=True, text=True)
    lay = json.loads(r.stdout)
    report["layout"] = {k: lay[k] for k in ("ok", "edge", "rooms", "hatchPairs", "sumVolume", "maxRelVolumeError", "overlaps", "hatchOverlaps", "isolated", "minEdge", "maxAspect", "hatchesPerRoom", "yobihi", "warnings", "fails")}
    if r.returncode != 0:
        fails += ["layout: " + f for f in lay["fails"]]
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        pg = open_page(b, a.base + "?still=1", logs)
        # 2
        ip = pg.evaluate(IN_PAGE)
        report["inPage"] = ip
        if ip["relErr"] > 1e-9: fails.append(f"ページ内：体積の合計 {ip['volume']} ≠ {ip['expected']}")
        if ip["maxRelProportional"] > 1e-9: fails.append("ページ内：体積が金額に比例しない")
        if ip["oneWay"]: fails.append(f"ページ内：片方向だけのハッチ {ip['oneWay']}")
        if ip["reachable"] != ip["rooms"]: fails.append(f"ページ内：たどれる部屋 {ip['reachable']} / {ip['rooms']}")
        st = pg.evaluate("() => __cube.state()")
        report["start"] = {"room": st["roomId"], "inside": st["inside"], "toast": st["toast"], "hud": st["hud"]}
        if st["roomId"] != "予備費" or not st["toast"]:
            fails.append("最初の部屋が予備費でない／案内が出ていない")
        hc = pg.evaluate("() => __cube.hatchCheck()")
        report["hatchSize"] = {"size": hc["size"], "notStandard": hc["notStandard"], "exceptions": hc["exceptions"], "overlaps": hc["overlaps"]}
        if hc["overlaps"]:
            fails.append(f"ハッチが重なる: {hc['overlaps'][:5]}")
        exc = {e["a"] for e in hc["exceptions"]} | {e["b"] for e in hc["exceptions"]}
        if len(hc["notStandard"]) != 2 * len(hc["exceptions"]):
            fails.append(f"1.2m でないハッチがある: {hc['notStandard'][:6]}")
        # 3
        report["tour"] = tour(pg, fails)
        # 3b
        t0 = time.time()
        mt = pg.evaluate("() => __cube.probeAllTransits()")
        mt["seconds"] = round(time.time() - t0, 1)
        report["turns"] = mt
        if mt["worst"]["deg"] > MAX_TURN:
            fails.append(f"移動の途中で向きが1フレームに {mt['worst']['deg']:.1f}° 変わる（上限 {MAX_TURN}°）: {mt['worst']}")
        # 3c
        wk = pg.evaluate("() => __cube.probeAllWalks()")
        report["walks"] = wk
        if wk["bad"]:
            fails.append(f"床を歩いた先が内側・床の上でない: {wk['bad']} 件 {wk['fails'][:3]}")
        if wk["worstTurn"] > MAX_TURN:
            fails.append(f"歩く途中で向きが1フレームに {wk['worstTurn']:.1f}° 変わる")
        # 3d
        report["minimap"] = minimap_check(pg, fails)
        pg.close()
        # 4, 5
        report["realtime"] = realtime(b, a.base, logs, fails, n=a.clicks)
        b.close()
    # 6
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed")]
    report["console"] = {"errors": errs, "warnings": [l for l in logs if l[0] == "warning"]}
    if errs:
        fails += [f"コンソール: {e}" for e in errs]
    report["fails"] = fails
    report["ok"] = not fails
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    lay = report["layout"]
    print(f"レイアウト: 部屋 {lay['rooms']}、ハッチ {lay['hatchPairs']} 組、体積の合計 {lay['sumVolume']:.1f}㎥、比例の誤差 {lay['maxRelVolumeError']:.1e}、重なり {lay['overlaps']}、ハッチの重なり {lay['hatchOverlaps']}、孤立 {len(lay['isolated'])}")
    t = report["tour"]
    print(f"全部屋めぐり: 移動 {t['moves']} 回、訪れた部屋 {t['visited']}、壁を通る道筋 {t['badPath']}、内側でない {t['notInside']}、床に立っていない {t.get('notStanding', 0)}、印の不一致 {t.get('badMarks', 0)}、最小の壁との距離 {t['minClearance']:.2f}m、最小の目の高さ {t['minEye']:.2f}m、移動時間 {t['minDuration']}〜{t['maxDuration']} 秒（{t['seconds']} 秒）")
    hs = report["hatchSize"]
    print(f"ハッチの大きさ: {hs['size']}m 角（例外 {len(hs['exceptions'])} 組: " + ", ".join(f"{e['a']}/{e['b']} {e['hole']:.2f}m" for e in hs["exceptions"]) + f"）、重なり {len(hs['overlaps'])}")
    mt = report["turns"]
    print(f"向きのなめらかさ: 移動 {mt['transits']} 通り、1フレームの最大 {mt['worst']['deg']:.2f}°（{mt['worst'].get('hatch')} {mt['worst'].get('mode')}）、分布 {mt['histogram']}（{mt['seconds']} 秒）")
    wk = report["walks"]
    print(f"床を歩く: {wk['walks']} 回、外れ {wk['bad']}、向きの最大 {wk['worstTurn']:.2f}°/フレーム、いちばん長い {wk['longest']['d']:.1f}m（{wk['longest']['duration']:.1f}秒、{wk['longest']['room']}）")
    mm = report["minimap"]
    print(f"位置の図: {mm['cases']} 通り、点のずれの最大 {mm['maxErr']}px")
    rt = report["realtime"]
    print(f"実時間のクリック移動: {len(rt['clicks'])} 回、すべて内側 {all(c['inside'] for c in rt['clicks'])}、時間 " + ", ".join(f"{c['seconds']}" for c in rt["clicks"]))
    print("パネルの下のハッチ: " + ", ".join(f"{p['panel']}={'移動' if p.get('moved') else p.get('skipped', '失敗')}" for p in rt["panelHatchClicks"]))
    print(f"床のクリック: {len(rt['floorClicks'])} 回、すべて内側 {all(f['inside'] and f['standing'] for f in rt['floorClicks'])}、" + ", ".join(f"{f['dist']}m/{f['seconds']}s" for f in rt["floorClicks"]) + f"、W {rt['keyW']}m")
    print(f"キーボード: {rt['keyboard']}、矢印 {rt['arrowYawDelta']}°、ドラッグ yaw {rt['dragYawDelta']}° pitch {rt['dragPitchDelta']}°、外との往復 {rt['outsideRoundTrip']}")
    print(f"コンソール: エラー {len(errs)}、警告 {len(report['console']['warnings'])}")
    print("すべて通過" if not fails else f"失敗 {len(fails)}:\n  " + "\n  ".join(fails[:40]))
    print(f"→ {OUT.relative_to(ROOT)}")
    sys.exit(0 if not fails else 1)


if __name__ == "__main__":
    main()
