// 使い方: node tools/collect-chars.mjs [--jis1] 入力ファイル... > chars.txt
//  入力: .json は全ての文字列値を、それ以外は全文を対象にする。
//  常に含める基本セット: ASCII、全角数字、ひらがな、カタカナ、よく使う記号。
//  --jis1: JIS第1水準漢字(2,965字)も含める（あとから文言を足しても豆腐にならない保険）。
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const withJis1 = args.includes('--jis1');
const files = args.filter((a) => !a.startsWith('--'));

const set = new Set();
const addStr = (s) => { for (const ch of s) if (ch !== '\n' && ch !== '\r') set.add(ch); };
const range = (a, b) => { for (let c = a; c <= b; c++) set.add(String.fromCodePoint(c)); };

// 基本セット
range(0x20, 0x7e);            // ASCII
range(0xff10, 0xff19);        // 全角数字
range(0x3041, 0x3096);        // ひらがな
range(0x30a1, 0x30fa);        // カタカナ
addStr('、。，．・：；？！ー―‐／～〜…‘’“”（）［］｛｝「」『』【】＋－×÷＝＜＞％＃＆＊＠※〒→←↑↓°′″　');
addStr('兆億万千百円年度');     // 金額まわり

// 入力ファイル
const walk = (v) => {
  if (typeof v === 'string') addStr(v);
  else if (Array.isArray(v)) v.forEach(walk);
  else if (v && typeof v === 'object') Object.values(v).forEach(walk);
};
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  if (f.endsWith('.json')) walk(JSON.parse(text)); else addStr(text);
}

// JIS第1水準（Shift_JIS 0x889F-0x9872）
if (withJis1) {
  const dec = new TextDecoder('shift_jis');
  for (let lead = 0x88; lead <= 0x98; lead++) {
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (trail === 0x7f) continue;
      const code = (lead << 8) | trail;
      if (code < 0x889f || code > 0x9872) continue;
      const ch = dec.decode(new Uint8Array([lead, trail]));
      if (ch.length === 1 && ch !== '�') set.add(ch);
    }
  }
}

const out = [...set].sort((a, b) => a.codePointAt(0) - b.codePointAt(0)).join('');
process.stdout.write(out);
process.stderr.write(`chars: ${[...set].length}\n`);
