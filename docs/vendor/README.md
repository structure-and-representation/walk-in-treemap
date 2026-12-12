# vendor

ビルド工程なし・CDNなしで動かすため、npm で取得した ES モジュールをそのまま同梱しています。`index.html` の importmap で解決します。

| ライブラリ | バージョン | 取得元ファイル | ここに置いたファイル |
|---|---|---|---|
| three | 0.187.0 | `three/build/three.module.js`, `three/build/three.core.js` | `three/three.module.js`, `three/three.core.js`（`three.module.js` が `./three.core.js` を読むので同じ場所に置く） |
| d3-hierarchy | 3.1.3 | `d3-hierarchy/dist/d3-hierarchy.mjs` | `d3-hierarchy/d3-hierarchy.mjs` |

各ライブラリのライセンス（MIT / ISC）は同じフォルダの `LICENSE`。

更新するとき: 空のディレクトリで `npm install three d3-hierarchy` を実行し、上の表のファイルをコピーしてバージョンをここに書き直す。
