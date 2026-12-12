# walk-in-treemap：日本語の文字を3D空間に出す方式の比較と推奨

作成日: 2026-12-12 / 対象: three.js r187、ビルド工程なし（GitHub Pages）、PC・スマホ

この文書の数値には3種類ある。**【出典】**＝URL先の記述、**【実測】**＝`spike-text/` で測った値（ソフトウェアWebGLのChromiumで測定）、**【計算】**＝実測や出典から算出した値。出典も実測もない推測は「推測」「未検証」と明記した。

---

## 1. 結論

| 用途 | 推奨方式 | 一言の理由 |
|---|---|---|
| 壁面の文字（費目名・金額） | **troika-three-text**（SDF、サブセット化したNoto Sans JP Boldの`.woff`） | 遠近・斜めでも輪郭が崩れにくく、WebGLの深度バッファに入るので壁の遮蔽が自然に効く。ビルド不要で同梱でき、MIT、2026-11-25に最新版が出ている |
| 床の文字（真上からの俯瞰） | **troika-three-text**（壁面と同じ部品。床に寝かせるだけ） | 壁面と同じフォント・同じSDFアトラスを共有できる。追加コストは文字ごとのメッシュ1つ |
| 画面下の字幕 | **HTML要素の重ね表示**（`role="status"`、システム日本語フォント、rem基準の文字サイズ） | 文字の鮮明さ、スクリーンリーダー、ブラウザの文字サイズ設定、日本語の折り返しをブラウザに任せられる |

不採用とした方式（Canvas 2Dテクスチャ、CSS2D/CSS3DRenderer、TextGeometry、MSDF系）の理由は「2. 比較表」と「3. 実測」に書いた。

---

## 2. 比較表

観点: ①日本語・フォント ②遠近・斜めの鮮明さ ③壁による遮蔽 ④描画負荷 ⑤ビルドなし同梱 ⑥ライセンス ⑦保守状況

### 2.1 troika-three-text（SDF）

| 観点 | 内容 |
|---|---|
| ① | `font`に渡せる形式は`.ttf` `.otf` `.woff`で、**`.woff2`は非対応**。`font`を指定しない場合の既定はGoogle Fonts CDNのRoboto【出典: [README](https://github.com/protectwise/troika/tree/master/packages/troika-three-text)（インストールした0.54.0のREADMEで確認）】。フォントに無い文字はunicode-font-resolverがCDN（jsDelivr）から取得して補う。自前ホストは全データで約300MBと書かれている【出典: 同README「Unicode Fallback Fonts」】。サブセットした自前フォントは44KB（417字）【実測】。**CJKの禁則・文節折り返しは無い**: 折り返しは空白か`overflowWrap:'break-word'`（字単位）のみ【インストール済み0.54.0の`src/Typesetter.js`を読んで確認】 |
| ② | SDF（符号付き距離場）を各文字のクアッドに貼る。`sdfGlyphSize`の既定は64、大きいほど角や細線が保たれるがメモリが増える【出典: README】。この作品の距離・角度で測ると、近距離〜28m、真横近くからでも読めた【実測。`out/near.png` `out/far.png` `out/oblique.png`】 |
| ③ | 通常のMeshなので深度テストが効く。壁の裏側に置いた文字は壁越しに見えなかった【実測。`out/occluded.png`、対照の`out/control.png`では裏側から見えた】。壁面に重ねる際のZファイト対策として`depthOffset`がある【出典: README】 |
| ④ | 縁取りなしなら1文字列＝1ドローコール、縁取り（`outlineWidth`）ありだと1文字列あたり2回描かれる【実測: 9文字列のうち縁取り付き5本で、描画コールが9→14】。60文字列でも60〜120コール程度【計算】。SDF生成はWebGLでメインスレッド上に時間分割して行い、失敗するとワーカー内のJSに切り替わる【インストール済み0.54.0の`src/SDFGenerator.js`】。SDFアトラスは417字・`sdfGlyphSize`128で2048×1024、RGBAなので約8MB（64なら2048×256で約2MB、256なら2048×4096で約32MB）【実測、サイズ×4Bで計算】。全417字のSDF生成は362ms（ソフトウェアGL）【実測】。テキスト処理はWeb Workerで行う【出典: README「Handling Asynchronous Updates」】 |
| ⑤ | 可能。`import`の相手がthree・troika-three-utils・troika-worker-utils・webgl-sdf-generator・bidi-jsの5つで、importmapに並べればよい。troika一式は約274KB（gzip約83KB）【実測】 |
| ⑥ | MIT【出典: [npm](https://www.npmjs.com/package/troika-three-text)、同梱の`LICENSE`】。依存も全てMIT（bidi-js、webgl-sdf-generator、troika-*） |
| ⑦ | 2025-04-02に0.52.4、2026-07-24に0.53.0、2026-11-02に0.53.1、2026-11-25に0.54.0【出典: npmレジストリの公開日時（`npm view troika-three-text time`）。[リポジトリ](https://github.com/protectwise/troika)】。peerDependencyは`three >=0.125.0`。three r187で動作した【実測】 |

### 2.2 Canvas 2Dで描いた文字をテクスチャにする

| 観点 | 内容 |
|---|---|
| ① | ブラウザの文字描画なので、`FontFace`で読み込んだ**woff2**のサブセット（417字で約40KB）が使える【実測: woff2 39.7KB】。システムフォントでも描ける |
| ② | 解像度が固定。ミップマップと異方性フィルタを使う【出典: [CanvasTexture](https://threejs.org/docs/pages/CanvasTexture.html)、[Texture](https://threejs.org/docs/pages/Texture.html)】。同じ位置・同じ大きさの比較（256px/em、ミップマップあり、異方性8）では、19m離れた所でtroikaより細く灰色に見えた【実測。`out/compareFar.png`。縁取りの設定が完全には同一でないため、厳密な比較ではない】 |
| ③ | 通常のMeshなので効く |
| ④ | 文字列ごとにテクスチャが要る。7文字の見出し1枚が約1843×358px。60枚で**約230MB**になる【計算: 1843×358×4B×4/3（ミップ）≒3.5MB×60。平均8字を想定】。iOS Safariには2Dキャンバスの合計メモリ上限があり、iOS 15で384MBと報告されている【出典: [pqina](https://www.pqina.nl/blog/total-canvas-memory-use-exceeds-the-maximum-limit/)】。1枚のキャンバスの上限は、iOSで8192×8192に引き上げられた【出典: [WebKit Bug 271002](https://bugs.webkit.org/show_bug.cgi?id=271002)】。22字の長い費目名は256px/emだと約5600px幅になり、分割が要る【計算】 |
| ⑤ | 可能（three本体だけ） |
| ⑥ | フォント以外の依存なし |
| ⑦ | three.js本体の機能 |

### 2.3 CSS2DRenderer / CSS3DRenderer

| 観点 | 内容 |
|---|---|
| ① | ブラウザの描画なので、システムの日本語フォントで読める。Webフォントも不要 |
| ② | CSS2DRendererは平行移動と2D回転のみ（常に画面に正対する）【出典: [CSS2DRenderer](https://threejs.org/docs/pages/CSS2DRenderer.html.md)】。壁に貼りつけて斜めに見せるにはCSS3DRendererが要るが、**マテリアルとジオメトリは使えず、ブラウザのズームは100%のみ対応**【出典: [CSS3DRenderer](https://threejs.org/docs/pages/CSS3DRenderer.html)】 |
| ③ | **効かない**。CSS3DRendererは「occlusionができない。DOM要素がWebGLの深度バッファの外にあるから」と、pmndrs（react-three-fiber）の開発者drcmdaが回答している【出典: [three.js forum](https://discourse.threejs.org/t/occlusion-errors-with-css3drenderer-and-webgl/65570)】。CSS2DRendererは距離順に`zIndex`を付けるだけで、DOM要素同士の前後しか扱わない【インストール済みthree 0.187.0の`examples/jsm/renderers/CSS2DRenderer.js`を読んで確認】。この作品は壁だらけの屋内なので、隣の部屋の文字が壁越しに見える |
| ④ | 文字列60個ぶんのDOM要素に毎フレーム変形をかける。実測はしていない（未検証） |
| ⑤ | 可能（three/addonsを同梱） |
| ⑥ | MIT（three.js本体） |
| ⑦ | three.js本体と同時に更新。ただしiOSで3D変換した要素の描画が欠けた報告がある【出典: [three.js forum](https://discourse.threejs.org/t/css3drenderer-ios-css3drender-partially-render-fiddle-provided/59211)】 |

### 2.4 TextGeometry（typeface.json）

| 観点 | 内容 |
|---|---|
| ① | フォントは`typeface.json`形式。TTFから[facetype.js](https://gero3.github.io/facetype.js/)で変換する【出典: [TextGeometry](https://threejs.org/docs/pages/TextGeometry.html)、[FontLoader](https://threejs.org/docs/pages/FontLoader.html)】。サブセット済み417字のtypeface.jsonは**192KB（gzip 70KB）**【実測。`tools/to-typeface.py`で変換】 |
| ② | 実体のあるメッシュ（押し出し）。「社会保障関係費」で`curveSegments`2/4/8のとき1,760/2,528/4,064三角形【実測】。MSAAの効くこの環境では`out/compare*.png`の下段のとおり鮮明。ミップマップがないので、遠方や移動中のちらつきは**未検証**（推測としては出やすい方式） |
| ③ | 通常のMeshなので効く |
| ④ | 60文字列で15〜25万三角形程度【計算: 最長の22字で約7,000（curveSegments=4）、平均を3,000とした】。GPU負荷は軽いが、頂点データがSDFより重い。生成は1文字列あたり数十ms以内【実測】 |
| ⑤ | 可能（`three/addons/geometries/TextGeometry.js`と`loaders/FontLoader.js`を同梱） |
| ⑥ | MIT（three.js本体） |
| ⑦ | three.js本体と同時に更新 |

### 2.5 その他

| 方式 | 評価 |
|---|---|
| MSDF（three-msdf-text-utils、three-bmfont-text、three-mesh-ui） | フォントのアトラス画像とJSONを`msdf-bmfont-xml`等で**事前生成**する必要がある【出典: [three-msdf-text-utils](https://www.npmjs.com/package/three-msdf-text-utils)】。three-msdf-text-utilsはISC、1.5.0（2026-03-12更新）、msdf-bmfont-xmlはMIT、2.8.0（2025-08-25更新）【npmレジストリ。[msdf-bmfont-xml](https://www.npmjs.com/package/msdf-bmfont-xml)】。three-bmfont-textは3.0.1が2022年、three-mesh-uiは6.5.4が2023年で更新が止まっている【npmレジストリ。[three-bmfont-text](https://www.npmjs.com/package/three-bmfont-text)、[three-mesh-ui](https://github.com/felixmariotto/three-mesh-ui)】。troikaはアトラスを実行時に作るので、事前生成の工程が増えるぶん不利と判断した。CJKでの実測はしていない（未検証） |
| @pmndrs/glyph（旧 pmndrs/text） | pre-release。CJKは「横組みのシェーピングとレイアウトのみ。大規模な文字集合のページングは今後」、three.jsは**`WebGPURenderer`のみ対応で従来の`WebGLRenderer`は非対応**【出典: [pmndrs/text](https://github.com/pmndrs/text)】。この作品には使えない |
| opentype.jsでグリフの輪郭を取り`ShapeGeometry`にする | opentype.js 2.0.1（MIT、2026-12-10更新）【npmレジストリ。[npm](https://www.npmjs.com/package/opentype.js)】。実質TextGeometryの別実装で、TextGeometryと同じ弱点（ミップなし）を持つ見込み。**未検証** |

---

## 3. 実測（確認用ページ）

- 環境: Chromium（Playwright 1.63）、ソフトウェアWebGL（SwiftShader）、1280×720、描画ループなし・1視点1フレーム。GPUのある実機・iOS・Androidでは**未検証**
- 構成: 6m壁の30×20m部屋、2.5m壁の小部屋、仕切り壁（遮蔽テスト）。目線高さ1.6m、FOV 60°
- 外部通信: 全視点で**ゼロ**（フォント・ライブラリとも自前。`shot.py`が検査）。サブセットに無い文字を表示すると、troikaがjsDelivrへ取りに行くことを初回の試行で確認した（後述の懸念2）

| 確認項目 | 結果 | 画像（`spike-text/out/`） |
|---|---|---|
| 壁面の日本語（「社会保障関係費　39兆559億円」） | 表示できた。上段troika、中段Canvas 2D、下段TextGeometry | `near.png`（**日本語が壁に表示されたスクリーンショット**） |
| 斜め（壁沿いからほぼ真横） | troikaは読める | `oblique.png`、`compareObl.png` |
| 遠距離（19m〜28m） | troikaが最も濃く鮮明。Canvas 2D版は細く淡い | `far.png`、`compareFar.png` |
| 小部屋（壁2.5m、文字0.32m） | 約5.5m先で十分に読める | `small.png` |
| 壁による遮蔽 | 壁の裏の文字は見えない（`occluded.png`）、裏側からは見える（`control.png`） | 同左 |
| 真上からの俯瞰（床の文字） | 読める。向きは北上（文字の上=−Z） | `top.png` |
| 字幕（HTML） | 1〜2行で折り返し、文字サイズ1.5倍（`?cap=large`）でも収まる | `near.png`、`cap-large-near.png` |

`sdfGlyphSize`の違い（64/128/256）は、文字が画面で300px級になる接写でも差がわずか（64は「会」の先端がやや丸い）だった。**128を推奨**（メモリ約8MB/417字）。メモリを節約したいなら64（約2MB）。

---

## 4. 用途別の推奨と理由

### 4.1 壁面の文字: troika-three-text

- 遠近・斜め: 数m〜数十mの距離で同じ1つの文字列を使い回す用途に、SDFは向く。
- 遮蔽: 壁だらけの屋内で、他の部屋の文字が透けないことが必須。深度テストで自然に解決できるのはWebGL内の方式（troika、Canvas 2D、TextGeometry）だけで、CSS系は構造上できない。
- フォント: サブセットで44KB。Canvas 2Dより軽いのは、文字列ごとではなく**文字ごと**にアトラスを共有するため。
- 大きさの目安【計算】: 画面で1emが16px以上になる最大距離は d = H·em ÷ (2·tan(FOV/2)·16)。H=画面の高さ(px)、FOV=60°。H=1080、em=1.1mで約64m。H=844（縦持ちスマホ）、em=1.1mで約50m。小部屋の文字0.3mだと、H=1080で約17m、H=844で約14m。広い壁は1.1m、小部屋は0.3m以上を目安にする。
- 長い費目名（22字）は`maxWidth`で字単位に折るか、**意味の切れ目に`\n`を手で入れる**（troikaは文節・禁則を処理しない）。

### 4.2 床の文字: troika-three-text

壁面と同じ部品を`rotation.x = -Math.PI/2`で寝かせる。ファイル・アトラス・ワーカーを共有でき、新しい依存が増えない。部屋が縦長なら`rotation.z`でさらに回す。真上のカメラは`camera.up.set(0,0,-1)`にすると、北が画面の上になる（`out/top.png`）。

### 4.3 字幕: HTML要素の重ね表示

- 文字の鮮明さと日本語の折り返しはブラウザに任せる。`lang="ja"`、`line-break: strict`、`word-break: auto-phrase`（文節で折る）、`text-wrap: balance`を指定する。`auto-phrase`は**Chrome/Edge 119以降のみ**で、Safariは試験版（Technology Preview）、Firefoxは未対応。未対応のブラウザは普通の折り返しになるだけで、害はない【出典: [caniuse](https://caniuse.com/mdn-css_properties_word-break_auto-phrase)、[Chrome Developers](https://developer.chrome.com/blog/css-i18n-features)（`lang="ja"`が必要）、[MDN word-break](https://developer.mozilla.org/docs/Web/CSS/Reference/Properties/word-break)】。
- スクリーンリーダー: `role="status"`は暗黙に`aria-live="polite"`と`aria-atomic="true"`を持つ【出典: [MDN status role](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/status%5Frole)】。互換性のため`aria-live="polite"`も併記する【出典: [MDN ARIA live regions](https://developer.mozilla.org/docs/Web/Accessibility/ARIA/ARIA_Live_Regions)】。字幕の本文は**空のライブ領域を先に置き、後から文字を入れる**（既存の領域の中身を差し替える形にする）。
- canvasの中の文字は読み上げられない。そこで、画面外に置いた`aria-live="polite"`の段落へ「いまいる部屋の費目名と金額」を**部屋が変わったときだけ**入れる（毎フレーム更新は読み上げの妨げになる）。加えて、全費目と金額の一覧（`<table>`か`<ul>`）を視覚的に隠して置くと、3D表示を使えない人にもデータが届く。
- 文字サイズ: `rem`基準にして、ブラウザの文字サイズ設定を効かせる。画面の幅に比例させるのは`vmin`だけに頼らず、`clamp(1rem, .75rem + 1.6vmin, 1.9rem)`のように下限を`rem`で持つ。ビューポート単位だけで文字サイズを決めるとWCAG 1.4.4の失敗例になる。画面内の「A−／A＋」ボタンは、その失敗にならない手段として明記されている【出典: [WCAG F94](https://w3.org/WAI/WCAG21/Techniques/failures/F94.html)、[SC 1.4.4 Resize Text](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html)】。
- 文字色: 本文と背景のコントラスト比は4.5:1以上【出典: [SC 1.4.3 Contrast (Minimum)](https://www.w3.org/wai/wcag22/understanding/contrast-minimum.html)】。白文字＋黒の72%不透明の帯は、背景が真っ白でも約9:1になる【計算】ので、この条件を満たす。
- フォント: 字幕は**システムの日本語フォント**（Hiragino Sans、Yu Gothic UI、Noto Sans JP等）で足りる。Webフォントを配らない分、読み込みが早く、利用者の既定フォント設定にも従う。壁の文字とフォントが違ってよいかは、デザイン判断として矢崎さんに確認してほしい。

---

## 5. 実装例（そのまま組み込める最小構成）

### 5.1 同梱するファイル（実測サイズ）

```
vendor/three/three.module.js        659KB（gzip 130KB）  ※r187は min.js を配布していない
vendor/three/three.core.js         1,475KB（gzip 292KB） ※three.module.js が ./three.core.js を import する
vendor/troika/troika-three-text.esm.js     207KB
vendor/troika/troika-three-utils.esm.js     28KB
vendor/troika/troika-worker-utils.esm.js    13KB
vendor/troika/webgl-sdf-generator.min.js    11KB   ※GitHub Pages の MIME を避けるため .mjs を .js に改名
vendor/troika/bidi.min.js                   12KB   ※同上
fonts/WalkSansJP-Bold.subset.woff           44KB   （417字。本番は文字数に応じて約65〜100KB）
fonts/OFL.txt                                      （同梱必須）
vendor/**/LICENSE*                                 （MITの著作権表示）
```

`npm run vendor`（`spike-text/package.json`）で`node_modules`から`vendor/`へコピーする。three本体の1.4MB超は、あとで`esbuild`などで1回だけ最小化して置き換えるのも手（任意、未実施）。

### 5.2 importmap

```html
<script type="importmap">
{
  "imports": {
    "three": "./vendor/three/three.module.js",
    "troika-three-text": "./vendor/troika/troika-three-text.esm.js",
    "troika-three-utils": "./vendor/troika/troika-three-utils.esm.js",
    "troika-worker-utils": "./vendor/troika/troika-worker-utils.esm.js",
    "webgl-sdf-generator": "./vendor/troika/webgl-sdf-generator.min.js",
    "bidi-js": "./vendor/troika/bidi.min.js"
  }
}
</script>
```

addons（OrbitControlsなど）も使うなら`"three/addons/": "./vendor/three/addons/"`を足す【出典: [three.jsのインストール](https://threejs.org/manual/#installation#addons)】。`<script type="importmap">`は、それを使う`<script type="module">`より前に置く。

### 5.3 壁・床のラベル（`spike-text/text-labels.js`、そのまま使える）

```js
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
```

### 5.4 使い方

```js
import * as THREE from 'three';
import { setupTroika, preloadGlyphs, createWallLabel, createFloorLabel, syncText } from './text-labels.js';

setupTroika({ sdfGlyphSize: 128 });             // 最初に1回。Textを作る前

// 北壁(z=0)の内側に貼る。壁面からは 0.17m（壁の厚さ0.3mの半分 + 0.02m）離す
const name = createWallLabel({ text: '社会保障関係費', position: new THREE.Vector3(8, 4.5, 0.17), fontSize: 1.1 });
const amt  = createWallLabel({ text: '39兆559億円',   position: new THREE.Vector3(8, 3.0, 0.17), fontSize: 0.8 });
// 床（真上から読める向き）
const flo  = createFloorLabel({ text: '社会保障関係費', position: new THREE.Vector3(15, 0, 10), fontSize: 2.2 });
scene.add(name, amt, flo);

// 使う全文字のSDFを先に作り、全ラベルのsyncを待ってから最初のフレームを出す
const chars = [...new Set(allLabelStrings.join(''))].join('');
await preloadGlyphs(chars, 128);
await Promise.all([name, amt, flo].map(syncText));
```

注意点:
- 壁面ラベルは、壁の面から0.01〜0.02m離す。`depthOffset=-1`と併用して、近距離でも30m級の遠距離でもZファイトしなかった（カメラ`near`=0.2、`far`=400）【実測。100m級は未検証】。
- `Text`は`transparent: true`のマテリアルで描かれる【インストール済みの`src/TextDerivedMaterial.js`】ので、不透明な壁・床の**あとに**描かれる。ラベル同士が重なる配置は避ける。
- 文字列を変える・文字サイズを変えるときだけ`sync()`が要る。静止した文字は毎フレームのコストがない。
- 本番では`preserveDrawingBuffer`は不要（確認用ページはスクリーンショットのために付けている）。

### 5.5 字幕（HTML）

```html
<style>
  #caption {
    position: fixed; left: 50%; bottom: max(4vh, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    width: min(92vw, 44em); box-sizing: border-box;
    padding: .5em .9em; border-radius: .4em;
    background: rgba(0,0,0,.72); color: #fff;
    font: 700 calc(var(--caption-scale, 1) * clamp(1rem, .75rem + 1.6vmin, 1.9rem))/1.6
      "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Noto Sans JP", "Noto Sans CJK JP", Meiryo, sans-serif;
    text-align: center; text-wrap: balance; word-break: auto-phrase; line-break: strict;
    pointer-events: none;
  }
  #caption:empty { display: none; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>

<!-- <html lang="ja"> にしておく（auto-phrase に必要） -->
<canvas id="c" role="img" aria-label="令和8年度一般会計歳出のツリーマップ内部の3D表示"></canvas>
<div id="caption" role="status" aria-live="polite" aria-atomic="true"></div>
<p id="room" class="sr-only" aria-live="polite"></p>          <!-- 部屋が変わったときだけ更新 -->
<div class="ui"><button id="smaller">A−</button><button id="larger">A＋</button></div>

<script type="module">
  const cap = document.getElementById('caption');
  const setCaption = (s) => { cap.textContent = s; };          // 台本の1〜2行をそのまま入れる

  // 文字サイズ（0.8〜2.0倍）。次回以降も覚える
  let scale = Number(localStorage.getItem('captionScale') || 1);
  const apply = () => { document.documentElement.style.setProperty('--caption-scale', scale);
                        localStorage.setItem('captionScale', scale); };
  document.getElementById('smaller').onclick = () => { scale = Math.max(.8, scale - .2); apply(); };
  document.getElementById('larger').onclick  = () => { scale = Math.min(2, scale + .2);   apply(); };
  apply();
</script>
```

確認用ページ（`spike-text/index.html`、`main.js`）は上の構成を実際に動かしている。`localStorage`が使えない環境（プライベートブラウズ等）では`try/catch`で囲むこと（未検証）。

---

## 6. 日本語フォント

### 6.1 候補とライセンス

| 候補 | ライセンス | 入手先 | 備考 |
|---|---|---|---|
| **Noto Sans JP**（推奨） | SIL Open Font License 1.1。著作権表示は「Adobe」、**Reserved Font Nameは'Source'**【出典: [OFL.txt（google/fonts）](https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/OFL.txt)、[Sans/LICENSE（notofonts/noto-cjk）](https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/LICENSE)】 | 日本語用サブセットOTFが`Sans/SubsetOTF/JP/`にある【出典: [notofonts/noto-cjk](https://github.com/notofonts/noto-cjk/tree/main/Sans)】。Version 2.004、1ウェイト約4.5〜4.7MB【実測】。google/fontsのバリアブル版は9.6MB【実測】 | 静的なBold（OTF/CFF）を使う。troikaは`.otf`を読める【出典: README】 |
| Noto Serif JP（明朝） | 同上（OFL 1.1） | 同じnoto-cjkリポジトリ | 細い線は`sdfGlyphSize`を上げないと潰れやすい（推測、未検証）。見出しにはゴシックが無難 |

OFLでは、フォントの同梱・再配布・サブセット化ができる。ただし**サブセット化は「改変版」にあたる**ので、(1) 改変版はOFLのまま配る、(2) Reserved Font Name（ここでは'Source'）を改変版の名前に使わない、(3) 著作権・ライセンス情報を残す、を守る。パラメータ指定のサブセットは「機能的に同等」とは見なされず、改変版として扱われる【出典: [OFL: Webfonts and Reserved Font Names](https://openfontlicense.org/webfonts-and-reserved-font-names/)、[OFL-FAQ](https://openfontlicense.org/ofl-faq/)】。`tools/make-subset.py`は、フォント名を`WalkSansJP`へ変え、著作権（nameID 0）・ライセンス（13、14）は残し、`fonts/OFL.txt`を同梱する。なお名前表には「Noto is a trademark of Google Inc.」の記載があり【実測: nameID 7】、これも名前に使わない方針にした。**法的助言ではない**ので、公開前に矢崎さんが最終確認すること。

### 6.2 必要な文字だけに絞る手順

必要な文字 = データ（`data/budget.json`の費目名と金額表記）＋語りの台本＋UIの文言＋基本セット（ASCII、全角数字、ひらがな、カタカナ、よく使う記号、「兆億万千百円年度」）。

```sh
cd spike-text
npm run font:fetch     # Noto Sans JP の Bold/Regular OTF を tools/src-fonts/ に取得（.gitignore済み）
npm run font:chars     # データと台本から使用文字を集める → chars-project.txt
npm run font:subset    # fontTools で .woff にサブセット化 → fonts/WalkSansJP-Bold.subset.woff
npm run font:check     # 足りない文字があれば exit 1（CIに入れる）
```

`font:chars`の中身は`node tools/collect-chars.mjs <JSON/テキスト...> > chars-project.txt`。**入力に台本ファイルを足すのを忘れない**（現在は`data/budget.provisional.json`と`texts.json`だけ）。`--jis1`を付けるとJIS第1水準漢字2,965字を追加でき、文言を後から足しても欠けない保険になる。

`make-subset.py`の中身は[fontTools](https://fonttools.readthedocs.io/en/latest/subset)のSubsetter（`pyftsubset`と同じ）で、ヒンティングとGSUB/GPOS（レイアウト機能）を落とし、`desubroutinize`でCFFを展開する。縦書き・約物の詰めが要れば`--keep-layout`。**WOFF2に書き出すにはPythonの`brotli`が要る**【出典: fontToolsのsubsetドキュメント】が、troikaは`.woff2`を読めない【出典: README】ので、troika用は`.woff`にする。

| 構成 | 文字数 | `.woff` | 備考 |
|---|---|---|---|
| 基本セットだけ | 343 | 32.5KB | 【実測】 |
| 基本＋この確認用の文言（漢字74字を追加） | 417 | 44.3KB | 【実測】。漢字1字あたり約0.16KB |
| 基本＋JIS第1水準 | 約3,300 | 554KB（`.woff2`は491KB） | 【実測】 |
| 本番の見込み（漢字200〜400字） | 600〜800 | 約65〜100KB | 【計算: 32.5KB＋0.16KB×漢字数】 |

別の手段として、Node（npm）だけで済ませたいなら[`subset-font`](https://www.npmjs.com/package/subset-font)（BSD-3-Clause、2.10.0、2026-12-01更新、npmレジストリ）がある。**未検証**。

### 6.3 ウェイトを増やすとき

troikaは1つの`Text`につき1フォント。細い字と太い字を使い分けるなら、別ファイル（`Regular`もサブセットで約44KB）を`font`に渡し、`preloadGlyphs`は`font`ごとに呼ぶ。SDFアトラスはフォントごとに分かれ、メモリが増える。まずはBold1本を推奨する。

---

## 7. 残る懸念

1. **実機が未検証**。確認はソフトウェアWebGLのChromiumだけ。iPhone Safari、Android Chrome、低価格PCのGPUで、(a) SDF生成（troikaはメインスレッドのWebGLでSDFを作る【`src/SDFGenerator.js`】ので、低性能端末で初回に引っかかる可能性）、(b) アトラス8MBのメモリ、(c) 遠景でのちらつき、(d) 描画速度、は未確認。最優先でiPhoneの実機確認が要る。
2. **サブセットに無い文字を表示すると、外部通信が起きる**。troikaは足りない文字をjsDelivrのフォールバックフォントで補う【出典: README「Unicode Fallback Fonts」】。実際、確認用ページの初回の試行では、遮蔽テスト用の文字（「壁」「向」「側」）がサブセットに無く、jsDelivrへの要求（`codepoint-index/…json`、`font-files/sc-…woff`）が出た【実測】。このときは120秒待っても準備完了にならず、同じ状態でやり直すと約4秒で完了した（遅延の原因がCDN取得だったかは未確認）。台本や費目名を変えたら`font:chars`→`font:subset`→`font:check`を必ず通す。この通信を無効にする設定は見当たらず、`unicodeFontsURL`を自前の場所に変えても、取得に失敗すると既定のCDNに戻る【インストール済み0.54.0の`unicode-font-resolver`クライアントのコードで確認】。
3. **日本語の組版はtroikaでは自動にならない**。禁則処理・文節折り返し・縦書きは無い。`maxWidth`＋`overflowWrap:'break-word'`は字単位の折り返しで、行頭に「、」が来ることがある。長い費目名は手で`\n`を入れる前提にする。
4. **字幕の`word-break: auto-phrase`は一部のブラウザのみ**。Firefox、Safari（正式版）では普通の折り返しになる。1〜2行の台本を想定しているので、台本の段階で長さを揃えるのが確実。
5. **スクリーンリーダー対応は仕組みの案まで**。ライブ領域の挙動（特に日本語のVoiceOver/TalkBack、NVDA、PC-Talker）は実機で未検証。部屋が変わるたびに読み上げて煩わしくならないかは、利用者の確認が要る。
6. **three r187は最小化版を配らない**ので、three本体だけで約2.1MB（gzip約420KB）。初回読み込みが気になる場合は、一度だけ最小化して置き換える（未実施）。
7. **フォントの改変版の扱い**は6.1のとおり。公開前に、矢崎さんが`fonts/OFL.txt`の同梱とフォント名の変更を確認すること。
8. Canvas 2DとTextGeometryの比較は、ソフトウェアWebGLの静止画での印象にとどまる。TextGeometryの遠景のちらつきと、Canvas 2Dの鮮明さは、実機で動かして見ないと結論を出せない。troikaで不満が出たときの次善策はTextGeometry（壁の大きな見出しだけ）。
9. `preloadFont`と`sync`の完了前に最初のフレームを出すと、文字が出ないフレームができる。ローディング表示を挟む。

---

## 8. 確認用ページの再現方法

```sh
cd /home/claude/walk-in-treemap/spike-text
npm ci                      # three@0.187.0, troika-three-text@0.54.0
npm run vendor              # node_modules → vendor/
npm run shot                # 全視点のスクリーンショットを out/ に保存（約1分、ソフトウェアWebGL）
npm run shot -- near top    # 視点を指定
```

| ファイル | 役割 |
|---|---|
| `index.html` | importmap、字幕（HTML）、画面外の読み上げ用段落 |
| `main.js` | 確認用シーン。troika、Canvas 2D、TextGeometryを同じ壁に並べる。`window.setView(name)`で1フレーム描画 |
| `text-labels.js` | 壁・床ラベルの部品（本番に持っていく） |
| `shot.py` | Playwright（Python）でChromiumを起動し、視点ごとにPNGを保存。外部通信を検査 |
| `tools/collect-chars.mjs` `make-subset.py` `check-coverage.py` `fetch-font.sh` | フォントのサブセット化（本番に持っていく） |
| `tools/to-typeface.py` `measure-textgeometry.mjs` | TextGeometryの測定用（本番では使わない） |
| `fonts/WalkSansJP-Bold.subset.woff` | 417字のサブセット（44KB） |
| `fonts/WalkSansJP-Bold.typeface.json` | TextGeometry比較用（本番では使わない） |
| `texts.json` | 確認用の文言 |

---

## 9. 出典の一覧

- troika-three-text: [README](https://github.com/protectwise/troika/tree/master/packages/troika-three-text)、[npm](https://www.npmjs.com/package/troika-three-text)、[three.js forum](https://discourse.threejs.org/t/troika-3d-text-library-for-sdf-text-rendering/15111)
- three.js: [CSS2DRenderer](https://threejs.org/docs/pages/CSS2DRenderer.html.md)、[CSS3DRenderer](https://threejs.org/docs/pages/CSS3DRenderer.html)、[TextGeometry](https://threejs.org/docs/pages/TextGeometry.html)、[FontLoader](https://threejs.org/docs/pages/FontLoader.html)、[CanvasTexture](https://threejs.org/docs/pages/CanvasTexture.html)、[Texture](https://threejs.org/docs/pages/Texture.html)、[インストール](https://threejs.org/manual/#installation#addons)
- three.js forum: [CSS3DRendererの遮蔽](https://discourse.threejs.org/t/occlusion-errors-with-css3drenderer-and-webgl/65570)、[CSS3DRendererのiOS](https://discourse.threejs.org/t/css3drenderer-ios-css3drender-partially-render-fiddle-provided/59211)、[facetype.js](https://gero3.github.io/facetype.js/)
- キャンバスの制限: [WebKit Bug 271002](https://bugs.webkit.org/show_bug.cgi?id=271002)、[pqina](https://www.pqina.nl/blog/total-canvas-memory-use-exceeds-the-maximum-limit/)
- MSDF系: [three-msdf-text-utils](https://www.npmjs.com/package/three-msdf-text-utils)、[msdf-bmfont-xml](https://www.npmjs.com/package/msdf-bmfont-xml)、[three-bmfont-text](https://www.npmjs.com/package/three-bmfont-text)、[three-mesh-ui](https://github.com/felixmariotto/three-mesh-ui)、[pmndrs/text](https://github.com/pmndrs/text)、[opentype.js](https://www.npmjs.com/package/opentype.js)
- フォント: [notofonts/noto-cjk](https://github.com/notofonts/noto-cjk/tree/main/Sans)、[Noto Sans JPのOFL.txt](https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/OFL.txt)、[noto-cjkのLICENSE](https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/LICENSE)、[OFL: Webfonts and Reserved Font Names](https://openfontlicense.org/webfonts-and-reserved-font-names/)、[OFL-FAQ](https://openfontlicense.org/ofl-faq/)、[fontTools subset](https://fonttools.readthedocs.io/en/latest/subset)、[subset-font](https://www.npmjs.com/package/subset-font)
- 字幕・アクセシビリティ: [MDN status role](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/status%5Frole)、[MDN ARIA live regions](https://developer.mozilla.org/docs/Web/Accessibility/ARIA/ARIA_Live_Regions)、[MDN word-break](https://developer.mozilla.org/docs/Web/CSS/Reference/Properties/word-break)、[caniuse auto-phrase](https://caniuse.com/mdn-css_properties_word-break_auto-phrase)、[Chrome Developers: CSS i18n](https://developer.chrome.com/blog/css-i18n-features)、[WCAG 1.4.4](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html)、[WCAG F94](https://w3.org/WAI/WCAG21/Techniques/failures/F94.html)、[WCAG 1.4.3](https://www.w3.org/wai/wcag22/understanding/contrast-minimum.html)
