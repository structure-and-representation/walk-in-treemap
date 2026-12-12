// 金額の書式（字幕・壁面・床・種明かしのラベルで共通。decisions.md）。
// 入力は億円。1兆円（10,000億円）以上は「39.1兆円」（小数1桁）、未満は「4,930億円」。
export function formatYen(oku) {
  if (!Number.isFinite(oku)) return '—';
  const sign = oku < 0 ? '−' : '';
  const v = Math.abs(oku);
  // 9,999.5億円以上は四捨五入で「1.0兆円」側に入れる（「10,000億円」と書かない）
  if (Math.round(v) >= 10000) return `${sign}${(v / 10000).toFixed(1)}兆円`;
  return `${sign}${Math.round(v).toLocaleString('en-US')}億円`;
}
