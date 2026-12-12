// 字幕。[{start, end, text}] と時刻 t から、表示する字幕を決めて画面下に出す。
// 方式は notes/text-rendering.md 4.3 / 5.5 に従う（HTML要素の重ね表示、role="status"、
// rem基準の文字サイズ、文字サイズの変更ボタン、読み上げ用の「いまいる部屋」の段落）。
//
// 字幕は t の純関数：findCue(cues, t) は、再生中でもシーク後でも同じ t に同じ結果を返す。

const MIN_SCALE = 0.8;
const MAX_SCALE = 2.0;
const STEP = 0.2;

/** 字幕列を start の昇順にそろえ、不正な行を警告して除く。 */
export function normalizeCues(cues) {
  const out = [];
  (cues || []).forEach((c, i) => {
    const start = Number(c && c.start);
    const end = Number(c && c.end);
    const text = c && typeof c.text === 'string' ? c.text : '';
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      console.warn(`字幕 #${i} を無視しました（start/end が不正）:`, c);
      return;
    }
    out.push({ start, end, text });
  });
  out.sort((a, b) => a.start - b.start);
  return out;
}

/**
 * 時刻 t に出す字幕を返す（なければ null）。start <= t < end。
 * 重なる字幕があるときは、あとから始まったものを優先する。
 * cues は normalizeCues 済み（start の昇順）であること。
 */
export function findCue(cues, t) {
  let lo = 0;
  let hi = cues.length - 1;
  let idx = -1;
  while (lo <= hi) {                       // start <= t の最後の添字
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  for (let i = idx; i >= 0; i--) {
    if (t < cues[i].end) return cues[i];
  }
  return null;
}

function loadScale(key) {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v >= MIN_SCALE && v <= MAX_SCALE) return v;
  } catch { /* localStorage が使えない環境 */ }
  return 1;
}
function saveScale(key, v) {
  try { localStorage.setItem(key, String(v)); } catch { /* 使えなくてよい */ }
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.host        字幕と読み上げ用の段落を入れる要素
 * @param {HTMLElement} [opts.sizeHost]  「A−／A＋」ボタンを入れる要素（省略時は host）
 * @param {Array<{start:number,end:number,text:string}>} [opts.cues]
 * @param {string} [opts.storageKey]     文字サイズを覚えるキー
 */
export function createSubtitles({ host, sizeHost = host, cues = [], storageKey = 'walk-in-treemap.captionScale' }) {
  let list = normalizeCues(cues);
  let current = null;
  let announce = true;
  let scale = loadScale(storageKey);
  let lastRoom = '';

  // 空のライブ領域を先に置き、あとから文字を入れる（読み上げの取りこぼしを避ける）
  const el = document.createElement('div');
  el.className = 'wit-caption';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  el.lang = 'ja';

  // 読み上げ用：いまいる部屋（部屋が変わったときだけ更新する）
  const room = document.createElement('p');
  room.className = 'wit-room wit-sr-only';
  room.setAttribute('aria-live', 'polite');
  room.setAttribute('aria-atomic', 'true');

  host.append(el, room);

  // 文字サイズのボタン
  const group = document.createElement('div');
  group.className = 'wit-capsize';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '字幕の文字サイズ');
  const smaller = document.createElement('button');
  smaller.type = 'button';
  smaller.className = 'wit-btn wit-capsize-btn wit-capsize-smaller';
  smaller.textContent = 'A−';
  smaller.setAttribute('aria-label', '字幕の文字を小さくする');
  const larger = document.createElement('button');
  larger.type = 'button';
  larger.className = 'wit-btn wit-capsize-btn wit-capsize-larger';
  larger.textContent = 'A＋';
  larger.setAttribute('aria-label', '字幕の文字を大きくする');
  group.append(smaller, larger);
  sizeHost.append(group);

  function applyScale() {
    host.style.setProperty('--wit-caption-scale', String(scale));
    smaller.disabled = scale <= MIN_SCALE + 1e-6;
    larger.disabled = scale >= MAX_SCALE - 1e-6;
    smaller.title = larger.title = `字幕の文字サイズ ${Math.round(scale * 100)}%`;
  }
  function setScale(v, { save = true } = {}) {
    scale = Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, v)) * 10) / 10;
    applyScale();
    if (save) saveScale(storageKey, scale);
  }
  smaller.addEventListener('click', () => setScale(scale - STEP));
  larger.addEventListener('click', () => setScale(scale + STEP));
  applyScale();

  function show(cue) {
    if (cue === current) return;
    current = cue;
    el.textContent = cue ? cue.text : '';
  }

  return {
    el,
    roomEl: room,

    /** 時刻 t の字幕に切り替える。同じ字幕のままなら何もしない。 */
    update(t) { show(findCue(list, t)); },

    setCues(next) {
      list = normalizeCues(next);
      current = undefined;       // 次の update で必ず描き直す
      el.textContent = '';
    },
    get cues() { return list; },
    get current() { return current || null; },

    /** 読み上げ用の「いまいる部屋」。前回と同じ文なら更新しない（毎フレーム呼んでよい）。 */
    setRoom(text) {
      const s = text || '';
      if (s === lastRoom) return;
      lastRoom = s;
      room.textContent = s;
    },

    /**
     * 字幕の読み上げを一時的に止める／戻す（つまみをドラッグしている間など、字幕が次々に変わるとき）。
     * 画面の表示には影響しない。
     */
    setAnnounce(on) {
      if (on === announce) return;
      announce = on;
      el.setAttribute('aria-live', on ? 'polite' : 'off');
    },

    get scale() { return scale; },
    setScale,

    destroy() { el.remove(); room.remove(); group.remove(); },
  };
}
