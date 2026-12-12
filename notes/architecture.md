# アーキテクチャ：場面モデルと、時刻から画を決める構造

対象：`docs/`（公開サイト）。INT-1/INT-2（推奨レイアウトと正式データの組み込み）で決めた契約。
この文書の契約（場面モデルの形、FrameState の形、差し込み口）を変えるときは、統合担当が1人で行う（plan.md 3.1 のルール3）。

## 1. 全体の流れ

```
data/budget.json ──cp──▶ docs/data/budget.json
                               │ loadBudget() + checkBudget()            data.js
                               ▼
                      buildSceneModel(data)  ───────────────▶ SceneModel   model.js（layoutWalk.js, palette.js）
                               │                                 │  ← 2D（overlay）、レール（camera）、文字も
                               ▼                                 │     ここだけを入力にする
                      buildStage(model)  ── 1回だけ ──▶ Stage    stage.js（floors, walls, people, grid）
                               │
     t ──▶ director.at(t, ctx) ──▶ 部分的な FrameState
                               │ completeState()                         views.js（純関数）
                               ▼
                      applyState(state, rig) ──▶ camera              apply.js（副作用はここだけ）
                               │
                      renderer.render(stage.scene, camera)              main.js
```

- **組み立て**（`buildSceneModel`, `buildStage`）は起動時に1回。時刻に依存しない。
- **状態**（`director.at(t, ctx)`）は t の純関数。経過時間や前回の値を持たない（同じ t → 同じ状態 → 同じ画）。
- **反映**（`applyState`）は状態を three のオブジェクトに書き込むだけ。シーン（メッシュ・フォグ・材質）の付け外しはしない。値だけを動かす。
- 依存の向き：`config` ← `palette` ← `model`（← `layoutWalk`）← `views`。この4つ（＋`data`, `format`）は three にも DOM にも依存しないので Node で動く。three を使うのは `stage`/`floors`/`walls`/`people`/`grid`/`apply`/`main` だけ。

## 2. 座標と単位

- 2D：単位 m。x は右、y は下（spike/layout.mjs と同じ）。床は (0,0)–(width,height)、正式データで約 110.59m 四方。
- 3D：x = 2D の x、**z = 2D の y**、y が高さ。床の上面が y=0。
- 方位 yaw：2D の `Math.atan2(dy, dx)`（+x が 0、+y 方向が +π/2）。camera/railPath.js の `yaw` と同じ。pitch は上が正。
  前方ベクトル = (cos yaw·cos pitch, sin pitch, sin yaw·cos pitch)。
  three への反映は `camera.quaternion.setFromEuler(new Euler(pitch, -yaw - π/2, 0, 'YXZ'))`（apply.js）。
  真上から見て画面の上が 2D の上になる姿勢は `yaw = -π/2, pitch = -π/2`。
  ※ reveal.md 7.3 の擬似コードは Euler の y 角をそのまま yaw と呼んでいる。この契約に合わせるときは `yaw_契約 = -yaw_reveal - π/2`。
- 縮尺：1億円 = 0.01㎡（1兆円 = 100㎡）。`config.js` の `AREA_PER_OKU_YEN`。

## 3. 場面モデル（SceneModel）

`buildSceneModel(data, { order?, layout?, wallHeights? })`（`docs/flat/js/model.js`）の戻り値。JSON にできる（関数を含まない）。

```js
SceneModel = {
  version: 1,
  title, unit: '億円', total,               // データの見出しと総額（億円）
  bounds: { width, height },                // m。width/height も同じ値で直下に持つ（spike 互換）
  order: [sectionName...],                  // 1階層目の語りの順（小さい順、終盤は 地方交付税交付金等 → 国債費 → 社会保障関係費）
  sections: [Section], rooms: [Room], floors: [FloorTile], walls: [WallSegment],
  doors: [Door], alcoves: [Alcove], route: Route, people: [Person],
  wallHeights: { 1: 6, 2: 2.5 }, wallThickness: 0.3,
  checks: { allDoorsOk, failing, routeCrossesNiche, layoutMs },
  warnings: [string],
}
```

### Section（1階層目の区分）
`{ id, name, value, index, routeOrder, color }` — `id` = 名前。`index` はデータの並び順、`routeOrder` は語りの順での位置。`color` は基調色（sRGB 16進）。

### Room（部屋・区画・床区画・くぼみ）
```js
{ id,            // 安定した文字列ID = 経路。'国債費'、'国債費/債務償還費'。データの名前が変わらない限り変わらない
  name, value /*億円*/, area /*㎡*/, depth /*1|2*/,
  parentId /*1階層目は null*/, sectionId, sectionIndex,
  kind,          // 'hall'  : 中に部屋を持つ区画（高い壁で囲み、中を低い壁で仕切る）。床は描かない
                 // 'room'  : 順路で入る部屋（壁で囲まれる）
                 // 'cell'  : 部屋の中の床の区画（壁なし。内訳を床の色分けで見せる）
                 // 'alcove': くぼみ（部屋にならない小さい費目。ホストの部屋の角に彫り込む）
  x0, y0, x1, y1,     // 矩形（m）。座標は 1e-4 以内の差をそろえてある
  routeIndex,         // 順路で入る順番（0 始まり）。順路にない部屋は -1
  notch?,             // この部屋に彫り込まれたくぼみの矩形。実際の床は「矩形 − notch」の L 字
  hostId?,            // くぼみ（とその内訳）を受け入れている部屋の id
  childIds: [id],
  color,              // 床の色（sRGB 16進）。2D もこれを使う
  parent, host }      // parentId / hostId の別名（spike/out/recommended.json の形で読むモジュール向け）
```
- 値が0の費目（食料安定供給関係費の4件）は部屋にしない（rooms に入らない。`__wit.state().data.zeros`）。
- 正式データでは rooms 105（hall 9、room 40、cell 13、alcove 43）。

### FloorTile（床として描く矩形）
`{ roomId, x0, y0, x1, y1, color, alcove }` — hall は描かない。内訳を持つ部屋は内訳が描く。くぼみのホストは L 字を最大4つの矩形に分けて描く。全タイルの面積の合計 = 床全体の面積（検算済み）。

### WallSegment（壁の区間。戸口の開口は除いてある）
```js
{ id: 'wall-000', axis: 'x'|'z',  // 'x' = x 方向に伸びる壁（2D の y = fixed の線上）、'z' = z 方向（x = fixed）
  fixed, a, b,                     // 線の位置と、線に沿った範囲（m。壁の中心線。厚さは含まない）
  level: 1|2,                      // 1 = 1階層目の境界（区分の区画・外周）、2 = 2階層目の境界（区画の中の部屋）
  y0: 0, y1, height,               // 下端・上端（m）。height = wallHeights[level]
  sides: [roomIdNeg, roomIdPos],   // 両側の部屋（kind 'room' の id）。neg = 座標の小さい側（axis 'x' なら y<fixed、'z' なら x<fixed）。外周側は null
  exterior }                       // 片側が null
```
- 同じ直線上で重なる辺は level の小さい（高い）方を残す。両側の部屋が変わる位置でも区切る（壁面の文字はこの単位で「どちらの面がどの部屋を向くか」が分かる）。
- 描画（walls.js）は、同じ直線上で連続する同じ level の区間を1本にまとめ、角を埋めるために両端を厚さの半分ずつ延ばす。**戸口に面した端は延ばさない**（開口の幅を保つ）。
- 正式データで 160 区間（level 1 が 85、外周 27）。

### Door（戸口）
```js
{ id: 'door-00', index, from, to,   // 順路で from → to の向き（部屋の id）
  level: 1|2,                       // spike の定義：同じ区画の中の部屋どうし = 2、それ以外 = 1
  x, y, orient: 'v'|'h',            // 戸口の中心（m）。'v' = x 一定の壁（3D の axis 'z'）、'h' = y 一定の壁
  width,                            // 開口の幅（標準 2.4m、最小 2.0m）
  nx, ny,                           // from → to へ通り抜ける向き（単位ベクトル。どちらかが 0）
  ok, wallLevel, wallHeight }       // 開口がある壁の level と高さ（wallHeight：まぐさを付けるときの目安）
```
正式データで 39（全区間で開口あり。`checks.allDoorsOk`）。

### Alcove（くぼみ）
`{ id: '<hostId>#くぼみ', hostId, x0, y0, x1, y1, members: [roomId], value, curbs: [{ axis, fixed, a, b }] }` — ホストの notch と同じ矩形。`members` はここに入っている費目（kind 'alcove'）。`curbs` はホストの壁に接していない辺（低い縁取りを置く線）。正式データで 9 か所（43費目）。くぼみの中は値に比例した2分割で細分してある（各費目の矩形は rooms にある）。

### Route（順路）
`{ rooms: [roomId...], waypoints: [{ type, x, y, room?, door? }], length }` — spike の通過点（`start` → 戸口ごとに `door-before`/`door`/`door-after` → `room` → … → `ascend`）。rooms は 40。

### Person（人影の位置）
`{ roomId, x, y, routeDistance }` — 順路で入る部屋に1体ずつ（40）。部屋の中心ではなく、順路の折れ線から `max(1.2m, min(2.5m, 取れる最大距離の半分))` 以上離れた点のうち、部屋の中心に最も近い格子点（壁から 0.75m 以上、くぼみの外）。決定的。

### 問い合わせ（model.js が export）
- `findRoom(model, query)` → `{ room, warning }`：ID の完全一致、なければ名前。同名が複数なら順路で最初のものと警告。
- `standingRoom(model, room)`：目線で立てる部屋（hall → 最初に入る部屋、cell・くぼみ → それを含む部屋）。
- `wallDistance(model, x, y)` → `{ distance, wallId }`：壁の箱（厚さ・両端の延長込み）までの水平距離。中なら負。
- `narrativeOrder(data)`、`subtractRect(R, N)`。

## 4. 状態（FrameState）

`docs/flat/js/views.js`。`completeState(partial)` が既定値を補う。差し込む側は変えたい項目だけ返せばよい。

```js
FrameState = {
  t, view: 'eye'|'top'|…, roomId,             // 表示用の情報（roomId は今いる／見ている部屋）
  camera: {
    kind: 'perspective'|'orthographic',
    position: [x, y, z],                       // 3D（m）。目線は y = 1.6
    yaw, pitch,                                // rad（2章の約束）
    fov, near, far,                            // fov は垂直画角（度）。perspective のとき使う
    frustum?: { left, right, top, bottom },    // orthographic のとき（m）
    fit?: { halfW, halfH },                    // orthographic で「この範囲が収まる」ように画面比から frustum を作り直す
  },
  fog: { near, far },                          // m。フォグは常にあり、値だけ動かす（真上では 1e5 にして実質なし）
  grid: { opacity },                           // 0 で非表示
  walls: { heightScale: { 1: 倍率, 2: 倍率 } }, // level ごとの高さの倍率（壁を沈める演出用）。0 で非表示
  people: { opacity },                         // 0 で非表示
  text3d: { opacity },                         // 壁面・床の3Dの文字（text/）の濃さ。既定 1。applyState は rig.text3d.setOpacity() があれば呼ぶ
  fade,                                        // 0..1。画面全体に重ねる黒（#fade）の不透明度
  reveal: null | {                             // 種明かしの間だけ（camera/reveal.js の toFrameState）。2026-12-12 に正式に追加
    phase,                                     // 'hold'|'rise'|'crane'|'beat'|'flatten'|'final'|'end'
    u,                                         // 種明かしの開始からの秒
    route: { draw, opacity },                  // 順路の線（描く割合 0..1、濃さ）
    overlay: { progress, lineOpacity },        // 2D の重ね表示（treemap2d の setProgress・setLineOpacity）
    title: { opacity }, endCard: { opacity },  // 表題、終わりの画面（出典・「もう一度」）
  },
}
```

今回用意した状態：
- `eyeState(model, roomId, viewport)`：**指定した部屋の入口に立つ**。入ってくる戸口から 1.0m（奥行きの45%まで）入った点、目の高さ 1.6m で、出ていく戸口の方を向く（戸口越しに次の部屋が見える）。最後の部屋は部屋の中心を向く。出発点の部屋は、壁の中点のうち出ていく戸口から最も遠い点に立つ。区画を指定すると最初に入る部屋、床区画・くぼみを指定すると、それを含む部屋に立ってその区画を見る。最後に壁面から 0.15+0.4m 内側に収める。
- `topState(model, viewport)`：真上からの正射影。全体が収まり、画面の上が 2D の上。格子線 0、フォグなし。
- `fixedDirector(make, id)`：t によらず同じ状態を返す差し込み。
- `cameraClearance(model, state)` → `{ distance, wallId, inBounds, ok }`：カメラが壁から `CAMERA.wallClearance`（0.4m）以上離れて床の上にあるか。

## 5. 差し込み口（レールカメラ・種明かし・再生）

```js
// Director：時刻 t → 部分的な FrameState。純関数であること（内部に状態を持たない）
Director = {
  id: string,
  duration: number,                  // 秒。再生 UI とシークバーが使う。固定の画は 0
  at(t, ctx) => Partial<FrameState>, // ctx = { model, viewport: { width, height }, params: URLSearchParams }
}
```

- main.js は `director` を1つ持ち、`render()` で `applyState(completeState(director.at(t, ctx)), rig)` → `renderer.render`。
- 差し込み方（統合の担当が main.js で行う）：
  ```js
  import { buildRail } from './camera/railPath.js';
  const rail = buildRail({ rooms: model.rooms, doors: model.doors, order: model.route.rooms, ... });
  const walk = {
    id: 'rail', duration: rail.duration,
    at: (t) => { const p = rail.at(t);
      return { t, view: 'eye', roomId: p.roomId, fade: p.fade,
               camera: { kind: 'perspective', position: [p.x, p.eye ?? 1.6, p.y], yaw: p.yaw, pitch: p.pitch ?? 0, fov: p.fov ?? 60 } }; },
  };
  // 種明かしは t ≥ T0 で revealState(t − T0, …) を FrameState に写す。二つを1つの Director にまとめる：
  const director = { id: 'film', duration: T0 + reveal.duration, at: (t, ctx) => (t < T0 ? walk.at(t, ctx) : fromReveal(revealState(t - T0, plan, ctx.viewport))) };
  __wit.setDirector(director);
  ```
  `fromReveal` は reveal.md 7.2 の RevealState → FrameState の写し：`camera` はそのまま（yaw だけ2章の換算）、`fog` はそのまま、`walls.heightScale` → `{1: k, 2: k}`、`extras.opacity` → `people.opacity` と `grid.opacity`（× GRID_OPACITY）。`route`・`labels`・`title` は FrameState にまだない（順路の線・2Dの重ね・題字の担当が、FrameState に項目を足す「契約変更」として統合担当に依頼する。足した項目は applyState か各モジュールの `apply(state)` で反映する）。
- 画角の画面比補正（R001-06、縦画面）はレールの担当が `camera.fov` に入れて返す（applyState は fov をそのまま使う）。
- 再生ループ：今は描画ループを回していない（状態が変わったときだけ描く）。再生の担当は、時計の時刻で `__wit.seek(t)` を呼ぶか、main.js に同じことをする関数を足す。`seek` は t を受け取って描くだけで、補間しない。
- 動きを減らす設定（prefers-reduced-motion）は Director を選ぶ段階で受け取り、t の関数のまま代わりの状態列を返す。

### 新しい見た目（文字・順路の線など）を足すとき
- 静的な形（ラベルの位置、壁面のどの面に何を書くか）は**場面モデルだけ**から作る（`walls[].sides` でどの面がどの部屋を向くか、`rooms[].x0..y1`、`doors`）。three のオブジェクトを作る関数は `stage.root` に `add` するだけにして、`buildStage` の外に置く（自分の持ち場のファイルで export し、統合担当が main.js でつなぐ）。
- 時刻で変わる値は FrameState の項目として受け取る。DOM の層（2Dツリーマップ・字幕）は `#stage` の上に重ね、同じ state を受け取って描く。

## 6. 色（palette.js）

- 13区分の基調色を `SECTION_COLORS`（区分名 → sRGB 16進）に固定。色は名前についてくる（データの並び順が変わっても変わらない）。表にない区分は黄金角で色相を回して作る。
- 計算は OKLCH（sRGB から換算、three を使わない）。同じ区分の2階層目は、順路の順に明度の段 `STEPS` から、接している同じ区分の部屋との色差（OKLab ΔE×100）が 4 以上になる段を選ぶ。くぼみとその内訳は基調色より L を 0.11 暗く。
- 区分の隣接ペア（床で接している区分どうし、23組）の色差の最小は 10.8（地方交付税交付金等／社会保障関係費）。全ペアでは 6 前後の組がある（接していない組。凡例・字幕で名前を出すこと）。
- 床は `MeshBasicMaterial`（照明の影響を受けない）。three は16進を sRGB として受け取り、出力も sRGB なので、**画面の床の色 = rooms[].color**。2D の SVG は `rooms[].color`（または `SECTION_COLORS`）を fill にすれば一致する。壁と人影だけ照明（Lambert）を受ける。

## 7. 設定（config.js）

壁の高さ `WALL_HEIGHTS = { 1: 6, 2: 1.1 }`（`&wall2=2.5` で比較）、厚さ 0.3、目の高さ 1.6、人の身長 1.7、レイアウトの下限（`LAYOUT_OPTIONS`：部屋にする下限 1階層目 10㎡・2階層目 20㎡、戸口 2.0/2.4/0.3m）、カメラ（`CAMERA`：画角60°、入口から1.0m、壁との距離0.4m）、フォグ、格子線、光、人影の配置、色。
人影は main.js で crowd.js の `placeCrowd`（1兆円につき1人、歩く経路から離す）に置き換える。

## 8. 持ち場

| ファイル | 持ち主 |
|---|---|
| `docs/flat/index.html`, `docs/flat/js/*.js`（直下）, `docs/data/budget.json`, `notes/architecture.md`, `notes/test-hooks.md`, `notes/screens/` | 統合担当 |
| `docs/flat/js/camera/`, `docs/flat/js/ui/`, `docs/flat/js/overlay/`, `docs/flat/css/`, `docs/flat/dev/`, `docs/flat/data/timeline.json` | それぞれの機能の担当 |

`docs/flat/js/layoutWalk.js` は `spike/layout.mjs` の写しで、以後はこちらが正本（spike は凍結）。
