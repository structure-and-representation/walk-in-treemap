// reveal.js の検証。実行: node docs/js/camera/reveal.test.mjs
//
// 確かめること
//   1. 決定性：同じ入力なら同じ結果（順番を変えて呼んでも同じ）
//   2. 連続性：区間の境目の前後で、位置・向き・画角が跳ばない。1/240 秒刻みで、1刻みの変化が上限以下
//   3. 最後のフレーム（正射）：全部屋の四隅（床と壁の上端）を three.js r187 で投影した画面座標が、
//      fit.js の worldToScreen と 0.5px 以内で一致する（1280×720、1920×1080、390×844 ほか）
//   4. 平面化（R3）の間、床の四隅は動かない（0.01px 以内）
//   5. 正射へ切り替える直前（透視）と直後（正射）の、壁の上端のずれが 0.5px 以内（設計の目標は 0.4px）
//   6. 順路の線：'fade' は最後に消え、'keep' は残り、'hide' は出ない。暗転で線が途切れる
//
// 部屋の矩形は docs/data/budget.json から buildSceneModel（docs/js/model.js）で作る（本編と同じレイアウト）。

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  planReveal, revealState, toFrameState, REVEAL_DEFAULTS, switchFov, wrapPi, TOP_YAW,
  buildRouteRibbon, ribbonDrawCount, routeSegmentsFromRail, trimPolylineAt,
} from './reveal.js';
import { worldToScreen, fitTransform } from './fit.js';

const here = dirname(fileURLToPath(import.meta.url));
const docs = resolve(here, '../..');
const THREE = await import(pathToFileURL(resolve(docs, 'vendor/three/three.module.js')).href);
const { buildSceneModel } = await import(pathToFileURL(resolve(docs, 'js/model.js')).href);
const budget = JSON.parse(readFileSync(resolve(docs, 'data/budget.json'), 'utf8'));
const timeline = JSON.parse(readFileSync(resolve(docs, 'data/timeline.json'), 'utf8'));

let failures = 0, checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (!ok) { failures++; console.log(`  NG  ${name} ${detail}`); }
}
const fmt = (v, d = 3) => (Math.abs(v) < 1e-3 && v !== 0 ? v.toExponential(1) : v.toFixed(d));

// ---- 入力（本編と同じ）
const endVisit = timeline.visits.at(-1);
const from = timeline.reveal.from, face = endVisit.faceTarget ?? { x: 55.3, y: 55.3 };
const START = { x: from.x, y: from.y, yaw: Math.atan2(face.y - from.y, face.x - from.x) };

const SIZES = [
  { name: '1280x720', width: 1280, height: 720, required: true },
  { name: '1920x1080', width: 1920, height: 1080, required: true },
  { name: '390x844', width: 390, height: 844, required: true },
  { name: '844x390', width: 844, height: 390 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1280x720 余白0', width: 1280, height: 720, insets: 0 },
  { name: '2560x1440', width: 2560, height: 1440 },
];

// ---- three のカメラに反映（docs/js/apply.js と同じ式）
const euler = new THREE.Euler();
const persp = new THREE.PerspectiveCamera(60, 1, 0.05, 1000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500);
function cameraFor(c, vp) {
  const cam = c.kind === 'orthographic' ? ortho : persp;
  cam.position.set(...c.position);
  cam.quaternion.setFromEuler(euler.set(c.pitch, -c.yaw - Math.PI / 2, 0, 'YXZ'));
  if (c.kind === 'orthographic') Object.assign(cam, c.frustum);
  else { cam.fov = c.fov; cam.aspect = vp.width / vp.height; }
  cam.near = c.near; cam.far = c.far; cam.zoom = 1;
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  return cam;
}
const v3 = new THREE.Vector3();
function project(cam, vp, x, h, z) {
  v3.set(x, h, z).project(cam);
  return [((v3.x + 1) / 2) * vp.width, ((1 - v3.y) / 2) * vp.height, v3.z];
}

function cornerErrors(model, st, vp, wallHeightOf) {
  const cam = cameraFor(st.camera, vp);
  const f = st.fit;
  let floor = 0, top = 0, clipped = 0;
  for (const r of model.rooms) {
    const h = wallHeightOf(r);
    for (const [x, y] of [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]]) {
      const [ex, ey] = worldToScreen(x, y, f);
      const [fx, fy, fz] = project(cam, vp, x, 0, y);
      const [wx, wy, wz] = project(cam, vp, x, h, y);
      if (Math.abs(fz) > 1 || Math.abs(wz) > 1) clipped++;
      floor = Math.max(floor, Math.hypot(fx - ex, fy - ey));
      top = Math.max(top, Math.hypot(wx - ex, wy - ey));
    }
  }
  return { floor, top, clipped };
}

for (const wall2 of [2.5, 1.1]) {
  const wallHeights = { 1: 6, 2: wall2 };
  const model = buildSceneModel(budget, { wallHeights });
  const wallHeightOf = (r) => wallHeights[r.depth] ?? 6; // 区画の四隅に立つ壁の高さ（その階層の壁）
  console.log(`\n== 内訳の壁 ${wall2}m（部屋 ${model.rooms.length}、全体 ${fmt(model.bounds.width, 2)}m 四方）`);
  const plan = planReveal({ layout: model.bounds, start: START, wallHeights: model.wallHeights });

  // 1. 決定性
  {
    const vp = { width: 1280, height: 720 };
    const us = [0, 3.3, 7.77, 13.6, 16.2, 17.99, 18, 25, 31.9];
    const a = us.map((u) => JSON.stringify({ ...revealState(u, plan, vp), fit: null }));
    const b = [...us].reverse().map((u) => JSON.stringify({ ...revealState(u, plan, vp), fit: null })).reverse();
    const plan2 = planReveal({ layout: model.bounds, start: START, wallHeights: model.wallHeights });
    const c = us.map((u) => JSON.stringify({ ...revealState(u, plan2, vp), fit: null }));
    check('決定性', a.every((s, i) => s === b[i] && s === c[i]));
  }

  for (const size of SIZES) {
    const vp = { width: size.width, height: size.height, insets: size.insets };
    const P = plan.P;

    // 2. 連続性：境目の前後
    const bounds = [P.rise[0], P.rise[1], P.crane[0], P.crane[1], P.beat[0], P.beat[1], P.flatten[0]];
    let worst = { pos: 0, ang: 0, fov: 0 };
    for (const b of bounds) {
      const s0 = revealState(b - 1e-7, plan, vp).camera, s1 = revealState(b + 1e-7, plan, vp).camera;
      const pos = Math.max(...s0.position.map((v, i) => Math.abs(v - s1.position[i]) / Math.max(1, Math.abs(v))));
      const ang = Math.max(Math.abs(wrapPi(s0.yaw - s1.yaw)), Math.abs(s0.pitch - s1.pitch));
      worst = { pos: Math.max(worst.pos, pos), ang: Math.max(worst.ang, ang), fov: Math.max(worst.fov, Math.abs(s0.fov - s1.fov)) };
    }
    check(`${size.name} 境目で位置が跳ばない`, worst.pos < 1e-5, fmt(worst.pos));
    check(`${size.name} 境目で向きが跳ばない`, worst.ang < 1e-5, fmt(worst.ang));
    check(`${size.name} 境目で画角が跳ばない`, worst.fov < 1e-4, fmt(worst.fov));

    // 2'. 1/240 秒刻みの変化（正射への切り替えの瞬間は 5 で見る）
    const dt = 1 / 240;
    let prev = revealState(0, plan, vp).camera;
    let maxStep = { xz: 0, logy: 0, yaw: 0, pitch: 0, fov: 0 }, orthoMoved = 0;
    for (let u = dt; u <= P.duration + 1e-9; u += dt) {
      const c = revealState(u, plan, vp).camera;
      if (c.kind === prev.kind && c.kind === 'perspective') {
        maxStep.xz = Math.max(maxStep.xz, Math.hypot(c.position[0] - prev.position[0], c.position[2] - prev.position[2]));
        maxStep.logy = Math.max(maxStep.logy, Math.abs(Math.log(c.position[1] / prev.position[1])));
        maxStep.yaw = Math.max(maxStep.yaw, Math.abs(wrapPi(c.yaw - prev.yaw)));
        maxStep.pitch = Math.max(maxStep.pitch, Math.abs(c.pitch - prev.pitch));
        maxStep.fov = Math.max(maxStep.fov, Math.abs(c.fov - prev.fov));
      } else if (c.kind === prev.kind && JSON.stringify(c) !== JSON.stringify(prev)) orthoMoved++;
      prev = c;
    }
    check(`${size.name} 正射の間はカメラが動かない`, orthoMoved === 0, String(orthoMoved));
    // 上限：xz 0.05m、高さ 2%（平面化の途中が最大。床は動かず、壁の倒れだけが変わる）、角度 0.25°、画角 0.25°（1/240 秒あたり。60fps の1フレームではこの4倍）
    check(`${size.name} 1刻みの変化が小さい`, maxStep.xz < 0.05 && maxStep.logy < 0.02 && maxStep.yaw < 0.0044 && maxStep.pitch < 0.0044 && maxStep.fov < 0.25,
      JSON.stringify(maxStep));

    // 3. 最後のフレーム
    const fin = revealState(P.flatten[1], plan, vp);
    const last = revealState(P.duration, plan, vp);
    check(`${size.name} 切替の時刻で正射`, fin.camera.kind === 'orthographic' && last.camera.kind === 'orthographic');
    const eFin = cornerErrors(model, last, vp, wallHeightOf);
    check(`${size.name} 最後のフレーム：床の四隅 ≤ 0.01px`, eFin.floor <= 0.01, fmt(eFin.floor));
    check(`${size.name} 最後のフレーム：壁の上端の四隅 ≤ 0.01px`, eFin.top <= 0.01, fmt(eFin.top));
    check(`${size.name} 最後のフレーム：全部が near/far の内側`, eFin.clipped === 0, String(eFin.clipped));

    // 4. 平面化の間、床は動かない（0.25 秒刻み）
    let floorR3 = 0, clipR3 = 0;
    for (let u = P.flatten[0]; u < P.flatten[1]; u += 0.25) {
      const e = cornerErrors(model, revealState(u, plan, vp), vp, wallHeightOf);
      floorR3 = Math.max(floorR3, e.floor); clipR3 += e.clipped;
    }
    check(`${size.name} 平面化の間、床の四隅 ≤ 0.01px`, floorR3 <= 0.01, fmt(floorR3));
    check(`${size.name} 平面化の間、全部が near/far の内側`, clipR3 === 0, String(clipR3));

    // 5. 正射へ切り替える前後（直前の透視と、正射の位置の差）
    const pre = revealState(P.flatten[1] - 1e-6, plan, vp);
    const pre60 = revealState(P.flatten[1] - 1 / 60, plan, vp);
    const ePre = cornerErrors(model, pre, vp, wallHeightOf);
    const ePre60 = cornerErrors(model, pre60, vp, wallHeightOf);
    check(`${size.name} 切替の直前は透視`, pre.camera.kind === 'perspective');
    check(`${size.name} 切替の跳び（壁の上端）≤ 0.5px`, ePre.top <= 0.5, fmt(ePre.top));
    check(`${size.name} 切替の跳び ≤ 目標 ${P.switchJumpPx}px（+1e-6）`, ePre.top <= P.switchJumpPx + 1e-6, fmt(ePre.top));
    check(`${size.name} 切替の1フレーム前も ≤ 0.5px`, ePre60.top <= 0.5, fmt(ePre60.top));
    console.log(`ok   ${size.name}: 切替の画角 ${fmt(pre.switch.fovDeg)}°・高さ ${Math.round(pre.switch.height)}m、跳び ${fmt(ePre.top)}px`
      + `（1フレーム前 ${fmt(ePre60.top)}px）、最後のフレーム 床 ${fmt(eFin.floor)}px・壁 ${fmt(eFin.top)}px、R3 の床 ${fmt(floorR3)}px`
      + `、1刻み xz ${fmt(maxStep.xz)}m・log y ${fmt(maxStep.logy, 4)}・fov ${fmt(maxStep.fov)}°`);
    if (size.required && size.name === '1920x1080') {
      // 対策の確認：固定の 1° のままだと 1080p で 0.5px を超える
      const fixed = planReveal({ layout: model.bounds, start: START, wallHeights: model.wallHeights, params: { switchJumpPx: 1e9 } });
      const eFixed = cornerErrors(model, revealState(P.flatten[1] - 1e-6, fixed, vp), vp, wallHeightOf);
      console.log(`     参考：画角を固定の 1° にした場合の跳び ${fmt(eFixed.top)}px（対策なし）`);
    }

    // 最後の画のカメラは、真上・北が上
    check(`${size.name} 最後は真上・北が上`, Math.abs(wrapPi(last.camera.yaw - TOP_YAW)) < 1e-12 && Math.abs(last.camera.pitch + Math.PI / 2) < 1e-12);
  }
}

// 6. 順路の線
{
  const layout = { width: 110.59, height: 110.59 };
  const segs = [[[0, 0], [10, 0]], [[20, 0], [20, 10], [30, 10]]];
  const vp = { width: 1280, height: 720 };
  const mk = (routeMode) => planReveal({ layout, start: START, route: { segments: segs }, routeMode });
  const at = (plan, u) => revealState(u, plan, vp).route;
  const P = REVEAL_DEFAULTS;
  const fade = mk('fade'), keep = mk('keep'), hide = mk('hide');
  check('線：描く前は見えない', at(fade, P.routeDraw[0] - 0.01).opacity === 0);
  check('線：描き終わると全部', at(fade, P.routeDraw[1]).draw === 1 && at(fade, P.routeDraw[1]).opacity === 1);
  check("線：'fade' は最後の画で消える", at(fade, P.duration).opacity === 0);
  check("線：'keep' は最後の画に残る", at(keep, P.duration).opacity === 1 && at(keep, P.duration).draw === 1);
  check("線：'hide' は出ない", [0, 10, 13, 20, 32].every((u) => at(hide, u).opacity === 0 && at(hide, u).draw === 0));
  check('線：既定は fade', planReveal({ layout, start: START, route: { segments: segs } }).routeMode === 'fade');
  const rib = buildRouteRibbon(segs, { step: 0.5 });
  check('帯：長さ', Math.abs(rib.total - 30) < 1e-9, String(rib.total));
  // 途切れ：10m 地点（1本目の終わり）と 20m 地点（2本目の始まり）を結ぶ四角形がない
  let bridged = false;
  for (let i = 0; i < rib.quads; i++) {
    const xs = []; for (let k = 0; k < 6; k++) xs.push(rib.positions[i * 18 + k * 3]);
    if (Math.min(...xs) < 10.5 && Math.max(...xs) > 19.5) bridged = true;
  }
  check('帯：暗転の区切りで線が途切れる', !bridged);
  let mono = true, prevN = -1;
  for (let d = 0; d <= 1.0001; d += 0.01) { const n = ribbonDrawCount(rib, d); if (n < prevN || n % 6) mono = false; prevN = n; }
  check('帯：描く頂点数が単調に増える', mono && ribbonDrawCount(rib, 0) === 0 && ribbonDrawCount(rib, 1) === rib.quads * 6);
  // レールの標本化：暗転で区切る
  const fakeRail = { duration: 10, at: (t) => (t < 4 ? { x: t, y: 0, phase: 'move', fade: 0 } : t < 5 ? { x: 4, y: 0, phase: 'dip', fade: 1 } : { x: 50 + (t - 5), y: 5, phase: 'move', fade: 0 }) };
  const rs = routeSegmentsFromRail(fakeRail, { dt: 0.05 });
  check('レールの標本化：暗転で2本に分かれる', rs.length === 2 && rs[0].at(-1)[0] < 4.1 && rs[1][0][0] >= 50, JSON.stringify(rs.map((s) => [s[0], s.at(-1)])));
  const tr = trimPolylineAt([[0, 0], [10, 0], [10, 10]], { x: 10.3, y: 4 });
  check('折れ線を目標の点で切る', tr.length === 3 && Math.abs(tr[2][1] - 4) < 1e-9, JSON.stringify(tr));
}

// 7. toFrameState と動きを減らす設定
{
  const layout = { width: 110.59, height: 110.59 };
  const vp = { width: 1280, height: 720 };
  const plan = planReveal({ layout, start: START });
  const fs = toFrameState(revealState(30, plan, vp), 231.7);
  check('toFrameState：形', fs.camera.kind === 'orthographic' && fs.walls.heightScale[1] === 1 && fs.walls.heightScale[2] === 1 && fs.people.opacity === 0 && fs.grid.opacity === 0 && fs.reveal.overlay.progress === 1);
  const red = planReveal({ layout, start: START, reducedMotion: true });
  const mids = [0, 2.6, 2.9, 3.2, 3.5, 4, 10, 32].map((u) => revealState(u, red, vp));
  check('動きを減らす設定：浮上せず、暗転を経て最後の画', mids[0].camera.position[1] === 1.6 && mids[2].fade > 0.5 && mids[5].fade < 1e-9 && mids[4].camera.kind === 'orthographic'
    && mids.every((s) => s.camera.kind === 'orthographic' || s.camera.position[1] === 1.6), JSON.stringify(mids.map((s) => [s.phase, s.fade.toFixed(2)])));
  check('動きを減らす設定：ラベルも最後には出る', mids.at(-1).overlay.progress === 1 && mids.at(-1).title.opacity === 1);
  // 縦長でも全体の中心の真上
  const f = fitTransform(layout, { width: 390, height: 844 });
  const st = revealState(32, plan, { width: 390, height: 844 });
  check('縦長：最後のカメラは fit の camX・camZ', st.camera.position[0] === f.camX && st.camera.position[2] === f.camZ);
  check('switchFov：上限 1°', switchFov(f, 6).fovDeg <= 1 + 1e-12);
}

console.log(`\n${checks - failures}/${checks} 件 OK`);
if (failures) { console.log(`${failures} 件 NG`); process.exit(1); }
