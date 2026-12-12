"""3D空間の文字の確認画像を撮る。順路の14部屋の入口の目線、大広間、スマホ縦長、外部通信と console の検査。
使い方: python3 -I notes/screens/labels-capture.py    （docs/ を自動で :8765 に配信する）
出力: notes/screens/labels-room-NN.png、labels-14rooms.png（一覧）、labels-hall-*.png、labels-phone-*.png
"""
import json, sys, pathlib, subprocess, time
from urllib.parse import quote
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont

HERE = pathlib.Path(__file__).resolve().parent
DOCS = HERE.parents[1] / 'docs'
tl = json.loads((DOCS / 'data/timeline.json').read_text())
ROOMS = tl['route']
JOBS = []
for i, r in enumerate(ROOMS):
    JOBS.append((f'labels-room-{i+1:02d}', 'room=' + quote(r, safe=''), 1280, 720, True))
JOBS += [
    ('labels-hall-shakai', 'room=' + quote('社会保障関係費/保健衛生対策費', safe='') + '&hud=0', 1280, 720, False),
    ('labels-hall-kokusai', 'room=' + quote('国債費/利子及割引料', safe='') + '&hud=0', 1280, 720, False),
    ('labels-hall-chiho', 'room=' + quote('地方交付税交付金等/地方特例交付金', safe='') + '&hud=0', 1280, 720, False),
    ('labels-phone-1', 'room=' + quote('社会保障関係費/少子化対策費', safe=''), 390, 844, False),
    ('labels-phone-2', 'room=' + quote('国債費/債務償還費', safe=''), 390, 844, False),
    ('labels-phone-3', 'room=' + quote('地方交付税交付金等/地方交付税交付金', safe=''), 390, 844, False),
    ('labels-phone-4', 'room=' + quote('中小企業対策費', safe=''), 390, 844, False),
]
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '--bind', '127.0.0.1'], cwd=DOCS, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
time.sleep(1)
bad = 0
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        for name, qs, w, h, _ in JOBS:
            page = b.new_page(viewport={'width': w, 'height': h})
            logs, reqs = [], []
            page.on('console', lambda m, l=logs: l.append((m.type, m.text)) if m.type in ('error', 'warning') and 'GPU stall' not in m.text else None)
            page.on('pageerror', lambda e, l=logs: l.append(('pageerror', str(e))))
            page.on('requestfailed', lambda r, l=logs: l.append(('requestfailed', r.url)))
            page.on('request', lambda r, rq=reqs: rq.append(r.url))
            page.goto('http://127.0.0.1:8765/dev/labels.html?still=1&wall2=1.1&' + qs)
            page.wait_for_selector("body[data-ready='1'], body[data-error='1']", state='attached', timeout=240000)
            page.screenshot(path=str(HERE / f'{name}.png'))
            ext = [u for u in reqs if not u.startswith('http://127.0.0.1:8765') and not u.startswith(('blob:', 'data:'))]
            errs = [l for l in logs if l[0] != 'warning']
            print(name, 'external:', ext, 'console:', logs[:3])
            bad += len(ext) + len(errs)
            page.close()
        b.close()
finally:
    srv.terminate()
# 一覧（4列）
th = [Image.open(HERE / f'labels-room-{i+1:02d}.png').resize((640, 360)) for i in range(len(ROOMS))]
cols = 3; rows = (len(th) + cols - 1) // cols
sheet = Image.new('RGB', (cols * 640, rows * 380), 'white')
d = ImageDraw.Draw(sheet)
try: f = ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', 16)
except Exception: f = None
for i, im in enumerate(th):
    x, y = (i % cols) * 640, (i // cols) * 380
    sheet.paste(im, (x, y + 20)); d.text((x + 4, y + 1), f'{i+1}. {ROOMS[i]}', fill='black', font=f)
sheet.save(HERE / 'labels-14rooms.png')
print('bad', bad)
sys.exit(1 if bad else 0)
