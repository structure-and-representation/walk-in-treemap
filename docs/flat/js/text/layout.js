// 文字の配置を決める（three にも DOM にも依存しない純関数。Node でも動く）。
// 入力は場面モデル（notes/architecture.md）だけ。出力は「どこに何をどの大きさで置くか」の一覧（LabelSpec）で、
// メッシュを作るのは labels.js。ここは視点（順路で部屋に入ったときの目線）から見て読めるかを測って決める。
//
// 置き方
//   壁（1階層目の区画）  区画の内側の壁面（高さ 6m の壁）に、名前と金額を大きく。順路でその区画に入ったときの目線に入る面を選ぶ。
//                        戸口の開口は壁の区間から除いてあるので、区間の内側に収まれば開口と重ならない。
//   床（2階層目の部屋）  低い壁の部屋は、床に名前と金額を寝かせる。入ってくる向きから読める向き（文字の上 = 進む向き）にする。
//   くぼみ               くぼみの中の費目は、入る分だけ床に小さく。大きさが読める下限に届かないものは出さない。
//
// 座標：2D の (x, y) が 3D の (x, z)、高さが y。方位 yaw は Math.atan2(dy, dx)。長さは m。

import { formatYen } from '../../../lib/format.js';
import { eyePose } from '../views.js';
import { subtractRect } from '../model.js';
import { ADVANCES } from './metrics.js';
import { lineOptions, charWrap } from '../../../lib/text/breaks.js';
import {
  makeViewer, buildOccluders, blocked, inset, overlaps, rectCircleDistance, nearestAxis, rightOf, rectW, rectH, EYE,
} from './geom.js';

export const STYLE = Object.freeze({
  lineHeight: 1.2, //     行送り（名前の em に対する倍率）
  gap: 0.28, //           名前と金額の間（名前の em）
  amountRatio: 0.82, //   金額の大きさ / 名前の大きさ
  view: { vfov: 60, aspect: 1.5, H: 720 }, // 配置の判定に使う仮の画面（横画角は約 81°）。縦長の画面は実機で確かめる
  wall: {
    emTiers: [2.3, 2.0, 1.7, 1.45, 1.25, 1.07, 0.92, 0.79, 0.68, 0.58, 0.5, 0.43, 0.37, 0.32, 0.27],
    maxLines: 3,
    marginEnd: 0.45, //   区間の端（開口や角）からの余白（壁の厚さの半分を足して使う）
    offset: 0.03, //      壁面から浮かせる距離
    yMin: 1.45, yMaxFromTop: 0.4, // 文字ブロックの下端の下限（低い壁の高さ + 0.3 とのうち大きい方）、上端は壁の上から 0.4m 下まで
    maxPerSection: 3,
    minPx: 12, //         名前の1行がこれ未満のピクセル（H=720 のとき）にしか見えない視点は「読める」とは数えない
  },
  floor: {
    stretch: 2.0, //     文字を「上」の向きに引き伸ばす倍率（低い視線から床を見ると縦に潰れて見えるので）
    emCap: 1.2, minEm: 0.2, margin: 0.45, cellMargin: 0.1, minNear: 2.5, y: 0.035,
    maxLines: 5,
    doorDepth: 1.3, doorPad: 0.25, personZone: 0.9,
    minPx: 20, maxDist: 9,
  },
  alcove: { minEm: 0.16, emCap: 0.5, margin: 0.05 },
});

// ---------------------------------------------------------------- 文字の幅
export const widthEm = (s) => { let w = 0; for (const ch of s) w += ADVANCES[ch] ?? 1; return w; };

/** 名前（行の配列）と金額から、1em あたりのブロックの寸法を出す。 */
function unitBlock(lines, amount, S = STYLE) {
  const nameW = Math.max(...lines.map(widthEm));
  const amtW = widthEm(amount) * S.amountRatio;
  const hn = lines.length * S.lineHeight;
  const ha = S.lineHeight * S.amountRatio;
  return { w: Math.max(nameW, amtW), h: hn + S.gap + ha, hn, ha, nameW, amtW, lines, amount };
}

/** em を決めたブロック（部品の位置つき）。v はブロック中心から各部品の中心までの上向きの距離。 */
function makeBlock(u, em, S = STYLE) {
  const width = u.w * em, height = u.h * em;
  const vName = height / 2 - (u.hn * em) / 2;
  const vAmt = -height / 2 + (u.ha * em) / 2;
  return {
    width, height, em,
    parts: [
      { role: 'name', text: u.lines.join('\n'), fontSize: em, v: vName, lineHeight: S.lineHeight },
      { role: 'amount', text: u.amount, fontSize: em * S.amountRatio, v: vAmt, lineHeight: S.lineHeight },
    ],
  };
}

/** 名前の折り方の候補ごとの1em あたりの寸法。行の幅は文節の途中で折らない。 */
function unitOptions(name, amount, maxLines, S = STYLE, maxLineEm = Infinity) {
  const opts = lineOptions(name, widthEm, maxLines);
  const out = opts.map((o) => unitBlock(o.lines, amount, S));
  // 文節が長すぎて、どの折り方でも幅の上限に入らないときの最後の手段：字の途中で折る
  if (Number.isFinite(maxLineEm) && !out.some((u) => u.nameW <= maxLineEm)) {
    const lines = charWrap(name, widthEm, maxLineEm);
    if (lines.length <= maxLines + 2) out.push(unitBlock(lines, amount, S));
  }
  return out;
}

// ---------------------------------------------------------------- 視点
/** 順路の各部屋に入ったときの目線。extra は呼ぶ側が足す視点（レールの実際の通過点など）：[{ roomId, x, y, yaw, weight? }]。 */
export function viewpoints(model, { priorityRooms = [], extra = [] } = {}) {
  const pri = new Set(priorityRooms);
  const out = [];
  for (const id of model.route.rooms) {
    const p = eyePose(model, id);
    if (!p || p.x == null) continue;
    out.push({ roomId: id, x: p.x, y: p.y, yaw: p.yaw, weight: pri.has(id) ? 3 : 1, source: 'entry' });
  }
  for (const e of extra) out.push({ weight: 3, source: 'extra', ...e });
  return out;
}

const sat = (x) => Math.max(0, Math.min(1, x));

// ---------------------------------------------------------------- 全体
/**
 * @param model   場面モデル
 * @param opts    { priorityRooms?: string[]（重みを付ける部屋。順路の14部屋など）, extraViewpoints?: [], style? }
 * @returns { labels: LabelSpec[], report }
 *   LabelSpec = {
 *     id, kind: 'wall' | 'floor', tier: 'section' | 'room' | 'cell' | 'alcove', roomId, sectionId,
 *     parts: [{ role: 'name' | 'amount', text, fontSize, v, lineHeight }],  // v: ブロック中心からの上向きの距離（m）
 *     width, height,                       // ブロックの寸法の見積もり（m）
 *     position: [x, y, z],                 // ブロックの中心（ワールド）
 *     normal?: [nx, nz]                    // 壁：文字が向く水平の向き
 *     up?: [ux, uz]                        // 床：文字の上の向き（水平）
 *     rotated?: boolean                    // 床：進む向きに対して横向き
 *   }
 */
export function layoutLabels(model, opts = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const S = opts.style ?? STYLE;
  const ctx = makeContext(model, opts, S);
  const labels = [];
  const report = { wall: [], floor: [], alcove: [], skipped: [], uncovered: [], ms: 0 };

  // 1) 壁：区分ごと
  for (const sec of model.sections) {
    const r = wallLabelsForSection(ctx, sec);
    labels.push(...r.labels);
    report.wall.push(r.report);
    for (const u of r.report.uncovered) report.uncovered.push(u);
  }
  // 2) 床：2階層目の部屋と、1階層目の部屋の中の床区画
  for (const room of model.rooms) {
    if (room.kind === 'room' && room.depth === 2) {
      const r = floorLabelForRect(ctx, room, `floor:${room.id}`, 'room');
      if (r.label) labels.push(r.label); else report.skipped.push({ id: room.id, reason: r.reason });
      report.floor.push(r.report);
    } else if (room.kind === 'cell' && room.depth === 2) {
      const parent = ctx.byId.get(room.parentId);
      if (!parent || parent.kind === 'alcove' || parent.kind === 'hall') continue; // くぼみの内訳は下で
      if (room.value <= 0) continue;
      const r = floorLabelForRect(ctx, room, `floor:${room.id}`, 'cell', parent);
      if (r.label) labels.push(r.label); else report.skipped.push({ id: room.id, reason: r.reason });
      report.floor.push(r.report);
    }
  }
  // 3) くぼみの中の費目
  for (const room of model.rooms) {
    const inAlcove = room.kind === 'alcove' || (room.kind === 'cell' && ctx.byId.get(room.parentId)?.kind === 'alcove');
    if (!inAlcove || room.value <= 0) continue;
    if (room.kind === 'alcove' && room.depth === 1) continue; // 恩給関係費そのものは壁（上の 1）
    const r = alcoveLabel(ctx, room);
    if (r.label) labels.push(r.label); else report.skipped.push({ id: room.id, reason: r.reason });
    report.alcove.push(r.report);
  }
  report.ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return { labels, report };
}

// ---------------------------------------------------------------- 文脈
function makeContext(model, opts, S) {
  const byId = new Map(model.rooms.map((r) => [r.id, r]));
  const viewer = (p) => makeViewer(p, S.view);
  const vps = viewpoints(model, { priorityRooms: opts.priorityRooms ?? [], extra: opts.extraViewpoints ?? [] });
  const poseOf = new Map(vps.filter((v) => v.source === 'entry').map((v) => [v.roomId, v]));
  return {
    model, S, byId, occ: buildOccluders(model), occWalls: { boxes: buildOccluders(model).boxes, people: [] }, vps, poseOf, viewer,
    h: model.wallThickness / 2,
    H1: model.wallHeights[1], H2: model.wallHeights[2],
    sectionOf: (id) => byId.get(id)?.sectionId,
  };
}

// ---------------------------------------------------------------- 壁
/** 区分の内側の、1階層目の壁面（高い壁）を、連続する区間ごとにまとめる。 */
function wallRuns(ctx, sectionId, restrict = null) {
  const { model, byId } = ctx;
  const runs = [];
  const segs = model.walls.filter((w) => w.level === 1);
  const sorted = segs.slice().sort((p, q) => (p.axis < q.axis ? -1 : p.axis > q.axis ? 1 : p.fixed - q.fixed || p.a - q.a));
  for (const w of sorted) {
    for (const side of [0, 1]) {
      const rid = w.sides[side];
      if (rid == null) continue;
      const room = byId.get(rid);
      if (!room) continue;
      const ok = restrict ? restrict(room, w) : room.sectionId === sectionId;
      if (!ok) continue;
      const sign = side === 0 ? -1 : 1;
      runs.push({
        axis: w.axis, fixed: w.fixed, side, a: w.a, b: w.b, sign, wallIds: [w.id],
        normal: w.axis === 'x' ? [0, sign] : [sign, 0],
      });
    }
  }
  return mergeRuns(runs); // 同じ直線・同じ面で連続する区間を1つにまとめる
}

function mergeRuns(runs) {
  const key = (r) => `${r.axis}:${r.fixed.toFixed(6)}:${r.side}`;
  const groups = new Map();
  for (const r of runs) { const k = key(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const out = [];
  for (const list of groups.values()) {
    list.sort((p, q) => p.a - q.a);
    let cur = null;
    for (const r of list) {
      if (cur && Math.abs(cur.b - r.a) < 1e-6) { cur.b = r.b; cur.wallIds.push(...r.wallIds); }
      else { if (cur) out.push(cur); cur = { ...r, wallIds: [...r.wallIds] }; }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function wallLabelsForSection(ctx, sec) {
  const { model, S, byId, h } = ctx;
  const W = S.wall;
  const room = byId.get(sec.id);
  const name = sec.name, amount = formatYen(sec.value);
  const rep = { sectionId: sec.id, runs: 0, poses: 0, chosen: [], uncovered: [] };
  if (!room) return { labels: [], report: rep };

  // くぼみの区分（恩給関係費）：ホストの部屋の壁のうち、くぼみの矩形に接する面だけを使う
  let runs, range = null;
  if (room.kind === 'alcove') {
    const host = byId.get(room.hostId);
    runs = host ? wallRuns(ctx, null, (r) => r.id === host.id).filter((r) => touches(r, room, h)) : [];
    range = room;
  } else {
    runs = wallRuns(ctx, sec.id);
  }
  rep.runs = runs.length;
  if (!runs.length) return { labels: [], report: rep };

  // 視点：この区分の部屋に入ったときの目線（くぼみの区分はホストの部屋）
  const roomIds = room.kind === 'alcove' ? [room.hostId] : model.rooms.filter((r) => r.sectionId === sec.id && ctx.poseOf.has(r.id)).map((r) => r.id);
  const poses = ctx.vps.filter((v) => (v.source === 'entry' ? roomIds.includes(v.roomId) : v.roomId == null || roomIds.includes(v.roomId)));
  rep.poses = poses.length;

  const yMin = Math.max(W.yMin, ctx.H2 + 0.3);
  const yMax = ctx.H1 - W.yMaxFromTop;
  const viewers = poses.map((p) => ctx.viewer(p));

  // 候補を作る
  const baseOptions = unitOptions(name, amount, W.maxLines, S, Infinity);
  const pool = [];
  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri];
    let lo = run.a + h + W.marginEnd, hi = run.b - h - W.marginEnd;
    if (range) { // くぼみの範囲（壁に沿った方向）に絞る
      const [ra, rb] = run.axis === 'x' ? [range.x0, range.x1] : [range.y0, range.y1];
      lo = Math.max(lo, ra + 0.15); hi = Math.min(hi, rb - 0.15);
    }
    const L = hi - lo;
    if (L < 0.8) continue;
    for (const em of W.emTiers) {
      let opts = baseOptions.filter((u) => u.w * em <= L);
      if (!opts.length) { const lines = charWrap(name, widthEm, L / em); if (lines.length <= W.maxLines + 2) opts = [unitBlock(lines, amount, S)]; }
      for (const u of opts) {
        const block = makeBlock(u, em, S);
        if (block.width > L || block.height > yMax - yMin) continue;
        const room_y = yMax - yMin - block.height;
        const ys = room_y < 1e-6 ? [(yMin + yMax) / 2] : [0, 1, 2, 3, 4].map((k) => yMin + block.height / 2 + (room_y * k) / 4);
        const step = Math.max(0.6, L / 50);
        for (const yc of ys) for (let c = lo + block.width / 2; c <= hi - block.width / 2 + 1e-9; c += step) pool.push(wallCandidate(ctx, run, ri, c, yc, block));
      }
    }
  }
  // 視点ごとの点数
  for (const cand of pool) cand.scores = viewers.map((v) => 0);
  const keep = new Set();
  const top = Math.max(30, 400 / Math.max(1, viewers.length));
  viewers.forEach((v, pi) => {
    const scored = [];
    for (const c of pool) { c.scores[pi] = wallScore(ctx, v, c, false); if (c.scores[pi] > 0) scored.push(c); }
    scored.sort((p, q) => q.scores[pi] - p.scores[pi]);
    // 遮蔽の判定は上位だけ
    let n = 0;
    for (const c of scored) {
      if (n >= top) { c.scores[pi] = 0; continue; }
      const s = wallScore(ctx, v, c, true);
      c.scores[pi] = s;
      if (s > 0) { keep.add(c); n++; }
    }
  });
  const cands = [...keep];

  // 貪欲な被覆：視点の重み付き改善量が最大の候補を、最大 maxPerSection 個まで。
  // まず「どの視点でも画面の端で切れない」候補だけで選び、1つも選べなければ制限を外す。
  let best, chosen;
  for (const avoidCrop of [true, false]) {
    best = viewers.map(() => 0);
    chosen = [];
    for (let it = 0; it < W.maxPerSection; it++) {
      let pick = null, gainBest = 0;
      for (const c of cands) {
        if (chosen.some((o) => wallOverlap(o, c))) continue;
        if (avoidCrop) { if (c.cropped === undefined) c.cropped = croppedNearby(ctx, c); if (c.cropped) continue; }
        let gain = 0;
        poses.forEach((p, pi) => { gain += p.weight * Math.max(0, c.scores[pi] - best[pi]); });
        if (gain > gainBest + 1e-9) { gainBest = gain; pick = c; }
      }
      const totalW = poses.reduce((s, p) => s + p.weight, 0) || 1;
      if (!pick || (chosen.length > 0 && gainBest / totalW < 0.08)) break;
      chosen.push(pick);
      poses.forEach((p, pi) => { best[pi] = Math.max(best[pi], pick.scores[pi]); });
    }
    if (chosen.length) break;
  }
  poses.forEach((p, pi) => { if (best[pi] < 0.12 && p.roomId) rep.uncovered.push({ sectionId: sec.id, roomId: p.roomId, best: +best[pi].toFixed(2) }); });

  // 視点が1つもない／どの視点からも見えないときの最後の手段：いちばん長い区間に最大の大きさで
  if (!chosen.length) {
    const fb = wallFallback(ctx, runs, name, amount);
    if (fb) chosen.push(fb);
  }
  const labels = chosen.map((c, i) => wallSpec(ctx, sec, c, i));
  rep.chosen = chosen.map((c) => ({ em: +c.block.em.toFixed(2), run: `${c.run.axis}${c.run.fixed.toFixed(1)}${c.run.side ? '+' : '-'}`, u: +c.c.toFixed(1), scores: c.scores?.map((s) => +s.toFixed(2)) }));
  return { labels, report: rep };
}

/** どこかの視点（近くの順路の部屋の入口）で、文字が画面の端に半分切れて見えるか（切れて見える配置は避ける）。 */
function croppedNearby(ctx, cand) {
  const [cx, cy, cz] = cand.center, [nx, nz] = cand.normal;
  const rx = nz, rz = -nx, hw = cand.block.width / 2, hh = cand.block.height / 2;
  const pts = [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]].map(([a, b]) => [cx + rx * a, cy + b, cz + rz * a]);
  for (const vp of ctx.vps) {
    const d = Math.hypot(vp.x - cx, vp.y - cz);
    if (d > 25 || (vp.x - cx) * nx + (vp.y - cz) * nz <= 0) continue; // 遠い／裏側からは見えない
    const v = makeViewer(vp, { ...ctx.S.view, aspect: 1.8 });
    let inside = 0, outside = 0;
    for (const p of pts) {
      const q = v.project(...p);
      if (q && Math.abs(q.xn) <= 1 && Math.abs(q.yn) <= 1) inside++; else outside++;
    }
    if (inside > 0 && outside > 0 && !blocked([vp.x, EYE, vp.y], [cx + nx * 0.05, cy, cz + nz * 0.05], ctx.occ)) return true;
  }
  return false;
}

const touches = (run, r, h) => {
  // 壁の直線が、矩形 r の辺（外側）に接しているか
  const f = run.fixed;
  if (run.axis === 'x') return (Math.abs(f - r.y0) < 1e-6 || Math.abs(f - r.y1) < 1e-6) && run.a < r.x1 && run.b > r.x0;
  return (Math.abs(f - r.x0) < 1e-6 || Math.abs(f - r.x1) < 1e-6) && run.a < r.y1 && run.b > r.y0;
};

function wallCandidate(ctx, run, ri, c, yc, block) {
  const off = ctx.h + ctx.S.wall.offset;
  const x = run.axis === 'x' ? c : run.fixed + run.sign * off;
  const z = run.axis === 'x' ? run.fixed + run.sign * off : c;
  return { run, ri, c, yc, block, center: [x, yc, z], normal: run.normal, scores: null };
}

function wallOverlap(a, b) {
  if (a.run !== b.run) return false;
  return Math.abs(a.c - b.c) < (a.block.width + b.block.width) / 2 + 0.4 && Math.abs(a.yc - b.yc) < (a.block.height + b.block.height) / 2 + 0.2;
}

/** 画面上で、文字のブロックの外接矩形（NDC）に、手前にいる人影が重なるか。 */
function personOverlap(ctx, v, bb, pad = 0.03) {
  for (const p of ctx.model.people) {
    const top = v.project(p.x, 1.8, p.y), bot = v.project(p.x, 0, p.y);
    if (!top || !bot || top.depth >= bb.depth) continue;
    const w = 0.28 / top.depth / v.tx;
    if (top.xn + w < bb.x0 - pad || top.xn - w > bb.x1 + pad) continue;
    if (top.yn < bb.y0 - pad || bot.yn > bb.y1 + pad) continue;
    return true;
  }
  return false;
}

/** 壁の文字が、この視点からどれだけ読めるか（0 = 読めない）。 */
function wallScore(ctx, v, cand, withOcclusion) {
  const { S } = ctx, W = S.wall;
  const [cx, cy, cz] = cand.center, [nx, nz] = cand.normal;
  const dxv = v.pose.x - cx, dzv = v.pose.y - cz;
  const dist = Math.hypot(dxv, dzv);
  if (dist < 1.2) return 0;
  const cosInc = (dxv * nx + dzv * nz) / dist;
  if (cosInc < 0.3) return 0;
  // ブロックの四隅と中心
  const rx = nz, rz = -nx; // 文字の右（読む向き）。three で rotation.y = atan2(nx, nz) のときの x 軸
  const hw = cand.block.width / 2, hh = cand.block.height / 2;
  const pts = [[0, 0], [-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]].map(([a, b]) => [cx + rx * a, cy + b, cz + rz * a]);
  let xmin = Infinity, xmax = -Infinity, ymax = -Infinity, ymin = Infinity, depthC = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = v.project(...pts[i]);
    if (!p) return 0;
    if (i === 0) depthC = p.depth;
    if (i > 0 && (Math.abs(p.xn) > 0.92 || Math.abs(p.yn) > 0.92)) return 0;
    if (i > 0) { xmin = Math.min(xmin, p.xn); xmax = Math.max(xmax, p.xn); ymin = Math.min(ymin, p.yn); ymax = Math.max(ymax, p.yn); }
  }
  const px = v.pxPerM(depthC) * cand.block.em * Math.sqrt(Math.max(0.3, cosInc));
  if (px < W.minPx) return 0;
  const hiddenByPerson = withOcclusion && personOverlap(ctx, v, { x0: xmin, x1: xmax, y0: ymin, y1: ymax, depth: depthC });
  if (withOcclusion) {
    const eye = [v.pose.x, EYE, v.pose.y];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      // 文字面の少し手前（視点側）まで線を引く（3x3 の点。人影が一部でも重なる配置は避ける）
      const q = [cx + rx * hw * i + nx * 0.05, cy + hh * j, cz + rz * hw * i + nz * 0.05];
      if (blocked(eye, q, ctx.occWalls)) return 0; // 人影は別に（画面上の重なりで）扱う
    }
  }
  const share = (xmax - xmin) / 2;
  const fShare = share <= 0.55 ? 1 : Math.max(0, 1 - (share - 0.55) * 2.2);
  const cxn = (xmin + xmax) / 2, cyn = (ymin + ymax) / 2;
  const fCenter = 1 - 0.35 * Math.abs(cxn) - 0.25 * Math.max(0, cyn - 0.55);
  const score = (0.8 * sat(px / 70) + 0.2 * (cand.block.em / W.emTiers[0])) * fShare * fCenter * (hiddenByPerson ? 0.3 : 1);
  return score;
}

function wallFallback(ctx, runs, name, amount) {
  const { S, h } = ctx;
  const W = S.wall;
  const yMin = Math.max(W.yMin, ctx.H2 + 0.3), yMax = ctx.H1 - W.yMaxFromTop;
  let best = null;
  runs.forEach((run, ri) => {
    const lo = run.a + h + 0.3, hi = run.b - h - 0.3, L = hi - lo;
    if (L < 0.5) return;
    for (const em of W.emTiers) {
      const opts = unitOptions(name, amount, W.maxLines, S, L / em).filter((u) => u.w * em <= L);
      if (!opts.length) continue;
      const block = makeBlock(opts[0], em, S);
      if (block.height > yMax - yMin) continue;
      if (!best || em > best.block.em || (em === best.block.em && L > best.L)) {
        best = { run, ri, L, c: (lo + hi) / 2, yc: Math.min(yMax - block.height / 2, Math.max(yMin + block.height / 2, 3)), block };
      }
      return;
    }
  });
  return best ? { ...wallCandidate(ctx, best.run, best.ri, best.c, best.yc, best.block), scores: [] } : null;
}

function wallSpec(ctx, sec, cand, i) {
  const [x, y, z] = cand.center;
  return {
    id: `wall:${sec.id}#${i}`, kind: 'wall', tier: 'section', roomId: sec.id, sectionId: sec.id,
    parts: cand.block.parts, width: cand.block.width, height: cand.block.height,
    position: [x, y, z], normal: cand.normal,
  };
}

// ---------------------------------------------------------------- 床
/**
 * 部屋（または床区画）の床に、名前と金額を寝かせる。
 * 文字の上 = 入ってくる向き（に最も近い軸）。置き場所は、部屋の中の空き（壁・くぼみ・戸口の前・人影を除く）のうち、
 * 入口の目線から見て読める大きさがいちばん大きくなる所。
 */
function floorLabelForRect(ctx, rect, id, tier, parentRoom = null) {
  const { S, model, byId } = ctx;
  const F = S.floor;
  const room = parentRoom ?? rect;
  const pose = ctx.poseOf.get(room.id);
  const name = rect.name, amount = formatYen(rect.value);
  const rep = { id, tier, name };
  if (!pose) return { label: null, reason: '視点がない', report: rep };

  // 空き領域
  const isCell = tier === 'cell';
  const free = (isCell ? [inset(rect, F.cellMargin)] : (room.notch ? subtractRect(room, room.notch) : [room]).map((r) => inset(r, F.margin)))
    .filter((r) => rectW(r) > 0.2 && rectH(r) > 0.2);
  // 障害物（戸口の前、人影）
  const doorZones = [];
  for (const d of model.doors) {
    if (d.from !== room.id && d.to !== room.id) continue;
    const dir = d.to === room.id ? 1 : -1; // 部屋の内側へ向かう向き
    const w2 = d.width / 2 + F.doorPad;
    const ix = d.nx * dir, iy = d.ny * dir; // 戸口から部屋の内側へ
    const x0 = d.orient === 'h' ? d.x - w2 : Math.min(d.x, d.x + ix * F.doorDepth);
    const x1 = d.orient === 'h' ? d.x + w2 : Math.max(d.x, d.x + ix * F.doorDepth);
    const y0 = d.orient === 'h' ? Math.min(d.y, d.y + iy * F.doorDepth) : d.y - w2;
    const y1 = d.orient === 'h' ? Math.max(d.y, d.y + iy * F.doorDepth) : d.y + w2;
    doorZones.push({ x0, x1, y0, y1 });
  }
  const persons = model.people.filter((p) => p.roomId === room.id).map((p) => ({ x: p.x, y: p.y, r: F.personZone }));

  const heading = [Math.cos(pose.yaw), Math.sin(pose.yaw)];
  const up0 = nearestAxis(heading[0], heading[1]);
  // 読む向きが進む向きになる横向き：right = heading の軸 → up = (hz, -hx)
  const upL = [up0[1], -up0[0]];
  const orients = [{ up: up0, rotated: false, bias: 1 }, { up: upL, rotated: true, bias: 0.45 }, { up: [-upL[0], -upL[1]], rotated: true, bias: 0.4 }];

  const viewer = ctx.viewer(pose);
  const options = unitOptions(name, amount, F.maxLines, S, Infinity);
  const search = (doors, people) => {
    const results = [];
    for (const o of orients) {
      const swap = Math.abs(o.up[0]) > 0.5; // 上が x 軸なら、ブロックの高さが x 方向
      for (const fr of free) {
        for (const u of options) {
          const step = Math.max(0.2, Math.min(rectW(fr), rectH(fr)) / 24);
          for (let cx = fr.x0; cx <= fr.x1 + 1e-9; cx += step) {
            for (let cy = fr.y0; cy <= fr.y1 + 1e-9; cy += step) {
              const em = maxEm({ cx, cy, fr, u, swap }, doors, people, F);
              if (em < F.minEm) continue;
              const c = floorCandidate(ctx, viewer, pose, { cx, cy, u, em, o, swap });
              if (c) results.push(c);
            }
          }
        }
      }
    }
    results.sort((a, b) => b.score - a.score);
    // 遮蔽は上位だけ確かめる
    for (const c of results.slice(0, 80)) if (!floorOccluded(ctx, pose, c)) return { pick: c, n: results.length };
    return { pick: null, n: results.length };
  };
  // 戸口の前と人影を避ける → 避けられないときは人影を無視 → 戸口も無視（小部屋）
  let found = search(doorZones, persons), relaxed = null;
  if (!found.pick && persons.length) { found = search(doorZones, []); relaxed = 'person'; }
  if (!found.pick && doorZones.length) { found = search([], []); relaxed = 'door+person'; }
  rep.candidates = found.n;
  if (relaxed) rep.relaxed = relaxed;
  const pick = found.pick;
  if (!pick) return { label: null, reason: '空きが足りない', report: rep };
  const block = makeBlock(pick.u, pick.em, S);
  const label = {
    id, kind: 'floor', tier, roomId: rect.id, sectionId: rect.sectionId,
    parts: block.parts, width: block.width, height: block.height,
    position: [pick.cx, F.y, pick.cy], up: pick.o.up, rotated: pick.o.rotated, stretch: F.stretch,
  };
  rep.em = +pick.em.toFixed(2); rep.score = +pick.score.toFixed(2); rep.rotated = pick.o.rotated; rep.lines = pick.u.lines.length;
  return { label, report: rep };
}

/** 中心 (cx, cy) に置けるブロックの最大の em（空き領域に収まり、障害物と重ならない）。 */
function maxEm({ cx, cy, fr, u, swap }, doorZones, persons, F) {
  const uh = u.h * F.stretch;
  const bx = swap ? uh : u.w, by = swap ? u.w : uh; // 世界の x 方向・y 方向の 1em あたりの長さ
  let em = F.emCap;
  em = Math.min(em, (2 * (cx - fr.x0)) / bx, (2 * (fr.x1 - cx)) / bx, (2 * (cy - fr.y0)) / by, (2 * (fr.y1 - cy)) / by);
  if (em < F.minEm) return 0;
  const hit = (e) => {
    const r = { x0: cx - (bx * e) / 2, x1: cx + (bx * e) / 2, y0: cy - (by * e) / 2, y1: cy + (by * e) / 2 };
    for (const z of doorZones) if (overlaps(r, z)) return true;
    for (const p of persons) if (rectCircleDistance(r, p.x, p.y) < p.r) return true;
    return false;
  };
  if (!hit(em)) return em;
  if (hit(F.minEm)) return 0;
  let lo = F.minEm, hi = em;
  for (let i = 0; i < 10; i++) { const mid = (lo + hi) / 2; if (hit(mid)) hi = mid; else lo = mid; }
  return lo;
}

/** 入口の目線から見た、床の文字の読みやすさ。画面に収まらない・近すぎるものは null。 */
function floorCandidate(ctx, viewer, pose, { cx, cy, u, em, o, swap }) {
  const { S } = ctx, F = S.floor;
  const up = o.up, right = rightOf(up);
  const hw = (u.w * em) / 2, hh = (u.h * em * F.stretch) / 2;
  const corner = (a, b) => [cx + right[0] * a + up[0] * b, F.y, cy + right[1] * a + up[1] * b];
  const pts = [corner(-hw, -hh), corner(hw, -hh), corner(-hw, hh), corner(hw, hh), [cx, F.y, cy]];
  let near = Infinity;
  for (const p of pts) near = Math.min(near, Math.hypot(p[0] - pose.x, p[2] - pose.y));
  if (near < F.minNear) return null;
  if (Math.hypot(cx - pose.x, cy - pose.y) > F.maxDist) return null;
  const pr = [];
  for (let i = 0; i < pts.length; i++) {
    const p = viewer.project(...pts[i]);
    if (!p || Math.abs(p.xn) > 0.95 || p.yn > 0.95 || p.yn < -0.98) return null;
    pr.push(p);
  }
  // 名前の1行の見え方：中心で「上」へ em ぶんの長さが何ピクセルになるか
  const e2 = (em * F.stretch) / 2;
  const a = viewer.project(cx - up[0] * e2, F.y, cy - up[1] * e2);
  const b = viewer.project(cx + up[0] * e2, F.y, cy + up[1] * e2);
  if (!a || !b) return null;
  const k = viewer.H / 2, aspect = viewer.tx / viewer.ty;
  const pxV = Math.hypot((b.xn - a.xn) * aspect * k, (b.yn - a.yn) * k);
  if (pxV < F.minPx) return null;
  const xs = pr.map((p) => p.xn);
  const share = (Math.max(...xs) - Math.min(...xs)) / 2;
  const fShare = share <= 0.6 ? 1 : Math.max(0, 1 - (share - 0.6) * 2.5);
  const fCenter = 1 - 0.3 * Math.abs(pr[4].xn);
  const bb = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...pr.map((p) => p.yn)), y1: Math.max(...pr.map((p) => p.yn)), depth: pr[4].depth };
  const hidden = personOverlap(ctx, viewer, bb) ? 0.3 : 1; // 人影が重なる配置は、ほかに無いときだけ
  const score = hidden * (0.8 * sat(pxV / 45) + 0.2 * (em / F.emCap)) * fShare * fCenter * o.bias;
  return { cx, cy, u, em, o, swap, score, pxV };
}

function floorOccluded(ctx, pose, c) {
  const { S } = ctx, F = S.floor;
  const up = c.o.up, right = rightOf(up);
  const hw = (c.u.w * c.em) / 2, hh = (c.u.h * c.em * F.stretch) / 2;
  const eye = [pose.x, EYE, pose.y];
  const at = (a, b) => [c.cx + right[0] * a + up[0] * b, F.y, c.cy + right[1] * a + up[1] * b];
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (blocked(eye, at(hw * i, hh * j), ctx.occWalls)) return true;
  return false;
}

// ---------------------------------------------------------------- くぼみ
/** くぼみの中の費目：その矩形に入る大きさで、入らなければ出さない。向きはホストの部屋に入る向き。 */
function alcoveLabel(ctx, rect) {
  const { S, byId } = ctx;
  const A = S.alcove;
  const host = byId.get(rect.hostId);
  const rep = { id: rect.id, name: rect.name };
  const pose = host ? ctx.poseOf.get(host.id) : null;
  if (!pose) return { label: null, reason: 'ホストに視点がない', report: rep };
  const name = rect.name, amount = formatYen(rect.value);
  const r = inset(rect, A.margin);
  const w = rectW(r), hgt = rectH(r);
  if (w < 0.1 || hgt < 0.1) return { label: null, reason: '小さすぎる', report: rep };
  const heading = [Math.cos(pose.yaw), Math.sin(pose.yaw)];
  const up0 = nearestAxis(heading[0], heading[1]);
  const upL = [up0[1], -up0[0]];
  let best = null;
  for (const o of [{ up: up0, rotated: false, bias: 1 }, { up: upL, rotated: true, bias: 0.85 }]) {
    const swap = Math.abs(o.up[0]) > 0.5;
    for (const u of unitOptions(name, amount, 5, S, Infinity)) {
      const bx = swap ? u.h : u.w, by = swap ? u.w : u.h;
      const em = Math.min(A.emCap, w / bx, hgt / by);
      const eff = em * o.bias;
      if (!best || eff > best.eff + 1e-9) best = { em, eff, u, o };
    }
  }
  rep.em = best ? +best.em.toFixed(2) : 0;
  if (!best || best.em < A.minEm) return { label: null, reason: `小さすぎる（em ${(best?.em ?? 0).toFixed(2)} < ${A.minEm}）`, report: rep };
  const block = makeBlock(best.u, best.em, S);
  const label = {
    id: `alcove:${rect.id}`, kind: 'floor', tier: 'alcove', roomId: rect.id, sectionId: rect.sectionId,
    parts: block.parts, width: block.width, height: block.height,
    position: [(rect.x0 + rect.x1) / 2, S.floor.y, (rect.y0 + rect.y1) / 2], up: best.o.up, rotated: best.o.rotated, stretch: 1,
  };
  return { label, report: rep };
}
