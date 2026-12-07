/**
 * 对外展示用的枚举中文文案。
 *
 * 为什么放在 shared：后端错误提示（如状态迁移失败）和前端列表渲染都需要，
 * 各写一份必然漂移，最后就会在界面上漏出 `REFUND_PENDING` 这种英文枚举。
 *
 * 这里只做「枚举 → 中文」，不含颜色；颜色属于前端展示层，在 apps/admin 里维护。
 */
import { KOL_PLATFORMS } from './enums';

export const STATUS_LABELS: Readonly<Record<string, string>> = {
  /* 场次状态 */
  DRAFT: '草稿',
  PUBLISHED: '已发布',
  REGISTRATION_OPEN: '报名中',
  REGISTRATION_CLOSED: '报名截止',
  ONGOING: '进行中',
  FINISHED: '已结束',
  CANCELLED: '已取消',

  /* 报名状态（WAITLISTED / OFFERED 为候补时代的历史数据，仍可能出现在旧记录里） */
  WAITLISTED: '候补中',
  OFFERED: '待确认递补',
  PENDING_PAYMENT: '待支付',
  CONFIRMED: '已确认',
  REFUND_PENDING: '退款中',
  CHECKED_IN: '已签到',
  COMPLETED: '已完成',

  /* 退款单 */
  REQUESTED: '待审核',
  APPROVED: '已通过',
  REFUNDING: '退款处理中',
  REJECTED: '已驳回',

  /* 支付状态 */
  NOT_REQUIRED: '无需支付',
  UNPAID: '待线下支付',
  PAID: '已收款',
  REFUNDED: '已退款',
  EXPIRED: '已失效',

  /* 报名来源 */
  ONLINE: '线上报名',
  MANUAL: '线下录入',

  /* 投票 */
  OPEN: '进行中',
  CLOSED: '已截止',

  /* 优惠券：类型与状态 */
  DISCOUNT: '折扣券',
  AMOUNT: '立减券',
  UNUSED: '未使用',
  USED: '已使用',

  /* 会员等级 / 可见性 */
  NONE: '普通用户',
  VIP: 'VIP',
  SVIP: 'SVIP',
  PUBLIC: '公开',

  /* 后台角色 */
  MODEL: '模特',
  OPERATOR: '运营',
  FINANCE: '财务',
  ADMIN: '管理员',
  // 运维账号仅在数据层保留，界面统一显示「管理员」，不暴露更高层级角色的存在
  SUPER_ADMIN: '管理员',

  /* 用户 / 会员状态 */
  ACTIVE: '正常',
  FROZEN: '已冻结',
  PENDING: '待审核',
  GRANTED: '已授权',
  REVOKED: '已撤销',

  /* 余额流水方向 */
  IN: '入账',
  OUT: '扣减',
  FREEZE: '冻结',
  UNFREEZE: '解冻',

  /* 余额业务类型 */
  SETTLE: '结算扣款',
  CREDIT: '调账入账',
  DEBIT: '调账扣减',
  REFUND: '退款',

  /* 审计动作 */
  LOGIN: '登录',
  LOGOUT: '登出',
  MEMBERSHIP_GRANT: '授予会员',
  MEMBERSHIP_REVOKE: '撤销会员',
  BALANCE_ADJUST: '积分调账',
  REFUND_REVIEW: '退款审核',
  REFUND_SETTLE: '线下退款完成',
  REGISTRATION_STATUS_CHANGE: '报名状态变更',
  REGISTRATION_MANUAL_CREATE: '后台录入报名',
  REGISTRATION_SESSION_SWITCH: '更换时间段',
  EVENT_STATUS_CHANGE: '场次状态变更',
  VOTE_CONFIG_CHANGE: '投票配置变更',
  VOTE_RESULT_PUBLISH: '投票结果发布',
  DATA_EXPORT: '数据导出',
  MEMBER_IMPORT: '会员批量导入',
  USER_CREATE: '创建用户',
  USER_UPDATE: '修改用户',
  USER_PASSWORD_RESET: '重置密码',
  USER_PASSWORD_CHANGE: '修改密码',
  MODEL_PROFILE_UPSERT: '维护模特资料',
  SCENE_UPSERT: '维护场景库',
  SCENE_DELETE: '删除场景',
  INVITE_CODE_CREATE: '生成邀请码',
  INVITE_CODE_REVOKE: '作废邀请码',
  COUPON_ISSUE: '发放优惠券',
  COUPON_REVOKE: '作废优惠券',
  USER_ACCOUNT_DELETE: '注销账号',
  SESSION_AVOID_RULE_UPSERT: '设置回避名单',
  SESSION_AVOID_RULE_REVOKE: '解除回避名单',

  /* KOL 商务 */
  KOL_BRAND_UPSERT: '维护品牌',
  KOL_BRAND_DELETE: '删除品牌',
  KOL_PROFILE_UPSERT: '维护达人档案',
  KOL_PROFILE_DELETE: '删除达人档案',
  KOL_ORDER_UPSERT: '新建或修改商单',
  KOL_ORDER_STATUS_CHANGE: '商单状态变更',
  KOL_SETTLEMENT_CREATE: '生成结算批次',
  KOL_SETTLEMENT_STATUS_CHANGE: '结算状态变更',
  KOL_ORDER_LINKS: '维护发布链接',
  KOL_ORDER_IMPORT: '批量导入商单',
  KOL_SETTLEMENT_VOUCHER: '上传结算凭证',
  KOL_TEMPLATE_UPSERT: '维护商单模板',
  KOL_TEMPLATE_DELETE: '删除商单模板',
  KOL_ORDER_COMMENT_ADD: '新增商单沟通记录',
  KOL_ORDER_COMMENT_DELETE: '删除商单沟通记录',
  KOL_PROMOTION_ADD: '新增付费推广',
  KOL_PROMOTION_DELETE: '删除付费推广',
  KOL_RECEIPT_SETTLE: '登记品牌回款',
  KOL_TODO_UPSERT: '维护待办',
  KOL_TODO_DELETE: '删除待办',
  KOL_ASSET_UPSERT: '维护资产',
  KOL_ASSET_DELETE: '删除资产',
  /** 商单状态（COMPLETED / CANCELLED 与报名共用同一批文案，此处只补新增的） */
  DELIVERED: '已交付',
  IN_PROGRESS: '进行中',
  PAUSED: '已暂停',
  /** 回款状态：这里的 RECEIVED 与「已收款」不是一回事（后者是 C 端订单收款） */
  RECEIVED: '已回款',
  PARTIAL: '部分回款',
  WAIVED: '免收',

  /* 余额流水 biz_type（DDL 实际值，补齐以免界面漏英文） */
  REGISTRATION: '报名扣款',
  MANUAL_ADJUST: '人工调账',
  BONUS: '赠送积分',

  /* 导入行状态 */
  OK: '可导入',
  WARN: '有提示',
  ERROR: '不可导入',

  /* 社交平台 */
  DOUYIN: '抖音',
  XIAOHONGSHU: '小红书',
  BILIBILI: 'B站',
  WEIBO: '微博',
  INSTAGRAM: 'Instagram',
  OTHER: '其他',
};

/** 取中文文案；未登记的枚举原样返回，方便发现遗漏 */
export function labelOf(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return STATUS_LABELS[key] ?? key;
}

/**
 * 优惠券状态单独成表：REVOKED 在会员语境是「已撤销」，在券语境是「已作废」，
 * 共用一个 key 会二选一丢语义。
 */
export const COUPON_STATUS_LABELS: Readonly<Record<string, string>> = {
  UNUSED: '未使用',
  USED: '已使用',
  EXPIRED: '已过期',
  REVOKED: '已作废',
};

export function couponStatusLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return COUPON_STATUS_LABELS[key] ?? key;
}

/* ---------------- KOL 商务 ----------------
 * 结算状态与商单类型都单独成表，理由同 COUPON_STATUS_LABELS：
 * 「PAID」在余额流水里是「已收款」，在结算批次里必须是「已打款」；
 * 「PAID」在商单**类型**里又是「纯付费」。三处同一个 key 三个含义，共用必错。
 */
export const KOL_SETTLEMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: '待确认',
  CONFIRMED: '已确认',
  PAID: '已打款',
  VOID: '已作废',
};

export function kolSettlementStatusLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return KOL_SETTLEMENT_STATUS_LABELS[key] ?? labelOf(key);
}

export const KOL_ORDER_TYPE_LABELS: Readonly<Record<string, string>> = {
  PAID: '付费',
  PAID_PRODUCT: '费用+产品',
  EXCHANGE: '置换',
  DIRECT: '直发',
  ECARD: '电子卡',
};

export function kolOrderTypeLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return KOL_ORDER_TYPE_LABELS[key] ?? key;
}

export const KOL_SETTLE_MODE_LABELS: Readonly<Record<string, string>> = {
  PERSONAL: '个人',
  COMPANY: '公司',
};

export function kolSettleModeLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return KOL_SETTLE_MODE_LABELS[key] ?? key;
}

/** 品牌回款状态的完整文案：`STATUS_LABELS` 里那几条是给流水用的简写 */
export const KOL_RECEIPT_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING: '待回款',
  PARTIAL: '部分回款',
  RECEIVED: '已回款',
  WAIVED: '免收',
};

export function kolReceiptStatusLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return KOL_RECEIPT_STATUS_LABELS[key] ?? key;
}

export const KOL_TODO_PRIORITY_LABELS: Readonly<Record<string, string>> = {
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
};

export function kolTodoPriorityLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return KOL_TODO_PRIORITY_LABELS[key] ?? key;
}

export const KOL_ASSET_SALE_LABELS: Readonly<Record<string, string>> = {
  KEEP: '自留',
  SOLD: '已售',
};

export function kolAssetSaleLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return KOL_ASSET_SALE_LABELS[key] ?? key;
}

/** 日历事件的三种来源：接单日 / 交稿日 / 待办截止 */
export const KOL_CALENDAR_KIND_LABELS: Readonly<Record<string, string>> = {
  ACCEPT: '接单',
  SUBMIT: '交稿',
  TODO: '待办',
};

/**
 * 投放平台的中文名。
 *
 * 与 `KOL_PLATFORMS` 一一对应。后台的下拉、CSV 导出、导入预检的报错文案都读这里，
 * 避免同一个平台在三处各写一份中文名，将来加平台要改三个地方。
 */
export const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  XIAOHONGSHU: '小红书',
  DOUYIN: '抖音',
  BILIBILI: 'B站',
  WEIBO: '微博',
  INSTAGRAM: 'Instagram',
  OTHER: '其他',
};

export function platformLabel(key: string | null | undefined): string {
  if (key == null || key === '') return '—';
  return PLATFORM_LABELS[key] ?? key;
}

/** 平台别名：接口只收代码，但人填 Excel / 复制粘贴时写的永远是中文或口语缩写 */
const PLATFORM_ALIASES: Readonly<Record<string, string>> = {
  小红书: 'XIAOHONGSHU',
  红书: 'XIAOHONGSHU',
  薯: 'XIAOHONGSHU',
  XHS: 'XIAOHONGSHU',
  xhs: 'XIAOHONGSHU',
  抖音: 'DOUYIN',
  DY: 'DOUYIN',
  抖: 'DOUYIN',
  b站: 'BILIBILI',
  B站: 'BILIBILI',
  BILI: 'BILIBILI',
  bilibili: 'BILIBILI',
  微博: 'WEIBO',
  WB: 'WEIBO',
  weibo: 'WEIBO',
  ins: 'INSTAGRAM',
  INS: 'INSTAGRAM',
  instagram: 'INSTAGRAM',
  其他: 'OTHER',
  other: 'OTHER',
};

/**
 * 把用户写的平台串认成平台代码。
 *
 * 认不出返回 null —— 调用方必须当错误处理，**不能猜一个默认值**：
 * 猜成「其他」会让统计彻底失真，而且用户不会发现。
 */
export function parsePlatform(input: string | null | undefined): string | null {
  if (input == null) return null;
  const text = input.trim();
  if (text === '') return null;
  if ((KOL_PLATFORMS as readonly string[]).includes(text)) return text;
  const upper = text.toUpperCase();
  if ((KOL_PLATFORMS as readonly string[]).includes(upper)) return upper;
  return PLATFORM_ALIASES[text] ?? PLATFORM_ALIASES[upper] ?? null;
}

/**
 * 解析一串平台（逗号/顿号/斜杠/空格分隔）。
 *
 * 返回 `codes` 与 `unknown` 两半：unknown 不是被静默丢掉，而是交给调用方
 * 变成一条校验错误，让用户在预检阶段就改掉。
 */
export function parsePlatforms(text: string | null | undefined): { codes: string[]; unknown: string[] } {
  if (text == null) return { codes: [], unknown: [] };
  const codes: string[] = [];
  const unknown: string[] = [];
  for (const token of text.split(/[,，、/;；\s]+/)) {
    const trimmed = token.trim();
    if (trimmed === '') continue;
    const code = parsePlatform(trimmed);
    if (code == null) {
      if (!unknown.includes(trimmed)) unknown.push(trimmed);
    } else if (!codes.includes(code)) {
      codes.push(code);
    }
  }
  return { codes: codes.slice(0, 10), unknown };
}

/** 把枚举数组拼成中文，如 ['ADMIN','OPERATOR'] → 管理员 / 运营 */
export function labelsOf(keys: readonly string[] | null | undefined): string {
  if (!keys?.length) return '—';
  return keys.map(labelOf).join(' / ');
}
