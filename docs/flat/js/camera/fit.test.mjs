// fit.js の検証。実行: node docs/js/camera/fit.test.mjs
//
// 確かめること（各画面寸法について）
//   1. 全部屋の四隅が画面内（余白の内側）に収まる
//   2. 縦横の比が保たれる（x と y の縮尺が同じ。全体が利用可能な矩形の中心に来て、どちらかの辺で接する）
//   3. 正射カメラの設定値で投影した座標と、fitTransform の結果が 0.5px 以内で一致する
//      投影の式は、このファイルに自分で書いた（ビュー行列・正射行列・透視行列・NDC→画面）。three.js は使わない
//   4. 同じ縮尺になる高さの透視カメラでも、床の四隅が一致する（画角 60°、20°、1°）。1° では壁の上端も 0.5px 以内
//   5. 3D 側の three.js（r187、docs/vendor）でも同じ座標になる（読み込めた場合のみ。照合用の追加検査）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  fitTransform, worldToScreen, screenToWorld, rectToScreen, orthoCameraParams, heightForFov, DEFAULT_INSETS,
} from './fit.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const layout = JSON.parse(readFileSync(resolve(root, 'spike/out/recommended.json'), 'utf8'));

let failures = 0, checks = 0;
const notes = [];
function check(name, ok, detail = '') {
  checks++;
  if (!ok) { failures++; console.log(`  NG  ${name} ${detail}`); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ---- 投影の式（自前） -------------------------------------------------------
// 列ベクトル・行優先の 4x4。three.js や OpenGL と同じ約束（右手系、NDC は -1..1）。
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const mul = (A, B) => A.map((_, i) => B[0].map((__, j) => A[i].reduce((s, _v, k) => s + A[i][k] * B[k][j], 0)));
const apply = (M, p) => {
  const v = [p[0], p[1], p[2], 1];
  const o = M.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2] + r[3] * v[3]);
  return [o[0] / o[3], o[1] / o[3], o[2] / o[3]];
};
// カメラ位置 eye から target を向き、画面の上が up
function viewMatrix(eye, target, up) {
  const fwd = norm(sub(target, eye));
  const right = norm(cross(fwd, up));
  const upv = cross(right, fwd);
  return [
    [right[0], right[1], right[2], -dot(right, eye)],
    [upv[0], upv[1], upv[2], -dot(upv, eye)],
    [-fwd[0], -fwd[1], -fwd[2], dot(fwd, eye)],
    [0, 0, 0, 1],
  ];
}
function orthoMatrix(l, r, t, b, n, f) {
  return [
    [2 / (r - l), 0, 0, -(r + l) / (r - l)],
    [0, 2 / (t - b), 0, -(t + b) / (t - b)],
    [0, 0, -2 / (f - n), -(f + n) / (f - n)],
    [0, 0, 0, 1],
  ];
}
function perspMatrix(fovDeg, aspect, n, f) {
  const t = n * Math.tan((fovDeg * Math.PI) / 360), r = t * aspect;
  return [
    [n / r, 0, 0, 0],
    [0, n / t, 0, 0],
    [0, 0, -(f + n) / (f - n), -(2 * f * n) / (f - n)],
    [0, 0, -1, 0],
  ];
}
const toScreen = (ndc, vw, vh) => [((ndc[0] + 1) / 2) * vw, ((1 - ndc[1]) / 2) * vh];

// 部屋の四隅（レイアウトの x, y）。3D では (x, 高さ, y) の位置になる
const corners = (r) => [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];

// ---- 検査する画面寸法 -------------------------------------------------------
const required = [
  { name: '横長 1280x720', width: 1280, height: 720 },
  { name: '縦長 390x844', width: 390, height: 844 },
];
const extra = [
  { name: '横長 1920x1080', width: 1920, height: 1080 },
  { name: '横長 844x390（スマホ横）', width: 844, height: 390 },
  { name: '縦長 768x1024（タブレット）', width: 768, height: 1024 },
  { name: '縦長 390x844 余白あり（セーフエリア 34px 追加）', width: 390, height: 844, insets: { top: 24 + 47, right: 16, bottom: 72 + 34, left: 16 } },
  { name: '余白ゼロ 1280x720', width: 1280, height: 720, insets: 0 },
];

for (const vp of [...required, ...extra]) {
  const before = failures;
  const f = fitTransform(layout, vp);
  const vw = vp.width, vh = vp.height, m = f.insets, eps = 1e-9;

  // 1. 全部屋の四隅が画面内（余白の内側）
  for (const r of layout.rooms) {
    for (const [x, y] of corners(r)) {
      const [px, py] = worldToScreen(x, y, f);
      const inside = px >= m.left - eps && px <= vw - m.right + eps && py >= m.top - eps && py <= vh - m.bottom + eps;
      check(`[${vp.name}] 四隅が余白の内側 ${r.id}`, inside, `(${px.toFixed(2)}, ${py.toFixed(2)})`);
    }
  }
  // 全体の四隅（0,0）（W,H）も
  for (const [x, y] of [[0, 0], [layout.width, 0], [layout.width, layout.height], [0, layout.height]]) {
    const [px, py] = worldToScreen(x, y, f);
    check(`[${vp.name}] 全体の四隅が画面内`, px >= 0 && px <= vw && py >= 0 && py <= vh);
  }

  // 2. 縦横の比が保たれる
  const [x00, y00] = worldToScreen(0, 0, f), [x11, y11] = worldToScreen(layout.width, layout.height, f);
  check(`[${vp.name}] 全体の縦横比`, near((x11 - x00) / (y11 - y00), layout.width / layout.height, 1e-9));
  check(`[${vp.name}] x と y の縮尺が同じ`, near((x11 - x00) / layout.width, (y11 - y00) / layout.height, 1e-9));
  for (const r of layout.rooms) {
    const q = rectToScreen(r.x0, r.y0, r.x1, r.y1, f);
    check(`[${vp.name}] 部屋の縮尺 ${r.id}`, near(q.width, (r.x1 - r.x0) * f.s, 1e-9) && near(q.height, (r.y1 - r.y0) * f.s, 1e-9));
  }
  const aw = vw - m.left - m.right, ah = vh - m.top - m.bottom;
  check(`[${vp.name}] 全体が利用可能な矩形の中心`, near((x00 + x11) / 2, m.left + aw / 2, 1e-9) && near((y00 + y11) / 2, m.top + ah / 2, 1e-9));
  check(`[${vp.name}] 幅か高さのどちらかで接する（最大に収める）`,
    near(x11 - x00, aw, 1e-9) || near(y11 - y00, ah, 1e-9));
  check(`[${vp.name}] 向きの判定`, f.orientation === (vw >= vh ? 'landscape' : 'portrait'));
  // 逆変換
  const [bx, by] = screenToWorld(...worldToScreen(12.3, 45.6, f), f);
  check(`[${vp.name}] 逆変換`, near(bx, 12.3, 1e-9) && near(by, 45.6, 1e-9));

  // 3. 正射カメラの設定値で投影した座標と一致（床 0m と、壁の上端 6m の両方。高さに依らないはず）
  let maxOrtho = 0;
  for (const camY of [10, 100, 500]) {
    const p = orthoCameraParams(f, { y: camY, near: 1, far: camY + 50 });
    const V = viewMatrix(p.position, p.lookAt, p.up);
    const P = orthoMatrix(p.left, p.right, p.top, p.bottom, p.near, p.far);
    const VP = mul(P, V);
    for (const r of layout.rooms) {
      for (const [x, y] of corners(r)) {
        const [ex, ey] = worldToScreen(x, y, f);
        for (const h of [0, 6]) {
          const [px, py] = toScreen(apply(VP, [x, h, y]), vw, vh);
          maxOrtho = Math.max(maxOrtho, Math.hypot(px - ex, py - ey));
        }
      }
    }
  }
  check(`[${vp.name}] 正射の投影が fitTransform と 0.5px 以内（最大 ${maxOrtho.toExponential(2)}px）`, maxOrtho <= 0.5);

  // 4. 透視（真下を向く）：床の四隅は画角によらず一致。1° では壁の上端も 0.5px 以内
  const out = [];
  for (const fov of [60, 20, 1]) {
    const H = heightForFov(f, fov);
    const V = viewMatrix([f.camX, H, f.camZ], [f.camX, 0, f.camZ], [0, 0, -1]);
    const P = perspMatrix(fov, vw / vh, Math.max(0.05, 0.6 * (H - 6.5)), H + 2 * Math.hypot(layout.width, layout.height));
    const VP = mul(P, V);
    let floor = 0, wall = 0;
    for (const r of layout.rooms) {
      for (const [x, y] of corners(r)) {
        const [ex, ey] = worldToScreen(x, y, f);
        const [fx, fy] = toScreen(apply(VP, [x, 0, y]), vw, vh);
        const [wx, wy] = toScreen(apply(VP, [x, 6, y]), vw, vh);
        floor = Math.max(floor, Math.hypot(fx - ex, fy - ey));
        wall = Math.max(wall, Math.hypot(wx - ex, wy - ey));
      }
    }
    check(`[${vp.name}] 透視 ${fov}° の床の四隅が 0.5px 以内（最大 ${floor.toExponential(2)}px）`, floor <= 0.5);
    if (fov === 1) {
      // 壁の上端（高さ 6m）の跳びは、縮尺 s が大きい（画面が大きい）ほど増える。必須の2寸法では 0.5px 以内を確かめ、
      // それ以外は参考表示にする（種明かしの切替時の画角 fovEnd を決める材料。notes/overlay-integration.md）
      if (required.includes(vp)) check(`[${vp.name}] 透視 1° の壁上端（6m）が 0.5px 以内（最大 ${wall.toFixed(3)}px）`, wall <= 0.5);
      else if (wall > 0.5) notes.push(`${vp.name}: 画角 1° の壁上端が ${wall.toFixed(2)}px（0.5px 超。切替の画角を 0.5° 程度まで絞るとよい）`);
    }
    out.push(`${fov}°: H=${H.toFixed(0)}m 床${floor.toExponential(1)} 壁${wall.toFixed(2)}px`);
  }

  console.log(`${failures === before ? 'ok  ' : 'NG  '} ${vp.name}  s=${f.s.toFixed(3)}px/m  線(0.3m)=${(0.3 * f.s).toFixed(2)}px  正射誤差=${maxOrtho.toExponential(1)}px`);
  console.log(`       透視: ${out.join(' / ')}`);
}

// ---- 余白の既定値、入力の検査 ----------------------------------------------
{
  const f = fitTransform({ width: 100, height: 100 }, { width: 500, height: 300 });
  check('余白の省略時は既定値', JSON.stringify(f.insets) === JSON.stringify(DEFAULT_INSETS));
  const g = fitTransform({ width: 200, height: 100 }, { width: 400, height: 400, insets: 0 });
  check('横長のレイアウトが縦長の画面に入る（幅で決まる）', near(g.s, 2, 1e-12) && near(g.mapRect.top, 100, 1e-9));
  let threw = 0;
  for (const bad of [
    [{ width: 0, height: 10 }, { width: 100, height: 100 }],
    [{ width: 10, height: 10 }, { width: 0, height: 100 }],
    [{ width: 10, height: 10 }, { width: 100, height: 100, insets: 60 }],
  ]) { try { fitTransform(...bad); } catch (e) { if (e instanceof RangeError) threw++; } }
  check('不正な入力は RangeError', threw === 3);
}

// ---- 5. three.js（r187）との照合（追加検査。読み込めなければ飛ばす） -----------
try {
  const THREE = await import(pathToFileURL(resolve(root, 'docs/vendor/three/three.module.js')).href);
  for (const vp of required) {
    const f = fitTransform(layout, vp);
    const p = orthoCameraParams(f);
    const cam = new THREE.OrthographicCamera(p.left, p.right, p.top, p.bottom, p.near, p.far);
    cam.position.set(...p.position); cam.up.set(...p.up); cam.lookAt(...p.lookAt);
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    let max = 0;
    for (const r of layout.rooms) for (const [x, y] of corners(r)) {
      const v = new THREE.Vector3(x, 0, y).project(cam);
      const [px, py] = toScreen([v.x, v.y, v.z], vp.width, vp.height);
      const [ex, ey] = worldToScreen(x, y, f);
      max = Math.max(max, Math.hypot(px - ex, py - ey));
    }
    check(`[three r${THREE.REVISION}] ${vp.name} 正射の投影が 0.5px 以内`, max <= 0.5);
    console.log(`ok   three r${THREE.REVISION} 照合 ${vp.name}: 最大 ${max.toExponential(1)}px`);
  }
} catch (e) {
  console.log(`skip three.js との照合（${e.message}）`);
}

if (notes.length) console.log('\n参考（失敗ではない）:\n  ' + notes.join('\n  '));
console.log(failures === 0 ? `\nすべて通りました（${checks} 項目）` : `\n${failures} 項目が失敗しました（${checks} 項目中）`);
process.exit(failures === 0 ? 0 : 1);
