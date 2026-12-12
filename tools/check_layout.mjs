// レイアウト（docs/flat/js/layoutWalk.js → model.js）の戸口の確認。spike/example.mjs の「全区間の戸口」の表に相当し、
// 加えて、戸口の中心と壁（くぼみの縁を含む）の距離が下限（0.4m）以上かを調べる。
// 使い方：node tools/check_layout.mjs   （失敗があれば終了コード 1）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildSceneModel } from '../docs/flat/js/model.js';
import { buildWalls, wallDistance } from '../docs/flat/js/camera/railPath.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(resolve(root, 'docs/data/budget.json'), 'utf8'));
const model = buildSceneModel(data);
const walls = buildWalls(model.rooms, model.doors);
const name = (id) => id.split('/').at(-1);
let bad = 0;
console.log(`床 ${model.bounds.width.toFixed(1)}m × ${model.bounds.height.toFixed(1)}m、戸口 ${model.doors.length}、すべて開く: ${model.checks.allDoorsOk}`);
console.log('#   壁  幅    中心(x, y)        壁までの余裕  区間');
for (const d of model.doors) {
  const c = wallDistance(walls, d.x, d.y);
  // くぼみの縁までの距離（戸口の中心から、くぼみの矩形の外側の面まで）
  let notch = Infinity;
  for (const r of model.rooms) if (r.notch && (r.id === d.from || r.id === d.to)) {
    const n = r.notch, dx = Math.max(n.x0 - d.x, 0, d.x - n.x1), dy = Math.max(n.y0 - d.y, 0, d.y - n.y1);
    notch = Math.min(notch, Math.hypot(dx, dy) - 0.15);
  }
  const ok = d.ok && c >= 0.4 - 1e-9 && notch >= 0.4;
  if (!ok) bad++;
  console.log(`${String(d.index).padStart(2)}  ${d.level === 1 ? '高' : '低'}  ${d.width.toFixed(1)}m  (${d.x.toFixed(2)}, ${d.y.toFixed(2)})`.padEnd(38) + `${c.toFixed(2)}m${Number.isFinite(notch) ? `（くぼみの面 ${notch.toFixed(2)}m）` : ''}`.padEnd(22) + `${name(d.from)} → ${name(d.to)}${ok ? '' : '  ← NG'}`);
}
console.log(bad ? `\nNG ${bad} 件` : '\nすべての戸口で OK（幅2m以上、中心が壁・くぼみの面から0.4m以上）');
process.exit(bad ? 1 : 0);
