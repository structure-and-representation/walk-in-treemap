// 立方体の版の色の検査：13区分の色（docs/js/colors.js）が、空間で隣り合う区分どうしで十分に違うか（OKLab の ΔE×100）。
// 暗さの2つの段（0 計画どおり／1 さらに一段暗い）の両方で調べる。隣り合う＝2つの区分の部屋が面で接している（ハッチのない組も含む）。
//   node tools/cube/check_colors.mjs [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRooms } from '../../docs/js/layout3d.js';
import { sectionTable, LEVELS } from '../../docs/js/colors.js';
import { deltaE, hexToOklch } from '../../docs/lib/color.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/data/budget.json'), 'utf8'));
const L = buildRooms(data);
const MIN_ADJ = 12; // 隣り合う区分の色の差の下限（ΔE×100）
const MIN_ANY = 8;  // どの2区分でも

// 面で接している部屋の組（区分が違うもの）
const adj = new Set();
const touch = (a, b) => {
  let contact = 0;
  for (let k = 0; k < 3; k++) {
    const t = Math.abs(a.box.max[k] - b.box.min[k]) < 1e-6 || Math.abs(b.box.max[k] - a.box.min[k]) < 1e-6;
    const o = [0, 1, 2].filter((x) => x !== k).every((x) => Math.min(a.box.max[x], b.box.max[x]) - Math.max(a.box.min[x], b.box.min[x]) > 1e-6);
    if (t && o) contact++;
  }
  return contact > 0;
};
for (let i = 0; i < L.rooms.length; i++) for (let j = i + 1; j < L.rooms.length; j++) {
  const a = L.rooms[i], b = L.rooms[j];
  if (a.sectionName !== b.sectionName && touch(a, b)) adj.add([a.sectionName, b.sectionName].sort().join('|'));
}
const out = { adjacentPairs: adj.size, levels: [] };
let ok = true;
for (let lv = 0; lv < LEVELS.length; lv++) {
  const T = sectionTable(lv);
  const names = Object.keys(T);
  const pairs = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const k = [names[i], names[j]].sort().join('|');
    pairs.push({ a: names[i], b: names[j], de: deltaE(T[names[i]], T[names[j]]), adjacent: adj.has(k) });
  }
  const adjP = pairs.filter((p) => p.adjacent).sort((x, y) => x.de - y.de);
  const anyP = [...pairs].sort((x, y) => x.de - y.de);
  const Ls = names.map((n) => hexToOklch(T[n]).l);
  const r = { level: lv, colors: T, lightness: [Math.min(...Ls), Math.max(...Ls)].map((v) => +v.toFixed(3)),
    minAdjacent: { ...adjP[0], de: +adjP[0].de.toFixed(1) }, minAny: { ...anyP[0], de: +anyP[0].de.toFixed(1) },
    adjacentBelow: adjP.filter((p) => p.de < MIN_ADJ).map((p) => `${p.a}/${p.b} ${p.de.toFixed(1)}`) };
  if (r.adjacentBelow.length || anyP[0].de < MIN_ANY) ok = false;
  out.levels.push(r);
}
// 参考：平屋の版の色（パステル）で同じ検査をした値
const { SECTION_COLORS } = await import('../../docs/flat/js/palette.js');
let pa = Infinity; for (const k of adj) { const [a, b] = k.split('|'); if (SECTION_COLORS[a] && SECTION_COLORS[b]) pa = Math.min(pa, deltaE(SECTION_COLORS[a], SECTION_COLORS[b])); }
out.flatPaletteMinAdjacent = +pa.toFixed(1);
out.ok = ok;
if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
else {
  console.log(`隣り合う区分の組 ${out.adjacentPairs}（基準：隣り合う組 ΔE ≥ ${MIN_ADJ}、どの組も ≥ ${MIN_ANY}）`);
  for (const r of out.levels) console.log(`段${r.level}：明度 ${r.lightness.join('〜')}、隣り合う組の最小 ΔE ${r.minAdjacent.de}（${r.minAdjacent.a}/${r.minAdjacent.b}）、どの組でも最小 ${r.minAny.de}（${r.minAny.a}/${r.minAny.b}）${r.adjacentBelow.length ? '、下回る組 ' + r.adjacentBelow.join(', ') : ''}`);
  console.log(`参考：平屋の版の色（パステル）では隣り合う組の最小 ΔE ${out.flatPaletteMinAdjacent}`);
  console.log(ok ? 'すべて通過' : '失敗');
}
process.exit(ok ? 0 : 1);
