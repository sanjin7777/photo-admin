/**
 * KOL 商务的纯计算原语（无 IO、无框架依赖）。
 *
 * 为什么单独成文件：分成算法是这条业务里唯一「算错了要赔钱」的地方，
 * 抽出来才能让 `scripts/verify.mjs` 直接喂数据断言，而不必起服务、连库。
 * 服务端与后台都用同一份实现，避免两边各算一次再对不上。
 */
import { KOL_COMMISSION_BPS_MAX } from './enums';

/** 一次分成拆分的三个金额（分） */
export interface KolSplit {
  grossCent: number;
  commissionCent: number;
  netCent: number;
}

/**
 * 把「品牌支付总额 + 分成比例」拆成 总额 / 抽成 / 净额。
 *
 * 实现上刻意只做一个乘法：先算抽成，**净额用减法得出**。
 * 如果两个金额各自 `Math.round(gross * ratio)` 与 `Math.round(gross * (1 - ratio))`，
 * 四舍五入方向不同会差 1 分，`commission + net === gross` 这条恒等式就破了，
 * 对账时永远有一分钱找不到出处。减法保证恒等成立，代价是抽成取整误差全落在净额上——
 * 这是**故意**选的：公司少拿一分钱，比账上凭空多出或少掉一分钱好解释。
 *
 * @param grossCent     品牌支付总额（分），非负整数
 * @param commissionBps 分成比例（万分比 0..10000），非负整数
 */
export function splitCommission(grossCent: number, commissionBps: number): KolSplit {
  const gross = Math.max(0, Math.round(grossCent));
  const bps = Math.min(KOL_COMMISSION_BPS_MAX, Math.max(0, Math.round(commissionBps)));
  const commissionCent = Math.round((gross * bps) / KOL_COMMISSION_BPS_MAX);
  return { grossCent: gross, commissionCent, netCent: gross - commissionCent };
}

/**
 * 批次汇总：**逐单求和**，不是拿总额重新乘一次比例。
 *
 * 不同单的分成比例可能不同（品牌返点不一样），对总额算一次比例必然错。
 */
export function sumSplits(list: readonly KolSplit[]): KolSplit {
  return list.reduce<KolSplit>(
    (acc, s) => ({
      grossCent: acc.grossCent + s.grossCent,
      commissionCent: acc.commissionCent + s.commissionCent,
      netCent: acc.netCent + s.netCent,
    }),
    { grossCent: 0, commissionCent: 0, netCent: 0 },
  );
}

/** 万分比 → 展示用百分比文本，如 3000 → `30%`、2550 → `25.5%`、0 → `0%` */
export function commissionPercentText(bps: number | null | undefined): string {
  if (bps == null) return '未设置';
  const pct = Math.round((bps / KOL_COMMISSION_BPS_MAX) * 1000) / 10;
  return `${Number.isInteger(pct) ? pct.toFixed(0) : pct}%`;
}

/**
 * 百分比文本 → 万分比，供表单回填。
 * 只接受 0..100 内最多两位小数（如 `25.5`），非法输入返回 null 由调用方报错。
 */
export function parseCommissionPercent(input: string | number | null | undefined): number | null {
  if (input == null || input === '') return null;
  const num = typeof input === 'number' ? input : Number(String(input).trim());
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  return Math.round((num / 100) * KOL_COMMISSION_BPS_MAX);
}

/**
 * 单号生成：`KOL-YYYY-0001` / 结算 `JS-YYYY-MM-K001`。
 *
 * 序号由调用方从库里查当日/当月的最大值 +1 后传入，这里只负责补零与拼接；
 * 唯一性由数据库的 `uk_kol_order_no` / `uk_kol_settle_no` 兜底——
 * 并发下两笔同时拿到同一个序号时，靠唯一键报错让用户重试，比加锁简单可靠。
 */
export function kolOrderNo(year: number, seq: number): string {
  return `KOL-${year}-${String(seq).padStart(4, '0')}`;
}

export function kolSettleNo(year: number, month: number, seq: number): string {
  return `JS-${year}-${String(month).padStart(2, '0')}-K${String(seq).padStart(3, '0')}`;
}

/** 总额与净额已知时反推抽成（只在回填历史数据时用；正常路径一律走 splitCommission） */
export function commissionOfKnownNet(grossCent: number, netCent: number): number {
  return Math.max(0, Math.round(grossCent) - Math.round(netCent));
}
