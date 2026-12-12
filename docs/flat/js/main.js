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
import { formatYen } from '../../lib/format.js';
import { buildFilm, filmDirector } from './camera/rail.js';
import { CONFIG_PRESETS } from './camera/railPath.js';
import { planReveal, revealState, toFrameState, buildRouteRibbon, ribbonDrawCount, ROUTE_MODES } from './camera/reveal.js';
import { fitTransform, DEFAULT_INSETS } from './camera/fit.js';
import { createTreemap2D } from './overlay/treemap2d.js';
import { reducedFilm } from './reduced.js';
import { createRevealChecks } from './revealChecks.js';
import { createClock } from './ui/clock.js';
import { createPlayer } from './ui/player.js';
import { WALL_HEIGHTS, MAX_PIXEL_RATIO, CAMERA, GRID_OPACITY } from './config.js';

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
// 種明かしの順路の線：&route=fade（既定：途中だけ見せ、最後は消す）|keep|hide
const routeMode = ROUTE_MODES.includes(params.get('route')) ? params.get('route') : undefined;
// 動きを減らす設定：既定はシステムの設定（prefers-reduced-motion）。&reduced=1|0 で上書き（確認用）
const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const reducedParam = params.has('reduced') ? params.get('reduced') === '1' : null;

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
  // 止まって見回す点の近くにも置かない（見回しの画の正面を人影がふさがないように）
  const stopPoints = [film.at(0), ...film.events.filter((e) => ['stop', 'halt', 'peek', 'end'].includes(e.type)).map((e) => film.at(e.t))].map((p) => ({ x: p.x, y: p.y }));
  const viewPoses = [];
  for (let tt = 0; tt <= film.walkEnd; tt += 0.25) { const p = film.at(tt); if (p.fade < 0.5) viewPoses.push({ x: p.x, y: p.y, yaw: p.yaw }); }
  if (crowd) model.people = placeCrowd(model, { paths: film.polylines, avoid: stopPoints, views: viewPoses });

  // 金額の表示は budget.json の値を正とする（場面モデルの value は内訳の合計に直してあり、1〜2億円ずれる区分がある）
  const budgetByPath = new Map();
  (function walk(n, path) { for (const c of n.children ?? []) { const p = path ? `${path}/${c.name}` : c.name; budgetByPath.set(p, c.value); walk(c, p); } })(data, '');

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: still });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.getElementById('stage').appendChild(renderer.domElement);

  const stage = buildStage(model);
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
  // 余白（fitTransform に渡す）：既定の余白＋セーフエリア。3D・重ね表示・判定で同じ値を使う。
  // 下は、操作部（約66px）の上に字幕1行（約55px）が載っても地図にかからない 128px（DEFAULT_INSETS の 72px では T18 の字幕が地図の下端に重なった）
  const probe = document.getElementById('safe-probe');
  const BASE_INSETS = { ...DEFAULT_INSETS, bottom: 128 };
  const readInsets = () => {
    const cs = probe ? getComputedStyle(probe) : null;
    const px = (k) => (cs ? parseFloat(cs[k]) || 0 : 0);
    return { top: BASE_INSETS.top + px('paddingTop'), right: BASE_INSETS.right + px('paddingRight'), bottom: BASE_INSETS.bottom + px('paddingBottom'), left: BASE_INSETS.left + px('paddingLeft') };
  };
  const rig = { stage, viewport: viewport(), insets: readInsets(), fadeEl: document.getElementById('fade'), text3d: null };
  const ctx = { model, get viewport() { return rig.viewport; }, get revealViewport() { return { ...rig.viewport, insets: rig.insets }; }, params };

  // ---- 種明かし（camera/reveal.js）：レールの終点から、真上の俯瞰 → 2D ツリーマップへ
  // 歩いた順路の線：レールの区間を暗転で区切った塊（run）ごとに1本の折れ線にする（暗転のところで途切れる）
  const routeSegments = [];
  film.polylines.forEach((pl, i) => {
    const run = film.segments[i]?.run;
    const pts = pl.map((p) => [p.x, p.y]);
    if (i > 0 && film.segments[i - 1]?.run === run && routeSegments.length) routeSegments.at(-1).push(...pts.slice(1));
    else routeSegments.push(pts);
  });
  let reduced = reducedParam ?? !!motionQuery?.matches;
  const makePlan = () => planReveal({
    layout: model.bounds, start: film.endPose, wallHeights: model.wallHeights,
    route: { segments: routeSegments }, routeMode, reducedMotion: reduced,
  });
  let plan = makePlan();
  if (Math.abs(plan.duration - film.revealDuration) > 1e-6) console.warn(`[reveal] 種明かしの長さ ${plan.duration}秒 と timeline.json の reveal.phases の合計 ${film.revealDuration}秒 が違う`);
  const revealHook = { id: 'reveal', at: (u, c) => toFrameState(revealState(u, plan, c.revealViewport), film.walkEnd + u, GRID_OPACITY) };

  // 順路の線（床の上 3cm の帯）
  const ribbon = buildRouteRibbon(routeSegments, { width: 0.6, y: 0.03 });
  const routeGeo = new THREE.BufferGeometry();
  routeGeo.setAttribute('position', new THREE.BufferAttribute(ribbon.positions, 3));
  const routeMat = new THREE.MeshBasicMaterial({ color: '#d2452b', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
  const routeMesh = new THREE.Mesh(routeGeo, routeMat);
  routeMesh.name = 'route'; routeMesh.renderOrder = 1; routeMesh.visible = false;
  stage.root.add(routeMesh);

  // 2D の重ね表示（線とラベル。塗りなし）。色は空間と同じ（palette.js が場面モデルに入れた rooms[].color）
  const overlayEl = document.getElementById('overlay');
  const ov = filmMode ? createTreemap2D({
    container: overlayEl, layout: { ...model, route: { rooms: timeline?.route ?? model.route.rooms } }, budget: data,
    colors: (_s, _i, room) => room.color, fill: false,
  }) : null;
  ov?.setLineOpacity(0);
  ov?.setProgress(0);

  // 表題と終わりの画面（ツリーマップは覆わない）
  const panel = document.getElementById('reveal-panel');
  const panelEnd = panel.querySelector('.end');
  const againBtn = panel.querySelector('.again');
  const srcLink = (data.sources ?? [])[0];
  panel.querySelector('.total').textContent = `総額${formatYen(data.total)}`;
  panel.querySelector('.source').innerHTML = '';
  {
    const p = panel.querySelector('.source');
    p.append('出典：');
    if (srcLink) {
      const a = document.createElement('a');
      a.href = srcLink.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.textContent = '財務省「令和8年度予算の説明」';
      p.append(a);
    } else p.append('財務省');
  }
  let fitKey = '', fit = null;
  const currentFit = () => {
    const vp = ctx.revealViewport, key = `${vp.width}x${vp.height}:${Object.values(vp.insets).join(',')}`;
    if (key !== fitKey) {
      fit = fitTransform(model.bounds, vp); fitKey = key;
      ov?.setTransform(fit);
      placePanel(fit);
    }
    return fit;
  };
  function placePanel(f) {
    const m = f.mapRect;
    const portrait = !(f.orientation === 'landscape' && m.left >= 220);
    panel.classList.toggle('is-portrait', portrait);
    const side = 10 * f.s; // 1兆円 = 100㎡ = 10m 四方
    panel.querySelector('.scale').innerHTML = `<span class="scale-key" style="width:${side.toFixed(1)}px;height:${side.toFixed(1)}px"></span>1兆円 = 100㎡（10m 四方）`;
    if (!portrait) Object.assign(panel.style, { left: `${Math.max(16, rig.insets.left + 8)}px`, top: `${m.top}px`, bottom: 'auto', width: `${m.left - Math.max(16, rig.insets.left + 8) - 24}px` });
    else Object.assign(panel.style, { left: `${m.left}px`, top: 'auto', bottom: `${window.innerHeight - m.top + 12}px`, width: `${m.width}px` });
  }
  againBtn.addEventListener('click', () => {
    againBtn.blur();
    clock.seek(0);
    clock.play();
  });

  // 差し込み口：director = { id, duration, at(t, ctx) => 部分的な FrameState }
  const startRoom = model.route.rooms[0];
  const eyeDirector = (q) => fixedDirector((c) => eyeState(c.model, q, c.viewport) ?? eyeState(c.model, startRoom, c.viewport), `eye:${q}`);
  let reveal = revealHook; // 種明かしの差し込み口（setReveal で差し替えられる。null なら終点で止まったまま）
  // 動きを減らす設定では、歩く区間を静止画の溶暗つなぎにしたフィルム（reduced.js）を使う
  const makeFilmDirector = () => filmDirector(reduced ? { ...film, at: reducedFilm(film).at } : film, reveal);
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
    return `いまいる部屋：${r.name}${parent ? `（${parent.name}）` : ''}、${formatYen(budgetByPath.get(r.id) ?? r.value)}`;
  };

  let t = filmMode ? 0 : t0, current = null, camera = null;
  const render = () => {
    rig.viewport = viewport();
    rig.insets = readInsets();
    current = completeState(director.at(t, ctx));
    camera = applyState(current, rig);
    applyReveal(current.reveal);
    renderer.render(stage.scene, camera);
    if (player) player.subtitles.setRoom(current.reveal ? '' : roomText(current.roomId));
    return current;
  };
  // 種明かしの項目（FrameState.reveal）を、順路の線・重ね表示・表題と終わりの画面に写す。reveal がなければ隠す
  function applyReveal(rv) {
    const r = rv?.route;
    routeGeo.setDrawRange(0, r ? ribbonDrawCount(ribbon, r.draw) : 0);
    routeMat.opacity = r?.opacity ?? 0;
    routeMesh.visible = !!r && r.opacity > 0 && r.draw > 0;
    if (ov) {
      const show = !!rv && (rv.overlay.progress > 0 || rv.overlay.lineOpacity > 0);
      overlayEl.hidden = !show;
      if (show) { currentFit(); ov.setProgress(rv.overlay.progress); ov.setLineOpacity(rv.overlay.lineOpacity); }
      else { ov.setProgress(0); ov.setLineOpacity(0); }
    }
    const titleO = rv?.title.opacity ?? 0, endO = rv?.endCard.opacity ?? 0;
    panel.hidden = !(titleO > 0 || endO > 0);
    if (!panel.hidden) {
      currentFit();
      panel.style.opacity = String(titleO > 0 ? 1 : endO);
      panel.querySelector('h2').style.opacity = panel.querySelector('.scale').style.opacity = String(Math.max(titleO, endO));
      panelEnd.style.opacity = String(endO);
      const live = endO >= 0.5;
      panelEnd.style.pointerEvents = live ? 'auto' : 'none';
      panelEnd.style.visibility = endO > 0 ? 'visible' : 'hidden';
      againBtn.tabIndex = live ? 0 : -1;
    }
  }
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
  // 動きを減らす設定が変わったら、Director を作り直す（同じ t のまま）
  const setReduced = (on) => { reduced = !!on; plan = makePlan(); if (filmMode && director.id.startsWith('film')) director = makeFilmDirector(); return render(); };
  if (motionQuery && reducedParam == null) {
    const onChange = (e) => setReduced(e.matches);
    if (motionQuery.addEventListener) motionQuery.addEventListener('change', onChange); else motionQuery.addListener(onChange);
  }
  const checks2 = ov ? createRevealChecks({ model, renderer, ov, getCamera: () => camera, getFit: currentFit, render }) : null;
  const state = () => ({
    ...current,
    director: director.id,
    duration: director.duration,
    clock: { t: clock.time, playing: clock.playing, ended: clock.ended },
    clearance: cameraClearance(model, current),
    data: checks,
    model: { version: model.version, bounds: model.bounds, rooms: model.rooms.length, floors: model.floors.length, walls: model.walls.length, doors: model.doors.length, alcoves: model.alcoves.length, people: model.people.length, routeRooms: model.route.rooms.length, allDoorsOk: model.checks.allDoorsOk, layoutMs: Math.round(model.checks.layoutMs), warnings: model.warnings, wallHeights: model.wallHeights },
    film: { duration: film.duration, walkEnd: film.walkEnd, revealDuration: film.revealDuration, warnings: film.warnings },
    reveal: { duration: plan.duration, routeMode: plan.routeMode, reducedMotion: plan.reducedMotion, start: plan.start, fit: fit && { s: fit.s, mapRect: fit.mapRect, insets: fit.insets } },
    reduced,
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
    ready, seek, goto, state, setDirector, setReveal, setReduced, checkCameras, checkRail, render,
    revealCheck: () => checks2?.check(), revealPixelCheck: (o) => checks2?.pixelCheck(o), overlay: ov, rig,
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
