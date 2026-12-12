"""立方体の版（docs/）の撮影：主要な画を notes/screens/cube-*.png に撮り、一覧画像 cube-sheet.png にまとめる。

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


def open_page(browser, base, vp, logs, query="", **ctx):
    pg = browser.new_context(viewport={"width": vp[0], "height": vp[1]}, **ctx).new_page() if ctx else browser.new_page(viewport={"width": vp[0], "height": vp[1]})
    pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") and not any(s in m.text for s in IGNORE) else None)
    pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    pg.on("requestfailed", lambda r: logs.append(("requestfailed", r.url)))
    pg.goto(base + "?still=1" + query)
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
# 部屋の位置や数に依存しないよう、撮る部屋はその場で選ぶ
PICK = """
const rs = __cube.rooms();
const H = (r) => r.inner.max[1] - r.inner.min[1];
const largest = rs.reduce((a, r) => r.volume > a.volume ? r : a);
const smallest = rs.reduce((a, r) => r.volume < a.volume ? r : a);
const hs = __cube.L.hatches;
const byId = new Map(rs.map(r => [r.id, r]));
// 上から入って降り立つ：床のハッチ（下へ）のうち、行き先の部屋がいちばん高いもの
const down = hs.filter(h => h.kind === 'down').reduce((a, h) => !a || H(byId.get(h.to)) > H(byId.get(a.to)) ? h : a, null);
// 高い位置の壁のハッチ：穴の中心がその部屋の床からいちばん高いもの
const highWall = hs.filter(h => h.kind === 'wall').reduce((a, h) => { const f = (x) => x.center[1] - byId.get(x.from).inner.min[1]; return !a || f(h) > f(a) ? h : a; }, null);
const merged = rs.find(r => r.items && r.items.length > 12) || rs.find(r => r.items && r.items.length);
// 板のように薄い部屋（いちばん短い辺と長い辺の比が最大）、1兆円より小さい中くらいの部屋
const plate = rs.reduce((a, r) => (Math.max(...r.size) / Math.min(...r.size)) > (Math.max(...a.size) / Math.min(...a.size)) ? r : a);
const mid = rs.filter(r => r.value < 7000 && r.value > 2500 && !r.items).sort((a, b) => b.volume - a.volume)[0];
return { largest: largest.id, largestName: largest.name, smallest: smallest.id, smallestName: smallest.name, smallestSize: smallest.size,
  down: down && { id: down.id, from: down.from, to: down.to, toName: byId.get(down.to).name, toH: H(byId.get(down.to)) },
  highWall: highWall && { id: highWall.id, from: highWall.from, fromName: byId.get(highWall.from).name, h: highWall.center[1] - byId.get(highWall.from).inner.min[1] },
  merged: merged && merged.id, plate: plate.id, plateName: plate.name, plateSize: plate.size, mid: mid && mid.id, midName: mid && mid.name };
"""


def far_corner(pg):
    """今の部屋で、いま立っている所からいちばん遠い床の隅"""
    return ev(pg, "const s = __cube.state(), r = s.room; let best = null; for (const x of [r.inner.min[0], r.inner.max[0]]) for (const z of [r.inner.min[2], r.inner.max[2]]) { const d = Math.hypot(x - s.pos[0], z - s.pos[2]); if (!best || d > best.d) best = { x, z, d }; } return best;")


def mini_crop(names, out, scale=2):
    """位置の図の部分を拡大して並べる"""
    ims = []
    for n, box in names:
        im = Image.open(OUT / f"cube-{n}.png").crop(box)
        ims.append(im.resize((im.width * scale, im.height * scale), Image.LANCZOS))
    W = sum(i.width for i in ims) + 12 * (len(ims) + 1)
    Hh = max(i.height for i in ims) + 24
    sh = Image.new("RGB", (W, Hh), (255, 255, 255))
    x = 12
    for im in ims:
        sh.paste(im, (x, 12)); x += im.width + 12
    sh.save(OUT / f"cube-{out}.png")


def pc(browser, base, logs, shots):
    pg = open_page(browser, base, (1280, 720), logs)
    pick = ev(pg, PICK)
    snap(pg, "01-start", "予備費の部屋の正面（床に立った目の高さ1.6m。案内・位置の図つき）", shots)
    y0 = ev(pg, "return __cube.state().yaw;")
    ev(pg, "await __cube.look(a, 62);", y0)
    snap(pg, "02-up", "予備費の部屋で見上げる（天井のハッチの向こうに上の部屋）", shots)
    # 床・天井の文字を、前と後ろから（部屋の中ほどに立ち、最初の向きと、振り返った向きで見上げる・見下ろす）
    ev(pg, "const r = __cube.state().room; await __cube.walkTo((r.inner.min[0] + r.inner.max[0]) / 2, (r.inner.min[2] + r.inner.max[2]) / 2);")
    for name, dy, pt, cap in (("18-floor-front", 0, -68, "床の文字を見下ろす（最初の向き）"), ("19-floor-back", 180, -68, "振り返って床を見下ろす（文字が読める向きに切り替わる）"),
                              ("20-ceiling-front", 0, 75, "天井の文字を見上げる（最初の向き）"), ("20b-ceiling-back", 180, 75, "振り返って天井を見上げる（天井の文字も読める向きに）")):
        fw = ev(pg, "return (await __cube.look(a.y, a.p)).floorForward;", {"y": y0 + dy, "p": pt})
        snap(pg, name, f"{cap}。文字の向き {fw}", shots)
    ev(pg, "await __cube.goto('予備費');")
    ev(pg, FIRST_WALL + "await __cube.hover(h.id, { x: h.screen.x, y: h.screen.y });")
    snap(pg, "04-hover", "ハッチにカーソルを重ねる（白い枠なし。縁と漏れ光が明るくなり、行き先と「まだ訪れていない部屋」が読める）", shots)
    ev(pg, "await __cube.hover(null);")
    # キーボード（Tab）で選ぶ：白い枠は使わず、縁と漏れ光が明るくなり、行き先の札が出る
    ev(pg, "document.getElementById('stage').focus();")
    pg.keyboard.press("Tab")
    pg.wait_for_timeout(1500)
    sel = ev(pg, "return __cube.state().selected;")
    ev(pg, "await __cube.select(a);", sel)
    snap(pg, "04b-keysel", f"キーボード（Tab）で選んだハッチ（{sel}。縁と漏れ光が明るくなり、文字が大きく、行き先の札が出る）", shots)
    ev(pg, "await __cube.select(null);")
    info = ev(pg, FIRST_WALL + "return { id: h.id, ...__cube.transitInfo(h.id) };")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": info["id"], "u": info["uBefore"]})
    snap(pg, "06-approach", f"ハッチへ向かう（2m 手前、u={info['uBefore']:.2f}／{info['duration']:.1f}秒）", shots)
    ev(pg, "__cube._restore();")
    ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": info["id"], "u": info["uWall"]})
    snap(pg, "05-through-wall", f"ハッチ（1.2m角）をくぐる途中（u={info['uWall']:.2f}）", shots)
    ev(pg, "__cube._restore();")
    up = ev(pg, "const h = __cube.hatches().find(x => x.kind === 'up'); if (!h) return null; await __cube.select(h.id); await __cube.select(null); return { id: h.id, ...__cube.transitInfo(h.id) };")
    if up:
        ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": up["id"], "u": up["uRise"] / 0.6 * 0.8})
        snap(pg, "07-going-up", "天井のハッチへ浮かび上がっていく途中", shots)
        ev(pg, "__cube._restore();")
        ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": up["id"], "u": up["uAfter"]})
        snap(pg, "08-up-arrive", "上の部屋へ抜けたところ（このあと床へ降り立つ）", shots)
        ev(pg, "__cube._restore();")
    hw = pick["highWall"]
    if hw:
        ev(pg, "await __cube.goto(a.from); await __cube.select(a.id); await __cube.select(null);", hw)
        inf = ev(pg, "return __cube.transitInfo(a);", hw["id"])
        ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": hw["id"], "u": inf["uRise"]})
        snap(pg, "07b-rise-wall", f"高い位置の壁のハッチ（床から{hw['h']:.1f}m）へ浮かび上がる途中（{hw['fromName']}）", shots)
        ev(pg, "__cube._restore();")
    dn = pick["down"]
    if dn:
        ev(pg, "await __cube.goto(a.from); await __cube.select(a.id); await __cube.select(null);", dn)
        inf = ev(pg, "return __cube.transitInfo(a);", dn["id"])
        for k, u in (("a", inf["uLand"] - 0.12), ("b", inf["uLand"] + 0.12)):
            ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": dn["id"], "u": u})
            snap(pg, f"08b-land-{k}", f"上から入って床へ降り立つ途中（{dn['toName']}、高さ{dn['toH']:.0f}m、u={u:.2f}／{inf['duration']:.1f}秒）", shots)
            ev(pg, "__cube._restore();")
        ev(pg, "await __cube.move(a);", dn["id"])
        snap(pg, "08c-landed", f"降り立ったところ（{dn['toName']}）", shots)
    ev(pg, "await __cube.goto(a);", pick["largest"])
    snap(pg, "09-largest", f"いちばん大きい部屋（{pick['largestName']}）に入口から立つ", shots)
    ev(pg, "await __cube.look(__cube.state().yaw, 42);")
    snap(pg, "02-largest-up", "いちばん大きい部屋で見上げる（天井の光と上ほど明るい壁）", shots)
    ev(pg, "await __cube.look(__cube.state().yaw, 0);")
    c = far_corner(pg)
    w = ev(pg, "return await __cube.walkAt(a.x, a.z, 0.5);", c)
    snap(pg, "09b-walking", f"床をクリックして、遠い隅へ歩いていく途中（{c['d']:.1f}m、{w['duration']:.1f}秒）", shots)
    ev(pg, "__cube._restore();")
    ev(pg, "await __cube.walkTo(a.x, a.z);", c)
    snap(pg, "09c-walked", "遠い隅まで歩いたところ（位置の図の点も動く）", shots)
    ev(pg, "await __cube.look(__cube.state().yaw + 180, 4);")
    snap(pg, "10-largest-back", "隅から振り返る（部屋の広さ、遠い壁の目盛り10m）", shots)
    ev(pg, "await __cube.goto(a);", pick["smallest"])
    sz = pick["smallestSize"]
    snap(pg, "11-small", f"いちばん小さい部屋（{pick['smallestName']}、幅{sz[0]:.1f}×奥行{sz[2]:.1f}×高さ{sz[1]:.1f}m）", shots)
    ev(pg, "await __cube.look(__cube.state().yaw + 90, 0);")
    snap(pg, "11b-small-side", "狭い部屋で横を向く", shots)
    ev(pg, "await __cube.goto('恩給関係費');")
    snap(pg, "12-small-onkyu", "小さい部屋（恩給関係費）", shots)
    if pick["merged"]:
        ev(pg, "await __cube.goto(a); await __cube.lookAtList();", pick["merged"])
        snap(pg, "13-merged-list", "まとめた部屋の一覧（壁）", shots)
        ev(pg, "await __cube.showItems(true);")
        snap(pg, "13b-items-panel", "まとめた部屋の内訳の札（「内訳を見る」。1億円未満の費目は「1億円未満」）", shots)
        ev(pg, "await __cube.showItems(false);")
    ev(pg, "await __cube.goto(a);", pick["plate"])
    ps = pick["plateSize"]
    snap(pg, "11c-plate", f"板のように薄い部屋（{pick['plateName']}、幅{ps[0]:.1f}×奥行{ps[2]:.1f}×高さ{ps[1]:.1f}m）", shots)
    # 1兆円の立方体の枠：大きい部屋・予備費・1兆円より小さい部屋
    ev(pg, "await __cube.goto(a); await __cube.lookAtUnit();", pick["largest"])
    u = ev(pg, "return __cube.unitInfo();")
    snap(pg, "24-unit-large", f"1兆円の立方体の枠（{pick['largestName']}：「{u['text'][1]}」）", shots)
    ev(pg, "await __cube.goto('予備費'); await __cube.lookAtUnit({ pitch: -4 });")
    snap(pg, "24b-unit-yobi", "1兆円の立方体の枠（予備費：部屋とほぼ重なる）", shots)
    if pick["mid"]:
        ev(pg, "await __cube.goto(a); await __cube.lookAtUnit();", pick["mid"])
        u = ev(pg, "return __cube.unitInfo();")
        snap(pg, "24c-unit-smaller", f"1兆円より小さい部屋の枠（{pick['midName']}：「{u['text'][1]}」。部屋の中に見える部分だけ）", shots)
    # ハッチの漏れ光（いちばん大きい部屋で、床のハッチのない壁のハッチを見る）・暗い面の文字
    ev(pg, "await __cube.goto(a); const h = __cube.hatches().filter(x => x.kind === 'wall').sort((p, q) => p.center[1] - q.center[1])[0]; await __cube.lookAtHatch(h.id, { pitchOffset: -6 });", pick["largest"])
    snap(pg, "22-hatch-glow", "ハッチの漏れ光（行き先の部屋の色が床と壁に落ちる）", shots)
    ev(pg, "await __cube.goto(a); await __cube.look(__cube.state().yaw, 22);", pick["largest"])
    lt = ev(pg, "return __cube.lightInfo();")
    snap(pg, "23-dark-text", f"暗い面の文字（明るい文字に切り替え。この部屋の文字と面の明るさの差は最小 {lt['minContrast']:.1f}:1）", shots)
    # ハッチの印：予備費の最初の正面の壁のハッチ2つのうち、A は行って戻る（通ったハッチ）、B は別の道で訪れる（goto：通らずに訪れた部屋）
    ev(pg, "await __cube.goto('予備費');")
    ab = ev(pg, "const hs = __cube.hatches().filter(x => x.kind === 'wall' && x.screen.onScreen).sort((a, b) => a.screen.x - b.screen.x); return hs.map(h => ({ id: h.id, to: h.to }));")
    if len(ab) >= 2:
        A, B = ab[0], ab[1]
        ev(pg, "await __cube.goto(a); await __cube.goto('予備費');", B["to"])
        ev(pg, "await __cube.move(a);", A["id"])
        back = ev(pg, "return __cube.hatches().find(h => h.to === '予備費').id;")
        ev(pg, "await __cube.move(a);", back)
        ev(pg, "await __cube.goto('予備費');")
        st = ev(pg, "return __cube.hatches().filter(h => h.screen.onScreen).map(h => [h.toName, h.passed ? '通った' : h.visitedDest ? '訪れた' : 'まだ']);")
        desc = {"通った": "通ったハッチ（朱色の帯・灰色の縁）", "訪れた": "訪れた部屋へ（灰色の縁と文字）", "まだ": "まだの部屋へ（色のまま）"}
        snap(pg, "14-marks", "ハッチの印：" + "、".join(f"{n}＝{desc[k]}" for n, k in st), shots)
        ev(pg, "const h = __cube.hatches().find(x => x.id === a); await __cube.hover(h.id, { x: h.screen.x, y: h.screen.y });", A["id"])
        snap(pg, "14b-marks-tip", "通ったハッチにカーソルを重ねる（札に「訪れた部屋・このハッチを通った」）", shots)
        ev(pg, "await __cube.hover(null);")
    rnd = random.Random(3)
    for i in range(8):
        hs = ev(pg, "return __cube.hatches();")
        vis = set(ev(pg, "return [...__cube.S.visited];"))
        cand = [h for h in hs if h["to"] not in vis] or hs
        h = rnd.choice(cand)
        ev(pg, "await __cube.move(a);", h["id"])
    ev(pg, "await __cube.exit();")
    snap(pg, "15-outside", "外へ出る：全体像（訪れた部屋は濃く、道筋は線）", shots)
    ev(pg, "await __cube.orbit(225, 28);")
    snap(pg, "16-outside-rotated", "全体像を回したところ", shots)
    ev(pg, "await __cube.enter();")
    snap(pg, "17-back-inside", "中へ戻る（もとの部屋・向き）", shots)
    pg.close()
    # 位置の図の拡大（向きを変えると図が回る）
    pg = open_page(browser, base, (1280, 720), logs)
    for k, yaw in (("a", 0), ("b", 90), ("c", 200)):
        ev(pg, "await __cube.look(a, 0);", yaw)
        pg.screenshot(path=str(OUT / f"cube-mini-{k}.png"))
    ev(pg, "await __cube.goto(a); await __cube.look(30, 0);", pick["largest"])
    pg.screenshot(path=str(OUT / "cube-mini-d.png"))
    rect = ev(pg, "const b = document.querySelector('#mini').getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom];")
    box = tuple(int(round(v)) for v in rect)
    mini_crop([("mini-a", box), ("mini-b", box), ("mini-c", box), ("mini-d", box)], "21-minimap")
    for k in "abcd":
        (OUT / f"cube-mini-{k}.png").unlink()
    shots.append({"name": "21-minimap", "file": "cube-21-minimap.png", "caption": "位置の図（2倍）：予備費で向きを0°・90°・200°に変えたもの、いちばん大きい部屋", "room": None, "mode": "inside"})
    print("  cube-21-minimap.png")
    pg.close()


def phone(browser, base, logs, shots):
    pg = open_page(browser, base, (390, 844), logs, has_touch=True, is_mobile=True, device_scale_factor=2)
    pick = ev(pg, PICK)
    snap(pg, "m1-start", "スマホ縦：予備費の部屋（最初の画）", shots)
    ev(pg, FIRST_WALL + "await __cube.select(h.id);")
    snap(pg, "m2-select", "スマホ縦：ハッチを選んだところ", shots)
    ev(pg, "await __cube.select(null);" + FIRST_WALL + "await __cube.touchSelect(h.id);")
    snap(pg, "m8-touch-select", "スマホ縦：ハッチを1回タップ（行き先と「ここへ進む」）", shots)
    ev(pg, "await __cube.select(null);")
    ev(pg, "await __cube.select(null); await __cube.goto(a);", pick["largest"])
    snap(pg, "m3-largest", "スマホ縦：いちばん大きい部屋", shots)
    c = far_corner(pg)
    ev(pg, "await __cube.walkAt(a.x, a.z, 0.5);", c)
    snap(pg, "m4-walking", "スマホ縦：床をタップして歩く途中", shots)
    ev(pg, "__cube._restore();")
    dn = pick["down"]
    if dn:
        ev(pg, "await __cube.goto(a.from); await __cube.select(a.id); await __cube.select(null);", dn)
        inf = ev(pg, "return __cube.transitInfo(a);", dn["id"])
        ev(pg, "await __cube.transitAt(a.id, a.u);", {"id": dn["id"], "u": inf["uLand"]})
        snap(pg, "m5-land", "スマホ縦：上から入って床へ降り立つ途中", shots)
        ev(pg, "__cube._restore();")
    ev(pg, "await __cube.goto(a);", pick["smallest"])
    snap(pg, "m6-small", "スマホ縦：いちばん小さい部屋", shots)
    ev(pg, "await __cube.exit();")
    snap(pg, "m7-outside", "スマホ縦：外から見た全体像", shots)
    pg.close()


def grid(cells, out, cols, w, labels_top=None, title_h=0):
    """画像を表にまとめる。cells: [(path or Image, 見出し)]"""
    ims = [(Image.open(c) if not isinstance(c, Image.Image) else c, cap) for c, cap in cells]
    cap_h = 30
    ims = [(im.resize((w, int(im.height * w / im.width))), cap) for im, cap in ims]
    ch = max(im.height for im, _ in ims) + cap_h
    rows = (len(ims) + cols - 1) // cols
    top = 34 if labels_top else 0
    sh = Image.new("RGB", (w * cols, ch * rows + top), (255, 255, 255))
    d = ImageDraw.Draw(sh)
    f = font(16)
    if labels_top:
        for i, t in enumerate(labels_top):
            d.text((i * w + 8, 6), t, fill=(20, 24, 31), font=font(19))
    for i, (im, cap) in enumerate(ims):
        x, y = (i % cols) * w, (i // cols) * ch + top
        sh.paste(im, (x, y))
        d.text((x + 8, y + im.height + 5), cap, fill=(20, 24, 31), font=f)
    sh.save(out)
    print(f"→ {out.relative_to(ROOT)}")


def light_compare():
    """光を入れる前（notes/screens/before-light/）と、いま（光 A+B・深い色・暗い段1）の比較"""
    pairs = [("01-start", "予備費（最初の部屋）"), ("09-largest", "いちばん大きい部屋"), ("10-largest-back", "隅から振り返る"),
             ("11-small", "いちばん狭い部屋"), ("13-merged-list", "まとめた部屋の一覧"), ("15-outside", "外から見た全体像")]
    cells = []
    for n, cap in pairs:
        b = OUT / "before-light" / f"cube-{n}.png"
        a = OUT / f"cube-{n}.png"
        if b.exists() and a.exists():
            cells += [(b, f"前：{cap}"), (a, f"後：{cap}")]
    grid(cells, OUT / "cube-light-compare.png", cols=2, w=640, labels_top=["光を入れる前（第2版）", "光 A+B・深い色（今回）"])


def dark_compare(browser, base, logs):
    """暗さの段の比較：段0（計画どおり）と段1（さらに一段暗い、既定）を、同じ場面で"""
    rows = []
    for lv in (0, 1):
        pg = open_page(browser, base, (1280, 720), logs, query=f"&dark={lv}")
        pick = ev(pg, PICK)
        scenes = [("予備費", "await __cube.goto('予備費');"),
                  ("いちばん大きい部屋", f"await __cube.goto({json.dumps(pick['largest'])});"),
                  ("いちばん小さい部屋", f"await __cube.goto({json.dumps(pick['smallest'])});"),
                  ("外から見た全体像", "await __cube.goto('予備費'); for (const id of __cube.rooms().slice(0, 12).map(r => r.id)) await __cube.goto(id); await __cube.exit(); await __cube.orbit(35, 24);")]
        for name, js in scenes:
            ev(pg, js)
            path = OUT / f"cube-dark{lv}-{len(rows)}.png"
            pg.screenshot(path=str(path))
            rows.append((path, f"段{lv}{'（既定）' if lv == 1 else '（計画どおり）'}：{name}"))
        pg.close()
    grid(rows, OUT / "cube-dark-compare.png", cols=4, w=480)
    for p_, _ in rows:
        p_.unlink()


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
    ap.add_argument("--base", default="http://localhost:8777/")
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
        if a.only is None:
            pass  # 暗さの比較は capture_compare.py --compose（段0・段1、枠の見え方つき）
        b.close()
    (OUT / "cube-shots.json").write_text(json.dumps(shots, ensure_ascii=False, indent=2))
    if a.only is None:
        sheet(shots, ["01-start", "09-largest", "02-largest-up", "09c-walked", "10-largest-back", "11-small",
                      "11c-plate", "22-hatch-glow", "23-dark-text", "24-unit-large", "24b-unit-yobi", "24c-unit-smaller",
                      "13-merged-list", "13b-items-panel", "04-hover", "04b-keysel", "05-through-wall", "08b-land-a", "18-floor-front",
                      "14-marks", "15-outside", "16-outside-rotated"], OUT / "cube-sheet.png")
        light_compare()
        sheet(shots, ["m1-start", "m2-select", "m8-touch-select", "m3-largest", "m4-walking", "m5-land", "m6-small", "m7-outside"], OUT / "cube-sheet-phone.png", cols=4, w=390)
    errs = [l for l in logs if l[0] in ("error", "pageerror", "requestfailed")]
    for l in logs:
        print("  console:", l)
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
