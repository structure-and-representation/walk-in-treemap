// 予算データの読み込みと検算（R001-09）。
// 正本は リポジトリ直下の data/budget.json。docs/data/budget.json はその写し（手順は docs/README.md）。
// 形: { title, unit: '億円', total, sources, children: [{ name, value, source?, children? }] }
import { EXPECTED_TOTAL_OKU } from './config.js';

export async function loadBudget(url = new URL('../../data/budget.json', import.meta.url)) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`データを読み込めません: ${url} (${res.status})`);
  const data = await res.json();
  return { data, checks: checkBudget(data) };
}

/**
 * 検算。致命的なもの（形が違う・負の値・経路の重複）は errors。
 * 総額が想定と違う、葉の合計が丸めで説明できないほど違う、などは warnings（コンソールに警告）。
 * 億円単位の丸めで説明できる差（内訳の合計と親の値の差、各葉 ±0.5億円以内）と値0の費目は notes（情報として1行）。
 * 戻り値は __wit.state().data からも読める。
 */
export function checkBudget(data) {
  const errors = [], warnings = [], notes = [];
  if (!Array.isArray(data.children) || !data.children.length) errors.push('children がない');
  if (data.unit && data.unit !== '億円') warnings.push(`想定外の単位: ${data.unit}（億円として扱う）`);
  const paths = new Set(), names = new Map(), zeros = [];
  let leafSum = 0, topSum = 0, leaves = 0;
  const walk = (n, parent) => {
    const path = parent ? `${parent}/${n.name}` : n.name;
    if (paths.has(path)) errors.push(`経路が重複: ${path}`);
    paths.add(path);
    names.set(n.name, [...(names.get(n.name) ?? []), path]);
    if (!(typeof n.value === 'number') || n.value < 0) errors.push(`値が不正: ${path} = ${n.value}`);
    const kids = n.children ?? [];
    if (kids.length) {
      const s = kids.reduce((a, k) => a + (k.value || 0), 0);
      if (Math.abs(s - n.value) > 0.5) (Math.abs(s - n.value) <= kids.length * 0.5 + 0.5 ? notes : warnings).push(`${path}: 値 ${n.value} と内訳の合計 ${s} の差 ${n.value - s}`);
      kids.forEach((k) => walk(k, path));
    } else {
      leaves++; leafSum += n.value || 0;
      if (n.value === 0) zeros.push(path);
    }
  };
  for (const c of data.children ?? []) { topSum += c.value || 0; walk(c, null); }
  if (zeros.length) notes.push(`値が0の費目 ${zeros.length} 件（部屋にしない）: ${zeros.join('、')}`);
  const dupNames = [...names].filter(([, p]) => p.length > 1).map(([n, p]) => ({ name: n, paths: p }));
  if (data.total !== EXPECTED_TOTAL_OKU) warnings.push(`total が ${data.total}（想定 ${EXPECTED_TOTAL_OKU}）`);
  if (topSum !== data.total) (Math.abs(topSum - data.total) <= (data.children?.length ?? 0) * 0.5 ? notes : warnings).push(`1階層目の合計 ${topSum} と total ${data.total} の差 ${data.total - topSum}`);
  if (leafSum !== data.total) (Math.abs(leafSum - data.total) <= leaves * 0.5 ? notes : warnings).push(`葉の合計 ${leafSum} と total ${data.total} の差 ${data.total - leafSum}（${((data.total - leafSum) * 0.01).toFixed(2)}㎡ぶん。床の面積は葉の合計で決まる）`);
  return {
    ok: errors.length === 0, errors, warnings, notes,
    total: data.total, topSum, leafSum, sections: data.children?.length ?? 0, leaves,
    zeros, duplicateNames: dupNames,
  };
}
