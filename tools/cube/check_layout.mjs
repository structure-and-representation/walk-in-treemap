// 3Dツリーマップ（docs/js/layout3d.js）の検査。ブラウザなしで動く。
// 使い方: node tools/cube/check_layout.mjs [--minOku 500] [--json]
// 調べること：
//   1. 部屋（外側の箱）の体積の合計 = 総額 × 0.1㎥/億円、全体が一辺 E の立方体
//   2. 各部屋の体積が金額に比例（相対誤差 1e-9 以内）、区分の箱の体積も区分の合計に比例
//   3. 部屋どうしが重ならず、すき間なく全体を埋める（体積の合計 = 全体の体積 と、ペアごとの重なり 0）
//   4. ハッチをたどって全部屋に行ける（孤立した部屋がない）
//   5. 同じ壁のハッチ（縁を含む）が互いに重ならない、共有面の内側に収まる
//   6. ハッチは両向きの組（a>b と b>a）になっている
//   7. ハッチを置いた共有面（の内側）に 1.2m 角が入る
//   8. 下限（minOku）以上の費目は、すべて自分の部屋を持つ（部屋の名前か、「〜ほか」の主）
//   9. 予備費の部屋は内側にあり、6つの面すべてにハッチがある。縦横高さの比は cubeTol（1.15）以下
// あわせて、部屋の形の指標（縦横高さの比の最悪値・中央値、比が3と2を超える部屋の数、いちばん短い辺）を出す。
// --compare <layout3d.js のパス> で、別の版（改良前など）の指標と並べた表を出す（検査はこの版だけ）。
// --hier a|b で、階層の見せ方の案（docs/js/hierarchy.js）を当てたあとの分割を同じ項目で調べ、案ごとの項目を足す（ハッチは
// ページと同じく hatchsize.js で 1.2m 角にそろえてから）：
//   案A：部屋の箱の体積は元のまま金額に比例（全体は広がる）、区分の境のすきま = d(a)+d(b)、同じ区分の部屋は接したまま、
//        別の区分へのハッチはすべてトンネル（長さ = すきま + 0.4m）
//   案B：同じ区分で接する組には、両側の部屋に仕切りがある。同じ面の仕切りが重ならない。同じ区分へのハッチは仕切りの中にある
// 失敗が1件でもあれば終了コード 1。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildRooms } from '../../docs/js/layout3d.js';
import { applyHier } from '../../docs/js/hierarchy.js';
import { normalizeHatches } from '../../docs/js/hatchsize.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const opt = {};
let comparePath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--minOku') opt.minOku = Number(args[++i]);
  if (args[i] === '--compare') comparePath = resolve(process.cwd(), args[++i]);
  if (args[i] === '--hier') opt.hier = args[++i];
  if (args[i] === '--thick') opt.thick = Number(args[++i]);
}
const hierMode = opt.hier ?? null; delete opt.hier;
const thickOpt = opt.thick; delete opt.thick;
const asJson = args.includes('--json');

const data = JSON.parse(readFileSync(resolve(root, 'docs/data/budget.json'), 'utf8'));
const t0 = performance.now();
const L = buildRooms(data, opt);
const original = hierMode ? new Map(L.rooms.map((r) => [r.id, { box: { min: [...r.box.min], max: [...r.box.max] }, volume: r.volume }])) : null;
const hierInfo = hierMode ? applyHier(L, hierMode, thickOpt ? { thick: thickOpt } : {}) : null;
const norm = hierMode ? normalizeHatches(L) : null;
const ms = performance.now() - t0;
const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };
const rel = (a, b) => Math.abs(a - b) / Math.max(1e-12, Math.abs(b));

// 1. 体積の合計
const sumVol = L.rooms.reduce((a, r) => a + r.volume, 0);
const sumOku = L.rooms.reduce((a, r) => a + r.value, 0);
ok(rel(sumVol, data.total * L.cfg.m3PerOku) < 1e-9, `体積の合計 ${sumVol} ≠ 総額 ${data.total}億円 × 0.1㎥`);
ok(rel(L.m3PerOku, L.cfg.m3PerOku) < 1e-5, `体積の係数 ${L.m3PerOku} が 0.1㎥/億円 から離れすぎ`);
if (hierMode === 'a') ok(L.edge ** 3 > sumVol && rel(L.edge, L.hier.edgeBefore * L.hier.sc) < 1e-12, `案A：全体の外形 ${L.edge}`);
else ok(rel(L.edge ** 3, sumVol) < 1e-9, `全体の立方体 ${L.edge ** 3} ≠ ${sumVol}`);
ok(Math.abs(sumOku - L.totalOku) < 1e-6, `部屋の金額の合計 ${sumOku} ≠ ${L.totalOku}`);
ok(Math.abs(L.totalOku - data.total) <= 10, `データの総額 ${data.total} と内訳の合計 ${L.totalOku} の差が10億円を超える`);

// 2. 比例
let maxRel = 0;
for (const r of L.rooms) { const e = rel(r.volume, r.value * L.m3PerOku); maxRel = Math.max(maxRel, e); ok(e < 1e-9, `体積が金額に比例しない: ${r.id} ${r.volume} vs ${r.value * L.m3PerOku}`); }
for (const s of L.sections) {
  const sz = s.box.max.map((v, i) => v - s.box.min[i]);
  ok(rel(sz[0] * sz[1] * sz[2], s.leafSum * L.m3PerOku) < 1e-9, `区分の箱の体積: ${s.name}`);
  const inside = L.rooms.filter((r) => r.sectionId === s.id).every((r) => [0, 1, 2].every((k) => r.box.min[k] >= s.box.min[k] - 1e-9 && r.box.max[k] <= s.box.max[k] + 1e-9));
  ok(inside, `区分の箱の外にはみ出す部屋: ${s.name}`);
}

// 3. 重なり
let overlaps = 0;
for (let i = 0; i < L.rooms.length; i++) for (let j = i + 1; j < L.rooms.length; j++) {
  const a = L.rooms[i].box, b = L.rooms[j].box;
  const o = [0, 1, 2].map((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]));
  if (o.every((v) => v > 1e-6)) { overlaps++; fails.push(`部屋が重なる: ${L.rooms[i].id} / ${L.rooms[j].id}`); }
}

// 4. つながり
const adj = new Map(L.rooms.map((r) => [r.id, []]));
for (const h of L.hatches) adj.get(h.from).push(h.to);
const seen = new Set([L.rooms[0].id]);
const q = [L.rooms[0].id];
while (q.length) for (const n of adj.get(q.shift())) if (!seen.has(n)) { seen.add(n); q.push(n); }
const isolated = L.rooms.filter((r) => !seen.has(r.id)).map((r) => r.id);
ok(!isolated.length, `ハッチでたどれない部屋: ${isolated.join(', ')}`);

// 5. ハッチの重なり（同じ部屋の同じ面）と、共有面からのはみ出し
let hatchOverlaps = 0;
const rectOf = (h) => {
  const c = [h.center[h.other[0]], h.center[h.other[1]]];
  const r = h.outer / 2;
  return { lo: [c[0] - r, c[1] - r], hi: [c[0] + r, c[1] + r] };
};
for (const r of L.rooms) {
  const hs = r.hatches;
  for (let i = 0; i < hs.length; i++) {
    const a = hs[i], ra = rectOf(a);
    ok(ra.lo[0] >= a.faceLo[0] - 1e-6 && ra.lo[1] >= a.faceLo[1] - 1e-6 && ra.hi[0] <= a.faceHi[0] + 1e-6 && ra.hi[1] <= a.faceHi[1] + 1e-6,
      `ハッチの縁が共有面からはみ出す: ${a.id}`);
    // 部屋の内側の面に収まる
    for (const k of a.other) ok(a.center[k] - a.outer / 2 >= r.inner.min[k] - 1e-6 && a.center[k] + a.outer / 2 <= r.inner.max[k] + 1e-6, `ハッチが部屋の面からはみ出す: ${a.id}`);
    for (let j = i + 1; j < hs.length; j++) {
      const b = hs[j];
      if (a.axisIndex !== b.axisIndex || Math.abs(a.planeFrom - b.planeFrom) > 1e-6) continue;
      const rb = rectOf(b);
      const ov = [0, 1].every((k) => Math.min(ra.hi[k], rb.hi[k]) - Math.max(ra.lo[k], rb.lo[k]) > 1e-6);
      if (ov) { hatchOverlaps++; fails.push(`ハッチが重なる: ${a.id} / ${b.id}`); }
    }
  }
}

// 6. 両向き
const ids = new Set(L.hatches.map((h) => `${h.fromIndex}>${h.toIndex}`));
for (const h of L.hatches) ok(ids.has(`${h.toIndex}>${h.fromIndex}`), `逆向きのハッチがない: ${h.id}`);

// 7. ハッチを置いた面の広さ
const HATCH_FACE = 1.2;
let minHatchFace = Infinity, minHole = Infinity;
for (const h of L.hatches) {
  const w = Math.min(h.faceHi[0] - h.faceLo[0], h.faceHi[1] - h.faceLo[1]);
  minHatchFace = Math.min(minHatchFace, w); minHole = Math.min(minHole, h.hole);
  ok(w >= HATCH_FACE - 1e-6, `ハッチの面が ${HATCH_FACE}m 角より狭い: ${h.id}（${w.toFixed(2)}m）`);
}

// 8〜9 と形の指標
const M = metricsOf(L, data);
// 部屋にできない薄さ（区分の部屋が3つ以下で、どう切っても太さ1m 前後の柱や板になる）のために入れた費目は、理由つきで報告だけ
const explained = M.missing.filter((m) => L.warnings.some((w) => w.includes('部屋にできない薄さ') && w.includes(m.replace(/（.*$/, ''))));
const unexplained = M.missing.filter((m) => !explained.includes(m));
ok(!unexplained.length, `下限以上なのに部屋を持たない費目: ${unexplained.join(', ')}`);
if (M.cube) {
  ok(M.cube.exterior === 0, `予備費の部屋が外壁に接している（${M.cube.exterior}面）`);
  ok(M.cube.facesWithHatch === 6, `予備費の部屋でハッチのある面が ${M.cube.facesWithHatch}`);
  ok(M.cube.aspect <= (L.cfg.cubeTol ?? 1.15) + 1e-9, `予備費の部屋の縦横高さの比 ${M.cube.aspect.toFixed(2)}`);
}

/** 形の指標（古い版の出力にも使えるよう、部屋の一覧だけから計算する） */
function metricsOf(L, data) {
  const rooms = L.rooms;
  const asp = rooms.map((r) => r.aspect).sort((a, b) => a - b);
  const worst = rooms.reduce((a, r) => (r.aspect > a.aspect ? r : a), rooms[0]);
  const missing = [];
  for (const s of data.children) for (const k of s.children ?? []) {
    if (k.value < L.cfg.minOku) continue;
    if (!rooms.some((r) => r.sectionName === s.name && (r.name === k.name || r.absorbed === k.name))) missing.push(`${s.name}/${k.name}（${k.value}億円）`);
  }
  const E = L.edge, wmin = [-E / 2, 0, -E / 2], wmax = [E / 2, E, E / 2];
  const c = rooms.find((r) => r.name === (L.cfg.cubeName ?? '予備費'));
  let cube = null;
  if (c) {
    const faces = new Set(c.hatches.map((h) => `${h.axisIndex}${h.normal[h.axisIndex] > 0 ? '+' : '-'}`));
    const ext = [0, 1, 2].reduce((n, k) => n + (c.box.min[k] <= wmin[k] + 1e-6) + (c.box.max[k] >= wmax[k] - 1e-6), 0);
    const toSurface = Math.min(...[0, 1, 2].flatMap((k) => [c.box.min[k] - wmin[k], wmax[k] - c.box.max[k]]));
    cube = { size: c.size, aspect: c.aspect, hatches: c.hatches.length, facesWithHatch: faces.size, exterior: ext, toSurface,
      center: c.center, neighbors: [...new Set(c.hatches.map((h) => h.to))].length };
  }
  return {
    rooms: rooms.length, worst: worst.aspect, worstRoom: worst.id, worstSize: worst.size,
    over3: rooms.filter((r) => r.aspect > 3).length, over2: rooms.filter((r) => r.aspect > 2).length,
    median: asp[Math.floor(asp.length / 2)], minEdge: Math.min(...rooms.map((r) => Math.min(...r.size))),
    hatchPairs: L.hatches.length / 2, hatchesPerRoom: [Math.min(...rooms.map((r) => r.hatches.length)), Math.max(...rooms.map((r) => r.hatches.length))],
    missing, cube, worst5: [...rooms].sort((a, b) => b.aspect - a.aspect).slice(0, 5).map((r) => `${r.id} ${r.aspect.toFixed(2)}（${r.size.map((v) => v.toFixed(1)).join('×')}m）`),
  };
}

// 案ごとの項目
let hierReport = null;
if (hierMode === 'a') {
  const secById = new Map(L.sections.map((s) => [s.id, s]));
  let gapErr = 0, touchErr = 0, maxVolChange = 0, maxAxis = 0;
  for (const r of L.rooms) {
    const o = original.get(r.id);
    maxVolChange = Math.max(maxVolChange, rel(r.volume, o.volume));
    for (let k = 0; k < 3; k++) maxAxis = Math.max(maxAxis, Math.abs((r.box.max[k] - r.box.min[k]) / (o.box.max[k] - o.box.min[k]) - 1));
  }
  // 元の分割で接していた組が、案A でどう向き合うか
  for (let i = 0; i < L.rooms.length; i++) for (let j = i + 1; j < L.rooms.length; j++) {
    const a = L.rooms[i], b = L.rooms[j], oa = original.get(a.id).box, ob = original.get(b.id).box;
    for (let k = 0; k < 3; k++) {
      const sgn = Math.abs(oa.max[k] - ob.min[k]) < 1e-6 ? 1 : Math.abs(ob.max[k] - oa.min[k]) < 1e-6 ? -1 : 0;
      if (!sgn) continue;
      const o = [0, 1, 2].filter((x) => x !== k);
      if (!o.every((x) => Math.min(oa.max[x], ob.max[x]) - Math.max(oa.min[x], ob.min[x]) > 1e-6)) continue;
      const gap = sgn > 0 ? b.box.min[k] - a.box.max[k] : a.box.min[k] - b.box.max[k];
      const want = a.sectionId === b.sectionId ? 0 : secById.get(a.sectionId).inset + secById.get(b.sectionId).inset;
      if (Math.abs(gap - want) > 1e-9) { (a.sectionId === b.sectionId ? touchErr++ : gapErr++); fails.push(`案A：すきまが違う ${a.id} / ${b.id} ${gap} ≠ ${want}`); }
    }
  }
  const cross = L.hatches.filter((h) => !h.sameSection);
  const noTunnel = cross.filter((h) => !h.tunnel).length;
  ok(!noTunnel, `案A：トンネルのない別の区分へのハッチ ${noTunnel}`);
  ok(maxVolChange < 1e-9, `案A：部屋の体積が変わった（最大相対 ${maxVolChange}）`);
  for (const h of cross) if (h.tunnel) ok(Math.abs(h.tunnel.total - Math.abs(h.planeTo - h.planeFrom)) < 1e-9 && h.tunnel.from > 0.2 && h.tunnel.to > 0.2, `案A：トンネルの長さ ${h.id}`);
  const T = cross.map((h) => h.tunnel.total).sort((a, b) => a - b);
  hierReport = { ...L.hier, gapErrors: gapErr, touchErrors: touchErr, maxRoomVolumeChange: maxVolChange, maxAxisChange: maxAxis, crossHatches: cross.length / 2,
    tunnelQuartiles: [T[0], T[Math.floor(T.length / 4)], T[Math.floor(T.length / 2)], T[Math.floor(T.length * 3 / 4)], T[T.length - 1]], hatchExceptions: norm.exceptions.length };
}
if (hierMode === 'b') {
  let missing = 0, partOverlap = 0, hatchOut = 0, pairs = 0;
  for (const r of L.rooms) {
    const ps = r.partitions;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      if (a.axis !== b.axis || a.sign !== b.sign) continue;
      if ([0, 1].every((q) => Math.min(a.hi[q], b.hi[q]) - Math.max(a.lo[q], b.lo[q]) > 1e-6)) { partOverlap++; fails.push(`案B：仕切りが重なる ${r.id} → ${a.to} / ${b.to}`); }
    }
    for (const h of r.hatches.filter((x) => x.sameSection)) {
      const p = ps.find((q) => q.to === h.to && q.axis === h.axisIndex);
      if (!p) { missing++; fails.push(`案B：同じ区分へのハッチに仕切りがない ${h.id}`); continue; }
      if (!h.other.every((k, i) => h.center[k] - h.hole / 2 >= p.lo[i] - 1e-6 && h.center[k] + h.hole / 2 <= p.hi[i] + 1e-6)) { hatchOut++; fails.push(`案B：ハッチが仕切りからはみ出す ${h.id}`); }
    }
  }
  for (const l of L.links) {
    const a = L.byId.get(l.a), b = L.byId.get(l.b);
    if (a.sectionId !== b.sectionId) continue;
    pairs++;
    const big = l.sideMin > 0.1;
    if (big && (!a.partitions.some((p) => p.to === b.id) || !b.partitions.some((p) => p.to === a.id))) { missing++; fails.push(`案B：接する組の片側に仕切りがない ${a.id} / ${b.id}`); }
  }
  const per = L.sections.map((s) => ({ name: s.name, rooms: L.rooms.filter((r) => r.sectionId === s.id).length, partitions: L.rooms.filter((r) => r.sectionId === s.id).reduce((n, r) => n + r.partitions.length, 0) / 2 }));
  hierReport = { mode: 'b', sameSectionPairs: pairs, partitionPairs: L.hier.partitions, partitionOverlaps: partOverlap, missing, hatchOutside: hatchOut, sections: per.sort((x, y) => y.rooms - x.rooms) };
}

const small = L.rooms.filter((r) => r.value < L.cfg.minOku).map((r) => `${r.id} ${r.value}`);
const minEdge = Math.min(...L.rooms.map((r) => Math.min(...r.size)));
const yobi = L.rooms.find((r) => r.name === '予備費');
const result = {
  ok: !fails.length, ms: Math.round(ms), edge: +L.edge.toFixed(3), rooms: L.rooms.length, hatchPairs: L.hatches.length / 2,
  links: L.links.length, linksWithoutHatch: L.links.filter((l) => !l.hatch).length,
  sumVolume: sumVol, m3PerOku: L.m3PerOku, maxRelVolumeError: maxRel, overlaps, hatchOverlaps, isolated, minEdge: +minEdge.toFixed(2),
  maxAspect: +Math.max(...L.rooms.map((r) => r.aspect)).toFixed(2),
  hatchesPerRoom: { min: Math.min(...L.rooms.map((r) => r.hatches.length)), max: Math.max(...L.rooms.map((r) => r.hatches.length)) },
  yobihi: yobi && yobi.size.map((v) => +v.toFixed(2)),
  roomsBelowMin: small, warnings: L.warnings, fails,
  minHatchFace: +minHatchFace.toFixed(2), minHole: +minHole.toFixed(2), metrics: M, hier: hierReport,
};
if (asJson) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`部屋 ${result.rooms}、ハッチ ${result.hatchPairs} 組（接していてもハッチのない組 ${result.linksWithoutHatch}）、全体の一辺 ${result.edge}m、計算 ${result.ms}ms`);
  console.log(`体積の合計 ${sumVol.toFixed(3)}㎥（総額 ${data.total}億円 × 0.1 = ${(data.total * 0.1).toFixed(3)}）、係数 ${L.m3PerOku.toFixed(7)}㎥/億円（内訳の合計 ${L.totalOku}億円）`);
  console.log(`体積の比例の最大相対誤差 ${maxRel.toExponential(2)}、部屋の重なり ${overlaps}、ハッチの重なり ${hatchOverlaps}、孤立 ${isolated.length}`);
  console.log(`いちばん短い辺 ${result.minEdge}m、最大の縦横比 ${result.maxAspect}、1部屋のハッチ ${result.hatchesPerRoom.min}〜${result.hatchesPerRoom.max}、予備費 ${result.yobihi?.join('×')}m`);
  console.log(`ハッチを置いた面のいちばん狭い辺 ${minHatchFace.toFixed(2)}m（${HATCH_FACE}m 以上）、いちばん小さい穴 ${minHole.toFixed(2)}m`);
  console.log(`形：縦横高さの比の最悪値 ${M.worst.toFixed(2)}（${M.worstRoom}）、中央値 ${M.median.toFixed(2)}、比が3を超える部屋 ${M.over3}、2を超える部屋 ${M.over2}`);
  console.log(`下限以上で部屋を持たない費目 ${M.missing.length}${M.missing.length ? '：' + M.missing.join(', ') : ''}${explained.length ? `（うち ${explained.length} は部屋にできない薄さのため、注を参照）` : ''}`);
  if (M.cube) console.log(`予備費：${M.cube.size.map((v) => v.toFixed(2)).join('×')}m（比 ${M.cube.aspect.toFixed(2)}）、外壁に接する面 ${M.cube.exterior}、ハッチのある面 ${M.cube.facesWithHatch}/6、ハッチ ${M.cube.hatches}、外壁までの最短 ${M.cube.toSurface.toFixed(1)}m`);
  console.log('比の大きい部屋：\n    ' + M.worst5.join('\n    '));
  for (const w of L.warnings) console.log('  注: ' + w);
  if (small.length) console.log('  下限未満の部屋（まとめた結果）: ' + small.join(', '));
  if (hierReport) console.log(`案${hierMode.toUpperCase()}: ` + JSON.stringify(hierReport, (k, v) => (typeof v === 'number' ? +v.toFixed(4) : v)));
  console.log(fails.length ? `失敗 ${fails.length}:\n  ` + fails.slice(0, 30).join('\n  ') : 'すべて通過');
}
if (comparePath) {
  const old = await import(comparePath);
  const LO = old.buildRooms(data, opt);
  const O = metricsOf(LO, data);
  const f = (v, d = 2) => (typeof v === 'number' ? v.toFixed(d) : v);
  const rowsT = [
    ['部屋の数', O.rooms, M.rooms],
    ['下限以上で部屋を持たない費目', `${O.missing.length}（${O.missing.join('、') || 'なし'}）`, `${M.missing.length}（${M.missing.join('、') || 'なし'}）`],
    ['縦横高さの比の最悪値', `${f(O.worst)}（${O.worstRoom}）`, `${f(M.worst)}（${M.worstRoom}）`],
    ['同（板にしかならない 地方特例交付金 を除く）', f(Math.max(...LO.rooms.filter((r) => r.name !== '地方特例交付金').map((r) => r.aspect))), f(Math.max(...L.rooms.filter((r) => r.name !== '地方特例交付金').map((r) => r.aspect)))],
    ['比が3を超える部屋', O.over3, M.over3],
    ['比が2を超える部屋', O.over2, M.over2],
    ['比の中央値', f(O.median), f(M.median)],
    ['いちばん短い辺（m）', f(O.minEdge), f(M.minEdge)],
    ['予備費の寸法（m）', O.cube?.size.map((v) => v.toFixed(1)).join('×'), M.cube?.size.map((v) => v.toFixed(1)).join('×')],
    ['予備費の外壁に接する面', O.cube?.exterior, M.cube?.exterior],
    ['予備費のハッチ（ある面／数）', `${O.cube?.facesWithHatch}面／${O.cube?.hatches}`, `${M.cube?.facesWithHatch}面／${M.cube?.hatches}`],
    ['予備費の外壁までの最短（m）', f(O.cube?.toSurface, 1), f(M.cube?.toSurface, 1)],
    ['ハッチの組', O.hatchPairs, M.hatchPairs],
    ['ハッチを置いた面のいちばん狭い辺（m）', f(Math.min(...LO.hatches.map((h) => Math.min(h.faceHi[0] - h.faceLo[0], h.faceHi[1] - h.faceLo[1])))), f(minHatchFace)],
    ['高さ25m を超える部屋', LO.rooms.filter((r) => r.size[1] > 25).length, L.rooms.filter((r) => r.size[1] > 25).length],
    ['1部屋のハッチ', O.hatchesPerRoom.join('〜'), M.hatchesPerRoom.join('〜')],
  ];
  console.log('\n| 指標 | 改良前 | 改良後 |\n|---|---|---|');
  for (const r of rowsT) console.log(`| ${r[0]} | ${r[1]} | ${r[2]} |`);
}
process.exit(fails.length ? 1 : 0);
