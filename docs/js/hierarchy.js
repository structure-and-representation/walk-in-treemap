// 階層を空間として感じさせる2つの案（試作。URL の ?hier=a / ?hier=b で切り替え。指定なしは、いまのまま）。
// three に依存しない純関数（Node でも動く。tools/cube/check_layout.mjs --hier a|b で検査する）。説明は notes/cube-hierarchy.md。
//
// 案A（applyThickBoundaries）：区分の境の壁・床・天井を厚くする。別の区分へ抜ける開口は長いトンネルになる。
//   作り方：全体をいったん一様に sc 倍に広げ、各区分の箱を、その区分の体積が元に戻るだけ（6面から同じ厚み d だけ）内側へ縮める。
//   区分の中の部屋は、区分の箱と一緒に（軸ごとの比で）縮めるので、どの部屋の箱の体積も元と同じ（＝金額 × 0.1㎥/億円 のまま）。
//   区分の境の壁の厚みは d(区分a) + d(区分b) + 0.4m。sc は、別の区分へのハッチのトンネルの長さの中央値が thick になるよう決める。
//   代わりに、全体の外形は一辺 49.6m から少し大きくなる（増えた分は厚い壁）。部屋の形は区分ごとにわずかに（軸ごとに ±数%）変わる。
//
// 案B（markSeeThrough）：同じ区分の中の、部屋どうしを隔てる壁・床・天井を、見通せる仕切りにする。分割とハッチは変えない。
//   ここでは、部屋の各面のうち、同じ区分の部屋と接している長方形（仕切り）を求めるだけ。描き方は room.js（createRoom3D の see）。

export const HIER = (() => {
  if (typeof location === 'undefined') return null;
  const q = new URLSearchParams(location.search).get('hier');
  // 既定は 'ab'：同じ区分の中は見通せる仕切り（案B）、区分の境は厚い壁（案A）。作者の決定 2026-12-12。?hier=none|a|b で切り替え
  if (q === 'none') return null;
  return q === 'a' || q === 'b' ? q : 'ab';
})();

/** 案Aの設定。thick：区分の境のトンネルの長さの目安（m。URL の ?thick= で上書き） */
export const HIER_A = (() => {
  const t = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('thick')) : NaN;
  return { thick: Number.isFinite(t) && t > 0.4 ? t : 1.5 };
})();

const AX = ['x', 'y', 'z'];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const size = (b) => [0, 1, 2].map((k) => b.max[k] - b.min[k]);
const aspectOf = (s) => Math.max(...s) / Math.min(...s);

/** 2つの箱が軸 axis で向き合っているとき（すきま gap 以内）、その面の情報。layout3d.js の sharedFace に、すきまを許したもの */
function facing(a, b, gapMax = 1e-6) {
  for (let axis = 0; axis < 3; axis++) {
    let sign = 0, gap = 0;
    const g1 = b.min[axis] - a.max[axis], g2 = a.min[axis] - b.max[axis];
    if (g1 > -1e-6 && g1 <= gapMax) { sign = 1; gap = g1; } else if (g2 > -1e-6 && g2 <= gapMax) { sign = -1; gap = g2; }
    if (!sign) continue;
    const o = [0, 1, 2].filter((k) => k !== axis);
    const lo = o.map((k) => Math.max(a.min[k], b.min[k]));
    const hi = o.map((k) => Math.min(a.max[k], b.max[k]));
    if (hi[0] - lo[0] > 1e-6 && hi[1] - lo[1] > 1e-6) return { axis, sign, gap, other: o, lo, hi };
  }
  return null;
}

/** 箱 [L0, L1, L2] を6面から d ずつ縮めた体積が V になる d（二分法） */
function insetFor(L, V) {
  let lo = 0, hi = Math.min(...L) / 2;
  for (let i = 0; i < 200; i++) {
    const d = (lo + hi) / 2;
    const v = (L[0] - 2 * d) * (L[1] - 2 * d) * (L[2] - 2 * d);
    if (v > V) lo = d; else hi = d;
  }
  return (lo + hi) / 2;
}

/** 隣り合う部屋の組（元の分割で面を共有する組）。案A で座標を変えたあとも、つながりはこの組で決める */
function adjacentPairs(rooms) {
  const out = [];
  for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
    const f = facing(rooms[i].box, rooms[j].box);
    if (f) out.push({ a: rooms[i], b: rooms[j], axis: f.axis, sign: f.sign });
  }
  return out;
}

/**
 * 案A：区分の境を厚くする。L（buildRooms / fromCache の結果）を書きかえる（ハッチは作り直す。このあと normalizeHatches を当てる）。
 * @returns 報告用の数字（sc、各区分の d、境の厚みの分布、外形の一辺）
 */
export function applyThickBoundaries(L, { thick = HIER_A.thick } = {}) {
  const cfg = L.cfg, wall = cfg.wall;
  const pairs = adjacentPairs(L.rooms);
  const secOf = new Map(L.sections.map((s) => [s.id, s]));
  const cross = pairs.filter((p) => p.a.sectionId !== p.b.sectionId);
  const secL = new Map(L.sections.map((s) => [s.id, size(s.box)]));
  const secV = new Map(L.sections.map((s) => { const z = size(s.box); return [s.id, z[0] * z[1] * z[2]]; }));
  const insetsAt = (sc) => new Map(L.sections.map((s) => [s.id, insetFor(secL.get(s.id).map((v) => v * sc), secV.get(s.id))]));
  // 境の厚み（トンネルの長さ）= d(a) + d(b) + wall。中央値が thick になる sc を二分法で求める
  const median = (xs) => { const s = [...xs].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
  const thickAt = (sc) => { const d = insetsAt(sc); return cross.map((p) => d.get(p.a.sectionId) + d.get(p.b.sectionId) + wall); };
  let lo = 1, hi = 1.5;
  for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (median(thickAt(m)) < thick) lo = m; else hi = m; }
  const sc = (lo + hi) / 2;
  const inset = insetsAt(sc);

  // 区分の箱と部屋の箱を写す
  const map = new Map();
  for (const s of L.sections) {
    const d = inset.get(s.id);
    const box = { min: s.box.min.map((v) => v * sc + d), max: s.box.max.map((v) => v * sc - d) };
    const f = [0, 1, 2].map((k) => (box.max[k] - box.min[k]) / (s.box.max[k] - s.box.min[k]));
    map.set(s.id, { src: s.box, box, f, d });
    s.cell = s.box;
    s.box = box;
    s.inset = d;
    s.scale = f;
  }
  for (const r of L.rooms) {
    const m = map.get(r.sectionId);
    const tr = (v, k) => m.box.min[k] + (v - m.src.min[k]) * m.f[k];
    r.cell = r.box;
    const b = { min: r.box.min.map(tr), max: r.box.max.map(tr) };
    const s = size(b);
    Object.assign(r, {
      box: b, inner: { min: b.min.map((v) => v + wall / 2), max: b.max.map((v) => v - wall / 2) },
      size: s, volume: s[0] * s[1] * s[2], aspect: aspectOf(s), center: [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2),
    });
  }
  const E0 = L.edge;
  L.whole = { min: L.whole.min.map((v) => v * sc), max: L.whole.max.map((v) => v * sc) };
  L.edge = E0 * sc;

  // ハッチを作り直す（つながりは元の組。別の区分の組は、厚い壁をはさんで向き合う）
  const hatches = [], links = [];
  for (const p of pairs) {
    const a = p.a, b = p.b;
    const f = facing(a.box, b.box, 10);
    if (!f || f.axis !== p.axis || f.sign !== p.sign) { links.push({ a: a.id, b: b.id, axis: AX[p.axis], hatch: false, lost: true }); continue; }
    const same = a.sectionId === b.sectionId;
    const lo = f.lo.map((v) => v + wall / 2), hi = f.hi.map((v) => v - wall / 2);
    const w = hi[0] - lo[0], h = hi[1] - lo[1];
    const link = { a: a.id, b: b.id, axis: AX[f.axis], area: (f.hi[0] - f.lo[0]) * (f.hi[1] - f.lo[1]), sideMin: Math.min(w, h), hatch: false, gap: f.gap };
    links.push(link);
    if (Math.min(w, h) < cfg.linkMinSide) continue;
    const hole = Math.min(cfg.holeBase, Math.min(w, h) - 2 * cfg.margin);
    if (hole < cfg.holeMin * 0.75) continue;
    // 境の面：a の箱の面から、a の区分の縮めた厚み d だけ外（元の分割の面を sc 倍したところ）
    const k = f.axis;
    const aFace = f.sign > 0 ? a.box.max[k] : a.box.min[k];
    const plane = same ? aFace : aFace + f.sign * map.get(a.sectionId).d;
    const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    if (k !== 1) {
      const yi = f.other.indexOf(1);
      const floorY = Math.max(a.inner.min[1], b.inner.min[1]);
      c[yi] = clamp(Math.max(floorY + 0.3 + hole / 2, lo[yi] + cfg.margin + hole / 2), lo[yi] + cfg.margin + hole / 2, hi[yi] - cfg.margin - hole / 2);
    }
    const center = [0, 0, 0];
    center[k] = plane; center[f.other[0]] = c[0]; center[f.other[1]] = c[1];
    link.hatch = true;
    const hid = hatches.length / 2;
    const make = (from, to, dirSign) => {
      const normal = [0, 0, 0]; normal[k] = dirSign;
      const planeFrom = dirSign > 0 ? from.inner.max[k] : from.inner.min[k];
      const planeTo = dirSign > 0 ? to.inner.min[k] : to.inner.max[k];
      const h = {
        id: `${from.index}>${to.index}`, pair: hid, from: from.id, to: to.id, fromIndex: from.index, toIndex: to.index,
        axis: AX[k], axisIndex: k, other: f.other, normal,
        kind: k === 1 ? (dirSign > 0 ? 'up' : 'down') : 'wall',
        center: center.slice(), hole, border: 0.1, outer: hole + 0.2,
        sameSection: same, planeFrom, planeTo, faceLo: lo, faceHi: hi,
      };
      // トンネル：今の部屋の面から境まで（from）と、境から行き先の面まで（to）の長さ
      if (!same) h.tunnel = { from: Math.abs(plane - planeFrom), to: Math.abs(planeTo - plane), total: Math.abs(planeTo - planeFrom) };
      return h;
    };
    hatches.push(make(a, b, f.sign), make(b, a, -f.sign));
  }
  for (const r of L.rooms) r.hatches = hatches.filter((h) => h.from === r.id);
  L.hatches = hatches;
  L.links = links;
  const tunnels = hatches.filter((h) => h.tunnel).map((h) => h.tunnel.total);
  const ths = thickAt(sc);
  L.hier = {
    mode: 'a', thick, sc, edgeBefore: E0, edge: L.edge,
    insets: Object.fromEntries(L.sections.map((s) => [s.name, s.inset])),
    axisScale: Object.fromEntries(L.sections.map((s) => [s.name, s.scale])),
    boundary: { min: Math.min(...ths), median: median(ths), max: Math.max(...ths) },
    tunnels: tunnels.length ? { n: tunnels.length / 2, min: Math.min(...tunnels), median: median(tunnels), max: Math.max(...tunnels) } : null,
    lostLinks: links.filter((l) => l.lost).length,
    wallVolume: L.edge ** 3 - L.rooms.reduce((s, r) => s + r.volume, 0),
  };
  return L.hier;
}

/**
 * 案B：同じ区分の部屋と接している面の長方形（仕切り）を、部屋ごとに求める（r.partitions）。
 * 長方形は部屋の内側の面の上（壁の厚みの半分だけ内側）に、面の範囲に切りつめて置く。
 * @returns 報告用の数字
 */
export function markSeeThrough(L) {
  const wall = L.cfg.wall;
  for (const r of L.rooms) r.partitions = [];
  let n = 0;
  for (const p of adjacentPairs(L.rooms)) {
    if (p.a.sectionId !== p.b.sectionId) continue;
    const f = facing(p.a.box, p.b.box);
    for (const [r, o, s] of [[p.a, p.b, p.sign], [p.b, p.a, -p.sign]]) {
      const lo = f.other.map((k, i) => Math.max(f.lo[i], r.inner.min[k]));
      const hi = f.other.map((k, i) => Math.min(f.hi[i], r.inner.max[k]));
      if (hi[0] - lo[0] < 0.05 || hi[1] - lo[1] < 0.05) continue;
      const plane = s > 0 ? r.inner.max[f.axis] : r.inner.min[f.axis];
      r.partitions.push({ to: o.id, axis: f.axis, sign: s, other: f.other, lo, hi, plane, depth: wall / 2,
        kind: f.axis === 1 ? (s > 0 ? 'ceiling' : 'floor') : 'wall' });
      n++;
    }
  }
  const counts = L.sections.map((s) => ({ name: s.name, rooms: L.rooms.filter((r) => r.sectionId === s.id).length }));
  L.hier = { ...(L.hier ?? {}), mode: L.hier?.mode === 'a' ? 'ab' : 'b', partitions: n / 2, sections: counts };
  return L.hier;
}

/** URL の指定に合わせて案を当てる（main.js から。指定なしなら何もしない） */
export function applyHier(L, mode = HIER, opts = {}) {
  if (mode === 'ab') { const ia = applyThickBoundaries(L, opts); const ib = markSeeThrough(L); return { ...ia, see: ib }; }
  if (mode === 'a') return applyThickBoundaries(L, opts);
  if (mode === 'b') return markSeeThrough(L);
  return null;
}

/** 案A（厚い境）・案B（見通せる仕切り）が効いているか */
export const HA = HIER === 'a' || HIER === 'ab';
export const HB = HIER === 'b' || HIER === 'ab';
