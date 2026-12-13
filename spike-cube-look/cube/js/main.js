// 試作：箱の部屋が上下左右前後に積み重なった3Dツリーマップの中を、ハッチを選んで渡り歩く。
// URL：?still=1（撮影用。描画ループを止め、__cube の関数で1フレームずつ描く）、?min=500（まとめる下限、億円）、?room=ID（最初の部屋）
import * as THREE from 'three';
import { buildRooms, insideRoom, formatDims, eyeHeight } from './layout3d.js';
import { roomColors, buildRooms3D, dressRoom, makeWallMaterial, makePerson, shade, MAX_HATCH_LIGHTS, lightAtCPU } from './room.js';
import { buildTransit, homeOf, dirOf, yawOf, pitchOf, mixAngle, restPitch } from './motion.js';
import { buildOutside } from './outside.js';
import { loadFont, textsReady, reportMissing } from './text3d.js';
import { formatYen } from '../../js/format.js';
import { sectionColor } from '../../js/palette.js';

THREE.ColorManagement.enabled = false; // 色は palette.js の16進のまま画面に出す（照明なし）

const params = new URLSearchParams(location.search);
const still = params.get('still') === '1';
const minOku = params.has('min') ? Number(params.get('min')) : undefined;
const START = params.get('room') || '予備費';
const LOOKS = { '0': 0, A: 1, B: 2, AB: 3 };
let look = LOOKS[params.get('look') ?? '0'] ?? 0;
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const $ = (s) => document.querySelector(s);
const stageEl = $('#stage'), hudEl = $('#hud'), tipEl = $('#tip'), toastEl = $('#toast'), outBtn = $('#out'), legendEl = $('#legend'), statusEl = $('#status');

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
  const person = makePerson();
  interior.add(person);
  const outside = buildOutside(L, colors);

  // ---------------------------------------------------------------- 光の案（spike）
  function applyLook(roomId) {
    const u = wallMat.uniforms;
    u.uLook.value = look;
    const room = L.byId.get(roomId);
    u.uCurMin.value.set(...room.inner.min); u.uCurMax.value.set(...room.inner.max);
    const hs = room.hatches.slice(0, MAX_HATCH_LIGHTS);
    u.uHatchCount.value = hs.length;
    const lights = [];
    hs.forEach((h, i) => {
      const p = h.center.slice();
      p[h.axisIndex] = h.planeFrom - h.normal[h.axisIndex] * 0.25; // 穴の少し内側
      u.uHatchPos.value[i].set(p[0], p[1], p[2], Math.max(1.4, h.hole * 1.9));
      const c = new THREE.Color(shade(colors[h.to], 0.12, 0.04));
      u.uHatchCol.value[i].set(c.r, c.g, c.b);
      u.uHatchN.value[i].set(...h.normal);
      lights.push({ p, r: Math.max(1.4, h.hole * 1.9), c });
    });
    scene.background.set(look ? 0x0d1016 : 0x1d2230);
    // 文字：置いた位置の明るさが暗いところでは、明るい文字・暗い縁取りに替える
    const R0 = R3.get(roomId);
    for (const g of R0.texts ?? []) {
      g.traverse((o) => {
        if (!o.isMesh || o.text === undefined) return;
        o.userData.c0 ??= { color: o.color, outlineColor: o.outlineColor, outlineOpacity: o.outlineOpacity };
        const wp = new THREE.Vector3(); o.getWorldPosition(wp);
        const n = new THREE.Vector3(0, 0, 1).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion()));
        const E = lightAtCPU(look, room, wp.toArray(), n.toArray(), lights);
        if (look && E < 0.6) { o.color = 0xf3f1ea; o.outlineColor = 0x0b0d12; o.outlineOpacity = 0.55; }
        else { o.color = o.userData.c0.color; o.outlineColor = o.userData.c0.outlineColor; o.outlineOpacity = o.userData.c0.outlineOpacity; }
      });
    }
    // ハッチの縁（A では位置の明るさを掛ける）
    for (const obj of R0.hatchObjs.values()) {
      obj.frames.forEach((fr, i) => {
        fr.material.color.copy(obj.baseColors[i]);
        if (look === 1 || look === 3) fr.material.color.multiplyScalar(Math.min(1.15, lightAtCPU(look, room, obj.worldCenter, obj.face.n) + 0.15));
      });
    }
  }
  scene.add(outside.group);

  // ---------------------------------------------------------------- 状態
  const start = L.byId.get(START) ?? L.rooms.find((r) => r.name === START) ?? L.byId.get('予備費') ?? L.rooms[0];
  const S = {
    mode: 'inside', roomId: start.id, pos: [0, 0, 0], yaw: 0, pitch: 0,
    visited: new Set(), trail: [], moves: 0, hover: null, selected: null, anim: null,
    orbit: { theta: 0, phi: 0.42, dist: L.edge * 1.75 }, saved: null,
  };
  const neighborsOf = (id) => [...new Set(L.byId.get(id).hatches.map((h) => h.to))];
  const R = (id) => R3.get(id);
  const hatchById = (id) => L.hatches.find((h) => h.id === id);

  function initialPose(room) {
    // いちばん「行き先の多い」壁を向き、反対側の壁へ少し下がって立つ
    const walls = [[0, -1], [0, 1], [2, -1], [2, 1]];
    let best = null;
    for (const [k, s] of walls) {
      const hs = room.hatches.filter((h) => h.axisIndex === k && h.normal[k] === s);
      const sc = hs.reduce((a, h) => a + Math.log10(L.byId.get(h.to).value), 0) + hs.length * 0.1;
      if (!best || sc > best.sc) best = { sc, k, s };
    }
    const d = [0, 0, 0]; d[best.k] = best.s;
    const home = homeOf(room);
    const depth = room.inner.max[best.k] - room.inner.min[best.k];
    const p = home.pos.slice();
    p[best.k] = clamp(room.center[best.k] - best.s * depth * 0.22, room.inner.min[best.k] + 0.5, room.inner.max[best.k] - 0.5);
    return { pos: p, yaw: yawOf(d), pitch: restPitch(room, p, yawOf(d)) };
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

  /** 人影：カメラの前方の床、少し横（視野の中心を外す）。床のハッチを避け、近すぎる所には立たせない */
  function placePerson(room) {
    person.visible = false; return; // spike：作者の判断で人影は置かない
    const y0 = room.inner.min[1];
    const eyeRel = S.pos[1] - y0;
    const f = [-Math.sin(S.yaw), -Math.cos(S.yaw)];
    const floorHatches = room.hatches.filter((h) => h.kind === 'down');
    const m = 0.45;
    const dWant = Math.max(2.4, eyeRel * 1.7 + 0.8);
    // 狭い部屋（前に 3.5m もない）では、目の前をふさがないよう斜め横（約35°）に立たせる
    const reach = Math.max(...[0, 2].flatMap((k) => [S.pos[k] - room.inner.min[k], room.inner.max[k] - S.pos[k]]));
    const angWant = reach < 3.5 ? 0.8 : 0.3;
    let best = null;
    const n = 14;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const x = room.inner.min[0] + m + (room.inner.max[0] - room.inner.min[0] - 2 * m) * (i / n);
      const z = room.inner.min[2] + m + (room.inner.max[2] - room.inner.min[2] - 2 * m) * (j / n);
      if (!floorHatches.every((h) => Math.abs(x - h.center[0]) > h.hole / 2 + 0.3 || Math.abs(z - h.center[2]) > h.hole / 2 + 0.3)) continue;
      const dx = x - S.pos[0], dz = z - S.pos[2];
      const d = Math.hypot(dx, dz);
      if (d < 0.5) continue;
      const cos = (dx * f[0] + dz * f[1]) / d;
      const ang = Math.acos(clamp(cos, -1, 1));
      // 前方 10〜30° に、距離 dWant くらい。近すぎる（1.8m 未満）と大きく罰
      const sc = Math.abs(Math.log(d / dWant)) * 2 + Math.abs(ang - angWant) * 1.5 + (ang > 0.85 ? 5 : 0) + (d < 1.8 ? 8 : 0);
      if (!best || sc < best.sc) best = { sc, x, z };
    }
    if (!best) { person.visible = false; return; }
    person.position.set(best.x, y0, best.z);
    person.rotation.y = Math.atan2(S.pos[0] - best.x, S.pos[2] - best.z); // こちらを向く
    person.visible = true;
  }

  function arrive(room, viaHatch) {
    S.roomId = room.id;
    if (!S.visited.has(room.id)) S.visited.add(room.id);
    if (viaHatch) S.trail.push(viaHatch.center.slice());
    S.trail.push(S.pos.slice());
    dressRoom(R(room.id), L, dirOf(S.yaw, 0)); // 今の向きに合わせて（向きが変われば作り直す）
    setVisibleRooms(visibleAround(room.id));
    placePerson(room);
    applyLook(room.id);
    S.selected = null;
    setHover(null);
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
  function render() {
    applyCamera();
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
    if (obj.label) {
      obj.label.color = on ? 0x000000 : (obj.h.sameSection ? 0x1b2430 : 0x14181f);
      obj.label.outlineColor = on ? 0xffe27a : 0xffffff;
      obj.label.outlineOpacity = on ? 1 : 0.9;
      obj.label.fontSize = obj.label.userData.fs0 ?? (obj.label.userData.fs0 = obj.label.fontSize);
      if (on) obj.label.fontSize = obj.label.userData.fs0 * 1.15;
    }
  }
  function setHover(id) {
    if (S.hover === id) return;
    if (S.hover && S.hover !== S.selected) highlight(S.hover, false);
    S.hover = id;
    if (id) { highlight(id, true); fillTip(hatchById(id)); }
    else if (S.selected) fillTip(hatchById(S.selected));
    else tipEl.hidden = true;
    stageEl.classList.toggle('is-over-hatch', !!id);
  }
  function select(id, { turn = true } = {}) {
    if (S.selected && S.selected !== id) highlight(S.selected, false);
    S.selected = id;
    S.selectedByKey = !!id;
    if (!id) { tipEl.hidden = !S.hover; return; }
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
    person.visible = false;
    if (S.selected) highlight(S.selected, false);
    if (S.hover) highlight(S.hover, false);
    S.selected = null; S.hover = null; tipEl.hidden = true;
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

  // ---------------------------------------------------------------- 外へ出る／中へ戻る
  function goOutside(instant = false) {
    if (S.mode !== 'inside') return;
    setHover(null); select(null);
    hideToast();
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
        } else if (S.mode === 'outside') {
          S.orbit.theta -= dx * 0.006; S.orbit.phi = clamp(S.orbit.phi + dy * 0.006, -1.45, 1.45);
          const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
        }
        if (still) render();
        return;
      }
    }
    if (S.mode === 'inside') { S.selectedByKey = false; setHover(pickHatch(e.clientX, e.clientY)); positionTip(); }
    else if (S.mode === 'outside') showBoxTip(pickBox(e.clientX, e.clientY), e.clientX, e.clientY);
  });
  const endDrag = (e) => {
    if (!drag) return;
    const wasDrag = drag.moved;
    drag = null;
    stageEl.classList.remove('is-dragging');
    if (!wasDrag && S.mode === 'inside') {
      const id = pickHatch(e.clientX, e.clientY);
      if (id) startMove(id);
    }
  };
  stageEl.addEventListener('pointerup', endDrag);
  stageEl.addEventListener('pointercancel', () => { drag = null; stageEl.classList.remove('is-dragging'); });
  stageEl.addEventListener('pointerleave', () => { if (!drag && S.mode === 'inside') setHover(null); });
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
  if (start.name === '予備費') showToast('この部屋が1兆円。一辺およそ10メートル（1,000㎥）です。ハッチを選んで、隣の部屋へ。', 9000);
  if (!still) requestAnimationFrame(tick);

  // ---------------------------------------------------------------- テスト用の入口
  const roomInfo = (r) => ({ id: r.id, name: r.name, value: r.value, section: r.sectionName, size: r.size, volume: r.volume, inner: r.inner, box: r.box });
  Object.assign(api, {
    L, S, camera, renderer, scene,
    async render() { await textsReady(); render(); return api.state(); },
    state() {
      const r = L.byId.get(S.roomId);
      return {
        mode: S.mode, roomId: S.roomId, room: roomInfo(r), pos: S.pos.slice(), yaw: S.yaw / DEG, pitch: S.pitch / DEG,
        inside: insideRoom(r, S.pos, 0.05), clearance: Math.min(...[0, 1, 2].flatMap((k) => [S.pos[k] - r.inner.min[k], r.inner.max[k] - S.pos[k]])),
        visited: S.visited.size, rooms: L.rooms.length, moves: S.moves, hover: S.hover, selected: S.selected,
        tip: tipEl.hidden ? null : tipEl.innerText, toast: toastEl.hidden ? null : toastEl.textContent, hud: hudEl.innerText,
        person: person.position.toArray(), fov: camera.fov, drawCalls: renderer.info.render.calls,
      };
    },
    hatches() {
      render();
      return [...R(S.roomId).hatchObjs.values()].map((o) => {
        const to = L.byId.get(o.h.to);
        return { id: o.h.id, to: to.id, toName: to.name, toValue: to.value, kind: o.h.kind, sameSection: o.h.sameSection, hole: o.h.hole, outer: o.h.outer,
          center: o.worldCenter, screen: screenOf(o.worldCenter), labelForced: o.labelForced, label: o.label?.text };
      });
    },
    async look(yawDeg, pitchDeg) { S.anim = null; S.yaw = yawDeg * DEG; S.pitch = pitchDeg * DEG; await textsReady(); render(); return api.state(); },
    async lookAtHatch(id, { pitchOffset = 0, yawOffset = 0, back = 0 } = {}) {
      const obj = R(S.roomId).hatchObjs.get(id);
      const d = obj.worldCenter.map((v, i) => v - S.pos[i]);
      S.yaw = (Math.hypot(d[0], d[2]) < 0.3 ? S.yaw : yawOf(d)) + yawOffset * DEG;
      S.pitch = clamp(pitchOf(d) + pitchOffset * DEG, -88 * DEG, 88 * DEG);
      if (back) { const dir = dirOf(S.yaw, S.pitch); S.pos = S.pos.map((v, i) => v - dir[i] * back); }
      await textsReady(); render(); return api.state();
    },
    async hover(id, at = null) {
      S.selectedByKey = !at;
      if (at) pointer = at;
      setHover(id); await textsReady(); render(); positionTip(); return api.state();
    },
    async select(id) { select(id); await textsReady(); render(); positionTip(); return api.state(); },
    async key(k, shift = false) { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true })); await textsReady(); render(); return api.state(); },
    /** ハッチへの移動を即座に完了（instant）。instant でなければ実際の時間で動かし、着いたら解決 */
    async move(id, { instant = true } = {}) {
      const tr = startMove(id);
      if (!tr) throw new Error(`今の部屋（${S.roomId}）のハッチではありません: ${id}`);
      if (instant) finishMove();
      else await new Promise((res) => { const w = () => (S.mode === 'inside' ? res() : setTimeout(w, 50)); w(); });
      await textsReady(); render();
      return { ...api.state(), duration: tr.duration, length: tr.length };
    },
    /** 移動の途中（u = 0..1）の画。部屋は変えない */
    async transitAt(id, u) {
      const h = hatchById(id);
      const from = L.byId.get(h.from), to = L.byId.get(h.to);
      const saved = { pos: S.pos.slice(), yaw: S.yaw, pitch: S.pitch };
      const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      dressRoom(R(to.id), L, dirOf(tr.end.yaw, 0));
      setVisibleRooms(visibleAround(from.id, to.id));
      const st = tr.at(u);
      S.pos = st.pos; S.yaw = st.yaw; S.pitch = st.pitch;
      person.visible = false;
      setHover(null); tipEl.hidden = true;
      await textsReady(); render();
      const out = { u, pos: st.pos, yaw: st.yaw / DEG, pitch: st.pitch / DEG, phase: st.phase, in: st.room, duration: tr.duration };
      api._restore = () => { S.pos = saved.pos; S.yaw = saved.yaw; S.pitch = saved.pitch; setVisibleRooms(visibleAround(from.id)); placePerson(from); render(); };
      return out;
    },
    /** 移動の時間と、壁の中にいる u の範囲（撮影用） */
    transitInfo(id) {
      const h = hatchById(id);
      const tr = buildTransit({ from: L.byId.get(h.from), to: L.byId.get(h.to), h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      const us = [];
      const off = [];
      for (let i = 0; i <= 400; i++) {
        const st = tr.at(i / 400);
        if (st.room === 'wall') us.push(i / 400);
        off.push(st.pos.reduce((a, v, k) => a + (v - h.center[k]) * h.normal[k], 0)); // 壁の中心面からの距離（行き先側が正）
      }
      // 壁の中心面から d m の位置の u（最初に越えるところ）
      const uAt = (d) => { const i = off.findIndex((o) => o >= d); return i < 0 ? 1 : i / 400; };
      return { duration: tr.duration, length: tr.length, wallU: us.length ? [us[0], us[us.length - 1]] : null,
        uBefore: uAt(-2.0), uWall: uAt(-0.9), uAfter: uAt(1.2) };
    },
    /** 移動の道筋を細かく調べる（描かない）：壁の外に出ていないか */
    probeTransit(id, n = 200) {
      const h = hatchById(id);
      const from = L.byId.get(h.from), to = L.byId.get(h.to);
      const tr = buildTransit({ from, to, h, pos: S.pos, yaw: S.yaw, pitch: S.pitch, wall: L.cfg.wall });
      let bad = 0, inHole = 0;
      for (let i = 0; i <= n; i++) {
        const st = tr.at(i / n);
        if (st.room === 'wall') {
          // 壁の中：穴の範囲（hole/2 − 0.05 以内）にいること
          const off = h.other.map((k) => Math.abs(st.pos[k] - h.center[k]));
          if (Math.max(...off) > h.hole / 2 - 0.05) bad++; else inHole++;
        }
      }
      return { bad, inHole, duration: tr.duration, length: tr.length };
    },
    async goto(id, { yawDeg = null, pitchDeg = null } = {}) {
      const r = L.byId.get(id) ?? L.rooms.find((x) => x.name === id);
      if (!r) throw new Error('部屋が見つかりません: ' + id);
      const p = initialPose(r);
      S.pos = p.pos; S.yaw = yawDeg == null ? p.yaw : yawDeg * DEG; S.pitch = pitchDeg == null ? p.pitch : pitchDeg * DEG;
      arrive(r, null);
      if (r.name !== '予備費') hideToast();
      await textsReady(); render(); return api.state();
    },
    async exit() { goOutside(true); updateLegend(); await textsReady(); render(); return api.state(); },
    async enter() { goInside(true); await textsReady(); render(); return api.state(); },
    async orbit(thetaDeg, phiDeg, distMul = null) {
      S.orbit.theta = thetaDeg * DEG; S.orbit.phi = phiDeg * DEG; if (distMul) S.orbit.dist = L.edge * distMul;
      const o = orbitPose(); camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
      await textsReady(); render(); return api.state();
    },
    /** 一覧（まとめた費目）のある壁を向く */
    async lookAtList() {
      const lf = R(S.roomId).listFace;
      if (!lf) return null;
      S.yaw = yawOf(lf.n.map((v) => -v)); S.pitch = 0;
      // 撮影用：一覧の壁から奥行きの75%離れた所に立つ
      const r = L.byId.get(S.roomId), k = lf.n[0] ? 0 : 2, wallAt = lf.n[k] > 0 ? r.inner.min[k] : r.inner.max[k];
      S.pos[k] = wallAt + lf.n[k] * (r.inner.max[k] - r.inner.min[k]) * 0.75;
      await textsReady(); render(); return api.state();
    },
    rooms: () => L.rooms.map((r) => ({ ...roomInfo(r), hatches: r.hatches.map((h) => h.id), merged: r.merged, items: r.items })),
    layoutSummary: () => ({ edge: L.edge, totalVol: L.totalVol, statedOku: L.statedOku, m3PerOku: L.m3PerOku, rooms: L.rooms.length, hatchPairs: L.hatches.length / 2, warnings: L.warnings }),
    eyeHeight: (id) => eyeHeight(L.byId.get(id)),
    async setLook(name) { look = LOOKS[name] ?? 0; await textsReady(); applyLook(S.roomId); render(); return look; },
    async setEye(yRel, pitchDeg = null) {
      const r = L.byId.get(S.roomId); S.pos[1] = r.inner.min[1] + yRel; if (pitchDeg != null) S.pitch = pitchDeg * DEG;
      placePerson(r); await textsReady(); applyLook(S.roomId); render(); return api.state();
    },
    async applyLookNow() { await textsReady(); applyLook(S.roomId); render(); },
  });
  document.body.dataset.ready = '1';
  resolveReady(api.state());
}
