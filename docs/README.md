# walk-in-treemap（公開サイト）

日本の令和8年度一般会計歳出（総額122.3兆円）を、1兆円＝一辺10mの立方体の縮尺で、体積が金額に比例する58の部屋に分けた3Dのツリーマップ。床に立って見回し、ハッチを選んで隣の部屋へ渡っていく静的ページ。ビルド工程なし。GitHub Pages の「/docs」配信でそのまま公開できます。

- トップ（`index.html`）：立方体の版（本編）。説明は `../notes/cube-prototype.md`。
- `flat/`：平屋の版（以前の版。床がツリーマップで、順路を自動で歩く）。説明は `../notes/architecture.md`。

[作品を開く](https://walk-in-treemap.structure-and-representation.com/)

## ローカルでの起動

ES モジュールと `fetch` を使うので、`file://` ではなく HTTP で配信します。

```sh
python3 -m http.server 8777 --directory docs
# http://localhost:8777/       立方体の版
# http://localhost:8777/flat/  平屋の版
```

## ファイル構成

```
docs/
  index.html            立方体の版（importmap、#stage、HUD、ボタン、作品について）
  js/                   立方体の版のモジュール
    main.js             組み立て・操作・HUD・移動・外へ出る・音・テスト用の入口 window.__cube
    layout3d.js         体積で分ける3Dツリーマップ（three 非依存）
    layoutCache.js      分割の結果の読み込み（data/cube-layout.json。データが変わればその場で計算）
    hatchsize.js        ハッチを1.2m角にそろえる
    room.js             部屋の形・光（A+B）・1兆円の立方体の枠・文字
    colors.js           立方体の版の色の表（13区分の深い色、暗さの段 DARK_LEVEL、空間・外の色）
    motion.js           歩く・ハッチをくぐる道筋（three 非依存）
    minimap.js          位置の図
    outside.js          外から見た全体像
    text3d.js           3D の文字（troika）
    sound.js            音（Web Audio、既定はオフ）
    fontChars.js        フォントの収録文字（自動生成）
  dev/sound.html        音だけを試す確認ページ
  lib/                  両方の版が使うもの：format.js（金額の書式）、color.js（sRGB⇔OKLCH・色差・明るさの差）、text/breaks.js（名前の改行）
  data/
    budget.json         ../data/budget.json のコピー（下記）。両方の版が読む
    cube-layout.json    立方体の版の分割の書き出し（node tools/cube/export_layout.mjs）
  fonts/                共有のフォント（Noto Sans JP Bold のサブセット、OFL）。作り方は tools/font/make-font.sh
  vendor/               three, troika-three-text, d3-hierarchy（バージョンは vendor/README.md）
  flat/                 平屋の版
    index.html  js/  css/  data/timeline.json  dev/（labels・player・reveal・treemap2d の確認ページ）
```

## データ（正本とコピーの手順）

- 正本はリポジトリ直下の `data/budget.json`（13区分、葉97、単位は億円）。
- サイトが読むのは `docs/data/budget.json`。GitHub Pages は `/docs` の外を配信しないので、**正本を変えたら必ずコピーし、立方体の版の分割を書き出し直す**。

```sh
# リポジトリの直下で
cp data/budget.json docs/data/budget.json
cmp data/budget.json docs/data/budget.json && echo 同じ
node tools/cube/export_layout.mjs          # docs/data/cube-layout.json（書き出さなくても、ページはその場で計算して動く）
```

## 立方体の版の URL クエリ

| クエリ | 意味 |
|---|---|
| `?room=ID` | 最初の部屋（既定は予備費）。ID は `区分/費目`（例 `国債費/債務償還費`）か名前 |
| `?reduced=1` / `?reduced=0` | 動きを減らす設定を上書き（既定は端末の設定）。1 では移動を短い暗転でつなぐ |
| `?dark=0` / `?dark=1` | 暗さの段（0 計画どおり、1 さらに一段暗い＝既定）。既定の値は `js/colors.js` の `DARK_LEVEL_DEFAULT` |
| `?min=500` | 小さな費目をまとめる下限（億円）。既定以外ではその場で分割を計算する |
| `?still=1` | 撮影用。描画ループを止め、`__cube` の関数で1フレームずつ描く。準備完了で `<body data-ready="1">` |

平屋の版のクエリは `flat/` の説明（`../notes/architecture.md`、`../notes/test-hooks.md`）のとおり。

## 確認

`../tools/cube/`（立方体の版）、`../tools/ui/`・`../tools/playthrough.py`（平屋の版）。手順は `../notes/cube-prototype.md` §6。
