import * as THREE from 'three';
import { buildFloors } from './floors.js';
import { buildWalls } from './walls.js';
import { buildPeople } from './people.js';
import { buildGrid } from './grid.js';

// レイアウトから3D空間（床・壁・人影）を組み立てる。座標: x = 2Dの x、z = 2Dの y、y が高さ。
export function buildWorld(layout, { grid = true } = {}) {
  const group = new THREE.Group();
  group.name = 'world';
  group.add(buildFloors(layout), buildWalls(layout), buildPeople(layout));
  if (grid) group.add(buildGrid(layout));
  return group;
}
