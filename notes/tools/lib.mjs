// walk-in-treemap 順路・尺の計算ライブラリ（計画用の見積もり）
//
// notes/rail-camera.md の方式（戸口ゲート＋折れ線＋円弧、0/0.8/1.4m/s の3段、
// 0.5秒の smoothstep 変速、窓平均による角の判定、止まって向きを変える turn）を
// 簡略化して再現し、区間ごとの距離と秒数を見積もる。
// 実装（site 側の rail.js）は読み込み時に正確な秒数を計算し直す。ここでの値は
// 「計画の段階で尺に収まるか」を判断するためのもの。
//
// 依存なし（Node.js 18 以降）。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ---------------------------------------------------------------- 定数
// rail-camera.md 10章の初期値。角の扱いは同 13章 論点1 の (b)「窓 1m＋5m、歩行中 15°/s」（relaxedYaw。2026-12-12 統合で (a) から変更：
// 経済協力費の角で壁を見つめて止まる画をなくすため。戸口での見る方位の最大も 62° → 47° に下がる）。
export const P = {
  vWalk: 1.4, vDoor: 0.8, Te: 0.5,
  HT: 0.15, clear: 0.6, approach: 1.5, sharpMax: 10 * Math.PI / 180,
  rPref: 8,
  Lb: 1, Lf: 5,
  yawWalk: 15 * Math.PI / 180,
  turnRate: 12 * Math.PI / 180, turnEase: 0.75,
  pitchRate: 4 * Math.PI / 180,
  dip: 0.3,                 // 黒へ 0.3 秒、戻すのに 0.3 秒
  turnIgnore: 3 * Math.PI / 180,   // これより小さい向き直りは turn を入れない
};

// ---------------------------------------------------------------- データ
export function loadLayout() {
  return JSON.parse(readFileSync(resolve(ROOT, 'spike/out/recommended.json'), 'utf8'));
}
export function loadBudget() {
  return JSON.parse(readFileSync(resolve(ROOT, 'data/budget.json'), 'utf8'));
}

// 「社会保障関係費/年金給付費」の形のIDで budget.json の値（億円）を引く。'総額' は total。
export function budgetValue(budget, id) {
  if (id === '総額') return budget.total;
  const parts = id.split('/');
  let node = { children: budget.children };
  for (const p of parts) {
    node = (node.children || []).find((c) => c.name === p);
    if (!node) return undefined;
  }
  return node.value;
}
export function budgetSource(budget, id) {
  if (id === '総額') return budget.sources.find((s) => s.url.includes('46_report'))?.url;
  const parts = id.split('/');
  let node = { children: budget.children };
  for (const p of parts) node = (node.children || []).find((c) => c.name === p);
  return node?.source;
}

// 金額の書式（notes/decisions.md）：1兆円以上は「39.1兆円」、1兆円未満は「4,930億円」。
export function fmtAmount(oku) {
  if (oku >= 10000) return (Math.round(oku / 1000) / 10).toFixed(1) + '兆円';
  return Math.round(oku).toLocaleString('en-US') + '億円';
}

// ---------------------------------------------------------------- 幾何
const add = (p, v, k = 1) => ({ x: p.x + v.x * k, y: p.y + v.y * k });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (v) => { const l = Math.hypot(v.x, v.y) || 1; return { x: v.x / l, y: v.y / l }; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const cross = (a, b) => a.x * b.y - a.y * b.x;
const signedAngle = (u, w) => Math.atan2(cross(u, w), dot(u, w));
export const deg = (r) => r * 180 / Math.PI;

export function roomCenter(room) { return { x: (room.x0 + room.x1) / 2, y: (room.y0 + room.y1) / 2 }; }
function depthAlong(room, n) { return Math.abs(n.x) > 0.5 ? room.x1 - room.x0 : room.y1 - room.y0; }
function gate(door, nInto, room) {
  const depth = depthAlong(room, nInto);
  const a = clamp(P.approach, P.HT + P.clear, depth - P.HT - P.clear);
  return { x: door.x + nInto.x * a, y: door.y + nInto.y * a, a };
}
function axisIntersection(d1, n1, d2, n2) {
  // d1 + n1*t = d2 + n2*u
  const den = cross(n1, n2);
  if (Math.abs(den) < 1e-9) return null;
  const t = cross(sub(d2, d1), n2) / den;
  return add(d1, n1, t);
}
function inset(room, c) { return { x0: room.x0 + c, y0: room.y0 + c, x1: room.x1 - c, y1: room.y1 - c }; }
function inside(r, p) { return p.x >= r.x0 - 1e-6 && p.x <= r.x1 + 1e-6 && p.y >= r.y0 - 1e-6 && p.y <= r.y1 + 1e-6; }
function clampInto(r, p) { return { x: clamp(p.x, r.x0, r.x1), y: clamp(p.y, r.y0, r.y1) }; }

// 部屋の中の頂点（rail-camera.md 3.1節）。
// entry: {door, n} または {point}。exit: {door, n} または {point}。
// mids: 部屋の中で必ず通る点（停止点や via）。指定があれば K の代わりにそれを通す。
export function roomVertices(room, entry, exit, mids = []) {
  const V = [];
  const Rc = inset(room, P.HT + P.clear);
  let Gin = null;
  if (entry.door) {
    V.push({ x: entry.door.x, y: entry.door.y, kind: 'door', door: entry.door });
    Gin = gate(entry.door, entry.n, room);
    V.push({ ...Gin, kind: 'gate', protectBefore: true });
  } else V.push({ ...entry.point, kind: 'point' });
  const Gout = exit.door ? gate(exit.door, { x: -exit.n.x, y: -exit.n.y }, room) : null;

  if (mids.length) {
    for (const m of mids) V.push({ ...clampInto(Rc, m), kind: m.kind || 'via', stop: !!m.stop, tag: m.tag });
  } else if (entry.door && exit.door) {
    const d = dot(entry.n, exit.n);
    if (d > 0.5) {
      const lat = Math.abs(cross(entry.n, sub(Gout, Gin)));
      const gap = dot(entry.n, sub(Gout, Gin));
      if (Math.atan2(lat, Math.max(gap, 1e-6)) > P.sharpMax) {
        const b = Math.min(2, Math.max(gap, 0) / 3);
        V.push({ ...add(Gin, entry.n, b), kind: 'k' }, { ...add(Gout, exit.n, -b), kind: 'k' });
      }
    } else if (d > -0.5) {
      let K = axisIntersection(entry.door, entry.n, exit.door, exit.n);
      if (!K || !inside(Rc, K)) K = roomCenter(room);
      V.push({ ...K, kind: 'k' });
    } else {
      const depth = depthAlong(room, entry.n);
      const dd = clamp(depth / 2, Gout.a + 1, depth - P.HT - P.clear);
      V.push({ ...add(entry.door, entry.n, dd), kind: 'k' }, { ...add(exit.door, entry.n, dd), kind: 'k' });
    }
  } else if (entry.door && exit.point) {
    // 終点が点：ゲートから点へ
  } else if (entry.point && exit.door) {
    // 始点が点：点から出口のゲートへ
  }
  // 始点が出口のゲートより戸口に近い（浅い部屋の立ち位置）ときは、ゲートを置かない
  const pastGate = Gout && entry.point && !mids.length && dot(sub(entry.point, Gout), exit.n) > -0.05;
  if (Gout && !pastGate) V.push({ ...Gout, kind: 'gate', protectAfter: true });
  else if (!Gout) V.push({ ...exit.point, kind: exit.point.kind || 'end', stop: true, tag: exit.point.tag });
  return V;
}

// ---------------------------------------------------------------- 折れ線 → 弧長と角
// V: 頂点列（部屋をまたいで連結済み）。戸口の頂点とその前後のゲートを結ぶ区間は保護区間。
export function buildLeg(V) {
  const n = V.length;
  const phi = Array(n).fill(0), R = Array(n).fill(0), T = Array(n).fill(0);
  const protectedSeg = (j, k) => V[j].kind === 'door' || V[k].kind === 'door';
  for (let i = 1; i < n - 1; i++) {
    const u = sub(V[i], V[i - 1]), w = sub(V[i + 1], V[i]);
    if (Math.hypot(u.x, u.y) < 1e-9 || Math.hypot(w.x, w.y) < 1e-9) continue;
    phi[i] = signedAngle(u, w);
  }
  for (let i = 1; i < n - 1; i++) {
    if (Math.abs(phi[i]) < 1e-6 || V[i].stop || V[i].kind === 'door') continue;
    const t = Math.tan(Math.abs(phi[i]) / 2);
    const avail = (j, k, other) => protectedSeg(j, k) ? 0
      : len(V[j], V[k]) * (Math.abs(phi[other]) > 1e-6 && !V[other].stop && V[other].kind !== 'door' ? 0.5 : 1);
    R[i] = Math.min(P.rPref, avail(i - 1, i, i - 1) / t, avail(i, i + 1, i + 1) / t);
    T[i] = R[i] * t;
  }
  // 各頂点の弧長位置（フィレットの中点）と全長
  const sAt = Array(n).fill(0);
  let s = 0;
  for (let i = 1; i < n; i++) {
    const L = len(V[i - 1], V[i]);
    // 直前の頂点のフィレットで T[i-1]、この頂点で T[i] だけ直線が短くなり、円弧が加わる
    s += L - T[i - 1] - T[i];
    s += (R[i - 1] * Math.abs(phi[i - 1])) / 2;   // 前の頂点の円弧の後半
    sAt[i] = s + (R[i] * Math.abs(phi[i])) / 2;    // この頂点の円弧の中点
    s += (R[i] * Math.abs(phi[i])) / 2;            // この頂点の円弧の前半
  }
  return { V, phi, R, T, sAt, length: s };
}

// ---------------------------------------------------------------- 速さと秒数
// レッグ（止まる点で分割済み）の秒数。戸口の前後（ゲート〜ゲート）と「遅くして曲がる角」は 0.8m/s。
export function legTiming(leg, { startV = 0, endV = 0 } = {}) {
  const { V, phi, R, sAt, length } = leg;
  const L = P.Lb + P.Lf;
  const slow = [];
  const corners = [];
  for (let i = 1; i < V.length - 1; i++) {
    if (V[i].kind === 'door') {
      // 前のゲート〜後ろのゲート
      slow.push([sAt[i - 1], sAt[i + 1]]);
      continue;
    }
    if (Math.abs(phi[i]) < 1e-6) continue;
    const k = Math.min(R[i] > 0 ? 1 / R[i] : Infinity, Math.abs(phi[i]) / L);
    let cls = 'walk';
    if (P.vWalk * k > P.yawWalk) cls = P.vDoor * k <= P.yawWalk ? 'slow' : 'stop';
    corners.push({ i, cls, phi: phi[i], r: R[i], s: sAt[i] });
    if (cls === 'slow') slow.push([sAt[i] - L / 2, sAt[i] + L / 2]);
  }
  // 0.8 のゾーンをまとめる
  slow.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a0, b0] of slow) {
    const a = Math.max(0, a0), b = Math.min(length, b0);
    if (merged.length && a <= merged.at(-1)[1] + 0.01) merged.at(-1)[1] = Math.max(merged.at(-1)[1], b);
    else merged.push([a, b]);
  }
  // ゾーン列
  let zones = [];
  let cur = 0;
  for (const [a, b] of merged) {
    if (a > cur) zones.push({ s0: cur, s1: a, v: P.vWalk });
    zones.push({ s0: a, s1: b, v: P.vDoor });
    cur = b;
  }
  if (cur < length) zones.push({ s0: cur, s1: length, v: P.vWalk });
  // 短すぎる 1.4 のゾーンは 0.8 に落とす（変速が入りきらない）
  for (let pass = 0; pass < 3; pass++) {
    for (let z = 0; z < zones.length; z++) {
      const zz = zones[z];
      if (zz.v !== P.vWalk) continue;
      const vin = z === 0 ? startV : zones[z - 1].v, vout = z === zones.length - 1 ? endV : zones[z + 1].v;
      const need = (vin < zz.v ? (vin + zz.v) / 2 * P.Te : 0) + (vout < zz.v ? (vout + zz.v) / 2 * P.Te : 0);
      if (zz.s1 - zz.s0 < need) zz.v = P.vDoor;
    }
    zones = zones.reduce((acc, z) => {
      if (acc.length && acc.at(-1).v === z.v) acc.at(-1).s1 = z.s1; else acc.push({ ...z });
      return acc;
    }, []);
  }
  let t = 0;
  let prevV = startV;
  for (let z = 0; z < zones.length; z++) {
    const zz = zones[z];
    t += (zz.s1 - zz.s0) / zz.v;
    const vout = z === zones.length - 1 ? endV : zones[z + 1].v;
    // 変速の追加時間：速いほうのゾーンの中で Te 秒かけて (v0+v1)/2 の平均速度で進む
    const extra = (va, vb) => { const vf = Math.max(va, vb); return P.Te - ((va + vb) / 2 * P.Te) / vf; };
    if (prevV < zz.v) t += extra(prevV, zz.v);
    if (vout < zz.v) t += extra(zz.v, vout);
    prevV = zz.v;
  }
  const slowLen = zones.filter((z) => z.v === P.vDoor).reduce((a, z) => a + z.s1 - z.s0, 0);
  return { duration: t, zones, corners, slowLen };
}

// 止まって向きを変える秒数（rail-camera.md 4.3節）
export function turnSeconds(angleRad, rate = P.turnRate) {
  const a = Math.abs(angleRad);
  if (a < P.turnIgnore) return 0;   // 小さな向きの差は、歩き出しの窓平均で吸収する
  return a >= rate * P.turnEase ? a / rate + P.turnEase : 2 * P.turnEase;
}

// ---------------------------------------------------------------- 計画の評価
// plan.visits: [{ room, role, dipBefore?, enter?, stopAt?, hold?, look?, turns?, endAt?, peekHold? }]
//   role: 'pass'（通り抜け）| 'stop'（立ち止まる）| 'peek'（戸口越しに見るだけ）| 'end'（終点。種明かしへ）
//   stopAt: {x,y} | 'center' | {frac:0..1, ...}（入口ゲート→出口ゲートの間の割合。既定 'center'）
//   turns: [{yaw: 度（相対、+は右=時計回り）, pitch: 度, hold: 秒}] 停止点での見回し
//   endAt: 'gate'（出口の手前のゲートで止まる）| {x,y} | {frac}（部分だけ歩いて止まる。次は暗転）
export function evaluatePlan(plan, layout, opts = {}) {
  const rooms = Object.fromEntries(layout.rooms.map((r) => [r.id, r]));
  const chain = layout.route.rooms;
  const doorBetween = (a, b) => layout.doors.find((d) => d.from === a && d.to === b);
  const issues = [];
  const rows = [];     // 区間ごとの表
  const events = [];   // 字幕を結びつける時刻
  const pathPts = [];  // 歩いた折れ線（種明かしの順路の線用）
  let t = 0;
  const resolved = {};
  const cornerStats = { walk: 0, slow: 0, stop: 0 };

  // ---- 連結の検査
  plan.visits.forEach((v, k) => {
    if (!rooms[v.room]) issues.push(`部屋IDが recommended.json にない: ${v.room}`);
    else if (!['room', 'hall'].includes(rooms[v.room].kind)) issues.push(`順路の部屋ではない（kind=${rooms[v.room].kind}）: ${v.room}`);
    if (k === 0) return;
    const prev = plan.visits[k - 1];
    if (v.dipBefore) {
      if (!prev.endAt && prev.role !== 'peek') issues.push(`暗転の直前の部屋が「通り抜け」のまま: ${prev.room}`);
      return;
    }
    if (prev.role === 'peek' || prev.endAt) issues.push(`「戸口越し」または途中で止まった部屋のあとは暗転が要る: ${prev.room} → ${v.room}`);
    if (!doorBetween(prev.room, v.room)) issues.push(`戸口でつながっていない（暗転の指定もない）: ${prev.room} → ${v.room}`);
  });
  if (issues.length) return { issues };

  // ---- 区間（暗転で区切られた連続の歩き）ごとに頂点を作る
  const runs = [];
  for (const v of plan.visits) {
    if (!runs.length || v.dipBefore) runs.push([]);
    runs.at(-1).push(v);
  }

  for (const [ri, run] of runs.entries()) {
    if (ri > 0) {
      rows.push({ kind: 'dip', label: '暗転', seconds: 2 * P.dip, t0: t });
      events.push({ type: 'dip', t: t, t1: t + 2 * P.dip });
      t += 2 * P.dip;
    } else if (plan.fadeIn) {
      rows.push({ kind: 'fade', label: '黒からフェードイン', seconds: plan.fadeIn, t0: t });
      t += plan.fadeIn;
    }
    // run の各部屋の entry/exit を決める
    const Vrun = [];
    const visitMarks = [];
    for (let k = 0; k < run.length; k++) {
      const v = run[k];
      const room = rooms[v.room];
      const ci = chain.indexOf(v.room);
      const prevChain = chain[ci - 1], nextChain = chain[ci + 1];
      const next = run[k + 1];
      let entry, exit;
      if (v.role === 'peek') {
        // 前の部屋の出口ゲートまでは前の visit が作っている。戸口の中心まで進んで止まる。
        const d = doorBetween(prevChain, v.room);
        const stand = add({ x: d.x, y: d.y }, { x: -d.nx, y: -d.ny }, v.peekBack ?? 0);
        // 前の部屋のゲートから戸口（の手前）へ
        Vrun.push({ ...stand, kind: 'end', stop: true, tag: `peek:${v.room}`, room: run[k - 1].room });
        visitMarks.push({ k, room: v.room, role: 'peek', vIndexStart: Vrun.length - 1, vIndexEnd: Vrun.length - 1 });
        continue;
      }
      if (k === 0) {
        if (ri === 0) entry = { point: plan.start || { x: layout.route.waypoints[0].x, y: layout.route.waypoints[0].y } };
        else if (v.enter && v.enter.x != null) entry = { point: v.enter };
        else {
          const d = doorBetween(prevChain, v.room);
          if (!d) { issues.push(`入口の戸口がない: ${v.room}`); continue; }
          entry = { door: d, n: { x: d.nx, y: d.ny } };
        }
      } else {
        const d = doorBetween(run[k - 1].room, v.room);
        entry = { door: d, n: { x: d.nx, y: d.ny } };
      }
      // 出口
      const peekNext = next && next.role === 'peek';
      if (next && !next.dipBefore) {
        const d = doorBetween(v.room, next.room);
        exit = { door: d, n: { x: d.nx, y: d.ny } };
      } else if (v.endAt === 'gate' || peekNext) {
        const d = doorBetween(v.room, nextChain);
        exit = { door: d, n: { x: d.nx, y: d.ny } };
      } else if (v.endAt) {
        exit = { point: resolvePoint(v.endAt, room, entry, layout, doorBetween(v.room, nextChain)) };
      } else if (v.role === 'end') {
        exit = { point: resolvePoint(v.endPoint || 'reveal', room, entry, layout) };
      } else {
        // 暗転で終わる通常の部屋：中心で止まる
        exit = { point: roomCenter(room) };
      }
      const mids = [];
      if (v.role === 'stop' && !v.endAt) {
        const sp = resolvePoint(v.stopAt || 'center', room, entry, layout, exit.door);
        mids.push({ ...sp, stop: true, kind: 'stop', tag: `stop:${v.room}` });
      }
      for (const p of v.via || []) mids.push({ ...p, kind: 'via' });
      resolved[v.room] = {
        entryDoor: entry.door ? layout.doors.indexOf(entry.door) : null,
        entryPoint: entry.point ? { x: entry.point.x, y: entry.point.y } : null,
        exitDoor: exit.door ? layout.doors.indexOf(exit.door) : null,
        stopPoint: mids.find((m) => m.stop) ? { x: mids.find((m) => m.stop).x, y: mids.find((m) => m.stop).y } : null,
        endPoint: exit.point ? { x: exit.point.x, y: exit.point.y } : null,
      };
      let Vr = roomVertices(room, entry, exit, mids);
      // 連結：前の部屋の最後（出口ゲート）に続ける。戸口の頂点は entry が持っている
      const startIdx = Vrun.length;
      for (const p of Vr) Vrun.push({ ...p, room: v.room });
      visitMarks.push({ k, room: v.room, role: v.role, vIndexStart: startIdx, vIndexEnd: Vrun.length - 1 });
    }

    // ---- 停止点でレッグを分けて秒数を出す
    // 角の判定で 'stop' になった角もそこで分ける（向きを変える秒数を足す）
    const legsOut = [];
    let cutStart = 0;
    const stopIdx = [];
    for (let i = 1; i < Vrun.length; i++) if (Vrun[i].stop) stopIdx.push(i);
    if (!stopIdx.includes(Vrun.length - 1)) stopIdx.push(Vrun.length - 1);
    let startV = 0;
    for (const si of stopIdx) {
      const Vleg = Vrun.slice(cutStart, si + 1);
      if (Vleg.length >= 2) {
        // 角の stop 判定 → 分割を繰り返す
        let pieces = [Vleg];
        let changed = true, guard = 0;
        while (changed && guard++ < 20) {
          changed = false;
          const np = [];
          for (const pc of pieces) {
            const lg = buildLeg(pc);
            const tm = legTiming(lg);
            const st = tm.corners.find((c) => c.cls === 'stop');
            if (st) {
              const a = pc.slice(0, st.i + 1).map((p, j) => (j === st.i ? { ...p, stop: true, cornerStop: true, turnAngle: st.phi } : p));
              const b = pc.slice(st.i).map((p, j) => (j === 0 ? { ...p, stop: false, kind: 'point' } : p));
              np.push(a, b); changed = true;
            } else np.push(pc);
          }
          pieces = np;
        }
        for (const pc of pieces) {
          const lg = buildLeg(pc);
          const tm = legTiming(lg, { startV, endV: 0 });
          legsOut.push({ V: pc, leg: lg, tm, endVertex: pc.at(-1) });
          for (const c of tm.corners) cornerStats[c.cls] = (cornerStats[c.cls] || 0) + 1;
          if (pc.at(-1).cornerStop) cornerStats.stop = (cornerStats.stop || 0) + 1;
        }
      }
      cutStart = si;
    }

    // ---- 時刻を積み上げ、部屋ごとに配分する
    // 区間の始まり（暗転明け・冒頭）で、歩き出す前に行う動作
    events.push({ type: 'run-start', room: run[0].room, t });
    for (const a of run[0].pre || []) t = applyAction(a, run[0].room, rows, events, t);
    for (const L of legsOut) {
      const legT0 = t;
      // 部屋ごとの距離と秒数（弧長で比例配分。戸口の位置で部屋を切り替える）
      const { V } = L;
      const segRooms = [];
      for (let i = 1; i < V.length; i++) {
        const r = V[i].kind === 'door' ? V[i - 1].room : V[i].room;
        const ds = L.leg.sAt[i] - L.leg.sAt[i - 1];
        segRooms.push({ room: r, ds, i });
        if (V[i].kind === 'door') events.push({ type: 'door', from: V[i - 1].room, to: V[i + 1]?.room, t: legT0 + L.tm.duration * (L.leg.sAt[i] / L.leg.length) });
      }
      // 部屋の中での入室時刻：戸口を通った時刻
      for (const sr of segRooms) {
        const share = L.leg.length > 0 ? sr.ds / L.leg.length : 0;
        const secs = L.tm.duration * share;
        addRow(rows, sr.room, 'move', sr.ds, secs, t);
        t += secs;
      }
      for (let i = 0; i < V.length; i++) pathPts.push({ x: V[i].x, y: V[i].y });
      const ev = L.endVertex;
      if (ev.cornerStop) {
        const secs = turnSeconds(ev.turnAngle);
        rows.push({ kind: 'turn', room: ev.room, label: `角で止まって向きを変える ${deg(Math.abs(ev.turnAngle)).toFixed(0)}°`, seconds: secs, t0: t });
        t += secs;
      }
      if (ev.tag && ev.tag.startsWith('stop:')) {
        const v = run.find((x) => `stop:${x.room}` === ev.tag);
        events.push({ type: 'stop', room: v.room, t });
        for (const a of v.actions || []) t = applyAction(a, v.room, rows, events, t);
        // 停止点から出口へ向きを変える（停止点で経路が曲がる角度）
        const i = V.length - 1;
        // 次のレッグの最初の方向との差は、次のレッグ側で（窓平均で）吸収されない → turn を入れる
        const nextLeg = legsOut[legsOut.indexOf(L) + 1];
        if (nextLeg && nextLeg.V.length >= 2) {
          const u = sub(V[i], V[i - 1]), w = sub(nextLeg.V[1], nextLeg.V[0]);
          const net = signedAngle(u, w) - (v.actions || []).reduce((a, x) => a + (x.type === 'turn' ? (x.yaw || 0) * Math.PI / 180 : 0), 0);
          const ang = Math.atan2(Math.sin(net), Math.cos(net));
          const secs = turnSeconds(ang);
          if (secs > 0) { rows.push({ kind: 'turn', room: v.room, label: `出口へ向き直る ${deg(Math.abs(ang)).toFixed(0)}°`, seconds: secs, t0: t }); t += secs; }
        }
      }
      if (ev.tag && ev.tag.startsWith('peek:')) {
        const v = run.find((x) => `peek:${x.room}` === ev.tag);
        events.push({ type: 'peek', room: v.room, t, x: ev.x, y: ev.y });
        resolved[v.room] = { peekFrom: ev.room, standPoint: { x: ev.x, y: ev.y }, door: layout.doors.findIndex((d) => d.from === ev.room && d.to === v.room) };
        for (const a of v.actions || []) t = applyAction(a, v.room, rows, events, t);
      }
      if (ev.kind === 'end' && !ev.tag) {
        // 部屋の途中で止まる（次は暗転）／最後の部屋
        const v = run.at(-1);
        {
          const a = V[V.length - 2], b = V[V.length - 1];
          events.push({ type: v.role === 'end' ? 'arrive-end' : 'halt', room: v.room, t, x: b.x, y: b.y, heading: Math.atan2(b.y - a.y, b.x - a.x) });
        }
        for (const a of v.actions || []) t = applyAction(a, v.room, rows, events, t);
        if (v.faceTarget) {
          // 止まった位置から、指定の点（全体の中心など）へ向き直る（種明かし R0 の前提）
          const i = V.length - 1;
          const u = sub(V[i], V[i - 1]);
          const tgt = v.faceTarget === 'whole' ? { x: layout.width / 2, y: layout.height / 2 } : v.faceTarget;
          const w = sub(tgt, V[i]);
          const pan = (v.actions || []).reduce((a, x) => a + (x.type === 'turn' ? (x.yaw || 0) * Math.PI / 180 : 0), 0);
          let ang = signedAngle(u, w) - pan; ang = Math.atan2(Math.sin(ang), Math.cos(ang));
          const secs = turnSeconds(ang);
          rows.push({ kind: 'turn', room: v.room, label: `全体の中心へ向き直る ${deg(ang).toFixed(0)}°`, seconds: secs, t0: t, yaw: deg(ang) });
          events.push({ type: 'face-center', room: v.room, t, yawDeg: deg(ang) });
          t += secs;
        }
      }
    }
  }

  // 入室の時刻：戸口の通過か、暗転明けの最初の部屋は区間の始まり
  const enterTimes = {};
  for (const e of events) if (e.type === 'run-start' && enterTimes[e.room] == null) enterTimes[e.room] = e.t;
  for (const e of events) if (e.type === 'door' && e.to && enterTimes[e.to] == null) enterTimes[e.to] = e.t;
  for (const r of rows) if (r.kind === 'move' && enterTimes[r.room] == null) enterTimes[r.room] = r.t0;
  for (const v of plan.visits) if (v.role === 'peek') {
    const e = events.find((x) => x.type === 'peek' && x.room === v.room);
    if (e) enterTimes[v.room] = e.t;
  }

  // 種明かし
  const walkEnd = t;
  if (plan.reveal) {
    for (const [label, secs] of plan.reveal) { rows.push({ kind: 'reveal', label, seconds: secs, t0: t }); t += secs; }
  }
  // 字幕・ショットを結びつける時刻の表
  const at = { start: 0, reveal: walkEnd, end: t };
  for (const [room, tt] of Object.entries(enterTimes)) at[`enter:${room}`] = tt;
  let dipN = 0;
  for (const e of events) {
    if (e.type === 'run-start') at[`run:${e.room}`] ??= e.t;
    if (e.type === 'stop') at[`stop:${e.room}`] ??= e.t;
    if (e.type === 'peek') at[`peek:${e.room}`] ??= e.t;
    if (e.type === 'halt' || e.type === 'arrive-end') at[`halt:${e.room}`] ??= e.t;
    if (e.type === 'mark') at[`mark:${e.name}`] ??= e.t;
    if (e.type === 'dip') at[`dip:${++dipN}`] = e.t;
  }
  rows.filter((r) => r.kind === 'reveal').forEach((r, i) => { at[`reveal:${i}`] = r.t0; });
  return { issues, rows, events, enterTimes, at, walkEnd, total: t, pathPts, runs: runs.length, resolved, cornerStats };
}

function applyAction(a, room, rows, events, t) {
  if (a.type === 'hold') {
    rows.push({ kind: 'hold', room, label: a.label || `止まる ${a.seconds}秒`, seconds: a.seconds, t0: t });
    if (a.mark) events.push({ type: 'mark', name: a.mark, room, t });
    return t + a.seconds;
  }
  if (a.type === 'turn') {
    const yaw = (a.yaw || 0) * Math.PI / 180, pitch = (a.pitch || 0) * Math.PI / 180;
    const secs = Math.max(turnSeconds(yaw), turnSeconds(pitch, P.pitchRate));
    rows.push({ kind: 'turn', room, label: a.label || `見回す ヨー${a.yaw || 0}°${a.pitch ? `・ピッチ${a.pitch}°` : ''}`, seconds: secs, t0: t, yaw: a.yaw || 0, pitch: a.pitch || 0 });
    if (a.mark) events.push({ type: 'mark', name: a.mark, room, t });
    return t + secs;
  }
  throw new Error('unknown action ' + a.type);
}

function addRow(rows, room, kind, dist, secs, t0) {
  const last = rows.at(-1);
  if (last && last.kind === kind && last.room === room) { last.dist += dist; last.seconds += secs; return; }
  rows.push({ kind, room, dist, seconds: secs, t0 });
}

// 点の指定を解決する
function resolvePoint(spec, room, entry, layout, exitDoor) {
  const c = roomCenter(room);
  if (spec === 'center') return c;
  if (spec.x != null) return spec;
  const Rc = inset(room, P.HT + P.clear);
  const start = entry.door ? gate(entry.door, entry.n, room) : entry.point;
  if (spec === 'reveal') {
    // 入口の軸上で、奥行きの 0.8（rail-camera.md 3.1節）
    if (!entry.door) return c;
    const depth = depthAlong(room, entry.n);
    return clampInto(Rc, add(entry.door, entry.n, depth * 0.8));
  }
  if (spec.along != null) {
    // 入口から部屋へ向かう軸上で、奥行きの割合
    const depth = depthAlong(room, entry.n);
    return clampInto(Rc, add(entry.door, entry.n, depth * spec.along));
  }
  if (spec.frac != null) {
    const target = exitDoor ? { x: exitDoor.x, y: exitDoor.y } : c;
    return clampInto(Rc, { x: start.x + (target.x - start.x) * spec.frac, y: start.y + (target.y - start.y) * spec.frac });
  }
  if (spec.rel) {
    // 部屋の矩形の中の相対位置 [0..1, 0..1]
    return clampInto(Rc, { x: room.x0 + (room.x1 - room.x0) * spec.rel[0], y: room.y0 + (room.y1 - room.y0) * spec.rel[1] });
  }
  throw new Error('unknown point spec ' + JSON.stringify(spec));
}

export function mmss(s) {
  const m = Math.floor(s / 60), r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}
