# walk-in-treemap（公開サイト）

日本の令和8年度一般会計歳出のツリーマップを3D空間にして、内部を目線の高さで進む静的ページ。ビルド工程なし。GitHub Pages の「/docs」配信でそのまま公開できます。

設計：`../notes/architecture.md`（場面モデル・時刻から画を決める構造・差し込み口）、`../notes/test-hooks.md`（`window.__wit`）。

## ローカルでの起動

ES モジュールと `fetch` を使うので、`file://` ではなく HTTP で配信します。

```sh
cd docs
python3 -m http.server 8765
# http://localhost:8765/ を開く
```

## データ（正本とコピーの手順）

- 正本はリポジトリ直下の `data/budget.json`（13区分、葉97、単位は億円）。
- サイトが読むのは `docs/data/budget.json`。GitHub Pages は `/docs` の外を配信しないので、**正本を変えたら必ずコピーする**。

```sh
# リポジトリの直下で
cp data/budget.json docs/data/budget.json
cmp data/budget.json docs/data/budget.json && echo 同じ
```

- 読み込み時に `js/data.js` が検算する（総額 1,223,092億円、1階層目の合計、葉の合計、負の値、経路の重複、同じ名前）。億円の丸めで説明できる差（内訳の合計と親の値の1〜2億円の差、葉の合計の5億円の差）と値0の費目は `console.info` に1行で、それを超える不一致は `console.warn` に出る。形が壊れていれば画面にエラーを出して止まる。結果は `__wit.state().data`。
- 床の面積は葉の合計で決まる（値0の費目は部屋にしない）。

## URL クエリ

| クエリ | 意味 |
|---|---|
| なし／`?view=eye` | 出発点の部屋（順路の最初、中小企業対策費）の目線 |
| `?view=eye&room=ID` | 指定した部屋の入口に立ち、出ていく戸口の方を向く。ID は `区分/部屋`（例 `国債費/債務償還費`）。区分名（例 `国債費`）は最初に入る部屋。名前だけでも引けるが、同名が複数あれば警告して順路で最初のものを使う。見つからなければ警告して出発点に戻る |
| `?view=top` | 真上からの正射影（格子線なし、フォグなし） |
| `&still=1` | 撮影用。描画バッファを保持する。完了すると `<body data-ready="1">` |
| `&t=秒` | 時刻。今の状態は時刻によらないので画は変わらない（再生の担当が使う） |
| `&wall2=1.1` | 2階層目の壁の高さ（m）を変える比較用。既定は `js/config.js` の `WALL_HEIGHTS` |

## ファイル構成

```
docs/
  index.html          ページ本体（importmap、#stage、#fade、#status）
  data/budget.json    data/budget.json のコピー（上記の手順）
  vendor/             three, d3-hierarchy（バージョンは vendor/README.md）
  js/                 ── 統合担当の持ち場
    main.js           エントリ。組み立て → 状態 → 反映 → 描画、URL クエリ、window.__wit
    config.js         縮尺・寸法・壁の高さ・カメラ・フォグ・色などの定数（three 非依存）
    data.js           データの読み込みと検算（three 非依存）
    layoutWalk.js     推奨レイアウト（spike/layout.mjs の写し。依存なし）
    model.js          場面モデル：データ → 部屋・壁の区間・戸口・くぼみ・順路・人影（three 非依存）
    palette.js        色の表（区分の基調色、部屋の色、sRGB⇔OKLCH。three 非依存。2D の SVG も使う）
    format.js         金額の書式 formatYen（39.1兆円／4,930億円）
    views.js          状態（FrameState）と、入口に立つ・真上 の状態を作る純関数
    apply.js          状態を three に反映する（副作用はここだけ）
    stage.js          組み立て（場面モデル → メッシュ、1回だけ）
    floors.js         床（MeshBasic、palette の色そのまま）とくぼみの縁取り
    walls.js          壁（level ごとの InstancedMesh、戸口の開口つき）
    people.js         人影（身長1.7m）
    grid.js           床の格子線（10m）
  js/camera/ js/ui/ js/overlay/ css/ dev/ data/timeline.json  ── 別の担当の持ち場
```

## 縮尺と座標

1兆円 = 100㎡、1単位 = 1m（1億円 = 0.01㎡）。正式データの床は約 110.59m 四方。
2D の座標は x が右、y が下。3D では x = 2D の x、z = 2D の y、y が高さ。真上から見て画面の上が 2D の上になる。
壁は境界線上に中心を置き、厚さ 0.3m。1階層目の境界 6m、2階層目 2.5m。天井はない。
