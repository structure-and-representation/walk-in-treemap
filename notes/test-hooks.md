# テスト用の入口（`window.__wit` と URL クエリ）

`docs/flat/js/main.js` が用意する。Playwright などから使う。形の定義は `notes/architecture.md`（場面モデル・FrameState）。

## URL クエリ

| クエリ | 意味 |
|---|---|
| なし／`?view=film` | 順路のフィルム（timeline.json → camera/rail.js）を開始画面つきで再生する。時計・再生操作・字幕あり |
| `?view=eye` | 出発点の部屋（順路の最初）の入口に立つ固定の目線 |
| `?view=eye&room=ID` | 指定した部屋の入口に立つ。ID は `区分/部屋`（例 `国債費/債務償還費`）。区分名・名前も可（同名が複数なら警告して順路で最初のもの）。見つからなければ警告を出し（`#status` と `console.warn`）、出発点の部屋に立つ |
| `?view=top` | 真上の正射影 |
| `&t=秒` | 順路上の時刻。開始画面を出さず、その時刻で止めておく |
| `&still=1` | 撮影用（`preserveDrawingBuffer: true`）。開始画面を出さず、自動再生しない |
| `&wall2=2.5` | 2階層目の壁の高さ（m）。既定は 1.1m |
| `&rail=relaxedYaw` | レールの角の扱いを比べる（`asDesigned`／`longWindow`／`relaxedYaw`。既定は timeline.json の params） |
| `&route=keep` / `&route=hide` | 種明かしの順路の線。既定 `fade`（途中だけ見せ、最後は消す） |
| `&reduced=1` / `&reduced=0` | 動きを減らす設定を上書き（既定はシステムの `prefers-reduced-motion`）。歩行は静止画の溶暗つなぎ（`reduced.js`）、種明かしは暗転して最後の画へ |
| `&crowd=0` | 人影を1部屋1人（model.js の配置）にする。既定は 1兆円につき1人（crowd.js） |

準備ができると `<body data-ready="1">`。失敗すると `<body data-error="1">` と `#status` にエラー文。

## `window.__wit`

`window.__wit.ready` は、モジュールが読み込まれた直後から存在する（他の項目は準備完了後に追加される）。旧名 `window.walkInTreemap` は同じオブジェクト（移行期間のみ）。

| 名前 | 型 | 説明 |
|---|---|---|
| `ready` | `Promise<{ view, roomId, still }>` | 最初の画を描き終えると解決。データやWebGLの失敗では reject |
| `goto(roomId)` | `(string) => FrameState & { clearance }` | その部屋の入口に立つ固定の Director に切り替えて描く。見つからなければ例外。名前があいまいなら `console.warn` |
| `seek(t)` | `(number) => FrameState` | 順路上の時刻 t へ飛び（時計・シークバー・字幕も追従）、状態を作って反映し、描く（補間しない）。同じ t → 同じ画 |
| `film` | Film | `buildFilm` の結果：`duration`、`walkEnd`、`revealDuration`、`at(t)`（姿勢）、`times`（出来事の時刻表）、`cues`、`segments`、`polylines`、`warnings` |
| `clock` / `player` | — | 時計（ui/clock.js）と再生操作（ui/player.js） |
| `setReveal(r)` | `({ at(u, ctx, endPose) }) => FrameState` | 種明かしの差し込み口。t ≥ `film.walkEnd` で `r.at(t − walkEnd, …)` を使う。既定は reveal.js（`toFrameState(revealState(…))`）。`null` で終点に止まったまま |
| `setReduced(on)` | `(boolean) => FrameState` | 動きを減らす設定を切り替えて描き直す（同じ t） |
| `revealCheck()` | `() => { kind, floorErrPx, wallTopErrPx, svgErrPx }` | 今の t の画で、全区画の四隅（床・壁の上端）の投影と `worldToScreen`、SVG の矩形の差（CSS px）。最後の画で使う |
| `revealPixelCheck()` | `() => { dpr, measured, maxErr, probes, … }` | キャンバスの区切り線（壁の上面の帯）の中心と期待位置の差（デバイス px）。`tools/playthrough.py --align` が SVG の線と比べる |
| `overlay` / `rig` | — | 2D の重ね表示（treemap2d）と、反映に使う rig（`viewport`・`insets`・`text3d`） |
| `checkRail({dt})` | `() => { min, at, ok, badCount, … }` | 順路の全時刻で、カメラと壁の距離が 0.4m 以上かを調べる（描画しない） |
| `state()` | `() => object` | 今の FrameState（`camera`, `fog`, `grid`, `walls`, `people`, `fade`, `roomId`, `view`, `t`）に加えて、`director`（id）、`duration`、`clearance`（カメラと壁の距離の検査）、`data`（データの検算結果）、`model`（部屋・壁・戸口などの数、`allDoorsOk`、`layoutMs`、`warnings`）、`render`（描画呼び出しの数と三角形の数） |
| `duration` | `number` | 今の Director の長さ（秒）。固定の画は 0 |
| `setDirector(d)` | `(Director) => FrameState` | 差し込み口（architecture.md 5章）。t を 0 に戻して描く |
| `checkCameras(ids?)` | `(string[]?) => [{ id, position, distance, wallId, inBounds, ok }]` | 指定した部屋（省略時は順路の全部屋）について、入口に立つ状態のカメラが壁から 0.4m 以上離れて床の上にあるかを調べる。描画しない |
| `render()` | `() => FrameState` | 今の t で描き直す |
| `model` | SceneModel | 場面モデルそのもの（読み取り専用として扱う） |
| `stage`, `renderer`, `THREE` | — | デバッグ用 |

### 例

```js
await page.goto('http://localhost:8765/?still=1');
await page.evaluate(() => __wit.ready);
const bad = await page.evaluate(() => __wit.checkCameras().filter((c) => !c.ok));   // [] になること
await page.evaluate(() => __wit.goto('国債費/債務償還費'));
await page.screenshot({ path: 'kokusai.png' });
```

## 撮影スクリプト

通し確認は `tools/playthrough.py`（コンタクトシート。既定は順路 5秒ごと＋種明かし 2秒ごと。`--checks` で決定性と壁との距離、`--align` で最後の画の一致、`--mobile`、`--dpr`。notes/playthrough-report.md）。


`notes/screens/capture.py`（`docs/` を :8765 で配信しておく）。SwiftShader で WebGL を動かし、各画のあとに `__wit.state()` の一部を表示する。コンソールの error・pageerror・読み込みの失敗があれば終了コード 1。

| ファイル | URL |
|---|---|
| `top.png` | `?view=top&still=1` |
| `eye-start.png` | `?view=eye&still=1`（出発点：中小企業対策費） |
| `eye-through-door.png` | `?view=eye&room=公共事業関係費/住宅都市環境整備事業費&still=1`（戸口越しに次の部屋） |
| `eye-kokusaihi.png` | `?view=eye&room=国債費&still=1` |
| `eye-shakaihosho.png` | `?view=eye&room=社会保障関係費&still=1` |
| `eye-alcove.png` | `?view=eye&room=その他の事項経費/国会&still=1`（くぼみ） |
| `eye-wall2-1.1.png` | 社会保障関係費、2階層目の壁 1.1m |
