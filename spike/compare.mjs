// 分割方法の比較。実行: node compare.mjs
// 指標の表（out/metrics.md, out/metrics.json）と各案の図（out/*.svg）を再生成し、
// docs/layout-spike.md の <!-- metrics:start --> 〜 <!-- metrics:end --> を差し替える。
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as d3 from 'd3-hierarchy';
import { loadBudget, narrativeOrder } from './data.mjs';
import { normalize, computeRoute, evaluate, layoutWalk, DEFAULTS } from './layout.mjs';
import { renderSVG } from './svg.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, 'out');
mkdirSync(OUT, { recursive: true });

const budget = loadBudget();
const order = narrativeOrder(budget.tree);

// ---- d3 の分割
function d3Layout(tile, sortMode) {
  const norm = normalize(budget.tree, order, {}, DEFAULTS);
  const W = Math.sqrt(norm.total);
  // 語りの順：くぼみ（最小）→ 語りの順。内訳：くぼみ → 語りの順。床区画は大きい順。
  const kidOrder = (p) => (p.kind === 'hall' ? [...p.children.filter((k) => k.alcove).sort((a, b) => a.value - b.value), ...p.routeKids] : p.children.slice().sort((a, b) => b.value - a.value));
  const tops = sortMode === 'narrative' ? [...norm.nodes.filter((n) => n.alcove), ...norm.seq] : norm.nodes;
  const data = { id: 'root', children: tops.map((p) => ({ id: p.id, value: p.children ? undefined : p.value, children: p.children ? kidOrder(p).map((k) => ({ id: k.id, value: k.value })) : undefined })) };
  const root = d3.hierarchy(data).sum((d) => (d.children ? 0 : d.value));
  if (sortMode === 'value') root.sort((a, b) => b.value - a.value);
  d3.treemap().tile(tile).size([W, W]).round(false)(root);
  const rects = new Map();
  root.each((n) => { if (n.depth) rects.set(n.data.id, { x0: n.x0, y0: n.y0, x1: n.x1, y1: n.y1 }); });
  const route = computeRoute(norm, rects);
  return { width: W, height: W, norm, rects, route, metrics: evaluate(norm, rects, route) };
}

function custom(opts) {
  const r = layoutWalk(budget.tree, order, opts);
  return { width: r.width, height: r.height, norm: r._norm, rects: r._rects, route: { ...r.route, doors: r.doors, level1: r.level1 }, metrics: r.metrics, result: r };
}

const CANDIDATES = [
  { key: 'd3-squarify', label: 'd3 squarify（値の大きい順＝既定）', run: () => d3Layout(d3.treemapSquarify, 'value') },
  { key: 'd3-resquarify', label: 'd3 resquarify（値の大きい順）', run: () => d3Layout(d3.treemapResquarify, 'value') },
  { key: 'd3-binary', label: 'd3 binary（値の大きい順）', run: () => d3Layout(d3.treemapBinary, 'value') },
  { key: 'd3-slice', label: 'd3 slice（値の大きい順）', run: () => d3Layout(d3.treemapSlice, 'value') },
  { key: 'd3-dice', label: 'd3 dice（値の大きい順）', run: () => d3Layout(d3.treemapDice, 'value') },
  { key: 'd3-slicedice', label: 'd3 sliceDice（値の大きい順）', run: () => d3Layout(d3.treemapSliceDice, 'value') },
  { key: 'd3-squarify-narr', label: 'd3 squarify（語りの順）', run: () => d3Layout(d3.treemapSquarify, 'narrative') },
  { key: 'd3-binary-narr', label: 'd3 binary（語りの順）', run: () => d3Layout(d3.treemapBinary, 'narrative') },
  { key: 'd3-slice-narr', label: 'd3 slice（語りの順）', run: () => d3Layout(d3.treemapSlice, 'narrative') },
  { key: 'd3-slicedice-narr', label: 'd3 sliceDice（語りの順）', run: () => d3Layout(d3.treemapSliceDice, 'narrative') },
  { key: 'snake', label: '独自：蛇行ストリップ（1階層目も2階層目も）', run: () => custom({ top: 'snake' }) },
  { key: 'spiral', label: '独自：スパイラル・スラブ＋蛇行（推奨）', run: () => custom({ top: 'spiral' }) },
];

const fx = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const rows = [];
const json = { source: budget.source, provisional: budget.provisional, order, params: DEFAULTS, candidates: {} };
for (const c of CANDIDATES) {
  const t0 = Date.now();
  const r = c.run();
  const m = r.metrics;
  const ms = Date.now() - t0;
  json.candidates[c.key] = { label: c.label, metrics: m, ms };
  const climax = m.drop.climaxShortRatios.map((x) => `×${fx(x, 2)}`).join(' → ');
  rows.push([
    `[${c.label}](../spike/out/${c.key}.svg)`,
    `${m.level1.ok}/${m.level1.total}`,
    `${m.level2.ok}/${m.level2.total}`,
    fx(m.level2.minUsable),
    fx(m.rooms.worstAspect),
    `${m.rooms.over4}`,
    fx(m.rooms.minShort, 2),
    `${m.rooms.unwalkable}`,
    `${Math.round(m.drop.level1ShortAscending * 100)}%`,
    climax,
    fx(m.overview.weightedAspect, 2),
    fx(m.overview.topWorstAspect),
    fx(m.routeLength, 0),
  ]);
  const lines = [
    `データ: ${budget.source}　1階層目の戸口 ${m.level1.ok}/${m.level1.total}　部屋の戸口 ${m.level2.ok}/${m.level2.total}（使える幅の最小 ${fx(m.level2.minUsable)}m）　順路 ${fx(m.routeLength, 0)}m`,
    `部屋 ${m.rooms.count}　縦横比の最悪 ${fx(m.rooms.worstAspect)}　縦横比>4 ${m.rooms.over4}室　最小短辺 ${fx(m.rooms.minShort, 2)}m　歩けない部屋 ${m.rooms.unwalkable}　俯瞰の面積加重縦横比 ${fx(m.overview.weightedAspect, 2)}`,
    `緑=高い壁の戸口　青緑=低い壁の戸口　赤=戸口を開けられない区間　斜線=くぼみ　1m=7px`,
  ];
  writeFileSync(join(OUT, `${c.key}.svg`), renderSVG({ ...r, title: c.label, lines }));
  console.log(`${c.key.padEnd(20)} L1 ${m.level1.ok}/${m.level1.total}  doors ${m.level2.ok}/${m.level2.total}  worstAsp ${fx(m.rooms.worstAspect)}  minShort ${fx(m.rooms.minShort, 2)}  ${ms}ms`);
  if (c.key === 'spiral') json.recommended = { checks: r.result.checks, inner: r.result.inner, warnings: r.result.warnings };
}

const header = ['案（図へのリンク）', '1階層目の戸口', '部屋の戸口（全区間）', '使える戸口幅の最小 m', '部屋の縦横比 最悪', '縦横比>4の部屋', '最小短辺 m', '歩けない部屋（短辺<1.2m）', '1階層目で短辺が広がる区間の割合', '終盤の落差（短辺の比）', '俯瞰：面積加重縦横比', '俯瞰：1階層目の縦横比 最悪', '順路長 m'];
const table = [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

// ---- くぼみにする下限面積の感度
const thr = [];
for (const a of [5, 10, 20, 30, 50, { top: 10, inner: 20 }]) {
  const r = layoutWalk(budget.tree, order, { minRoomArea: a });
  const m = r.metrics;
  const alc = r.rooms.filter((x) => x.kind === 'alcove').length;
  const lab = (v) => `${v}㎡（${(v * 100).toLocaleString()}億円）`;
  thr.push(`| ${typeof a === 'object' ? `1階層目 ${lab(a.top)}／2階層目 ${lab(a.inner)}` : lab(a)} | ${m.rooms.count} | ${alc} | ${m.level2.ok}/${m.level2.total} | ${fx(m.level2.minUsable)} | ${fx(m.rooms.worstAspect)} | ${m.rooms.over4} | ${fx(m.rooms.minShort, 2)} |`);
}
const thrTable = ['| 部屋にする下限 | 部屋の数 | くぼみの数 | 部屋の戸口 | 使える戸口幅の最小 m | 部屋の縦横比 最悪 | 縦横比>4の部屋 | 最小短辺 m |', '|---|---|---|---|---|---|---|---|', ...thr].join('\n');

// ---- 暫定データでも推奨案が成り立つか（参考）
let provLine = '';
if (!budget.provisional) {
  const { loadBudget: lb } = await import('./data.mjs');
  const prov = lb({ forceProvisional: true });
  const r = layoutWalk(prov.tree, narrativeOrder(prov.tree));
  const m = r.metrics;
  provLine = `参考：暫定データ（仮の内訳）でも推奨案は 1階層目 ${m.level1.ok}/${m.level1.total}、部屋の戸口 ${m.level2.ok}/${m.level2.total}、縦横比の最悪 ${fx(m.rooms.worstAspect)}、最小短辺 ${fx(m.rooms.minShort, 2)}m。`;
}

const md = [
  `データ: ${budget.source}${budget.provisional ? '（**仮の値を含む**）' : ''}。語りの順: ${order.join(' → ')}。`,
  `面積の落差（分割方法によらない）: 1階層目は全区間で面積が増え、終盤は ${json.candidates.spiral ? '' : ''}${order.slice(-4).join(' → ')} が ${(() => { const r = layoutWalk(budget.tree, order).metrics.drop; return r.level1Ratios.slice(-3).map((x) => '×' + x.toFixed(2)).join(' → '); })()}。表の「短辺の比」は、入ったときに感じる幅の変化で、分割方法によって変わる。`,
  `戸口の条件: 幅 ${DEFAULTS.door.min}m 以上＋両脇に壁 ${DEFAULTS.door.margin}m ずつ（共有辺 ${DEFAULTS.door.min + 2 * DEFAULTS.door.margin}m 以上）。部屋にする下限 1階層目 ${DEFAULTS.minRoomArea.top}㎡（${(DEFAULTS.minRoomArea.top * 100).toLocaleString()}億円）、2階層目 ${DEFAULTS.minRoomArea.inner}㎡（${(DEFAULTS.minRoomArea.inner * 100).toLocaleString()}億円）。すべての案で同じ条件。`,
  '',
  table,
  '',
  '**くぼみにする下限面積の感度（推奨案）**',
  '',
  thrTable,
  '',
  provLine,
].join('\n');
writeFileSync(join(OUT, 'metrics.md'), md + '\n');
writeFileSync(join(OUT, 'metrics.json'), JSON.stringify(json, null, 2));

const doc = join(here, '..', 'docs', 'layout-spike.md');
if (existsSync(doc)) {
  const s = readFileSync(doc, 'utf8');
  const re = /<!-- metrics:start -->[\s\S]*<!-- metrics:end -->/;
  if (re.test(s)) writeFileSync(doc, s.replace(re, `<!-- metrics:start -->\n<!-- node spike/compare.mjs が自動で書き換える -->\n${md}\n<!-- metrics:end -->`));
}
console.log('\n' + md);
