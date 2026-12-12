import * as THREE from 'three';
import { FLOOR_THICKNESS } from './config.js';
import { floorColor } from './palette.js';

// 葉ノードごとの床板（上面が y=0）。InstancedMesh 1つにまとめる。
export function buildFloors(layout) {
  const leaves = layout.nodes.filter((n) => n.isLeaf && n.depth >= 1 && n.x1 > n.x0 && n.y1 > n.y0);
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    leaves.length,
  );
  mesh.name = 'floors';
  const m = new THREE.Matrix4();
  const countInSection = new Map();
  leaves.forEach((n, i) => {
    const w = n.x1 - n.x0, d = n.y1 - n.y0;
    m.makeScale(w, FLOOR_THICKNESS, d).setPosition((n.x0 + n.x1) / 2, -FLOOR_THICKNESS / 2, (n.y0 + n.y1) / 2);
    mesh.setMatrixAt(i, m);
    const k = countInSection.get(n.section) || 0;
    countInSection.set(n.section, k + 1);
    mesh.setColorAt(i, floorColor(n.section, k));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}
