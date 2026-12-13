// walk-in-treemap：箱の部屋が上下左右前後に積み重なった3Dツリーマップの中を、床を歩き、ハッチを選んで渡り歩く。
// URL：?still=1（撮影用。描画ループを止め、__cube の関数で1フレームずつ描く）、?min=500（まとめる下限、億円）、?room=ID（最初の部屋）、
//      ?reduced=1|0（動きを減らす設定を上書き。既定は端末の prefers-reduced-motion）
import { SECTION_NOTES } from '../data/section-notes.js';
import * as THREE from 'three';
import { insideRoom, formatDims } from './layout3d.js';
import { loadLayout } from './layoutCache.js';
import { normalizeHatches, hatchOverlaps, HATCH } from './hatchsize.js';
import {
  roomColors, createRoom3D, disposeRoom3D, dressRoom, reorientRoom, makeWallMaterial, setHatchState, highlightHatch,
  hatchLights, setLightUniforms, applyRoomLight, lightAtCPU, BG_INSIDE, formatAmount, listHeading, unitText, unitFrameOf, UNIT, HILITE, SEE,
} from './room.js';
import { setRevealCheck, TEXTS, fadeLabel } from './room.js';
import { buildTransit, buildWalk, homeOf, frameTurns, dirOf, yawOf, pitchOf, mixAngle, standEye, floorSpot, floorMargin, overFloorHole, MIN_FLOOR_CLEAR } from './motion.js';
import { createMinimap } from './minimap.js';
import { buildOutside } from './outside.js';
import { loadFont, textsReady, reportMissing, onTextSynced } from './text3d.js';
import * as sound from './sound.js';
import { formatYen } from '../lib/format.js';
import { sectionColor, OUTSIDE, DARK_LEVEL } from './colors.js';
import { applyHier, HIER, HA, HB } from './hierarchy.js';

THREE.ColorManagement.enabled = false; // 色は palette.js の16進のまま（光はシェーダの中で掛ける）

const params = new URLSearchParams(location.search);
// 入るまで伏せる（A・B）：訪れた部屋と、いま向かっている部屋だけ、金額と寸法を見せる。?reveal=all で伏せない（検査用）
const REVEAL_ALL = params.get('reveal') === 'all';
let revealState = null, revealExtra = null;
const revealed = (id) => REVEAL_ALL || !revealState || revealState.visited.has(id) || id === revealState.roomId || id === revealExtra;
setRevealCheck(revealed);
const still = params.get('still') === '1';
const minOku = params.has('min') ? Number(params.get('min')) : undefined;
const START = params.get('room') || '予備費';
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const DATA_URL = new URL('../data/budget.json', import.meta.url);
const LAYOUT_URL = new URL('../data/cube-layout.json', import.meta.url);

// 動きを減らす設定（R002-07）：URL の ?reduced=1|0 が優先、なければ端末の設定
const mqReduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
let reduced = params.has('reduced') ? params.get('reduced') === '1' : !!mqReduced?.matches;
if (!params.has('reduced')) mqReduced?.addEventListener?.('change', (e) => { reduced = e.matches; });

const $ = (s) => document.querySelector(s);
const stageEl = $('#stage'), hudEl = $('#hud'), tipEl = $('#tip'), toastEl = $('#toast'), outBtn = $('#out'), soundBtn = $('#sound'), legendEl = $('#legend'), statusEl = $('#status');
const hintEl = $('#hint'), miniEl = $('#mini'), miniCanvas = $('#mini canvas'), miniCap = $('#mini .cap');
const navEl = $('#hatchnav'), navList = $('#hatchnav ul'), itemsBtn = $('#items-btn'), itemsEl = $('#items'), announceEl = $('#announce'), fadeEl = $('#fade');
const PANELS = [hudEl, hintEl, miniEl, toastEl];
const TOOLS = [outBtn, soundBtn];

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
  const data = await (await fetch(DATA_URL)).json();
  const lay = await loadLayout(data, { minOku, cacheUrl: LAYOUT_URL });
  const L = lay.L;
  for (const w of L.warnings) console.info('[cube] ' + w);
  // 階層の見せ方の試作（?hier=a：区分の境を厚く／?hier=b：区分の中を見通す）。指定なしは何もしない
  const hierInfo = applyHier(L, HIER);
  if (hierInfo) console.info(`[cube] 階層の案 ${HIER}`, hierInfo);
  // ハッチはすべて人が通れる同じ大きさ（1.2m角）。行き先の規模は縁の太さと文字で示す
  const hatchNorm = normalizeHatches(L);
  for (const x of hatchNorm.exceptions) console.info(`[cube] 共有面が狭く、ハッチを ${x.hole.toFixed(2)}m にした: ${x.a} / ${x.b}`);
  const colors = roomColors(L);
  const hatchMap = new Map(L.hatches.map((h) => [h.id, h]));

  // ---------------------------------------------------------------- three
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: still });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  stageEl.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG_INSIDE);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.03, 600);
  camera.rotation.order = 'YXZ';

  await loadFont();
  const wallMat = makeWallMaterial(HB ? { see: true } : null);
  // 案B：仕切りの半透明の面（光と目盛りは壁と同じ。uniforms を共有）。床は下からも見えるよう両面、壁は部屋の内側からだけ
  const glassMat = HB ? { floor: makeWallMaterial({ glass: true, see: true, uniforms: wallMat.uniforms, side: THREE.DoubleSide }), wall: makeWallMaterial({ glass: true, see: true, uniforms: wallMat.uniforms, side: THREE.FrontSide }) } : null;
  const interior = new THREE.Group();
  interior.name = 'interior';
  scene.add(interior);
  /** 部屋の3D（作るのは見えるようになったときだけ。離れたら捨てる：R002-05） */
  const R3 = new Map();
  /** 案B：その部屋を「見通せる仕切り」で作るか（今いる区分と、移動中の行き先の区分の部屋） */
  const wantSee = (id) => HB && !!S.seeSecs?.has(L.byId.get(id).sectionId);
  const sectionRooms = (secIds) => L.rooms.filter((r) => secIds.has(r.sectionId)).map((r) => r.id);
  function ensure(id) {
    let r = R3.get(id);
    if (r && HB && r.seeWanted !== wantSee(id)) { disposeRoom3D(r); R3.delete(id); r = null; }
    if (!r) {
      r = createRoom3D(L, colors, wallMat, L.byId.get(id), HB ? { see: wantSee(id), glassMaterial: glassMat } : undefined);
      r.seeWanted = wantSee(id);
      r.group.visible = false;
      interior.add(r.group);
      R3.set(id, r);
    }
    return r;
  }
  const R = (id) => ensure(id);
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
    visited: new Set(), passed: new Set(), trail: [], moves: 0, walks: 0, hover: null, selected: null, tipAtHatch: false, anim: null, reorienting: null,
    orbit: { theta: 0, phi: 0.42, dist: L.edge * 1.75 }, saved: null, lights: [], adapt: null, frames: 0, touchSelect: false, visibleNow: new Set(),
  };
  revealState = S; // 入るまで伏せる判定に、訪れた部屋の記録を渡す
  const neighborsOf = (id) => [...new Set(L.byId.get(id).hatches.map((h) => h.to))];
  const hatchById = (id) => hatchMap.get(id);
  const pairKey = (h) => `${Math.min(h.fromIndex, h.toIndex)}|${Math.max(h.fromIndex, h.toIndex)}`;

  // 描き直し（R002-05：何も変わらないときは描かない）
  let dirty = true;
  const requestRender = () => { if (still) render(); else dirty = true; };
  onTextSynced(() => { if (!still) dirty = true; });

  function initialPose(room) {
    // いちばん「行き先の多い」壁を向き、反対側の壁へ少し下がって立つ
    const walls = [[0, -1], [0, 1], [2, -1], [2, 1]];
    let best = null;
    for (const [k, s] of walls) {
      const hs = room.hatches.filter((h) => h.axisIndex === k && h.normal[k] === s);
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

  /** 部屋の組を作っておき、それ以外を捨てる。full の部屋はすべての文字、ほかは見えるようになったときに名前だけ（cull） */
  function activate(keep, fullIds = []) {
    if (HB) for (const id of sectionRooms(S.seeSecs)) keep.add(id);
    for (const [id, r] of R3) if (!keep.has(id) || (HB && r.seeWanted !== wantSee(id))) { disposeRoom3D(r); R3.delete(id); }
    for (const id of fullIds) { const r = ensure(id); dressRoom(r, L, dirOf(S.yaw, 0), true); }
  }
  const aroundOf = (...ids) => { const s = new Set(); for (const id of ids) { s.add(id); for (const n of neighborsOf(id)) s.add(n); } return s; };

  // ---------------------------------------------------------------- ハッチから見える部屋だけを描く（ポータルによる間引き：R002-05）
  const frustum = new THREE.Frustum(), projM = new THREE.Matrix4(), hbox = new THREE.Box3();
  const cornerVecs = (obj) => (obj.cornerV ??= obj.corners.map((p) => new THREE.Vector3(...p)));
  function cull() {
    camera.updateMatrixWorld();
    projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projM);
    const hosts = S.anim?.type === 'transit' ? [S.anim.h.from, S.anim.h.to] : [S.roomId];
    const vis = new Set(hosts);
    // 案B：今いる区分（移動中は行き先の区分も）の部屋は、仕切り越しに見えるので、すべて描く
    if (HB) for (const id of sectionRooms(S.seeSecs)) vis.add(id);
    for (const id of hosts) for (const obj of R(id).hatchObjs.values()) {
      if (vis.has(obj.h.to)) continue;
      hbox.setFromPoints(cornerVecs(obj));
      if (frustum.intersectsBox(hbox)) vis.add(obj.h.to);
    }
    for (const id of vis) {
      const r = ensure(id);
      // 案B：仕切りの向こうの部屋（同じ区分の、今いる部屋でも移動先でもない部屋）は、文字を薄く、1兆円の枠を出さない
      const dim = HB && r.seeWanted && !hosts.includes(id) ? SEE.textDim : null;
      const redim = r.dim !== dim;
      if (redim) { r.dim = dim; r.unitMesh.visible = dim == null; for (const g of r.texts ?? []) if (g.userData.kind === 'unit') g.visible = dim == null; }
      if (!r.dressed) {
        dressRoom(r, L, dirOf(S.yaw, 0), false); r.group.updateMatrixWorld(true);
        if (r.dim != null) for (const g of r.texts) if (g.userData.kind === 'unit') g.visible = false;
        applyRoomLight(r, id === S.roomId ? S.lights : null);
      } else if (redim) { r.group.updateMatrixWorld(true); applyRoomLight(r, id === S.roomId ? S.lights : null); }
    }
    for (const [id, r] of R3) {
      r.group.visible = vis.has(id);
      // 行き先が描かれていない開口には、行き先の色のふたを出す（真っ黒に抜けないように）
      if (r.group.visible && r.hatchObjs) for (const o of r.hatchObjs.values()) if (o.plug) o.plug.visible = !vis.has(o.h.to);
    }
    S.visibleNow = vis;
  }

  // ---------------------------------------------------------------- 光（A+B）
  function applyLight(roomId, { adapt = false } = {}) {
    const room = L.byId.get(roomId);
    S.lights = hatchLights(room, colors);
    setLightUniforms(wallMat, room, S.lights);
    if (HB) { const sb = L.sections.find((x) => x.id === room.sectionId).box; wallMat.uniforms.uSecMin.value.set(...sb.min); wallMat.uniforms.uSecMax.value.set(...sb.max); }
    if (adapt && !still && !reduced) { S.adapt = { t0: performance.now(), dur: 700 }; wallMat.uniforms.uAdapt.value = 0; }
    else { S.adapt = null; wallMat.uniforms.uAdapt.value = 1; }
    relight();
  }
  /** 文字の色を光に合わせる（今の部屋は暗い所で明るい文字、隣の部屋は明るい） */
  function relight() {
    for (const [id, r] of R3) {
      if (!r.dressed) continue;
      r.group.updateMatrixWorld(true);
      applyRoomLight(r, id === S.roomId ? S.lights : null);
    }
  }

  /** 今の部屋のハッチの見た目を、訪れた部屋・通ったハッチに合わせる */
  function applyHatchStates() {
    for (const obj of R(S.roomId).hatchObjs.values()) setHatchState(obj, { visitedDest: S.visited.has(obj.h.to), passed: S.passed.has(pairKey(obj.h)) });
    if (S.hover) highlight(S.hover, true);
    if (S.selected && S.selected !== S.hover) highlight(S.selected, true);
  }

  function arrive(room, viaHatch) {
    S.roomId = room.id;
    S.seeSecs = new Set([room.sectionId]);
    if (!S.visited.has(room.id)) S.visited.add(room.id);
    if (viaHatch) { S.trail.push(viaHatch.center.slice()); S.passed.add(pairKey(viaHatch)); }
    S.trail.push(S.pos.slice());
    activate(aroundOf(room.id), [room.id]);
    S.selected = null;
    setHover(null);
    applyHatchStates();
    applyLight(room.id, { adapt: !!viaHatch });
    updateHud();
    buildNav();
    closeItems();
    if (!viaHatch) sound.enterRoom(soundRoom(room));
    announce(arrivalText(room));
    requestRender();
  }
  const soundRoom = (r) => ({ volume: r.volume, section: r.sectionName, value: r.value, size: r.size });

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
    requestRender();
  }
  window.addEventListener('resize', resize);

  const isOutsideMode = () => S.mode === 'outside' || S.mode === 'toOutside' || S.mode === 'toInside';
  function applyCamera() {
    if (isOutsideMode()) return;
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
  /** 床・天井の文字の向き：見ている水平の向きが、今の文字の向きから60°を超えてずれたら、90°刻みの近い向きに作り直す */
  function checkOrientation() {
    if (S.mode !== 'inside' || S.anim?.type === 'transit') return;
    const Rr = R(S.roomId);
    if (!Rr.dressed) return;
    const d = dirOf(S.yaw, 0), fw = Rr.forward;
    if (d[0] * fw[0] + d[2] * fw[2] > Math.cos(60 * DEG)) return;
    const p = reorientRoom(Rr, L, d);
    if (!p) return;
    applyHatchStates();
    relight();
    const mine = p.then(() => { applyHatchStates(); relight(); if (S.reorienting === mine) S.reorienting = null; requestRender(); });
    S.reorienting = mine;
  }
  function drawMinimap() {
    if (isOutsideMode()) return;
    const r = L.byId.get(S.roomId);
    S.miniDot = minimap.draw({ pos: S.pos, yaw: S.yaw, room: r, color: colors[r.id] });
    const txt = `床の高さ ${Math.max(0, r.inner.min[1]).toFixed(1)}m（全体 ${L.edge.toFixed(1)}m）`;
    if (miniCap.textContent !== txt) miniCap.textContent = txt;
  }
  /** 行き先ラベルは、近づいたときか、選んでいるときだけ出す（壁の文字を減らす） */
  function fadeLabels() {
    const r3 = R(S.roomId); if (!r3) return;
    for (const obj of r3.hatchObjs.values()) {
      if (!obj.label) continue;
      const c = obj.worldCenter, d = Math.hypot(camera.position.x - c[0], camera.position.y - c[1], camera.position.z - c[2]);
      const on = obj.h.id === S.hover || obj.h.id === S.selected;
      const x = Math.min(1, Math.max(0, (TEXTS.labelFar - d) / (TEXTS.labelFar - TEXTS.labelNear)));
      fadeLabel(obj, on ? 1 : x * x * (3 - 2 * x));
    }
  }
  function render() {
    dirty = false;
    checkOrientation();
    applyCamera();
    if (!isOutsideMode()) { cull(); fadeLabels(); }
    drawMinimap();
    if (outside.group.visible) outside.faceCamera(camera, vp);
    renderer.render(scene, camera);
    S.frames++;
    if (S.rec) S.rec.push({ t: performance.now(), yaw: S.yaw / DEG, pitch: S.pitch / DEG, pos: S.pos.slice(), mode: S.mode, theta: S.orbit.theta / DEG });
    S.drawCalls = renderer.info.render.calls;
    S.triangles = renderer.info.render.triangles;
    if (S.hover || S.selected) positionTip();
  }

  // ---------------------------------------------------------------- HUD・案内・読み上げ
  const unitShort = (v) => { const r = v / UNIT.oku; return r >= 1.05 ? `1兆円の立方体 約${r.toFixed(1)}個分` : r >= 0.95 ? '1兆円の立方体と、ほぼ同じ' : unitText(v)[1].replace('この部屋は その', '1兆円の立方体の'); };
  // 予算のツリー構造のナビゲーション（左上。表示だけ）：13区分を金額の大きい順に並べ、いまいる区分だけ開いて部屋（費目）を見せる
  const treeEl = $('#tree');
  const TREE_SECS = [...L.sections].sort((a, b) => b.value - a.value);
  const TREE_ROOMS = new Map(L.sections.map((sec) => [sec.id, L.rooms.filter((x) => x.sectionId === sec.id).sort((a, b) => b.value - a.value)]));
  function renderTree(r) {
    if (!treeEl) return;
    const row = (cls, name, amt, extra = '') => `<div class="row ${cls}">${extra}<span class="n">${name}</span><span class="a">${amt}</span></div>`;
    let h = row('root', '国の予算', formatYen(L.statedOku ?? L.totalOku));
    const meta = `<div class="meta">${formatDims(r)}<br>${unitShort(r.value)}</div>`;
    for (const sec of TREE_SECS) {
      const on = sec.id === r.sectionId, rooms = TREE_ROOMS.get(sec.id);
      const single = rooms.length === 1 && rooms[0].selfSection;
      h += row(`tsec${on ? ' on' : ''}${on && single ? ' here' : ''}`, sec.name, formatYen(sec.value), `<span class="sw" style="--c:${sectionColor(sec.name)}"></span>`);
      if (on && SECTION_NOTES[sec.name]) h += `<div class="note">${SECTION_NOTES[sec.name]}</div>`;
      if (on && single) h += meta;
      if (on && !single) for (const x of rooms) {
        const open = revealed(x.id);
        h += row(`leaf${x.id === r.id ? ' here' : open ? ' seen' : ' hid'}`, open ? x.name : '？？？', open ? formatYen(x.value) : '', `<span class="dot">${x.id === r.id ? '●' : ''}</span>`);
        if (x.id === r.id) h += meta;
      }
    }
    h += `<div class="foot">訪れた部屋 ${S.visited.size} / ${L.rooms.length}</div>`;
    treeEl.innerHTML = h;
  }
  function updateHud() {
    const r = L.byId.get(S.roomId);
    hudEl.style.setProperty('--sec', sectionColor(r.sectionName));
    renderTree(r);
    hudEl.querySelector('.sec').textContent = r.selfSection ? `区分：${r.sectionName}` : `${r.sectionName}（${formatYen(r.sectionValue)}）の費目`;
    hudEl.querySelector('.name').textContent = r.name;
    hudEl.querySelector('.amt').textContent = formatYen(r.value);
    hudEl.querySelector('.unit').textContent = unitShort(r.value);
    hudEl.querySelector('.dims').textContent = `${formatDims(r)}・${Math.round(r.volume).toLocaleString('en-US')}㎥`;
    hudEl.querySelector('.visited').innerHTML = `訪れた部屋 <b>${S.visited.size}</b> / ${L.rooms.length}`;
    // まとめた部屋の内訳（R002-02：壁に収まらなくても、いつもここで読める）
    if (r.items && r.items.length) { itemsBtn.hidden = false; itemsBtn.textContent = `内訳を見る（${r.items.length}費目）`; }
    else itemsBtn.hidden = true;
  }
  function openItems() {
    const r = L.byId.get(S.roomId);
    if (!r.items?.length) return;
    itemsEl.querySelector('h2').textContent = `${r.name}（${formatYen(r.value)}）`;
    itemsEl.querySelector('.head').textContent = listHeading(r, L.cfg.minOku);
    const ul = itemsEl.querySelector('ul');
    ul.innerHTML = '';
    for (const it of r.items) {
      const li = document.createElement('li');
      const n = document.createElement('span'); n.className = 'n'; n.textContent = it.name;
      const a = document.createElement('span'); a.className = 'a'; a.textContent = formatAmount(it.value);
      li.append(n, a); ul.appendChild(li);
    }
    itemsEl.hidden = false;
    itemsBtn.setAttribute('aria-expanded', 'true');
    itemsEl.querySelector('.close').focus({ preventScroll: true });
  }
  function closeItems(focusBack = false) {
    if (itemsEl.hidden) return;
    itemsEl.hidden = true;
    itemsBtn.setAttribute('aria-expanded', 'false');
    if (focusBack) itemsBtn.focus({ preventScroll: true });
  }
  itemsBtn.addEventListener('click', (e) => { e.stopPropagation(); itemsEl.hidden ? openItems() : closeItems(); });
  itemsEl.querySelector('.close').addEventListener('click', (e) => { e.stopPropagation(); closeItems(true); });
  itemsEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeItems(true); } });

  function announce(text) { announceEl.textContent = ''; setTimeout(() => { announceEl.textContent = text; }, still ? 0 : 60); if (still) announceEl.textContent = text; }
  function arrivalText(r) {
    const n = r.hatches.length;
    return `${r.name}の部屋に入りました。${formatYen(r.value)}、${r.sectionName}${r.selfSection ? '' : 'の費目'}。${formatDims(r)}。${unitShort(r.value)}。ハッチ${n}つ。訪れた部屋 ${S.visited.size} / ${L.rooms.length}。`;
  }

  let toastTimer = null;
  function showToast(text, ms = 7000) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    if (!still) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }
  function hideToast() { toastEl.hidden = true; }

  function kindText(h) {
    const dir = h.kind === 'up' ? '↑ 上の部屋へ' : h.kind === 'down' ? '↓ 下の部屋へ' : '隣の部屋へ';
    return `${dir}・${h.sameSection ? '同じ区分' : '別の区分'}`;
  }
  const stateText = (h) => (S.passed.has(pairKey(h)) ? '訪れた部屋・このハッチを通った' : S.visited.has(h.to) ? '訪れた部屋（別のハッチから）' : 'まだ訪れていない部屋');
  const isTouch = () => document.body.classList.contains('is-touch');
  function fillTip(h) {
    const to = L.byId.get(h.to);
    tipEl.style.setProperty('--sec', sectionColor(to.sectionName));
    tipEl.innerHTML = '';
    const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; tipEl.appendChild(d); return d; };
    add('kind', kindText(h));
    add('name', to.name);
    if (revealed(to.id)) { add('amt', formatYen(to.value)); add('sub', `${to.sectionName}・${formatDims(to)}`); }
    else { add('amt', '？'); add('sub', `${to.sectionName}・大きさは、入ると分かります`); }
    add('state' + (S.visited.has(h.to) ? ' is-visited' : ' is-new'), stateText(h));
    // タッチでは、1回目のタップで行き先を出し、「ここへ進む」かもう一度のタップで移動する（R002-06）
    if (S.touchSelect && S.selected === h.id) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'go-btn'; b.textContent = 'ここへ進む';
      b.addEventListener('click', (e) => { e.stopPropagation(); startMove(h.id); });
      tipEl.appendChild(b);
      tipEl.classList.add('has-go');
    } else {
      tipEl.classList.remove('has-go');
      add('go', S.selected === h.id && !S.hover ? 'Enter で移動' : 'クリックで移動');
    }
    tipEl.hidden = false;
  }
  let pointer = null;
  function positionTip() {
    const id = S.hover ?? S.selected;
    if (!id || S.mode !== 'inside') { tipEl.hidden = true; return; }
    let x, y;
    if (pointer && S.hover && !S.tipAtHatch) { x = pointer.x; y = pointer.y; }
    else {
      const obj = R(S.roomId).hatchObjs.get(id);
      if (!obj) { tipEl.hidden = true; return; }
      const sp = screenOf(obj.worldCenter);
      x = sp.x; y = sp.y;
    }
    const w = tipEl.offsetWidth, hgt = tipEl.offsetHeight;
    if (S.touchSelect && S.selected === id && !S.hover) {
      // タッチ：札はハッチに重ならないよう、画面の上か下に寄せる（ハッチから遠いほう）
      const top = y > vp.h / 2 ? 64 : vp.h - hgt - 76;
      tipEl.style.left = `${clamp(x - w / 2, 8, vp.w - w - 8)}px`;
      tipEl.style.top = `${clamp(top, 8, vp.h - hgt - 8)}px`;
      return;
    }
    // 札がハッチ（ポインター）に重ならない位置に：右下 → 左下 → 右上 → 左上
    const cands = [[x + 18, y + 18], [x - w - 18, y + 18], [x + 18, y - hgt - 18], [x - w - 18, y - hgt - 18]];
    let pos = cands.find(([l, t]) => l >= 8 && t >= 8 && l + w <= vp.w - 8 && t + hgt <= vp.h - 8) ?? cands[0];
    tipEl.style.left = `${clamp(pos[0], 8, vp.w - w - 8)}px`;
    tipEl.style.top = `${clamp(pos[1], 8, vp.h - hgt - 8)}px`;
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

  // ---------------------------------------------------------------- ハッチの一覧（キーボード・読み上げ：R002-04）
  // 画面には出さない（読み上げ向け）。Tab でボタンに移ると、そのハッチを選んで向く（3D の強調と札がフォーカスの印）。Enter／Space で移動
  function hatchLabel(h) {
    const to = L.byId.get(h.to);
    const dir = h.kind === 'up' ? '上の部屋へ' : h.kind === 'down' ? '下の部屋へ' : '隣の部屋へ';
    return `${dir}：${to.name}、${revealed(to.id) ? formatYen(to.value) : '金額は入ると分かります'}、${h.sameSection ? '同じ区分' : `別の区分「${to.sectionName}」`}。${stateText(h)}`;
  }
  function buildNav() {
    navList.innerHTML = '';
    if (S.mode !== 'inside' && S.mode !== 'transit') return;
    for (const id of tabOrder()) {
      const h = hatchById(id);
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.hatch = id; b.textContent = hatchLabel(h);
      b.addEventListener('focus', () => { if (S.mode === 'inside' && S.selected !== id) { S.touchSelect = false; select(id); } });
      b.addEventListener('click', (e) => { e.stopPropagation(); S.viaKeyboard = true; startMove(id); });
      li.appendChild(b); navList.appendChild(li);
    }
  }

  // ---------------------------------------------------------------- ハッチの強調
  function highlight(id, on) {
    const obj = R(S.roomId)?.hatchObjs.get(id);
    if (!obj) return;
    highlightHatch(obj, on);
    // そのハッチの漏れ光を強める（縁を明るくするのと合わせて、選ばれていることが分かる）
    const room = L.byId.get(S.roomId), i = room.hatches.findIndex((h) => h.id === id);
    if (S.lights[i]) { S.lights[i].boost = on ? HILITE.glow : 1; setLightUniforms(wallMat, room, S.lights); }
    requestRender();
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
    S.tipAtHatch = !!id;
    if (!id) { S.touchSelect = false; tipEl.hidden = !S.hover; if (!S.hover) fadePanelsAt(null, null); requestRender(); return; }
    highlight(id, true);
    fillTip(hatchById(id));
    if (turn) {
      const obj = R(S.roomId).hatchObjs.get(id);
      const d = obj.worldCenter.map((v, i) => v - S.pos[i]);
      const yaw = Math.hypot(d[0], d[2]) < 0.3 ? S.yaw : yawOf(d);
      const pitch = clamp(pitchOf(d), -85 * DEG, 85 * DEG);
      // 回る速さの上限（約200°/秒）。動きを減らす設定では、すぐに向く
      const ang = Math.max(Math.abs(mixAngle(0, yaw - S.yaw, 1)), Math.abs(pitch - S.pitch)) / DEG;
      if (still || reduced) { S.yaw = S.yaw + mixAngle(0, yaw - S.yaw, 1); S.pitch = pitch; requestRender(); }
      else S.anim = { type: 'turn', t0: performance.now(), dur: clamp(ang / 200 * 1000, 250, 900), y0: S.yaw, p0: S.pitch, y1: S.yaw + mixAngle(0, yaw - S.yaw, 1), p1: pitch };
    }
    requestRender();
  }

  // ---------------------------------------------------------------- 移動（ハッチ）
  function startMove(hid) {
    if (S.mode !== 'inside') return;
    const h = hatchById(hid);
    if (!h || h.from !== S.roomId) return;
    if (S.anim?.type === 'walk') finishWalk(S.anim.w);
    const from = L.byId.get(h.from), to = L.byId.get(h.to);
    const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
    if (HB && S.seeSecs) S.seeSecs.add(to.sectionId); // 行き先の区分も、仕切り越しに見える形で用意しておく
    ensure(to.id);
    revealExtra = to.id; // 向かっている部屋は、着く前に用意するので、先に明かしておく
    dressRoom(R(to.id), L, dirOf(tr.end.yaw, 0), true); // 着いたときの向きで（着いてから作り直さない）
    if (S.selected) highlight(S.selected, false);
    if (S.hover) highlight(S.hover, false);
    S.selected = null; S.hover = null; S.touchSelect = false; tipEl.hidden = true;
    hoverRing.visible = walkRing.visible = false;
    fadePanelsAt(null, null);
    hideToast();
    closeItems();
    clearPassthrough();
    const wasKeyboard = S.viaKeyboard || navEl.contains(document.activeElement);
    S.viaKeyboard = false;
    S.mode = 'transit';
    releaseKeys(); kv.yaw = kv.pitch = kv.walk = 0; kv.walked = false;
    const vertical = h.kind !== 'wall';
    if (reduced && !still) {
      // 動きを減らす設定：短い暗転でつなぐ（道筋のアニメーションなし）
      sound.hatchStart({ duration: 0.7, vertical, crossSection: !h.sameSection });
      S.anim = { type: 'transit', tr, h, to, t0: performance.now(), fade: true, dur: 700, wasKeyboard };
    } else {
      sound.hatchStart({ duration: tr.duration, vertical, crossSection: !h.sameSection });
      if (vertical) sound.rise(h.kind === 'up' ? 'up' : 'down', tr.duration * 0.8);
      S.anim = { type: 'transit', tr, h, to, t0: performance.now(), wasKeyboard, passed: false };
    }
    if (wasKeyboard) stageEl.focus({ preventScroll: true });
    navList.innerHTML = '';
    requestRender();
    return tr;
  }
  function finishMove() {
    const { tr, h, to, passed } = S.anim;
    S.pos = tr.end.pos.slice(); S.yaw = tr.end.yaw; S.pitch = tr.end.pitch;
    S.anim = null;
    S.mode = 'inside';
    S.moves++;
    if (!passed) sound.enterRoom(soundRoom(to));
    sound.hatchEnd();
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
    if (reduced) { sound.walk(w.length, 0.7); S.anim = { type: 'walk', w, t0: performance.now(), fade: true, dur: 600 }; }
    else S.anim = { type: 'walk', w, t0: performance.now(), free: false, last: S.pos.slice() };
    requestRender();
    return w;
  }
  function finishWalk(w) {
    S.pos = w.end.pos.slice();
    if (!S.anim?.free) { S.yaw = w.end.yaw; S.pitch = w.end.pitch; }
    S.anim = null;
    S.walks++;
    S.trail.push(S.pos.slice());
    walkRing.visible = false;
    requestRender();
  }
  /** 床をクリックした点（床の座標 [x, z]）。床でなければ null */
  function pickFloor(x, y) {
    if (S.mode !== 'inside' || S.anim?.type === 'transit') return null;
    const fm = R(S.roomId).floorPick ?? R(S.roomId).floorMesh;
    if (!fm) return null;
    ray.setFromCamera(new THREE.Vector2((x / vp.w) * 2 - 1, -(y / vp.h) * 2 + 1), camera);
    const hit = ray.intersectObject(fm, false)[0];
    return hit ? [hit.point.x, hit.point.z] : null;
  }
  function showHoverRing(xz) {
    if (!xz) { if (hoverRing.visible) requestRender(); hoverRing.visible = false; stageEl.classList.remove('is-over-floor'); return; }
    const room = L.byId.get(S.roomId);
    const q = floorSpot(room, xz[0], xz[1]);
    hoverRing.position.set(q[0], room.inner.min[1] + 0.012, q[1]);
    hoverRing.visible = true;
    stageEl.classList.add('is-over-floor');
    requestRender();
  }
  function walkForward(dist) {
    const d = dirOf(S.yaw, 0);
    return startWalk([S.pos[0] + d[0] * dist, S.pos[2] + d[2] * dist]);
  }

  // ---------------------------------------------------------------- 外へ出る／中へ戻る
  function showOutside() {
    const r = L.byId.get(S.roomId);
    S.orbit.theta = Math.atan2(r.center[0], r.center[2]) || 0.6;
    S.orbit.phi = 0.42;
    outside.update(S.visited, S.trail, S.roomId);
    interior.visible = false;
    outside.group.visible = true;
    scene.background.set(OUTSIDE.background);
    outBtn.textContent = '中へ戻る';
    legendEl.hidden = false;
    hudEl.hidden = true;
    miniEl.hidden = true;
    navList.innerHTML = '';
    document.body.classList.add('is-outside');
    updateLegend();
  }
  function showInside() {
    S.mode = 'inside';
    outside.group.visible = false;
    interior.visible = true;
    scene.background.set(BG_INSIDE);
    outBtn.textContent = '外へ出る';
    legendEl.hidden = true;
    hudEl.hidden = false;
    miniEl.hidden = false;
    document.body.classList.remove('is-outside');
    tipEl.hidden = true;
    buildNav();
    requestRender();
  }
  function goOutside(instant = false) {
    if (S.mode !== 'inside') return;
    clearPassthrough();
    setHover(null); select(null);
    hideToast(); closeItems();
    if (S.anim?.type === 'walk') finishWalk(S.anim.w);
    S.anim = null;
    hoverRing.visible = walkRing.visible = false;
    S.saved = { pos: S.pos.slice(), yaw: S.yaw, pitch: S.pitch };
    sound.goOutside(instant || still || reduced ? 0.6 : 1.9);
    if (instant || still) {
      showOutside();
      S.mode = 'outside';
      const t = orbitPose(); camera.position.copy(t.pos); camera.quaternion.copy(t.quat);
      render();
      return;
    }
    if (reduced) { S.mode = 'toOutside'; S.anim = { type: 'xfade', t0: performance.now(), dur: 600, mid: () => { showOutside(); const t = orbitPose(); camera.position.copy(t.pos); camera.quaternion.copy(t.quat); }, end: () => { S.mode = 'outside'; } }; return; }
    showOutside();
    const target = orbitPose();
    S.mode = 'toOutside';
    camera.position.set(...S.pos); camera.rotation.set(S.pitch, S.yaw, 0);
    S.anim = { type: 'out', t0: performance.now(), dur: 1900, p0: camera.position.clone(), q0: camera.quaternion.clone(), target };
  }
  function goInside(instant = false) {
    if (S.mode !== 'outside') return;
    sound.goInside(instant || still || reduced ? 0.6 : 1.7);
    const restore = () => { S.pos = S.saved.pos.slice(); S.yaw = S.saved.yaw; S.pitch = S.saved.pitch; };
    if (instant || still) { restore(); showInside(); render(); return; }
    if (reduced) { S.mode = 'toInside'; S.anim = { type: 'xfade', t0: performance.now(), dur: 600, mid: () => { restore(); showInside(); S.mode = 'toInside'; }, end: () => { S.mode = 'inside'; } }; return; }
    S.mode = 'toInside';
    const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(S.saved.pitch, S.saved.yaw, 0, 'YXZ'));
    S.anim = { type: 'in', t0: performance.now(), dur: 1700, p0: camera.position.clone(), q0: camera.quaternion.clone(), p1: new THREE.Vector3(...S.saved.pos), q1, finish: () => { restore(); showInside(); } };
  }
  outBtn.addEventListener('click', (e) => { e.stopPropagation(); S.mode === 'outside' ? goInside() : goOutside(); });

  // 説明（外）
  legendEl.querySelector('.total').textContent = formatYen(L.statedOku);
  const yobi = L.rooms.find((r) => r.name === '予備費');
  const legendBody = legendEl.querySelector('.body');
  legendBody.innerHTML = '';
  const lg = (html) => { const d = document.createElement('div'); d.innerHTML = html; legendBody.appendChild(d); return d; };
  if (HA) lg(`箱の1つ1つが部屋で、体積が金額に比例し、部屋の体積の合計が歳出の総額。区分の境は厚い壁で、全体の外形は一辺${L.edge.toFixed(1)}m（壁がなければ一辺${L.hier.edgeBefore.toFixed(1)}m）。`);
  else lg(`大きな立方体（一辺${L.edge.toFixed(1)}m）の体積が歳出の総額。箱の1つ1つが部屋で、体積が金額に比例します。`);
  lg('<span class="sw" style="background:#8f9bb0;opacity:.95"></span>濃い箱：訪れた部屋（<span class="vis"></span>）');
  lg('<span class="sw" style="background:#8f9bb0;opacity:.3"></span>淡い箱：まだの部屋');
  lg('<span class="sw" style="background:#ff5a36;border-color:#ff5a36"></span>線：たどった道筋（点が今いる部屋）');
  if (yobi) lg('<span class="sw dash"></span>点線の立方体：予備費（1兆円、一辺約10m）。全体の内側にあり、ほかの箱の手前に重ねて描いています。部屋の床の隅にある細い線の枠と同じ大きさです。');
  lg('<span style="font-size:12px;color:#aab3c0">ドラッグで回す・ホイールで寄る</span>');
  // 出典（R002-09：全件を DOM で組む）
  const srcEl = legendEl.querySelector('.source');
  srcEl.textContent = '出典：';
  (data.sources ?? []).forEach((s, i) => {
    if (i) srcEl.append('／');
    const a = document.createElement('a'); a.href = s.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = s.label;
    srcEl.appendChild(a);
  });
  function updateLegend() { const v = legendEl.querySelector('.vis'); if (v) v.textContent = `${S.visited.size} / ${L.rooms.length}`; }

  // ---------------------------------------------------------------- 入力
  const ray = new THREE.Raycaster();
  function pickHatch(x, y) {
    if (S.mode !== 'inside') return null;
    applyCamera();
    camera.updateMatrixWorld();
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
  /** 右上のボタン（外へ出る・音）の下にハッチがあるとき、ボタンを薄くしてポインターを透過させ、下のハッチを押せるようにする */
  function updatePassthrough(x, y, hid) {
    for (const b of TOOLS) {
      const r = b.getBoundingClientRect();
      const inRect = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      b.classList.toggle('is-pass', !!(inRect && hid));
    }
  }
  // ハッチの見えている所からボタンの上へ動かしたとき（ハッチに重ねたまま）だけ透過する。よそからボタンへ来たときは、ボタンを押せる
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || S.mode !== 'inside' || drag) return;
    if (!TOOLS.some((b) => b.contains(e.target))) return;
    if (!S.hover) return;
    const id = pickHatch(e.clientX, e.clientY);
    if (id && id === S.hover) { pointer = { x: e.clientX, y: e.clientY }; S.tipAtHatch = false; positionTip(); updatePassthrough(e.clientX, e.clientY, id); }
    else { setHover(null); }
  }, true);
  const clearPassthrough = () => { for (const b of TOOLS) b.classList.remove('is-pass'); };
  document.documentElement.addEventListener('pointerleave', clearPassthrough);

  let drag = null;
  stageEl.addEventListener('pointerdown', (e) => {
    document.body.classList.toggle('is-touch', e.pointerType === 'touch');
    if (document.activeElement !== stageEl && !navEl.contains(document.activeElement)) stageEl.focus({ preventScroll: true });
    drag = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId, type: e.pointerType };
    stageEl.setPointerCapture(e.pointerId);
  });
  stageEl.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > (drag.type === 'touch' ? 9 : 5)) { drag.moved = true; stageEl.classList.add('is-dragging'); }
      if (drag.moved) {
        drag.x = e.clientX; drag.y = e.clientY;
        if (S.mode === 'inside' || S.mode === 'transit') {
          if (S.mode === 'inside' || !S.anim?.fade) {
            const k = (camera.fov * DEG) / vp.h;
            S.yaw += dx * k; S.pitch = clamp(S.pitch + dy * k, -88 * DEG, 88 * DEG);
            if (S.anim?.type === 'turn') S.anim = null;
            if (S.anim?.type === 'walk') S.anim.free = true; // 歩きながら見回せる
          }
          hoverRing.visible = false;
        } else if (S.mode === 'outside') {
          S.orbit.theta -= dx * 0.006; S.orbit.phi = clamp(S.orbit.phi + dy * 0.006, -1.45, 1.45);
          const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
        }
        requestRender();
        return;
      }
    }
    if (e.pointerType === 'touch') return;
    if (S.mode === 'inside') {
      S.tipAtHatch = false;
      const id = pickHatch(e.clientX, e.clientY);
      setHover(id); positionTip();
      updatePassthrough(e.clientX, e.clientY, id);
      showHoverRing(!id ? pickFloor(e.clientX, e.clientY) : null);
    } else if (S.mode === 'outside') showBoxTip(pickBox(e.clientX, e.clientY), e.clientX, e.clientY);
  });
  const endDrag = (e) => {
    if (!drag) return;
    const wasDrag = drag.moved, type = drag.type;
    drag = null;
    stageEl.classList.remove('is-dragging');
    if (wasDrag || S.mode !== 'inside') return;
    const id = pickHatch(e.clientX, e.clientY);
    if (type === 'touch') {
      // タッチ：1回目は選んで行き先を出す（向きは変えない）。同じハッチをもう一度タップで移動（R002-06）
      if (id) {
        if (S.selected === id && S.touchSelect) { startMove(id); return; }
        S.touchSelect = true;
        hideToast();
        select(id, { turn: false });
        announce(`${hatchLabel(hatchById(id))}。もう一度タップするか「ここへ進む」で移動します。`);
        return;
      }
      if (S.selected) select(null);
      const xz = pickFloor(e.clientX, e.clientY);
      if (xz) startWalk(xz);
      return;
    }
    if (id) { startMove(id); return; }
    const xz = pickFloor(e.clientX, e.clientY);
    if (xz) startWalk(xz);
  };
  stageEl.addEventListener('pointerup', endDrag);
  stageEl.addEventListener('pointercancel', () => { drag = null; stageEl.classList.remove('is-dragging'); });
  stageEl.addEventListener('pointerleave', (e) => {
    if (e.relatedTarget && TOOLS.some((b) => b.contains(e.relatedTarget))) return; // ボタンの上へ：ハッチに重ねたまま（透過の判定は window の pointermove で）
    if (!drag && S.mode === 'inside') { setHover(null); showHoverRing(null); }
  });
  stageEl.addEventListener('wheel', (e) => {
    if (S.mode !== 'outside') return;
    e.preventDefault();
    S.orbit.dist = clamp(S.orbit.dist * Math.exp(e.deltaY * 0.001), L.edge * 0.9, L.edge * 3.5);
    const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
    requestRender();
  }, { passive: false });
  function showBoxTip(id, x, y) {
    if (!id) { tipEl.hidden = true; return; }
    const r = L.byId.get(id);
    tipEl.style.setProperty('--sec', sectionColor(r.sectionName));
    tipEl.innerHTML = '';
    tipEl.classList.remove('has-go');
    const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; tipEl.appendChild(d); };
    add('kind', S.visited.has(id) ? (id === S.roomId ? '今いる部屋' : '訪れた部屋') : 'まだ訪れていない部屋');
    add('name', r.name);
    add('amt', formatYen(r.value));
    add('sub', `${r.sectionName}・${formatDims(r)}`);
    tipEl.hidden = false;
    tipEl.style.left = `${clamp(x + 18, 8, vp.w - tipEl.offsetWidth - 8)}px`;
    tipEl.style.top = `${clamp(y + 18, 8, vp.h - tipEl.offsetHeight - 8)}px`;
  }

  /** ハッチの並び：今向いている方向から時計回りに壁のハッチ、次に天井、床 */
  function tabOrder() {
    const objs = [...R(S.roomId).hatchObjs.values()];
    const ang = (o) => { const d = o.worldCenter.map((v, i) => v - S.pos[i]); let a = (S.yaw - yawOf(d)) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a; };
    const rank = { wall: 0, up: 1, down: 2 };
    return objs.sort((a, b) => rank[a.h.kind] - rank[b.h.kind] || ang(a) - ang(b)).map((o) => o.h.id);
  }
  const typing = (t) => t && (t.tagName === 'A' || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // ブラウザの操作（Ctrl+O など）は奪わない
    const onButton = e.target && e.target.tagName === 'BUTTON';
    if ((e.key === 'Enter' || e.key === ' ') && (onButton || typing(e.target))) return; // ボタン・リンクは自分で動く
    if (typing(e.target)) return;
    if (!itemsEl.hidden && itemsEl.contains(e.target)) return;
    if (e.key === 'o' || e.key === 'O') { S.mode === 'outside' ? goInside() : goOutside(); return; }
    // 押している間なめらかに動き続ける（矢印キー・W・S）。押下の状態だけを持ち、描画のたびに経過時間ぶん動かす（tick の applyKeyMotion）。
    // 撮影用の ?still=1（描画ループなし）と、動きを減らす設定では、これまでどおり1回ごとの段階的な動き
    if (continuousKeys() && KEYMAP[e.key] && (S.mode === 'inside' || S.mode === 'outside')) {
      e.preventDefault();
      if (!held.has(KEYMAP[e.key])) {
        held.add(KEYMAP[e.key]);
        if (S.mode === 'inside') {
          if (S.anim?.type === 'turn' && e.key.startsWith('Arrow')) S.anim = null;
          if (S.anim?.type === 'walk') { if (KEYMAP[e.key] === 'fwd' || KEYMAP[e.key] === 'back') { S.anim = null; walkRing.visible = false; } else S.anim.free = true; }
          if (KEYMAP[e.key] === 'fwd' || KEYMAP[e.key] === 'back') hideToast();
        }
        kickLoop();
      }
      return;
    }
    if (S.mode === 'inside') {
      const step = 6 * DEG;
      if (e.key === 'ArrowLeft') { S.yaw += step; e.preventDefault(); }
      else if (e.key === 'ArrowRight') { S.yaw -= step; e.preventDefault(); }
      else if (e.key === 'ArrowUp') { S.pitch = clamp(S.pitch + step, -88 * DEG, 88 * DEG); e.preventDefault(); }
      else if (e.key === 'ArrowDown') { S.pitch = clamp(S.pitch - step, -88 * DEG, 88 * DEG); e.preventDefault(); }
      else if (e.key === 'w' || e.key === 'W') { walkForward(3); }
      else if (e.key === 's' || e.key === 'S') { walkForward(-2); }
      else if (e.key === 'Enter' && S.selected) { e.preventDefault(); S.viaKeyboard = true; startMove(S.selected); }
      else if (e.key === 'Escape') { select(null); setHover(null); }
      else return;
      if (S.anim?.type === 'turn' && e.key.startsWith('Arrow')) S.anim = null;
      if (S.anim?.type === 'walk' && e.key.startsWith('Arrow')) S.anim.free = true;
      requestRender();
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
      requestRender();
    }
  });

  // ---------------------------------------------------------------- 押している間の連続した動き（矢印キーで見回す・W／S で歩く）
  // 作者の指摘「十字キーの移動がカクカクする」：1回ごとに 6° 跳ぶのをやめ、押している間は一定の速さで回り続け、離すと止まる。
  // 押し始め・離したときは短い加速・減速（時定数 KEYMOVE.ease 秒）。キーの自動リピートには左右されない（押下の状態だけを見る）
  const KEYMOVE = { yaw: 75 * DEG, pitch: 55 * DEG, fwd: 1.6, back: 1.2, orbit: 1.1, ease: 0.12, maxDt: 0.066 };
  const KEYMAP = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', w: 'fwd', W: 'fwd', s: 'back', S: 'back' };
  const held = new Set();
  const kv = { yaw: 0, pitch: 0, walk: 0, t: null, walked: false };
  const continuousKeys = () => !still && !reduced;
  function releaseKeys() { held.clear(); }
  // 離したキーは、どの状態（移動の途中・外・入口の画面）でも必ず外す
  window.addEventListener('keyup', (e) => { if (KEYMAP[e.key]) held.delete(KEYMAP[e.key]); });
  window.addEventListener('blur', releaseKeys);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseKeys(); });
  // 描画ループ（tick）は毎フレーム回っているので、押下の状態を変えるだけでよい（描き直すのは動いている間だけ）
  function kickLoop() { dirty = true; }
  const keyMoving = () => held.size > 0 || Math.abs(kv.yaw) > 1e-4 || Math.abs(kv.pitch) > 1e-4 || Math.abs(kv.walk) > 1e-4;
  /** 押下の状態から、経過時間ぶん向き・位置を動かす。動いたら true */
  function applyKeyMotion(now) {
    if (!keyMoving()) { kv.t = null; return false; }
    // 加速・減速は実時間で（遅い端末でも、離せば同じ時間で止まる）。動く量は1フレームに maxDt 秒ぶんまで（画が跳ばない）
    const rdt = kv.t == null ? 1 / 60 : clamp((now - kv.t) / 1000, 0, 0.25);
    const dt = Math.min(rdt, KEYMOVE.maxDt);
    kv.t = now;
    const blockedEntry = !document.getElementById('entry')?.hidden;
    const inside = S.mode === 'inside' && S.anim?.type !== 'transit' && !blockedEntry, outside = S.mode === 'outside' && !blockedEntry;
    const on = (k) => (inside || outside) && held.has(k);
    const tYaw = (on('left') ? 1 : 0) - (on('right') ? 1 : 0), tPitch = (on('up') ? 1 : 0) - (on('down') ? 1 : 0);
    const tWalk = inside ? (on('fwd') ? KEYMOVE.fwd : 0) - (on('back') ? KEYMOVE.back : 0) : 0;
    const a = 1 - Math.exp(-rdt / KEYMOVE.ease);
    kv.yaw += (tYaw - kv.yaw) * a; kv.pitch += (tPitch - kv.pitch) * a; kv.walk += (tWalk - kv.walk) * a;
    // 目標が 0 で、速さが最高の 3% 未満になったら止める（回る速さ約2°/秒、歩く速さ約5cm/秒）
    for (const k of ['yaw', 'pitch', 'walk']) if (Math.abs(kv[k]) < (k === 'walk' ? 0.05 : 0.03) && !(k === 'yaw' ? tYaw : k === 'pitch' ? tPitch : tWalk)) kv[k] = 0;
    if (inside) {
      S.yaw += kv.yaw * KEYMOVE.yaw * dt;
      S.pitch = clamp(S.pitch + kv.pitch * KEYMOVE.pitch * dt, -88 * DEG, 88 * DEG);
      if ((kv.yaw || kv.pitch) && S.anim?.type === 'walk') S.anim.free = true;
      if (kv.walk) {
        // 見ている水平の向きへ歩く。壁の手前（floorMargin）で止まる。床の穴の上は通り過ぎてよいが、止まるときは穴の外へ寄せる
        const room = L.byId.get(S.roomId), m = floorMargin(room), d = dirOf(S.yaw, 0);
        const x = clamp(S.pos[0] + d[0] * kv.walk * dt, room.inner.min[0] + m, room.inner.max[0] - m);
        const z = clamp(S.pos[2] + d[2] * kv.walk * dt, room.inner.min[2] + m, room.inner.max[2] - m);
        sound.walked(Math.hypot(x - S.pos[0], z - S.pos[2]));
        S.pos = [x, standEye(room), z];
        kv.walked = true;
      } else if (kv.walked && !held.has('fwd') && !held.has('back')) {
        kv.walked = false;
        S.walks++;
        S.trail.push(S.pos.slice());
        const room = L.byId.get(S.roomId);
        if (overFloorHole(room, S.pos[0], S.pos[2], 0.02)) startWalk([S.pos[0], S.pos[2]]); // 穴の上で止まらない：いちばん近い床へ短く歩く
      }
    } else if (outside) {
      S.orbit.theta -= kv.yaw * KEYMOVE.orbit * dt;
      S.orbit.phi = clamp(S.orbit.phi + kv.pitch * KEYMOVE.orbit * dt, -1.45, 1.45);
      const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
    } else { kv.yaw = kv.pitch = kv.walk = 0; }
    return true;
  }

  // 音（既定はオフ。ボタンで開始）
  sound.attachButton(soundBtn);
  sound.armFromStorage();

  // ---------------------------------------------------------------- ループ
  function setFade(v) { fadeEl.style.opacity = String(v); }
  function tick(now) {
    const a = S.anim;
    let active = !!a;
    if (a?.type === 'transit' && a.fade) {
      // 暗転：前半で暗くし、真ん中で着いた位置へ、後半で明るく
      const u = clamp((now - a.t0) / a.dur, 0, 1);
      setFade(u < 0.5 ? u * 2 : 2 - u * 2);
      if (u >= 0.5 && !a.done) { a.done = true; const keep = S.anim; finishMove(); S.anim = { type: 'fadeIn', t0: keep.t0, dur: keep.dur }; }
    } else if (a?.type === 'transit') {
      const u = (now - a.t0) / 1000 / a.tr.duration;
      if (u >= 1) finishMove();
      else {
        const st = a.tr.at(u); S.pos = st.pos; S.yaw = st.yaw; S.pitch = st.pitch;
        if (!a.passed && st.room !== a.h.from) { a.passed = true; sound.enterRoom(soundRoom(a.to)); } // 壁を通った瞬間に響きを移す
      }
    } else if (a?.type === 'fadeIn' || (a?.type === 'walk' && a.fade) || a?.type === 'xfade') {
      const u = clamp((now - a.t0) / a.dur, 0, 1);
      setFade(u < 0.5 ? u * 2 : 2 - u * 2);
      if (a.type === 'walk' && u >= 0.5 && !a.done) { a.done = true; const w = a.w; finishWalk(w); S.anim = { type: 'fadeIn', t0: a.t0, dur: a.dur }; }
      if (a.type === 'xfade' && u >= 0.5 && !a.done) { a.done = true; a.mid(); }
      if (u >= 1) { setFade(0); if (a.type === 'xfade') a.end(); if (S.anim === a || S.anim?.type === 'fadeIn') S.anim = null; }
    } else if (a?.type === 'walk') {
      const u = (now - a.t0) / 1000 / a.w.duration;
      if (u >= 1) { sound.walked(Math.hypot(a.w.end.pos[0] - S.pos[0], a.w.end.pos[2] - S.pos[2])); finishWalk(a.w); }
      else {
        const st = a.w.at(u);
        sound.walked(Math.hypot(st.pos[0] - S.pos[0], st.pos[2] - S.pos[2]));
        S.pos = st.pos; if (!a.free) { S.yaw = st.yaw; S.pitch = st.pitch; }
      }
    } else if (a?.type === 'turn') {
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      S.yaw = a.y0 + (a.y1 - a.y0) * e; S.pitch = a.p0 + (a.p1 - a.p0) * e;
      if (u >= 1) S.anim = null;
    } else if (a?.type === 'out') {
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      camera.position.lerpVectors(a.p0, a.target.pos, e);
      camera.quaternion.slerpQuaternions(a.q0, a.target.quat, clamp(e * 1.4, 0, 1));
      if (u >= 1) { S.anim = null; S.mode = 'outside'; }
    } else if (a?.type === 'in') {
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      camera.position.lerpVectors(a.p0, a.p1, e);
      camera.quaternion.slerpQuaternions(a.q0, a.q1, clamp((e - 0.3) / 0.7, 0, 1));
      if (u >= 1) { S.anim = null; a.finish(); }
    }
    if (S.adapt) {
      const u = clamp((now - S.adapt.t0) / S.adapt.dur, 0, 1);
      wallMat.uniforms.uAdapt.value = u * u * (3 - 2 * u);
      if (u >= 1) S.adapt = null;
      active = true;
    }
    if (applyKeyMotion(now)) active = true;
    if (active || dirty) render();
    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- はじめ
  const p0 = initialPose(start);
  S.pos = p0.pos; S.yaw = p0.yaw; S.pitch = p0.pitch;
  arrive(start, null);
  updateLegend();
  resize();
  await textsReady();
  relight();
  reportMissing();
  statusEl.hidden = true;
  render();
  // 入口の画面：初めての人に、これが何かを先に伝える。「中に入る」で最初の部屋に立つ（撮影用の ?still=1 では出さない。?entry=1 で出す）
  const entryEl = $('#entry');
  const firstHint = () => { if (start.name === '予備費') showToast('床を押すとそこへ歩き、壁の穴を選ぶと隣の部屋へ進みます。', 9000); };
  if (entryEl && (!still || params.get('entry') === '1') && params.get('entry') !== '0') {
    entryEl.hidden = false;
    releaseKeys();
    const btn = $('#enter');
    btn.focus();
    btn.addEventListener('click', () => { entryEl.hidden = true; stageEl.focus(); firstHint(); }, { once: true });
  } else firstHint();
  if (!still) requestAnimationFrame(tick);

  // ---------------------------------------------------------------- テスト用の入口
  const roomInfo = (r) => ({ id: r.id, name: r.name, value: r.value, section: r.sectionName, size: r.size, volume: r.volume, inner: r.inner, box: r.box });
  /** 動きを止める（ハッチの移動の途中なら、着いたところまで進める） */
  function stopAnim() {
    if (S.anim?.type === 'transit') finishMove();
    else if (S.anim?.type === 'walk') finishWalk(S.anim.w);
    S.anim = null;
    setFade(0);
  }
  /** 描いてから、文字の準備と床・天井の文字の向きの入れ替えが終わるまで待つ */
  async function settle() {
    render(); await textsReady(); render();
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
  const countTexts = () => { let n = 0; for (const r of R3.values()) for (const g of r.texts ?? []) g.traverse((o) => { if (o.isMesh && o.text !== undefined) n++; }); return n; };
  Object.assign(api, {
    L, S, camera, renderer, scene, hatchNorm, sound, layoutSource: lay.source, layoutMs: lay.ms, darkLevel: DARK_LEVEL, hier: HIER, hierInfo,
    render: settle,
    state() {
      const r = L.byId.get(S.roomId);
      return {
        mode: S.mode, roomId: S.roomId, room: roomInfo(r), pos: S.pos.slice(), yaw: S.yaw / DEG, pitch: S.pitch / DEG,
        inside: insideRoom(r, S.pos, 0.05), clearance: Math.min(...[0, 1, 2].flatMap((k) => [S.pos[k] - r.inner.min[k], r.inner.max[k] - S.pos[k]])),
        ...standingInfo(r, S.pos), anim: S.anim?.type ?? null,
        visited: S.visited.size, rooms: L.rooms.length, moves: S.moves, walks: S.walks, passed: S.passed.size, hover: S.hover, selected: S.selected,
        tip: tipEl.hidden ? null : tipEl.innerText, toast: toastEl.hidden ? null : toastEl.textContent, hud: hudEl.innerText,
        floorForward: R(S.roomId).forward, fov: camera.fov, drawCalls: S.drawCalls, frames: S.frames, reduced,
        focus: document.activeElement ? (document.activeElement.id || document.activeElement.dataset?.hatch || document.activeElement.tagName) : null,
        nav: navList.children.length, announce: announceEl.textContent, sound: sound.isOn(), fade: Number(fadeEl.style.opacity || 0),
      };
    },
    hatches() {
      render();
      return [...R(S.roomId).hatchObjs.values()].map((o) => {
        const to = L.byId.get(o.h.to);
        return { id: o.h.id, to: to.id, toName: to.name, toValue: to.value, kind: o.h.kind, sameSection: o.h.sameSection, hole: o.h.hole, outer: o.h.outer, border: o.h.border,
          center: o.worldCenter, screen: screenOf(o.worldCenter), labelForced: o.labelForced, label: o.label?.text,
          visitedDest: o.state.visitedDest, passed: o.state.passed, ring: o.passRing.visible, frameColor: o.frames[0] ? '#' + o.frames[0].material.color.getHexString() : null, hoverRim: !!o.hoverRim?.visible, dark: o.dark,
          // 強調の検査用：縁（frames）の色すべて、強調中か、漏れ光の強め方、文字の大きさ、穴の画面上の箱（画素）
          frameColors: o.frames.map((f) => '#' + f.material.color.getHexString()), on: !!o.on, inPartition: !!o.inPartition,
          glowBoost: S.lights[L.byId.get(S.roomId).hatches.findIndex((x) => x.id === o.h.id)]?.boost ?? 1, labelSize: o.label?.fontSize ?? null,
          holeBox: (() => { const q = o.corners.map(screenOf); return { x0: Math.min(...q.map((v) => v.x)), x1: Math.max(...q.map((v) => v.x)), y0: Math.min(...q.map((v) => v.y)), y1: Math.max(...q.map((v) => v.y)) }; })() };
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
    /** ハッチの中心が画面の (sx, sy) に来るように向きを変える。届いた画面の位置を返す */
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
      S.tipAtHatch = !at;
      if (at) pointer = at;
      setHover(id); await textsReady(); render(); positionTip(); return api.state();
    },
    async select(id) { S.touchSelect = false; select(id); await textsReady(); render(); positionTip(); return api.state(); },
    async touchSelect(id) { S.touchSelect = true; document.body.classList.add('is-touch'); select(id, { turn: false }); await textsReady(); render(); positionTip(); return api.state(); },
    async key(k, shift = false) { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true })); return settle(); },
    async move(id, { instant = true } = {}) {
      const tr = startMove(id);
      if (!tr) throw new Error(`今の部屋（${S.roomId}）のハッチではありません: ${id}`);
      if (instant) finishMove();
      else await new Promise((res) => { const w = () => (S.mode === 'inside' ? res() : setTimeout(w, 50)); w(); });
      await settle();
      return { ...api.state(), duration: tr.duration, length: tr.length };
    },
    async walkTo(x, z, { instant = true } = {}) {
      const w = startWalk([x, z]);
      if (!w) return { ...api.state(), walked: false };
      if (instant && S.anim?.type === 'walk') finishWalk(w);
      else if (!instant) await new Promise((res) => { const f = () => (S.anim?.type !== 'walk' ? res() : setTimeout(f, 50)); f(); });
      await settle();
      return { ...api.state(), walked: true, duration: w.duration, length: w.length, target: w.target };
    },
    /** 今の部屋の床・天井の名前の文字の位置（'1-' 床、'1+' 天井）と、床・天井の文字の向き */
    textPos(key) { let g = null; for (const t of R(S.roomId).texts) if (t.visible && t.parent) t.traverse((o) => { if (o.name === `name ${key}`) g = g ?? o; }); if (!g) return null; const v = new THREE.Vector3(); g.getWorldPosition(v); return { pos: v.toArray(), forward: R(S.roomId).forward }; },
    async standAndLook(x, z, p) {
      stopAnim();
      const r = L.byId.get(S.roomId), q = floorSpot(r, x, z);
      S.pos = [q[0], standEye(r), q[1]];
      const d = p.map((v, i) => v - S.pos[i]);
      S.yaw = yawOf(d); S.pitch = clamp(pitchOf(d), -85 * DEG, 85 * DEG);
      return settle();
    },
    pickAt(sx, sy) { applyCamera(); return { hatch: pickHatch(sx, sy), floor: pickFloor(sx, sy), element: document.elementFromPoint(sx, sy)?.tagName ?? null }; },
    floorAt(sx, sy) { applyCamera(); const xz = pickFloor(sx, sy); return xz ? { hit: xz, target: floorSpot(L.byId.get(S.roomId), xz[0], xz[1]) } : null; },
    probeWalk(x, z, n = 40) {
      const r = L.byId.get(S.roomId);
      const w = buildWalk({ room: r, pos: S.pos, yaw: S.yaw, pitch: S.pitch, target: [x, z] });
      let bad = 0;
      for (let i = 0; i <= n; i++) if (!insideRoom(r, w.at(i / n).pos, 0.05)) bad++;
      return { bad, end: w.end.pos, ...standingInfo(r, w.end.pos), inside: insideRoom(r, w.end.pos, 0.05), duration: w.duration, length: w.length };
    },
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
      if (HB && S.seeSecs) S.seeSecs.add(to.sectionId);
      ensure(to.id);
      revealExtra = to.id;
      dressRoom(R(to.id), L, dirOf(tr.end.yaw, 0), true);
      const st = tr.at(u);
      S.pos = st.pos; S.yaw = st.yaw; S.pitch = st.pitch;
      setHover(null); tipEl.hidden = true;
      S.mode = 'transit';
      const savedAnim = S.anim;
      S.anim = { type: 'transit', h, to, tr };
      applyCamera(); cull();
      await textsReady(); applyCamera(); cull(); relight(); drawMinimap(); renderer.render(scene, camera);
      S.anim = savedAnim;
      S.mode = 'inside';
      const out = { u, pos: st.pos, yaw: st.yaw / DEG, pitch: st.pitch / DEG, phase: st.phase, in: st.room, duration: tr.duration };
      api._restore = () => { S.pos = saved.pos; S.yaw = saved.yaw; S.pitch = saved.pitch; render(); };
      return out;
    },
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
    /** 移動の道筋で、ハッチの中心（区分の境）から法線の向きに d m の所を通る時刻 u（撮影用） */
    transitU(id, d) {
      const h = hatchById(id);
      const tr = buildTransit({ from: L.byId.get(h.from), to: L.byId.get(h.to), h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      for (let i = 0; i <= 2000; i++) { const st = tr.at(i / 2000); if (st.pos.reduce((a, v, k) => a + (v - h.center[k]) * h.normal[k], 0) >= d) return i / 2000; }
      return 1;
    },
    probeTransit(id, n = 200) {
      const h = hatchById(id);
      const from = L.byId.get(h.from), to = L.byId.get(h.to);
      const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      let bad = 0, inHole = 0;
      for (let i = 0; i <= n; i++) {
        const st = tr.at(i / n);
        if (st.room === 'wall') {
          const off = h.other.map((k) => Math.abs(st.pos[k] - h.center[k]));
          if (Math.max(...off) > h.hole / 2 - 0.05) bad++; else inHole++;
        }
      }
      return { bad, inHole, outside: 0, duration: tr.duration, length: tr.length, end: standingInfo(to, tr.end.pos) };
    },
    async goto(id, { yawDeg = null, pitchDeg = null } = {}) {
      const r = L.byId.get(id) ?? L.rooms.find((x) => x.name === id);
      if (!r) throw new Error('部屋が見つかりません: ' + id);
      stopAnim();
      if (S.mode === 'outside') goInside(true);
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
    /** 1兆円の枠：立って見る位置（枠の隅を、部屋の対角から見る） */
    async lookAtUnit({ from = 'far', pitch = -8 } = {}) {
      stopAnim();
      const r = L.byId.get(S.roomId), U = R(S.roomId).unit;
      const c = [(U.clip.min[0] + U.clip.max[0]) / 2, U.clip.min[1] + 1, (U.clip.min[2] + U.clip.max[2]) / 2];
      const far = [U.corner[0] + U.dir[0] * (r.size[0]) * 0.92, U.corner[2] + U.dir[1] * (r.size[2]) * 0.92];
      const q = floorSpot(r, ...(from === 'far' ? far : [c[0] + U.dir[0] * 1.5, c[2] + U.dir[1] * 1.5]));
      S.pos = [q[0], standEye(r), q[1]];
      const d = [U.corner[0] - S.pos[0], 0, U.corner[2] - S.pos[2]];
      const mid = [(U.corner[0] + c[0]) / 2 - S.pos[0], 0, (U.corner[2] + c[2]) / 2 - S.pos[2]];
      S.yaw = yawOf(Math.hypot(mid[0], mid[2]) > 0.3 ? mid : d); S.pitch = pitch * DEG;
      return settle();
    },
    unitInfo(id = null) {
      const r = id ? L.byId.get(id) : L.byId.get(S.roomId);
      const U = unitFrameOf(r);
      let label = null;
      const Rr = R3.get(r.id);
      if (Rr) for (const g of Rr.texts) g.traverse((o) => { if (o.name === 'unit-label' && o.children[0]) label = o.children[0].text; });
      return { room: r.id, value: r.value, ratio: U.ratio, text: U.text, segments: U.segments.length, box: U.box, clip: U.clip, fits: U.fits, label, hud: hudEl.querySelector('.unit').textContent };
    },
    /** 光：今の部屋の光源の数、暗い文字の数、文字の位置の明るさ */
    lightInfo() {
      const Rr = R(S.roomId);
      const stats = applyRoomLight(Rr, S.lights);
      return { lights: S.lights.length, ...stats, adapt: wallMat.uniforms.uAdapt.value, background: '#' + scene.background.getHexString(),
        darkLabels: [...Rr.hatchObjs.values()].filter((o) => o.dark).length, labels: Rr.hatchObjs.size };
    },
    /** 性能：描画呼び出し、文字の数、作ってある部屋の数、GPU のジオメトリ・テクスチャの数、描いたフレームの数 */
    perf() {
      return { drawCalls: S.drawCalls, triangles: renderer.info.render.triangles, texts: countTexts(), roomsBuilt: R3.size, visibleRooms: S.visibleNow.size, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, frames: S.frames };
    },
    /** 画面に出ている文字（HUD、内訳の札、3D の名前と一覧）：金額と内訳の照合用 */
    async displayed() {
      const r = L.byId.get(S.roomId);
      let items = null;
      if (!itemsBtn.hidden) { openItems(); items = [...itemsEl.querySelectorAll('li')].map((li) => ({ name: li.querySelector('.n').textContent, amount: li.querySelector('.a').textContent })); closeItems(); }
      const texts3d = [];
      for (const g of R(S.roomId).texts) g.traverse((o) => { if (o.isMesh && o.text !== undefined) texts3d.push({ kind: g.userData.kind, text: o.text }); });
      return { id: r.id, name: hudEl.querySelector('.name').textContent, amount: hudEl.querySelector('.amt').textContent, itemsButton: itemsBtn.hidden ? null : itemsBtn.textContent,
        items, heading: r.items?.length ? listHeading(r, L.cfg.minOku) : null, texts3d, listOnWall: !!R(S.roomId).listFace };
    },
    outsideLabels() { render(); return outside.labelRects(camera, vp); },
    /** ハッチの漏れ光の目立ち方：床の高さのハッチの1m 手前の床で、ハッチの光あり／なしの明るさの比 */
    glowInfo() {
      const r = L.byId.get(S.roomId);
      const out = [];
      for (const h of r.hatches) {
        if (h.kind !== 'wall' || h.center[1] - r.inner.min[1] > 2) continue;
        const p = h.center.map((v, k) => v - h.normal[k] * 1.0); p[1] = r.inner.min[1] + 0.01;
        out.push(lightAtCPU(r, p, [0, 1, 0], S.lights) / lightAtCPU(r, p, [0, 1, 0], []));
      }
      return { ratios: out, min: out.length ? Math.min(...out) : null };
    },
    /**
     * 測定用：文字・1兆円の枠・壁の目盛りの線を隠す／戻す（隠した画と隠さない画の画素の差から、文字・枠・線と背景の明暗の差を測る）。
     * hide = { texts, unit, lines } の真偽。呼ぶたびに、指定しなかったものは見える状態に戻す。
     */
    async hideLayers(hide = {}) {
      for (const r of R3.values()) {
        if (r.unitMesh) r.unitMesh.visible = !hide.unit;
        for (const g of r.texts ?? []) {
          if (hide.texts) { if (g.userData.vis0 === undefined) { g.userData.vis0 = g.visible; g.visible = false; } }
          else if (g.userData.vis0 !== undefined) { g.visible = g.userData.vis0; delete g.userData.vis0; }
        }
      }
      wallMat.uniforms.uLines.value = hide.lines ? 0 : 1;
      wallMat.uniforms.uGridOn.value = hide.lines ? 0 : 1;
      render();
      return true;
    },
    async showItems(on = true) { if (on) openItems(); else closeItems(); await settle(); return !itemsEl.hidden; },
    setReduced(v) { reduced = !!v; return reduced; },
    /** 描いたフレームごとの向き・位置を記録する（start）／記録を返して止める（stop）。押し続けの検査用 */
    record(on = true) { if (on) { S.rec = []; return true; } const r = S.rec ?? []; S.rec = null; return r; },
    keyMotion: () => ({ held: [...held], yaw: kv.yaw, pitch: kv.pitch, walk: kv.walk, continuous: continuousKeys() }),
    rooms: () => L.rooms.map((r) => ({ ...roomInfo(r), hatches: r.hatches.map((h) => h.id), merged: r.merged, items: r.items })),
    layoutSummary: () => ({ edge: L.edge, totalVol: L.totalVol, statedOku: L.statedOku, m3PerOku: L.m3PerOku, rooms: L.rooms.length, hatchPairs: L.hatches.length / 2, warnings: L.warnings, source: lay.source, ms: lay.ms }),
    standEye: (id) => standEye(L.byId.get(id)),
    hatchCheck: () => ({ size: HATCH, notStandard: L.hatches.filter((h) => Math.abs(h.hole - HATCH) > 1e-9).map((h) => ({ id: h.id, hole: h.hole })), exceptions: hatchNorm.exceptions, overlaps: hatchOverlaps(L) }),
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
    probeAllWalks(per = 30, seed = 1) {
      let rnd = seed;
      const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
      let n = 0, bad = 0, worstTurn = 0, longest = { d: 0 };
      const fails = [];
      for (const r of L.rooms) {
        const st0 = initialPose(r);
        const targets = [];
        for (let i = 0; i < per; i++) targets.push([r.inner.min[0] - 6 + rand() * (r.size[0] + 12), r.inner.min[2] - 6 + rand() * (r.size[2] + 12)]);
        for (const h of r.hatches.filter((x) => x.kind === 'down')) targets.push([h.center[0], h.center[2]]);
        targets.push([r.inner.min[0], r.inner.min[2]], [r.inner.max[0], r.inner.max[2]]);
        for (const t of targets) {
          const w = buildWalk({ room: r, pos: st0.pos, yaw: st0.yaw, pitch: st0.pitch, target: t });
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
    panels() {
      return PANELS.concat(TOOLS).map((el) => { const b = el.getBoundingClientRect(); return { id: el.id, hidden: el.hidden || getComputedStyle(el).display === 'none' || getComputedStyle(el).opacity === '0', pointerEvents: getComputedStyle(el).pointerEvents, left: b.left, top: b.top, right: b.right, bottom: b.bottom }; });
    },
  });
  document.body.dataset.ready = '1';
  resolveReady(api.state());
}
