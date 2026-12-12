// 画面への収め方の計算（純関数。DOM にも three.js にも依存しない）。
//
// 3D のカメラ（真上の正射・画角を絞った透視）と、2D の SVG オーバーレイが、
// 同じ座標変換 fitTransform() を共有する。変換の式は、ここだけに書く。
//
// 座標の約束（notes/reveal.md 1章）
//   レイアウト（2D）: x は右、y は下向き。単位 m。3D の x と z に対応する（2D の y = 3D の z）。
//   画面: CSS px。原点は左上、x は右、y は下向き。
//   真上のカメラ: 画面の上 = レイアウトの上（3D の -z）。つまり up = (0, 0, -1)、右 = +x。

/** 余白（CSS px）。notes/reveal.md 5章の目安。セーフエリアは呼び出し側で足す。 */
export const DEFAULT_INSETS = Object.freeze({ top: 24, right: 16, bottom: 72, left: 16 });

/**
 * 余白を { top, right, bottom, left } にそろえる。
 * 数値なら4辺とも同じ。省略した辺は DEFAULT_INSETS の値。
 */
export function normalizeInsets(insets) {
  if (insets == null) return { ...DEFAULT_INSETS };
  if (typeof insets === 'number') return { top: insets, right: insets, bottom: insets, left: insets };
  return {
    top: insets.top ?? DEFAULT_INSETS.top,
    right: insets.right ?? DEFAULT_INSETS.right,
    bottom: insets.bottom ?? DEFAULT_INSETS.bottom,
    left: insets.left ?? DEFAULT_INSETS.left,
  };
}

const isPos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * レイアウト全体を、画面から余白を除いた「利用可能な矩形」に、縦横比を保って収める。
 * 横長なら高さで、縦長なら幅で決まる（余った側には帯が残る）。
 *
 * @param {{width:number, height:number}} layout  レイアウト全体の大きさ（m）
 * @param {{width:number, height:number, insets?:object|number}} viewport  画面の大きさ（CSS px）と余白
 * @returns {object} f
 *   s            縮尺（px/m）。x と y で共通
 *   cxPx, cyPx   利用可能な矩形の中心（画面 px）。ここにレイアウトの中心が来る
 *   mapCx, mapCz レイアウトの中心（m）
 *   camX, camZ   真下を向くカメラの xz（m）。画面の中心がレイアウトのこの点になる
 *   viewport     { width, height }（CSS px）
 *   insets       正規化した余白
 *   area         利用可能な矩形 { left, top, width, height }（px）
 *   mapRect      レイアウト全体が画面で占める矩形 { left, top, right, bottom, width, height }（px）
 *   orientation  'landscape' | 'portrait'
 *   ortho        真上の正射カメラの範囲（下の orthoRange）
 */
export function fitTransform(layout, viewport) {
  if (!layout || !isPos(layout.width) || !isPos(layout.height)) {
    throw new RangeError('fitTransform: layout.width / layout.height は正の数にしてください');
  }
  if (!viewport || !isPos(viewport.width) || !isPos(viewport.height)) {
    throw new RangeError('fitTransform: viewport.width / viewport.height は正の数にしてください');
  }
  const vw = viewport.width, vh = viewport.height;
  const m = normalizeInsets(viewport.insets);
  const aw = vw - m.left - m.right, ah = vh - m.top - m.bottom;
  if (!(aw > 0 && ah > 0)) {
    throw new RangeError('fitTransform: 余白が大きすぎて利用可能な矩形がありません');
  }
  const s = Math.min(aw / layout.width, ah / layout.height);
  const cxPx = m.left + aw / 2, cyPx = m.top + ah / 2;
  const mapCx = layout.width / 2, mapCz = layout.height / 2;
  const camX = mapCx + (vw / 2 - cxPx) / s;
  const camZ = mapCz + (vh / 2 - cyPx) / s;
  const mw = layout.width * s, mh = layout.height * s;
  const f = {
    s, cxPx, cyPx, mapCx, mapCz, camX, camZ,
    viewport: { width: vw, height: vh },
    insets: m,
    area: { left: m.left, top: m.top, width: aw, height: ah },
    mapRect: { left: cxPx - mw / 2, top: cyPx - mh / 2, right: cxPx + mw / 2, bottom: cyPx + mh / 2, width: mw, height: mh },
    orientation: vw >= vh ? 'landscape' : 'portrait',
    ortho: null,
  };
  f.ortho = orthoRange(f);
  return f;
}

/** レイアウトの座標（x, y。m）→ 画面（[px, py]。CSS px）。オーバーレイと一致判定は、これだけを使う。 */
export function worldToScreen(x, y, f) {
  return [f.cxPx + (x - f.mapCx) * f.s, f.cyPx + (y - f.mapCz) * f.s];
}

/** 画面（px）→ レイアウトの座標（[x, y]。m）。worldToScreen の逆。 */
export function screenToWorld(px, py, f) {
  return [f.mapCx + (px - f.cxPx) / f.s, f.mapCz + (py - f.cyPx) / f.s];
}

/** 矩形（x0, y0, x1, y1。m）→ 画面の矩形 { left, top, right, bottom, width, height }（px）。 */
export function rectToScreen(x0, y0, x1, y1, f) {
  const [left, top] = worldToScreen(x0, y0, f);
  const [right, bottom] = worldToScreen(x1, y1, f);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * 真上の正射カメラの範囲。three.js の OrthographicCamera の left/right/top/bottom と同じ意味
 * （カメラ位置からの相対。m）。カメラは (camX, 高さ, camZ) で真下を向き、up = (0, 0, -1)。
 * 高さは写り方に影響しない（near/far の範囲に入っていればよい）。
 *
 * world は、画面の四辺がレイアウト座標のどこに当たるか（x の範囲と、2D の y = 3D の z の範囲）。
 */
export function orthoRange(f) {
  const hw = f.viewport.width / 2 / f.s, hh = f.viewport.height / 2 / f.s;
  return {
    center: { x: f.camX, z: f.camZ },
    left: -hw, right: hw, top: hh, bottom: -hh,
    world: { xMin: f.camX - hw, xMax: f.camX + hw, zMin: f.camZ - hh, zMax: f.camZ + hh },
    up: [0, 0, -1],
    lookDir: [0, -1, 0],
  };
}

/**
 * OrthographicCamera にそのまま渡せる値。
 *   cam.position.set(...p.position); cam.up.set(...p.up); cam.lookAt(...p.lookAt);
 *   cam.left = p.left; ...; cam.near = p.near; cam.far = p.far; cam.zoom = 1;
 * 向きは lookAt の代わりに Euler(-π/2, 0, 0, 'YXZ') でもよい（reveal.md 2.1）。
 */
export function orthoCameraParams(f, { y = 100, near = 1, far = 200 } = {}) {
  const o = f.ortho;
  return {
    position: [f.camX, y, f.camZ],
    lookAt: [f.camX, 0, f.camZ],
    up: o.up.slice(),
    left: o.left, right: o.right, top: o.top, bottom: o.bottom,
    near, far, zoom: 1,
  };
}

/**
 * 真下を向く透視カメラが、床（水平面）を fit と同じ縮尺 s で写す高さ（m）。
 * fovDeg は垂直方向の画角（度）。位置は (camX, この高さ, camZ)。
 * 床の写りはこのとき正射と完全に一致する（壁の上端だけが画角に応じてずれる）。
 */
export function heightForFov(f, fovDeg) {
  return (f.viewport.height / 2) / (f.s * Math.tan((fovDeg * Math.PI) / 360));
}
