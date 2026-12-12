import * as THREE from 'three';
import { GRID_SPACING, GRID_LINE_WIDTH } from './config.js';

// 目線の視点で距離と広さを読み取る手がかりとして、床に薄い格子線（GRID_SPACING m間隔）を引く。
// 真上からの視点では区画割りの比較の邪魔になるので使わない。
export function buildGrid(layout) {
  const xs = [], zs = [];
  for (let x = 0; x <= layout.width + 1e-6; x += GRID_SPACING) xs.push(x);
  for (let z = 0; z <= layout.height + 1e-6; z += GRID_SPACING) zs.push(z);
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.12, depthWrite: false }),
    xs.length + zs.length,
  );
  mesh.name = 'grid';
  const m = new THREE.Matrix4();
  let i = 0;
  const h = 0.02;
  for (const x of xs) mesh.setMatrixAt(i++, m.makeScale(GRID_LINE_WIDTH, h, layout.height).setPosition(x, h / 2, layout.height / 2));
  for (const z of zs) mesh.setMatrixAt(i++, m.makeScale(layout.width, h, GRID_LINE_WIDTH).setPosition(layout.width / 2, h / 2, z));
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}
