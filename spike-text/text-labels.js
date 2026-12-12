// 壁面・床の文字を troika-three-text で出すための薄いヘルパー。
// importmap で 'three' と 'troika-three-text' が解決できることが前提。
import { Text, preloadFont, configureTextBuilder } from 'troika-three-text';

export const FONT_URL = new URL('./fonts/WalkSansJP-Bold.subset.woff', import.meta.url).href;

/** 最初に1回だけ。Text を作る前に呼ぶこと（作った後だと無視される）。 */
export function setupTroika({ sdfGlyphSize = 128 } = {}) {
  configureTextBuilder({
    sdfGlyphSize,
    // font を必ず指定するので通常は使われないが、読込失敗時に Google Fonts(CDN) へ
    // 取りに行かないよう、既定フォントも同じ自前ファイルにしておく。
    defaultFontURL: FONT_URL,
    // useWorker: false, // CSP が厳しい環境のみ。GitHub Pages では不要。
  });
}

/** 使う全文字のSDFを先に作っておく（初回表示の引っかかりを避ける）。 */
export function preloadGlyphs(characters, sdfGlyphSize = 128) {
  return new Promise((resolve) =>
    preloadFont({ font: FONT_URL, characters, sdfGlyphSize }, resolve));
}

/**
 * 壁面ラベル。壁の面に貼る。
 * position: 文字ブロックの中心(ワールド座標)。rotationY: 壁の法線方向を向かせる角度。
 * 例) 北壁(z=0)の内側(+z側)を向く面: rotationY = 0 / 西壁の内側(+x向き): Math.PI/2
 */
export function createWallLabel({ text, position, rotationY = 0, fontSize = 1,
  maxWidth = Infinity, color = 0x111111, outline = true, textAlign = 'center' }) {
  const t = new Text();
  t.text = text;
  t.font = FONT_URL;
  t.fontSize = fontSize;
  t.maxWidth = maxWidth;
  t.overflowWrap = 'break-word'; // 日本語は空白が無いので、幅を超えたら字単位で折る
  t.lineHeight = 1.25;
  t.textAlign = textAlign;
  t.anchorX = 'center';
  t.anchorY = 'middle';
  t.color = color;
  if (outline) { // 背景色が変わっても読めるように薄い縁取り
    t.outlineWidth = '4%';
    t.outlineColor = 0xffffff;
    t.outlineOpacity = 0.9;
  }
  t.depthOffset = -1; // 壁との Z ファイトを避ける
  t.position.copy(position);
  t.rotation.y = rotationY;
  t.userData.kind = 'wall';
  return t;
}

/** 床ラベル。真上から見て読める向き（文字の上=北=-Z）で床に寝かせる。 */
export function createFloorLabel({ text, position, fontSize = 2, maxWidth = Infinity,
  color = 0x222222, rotationZ = 0 }) {
  const t = new Text();
  t.text = text;
  t.font = FONT_URL;
  t.fontSize = fontSize;
  t.maxWidth = maxWidth;
  t.overflowWrap = 'break-word';
  t.lineHeight = 1.25;
  t.textAlign = 'center';
  t.anchorX = 'center';
  t.anchorY = 'middle';
  t.color = color;
  t.depthOffset = -1;
  t.rotation.x = -Math.PI / 2; // 文字の上方向 +Y を -Z（北）へ
  t.rotation.z = rotationZ;    // 部屋が縦長なら Math.PI/2 などで回す
  t.position.copy(position);
  t.position.y = 0.02;
  t.userData.kind = 'floor';
  return t;
}

/** sync() を Promise 化。 */
export function syncText(t) {
  return new Promise((resolve, reject) => t.sync((err) => (err ? reject(err) : resolve(t))));
}
