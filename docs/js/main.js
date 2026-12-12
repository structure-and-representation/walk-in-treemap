// エントリ。組み立て（1回）→ 状態（時刻 t → FrameState）→ 反映 → 描画、をつなぐ。
// 構造と差し込み口は notes/architecture.md、テスト用の入口は notes/test-hooks.md。
import * as THREE from 'three';
import { loadBudget } from './data.js';
import { buildSceneModel } from './model.js';
import { buildStage } from './stage.js';
import { applyState } from './apply.js';
import { completeState, eyeState, topState, fixedDirector, cameraClearance } from './views.js';
import { WALL_HEIGHTS, MAX_PIXEL_RATIO } from './config.js';

const params = new URLSearchParams(location.search);
const view = params.get('view'); // 'top' | 'eye' | なし（出発点の部屋の目線）
const roomQuery = params.get('room'); // 部屋の ID（区分/部屋）または名前
const still = params.get('still') === '1'; // 撮影用。描画を止めて preserveDrawingBuffer を有効にする
const t0 = params.has('t') ? Number(params.get('t')) : 0;
const wall2 = params.has('wall2') ? Number(params.get('wall2')) : null; // 2階層目の壁の高さの比較用

const statusEl = document.getElementById('status');
const setStatus = (text) => { statusEl.textContent = text; statusEl.hidden = !text; };

let resolveReady, rejectReady;
const ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
ready.catch(() => {}); // 失敗は __wit.ready を待つ側が受け取る
// main が始まる前から ready を待てるように、先に置いておく
window.__wit = { ready };

async function main() {
  const { data, checks } = await loadBudget();
  if (!checks.ok) throw new Error(`データの検算に失敗: ${checks.errors.join(' / ')}`);
  for (const w of checks.warnings) console.warn(`[data] ${w}`);
  if (checks.notes.length) console.info(`[data] 丸めの差など ${checks.notes.length} 件:\n- ${checks.notes.join('\n- ')}`);
  console.info(`[data] total ${checks.total}億円、1階層目の合計 ${checks.topSum}、葉の合計 ${checks.leafSum}（${checks.sections}区分、葉${checks.leaves}）`);

  const wallHeights = wall2 != null && Number.isFinite(wall2) ? { ...WALL_HEIGHTS, 2: wall2 } : WALL_HEIGHTS;
  const model = buildSceneModel(data, { wallHeights });
  if (!model.checks.allDoorsOk) console.warn('[layout] 戸口を開けられない区間:', model.checks.failing);

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: still });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.getElementById('stage').appendChild(renderer.domElement);

  const stage = buildStage(model);
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
  const rig = { stage, viewport: viewport(), fadeEl: document.getElementById('fade') };
  const ctx = { model, get viewport() { return rig.viewport; }, params };

  // 差し込み口：director = { id, duration, at(t, ctx) => 部分的な FrameState }
  const startRoom = model.route.rooms[0];
  const eyeDirector = (q) => fixedDirector((c) => eyeState(c.model, q, c.viewport) ?? eyeState(c.model, startRoom, c.viewport), `eye:${q}`);
  let director;
  let warning = null;
  if (view === 'top') director = fixedDirector((c) => topState(c.model, c.viewport), 'top');
  else {
    const probe = roomQuery ? eyeState(model, roomQuery, rig.viewport) : null;
    if (roomQuery && !probe) warning = `部屋「${roomQuery}」が見つかりません。出発点の部屋を表示します。`;
    else if (probe?.warning) warning = probe.warning;
    director = eyeDirector(probe ? roomQuery : startRoom);
  }
  if (warning) console.warn(warning);

  let t = t0, current = null, camera = null;
  const render = () => {
    rig.viewport = viewport();
    current = completeState(director.at(t, ctx));
    camera = applyState(current, rig);
    renderer.render(stage.scene, camera);
    return current;
  };

  const setDirector = (d) => { director = d; t = 0; return render(); };
  const seek = (time) => { t = Number(time) || 0; return render(); };
  const goto = (roomId) => {
    const s = eyeState(model, roomId, viewport());
    if (!s) throw new Error(`部屋「${roomId}」が見つかりません`);
    if (s.warning) console.warn(s.warning);
    director = eyeDirector(roomId);
    render();
    return { ...current, clearance: cameraClearance(model, current) };
  };
  const state = () => ({
    ...current,
    director: director.id,
    duration: director.duration,
    clearance: cameraClearance(model, current),
    data: checks,
    model: { version: model.version, bounds: model.bounds, rooms: model.rooms.length, floors: model.floors.length, walls: model.walls.length, doors: model.doors.length, alcoves: model.alcoves.length, people: model.people.length, routeRooms: model.route.rooms.length, allDoorsOk: model.checks.allDoorsOk, layoutMs: Math.round(model.checks.layoutMs), warnings: model.warnings },
    render: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles },
  });
  // 順路のすべての部屋（または指定した部屋）で、入口に立つ状態のカメラが壁から離れているかを調べる（描画しない）
  const checkCameras = (ids = model.route.rooms) => ids.map((id) => {
    const s = eyeState(model, id, viewport());
    return s ? { id, position: s.camera.position, ...cameraClearance(model, s) } : { id, ok: false, error: 'not found' };
  });

  window.addEventListener('resize', () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(window.innerWidth, window.innerHeight);
    render();
  });

  Object.assign(window.__wit, {
    ready, seek, goto, state, setDirector, checkCameras, render,
    get duration() { return director.duration; },
    model, stage, renderer, THREE,
  });
  window.walkInTreemap = window.__wit; // 旧名（移行期間のみ）

  // 静止した場面なので、状態が変わったとき（seek・goto・リサイズ）だけ描く（R001-11）。
  // 再生ループは再生の担当が setDirector と seek を使って足す。
  render();
  setStatus(warning || '');
  document.body.dataset.ready = '1';
  resolveReady({ view: current.view, roomId: current.roomId, still });
}

main().catch((err) => {
  console.error(err);
  setStatus(`表示できませんでした：${/WebGL/i.test(err.message) ? 'このブラウザでは WebGL が使えません。' : err.message}`);
  document.body.dataset.error = '1';
  rejectReady(err);
});
