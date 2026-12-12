// walk-in-treemap の音（docs/cube/）。Web Audio API だけで、その場で合成する。音声ファイル・外部ライブラリなし。
//
// 本編から呼ぶ口（すべて、音がオフのときは状態を覚えるだけで何もしない。例外を投げない）：
//   import * as sound from './sound.js';
//   sound.attachButton(buttonEl)          音のボタンをつなぐ（押すと開始／停止。aria-pressed と文字を更新）
//   sound.armFromStorage()                前回オンだったら、最初の操作（クリック・タップ・キー）で開始する
//   sound.start() / sound.stop() / sound.toggle() / sound.isOn()
//   sound.setVolume(0..1) / sound.getVolume()
//   sound.enterRoom({ volume, section, value, size })   部屋に入った（体積 m³、区分名、金額 億円、[幅,高さ,奥行] m は任意）
//   sound.walked(meters)                  歩いた距離の増分（毎フレーム呼ぶ）。たまった距離 0.7m ごとに、その場で1歩
//   sound.walk(meters, seconds)           これから seconds 秒で meters 歩く（足音を先に並べる。walked と併用しない）
//   sound.hatchStart({ duration, vertical, crossSection })  ハッチをくぐり始めた（移動にかかる秒数）
//   sound.hatchEnd()                      ハッチを抜けた
//   sound.rise('up' | 'down', seconds)    上下へ浮かび上がる（上下のハッチ）。降り立つ音は seconds 後に自動で鳴る
//   sound.land()                          降り立つ音だけを鳴らす
//   sound.goOutside(seconds) / sound.goInside(seconds)  外へ出た・中へ戻った
//   sound.describe()                      いまの音の構成（文字表示用のオブジェクト）
//
// 試験用：renderOffline(script, opts) は OfflineAudioContext で同じ音を書き出す（tools/cube/check_sound.py が使う）。

const STORE_KEY = 'walk-in-treemap:sound';
const STEP = 0.7;            // 1歩の長さ（m）
const XFADE = 4.0;           // 部屋を移るときの響きの移り変わり（秒）
const ALPHA = 0.15;          // Sabine の式の平均吸音率
const RT_MAX = 5.0;          // 残響の上限（秒）
const RT_MIN = 0.35;
const V_SMALL = 30;          // 体積の下端（m³）。小部屋
const V_LARGE = 14000;       // 体積の上端（m³）。年金給付費
const DEFAULT_VOLUME = 0.7;

// ---------------------------------------------------------------- 区分ごとの響き
// 基音（音名と Hz、いちばん低いオクターブ）と和音の構成（半音）。
// 同じ区分の部屋は同じ音名の集まりを使い、部屋の大きさは「どのオクターブを響かせるか」（スペクトルの窓）だけを変える。
// 隣り合いやすい大きな区分どうしは、基音を5度圏で離し、長短の性格も変える。
const CHORDS = {
  open:    { label: '空虚5度', iv: [0, 7, 12, 19] },
  add9:    { label: '長三和音＋9', iv: [0, 7, 14, 16] },
  m9:      { label: '短三和音＋9', iv: [0, 7, 14, 15] },
  maj7:    { label: '長7', iv: [0, 7, 11, 16] },
  m7:      { label: '短7', iv: [0, 7, 10, 15] },
  sus2:    { label: 'sus2', iv: [0, 2, 7, 14] },
  sus4:    { label: 'sus4＋7', iv: [0, 5, 7, 10] },
  quartal: { label: '4度堆積', iv: [0, 5, 10, 15] },
  lyd:     { label: 'リディア（#4）', iv: [0, 7, 11, 18] },
  m6:      { label: '短6', iv: [0, 7, 9, 15] },
};
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// 基音は C2(65.4Hz) からの半音数。大きい4区分（社会保障・国債費・地方交付税・防衛）は、互いの和音の音名の重なりが1つ以下になるように選んだ。
// 予備費（最初の部屋、1兆円の目安）は空虚5度で、性格を持たせない。
export const SECTIONS = [
  { name: '社会保障関係費',     root: 2,  chord: 'add9' },    // D  {D E F# A}
  { name: '国債費',             root: 5,  chord: 'm7' },      // F  {F G# C D#}
  { name: '地方交付税交付金等', root: 11, chord: 'sus2' },    // B  {B C# F#}
  { name: '防衛関係費',         root: 7,  chord: 'open' },    // G  {G D}
  { name: 'その他の事項経費',   root: 0,  chord: 'maj7' },    // C  {C E G B}
  { name: '公共事業関係費',     root: 9,  chord: 'm6' },      // A  {A C E F#}
  { name: '文教及び科学振興費', root: 4,  chord: 'quartal' }, // E  {E A D G}
  { name: '食料安定供給関係費', root: 10, chord: 'add9' },    // A# {A# C D F}
  { name: 'エネルギー対策費',   root: 6,  chord: 'lyd' },     // F# {F# C# F C}
  { name: '経済協力費',         root: 3,  chord: 'm9' },      // D# {D# A# F F#}
  { name: '中小企業対策費',     root: 8,  chord: 'm6' },      // G# {G# D# F B}
  { name: '恩給関係費',         root: 1,  chord: 'm7' },      // C# {C# G# B E}
  { name: '予備費',             root: 0,  chord: 'open' },    // C  {C G}
];
const C2 = 65.406;

function sectionOf(section) {
  if (typeof section === 'number') return SECTIONS[((section % 13) + 13) % 13];
  const s = SECTIONS.find((x) => x.name === section);
  if (s) return s;
  // 知らない区分名：名前から決まる音にする（同じ名前なら同じ響き）
  let h = 0; for (const ch of String(section ?? '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { name: String(section ?? ''), root: h % 12, chord: Object.keys(CHORDS)[h % 10] };
}

// ---------------------------------------------------------------- 部屋から音のパラメータへ
export function roomParams(room = {}) {
  const V = Math.max(1, +room.volume || 1000);
  let S, floor;
  if (Array.isArray(room.size) && room.size.length === 3) {
    const [w, h, d] = room.size.map(Number);
    S = 2 * (w * h + w * d + h * d); floor = w * d;
  } else {
    const e = Math.cbrt(V); S = 6 * e * e; floor = e * e;
  }
  const rtSabine = 0.161 * V / (S * ALPHA);
  const rt = Math.min(RT_MAX, Math.max(RT_MIN, rtSabine));
  const t = clamp01(Math.log(V / V_SMALL) / Math.log(V_LARGE / V_SMALL)); // 0 = 小部屋, 1 = 年金給付費
  const sec = sectionOf(room.section);
  const chord = CHORDS[sec.chord];
  // スペクトルの窓の中心（Hz）：小部屋 300Hz → 大部屋 82Hz（対数で連続）
  const center = 300 * Math.pow(82 / 300, t);
  const tf = clamp01(Math.log(floor / 6) / Math.log(500 / 6)); // 床の広さ 6㎡ → 500㎡
  return {
    volume: V, surface: S, floor, t, tf,
    section: sec.name, rootName: NOTE[sec.root], chordKey: sec.chord, chordLabel: chord.label,
    rootHz: C2 * Math.pow(2, sec.root / 12), intervals: chord.iv,
    center,
    sigma: 0.55 + 0.35 * t,             // 窓の幅（オクターブ）。大きい部屋ほど多くの音域が鳴る
    cutoff: 2400 * Math.pow(700 / 2400, t), // 音色の明るさ（低域通過）。小部屋ほど明るく近い
    rtSabine, rt,
    predelay: 0.004 + 0.03 * t,          // 初期反射までの遅れ（秒）
    wet: 0.18 + 0.52 * t,               // 残響の割合
    dry: 0.95 - 0.5 * t,
    width: 0.15 + 0.75 * t,             // 左右の広がり
    ambientGain: 0.9 - 0.15 * t,        // 大きい部屋は残響で音量が増えるので、元を少し下げる
    stepWet: 0.25 + 0.6 * tf,           // 足音の残響の割合（床の広さ）
    value: room.value,
  };
}

// ---------------------------------------------------------------- 小道具
const clamp01 = (x) => Math.max(0, Math.min(1, x));
function mulberry32(a) {
  return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function hashStr(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

// 値を、いまの値から途切れずに目標へ。
// cancelAndHoldAtTime は使わない（Chromium の書き出しで、使った瞬間に1ブロックぶん値が跳ぶことがあった。-76dB の小さなクリック）。
// いまの値を読み、それ以降の予定を消して、その値から始める。
function holdAt(param, now) {
  const v = param.value; param.cancelScheduledValues(now); param.setValueAtTime(v, now);
}
function rampTo(param, target, now, dur) {
  holdAt(param, now);
  param.linearRampToValueAtTime(target, now + Math.max(0.01, dur));
}

// ---------------------------------------------------------------- 音の部品（コンテキストごとに作り置き）
class Kit {
  constructor(ctx) {
    this.ctx = ctx;
    this.irCache = new Map();
    this.wave = ctx.createPeriodicWave(new Float32Array([0, 1, 0.22, 0.07, 0.02]), new Float32Array(5));
    this.pink = this.makePink(6);
    this.white = this.makeWhite(1.5);
    // 等パワーの曲線（0..1 → sin(πx/2)）。入力 -1..0 は 0
    const n = 1025, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = x <= 0 ? 0 : Math.sin(x * Math.PI / 2); }
    this.eqPower = curve;
  }
  makePink(sec) {
    const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c), rnd = mulberry32(1234 + c);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const w = rnd() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      }
      // 継ぎ目をなめらかに（両端 50ms を重ねる）
      const f = Math.floor(ctx.sampleRate * 0.05);
      for (let i = 0; i < f; i++) { const a = i / f; d[i] = d[i] * a + d[len - f + i] * (1 - a); }
    }
    return buf;
  }
  makeWhite(sec) {
    const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0), rnd = mulberry32(99);
    for (let i = 0; i < len; i++) d[i] = rnd() * 2 - 1;
    return buf;
  }
  // 残響のインパルス応答：初期反射のまばらな列＋指数減衰するノイズ。高い音ほど早く減衰する（時間とともに低域通過を強める）。
  impulse(rt, predelay, width) {
    const key = `${rt.toFixed(2)}|${predelay.toFixed(3)}|${width.toFixed(2)}`;
    if (this.irCache.has(key)) return this.irCache.get(key);
    const ctx = this.ctx, sr = ctx.sampleRate;
    const len = Math.floor(sr * (rt + predelay + 0.05));
    const buf = ctx.createBuffer(2, len, sr);
    const k = Math.log(1000) / rt; // 振幅が rt 秒で 1/1000（-60dB）
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const rnd = mulberry32(Math.floor(rt * 1000) + 7);
    const pre = Math.floor(predelay * sr);
    let lpL = 0, lpR = 0;
    for (let i = pre; i < len; i++) {
      const tt = (i - pre) / sr;
      const env = Math.exp(-k * tt);
      // 低域通過の係数：はじめ明るく、終わりほど暗く
      const a = 0.25 + 0.7 * Math.min(1, tt / rt);
      const nL = rnd() * 2 - 1, nRraw = rnd() * 2 - 1;
      const nR = nL * (1 - width) + nRraw * width; // 左右の相関（width が大きいほど広い）
      lpL = lpL * a + nL * (1 - a); lpR = lpR * a + nR * (1 - a);
      // 低域通過で減るエネルギーを補う（全体の減衰は env どおり、高い音だけが早く消える）
      const comp = Math.sqrt((1 + a) / (1 - a));
      // 立ち上がり 8ms のフェード（初期の段差を避ける）
      const att = Math.min(1, tt / 0.008);
      L[i] = lpL * env * att * comp; R[i] = lpR * env * att * comp;
    }
    // 初期反射（6つ）
    for (let j = 0; j < 6; j++) {
      const at = pre + Math.floor((0.003 + rnd() * predelay * 1.5 + j * 0.004) * sr);
      if (at < len) { const g = 0.5 * Math.exp(-j * 0.5); L[at] += g * (rnd() > 0.5 ? 1 : -1); R[Math.min(len - 1, at + Math.floor(rnd() * 20))] += g * (rnd() > 0.5 ? 1 : -1); }
    }
    // エネルギーを正規化（長い残響ほど音が大きくならないよう、全体のエネルギーを揃える）
    let e = 0; for (let i = 0; i < len; i++) e += L[i] * L[i] + R[i] * R[i];
    const g = 1 / Math.sqrt(e / 2 + 1e-9) * 0.9;
    for (let i = 0; i < len; i++) { L[i] *= g; R[i] *= g; }
    this.irCache.set(key, buf);
    if (this.irCache.size > 24) this.irCache.delete(this.irCache.keys().next().value);
    return buf;
  }
}

// ---------------------------------------------------------------- 1つの部屋の響き（層）
// 持続音の声部 → 乾いた音／残響 → 層の音量（等パワーで出入り）→ 出力
class Layer {
  constructor(engine, p, kind = 'room') {
    const ctx = engine.ctx, kit = engine.kit, now = ctx.currentTime;
    this.engine = engine; this.p = p; this.kind = kind; this.sources = [];
    // 出力（効果音と残響はそのまま通す。持続音だけを fade で出し入れする。古い部屋の残響の尾は自然に鳴り終わる）
    this.out = ctx.createGain(); this.out.connect(engine.bus);
    this.ambFade = ctx.createGain(); this.ambFade.gain.value = 0;
    // 等パワーの出入り：fade（0..1 を直線で動かす）→ 曲線 sin(πx/2) → ambFade.gain
    this.fade = ctx.createConstantSource(); this.fade.offset.value = 0;
    const shaper = ctx.createWaveShaper(); shaper.curve = kit.eqPower;
    this.fade.connect(shaper); shaper.connect(this.ambFade.gain); this.fade.start(now);
    this.sources.push(this.fade);

    // 残響
    this.verb = ctx.createConvolver(); this.verb.normalize = false;
    this.verb.buffer = kit.impulse(p.rt, p.predelay, p.width);
    this.wetG = ctx.createGain(); this.wetG.gain.value = p.wet;
    this.verb.connect(this.wetG); this.wetG.connect(this.out);
    this.verbIn = ctx.createGain(); this.verbIn.connect(this.verb);
    // 効果音の入口（足音などは、この部屋の残響を通る）
    this.fxDry = ctx.createGain(); this.fxDry.connect(this.out);

    // 持続音
    this.tone = ctx.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = p.cutoff; this.tone.Q.value = 0.3;
    this.amb = ctx.createGain(); this.amb.gain.value = p.ambientGain * (kind === 'outside' ? 0.55 : 1);
    this.tone.connect(this.amb); this.amb.connect(this.ambFade);
    const dryG = ctx.createGain(); dryG.gain.value = p.dry; this.ambFade.connect(dryG); dryG.connect(this.out);
    this.ambFade.connect(this.verbIn);

    const rnd = mulberry32(hashStr(p.section) ^ Math.floor(p.volume));
    this.voices = [];
    // 和音の各音名を、40Hz〜1.6kHz のオクターブに並べ、窓（中心 center、幅 sigma オクターブ）で「どのオクターブで鳴らすか」を決める。
    // 音名ごとの強さ（基音 1.2、ほか 0.75）は部屋の大きさで変えない → 同じ区分の部屋は、同じ音名の集まり（近い響き）になる。
    // 150Hz より下では、基音と5度（と8度）だけを鳴らす（低い音域で2度・3度が重なると濁り、うなりになるため）。
    const list = [];
    for (const iv of p.intervals) {
      const pc = ((iv % 12) + 12) % 12;
      const lowOK = pc === 0 || pc === 7;
      const oct = [];
      for (let o = -1; o <= 5; o++) {
        const f = p.rootHz * Math.pow(2, o + iv / 12);
        if (f < 40 || f > 1600 || (!lowOK && f < 150)) continue;
        const d = Math.log2(f / p.center) / p.sigma;
        oct.push({ f, g: Math.exp(-0.5 * d * d) });
      }
      if (!oct.length) continue;
      const mx = Math.max(...oct.map((o) => o.g));
      const keep = oct.filter((o) => o.g > mx * 0.08);
      const pw = Math.sqrt(keep.reduce((a, o) => a + o.g * o.g, 0));
      const cw = pc === 0 ? 1.2 : 0.75;
      for (const o of keep) list.push({ f: o.f, w: cw * o.g / pw });
    }
    // 同じ周波数の重複（8度・15度を含む和音）をまとめる
    list.sort((a, b) => a.f - b.f);
    for (let i = list.length - 1; i > 0; i--) if (Math.abs(list[i].f - list[i - 1].f) < 0.01) { list[i - 1].w = Math.hypot(list[i - 1].w, list[i].w); list.splice(i, 1); }
    const norm = 0.034 / Math.sqrt(list.reduce((s, c) => s + c.w * c.w, 0) || 1);
    list.forEach((c, i) => {
      const osc = ctx.createOscillator(); osc.setPeriodicWave(kit.wave);
      osc.frequency.value = c.f;
      osc.detune.value = (rnd() - 0.5) * 6;
      // ゆっくりした音程の揺れ（周期 30〜90 秒、±3 セント）
      const vib = ctx.createOscillator(); vib.frequency.value = 1 / (30 + rnd() * 60);
      const vibG = ctx.createGain(); vibG.gain.value = 3; vib.connect(vibG); vibG.connect(osc.detune);
      // ゆっくりした音量の移ろい（周期 17〜70 秒、互いに割り切れない）。拍にならない
      const g = ctx.createGain(); const base = c.w * norm;
      g.gain.value = base * 0.62;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 1 / (17 + rnd() * 53);
      const lfoG = ctx.createGain(); lfoG.gain.value = base * 0.38; lfo.connect(lfoG); lfoG.connect(g.gain);
      const pan = ctx.createStereoPanner(); pan.pan.value = ((i % 2 ? 1 : -1) * (0.3 + 0.7 * rnd())) * p.width;
      osc.connect(g); g.connect(pan); pan.connect(this.tone);
      const t0 = now + rnd() * 0.01;
      osc.start(t0); vib.start(t0); lfo.start(now + 0.0);
      this.sources.push(osc, vib, lfo);
      this.voices.push({ f: c.f, w: c.w });
    });
    // 空気の音（ピンクノイズを 200Hz で低域通過、-36dB 程度）。部屋で変えない
    const air = ctx.createBufferSource(); air.buffer = kit.pink; air.loop = true;
    const airF = ctx.createBiquadFilter(); airF.type = 'lowpass'; airF.frequency.value = 200;
    const airG = ctx.createGain(); airG.gain.value = 0.05 / p.ambientGain; // amb の音量を打ち消し、部屋で変えない
    air.connect(airF); airF.connect(airG); airG.connect(this.amb);
    air.start(now, rnd() * 5);
    this.sources.push(air);
  }
  fadeIn(dur) { const now = this.engine.ctx.currentTime; rampTo(this.fade.offset, 1, now, dur); }
  fadeOut(dur) {
    const ctx = this.engine.ctx, now = ctx.currentTime;
    rampTo(this.fade.offset, 0, now, dur);
    const end = now + dur + this.p.rt + 0.3; // 残響の尾まで待ってから止める
    for (const s of this.sources) { try { s.stop(end); } catch (e) { /* 既に止めた */ } }
    const fx = this.out;
    this.fade.onended = () => { try { fx.disconnect(); } catch (e) { /* */ } };
    this.dead = true;
  }
}

// ---------------------------------------------------------------- 音の本体（コンテキストを受け取る。実時間でも書き出しでも同じ）
export class SoundEngine {
  constructor(ctx, { volume = DEFAULT_VOLUME, ambient = true } = {}) {
    this.ctx = ctx; this.kit = new Kit(ctx);
    this.ambientOn = ambient;
    // 出力：bus → 安全のリミッタ → master → destination
    this.bus = ctx.createGain(); this.bus.gain.value = 1;
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -12; this.limiter.knee.value = 6; this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003; this.limiter.release.value = 0.25;
    this.master = ctx.createGain(); this.master.gain.value = volume;
    this.bus.connect(this.limiter); this.limiter.connect(this.master); this.master.connect(ctx.destination);
    this.layer = null; this.room = null; this.params = null; this.outside = false;
    this.stepAcc = STEP * 0.5; this.stepSide = 0; this.rnd = mulberry32(7);
  }
  setVolume(v, dur = 0.15) { rampTo(this.master.gain, Math.max(0, Math.min(1, v)), this.ctx.currentTime, dur); }

  enterRoom(room, { immediate = false, fade = XFADE } = {}) {
    this.room = room; this.params = roomParams(room);
    if (this.outside) return; // 外にいる間は、戻ったときに使う
    this.swapLayer(this.params, 'room', immediate ? 0.6 : fade);
  }
  swapLayer(p, kind, dur) {
    const old = this.layer;
    const nl = new Layer(this, p, kind);
    if (!this.ambientOn) nl.amb.gain.value = 0;
    nl.fadeIn(dur);
    if (old) old.fadeOut(dur);
    this.layer = nl;
  }

  // 足音 -------------------------------------------------------------
  walked(meters) {
    if (!(meters > 0) || !this.layer) return;
    this.stepAcc += meters;
    let n = 0;
    while (this.stepAcc >= STEP && n < 4) { this.stepAcc -= STEP; this.footstep(this.ctx.currentTime + n * 0.06); n++; }
    if (this.stepAcc > STEP) this.stepAcc = STEP * 0.5;
  }
  walk(meters, seconds) {
    if (!(meters > 0) || !this.layer) return 0;
    const n = Math.max(1, Math.round(meters / STEP));
    const now = this.ctx.currentTime, dt = (seconds > 0 ? seconds : meters / 2.5) / n;
    for (let i = 0; i < n; i++) this.footstep(now + 0.05 + i * dt);
    return n;
  }
  footstep(at) {
    const ctx = this.ctx, L = this.layer, p = this.params; if (!L || !p) return;
    const r = this.rnd; this.stepSide ^= 1;
    const amp = 0.08 * (0.85 + 0.3 * r());
    // 床を踏む低い音（短いサイン。音程がわずかに下がる）
    const o = ctx.createOscillator(); o.type = 'sine';
    const f0 = 95 + r() * 18;
    o.frequency.setValueAtTime(f0 * 1.25, at); o.frequency.exponentialRampToValueAtTime(f0, at + 0.05);
    const og = ctx.createGain(); og.gain.value = 0; og.gain.setValueAtTime(0, at);
    og.gain.linearRampToValueAtTime(amp, at + 0.004); og.gain.setTargetAtTime(0, at + 0.006, 0.022);
    // 靴の擦れ（ノイズを帯域通過）
    const n = ctx.createBufferSource(); n.buffer = this.kit.white;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 650 + r() * 350; bp.Q.value = 0.9;
    const ng = ctx.createGain(); ng.gain.value = 0; ng.gain.setValueAtTime(0, at);
    ng.gain.linearRampToValueAtTime(amp * 0.55, at + 0.003); ng.gain.setTargetAtTime(0, at + 0.004, 0.018);
    const pan = ctx.createStereoPanner(); pan.pan.value = this.stepSide ? 0.08 : -0.08;
    o.connect(og); og.connect(pan); n.connect(bp); bp.connect(ng); ng.connect(pan);
    const dry = ctx.createGain(); dry.gain.value = 1 - p.stepWet * 0.5;
    const wet = ctx.createGain(); wet.gain.value = p.stepWet * 1.6;
    pan.connect(dry); dry.connect(L.fxDry); pan.connect(wet); wet.connect(L.verbIn);
    o.start(at); o.stop(at + 0.25); n.start(at, r() * 1.2); n.stop(at + 0.2);
  }

  // ハッチ -------------------------------------------------------------
  hatchStart({ duration = 1.6, vertical = false, crossSection = false } = {}) {
    const ctx = this.ctx, L = this.layer; if (!L) return;
    const now = ctx.currentTime, d = Math.max(0.6, Math.min(4, duration));
    const mid = now + d * 0.5; // 壁を通る瞬間
    // 風：ノイズを帯域通過し、周波数を上げて下げる
    const n = ctx.createBufferSource(); n.buffer = this.kit.white; n.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(220, now);
    bp.frequency.exponentialRampToValueAtTime(vertical ? 1400 : 900, mid);
    bp.frequency.exponentialRampToValueAtTime(260, now + d);
    const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(0.035, mid); g.gain.linearRampToValueAtTime(0, now + d);
    n.connect(bp); bp.connect(g); g.connect(L.fxDry); g.connect(L.verbIn);
    n.start(now); n.stop(now + d + 0.05);
    // 壁の厚み（0.4m）を通る瞬間の「ゴトン」：低い減衰音
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(crossSection ? 72 : 62, mid); o.frequency.exponentialRampToValueAtTime(44, mid + 0.25);
    const og = ctx.createGain(); og.gain.value = 0; og.gain.setValueAtTime(0, mid);
    og.gain.linearRampToValueAtTime(0.06, mid + 0.006); og.gain.setTargetAtTime(0, mid + 0.01, 0.07);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300;
    o.connect(og); og.connect(lp); lp.connect(L.fxDry); lp.connect(L.verbIn);
    o.start(mid - 0.01); o.stop(mid + 0.6);
    // 壁を抜けるあいだ、いまの部屋の持続音を少し沈める（閉じた空間を通る感じ）
    holdAt(L.tone.frequency, now);
    L.tone.frequency.setTargetAtTime(Math.min(L.p.cutoff, 450), now, d * 0.2);
    this.hatchMid = mid;
  }
  hatchEnd() {
    const L = this.layer; if (!L) return;
    const now = this.ctx.currentTime;
    holdAt(L.tone.frequency, now); L.tone.frequency.setTargetAtTime(L.p.cutoff, now, 0.5);
  }

  // 上下 -------------------------------------------------------------
  rise(dir = 'up', seconds = 2.0) {
    const ctx = this.ctx, L = this.layer; if (!L) return;
    const now = ctx.currentTime, d = Math.max(0.6, Math.min(5, seconds)), up = dir !== 'down';
    // 息のようなノイズの膨らみ。上へは音域が上がり、下へは下がる
    const n = ctx.createBufferSource(); n.buffer = this.kit.pink; n.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.2;
    bp.frequency.setValueAtTime(up ? 240 : 900, now); bp.frequency.exponentialRampToValueAtTime(up ? 900 : 200, now + d);
    const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(0.055, now + d * 0.45); g.gain.linearRampToValueAtTime(0, now + d);
    n.connect(bp); bp.connect(g); g.connect(L.fxDry); g.connect(L.verbIn);
    n.start(now, this.rnd() * 3); n.stop(now + d + 0.05);
    // 和音の基音を5度上（下）へ滑らせる、ごく小さな澄んだ音
    const o = ctx.createOscillator(); o.type = 'sine';
    const f = (this.params?.rootHz || 98) * 4;
    o.frequency.setValueAtTime(f, now); o.frequency.exponentialRampToValueAtTime(f * (up ? 1.4983 : 0.6674), now + d);
    const og = ctx.createGain(); og.gain.value = 0; og.gain.setValueAtTime(0, now);
    og.gain.linearRampToValueAtTime(0.012, now + d * 0.5); og.gain.linearRampToValueAtTime(0, now + d);
    o.connect(og); og.connect(L.verbIn); og.connect(L.fxDry);
    o.start(now); o.stop(now + d + 0.05);
    this.land(now + d);
  }
  land(at) {
    const ctx = this.ctx, L = this.layer; if (!L) return;
    at = at ?? ctx.currentTime;
    // 足音より重く、柔らかい着地（2歩ぶんをわずかにずらす）
    this.footstep(at); this.footstep(at + 0.045);
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(70, at); o.frequency.exponentialRampToValueAtTime(48, at + 0.2);
    const og = ctx.createGain(); og.gain.value = 0; og.gain.setValueAtTime(0, at);
    og.gain.linearRampToValueAtTime(0.05, at + 0.01); og.gain.setTargetAtTime(0, at + 0.02, 0.08);
    o.connect(og); og.connect(L.fxDry); og.connect(L.verbIn);
    o.start(at); o.stop(at + 0.7);
  }

  // 外へ・中へ ---------------------------------------------------------
  goOutside(seconds = 1.9) {
    if (this.outside || !this.params) { this.outside = true; return; }
    this.outside = true;
    const p = this.params, ctx = this.ctx, now = ctx.currentTime, d = Math.max(0.8, seconds);
    // 開けた外：残響は長く広く、持続音は遠く（暗く、小さく）
    const outP = Object.assign({}, p, {
      center: Math.max(110, p.center * 0.9), sigma: 1.0, cutoff: 480, rt: RT_MAX, predelay: 0.06,
      wet: 0.85, dry: 0.25, width: 1.0, ambientGain: 0.7,
    });
    // 遠ざかる風：ノイズの帯域を下げながら消える
    const L = this.layer;
    if (L) {
      const n = ctx.createBufferSource(); n.buffer = this.kit.pink; n.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
      bp.frequency.setValueAtTime(700, now); bp.frequency.exponentialRampToValueAtTime(160, now + d * 1.4);
      const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(0.08, now + d * 0.3); g.gain.linearRampToValueAtTime(0, now + d * 1.4);
      n.connect(bp); bp.connect(g); g.connect(L.fxDry); g.connect(L.verbIn);
      n.start(now); n.stop(now + d * 1.4 + 0.05);
    }
    this.swapLayer(outP, 'outside', d * 1.6);
  }
  goInside(seconds = 1.9) {
    if (!this.outside) return;
    this.outside = false;
    if (this.params) this.swapLayer(this.params, 'room', Math.max(0.8, seconds) * 1.6);
  }

  // 残響の測定用：乾いた単発のクリックを、いまの部屋の残響に通す
  probe() {
    const ctx = this.ctx, L = this.layer; if (!L) return;
    const at = ctx.currentTime + 0.01, buf = ctx.createBuffer(1, 64, ctx.sampleRate);
    buf.getChannelData(0)[0] = 0.5;
    const s = ctx.createBufferSource(); s.buffer = buf; s.connect(L.verbIn); s.start(at);
  }
  setAmbient(on) { this.ambientOn = on; if (this.layer) rampTo(this.layer.amb.gain, on ? this.layer.p.ambientGain : 0, this.ctx.currentTime, 0.3); }

  describe() {
    const p = this.params;
    if (!p) return null;
    const ps = this.outside ? this.layer?.p : p;
    return {
      outside: this.outside,
      section: p.section, root: `${p.rootName}（${p.rootHz.toFixed(1)}Hz を基準）`, chord: `${p.chordLabel} [${p.intervals.join(', ')}]`,
      volume: p.volume, surface: p.surface, floor: p.floor,
      rtSabine: p.rtSabine, rt: ps.rt, predelay: ps.predelay, wet: ps.wet, width: ps.width,
      center: ps.center, cutoff: ps.cutoff,
      voices: (this.layer?.voices || []).map((v) => v.f),
      stepWet: p.stepWet,
    };
  }
}

// ---------------------------------------------------------------- 実時間の管理（既定オフ。操作で開始）
let ctx = null, engine = null, on = false, volume = DEFAULT_VOLUME;
let pendingRoom = null, outsidePending = false;
const buttons = new Set();
const listeners = new Set();

function loadStore() {
  try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (s && typeof s.volume === 'number') volume = s.volume; return s; } catch (e) { return null; }
}
function saveStore() { try { localStorage.setItem(STORE_KEY, JSON.stringify({ on, volume })); } catch (e) { /* 保存できない環境 */ } }
loadStore();

function notify() {
  for (const b of buttons) {
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    const label = b.querySelector('.sound-label');
    if (label) label.textContent = on ? '音を止める' : '音を出す';
    b.title = on ? '音を止める' : '音を出す';
  }
  for (const f of listeners) { try { f(on); } catch (e) { /* */ } }
}

export async function start() {
  try {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try { ctx = new AC({ latencyHint: 'playback' }); } catch (e) { ctx = new AC(); } // 古い Safari は引数を受けない
      engine = new SoundEngine(ctx, { volume: 0 });
      if (pendingRoom) { engine.enterRoom(pendingRoom, { immediate: true }); }
      if (outsidePending) engine.goOutside(0.8);
    }
    if (ctx.state !== 'running') await ctx.resume();
    on = true;
    engine.setVolume(volume, 0.8);
    saveStore(); notify();
    return true;
  } catch (e) { console.warn('sound: start failed', e); return false; }
}
export async function stop() {
  on = false; saveStore(); notify();
  if (!ctx || !engine) return;
  engine.setVolume(0, 0.3);
  const c = ctx;
  setTimeout(() => { if (!on && c.state === 'running') c.suspend().catch(() => {}); }, 400);
}
export function toggle() { return on ? stop() : start(); }
export function isOn() { return on; }
export function onChange(f) { listeners.add(f); return () => listeners.delete(f); }
export function setVolume(v) { volume = Math.max(0, Math.min(1, +v || 0)); saveStore(); if (on && engine) engine.setVolume(volume); }
export function getVolume() { return volume; }

const live = () => on && engine && ctx && ctx.state === 'running';
export function enterRoom(room, opts) { pendingRoom = room; if (engine) engine.enterRoom(room, opts); }
export function walked(m) { if (live()) engine.walked(m); }
export function walk(m, s) { return live() ? engine.walk(m, s) : 0; }
export function hatchStart(o) { if (live()) engine.hatchStart(o); }
export function hatchEnd() { if (live()) engine.hatchEnd(); }
export function rise(dir, s) { if (live()) engine.rise(dir, s); }
export function land() { if (live()) engine.land(); }
export function goOutside(s) { outsidePending = true; if (engine) engine.goOutside(s); }
export function goInside(s) { outsidePending = false; if (engine) engine.goInside(s); }
export function describe() { return engine ? engine.describe() : (pendingRoom ? Object.assign({ outside: outsidePending }, roomParams(pendingRoom)) : null); }
export function _engine() { return engine; }

// 音のボタン
export function attachButton(btn) {
  if (!btn) return;
  buttons.add(btn);
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  notify();
}
// 前回オンだったら、最初の操作で開始する（自動再生の制限があるので、開いただけでは鳴らさない）
export function armFromStorage() {
  const s = loadStore();
  if (!s || !s.on) return;
  const go = (e) => {
    if (e && e.target && e.target.closest && e.target.closest('[data-sound-toggle]')) { cleanup(); return; } // ボタン自身の操作は toggle に任せる
    cleanup(); start();
  };
  const cleanup = () => { for (const t of ['pointerdown', 'keydown', 'touchend']) window.removeEventListener(t, go, true); };
  for (const t of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(t, go, true);
}

// ページが裏に回ったら一時停止、戻ったら再開
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) { if (ctx.state === 'running') ctx.suspend().catch(() => {}); }
    else if (on) ctx.resume().catch(() => {});
  });
}

// ---------------------------------------------------------------- 書き出し（確認用）
// script: [[秒, 'enterRoom', room, opts], [秒, 'walk', m, s], ...]。ambient:false で持続音を消す（残響の測定用）
export async function renderOffline(script, { duration = 10, sampleRate = 48000, volume = DEFAULT_VOLUME, ambient = true } = {}) {
  const oc = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
  const eng = new SoundEngine(oc, { volume, ambient });
  const evs = [...script].sort((a, b) => a[0] - b[0]);
  const quantum = 128 / sampleRate;
  const describes = [];
  // t=0 の命令はすぐ実行、それ以外は suspend で時刻を合わせる
  for (const ev of evs.filter((e) => e[0] <= 0)) { eng[ev[1]](...ev.slice(2)); }
  const groups = new Map();
  for (const ev of evs.filter((e) => e[0] > 0)) {
    const k = Math.round(ev[0] / quantum);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(ev);
  }
  for (const [k, list] of groups) {
    oc.suspend(k * quantum).then(() => {
      for (const ev of list) { eng[ev[1]](...ev.slice(2)); if (ev[1] === 'enterRoom') describes.push(eng.describe()); }
      oc.resume();
    });
  }
  if (evs.length && evs[0][1] === 'enterRoom') describes.unshift(eng.describe());
  const buf = await oc.startRendering();
  return { buffer: buf, describes };
}
