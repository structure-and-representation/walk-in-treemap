// 再生操作の画面部品：開始画面、再生・一時停止、経過時間、シークバー、字幕、キーボード操作。
// 時刻は clock.js（createClock）が持つ。この部品は時計を操作し、時計の通知を表示に写すだけ。
// 3Dの描画には触れない。使い方は notes/ui-integration.md を参照。

import { createSubtitles } from './subtitles.js';

const SKIP_SECONDS = 5;          // 左右の矢印で動かす秒数
const IDLE_MS = 3000;            // 操作がないとみなすまでの時間

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  play: 'M8 5.5v13l11-6.5z',
  pause: 'M7 5h3.6v14H7zM13.4 5H17v14h-3.6z',
  replay: 'M12 5V2L7 6.5 12 11V8a5 5 0 1 1-5 5H5a7 7 0 1 0 7-8z',
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('wit-icon');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** 0:00 形式（秒は切り捨て） */
export function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec + 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** 「1分23秒」形式（読み上げ用） */
function spokenTime(sec) {
  const s = Math.max(0, Math.floor(sec + 1e-6));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}分${s % 60}秒` : `${s}秒`;
}

function el(tag, className, attrs = {}) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/**
 * @param {object} opts
 * @param {ReturnType<import('./clock.js').createClock>} opts.clock
 * @param {Array<{start:number,end:number,text:string}>} [opts.cues]   字幕
 * @param {HTMLElement} [opts.root=document.body]  UIを入れる要素（ここに .wit-ui を1つ足す）
 * @param {string} [opts.title='walk-in-treemap']
 * @param {string} [opts.subtitle]       開始画面の副題
 * @param {string} [opts.description]    開始画面の説明
 * @param {boolean} [opts.showStart=true] false なら開始画面を出さず、停止した状態で始める（試験・撮影用）
 * @param {() => void} [opts.onStart]    「はじめる」の押下で同期的に呼ぶ。音の再生許可（AudioContext.resume など）はここで行う
 */
export function createPlayer({
  clock,
  cues = [],
  root = document.body,
  title = 'walk-in-treemap',
  subtitle = '令和8年度一般会計歳出の中を歩く',
  description = '日本の国の予算（令和8年度一般会計歳出）を、ひとつの大きなツリーマップの内側から、目線の高さで歩いて眺めます。語りは画面下の字幕で読みます。',
  showStart = true,
  onStart = null,
} = {}) {
  if (!clock) throw new Error('createPlayer: clock が必要です');

  const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reducedMotion = !!(motionQuery && motionQuery.matches);
  let started = false;
  let idle = false;
  let idleTimer = null;
  let scrubbing = false;
  let resumeAfterScrub = false;
  let swallowClick = false;
  let lastSpoken = -1;
  const startFns = new Set();

  // ---- DOM ---------------------------------------------------------------
  const ui = el('div', 'wit-ui');
  ui.dataset.state = 'start';

  const dock = el('div', 'wit-dock');
  const captionHost = el('div', 'wit-caption-host');

  const controls = el('div', 'wit-controls', { role: 'group', 'aria-label': '再生操作' });
  const playBtn = el('button', 'wit-btn wit-play', { type: 'button' });
  const timeEl = el('span', 'wit-time', { 'aria-hidden': 'true' });
  const curEl = el('span', 'wit-time-cur');
  const sepEl = el('span', 'wit-time-sep');
  sepEl.textContent = '/';
  const durEl = el('span', 'wit-time-dur');
  timeEl.append(curEl, sepEl, durEl);

  const seek = el('input', 'seek', {
    type: 'range', min: '0', step: '0.01', value: '0', 'aria-label': '時刻',
  });
  const sizeHost = el('div', 'wit-size-host');

  controls.append(playBtn, timeEl, seek, sizeHost);
  dock.append(captionHost, controls);

  // 開始画面
  const start = el('div', 'wit-start', {
    role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wit-start-title', 'aria-describedby': 'wit-start-desc',
  });
  const card = el('div', 'wit-start-card');
  const mark = el('div', 'wit-start-mark', { 'aria-hidden': 'true' });
  mark.append(el('span'), el('span'), el('span'));
  const h1 = el('h1', 'wit-start-title', { id: 'wit-start-title' });
  h1.textContent = title;
  const sub = el('p', 'wit-start-sub');
  sub.textContent = subtitle;
  const desc = el('p', 'wit-start-desc', { id: 'wit-start-desc' });
  const meta = el('p', 'wit-start-meta');
  const note = el('p', 'wit-start-note', { role: 'note' });
  note.textContent = 'この端末は「動きを減らす」設定です。自動では再生しません。「はじめる」を押したあと、再生ボタンを押すと始まります。';
  const startBtn = el('button', 'wit-start-btn', { type: 'button' });
  startBtn.textContent = 'はじめる';
  const keys = el('p', 'wit-start-keys');
  keys.textContent = 'スペース：再生・一時停止　／　← →：5秒ずつ移動';
  card.append(mark, h1, sub, desc, meta, note, startBtn, keys);
  start.append(card);

  ui.append(dock, start);
  root.append(ui);

  desc.textContent = description;
  const subtitles = createSubtitles({ host: captionHost, sizeHost, cues });

  // ---- 表示の更新 --------------------------------------------------------
  function refreshDuration() {
    seek.max = String(clock.duration);
    durEl.textContent = formatTime(clock.duration);
    const minutes = Math.max(1, Math.round(clock.duration / 60));
    meta.textContent = clock.duration < 90 ? `全体で約${Math.round(clock.duration)}秒` : `全体で約${minutes}分`;
  }
  function refreshMotionNote() {
    ui.classList.toggle('is-reduced-motion', reducedMotion);
    note.hidden = !reducedMotion;
  }
  function refreshPlayButton(state) {
    const kind = state.ended ? 'replay' : state.playing ? 'pause' : 'play';
    if (playBtn.dataset.kind === kind) return;
    playBtn.dataset.kind = kind;
    playBtn.replaceChildren(icon(kind));
    const label = { play: '再生', pause: '一時停止', replay: '最初からもう一度再生' }[kind];
    playBtn.setAttribute('aria-label', label);
    playBtn.title = `${label}（スペース）`;
  }
  function refreshState(raw) {
    // つまみを動かすために一時停止している間は、見た目は「再生中」のままにする
    const state = { ended: raw.ended, playing: raw.playing || (scrubbing && resumeAfterScrub) };
    ui.dataset.state = !started ? 'start' : state.ended ? 'ended' : state.playing ? 'playing' : 'paused';
    refreshPlayButton(state);
    scheduleIdle();
  }
  function onTime(t, reason) {
    if (reason === 'duration') { refreshDuration(); lastSpoken = -1; }   // clock.setDuration() のあと
    if (!scrubbing) seek.value = String(t);
    curEl.textContent = formatTime(t);
    const whole = Math.floor(t + 1e-6);
    if (whole !== lastSpoken) {
      lastSpoken = whole;
      seek.setAttribute('aria-valuetext', `${spokenTime(t)}（全体 ${spokenTime(clock.duration)}）`);
    }
    subtitles.update(t);
  }

  refreshDuration();
  refreshMotionNote();
  const offTime = clock.subscribe((t, reason) => onTime(t, reason));
  const offState = clock.onState((s) => refreshState(s));

  // ---- 操作がないとき、操作部を薄くする ---------------------------------------
  function setIdle(v) {
    if (idle === v) return;
    idle = v;
    ui.classList.toggle('is-idle', v);
  }
  function wake() {
    setIdle(false);
    scheduleIdle();
  }
  function scheduleIdle() {
    clearTimeout(idleTimer);
    idleTimer = null;
    // 一時停止・終了・開始前、つまみを動かしている間、操作部にカーソルや焦点がある間は薄くしない
    if (!started || !clock.playing || scrubbing || controls.matches(':hover') || controls.contains(document.activeElement) && document.activeElement.matches(':focus-visible')) {
      setIdle(false);
      return;
    }
    idleTimer = setTimeout(() => {
      if (clock.playing && !scrubbing && !controls.matches(':hover')) setIdle(true);
    }, IDLE_MS);
  }
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'touchstart']) {
    window.addEventListener(type, wake, { passive: true });
  }

  // 薄い状態で操作部に最初に触れたとき（タッチ・ペン）は、操作を実行せず、濃くするだけ
  controls.addEventListener('pointerdown', (e) => {
    if (idle && started && e.pointerType !== 'mouse') {
      e.preventDefault();
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 500);
    }
  }, true);
  controls.addEventListener('click', (e) => {
    if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; }
  }, true);

  // ---- 開始 --------------------------------------------------------------
  function begin({ viaKeyboard = false } = {}) {
    if (started) return;
    started = true;
    // 音の再生許可はユーザー操作の中で同期的に行う必要がある
    try { if (onStart) onStart(); } catch (err) { console.error(err); }
    for (const fn of [...startFns]) { try { fn(); } catch (err) { console.error(err); } }
    start.classList.add('is-closing');
    start.hidden = true;
    start.setAttribute('aria-hidden', 'true');
    ui.classList.add('is-started');
    if (!reducedMotion) clock.play();
    refreshState({ playing: clock.playing, ended: clock.ended });
    // キーボードで押したときだけ、焦点を再生ボタンへ移す（マウス・タッチでは焦点の輪を出さない）
    if (viaKeyboard) playBtn.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    scheduleIdle();
  }
  startBtn.addEventListener('click', (e) => begin({ viaKeyboard: e.detail === 0 }));

  // ---- 再生・一時停止 ----------------------------------------------------
  playBtn.addEventListener('click', () => clock.toggle());

  // ---- シークバー --------------------------------------------------------
  function endScrub() {
    if (!scrubbing) return;
    scrubbing = false;
    window.removeEventListener('pointerup', endScrub);
    window.removeEventListener('pointercancel', endScrub);
    subtitles.setAnnounce(true);
    const resume = resumeAfterScrub;
    resumeAfterScrub = false;
    if (resume && !clock.ended) clock.play();
    refreshState({ playing: clock.playing, ended: clock.ended });
  }
  seek.addEventListener('pointerdown', () => {
    if (scrubbing || swallowClick) return;
    scrubbing = true;
    resumeAfterScrub = clock.playing;
    if (clock.playing) clock.pause('scrub');
    subtitles.setAnnounce(false);
    window.addEventListener('pointerup', endScrub);
    window.addEventListener('pointercancel', endScrub);
  });
  seek.addEventListener('input', () => clock.seek(Number(seek.value)));

  // ---- キーボード --------------------------------------------------------
  function isTypingTarget(t) {
    return t instanceof Element && t.closest('input:not([type=range]), textarea, select, [contenteditable=""], [contenteditable="true"]');
  }
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!started || isTypingTarget(e.target)) return;
    const onButton = e.target instanceof Element && e.target.closest('button, a[href], summary');
    switch (e.key) {
      case ' ':
      case 'Spacebar':
        if (onButton) return;           // ボタンの上では、スペースはそのボタンの操作
        e.preventDefault();
        clock.toggle();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        clock.seekBy(-SKIP_SECONDS);
        break;
      case 'ArrowRight':
        e.preventDefault();
        clock.seekBy(SKIP_SECONDS);
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        // つまみに焦点があるときだけ。標準の刻み（0.01秒）では使い物にならないため
        if (e.target === seek) {
          e.preventDefault();
          clock.seekBy(e.key === 'ArrowUp' ? SKIP_SECONDS : -SKIP_SECONDS);
        }
        break;
      default:
    }
  });

  // ---- システムの「動きを減らす」設定 --------------------------------------
  function onMotionChange(e) {
    reducedMotion = e.matches;
    refreshMotionNote();
  }
  if (motionQuery) {
    if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
    else motionQuery.addListener(onMotionChange);
  }

  // ---- 初期状態 ----------------------------------------------------------
  if (!showStart) {
    started = true;
    start.hidden = true;
    start.setAttribute('aria-hidden', 'true');
    ui.classList.add('is-started');
    refreshState({ playing: clock.playing, ended: clock.ended });
  } else if (!(matchMedia && matchMedia('(pointer: coarse)').matches)) {
    startBtn.focus({ preventScroll: true });   // ダイアログの初期の焦点（タッチ端末では出さない）
  }

  return {
    el: ui,
    clock,
    subtitles,
    /** 「はじめる」が押された（または showStart:false で始まった）か */
    get started() { return started; },
    /** OSの「動きを減らす」設定が有効か。有効なら自動再生しない。カメラ側もこの値で動きを減らす */
    get reducedMotion() { return reducedMotion; },
    /** プログラムから「はじめる」を押したのと同じ処理をする（ユーザー操作の中で呼ぶこと） */
    begin,
    /** 「はじめる」が押されたときに呼ぶ関数を足す。解除関数を返す */
    onStart(fn) { startFns.add(fn); return () => startFns.delete(fn); },
    destroy() {
      offTime(); offState();
      clearTimeout(idleTimer);
      for (const type of ['pointermove', 'pointerdown', 'keydown', 'touchstart']) window.removeEventListener(type, wake);
      subtitles.destroy();
      ui.remove();
    },
  };
}
