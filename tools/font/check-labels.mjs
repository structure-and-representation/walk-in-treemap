// 3D空間に実際に出す文字列が、すべてフォントに入っているか確かめる（入っていないと troika が外部の CDN へ取りに行く）。
// 場面モデルを作り、docs/flat/js/text/layout.js が決めた全ラベルの文字列と、費目名・金額の書式を調べる。
// 使い方: node tools/font/check-labels.mjs   （足りない文字があれば exit 1）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { buildSceneModel } = await import(resolve(root, 'docs/flat/js/model.js'));
const { layoutLabels } = await import(resolve(root, 'docs/flat/js/text/layout.js'));
const { formatYen } = await import(resolve(root, 'docs/lib/format.js'));
const { FONT_CHARS } = await import(resolve(root, 'docs/flat/js/text/metrics.js'));

const data = JSON.parse(readFileSync(resolve(root, 'data/budget.json'), 'utf8'));
const model = buildSceneModel(data);
const { labels } = layoutLabels(model);
const strings = new Set(labels.flatMap((l) => l.parts.map((p) => p.text)));
// 配置されなかった費目も含め、全費目の名前と金額、検算用の代表値
const walk = (n) => { strings.add(n.name); strings.add(formatYen(n.value)); (n.children ?? []).forEach(walk); };
data.children.forEach(walk);
for (const v of [0, 1, 9999, 10000, 123456789, -5, NaN]) strings.add(formatYen(v));

const have = new Set(FONT_CHARS);
const missing = new Map();
for (const s of strings) for (const ch of s) if (ch !== '\n' && !have.has(ch)) missing.set(ch, [...(missing.get(ch) ?? []), s]);
console.log(`font:check (ラベル) ${labels.length} 個のラベル、${strings.size} 種類の文字列を確認、不足 ${missing.size} 文字 ${[...missing.keys()].join('')}`);
for (const [ch, ss] of missing) console.log(`  U+${ch.codePointAt(0).toString(16)} '${ch}' ← ${ss[0]}`);
process.exit(missing.size ? 1 : 0);
