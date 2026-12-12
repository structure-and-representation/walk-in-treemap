// 予算データの読み込み。形は { unit, children: [{ name, value, children? }] } だけに依存する。
export async function loadBudget(url = new URL('../data/budget.json', import.meta.url)) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`データを読み込めません: ${url} (${res.status})`);
  const data = await res.json();
  if (!Array.isArray(data.children) || data.children.length === 0) {
    throw new Error('データに children がありません');
  }
  return data;
}
