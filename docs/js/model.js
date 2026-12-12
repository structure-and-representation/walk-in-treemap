// 場面モデル：予算データ → 部屋・壁の区間・戸口・くぼみ・順路・人影の位置。
// 床・壁・人影・カメラ・文字のモジュールは、この戻り値だけを入力にする（notes/architecture.md）。
// three にも DOM にも依存しない純関数（Node でも動く）。
import { layoutWalk } from './layoutWalk.js';
import { LAYOUT_OPTIONS, CLIMAX, WALL_HEIGHTS, WALL_THICKNESS, PEOPLE } from './config.js';
import { assignColors } from './palette.js';

export const MODEL_VERSION = 1;
const SNAP = 1e-4; // これより近い座標は同じ値にそろえる（R001-10）

/** 語りの順：小さい区分から大きい区分へ。終盤は CLIMAX の順。 */
export function narrativeOrder(data, climax = CLIMAX) {
  const rest = data.children.filter((c) => !climax.includes(c.name)).sort((a, b) => a.value - b.value).map((c) => c.name);
  return [...rest, ...climax.filter((n) => data.children.some((c) => c.name === n))];
}

const toTree = (j) => {
  const walk = (n) => ({ name: n.name, value: n.value, ...(n.children?.length ? { children: n.children.map(walk) } : {}) });
  return { name: j.title ?? 'budget', value: j.total, children: j.children.map(walk) };
};

/**
 * @param data  budget.json の中身
 * @param opts  { order?, layout?: layoutWalk のオプション, wallHeights?: {1,2} }
 * @returns SceneModel（形は notes/architecture.md）
 */
export function buildSceneModel(data, opts = {}) {
  const order = opts.order ?? narrativeOrder(data);
  const lopts = { ...LAYOUT_OPTIONS, ...(opts.layout ?? {}) };
  const wallHeights = { ...WALL_HEIGHTS, ...(opts.wallHeights ?? {}) };
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const lw = layoutWalk(toTree(data), order, lopts);
  const layoutMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  const W = lw.width, H = lw.height;

  // ---- 座標をそろえる（spike の反転計算で 1e-14 程度ずれる座標がある）
  const xs = new Snapper(), ys = new Snapper();
  xs.add(0); xs.add(W); ys.add(0); ys.add(H);
  for (const r of lw.rooms) { xs.add(r.x0); xs.add(r.x1); ys.add(r.y0); ys.add(r.y1); if (r.notch) { xs.add(r.notch.x0); xs.add(r.notch.x1); ys.add(r.notch.y0); ys.add(r.notch.y1); } }
  const sr = (r) => ({ x0: xs.get(r.x0), y0: ys.get(r.y0), x1: xs.get(r.x1), y1: ys.get(r.y1) });

  // ---- 部屋
  const sectionIndex = new Map(data.children.map((c, i) => [c.name, i]));
  const routeIndex = new Map(lw.route.rooms.map((id, i) => [id, i]));
  const rooms = lw.rooms.map((r) => {
    const sectionId = r.parent ?? r.id;
    const o = {
      id: r.id, name: r.name, value: r.value, area: r.area, depth: r.depth,
      parentId: r.parent ?? null, sectionId, sectionIndex: sectionIndex.get(sectionId),
      kind: r.kind, ...sr(r),
      routeIndex: routeIndex.has(r.id) ? routeIndex.get(r.id) : -1,
    };
    if (r.host) o.hostId = r.host;
    if (r.notch) o.notch = sr(r.notch);
    return o;
  });
  const byId = new Map(rooms.map((r) => [r.id, r]));
  // 1階層目のくぼみ（恩給関係費）の内訳は、ホストを親から引き継ぐ
  for (const r of rooms) if (!r.hostId && r.parentId && byId.get(r.parentId)?.kind === 'alcove') r.hostId = byId.get(r.parentId).hostId;
  for (const r of rooms) r.childIds = rooms.filter((c) => c.parentId === r.id).map((c) => c.id);
  // spike/layout.mjs（recommended.json）の形で読むモジュール向けの別名
  for (const r of rooms) { r.parent = r.parentId; if (r.hostId) r.host = r.hostId; }

  // ---- 区分と色
  const sections = data.children.map((c, i) => ({ id: c.name, name: c.name, value: c.value, index: i, routeOrder: order.indexOf(c.name) }));
  const colors = assignColors(sections, rooms);
  for (const s of sections) s.color = colors.sections[s.id];
  for (const r of rooms) r.color = colors.rooms[r.id];

  // ---- 床の区画（描画する矩形。ホストの床はくぼみを除いた L 字を矩形に分ける）
  const floors = [];
  for (const r of rooms) {
    if (r.kind === 'hall') continue; // 区画の床は中の部屋が覆う
    if (r.childIds.some((id) => byId.get(id))) continue; // 内訳（床区画・くぼみの内訳）が描く
    const alcove = r.kind === 'alcove' || (r.kind === 'cell' && byId.get(r.parentId)?.kind === 'alcove');
    for (const rect of r.notch ? subtractRect(r, r.notch) : [pick(r)]) floors.push({ roomId: r.id, ...rect, color: r.color, alcove });
  }

  // ---- くぼみ（ホストの notch ごとに1つ）
  const alcoves = rooms.filter((r) => r.notch).map((h) => {
    const members = rooms.filter((r) => r.kind === 'alcove' && r.hostId === h.id).map((r) => r.id);
    const n = h.notch, curbs = [];
    // ホストの壁に接していない辺に低い縁取りを付ける
    if (n.y0 > h.y0) curbs.push({ axis: 'x', fixed: n.y0, a: n.x0, b: n.x1 });
    if (n.y1 < h.y1) curbs.push({ axis: 'x', fixed: n.y1, a: n.x0, b: n.x1 });
    if (n.x0 > h.x0) curbs.push({ axis: 'z', fixed: n.x0, a: n.y0, b: n.y1 });
    if (n.x1 < h.x1) curbs.push({ axis: 'z', fixed: n.x1, a: n.y0, b: n.y1 });
    return { id: `${h.id}#くぼみ`, hostId: h.id, ...n, members, value: members.reduce((s, id) => s + byId.get(id).value, 0), curbs };
  });

  // ---- 戸口
  const doors = lw.doors.map((d, i) => ({
    id: `door-${String(i).padStart(2, '0')}`, index: i, from: d.from, to: d.to, level: d.level,
    x: xs.get(d.x), y: ys.get(d.y), orient: d.orient, width: d.width, nx: d.nx, ny: d.ny, ok: d.ok,
  }));

  // ---- 壁の区間（戸口の開口を除いたもの）
  const { walls, warnings: wallWarnings } = buildWalls(rooms, doors, wallHeights, W, H);

  // ---- 順路と人影
  const route = { rooms: lw.route.rooms.slice(), waypoints: lw.route.waypoints.map((w) => ({ ...w })), length: lw.route.length };
  const people = placePeople(rooms, route, doors);

  return {
    version: MODEL_VERSION,
    title: data.title, unit: data.unit ?? '億円', total: data.total,
    bounds: { width: W, height: H },
    width: W, height: H, // bounds の別名（camera/fit.js の fitTransform(layout) がそのまま読める）
    order, sections, rooms, floors, walls, doors, alcoves, route, people,
    wallHeights, wallThickness: WALL_THICKNESS,
    checks: { allDoorsOk: lw.checks.allDoorsOk, failing: lw.checks.failing, routeCrossesNiche: lw.checks.routeCrossesNiche, layoutMs },
    warnings: [...lw.warnings, ...wallWarnings],
  };
}

const pick = (r) => ({ x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });

class Snapper {
  constructor() { this.v = []; this.sorted = null; }
  add(x) { this.v.push(x); this.sorted = null; }
  get(x) {
    if (x == null) return x;
    if (!this.sorted) {
      const s = this.v.slice().sort((a, b) => a - b), reps = [];
      for (const v of s) if (!reps.length || v - reps.at(-1).last > SNAP) reps.push({ rep: v, last: v }); else reps.at(-1).last = v;
      // 代表値：0 と外周（最初に足した値）を優先し、なければその群の最初の値
      this.sorted = reps.map((g) => { const pref = this.v.slice(0, 2).find((p) => p >= g.rep - SNAP && p <= g.last + SNAP); return { lo: g.rep, hi: g.last, rep: pref ?? g.rep }; });
    }
    for (const g of this.sorted) if (x >= g.lo - SNAP && x <= g.hi + SNAP) return g.rep;
    return x;
  }
}

/** R から N を除いた部分を、重ならない矩形（最大4つ）で返す。 */
export function subtractRect(R, N) {
  const out = [];
  if (N.y0 > R.y0) out.push({ x0: R.x0, y0: R.y0, x1: R.x1, y1: N.y0 });
  if (N.y1 < R.y1) out.push({ x0: R.x0, y0: N.y1, x1: R.x1, y1: R.y1 });
  if (N.x0 > R.x0) out.push({ x0: R.x0, y0: N.y0, x1: N.x0, y1: N.y1 });
  if (N.x1 < R.x1) out.push({ x0: N.x1, y0: N.y0, x1: R.x1, y1: N.y1 });
  return out.filter((r) => r.x1 - r.x0 > 1e-9 && r.y1 - r.y0 > 1e-9);
}

// ---------------------------------------------------------------- walls
// 壁を立てる矩形：kind が hall または room のもの。depth 1 の境界 = level 1、depth 2 = level 2。
// 同じ直線上で区間に分け、重なるところは level の小さい（高い）方を残す。
// 区間ごとに、両側の部屋（kind room。外周は null）を記録する。戸口の幅だけ区間を抜く。
function buildWalls(rooms, doors, heights, W, H) {
  const warnings = [];
  const walled = rooms.filter((r) => r.kind === 'hall' || r.kind === 'room');
  const walk = rooms.filter((r) => r.kind === 'room');
  const lines = new Map();
  const line = (axis, fixed) => {
    const k = `${axis}:${fixed}`;
    if (!lines.has(k)) lines.set(k, { axis, fixed, items: [], cuts: new Set() });
    return lines.get(k);
  };
  const add = (axis, fixed, a, b, level) => { const L = line(axis, fixed); L.items.push({ a, b, level }); L.cuts.add(a); L.cuts.add(b); };
  for (const r of walled) {
    const lv = r.depth;
    add('x', r.y0, r.x0, r.x1, lv); add('x', r.y1, r.x0, r.x1, lv);
    add('z', r.x0, r.y0, r.y1, lv); add('z', r.x1, r.y0, r.y1, lv);
  }
  // 部屋の辺の端点でも区切る（両側の部屋が変わる位置）
  for (const r of walk) {
    for (const f of [r.y0, r.y1]) { const L = lines.get(`x:${f}`); if (L) { L.cuts.add(r.x0); L.cuts.add(r.x1); } }
    for (const f of [r.x0, r.x1]) { const L = lines.get(`z:${f}`); if (L) { L.cuts.add(r.y0); L.cuts.add(r.y1); } }
  }
  // 戸口の開口
  const openings = new Map(); // line key -> [{a,b,door}]
  for (const d of doors) {
    if (d.x == null) { warnings.push(`戸口 ${d.id}（${d.from} → ${d.to}）の位置がない`); continue; }
    const axis = d.orient === 'v' ? 'z' : 'x', fixed = d.orient === 'v' ? d.x : d.y, c = d.orient === 'v' ? d.y : d.x;
    const k = `${axis}:${fixed}`;
    const L = lines.get(k);
    if (!L) { warnings.push(`戸口 ${d.id} の位置に壁がない`); continue; }
    const a = c - d.width / 2, b = c + d.width / 2;
    L.cuts.add(a); L.cuts.add(b);
    if (!openings.has(k)) openings.set(k, []);
    openings.get(k).push({ a, b, door: d });
  }
  const sideAt = (axis, fixed, m, neg) => {
    // neg=true: 座標の小さい側（axis 'x' の壁なら y < fixed、'z' なら x < fixed）
    let best = null;
    for (const r of walk) {
      const onLine = axis === 'x' ? (neg ? r.y1 : r.y0) === fixed : (neg ? r.x1 : r.x0) === fixed;
      if (!onLine) continue;
      const [lo, hi] = axis === 'x' ? [r.x0, r.x1] : [r.y0, r.y1];
      if (m > lo && m < hi && (!best || r.depth > best.depth)) best = r;
    }
    return best ? best.id : null;
  };
  const walls = [];
  for (const [k, L] of lines) {
    const cuts = [...L.cuts].sort((p, q) => p - q);
    const ops = openings.get(k) ?? [];
    let cur = null;
    const flush = () => { if (cur) walls.push(cur); cur = null; };
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1];
      if (b - a < 1e-9) continue;
      const m = (a + b) / 2;
      let level = Infinity;
      for (const s of L.items) if (s.a <= m && m <= s.b) level = Math.min(level, s.level);
      if (level === Infinity) { flush(); continue; }
      const op = ops.find((o) => m > o.a && m < o.b);
      if (op) { op.door.wallLevel = Math.min(op.door.wallLevel ?? Infinity, level); flush(); continue; }
      const sides = [sideAt(L.axis, L.fixed, m, true), sideAt(L.axis, L.fixed, m, false)];
      if (cur && cur.level === level && cur.sides[0] === sides[0] && cur.sides[1] === sides[1] && Math.abs(cur.b - a) < 1e-9) { cur.b = b; continue; }
      flush();
      cur = { axis: L.axis, fixed: L.fixed, a, b, level, sides };
    }
    flush();
  }
  walls.sort((p, q) => (p.axis < q.axis ? -1 : p.axis > q.axis ? 1 : p.fixed - q.fixed || p.a - q.a));
  walls.forEach((w, i) => {
    w.id = `wall-${String(i).padStart(3, '0')}`;
    w.y0 = 0; w.y1 = heights[w.level] ?? heights[2];
    w.height = w.y1;
    w.exterior = w.sides[0] === null || w.sides[1] === null;
  });
  for (const d of doors) {
    if (d.x == null) continue;
    if (d.wallLevel == null) warnings.push(`戸口 ${d.id} が壁と重ならない`);
    d.wallHeight = heights[d.wallLevel] ?? null;
  }
  // 平行で間隔が壁の厚さ未満の壁（R001-03）
  const thin = [];
  const byAxis = { x: walls.filter((w) => w.axis === 'x'), z: walls.filter((w) => w.axis === 'z') };
  for (const list of Object.values(byAxis)) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const p = list[i], q = list[j], gap = Math.abs(p.fixed - q.fixed);
    if (gap > 0 && gap < WALL_THICKNESS && Math.min(p.b, q.b) > Math.max(p.a, q.a)) thin.push(`${p.id}/${q.id}`);
  }
  if (thin.length) warnings.push(`間隔が壁の厚さ未満の平行な壁 ${thin.length} 組: ${thin.slice(0, 5).join(', ')}`);
  return { walls, warnings };
}

// ---------------------------------------------------------------- people
// 順路で入る部屋に1体ずつ。部屋の中心ではなく、順路の折れ線から離れた位置（R001-07）。
// 候補：壁から wallMargin 以上離れ、くぼみに入らない格子点。順路からの距離が
//   need = max(minRouteDistance, min(2.5, 最大距離の半分)) 以上のうち、部屋の中心に最も近い点。
function placePeople(rooms, route, doors) {
  const wp = route.waypoints;
  const segs = [];
  for (let i = 1; i < wp.length; i++) segs.push([wp[i - 1], wp[i]]);
  const dSeg = (p, [u, v]) => {
    const dx = v.x - u.x, dy = v.y - u.y, L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / L2)) : 0;
    return Math.hypot(p.x - u.x - t * dx, p.y - u.y - t * dy);
  };
  const out = [];
  for (const r of rooms) {
    if (r.kind !== 'room' || r.routeIndex < 0) continue;
    const m = PEOPLE.wallMargin + WALL_THICKNESS / 2;
    const X0 = r.x0 + m, X1 = r.x1 - m, Y0 = r.y0 + m, Y1 = r.y1 - m;
    if (X1 <= X0 || Y1 <= Y0) continue;
    const step = Math.max(PEOPLE.gridStep, Math.min(X1 - X0, Y1 - Y0) / 24);
    const near = segs.filter(([u, v]) => Math.max(u.x, v.x) > r.x0 - 30 && Math.min(u.x, v.x) < r.x1 + 30 && Math.max(u.y, v.y) > r.y0 - 30 && Math.min(u.y, v.y) < r.y1 + 30);
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    const cands = [];
    for (let x = X0; x <= X1 + 1e-9; x += step) for (let y = Y0; y <= Y1 + 1e-9; y += step) {
      const n = r.notch;
      if (n && x > n.x0 - 0.5 && x < n.x1 + 0.5 && y > n.y0 - 0.5 && y < n.y1 + 0.5) continue;
      const p = { x, y };
      const d = near.reduce((s, sg) => Math.min(s, dSeg(p, sg)), Infinity);
      cands.push({ x, y, d, c: Math.hypot(x - cx, y - cy) });
    }
    if (!cands.length) continue;
    const maxD = Math.max(...cands.map((c) => c.d));
    const need = Math.max(PEOPLE.minRouteDistance, Math.min(2.5, maxD / 2));
    const ok = cands.filter((c) => c.d >= need - 1e-9).sort((a, b) => a.c - b.c || a.x - b.x || a.y - b.y);
    if (!ok.length) continue;
    out.push({ roomId: r.id, x: ok[0].x, y: ok[0].y, routeDistance: ok[0].d });
  }
  return out;
}

// ---------------------------------------------------------------- queries
/** 部屋を ID（経路）または名前で探す。名前が複数に当たるときは順路で最初のものを選び、警告を返す（R001-08）。 */
export function findRoom(model, query) {
  if (!query) return { room: null, warning: null };
  const exact = model.rooms.find((r) => r.id === query);
  if (exact) return { room: exact, warning: null };
  const hits = model.rooms.filter((r) => r.name === query);
  if (!hits.length) return { room: null, warning: `部屋「${query}」が見つかりません` };
  const sorted = hits.slice().sort((a, b) => (a.routeIndex < 0) - (b.routeIndex < 0) || a.routeIndex - b.routeIndex || b.area - a.area);
  return { room: sorted[0], warning: hits.length > 1 ? `「${query}」は ${hits.length} 件あります（${hits.map((h) => h.id).join('、')}）。「${sorted[0].id}」を使います。ID（区分/部屋）で指定してください` : null };
}

/** 目線で立てる部屋（kind room で順路上）に読み替える。区画 → 最初に入る部屋、床区画・くぼみ → それを含む部屋。 */
export function standingRoom(model, room) {
  const byId = new Map(model.rooms.map((r) => [r.id, r]));
  let r = room;
  for (let i = 0; i < 4 && r; i++) {
    if (r.kind === 'room' && r.routeIndex >= 0) return r;
    if (r.kind === 'hall') r = model.rooms.filter((k) => k.parentId === r.id && k.routeIndex >= 0).sort((a, b) => a.routeIndex - b.routeIndex)[0];
    else if (r.hostId) r = byId.get(r.hostId);
    else r = byId.get(r.parentId);
  }
  return null;
}

/** 点 (x, y) から最も近い壁面までの水平距離（壁の厚さを含めた箱の外側から）。 */
export function wallDistance(model, x, y) {
  const h = model.wallThickness / 2;
  let best = Infinity, wall = null;
  for (const w of model.walls) {
    const [x0, x1, y0, y1] = w.axis === 'x' ? [w.a - h, w.b + h, w.fixed - h, w.fixed + h] : [w.fixed - h, w.fixed + h, w.a - h, w.b + h];
    const dx = Math.max(x0 - x, 0, x - x1), dy = Math.max(y0 - y, 0, y - y1);
    const inside = dx === 0 && dy === 0;
    const d = inside ? -Math.min(x - x0, x1 - x, y - y0, y1 - y) : Math.hypot(dx, dy);
    if (d < best) { best = d; wall = w.id; }
  }
  return { distance: best, wallId: wall };
}
