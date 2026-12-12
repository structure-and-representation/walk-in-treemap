// 分割の結果を docs/data/cube-layout.json に書き出す（R002-08。ページは起動のたびに計算せず、これを読む）。
//   node tools/cube/export_layout.mjs           書き出す
//   node tools/cube/export_layout.mjs --check   書き出してあるものが、いまの計算と同じかを確かめる（違えば終了コード 1）
// layout3d.js（分割の計算）か docs/data/budget.json を変えたら、書き出し直す。鍵が合わないと、ページはその場で計算する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRooms } from '../../docs/js/layout3d.js';
import { layoutKey, toCache, fromCache } from '../../docs/js/layoutCache.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = path.join(ROOT, 'docs/data/budget.json');
const OUT = path.join(ROOT, 'docs/data/cube-layout.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const t0 = performance.now();
const L = buildRooms(data);
const ms = performance.now() - t0;
const key = layoutKey(data);
const json = JSON.stringify(toCache(L, key));
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUT)) { console.log('書き出しがありません: ' + path.relative(ROOT, OUT)); process.exit(1); }
  const C = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const back = fromCache(C, data);
  const same = C.key === key && fs.readFileSync(OUT, 'utf8') === json && back.rooms.length === L.rooms.length
    && back.rooms.every((r, i) => r.hatches.every((h, j) => h === back.hatches.find((x) => x.id === L.rooms[i].hatches[j].id)));
  console.log(same ? `書き出しはいまの計算と同じ（鍵 ${key}、部屋 ${L.rooms.length}、ハッチ ${L.hatches.length}）` : `書き出しがいまの計算と違います（鍵 ${C.key} / ${key}）。node tools/cube/export_layout.mjs で書き出し直してください`);
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(OUT, json);
console.log(`${path.relative(ROOT, OUT)} に書き出した（${(json.length / 1024).toFixed(0)}KB、鍵 ${key}、部屋 ${L.rooms.length}、計算 ${ms.toFixed(0)}ms）`);
