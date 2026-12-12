// walk-in-treemap 順路の2案と、推奨案（A）のショット・字幕の定義
//
// 秒数は手で書かない。部屋と動作（止まる・見回す）だけを書き、秒数は lib.mjs が
// recommended.json の座標から計算する。字幕とショットは「出来事」（入室・停止・暗転など）に
// 結びつけ、そこからの相対秒で置く。経路が変わっても字幕がずれにくい。
//
// 出来事のキー：
//   start / end / reveal          冒頭 / 終わり / 種明かしの開始
//   run:<部屋ID>                  暗転明け（または冒頭）の区間の始まり
//   enter:<部屋ID>                戸口を通った時刻（区間の最初の部屋は区間の始まり）
//   stop:<部屋ID> / halt:<部屋ID> 途中で止まった時刻 / 区間の終わりで止まった時刻
//   peek:<部屋ID>                 戸口の前で止まり、その部屋をのぞき始めた時刻
//   mark:<名前>                   動作に付けた印（動作の始まり）
//   dip:<n>                       n 回目の暗転の開始
//   reveal:<n>                    種明かしの n 番目の区間の開始

// 種明かし（notes/reveal.md 6.1節。R4 の余韻は最低6秒、ここでは10秒）
export const REVEAL = [
  ['R0 間（足音が止まる）', 2.5],
  ['R1 浮上 1.6→20m', 3.5],
  ['R2 俯瞰へ（斜めから模型のように。順路の線を描く）', 9.0],
  ['R2h 一拍', 0.4],
  ['R3 平面化（ラベルが出る）', 2.6],
  ['R4 余韻（表題 20.5秒〜）', 10.0],
  ['終わりの画面（出典）', 4.0],
];

const hold = (seconds, extra = {}) => ({ type: 'hold', seconds, ...extra });
const mark = (name) => ({ type: 'hold', seconds: 0, mark: name });
const turn = (yaw, pitch = 0, extra = {}) => ({ type: 'turn', yaw, pitch, ...extra });

// 役割：pass＝通り抜け、stop＝立ち止まる、peek＝戸口越しに見せるだけ、end＝終点（種明かしへ）
// stopAt があれば止まってから先へ進む。endAt があればそこで止まり、次は暗転。
export const PLANS = {
  A: {
    id: 'A', title: '大広間に時間を使う',
    summary: '小部屋は冒頭の一続きだけで見せ、残りの時間を大広間に使う。大広間は「前室で圧縮 → 入って止まって見渡す」をくり返し、最大の社会保障関係費にいちばん長くいる。',
    fadeIn: 1.5,
    visits: [
      { room: '中小企業対策費', role: 'pass', pre: [hold(6), mark('walk1')] },
      { room: '経済協力費', role: 'pass' },
      { room: 'エネルギー対策費/エネルギー対策特別会計電源開発促進勘定へ繰入', role: 'pass' },
      { room: 'エネルギー対策費/エネルギー対策特別会計エネルギー需給勘定へ繰入', role: 'pass' },
      { room: '予備費', role: 'stop', endAt: 'center', actions: [hold(4, { mark: 'scale' }), turn(35, 0, { mark: 'onkyu' }), hold(4)] },
      { room: '防衛関係費/防衛装備庁', role: 'pass', dipBefore: true, pre: [hold(1)] },
      { room: '防衛関係費/防衛本省', role: 'peek', actions: [hold(5)] },
      { room: '地方交付税交付金等/地方特例交付金', role: 'pass', dipBefore: true, pre: [hold(1)] },
      { room: '地方交付税交付金等/地方交付税交付金', role: 'stop', endAt: { along: 0.1 }, actions: [hold(8)] },
      { room: '国債費/利子及割引料', role: 'pass', dipBefore: true, pre: [hold(2)] },
      { room: '国債費/債務償還費', role: 'stop', endAt: { along: 0.35 }, actions: [hold(2), turn(40, 0, { mark: 'kokusai-pan' }), hold(4)] },
      { room: '社会保障関係費/保健衛生対策費', role: 'pass', dipBefore: true, pre: [hold(3)] },
      { room: '社会保障関係費/少子化対策費', role: 'stop', stopAt: { rel: [0.5, 0.1] }, actions: [hold(1), turn(-70, 0, { mark: 'shakai-look' }), hold(5), mark('shakai-back')] },
      { room: '社会保障関係費/介護給付費', role: 'end', endPoint: { rel: [0.45, 0.5] }, faceTarget: 'whole' },
    ],
    reveal: REVEAL,

    // ショット（改訂版）。from/to は出来事のキー
    shots: [
      { id: 'S01', act: 1, from: 'start', to: 'mark:walk1', place: '中小企業対策費（7.6m×2.2m。高い壁に挟まれた細い部屋）',
        camera: '黒から1.5秒でフェードイン。目線の高さでフィックス。正面は経済協力費への戸口',
        aim: '説明の前に、狭く閉じた場所に置く（圧縮）。最初の感覚を「狭い」にする' },
      { id: 'S02', act: 1, from: 'mark:walk1', to: 'enter:予備費', place: '中小企業対策費 → 経済協力費 → エネルギー対策費の2室（電源開発促進勘定へ繰入 → エネルギー需給勘定へ繰入）',
        camera: '連続。小部屋は戸口と曲がり角が続くので、ほぼ全区間が0.8m/s（平均0.86m/s）。部屋ごとに曲がる',
        aim: '部屋がひと回りずつ大きくなる。順路が「小さい順」だと体で気づかせる' },
      { id: 'S03', act: 1, from: 'enter:予備費', to: 'dip:1', place: '予備費（11.7m×9.0m。ちょうど1兆円）。南東の隅に恩給関係費のくぼみ',
        camera: '部屋の中央まで歩いて止まる → 4秒そのまま → 右へ35°パン（12°/s）してくぼみを見る → 4秒',
        aim: '縮尺の規則を一度だけ渡す。1兆円＝10m四方が以後の物差しになる。部屋にならない小さな区分は「くぼみ」だと見せる' },
      { id: 'S04', act: 2, from: 'run:防衛関係費/防衛装備庁', to: 'dip:2', place: '防衛装備庁（16.7m×5.4m）→ 防衛本省（16.7m×48.5m）への戸口',
        camera: '暗転明け、財務省側の戸口に立って1秒。西へ歩き、北へ曲がって防衛本省の戸口の中心で止まる。5秒、戸口越しに奥の壁（約48m先）を見る',
        aim: '戸口越しに見せるだけの部屋。9兆円の部屋は、ひと目で奥まで届かない。1兆円との差を、入らずに見せる（低い壁が1.1mなら「区画の境に立って奥を見る」画になる）' },
      { id: 'S05', act: 2, from: 'run:地方交付税交付金等/地方特例交付金', to: 'dip:3', place: '地方特例交付金（18.9m×4.3m の前室）→ 地方交付税交付金（18.9m×106.3m）',
        camera: '暗転明け1秒。奥行き4.3mの前室を西へ抜け、南へ曲がって広間へ。約10m入って止まり、8秒、長い部屋の奥を見通す',
        aim: '高い壁の戸口と細い前室で圧縮し、長い広間で解放する。ここから先が別格だと知らせる' },
      { id: 'S06', act: 3, from: 'run:国債費/利子及割引料', to: 'enter:国債費/債務償還費', place: '利子及割引料（26.5m×49.2m）',
        camera: '暗転明け、地方交付税交付金側の戸口に立って2秒。西へ一定の速さで横切る（約31m、カットなし）。正面の低い壁の向こうに債務償還費',
        aim: '同じ速さで歩けば、かかった時間が広さになる。途中で何も起こさない（空きの長さも情報）' },
      { id: 'S07', act: 3, from: 'enter:国債費/債務償還費', to: 'dip:4', place: '債務償還費（37.1m×49.2m）',
        camera: '低い壁の戸口を抜けて約13m進み、止まる → 2秒 → 右へ40°パン（北西の奥、社会保障関係費への戸口の方向）→ 4秒',
        aim: '国債費の区画全体（63.6m×49.2m）を、低い壁越しに見渡す。奥の隅まではまだ遠い' },
      { id: 'S08', act: 3, from: 'run:社会保障関係費/保健衛生対策費', to: 'enter:社会保障関係費/少子化対策費', place: '保健衛生対策費（3.1m×12.1m）。債務償還費との境の高い壁の戸口から',
        camera: '暗転明け、高い壁の戸口に立って3秒。0.8m/sで細い部屋へ入り、北へ。右手（東）は低い壁で、その向こうに社会保障関係費の区画全体',
        aim: '最後の圧縮と解放。高い壁の戸口をくぐって幅3.1mの細い部屋に入った瞬間、低い壁の向こうに最大の区画が開ける' },
      { id: 'S09', act: 3, from: 'enter:社会保障関係費/少子化対策費', to: 'mark:shakai-back', place: '少子化対策費（29.2m×12.1m）の中ほど',
        camera: '東へ歩いて中ほどで止まる → 1秒 → 左へ70°（北）向きを変える → 5秒、医療給付費と年金給付費の奥（約55m先の壁）まで見通す',
        aim: '区画の奥行きを、止まって確かめる。内訳の大きな2部屋が、低い壁の向こうに重なって見える' },
      { id: 'S10', act: 3, from: 'mark:shakai-back', to: 'reveal', place: '少子化対策費 → 介護給付費（31.3m×12.1m）',
        camera: '東へ向き直り（約7秒）、一定の速さで歩く。進む向きの先が全体の中心。介護給付費の中ほどで止まる',
        aim: '最大の区画に、いちばん長くいる。歩き終えたとき「いちばん大きかった」と体が覚えている' },
      { id: 'S11', act: 4, from: 'reveal:0', to: 'reveal:2', place: '介護給付費の中ほど → 真上へ',
        camera: '止まって2.5秒（足音が止まる）→ 水平を見たまま 1.6m→12m へ浮上（4秒）',
        aim: '溜め。壁の上に出て、ほかの部屋の壁が地平まで並ぶ' },
      { id: 'S12', act: 4, from: 'reveal:2', to: 'reveal:4', place: '全体の中心の真上へ',
        camera: '俯角を倒しながら中心の真上へ（7秒）。歩いた順路を床に線で描く。真上で1秒止める（迷路の模型）',
        aim: '歩いた部屋が、隣り合う区画として並んで見えてくる。歩かなかった小部屋の多さも、ここで初めて見える' },
      { id: 'S13', act: 4, from: 'reveal:4', to: 'reveal:6', place: '全体の真上',
        camera: '画角を絞って平面化（3.5秒）→ 正射へ切り替えて静止。費目名と金額が順路の順に出る。表題は種明かし開始の20.5秒後',
        aim: '3Dの空間が、見慣れた2Dのツリーマップに変わる。驚きを味わう時間' },
      { id: 'S14', act: 4, from: 'reveal:6', to: 'end', place: '—', camera: '暗転して終わりの画面', aim: '出典を示して閉じる' },
    ],

    // 字幕（推奨案のみ）。refs は文中の金額に順に対応する budget.json のノード
    subtitles: [
      { id: 'T01', at: 'start', off: 1.6, dur: 3.5, text: '国の予算の中を、歩きます。', refs: [] },
      { id: 'T02', at: 'start', off: 5.5, dur: 3.5, text: '中小企業対策費。1,700億円。', refs: ['中小企業対策費'] },
      { id: 'T03', at: 'enter:経済協力費', off: 0.6, dur: 3.2, text: '経済協力費、5,108億円。', refs: ['経済協力費'] },
      { id: 'T04', at: 'enter:エネルギー対策費/エネルギー対策特別会計電源開発促進勘定へ繰入', off: 0.6, dur: 3.5, text: 'エネルギー対策費、8,001億円。', refs: ['エネルギー対策費'] },
      { id: 'T05', at: 'enter:予備費', off: 0.6, dur: 3.5, text: '予備費。1.0兆円。', refs: ['予備費'] },
      { id: 'T06', at: 'mark:scale', off: 0.3, dur: 4.0, text: '床は、100平方メートル。', refs: [],
        derived: { kind: 'scale' } },
      { id: 'T07', at: 'mark:onkyu', off: 0.6, dur: 4.0, text: '隅のくぼみは、恩給関係費。493億円。', refs: ['恩給関係費'] },
      { id: 'T08', at: 'peek:防衛関係費/防衛本省', off: 0.8, dur: 3.6, text: '防衛関係費、9.0兆円。', refs: ['防衛関係費'] },
      { id: 'T09', at: 'halt:地方交付税交付金等/地方交付税交付金', off: 0.5, dur: 3.5, text: '地方交付税交付金等、20.9兆円。', refs: ['地方交付税交付金等'] },
      { id: 'T10', at: 'halt:地方交付税交付金等/地方交付税交付金', off: 4.4, dur: 3.4, text: '奥の壁まで、およそ100メートル。', refs: [],
        derived: { kind: 'distance-to-far-wall', room: '地方交付税交付金等/地方交付税交付金', min: 85, max: 115 } },
      { id: 'T11', at: 'run:国債費/利子及割引料', off: 0.6, dur: 3.5, text: '国債費、31.3兆円。', refs: ['国債費'] },
      { id: 'T12', at: 'run:国債費/利子及割引料', off: 4.6, dur: 3.5, text: 'その利子の部屋。13.0兆円。', refs: ['国債費/利子及割引料'] },
      { id: 'T13', at: 'enter:国債費/債務償還費', off: 1.0, dur: 3.6, text: '返済の部屋、債務償還費。18.2兆円。', refs: ['国債費/債務償還費'] },
      { id: 'T14', at: 'run:社会保障関係費/保健衛生対策費', off: 0.6, dur: 3.8, text: '社会保障関係費、39.1兆円。', refs: ['社会保障関係費'] },
      { id: 'T15', at: 'enter:社会保障関係費/少子化対策費', off: 2.0, dur: 3.5, text: '予算のおよそ3分の1です。', refs: [],
        derived: { kind: 'share', of: '社会保障関係費', min: 0.30, max: 0.36 } },
      { id: 'T16', at: 'mark:shakai-look', off: 2.5, dur: 3.6, text: '手前は医療給付費、12.7兆円。', refs: ['社会保障関係費/医療給付費'] },
      { id: 'T17', at: 'mark:shakai-look', off: 6.5, dur: 3.6, text: 'その奥は年金給付費、13.9兆円。', refs: ['社会保障関係費/年金給付費'] },
      { id: 'T18', at: 'reveal:5', off: 4.0, dur: 5.0, text: '歩いてきた部屋は、すべてこの一枚の中にありました。', refs: [] },
    ],
    endCard: { id: 'END', at: 'reveal:6', off: 0.3, dur: 3.5, text: '令和8年度 一般会計歳出（当初予算）122.3兆円　出典：財務省', refs: ['総額'] },
  },

  B: {
    id: 'B', title: '小部屋の多さを見せる',
    summary: '小部屋をたくさん通り（冒頭の一続き＋戸口が一直線に並ぶ省庁の部屋）、大広間は戸口越しと短い歩きで見せる。暗転が多く、テンポが速い。',
    fadeIn: 1.5,
    visits: [
      { room: '中小企業対策費', role: 'pass', pre: [hold(4)] },
      { room: '経済協力費', role: 'pass' },
      { room: 'エネルギー対策費/エネルギー対策特別会計電源開発促進勘定へ繰入', role: 'pass' },
      { room: 'エネルギー対策費/エネルギー対策特別会計エネルギー需給勘定へ繰入', role: 'pass' },
      { room: '予備費', role: 'stop', stopAt: 'center', actions: [hold(3, { mark: 'scale' }), turn(35, 0, { mark: 'onkyu' }), hold(3)] },
      { room: '食料安定供給関係費/食料自給力確保対策費等', role: 'pass' },
      { room: '食料安定供給関係費/国内食料供給対策費等', role: 'pass' },
      { room: '文教及び科学振興費/科学技術振興費', role: 'peek', actions: [hold(3)] },
      // 戸口が一直線に並ぶ「その他の事項経費」の省庁の部屋（6つの戸口が x=108.5m にそろう）
      { room: 'その他の事項経費/文部科学省', role: 'pass', dipBefore: true, pre: [hold(4)] },
      { room: 'その他の事項経費/農林水産省', role: 'pass' },
      { room: 'その他の事項経費/厚生労働省', role: 'pass' },
      { room: 'その他の事項経費/総務省', role: 'pass' },
      { room: 'その他の事項経費/裁判所', role: 'pass' },
      { room: 'その他の事項経費/外務省', role: 'pass' },
      { room: 'その他の事項経費/デジタル庁', role: 'stop', endAt: 'center', actions: [hold(2)] },
      { room: '防衛関係費/防衛装備庁', role: 'pass', dipBefore: true, pre: [hold(1)] },
      { room: '防衛関係費/防衛本省', role: 'peek', actions: [hold(3)] },
      { room: '地方交付税交付金等/地方特例交付金', role: 'pass', dipBefore: true, pre: [hold(1)] },
      { room: '地方交付税交付金等/地方交付税交付金', role: 'peek', actions: [hold(4)] },
      { room: '国債費/利子及割引料', role: 'stop', dipBefore: true, pre: [hold(1)], endAt: { along: 0.25 }, actions: [hold(3)] },
      { room: '社会保障関係費/保健衛生対策費', role: 'pass', dipBefore: true, pre: [hold(1)] },
      { room: '社会保障関係費/少子化対策費', role: 'pass' },
      { room: '社会保障関係費/介護給付費', role: 'end', endPoint: { rel: [0.45, 0.5] }, faceTarget: 'whole' },
    ],
    reveal: REVEAL,
  },
};

export const RECOMMENDED = 'A';
