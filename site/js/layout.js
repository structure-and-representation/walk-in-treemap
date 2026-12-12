// レイアウト: 階層データを受け取り、各ノードの矩形（m単位）を返す。
// 別の分割アルゴリズムに差し替えるときは、同じ形の戻り値を返す関数に置き換えればよい。
//
// 入力: { children: [{ name, value, children? }] }（value は葉の値が使われる。単位は呼び出し側で areaPerUnit に反映）
// 出力: { width, height, nodes }
//   nodes[i] = { id, name, path, depth, parent, children, isLeaf, section,
//                value, x0, y0, x1, y1 }
//   - 矩形は m 単位。x は右、y は下（2Dツリーマップと同じ向き）。
//   - 面積 = value * areaPerUnit。余白（padding）は取らない（壁は境界線上に中心を置く）。
//   - section は 1階層目の何番目か（データの並び順。ルートは -1）。
import { hierarchy, treemap, treemapSquarify } from 'd3-hierarchy';

export function layoutTreemap(data, { areaPerUnit, aspect = 1, tile = treemapSquarify } = {}) {
  const root = hierarchy(data, (d) => (d.children && d.children.length ? d.children : null))
    // 値は葉だけから積み上げる（途中のノードの value は使わない）
    .sum((d) => (d.children && d.children.length ? 0 : Math.max(0, d.value || 0)))
    .sort((a, b) => b.value - a.value);

  const totalArea = root.value * areaPerUnit;
  const width = Math.sqrt(totalArea * aspect);
  const height = totalArea / width;

  treemap().tile(tile).size([width, height]).paddingInner(0).paddingOuter(0).round(false)(root);

  const sectionOf = (n) => {
    const top = n.ancestors().find((a) => a.depth === 1);
    return top ? data.children.indexOf(top.data) : -1;
  };

  const all = root.descendants();
  const ids = new Map(all.map((n, i) => [n, i]));
  const nodes = all.map((n) => ({
    id: ids.get(n),
    name: n.depth === 0 ? (data.name || '全体') : n.data.name,
    path: n.ancestors().reverse().slice(1).map((a) => a.data.name),
    depth: n.depth,
    parent: n.parent ? ids.get(n.parent) : null,
    children: n.children ? n.children.map((c) => ids.get(c)) : [],
    isLeaf: !n.children,
    section: sectionOf(n),
    value: n.value,
    x0: n.x0, y0: n.y0, x1: n.x1, y1: n.y1,
  }));
  return { width, height, nodes };
}
