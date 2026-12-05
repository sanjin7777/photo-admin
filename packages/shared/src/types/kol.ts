/**
 * KOL 商务（独立业务分区）的传输类型。
 *
 * 与摄影会域的三条硬边界：
 * 1. **不共账本**：这里是真金白银（`Cent` 就是分），不走 `domain/ledger.ts` 的积分账本，
 *    也绝不套用前台那套「一分钱等于一积分」的展示口径；
 * 2. **不共用户**：达人不是本站会员，`kol_profiles.user_id` 现在为空，将来做达人端才填；
 * 3. **金额一律快照**：商单落库时把「品牌名 / 达人昵称 / 抽成比例 / 抽成额 / 净额」全部固化，
 *    之后改档案或改品牌名不追溯历史单——与场次保存场地快照是同一个道理。
 */
import type { Cent, Id, ISODateTime, Paginated, PageQuery } from './common';
import type {
  KolOrderStatus,
  KolOrderType,
  KolProfileStatus,
  KolSettleMode,
  KolSettlementStatus,
} from '../enums';

/** 达人社交账号（结构与模特库一致，便于从模特档案带入） */
export interface KolSocialLinkDto {
  platform: string;
  account: string;
  url?: string | null;
}

/** 品牌对接人：一个品牌可能换过几任对接人，全部留着 */
export interface KolContactDto {
  name: string;
  phone?: string | null;
  note?: string | null;
}

/* ---------------- 品牌 ---------------- */

export interface KolBrandDto {
  id: Id;
  name: string;
  industry: string | null;
  contacts: KolContactDto[];
  note: string | null;
  /** 以下两项现算不落库：品牌表存统计值最易漂移（改一张单要记得回写） */
  orderCount: number;
  grossCent: Cent;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface KolBrandListQuery extends PageQuery {
  keyword?: string;
}

export type KolBrandPage = Paginated<KolBrandDto>;

/* ---------------- 达人档案 ---------------- */

export interface KolProfileDto {
  id: Id;
  /** 从模特库带入时记下来源，仅作溯源，不做实时同步 */
  modelId: Id | null;
  nickname: string;
  realName: string | null;
  phone: string | null;
  avatarUrl: string | null;
  socials: KolSocialLinkDto[];
  /**
   * 默认分成比例（万分比 0..10000）。
   * `null` 表示「未设置」——建单时必须显式填；`0` 表示「不抽成」，是合法配置，两者不能混。
   */
  defaultCommissionBps: number | null;
  settleMode: KolSettleMode;
  /** 敏感字段：无 `admin:kol:sensitive` 时服务端一律下发 null（不是空串，便于前端区分「没填」与「无权看」） */
  bankInfo: string | null;
  taxNote: string | null;
  status: KolProfileStatus;
  note: string | null;
  orderCount: number;
  netTotalCent: Cent;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface KolProfileListQuery extends PageQuery {
  keyword?: string;
  status?: KolProfileStatus;
}

export type KolProfilePage = Paginated<KolProfileDto>;

/** 从模特库引入达人档案时的候选：只带 modeling 侧已有的字段，不去查用户表 */
export interface KolModelOptionDto {
  modelId: Id;
  nickname: string;
  realName: string | null;
  socials: KolSocialLinkDto[];
  avatarUrl: string | null;
  /** 已经建过达人档案的模特 id，前端置灰用，避免重复建档 */
  importedKolId: Id | null;
}

/* ---------------- 商单 ---------------- */

export interface KolOrderDto {
  id: Id;
  orderNo: string;
  kolId: Id;
  /** 建单时的昵称快照：达人改昵称不追溯历史单 */
  kolNickname: string;
  brandId: Id;
  brandName: string;
  title: string;
  type: KolOrderType;
  status: KolOrderStatus;
  platforms: string[];
  deliverable: string | null;
  grossCent: Cent;
  /** 分成比例（万分比），建单时固化 */
  commissionBps: number;
  commissionCent: Cent;
  netCent: Cent;
  acceptDate: string | null;
  submitDate: string | null;
  productName: string | null;
  productValueCent: Cent | null;
  note: string | null;
  /** 是否已进入某个未作废的结算批次：进了就不能再改金额，也不能重复加入 */
  settled: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface KolOrderListQuery extends PageQuery {
  keyword?: string;
  status?: KolOrderStatus;
  type?: KolOrderType;
  kolId?: Id;
  brandId?: Id;
  /** 只取「已完成且还没结算」的单，用于生成结算批次时捞单 */
  unsettledOnly?: boolean;
  /** 接单日区间（含当日，东八区口径） */
  dateFrom?: string;
  dateTo?: string;
}

export type KolOrderPage = Paginated<KolOrderDto>;

/* ---------------- 结算 ---------------- */

export interface KolSettlementOrderDto {
  orderId: Id;
  orderNo: string;
  title: string;
  brandName: string;
  acceptDate: string | null;
  submitDate: string | null;
  grossCent: Cent;
  commissionBps: number;
  commissionCent: Cent;
  /** 进入批次时的净额快照：批次生成后即使商单被改也不影响已确认的金额 */
  netCent: Cent;
}

export interface KolSettlementDto {
  id: Id;
  settleNo: string;
  kolId: Id;
  kolNickname: string;
  periodStart: string;
  periodEnd: string;
  grossCent: Cent;
  commissionCent: Cent;
  netCent: Cent;
  orderCount: number;
  status: KolSettlementStatus;
  paidAt: ISODateTime | null;
  paidBy: Id | null;
  paidByName: string | null;
  paidMethod: string | null;
  paidRef: string | null;
  remark: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface KolSettlementDetailDto extends KolSettlementDto {
  orders: KolSettlementOrderDto[];
}

export interface KolSettlementListQuery extends PageQuery {
  keyword?: string;
  status?: KolSettlementStatus;
  kolId?: Id;
}

export type KolSettlementPage = Paginated<KolSettlementDto>;

/* ---------------- 商务概览 ---------------- */

export interface KolOverviewDto {
  /** 本月（东八区自然月）接单数与品牌付的总额 */
  monthOrderCount: number;
  monthGrossCent: Cent;
  monthCommissionCent: Cent;
  /** 卡在「进行中」的单数（达人还没交） */
  inProgressCount: number;
  /** 卡在「已交付」的单数（达人交了、品牌还没付） */
  deliveredCount: number;
  /** 已完成但还没进结算批次的净额合计（该付给达人） */
  pendingSettleCent: Cent;
  /** 已确认但还没打款的净额合计（已批准、待转账） */
  pendingPayCent: Cent;
  /** 本月待付给达人的净额 */
  monthNetCent: Cent;
  activeKolCount: number;
  activeBrandCount: number;
}
