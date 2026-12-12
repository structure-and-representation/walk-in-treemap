// 種明かしの最後の画の一致判定（数値と画素）。docs/dev/reveal.html の check()・pixelCheck() を本編用に移したもの。
// 本編の __wit.revealCheck()・__wit.revealPixelCheck() から使う（テスト用。描画には関わらない）。
import * as THREE from 'three';
import { renderPieces } from './walls.js';
import { worldToScreen } from './camera/fit.js';

/**
 * @param o { model, renderer, ov（treemap2d）, getCamera() → 今のカメラ, getFit() → fitTransform の結果, render() }
 */
export function createRevealChecks({ model, renderer, ov, getCamera, getFit, render }) {
  const v = new THREE.Vector3();
  const toScreen = (x, h, z) => { v.set(x, h, z).project(getCamera()); return [((v.x + 1) / 2) * innerWidth, ((1 - v.y) / 2) * innerHeight]; };
  /** 数値の一致判定（reveal.md 8.1 の A1・A2・A5）。今の u で調べる */
  function check() {
    const f = getFit();
    let floor = 0, top = 0, svg = 0;
    const host = ov.svg.getBoundingClientRect();
    for (const r of model.rooms) {
      const h = model.wallHeights[r.depth] ?? 6;
      for (const [x, y] of [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]]) {
        const [ex, ey] = worldToScreen(x, y, f);
        const [fx, fy] = toScreen(x, 0, y), [wx, wy] = toScreen(x, h, y);
        floor = Math.max(floor, Math.hypot(fx - ex, fy - ey)); top = Math.max(top, Math.hypot(wx - ex, wy - ey));
      }
      const el = ov.rectOf(r.id);
      if (el) {
        const b = el.getBoundingClientRect();
        const [ax, ay] = worldToScreen(r.x0, r.y0, f), [bx, by] = worldToScreen(r.x1, r.y1, f);
        svg = Math.max(svg, Math.abs(b.left - host.left - ax), Math.abs(b.top - host.top - ay), Math.abs(b.right - host.left - bx), Math.abs(b.bottom - host.top - by));
      }
    }
    const cam = getCamera();
    return { kind: cam.isOrthographicCamera ? 'orthographic' : 'perspective', rooms: model.rooms.length, floorErrPx: floor, wallTopErrPx: top, svgErrPx: svg };
  }
  /** 画素の判定（reveal.md 8.2 の B1）。キャンバスの各区切り線（壁）の中点で、線に直交する向きに画素を走査し、
   *  壁の上面の明るい帯の中心を求めて、worldToScreen の位置と比べる（デバイス px）。外周の壁は空と接するので除く。 */
  function pixelCheck({ half = 7, minLen = 4 } = {}) {
    render();
    const gl = renderer.getContext();
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, dpr = W / innerWidth;
    const buf = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const lum = (px, py) => { const i = ((H - 1 - py) * W + px) * 4; return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2]; };
    const f = getFit(), out = [];
    const pieces = renderPieces(model);
    const parallel = (p, c) => pieces.some((o) => o !== p && o.axis === p.axis && Math.abs(o.fixed - p.fixed) * f.s * dpr < half + 2 && o.fixed !== p.fixed && c >= o.a && c <= o.b);
    for (const p of pieces) {
      if (p.b - p.a < minLen) continue;
      if (p.fixed < 1e-6 || Math.abs(p.fixed - model.bounds.width) < 1e-6 || Math.abs(p.fixed - model.bounds.height) < 1e-6) continue;
      const c = (p.a + p.b) / 2;
      if (parallel(p, c)) continue;
      const [sx, sy] = p.axis === 'x' ? worldToScreen(c, p.fixed, f) : worldToScreen(p.fixed, c, f);
      const ex = (p.axis === 'x' ? sy : sx) * dpr;        // 期待する帯の中心（デバイス px、画素の中心は +0.5）
      const along = Math.round((p.axis === 'x' ? sx : sy) * dpr);
      const k0 = Math.round(ex) - half, k1 = Math.round(ex) + half;
      const samp = []; for (let k = k0; k <= k1; k++) samp.push(p.axis === 'x' ? lum(along, k) : lum(k, along));
      // 帯のモデル：左の床 L0 | 幅 bw の壁の上面 Lw | 右の床 L1。各画素の値 = 面積の割合で混ぜた明るさ（アンチエイリアス）。
      // 中心 c を 0.01px 刻みで動かし、(L0, Lw, L1) は c ごとに最小二乗で解いて、二乗誤差が最小の c を帯の中心とする。
      // 床の色が左右で違っても偏らない（両端の直線を基準にする方法は、明るい側へ偏る）。
      const bw = model.wallThickness * f.s * dpr;
      const ov1 = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
      let best = null;
      for (let c = ex - half + 2; c <= ex + half - 2; c += 0.01) {
        const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], B = [0, 0, 0], rows = [];
        samp.forEach((L, i) => {
          const x0 = k0 + i, x1 = x0 + 1;
          const r = [ov1(x0, x1, -1e9, c - bw / 2), ov1(x0, x1, c - bw / 2, c + bw / 2), ov1(x0, x1, c + bw / 2, 1e9)];
          rows.push([r, L]);
          for (let a = 0; a < 3; a++) { B[a] += r[a] * L; for (let b2 = 0; b2 < 3; b2++) A[a][b2] += r[a] * r[b2]; }
        });
        const det3 = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
        const D = det3(A); if (Math.abs(D) < 1e-9) continue;
        const sol = [0, 1, 2].map((j) => det3(A.map((row, a) => row.map((val, b2) => (b2 === j ? B[a] : val)))) / D);
        const sse = rows.reduce((s, [r, L]) => s + (r[0] * sol[0] + r[1] * sol[1] + r[2] * sol[2] - L) ** 2, 0);
        if (!best || sse < best.sse) best = { c, sse, sol };
      }
      const contrast = best ? best.sol[1] - Math.max(best.sol[0], best.sol[2]) : 0;
      if (!best || contrast < 8) { out.push({ id: p.ids[0], level: p.level, skipped: 'no-band', contrast }); continue; }
      out.push({ id: p.ids[0], level: p.level, axis: p.axis, along, k0, k1, expected: ex, found: best.c, err: best.c - ex, contrast: Math.round(contrast), rms: Math.sqrt(best.sse / samp.length) });
    }
    const ok = out.filter((o) => o.err != null);
    const errs = ok.map((o) => Math.abs(o.err)).sort((a, b) => a - b);
    return { dpr, measured: ok.length, skipped: out.length - ok.length, maxErr: errs.at(-1) ?? null, medianErr: errs[errs.length >> 1] ?? null,
      probes: ok.map(({ id, axis, along, k0, k1, expected, found }) => ({ id, axis, along, k0, k1, expected, found })),
      worst: ok.slice().sort((a, b) => Math.abs(b.err) - Math.abs(a.err)).slice(0, 5) };
  }

  return { check, pixelCheck };
}
