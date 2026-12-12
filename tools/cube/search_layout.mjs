// 3Dツリーマップの1段目（予備費のまわりの6つの塊）の切り方を、時間をかけて探す。
// 1) layout3d.js の searchFrames（見積もりで枝を刈る深さ優先）で候補を集め、
// 2) 上位を実際に部屋まで詰めて点数をつけ、
// 3) よいものから「区分を1つ別の塊へ移す／2つの区分を入れ替える／切る順番を変える」を、実際に詰めた点数が下がるあいだ繰り返す。
// 結果を docs/cube/js/layout3d.js の FRAME_HINT に書く（--write）。
// 使い方: node tools/cube/search_layout.mjs [--budget 1.5e5] [--starts 4] [--write]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { prepare, pickFrame, finishLayout, roomMetrics, frameFromHint, __internal } from '../../docs/cube/js/layout3d.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const dataPath = args.includes('--data') ? resolve(process.cwd(), args[args.indexOf('--data') + 1]) : resolve(root, 'docs/data/budget.json');
const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const P = prepare(data, { frameBudget: arg('--budget', 1.5e5), frameKeep: 2, frameTotal: arg('--total', 16) });
const { cost, badOf, size, frameSequences } = __internal;
const SURFACE = arg('--surface', 0);
const T0 = performance.now();
const sec = () => ((performance.now() - T0) / 1000).toFixed(0) + 's';

const frames = __internal.searchFrames(P.ctx, P.top, P.whole);
pickFrame(P, frames);
frames.sort((a, b) => a.actual - b.actual);
console.log(`候補 ${frames.length}（${sec()}）: ${frames.map((f) => f.actual.toFixed(0)).join(' ')}`);

// 候補を「切る順番＋塊ごとの区分の名前」で表す
const toHint = (f) => ({ key: P.key, seq: f.seq, steps: f.groups.map((g, i) => ({ axis: f.seq[i], side: f.seq.indexOf(f.seq[i]) === i ? -1 : 1, sections: g.items.map((t) => t.sec.name) })) });
const stepsFor = (seq, groups) => groups.map((names, i) => ({ axis: seq[i], side: seq.indexOf(seq[i]) === i ? -1 : 1, sections: names }));
const memo = new Map();
const evaluate = (seq, groups) => {
  if (groups.some((g) => !g.length)) return Infinity;
  const key = seq.join('') + '|' + groups.map((g) => [...g].sort().join('+')).join('|');
  if (memo.has(key)) return memo.get(key);
  const fr = frameFromHint(P, { key: P.key, seq, steps: stepsFor(seq, groups) });
  let sc = Infinity;
  if (fr && fr.groups.every((g) => Math.min(...size(g.box)) >= P.cfg.frameMinSlab)) {
    const raw = __internal.layoutWith(P.ctx, P.sections, fr, P.whole);
    sc = raw.reduce((a, r) => a + cost(badOf(size(r.b), P.cfg.minEdge)), 0);
    // 予備費が外壁から深すぎないように（外から見つけやすく）：外壁までのいちばん近い距離に重み --surface を掛けて足す
    const q = fr.cubeBox, w = P.whole;
    const toSurface = Math.min(...[0, 1, 2].flatMap((k) => [q.min[k] - w.min[k], w.max[k] - q.max[k]]));
    sc += SURFACE * toSurface;
  }
  memo.set(key, sc);
  return sc;
};

const seqs = frameSequences();
let best = null;
const starts = frames.slice(0, arg('--starts', 4));
for (const [si, f0] of starts.entries()) {
  let cur = { seq: f0.seq, groups: f0.groups.map((g) => g.items.map((t) => t.sec.name)) };
  let curSc = evaluate(cur.seq, cur.groups);
  for (let iter = 0; iter < 40; iter++) {
    const neigh = [];
    const G = cur.groups;
    for (let a = 0; a < 6; a++) for (const n of G[a]) for (let b = 0; b < 6; b++) {
      if (b === a) continue;
      const g = G.map((x) => [...x]);
      g[a] = g[a].filter((x) => x !== n); g[b].push(n);
      neigh.push({ seq: cur.seq, groups: g });
      for (const m of G[b]) { // 入れ替え
        if (a > b) continue;
        const h = G.map((x) => [...x]);
        h[a] = h[a].filter((x) => x !== n).concat(m); h[b] = h[b].filter((x) => x !== m).concat(n);
        neigh.push({ seq: cur.seq, groups: h });
      }
    }
    for (const s of seqs) if (s.join('') !== cur.seq.join('')) neigh.push({ seq: s, groups: G });
    // 塊の順番の入れ替え（同じ軸の2つ、隣どうし）
    for (let i = 0; i < 5; i++) { const g = G.map((x) => [...x]); [g[i], g[i + 1]] = [g[i + 1], g[i]]; neigh.push({ seq: cur.seq, groups: g }); }
    let bestN = null;
    for (const nb of neigh) {
      const sc = evaluate(nb.seq, nb.groups);
      if (sc < (bestN?.sc ?? curSc) - 1e-6) bestN = { ...nb, sc };
    }
    if (!bestN) break;
    cur = bestN; curSc = bestN.sc;
    console.log(`  開始${si} 回${iter} 点数 ${curSc.toFixed(1)}（${sec()}、評価 ${memo.size}）`);
  }
  console.log(`開始${si}: ${f0.actual.toFixed(1)} → ${curSc.toFixed(1)}`);
  if (!best || curSc < best.sc) best = { ...cur, sc: curSc };
}

const hint = { key: P.key, seq: best.seq, steps: stepsFor(best.seq, best.groups) };
const L = finishLayout(P, frameFromHint(P, hint));
const m = roomMetrics(L);
console.log(JSON.stringify({ worst: +m.worstAspect.toFixed(2), worstRoom: m.worstRoom, over3: m.over3, median: +m.medianAspect.toFixed(2), score: +m.score.toFixed(1), cube: m.cube }));
const text = JSON.stringify(hint);
console.log(text);
if (args.includes('--write')) {
  const p = resolve(root, 'docs/cube/js/layout3d.js');
  const src = readFileSync(p, 'utf8');
  const out = src.replace(/export const FRAME_HINT = [^\n]*;\n/, `export const FRAME_HINT = ${text};\n`);
  if (out === src && !src.includes(text)) throw new Error('FRAME_HINT が見つからない');
  writeFileSync(p, out);
  console.log('FRAME_HINT を書き換えた');
}
