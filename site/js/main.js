import * as THREE from 'three';
import { loadBudget } from './data.js';
import { layoutTreemap } from './layout.js';
import { buildWorld } from './world.js';
import { createCamera } from './camera.js';
import { AREA_PER_OKU_YEN, SKY_COLOR, MAX_PIXEL_RATIO } from './config.js';

const params = new URLSearchParams(location.search);
const view = params.get('view');          // 'top' | 'eye' | なし（最大の部屋の目線）
const roomName = params.get('room');      // 目線の視点で立つ部屋の名前
const still = params.get('still') === '1'; // 1フレームだけ描画して止める（撮影用）

const statusEl = document.getElementById('status');
const setStatus = (text) => { statusEl.textContent = text; statusEl.hidden = !text; };

async function main() {
  const data = await loadBudget();
  if (data.unit && data.unit !== '億円') console.warn(`想定外の単位です: ${data.unit}（億円として扱います）`);
  const layout = layoutTreemap(data, { areaPerUnit: AREA_PER_OKU_YEN });

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: still });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.getElementById('stage').appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY_COLOR);
  scene.add(new THREE.AmbientLight(0xffffff, 1.8));
  const sun = new THREE.DirectionalLight(0xffffff, 2.0);
  sun.position.set(-40, 100, 60);
  scene.add(sun);
  const cam = createCamera({ view, roomName }, layout, window.innerWidth / window.innerHeight);
  scene.add(buildWorld(layout, { grid: cam.info.view !== 'top' }));
  // 遠くがかすむ程度の薄いフォグ（真上からの視点では全体が白くならないよう使わない）
  if (cam.fog) scene.fog = new THREE.Fog(SKY_COLOR, 30, 300);
  if (cam.info.warning) { console.warn(cam.info.warning); }

  const render = () => renderer.render(scene, cam.camera);
  const onResize = () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(window.innerWidth, window.innerHeight);
    cam.resize(window.innerWidth / window.innerHeight);
    if (still) render();
  };
  window.addEventListener('resize', onResize);

  // デバッグ・撮影用に状態を公開する
  window.walkInTreemap = { THREE, renderer, scene, camera: cam.camera, layout, info: cam.info, render };

  if (still) {
    render();
  } else {
    const loop = () => { render(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    render();
  }
  setStatus(cam.info.warning || '');
  document.body.dataset.ready = '1';
}

main().catch((err) => {
  console.error(err);
  setStatus(`エラー: ${err.message}`);
  document.body.dataset.error = '1';
});
