# 2D 重ね表示と画面への収め方：組み込み方

作成：2026-12-12。対象：統合担当。設計の根拠は `notes/reveal.md`（4章・5章・7章・8章）。
この部品は `docs/flat/js/camera/fit.js`、`docs/flat/js/overlay/treemap2d.js` の2つ。どちらも three.js に依存せず、`docs/flat/js/` 直下のファイルには触れていない。

| ファイル | 役割 |
|---|---|
| `docs/flat/js/camera/fit.js` | 純関数。レイアウト（m）→ 画面（px）の変換 `fitTransform()`、同じ見え方になる真上の正射カメラの値、画角から高さを出す式 |
| `docs/flat/js/overlay/treemap2d.js` | SVG の2Dツリーマップ。線・区分名・費目名と金額・出典リンク。`setProgress(p)` でラベルが順路の順に現れる |
| `docs/flat/js/camera/fit.test.mjs` | `node docs/flat/js/camera/fit.test.mjs`。四隅の収まり、縦横比、自前の投影式との一致（0.5px 以内）、three.js r187 との照合 |
| `docs/flat/dev/treemap2d.html` | 確認ページ（塗りあり、スライダーで `setProgress`）。`docs/flat/dev/data/` に `recommended.json` と `budget.json` の写しを置いている（確認ページ用。本体は使わない） |
| `notes/screens/capture-treemap2d.py` | 確認ページのスクリーンショットと数値検査（`docs/` を :8766 で配信して実行） |

## 1. 変換を1つにそろえる（いちばん大事）

3D のカメラも、SVG も、`fitTransform()` の結果 `f` だけから作る。式を別の場所に書かない。

```js
import { fitTransform, orthoCameraParams, heightForFov, worldToScreen } from './camera/fit.js';

// viewport は CSS px。insets は上・右・下・左の余白（セーフエリアを足した値）
const f = fitTransform(layout, { width: innerWidth, height: innerHeight, insets });
```

- `layout` は `spike/out/recommended.json` と同じ形（`width`・`height` が全体の大きさ（m））。3D の床と同じオブジェクトを渡す。
- 座標の約束は reveal.md 1章のまま。レイアウトの `x` は 3D の x、`y`（下向き）は 3D の z。**3D 側でレイアウトの原点（0,0）をワールドの原点に置くこと**（ずらしている場合は `f.camX`・`f.camZ` に同じだけ足す）。
- 余白の既定は `DEFAULT_INSETS`（上24・右16・下72・左16）。縦長では上下に帯が余るので、表題とシークバーはその帯に置く。セーフエリアは `insets` に足して渡す（`normalizeInsets()` は数値1つでも可）。
- `f` の主な値：`s`（px/m）、`camX`・`camZ`（真下を向くカメラの xz）、`mapRect`（全体が画面で占める矩形）、`ortho`（正射の範囲）、`orientation`。

### 正射カメラ（最終の画）

```js
const p = orthoCameraParams(f, { y: 100, near: 1, far: 200 });
cam.position.set(...p.position);          // (camX, 100, camZ)
cam.up.set(...p.up);                      // (0, 0, -1)。画面の上 = レイアウトの上
cam.left = p.left; cam.right = p.right; cam.top = p.top; cam.bottom = p.bottom;   // カメラ位置からの相対（m）
cam.near = p.near; cam.far = p.far; cam.zoom = 1;
cam.lookAt(...p.lookAt); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
```

向きを `Euler(-π/2, 0, 0, 'YXZ')` で作る場合（reveal.md 2.1）も、同じ `position` と範囲でよい。

### 透視カメラ（平面化の途中）

`revealState()` の中の `H1`・`Hend` の式を、`heightForFov(f, fovDeg)` に置き換える。位置は `(f.camX, 高さ, f.camZ)`、真下向き。床は画角によらず正射と一致する（検査済み、誤差 1e-13px）。

## 2. SVG の重ね表示

```js
import { createTreemap2D } from './overlay/treemap2d.js';

const ov = createTreemap2D({
  container: overlayEl,   // canvas と同じ大きさ・同じ左上の、position が static 以外の要素
  layout, budget,         // budget は data/budget.json（金額と出典 URL に使う）
  colors,                 // 色の表（下）。fill:false なら使われない
  fill: false,            // 3D の床に重ねるときは false（線とラベルだけ）
});
ov.setTransform(f);       // 画面寸法が変わるたびに（再描画。1フレーム未満）
ov.setProgress(p);        // 0〜1
```

- SVG は `container` の左上に、`f.viewport` と同じ px の大きさで置かれる（1 SVG 単位 = 1 CSS px）。canvas の CSS サイズと `viewport` を同じにすること。
- `svg` 全体は `pointer-events: none`。クリックできるのはラベル（出典リンク）だけで、`p` が 0.5 未満のあいだは無効（見えない文字を押せない）。canvas のドラッグなどは邪魔されない。
- `fill:false` のとき、線の色は 3D の壁の上面と同じ `#f4f1ea`（`config.js` の `WALL_COLOR`）。太さは `max(0.3m × s, 1px)`。縦長（390px 幅）では 0.97px になるので 1px に持ち上げる（reveal.md の Q5 を実装済み。線の中心は境界線のまま）。確認ページの塗りなし表示は、背景が同じ色なので線がほとんど見えない。3D の上に重ねると正しく見える。
- `setLineOpacity(o)`（区切り線の濃さ。描き直しても保つ。2026-12-12 追加）、`setFill(bool)`、`setColors(table)`、`rectOf(id)`（線の SVG 要素。一致判定の A5 用）、`labels()`、`omitted()`、`destroy()` もある。`labels()` と `omitted()` は、どの部屋にラベルが載ったか（載らなかったか）の確認用。

### 色の表

`colors` は次のどれか。別担当の13区分の表ができたら、そのまま渡す。

- 配列：`layout.order` の順（恩給関係費 … 社会保障関係費）。確認ページの `PROVISIONAL_COLORS` がこの形（仮の13色）。
- オブジェクトか `Map`：区分名 → 色。
- 関数：`(区分名, 区分の番号) => 色`。

各要素を配列にすると、その区分の中の部屋に順番に（余りで回して）割り当てる（3D の床の明度違いに合わせたいとき用）。足りない区分は `fallbackFill`（灰）になる。

### `setProgress(p)` と秒数

`p` の関数。同じ `p` なら、直前の状態に関わらず同じ表示（検査済み）。

- 費目・部屋のラベルは `layout.route.rooms` の順（小さい部屋 → 社会保障関係費）に時間差で現れる。順路にない小区画は、くぼみの受け入れ先／親の順位に合わせる。
- 1階層目の区分名（社会保障関係費 など、区分の左上に出る）は、そのあとにまとめて現れる。
- 時間割は `options.timing` で変える。既定は `roomsSpread: 0.6`（部屋の開始の幅）、`roomFade: 0.25`（1つの現れる長さ）、`sectionStart: 0.75`、`sectionFade: 0.25`。
- reveal.md 6.2 の `labels`（開始 16.8 秒）に合わせるなら、`p = clamp((u − 16.8) / 3.0, 0, 1)`。このとき部屋は 16.8〜19.05 秒、区分名は 19.05〜19.8 秒に出る。表題（`title`）はこの部品に含めていない（HTML 側で作る）。
- reveal.md 7.3 の `rig.overlay.setLabelOpacity(fn)` は不要になる。代わりに `ov.setProgress(p)` を呼ぶ。

## 3. ラベルの規則（実装済み）

- 金額の書式は `formatYen()`（`notes/decisions.md`）：1兆円以上は「39.1兆円」、1兆円未満は「4,930億円」。
- 金額は `budget.json` の値を使う。`layout` の `value` は内訳の合計に直してあり、5区分（国債費、公共事業関係費、中小企業対策費、食料安定供給関係費、その他の事項経費）が1〜2億円ずれる。1兆円未満の中小企業対策費は「1,700億円」と「1,699億円」で見え方が変わるので、公式値を表示する。面積は `layout` のまま。
- 区分名（1階層目）を先に置き、費目はそのあと広い順。重なる場合は費目を省く。区分名は区画の左上、費目は区画の中央（くぼみに削られた L 字の部屋は、広いほうの矩形の中央）。
- 入る形を、次の順に探す：名前＋金額（2行）→ 名前を2〜3行に折って金額 → 90°回した（時計回り、上から下へ読む）名前＋金額（縦が横の2倍以上のとき）→ 名前だけ → 回した名前だけ。どれも `minFontPx`（既定9px）以上で入らなければ、その部屋のラベルは省く。
- 文字の幅は見積もり（全角 1em、数字 0.6em）で決める。フォントの読み込みに左右されず、同じ画面寸法なら同じ配置になる。確認ページで、実際に描かれた文字が自分の区画の内側に収まり、ラベル同士が重ならないことを数値で確かめている。
- 出典リンク：ラベルは `<a href target=_blank rel="noopener noreferrer">`。リンク先は `budget.json` の `source`（財務省の PDF。ページ指定つき）。内訳に `source` がなければ親の区分のもの。ラベルを省いた部屋からはリンクをたどれない。
- 区画の `<rect>` には `<title>`（名前と金額）がある（`rectOf(id)` の要素）。読み上げ用。
- 壁のない小区画（くぼみの中・床の区画）の線は、既定で細い線（0.75px）。3D 側でこれらに壁を立てるなら `options: { minorLine: 'wall' }`、線を描かないなら `'none'`。

## 4. 一致の確かめ方

- 数値（A1〜A5）は reveal.md 8.1 のまま。`overlay.rectOf(id).getBoundingClientRect()`（線の太さを含まない矩形）と `worldToScreen()` の差が、確認ページで最大 5e-5px（許容 0.5px）。
- `rectOf(id)` は `layout.rooms[].id` で引く（全105区画）。
- 3D 側の検査では、`fitTransform()` に同じ `layout` と同じ `viewport`（`innerWidth`・`innerHeight`・`insets`）を渡す。`insets` が1つでも違うと全体がずれる。

## 5. 気づいたこと（統合担当・種明かし担当へ）

1. **画角 1° で正射へ切り替える設計は、1920×1080 で 0.5px を少し超える。** 壁の上端（6m）の跳びは、1280×720 で 0.38px、390×844 で 0.11px、768×1024 で 0.37px、844×390 で 0.16px、余白ゼロの 1280×720 で 0.48px。1920×1080 は 0.62px（セーフエリア 34px を足して s=8.59 にしても 0.59px）。縮尺 s が大きいほど増える。reveal.md 2.2 の「1920×1080 で 0.40px」は、この計算（四隅の壁の上端、`fit.test.mjs` と同じ式）では再現できなかった。`fit.test.mjs` に、必須の2寸法は検査、その他は参考表示として入れてある。切り替えの画角は固定の 1° ではなく、壁の跳びが 0.4px 以下になるように画面ごとに決めるか、0.5° 程度に絞る（1080p で 0.5° なら 0.31px、0.6° なら 0.37px）。
2. 縦長（390×844）では、小さい区分の名前が出ない（食料安定供給関係費は幅 16px、経済協力費、エネルギー対策費、中小企業対策費など）。reveal.md 4.2 の「余白の帯への引き出し線つきラベル」は未実装。上下に余る帯があるので、次の改善はここ。
3. 床を `MeshBasicMaterial`（照明なし）にするかは Q3 の未決。`fill:false` で重ねる場合、線とラベルだけなので影響しない。`fill:true` で2D単独の画を出すなら、色の表を床の色（`floorColor()` の結果）に合わせること。
4. `prefers-reduced-motion` や表題は、この部品の外（種明かし側）。

## 6. 確認コマンド

```sh
node docs/flat/js/camera/fit.test.mjs                       # 変換の検証
cd docs && python3 -m http.server 8766 &               # 別のシェルで配信
python3 notes/screens/capture-treemap2d.py             # スクリーンショット（notes/screens/treemap2d-*.png）と数値検査
# 確認ページ: http://localhost:8766/dev/treemap2d.html   ?p=0.5（進み具合） ?fill=0（塗りなし）
```
