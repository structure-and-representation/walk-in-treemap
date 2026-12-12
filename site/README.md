# walk-in-treemap（site）

日本の令和8年度一般会計歳出のツリーマップを3D空間にして、内部を目線の高さで進む静的ページ。ビルド工程なし、GitHub Pages でそのまま公開できます。

## ローカルでの起動

ES モジュールと `fetch` を使うので、`file://` ではなく HTTP で配信します。

```sh
cd site
python3 -m http.server 8000
# http://localhost:8000/ を開く
```

WebGL が使えるブラウザが必要です。

## デバッグ用のURLクエリ

| クエリ | 意味 |
|---|---|
| なし | 最大の部屋（面積が最大の葉）の入口付近に立つ目線の視点 |
| `?view=eye&room=社会保障関係費` | 指定した部屋の入口付近に立って奥を見る。部屋は名前、または `区分/部屋` の経路で指定。区分（国債費など）も部屋として扱う。見つからなければ警告を出して最大の部屋に戻る |
| `?view=top` | 真上からの正射影（区画割りの確認用。格子線なし、フォグなし） |
| `&still=1` | 1フレームだけ描画して止まる（撮影用）。完了すると `<body data-ready="1">` になる |

「入口」は、部屋の長い軸の両端のうち、全体の中心に近い方の短辺。壁の内側1.2m（部屋が小さいときは長さの1/4）に目の高さ1.6mで立つ。

ブラウザのコンソールから `window.walkInTreemap`（`scene`, `camera`, `layout`, `render` など）を触れます。

## 縮尺

1兆円 = 100㎡、1単位 = 1m。データの単位は億円なので 1億円 = 0.01㎡（`js/config.js` の `AREA_PER_OKU_YEN`）。総額 122兆3,092億円 は約 110.6m 四方。壁は境界線上に中心を置く（面積は壁で減らさない）。

## ファイル構成

```
site/
  index.html          ページ本体（importmap でライブラリを解決）
  data/budget.json    予算データ { unit, children: [{ name, value, children? }] }（単位は億円）。暫定版。差し替え可
  vendor/             three, d3-hierarchy（バージョンは vendor/README.md）
  js/
    main.js           エントリ。URLクエリ、レンダラ、光、描画ループ、リサイズ
    config.js         縮尺・寸法（壁の高さ、人の身長など）・色の定数
    data.js           データの読み込み
    layout.js         レイアウト: 階層データ -> 各ノードの矩形（m）。d3-hierarchy の treemap(squarify)。差し替え点
    world.js          空間の組み立て（床・壁・人影・格子）
    floors.js         葉ごとの床板（InstancedMesh）
    walls.js          1階層目6m・2階層目2.5m・厚さ0.3m の壁（InstancedMesh。重なる辺は結合）
    people.js         歩ける広さの葉に身長1.7mの人影を1体ずつ
    grid.js           床の薄い格子線（10m間隔、目線の視点のみ）
    palette.js        区分ごとの色相、同区分の葉は同系色
    camera.js         視点（eye / top）と部屋の検索
```

## データ差し替え時の前提

- 面積は葉の `value` の合計で決まる。途中のノードの `value` は使わない（子の合計と1億円ほどずれていても影響しない）。
- 区分（1階層目）の色はデータの並び順で決まる。8区分まで dataviz スキルの固定8色、9区分目以降は灰色（暫定）。
