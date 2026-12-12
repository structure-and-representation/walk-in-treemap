// 費目名の改行：意味の切れ目（文節）で折る。three にも DOM にも依存しない（Node でも動く）。
//
// troika-three-text は禁則・文節の折り返しをしない（字単位で折るだけ）ので、改行位置は自分で決めて '\n' を入れて渡す。
// Intl.Segmenter は実行環境の ICU に依存して結果が変わるので使わず、
//   1. 今の予算データの費目名は、切れ目を手で決めた表 PHRASES（下）で引く
//   2. 表にない名前（データを差し替えたとき）は、接尾の字（費・金・等・省…）と「・」、カタカナの境目で切る
// 文節の途中では折らない。1つの文節が行の幅に入らないときだけ、最後の手段として字の途中で折る（呼ぶ側が判断する）。

// 文節の表。「|」が切れ目。表の名前は、予算データの費目名と一字一句同じにする（違うと fallback の規則に落ちる）。
// 方針：「〜費」「〜金」で終わる塊を後ろに寄せ（行末に助詞や「等」だけが残らないように）、
//       「・」は行末に残す（行頭に「・」が来ない）。「等」は直前の塊につける。
const PHRASE_TABLE = `
社会保障|関係費
年金|給付費
医療|給付費
介護|給付費
少子化|対策費
生活扶助等|社会福祉費
保健衛生|対策費
雇用労災|対策費
文教及び|科学振興費
義務教育費|国庫負担金
科学技術|振興費
文教|施設費
教育振興|助成費
育英|事業費
債務|償還費
利子及|割引料
国債|事務取扱費
恩給|関係費
文官等|恩給費
旧軍人|遺族等|恩給費
恩給|支給|事務費
遺族及び|留守家族等|援護費
地方|交付税|交付金等
地方|交付税|交付金
地方|特例|交付金
防衛|関係費
地方|防衛局
防衛|装備庁
公共事業|関係費
治山治水|対策|事業費
道路整備|事業費
港湾空港鉄道等|整備事業費
住宅都市環境|整備事業費
公園水道|廃棄物処理等|施設整備費
農林水産|基盤整備|事業費
社会資本|総合整備|事業費
災害復旧等|事業費
経済|協力費
中小企業|対策費
エネルギー|対策費
国際原子力機関|分担金等
核不拡散・|核セキュリティ|関連業務等
国立研究開発法人|日本原子力|研究開発機構|運営費交付金
エネルギー対策|特別会計|エネルギー需給勘定|へ繰入
エネルギー対策|特別会計|電源開発促進勘定|へ繰入
エネルギー対策|特別会計|原子力損害賠償|支援勘定|へ繰入
食料安定供給|関係費
国内食料供給|対策費等
食料自給力|確保対策費等
知的財産保護・|活用推進費
動植物防疫|対策費等
食料供給|確保対策費
輸入安定化|促進対策費
国際戦略|対策費
農林水産物・|食品輸出|促進対策費
食品産業|海外展開等|促進対策費
食品アクセス|確保対策費
食品産業|発展対策費
農業・|食品産業|強化対策費
食品等|取引適正化|対策費
食品安全・|消費者信頼|確保対策費等
農林水産業|環境負荷低減|推進費
食品産業|環境負荷低減|対策費
多面的機能|発揮促進|対策費
食育|推進費
食文化保護・|継承対策費
消費者|行動変容|促進費
農山漁村|活性化|対策費
森林整備・|保全費等
林業|振興対策費
林産物供給等|振興対策費
森林整備・|林業等|振興対策費
水産資源|管理対策費等
水産業|振興対策費等
漁村活性化|対策費
水産業|強化対策費
その他の|事項経費
内閣府|所管
外務省|所管
財務省|所管
文部科学省|所管
厚生労働省|所管
経済産業省|所管
会計検査院
デジタル庁
`;

const TABLE = new Map();
for (const line of PHRASE_TABLE.split('\n')) {
  const s = line.trim();
  if (!s) continue;
  const parts = s.split('|');
  TABLE.set(parts.join(''), parts);
}

const KATAKANA = /[ァ-ヺー]/;
/** 表にない名前を文節に分ける（規則）。「費・金・等・省・庁・局・院・府・料」の後ろと「・」の後ろ、カタカナの前後で切る。 */
function phrasesByRule(name) {
  const chars = [...name];
  const out = [];
  let cur = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i], next = chars[i + 1];
    cur += c;
    const endsWord = '費金等省庁局院府料'.includes(c) && next !== undefined && !'費金等'.includes(next);
    const dot = c === '・';
    const kataEdge = next !== undefined && KATAKANA.test(c) !== KATAKANA.test(next);
    if (next !== undefined && (endsWord || dot || kataEdge)) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
}

/** 名前を文節の列にする。 */
export function phrasesOf(name) {
  return TABLE.get(name) ?? phrasesByRule(name);
}

/**
 * 名前を k 行に折る候補を、行の幅が最も揃う順に返す（k = 1 から maxLines まで。同じ行数は1つ）。
 * widthOf(str) は文字列の幅（em）。文節の途中では折らない。
 * 戻り値：[{ lines: ['…', …], width: 最長の行の幅 }]。k が文節の数より多いときは作らない。
 */
export function lineOptions(name, widthOf, maxLines = 4) {
  const ph = phrasesOf(name);
  const n = ph.length;
  const w = ph.map(widthOf);
  const out = [];
  for (let k = 1; k <= Math.min(maxLines, n); k++) {
    // 文節 i..j-1 を1行にする。最長の行の幅を最小にし、同点なら各行の幅の2乗和が小さい方（揃っている方）
    const best = Array.from({ length: k + 1 }, () => Array(n + 1).fill(null));
    best[0][0] = { max: 0, sq: 0, cut: [] };
    for (let l = 1; l <= k; l++) {
      for (let j = l; j <= n; j++) {
        let pick = null;
        for (let i = l - 1; i < j; i++) {
          const prev = best[l - 1][i];
          if (!prev) continue;
          const width = w.slice(i, j).reduce((s, x) => s + x, 0);
          const cand = { max: Math.max(prev.max, width), sq: prev.sq + width * width, cut: [...prev.cut, i] };
          if (!pick || cand.max < pick.max - 1e-9 || (Math.abs(cand.max - pick.max) < 1e-9 && cand.sq < pick.sq)) pick = cand;
        }
        best[l][j] = pick;
      }
    }
    const r = best[k][n];
    if (!r) continue;
    const cuts = [...r.cut, n];
    const lines = [];
    for (let i = 0; i < k; i++) lines.push(ph.slice(cuts[i], cuts[i + 1]).join(''));
    out.push({ lines, width: r.max });
  }
  return out;
}

/** 最後の手段：幅 maxEm に入らない行を、字の途中で折る（文節を無視して均等に）。 */
export function charWrap(line, widthOf, maxEm) {
  const chars = [...line];
  const lines = [];
  let cur = '';
  for (const c of chars) {
    if (cur && widthOf(cur + c) > maxEm) { lines.push(cur); cur = ''; }
    cur += c;
  }
  if (cur) lines.push(cur);
  return lines;
}
