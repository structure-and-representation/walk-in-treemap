// 3D空間の文字（troika-three-text の SDF）。共有のフォント（docs/fonts/、作り方は tools/font/make-font.sh）。
// 文字の幅は見積もり（全角 1em、半角 0.55em）。配置の判定に使うだけなので、少し大きめに見積もる。
import * as THREE from 'three';
import { Text, preloadFont, configureTextBuilder } from 'troika-three-text';
import { lineOptions, charWrap } from '../lib/text/breaks.js';
import { FONT_CHARS } from './fontChars.js';

export const FONT_URL = new URL('../fonts/WalkSansJP-Bold.subset.woff', import.meta.url).href;
configureTextBuilder({ sdfGlyphSize: 64, defaultFontURL: FONT_URL });

const known = new Set(FONT_CHARS);
const missing = new Set();
function sanitize(s) {
  let out = '';
  for (const ch of s) {
    if (ch === '\n' || known.has(ch)) out += ch; else { missing.add(ch); out += '?'; }
  }
  return out;
}
export function reportMissing() {
  if (missing.size) console.warn(`[cube] フォントにない文字を '?' に置き換えました: ${[...missing].join('')}（tools/cube/make-font.sh で作り直してください）`);
  return [...missing];
}

/** 1字の幅（em）の見積もり */
export function charEm(c) {
  if (/[0-9]/.test(c)) return 0.58;
  if (/[.,:;]/.test(c)) return 0.3;
  if (/[ -~]/.test(c)) return 0.6;
  return 1.0;
}
export const widthEm = (s) => [...s].reduce((a, c) => a + charEm(c), 0);

/** 名前を、1行 maxEm 以内で文節の切れ目で折る（breaks.js）。行の配列を返す。 */
export function wrapName(name, maxEm, maxLines = 4) {
  if (widthEm(name) <= maxEm) return [name];
  const opts = lineOptions(name, widthEm, maxLines);
  const fit = opts.find((o) => o.width <= maxEm);
  if (fit) return fit.lines;
  const last = opts[opts.length - 1]?.lines ?? [name];
  return last.flatMap((l) => (widthEm(l) > maxEm ? charWrap(l, widthEm, maxEm) : [l]));
}

const pending = new Set();
const syncListeners = new Set();
/** 文字の準備ができるたびに呼ぶ（描き直しの合図。何も変わらないときは描かないので） */
export function onTextSynced(f) { syncListeners.add(f); return () => syncListeners.delete(f); }
/** いま準備中の文字の数 */
export const pendingTexts = () => pending.size;
/** 作った文字の準備（レイアウトとSDF）がすべて終わるまで待つ */
export async function textsReady() {
  while (pending.size) await Promise.all([...pending]);
}
let fontLoaded = null;
export function loadFont() {
  fontLoaded ??= new Promise((res) => preloadFont({ font: FONT_URL, characters: FONT_CHARS, sdfGlyphSize: 64 }, res));
  return fontLoaded;
}

/**
 * @param o { text, size, color, outline (色 or null), outlineWidth, align, anchorX, anchorY, lineHeight, opacity, depthTest, renderOrder }
 */
export function makeText(o) {
  const t = new Text();
  t.text = sanitize(o.text);
  t.font = FONT_URL;
  t.fontSize = o.size;
  t.lineHeight = o.lineHeight ?? 1.2;
  t.textAlign = o.align ?? 'center';
  t.anchorX = o.anchorX ?? 'center';
  t.anchorY = o.anchorY ?? 'middle';
  t.color = o.color ?? 0x1b2430;
  if (o.outline !== null) {
    t.outlineWidth = o.outlineWidth ?? '6%';
    t.outlineColor = o.outline ?? 0xffffff;
    t.outlineOpacity = o.outlineOpacity ?? 0.8;
  }
  if (o.opacity != null) t.fillOpacity = o.opacity;
  t.depthOffset = o.depthOffset ?? -2;
  // 裏からは見えないようにする（開口や見通せる仕切り越しに、向こうの部屋の文字が裏返しに見えないように）。
  // troika の Text には side の指定がなく、材質の side で決まる
  { const side = o.side ?? THREE.FrontSide; const m = t.material; for (const x of Array.isArray(m) ? m : [m]) x.side = side; }
  if (o.renderOrder != null) t.renderOrder = o.renderOrder;
  if (o.depthTest === false) {
    t.material.depthTest = false;
    t.material.depthWrite = false;
  }
  // 準備ができたら（あとで大きさ・文字を変えて作り直したときも）描き直しの合図を出す
  t.addEventListener('synccomplete', () => { for (const f of syncListeners) f(t); });
  const p = new Promise((res) => t.sync(res)).then(() => { pending.delete(p); });
  pending.add(p);
  t.userData.synced = p;
  return t;
}

/**
 * 面の上に文字を置くための Group。right・up は面の中の向き（ワールド座標の単位ベクトル）、normal は読む側（部屋の内側）。
 */
export function placeOnFace(obj, pos, right, up, normal) {
  const g = new THREE.Group();
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...up), new THREE.Vector3(...normal));
  g.quaternion.setFromRotationMatrix(m);
  g.position.set(...pos);
  g.add(obj);
  return g;
}
