import * as THREE from 'three';
import { EYE_HEIGHT } from './config.js';

const area = (n) => (n.x1 - n.x0) * (n.y1 - n.y0);

export function largestLeaf(layout) {
  return layout.nodes.filter((n) => n.isLeaf && n.depth >= 1).sort((a, b) => area(b) - area(a))[0];
}

// 部屋を名前（または「区分/部屋」の経路）で探す。区分（葉でないノード）も部屋として扱う。
export function findRoom(layout, query) {
  if (!query) return null;
  const hits = layout.nodes.filter((n) => n.depth >= 1 && (n.name === query || n.path.join('/') === query));
  return hits.sort((a, b) => area(b) - area(a))[0] || null;
}

// 目線の視点: 部屋の長い軸に沿って、全体の中心に近い側の短辺（入口）に立ち、反対側の奥を見る。
export function eyePose(layout, room) {
  const cx = layout.width / 2, cz = layout.height / 2;
  const w = room.x1 - room.x0, d = room.y1 - room.y0;
  const alongX = w >= d;
  const [lo, hi, mid, c, len] = alongX
    ? [room.x0, room.x1, (room.y0 + room.y1) / 2, cx, w]
    : [room.y0, room.y1, (room.x0 + room.x1) / 2, cz, d];
  const startLow = Math.abs(lo - c) <= Math.abs(hi - c);
  const inset = Math.min(1.2, len * 0.25); // 壁の内側へ入る距離
  const from = startLow ? lo + inset : hi - inset;
  const to = startLow ? hi : lo;
  const position = alongX ? new THREE.Vector3(from, EYE_HEIGHT, mid) : new THREE.Vector3(mid, EYE_HEIGHT, from);
  const target = alongX ? new THREE.Vector3(to, EYE_HEIGHT, mid) : new THREE.Vector3(mid, EYE_HEIGHT, to);
  return { position, target };
}

// ?view=eye&room=名前 / ?view=top / 指定なし（= 最大の部屋の目線）
export function createCamera({ view, roomName }, layout, aspect) {
  const info = { view: view === 'top' ? 'top' : 'eye', room: null, warning: null };

  if (info.view === 'top') {
    const margin = 1.04;
    const halfH = (layout.height / 2) * margin, halfW = (layout.width / 2) * margin;
    const cx = layout.width / 2, cz = layout.height / 2;
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500);
    camera.position.set(cx, 200, cz);
    camera.up.set(0, 0, -1); // 画面の上 = -z（2Dツリーマップの上）
    camera.lookAt(cx, 0, cz);
    const resize = (a) => {
      // 全体が収まるように、縦横のどちらかに合わせる
      const hh = Math.max(halfH, halfW / a);
      camera.left = -hh * a; camera.right = hh * a; camera.top = hh; camera.bottom = -hh;
      camera.updateProjectionMatrix();
    };
    resize(aspect);
    return { camera, resize, info, fog: false };
  }

  let room = findRoom(layout, roomName);
  if (roomName && !room) info.warning = `部屋「${roomName}」が見つかりません。最大の部屋を表示します。`;
  if (!room) room = largestLeaf(layout);
  info.room = room.path.join('/');
  const { position, target } = eyePose(layout, room);
  const camera = new THREE.PerspectiveCamera(60, aspect, 0.05, 1000);
  camera.position.copy(position);
  camera.lookAt(target);
  const resize = (a) => { camera.aspect = a; camera.updateProjectionMatrix(); };
  return { camera, resize, info, fog: true };
}
