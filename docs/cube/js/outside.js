// 外から見る（種明かし）：半透明の箱が積み重なった全体像。訪れた部屋は濃く、まだの部屋は淡く。たどった道筋の線。区分名と金額。
import * as THREE from 'three';
import { formatYen } from '../../js/format.js';
import { sectionColor } from '../../js/palette.js';
import { makeText } from './text3d.js';

export function buildOutside(L, colors) {
  const group = new THREE.Group();
  group.name = 'outside';
  group.visible = false;
  const boxes = new Map();
  const shrink = 0.12;
  for (const r of L.rooms) {
    const s = r.size.map((v) => Math.max(0.05, v - shrink * 2));
    const geo = new THREE.BoxGeometry(...s);
    const mat = new THREE.MeshBasicMaterial({ color: colors[r.id], transparent: true, opacity: 0.1, depthWrite: false, side: THREE.FrontSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...r.center);
    mesh.userData.roomId = r.id;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x2a2f3a, transparent: true, opacity: 0.3 }));
    edges.position.copy(mesh.position);
    group.add(mesh, edges);
    boxes.set(r.id, { mesh, edges });
  }
  // 全体の立方体の輪郭
  const E = L.edge;
  const whole = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(E, E, E)), new THREE.LineBasicMaterial({ color: 0x14181f, transparent: true, opacity: 0.8 }));
  whole.position.set(0, E / 2, 0);
  group.add(whole);

  // 区分の名前（いつもカメラの方を向く。奥にあっても読めるよう深度を無視。画面の上で大きさがほぼ一定になるよう、毎フレーム距離で拡大する）
  const labels = [];
  for (const s of L.sections) {
    const c = [0, 1, 2].map((k) => (s.box.min[k] + s.box.max[k]) / 2);
    const share = s.leafSum / L.totalOku;
    const fs = 1.0 + 1.1 * Math.cbrt(share); // 距離 60m のときの大きさ（m）
    const t = makeText({ text: `${s.name}\n${formatYen(s.value)}`, size: fs, color: 0x14181f, outline: 0xffffff, outlineWidth: '12%', outlineOpacity: 0.95, depthTest: false, renderOrder: 10, lineHeight: 1.15 });
    t.position.set(...c);
    t.userData = { section: s, fs, value: s.leafSum, chars: Math.max(s.name.length, 6) };
    group.add(t);
    labels.push(t);
  }
  // 道筋（チューブ）と、訪れた部屋の印
  const pathMat = new THREE.MeshBasicMaterial({ color: 0xff5a36, depthTest: false, transparent: true, opacity: 0.95 });
  let pathMesh = null;
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.9, 20, 14), new THREE.MeshBasicMaterial({ color: 0xff5a36, depthTest: false }));
  marker.renderOrder = 11;
  group.add(marker);

  function update(visited, trail, currentId) {
    for (const [id, b] of boxes) {
      const v = visited.has(id);
      b.mesh.material.opacity = id === currentId ? 0.85 : v ? 0.6 : 0.1;
      b.edges.material.opacity = id === currentId ? 1 : v ? 0.8 : 0.28;
      b.edges.material.color.set(id === currentId ? 0xff5a36 : 0x2a2f3a);
      b.mesh.renderOrder = v ? 2 : 1;
    }
    if (pathMesh) { group.remove(pathMesh); pathMesh.geometry.dispose(); pathMesh = null; }
    if (trail.length >= 2) {
      const path = new THREE.CurvePath();
      for (let i = 1; i < trail.length; i++) path.add(new THREE.LineCurve3(new THREE.Vector3(...trail[i - 1]), new THREE.Vector3(...trail[i])));
      pathMesh = new THREE.Mesh(new THREE.TubeGeometry(path, Math.max(8, trail.length * 6), 0.28, 8, false), pathMat);
      pathMesh.renderOrder = 9;
      group.add(pathMesh);
    }
    const cur = L.byId.get(currentId);
    marker.position.set(...(trail.length ? trail[trail.length - 1] : cur.center));
  }
  /** 文字をカメラに向け、距離に合わせて拡大し、重なる小さい区分の文字を隠す（大きい区分を優先） */
  function faceCamera(camera, vp) {
    const placed = [];
    const v = new THREE.Vector3();
    const pxPerM = (d) => vp.h / (2 * d * Math.tan((camera.fov * Math.PI) / 360));
    for (const t of [...labels].sort((a, b) => b.userData.value - a.userData.value)) {
      t.quaternion.copy(camera.quaternion);
      const d = camera.position.distanceTo(t.position);
      const k = d / 60;
      t.scale.setScalar(k);
      v.copy(t.position).project(camera);
      const x = (v.x + 1) / 2 * vp.w, y = (1 - v.y) / 2 * vp.h;
      const px = t.userData.fs * k * pxPerM(d);
      const r = { x0: x - (px * t.userData.chars) / 2, x1: x + (px * t.userData.chars) / 2, y0: y - px * 1.2, y1: y + px * 1.2 };
      const hit = placed.some((q) => r.x0 < q.x1 && q.x0 < r.x1 && r.y0 < q.y1 && q.y0 < r.y1);
      t.visible = !hit && v.z < 1;
      if (t.visible) placed.push(r);
    }
  }
  return { group, boxes, labels, update, faceCamera, pickables: [...boxes.values()].map((b) => b.mesh) };
}

export { sectionColor };
