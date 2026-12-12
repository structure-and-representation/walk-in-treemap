// walk-in-treemap: タイムライン（docs/data/timeline.json）→ 順路の「フィルム」（時刻 t の純関数）→ FrameState。
// three にも DOM にも依存しない（Node で検証できる）。経路の計算は railPath.js（buildRail）に任せ、ここでは
//   1) 訪れる部屋を「止まる点」で区切った区間（セグメント）ごとに buildRail を呼び、
//   2) 区間の前後に、タイムラインの動作（止まる・見回す・向き直る）、冒頭のフェードイン、暗転をはさんで並べ、
//   3) 字幕を、出来事（入室・停止・印など）の時刻＋相対秒で置き直す。
// 区間の秒数は buildRail の計算が正（timeline.json の estimate は見積もり）。
// 向きの約束は notes/architecture.md 2章、notes/rail-camera.md 5・6章、8.3節。
import { buildRail } from './railPath.js';

const D2R = Math.PI / 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (u) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** レール（目線）の既定値。fov は縦の画角（度）。 */
export const RAIL_DEFAULTS = Object.freeze({
  eye: 1.6, //            目の高さ（m）
  fov: 55, //             縦の画角（16:9 で横 85.6°）。rail-camera.md 6.2節
  portraitHFov: 50, //    縦長の画面では、横の画角がこれ以上になるまで縦を広げる
  maxFov: 75, //          縦の画角の上限
  near: 0.1, far: 1000, // rail-camera.md 6.3節
  turnRate: 12, //        見回し・向き直りの角速度（度/s）
  turnTe: 0.75, //        回し始め・終わりの補間（秒）
  turnIgnore: 3, //       これ未満の向き直しは入れない（度）。notes/tools/lib.mjs と同じ
});

/** 縦の画角（度）。横長はそのまま、縦長は横の画角が portraitHFov 以上になるまで広げ、maxFov で止める（rail-camera.md 6.2節）。 */
export function fitFov(aspect, P = RAIL_DEFAULTS) {
  if (!(aspect > 0) || aspect >= 1) return P.fov;
  const need = (2 * Math.atan(Math.tan((P.portraitHFov * D2R) / 2) / aspect)) / D2R;
  return Math.min(P.maxFov, Math.max(P.fov, need));
}

/** 姿勢（2D）→ 部分的な FrameState。 */
export function poseToState(pose, viewport, P = RAIL_DEFAULTS) {
  const aspect = viewport.width / viewport.height;
  return {
    t: pose.t, view: 'eye', roomId: pose.roomId, fade: pose.fade,
    camera: { kind: 'perspective', position: [pose.x, P.eye, pose.y], yaw: pose.yaw, pitch: pose.pitch ?? 0, fov: fitFov(aspect, P), near: P.near, far: P.far },
  };
}

// 止まって向きを変える：静止→加速（smoothstep）→一定→減速→静止（railPath.js の buildTurnProfile と同じ式）
function turnProfile(delta, P) {
  const a = Math.abs(delta), rate = P.turnRate * D2R, Te = P.turnTe;
  const dur = a >= rate * Te ? a / rate + Te : 2 * Te;
  const peak = a >= rate * Te ? rate : a / Te;
  const tc = dur - 2 * Te; // 一定の区間
  const angleAt = (tau) => {
    tau = clamp(tau, 0, dur);
    const ramp = (d, v0, v1) => { const u = d / Te; return v0 * d + (v1 - v0) * Te * (u * u * u - (u * u * u * u) / 2); };
    const up = (peak * Te) / 2;
    let s;
    if (tau <= Te) s = ramp(tau, 0, peak);
    else if (tau <= Te + tc) s = up + peak * (tau - Te);
    else s = up + peak * tc + ramp(tau - Te - tc, peak, 0);
    return Math.sign(delta) * s;
  };
  return { duration: dur, angleAt };
}

/**
 * タイムラインから順路のフィルムを組み立てる。
 * @param model     SceneModel（rooms, doors, bounds）
 * @param timeline  docs/data/timeline.json の中身
 * @param opts      { rail: railPath の config 上書き, P: RAIL_DEFAULTS の上書き }
 * @returns Film { walkEnd, revealDuration, duration, at(t) → Pose, events, at: 出来事の時刻表, cues, segments, warnings, polyline }
 */
export function buildFilm(model, timeline, opts = {}) {
  const P = { ...RAIL_DEFAULTS, ...(opts.P ?? {}) };
  const tp = timeline.params ?? {};
  // 角の扱い（先読み窓と歩行中のヨー上限）はタイムラインの計画と同じ値にする（route-plan.md 1.2節）
  const railCfg = {
    ...(tp.corner ? { Lb: tp.corner.lookBehind, Lf: tp.corner.lookAhead, yawWalk: tp.corner.yawWalkDegPerSec } : {}),
    ...(tp.turnDegPerSec ? { turnRate: tp.turnDegPerSec } : {}),
    ...(tp.turnEaseSeconds ? { turnTe: tp.turnEaseSeconds } : {}),
    ...(tp.dip ? { dip: tp.dip.out } : {}),
    ...(opts.rail ?? {}),
  };
  if (tp.turnDegPerSec) P.turnRate = tp.turnDegPerSec;
  if (tp.turnEaseSeconds) P.turnTe = tp.turnEaseSeconds;
  const dipOut = tp.dip?.out ?? 0.3, dipIn = tp.dip?.in ?? 0.3;
  const fadeIn = tp.fadeIn ?? 0;
  const warnings = [];
  const roomById = new Map(model.rooms.map((r) => [r.id, r]));
  const doorBetween = (a, b) => model.doors.find((d) => d.from === a && d.to === b);

  // ---- 1. 暗転で区切った塊（run）→ 止まる点で区切った区間（segment）
  const runs = [];
  for (const v of timeline.visits) {
    if (!runs.length || v.transitionIn === 'dip') runs.push([]);
    runs.at(-1).push(v);
  }
  const plan = runs.map((run) => {
    const segs = [];
    let cur = { order: [], specs: {}, pre: run[0].pre ?? [] };
    const spec = (id) => (cur.specs[id] ??= {});
    run.forEach((v, k) => {
      if (v.role === 'peek') {
        // 戸口越し：手前の部屋から、その部屋への戸口の中心まで歩いて止まる
        const prev = cur.order.at(-1);
        const d = doorBetween(prev, v.room);
        if (!d) { warnings.push(`戸口越しの戸口がない: ${prev} → ${v.room}`); return; }
        const stand = v.standPoint ?? { x: d.x, y: d.y };
        const s = spec(prev);
        // 入口の向きと戸口の向きが直交するなら、2本の軸の交点を経由する（戸口へ垂直に近づく）
        const pd = doorBetween(run[k - 2]?.room, prev) ?? model.doors.find((x) => x.to === prev);
        if (pd && Math.abs(pd.nx * d.nx + pd.ny * d.ny) < 0.5) {
          s.via = [pd.nx !== 0 ? { x: d.x, y: pd.y } : { x: pd.x, y: d.y }];
        } else {
          const a = 1.5;
          s.via = [{ x: d.x - d.nx * a, y: d.y - d.ny * a }];
        }
        s.end = stand;
        cur.end = { kind: 'peek', visit: v, room: prev };
        return;
      }
      cur.order.push(v.room);
      if (k === 0 && v.startPoint) spec(v.room).start = v.startPoint;
      if (v.stopAt) {
        spec(v.room).end = v.stopAt;
        cur.end = { kind: 'stop', visit: v, room: v.room };
        segs.push(cur);
        cur = { order: [v.room], specs: { [v.room]: { start: v.stopAt } }, pre: [] };
        return;
      }
      if (v.endAt) {
        spec(v.room).end = v.endAt;
        cur.end = { kind: v.role === 'end' ? 'end' : 'halt', visit: v, room: v.room };
      }
    });
    if (cur.order.length) segs.push(cur);
    return segs;
  });

  // ---- 2. 区間ごとに経路を作る
  for (const segs of plan) for (const sg of segs) {
    sg.rail = buildRail({ rooms: model.rooms, doors: model.doors, order: sg.order, roomSpecs: sg.specs, config: { ...railCfg, connect: 'dip' } });
    if (sg.rail.stats.groups > 1) warnings.push(`区間 ${sg.order.join(' → ')} が戸口でつながっていない`);
    for (const w of sg.rail.warnings) warnings.push(`[${sg.order[0].split('/').pop()}…] ${w}`);
  }

  // ---- 3. 段（phase）を並べる
  const phases = [];
  const events = [];
  const at = { start: 0 };
  let t = 0;
  const ev = (key, time) => { if (at[key] == null) at[key] = time; };
  const push = (ph) => { ph.t0 = t; ph.t1 = t + ph.dur; phases.push(ph); t = ph.t1; return ph; };
  const railPose = (rail, tl) => { const p = rail.at(tl); return { x: p.x, y: p.y, yaw: p.yaw, roomId: p.roomId, speed: p.speed, phase: p.phase, fade: p.fade, s: p.s }; };
  const still = (pose, extra = {}) => ({ ...pose, speed: 0, ...extra });

  // 止まった位置での動作（hold・turn・mark）。yaw は動作の始まりの向きからの相対
  const doActions = (actions, base, room, roomId) => {
    let yaw = base.yaw;
    for (const a of actions ?? []) {
      if (a.mark) { ev(`mark:${a.mark}`, t); events.push({ type: 'mark', name: a.mark, t, room }); }
      if (a.type === 'hold' || a.type === 'mark') {
        if (a.seconds > 0) { const y = yaw; push({ type: 'hold', dur: a.seconds, eval: () => still(base, { yaw: y, roomId, phase: 'hold' }) }); }
      } else if (a.type === 'turn') {
        const d = (a.yawDeg ?? a.yaw ?? 0) * D2R;
        if ((a.pitchDeg ?? 0) !== 0) warnings.push(`${room}: ピッチの見回しは未対応（${a.pitchDeg}°は無視）`);
        const prof = turnProfile(d, P), y0 = yaw;
        push({ type: 'turn', dur: prof.duration, eval: (tl) => still(base, { yaw: y0 + prof.angleAt(tl), roomId, phase: 'turn' }) });
        yaw = y0 + d;
      }
    }
    return yaw;
  };
  const turnTo = (base, yaw0, yaw1, roomId, label) => {
    const d = wrapPi(yaw1 - yaw0);
    if (Math.abs(d) < P.turnIgnore * D2R) return yaw0;
    const prof = turnProfile(d, P);
    events.push({ type: 'turn', label, t, deg: d / D2R, room: roomId });
    push({ type: 'turn', dur: prof.duration, eval: (tl) => still(base, { yaw: yaw0 + prof.angleAt(tl), roomId, phase: 'turn' }) });
    return yaw0 + d;
  };

  let dipN = 0;
  let lastPose = null;
  plan.forEach((segs, ri) => {
    const first = segs[0];
    const startPose = railPose(first.rail, 0);
    if (ri === 0 && fadeIn > 0) {
      push({ type: 'fade', dur: fadeIn, eval: (tl) => still(startPose, { phase: 'fade', fade: 1 - smooth(tl / fadeIn) }) });
    } else if (ri > 0) {
      const from = lastPose, to = startPose;
      ev(`dip:${++dipN}`, t);
      events.push({ type: 'dip', n: dipN, t });
      push({ type: 'dip', dur: dipOut + dipIn, eval: (tl) => (tl < dipOut ? still(from, { phase: 'dip', fade: smooth(tl / dipOut) }) : still(to, { phase: 'dip', fade: 1 - smooth((tl - dipOut) / dipIn) })) });
    }
    const runRoom = first.order[0];
    ev(`run:${runRoom}`, t); ev(`enter:${runRoom}`, t);
    events.push({ type: 'run', room: runRoom, t });
    // 歩き出す前の動作
    doActions(first.pre, startPose, runRoom, runRoom);

    segs.forEach((sg, si) => {
      const rail = sg.rail, t0 = t;
      sg.t0 = t0;
      for (const e of rail.events) if (e.type === 'door' && !e.atStart) { ev(`enter:${e.to}`, t0 + e.t); events.push({ type: 'door', to: e.to, doorIdx: e.doorIdx, t: t0 + e.t }); }
      push({ type: 'walk', dur: rail.duration, rail, eval: (tl) => railPose(rail, tl) });
      sg.t1 = t;
      let end = railPose(rail, rail.duration);
      let yaw = end.yaw;
      const e = sg.end;
      if (e?.kind === 'stop') {
        ev(`stop:${e.room}`, t); events.push({ type: 'stop', room: e.room, t });
        yaw = doActions(e.visit.actions, { ...end, yaw }, e.room, e.room);
        // 次の区間の歩き出しの向きへ向き直る
        const next = segs[si + 1];
        if (next) yaw = turnTo(end, yaw, railPose(next.rail, 0).yaw, e.room, 'back');
      } else if (e?.kind === 'peek') {
        ev(`peek:${e.visit.room}`, t); ev(`enter:${e.visit.room}`, t); events.push({ type: 'peek', room: e.visit.room, t });
        yaw = doActions(e.visit.actions, { ...end, yaw }, e.visit.room, e.visit.room);
        end = { ...end, roomId: e.visit.room };
      } else if (e?.kind === 'halt' || e?.kind === 'end') {
        ev(`halt:${e.room}`, t); events.push({ type: e.kind, room: e.room, t });
        yaw = doActions(e.visit.actions, { ...end, yaw }, e.room, e.room);
        if (e.visit.faceTarget) yaw = turnTo(end, yaw, Math.atan2(e.visit.faceTarget.y - end.y, e.visit.faceTarget.x - end.x), e.room, 'face');
      }
      lastPose = { ...end, yaw };
    });
  });
  const walkEnd = t;
  const endPose = { ...lastPose, yaw: wrapPi(lastPose.yaw) };

  // ---- 種明かしの時間（中身は reveal.js が差し込む。当面は終点で止まったまま）
  const revealPhases = timeline.reveal?.phases ?? [];
  const revealDuration = revealPhases.length ? revealPhases.reduce((s, p) => s + p.seconds, 0) : Math.max(0, (timeline.duration ?? 0) - (timeline.walkEnd ?? 0));
  ev('reveal', walkEnd);
  { let u = walkEnd; revealPhases.forEach((p, i) => { ev(`reveal:${i}`, u); u += p.seconds; }); }
  const duration = walkEnd + revealDuration;
  ev('end', duration);

  // ---- 字幕：出来事の時刻＋相対秒。長さは計画のまま
  const cues = [];
  for (const s of timeline.subtitles ?? []) {
    const len = s.end - s.start;
    let start = s.start;
    const k = s.anchor?.event;
    if (k && at[k] != null) start = at[k] + (s.anchor.offset ?? 0);
    else if (k) warnings.push(`字幕 ${s.id}: 出来事「${k}」の時刻がない。計画の秒数（${s.start}）のまま`);
    cues.push({ id: s.id, start: +start.toFixed(3), end: +(start + len).toFixed(3), text: s.text, planned: { start: s.start, end: s.end }, anchor: s.anchor });
  }

  // ---- at(t)
  const T0 = phases.map((p) => p.t0);
  function poseAt(tt) {
    const tq = clamp(Number(tt) || 0, 0, duration);
    if (tq >= walkEnd) return { t: tq, ...endPose, pitch: 0, speed: 0, fade: 0, phase: 'reveal-hold' };
    let lo = 0, hi = phases.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T0[mid] <= tq) lo = mid; else hi = mid - 1; }
    const ph = phases[lo];
    const p = ph.eval(clamp(tq - ph.t0, 0, ph.dur));
    return { t: tq, x: p.x, y: p.y, yaw: wrapPi(p.yaw), pitch: 0, roomId: p.roomId, speed: p.speed ?? 0, fade: p.fade ?? 0, phase: p.phase === 'move' ? 'walk' : (p.phase ?? ph.type) };
  }

  // 歩いた経路の折れ線（人影を経路から離す・種明かしの順路の線）。暗転で途切れるので区間ごと
  const polylines = [];
  for (const segs of plan) for (const sg of segs) {
    const pts = [];
    const r = sg.rail;
    for (let tl = 0; tl <= r.duration + 1e-9; tl += 0.1) { const p = r.at(tl); if (!pts.length || Math.hypot(p.x - pts.at(-1).x, p.y - pts.at(-1).y) > 0.05) pts.push({ x: p.x, y: p.y }); }
    const pe = r.at(r.duration); pts.push({ x: pe.x, y: pe.y });
    polylines.push(pts);
  }

  // 区間の表（報告用）：計画の見積もりとの比べ
  const segments = plan.flatMap((segs, ri) => segs.map((sg) => ({ run: ri, rooms: sg.order, end: sg.end?.kind ?? null, t0: sg.t0, t1: sg.t1, walk: sg.rail.duration, length: sg.rail.stats.length, corners: sg.rail.stats.corners, turnTime: sg.rail.stats.turnTime })));

  return {
    duration, walkEnd, revealDuration, endPose, at: poseAt, times: at, events, cues, phases: phases.map(({ type, t0, t1 }) => ({ type, t0, t1 })),
    segments, polylines, warnings, params: { rail: railCfg, P },
    rails: plan.flatMap((segs) => segs.map((sg) => sg.rail)), // 区間ごとの buildRail の結果（検証用）
    roomOf: (id) => roomById.get(id),
  };
}

/**
 * Director（notes/architecture.md 5章）を作る。t < walkEnd は順路、t ≥ walkEnd は種明かし。
 * reveal：{ at(u, ctx, endPose) → 部分的な FrameState } を差し込む口（reveal.js の担当）。
 * 差し込まれていないあいだは、終点で止まったまま（同じ画）。
 */
export function filmDirector(film, reveal = null, P = RAIL_DEFAULTS) {
  return {
    id: reveal ? 'film+reveal' : 'film',
    duration: film.duration,
    walkEnd: film.walkEnd,
    at(t, ctx) {
      const tq = clamp(Number(t) || 0, 0, film.duration);
      if (tq >= film.walkEnd && reveal) return { t: tq, view: 'reveal', roomId: film.endPose.roomId, ...reveal.at(tq - film.walkEnd, ctx, film.endPose) };
      return poseToState(film.at(tq), ctx.viewport, P);
    },
  };
}
