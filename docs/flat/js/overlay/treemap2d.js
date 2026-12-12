// 2D ツリーマップ（SVG）。種明かしの最後の画で、3D の床の上に線とラベルを重ねる。単独で塗りありでも表示できる。
//
// - 座標変換は camera/fit.js の fitTransform() の結果 f を受け取る。ここに変換の式は書かない（worldToScreen だけを使う）。
// - レイアウトは spike/out/recommended.json の形。金額と出典 URL は data/budget.json から引く。
// - ラベルの配置（どの部屋に何を載せるか）は、画面寸法（f.s）だけで決まる。同じ f と同じ p なら、いつも同じ画になる。
//
// 使い方（notes/overlay-integration.md に詳しく）
//   const ov = createTreemap2D({ container, layout, budget, colors, fill: false });
//   ov.setTransform(fitTransform(layout, { width, height, insets }));   // 画面寸法が変わるたびに
//   ov.setProgress(p);                                                  // 0〜1。ラベルが順路の順に現れる

import { rectToScreen } from '../camera/fit.js';
import { formatYen } from '../../../lib/format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 既定値。createTreemap2D の引数で上書きできる。 */
export const DEFAULTS = Object.freeze({
  fill: true,
  wallColor: '#f4f1ea',          // 区切り線の色（3D の壁の上面と同じ。config.js の WALL_COLOR）
  wallThicknessM: 0.3,           // 区切り線の太さ（m）。3D の壁厚（config.js の WALL_THICKNESS）と同じ
  minStrokePx: 1,                // 区切り線の最低の太さ（縦長の画面で 1px を切らないように。reveal.md の Q5）
  minorLine: 'hairline',         // 壁のない小区画（くぼみ・床の区画）の線: 'hairline' | 'wall' | 'none'
  hairlinePx: 0.75,
  inkColor: '#2b2f3a',
  subInkColor: '#454b5a',        // 金額の色
  haloColor: 'rgba(255,255,255,0.78)', // 文字の縁取り（線や床の上でも読めるように）
  fallbackFill: '#e3e6ea',
  fontFamily: '"Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","Noto Sans CJK JP","Yu Gothic",Meiryo,sans-serif',
  minFontPx: 9,                  // これより小さくなる文字は出さない
  // 最大の文字サイズは縮尺 s（px/m）に比例（下限・上限つき）
  roomFont: { perS: 2.9, min: 12, max: 22 },
  sectionFont: { perS: 2.4, min: 11, max: 18 },
  // setProgress(p) の時間割（p は 0〜1）。部屋は順路の順に roomsSpread の幅で時間差、区分名はそのあとにまとめて
  timing: { roomsSpread: 0.6, roomFade: 0.25, sectionStart: 0.75, sectionFade: 0.25 },
  lang: 'ja',
});

// ---------------------------------------------------------------- 金額の書式

// 金額の書式は docs/js/format.js に一本化した（字幕・壁面・床・種明かしで共通。notes/decisions.md）。
// 以前ここにあった formatYen は、互換のため同じ関数を再び export する。
export { formatYen };

// ---------------------------------------------------------------- 文字の幅の見積もり

// 日本語は全角 1em。数字・ASCII は比例フォントの平均的な幅。描画前に決めたいので DOM では測らず、見積もりを使う
// （同じ画面寸法なら、フォントの読み込み状況に関わらず同じ配置になる）。
function charEm(ch) {
  const c = ch.codePointAt(0);
  if (c >= 0x2e80 || (c >= 0x3000 && c <= 0x30ff) || (c >= 0xff00 && c <= 0xffef)) return 1;
  if (ch === ',' || ch === '.' || ch === ' ' || ch === '・') return 0.32;
  if (c >= 0x30 && c <= 0x39) return 0.6;
  return 0.62;
}
function textWidth(str, size) {
  let em = 0;
  for (const ch of str) em += charEm(ch);
  return em * size * 1.03; // 見積もりの安全率
}

// 行頭に来てはいけない文字（簡易の禁則）
const NO_LINE_START = new Set([...'ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ、。，．・）」』】〉》!?！？']);
/** 名前を k 行に均等に折り返す。行頭に置けない文字は、前の行に付ける。 */
function wrapName(name, k) {
  const chars = [...name];
  if (chars.length < k * 2) return null;
  const per = Math.ceil(chars.length / k);
  const lines = [];
  let i = 0;
  for (let n = 0; n < k && i < chars.length; n++) {
    let end = n === k - 1 ? chars.length : Math.min(chars.length, i + per);
    while (end < chars.length && NO_LINE_START.has(chars[end])) end++;
    lines.push(chars.slice(i, end).join(''));
    i = end;
  }
  return lines.filter(Boolean);
}

const LINE_H = 1.22; // 行の高さ（文字サイズの倍率）
const BASELINE = 0.88; // 行の上端からベースラインまで（文字サイズの倍率）

function makeLines(shape, name, amount, fs, minFont) {
  const fa = Math.max(minFont, Math.round(fs * 0.86 * 2) / 2); // 金額の文字サイズ
  const nameRun = (text) => ({ text, size: fs, weight: 700, tone: 'name' });
  const amountRun = (text) => ({ text, size: fa, weight: 400, tone: 'amount' });
  const lines = [];
  if (shape === 'one') {
    lines.push([nameRun(name), amountRun(` ${amount}`)]);
  } else {
    const m = /^(name|wrap)(\d)?(\+a)?$/.exec(shape);
    const parts = m[1] === 'wrap' ? wrapName(name, Number(m[2])) : [name];
    if (!parts) return null;
    for (const p of parts) lines.push([nameRun(p)]);
    if (m[3]) lines.push([amountRun(amount)]);
  }
  let w = 0, h = 0;
  const out = lines.map((runs) => {
    const lw = runs.reduce((s, r) => s + textWidth(r.text, r.size), 0);
    const size = Math.max(...runs.map((r) => r.size));
    w = Math.max(w, lw);
    h += size * LINE_H;
    return { runs, w: lw, size };
  });
  return { lines: out, w, h };
}

// 形の優先順（名前＋金額を先に、だめなら名前だけ）。h = 横書き、r = 横書きを時計回りに90°回す（細長い区画で、上から下へ読む）
const TIERS_ROOM = [['h', 'name+a'], ['h', 'wrap2+a'], ['h', 'wrap3+a'], ['r', 'one'], ['r', 'name+a'], ['h', 'name'], ['h', 'wrap2'], ['h', 'wrap3'], ['r', 'name']];
const TIERS_SECTION = [['h', 'one'], ['h', 'name+a'], ['h', 'wrap2+a'], ['h', 'wrap3+a'], ['r', 'one'], ['r', 'name+a'], ['h', 'name'], ['h', 'wrap2'], ['h', 'wrap3'], ['r', 'name']];
const ROTATE_MIN_ASPECT = 2; // 縦が横の何倍以上のときだけ、回した文字を使う

/** 利用可能な幅・高さ（px）に入る、いちばん大きい文字サイズと形を探す。入らなければ null。 */
function fitText(name, amount, availW, availH, maxFont, minFont, tiers) {
  for (const [dir, shape] of tiers) {
    const rotated = dir === 'r';
    if (rotated && availH < availW * ROTATE_MIN_ASPECT) continue;
    const [aw, ah] = rotated ? [availH, availW] : [availW, availH]; // 回すと、文字の流れる向きが縦になる
    for (let fs = maxFont; fs >= minFont - 1e-9; fs -= 0.5) {
      const t = makeLines(shape, name, amount, fs, minFont);
      if (t && t.w <= aw && t.h <= ah) return { ...t, shape, fontSize: fs, rotated };
    }
  }
  return null;
}

// ---------------------------------------------------------------- 小さな道具

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const clamp01 = (x) => clamp(x, 0, 1);
const smooth = (x) => x * x * (3 - 2 * x);
const scaled = (cfg, s) => clamp(cfg.perS * s, cfg.min, cfg.max);

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
  if (parent) parent.appendChild(e);
  return e;
}

/** 部屋の矩形から、くぼみ（notch）を除いた床を、最大の矩形に分けたもの（広い順）。 */
function floorPieces(r, notch) {
  const whole = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  if (!notch) return [whole];
  const pieces = [
    { left: r.left, top: r.top, right: notch.left, bottom: r.bottom },
    { left: notch.right, top: r.top, right: r.right, bottom: r.bottom },
    { left: r.left, top: r.top, right: r.right, bottom: notch.top },
    { left: r.left, top: notch.bottom, right: r.right, bottom: r.bottom },
  ].filter((p) => p.right - p.left > 1 && p.bottom - p.top > 1);
  return pieces.sort((a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top));
}

function overlaps(a, b, gap) {
  return a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
}

// ---------------------------------------------------------------- 本体

/**
 * @param {object} o
 * @param {HTMLElement} o.container  SVG を入れる要素（position が static 以外にしておく。SVG は左上に置く）
 * @param {object} o.layout   spike/out/recommended.json の形 { width, height, order, rooms[], route{rooms[]} }
 * @param {object} [o.budget] data/budget.json の形。金額（公式の値）と出典 URL に使う。省略すると layout の値でリンクなし
 * @param {Array|Object|Function} [o.colors]  区分の色の表。
 *      配列＝layout.order の順（13区分）／オブジェクトか Map＝区分名 → 色／関数＝(区分名, 区分の番号, 部屋) → 色。
 *      空間（3D の床）と同じ色にするなら (s, i, room) => room.color（palette.js が場面モデルに入れた色）。
 *      各要素は色の文字列。配列にすると、その区分の中の部屋に順番に（余りで回して）割り当てる。
 * @param {boolean} [o.fill=true]  区画を塗るか。3D の床に重ねるときは false
 * @param {object} [o.fit]  fitTransform() の結果。省略時は、あとで setTransform() で渡す
 * @param {object} [o.options]  DEFAULTS の上書き
 */
export function createTreemap2D({ container, layout, budget = null, colors = null, fill = DEFAULTS.fill, fit = null, options = {} }) {
  const opt = { ...DEFAULTS, ...options, timing: { ...DEFAULTS.timing, ...(options.timing || {}) } };
  const order = layout.order || [];
  const byId = new Map(layout.rooms.map((r) => [r.id, r]));

  // 予算データを経路（区分/費目）で引けるようにする
  const budgetByPath = new Map();
  (function walk(n, path) {
    for (const c of n.children || []) {
      const p = [...path, c.name];
      budgetByPath.set(p.join('/'), c);
      walk(c, p);
    }
  })(budget || {}, []);

  // 順路の順位（ラベルが現れる順）。順路にない小区画は、くぼみの受け入れ先／親の順位に合わせる
  const routeIdx = new Map((layout.route?.rooms || []).map((id, i) => [id, i]));
  const nRoute = Math.max(1, routeIdx.size);
  const orderOf = (r) => {
    for (let n = r, guard = 0; n && guard < 4; n = byId.get(n.host || n.parent), guard++) {
      if (routeIdx.has(n.id)) return routeIdx.get(n.id);
    }
    return nRoute - 1;
  };

  // 各部屋の表示用の情報（金額は公式の値。layout の値は内訳の合計に直してあって、数億円ずれる区分がある）
  const nodes = layout.rooms.map((r) => {
    const b = budgetByPath.get(r.id);
    const parent = r.parent ? budgetByPath.get(r.parent) : null;
    const value = b?.value ?? r.value;
    const section = r.depth === 1 ? r.id : r.parent;
    return {
      ...r, section, value,
      amount: formatYen(value),
      source: b?.source || parent?.source || null,
      order: orderOf(r),
    };
  });
  const sectionNodes = nodes.filter((n) => n.depth === 1);
  const childIndex = new Map();
  { const cnt = new Map(); for (const n of nodes) if (n.depth === 2) { const k = cnt.get(n.section) || 0; childIndex.set(n.id, k); cnt.set(n.section, k + 1); } }

  // ---- DOM
  const svg = el('svg', {
    class: 'treemap2d', role: 'group', 'aria-label': `${budget?.title || '一般会計歳出'}のツリーマップ`,
    xmlns: SVG_NS,
  });
  svg.style.cssText = 'position:absolute;left:0;top:0;overflow:visible;pointer-events:none;user-select:none;-webkit-user-select:none;';
  const style = el('style', {}, svg);
  style.textContent = `
    .treemap2d .t2d-link{cursor:pointer;outline:none}
    .treemap2d .t2d-link:hover text,.treemap2d .t2d-link:focus-visible text{text-decoration:underline}
    .treemap2d .t2d-link:focus-visible .t2d-hit{stroke:#1a5fd1;stroke-width:2;stroke-dasharray:4 2}
    .treemap2d text{paint-order:stroke;stroke-linejoin:round}`;
  container.appendChild(svg);

  let f = null, progress = 1, fillOn = !!fill, colorTable = colors, lineOpacity = 1;
  let labels = [];          // { id, group, order, el, box, link }
  let omitted = [];         // ラベルを置かなかった部屋 { id, reason }
  const rectEls = new Map();

  function sectionColor(n) {
    const ci = order.indexOf(n.section);
    const t = colorTable;
    let c = null;
    if (typeof t === 'function') c = t(n.section, ci, n); // 3つ目は部屋（layout.rooms[] の項目。color を持つなら空間と同じ色にできる）
    else if (Array.isArray(t)) c = t[ci];
    else if (t instanceof Map) c = t.get(n.section);
    else if (t && typeof t === 'object') c = t[n.section];
    if (Array.isArray(c)) c = c[(childIndex.get(n.id) || 0) % c.length];
    return c || opt.fallbackFill;
  }

  function render() {
    // 前回の描画を消す（style は残す）
    [...svg.children].forEach((c) => { if (c !== style) svg.removeChild(c); });
    rectEls.clear(); labels = []; omitted = [];
    if (!f) return;
    const vw = f.viewport.width, vh = f.viewport.height;
    svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    svg.setAttribute('width', vw); svg.setAttribute('height', vh);
    svg.style.width = `${vw}px`; svg.style.height = `${vh}px`;

    const rect = (n) => rectToScreen(n.x0, n.y0, n.x1, n.y1, f);
    const px = new Map(nodes.map((n) => [n.id, rect(n)]));
    const wallPx = Math.max(opt.wallThicknessM * f.s, opt.minStrokePx);
    const minorPx = opt.minorLine === 'wall' ? wallPx : opt.minorLine === 'none' ? 0 : Math.min(opt.hairlinePx, wallPx);
    const byDepth = [...nodes].sort((a, b) => a.depth - b.depth);

    // 1. 塗り
    const gFill = el('g', { class: 't2d-fills' }, svg);
    gFill.style.display = fillOn ? '' : 'none';
    for (const n of byDepth) {
      const q = px.get(n.id);
      el('rect', { x: q.left, y: q.top, width: q.width, height: q.height, fill: sectionColor(n), 'data-id': n.id }, gFill);
    }
    // 2. 線（塗りの上にまとめて描く。隣り合う区画の線が塗りで欠けないように）
    const gLine = el('g', { class: 't2d-lines', fill: 'none', stroke: opt.wallColor, 'stroke-linejoin': 'miter' }, svg);
    gLine.style.opacity = String(lineOpacity); // 描き直しても濃さを保つ（setLineOpacity）
    const drawLine = (q, width, id, title) => {
      if (!(width > 0)) return null;
      const r = el('rect', { x: q.left, y: q.top, width: q.width, height: q.height, 'stroke-width': width, 'data-id': id }, gLine);
      if (title) el('title', {}, r).textContent = title;
      return r;
    };
    for (const n of byDepth) {
      const major = n.depth === 1 ? n.kind !== 'alcove' : n.kind === 'room' || n.kind === 'hall';
      const w = major ? wallPx : minorPx;
      const r = drawLine(px.get(n.id), w, n.id, `${n.name} ${n.amount}`);
      if (r) rectEls.set(n.id, r);
      else { // 線を描かない区画も、矩形の位置は rectOf() で取れるようにしておく（透明）
        const g = el('rect', { x: px.get(n.id).left, y: px.get(n.id).top, width: px.get(n.id).width, height: px.get(n.id).height, stroke: 'none', 'data-id': n.id }, gLine);
        el('title', {}, g).textContent = `${n.name} ${n.amount}`;
        rectEls.set(n.id, g);
      }
      if (n.notch) { // くぼみの縁
        const nq = rectToScreen(n.notch.x0, n.notch.y0, n.notch.x1, n.notch.y1, f);
        drawLine(nq, minorPx, `${n.id}#notch`);
      }
    }
    // 外枠（全体の四辺の線は、1階層目の矩形の辺が描く）

    // 3. ラベル
    placeLabels(px, wallPx);
    applyProgress();
  }

  function placeLabels(px, wallPx) {
    const gLab = el('g', { class: 't2d-labels', 'font-family': opt.fontFamily }, svg);
    const minFont = opt.minFontPx, gap = 2;
    const maxRoom = scaled(opt.roomFont, f.s), maxSection = scaled(opt.sectionFont, f.s);
    const placed = [];
    const pad = wallPx / 2 + 3;

    // 優先順：区分名（1階層目、大きい順）→ 費目（2階層目、大きい順）
    const area = (n) => px.get(n.id).width * px.get(n.id).height;
    const cands = [
      ...nodes.filter((n) => n.depth === 1).sort((a, b) => area(b) - area(a)),
      ...nodes.filter((n) => n.depth === 2).sort((a, b) => area(b) - area(a)),
    ];
    for (const n of cands) {
      const q = px.get(n.id);
      const isHall = n.depth === 1 && n.kind === 'hall';
      if (Math.min(q.width, q.height) < minFont + 2 * pad) { omitted.push({ id: n.id, reason: 'small' }); continue; }
      let result = null;
      if (isHall) {
        // 区分名は、区分の左上の角に置く（子の費目のラベルに優先する）
        const availW = q.width - 2 * pad, availH = q.height - 2 * pad;
        const t = fitText(n.name, n.amount, availW, availH, maxSection, minFont, TIERS_SECTION);
        if (t) {
          const bw = t.rotated ? t.h : t.w, bh = t.rotated ? t.w : t.h;
          result = { t, box: { left: q.left + pad, top: q.top + pad, right: q.left + pad + bw, bottom: q.top + pad + bh }, anchor: 'start' };
        }
      } else {
        const maxFont = n.depth === 1 ? Math.max(maxRoom, maxSection) : maxRoom;
        const n2 = n.notch ? rectToScreen(n.notch.x0, n.notch.y0, n.notch.x1, n.notch.y1, f) : null;
        for (const piece of floorPieces(q, n2)) {
          const availW = piece.right - piece.left - 2 * pad, availH = piece.bottom - piece.top - 2 * pad;
          if (availW <= 0 || availH <= 0) continue;
          // 文字は面積の平方根に比例して大きくする（大きい部屋は大きく、ただし上限あり）
          const cap = clamp(0.11 * Math.sqrt(availW * availH), minFont, maxFont);
          const t = fitText(n.name, n.amount, availW, availH, cap, minFont, TIERS_ROOM);
          if (!t) continue;
          const bw = t.rotated ? t.h : t.w, bh = t.rotated ? t.w : t.h;
          const cx = (piece.left + piece.right) / 2, cy = (piece.top + piece.bottom) / 2;
          const box = { left: cx - bw / 2, top: cy - bh / 2, right: cx + bw / 2, bottom: cy + bh / 2 };
          if (placed.some((b) => overlaps(box, b, gap))) continue;
          result = { t, box, anchor: 'middle' };
          break;
        }
      }
      if (!result) { omitted.push({ id: n.id, reason: 'no-fit' }); continue; }
      if (placed.some((b) => overlaps(result.box, b, gap))) { omitted.push({ id: n.id, reason: 'overlap' }); continue; }
      placed.push(result.box);
      labels.push(drawLabel(gLab, n, result, isHall));
    }
  }

  function drawLabel(parent, n, { t, box, anchor }, isHall) {
    const href = n.source;
    const wrap = href
      ? el('a', { class: 't2d-link', href, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${n.name} ${n.amount}（出典：財務省の資料を開く）`, 'data-id': n.id }, parent)
      : el('g', { class: 't2d-label', 'data-id': n.id }, parent);
    if (href) el('title', {}, wrap).textContent = `${n.name} ${n.amount}　出典：財務省の資料を開く`;
    // 押しやすいように、文字の外側に透明の当たり判定を広げる
    const hp = 4;
    el('rect', { class: 't2d-hit', x: box.left - hp, y: box.top - hp, width: box.right - box.left + 2 * hp, height: box.bottom - box.top + 2 * hp, fill: 'transparent', stroke: 'none' }, wrap);
    // 文字を置く枠（回すときは、回す前の横長の枠を、box と同じ中心に置いて、中心まわりに90°回す）
    const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
    const frameLeft = t.rotated ? cx - t.w / 2 : box.left;
    const frameTop = t.rotated ? cy - t.h / 2 : box.top;
    const g = el('g', t.rotated ? { transform: `rotate(90 ${cx} ${cy})` } : {}, wrap);
    let y = frameTop;
    for (const line of t.lines) {
      const x = anchor === 'middle' ? frameLeft + t.w / 2 : frameLeft;
      const text = el('text', { x, y: y + line.size * BASELINE, 'text-anchor': anchor, fill: opt.inkColor, stroke: opt.haloColor, 'stroke-width': Math.max(2, line.size * 0.22) }, g);
      for (const run of line.runs) {
        const ts = el('tspan', { 'font-size': run.size, 'font-weight': run.weight, fill: run.tone === 'amount' ? opt.subInkColor : opt.inkColor }, text);
        ts.textContent = run.text;
      }
      y += line.size * LINE_H;
    }
    return { id: n.id, name: n.name, amount: n.amount, group: isHall ? 'section' : 'room', order: n.order, el: wrap, box: { ...box }, shape: t.shape, rotated: !!t.rotated, fontSize: t.fontSize, href: href || null };
  }

  function opacityFor(l, p) {
    const T = opt.timing;
    if (l.group === 'section') return smooth(clamp01((p - T.sectionStart) / T.sectionFade));
    const start = (l.order / Math.max(1, nRoute - 1)) * T.roomsSpread;
    return smooth(clamp01((p - start) / T.roomFade));
  }

  function applyProgress() {
    for (const l of labels) {
      const o = opacityFor(l, progress);
      l.opacity = o;
      l.el.style.opacity = o.toFixed(4);
      l.el.style.visibility = o <= 0 ? 'hidden' : 'visible';
      const live = o >= 0.5;
      l.el.style.pointerEvents = live ? 'auto' : 'none';
      if (l.href) { if (live) l.el.removeAttribute('tabindex'); else l.el.setAttribute('tabindex', '-1'); }
      l.el.setAttribute('aria-hidden', live ? 'false' : 'true');
    }
  }

  if (fit) { f = fit; render(); }

  return {
    svg,
    /** 変換（fitTransform の結果）を渡して描き直す。画面寸法が変わるたびに呼ぶ。 */
    setTransform(next) { f = next; render(); },
    /** 0〜1。ラベルが順路の順に時間差で現れる。同じ p なら同じ表示（過去の呼び出しに依らない）。 */
    setProgress(p) { progress = clamp01(Number.isFinite(p) ? p : 0); applyProgress(); },
    getProgress() { return progress; },
    /** 区切り線の濃さ 0〜1（種明かしで、壁の倒れが消えてから線を出す）。setTransform で描き直しても保つ。 */
    setLineOpacity(o) {
      lineOpacity = clamp01(Number.isFinite(o) ? o : 0);
      const g = svg.querySelector('.t2d-lines');
      if (g) g.style.opacity = String(lineOpacity);
    },
    getLineOpacity() { return lineOpacity; },
    /** 区画の塗りの有無。3D の床に重ねるときは false。 */
    setFill(on) { fillOn = !!on; const g = svg.querySelector('.t2d-fills'); if (g) g.style.display = fillOn ? '' : 'none'; },
    /** 色の表を差し替える。 */
    setColors(table) { colorTable = table; render(); },
    /** 区画の矩形（線の SVG 要素）。一致判定に使う。id は layout.rooms[].id。 */
    rectOf(id) { return rectEls.get(id) || null; },
    /** 配置したラベル（id, group, order, box, shape, fontSize, href, opacity）。確認・テスト用。 */
    labels() { return labels.map(({ el: _e, ...rest }) => rest); },
    /** ラベルを置かなかった部屋 { id, reason: 'small' | 'no-fit' | 'overlap' }。 */
    omitted() { return omitted.slice(); },
    destroy() { svg.remove(); },
  };
}
