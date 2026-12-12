# 3D空間の文字（labels）の組み込み手順

担当：文字（壁・床・くぼみ）。確認ページ `docs/flat/dev/labels.html`、撮影 `notes/screens/labels-capture.py`。

## 1. 組み込み（main.js 側で足すもの）

### importmap（`docs/flat/index.html`）に足す

```html
"troika-three-text": "./vendor/troika/troika-three-text.esm.js",
"troika-three-utils": "./vendor/troika/troika-three-utils.esm.js",
"troika-worker-utils": "./vendor/troika/troika-worker-utils.esm.js",
"webgl-sdf-generator": "./vendor/troika/webgl-sdf-generator.min.js",
"bidi-js": "./vendor/troika/bidi.min.js"
```
（`three` と `d3-hierarchy` は既存。`docs/flat/dev/labels.html` の importmap が見本。）

### main.js

```js
import { createLabels } from './text/labels.js';

const labels = createLabels(model, { priorityRooms: timeline.route });   // 同期。配置の計算に約0.5〜0.9秒（ブロックする）
stage.root.add(labels.group);                                            // buildStage の外で add するだけ
await labels.ready;                                                      // SDF の生成まで。最初のフレームの前に待つ
// 最後の場面で消す：labels.setOpacity(0..1)。0 で group.visible = false（FrameState に項目を足すなら labels.opacity）
// 片付け：labels.dispose()
```
- `priorityRooms`：重みを付ける部屋の id（順路の14部屋 = `timeline.route`）。省略可。重みの違いは「複数の面に文字を置くときの優先」だけ。
- `extraViewpoints`：`[{ roomId?, x, y, yaw(rad, 2Dの方位), weight? }]`。レールが実際に止まる・見回す位置を渡すと、その視点から読める面を優先して置く。**本編のカメラは入口の目線（`eyeState`）とは違う位置を通るので、統合時にレールの停止点を渡して画を確かめること。**
- 文字の濃さ：`setOpacity(v)`（0〜1）。`fillOpacity` と縁取りの不透明度を動かす。
- 戻り値：`{ group, specs, report, ready, setOpacity, getOpacity, dispose }`。`report` は配置の診断（`report.uncovered` = どの視点からも区分名が読めない組、`report.skipped` = 文字を出さなかった費目と理由）。

## 2. 配置の考え方（`docs/flat/js/text/layout.js`、three に依存しない純関数）

- 入力は場面モデルだけ。視点は `eyePose`（順路の各部屋に入った位置の目線）。
- 壁：1階層目の区画の内側の壁面（`walls` の level 1、`sides` で面の持ち主を判定。戸口の開口は区間から除かれている）。候補を視点ごとに採点（画面に全部収まる／壁に隠れない／人影と重ならない／ピクセルの大きさ／斜めすぎない）し、視点を覆うように最大3か所。大きさは区間の長さと壁の高さに収まる段階（2.3m〜0.27m）から選ぶ。
- 床：2階層目の部屋と、1階層目の部屋の中の床区画。文字の上 = 入ってくる向きに最も近い軸。戸口の前・人影・くぼみを避け、入口の目線から読める場所に置く。縦に潰れて見えるので、上向きに2倍に引き伸ばす（`STYLE.floor.stretch`）。
- くぼみ：各費目の矩形に入る大きさ（名前の em が 0.16m 以上）のものだけ。食料安定供給関係費の24項目は9項目に出る。
- 改行：`breaks.js` の文節表（費目名ごとに手で決めた切れ目）。表にない名前は規則（費・金・等・省…の後ろ、「・」の後ろ、カタカナの境目）。
- 金額は `format.js` の `formatYen`。

## 3. フォント（`docs/fonts/`、作り方は `tools/font/`）

- `WalkSansJP-Bold.subset.woff`（Noto Sans JP Bold のサブセット、586字、約73KB）、`OFL.txt`（同梱必須）。フォント名は `WalkSansJP` に変えてある（OFL のサブセット = 改変版の扱い。公開前に最終確認を）。
- 作り直し：`cd tools/font && npm run build`（`font:fetch` → `font:chars` → `font:subset` → `font:check`）。`data/budget.json` の title と name、基本セット（ASCII・かな・記号・金額まわり）、`extra-chars.txt` から文字を集める。`font:subset` は `docs/flat/js/text/metrics.js`（送り幅と収録文字の一覧。自動生成）も更新する。
- 検査（`font:check`）：(1) 集めた文字がフォントにあるか（`check-coverage.py`）、(2) 実際に配置される全ラベルと全費目の名前・金額の文字がフォントにあるか（`check-labels.mjs`）。足りないと exit 1。
- フォントに無い文字を troika に渡すと、不足分を jsDelivr（CDN）へ取りに行く。`labels.js` は収録外の文字を `?` に置き換えて `console.warn` する（外へは出ない）。
- 費目名を変えたら必ず `npm run build`。

## 4. ライブラリ（`docs/vendor/troika/`）

troika-three-text 0.54.0、troika-three-utils 0.54.0、troika-worker-utils 0.54.0、webgl-sdf-generator 1.1.1、bidi-js 1.1.0（すべて MIT。`LICENSE-*.txt`）。`docs/vendor/troika/README.md` に取得元。three は既存の r187 を使う。

## 5. 確認ページ

`docs/flat/dev/labels.html?room=ID`（部屋に入った位置の目線）／`?view=top`／`?x=&y=&yaw=(度)&pitch=(度)`／`&wall2=1.1`（既定 1.1）／`&opacity=0..1`／`&labels=0`／`&hud=0`／`&still=1`。縦長の画面では縦の画角を広げる（本編ではレール担当が決める）。

## 6. 空間側モジュールへの要望（変更はしていない）

- 縦長画面の画角補正は、文字の配置の判定（横画角約81°）と合わせてほしい。縦長で横画角が狭いと、壁の文字が半分切れて見える。
- 2階層目の壁の高さを 1.1m に決めたら `config.js` の `WALL_HEIGHTS[2]` を変える（文字は `model.wallHeights` を読む。2.5m のままでも壁の文字は 2.8m 以上に置かれる）。
- 人影（`model.people`）は文字の邪魔になる位置に立つことがある（中小企業対策費など狭い部屋）。文字側は避けるが、`placePeople` が文字の置き場（壁の正面・戸口の前）を避けられるとさらによい。
