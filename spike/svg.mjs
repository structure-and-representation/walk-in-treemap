// 床の区画・壁・戸口・順路を描いた2D図（SVG）。
import { rw, rh, shortSide } from './layout.mjs';

const HUES = [210, 25, 140, 280, 50, 0, 180, 320, 95, 240, 15, 165, 300];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f = (v) => +v.toFixed(2);

/**
 * @param {object} p { width, height, norm, rects(Map), route, title, lines[] }
 */
export function renderSVG({ width, height, norm, rects, route, title, lines = [] }) {
  const S = 7, M = 16, HEAD = 26 + 16 * lines.length;
  const W = width * S + 2 * M, H = height * S + 2 * M + HEAD;
  const X = (x) => f(M + x * S), Y = (y) => f(HEAD + M + y * S);
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f(W)}" height="${f(H)}" viewBox="0 0 ${f(W)} ${f(H)}" font-family="'Hiragino Sans','Noto Sans JP','Yu Gothic',sans-serif">`);
  out.push(`<defs><marker id="arr" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#1d2a3a"/></marker>
<pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#d9d6cf"/><line x1="0" y1="0" x2="0" y2="4" stroke="#9a958a" stroke-width="1.4"/></pattern></defs>`);
  out.push(`<rect width="100%" height="100%" fill="#faf9f6"/>`);
  out.push(`<text x="${M}" y="20" font-size="14" font-weight="700" fill="#1d2a3a">${esc(title)}</text>`);
  lines.forEach((l, i) => out.push(`<text x="${M}" y="${38 + i * 16}" font-size="11" fill="#444">${esc(l)}</text>`));
  const rect = (r, attrs) => `<rect x="${X(r.x0)}" y="${Y(r.y0)}" width="${f(rw(r) * S)}" height="${f(rh(r) * S)}" ${attrs}/>`;

  const routeSet = new Set(route.rooms);
  const tops = norm.nodes;
  const colorOf = new Map();
  norm.seq.forEach((p, i) => colorOf.set(p.id, HUES[i % HUES.length]));
  tops.filter((p) => p.alcove).forEach((p) => colorOf.set(p.id, 0));

  // 床
  for (const p of tops) {
    const h = colorOf.get(p.id);
    const leaves = p.children ? p.children : [p];
    for (const l of leaves) {
      const r = rects.get(l.id); if (!r) continue;
      const alc = l.kind === 'alcove' || p.kind === 'alcove';
      const fill = alc ? 'url(#hatch)' : routeSet.has(l.id) || routeSet.has(p.id) ? `hsl(${h} 45% ${l.kind === 'cell' ? 86 : 88}%)` : `hsl(${h} 25% 90%)`;
      out.push(rect(r, `fill="${fill}" stroke="${l.kind === 'cell' ? `hsl(${h} 30% 75%)` : 'none'}" stroke-width="0.5"`));
    }
  }
  // 低い壁（2階層目の部屋）
  for (const p of tops) for (const k of p.children ?? []) {
    if (k.kind === 'cell') continue;
    const r = rects.get(k.id); if (!r) continue;
    out.push(rect(r, `fill="none" stroke="#6b6b6b" stroke-width="${k.kind === 'alcove' ? 0.4 : 0.9}"`));
  }
  // くぼみの輪郭
  for (const p of [...norm.seq, ...norm.seq.flatMap((q) => q.routeKids)]) if (p.notch) out.push(rect(p.notch, `fill="none" stroke="#333" stroke-width="1.2" stroke-dasharray="3 2"`));
  // 高い壁（1階層目）
  for (const p of tops) { const r = rects.get(p.id); if (r) out.push(rect(r, `fill="none" stroke="#1d2a3a" stroke-width="2.2"`)); }
  out.push(rect({ x0: 0, y0: 0, x1: width, y1: height }, `fill="none" stroke="#1d2a3a" stroke-width="3"`));

  // 戸口
  for (const d of route.doors) {
    if (d.x == null) continue;
    const half = Math.max(d.width, 0.6) / 2;
    const [x1, y1, x2, y2] = d.orient === 'v' ? [d.x, d.y - half, d.x, d.y + half] : [d.x - half, d.y, d.x + half, d.y];
    const col = !d.ok ? '#d62828' : d.level === 1 ? '#1b8a3c' : '#2a9d8f';
    out.push(`<line x1="${X(x1)}" y1="${Y(y1)}" x2="${X(x2)}" y2="${Y(y2)}" stroke="#faf9f6" stroke-width="${d.level === 1 ? 5 : 3.5}"/>`);
    out.push(`<line x1="${X(x1)}" y1="${Y(y1)}" x2="${X(x2)}" y2="${Y(y2)}" stroke="${col}" stroke-width="${d.level === 1 ? 3.2 : 2.2}" stroke-linecap="butt"/>`);
  }
  // 順路
  const wp = route.waypoints;
  let path = `M${X(wp[0].x)},${Y(wp[0].y)}`;
  const broken = [];
  for (let i = 1; i < wp.length; i++) {
    const a = wp[i - 1], b = wp[i];
    if ((b.type === 'room') && (a.type === 'room' || a.type === 'start')) { broken.push([a, b]); path += `M${X(b.x)},${Y(b.y)}`; continue; }
    path += `L${X(b.x)},${Y(b.y)}`;
  }
  out.push(`<path d="${path}" fill="none" stroke="#1d2a3a" stroke-width="1.4" stroke-opacity="0.85" stroke-linejoin="round"/>`);
  for (const [a, b] of broken) out.push(`<line x1="${X(a.x)}" y1="${Y(a.y)}" x2="${X(b.x)}" y2="${Y(b.y)}" stroke="#d62828" stroke-width="1.6" stroke-dasharray="4 3"/>`);
  for (let i = 1; i < wp.length; i++) if (wp[i].type === 'door-after') out.push(`<line x1="${X(wp[i - 1].x)}" y1="${Y(wp[i - 1].y)}" x2="${X(wp[i].x)}" y2="${Y(wp[i].y)}" stroke="none" marker-end="url(#arr)"/>`);
  out.push(`<circle cx="${X(wp[0].x)}" cy="${Y(wp[0].y)}" r="5" fill="#1d2a3a"/><text x="${X(wp[0].x) + 7}" y="${Y(wp[0].y) + 4}" font-size="11" font-weight="700" fill="#1d2a3a">START</text>`);
  const e = wp.at(-1);
  out.push(`<circle cx="${X(e.x)}" cy="${Y(e.y)}" r="6" fill="none" stroke="#1d2a3a" stroke-width="2"/><text x="${X(e.x) + 9}" y="${Y(e.y) + 4}" font-size="11" font-weight="700" fill="#1d2a3a">上昇→俯瞰</text>`);

  // ラベル
  const label = (r, text, sub, size, weight = 400) => {
    const w = rw(r) * S, h = rh(r) * S;
    let fs = size;
    while (fs > 6 && (text.length * fs > w - 4 || fs * (sub ? 2.2 : 1.2) > h - 2)) fs -= 1;
    if (fs <= 6) return;
    const cx = X((r.x0 + r.x1) / 2), cy = Y((r.y0 + r.y1) / 2);
    out.push(`<text x="${cx}" y="${f(cy - (sub ? fs * 0.2 : -fs * 0.35))}" font-size="${fs}" font-weight="${weight}" text-anchor="middle" fill="#1d2a3a">${esc(text)}</text>`);
    if (sub) out.push(`<text x="${cx}" y="${f(cy + fs * 0.95)}" font-size="${f(fs * 0.85)}" text-anchor="middle" fill="#555">${esc(sub)}</text>`);
  };
  const cho = (v) => `${(v / 10000).toFixed(v >= 100000 ? 1 : 2)}兆円`;
  for (const p of tops) {
    if (p.kind === 'hall') {
      for (const k of p.routeKids) label(rects.get(k.id), k.name, cho(k.value), 10);
    } else if (p.kind === 'room') label(rects.get(p.id), p.name, cho(p.value), 11, 700);
  }
  // 区画名（ホール）は左上に
  for (const p of tops.filter((q) => q.kind === 'hall')) {
    const r = rects.get(p.id);
    const text = `${p.name} ${cho(p.value)}`;
    const fs = Math.max(6, Math.min(12, (rw(r) * S - 8) / text.length));
    out.push(`<text x="${X(r.x0) + 4}" y="${Y(r.y0) + fs + 2}" font-size="${f(fs)}" font-weight="700" fill="#1d2a3a" paint-order="stroke" stroke="#faf9f6" stroke-width="3">${esc(text)}</text>`);
  }
  out.push('</svg>');
  return out.join('\n');
}
