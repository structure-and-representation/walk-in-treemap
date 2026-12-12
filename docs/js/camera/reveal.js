// 種明かし（目線 → 真上の俯瞰 → 2D ツリーマップ）のカメラと重ね表示の進み具合（純関数）。
// 設計：notes/reveal.md（6章の秒数、7章の擬似コード）。組み込み方：notes/reveal-integration.md。
//
// DOM にも three.js にも依存しない。同じ入力（u、plan、viewport）なら、いつも同じ結果を返す。
//
// 角度の約束は notes/architecture.md 2章（FrameState の契約）に合わせて返す：
//   yaw = 2D の方位 Math.atan2(dy, dx)（+x が 0、+y（3D の +z）が +π/2）、pitch は上が正。
//   three への反映は Euler(pitch, -yaw - π/2, 0, 'YXZ')（apply.js）。
//   真上・画面の上 = 2D の上 は yaw = -π/2, pitch = -π/2。
// reveal.md 7.3 の擬似コードは Euler の y 角を yaw と呼んでいる（ψ = -yaw - π/2）。ここでは内部でも契約の yaw を使う
// （ヨーの差の最短回りは、どちらの約束でも同じ量だけ回る）。
//
// 使い方
//   const plan = planReveal({ layout: model, start: { x, y, yaw }, wallHeights: model.wallHeights, route: { segments } });
//   const st = revealState(u, plan, { width, height, insets });   // u = 種明かし開始からの秒
//   const partial = toFrameState(st, t);                          // main.js の Director に返す
//   ov.setProgress(st.overlay.progress); 線の濃さ = st.overlay.lineOpacity

import { fitTransform } from './fit.js';

/** 既定値（秒は種明かし開始からの経過）。notes/reveal.md 6.2、docs/data/timeline.json の reveal.phases と同じ区切り。 */
export const REVEAL_DEFAULTS = Object.freeze({
  // 時刻（2026-12-12 統合で調整：斜めから模型のように見える区間を長く、真上からの平面化を短く。全体の尺は同じ）
  hold: [0.0, 2.5],          // R0 間
  rise: [2.5, 6.0],          // R1 浮上（水平を見たまま 1.6 → 20m、後半で −20°）
  crane: [6.0, 15.0],        // R2 俯瞰へ（中心の真上へ、真下を向く）。craneWarp で中ほど（斜め）をゆっくり
  beat: [15.0, 15.4],        // R2h 一拍（迷路の模型）
  flatten: [15.4, 18.0],     // R3 平面化（ドリーズーム）。終点で正射へ切り替える。高さの対数を補間（flattenPow）
  routeDraw: [8.5, 13.5],    // 順路の線を描く（斜めの区間）
  routeFade: [18.0, 19.0],   // routeMode 'fade' のとき、線を消す
  extrasFade: [15.0, 17.0],  // 人影・格子線
  text3dFade: [14.5, 16.0],  // 壁面・床の3Dの文字（text/ の担当）。2D のラベルと重ならないよう、平面化の前に消す
  labels: { start: 17.0, span: 3.0 },   // treemap2d の setProgress(p)：p = (u − start) / span
  lines: [17.5, 18.0],       // 重ね表示の区切り線（SVG）を出す。壁の倒れが 1px を切ってから（1280×720 で 0.6px）
  title: [20.5, 21.5],
  endCard: [28.0, 28.6],     // 終わりの画面（出典）。28秒から4秒
  duration: 32.0,            // 種明かし 28秒 ＋ 終わりの画面 4秒（timeline.json）
  // 俯瞰へ（crane）の時間の歪め：[時刻の割合, 進み具合 kC] の点を単調な3次で結ぶ。
  // 進み具合 0.40〜0.66（高さ 約25〜75m、俯角 約35〜78°。部屋と人影が模型のように見える）に、9秒のうち約4.8秒を使う
  craneWarp: [[0, 0], [2.2 / 9, 0.40], [7 / 9, 0.66], [1, 1]],
  // 平面化：log(高さ) を smoothstep(x^flattenPow) で補間する（画角の変化 ≤ 60°/s、高さの変化 ≤ 2%/(1/240秒) に収まる最短に近い形）
  flattenPow: 1.5,

  // 幾何
  eyeY: 1.6,
  riseY: 20,                 // 6m の壁より十分上（12m では手前の壁が画面の大半を占めた）
  risePitchDeg: -20,
  fovEyeDeg: 60,
  // 正射へ切り替える画角。固定の 1° では 1920×1080 で壁の上端の跳びが 0.6px を超える
  // （notes/overlay-integration.md 5章）。画面ごとに、跳びが switchJumpPx 以下になる画角を求め、fovEndMaxDeg を上限にする。
  fovEndMaxDeg: 1,
  switchJumpPx: 0.4,
  orthoY: 100, orthoNear: 1, orthoFar: 200,
  wallHeightScaleEnd: 1.0,   // 1.0 = 沈めない（reveal.md 3章 W1）

  // 霧（高度に比例して遠ざける。値だけ動かす）
  fogNearPerH: 4, fogFarPerH: 12, fogNearMin: 30, fogFarMin: 300,
  // 低い高度（壁の上に出た直後）では霧を近づけ、遠い壁ほど淡くして奥行きを分ける（空気遠近）。
  // 目の高さ → fogLowY で fogLow に近づき、fogLowY → fogBlendY で上の「高度に比例」へ戻る
  fogLow: { near: 12, far: 170 }, fogLowY: 20, fogBlendY: 60,

  // 順路の線：'fade' = 途中で見せて最後は消す（既定）／'keep' = 最後の画に残す／'hide' = 出さない
  routeMode: 'fade',
  // 動きを減らす設定（prefers-reduced-motion）。R1〜R3 を暗転のフェードに置き換える
  reducedFade: 0.6,
});

export const ROUTE_MODES = Object.freeze(['fade', 'keep', 'hide']);

// ------------------------------------------------------------------ 小さな道具
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const seg = (u, [a, b]) => clamp01((u - a) / (b - a));
const smooth = (x) => x * x * (3 - 2 * x);
const smoother = (x) => x * x * x * (x * (6 * x - 15) + 10);
const inOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const lerp = (a, b, k) => a + (b - a) * k;
const logLerp = (a, b, k) => Math.exp(lerp(Math.log(a), Math.log(b), k));
export const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rad = (d) => (d * Math.PI) / 180;

/** 点の列 [[x, y], …]（x も y も増える）を単調な3次（Fritsch–Carlson）で結んだ関数。範囲外は端の値。 */
export function monotoneCubic(pts) {
  const n = pts.length;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d = [];
  for (let i = 0; i + 1 < n; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = xs.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : (d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2)));
  for (let i = 0; i + 1 < n; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = Math.hypot(a, b);
    if (h > 3) { m[i] = (3 * a * d[i]) / h; m[i + 1] = (3 * b * d[i]) / h; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
const deg = (r) => (r * 180) / Math.PI;

/** 真上・画面の上 = 2D の上、の yaw（契約の約束）。 */
export const TOP_YAW = -Math.PI / 2;

/**
 * 種明かしの計画（一度だけ作る。純）。
 * @param {object} o
 * @param {{width:number,height:number}} o.layout  レイアウト全体の大きさ（m）。SceneModel をそのまま渡してよい
 * @param {{x:number,y:number,yaw:number}} o.start 開始時のカメラ（2D の x, y（=3D の z）、契約の yaw）。レールの終点
 * @param {object} [o.wallHeights]  { 1: 6, 2: 2.5 } など。最も高い壁で near と切り替えの画角を決める
 * @param {{segments: Array<Array<[number,number]>>}} [o.route]  歩いた順路（暗転で区切った折れ線の列。2D の m）
 * @param {string} [o.routeMode]  'fade' | 'keep' | 'hide'
 * @param {boolean} [o.reducedMotion]
 * @param {object} [o.params]  REVEAL_DEFAULTS の上書き
 */
export function planReveal({ layout, start, wallHeights = { 1: 6, 2: 2.5 }, route = null, routeMode, reducedMotion = false, params = {} }) {
  if (!layout || !(layout.width > 0) || !(layout.height > 0)) throw new RangeError('planReveal: layout.width / height が必要です');
  if (!start || !Number.isFinite(start.x) || !Number.isFinite(start.y) || !Number.isFinite(start.yaw)) {
    throw new RangeError('planReveal: start = { x, y, yaw } が必要です');
  }
  const P = { ...REVEAL_DEFAULTS, ...params };
  const mode = routeMode ?? P.routeMode;
  if (!ROUTE_MODES.includes(mode)) throw new RangeError(`planReveal: routeMode は ${ROUTE_MODES.join('/')} のどれか`);
  const wallTop = Math.max(...Object.values(wallHeights).map(Number).filter(Number.isFinite), 0);
  const segments = (route?.segments ?? []).filter((s) => s.length >= 2);
  return {
    layout: { width: layout.width, height: layout.height },
    start: { x: start.x, y: start.y, yaw: wrapPi(start.yaw) },
    dYaw: wrapPi(TOP_YAW - start.yaw),  // 最短回り
    wallTop,
    routeMode: mode,
    hasRoute: segments.length > 0,
    reducedMotion: !!reducedMotion,
    P,
    craneK: monotoneCubic(P.craneWarp ?? [[0, 0], [1, 1]]),
    duration: P.duration,
  };
}

/**
 * 正射へ切り替える画角（度）と、そのときの高さ（m）。
 * 真下を向いた透視で、床の点が画面の中心から r px にあると、高さ h の壁の上端は r·h/(H−h) px 外へずれる。
 * 画面で最も外にある全体の角（r_max）で、このずれが P.switchJumpPx 以下になる高さを求める（上限の画角 P.fovEndMaxDeg）。
 */
export function switchFov(f, wallTop, P = REVEAL_DEFAULTS) {
  const halfV = f.viewport.height / 2;
  const cx = f.viewport.width / 2, cy = halfV;
  const m = f.mapRect;
  const rMax = Math.max(...[[m.left, m.top], [m.right, m.top], [m.right, m.bottom], [m.left, m.bottom]]
    .map(([x, y]) => Math.hypot(x - cx, y - cy)));
  const hFromMax = halfV / (f.s * Math.tan(rad(P.fovEndMaxDeg) / 2));
  const hNeeded = wallTop > 0 ? wallTop + (rMax * wallTop) / P.switchJumpPx : 0;
  const H = Math.max(hFromMax, hNeeded);
  const fovDeg = deg(2 * Math.atan(halfV / (f.s * H)));
  return { fovDeg, height: H, rMaxPx: rMax, jumpPx: wallTop > 0 ? (rMax * wallTop) / (H - wallTop) : 0 };
}

/** 透視の near：カメラが壁より上なら、視錐台の中の最も近い物までの奥行きは (y − 壁の高さ)·cos(対角の半画角) 以上。 */
function nearFor(y, wallTop, fovDeg, aspect) {
  const t = Math.tan(rad(fovDeg) / 2);
  const diag = Math.atan(t * Math.hypot(1, aspect));
  const clearance = y - (wallTop + 0.2);
  return Math.max(0.05, 0.95 * clearance * Math.cos(diag));
}

/**
 * 時刻 u（種明かし開始からの秒）と画面寸法から、状態を返す（純）。
 * @param {number} u
 * @param {object} plan  planReveal() の結果
 * @param {{width:number,height:number,insets?:object|number}} vp  CSS px。insets は fitTransform と同じ
 * @returns {object} RevealState
 *   phase    'hold'|'rise'|'crane'|'beat'|'flatten'|'final'|'end'
 *   camera   FrameState.camera と同じ形（契約の yaw/pitch）。kind 'perspective'|'orthographic'
 *   fog, walls: { heightScale }, extras: { opacity }（人影・格子線）
 *   route    { draw: 0..1（線の描かれた割合）, opacity }
 *   overlay  { progress（treemap2d.setProgress に渡す値）, lineOpacity（SVG の区切り線の濃さ） }
 *   title    { opacity }, endCard { opacity }, fade（画面全体の黒。動きを減らす設定のとき）
 *   fit      fitTransform の結果（重ね表示の setTransform に渡すものと同じ）
 *   switch   { fovDeg, height, jumpPx }（正射へ切り替える画角）
 */
export function revealState(u, plan, vp) {
  const { P, start, dYaw, wallTop } = plan;
  u = Math.min(Math.max(Number(u) || 0, 0), plan.duration);
  const f = fitTransform(plan.layout, vp);
  const aspect = vp.width / vp.height;
  const halfV = vp.height / 2;
  const sw = switchFov(f, wallTop, P);
  const H1 = halfV / (f.s * Math.tan(rad(P.fovEyeDeg) / 2)); // 真上・画角60°で全体が fit と同じ縮尺になる高さ
  const Hend = sw.height;

  let x = start.x, z = start.y, y = P.eyeY, yaw = start.yaw, pitch = 0, fov = P.fovEyeDeg;
  let phase = 'hold';
  let fade = 0;
  const reduced = plan.reducedMotion;

  if (!reduced) {
    const kR = seg(u, P.rise), kC = plan.craneK(seg(u, P.crane)), kF = seg(u, P.flatten);
    if (u >= P.rise[0]) { // R1 浮上：水平を見たまま上がり、後半で少し俯く
      phase = 'rise';
      y = logLerp(P.eyeY, P.riseY, smooth(kR));
      pitch = rad(P.risePitchDeg) * smooth(clamp01((kR - 0.4) / 0.6));
    }
    if (u >= P.crane[0]) { // R2 俯瞰へ
      phase = 'crane';
      const e = inOutCubic(kC), e2 = smoother(kC);
      y = logLerp(P.riseY, H1, e);
      x = lerp(start.x, f.camX, e2);
      z = lerp(start.y, f.camZ, e2);
      pitch = lerp(rad(P.risePitchDeg), -Math.PI / 2, e);
      yaw = start.yaw + dYaw * e2;
    }
    if (u >= P.beat[0]) { phase = 'beat'; x = f.camX; z = f.camZ; y = H1; yaw = TOP_YAW; pitch = -Math.PI / 2; }
    if (u >= P.flatten[0]) { // R3 平面化：log(高さ) を補間（壁の倒れは 1/H に比例して減る）。床の縮尺 s は一定
      phase = 'flatten';
      y = logLerp(H1, Hend, smooth(Math.pow(kF, P.flattenPow)));
      fov = deg(2 * Math.atan(halfV / (f.s * y)));
    }
  } else {
    // 動きを減らす設定：R0 のあと黒へフェードし、最終の画からフェードで戻る（u の関数のまま）
    const a = P.rise[0], d = P.reducedFade;
    if (u >= a) { phase = 'rise'; fade = smooth(seg(u, [a, a + d])); }
    if (u >= a + d) { phase = 'final'; fade = 1 - smooth(seg(u, [a + d, a + 2 * d])); }
  }

  const isFinal = reduced ? u >= P.rise[0] + P.reducedFade : u >= P.flatten[1];
  let camera;
  if (isFinal) { // 正射（見た目は R3 の終点と同じ）
    if (!reduced || phase === 'final') phase = u >= P.endCard[0] ? 'end' : 'final';
    const hw = vp.width / 2 / f.s, hh = halfV / f.s;
    camera = {
      kind: 'orthographic', position: [f.camX, P.orthoY, f.camZ], yaw: TOP_YAW, pitch: -Math.PI / 2,
      near: P.orthoNear, far: P.orthoFar, frustum: { left: -hw, right: hw, top: hh, bottom: -hh }, fov: P.fovEyeDeg,
    };
  } else {
    const near = nearFor(y, wallTop, fov, aspect);
    const far = y + 2 * Math.hypot(plan.layout.width, plan.layout.height);
    camera = { kind: 'perspective', position: [x, y, z], yaw: wrapPi(yaw), pitch, fov, near, far };
  }
  const yForFog = isFinal ? P.orthoY : y;
  // 霧：目の高さ → fogLowY で近づけ（遠い壁を淡く）、fogLowY → fogBlendY で高度に比例する値へ戻す
  const fogHigh = { near: Math.max(P.fogNearMin, P.fogNearPerH * yForFog), far: Math.max(P.fogFarMin, P.fogFarPerH * yForFog) };
  let fog = fogHigh;
  if (P.fogLow && !reduced && !isFinal) {
    const a = smooth(clamp01(Math.log(yForFog / P.eyeY) / Math.log(P.fogLowY / P.eyeY)));
    const b = smooth(clamp01((yForFog - P.fogLowY) / (P.fogBlendY - P.fogLowY)));
    const low = { near: lerp(P.fogNearMin, P.fogLow.near, a), far: lerp(P.fogFarMin, P.fogLow.far, a) };
    fog = { near: lerp(low.near, fogHigh.near, b), far: lerp(low.far, fogHigh.far, b) };
  }

  // 時刻で決まる濃さ（動きを減らす設定では、最終の画に入った時点を平面化の終点とみなして時刻をずらす）
  const uu = reduced ? (u >= P.rise[0] + P.reducedFade ? u - (P.rise[0] + P.reducedFade) + P.flatten[1] : Math.min(u, P.rise[0])) : u;
  let routeDraw = smooth(seg(uu, P.routeDraw));
  let routeOpacity = 1;
  if (plan.routeMode === 'fade') routeOpacity = 1 - smooth(seg(uu, P.routeFade));
  if (plan.routeMode === 'hide' || !plan.hasRoute) { routeDraw = 0; routeOpacity = 0; }
  if (reduced && plan.routeMode === 'keep') routeDraw = uu >= P.flatten[1] ? 1 : 0;
  if (routeDraw <= 0) routeOpacity = 0;

  return {
    u, phase, camera,
    fog,
    walls: { heightScale: reduced ? 1 : lerp(1, P.wallHeightScaleEnd, smooth(seg(u, P.flatten))) },
    extras: { opacity: 1 - smooth(seg(uu, P.extrasFade)) },
    text3d: { opacity: P.text3dFade ? 1 - smooth(seg(uu, P.text3dFade)) : 1 },
    route: { draw: routeDraw, opacity: routeOpacity },
    overlay: { progress: clamp01((uu - P.labels.start) / P.labels.span), lineOpacity: smooth(seg(uu, P.lines)) },
    title: { opacity: smooth(seg(uu, P.title)) },
    endCard: { opacity: smooth(seg(u, P.endCard)) },
    fade,
    fit: f,
    switch: sw,
    H1,
  };
}

/**
 * RevealState → 部分的な FrameState（notes/architecture.md 4章）。main.js の Director が返す値。
 * FrameState にまだない項目（route, overlay, title, endCard）は reveal: {...} にまとめて付ける。
 * @param {object} st  revealState の結果
 * @param {number} t   全体の時刻（T0 + u）
 * @param {number} gridOpacity  config.js の GRID_OPACITY
 */
export function toFrameState(st, t, gridOpacity = 0.12) {
  const k = st.walls.heightScale;
  return {
    t, view: 'reveal', roomId: null,
    camera: { ...st.camera, frustum: st.camera.frustum ?? null },
    fog: { ...st.fog },
    grid: { opacity: gridOpacity * st.extras.opacity },
    walls: { heightScale: { 1: k, 2: k } },
    people: { opacity: st.extras.opacity },
    text3d: { opacity: st.text3d?.opacity ?? 1 },
    fade: st.fade,
    reveal: { phase: st.phase, u: st.u, route: { ...st.route }, overlay: { ...st.overlay }, title: { ...st.title }, endCard: { ...st.endCard } },
  };
}

// ------------------------------------------------------------------ 順路の線（形は純関数。three の側で BufferGeometry にする）

/**
 * レールの at(t) を標本化して、歩いた順路を折れ線の列にする（暗転でつないだところで区切る）。
 * rail.at(t) は { x, y, phase, fade } を返すもの（railPath.js の buildRail と同じ形）。
 * 暗転（phase === 'dip' または fade > 0.5）と、1サンプルで jumpM 以上動いたところで線を切る。
 */
export function routeSegmentsFromRail(rail, { dt = 0.1, minStep = 0.2, jumpM = 2.0, t0 = 0, t1 = rail.duration } = {}) {
  const segs = [];
  let cur = null, last = null;
  const n = Math.ceil((t1 - t0) / dt);
  for (let i = 0; i <= n; i++) {
    const p = rail.at(Math.min(t1, t0 + i * dt));
    const dark = p.phase === 'dip' || (p.fade ?? 0) > 0.5;
    if (dark) { cur = null; last = null; continue; }
    if (last && Math.hypot(p.x - last[0], p.y - last[1]) > jumpM) cur = null;
    if (!cur) { cur = [[p.x, p.y]]; segs.push(cur); last = cur[0]; continue; }
    if (Math.hypot(p.x - last[0], p.y - last[1]) >= minStep) { last = [p.x, p.y]; cur.push(last); }
  }
  return segs.filter((s) => s.length >= 2);
}

/** 折れ線を、target に最も近い点で切る（そこまでを返す）。終点・立ち止まる位置に合わせるとき用。 */
export function trimPolylineAt(points, target) {
  let best = { d: Infinity, i: points.length - 1, p: points.at(-1) };
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i], [bx, by] = points[i + 1];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const k = L2 > 0 ? clamp01(((target.x - ax) * dx + (target.y - ay) * dy) / L2) : 0;
    const p = [ax + dx * k, ay + dy * k];
    const d = Math.hypot(p[0] - target.x, p[1] - target.y);
    if (d < best.d - 1e-9) best = { d, i, p };
  }
  return [...points.slice(0, best.i + 1), best.p];
}

/**
 * 順路の線を床の上の帯（三角形の列）にする。
 * 戻り値 { positions: Float32Array（x, y, z を並べた非インデックスの三角形）, quadEnd: Float64Array（各四角形の終わりの弧長）, total }
 * 描く割合 draw（0..1）に対する頂点数は ribbonDrawCount(ribbon, draw)。three では geometry.setDrawRange(0, count)。
 * 線の区切り（暗転）では四角形を作らないので、線は途切れる。弧長は区切りをまたいで続けて数える。
 */
export function buildRouteRibbon(segments, { width = 0.6, y = 0.03, step = 0.25 } = {}) {
  const quads = [];
  let total = 0;
  for (const raw of segments) {
    // 細かく分ける（描く割合を滑らかにするため）
    const pts = [raw[0]];
    for (let i = 1; i < raw.length; i++) {
      const [ax, ay] = raw[i - 1], [bx, by] = raw[i];
      const L = Math.hypot(bx - ax, by - ay);
      if (L < 1e-6) continue;
      const n = Math.max(1, Math.ceil(L / step));
      for (let k = 1; k <= n; k++) pts.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    if (pts.length < 2) continue;
    // 各点の法線（前後の向きの平均。継ぎ目で幅が変わらないよう、miter の長さで補う。上限 2 倍）
    const dirs = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1], L = Math.hypot(dx, dy);
      dirs.push([dx / L, dy / L]);
    }
    const normals = pts.map((_, i) => {
      const a = dirs[Math.max(0, i - 1)], b = dirs[Math.min(dirs.length - 1, i)];
      let nx = -(a[1] + b[1]), ny = a[0] + b[0];
      const L = Math.hypot(nx, ny);
      if (L < 1e-6) { nx = -b[1]; ny = b[0]; } else { nx /= L; ny /= L; }
      const cos = nx * -b[1] + ny * b[0];
      const m = Math.min(2, 1 / Math.max(0.5, cos));
      return [nx * m * width / 2, ny * m * width / 2];
    });
    for (let i = 0; i + 1 < pts.length; i++) {
      const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      total += L;
      quads.push({ a: pts[i], b: pts[i + 1], na: normals[i], nb: normals[i + 1], end: total });
    }
  }
  const positions = new Float32Array(quads.length * 18);
  const quadEnd = new Float64Array(quads.length);
  quads.forEach((q, i) => {
    const l0 = [q.a[0] + q.na[0], q.a[1] + q.na[1]], r0 = [q.a[0] - q.na[0], q.a[1] - q.na[1]];
    const l1 = [q.b[0] + q.nb[0], q.b[1] + q.nb[1]], r1 = [q.b[0] - q.nb[0], q.b[1] - q.nb[1]];
    // 三角形の向きは揃えていない。材質は side: DoubleSide にする
    const tri = [r0, l0, l1, r0, l1, r1];
    tri.forEach((p, k) => { positions.set([p[0], y, p[1]], i * 18 + k * 3); });
    quadEnd[i] = q.end;
  });
  return { positions, quadEnd, total, quads: quads.length };
}

/** 描く割合 draw（0..1）で見せる頂点数（setDrawRange に渡す）。 */
export function ribbonDrawCount(ribbon, draw) {
  if (!(draw > 0) || ribbon.quads === 0) return 0;
  if (draw >= 1) return ribbon.quads * 6;
  const L = draw * ribbon.total;
  let lo = 0, hi = ribbon.quads; // quadEnd[i] <= L を満たす個数
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ribbon.quadEnd[mid] <= L) lo = mid + 1; else hi = mid; }
  return lo * 6;
}
