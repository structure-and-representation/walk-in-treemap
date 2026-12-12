"""docs/flat/dev/player.html の動作確認（Python版Playwright）。

使い方（リポジトリ直下で）:
    python3 -m http.server 8765 --directory docs &
    python3 tools/ui/check_player.py            # 動作確認だけ
    python3 tools/ui/check_player.py --shots    # あわせて notes/screens/ui-*.png を撮る

プログラムで確かめる項目と、撮影だけの項目（目で見て確かめる）を分けている。
"""
import json
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:8765/flat/dev/player.html'
ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / 'notes' / 'screens'
want_shots = '--shots' in sys.argv

results = []
def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('ok   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))

def tnow(page):
    return page.evaluate('__dev.clock.time')

def caption(page):
    return page.evaluate("document.querySelector('.wit-caption').textContent")

def new_page(browser, query='', **ctx):
    errors = []
    context = browser.new_context(**ctx)
    page = context.new_page()
    page.on('console', lambda m: errors.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    page.on('requestfailed', lambda r: errors.append(f'requestfailed: {r.url}'))
    page.goto(BASE + query)
    page.wait_for_selector('.wit-start-btn')
    return context, page, errors

def start(page):
    page.click('.wit-start-btn')

def slider_box(page):
    return page.locator('.seek').bounding_box()

with sync_playwright() as p:
    browser = p.chromium.launch()

    # ---------------- 開始画面・再生・一時停止 ----------------
    ctx, page, errors = new_page(browser, viewport={'width': 1280, 'height': 720})
    check('開始画面が出ている（再生前は止まっている）',
          page.locator('.wit-start').is_visible() and not page.evaluate('__dev.clock.playing'))
    check('開始画面に作品名と説明と「はじめる」', 'walk-in-treemap' in page.inner_text('.wit-start-title')
          and len(page.inner_text('.wit-start-desc')) > 20 and page.inner_text('.wit-start-btn') == 'はじめる')
    check('動きを減らす設定でなければ注意書きは出ない', not page.locator('.wit-start-note').is_visible())
    if want_shots:
        page.screenshot(path=str(SHOTS / 'ui-start-1280x720.png'))
    check('Enterで「はじめる」を押せる（初期フォーカス）', page.evaluate("document.activeElement.className") == 'wit-start-btn')
    start(page)
    check('はじめる→onStartが1回呼ばれる', page.evaluate('window.__startCalls') == 1)
    check('はじめる→開始画面が消え、再生が始まる',
          not page.locator('.wit-start').is_visible() and page.evaluate('__dev.clock.playing'))
    page.wait_for_timeout(600)
    t1 = tnow(page)
    check('時刻が進む', 0.3 < t1 < 1.2, f't={t1:.2f}')
    bgcolor = page.evaluate("getComputedStyle(document.getElementById('bg')).backgroundColor")
    page.wait_for_timeout(600)
    check('背景の色が時刻に応じて変わる',
          bgcolor != page.evaluate("getComputedStyle(document.getElementById('bg')).backgroundColor"))
    check('再生中は「一時停止」ボタン', page.get_attribute('.wit-play', 'aria-label') == '一時停止')

    page.click('.wit-play')
    t2 = tnow(page)
    page.wait_for_timeout(500)
    check('一時停止で止まる', abs(tnow(page) - t2) < 1e-9 and not page.evaluate('__dev.clock.playing'))
    check('停止中は「再生」ボタン', page.get_attribute('.wit-play', 'aria-label') == '再生')
    page.click('.wit-play')
    page.wait_for_timeout(400)
    check('もう一度押すと続きから進む', tnow(page) > t2 + 0.2)
    page.click('.wit-play')   # 止めておく

    # ---------------- シーク（クリック）と字幕 ----------------
    cues = page.evaluate('__dev.player.subtitles.cues')
    def expected(t):
        hits = [c for c in cues if c['start'] <= t < c['end']]
        return hits[-1]['text'] if hits else ''
    box = slider_box(page)
    bad = []
    for frac in (0.04, 0.2, 0.33, 0.5, 0.62, 0.8, 0.97):
        x = box['x'] + 10 + (box['width'] - 20) * frac       # つまみの中心はトラックの両端から10pxの内側を動く
        page.mouse.click(x, box['y'] + box['height'] / 2)
        t = tnow(page)
        if abs(t - 60 * frac) > 1.2 or caption(page) != expected(t):
            bad.append((frac, round(t, 2), caption(page)))
    check('シークバーのクリックでその時刻へ飛び、字幕が正しい（7点）', not bad, str(bad))
    check('クリックでのシークのあとも停止のまま', not page.evaluate('__dev.clock.playing'))

    # 字幕の決定性：クロック経由のシークでも、前後どちらからでも同じ
    bad = []
    for t in (0, 7.99, 8, 16.99, 17, 25.99, 26, 33.99, 34, 45.99, 46, 52.99, 53, 59.99, 60, 20, 5, 30, 50):
        page.evaluate(f'__dev.clock.seek({t})')
        if caption(page) != expected(t):
            bad.append((t, caption(page)))
    check('境界を含む19点のシークで字幕が一致（前後どちらから来ても同じ）', not bad, str(bad))

    # ---------------- つまみのドラッグ ----------------
    page.evaluate('__dev.clock.seek(10)')
    page.click('.wit-play')                      # 再生中にする
    page.wait_for_timeout(200)
    box = slider_box(page)
    cur = tnow(page)
    thumb_x = box['x'] + 10 + (box['width'] - 20) * (cur / 60)
    page.mouse.move(thumb_x, box['y'] + box['height'] / 2)
    page.mouse.down()
    check('つまみを押すと一時停止する（ドラッグ中は進まない）', not page.evaluate('__dev.clock.playing'))
    check('ドラッグ中も再生ボタンは「一時停止」のまま（見た目は再生中）', page.get_attribute('.wit-play', 'aria-label') == '一時停止')
    page.mouse.move(box['x'] + 10 + (box['width'] - 20) * 0.75, box['y'] + box['height'] / 2, steps=8)
    td = tnow(page)
    check('ドラッグで時刻が動く', abs(td - 45) < 1.5, f't={td:.2f}')
    page.mouse.up()
    page.wait_for_timeout(300)
    check('離すと、再生中だったので再開する', page.evaluate('__dev.clock.playing') and tnow(page) > td + 0.1)
    page.click('.wit-play')

    # ---------------- キーボード ----------------
    page.evaluate('__dev.clock.seek(20)')
    page.locator('body').click(position={'x': 640, 'y': 200})   # 操作部の外（フォーカスをbodyへ）
    page.keyboard.press('Space')
    check('スペースで再生', page.evaluate('__dev.clock.playing'))
    page.keyboard.press('Space')
    check('スペースで一時停止', not page.evaluate('__dev.clock.playing'))
    t0 = tnow(page)
    page.keyboard.press('ArrowRight')
    check('→で+5秒', abs(tnow(page) - (t0 + 5)) < 1e-6, f'{t0:.2f}→{tnow(page):.2f}')
    page.keyboard.press('ArrowLeft'); page.keyboard.press('ArrowLeft')
    check('←で−5秒（2回で−10秒）', abs(tnow(page) - (t0 - 5)) < 1e-6)
    page.evaluate('__dev.clock.seek(2)'); page.keyboard.press('ArrowLeft')
    check('←は0秒で止まる', tnow(page) == 0)
    page.evaluate('__dev.clock.seek(58)'); page.keyboard.press('ArrowRight')
    check('→は終端で止まる', tnow(page) == 60 and page.evaluate('__dev.clock.ended'))
    page.evaluate('__dev.clock.seek(10)')
    # ボタンにフォーカスがあるときのスペースは、そのボタンの操作（二重に切り替わらない）
    page.focus('.wit-play'); page.keyboard.press('Space')
    check('再生ボタンにフォーカスしてスペース→1回だけ切り替わる', page.evaluate('__dev.clock.playing'))
    page.keyboard.press('Space')
    check('もう一度スペース→止まる', not page.evaluate('__dev.clock.playing'))
    # つまみにフォーカスがあるとき
    page.focus('.seek'); page.evaluate('__dev.clock.seek(10)')
    page.keyboard.press('ArrowRight')
    check('つまみにフォーカス中の→も+5秒（標準の0.01秒刻みにならない）', abs(tnow(page) - 15) < 1e-6, f't={tnow(page):.3f}')
    page.keyboard.press('Space')
    check('つまみにフォーカス中のスペースで再生', page.evaluate('__dev.clock.playing'))
    page.keyboard.press('Space')
    page.keyboard.press('ArrowDown')
    check('つまみにフォーカス中の↓は−5秒', abs(tnow(page) - 10) < 0.3, f't={tnow(page):.3f}')

    # ---------------- aria ----------------
    check('シークバーに aria-label=時刻', page.get_attribute('.seek', 'aria-label') == '時刻')
    vt = page.get_attribute('.seek', 'aria-valuetext')
    check('aria-valuetext に分秒と全体の長さ', vt and '全体' in vt and '秒' in vt, vt)
    check('字幕は role=status・aria-live=polite・aria-atomic',
          page.evaluate("(()=>{const e=document.querySelector('.wit-caption');return e.getAttribute('role')==='status'&&e.getAttribute('aria-live')==='polite'&&e.getAttribute('aria-atomic')==='true'})()"))

    # ---------------- 「いまいる部屋」の段落 ----------------
    muts = page.evaluate("""() => new Promise((resolve) => {
      const r = document.querySelector('.wit-room'); let n = 0;
      new MutationObserver((m) => { n += m.length; }).observe(r, { childList: true, characterData: true, subtree: true });
      const s = __dev.player.subtitles;
      s.setRoom('いまいる部屋：A'); s.setRoom('いまいる部屋：A'); s.setRoom('いまいる部屋：A');
      s.setRoom('いまいる部屋：B'); s.setRoom('いまいる部屋：B');
      setTimeout(() => resolve({ n, text: r.textContent }), 50);
    })""")
    check('いまいる部屋は、変わったときだけ更新される（5回呼んで2回の更新）', muts['n'] == 2 and muts['text'].endswith('B'), str(muts))
    check('いまいる部屋の段落は画面外（sr-only）で aria-live=polite',
          page.evaluate("(()=>{const e=document.querySelector('.wit-room');return e.classList.contains('wit-sr-only')&&e.getAttribute('aria-live')==='polite'&&e.getBoundingClientRect().width<=1})()"))

    # ---------------- 文字サイズ ----------------
    page.evaluate('__dev.clock.seek(20)')
    fs0 = page.evaluate("parseFloat(getComputedStyle(document.querySelector('.wit-caption')).fontSize)")
    page.click('.wit-capsize-larger'); page.click('.wit-capsize-larger')
    fs1 = page.evaluate("parseFloat(getComputedStyle(document.querySelector('.wit-caption')).fontSize)")
    check('A＋2回で字幕が1.4倍になる', abs(fs1 / fs0 - 1.4) < 0.02, f'{fs0:.1f}px→{fs1:.1f}px')
    check('文字サイズを localStorage に覚える', page.evaluate("localStorage.getItem('walk-in-treemap.captionScale')") == '1.4')
    for _ in range(3): page.click('.wit-capsize-smaller')
    check('A−で下限0.8倍、下限でボタンが無効になる', page.evaluate('__dev.player.subtitles.scale') == 0.8 and page.is_disabled('.wit-capsize-smaller'))
    page.click('.wit-capsize-larger')
    page.click('.wit-capsize-larger')   # 1.2 に
    page.reload(); page.wait_for_selector('.wit-start-btn')
    check('再読み込みしても文字サイズが残る', page.evaluate('__dev.player.subtitles.scale') == 1.2)
    page.evaluate("localStorage.removeItem('walk-in-treemap.captionScale')")

    check('コンソールエラー・警告なし（PC・操作一式）', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- 総時間の変更・字幕内の改行 ----------------
    ctx, page, errors = new_page(browser, viewport={'width': 1280, 'height': 720})
    start(page); page.click('.wit-play')
    page.evaluate('__dev.clock.setDuration(237)')
    check('setDuration で総時間の表示とシークバーの最大値が更新される',
          page.inner_text('.wit-time-dur') == '3:57' and page.get_attribute('.seek', 'max') == '237')
    page.evaluate("__dev.player.subtitles.setCues([{start:0,end:10,text:'一行目。\\n二行目。'}])")
    page.evaluate('__dev.clock.seek(1)')
    h = page.evaluate("(()=>{const e=document.querySelector('.wit-caption');const cs=getComputedStyle(e);return Math.round((e.getBoundingClientRect().height-parseFloat(cs.paddingTop)-parseFloat(cs.paddingBottom))/parseFloat(cs.lineHeight))})()")
    check('字幕の \\n が改行になる（2行）', h == 2, f'{h}行')
    check('コンソールエラーなし（総時間変更）', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- 終端での停止 ----------------
    ctx, page, errors = new_page(browser, '?duration=3', viewport={'width': 1280, 'height': 720})
    start(page)
    page.wait_for_timeout(3600)
    st = page.evaluate('({t:__dev.clock.time, p:__dev.clock.playing, e:__dev.clock.ended})')
    check('終端（3秒）で止まり、時刻が総時間に固定される', st['t'] == 3 and not st['p'] and st['e'], str(st))
    check('終端では再生ボタンが「最初からもう一度再生」', page.get_attribute('.wit-play', 'aria-label') == '最初からもう一度再生')
    check('終端のシークバーは右端', page.evaluate("document.querySelector('.seek').value") in ('3', '3.00'))
    check('終端の表示が 0:03 / 0:03', page.inner_text('.wit-time').replace('\n', '').replace(' ', '') == '0:03/0:03', page.inner_text('.wit-time'))
    page.wait_for_timeout(500)
    check('止まったあとは進まない', page.evaluate('__dev.clock.time') == 3)
    page.click('.wit-play')
    page.wait_for_timeout(300)
    st = page.evaluate('({t:__dev.clock.time, p:__dev.clock.playing, e:__dev.clock.ended})')
    check('終端で再生を押すと最初から再生する', st['p'] and 0 < st['t'] < 1, str(st))
    check('コンソールエラーなし（終端）', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- ページが裏に回る ----------------
    ctx, page, errors = new_page(browser, viewport={'width': 1280, 'height': 720})
    start(page)
    page.wait_for_timeout(500)
    page.evaluate("""() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange')); }""")
    th = tnow(page)
    check('裏に回ると一時停止する', not page.evaluate('__dev.clock.playing'))
    page.wait_for_timeout(1500)
    page.evaluate("""() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange')); }""")
    page.wait_for_timeout(300)
    check('戻っても時刻は飛ばず、自動では再開しない', abs(tnow(page) - th) < 1e-9 and not page.evaluate('__dev.clock.playing'))
    page.click('.wit-play')
    page.wait_for_timeout(300)
    check('再生を押すと、止まった時刻から進む', 0 < tnow(page) - th < 0.6, f'{th:.2f}→{tnow(page):.2f}')

    # ---------------- 薄くする表示 ----------------
    page.mouse.move(640, 300)
    page.wait_for_timeout(3600)
    op = page.evaluate("getComputedStyle(document.querySelector('.wit-controls')).opacity")
    check('再生中、操作がないと操作部が薄くなる', float(op) < 0.5 and page.evaluate("document.querySelector('.wit-ui').classList.contains('is-idle')"), f'opacity={op}')
    if want_shots:
        page.screenshot(path=str(SHOTS / 'ui-idle-1280x720.png'))
    page.mouse.move(700, 320)
    page.wait_for_timeout(600)
    op = page.evaluate("getComputedStyle(document.querySelector('.wit-controls')).opacity")
    check('マウスを動かすと濃く戻る', float(op) > 0.95, f'opacity={op}')
    page.click('.wit-play')                    # 一時停止
    page.mouse.move(640, 200)
    page.wait_for_timeout(3600)
    check('一時停止中は薄くならない', not page.evaluate("document.querySelector('.wit-ui').classList.contains('is-idle')"))
    page.click('.wit-play')                    # 再生
    page.mouse.move(640, 600)                  # 操作部の上にカーソルを置く
    box = page.locator('.wit-controls').bounding_box()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + 4)
    page.wait_for_timeout(3600)
    check('操作部の上にカーソルがあるあいだは薄くならない', not page.evaluate("document.querySelector('.wit-ui').classList.contains('is-idle')"))
    check('コンソールエラーなし（裏・薄く）', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- 動きを減らす設定 ----------------
    ctx, page, errors = new_page(browser, viewport={'width': 1280, 'height': 720}, reduced_motion='reduce')
    check('動きを減らす設定：開始画面にその旨が出る', page.locator('.wit-start-note').is_visible() and '動きを減らす' in page.inner_text('.wit-start-note'))
    if want_shots:
        page.screenshot(path=str(SHOTS / 'ui-start-reduced-1280x720.png'))
    start(page)
    page.wait_for_timeout(800)
    check('動きを減らす設定：「はじめる」のあとも自動再生しない（t=0のまま停止）',
          not page.evaluate('__dev.clock.playing') and tnow(page) == 0 and page.evaluate('__dev.player.reducedMotion'))
    check('動きを減らす設定：再生ボタンで始まる', (page.click('.wit-play') or True) and page.evaluate('__dev.clock.playing'))
    check('コンソールエラーなし（動きを減らす）', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- スマホ縦：字幕が2行以内 ----------------
    ctx, page, errors = new_page(browser, viewport={'width': 390, 'height': 844}, device_scale_factor=2,
                                 is_mobile=True, has_touch=True)
    start(page)
    page.click('.wit-play')                    # 止める
    lines_js = """() => { const e = document.querySelector('.wit-caption'); const cs = getComputedStyle(e);
      const lh = parseFloat(cs.lineHeight); const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      return { lines: Math.round((e.getBoundingClientRect().height - pad) / lh), width: e.getBoundingClientRect().width }; }"""
    page_cues = page.evaluate('__dev.player.subtitles.cues')
    over = []
    for c in page_cues:
        page.evaluate(f"__dev.clock.seek({(c['start'] + c['end']) / 2})")
        r = page.evaluate(lines_js)
        if r['lines'] > 2:
            over.append((c['text'], r['lines']))
    check('スマホ縦（390px）：仮の字幕6本がすべて2行以内', not over, str(over))
    # 台本案（shotlist.md）の長めの文でも確かめる
    stress = [
        'この作品では、1兆円を100平方メートルの床で表しています。',
        '地方交付税交付金等、20.9兆円。全国の自治体に配られるお金です。',
        '足もとの小さな区画は、国債の事務にかかる300億円。',
        '国債費、31.3兆円。借金の返済と、その利子です。',
        'この部屋を歩いて横切ると、20秒かかります。',
        '歩いてきたのは、122.3兆円の、一枚の地図でした。',
        '令和8年度 一般会計歳出（当初予算）　出典：財務省',
        '社会保障関係費、39.1兆円。予算のおよそ3分の1です。',
        '1兆円の部屋が、およそ21個入ります。',
    ]
    page.evaluate(f"__dev.player.subtitles.setCues({json.dumps([{'start': i * 10, 'end': i * 10 + 9, 'text': s} for i, s in enumerate(stress)], ensure_ascii=False)})")
    over = []; maxlines = 0
    for i, s in enumerate(stress):
        page.evaluate(f'__dev.clock.seek({i * 10 + 4})')
        r = page.evaluate(lines_js)
        maxlines = max(maxlines, r['lines'])
        if r['lines'] > 2: over.append((s, r['lines']))
    check('スマホ縦（390px）：台本案の長めの文9本も2行以内', not over, f'最大{maxlines}行 {over}')
    # もっと狭い幅（360px）
    page.set_viewport_size({'width': 360, 'height': 740})
    over = []
    for i, s in enumerate(stress):
        page.evaluate(f'__dev.clock.seek({i * 10 + 4})')
        r = page.evaluate(lines_js)
        if r['lines'] > 2: over.append((s, r['lines']))
    check('幅360pxでも台本案の9本が2行以内', not over, str(over))
    page.set_viewport_size({'width': 390, 'height': 844})

    # 文字サイズを最大にしたときの様子（情報）
    page.evaluate('__dev.player.subtitles.setScale(1.4, {save:false})')
    page.evaluate('__dev.clock.seek(24)')   # 'この作品では…' 相当の長さ
    page.evaluate(f"__dev.player.subtitles.setCues({json.dumps([{'start': 0, 'end': 60, 'text': stress[0]}], ensure_ascii=False)})")
    page.evaluate('__dev.clock.seek(5)')
    r = page.evaluate(lines_js)
    print(f'     （情報）文字サイズ1.4倍・幅390pxで30字の字幕は{r["lines"]}行')
    page.evaluate('__dev.player.subtitles.setScale(1, {save:false})')

    # タッチ：タップで再生・一時停止、ドラッグでシーク
    page.evaluate('__dev.clock.seek(0)')
    page.touchscreen.tap(*[v for v in (lambda b: (b['x'] + b['width'] / 2, b['y'] + b['height'] / 2))(page.locator('.wit-play').bounding_box())])
    check('スマホ：再生ボタンのタップで再生', page.evaluate('__dev.clock.playing'))
    page.touchscreen.tap(*[v for v in (lambda b: (b['x'] + b['width'] / 2, b['y'] + b['height'] / 2))(page.locator('.wit-play').bounding_box())])
    check('スマホ：もう一度タップで一時停止', not page.evaluate('__dev.clock.playing'))
    pb = page.locator('.wit-play').bounding_box()
    check('スマホ：再生ボタンが44px四方以上', pb['width'] >= 44 and pb['height'] >= 44, f"{pb['width']}x{pb['height']}")
    sb = slider_box(page)
    check('スマホ：シークバーのつかめる高さが44px以上', sb['height'] >= 44, f"{sb['height']}px")
    cdp = ctx.new_cdp_session(page)
    def touch(kind, x, y):
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [] if kind == 'touchEnd' else [{'x': x, 'y': y}]})
    page.evaluate('__dev.clock.seek(10)')
    sb = slider_box(page); y = sb['y'] + sb['height'] / 2
    x0 = sb['x'] + 10 + (sb['width'] - 20) * (10 / 60)
    touch('touchStart', x0, y)
    for k in range(1, 9):
        touch('touchMove', x0 + (sb['x'] + 10 + (sb['width'] - 20) * 0.7 - x0) * k / 8, y)
    touch('touchEnd', 0, 0)
    page.wait_for_timeout(200)
    check('スマホ：つまみを指でドラッグしてシークできる', abs(tnow(page) - 42) < 3, f't={tnow(page):.2f}')
    check('スマホ：ページがはみ出さない（横スクロールなし）',
          page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
    check('コンソールエラーなし（スマホ縦）', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- 撮影 ----------------
    if want_shots:
        def shot_scene(name, size, seek_t, mobile=False, extra=None, **kw):
            ctx, page, errors = new_page(browser, viewport=size, device_scale_factor=2, **({'is_mobile': True, 'has_touch': True} if mobile else {}))
            if name.startswith('ui-start'):
                page.screenshot(path=str(SHOTS / f'{name}.png'))
                ctx.close()
                return
            start(page)
            page.click('.wit-play')
            page.evaluate(f'__dev.clock.seek({seek_t})')
            if extra: extra(page)
            page.mouse.move(size['width'] / 2, size['height'] / 3)
            page.wait_for_timeout(150)
            page.screenshot(path=str(SHOTS / f'{name}.png'))
            # つまみとトラックの拡大（3倍）
            if name.endswith('playing-1280x720') or name.endswith('playing-390x844'):
                sb = page.locator('.seek').bounding_box()
                page.screenshot(path=str(SHOTS / f'{name}-slider-zoom.png'), clip={
                    'x': sb['x'], 'y': sb['y'] - 6, 'width': min(sb['width'], 360), 'height': sb['height'] + 12})
            assert not errors, errors
            ctx.close()
        shot_scene('ui-start-390x844', {'width': 390, 'height': 844}, 0, mobile=True)
        shot_scene('ui-playing-1280x720', {'width': 1280, 'height': 720}, 21)
        shot_scene('ui-playing-390x844', {'width': 390, 'height': 844}, 21, mobile=True)
        shot_scene('ui-playing-844x390', {'width': 844, 'height': 390}, 21, mobile=True)
        shot_scene('ui-longcue-390x844', {'width': 390, 'height': 844}, 49, mobile=True)
        shot_scene('ui-nocaption-1280x720', {'width': 1280, 'height': 720}, 30)
        shot_scene('ui-end-390x844', {'width': 390, 'height': 844}, 60, mobile=True)

    browser.close()

failed = [r for r in results if not r[1]]
print(f'\n{len(results) - len(failed)}/{len(results)} 通過')
sys.exit(1 if failed else 0)
