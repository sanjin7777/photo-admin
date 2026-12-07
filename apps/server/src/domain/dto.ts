/**
 * DB 行 → 响应 DTO。脱敏在这一层完成：联系方式、密码哈希、内部备注永不外泄。
 * dateStrings=true 下 DATETIME 为 UTC 字面值，统一转 ISO 8601。
 */
import type { RowDataPacket } from 'mysql2/promise';
import type {
  AuditLogDto,
  BalanceAccountDto,
  BalanceTransactionDto,
  EventDto,
  EventModelSlotDto,
  EventPriceDto,
  EventSessionDto,
  MembershipDto,
  ModelMeasurements,
  ModelProfileDto,
  Paginated,
  PermissionLogDto,
  RefundOrderDto,
  RefundPolicy,
  RegistrationDto,
  SceneDto,
  VoteCampaignDto,
  VoteOptionDto,
  VoteResultDto,
} from '@photo/shared';
import type { BackendRole, EventVisibility, MemberLevel, PaidLevel } from '@photo/shared';
import type { CouponDto } from '@photo/shared';
import type {
  KolBrandDto,
  KolAssetDto,
  KolOrderCommentDto,
  KolOrderDto,
  KolOrderTemplateDto,
  KolPaidPromotionDto,
  KolProfileDto,
  KolPublishLinkDto,
  KolReceiptDto,
  KolSettlementDto,
  KolSettlementOrderDto,
  KolSocialLinkDto,
  KolTodoDto,
} from '@photo/shared';
import { fromSqlDateTime } from '../utils/datetime';
import { displayEventStatusOf } from './policy';

const iso = (v: Date | string | null): string =>
  v == null ? new Date(0).toISOString() : fromSqlDateTime(v as Date | string).toISOString();

export interface EventRow extends RowDataPacket {
  id: string; title: string; subtitle: string | null; description: string | null;
  cover_url: string | null; poster_urls: unknown; wardrobe_urls: unknown;
  venue: string; scene: string | null; notice: string | null;
  ratio_label: string | null; model_count: number; allow_proxy_shoot: number;
  private_booking_note: string | null; model_id: string | null;
  /** 关联场景库（020）；旧数据 / 未 select 时兜底 null */
  scene_id?: string | null;
  registration_open_at: string; registration_close_at: string; start_at: string; end_at: string;
  visibility: EventVisibility;
  /** 人工报名门槛（019）；旧数据 / 未 select 时兜底 NONE */
  register_min_level?: MemberLevel;
  fee_cent: string; capacity: number; capacity_used: number;
  allow_coupon: number; refund_policy: RefundPolicy; status: string; version: number;
  created_at: string; updated_at: string;
}

export interface RegistrationRow extends RowDataPacket {
  id: string; event_id: string; session_id: string | null; user_id: string; status: string;
  payment_status: string;
  /** 报名来源列（018）；旧数据 / 未 select 时由 mapper 兜底 ONLINE */
  source?: string;
  fee_cent: string;
  original_fee_cent: string; discount_cent: string; coupon_id: string | null;
  refund_policy_snapshot: RefundPolicy; balance_txn_id: string | null;
  cancel_reason: string | null; created_at: string; updated_at: string;
  /** 改期留痕三列（032）；旧数据 / 未 select 时由 mapper 兜底 0 / null */
  session_switch_count?: number | null;
  prev_session_id?: string | null;
  session_switched_at?: string | null;
  /** 后台列表 join users 回填 */
  user_wechat_id?: string | null;
  /** 后台列表 join users 回填的昵称（与微信号一起展示，光有账号串认不出人） */
  user_nickname?: string | null;
  /** 列表 join events / event_sessions 回填的展示字段 */
  event_title?: string | null;
  session_label?: string | null;
  session_start_at?: string | null;
  /** 后台列表 join event_sessions 的完整时段列，用于余位/已满展示 */
  session_end_at?: string | null;
  session_capacity?: number | null;
  session_capacity_used?: number | null;
  session_status?: string | null;
  session_sort_no?: number | null;
  /** join 回填的时段类型：PROXY 表示这条报名是代拍 */
  session_kind?: string | null;
  /** join coupons 回填的券面标题 */
  coupon_title?: string | null;
}

/**
 * JSON 列里的图片 URL 数组。
 * mysql2 默认会把 JSON 列解析成数组，但当连接使用了 jsonStrings 或列内容异常时
 * 可能拿到字符串，这里统一兜底，避免图片字段被静默解析成空数组（页面裂图）。
 */
const asUrlArray = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (typeof v === 'string' && v) {
    try {
      const parsed: unknown = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
  }
  return [];
};

export function sessionDtoOf(r: RowDataPacket): EventSessionDto {
  return {
    id: String(r.id), eventId: String(r.event_id), label: r.label,
    startAt: iso(r.start_at), endAt: iso(r.end_at),
    capacity: Number(r.capacity), capacityUsed: Number(r.capacity_used),
    status: r.status as EventSessionDto['status'], sort: Number(r.sort_no),
    // 旧数据没有 kind 列值时按常规时段处理，避免 DTO 出现 undefined
    kind: (r.kind === 'PROXY' ? 'PROXY' : 'NORMAL'),
  };
}

export function priceDtoOf(r: RowDataPacket): EventPriceDto {
  return {
    level: r.level, priceCent: Number(r.price_cent),
    unitLabel: r.unit_label ?? '场',
  };
}

/** 后台报名列表 join event_sessions 的完整列 → 时段 DTO；未 join 或旧数据返回 null */
export function joinedSessionDtoOf(r: RegistrationRow): EventSessionDto | null {
  if (!r.session_id || r.session_label == null) return null;
  return {
    id: String(r.session_id), eventId: String(r.event_id), label: r.session_label,
    startAt: iso(r.session_start_at ?? null), endAt: iso(r.session_end_at ?? null),
    capacity: Number(r.session_capacity ?? 0), capacityUsed: Number(r.session_capacity_used ?? 0),
    status: (r.session_status ?? 'OPEN') as EventSessionDto['status'],
    sort: Number(r.session_sort_no ?? 0),
    kind: (r.session_kind === 'PROXY' ? 'PROXY' : 'NORMAL'),
  };
}

/**
 * 兼容字段推导：startAt/endAt/feeCent/capacity 由时段与价格汇总，
 * 保持旧前端与旧数据可用；新前端应优先读 sessions / prices。
 */
export function eventDtoOf(
  r: EventRow,
  model: ModelProfileDto | null = null,
  sessions: EventSessionDto[] = [],
  prices: EventPriceDto[] = [],
  /**
   * 本场次全部模特（含主模特，按 sort 排序）。
   * 不传时回退成「只有主模特一个」，保证旧调用点与旧数据仍能正常返回。
   */
  models: ModelProfileDto[] = [],
  /**
   * 每位模特在本场次的服装图（与 models 同序）。
   * 不传时统一回退到整场的 wardrobeUrls —— 与升级前的行为一致。
   */
  modelSlots: EventModelSlotDto[] = [],
): EventDto {
  const modelList = models.length ? models : (model ? [model] : []);
  const eventWardrobes = asUrlArray(r.wardrobe_urls);
  const eventPosters = asUrlArray(r.poster_urls);
  const sorted = [...sessions].sort((a, b) => a.sort - b.sort);
  /**
   * 场次的 capacity / capacityUsed 只统计常规时段。
   * 代拍不限人数、不占名额，把它算进来会让「5/24」这类汇总数字虚高，
   * 后台场次列表的容量列与「名额/名单」弹窗都会显示错。
   */
  const normalSorted = sorted.filter((s) => s.kind !== 'PROXY');
  const first = normalSorted[0] ?? sorted[0];
  const last = normalSorted[normalSorted.length - 1] ?? sorted[sorted.length - 1];
  const publicPrice = prices.find((p) => p.level === 'PUBLIC');
  const totalCapacity = normalSorted.length
    ? normalSorted.reduce((s, x) => s + x.capacity, 0)
    : Number(r.capacity);
  const totalUsed = normalSorted.length
    ? normalSorted.reduce((s, x) => s + x.capacityUsed, 0)
    : Number(r.capacity_used);
  /**
   * 场次起止以时段为准备（时段可增删，events 上的 start_at/end_at 只是冗余快照）。
   * 展示状态按这两个值 + 报名截止时间现算，理由见 displayEventStatusOf 的注释：
   * events.status 没有自动推进机制，办完的场次会永远停在「报名中」。
   */
  const startAtIso = first ? first.startAt : iso(r.start_at);
  const endAtIso = last ? last.endAt : iso(r.end_at);
  const displayStatus = displayEventStatusOf({
    status: r.status,
    registrationCloseAt: iso(r.registration_close_at),
    startAt: startAtIso,
    endAt: endAtIso,
  }) as EventDto['status'];

  return {
    id: String(r.id), title: r.title, subtitle: r.subtitle ?? null,
    description: r.description, coverUrl: r.cover_url,
    posterUrls: asUrlArray(r.poster_urls), wardrobeUrls: asUrlArray(r.wardrobe_urls),
    venueUrls: asUrlArray(r.venue_urls),
    venue: r.venue, scene: r.scene ?? null, notice: r.notice ?? null,
    ratioLabel: r.ratio_label ?? null, modelCount: Number(r.model_count ?? 1),
    allowProxyShoot: Boolean(r.allow_proxy_shoot), privateBookingNote: r.private_booking_note ?? null,
    // 主模特跟随关联表首项：model_id 列只是冗余，以 modelList[0] 为准更可靠
    modelId: modelList[0]?.id ?? (r.model_id ? String(r.model_id) : null),
    model: modelList[0] ?? model,
    models: modelList,
    /**
     * 按模特拆的服装图。没传 modelSlots 时（旧调用点）统一回退整场 wardrobeUrls，
     * 保证前端拿到的结构恒为「与 models 等长」，不必到处判空。
     */
    modelSlots: modelList.map((m, i) => ({
      modelId: m.id,
      photoUrls: modelSlots[i]?.photoUrls?.length
        ? modelSlots[i]!.photoUrls
        : eventPosters,
      wardrobeUrls: modelSlots[i]?.wardrobeUrls?.length
        ? modelSlots[i]!.wardrobeUrls
        : eventWardrobes,
    })),
    sceneId: r.scene_id ? String(r.scene_id) : null,
    registrationOpenAt: iso(r.registration_open_at), registrationCloseAt: iso(r.registration_close_at),
    startAt: startAtIso,
    endAt: endAtIso,
    visibility: r.visibility,
    registerMinLevel: (r.register_min_level ?? 'NONE') as MemberLevel,
    feeCent: publicPrice ? publicPrice.priceCent : Number(r.fee_cent),
    capacity: totalCapacity, capacityUsed: totalUsed,
    allowCoupon: Boolean(r.allow_coupon),
    refundPolicy: r.refund_policy ?? { freeCancelBeforeHours: 24, feeRatio: 0 },
    status: r.status as EventDto['status'], displayStatus, version: Number(r.version),
    sessions: sorted, prices,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export function registrationDtoOf(
  r: RegistrationRow,
  event: EventDto | null = null,
  session: EventSessionDto | null = null,
): RegistrationDto {
  const feeCent = Number(r.fee_cent);
  // 旧数据（迁移前）original_fee_cent 为 0 时按实付兜底，避免出现「原价 0」
  const originalFeeCent = r.original_fee_cent == null || Number(r.original_fee_cent) === 0
    ? feeCent
    : Number(r.original_fee_cent);
  return {
    id: String(r.id), eventId: String(r.event_id),
    sessionId: r.session_id ? String(r.session_id) : null,
    session: session ?? joinedSessionDtoOf(r),
    userId: String(r.user_id),
    userWechatId: r.user_wechat_id ? String(r.user_wechat_id) : null,
    userNickname: r.user_nickname ? String(r.user_nickname) : null,
    eventTitle: r.event_title ?? event?.title ?? null,
    sessionLabel: r.session_label ?? session?.label ?? null,
    sessionStartAt: r.session_start_at ? iso(r.session_start_at) : session?.startAt ?? null,
    status: r.status as RegistrationDto['status'],
    paymentStatus: r.payment_status as RegistrationDto['paymentStatus'],
    source: (r.source ?? 'ONLINE') as RegistrationDto['source'],
    feeCent, originalFeeCent,
    discountCent: Math.max(0, originalFeeCent - feeCent),
    couponId: r.coupon_id ? String(r.coupon_id) : null,
    couponTitle: r.coupon_title ?? null,
    refundPolicySnapshot: r.refund_policy_snapshot,
    balanceTxnId: r.balance_txn_id ? String(r.balance_txn_id) : null,
    cancelReason: r.cancel_reason,
    // 改期留痕：旧数据没有这三列，兜底成「从未改过」而不是 undefined
    sessionSwitchCount: Number(r.session_switch_count ?? 0),
    prevSessionId: r.prev_session_id ? String(r.prev_session_id) : null,
    sessionSwitchedAt: r.session_switched_at ? iso(r.session_switched_at) : null,
    event, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

/** 优惠券实例。EXPIRED 由 expires_at 动态判定，不落库。 */
export function couponDtoOf(r: RowDataPacket): CouponDto {
  const rawStatus = r.status as CouponDto['status'];
  const expiredAt = r.expires_at == null ? null : iso(r.expires_at);
  const status: CouponDto['status'] = rawStatus === 'UNUSED' && expiredAt && Date.parse(expiredAt) <= Date.now()
    ? 'EXPIRED'
    : rawStatus;
  return {
    id: String(r.id),
    title: String(r.title),
    type: r.type,
    discountBp: r.discount_bp == null ? null : Number(r.discount_bp),
    amountCent: r.amount_cent == null ? null : Number(r.amount_cent),
    minSpendCent: Number(r.min_spend_cent ?? 0),
    maxDiscountCent: r.max_discount_cent == null ? null : Number(r.max_discount_cent),
    expiresAt: expiredAt,
    status,
    usedRegistrationId: r.used_registration_id ? String(r.used_registration_id) : null,
    usedAt: r.used_at ? iso(r.used_at) : null,
    note: r.note == null ? null : String(r.note),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

/** JSON 列在 mysql2 里可能是 string 也可能是 object，统一成数组 */
function jsonArrayOf(value: unknown): Array<Record<string, unknown>> {
  if (value == null) return [];
  if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
    } catch { return []; }
  }
  return [];
}

/**
 * 三围 JSON 列 → DTO。mysql2 可能给 object 也可能给 string，统一兜底。
 * 三个值全空时返回 null（前端按「未填写」处理，不展示空三围）。
 */
function measurementsOf(value: unknown): ModelMeasurements | null {
  let obj: unknown = value;
  if (typeof value === 'string') {
    try { obj = JSON.parse(value); } catch { return null; }
  }
  if (obj == null || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  const num = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const bustCm = num(rec.bustCm);
  const waistCm = num(rec.waistCm);
  const hipCm = num(rec.hipCm);
  if (bustCm == null && waistCm == null && hipCm == null) return null;
  return { bustCm, waistCm, hipCm };
}

/**
 * 模特档案 DTO。
 * @param includeBody 是否输出身高/三围等敏感身体数据。
 *   公开端按「当前用户是否 VIP/SVIP」传入；后台管理端恒为 true。
 *   默认 false（安全兜底）：漏传时宁可少展示，也不泄露敏感数据。
 */
export function modelDtoOf(r: RowDataPacket, includeBody = false): ModelProfileDto {
  return {
    id: String(r.id),
    // 纯资料模特没有登录账号
    userId: r.user_id == null ? null : String(r.user_id),
    boundWechatId: r.bound_wechat_id == null ? null : String(r.bound_wechat_id),
    boundNickname: r.bound_nickname == null ? null : String(r.bound_nickname),
    stageName: r.stage_name,
    heightCm: includeBody && r.height_cm != null ? Number(r.height_cm) : null,
    measurements: includeBody ? measurementsOf(r.measurements_json) : null,
    portfolioUrl: r.portfolio_url ?? null,
    photoUrls: jsonArrayOf(r.photo_urls).map((v) => String(v)).filter(Boolean),
    socialAccounts: jsonArrayOf(r.social_accounts).map((s) => ({
      platform: String(s.platform ?? 'OTHER') as ModelProfileDto['socialAccounts'][number]['platform'],
      handle: String(s.handle ?? ''),
      url: s.url == null ? null : String(s.url),
    })).filter((s) => s.handle),
    portraitAuthStatus: r.portrait_auth_status,
    portraitAuthExpireAt: r.portrait_auth_expire_at ? iso(r.portrait_auth_expire_at) : null,
    // 敏感个人信息（身高/三围）的单独同意留痕，仅后台可见
    bodyDataConsentAt: r.body_data_consent_at ? iso(r.body_data_consent_at) : null,
    bodyDataConsentNote: r.body_data_consent_note ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

/** 场景库档案 DTO（点4）。照片走 asUrlArray 兜底，避免裂图。 */
export function sceneDtoOf(r: RowDataPacket): SceneDto {
  return {
    id: String(r.id),
    venue: r.venue ?? '',
    name: r.name,
    address: r.address ?? null,
    description: r.description ?? null,
    photoUrls: asUrlArray(r.photo_urls),
    capacity: r.capacity == null ? null : Number(r.capacity),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export function balanceAccountDtoOf(r: RowDataPacket): BalanceAccountDto {
  return {
    userId: String(r.user_id), availableCent: Number(r.available_cent),
    frozenCent: Number(r.frozen_cent), bonusGrantedCent: Number(r.bonus_granted_cent ?? 0),
    version: Number(r.version), updatedAt: iso(r.updated_at),
  };
}

export function balanceTxnDtoOf(r: RowDataPacket): BalanceTransactionDto {
  return {
    id: String(r.id), accountUserId: String(r.account_user_id),
    accountWechatId: r.account_wechat_id ? String(r.account_wechat_id) : null,
    accountNickname: r.account_nickname ? String(r.account_nickname) : null,
    direction: r.direction,
    amountCent: Number(r.amount_cent), balanceAfterCent: Number(r.balance_after_cent),
    bizType: r.biz_type, bizId: String(r.biz_id),
    originTxnId: r.origin_txn_id ? String(r.origin_txn_id) : null,
    operatorId: r.operator_id ? String(r.operator_id) : null, remark: r.remark ?? null,
    createdAt: iso(r.created_at),
  };
}

export function membershipDtoOf(r: RowDataPacket): MembershipDto {
  return {
    id: String(r.id), userId: String(r.user_id), level: r.level as PaidLevel, status: r.status,
    startAt: iso(r.start_at), expireAt: iso(r.expire_at), source: r.source,
    grantedBy: r.granted_by ? String(r.granted_by) : null, grantReason: r.grant_reason ?? null,
    revokedBy: r.revoked_by ? String(r.revoked_by) : null,
    revokedAt: r.revoked_at ? iso(r.revoked_at) : null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export function refundDtoOf(r: RowDataPacket): RefundOrderDto {
  return {
    id: String(r.id), registrationId: String(r.registration_id), amountCent: Number(r.amount_cent),
    reason: r.reason ?? null, status: r.status, requestedBy: String(r.requested_by),
    requesterWechatId: r.requester_wechat_id ?? null,
    requesterNickname: r.requester_nickname ?? null,
    eventId: r.event_id == null ? null : String(r.event_id),
    eventTitle: r.event_title ?? null,
    sessionId: r.session_id == null ? null : String(r.session_id),
    sessionLabel: r.session_label ?? null,
    sessionStartAt: r.session_start_at ? iso(r.session_start_at) : null,
    sessionEndAt: r.session_end_at ? iso(r.session_end_at) : null,
    paymentStatus: r.reg_payment_status ? (r.reg_payment_status as RefundOrderDto['paymentStatus']) : null,
    reviewedBy: r.reviewed_by ? String(r.reviewed_by) : null,
    reviewedAt: r.reviewed_at ? iso(r.reviewed_at) : null, reviewRemark: r.review_remark ?? null,
    balanceTxnId: r.balance_txn_id ? String(r.balance_txn_id) : null,
    settledBy: r.settled_by ? String(r.settled_by) : null,
    settledAt: r.settled_at ? iso(r.settled_at) : null,
    settleRemark: r.settle_remark ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export function voteOptionDtoOf(r: RowDataPacket): VoteOptionDto {
  return {
    id: String(r.id), campaignId: String(r.campaign_id), name: r.name,
    imageUrl: r.image_url ?? null, sort: Number(r.sort_no),
  };
}

export function voteCampaignDtoOf(r: RowDataPacket, options: VoteOptionDto[], myOptionId: string | null, model: ModelProfileDto | null = null): VoteCampaignDto {
  return {
    id: String(r.id), eventId: r.event_id == null ? null : String(r.event_id),
    modelId: r.model_id == null ? null : String(r.model_id),
    model, title: r.title,
    openAt: iso(r.open_at), closeAt: iso(r.close_at), status: r.status,
    maxVotesPerUser: Number(r.max_votes_per_user), options,
    resultPublishedAt: r.result_published_at ? iso(r.result_published_at) : null,
    myOptionId, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export function auditDtoOf(r: RowDataPacket): AuditLogDto {
  return {
    id: String(r.id), actorId: r.actor_id ? String(r.actor_id) : null,
    actorWechatId: r.actor_wechat_id ?? null,
    actorNickname: r.actor_nickname ?? null,
    action: r.action, targetType: r.target_type,
    targetId: r.target_id ? String(r.target_id) : null,
    // 只有 targetType==='user' 时服务端才 join 得出对方昵称；其它实体保持 null
    targetWechatId: r.target_wechat_id ?? null,
    targetNickname: r.target_nickname ?? null,
    before: r.before_json ?? null, after: r.after_json ?? null,
    ip: r.ip ?? null, ua: r.ua ?? null, traceId: r.trace_id, createdAt: iso(r.created_at),
  };
}

export function permissionLogDtoOf(r: RowDataPacket): PermissionLogDto {
  // permission_logs 只有 target_user_id，没有 audit_logs 的 target_type/target_id；
  // 不显式补齐会让前端拿到 undefined，列表「对象」列显示成 undefined。
  return {
    ...auditDtoOf(r),
    targetType: 'user',
    targetId: r.target_user_id == null ? null : String(r.target_user_id),
    before: null,
    after: null,
    levelBefore: (r.level_before ?? null) as MemberLevel | null,
    levelAfter: (r.level_after ?? null) as MemberLevel | null,
  };
}

export function paginatedOf<T>(list: T[], total: number, page: number, pageSize: number): Paginated<T> {
  return { list, total: Number(total), page: Number(page), pageSize: Number(pageSize) };
}

export function pageArgsOf(query: { page?: number; pageSize?: number }): { page: number; pageSize: number; offset: number } {
  const page = Math.max(1, Number(query.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function rolesOf(rows: RowDataPacket[]): BackendRole[] {
  return rows.map((r) => r.role as BackendRole);
}

export function voteResultDtoOf(
  campaignId: string,
  rows: Array<{ optionId: string; name: string; count: number }>,
  suppressed: boolean,
): VoteResultDto {
  const totalVotes = rows.reduce((sum, r) => sum + r.count, 0);
  return {
    campaignId, totalVotes, suppressed,
    options: rows.map((r) => ({
      optionId: r.optionId, name: r.name,
      voteCount: suppressed ? null : r.count,
      ratio: suppressed || totalVotes === 0 ? null : Number((r.count / totalVotes).toFixed(4)),
    })),
  };
}

/* ==========================================================================
 * KOL 商务（迁移 033）
 *
 * 这一组 mapper 与摄影会域的差别只有三点，都是刻意的：
 * 1. 金额是**真金白银**，直接 `Number()` 下发，绝不过 `points()` 那套「分→积分」换算；
 * 2. 品牌名 / 达人昵称取的是商单表里的**快照列**，不是 join 回品牌表或档案表——
 *    改了名字不该改动历史单上写的东西；
 * 3. 银行卡与税票备注是敏感字段，由调用方按能力点决定是否传入 `includeSensitive`，
 *    无权时下发 `null`（不是空串），前端才能区分「没填」与「无权看」。
 * ========================================================================== */

/** JSON 列 → 字符串数组（投放平台等）。与 asUrlArray 同实现，只是叫法更贴切。 */
const asTextArray = asUrlArray;

/** DATE 列（dateStrings=true 下是 'YYYY-MM-DD'）→ 纯日期串；异常值兜底 null */
const dateOnly = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

export interface KolBrandRow extends RowDataPacket {
  id: string;
  name: string;
  industry: string | null;
  contacts: unknown;
  note: string | null;
  /** 列表 join 聚合出来的统计值：现算不落库，未 join 时兜底 0 */
  order_count?: number | null;
  gross_cent?: string | number | null;
  created_at: string;
  updated_at: string;
}

export function kolBrandDtoOf(r: KolBrandRow): KolBrandDto {
  return {
    id: String(r.id),
    name: r.name,
    industry: r.industry ?? null,
    contacts: jsonArrayOf(r.contacts).map((c) => ({
      name: String(c.name ?? ''),
      phone: c.phone == null ? null : String(c.phone),
      note: c.note == null ? null : String(c.note),
    })).filter((c) => c.name),
    note: r.note ?? null,
    orderCount: Number(r.order_count ?? 0),
    grossCent: Number(r.gross_cent ?? 0),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export interface KolProfileRow extends RowDataPacket {
  id: string;
  model_id: string | null;
  nickname: string;
  real_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  photo_urls: unknown;
  /** LEFT JOIN model_profiles 带出的身体数据（可能为 null） */
  height_cm: number | null;
  /**
   * 三围是 JSON 列（`measurements_json`），不是三个独立列。
   * 复用模特档案那边的 `measurementsOf`，避免两处解析口径分叉。
   */
  measurements_json: unknown;
  socials: unknown;
  default_commission_bps: number | null;
  settle_mode: string;
  bank_info: string | null;
  tax_note: string | null;
  status: string;
  note: string | null;
  user_id: string | null;
  order_count?: number | null;
  net_total_cent?: string | number | null;
  created_at: string;
  updated_at: string;
}

/**
 * 达人档案 DTO。
 * @param includeSensitive 是否输出收款信息与税务备注。默认 false（安全兜底）：
 *   漏传时宁可少展示，也不把银行卡号发给没权限的人。
 */
export function kolProfileDtoOf(r: KolProfileRow, includeSensitive = false): KolProfileDto {
  return {
    id: String(r.id),
    modelId: r.model_id == null ? null : String(r.model_id),
    heightCm: r.height_cm == null ? null : Number(r.height_cm),
    /**
     * 三围：三项全空时给 null 而不是 `{bust:null,...}`。
     * 模卡上「数据一段都没填」和「填了但为 0」是两件事，
     * 前者不该画出「胸围 — 腰围 — 臀围」这种空壳行。
     */
    measurements: measurementsOf(r.measurements_json),
    nickname: r.nickname,
    realName: r.real_name ?? null,
    phone: r.phone ?? null,
    avatarUrl: r.avatar_url ?? null,
    // 老档案只有 avatar_url：按单张照片兜底，避免前端到处判空
    photoUrls: (() => {
      const list = asTextArray(r.photo_urls);
      if (list.length > 0) return list;
      return r.avatar_url ? [r.avatar_url] : [];
    })(),
    socials: jsonArrayOf(r.socials).map((s): KolSocialLinkDto => ({
      platform: String(s.platform ?? ''),
      account: String(s.account ?? ''),
      url: s.url == null ? null : String(s.url),
    })).filter((s) => s.platform && s.account),
    defaultCommissionBps: r.default_commission_bps == null ? null : Number(r.default_commission_bps),
    settleMode: r.settle_mode as KolProfileDto['settleMode'],
    bankInfo: includeSensitive ? (r.bank_info ?? null) : null,
    taxNote: includeSensitive ? (r.tax_note ?? null) : null,
    status: r.status as KolProfileDto['status'],
    note: r.note ?? null,
    orderCount: Number(r.order_count ?? 0),
    netTotalCent: Number(r.net_total_cent ?? 0),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export interface KolOrderRow extends RowDataPacket {
  id: string;
  order_no: string;
  kol_id: string;
  brand_id: string;
  kol_nickname_snapshot: string;
  brand_name_snapshot: string;
  title: string;
  type: string;
  status: string;
  platforms: unknown;
  deliverable: string | null;
  gross_amount_cent: string | number;
  commission_bps: number;
  commission_amount_cent: string | number;
  net_amount_cent: string | number;
  accept_date: unknown;
  submit_date: unknown;
  product_name: string | null;
  product_value_cent: string | number | null;
  note: string | null;
  /** 是否已进批次：由 EXISTS 子查询算出（已作废的批次不算进过） */
  settled?: number | boolean | null;
  /** 发布链接条数：列表接口用子查询算，避免为每行再查一次 */
  publish_link_count?: number | string | null;
  created_at: string;
  updated_at: string;
}

export function kolOrderDtoOf(r: KolOrderRow): KolOrderDto {
  return {
    id: String(r.id),
    orderNo: r.order_no,
    kolId: String(r.kol_id),
    kolNickname: r.kol_nickname_snapshot,
    brandId: String(r.brand_id),
    brandName: r.brand_name_snapshot,
    title: r.title,
    type: r.type as KolOrderDto['type'],
    status: r.status as KolOrderDto['status'],
    platforms: asTextArray(r.platforms) as KolOrderDto['platforms'],
    deliverable: r.deliverable ?? null,
    grossCent: Number(r.gross_amount_cent ?? 0),
    commissionBps: Number(r.commission_bps ?? 0),
    commissionCent: Number(r.commission_amount_cent ?? 0),
    netCent: Number(r.net_amount_cent ?? 0),
    acceptDate: dateOnly(r.accept_date),
    submitDate: dateOnly(r.submit_date),
    productName: r.product_name ?? null,
    productValueCent: r.product_value_cent == null ? null : Number(r.product_value_cent),
    note: r.note ?? null,
    settled: Boolean(Number(r.settled ?? 0)),
    publishLinkCount: Number(r.publish_link_count ?? 0),
    /** 明细只在详情接口里单独查一次再塞进来，列表接口不查 */
    publishLinks: [],
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export interface KolPublishLinkRow extends RowDataPacket {
  id: string;
  platform: string;
  url: string;
  note: string | null;
  created_at: string;
}

export function kolPublishLinkDtoOf(r: KolPublishLinkRow): KolPublishLinkDto {
  return {
    id: String(r.id),
    platform: r.platform as KolPublishLinkDto['platform'],
    url: r.url,
    note: r.note ?? null,
    createdAt: iso(r.created_at),
  };
}

export interface KolSettlementRow extends RowDataPacket {
  id: string;
  settle_no: string;
  kol_id: string;
  kol_nickname_snapshot: string;
  period_start: unknown;
  period_end: unknown;
  gross_amount_cent: string | number;
  commission_amount_cent: string | number;
  net_amount_cent: string | number;
  order_count: number;
  status: string;
  paid_at: string | null;
  paid_by: string | null;
  paid_by_name?: string | null;
  paid_method: string | null;
  paid_ref: string | null;
  voucher_urls: unknown;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

export function kolSettlementDtoOf(r: KolSettlementRow): KolSettlementDto {
  return {
    id: String(r.id),
    settleNo: r.settle_no,
    kolId: String(r.kol_id),
    kolNickname: r.kol_nickname_snapshot,
    periodStart: dateOnly(r.period_start) ?? '',
    periodEnd: dateOnly(r.period_end) ?? '',
    grossCent: Number(r.gross_amount_cent ?? 0),
    commissionCent: Number(r.commission_amount_cent ?? 0),
    netCent: Number(r.net_amount_cent ?? 0),
    orderCount: Number(r.order_count ?? 0),
    status: r.status as KolSettlementDto['status'],
    paidAt: r.paid_at ? iso(r.paid_at) : null,
    paidBy: r.paid_by == null ? null : String(r.paid_by),
    paidByName: r.paid_by_name ?? null,
    paidMethod: r.paid_method ?? null,
    paidRef: r.paid_ref ?? null,
    voucherUrls: asUrlArray(r.voucher_urls),
    remark: r.remark ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export interface KolSettlementOrderRow extends RowDataPacket {
  order_id: string;
  order_no: string;
  title: string;
  brand_name_snapshot: string;
  accept_date: unknown;
  submit_date: unknown;
  gross_amount_cent: string | number;
  commission_bps: number;
  commission_amount_cent: string | number;
  net_amount_cent: string | number;
}

export function kolSettlementOrderDtoOf(r: KolSettlementOrderRow): KolSettlementOrderDto {
  return {
    orderId: String(r.order_id),
    orderNo: r.order_no,
    title: r.title,
    brandName: r.brand_name_snapshot,
    acceptDate: dateOnly(r.accept_date),
    submitDate: dateOnly(r.submit_date),
    grossCent: Number(r.gross_amount_cent ?? 0),
    commissionBps: Number(r.commission_bps ?? 0),
    commissionCent: Number(r.commission_amount_cent ?? 0),
    netCent: Number(r.net_amount_cent ?? 0),
  };
}

/* ================= KOL 扩展（迁移 037） ================= */

export interface KolOrderTemplateRow extends RowDataPacket {
  id: unknown;
  name: string;
  title: string;
  type: string;
  platforms: unknown;
  gross_amount_cent: unknown;
  commission_bps: unknown;
  deliverable: string | null;
  product_name: string | null;
  product_value_cent: unknown;
  note: string | null;
  created_at: string | Date | null;
  updated_at: string | Date | null;
}

export function kolOrderTemplateDtoOf(r: KolOrderTemplateRow): KolOrderTemplateDto {
  return {
    id: String(r.id),
    name: r.name,
    title: r.title,
    type: r.type as KolOrderTemplateDto['type'],
    platforms: asTextArray(r.platforms) as KolOrderTemplateDto['platforms'],
    grossCent: Number(r.gross_amount_cent ?? 0),
    /** 必须保留 null：null 表示「沿用达人默认比例」，0 表示「不抽成」 */
    commissionBps: r.commission_bps == null ? null : Number(r.commission_bps),
    deliverable: r.deliverable ?? null,
    productName: r.product_name ?? null,
    productValueCent:
      r.product_value_cent == null ? null : Number(r.product_value_cent),
    note: r.note ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export interface KolOrderCommentRow extends RowDataPacket {
  id: unknown;
  order_id: unknown;
  content: string;
  author_id: unknown;
  author_name: string | null;
  created_at: string | Date | null;
}

export function kolOrderCommentDtoOf(r: KolOrderCommentRow): KolOrderCommentDto {
  return {
    id: String(r.id),
    orderId: String(r.order_id),
    content: r.content,
    authorId: r.author_id == null ? null : String(r.author_id),
    authorName: r.author_name ?? null,
    createdAt: iso(r.created_at),
  };
}

export interface KolPaidPromotionRow extends RowDataPacket {
  id: unknown;
  order_id: unknown;
  platform: string;
  amount_cent: unknown;
  note: string | null;
  created_at: string | Date | null;
}

export function kolPaidPromotionDtoOf(r: KolPaidPromotionRow): KolPaidPromotionDto {
  return {
    id: String(r.id),
    orderId: String(r.order_id),
    platform: r.platform as KolPaidPromotionDto['platform'],
    amountCent: Number(r.amount_cent ?? 0),
    note: r.note ?? null,
    createdAt: iso(r.created_at),
  };
}

export interface KolReceiptRow extends RowDataPacket {
  order_id: unknown;
  order_no: string;
  title: string;
  kol_id: unknown;
  kol_nickname_snapshot: string;
  brand_id: unknown;
  brand_name_snapshot: string;
  gross_amount_cent: unknown;
  receipt_status: string;
  received_amount_cent: unknown;
  received_at: string | null;
  received_method: string | null;
  receipt_note: string | null;
  accept_date: unknown;
  submit_date: unknown;
  settled: unknown;
}

export function kolReceiptDtoOf(r: KolReceiptRow): KolReceiptDto {
  const grossCent = Number(r.gross_amount_cent ?? 0);
  const receivedCent = Number(r.received_amount_cent ?? 0);
  const status = r.receipt_status as KolReceiptDto['status'];
  // 免收（WAIVED）等同于「不再等这笔钱」，未收金额算 0；
  // 其余情况用 max(0, ...) 兜底，宁可显示 0 也不让报表出现负数。
  const outstandingCent =
    status === 'WAIVED' ? 0 : Math.max(0, grossCent - receivedCent);
  return {
    orderId: String(r.order_id),
    orderNo: r.order_no,
    title: r.title,
    kolId: String(r.kol_id),
    kolNickname: r.kol_nickname_snapshot,
    brandId: String(r.brand_id),
    brandName: r.brand_name_snapshot,
    grossCent,
    receivedCent,
    outstandingCent,
    status,
    receivedAt: r.received_at ?? null,
    receivedMethod: r.received_method ?? null,
    receiptNote: r.receipt_note ?? null,
    acceptDate: dateOnly(r.accept_date),
    submitDate: dateOnly(r.submit_date),
    settled: Boolean(Number(r.settled ?? 0)),
  };
}

export interface KolTodoRow extends RowDataPacket {
  id: unknown;
  content: string;
  priority: string;
  category: string;
  completed: unknown;
  due_date: unknown;
  order_id: unknown;
  order_no: string | null;
  brand_id: unknown;
  brand_name: string | null;
  note: string | null;
  created_at: string | Date | null;
  updated_at: string | Date | null;
}

export function kolTodoDtoOf(r: KolTodoRow): KolTodoDto {
  return {
    id: String(r.id),
    content: r.content,
    priority: r.priority as KolTodoDto['priority'],
    category: r.category,
    completed: Boolean(Number(r.completed ?? 0)),
    /** DATE 列只取日期部分：带上 00:00:00 会让日历分组多一次字符串截断 */
    dueDate: dateOnly(r.due_date) ?? '',
    orderId: r.order_id == null ? null : String(r.order_id),
    orderNo: r.order_no ?? null,
    brandId: r.brand_id == null ? null : String(r.brand_id),
    brandName: r.brand_name ?? null,
    note: r.note ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export interface KolAssetRow extends RowDataPacket {
  id: unknown;
  order_id: unknown;
  order_no_snapshot: string | null;
  brand_name_snapshot: string | null;
  product_name: string;
  product_value_cent: unknown;
  image_urls: unknown;
  sale_status: string;
  sold_amount_cent: unknown;
  sold_date: unknown;
  note: string | null;
  created_at: string | Date | null;
}

export function kolAssetDtoOf(r: KolAssetRow): KolAssetDto {
  return {
    id: String(r.id),
    orderId: r.order_id == null ? null : String(r.order_id),
    orderNo: r.order_no_snapshot ?? null,
    brandName: r.brand_name_snapshot ?? null,
    productName: r.product_name,
    productValueCent: Number(r.product_value_cent ?? 0),
    imageUrls: asUrlArray(r.image_urls),
    saleStatus: r.sale_status as KolAssetDto['saleStatus'],
    /** 未卖出时是 0 而不是标价：用标价冒充收益是最容易骗自己的一步 */
    soldAmountCent: Number(r.sold_amount_cent ?? 0),
    soldDate: dateOnly(r.sold_date),
    note: r.note ?? null,
    createdAt: iso(r.created_at),
  };
}

