"""立方体の版（docs/）のプログラムでの確認。

使い方（リポジトリ直下で）:
    python3 -m http.server 8777 --directory docs &     # 別の端末で
    python3 tools/cube/check_page.py                   # → notes/screens/cube-checks.json、失敗があれば終了コード 1
    python3 tools/cube/check_page.py --base http://localhost:8777/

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
--hier a|b で、階層の見せ方の案（?hier=a / ?hier=b）のページを同じ項目で調べる（結果は cube-checks-hier-a.json など）。
ハッチの縁取りは「なし」が既定（作者の決定 2026-12-12）：選んでいる間だけ細い縁（hoverRim）が出る。案B の仕切りの中の開口だけは、いつも細い縁がある。
描画ループを動かすページ（実時間・タッチ・動きを減らす）では、入口の画面の「中に入る」を押してから調べる。
GPU のない環境では Chromium のソフトウェア描画（SwiftShader）で WebGL を動かす。
"""
import argparse, json, pathlib, random, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "notes" / "screens" / "cube-checks.json"
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
IGNORE = ("GPU stall", "GL Driver Message")
MAX_TURN = 6.0   # 1フレーム（1/60秒）あたりの視線・画面の上の向きの変化の上限（度）。360°/秒


def open_page(browser, url, logs, vp=(1280, 720), **ctx):
    if ctx:
        pg = browser.new_context(viewport={"width": vp[0], "height": vp[1]}, **ctx).new_page()
    else:
        pg = browser.new_page(viewport={"width": vp[0], "height": vp[1]})
    pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and not any(s in m.text for s in IGNORE) else None)
    pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    pg.on("requestfailed", lambda r: logs.append(("requestfailed", r.url)))
    # 外部への通信がないこと（同じ配信元以外へのリクエストを記録する）
    pg.on("request", lambda r: logs.append(("external", r.url)) if not r.url.startswith(("http://localhost", "http://127.0.0.1", "data:", "blob:")) else None)
    pg.goto(with_hier(url))
    pg.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=180000)
    if pg.evaluate("() => document.body.dataset.error === '1'"):
        raise SystemExit("ページの準備に失敗: " + pg.inner_text("#status"))
    # 入口の画面（描画ループを動かすページで出る）：「中に入る」を押す
    if pg.evaluate("() => { const e = document.getElementById('entry'); return !!e && !e.hidden; }"):
        pg.click("#enter")
        pg.wait_for_function("() => document.getElementById('entry').hidden", timeout=5000)
    return pg


HIER = None
def with_hier(url):
    if not HIER:
        return url
    return url + ("&" if "?" in url else "?") + "hier=" + HIER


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


def format_yen(oku):
    """docs/js/format.js の formatYen と同じ書式（照合用に別に書く）"""
    v = abs(oku)
    if round(v) >= 10000:
        return f"{v / 10000:.1f}兆円"
    return f"{round(v):,}億円"


def format_amount(oku):
    return "1億円未満" if oku < 0.5 else format_yen(oku)


def amounts_check(pg, fails):
    """全部屋を訪れ、画面に出る金額（HUD）と内訳（札）を budget.json の全項目と照らし合わせる。漏れ・重複がないか"""
    data = json.loads((ROOT / "docs/data/budget.json").read_text())
    leaves = []
    def walk(n, sec):
        if n.get("children"):
            for c in n["children"]:
                walk(c, sec)
        else:
            leaves.append((sec, n["name"], n["value"]))
    for sec in data["children"]:
        walk(sec, sec["name"])
    rooms = pg.evaluate("() => __cube.rooms().map(r => ({ id: r.id, name: r.name, value: r.value, section: r.section, items: r.items }))")
    shown = {}   # (区分, 名前) → 表示された金額の文字列
    issues = []
    unit_missing = []
    contrasts, glows = [], []
    for r in rooms:
        d = pg.evaluate("async (id) => { await __cube.goto(id); return await __cube.displayed(); }", r["id"])
        u = pg.evaluate("() => __cube.unitInfo()")
        li = pg.evaluate("() => ({ light: __cube.lightInfo(), glow: __cube.glowInfo() })")
        contrasts.append((li["light"]["minContrast"], r["id"], li["light"]["worst"]))
        if li["glow"]["min"] is not None:
            glows.append((li["glow"]["min"], r["id"]))
        if not u["label"]:
            unit_missing.append(r["id"])
        if d["name"] != r["name"] or d["amount"] != format_yen(r["value"]):
            issues.append(f"HUD が部屋と合わない: {r['id']} {d['name']} {d['amount']} / {format_yen(r['value'])}")
        if r["items"]:
            if not d["items"]:
                issues.append(f"内訳が表示されない: {r['id']}")
                continue
            for it in d["items"]:
                shown.setdefault((r["section"], it["name"]), []).append(it["amount"])
            if "小さな費目" in (d["heading"] or ""):
                issues.append(f"見出しに「小さな費目」: {r['id']} {d['heading']}")
            if any(it["amount"] == "0億円" for it in d["items"]):
                issues.append(f"「0億円」と表示される: {r['id']}")
            # 壁の一覧（あれば）にも「0億円」が出ないこと
            wall = "\n".join(t["text"] for t in d["texts3d"] if t["kind"] == "list")
            if any(line.endswith("　0億円") for line in wall.split("\n")):
                issues.append(f"壁の一覧に「0億円」: {r['id']}")
        else:
            shown.setdefault((r["section"], r["name"]), []).append(d["amount"])
    missing, dup, wrong = [], [], []
    for sec, name, value in leaves:
        key = (sec, name)
        got = shown.get(key)
        if not got:
            missing.append(key)
        elif len(got) > 1:
            dup.append(key)
        elif got[0] != format_amount(value):
            wrong.append((key, got[0], format_amount(value)))
    extra = [k for k in shown if k not in {(a, b) for a, b, _ in leaves}]
    for x in missing: issues.append(f"画面に出ない費目: {x}")
    for x in dup: issues.append(f"2回出る費目: {x}")
    for x in wrong: issues.append(f"金額が合わない: {x}")
    for x in extra: issues.append(f"budget.json にない表示: {x}")
    for x in unit_missing: issues.append(f"1兆円の枠の文字がない部屋: {x}")
    cmin = min(contrasts)
    if cmin[0] < 4.0: issues.append(f"文字と面の明るさの差が 4.0:1 未満: {cmin}")
    gmin = min(glows) if glows else (None, None)
    if gmin[0] is not None and gmin[0] < 1.4: issues.append(f"ハッチの漏れ光が目立たない（床の明るさの比 {gmin[0]:.2f}）: {gmin[1]}")
    fails += issues
    return {"minContrast": round(cmin[0], 2), "minContrastAt": cmin[1:], "contrastBelow4_5": [(round(c[0], 2), c[1], c[2]) for c in contrasts if c[0] < 4.5], "glowMinRatio": round(gmin[0], 2) if gmin[0] else None, "glowMinAt": gmin[1], "leaves": len(leaves), "shown": sum(len(v) for v in shown.values()), "missing": len(missing), "dup": len(dup), "wrong": len(wrong), "extra": len(extra), "unitLabelMissing": unit_missing}


def tour_perf(pg):
    """全部屋めぐりの後の、文字・部屋・GPU の数と、全部屋の4方向の描画呼び出し"""
    after = pg.evaluate("() => __cube.perf()")
    rooms = pg.evaluate("() => __cube.rooms().map(r => r.id)")
    worst = {"drawCalls": 0}
    calls = []
    for rid in rooms:
        for yaw in (0, 90, 180, 270):
            st = pg.evaluate("async (a) => { await __cube.goto(a.r); await __cube.look(a.y, 0); return __cube.perf(); }", {"r": rid, "y": yaw})
            calls.append(st["drawCalls"])
            if st["drawCalls"] > worst["drawCalls"]:
                worst = {**st, "room": rid, "yaw": yaw}
    return {"afterTour": after, "drawCallsMean": round(sum(calls) / len(calls), 1), "drawCallsMax": worst}


def section_perf(pg):
    """いちばん部屋の多い区分の全部屋で、4方向と見上げ・見下ろしの描画呼び出し（案B は区分の部屋をまとめて描くので、ここが最も重い）"""
    rooms = pg.evaluate("() => { const L = __cube.L; const n = new Map(); for (const r of L.rooms) n.set(r.sectionName, (n.get(r.sectionName) || 0) + 1); const sec = [...n].sort((a, b) => b[1] - a[1])[0][0]; return L.rooms.filter(r => r.sectionName === sec).map(r => r.id); }")
    calls, worst = [], {"drawCalls": 0}
    for rid in rooms:
        for yaw, pitch in ((0, 0), (90, 0), (180, 0), (270, 0), (0, 60), (0, -60)):
            st = pg.evaluate("async (a) => { await __cube.goto(a.r); await __cube.look(a.y, a.p); return __cube.perf(); }", {"r": rid, "y": yaw, "p": pitch})
            calls.append(st["drawCalls"])
            if st["drawCalls"] > worst["drawCalls"]:
                worst = {**st, "room": rid, "yaw": yaw, "pitch": pitch}
    return {"section": rooms[0].split("/")[0], "rooms": len(rooms), "views": len(calls), "drawCallsMean": round(sum(calls) / len(calls), 1), "drawCallsMax": worst}


def outside_labels_check(pg, fails):
    """外から見たとき、予備費の名前と区分名が重ならないか（いくつかの向きで）"""
    pg.evaluate("async () => { await __cube.exit(); }")
    out = []
    for th, ph in ((0, 24), (45, 24), (135, 30), (225, 28), (315, 20), (90, 60)):
        rects = pg.evaluate("async (a) => { await __cube.orbit(a[0], a[1]); return __cube.outsideLabels(); }", [th, ph])
        yobi = next((r for r in rects if r["name"] == "予備費"), None)
        hits = []
        for i, a in enumerate(rects):
            for b in rects[i + 1:]:
                if a["x0"] < b["x1"] and b["x0"] < a["x1"] and a["y0"] < b["y1"] and b["y0"] < a["y1"]:
                    hits.append((a["name"], b["name"]))
        out.append({"theta": th, "phi": ph, "labels": len(rects), "yobi": bool(yobi), "overlaps": hits})
        if not yobi:
            fails.append(f"外から見たとき予備費の名前が出ない: {th},{ph}")
        if hits:
            fails.append(f"外から見たとき文字が重なる: {th},{ph} {hits}")
    pg.evaluate("async () => { await __cube.enter(); }")
    return out


def touch_check(browser, base, logs, fails):
    """スマホ（390×844、タッチ）：ハッチを1回タップで行き先、もう1回で移動。「ここへ進む」でも移動。手引きは指の操作"""
    pg = open_page(browser, base, logs, vp=(390, 844), has_touch=True, is_mobile=True, device_scale_factor=2)
    res = {}
    res["hint"] = pg.evaluate("() => [...document.querySelectorAll('#hint .ops span')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.textContent).join('')")
    if "タップ" not in res["hint"]:
        fails.append(f"スマホの手引きが指の操作でない: {res['hint']!r}")
    for k, how in enumerate(("tap2", "button")):
        st0 = pg.evaluate("() => __cube.state()")
        hs = pg.evaluate("() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')")
        if not hs:
            pg.evaluate("async () => { const h = __cube.hatches()[0]; await __cube.lookAtHatch(h.id); }")
            hs = pg.evaluate("() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')")
        h = hs[0]
        x, y = h["screen"]["x"], h["screen"]["y"]
        pg.touchscreen.tap(x, y)
        pg.wait_for_timeout(400)
        s1 = pg.evaluate("() => __cube.state()")
        r = {"how": how, "hatch": h["id"], "afterFirstTap": {"mode": s1["mode"], "selected": s1["selected"], "tip": s1["tip"]}}
        if s1["mode"] != "inside" or s1["selected"] != h["id"] or not s1["tip"] or "ここへ進む" not in s1["tip"] or h["toName"] not in s1["tip"]:
            fails.append(f"タッチ：1回目のタップで行き先が出ない／移動してしまう: {r}")
        if how == "tap2":
            pg.touchscreen.tap(x, y)
        else:
            b = pg.evaluate("() => { const r = document.querySelector('#tip .go-btn').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }")
            pg.touchscreen.tap(b[0], b[1])
        try:
            pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=20000)
            s2 = pg.evaluate("() => __cube.state()")
            r["arrived"] = s2["roomId"]
            if s2["roomId"] != h["to"]:
                fails.append(f"タッチ：別の部屋に着いた {r}")
        except Exception:
            fails.append(f"タッチ：2回目のタップ（{how}）で移動しない {r}")
        res[how] = r
    # 床のタップで歩く
    pg.evaluate("async () => { await __cube.look(__cube.state().yaw, -40); }")
    w0 = pg.evaluate("() => __cube.state().walks")
    for _ in range(30):
        import random as _r
        x, y = _r.uniform(40, 350), _r.uniform(560, 800)
        pk = pg.evaluate("(a) => __cube.pickAt(a[0], a[1])", [x, y])
        if pk["floor"] and not pk["hatch"] and pk["element"] == "CANVAS":
            pg.touchscreen.tap(x, y)
            try:
                pg.wait_for_function("(w) => __cube.state().walks > w && __cube.state().anim === null", arg=w0, timeout=15000)
                res["floorTap"] = True
            except Exception:
                fails.append("タッチ：床のタップで歩かない")
            break
    pg.close()
    return res


def reduced_check(browser, base, logs, fails):
    """動きを減らす設定：移動は短い暗転（道筋のアニメーションなし）"""
    pg = open_page(browser, base + "?reduced=1", logs)
    st0 = pg.evaluate("() => __cube.state()")
    hs = pg.evaluate("() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')")
    h = hs[0]
    t0 = time.time()
    pg.mouse.click(h["screen"]["x"], h["screen"]["y"])
    fades = []
    for _ in range(30):
        fades.append(pg.evaluate("() => __cube.state().fade"))
        if pg.evaluate("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r && __cube.state().anim === null", st0["roomId"]):
            break
        pg.wait_for_timeout(60)
    dt = time.time() - t0
    s = pg.evaluate("() => __cube.state()")
    res = {"reduced": s["reduced"], "seconds": round(dt, 2), "maxFade": max(fades), "arrived": s["roomId"], "expected": h["to"]}
    if not s["reduced"] or s["roomId"] != h["to"] or dt > 2.5 or max(fades) < 0.3:
        fails.append(f"動きを減らす設定で、暗転でつながらない: {res}")
    pg.click("#out")
    pg.wait_for_function("() => __cube.state().mode === 'outside'", timeout=5000)
    pg.click("#out")
    pg.wait_for_function("() => __cube.state().mode === 'inside'", timeout=5000)
    pg.close()
    return res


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
        if p["id"] not in ("out", "sound") and p["pointerEvents"] != "none":
            fails.append(f"パネルがポインターを透過しない: {p['id']} {p['pointerEvents']}")
    targets = [("toast", None), ("hud", None), ("hint", None), ("mini", None), ("out", None), ("sound", None), ("corner-bl", (14, 706)), ("corner-br", (1266, 706)), ("corner-tl", (14, 14))]
    for name, pt in targets:
        panels = {p["id"]: p for p in pg.evaluate("() => __cube.panels()")}
        pre = None
        if pt is None:
            p = panels[name]
            if p["hidden"]:
                panel_res.append({"panel": name, "skipped": "hidden"}); continue
            pt = ((p["left"] + p["right"]) / 2, (p["top"] + p["bottom"]) / 2)
            if name in ("out", "sound"):
                # ボタン：ハッチの中心をボタンの左端に置き、ハッチの見えている所（ボタンの左）からボタンの上へカーソルを動かす
                pt = (p["left"] + 2, (p["top"] + p["bottom"]) / 2)
                pre = (p["left"] - 3, pt[1])
        st0 = pg.evaluate("() => __cube.state()")
        hs = pg.evaluate("() => __cube.hatches()")
        ok = False
        st_pos = st0["pos"]
        near = lambda h: sum((a - b) ** 2 for a, b in zip(h["center"], st_pos))
        order = sorted(hs, key=near) if name in ("out", "sound") else sorted(hs, key=lambda h: -h["toValue"])
        for h in order[:6]:
            got = pg.evaluate("async (a) => await __cube.aimHatch(a.id, a.x, a.y)", {"id": h["id"], "x": pt[0], "y": pt[1]})
            if abs(got["x"] - pt[0]) > 3 or abs(got["y"] - pt[1]) > 3 or not got["inFront"]:
                continue
            under = pg.evaluate("(p) => document.elementFromPoint(p[0], p[1])?.tagName", list(pt))
            if pre:
                pg.mouse.move(*pre); pg.wait_for_timeout(80)
                pg.mouse.move(pt[0] + 3, pt[1], steps=3); pg.wait_for_timeout(120)
                pt = (pt[0] + 3, pt[1])
            else:
                pg.mouse.move(pt[0] + 1, pt[1] + 1); pg.wait_for_timeout(60)
                pg.mouse.move(pt[0], pt[1]); pg.wait_for_timeout(120)
            passed_btn = pg.evaluate("() => [...document.querySelectorAll('.tool.is-pass')].map(e => e.id)")
            faded = pg.evaluate("(n) => [...document.querySelectorAll('.panel.is-faded')].map(e => e.id)", None)
            pg.mouse.click(pt[0], pt[1])
            try:
                pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=25000)
                ok = True
            except Exception:
                ok = False
            s = pg.evaluate("() => __cube.state()")
            panel_res.append({"panel": name, "at": [round(pt[0]), round(pt[1])], "hatch": h["id"], "elementUnder": under, "fadedWhileHover": faded, "passthrough": passed_btn, "moved": ok, "to": s["roomId"], "expected": h["to"], "inside": s["inside"]})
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
            pg.focus("#stage")
            pg.keyboard.press("Tab")
            pg.wait_for_timeout(1000)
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
    # キーボード：Tab でハッチのボタンに移ると、そのハッチを選んで向く。Enter で移動（3回）。移動のあとフォーカスは部屋（#stage）に戻る
    kb = []
    pg.focus("#stage")
    for i in range(3):
        st0 = pg.evaluate("() => __cube.state()")
        pg.keyboard.press("Tab")
        pg.wait_for_timeout(1000)
        s1 = pg.evaluate("() => { const s = __cube.state(); const a = document.activeElement; return { sel: s.selected, focus: a && a.dataset.hatch, name: a && a.textContent, tip: s.tip }; }")
        pg.keyboard.press("Enter")
        try:
            pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=20000)
        except Exception:
            dbg = pg.evaluate("() => { const s = __cube.state(); return { room: s.roomId, sel: s.selected, mode: s.mode, focus: s.focus }; }")
            fails.append(f"キーボードの移動 {i}: Enter で動かない {dbg}")
            break
        pg.wait_for_timeout(250)
        s = pg.evaluate("() => __cube.state()")
        kb.append({"selected": s1["sel"], "focusedButton": s1["focus"], "buttonName": s1["name"], "room": s["roomId"], "inside": s["inside"], "focusAfter": s["focus"], "announce": s["announce"]})
        if not s1["sel"] or s1["sel"] != s1["focus"] or not s["inside"]:
            fails.append(f"キーボードの移動 {i}: 選んだハッチとフォーカスが合わない {s1}")
        if s["roomId"] != s1["sel"] and s["room"]["name"] not in (s["announce"] or ""):
            fails.append(f"キーボードの移動 {i}: 着いた部屋が読み上げに伝わらない {s['announce']!r}")
        if not s1["name"] or not s1["tip"]:
            fails.append(f"キーボードの移動 {i}: ハッチのボタンの名前・札がない {s1}")
    # Tab だけで、外へ出る・音・出典リンク・平屋の版のリンクに届くか（閉じ込めがないか）
    pg.focus("#stage")
    seen = []
    for _ in range(60):
        pg.keyboard.press("Tab")
        f = pg.evaluate("() => { const a = document.activeElement; return a ? { tag: a.tagName, id: a.id, hatch: a.dataset.hatch || null, href: a.getAttribute('href') } : null; }")
        seen.append(f)
        if f and f["tag"] == "BODY":
            break
    reach = {"out": any(x and x["id"] == "out" for x in seen), "sound": any(x and x["id"] == "sound" for x in seen),
             "source": any(x and x["href"] and "mof.go.jp" in x["href"] for x in seen), "flat": any(x and x["href"] and "flat" in x["href"] for x in seen),
             "hatches": sum(1 for x in seen if x and x["hatch"])}
    for k in ("out", "sound", "source"):  # 平屋の版へのリンクは作者の決定で外した
        if not reach[k]:
            fails.append(f"キーボードだけで {k} に届かない: {seen[:30]}")
    # Enter で外へ出て、外の説明の出典リンクにも届く、Enter で戻る
    pg.focus("#out"); pg.keyboard.press("Enter")
    pg.wait_for_function("() => __cube.state().mode === 'outside'", timeout=10000)
    links = []
    for _ in range(20):
        pg.keyboard.press("Tab")
        f = pg.evaluate("() => { const a = document.activeElement; return a ? { tag: a.tagName, id: a.id, href: a.getAttribute('href'), inLegend: !!a.closest('#legend') } : null; }")
        links.append(f)
        if f and f["inLegend"]:
            break
    reach["outsideSource"] = any(x and x["inLegend"] for x in links)
    if not reach["outsideSource"]:
        fails.append(f"外へ出たとき、キーボードで出典リンクに届かない: {links}")
    pg.focus("#out"); pg.keyboard.press("Enter")
    pg.wait_for_function("() => __cube.state().mode === 'inside'", timeout=10000)
    # Ctrl+O はブラウザの操作なので奪わない
    pg.keyboard.press("Control+o"); pg.wait_for_timeout(200)
    if pg.evaluate("() => __cube.state().mode") != "inside":
        fails.append("Ctrl+O で外へ出てしまう")
    # 音のボタンを押して開始し、部屋の移動と歩行で例外が出ないこと
    pg.evaluate("() => __cube.hover(null)")
    pg.click("#sound")
    pg.wait_for_timeout(400)
    snd = pg.evaluate("() => ({ on: __cube.sound.isOn(), state: __cube.sound._engine() && __cube.sound._engine().ctx ? __cube.sound._engine().ctx.state : null, pressed: document.querySelector('#sound').getAttribute('aria-pressed'), desc: __cube.sound.describe() })")
    if not snd["on"] or snd["pressed"] != "true":
        fails.append(f"音のボタンで音が始まらない: {snd}")
    for i in range(2):
        st0 = pg.evaluate("() => __cube.state()")
        hs = pg.evaluate("() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')")
        if not hs:
            pg.focus("#stage"); pg.keyboard.press("Tab"); pg.wait_for_timeout(1000)
            hs = pg.evaluate("() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')")
        if hs:
            pg.mouse.click(hs[0]["screen"]["x"], hs[0]["screen"]["y"])
            try:
                pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=20000)
            except Exception:
                fails.append("音をオンにした移動が終わらない")
    pg.keyboard.down("w"); pg.wait_for_timeout(600); pg.keyboard.up("w")
    pg.wait_for_timeout(2500)
    snd2 = pg.evaluate("() => ({ on: __cube.sound.isOn(), desc: __cube.sound.describe(), room: __cube.state().room.section })")
    if not snd2["desc"] or snd2["desc"].get("section") != snd2["room"]:
        fails.append(f"音の部屋が今の部屋と合わない: {snd2}")
    pg.evaluate("() => __cube.hover(null)")
    pg.click("#sound"); pg.wait_for_timeout(300)
    # 何も変化がないときは描き直さない
    pg.mouse.move(5, 300)
    pg.wait_for_timeout(1500)
    f0 = pg.evaluate("() => __cube.state().frames")
    pg.wait_for_timeout(1000)
    f1 = pg.evaluate("() => __cube.state().frames")
    idle = f1 - f0
    if idle > 0:
        fails.append(f"何もしていない1秒間に {idle} フレーム描いた")
    # 矢印キー・W／S：押している間なめらかに動き続け、離すと止まる
    held = hold_keys_check(pg, fails)
    y0 = y1 = 0
    # ドラッグで見回す（上下も）
    p0 = pg.evaluate("() => __cube.state()")
    pg.mouse.move(640, 600); pg.mouse.down(); pg.mouse.move(700, 400, steps=8); pg.mouse.up()
    p1 = pg.evaluate("() => __cube.state()")
    if abs(p1["yaw"] - p0["yaw"]) < 1 or abs(p1["pitch"] - p0["pitch"]) < 1:
        fails.append(f"ドラッグで見回せない: yaw {p0['yaw']:.1f}→{p1['yaw']:.1f} pitch {p0['pitch']:.1f}→{p1['pitch']:.1f}")
    # 外へ出る／中へ戻る（ボタン）
    before = pg.evaluate("() => __cube.state()")
    pg.evaluate("() => __cube.hover(null)")
    pg.click("#out")
    pg.wait_for_function("() => __cube.state().mode === 'outside'", timeout=10000)
    pg.click("#out")
    pg.wait_for_function("() => __cube.state().mode === 'inside'", timeout=10000)
    after = pg.evaluate("() => __cube.state()")
    same = all(abs(a - b) < 1e-6 for a, b in zip(before["pos"], after["pos"])) and before["roomId"] == after["roomId"]
    if not same:
        fails.append("外から戻ったとき、元の部屋・位置に戻らない")
    walked_w = held["W"]["moved"]
    pg.close()
    return {"heldKeys": held, "panelHatchClicks": panel_res, "floorClicks": floor_res, "keyW": round(walked_w, 2), "keyboardReach": reach, "sound": {"start": snd, "after": snd2}, "idleFrames": idle,
            "clicks": res, "keyboard": kb, "arrowYawDelta": round(y1 - y0, 2), "dragYawDelta": round(p1["yaw"] - p0["yaw"], 1),
            "dragPitchDelta": round(p1["pitch"] - p0["pitch"], 1), "outsideRoundTrip": same}



def hold_keys_check(pg, fails):
    """押し続けの操作（作者の指摘「十字キーの移動がカクカクする」）：
    ・押している間、描いたフレームごとに向き（位置）が少しずつ、途切れずに変わる：加速が終わったあとのフレームで、変化が0のフレームがない、
      1フレームの変化が上限（MAX_TURN）以内、最大と中央値の比が小さい（段になっていない）
    ・離すと止まる（0.8秒以内に変化が0、その後は描き直さない）
    ・左右を同時に押すと回らない。W を押し続けると壁の手前で止まる（部屋の内側、床の穴の上でない）。ウィンドウが裏に回ると止まる"""
    import statistics
    out = {}
    pg.evaluate("async () => { await __cube.hover(null); }")
    pg.focus("#stage")

    def seg(keys, hold_ms, kind, after_ms=1300):
        pg.evaluate("() => __cube.record(true)")
        t0 = pg.evaluate("() => performance.now()")
        for k in keys: pg.keyboard.down(k)
        pg.wait_for_timeout(hold_ms)
        t1 = pg.evaluate("() => performance.now()")
        for k in keys: pg.keyboard.up(k)
        pg.wait_for_timeout(after_ms)
        rec = pg.evaluate("() => __cube.record(false)")
        val = (lambda f: f["yaw"]) if kind == "yaw" else (lambda f: f["pitch"]) if kind == "pitch" else (lambda f: f["pos"])
        if kind == "pos":
            d = [((b["pos"][0] - a["pos"][0]) ** 2 + (b["pos"][2] - a["pos"][2]) ** 2) ** 0.5 for a, b in zip(rec, rec[1:])]
        else:
            d = [abs(val(b) - val(a)) for a, b in zip(rec, rec[1:])]
        ts = [f["t"] for f in rec[1:]]
        steady = [x for x, t in zip(d, ts) if t0 + 350 < t < t1 - 30]
        after = [x for x, t in zip(d, ts) if t > t1 + 800]
        last = max([t for x, t in zip(d, ts) if x > 1e-6], default=t0)
        total = sum(d)
        r = {"frames": len(rec), "steadyFrames": len(steady), "maxPerFrame": round(max(steady), 3) if steady else None,
             "medianPerFrame": round(statistics.median(steady), 3) if steady else None, "zeroInSteady": sum(1 for x in steady if x < 1e-6),
             "moved": round(total, 3), "stopAfterRelease": round((last - t1) / 1000, 2), "framesAfterStop": len([t for t in ts if t > t1 + 800])}
        return r, after

    for name, keys, kind in (("ArrowLeft", ["ArrowLeft"], "yaw"), ("ArrowUp", ["ArrowUp"], "pitch"), ("ArrowDown", ["ArrowDown"], "pitch")):
        r, after = seg(keys, 1500 if kind == "yaw" else 700, kind)
        out[name] = r
        if r["steadyFrames"] < 3 or r["zeroInSteady"] or r["maxPerFrame"] > MAX_TURN or r["maxPerFrame"] > 3 * max(1e-6, r["medianPerFrame"]):
            fails.append(f"{name} を押している間の動きがなめらかでない: {r}")
        if any(x > 1e-6 for x in after) or r["stopAfterRelease"] > 0.8:
            fails.append(f"{name} を離しても止まらない: {r}")
    # 左右を同時に押すと回らない
    r, _ = seg(["ArrowLeft", "ArrowRight"], 1000, "yaw")
    out["LeftRight"] = r
    if r["maxPerFrame"] is None or r["maxPerFrame"] > 1e-6:
        fails.append(f"左右を同時に押すと回る: {r}")
    # W を押し続ける（短く）：歩き続け、離すと止まる
    pg.evaluate("async () => { await __cube.goto('社会保障関係費/年金給付費'); await __cube.look(0, 0); }")
    pg.wait_for_timeout(300)
    r, after = seg(["w"], 1500, "pos")
    out["W"] = r
    st = pg.evaluate("() => __cube.state()")
    if r["steadyFrames"] < 3 or r["zeroInSteady"] or r["moved"] < 0.8 or r["maxPerFrame"] > 3 * max(1e-6, r["medianPerFrame"]):
        fails.append(f"W を押している間の歩きがなめらかでない: {r}")
    if any(x > 1e-6 for x in after) or not st["inside"]:
        fails.append(f"W を離しても止まらない／部屋の外: {r} inside={st['inside']}")
    # S（後ろへ）
    r, _ = seg(["s"], 800, "pos")
    out["S"] = r
    if r["moved"] < 0.3:
        fails.append(f"S で後ろへ歩けない: {r}")
    # W を長く押し続けて壁まで：壁の手前で止まる、床の穴の上でない
    pg.evaluate("async () => { await __cube.goto('予備費'); await __cube.look(90, 0); }")
    pg.keyboard.down("w"); pg.wait_for_timeout(9000); pg.keyboard.up("w"); pg.wait_for_timeout(1500)
    st = pg.evaluate("() => __cube.state()")
    out["WtoWall"] = {"inside": st["inside"], "floorClear": round(st["floorClear"], 2), "floorMargin": st["floorMargin"], "overHole": st["overHole"], "standing": st["standing"]}
    if not st["inside"] or st["overHole"] or not st["standing"] or st["floorClear"] < min(st["floorMargin"], 0.3) - 1e-6:
        fails.append(f"W を押し続けたとき、壁の手前・床の上で止まらない: {out['WtoWall']}")
    # 押したままウィンドウが裏に回る（blur）と止まる
    pg.keyboard.down("ArrowLeft"); pg.wait_for_timeout(400)
    pg.evaluate("() => window.dispatchEvent(new Event('blur'))")
    pg.wait_for_timeout(900)
    y0 = pg.evaluate("() => __cube.state().yaw"); pg.wait_for_timeout(500); y1 = pg.evaluate("() => __cube.state().yaw")
    pg.keyboard.up("ArrowLeft")
    out["blur"] = {"yawAfter": round(y1 - y0, 3), "held": pg.evaluate("() => __cube.keyMotion().held")}
    if abs(y1 - y0) > 1e-6:
        fails.append(f"ウィンドウが裏に回っても回り続ける: {out['blur']}")
    # ハッチの移動の途中でキーを離す：着いたあと回り続けない
    hs = pg.evaluate("() => __cube.hatches().filter(h => h.screen.onScreen && document.elementFromPoint(h.screen.x, h.screen.y)?.tagName === 'CANVAS')")
    if hs:
        st0 = pg.evaluate("() => __cube.state()")
        pg.keyboard.down("ArrowLeft"); pg.wait_for_timeout(200)
        pg.mouse.click(hs[0]["screen"]["x"], hs[0]["screen"]["y"])
        pg.wait_for_timeout(500)
        pg.keyboard.up("ArrowLeft")
        pg.wait_for_function("(r) => __cube.state().mode === 'inside' && __cube.state().roomId !== r", arg=st0["roomId"], timeout=20000)
        pg.wait_for_timeout(600)
        y0 = pg.evaluate("() => __cube.state().yaw"); pg.wait_for_timeout(600); y1 = pg.evaluate("() => __cube.state().yaw")
        out["releaseInTransit"] = {"yawAfter": round(y1 - y0, 3)}
        if abs(y1 - y0) > 1e-6:
            fails.append(f"移動の途中で矢印キーを離したのに、着いたあと回り続ける: {out['releaseInTransit']}")
    return out


def hatch_emphasis_check(pg, fails):
    """ハッチの強調（白い枠をなくした見た目）：
    ・どのハッチの縁にも、白い（明るくて彩度のない）枠がない（別の区分へのハッチも縁は1つ＋内縁。縁は行き先の色）
    ・カーソルを重ねる／選ぶと、縁の色が明るくなり（色相は保つ）、そのハッチの漏れ光が強まり、文字が大きくなり、行き先の札が出る。解くと戻る
    ・撮影した画像の画素で、ハッチのまわり（穴の外側の帯）に白っぽい画素がなく（通常・重ねたとき・選んだとき）、重ねたときは縁の画素が明るくなる"""
    import io
    import numpy as np
    from PIL import Image

    def lum(hexs):
        r, g, b = [int(hexs[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        lin = [(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in (r, g, b)]
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]

    def chroma(hexs):
        r, g, b = [int(hexs[i:i + 2], 16) for i in (1, 3, 5)]
        return max(r, g, b) - min(r, g, b)

    def ring_stats(png, box, pad):
        """穴の外側の帯（縁のある所）の画素：白っぽい画素の割合と、平均の相対輝度"""
        im = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(float)
        H, W, _ = im.shape
        cx, cy = (box["x0"] + box["x1"]) / 2, (box["y0"] + box["y1"]) / 2
        hw, hh = (box["x1"] - box["x0"]) / 2, (box["y1"] - box["y0"]) / 2
        x0, x1 = int(max(0, cx - hw * pad)), int(min(W, cx + hw * pad)); y0, y1 = int(max(0, cy - hh * pad)), int(min(H, cy + hh * pad))
        sub = im[y0:y1, x0:x1]
        yy, xx = np.mgrid[y0:y1, x0:x1]
        inner = (np.abs(xx - cx) < hw * 1.0) & (np.abs(yy - cy) < hh * 1.0)  # 穴の中は除く（隣の部屋が見える）
        band = ~inner
        px = sub[band]
        white = ((px.min(axis=1) > 200) & ((px.max(axis=1) - px.min(axis=1)) < 40)).mean() if len(px) else 0
        c = px / 255
        lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
        return float(white), float((0.2126 * lin[:, 0] + 0.7152 * lin[:, 1] + 0.0722 * lin[:, 2]).mean())

    # 全部屋・全ハッチの縁：白い枠がなく、縁の数が（同じ区分は1、別の区分は縁＋内縁の2）
    allr = pg.evaluate("async () => { const out = []; for (const r of __cube.rooms()) { await __cube.goto(r.id); out.push(...__cube.hatches().map((h) => ({ room: r.id, id: h.id, same: h.sameSection, colors: h.frameColors, part: h.inPartition, hoverRim: h.hoverRim }))); } return out; }")
    for h in allr:
        # 縁取りなし（既定）：縁は0。案B の仕切りの中の開口だけ、いつも細い縁が1つ。選んでいないときに細い縁（hoverRim）は出ない
        if len(h["colors"]) != (1 if h["part"] else 0):
            fails.append(f"ハッチの縁の数が違う: {h['room']} {h['id']} {len(h['colors'])}")
        if h["hoverRim"]:
            fails.append(f"選んでいないのに細い縁が出ている: {h['room']} {h['id']}")
        for col in h["colors"]:
            if lum(col) > 0.55 and chroma(col) < 40:
                fails.append(f"ハッチの縁に白っぽい色: {h['room']} {h['id']} {col}")
    res_all = {"hatchesChecked": len(allr), "sameSection": sum(1 for h in allr if h["same"]), "crossSection": sum(1 for h in allr if not h["same"]), "inPartition": sum(1 for h in allr if h["part"])}
    pg.evaluate("async () => { await __cube.goto('予備費'); await __cube.look(__cube.state().yaw, 0); }")
    pg.evaluate("document.head.appendChild(Object.assign(document.createElement('style'), { id: 'noui', textContent: 'body > *:not(#stage) { opacity: 0 !important; }' }))")
    hs = pg.evaluate("() => __cube.hatches()")
    res = {"allRooms": res_all, "cases": []}
    onscreen = [h for h in hs if h["screen"]["onScreen"] and h["kind"] == "wall"]
    if len(onscreen) < 2:
        fails.append("予備費の正面に壁のハッチが2つ見えない")
        pg.evaluate("document.getElementById('noui').remove()")
        return res
    # 別の区分へのハッチ1つ（あれば）と、同じ区分のハッチ1つ（あれば）で調べる
    cands = [h for h in onscreen if not h["sameSection"]][:1] + [h for h in onscreen if h["sameSection"]][:1]
    for h in cands:
        hid = h["id"]
        hb = h["holeBox"]
        pg.evaluate("async () => { await __cube.hover(null); await __cube.select(null); }")
        base = [x for x in pg.evaluate("() => __cube.hatches()") if x["id"] == hid][0]
        png0 = pg.screenshot()
        pad = h["outer"] / h["hole"] * 1.04
        w0, y0 = ring_stats(png0, hb, pad)
        case = {"id": hid, "sameSection": h["sameSection"], "idle": {"whiteFrac": round(w0, 4), "ringY": round(y0, 4)}}
        for mode in ("hover", "select"):
            if mode == "hover":
                st = pg.evaluate("async (a) => { await __cube.hover(a.id, { x: a.x, y: a.y }); return __cube.state(); }", {"id": hid, "x": h["screen"]["x"], "y": h["screen"]["y"]})
            else:
                pg.evaluate("async () => { await __cube.hover(null); }")
                st = pg.evaluate("async (id) => { await __cube.select(id); return __cube.state(); }", hid)
            # 選ぶと向きが変わる（そのハッチの方を向く）ので、強調した状態の穴の位置を取り直す
            if mode == "select":
                pg.wait_for_timeout(1500)  # 向きを変える動きが終わるまで
            on = [x for x in pg.evaluate("() => __cube.hatches()") if x["id"] == hid][0]
            png1 = pg.screenshot()
            w1, y1 = ring_stats(png1, on["holeBox"], pad)
            y_ref = y0
            if mode == "select":
                # 選ぶとそのハッチの方を向くので、向いた先で選択を解いた画と比べる
                pg.evaluate("async () => { await __cube.select(null); }")
                off = [x for x in pg.evaluate("() => __cube.hatches()") if x["id"] == hid][0]
                y_ref = ring_stats(pg.screenshot(), off["holeBox"], pad)[1]
            # 縁取りなし（既定）のときは、選んでいる間だけ出る細い縁（hoverRim）で確かめる
            norim = not base["frameColors"] or base.get("inPartition")
            lb, la = (0.0, 1.0 if on.get("hoverRim") else 0.0) if norim else (lum(base["frameColors"][0]), lum(on["frameColors"][0]))
            if norim and base.get("hoverRim"):
                fails.append(f"選んでいないのに細い縁が出ている（{mode}）: {hid}")
            case[mode] = {"whiteFrac": round(w1, 4), "ringY": round(y1, 4), "ringYOff": round(y_ref, 4), "rimLumBefore": round(lb, 4), "rimLumAfter": round(la, 4), "boost": on["glowBoost"],
                          "labelBefore": base["labelSize"], "labelAfter": on["labelSize"], "tip": bool(st["tip"]), "on": on["on"]}
            if not on["on"]:
                fails.append(f"強調が入っていない（{mode}）: {hid}")
            if la < lb * 1.25:
                fails.append(f"強調（{mode}）で縁が明るくならない: {hid} {lb:.3f}→{la:.3f}")
            if on["glowBoost"] <= 1.0:
                fails.append(f"強調（{mode}）で漏れ光が強まらない: {hid}")
            if base["labelSize"] and on["labelSize"] and on["labelSize"] <= base["labelSize"] * 1.05:
                fails.append(f"強調（{mode}）で文字が大きくならない: {hid} {base['labelSize']}→{on['labelSize']}")
            if not st["tip"]:
                fails.append(f"強調（{mode}）で行き先の札が出ない: {hid}")
            if w1 > 0.005:
                fails.append(f"強調（{mode}）で画素に白っぽい帯がある: {hid} {w1:.3f}")
            if y1 < y_ref * 1.1:
                fails.append(f"強調（{mode}）でハッチのまわりの画素が明るくならない: {hid} {y_ref:.4f}→{y1:.4f}")
            pg.evaluate("async () => { await __cube.hover(null); await __cube.select(null); }")
        if w0 > 0.005:
            fails.append(f"通常でハッチのまわりに白っぽい画素: {hid} {w0:.3f}")
        res["cases"].append(case)
    # 通ったハッチの朱色の帯と、訪れた部屋へのハッチの灰色は、強調しても残る（印は tour で検査済み）
    pg.evaluate("document.getElementById('noui').remove()")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8777/")
    ap.add_argument("--clicks", type=int, default=12)
    ap.add_argument("--hier", choices=["a", "b"])
    a = ap.parse_args()
    global HIER, OUT
    HIER = a.hier
    if HIER:
        OUT = OUT.with_name(f"cube-checks-hier-{HIER}.json")
    fails, logs = [], []
    report = {}
    # 1
    r = subprocess.run(["node", str(ROOT / "tools/cube/check_layout.mjs"), "--json"] + (["--hier", HIER] if HIER else []), capture_output=True, text=True)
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
        report["perf"] = tour_perf(pg)
        report["perfLargestSection"] = section_perf(pg)
        report["amounts"] = amounts_check(pg, fails)
        report["outsideLabels"] = outside_labels_check(pg, fails)
        lt = pg.evaluate("async () => { await __cube.goto('社会保障関係費/年金給付費'); return __cube.lightInfo(); }")
        report["light"] = lt
        if lt["lights"] < 1 or lt["minContrast"] < 4.0:
            fails.append(f"光が入っていない: {lt}")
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
        report["hatchEmphasis"] = hatch_emphasis_check(pg, fails)
        pg.close()
        # 4, 5
        report["realtime"] = realtime(b, a.base, logs, fails, n=a.clicks)
        report["touch"] = touch_check(b, a.base, logs, fails)
        report["reduced"] = reduced_check(b, a.base, logs, fails)
        b.close()
    # 6
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed", "external")]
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
    he = report["hatchEmphasis"]
    print(f"ハッチの縁（全部屋）: {he['allRooms']}")
    print("ハッチの強調（白い枠なし）: " + "、".join(f"{c['id']}（{'同区分' if c['sameSection'] else '別区分'}）通常の白画素 {c['idle']['whiteFrac']}、重ねた縁の輝度 {c['hover']['rimLumBefore']}→{c['hover']['rimLumAfter']}・光×{c['hover']['boost']}、選んだ縁 {c['select']['rimLumAfter']}" for c in he["cases"]))
    mm = report["minimap"]
    print(f"位置の図: {mm['cases']} 通り、点のずれの最大 {mm['maxErr']}px")
    rt = report["realtime"]
    print(f"実時間のクリック移動: {len(rt['clicks'])} 回、すべて内側 {all(c['inside'] for c in rt['clicks'])}、時間 " + ", ".join(f"{c['seconds']}" for c in rt["clicks"]))
    print("パネルの下のハッチ: " + ", ".join(f"{p['panel']}={'移動' if p.get('moved') else p.get('skipped', '失敗')}" for p in rt["panelHatchClicks"]))
    print(f"床のクリック: {len(rt['floorClicks'])} 回、すべて内側 {all(f['inside'] and f['standing'] for f in rt['floorClicks'])}、" + ", ".join(f"{f['dist']}m/{f['seconds']}s" for f in rt["floorClicks"]) + f"、W {rt['keyW']}m")
    print("押し続けの操作: " + "、".join(f"{k} {v}" for k, v in rt["heldKeys"].items()))
    print(f"キーボード: {rt['keyboard']}、矢印 {rt['arrowYawDelta']}°、ドラッグ yaw {rt['dragYawDelta']}° pitch {rt['dragPitchDelta']}°、外との往復 {rt['outsideRoundTrip']}")
    pf = report["perf"]
    ps = report["perfLargestSection"]
    print(f"描画（いちばん部屋の多い区分 {ps['section']} の {ps['rooms']} 部屋 × 6方向）: 平均 {ps['drawCallsMean']}・最大 {ps['drawCallsMax']['drawCalls']}（{ps['drawCallsMax'].get('room')}、三角形 {ps['drawCallsMax'].get('triangles')}、描いた部屋 {ps['drawCallsMax'].get('visibleRooms')}）")
    print(f"描画: 全部屋めぐりの後 {pf['afterTour']}、全部屋×4方向の描画呼び出し 平均 {pf['drawCallsMean']}・最大 {pf['drawCallsMax']['drawCalls']}（{pf['drawCallsMax'].get('room')}）、何もしない1秒の描画 {rt['idleFrames']} フレーム")
    am = report["amounts"]
    print(f"金額と内訳: budget.json の {am['leaves']} 項目、画面に出た {am['shown']}、漏れ {am['missing']}、重複 {am['dup']}、不一致 {am['wrong']}、余分 {am['extra']}、1兆円の枠の文字がない部屋 {len(am['unitLabelMissing'])}")
    print(f"文字と面の明るさの差（全部屋の最小）: {am['minContrast']}:1（{am['minContrastAt']}）、ハッチの漏れ光（ハッチ手前の床の明るさ／光なし）の最小 {am['glowMinRatio']}（{am['glowMinAt']}）")
    print(f"外の文字の重なり: " + ", ".join(f"{o['theta']}°/{o['phi']}° {len(o['overlaps'])}" for o in report["outsideLabels"]))
    print(f"キーボードで届く: {rt['keyboardReach']}")
    print(f"音: {rt['sound']['start']['on']}、移動と歩行のあとの部屋 {rt['sound']['after']['desc'] and rt['sound']['after']['desc'].get('section')}")
    print(f"タッチ: {report['touch']}")
    print(f"動きを減らす: {report['reduced']}")
    print(f"コンソール: エラー {len(errs)}、警告 {len(report['console']['warnings'])}")
    print("すべて通過" if not fails else f"失敗 {len(fails)}:\n  " + "\n  ".join(fails[:40]))
    print(f"→ {OUT.relative_to(ROOT)}")
    sys.exit(0 if not fails else 1)


if __name__ == "__main__":
    main()
