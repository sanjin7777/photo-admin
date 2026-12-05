/**
 * 金额显示与解析（**真金白银**，单位分）。
 *
 * 为什么不复用 utils/labels.ts 的 points()：
 *   那个函数明确写着「站点已整体去货币化，后台一律以积分呈现」，输出的是积分不是钱。
 *   KOL 商务的金额是品牌打给公司的钱、公司抽成后付给达人的钱，
 *   混用积分格式会让人以为是站内虚拟货币，对账时非常危险。
 *
 * 为什么不复用 shared 里的积分转换：
 *   积分换算规则（多少积分抵多少元）属于摄影会业务，KOL 这边不应该受它影响；
 *   这里只做「分 → 元字符串」与「元字符串 → 分」，规则独立。
 */

const CNY = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * 带币种符号的金额：`¥1,234.56`。
 * null/undefined 显示为 `—`（不是 `¥0.00`）：没填和填了 0 是两回事。
 */
export function money(cent: number | null | undefined): string {
  if (cent === null || cent === undefined || Number.isNaN(cent)) return '—';
  return `¥${CNY.format(cent / 100)}`;
}

/** 不带符号的金额，用于表头已写「金额(元)」的列，避免每行重复 ¥ 干扰对齐 */
export function moneyPlain(cent: number | null | undefined): string {
  if (cent === null || cent === undefined || Number.isNaN(cent)) return '—';
  return CNY.format(cent / 100);
}

/**
 * 元字符串 → 分。
 *
 * 用「字符串位移」而不是 `Number(x) * 100`：`19.99 * 100` 在 IEEE754 下是 1998.9999999999998，
 * `Math.round` 虽然能救回来，但同一套代码里只要有人忘了 round 就会差一分钱。
 * 这里直接按小数点切分，最多保留两位小数，第三位起直接丢弃（财务口径不四舍五入到分以下）。
 */
export function parseMoneyToCent(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim().replace(/[¥,\s]/g, '');
  if (!raw) return null;
  if (!/^-?\d+(\.\d{0,2})?$/.test(raw)) return null;
  const negative = raw.startsWith('-');
  const body = negative ? raw.slice(1) : raw;
  const [intPart, fracPart = ''] = body.split('.');
  const cents = Number(intPart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isFinite(cents)) return null;
  return negative ? -cents : cents;
}

/** 万分比 → 百分比文案：3000 → `30%`，2550 → `25.5%`，null → `未设置` */
export function bpsText(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return '未设置';
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}
