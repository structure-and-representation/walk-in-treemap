// 試作：箱の部屋が上下左右前後に積み重なった3Dツリーマップの中を、床を歩き、ハッチを選んで渡り歩く。
// URL：?still=1（撮影用。描画ループを止め、__cube の関数で1フレームずつ描く）、?min=500（まとめる下限、億円）、?room=ID（最初の部屋）
import * as THREE from 'three';
import { buildRooms, insideRoom, formatDims } from './layout3d.js';
import { normalizeHatches, hatchOverlaps, HATCH } from './hatchsize.js';
import { roomColors, buildRooms3D, dressRoom, reorientRoom, makeWallMaterial, setHatchState, styleLabel } from './room.js';
import { buildTransit, buildWalk, homeOf, frameTurns, dirOf, yawOf, pitchOf, mixAngle, standEye, floorSpot, floorMargin, overFloorHole, MIN_FLOOR_CLEAR } from './motion.js';
import { createMinimap } from './minimap.js';
import { buildOutside } from './outside.js';
import { loadFont, textsReady, reportMissing } from './text3d.js';
import { formatYen } from '../../js/format.js';
import { sectionColor } from '../../js/palette.js';

THREE.ColorManagement.enabled = false; // 色は palette.js の16進のまま画面に出す（照明なし）

const params = new URLSearchParams(location.search);
const still = params.get('still') === '1';
const minOku = params.has('min') ? Number(params.get('min')) : undefined;
const START = params.get('room') || '予備費';
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const $ = (s) => document.querySelector(s);
const stageEl = $('#stage'), hudEl = $('#hud'), tipEl = $('#tip'), toastEl = $('#toast'), outBtn = $('#out'), legendEl = $('#legend'), statusEl = $('#status');
const hintEl = $('#hint'), miniEl = $('#mini'), miniCanvas = $('#mini canvas'), miniCap = $('#mini .cap');
const PANELS = [hudEl, hintEl, miniEl, toastEl];

let resolveReady, rejectReady;
const api = { ready: new Promise((res, rej) => { resolveReady = res; rejectReady = rej; }) };
window.__cube = api;

if (still) document.body.classList.add('still');
main().catch((e) => {
  console.error(e);
  statusEl.hidden = false;
  statusEl.textContent = `表示できませんでした：${e.message}`;
  document.body.dataset.error = '1';
  rejectReady(e);
});

async function main() {
  const data = await (await fetch('../data/budget.json')).json();
  const L = buildRooms(data, minOku != null && Number.isFinite(minOku) ? { minOku } : {});
  for (const w of L.warnings) console.info('[cube] ' + w);
  // ハッチはすべて人が通れる同じ大きさ（1.2m角）。行き先の規模は縁の太さと文字で示す
  const hatchNorm = normalizeHatches(L);
  for (const x of hatchNorm.exceptions) console.info(`[cube] 共有面が狭く、ハッチを ${x.hole.toFixed(2)}m にした: ${x.a} / ${x.b}`);
  const colors = roomColors(L);

  // ---------------------------------------------------------------- three
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: still });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  stageEl.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2230);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.03, 600);
  camera.rotation.order = 'YXZ';

  await loadFont();
  const wallMat = makeWallMaterial();
  const R3 = buildRooms3D(L, colors, wallMat);
  const interior = new THREE.Group();
  interior.name = 'interior';
  for (const R of R3.values()) interior.add(R.group);
  scene.add(interior);
  // 床の上の印：カーソルの下（歩いていける場所）と、歩いていく先
  const ringGeo = new THREE.RingGeometry(0.2, 0.28, 40);
  const makeRing = (hex, op) => {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.renderOrder = 5; m.visible = false; interior.add(m); return m;
  };
  const hoverRing = makeRing(0xffffff, 0.75), walkRing = makeRing(0xffd23f, 0.95);
  const minimap = createMinimap(miniCanvas, L);
  const outside = buildOutside(L, colors);
  scene.add(outside.group);

  // ---------------------------------------------------------------- 状態
  const start = L.byId.get(START) ?? L.rooms.find((r) => r.name === START) ?? L.byId.get('予備費') ?? L.rooms[0];
  const S = {
    mode: 'inside', roomId: start.id, pos: [0, 0, 0], yaw: 0, pitch: 0,
    visited: new Set(), passed: new Set(), trail: [], moves: 0, walks: 0, hover: null, selected: null, anim: null, reorienting: null,
    orbit: { theta: 0, phi: 0.42, dist: L.edge * 1.75 }, saved: null,
  };
  const neighborsOf = (id) => [...new Set(L.byId.get(id).hatches.map((h) => h.to))];
  const R = (id) => R3.get(id);
  const hatchById = (id) => L.hatches.find((h) => h.id === id);
  const pairKey = (h) => `${Math.min(h.fromIndex, h.toIndex)}|${Math.max(h.fromIndex, h.toIndex)}`;

  function initialPose(room) {
    // いちばん「行き先の多い」壁を向き、反対側の壁へ少し下がって立つ
    const walls = [[0, -1], [0, 1], [2, -1], [2, 1]];
    let best = null;
    for (const [k, s] of walls) {
      const hs = room.hatches.filter((h) => h.axisIndex === k && h.normal[k] === s);
      // 行き先の多い壁を向く。奥行きのある向きを少し優先（狭い部屋で目の前の壁を向かないように）
      const sc = hs.reduce((a, h) => a + Math.log10(L.byId.get(h.to).value), 0) + hs.length * 0.1 + Math.log2(room.inner.max[k] - room.inner.min[k]) * 1.5;
      if (!best || sc > best.sc) best = { sc, k, s };
    }
    const d = [0, 0, 0]; d[best.k] = best.s;
    const depth = room.inner.max[best.k] - room.inner.min[best.k];
    const p = room.center.slice();
    p[best.k] = room.center[best.k] - best.s * depth * 0.22;
    const q = floorSpot(room, p[0], p[2]);
    return { pos: [q[0], standEye(room), q[1]], yaw: yawOf(d), pitch: 0 };
  }

  /** 見える部屋を決め、文字のない部屋に文字をつける（床・天井の文字の向きは、その部屋へ入るときの向きの見込み） */
  function setVisibleRooms(ids) {
    for (const [id, r] of R3) r.group.visible = ids.has(id);
    const here = L.byId.get(S.roomId);
    for (const id of ids) {
      if (R(id).dressed) continue;
      const h = here.hatches.find((x) => x.to === id);
      dressRoom(R(id), L, h && h.kind === 'wall' ? h.normal : dirOf(S.yaw, 0));
    }
  }
  function visibleAround(...ids) {
    const s = new Set();
    for (const id of ids) { s.add(id); for (const n of neighborsOf(id)) s.add(n); }
    return s;
  }

  /** 今の部屋のハッチの見た目を、訪れた部屋・通ったハッチに合わせる */
  function applyHatchStates() {
    for (const obj of R(S.roomId).hatchObjs.values()) setHatchState(obj, { visitedDest: S.visited.has(obj.h.to), passed: S.passed.has(pairKey(obj.h)) });
    if (S.hover) highlight(S.hover, true);
    if (S.selected && S.selected !== S.hover) highlight(S.selected, true);
  }

  function arrive(room, viaHatch) {
    S.roomId = room.id;
    if (!S.visited.has(room.id)) S.visited.add(room.id);
    if (viaHatch) { S.trail.push(viaHatch.center.slice()); S.passed.add(pairKey(viaHatch)); }
    S.trail.push(S.pos.slice());
    dressRoom(R(room.id), L, dirOf(S.yaw, 0)); // 今の向きに合わせて（向きが変われば作り直す）
    setVisibleRooms(visibleAround(room.id));
    S.selected = null;
    setHover(null);
    applyHatchStates();
    updateHud();
  }

  // ---------------------------------------------------------------- 画面
  const vp = { w: 1, h: 1 };
  function resize() {
    vp.w = window.innerWidth; vp.h = window.innerHeight;
    renderer.setSize(vp.w, vp.h, false);
    camera.aspect = vp.w / vp.h;
    // 縦長では縦の画角を広げ、横の画角が狭くなりすぎないようにする（横 70°以上）
    const v = camera.aspect >= 1 ? 62 : clamp((2 * Math.atan(Math.tan(35 * DEG) / camera.aspect)) / DEG, 62, 100);
    camera.fov = v;
    camera.updateProjectionMatrix();
    if (still) render();
  }
  window.addEventListener('resize', resize);

  function applyCamera() {
    if (S.mode === 'outside' || S.mode === 'toOutside' || S.mode === 'toInside') return;
    camera.position.set(...S.pos);
    camera.rotation.set(S.pitch, S.yaw, 0);
  }
  function orbitPose() {
    const { theta, phi, dist } = S.orbit;
    const T = new THREE.Vector3(0, L.edge / 2, 0);
    const p = new THREE.Vector3(T.x + dist * Math.cos(phi) * Math.sin(theta), T.y + dist * Math.sin(phi), T.z + dist * Math.cos(phi) * Math.cos(theta));
    const m = new THREE.Matrix4().lookAt(p, T, new THREE.Vector3(0, 1, 0));
    return { pos: p, quat: new THREE.Quaternion().setFromRotationMatrix(m) };
  }
  /** 床・天井の文字の向き：見ている水平の向きが、今の文字の向きから60°を超えてずれたら、90°刻みの近い向きに作り直す（ずれの幅で切り替えを遅らせ、境目でくるくる回らないように） */
  function checkOrientation() {
    if (S.mode !== 'inside' || S.anim?.type === 'transit') return;
    const Rr = R(S.roomId);
    if (!Rr.dressed) return;
    const d = dirOf(S.yaw, 0), fw = Rr.forward;
    if (d[0] * fw[0] + d[2] * fw[2] > Math.cos(60 * DEG)) return;
    const p = reorientRoom(Rr, L, d);
    if (!p) return;
    applyHatchStates();
    const mine = p.then(() => { applyHatchStates(); if (S.reorienting === mine) S.reorienting = null; if (still) render(); });
    S.reorienting = mine;
  }
  function drawMinimap() {
    if (S.mode === 'outside' || S.mode === 'toOutside' || S.mode === 'toInside') return;
    const r = L.byId.get(S.roomId);
    S.miniDot = minimap.draw({ pos: S.pos, yaw: S.yaw, room: r, color: colors[r.id] });
    const txt = `床の高さ ${Math.max(0, r.inner.min[1]).toFixed(1)}m（全体 ${L.edge.toFixed(1)}m）`;
    if (miniCap.textContent !== txt) miniCap.textContent = txt;
  }
  function render() {
    checkOrientation();
    applyCamera();
    drawMinimap();
    if (outside.group.visible) outside.faceCamera(camera, vp);
    renderer.render(scene, camera);
    if (S.hover || S.selected) positionTip();
  }

  // ---------------------------------------------------------------- HUD・案内
  function updateHud() {
    const r = L.byId.get(S.roomId);
    hudEl.style.setProperty('--sec', sectionColor(r.sectionName));
    hudEl.querySelector('.sec').textContent = r.selfSection ? `区分：${r.sectionName}` : `${r.sectionName}（${formatYen(r.sectionValue)}）の費目`;
    hudEl.querySelector('.name').textContent = r.name;
    hudEl.querySelector('.amt').textContent = formatYen(r.value);
    hudEl.querySelector('.dims').textContent = `${formatDims(r)}・${Math.round(r.volume).toLocaleString('en-US')}㎥`;
    hudEl.querySelector('.visited').innerHTML = `訪れた部屋 <b>${S.visited.size}</b> / ${L.rooms.length}`;
    hudEl.title = hudEl.innerText;
  }
  let toastTimer = null;
  function showToast(text, ms = 7000) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    if (!still) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }
  function hideToast() { toastEl.hidden = true; }

  function kindText(h, to) {
    const dir = h.kind === 'up' ? '↑ 上の部屋へ' : h.kind === 'down' ? '↓ 下の部屋へ' : '隣の部屋へ';
    return `${dir}・${h.sameSection ? '同じ区分' : '別の区分'}`;
  }
  function fillTip(h) {
    const to = L.byId.get(h.to);
    tipEl.style.setProperty('--sec', sectionColor(to.sectionName));
    tipEl.innerHTML = '';
    const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; tipEl.appendChild(d); };
    add('kind', kindText(h, to));
    add('name', to.name);
    add('amt', formatYen(to.value));
    add('sub', `${to.sectionName}・${formatDims(to)}`);
    const passed = S.passed.has(pairKey(h)), vis = S.visited.has(h.to);
    add('state' + (vis ? ' is-visited' : ' is-new'), passed ? '訪れた部屋・このハッチを通った' : vis ? '訪れた部屋（別のハッチから）' : 'まだ訪れていない部屋');
    add('go', S.selected === h.id ? 'Enter で移動' : 'クリックで移動');
    tipEl.hidden = false;
  }
  let pointer = null;
  function positionTip() {
    const id = S.hover ?? S.selected;
    if (!id || S.mode !== 'inside') { tipEl.hidden = true; return; }
    let x, y;
    if (pointer && S.hover && !S.selectedByKey) { x = pointer.x; y = pointer.y; }
    else {
      const sp = screenOf(R(S.roomId).hatchObjs.get(id).worldCenter);
      x = sp.x; y = sp.y;
    }
    const w = tipEl.offsetWidth, hgt = tipEl.offsetHeight;
    tipEl.style.left = `${clamp(x + 18, 8, vp.w - w - 8)}px`;
    tipEl.style.top = `${clamp(y + 18, 8, vp.h - hgt - 8)}px`;
    fadePanelsAt(x, y);
  }
  /** パネル（HUD・手引き・位置の図・案内）の下にあるハッチを選んでいるときは、そのパネルを薄くする（パネルはポインターを透過する） */
  function fadePanelsAt(x, y) {
    for (const el of PANELS) {
      if (el.hidden) { el.classList.remove('is-faded'); continue; }
      const b = el.getBoundingClientRect();
      const under = x != null && x >= b.left - 6 && x <= b.right + 6 && y >= b.top - 6 && y <= b.bottom + 6;
      el.classList.toggle('is-faded', under);
    }
  }
  function screenOf(p) {
    camera.updateMatrixWorld();
    const v = new THREE.Vector3(...p).project(camera);
    const camSpace = new THREE.Vector3(...p).applyMatrix4(camera.matrixWorldInverse);
    return { x: (v.x + 1) / 2 * vp.w, y: (1 - v.y) / 2 * vp.h, inFront: camSpace.z < 0, onScreen: camSpace.z < 0 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 };
  }

  // ---------------------------------------------------------------- ハッチの強調
  function highlight(id, on) {
    const obj = R(S.roomId)?.hatchObjs.get(id);
    if (!obj) return;
    obj.frames.forEach((fr, i) => {
      fr.material.color.copy(obj.baseColors[i]);
      if (on) fr.material.color.lerp(new THREE.Color(0xffd23f), i === (obj.frames.length > 1 ? 1 : 0) ? 0.75 : 0.3);
    });
    obj.group.scale.setScalar(1);
    styleLabel(obj, on);
  }
  function setHover(id) {
    if (S.hover === id) return;
    if (S.hover && S.hover !== S.selected) highlight(S.hover, false);
    S.hover = id;
    if (id) { highlight(id, true); fillTip(hatchById(id)); }
    else if (S.selected) fillTip(hatchById(S.selected));
    else { tipEl.hidden = true; fadePanelsAt(null, null); }
    stageEl.classList.toggle('is-over-hatch', !!id);
  }
  function select(id, { turn = true } = {}) {
    if (S.selected && S.selected !== id) highlight(S.selected, false);
    S.selected = id;
    S.selectedByKey = !!id;
    if (!id) { tipEl.hidden = !S.hover; if (!S.hover) fadePanelsAt(null, null); return; }
    highlight(id, true);
    fillTip(hatchById(id));
    if (turn) {
      const obj = R(S.roomId).hatchObjs.get(id);
      const d = obj.worldCenter.map((v, i) => v - S.pos[i]);
      const yaw = Math.hypot(d[0], d[2]) < 0.3 ? S.yaw : yawOf(d);
      const pitch = clamp(pitchOf(d), -85 * DEG, 85 * DEG);
      if (still) { S.yaw = yaw; S.pitch = pitch; render(); }
      else S.anim = { type: 'turn', t0: performance.now(), dur: 450, y0: S.yaw, p0: S.pitch, y1: yaw, p1: pitch };
    }
  }

  // ---------------------------------------------------------------- 移動
  function startMove(hid) {
    if (S.mode !== 'inside') return;
    const h = hatchById(hid);
    if (!h || h.from !== S.roomId) return;
    const from = L.byId.get(h.from), to = L.byId.get(h.to);
    const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
    dressRoom(R(to.id), L, dirOf(tr.end.yaw, 0)); // 着いたときの向きで（着いてから作り直さない）
    setVisibleRooms(visibleAround(from.id, to.id));
    if (S.selected) highlight(S.selected, false);
    if (S.hover) highlight(S.hover, false);
    S.selected = null; S.hover = null; tipEl.hidden = true;
    hoverRing.visible = walkRing.visible = false;
    fadePanelsAt(null, null);
    hideToast();
    S.mode = 'transit';
    S.anim = { type: 'transit', tr, h, to, t0: performance.now() };
    return tr;
  }
  function finishMove() {
    const { tr, h, to } = S.anim;
    S.pos = tr.end.pos.slice(); S.yaw = tr.end.yaw; S.pitch = tr.end.pitch;
    S.anim = null;
    S.mode = 'inside';
    S.moves++;
    arrive(to, h);
  }

  // ---------------------------------------------------------------- 床を歩く
  function startWalk(xz) {
    if (S.mode !== 'inside' || S.anim?.type === 'transit') return null;
    const room = L.byId.get(S.roomId);
    const w = buildWalk({ room, pos: S.pos, yaw: S.yaw, pitch: S.pitch, target: xz });
    if (w.length < 0.1) return null;
    hideToast();
    walkRing.position.set(w.target[0], room.inner.min[1] + 0.015, w.target[1]);
    walkRing.visible = true;
    hoverRing.visible = false;
    if (still) { finishWalk(w); return w; }
    S.anim = { type: 'walk', w, t0: performance.now(), free: false };
    return w;
  }
  function finishWalk(w) {
    S.pos = w.end.pos.slice();
    if (!S.anim?.free) { S.yaw = w.end.yaw; S.pitch = w.end.pitch; }
    S.anim = null;
    S.walks++;
    S.trail.push(S.pos.slice());
    walkRing.visible = false;
  }
  /** 床をクリックした点（床の座標 [x, z]）。床でなければ null */
  function pickFloor(x, y) {
    if (S.mode !== 'inside' || S.anim?.type === 'transit') return null;
    const fm = R(S.roomId).floorMesh;
    if (!fm) return null;
    ray.setFromCamera(new THREE.Vector2((x / vp.w) * 2 - 1, -(y / vp.h) * 2 + 1), camera);
    const hit = ray.intersectObject(fm, false)[0];
    return hit ? [hit.point.x, hit.point.z] : null;
  }
  function showHoverRing(xz) {
    if (!xz) { hoverRing.visible = false; stageEl.classList.remove('is-over-floor'); return; }
    const room = L.byId.get(S.roomId);
    const q = floorSpot(room, xz[0], xz[1]);
    hoverRing.position.set(q[0], room.inner.min[1] + 0.012, q[1]);
    hoverRing.visible = true;
    stageEl.classList.add('is-over-floor');
  }
  function walkForward(dist) {
    const d = dirOf(S.yaw, 0);
    return startWalk([S.pos[0] + d[0] * dist, S.pos[2] + d[2] * dist]);
  }

  // ---------------------------------------------------------------- 外へ出る／中へ戻る
  function goOutside(instant = false) {
    if (S.mode !== 'inside') return;
    setHover(null); select(null);
    hideToast();
    if (S.anim?.type === 'walk') finishWalk(S.anim.w);
    hoverRing.visible = walkRing.visible = false;
    miniEl.hidden = true;
    S.saved = { pos: S.pos.slice(), yaw: S.yaw, pitch: S.pitch };
    // 今いる部屋の側から見る
    const r = L.byId.get(S.roomId);
    S.orbit.theta = Math.atan2(r.center[0], r.center[2]) || 0.6;
    S.orbit.phi = 0.42;
    outside.update(S.visited, S.trail, S.roomId);
    interior.visible = false;
    outside.group.visible = true;
    scene.background.set(0xe9edf2);
    outBtn.textContent = '中へ戻る';
    legendEl.hidden = false;
    hudEl.hidden = true;
    document.body.classList.add('is-outside');
    const target = orbitPose();
    if (instant || still) {
      S.mode = 'outside';
      camera.position.copy(target.pos); camera.quaternion.copy(target.quat);
      render();
      return;
    }
    S.mode = 'toOutside';
    S.anim = { type: 'out', t0: performance.now(), dur: 1900, p0: camera.position.clone(), q0: camera.quaternion.clone() };
  }
  function goInside(instant = false) {
    if (S.mode !== 'outside') return;
    const finish = () => {
      S.mode = 'inside';
      outside.group.visible = false;
      interior.visible = true;
      scene.background.set(0x1d2230);
      outBtn.textContent = '外へ出る';
      legendEl.hidden = true;
      hudEl.hidden = false;
      miniEl.hidden = false;
      document.body.classList.remove('is-outside');
      tipEl.hidden = true;
      render();
    };
    if (instant || still) { finish(); return; }
    S.mode = 'toInside';
    const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(S.saved.pitch, S.saved.yaw, 0, 'YXZ'));
    S.anim = { type: 'in', t0: performance.now(), dur: 1700, p0: camera.position.clone(), q0: camera.quaternion.clone(), p1: new THREE.Vector3(...S.saved.pos), q1, finish };
  }
  outBtn.addEventListener('click', () => (S.mode === 'outside' ? goInside() : goOutside()));

  // 説明（外）
  legendEl.querySelector('.total').textContent = formatYen(L.statedOku);
  const yobi = L.rooms.find((r) => r.name === '予備費');
  legendEl.querySelector('.body').innerHTML = `
    <div>大きな立方体（一辺${L.edge.toFixed(1)}m）の体積が歳出の総額。箱の1つ1つが部屋で、体積が金額に比例します。</div>
    <div><span class="sw" style="background:#9aa;opacity:.9"></span>濃い箱：訪れた部屋（<span class="vis"></span>）</div>
    <div><span class="sw" style="background:#9aa;opacity:.25"></span>淡い箱：まだの部屋</div>
    <div><span class="sw" style="background:#ff5a36;border-color:#ff5a36"></span>線：たどった道筋（点が今いる部屋）</div>
    ${yobi ? `<div>全体の角にある立方体が予備費（1兆円、一辺約10m）。大きさの目安に。</div>` : ''}
    <div style="font-size:12px;color:#454b5a">ドラッグで回す・ホイールで寄る</div>`;
  const src = data.sources?.[0];
  if (src) legendEl.querySelector('.source').innerHTML = `出典：<a href="${src.url}" target="_blank" rel="noopener">${src.label}</a> ほか`;
  const updateLegend = () => { legendEl.querySelector('.vis').textContent = `${S.visited.size} / ${L.rooms.length}`; };

  // ---------------------------------------------------------------- 入力
  const ray = new THREE.Raycaster();
  function pickHatch(x, y) {
    if (S.mode !== 'inside') return null;
    ray.setFromCamera(new THREE.Vector2((x / vp.w) * 2 - 1, -(y / vp.h) * 2 + 1), camera);
    const picks = [...R(S.roomId).hatchObjs.values()].map((o) => o.pick);
    const hit = ray.intersectObjects(picks, false)[0];
    return hit ? hit.object.userData.hatchId : null;
  }
  function pickBox(x, y) {
    ray.setFromCamera(new THREE.Vector2((x / vp.w) * 2 - 1, -(y / vp.h) * 2 + 1), camera);
    const hit = ray.intersectObjects(outside.pickables, false)[0];
    return hit ? hit.object.userData.roomId : null;
  }
  let drag = null;
  stageEl.addEventListener('pointerdown', (e) => {
    stageEl.focus({ preventScroll: true });
    drag = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
    stageEl.setPointerCapture(e.pointerId);
  });
  stageEl.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 5) { drag.moved = true; stageEl.classList.add('is-dragging'); }
      if (drag.moved) {
        drag.x = e.clientX; drag.y = e.clientY;
        if (S.mode === 'inside') {
          const k = (camera.fov * DEG) / vp.h;
          S.yaw += dx * k; S.pitch = clamp(S.pitch + dy * k, -88 * DEG, 88 * DEG);
          if (S.anim?.type === 'turn') S.anim = null;
          if (S.anim?.type === 'walk') S.anim.free = true; // 歩きながら見回せる
          hoverRing.visible = false;
        } else if (S.mode === 'outside') {
          S.orbit.theta -= dx * 0.006; S.orbit.phi = clamp(S.orbit.phi + dy * 0.006, -1.45, 1.45);
          const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
        }
        if (still) render();
        return;
      }
    }
    if (S.mode === 'inside') {
      S.selectedByKey = false;
      const id = pickHatch(e.clientX, e.clientY);
      setHover(id); positionTip();
      showHoverRing(!id && e.pointerType !== 'touch' ? pickFloor(e.clientX, e.clientY) : null);
    }
    else if (S.mode === 'outside') showBoxTip(pickBox(e.clientX, e.clientY), e.clientX, e.clientY);
  });
  const endDrag = (e) => {
    if (!drag) return;
    const wasDrag = drag.moved;
    drag = null;
    stageEl.classList.remove('is-dragging');
    if (!wasDrag && S.mode === 'inside') {
      const id = pickHatch(e.clientX, e.clientY);
      if (id) { startMove(id); return; }
      const xz = pickFloor(e.clientX, e.clientY);
      if (xz) startWalk(xz);
    }
  };
  stageEl.addEventListener('pointerup', endDrag);
  stageEl.addEventListener('pointercancel', () => { drag = null; stageEl.classList.remove('is-dragging'); });
  stageEl.addEventListener('pointerleave', () => { if (!drag && S.mode === 'inside') { setHover(null); showHoverRing(null); } });
  stageEl.addEventListener('wheel', (e) => {
    if (S.mode !== 'outside') return;
    e.preventDefault();
    S.orbit.dist = clamp(S.orbit.dist * Math.exp(e.deltaY * 0.001), L.edge * 0.9, L.edge * 3.5);
    const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
    if (still) render();
  }, { passive: false });
  function showBoxTip(id, x, y) {
    if (!id) { tipEl.hidden = true; return; }
    const r = L.byId.get(id);
    tipEl.style.setProperty('--sec', sectionColor(r.sectionName));
    tipEl.innerHTML = '';
    const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; tipEl.appendChild(d); };
    add('kind', S.visited.has(id) ? (id === S.roomId ? '今いる部屋' : '訪れた部屋') : 'まだ訪れていない部屋');
    add('name', r.name);
    add('amt', formatYen(r.value));
    add('sub', `${r.sectionName}・${formatDims(r)}`);
    tipEl.hidden = false;
    tipEl.style.left = `${clamp(x + 18, 8, vp.w - tipEl.offsetWidth - 8)}px`;
    tipEl.style.top = `${clamp(y + 18, 8, vp.h - tipEl.offsetHeight - 8)}px`;
  }

  /** Tab の順：今向いている方向から時計回りに壁のハッチ、次に天井、床 */
  function tabOrder() {
    const room = L.byId.get(S.roomId);
    const objs = [...R(S.roomId).hatchObjs.values()];
    const ang = (o) => { const d = o.worldCenter.map((v, i) => v - S.pos[i]); let a = S.yaw - yawOf(d); while (a < -1e-6) a += 2 * Math.PI; return a % (2 * Math.PI); };
    const rank = { wall: 0, up: 1, down: 2 };
    return objs.sort((a, b) => rank[a.h.kind] - rank[b.h.kind] || ang(a) - ang(b)).map((o) => o.h.id).filter(() => room);
  }
  let tabList = null;
  window.addEventListener('keydown', (e) => {
    if (e.target === outBtn && (e.key === 'Enter' || e.key === ' ')) return;
    if (e.key === 'o' || e.key === 'O') { S.mode === 'outside' ? goInside() : goOutside(); return; }
    if (S.mode === 'inside') {
      const step = 6 * DEG;
      if (e.key === 'ArrowLeft') { S.yaw += step; e.preventDefault(); }
      else if (e.key === 'ArrowRight') { S.yaw -= step; e.preventDefault(); }
      else if (e.key === 'ArrowUp') { S.pitch = clamp(S.pitch + step, -88 * DEG, 88 * DEG); e.preventDefault(); }
      else if (e.key === 'ArrowDown') { S.pitch = clamp(S.pitch - step, -88 * DEG, 88 * DEG); e.preventDefault(); }
      else if (e.key === 'w' || e.key === 'W') { walkForward(3); }
      else if (e.key === 's' || e.key === 'S') { walkForward(-2); }
      else if (e.key === 'Tab') {
        if (e.target === outBtn) return;
        e.preventDefault();
        if (!S.selected || !tabList || !tabList.includes(S.selected)) tabList = tabOrder();
        const i = S.selected ? tabList.indexOf(S.selected) : -1;
        const n = tabList.length;
        const next = tabList[((e.shiftKey ? i - 1 : i + 1) + n) % n];
        select(next);
      } else if (e.key === 'Enter' && S.selected) { e.preventDefault(); startMove(S.selected); }
      else if (e.key === 'Escape') { select(null); setHover(null); }
      else return;
      if (S.anim?.type === 'turn' && e.key.startsWith('Arrow')) S.anim = null;
      if (S.anim?.type === 'walk' && e.key.startsWith('Arrow')) S.anim.free = true;
      if (still) render();
    } else if (S.mode === 'outside') {
      const step = 0.08;
      if (e.key === 'ArrowLeft') S.orbit.theta -= step;
      else if (e.key === 'ArrowRight') S.orbit.theta += step;
      else if (e.key === 'ArrowUp') S.orbit.phi = clamp(S.orbit.phi + step, -1.45, 1.45);
      else if (e.key === 'ArrowDown') S.orbit.phi = clamp(S.orbit.phi - step, -1.45, 1.45);
      else if (e.key === 'Escape' || e.key === 'Enter') { goInside(); return; }
      else return;
      e.preventDefault();
      const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
      if (still) render();
    }
  });

  // ---------------------------------------------------------------- ループ
  function tick(now) {
    const a = S.anim;
    if (a?.type === 'transit') {
      const u = (now - a.t0) / 1000 / a.tr.duration;
      if (u >= 1) finishMove();
      else { const st = a.tr.at(u); S.pos = st.pos; S.yaw = st.yaw; S.pitch = st.pitch; }
    } else if (a?.type === 'walk') {
      const u = (now - a.t0) / 1000 / a.w.duration;
      if (u >= 1) finishWalk(a.w);
      else { const st = a.w.at(u); S.pos = st.pos; if (!a.free) { S.yaw = st.yaw; S.pitch = st.pitch; } }
    } else if (a?.type === 'turn') {
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      S.yaw = mixAngle(a.y0, a.y1, e); S.pitch = a.p0 + (a.p1 - a.p0) * e;
      if (u >= 1) S.anim = null;
    } else if (a?.type === 'out') {
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      const t = orbitPose();
      camera.position.lerpVectors(a.p0, t.pos, e);
      camera.quaternion.slerpQuaternions(a.q0, t.quat, clamp(e * 1.4, 0, 1));
      if (u >= 1) { S.anim = null; S.mode = 'outside'; }
    } else if (a?.type === 'in') {
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      camera.position.lerpVectors(a.p0, a.p1, e);
      camera.quaternion.slerpQuaternions(a.q0, a.q1, clamp((e - 0.3) / 0.7, 0, 1));
      if (u >= 1) { S.anim = null; a.finish(); }
    }
    if (S.mode === 'outside') updateLegend();
    render();
    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- はじめ
  const p0 = initialPose(start);
  S.pos = p0.pos; S.yaw = p0.yaw; S.pitch = p0.pitch;
  arrive(start, null);
  updateLegend();
  resize();
  await textsReady();
  reportMissing();
  statusEl.hidden = true;
  render();
  if (start.name === '予備費') showToast('この部屋が1兆円。一辺およそ10メートル（1,000㎥）です。床を押すとそこへ歩き、ハッチを選ぶと隣の部屋へ。', 9000);
  if (!still) requestAnimationFrame(tick);

  // ---------------------------------------------------------------- テスト用の入口
  const roomInfo = (r) => ({ id: r.id, name: r.name, value: r.value, section: r.sectionName, size: r.size, volume: r.volume, inner: r.inner, box: r.box });
  /** 描いてから、文字の準備と床・天井の文字の向きの入れ替えが終わるまで待つ */
  /** 動きを止める（ハッチの移動の途中なら、着いたところまで進める。途中で止めると「移動中」のまま残るため） */
  function stopAnim() {
    if (S.anim?.type === 'transit') finishMove();
    else if (S.anim?.type === 'walk') finishWalk(S.anim.w);
    S.anim = null;
  }
  async function settle() {
    await textsReady(); render();
    while (S.reorienting) { await S.reorienting; await textsReady(); render(); }
    return api.state();
  }
  function standingInfo(r, pos) {
    const eye = standEye(r);
    const m = floorMargin(r);
    return {
      standing: Math.abs(pos[1] - eye) < 0.03,
      eyeAboveFloor: pos[1] - r.inner.min[1],
      floorClear: Math.min(pos[0] - r.inner.min[0], r.inner.max[0] - pos[0], pos[2] - r.inner.min[2], r.inner.max[2] - pos[2]),
      floorMargin: m,
      overHole: overFloorHole(r, pos[0], pos[2], 0),
    };
  }
  Object.assign(api, {
    L, S, camera, renderer, scene, hatchNorm,
    render: settle,
    state() {
      const r = L.byId.get(S.roomId);
      return {
        mode: S.mode, roomId: S.roomId, room: roomInfo(r), pos: S.pos.slice(), yaw: S.yaw / DEG, pitch: S.pitch / DEG,
        inside: insideRoom(r, S.pos, 0.05), clearance: Math.min(...[0, 1, 2].flatMap((k) => [S.pos[k] - r.inner.min[k], r.inner.max[k] - S.pos[k]])),
        ...standingInfo(r, S.pos), anim: S.anim?.type ?? null,
        visited: S.visited.size, rooms: L.rooms.length, moves: S.moves, walks: S.walks, passed: S.passed.size, hover: S.hover, selected: S.selected,
        tip: tipEl.hidden ? null : tipEl.innerText, toast: toastEl.hidden ? null : toastEl.textContent, hud: hudEl.innerText,
        floorForward: R(S.roomId).forward, fov: camera.fov, drawCalls: renderer.info.render.calls,
      };
    },
    hatches() {
      render();
      return [...R(S.roomId).hatchObjs.values()].map((o) => {
        const to = L.byId.get(o.h.to);
        return { id: o.h.id, to: to.id, toName: to.name, toValue: to.value, kind: o.h.kind, sameSection: o.h.sameSection, hole: o.h.hole, outer: o.h.outer, border: o.h.border,
          center: o.worldCenter, screen: screenOf(o.worldCenter), labelForced: o.labelForced, label: o.label?.text,
          visitedDest: o.state.visitedDest, passed: o.state.passed, ring: o.passRing.visible, frameColor: '#' + o.frames[0].material.color.getHexString() };
      });
    },
    async look(yawDeg, pitchDeg) { stopAnim(); S.yaw = yawDeg * DEG; S.pitch = pitchDeg * DEG; return settle(); },
    async lookAtHatch(id, { pitchOffset = 0, yawOffset = 0, back = 0 } = {}) {
      const obj = R(S.roomId).hatchObjs.get(id);
      const d = obj.worldCenter.map((v, i) => v - S.pos[i]);
      S.yaw = (Math.hypot(d[0], d[2]) < 0.3 ? S.yaw : yawOf(d)) + yawOffset * DEG;
      S.pitch = clamp(pitchOf(d) + pitchOffset * DEG, -88 * DEG, 88 * DEG);
      if (back) { const dir = dirOf(S.yaw, S.pitch); S.pos = S.pos.map((v, i) => v - dir[i] * back); }
      return settle();
    },
    /** ハッチの中心が画面の (sx, sy) に来るように向きを変える（パネルの下のハッチを選べるかの検査用）。届いた画面の位置を返す */
    async aimHatch(id, sx, sy) {
      stopAnim();
      const obj = R(S.roomId).hatchObjs.get(id);
      const d = obj.worldCenter.map((v, i) => v - S.pos[i]);
      S.yaw = yawOf(d); S.pitch = clamp(pitchOf(d), -88 * DEG, 88 * DEG);
      let sp = null;
      for (let i = 0; i < 60; i++) {
        applyCamera();
        sp = screenOf(obj.worldCenter);
        const ex = sx - sp.x, ey = sy - sp.y;
        if (Math.hypot(ex, ey) < 0.5) break;
        const k = (camera.fov * DEG) / vp.h;
        S.yaw += ex * k * 0.8; S.pitch = clamp(S.pitch + ey * k * 0.8, -88 * DEG, 88 * DEG);
      }
      await settle();
      return { ...screenOf(obj.worldCenter), yaw: S.yaw / DEG, pitch: S.pitch / DEG };
    },
    async hover(id, at = null) {
      S.selectedByKey = !at;
      if (at) pointer = at;
      setHover(id); await textsReady(); render(); positionTip(); return api.state();
    },
    async select(id) { select(id); await textsReady(); render(); positionTip(); return api.state(); },
    async key(k, shift = false) { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true })); return settle(); },
    async move(id, { instant = true } = {}) {
      const tr = startMove(id);
      if (!tr) throw new Error(`今の部屋（${S.roomId}）のハッチではありません: ${id}`);
      if (instant) finishMove();
      else await new Promise((res) => { const w = () => (S.mode === 'inside' ? res() : setTimeout(w, 50)); w(); });
      await settle();
      return { ...api.state(), duration: tr.duration, length: tr.length };
    },
    /** 床の (x, z) へ歩く。instant なら即座に着く */
    async walkTo(x, z, { instant = true } = {}) {
      const w = startWalk([x, z]);
      if (!w) return { ...api.state(), walked: false };
      if (instant && S.anim?.type === 'walk') finishWalk(w);
      else if (!instant) await new Promise((res) => { const f = () => (S.anim?.type !== 'walk' ? res() : setTimeout(f, 50)); f(); });
      await settle();
      return { ...api.state(), walked: true, duration: w.duration, length: w.length, target: w.target };
    },
    /** 画面の (sx, sy) の床をクリックしたときに歩いていく先（歩かない） */
    /** 今の部屋の床・天井の名前の文字の位置（'1-' 床、'1+' 天井）と、床・天井の文字の向き */
    textPos(key) { let g = null; for (const t of R(S.roomId).texts) if (t.visible && t.parent) t.traverse((o) => { if (o.name === `name ${key}`) g = g ?? o; }); if (!g) return null; const v = new THREE.Vector3(); g.getWorldPosition(v); return { pos: v.toArray(), forward: R(S.roomId).forward }; },
    /** 立つ位置を床の (x, z) にして、点 p を見る（撮影用） */
    async standAndLook(x, z, p) {
      stopAnim();
      const r = L.byId.get(S.roomId), q = floorSpot(r, x, z);
      S.pos = [q[0], standEye(r), q[1]];
      const d = p.map((v, i) => v - S.pos[i]);
      S.yaw = yawOf(d); S.pitch = clamp(pitchOf(d), -85 * DEG, 85 * DEG);
      return settle();
    },
    /** 画面の (sx, sy) に何があるか（ハッチ・床） */
    pickAt(sx, sy) { applyCamera(); return { hatch: pickHatch(sx, sy), floor: pickFloor(sx, sy), element: document.elementFromPoint(sx, sy)?.tagName ?? null }; },
    floorAt(sx, sy) { applyCamera(); const xz = pickFloor(sx, sy); return xz ? { hit: xz, target: floorSpot(L.byId.get(S.roomId), xz[0], xz[1]) } : null; },
    /** 歩く道筋を細かく調べる（描かない）：途中も終わりも部屋の内側、床の穴の上で止まらない */
    probeWalk(x, z, n = 40) {
      const r = L.byId.get(S.roomId);
      const w = buildWalk({ room: r, pos: S.pos, yaw: S.yaw, pitch: S.pitch, target: [x, z] });
      let bad = 0;
      for (let i = 0; i <= n; i++) if (!insideRoom(r, w.at(i / n).pos, 0.05)) bad++;
      return { bad, end: w.end.pos, ...standingInfo(r, w.end.pos), inside: insideRoom(r, w.end.pos, 0.05), duration: w.duration, length: w.length };
    },
    /** 歩く途中（u）の画（撮影用）。_restore で戻す */
    async walkAt(x, z, u) {
      const r = L.byId.get(S.roomId);
      const saved = { pos: S.pos.slice(), yaw: S.yaw, pitch: S.pitch };
      const w = buildWalk({ room: r, pos: S.pos, yaw: S.yaw, pitch: S.pitch, target: [x, z] });
      const st = w.at(u);
      S.pos = st.pos; S.yaw = st.yaw; S.pitch = st.pitch;
      walkRing.position.set(w.target[0], r.inner.min[1] + 0.015, w.target[1]); walkRing.visible = true;
      api._restore = () => { S.pos = saved.pos; S.yaw = saved.yaw; S.pitch = saved.pitch; walkRing.visible = false; render(); };
      await settle();
      return { duration: w.duration, length: w.length };
    },
    async transitAt(id, u) {
      const h = hatchById(id);
      const from = L.byId.get(h.from), to = L.byId.get(h.to);
      const saved = { pos: S.pos.slice(), yaw: S.yaw, pitch: S.pitch };
      const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      dressRoom(R(to.id), L, dirOf(tr.end.yaw, 0));
      setVisibleRooms(visibleAround(from.id, to.id));
      const st = tr.at(u);
      S.pos = st.pos; S.yaw = st.yaw; S.pitch = st.pitch;
      setHover(null); tipEl.hidden = true;
      S.mode = 'transit';
      await textsReady(); applyCamera(); drawMinimap(); renderer.render(scene, camera);
      S.mode = 'inside';
      const out = { u, pos: st.pos, yaw: st.yaw / DEG, pitch: st.pitch / DEG, phase: st.phase, in: st.room, duration: tr.duration };
      api._restore = () => { S.pos = saved.pos; S.yaw = saved.yaw; S.pitch = saved.pitch; setVisibleRooms(visibleAround(from.id)); render(); };
      return out;
    },
    /** 移動の時間と、区間の u（撮影用）。uBefore 等は壁の中心面からの距離、uRise は区間A の中ほど、uLand は区間C の中ほど */
    transitInfo(id) {
      const h = hatchById(id);
      const tr = buildTransit({ from: L.byId.get(h.from), to: L.byId.get(h.to), h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      const us = [], off = [], ph = [];
      for (let i = 0; i <= 400; i++) {
        const st = tr.at(i / 400);
        if (st.room === 'wall') us.push(i / 400);
        off.push(st.pos.reduce((a, v, k) => a + (v - h.center[k]) * h.normal[k], 0));
        ph.push(st.phase);
      }
      const uAt = (d) => { const i = off.findIndex((o) => o >= d); return i < 0 ? 1 : i / 400; };
      const a = ph.lastIndexOf('A'), c = ph.indexOf('C');
      return { duration: tr.duration, length: tr.length, wallU: us.length ? [us[0], us[us.length - 1]] : null,
        uBefore: uAt(-2.0), uWall: uAt(-0.9), uAfter: uAt(1.2), uRise: (a / 400) * 0.6, uLand: (c + (400 - c) * 0.5) / 400, end: tr.end.pos };
    },
    probeTransit(id, n = 200) {
      const h = hatchById(id);
      const from = L.byId.get(h.from), to = L.byId.get(h.to);
      const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      let bad = 0, inHole = 0, outside = 0;
      for (let i = 0; i <= n; i++) {
        const st = tr.at(i / n);
        if (st.room === 'wall') {
          const off = h.other.map((k) => Math.abs(st.pos[k] - h.center[k]));
          if (Math.max(...off) > h.hole / 2 - 0.05) bad++; else inHole++;
        }
      }
      // 着いた位置：床に立っている、穴の上でない
      const endInfo = standingInfo(to, tr.end.pos);
      return { bad, inHole, outside, duration: tr.duration, length: tr.length, end: endInfo };
    },
    async goto(id, { yawDeg = null, pitchDeg = null } = {}) {
      const r = L.byId.get(id) ?? L.rooms.find((x) => x.name === id);
      if (!r) throw new Error('部屋が見つかりません: ' + id);
      stopAnim();
      const p = initialPose(r);
      S.pos = p.pos; S.yaw = yawDeg == null ? p.yaw : yawDeg * DEG; S.pitch = pitchDeg == null ? p.pitch : pitchDeg * DEG;
      arrive(r, null);
      if (r.name !== '予備費') hideToast();
      return settle();
    },
    async exit() { goOutside(true); updateLegend(); await textsReady(); render(); return api.state(); },
    async enter() { goInside(true); return settle(); },
    async orbit(thetaDeg, phiDeg, distMul = null) {
      S.orbit.theta = thetaDeg * DEG; S.orbit.phi = phiDeg * DEG; if (distMul) S.orbit.dist = L.edge * distMul;
      const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
      await textsReady(); render(); return api.state();
    },
    async lookAtList() {
      const lf = R(S.roomId).listFace;
      if (!lf) return null;
      S.yaw = yawOf(lf.n.map((v) => -v)); S.pitch = 0;
      const r = L.byId.get(S.roomId), k = lf.n[0] ? 0 : 2, wallAt = lf.n[k] > 0 ? r.inner.min[k] : r.inner.max[k];
      S.pos[k] = wallAt + lf.n[k] * (r.inner.max[k] - r.inner.min[k]) * 0.75;
      const q = floorSpot(r, S.pos[0], S.pos[2]); S.pos = [q[0], standEye(r), q[1]];
      return settle();
    },
    /** 位置の図：描いた点の位置（図の投影）、canvas の画素から求めた点の重心、図の大きさと向き */
    minimap() {
      render();
      const P = minimap.params();
      const c = miniCanvas.getContext('2d');
      const img = c.getImageData(0, 0, miniCanvas.width, miniCanvas.height).data;
      let sx = 0, sy = 0, n = 0;
      for (let y = 0; y < miniCanvas.height; y++) for (let x = 0; x < miniCanvas.width; x++) {
        const i = (y * miniCanvas.width + x) * 4;
        if (img[i + 3] > 200 && img[i] > 230 && img[i + 1] < 90 && img[i + 2] < 70) { sx += x; sy += y; n++; }
      }
      const b = miniCanvas.getBoundingClientRect();
      return { drawn: S.miniDot, pixel: n ? { x: sx / n / P.dpr, y: sy / n / P.dpr, n } : null, params: { elev: P.elev, side: P.side, scale: P.scale, cx: P.cx, cy: P.cy, center: P.center, w: P.w, h: P.h },
        rect: { left: b.left, top: b.top, width: b.width, height: b.height }, pos: S.pos.slice(), yaw: S.yaw, caption: miniCap.textContent, edge: L.edge };
    },
    /** 画面の上のパネルの位置と、ポインターを透過するか */
    panels() {
      return PANELS.concat([outBtn]).map((el) => { const b = el.getBoundingClientRect(); return { id: el.id, hidden: el.hidden || getComputedStyle(el).display === 'none' || getComputedStyle(el).opacity === '0', pointerEvents: getComputedStyle(el).pointerEvents, left: b.left, top: b.top, right: b.right, bottom: b.bottom }; });
    },
    rooms: () => L.rooms.map((r) => ({ ...roomInfo(r), hatches: r.hatches.map((h) => h.id), merged: r.merged, items: r.items })),
    layoutSummary: () => ({ edge: L.edge, totalVol: L.totalVol, statedOku: L.statedOku, m3PerOku: L.m3PerOku, rooms: L.rooms.length, hatchPairs: L.hatches.length / 2, warnings: L.warnings }),
    standEye: (id) => standEye(L.byId.get(id)),
    /** ハッチの大きさ（すべて 1.2m 角か）と重なり */
    hatchCheck: () => ({ size: HATCH, notStandard: L.hatches.filter((h) => Math.abs(h.hole - HATCH) > 1e-9).map((h) => ({ id: h.id, hole: h.hole })), exceptions: hatchNorm.exceptions, overlaps: hatchOverlaps(L) }),
    /**
     * すべてのハッチの移動について、1フレーム（1/60秒）あたりの視線と画面の上の向きの変化を調べる（描かない）。
     * 立つ位置：最初の立つ位置と、各ハッチから入ったときの立つ位置。始めの向き：着いたときの向き、ハッチを向いた向き、そこから90°ずらした向き。
     */
    probeAllTransits() {
      let n = 0, worst = { deg: 0 };
      const hist = [0, 0, 0, 0];
      for (const r of L.rooms) {
        const entries = [{ ...homeOf(r), yaw: 0 }].concat(L.hatches.filter((h) => h.to === r.id).map((h) => {
          const tr = buildTransit({ from: L.byId.get(h.from), to: r, h, pos: L.byId.get(h.from).center, yaw: 0, pitch: 0, wall: L.cfg.wall });
          return { pos: tr.end.pos, yaw: tr.end.yaw };
        }));
        for (const e of entries) for (const h of r.hatches) for (const mode of ['arrive', 'face', 'face+90']) {
          const d = h.center.map((v, i) => v - e.pos[i]);
          let yaw = mode === 'arrive' ? e.yaw : yawOf(d);
          const pitch = mode === 'arrive' ? 0 : pitchOf(d);
          if (mode === 'face+90') yaw += Math.PI / 2;
          const tr = buildTransit({ from: r, to: L.byId.get(h.to), h, pos: e.pos, yaw, pitch, wall: L.cfg.wall });
          const t = frameTurns(tr);
          const m = Math.max(t.maxView, t.maxUp);
          n++; hist[m < 2 ? 0 : m < 4 ? 1 : m < 8 ? 2 : 3]++;
          if (m > worst.deg) worst = { deg: m, hatch: h.id, kind: h.kind, mode, u: t.at, duration: tr.duration };
        }
      }
      return { transits: n, worst, histogram: { '<2°': hist[0], '2-4°': hist[1], '4-8°': hist[2], '>=8°': hist[3] } };
    },
    /** 床を歩く検査（描かない）：各部屋の立つ位置から、床のあちこち・壁の外・床の穴の上をめざして歩き、途中も終わりも内側か */
    probeAllWalks(per = 30, seed = 1) {
      let rnd = seed;
      const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
      let n = 0, bad = 0, worstTurn = 0, longest = { d: 0 };
      const fails = [];
      for (const r of L.rooms) {
        const start = initialPose(r);
        const targets = [];
        for (let i = 0; i < per; i++) targets.push([r.inner.min[0] - 6 + rand() * (r.size[0] + 12), r.inner.min[2] - 6 + rand() * (r.size[2] + 12)]);
        for (const h of r.hatches.filter((x) => x.kind === 'down')) targets.push([h.center[0], h.center[2]]);
        targets.push([r.inner.min[0], r.inner.min[2]], [r.inner.max[0], r.inner.max[2]]);
        for (const t of targets) {
          const w = buildWalk({ room: r, pos: start.pos, yaw: start.yaw, pitch: start.pitch, target: t });
          n++;
          let out = 0;
          for (let i = 0; i <= 40; i++) if (!insideRoom(r, w.at(i / 40).pos, 0.05)) out++;
          const e = w.end.pos, info = standingInfo(r, e);
          const ok = !out && insideRoom(r, e, 0.05) && info.standing && !info.overHole && info.floorClear >= Math.min(info.floorMargin, MIN_FLOOR_CLEAR) - 1e-6;
          if (!ok) { bad++; if (fails.length < 10) fails.push({ room: r.id, target: t, out, ...info }); }
          const ft = frameTurns(w); worstTurn = Math.max(worstTurn, ft.maxView, ft.maxUp);
          if (w.length > longest.d) longest = { d: w.length, duration: w.duration, room: r.name };
        }
      }
      return { walks: n, bad, fails, worstTurn, longest };
    },
  });
  document.body.dataset.ready = '1';
  resolveReady(api.state());
}
