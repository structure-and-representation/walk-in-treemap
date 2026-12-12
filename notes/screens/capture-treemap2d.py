"""docs/dev/treemap2d.html のスクリーンショットと数値の確認。
使い方: (docs/ を :8766 で配信しておく) python3 notes/screens/capture-treemap2d.py
出力: notes/screens/treemap2d-*.png。コンソールエラー、区画の位置の一致、ラベルの収まりを表示する。"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

BASE = "http://localhost:8766/flat/dev/treemap2d.html"
OUT = pathlib.Path(__file__).parent
SIZES = {"landscape": (1280, 720), "portrait": (390, 844)}
SHOTS = [  # (ファイル名の後半, 寸法, クエリ)
    ("landscape", "landscape", "?p=1"),
    ("portrait", "portrait", "?p=1"),
    ("landscape-p50", "landscape", "?p=0.5"),
    ("portrait-p50", "portrait", "?p=0.5"),
    ("landscape-nofill", "landscape", "?p=1&fill=0"),
]

CHECK = """() => {
  const { ov, layout, fit } = window.__dev;
  const host = ov.svg.getBoundingClientRect();
  const ws = (x, y) => [fit.cxPx + (x - fit.mapCx) * fit.s, fit.cyPx + (y - fit.mapCz) * fit.s];
  let maxErr = 0, n = 0;
  for (const r of layout.rooms) {
    const e = ov.rectOf(r.id); if (!e) continue;
    const b = e.getBoundingClientRect();
    const [ax, ay] = ws(r.x0, r.y0), [bx, by] = ws(r.x1, r.y1);
    // 描画された SVG 要素の実際の位置（getBoundingClientRect。線の太さは含まない）と、worldToScreen の結果を比べる
    maxErr = Math.max(maxErr, Math.abs(b.left - host.left - ax), Math.abs(b.top - host.top - ay),
                      Math.abs(b.right - host.left - bx), Math.abs(b.bottom - host.top - by));
    n++;
  }
  // ラベル: 実際に描かれた文字の外接矩形が、自分の区画の内側か（区分名は区画の内側、費目は自分の区画の内側）
  const rects = Object.fromEntries(layout.rooms.map(r => [r.id, r]));
  const bad = [], boxes = [];
  for (const l of ov.labels()) {
    const g = ov.svg.querySelector(`[data-id="${CSS.escape(l.id)}"].t2d-link, [data-id="${CSS.escape(l.id)}"].t2d-label`);
    const texts = [...g.querySelectorAll('text')].map(t => t.getBoundingClientRect());  // 回転も反映される
    const L = Math.min(...texts.map(b => b.left)) - host.left, T = Math.min(...texts.map(b => b.top)) - host.top;
    const R = Math.max(...texts.map(b => b.right)) - host.left, B = Math.max(...texts.map(b => b.bottom)) - host.top;
    const r = rects[l.id];
    const [x0, y0] = ws(r.x0, r.y0), [x1, y1] = ws(r.x1, r.y1);
    const inside = L >= x0 - 0.5 && T >= y0 - 0.5 && R <= x1 + 0.5 && B <= y1 + 0.5;
    if (!inside) bad.push({ id: l.id, kind: 'outside', L, T, R, B, rect: [x0, y0, x1, y1] });
    // 見積もりの幅と実測の幅（見積もりが小さすぎないか）
    // （回した文字は、文字の流れる向き＝縦の長さで比べる）
    const est = l.rotated ? l.box.bottom - l.box.top : l.box.right - l.box.left, meas = l.rotated ? B - T : R - L;
    if (meas > est * 1.02 + 1) bad.push({ id: l.id, kind: 'wider-than-estimate', est, meas });
    boxes.push({ id: l.id, L, T, R, B, fs: l.fontSize, shape: l.shape });
  }
  let overlap = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.L < b.R && a.R > b.L && a.T < b.B && a.B > b.T) { overlap++; bad.push({ kind: 'overlap', a: a.id, b: b.id }); }
  }
  const links = [...ov.svg.querySelectorAll('a[href]')].length;
  return { rects: n, maxErr, labels: ov.labels().length, omitted: ov.omitted().length, overlap, links,
           minFont: Math.min(...boxes.map(b => b.fs)), bad };
}"""

fail = 0
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, size, q in SHOTS:
        w, h = SIZES[size]
        page = b.new_page(viewport={"width": w, "height": h})
        logs = []
        page.on("console", lambda m, logs=logs: logs.append((m.type, m.text)) if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e, logs=logs: logs.append(("pageerror", str(e))))
        page.on("requestfailed", lambda r, logs=logs: logs.append(("requestfailed", r.url)))
        page.on("response", lambda r, logs=logs: logs.append(("http", f"{r.status} {r.url}")) if r.status >= 400 else None)
        page.goto(BASE + q)
        page.wait_for_selector("body[data-ready='1']", timeout=20000)
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / f"treemap2d-{name}.png"))
        res = page.evaluate(CHECK)
        print(f"{name} ({w}x{h}) console={logs or 'clean'}")
        print("   ", json.dumps({k: v for k, v in res.items() if k != 'bad'}, ensure_ascii=False))
        for bd in res["bad"][:12]:
            print("    BAD", json.dumps(bd, ensure_ascii=False))
        if logs or res["bad"] or res["maxErr"] > 0.5:
            fail += 1
        page.close()
    b.close()
sys.exit(1 if fail else 0)
