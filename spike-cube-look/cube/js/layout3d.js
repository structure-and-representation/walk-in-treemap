// 体積で分割する3Dツリーマップと、部屋どうしのハッチ（three に依存しない純関数。Node でも動く）。
//
// 座標：y が上。全体の立方体は x,z が [-E/2, E/2]、y が [0, E]。単位は m。
// 縮尺：1兆円（10,000億円）＝ 一辺10mの立方体（1,000㎥）→ 1億円 = 0.1㎥。
//
// 公開するもの:
//   CONFIG                       既定の設定（下限・壁の厚み・ハッチの大きさ）
//   buildRooms(data, opts)       → { total, edge, sections, rooms, hatches, links, warnings }
//   formatDims(room)             部屋の寸法の文字列

export const CONFIG = {
  m3PerOku: 0.1,          // 1億円あたりの体積（㎥）。1兆円 = 1,000㎥
  minOku: 500,            // これ未満の費目は区分ごとに「その他」の1部屋にまとめる（50㎥、一辺約3.7m）
  wall: 0.4,              // 壁の厚み（m）。部屋の内側は箱を wall/2 ずつ内へ縮めたもの
  holeBase: 1.2,          // ハッチの穴の一辺（m）。両側の部屋の小さいほうに合わせて少し変える
  holeMin: 1.2,           // spike：作者の判断で全ハッチ 1.2m 角にそろえる
  holeMax: 1.2,
  linkMinSide: 1.0,       // 共有面（の内側）がこれ未満の辺しかない組は、ハッチを置かない
  margin: 0.12,           // ハッチの縁と共有面の端のすきま
  lookahead: 2,           // 分割の候補を何段先まで読むか
  cubeName: '予備費',     // この部屋はできるだけ立方体に近づける（最初の部屋。「一辺10m」と言えるように）
  minEdge: 2.4,           // 部屋のいちばん短い辺の目安（これ未満は罰。分割のあとも残れば、同じ区分の隣の費目とまとめる）
};

const AX = ['x', 'y', 'z'];

/** 区分 → 部屋（葉）の一覧。小さい費目はまとめる。 */
export function collectLeaves(data, opts = {}) {
  const minOku = opts.minOku ?? CONFIG.minOku;
  const sections = [];
  data.children.forEach((s, si) => {
    const sec = { id: `s${si}`, index: si, name: s.name, value: s.value, leaves: [] };
    const kids = s.children ?? [];
    if (!kids.length) {
      sec.leaves.push({ name: s.name, value: s.value, items: null, merged: false, selfSection: true });
    } else {
      const big = kids.filter((k) => k.value >= minOku);
      const small = kids.filter((k) => k.value < minOku);
      for (const k of big) sec.leaves.push({ name: k.name, value: k.value, items: null, merged: false });
      if (small.length === 1 && big.length) {
        // 1つだけならまとめずに、その名前の部屋にする（「その他（1費目）」にしない）
        sec.leaves.push({ name: small[0].name, value: small[0].value, items: null, merged: false, small: true });
      } else if (small.length) {
        const value = small.reduce((a, k) => a + k.value, 0);
        const items = small.map((k) => ({ name: k.name, value: k.value })).sort((a, b) => b.value - a.value);
        if (!big.length) {
          // 区分の全部が小さい（恩給関係費）：区分そのものを1部屋に
          sec.leaves.push({ name: s.name, value, items, merged: true, selfSection: true });
        } else {
          sec.leaves.push({ name: `その他（${small.length}費目）`, value, items, merged: true });
        }
      }
    }
    // データの丸めで区分の合計と内訳の合計が1億円ずれることがある。体積は内訳の合計で作る
    sec.leafSum = sec.leaves.reduce((a, l) => a + l.value, 0);
    sections.push(sec);
  });
  return sections;
}

// ---------------------------------------------------------------- 分割
const size = (b) => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
const aspect = (b) => { const s = size(b); return Math.max(...s) / Math.min(...s); };

function cut(box, axis, t) {
  const at = box.min[axis] + (box.max[axis] - box.min[axis]) * t;
  const a = { min: [...box.min], max: [...box.max] };
  const b = { min: [...box.min], max: [...box.max] };
  a.max[axis] = at; b.min[axis] = at;
  return [a, b];
}

/** 葉の箱の悪さ：縦横比に、いちばん短い辺が minEdge 未満のときの罰を掛ける（人が入れない薄い部屋を避ける）。 */
function leafBad(box, minEdge) {
  const s = size(box);
  const m = Math.min(...s);
  return (Math.max(...s) / m) * (m < minEdge ? (minEdge / m) ** 2 : 1);
}

function candidates(items) {
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const total = sorted.reduce((a, it) => a + it.value, 0);
  const parts = [];
  let acc = 0;
  for (let k = 1; k < sorted.length; k++) { acc += sorted[k - 1].value; parts.push([sorted.slice(0, k), sorted.slice(k), acc / total]); }
  if (sorted.length >= 4) {
    const A = [], B = []; let sa = 0, sb = 0;
    for (const it of sorted) { if (sa <= sb) { A.push(it); sa += it.value; } else { B.push(it); sb += it.value; } }
    parts.push([A, B, sa / total]);
  }
  return parts;
}

/** items を box に詰めたときの悪さの見積もり（depth 段先まで読む）。 */
function evalSplit(items, box, depth, minEdge) {
  if (items.length === 1) return leafBad(box, minEdge) ** (items[0].cube ? 3 : 1);
  if (depth <= 0) {
    // 読み切れない組：箱の形と、組の中のいちばん小さい葉が立方体になったときの一辺で見積もる
    const tot = items.reduce((a, it) => a + it.value, 0);
    const s = size(box);
    const vol = s[0] * s[1] * s[2];
    const minV = Math.min(...items.map((it) => it.value)) / tot * vol;
    const m = Math.min(Math.cbrt(minV), Math.min(...s));
    return Math.sqrt(aspect(box)) * (m < minEdge ? (minEdge / m) ** 2 : 1);
  }
  let best = Infinity;
  for (const [A, B, t] of candidates(items)) {
    for (let axis = 0; axis < 3; axis++) {
      const [ba, bb] = cut(box, axis, t);
      const sc = Math.max(evalSplit(A, ba, depth - 1, minEdge), evalSplit(B, bb, depth - 1, minEdge));
      if (sc < best) best = sc;
    }
  }
  return best;
}

/**
 * items（{value}）を box に、体積が value に比例するよう再帰的に2分割して詰める。
 * いちばん長い辺の方向で切る方法の改良：各段で「3方向 × 大きい順に並べた切れ目（と、ほぼ半分ずつの組）」の全候補を、
 * lookahead 段先まで読んで、できる葉の箱の悪さ（縦横比、薄すぎる部屋の罰）の最大が最小になるものを選ぶ。
 */
function split(items, box, out, opts) {
  if (items.length === 1) { out.push({ item: items[0], box }); return; }
  const s = size(box);
  let best = null;
  for (const [A, B, t] of candidates(items)) {
    for (let axis = 0; axis < 3; axis++) {
      const [ba, bb] = cut(box, axis, t);
      const d = opts.lookahead;
      const score = Math.max(evalSplit(A, ba, d, opts.minEdge), evalSplit(B, bb, d, opts.minEdge))
        + (s[axis] === Math.max(...s) ? 0 : 1e-6); // 同点なら長い辺で切る
      if (!best || score < best.score) best = { score, A, B, ba, bb };
    }
  }
  split(best.A, best.ba, out, opts);
  split(best.B, best.bb, out, opts);
}

/** 共有面：a と b が axis 方向で接しているとき、その長方形（他の2軸の重なり）。 */
function sharedFace(a, b, eps = 1e-6) {
  for (let axis = 0; axis < 3; axis++) {
    let sign = 0;
    if (Math.abs(a.max[axis] - b.min[axis]) < eps) sign = 1;       // b は a の + 側
    else if (Math.abs(b.max[axis] - a.min[axis]) < eps) sign = -1; // b は a の − 側
    if (!sign) continue;
    const o = [0, 1, 2].filter((k) => k !== axis);
    const lo = o.map((k) => Math.max(a.min[k], b.min[k]));
    const hi = o.map((k) => Math.min(a.max[k], b.max[k]));
    if (hi[0] - lo[0] > eps && hi[1] - lo[1] > eps) {
      return { axis, sign, plane: sign > 0 ? a.max[axis] : a.min[axis], other: o, lo, hi };
    }
  }
  return null;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** ハッチの縁の太さ（行き先の部屋の金額で太くなる）。500億円で約0.1m、1兆円で約0.42m、13.9兆円で約0.7m。 */
export function borderFor(oku) {
  return clamp(0.1 + 0.245 * Math.log10(Math.max(1, oku) / 500), 0.08, 0.75);
}
/** 穴の一辺：両側の部屋の小さいほうの金額で決める（1兆円で 1.2m）。 */
export function holeFor(oku, cfg = CONFIG) {
  return clamp(cfg.holeBase + 0.3 * Math.log10(Math.max(1, oku) / 10000), cfg.holeMin, cfg.holeMax);
}

/**
 * 1段目：cube の区分（予備費）を、全体の角に立方体に近い箱として切り出してから、残りを組に分けて詰める。
 * 切り方（4回）：x 方向に板（厚み t1）→ 板を z 方向に柱（幅 t2）→ 柱を y 方向に切って下の塊（高さ t3）
 *              → 塊を x（または z）方向に切って立方体。
 * ほかの区分を「残り R／板の残り S／柱の残り C／塊の残り D」に振り分ける全通りから（全体の1割を超える区分は R か S だけ）、
 * 立方体の縦横比が 1.12 未満のものに絞り、それぞれの組の詰め方の見積もり（1段先まで）がいちばんよいものを選ぶ。
 * 3回の切り方だけでは、区分の金額の組み合わせの都合で縦横比 1.5 より立方体に近づかなかった。
 */
function carveCube(items, whole, out, sopts) {
  const cube = items.find((it) => it.cube);
  const rest = items.filter((it) => !it.cube).sort((a, b) => b.value - a.value);
  const tot = items.reduce((a, it) => a + it.value, 0);
  const s0 = size(whole);
  const V = s0[0] * s0[1] * s0[2];
  const vol = (v) => (v / tot) * V;
  const n = rest.length;
  const vc = vol(cube.value);
  const opts = rest.map((it) => (it.value > tot * 0.1 ? [0, 1] : [0, 1, 2, 3]));
  const tried = [];
  const g = new Array(n).fill(0);
  const sums = [0, 0, 0, 0];
  const rec = (i) => {
    if (i === n) {
      const VS = vol(sums[1]), VC = vol(sums[2]), VD = vol(sums[3]);
      const t1 = (vc + VS + VC + VD) / (s0[1] * s0[2]);
      const t2 = (vc + VC + VD) / (t1 * s0[1]);
      const t3 = (vc + VD) / (t1 * t2);
      for (const ax of ['x', 'z']) {
        // ax = x：立方体は t4 × t3 × t2（t4 ≤ t1）。ax = z：t1 × t3 × t4（t4 ≤ t2）
        const t4 = ax === 'x' ? vc / (t2 * t3) : vc / (t1 * t3);
        const dims = ax === 'x' ? [t4, t3, t2] : [t1, t3, t4];
        if (!sums[3] && ax === 'z') continue; // D が空なら同じもの
        const asp = Math.max(...dims) / Math.min(...dims);
        if (asp < 1.12) tried.push({ g: [...g], t1, t2, t3, t4, ax, asp });
      }
      return;
    }
    for (const k of opts[i]) { g[i] = k; sums[k] += rest[i].value; rec(i + 1); sums[k] -= rest[i].value; }
  };
  rec(0);
  tried.sort((a, b) => a.asp - b.asp);
  let best = null;
  const { min, max } = whole;
  for (const tr of tried) {
    const groups = [[], [], [], []];
    tr.g.forEach((k, i) => groups[k].push(rest[i]));
    const R = { min: [min[0] + tr.t1, min[1], min[2]], max: [...max] };
    const S = { min: [...min], max: [min[0] + tr.t1, max[1], max[2] - tr.t2] };
    const C = { min: [min[0], min[1] + tr.t3, max[2] - tr.t2], max: [min[0] + tr.t1, max[1], max[2]] };
    let Q, D;
    if (tr.ax === 'x') {
      Q = { min: [min[0], min[1], max[2] - tr.t2], max: [min[0] + tr.t4, min[1] + tr.t3, max[2]] };
      D = { min: [min[0] + tr.t4, min[1], max[2] - tr.t2], max: [min[0] + tr.t1, min[1] + tr.t3, max[2]] };
    } else {
      Q = { min: [min[0], min[1], max[2] - tr.t4], max: [min[0] + tr.t1, min[1] + tr.t3, max[2]] };
      D = { min: [min[0], min[1], max[2] - tr.t2], max: [min[0] + tr.t1, min[1] + tr.t3, max[2] - tr.t4] };
    }
    const boxes = [R, S, C, D];
    let sc = tr.asp ** 2;
    // 組ごとに実際に（読みなしで）詰めてみて、いちばん悪い区分の箱を数える
    for (let k = 0; k < 4 && sc < (best?.sc ?? Infinity); k++) {
      if (!groups[k].length) continue;
      const tmp = [];
      split(groups[k], boxes[k], tmp, { ...sopts, lookahead: 0 });
      for (const t of tmp) sc = Math.max(sc, leafBad(t.box, sopts.minEdge * 1.5));
    }
    if (!best || sc < best.sc) best = { sc, groups, boxes, Q, asp: tr.asp };
  }
  if (!best) return false;
  out.push({ item: cube, box: best.Q });
  for (let k = 0; k < 4; k++) if (best.groups[k].length) split(best.groups[k], best.boxes[k], out, sopts);
  return true;
}

const topCache = new Map();
function placeAll(sections, whole, sopts, cfg) {
  const secPlaced = [];
  const top = sections.map((s) => ({ value: s.leafSum, sec: s, cube: s.name === cfg.cubeName }));
  // 1段目の結果は区分の金額だけで決まるので、まとめ直し（やり直し）のあいだは使い回す
  const key = top.map((t) => `${t.sec.id}:${t.value}`).join(',') + `|${sopts.minEdge}|${sopts.lookahead}`;
  let boxes = topCache.get(key);
  if (!boxes) {
    if (!(top.some((t) => t.cube) && top.length <= 14 && carveCube(top, whole, secPlaced, sopts))) split(top, whole, secPlaced, sopts);
    boxes = new Map(secPlaced.map((p) => [p.item.sec.id, p.box]));
    topCache.set(key, boxes);
  } else {
    for (const t of top) secPlaced.push({ item: t, box: boxes.get(t.sec.id) });
  }
  const rooms = [];
  for (const { item, box } of secPlaced) {
    const sec = item.sec;
    sec.box = box;
    const leafPlaced = [];
    split(sec.leaves.map((l) => ({ value: l.value, leaf: l, cube: l.name === cfg.cubeName })), box, leafPlaced, sopts);
    // 区分の中の部屋は、金額の大きい順に番号をつける
    leafPlaced.sort((a, b) => b.item.value - a.item.value);
    leafPlaced.forEach(({ item, box: b }, i) => {
      const l = item.leaf;
      const id = l.selfSection ? sec.name : `${sec.name}/${l.name}`;
      const s = size(b);
      const inner = { min: b.min.map((v) => v + cfg.wall / 2), max: b.max.map((v) => v - cfg.wall / 2) };
      rooms.push({
        id, index: rooms.length, name: l.name, value: l.value, items: l.items, merged: l.merged, absorbed: l.absorbed ?? null,
        sectionId: sec.id, sectionName: sec.name, sectionValue: sec.value, variant: i, selfSection: !!l.selfSection,
        box: b, inner, size: s, volume: s[0] * s[1] * s[2], aspect: aspect(b),
        center: [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2),
      });
    });
  }
  return rooms;
}

/**
 * @param data budget.json
 * @param opts { minOku?, wall?, ... CONFIG の上書き }
 */
export function buildRooms(data, opts = {}) {
  const cfg = { ...CONFIG, ...opts };
  const warnings = [];
  const sections = collectLeaves(data, cfg);
  const totalOku = sections.reduce((a, s) => a + s.leafSum, 0);
  // 全体の体積は、データの総額（印字の合計）に合わせる。内訳の合計は億円への丸めで数億円ずれる（1,223,087 と 1,223,092）ので、
  // 体積の係数をわずかに（0.1 → 0.1000004㎥/億円）変えて、部屋の体積は金額に正確に比例させたまま、全体を総額に一致させる
  const statedOku = Number.isFinite(data.total) && Math.abs(data.total - totalOku) < totalOku * 1e-4 ? data.total : totalOku;
  const totalVol = statedOku * cfg.m3PerOku;
  const m3PerOku = totalVol / totalOku;
  const E = Math.cbrt(totalVol);
  const whole = { min: [-E / 2, 0, -E / 2], max: [E / 2, E, E / 2] };

  const sopts = { lookahead: cfg.lookahead, minEdge: cfg.minEdge };
  let rooms;
  // 分割しても薄すぎる部屋（いちばん短い辺が minEdge の 0.75 倍未満）が残れば、同じ区分のいちばん小さい費目とまとめて、やり直す。
  // （大きな費目2つと小さな費目1つの区分では、小さな箱はどう切っても板になる。箱を3つに分けるやり方は、必ず1つを板にする）
  for (let pass = 0; pass < 20; pass++) {
    rooms = placeAll(sections, whole, sopts, cfg);
    const thin = rooms.filter((r) => Math.min(...r.size) < cfg.minEdge * 0.75)
      .map((r) => ({ r, sec: sections.find((x) => x.id === r.sectionId) }))
      .filter(({ sec }) => sec.leaves.length > 1)
      .sort((x, y) => x.r.value - y.r.value);
    if (!thin.length) break;
    const { r, sec } = thin[0];
    const leaf = sec.leaves.find((l) => l.name === r.name);
    const others = sec.leaves.filter((l) => l !== leaf).sort((x, y) => x.value - y.value);
    const mate = others[0];
    const items = [...(leaf.items ?? [{ name: leaf.name, value: leaf.value }]), ...(mate.items ?? [{ name: mate.name, value: mate.value }])]
      .sort((x, y) => y.value - x.value);
    const value = leaf.value + mate.value;
    const name = mate.value < cfg.minOku * 3 || mate.merged ? `その他（${items.length}費目）` : `${mate.name}ほか`;
    warnings.push(`薄すぎる部屋をまとめた: ${r.id}（最短辺 ${Math.min(...r.size).toFixed(2)}m）→ ${name}`);
    sec.leaves = [...others.filter((l) => l !== mate), { name, value, items, merged: true, absorbed: mate.value >= cfg.minOku * 3 ? mate.name : null }];
  }
  rooms.forEach((r, i) => { r.index = i; });

  // 隣どうしとハッチ
  const hatches = [];
  const links = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const a = rooms[i], b = rooms[j];
      const f = sharedFace(a.box, b.box);
      if (!f) continue;
      // 共有面の内側（両側の壁の内側の範囲 = 長方形を wall/2 縮めたもの）
      const lo = f.lo.map((v) => v + cfg.wall / 2), hi = f.hi.map((v) => v - cfg.wall / 2);
      const w = hi[0] - lo[0], h = hi[1] - lo[1];
      const link = { a: a.id, b: b.id, axis: AX[f.axis], area: (f.hi[0] - f.lo[0]) * (f.hi[1] - f.lo[1]), sideMin: Math.min(w, h), hatch: false };
      links.push(link);
      if (Math.min(w, h) < cfg.linkMinSide) continue;
      // 穴：小さいほうの部屋に合わせる。共有面に収まるよう縮める
      const room = Math.min(w, h) - 2 * cfg.margin;
      let hole = Math.min(holeFor(Math.min(a.value, b.value), cfg), room);
      if (hole < cfg.holeMin * 0.75) continue;
      // 位置：共有面の中央。ただし床・天井（y 軸）以外の壁では、穴の下端を共有面の下端から少し上（床から0.3m）に寄せ、
      // 背の高い共有面では人の目線の高さに近い位置へ（床に近いほど「出入り口」に見える）
      const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
      if (f.axis !== 1) {
        // other = [0,2] の並びの中で y を探す
        const yi = f.other.indexOf(1);
        // 共有面の y の範囲の中で、どちらの部屋の床からも近い位置
        const floorY = Math.max(a.inner.min[1], b.inner.min[1]);
        const want = floorY + 0.3 + hole / 2;
        c[yi] = clamp(Math.max(want, lo[yi] + cfg.margin + hole / 2), lo[yi] + cfg.margin + hole / 2, hi[yi] - cfg.margin - hole / 2);
      }
      const center = [0, 0, 0];
      center[f.axis] = f.plane;
      center[f.other[0]] = c[0];
      center[f.other[1]] = c[1];
      link.hatch = true;
      const hid = hatches.length;
      // 片側ずつの「ハッチ」（部屋 from から見たもの）。縁の太さは行き先で決まり、共有面に収まる範囲に抑える
      const make = (from, to, dirSign) => {
        const avail = [(Math.min(hi[0] - c[0], c[0] - lo[0])) * 2, (Math.min(hi[1] - c[1], c[1] - lo[1])) * 2];
        const maxBorder = Math.max(0.04, (Math.min(...avail) - hole) / 2 - 0.02);
        const border = Math.min(borderFor(to.value), maxBorder);
        const normal = [0, 0, 0]; normal[f.axis] = dirSign; // from の内側から見た、行き先への向き（壁の外向き）
        return {
          id: `${from.index}>${to.index}`, pair: hid, from: from.id, to: to.id, fromIndex: from.index, toIndex: to.index,
          axis: AX[f.axis], axisIndex: f.axis, other: f.other, normal,
          kind: f.axis === 1 ? (dirSign > 0 ? 'up' : 'down') : 'wall',
          center, hole, border, outer: hole + 2 * border,
          sameSection: from.sectionId === to.sectionId,
          planeFrom: f.plane - dirSign * cfg.wall / 2, // from の内側の壁面
          planeTo: f.plane + dirSign * cfg.wall / 2,   // to の内側の壁面
          faceLo: lo, faceHi: hi,
        };
      };
      hatches.push(make(a, b, f.sign), make(b, a, -f.sign));
    }
  }
  const byId = new Map(rooms.map((r) => [r.id, r]));
  for (const r of rooms) r.hatches = hatches.filter((h) => h.from === r.id);
  for (const r of rooms) if (!r.hatches.length) warnings.push(`ハッチのない部屋: ${r.id}`);

  return { cfg, totalOku, statedOku, m3PerOku, totalVol, edge: E, whole, sections, rooms, byId, hatches, links, warnings };
}

export function formatDims(room, digits = 1) {
  const [w, h, d] = room.size;
  const f = (v) => (v >= 10 ? v.toFixed(0) : v.toFixed(digits));
  return `幅${f(w)}m × 奥行${f(d)}m × 高さ${f(h)}m`;
}

/** 部屋の中での「立つ位置」（目の位置）。高さは床から部屋の高さの25%（1.5m 以上、中央まで）。
 *  高い部屋でも床と人影が視野に入り、見上げると天井が遠い。 */
export function eyeHeight(room) {
  const h = room.inner.max[1] - room.inner.min[1];
  return room.inner.min[1] + clamp(h * 0.25, Math.min(1.5, h / 2), h / 2);
}

/** 点が部屋の内側（margin 以上離れている）にあるか */
export function insideRoom(room, p, margin = 0.2) {
  return [0, 1, 2].every((k) => p[k] >= room.inner.min[k] + margin - 1e-6 && p[k] <= room.inner.max[k] - margin + 1e-6);
}
