// 3Dツリーマップ（docs/cube/js/layout3d.js）の検査。ブラウザなしで動く。
// 使い方: node tools/cube/check_layout.mjs [--minOku 500] [--json]
// 調べること：
//   1. 部屋（外側の箱）の体積の合計 = 総額 × 0.1㎥/億円、全体が一辺 E の立方体
//   2. 各部屋の体積が金額に比例（相対誤差 1e-9 以内）、区分の箱の体積も区分の合計に比例
//   3. 部屋どうしが重ならず、すき間なく全体を埋める（体積の合計 = 全体の体積 と、ペアごとの重なり 0）
//   4. ハッチをたどって全部屋に行ける（孤立した部屋がない）
//   5. 同じ壁のハッチ（縁を含む）が互いに重ならない、共有面の内側に収まる
//   6. ハッチは両向きの組（a>b と b>a）になっている
// 失敗が1件でもあれば終了コード 1。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildRooms } from '../../docs/cube/js/layout3d.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) if (args[i] === '--minOku') opt.minOku = Number(args[++i]);
const asJson = args.includes('--json');

const data = JSON.parse(readFileSync(resolve(root, 'docs/data/budget.json'), 'utf8'));
const t0 = performance.now();
const L = buildRooms(data, opt);
const ms = performance.now() - t0;
const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };
const rel = (a, b) => Math.abs(a - b) / Math.max(1e-12, Math.abs(b));

// 1. 体積の合計
const sumVol = L.rooms.reduce((a, r) => a + r.volume, 0);
const sumOku = L.rooms.reduce((a, r) => a + r.value, 0);
ok(rel(sumVol, data.total * L.cfg.m3PerOku) < 1e-9, `体積の合計 ${sumVol} ≠ 総額 ${data.total}億円 × 0.1㎥`);
ok(rel(L.m3PerOku, L.cfg.m3PerOku) < 1e-5, `体積の係数 ${L.m3PerOku} が 0.1㎥/億円 から離れすぎ`);
ok(rel(L.edge ** 3, sumVol) < 1e-9, `全体の立方体 ${L.edge ** 3} ≠ ${sumVol}`);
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
};
if (asJson) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`部屋 ${result.rooms}、ハッチ ${result.hatchPairs} 組（接していてもハッチのない組 ${result.linksWithoutHatch}）、全体の一辺 ${result.edge}m、計算 ${result.ms}ms`);
  console.log(`体積の合計 ${sumVol.toFixed(3)}㎥（総額 ${data.total}億円 × 0.1 = ${(data.total * 0.1).toFixed(3)}）、係数 ${L.m3PerOku.toFixed(7)}㎥/億円（内訳の合計 ${L.totalOku}億円）`);
  console.log(`体積の比例の最大相対誤差 ${maxRel.toExponential(2)}、部屋の重なり ${overlaps}、ハッチの重なり ${hatchOverlaps}、孤立 ${isolated.length}`);
  console.log(`いちばん短い辺 ${result.minEdge}m、最大の縦横比 ${result.maxAspect}、1部屋のハッチ ${result.hatchesPerRoom.min}〜${result.hatchesPerRoom.max}、予備費 ${result.yobihi?.join('×')}m`);
  for (const w of L.warnings) console.log('  注: ' + w);
  if (small.length) console.log('  下限未満の部屋（まとめた結果）: ' + small.join(', '));
  console.log(fails.length ? `失敗 ${fails.length}:\n  ` + fails.slice(0, 30).join('\n  ') : 'すべて通過');
}
process.exit(fails.length ? 1 : 0);
