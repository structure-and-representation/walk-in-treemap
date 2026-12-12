// 縮尺・寸法・演出の既定値をここに集める（three に依存しない。Node からも読める）。
// 縮尺: 1兆円 = 100㎡、1単位 = 1m。データの単位は億円なので、1億円 = 0.01㎡。
export const AREA_PER_OKU_YEN = 100 / 10000; // ㎡ / 億円
export const EXPECTED_TOTAL_OKU = 1223092; // 令和8年度一般会計歳出の総額（検算用）

// 人の尺度（m）
export const PERSON_HEIGHT = 1.7;
export const EYE_HEIGHT = 1.6;
export const PERSON_RADIUS = 0.2; // 肩幅の目安
export const PERSON_SEGMENTS = { capsuleCap: 4, capsuleRadial: 10, head: [12, 8] }; // R001-12

// 壁（m）。level 1 = 1階層目の境界（区分の区画）、level 2 = 2階層目の境界（区画の中の部屋）。天井はない。
// 2階層目（内訳の壁）は目線（1.6m）より低い 1.1m が既定（route-plan.md 9章の論点2。S07〜S09 の「低い壁越しに見渡す」画の前提）。
// 比較用に URL の ?wall2=2.5 で 2階層目の高さを変えられる（main.js）。
export const WALL_THICKNESS = 0.3;
export const WALL_HEIGHTS = { 1: 6, 2: 1.1 };
export const FLOOR_THICKNESS = 0.2; // 上面が y=0

// くぼみ（部屋にならない小さい費目）の縁取り
export const ALCOVE_CURB = { height: 0.12, width: 0.08, lift: 0.004 };

// レイアウト（spike/layout.mjs の DEFAULTS と同じ値。R001-03）
export const LAYOUT_OPTIONS = {
  m2PerUnit: AREA_PER_OKU_YEN,
  minRoomArea: { top: 10, inner: 20 }, // ㎡。これ未満の区分は部屋にせず「くぼみ」
  door: { min: 2.0, preferred: 2.4, margin: 0.3 },
  minWalkSide: 1.2,
  approach: 1.5,
};
// 語りの順の終盤（この順で最後に歩く）。それ以外の区分は小さい順。
export const CLIMAX = ['地方交付税交付金等', '国債費', '社会保障関係費'];

// カメラ
export const CAMERA = {
  fov: 60, // 垂直画角（度）
  near: 0.05,
  far: 1000,
  entryInset: 1.0, // 「入口に立つ」とき、戸口から部屋の中へ入る距離（m）。奥行きの45%が上限
  wallClearance: 0.4, // カメラと壁面の最小距離（m）。goto の検査に使う
  topMargin: 1.04, // 真上の正射影で全体の周りに残す余白（倍率）
  topHeight: 200,
};

// フォグ・格子線
export const FOG = { near: 30, far: 300 };
export const GRID_SPACING = 10;
export const GRID_LINE_WIDTH = 0.05;
export const GRID_OPACITY = 0.12;

// 光（壁と人影だけが受ける。床は MeshBasic で palette の色そのまま）
export const LIGHTS = { ambient: 1.8, sun: 2.0, sunPosition: [-40, 100, 60] };

// 人影（model.js の1部屋1人の配置と、crowd.js の人数を増やす配置で使う）
//   人数 = clamp(round(金額 / perOku), min, max)。perOku は億円（10000 = 1兆円につき1人）
//   minRouteDistance：歩く経路・順路の線から離す距離（m）。1.2m では見る向きの正面に来た人影が画面を大きくふさいだので 2.2m（2026-12-12）。wallMargin：壁の面から。doorClear：戸口の中心から
//   minSpacing／maxSpacing：人どうしの間隔の下限と上限の目安（m）。広い部屋は広さ÷人数から決め、置けなければ縮める
//   fallbackRouteDistance：経路から minRouteDistance 離せない小さい部屋で、それでも置く下限（m）。これも取れない部屋には置かない
//   stopClear：カメラが止まって見回す点（出発点・止まる点・戸口越しの点）から離す距離（m）
//   viewClear・viewHalfDeg：歩く間のカメラの正面の扇（±viewHalfDeg）で、この距離より近くに置かない（画面を大きくふさがない）
export const PEOPLE = {
  perOku: 10000, min: 1, max: 40,
  minRouteDistance: 2.2, wallMargin: 0.6, doorClear: 2.0, gridStep: 0.5,
  minSpacing: 1.2, maxSpacing: 9, tries: 400, fallbackRouteDistance: 2.0, stopClear: 7, viewClear: 4.5, viewHalfDeg: 45,
};

// 色（床以外）。床の色は palette.js
export const SKY_COLOR = '#dce9f4';
export const WALL_COLOR = '#f4f1ea';
export const PERSON_COLOR = '#2b2f3a';
export const CURB_COLOR = '#8f8a80';

export const MAX_PIXEL_RATIO = 2;
