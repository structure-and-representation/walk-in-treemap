# 種明かし：組み込み方

> **2026-12-12 統合担当より**：本編（`docs/flat/js/main.js`）に組み込み済み。時間割は統合で調整した（R1 2.5–6.0 で 20m まで、R2 6.0–15.0、R2h 15.0–15.4、R3 15.4–18.0、線を描く 8.5–13.5 など。全体 32秒は同じ）。
> 正は `REVEAL_DEFAULTS` と `notes/playthrough-report.md` 3章。下の1章の表は組み込み前の値。5章の依頼1・2 は対応済み（`setLineOpacity`、FrameState の `reveal`・`text3d`）。
> 本編の余白は下を 128px にした（字幕と操作部のため）。終わりの画面は幕で覆わず、余白に表題・縮尺・出典・「もう一度」を置いた。

作成：2026-12-12（種明かし担当）。対象：統合担当。設計は `notes/reveal.md`（6章の秒数・7章の擬似コード）、2D の重ね表示は `notes/overlay-integration.md`、差し込み口は `notes/architecture.md` 5章。

| ファイル | 役割 |
|---|---|
| `docs/flat/js/camera/reveal.js` | 純関数（three・DOM なし）。`planReveal` → `revealState(u, plan, viewport)` → `toFrameState(st, t)`。順路の線の形（`routeSegmentsFromRail`、`buildRouteRibbon`、`ribbonDrawCount`） |
| `docs/flat/js/camera/reveal.test.mjs` | `node docs/flat/js/camera/reveal.test.mjs`（242項目、約2秒） |
| `docs/flat/dev/reveal.html` | 確認ページ。本編の場面モデル・舞台（`data.js`・`model.js`・`stage.js`・`apply.js`・`views.js`）を読み込むだけで、種明かしだけを再生する |
| `notes/screens/reveal-capture.py` | 確認ページの一覧画像と一致判定（数値・画素）。`docs/` を :8767 で配信して実行 |

## 1. 時間割（u = 種明かし開始 T0 からの秒）

`REVEAL_DEFAULTS`（`reveal.md` 6.2 の値。timeline.json の `reveal.phases` と同じ区切り）。全体で **32秒**（種明かし 28秒＋終わりの画面 4秒）。`plan.duration` が 32。

| u | 内容 |
|---|---|
| 0–2.5 | R0 間（目線、止まる） |
| 2.5–6.5 | R1 浮上 1.6→12m（水平を見たまま、後半で −12°） |
| 6.5–13.5 | R2 中心の真上へ（真下を向き、北が上へ回る）。順路の線を描く 9–13 |
| 13.5–14.5 | R2h 一拍（真上・画角60°） |
| 14.5–18.0 | R3 平面化（床の縮尺を保って画角を絞る）。人影・格子線を消す 14.5–17。ラベル 16.8–19.8。SVG の区切り線 17.4–18.0 |
| 18.0 | 正射へ切り替え（見た目は変わらない） |
| 18–28 | R4 余韻。順路の線を消す 18–19（既定）。表題 20.5–21.5 |
| 28–32 | 終わりの画面（`endCard.opacity` が 28.0–28.6 で 0→1） |

T0 は timeline.json の `reveal.start`（201.7秒。レールの実際の長さで変わるなら、レールの終点の時刻）。

## 2. 正射へ切り替える画角（overlay-integration.md 5章の指摘への対策）

固定の 1° では、1920×1080 で壁の上端（6m）が 0.62px 跳ぶ（`reveal.test.mjs` の参考表示で再現：0.616px）。
**画面ごとに、跳びが 0.4px（`switchJumpPx`）以下になる画角を求め、1°（`fovEndMaxDeg`）を上限にする**ようにした（`switchFov(f, wallTop)`）。
床の点が画面中心から r px にあると、壁の上端は r·h/(H−h) px 外へずれるので、全体の四隅の r で H を決める。

| 画面 | 切替の画角 | 高さ | 跳び |
|---|---|---|---|
| 1280×720 | 1.000° | 7,311m | 0.377px |
| 1920×1080 | 0.650° | 10,700m | 0.400px |
| 2560×1440 | 0.468° | 14,518m | 0.400px |
| 390×844 | 1.000° | 14,938m | 0.109px |
| 844×390 / 768×1024 | 1.000° | 8,405m / 8,816m | 0.161 / 0.366px |

near は「カメラが壁より上なら、視錐台の中で最も近い物は (y − 壁の高さ − 0.2)·cos(対角の半画角) より遠い」から決める（`reveal.md` の 0.6·(y−6.5) を画面比に合わせて一般化）。テストで平面化中・最後のフレームのすべての四隅が near/far の内側にあることを確かめている。

## 3. main.js への組み込み

```js
import { planReveal, revealState, toFrameState, routeSegmentsFromRail, buildRouteRibbon, ribbonDrawCount } from './camera/reveal.js';
import { createTreemap2D } from './overlay/treemap2d.js';
import { GRID_OPACITY } from './config.js';

// 開始の姿勢 = レールの終点（契約の yaw。2D の atan2）。終点で全体の中心を向いていること（route-plan.md）
const end = rail.at(rail.duration);                    // { x, y, yaw }（rail.js の形に合わせて読み替える）
const segments = routeSegmentsFromRail(rail);           // 暗転（phase 'dip' か fade > 0.5）で折れ線を区切る
const plan = planReveal({
  layout: model.bounds, start: { x: end.x, y: end.y, yaw: end.yaw },
  wallHeights: model.wallHeights,                       // 最も高い壁で near と切り替えの画角を決める
  route: { segments },
  routeMode: params.get('route') ?? 'fade',             // 'fade'（既定）| 'keep' | 'hide'
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
});
const T0 = rail.duration;                                // または timeline.reveal.start
const director = {
  id: 'film', duration: T0 + plan.duration,
  at: (t, ctx) => (t < T0 ? walk.at(t, ctx)
    : toFrameState(revealState(t - T0, plan, { ...ctx.viewport, insets }), t, GRID_OPACITY)),
};
```

- **viewport と insets は、3D・重ね表示・判定で同じものを渡す**（`fitTransform` に渡るため。1つでも違うと全体がずれる）。`insets` は `DEFAULT_INSETS` にセーフエリアを足した値。今の `ctx.viewport` は `{ width, height }` だけなので、insets を足すか、省略（＝`DEFAULT_INSETS`）でそろえる。
- `toFrameState` の戻り値は、FrameState の既存の項目（camera・fog・grid・walls・people・fade）に加え、**`reveal: { phase, u, route, overlay, title, endCard }`** を持つ。これは FrameState にまだない項目なので、契約変更として architecture.md 4章に足してほしい（`completeState` は未知の項目をそのまま通すので、今のままでも動く）。
- camera は契約の yaw/pitch で返す（`reveal.md` の擬似コードの yaw とは違う。換算済み）。正射は `frustum` を返し、`fit` は付けない（`applyState` は `frustum` をそのまま使う）。
- `walls.heightScale` は既定で 1（沈めない）。

### 順路の線（3D）

床の上の帯。形は純関数、three のオブジェクトは呼ぶ側で作る（確認ページと同じ）。`stage.root` に足すだけで、`buildStage` は変えない。

```js
const ribbon = buildRouteRibbon(segments, { width: 0.6, y: 0.03 });
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(ribbon.positions, 3));
const mat = new THREE.MeshBasicMaterial({ color: '#d2452b', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
const routeMesh = new THREE.Mesh(geo, mat); routeMesh.renderOrder = 1; stage.root.add(routeMesh);
// 毎フレーム（state.reveal があるとき。なければ visible = false）
geo.setDrawRange(0, ribbonDrawCount(ribbon, s.reveal.route.draw));
mat.opacity = s.reveal.route.opacity; routeMesh.visible = s.reveal.route.opacity > 0;
```

暗転でつないだ区間は別の折れ線なので、線は途切れる（四角形を作らない）。描く割合は区切りをまたいで弧長で数える。

### 2D の重ね表示（`treemap2d.js`）

```js
const ov = createTreemap2D({ container: overlayEl, layout: { ...model, route: { rooms: timeline.route } }, budget: data, fill: false });
ov.setTransform(st.fit);                         // 画面寸法が変わったときだけ（st.fit は revealState の戻り値。fitTransform と同じもの）
ov.setProgress(s.reveal.overlay.progress);       // 毎フレーム
ov.svg.querySelector('.t2d-lines').style.opacity = s.reveal.overlay.lineOpacity;   // 下の「依頼」参照
```

- `layout.route.rooms` を **歩いた順（timeline.json の `route`、14部屋）** にすると、ラベルが歩いた順に出て、歩かなかった部屋は最後にまとめて出る。`model.route.rooms`（40部屋の推奨順路）のままでも動く。
- 表題（`title.opacity`）と終わりの画面（`endCard.opacity`）は値だけ返す。確認ページでは表題を左の帯（横長）／上の帯（縦長）に置いた。

## 4. 確かめたこと

`node docs/flat/js/camera/reveal.test.mjs`（内訳の壁 2.5m と 1.1m の両方、7つの画面寸法）：
- 決定性、区間の境目で位置・向き・画角が跳ばない（1e-7 秒の前後で差 < 1e-5）、1/240 秒刻みの変化の上限。
- 最後のフレーム：105区画すべての四隅（床と壁の上端）を three.js r187 で投影して `worldToScreen` と比べ、最大 5e-13px（1280×720、1920×1080、390×844 ほか）。
- 平面化の間、床の四隅は最大 3e-11px（ラベルを静的に置ける）。切り替えの直前の壁の上端は上の表のとおり（≤ 0.4px）。
- 順路の線（fade・keep・hide、暗転での途切れ）、動きを減らす設定。

`python3 notes/screens/reveal-capture.py`（確認ページ、SwiftShader、wall2=1.1、1280×720 DPR1・390×844 DPR2）：
- 数値：床・壁の上端 ≤ 3e-13px、SVG の矩形と `worldToScreen` の差 5e-5px、切り替え直前の壁 0.377px／0.109px。
- 画素：キャンバスの区切り線（壁の上面の帯）の中心と `worldToScreen` の差 最大 0.09 デバイス px（39本／38本）。SVG の線の中心と 3D の帯の中心の差 最大 0.20 デバイス px。
- 0秒と32秒から同じ時刻へシークした画が画素単位で一致。コンソールエラーなし。

確認ページ：`http://localhost:8767/dev/reveal.html?wall2=1.1`（`&u=秒` `&route=keep` `&reduced=1` `&overlay=0` `&still=1` `&play=1`）。`window.__dev.seek(u)`・`check()`・`pixelCheck()`。

## 5. 依頼・申し送り

1. **treemap2d.js（重ね表示の担当）**：区切り線の濃さを変える API（例 `setLineOpacity(o)`）がない。確認ページは `.t2d-lines` の style を直接変えている。`setTransform` で描き直すと濃さが戻るので、API にして状態として持ってほしい。
2. **FrameState の契約（統合担当）**：`reveal`（route・overlay・title・endCard）の項目を足す。`view: 'reveal'` を使っている。
3. **レール（rail.js の担当）**：終点の姿勢（x, y, yaw）と、暗転が `phase: 'dip'` か `fade` で読めること。`routeSegmentsFromRail` は `rail.at(t)` を 0.1秒刻みで標本化するだけなので、形が違えば `segments`（2D の折れ線の配列）を直接渡してよい。確認ページは timeline.json の訪問を暗転で区切って `buildRail` を区切りごとに作り、止まる位置で切っている（本編のレールとは細部が違う）。
4. 確認ページの順路の線の色（`#d2452b`）・太さ（0.6m）は仮。
5. 終わりの画面は、確認ページでは空の色の幕（不透明度 0.94）と文で地図を覆っている。本編の UI の担当とそろえること。
