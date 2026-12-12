// 3D空間の文字（壁・床・くぼみ）。場面モデルから配置を決め（layout.js）、troika-three-text（SDF）でメッシュにする。
// 空間側から呼ぶのは3つだけ：
//   const labels = createLabels(model, opts);   // 作る（同期。group を stage.root に add する）
//   await labels.ready;                          // 準備完了を待つ（SDFの生成まで終わる。最初のフレームの前に）
//   labels.dispose();                            // 破棄
// 濃さは labels.setOpacity(0..1)（0 で非表示）。importmap に 'three' と 'troika-three-text' が要る（notes/labels-integration.md）。
import * as THREE from 'three';
import { Text, preloadFont, configureTextBuilder } from 'troika-three-text';
import { layoutLabels } from './layout.js';
import { FONT_CHARS } from './metrics.js';

export const FONT_URL = new URL('../../../fonts/WalkSansJP-Bold.subset.woff', import.meta.url).href;
const COLORS = { wall: 0x1b2430, floor: 0x1b2430 };
let configured = false;
function setup(sdfGlyphSize) {
  if (configured) return;
  configured = true;
  // font を必ず指定するので通常は使われないが、読み込み失敗時に CDN へ取りに行かないよう既定も自前にする
  configureTextBuilder({ sdfGlyphSize, defaultFontURL: FONT_URL });
}

const known = new Set(FONT_CHARS);
/** フォントにない文字は troika が CDN へ取りに行くので、'?' に置き換える（警告つき）。 */
function sanitize(s, warn) {
  let out = '';
  for (const ch of s) {
    if (ch === '\n' || known.has(ch)) out += ch; else { warn(ch); out += '?'; }
  }
  return out;
}

/**
 * @param model  場面モデル
 * @param opts   { priorityRooms?, extraViewpoints?（layout.js）, sdfGlyphSize = 128, opacity = 1, filter?: (spec) => boolean }
 * @returns { group, specs, report, ready, setOpacity(v), getOpacity(), dispose() }
 */
export function createLabels(model, opts = {}) {
  const sdf = opts.sdfGlyphSize ?? 128;
  setup(sdf);
  const { labels, report } = layoutLabels(model, opts);
  const specs = opts.filter ? labels.filter(opts.filter) : labels;
  const group = new THREE.Group();
  group.name = 'labels';
  const texts = [];
  const missing = new Set();
  let opacity = 1;

  for (const spec of specs) {
    const g = new THREE.Group();
    g.name = spec.id;
    g.position.set(...spec.position);
    if (spec.kind === 'wall') {
      g.rotation.y = Math.atan2(spec.normal[0], spec.normal[1]);
    } else {
      // 文字の右 = (-uz, ux)、上 = up、面の向き = +y（真上から見て上が up の向きに読める）
      const [ux, uz] = spec.up;
      const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(-uz, 0, ux), new THREE.Vector3(ux, 0, uz), new THREE.Vector3(0, 1, 0));
      g.quaternion.setFromRotationMatrix(m);
      if (spec.stretch && spec.stretch !== 1) g.scale.set(1, spec.stretch, 1); // 文字の上の向きに引き伸ばす
    }
    for (const part of spec.parts) {
      const t = new Text();
      t.text = sanitize(part.text, (c) => missing.add(c));
      t.font = FONT_URL;
      t.fontSize = part.fontSize;
      t.lineHeight = part.lineHeight;
      t.textAlign = 'center';
      t.anchorX = 'center';
      t.anchorY = 'middle';
      t.color = COLORS[spec.kind];
      t.outlineWidth = '5%';
      t.outlineColor = 0xffffff;
      t.outlineOpacity = 0.85;
      t.depthOffset = -1;
      t.position.set(0, part.v, 0);
      t.userData.baseOutline = 0.85;
      g.add(t);
      texts.push(t);
    }
    g.userData.spec = spec;
    group.add(g);
  }
  if (missing.size) console.warn(`[labels] フォントにない文字を '?' に置き換えました: ${[...missing].join('')}（tools/font で作り直してください）`);

  const ready = (async () => {
    const chars = [...new Set(specs.flatMap((s) => s.parts.map((p) => p.text)).join('') )].filter((c) => c !== '\n' && known.has(c)).join('');
    await new Promise((res) => preloadFont({ font: FONT_URL, characters: chars, sdfGlyphSize: sdf }, res));
    await Promise.all(texts.map((t) => new Promise((res, rej) => t.sync((e) => (e ? rej(e) : res())))));
    api.setOpacity(opacity);
    return api;
  })();

  const api = {
    group, specs, report, ready, texts,
    setOpacity(v) {
      opacity = Math.max(0, Math.min(1, v));
      group.visible = opacity > 0;
      for (const t of texts) { t.fillOpacity = opacity; t.outlineOpacity = t.userData.baseOutline * opacity; }
    },
    getOpacity: () => opacity,
    dispose() {
      for (const t of texts) t.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
  return api;
}
