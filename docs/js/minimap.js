// 位置の図：全体の立方体の輪郭と、いまいる部屋の箱、現在地の点だけを描いた小さな図（2D canvas）。
// ほかの部屋の区切りは描かない（全体像は「外へ出る」まで見せない）。
// 図は、見ている人の少し後ろ・上から全体を見下ろした形で、見ている向きに合わせて回る：
// 画面の奥 = いま見ている水平の向き。点から奥へ伸びる扇形が視線。点から立方体の底へ下ろした線で高さを示す。

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 図の投影（純関数）。p はワールド座標、yaw はカメラの水平の向き。返り値は canvas の左上からの CSS px */
export function projectMini(p, yaw0, P) {
  const yaw = yaw0 + P.side; // 少し斜め後ろから見る（真後ろからだと立方体が平たい四角に見える）
  const rel = [p[0] - P.center[0], p[1] - P.center[1], p[2] - P.center[2]];
  const f = [-Math.sin(yaw), 0, -Math.cos(yaw)];
  const r = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const sx = rel[0] * r[0] + rel[2] * r[2];
  const sy = rel[1] * Math.cos(P.elev) + (rel[0] * f[0] + rel[2] * f[2]) * Math.sin(P.elev);
  return { x: P.cx + sx * P.scale, y: P.cy - sy * P.scale };
}

export function createMinimap(canvas, L) {
  const E = L.edge;
  const P = { center: [0, E / 2, 0], elev: (32 * Math.PI) / 180, side: (22 * Math.PI) / 180, scale: 1, cx: 0, cy: 0, w: 0, h: 0, dpr: 1 };
  const ctx = canvas.getContext('2d');

  function layout() {
    const w = canvas.clientWidth || 120, h = canvas.clientHeight || 120;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    // 水平の広がりは回しても対角線（E√2）以内、縦は E·cos + E√2·sin 以内
    const ext = E * Math.cos(P.elev) + E * Math.SQRT2 * Math.sin(P.elev);
    Object.assign(P, { w, h, dpr, scale: Math.min((w * 0.9) / (E * Math.SQRT2), (h * 0.86) / ext), cx: w / 2, cy: h / 2 });
  }

  const corners = [];
  for (const x of [-1, 1]) for (const y of [0, 1]) for (const z of [-1, 1]) corners.push([x, y, z]);

  /** 箱の12本の辺と、見えている面。前の面に接する辺は実線、両側が裏の面の辺は点線 */
  function boxEdges(min, max, yaw0) {
    const yaw = yaw0 + P.side;
    const f = [-Math.sin(yaw), 0, -Math.cos(yaw)];
    const v = [f[0] * Math.cos(P.elev), -Math.sin(P.elev), f[2] * Math.cos(P.elev)]; // 視線の向き
    const front = (axis, s) => v[axis] * s < 0; // 外向きの法線 s·e_axis が手前を向くか
    const pt = (c) => [c[0] ? max[0] : min[0], c[1] ? max[1] : min[1], c[2] ? max[2] : min[2]];
    const edges = [];
    for (let a = 0; a < 3; a++) {
      const [b, c] = [0, 1, 2].filter((k) => k !== a);
      for (const sb of [0, 1]) for (const sc of [0, 1]) {
        const c0 = [0, 0, 0], c1 = [0, 0, 0];
        c0[b] = c1[b] = sb; c0[c] = c1[c] = sc; c1[a] = 1;
        const visible = front(b, sb ? 1 : -1) || front(c, sc ? 1 : -1);
        edges.push({ p0: pt(c0), p1: pt(c1), visible });
      }
    }
    const faces = [];
    for (let a = 0; a < 3; a++) for (const s of [0, 1]) {
      if (!front(a, s ? 1 : -1)) continue;
      const [b, c] = [0, 1, 2].filter((k) => k !== a);
      const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => { const q = [0, 0, 0]; q[a] = s; q[b] = i; q[c] = j; return pt(q); });
      faces.push(quad);
    }
    return { edges, faces };
  }

  let last = null;
  /** @param st { pos, yaw, room, color } */
  function draw(st) {
    layout();
    last = st;
    const { dpr } = P;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, P.w, P.h);
    const pr = (p) => projectMini(p, st.yaw, P);
    const line = (a, b) => { const A = pr(a), B = pr(b); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); };
    const poly = (pts) => { ctx.beginPath(); pts.map(pr).forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath(); };
    const W = { min: [-E / 2, 0, -E / 2], max: [E / 2, E, E / 2] };
    const whole = boxEdges(W.min, W.max, st.yaw);
    // 底の面（地面）をうっすら
    poly([[W.min[0], 0, W.min[2]], [W.max[0], 0, W.min[2]], [W.max[0], 0, W.max[2]], [W.min[0], 0, W.max[2]]]);
    ctx.fillStyle = 'rgba(200, 210, 225, 0.08)';
    ctx.fill();
    // 裏の辺（点線）
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(200, 210, 225, 0.4)'; ctx.setLineDash([2, 3]);
    for (const e of whole.edges) if (!e.visible) line(e.p0, e.p1);
    ctx.setLineDash([]);
    // いまいる部屋の箱（見えている面を区分の色で）
    if (st.room) {
      const b = boxEdges(st.room.box.min, st.room.box.max, st.yaw);
      ctx.fillStyle = hexA(st.color || '#888888', 0.45);
      for (const q of b.faces) { poly(q); ctx.fill(); }
      ctx.strokeStyle = 'rgba(235, 240, 246, 0.85)'; ctx.lineWidth = 1;
      for (const e of b.edges) if (e.visible) line(e.p0, e.p1);
    }
    // 高さ：点から底（y = 0）へ下ろした線と、底の位置の印
    const base = [st.pos[0], 0, st.pos[2]];
    ctx.strokeStyle = 'rgba(235, 240, 246, 0.55)'; ctx.setLineDash([2, 2]); line(st.pos, base); ctx.setLineDash([]);
    const B = pr(base);
    ctx.beginPath(); ctx.ellipse(B.x, B.y, 3.2, 3.2 * Math.sin(P.elev), 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(235, 240, 246, 0.45)'; ctx.fill();
    // 表の辺（実線）
    ctx.strokeStyle = 'rgba(235, 240, 246, 0.9)'; ctx.lineWidth = 1.4;
    for (const e of whole.edges) if (e.visible) line(e.p0, e.p1);
    // 視線の扇形（画面の奥へ）と現在地の点
    const D = pr(st.pos);
    const fwd = [-Math.sin(st.yaw), 0, -Math.cos(st.yaw)];
    const reach = E * 0.16;
    const side = [Math.cos(st.yaw), 0, -Math.sin(st.yaw)];
    const tip1 = pr(st.pos.map((v, i) => v + fwd[i] * reach + side[i] * reach * 0.55));
    const tip2 = pr(st.pos.map((v, i) => v + fwd[i] * reach - side[i] * reach * 0.55));
    ctx.beginPath(); ctx.moveTo(D.x, D.y); ctx.lineTo(tip1.x, tip1.y); ctx.lineTo(tip2.x, tip2.y); ctx.closePath();
    ctx.fillStyle = 'rgba(255, 61, 31, 0.22)'; ctx.fill();
    ctx.beginPath(); ctx.arc(D.x, D.y, 5.2, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.beginPath(); ctx.arc(D.x, D.y, 3.6, 0, Math.PI * 2); ctx.fillStyle = '#ff3d1f'; ctx.fill();
    return D;
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  return { draw, params: () => ({ ...P }), project: (p, yaw) => projectMini(p, yaw, P), last: () => last, clamp };
}
