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
  KolAssetSaleStatus,
  KolOrderStatus,
  KolOrderType,
  KolPlatform,
  KolProfileStatus,
  KolReceiptStatus,
  KolSettleMode,
  KolSettlementStatus,
  KolTodoPriority,
} from '../enums';
import type { ModelMeasurements } from './domain';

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
  /**
   * 模特库里的身高（cm）与三围：模卡导出要用。
   *
   * 只有 `modelId` 关联到模特档案时才有值；关联的模特被软删或未填写则为 null。
   * 后台本来就能在模特管理里看到这些数据（同一批用户、同一套后台角色），
   * 这里只是让「导一张模卡」不至于再要求运营去另一个页面抄一遍。
   */
  heightCm: number | null;
  measurements: ModelMeasurements | null;
  nickname: string;
  realName: string | null;
  phone: string | null;
  avatarUrl: string | null;
  /** 照片墙（≤6）：第一张即封面，模卡导出会用到其余几张 */
  photoUrls: string[];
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
  /** 模特库里的全部照片，带入档案时一并复制（不再只是首图） */
  photoUrls: string[];
  /** 已经建过达人档案的模特 id，前端置灰用，避免重复建档 */
  importedKolId: Id | null;
}

/* ---------------- 商单 ---------------- */

/**
 * 发布链接：一张商单可能在多个平台各投一条，所以单独一张表而不是在商单上存一个 url。
 * 与商单同时挂在「同一批次」里由 `kol_publish_links` 维护，商单删除时随之级联。
 */
export interface KolPublishLinkDto {
  id: Id;
  platform: KolPlatform;
  url: string;
  note: string | null;
  createdAt: ISODateTime;
}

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
  platforms: KolPlatform[];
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
  /** 发布链接条数：列表页按 count 显示徽标，避免为每行单独查一次明细 */
  publishLinkCount?: number;
  /** 发布链接明细：只有详情接口会填，列表接口一律为空数组 */
  publishLinks?: KolPublishLinkDto[];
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
  /** 转账凭证图片（最多 6 张）：打款后留档，作废批次不清空，便于事后追查 */
  voucherUrls: string[];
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
  /** 近 6 个月（含本月，东八区自然月）的已完成商单趋势，按月份升序 */
  trend: KolOverviewMonthDto[];
  /** 近 6 个月各商单类型的单数与金额，用于看收入结构 */
  typeBreakdown: KolOverviewTypeDto[];
}

export interface KolOverviewMonthDto {
  /** `YYYY-MM` */
  month: string;
  orderCount: number;
  grossCent: Cent;
  commissionCent: Cent;
  netCent: Cent;
}

export interface KolOverviewTypeDto {
  type: KolOrderType;
  orderCount: number;
  grossCent: Cent;
  commissionCent: Cent;
}

/* ---------------- Excel 批量导入商单 ---------------- */

export interface KolOrderImportRawDto {
  kolNickname: string;
  brandName: string;
  title: string;
  type: string;
  platforms: string;
  deliverable: string;
  grossYuan: string;
  commissionPercent: string;
  acceptDate: string;
  submitDate: string;
  productName: string;
  productValueYuan: string;
  note: string;
}

export interface KolOrderImportRowDto {
  /** Excel 行号（表头是第 1 行，第一条数据是第 2 行），报错时对得上用户看到的行 */
  row: number;
  status: 'OK' | 'WARN' | 'ERROR';
  messages: string[];
  raw: KolOrderImportRawDto;
  /**
   * 「投放平台」按中文别名解析出的平台代码。
   *
   * 提交时直接用这一份，不要让前端再拿 `raw.platforms` 自己拆：拆分规则、
   * 别名表、去重都在服务端一处，前端再拆一遍必然出现「预检说 OK、提交却报平台非法」。
   */
  platforms: KolPlatform[];
  /**
   * 「类型」按中文别名解析出的枚举值。
   *
   * 与 `platforms` 同一个理由：提交时不要拿 `raw.type`（那是「付费 / 置换」这类中文）
   * 直接当枚举发，否则提交必然被 schema 拒掉。
   */
  type: KolOrderType | null;
  /** 解析成功时的预览金额，用户导前能看到「公司抽多少、达人拿多少」 */
  grossCent: number | null;
  commissionBps: number | null;
  commissionCent: number | null;
  netCent: number | null;
  /** 匹配到的达人/品牌 id，ERROR 行为 null */
  kolId: Id | null;
  brandId: Id | null;
}

export interface KolOrderImportPreviewDto {
  columns: string[];
  unknownColumns: string[];
  total: number;
  ok: number;
  warn: number;
  error: number;
  rows: KolOrderImportRowDto[];
  fatal: string[];
}

export interface KolOrderImportFailureDto {
  row: number;
  message: string;
}

export interface KolOrderImportResultDto {
  created: number;
  failed: KolOrderImportFailureDto[];
}

/* ---------------- 商单模板 ---------------- */

/**
 * 商单模板：只存「可复用的业务字段」，不存状态、日期与关联（达人/品牌要重新选）。
 *
 * 这样一键创建出来的永远是一张干净的进行中商单，不会把上一条的完成状态或
 * 结算批次带过来 —— 模板一旦能带状态，就会出现「新建的单已结算」这种脏数据。
 */
export interface KolOrderTemplateDto {
  id: Id;
  name: string;
  title: string;
  type: KolOrderType;
  platforms: KolPlatform[];
  grossCent: Cent;
  /** null = 沿用所选达人的默认比例 */
  commissionBps: number | null;
  deliverable: string | null;
  productName: string | null;
  productValueCent: Cent | null;
  note: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface KolOrderTemplateListQuery extends PageQuery {
  keyword?: string;
}

export type KolOrderTemplatePage = Paginated<KolOrderTemplateDto>;

/* ---------------- 商单沟通记录 ---------------- */

/**
 * 商单的沟通记录（品牌改稿要求、达人反馈、电话沟通要点）。
 *
 * 追加式：只允许新增与删除，不允许编辑 —— 沟通记录的价值在于「当时说了什么」，
 * 允许改就等于允许事后美化，出纠纷时没有任何证明力。
 */
export interface KolOrderCommentDto {
  id: Id;
  orderId: Id;
  content: string;
  authorId: Id | null;
  authorName: string | null;
  createdAt: ISODateTime;
}

export interface KolOrderCommentListQuery extends PageQuery {}

export type KolOrderCommentPage = Paginated<KolOrderCommentDto>;

/* ---------------- 付费推广 ---------------- */

/**
 * 付费推广（投流）记录：这笔商单为了拿到流量额外花了多少。
 *
 * 与商单金额分开存：推广费不是收入也不是抽成基数，只用于统计「这个平台值不值得接」。
 * 放在商单表上只能存一个数，而真实情况是一单可能在两个平台各投一笔。
 */
export interface KolPaidPromotionDto {
  id: Id;
  orderId: Id;
  platform: KolPlatform;
  amountCent: Cent;
  note: string | null;
  createdAt: ISODateTime;
}

/* ---------------- 品牌回款 ---------------- */

/**
 * 品牌回款（应收）：品牌把商单的钱打给公司这一步。
 *
 * 与结算批次是两回事：结算批次管「公司付给达人」，回款管「品牌付给公司」。
 * 两者都落库之后，「本月赚了多少」才不是一句空话 ——
 * 只有回款已收、批次已付的单，才是真正落袋的。
 */
export interface KolReceiptDto {
  orderId: Id;
  orderNo: string;
  title: string;
  kolId: Id;
  kolNickname: string;
  brandId: Id;
  brandName: string;
  grossCent: Cent;
  receivedCent: Cent;
  /** 未收金额 = 应收 - 已收，已作废/免收时为 0 */
  outstandingCent: Cent;
  status: KolReceiptStatus;
  receivedAt: ISODateTime | null;
  receivedMethod: string | null;
  receiptNote: string | null;
  acceptDate: string | null;
  submitDate: string | null;
  /** 是否已进入未作废的结算批次：回款和结算是两条线，页面要同时显示 */
  settled: boolean;
}

export interface KolReceiptListQuery extends PageQuery {
  keyword?: string;
  status?: KolReceiptStatus;
  brandId?: Id;
  /** 按接单日筛选（东八区口径），与商单列表同一套参数 */
  dateFrom?: string;
  dateTo?: string;
}

export type KolReceiptPage = Paginated<KolReceiptDto>;

/* ---------------- 待办与日程 ---------------- */

export interface KolTodoDto {
  id: Id;
  content: string;
  priority: KolTodoPriority;
  category: string;
  completed: boolean;
  /** 截止日 `YYYY-MM-DD`，日程视图按它在日历上落点 */
  dueDate: string;
  orderId: Id | null;
  orderNo: string | null;
  brandId: Id | null;
  brandName: string | null;
  note: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface KolTodoListQuery extends PageQuery {
  keyword?: string;
  priority?: KolTodoPriority;
  category?: string;
  completed?: boolean;
  dateFrom?: string;
  dateTo?: string;
}

export type KolTodoPage = Paginated<KolTodoDto>;

/** 日历上的一天：把「接单日 / 交稿日 / 待办截止」三种来源合成一个列表 */
export interface KolCalendarEventDto {
  id: string;
  kind: 'ACCEPT' | 'SUBMIT' | 'TODO';
  /** `YYYY-MM-DD` */
  date: string;
  title: string;
  /** 关联的商单号或品牌名，日历格子放不下时前端只显示 title */
  meta: string | null;
  done: boolean;
  priority: KolTodoPriority | null;
}

export interface KolCalendarQuery {
  /** `YYYY-MM`，缺省为本月（东八区） */
  month?: string;
}

export interface KolCalendarDto {
  month: string;
  events: KolCalendarEventDto[];
}

/* ---------------- 资产库（置换所得产品） ---------------- */

export interface KolAssetDto {
  id: Id;
  orderId: Id | null;
  orderNo: string | null;
  brandName: string | null;
  productName: string;
  productValueCent: Cent;
  imageUrls: string[];
  saleStatus: KolAssetSaleStatus;
  soldAmountCent: Cent;
  soldDate: string | null;
  note: string | null;
  createdAt: ISODateTime;
}

export interface KolAssetListQuery extends PageQuery {
  keyword?: string;
  saleStatus?: KolAssetSaleStatus;
  brandId?: Id;
}

export type KolAssetPage = Paginated<KolAssetDto>;

/* ---------------- 数据统计 ---------------- */

/**
 * 数据统计：按自然年（东八区）聚合。
 *
 * 与「商务概览」的分工：概览回答「现在欠多少、卡在哪」，
 * 统计回答「这一年赚了多少、哪个平台/品牌值钱」。两者的时间口径不同，
 * 所以不复用同一个接口 —— 混在一起迟早出现「概览说本月 3 千、统计说 2 千」。
 */
export interface KolAnalyticsDto {
  year: number;
  /** 口径：接单日在所选年份内的商单（不含已取消） */
  orderCount: number;
  completedCount: number;
  cancelledCount: number;
  grossCent: Cent;
  commissionCent: Cent;
  netCent: Cent;
  /** 平均客单价 = gross / orderCount，四舍五入到分 */
  avgOrderCent: Cent;
  /** 完成率，万分比（0..10000），前端按百分比显示 */
  completionRateBps: number;
  /** 付费推广合计 */
  promotionCent: Cent;
  /** 品牌回款：已收 / 未收 */
  receivedCent: Cent;
  outstandingCent: Cent;
  /** 近 12 个月（含本月）的月度趋势，按月份升序 */
  monthly: KolAnalyticsMonthDto[];
  /** 各平台的单数与金额（按单数降序） */
  platforms: KolAnalyticsPlatformDto[];
  /** 各状态单数（用于看积压） */
  statuses: KolAnalyticsStatusDto[];
  /** 品牌收入排行（按金额降序，最多 5 条） */
  brands: KolAnalyticsBrandDto[];
  /** 达人应付排行（按净额降序，最多 5 条） */
  kols: KolAnalyticsKolDto[];
}

export interface KolAnalyticsMonthDto {
  /** `YYYY-MM` */
  month: string;
  orderCount: number;
  grossCent: Cent;
  commissionCent: Cent;
  netCent: Cent;
  promotionCent: Cent;
}

export interface KolAnalyticsPlatformDto {
  platform: KolPlatform;
  orderCount: number;
  grossCent: Cent;
}

export interface KolAnalyticsStatusDto {
  status: KolOrderStatus;
  orderCount: number;
}

export interface KolAnalyticsBrandDto {
  brandId: Id;
  brandName: string;
  orderCount: number;
  grossCent: Cent;
}

export interface KolAnalyticsKolDto {
  kolId: Id;
  kolNickname: string;
  orderCount: number;
  netCent: Cent;
}

export interface KolAnalyticsQuery {
  /** 不传则当前自然年（东八区） */
  year?: number;
  brandId?: Id;
  kolId?: Id;
}
