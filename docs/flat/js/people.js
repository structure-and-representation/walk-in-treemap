import * as THREE from 'three';
import { PERSON_HEIGHT, PERSON_RADIUS, PERSON_COLOR, PERSON_SEGMENTS } from './config.js';

// 身長1.7mの人影（胴体のカプセル + 頭の球）を、場面モデルの people の位置に置く。
// 位置は model.js の placePeople が決める（部屋の中心ではなく順路から離れた点）。
// 材質は最初から transparent にして、状態の people.opacity だけを動かす（reveal.md 7.4）。
export function buildPeople(model) {
  const list = model.people;
  const headR = 0.12;
  const bodyTop = PERSON_HEIGHT - 2 * headR + 0.04;
  const capLen = bodyTop - 2 * PERSON_RADIUS;
  const mat = new THREE.MeshLambertMaterial({ color: PERSON_COLOR, transparent: true, opacity: 1 });
  const S = PERSON_SEGMENTS;
  const body = new THREE.InstancedMesh(new THREE.CapsuleGeometry(PERSON_RADIUS, capLen, S.capsuleCap, S.capsuleRadial).translate(0, bodyTop / 2, 0), mat, list.length);
  const head = new THREE.InstancedMesh(new THREE.SphereGeometry(headR, S.head[0], S.head[1]).translate(0, PERSON_HEIGHT - headR, 0), mat, list.length);
  body.name = 'people-body';
  head.name = 'people-head';
  const m = new THREE.Matrix4();
  list.forEach((p, i) => { m.makeTranslation(p.x, 0, p.y); body.setMatrixAt(i, m); head.setMatrixAt(i, m); });
  body.instanceMatrix.needsUpdate = head.instanceMatrix.needsUpdate = true;
  const group = new THREE.Group();
  group.name = 'people';
  group.add(body, head);
  group.userData.material = mat;
  return group;
}
