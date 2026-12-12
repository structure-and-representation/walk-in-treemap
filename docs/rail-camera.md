# レールカメラの設計（R-RAIL）

作成：2026-12-12（調査担当 SubAgent）。P3-A1（2D経路、`site/js/camera/railPath.js`）と P3-A2（3Dカメラ、`site/js/camera/rail.js`）の担当が、この文書だけで実装に入れることを目的にしています。上昇と種明かし（`crane`）は R-REVEAL（`docs/reveal.md`）の担当です。

前提として読んだもの：`docs/plan.md`、`docs/shotlist.md`（4章「酔いにくいカメラの条件」と6章「実装担当への申し送り」）、`spike/layout.mjs`（2026-12-12 00:36 時点）、`site/js/camera.js`・`config.js`、同梱の three.js r187（`site/vendor/three/three.core.js`）。

---

## 0. 結論（要約）

- **推奨方式：「戸口ゲート＋折れ線＋円弧（フィレット）」**。戸口の前後に、壁に垂直な短い直線（ゲート）を置き、部屋の中は少数の頂点でつないだ折れ線にして、角を円弧で丸める。曲線は直線と円弧だけなので、弧長が式で正確に求まり、等速化の表が要らない。
- 壁との距離は「折れ線の頂点をすべて、部屋を内側に縮めた矩形の中に置く」だけで保証できる（矩形は凸なので、線分も円弧もその中に収まる。3.2節）。
- 向きは進行方向（接線）に直結させず、**弧長の窓で平均した方位**（後ろ1m〜前3m）にする。式で計算でき（積分の差）、時刻 t の純関数のまま、角の手前から少しずつ向きを変える。曲がるときのヨーの最大値は `v × min(1/r, |φ|/L)` で前もって分かるので、角ごとに「そのまま曲がる／0.8m/sに落として曲がる／止まって向きを変える」を自動で選ぶ。
- 速さは `docs/shotlist.md` の決定（0／0.8／1.4m/s の3段、0.5秒の変速）に従い、変速を smoothstep にする。位置 s(t) は区間ごとの閉じた式で、シークは二分探索1回。
- `rail(t)` は 2D（DOM・Three 非依存）で `{x, y, yaw, pitch, fov, eye, fade, …}` を返し、3D 側は `camera.position` と `camera.rotation`（順序 `'YXZ'`）に写すだけ。
- 初期値：目の高さ 1.6m、縦の画角 55°（16:9 で横 85.6°）、near 0.1m／far 1000m、壁からの距離は目標 0.6m・下限 0.4m。
- 実データでの試算（3.5節）：順路の44部屋を通しで歩くと約600m、1.4m/s で7分を超える。歩行中のヨー上限 10°/s・先読み窓 4m のままだと、37の角のうち22で「止まって向きを変える」になる。窓の長さか上限のどちらかを決める必要がある（13章 論点1）。

---

## 1. 前提

### 1.1 座標と単位

- 2D は `spike/layout.mjs` と同じ：単位 m、x は右、y は下。3D では x→x、y→z、高さは y（three.js は y が上）。
- 方位 `yaw` は 2D の角度で、+x から +y（下）へ向かう向きを正とする（`Math.atan2(dy, dx)`）。3D の前方ベクトルは `(cos yaw·cos pitch, sin pitch, sin yaw·cos pitch)`。
- `pitch` は上向きが正、`roll` は常に0。

### 1.2 入力（`spike/layout.mjs` の出力、P2-A で `site/js/layout.js` に入る）

- `rooms[]`：`{ id, kind, x0, y0, x1, y1, notch? }`。順路で入るのは `kind: 'room'`（と、子のない `hall`）。`notch` は部屋の角に彫り込まれた「くぼみ」で、床は矩形から notch を除いた L 字になる。
- `doors[]`：`{ from, to, x, y, orient: 'v'|'h', width, nx, ny }`。`(nx, ny)` は from→to 向きの単位法線。`orient: 'v'` は壁が縦（x 一定）の戸口。既定の幅は 2.4m（`DEFAULTS.door.preferred`）。
- `route.rooms[]`：語りの順の部屋ID。`route.waypoints[]`（start／door-before／door／door-after／room（部屋の中心）／ascend）は参考にとどめる。レールは部屋の中心を通らない。
- 壁は境界線を中心とする厚さ 0.3m（半分 `HT = 0.15m`）。

### 1.3 `docs/shotlist.md` で決まっていること（この文書はこれに合わせる）

- 速さは 0／0.8（戸口を抜けるとき）／1.4m/s の3段。変速は 0.5秒の ease-in-out。
- ヨーは歩行中 10°/s 以下、止まっているとき 15°/s 以下、どんな場合も 20°/s 以下。回し始めと終わりは 0.5〜1秒の補間。ピッチは 5°/s 以下。ロールは0。ヘッドボブなし。
- 縦の画角 55°（設定で 45〜65°）。目の高さ 1.5〜1.6m。
- タイムライン（P3-B の `timeline.json`）は、ショットごとに `move`／`hold`／`turn`／`crane` の段と、つなぎ `none`／`cut`／`dip`（0.3秒で黒へ、0.3秒で戻す）を持つ。`move` の秒数は「経路の長さ÷速さ＋補間」で読み込み時に計算する。
- カメラは時刻 t の純関数。フレームごとの状態に依存するフィルタは使わない。

---

## 2. 経路の作り方の比較

### 2.1 比較表

| 方式 | 戸口をまっすぐ抜けるか | 壁との距離 | 見回しの余地 | 実装の単純さ | 判定 |
|---|---|---|---|---|---|
| A. CatmullRom（戸口の中心だけを通過点に） | ×：試算で戸口の通過角が法線から最大38°ずれた | △：曲線が通過点の間でふくらむ。保証なし | ○ | ◎ three.js で1行 | 不採用 |
| B. CatmullRom＋戸口の前後に通過点を追加 | ○：ゲートの点を対称に置けば0° | △：同上。角の手前で半径0.33〜0.38mの急な曲がりが出た（下の試算） | ○ | ○ | 不採用 |
| C. **直線＋円弧（折れ線の角をフィレットで丸める）** | ◎：ゲートは厳密に直線 | ◎：頂点を内側の矩形に置けば保証できる（3.2節） | ○：通過点（via）を足すだけ | ◎：弧長が式で出る | **推奨** |
| D. 直線＋クロソイド＋円弧 | ◎ | ◎（C と同じ考え方） | ○ | △：フレネル積分が要る | 将来の改良候補 |
| E. 3次ベジェ（ゲート端どうしを接線つきで結ぶ） | ◎ | ○：制御点を内側の矩形に置けば凸包の性質で保証 | ○ | △：弧長は数値の表が要る | 次点 |

各方式の根拠：

- **CatmullRom（A, B）**：three.js の `CatmullRomCurve3(points, closed, curveType, tension)` は `curveType` が `'centripetal'`（既定）／`'chordal'`／`'catmullrom'`、`tension` の既定は 0.5（https://threejs.org/docs/pages/CatmullRomCurve3.html）。centripetal は、この族の中で区間内にカスプや自己交差を作らないことが保証される唯一のパラメータ化である（Yuksel, Schaefer, Keyser、https://cemyuksel.com/research/catmullrom_param/ 、https://people.engr.tamu.edu/schaefer/research/cr_cad.pdf ）。ただし「通過点の間で壁に近づかない」「曲がりの半径が一定以上」は保証されない。
- **クロソイド（D）**：曲率が弧長に比例して変わる曲線で、鉄道や道路で直線と円弧のあいだの緩和曲線に使われる（https://en.wikipedia.org/wiki/Euler_spiral 、https://en.wikipedia.org/wiki/Track_transition_curve ）。C の円弧の入り口で曲率が段差になる点を解消できる。ただし、この作品では向きを窓平均で滑らかにする（5章）ので、曲率の段差は画面のヨーには直接出ない。そのため D は必須ではない。

### 2.2 試算（three.js r187 の `CatmullRomCurve3` で確認）

10m×4m の細長い部屋 B を、左の戸口（x=6, y=2）から入り、上の戸口（x=14.5, y=4、右の壁から1.5m）へ抜ける L 字の通過で比べた（試算スクリプトは作業用で、リポジトリには置いていない）。

| 経路 | 戸口での通過角のずれ | 部屋Bの壁との最小距離 | 最小の曲がり半径 |
|---|---|---|---|
| A: CR、戸口中心だけ | 6.6°／38.4° | 0.58m | — |
| B: CR、戸口の前後±0.75m に点 | 0°／0° | 0.63m | **0.33m**（2つ目の戸口の手前） |
| B': CR、前後に2点ずつ＋角の点 | 0°／0° | 0.65m | **0.38m**（角の点） |
| C: 折れ線＋フィレット（ゲート1.2m） | 0°／0° | 0.85m | 0.80m（幾何で決まる上限） |

- B の 0.33m という半径では、1.4m/s で 240°/s 以上のヨーになり、窓平均でならしても上限 10°/s にまったく届かない。CR では曲がりの半径を指定できないことが、不採用の主な理由。
- C の 0.8m は「角から出口ゲートまでの直線が 0.8m しかない」という部屋の形で決まる上限。こういう角は 3.3節の判定で「止まって向きを変える」になる。

### 2.3 three.js の `getPointAt` の弧長について（CR を使う場合の注意）

`Curve.getPointAt(u)` は弧長を考慮した等間隔の点を返す。内部では `getLengths()` で `arcLengthDivisions`（既定 200）点の累積長の表を作り、`getUtoTmapping` が二分探索と線形補間で u→t を求める（https://threejs.org/docs/pages/Curve.html 、同梱ソース `site/vendor/three/three.core.js` の `getUtoTmapping`、31924行目付近）。曲線全体で200分割なので、全長数百mの経路では1分割が数mになる。上の B 系の曲線（約20m）でも、既定の200分割では等間隔のはずの点の間隔が最大 7〜26% ずれた。CR を使う場合は `arcLengthDivisions` を「全長÷0.02m」程度まで増やすこと。推奨方式 C では、この表自体が要らない。

---

## 3. 推奨方式：戸口ゲート＋折れ線＋円弧

### 3.1 部屋ごとの折れ線

1つの部屋を、入口 `entry` から出口 `exit` まで通る折れ線を作る。`entry`／`exit` は「戸口」か「点」（最初の部屋の立ち位置、最後の部屋の終点、`via` の点）のどちらか。

- **ゲート**：戸口の中心 `D`、部屋の内向きの法線 `n` に対して `G = D + n·a`。
  - `a = clamp(approach, HT + c, depth(n) − HT − c)`。`approach` は 1.5m（`spike/layout.mjs` の `DEFAULTS.approach` と同じ）、`c` は壁との目標距離 0.6m、`depth(n)` は `n` の向きに測った部屋の奥行き。
  - 区間 D→G は**保護区間**とする。この区間にはフィレットを食い込ませない（戸口を厳密に垂直に抜けるため）。
- **部屋の中の頂点**：入口の法線 `nIn`（部屋へ入る向き）と出口の法線 `nOut`（次の部屋へ出る向き）の関係で4通り。

| 場合 | 判定 | 頂点 |
|---|---|---|
| 向かい合う壁 | `nIn·nOut = 1` | 横のずれから決まる角度 `φ = atan(横のずれ ÷ ゲート間の距離)` が 10°以下なら、`Gin → Gout` を直線で結ぶ（ゲート端の小さな折れは窓平均で吸収）。10°を超えるなら `Cin = Gin + nIn·b`、`Cout = Gout − nOut·b`（`b = min(2, ゲート間の距離/3)`）を足し、斜めの直線でつなぐ |
| 隣り合う壁（L字） | `nIn·nOut = 0` | 2本の戸口の軸の交点 `K`（入口の軸 `D_in + nIn·k` と出口の軸 `D_out − nOut·k` の交点）。`K` が内側の矩形から外れたら、部屋の中心を経由する |
| 同じ壁（U字） | `nIn·nOut = −1` | `K1 = D_in + nIn·dd`、`K2 = D_out + nIn·dd`。`dd = clamp(depth/2, a_out + 1, depth − HT − c)` |
| `via` 指定あり | タイムラインに通過点 | `Gin → via… → Gout`。S15 の「低い壁の間を通す」などに使う |

- 最初の部屋：`start` 点から出口ゲートへ。既定の `start` は出口の軸上で、奥行きの半分の位置（出口に正対して立つ）。
- 最後の部屋（種明かしの前）：入口ゲートから、入口の軸上で奥行きの 0.8 の位置まで歩く（S15 の横断）。終点の向きと位置は R-REVEAL に渡す（8.3節 `endState`）。

### 3.2 フィレットと壁との距離の保証

頂点 `P_i` で、入る向き `u`、出る向き `w`、曲がる角 `φ_i = atan2(u×w, u·w)`（符号つき）とする。

- 接点までの距離 `T_i = r_i · tan(|φ_i|/2)`。
- `r_i = min(rPref_i, avail_prev / tan(|φ_i|/2), avail_next / tan(|φ_i|/2))`。`avail` は隣の区間の長さ。隣の頂点も丸める角なら半分、保護区間なら0。
- 円の中心 `C = (P_i − u·T_i) + nL·r_i`。`nL` は `u` を `sign(φ_i)` の向きに90°回した単位ベクトル `(−u.y, u.x)·sign(φ_i)`。円弧上の弧長 ℓ の点は、接点から中心まわりに `sign(φ_i)·ℓ/r_i` だけ回した点。方位は `θ = θ_u + sign(φ_i)·ℓ/r_i`。
- `rPref` の既定は 8m（shotlist 4.2：1.4m/s で 10°/s に収める半径）。部屋が小さければ自動的に小さくなる。

**保証**：部屋の矩形を `HT + c` だけ内側に縮めた矩形 `R_c` は凸集合である。折れ線の頂点（`Gin`、部屋の中の頂点、`Gout`）がすべて `R_c` の中にあれば、頂点を結ぶ線分も、フィレットの円弧（接点2つと角の頂点で作る三角形の中にある）も `R_c` の中に収まる。したがって、その部屋の壁の内面から `c` 以上離れる。順路の部屋は互いに重ならないので、ほかの部屋の壁はさらに外にある。

ゲート区間（`G_前の部屋 → D → G_この部屋`）は壁の開口を垂直に抜ける直線で、戸口の両脇の壁の端（抱き）からの横の距離は `width/2` になる。幅 2.4m なら 1.2m、shotlist の大広間の入口の案（幅1.2m）でも 0.6m で、下限 0.4m を満たす。前提として、戸口の中心は共有する辺の端から `width/2 + HT` 以上離れていること（`layout.mjs` の `door.margin` 0.3m で満たされる）。

**くぼみ（notch）**：notch がある部屋は床が L 字で、凸ではない。notch の矩形を `HT + c` だけ外へ広げた矩形と、折れ線の各線分・各円弧が交わらないことを確かめる。交わったら、notch の内側の角を避ける `via` 点（notch から `HT + c` 離れた点）を1つ足して作り直す。layout は notch を「戸口から最も遠い角」に置くので、ほとんどの部屋では交わらない（現時点のスナップショットでは交差0件、`checks.routeCrossesNiche` も空）。

### 3.3 角の扱い：そのまま曲がる／遅くして曲がる／止まって向きを変える

5章の窓平均（窓の長さ `L = Lb + Lf`）を使うと、1つの角（曲がる角 `φ`、半径 `r`）を速さ `v` で通るときのヨーの最大値は、次の式で前もって分かる。

```
ω_peak = v × min( 1/r , |φ|/L )        （r = 0 の折れでは |φ|/L）
```

（窓の平均方位の微分は `(θ(s+Lf) − θ(s−Lb)) / L`。窓に入る曲がりの角度は `min(|φ|, L/r)` を超えないため。）

判定の順番：

1. `1.4 × min(1/r, |φ|/L) ≤ 10°/s` なら、1.4m/s のまま曲がる。
2. そうでなく `0.8 × … ≤ 10°/s` なら、角の前後を 0.8m/s の区間にして曲がる。
3. どちらも満たさなければ「止まる → 向きを変える → 歩き出す」。止まる点は角の頂点で、そこは丸めない（`r = 0`）。向きを変える段は 4.3節の `turn` と同じ式で作る。

1.4m/s で 10°/s に収めるには、`r ≥ 8.0m` か `L ≥ 12.6m × (|φ|/90°)` が要る（例：90°の角なら窓 12.6m 以上）。shotlist 4.2 の「半径8m以上」と一致する。

### 3.4 入れない部屋

次のどれかに当たる部屋は、経路が入らず、手前の部屋の戸口から「のぞく」だけにする（shotlist 6.6、論点 D3 の案a）。

- 短辺が 1.5m 未満（shotlist の基準）。
- `R_c`（`c` を下限の 0.4m にしても）が空になる、または 3.1節の頂点が `R_c` に入らない。

のぞくときは、戸口のゲート端で止まり（`hold`）、部屋の中の注視点（部屋の中心の床、高さ0）へ `turn` する。

### 3.5 実データでの試算（2026-12-12 00:36 時点の `spike/layout.mjs`）

`data/budget.json`（正式データ）と `narrativeOrder` で `layoutWalk` を呼び、3.1〜3.3節の規則で全順路を作った。layout は作業中で、同じ日のうちに2回走らせたら結果が変わったので、数字は目安。

| 項目 | 1回目 | 2回目（00:36） |
|---|---|---|
| 順路の部屋数／戸口数 | 44／43 | 44／43 |
| 経路の全長 | 513m | 604m |
| 1.4m/s で歩き通す時間 | 367秒 | 431秒 |
| 壁との最小距離（戸口の開口を除く） | 0.65m | 0.14m（短辺0.9mの部屋が順路上にある。3.4節で除外すべき部屋） |

2回目の配置で、角の扱い（3.3節）が窓の長さとヨー上限でどう変わるか：

| 先読み窓（後ろ＋前） | 歩行中のヨー上限 | 1.4のまま | 0.8に落とす | 止まって向きを変える |
|---|---|---|---|---|
| 1m＋3m | 10°/s | 0 | 15 | 22 |
| 1m＋5m | 10°/s | 10 | 7 | 20 |
| 1m＋8m | 10°/s | 10 | 26 | 1 |
| 1m＋5m | 15°/s | 14 | 22 | 1 |

読み取れること：

- 全部屋を通しで歩くと 6〜7分になり、尺（3〜4分）に収まらない。shotlist のとおり、第2幕は暗転でつなぎ、通しで歩くのは一部の区間にする必要がある。レールは「タイムラインが指定した区間だけを歩く」作りにする（8章）。
- shotlist の条件（10°/s、窓 4m 相当）のままだと、角の半分以上で止まる。止まって90°向きを変えると約8秒かかる（4.3節）。窓を長くするか、上限を 15°/s にゆるめると、止まる角はほぼなくなる（論点1）。
- 角を減らすいちばん効く手は、L2 側で「続けて通る2つの戸口を、向かい合う壁の同じ位置に置く」こと（直進で抜けられる）。

---

## 4. 弧長パラメータ化と速さ

### 4.1 弧長

区間は直線と円弧だけなので、各区間の長さは `|線分|` と `r·|φ|`。区間の始まりの累積長 `s0` を前計算しておけば、`at(s)` は「`s0 ≤ s` を満たす最後の区間」を二分探索して式で位置と方位を出すだけで、近似が入らない。等速は自動的に正確になる。

### 4.2 速さの段と変速

`move` 段の経路（レッグ）に、弧長の区間ごとの速さ（ゾーン）を割り当てる。

- 既定は 1.4m/s。戸口の前後（ゲートの端から端、`D ± a`）は 0.8m/s。3.3節で「0.8に落とす」となった角の前後（接点の前後に窓の長さ分）も 0.8m/s。
- **変速は常に速いほうのゾーンの中で行う**。遅くなるときは境界で変速を終え、速くなるときは境界から変速を始める。だから戸口の区間はすべて 0.8m/s で通る。
- 変速の速さの曲線は smoothstep：`v(τ) = v0 + (v1 − v0)·S(τ/Te)`、`S(u) = 3u² − 2u³`。両端で加速度が0になる（https://en.wikipedia.org/wiki/Smoothstep ）。`Te = 0.5秒`（shotlist）。
- 変速中に進む距離は `(v0 + v1)/2 · Te`。0→1.4 で 0.35m、0.8↔1.4 で 0.55m。
- 位置は閉じた式で出る（`∫S = u³ − u⁴/2`）。

```
s(τ) = s0 + v0·τ + (v1 − v0)·Te·(u³ − u⁴/2),   u = τ/Te
```

- レッグの始まりと終わりは既定で静止（v = 0）。暗転（`dip`）の直後に動きながら始めたい場合（S05）は、`startV: 'cruise'` で始めに変速を置かない。
- ゾーンが短すぎて変速が入りきらないとき（両側の変速の距離の和 > ゾーンの長さ）は、そのゾーンの速さを一段下げ（1.4→0.8）、警告を出す。

**加速度について**：0→1.4m/s を 0.5秒の smoothstep で変えると、加速度の最大は `1.5 × 1.4 / 0.5 = 4.2 m/s²` になる。VR の研究では一定の加速度にも閾値があり、横方向で約 0.33m/s²、上下で約 0.31m/s²（Kim & Park 2020、https://mdpi.com/2076-3417/10/21/7808 ）。ただし Meta の指針は、加速を長く続けるより、決まった速さの段を瞬時に（短く）切り替えるほうが不快を減らせるとしている（https://developers.meta.com/horizon/resources/locomotion-design-techniques-best-practices/ ）。shotlist はこの考えで「短い変速」を選んでいるので、ここでは加速度の上限ではなく、**変速の回数と時間（0.5秒）**を守る。

### 4.3 止まる・向きを変える（`turn`）

角度 Δ を、上限 `ωc` と補間時間 `Te_rot` で回す。速さの変速と同じ「台形の両肩を smoothstep にした」1次元の動きにする。

```
|Δ| ≥ ωc·Te_rot  のとき： 時間 T = |Δ|/ωc + Te_rot（加速 Te_rot → 一定 → 減速 Te_rot）
|Δ| <  ωc·Te_rot  のとき： ωp = |Δ|/Te_rot、T = 2·Te_rot（加速して、すぐ減速）
```

既定は `ωc = 12°/s`（止まっているときの上限 15°/s に余裕を持たせた値）、`Te_rot = 0.75秒`（shotlist の 0.5〜1秒の中間）。90°なら `T = 7.5 + 0.75 = 8.25秒`。ピッチも同じ式で、`ωc = 4°/s`（上限 5°/s）。ヨーとピッチを同時に回すときは、長いほうの T に合わせる。

### 4.4 部屋ごとに速さを変える方法

- 基本の速さは全編 1.4m/s（shotlist 3.2節 案B「かかった時間を物差しにする」）。大広間で「ゆっくり」にしたいときは、速さを変えるのでなく、`hold`（止まる）と `turn`（見回す）を足す。速さを変えると「時間＝広さ」の規則が崩れるため。
- それでも部屋ごとに変えたいときは、`move` 段の `speed` に 0.8 か 1.4 を指定する。段の値以外は受け付けない（読み込み時に警告）。
- 尺の計算：`move` の秒数はゾーンと変速から自動で決まる。`shot.t0` を前から足し上げ、字幕は「ショットの開始からの相対秒」か「戸口を通る時刻」（8.2節の `events`）に結びつける。経路が変わっても字幕がずれにくい。

---

## 5. カメラの向き

### 5.1 先読み：弧長の窓で平均した方位

レッグの方位 `θ(s)`（直線では一定、円弧では弧長に比例して変わる。区間をまたいで連続になるよう 2π の巻き戻しをしておく）に対し、

```
H(s)  = ( Θ(s + Lf) − Θ(s − Lb) ) / (Lb + Lf)        Θ(s) = ∫₀ˢ θ(σ) dσ
H'(s) = ( θ(s + Lf) − θ(s − Lb) ) / (Lb + Lf)
```

- `Θ` は区間ごとに2次式なので、区間の始まりの値を前計算しておけば式で出る。レッグの外（s < 0、s > 全長）は端の方位で一定に延ばす。
- `θ` は連続で区分的に1次なので、`H` は1階微分まで連続（ヨーの角速度が跳ばない）。
- 時刻ではなく弧長の関数なので、止まっているあいだ（v = 0）は向きも変わらない。ヨーの角速度は `H'(s)·v`。
- 既定 `Lb = 1m`、`Lf = 3m`。試算（2.2節の C）では、窓なしの方位変化 71.6°/m が、窓ありで 22.5°/m になった。
- 「少し先の点を見る」方式（`pos(s + L)` へ向ける）も純関数にできるが、角の内側の壁の向こうの点を見ることになり、曲がりの最中に向きの変化が急になりやすい。平均のほうが、最大値を式（3.3節）で押さえられる。

### 5.2 戸口の前後の条件

戸口で向きが急に変わらない条件：

1. 戸口の中心での、窓平均の方位と戸口の法線のずれ ≤ 15°（検証項目、11章）。ゲートの長さ `a` が `Lf` に近いほどずれは小さい。`a = 1.5m`、`Lf = 3m` では、ゲートの先で 90°曲がる場合でも、窓のうち曲がっている部分は半分以下になる。
2. 戸口を抜ける区間（ゲートの端から端）でのヨーの角速度 ≤ 10°/s。
3. 戸口では止まらない（shotlist S10・S14 のように「抜けた直後に止まる」のは、ゲートの端で止まる）。

### 5.3 注視点・見回し・入室直後の見渡し

- `move` 段の `look` が `'ahead'` なら `yaw = H(s)`。
- `look: {target: [x, y, h]}` なら、注視点への方位 `yawT = atan2(ty − y, tx − x)` と `H(s)` を、重み `w(t)` で混ぜる。`yaw = H + w·wrapπ(yawT − H)`。`w` は段の始めと終わりの `Tb = 1秒` で smoothstep で 0↔1。ピッチは `atan2(h − eye, 水平距離)`。
- 止まって見回す（S02、S04）は `turn` 段（4.3節）。パンの速さは shotlist の 10〜11°/s。映画のパンの経験則「画面の幅1つ分を7秒より速く横切らない」（24fps 基準、https://www.red.com/red-101/camera-panning-speed ）を横の画角 85.6° に当てはめると 12°/s で、ほぼ同じ値になる。
- **入室直後に部屋全体が見えるか**の判定：入口のゲート端から正面の奥の壁までの距離を `D`、奥の壁の幅を `W` とすると、`D ≥ (W/2) / tan(横の画角/2)` なら奥の壁全体が画面に入る。横 85.6° では `D ≥ 0.54W`。満たさない部屋（入口が長辺にある細長い部屋）は、タイムラインに見回しを入れる候補として、読み込み時に一覧を出す（警告ではなく情報）。

### 5.4 ピッチとロール

- 歩いているあいだのピッチは 0°。カメラを水平に保つと、縦の壁の線が画面でも垂直に写り、6m の壁と低い壁の高さを比べやすい（投影面が鉛直なので縦の線が収束しない）。
- 下を向く・見上げるのは、`turn` か `look.target` の段だけ（S13 のティルトダウン15°、S16 の30°）。
- ロールは常に0。

---

## 6. 目の高さ・画角・near/far

### 6.1 目の高さ：1.6m（`config.js` の現状値のまま）

- 人影は身長 1.7m（`PERSON_HEIGHT`）。人体寸法の表では、目の高さは身長の約 0.93倍（50パーセンタイルで男性 64.57／69.09 インチ、女性 59.72／64.02 インチ。https://www.ergocenter.ncsu.edu/wp-content/uploads/sites/18/2017/09/Anthropometric-Summary-Data-Tables.pdf ）。1.7m × 0.933 ≈ 1.59m。
- 目の高さと人影の目の高さがそろうと、水平にしたカメラでは、床に立つ人影は距離によらず目の位置で地平線に切られる。地平線が物の高さを目の高さの倍数で示す「水平線比」は、絵の中でも相対的な大きさの手がかりになる（Rogers 1996、https://link.springer.com/content/pdf/10.3758/BF03205483.pdf ）。人影を物差しにする作品と相性がよい。
- plan.md の R-RAIL の記述は 1.5m。1.5m にすると人影の頭が地平線より 0.2m 上に出る（論点2）。

### 6.2 画角：縦 55°（shotlist）。横の画角は画面の縦横比で決まる

- three.js の `PerspectiveCamera.fov` は縦の画角（下から上まで、度）で、既定は 50（https://threejs.org/docs/pages/PerspectiveCamera.html ）。
- 横の画角 = `2·atan(tan(縦/2) × aspect)`。16:9 で 85.6°、4:3 で 69.5°。
- **縦長の画面**（スマホ縦、aspect ≈ 0.46）では、縦 55° のままだと横は約 27° になり、部屋の広さが伝わらない。初期値の案：`aspect < 1` のときは横の画角が 50° 以上になるよう縦を広げ、縦は 75° で止める（`vfov = min(75°, max(55°, 2·atan(tan(25°)/aspect)))`）。aspect 0.46 では縦 75°・横 約 39°。それでも狭いので、縦長の画面では 16:9 の帯で表示する案もある（R-UI と相談、論点4）。
- **部屋ごとに画角を変えない**。画角を変えると見かけの広さが変わり、部屋どうしの広さの比べ（この作品の主題）を損なう。画角を変えるのは種明かし（R-REVEAL のドリーズーム）と、利用者の設定（45〜65°）だけ。
- 画角を広げると、臨場感と同時にシミュレーター酔いの点数も上がる傾向がある（運転シミュレーターで 60°〜180° を比べた Lin, Duh, Parker 2002、https://research.polyu.edu.hk/en/publications/effects-of-field-of-view-on-presence-enjoyment-memory-and-simulat/ ）。縦 55°／横 86° は、ゲームでよく使われる範囲の中ほど。

### 6.3 near／far

- **near = 0.1m**（現状の 0.05 から変更）。near 面の四隅までの距離は、縦 55°・16:9 で `√(0.1² + 0.052² + 0.093²) ≈ 0.146m`。壁との距離の下限 0.4m より十分小さいので、壁が near 面で切れて欠けることはない。0.05 より 0.1 のほうが奥の深度の精度が2倍よい。
- 深度の分解能のおおよそは `Δz ≈ z² / (near × 2²⁴)`。near 0.1 で、150m 先（全体の対角線）でも約 1.3cm。床の格子線や床の文字は床から 2cm 以上浮かせるか、`polygonOffset` を使う（P2-C／P2-E への申し送り）。
- **far = 1000m**。歩行中に必要なのは対角線の約 156m だが、種明かしで高さ約 360m まで上がる（shotlist S18）ので、切り替えなしで足りる値にする。far は分解能にほとんど効かない。

---

## 7. 酔いにくさの上限

shotlist 4.2 の値を採用し、根拠を補う。研究の多くは VR ゴーグルでの値で、画面で見る場合はもっと許容範囲が広い（shotlist 4.1 の注）。

| 項目 | 上限（初期値） | 根拠 |
|---|---|---|
| 前進の速さ | 1.4m/s（段は 0／0.8／1.4） | 歩く速さ 1.4m/s、走る速さ 2.8m/s を目安に示している（Meta、https://developers.meta.com/horizon/resources/locomotion-design-techniques-best-practices/ ）。没入型の環境で、吐き気とベクションの評定は 3m/s から 10m/s まで速さとともに上がり、10m/s を超えると横ばい（So, Lo, Ho 2001、https://www.ieda.ust.hk/dfaculty/so/pdf/So-et-al-2001a-HumanFactors.pdf ）。1.4m/s はその最小条件よりも遅い |
| 変速 | 0.5秒の smoothstep、1ショット2回まで | 加速は短く、まれに。速さを段に分け、すばやく切り替える（Meta、同上） |
| ヨー（歩行中） | 10°/s | 一定の速さのヨーで酔いが始まる閾値は約 17.9°/s、一定の角加速度では約 14.5°/s²（Kim & Park 2020、https://mdpi.com/2076-3417/10/21/7808 ）。Terenzi & Zaal（NASA）の平均約 27°/s（shotlist 4.1 が引用。本調査では PDF を直接開けなかった） |
| ヨー（停止中） | 15°/s（`turn` は 12°/s で作る） | 同上。パンの経験則で約 12°/s（5.3節） |
| ヨー（常に） | 20°/s | 同上 |
| ピッチ | 5°/s（種明かしの上昇中は 3°/s） | ピッチの閾値は約 14.6°/s でヨーより低い（Kim & Park 2020） |
| ロール | 0 | — |
| 壁との距離 | 目標 0.6m、下限 0.4m | near 面（0.146m）の外。急に止まるような衝突を作らない（Meta は「ソフトな衝突」を推奨、同上） |
| 動きを減らす設定 | `prefers-reduced-motion: reduce` で代表の画のクロスディゾルブへ（shotlist 4.3） | WCAG 2.3.3（https://w3.org/WAI/WCAG21/Understanding/animation-from-interactions ）。JS では `matchMedia('(prefers-reduced-motion: reduce)')`、括弧が必要（https://web.dev/prefers-reduced-motion ） |

---

## 8. インタフェース案

### 8.1 ファイルの分け方

| ファイル | 中身 | 依存 |
|---|---|---|
| `site/js/camera/railPath.js` | 2D の経路（レッグ）の生成と評価、速さのプロファイル、`buildRail` と `rail.at(t)` | なし（DOM・Three 不使用。Node で単体テストできる） |
| `site/js/camera/rail.js` | `applyPose(camera, pose)`、画角の計算、暗転の層への反映 | three |
| `site/dev/rail2d.html` | SVG で部屋・壁・戸口・経路を描き、t のスライダーで位置と向きを表示 | railPath.js |
| `tools/verify-rail.mjs` | 11章の自動判定（Node で実行） | railPath.js、layout |

定数は `site/js/config.js` に1か所でまとめる（shotlist 6.2）。

### 8.2 2D：`buildRail` と `rail.at(t)`

```js
/**
 * @param layout   layoutWalk の出力（rooms, doors, route）
 * @param timeline timeline.json（shots[].segments[]）。省略時は route から既定の通し歩きを作る
 * @param P        定数（10章）
 * @returns Rail
 */
export function buildRail(layout, timeline, P) { ... }

// Rail
{
  duration,          // 歩行部分の総秒数（crane 段は R-REVEAL の関数に委ねる）
  shots: [{ id, t0, t1 }],                      // 計算した各ショットの時刻（字幕用）
  events: [{ type: 'door'|'stop'|'cut', id, t }],  // 戸口を通る時刻など
  warnings: [string],                           // 上限超え、入れない部屋、段にない速さ…
  info: [string],                               // 入室時に奥の壁が見えない部屋の一覧など
  legs: [Leg],                                  // デバッグ表示用
  at(t) -> Pose2D,                              // ★ rail(t)。純関数
  endState() -> { x, y, yaw, pitch, t },        // 種明かしへの引き継ぎ
  polyline(step) -> [{x, y}],                   // 歩いた順路の折れ線（S18 の光の線）
}

// Pose2D
{ t, x, y, eye, yaw, pitch, fov, fade, roomId, shotId, s, v, yawRate }
//   yaw: 2D の方位（rad、+x→+y が正）、pitch: 上が正（rad）
//   fov: 縦の画角（度）。aspect 補正は 3D 側
//   fade: 暗転の黒の不透明度 0..1
```

`at(t)` は前計算した段（phase）の表を二分探索して、その段の式を評価するだけにする。内部に状態を持たない。`t < 0` は 0 に、`t > duration` は `duration` に丸める。

### 8.3 3D：`applyPose`

```js
export function applyPose(camera, p, aspect, userFov) {
  camera.position.set(p.x, p.eye, p.y);                 // 2D の y → 3D の z
  camera.rotation.set(p.pitch, -p.yaw - Math.PI / 2, 0, 'YXZ');
  const vfov = fitFov(userFov ?? p.fov, aspect);        // 6.2節
  if (camera.fov !== vfov || camera.aspect !== aspect) {
    camera.fov = vfov; camera.aspect = aspect; camera.updateProjectionMatrix();
  }
}
```

- `rotation.set(pitch, −yaw − π/2, 0, 'YXZ')` で、前方が `(cos yaw·cos pitch, sin pitch, sin yaw·cos pitch)` になる（three.js のカメラは既定で −Z を向き、Euler は内因性の Tait–Bryan 角で順序を文字列で指定する。https://threejs.org/docs/pages/Euler.html ）。`lookAt` と違い、真下（pitch = −90°）でも退化しないので、種明かしの担当とも同じ関数を使える。
- `fade` は画面全体に重ねる黒い層（DOM か全画面の板）の不透明度に入れる。

---

## 9. 擬似コード

### 9.1 部屋ごとの頂点（3.1節）

```js
function gate(door, nInto, room, P) {         // nInto: この部屋へ入る向き
  const depth = Math.abs(nInto.x) > 0 ? room.x1 - room.x0 : room.y1 - room.y0;
  const a = clamp(P.approach, P.HT + P.clear, depth - P.HT - P.clear);
  return { x: door.x + nInto.x * a, y: door.y + nInto.y * a, a };
}

function roomVertices(room, entry, exit, P) {
  // entry/exit: {door, n}（n は部屋へ入る向き / 部屋から出る向き） または {point}
  const V = [];
  if (entry.door) { V.push({ ...entry.door, protect: true }); V.push(gate(entry.door, entry.n, room, P)); }
  else V.push(entry.point);
  const Gout = exit.door ? gate(exit.door, neg(exit.n), room, P) : null;

  if (entry.door && exit.door && !room.via) {
    const d = dot(entry.n, exit.n);
    if (d > 0.5) {                                        // 向かい合う壁
      const Gin = V.at(-1), lat = lateral(Gin, Gout, entry.n), gap = along(Gin, Gout, entry.n);
      if (Math.atan2(Math.abs(lat), gap) > P.sharpMax) {
        const b = Math.min(2, gap / 3);
        V.push(add(Gin, entry.n, b), add(Gout, exit.n, -b));
      }
    } else if (d > -0.5) {                                // 隣り合う壁
      V.push(axisIntersection(entry.door, entry.n, exit.door, exit.n));
    } else {                                              // 同じ壁
      const depth = depthAlong(room, entry.n);
      const dd = clamp(depth / 2, Gout.a + 1, depth - P.HT - P.clear);
      V.push(add(entry.door, entry.n, dd), add(exit.door, entry.n, dd));
    }
  }
  for (const p of room.via ?? []) V.push(p);
  if (exit.door) { V.push(Gout); /* 戸口の中心は次の部屋の entry で入れる */ }
  else V.push(exit.point);

  const Rc = inset(room, P.HT + P.clear);
  for (const v of V) if (!v.protect && !inside(Rc, v)) warn(`頂点が内側の矩形の外: ${room.id}`);
  return V;
}
```

### 9.2 フィレットとレッグ（3.2節、4.1節、5.1節）

```js
function buildLeg(V, P) {                     // V: レッグ全体の頂点（部屋をまたいで連結済み）
  const n = V.length, phi = Array(n).fill(0), T = Array(n).fill(0), R = Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) phi[i] = signedAngle(sub(V[i], V[i-1]), sub(V[i+1], V[i]));
  for (let i = 1; i < n - 1; i++) {
    if (Math.abs(phi[i]) < 1e-9 || V[i].stop) continue;   // 止まる角は丸めない
    const t = Math.tan(Math.abs(phi[i]) / 2);
    const avail = (j, k) => protectedSeg(V[j], V[k]) ? 0
                          : len(V[j], V[k]) * (Math.abs(phi[k]) > 1e-9 && !V[k].stop ? 0.5 : 1);
    R[i] = Math.min(V[i].rPref ?? P.rPref, avail(i-1, i) / t, avail(i, i+1) / t);
    T[i] = R[i] * t;
  }
  // 区間の列を作る
  const segs = []; let cur = V[0], s = 0;
  for (let i = 1; i < n; i++) {
    const u = unit(sub(V[i], V[i-1]));
    const end = add(V[i], u, -T[i]);
    if (len(cur, end) > 1e-9) { segs.push({ kind: 'line', s0: s, len: len(cur, end), p0: cur, u, th0: atan2(u) }); s += len(cur, end); }
    if (T[i] > 0) {
      const w = unit(sub(V[i+1], V[i])), sg = Math.sign(phi[i]);
      const c = add(end, { x: -u.y * sg, y: u.x * sg }, R[i]);
      segs.push({ kind: 'arc', s0: s, len: R[i] * Math.abs(phi[i]), c, r: R[i], sg,
                  a0: Math.atan2(end.y - c.y, end.x - c.x), th0: atan2(u) });
      s += R[i] * Math.abs(phi[i]);
      cur = add(V[i], w, T[i]);
    } else cur = V[i];
  }
  unwrapTheta(segs);                          // th0 を前の区間の終わりの方位に 2π 単位で合わせる
  let I = 0; for (const g of segs) { g.k = g.kind === 'arc' ? g.sg / g.r : 0; g.I0 = I; I += g.th0 * g.len + 0.5 * g.k * g.len ** 2; }
  return { segs, length: s, I, R, phi };
}

function legAt(leg, s) {                      // 位置と接線の方位
  const g = findSeg(leg.segs, clamp(s, 0, leg.length)), l = s - g.s0;
  if (g.kind === 'line') return { x: g.p0.x + g.u.x * l, y: g.p0.y + g.u.y * l, th: g.th0 };
  const a = g.a0 + g.sg * l / g.r;
  return { x: g.c.x + g.r * Math.cos(a), y: g.c.y + g.r * Math.sin(a), th: g.th0 + g.k * l };
}
function theta(leg, s) { /* legAt と同じ。範囲外は端の方位 */ }
function Theta(leg, s) {                      // ∫0^s θ
  if (s <= 0) return leg.segs[0].th0 * s;
  if (s >= leg.length) return leg.I + theta(leg, leg.length) * (s - leg.length);
  const g = findSeg(leg.segs, s), l = s - g.s0;
  return g.I0 + g.th0 * l + 0.5 * g.k * l * l;
}
const heading     = (leg, s, P) => (Theta(leg, s + P.Lf) - Theta(leg, s - P.Lb)) / (P.Lb + P.Lf);
const headingRate = (leg, s, P) => (theta(leg, s + P.Lf) - theta(leg, s - P.Lb)) / (P.Lb + P.Lf);
```

### 9.3 角の判定（3.3節）

```js
function classifyCorners(leg, P) {
  const L = P.Lb + P.Lf;
  return leg.corners.map(({ i }) => {
    const k = Math.min(leg.R[i] > 0 ? 1 / leg.R[i] : Infinity, Math.abs(leg.phi[i]) / L);
    if (P.vWalk * k <= P.yawWalk) return 'walk';
    if (P.vDoor * k <= P.yawWalk) return 'slow';
    return 'stop';                            // → 頂点に stop を立ててレッグを分け、間に turn を入れて作り直す
  });
}
```

### 9.4 速さのプロファイル（4.2節）

```js
// zones: [{s0, s1, v}]（レッグを隙間なく覆う。v は 0.8 か 1.4）
function speedProfile(zones, legLength, P, startV = 0, endV = 0) {
  const sub = []; let t = 0;
  // 各境界の変速を、速いほうのゾーンの中に置く
  // ゾーンごとに [先頭の変速][一定][末尾の変速] を並べ、距離が足りなければ v を一段下げて警告
  for (const z of zones) {
    const vin  = prevV(z), vout = nextV(z);   // 前後のゾーンの速さ（端では startV/endV）
    const up   = vin  < z.v ? { v0: vin,  v1: z.v } : null;   // 入ってから加速
    const down = vout < z.v ? { v0: z.v,  v1: vout } : null;  // 出る前に減速
    const dUp = up ? (up.v0 + up.v1) / 2 * P.Te : 0, dDown = down ? (down.v0 + down.v1) / 2 * P.Te : 0;
    const cruise = (z.s1 - z.s0) - dUp - dDown;
    if (cruise < 0) { /* z.v を下げて全体をやり直す */ }
    let s = z.s0;
    if (up)   { sub.push({ type: 'ramp',   t0: t, dt: P.Te, s0: s, v0: up.v0, v1: up.v1 }); t += P.Te; s += dUp; }
    if (cruise > 0) { sub.push({ type: 'cruise', t0: t, dt: cruise / z.v, s0: s, v0: z.v }); t += cruise / z.v; s += cruise; }
    if (down) { sub.push({ type: 'ramp',   t0: t, dt: P.Te, s0: s, v0: down.v0, v1: down.v1 }); t += P.Te; }
  }
  return { sub, duration: t };
}

function sOfT(prof, t) {
  const q = findSub(prof.sub, t), tau = clamp(t - q.t0, 0, q.dt);
  if (q.type === 'cruise') return { s: q.s0 + q.v0 * tau, v: q.v0 };
  const u = tau / q.dt, S = 3*u*u - 2*u*u*u;
  return { s: q.s0 + q.v0 * tau + (q.v1 - q.v0) * q.dt * (u**3 - u**4 / 2), v: q.v0 + (q.v1 - q.v0) * S };
}
```

`turn`（4.3節）も同じ1次元の式で、`s` を角度、`v` を角速度に読み替える（`profile1D(Δ, ωc, Te_rot)`）。

### 9.5 タイムラインから段の表へ、`at(t)`

```js
export function buildRail(layout, timeline, P) {
  const phases = []; let t = 0, pose = initialPose(layout, timeline, P);
  for (const shot of timeline.shots) {
    if (shot.transitionIn === 'dip') phases.push({ type: 'fade', t0: t - P.dip, t1: t + P.dip });   // 黒の層だけ
    if (shot.transitionIn !== 'none') pose = shotStartPose(shot, layout, P);                        // cut/dip で飛ぶ
    const shotT0 = t;
    for (const seg of shot.segments) {
      if (seg.type === 'move') {
        const V = verticesFor(seg, pose, layout, P);           // 9.1節を部屋ごとに連結
        for (const piece of splitAtStops(buildLeg(V, P), P)) { // 9.3節で stop になった角で分割
          if (piece.turnBefore) { const tr = turnPhase(pose, piece.startYaw, P); phases.push({ ...tr, t0: t }); t += tr.dt; pose = tr.endPose; }
          const prof = speedProfile(zonesFor(piece, seg, P), piece.length, P, seg.startV, seg.endV);
          phases.push({ type: 'move', t0: t, t1: t + prof.duration, leg: piece, prof, look: seg.look });
          t += prof.duration; pose = endPoseOf(piece, P);
        }
      } else if (seg.type === 'hold') {
        phases.push({ type: 'hold', t0: t, t1: t + seg.seconds, pose }); t += seg.seconds;
      } else if (seg.type === 'turn') {
        const tr = turnPhase(pose, targetYawPitch(seg, pose), P); phases.push({ ...tr, t0: t }); t += tr.dt; pose = tr.endPose;
      } else if (seg.type === 'crane') {
        phases.push({ type: 'crane', t0: t, t1: t + craneDuration(seg), from: pose, seg }); t = phases.at(-1).t1;
      }
    }
    shots.push({ id: shot.id, t0: shotT0, t1: t });
  }
  return { duration: t, shots, events, warnings, at: (tt) => evalAt(phases, tt, P), ... };
}

function evalAt(phases, t, P) {
  const ph = findPhase(phases, t);            // t0 ≤ t < t1 の段（fade は別に重ねる）
  let x, y, yaw, pitch = 0, v = 0, s = 0;
  switch (ph.type) {
    case 'move': {
      ({ s, v } = sOfT(ph.prof, t - ph.t0));
      ({ x, y } = legAt(ph.leg, s));
      yaw = heading(ph.leg, s, P);
      if (ph.look?.target) ({ yaw, pitch } = blendTarget(yaw, x, y, ph, t, P));
      break;
    }
    case 'hold': ({ x, y, yaw, pitch } = ph.pose); break;
    case 'turn': { const a = profile1DAt(ph, t - ph.t0); ({ x, y } = ph.pose);
                   yaw = ph.yaw0 + a.frac * ph.dYaw; pitch = ph.pitch0 + a.frac * ph.dPitch; break; }
    case 'crane': return craneAt(ph, t);      // R-REVEAL の関数
  }
  return { t, x, y, eye: P.eye, yaw, pitch, fov: P.fov, fade: fadeAt(phases, t, P), s, v, ... };
}
```

- 段の境目で姿勢が連続であることは、各段の `endPose` を次の段の開始に使うことで作る（`cut`／`dip` のときだけ飛ぶ）。
- 決定性：`at(t)` は前計算した配列を読むだけで、乱数・`Date.now()`・前のフレームの値を使わない。前計算は layout と timeline だけから決まる。浮動小数の `Math.sin` などはブラウザ間で最下位の桁が違うことがあるので、「同じ t で2回撮って一致」は同じブラウザの中で判定する。

---

## 10. パラメータの初期値

| 名前 | 値 | 根拠 |
|---|---|---|
| `eye` 目の高さ | 1.6m | 身長1.7m × 0.933（6.1節） |
| `fov` 縦の画角 | 55°（設定 45〜65°） | shotlist。16:9 で横 85.6°（計算） |
| 縦長画面の縦の画角 | 横 ≥ 50° になるまで広げ、上限 75° | 6.2節の計算。論点4 |
| `near` / `far` | 0.1m / 1000m | near 面の四隅 0.146m < 壁との距離 0.4m。far は種明かしの高さ 360m を含む（6.3節） |
| `HT` 壁の厚さの半分 | 0.15m | 依頼の条件（厚さ0.3m） |
| `clear` 壁との目標距離 | 0.6m（下限 0.4m） | 下限は plan.md P3-A1 の受入条件と shotlist 4.2。目標は下限に余裕を持たせた値。2.2節の試算で 0.65〜0.85m を確保できた |
| `approach` ゲートの長さ | 1.5m（`HT + clear` 〜 奥行き − `HT − clear` に収める） | `spike/layout.mjs` の `approach` と同じ。窓 `Lf` の半分以上あれば、戸口での向きのずれが小さい |
| `rPref` 角の半径の希望 | 8m（入らなければ自動で小さく） | 1.4m/s ÷ 10°/s = 8.0m（shotlist 4.2） |
| `sharpMax` 丸めずに折る角の上限 | 10° | 折れた瞬間に横向きの速度成分 1.4·sin10° ≈ 0.24m/s が現れる。目立たない程度として。Q-P3 で確認 |
| `Lb` / `Lf` 先読み窓 | 1m / 3m | 2.2節の試算で角の方位変化 71.6°/m → 22.5°/m。3.5節の試算では止まる角が多いので、論点1で決める |
| `vWalk` / `vDoor` | 1.4 / 0.8m/s | shotlist、Meta の歩く速さ 1.4m/s |
| `Te` 変速の時間 | 0.5秒（smoothstep） | shotlist |
| `yawWalk` / `yawStop` / `yawMax` | 10 / 15 / 20°/s | shotlist、7章 |
| `ωc` / `Te_rot`（`turn`） | 12°/s / 0.75秒 | 止まっているときの上限 15°/s に余裕。補間は shotlist の 0.5〜1秒の中間 |
| ピッチの `ωc` / 上限 | 4°/s / 5°/s | shotlist |
| `Tb` 注視点への切り替え | 1秒 | shotlist の補間 0.5〜1秒の上端（注視点への切り替えは向きの変化が大きくなりやすい） |
| `dip` 暗転 | 0.3秒 + 0.3秒 | shotlist |
| 経路の判定の刻み | 0.02m | 壁との距離の判定用。円弧の最小半径（0.8m 程度）に対して十分細かい |
| 時刻の判定の刻み | 1/120秒 | 60fps の2倍。角速度は中心差分で求める |

---

## 11. 検証方法（`tools/verify-rail.mjs` と `site/dev/rail2d.html`）

### 11.1 自動判定（Node、CI でも走らせられる）

| # | 判定 | 方法 | 合格 |
|---|---|---|---|
| 1 | 壁との最小距離 | 経路を 0.02m 刻みで評価し、全ての壁（各部屋の矩形の4辺を厚さ0.3mの長方形にし、戸口の開口を切り抜いたもの。notch の壁も含める）への距離の最小を求める | 全区間で ≥ 0.4m。部屋の中（ゲートを除く）は ≥ 0.6m を目標として、下回る区間を一覧 |
| 2 | 戸口を抜ける | 各戸口の `events.door` の時刻で、位置と戸口の中心の差、接線と法線の角度、ゲート区間の曲率 | 位置の差 ≤ 0.01m、角度 ≤ 0.5°、ゲート区間の曲率 0 |
| 3 | 戸口での向き | 戸口の中心での `yaw` と法線の差 | ≤ 15° |
| 4 | 速さ | `at(t)` を 1/120秒刻みで評価し、`(s(t+dt) − s(t−dt))/2dt` | 変速中以外は 0／0.8／1.4 のどれか（誤差 1e-6）。変速は 0.5秒 |
| 5 | ヨー・ピッチの角速度 | 中心差分（`cut` の瞬間と、`fade` が 1 の区間は除く） | 歩行中 ≤ 10°/s、停止中 ≤ 15°/s、常に ≤ 20°/s。ピッチ ≤ 5°/s |
| 6 | 連続性 | 隣り合う時刻の位置の差 | `cut` 以外で ≤ 1.4 × dt × 1.01 |
| 7 | 決定性 | 同じ t を2回評価、t をばらばらの順で評価、`JSON.stringify` で比べる | 完全一致 |
| 8 | 壁を見つめない | `move` 中、`yaw` の向きに 2D の光線を飛ばし、最初に当たる壁までの距離 | ≥ 1.0m（下回る区間を警告として一覧。意図した構図なら許す） |
| 9 | 尺 | `shots[].t0/t1` と shotlist の目安の差、全体の `duration` | 一覧を出す（合否ではなく情報） |
| 10 | near 面 | `near × √(1 + tan²(縦/2)·(1 + aspect²))` < 判定1の最小距離 | 縦長・横長の両方で満たす |

結果は表にして標準出力と `out/verify-rail.json`（gitignore）に出す。違反は「時刻・位置・部屋ID・値」で並べ、`site/dev/rail2d.html?t=…` で開けるようにする。

### 11.2 目で見る確認（`site/dev/rail2d.html`）

- 部屋（色分け）、壁（厚さつきの長方形）、戸口、notch、内側の矩形 `R_c`（点線）、経路（速さで色分け：0.8 と 1.4 と変速中）、1秒ごとの目盛り、2秒ごとの視線の矢印、止まって向きを変える点（記号）、判定1・5の違反（赤）。
- t のスライダー（skill `anthropic-skills:single-point-slider` に従い、最初から1時点を選んでいる見た目にする）と、その時刻の `Pose2D` の数値表示。
- R-HARNESS で `?t=秒` のスクショを撮り、3D 画面と並べる。

### 11.3 3D での確認（P3-A2）

- `?t=秒` で同じ画が2回出るか（スクショの画素比較）。
- 1秒刻みのコンタクトシートで、戸口の通過と角の前後を目で見る（Q-P3 の材料）。

---

## 12. スクロールやドラッグで進行を操作する場合

基本の操作はシークバーと再生ボタン（R-UI）。キャンバス上のホイールやドラッグで進行を動かす場合の考慮点：

1. **画は常に `at(表示時刻)`**。入力は「目標時刻」を動かし、表示時刻がそれを追う。シークバーでのシークは補間なしで飛ぶ（shotlist 6.4）。ホイールの小さな刻みだけ、表示時刻を目標へ短くなめらかに寄せてよい（時定数 0.15秒程度。フレームの経過時間で `1 − exp(−dt/τ)` を使う）。この平滑化は UI の状態で、`at(t)` 自体は純関数のまま。テスト用の `seek(t)` は平滑化を通さない。
2. **大きく飛ぶときは早送りで飛ばない**。目標と表示の差が 2秒を超えたら、高速で経路をなぞらずに瞬時に切り替える（必要なら 0.2秒の暗転）。速い移動の映像は、利用者の操作がきっかけでも酔いの原因になる（WCAG 2.3.3 は操作をきっかけにした動きを対象にしている、https://w3.org/WAI/WCAG21/Understanding/animation-from-interactions ）。
3. **ホイールの量は単位をそろえる**。`WheelEvent.deltaY` の単位は `deltaMode`（ピクセル／行／ページ）で変わるので、必ず `deltaMode` を見て換算する（https://developer.mozilla.org/docs/Web/API/WheelEvent/deltaMode ）。目安：1行 = 16px、1ページ = 画面の高さ。換算後 200px あたり 1秒進める。ピンチ操作も `ctrlKey` つきの wheel イベントになるので除外する（https://developer.mozilla.org/en-us/docs/web/events/wheel ）。ページのスクロールを止めるため `{ passive: false }` で登録して `preventDefault()`。
4. **タッチ**：キャンバスに `touch-action: none` を指定し、Pointer Events と `setPointerCapture` で受ける（`touch-action` を指定しないと、ブラウザがパンを始めた時点で `pointercancel` が来る。https://developer.mozilla.org/Web/CSS/touch-action ）。縦に上へなでると進む、を既定にする。
5. **操作したら自動再生を止める**。ホイールやドラッグの間は一時停止にし、再生ボタンで再開する（論点5）。
6. **逆向き**：時刻を戻すと、カメラは前を向いたまま後ろへ下がる（動画の巻き戻しと同じ）。向きを反転させない。
7. **ページ全体のスクロールに結びつける方式（スクロールテリング）は採らない**。スマホでアドレスバーの出入りで画面の高さが変わる、慣性スクロールで速さを制御できない、という問題がある。シークバーを主にする計画と合う。
8. **種明かしの先回り**：初回だけ S16 より後へのシークを丸めるかどうかは shotlist 7章 論点4。ホイール・ドラッグにも同じ規則をかける。
9. **動きを減らす設定**では、ホイール・ドラッグは「次の代表の画／前の代表の画」への切り替えにする（連続移動をしない）。

---

## 13. 判断が必要な論点

1. **歩行中のヨー上限と先読み窓の長さ**：shotlist の 10°/s と窓 4m（後ろ1m＋前3m）のままだと、実データの試算（3.5節の2回目の配置）で 37 の角のうち 22 が「止まって向きを変える」（1回 約8秒）になる。案：(a) 窓を 1m＋8m にする（止まる角 1。ただし角のかなり手前から向きが変わり始める）、(b) 歩行中の上限を 15°/s にゆるめ、窓 1m＋5m（止まる角 1）、(c) そのまま。第2幕は暗転でつなぐので、実際に通しで歩く区間の角だけが問題になる。Q-P3 で (a) と (b) を動画で見比べて決めるのがよい。
2. **目の高さ**：1.6m（推奨。人影 1.7m の目の高さと地平線がそろう）か、plan.md の 1.5m か。
3. **L2 への依頼**：続けて通る2つの戸口を、なるべく向かい合う壁の同じ位置に置く（直進で抜けられ、角が減る）。隣り合う壁になる場合は、角の点から両方のゲートまで 4.6m 以上（0.8m/s で 10°/s に収まる半径）取れる位置を優先する。
4. **縦長画面の画角**：縦を 75° まで広げる（横 約39°）か、16:9 の帯で表示するか（R-UI と）。
5. **ホイール・ドラッグで自動再生を止めるか**（12章）。
6. **入れない部屋の基準**：shotlist の「短辺 1.5m 未満」に加え、内側の余白が取れない部屋も「のぞくだけ」にする（3.4節）。現時点のスナップショットでは、短辺 0.9m の部屋が順路上にあり、壁との距離が 0.14m まで下がった。
7. **大広間の入口の幅**：shotlist の 1.2m 開口の案では、抱きとの横の距離が 0.6m（下限 0.4m は満たす）。spike の既定は 2.4m。どちらでもレールは作れる。
8. **2階層目の壁の高さ**（依頼の 2.5m、shotlist の案 1.1m）：経路の作り方は変わらない。1.1m なら壁越しに隣の部屋が見えるので、判定8（壁を見つめない）の対象を高い壁だけにしてよい。

---

## 14. 出典

- three.js `CatmullRomCurve3`：https://threejs.org/docs/pages/CatmullRomCurve3.html
- three.js `Curve`（`getPointAt`、`getUtoTmapping`、`arcLengthDivisions` 既定 200）：https://threejs.org/docs/pages/Curve.html 、同梱ソース `site/vendor/three/three.core.js`（r187）
- three.js `PerspectiveCamera`（`fov` は縦、既定 50）：https://threejs.org/docs/pages/PerspectiveCamera.html
- three.js `Euler`（順序の指定、内因性の Tait–Bryan 角）：https://threejs.org/docs/pages/Euler.html
- Yuksel, Schaefer, Keyser「Parameterization and Applications of Catmull-Rom Curves」：https://cemyuksel.com/research/catmullrom_param/ 、https://people.engr.tamu.edu/schaefer/research/cr_cad.pdf
- Euler spiral / Track transition curve：https://en.wikipedia.org/wiki/Euler_spiral 、https://en.wikipedia.org/wiki/Track_transition_curve
- Smoothstep：https://en.wikipedia.org/wiki/Smoothstep
- Meta「Locomotion design techniques best practices」：https://developers.meta.com/horizon/resources/locomotion-design-techniques-best-practices/
- So, Lo, Ho (2001)「Effects of Navigation Speed on Motion Sickness Caused by an Immersive Virtual Environment」Human Factors 43(3)：https://www.ieda.ust.hk/dfaculty/so/pdf/So-et-al-2001a-HumanFactors.pdf
- Kim & Park (2020)「The Onset Threshold of Cybersickness in Constant and Accelerating Optical Flow」Applied Sciences 10(21) 7808：https://mdpi.com/2076-3417/10/21/7808
- Terenzi & Zaal（NASA Ames）：https://ntrs.nasa.gov/api/citations/20200000787/downloads/20200000787.pdf （数値は `docs/shotlist.md` 4.1 の引用。本調査では PDF を直接取得できなかった）
- Lin, Duh, Parker (2002)「Effects of field of view on presence, enjoyment, memory, and simulator sickness in a virtual environment」：https://research.polyu.edu.hk/en/publications/effects-of-field-of-view-on-presence-enjoyment-memory-and-simulat/
- RED「Camera panning speed」：https://www.red.com/red-101/camera-panning-speed
- NC State Ergonomics Center「Anthropometric Summary Data Tables」：https://www.ergocenter.ncsu.edu/wp-content/uploads/sites/18/2017/09/Anthropometric-Summary-Data-Tables.pdf
- Rogers (1996)「The horizon-ratio relation as information for relative size in pictures」：https://link.springer.com/content/pdf/10.3758/BF03205483.pdf
- WCAG 2.3.3 Animation from Interactions：https://w3.org/WAI/WCAG21/Understanding/animation-from-interactions
- web.dev「prefers-reduced-motion」：https://web.dev/prefers-reduced-motion
- MDN `WheelEvent.deltaMode`：https://developer.mozilla.org/docs/Web/API/WheelEvent/deltaMode 、`wheel` イベント：https://developer.mozilla.org/en-us/docs/web/events/wheel
- MDN `touch-action`：https://developer.mozilla.org/Web/CSS/touch-action
