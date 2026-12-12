// 【測定用】TextGeometry（typeface.json）のサイズと三角形数を測る。
import { readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Font } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';

const path = process.argv[2];
const buf = readFileSync(path);
console.log(`typeface.json: ${statSync(path).size.toLocaleString()} bytes, gzip ${gzipSync(buf).length.toLocaleString()} bytes`);
const font = new Font(JSON.parse(buf.toString('utf8')));
for (const str of ['社会保障関係費', '39兆559億円', '地方交付税交付金等', '社会保障関係費以外の一般歳出（内訳は未確認）']) {
  for (const seg of [2, 4, 8]) {
    const t0 = performance.now();
    const g = new TextGeometry(str, { font, size: 1, depth: 0.05, curveSegments: seg, bevelEnabled: false });
    const ms = performance.now() - t0;
    const tris = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    console.log(`${str}  curveSegments=${seg}: ${Math.round(tris).toLocaleString()} 三角形, ${g.attributes.position.count.toLocaleString()} 頂点, ${ms.toFixed(0)} ms`);
  }
}
