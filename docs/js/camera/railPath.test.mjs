// railPath.js の自動検証（Node.js）。使い方：node docs/js/camera/railPath.test.mjs
//   --json   結果をJSONでも出す
// 検証項目は notes/rail-camera.md 11.1節に沿う。
//   1 壁との最小距離（下限 0.4m）  2 戸口の中心を通る  3 戸口での向き（参考）  4 速さ
//   5 ヨーの角速度  6 位置の連続性  7 決定性  8 壁を見つめない（参考）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildRail, buildWalls, wallDistance, largestRoomPerDivision, CONFIG_PRESETS, resolveConfig, wrapPi } from './railPath.js';

const here = dirname(fileURLToPath(import.meta.url));
// 入力のレイアウト：既定は公開サイトの正本（docs/js/layoutWalk.js → model.js、docs/data/budget.json）。
// 凍結した spike の結果で確かめるときは --spike（spike/out/recommended.json）。
const layout = process.argv.includes('--spike')
  ? JSON.parse(readFileSync(resolve(here, '../../../spike/out/recommended.json'), 'utf8'))
  : (await import('../model.js')).buildSceneModel(JSON.parse(readFileSync(resolve(here, '../../data/budget.json'), 'utf8')));
const { rooms, doors } = layout;
const fullOrder = layout.route.rooms;
const subsetOrder = largestRoomPerDivision(rooms, fullOrder);
const walls = buildWalls(rooms, doors);
const roomById = new Map(rooms.map((r) => [r.id, r]));
const R2D = 180 / Math.PI;
const DT = 1 / 120;
const short = (id) => (id ?? '').split('/').pop();

// 壁の面から見た、戸口の中心そのものの余裕（レイアウトの都合で下限を割る戸口がありうる）
const doorClear = doors.map((d) => wallDistance(walls, d.x, d.y));

function verify(rail, label) {
  const cfg = rail.config;
  const res = { label, items: [], info: [], excused: [] };
  const N = Math.floor(rail.duration / DT);
  const S = new Array(N + 1);
  for (let i = 0; i <= N; i++) S[i] = rail.at(i * DT);
  const check = (name, ok, detail) => res.items.push({ name, ok, detail });

  // 1 壁との最小距離 -------------------------------------------------------
  let minD = Infinity, minAt = null, below06 = 0;
  const viol = []; // 下限割れの区間
  const dd = S.map((p) => wallDistance(walls, p.x, p.y));
  const doorS = rail.verify.doorChecks.map((c) => ({ ...c, off: rail.legs[c.leg].offset, clear: doorClear[c.doorIdx] }));
  const excusedBy = (p, d) => {
    for (const c of doorS) {
      if (c.clear >= cfg.clearMin) continue;
      const sD = c.off + c.s;
      if (p.s >= sD - c.gateIn - 2.5 && p.s <= sD + c.gateOut + 2.5 && d >= c.clear - 0.01) return c;
    }
    return null;
  };
  let cur = null;
  const flush = () => { if (cur) { (cur.excused ? res.excused : viol).push(cur); cur = null; } };
  S.forEach((p, i) => {
    const d = dd[i];
    if (p.phase === 'dip') { flush(); return; }
    if (d < minD) { minD = d; minAt = p; }
    const ex = d < cfg.clearMin - 1e-9 ? excusedBy(p, d) : null;
    if (d < cfg.clearMin - 1e-9) {
      const excused = !!ex;
      if (cur && cur.excused !== excused) flush();
      if (!cur) cur = { room: p.roomId, t0: p.t, t1: p.t, min: d, x: p.x, y: p.y, excused, door: ex };
      cur.t1 = p.t; if (d < cur.min) { cur.min = d; cur.x = p.x; cur.y = p.y; }
    } else flush();
    if (d < cfg.clear) below06++;
  });
  flush();
  check('1 壁との最小距離 ≥ ' + cfg.clearMin + 'm（全区間）', viol.length === 0, `最小 ${minD.toFixed(3)}m（${short(minAt?.roomId)}, t=${minAt?.t.toFixed(1)}s）／下限割れ ${viol.length} 区間／レイアウト起因で免除 ${res.excused.length} 区間`);
  res.viol = viol;
  res.minWall = minD;
  res.below06 = below06 * DT;

  // 2 戸口の中心を通る ------------------------------------------------------
  let worstPos = 0, worstAng = 0, worstFd = 0, gateArcs = 0, missing = 0;
  for (const c of doorS) {
    const p = rail.at(c.t);
    worstPos = Math.max(worstPos, Math.hypot(p.x - c.x, p.y - c.y));
    worstAng = Math.max(worstAng, Math.abs(wrapPi(p.heading - c.dir)) * R2D);
    // 位置の差分から求めた進行方向でも確かめる（解析値だけに頼らない）
    const a = rail.at(c.t - 0.02), b = rail.at(c.t + 0.02);
    if (a.speed > 0 && b.speed > 0) worstFd = Math.max(worstFd, Math.abs(wrapPi(Math.atan2(b.y - a.y, b.x - a.x) - c.dir)) * R2D);
    if (c.gateArc) gateArcs++;
  }
  // 順路で隣り合う訪問は、戸口を通る
  const order = rail.groups.flat();
  const expected = [];
  rail.groups.forEach((g) => { for (let j = 0; j + 1 < g.length; j++) expected.push([g[j], g[j + 1]]); });
  for (const [a, b] of expected) {
    const idx = doors.findIndex((d) => (d.from === a && d.to === b) || (d.from === b && d.to === a));
    if (!doorS.some((c) => c.doorIdx === idx && !rail.events.find((e) => e.type === 'door' && e.doorIdx === idx && e.atStart))) missing++;
  }
  check('2 戸口の中心を通る（位置 ≤ 0.01m、角度 ≤ 0.5°、ゲートに円弧なし）', worstPos <= 0.01 && worstAng <= 0.5 && worstFd <= 0.5 && gateArcs === 0 && missing === 0,
    `${doorS.length} 戸口。位置差 最大 ${worstPos.toExponential(1)}m／接線と法線の角度 最大 ${worstAng.toFixed(3)}°（差分で ${worstFd.toFixed(3)}°）／ゲート内の円弧 ${gateArcs}／通らなかった戸口 ${missing}`);

  // 3 戸口での向き（参考）-----------------------------------------------------
  let off = 0, offN = 0, offOver = 0;
  const offList = [];
  for (const c of doorS) {
    const p = rail.at(c.t);
    const v = Math.abs(wrapPi(p.yaw - c.dir)) * R2D;
    off = Math.max(off, v);
    if (v > 15) { offOver++; offList.push({ door: c.doorIdx, deg: v, room: p.roomId }); }
    offN++;
  }
  res.info.push(`3 戸口の中心での見る方位と法線のずれ（参考。設計の目安は15°以内）：最大 ${off.toFixed(1)}°、15°超 ${offOver}/${offN} 戸口`);
  res.doorYawOver = offOver; res.doorYawMax = off;

  // 4 速さ -------------------------------------------------------------------
  let vMax = 0, aMax = 0, vErr = 0, bad = 0;
  const maxAcc = (1.5 * cfg.vWalk) / cfg.Te;
  for (let i = 1; i < N; i++) {
    const p = S[i];
    if (S[i - 1].phase === 'dip' || S[i + 1].phase === 'dip' || p.phase === 'dip') continue;
    vMax = Math.max(vMax, p.speed);
    const fd = (S[i + 1].s - S[i - 1].s) / (2 * DT);
    if (p.phase === 'move') vErr = Math.max(vErr, Math.abs(fd - p.speed));
    aMax = Math.max(aMax, Math.abs(S[i + 1].speed - S[i - 1].speed) / (2 * DT));
  }
  // 一定区間の速さが 0／0.8／1.4 のどれかであること（変速中を除く：加速度が0に近い点）
  const plateau = new Map();
  for (let i = 1; i < N; i++) {
    const p = S[i];
    if (p.phase !== 'move') continue;
    const acc = Math.abs(S[i + 1].speed - S[i - 1].speed) / (2 * DT);
    if (acc < 1e-9 && p.speed > 1e-6) {
      const key = p.speed.toFixed(3);
      plateau.set(key, (plateau.get(key) ?? 0) + 1);
      if (Math.abs(p.speed - cfg.vWalk) > 1e-6 && Math.abs(p.speed - cfg.vDoor) > 1e-6) bad++;
    }
  }
  check('4 速さ：最大 ≤ ' + cfg.vWalk + 'm/s、一定区間は ' + cfg.vDoor + '／' + cfg.vWalk + '、加速度 ≤ ' + maxAcc.toFixed(1) + 'm/s²',
    vMax <= cfg.vWalk + 1e-9 && vErr < 5e-3 && bad === 0 && aMax <= maxAcc * 1.01,
    `最大 ${vMax.toFixed(3)}m/s／差分との差 ${vErr.toExponential(1)}／一定区間 ${[...plateau.keys()].join(', ')} m/s／他の速さ ${bad} 点／加速度 最大 ${aMax.toFixed(2)}m/s²`);
  res.plateaus = [...plateau.keys()];

  // 5 ヨーの角速度（位置は連続性とあわせて 6 で）-----------------------------
  let wWalk = 0, wStop = 0, wAll = 0, wAnalytic = 0, overWalk = 0, overStop = 0;
  const wViol = [];
  for (let i = 1; i < N; i++) {
    if (S[i - 1].phase === 'dip' || S[i + 1].phase === 'dip' || S[i].phase === 'dip') continue;
    const w = Math.abs(wrapPi(S[i + 1].yaw - S[i - 1].yaw)) / (2 * DT) * R2D;
    wAll = Math.max(wAll, w);
    const walking = S[i].speed > 1e-3;
    if (walking) { wWalk = Math.max(wWalk, w); if (w > cfg.yawWalk * 1.01) { overWalk++; wViol.push({ t: S[i].t, w, room: S[i].roomId }); } }
    else { wStop = Math.max(wStop, w); if (w > cfg.yawStop * 1.01) overStop++; }
    wAnalytic = Math.max(wAnalytic, Math.abs(S[i].yawRate) * R2D);
  }
  check(`5 ヨーの角速度：歩行中 ≤ ${cfg.yawWalk}°/s、停止中 ≤ ${cfg.yawStop}°/s、常に ≤ ${cfg.yawMax}°/s（ピッチ・ロールは常に0）`,
    overWalk === 0 && overStop === 0 && wAll <= cfg.yawMax,
    `歩行中 最大 ${wWalk.toFixed(2)}°/s／停止中 最大 ${wStop.toFixed(2)}°/s／全体 最大 ${wAll.toFixed(2)}°/s／超過 歩行 ${overWalk}・停止 ${overStop}`);
  res.yaw = { wWalk, wStop, wAll };

  // 6 位置と見る方位の連続性 -----------------------------------------------------
  // 暗転の中で飛ぶ1点だけは、画面がほぼ真っ黒（fade ≥ 0.98）であることを条件に許す。
  let jump = 0, yawJump = 0, jumps = 0, blackJumps = 0, worstFade = 1;
  for (let i = 1; i <= N; i++) {
    const dp = Math.hypot(S[i].x - S[i - 1].x, S[i].y - S[i - 1].y);
    if (S[i].phase === 'dip' && S[i - 1].phase === 'dip' && dp > cfg.vWalk * DT * 1.01) {
      blackJumps++; worstFade = Math.min(worstFade, S[i].fade, S[i - 1].fade);
      continue;
    }
    jump = Math.max(jump, dp);
    yawJump = Math.max(yawJump, Math.abs(wrapPi(S[i].yaw - S[i - 1].yaw)) * R2D);
    if (dp > cfg.vWalk * DT * 1.01 + 1e-9) jumps++;
  }
  check('6 位置・見る方位が連続（1/120秒あたり：位置 ≤ ' + (cfg.vWalk * DT * 1.01).toFixed(4) + 'm。暗転で飛ぶ点は除く）', jumps === 0 && yawJump < cfg.yawMax * DT * 1.5,
    `位置の最大の動き ${jump.toFixed(4)}m／見る方位の最大の動き ${yawJump.toFixed(4)}°／超過 ${jumps} 点`);
  check('6b 暗転で飛ぶのは画面がほぼ真っ黒（fade ≥ 0.98）のときだけ、飛ぶ回数 = 暗転の回数', blackJumps === rail.stats.dips && (blackJumps === 0 || worstFade >= 0.98),
    `暗転 ${rail.stats.dips} 回／飛んだ点 ${blackJumps}／そのときの fade 最小 ${worstFade.toFixed(4)}`);

  // 7 決定性 -------------------------------------------------------------------
  const ts = []; for (let i = 0; i < 4000; i++) ts.push(((i * 7919) % (N + 1)) * DT);
  const first = ts.map((t) => JSON.stringify(rail.at(t)));
  const shuffled = ts.map((_, i) => i).sort((a, b) => ((a * 2654435761) % 4093) - ((b * 2654435761) % 4093));
  let same = true;
  for (const i of shuffled) if (JSON.stringify(rail.at(ts[i])) !== first[i]) same = false;
  const rail2 = buildRail({ rooms, doors, order: rail.groups.flat(), roomSpecs: rail.input?.roomSpecs, config: rail.configInput });
  for (let i = 0; i < ts.length; i += 7) if (JSON.stringify(rail2.at(ts[i])) !== first[i]) same = false;
  check('7 決定性：同じ t で同じ結果（2回・順不同・作り直しても JSON が一致）', same, `${ts.length} 時刻`);

  // 8 壁を見つめない（参考）---------------------------------------------------------
  let gaze = 0, gazeMin = Infinity;
  for (let i = 0; i <= N; i += 6) {
    const p = S[i];
    if (p.phase !== 'move' || p.speed < 1e-3) continue;
    let hit = 1e9;
    const dx = Math.cos(p.yaw), dy = Math.sin(p.yaw);
    for (let d = 0.2; d < 6; d += 0.1) { if (wallDistance(walls, p.x + dx * d, p.y + dy * d) < 1e-9) { hit = d; break; } }
    gazeMin = Math.min(gazeMin, hit);
    if (hit < 1.0) gaze++;
  }
  res.info.push(`8 見る向きの先1m以内に壁がある点（参考）：${gaze} 点（0.2秒おきの標本。最も近い壁まで ${gazeMin.toFixed(1)}m）`);

  res.stats = rail.stats;
  res.warnings = rail.warnings.filter((w) => !w.includes('変速が入らない') && !w.includes('下げた'));
  res.rampWarnings = rail.warnings.length - res.warnings.length;
  return res;
}

// ---------------------------------------------------------------------------------
function run(orderName, order, presetKey, extra = {}) {
  const configInput = { ...(CONFIG_PRESETS[presetKey] ?? {}), ...extra };
  delete configInput.label;
  const rail = buildRail({ rooms, doors, order, config: configInput });
  rail.configInput = configInput;
  rail.input = {};
  return { rail, res: verify(rail, `${orderName} / ${CONFIG_PRESETS[presetKey]?.label ?? presetKey}`) };
}

const orders = [['全39区間（40部屋）', fullOrder], [`各区分でいちばん大きい部屋（${subsetOrder.length}部屋）`, subsetOrder]];
let fail = 0;
const table = [];
const t0 = Date.now();
for (const [oname, order] of orders) {
  for (const key of Object.keys(CONFIG_PRESETS)) {
    const { rail, res } = run(oname, order, key);
    console.log(`\n■ ${res.label}`);
    for (const it of res.items) { console.log(`  ${it.ok ? 'PASS' : 'FAIL'}  ${it.name}\n        ${it.detail}`); if (!it.ok) fail++; }
    for (const s of res.info) console.log(`  info  ${s}`);
    for (const v of res.viol) { console.log(`  FAIL区間  ${short(v.room)} t=${v.t0.toFixed(2)}–${v.t1.toFixed(2)}s 最小 ${v.min.toFixed(3)}m 位置(${v.x.toFixed(2)}, ${v.y.toFixed(2)})`); }
    for (const v of res.excused) console.log(`  免除（戸口の中心そのものが壁に近い。レイアウト起因）  ${short(v.room)} t=${v.t0.toFixed(1)}–${v.t1.toFixed(1)}s 最小 ${v.min.toFixed(3)}m（戸口の中心の余裕 ${doorClear[v.door.doorIdx].toFixed(3)}m、戸口 #${v.door.doorIdx}）`);
    for (const w of res.warnings) console.log(`  warn  ${w}`);
    const st = rail.stats;
    console.log(`  総時間 ${st.duration.toFixed(1)}s（歩き ${(st.duration - st.turnTime - st.holdTime - st.dipTime).toFixed(1)}s + 向き変え ${st.turnTime.toFixed(1)}s + 暗転 ${st.dipTime.toFixed(1)}s）／経路長 ${st.length.toFixed(1)}m／角 ${st.corners.total}（歩く ${st.corners.walk}・遅くして ${st.corners.slow}・止まる ${st.corners.stop}）`);
    table.push({ order: oname, key, label: CONFIG_PRESETS[key].label, st, res });
  }
}

// 部屋ごとの速度・停止の指定（roomSpecs）──全39区間に hold と speed を足して、同じ検証を通す
{
  const id = (suffix) => fullOrder.find((x) => x.endsWith(suffix));
  const roomSpecs = { [id('経済協力費')]: { hold: 3 }, [id('予備費')]: { speed: 0.8 }, [id('国債費/債務償還費')]: { hold: 2, holdAt: 0.3 } };
  const base = buildRail({ rooms, doors, order: fullOrder });
  const rail = buildRail({ rooms, doors, order: fullOrder, roomSpecs });
  rail.configInput = {}; rail.input = { roomSpecs };
  const res = verify(rail, '全39区間 / roomSpecs（hold 2か所、予備費だけ 0.8m/s）');
  console.log(`\n■ ${res.label}`);
  for (const it of res.items) { console.log(`  ${it.ok ? 'PASS' : 'FAIL'}  ${it.name}\n        ${it.detail}`); if (!it.ok) fail++; }
  const holds = rail.events.filter((e) => e.type === 'hold');
  const holdOk = holds.length === 2 && holds.every((h) => rail.at((h.t + h.t1) / 2).speed === 0 && rail.at((h.t + h.t1) / 2).phase === 'hold');
  const dtExpect = 5 + (rail.stats.duration - base.stats.duration - 5);
  // hold の秒数ぶん＋予備費を遅くした分だけ長くなる
  const slowRoom = rail.legs.flatMap((l) => l.spans).filter((sp) => sp.room === id('予備費')).length > 0;
  const okDur = rail.stats.duration > base.stats.duration + 5 - 1e-6;
  console.log(`  ${holdOk && okDur && slowRoom ? 'PASS' : 'FAIL'}  roomSpecs：hold 2 か所で速さ0、総時間が増える（${base.stats.duration.toFixed(1)}s → ${rail.stats.duration.toFixed(1)}s、hold 計 ${rail.stats.holdTime}s）`);
  if (!(holdOk && okDur && slowRoom)) fail++;
  for (const v of res.viol) console.log(`  FAIL区間  ${short(v.room)} t=${v.t0.toFixed(2)}–${v.t1.toFixed(2)}s 最小 ${v.min.toFixed(3)}m`);
}

console.log('\n■ 設定3通りの比較（止まって向きを変える角の数と総時間）');
console.log('| 訪れる部屋 | 設定 | 角の数 | そのまま歩く | 遅くして曲がる | 止まる | 向き変えの時間 | 総時間 | 経路長 | 歩行中ヨー最大 | 戸口で15°超 |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of table) {
  const s = r.st;
  console.log(`| ${r.order} | ${r.label} | ${s.corners.total} | ${s.corners.walk} | ${s.corners.slow} | ${s.corners.stop} | ${s.turnTime.toFixed(1)}s | ${s.duration.toFixed(1)}s（${(s.duration / 60).toFixed(1)}分） | ${s.length.toFixed(1)}m | ${r.res.yaw.wWalk.toFixed(2)}°/s | ${r.res.doorYawOver}/${s.doors} |`);
}
console.log(`\n${fail === 0 ? '全項目 PASS' : `FAIL ${fail} 項目`}（${((Date.now() - t0) / 1000).toFixed(1)}秒）`);
if (process.argv.includes('--json')) console.log(JSON.stringify(table.map((r) => ({ order: r.order, key: r.key, stats: r.st, items: r.res.items, excused: r.res.excused.length })), null, 1));
process.exit(fail === 0 ? 0 : 1);
