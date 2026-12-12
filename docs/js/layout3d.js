// 体積で分割する3Dツリーマップと、部屋どうしのハッチ（three に依存しない純関数。Node でも動く）。
//
// 座標：y が上。全体の立方体は x,z が [-E/2, E/2]、y が [0, E]。単位は m。
// 縮尺：1兆円（10,000億円）＝ 一辺10mの立方体（1,000㎥）→ 1億円 = 0.1㎥。
//
// 公開するもの:
//   CONFIG                       既定の設定（下限・壁の厚み・ハッチの大きさ）
//   buildRooms(data, opts)       → { total, edge, sections, rooms, hatches, links, warnings, frame, metrics }
//   roomMetrics(L)               部屋の形の指標（縦横高さの比の最悪値・比が3を超える部屋の数・予備費の6面 など）
//   formatDims(room)             部屋の寸法の文字列
//
// 分割の考え方（notes/cube-layout.md）：
//   1段目  予備費（1兆円）を全体の内側に立方体として置き、その6つの面を6つの「塊」で囲む。
//          塊は、予備費を含む箱から片側ずつ6回切り落とした板・柱で、それぞれ区分の組を詰める。
//          切る順番（15通り）と、区分の組の振り分けを探し、区分の中の部屋の形まで見積もって選ぶ。
//   2段目  塊の中を区分の箱に、区分の箱の中を費目の部屋に、体積に比例して2つずつ切っていく。
//          切り方は「2つの組への分け方（費目が少なければ全通り）× 3方向」を2段先まで読み、
//          できる部屋の形の悪さの合計がいちばん小さいものを選ぶ。合計なので、1つのひどい部屋より
//          全体の形のそろいが効き、小さな費目は板ではなく角に寄せた箱として切り出される。

export const CONFIG = {
  m3PerOku: 0.1,          // 1億円あたりの体積（㎥）。1兆円 = 1,000㎥
  minOku: 500,            // これ未満の費目は区分ごとに「その他」の1部屋にまとめる（50㎥、一辺約3.7m）
  wall: 0.4,              // 壁の厚み（m）。部屋の内側は箱を wall/2 ずつ内へ縮めたもの
  holeBase: 1.2,          // ハッチの穴の一辺（m）。両側の部屋の小さいほうに合わせて少し変える
  holeMin: 0.8,
  holeMax: 1.7,
  linkMinSide: 1.2,       // 共有面（の内側）がこれ未満の辺しかない組は、ハッチを置かない（1.2m角が入る広さ）
  margin: 0.12,           // ハッチの縁と共有面の端のすきま
  lookahead: 2,           // 分割の候補を何段先まで読むか
  allPartsMax: 8,         // 費目がこれ以下なら、2つの組への分け方を全通り試す（実際に切るとき）
  allPartsEval: 5,        // 先読みの中では、これ以下のときだけ全通り
  deepMax: 7,             // 部屋がこれ以下の区分は、1段深く読む（小さな費目を角に寄せた箱にするには、3回先の切り方まで見る必要がある）
  cubeName: '予備費',     // この部屋を全体の内側に立方体として置く（最初の部屋。「一辺10m」と言えるように）
  cubeTol: 1.15,          // 予備費の縦横高さの比の上限
  frameMinSlab: 3.0,      // 予備費を囲む塊のいちばん薄いところ（m）
  frameKeep: 2,           // 切る順番ごとに、見積もりの上位いくつを残すか
  frameTotal: 4,          // そのうち見積もりの上位いくつを、実際に（部屋まで）詰めて比べるか
  frameBudget: 1e4,       // 目印が使えないときの、予備費のまわりの探索の上限（調べる組み合わせの数）
  minEdge: 2.4,           // 部屋のいちばん短い辺の目安（これ未満は罰）
  mergeEdge: 1.6,         // いちばん短い辺がこれ未満の部屋は、部屋にしない（同じ区分の部屋に入れる。下限を下げたときだけ起きる）
};

const AX = ['x', 'y', 'z'];

/**
 * 1段目（予備費のまわりの6つの塊）の切り方の目印。tools/cube/search_layout.mjs で時間をかけて探した結果。
 * 区分の名前と金額（key）が今のデータと同じときだけ使い、違えば buildRooms がその場で（短く）探す。
 * steps：全体の箱から順に切り落とす塊。axis 0=x 1=y 2=z、side −1 は小さい側、+1 は大きい側。厚みは体積から決まる。
 * （向きは、このあと予備費が外から見つけやすいように回す）
 */
export const FRAME_HINT = {"key":"社会保障関係費:390559|文教及び科学振興費:60406|国債費:312757|恩給関係費:493|地方交付税交付金等:208778|防衛関係費:89843|公共事業関係費:61076|経済協力費:5108|中小企業対策費:1699|エネルギー対策費:8001|食料安定供給関係費:12728|その他の事項経費:61639|予備費:10000","seq":[0,1,0,2,1,2],"steps":[{"axis":0,"side":-1,"sections":["社会保障関係費","国債費"]},{"axis":1,"side":-1,"sections":["地方交付税交付金等"]},{"axis":0,"side":1,"sections":["防衛関係費","その他の事項経費","経済協力費","中小企業対策費","恩給関係費"]},{"axis":2,"side":-1,"sections":["公共事業関係費"]},{"axis":1,"side":1,"sections":["文教及び科学振興費"]},{"axis":2,"side":1,"sections":["食料安定供給関係費","エネルギー対策費"]}]};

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
    sec.leafSum = sec.leaves.reduce((a, l) => a + l.value, 0);
    sections.push(sec);
  });
  return sections;
}

/**
 * 下限未満の費目が1つだけ（small）で、区分の部屋が3つ以下のとき、その費目を同じ区分の下限以上の費目のうち
 * いちばん小さいものと1部屋にする（「防衛装備庁ほか」）。部屋が3つ以下の区分では、箱を切る回数が2回以下なので、
 * いちばん小さい部屋は必ず区分の箱の辺を1本以上そのまま持ち、30㎥ほどの費目は太さ1m の柱か板にしかならない。
 * 下限以上の費目は、ここでも、あとでも、ほかの費目にまとめない。
 */
function absorbTinySingles(sections, cfg, warnings) {
  for (const sec of sections) {
    if (sec.leaves.length > 3) continue;
    const tiny = sec.leaves.find((l) => l.small);
    if (!tiny) continue;
    const mates = sec.leaves.filter((l) => l !== tiny && !l.merged && l.value >= cfg.minOku).sort((a, b) => a.value - b.value);
    if (!mates.length) continue;
    const mate = mates[0];
    const merged = {
      name: `${mate.name}ほか`, value: mate.value + tiny.value, merged: true, absorbed: mate.name,
      items: [{ name: mate.name, value: mate.value }, { name: tiny.name, value: tiny.value }],
    };
    sec.leaves = sec.leaves.filter((l) => l !== tiny && l !== mate).concat(merged);
    warnings.push(`下限未満の費目を、同じ区分の費目の部屋に入れた: ${sec.name}/${tiny.name}（${tiny.value}億円）→ ${merged.name}`);
  }
}

// ---------------------------------------------------------------- 形の悪さ
const size = (b) => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
const aspectOf = (s) => Math.max(s[0], s[1], s[2]) / Math.min(s[0], s[1], s[2]);

/** 部屋の悪さ：縦横高さの比に、いちばん短い辺が minEdge 未満のときの罰を掛ける。 */
function badOf(s, minEdge) {
  const m = Math.min(s[0], s[1], s[2]);
  return (Math.max(s[0], s[1], s[2]) / m) * (m < minEdge ? (minEdge / m) ** 2 : 1);
}
/** 悪さを点数に：立方体で0。比が3を超えると急に重くなる。合計で比べる（1つのひどい部屋が、ほかの部屋の形をどうでもよくしない）。 */
const cost = (b) => (b - 1) ** 2 + 6 * Math.max(0, b - 3) ** 2;

// ---------------------------------------------------------------- 2つずつの分割
/** 2つの組への分け方の候補。items は大きい順。返すのは [A, B, Aの割合]。 */
function partitions(items, maxAll) {
  const n = items.length;
  const total = items.reduce((a, it) => a + it.value, 0);
  const out = [];
  if (n <= maxAll) {
    // 全通り（いちばん大きい費目を A に入れて、左右の入れ替えを除く）
    for (let mask = 1; mask < (1 << n) - 1; mask += 2) {
      const A = [], B = []; let sa = 0;
      for (let i = 0; i < n; i++) { if (mask >> i & 1) { A.push(items[i]); sa += items[i].value; } else B.push(items[i]); }
      out.push([A, B, sa / total]);
    }
    return out;
  }
  const seen = new Set();
  const push = (A) => {
    const key = A.map((it) => items.indexOf(it)).sort((a, b) => a - b).join(',');
    if (seen.has(key) || !A.length || A.length === n) return;
    seen.add(key);
    const set = new Set(A);
    const B = items.filter((it) => !set.has(it));
    out.push([A, B, A.reduce((a, it) => a + it.value, 0) / total]);
  };
  let acc = [];
  for (let k = 1; k < n; k++) { acc = items.slice(0, k); push(acc); }                 // 大きい順の切れ目
  for (let k = 0; k < n; k++) push([items[k]]);                                       // 1つだけを切り出す
  for (let r = 0.1; r < 0.91; r += 0.05) {                                            // おおよその割合ごとに、大きい順に詰める
    const A = []; let s = 0;
    for (const it of items) if (s + it.value <= r * total * 1.0001) { A.push(it); s += it.value; }
    push(A);
  }
  return out;
}

function cutDims(d, axis, t) {
  const a = [...d], b = [...d];
  a[axis] = d[axis] * t; b[axis] = d[axis] * (1 - t);
  return [a, b];
}
function cutBox(box, axis, t) {
  const at = box.min[axis] + (box.max[axis] - box.min[axis]) * t;
  const a = { min: [...box.min], max: [...box.max] };
  const b = { min: [...box.min], max: [...box.max] };
  a.max[axis] = at; b.min[axis] = at;
  return [a, b];
}

/** 区分を1つの箱に詰めたときの点数（区分の中の部屋の形の見積もり）。形（寸法）ごとに覚えておく。 */
function secCost(ctx, sec, d) {
  const key = `${sec.id}|${dimsKey(d)}`;
  let v = ctx.secMemo.get(key);
  if (v === undefined) {
    v = evalItems(ctx, sec.leafItems, [...d], ctx.secDepth);
    ctx.secMemo.set(key, v);
  }
  return v;
}

function itemCost(ctx, it, d) {
  if (it.sec) return secCost(ctx, it.sec, d);
  return cost(badOf(d, ctx.cfg.minEdge));
}

/** 読み切れない組の見積もり：各費目が、箱の形をそのまま縮めた箱（ただし長い辺から切っていけば縦横比は√程度に落ちる）になるとして。 */
function roughCost(ctx, items, d) {
  const vol = d[0] * d[1] * d[2];
  const tot = items.reduce((a, it) => a + it.value, 0);
  const asp = Math.max(1.15, Math.sqrt(aspectOf(d)));
  const mn = Math.min(...d);
  let c = 0;
  for (const it of items) {
    const v = (it.value / tot) * vol;
    const e = Math.min(Math.cbrt(v), mn);
    // いちばん短い辺の見積もり：立方体の一辺と箱の短い辺の小さいほう
    const b = asp * (e < ctx.cfg.minEdge ? (ctx.cfg.minEdge / e) ** 2 : 1);
    c += it.sec ? Math.max(cost(b) * it.sec.leafItems.length, ctx.secFloor.get(it.sec.id) ?? 0) : cost(b);
  }
  return c;
}

/** 費目の組の名札（同じ配列には一度だけ作る） */
const idsKey = (items) => (items._k ??= items.map((it) => it.uid).join(','));
/** 寸法の名札：並べ替えた3辺の対数を 1/60 刻みに丸めたもの（約1.7%。先読みの点数はこの刻みで使い回す） */
function dimsKey(d) {
  const a = Math.round(Math.log(d[0]) * 60), b = Math.round(Math.log(d[1]) * 60), c = Math.round(Math.log(d[2]) * 60);
  const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
  return `${lo},${a + b + c - lo - hi},${hi}`;
}

/** items を寸法 d の箱に詰めたときの点数（depth 段先まで読む。2つ以下は最後まで）。 */
function evalItems(ctx, items, d, depth) {
  ctx.evals++;
  if (items.length === 1) return itemCost(ctx, items[0], d);
  if (depth <= 0 && items.length > 2) return roughCost(ctx, items, d);
  const ik = idsKey(items);
  let key = null;
  if (items.length > 2) {
    key = `${ik}|${dimsKey(d)}|${depth}`;
    const m = ctx.evalMemo.get(key);
    if (m !== undefined) return m;
  }
  let best = Infinity;
  let parts = ctx.partMemo.get(ik);
  if (!parts) { parts = partitions(items, ctx.cfg.allPartsEval); ctx.partMemo.set(ik, parts); }
  const da = [0, 0, 0], db = [0, 0, 0];
  for (const [A, B, t] of parts) {
    for (let axis = 0; axis < 3; axis++) {
      da[0] = db[0] = d[0]; da[1] = db[1] = d[1]; da[2] = db[2] = d[2];
      da[axis] = d[axis] * t; db[axis] = d[axis] * (1 - t);
      const ca = evalItems(ctx, A, da, depth - 1);
      if (ca >= best) continue;
      const sc = ca + evalItems(ctx, B, db, depth - 1);
      if (sc < best) best = sc;
    }
  }
  if (key) ctx.evalMemo.set(key, best);
  return best;
}

/** items を box に、体積が value に比例するよう2つずつ切って詰める。out に { item, box } を足す。 */
function pack(ctx, items, box, out, lookahead = ctx.cfg.lookahead) {
  if (items.length === 1) { out.push({ item: items[0], box }); return; }
  const d = size(box);
  const longest = d.indexOf(Math.max(...d));
  let best = null;
  for (const [A, B, t] of partitions(items, ctx.cfg.allPartsMax)) {
    for (let axis = 0; axis < 3; axis++) {
      const [da, db] = cutDims(d, axis, t);
      const sc = evalItems(ctx, A, da, lookahead) + evalItems(ctx, B, db, lookahead) + (axis === longest ? 0 : 1e-9);
      if (!best || sc < best.sc) best = { sc, A, B, axis, t };
    }
  }
  const [ba, bb] = cutBox(box, best.axis, best.t);
  pack(ctx, best.A, ba, out, lookahead);
  pack(ctx, best.B, bb, out, lookahead);
}

// ---------------------------------------------------------------- 1段目：予備費を内側に置き、6つの塊で囲む
/**
 * 各区分の点数の下限の見積もり（どんな形の箱に入れても、これより良くはならない）：いくつかの形で測った最小。
 * 探索の枝刈りと、読み切れない組の見積もり（roughCost）に使う。
 */
function sectionFloors(ctx, top, whole) {
  const tot = top.reduce((a, t) => a + t.value, 0);
  const W = size(whole);
  const V = W[0] * W[1] * W[2];
  for (const t of top) {
    const v = (t.value / tot) * V;
    let m = Infinity;
    for (const r1 of [1, 1.5, 2, 3, 4]) for (const r2 of [1, 1.5, 2, 3, 5, 8]) {
      if (r2 < r1) continue;
      const a = Math.cbrt(v / (r1 * r2));
      if (a * r2 > Math.max(...W) + 1e-9) continue;
      m = Math.min(m, itemCost(ctx, t, [a, a * r1, a * r2]));
    }
    ctx.secFloor.set(t.sec.id, m === Infinity ? 0 : m);
  }
}

/** 切る順番：3つの軸を2回ずつ（1回目は − 側、2回目は + 側を切り落とす）。軸の入れ替えで同じになるものを除いた15通り。 */
function frameSequences() {
  const out = [], seen = new Set();
  const rec = (rest, acc) => {
    if (!rest.length) {
      const m = {}; let n = 0;
      const c = acc.map((x) => (m[x] ??= n++));
      const k = c.join('');
      if (!seen.has(k)) { seen.add(k); out.push(c); }
      return;
    }
    for (let i = 0; i < rest.length; i++) if (i === 0 || rest[i] !== rest[i - 1]) rec([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, rest[i]]);
  };
  rec([0, 0, 1, 1, 2, 2], []);
  return out;
}

/**
 * 予備費（cube）を全体の内側に置く切り方を探す。
 * 全体の箱から、片側ずつ6回、板（または柱）を切り落として、最後に残る箱を予備費にする。切り落とした6つの塊には、
 * それぞれ区分の組を詰める。切る順番15通り × 塊への区分の振り分けを、深さ優先で、見積もりの合計の下限で枝を刈りながら調べる。
 * 返すのは見積もりのよい順の候補（切る順番ごとに cfg.frameKeep 個、全部で cfg.frameTotal 個まで。それぞれ 塊の箱と区分の組、予備費の箱）。
 */
function searchFrames(ctx, top, whole) {
  const cfg = ctx.cfg;
  const cube = top.find((t) => t.cube);
  const rest = top.filter((t) => !t.cube).sort((a, b) => b.value - a.value);
  const n = rest.length;
  if (n < 6 || n > 20) return [];
  const tot = top.reduce((a, t) => a + t.value, 0);
  const W = size(whole);
  const V = W[0] * W[1] * W[2];
  const vols = rest.map((t) => (t.value / tot) * V);
  const vq = (cube.value / tot) * V;
  const q = Math.cbrt(vq);
  const qlo = q / Math.sqrt(cfg.cubeTol), qhi = q * Math.sqrt(cfg.cubeTol);
  const tmin = cfg.frameMinSlab;
  const floorOf = rest.map((t) => ctx.secFloor.get(t.sec.id) ?? 0);
  const full = (1 << n) - 1;
  const sumOf = new Float64Array(1 << n);
  const floorSum = new Float64Array(1 << n);
  for (let m = 1; m <= full; m++) {
    const low = m & -m, i = 31 - Math.clz32(low);
    sumOf[m] = sumOf[m ^ low] + vols[i];
    floorSum[m] = floorSum[m ^ low] + floorOf[i];
  }
  const groupMemo = new Map();
  const groupCost = (mask, d) => {
    const s = [...d].sort((a, b) => a - b);
    const key = `${mask}|${s.map((v) => Math.round(Math.log(v) * 40)).join(',')}`;
    let v = groupMemo.get(key);
    if (v === undefined) {
      const items = rest.filter((_, i) => mask >> i & 1);
      v = Math.max(evalItems(ctx, items, s, cfg.frameDepth ?? 1), floorSum[mask]);
      groupMemo.set(key, v);
    }
    return v;
  };
  let keep = [];
  const all = [];
  const worst = () => (keep.length < cfg.frameKeep ? Infinity : keep[keep.length - 1].score);
  let nodes = 0;
  const seqs = frameSequences();
  for (const [si, seq] of seqs.entries()) {
    const seqBudget = (cfg.frameBudget * (si + 1)) / seqs.length; // 順番ごとに同じだけ調べる
    const remainOnAxis = (i, k) => { let c = 0; for (let j = i + 1; j < 6; j++) if (seq[j] === k) c++; return c; };
    const firstOnAxis = (i) => seq.indexOf(seq[i]) === i;
    const steps = [];
    const dfs = (i, dims, rem, partial) => {
      if (nodes > seqBudget) return;
      nodes++;
      const k = seq[i];
      const A = (dims[0] * dims[1] * dims[2]) / dims[k];
      const later = remainOnAxis(i, k);
      let lo, hi;
      if (later) { lo = tmin * A; hi = (dims[k] - qlo - tmin) * A; }
      else { lo = Math.max(tmin * A, (dims[k] - qhi) * A); hi = (dims[k] - qlo) * A; }
      const opts = [];
      if (i === 5) {
        if (sumOf[rem] >= lo && sumOf[rem] <= hi) opts.push(rem);
      } else {
        // rem の部分集合で、体積が [lo, hi] に入るもの（残りが空にならない）
        for (let sub = (rem - 1) & rem; sub; sub = (sub - 1) & rem) {
          const s = sumOf[sub];
          if (s >= lo && s <= hi) opts.push(sub);
        }
      }
      const scored = [];
      for (const sub of opts) {
        const t = sumOf[sub] / A;
        const sd = [...dims]; sd[k] = t;
        const nd = [...dims]; nd[k] -= t;
        if (i === 5 && aspectOf(nd) > cfg.cubeTol) continue;
        const remain = rem & ~sub;
        const lb = partial + floorSum[remain] + floorSum[sub];
        if (lb >= worst()) continue;
        const gc = groupCost(sub, sd);
        const p = partial + gc;
        if (p + floorSum[remain] >= worst()) continue;
        scored.push({ sub, sd, nd, p });
      }
      scored.sort((a, b) => a.p - b.p);
      for (const o of scored) {
        if (o.p + floorSum[rem & ~o.sub] >= worst()) continue;
        steps[i] = { mask: o.sub, axis: k, side: firstOnAxis(i) ? -1 : 1, thick: o.sd[k] };
        if (i === 5) {
          const qa = aspectOf(o.nd);
          const score = o.p + 40 * (qa - 1) ** 2;
          keep.push({ score, seq: [...seq], steps: steps.map((s) => ({ ...s })) });
          keep.sort((a, b) => a.score - b.score);
          if (keep.length > cfg.frameKeep) keep.pop();
        } else dfs(i + 1, o.nd, rem & ~o.sub, o.p);
      }
    };
    dfs(0, [...W], full, 0);
    // 順番ごとに上位 frameKeep 個を残す（候補が1つの順番にかたよらないように）
    all.push(...keep);
    keep = [];
  }
  ctx.frameNodes = nodes;
  all.sort((a, b) => a.score - b.score);
  // 候補を箱に直す
  return all.slice(0, cfg.frameTotal ?? all.length).map((f) => {
    let box = { min: [...whole.min], max: [...whole.max] };
    const groups = [];
    for (const st of f.steps) {
      const g = { min: [...box.min], max: [...box.max] };
      if (st.side < 0) { g.max[st.axis] = box.min[st.axis] + st.thick; box.min[st.axis] = g.max[st.axis]; }
      else { g.min[st.axis] = box.max[st.axis] - st.thick; box.max[st.axis] = g.min[st.axis]; }
      groups.push({ items: rest.filter((_, i) => st.mask >> i & 1), box: g, axis: st.axis, side: st.side });
    }
    return { estimate: f.score, seq: f.seq, groups, cubeBox: box, cube };
  });
}

// ---------------------------------------------------------------- 向きを変える（全体の立方体の48通りの対称）
function transformBox(b, perm, flip, whole) {
  // 新しい軸 k は、もとの軸 perm[k]。flip[k] なら全体の中で反転
  const min = [0, 0, 0], max = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const o = perm[k];
    let lo = b.min[o] - whole.min[o], hi = b.max[o] - whole.min[o];
    if (flip[k]) { const E = whole.max[o] - whole.min[o]; [lo, hi] = [E - hi, E - lo]; }
    min[k] = whole.min[k] + lo; max[k] = whole.min[k] + hi;
  }
  return { min, max };
}
const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

/**
 * 予備費が外から見つけやすい向きを選ぶ：外の全体像の最初のカメラ（+z 側の斜め上）に近い面のすぐ内側、高さは中ほどより少し上。
 * 予備費の6面のうち、外壁までがいちばん近い面を +z に向け、残りで高さを決める。
 */
function chooseOrientation(cubeBox, whole) {
  let best = null;
  for (const perm of PERMS) for (let f = 0; f < 8; f++) {
    const flip = [f & 1, f >> 1 & 1, f >> 2 & 1].map(Boolean);
    const b = transformBox(cubeBox, perm, flip, whole);
    const E = whole.max[1] - whole.min[1];
    const front = whole.max[2] - b.max[2];                     // +z の外壁までの距離
    const yc = (b.min[1] + b.max[1]) / 2 - whole.min[1];
    const side = Math.abs((b.min[0] + b.max[0]) / 2);           // 左右の中ほど
    const sc = front + 0.4 * Math.abs(yc - E * 0.55) + 0.1 * side;
    if (!best || sc < best.sc - 1e-9) best = { sc, perm, flip };
  }
  return best;
}

// ---------------------------------------------------------------- 組み立て
function layoutWith(ctx, sections, frame, whole) {
  const cfg = ctx.cfg;
  const secPlaced = [];
  if (frame) {
    secPlaced.push({ item: frame.cube, box: frame.cubeBox });
    for (const g of frame.groups) pack(ctx, g.items, g.box, secPlaced);
  } else {
    const top = sections.map((s) => s.topItem);
    pack(ctx, top, whole, secPlaced);
  }
  const rooms = [];
  for (const { item, box } of secPlaced) {
    const sec = item.sec;
    sec.box = box;
    const leafPlaced = [];
    pack(ctx, sec.leafItems, box, leafPlaced, sec.leafItems.length <= cfg.deepMax ? cfg.lookahead + 1 : cfg.lookahead);
    leafPlaced.sort((a, b) => b.item.value - a.item.value);
    leafPlaced.forEach(({ item: li, box: b }, i) => {
      const l = li.leaf;
      rooms.push({ l, sec, b, variant: i });
    });
  }
  return rooms;
}

function finishRooms(raw, cfg) {
  return raw.map(({ l, sec, b, variant }, index) => {
    const id = l.selfSection ? sec.name : `${sec.name}/${l.name}`;
    const s = size(b);
    const inner = { min: b.min.map((v) => v + cfg.wall / 2), max: b.max.map((v) => v - cfg.wall / 2) };
    return {
      id, index, name: l.name, value: l.value, items: l.items, merged: l.merged, absorbed: l.absorbed ?? null,
      sectionId: sec.id, sectionName: sec.name, sectionValue: sec.value, variant, selfSection: !!l.selfSection,
      box: b, inner, size: s, volume: s[0] * s[1] * s[2], aspect: aspectOf(s),
      center: [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2),
    };
  });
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

function buildHatches(rooms, cfg) {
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
      // 位置：共有面の中央。ただし床・天井（y 軸）以外の壁では、穴の下端を共有面の下端から少し上（床から0.3m）に寄せる
      const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
      if (f.axis !== 1) {
        const yi = f.other.indexOf(1);
        const floorY = Math.max(a.inner.min[1], b.inner.min[1]);
        const want = floorY + 0.3 + hole / 2;
        c[yi] = clamp(Math.max(want, lo[yi] + cfg.margin + hole / 2), lo[yi] + cfg.margin + hole / 2, hi[yi] - cfg.margin - hole / 2);
      }
      const center = [0, 0, 0];
      center[f.axis] = f.plane;
      center[f.other[0]] = c[0];
      center[f.other[1]] = c[1];
      link.hatch = true;
      const hid = hatches.length / 2;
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
  for (const r of rooms) r.hatches = hatches.filter((h) => h.from === r.id);
  return { hatches, links };
}

/** 部屋の形の指標。 */
export function roomMetrics(L) {
  const rooms = L.rooms;
  const asp = rooms.map((r) => r.aspect).sort((a, b) => a - b);
  const worst = rooms.reduce((a, r) => (r.aspect > a.aspect ? r : a), rooms[0]);
  const cube = rooms.find((r) => r.name === L.cfg.cubeName);
  let cubeFaces = null;
  if (cube) {
    const faces = new Set(cube.hatches.map((h) => `${h.axisIndex}${h.normal[h.axisIndex] > 0 ? '+' : '-'}`));
    const ext = [0, 1, 2].flatMap((k) => [cube.box.min[k] <= L.whole.min[k] + 1e-6 ? `${k}-` : null, cube.box.max[k] >= L.whole.max[k] - 1e-6 ? `${k}+` : null]).filter(Boolean);
    cubeFaces = { withHatch: faces.size, exterior: ext.length, hatches: cube.hatches.length, size: cube.size, aspect: cube.aspect,
      toSurface: Math.min(...[0, 1, 2].flatMap((k) => [cube.box.min[k] - L.whole.min[k], L.whole.max[k] - cube.box.max[k]])) };
  }
  // 下限以上で、自分の名前の部屋（または「〜ほか」の主）を持たない費目
  const missing = [];
  for (const s of L.data.children) {
    for (const k of s.children ?? []) {
      if (k.value < L.cfg.minOku) continue;
      if (!rooms.some((r) => r.sectionName === s.name && (r.name === k.name || r.absorbed === k.name))) missing.push(`${s.name}/${k.name}`);
    }
  }
  return {
    rooms: rooms.length,
    worstAspect: worst.aspect, worstRoom: worst.id, worstSize: worst.size,
    over3: rooms.filter((r) => r.aspect > 3).length,
    over2: rooms.filter((r) => r.aspect > 2).length,
    medianAspect: asp[Math.floor(asp.length / 2)],
    minEdge: Math.min(...rooms.map((r) => Math.min(...r.size))),
    score: rooms.reduce((a, r) => a + cost(badOf(r.size, L.cfg.minEdge)), 0),
    missing, cube: cubeFaces,
  };
}

/** 区分の金額の並び（1段目の切り方の目印が、今のデータに合うかを見る） */
function sectionKey(sections) {
  return sections.map((s) => `${s.name}:${s.leafSum}`).join('|');
}

/** データを読み、区分と費目の一覧・全体の箱・探索の作業場をつくる。 */
export function prepare(data, opts = {}) {
  const cfg = { ...CONFIG, ...opts };
  const warnings = [];
  const sections = collectLeaves(data, cfg);
  absorbTinySingles(sections, cfg, warnings);
  const totalOku = sections.reduce((a, s) => a + s.leafSum, 0);
  // 全体の体積は、データの総額（印字の合計）に合わせる。内訳の合計は億円への丸めで数億円ずれる（1,223,087 と 1,223,092）ので、
  // 体積の係数をわずかに（0.1 → 0.1000004㎥/億円）変えて、部屋の体積は金額に正確に比例させたまま、全体を総額に一致させる
  const statedOku = Number.isFinite(data.total) && Math.abs(data.total - totalOku) < totalOku * 1e-4 ? data.total : totalOku;
  const totalVol = statedOku * cfg.m3PerOku;
  const m3PerOku = totalVol / totalOku;
  const E = Math.cbrt(totalVol);
  const whole = { min: [-E / 2, 0, -E / 2], max: [E / 2, E, E / 2] };
  let uid = 0;
  for (const s of sections) {
    s.leafItems = s.leaves.map((l) => ({ value: l.value, leaf: l, uid: uid++ })).sort((a, b) => b.value - a.value);
    s.topItem = { value: s.leafSum, sec: s, cube: s.name === cfg.cubeName, uid: `t${uid++}` };
  }
  const ctx = { cfg, secMemo: new Map(), evalMemo: new Map(), partMemo: new Map(), secFloor: new Map(), secDepth: 1, evals: 0, frameNodes: 0 };
  const top = sections.map((s) => s.topItem);
  sectionFloors(ctx, top, whole);
  return { cfg, data, warnings, sections, top, totalOku, statedOku, totalVol, m3PerOku, E, whole, ctx, key: sectionKey(sections) };
}

/** 目印（FRAME_HINT）から1段目の切り方を作り直す。区分の組と切る順番だけを持ち、厚みは体積から計算する。 */
export function frameFromHint(P, hint) {
  if (!hint || hint.key !== P.key) return null;
  const { whole, top, cfg } = P;
  const cube = top.find((t) => t.cube);
  if (!cube) return null;
  const byName = new Map(top.map((t) => [t.sec.name, t]));
  const tot = top.reduce((a, t) => a + t.value, 0);
  const W = size(whole), V = W[0] * W[1] * W[2];
  const box = { min: [...whole.min], max: [...whole.max] };
  const groups = [];
  for (const st of hint.steps) {
    const items = st.sections.map((n) => byName.get(n));
    if (items.some((t) => !t)) return null;
    const d = size(box);
    const thick = (items.reduce((a, t) => a + t.value, 0) / tot) * V / ((d[0] * d[1] * d[2]) / d[st.axis]);
    const g = { min: [...box.min], max: [...box.max] };
    if (st.side < 0) { g.max[st.axis] = box.min[st.axis] + thick; box.min[st.axis] = g.max[st.axis]; }
    else { g.min[st.axis] = box.max[st.axis] - thick; box.max[st.axis] = g.min[st.axis]; }
    groups.push({ items: items.sort((a, b) => b.value - a.value), box: g, axis: st.axis, side: st.side });
  }
  if (aspectOf(size(box)) > cfg.cubeTol + 1e-9) return null;
  return { seq: hint.seq, groups, cubeBox: box, cube, fromHint: true };
}

/** 1段目の候補を実際に（区分の箱・部屋まで）詰めて、部屋の形の点数がいちばんよいものを選ぶ。 */
export function pickFrame(P, frames) {
  let chosen = null;
  for (const fr of frames) {
    const raw = layoutWith(P.ctx, P.sections, fr, P.whole);
    const sc = raw.reduce((a, r) => a + cost(badOf(size(r.b), P.cfg.minEdge)), 0);
    fr.actual = sc;
    if (!chosen || sc < chosen.actual) chosen = fr;
  }
  return chosen;
}

/** 1段目の切り方 frame（null なら予備費を特別扱いしない分割）で、部屋・ハッチまで組み立てる。 */
export function finishLayout(P, frame) {
  const { cfg, sections, whole, warnings } = P;
  if (frame) {
    // 予備費が外から見つけやすい向きに回す（形の点数は変わらない）
    const o = chooseOrientation(frame.cubeBox, whole);
    frame = {
      ...frame,
      cubeBox: transformBox(frame.cubeBox, o.perm, o.flip, whole),
      groups: frame.groups.map((g) => ({ ...g, box: transformBox(g.box, o.perm, o.flip, whole) })),
      orientation: o,
    };
  } else if (P.top.some((t) => t.cube)) {
    warnings.push('予備費を内側に置く切り方が見つからなかった（ふつうの分割にした）');
  }
  let raw;
  // 部屋にできない薄さ（いちばん短い辺が mergeEdge 未満。ハッチの穴と壁が入らない）の部屋が残れば、同じ区分のいちばん小さい
  // 費目の部屋に入れて、区分の中だけ詰め直す。今のデータ（下限500億円）では起きない。下限を ?min=200 などに下げたとき用。
  for (let pass = 0; ; pass++) {
    raw = layoutWith(P.ctx, sections, frame, whole);
    const thin = raw.filter((r) => Math.min(...size(r.b)) < cfg.mergeEdge && r.sec.leaves.length > 1)
      .sort((a, b) => a.l.value - b.l.value);
    if (!thin.length || pass >= 10) break;
    const { l, sec } = thin[0];
    const mate = sec.leaves.filter((x) => x !== l).sort((a, b) => a.value - b.value)[0];
    const items = [...(mate.items ?? [{ name: mate.name, value: mate.value }]), ...(l.items ?? [{ name: l.name, value: l.value }])].sort((a, b) => b.value - a.value);
    const primary = !mate.merged && mate.value >= cfg.minOku ? mate.name : (!l.merged && l.value >= cfg.minOku ? l.name : null);
    const merged = { name: primary ? `${primary}ほか` : `その他（${items.length}費目）`, value: mate.value + l.value, items, merged: true, absorbed: primary };
    warnings.push(`部屋にできない薄さ（最短辺 ${Math.min(...size(thin[0].b)).toFixed(2)}m）の費目を、同じ区分の部屋に入れた: ${sec.name}/${l.name} → ${merged.name}`);
    sec.leaves = sec.leaves.filter((x) => x !== l && x !== mate).concat(merged);
    sec.leafItems = sec.leaves.map((x, i) => ({ value: x.value, leaf: x, uid: `${sec.id}m${pass}.${i}` })).sort((a, b) => b.value - a.value);
  }
  const rooms = finishRooms(raw, cfg);

  for (const r of rooms) {
    const m = Math.min(...r.size);
    if (m < cfg.minEdge) warnings.push(`薄い部屋: ${r.id}（最短辺 ${m.toFixed(2)}m、比 ${r.aspect.toFixed(1)}）`);
  }
  const { hatches, links } = buildHatches(rooms, cfg);
  const byId = new Map(rooms.map((r) => [r.id, r]));
  for (const r of rooms) if (!r.hatches.length) warnings.push(`ハッチのない部屋: ${r.id}`);

  return {
    cfg, data: P.data, totalOku: P.totalOku, statedOku: P.statedOku, m3PerOku: P.m3PerOku, totalVol: P.totalVol, edge: P.E, whole,
    sections, rooms, byId, hatches, links, warnings,
    frame: frame && {
      seq: frame.seq, fromHint: !!frame.fromHint, cubeBox: frame.cubeBox,
      groups: frame.groups.map((g) => ({ sections: g.items.map((t) => t.sec.name), box: g.box })),
    },
    evals: P.ctx.evals,
  };
}

/**
 * @param data budget.json
 * @param opts { minOku?, wall?, ... CONFIG の上書き。hint: false で目印を使わず探す }
 */
export function buildRooms(data, opts = {}) {
  const P = prepare(data, opts);
  let frame = null;
  if (P.top.some((t) => t.cube)) {
    frame = opts.hint === false ? null : frameFromHint(P, opts.hint ?? FRAME_HINT);
    if (!frame) frame = pickFrame(P, searchFrames(P.ctx, P.top, P.whole));
  }
  return finishLayout(P, frame);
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

// 探索の道具（tools/cube/ から使う）
export const __internal = { searchFrames, layoutWith, badOf, cost, size, aspectOf, frameSequences };
