import * as THREE from 'three';
import { WALL_THICKNESS as T, WALL_HEIGHTS, WALL_HEIGHT_DEEPER, WALL_COLOR } from './config.js';

const EPS = 1e-6;
const key = (v) => Math.round(v / EPS);

export function wallHeight(depth) {
  return WALL_HEIGHTS[depth] ?? WALL_HEIGHT_DEEPER;
}

// 各ノードの矩形の外周を、深さに応じた高さの壁にする。
// 隣り合う矩形が共有する辺や、親と子で重なる辺は、同一直線上で区間に分けて高い方だけを残す。
// 戻り値: [{ axis: 'x'|'z', fixed, a, b, h }]  axis='x' は x 方向に伸びる壁（z=fixed）
export function wallSegments(layout) {
  const lines = new Map(); // "axis:fixedKey" -> { axis, fixed, items: [{a,b,h}] }
  const add = (axis, fixed, a, b, h) => {
    const k = `${axis}:${key(fixed)}`;
    if (!lines.has(k)) lines.set(k, { axis, fixed, items: [] });
    lines.get(k).items.push({ a, b, h });
  };
  for (const n of layout.nodes) {
    if (n.depth < 1) continue;
    const h = wallHeight(n.depth);
    add('x', n.y0, n.x0, n.x1, h);
    add('x', n.y1, n.x0, n.x1, h);
    add('z', n.x0, n.y0, n.y1, h);
    add('z', n.x1, n.y0, n.y1, h);
  }
  const out = [];
  for (const { axis, fixed, items } of lines.values()) {
    const cuts = [...new Set(items.flatMap((s) => [key(s.a), key(s.b)]))].sort((p, q) => p - q);
    const pieces = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i] * EPS, b = cuts[i + 1] * EPS;
      const mid = (a + b) / 2;
      let h = 0;
      for (const s of items) if (s.a <= mid && mid <= s.b) h = Math.max(h, s.h);
      if (h === 0) continue;
      const last = pieces[pieces.length - 1];
      if (last && last.h === h && Math.abs(last.b - a) < EPS * 2) last.b = b; // 同じ高さの隣接区間は結合
      else pieces.push({ a, b, h });
    }
    for (const p of pieces) out.push({ axis, fixed, ...p });
  }
  return out;
}

// 壁を InstancedMesh 1つにまとめる。単位箱の底面を y=0 に置き、スケールで寸法を決める。
export function buildWalls(layout) {
  const segs = wallSegments(layout);
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: WALL_COLOR }), segs.length);
  mesh.name = 'walls';
  const m = new THREE.Matrix4();
  segs.forEach((s, i) => {
    const len = s.b - s.a + T; // 角を埋めるため両端に厚さの半分ずつ延ばす
    const mid = (s.a + s.b) / 2;
    if (s.axis === 'x') m.makeScale(len, s.h, T).setPosition(mid, 0, s.fixed);
    else m.makeScale(T, s.h, len).setPosition(s.fixed, 0, mid);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.userData.segments = segs;
  return mesh;
}
