// ハッチの大きさをそろえる：すべての穴を、人が通れる同じ大きさ（1.2m角）にする（作者の決定。人影の代わりに、ハッチが「人の大きさ」の物差しになる）。
// 行き先の部屋の規模は、穴の大きさではなく、縁の太さ（borderFor）と添える文字で示す。
//
// layout3d.js（分割の計算。別の担当）の出力を読み込んだあとに当てる。出力の形は変えない：
// hole・border・outer・center（壁のハッチの高さ）だけを書きかえる。layout3d.js がすでに 1.2m でそろえていれば何も変わらない。
// 共有面が狭くて 1.2m が収まらない組は、収まるいちばん大きな穴にし、exceptions に返す。
import { borderFor } from './layout3d.js';

export const HATCH = 1.2;

export function normalizeHatches(L, size = HATCH) {
  const cfg = L.cfg;
  const exceptions = [];
  const done = new Set();
  for (const h of L.hatches) {
    if (done.has(h.pair)) continue;
    const pair = L.hatches.filter((x) => x.pair === h.pair);
    pair.forEach((x) => done.add(x.pair));
    const lo = h.faceLo, hi = h.faceHi;
    const side = Math.min(hi[0] - lo[0], hi[1] - lo[1]);
    const hole = Math.min(size, side - 2 * cfg.margin);
    if (hole < size - 1e-9) exceptions.push({ pair: h.pair, a: h.from, b: h.to, hole, side });
    // 位置：共有面の中央。壁のハッチは、穴の下端を高い側の床から 0.3m 上に（layout3d.js と同じ決め方）
    const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    if (h.axisIndex !== 1) {
      const yi = h.other.indexOf(1);
      const a = L.byId.get(h.from), b = L.byId.get(h.to);
      const floorY = Math.max(a.inner.min[1], b.inner.min[1]);
      const want = floorY + 0.3 + hole / 2;
      const min = lo[yi] + cfg.margin + hole / 2, max = hi[yi] - cfg.margin - hole / 2;
      c[yi] = Math.min(max, Math.max(min, want));
    }
    const center = [0, 0, 0];
    center[h.axisIndex] = h.center[h.axisIndex];
    center[h.other[0]] = c[0];
    center[h.other[1]] = c[1];
    for (const x of pair) {
      const to = L.byId.get(x.to);
      const avail = [Math.min(hi[0] - c[0], c[0] - lo[0]) * 2, Math.min(hi[1] - c[1], c[1] - lo[1]) * 2];
      const maxBorder = Math.max(0.04, (Math.min(...avail) - hole) / 2 - 0.02);
      x.hole = hole;
      x.border = Math.min(borderFor(to.value), maxBorder);
      x.outer = hole + 2 * x.border;
      x.center = center.slice();
    }
  }
  return { size, exceptions };
}

/** 同じ面のハッチどうしの重なり（縁の外寸で）。検査用 */
export function hatchOverlaps(L) {
  const out = [];
  for (const r of L.rooms) {
    const hs = r.hatches;
    for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
      const a = hs[i], b = hs[j];
      if (a.axisIndex !== b.axisIndex || a.normal[a.axisIndex] !== b.normal[b.axisIndex]) continue;
      const pad = (a.sameSection ? 0 : 0.07) + (b.sameSection ? 0 : 0.07);
      const hit = a.other.every((k) => Math.abs(a.center[k] - b.center[k]) < (a.outer + b.outer) / 2 + pad);
      if (hit) out.push([a.id, b.id]);
    }
  }
  return out;
}
