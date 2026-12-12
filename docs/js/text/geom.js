// 文字の配置を決めるための幾何（three に依存しない純関数）。
// 視点（カメラ）から見て、文字のブロックが画面に収まるか・壁や人影に隠れないか・何ピクセルの大きさに見えるかを測る。
// 座標は場面モデルと同じ：2D の (x, y) が 3D の (x, z)、高さが y。方位 yaw は Math.atan2(dy, dx)。

export const EYE = 1.6;

/** 視点：{ x, y, yaw }（2D の位置と方位）。vfov は垂直画角（度）、aspect は横/縦、H は撮影の高さ（px。大きさの目安の単位）。 */
export function makeViewer(pose, { vfov = 60, aspect = 1.5, H = 720, eye = EYE } = {}) {
  const fx = Math.cos(pose.yaw), fz = Math.sin(pose.yaw);
  const rx = -fz, rz = fx; // 右
  const ty = Math.tan((vfov * Math.PI) / 360), tx = ty * aspect;
  const px = pose.x, pz = pose.y;
  /** 3D の点 (x, y, z) → { xn, yn, depth }（xn・yn は画面の端が ±1）。カメラの後ろなら null。 */
  const project = (x, y, z) => {
    const dx = x - px, dz = z - pz;
    const depth = dx * fx + dz * fz;
    if (depth < 0.05) return null;
    return { xn: ((dx * rx + dz * rz) / depth) / tx, yn: ((y - eye) / depth) / ty, depth };
  };
  return { pose, eye, project, ty, tx, H, pxPerM: (depth) => (H / 2) / (ty * depth) };
}

// ---- 遮蔽（壁・人影）
/** 壁と人影を、視線の遮蔽判定に使う箱・円柱にする。 */
export function buildOccluders(model, { personRadius = 0.22, personHeight = 1.7 } = {}) {
  const h = model.wallThickness / 2;
  const boxes = model.walls.map((w) => (w.axis === 'x'
    ? { x0: w.a, x1: w.b, z0: w.fixed - h, z1: w.fixed + h, h: w.height, id: w.id }
    : { x0: w.fixed - h, x1: w.fixed + h, z0: w.a, z1: w.b, h: w.height, id: w.id }));
  const people = model.people.map((p) => ({ x: p.x, z: p.y, r: personRadius, h: personHeight }));
  return { boxes, people };
}

/** 点 o から点 q へ向かう線分が、壁か人影に遮られるか。 */
export function blocked(o, q, occ) {
  const dx = q[0] - o[0], dy = q[1] - o[1], dz = q[2] - o[2];
  for (const b of occ.boxes) {
    // スラブ法（t は 0..1）
    let t0 = 0, t1 = 1;
    const slab = (p, d, lo, hi) => {
      if (Math.abs(d) < 1e-12) return p >= lo && p <= hi;
      let a = (lo - p) / d, c = (hi - p) / d;
      if (a > c) [a, c] = [c, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      return t0 <= t1;
    };
    if (slab(o[0], dx, b.x0, b.x1) && slab(o[2], dz, b.z0, b.z1) && slab(o[1], dy, 0, b.h) && t0 < 1 - 1e-6) return true;
  }
  for (const p of occ.people) {
    // 2D で線分と円の交差 → 交点の高さが人の背より低ければ遮られる
    const ox = o[0] - p.x, oz = o[2] - p.z;
    const A = dx * dx + dz * dz;
    if (A < 1e-12) continue;
    const B = 2 * (ox * dx + oz * dz), C = ox * ox + oz * oz - p.r * p.r;
    const disc = B * B - 4 * A * C;
    if (disc < 0) continue;
    const s = Math.sqrt(disc);
    for (const t of [(-B - s) / (2 * A), (-B + s) / (2 * A)]) {
      if (t > 0 && t < 1 - 1e-6 && o[1] + dy * t <= p.h) return true;
    }
  }
  return false;
}

// ---- 矩形
export const rectW = (r) => r.x1 - r.x0;
export const rectH = (r) => r.y1 - r.y0;
export const inset = (r, m) => ({ x0: r.x0 + m, y0: r.y0 + m, x1: r.x1 - m, y1: r.y1 - m });
export const overlaps = (a, b, tol = 0) => a.x0 < b.x1 - tol && b.x0 < a.x1 - tol && a.y0 < b.y1 - tol && b.y0 < a.y1 - tol;
/** 矩形と円の最短距離（円の中心が矩形の中なら 0）。 */
export function rectCircleDistance(r, cx, cy) {
  const dx = Math.max(r.x0 - cx, 0, cx - r.x1), dy = Math.max(r.y0 - cy, 0, cy - r.y1);
  return Math.hypot(dx, dy);
}

/** 水平方向の単位ベクトル [x, z] を、いちばん近い軸（±x, ±z）にする。 */
export function nearestAxis(dx, dz) {
  return Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dz) || 1];
}

/** 文字の「上」の向き up = [ux, uz] から、右の向き（読む向き）。真上から見て上が up のとき、右は (-uz, ux)。 */
export const rightOf = (up) => [-up[1], up[0]];
