import * as THREE from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js';
import { setupTroika, preloadGlyphs, createWallLabel, createFloorLabel, syncText, FONT_URL } from './text-labels.js';

const params = new URLSearchParams(location.search);
const SDF = Number(params.get('sdf') || 128);
const texts = await (await fetch('./texts.json')).json();

setupTroika({ sdfGlyphSize: SDF });

// ---------- シーン（確認用の最小ツリーマップ風の部屋） ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
const W = Number(params.get('w') || 1280), H = Number(params.get('h') || 720);
renderer.setSize(W, H, false);
canvas.style.width = W + 'px'; canvas.style.height = H + 'px';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xdfe6ee);
const camera = new THREE.PerspectiveCamera(60, W / H, 0.2, 400);

const mat = (c) => new THREE.MeshBasicMaterial({ color: c });
const floor = (x0, z0, x1, z1, c) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat(c));
  m.rotation.x = -Math.PI / 2; m.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2); scene.add(m);
};
const wall = (x0, z0, x1, z1, h, c = 0xf4f1ea) => { // 厚さ0.3mの壁
  const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
  const m = new THREE.Mesh(new THREE.BoxGeometry(len, h, 0.3), mat(c));
  m.position.set((x0 + x1) / 2, h / 2, (z0 + z1) / 2);
  m.rotation.y = -Math.atan2(dz, dx); scene.add(m);
};
// 部屋A: 30x20 (x:0..30, z:0..20) 壁6m / 部屋B: x30..45, z0..12 / 部屋C: x30..45, z12..20 壁2.5m
floor(0, 0, 30, 20, 0xc9d8c5); floor(30, 0, 45, 12, 0xd8c9c5); floor(30, 12, 45, 20, 0xc5c9d8);
wall(0, 0, 45, 0, 6); wall(0, 20, 45, 20, 6); wall(0, 0, 0, 20, 6); wall(45, 0, 45, 20, 6);
wall(30, 0, 30, 20, 6);              // A | B,C の仕切り（遮蔽テスト用）
wall(30, 12, 45, 12, 2.5);            // B | C

// ---------- 文字 ----------
const items = [];
const add = (t) => { scene.add(t); items.push(t); return t; };

// 北壁(z=0)の内側(+z向き)。troikaの文字は既定で +Z を向く
const [w0, w1] = texts.walls;
// 比較: 同じ位置・大きさで上段=troika(SDF)、下段=Canvas 2D テクスチャ
add(createWallLabel({ text: w0.name, position: new THREE.Vector3(8, 4.5, 0.17), fontSize: 0.9 }));
add(createWallLabel({ text: w0.amount, position: new THREE.Vector3(22, 4.5, 0.17), fontSize: 0.9 }));
scene.add(await makeCanvasLabel(w0.name, new THREE.Vector3(8, 3.0, 0.17), 0.9));
scene.add(await makeCanvasLabel(w0.amount, new THREE.Vector3(22, 3.0, 0.17), 0.9));
// 比較(下段): TextGeometry（typeface.json。測定用に本ツールで変換した版）
const tgFont = new FontLoader().parse(await (await fetch('./fonts/WalkSansJP-Bold.typeface.json')).json());
const tgLabel = (str, x, y, size) => {
  const g = new TextGeometry(str, { font: tgFont, size, depth: 0.02, curveSegments: 4, bevelEnabled: false });
  g.computeBoundingBox(); const b = g.boundingBox; g.translate(-(b.max.x + b.min.x) / 2, -(b.max.y + b.min.y) / 2, 0);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x111111 }));
  m.position.set(x, y, 0.16); scene.add(m); return m;
};
tgLabel(w0.name, 8, 1.5, 0.9); tgLabel(w0.amount, 22, 1.5, 0.9); // size は em 高（troika の fontSize と同じ意味）

// 小部屋C（壁2.5m）の文字: 南壁(z=20)の内側は -z 向き → rotationY = PI
add(createWallLabel({ text: texts.walls[5].name, position: new THREE.Vector3(37.5, 1.5, 19.83), rotationY: Math.PI, fontSize: 0.32, maxWidth: 6 }));
add(createWallLabel({ text: texts.walls[5].amount, position: new THREE.Vector3(37.5, 1.0, 19.83), rotationY: Math.PI, fontSize: 0.32 }));
// 西壁(x=0)の内側(+x向き): rotationY = +PI/2
add(createWallLabel({ text: texts.walls[1].name + '\n' + texts.walls[1].amount, position: new THREE.Vector3(0.17, 3.2, 10), rotationY: Math.PI / 2, fontSize: 0.9 }));
// 遮蔽テスト: 仕切り壁(x=30)の B 側(+x向き)にある文字。部屋Aからは壁越しで見えてはいけない
add(createWallLabel({ text: texts.occluded, position: new THREE.Vector3(30.17, 3.0, 8), rotationY: Math.PI / 2, fontSize: 0.6, color: 0xcc0000, outline: false }));
// 床ラベル（真上から読む）
add(createFloorLabel({ text: texts.walls[0].name + '\n' + texts.walls[0].amount, position: new THREE.Vector3(15, 0, 10), fontSize: 2.2 }));
add(createFloorLabel({ text: texts.walls[2].name, position: new THREE.Vector3(37.5, 0, 6), fontSize: 1.3, maxWidth: 12 }));
add(createFloorLabel({ text: texts.walls[5].name, position: new THREE.Vector3(37.5, 0, 16), fontSize: 0.9, maxWidth: 12 }));

// ---------- 準備: フォントとSDFを先に用意 ----------
const t0 = performance.now();
const charset = [...new Set(items.map((t) => t.text).join('') + texts.walls.map(w => w.name + w.amount).join(''))].join('');
const allChars = params.get('all') ? (await (await fetch('./chars-project.txt')).text()) : '';
await preloadGlyphs(charset + allChars, SDF);
await Promise.all(items.map(syncText));
const tSync = performance.now() - t0;

// ---------- 視点 ----------
const VIEWS = {
  near:     { pos: [15, 1.6, 12],  look: [15, 2.8, 0] },    // 北壁の正面 12m
  oblique:  { pos: [1.5, 1.6, 3.5], look: [28, 3.0, 0] },   // 壁沿いのほぼ真横から（斜め）
  far:      { pos: [28, 1.6, 19],  look: [8, 3.0, 0] },     // 対角の遠方（約 28m）
  small:    { pos: [37.5, 1.6, 14.5], look: [37.5, 1.3, 20] }, // 小部屋C（壁2.5m）の南壁
  occluded: { pos: [24, 1.6, 8],   look: [30, 3.0, 8] },    // 仕切り壁の手前から壁越しの文字を見る
  control:  { pos: [38, 1.6, 8],   look: [30, 3.0, 8] },    // 同じ文字を B 側から見る（対照。見えるはず）
  compare:  { pos: [15, 1.6, 12],  look: [15, 3.7, 0] },
  compareFar: { pos: [15, 1.6, 19], look: [15, 3.7, 0] },
  compareObl: { pos: [4, 1.6, 3],  look: [20, 3.7, 0] },
  top:      { pos: [22.5, 55, 10], look: [22.5, 0, 10], up: [0, 0, -1], fov: 55 },
};
function setView(name) {
  const v = VIEWS[name];
  camera.position.set(...v.pos);
  camera.up.set(...(v.up || [0, 1, 0]));
  camera.fov = v.fov || 60; camera.updateProjectionMatrix();
  camera.lookAt(...v.look);
  renderer.render(scene, camera);
}
// 字幕（HTML）
const cap = document.getElementById('caption');
cap.textContent = texts.subtitles[1];
document.getElementById('room').textContent = '現在の部屋: ' + w0.name + '、' + w0.amount;
if (params.get('cap') === 'large') document.documentElement.style.setProperty('--caption-scale', '1.5');

window.setView = setView;
window.__items = items; window.__renderer = renderer; window.__scene = scene; window.__camera = camera;
const atlas = items[0].textRenderInfo?.sdfTexture;
window.__info = {
  sdfGlyphSize: SDF, tSyncMs: Math.round(tSync), textCount: items.length, uniqueChars: [...charset].length,
  atlas: atlas ? { w: atlas.image.width, h: atlas.image.height } : null,
  fontUrl: FONT_URL,
};
window.__ready = true;
setView(params.get('view') || 'near');
window.__info.render = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures };

// ---------- Canvas 2D テクスチャ版（比較用） ----------
async function makeCanvasLabel(str, pos, size) {
  const face = new FontFace('WalkSansJPcanvas', `url(${FONT_URL})`);
  document.fonts.add(await face.load());
  const PX = 256; // 1文字(em)あたりのテクスチャ画素数
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = `${PX}px WalkSansJPcanvas`;
  const w = Math.ceil(ctx.measureText(str).width) + PX * 0.2, h = Math.ceil(PX * 1.4);
  c.width = w; c.height = h;
  ctx.font = `${PX}px WalkSansJPcanvas`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round'; ctx.lineWidth = PX * 0.08; ctx.strokeStyle = 'rgba(255,255,255,.9)';
  ctx.strokeText(str, w / 2, h / 2); ctx.fillStyle = '#111'; ctx.fillText(str, w / 2, h / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w / PX * size, h / PX * size),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  m.position.copy(pos);
  return m;
}
