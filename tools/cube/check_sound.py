"""音（docs/cube/js/sound.js）の確認。耳では聴けない環境で、動作と数値を確かめる。

使い方（リポジトリ直下で）:
    python3 tools/cube/check_sound.py            # docs/ を自分で配信して確認する
    python3 tools/cube/check_sound.py --base http://localhost:8777/

調べること:
  1. 確認ページ docs/cube/dev/sound.html を Chromium で開き、コンソールのエラーがないこと。
     音は既定でオフ → ボタンのクリックで開始（AudioContext が running）→ 部屋の切り替え・各ボタン・音量・
     オフ／オン・ページが裏に回ったときの一時停止と再開が、例外なく動くこと。
  2. OfflineAudioContext で書き出し（renderOffline）、数値で確かめる：
     ピークと実効値、クリッピング、残響の長さ（Schroeder の積分から T20 → RT60）、周波数の重心、
     部屋の切り替えでの急な振幅の段差（10ms ごとの実効値の変化、隣り合う標本の差）。
  3. 結果：notes/screens/cube-sound-checks.json、図 notes/screens/cube-sound-*.png、
     聴く用の WAV notes/audio/cube-sound-{large,small,transition}.wav（各15秒）。
失敗があれば終了コード 1。
"""
import argparse, base64, contextlib, functools, http.server, json, pathlib, socketserver, sys, threading, wave

import numpy as np
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
SCREENS = ROOT / "notes" / "screens"
AUDIO = ROOT / "notes" / "audio"
SR = 48000

# 部屋（体積 m³、区分、金額 億円、寸法 [幅, 高さ, 奥行]）
PENSION = dict(volume=27 * 29 * 18, section="社会保障関係費", value=139012, size=[27, 29, 18])
RESERVE = dict(volume=9.6 * 10.2 * 10.2, section="予備費", value=10000, size=[9.6, 10.2, 10.2])
MEDIUM = dict(volume=2500, section="国債費", value=25000, size=[15, 12, 13.9])
SMALL = dict(volume=45.6, section="社会保障関係費", value=456, size=[3.2, 4.0, 3.56])
DEBT_L = dict(volume=9000, section="国債費", value=90000, size=[24, 20, 18.75])

SCENARIOS = {
    # 名前: (秒, 台本, 書き出しの設定)
    "large": (15, [[0, "enterRoom", PENSION, {"immediate": True}], [7.5, "walk", 12, 4.8], [13.0, "walked", 0.7]], {}),
    "medium": (15, [[0, "enterRoom", MEDIUM, {"immediate": True}], [7.5, "walk", 6, 2.4]], {}),
    "small": (15, [[0, "enterRoom", SMALL, {"immediate": True}], [7.5, "walk", 2.1, 0.9], [11.0, "walk", 1.4, 0.6]], {}),
    "transition": (15, [
        [0, "enterRoom", SMALL, {"immediate": True}],
        [1.5, "walk", 2.1, 0.9],
        [4.0, "hatchStart", {"duration": 1.6, "crossSection": True}],
        [4.8, "enterRoom", DEBT_L],          # 壁を通る瞬間に部屋を替える
        [5.6, "hatchEnd"],
        [6.5, "walk", 10, 4.0],
    ], {}),
    # 持続音だけ：部屋の切り替えで途切れや段差がないか
    "xfade_ambient": (14, [[0, "enterRoom", SMALL, {"immediate": True}], [5.0, "enterRoom", DEBT_L]], {}),
    "xfade_ambient_rev": (14, [[0, "enterRoom", PENSION, {"immediate": True}], [5.0, "enterRoom", SMALL]], {}),
    # 外へ出る・中へ戻る、上下
    "outside": (16, [[0, "enterRoom", RESERVE, {"immediate": True}], [3.0, "goOutside", 1.9], [9.5, "goInside", 1.9]], {}),
    "vertical": (10, [[0, "enterRoom", MEDIUM, {"immediate": True}], [2.0, "rise", "up", 2.2], [6.0, "rise", "down", 2.2]], {}),
}
# 残響の測定（持続音なし、単発のクリック）と、持続音の周波数の重心（効果音なし）
SIZES = [("小 45㎥", SMALL), ("予備費 1,000㎥", RESERVE), ("中 2,500㎥", MEDIUM), ("国債費 9,000㎥", DEBT_L), ("年金給付費 14,094㎥", PENSION)]


def serve(directory):
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    handler.log_message = lambda *a, **k: None
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}/"


RENDER_JS = """
async ([script, opts]) => {
  const { buffer, describes } = await window.__sound.renderOffline(script, opts);
  const out = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const a = buffer.getChannelData(c), u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    out.push(btoa(s));
  }
  return { ch: out, describes };
}
"""


def render(pg, script, duration, **opts):
    opts = dict({"duration": duration, "sampleRate": SR}, **opts)
    r = pg.evaluate(RENDER_JS, [script, opts])
    x = np.stack([np.frombuffer(base64.b64decode(c), dtype=np.float32) for c in r["ch"]])
    return x, r["describes"]


def db(x):
    return 20 * np.log10(max(float(x), 1e-12))


def win_rms(mono, ms):
    n = int(SR * ms / 1000)
    k = len(mono) // n
    return np.sqrt(np.mean(mono[: k * n].reshape(k, n) ** 2, axis=1) + 1e-20)


def level(x, t0=0.0, t1=None):
    seg = x[:, int(t0 * SR): (int(t1 * SR) if t1 else None)]
    return dict(peak_db=round(db(np.abs(seg).max()), 1), rms_db=round(db(np.sqrt(np.mean(seg ** 2))), 1),
                clipped=int((np.abs(seg) >= 0.999).sum()))


def centroid(x, t0, t1):
    m = x.mean(axis=0)[int(t0 * SR): int(t1 * SR)]
    f, ps = None, None
    n = 8192
    acc = np.zeros(n // 2 + 1)
    for i in range(0, len(m) - n, n // 2):
        acc += np.abs(np.fft.rfft(m[i: i + n] * np.hanning(n))) ** 2
    f = np.fft.rfftfreq(n, 1 / SR)
    return float((f * acc).sum() / acc.sum()), f, acc


def schroeder_rt(x):
    """Schroeder の逆積分から、-5dB〜-25dB の傾き（T20）で RT60 を見積もる。"""
    m = (x ** 2).sum(axis=0)
    i0 = int(np.argmax(m > m.max() * 1e-6))
    e = np.cumsum(m[i0:][::-1])[::-1]
    edc = 10 * np.log10(e / e[0] + 1e-30)
    t = np.arange(len(edc)) / SR
    sel = (edc <= -5) & (edc >= -25)
    if sel.sum() < 10:
        return None, t, edc
    slope = np.polyfit(t[sel], edc[sel], 1)[0]
    return float(-60 / slope), t, edc


def envelope(x, ms=50):
    return 20 * np.log10(win_rms(x.mean(axis=0), ms))


def hf_env(x, ms=5):
    """4kHz 以上だけを取り出した、短い窓の実効値（dB）。全体を通して濾波してから切り出す（切り出しの端の段差を拾わないため）。"""
    from scipy.signal import butter, sosfilt
    h = sosfilt(butter(4, 4000, "hp", fs=SR, output="sos"), x.mean(axis=0))
    return 20 * np.log10(win_rms(h, ms) + 1e-12)


def continuity(x, steady, change):
    """部屋の切り替えの区間 change を、定常の区間 steady（複数）と比べる。
    段差：50ms ごとの実効値の隣どうしの差の最大。途切れ：50ms 実効値の最小。クリック：4kHz 以上の 5ms 実効値の最大。"""
    from scipy.ndimage import median_filter
    e, h = envelope(x), hf_env(x)
    # クリック：4kHz 以上の 5ms 実効値が、前後 ±100ms の中央値より何 dB 飛び出すか（意図した風の音のような、ゆっくり増える音は拾わない）
    h = h - median_filter(h, size=41)
    sl = lambda arr, ms, t0, t1: arr[int(t0 * 1000 / ms): int(t1 * 1000 / ms)]
    st_step = max(float(np.abs(np.diff(sl(e, 50, *w))).max()) for w in steady)
    st_min = min(float(sl(e, 50, *w).min()) for w in steady)
    st_hf = max(float(sl(h, 5, *w).max()) for w in steady)
    c = sl(e, 50, *change)
    seg = x[:, int(change[0] * SR): int(change[1] * SR)]
    return dict(change_max_step_db=round(float(np.abs(np.diff(c)).max()), 2), steady_max_step_db=round(st_step, 2),
                change_min_rms_db=round(float(c.min()), 1), steady_min_rms_db=round(st_min, 1),
                change_hf_spike_db=round(float(sl(h, 5, *change).max()), 1), steady_hf_spike_db=round(st_hf, 1),
                change_max_sample_diff=round(float(np.abs(np.diff(seg, axis=1)).max()), 4))


def save_wav(path, x):
    path.parent.mkdir(parents=True, exist_ok=True)
    y = np.clip(x.T, -1, 1)
    # 書き出しの最後 30ms をなめらかに消す（WAV の終わりの段差を避ける）
    f = int(SR * 0.03)
    y[-f:] *= np.linspace(1, 0, f)[:, None]
    pcm = (y * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())


def plot_scenario(name, x, title, marks):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    for p in ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"]:
        if pathlib.Path(p).exists():
            font_manager.fontManager.addfont(p)
            plt.rcParams["font.family"] = font_manager.FontProperties(fname=p).get_name()
    m = x.mean(axis=0)
    t = np.arange(len(m)) / SR
    fig, (a1, a2) = plt.subplots(2, 1, figsize=(10, 5.6), sharex=True, gridspec_kw=dict(height_ratios=[1, 1.6]))
    a1.plot(t, x[0], lw=0.4, color="#3b5b8c", label="左")
    a1.plot(t, x[1], lw=0.4, color="#c8432b", alpha=0.6, label="右")
    a1.set_ylim(-0.5, 0.5); a1.set_ylabel("振幅（±1 で最大）")
    a1.axhline(0.25, color="#999", lw=0.6, ls=":"); a1.axhline(-0.25, color="#999", lw=0.6, ls=":")
    a1.legend(loc="upper right", fontsize=8, frameon=False)
    a1.set_title(title, fontsize=11, loc="left")
    for tt, lab in marks:
        for a in (a1, a2):
            a.axvline(tt, color="#555", lw=0.7, ls="--")
        a1.text(tt, 0.46, " " + lab, fontsize=8, va="top", color="#333")
    a2.specgram(m, NFFT=4096, Fs=SR, noverlap=3072, cmap="magma", vmin=-150, vmax=-50)
    a2.set_yscale("symlog", linthresh=100); a2.set_ylim(30, 8000)
    a2.set_ylabel("周波数（Hz）"); a2.set_xlabel("時間（秒）")
    fig.tight_layout()
    fig.savefig(SCREENS / f"cube-sound-{name}.png", dpi=110)
    plt.close(fig)


def plot_summary(rows, spectra):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, (a1, a2, a3) = plt.subplots(1, 3, figsize=(13, 4))
    v = [r["volume"] for r in rows]
    a1.plot(v, [r["rt_expected"] for r in rows], "o-", color="#999", label="設計（Sabine、上限5秒）")
    a1.plot(v, [r["rt_measured"] for r in rows], "s", color="#c8432b", label="書き出しから測定（T20）")
    a1.set_xscale("log"); a1.set_xlabel("部屋の体積（㎥）"); a1.set_ylabel("残響 RT60（秒）"); a1.legend(fontsize=8, frameon=False)
    a1.set_title("残響の長さ", fontsize=11, loc="left")
    a2.plot(v, [r["centroid_hz"] for r in rows], "o-", color="#3b5b8c")
    a2.set_xscale("log"); a2.set_xlabel("部屋の体積（㎥）"); a2.set_ylabel("周波数の重心（Hz）")
    a2.set_title("持続音の周波数の重心", fontsize=11, loc="left")
    for (lab, f, acc), c in zip(spectra, ["#c8432b", "#d98b3a", "#6a9a4a", "#3b8c8c", "#3b5b8c"]):
        a3.plot(f, 10 * np.log10(acc / acc.max() + 1e-12), lw=0.9, color=c, label=lab)
    a3.set_xscale("log"); a3.set_xlim(30, 4000); a3.set_ylim(-60, 2)
    a3.set_xlabel("周波数（Hz）"); a3.set_ylabel("相対レベル（dB）"); a3.legend(fontsize=7, frameon=False)
    a3.set_title("持続音のスペクトル（区分は部屋ごとに異なる）", fontsize=11, loc="left")
    fig.tight_layout()
    fig.savefig(SCREENS / "cube-sound-summary.png", dpi=110)
    plt.close(fig)


def page_checks(pg, base, logs, results):
    """確認ページの操作（実時間）。"""
    ok = True
    def check(name, cond, detail=""):
        nonlocal ok
        results.append({"check": name, "ok": bool(cond), "detail": detail})
        ok &= bool(cond)

    pg.goto(base + "cube/dev/sound.html")
    pg.wait_for_function("window.__sound !== undefined")
    check("既定はオフ", pg.evaluate("!window.__sound.isOn() && window.__sound._engine() === null"))
    check("オフの間は AudioContext を作らない", pg.evaluate("window.__sound._engine() === null"))
    # オフのまま操作しても例外が出ない
    for b in ["#step1", "#walk5", "#hatch", "#up", "#outBtn", "#inBtn"]:
        pg.click(b)
    pg.click("#soundBtn")
    pg.wait_for_function("window.__sound.isOn()")
    pg.wait_for_timeout(500)
    st = pg.evaluate("window.__sound._engine().ctx.state")
    check("ボタンのクリックで開始（running）", st == "running", st)
    check("ボタンの aria-pressed", pg.get_attribute("#soundBtn", "aria-pressed") == "true")
    # 部屋の切り替え
    for p in ["pension", "small", "reserve"]:
        pg.click(f"[data-preset={p}]"); pg.wait_for_timeout(300)
    pg.select_option("#section", "国債費"); pg.wait_for_timeout(200)
    # スライダー（体積）を動かす
    box = pg.locator("#volume").bounding_box()
    pg.mouse.click(box["x"] + box["width"] * 0.85, box["y"] + box["height"] / 2); pg.wait_for_timeout(400)
    d = pg.evaluate("window.__sound.describe()")
    check("体積のスライダーで部屋が変わる", d and d["volume"] > 3000, f"{d and round(d['volume'])}㎥, RT {d and round(d['rt'], 2)}秒")
    # 各ボタン
    for b in ["#step1", "#walk5", "#walk15", "#hatch", "#hatchX", "#up", "#down", "#landBtn", "#outBtn", "#inBtn"]:
        pg.click(b); pg.wait_for_timeout(250)
    pg.wait_for_timeout(1500)
    # 音量
    pg.fill("#vol", "0.3"); pg.dispatch_event("#vol", "input")
    check("音量の変更", abs(pg.evaluate("window.__sound.getVolume()") - 0.3) < 1e-6)
    # ページが裏に回る → 一時停止、戻る → 再開
    pg.evaluate("""() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
                           document.dispatchEvent(new Event('visibilitychange')); }""")
    pg.wait_for_timeout(300)
    st_h = pg.evaluate("window.__sound._engine().ctx.state")
    pg.evaluate("""() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
                           document.dispatchEvent(new Event('visibilitychange')); }""")
    pg.wait_for_timeout(300)
    st_v = pg.evaluate("window.__sound._engine().ctx.state")
    check("裏に回ると一時停止、戻ると再開", st_h == "suspended" and st_v == "running", f"{st_h} → {st_v}")
    # オフ → オン
    pg.click("#soundBtn"); pg.wait_for_timeout(700)
    st_off = pg.evaluate("window.__sound._engine().ctx.state")
    check("オフで停止（suspended）", (not pg.evaluate("window.__sound.isOn()")) and st_off == "suspended", st_off)
    pg.click("#hatch"); pg.click("#walk5")  # オフの間の呼び出し
    pg.click("#soundBtn"); pg.wait_for_timeout(400)
    check("ふたたびオン", pg.evaluate("window.__sound.isOn()") and pg.evaluate("window.__sound._engine().ctx.state") == "running")
    check("状態を localStorage に保存", json.loads(pg.evaluate("localStorage.getItem('walk-in-treemap:sound')"))["on"] is True)
    # 動きを減らす設定でも使える
    pg.emulate_media(reduced_motion="reduce")
    pg.click("#hatchX"); pg.click("#walk5"); pg.wait_for_timeout(300)
    check("動きを減らす設定でも鳴る（オンのまま）", pg.evaluate("window.__sound.isOn()"))
    pg.wait_for_timeout(2000)
    pg.screenshot(path=str(SCREENS / "cube-sound-page.png"), full_page=True)
    # スマホの幅
    pg.set_viewport_size({"width": 390, "height": 844}); pg.wait_for_timeout(200)
    pg.screenshot(path=str(SCREENS / "cube-sound-page-phone.png"), full_page=True)
    pg.set_viewport_size({"width": 1100, "height": 900})
    check("コンソールのエラーなし", not logs, "; ".join(f"{a}: {b}" for a, b in logs[:5]))
    # 保存した「オン」を読み直す：開いただけでは鳴らない、最初の操作で開始
    pg.reload(); pg.wait_for_function("window.__sound !== undefined")
    pg.evaluate("window.__sound.armFromStorage()")
    pg.wait_for_timeout(200)
    check("再読み込み後、操作の前は鳴らない", not pg.evaluate("window.__sound.isOn()"))
    pg.mouse.click(5, 5); pg.wait_for_timeout(500)
    check("再読み込み後、最初の操作で開始", pg.evaluate("window.__sound.isOn()"))
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base")
    a = ap.parse_args()
    SCREENS.mkdir(parents=True, exist_ok=True); AUDIO.mkdir(parents=True, exist_ok=True)
    httpd = None
    base = a.base
    if not base:
        httpd, base = serve(ROOT / "docs")
    results, metrics, logs = [], {}, []
    ok = True
    with sync_playwright() as p:
        br = p.chromium.launch()
        pg = br.new_page(viewport={"width": 1100, "height": 900})
        pg.on("console", lambda m: logs.append((m.type, m.text)) if m.type in ("error", "warning") else None)
        pg.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
        ok &= page_checks(pg, base, logs, results)

        def check(name, cond, detail=""):
            nonlocal ok
            results.append({"check": name, "ok": bool(cond), "detail": detail})
            ok &= bool(cond)

        # --- 書き出し
        rendered = {}
        for name, (dur, script, opts) in SCENARIOS.items():
            x, desc = render(pg, script, dur, **opts)
            rendered[name] = x
            lv = level(x, 0.5)
            metrics[name] = dict(level=lv, describes=[{k: (round(v, 3) if isinstance(v, float) else v) for k, v in d.items() if k != "voices"} for d in desc if d])
            check(f"{name}: クリッピングなし", lv["clipped"] == 0, str(lv))
            check(f"{name}: ピーク -6dBFS 以下", lv["peak_db"] <= -6, str(lv))
        # 持続音の実効値（効果音のない区間）
        for name, t0, t1 in [("large", 2, 7), ("medium", 2, 7), ("small", 2, 7)]:
            lv = level(rendered[name], t0, t1)
            metrics[name]["ambient_only"] = lv
            check(f"{name}: 持続音の実効値が控えめ（-42〜-24 dBFS）", -42 <= lv["rms_db"] <= -24, str(lv))
        # 部屋の切り替え：段差・途切れ・クリック（切り替えの区間を、前後の定常の区間と比べる）
        for name, steady, change in [("xfade_ambient", [(1.5, 4.9), (10.0, 13.8)], (4.9, 10.0)),
                                     ("xfade_ambient_rev", [(1.5, 4.9), (10.0, 13.8)], (4.9, 10.0)),
                                     ("outside", [(1.0, 2.9), (7.0, 9.4), (14.0, 15.9)], (2.9, 14.0))]:
            j = continuity(rendered[name], steady, change)
            metrics[name]["continuity"] = j
            check(f"{name}: 切り替えの段差が定常の揺れ +1dB 以内", j["change_max_step_db"] <= j["steady_max_step_db"] + 1, str(j))
            check(f"{name}: 途切れない（切り替え中の最小が定常の最小 -3dB 以上）", j["change_min_rms_db"] >= j["steady_min_rms_db"] - 3, str(j))
            check(f"{name}: クリックなし（4kHz 以上の 5ms 実効値の飛び出しが定常 +6dB 以内）", j["change_hf_spike_db"] <= j["steady_hf_spike_db"] + 6, str(j))
        # ハッチを含む場面：意図した音（ゴトン・足音）以外の跳びがないか、ピークの位置と大きさを記録
        x = rendered["transition"]
        pk = np.abs(x).max(axis=0)
        e = envelope(x)
        metrics["transition"]["peaks"] = [dict(t=round(i * 0.05, 2), rms_db=round(float(e[i]), 1)) for i in np.argsort(e)[-4:][::-1]]
        metrics["transition"]["peak_at_s"] = round(float(np.argmax(pk) / SR), 3)
        check("transition: ハッチの音のピーク -12dBFS 以下", metrics["transition"]["level"]["peak_db"] <= -12, str(metrics["transition"]["level"]))

        # 残響の長さと周波数の重心
        rows, spectra = [], []
        for lab, room in SIZES:
            exp = pg.evaluate("(r) => window.__sound.roomParams(r)", room)
            rt_dur = exp["rt"] + exp["predelay"] + 1.0
            x, _ = render(pg, [[0, "enterRoom", room, {"immediate": True}], [0.2, "probe"]], rt_dur + 0.3, ambient=False)
            rt, _, _ = schroeder_rt(x[:, int(0.2 * SR):])
            y, _ = render(pg, [[0, "enterRoom", room, {"immediate": True}]], 8)
            c, f, acc = centroid(y, 2, 8)
            rows.append(dict(room=lab, volume=round(room["volume"]), rt_expected=round(exp["rt"], 2), rt_sabine=round(exp["rtSabine"], 2),
                             rt_measured=round(rt, 2) if rt else None, centroid_hz=round(c), center_hz=round(exp["center"]),
                             ambient_rms_db=level(y, 2, 8)["rms_db"], wet=round(exp["wet"], 2)))
            spectra.append((lab, f, acc))
        metrics["sizes"] = rows
        rts = [r["rt_measured"] for r in rows]
        cents = [r["centroid_hz"] for r in rows]
        check("残響：測定値が設計の ±20% 以内", all(r["rt_measured"] and abs(r["rt_measured"] / r["rt_expected"] - 1) <= 0.2 for r in rows),
              ", ".join(f"{r['room']} {r['rt_measured']}/{r['rt_expected']}" for r in rows))
        check("残響：体積が大きいほど長い", all(b > a for a, b in zip(rts, rts[1:])), str(rts))
        check("周波数の重心：体積が大きいほど低い", all(b < a for a, b in zip(cents, cents[1:])), str(cents))
        # 区分の違い：同じ体積で区分を変えると、音の高さの集まり（音名のヒストグラム）が変わる
        # 区分の違い：音のある成分（周囲より 15dB 以上高い周波数のピーク）を音名ごとに集計し、音名の分布の類似度（余弦）で比べる
        from scipy.ndimage import median_filter
        def chroma(x):
            m = x.mean(axis=0)[2 * SR: 8 * SR]
            n = 2 ** 18
            acc = np.abs(np.fft.rfft(m * np.hanning(len(m)), n)) ** 2
            f = np.fft.rfftfreq(n, 1 / SR)
            sel = (f > 50) & (f < 1500)
            f, acc = f[sel], acc[sel]
            ld = 10 * np.log10(acc + 1e-30)
            tonal = ld - median_filter(ld, size=301) > 15
            pc = (np.round(12 * np.log2(f / 65.406)) % 12).astype(int)
            h = np.bincount(pc[tonal], weights=acc[tonal], minlength=12)
            return h / np.linalg.norm(h)
        secs = ["社会保障関係費", "国債費", "地方交付税交付金等", "防衛関係費"]
        ch1, ch4 = {}, {}
        for s_ in secs:
            ch1[s_] = chroma(render(pg, [[0, "enterRoom", dict(volume=1000, section=s_), {"immediate": True}]], 8)[0])
            ch4[s_] = chroma(render(pg, [[0, "enterRoom", dict(volume=6000, section=s_), {"immediate": True}]], 8)[0])
        same = {s_: round(float(ch1[s_] @ ch4[s_]), 3) for s_ in secs}
        diffs = {f"{a_}×{b_}": round(float(ch1[a_] @ ch1[b_]), 3) for i, a_ in enumerate(secs) for b_ in secs[i + 1:]}
        names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
        top = {s_: [names[k] for k in np.argsort(ch1[s_])[::-1][:4]] for s_ in secs}
        metrics["section_similarity"] = dict(same_section_1000_vs_6000=same, different_sections_1000=diffs, strongest_pitch_classes_1000=top)
        check("区分：同じ区分（1,000㎥と6,000㎥）の音名の類似度が、大きい4区分どうしのどの組よりも高い",
              min(same.values()) > max(diffs.values()), f"同じ区分の最小 {min(same.values()):.3f} / 別の区分の最大 {max(diffs.values()):.3f}")
        br.close()
    if httpd:
        httpd.shutdown()

    # 図と WAV
    plot_scenario("large", rendered["large"], "大きい部屋：年金給付費（14,094㎥、RT60 4.2秒）。7.5秒から12m 歩く", [(7.5, "歩く")])
    plot_scenario("medium", rendered["medium"], "中くらいの部屋（2,500㎥、国債費）。7.5秒から6m 歩く", [(7.5, "歩く")])
    plot_scenario("small", rendered["small"], "小さい部屋（45.6㎥、社会保障関係費）。7.5秒と11秒に数歩", [(7.5, "歩く"), (11, "歩く")])
    plot_scenario("transition", rendered["transition"], "部屋を移る：小さい部屋（社会保障）→ ハッチ → 国債費の大きい部屋（9,000㎥）", [(1.5, "歩く"), (4.0, "ハッチ"), (4.8, "壁"), (6.5, "歩く")])
    plot_scenario("xfade", rendered["xfade_ambient"], "持続音だけ：5秒で小さい部屋 → 大きい部屋（4秒の移り変わり）", [(5.0, "部屋を替える")])
    plot_scenario("outside", rendered["outside"], "予備費 → 外へ出る（3秒）→ 中へ戻る（9.5秒）", [(3, "外へ"), (9.5, "中へ")])
    plot_scenario("vertical", rendered["vertical"], "上へ浮かび上がる（2秒）・下へ降りる（6秒）", [(2, "上へ"), (6, "下へ")])
    plot_summary(rows, spectra)
    save_wav(AUDIO / "cube-sound-large.wav", rendered["large"])
    save_wav(AUDIO / "cube-sound-small.wav", rendered["small"])
    save_wav(AUDIO / "cube-sound-transition.wav", rendered["transition"])

    out = dict(ok=bool(ok), checks=results, metrics=metrics)
    (SCREENS / "cube-sound-checks.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    for r in results:
        print(("OK  " if r["ok"] else "NG  ") + r["check"] + (f"  [{r['detail']}]" if r["detail"] else ""))
    print("\n部屋の大きさ:")
    for r in rows:
        print("  ", r)
    print("区分:", metrics["section_similarity"])
    for n in ["large", "medium", "small", "transition", "xfade_ambient", "xfade_ambient_rev", "outside", "vertical"]:
        print(n, metrics[n]["level"], metrics[n].get("ambient_only", ""), metrics[n].get("continuity", ""), metrics[n].get("peaks", ""))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
