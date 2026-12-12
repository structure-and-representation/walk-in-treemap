// 時刻 t から画を決めるための「状態」と、今回用意した2種類の状態（入口に立つ・真上）。
// すべて純関数（three にも DOM にも依存しない）。状態の形と差し込み口は notes/architecture.md。
import { EYE_HEIGHT, CAMERA, FOG, GRID_OPACITY } from './config.js';
import { findRoom, standingRoom, wallDistance } from './model.js';

/**
 * FrameState（状態）。applyState(state, rig) がこれを three に反映する。
 *   camera.yaw は 2D の方位（rad。+x 方向が 0、+y（3D の +z）方向が +π/2）。pitch は上が正。
 *   前方ベクトル = (cos yaw·cos pitch, sin pitch, sin yaw·cos pitch)（x, 高さ, z）。
 *   真上から見下ろして画面の上が 2D の上（-y）になるのは yaw = -π/2, pitch = -π/2。
 */
export const DEFAULT_STATE = Object.freeze({
  t: 0,
  view: 'eye',
  roomId: null,
  camera: { kind: 'perspective', position: [0, EYE_HEIGHT, 0], yaw: 0, pitch: 0, fov: CAMERA.fov, near: CAMERA.near, far: CAMERA.far, frustum: null },
  fog: { near: FOG.near, far: FOG.far },
  grid: { opacity: GRID_OPACITY },
  walls: { heightScale: { 1: 1, 2: 1 } },
  people: { opacity: 1 },
  text3d: { opacity: 1 }, // 壁面・床の3Dの文字（text/ の担当）の濃さ。種明かしで下げる
  fade: 0,
  reveal: null, // 種明かしの間だけ { phase, u, route, overlay, title, endCard }（4章）
});

/** 部分的な状態に既定値を補う（差し込む側は変えたいところだけ返せばよい）。 */
export function completeState(s = {}) {
  const d = DEFAULT_STATE;
  return {
    ...d, ...s,
    camera: { ...d.camera, ...(s.camera ?? {}) },
    fog: { ...d.fog, ...(s.fog ?? {}) },
    grid: { ...d.grid, ...(s.grid ?? {}) },
    walls: { heightScale: { ...d.walls.heightScale, ...(s.walls?.heightScale ?? {}) } },
    people: { ...d.people, ...(s.people ?? {}) },
    text3d: { ...d.text3d, ...(s.text3d ?? {}) },
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * 「指定した部屋の入口に立つ」姿勢。
 * - 順路の部屋：入ってくる戸口から entryInset（奥行きの45%まで）入った点に立ち、出ていく戸口の方を向く
 *   （戸口越しに次の部屋が見える）。最後の部屋は部屋の中心の方を向く。
 * - 出発点の部屋（入る戸口がない）：出ていく戸口の反対側の壁際に立ち、戸口の方を向く。
 * - 区画（hall）：最初に入る部屋。床区画・くぼみ：それを含む部屋に立ち、その区画の中心を向く。
 * @returns {{ x, y, yaw, roomId, standingId, warning }} 座標は 2D（m）
 */
export function eyePose(model, query) {
  const { room, warning } = findRoom(model, query);
  if (!room) return null;
  const stand = standingRoom(model, room);
  if (!stand) return { warning: `「${room.id}」に立てる部屋がない` };
  const entry = model.doors.find((d) => d.to === stand.id && d.x != null);
  const exit = model.doors.find((d) => d.from === stand.id && d.x != null);
  const depthAlong = (n) => (n.nx !== 0 ? stand.x1 - stand.x0 : stand.y1 - stand.y0);
  let x, y, lookX, lookY;
  if (entry) {
    const a = Math.min(CAMERA.entryInset, depthAlong(entry) * 0.45);
    x = entry.x + entry.nx * a; y = entry.y + entry.ny * a;
  } else if (exit) {
    // 4つの壁の中点（壁から entryInset 内側）のうち、出ていく戸口から最も遠い点（浅い部屋でも部屋の床が画に入る）
    const a = Math.min(CAMERA.entryInset, Math.min(stand.x1 - stand.x0, stand.y1 - stand.y0) * 0.45);
    const cx = (stand.x0 + stand.x1) / 2, cy = (stand.y0 + stand.y1) / 2;
    const cands = [[stand.x0 + a, cy], [stand.x1 - a, cy], [cx, stand.y0 + a], [cx, stand.y1 - a]];
    [x, y] = cands.sort((p, q) => Math.hypot(q[0] - exit.x, q[1] - exit.y) - Math.hypot(p[0] - exit.x, p[1] - exit.y))[0];
  } else {
    x = (stand.x0 + stand.x1) / 2; y = (stand.y0 + stand.y1) / 2;
  }
  if (room.id !== stand.id) { lookX = (room.x0 + room.x1) / 2; lookY = (room.y0 + room.y1) / 2; }
  else if (exit) { lookX = exit.x; lookY = exit.y; }
  else { lookX = (stand.x0 + stand.x1) / 2; lookY = (stand.y0 + stand.y1) / 2; }
  // 見る先が近すぎるときは、入ってきた向きのまま奥を見る
  if (Math.hypot(lookX - x, lookY - y) < 1.5 && entry) { lookX = x + entry.nx; lookY = y + entry.ny; }
  // 部屋の内側（壁面から wallClearance）に収める
  const m = model.wallThickness / 2 + CAMERA.wallClearance;
  x = clamp(x, stand.x0 + m, stand.x1 - m); y = clamp(y, stand.y0 + m, stand.y1 - m);
  return { x, y, yaw: Math.atan2(lookY - y, lookX - x), roomId: room.id, standingId: stand.id, warning };
}

/** 部屋の入口に立つ目線の状態。vp = { width, height }（CSS px） */
export function eyeState(model, query, vp, t = 0) {
  const p = eyePose(model, query);
  if (!p || p.x == null) return null;
  return completeState({
    t, view: 'eye', roomId: p.roomId, standingId: p.standingId, warning: p.warning ?? null,
    camera: { kind: 'perspective', position: [p.x, EYE_HEIGHT, p.y], yaw: p.yaw, pitch: 0, fov: CAMERA.fov, near: CAMERA.near, far: CAMERA.far, aspect: vp.width / vp.height },
  });
}

/** 真上からの正射影。全体が画面に収まる。画面の上 = 2D の上（-y = 3D の -z）。 */
export function topState(model, vp, t = 0) {
  const { width: W, height: H } = model.bounds;
  const aspect = vp.width / vp.height;
  const hh = Math.max((H / 2) * CAMERA.topMargin, ((W / 2) * CAMERA.topMargin) / aspect);
  return completeState({
    t, view: 'top', roomId: null,
    camera: {
      kind: 'orthographic', position: [W / 2, CAMERA.topHeight, H / 2], yaw: -Math.PI / 2, pitch: -Math.PI / 2,
      near: 1, far: CAMERA.topHeight + 100, frustum: { left: -hh * aspect, right: hh * aspect, top: hh, bottom: -hh }, aspect,
      fit: { halfW: (W / 2) * CAMERA.topMargin, halfH: (H / 2) * CAMERA.topMargin },
    },
    fog: { near: 1e5, far: 2e5 }, // 実質なし
    grid: { opacity: 0 },
    people: { opacity: 1 },
  });
}

/** t によらず同じ状態を返す差し込み（今回の ?view= と goto 用）。 */
export function fixedDirector(make, id = 'fixed') {
  return { id, duration: 0, at: (t, ctx) => ({ ...make(ctx), t }) };
}

/** 状態のカメラが壁から十分離れているか（goto の検査。カメラが壁の中に入らないこと）。 */
export function cameraClearance(model, state) {
  const [x, , z] = state.camera.position;
  const { distance, wallId } = wallDistance(model, x, z);
  const inBounds = x > 0 && z > 0 && x < model.bounds.width && z < model.bounds.height;
  return { distance, wallId, inBounds, ok: inBounds && distance >= CAMERA.wallClearance - 1e-6 };
}
