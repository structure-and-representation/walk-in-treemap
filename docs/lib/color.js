// 色の計算（sRGB ⇔ OKLCH、色差、明るさの差）。three に依存しない純関数。立方体の版（js/colors.js）と平屋の版（flat/js/palette.js）で共通。
// 色はすべて sRGB の16進文字列で持ち、計算は OKLCH（sRGB から換算）で行って sRGB に戻す（R001-04）。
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
/** 相対輝度（WCAG）。rgb は sRGB の 0〜1 */
export function relLuminance(rgb) {
  const [r, g, b] = rgb.map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** 明るさの差（WCAG のコントラスト比、1〜21） */
export function contrastRatio(rgbA, rgbB) {
  const a = relLuminance(rgbA), b = relLuminance(rgbB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
