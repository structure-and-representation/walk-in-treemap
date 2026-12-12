import * as THREE from 'three';
import { WALL_COLOR } from './config.js';

// 壁：場面モデルの walls（戸口の開口を除いた区間）を、level ごとの InstancedMesh にする。
// level ごとに分けるのは、時刻 t の状態で高さの倍率（walls.heightScale[level]）を別々に変えるため（R001-05）。
// 描画の単位：同じ直線上で連続し同じ level の区間を1本にまとめ、両端を厚さの半分ずつ延ばして角を埋める。
// ただし戸口に面した端は延ばさない（開口の幅を保つ）。
export function renderPieces(model) {
  const T = model.wallThickness;
  const doorEnds = new Set();
  for (const d of model.doors) {
    if (d.x == null) continue;
    const axis = d.orient === 'v' ? 'z' : 'x', fixed = d.orient === 'v' ? d.x : d.y, c = d.orient === 'v' ? d.y : d.x;
    doorEnds.add(`${axis}:${fixed}:${(c - d.width / 2).toFixed(6)}`);
    doorEnds.add(`${axis}:${fixed}:${(c + d.width / 2).toFixed(6)}`);
  }
  const sorted = model.walls.slice().sort((p, q) => (p.axis < q.axis ? -1 : p.axis > q.axis ? 1 : p.fixed - q.fixed || p.a - q.a));
  const out = [];
  for (const w of sorted) {
    const last = out.at(-1);
    if (last && last.axis === w.axis && last.fixed === w.fixed && last.level === w.level && Math.abs(last.b - w.a) < 1e-9) { last.b = w.b; last.ids.push(w.id); continue; }
    out.push({ axis: w.axis, fixed: w.fixed, a: w.a, b: w.b, level: w.level, height: w.height, ids: [w.id] });
  }
  for (const p of out) {
    p.extA = doorEnds.has(`${p.axis}:${p.fixed}:${p.a.toFixed(6)}`) ? 0 : T / 2;
    p.extB = doorEnds.has(`${p.axis}:${p.fixed}:${p.b.toFixed(6)}`) ? 0 : T / 2;
  }
  return out;
}

export function buildWalls(model) {
  const T = model.wallThickness;
  const pieces = renderPieces(model);
  const group = new THREE.Group();
  group.name = 'walls';
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0); // 底面が y=0
  const mat = new THREE.MeshLambertMaterial({ color: WALL_COLOR });
  const byLevel = {};
  for (const level of [...new Set(pieces.map((p) => p.level))].sort()) {
    const list = pieces.filter((p) => p.level === level);
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    mesh.name = `walls-level${level}`;
    const m = new THREE.Matrix4();
    list.forEach((p, i) => {
      const a = p.a - p.extA, b = p.b + p.extB, len = b - a, mid = (a + b) / 2;
      if (p.axis === 'x') m.makeScale(len, p.height, T).setPosition(mid, 0, p.fixed);
      else m.makeScale(T, p.height, len).setPosition(p.fixed, 0, mid);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.pieces = list;
    group.add(mesh);
    byLevel[level] = mesh;
  }
  group.userData.byLevel = byLevel;
  return group;
}
