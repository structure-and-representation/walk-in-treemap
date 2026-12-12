// layout.mjs の使い方の例。実行: node example.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { layoutWalk } from './layout.mjs';
import { loadBudget, narrativeOrder } from './data.mjs';

const budget = loadBudget(); // data/budget.json があればそれ、なければ暫定データ＋仮の内訳
const order = narrativeOrder(budget.tree); // 小さい順、終盤は 地方交付税交付金等 → 国債費 → 社会保障関係費

const result = layoutWalk(budget.tree, order, {
  // 以下は既定値。必要なものだけ渡せばよい
  m2PerUnit: 0.01, // 1億円 = 0.01㎡（1兆円 = 100㎡）
  minRoomArea: { top: 10, inner: 20 }, // ㎡。これ未満はくぼみ
  door: { min: 2.0, preferred: 2.4, margin: 0.3 },
  // innerOrder: { 社会保障関係費: ['保健衛生対策費', ...] }, // 2階層目の語りの順（省略時は小さい順）
});

const m = result.metrics;
console.log(`データ: ${budget.source}`);
console.log(`床: ${result.width.toFixed(1)}m × ${result.height.toFixed(1)}m、順路で入る部屋 ${m.rooms.count}、順路の長さ ${result.route.length.toFixed(0)}m`);
console.log(`戸口: ${m.level2.ok}/${m.level2.total} 区間で幅2m以上（すべて開く: ${result.checks.allDoorsOk}）`);
console.log('');
console.log('壁  共有辺  戸口幅      位置(x, y)      区間');
for (const d of result.doors) {
  const name = (id) => id.split('/').at(-1);
  const xy = d.x == null ? '—' : `(${d.x.toFixed(1)}, ${d.y.toFixed(1)})`;
  console.log(`${d.level === 1 ? '高' : '低'}  ${d.available.toFixed(1).padStart(5)}m  ${d.width.toFixed(1)}m ${d.ok ? 'OK' : 'NG'}  ${xy.padEnd(14)}  ${name(d.from)} → ${name(d.to)}`);
}
console.log('');
console.log(`通過点 ${result.route.waypoints.length} 個。最初の5つ:`, result.route.waypoints.slice(0, 5).map((w) => `${w.type}(${w.x.toFixed(1)},${w.y.toFixed(1)})`).join(' '));
if (result.warnings.length) console.log('\n注意:\n- ' + result.warnings.join('\n- '));

// 後続の実装（3D）に渡せる形で保存
const here = dirname(fileURLToPath(import.meta.url));
const { _norm, _rects, ...plain } = result;
writeFileSync(join(here, 'out', 'recommended.json'), JSON.stringify({ source: budget.source, order, ...plain }, null, 1));
console.log('\nspike/out/recommended.json に保存');
