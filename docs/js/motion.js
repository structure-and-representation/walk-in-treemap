// 移動：部屋の中を歩く／ハッチへ向かい、壁の厚みをくぐって、隣の部屋の床へ降り立つ。three に依存しない純関数（Node で検査できる）。
//
// 視点の基本は「床に立った人の目の高さ」（standEye、1.6m。低い部屋では天井との間をあける）。
//
// 歩く（buildWalk）：床の上の2点を結ぶ水平の直線。部屋は凸な箱なので、両端が内側なら途中も内側。
//
// ハッチの移動（buildTransit）の道筋は3つの区間：
//   A 今の位置 → ハッチの手前（前の部屋の中。3次ベジェ。高い位置のハッチへは浮かび上がっていく）
//   B ハッチの手前 → ハッチの向こう（壁を垂直にくぐる直線）
//   C ハッチの向こう → 新しい部屋の床に立つ位置（3次ベジェ。最後の制御点を立つ位置の真上に置くので、最後は上から床へ降り立つ）
//   制御点はどれも部屋の中に収めるので、凸な部屋の外へは出ない。
// 時間：道筋の長さを歩く速さ（travelTime）で割る。壁の前後では速度を落とす（壁の厚みを感じさせる）。
import { insideRoom } from './layout3d.js';

const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, s) => a.map((v) => v * s);
const len = (a) => Math.hypot(...a);
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clampIn = (room, p, m) => p.map((v, k) => clamp(v, room.inner.min[k] + m, room.inner.max[k] - m));
const DEG = Math.PI / 180;

/** yaw（0 で -z を向く、左回り正）と pitch から向きのベクトル */
export const dirOf = (yaw, pitch) => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
export const yawOf = (d) => Math.atan2(-d[0], -d[2]);
export const pitchOf = (d) => Math.asin(clamp(d[1] / (len(d) || 1), -1, 1));

/** 床に立った人の目の高さ（ワールドの y）。1.6m。低い部屋（内法 2m 未満）では天井から 0.4m あける */
export const EYE = 1.6;
export function standEye(room) {
  const h = room.inner.max[1] - room.inner.min[1];
  return room.inner.min[1] + Math.min(EYE, Math.max(h * 0.55, h - 0.4));
}

/** 床の上で立てる範囲の、壁からのあき（m） */
export function floorMargin(room) {
  const w = Math.min(room.inner.max[0] - room.inner.min[0], room.inner.max[2] - room.inner.min[2]);
  return clamp(w / 2 - 0.05, 0.1, 0.45);
}

/**
 * 床の上の立てる場所：壁から floorMargin 以上離し、床のハッチ（穴）の上には立たない（穴の縁から pad 以上離す）。
 * @returns [x, z]
 */
export function floorSpot(room, x, z, pad = 0.3) {
  // 狭い部屋に大きな床の穴があると、あき（壁から floorMargin、穴から pad）を両方は取れない。そのときは穴との間、壁との間の順に、
  // あきを小さくしてやり直す（壁からは最低 0.3m、穴の縁からは最低 0.02m）
  const m0 = floorMargin(room);
  for (const [m, pd] of [[m0, pad], [m0, 0.1], [Math.min(m0, 0.3), 0.1], [Math.min(m0, 0.3), 0.02]]) {
    const p = spotWith(room, x, z, m, pd);
    if (!overFloorHole(room, p[0], p[1], Math.min(pd, 0.02) - 1e-9)) return p;
  }
  return spotWith(room, x, z, Math.min(m0, 0.3), 0.02);
}
/** 床の上で立てる場所の、壁からのあきの最小（m） */
export const MIN_FLOOR_CLEAR = 0.3;
function spotWith(room, x, z, m, pad) {
  const cl = (v, k) => clamp(v, room.inner.min[k] + m, room.inner.max[k] - m);
  let p = [cl(x, 0), cl(z, 2)];
  const holes = room.hatches.filter((h) => h.kind === 'down');
  for (let it = 0; it < 6; it++) {
    let moved = false;
    for (const h of holes) {
      const r = h.hole / 2 + pad;
      const dx = p[0] - h.center[0], dz = p[1] - h.center[2];
      if (Math.abs(dx) >= r || Math.abs(dz) >= r) continue;
      const cands = [[h.center[0] + r, p[1]], [h.center[0] - r, p[1]], [p[0], h.center[2] + r], [p[0], h.center[2] - r]]
        .map((q) => [cl(q[0], 0), cl(q[1], 2)])
        .filter((q) => Math.abs(q[0] - h.center[0]) >= r - 1e-6 || Math.abs(q[1] - h.center[2]) >= r - 1e-6)
        .sort((a, b) => Math.hypot(a[0] - p[0], a[1] - p[1]) - Math.hypot(b[0] - p[0], b[1] - p[1]));
      if (cands.length) { p = cands[0]; moved = true; }
    }
    if (!moved) break;
  }
  return p;
}
/** 床の穴の上か（穴の縁から pad 以内も含む） */
export function overFloorHole(room, x, z, pad = 0) {
  return room.hatches.some((h) => h.kind === 'down' && Math.abs(x - h.center[0]) < h.hole / 2 + pad && Math.abs(z - h.center[2]) < h.hole / 2 + pad);
}

/** 着いたときの見下ろし角（rad、負 = 下向き）。床に立つ視点では水平（0）。 */
export function restPitch() { return 0; }

/**
 * 部屋の中で立つ位置（目の位置）。entry（前の部屋から見たハッチ h）から入ったとき：
 *   壁のハッチ：入ってきた向きに数歩（奥行きの22%、1.3〜3.5m）進んだ床。横はハッチの正面
 *   上下のハッチ：穴の横（穴の縁から0.9m、部屋の中心の側）の床
 */
export function homeOf(room, entry = null, yaw = 0) {
  const c = room.center;
  const y = standEye(room);
  if (!entry) { const q = floorSpot(room, c[0], c[2]); return { pos: [q[0], y, q[1]], dir: null }; }
  const { h } = entry;
  const N = h.normal;
  const k = h.axisIndex;
  let x, z;
  if (h.kind === 'wall') {
    const depth = room.inner.max[k] - room.inner.min[k];
    const enterAt = N[k] > 0 ? room.inner.min[k] : room.inner.max[k];
    const p = [0, 0, 0];
    p[k] = enterAt + N[k] * clamp(depth * 0.22, Math.min(1.3, depth / 2), Math.max(Math.min(1.3, depth / 2), Math.min(3.5, depth / 2)));
    const o = k === 0 ? 2 : 0;
    p[o] = h.center[o] + (c[o] - h.center[o]) * 0.2;
    [x, z] = [p[0], p[2]];
  } else {
    let d = [c[0] - h.center[0], c[2] - h.center[2]];
    const dl = Math.hypot(...d);
    if (dl < 0.2) { const f = dirOf(yaw, 0); d = [f[0], f[2]]; } else d = [d[0] / dl, d[1] / dl];
    const off = h.hole / 2 + 0.9;
    [x, z] = [h.center[0] + d[0] * off, h.center[2] + d[1] * off];
  }
  const q = floorSpot(room, x, z);
  return { pos: [q[0], y, q[1]], dir: h.kind === 'wall' ? N : null };
}

function bezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [0, 1, 2].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
}

/**
 * 歩く速さ：距離 d（m）をかける時間（秒）。速さは 1.6m/秒から、長い距離ほど少し速く（最大 4m/秒）。
 * 2m → 1.6秒、5m → 3.0秒、10m → 4.7秒、20m → 6.9秒、30m → 8.6秒。
 */
export function travelTime(d) {
  const v = Math.min(4, 1.6 + 0.07 * d);
  return 0.35 + d / v;
}

/** 速さが台形（はじめと終わりに加速・減速）になる時間 u → 進んだ割合 */
function trapezoid(u, r) {
  const vmax = 1 / (1 - r);
  if (u < r) return (vmax * u * u) / (2 * r);
  if (u < 1 - r) return vmax * (u - r / 2);
  return 1 - (vmax * (1 - u) ** 2) / (2 * r);
}

/**
 * 床の上を歩く。target = [x, z]（床の座標。壁の外でもよい：内側の立てる場所に寄せる）。
 * @returns { duration, length, at(u) → { pos, yaw, pitch }, end: { pos, yaw, pitch }, target }
 */
export function buildWalk({ room, pos, yaw, pitch, target }) {
  const q = floorSpot(room, target[0], target[1]);
  const y = standEye(room);
  const P0 = [pos[0], y, pos[2]];
  const P1 = [q[0], y, q[1]];
  const startY = pos[1];
  const d = Math.hypot(P1[0] - P0[0], P1[2] - P0[2]);
  const duration = Math.max(0.5, travelTime(d));
  const r = clamp(0.7 / duration, 0.12, 0.35);
  // 歩く向きへ向き直る（後ろ向きに近い方向＝100°以上は向き直らず、そのまま後ずさる）
  const dy = d > 0.8 ? mixAngle(0, yawOf(sub(P1, P0)) - yaw, 1) : 0;
  const toYaw = Math.abs(dy) < 100 * DEG ? yaw + dy : yaw;
  const toPitch = clamp(pitch, -12 * DEG, 10 * DEG);
  const steps = Math.max(1, Math.round(d / 0.75));
  function at(u) {
    u = clamp(u, 0, 1);
    const s = trapezoid(u, r);
    const p = lerp(P0, P1, s);
    p[1] = y + (startY - y) * (1 - smooth(0, 0.3, u)) - 0.018 * Math.abs(Math.sin(Math.PI * steps * s)); // わずかな上下（歩幅0.75m）
    const [Y, P] = look(u);
    return { pos: p, yaw: Y, pitch: P };
  }
  const look = followLook(duration, yaw, pitch, (u) => [yaw + (toYaw - yaw) * smooth(0, 0.4, u), pitch + (toPitch - pitch) * smooth(0, 0.5, u)]);
  const e = look(1);
  return { duration, length: d, at, end: { pos: P1, yaw: e[0], pitch: e[1] }, target: q };
}

/**
 * @param from 今の部屋、to 行き先の部屋、h ハッチ（from から見たもの）、pos 今のカメラの位置、wall 壁の厚み
 * @returns { duration, length, at(u) → { pos, yaw, pitch, phase, room }, end: { pos, yaw, pitch }, points, wallS }
 */
export function buildTransit({ from, to, h, pos, yaw, pitch, wall }) {
  const N = h.normal;
  const k = h.axisIndex;
  const depthFrom = from.inner.max[k] - from.inner.min[k];
  const depthTo = to.inner.max[k] - to.inner.min[k];
  const approach = clamp(depthFrom * 0.3, 0.35, 1.6);
  const after = clamp(depthTo * 0.3, 0.35, 1.2);
  // 壁の厚み：ふつうは wall（穴の中心から両側へ半分ずつ）。案A の区分の境（h.tunnel）では、境の面から今の部屋の面まで tunnel.from、行き先の面まで tunnel.to
  const wFrom = h.tunnel ? h.tunnel.from : wall / 2, wTo = h.tunnel ? h.tunnel.to : wall / 2;
  const P1 = h.tunnel ? add(h.center, mul(N, -(wFrom + approach))) : add(h.center, mul(N, -(wall / 2 + approach)));
  const P2 = h.tunnel ? add(h.center, mul(N, wTo + after)) : add(h.center, mul(N, wall / 2 + after));
  const home = homeOf(to, { h }, yaw);
  const P3 = home.pos;
  const P0 = pos.slice();
  const mA = 0.15;
  // 区間A：P0 → P1。終わりの接線は N。制御点は前の部屋の中に収める
  const dA = len(sub(P1, P0));
  const a1 = clampIn(from, lerp(P0, P1, 0.35), mA);
  const a2 = clampIn(from, add(P1, mul(N, -Math.min(dA * 0.45, Math.max(0, depthFrom - approach - 0.3)))), mA);
  // 区間C：P2 → P3。始めの接線は N、終わりは立つ位置の真上から降りる（目より高い所から入ったときは、その高さの45%の所に制御点）
  const dC = len(sub(P3, P2));
  const c1 = clampIn(to, add(P2, mul(N, Math.min(dC * 0.4, Math.max(0.3, depthTo - after - 0.3)))), mA);
  const drop = P2[1] - P3[1];
  const lift = drop > 0 ? Math.min(drop * 0.45, 12) : 0;
  const c2 = clampIn(to, add(P3, [0, lift, 0]), mA);

  const pts = [];
  const NA = 60, NB = 12, NC = 80;
  for (let i = 0; i <= NA; i++) pts.push({ p: bezier(P0, a1, a2, P1, i / NA), phase: 'A' });
  for (let i = 1; i <= NB; i++) pts.push({ p: lerp(P1, P2, i / NB), phase: 'B' });
  for (let i = 1; i <= NC; i++) pts.push({ p: bezier(P2, c1, c2, P3, i / NC), phase: 'C' });
  let s = 0;
  pts[0].s = 0;
  for (let i = 1; i < pts.length; i++) { s += len(sub(pts[i].p, pts[i - 1].p)); pts[i].s = s; }
  const total = s;
  const sB = pts.find((q) => q.phase === 'B').s - len(sub(pts[NA + 1].p, P1));
  const sC = pts.find((q) => q.phase === 'C').s - len(sub(pts[NA + NB + 1].p, P2));
  const wallS = h.tunnel ? sB + len(sub(P2, P1)) * ((approach + wFrom) / (approach + wFrom + wTo + after))
    : sB + len(sub(P2, P1)) * ((approach + wall / 2) / (approach + wall + after));
  // 時間のかかり方：1m あたりの重み。壁の前後 ±0.8m は重い（ゆっくり）。長いトンネル（案A）では、トンネルの中をずっとゆっくり
  const weight = h.tunnel
    ? (x) => { const t0 = wallS - wFrom, t1 = wallS + wTo; const out = x < t0 ? t0 - x : x > t1 ? x - t1 : 0; return 1 + 1.6 * Math.exp(-((out / 0.8) ** 2)); }
    : (x) => 1 + 1.6 * Math.exp(-(((x - wallS) / 0.8) ** 2));
  let c = 0;
  pts[0].c = 0;
  for (let i = 1; i < pts.length; i++) { c += weight((pts[i].s + pts[i - 1].s) / 2) * (pts[i].s - pts[i - 1].s); pts[i].c = c; }
  const C = c;
  // ハッチの移動は、歩く速さの約1.25倍（壁の前後でゆっくりになる分があるので）。1.2〜9秒
  const duration = clamp(travelTime(C) * 0.8, 1.2, 9);

  // 終わりの向き（目線は水平）：壁のハッチなら進んできた向き。上下のハッチなら、穴から立つ位置へ踏み出す向き（ほぼ真上なら元の向き）
  const step = [P3[0] - h.center[0], P3[2] - h.center[2]];
  const endYaw = h.kind === 'wall' ? yawOf(N) : Math.hypot(...step) > 0.3 ? yawOf([step[0], 0, step[1]]) : yaw;
  const endPitch = restPitch();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

  const posAtS = (ss) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i].s < ss) i++;
    const a = pts[i - 1], b = pts[i];
    const t = b.s > a.s ? (ss - a.s) / (b.s - a.s) : 0;
    return lerp(a.p, b.p, clamp(t, 0, 1));
  };

  // 向き（R002-01 の修正）：しきい値で切り替えず、道筋に沿って連続に決めておく。
  //  - yaw は「巻き戻さない角度」（±180°で折り返さない）で持ち、点ごとに進む向きの yaw へ寄せる。
  //    寄せる重みは進む向きの水平成分の割合でなめらかに変わる（真上・真下に近いほど 0 = 向きを保つ）。
  //    さらに 1m あたりの回る量に上限（70°）をつける。真上を向いたまま yaw が回ると画面が回る（ロール）ので、
  //    その上限も pitch に応じて狭める（cos(pitch) 倍）。
  //  - pitch は進む向きの上下の角度（連続）。新しい部屋に入ったら ±40°へ戻していく。
  //  - 始めの向き・終わりの向きとは、巻き戻さない yaw のまま線形に混ぜる（どの瞬間も連続）。
  let prev = yaw;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i];
    const ahead = posAtS(Math.min(total, q.s + 1.4));
    let d = sub(ahead, q.p);
    if (len(d) < 1e-3) d = i ? pts[i - 1].dir : N;
    q.dir = d;
    let pp = pitchOf(d);
    if (q.s > sC) { const cap = (90 - 50 * smooth(0, 1.5, q.s - sC)) * DEG; pp = clamp(pp, -cap, cap); }
    const hw = Math.hypot(d[0], d[2]) / len(d);
    const w = smooth(0.12, 0.6, hw);
    const ds = i ? q.s - pts[i - 1].s : 0;
    const want = prev + wrap(yawOf(d) - prev);
    const lim = 70 * DEG * ds * Math.max(0.15, Math.cos(pp));
    const y = i ? prev + clamp((want - prev) * w, -lim, lim) : yaw;
    q.yaw = y; q.pitch = pp;
    prev = y;
  }
  const lastYaw = pts[pts.length - 1].yaw;
  const endYawU = lastYaw + wrap(endYaw - lastYaw);   // 終わりの向き（巻き戻さない値）
  const startYawU = yaw;

  const atC = (cc) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i].c < cc) i++;
    const a = pts[i - 1], b = pts[i];
    const t = b.c > a.c ? clamp((cc - a.c) / (b.c - a.c), 0, 1) : 0;
    return { p: lerp(a.p, b.p, t), s: a.s + (b.s - a.s) * t, phase: b.phase, yaw: a.yaw + (b.yaw - a.yaw) * t, pitch: a.pitch + (b.pitch - a.pitch) * t };
  };

  /** 目標の向き（速さの上限をかける前） */
  function rawLook(u) {
    const q = atC(ease(u) * C);
    const wStart = 1 - smooth(0, 0.28, u);
    const wEnd = smooth(0.7, 1, u);
    let Y = q.yaw + (startYawU - q.yaw) * wStart, P = q.pitch + (pitch - q.pitch) * wStart;
    Y = Y + (endYawU - Y) * wEnd; P = P + (endPitch - P) * wEnd;
    return { q, Y, P };
  }
  // 向きの速さの上限：目標の向きを、時間で追いかける（120Hz で前もって計算）。yaw は 150°/秒、pitch は 110°/秒まで、
  // 遅れは約0.12秒。道筋の曲がり目や、高い所から降りるときの見下ろし角の変化でも、1フレーム（1/60秒）に 3°前後しか回らない
  const look = followLook(duration, yaw, pitch, (u) => { const r = rawLook(u); return [r.Y, r.P]; });
  const endLook = look(1);

  /** u（0..1、時間の割合）での位置と向き（yaw, pitch）と、どの部屋の中か */
  function at(u) {
    u = clamp(u, 0, 1);
    const q = atC(ease(u) * C);
    const [Y, P] = look(u);
    const inFrom = insideRoom(from, q.p, 0), inTo = insideRoom(to, q.p, 0);
    return { pos: q.p, yaw: Y, pitch: P, phase: q.phase, room: inTo ? to.id : inFrom ? from.id : 'wall' };
  }
  return { duration, length: total, at, end: { pos: P3, yaw: endLook[0], pitch: endLook[1] }, points: { P0, P1, P2, P3 }, wallS, sC };
}

export const TURN = { yaw: 150 * DEG, pitch: 110 * DEG, lag: 0.12, hz: 120 };
/**
 * 向きを時間で追いかける：target(u) → [yaw（巻き戻さない値）, pitch] を、速さの上限と遅れをつけてなぞる。
 * 返り値 look(u) → [yaw, pitch]（u = 0..1）。u = 0 では始めの向きそのまま。
 */
export function followLook(duration, yaw0, pitch0, target, opt = TURN) {
  const n = Math.max(2, Math.ceil(duration * opt.hz));
  const dt = duration / n;
  const Y = new Float64Array(n + 1), P = new Float64Array(n + 1);
  let y = yaw0, p = pitch0;
  Y[0] = y; P[0] = p;
  const k = Math.min(1, dt / opt.lag);
  for (let i = 1; i <= n; i++) {
    const [ty, tp] = target(i / n);
    y += clamp((ty - y) * k, -opt.yaw * dt, opt.yaw * dt);
    p += clamp((tp - p) * k, -opt.pitch * dt, opt.pitch * dt);
    Y[i] = y; P[i] = p;
  }
  return (u) => {
    const x = clamp(u, 0, 1) * n, i = Math.min(n - 1, Math.floor(x)), t = x - i;
    return [Y[i] + (Y[i + 1] - Y[i]) * t, P[i] + (P[i + 1] - P[i]) * t];
  };
}

/**
 * 動きのなめらかさを調べる（検査用）：fps の間隔で at(u) を見て、1フレームあたりの視線の角度変化と、
 * 画面の横の向き（ロール。真上・真下を向いたまま yaw が回ると画面が回る）の角度変化の最大（度）。
 */
export function frameTurns(motion, fps = 60) {
  const n = Math.max(2, Math.ceil(motion.duration * fps));
  const view = (st) => dirOf(st.yaw, st.pitch);
  // 画面の上の向き（カメラの up）：yaw・pitch から
  const upOf = (st) => [Math.sin(st.yaw) * Math.sin(st.pitch), Math.cos(st.pitch), Math.cos(st.yaw) * Math.sin(st.pitch)];
  const ang = (a, b) => Math.acos(clamp((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len(a) * len(b) || 1), -1, 1)) / DEG;
  let maxView = 0, maxUp = 0, at = 0;
  let prev = motion.at(0);
  for (let i = 1; i <= n; i++) {
    const st = motion.at(i / n);
    const v = ang(view(prev), view(st)), w = ang(upOf(prev), upOf(st));
    if (Math.max(v, w) > Math.max(maxView, maxUp)) at = i / n;
    maxView = Math.max(maxView, v); maxUp = Math.max(maxUp, w);
    prev = st;
  }
  return { maxView, maxUp, at, frames: n };
}

function smooth(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
/** 角度の補間（短いほうを回る）：a から b へ t */
export function mixAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}
