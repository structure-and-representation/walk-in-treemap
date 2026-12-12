"""cube（docs/cube/）のプログラムでの確認。

使い方（リポジトリ直下で）:
    python3 -m http.server 8777 --directory docs &     # 別の端末で
    python3 tools/cube/check_page.py                   # → notes/screens/cube-checks.json、失敗があれば終了コード 1
    python3 tools/cube/check_page.py --base http://localhost:8777/cube/

調べること:
  1. 3Dツリーマップの検査（node tools/cube/check_layout.mjs）：体積の合計＝総額、体積∝金額、重なりなし、孤立なし、ハッチの重なりなし
  2. ページの中で同じ検算（__cube.rooms() から）：体積の合計、比例、ハッチの両向き、すべての部屋へたどれる
  3. 全部屋めぐり：予備費から深さ優先で、ハッチをたどって全部屋を訪れ、戻る（移動は即座に完了）。
     毎回、移動の道筋が壁の穴の外を通らないか（probeTransit）、着いた位置が部屋の内側（壁から 0.3m 以上）か
  4. 実時間の移動：描画ループを動かしたページで、ハッチを実際にクリックして10回以上連続で移動し、毎回部屋の内側に着くか。
     キーボード（Tab → Enter）でも数回。移動にかかった時間（部屋の大きさで変わるか）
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
    stats = {"moves": 0, "badPath": 0, "notInside": 0, "minClearance": 99.0, "visited": 0, "durations": []}
    t0 = time.time()
    for hid in seq:
        probe = pg.evaluate("(id) => __cube.probeTransit(id)", hid)
        if probe["bad"]:
            stats["badPath"] += 1
            fails.append(f"移動の道筋が穴の外の壁を通る: {hid} ({probe['bad']} 点)")
        s = pg.evaluate("async (id) => { const s = await __cube.move(id); return { roomId: s.roomId, inside: s.inside, clearance: s.clearance, visited: s.visited, duration: s.duration }; }", hid)
        stats["moves"] += 1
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


def realtime(browser, base, logs, fails, n=12, seed=7):
    """描画ループを動かしたページで、ハッチを実際にクリックして連続で移動する"""
    pg = open_page(browser, base, logs)
    rnd = random.Random(seed)
    res = []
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
    pg.close()
    return {"clicks": res, "keyboard": kb, "arrowYawDelta": round(y1 - y0, 2), "dragYawDelta": round(p1["yaw"] - p0["yaw"], 1),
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
        # 3
        report["tour"] = tour(pg, fails)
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
    print(f"全部屋めぐり: 移動 {t['moves']} 回、訪れた部屋 {t['visited']}、壁を通る道筋 {t['badPath']}、内側でない {t['notInside']}、最小の壁との距離 {t['minClearance']:.2f}m、移動時間 {t['minDuration']}〜{t['maxDuration']} 秒（{t['seconds']} 秒）")
    rt = report["realtime"]
    print(f"実時間のクリック移動: {len(rt['clicks'])} 回、すべて内側 {all(c['inside'] for c in rt['clicks'])}、時間 " + ", ".join(f"{c['seconds']}" for c in rt["clicks"]))
    print(f"キーボード: {rt['keyboard']}、矢印 {rt['arrowYawDelta']}°、ドラッグ yaw {rt['dragYawDelta']}° pitch {rt['dragPitchDelta']}°、外との往復 {rt['outsideRoundTrip']}")
    print(f"コンソール: エラー {len(errs)}、警告 {len(report['console']['warnings'])}")
    print("すべて通過" if not fails else f"失敗 {len(fails)}:\n  " + "\n  ".join(fails[:40]))
    print(f"→ {OUT.relative_to(ROOT)}")
    sys.exit(0 if not fails else 1)


if __name__ == "__main__":
    main()
