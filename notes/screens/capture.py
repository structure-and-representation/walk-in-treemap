"""スクリーンショットを撮り、goto の検査をする。

使い方:
    cd docs && python3 -m http.server 8765   # 別の端末で
    python3 notes/screens/capture.py          # 既定の画をすべて撮る
    python3 notes/screens/capture.py top eye-start   # 名前を選んで撮る

GPU のない環境では Chromium のソフトウェア描画（SwiftShader）で WebGL を動かす。
?still=1 で 1 フレームだけ描画し、<body data-ready="1"> を待って撮る。
コンソールの error・pageerror・読み込み失敗があれば終了コード 1。warning は表示だけする。
"""
import json, sys, pathlib
from urllib.parse import quote
from playwright.sync_api import sync_playwright

BASE = "http://localhost:8765/flat/"
OUT = pathlib.Path(__file__).parent
q = lambda s: quote(s, safe="=&?/")
SHOTS = {
    "top": "?view=top&still=1",
    "eye-start": "?view=eye&still=1",  # 出発点の部屋（中小企業対策費）
    "eye-through-door": q("?view=eye&room=公共事業関係費/住宅都市環境整備事業費&still=1"),
    "eye-kokusaihi": q("?view=eye&room=国債費&still=1"),
    "eye-shakaihosho": q("?view=eye&room=社会保障関係費&still=1"),
    "eye-alcove": q("?view=eye&room=その他の事項経費/国会&still=1"),  # くぼみ（財務省に彫り込まれた7費目）を見る
    "eye-wall2-1.1": q("?view=eye&room=社会保障関係費&wall2=1.1&still=1"),
}
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]


def main(names):
    bad = 0
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        for name in names:
            page = b.new_page(viewport={"width": 1280, "height": 720})
            logs = []
            page.on("console", lambda m, logs=logs: logs.append((m.type, m.text)) if m.type in ("error", "warning") and "GPU stall" not in m.text else None)
            page.on("pageerror", lambda e, logs=logs: logs.append(("pageerror", str(e))))
            page.on("requestfailed", lambda r, logs=logs: logs.append(("requestfailed", r.url)))
            page.goto(BASE + SHOTS[name])
            page.wait_for_selector("body[data-ready='1'], body[data-error='1']", state="attached", timeout=120000)
            page.screenshot(path=str(OUT / f"{name}.png"))
            st = page.evaluate("() => { const s = __wit.state(); return { view: s.view, roomId: s.roomId, clearance: s.clearance, render: s.render }; }")
            errs = [l for l in logs if l[0] != "warning"]
            print(name, json.dumps(st, ensure_ascii=False))
            for l in logs:
                print("   ", l[0], l[1][:200])
            bad += len(errs)
            page.close()
        b.close()
    return bad


if __name__ == "__main__":
    names = sys.argv[1:] or list(SHOTS)
    sys.exit(1 if main(names) else 0)
