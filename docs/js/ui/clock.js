// 再生時計。総時間を持ち、再生・一時停止・seek(t)・終端での停止を扱い、
// 時刻が変わるたびに登録された関数へ t（秒）を渡す。
//
// 設計の要点
// - 時刻は performance.now() の差分で進める（フレーム数では進めない）。
// - 1フレームで進める量には上限（maxStep）を付ける。長いフレーム落ちや
//   タブのスロットリングのあとでも、時刻が飛ばない。
// - ページが裏に回ったら一時停止する（pauseWhenHidden）。戻ってきても自動では再開しない。
//   音を入れたときに、音と画がずれたまま進むのを防ぐため。
// - 3D側は subscribe() で t を受け取って描くか、毎フレーム clock.time を読む。
//   どちらでも同じ値になる。描画はこの時計の外（呼ぶ側）の仕事。

/**
 * @param {object} opts
 * @param {number} opts.duration            総時間（秒）。0より大きい有限の数
 * @param {number} [opts.rate=1]            再生速度（試験用。通常は1）
 * @param {number} [opts.maxStep=0.25]      1回の更新で進める最大の秒数
 * @param {boolean} [opts.pauseWhenHidden=true]
 * @param {() => number} [opts.now]         ミリ秒の時刻（試験用に差し替え可）
 * @param {(cb: (ts:number)=>void) => any} [opts.raf]
 * @param {(id:any) => void} [opts.caf]
 */
export function createClock({
  duration,
  rate = 1,
  maxStep = 0.25,
  pauseWhenHidden = true,
  now = () => performance.now(),
  raf = (cb) => requestAnimationFrame(cb),
  caf = (id) => cancelAnimationFrame(id),
} = {}) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`createClock: duration は0より大きい有限の数にしてください（受け取った値: ${duration}）`);
  }

  let total = duration;
  let t = 0;
  let playing = false;
  let ended = false;
  let last = 0;          // 直前の更新のミリ秒
  let rafId = null;
  let destroyed = false;
  const timeFns = new Set();
  const stateFns = new Set();

  const clamp = (v) => Math.min(total, Math.max(0, v));

  function emitTime(reason) {
    for (const fn of [...timeFns]) fn(t, reason);
  }
  function emitState(reason) {
    const s = { playing, ended, reason };
    for (const fn of [...stateFns]) fn(s);
  }

  function frame() {
    rafId = null;
    if (!playing || destroyed) return;
    const stamp = now();
    const dt = Math.min(maxStep, Math.max(0, (stamp - last) / 1000));
    last = stamp;
    t += dt * rate;
    if (t >= total) {
      // 終端：時刻を総時間に固定して止める。最後の時刻も必ず購読側へ渡す
      t = total;
      playing = false;
      ended = true;
      emitTime('end');
      emitState('end');
      return;
    }
    emitTime('tick');
    // 購読側の中で pause() された場合は再予約しない
    if (playing && rafId === null) rafId = raf(frame);
  }

  function play() {
    if (destroyed || playing) return;
    if (ended || t >= total) {
      t = 0;
      ended = false;
      emitTime('seek');
    }
    playing = true;
    last = now();
    emitState('play');
    if (rafId === null) rafId = raf(frame);
  }

  function pause(reason = 'pause') {
    if (!playing) return;
    playing = false;
    if (rafId !== null) { caf(rafId); rafId = null; }
    emitState(reason);
  }

  function seek(to) {
    if (destroyed) return;
    const v = Number(to);
    if (!Number.isFinite(v)) return;
    t = clamp(v);
    last = now();
    const wasEnded = ended;
    ended = t >= total;
    if (ended && playing) {
      playing = false;
      if (rafId !== null) { caf(rafId); rafId = null; }
      emitTime('seek');
      emitState('end');
      return;
    }
    emitTime('seek');
    if (wasEnded !== ended) emitState('seek');
  }

  function onVisibility() {
    if (typeof document !== 'undefined' && document.hidden) pause('hidden');
  }
  if (pauseWhenHidden && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  return {
    get time() { return t; },
    get duration() { return total; },
    get playing() { return playing; },
    get ended() { return ended; },
    get rate() { return rate; },
    set rate(v) { if (Number.isFinite(v) && v > 0) rate = v; },

    play,
    pause,
    toggle() { if (playing) pause(); else play(); },
    seek,
    /** 現在位置から dt 秒ずらす（負で戻る） */
    seekBy(dt) { seek(t + dt); },

    /** 総時間を変える（タイムラインを読み込み終えたあとなど）。時刻は範囲内に収める */
    setDuration(d) {
      if (!Number.isFinite(d) || d <= 0) throw new RangeError('setDuration: 0より大きい有限の数にしてください');
      total = d;
      if (t > total) seek(total); else { ended = t >= total; emitTime('duration'); }
    },

    /**
     * 時刻が変わるたびに fn(t, reason) を呼ぶ。reason は 'tick' | 'seek' | 'end' | 'duration' | 'init'。
     * 登録直後に1回、現在の時刻で呼ぶ（既定）。戻り値は解除関数。
     */
    subscribe(fn, { immediate = true } = {}) {
      timeFns.add(fn);
      if (immediate) fn(t, 'init');
      return () => timeFns.delete(fn);
    },
    /** 再生状態が変わるたびに fn({playing, ended, reason}) を呼ぶ。reason: 'play'|'pause'|'hidden'|'end'|'seek'|'scrub'。解除関数を返す */
    onState(fn, { immediate = true } = {}) {
      stateFns.add(fn);
      if (immediate) fn({ playing, ended, reason: 'init' });
      return () => stateFns.delete(fn);
    },

    destroy() {
      destroyed = true;
      playing = false;
      if (rafId !== null) { caf(rafId); rafId = null; }
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      timeFns.clear();
      stateFns.clear();
    },
  };
}
