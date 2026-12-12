// 立方体の版の色の表（1か所にまとめる）。部屋・ハッチの縁・1兆円の枠・外から見た全体像・画面のパネルの色は、すべてここから取る。
// 平屋の版（flat/js/palette.js）の色とは別（あちらは変えない）。
//
// 暗さ（作者の指示 2026-12-12）：13区分の色は、明るいパステル調ではなく、明度を下げた深い色。光（A+B）と合わせて、
// 空間全体を暗くする。暗さの段は DARK_LEVEL の1つの値で切り替える（URL の ?dark=0|1 で上書きできる。比較画像用）：
//   0 = 基準の暗さ：深い色 ＋ A+B の光。ハッチの光には届く範囲と強さの上限をかけ、部屋の広さによらず「暗い部屋の中で、ハッチのまわりだけが光る」見た目にする
//   1 = はっきり暗い（既定）：区分の色の明度をもう一段下げ、天井の光（A）・どこにでも届く明るさ・隣の部屋の明るさ・かすみを大きく弱める。
//       ハッチのない隅はほぼ闇に沈み、ハッチの光と文字・目盛り・1兆円の枠だけが浮かぶ。ハッチの漏れ光（B）は弱めない
import { hexToOklch, oklchToHex, deltaE, hexToRgb, contrastRatio } from '../lib/color.js';

export const DARK_LEVEL_DEFAULT = 1;
const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('dark') : null;
export const DARK_LEVEL = q === '0' || q === '1' ? Number(q) : DARK_LEVEL_DEFAULT;

/**
 * 段ごとの値：
 *   dl 区分の色の明度のずれ、top 天井の光（A）の強さ、amb どこにでも届く弱い明るさ（隅が真っ黒にならないように）、
 *   roomKMin 小さい部屋で amb と天井の光を弱める下限の係数（room.js の roomLightK。大きい部屋は 1）、neighbor 隣の部屋の明るさ、
 *   topMin 天井の光は「天井から何 m 下か」で弱まるが、この距離より近くても明るくならない（小さい部屋の壁・床が天井に近すぎて明るくなるのを防ぐ）、
 *   cap ハッチの光の合計の上限（明るさ。1つの光源がほぼ最大のときの値に近い）、reach ハッチの光が届く範囲（m。これを超えるとゼロ）、
 *   haze かすみの色の強さの倍率、grid 暗い所での目盛りの線の自己発光、unit 1兆円の枠の線の濃さ（不透明度）
 */
export const LEVELS = [
  { dl: -0.03, top: 1.0, amb: 0.30, roomKMin: 0.2, neighbor: 0.15, topMin: 12, cap: 0.45, reach: 2.6, haze: 1.0, grid: 0.025, unit: 0.85 },
  { dl: -0.06, top: 0.3, amb: 0.08, roomKMin: 0.06, neighbor: 0.04, topMin: 14, cap: 0.4, reach: 2.6, haze: 0.35, grid: 0.04, unit: 0.8 },
];
export const LEVEL = LEVELS[DARK_LEVEL];

// 13区分の基調色（OKLCH。段0の値）。色相は平屋の版とおおむね同じ（±30°以内）。明度は 0.34〜0.57（黄〜緑〜青緑は明るく見えるので 0.50 まで）（平屋の版は 0.71〜0.90。段0・1 ではさらに dl だけ下がる）、彩度を上げた深い色。2026-12-12 に全体を一段暗くし直した（明るい色を 0.62→0.57（黄〜緑は 0.50）へ、予備費は灰色から暗い灰へ）。
// 隣り合う区分の差が大きくなるよう、明度と彩度を探して決めた（tools/cube/check_colors.mjs で検査）。
// 空間で隣り合う区分の色の差は tools/cube/check_colors.mjs で検査する（OKLab の ΔE×100）。
const SECTION_OKLCH = {
  社会保障関係費: { l: 0.570, c: 0.160, h: 252 },     // 青
  文教及び科学振興費: { l: 0.570, c: 0.146, h: 322 }, // 桃
  国債費: { l: 0.570, c: 0.148, h: 32 },              // 橙
  恩給関係費: { l: 0.380, c: 0.113, h: 86 },          // 杏（暗い黄土）
  地方交付税交付金等: { l: 0.476, c: 0.143, h: 311 }, // 紫
  防衛関係費: { l: 0.375, c: 0.146, h: 143 },         // 緑
  公共事業関係費: { l: 0.408, c: 0.111, h: 241 },     // 青緑
  経済協力費: { l: 0.500, c: 0.136, h: 71 },          // 黄土
  中小企業対策費: { l: 0.500, c: 0.099, h: 203 },     // 薄緑
  エネルギー対策費: { l: 0.441, c: 0.150, h: 27 },    // 朱
  食料安定供給関係費: { l: 0.500, c: 0.153, h: 131 }, // 黄緑
  その他の事項経費: { l: 0.440, c: 0.141, h: 350 },   // 藤
  予備費: { l: 0.34, c: 0.050, h: 0 },               // 暗い灰（わずかに赤みのある暗灰。ほかの区分と同じ程度の暗さ）
};
const FALLBACK = { l: 0.55, c: 0.10 };
// 同じ区分の部屋の明度の段（OKLCH の L の差）
const STEPS = [0, 0.045, -0.04, 0.075, -0.07, 0.025, -0.02, 0.06, -0.055];

const cache = new Map();
/** 区分の基調色（いまの暗さの段） */
export function sectionColor(name, index = 0) {
  const k = `${name}|${index}`;
  if (cache.has(k)) return cache.get(k);
  const o = SECTION_OKLCH[name] ?? { ...FALLBACK, h: (index * 137.508) % 360 };
  const hex = oklchToHex({ l: o.l + LEVEL.dl, c: o.c, h: o.h });
  cache.set(k, hex);
  return hex;
}
/** 段0（計画どおり）と段1 の基調色の表（検査・比較用） */
export function sectionTable(level = DARK_LEVEL) {
  const out = {};
  for (const [name, o] of Object.entries(SECTION_OKLCH)) out[name] = oklchToHex({ l: o.l + LEVELS[level].dl, c: o.c, h: o.h });
  return out;
}
/** 同じ区分の部屋の色（明度を少しずつ変える） */
export function roomColor(base, variant = 0) {
  const o = hexToOklch(base);
  return oklchToHex({ l: o.l + STEPS[variant % STEPS.length], c: o.c, h: o.h });
}
/** 明度・彩度をずらした色 */
export const shade = (hex, dl, dc = 0) => { const o = hexToOklch(hex); return oklchToHex({ l: o.l + dl, c: Math.max(0, o.c + dc), h: o.h }); };

/** 部屋の色の表：部屋 id → 色 */
export function roomColors(L) {
  const out = {};
  for (const r of L.rooms) {
    const base = sectionColor(r.sectionName, L.sections.find((s) => s.id === r.sectionId).index);
    out[r.id] = roomColor(base, r.variant % 4);
  }
  return out;
}

/** 面ごとの色（床・天井・壁）。部屋の基調色から */
export function faceColors(base) {
  return { floor: shade(base, -0.15), ceiling: shade(base, 0.06, -0.01), wallX: shade(base, -0.01), wallZ: shade(base, -0.06) };
}

// ---------------------------------------------------------------- 空間の中の固定の色
export const SPACE = {
  background: 0x07090d,          // 部屋の中の背景（ハッチの向こうの、描かない部屋）
  textDark: 0x10141b,            // 明るい面の上の文字
  textDarkOutline: 0xffffff,
  textLight: 0xf3f1ea,           // 暗い面の上の文字
  textLightOutline: 0x05070a,
  unit: 0xf6f1e2,                // 外から見た全体像の、予備費の点線の立方体の色（部屋の中の枠は部屋の色を明るくした色：room.js の unitColorOf）
  passRing: '#ff5a36',           // 通ったハッチの帯（外から見た道筋と同じ色）
  highlight: 0xffd23f,           // 選んだハッチ
  hatchInner: '#1a1e26',         // 別の区分へのハッチの内枠
  hatchWhite: '#e9e6dc',         // 別の区分へのハッチの外枠
  visitedGray: 0x8f949e,         // 訪れた部屋へのハッチの縁（灰色に寄せる先）
};
// 外から見た全体像
export const OUTSIDE = {
  background: 0x0b0e13,
  edge: 0x9aa6b8,                // 箱の輪郭
  whole: 0xd7dde6,               // 全体の立方体の輪郭
  current: 0xff5a36,
  path: 0xff5a36,
  label: 0xf1f3f6, labelOutline: 0x05070a,
  unvisited: 0.14, visited: 0.62, currentOpacity: 0.88, // 箱の不透明度
};

/** 明るさの差の検査に使う：sRGB の 0〜1 */
export const rgbOf = (hex) => (typeof hex === 'number' ? [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => v / 255) : hexToRgb(hex));
export { deltaE, contrastRatio };
