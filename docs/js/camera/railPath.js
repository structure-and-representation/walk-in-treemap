// walk-in-treemap: レールカメラの2D経路（純関数）
// 設計：notes/rail-camera.md（戸口ゲート＋折れ線＋円弧、弧長の窓で平均した向き、0／0.8／1.4m/sの3段）
// DOM・Three.js に依存しない。時刻 t を与えると、必ず同じ位置と向きが返る（内部に状態を持たない）。
//
// 座標：単位 m、x は右、y は下（spike/layout.mjs と同じ）。方位は Math.atan2(dy, dx)（+x から +y へ正）。
//
// 使い方
//   const rail = buildRail({ rooms, doors, order, roomSpecs, config });
//   rail.duration            総時間（秒）
//   rail.at(t)               { t, x, y, yaw, heading, speed, roomId, s, phase, fade, yawRate, legIndex }
//   rail.shapes              線分と円弧の列（図に描く用）
//   rail.stats / rail.events / rail.warnings / rail.verify
//
// roomSpecs[部屋ID]：{ hold, holdAt, speed, via: [{x,y}], start: {x,y}, end: {x,y} }
//   start：グループの最初の部屋で歩き出す点（戸口からではなく）。end：グループの最後の部屋で止まる点
//   （既定は入口の軸上、奥行きの endAt）。どちらも部屋の内側の矩形（壁から clear）に置くこと。

const D2R = Math.PI / 180;

// ------------------------------------------------------------------ 設定値（ここ1か所）
// 単位：m、m/s、度、度/s、秒。比べたいときは buildRail({ config: { Lf: 8 } }) のように一部だけ上書きする。
export const DEFAULT_CONFIG = Object.freeze({
  // 壁
  HT: 0.15, //          壁の厚さの半分（厚さ0.3m）
  clear: 0.6, //        壁との目標距離（壁の面から）
  clearMin: 0.4, //     壁との距離の下限（検証の合格ライン）
  // 経路の形
  approach: 1.5, //     戸口の前後にとるゲート（壁に垂直な直線）の長さ
  rPref: 8, //          角の円弧の半径の希望（入らなければ自動で小さくなる）
  sharpMax: 10, //      向かい合う戸口で、丸めずに斜めにつなぐ角度の上限（度）
  startAt: 0.5, //      最初の部屋で、出口の軸上のどこから歩き出すか（奥行きに対する割合）
  endAt: 0.8, //        最後の部屋で、入口の軸上のどこまで歩くか（奥行きに対する割合）
  // 向き（弧長の窓）
  Lb: 1, //             後ろへ見る長さ（m）
  Lf: 3, //             前へ見る長さ（m）
  // 速さ（0／0.8／1.4の3段）
  vWalk: 1.4,
  vDoor: 0.8, //        戸口の前後と、角を遅くして曲がるときの速さ
  Te: 0.5, //           変速の時間（smoothstep）
  // 旋回の上限（度/s）
  yawWalk: 10, //       歩行中
  yawStop: 15, //       停止中
  yawMax: 20, //        どんな場合も
  // 止まって向きを変える（turn）
  turnRate: 12, //      度/s
  turnTe: 0.75, //      回し始め・終わりの補間（秒）
  // 暗転でつなぐ（一部の部屋だけ訪れるとき）
  dip: 0.3, //          黒へ0.3秒、戻りに0.3秒
  connect: 'dip', //    'dip'：隣り合わない部屋へは暗転で飛ぶ／'walk'：間の部屋を歩いてつなぐ
  // 内部
  planMargin: 0.98, //  角速度の判定に持たせる余裕（2%）
});

// 設計文書 13章 論点1の3案（止まる角の数と総時間を比べる）
export const CONFIG_PRESETS = Object.freeze({
  asDesigned: { label: '文書の初期値（窓 1m+3m、上限 10°/s）', Lb: 1, Lf: 3, yawWalk: 10 },
  longWindow: { label: '案a：窓を 1m+8m に（上限 10°/s）', Lb: 1, Lf: 8, yawWalk: 10 },
  relaxedYaw: { label: '案b：上限を 15°/s、窓 1m+5m', Lb: 1, Lf: 5, yawWalk: 15 },
});

export function resolveConfig(partial = {}) {
  const c = { ...DEFAULT_CONFIG, ...partial };
  c.m = c.HT + c.clear; // 壁の中心線から内側へ、経路の頂点を置ける最小の距離
  c.L = c.Lb + c.Lf;
  c.rad = {
    sharpMax: c.sharpMax * D2R,
    yawWalk: c.yawWalk * D2R,
    yawStop: c.yawStop * D2R,
    yawMax: c.yawMax * D2R,
    turnRate: c.turnRate * D2R,
  };
  return c;
}

// ------------------------------------------------------------------ 小さな道具
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const wrapPi = (a) => {
  const t = (a + Math.PI) % (2 * Math.PI);
  return (t < 0 ? t + 2 * Math.PI : t) - Math.PI;
};
const smooth = (u) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const hypot = Math.hypot;

// ------------------------------------------------------------------ 壁（検証・描画用）
/** 壁を軸に平行な箱の列にする。戸口の開口は切り抜く。 */
export function buildWalls(rooms, doors, HT = DEFAULT_CONFIG.HT) {
  const key = (o, at, a, b) => `${o}|${at.toFixed(3)}|${a.toFixed(3)}|${b.toFixed(3)}`;
  const segs = new Map();
  const add = (orient, at, a, b) => {
    if (b - a < 1e-6) return;
    segs.set(key(orient, at, a, b), { orient, at, a, b, extA: true, extB: true });
  };
  const rect = (r) => {
    add('h', r.y0, r.x0, r.x1); add('h', r.y1, r.x0, r.x1);
    add('v', r.x0, r.y0, r.y1); add('v', r.x1, r.y0, r.y1);
  };
  // cell（部屋の中の床の区画）と alcove（くぼみの中の細分）は壁ではない。くぼみの縁は親の部屋の notch で足す。
  for (const r of rooms) { if (r.kind !== 'cell' && r.kind !== 'alcove') rect(r); if (r.notch) rect(r.notch); }
  let list = [...segs.values()];
  for (const d of doors) {
    const orient = d.orient;
    const at = orient === 'v' ? d.x : d.y;
    const c = orient === 'v' ? d.y : d.x;
    const lo = c - d.width / 2, hi = c + d.width / 2;
    const next = [];
    for (const s of list) {
      if (s.orient !== orient || Math.abs(s.at - at) > 1e-3 || s.b <= lo + 1e-9 || s.a >= hi - 1e-9) { next.push(s); continue; }
      if (s.a < lo - 1e-9) next.push({ ...s, b: lo, extB: false });
      if (s.b > hi + 1e-9) next.push({ ...s, a: hi, extA: false });
    }
    list = next;
  }
  return list.map((s) => {
    const a = s.a - (s.extA ? HT : 0), b = s.b + (s.extB ? HT : 0);
    return s.orient === 'v'
      ? { x0: s.at - HT, x1: s.at + HT, y0: a, y1: b }
      : { x0: a, x1: b, y0: s.at - HT, y1: s.at + HT };
  });
}

/** 点から壁（箱の和集合）までの最短距離。 */
export function wallDistance(walls, x, y) {
  let best = Infinity;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const dx = Math.max(w.x0 - x, 0, x - w.x1), dy = Math.max(w.y0 - y, 0, y - w.y1);
    const d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/** 各区分（1階層目）でいちばん大きい部屋の ID を、順路の順に返す。 */
export function largestRoomPerDivision(rooms, roomIds) {
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const best = new Map();
  for (const id of roomIds) {
    const r = byId.get(id);
    if (!r) continue;
    const div = r.parent ?? r.id;
    const a = (r.x1 - r.x0) * (r.y1 - r.y0) - (r.notch ? (r.notch.x1 - r.notch.x0) * (r.notch.y1 - r.notch.y0) : 0);
    if (!best.has(div) || a > best.get(div).a) best.set(div, { id, a });
  }
  const keep = new Set([...best.values()].map((v) => v.id));
  return roomIds.filter((id) => keep.has(id));
}

// ------------------------------------------------------------------ 部屋ごとの頂点（設計 3.1節）
function roomVertices(room, entry, exit, spec, cfg, warn) {
  const { m } = cfg;
  // 戸口 D から向き n へ進めるときの、奥行き。奥の壁まで、くぼみがあればその手前（壁との目標距離ぶん）まで。
  const depthAlong = (n, D) => {
    let depth = Math.abs(n.x) > 0.5 ? room.x1 - room.x0 : room.y1 - room.y0;
    const nt = room.notch;
    if (nt && D) {
      const x0 = nt.x0 - m, x1 = nt.x1 + m, y0 = nt.y0 - m, y1 = nt.y1 + m;
      let t = Infinity;
      if (Math.abs(n.x) > 0.5 && D.y > y0 && D.y < y1) t = n.x > 0 ? x0 - D.x : D.x - x1;
      if (Math.abs(n.y) > 0.5 && D.x > x0 && D.x < x1) t = n.y > 0 ? y0 - D.y : D.y - y1;
      if (t > 0 && t + m < depth) depth = t + m;
    }
    return depth;
  };
  const neg = (n) => ({ x: -n.x, y: -n.y });
  const gateLen = (n, D) => clamp(cfg.approach, m, Math.max(m, depthAlong(n, D) - m));
  const Rc = { x0: room.x0 + m, y0: room.y0 + m, x1: room.x1 - m, y1: room.y1 - m };
  const inRc = (p) => p.x >= Rc.x0 - 1e-6 && p.x <= Rc.x1 + 1e-6 && p.y >= Rc.y0 - 1e-6 && p.y <= Rc.y1 + 1e-6;
  const inFree = (p) => {
    if (!inRc(p)) return false;
    const nt = room.notch;
    return !(nt && p.x > nt.x0 - m + 1e-6 && p.x < nt.x1 + m - 1e-6 && p.y > nt.y0 - m + 1e-6 && p.y < nt.y1 + m - 1e-6);
  };
  const add = (p, n, k) => ({ x: p.x + n.x * k, y: p.y + n.y * k });
  const dot = (a, b) => a.x * b.x + a.y * b.y;
  const center = () => ({ x: clamp((room.x0 + room.x1) / 2, Rc.x0, Rc.x1), y: clamp((room.y0 + room.y1) / 2, Rc.y0, Rc.y1) });

  const verts = [];
  let aIn = 0, aOut = 0;
  const nIn = entry.door ? entry.n : null; // 部屋へ入る向き
  const nOut = exit.door ? exit.n : null; // 部屋から出る向き

  if (entry.door && exit.door) {
    const Din = entry.door, Dout = exit.door;
    aIn = gateLen(nIn, Din); aOut = gateLen(neg(nOut), Dout);
    const d = dot(nIn, nOut);
    let mid = [];
    if (spec.via?.length) {
      mid = spec.via.map((p) => ({ ...p }));
    } else if (d > 0.5) {
      // 向かい合う壁：ゲートの合計が奥行きに収まるよう縮める
      const depth = Math.min(depthAlong(nIn, Din), depthAlong(neg(nOut), Dout));
      if (aIn + aOut > depth - 0.5) {
        const k = Math.max(0.1, depth - 0.5) / (aIn + aOut);
        aIn = Math.max(m, aIn * k); aOut = Math.max(m, aOut * k);
      }
    } else if (d > -0.5) {
      // 隣り合う壁（L字）：2本の戸口の軸の交点
      const k = (Dout.x - Din.x) * nIn.x + (Dout.y - Din.y) * nIn.y;
      const K = add(Din, nIn, k);
      const kOut = (Dout.x - K.x) * nOut.x + (Dout.y - K.y) * nOut.y;
      if (k >= m - 1e-6 && kOut >= m - 1e-6 && inFree(K)) {
        aIn = Math.min(aIn, k); aOut = Math.min(aOut, kOut);
        mid = [K];
      } else {
        warn(`${room.id}: 戸口の軸の交点が内側の矩形の外。部屋の中心を経由する`);
        mid = [center()];
      }
    } else {
      // 同じ壁（U字）
      const depth = Math.min(depthAlong(nIn, Din), depthAlong(neg(nOut), Dout));
      const dd = clamp(depth / 2, Math.max(aIn, aOut) + 1, Math.max(m, depth - m));
      aIn = Math.min(aIn, dd - 0.3); aOut = Math.min(aOut, dd - 0.3);
      mid = [add(Din, nIn, dd), add(Dout, nIn, dd)];
    }
    const Gin = add(Din, nIn, aIn);
    const Gout = add(Dout, nOut, -aOut);
    verts.push(Gin);
    if (!spec.via?.length && d > 0.5) {
      // 向かい合う壁：ずれが小さければ直線、大きければゲートの先でS字に
      const gap = (Gout.x - Gin.x) * nIn.x + (Gout.y - Gin.y) * nIn.y;
      const lat = hypot(Gout.x - Gin.x - nIn.x * gap, Gout.y - Gin.y - nIn.y * gap);
      if (Math.atan2(lat, Math.max(gap, 1e-9)) > cfg.rad.sharpMax) {
        const b = Math.min(2, gap / 3);
        verts.push(add(Gin, nIn, b), add(Gout, nOut, -b));
      }
    }
    verts.push(...mid, Gout);
  } else if (entry.door) {
    // 入口から歩き入り、終点（入口の軸上）まで
    aIn = gateLen(nIn, entry.door);
    const depth = depthAlong(nIn, entry.door);
    const Gin = add(entry.door, nIn, aIn);
    verts.push(Gin);
    if (spec.via?.length) verts.push(...spec.via.map((p) => ({ ...p })));
    if (spec.end) verts.push({ x: spec.end.x, y: spec.end.y }); // 終点を指定（タイムラインの止まる位置・戸口越しの立ち位置）
    else {
      const e = clamp(cfg.endAt * depth, aIn, Math.max(aIn, depth - m));
      verts.push(add(entry.door, nIn, e));
    }
  } else if (exit.door) {
    // 出口の軸上の途中から歩き出す
    aOut = gateLen(neg(nOut), exit.door);
    const depth = depthAlong(neg(nOut), exit.door);
    const dd = clamp(cfg.startAt * depth, Math.min(aOut + 0.5, depth - m), Math.max(m, depth - m));
    aOut = Math.max(0.3, Math.min(aOut, dd - 0.3));
    let start = spec.start ? { x: spec.start.x, y: spec.start.y } : null; // 歩き出す位置を指定できる
    if (start) {
      // 指定した出発点がほぼ出口の軸上（5cm以内。座標の丸め）なら軸に載せ、ゲートより戸口に近ければ
      // ゲートをその点まで縮める（後ろへ戻る動きを作らない）
      const ahead = (exit.door.x - start.x) * nOut.x + (exit.door.y - start.y) * nOut.y;
      const side = Math.abs((exit.door.x - start.x) * nOut.y - (exit.door.y - start.y) * nOut.x);
      if (side < 0.05 && ahead > 0) { start = add(exit.door, nOut, -ahead); aOut = Math.min(aOut, ahead); }
    }
    verts.push(start ?? add(exit.door, nOut, -dd));
    if (spec.via?.length) verts.push(...spec.via.map((p) => ({ ...p })));
    verts.push(add(exit.door, nOut, -aOut));
  } else {
    verts.push(spec.start ? { x: spec.start.x, y: spec.start.y } : center());
    if (spec.via?.length) verts.push(...spec.via.map((p) => ({ ...p })));
    if (spec.end) verts.push({ x: spec.end.x, y: spec.end.y });
  }

  // 自動で足した迂回点（くぼみ回避）を、遠回りが最小になる位置に差し込む
  for (const p of spec.autoVia ?? []) {
    let bi = 1, bc = Infinity;
    for (let i = 0; i + 1 < verts.length; i++) {
      const a = verts[i], b = verts[i + 1];
      const c = hypot(a.x - p.x, a.y - p.y) + hypot(b.x - p.x, b.y - p.y) - hypot(a.x - b.x, a.y - b.y);
      if (c < bc) { bc = c; bi = i + 1; }
    }
    verts.splice(bi, 0, { x: p.x, y: p.y });
  }
  for (const v of verts) if (!inFree(v)) warn(`${room.id}: 頂点 (${v.x.toFixed(2)}, ${v.y.toFixed(2)}) が内側の矩形（壁から ${m.toFixed(2)}m）の外`);
  return { verts, aIn, aOut };
}

// ------------------------------------------------------------------ 経路の形：折れ線＋円弧（設計 3.2節・4.1節・5.1節）
function buildGeometry(Vin, cfg) {
  const V = [];
  for (const p of Vin) {
    const q = V[V.length - 1];
    if (q && hypot(p.x - q.x, p.y - q.y) < 1e-7) {
      if (p.isDoor) Object.assign(q, { isDoor: true, doorIdx: p.doorIdx, dir: p.dir, gateIn: p.gateIn, gateOut: p.gateOut, doorTo: p.doorTo, room: p.room });
      continue;
    }
    V.push({ ...p });
  }
  const n = V.length;
  if (n < 2) return { V, segs: [], length: 0, th0: 0, thEnd: 0, I: 0, corners: [], vs: V.map(() => 0) };
  const u = [], len = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = V[i + 1].x - V[i].x, dy = V[i + 1].y - V[i].y, l = hypot(dx, dy);
    u.push({ x: dx / l, y: dy / l }); len.push(l);
  }
  const phi = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) phi[i] = Math.atan2(u[i - 1].x * u[i].y - u[i - 1].y * u[i].x, u[i - 1].x * u[i].x + u[i - 1].y * u[i].y);
  const prot = (i) => !!(V[i].isDoor || V[i + 1].isDoor); // 区間 i（V[i]→V[i+1]）が戸口の保護区間か
  const isCorner = (i) => i >= 1 && i <= n - 2 && Math.abs(phi[i]) > 1e-9;
  const canRound = (i) => isCorner(i) && !V[i].stop && Math.abs(phi[i]) < Math.PI - 1e-3;
  const r = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (!canRound(i)) continue;
    const t = Math.tan(Math.abs(phi[i]) / 2);
    const avP = prot(i - 1) ? 0 : len[i - 1] * (canRound(i - 1) ? 0.5 : 1);
    const avN = prot(i) ? 0 : len[i] * (canRound(i + 1) ? 0.5 : 1);
    const rr = Math.min(cfg.rPref, avP / t, avN / t);
    r[i] = rr < 1e-3 ? 0 : rr;
  }

  const segs = [], corners = [], vs = new Array(n).fill(0);
  let s = 0, th = Math.atan2(u[0].y, u[0].x), I = 0, cur = { x: V[0].x, y: V[0].y };
  const th0 = th;
  const pushLine = (a, b) => {
    const l = hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-9) return;
    segs.push({ kind: 'line', s0: s, len: l, x0: a.x, y0: a.y, x1: b.x, y1: b.y, th0: th, k: 0, I0: I });
    I += th * l; s += l;
  };
  for (let i = 1; i < n; i++) {
    const inner = i < n - 1;
    const T = inner && r[i] > 0 ? r[i] * Math.tan(Math.abs(phi[i]) / 2) : 0;
    const end = { x: V[i].x - u[i - 1].x * T, y: V[i].y - u[i - 1].y * T };
    pushLine(cur, end);
    vs[i] = s;
    if (inner && Math.abs(phi[i]) > 1e-9) {
      if (r[i] > 0) {
        const sg = Math.sign(phi[i]), rr = r[i];
        const c = { x: end.x + -u[i - 1].y * sg * rr, y: end.y + u[i - 1].x * sg * rr };
        const arcLen = rr * Math.abs(phi[i]);
        const out = { x: V[i].x + u[i].x * T, y: V[i].y + u[i].y * T };
        const a0 = Math.atan2(end.y - c.y, end.x - c.x);
        segs.push({ kind: 'arc', s0: s, len: arcLen, x0: end.x, y0: end.y, x1: out.x, y1: out.y, cx: c.x, cy: c.y, r: rr, sg, a0, th0: th, k: sg / rr, I0: I });
        corners.push({ vi: i, s0: s, s1: s + arcLen, phi: phi[i], r: rr, kind: 'arc' });
        I += th * arcLen + 0.5 * (sg / rr) * arcLen * arcLen; s += arcLen; th += phi[i];
        cur = out;
      } else {
        corners.push({ vi: i, s0: s, s1: s, phi: phi[i], r: 0, kind: 'kink' });
        th += phi[i];
        cur = { x: V[i].x, y: V[i].y };
      }
    } else cur = end;
  }
  return { V, segs, length: s, th0, thEnd: th, I, corners, vs };
}

function findSeg(segs, s) {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].s0 <= s) lo = mid; else hi = mid - 1;
  }
  return segs[lo];
}
function posAt(geo, s) {
  const { segs } = geo;
  if (!segs.length) return { x: geo.V[0].x, y: geo.V[0].y, th: 0 };
  s = clamp(s, 0, geo.length);
  const g = findSeg(segs, s), l = s - g.s0;
  if (g.kind === 'line') {
    const f = g.len > 0 ? l / g.len : 0;
    return { x: g.x0 + (g.x1 - g.x0) * f, y: g.y0 + (g.y1 - g.y0) * f, th: g.th0 };
  }
  const a = g.a0 + (g.sg * l) / g.r;
  return { x: g.cx + g.r * Math.cos(a), y: g.cy + g.r * Math.sin(a), th: g.th0 + g.k * l };
}
function thetaAt(geo, s) {
  if (!geo.segs.length) return 0;
  if (s <= 0) return geo.th0;
  if (s >= geo.length) return geo.thEnd;
  const g = findSeg(geo.segs, s);
  return g.th0 + g.k * (s - g.s0);
}
function ThetaAt(geo, s) {
  if (!geo.segs.length) return 0;
  if (s <= 0) return geo.th0 * s;
  if (s >= geo.length) return geo.I + geo.thEnd * (s - geo.length);
  const g = findSeg(geo.segs, s), l = s - g.s0;
  return g.I0 + g.th0 * l + 0.5 * g.k * l * l;
}
/** 見る方位：弧長の窓（後ろ Lb、前 Lf）で平均した進行方位。 */
const headingAt = (geo, s, cfg) => (ThetaAt(geo, s + cfg.Lf) - ThetaAt(geo, s - cfg.Lb)) / cfg.L;
const headingRateAt = (geo, s, cfg) => (thetaAt(geo, s + cfg.Lf) - thetaAt(geo, s - cfg.Lb)) / cfg.L;

// ------------------------------------------------------------------ 角の判定と、止まる角の選び方（設計 3.3節）
const SCAN = 0.02;
function findViolation(geo, cfg) {
  const lim = cfg.rad.yawWalk * cfg.planMargin;
  for (let s = 0; s <= geo.length + 1e-9; s += SCAN) {
    if (cfg.vDoor * Math.abs(headingRateAt(geo, s, cfg)) > lim) return s;
  }
  return null;
}
function slowSpans(geo, cfg) {
  const lim = cfg.rad.yawWalk * cfg.planMargin, out = [];
  let open = null;
  for (let s = 0; s <= geo.length + 1e-9; s += SCAN) {
    const bad = cfg.vWalk * Math.abs(headingRateAt(geo, s, cfg)) > lim;
    if (bad && open === null) open = s;
    if (!bad && open !== null) { out.push([open, s]); open = null; }
  }
  if (open !== null) out.push([open, geo.length]);
  const pad = 0.1, merged = [];
  for (const [a, b] of out) {
    const A = Math.max(0, a - pad), B = Math.min(geo.length, b + pad);
    if (merged.length && A <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = B; else merged.push([A, B]);
  }
  return merged;
}
function planLegs(Vs, cfg, stopsOut, warn) {
  const geo = buildGeometry(Vs, cfg);
  const sv = findViolation(geo, cfg);
  if (sv === null) return [geo];
  let best = null;
  for (const c of geo.corners) {
    if (c.s1 < sv - cfg.Lb - 1e-9 || c.s0 > sv + cfg.Lf + 1e-9) continue; // 窓に入らない角は関係ない
    if (!best || Math.abs(c.phi) > Math.abs(best.phi)) best = c;
  }
  if (!best) { warn(`角速度の上限を満たせない区間がある（s=${sv.toFixed(2)}m）`); return [geo]; }
  const i = best.vi, v = geo.V[i];
  stopsOut.push({ x: v.x, y: v.y, phi: best.phi, room: v.room });
  const V1 = geo.V.slice(0, i + 1).map((p) => ({ ...p }));
  const V2 = geo.V.slice(i).map((p) => ({ ...p }));
  return [...planLegs(V1, cfg, stopsOut, warn), ...planLegs(V2, cfg, stopsOut, warn)];
}

// ------------------------------------------------------------------ 速さのプロファイル（設計 4.2節・9.4節）
// ゾーン [{s0,s1,v}]（隙間なく並ぶ）から、[変速][一定][変速] の列を作る。始まりと終わりは静止。
function buildSpeedProfile(zonesIn, cfg, warn, label) {
  let zones = zonesIn.map((z) => ({ ...z }));
  const merge = () => {
    const o = [];
    for (const z of zones) {
      if (z.s1 - z.s0 < 1e-9) continue;
      const q = o[o.length - 1];
      if (q && Math.abs(q.v - z.v) < 1e-9) q.s1 = z.s1; else o.push({ ...z });
    }
    zones = o;
  };
  merge();
  const Te = cfg.Te;
  for (let guard = 0; guard < 200; guard++) {
    let changed = false;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i], len = z.s1 - z.s0;
      const vin = i === 0 ? 0 : zones[i - 1].v, vout = i === zones.length - 1 ? 0 : zones[i + 1].v;
      const dUp = vin < z.v ? ((vin + z.v) / 2) * Te : 0, dDown = vout < z.v ? ((z.v + vout) / 2) * Te : 0;
      if (dUp + dDown <= len + 1e-9) continue;
      if (z.v > cfg.vDoor + 1e-9) { z.v = cfg.vDoor; warn(`${label}: 速いゾーンが短く変速が入らない（${len.toFixed(2)}m）ため ${cfg.vDoor}m/s に下げた`); }
      else {
        const vFit = len / Te - (vin + vout) / 2;
        z.v = Math.max(Math.min(z.v, vFit), Math.max(vin, vout) > 0 ? Math.max(vin, vout) : 1e-3);
        if (dUp + dDown > len) z.v = Math.max(1e-3, len / Te);
        warn(`${label}: 短いゾーン（${len.toFixed(2)}m）の速さを ${z.v.toFixed(2)}m/s に下げた`);
      }
      changed = true; break;
    }
    if (!changed) break;
    merge();
  }
  const subs = [];
  let t = 0, s = 0;
  zones.forEach((z, i) => {
    const len = z.s1 - z.s0;
    const vin = i === 0 ? 0 : zones[i - 1].v, vout = i === zones.length - 1 ? 0 : zones[i + 1].v;
    const up = vin < z.v ? { v0: vin, v1: z.v } : null, down = vout < z.v ? { v0: z.v, v1: vout } : null;
    const dUp = up ? ((up.v0 + up.v1) / 2) * Te : 0, dDown = down ? ((down.v0 + down.v1) / 2) * Te : 0;
    const cruise = len - dUp - dDown;
    if (up) { subs.push({ type: 'ramp', t0: t, dt: Te, s0: s, v0: up.v0, v1: up.v1 }); t += Te; s += dUp; }
    if (cruise > 1e-9) { subs.push({ type: 'cruise', t0: t, dt: cruise / z.v, s0: s, v0: z.v, v1: z.v }); t += cruise / z.v; s += cruise; }
    if (down) { subs.push({ type: 'ramp', t0: t, dt: Te, s0: s, v0: down.v0, v1: down.v1 }); t += Te; s += dDown; }
  });
  return { subs, duration: t, length: s, zones };
}
// 角度の動き（turn）も同じ形：静止→加速（smoothstep）→一定→減速→静止
function buildTurnProfile(absDelta, rate, Te) {
  const subs = [];
  if (absDelta >= rate * Te) {
    const tc = absDelta / rate - Te;
    subs.push({ type: 'ramp', t0: 0, dt: Te, s0: 0, v0: 0, v1: rate });
    subs.push({ type: 'cruise', t0: Te, dt: tc, s0: (rate * Te) / 2, v0: rate, v1: rate });
    subs.push({ type: 'ramp', t0: Te + tc, dt: Te, s0: (rate * Te) / 2 + rate * tc, v0: rate, v1: 0 });
    return { subs, duration: tc + 2 * Te, length: absDelta };
  }
  const wp = absDelta / Te;
  subs.push({ type: 'ramp', t0: 0, dt: Te, s0: 0, v0: 0, v1: wp });
  subs.push({ type: 'ramp', t0: Te, dt: Te, s0: (wp * Te) / 2, v0: wp, v1: 0 });
  return { subs, duration: 2 * Te, length: absDelta };
}
function evalSubs(prof, tau) {
  const subs = prof.subs;
  if (!subs.length) return { s: 0, v: 0 };
  tau = clamp(tau, 0, prof.duration);
  let lo = 0, hi = subs.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (subs[mid].t0 <= tau) lo = mid; else hi = mid - 1; }
  const q = subs[lo], d = clamp(tau - q.t0, 0, q.dt);
  if (q.type === 'cruise') return { s: q.s0 + q.v0 * d, v: q.v0 };
  const u = d / q.dt;
  return { s: q.s0 + q.v0 * d + (q.v1 - q.v0) * q.dt * (u * u * u - (u * u * u * u) / 2), v: q.v0 + (q.v1 - q.v0) * smooth(u) };
}

// ------------------------------------------------------------------ 本体
export function buildRail(input = {}) {
  const cfg = resolveConfig(input.config);
  const rooms = input.rooms ?? [], doors = input.doors ?? [];
  const roomSpecs = input.roomSpecs ?? {};
  const warnings = [];
  const warn = (msg) => { if (!warnings.includes(msg)) warnings.push(msg); };
  const roomById = new Map(rooms.map((r) => [r.id, r]));

  // 戸口の索引
  const doorsOf = new Map(); // 部屋 → [{idx, other, outN(部屋から外へ向かう単位法線), D, from}]
  const pairDoor = new Map();
  doors.forEach((d, idx) => {
    const n = { x: d.nx, y: d.ny }, D = { x: d.x, y: d.y };
    const push = (id, rec) => { if (!doorsOf.has(id)) doorsOf.set(id, []); doorsOf.get(id).push(rec); };
    push(d.from, { idx, other: d.to, outN: n, D, isFrom: true });
    push(d.to, { idx, other: d.from, outN: { x: -n.x, y: -n.y }, D, isFrom: false });
    pairDoor.set(`${d.from}|${d.to}`, { idx, n, D });
    pairDoor.set(`${d.to}|${d.from}`, { idx, n: { x: -n.x, y: -n.y }, D });
  });

  // 訪れる順 → 戸口でつながる塊（グループ）
  let seq = (input.order ?? []).filter((id, i, a) => {
    if (!roomById.has(id)) { warn(`未知の部屋ID: ${id}`); return false; }
    return i === 0 || id !== a[i - 1];
  });
  const bfs = (a, b) => {
    const prev = new Map([[a, null]]), q = [a];
    while (q.length) {
      const x = q.shift();
      if (x === b) break;
      for (const e of doorsOf.get(x) ?? []) if (!prev.has(e.other)) { prev.set(e.other, x); q.push(e.other); }
    }
    if (!prev.has(b)) return null;
    const path = [];
    for (let x = b; x !== null; x = prev.get(x)) path.unshift(x);
    return path;
  };
  if (cfg.connect === 'walk') {
    const ex = [];
    seq.forEach((id, i) => {
      if (i === 0) { ex.push(id); return; }
      const p = bfs(seq[i - 1], id);
      if (!p) { warn(`${seq[i - 1]} から ${id} へ戸口でつながる道がない`); ex.push(id); } else ex.push(...p.slice(1));
    });
    seq = ex;
  }
  const groups = [];
  seq.forEach((id, i) => {
    if (i > 0 && pairDoor.has(`${seq[i - 1]}|${id}`)) groups[groups.length - 1].push(id); else groups.push([id]);
  });

  // 1グループ分の頂点列
  const auto = new Map(); // 部屋ID → くぼみ回避の迂回点
  const buildGroupVertices = (g) => {
    const links = [];
    for (let j = 0; j + 1 < g.length; j++) links.push(pairDoor.get(`${g[j]}|${g[j + 1]}`));
    const first = roomById.get(g[0]);
    const exitIn = links[0] ?? null;
    // 先頭の部屋：入口になる戸口（暗転で飛んでくるときは戸口の中心から始める）
    let startEntry = null;
    if (!roomSpecs[first.id]?.start) { // start を指定した部屋は、その点から歩き出す（戸口から始めない）
      const cands = (doorsOf.get(first.id) ?? []).filter((e) => !exitIn || e.idx !== exitIn.idx);
      cands.sort((a, b) => (a.isFrom ? 1 : 0) - (b.isFrom ? 1 : 0)); // 「to = この部屋」の戸口（順路の入口）を優先
      if (cands.length) startEntry = { door: cands[0].D, n: { x: -cands[0].outN.x, y: -cands[0].outN.y }, idx: cands[0].idx, start: true };
    }
    const per = g.map((id, j) => {
      const room = roomById.get(id);
      const entry = j > 0 ? { door: links[j - 1].D, n: links[j - 1].n, idx: links[j - 1].idx } : startEntry ?? { point: true };
      const exit = j < g.length - 1 ? { door: links[j].D, n: links[j].n, idx: links[j].idx } : { point: true };
      const spec = { ...(roomSpecs[id] ?? {}), autoVia: auto.get(id) };
      return { room, entry, exit, ...roomVertices(room, entry, exit, spec, cfg, warn) };
    });
    const V = [];
    const tag = (p, room, extra) => ({ x: p.x, y: p.y, room, ...extra });
    per.forEach((p, j) => {
      if (j === 0 && p.entry.door) V.push(tag(p.entry.door, p.room.id, { isDoor: true, doorIdx: p.entry.idx, dir: p.entry.n, gateIn: 0, gateOut: p.aIn, doorTo: p.room.id }));
      for (const v of p.verts) V.push(tag(v, p.room.id));
      if (p.exit.door) {
        const nx = per[j + 1];
        V.push(tag(p.exit.door, nx.room.id, { isDoor: true, doorIdx: p.exit.idx, dir: p.exit.n, gateIn: p.aOut, gateOut: nx.aIn, doorTo: nx.room.id }));
      }
    });
    return V;
  };

  // くぼみ（notch）との距離を確かめ、足りなければ迂回点を足して作り直す。
  // 戸口のゲート（壁に垂直な直線）は動かせないので、そこは判定から外す。
  const m = cfg.m;
  // 戸口の中心そのものが、くぼみに近すぎることがある（レイアウト側の問題）。その戸口のゲートと、
  // ゲートを出てから GATE_EASE の間は、くぼみとの距離が足りなくても迂回点を足さない（直線は動かせない）。
  const mh = cfg.HT + cfg.clearMin + 0.05; // 判定は下限（＋余裕0.05m）、迂回点の位置は目標の距離 m で決める
  const GATE_EASE = 2.5;
  const nearForcedGate = (geo, s, room) => {
    const nt = room.notch;
    for (let i = 0; i < geo.V.length; i++) {
      const v = geo.V[i];
      if (!v.isDoor) continue;
      const lo = geo.vs[i] - v.gateIn, hi = geo.vs[i] + v.gateOut;
      if (s < lo - GATE_EASE || s > hi + GATE_EASE) continue;
      const dx = Math.max(nt.x0 - v.x, 0, v.x - nt.x1), dy = Math.max(nt.y0 - v.y, 0, v.y - nt.y1);
      if (s >= lo && s <= hi) return true; // ゲートの中は常に固定
      if (hypot(dx, dy) < mh) return true; // 戸口の中心がもともと近い
    }
    return false;
  };
  const notchHits = (legs, ids) => {
    const out = new Map();
    for (const geo of legs) {
      for (const id of ids) {
        const room = roomById.get(id), nt = room.notch;
        if (!nt) continue;
        let run = [];
        const flush = () => {
          if (!run.length) return;
          const mid = run[run.length >> 1];
          const prev = out.get(id);
          if (!prev || run.length > prev.len) out.set(id, { p: mid, len: run.length });
          run = [];
        };
        for (let s = 0; s <= geo.length; s += 0.05) {
          const p = posAt(geo, s);
          const hit = p.x > nt.x0 - mh && p.x < nt.x1 + mh && p.y > nt.y0 - mh && p.y < nt.y1 + mh && !nearForcedGate(geo, s, room);
          if (hit) run.push(p); else flush();
        }
        flush();
      }
    }
    return out;
  };
  const notchEscape = (room, p) => {
    const nt = room.notch, e = 0.15;
    const cands = [
      { x: nt.x0 - m - e, y: p.y }, { x: nt.x1 + m + e, y: p.y },
      { x: p.x, y: nt.y0 - m - e }, { x: p.x, y: nt.y1 + m + e },
    ].filter((c) => c.x >= room.x0 + m - 1e-6 && c.x <= room.x1 - m + 1e-6 && c.y >= room.y0 + m - 1e-6 && c.y <= room.y1 - m + 1e-6);
    cands.sort((a, b) => hypot(a.x - p.x, a.y - p.y) - hypot(b.x - p.x, b.y - p.y));
    return cands[0] ?? null;
  };

  const stopCorners = [];
  const groupLegs = []; // 各グループの脚（geo）の配列
  groups.forEach((g, gi) => {
    let legs, found;
    for (let pass = 0; pass <= 8; pass++) {
      found = [];
      legs = planLegs(buildGroupVertices(g), cfg, found, warn);
      const hits = notchHits(legs, g);
      if (!hits.size) break;
      if (pass === 8) { warn(`くぼみとの距離を確保できない部屋がある: ${[...hits.keys()].join(', ')}`); break; }
      for (const [id, h] of hits) {
        const via = notchEscape(roomById.get(id), h.p);
        if (!via) { warn(`${id}: くぼみを避ける迂回点を置けない`); continue; }
        auto.set(id, [...(auto.get(id) ?? []), via]);
      }
    }
    for (const sc of found) stopCorners.push({ ...sc, group: gi });
    groupLegs.push(legs);
  });

  // 脚ごとの付帯情報
  const legs = [];
  let offset = 0;
  groupLegs.forEach((gl, gi) => {
    gl.forEach((geo, li) => {
      const V = geo.V;
      const doorList = [];
      V.forEach((v, i) => { if (v.isDoor) doorList.push({ vi: i, s: geo.vs[i], doorIdx: v.doorIdx, room: v.doorTo, gateIn: v.gateIn, gateOut: v.gateOut, x: v.x, y: v.y, dir: v.dir, atStart: i === 0 }); });
      const startRoom = V[0].room;
      const spans = []; // 部屋ごとの弧長の範囲
      let cur = startRoom, s0 = 0;
      for (const d of doorList) { if (d.atStart) continue; spans.push({ room: cur, s0, s1: d.s }); cur = d.room; s0 = d.s; }
      spans.push({ room: cur, s0, s1: geo.length });
      legs.push({ index: legs.length, group: gi, indexInGroup: li, geo, V, doors: doorList, startRoom, spans, offset, length: geo.length, slow: slowSpans(geo, cfg) });
      offset += geo.length;
    });
  });
  const totalLength = offset;

  // 保持（hold）の位置：部屋の区間の中ほど（ゲートの外側に寄せる）
  const holdsByLeg = new Map();
  for (const [id, spec] of Object.entries(roomSpecs)) {
    if (!(spec.hold > 0) || !roomById.has(id)) continue;
    let best = null;
    for (const lg of legs) for (const sp of lg.spans) if (sp.room === id && (!best || sp.s1 - sp.s0 > best.sp.s1 - best.sp.s0)) best = { lg, sp };
    if (!best) { warn(`hold を指定した部屋 ${id} が経路にない`); continue; }
    const { lg, sp } = best;
    let lo = sp.s0, hi = sp.s1;
    for (const d of lg.doors) { if (Math.abs(d.s - sp.s0) < 1e-6) lo = Math.max(lo, d.s + d.gateOut); if (Math.abs(d.s - sp.s1) < 1e-6) hi = Math.min(hi, d.s - d.gateIn); }
    const f = spec.holdAt ?? 0.5;
    let sh = sp.s0 + f * (sp.s1 - sp.s0);
    if (hi > lo) sh = clamp(sh, lo, hi);
    if (!holdsByLeg.has(lg.index)) holdsByLeg.set(lg.index, []);
    holdsByLeg.get(lg.index).push({ s: sh, seconds: spec.hold, room: id });
  }

  // 段（phase）の表を作る
  const phases = [];
  const events = [];
  let t = 0;
  const legZones = (lg, a, b) => {
    const items = [];
    for (const d of lg.doors) items.push({ s0: d.s - d.gateIn, s1: d.s + d.gateOut, v: cfg.vDoor });
    for (const [x, y] of lg.slow) items.push({ s0: x, s1: y, v: cfg.vDoor });
    for (const sp of lg.spans) {
      const sv = roomSpecs[sp.room]?.speed;
      if (sv == null) continue;
      if (sv !== cfg.vDoor && sv !== cfg.vWalk) { warn(`${sp.room}: speed は ${cfg.vDoor} か ${cfg.vWalk} のみ（${sv} は無視）`); continue; }
      items.push({ s0: sp.s0, s1: sp.s1, v: sv });
    }
    const cuts = new Set([a, b]);
    for (const it of items) { if (it.s0 > a && it.s0 < b) cuts.add(it.s0); if (it.s1 > a && it.s1 < b) cuts.add(it.s1); }
    const xs = [...cuts].sort((p, q) => p - q), zs = [];
    for (let i = 0; i + 1 < xs.length; i++) {
      const mid = (xs[i] + xs[i + 1]) / 2;
      let v = cfg.vWalk;
      for (const it of items) if (mid > it.s0 && mid < it.s1) v = Math.min(v, it.v);
      zs.push({ s0: xs[i] - a, s1: xs[i + 1] - a, v });
    }
    return zs;
  };
  const yawEnd = (lg) => headingAt(lg.geo, lg.length, cfg);
  const yawStart = (lg) => headingAt(lg.geo, 0, cfg);
  let dips = 0, turnTime = 0, holdTime = 0, dipTime = 0;
  groupLegs.forEach((gl, gi) => {
    if (gi > 0 && cfg.connect === 'dip') {
      phases.push({ type: 'dip', t0: t, t1: t + 2 * cfg.dip, fromLeg: legs.findIndex((l) => l.group === gi) - 1, toLeg: legs.findIndex((l) => l.group === gi) });
      events.push({ type: 'dip', t, to: legs.find((l) => l.group === gi).startRoom });
      t += 2 * cfg.dip; dips++; dipTime += 2 * cfg.dip;
    }
    const glegs = legs.filter((l) => l.group === gi);
    glegs.forEach((lg, li) => {
      if (li > 0) {
        const prev = glegs[li - 1];
        const y0 = yawEnd(prev), dY = wrapPi(yawStart(lg) - y0);
        if (Math.abs(dY) > 1e-6) {
          const prof = buildTurnProfile(Math.abs(dY), cfg.rad.turnRate, cfg.turnTe);
          const p0 = posAt(lg.geo, 0);
          phases.push({ type: 'turn', t0: t, t1: t + prof.duration, leg: lg.index, x: p0.x, y: p0.y, yaw0: y0, dYaw: dY, prof, heading: p0.th, room: lg.startRoom });
          events.push({ type: 'turn', t, t1: t + prof.duration, x: p0.x, y: p0.y, deg: (dY * 180) / Math.PI, room: lg.startRoom });
          t += prof.duration; turnTime += prof.duration;
        }
      }
      const holds = (holdsByLeg.get(lg.index) ?? []).sort((a, b) => a.s - b.s);
      const cuts = [0, ...holds.map((h) => h.s), lg.length];
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k], b = cuts[k + 1];
        if (b - a > 1e-3) {
          const prof = buildSpeedProfile(legZones(lg, a, b), cfg, warn, `脚${lg.index}`);
          phases.push({ type: 'move', t0: t, t1: t + prof.duration, leg: lg.index, sA: a, sB: b, prof });
          t += prof.duration;
        }
        if (k < holds.length) {
          const h = holds[k];
          phases.push({ type: 'hold', t0: t, t1: t + h.seconds, leg: lg.index, s: h.s });
          events.push({ type: 'hold', t, t1: t + h.seconds, room: h.room });
          t += h.seconds; holdTime += h.seconds;
        }
      }
    });
  });
  const duration = t;
  const phaseT0 = phases.map((p) => p.t0);

  // ---- at(t)
  const roomAtLeg = (lg, s) => {
    let id = lg.startRoom;
    for (const d of lg.doors) if (!d.atStart && s >= d.s - 1e-9) id = d.room;
    return id;
  };
  const evalPhase = (ph, tt) => {
    if (ph.type === 'move') {
      const lg = legs[ph.leg], geo = lg.geo;
      const { s: sl, v } = evalSubs(ph.prof, tt - ph.t0);
      const s = clamp(ph.sA + sl, 0, geo.length);
      const p = posAt(geo, s);
      return { x: p.x, y: p.y, yaw: headingAt(geo, s, cfg), heading: p.th, speed: v, roomId: roomAtLeg(lg, s), s: lg.offset + s, legIndex: lg.index, yawRate: headingRateAt(geo, s, cfg) * v };
    }
    if (ph.type === 'hold') {
      const lg = legs[ph.leg], geo = lg.geo, p = posAt(geo, ph.s);
      return { x: p.x, y: p.y, yaw: headingAt(geo, ph.s, cfg), heading: p.th, speed: 0, roomId: roomAtLeg(lg, ph.s), s: lg.offset + ph.s, legIndex: lg.index, yawRate: 0 };
    }
    if (ph.type === 'turn') {
      const lg = legs[ph.leg];
      const { s: a, v } = evalSubs(ph.prof, tt - ph.t0);
      const sgn = Math.sign(ph.dYaw);
      return { x: ph.x, y: ph.y, yaw: ph.yaw0 + sgn * a, heading: ph.heading, speed: 0, roomId: ph.room, s: lg.offset, legIndex: lg.index, yawRate: sgn * v };
    }
    return null;
  };
  const edgePose = (legIndex, atEnd) => {
    // 脚の始まり／終わりでの静止した姿勢
    const lg = legs[legIndex], s = atEnd ? lg.length : 0, p = posAt(lg.geo, s);
    return { x: p.x, y: p.y, yaw: headingAt(lg.geo, s, cfg), heading: p.th, speed: 0, roomId: roomAtLeg(lg, s), s: lg.offset + s, legIndex, yawRate: 0 };
  };
  function at(tt) {
    const t = clamp(tt, 0, duration);
    if (!phases.length) return { t, x: 0, y: 0, yaw: 0, heading: 0, speed: 0, roomId: null, s: 0, phase: 'none', fade: 0, yawRate: 0, legIndex: -1 };
    let lo = 0, hi = phases.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (phaseT0[mid] <= t) lo = mid; else hi = mid - 1; }
    const ph = phases[lo];
    if (ph.type === 'dip') {
      const u = (t - ph.t0) / cfg.dip;
      const first = u < 1;
      const base = first ? edgePose(ph.fromLeg, true) : edgePose(ph.toLeg, false);
      const fade = first ? smooth(u) : 1 - smooth(u - 1);
      return { t, ...base, yaw: wrapPi(base.yaw), phase: 'dip', fade };
    }
    const e = evalPhase(ph, t);
    return { t, ...e, yaw: wrapPi(e.yaw), phase: ph.type, fade: 0 };
  }

  // ---- 戸口を通る時刻
  const timeAtLegS = (lg, s) => {
    for (const ph of phases) {
      if (ph.type !== 'move' || ph.leg !== lg.index || s < ph.sA - 1e-9 || s > ph.sB + 1e-9) continue;
      let a = ph.t0, b = ph.t1;
      for (let i = 0; i < 60; i++) { const mid = (a + b) / 2; if (ph.sA + evalSubs(ph.prof, mid - ph.t0).s < s) a = mid; else b = mid; }
      return (a + b) / 2;
    }
    return null;
  };
  const doorChecks = [];
  for (const lg of legs) {
    for (const d of lg.doors) {
      const tD = timeAtLegS(lg, d.s);
      if (tD === null) continue;
      events.push({ type: 'door', t: tD, doorIdx: d.doorIdx, to: d.room, x: d.x, y: d.y, atStart: d.atStart });
      // ゲート区間（戸口の前後）に円弧が重ならないこと
      let gateArc = false;
      for (const sg of lg.geo.segs) if (sg.kind === 'arc' && sg.s0 < d.s + d.gateOut - 1e-9 && sg.s0 + sg.len > d.s - d.gateIn + 1e-9) gateArc = true;
      doorChecks.push({ doorIdx: d.doorIdx, leg: lg.index, t: tD, s: d.s, gateIn: d.gateIn, gateOut: d.gateOut, x: d.x, y: d.y, dir: Math.atan2(d.dir.y, d.dir.x), gateArc });
    }
  }
  events.sort((a, b) => a.t - b.t);

  // ---- 角の分類（歩く／遅くして曲がる／止まる）
  const lim = cfg.rad.yawWalk * cfg.planMargin;
  const classes = { walk: 0, slow: 0, stop: stopCorners.length };
  const cornerList = [];
  for (const lg of legs) {
    for (const c of lg.geo.corners) {
      if (Math.abs(c.phi) < 1 * D2R) continue;
      let kmax = 0;
      for (let s = Math.max(0, c.s0 - cfg.Lf); s <= Math.min(lg.length, c.s1 + cfg.Lb); s += 0.05) kmax = Math.max(kmax, Math.abs(headingRateAt(lg.geo, s, cfg)));
      const cls = cfg.vWalk * kmax <= lim ? 'walk' : 'slow';
      classes[cls]++;
      const v = lg.V[c.vi];
      cornerList.push({ x: v.x, y: v.y, phiDeg: (c.phi * 180) / Math.PI, r: c.r, cls, room: v.room, leg: lg.index });
    }
  }
  for (const sc of stopCorners) cornerList.push({ x: sc.x, y: sc.y, phiDeg: (sc.phi * 180) / Math.PI, r: 0, cls: 'stop', room: sc.room });

  // ---- 図に描く形
  const shapes = {
    legs: legs.map((lg) => ({
      index: lg.index, group: lg.group,
      items: lg.geo.segs.map((g) => (g.kind === 'line'
        ? { kind: 'line', x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, s0: g.s0, len: g.len }
        : { kind: 'arc', x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, cx: g.cx, cy: g.cy, r: g.r, sg: g.sg, a0: g.a0, a1: g.a0 + (g.sg * g.len) / g.r, s0: g.s0, len: g.len })),
    })),
    stops: stopCorners.map((s) => ({ x: s.x, y: s.y, deg: (s.phi * 180) / Math.PI })),
    corners: cornerList,
  };

  const visited = [];
  for (const g of groups) for (const id of g) visited.push(id);
  const stats = {
    rooms: visited.length, groups: groups.length, doors: doorChecks.length,
    length: totalLength, duration, dips, dipTime, turnTime, holdTime,
    corners: { total: classes.walk + classes.slow + classes.stop, ...classes },
    legs: legs.length,
  };
  return {
    config: cfg, duration, at, shapes, stats, events, warnings, legs, phases, groups,
    verify: { doorChecks, corners: cornerList },
  };
}
