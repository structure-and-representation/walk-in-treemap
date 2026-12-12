// 人影の置き方：大きい部屋ほど人数を増やす（目安は 1兆円につき1人。規則は config.js の PEOPLE）。
// 歩く経路（レールの折れ線）と全部屋の順路の折れ線から離し、壁・くぼみ・戸口の前を避け、
// 規則的すぎないように「最小間隔つきの乱数」（ブルーノイズ）で置く。乱数は部屋IDから作る種で決まる（決定的）。
// three にも DOM にも依存しない。戻り値は SceneModel.people と同じ形 [{ roomId, x, y, routeDistance }]。
import { PEOPLE, WALL_THICKNESS } from './config.js';

// 文字列 → 32bit の種（FNV-1a）と、種つきの乱数（mulberry32）
function seedOf(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 部屋の人数（規則は PEOPLE.perOku・min・max）。value は億円。 */
export function peopleCount(value, rule = PEOPLE) {
  return Math.max(rule.min, Math.min(rule.max, Math.round(value / rule.perOku)));
}

const segDist = (p, u, v) => {
  const dx = v.x - u.x, dy = v.y - u.y, L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / L2)) : 0;
  return Math.hypot(p.x - u.x - t * dx, p.y - u.y - t * dy);
};

/**
 * @param model  SceneModel（rooms, doors, route）
 * @param opts   { paths: [[{x,y}...]...]（避ける折れ線。レールの区間ごと）, avoid: [{x,y}]（カメラが止まる点。rule.stopClear 以内に置かない）,
 *                 views: [{x,y,yaw}]（歩く間のカメラの姿勢の標本。その正面の扇 ±viewHalfDeg・viewClear m 以内に置かない）, rule: PEOPLE の上書き }
 */
export function placeCrowd(model, opts = {}) {
  const rule = { ...PEOPLE, ...(opts.rule ?? {}) };
  // 避ける線分：歩く経路（レール）＋全部屋の順路（種明かしで線を描くときも人影が線に重ならないように）
  const lines = [];
  for (const pl of opts.paths ?? []) for (let i = 1; i < pl.length; i++) lines.push([pl[i - 1], pl[i]]);
  const wp = model.route.waypoints;
  for (let i = 1; i < wp.length; i++) lines.push([wp[i - 1], wp[i]]);
  const out = [];
  for (const r of model.rooms) {
    if (r.kind !== 'room' || r.routeIndex < 0) continue;
    const want = peopleCount(r.value, rule);
    const m = rule.wallMargin + WALL_THICKNESS / 2;
    const X0 = r.x0 + m, X1 = r.x1 - m, Y0 = r.y0 + m, Y1 = r.y1 - m;
    if (X1 <= X0 || Y1 <= Y0) continue;
    const near = lines.filter(([u, v]) => Math.max(u.x, v.x) > r.x0 - 5 && Math.min(u.x, v.x) < r.x1 + 5 && Math.max(u.y, v.y) > r.y0 - 5 && Math.min(u.y, v.y) < r.y1 + 5);
    const doors = model.doors.filter((d) => d.from === r.id || d.to === r.id);
    const routeD = (p) => near.reduce((s, [u, v]) => Math.min(s, segDist(p, u, v)), Infinity);
    const stops = (opts.avoid ?? []).filter((q) => q.x > r.x0 - rule.stopClear && q.x < r.x1 + rule.stopClear && q.y > r.y0 - rule.stopClear && q.y < r.y1 + rule.stopClear);
    const views = (opts.views ?? []).filter((q) => q.x > r.x0 - rule.viewClear && q.x < r.x1 + rule.viewClear && q.y > r.y0 - rule.viewClear && q.y < r.y1 + rule.viewClear);
    const cosHalf = Math.cos((rule.viewHalfDeg * Math.PI) / 180);
    const inView = (p, clear) => views.some((q) => {
      const dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy);
      return d < clear && (dx * Math.cos(q.yaw) + dy * Math.sin(q.yaw)) > d * cosHalf;
    });
    const free = (p, clear = rule.stopClear, vclear = rule.viewClear) => {
      if (stops.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < clear)) return false;
      if (inView(p, vclear)) return false;
      const n = r.notch;
      if (n && p.x > n.x0 - 0.6 && p.x < n.x1 + 0.6 && p.y > n.y0 - 0.6 && p.y < n.y1 + 0.6) return false;
      return !doors.some((d) => Math.hypot(p.x - d.x, p.y - d.y) < rule.doorClear);
    };
    const rand = rng(seedOf(r.id));
    const placed = [];
    // 最小間隔：部屋の広さを人数で割った目安から始め、置けなければ少しずつ縮める
    let spacing = Math.min(rule.maxSpacing, Math.max(rule.minSpacing, 0.75 * Math.sqrt(((X1 - X0) * (Y1 - Y0)) / want)));
    for (let round = 0; round < 8 && placed.length < want; round++) {
      for (let k = 0; k < rule.tries && placed.length < want; k++) {
        const p = { x: X0 + rand() * (X1 - X0), y: Y0 + rand() * (Y1 - Y0) };
        if (!free(p)) continue;
        if (placed.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < spacing)) continue;
        const d = routeD(p);
        if (d < rule.minRouteDistance) continue;
        placed.push({ ...p, d });
      }
      spacing = Math.max(rule.minSpacing * 0.6, spacing * 0.8);
    }
    if (!placed.length) {
      // 小さい部屋：経路からいちばん離れた格子点に1人（壁・くぼみ・戸口の前を避ける）
      let best = null;
      const step = Math.max(0.25, Math.min(X1 - X0, Y1 - Y0) / 16);
      for (let x = X0; x <= X1 + 1e-9; x += step) for (let y = Y0; y <= Y1 + 1e-9; y += step) {
        const p = { x, y };
        if (!free(p, rule.stopClear * 0.6, rule.viewClear * 0.6)) continue; // 止まる点が中にある小さい部屋でも、物差しの1人は残す
        const d = routeD(p);
        if (!best || d > best.d) best = { ...p, d };
      }
      if (best && best.d >= rule.fallbackRouteDistance) placed.push(best);
    }
    for (const p of placed) out.push({ roomId: r.id, x: p.x, y: p.y, routeDistance: p.d });
  }
  return out;
}
