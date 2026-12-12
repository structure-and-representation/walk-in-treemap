# vendor/troika

troika-three-text（SDF による3D文字）と、その依存。ビルド工程なし・CDNなしで動かすため、npm の ES モジュールをそのまま同梱。importmap の書き方は `notes/labels-integration.md`。

| ライブラリ | バージョン | 取得元ファイル | ここに置いたファイル |
|---|---|---|---|
| troika-three-text | 0.54.0 | `dist/troika-three-text.esm.js` | 同名 |
| troika-three-utils | 0.54.0 | `dist/troika-three-utils.esm.js` | 同名 |
| troika-worker-utils | 0.54.0 | `dist/troika-worker-utils.esm.js` | 同名 |
| webgl-sdf-generator | 1.1.1 | `dist/webgl-sdf-generator.min.mjs` | `webgl-sdf-generator.min.js`（拡張子のみ変更） |
| bidi-js | 1.1.0 | `dist/bidi.min.mjs` | `bidi.min.js`（拡張子のみ変更） |

ライセンスは `LICENSE-*.txt`（MIT）。troika-three-text.esm.js には Typr.ts（MIT）、fflate（MIT）、woff2otf（Apache-2.0）、unicode-font-resolver クライアント（MIT）が含まれる（ファイル先頭のコメント参照）。
注意：troika は収録外の文字を jsDelivr から取りに行く機能を持つ。`docs/js/text/labels.js` が収録外の文字を渡さないようにしている。

更新：空の場所で `npm install three@0.187.0 troika-three-text@0.54.0` を実行し、上の表のファイルをコピー。
