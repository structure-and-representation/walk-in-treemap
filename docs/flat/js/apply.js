// 状態の反映：FrameState → three のオブジェクト。ここだけが副作用を持つ（views.js の関数はすべて純関数）。
// 同じ状態を2回反映すると同じ画になる（経過時間や前回の値に依存しない）。
import * as THREE from 'three';

const euler = new THREE.Euler();

/**
 * @param state  views.js の FrameState（completeState 済み）
 * @param rig    { stage, viewport: { width, height }, fadeEl? }
 * @returns 描画に使うカメラ
 */
export function applyState(state, rig) {
  const { stage, viewport } = rig;
  const c = state.camera;
  const aspect = viewport.width / viewport.height;
  const cam = c.kind === 'orthographic' ? stage.cameras.orthographic : stage.cameras.perspective;
  cam.position.set(...c.position);
  // yaw は 2D の方位。three のカメラは既定で -Z を向くので、Y 軸まわりの角は -yaw - π/2（rail-camera.md 8.3）
  cam.quaternion.setFromEuler(euler.set(c.pitch, -c.yaw - Math.PI / 2, 0, 'YXZ'));
  if (c.kind === 'orthographic') {
    // fit（収めたい範囲の半幅・半高さ）があれば、今の画面比で全体が収まるように frustum を作り直す
    let f = c.frustum;
    if (c.fit) { const hh = Math.max(c.fit.halfH, c.fit.halfW / aspect); f = { left: -hh * aspect, right: hh * aspect, top: hh, bottom: -hh }; }
    cam.left = f.left; cam.right = f.right; cam.top = f.top; cam.bottom = f.bottom;
  } else {
    cam.fov = c.fov; cam.aspect = aspect;
  }
  cam.near = c.near; cam.far = c.far; cam.zoom = 1;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();

  const { scene, parts } = stage;
  scene.fog.near = state.fog.near; scene.fog.far = state.fog.far;
  parts.grid.material.opacity = state.grid.opacity;
  parts.grid.visible = state.grid.opacity > 0;
  for (const [level, mesh] of Object.entries(parts.walls.userData.byLevel)) {
    const k = state.walls.heightScale[level] ?? 1;
    mesh.scale.y = Math.max(1e-4, k);
    mesh.visible = k > 0;
  }
  parts.people.userData.material.opacity = state.people.opacity;
  parts.people.visible = state.people.opacity > 0;
  if (rig.fadeEl) rig.fadeEl.style.opacity = String(state.fade ?? 0);
  // 3Dの文字（text/labels.js の createLabels の戻り値。setOpacity を持つ）。main.js が rig.text3d に置いたときだけ
  if (rig.text3d?.setOpacity) rig.text3d.setOpacity(state.text3d?.opacity ?? 1);
  return cam;
}
