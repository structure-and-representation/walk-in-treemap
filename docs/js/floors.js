import * as THREE from 'three';
import { FLOOR_THICKNESS, ALCOVE_CURB, CURB_COLOR } from './config.js';

// 床：場面モデルの floors（部屋・床区画・くぼみの矩形）を InstancedMesh 1つで描く。上面が y=0。
// 照明の影響を受けない MeshBasicMaterial にして、画面の色 = palette.js の16進にする（2D と一致させるため）。
export function buildFloors(model) {
  const list = model.floors;
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), list.length);
  mesh.name = 'floors';
  const m = new THREE.Matrix4(), c = new THREE.Color();
  list.forEach((f, i) => {
    m.makeScale(f.x1 - f.x0, FLOOR_THICKNESS, f.y1 - f.y0).setPosition((f.x0 + f.x1) / 2, -FLOOR_THICKNESS / 2, (f.y0 + f.y1) / 2);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.set(f.color)); // 16進は sRGB として解釈される
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.instanceColor.needsUpdate = true;
  mesh.userData.floors = list;
  return mesh;
}

// くぼみの縁取り：ホストの壁に接していない辺に、低い縁（高さ ALCOVE_CURB.height）を置く。
export function buildCurbs(model) {
  const edges = model.alcoves.flatMap((a) => a.curbs.map((e) => ({ ...e, alcoveId: a.id })));
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: CURB_COLOR }), Math.max(1, edges.length));
  mesh.name = 'alcove-curbs';
  mesh.count = edges.length;
  const m = new THREE.Matrix4(), w = ALCOVE_CURB.width, h = ALCOVE_CURB.height;
  edges.forEach((e, i) => {
    // 両端は縁の幅の半分ずつ延ばして角を埋める（壁に突き当たる端は壁の中に隠れる）
    const len = e.b - e.a + w, mid = (e.a + e.b) / 2;
    if (e.axis === 'x') m.makeScale(len, h, w).setPosition(mid, 0, e.fixed);
    else m.makeScale(w, h, len).setPosition(e.fixed, 0, mid);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.userData.edges = edges;
  return mesh;
}
