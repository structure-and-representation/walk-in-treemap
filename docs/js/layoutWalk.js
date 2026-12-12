// このファイルは spike/layout.mjs の写し（ブラウザでも Node でもそのまま動く。依存なし）。
// 正本は spike/layout.mjs ではなく、こちら（docs/js/layoutWalk.js）。spike/ は参照用として凍結。
// 変更するときは notes/architecture.md の「場面モデル」の契約を保つこと（model.js が唯一の利用者）。
//
// walk-in-treemap: 「歩く順路」が成立するツリーマップの分割と、戸口・順路の計算。
//
// 推奨案：
//   1階層目 = スパイラル・スラブ分割。語りの順を逆にたどり、最後に歩く（いちばん大きい）区分から
//            残りの矩形の1辺に沿った帯（スラブ）として1〜3個ずつ置く。語りで隣り合う区分が
//            戸口を開けられる長さの辺を共有することを条件に、縦横比の最悪値が最小の置き方を探索する。
//            歩く人は小部屋の集まる一角から出発し、外へ向かってだんだん大きな区画へ出る。
//   2階層目 = 蛇行ストリップ（ブストロフェドン）。行分けを総当たり（多いときは動的計画法）し、
//            反転4通りの中から、区画をまたぐ戸口まで含めて順路全体が最もよくなる組み合わせを
//            鎖状の動的計画法で選ぶ。
//   小さい区分 = 部屋にせず「くぼみ」。同じ階層のくぼみをまとめて、受け入れる部屋の角に
//            正方形に近い形で彫り込む（戸口と重ならない、戸口から最も遠い角）。
//
// 単位：入力の値（既定は億円）× m2PerUnit = ㎡。座標は m（x 右、y 下。3D では y を奥行き z に）。
// 依存なし。

export const DEFAULTS = {
  m2PerUnit: 0.01, // 1億円 = 0.01㎡（1兆円 = 100㎡）
  width: null, // 既定は総面積の平方根（正方形）
  height: null,
  // ㎡。これ未満の区分は部屋にせず「くぼみ」にする。数値なら両階層共通。
  // 既定：1階層目 10㎡（1,000億円）、2階層目 20㎡（2,000億円）
  minRoomArea: { top: 10, inner: 20 },
  door: { min: 2.0, preferred: 2.4, margin: 0.3 }, // 戸口の最小幅・標準幅、戸口の両脇に残す壁（m）
  minWalkSide: 1.2, // これ未満の短辺の部屋は歩けない
  approach: 1.5, // 戸口の手前・奥に置く通過点までの距離（m）
  top: 'spiral', // 1階層目：'spiral' | 'snake'
  maxGroup: 3, // スパイラルの1本の帯に並べる区分の最大数
  searchLimit: 3e6,
  innerVariants: 3, // 2階層目の行分け候補（向きごと）
  keepTop: 20, // スパイラル探索で残す1階層目の上位案の数（2階層目まで置いて選び直す）
  preferClimax: true, // true（=2）または区間数。終盤（最後の2区間＝国債費・社会保障関係費に入るところ）で区画の短辺（入ったときに感じる幅）が広がっていく案を、縦横比より優先する
};

const EPS = 1e-6;

// ---------------------------------------------------------------- geometry
export const rw = (r) => r.x1 - r.x0;
export const rh = (r) => r.y1 - r.y0;
export const area = (r) => rw(r) * rh(r);
export const center = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
export const shortSide = (r) => Math.min(rw(r), rh(r));
export const aspect = (r) => Math.max(rw(r), rh(r)) / Math.max(EPS, Math.min(rw(r), rh(r)));

/** 2つの矩形が共有する辺。{orient:'v'|'h', at, a, b, length} か null。 */
export function sharedEdge(p, q) {
  const seg = (orient, at, a, b) => (b - a > EPS ? { orient, at, a, b, length: b - a } : null);
  if (Math.abs(p.x1 - q.x0) < 1e-4) return seg('v', p.x1, Math.max(p.y0, q.y0), Math.min(p.y1, q.y1));
  if (Math.abs(q.x1 - p.x0) < 1e-4) return seg('v', p.x0, Math.max(p.y0, q.y0), Math.min(p.y1, q.y1));
  if (Math.abs(p.y1 - q.y0) < 1e-4) return seg('h', p.y1, Math.max(p.x0, q.x0), Math.min(p.x1, q.x1));
  if (Math.abs(q.y1 - p.y0) < 1e-4) return seg('h', p.y0, Math.max(p.x0, q.x0), Math.min(p.x1, q.x1));
  return null;
}

function flipRect(r, R, fx, fy) {
  const o = { ...r };
  if (fx) { o.x0 = R.x0 + R.x1 - r.x1; o.x1 = R.x0 + R.x1 - r.x0; }
  if (fy) { o.y0 = R.y0 + R.y1 - r.y1; o.y1 = R.y0 + R.y1 - r.y0; }
  return o;
}

/** 値に比例した2分割の繰り返し（d3.treemapBinary と同じ考え方）。床の区画・くぼみの中の細分に使う。 */
export function binarySplit(R, items, A = (d) => d.area) {
  const out = new Array(items.length);
  const rec = (R, lo, hi) => {
    if (hi - lo === 1) { out[lo] = R; return; }
    const tot = items.slice(lo, hi).reduce((s, d) => s + A(d), 0);
    let acc = 0, k = lo;
    while (k < hi - 1 && acc + A(items[k]) <= tot / 2) acc += A(items[k++]);
    if (k === lo) acc += A(items[k++]);
    const f = tot > 0 ? acc / tot : 0.5;
    if (rw(R) >= rh(R)) {
      const x = R.x0 + rw(R) * f;
      rec({ ...R, x1: x }, lo, k); rec({ ...R, x0: x }, k, hi);
    } else {
      const y = R.y0 + rh(R) * f;
      rec({ ...R, y1: y }, lo, k); rec({ ...R, y0: y }, k, hi);
    }
  };
  if (items.length) rec(R, 0, items.length);
  return out;
}

// ---------------------------------------------------------------- data
/**
 * 階層データと語りの順を、レイアウト用のノードにする。
 *   kind（1階層目）: 'hall'  = 部屋になる内訳が2つ以上ある区画（高い壁で囲み、中を低い壁で仕切る）
 *                    'room'  = 1つの部屋（内訳があっても床の区画 'cell' として描くだけ）
 *                    'alcove'= くぼみ
 *   kind（2階層目）: 'room' | 'alcove' | 'cell'
 * seq / routeKids は語りの順。くぼみは niche（まとめて彫り込む単位）に入る。
 */
export function normalize(tree, order, innerOrder = {}, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const warnings = [];
  const mk = (d, parent) => {
    let kids = d.children?.length ? d.children.map((c) => mk(c, d.name)) : null;
    if (kids) {
      const zero = kids.filter((k) => !(k.value > 0));
      if (zero.length) warnings.push(`${d.name}: 値が0の内訳 ${zero.length} 件は除外`);
      kids = kids.filter((k) => k.value > 0);
      if (!kids.length) kids = null;
    }
    const value = kids ? kids.reduce((s, k) => s + k.value, 0) : d.value;
    if (kids && d.value != null && Math.abs(d.value - value) > 0.5) warnings.push(`${d.name}: 値 ${d.value} と内訳の合計 ${value} の差 ${d.value - value}（内訳の合計を使う）`);
    return { id: parent ? `${parent}/${d.name}` : d.name, name: d.name, parent: parent ?? null, depth: parent ? 2 : 1, value, area: value * o.m2PerUnit, children: kids };
  };
  const nodes = tree.children.filter((c) => c.value > 0).map((c) => mk(c, null));
  const minTop = typeof o.minRoomArea === 'object' ? o.minRoomArea.top : o.minRoomArea;
  const minInner = typeof o.minRoomArea === 'object' ? o.minRoomArea.inner : o.minRoomArea;
  for (const n of nodes) {
    n.alcove = n.area < minTop;
    n.routeKids = [];
    if (!n.children) { n.kind = n.alcove ? 'alcove' : 'room'; continue; }
    for (const k of n.children) k.alcove = k.area < minInner;
    const rooms = n.children.filter((k) => !k.alcove);
    if (!n.alcove && rooms.length >= 2) {
      n.kind = 'hall';
      const io = innerOrder[n.name] ?? rooms.slice().sort((a, b) => a.value - b.value).map((k) => k.name);
      n.routeKids = arrange(n.children, io, n.name);
      for (const k of n.children) k.kind = k.alcove ? 'alcove' : 'room';
      makeNiche(n, n.children.filter((k) => k.alcove), n.routeKids, warnings);
    } else {
      n.kind = n.alcove ? 'alcove' : 'room';
      for (const k of n.children) k.kind = 'cell';
    }
  }
  const seq = arrange(nodes, order, '1階層目');
  makeNiche({ name: '1階層目' }, nodes.filter((n) => n.alcove), seq.filter((n) => n.kind === 'room'), warnings);
  for (const n of [...seq, ...seq.flatMap((p) => p.routeKids)]) n.larea = n.area + (n.niche?.area ?? 0);
  const total = nodes.reduce((s, n) => s + n.area, 0);
  return { nodes, seq, total, warnings, opts: o };
}

// 同じ階層のくぼみをまとめて1つの「くぼみ」にし、受け入れる部屋（床区画を持たない部屋を優先し、その中で最大）を決める。
function makeNiche(parent, alcoves, hosts, warnings) {
  if (!alcoves.length) return;
  const cands = hosts.filter((h) => !h.children);
  const host = (cands.length ? cands : hosts).slice().sort((a, b) => b.area - a.area)[0];
  if (!host) throw new Error(`${parent.name}: くぼみを受け入れる部屋がない`);
  const members = alcoves.slice().sort((a, b) => b.value - a.value);
  host.niche = { members, area: members.reduce((s, a) => s + a.area, 0) };
  for (const a of members) a.host = host.id;
  warnings.push(`${parent.name}: くぼみ ${members.length} 件（計 ${host.niche.area.toFixed(1)}㎡：${members.map((a) => a.name).join('、')}）を「${host.name}」に彫り込む`);
}

function arrange(list, order, label) {
  const byName = new Map(list.map((n) => [n.name, n]));
  const route = [];
  for (const name of order) {
    const n = byName.get(name);
    if (!n) throw new Error(`${label}: 語りの順にある「${name}」がデータにない`);
    if (!n.alcove) route.push(n);
  }
  const missing = list.filter((n) => !n.alcove && !order.includes(n.name));
  if (missing.length) throw new Error(`${label}: 語りの順に入っていない部屋がある: ${missing.map((n) => n.name).join(', ')}`);
  return route;
}

const LA = (d) => d.larea ?? d.area;

// ---------------------------------------------------------------- spiral slab layout
/** スパイラル・スラブ分割。items は語りの順（先頭が最初に歩く部屋）で、すべて順路上の区分。 */
export function spiralLayout(R, items, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const need = o.door.min + 2 * o.door.margin;
  const K = o.keep ?? 1; // 上位 K 案を返す（2階層目まで含めた評価で選び直すため）
  const out = items.slice().reverse(); // 外周から内側へ
  const n = out.length;
  const pool = []; let visits = 0;
  const bound = () => (pool.length < K ? Infinity : pool[pool.length - 1].key[0]);
  const placed = new Array(n);

  const rec = (R, i, worst, sumLog) => {
    if (++visits > o.searchLimit) return;
    for (let k = 1; k <= Math.min(o.maxGroup, n - i); k++) {
      const group = out.slice(i, i + k);
      const gsum = group.reduce((s, d) => s + LA(d), 0);
      const slabs = [];
      if (i + k === n) {
        slabs.push({ slab: R, axis: 'x' }, { slab: R, axis: 'y' });
      } else {
        const t = gsum / rh(R), u = gsum / rw(R);
        slabs.push({ slab: { ...R, x1: R.x0 + t }, axis: 'y', rest: { ...R, x0: R.x0 + t } });
        slabs.push({ slab: { ...R, x0: R.x1 - t }, axis: 'y', rest: { ...R, x1: R.x1 - t } });
        slabs.push({ slab: { ...R, y1: R.y0 + u }, axis: 'x', rest: { ...R, y0: R.y0 + u } });
        slabs.push({ slab: { ...R, y0: R.y1 - u }, axis: 'x', rest: { ...R, y1: R.y1 - u } });
      }
      for (const s of slabs) {
        for (const dir of k > 1 ? [0, 1] : [0]) {
          const rects = placeAlong(s.slab, s.axis, group, dir);
          let ok = true;
          if (i > 0) { const e = sharedEdge(placed[i - 1].rect, rects[0]); ok = !!e && e.length >= need; }
          for (let j = 1; ok && j < k; j++) { const e = sharedEdge(rects[j - 1], rects[j]); ok = !!e && e.length >= need; }
          // 終盤の落差：最後の climax 区間では、歩く順に区画の短辺（感じる幅）が広がっていく
          for (let j = 0; ok && j < k; j++) {
            const idx = i + j;
            if (idx === 0 || idx > (o.climax ?? 0)) continue;
            const prevR = j ? rects[j - 1] : placed[i - 1].rect;
            if (shortSide(rects[j]) > shortSide(prevR) + 1e-9) ok = false;
          }
          if (!ok) continue;
          let w = worst, sl = sumLog;
          for (let j = 0; j < k; j++) {
            const a = Math.max(aspect(rects[j]), innerProxy(group[j], rects[j]));
            w = Math.max(w, a); sl += Math.log(a) * group[j].area;
          }
          if (w > bound() + 1e-9) continue;
          for (let j = 0; j < k; j++) placed[i + j] = { node: group[j], rect: rects[j] };
          if (!s.rest) {
            pool.push({ key: [w, sl], placed: placed.map((p) => ({ ...p })) });
            pool.sort((a, b) => cmpKey(a.key, b.key));
            if (pool.length > K) pool.pop();
          } else rec(s.rest, i + k, w, sl);
        }
      }
    }
  };
  rec(R, 0, 1, 0);
  if (!pool.length) return null;
  const toRes = (p) => ({ rects: new Map(p.placed.map((q) => [q.node.id, q.rect])), worstAspect: p.key[0] });
  return { ...toRes(pool[0]), alternatives: pool.map(toRes), visits, exhausted: visits <= o.searchLimit };
}

// 部屋が2つだけの区画は、中の分け方が2通りしかない（縦か横に1本の壁）。その縦横比をスパイラル探索の段階で見込む。
function innerProxy(p, R) {
  if (p.kind !== 'hall' || p.routeKids.length !== 2) return 1;
  let best = Infinity;
  for (const axis of ['x', 'y']) {
    const rs = placeAlong(R, axis, p.routeKids, 0);
    best = Math.min(best, Math.max(...rs.map(aspect)));
  }
  return best;
}

function placeAlong(slab, axis, group, dir) {
  const tot = group.reduce((s, d) => s + LA(d), 0);
  const seq = dir ? group.slice().reverse() : group;
  const rects = new Map();
  let p = axis === 'x' ? slab.x0 : slab.y0;
  const L = axis === 'x' ? rw(slab) : rh(slab);
  for (const d of seq) {
    const len = (LA(d) / tot) * L;
    rects.set(d, axis === 'x' ? { x0: p, y0: slab.y0, x1: p + len, y1: slab.y1 } : { x0: slab.x0, y0: p, x1: slab.x1, y1: p + len });
    p += len;
  }
  return group.map((d) => rects.get(d));
}

// ---------------------------------------------------------------- snake strips
/** 蛇行ストリップ：items を順に行へ詰め、行ごとに向きを反転する。partition は各行の個数。 */
export function snakeLayout(R, items, axis, partition) {
  const rects = [];
  const L = axis === 'x' ? rw(R) : rh(R);
  let off = axis === 'x' ? R.y0 : R.x0, idx = 0;
  partition.forEach((cnt, row) => {
    const rowItems = items.slice(idx, idx + cnt); idx += cnt;
    const t = rowItems.reduce((s, d) => s + LA(d), 0) / L;
    const slab = axis === 'x' ? { x0: R.x0, y0: off, x1: R.x1, y1: off + t } : { x0: off, y0: R.y0, x1: off + t, y1: R.y1 };
    rects.push(...placeAlong(slab, axis, rowItems, row % 2));
    off += t;
  });
  return rects;
}

function scoreSnake(items, rects, o) {
  const need = o.door.min + 2 * o.door.margin;
  let fails = 0, worst = 1, sl = 0, minShort = Infinity;
  items.forEach((d, i) => { const a = aspect(rects[i]); worst = Math.max(worst, a); sl += Math.log(a) * d.area; minShort = Math.min(minShort, shortSide(rects[i])); });
  for (let j = 1; j < items.length; j++) { const e = sharedEdge(rects[j - 1], rects[j]); if (!e || e.length < need) fails++; }
  return [fails, minShort < o.minWalkSide ? 1 : 0, worst, sl];
}

/** 蛇行ストリップの行分け候補を良い順に返す。n ≤ 14 は総当たり、それより多いときは動的計画法で最良の1つ。 */
export function snakeCandidates(R, items, opts = {}, topK = 3) {
  const o = { ...DEFAULTS, ...opts };
  const n = items.length;
  const res = [];
  for (const axis of ['x', 'y']) {
    const list = [];
    const parts = n <= 14 ? allPartitions(n) : [snakeDP(R, items, axis, o)];
    for (const part of parts) {
      const rects = snakeLayout(R, items, axis, part);
      list.push({ axis, partition: part, rects, key: scoreSnake(items, rects, o) });
    }
    list.sort((a, b) => cmpKey(a.key, b.key));
    res.push(...list.slice(0, topK));
  }
  return res.sort((a, b) => cmpKey(a.key, b.key));
}

function allPartitions(n) {
  const out = [];
  for (let mask = 0; mask < 1 << (n - 1); mask++) {
    const part = []; let c = 1;
    for (let i = 0; i < n - 1; i++) { if (mask & (1 << i)) { part.push(c); c = 1; } else c++; }
    part.push(c); out.push(part);
  }
  return out;
}

// 行 [j,i) を最後の行とする最良の分け方を、(失敗数, 縦横比の最悪値, Σlog縦横比) の辞書順で求める（近似）。
function snakeDP(R, items, axis, o) {
  const need = o.door.min + 2 * o.door.margin;
  const n = items.length, L = axis === 'x' ? rw(R) : rh(R);
  const pre = [0]; items.forEach((d) => pre.push(pre.at(-1) + LA(d)));
  const rowInfo = (j, i) => {
    const t = (pre[i] - pre[j]) / L; let worst = 1, sl = 0;
    const lens = [];
    for (let k = j; k < i; k++) { const len = LA(items[k]) / t; lens.push(len); const a = Math.max(len, t) / Math.min(len, t); worst = Math.max(worst, a); sl += Math.log(a) * items[k].area; }
    return { worst, sl, first: lens[0], last: lens.at(-1), fails: t < need ? i - j - 1 : 0 };
  };
  const best = new Map();
  for (let i = 1; i <= n; i++) for (let j = 0; j < i; j++) {
    const r = rowInfo(j, i);
    if (j === 0) { best.set(`0,${i}`, { key: [r.fails, r.worst, r.sl], prev: null }); continue; }
    let b = null;
    for (let k = 0; k < j; k++) {
      const p = best.get(`${k},${j}`), pr = rowInfo(k, j);
      const cross = Math.min(pr.last, r.first) >= need ? 0 : 1;
      const key = [p.key[0] + r.fails + cross, Math.max(p.key[1], r.worst), p.key[2] + r.sl];
      if (!b || cmpKey(key, b.key) < 0) b = { key, prev: k };
    }
    best.set(`${j},${i}`, b);
  }
  let bj = 0, bk = null;
  for (let j = 0; j < n; j++) { const b = best.get(`${j},${n}`); if (!bk || cmpKey(b.key, bk) < 0) { bk = b.key; bj = j; } }
  const cuts = [n]; let i = n, j = bj;
  while (j !== null) { cuts.push(j); const p = best.get(`${j},${i}`).prev; i = j; j = p; }
  cuts.reverse();
  const part = []; for (let k = 1; k < cuts.length; k++) part.push(cuts[k] - cuts[k - 1]);
  return part;
}

function cmpKey(a, b) {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-9) return a[i] - b[i];
  return 0;
}

// ---------------------------------------------------------------- route & doors
/** 順路で入る部屋の列（語りの順）。 */
export function routeRooms(norm) {
  return norm.seq.flatMap((p) => (p.kind === 'hall' ? p.routeKids : [p]));
}

/** 矩形が決まった構造から、順路・戸口・通過点を求める。rects: Map(id -> rect)。 */
export function computeRoute(norm, rects, opts = {}) {
  const o = { ...DEFAULTS, ...norm.opts, ...opts };
  const need = o.door.min + 2 * o.door.margin;
  const R = (n) => rects.get(n.id);
  const parents = norm.seq;
  const level1 = [];
  for (let i = 1; i < parents.length; i++) {
    const e = sharedEdge(R(parents[i - 1]), R(parents[i]));
    level1.push({ from: parents[i - 1].id, to: parents[i].id, shared: e ? e.length : 0, ok: !!e && e.length >= need });
  }
  const rooms = routeRooms(norm);
  const doors = [];
  // avoidNotches（くぼみを彫ったあとの最後の計算だけ）：戸口の開口をくぼみの縁から離す
  const notchOf = (n) => (o.avoidNotches && n.notch ? [n.notch] : []);
  for (let i = 1; i < rooms.length; i++) doors.push(makeDoor(rooms[i - 1], rooms[i], R(rooms[i - 1]), R(rooms[i]), o, [...notchOf(rooms[i - 1]), ...notchOf(rooms[i])]));
  const wp = [{ type: 'start', room: rooms[0].id, ...center(R(rooms[0])) }];
  for (let i = 1; i < rooms.length; i++) {
    const d = doors[i - 1];
    if (d.x != null) {
      const ra = R(rooms[i - 1]), rb = R(rooms[i]);
      const da = Math.min(o.approach, (d.orient === 'v' ? rw(ra) : rh(ra)) * 0.45);
      const db = Math.min(o.approach, (d.orient === 'v' ? rw(rb) : rh(rb)) * 0.45);
      wp.push({ type: 'door-before', door: i - 1, room: rooms[i - 1].id, x: d.x - d.nx * da, y: d.y - d.ny * da });
      wp.push({ type: 'door', door: i - 1, x: d.x, y: d.y });
      wp.push({ type: 'door-after', door: i - 1, room: rooms[i].id, x: d.x + d.nx * db, y: d.y + d.ny * db });
    }
    wp.push({ type: 'room', room: rooms[i].id, ...center(R(rooms[i])) });
  }
  wp.push({ type: 'ascend', room: rooms.at(-1).id, x: wp.at(-1).x, y: wp.at(-1).y });
  let length = 0;
  for (let i = 1; i < wp.length; i++) length += Math.hypot(wp[i].x - wp[i - 1].x, wp[i].y - wp[i - 1].y);
  return { rooms: rooms.map((r) => r.id), level1, doors, waypoints: wp, length };
}

/**
 * 2部屋の共有辺に戸口を置く。notches（両側の部屋のくぼみの矩形）を渡すと、共有辺に接するくぼみの縁から
 * 開口（幅＋両脇の壁 door.margin）を離して置く。くぼみが部屋の角にあり、別の辺に彫られていても、
 * その縁が共有辺に接していれば対象（財務省のくぼみと国土交通省からの戸口の例：戸口の中心がくぼみの壁の面から 0.22m だった）。
 * 離して置ける位置がなければ、従来どおりの位置にする。
 */
export function makeDoor(A, B, ra, rb, o = DEFAULTS, notches = []) {
  const level = A.parent && A.parent === B.parent ? 2 : 1;
  const e = sharedEdge(ra, rb);
  const base = { from: A.id, to: B.id, level };
  if (!e) return { ...base, available: 0, usable: 0, width: 0, ok: false, x: null, y: null };
  const usable = Math.max(0, e.length - 2 * o.door.margin);
  const ok = usable >= o.door.min - 1e-9;
  const width = ok ? Math.min(usable, o.door.preferred) : usable;
  const ca = center(ra), cb = center(rb);
  const target = e.orient === 'v' ? (ca.y + cb.y) / 2 : (ca.x + cb.x) / 2;
  const lo = e.a + o.door.margin + width / 2, hi = e.b - o.door.margin - width / 2;
  let pos = lo <= hi ? Math.min(hi, Math.max(lo, target)) : (e.a + e.b) / 2;
  if (lo <= hi && notches.length) {
    // 共有辺の上で、くぼみが接している範囲 → 戸口の中心が入ってはいけない範囲
    const half = width / 2 + o.door.margin;
    const bans = [];
    for (const n of notches) {
      const touches = e.orient === 'h' ? Math.abs(n.y0 - e.at) < 1e-4 || Math.abs(n.y1 - e.at) < 1e-4 : Math.abs(n.x0 - e.at) < 1e-4 || Math.abs(n.x1 - e.at) < 1e-4;
      if (!touches) continue;
      const [a, b] = e.orient === 'h' ? [n.x0, n.x1] : [n.y0, n.y1];
      bans.push([a - half, b + half]);
    }
    const banned = (p) => bans.some(([a, b]) => p > a + 1e-9 && p < b - 1e-9);
    if (bans.length && banned(pos)) {
      // 許される位置のうち、元の目標に最も近いもの（範囲の端の候補から選ぶ）
      const cands = [lo, hi, ...bans.flat()].filter((p) => p >= lo - 1e-9 && p <= hi + 1e-9 && !banned(p));
      if (cands.length) pos = cands.sort((p, q) => Math.abs(p - target) - Math.abs(q - target))[0];
    }
  }
  const x = e.orient === 'v' ? e.at : pos, y = e.orient === 'v' ? pos : e.at;
  const nx = e.orient === 'v' ? Math.sign(cb.x - ca.x) : 0, ny = e.orient === 'h' ? Math.sign(cb.y - ca.y) : 0;
  return { ...base, orient: e.orient, available: e.length, usable, width, ok, x, y, nx, ny };
}

// ---------------------------------------------------------------- evaluation
/** 指標（比較スクリプトと推奨案で共通）。rects には全ノード（くぼみ・床区画を含む）の矩形が必要。 */
export function evaluate(norm, rects, route, opts = {}) {
  const o = { ...DEFAULTS, ...norm.opts, ...opts };
  const byId = new Map(norm.nodes.flatMap((p) => [[p.id, p], ...(p.children ?? []).map((k) => [k.id, k])]));
  const roomRects = route.rooms.map((id) => rects.get(id));
  const parents = norm.seq;
  const ratios1 = [];
  for (let i = 1; i < parents.length; i++) ratios1.push(parents[i].area / parents[i - 1].area);
  const ratios2 = [];
  for (let i = 1; i < route.rooms.length; i++) ratios2.push(byId.get(route.rooms[i]).area / byId.get(route.rooms[i - 1]).area);
  const leaves = norm.nodes.flatMap((p) => p.children ?? [p]);
  const wAsp = leaves.reduce((s, l) => s + aspect(rects.get(l.id)) * l.area, 0) / leaves.reduce((s, l) => s + l.area, 0);
  const tops = norm.nodes.filter((p) => !p.alcove);
  return {
    level1: { ok: route.level1.filter((d) => d.ok).length, total: route.level1.length, minShared: Math.min(...route.level1.map((d) => d.shared)) },
    level2: { ok: route.doors.filter((d) => d.ok).length, total: route.doors.length, minUsable: Math.min(...route.doors.map((d) => d.usable)) },
    rooms: {
      count: roomRects.length,
      worstAspect: Math.max(...roomRects.map(aspect)),
      minShort: Math.min(...roomRects.map(shortSide)),
      unwalkable: roomRects.filter((r) => shortSide(r) < o.minWalkSide).length,
      over4: roomRects.filter((r) => aspect(r) > 4).length,
    },
    drop: {
      level1Ratios: ratios1,
      level1Ascending: ratios1.filter((r) => r >= 1).length / ratios1.length,
      climax: parents.slice(-3).map((p) => p.name),
      climaxRatios: ratios1.slice(-3), // 面積比（分割方法によらない）
      // 区画の短辺（＝その空間に入ったときに感じる幅）の比。分割方法で変わる
      climaxShortRatios: parents.slice(-4).map((p, i, a) => (i ? shortSide(rects.get(p.id)) / shortSide(rects.get(a[i - 1].id)) : null)).slice(1),
      level1ShortAscending: parents.slice(1).filter((p, i) => shortSide(rects.get(p.id)) >= shortSide(rects.get(parents[i].id))).length / (parents.length - 1),
      maxStep2: Math.max(...ratios2),
    },
    overview: {
      weightedAspect: wAsp,
      topWorstAspect: Math.max(...tops.map((p) => aspect(rects.get(p.id)))),
      leafWorstAspect: Math.max(...leaves.filter((l) => l.area >= 1).map((l) => aspect(rects.get(l.id)))),
    },
    routeLength: route.length,
  };
}

// ---------------------------------------------------------------- main entry
/**
 * 推奨レイアウト。
 * @param tree  { children: [{ name, value, children? }] }（値は億円。m2PerUnit で㎡に換算）
 * @param order 1階層目の語りの順（名前の配列。くぼみになる区分は省略可）
 * @param opts  { innerOrder: {親の名前: [子の名前...]}, width, height, minRoomArea, door, top, ... }
 * @returns {{ width, height, rooms, doors, route, level1, inner, checks, metrics, warnings }}
 *   rooms[]: { id, name, parent, depth, value, area, kind, x0,y0,x1,y1, host?, notch? }
 *     kind: 'hall'（高い壁の区画、中に部屋）| 'room'（順路で入る部屋）| 'alcove'（くぼみ）| 'cell'（床の区画、壁なし）
 *     notch: 部屋の矩形からこの矩形を除いた L 字が実際の床（くぼみが彫り込まれている）
 *   doors[]: { from, to, level(1=高い壁,2=低い壁), x, y, orient('v'|'h'), width, available, usable, ok, nx, ny }
 *   route.waypoints[]: { type: start|door-before|door|door-after|room|ascend, x, y, room?, door? }
 */
export function layoutWalk(tree, order, opts = {}) {
  const o = { ...DEFAULTS, ...opts, door: { ...DEFAULTS.door, ...(opts.door ?? {}) } };
  const norm = normalize(tree, order, opts.innerOrder ?? {}, o);
  const W = o.width ?? Math.sqrt(norm.total), H = o.height ?? norm.total / W;
  const frame = { x0: 0, y0: 0, x1: W, y1: H };
  // 1階層目
  let tops;
  if (o.top === 'snake') {
    const c = snakeCandidates(frame, norm.seq, o, 1)[0];
    tops = [new Map(norm.seq.map((n, i) => [n.id, c.rects[i]]))];
  } else {
    // 帯1区分ずつの探索と、帯に maxGroup 区分まで並べる探索の、それぞれ上位案を集める
    tops = [];
    const climax = o.preferClimax === true ? 2 : +o.preferClimax || 0; // 何区間ぶん短辺の広がりを課すか
    for (const c of climax ? [climax, 0] : [0]) {
      for (const g of [...new Set([1, o.maxGroup])]) {
        const s = spiralLayout(frame, norm.seq, { ...o, maxGroup: g, keep: o.keepTop, climax: c });
        if (!s) continue;
        if (!s.exhausted) norm.warnings.push(`spiral: 探索を ${o.searchLimit} 回で打ち切った（最適とは限らない）`);
        tops.push(...s.alternatives.map((a) => a.rects));
      }
      if (c && tops.length) {
        // 終盤の条件つきで、戸口がすべて開き歩けない部屋も無い案があれば、条件なしの探索は省く
        const ok = tops.some((t) => { const f = finishLayout(norm, new Map(t), o); return f.route.doors.every((d) => d.ok) && f.metrics.rooms.unwalkable === 0; });
        if (ok) break;
      }
    }
    if (!tops.length) throw new Error('spiral: 語りの順の全区間に戸口を開けられる置き方が見つからない（top: "snake" を試す）');
  }
  // 1階層目の上位案それぞれに2階層目まで置いて、部屋の歩きやすさで選び直す
  let bestI = 0, bestKey = null;
  if (tops.length > 1) {
    tops.forEach((t, i) => {
      const f = finishLayout(norm, new Map(t), o);
      const m = f.metrics;
      const climaxDown = m.drop.climaxShortRatios.filter((r) => r < 1).length; // 終盤で空間の幅が狭まる区間の数
      const key = [f.route.doors.filter((d) => !d.ok).length, m.rooms.unwalkable, o.preferClimax ? climaxDown : 0, Math.round(m.rooms.worstAspect * 2) / 2, m.rooms.over4, m.overview.weightedAspect];
      if (!bestKey || cmpKey(key, bestKey) < 0) { bestKey = key; bestI = i; }
    });
  }
  const { rects, route, metrics, crossing, inner } = finishLayout(norm, new Map(tops[bestI]), o);

  const rooms = [];
  for (const p of norm.nodes) {
    rooms.push(toRoom(p, rects.get(p.id)));
    for (const k of p.children ?? []) rooms.push(toRoom(k, rects.get(k.id)));
  }
  const failing = route.doors.filter((d) => !d.ok);
  return {
    width: W, height: H,
    rooms,
    doors: route.doors,
    route: { rooms: route.rooms, waypoints: route.waypoints, length: route.length },
    level1: route.level1,
    inner,
    checks: {
      allDoorsOk: failing.length === 0,
      failing: failing.map((d) => ({ from: d.from, to: d.to, level: d.level, available: d.available })),
      routeCrossesNiche: [...new Set(crossing)],
    },
    metrics,
    warnings: norm.warnings,
    _norm: norm, _rects: rects,
  };
}

// 1階層目の矩形が決まった後：2階層目の配置（鎖状の動的計画法）、くぼみ、床区画、順路。
function finishLayout(norm, rects, o) {
  // 区画ごとの候補（行分け × 反転4通り）を、区画をまたぐ戸口も含めて選ぶ
  const variants = norm.seq.map((p) => {
    const R = rects.get(p.id);
    if (p.kind !== 'hall') return [{ rects: [R], key: [0, 0, 0] }];
    const v = [];
    for (const c of snakeCandidates(R, p.routeKids, o, o.innerVariants)) {
      for (const fx of [false, true]) for (const fy of [false, true]) {
        const rs = c.rects.map((r) => flipRect(r, R, fx, fy));
        let fails = 0, usable = 0;
        for (let j = 1; j < rs.length; j++) { const d = makeDoor(p.routeKids[j - 1], p.routeKids[j], rs[j - 1], rs[j], o); fails += d.ok ? 0 : 1; usable += Math.min(d.usable, 6); }
        v.push({ rects: rs, axis: c.axis, partition: c.partition, fx, fy, key: [fails, Math.max(...rs.map(aspect)), -usable] });
      }
    }
    return v;
  });
  const endNode = (i, first) => (norm.seq[i].kind === 'hall' ? (first ? norm.seq[i].routeKids[0] : norm.seq[i].routeKids.at(-1)) : norm.seq[i]);
  const trace = [variants[0].map((v) => ({ key: v.key, prev: null }))];
  for (let i = 1; i < variants.length; i++) {
    trace.push(variants[i].map((v) => {
      let b = null;
      variants[i - 1].forEach((u, ui) => {
        const d = makeDoor(endNode(i - 1, false), endNode(i, true), u.rects.at(-1), v.rects[0], o);
        const pk = trace[i - 1][ui].key;
        const key = [pk[0] + v.key[0] + (d.ok ? 0 : 1), pk[1] + v.key[1], pk[2] + v.key[2] - Math.min(d.usable, 6)];
        if (!b || cmpKey(key, b.key) < 0) b = { key, prev: ui };
      });
      return b;
    }));
  }
  const last = trace.at(-1);
  const choice = new Array(variants.length);
  choice[variants.length - 1] = last.reduce((bi, d, i) => (cmpKey(d.key, last[bi].key) < 0 ? i : bi), 0);
  for (let i = variants.length - 1; i > 0; i--) choice[i - 1] = trace[i][choice[i]].prev;
  norm.seq.forEach((p, i) => { if (p.kind === 'hall') p.routeKids.forEach((k, j) => rects.set(k.id, variants[i][choice[i]].rects[j])); });

  let route = computeRoute(norm, rects, o);
  // くぼみを彫り込み、床区画を細分する
  for (const n of [...norm.seq, ...norm.seq.flatMap((p) => p.routeKids)]) delete n.notch;
  const notches = carveNiches(norm, rects, route.doors, o);
  placeCells(norm, rects);
  route = computeRoute(norm, rects, { ...o, avoidNotches: true });
  const metrics = evaluate(norm, rects, route, o);
  const crossing = route.waypoints.slice(1).flatMap((w, i) => notches.filter((n) => segHitsRect(route.waypoints[i], w, n.rect)).map((n) => n.host));
  const inner = norm.seq.map((p, i) => (p.kind === 'hall' ? { parent: p.id, axis: variants[i][choice[i]].axis, partition: variants[i][choice[i]].partition, flipX: variants[i][choice[i]].fx, flipY: variants[i][choice[i]].fy } : null)).filter(Boolean);
  return { rects, route, metrics, crossing, inner };
}

function toRoom(n, r) {
  const o = { id: n.id, name: n.name, parent: n.parent, depth: n.depth, value: n.value, area: n.area, kind: n.kind, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 };
  if (n.host) o.host = n.host;
  if (n.notch) o.notch = n.notch;
  return o;
}

function carveNiches(norm, rects, doors, o) {
  const hosts = [...norm.seq, ...norm.seq.flatMap((p) => p.routeKids)].filter((n) => n.niche);
  const out = [];
  for (const h of hosts) {
    const R = rects.get(h.id), A = h.niche.area;
    const myDoors = doors.filter((d) => (d.from === h.id || d.to === h.id) && d.x != null);
    const c0 = center(R);
    // 順路のうちこの部屋の中を通る線分（部屋の中心 → 戸口）
    const segs = myDoors.map((d) => [c0, { x: d.x, y: d.y }]);
    // 戸口（幅＋両脇の壁）が占める区間：辺ごと
    const blocked = (edge) => myDoors.filter((d) => (edge === 'L' || edge === 'R'
      ? d.orient === 'v' && Math.abs(d.x - (edge === 'L' ? R.x0 : R.x1)) < 1e-4
      : d.orient === 'h' && Math.abs(d.y - (edge === 'T' ? R.y0 : R.y1)) < 1e-4))
      .map((d) => { const c = d.orient === 'v' ? d.y : d.x, half = d.width / 2 + o.door.margin; return [c - half, c + half]; });
    const cands = [];
    for (const edge of ['L', 'R', 'T', 'B']) {
      const vertical = edge === 'L' || edge === 'R';
      const E0 = vertical ? R.y0 : R.x0, E1 = vertical ? R.y1 : R.x1; // 辺に沿った範囲
      const D = vertical ? rw(R) : rh(R); // 奥行き方向の長さ
      for (const along of [Math.sqrt(A), A / Math.min(Math.sqrt(A), 0.45 * D), E1 - E0]) {
        const full = along === E1 - E0;
        let a = full ? along : Math.min(along, 0.9 * (E1 - E0)), b = A / a;
        if (b > (full ? 0.8 : 0.45) * D) { if (full) continue; b = 0.45 * D; a = A / b; }
        if (a > E1 - E0) continue;
        const bl = blocked(edge);
        const starts = [E0, E1 - a, ...bl.flatMap(([u, v]) => [v, u - a])].filter((p) => p >= E0 - 1e-9 && p + a <= E1 + 1e-9);
        for (const p of starts) {
          if (bl.some(([u, v]) => p < v && p + a > u)) continue;
          const r = vertical
            ? { x0: edge === 'L' ? R.x0 : R.x1 - b, x1: edge === 'L' ? R.x0 + b : R.x1, y0: p, y1: p + a }
            : { x0: p, x1: p + a, y0: edge === 'T' ? R.y0 : R.y1 - b, y1: edge === 'T' ? R.y0 + b : R.y1 };
          const hits = segs.some(([u, v]) => segHitsRect(u, v, r)) ? 1 : 0;
          const corner = Math.abs(p - E0) < 1e-6 || Math.abs(p + a - E1) < 1e-6;
          const c = center(r);
          const dist = myDoors.reduce((m, d) => Math.min(m, Math.hypot(d.x - c.x, d.y - c.y)), Infinity);
          cands.push({ r, key: [hits, corner ? 0 : 1, Math.round(aspect(r)), -dist] });
        }
      }
    }
    cands.sort((x, y) => cmpKey(x.key, y.key));
    if (!cands.length) throw new Error(`「${h.name}」にくぼみを置ける壁がない`);
    const best = cands[0];
    h.notch = best.r;
    const sub = binarySplit(best.r, h.niche.members);
    h.niche.members.forEach((a, i) => {
      rects.set(a.id, sub[i]);
      if (a.children) {
        const kids = a.children.slice().sort((x, y) => y.value - x.value);
        binarySplit(sub[i], kids).forEach((r, j) => rects.set(kids[j].id, r));
      }
    });
    out.push({ host: h.id, rect: best.r });
  }
  return out;
}

// 内訳を床区画として持つ部屋：部屋の矩形を値に比例して2分割していく
function placeCells(norm, rects) {
  for (const p of norm.nodes) {
    if (p.kind !== 'room' || !p.children) continue;
    const kids = p.children.slice().sort((a, b) => b.value - a.value);
    let R = rects.get(p.id);
    if (p.notch) {
      // くぼみと重ならない最大の帯だけを使う簡易処理（面積は厳密でなくなるので、受け入れ先は内訳の無い部屋を優先している）
      const n = p.notch;
      R = [{ ...R, y1: n.y0 }, { ...R, y0: n.y1 }, { ...R, x1: n.x0 }, { ...R, x0: n.x1 }].filter((r) => rw(r) > 0 && rh(r) > 0).sort((a, b) => area(b) - area(a))[0];
    }
    binarySplit(R, kids).forEach((r, i) => rects.set(kids[i].id, r));
  }
}

function segHitsRect(p, q, r) {
  for (let i = 0; i <= 50; i++) {
    const x = p.x + ((q.x - p.x) * i) / 50, y = p.y + ((q.y - p.y) * i) / 50;
    if (x > r.x0 + 1e-6 && x < r.x1 - 1e-6 && y > r.y0 + 1e-6 && y < r.y1 - 1e-6) return true;
  }
  return false;
}
