#!/usr/bin/env node
// walk-in-treemap：順路の2案の時間配分を計算し、検査し、成果物を書き出す。
//
//   node notes/tools/route-plan.mjs          計算・検査・書き出し（docs/flat/data/timeline.json、
//                                           notes/route-plan.md と notes/script.md の自動欄）
//   node notes/tools/route-plan.mjs --check  書き出さずに検査だけ（書き出し済みのファイルも検査する）
//
// 検査（どれかが通らなければ終了コード 1）：
//   1. 推奨案の合計が 3分30秒〜4分15秒（種明かし・終わりの画面を含む）
//   2. 両案とも、訪れる部屋IDが recommended.json に実在し、連続する部屋が戸口でつながっている
//      （つながらない所は暗転と明記されている）
//   3. 字幕と終わりの画面に出る金額が、すべて data/budget.json の値（決められた書式）と一致する
//      （plans.mjs の定義に加え、書き出した timeline.json と script.md の本文も読み直して照合する）
//   4. 字幕：1本 全角30字程度まで（半角は0.5字で数え、32字を上限とする）、表示3秒以上、重ならない、
//      暗転にかからない
//   5. 字幕の中の、金額以外の数（3分の1、100メートル、100平方メートル）を、データと座標で確かめる

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import {
  ROOT, P, loadLayout, loadBudget, budgetValue, budgetSource, fmtAmount, evaluatePlan, mmss, deg,
} from './lib.mjs';
import { PLANS, RECOMMENDED } from './plans.mjs';

const CHECK_ONLY = process.argv.includes('--check');
const LIMITS = { min: 210, max: 255 };
const TIMELINE = resolve(ROOT, 'docs/flat/data/timeline.json');
const ROUTE_MD = resolve(ROOT, 'notes/route-plan.md');
const SCRIPT_MD = resolve(ROOT, 'notes/script.md');

const layout = loadLayout();
const budget = loadBudget();
const roomsById = Object.fromEntries(layout.rooms.map((r) => [r.id, r]));
const failures = [];
const fail = (msg) => { failures.push(msg); };

const short = (id) => id.split('/').at(-1);
const cat = (id) => id.split('/')[0];
const ROLE = { pass: '通り抜け', stop: '立ち止まる', peek: '戸口越し', end: '終点（種明かし）' };
const f1 = (x) => x.toFixed(1);

// ------------------------------------------------------------ 評価
const results = {};
for (const plan of Object.values(PLANS)) {
  const res = evaluatePlan(plan, layout);
  if (res.issues.length) { res.issues.forEach((m) => fail(`案${plan.id}: ${m}`)); continue; }
  results[plan.id] = res;
}

// ------------------------------------------------------------ 検査2：部屋IDと戸口
const connectivity = {};
for (const plan of Object.values(PLANS)) {
  const lines = [];
  plan.visits.forEach((v, k) => {
    const ok = !!roomsById[v.room];
    if (!ok) fail(`案${plan.id}: 部屋IDが recommended.json にない: ${v.room}`);
    if (k === 0) { lines.push({ from: '（出発点）', to: v.room, how: 'start', ok }); return; }
    const prev = plan.visits[k - 1];
    if (v.dipBefore) { lines.push({ from: prev.room, to: v.room, how: 'dip', ok }); return; }
    const di = layout.doors.findIndex((d) => d.from === prev.room && d.to === v.room);
    if (di < 0) fail(`案${plan.id}: 戸口でつながっていない: ${prev.room} → ${v.room}`);
    lines.push({ from: prev.room, to: v.room, how: di < 0 ? 'NG' : `door#${di}`, door: layout.doors[di], ok: ok && di >= 0 });
  });
  connectivity[plan.id] = lines;
}

// ------------------------------------------------------------ 字幕の時刻と検査
function charCount(s) { let n = 0; for (const ch of s) n += /[\x20-\x7e]/.test(ch) ? 0.5 : 1; return n; }
const AMOUNT_RE = /\d{1,3}(?:,\d{3})*億円|\d+\.\d兆円/g;

function checkAmounts(text, refs, where) {
  const found = text.match(AMOUNT_RE) || [];
  const errs = [];
  if (found.length !== refs.length) errs.push(`${where}: 金額の数（${found.length}）と出典の数（${refs.length}）が合わない「${text}」`);
  found.forEach((a, i) => {
    const ref = refs[i];
    const v = ref != null ? budgetValue(budget, ref) : undefined;
    if (v == null) { errs.push(`${where}: 出典ノードが budget.json にない: ${ref}`); return; }
    if (fmtAmount(v) !== a) errs.push(`${where}: 「${a}」が budget.json の ${ref}（${v}億円 → ${fmtAmount(v)}）と一致しない`);
  });
  // 書式の崩れ（兆円の小数なし、億円のカンマなし等）を拾う
  const loose = text.match(/[\d,.]+\s*(?:兆|億)円/g) || [];
  for (const l of loose) if (!found.includes(l)) errs.push(`${where}: 書式が決まりと違う金額「${l}」`);
  return errs;
}

function rayToWall(room, x, y, th) {
  const dx = Math.cos(th), dy = Math.sin(th);
  const ts = [];
  if (dx > 1e-9) ts.push((room.x1 - x) / dx); if (dx < -1e-9) ts.push((room.x0 - x) / dx);
  if (dy > 1e-9) ts.push((room.y1 - y) / dy); if (dy < -1e-9) ts.push((room.y0 - y) / dy);
  return Math.min(...ts.filter((t) => t > 0)) - P.HT;
}

function checkDerived(sub, res) {
  const d = sub.derived;
  if (!d) return null;
  if (d.kind === 'scale') {
    const r = roomsById['予備費'];
    const ok = Math.abs(r.area - 100) < 0.5 && budgetValue(budget, '予備費') === 10000;
    return { ok, note: `予備費 ${budgetValue(budget, '予備費')}億円（1.0兆円）の床が ${f1(r.area)}㎡。縮尺 1兆円＝100㎡（decisions.md）` };
  }
  if (d.kind === 'share') {
    const share = budgetValue(budget, d.of) / budget.total;
    return { ok: share >= d.min && share <= d.max, note: `${d.of} ${budgetValue(budget, d.of)}億円 ÷ 総額 ${budget.total}億円 = ${(share * 100).toFixed(1)}%` };
  }
  if (d.kind === 'distance-to-far-wall') {
    const e = res.events.find((x) => (x.type === 'halt' || x.type === 'arrive-end') && x.room === d.room);
    const dist = rayToWall(roomsById[d.room], e.x, e.y, e.heading);
    return { ok: dist >= d.min && dist <= d.max, note: `止まった位置（${f1(e.x)}, ${f1(e.y)}）から進む向きの壁の内面まで ${f1(dist)}m（recommended.json の座標）` };
  }
  return { ok: false, note: `未知の検査 ${d.kind}` };
}

function placeSubs(plan, res) {
  const out = [];
  const dips = res.events.filter((e) => e.type === 'dip');
  const all = [...(plan.subtitles || []), ...(plan.endCard ? [{ ...plan.endCard, card: true }] : [])];
  for (const s of all) {
    const base = res.at[s.at];
    if (base == null) { fail(`字幕 ${s.id}: 出来事「${s.at}」が見つからない`); continue; }
    const start = +(base + s.off).toFixed(1), end = +(base + s.off + s.dur).toFixed(1);
    const item = { ...s, start, end, chars: charCount(s.text) };
    item.amountErrors = checkAmounts(s.text, s.refs, `字幕 ${s.id}`);
    item.amountErrors.forEach(fail);
    item.derivedCheck = checkDerived(s, res);
    if (item.derivedCheck && !item.derivedCheck.ok) fail(`字幕 ${s.id}: 数の確認が通らない（${item.derivedCheck.note}）`);
    if (!s.card) {
      if (end - start < 3) fail(`字幕 ${s.id}: 表示が3秒未満（${f1(end - start)}秒）`);
      if (item.chars > 32) fail(`字幕 ${s.id}: 長すぎる（${item.chars}字）`);
    }
    for (const d of dips) if (start < d.t + 0.6 && end > d.t) fail(`字幕 ${s.id}: 暗転（${mmss(d.t)}）にかかる`);
    if (end > res.total + 1e-6) fail(`字幕 ${s.id}: 終わりを越える`);
    out.push(item);
  }
  out.sort((a, b) => a.start - b.start);
  for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end + 0.2) fail(`字幕 ${out[i - 1].id} と ${out[i].id} が重なる（間 0.2秒未満）`);
  return out;
}

// ------------------------------------------------------------ 集計
// 入る・のぞく区画。予備費に入れば、そこに彫り込まれた恩給関係費のくぼみも見る
function catsSeen(plan) {
  const c = new Set(plan.visits.map((v) => cat(v.room)));
  for (const r of layout.rooms) if (r.kind === 'alcove' && r.depth === 1 && plan.visits.some((v) => v.room === r.host)) c.add(r.id);
  return c;
}
function dwellByCategory(res, plan) {
  const m = {};
  const peekRooms = new Set(plan.visits.filter((v) => v.role === 'peek').map((v) => v.room));
  for (const r of res.rows) {
    if (!r.room || !['move', 'hold', 'turn'].includes(r.kind)) continue;
    const c = cat(r.room);
    m[c] ??= { walk: 0, look: 0, peek: 0, dist: 0 };
    if (peekRooms.has(r.room)) m[c].peek += r.seconds;
    else if (r.kind === 'move') { m[c].walk += r.seconds; m[c].dist += r.dist; }
    else m[c].look += r.seconds;
  }
  return m;
}
function spearman(xs, ys) {
  const rank = (a) => { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]); const r = Array(a.length); idx.forEach(([, i], k) => { r[i] = k + 1; }); return r; };
  const rx = rank(xs), ry = rank(ys), n = xs.length;
  const d2 = rx.reduce((s, r, i) => s + (r - ry[i]) ** 2, 0);
  return 1 - (6 * d2) / (n * (n * n - 1));
}

function sensitivity(plan) {
  const save = { ...P };
  const variants = [
    ['既定：窓 1m＋8m、歩行中 10°/s（rail-camera 論点1 の (a)）', {}],
    ['窓 1m＋5m、歩行中 15°/s（同 (b)）', { Lf: 5, yawWalk: 15 * Math.PI / 180 }],
    ['窓 1m＋3m、歩行中 10°/s（同 (c)、shotlist の条件のまま）', { Lf: 3 }],
    ['歩く速さを 1.2m/s に落とした場合', { vWalk: 1.2 }],
  ];
  const out = [];
  for (const [label, o] of variants) {
    Object.assign(P, save, o);
    const r = evaluatePlan(plan, layout);
    out.push({ label, total: r.total, stops: r.cornerStats.stop, slow: r.cornerStats.slow });
  }
  Object.assign(P, save);
  return out;
}

// ------------------------------------------------------------ 表（Markdown）
function tableRoomsOrder(plan) {
  const lines = ['| # | 部屋（layout-recommended.png の表記） | 区画 | 金額 | 役割 | つなぎ |', '|---|---|---|---|---|---|'];
  plan.visits.forEach((v, k) => {
    const c = connectivity[plan.id][k];
    const how = c.how === 'start' ? '出発' : c.how === 'dip' ? '**暗転**' : `戸口（${c.door.level === 1 ? '高い壁' : '低い壁'}）`;
    const val = budgetValue(budget, v.room);
    lines.push(`| ${k + 1} | ${short(v.room)} | ${v.room.includes('/') ? cat(v.room) : '—'} | ${val != null ? fmtAmount(val) : '—'} | ${ROLE[v.role]} | ${how} |`);
  });
  return lines.join('\n');
}

function tableTime(plan, res) {
  const lines = ['| 時刻 | 区間 | 部屋 | 距離 m | 秒 | 平均の速さ m/s（ひと続きの歩きごと） |', '|---|---|---|---|---|---|'];
  for (const r of res.rows) {
    if (r.seconds < 0.05) continue;
    const what = r.kind === 'move' ? '歩く' : r.kind === 'hold' ? '止まる' : r.kind === 'turn' ? (r.label || '向きを変える') : r.label;
    lines.push(`| ${mmss(r.t0)} | ${what} | ${r.room ? short(r.room) : '—'} | ${r.dist != null ? f1(r.dist) : ''} | ${f1(r.seconds)} | ${r.kind === 'move' && r.seconds > 0 ? (r.dist / r.seconds).toFixed(2) : ''} |`);
  }
  const walkDist = res.rows.filter((r) => r.kind === 'move').reduce((a, r) => a + r.dist, 0);
  const walkSec = res.rows.filter((r) => r.kind === 'move').reduce((a, r) => a + r.seconds, 0);
  const standSec = res.rows.filter((r) => r.kind === 'hold' || r.kind === 'turn').reduce((a, r) => a + r.seconds, 0);
  const dipSec = res.rows.filter((r) => r.kind === 'dip' || r.kind === 'fade').reduce((a, r) => a + r.seconds, 0);
  const revSec = res.total - res.walkEnd;
  lines.push(`| **計** | 歩く ${f1(walkDist)}m・${f1(walkSec)}秒／止まる・見回す ${f1(standSec)}秒／暗転・フェード ${f1(dipSec)}秒／種明かし・終わりの画面 ${f1(revSec)}秒 | | ${f1(walkDist)} | **${f1(res.total)}** | |`);
  return lines.join('\n');
}

function tableDwell() {
  const cats = layout.order;
  const head = ['| 区画（1階層目） | 金額 | ' + Object.values(PLANS).map((p) => `案${p.id} 歩く秒／止まる秒／戸口越し秒`).join(' | ') + ' |',
    '|---|---|' + Object.values(PLANS).map(() => '---').join('|') + '|'];
  const dw = Object.fromEntries(Object.values(PLANS).map((p) => [p.id, dwellByCategory(results[p.id], p)]));
  for (const c of [...cats].reverse()) {
    const cells = Object.values(PLANS).map((p) => {
      const d = dw[p.id][c];
      if (!d) return c === '恩給関係費' ? '（予備費のくぼみとして見る）' : '—';
      return `${f1(d.walk)}／${f1(d.look)}／${f1(d.peek)}`;
    });
    head.push(`| ${c} | ${fmtAmount(budgetValue(budget, c))} | ${cells.join(' | ')} |`);
  }
  const rho = Object.values(PLANS).map((p) => {
    const d = dw[p.id];
    const cs = Object.keys(d);
    const amounts = cs.map((c) => budgetValue(budget, c));
    const secs = cs.map((c) => d[c].walk + d[c].look + d[c].peek);
    return `案${p.id}：${cs.length}区画で ${f1(spearman(amounts, secs))}`;
  });
  head.push('');
  head.push(`区画ごとの合計秒（歩く＋止まる＋戸口越し）と金額の順位相関（スピアマン）：${rho.join('、')}。1に近いほど「大きい区画ほど長くいる」。`);
  return head.join('\n');
}

function tableShots(plan, res, subs) {
  const lines = ['| # | 時刻（秒数） | 場所 | カメラ（つなぎ） | ねらい | 字幕 |', '|---|---|---|---|---|---|'];
  let act = 0;
  const actName = { 1: '第1幕　小部屋 — 尺度を手渡す', 2: '第2幕　大広間の入口 — 戸口越しと前室', 3: '第3幕　大広間 — 歩き通す', 4: '第4幕　種明かし — 一枚のツリーマップだった' };
  for (const s of plan.shots) {
    const t0 = res.at[s.from], t1 = res.at[s.to];
    if (t0 == null || t1 == null) { fail(`ショット ${s.id}: 出来事が見つからない（${s.from} / ${s.to}）`); continue; }
    if (s.act !== act) { act = s.act; lines.push(`| | | **${actName[act]}** | | | |`); }
    const ids = subs.filter((x) => x.start >= t0 - 1e-6 && x.start < t1 - 1e-6).map((x) => x.id).join('、') || '—';
    lines.push(`| ${s.id} | ${mmss(t0)}–${mmss(t1)}（${f1(t1 - t0)}） | ${s.place} | ${s.camera} | ${s.aim} | ${ids} |`);
  }
  return lines.join('\n');
}

function tableSubs(subs) {
  const lines = ['| # | 開始 | 終了 | 表示 秒 | 字幕 | 字数 | 金額の出典（budget.json のノード → 値 → 書式） |', '|---|---|---|---|---|---|---|'];
  for (const s of subs) {
    const src = s.refs.length
      ? s.refs.map((r) => `${r} → ${budgetValue(budget, r)}億円 → ${fmtAmount(budgetValue(budget, r))}（[出典](${budgetSource(budget, r)})）`).join('<br>')
      : (s.derivedCheck ? `金額なし。確認：${s.derivedCheck.note}` : '金額なし');
    lines.push(`| ${s.id} | ${mmss(s.start)} | ${mmss(s.end)} | ${f1(s.end - s.start)} | ${s.text} | ${s.chars} | ${src} |`);
  }
  return lines.join('\n');
}

function tableConnectivity(planId) {
  const lines = ['| 区間 | つなぎ | 戸口（recommended.json の doors の番号・幅） |', '|---|---|---|'];
  for (const c of connectivity[planId]) {
    if (c.how === 'start') continue;
    lines.push(`| ${short(c.from)} → ${short(c.to)} | ${c.how === 'dip' ? '暗転' : c.ok ? '戸口' : 'NG'} | ${c.door ? `#${layout.doors.indexOf(c.door)}・${c.door.level === 1 ? '高い壁' : '低い壁'}・幅${c.door.width}m` : '—'} |`);
  }
  return lines.join('\n');
}

// ------------------------------------------------------------ timeline.json
function buildTimeline(plan, res, subs) {
  const visits = plan.visits.map((v, k) => {
    const rz = res.resolved[v.room] || {};
    const rows = res.rows.filter((r) => r.room === v.room);
    const dist = rows.filter((r) => r.kind === 'move').reduce((a, r) => a + r.dist, 0);
    const room = roomsById[v.room];
    return {
      room: v.room,
      name: room.name.split('/').at(-1),
      parent: room.parent,
      value: budgetValue(budget, v.room),
      role: v.role,
      transitionIn: k === 0 ? 'fade' : v.dipBefore ? 'dip' : 'none',
      entryDoor: rz.entryDoor ?? null,
      exitDoor: rz.exitDoor ?? null,
      startPoint: round2(rz.entryPoint),
      peekFrom: rz.peekFrom ?? null,
      standPoint: round2(rz.standPoint),
      speed: { walk: P.vWalk, door: P.vDoor },
      pre: (v.pre || []).map(actionOut),
      stopAt: rz.stopPoint ? round2(rz.stopPoint) : null,
      endAt: v.endAt || v.role === 'end' ? round2(rz.endPoint) : null,
      actions: (v.actions || []).map(actionOut),
      faceTarget: v.faceTarget === 'whole' ? { x: +(layout.width / 2).toFixed(2), y: +(layout.height / 2).toFixed(2) } : null,
      estimate: {
        enter: +(res.enterTimes[v.room] ?? NaN).toFixed(1),
        walkMeters: +dist.toFixed(1),
        seconds: +rows.reduce((a, r) => a + r.seconds, 0).toFixed(1),
      },
    };
  });
  return {
    version: 1,
    plan: { id: plan.id, title: plan.title },
    generatedBy: 'notes/tools/route-plan.mjs',
    sources: { layout: 'spike/out/recommended.json', budget: 'data/budget.json', plan: 'notes/tools/plans.mjs' },
    note: '秒数（estimate、subtitles の start/end、duration）は計画時の見積もり。実装はレール（notes/rail-camera.md）で経路の長さから秒数を計算し直し、字幕は anchor（出来事＋相対秒）で置き直すこと。座標は recommended.json と同じ（m、x右・y下）。',
    params: {
      speeds: [0, P.vDoor, P.vWalk], rampSeconds: P.Te,
      doorZone: 'ゲート〜ゲート（戸口の前後 1.5m ずつ）を 0.8m/s',
      corner: { lookBehind: P.Lb, lookAhead: P.Lf, yawWalkDegPerSec: deg(P.yawWalk) },
      turnDegPerSec: deg(P.turnRate), turnEaseSeconds: P.turnEase,
      dip: { out: P.dip, in: P.dip }, fadeIn: plan.fadeIn,
    },
    duration: +res.total.toFixed(1),
    walkEnd: +res.walkEnd.toFixed(1),
    route: plan.visits.map((v) => v.room),
    visits,
    dips: res.events.filter((e) => e.type === 'dip').map((e) => ({ start: +e.t.toFixed(1), end: +(e.t + 2 * P.dip).toFixed(1) })),
    shots: plan.shots.map((s) => ({ id: s.id, act: s.act, start: +res.at[s.from].toFixed(1), end: +res.at[s.to].toFixed(1), place: s.place })),
    reveal: {
      start: +res.walkEnd.toFixed(1),
      from: round2(res.resolved[plan.visits.at(-1).room].endPoint),
      phases: plan.reveal.map(([label, seconds], i) => ({ label, start: +res.at[`reveal:${i}`].toFixed(1), seconds })),
      spec: 'notes/reveal.md 6.1節',
    },
    subtitles: subs.filter((s) => !s.card).map((s) => ({ id: s.id, start: s.start, end: s.end, text: s.text, refs: s.refs, anchor: { event: s.at, offset: s.off } })),
    endCard: subs.filter((s) => s.card).map((s) => ({ start: s.start, end: s.end, text: s.text, refs: s.refs }))[0] || null,
  };
}
function round2(p) { return p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2) } : null; }
function actionOut(a) {
  if (a.type === 'hold' && a.seconds === 0) return { type: 'mark', mark: a.mark };
  if (a.type === 'hold') return { type: 'hold', seconds: a.seconds, ...(a.mark ? { mark: a.mark } : {}) };
  return { type: 'turn', yawDeg: a.yaw || 0, pitchDeg: a.pitch || 0, ...(a.mark ? { mark: a.mark } : {}) };
}

// ------------------------------------------------------------ 自動欄の書き換え
function replaceBlock(text, name, body) {
  const a = `<!-- auto:${name}:start -->`, b = `<!-- auto:${name}:end -->`;
  const i = text.indexOf(a), j = text.indexOf(b);
  if (i < 0 || j < 0) { fail(`${name} の自動欄が見つからない`); return text; }
  return text.slice(0, i + a.length) + '\n<!-- node notes/tools/route-plan.mjs が書き換える。手で直さない -->\n' + body + '\n' + text.slice(j);
}

// ------------------------------------------------------------ 実行
const rec = PLANS[RECOMMENDED];
const recRes = results[RECOMMENDED];
let subs = [];
if (recRes) subs = placeSubs(rec, recRes);
for (const p of Object.values(PLANS)) if (p.id !== RECOMMENDED && p.subtitles && results[p.id]) placeSubs(p, results[p.id]);

// 検査1：尺
if (recRes) {
  if (recRes.total < LIMITS.min || recRes.total > LIMITS.max) fail(`推奨案の合計 ${mmss(recRes.total)} が 3:30〜4:15 の外`);
}

// 標準出力
for (const p of Object.values(PLANS)) {
  const r = results[p.id];
  if (!r) continue;
  console.log(`\n=== 案${p.id}「${p.title}」${p.id === RECOMMENDED ? '（推奨）' : ''}`);
  console.log(p.visits.map((v, k) => `${v.dipBefore ? '‖暗転‖ ' : k ? '→ ' : ''}${short(v.room)}[${ROLE[v.role]}]`).join(' '));
  const walk = r.rows.filter((x) => x.kind === 'move').reduce((a, x) => a + x.dist, 0);
  console.log(`歩く距離 ${f1(walk)}m、暗転 ${r.events.filter((e) => e.type === 'dip').length}回、角 ${JSON.stringify(r.cornerStats)}`);
  console.log(`種明かしの開始 ${mmss(r.walkEnd)}、合計 ${mmss(r.total)}（${f1(r.total)}秒）`);
}

let routeMd = existsSync(ROUTE_MD) ? readFileSync(ROUTE_MD, 'utf8') : null;
let scriptMd = existsSync(SCRIPT_MD) ? readFileSync(SCRIPT_MD, 'utf8') : null;

if (recRes && failures.length === 0 && !CHECK_ONLY) {
  const tl = buildTimeline(rec, recRes, subs);
  mkdirSync(dirname(TIMELINE), { recursive: true });
  writeFileSync(TIMELINE, JSON.stringify(tl, null, 2) + '\n');
  const summary = Object.values(PLANS).map((p) => {
    const r = results[p.id];
    const walk = r.rows.filter((x) => x.kind === 'move').reduce((a, x) => a + x.dist, 0);
    const n = (role) => p.visits.filter((v) => v.role === role).length;
    const cats = catsSeen(p);
    return `| 案${p.id}「${p.title}」${p.id === RECOMMENDED ? '（推奨）' : ''} | ${p.visits.length}（通り抜け${n('pass')}・立ち止まる${n('stop')}・戸口越し${n('peek')}・終点${n('end')}） | ${cats.size}/13 | ${f1(walk)} | ${r.events.filter((e) => e.type === 'dip').length} | ${mmss(r.walkEnd)} | **${mmss(r.total)}**（${f1(r.total)}秒） |`;
  });
  // 参考：全部屋を通しで歩いた場合（暗転なし、止まらない）
  const fullPlan = { id: 'full', fadeIn: rec.fadeIn, reveal: rec.reveal,
    visits: layout.route.rooms.map((r, i, a) => ({ room: r, role: i === a.length - 1 ? 'end' : 'pass', ...(i === a.length - 1 ? { endPoint: 'center' } : {}) })) };
  const full = evaluatePlan(fullPlan, layout);
  const fullWalk = full.rows.filter((x) => x.kind === 'move').reduce((a, x) => a + x.dist, 0);
  summary.push(`| 参考：全部屋を通しで歩く（止まらない） | ${fullPlan.visits.length} | ${catsSeen(fullPlan).size}/13 | ${f1(fullWalk)} | 0 | ${mmss(full.walkEnd)} | ${mmss(full.total)}（${f1(full.total)}秒） |`);
  const sumTable = ['| 案 | 訪れる部屋 | 入る・のぞく区画（くぼみを含む） | 歩く距離 m | 暗転 | 種明かしの開始 | 合計 |', '|---|---|---|---|---|---|---|', ...summary].join('\n');
  const sens = Object.values(PLANS).map((p) => {
    const rows = sensitivity(p).map((s) => `| 案${p.id} | ${s.label} | ${mmss(s.total)}（${f1(s.total)}秒） | ${s.slow} | ${s.stops} |`);
    return rows.join('\n');
  }).join('\n');
  const sensTable = ['| 案 | レールの条件 | 合計 | 0.8m/sに落とす角 | 止まって向きを変える角 |', '|---|---|---|---|---|', sens].join('\n');

  if (routeMd) {
    routeMd = replaceBlock(routeMd, 'summary', sumTable);
    routeMd = replaceBlock(routeMd, 'roomsA', tableRoomsOrder(PLANS.A));
    routeMd = replaceBlock(routeMd, 'roomsB', tableRoomsOrder(PLANS.B));
    routeMd = replaceBlock(routeMd, 'dwell', tableDwell());
    routeMd = replaceBlock(routeMd, 'timeA', tableTime(PLANS.A, results.A));
    routeMd = replaceBlock(routeMd, 'timeB', tableTime(PLANS.B, results.B));
    routeMd = replaceBlock(routeMd, 'connA', tableConnectivity('A'));
    routeMd = replaceBlock(routeMd, 'connB', tableConnectivity('B'));
    routeMd = replaceBlock(routeMd, 'sensitivity', sensTable);
    routeMd = replaceBlock(routeMd, 'shots', tableShots(rec, recRes, subs));
    writeFileSync(ROUTE_MD, routeMd);
  }
  if (scriptMd) {
    scriptMd = replaceBlock(scriptMd, 'subs', tableSubs(subs));
    writeFileSync(SCRIPT_MD, scriptMd);
  }
}

// ------------------------------------------------------------ 書き出したファイルを読み直して検査
const fileChecks = [];
if (existsSync(TIMELINE)) {
  const tl = JSON.parse(readFileSync(TIMELINE, 'utf8'));
  let n = 0;
  for (const s of [...tl.subtitles, ...(tl.endCard ? [{ ...tl.endCard, id: 'END' }] : [])]) {
    checkAmounts(s.text, s.refs, `timeline.json ${s.id}`).forEach(fail);
    n += (s.text.match(AMOUNT_RE) || []).length;
  }
  for (const v of tl.visits) if (!roomsById[v.room]) fail(`timeline.json: 部屋IDが recommended.json にない: ${v.room}`);
  for (let k = 1; k < tl.visits.length; k++) {
    const a = tl.visits[k - 1], b = tl.visits[k];
    if (b.transitionIn === 'dip') continue;
    if (!layout.doors.some((d) => d.from === a.room && d.to === b.room)) fail(`timeline.json: 戸口でつながっていない: ${a.room} → ${b.room}`);
  }
  if (tl.duration < LIMITS.min || tl.duration > LIMITS.max) fail(`timeline.json: duration ${tl.duration} が範囲外`);
  fileChecks.push(`timeline.json：部屋 ${tl.visits.length}、字幕 ${tl.subtitles.length}本、金額 ${n}件を照合、duration ${tl.duration}秒`);
}
if (scriptMd) {
  // 字幕の表の行：| T01 | 開始 | 終了 | 秒 | 字幕 | 字数 | 出典 |
  let n = 0;
  for (const line of scriptMd.split('\n')) {
    const m = line.match(/^\| (T\d+|END) \|/);
    if (!m) continue;
    const cols = line.split('|').map((x) => x.trim());
    const text = cols[5];
    const refs = [...cols[7].matchAll(/(?:^|<br>)([^→<]+?) → \d+億円/g)].map((x) => x[1].trim());
    checkAmounts(text, refs, `script.md ${m[1]}`).forEach(fail);
    n += (text.match(AMOUNT_RE) || []).length;
  }
  // 本文（表の外）に書いた金額も、budget.json のどこかの値と一致するか
  const body = scriptMd.replace(/<!-- auto:subs:start -->[\s\S]*<!-- auto:subs:end -->/, '');
  const allFmt = new Set();
  (function walk(node, path) { for (const c of node.children || []) { allFmt.add(fmtAmount(c.value)); walk(c, path.concat(c.name)); } })(budget, []);
  allFmt.add(fmtAmount(budget.total));
  for (const a of body.match(AMOUNT_RE) || []) if (!allFmt.has(a)) fail(`script.md 本文の金額「${a}」が budget.json のどの値の書式とも一致しない`);
  fileChecks.push(`script.md：字幕の表の金額 ${n}件と、本文の金額 ${(body.match(AMOUNT_RE) || []).length}件を照合`);
}

console.log('\n--- 検査');
console.log(`推奨案の合計：${recRes ? mmss(recRes.total) + '（' + f1(recRes.total) + '秒）' : '—'}（範囲 3:30〜4:15）`);
for (const p of Object.values(PLANS)) {
  const c = connectivity[p.id];
  console.log(`案${p.id}：部屋 ${p.visits.length}（すべて recommended.json に実在：${c.every((x) => x.ok)}）、戸口でつながる区間 ${c.filter((x) => x.how.startsWith('door')).length}、暗転 ${c.filter((x) => x.how === 'dip').length}`);
}
console.log(`字幕：${subs.filter((s) => !s.card).length}本、金額 ${subs.reduce((a, s) => a + (s.text.match(AMOUNT_RE) || []).length, 0)}件（終わりの画面を含む）`);
fileChecks.forEach((x) => console.log(x));
if (failures.length) {
  console.log(`\nNG ${failures.length}件`);
  failures.forEach((m) => console.log(' - ' + m));
  process.exit(1);
}
console.log('\nOK：すべての検査を通過');
