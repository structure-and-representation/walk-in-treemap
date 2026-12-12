# 種明かし（目線 → 真上の俯瞰）の設計

作成：2026-12-12（R-REVEAL 調査担当 SubAgent）。対象の仕事：P4-A（`site/js/camera/reveal.js`）、P4-B（`site/js/overlay2d.js`）、V-P4（一致の検証）。
three.js は `site/vendor/three` に同梱されている **r187** を前提にする（`three.core.js` の `REVISION = '187'`）。

---

## 0. 結論（推奨の要約）

| 論点 | 推奨 | 一言の理由 |
|---|---|---|
| カメラの軌道 | **「その場で浮上 → 弧を描いて中央の真上へ」の2段**。最初は水平を見たまま 1.6m→12m へ上がり、壁越しに他の部屋が見える瞬間を作る。続けて、俯角を 0°→90° に倒しながら全体の中心の真上へ移る | 「壁の上に出る」瞬間と「迷路の模型を見下ろす」瞬間の2つの驚きを、続けて作れる |
| 透視 → 正射 | **画角を絞りながら高度を上げる（ドリーズーム）。画角 1° まで絞ったら OrthographicCamera へ切り替える**。真上を向いた後は、床の写り方を最終の2D配置にそろえたまま変えない | 床（水平面）は真上からなら透視でも正射と完全に一致する（後述の検算で誤差 1e-12 px）。画角 1° では、壁の上端のずれが 0.4px 以下になる。標準の API だけで済み、クロスフェードのように2回描画する必要がない |
| 壁 | **最後まで残す（沈めない・透かさない）**。正射の真上から見ると、厚さ 0.3m の壁の上面がそのままツリーマップの区切り線になる | 「さっきまでいた空間だ」が最後まで切れない。2Dツリーマップの白い区切り線と同じ見え方になる |
| ラベル | **3D の床に描かず、DOM の SVG オーバーレイで出す**。真上を向いて平面化（ドリーズーム）が進んでいる間に、順路の順に時間差でフェードインさせる。オーバーレイの座標変換は最終の2Dツリーマップと共通の `fitTransform()` 1つ | 平面化の間は床の写り方が最終の画と同じなので、ラベルを毎フレーム投影し直す必要がない。2Dと文字の位置・書体が構成上一致する。スクリーンリーダーでも読める |
| 縦長画面 | 配置（レイアウト）は端末によらず固定する。画面の側を合わせ、**幅に合わせて収める**。上下に余る帯は、表題と、小さい部屋の引き出し線つきラベルに使う | 歩いた空間と同じ配置でなければ、種明かしにならない |
| 一致判定 | 各部屋の四隅を `Vector3.project()` で画面座標にして、`fitTransform()` の2D座標と比べる（許容 0.5 CSS px）。加えて画素の比較（区切り線の位置は 1 デバイス px 以内） | 区切り線の太さは 1.0〜2.6px なので、ずれは線の太さの半分以下に収める |

種明かしの尺は **約20秒＋余韻**（6章）。

---

## 1. 前提（土台 `site/` の現状から）

- 座標：2D の `x` は 3D の `x`、2D の `y`（下向き）は 3D の `z`、高さは `y`。単位は m（`site/js/world.js`、`layout.js`）。
- 壁は区画の境界線の上に**中心**を置く。厚さ `WALL_THICKNESS = 0.3`、高さは1階層目 6m、2階層目 2.5m（`config.js`）。`layoutTreemap` は余白（padding）なし（`layout.js`）。したがって、真上からの正射では、壁の上面が境界線を中心とする幅 0.3m の帯になる。SVG の `stroke` も矩形の辺の中心に描かれるので、同じ形になる。
- 既存の `?view=top`（`camera.js`）は OrthographicCamera を `up=(0,0,-1)` にして真上から見ており、「画面の上＝2D の上（-z）」になっている。この向きは本設計でも同じにする。
- 既存の霧は `Fog(SKY_COLOR, 30, 300)`。人影は部屋ごとに1体ある。床の格子線は目線のときだけ表示する。いずれも、最終の画では消す必要がある（6章）。
- 仮データでは全体が約110.6m四方。最大の部屋は社会保障関係費（39.06兆円＝3,906㎡、約62.5m四方）。

---

## 2. 移行方式の比較

### 2.1 カメラの軌道

| 案 | 動き | 良い点 | 弱い点 |
|---|---|---|---|
| C1 まっすぐ上昇してから下を向く | 立ち位置の真上へ上がり、上で真下を向き、全体の中心へ水平に移る | 壁越しに見渡せる瞬間がはっきり出る | 最後の水平移動が「ドローンの移動」に見えて間延びする。真下を向いた時点では、全体が画面の外にはみ出す |
| C2 先に真下を向いてから上昇（Powers of Ten 型） | 立ち位置で真下を向き、そのまま後退する | 部屋が他の部屋の中に縮んでいく「引き」が強い。[Powers of Ten](https://www.idfa.nl/en/film/9937e72b-8f4c-476c-b1fb-bc1898bed296/powers-of-ten/) は真上から撮り、10秒ごとに10倍ずつ引く | 壁の高さ（空間らしさ）が見えないまま平面になり、「迷路の模型」の瞬間が出ない |
| C3 弧を描いて上がる（クレーン） | 全体の中心を見ながら、後ろ上方へ弧を描く | 映画的で、全体がずっと画面に入る | 立ち位置から離れる感じが弱い。目線から始めると、最初は中心方向の壁しか見えない |
| **C4（推奨）C1 と C3 の合成** | ①水平を見たまま 1.6m→12m へ上昇（壁の上に出る）→ ②俯角を倒しながら、中心の真上へ弧状に移る（高度は対数補間）→ ③真上で一拍止める | 驚きが2段になる（壁の上に出る、迷路の模型を見下ろす）。最後は真上・北が上・全体が収まる画で、正確に止まる | パラメータが C1〜C3 より多い（6章で初期値を決める） |

補足：

- 高度は **対数で補間**する（`y = exp(lerp(ln y0, ln y1, e))`）。Powers of Ten と同じく、同じ時間で同じ倍率だけ引くので、知覚上の速さが一定になる。
- 向きは `lookAt` を使わず、**ヨー（yaw）とピッチ（pitch）を `Euler(pitch, yaw, 0, 'YXZ')` で組み立てる**。真下を向くと `lookAt` の上方向ベクトルが縮退するためである。three.js の Euler は回転順を `'YXZ'` などで指定できる（[Euler](https://threejs.org/docs/pages/Euler.html)）。同梱の r187 で検算すると、`Euler(-π/2, 0, 0, 'YXZ')` で前方は (0,-1,0)、画面の上は (0,0,-1)＝2D の上になった。
- ヨー ψ の定義：前方ベクトルは `(-sin ψ, 0, -cos ψ)`。レールの進行方向 `(dx, dz)` からは `ψ = atan2(-dx, -dz)`。最終のヨーは 0（北が上）。補間は最短回りの `Δ = wrap(0 − ψ0)`（−π〜π）を使う。
- **最後の部屋の向き**：レール（P3-A）の終点では、**全体の中心の方向を向いて**止まってほしい。浮上したときに、他の部屋が見える方向を向いているためである。同時に、`|Δ|` が小さくなり、回転による酔いが減る。R-RAIL・P3-A への申し送りとする。

### 2.2 透視投影から正射投影への移り方

| 案 | 方法 | 評価 |
|---|---|---|
| P1 透視のまま高く上がる | 画角は固定で、高度だけ上げる | 壁が中心から外へ倒れて見え続け、正射にはならない。壁を消さない限り、2Dと一致しない |
| P2 正射へ即時に切り替える | ある時刻に `OrthographicCamera` へ差し替える | 切り替えの瞬間に、壁の側面が一斉に消える「ポップ」が出る（画角 60°、720p で端の壁上端が約26px跳ぶ。下の検算） |
| P3 2つの画のクロスフェード | 透視と正射を別々に描画し、合成する | 描画が2回必要で、スマホの負担が倍になる。壁が二重像になる |
| P4 投影行列の補間 | 透視と正射の行列を要素ごとに線形補間する（[MacIntosh, Generalized Projection Matrices](https://ar5iv.arxiv.org/html/2208.09549)）。three.js の実装例として、透視・正射・逆遠近を連続に移る [reverse-perspective-threejs](https://github.com/bntre/reverse-perspective-threejs) がある | 連続で美しい。ただし `projectionMatrix` と逆行列を自前で管理する必要がある。`updateProjectionMatrix()` を呼ぶと上書きされる。レンダラーの `isOrthographic` 判定（後述）が中間状態に合わない。補間が知覚上で等速にならない |
| **P5（推奨）ドリーズーム → 画角 1° で正射へ** | 真上を向いた後、**床の写る大きさを一定に保ったまま**、画角を 60°→1° に絞り、高度を上げる。1° に達した時刻で OrthographicCamera に切り替える | 標準 API（`fov`、`position`、`updateProjectionMatrix()`）だけで済む。床は最初から最後まで最終の画と一致し、壁の倒れだけが消えていく。切り替え時の跳びは 0.4px 以下で見えない |

P5 の根拠：

- ドリーズームは、カメラを被写体から離しながら画角を絞り、被写体の大きさを一定に保つ撮影技法で、背景との遠近感が連続して変わる（[Dolly zoom](https://Www.wikipedia.org/wiki/Dolly_zoom)）。ここでの「被写体」は床面で、変わるのは壁の倒れである。
- 「画角を 0 近くまで絞ってから正射へ切り替える」のは、Babylon.js フォーラムでも示されている手順である（[forum.babylonjs.com](https://forum.babylonjs.com/t/how-to-switch-perspective-to-orthographic-with-correct-settings/56906)）。
- `PerspectiveCamera.fov` は**垂直方向**の画角（度）。プロパティを変えたら `updateProjectionMatrix()` を呼ぶ必要がある。`near` は 0 より大きくなければならない（[PerspectiveCamera](https://threejs.org/docs/pages/PerspectiveCamera.html)）。OrthographicCamera は `left/right/top/bottom/near/far/zoom` で決まる（[OrthographicCamera](https://threejs.org/docs/pages/OrthographicCamera.html)）。
- 同梱 r187 のソースでは、`isOrthographic` はカメラごとの **uniform** として設定されていた（`three.module.js` の `p_uniforms.setValue( _gl, 'isOrthographic', camera.isOrthographicCamera === true )`）。シェーダーの再コンパイル条件に、カメラの種類は入っていない。Lambert の拡散反射は視線方向に依存しない（`RE_Direct_Lambert`）。したがって、切り替えで陰影は変わらない。

**検算**（同梱の three.js r187 を node で実行。1280×720、余白 上24・下72・左右16px、縮尺 s=5.64 px/m）：

| 画角 | 高度 H | 床の四隅の誤差 | 高さ6mの壁の上端の誤差（最大） |
|---|---|---|---|
| 60° | 110.5 m | 1.9e-13 px | 26.3 px |
| 20° | 361.9 m | 4.6e-13 px | 7.7 px |
| 5° | 1,461 m | 1.9e-12 px | 1.9 px |
| **1°** | **7,312 m** | 9.2e-12 px | **0.38 px** |
| 正射 | — | 1.1e-13 px | 1.1e-13 px |

床（水平面）は、真上からなら画角によらず2D配置と一致する。違いは壁の上端だけで、画角 1° まで絞れば 0.5px 未満になる。1920×1080 では 0.40px、390×844（縦長）では 0.07px だった。

---

## 3. 壁の扱いの比較

評価軸：(a) 最終の画が2Dツリーマップとして読めるか、(b)「さっきまでいた空間だ」と分かるか、(c) 実装と性能、(d) シーク時の決定性。

| 案 | (a) 2Dとして | (b) 空間の記憶 | (c) 実装・性能 | 評価 |
|---|---|---|---|---|
| W1 **そのまま残す（推奨）** | ○ 正射の真上では、壁の上面（幅0.3m）が区切り線になる。1階層目と2階層目は同じ太さに見える | ◎ 迷路の模型を見下ろす画が、そのまま平面に移る | ◎ 追加なし | 採用 |
| W2 床へ沈める（`scale.y→0`） | ○ | △ 上昇の途中で空間が消え、模型の瞬間がなくなる。早めに沈めるほど驚きが減る | ○ インスタンス行列の更新が毎フレーム必要 | 不採用（ただし、低くする演出の余地としてパラメータは残す） |
| W3 透明にする | △ 半透明の重なりで区切り線がにじむ | ○ | △ 透明物の描画順の問題。`transparent` の切り替えにはマテリアルの更新が要る | 不採用 |
| W4 線だけ残す（EdgesGeometry 等） | ○ | △ 「壁」から「線」への置き換えが見え、別物に見える | △ 別のジオメトリが要る。線幅は WebGL ではほぼ 1px 固定 | 不採用 |

W1 の補足：

- 正射では壁の側面が見えない（視線と平行になる）。1階層目（6m）と2階層目（2.5m）の区別は、最終の画では付かない。2Dツリーマップの慣習（親の境界を太くする）に寄せたい場合は、壁ではなく **SVG 側で親区画の名前を目立たせて**階層を示す（4章）。壁の太さを変えると、2Dとの一致が崩れる。
- 壁の上面の色（`WALL_COLOR` を Lambert で照らした色）が、最終の区切り線の色になる。P4-B の SVG で区切り線を重ねる場合は、`renderedColor()`（7.4節）で同じ色を計算する。

---

## 4. 床のラベル（費目名と金額）

### 4.1 方式の比較

| 案 | 内容 | 評価 |
|---|---|---|
| L1 最初から床に描いておく | 歩いている間も、床に大きな文字が見える。[Dogville](https://fontsinuse.com/uses/6391/dogville) は、セットの壁や通りを床の白い輪郭線と文字で示した | 目線では斜めに潰れて読めない。壁面文字（P2-E）と二重になる。冒頭から「床に区画名＝地図」と気づかれ、種明かしの驚きが減る |
| L2 上昇中に 3D の床文字（troika-three-text 等）をフェードイン | 空間の中に描かれた文字になる | 最終の2D（SVG）の文字と、書体・位置・にじみが一致しない。文字系が2つになる |
| **L3（推奨）DOM の SVG オーバーレイを、平面化（R3）の終盤にフェードイン** | 最終の2Dツリーマップと**同じ SVG 要素**を、透明度だけ変えて出す | 平面化の間は床の写り方が最終と同じなので、オーバーレイは静的でよい（2.2節の検算）。最終の画と完全に一致する。文字がくっきりし、支援技術でも読める |

### 4.2 推奨の出し方（L3）

- **時点**：平面化（R3）の開始から 2.3秒後（u=16.8）から。このとき 1280×720 で壁の上端のずれは約4.4px、最初のラベルが出そろう u=17.3 では約1.2pxになる（6.2節の初期値で計算）。それより前に出すと、斜めに倒れた壁の上に文字が浮いて見える。
- **順序**：**順路の順（小さい部屋 → 最後の社会保障関係費）**に、時間差でフェードインする（1件 0.5秒、全体の時間差の幅 2.0秒）。歩いた順番を思い出させるためである。親区画（1階層目）の名前は最後にまとめて出す。
- **内容**：`費目名` と `金額` の2行。金額の書式（例「39.1兆円」か「39兆559億円」か）は、字幕原稿（P3-E）とそろえる（論点 Q4）。
- **はみ出しの規則**（P4-B が実装）：矩形の画面上の幅・高さ（px）から、「2行が入る → 内側」「1行だけ入る → 名前のみ（金額は省く）」「入らない → 余白の帯へ引き出し線」の順に決める。判定は `fitTransform()` の `s` から計算し、端末ごとに変わってよい（シークの決定性は「同じ時刻・同じ画面寸法なら同じ画」で保つ）。
- **階層**：1階層目の名前（例「国債費 31.3兆円」）は、親矩形の左上の角に太字で小さく出す。子のラベルとは重ねない。
- **アクセシビリティ**：SVG の各 `<rect>` は塗りなし（`fill="none"`）で置いておき、`<title>` に名前と金額を入れる。画面には床（3D）が見え、読み上げには SVG が使われる。

---

## 5. 縦長画面でツリーマップ全体を収める

- **配置は変えない**。`layoutTreemap(..., { aspect: 1 })` の結果は端末によらず同じにする（歩いた空間と、最後の画が同じでなければならない）。縦長に合わせて配置し直したり、90°回したりはしない（回すと「北が上」の2Dと一致しなくなる）。
- **収め方**：画面から UI の帯とセーフエリアを除いた「利用可能な矩形」に、縦横比を保って収める（`s = min(availW/mapW, availH/mapH)`）。縦長では幅で決まり、上下に帯が余る。
  - 上の帯：表題（例「令和8年度 一般会計歳出 122兆3,092億円」）。
  - 下の帯：小さい部屋の引き出し線つきラベル、シークバー（R-UI）。
- **セーフエリア**：`env(safe-area-inset-*)` は、切り欠きや角丸を避ける安全領域の内側までの距離を与える（[MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/env)）。iOS で値を得るには `<meta name="viewport" content="..., viewport-fit=cover">` が要る（[WebKit Bugzilla 190771](https://bugs.webkit.org/show_bug.cgi?id=190771) の議論）。JS からは、CSS 変数に写した値を `getComputedStyle` で読み、`insets` として `fitTransform()` に渡す。
- **カメラの合わせ方**（透視・正射の両方で同じ式）：利用可能な矩形の中心 `(cxPx, cyPx)` に全体の中心が来るよう、**カメラの xz を ずらす**（`camX = mapCx + (vw/2 − cxPx)/s`、`camZ = mapCz + (vh/2 − cyPx)/s`）。真下を向いた透視では、床上でのカメラ位置のずれは画面上でそのまま平行移動になるため、`setViewOffset` は不要。
- 目安（余白 上24＋下72＋セーフエリア34、左右16px）：

| 画面（CSS px） | s（px/m） | 区切り線（0.3m）の太さ | 画角60°での高度 H1 | 画角1°での高度 Hend |
|---|---|---|---|---|
| 1280×720 | 5.64 | 1.7 px | 110 m | 7,312 m |
| 1920×1080 | 8.59 | 2.6 px | 109 m | 7,204 m |
| 390×844（縦長） | 3.24 | 0.97 px | 226 m | 14,939 m |

縦長では、区切り線が 1px を切る。細く見える場合は、最終の画でだけ SVG の区切り線（`stroke-width = max(0.3·s, 1)` px）を重ねる。この場合も、線の中心は境界線と一致するので、一致判定は崩れない（論点 Q5）。

---

## 6. 秒数とパラメータの初期値

### 6.1 タイムライン（種明かしの開始 `T0` からの経過秒 `u`）

| 区間 | u（秒） | 内容 | 音のきっかけ（R-AV・P5-B へ） |
|---|---|---|---|
| R0 間 | 0.0–2.5 | 社会保障関係費の部屋で、全体の中心を向いて止まる。足音が止まる | 環境音を 0.8秒で無音へ |
| R1 浮上 | 2.5–6.5 | 水平を見たまま 1.6→12m（対数補間）。俯角は 0→−12°（後半で倒す）。壁の上に出て、他の部屋の壁が地平まで並ぶ | 低い持続音が立ち上がる |
| R2 俯瞰へ | 6.5–13.5 | 12m→H1（対数補間）。xz は中心の真上へ。俯角は −12°→−90°、ヨーは ψ0→0。順路の線を描く（9.0–13.0） | 持続音が上昇 |
| R2h 一拍 | 13.5–14.5 | 真上・画角60°で止まる（迷路の模型の画） | 音を保つ |
| R3 平面化 | 14.5–18.0 | 床の写りを一定にしたまま、画角 60°→1°（`1/H` を線形補間）。人影・格子線を消す（14.5–17.0）。ラベルを出す（16.8–19.8） | 平面化の完了（18.0）で和音が解決する |
| 切替 | 18.0 | OrthographicCamera へ切り替え（見た目は変わらない） | — |
| R4 余韻 | 18.0– | 2Dツリーマップとして静止。表題（20.5–）。順路の線は 18.0–19.0 で消す（論点 Q2） | 余韻のあと終了 |

種明かしの本体は約20秒。余韻は最低6秒取り、全体の終了時刻はタイムライン（P3-B）で決める。

7.3 の擬似コードを node で 0.05秒刻みに実行し、区間の境目で位置・ピッチ・ヨーが跳ばないことを確かめた（1280×720、開始ヨー 2.4rad）。主な値：u=13.5 で (55.3, 110.5, 59.6)・ピッチ −90°・ヨー 0。u=17.95 で高度 7,306m・画角 1.00°。u=18.0 で正射。

### 6.2 パラメータ（`REVEAL_DEFAULTS`）

```js
export const REVEAL_DEFAULTS = {
  // 時刻（秒、種明かし開始からの経過）
  hold: [0.0, 2.5],
  rise: [2.5, 6.5],
  crane: [6.5, 13.5],
  beat: [13.5, 14.5],
  flatten: [14.5, 18.0],          // 終点で正射へ切り替える
  routeDraw: [9.0, 13.0], routeFade: [18.0, 19.0],
  extrasFade: [14.5, 17.0],       // 人影・格子線・「あなた」の人影
  labels: { start: 16.8, each: 0.5, spread: 2.0 },
  title: [20.5, 21.5],

  // 幾何
  eyeY: 1.6,                      // config.EYE_HEIGHT
  riseY: 12,                      // 6mの壁の上に出る高さ（壁の倍）
  risePitchDeg: -12,              // R1 の終わりの俯角
  fovEyeDeg: 60,                  // 歩行中と同じ（camera.js の値）
  fovEndDeg: 1,                   // ここで正射へ切り替える
  orthoY: 100, orthoNear: 1, orthoFar: 200,
  insetsPx: { top: 24, right: 16, bottom: 72, left: 16 }, // + safe-area
  wallHeightScaleEnd: 1.0,        // 1.0 = 沈めない（W1）。試すときだけ下げる

  // 霧（高度に比例して遠ざける。scene.fog の付け外しはしない）
  fogNearPerH: 4, fogFarPerH: 12,
};
```

---

## 7. 純関数のインタフェースと擬似コード

### 7.1 置き場所と持ち場

- `site/js/camera/fit.js`（新規、P4-A が持つ）：`fitTransform()`、`worldToScreen()`。**P4-B（`overlay2d.js`）と V-P4 はこれを import するだけ**にし、変換の式を2か所に書かない。
- `site/js/camera/reveal.js`（P4-A）：`planReveal()`、`revealState()`（純関数）、`applyRevealState()`（three のオブジェクトに反映する唯一の非純関数）。
- 全体の時刻 `t` から：`t < T0` ならレール（`rail(t)`）、`t ≥ T0` なら `revealState(t − T0, ...)`。`T0` はタイムライン（P3-B）が決める。

### 7.2 型

```ts
type Viewport = { width: number; height: number; insets: {top,right,bottom,left} }; // CSS px

type Fit = { s: number /*px/m*/, cxPx: number, cyPx: number, mapCx: number, mapCz: number,
             camX: number, camZ: number /* 真下を向いたときのカメラ xz */ };

type RevealState = {
  phase: 'hold'|'rise'|'crane'|'beat'|'flatten'|'final';
  camera: {
    kind: 'perspective' | 'orthographic';
    position: [x, y, z];
    yaw: number; pitch: number;            // rad、Euler(pitch, yaw, 0, 'YXZ')
    fov?: number; near: number; far: number; // perspective（fov は度・垂直）
    frustum?: { left, right, top, bottom }; // orthographic（world m）
  };
  fog: { near: number; far: number };
  walls: { heightScale: number };
  extras: { opacity: number };             // 人影・格子線・あなたの人影
  route: { draw: number /*0..1*/, opacity: number };
  labels: { opacityAt: (order: number) => number }; // 順路の順位 → 不透明度
  title: { opacity: number };
};
```

### 7.3 擬似コード

```js
// ---- fit.js ----
export function fitTransform(layout, vp) {
  const { width: vw, height: vh, insets: m } = vp;
  const aw = vw - m.left - m.right, ah = vh - m.top - m.bottom;
  const s = Math.min(aw / layout.width, ah / layout.height);
  const cxPx = m.left + aw / 2, cyPx = m.top + ah / 2;
  const mapCx = layout.width / 2, mapCz = layout.height / 2;
  return { s, cxPx, cyPx, mapCx, mapCz,
           camX: mapCx + (vw / 2 - cxPx) / s,
           camZ: mapCz + (vh / 2 - cyPx) / s };
}
// 2D（x, y 下向き, m）→ 画面（CSS px）。overlay2d と一致判定はこれだけを使う
export const worldToScreen = (x, y, f) => [f.cxPx + (x - f.mapCx) * f.s, f.cyPx + (y - f.mapCz) * f.s];

// ---- reveal.js ----
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const seg = (u, [a, b]) => clamp01((u - a) / (b - a));
const smooth = (x) => x * x * (3 - 2 * x);
const smoother = (x) => x * x * x * (x * (6 * x - 15) + 10);
const inOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const lerp = (a, b, k) => a + (b - a) * k;
const logLerp = (a, b, k) => Math.exp(lerp(Math.log(a), Math.log(b), k));
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rad = (d) => (d * Math.PI) / 180;

// 一度だけ作る（純）。start はレール終点の姿勢 { x, z, yaw }（rail(T0) から）
export function planReveal(layout, start, routeOrder, params = REVEAL_DEFAULTS) {
  return { layout, start, routeOrder, P: params,
           dYaw: wrapPi(0 - start.yaw) };
}

// 時刻 u（種明かし開始からの秒）と画面寸法から、状態を返す（純）
export function revealState(u, plan, vp) {
  const { P, start, dYaw } = plan;
  const f = fitTransform(plan.layout, vp);
  const halfV = vp.height / 2;
  const H1 = halfV / (f.s * Math.tan(rad(P.fovEyeDeg) / 2));   // 真上・画角60°で全体が収まる高度
  const Hend = halfV / (f.s * Math.tan(rad(P.fovEndDeg) / 2));

  let x = start.x, z = start.z, y = P.eyeY, yaw = start.yaw, pitch = 0, fov = P.fovEyeDeg;
  let phase = 'hold';

  const kR = seg(u, P.rise), kC = seg(u, P.crane), kF = seg(u, P.flatten);
  if (u >= P.rise[0]) {                         // R1 浮上
    phase = 'rise';
    y = logLerp(P.eyeY, P.riseY, smooth(kR));
    pitch = rad(P.risePitchDeg) * smooth(clamp01((kR - 0.4) / 0.6)); // 後半で倒す
  }
  if (u >= P.crane[0]) {                        // R2 俯瞰へ
    phase = 'crane';
    const e = inOutCubic(kC), e2 = smoother(kC);
    y = logLerp(P.riseY, H1, e);
    x = lerp(start.x, f.camX, e2);
    z = lerp(start.z, f.camZ, e2);
    pitch = lerp(rad(P.risePitchDeg), -Math.PI / 2, e);
    yaw = start.yaw + dYaw * e2;
  }
  if (u >= P.beat[0]) { phase = 'beat'; x = f.camX; z = f.camZ; y = H1; yaw = 0; pitch = -Math.PI / 2; }
  if (u >= P.flatten[0]) {                      // R3 平面化：1/H を線形に（壁の倒れが等速で減る）
    phase = 'flatten';
    const k = lerp(1 / H1, 1 / Hend, inOutCubic(kF));
    y = 1 / k;
    fov = (2 * Math.atan(halfV / (f.s * y)) * 180) / Math.PI; // 床の縮尺 s を一定に保つ
  }

  let camera;
  if (u >= P.flatten[1]) {                      // 切替：正射（見た目は R3 終点と同じ）
    phase = 'final';
    camera = { kind: 'orthographic', position: [f.camX, P.orthoY, f.camZ], yaw: 0, pitch: -Math.PI / 2,
               near: P.orthoNear, far: P.orthoFar,
               frustum: { left: -vp.width / 2 / f.s, right: vp.width / 2 / f.s,
                          top: halfV / f.s, bottom: -halfV / f.s } };
  } else {
    // near：カメラが壁より上なら、視錐台内の最短の奥行きは (y-6.5)*cos(対角半画角) 以上
    const near = Math.max(0.05, 0.6 * (y - 6.5));
    const far = y + 2 * Math.hypot(plan.layout.width, plan.layout.height);
    camera = { kind: 'perspective', position: [x, y, z], yaw, pitch, fov, near, far };
  }

  const extrasK = seg(u, P.extrasFade);
  const L = P.labels;
  const n = plan.routeOrder.length;
  return {
    phase, camera,
    fog: { near: Math.max(30, P.fogNearPerH * y), far: Math.max(300, P.fogFarPerH * y) },
    walls: { heightScale: lerp(1, P.wallHeightScaleEnd, smooth(kF)) },
    extras: { opacity: 1 - smooth(extrasK) },
    route: { draw: smooth(seg(u, P.routeDraw)), opacity: 1 - smooth(seg(u, P.routeFade)) },
    labels: { opacityAt: (i) => smooth(clamp01((u - (L.start + (n > 1 ? (i / (n - 1)) * L.spread : 0))) / L.each)) },
    title: { opacity: smooth(seg(u, P.title)) },
  };
}

// 状態を three に反映する（唯一の非純関数）。rig は main.js が作って渡す
export function applyRevealState(st, rig, vp) {
  const c = st.camera;
  const cam = c.kind === 'orthographic' ? rig.orthoCam : rig.perspCam;
  cam.position.set(...c.position);
  cam.quaternion.setFromEuler(rig._euler.set(c.pitch, c.yaw, 0, 'YXZ'));
  if (c.kind === 'perspective') { cam.fov = c.fov; cam.aspect = vp.width / vp.height; }
  else Object.assign(cam, c.frustum);
  cam.near = c.near; cam.far = c.far; cam.zoom = 1;
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  rig.scene.fog.near = st.fog.near; rig.scene.fog.far = st.fog.far;   // fog オブジェクトは差し替えない
  rig.walls.scale.y = st.walls.heightScale;                         // 1.0 のままなら何もしない
  rig.extrasMaterials.forEach((m) => { m.opacity = st.extras.opacity; }); // transparent は最初から true
  rig.route.setDrawRange(st.route.draw); rig.route.material.opacity = st.route.opacity;
  rig.overlay.setLabelOpacity(st.labels.opacityAt);                 // overlay2d（P4-B）
  rig.overlay.setTitleOpacity(st.title.opacity);
  return cam;                                                        // renderer.render(scene, cam)
}
```

### 7.4 実装上の注意（three.js r187）

1. **霧**：`scene.fog` の付け外しや差し替えはしない。同梱ソースでは、`material.fog === true && materialProperties.fog !== fog` のときシェーダーを作り直す（`three.module.js`）。シークのたびに引っかかりが出るので、`near/far` の値だけを動かす。
2. **透明度**：人影・格子線・順路の線のマテリアルは、最初から `transparent: true` にして `opacity` だけを動かす（切り替えるとマテリアルの更新が要る）。
3. **床の色を2Dと合わせる**：three.js は16進数の色を sRGB として受け取り、Linear-sRGB で計算し、出力時に sRGB へ戻す（[Color Management](https://threejs.org/manual/en/color-management)）。Lambert の床は、同梱ソースでは `出力(linear) = albedo × (環境光 + 平行光 × cosθ) / π`（`BRDF_Lambert = RECIPROCAL_PI * diffuseColor`、`getAmbientLightIrradiance` は環境光の色をそのまま返す）。現在の照明では、水平面は albedo の約1.09倍（線形）になる。床は影がなければ照明が一様なので、次のどちらかにする。
   - (推奨) 床を `MeshBasicMaterial`（照明なし）にする。出力が `floorColor()` の色そのものになる。トーンマッピングを入れる場合は、床に `toneMapped: false` を付ける（[Material.toneMapped](https://threejs.org/docs/pages/Material.html)）。
   - (代替) Lambert のまま、`palette.js` に `renderedColor(albedo, lights, normal)` を置き、P4-B はその色で塗る。P5-A で影を入れる場合は、R3 の間に影を消す（`LightShadow.intensity` → 0。同梱ソースで `intensity` プロパティを確認済み）。
4. **カメラは2台を常駐させる**（`perspCam`、`orthoCam`）。生成・破棄をフレームごとにしない。
5. `Vector3.project(camera)` は `matrixWorldInverse` と `projectionMatrix` を使う（同梱ソース）。一致判定の前に `updateMatrixWorld()` と `updateProjectionMatrix()` を必ず呼ぶ。
6. 歩行中の `near = 0.05` のまま高度 200m へ上がると、奥行きの精度が足りず、床の格子線（高さ0.02m）がちらつく。7.3 の `near` の式（壁より上なら `0.6·(y−6.5)`）を使う。
7. **動きを減らす設定**：`prefers-reduced-motion: reduce` は、ズームなど動きの多い表現を減らす希望を示す（[MDN](https://developer.mozilla.org/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)）。該当する場合は R1〜R3 を、空の色への 0.6秒のフェードアウト → 最終の画への 0.6秒のフェードインに置き換える（u の関数のまま）。

---

## 8. 2Dツリーマップとの一致の確かめ方と許容誤差

V-P4 の手順。`window.__wit` に `revealCheck(t)` を足し、Playwright から呼ぶ。

### 8.1 数値の判定（描画を見ない、幾何の判定）

```js
function revealCheck(t) {
  seek(t);                                          // 純関数で状態を作り、applyRevealState まで実行
  const cam = activeCamera; cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const vw = innerWidth, vh = innerHeight, f = fitTransform(layout, viewport());
  const px = (x, y, z) => { const p = new THREE.Vector3(x, y, z).project(cam);
                            return [(p.x + 1) / 2 * vw, (1 - p.y) / 2 * vh]; };
  const out = [];
  for (const n of layout.nodes.filter((n) => n.depth >= 1)) {
    const h = wallHeight(n.depth);
    for (const [x, y] of [[n.x0, n.y0], [n.x1, n.y0], [n.x1, n.y1], [n.x0, n.y1]]) {
      const [ex, ey] = worldToScreen(x, y, f);
      const [fx, fy] = px(x, 0, y), [wx, wy] = px(x, h, y);
      out.push({ id: n.id, floorErr: Math.hypot(fx - ex, fy - ey), wallTopErr: Math.hypot(wx - ex, wy - ey) });
    }
    const r = overlay.rectOf(n.id).getBoundingClientRect();         // SVG の実際の位置
    const [ax, ay] = worldToScreen(n.x0, n.y0, f), [bx, by] = worldToScreen(n.x1, n.y1, f);
    out.push({ id: n.id, svgErr: Math.max(Math.abs(r.left - ax), Math.abs(r.top - ay),
                                          Math.abs(r.right - bx), Math.abs(r.bottom - by)) });
  }
  return out;
}
```

画面座標への変換は `(ndc.x+1)/2·幅`、`(1−ndc.y)/2·高さ` で、y は上下を反転する（three.js フォーラムでの開発者の説明：[discourse.threejs.org](https://discourse.threejs.org/t/how-to-converting-world-coordinates-to-2d-mouse-coordinates-in-threejs/2251)）。`Vector3.project` はワールド座標を NDC へ投影する（[Vector3](https://threejs.org/docs/api/en/math/Vector3)）。

| 判定 | 時刻 | 許容 | 意味 |
|---|---|---|---|
| A1 床の四隅 vs `worldToScreen` | 最終（u ≥ 18.0） | ≤ 0.01 px | 計算の取り違え（軸の向き、余白、ずらし）の検出。理論値は 1e-12 px |
| A2 壁の上端の四隅 vs `worldToScreen` | 最終 | ≤ 0.01 px | 正射になっていることの確認 |
| A3 切替直前（u = 18.0 − 1/60）の壁の上端 | 透視・画角1° | ≤ 0.5 px | 切り替えの跳びが見えないこと |
| A4 床の四隅 | R3 の全区間（0.25秒刻み） | ≤ 0.01 px | 平面化の間、床の写りが動かないこと（ラベルを静的に置ける前提） |
| A5 SVG の矩形 vs `worldToScreen` | 最終 | ≤ 0.5 CSS px | オーバーレイの座標変換の誤りの検出 |
| A6 ラベル | 最終 | 内側ラベルは自分の矩形の内側に収まる。引き出し線のラベルは、互いに重ならない | 読めること |

### 8.2 画素の判定（描画結果）

- B1 **区切り線の位置**：最終フレームのキャンバスだけを撮る（オーバーレイは隠す）。各境界線の中点で、線に直交する方向に画素を走査し、壁の色の帯の中心を求める。`worldToScreen` の境界位置との差は **≤ 1 デバイス px**。
- B2 **床の色**：各部屋の内側（矩形を 3px 内側に縮めた中心の 5×5 画素の中央値）と、期待色（`MeshBasicMaterial` なら `floorColor()` の sRGB。Lambert なら `renderedColor()`）の差は、各チャンネルで **≤ 2/255**（Lambert のときは ≤ 4/255）。
- B3 **全体の差分**：参照画像（P4-B の SVG を同じ寸法でラスタライズし、塗りと区切り線を付けて、ラベルは除く）との差が 24/255 を超える画素は、全体の範囲の画素の **≤ 0.5%**（区切り線のアンチエイリアス分）。
- C **決定性**：同じ t へ、異なる直前の状態（0秒、t−10秒、終端）からシークし、3枚が画素単位で一致する（最大差 ≤ 1/255）。

**許容誤差の根拠**：区切り線（壁の上面 0.3m）の太さは、縦長 390×844 で 0.97px、1080p で 2.6px（5章）。ずれが線の太さの半分（約0.5px）を超えると、線と線の対応が目で分かるほど崩れる。そこで、数値判定は 0.5 CSS px、画素判定はアンチエイリアス分を見込んで 1 デバイス px とする。計画（`docs/plan.md` の V-P4）の「≤2px」より厳しくする。

**試す画面寸法**：1280×720、1920×1080、390×844（縦長）、844×390、768×1024。DPR は 1・2・3。

---

## 9. 驚きを強める演出の案

採否は Q-P5／矢崎さんの判断。推奨度の順に並べる。

1. **間と無音（R0）**：足音と環境音を止め、2.5秒何も起きない。直前まで続いた「歩く」リズムを断つことで、上昇が「出来事」になる。
2. **壁の上に出る瞬間（R1）**：6mの壁の倍（12m）まで、水平を見たまま上がる。壁が視界の下へ沈み、他の部屋の壁が地平まで並ぶ。「部屋の外にも部屋があった」が最初の驚き。
3. **迷路の模型の一拍（R2h）**：真上・画角60°で1秒止める。『シャイニング』で、ジャックがホテルのロビーで迷路の模型をのぞき込むと、真上からの視点が、実際の迷路を歩く妻子の画へつながる場面が下敷き（[filmsite.org](https://www.filmsite.org/shin2.html)、撮影の仕組みは [comicbook.com](https://comicbook.com/movies/news/the-shining-maze-model-shot-special-visual-effects-explained)）。
4. **平面化（R3）**：ドリーズームで、空間が「チャート」へ吸い込まれる。床は動かず、壁の倒れだけが消える（[Dolly zoom](https://Www.wikipedia.org/wiki/Dolly_zoom)）。
5. **歩いた順路を線で示す（R2 で描く）**：最初の小部屋から、この部屋までの経路を床に描く。描く速さは、歩いた3〜4分を約4秒に縮めた「早回し」。最終の画に残すかは論点 Q2。
6. **「あなた」の人影**：R0 で、カメラの真下（立っていた位置）に人影を1体置く。上昇すると、自分が立っていた場所に人が残って見える（Powers of Ten の、ピクニックの人物から引いていく構図。[IDFA](https://www.idfa.nl/en/film/9937e72b-8f4c-476c-b1fb-bc1898bed296/powers-of-ten/)、[Cooper Hewitt](https://collection.cooperhewitt.org/objects/35457285)）。人影は R3 で他の人影と一緒に消す（2Dとの一致のため）。
7. **余韻の一文**：「あなたが歩いたのは ○○m、○分。ここは 122.3兆円の ○% にあたる部屋でした」。データから計算する（P3-E と協議）。

参考になる作例：

- **Dogville（2003）**：防音スタジオの床に描いた輪郭線で町を表し、冒頭は真上からの俯瞰で、町の配置が床の線にすぎないと分かる（[inreviewonline.com](https://inreviewonline.com/2024/04/25/dogville/)、[lib.english.cam.ac.uk](https://lib.english.cam.ac.uk/dvds/details/21893.html)）。床の家や通りには、名前が白いペンキで描かれていた（[Fonts In Use](https://fontsinuse.com/uses/6391/dogville)）。本作と逆の順（俯瞰が先）なので、「先に見せない」ことの価値を確かめる参考にもなる。
- **The Upshot「A 3-D View of a Chart That Predicts The Economic Future: The Yield Curve」（2015、Gregor Aisch・Amanda Cox）**：3D の利回り曲線から、カメラを側面や真上へ回して、2D の読み方へつなげる（[nytimes.com](https://www.nytimes.com/interactive/2015/03/19/upshot/3d-yield-curve-economic-growth.html)、解説 [visualisingdata.com](https://visualisingdata.com/2015/03/when-3d-works/)）。データ可視化で「3D から 2D の読みへ」カメラを移す先例。

---

## 10. 判断が必要な論点

- **Q1 縦長での配置の向き**：配置を正方形近く（`aspect: 1`）に固定し、縦長では上下に帯が余る、で良いか。（推奨：はい。歩いた空間と同じでなければ種明かしにならない）
- **Q2 順路の線を最後に残すか**：最終の画を「純粋な2Dツリーマップ」にするか（線は 18–19秒で消す。推奨）、「歩いた跡つきのツリーマップ」にするか。
- **Q3 床を照明なし（`MeshBasicMaterial`）にするか**：2Dとの色の一致が簡単になる。目線のときの見た目は、明るさ以外ほぼ変わらない。P5-A で壁の影を入れる案と衝突するため、P5-A と一緒に決める。
- **Q4 ラベルの金額の書式**：「39.1兆円」か「39兆559億円」か。字幕・壁面文字とそろえる。
- **Q5 縦長での区切り線の太さ**：390px 幅では 0.97px と細い。最終の画でだけ SVG の区切り線（最低1px）を重ねるか。
- **Q6 1階層目と2階層目の区別**：最終の画では、壁の高さの差（6m／2.5m）が見えない。SVG で親区画の名前を目立たせる案（4.2）で足りるか。
- **Q7 尺**：種明かしの本体 約20秒＋余韻6秒以上。全体 3〜4分の中で妥当か（L3 ショットリストと照合）。

---

## 11. 出典

- three.js：[PerspectiveCamera](https://threejs.org/docs/pages/PerspectiveCamera.html)、[OrthographicCamera](https://threejs.org/docs/pages/OrthographicCamera.html)、[Euler](https://threejs.org/docs/pages/Euler.html)、[Vector3](https://threejs.org/docs/api/en/math/Vector3)、[Material](https://threejs.org/docs/pages/Material.html)、[Color Management](https://threejs.org/manual/en/color-management)。同梱ソース `site/vendor/three/three.module.js`・`three.core.js`（r187）：`isOrthographic` の uniform、霧によるシェーダーの作り直し、`RE_Direct_Lambert`・`BRDF_Lambert`、`Vector3.project`、`LightShadow.intensity`。
- 投影の補間：[MacIntosh, Generalized Projection Matrices（arXiv 2208.09549）](https://ar5iv.arxiv.org/html/2208.09549)、[reverse-perspective-threejs](https://github.com/bntre/reverse-perspective-threejs)、[Babylon.js フォーラム](https://forum.babylonjs.com/t/how-to-switch-perspective-to-orthographic-with-correct-settings/56906)。
- 画面座標への変換：[discourse.threejs.org](https://discourse.threejs.org/t/how-to-converting-world-coordinates-to-2d-mouse-coordinates-in-threejs/2251)。
- CSS：[MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/env)、[WebKit Bugzilla 190771](https://bugs.webkit.org/show_bug.cgi?id=190771)、[MDN prefers-reduced-motion](https://developer.mozilla.org/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)。
- 映像・可視化の作例：[Dolly zoom](https://Www.wikipedia.org/wiki/Dolly_zoom)、Powers of Ten（[IDFA](https://www.idfa.nl/en/film/9937e72b-8f4c-476c-b1fb-bc1898bed296/powers-of-ten/)、[Cooper Hewitt](https://collection.cooperhewitt.org/objects/35457285)）、The Shining（[filmsite.org](https://www.filmsite.org/shin2.html)、[comicbook.com](https://comicbook.com/movies/news/the-shining-maze-model-shot-special-visual-effects-explained)）、Dogville（[inreviewonline.com](https://inreviewonline.com/2024/04/25/dogville/)、[lib.english.cam.ac.uk](https://lib.english.cam.ac.uk/dvds/details/21893.html)、[Fonts In Use](https://fontsinuse.com/uses/6391/dogville)）、The Upshot Yield Curve（[nytimes.com](https://www.nytimes.com/interactive/2015/03/19/upshot/3d-yield-curve-economic-growth.html)、[visualisingdata.com](https://visualisingdata.com/2015/03/when-3d-works/)）。
