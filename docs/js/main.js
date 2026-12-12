// エントリ。組み立て（1回）→ 状態（時刻 t → FrameState）→ 反映 → 描画、をつなぐ。
// 構造と差し込み口は notes/architecture.md、テスト用の入口は notes/test-hooks.md。
// 既定は「順路のフィルム」：timeline.json → camera/rail.js（buildFilm）→ 時計（ui/clock.js）と再生操作・字幕（ui/player.js）。
import * as THREE from 'three';
import { loadBudget } from './data.js';
import { buildSceneModel } from './model.js';
import { buildStage } from './stage.js';
import { applyState } from './apply.js';
import { completeState, eyeState, topState, fixedDirector, cameraClearance } from './views.js';
import { placeCrowd } from './crowd.js';
import { formatYen } from './format.js';
import { buildFilm, filmDirector } from './camera/rail.js';
import { CONFIG_PRESETS } from './camera/railPath.js';
import { createClock } from './ui/clock.js';
import { createPlayer } from './ui/player.js';
import { WALL_HEIGHTS, MAX_PIXEL_RATIO, CAMERA } from './config.js';

const params = new URLSearchParams(location.search);
const view = params.get('view'); // なし／'film'：順路を再生 | 'top' | 'eye'（固定の画）
const roomQuery = params.get('room'); // 部屋の ID（区分/部屋）または名前（?view=eye のとき）
const still = params.get('still') === '1'; // 撮影用。preserveDrawingBuffer を有効にし、自動再生しない
const hasT = params.has('t');
const t0 = hasT ? Number(params.get('t')) || 0 : 0;
const wall2 = params.has('wall2') ? Number(params.get('wall2')) : null; // 2階層目の壁の高さ（既定 1.1m。比較用に 2.5 など）
const crowd = params.get('crowd') !== '0'; // 0 なら人影を1部屋1人（model.js の配置）にする
const filmMode = !view || view === 'film';
// 角の扱いの比較用：&rail=asDesigned|longWindow|relaxedYaw（railPath.js の CONFIG_PRESETS）。既定は timeline.json の params
const railPreset = CONFIG_PRESETS[params.get('rail')] ?? null;

const statusEl = document.getElementById('status');
const setStatus = (text) => { statusEl.textContent = text; statusEl.hidden = !text; };

let resolveReady, rejectReady;
const ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
ready.catch(() => {}); // 失敗は __wit.ready を待つ側が受け取る
// main が始まる前から ready を待てるように、先に置いておく
window.__wit = { ready };

async function loadTimeline() {
  const res = await fetch('./data/timeline.json');
  if (!res.ok) throw new Error(`timeline.json を読めません（${res.status}）`);
  return res.json();
}

async function main() {
  const [{ data, checks }, timeline] = await Promise.all([loadBudget(), filmMode ? loadTimeline() : null]);
  if (!checks.ok) throw new Error(`データの検算に失敗: ${checks.errors.join(' / ')}`);
  for (const w of checks.warnings) console.warn(`[data] ${w}`);
  if (checks.notes.length) console.info(`[data] 丸めの差など ${checks.notes.length} 件:\n- ${checks.notes.join('\n- ')}`);
  console.info(`[data] total ${checks.total}億円、1階層目の合計 ${checks.topSum}、葉の合計 ${checks.leafSum}（${checks.sections}区分、葉${checks.leaves}）`);

  const wallHeights = wall2 != null && Number.isFinite(wall2) && wall2 > 0 ? { ...WALL_HEIGHTS, 2: wall2 } : WALL_HEIGHTS;
  const model = buildSceneModel(data, { wallHeights });
  if (!model.checks.allDoorsOk) console.warn('[layout] 戸口を開けられない区間:', model.checks.failing);

  // 順路のフィルム（タイムライン → 経路と字幕の時刻）。固定の画のときも人影の配置のために作る
  const film = buildFilm(model, timeline ?? await loadTimeline(), railPreset ? { rail: { Lb: railPreset.Lb, Lf: railPreset.Lf, yawWalk: railPreset.yawWalk } } : {});
  for (const w of film.warnings) console.info(`[rail] ${w}`);
  // 人影：大きい部屋ほど多く、歩く経路から離して置く（crowd.js、規則は config.js の PEOPLE）
  if (crowd) model.people = placeCrowd(model, { paths: film.polylines });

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
  let reveal = null; // 種明かし（reveal.js）の差し込み口。null のあいだは終点で止まったまま
  const makeFilmDirector = () => filmDirector(film, reveal);
  let director;
  let warning = null;
  if (filmMode) director = makeFilmDirector();
  else if (view === 'top') director = fixedDirector((c) => topState(c.model, c.viewport), 'top');
  else {
    const probe = roomQuery ? eyeState(model, roomQuery, rig.viewport) : null;
    if (roomQuery && !probe) warning = `部屋「${roomQuery}」が見つかりません。出発点の部屋を表示します。`;
    else if (probe?.warning) warning = probe.warning;
    director = eyeDirector(probe ? roomQuery : startRoom);
  }
  if (warning) console.warn(warning);

  // ---- 時計・再生操作・字幕（順路のフィルムのときだけ）
  const clock = createClock({ duration: film.duration });
  let player = null;
  const byId = new Map(model.rooms.map((r) => [r.id, r]));
  const roomText = (id) => {
    const r = byId.get(id);
    if (!r) return '';
    const parent = r.parentId ? byId.get(r.parentId) : null;
    return `いまいる部屋：${r.name}${parent ? `（${parent.name}）` : ''}、${formatYen(r.value)}`;
  };

  let t = filmMode ? 0 : t0, current = null, camera = null;
  const render = () => {
    rig.viewport = viewport();
    current = completeState(director.at(t, ctx));
    camera = applyState(current, rig);
    renderer.render(stage.scene, camera);
    if (player) player.subtitles.setRoom(roomText(current.roomId));
    return current;
  };
  // 時計の時刻が変わるたびに描く（再生中は毎フレーム、一時停止中はシークのたび）。同じ t → 同じ画
  clock.subscribe((time) => { t = time; render(); }, { immediate: false });

  const setDirector = (d) => { director = d; t = 0; clock.seek(0); return render(); };
  // 順路上の時刻 t へ飛んで描く（補間しない）。フィルムでは時計も同じ時刻にする（シークバー・字幕が追従）
  const seek = (time) => {
    const v = Number(time) || 0;
    if (filmMode && director.id.startsWith('film')) { clock.seek(v); t = clock.time; }
    else t = v;
    return render();
  };
  const goto = (roomId) => {
    const s = eyeState(model, roomId, viewport());
    if (!s) throw new Error(`部屋「${roomId}」が見つかりません`);
    if (s.warning) console.warn(s.warning);
    clock.pause();
    director = eyeDirector(roomId);
    render();
    return { ...current, clearance: cameraClearance(model, current) };
  };
  // 種明かしの差し込み：{ at(u, ctx, endPose) → 部分的な FrameState }。u は種明かしの開始からの秒
  const setReveal = (r) => { reveal = r; if (filmMode) director = makeFilmDirector(); return render(); };
  const state = () => ({
    ...current,
    director: director.id,
    duration: director.duration,
    clock: { t: clock.time, playing: clock.playing, ended: clock.ended },
    clearance: cameraClearance(model, current),
    data: checks,
    model: { version: model.version, bounds: model.bounds, rooms: model.rooms.length, floors: model.floors.length, walls: model.walls.length, doors: model.doors.length, alcoves: model.alcoves.length, people: model.people.length, routeRooms: model.route.rooms.length, allDoorsOk: model.checks.allDoorsOk, layoutMs: Math.round(model.checks.layoutMs), warnings: model.warnings, wallHeights: model.wallHeights },
    film: { duration: film.duration, walkEnd: film.walkEnd, revealDuration: film.revealDuration, warnings: film.warnings },
    render: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles },
  });
  // 順路のすべての部屋（または指定した部屋）で、入口に立つ状態のカメラが壁から離れているかを調べる（描画しない）
  const checkCameras = (ids = model.route.rooms) => ids.map((id) => {
    const s = eyeState(model, id, viewport());
    return s ? { id, position: s.camera.position, ...cameraClearance(model, s) } : { id, ok: false, error: 'not found' };
  });
  // 順路の全時刻で、カメラと壁の距離が下限（CAMERA.wallClearance）以上かを調べる（描画しない）
  const checkRail = ({ dt = 0.05, from = 0, to = film.walkEnd } = {}) => {
    let min = Infinity, at = null;
    const bad = [];
    for (let tt = from; tt <= to + 1e-9; tt += dt) {
      const s = completeState(filmDirector(film).at(tt, ctx));
      const c = cameraClearance(model, s);
      if (c.distance < min) { min = c.distance; at = { t: +tt.toFixed(3), roomId: s.roomId, position: s.camera.position, wallId: c.wallId }; }
      if (!c.ok) bad.push({ t: +tt.toFixed(3), distance: c.distance, wallId: c.wallId, roomId: s.roomId, inBounds: c.inBounds });
    }
    return { dt, samples: Math.floor((to - from) / dt) + 1, min, at, limit: CAMERA.wallClearance, ok: bad.length === 0, bad: bad.slice(0, 50), badCount: bad.length };
  };

  window.addEventListener('resize', () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(window.innerWidth, window.innerHeight);
    render();
  });

  Object.assign(window.__wit, {
    ready, seek, goto, state, setDirector, setReveal, checkCameras, checkRail, render,
    get duration() { return director.duration; },
    model, film, clock, stage, renderer, THREE,
    get player() { return player; },
  });
  window.walkInTreemap = window.__wit; // 旧名（移行期間のみ）

  if (filmMode) {
    // ?t=秒 や撮影（still）では開始画面を出さず、その時刻で止めておく
    player = createPlayer({ clock, cues: film.cues, showStart: !hasT && !still });
    if (hasT) clock.seek(t0);
  }
  render();
  setStatus(warning || '');
  document.body.dataset.ready = '1';
  resolveReady({ view: current.view, roomId: current.roomId, still, duration: director.duration });
}

main().catch((err) => {
  console.error(err);
  setStatus(`表示できませんでした：${/WebGL/i.test(err.message) ? 'このブラウザでは WebGL が使えません。' : err.message}`);
  document.body.dataset.error = '1';
  rejectReady(err);
});
