// 縮尺・寸法・色などの定数をここに集める。
// 縮尺: 1兆円 = 100㎡、1単位 = 1m。データの単位は億円なので、1億円 = 0.01㎡。
export const AREA_PER_OKU_YEN = 100 / 10000; // ㎡ / 億円

// 人の尺度（m）
export const PERSON_HEIGHT = 1.7;
export const EYE_HEIGHT = 1.6;
export const PERSON_RADIUS = 0.2; // 肩幅の目安

// 壁（m）。階層の深さ -> 高さ。天井はない。
export const WALL_THICKNESS = 0.3;
export const WALL_HEIGHTS = { 1: 6, 2: 2.5 };
export const WALL_HEIGHT_DEEPER = 1.0; // 3階層目以降（現状のデータには出てこない）

export const FLOOR_THICKNESS = 0.2; // 上面が y=0

// 床の格子線（目線の視点の距離感の手がかり）
export const GRID_SPACING = 10;
export const GRID_LINE_WIDTH = 0.05;

// 「歩ける広さ」: 壁の内側の有効幅がこれ以上の葉に人影を1体置く
export const WALKABLE_CLEAR_WIDTH = 0.9;

// 色
export const SKY_COLOR = '#dce9f4';
export const WALL_COLOR = '#f4f1ea';
export const PERSON_COLOR = '#2b2f3a';
// 区分ごとの床の基調色（dataviz スキルの categorical 8色、固定順）
export const SECTION_COLORS = [
  '#257de0', '#f47230', '#00b894', '#f2a600',
  '#ee7fac', '#008a17', '#6a4ce2', '#ec4647',
];
export const SECTION_COLOR_OTHER = '#8a94a0'; // 9区分目以降（暫定）

export const MAX_PIXEL_RATIO = 2;
