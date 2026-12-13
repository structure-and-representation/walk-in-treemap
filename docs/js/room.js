// 部屋の中の見え方：壁・床・天井（目盛りと光）、ハッチ（縁・壁の厚みの筒・選ぶための面）、1兆円の立方体の枠、
// 部屋の名前、ハッチの行き先の文字。
//
// 形（面・ハッチ・枠）は、部屋が見えるようになったときに作り（createRoom3D）、見えなくなったら捨てる（disposeRoom3D）。
// 文字も同じ（dressRoom / undressRoom）。今の部屋はすべての文字、隣の部屋（ハッチの向こうに見える部屋）は名前と枠の文字だけ。
//
// 光（作者の決定「A+B」、notes/cube-staging.md）：three のライトや後処理は使わず、壁のシェーダの中で計算する。
//   B：今の部屋は暗く、ハッチ（最大24）から行き先の部屋の色の光が漏れる。隣の部屋は明るい（穴が光る窓になる）。
//   A：弱い天井の光（天窓、上ほど明るい壁）。高い部屋ほど床際が暗く沈む（明るさは天井からの m で決まる）。
//   空気遠近：距離（m）でかすむ。遠い壁が遠く見える。
import * as THREE from 'three';
import { formatYen } from '../lib/format.js';
import { sectionColor, roomColors, shade, faceColors, SPACE, LEVEL, rgbOf, contrastRatio } from './colors.js';
import { hexToOklch, oklchToHex } from '../lib/color.js';
import { formatDims } from './layout3d.js';
import { standEye } from './motion.js';
import { makeText, placeOnFace, wrapName, widthEm } from './text3d.js';

const RIM = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('rim')) || 'none';
const UP = [0, 1, 0];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, s) => a.map((v) => v * s);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export { shade, roomColors };

/** 金額の書式。1億円未満（億円に丸めると0）は「1億円未満」と書く（R002-02） */
export const formatAmount = (oku) => (oku < 0.5 ? '1億円未満' : formatYen(oku));

/** 部屋の内側の6面。n は内向きの法線、u×v = n。 */
export function facesOf(room) {
  const m = room.inner.min, M = room.inner.max;
  const c0 = [0, 1, 2].map((k) => (m[k] + M[k]) / 2);
  const faces = [];
  for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
    const n = [0, 0, 0]; n[k] = -s;
    let u, v;
    if (k === 1) { u = [1, 0, 0]; v = s < 0 ? [0, 0, -1] : [0, 0, 1]; }
    else { v = UP; u = cross(mul(n, -1), UP); }
    const c = [...c0]; c[k] = s < 0 ? m[k] : M[k];
    const ext = (a) => Math.abs(dot(a, sub(M, m)));
    const kind = k === 1 ? (s < 0 ? 'floor' : 'ceiling') : 'wall';
    faces.push({ key: `${k}${s > 0 ? '+' : '-'}`, k, s, n, u, v, c, uLen: ext(u), vLen: ext(v), kind });
  }
  return faces;
}
const toLocal = (f, p) => [dot(sub(p, f.c), f.u), dot(sub(p, f.c), f.v)];
const toWorld = (f, uv, off = 0) => add(add(add(f.c, mul(f.u, uv[0])), mul(f.v, uv[1])), mul(f.n, off));
const faceOfHatch = (faces, h) => faces.find((f) => f.k === h.axisIndex && f.s === h.normal[h.axisIndex]);

// ---------------------------------------------------------------- 壁の材質（目盛り＋光）
export const MAX_HATCH_LIGHTS = 24;
/** 光の係数（spike-cube-look の A+B。A は弱め、霞は 0.3 まで） */
export const LOOK = { k: 9.0, amb: LEVEL.amb, haze: 45.0, hazeMax: 0.30, neighbor: LEVEL.neighbor, top: LEVEL.top, bGain: 1.9, r0: 2.28,
  roomKMin: LEVEL.roomKMin, roomKFrom: 3, roomKTo: 14, topMin: LEVEL.topMin, cap: LEVEL.cap, reach: LEVEL.reach, hazeK: LEVEL.haze, grid: LEVEL.grid };
export const BG_INSIDE = SPACE.background;

/**
 * 壁・床・天井の材質。glass（案B の仕切り）を渡すと、同じ光・目盛りの半透明の面（属性 aAlpha が不透明度。目盛りの線は濃く）にする。
 * glass.uniforms に壁の材質の uniforms を渡すと共有する（光の更新が両方に効く）。
 */
export function makeWallMaterial(opts = null) {
  const glass = opts?.glass ? opts : null;
  // see（案B）：今いる区分のほかの部屋（仕切りの向こう）は、隣の部屋ほど明るくしない（uSeeK：隣の部屋の明るさへの寄せ方）
  const SEEB = !!opts?.see;
  const hp = Array.from({ length: MAX_HATCH_LIGHTS }, () => new THREE.Vector4(0, -999, 0, 1));
  const hc = Array.from({ length: MAX_HATCH_LIGHTS }, () => new THREE.Vector3(0, 0, 0));
  const hn = Array.from({ length: MAX_HATCH_LIGHTS }, () => new THREE.Vector3(0, 1, 0));
  const G = !!glass;
  return new THREE.ShaderMaterial({
    uniforms: opts?.uniforms ?? {
      ...(SEEB ? { uSecMin: { value: new THREE.Vector3(1e9, 1e9, 1e9) }, uSecMax: { value: new THREE.Vector3(-1e9, -1e9, -1e9) }, uSeeK: { value: 0.3 } } : {}),
      uDim: { value: 1 }, uAdapt: { value: 1 },
      uCurMin: { value: new THREE.Vector3() }, uCurMax: { value: new THREE.Vector3() },
      uHatchPos: { value: hp }, uHatchCol: { value: hc }, uHatchN: { value: hn }, uHatchCount: { value: 0 },
      uK: { value: LOOK.k }, uAmb: { value: LOOK.amb }, uHaze: { value: LOOK.haze }, uHazeMax: { value: LOOK.hazeMax },
      uLightCol: { value: new THREE.Color(1.0, 0.97, 0.9) }, uNeighbor: { value: LOOK.neighbor }, uBGain: { value: LOOK.bGain }, uTop: { value: LOOK.top },
      uTopMin: { value: LOOK.topMin }, uRoomK: { value: 1 }, uCap: { value: LOOK.cap }, uReach: { value: LOOK.reach }, uHazeK: { value: LOOK.hazeK }, uGrid: { value: LOOK.grid }, uGridOn: { value: 1 }, uLines: { value: 1 },
    },
    vertexShader: /* glsl */`
      attribute vec3 color; attribute vec2 aGrid; attribute vec2 aExt; attribute vec3 aN; attribute vec3 aRoomMin; attribute vec3 aRoomMax;${G ? ' attribute float aAlpha; varying float vAlpha;' : ''}
      varying vec3 vColor; varying vec2 vGrid; varying vec2 vExt; varying float vDist; varying vec3 vWorld; varying vec3 vN; varying vec3 vRMin; varying vec3 vRMax;
      void main() {
        vColor = color; vGrid = aGrid; vExt = aExt; vN = aN; vRMin = aRoomMin; vRMax = aRoomMax;${G ? ' vAlpha = aAlpha;' : ''}
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      #define MAXH ${MAX_HATCH_LIGHTS}
      uniform float uDim; uniform float uAdapt;
      uniform vec3 uCurMin; uniform vec3 uCurMax;
      uniform vec4 uHatchPos[MAXH]; uniform vec3 uHatchCol[MAXH]; uniform vec3 uHatchN[MAXH]; uniform int uHatchCount;
      uniform float uK; uniform float uAmb; uniform float uHaze; uniform float uHazeMax; uniform vec3 uLightCol;
      uniform float uNeighbor; uniform float uBGain; uniform float uTop;
      ${SEEB ? 'uniform vec3 uSecMin; uniform vec3 uSecMax; uniform float uSeeK;' : ''}
      uniform float uRoomK; uniform float uTopMin; uniform float uCap; uniform float uReach; uniform float uHazeK; uniform float uGrid; uniform float uGridOn; uniform float uLines;
      varying vec3 vColor; varying vec2 vGrid; varying vec2 vExt; varying float vDist; varying vec3 vWorld; varying vec3 vN; varying vec3 vRMin; varying vec3 vRMax;${G ? ' varying float vAlpha;' : ''}
      float lines(vec2 g, float stepM, float hw) {
        vec2 d = abs(fract(g / stepM + 0.5) - 0.5) * stepM;
        vec2 fw = fwidth(g);
        vec2 a = 1.0 - smoothstep(vec2(hw) - fw * 0.5, vec2(hw) + fw, d);
        return max(a.x, a.y);
      }
      // A：天井からの光。明るさは「天井から何 m 下か」で決まる（絶対の m）
      float topLight(vec3 p, vec3 n, vec3 rmin, vec3 rmax) {
        float dTop = rmax.y - p.y;
        vec2 c = (rmin.xz + rmax.xz) * 0.5;
        vec2 half_ = (rmax.xz - rmin.xz) * 0.5;
        if (n.y < -0.5) {
          vec2 q = abs(p.xz - c) / max(half_, vec2(0.01));
          float panel = 1.0 - smoothstep(0.55, 0.6, max(q.x, q.y));
          return mix(0.85, 1.55, panel);
        }
        float fall = exp(-max(dTop, uTopMin) / uK);
        if (n.y > 0.5) {
          vec2 q = abs(p.xz - c) / max(half_, vec2(0.01));
          float pool = 1.0 - smoothstep(0.35, 0.85, max(q.x, q.y));
          return uAmb + 0.8 * fall + 0.35 * pool * (0.4 + 0.6 * fall);
        }
        float graze = exp(-max(dTop, uTopMin) / 1.6) * 0.25;
        return uAmb + 0.85 * fall + graze;
      }
      void main() {
        vec2 fw = fwidth(vGrid);
        float f = max(fw.x, fw.y);
        float l1 = lines(vGrid, 1.0, 0.012) * (1.0 - smoothstep(0.035, 0.16, f)) * uLines;
        float l10 = lines(vGrid, 10.0, 0.06) * uLines;
        float e = min(min(vGrid.x, vExt.x - vGrid.x), min(vGrid.y, vExt.y - vGrid.y));
        vec3 base = vColor * (1.0 - 0.16 * l1);
        base = mix(base, vColor * 0.5, l10 * 0.85);
        bool isCur = all(lessThan(abs(vRMin - uCurMin), vec3(0.01))) && all(lessThan(abs(vRMax - uCurMax), vec3(0.01)));
        float ao = 1.0 - 0.28 * (1.0 - smoothstep(0.0, 1.5, e));
        vec3 light = uLightCol * (uAmb + (topLight(vWorld, vN, vRMin, vRMax) - uAmb) * uTop) * uRoomK;
        vec3 neighbor = light + vec3(uNeighbor);
        vec3 addc = vec3(0.0);
        if (isCur) {
          // ハッチの光：届く範囲（uReach m でゼロ）と、合計の強さの上限（uCap）をかける。近くに光源が重なる小さい部屋でも、部屋全体を染めない
          vec3 wsum = vec3(0.0);
          for (int i = 0; i < MAXH; i++) {
            if (i >= uHatchCount) break;
            vec3 L = uHatchPos[i].xyz - vWorld;
            float d2 = dot(L, L);
            float r0 = uHatchPos[i].w;
            float fall = r0 * r0 / (r0 * r0 + d2) * (1.0 - smoothstep(uReach * 0.45, uReach, sqrt(d2)));
            float front = clamp(dot(L, uHatchN[i]) / sqrt(d2 + 1e-4) * 0.7 + 0.4, 0.0, 1.0);
            float facing = clamp(dot(vN, normalize(L)) * 0.6 + 0.4, 0.0, 1.0);
            wsum += uHatchCol[i] * fall * front * facing * uBGain;
          }
          float lw = dot(wsum, vec3(0.2126, 0.7152, 0.0722));
          wsum *= uCap * (1.0 - exp(-lw / uCap)) / max(lw, 1e-4);
          light += wsum;
          addc += wsum * 0.10;
          // 着いた直後は「隣の部屋としての明るさ」から暗さへ、目が慣れるように移す
          light = mix(neighbor, light, uAdapt);
          addc *= uAdapt;
        } else {
          ${SEEB ? 'bool inSec = all(greaterThan(vRMin, uSecMin - 0.01)) && all(lessThan(vRMax, uSecMax + 0.01)); light = inSec ? mix(light, neighbor, uSeeK) : neighbor;' : 'light = neighbor;'}
        }
        light = 1.3 * (vec3(1.0) - exp(-light / 1.05));
        vec3 c = base * light * ao + addc;
        // 暗い所でも目盛りの線が見えるように、線にごく弱い自己発光（暗いほど効く）
        c += mix(vColor, uLightCol, 0.4) * (l10 + 0.5 * l1) * uGrid * uGridOn * (1.0 - clamp(light.g, 0.0, 1.0));
        // 空気遠近：絶対の距離で。上（光の近く）は光の色、下は暗い。部屋の色を少し残す
        float hz = uHazeMax * (1.0 - exp(-vDist / uHaze));
        float hTop = exp(-(vRMax.y - vWorld.y) / (uK * 1.2));
        vec3 hazeCol = mix(vColor * 0.35, mix(vColor, uLightCol, 0.6) * 1.05, 0.25 + 0.75 * hTop);
        c = mix(c, hazeCol * uHazeK, hz);
        gl_FragColor = vec4(c * uDim, ${G ? 'clamp(vAlpha + 0.55 * l10 + 0.35 * l1, 0.0, 1.0)' : '1.0'});
      }`,
    side: G ? (glass.side ?? THREE.DoubleSide) : THREE.FrontSide,
    ...(G ? { transparent: true, depthWrite: false } : {}),
  });
}

/**
 * 部屋の広さによる、天井の光・どこにでも届く明るさの係数（1 以下）。小さい部屋は壁が目の前を占めて、同じ明るさでも部屋全体が明るく見えるので、
 * 部屋の大きさ（体積の立方根 m）に応じて弱める。小さい部屋では、ハッチのまわりだけが光る見た目になる。
 */
export function roomScale(room) {
  const m = room.inner.min, M = room.inner.max;
  const size = Math.cbrt((M[0] - m[0]) * (M[1] - m[1]) * (M[2] - m[2]));
  return smoothstep(LOOK.roomKFrom, LOOK.roomKTo, size); // 0（小さい部屋）〜1（大きい部屋）
}
export function roomLightK(room) {
  return LOOK.roomKMin + (1 - LOOK.roomKMin) * roomScale(room);
}
/** ハッチの光の強さの上限と届く範囲。小さい部屋では、どのハッチからも近いので、上限を下げ、範囲も縮める（部屋全体を染めないように） */
export function hatchLightLimits(room) {
  const s = roomScale(room);
  return { cap: LOOK.cap * (0.4 + 0.6 * s), reach: LOOK.reach * (0.55 + 0.45 * s) };
}
/** 天井の光（A）だけの明るさ（CPU。ハッチの縁の色に掛ける） */
function topLightCPU(room, p, n) {
  const M = room.inner.max;
  const dTop = Math.max(M[1] - p[1], LOOK.topMin);
  const fall = Math.exp(-dTop / LOOK.k);
  const K = roomLightK(room);
  if (n[1] < -0.5) return (LOOK.amb + (1.1 - LOOK.amb) * LOOK.top) * K;
  if (n[1] > 0.5) return (LOOK.amb + (0.8 * fall + 0.15) * LOOK.top) * K;
  return (LOOK.amb + (0.85 * fall + Math.exp(-dTop / 1.6) * 0.25) * LOOK.top) * K;
}
/**
 * CPU 側の同じ式（文字・縁の色をその位置の明るさに合わせるため）。白色光の明るさのおおよそ。
 * lights：今の部屋の光源の一覧（[{ p, r, c }]）。null なら隣の部屋（明るい）として。
 */
export function lightAtCPU(room, p, n, lights = null) {
  let L = topLightCPU(room, p, n);
  if (!lights) L += LOOK.neighbor;
  else {
    // シェーダと同じ式：距離の減衰（届く範囲で打ち切り）× 穴から部屋の内側へ向かう光 × 面の向き。合計に上限
    let lw = 0;
    const lim = hatchLightLimits(room);
    for (const h of lights) {
      const d = [h.p[0] - p[0], h.p[1] - p[1], h.p[2] - p[2]];
      const d2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, dl = Math.sqrt(d2 + 1e-4);
      const fall = (h.r * h.r) / (h.r * h.r + d2) * (1 - smoothstep(lim.reach * 0.45, lim.reach, Math.sqrt(d2)));
      const front = clamp(dot(d, h.n) / dl * 0.7 + 0.4, 0, 1);
      const facing = clamp(dot(n, d) / dl * 0.6 + 0.4, 0, 1);
      lw += fall * front * facing * LOOK.bGain * (0.2126 * h.c.r + 0.7152 * h.c.g + 0.0722 * h.c.b);
    }
    L += lim.cap * (1 - Math.exp(-lw / lim.cap));
  }
  return 1.3 * (1 - Math.exp(-L / 1.05));
}

/** 今の部屋の光源（ハッチ。行き先の部屋の色）。uniform に詰めるものと、CPU の判定に使うもの */
export function hatchLights(room, colors) {
  return room.hatches.slice(0, MAX_HATCH_LIGHTS).map((h) => {
    const p = h.center.slice();
    p[h.axisIndex] = h.planeFrom - h.normal[h.axisIndex] * 0.25; // 穴の少し内側
    return { p, r: Math.max(1.4, h.hole * 1.9), c: new THREE.Color(shade(colors[h.to], 0.2, 0.03)), n: h.normal };
  });
}
export function setLightUniforms(material, room, lights) {
  const u = material.uniforms;
  u.uRoomK.value = roomLightK(room);
  const lim = hatchLightLimits(room); u.uCap.value = lim.cap; u.uReach.value = lim.reach;
  u.uCurMin.value.set(...room.inner.min); u.uCurMax.value.set(...room.inner.max);
  u.uHatchCount.value = lights.length;
  lights.forEach((l, i) => {
    u.uHatchPos.value[i].set(l.p[0], l.p[1], l.p[2], l.r);
    const k = l.boost ?? 1;
    u.uHatchCol.value[i].set(l.c.r * k, l.c.g * k, l.c.b * k);
    u.uHatchN.value[i].set(...l.n);
  });
}

/** 穴のあいた面（ShapeGeometry）。属性 color・aGrid（部屋の隅からの m）・aExt（面の大きさ）・aN・aRoomMin/Max（光の計算）。 */
function faceMesh(room, f, holes, hex, material) {
  const hu = f.uLen / 2, hv = f.vLen / 2;
  const shape = new THREE.Shape([new THREE.Vector2(-hu, -hv), new THREE.Vector2(hu, -hv), new THREE.Vector2(hu, hv), new THREE.Vector2(-hu, hv)]);
  for (const h of holes) {
    const [cu, cv] = h.uv, r = h.size / 2;
    shape.holes.push(new THREE.Path([new THREE.Vector2(cu - r, cv - r), new THREE.Vector2(cu - r, cv + r), new THREE.Vector2(cu + r, cv + r), new THREE.Vector2(cu + r, cv - r)]));
  }
  const g = new THREE.ShapeGeometry(shape);
  const pos = g.attributes.position;
  const n = pos.count;
  const world = new Float32Array(n * 3), grid = new Float32Array(n * 2), ext = new Float32Array(n * 2), col = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3), rmin = new Float32Array(n * 3), rmax = new Float32Array(n * 3);
  const [i0, i1] = [0, 1, 2].filter((k) => k !== f.k);
  const m = room.inner.min, M = room.inner.max;
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) {
    const p = toWorld(f, [pos.getX(i), pos.getY(i)]);
    world.set(p, i * 3);
    grid[i * 2] = p[i0] - m[i0]; grid[i * 2 + 1] = p[i1] - m[i1];
    ext[i * 2] = M[i0] - m[i0]; ext[i * 2 + 1] = M[i1] - m[i1];
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    nrm.set(f.n, i * 3); rmin.set(m, i * 3); rmax.set(M, i * 3);
  }
  g.setAttribute('position', new THREE.BufferAttribute(world, 3));
  g.setAttribute('aGrid', new THREE.BufferAttribute(grid, 2));
  g.setAttribute('aExt', new THREE.BufferAttribute(ext, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aN', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('aRoomMin', new THREE.BufferAttribute(rmin, 3));
  g.setAttribute('aRoomMax', new THREE.BufferAttribute(rmax, 3));
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, material);
  mesh.name = `face ${f.key}`;
  return mesh;
}

// ---------------------------------------------------------------- 案B：見通せる仕切り（hierarchy.js の markSeeThrough）
/** 面の上の長方形（uv）の並びから、faceMesh と同じ属性のジオメトリを作る。alpha があれば属性 aAlpha（仕切りの半透明の面） */
function rectsGeometry(room, f, rects, hex, alpha = null) {
  const m = room.inner.min, M = room.inner.max;
  const [i0, i1] = [0, 1, 2].filter((k) => k !== f.k);
  const c = new THREE.Color(hex);
  const pos = [], grid = [], ext = [], col = [], nrm = [], rmin = [], rmax = [], al = [];
  for (const r of rects) {
    const q = [[r.u0, r.v0], [r.u1, r.v0], [r.u1, r.v1], [r.u0, r.v0], [r.u1, r.v1], [r.u0, r.v1]];
    for (const uv of q) {
      const p = toWorld(f, uv);
      pos.push(...p); grid.push(p[i0] - m[i0], p[i1] - m[i1]); ext.push(M[i0] - m[i0], M[i1] - m[i1]);
      col.push(c.r, c.g, c.b); nrm.push(...f.n); rmin.push(...m); rmax.push(...M);
      if (alpha != null) al.push(alpha);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aGrid', new THREE.Float32BufferAttribute(grid, 2));
  g.setAttribute('aExt', new THREE.Float32BufferAttribute(ext, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aN', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('aRoomMin', new THREE.Float32BufferAttribute(rmin, 3));
  g.setAttribute('aRoomMax', new THREE.Float32BufferAttribute(rmax, 3));
  if (alpha != null) g.setAttribute('aAlpha', new THREE.Float32BufferAttribute(al, 1));
  g.computeBoundingSphere();
  return g;
}
/** 面の長方形から、cut（仕切り・開口の長方形）を除いた残りを、格子に切った長方形の並びで返す（穴が面の縁に接しても確かに抜ける） */
function solidRects(f, cuts) {
  const hu = f.uLen / 2, hv = f.vLen / 2;
  const cl = (v, a) => clamp(v, -a, a);
  const us = [...new Set([-hu, hu, ...cuts.flatMap((r) => [cl(r.u0, hu), cl(r.u1, hu)])])].sort((a, b) => a - b);
  const vs = [...new Set([-hv, hv, ...cuts.flatMap((r) => [cl(r.v0, hv), cl(r.v1, hv)])])].sort((a, b) => a - b);
  const out = [];
  for (let j = 0; j + 1 < vs.length; j++) {
    let run = null;
    for (let i = 0; i + 1 < us.length; i++) {
      const cu = (us[i] + us[i + 1]) / 2, cv = (vs[j] + vs[j + 1]) / 2;
      const cut = us[i + 1] - us[i] < 1e-6 || vs[j + 1] - vs[j] < 1e-6 || cuts.some((r) => cu > r.u0 && cu < r.u1 && cv > r.v0 && cv < r.v1);
      if (cut) { if (run) { out.push(run); run = null; } continue; }
      if (run) run.u1 = us[i + 1]; else run = { u0: us[i], u1: us[i + 1], v0: vs[j], v1: vs[j + 1] };
    }
    if (run) out.push(run);
  }
  return out;
}
/** 仕切りの長方形（hierarchy.js の partition）を面の uv に */
function partitionRect(f, p) {
  const a = [0, 0, 0], b = [0, 0, 0];
  a[p.axis] = b[p.axis] = f.c[f.k];
  a[p.other[0]] = p.lo[0]; a[p.other[1]] = p.lo[1]; b[p.other[0]] = p.hi[0]; b[p.other[1]] = p.hi[1];
  const la = toLocal(f, a), lb = toLocal(f, b);
  return { u0: Math.min(la[0], lb[0]), u1: Math.max(la[0], lb[0]), v0: Math.min(la[1], lb[1]), v1: Math.max(la[1], lb[1]), p };
}
/** 仕切りの見え方（案B）。alpha：半透明の面の不透明度（0 なら面を作らない）。frame：部屋の境の枠の幅（m） */
// 壁の文字を減らす（案A）：壁は名前と金額だけ。寸法と1兆円との比較はナビへ。隣の部屋の文字は出さない。行き先ラベルは近づくか選ぶと出る
export const TEXTS = { info: false, unit: false, neighborNames: false, labelNear: 6, labelFar: 9.5 };
export const SEE = { floor: 0.9, wall: 0.06, ceiling: 0, frame: 0.03, frameDl: -0.02, frameK: 0.55, textDim: 0.18 };
/** 仕切りの枠：長方形の4辺に、面から壁の厚みの半分（境まで）の深さの細い角柱。部屋ごとに1つのジオメトリにまとめる */
function frameGeometry(f, rects, depth, w) {
  const pos = [];
  const quad = (A, B, C, D) => pos.push(...A, ...B, ...C, ...A, ...C, ...D);
  for (const r of rects) {
    const edges = [[[r.u0, r.v0], [r.u1, r.v0], [0, 1]], [[r.u0, r.v1], [r.u1, r.v1], [0, -1]], [[r.u0, r.v0], [r.u0, r.v1], [1, 0]], [[r.u1, r.v0], [r.u1, r.v1], [-1, 0]]];
    for (const [a, b, inw] of edges) {
      // 辺から長方形の内側へ幅 w、面から外へ depth の板（内側を向く面と、穴の中を向く面）
      const a2 = [a[0] + inw[0] * w, a[1] + inw[1] * w], b2 = [b[0] + inw[0] * w, b[1] + inw[1] * w];
      const P = (uv, off) => toWorld(f, uv, off);
      quad(P(a, 0.006), P(b, 0.006), P(b2, 0.006), P(a2, 0.006));         // 部屋の側の面
      quad(P(a2, 0.006), P(b2, 0.006), P(b2, -depth), P(a2, -depth));     // 長方形の内側を向く面（厚み）
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeBoundingSphere();
  return g;
}

/** 四角い輪（外の一辺 outer、内の一辺 inner）を面の上に。 */
function ringMesh(f, uv, outer, inner, hex, off, opts = {}) {
  const ho = outer / 2, hi = inner / 2;
  const s = new THREE.Shape([new THREE.Vector2(-ho, -ho), new THREE.Vector2(ho, -ho), new THREE.Vector2(ho, ho), new THREE.Vector2(-ho, ho)]);
  s.holes.push(new THREE.Path([new THREE.Vector2(-hi, -hi), new THREE.Vector2(-hi, hi), new THREE.Vector2(hi, hi), new THREE.Vector2(hi, -hi)]));
  const g = new THREE.ShapeGeometry(s);
  const mat = new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 - (opts.layer ?? 0), polygonOffsetUnits: -4 - 2 * (opts.layer ?? 0) });
  const mesh = new THREE.Mesh(g, mat);
  const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.u), new THREE.Vector3(...f.v), new THREE.Vector3(...f.n));
  mesh.quaternion.setFromRotationMatrix(basis);
  mesh.position.set(...toWorld(f, uv, off));
  return mesh;
}

/** 壁の厚みの筒（穴の4つの内側の面）。from の面から wall/2 だけ外へ（行き先側の半分は行き先の部屋が作る）。 */
function tunnelMesh(f, uv, hole, depth, hexNear, hexFar, band = null) {
  const r = hole / 2;
  const pos = [], col = [];
  const cn = new THREE.Color(hexNear), cf = new THREE.Color(hexFar);
  const corners = [[-r, -r], [r, -r], [r, r], [-r, r]];
  // band（案A）：境の位置（筒の奥の端）に、幅 band.w の明るい帯。色が切り替わる位置が区分の境だと分かるように
  const segs = band ? [[0, depth - band.w, cn, cf], [depth - band.w, depth, new THREE.Color(band.hex), new THREE.Color(band.hex)]] : [[0, depth, cn, cf]];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    for (const [d0, d1, c0, c1] of segs) {
      const pa0 = toWorld(f, [uv[0] + a[0], uv[1] + a[1]], -d0), pb0 = toWorld(f, [uv[0] + b[0], uv[1] + b[1]], -d0);
      const pa1 = toWorld(f, [uv[0] + a[0], uv[1] + a[1]], -d1), pb1 = toWorld(f, [uv[0] + b[0], uv[1] + b[1]], -d1);
      for (const [p, c] of [[pa0, c0], [pb0, c0], [pb1, c1], [pa0, c0], [pb1, c1], [pa1, c1]]) { pos.push(...p); col.push(c.r, c.g, c.b); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

// ---------------------------------------------------------------- 1兆円の立方体（一辺10m）の枠
// 枠は控えめに（作者の指示 2026-12-12）：細い実線（太さ 2.5cm。壁の目盛りの1m の線は 2.4cm）、その部屋の色を少し明るくした色、距離でかすむ。
// 遠くでは空間になじみ、近づくと分かる。色は部屋ごと（unitColorOf）。SPACE.unit（白い色）は外から見た全体像の予備費の印だけが使う。
export const UNIT = { edge: 10, oku: 10000, inset: 0.05, thick: 0.025, color: SPACE.unit, dl: 0.34, fade: 28, fadeMin: 0.3, textDl: 0.30 };
/** 枠とその文字の色：部屋の色を少し明るくしただけの色 */
export const unitColorOf = (base, dl = UNIT.dl) => shade(base, dl, -0.01);

/**
 * 床の隅に置く1兆円の立方体の枠（three に依存しない計算。検査でも使う）。
 * 隅は、ハッチ（床の穴、隅の2つの壁の床に近いハッチ）とかぶりの少ない所を選ぶ。
 * 部屋より大きい向きは、部屋の内側に見える部分だけ（clip）。
 * @returns { corner:[x,y,z], dir:[dx,dz], box:{min,max}（立方体そのもの）, clip:{min,max}（部屋の内側に見える部分）, segments:[[a,b],...], ratio, text }
 */
export function unitFrameOf(room) {
  const m = room.inner.min, M = room.inner.max, e = UNIT.inset, E = UNIT.edge;
  const y0 = m[1] + e;
  let best = null;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const cx = sx < 0 ? m[0] + e : M[0] - e, cz = sz < 0 ? m[2] + e : M[2] - e;
    const dx = -sx, dz = -sz;
    const xr = [Math.min(cx, cx + dx * E), Math.max(cx, cx + dx * E)], zr = [Math.min(cz, cz + dz * E), Math.max(cz, cz + dz * E)];
    let score = 0;
    for (const h of room.hatches) {
      const c = h.center;
      if (h.kind === 'down') { if (c[0] > xr[0] - 1 && c[0] < xr[1] + 1 && c[2] > zr[0] - 1 && c[2] < zr[1] + 1) score += 2; continue; }
      if (h.kind === 'up') continue;
      if (c[1] - m[1] > E + 1) continue;
      // 隅の2つの壁（x = cx の壁、z = cz の壁）の上で、枠の幅に入るハッチ
      if (h.axisIndex === 0 && h.normal[0] === sx && c[2] > zr[0] - 1 && c[2] < zr[1] + 1) score += 1;
      if (h.axisIndex === 2 && h.normal[2] === sz && c[0] > xr[0] - 1 && c[0] < xr[1] + 1) score += 1;
      // 枠の奥の辺（部屋の中に立つ辺）の近くの壁のハッチ
    }
    // 同点なら、部屋の中心から見て、入口（ハッチの多い側）の反対の隅
    const tie = room.hatches.filter((h) => h.kind === 'wall').reduce((a, h) => a + Math.hypot(h.center[0] - cx, h.center[2] - cz), 0) * 1e-4;
    const s = score - tie;
    if (!best || s < best.s - 1e-9) best = { s, cx, cz, dx, dz, xr, zr };
  }
  const box = { min: [best.xr[0], y0, best.zr[0]], max: [best.xr[1], y0 + E, best.zr[1]] };
  const lim = { min: m.map((v) => v + e), max: M.map((v) => v - e) };
  const clip = { min: box.min.map((v, k) => Math.max(v, lim.min[k])), max: box.max.map((v, k) => Math.min(v, lim.max[k])) };
  // 立方体の面が、壁の向こうへ少し（SNAP 以内）出るだけのときは、その面を壁ぎわに描く（予備費のように、部屋とほぼ重なることが見えるように）。
  // 大きくはみ出す面は描かない（部屋の内側に見える辺だけ）
  const SNAP = 0.8;
  const draw = { min: box.min.slice(), max: box.max.slice() };
  const snapped = [];
  for (let k = 0; k < 3; k++) {
    if (box.min[k] < lim.min[k] && lim.min[k] - box.min[k] <= SNAP) { snapped.push({ axis: k, side: -1, excess: lim.min[k] - box.min[k] }); draw.min[k] = lim.min[k]; }
    if (box.max[k] > lim.max[k] && box.max[k] - lim.max[k] <= SNAP) { snapped.push({ axis: k, side: 1, excess: box.max[k] - lim.max[k] }); draw.max[k] = lim.max[k]; }
  }
  // 12本の辺のうち、部屋の内側に入る部分
  const segments = [];
  const tol = 1e-6;
  const inRange = (v, k) => v >= lim.min[k] - tol && v <= lim.max[k] + tol;
  for (let a = 0; a < 3; a++) {
    const [b, c] = [0, 1, 2].filter((k) => k !== a);
    for (const vb of [draw.min[b], draw.max[b]]) for (const vc of [draw.min[c], draw.max[c]]) {
      if (!inRange(vb, b) || !inRange(vc, c)) continue;
      const lo = clip.min[a], hi = clip.max[a];
      if (hi - lo < 0.05) continue;
      const p = [0, 0, 0], q = [0, 0, 0];
      p[a] = lo; q[a] = hi; p[b] = q[b] = vb; p[c] = q[c] = vc;
      segments.push([p, q]);
    }
  }
  const ratio = room.value / UNIT.oku;
  return { corner: [best.cx, y0, best.cz], dir: [best.dx, best.dz], box, clip, draw, snapped, segments, ratio, text: unitText(room.value), fits: [0, 1, 2].every((k) => clip.max[k] - clip.min[k] >= E - 1e-6) };
}

/** 枠に添える文字（2行） */
export function unitText(oku) {
  const r = oku / UNIT.oku;
  const head = '1兆円の立方体（一辺10m）';
  if (r >= 1.05) return [head, `この部屋に 約${r.toFixed(1)}個`];
  if (r >= 0.95) return [head, 'この部屋と、ほぼ同じ大きさ'];
  if (r >= 0.5) return [head, `この部屋は その約${r.toFixed(1)}個分`];
  return [head, `この部屋は その約${Math.round(1 / r)}分の1`];
}

function unitFrameMesh(fr, color, wallHex) {
  const pos = [];
  const t = UNIT.thick / 2;
  const boxAt = (p, q, a) => {
    // 軸 a に沿う細い角柱（p→q）
    const lo = p.slice(), hi = q.slice();
    for (let k = 0; k < 3; k++) if (k !== a) { lo[k] -= t; hi[k] += t; }
    const v = (x, y, z) => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
    const quads = [[v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0)], [v(0, 0, 1), v(0, 1, 1), v(1, 1, 1), v(1, 0, 1)],
      [v(0, 0, 0), v(0, 1, 0), v(0, 1, 1), v(0, 0, 1)], [v(1, 0, 0), v(1, 0, 1), v(1, 1, 1), v(1, 1, 0)],
      [v(0, 0, 0), v(0, 0, 1), v(1, 0, 1), v(1, 0, 0)], [v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1)]];
    for (const [A, B, C, D] of quads) pos.push(...A, ...B, ...C, ...A, ...C, ...D);
  };
  // 細い実線（破線にしない）
  for (const [p, q] of fr.segments) {
    const a = [0, 1, 2].find((k) => Math.abs(q[k] - p[k]) > 1e-9);
    boxAt(p, q, a);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeBoundingSphere();
  // 壁と同じ距離のかすみ（hazeMax まで、同じ式）を、線の色にもかけ、さらに遠くでは線を薄くして空間になじませる
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) }, uWall: { value: new THREE.Color(wallHex).multiplyScalar(0.5) }, uOpacity: { value: LEVEL.unit },
      uHaze: { value: LOOK.haze }, uHazeMax: { value: LOOK.hazeMax }, uFade: { value: UNIT.fade }, uFadeMin: { value: UNIT.fadeMin },
    },
    vertexShader: `varying float vDist; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vDist = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; uniform vec3 uWall; uniform float uOpacity; uniform float uHaze; uniform float uHazeMax; uniform float uFade; uniform float uFadeMin; varying float vDist;
      void main() {
        float hz = uHazeMax * (1.0 - exp(-vDist / uHaze));
        vec3 c = mix(uColor, uWall, hz);
        float a = uOpacity * mix(uFadeMin, 1.0, exp(-vDist / uFade));
        gl_FragColor = vec4(c, a);
      }`,
    transparent: true, depthWrite: false,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'unit-frame';
  mesh.renderOrder = 3;
  return mesh;
}

/**
 * 1部屋の形を作る（面・ハッチ・1兆円の枠）。
 * @returns { room, group, faces, hatchObjs: Map(hatchId → obj), floorMesh, unit, dressed: false }
 */
export function createRoom3D(L, colors, material, room, opts = {}) {
  const group = new THREE.Group();
  group.name = room.id;
  const faces = facesOf(room);
  const base = colors[room.id];
  const faceHex = faceColors(base);
  const hatchObjs = new Map();
  let floorMesh = null, floorPick = null;
  // 案B：同じ区分の部屋との仕切り（see のときだけ。今いる区分の部屋）
  const see = !!(opts.see && room.partitions?.length);
  const frameRects = [];
  for (const f of faces) {
    const hs = room.hatches.filter((h) => faceOfHatch([f], h));
    const holes = hs.map((h) => ({ uv: toLocal(f, [...h.center.slice(0, f.k), f.c[f.k], ...h.center.slice(f.k + 1)]), size: h.hole }));
    const hex = f.kind === 'wall' ? (f.k === 0 ? faceHex.wallX : faceHex.wallZ) : faceHex[f.kind];
    f.hex = hex;
    f.parts = see ? room.partitions.filter((p) => p.axis === f.k && p.sign === f.s).map((p) => partitionRect(f, p)) : [];
    let fm;
    if (f.parts.length) {
      // 仕切りのある面：仕切りと開口を除いた残りを壁にし、仕切りには半透明の面（床は濃いめ、天井はなし）と枠
      const holeRects = holes.map((h) => rectAt(h.uv[0], h.uv[1], h.size, h.size));
      fm = new THREE.Mesh(rectsGeometry(room, f, solidRects(f, [...f.parts, ...holeRects]), hex), material);
      fm.name = `face ${f.key}`;
      const a = SEE[f.kind];
      if (a > 0 && opts.glassMaterial) {
        const glassRects = f.parts.flatMap((pr) => solidRects(f, [...holeRects, ...solidRects(f, [pr])]).filter((q) => q.u0 >= pr.u0 - 1e-6 && q.u1 <= pr.u1 + 1e-6 && q.v0 >= pr.v0 - 1e-6 && q.v1 <= pr.v1 + 1e-6));
        const gm = new THREE.Mesh(rectsGeometry(room, f, glassRects, hex, a), f.kind === 'floor' ? opts.glassMaterial.floor : opts.glassMaterial.wall);
        gm.name = `glass ${f.key}`;
        gm.renderOrder = 2;
        group.add(gm);
      }
      frameRects.push({ f, rects: f.parts });
      if (f.kind === 'floor') {
        // 床をクリックして歩くための、見えない床（仕切りの上も歩ける）
        floorPick = new THREE.Mesh(rectsGeometry(room, f, [{ u0: -f.uLen / 2, u1: f.uLen / 2, v0: -f.vLen / 2, v1: f.vLen / 2 }], hex), new THREE.MeshBasicMaterial({ visible: false }));
        floorPick.name = 'floor-pick';
        group.add(floorPick);
      }
    } else fm = faceMesh(room, f, holes, hex, material);
    if (f.kind === 'floor') floorMesh = fm;
    group.add(fm);
    hs.forEach((h, i) => {
      const uv = holes[i].uv;
      const to = L.byId.get(h.to);
      const destHex = colors[h.to];
      const destSec = sectionColor(to.sectionName);
      const obj = { h, face: f, uv, to, group: new THREE.Group(), frames: [], baseColors: [], lightK: 1, dark: false };
      obj.group.name = `hatch ${h.id}`;
      // 縁取りの太さ（URL の ?rim=thick|thin|none。既定は none＝縁取りなし。作者の決定 2026-12-12）
      const rimOuter = RIM === 'thin' ? h.hole + 0.1 : h.outer;
      if (RIM === 'none') {
        // 縁取りなし：開口と漏れる光だけ。選んでいる間だけ、細い縁（行き先の色）を出す
        obj.hoverRim = ringMesh(f, uv, h.hole + 0.08, h.hole, hiliteColor(new THREE.Color(h.sameSection ? destHex : destSec)), 0.004, { layer: 1 });
        obj.hoverRim.visible = false;
        obj.group.add(obj.hoverRim);
      } else if (h.sameSection) {
        // 同じ区分の中へ：この部屋と同系の、行き先の部屋の色の縁（少し暗い）
        obj.frames.push(ringMesh(f, uv, rimOuter, h.hole, shade(destHex, -0.1), 0.004));
      } else {
        // 別の区分へ：行き先の区分の色の縁（あざやか）と、穴の内側の濃い内縁。白い枠はつけない
        const fr = ringMesh(f, uv, rimOuter, h.hole, shade(destSec, 0.0, 0.03), 0.004, { layer: 1 });
        const dark = ringMesh(f, uv, h.hole + Math.min(0.1, h.border * 0.5), h.hole, SPACE.hatchInner, 0.004, { layer: 2 });
        obj.frames.push(fr, dark);
      }
      for (const fr of obj.frames) { obj.group.add(fr); obj.baseColors.push(fr.material.color.clone()); }
      obj.origColors = obj.baseColors.map((c) => c.clone());
      const bw = clamp(h.border * 0.5, 0.06, 0.16);
      obj.passRing = ringMesh(f, uv, h.hole + bw * 2, h.hole, SPACE.passRing, 0.004, { layer: 3 });
      obj.passRing.visible = false;
      obj.group.add(obj.passRing);
      obj.state = { visitedDest: false, passed: false };
      if (h.tunnel) {
        // 案A：区分の境までの長い筒。手前から境まで、この部屋の色（奥ほど暗く）、境に暗い目地。境の先は行き先の部屋が自分の色で作る
        obj.group.add(tunnelMesh(f, uv, h.hole, h.tunnel.from + 0.002, shade(hex, -0.12), shade(hex, -0.3), { w: 0.04, hex: shade(hex, -0.42) }));
      } else obj.group.add(tunnelMesh(f, uv, h.hole, L.cfg.wall / 2 + 0.002, shade(hex, -0.25), shade(destHex, -0.3)));
      if (see && h.sameSection && f.parts.length) {
        // 案B：仕切りの中の開口は、壁に囲まれていないので、いつも細い縁で位置を示す（行き先の色を明るく）
        const fr = ringMesh(f, uv, h.hole + 0.05, h.hole, new THREE.Color(shade(destHex, 0.06, 0.0)).multiplyScalar(0.7), 0.008, { layer: 1 });
        obj.frames.push(fr); obj.group.add(fr); obj.baseColors.push(fr.material.color.clone()); obj.origColors.push(fr.material.color.clone());
        obj.inPartition = true;
      }
      const pick = new THREE.Mesh(new THREE.PlaneGeometry(h.outer + 0.1, h.outer + 0.1), new THREE.MeshBasicMaterial({ visible: false }));
      pick.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.u), new THREE.Vector3(...f.v), new THREE.Vector3(...f.n)));
      pick.position.set(...toWorld(f, uv, 0.01));
      pick.userData.hatchId = h.id;
      obj.pick = pick;
      obj.group.add(pick);
      obj.worldCenter = toWorld(f, uv, 0);
      // ハッチの4隅（隣の部屋がハッチから見えるかの判定に使う）
      const r = h.hole / 2;
      obj.corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([a, b]) => toWorld(f, [uv[0] + a, uv[1] + b], 0));
      // 開口の奥のふた：行き先の部屋が描かれていないとき（隣の部屋のさらに隣）に、開口が真っ黒に抜けないよう、
      // 行き先の部屋の色（暗め）の面を壁の厚みの奥に置く。行き先が描かれている間は隠す（main.js の cull）
      {
        const off = h.tunnel ? h.tunnel.total : 0.3, pts = obj.corners.map((c) => c.map((v, k) => v + (h.normal[k] || 0) * off));
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([...pts[0], ...pts[1], ...pts[2], ...pts[0], ...pts[2], ...pts[3]], 3));
        obj.plug = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(destHex).multiplyScalar(0.42), side: THREE.DoubleSide }));
        obj.plug.name = 'hatch-plug';
        obj.plug.visible = false;
        obj.group.add(obj.plug);
      }
      group.add(obj.group);
      hatchObjs.set(h.id, obj);
    });
  }
  let frameMesh = null;
  if (frameRects.length) {
    const pos = [];
    for (const { f, rects } of frameRects) {
      const g = frameGeometry(f, rects, L.cfg.wall / 2 + 0.002, SEE.frame);
      pos.push(...g.attributes.position.array); g.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeBoundingSphere();
    frameMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(shade(faceHex.wallX, SEE.frameDl, -0.02)).multiplyScalar(SEE.frameK), side: THREE.DoubleSide }));
    frameMesh.name = 'partition-frame';
    group.add(frameMesh);
  }
  const unit = unitFrameOf(room);
  const unitMesh = unitFrameMesh(unit, unitColorOf(base), faceHex.wallX);
  group.add(unitMesh);
  return { room, group, faces, hatchObjs, faceHex, base, floorMesh, floorPick, frameMesh, see, unit, unitMesh, dressed: false, full: false, texts: [] };
}

/** 部屋の形と文字を捨てる（GPU のバッファ・材質も解放する） */
export function disposeRoom3D(R) {
  undressRoom(R);
  R.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material && !o.material.isShaderMaterial) o.material.dispose(); // 壁の材質は全部屋で共有
  });
  R.group.removeFromParent();
  R.disposed = true;
}

// ---------------------------------------------------------------- 文字の配置（面の中の長方形の当たり判定）
const rectHit = (a, b, pad = 0) => a.u0 < b.u1 + pad && b.u0 < a.u1 + pad && a.v0 < b.v1 + pad && b.v0 < a.v1 + pad;
const rectAt = (cu, cv, w, h) => ({ u0: cu - w / 2, u1: cu + w / 2, v0: cv - h / 2, v1: cv + h / 2 });
const within = (r, b, m = 0) => r.u0 >= b.u0 + m && r.u1 <= b.u1 - m && r.v0 >= b.v0 + m && r.v1 <= b.v1 - m;

/**
 * 文字の向き（面の中）：right・up をワールドのベクトルで。壁は u・v。
 * 床・天井は、見ている水平の向き fw（x か z の軸にそろえた単位ベクトル）で決める：
 * 見下ろしたとき画面の上は前、見上げたとき画面の上は後ろになるので、床は up = fw、天井は up = −fw。
 */
function textFrame(f, fw) {
  if (f.kind === 'wall') return { right: f.u, up: f.v, ru: [1, 0], uu: [0, 1] };
  const up = f.kind === 'floor' ? fw : mul(fw, -1);
  const uu = [Math.round(dot(up, f.u)), Math.round(dot(up, f.v))];
  const right = cross(up, f.n);
  const ru = [Math.round(dot(right, f.u)), Math.round(dot(right, f.v))];
  return { right, up, ru, uu };
}
/** 水平の向きを x か z の軸にそろえる */
export function snapForward(d) {
  return Math.abs(d[0]) > Math.abs(d[2]) ? [Math.sign(d[0]) || 1, 0, 0] : [0, 0, Math.sign(d[2]) || -1];
}
function blockRect(center, w, h, fr) {
  const eu = Math.abs(fr.ru[0]) * w + Math.abs(fr.uu[0]) * h;
  const ev = Math.abs(fr.ru[1]) * w + Math.abs(fr.uu[1]) * h;
  return rectAt(center[0], center[1], eu, ev);
}

/**
 * 入るまで伏せる（作者の決定 2026-12-12「A・B」）：まだ訪れていない部屋の金額と寸法は、行き先ラベルにも、
 * 仕切りや開口の向こうに見える壁の文字にも出さない。main.js が判定の関数を渡す（渡されなければ、すべて見せる）。
 */
let isRevealed = () => true;
export function setRevealCheck(fn) { isRevealed = fn || (() => true); }

/** ハッチの文字：行き先の名前（訪れた部屋なら金額も。別の区分なら区分名、上下なら矢印）。 */
function hatchLabelLines(h, to, maxEm) {
  const lines = [];
  if (h.kind === 'up') lines.push('↑ 上へ');
  if (h.kind === 'down') lines.push('↓ 下へ');
  lines.push(...wrapName(to.name, maxEm, 3));
  if (isRevealed(to.id)) lines.push(formatYen(to.value));
  if (!h.sameSection) lines.push(`別の区分「${to.sectionName}」`);
  return lines;
}

export function hatchFontSize(value) {
  return clamp(0.13 + 0.075 * Math.log10(Math.max(1, value) / 500), 0.12, 0.42);
}
const FLOOR_CEIL = new Set(['1-', '1+']); // facesOf の key：床 '1-'、天井 '1+'

/** まとめた部屋の見出し（R002-02：下限以上の費目を「小さな費目」と呼ばない） */
export function listHeading(room, minOku) {
  const n = room.items.length;
  if (room.absorbed) {
    const others = room.items.filter((it) => it.name !== room.absorbed);
    const small = others.filter((it) => it.value < minOku);
    if (small.length === others.length) return `この部屋に含まれる${n}費目（${others.map((it) => it.name).join('・')}は${formatYen(minOku)}未満のため、${room.absorbed}の部屋に合わせています）`;
    return `この部屋に含まれる${n}費目（部屋が薄くなりすぎるため、${room.absorbed}の部屋に合わせています）`;
  }
  return `この部屋に含まれる${n}費目（${formatYen(minOku)}未満の費目をまとめた部屋）`;
}
export const itemLine = (it) => `${it.name}　${formatAmount(it.value)}`;

/**
 * 部屋の文字を作る。forward：床・天井の文字の向き。full：今の部屋（すべての文字）か、隣の部屋（名前と枠の文字だけ）か。
 * @returns 作り直したら true
 */
export function dressRoom(R, L, forward = [0, 0, -1], full = true) {
  const fw = snapForward(forward);
  if (R.dressed && R.forward.join() === fw.join() && (R.full || !full)) return false;
  if (R.dressed) undressRoom(R);
  R.dressed = true;
  R.full = full;
  R.forward = fw;
  R.texts = [];
  buildTexts(R, L, fw, null, R.texts, full);
  return true;
}

/**
 * 床・天井の文字だけを、見ている向き forward に合わせて作り直す（壁の文字はそのまま）。
 * 新しい文字の準備ができてから古い文字と入れ替える（一瞬消えることがない）。向きが同じなら null。
 * @returns Promise（入れ替えが終わったら解決）| null
 */
export function reorientRoom(R, L, forward) {
  const fw = snapForward(forward);
  if (!R.dressed) { dressRoom(R, L, fw); return Promise.resolve(true); }
  if (R.forward.join() === fw.join()) return null;
  R.forward = fw;
  const old = R.texts.filter((g) => FLOOR_CEIL.has(g.userData.faceKey));
  const fresh = [];
  buildTexts(R, L, fw, FLOOR_CEIL, fresh, R.full);
  for (const g of fresh) g.visible = false;
  R.texts = R.texts.filter((g) => !old.includes(g)).concat(fresh);
  const proms = [];
  for (const g of fresh) g.traverse((o) => { if (o.userData?.synced) proms.push(o.userData.synced); });
  return Promise.all(proms).then(() => {
    for (const g of old) disposeText(g);
    for (const g of fresh) if (R.texts.includes(g)) g.visible = true;
    return true;
  });
}

function disposeText(g) {
  g.traverse((o) => { if (o.isMesh && o.dispose) o.dispose(); });
  g.removeFromParent();
}

/** 文字を作る。keys（面の key の集合）があれば、その面の文字だけ（床・天井の向きの作り直し）。 */
function buildTexts(R, L, fw, keys, out, full) {
  const { room, faces, hatchObjs } = R;
  const want = (f) => !keys || keys.has(f.key);
  const track = (g, f, kind) => { g.userData.isText = true; g.userData.faceKey = f.key; g.userData.kind = kind; out.push(g); return g; };
  const reserved = new Map(faces.map((f) => [f.key, []]));
  const faceBox = (f) => ({ u0: -f.uLen / 2, u1: f.uLen / 2, v0: -f.vLen / 2, v1: f.vLen / 2 });
  const narrow = Math.min(room.inner.max[0] - room.inner.min[0], room.inner.max[2] - room.inner.min[2]);
  const floorF = faces.find((f) => f.kind === 'floor');

  // 0. ハッチの縁の場所は、文字を置かない（隣の部屋でも名前がハッチにかからないように）
  for (const obj of hatchObjs.values()) {
    const o = obj.h.outer + (obj.h.sameSection ? 0 : 0.14);
    reserved.get(obj.face.key).push(rectAt(obj.uv[0], obj.uv[1], o + 0.1, o + 0.1));
  }

  // 1. ハッチの文字（今の部屋だけ）
  if (full) for (const obj of hatchObjs.values()) {
    const { h, face: f, uv, to } = obj;
    if (!want(f)) continue;
    const o = h.outer + (h.sameSection ? 0 : 0.14);
    const a = [0, 0, 0], b = [0, 0, 0];
    a[h.axisIndex] = b[h.axisIndex] = f.c[f.k];
    a[h.other[0]] = h.faceLo[0]; a[h.other[1]] = h.faceLo[1];
    b[h.other[0]] = h.faceHi[0]; b[h.other[1]] = h.faceHi[1];
    const la = toLocal(f, a), lb = toLocal(f, b);
    const shared = { u0: Math.min(la[0], lb[0]), u1: Math.max(la[0], lb[0]), v0: Math.min(la[1], lb[1]), v1: Math.max(la[1], lb[1]) };
    const fr = textFrame(f, fw);
    // 狭い部屋では目の前に来るので小さく。床・天井のハッチの文字は、立った目から近い（床まで1.6m）ので小さく（上限 0.16m）
    let fs = hatchFontSize(to.value) * clamp(narrow / 6, 0.45, 1);
    if (f.kind !== 'wall') fs = Math.min(fs * 0.55, 0.16);
    let placed = null;
    for (let tries = 0; tries < 6 && !placed; tries++, fs *= 0.85) {
      const maxEm = Math.max(5, Math.min(12, ((shared.u1 - shared.u0) * 0.95) / fs));
      const lines = hatchLabelLines(h, to, maxEm);
      const w = Math.max(...lines.map(widthEm)) * fs, ht = lines.length * fs * 1.2;
      const along = (d) => [d[0] * fr.ru[0] + d[1] * fr.uu[0], d[0] * fr.ru[1] + d[1] * fr.uu[1]];
      const gap = 0.12 + fs * 0.2;
      for (const d of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
        const ext = d[0] ? w : ht;
        const off = o / 2 + gap + ext / 2;
        const dv = along(d);
        const c = [uv[0] + dv[0] * off, uv[1] + dv[1] * off];
        const rect = blockRect(c, w, ht, fr);
        if (within(rect, shared, 0.02) && within(rect, faceBox(f), 0.05) && !reserved.get(f.key).some((r) => rectHit(r, rect))) { placed = { c, rect, lines }; break; }
      }
      if (!placed && tries === 5) {
        const dv = along([0, 1]);
        const c = [uv[0] + dv[0] * (o / 2 + gap + ht / 2), uv[1] + dv[1] * (o / 2 + gap + ht / 2)];
        placed = { c, rect: blockRect(c, w, ht, fr), lines, forced: true };
      }
    }
    fs /= 0.85;
    reserved.get(f.key).push(placed.rect);
    const t = makeText({ text: placed.lines.join('\n'), size: fs, color: SPACE.textDark, outline: SPACE.textDarkOutline, outlineWidth: '9%', outlineOpacity: 0.9 });
    const g = placeOnFace(t, toWorld(f, placed.c, 0.02), fr.right, fr.up, f.n);
    g.name = `label ${h.id}`;
    obj.label = t;
    obj.labelGroup = g;
    obj.labelForced = !!placed.forced;
    obj.group.add(track(g, f, 'label'));
    // 案B：仕切り（半透明の面）の上に置いた文字には、暗い下敷きを敷く（向こうの部屋の文字と重なっても読めるように）
    obj.onGlass = !!f.parts?.some((pr) => rectHit(pr, placed.rect));
    if (obj.onGlass) {
      const pw = placed.rect.u1 - placed.rect.u0 + 0.16, ph = placed.rect.v1 - placed.rect.v0 + 0.12;
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), new THREE.MeshBasicMaterial({ color: SPACE.background, transparent: true, opacity: 0.8, depthWrite: false }));
      plate.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.u), new THREE.Vector3(...f.v), new THREE.Vector3(...f.n)));
      plate.position.set(...toWorld(f, [(placed.rect.u0 + placed.rect.u1) / 2, (placed.rect.v0 + placed.rect.v1) / 2], 0.012));
      plate.renderOrder = 3;
      plate.name = 'label-plate';
      g.userData.plate = plate;
      obj.group.add(track(plate, f, 'plate'));
    }
    styleLabel(obj, false);
  }
  // 案B：仕切りの上には、部屋の名前・1兆円の枠の文字・一覧・目盛りを置かない（宙に浮いて、向こうの部屋の文字と重なるので）
  // 仕切り（見通せる面）にも、この部屋の名前は置く（置かないと、仕切りだけの壁の部屋で、いまいる部屋の名前がどこにも出ない）。向こうの部屋の文字は淡くしてある
  // for (const f of faces) for (const pr of f.parts ?? []) reserved.get(f.key).push(pr);

  // 2. 1兆円の立方体の枠に添える文字（床。枠の中、隅の近く）
  const U = R.unit;
  if (U && want(floorF) && TEXTS.unit) {
    const fr = textFrame(floorF, fw);
    const lines = U.text;
    const ext = [U.clip.max[0] - U.clip.min[0], U.clip.max[2] - U.clip.min[2]];
    // 立ったまま読める大きさ（目から数m 先の床）。小さい枠では枠の幅に合わせる
    const F0 = clamp(Math.min(ext[0], ext[1]) * 0.035, 0.09, 0.17);
    const w0 = Math.max(...lines.map(widthEm));
    // 枠の隅から少し内側（隅から 1.2〜3m）に、文字の箱の中心を置く候補
    const cands = (F) => {
      const w = w0 * F, h = 2 * F * 1.25;
      const out2 = [];
      for (const t of [0.5, 0.35, 0.65, 0.25, 0.8]) {
        const x = U.corner[0] + U.dir[0] * clamp(ext[0] * t, 0, ext[0]);
        const z = U.corner[2] + U.dir[1] * clamp(ext[1] * t, 0, ext[1]);
        out2.push(toLocal(floorF, [x, floorF.c[1], z]));
      }
      return out2.map((c) => ({ c, w, h }));
    };
    let got = null;
    for (let F = F0; F >= 0.075 && !got; F *= 0.88) {
      for (const { c, w, h } of cands(F)) {
        const rect = blockRect(c, w + 0.1, h + 0.1, fr);
        if (!within(rect, faceBox(floorF), 0.05) || reserved.get(floorF.key).some((r) => rectHit(r, rect))) continue;
        got = { c, F, rect };
        break;
      }
    }
    // 枠の隅の近くに置けなければ（小さい部屋で床のハッチの文字とぶつかるなど）、床のどこかに小さめに
    for (let F = Math.min(F0, 0.14); F >= 0.065 && !got; F *= 0.88) {
      const w = w0 * F, h = 2 * F * 1.25;
      const eu = Math.abs(fr.ru[0]) * w + Math.abs(fr.uu[0]) * h, ev = Math.abs(fr.ru[1]) * w + Math.abs(fr.uu[1]) * h;
      const su = Math.max(0, (floorF.uLen - eu) / 2 - 0.1), sv = Math.max(0, (floorF.vLen - ev) / 2 - 0.1);
      for (let i = 0; i <= 6 && !got; i++) for (let j = 0; j <= 6 && !got; j++) {
        const c = [su * (j / 3 - 1), sv * (i / 3 - 1)];
        const rect = blockRect(c, w + 0.06, h + 0.06, fr);
        if (!within(rect, faceBox(floorF), 0.03) || reserved.get(floorF.key).some((r) => rectHit(r, rect))) continue;
        got = { c, F, rect };
      }
    }
    // 床に置けなければ（床のハッチとその文字で埋まる小さい部屋）、枠の隅の壁の、目の高さあたりに
    let onFace = floorF, frw = fr;
    if (!got) {
      const eyeV = standEye(room);
      for (const f of faces.filter((x) => x.kind === 'wall' && want(x))) {
        const wfr = textFrame(f, fw);
        for (let F = 0.14; F >= 0.065 && !got; F *= 0.88) {
          const w = w0 * F, h = 2 * F * 1.25;
          const su = Math.max(0, (f.uLen - w) / 2 - 0.1);
          const v0 = eyeV - (room.inner.min[1] + room.inner.max[1]) / 2;
          for (const dv of [0, -0.4, 0.4, -0.8, 0.8]) for (let j = 0; j <= 6 && !got; j++) {
            const c = [su * (j / 3 - 1), clamp(v0 + dv, -f.vLen / 2 + h / 2 + 0.05, f.vLen / 2 - h / 2 - 0.05)];
            const rect = blockRect(c, w + 0.06, h + 0.06, wfr);
            if (!within(rect, faceBox(f), 0.03) || reserved.get(f.key).some((r) => rectHit(r, rect))) continue;
            got = { c, F, rect }; onFace = f; frw = wfr;
          }
        }
        if (got) break;
      }
    }
    if (got) {
      // 控えめに：部屋の色を明るくしただけの色、少し透かす（枠の線と同じ系統の色）
      const t = makeText({ text: lines.join('\n'), size: got.F, color: unitColorOf(R.base, UNIT.textDl), outline: SPACE.textLightOutline, outlineWidth: '8%', outlineOpacity: 0.5, lineHeight: 1.25, opacity: 0.85 });
      t.userData.fixedColor = true; // 枠と同じ系統の色（光で切り替えない）
      t.userData.unitColor = unitColorOf(R.base, UNIT.textDl);
      const g = placeOnFace(t, toWorld(onFace, got.c, 0.02), frw.right, frw.up, onFace.n);
      g.name = 'unit-label';
      R.group.add(track(g, onFace, 'unit'));
      reserved.get(onFace.key).push(got.rect);
    }
  }

  // 3. 高さの目盛り（壁の左端に、10m ごと。低い部屋は 5m・1m ごと）。今の部屋だけ
  const H = room.inner.max[1] - room.inner.min[1];
  const step = H >= 25 ? 10 : H >= 6 ? 5 : 1;
  if (full) for (const f of faces.filter((x) => x.kind === 'wall' && want(x))) {
    for (let y = step; y < H - 0.2; y += step) {
      const fs = clamp(0.1 + y * 0.012, 0.12, 0.45) * clamp(narrow / 4, 0.7, 1);
      const c = [-f.uLen / 2 + 0.12 + fs * 1.5, -f.vLen / 2 + y + fs * 0.7];
      const rect = rectAt(c[0], c[1], fs * 3, fs * 1.2);
      if (reserved.get(f.key).some((r) => rectHit(r, rect))) continue;
      const t = makeText({ text: `${y}m`, size: fs, color: SPACE.textDark, outline: null });
      R.group.add(track(placeOnFace(t, toWorld(f, c, 0.02), f.u, f.v, f.n), f, 'scale'));
      reserved.get(f.key).push(rect);
    }
  }

  function fit(f, fr, sizeOf, Fmax, Fmin, candsOf, pad = 0.1) {
    for (let F = Fmax; F >= Fmin; F *= 0.88) {
      const [w, h] = sizeOf(F);
      for (const c of candsOf(F, w, h)) {
        const rect = blockRect(c, w + pad * 2, h + pad * 2, fr);
        if (!within(rect, faceBox(f), 0.05) || reserved.get(f.key).some((r) => rectHit(r, rect))) continue;
        return { F, c, rect, w, h };
      }
    }
    return null;
  }
  const gridCands = (f, w, h, fr, prefV = 0, prefU = 0) => {
    const eu = Math.abs(fr.ru[0]) * w + Math.abs(fr.uu[0]) * h, ev = Math.abs(fr.ru[1]) * w + Math.abs(fr.uu[1]) * h;
    const su = Math.max(0, (f.uLen - eu) / 2 - 0.15), sv = Math.max(0, (f.vLen - ev) / 2 - 0.15);
    const out2 = [];
    const n = 8;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) out2.push([su * (j / n * 2 - 1), sv * (i / n * 2 - 1)]);
    return out2.sort((p, q) => Math.abs(p[1] - prefV) + Math.abs(p[0] - prefU) * 0.5 - (Math.abs(q[1] - prefV) + Math.abs(q[0] - prefU) * 0.5));
  };
  const eyeY = standEye(room);
  const vEye = eyeY - (room.inner.min[1] + room.inner.max[1]) / 2;

  // 4. まとめた費目の一覧（ハッチの少ない、広い壁）。床・天井だけを作り直すときは触らない。
  //    壁に収まらないときは床にも試す。それでも収まらなければ置かない（内訳は画面の札でいつも読める：main.js の #items）
  const walls = faces.filter((f) => f.kind === 'wall');
  if (!keys && full) {
    R.listFace = null;
    if (room.items && room.items.length) {
      const items = room.items;
      const cols = items.length > 12 ? 2 : 1;
      const per = Math.ceil(items.length / cols);
      const colLines = Array.from({ length: cols }, (_, ci) => items.slice(ci * per, ci * per + per).map(itemLine));
      const head = listHeading(room, L.cfg.minOku);
      const colEm = Math.max(...colLines.flat().map(widthEm));
      // 見出しは長いので2行まで折る
      const headLines = wrapName(head, Math.max(cols * colEm + (cols - 1) * 2, 16), 3);
      const headEm = Math.max(...headLines.map(widthEm)) * 1.05;
      const wEm = Math.max(cols * colEm + (cols - 1) * 2, headEm);
      const hEm = per * 1.25 + headLines.length * 1.3 + 0.6;
      const fr = { right: null, up: null, ru: [1, 0], uu: [0, 1] };
      const free = (f) => f.uLen * f.vLen - reserved.get(f.key).reduce((a, r) => a + (r.u1 - r.u0) * (r.v1 - r.v0), 0);
      let best = null;
      for (const f of [...walls].sort((a, b) => free(b) - free(a))) {
        const viewD = Math.max(1.2, (room.inner.max[f.k] - room.inner.min[f.k]) * 0.7);
        const got = fit(f, fr, (F) => [wEm * F, hEm * F], clamp(viewD * 0.05, 0.08, 0.3), 0.04, (F, w, h) => gridCands(f, w, h, fr, vEye + 0.3));
        if (got && (!best || got.F > best.got.F * 1.15)) best = { f, got };
      }
      if (best) {
        const { f, got } = best;
        R.listFace = { key: f.key, n: f.n };
        const F = got.F;
        const top = got.c[1] + got.h / 2;
        const left = got.c[0] - got.w / 2;
        const ht = makeText({ text: headLines.join('\n'), size: F * 1.05, color: SPACE.textDark, outline: SPACE.textDarkOutline, anchorX: 'left', anchorY: 'top', align: 'left', outlineOpacity: 0.7, lineHeight: 1.25 });
        R.group.add(track(placeOnFace(ht, toWorld(f, [left, top], 0.02), f.u, f.v, f.n), f, 'list'));
        colLines.forEach((lines, ci) => {
          const x0 = left + ci * (colEm + 2) * F;
          const t = makeText({ text: lines.join('\n'), size: F, color: SPACE.textDark, outline: SPACE.textDarkOutline, outlineOpacity: 0.6, align: 'left', anchorX: 'left', anchorY: 'top', lineHeight: 1.25 });
          R.group.add(track(placeOnFace(t, toWorld(f, [x0, top - F * (headLines.length * 1.3 + 0.6)], 0.02), f.u, f.v, f.n), f, 'list'));
        });
        reserved.get(f.key).push(got.rect);
      }
    }
  }

  // 5. 部屋の名前（各面。どの方向を向いても読めるように）
  const info = `${room.sectionName}${room.selfSection ? '' : 'の費目'}　${formatDims(room)}`;
  for (const f of (full || TEXTS.neighborNames) ? faces : []) {
    if (!want(f) || (R.listFace && R.listFace.key === f.key)) continue;
    const fr = textFrame(f, fw);
    let maxF, cands;
    if (f.kind === 'wall') {
      // 大きさ：面の大きさと、その面を見る距離で決める。狭い部屋（見る距離 6m 未満）では、距離に対する割合も小さくする
      const viewD = Math.max(1.2, (room.inner.max[f.k] - room.inner.min[f.k]) * 0.7);
      const k = clamp(0.06 + viewD * 0.017, 0.09, 0.13);
      maxF = clamp(Math.min(f.uLen * 0.16, f.vLen * 0.16, viewD * k), 0.1, 2.6);
      const lift = clamp((5 - viewD) * 0.15, 0, 0.5);
      cands = (F, w, h) => {
        const sv = Math.max(0, (f.vLen - h) / 2 - 0.2);
        return gridCands(f, w, h, fr, clamp(vEye + h / 2 + 0.15 + lift, -sv, sv));
      };
    } else if (f.kind === 'floor') {
      // 床：立った目（床から1.6m）から読める大きさ。足もとではなく数m 先に（視界をふさがない）。上限 0.42m（壁の名前よりずっと小さく）
      maxF = clamp(Math.min(f.uLen, f.vLen) * 0.06, 0.12, 0.42);
      cands = (F, w, h) => gridCands(f, w, h, fr, 0);
    } else {
      const viewD = Math.max(1.2, room.inner.max[1] - eyeY);
      maxF = clamp(Math.min(f.uLen * 0.16, f.vLen * 0.16, viewD * 0.16), 0.1, 2.6);
      cands = (F, w, h) => gridCands(f, w, h, fr, 0);
    }
    // 最初の部屋（予備費＝ちょうど1兆円）は、費目名ではなく「この部屋が 1兆円」を大きく出す（物差しになる金額が主役。費目名は小さく添える）
    const isUnitRoom = room.name === '予備費';
    const shown = isRevealed(room.id);
    const amtText = isUnitRoom ? '1兆円' : shown ? formatYen(room.value) : '？';
    const amtK = isUnitRoom ? 1.15 : 0.62;
    const infoText = isUnitRoom ? (TEXTS.info ? `費目は「予備費」　${formatDims(room)}` : '費目は「予備費」') : !TEXTS.info ? '' : shown ? info : `${room.sectionName}${room.selfSection ? '' : 'の費目'}`;
    let lines = null;
    const sizeOf = (F) => {
      lines = isUnitRoom ? ['この部屋が'] : wrapName(room.name, Math.max(4, (f.uLen * 0.85) / F), 3);
      const w = Math.max(Math.max(...lines.map(widthEm)) * F, widthEm(amtText) * F * amtK, widthEm(infoText) * F * 0.24);
      return [w, lines.length * F * 1.12 + F * amtK * 1.2 + F * 0.24 * 1.6];
    };
    if (isUnitRoom) maxF *= 0.72; // 金額の行が大きいぶん、全体を少し小さくして視界に収める
    const got = fit(f, fr, sizeOf, maxF, Math.min(0.16, maxF * 0.6), cands, F0pad(maxF));
    if (!got) continue;
    sizeOf(got.F);
    const F = got.F, amtF = F * amtK, infoF = Math.max(F * 0.24, f.kind === 'floor' ? 0.09 : 0), top = got.h / 2;
    const g = new THREE.Group();
    const tn = makeText({ text: lines.join('\n'), size: F, color: SPACE.textDark, outline: SPACE.textDarkOutline, outlineWidth: '3%', outlineOpacity: 0.55, anchorY: 'top', lineHeight: 1.12 });
    tn.position.y = top;
    const ta = makeText({ text: amtText, size: amtF, color: SPACE.textDark, outline: SPACE.textDarkOutline, outlineWidth: '3%', outlineOpacity: 0.55, anchorY: 'top' });
    ta.position.y = top - lines.length * F * 1.12 - amtF * 0.05;
    const ti = makeText({ text: infoText, size: infoF, color: SPACE.textDark, outline: null, anchorY: 'top' });
    ti.position.y = top - lines.length * F * 1.12 - amtF * 1.2 - infoF * 0.3;
    g.add(tn, ta); if (infoText) g.add(ti);
    g.name = `name ${f.key}`;
    R.group.add(track(placeOnFace(g, toWorld(f, got.c, 0.03), fr.right, fr.up, f.n), f, 'name'));
    reserved.get(f.key).push(got.rect);
  }
}

const F0pad = (F) => Math.min(0.3, F * 0.15);

/** 部屋の文字を捨てる */
export function undressRoom(R) {
  for (const g of R.texts ?? []) disposeText(g);
  for (const obj of R.hatchObjs.values()) { obj.label = null; obj.labelGroup = null; }
  R.texts = [];
  R.dressed = false;
  R.full = false;
}

// ---------------------------------------------------------------- 光に合わせた文字・縁の色
const LIGHT_TEXT = SPACE.textLight, DARK_OUTLINE = SPACE.textLightOutline;
/**
 * 部屋の文字の色を、置いた位置の明るさに合わせる。暗い所（明るさ 0.6 未満）は明るい文字と暗い縁取り。
 * lights：今の部屋の光源（hatchLights）。null は隣の部屋（明るい）。ハッチの縁には天井の光（A）の明るさを掛ける。
 */
export function applyRoomLight(R, lights) {
  const room = R.room;
  const wp = new THREE.Vector3();
  const faceRGB = new Map(R.faces.map((f) => [f.key, rgbOf(f.hex)]));
  const faceN = new Map(R.faces.map((f) => [f.key, f.n]));
  const DARK = rgbOf(SPACE.textDark), LIGHT = rgbOf(LIGHT_TEXT);
  /** 文字の置き場所の面の色（面の色 × 光）。sRGB の 0〜1 */
  const surfaceAt = (p, key) => { const E = lightAtCPU(room, p, faceN.get(key) ?? [0, 0, 1], lights); return (faceRGB.get(key) ?? [0.5, 0.5, 0.5]).map((v) => Math.min(1, v * E)); };
  /** 明るい文字と暗い文字のうち、面との明るさの差（コントラスト比）が大きいほう。opacity は文字の不透明度 */
  const choose = (surf, opacity = 1) => {
    const mix = (t) => t.map((v, i) => v * opacity + surf[i] * (1 - opacity));
    const cl = contrastRatio(mix(LIGHT), surf), cd = contrastRatio(mix(DARK), surf);
    return cl >= cd ? { dark: true, contrast: cl } : { dark: false, contrast: cd };
  };
  let dark = 0, total = 0, minContrast = Infinity, worst = null;
  for (const g of R.texts ?? []) {
    if (g.userData.kind === 'label' || g.userData.kind === 'plate') continue; // ハッチの文字は styleLabel で
    g.getWorldPosition(wp);
    const surf = surfaceAt(wp.toArray(), g.userData.faceKey);
    const fixed = g.userData.kind === 'unit';
    const op = 1;
    const ch = fixed ? { dark: true, contrast: contrastRatio(rgbOf(unitColorOf(R.base, UNIT.textDl)), surf) } : choose(surf, op);
    total++; if (ch.dark) dark++;
    if (ch.contrast < minContrast) { minContrast = ch.contrast; worst = { kind: g.userData.kind, face: g.userData.faceKey }; }
    g.userData.dark = ch.dark; g.userData.contrast = ch.contrast;
    g.traverse((o) => {
      if (!o.isMesh || o.text === undefined || o.userData.fixedColor) return;
      o.userData.c0 ??= { color: o.color, outlineColor: o.outlineColor, outlineOpacity: o.outlineOpacity };
      if (ch.dark) { o.color = LIGHT_TEXT; o.outlineColor = DARK_OUTLINE; o.outlineOpacity = 0.55; }
      else { o.color = o.userData.c0.color; o.outlineColor = o.userData.c0.outlineColor; o.outlineOpacity = o.userData.c0.outlineOpacity; }
    });
    // 案B：同じ区分のほかの部屋（仕切りの向こう）の文字は薄く（今いる部屋の文字と重なっても、今の部屋の文字が読めるように）
    if (R.dim != null || g.userData.wasDim) g.traverse((o) => {
      if (!o.isMesh || o.text === undefined) return;
      o.userData.fill0 ??= o.fillOpacity ?? 1;
      if (o.userData.fixedColor) o.userData.out0 ??= o.outlineOpacity;
      o.fillOpacity = o.userData.fill0 * (R.dim ?? 1);
      o.outlineOpacity = (o.userData.fixedColor ? o.userData.out0 : o.outlineOpacity) * (R.dim ?? 1);
    });
    g.userData.wasDim = R.dim != null;
  }
  for (const obj of R.hatchObjs.values()) {
    // 縁は、穴から漏れる光で自分も光って見える：暗い部屋でも縁の色が沈まないよう、下限をおく
    obj.lightK = clamp(topLightCPU(room, obj.worldCenter, obj.face.n) + 0.25, RIM_MIN, 1.15);
    if (obj.labelGroup && obj.onGlass) {
      // 暗い下敷きの上：明るい文字
      obj.dark = true; obj.contrast = contrastRatio(rgbOf(LIGHT_TEXT), rgbOf(SPACE.background));
    } else if (obj.labelGroup) {
      const ch = choose(surfaceAt(obj.labelGroup.getWorldPosition(wp).toArray(), obj.face.key));
      obj.dark = ch.dark; obj.contrast = ch.contrast;
      if (ch.contrast < minContrast) { minContrast = ch.contrast; worst = { kind: 'label', hatch: obj.h.id }; }
    } else obj.dark = false;
    highlightHatch(obj, !!obj.on);
  }
  R.lightStats = { texts: total, darkTexts: dark, minContrast, worst };
  return R.lightStats;
}

// ---------------------------------------------------------------- ハッチの状態（訪れた部屋へのハッチ、通ったハッチ）と強調
const GRAY = new THREE.Color(SPACE.visitedGray);
/** 縁の明るさの下限（光 k）。強調したとき、縁の色をどれだけ明るくするか（OKLCH の L・C の増分、L の上限＝白っぽくならないように） */
const RIM_MIN = 0.8;
export const HILITE = { dl: 0.2, dc: 0.04, lMax: 0.8, glow: 2.4 };
const hiliteColor = (c) => {
  const o = hexToOklch('#' + c.getHexString());
  return new THREE.Color(oklchToHex({ l: Math.min(HILITE.lMax, o.l + HILITE.dl), c: o.c + HILITE.dc, h: o.h }));
};
/**
 * まだ訪れていない部屋へのハッチ：もとの色（あざやか）。
 * 訪れた部屋へのハッチ：縁の色を灰色に寄せ、行き先の文字も灰色に。
 * 通ったハッチ（この部屋とその部屋の間を行き来した）：さらに穴の内側に朱色の帯（外から見た道筋と同じ色）。
 */
export function setHatchState(obj, { visitedDest = false, passed = false } = {}) {
  obj.state = { visitedDest, passed };
  obj.baseColors = obj.origColors.map((c) => {
    const o = c.clone();
    if (visitedDest) { const l = o.r * 0.3 + o.g * 0.59 + o.b * 0.11; o.lerp(new THREE.Color(l, l, l), 0.75).lerp(GRAY, 0.5).multiplyScalar(0.72); } // 灰色の縁。縁の下限の明るさ（RIM_MIN）で白っぽく見えないよう少し落とす
    return o;
  });
  obj.passRing.visible = passed;
  highlightHatch(obj, !!obj.on);
}
/**
 * ハッチを強調する（選んでいる・カーソルが重なっている）。白い枠は使わない：
 * 縁の色（行き先の色）を明るく・あざやかにし（色相は変えない）、そのハッチの漏れ光を強める（main.js の highlight が光の強さを上げる）。
 * 行き先の文字は一回り大きく、面との明るさの差が最大の色になり、行き先の札が出る。色の違いだけに頼らない。
 */
export function highlightHatch(obj, on) {
  obj.on = on;
  if (obj.hoverRim) obj.hoverRim.visible = !!on;
  obj.frames.forEach((fr, i) => {
    fr.material.color.copy(obj.baseColors[i]);
    if (i === 0) { // 縁（内縁の濃い線はそのまま）
      fr.material.color.multiplyScalar(obj.lightK ?? 1);
      if (on) fr.material.color.copy(hiliteColor(obj.baseColors[0])).multiplyScalar(Math.max(1, obj.lightK ?? 1));
    }
  });
  styleLabel(obj, on);
}
/** ハッチの文字の色（選んでいるとき on）。暗い所（obj.dark）では明るい文字 */
export function styleLabel(obj, on) {
  const t = obj.label;
  if (!t) return;
  t.userData.hatchLabel = true;
  const v = obj.state?.visitedDest;
  if (on) {
    // 選んでいる：一回り大きく、面との明るさの差が最大の色（暗い所は明るい文字、明るい所は暗い文字）
    if (obj.dark) { t.color = 0xffffff; t.outlineColor = DARK_OUTLINE; } else { t.color = 0x000000; t.outlineColor = SPACE.textDarkOutline; }
    t.outlineOpacity = 1;
  } else if (obj.dark) { t.color = v ? 0xa3a8b2 : LIGHT_TEXT; t.outlineColor = DARK_OUTLINE; t.outlineOpacity = 0.6; }
  else { t.color = v ? 0x5f6672 : SPACE.textDark; t.outlineColor = SPACE.textDarkOutline; t.outlineOpacity = v ? 0.6 : 0.9; }
  t.fontSize = t.userData.fs0 ?? (t.userData.fs0 = t.fontSize);
  if (on) t.fontSize = t.userData.fs0 * 1.15;
  t.userData.oo = t.outlineOpacity;
  fadeLabel(obj, obj.labelK ?? 1);
}
/** 行き先ラベルの濃さ（0〜1）。近づくか選ぶと出る */
export function fadeLabel(obj, k) {
  const t = obj.label;
  if (!t) return;
  obj.labelK = k;
  t.fillOpacity = k;
  t.outlineOpacity = (t.userData.oo ?? 0.9) * k;
  if (obj.labelGroup) obj.labelGroup.visible = k > 0.02;
  const plate = obj.labelGroup?.userData.plate;
  if (plate) { plate.visible = k > 0.02; plate.material.opacity = 0.8 * k; }
}
