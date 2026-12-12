// 作品の3D空間に出す文字を集める。
// 使い方: node tools/font/collect-chars.mjs [--out FILE] [データ.json] [追加の文字ファイル...]
//   既定の入力: data/budget.json（title と、すべての name）、tools/font/extra-chars.txt
//   JSON は title・name の文字列だけを対象にする（出典URLや注記は3D空間に出さないので含めない）。
//   JSON 以外のファイルは全文を対象にする。
// 常に含める基本セット: ASCII、全角数字、ひらがな、カタカナ、よく使う記号、金額まわり（兆億万千百円）。
//   → 文言を少し足しても作り直さずに済む。足りなければ font:check が失敗する。
// 出力（標準出力 or --out）: 文字を Unicode 順に並べた1行（改行なし）。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

const args = process.argv.slice(2);
let outFile = null;
const inputs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out') outFile = args[++i];
  else inputs.push(args[i]);
}
if (!inputs.length) inputs.push(resolve(root, 'data/budget.json'), resolve(here, 'extra-chars.txt'));

const set = new Set();
const addStr = (s) => { for (const ch of String(s)) if (ch !== '\n' && ch !== '\r') set.add(ch); };
const range = (a, b) => { for (let c = a; c <= b; c++) set.add(String.fromCodePoint(c)); };

// 基本セット
range(0x20, 0x7e);            // ASCII
range(0xff10, 0xff19);        // 全角数字
range(0x3041, 0x3096);        // ひらがな
range(0x30a1, 0x30fa);        // カタカナ
addStr('、。，．・：；？！ー―‐／～〜…‘’“”（）［］｛｝「」『』【】＋－×÷＝＜＞％＃＆＊＠※〒→←↑↓°′″　');
addStr('兆億万千百円年度');     // 金額まわり
addStr('−—');                  // format.js が使う（負の符号 U+2212、非数 U+2014）

// 予算データ：title と name だけ
const walk = (n) => {
  if (Array.isArray(n)) return n.forEach(walk);
  if (!n || typeof n !== 'object') return;
  if (typeof n.title === 'string') addStr(n.title);
  if (typeof n.name === 'string') addStr(n.name);
  for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v);
};
for (const f of inputs) {
  const text = readFileSync(f, 'utf8');
  if (f.endsWith('.json')) walk(JSON.parse(text)); else addStr(text);
}

const out = [...set].sort((a, b) => a.codePointAt(0) - b.codePointAt(0)).join('');
if (outFile) writeFileSync(outFile, out); else process.stdout.write(out);
process.stderr.write(`chars: ${[...set].length}\n`);
