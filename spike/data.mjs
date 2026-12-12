// 検証用データの読み込み。
// data/budget.json（正式データ）があればそれを使い、なければ暫定データに仮の内訳を足して使う。
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(here, '..', 'data');

// 仮の値（検証用）。財務省資料で確認したものではない。
// 「社会保障関係費以外の一般歳出」310,998億円を主要経費らしい10区分に仮に分けたもの。
const PROVISIONAL_OTHERS = [
  { name: '防衛関係費', value: 90000 },
  { name: 'その他の事項経費', value: 65598 },
  { name: '公共事業関係費', value: 61000 },
  { name: '文教及び科学振興費', value: 56000 },
  { name: '食料安定供給関係費', value: 12700 },
  { name: '予備費', value: 10000 },
  { name: 'エネルギー対策費', value: 8300 },
  { name: '経済協力費', value: 5100 },
  { name: '中小企業対策費', value: 1700 },
  { name: '恩給関係費', value: 600 },
]; // 合計 310,998
// 社会保障関係費の仮の7内訳（合計 390,559）。
const PROVISIONAL_SOCIAL = [
  { name: '年金給付費', value: 136000 },
  { name: '医療給付費', value: 124000 },
  { name: '生活扶助等社会福祉費', value: 46000 },
  { name: '介護給付費', value: 38000 },
  { name: '少子化対策費', value: 40000 },
  { name: '保健衛生対策費', value: 5059 },
  { name: '雇用労災対策費', value: 1500 },
];

export const CLIMAX = ['地方交付税交付金等', '国債費', '社会保障関係費'];

function sum(a) { return a.reduce((s, d) => s + d.value, 0); }

export function loadBudget({ forceProvisional = false } = {}) {
  const official = join(DATA_DIR, 'budget.json');
  if (!forceProvisional && existsSync(official)) {
    const j = JSON.parse(readFileSync(official, 'utf8'));
    return { source: 'data/budget.json（正式データ）', provisional: false, tree: toTree(j), notes: [] };
  }
  const j = JSON.parse(readFileSync(join(DATA_DIR, 'budget.provisional.json'), 'utf8'));
  const notes = [];
  const children = [];
  for (const c of j.children) {
    if (c.name.startsWith('社会保障関係費以外')) {
      if (sum(PROVISIONAL_OTHERS) !== c.value) throw new Error('仮の内訳の合計が合わない');
      for (const o of PROVISIONAL_OTHERS) children.push({ ...o, provisional: true });
      notes.push(`「${c.name}」${c.value.toLocaleString()}億円を仮の10区分に分けた（値は仮）`);
    } else if (c.name === '社会保障関係費' && !c.children) {
      if (sum(PROVISIONAL_SOCIAL) !== c.value) throw new Error('社会保障の仮内訳の合計が合わない');
      children.push({ name: c.name, value: c.value, children: PROVISIONAL_SOCIAL.map((d) => ({ ...d, provisional: true })) });
      notes.push('社会保障関係費の7内訳は仮の値');
    } else {
      children.push({ name: c.name, value: c.value, ...(c.children ? { children: c.children.map((d) => ({ name: d.name, value: d.value })) } : {}) });
    }
  }
  return {
    source: 'data/budget.provisional.json ＋ 仮の内訳',
    provisional: true,
    tree: { name: j.fiscal_year, unit: j.unit, value: j.total, children },
    notes,
  };
}

// 正式データの形が暫定データと同じ（name/value/children、単位は億円）と想定した変換。
function toTree(j) {
  const walk = (n) => ({ name: n.name, value: n.value, ...(n.children?.length ? { children: n.children.map(walk) } : {}) });
  return { name: j.title ?? j.fiscal_year ?? j.name ?? 'budget', unit: j.unit ?? '億円', value: j.total ?? j.value, children: j.children.map(walk) };
}

// 語りの順：小さい区分から大きい区分へ。終盤は CLIMAX の順。
export function narrativeOrder(tree) {
  const rest = tree.children.filter((c) => !CLIMAX.includes(c.name)).sort((a, b) => a.value - b.value).map((c) => c.name);
  return [...rest, ...CLIMAX.filter((n) => tree.children.some((c) => c.name === n))];
}
