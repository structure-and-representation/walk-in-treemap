import * as THREE from 'three';
import { GRID_SPACING, GRID_LINE_WIDTH } from './config.js';

// 床の薄い格子線（GRID_SPACING m 間隔）。目線で距離と広さを読む手がかり。
// 表示の濃さは状態の grid.opacity で決める（真上では 0）。
export function buildGrid(model) {
  const { width: W, height: H } = model.bounds;
  const xs = [], zs = [];
  for (let x = 0; x <= W + 1e-6; x += GRID_SPACING) xs.push(x);
  for (let z = 0; z <= H + 1e-6; z += GRID_SPACING) zs.push(z);
  const mat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, depthWrite: false });
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, xs.length + zs.length);
  mesh.name = 'grid';
  const m = new THREE.Matrix4();
  let i = 0;
  const h = 0.02;
  for (const x of xs) mesh.setMatrixAt(i++, m.makeScale(GRID_LINE_WIDTH, h, H).setPosition(x, h / 2, H / 2));
  for (const z of zs) mesh.setMatrixAt(i++, m.makeScale(W, h, GRID_LINE_WIDTH).setPosition(W / 2, h / 2, z));
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}
