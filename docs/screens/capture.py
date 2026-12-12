"""3視点のスクリーンショットを撮る。使い方: python3 capture.py (site/ を :8765 で配信しておく)"""
import sys, pathlib
from playwright.sync_api import sync_playwright

BASE = "http://localhost:8765/"
OUT = pathlib.Path(__file__).parent
SHOTS = {
    "top.png": "?view=top&still=1",
    "eye-largest.png": "?view=eye&still=1",
    "eye-kokusaihi.png": "?view=eye&room=国債費&still=1",
}
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]

with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    bad = 0
    for name, q in SHOTS.items():
        page = b.new_page(viewport={"width": 1280, "height": 720})
        logs = []
        page.on("console", lambda m, logs=logs: logs.append((m.type, m.text)) if (m.type == "error" or (m.type == "warning" and "GPU stall" not in m.text)) else None)
        page.on("pageerror", lambda e, logs=logs: logs.append(("pageerror", str(e))))
        page.on("requestfailed", lambda r, logs=logs: logs.append(("requestfailed", r.url)))
        page.goto(BASE + q)
        page.wait_for_selector("body[data-ready='1'], body[data-error='1']", timeout=60000)
        page.screenshot(path=str(OUT / name))
        print(name, "console:", logs or "clean")
        bad += len(logs)
        page.close()
    b.close()
sys.exit(1 if bad else 0)
