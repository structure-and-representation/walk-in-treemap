// clock.js の単体試験（Node。DOMなし）。時刻とrAFを差し替えて決定的に動かす。
// 実行: node tools/ui/clock.test.mjs
import assert from 'node:assert/strict';
import { createClock } from '../../docs/flat/js/ui/clock.js';

function rig(duration, opts = {}) {
  let ms = 1000;
  let cb = null;
  const clock = createClock({
    duration,
    now: () => ms,
    raf: (f) => { cb = f; return 1; },
    caf: () => { cb = null; },
    ...opts,
  });
  // dt 秒ぶん時間を進め、予約されているフレームを1回走らせる
  const advance = (dt) => { ms += dt * 1000; const f = cb; cb = null; if (f) f(ms); };
  return { clock, advance, hasFrame: () => cb !== null };
}

let n = 0;
const test = (name, fn) => { fn(); n += 1; console.log(`ok  ${name}`); };

test('再生で時刻が進む', () => {
  const { clock, advance } = rig(10);
  clock.play();
  advance(0.1); advance(0.1); advance(0.1);
  assert.ok(Math.abs(clock.time - 0.3) < 1e-9);
  assert.equal(clock.playing, true);
});

test('一時停止で止まり、再開で続きから進む', () => {
  const { clock, advance, hasFrame } = rig(10);
  clock.play(); advance(0.2);
  clock.pause();
  assert.equal(hasFrame(), false);
  advance(5); // 予約が無いので何も起きない
  assert.ok(Math.abs(clock.time - 0.2) < 1e-9);
  clock.play(); advance(0.1);
  assert.ok(Math.abs(clock.time - 0.3) < 1e-9);
});

test('長いフレーム落ちでも maxStep を超えて飛ばない', () => {
  const { clock, advance } = rig(100, { maxStep: 0.25 });
  clock.play();
  advance(0.1);
  advance(30); // 30秒止まっていた（バックグラウンドからの復帰など）
  assert.ok(Math.abs(clock.time - 0.35) < 1e-9, `time=${clock.time}`);
});

test('終端で止まり、最後の時刻 duration が必ず通知される', () => {
  const { clock, advance } = rig(1);
  const seen = []; const states = [];
  clock.subscribe((t, r) => seen.push([t, r]), { immediate: false });
  clock.onState((s) => states.push(s), { immediate: false });
  clock.play();
  for (let i = 0; i < 10; i++) advance(0.2);
  assert.equal(clock.time, 1);
  assert.equal(clock.playing, false);
  assert.equal(clock.ended, true);
  assert.deepEqual(seen.at(-1), [1, 'end']);
  assert.equal(states.at(-1).reason, 'end');
  const n1 = seen.length;
  advance(1);
  assert.equal(seen.length, n1, '止まったあとは通知されない');
});

test('終端で play すると最初から再生する', () => {
  const { clock, advance } = rig(1);
  clock.play(); for (let i = 0; i < 10; i++) advance(0.2);
  assert.equal(clock.ended, true);
  clock.play();
  assert.equal(clock.time, 0);
  assert.equal(clock.playing, true);
  assert.equal(clock.ended, false);
});

test('seek: 範囲に収め、通知し、再生中でも続きから進む', () => {
  const { clock, advance } = rig(10);
  const seen = [];
  clock.subscribe((t, r) => seen.push([t, r]), { immediate: false });
  clock.seek(4);
  assert.deepEqual(seen.at(-1), [4, 'seek']);
  clock.seek(-5); assert.equal(clock.time, 0);
  clock.seek(99); assert.equal(clock.time, 10); assert.equal(clock.ended, true);
  clock.seek(NaN); assert.equal(clock.time, 10, 'NaNは無視');
  clock.seek(3);
  assert.equal(clock.ended, false);
  clock.play(); advance(0.1);
  assert.ok(Math.abs(clock.time - 3.1) < 1e-9);
  clock.seek(7);
  advance(0.1);
  assert.ok(Math.abs(clock.time - 7.1) < 1e-9, '再生中のseekのあと、時間差が混ざらない');
});

test('再生中に終端へseekすると停止する', () => {
  const { clock } = rig(10);
  clock.play(); clock.seek(10);
  assert.equal(clock.playing, false);
  assert.equal(clock.ended, true);
});

test('seekBy は負でも使える', () => {
  const { clock } = rig(60);
  clock.seek(30); clock.seekBy(5); assert.equal(clock.time, 35);
  clock.seekBy(-10); assert.equal(clock.time, 25);
  clock.seekBy(-100); assert.equal(clock.time, 0);
});

test('subscribe は登録直後に現在の時刻で呼ばれ、解除できる', () => {
  const { clock } = rig(10);
  clock.seek(2);
  const seen = [];
  const off = clock.subscribe((t, r) => seen.push([t, r]));
  assert.deepEqual(seen, [[2, 'init']]);
  off(); clock.seek(3);
  assert.equal(seen.length, 1);
});

test('購読側から pause しても再予約されない', () => {
  const { clock, advance, hasFrame } = rig(10);
  clock.subscribe((t) => { if (t > 0.15) clock.pause(); }, { immediate: false });
  clock.play(); advance(0.1); advance(0.1);
  assert.equal(clock.playing, false);
  assert.equal(hasFrame(), false);
});

test('不正な duration は例外', () => {
  assert.throws(() => createClock({ duration: 0 }), RangeError);
  assert.throws(() => createClock({ duration: NaN }), RangeError);
});

test('ページが裏に回ったら一時停止し、戻っても自動では再開しない', () => {
  const listeners = {};
  globalThis.document = {
    hidden: false,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: () => {},
  };
  try {
    const { clock, advance } = rig(10);
    const reasons = [];
    clock.onState((s) => reasons.push(s.reason), { immediate: false });
    clock.play(); advance(0.1);
    document.hidden = true; listeners.visibilitychange();
    assert.equal(clock.playing, false);
    assert.equal(reasons.at(-1), 'hidden');
    document.hidden = false; listeners.visibilitychange();
    assert.equal(clock.playing, false, '戻っても再開しない');
    clock.play(); advance(0.1);
    assert.ok(Math.abs(clock.time - 0.2) < 1e-9, '裏にいた時間は加算されない');
  } finally {
    delete globalThis.document;
  }
});

console.log(`\n${n} 件すべて通過`);
