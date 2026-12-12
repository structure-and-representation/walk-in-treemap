// 移動：ハッチへ向かい、壁の厚みをくぐって、隣の部屋の「立つ位置」へ。three に依存しない純関数（Node で検査できる）。
//
// 道筋は3つの区間：
//   A 今の位置 → ハッチの手前（前の部屋の中。3次ベジェ。制御点は部屋の中なので、凸な部屋の外には出ない）
//   B ハッチの手前 → ハッチの向こう（壁を垂直にくぐる直線）
//   C ハッチの向こう → 新しい部屋の立つ位置（新しい部屋の中の3次ベジェ）
// 時間：長さに応じて 1.0〜2.8 秒。壁の前後で速度を落とす（壁の厚みを感じさせる）。
import { eyeHeight, insideRoom } from './layout3d.js';

const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, s) => a.map((v) => v * s);
const len = (a) => Math.hypot(...a);
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clampIn = (room, p, m) => p.map((v, k) => clamp(v, room.inner.min[k] + m, room.inner.max[k] - m));

/** yaw（0 で -z を向く、左回り正）と pitch から向きのベクトル */
export const dirOf = (yaw, pitch) => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
export const yawOf = (d) => Math.atan2(-d[0], -d[2]);
export const pitchOf = (d) => Math.asin(clamp(d[1] / (len(d) || 1), -1, 1));

/**
 * 着いたときの見下ろし角：目が高いほど、前の壁が近いほど少し下を向く（床・人影・ハッチが視野に入り、高さが分かる）。
 * 返り値は rad（負 = 下向き）。0〜−0.2（約11°）。目の高さ 3.5m 未満（高さ14m 未満の部屋）は 0。
 */
export function restPitch(room, pos, yaw) {
  const d = dirOf(yaw, 0);
  let ahead = Infinity;
  for (const k of [0, 2]) {
    if (Math.abs(d[k]) < 1e-6) continue;
    const wallAt = d[k] > 0 ? room.inner.max[k] : room.inner.min[k];
    ahead = Math.min(ahead, (wallAt - pos[k]) / d[k]);
  }
  const eyeRel = pos[1] - room.inner.min[1];
  if (eyeRel < 3.5 || !Number.isFinite(ahead)) return 0;
  return -clamp(Math.atan2(eyeRel - 3, ahead) * 0.45, 0, 0.2);
}

/** 部屋の中で立つ位置。from（ハッチ）から入ったときは、入ってきた向きに奥行きの約3割進んだところ。 */
export function homeOf(room, entry = null) {
  const c = room.center.slice();
  const y = eyeHeight(room);
  const m = Math.min(0.6, Math.min(...room.size.map((s) => s - 0.4)) * 0.25);
  if (!entry) return { pos: clampIn(room, [c[0], y, c[2]], m), dir: null };
  const { h } = entry; // h：前の部屋から見たハッチ（normal = 進む向き）
  const N = h.normal;
  const k = h.axisIndex;
  const p = [c[0], y, c[2]];
  if (h.kind === 'wall') {
    const depth = room.inner.max[k] - room.inner.min[k];
    const enterAt = N[k] > 0 ? room.inner.min[k] : room.inner.max[k];
    p[k] = enterAt + N[k] * clamp(depth * 0.3, Math.min(1.5, depth / 2), depth / 2);
    const o = k === 0 ? 2 : 0; // 横の向き：ハッチと部屋の中心の間
    p[o] = h.center[o] + (c[o] - h.center[o]) * 0.55;
  } else {
    for (const o of [0, 2]) p[o] = h.center[o] + (c[o] - h.center[o]) * 0.5;
  }
  return { pos: clampIn(room, p, m), dir: h.kind === 'wall' ? N : null };
}

function bezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [0, 1, 2].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
}

/**
 * @param from 今の部屋、to 行き先の部屋、h ハッチ（from から見たもの）、pos 今のカメラの位置、wall 壁の厚み
 * @returns { duration, length, at(u) → { pos, dir, phase }, end: { pos, yaw, pitch }, samples }
 */
export function buildTransit({ from, to, h, pos, yaw, pitch, wall }) {
  const N = h.normal;
  const k = h.axisIndex;
  const depthFrom = from.inner.max[k] - from.inner.min[k];
  const depthTo = to.inner.max[k] - to.inner.min[k];
  const approach = clamp(depthFrom * 0.3, 0.35, 1.6);
  const after = clamp(depthTo * 0.3, 0.35, 1.2);
  // 穴の中心（面の上）
  const P1 = add(h.center, mul(N, -(wall / 2 + approach)));
  const P2 = add(h.center, mul(N, wall / 2 + after));
  const home = homeOf(to, { h });
  const P3 = home.pos;
  const P0 = pos.slice();
  const mA = 0.15;
  // 区間A：P0 → P1。終わりの接線は N。制御点は前の部屋の中に収める
  const dA = len(sub(P1, P0));
  const a1 = clampIn(from, lerp(P0, P1, 0.35), mA);
  const a2 = clampIn(from, add(P1, mul(N, -Math.min(dA * 0.45, Math.max(0, depthFrom - approach - 0.3)))), mA);
  // 区間C：P2 → P3。始めの接線は N
  const dC = len(sub(P3, P2));
  const c1 = clampIn(to, add(P2, mul(N, Math.min(dC * 0.45, Math.max(0, depthTo - after - 0.3)))), mA);
  const c2 = clampIn(to, lerp(P2, P3, 0.7), mA);

  // 折れ線にして長さを測る
  const pts = [];
  const NA = 60, NB = 12, NC = 60;
  for (let i = 0; i <= NA; i++) pts.push({ p: bezier(P0, a1, a2, P1, i / NA), phase: 'A' });
  for (let i = 1; i <= NB; i++) pts.push({ p: lerp(P1, P2, i / NB), phase: 'B' });
  for (let i = 1; i <= NC; i++) pts.push({ p: bezier(P2, c1, c2, P3, i / NC), phase: 'C' });
  let s = 0;
  pts[0].s = 0;
  for (let i = 1; i < pts.length; i++) { s += len(sub(pts[i].p, pts[i - 1].p)); pts[i].s = s; }
  const total = s;
  // 壁の位置（弧長）
  const wallS = pts.find((q) => q.phase === 'B').s + len(sub(P2, P1)) * ((approach + wall / 2) / (approach + wall + after));
  // 時間のかかり方：1m あたりの重み。壁の前後 ±0.9m は重い（ゆっくり）
  const weight = (x) => 1 + 2.2 * Math.exp(-(((x - wallS) / 0.8) ** 2));
  let c = 0;
  pts[0].c = 0;
  for (let i = 1; i < pts.length; i++) { c += weight((pts[i].s + pts[i - 1].s) / 2) * (pts[i].s - pts[i - 1].s); pts[i].c = c; }
  const C = c;
  const duration = clamp(0.8 + C / 16, 1.0, 2.8); // 小さな部屋どうし 約1.2秒、1兆円の部屋 約1.5秒、いちばん大きな部屋 約2.5秒

  // 終わりの向き：壁なら進んできた向きの水平、上下なら元の水平の向き
  const endYaw = h.kind === 'wall' ? yawOf(N) : yaw;
  const endPitch = restPitch(to, P3, endYaw);
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

  const posAtC = (cc) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i].c < cc) i++;
    const a = pts[i - 1], b = pts[i];
    const t = b.c > a.c ? (cc - a.c) / (b.c - a.c) : 0;
    return { p: lerp(a.p, b.p, t), s: a.s + (b.s - a.s) * t, phase: b.phase };
  };
  const posAtS = (ss) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i].s < ss) i++;
    const a = pts[i - 1], b = pts[i];
    const t = b.s > a.s ? (ss - a.s) / (b.s - a.s) : 0;
    return lerp(a.p, b.p, clamp(t, 0, 1));
  };

  /** u（0..1、時間の割合）での位置と向き（yaw, pitch）と、どの部屋の中か */
  function at(u) {
    u = clamp(u, 0, 1);
    const q = posAtC(ease(u) * C);
    // 進む向き：少し先の点を見る
    const ahead = posAtS(Math.min(total, q.s + 1.4));
    let d = sub(ahead, q.p);
    if (len(d) < 1e-4) d = N;
    // 向きの重ね合わせ：始めは今の向きから、終わりは終わりの向きへ
    const wStart = 1 - smooth(0, 0.28, u);
    const wEnd = smooth(0.68, 1, u);
    let py = yawOf(d), pp = pitchOf(d);
    if (Math.hypot(d[0], d[2]) < 0.25 * len(d)) py = h.kind === 'wall' ? yawOf(N) : yaw; // 真上・真下を向くときは yaw を保つ
    let Y = mixAngle(py, yaw, wStart), P = pp + (pitch - pp) * wStart;
    Y = mixAngle(Y, endYaw, wEnd); P = P + (endPitch - P) * wEnd;
    const inFrom = insideRoom(from, q.p, 0), inTo = insideRoom(to, q.p, 0);
    return { pos: q.p, yaw: Y, pitch: P, phase: q.phase, room: inTo ? to.id : inFrom ? from.id : 'wall' };
  }
  return { duration, length: total, at, end: { pos: P3, yaw: endYaw, pitch: endPitch }, points: { P0, P1, P2, P3 }, wallS };
}

function smooth(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
/** 角度の補間（短いほうを回る）：a から b へ t */
export function mixAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}
