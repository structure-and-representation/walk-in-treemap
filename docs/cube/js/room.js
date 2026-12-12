// 部屋の中の見え方：壁・床・天井（目盛りつき）、ハッチ（縁・壁の厚みの筒・選ぶための面）、部屋の名前、ハッチの行き先の文字。
// 形（面・ハッチ）は最初に全部屋ぶん作り、文字は部屋が見えるようになったときに作る（dressRoom）。
import * as THREE from 'three';
import { formatYen } from '../../js/format.js';
import { hexToOklch, oklchToHex, roomColor, sectionColor } from '../../js/palette.js';
import { formatDims } from './layout3d.js';
import { standEye } from './motion.js';
import { makeText, placeOnFace, wrapName, widthEm } from './text3d.js';

const UP = [0, 1, 0];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, s) => a.map((v) => v * s);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const shade = (hex, dl, dc = 0) => { const o = hexToOklch(hex); return oklchToHex({ l: o.l + dl, c: Math.max(0, o.c + dc), h: o.h }); };

/** 色の表：部屋の基調色（区分の色を、同じ区分の中で明度を少しずつ変えたもの）。 */
export function roomColors(L) {
  const out = {};
  for (const r of L.rooms) {
    const base = sectionColor(r.sectionName, L.sections.find((s) => s.id === r.sectionId).index);
    out[r.id] = roomColor(base, r.variant % 4, 'room');
  }
  return out;
}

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

// ---------------------------------------------------------------- 壁の材質（目盛り：1m の細線、10m の太線。角を少し暗く。遠くを少しかすませる）
export function makeWallMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uFog: { value: new THREE.Color(0xf2f0ea) }, uFogDist: { value: 90 }, uDim: { value: 1 } },
    vertexShader: /* glsl */`
      attribute vec3 color; attribute vec2 aGrid; attribute vec2 aExt;
      varying vec3 vColor; varying vec2 vGrid; varying vec2 vExt; varying float vDist;
      void main() {
        vColor = color; vGrid = aGrid; vExt = aExt;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uFog; uniform float uFogDist; uniform float uDim;
      varying vec3 vColor; varying vec2 vGrid; varying vec2 vExt; varying float vDist;
      float lines(vec2 g, float stepM, float hw) {
        vec2 d = abs(fract(g / stepM + 0.5) - 0.5) * stepM;
        vec2 fw = fwidth(g);
        vec2 a = 1.0 - smoothstep(vec2(hw) - fw * 0.5, vec2(hw) + fw, d);
        return max(a.x, a.y);
      }
      void main() {
        vec2 fw = fwidth(vGrid);
        float f = max(fw.x, fw.y);
        float l1 = lines(vGrid, 1.0, 0.012) * (1.0 - smoothstep(0.035, 0.16, f));
        float l10 = lines(vGrid, 10.0, 0.06);
        float e = min(min(vGrid.x, vExt.x - vGrid.x), min(vGrid.y, vExt.y - vGrid.y));
        float edge = 1.0 - smoothstep(0.0, 1.2, e);
        vec3 c = vColor * (1.0 - 0.16 * l1);
        c = mix(c, vColor * 0.5, l10 * 0.85);
        c *= 1.0 - 0.12 * edge;
        float fog = 1.0 - exp(-vDist / uFogDist);
        c = mix(c, uFog, fog * 0.28);
        gl_FragColor = vec4(c * uDim, 1.0);
      }`,
    side: THREE.FrontSide,
  });
}

/** 穴のあいた面（ShapeGeometry）。属性 color・aGrid（部屋の隅からの m）・aExt（面の大きさ）をつける。 */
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
  const [i0, i1] = [0, 1, 2].filter((k) => k !== f.k);
  const m = room.inner.min, M = room.inner.max;
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) {
    const p = toWorld(f, [pos.getX(i), pos.getY(i)]);
    world.set(p, i * 3);
    grid[i * 2] = p[i0] - m[i0]; grid[i * 2 + 1] = p[i1] - m[i1];
    ext[i * 2] = M[i0] - m[i0]; ext[i * 2 + 1] = M[i1] - m[i1];
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('position', new THREE.BufferAttribute(world, 3));
  g.setAttribute('aGrid', new THREE.BufferAttribute(grid, 2));
  g.setAttribute('aExt', new THREE.BufferAttribute(ext, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, material);
  mesh.name = `face ${f.key}`;
  return mesh;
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
function tunnelMesh(f, uv, hole, depth, hexNear, hexFar) {
  const r = hole / 2;
  const pos = [], col = [];
  const cn = new THREE.Color(hexNear), cf = new THREE.Color(hexFar);
  const corners = [[-r, -r], [r, -r], [r, r], [-r, r]];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const pa0 = toWorld(f, [uv[0] + a[0], uv[1] + a[1]], 0), pb0 = toWorld(f, [uv[0] + b[0], uv[1] + b[1]], 0);
    const pa1 = toWorld(f, [uv[0] + a[0], uv[1] + a[1]], -depth), pb1 = toWorld(f, [uv[0] + b[0], uv[1] + b[1]], -depth);
    // 2つの三角形（内側から見える向き：両面で描く）
    for (const [p, c] of [[pa0, cn], [pb0, cn], [pb1, cf], [pa0, cn], [pb1, cf], [pa1, cf]]) { pos.push(...p); col.push(c.r, c.g, c.b); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

/**
 * 全部屋の形を作る。
 * @returns Map(roomId → { room, group, faces, hatchObjs: Map(hatchId → obj), dressed: false })
 */
export function buildRooms3D(L, colors, material) {
  const out = new Map();
  for (const room of L.rooms) {
    const group = new THREE.Group();
    group.name = room.id;
    group.visible = false;
    const faces = facesOf(room);
    const base = colors[room.id];
    const faceHex = { floor: shade(base, -0.17), ceiling: shade(base, 0.07, -0.01), wallX: shade(base, -0.02), wallZ: shade(base, -0.075) };
    const hatchObjs = new Map();
    let floorMesh = null;
    for (const f of faces) {
      const hs = room.hatches.filter((h) => faceOfHatch([f], h));
      const holes = hs.map((h) => ({ uv: toLocal(f, [...h.center.slice(0, f.k), f.c[f.k], ...h.center.slice(f.k + 1)]), size: h.hole }));
      const hex = f.kind === 'wall' ? (f.k === 0 ? faceHex.wallX : faceHex.wallZ) : faceHex[f.kind];
      f.hex = hex;
      const fm = faceMesh(room, f, holes, hex, material);
      if (f.kind === 'floor') floorMesh = fm;
      group.add(fm);
      hs.forEach((h, i) => {
        const uv = holes[i].uv;
        const to = L.byId.get(h.to);
        const destHex = colors[h.to];
        const destSec = sectionColor(to.sectionName);
        const obj = { h, face: f, uv, to, group: new THREE.Group(), frames: [], baseColors: [] };
        obj.group.name = `hatch ${h.id}`;
        if (h.sameSection) {
          const fr = ringMesh(f, uv, h.outer, h.hole, shade(destHex, -0.2), 0.004);
          obj.frames.push(fr);
        } else {
          // 別の区分へ：行き先の区分の色の縁を、白い外枠と濃い内枠ではさむ（二重の縁）
          const white = ringMesh(f, uv, h.outer + 0.14, h.outer, '#ffffff', 0.004, { layer: 0 });
          const fr = ringMesh(f, uv, h.outer, h.hole, shade(destSec, -0.04, 0.03), 0.004, { layer: 1 });
          const dark = ringMesh(f, uv, h.hole + Math.min(0.1, h.border * 0.5), h.hole, '#2a2f3a', 0.004, { layer: 2 });
          obj.frames.push(white, fr, dark);
        }
        for (const fr of obj.frames) { obj.group.add(fr); obj.baseColors.push(fr.material.color.clone()); }
        obj.origColors = obj.baseColors.map((c) => c.clone());
        // 通ったハッチの印：穴のすぐ内側の朱色の帯（外から見た「たどった道筋」と同じ色）。はじめは隠す
        const bw = clamp(h.border * 0.5, 0.06, 0.16);
        obj.passRing = ringMesh(f, uv, h.hole + bw * 2, h.hole, '#ff5a36', 0.004, { layer: 3 });
        obj.passRing.visible = false;
        obj.group.add(obj.passRing);
        obj.state = { visitedDest: false, passed: false };
        obj.group.add(tunnelMesh(f, uv, h.hole, L.cfg.wall / 2 + 0.002, shade(hex, -0.25), shade(destHex, -0.3)));
        // 選ぶための面（見えない。縁の外まで）
        const pick = new THREE.Mesh(new THREE.PlaneGeometry(h.outer + 0.1, h.outer + 0.1), new THREE.MeshBasicMaterial({ visible: false }));
        pick.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.u), new THREE.Vector3(...f.v), new THREE.Vector3(...f.n)));
        pick.position.set(...toWorld(f, uv, 0.01));
        pick.userData.hatchId = h.id;
        obj.pick = pick;
        obj.group.add(pick);
        obj.worldCenter = toWorld(f, uv, 0);
        group.add(obj.group);
        hatchObjs.set(h.id, obj);
      });
    }
    out.set(room.id, { room, group, faces, hatchObjs, faceHex, floorMesh, dressed: false });
  }
  return out;
}

// ---------------------------------------------------------------- 文字の配置（面の中の長方形の当たり判定）
const rectHit = (a, b, pad = 0) => a.u0 < b.u1 + pad && b.u0 < a.u1 + pad && a.v0 < b.v1 + pad && b.v0 < a.v1 + pad;
const rectAt = (cu, cv, w, h) => ({ u0: cu - w / 2, u1: cu + w / 2, v0: cv - h / 2, v1: cv + h / 2 });
const within = (r, b, m = 0) => r.u0 >= b.u0 + m && r.u1 <= b.u1 - m && r.v0 >= b.v0 + m && r.v1 <= b.v1 - m;

/**
 * 文字の向き（面の中）：right・up をワールドのベクトルで。壁は u・v。
 * 床・天井は、部屋に入ったときの前の向き fw（水平、x か z の軸にそろえた単位ベクトル）で決める：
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
/** 文字の箱（文字の向きで w×h）を面の座標の長方形に */
function blockRect(center, w, h, fr) {
  const eu = Math.abs(fr.ru[0]) * w + Math.abs(fr.uu[0]) * h;
  const ev = Math.abs(fr.ru[1]) * w + Math.abs(fr.uu[1]) * h;
  return rectAt(center[0], center[1], eu, ev);
}

/** ハッチの文字：行き先の名前と金額（別の区分なら区分名、上下なら矢印）。 */
function hatchLabelLines(h, to, maxEm) {
  const lines = [];
  if (h.kind === 'up') lines.push('↑ 上へ');
  if (h.kind === 'down') lines.push('↓ 下へ');
  lines.push(...wrapName(to.name, maxEm, 3));
  lines.push(formatYen(to.value));
  if (!h.sameSection) lines.push(`別の区分「${to.sectionName}」`);
  return lines;
}

export function hatchFontSize(value) {
  return clamp(0.13 + 0.075 * Math.log10(Math.max(1, value) / 500), 0.12, 0.42);
}
const FLOOR_CEIL = new Set(['1-', '1+']); // facesOf の key：床 '1-'、天井 '1+'

/**
 * 部屋の文字を作る（部屋の名前・金額・区分・寸法を各面に、ハッチの行き先、高さの目盛り、まとめた費目の一覧）。
 * forward：床・天井の文字の向き（見ている水平の向き。x か z の軸にそろえる）。
 */
export function dressRoom(R, L, forward = [0, 0, -1]) {
  const fw = snapForward(forward);
  if (R.dressed && R.forward.join() === fw.join()) return false;
  if (R.dressed) undressRoom(R);
  R.dressed = true;
  R.forward = fw;
  R.texts = [];
  buildTexts(R, L, fw, null, R.texts);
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
  buildTexts(R, L, fw, FLOOR_CEIL, fresh);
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
function buildTexts(R, L, fw, keys, out) {
  const { room, faces, hatchObjs } = R;
  const want = (f) => !keys || keys.has(f.key);
  const track = (g, f) => { g.userData.isText = true; g.userData.faceKey = f.key; out.push(g); return g; };
  const reserved = new Map(faces.map((f) => [f.key, []]));
  const faceBox = (f) => ({ u0: -f.uLen / 2, u1: f.uLen / 2, v0: -f.vLen / 2, v1: f.vLen / 2 });
  // 部屋の水平の狭さ（狭い部屋では、文字がすぐ目の前に来るので小さく）
  const narrow = Math.min(room.inner.max[0] - room.inner.min[0], room.inner.max[2] - room.inner.min[2]);

  // 1. ハッチの縁と文字
  for (const obj of hatchObjs.values()) {
    const { h, face: f, uv, to } = obj;
    if (!want(f)) continue;
    const o = h.outer + (h.sameSection ? 0 : 0.14);
    reserved.get(f.key).push(rectAt(uv[0], uv[1], o + 0.1, o + 0.1));
    const a = [0, 0, 0], b = [0, 0, 0];
    a[h.axisIndex] = b[h.axisIndex] = f.c[f.k];
    a[h.other[0]] = h.faceLo[0]; a[h.other[1]] = h.faceLo[1];
    b[h.other[0]] = h.faceHi[0]; b[h.other[1]] = h.faceHi[1];
    const la = toLocal(f, a), lb = toLocal(f, b);
    const shared = { u0: Math.min(la[0], lb[0]), u1: Math.max(la[0], lb[0]), v0: Math.min(la[1], lb[1]), v1: Math.max(la[1], lb[1]) };
    const fr = textFrame(f, fw);
    // 狭い部屋では目の前に来るので小さく。床・天井のハッチの文字は、立った目から近い（床まで1.6m）ので小さめに
    let fs = hatchFontSize(to.value) * clamp(narrow / 6, 0.45, 1) * (f.kind === 'wall' ? 1 : 0.62);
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
    const t = makeText({ text: placed.lines.join('\n'), size: fs, color: 0x1b2430, outline: 0xffffff, outlineWidth: '9%', outlineOpacity: 0.9 });
    const g = placeOnFace(t, toWorld(f, placed.c, 0.02), fr.right, fr.up, f.n);
    g.name = `label ${h.id}`;
    obj.label = t;
    obj.labelGroup = g;
    obj.labelForced = !!placed.forced;
    obj.group.add(track(g, f));
    styleLabel(obj, false);
  }

  // 2. 高さの目盛り（壁の左端に、10m ごと。低い部屋は 5m・1m ごと）
  const H = room.inner.max[1] - room.inner.min[1];
  const step = H >= 25 ? 10 : H >= 6 ? 5 : 1;
  for (const f of faces.filter((x) => x.kind === 'wall' && want(x))) {
    for (let y = step; y < H - 0.2; y += step) {
      const fs = clamp(0.1 + y * 0.012, 0.12, 0.45) * clamp(narrow / 4, 0.7, 1);
      const c = [-f.uLen / 2 + 0.12 + fs * 1.5, -f.vLen / 2 + y + fs * 0.7];
      const rect = rectAt(c[0], c[1], fs * 3, fs * 1.2);
      if (reserved.get(f.key).some((r) => rectHit(r, rect))) continue;
      const t = makeText({ text: `${y}m`, size: fs, color: 0x1b2430, outline: null, opacity: 0.75 });
      R.group.add(track(placeOnFace(t, toWorld(f, c, 0.02), f.u, f.v, f.n), f));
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
  const gridCands = (f, w, h, fr, prefV = 0) => {
    const eu = Math.abs(fr.ru[0]) * w + Math.abs(fr.uu[0]) * h, ev = Math.abs(fr.ru[1]) * w + Math.abs(fr.uu[1]) * h;
    const su = Math.max(0, (f.uLen - eu) / 2 - 0.15), sv = Math.max(0, (f.vLen - ev) / 2 - 0.15);
    const out2 = [];
    const n = 8;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) out2.push([su * (j / n * 2 - 1), sv * (i / n * 2 - 1)]);
    return out2.sort((p, q) => Math.abs(p[1] - prefV) + Math.abs(p[0]) * 0.5 - (Math.abs(q[1] - prefV) + Math.abs(q[0]) * 0.5));
  };
  const eyeY = standEye(room);
  const vEye = eyeY - (room.inner.min[1] + room.inner.max[1]) / 2;

  // 3. まとめた費目の一覧（ハッチの少ない、広い壁）。床・天井だけを作り直すときは触らない
  const walls = faces.filter((f) => f.kind === 'wall');
  if (!keys) {
    R.listFace = null;
    if (room.items && room.items.length) {
      const items = room.items;
      const cols = items.length > 12 ? 2 : 1;
      const per = Math.ceil(items.length / cols);
      const colLines = Array.from({ length: cols }, (_, ci) => items.slice(ci * per, ci * per + per).map((it) => `${it.name}　${formatYen(it.value)}`));
      const head = room.absorbed ? 'この部屋に含まれる費目（小さな費目は部屋にならないため、まとめています）' : `この部屋に含まれる${items.length}費目（小さな費目をまとめた部屋）`;
      const colEm = Math.max(...colLines.flat().map(widthEm));
      const wEm = Math.max(cols * colEm + (cols - 1) * 2, widthEm(head) * 1.05);
      const hEm = (per * 1.25 + 1.8);
      const fr = { right: null, up: null, ru: [1, 0], uu: [0, 1] };
      const free = (f) => f.uLen * f.vLen - reserved.get(f.key).reduce((a, r) => a + (r.u1 - r.u0) * (r.v1 - r.v0), 0);
      let best = null;
      for (const f of [...walls].sort((a, b) => free(b) - free(a))) {
        const viewD = Math.max(1.2, (room.inner.max[f.k] - room.inner.min[f.k]) * 0.7);
        const got = fit(f, fr, (F) => [wEm * F, hEm * F], clamp(viewD * 0.05, 0.08, 0.3), 0.05, (F, w, h) => gridCands(f, w, h, fr, vEye + 0.3));
        if (got && (!best || got.F > best.got.F * 1.15)) best = { f, got };
      }
      if (best) {
        const { f, got } = best;
        R.listFace = { key: f.key, n: f.n };
        const F = got.F;
        const top = got.c[1] + got.h / 2;
        const left = got.c[0] - got.w / 2;
        const ht = makeText({ text: head, size: F * 1.05, color: 0x1b2430, outline: 0xffffff, anchorX: 'left', anchorY: 'top', align: 'left', outlineOpacity: 0.7 });
        R.group.add(track(placeOnFace(ht, toWorld(f, [left, top], 0.02), f.u, f.v, f.n), f));
        colLines.forEach((lines, ci) => {
          const x0 = left + ci * (colEm + 2) * F;
          const t = makeText({ text: lines.join('\n'), size: F, color: 0x1b2430, outline: 0xffffff, outlineOpacity: 0.6, align: 'left', anchorX: 'left', anchorY: 'top', lineHeight: 1.25 });
          R.group.add(track(placeOnFace(t, toWorld(f, [x0, top - F * 1.8], 0.02), f.u, f.v, f.n), f));
        });
        reserved.get(f.key).push(got.rect);
      }
    }
  }

  // 4. 部屋の名前（各面。どの方向を向いても読めるように）
  const info = `${room.sectionName}${room.selfSection ? '' : 'の費目'}　${formatDims(room)}`;
  for (const f of faces) {
    if (!want(f) || (R.listFace && R.listFace.key === f.key)) continue;
    const fr = textFrame(f, fw);
    // 大きさ：面の大きさと、その面を見る距離で決める。狭い部屋（見る距離 6m 未満）では、距離に対する割合も小さくする
    // （2m 角の部屋で壁の名前が視野をふさがないように）
    const viewD = f.kind === 'wall' ? Math.max(1.2, (room.inner.max[f.k] - room.inner.min[f.k]) * 0.7)
      : Math.max(f.kind === 'floor' ? 2.5 : 1.2, f.kind === 'floor' ? eyeY - room.inner.min[1] : room.inner.max[1] - eyeY); // 床は歩きながら数m 先を見るので 2.5m として
    const k = f.kind === 'wall' ? clamp(0.06 + viewD * 0.017, 0.09, 0.13) : 0.16;
    const maxF = clamp(Math.min(f.uLen * 0.16, f.vLen * 0.16, viewD * k), 0.1, 2.6);
    let lines = null;
    const sizeOf = (F) => {
      lines = wrapName(room.name, Math.max(4, (f.uLen * 0.85) / F), 3);
      const w = Math.max(Math.max(...lines.map(widthEm)) * F, widthEm(formatYen(room.value)) * F * 0.62, widthEm(info) * F * 0.24);
      return [w, lines.length * F * 1.12 + F * 0.62 * 1.2 + F * 0.24 * 1.6];
    };
    // 壁では下端を目の高さより少し上に（狭い部屋ではさらに上へ寄せ、正面の視野をあける）
    const lift = clamp((5 - viewD) * 0.15, 0, 0.5);
    const cands = (F, w, h) => {
      if (f.kind !== 'wall') return gridCands(f, w, h, fr, 0);
      const sv = Math.max(0, (f.vLen - h) / 2 - 0.2);
      const wantV = clamp(vEye + h / 2 + 0.15 + lift, -sv, sv);
      return gridCands(f, w, h, fr, wantV);
    };
    const got = fit(f, fr, sizeOf, maxF, Math.min(0.16, maxF * 0.6), cands, F0pad(maxF));
    if (!got) continue;
    sizeOf(got.F);
    const F = got.F, amtF = F * 0.62, infoF = F * 0.24, top = got.h / 2;
    const g = new THREE.Group();
    const tn = makeText({ text: lines.join('\n'), size: F, color: 0x161b24, outline: 0xffffff, outlineWidth: '3%', outlineOpacity: 0.55, anchorY: 'top', lineHeight: 1.12 });
    tn.position.y = top;
    const ta = makeText({ text: formatYen(room.value), size: amtF, color: 0x161b24, outline: 0xffffff, outlineWidth: '3%', outlineOpacity: 0.55, anchorY: 'top' });
    ta.position.y = top - lines.length * F * 1.12 - amtF * 0.05;
    const ti = makeText({ text: info, size: infoF, color: 0x2a303c, outline: null, anchorY: 'top' });
    ti.position.y = top - lines.length * F * 1.12 - amtF * 1.2 - infoF * 0.3;
    g.add(tn, ta, ti);
    g.name = `name ${f.key}`;
    R.group.add(track(placeOnFace(g, toWorld(f, got.c, 0.03), fr.right, fr.up, f.n), f));
    reserved.get(f.key).push(got.rect);
  }
}

const F0pad = (F) => Math.min(0.3, F * 0.15);

/** 部屋の文字を捨てる（向きを変えて作り直すとき） */
export function undressRoom(R) {
  for (const g of R.texts ?? []) disposeText(g);
  for (const obj of R.hatchObjs.values()) { obj.label = null; obj.labelGroup = null; }
  R.texts = [];
  R.dressed = false;
}

// ---------------------------------------------------------------- ハッチの状態（訪れた部屋へのハッチ、通ったハッチ）
const GRAY = new THREE.Color(0xc9ccd2);
/**
 * まだ訪れていない部屋へのハッチ：もとの色（あざやか）。
 * 訪れた部屋へのハッチ：縁の色を灰色に寄せ、行き先の文字も灰色に。
 * 通ったハッチ（この部屋とその部屋の間を行き来した）：さらに穴の内側に朱色の帯（外から見た道筋と同じ色）。
 */
export function setHatchState(obj, { visitedDest = false, passed = false } = {}) {
  obj.state = { visitedDest, passed };
  obj.baseColors = obj.origColors.map((c) => {
    const o = c.clone();
    if (visitedDest) { const l = o.r * 0.3 + o.g * 0.59 + o.b * 0.11; o.lerp(new THREE.Color(l, l, l), 0.75).lerp(GRAY, 0.5); }
    return o;
  });
  obj.frames.forEach((fr, i) => fr.material.color.copy(obj.baseColors[i]));
  obj.passRing.visible = passed;
  styleLabel(obj, false);
}
/** ハッチの文字の色（選んでいるとき on） */
export function styleLabel(obj, on) {
  const t = obj.label;
  if (!t) return;
  const v = obj.state?.visitedDest;
  t.color = on ? 0x000000 : v ? 0x5f6672 : (obj.h.sameSection ? 0x1b2430 : 0x14181f);
  t.outlineColor = on ? 0xffe27a : 0xffffff;
  t.outlineOpacity = on ? 1 : v ? 0.6 : 0.9;
  t.fontSize = t.userData.fs0 ?? (t.userData.fs0 = t.fontSize);
  if (on) t.fontSize = t.userData.fs0 * 1.15;
}
