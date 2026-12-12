// 動きを減らす設定（prefers-reduced-motion: reduce）のときの順路：連続した移動を、代表の静止画を溶暗でつなぐ形に置き換える。
// shotlist.md 4.3・rail-camera.md 7章。尺と字幕の時刻は変えない（同じフィルムの時刻表のまま）。
// three にも DOM にも依存しない純関数。同じ t → 同じ姿勢。
//
//   歩く（walk）・向きを変える（turn）の段 → 段をおよそ stillSeconds ごとの「静止画の枠」に分け、
//     各枠は「その枠の終わりの姿勢」を止めて見せる（最後の枠 = 段の終わり = 次の止まる画と同じ）。
//     枠の始まりの 2·dip 秒で、前の画 → 黒 → 新しい画（前の画と同じなら溶暗しない）。
//   止まる（hold）・フェードイン・暗転（dip）の段 → もともと動かないので、そのまま。

export const REDUCED_DEFAULTS = Object.freeze({ stillSeconds: 5, dip: 0.3 });

const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const samePose = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-3 && Math.abs(Math.atan2(Math.sin(a.yaw - b.yaw), Math.cos(a.yaw - b.yaw))) < 1e-3;

/**
 * @param film  rail.js の buildFilm の結果（at(t)、phases、walkEnd）
 * @returns { at(t) → 姿勢（film.at と同じ形。fade に溶暗を入れる）, slots }
 */
export function reducedFilm(film, opts = {}) {
  const P = { ...REDUCED_DEFAULTS, ...opts };
  const slots = []; // { t0, t1, pose（見せる姿勢）, prev（直前に見えていた姿勢）}
  for (const ph of film.phases) {
    if (ph.type !== 'walk' && ph.type !== 'turn') continue;
    const dur = ph.t1 - ph.t0;
    if (!(dur > 0)) continue;
    const n = Math.max(1, Math.round(dur / P.stillSeconds));
    let prev = film.at(ph.t0);
    for (let k = 0; k < n; k++) {
      const a = ph.t0 + (dur * k) / n, b = ph.t0 + (dur * (k + 1)) / n;
      // 枠の終わりの姿勢（最後の枠は段の終わりの直前。次の段の始まりと同じ画）
      const pose = film.at(k === n - 1 ? ph.t1 - 1e-6 : b);
      slots.push({ t0: a, t1: b, pose, prev });
      prev = pose;
    }
  }
  const starts = slots.map((s) => s.t0);
  const find = (t) => {
    let lo = 0, hi = slots.length - 1;
    if (hi < 0 || t < starts[0]) return null;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= t) lo = m; else hi = m - 1; }
    return t < slots[lo].t1 ? slots[lo] : null;
  };
  function at(t) {
    const base = film.at(t);
    if (t >= film.walkEnd) return base;
    const s = find(t);
    if (!s) return base; // 止まっている段（hold・フェードイン・暗転）はそのまま
    const d = Math.min(P.dip, (s.t1 - s.t0) / 2);
    const tl = t - s.t0;
    if (samePose(s.prev, s.pose) || tl >= 2 * d) return { ...base, ...pick(s.pose), speed: 0, fade: 0, phase: 'still' };
    if (tl < d) return { ...base, ...pick(s.prev), speed: 0, fade: smooth(tl / d), phase: 'still-dip' };
    return { ...base, ...pick(s.pose), speed: 0, fade: 1 - smooth((tl - d) / d), phase: 'still-dip' };
  }
  return { at, slots };
}

function pick(p) { return { x: p.x, y: p.y, yaw: p.yaw, roomId: p.roomId }; }
