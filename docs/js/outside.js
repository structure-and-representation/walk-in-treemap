// 外から見る（種明かし）：半透明の箱が積み重なった全体像。訪れた部屋は濃く、まだの部屋は淡く。たどった道筋の線。区分名と金額。
// 予備費（1兆円の物差し）は全体の内側にあるので、部屋の床の隅の枠と同じ大きさの立方体（ここでは重ねて見えるよう点線）を、ほかの箱の手前に重ねて描き、名前を添える。
import * as THREE from 'three';
import { formatYen } from '../lib/format.js';
import { sectionColor, OUTSIDE } from './colors.js';
import { makeText } from './text3d.js';
import { UNIT } from './room.js';

/** 箱の12本の辺を点線（短い線分の集まり）で */
function dashedBox(min, max, dash = 1.2, gap = 0.6) {
  const pts = [];
  for (let a = 0; a < 3; a++) {
    const [b, c] = [0, 1, 2].filter((k) => k !== a);
    for (const vb of [min[b], max[b]]) for (const vc of [min[c], max[c]]) {
      for (let s = min[a]; s < max[a] - 0.01; s += dash + gap) {
        const p = [0, 0, 0], q = [0, 0, 0];
        p[b] = q[b] = vb; p[c] = q[c] = vc; p[a] = s; q[a] = Math.min(s + dash, max[a]);
        pts.push(...p, ...q);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

export function buildOutside(L, colors) {
  const group = new THREE.Group();
  group.name = 'outside';
  group.visible = false;
  const boxes = new Map();
  const shrink = 0.12;
  for (const r of L.rooms) {
    const s = r.size.map((v) => Math.max(0.05, v - shrink * 2));
    const geo = new THREE.BoxGeometry(...s);
    const mat = new THREE.MeshBasicMaterial({ color: colors[r.id], transparent: true, opacity: OUTSIDE.unvisited, depthWrite: false, side: THREE.FrontSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...r.center);
    mesh.userData.roomId = r.id;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: OUTSIDE.edge, transparent: true, opacity: 0.3 }));
    edges.position.copy(mesh.position);
    group.add(mesh, edges);
    boxes.set(r.id, { mesh, edges });
  }
  // 全体の立方体の輪郭
  const E = L.edge;
  const whole = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(E, E, E)), new THREE.LineBasicMaterial({ color: OUTSIDE.whole, transparent: true, opacity: 0.8 }));
  whole.position.set(0, E / 2, 0);
  group.add(whole);

  // 予備費（1兆円の物差し）：点線の立方体を、ほかの箱の手前に（深度を無視して）重ね、名前を添える
  const yobi = L.rooms.find((r) => r.name === '予備費');
  let yobiMark = null, yobiLabel = null;
  if (yobi) {
    const geo = dashedBox(yobi.box.min, yobi.box.max);
    yobiMark = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: UNIT.color, transparent: true, opacity: 1, depthTest: false }));
    yobiMark.renderOrder = 8;
    // 暗い下地（明るい箱の上でも見えるように、同じ点線を少しずらして2本）
    const under = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: OUTSIDE.background, transparent: true, opacity: 0.8, depthTest: false }));
    under.renderOrder = 7; under.position.set(0.15, -0.15, 0.15);
    group.add(under, yobiMark);
    yobiLabel = makeText({ text: `予備費 ${formatYen(yobi.value)}\n＝1兆円の立方体（一辺10m）`, size: 1.15, color: UNIT.color, outline: OUTSIDE.labelOutline, outlineWidth: '14%', outlineOpacity: 0.95, depthTest: false, renderOrder: 12, lineHeight: 1.15 });
    yobiLabel.position.set(yobi.center[0], yobi.box.max[1] + 2.2, yobi.center[2]);
    yobiLabel.userData = { fs: 1.15, chars: 14, lines: 2 };
    group.add(yobiLabel);
  }

  // 区分の名前（いつもカメラの方を向く。奥にあっても読めるよう深度を無視。画面の上で大きさがほぼ一定になるよう、毎フレーム距離で拡大する）
  const labels = [];
  for (const s of L.sections) {
    const c = [0, 1, 2].map((k) => (s.box.min[k] + s.box.max[k]) / 2);
    const share = s.leafSum / L.totalOku;
    const fs = 1.0 + 1.1 * Math.cbrt(share); // 距離 60m のときの大きさ（m）
    const t = makeText({ text: `${s.name}\n${formatYen(s.value)}`, size: fs, color: OUTSIDE.label, outline: OUTSIDE.labelOutline, outlineWidth: '12%', outlineOpacity: 0.9, depthTest: false, renderOrder: 10, lineHeight: 1.15 });
    t.position.set(...c);
    // 置く候補：区分の箱の中心、予備費から離れる向きへずらした位置（予備費の印と重ならないように）
    const away = yobi ? c.map((v, k) => v - yobi.center[k]) : [0, 0, 0];
    const al = Math.hypot(...away) || 1;
    const half = [0, 1, 2].map((k) => (s.box.max[k] - s.box.min[k]) / 2);
    const cands = [c, c.map((v, k) => v + (away[k] / al) * half[k] * 0.55), c.map((v, k) => v + (away[k] / al) * half[k] * 0.85)];
    t.userData = { section: s, fs, value: s.leafSum, chars: Math.max(s.name.length, 6), cands };
    group.add(t);
    labels.push(t);
  }
  // 道筋（チューブ）と、訪れた部屋の印
  const pathMat = new THREE.MeshBasicMaterial({ color: OUTSIDE.path, depthTest: false, transparent: true, opacity: 0.95 });
  let pathMesh = null;
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.9, 20, 14), new THREE.MeshBasicMaterial({ color: OUTSIDE.path, depthTest: false }));
  marker.renderOrder = 11;
  group.add(marker);

  function update(visited, trail, currentId) {
    for (const [id, b] of boxes) {
      const v = visited.has(id);
      b.mesh.material.opacity = id === currentId ? OUTSIDE.currentOpacity : v ? OUTSIDE.visited : OUTSIDE.unvisited;
      b.edges.material.opacity = id === currentId ? 1 : v ? 0.75 : 0.22;
      b.edges.material.color.set(id === currentId ? OUTSIDE.current : OUTSIDE.edge);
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
  const v = new THREE.Vector3();
  const toScreen = (p, camera, vp) => { v.set(...p).project(camera); return { x: (v.x + 1) / 2 * vp.w, y: (1 - v.y) / 2 * vp.h, z: v.z }; };
  const hitAny = (r, list) => list.some((q) => r.x0 < q.x1 && q.x0 < r.x1 && r.y0 < q.y1 && q.y0 < r.y1);
  /** 文字をカメラに向け、距離に合わせて拡大し、重なる小さい区分の文字を隠す（予備費の印と名前を最優先、次に大きい区分） */
  function faceCamera(camera, vp) {
    const placed = [];
    const pxPerM = (d) => vp.h / (2 * d * Math.tan((camera.fov * Math.PI) / 360));
    const rectOf = (pos, ud, k, d) => {
      const s = toScreen(pos, camera, vp);
      const px = ud.fs * k * pxPerM(d);
      const lines = ud.lines ?? 2;
      return { x0: s.x - (px * ud.chars) / 2, x1: s.x + (px * ud.chars) / 2, y0: s.y - px * 0.6 * lines, y1: s.y + px * 0.6 * lines, z: s.z };
    };
    if (yobi) {
      // 予備費の箱が画面で占める範囲（ほかの区分名を置かない）
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const x of [yobi.box.min[0], yobi.box.max[0]]) for (const y of [yobi.box.min[1], yobi.box.max[1]]) for (const z of [yobi.box.min[2], yobi.box.max[2]]) {
        const s = toScreen([x, y, z], camera, vp);
        x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
      }
      placed.push({ x0, x1, y0, y1, yobi: true });
      yobiLabel.quaternion.copy(camera.quaternion);
      const d = camera.position.distanceTo(yobiLabel.position);
      const k = d / 60;
      yobiLabel.scale.setScalar(k);
      const r = rectOf(yobiLabel.position.toArray(), yobiLabel.userData, k, d);
      yobiLabel.visible = r.z < 1;
      if (yobiLabel.visible) placed.push(r);
    }
    for (const t of [...labels].sort((a, b) => b.userData.value - a.userData.value)) {
      t.quaternion.copy(camera.quaternion);
      t.visible = false;
      for (const c of t.userData.cands) {
        const d = camera.position.distanceTo(new THREE.Vector3(...c));
        const k = d / 60;
        const r = rectOf(c, t.userData, k, d);
        if (r.z >= 1 || hitAny(r, placed)) continue;
        t.position.set(...c); t.scale.setScalar(k); t.visible = true; placed.push(r);
        break;
      }
    }
    return placed;
  }
  /** 予備費の名前と区分名が重なっていないか（検査用）：画面の上の長方形 */
  function labelRects(camera, vp) {
    const out = [];
    const all = (yobiLabel ? [yobiLabel] : []).concat(labels);
    for (const t of all) {
      if (!t.visible) continue;
      const d = camera.position.distanceTo(t.position), k = d / 60;
      const pxPerM = vp.h / (2 * d * Math.tan((camera.fov * Math.PI) / 360));
      const s = toScreen(t.position.toArray(), camera, vp);
      const px = t.userData.fs * k * pxPerM;
      out.push({ name: t === yobiLabel ? '予備費' : t.userData.section.name, x0: s.x - (px * t.userData.chars) / 2, x1: s.x + (px * t.userData.chars) / 2, y0: s.y - px * 0.6 * (t.userData.lines ?? 2), y1: s.y + px * 0.6 * (t.userData.lines ?? 2) });
    }
    return out;
  }
  return { group, boxes, labels, update, faceCamera, labelRects, yobiLabel, pickables: [...boxes.values()].map((b) => b.mesh) };
}


