#!/usr/bin/env python3
"""確認用ページを Chromium(ソフトウェアWebGL) で開き、視点ごとに1フレームだけ描画してPNGに保存する。
使い方: python3 -I shot.py [view ...]   (既定: 全視点)
"""
import json, os, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent
out = root / 'out'; out.mkdir(exist_ok=True)
views = sys.argv[1:] or ['near', 'oblique', 'far', 'small', 'occluded', 'top']
port = 8765
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(port), '--bind', '127.0.0.1'],
                       cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
                                    '--ignore-gpu-blocklist', '--enable-webgl'])
        page = b.new_page(viewport={'width': 1280, 'height': 720})
        reqs, logs = [], []
        page.on('request', lambda r: reqs.append(r.url))
        page.on('console', lambda m: logs.append(f'{m.type}: {m.text}'))
        page.on('pageerror', lambda e: logs.append(f'pageerror: {e}'))
        qs = os.environ.get('QS', 'sdf=128')
        page.goto(f'http://127.0.0.1:{port}/index.html?{qs}')
        page.wait_for_function('window.__ready === true', timeout=120000)
        print(json.dumps(page.evaluate('window.__info'), ensure_ascii=False))
        for v in views:
            page.evaluate(f'window.setView("{v}")')
            page.screenshot(path=str(out / (os.environ.get('PFX','') + f'{v}.png')))
            print('saved', out / (os.environ.get('PFX','') + f'{v}.png'))
        ext = [u for u in reqs if not u.startswith(f'http://127.0.0.1:{port}') and not u.startswith('blob:') and not u.startswith('data:')]
        print('external requests:', ext)
        print('console:', *logs, sep='\n  ')
        b.close()
finally:
    srv.terminate()
