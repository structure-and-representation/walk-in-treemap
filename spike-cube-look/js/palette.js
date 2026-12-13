// 色の表（3D の床と 2D の SVG で共通。three に依存しない純関数）。
// すべて sRGB の16進文字列で決める。計算は OKLCH（sRGB から換算）で行い、結果を sRGB に戻す（R001-04）。
// 床は MeshBasicMaterial（照明の影響なし）で描くので、画面の色はここで決めた16進と一致する。
//
// 公開するもの:
//   SECTION_COLORS        区分名 → 基調色（床に使う中くらいの明るさ）。データの並び順に対応
//   assignColors(sections, rooms) → { sections: {id: hex}, rooms: {id: hex} }  場面モデルが呼ぶ
//   roomColor(base, variant, kind)  同じ区分の部屋の色（明度を少しずつ変える）
//   hexToOklch / oklchToHex     換算（2D 側で同じ計算をしたいとき用）

// 13区分の基調色。区分名で引く（データの並び順が変わっても色は名前についてくる）。
// 色相は空間で隣り合う区分どうしが離れるように選び、scripts で区分の隣接ペアを検査した（notes/architecture.md §色）。
export const SECTION_COLORS = {
  社会保障関係費: '#8ec6e7', // 青        OKLCH(0.80 0.075 235)
  文教及び科学振興費: '#f1b7d1', // 桃      (0.84 0.075 350)
  国債費: '#efb289', // 橙                (0.81 0.090 55)
  恩給関係費: '#edc291', // 杏（くぼみなので暗い側の色で描かれる）(0.84 0.080 70)
  地方交付税交付金等: '#ab9ddb', // 紫      (0.73 0.090 295)
  防衛関係費: '#98cf8b', // 緑            (0.80 0.110 140)
  公共事業関係費: '#69babf', // 青緑        (0.74 0.080 200)
  経済協力費: '#eac66e', // 黄土          (0.84 0.115 88)
  中小企業対策費: '#a9e0c1', // 薄緑        (0.86 0.070 160)
  エネルギー対策費: '#e3827b', // 朱        (0.71 0.120 25)
  食料安定供給関係費: '#ede091', // 黄      (0.90 0.100 100)
  その他の事項経費: '#d1a5db', // 藤        (0.78 0.090 320)
  予備費: '#a7a49c', // 灰                (0.72 0.012 90)
};
// 表にない区分（データが変わったとき）：黄金角で色相を回して作る
const FALLBACK = { l: 0.8, c: 0.08 };

// 同じ区分の部屋の明度の段（OKLCH の L の差）。隣り合う部屋が交互に明暗になる並び。
const STEPS = [0, 0.045, -0.04, 0.075, -0.07, 0.025, -0.02, 0.06, -0.055];
const ALCOVE_DL = -0.11; // くぼみは基調色より暗く
const ALCOVE_DC = 0.01;

export function sectionColor(name, index = 0) {
  if (SECTION_COLORS[name]) return SECTION_COLORS[name];
  return oklchToHex({ l: FALLBACK.l, c: FALLBACK.c, h: (index * 137.508) % 360 });
}

/** base: 区分の基調色、variant: 区分の中での通し番号、kind: 'room'|'cell'|'alcove'|'hall' */
export function roomColor(base, variant = 0, kind = 'room') {
  const o = hexToOklch(base);
  const dl = STEPS[variant % STEPS.length];
  if (kind === 'alcove') return oklchToHex({ l: o.l + ALCOVE_DL + dl, c: o.c + ALCOVE_DC, h: o.h });
  return oklchToHex({ l: o.l + dl, c: o.c, h: o.h });
}

/**
 * 場面モデルの部屋に色を割り当てる。
 * 1階層目の区画・部屋は基調色。2階層目は順路の順（くぼみは金額の大きい順）に、
 * 接している同じ区分の部屋と色差（OKLab ΔE×100）が MIN_NEIGHBOR_DE 以上になる明度の段を、STEPS の順に貪欲に選ぶ。
 * くぼみとその内訳は ALCOVE_DL だけ暗い。rooms は {id, sectionId, depth, kind, routeIndex, area, value, x0..y1, parentId} を持つこと。
 */
export const MIN_NEIGHBOR_DE = 4;
export function assignColors(sections, rooms) {
  const sec = {}, out = {};
  for (const s of sections) sec[s.id] = sectionColor(s.name, s.index);
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const isAlcove = (r) => r.kind === 'alcove' || (r.parentId && byId.get(r.parentId)?.kind === 'alcove');
  const touches = (a, b) => {
    const v = (Math.abs(a.x1 - b.x0) < 1e-4 || Math.abs(b.x1 - a.x0) < 1e-4) && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1e-4;
    const h = (Math.abs(a.y1 - b.y0) < 1e-4 || Math.abs(b.y1 - a.y0) < 1e-4) && Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1e-4;
    return v || h;
  };
  for (const s of sections) {
    const base = sec[s.id];
    const top = byId.get(s.id);
    if (top) out[top.id] = isAlcove(top) ? roomColor(base, 0, 'alcove') : base;
    const kids = rooms.filter((r) => r.sectionId === s.id && r.depth === 2);
    const ordered = [
      ...kids.filter((r) => !isAlcove(r)).sort((a, b) => (a.routeIndex < 0) - (b.routeIndex < 0) || a.routeIndex - b.routeIndex || b.area - a.area),
      ...kids.filter(isAlcove).sort((a, b) => b.value - a.value),
    ];
    const done = [];
    for (const r of ordered) {
      const kind = isAlcove(r) ? 'alcove' : 'room';
      const hostOf = (x) => x.hostId ?? byId.get(x.parentId)?.hostId;
      const nb = done.filter((d) => touches(d, r) || hostOf(r) === d.id).map((d) => out[d.id]);
      let best = null;
      for (let v = 0; v < STEPS.length; v++) {
        const c = roomColor(base, v, kind);
        const m = nb.length ? Math.min(...nb.map((x) => deltaE(x, c))) : Infinity;
        if (m >= MIN_NEIGHBOR_DE) { best = c; break; }
        if (!best || m > best.m) best = { c, m };
      }
      out[r.id] = typeof best === 'string' ? best : best.c;
      done.push(r);
    }
  }
  for (const r of rooms) if (!out[r.id]) out[r.id] = sec[r.sectionId] ?? sectionColor(r.sectionId, 0);
  return { sections: sec, rooms: out };
}

// ---------------------------------------------------------------- sRGB <-> OKLCH
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function hexToRgb(hex) {
  if (!/^#?[0-9a-f]{6}$/i.test(hex)) throw new Error(`色の形式が不正: ${hex}`);
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}
export function rgbToHex(rgb) {
  return '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
}
function linToOklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function oklabToLin([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
export function hexToOklch(hex) {
  const [L, a, b] = linToOklab(hexToRgb(hex).map(toLin));
  return { l: L, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}
/** sRGB の色域に入らないときは彩度を下げて入れる。 */
export function oklchToHex({ l, c, h }) {
  if (![l, c, h].every(Number.isFinite)) throw new Error(`oklchToHex: 不正な値 ${l} ${c} ${h}`);
  l = Math.min(0.99, Math.max(0.05, l));
  const hr = (h * Math.PI) / 180;
  for (let cc = Math.max(0, c); ; cc -= 0.002) {
    const lin = oklabToLin([l, cc * Math.cos(hr), cc * Math.sin(hr)]);
    if (cc <= 0 || lin.every((v) => v >= -1e-4 && v <= 1 + 1e-4)) return rgbToHex(lin.map((v) => toGam(Math.min(1, Math.max(0, v)))));
  }
}
/** OKLab の色差 ×100（dataviz の検査と同じ尺度）。 */
export function deltaE(hex1, hex2) {
  const p = linToOklab(hexToRgb(hex1).map(toLin)), q = linToOklab(hexToRgb(hex2).map(toLin));
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
