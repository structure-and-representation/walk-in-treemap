import * as THREE from 'three';
import { buildFloors, buildCurbs } from './floors.js';
import { buildWalls } from './walls.js';
import { buildPeople } from './people.js';
import { buildGrid } from './grid.js';
import { SKY_COLOR, LIGHTS, FOG, CAMERA } from './config.js';

/**
 * 組み立て（1回だけ）：場面モデル → three のオブジェクト。時刻には依存しない。
 * 戻り値 Stage = { scene, root, parts, cameras: { perspective, orthographic }, dispose() }
 *   parts: { floors, curbs, walls: Group(userData.byLevel = {1: InstancedMesh, 2: …}), people, grid }
 * 時刻による変化（カメラ・フォグ・壁の高さの倍率・人影や格子線の濃さ）は apply.js の applyState だけが行う。
 */
export function buildStage(model) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY_COLOR);
  // フォグは最初から付けておき、near/far だけを状態で動かす（付け外しはシェーダーの作り直しになる）
  scene.fog = new THREE.Fog(SKY_COLOR, FOG.near, FOG.far);
  scene.add(new THREE.AmbientLight(0xffffff, LIGHTS.ambient));
  const sun = new THREE.DirectionalLight(0xffffff, LIGHTS.sun);
  sun.position.set(...LIGHTS.sunPosition);
  scene.add(sun);

  const root = new THREE.Group();
  root.name = 'world'; // 座標: x = 2D の x、z = 2D の y、y が高さ（m）
  const parts = {
    floors: buildFloors(model),
    curbs: buildCurbs(model),
    walls: buildWalls(model),
    people: buildPeople(model),
    grid: buildGrid(model),
  };
  root.add(parts.floors, parts.curbs, parts.walls, parts.people, parts.grid);
  scene.add(root);

  // カメラは2台を常駐させ、状態の camera.kind で使い分ける（reveal.md 7.4）
  const perspective = new THREE.PerspectiveCamera(CAMERA.fov, 1, CAMERA.near, CAMERA.far);
  const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500);
  perspective.name = 'perspective';
  orthographic.name = 'orthographic';

  const dispose = () => {
    root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) [].concat(o.material).forEach((m) => m.dispose());
      if (o.isInstancedMesh) o.dispose();
    });
    scene.clear();
  };
  return { scene, root, parts, cameras: { perspective, orthographic }, dispose };
}
