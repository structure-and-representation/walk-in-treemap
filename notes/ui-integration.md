# 再生操作・字幕の組み込み手引き（統合担当向け）

作成: 2026-12-12 / 対象: `docs/flat/js/ui/`、`docs/flat/css/player.css`、`docs/flat/dev/player.html`

この部品は「時刻 t（秒）」を持って外へ知らせる役です。3Dの描画には触れません。統合側は、毎フレーム `clock.time` を読んで `cameraAt(t)` の画を描きます（または `clock.subscribe` で t を受け取ります）。three.js やimportmapには依存せず、ブラウザ標準のESモジュールだけです。

## 1. 組み込みの最短手順

### 1.1 `index.html`

```html
<html lang="ja">                                  <!-- 字幕の word-break: auto-phrase に必要 -->
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <link rel="stylesheet" href="./css/player.css">
  ...
</head>
```

- 追加すべきHTML要素はありません。`createPlayer()` が `.wit-ui`（開始画面・字幕・操作部）を `root`（既定は `document.body`）の末尾に足します。
- `.wit-ui` は `position: fixed; inset: 0; z-index: 20; pointer-events: none`。操作部・開始画面・字幕だけが入力を受けます。3Dの `#stage` はそのまま下に置けます（`z-index` は20未満に）。
- `viewport-fit=cover` は、ノッチのある端末で操作部が欠けないための指定です（`env(safe-area-inset-*)` を使っています）。
- 既存の `#status`（左下の「読み込み中…」）は、操作部と同じ左下にあって重なります。読み込み中だけの表示なので、`createPlayer()` を呼んだあとは出さない、または左上へ移してください。

### 1.2 `main.js`（呼び出し）

```js
import { createClock } from './ui/clock.js';
import { createPlayer } from './ui/player.js';

// 1) タイムラインの総時間（秒）が決まってから時計を作る。決まる前なら仮の値で作り、あとで setDuration する。
const clock = createClock({ duration: timeline.duration });

// 2) 字幕は [{start, end, text}]（秒）。subtitles.json から作る。数値は budget.json から差し込み済みの文字列にする。
const player = createPlayer({
  clock,
  cues,
  onStart: () => audio.unlock(),     // 「はじめる」の押下の中で同期的に呼ばれる。音の再生許可（AudioContext.resume()）はここ
});

// 3) 描画ループ：時計の t から画を決める（積み上げ方式にしない。シークしても同じ画になる）
function loop() {
  const t = clock.time;
  applyCamera(cameraAt(t));          // 位置・向き・画角
  applyLabels(t);                    // 壁・床の文字の出入りも t から決める
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// 4) 読み上げ用の「いまいる部屋」。毎フレーム呼んでよい（前回と同じ文なら何もしない）
//    例: player.subtitles.setRoom(`いまいる部屋：${room.name}、${room.amountText}`);
player.subtitles.setRoom(roomAnnouncement(t));
```

描画ループを一時停止中に止める設計にする場合は、ループの代わりに `clock.subscribe((t) => { …描く… })` を使ってください。再生中は毎フレーム、一時停止中はシーク（シークバー・キー）のたびに呼ばれます。登録した直後にも1回、現在の t で呼ばれます。

### 1.3 テスト用フック（plan.md の `window.__wit`）

```js
window.__wit = { seek: (t) => clock.seek(t), duration: clock.duration, state: () => ({ t: clock.time, playing: clock.playing, ended: clock.ended }) };
```

`?t=秒` で任意の時刻の画を出すとき（撮影・検証用）は、開始画面を出さずに止めておきます。

```js
const params = new URLSearchParams(location.search);
const hasT = params.has('t');
const player = createPlayer({ clock, cues, showStart: !hasT });
if (hasT) clock.seek(Number(params.get('t')));
```

## 2. 公開する関数

### `createClock({ duration, rate?, maxStep?, pauseWhenHidden?, now?, raf?, caf? })`（`clock.js`）

| 名前 | 内容 |
|---|---|
| `clock.time` / `duration` / `playing` / `ended` | 読み取り専用。`ended` は終端で止まったとき true |
| `play()` | 再生。終端で呼ぶと 0 から再生する |
| `pause()` / `toggle()` | 一時停止 / 切り替え |
| `seek(t)` | 0〜duration に収めて移動し、購読者へ通知する（補間アニメーションはしない）。再生中でも続きから進む。終端へのseekは停止する |
| `seekBy(dt)` | 現在位置から dt 秒ずらす |
| `setDuration(d)` | 総時間を変える。表示（総時間・シークバーの最大値）も更新される |
| `subscribe(fn, {immediate=true})` | 時刻が変わるたびに `fn(t, reason)`。reason は `'tick' \| 'seek' \| 'end' \| 'duration' \| 'init'`。解除関数を返す |
| `onState(fn, {immediate=true})` | 再生状態が変わるたびに `fn({playing, ended, reason})`。reason は `'play' \| 'pause' \| 'hidden' \| 'end' \| 'seek' \| 'scrub' \| 'init'`。解除関数を返す。**音の開始・停止はこれに追従させる** |
| `destroy()` | 後始末 |

動作の約束:
- 終端（t = duration）で自動停止し、最後の t もちょうど duration で `subscribe` へ通知します（reason `'end'`）。止まったあとは通知しません。
- 時刻は `performance.now()` の差分で進めます。1回の更新で進む量は `maxStep`（既定0.25秒）が上限なので、フレーム落ちやスロットリングのあとでも時刻が飛びません。
- ページが裏に回る（`visibilitychange` で `document.hidden`）と**一時停止**します（`onState` の reason は `'hidden'`）。戻っても**自動では再開しません**。音を入れたあとに、画と音がずれたまま進むのを避けるためです。自動再開にしたい場合は `onState` で `hidden` を覚えておき、`document.hidden` が false に戻ったときに `play()` してください。
- つまみをドラッグしている間は、プレイヤーが一時停止（reason `'scrub'`）し、離すと、動いていたなら再開します。音は `'scrub'` のときは止めず小さくするなど、好みで。

### `createPlayer({ clock, cues, root?, title?, subtitle?, description?, showStart?, onStart? })`（`player.js`）

| 引数 | 内容 |
|---|---|
| `clock` | 必須 |
| `cues` | 字幕 `[{start, end, text}]`（秒）。`start <= t < end` の間に出る。昇順でなくてもよい（内部で並べる）。重なったときは、あとから始まった方 |
| `root` | UIを足す要素。既定は `document.body` |
| `title` / `subtitle` / `description` | 開始画面の文言。既定は「walk-in-treemap」「令和8年度一般会計歳出の中を歩く」と短い説明 |
| `showStart` | 既定 true。false なら開始画面を出さず、停止した状態で始める（撮影・試験用） |
| `onStart` | 「はじめる」の押下の中で**同期的に**呼ぶ関数。AudioContext の再生許可など、ユーザー操作の中で行う必要のある処理に使う |

戻り値:
- `player.subtitles`（下記）、`player.clock`、`player.el`（`.wit-ui`）
- `player.started`、`player.reducedMotion`（OSの「視差効果を減らす」設定。カメラ側もこの値で動きを減らす）
- `player.begin()`（「はじめる」と同じ処理。ユーザー操作の中で呼ぶこと）、`player.onStart(fn)`（あとから足す。解除関数を返す）、`player.destroy()`

### `player.subtitles`（`subtitles.js` の `createSubtitles`）

| 名前 | 内容 |
|---|---|
| `update(t)` | 時刻 t の字幕に切り替える（プレイヤーが時計に連動して呼ぶ。自分で呼ぶ必要はない） |
| `setCues(cues)` | 字幕を差し替える（`subtitles.json` の読み込みが遅れたときなど） |
| `setRoom(text)` | 読み上げ用の「いまいる部屋」。画面外の `aria-live="polite"` の段落に入る。同じ文なら更新しない |
| `setScale(n)` / `scale` | 文字サイズの倍率（0.8〜2.0、0.2刻み）。画面の「A−／A＋」と同じ。`localStorage` に覚える（使えない環境では覚えない） |
| `setAnnounce(bool)` | 字幕の読み上げを一時的に止める／戻す（つまみのドラッグ中にプレイヤーが使う） |

単体の関数: `findCue(cues, t)`（t の純関数。再生中でもシーク後でも同じ結果）、`normalizeCues(cues)`。

## 3. 字幕の書き方（`cues` を作る側へ）

- `text` はプレーンテキストです（HTMLとして解釈しません）。`\n` は改行になります。
- 金額は「39.1兆円」の書式（決定事項）。
- **長さの目安は1本33字ほどまで（これで2行に収まることを確認）**。幅390px・360pxのスマホ縦、既定の文字サイズで、台本案（shotlist.md）の長めの文9本（最長33字）が2行に収まることを確認しました。ただし「A＋」で文字を1.4倍にすると、30字で3行になります。2行を守りたい長い文は、1本を2つの字幕に分けてください。
- 字幕のない間（shotlist の「字幕なし」）は、その区間に cue を置かないだけでよく、字幕の枠ごと消えます。
- 折り返しは `word-break: auto-phrase`（Chrome/Edge 119以降のみ）で文節に寄ります。Safari・Firefoxは普通の折り返しです。

## 4. 操作

| 操作 | 動き |
|---|---|
| 開始画面の「はじめる」 | `onStart` を呼び、画面を閉じて再生を始める。**「動きを減らす」設定のときは再生を始めず、t=0で停止したまま**操作部を出す（開始画面にその旨を表示） |
| 再生・一時停止ボタン / スペース | 切り替え。終端では「最初からもう一度再生」になり、押すと0秒から。ボタンにフォーカスがあるときのスペースは、そのボタンの操作（二重に切り替わらない） |
| ← / → | 5秒戻る・進む（0秒と終端で止まる）。つまみにフォーカスがあるときの ↑ / ↓ も5秒 |
| シークバー | `input type=range`。クリック・ドラッグ・タッチで時刻を選ぶ。`aria-label="時刻"`、`aria-valuetext="1分23秒（全体 4分0秒）"` |
| A− / A＋ | 字幕の文字サイズ |
| 操作がないとき | 再生中に3秒操作がないと、操作部が薄くなる（opacity .22）。マウス・タッチ・キーで戻る。一時停止中、操作部の上にカーソルがあるとき、ドラッグ中、キーボードの焦点が操作部にあるときは薄くしない。薄い状態でタッチすると、最初の1回は操作を実行せず、濃くするだけ |

シークバーは skill `anthropic-skills:single-point-slider` の定義どおりです（トラックは端から端まで2pxの同じ色の1本線、つまみは直径20pxの丸で背景色の縁3pxと外側の輪、全体の高さ28px以上・指の端末では44px、カーソル `ew-resize`、選択済み区間の塗りなし）。

## 5. 見た目を変えるとき

`.wit-ui` のCSS変数で変えられます。

| 変数 | 既定 | 意味 |
|---|---|---|
| `--wit-ink` | `#f4f6f8` | 文字・つまみの色 |
| `--wit-line` | `#8a95a2` | シークバーのトラックの色 |
| `--wit-bg` | `#14181d` | 操作部の背景。**つまみの縁の色を兼ねる**ので、操作部の背景と同じ不透明な色にする |
| `--wit-focus` | `#8cc0ff` | キーボード焦点の輪 |
| `--wit-caption-scale` | 1 | 字幕の文字サイズの倍率（`subtitles.js` が設定する） |

操作部は暗い面です。3Dの背景が明るい空色（`#dce9f4`）でも、暗い面と字幕の帯（黒72%）で読めます。字幕と操作部は、画面下に縦に積んだ1つの箱（`.wit-dock`）に入っているので、字幕が出入りしても操作部の位置は動きません。

## 6. 確認用ページと自動確認

- `docs/flat/dev/player.html`: 3Dなしで時計・操作部・字幕を動かす（総時間60秒、仮の字幕6本、時刻で色が変わる背景と動く四角）。`?duration=3`で総時間を短くできる、`?start=0`で開始画面を出さない。`window.__dev = { clock, player }`。
- 起動: `python3 -m http.server 8765 --directory docs`（リポジトリ直下から）→ `http://localhost:8765/dev/player.html`
- `node tools/ui/clock.test.mjs`: 時計の単体試験（DOM不要、12件）
- `python3 tools/ui/check_player.py [--shots]`: Playwright（Chromium）で72項目。`--shots` で `notes/screens/ui-*.png` を撮る

## 7. 未確認・未実装

- **未確認**: Firefox・Safari（iOS含む）・実機のタッチ。Chromium（Playwright）だけで確かめた。Firefoxのつまみ（14px＋縁）、`word-break: auto-phrase` の無い環境の折り返しは未確認。
- **未確認**: スクリーンリーダーでの読み上げ（`role="status"`、`aria-valuetext`、「いまいる部屋」の段落）。属性が付いていることだけ確かめた。
- **未実装（未決のため）**: 初回の視聴でS16より後へシークできないようにする制限（shotlist 7章の論点4）。入れるなら `clock.seek` の入口で上限を丸めるのが簡単。
- **未実装**: 画面上の「動きを減らす」切り替え。`player.reducedMotion` はOS設定の値だけを返す。画面上の切り替えを入れるなら、この値を上書きする口を足す。
- **未実装**: 音。`onStart` と `clock.onState` / `clock.subscribe` の reason が、音を入れるための入口。
- 全画面ボタン、再生速度の変更はない。
