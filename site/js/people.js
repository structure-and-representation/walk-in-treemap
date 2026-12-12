import * as THREE from 'three';
import { PERSON_HEIGHT, PERSON_RADIUS, PERSON_COLOR, WALL_THICKNESS, WALKABLE_CLEAR_WIDTH } from './config.js';

// 歩ける広さのある葉（壁の内側の有効幅が WALKABLE_CLEAR_WIDTH 以上）を返す。
export function walkableRooms(layout) {
  return layout.nodes.filter((n) => n.isLeaf && n.depth >= 1
    && Math.min(n.x1 - n.x0, n.y1 - n.y0) - WALL_THICKNESS >= WALKABLE_CLEAR_WIDTH);
}

// 身長1.7mの人影（胴体のカプセル + 頭の球）を、各部屋の中央に1体ずつ置く。
export function buildPeople(layout) {
  const rooms = walkableRooms(layout);
  const headR = 0.12;
  const bodyTop = PERSON_HEIGHT - 2 * headR + 0.04; // 頭と少し重ねて首をなくす
  const capLen = bodyTop - 2 * PERSON_RADIUS;
  const mat = new THREE.MeshLambertMaterial({ color: PERSON_COLOR });
  const body = new THREE.InstancedMesh(
    new THREE.CapsuleGeometry(PERSON_RADIUS, capLen, 6, 14).translate(0, bodyTop / 2, 0), mat, rooms.length);
  const head = new THREE.InstancedMesh(
    new THREE.SphereGeometry(headR, 16, 12).translate(0, PERSON_HEIGHT - headR, 0), mat, rooms.length);
  body.name = 'people-body';
  head.name = 'people-head';
  const m = new THREE.Matrix4();
  rooms.forEach((n, i) => {
    m.makeTranslation((n.x0 + n.x1) / 2, 0, (n.y0 + n.y1) / 2);
    body.setMatrixAt(i, m);
    head.setMatrixAt(i, m);
  });
  body.instanceMatrix.needsUpdate = head.instanceMatrix.needsUpdate = true;
  const group = new THREE.Group();
  group.name = 'people';
  group.add(body, head);
  group.userData.rooms = rooms;
  return group;
}
