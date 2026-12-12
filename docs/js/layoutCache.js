// 分割の結果の書き出しと読み込み（R002-08）。three に依存しない（Node でも動く）。
// 分割の計算（layout3d.js の buildRooms）は起動のたびにメインスレッドを 0.4〜2 秒止めるので、
// 結果を tools/cube/export_layout.mjs で data/cube-layout.json に書き出し、ページはそれを読む。
// データ（budget.json）か設定（CONFIG）が変わって鍵が合わなければ、その場で計算する（?min= で試すときも）。
import { buildRooms, CONFIG } from './layout3d.js';

/** データと設定から決まる鍵（FNV-1a 32bit を16進で） */
export function layoutKey(data, cfg = CONFIG) {
  const leaves = [];
  const walk = (n, path) => {
    if (n.children && n.children.length) for (const c of n.children) walk(c, path + '/' + n.name);
    else leaves.push(`${path}/${n.name}=${n.value}`);
  };
  for (const s of data.children) walk(s, '');
  const s = JSON.stringify([data.total, leaves, cfg]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** buildRooms の結果を JSON にできる形へ（部屋のハッチは id の並びにする。区分は循環する参照を落とす） */
export function toCache(L, key) {
  return {
    key, version: 1,
    cfg: L.cfg, totalOku: L.totalOku, statedOku: L.statedOku, m3PerOku: L.m3PerOku, totalVol: L.totalVol, edge: L.edge, whole: L.whole,
    sections: L.sections.map((s) => ({ id: s.id, index: s.index, name: s.name, value: s.value, leafSum: s.leafSum, box: s.box })),
    rooms: L.rooms.map((r) => ({ ...r, hatches: r.hatches.map((h) => h.id) })),
    hatches: L.hatches, links: L.links, warnings: L.warnings, frame: L.frame,
  };
}

/** 書き出したものから、buildRooms と同じ形を組み立て直す */
export function fromCache(C, data) {
  const hatches = C.hatches;
  const hById = new Map(hatches.map((h) => [h.id, h]));
  const rooms = C.rooms.map((r) => ({ ...r, hatches: r.hatches.map((id) => hById.get(id)) }));
  return { ...C, data, rooms, hatches, byId: new Map(rooms.map((r) => [r.id, r])), fromCache: true };
}

/**
 * 分割を得る。opts.minOku が既定と違う・鍵が合わない・書き出しがないときは、その場で計算する。
 * @returns { L, source: 'cache' | 'computed', ms }
 */
export async function loadLayout(data, { minOku, cacheUrl } = {}) {
  const t0 = performance.now();
  const custom = minOku != null && Number.isFinite(minOku) && minOku !== CONFIG.minOku;
  if (!custom && cacheUrl) {
    try {
      const res = await fetch(cacheUrl);
      if (res.ok) {
        const C = await res.json();
        if (C.key === layoutKey(data)) return { L: fromCache(C, data), source: 'cache', ms: performance.now() - t0 };
        console.info('[cube] 分割の書き出しがデータと合わないので、その場で計算します（node tools/cube/export_layout.mjs で書き出し直せます）');
      }
    } catch (e) { /* 書き出しがなければ計算する */ }
  }
  const L = buildRooms(data, custom ? { minOku } : {});
  return { L, source: 'computed', ms: performance.now() - t0 };
}
