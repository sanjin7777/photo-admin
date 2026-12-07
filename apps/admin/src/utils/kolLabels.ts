/**
 * KOL 商务分区的徽章与枚举文案。
 *
 * 为什么不放进 utils/labels.ts：
 *   那份文件被摄影会各页共用，verify.mjs 也在按文件名与内容做断言
 *   （尤其「每个审计动作都必须有中文标签」那一条）。
 *   KOL 是独立业务分区，自己的枚举自己维护，改动互不影响，边界更清楚。
 *
 * 注意：这里的 `PAID` 与摄影会余额流水的 `PAID` 不是一回事 ——
 *   那颗是「已收款」（用户付钱进来），这颗是「已打款」（公司付钱给达人）。
 *   shared 里也因此分成了两张表（STATUS_LABELS / KOL_SETTLEMENT_STATUS_LABELS）。
 */
export interface Badge {
  label: string;
  cls: string;
}

const FALLBACK: Badge = { label: '未知', cls: 'bg-slate-100 text-slate-500' };

export const KOL_ORDER_STATUS: Record<string, Badge> = {
  IN_PROGRESS: { label: '进行中', cls: 'bg-blue-50 text-blue-700' },
  DELIVERED: { label: '已交付', cls: 'bg-amber-50 text-amber-700' },
  COMPLETED: { label: '已完成', cls: 'bg-emerald-50 text-emerald-700' },
  CANCELLED: { label: '已取消', cls: 'bg-slate-100 text-slate-500' },
};

export const KOL_ORDER_TYPE: Record<string, Badge> = {
  PAID: { label: '付费', cls: 'bg-blue-50 text-blue-700' },
  PAID_PRODUCT: { label: '费用+产品', cls: 'bg-indigo-50 text-indigo-700' },
  EXCHANGE: { label: '置换', cls: 'bg-purple-50 text-purple-700' },
  DIRECT: { label: '直发', cls: 'bg-cyan-50 text-cyan-700' },
  ECARD: { label: '电子卡', cls: 'bg-teal-50 text-teal-700' },
};

export const KOL_SETTLEMENT_STATUS: Record<string, Badge> = {
  DRAFT: { label: '待确认', cls: 'bg-slate-100 text-slate-600' },
  CONFIRMED: { label: '已确认', cls: 'bg-blue-50 text-blue-700' },
  PAID: { label: '已打款', cls: 'bg-emerald-50 text-emerald-700' },
  VOID: { label: '已作废', cls: 'bg-slate-100 text-slate-400 line-through' },
};

export const KOL_PROFILE_STATUS: Record<string, Badge> = {
  ACTIVE: { label: '合作中', cls: 'bg-emerald-50 text-emerald-700' },
  PAUSED: { label: '已暂停', cls: 'bg-slate-100 text-slate-500' },
};

export const KOL_SETTLE_MODE: Record<string, string> = {
  PERSONAL: '个人',
  COMPANY: '公司',
};

/** 品牌回款状态：与「结算 PAID=已打款」不同义，别混用 */
export const KOL_RECEIPT_STATUS: Record<string, Badge> = {
  PENDING: { label: '未回款', cls: 'bg-rose-50 text-rose-700' },
  PARTIAL: { label: '部分回款', cls: 'bg-amber-50 text-amber-700' },
  RECEIVED: { label: '已回款', cls: 'bg-emerald-50 text-emerald-700' },
  WAIVED: { label: '免收', cls: 'bg-slate-100 text-slate-500' },
};

export const KOL_TODO_PRIORITY: Record<string, Badge> = {
  HIGH: { label: '高', cls: 'bg-rose-50 text-rose-700' },
  MEDIUM: { label: '中', cls: 'bg-amber-50 text-amber-700' },
  LOW: { label: '低', cls: 'bg-slate-100 text-slate-600' },
};

export const KOL_ASSET_SALE: Record<string, Badge> = {
  KEEP: { label: '保留', cls: 'bg-blue-50 text-blue-700' },
  SOLD: { label: '已售', cls: 'bg-emerald-50 text-emerald-700' },
};

/** 日历上三种事件来源的配色（与图例一致） */
export const KOL_CALENDAR_KIND: Record<string, Badge> = {
  ACCEPT: { label: '接单日', cls: 'bg-emerald-50 text-emerald-700' },
  SUBMIT: { label: '交稿日', cls: 'bg-amber-50 text-amber-700' },
  TODO: { label: '待办', cls: 'bg-blue-50 text-blue-700' },
};

export function kolBadge(table: Record<string, Badge>, key: string | null | undefined): Badge {
  if (!key) return FALLBACK;
  return table[key] ?? { label: key, cls: FALLBACK.cls };
}

export function settleModeText(mode: string | null | undefined): string {
  return (mode && KOL_SETTLE_MODE[mode]) || '—';
}

/** 平台代码数组 → 中文串：`小红书 / 抖音` */
export function platformsText(list: readonly string[] | null | undefined, dict: Record<string, string>): string {
  if (!list?.length) return '—';
  return list.map((p) => dict[p] ?? p).join(' / ');
}

/** 社交账号数组 → 一行摘要：`小红书:xx · 抖音:yy` */
export function socialsText(
  list: readonly { platform: string; account: string }[] | null | undefined,
  dict: Record<string, string>,
): string {
  if (!list?.length) return '—';
  return list.map((s) => `${dict[s.platform] ?? s.platform}:${s.account}`).join(' · ');
}
