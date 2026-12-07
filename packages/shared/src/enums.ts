import { labelOf } from './labels';

/**
 * 全部业务状态机枚举与合法迁移表（对应方案 §4.4）。
 *
 * 约束：状态只能由服务端在事务内按迁移表推进；接口不接受前端传入的目标状态；
 * 非法迁移抛 ILLEGAL_TRANSITION（409）；每次迁移写一条 audit_logs。
 */
import { AppError, BIZ_CODES } from './errors';

export type TransitionMap<S extends string> = Readonly<Record<S, readonly S[]>>;

export function canTransition<S extends string>(map: TransitionMap<S>, from: S, to: S): boolean {
  return (map[from] ?? []).includes(to);
}

export function assertTransition<S extends string>(map: TransitionMap<S>, from: S, to: S): void {
  if (!canTransition(map, from, to)) {
    // 用中文标签而不是原始枚举，否则界面上会冒出「不允许从 REFUND_PENDING 迁移到 REFUND_PENDING」
    throw new AppError(BIZ_CODES.ILLEGAL_TRANSITION, `当前状态为「${labelOf(from)}」，不能变更为「${labelOf(to)}」`, { from, to });
  }
}

/* ---------------- 场次 ---------------- */
export const EVENT_STATUSES = [
  'DRAFT',
  'PUBLISHED',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
  'ONGOING',
  'FINISHED',
  'CANCELLED',
] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const EVENT_TRANSITIONS: TransitionMap<EventStatus> = {
  /** 后台「发布」直接进入可报名状态；报名窗口由 registration_open_at / close_at 另行把关 */
  DRAFT: ['PUBLISHED', 'REGISTRATION_OPEN', 'CANCELLED'],
  PUBLISHED: ['REGISTRATION_OPEN', 'CANCELLED'],
  REGISTRATION_OPEN: ['REGISTRATION_CLOSED', 'CANCELLED'],
  REGISTRATION_CLOSED: ['ONGOING', 'CANCELLED'],
  ONGOING: ['FINISHED'],
  FINISHED: [],
  /** 已取消可以恢复：按报名窗口回到「报名中」或「已发布」 */
  CANCELLED: ['PUBLISHED', 'REGISTRATION_OPEN'],
};

/* ---------------- 优惠券 ---------------- */
/** DISCOUNT = 折扣券（按折扣率），AMOUNT = 立减券（固定金额） */
export const COUPON_TYPES = ['DISCOUNT', 'AMOUNT'] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

/** EXPIRED 不入库：读取时按 expires_at 动态判定 */
export const COUPON_STATUSES = ['UNUSED', 'USED', 'EXPIRED', 'REVOKED'] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

/* ---------------- 报名 ---------------- */
/**
 * WAITLISTED / OFFERED / EXPIRED 为候补时代的历史状态：
 * 候补已下线，不再产生新记录，但存量行仍需被展示与取消，故枚举保留。
 */
export const REGISTRATION_STATUSES = [
  'WAITLISTED',
  'OFFERED',
  'EXPIRED',
  'PENDING_PAYMENT',
  'CONFIRMED',
  'REFUND_PENDING',
  'REFUNDED',
  'CHECKED_IN',
  'COMPLETED',
  'CANCELLED',
] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

export const REGISTRATION_TRANSITIONS: TransitionMap<RegistrationStatus> = {
  /** 历史状态：只能走向终态，不再进入任何活跃流程 */
  WAITLISTED: ['EXPIRED', 'CANCELLED'],
  OFFERED: ['EXPIRED', 'CANCELLED'],
  EXPIRED: [],
  /**
   * 待支付：非会员线上登记后的初始态——名额已占、但钱还没收。
   * 运营确认收款后才转 CONFIRMED；用户/运营也可在收款前直接取消（无资金可退）。
   * 不允许直接签到：没付款的人不能凭「待支付」入场。
   */
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['REFUND_PENDING', 'CHECKED_IN', 'CANCELLED'],
  /** 审核拒绝时回到 CONFIRMED（报名仍然有效） */
  REFUND_PENDING: ['REFUNDED', 'CONFIRMED'],
  REFUNDED: [],
  CHECKED_IN: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
};

/* ---------------- 退款单 ---------------- */
export const REFUND_STATUSES = ['REQUESTED', 'APPROVED', 'REFUNDING', 'REFUNDED', 'REJECTED'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** REFUNDING 与余额回充在同一事务内完成，不持久化悬挂中间态 */
export const REFUND_TRANSITIONS: TransitionMap<RefundStatus> = {
  REQUESTED: ['APPROVED', 'REJECTED'],
  APPROVED: ['REFUNDING', 'REJECTED'],
  REFUNDING: ['REFUNDED'],
  REFUNDED: [],
  REJECTED: [],
};

/* ---------------- 会员 ---------------- */
export const MEMBERSHIP_STATUSES = ['ACTIVE', 'EXPIRED', 'REVOKED'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const MEMBERSHIP_TRANSITIONS: TransitionMap<MembershipStatus> = {
  ACTIVE: ['EXPIRED', 'REVOKED'],
  EXPIRED: [],
  REVOKED: [],
};

/* ---------------- 投票活动 ---------------- */
export const VOTE_CAMPAIGN_STATUSES = ['DRAFT', 'OPEN', 'CLOSED', 'PUBLISHED'] as const;
export type VoteCampaignStatus = (typeof VOTE_CAMPAIGN_STATUSES)[number];

export const VOTE_CAMPAIGN_TRANSITIONS: TransitionMap<VoteCampaignStatus> = {
  DRAFT: ['OPEN'],
  OPEN: ['CLOSED'],
  CLOSED: ['PUBLISHED'],
  PUBLISHED: [],
};

/* ---------------- 余额流水 ---------------- */
export const BALANCE_TXN_DIRECTIONS = ['IN', 'OUT', 'FREEZE', 'UNFREEZE'] as const;
export type BalanceTxnDirection = (typeof BALANCE_TXN_DIRECTIONS)[number];

export const BALANCE_BIZ_TYPES = ['REGISTRATION', 'REFUND', 'MANUAL_ADJUST', 'BONUS'] as const;
export type BalanceBizType = (typeof BALANCE_BIZ_TYPES)[number];

/** 账本 append-only：仅 INSERT，禁止 UPDATE/DELETE */
export const LEDGER_WRITABLE = false as const;

/* ---------------- 审计动作 ---------------- */
export const AUDIT_ACTIONS = [
  'LOGIN',
  'LOGOUT',
  'MEMBERSHIP_GRANT',
  'MEMBERSHIP_REVOKE',
  'BALANCE_ADJUST',
  'REFUND_REVIEW',
  /** 线下退款实际完成：补记经办人与时间（非会员退款的对账痕迹） */
  'REFUND_SETTLE',
  'REGISTRATION_STATUS_CHANGE',
  /** 后台手动录入线下报名 */
  'REGISTRATION_MANUAL_CREATE',
  /**
   * 同场次内更换时间段（用户自助 / 后台代改）。
   * 刻意与 REGISTRATION_STATUS_CHANGE 分开：改时段不动状态、不动金额，
   * 混在一起会让「谁动了钱」和「谁挪了位置」在同一条流水里分不开。
   */
  'REGISTRATION_SESSION_SWITCH',
  'EVENT_STATUS_CHANGE',
  'VOTE_CONFIG_CHANGE',
  'VOTE_RESULT_PUBLISH',
  'DATA_EXPORT',
  /** Excel 批量导入会员 */
  'MEMBER_IMPORT',
  /** 后台创建单个用户 */
  'USER_CREATE',
  /** 后台新增/修改用户资料 */
  'USER_UPDATE',
  /** 后台重置用户密码（仅管理员/运维账号） */
  'USER_PASSWORD_RESET',
  /** 用户本人修改密码（含导入账号首次登录强制改密） */
  'USER_PASSWORD_CHANGE',
  /** 模特资料维护 */
  'MODEL_PROFILE_UPSERT',
  /** 场景库：新增/修改 与 删除（点4） */
  'SCENE_UPSERT',
  'SCENE_DELETE',
  /** 注册邀请码：生成 / 作废 */
  'INVITE_CODE_CREATE',
  'INVITE_CODE_REVOKE',
  /** 优惠券：发放 / 作废 */
  'COUPON_ISSUE',
  'COUPON_REVOKE',
  /** 用户本人注销账号（软删除 + 匿名化，履行业务记录留存义务） */
  'USER_ACCOUNT_DELETE',
  /** 时段级回避名单：新增 / 修改（含重复提交时复活旧规则） */
  'SESSION_AVOID_RULE_UPSERT',
  /** 时段级回避名单：解除 */
  'SESSION_AVOID_RULE_REVOKE',
  /** KOL 商务：品牌档案维护 / 删除 */
  'KOL_BRAND_UPSERT',
  'KOL_BRAND_DELETE',
  /** KOL 商务：达人档案维护 / 删除 */
  'KOL_PROFILE_UPSERT',
  'KOL_PROFILE_DELETE',
  /** KOL 商务：商单新建与修改（金额变更同记在 before/after 里） */
  'KOL_ORDER_UPSERT',
  /** KOL 商务：商单状态流转 */
  'KOL_ORDER_STATUS_CHANGE',
  /** KOL 商务：生成结算批次 / 结算状态流转（确认、打款、作废） */
  'KOL_SETTLEMENT_CREATE',
  'KOL_SETTLEMENT_STATUS_CHANGE',
  /** 维护商单的发布链接（整组替换，记录条数变化） */
  'KOL_ORDER_LINKS',
  /** Excel 批量导入商单 */
  'KOL_ORDER_IMPORT',
  /** 上传/删除结算批次的转账凭证 */
  'KOL_SETTLEMENT_VOUCHER',
  /** 维护商单模板（新建 / 修改 / 删除） */
  'KOL_TEMPLATE_UPSERT',
  'KOL_TEMPLATE_DELETE',
  /** 新增 / 删除商单沟通记录（记录不存正文，只存长度，避免泄露客户沟通内容） */
  'KOL_ORDER_COMMENT_ADD',
  'KOL_ORDER_COMMENT_DELETE',
  /** 新增 / 删除付费推广记录 */
  'KOL_PROMOTION_ADD',
  'KOL_PROMOTION_DELETE',
  /** 品牌回款登记（含取消登记） */
  'KOL_RECEIPT_SETTLE',
  /** 待办新建 / 修改 / 删除 / 勾选完成 */
  'KOL_TODO_UPSERT',
  'KOL_TODO_DELETE',
  /** 资产库维护（新建 / 修改 / 删除 / 标记售出） */
  'KOL_ASSET_UPSERT',
  'KOL_ASSET_DELETE',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/* ---------------- 用户状态 ---------------- */
export const USER_STATUSES = ['ACTIVE', 'FROZEN'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** 模特肖像授权状态（仅记录授权凭证，不代表实名认证） */
export const PORTRAIT_AUTH_STATUSES = ['PENDING', 'GRANTED', 'EXPIRED', 'REVOKED'] as const;
export type PortraitAuthStatus = (typeof PORTRAIT_AUTH_STATUSES)[number];

/* ---------------- 活动时段 ---------------- */
export const SESSION_STATUSES = ['OPEN', 'CLOSED', 'CANCELLED'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/**
 * 报名支付状态：
 * NOT_REQUIRED = 会员用余额，已在报名时扣减；
 * UNPAID = 非会员线下支付，待运营确认收款；
 * PAID = 运营已确认；REFUNDED = 已退款。
 */
export const PAYMENT_STATUSES = ['NOT_REQUIRED', 'UNPAID', 'PAID', 'REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/* ---------------- KOL 商务（独立业务分区） ----------------
 * 与摄影会业务完全隔离：不共用户、不共账本、不进会员积分体系。
 * 唯一交叉点是「达人档案可一次性从模特库带入」，带入后两边各自演进。
 */

/**
 * 商单类型（对齐 KOLFlow 的五类，运营实际会遇到的就这些）：
 * PAID 纯付费 / PAID_PRODUCT 费用+产品 / EXCHANGE 纯置换 / DIRECT 直发 / ECARD 电子卡。
 * 类型只影响「是否需要记产品」和「完成后是否产生资产」，不影响分成算法。
 */
export const KOL_ORDER_TYPES = ['PAID', 'PAID_PRODUCT', 'EXCHANGE', 'DIRECT', 'ECARD'] as const;
export type KolOrderType = (typeof KOL_ORDER_TYPES)[number];

/**
 * 商单状态。
 *
 * 比参考实现多一个 DELIVERED：运营真实流程是「交稿 → 等品牌付款 → 到账才算完成」，
 * 压成「进行中」就看不出一单是卡在达人没交、还是卡在品牌没付。
 */
export const KOL_ORDER_STATUSES = ['IN_PROGRESS', 'DELIVERED', 'COMPLETED', 'CANCELLED'] as const;
export type KolOrderStatus = (typeof KOL_ORDER_STATUSES)[number];

export const KOL_ORDER_TRANSITIONS: TransitionMap<KolOrderStatus> = {
  /** 直发 / 电子卡这类没有交付环节的单，允许跳过 DELIVERED 直接完成 */
  IN_PROGRESS: ['DELIVERED', 'COMPLETED', 'CANCELLED'],
  DELIVERED: ['COMPLETED', 'CANCELLED'],
  /** 已完成是终态：已经计入结算的口径不能再改，要改先取消并重新建单 */
  COMPLETED: [],
  CANCELLED: [],
};

/** 结算批次状态：草稿（可调明细）→ 已确认（金额冻结）→ 已打款；作废可从中途终止 */
export const KOL_SETTLEMENT_STATUSES = ['DRAFT', 'CONFIRMED', 'PAID', 'VOID'] as const;
export type KolSettlementStatus = (typeof KOL_SETTLEMENT_STATUSES)[number];

export const KOL_SETTLEMENT_TRANSITIONS: TransitionMap<KolSettlementStatus> = {
  DRAFT: ['CONFIRMED', 'VOID'],
  CONFIRMED: ['PAID', 'VOID'],
  /** 已打款是终态：金额已经出了公司账户，不允许再改动 */
  PAID: [],
  VOID: [],
};

/**
 * 达人收款主体：PERSONAL 个人（劳务报酬，需代扣代缴）/ COMPANY 公司（走对公转账与发票）。
 * 只用于提示与导出，不参与任何自动算税——税率由财务线下处理。
 */
export const KOL_SETTLE_MODES = ['PERSONAL', 'COMPANY'] as const;
export type KolSettleMode = (typeof KOL_SETTLE_MODES)[number];

/** 达人档案状态：PAUSED 只是「暂停合作」，历史商单与结算照常可查 */
export const KOL_PROFILE_STATUSES = ['ACTIVE', 'PAUSED'] as const;
export type KolProfileStatus = (typeof KOL_PROFILE_STATUSES)[number];

/** 分成比例的存储口径：万分比整数（0..10000），避免浮点落库产生 0.30000000000000004 */
export const KOL_COMMISSION_BPS_MAX = 10_000;

/**
 * 投放平台代码。
 *
 * 必须是封闭枚举而不是自由字符串：它同时用于「商单投放平台」与「发布链接的平台」，
 * 两处要能对齐（按平台筛链接、按平台统计投放），自由字符串必然出现 小红书 / XHS /
 * xiaohongshu 三种写法并存，之后再想统计就得写一堆别名兼容。
 */
export const KOL_PLATFORMS = ['XIAOHONGSHU', 'DOUYIN', 'BILIBILI', 'WEIBO', 'INSTAGRAM', 'OTHER'] as const;
export type KolPlatform = (typeof KOL_PLATFORMS)[number];

/**
 * 品牌回款状态。
 *
 * PENDING 一点没收到 / PARTIAL 收了部分 / RECEIVED 已收齐 / WAIVED 免收或坏账核销。
 * 与商单状态正交：商单可以「已完成但一分钱没收到」，也可以「进行中但品牌先付了定金」。
 * 所以不要拿商单状态反推回款，反过来也不行。
 */
export const KOL_RECEIPT_STATUSES = ['PENDING', 'PARTIAL', 'RECEIVED', 'WAIVED'] as const;
export type KolReceiptStatus = (typeof KOL_RECEIPT_STATUSES)[number];

/** 待办优先级：只影响排序与颜色，不做流程拦截 */
export const KOL_TODO_PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type KolTodoPriority = (typeof KOL_TODO_PRIORITIES)[number];

/**
 * 资产处置状态。
 *
 * KEEP 自留（还在手上，可按产品价值估算）/ SOLD 已售（记实际卖出价，用于算置换单的真实收益）。
 * 置换单拿到的产品到底值不值，只看「产品标价」是自欺欺人——卖得掉才算收入。
 */
export const KOL_ASSET_SALE_STATUSES = ['KEEP', 'SOLD'] as const;
export type KolAssetSaleStatus = (typeof KOL_ASSET_SALE_STATUSES)[number];

/* ---------------- 报名来源 ---------------- */
/**
 * ONLINE = 前台用户自助报名；MANUAL = 后台运营手动录入（线下报名 / 补录）。
 * 仅用于展示与运营口径，不参与退款资金路由（路由仍看 payment_status）。
 */
export const REGISTRATION_SOURCES = ['ONLINE', 'MANUAL'] as const;
export type RegistrationSource = (typeof REGISTRATION_SOURCES)[number];
