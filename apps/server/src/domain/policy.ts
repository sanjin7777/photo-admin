/**
 * 纯业务规则层（无 DB 依赖，模块 6 可直接做单元验证）。
 * 所有金额单位为「分」的整数；时间入参一律带时区 ISO 或 UTC DATETIME 字面值。
 */
import {
  BIZ_CODES,
  FREE_CANCEL_BEFORE_HOURS,
  MAX_SESSION_SWITCH_SELF,
  refundAmountOf,
  satisfiesLevel,
  satisfiesVisibility,
  type BalanceTxnDirection,
  type EventVisibility,
  type MemberLevel,
} from '@photo/shared';

/**
 * 退款金额计算已上收到 @photo/shared（`refund.ts`），前后端共用同一实现：
 * 前端要在用户点「取消」之前就告知能退多少，若两端各写一份迟早会漂移。
 */
export { refundAmountOf };

/** 账本内部操作 → 流水方向。SETTLE 与 DEBIT 都记为 OUT，但动的是不同余额桶。 */
export type LedgerOp = 'FREEZE' | 'SETTLE' | 'UNFREEZE' | 'CREDIT' | 'DEBIT';
const DIRECTION_OF: Readonly<Record<LedgerOp, BalanceTxnDirection>> = {
  FREEZE: 'FREEZE',
  SETTLE: 'OUT',
  UNFREEZE: 'UNFREEZE',
  CREDIT: 'IN',
  DEBIT: 'OUT',
};

export interface BalanceState {
  availableCent: number;
  frozenCent: number;
  direction: BalanceTxnDirection;
}

/** 余额不足或金额非法时返回 null；调用方据此在事务内抛错，绝不产生负余额 */
export function computeBalanceAfter(
  op: LedgerOp,
  amountCent: number,
  availableCent: number,
  frozenCent: number,
): BalanceState | null {
  if (!Number.isSafeInteger(amountCent) || amountCent <= 0) return null;
  const direction = DIRECTION_OF[op];
  switch (op) {
    case 'FREEZE':
      if (availableCent < amountCent) return null;
      return { availableCent: availableCent - amountCent, frozenCent: frozenCent + amountCent, direction };
    case 'SETTLE':
      if (frozenCent < amountCent) return null;
      return { availableCent, frozenCent: frozenCent - amountCent, direction };
    case 'UNFREEZE':
      if (frozenCent < amountCent) return null;
      return { availableCent: availableCent + amountCent, frozenCent: frozenCent - amountCent, direction };
    case 'CREDIT':
      return { availableCent: availableCent + amountCent, frozenCent, direction };
    case 'DEBIT':
      if (availableCent < amountCent) return null;
      return { availableCent: availableCent - amountCent, frozenCent, direction };
  }
}

function parseUtc(value: string): number {
  return Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
}

export interface RegisterableEvent {
  status: string;
  visibility: EventVisibility;
  /** 人工分批报名门槛（点2）：此刻允许报名的最低等级；缺省 NONE 表示不设门槛 */
  registerMinLevel?: MemberLevel;
  registrationOpenAt: string;
  registrationCloseAt: string;
}

export interface RegisterableSession {
  status: string;
  startAt: string;
  endAt: string;
  capacity: number;
  capacityUsed: number;
  /** PROXY = 代拍：不占用常规时段，按整场结束时间判断可否预约 */
  kind?: string;
}

export interface RegistrationDecision {
  ok: boolean;
  reasonCode: number | null;
}

export interface RegistrationInput {
  event: RegisterableEvent;
  session: RegisterableSession;
  level: MemberLevel;
  priceCent: number;
  /** 单席折后价（用券后）；缺省等于 priceCent。批量总价校验仍由调用方完成 */
  payableCent?: number;
  /** 仅 VIP/SVIP 有余额；非会员走线下支付，不做余额校验 */
  hasBalance: boolean;
  availableCent: number;
  now?: Date;
}

/**
 * 校验链顺序固定：活动状态/时间窗 → 可见性 → 人工报名门槛 → 余额（仅会员）→ 时段容量
 *
 * 代拍（kind=PROXY）不按自身时间判断：它的 start_at 只是整场首场的开始时间，
 * 代拍本身不受「必须在该时段开始前报名」的限制，只要整场还没结束就能约。
 */
export function decideRegistration(input: RegistrationInput): RegistrationDecision {
  const { event, session, level, priceCent, hasBalance, availableCent } = input;
  const t = (input.now ?? new Date()).getTime();
  const isProxy = (session as { kind?: string }).kind === 'PROXY';
  if (
    event.status !== 'REGISTRATION_OPEN' ||
    session.status !== 'OPEN' ||
    t < parseUtc(event.registrationOpenAt) ||
    t >= parseUtc(event.registrationCloseAt) ||
    // 代拍以「整场结束」为界，常规时段以「该时段开始」为界
    (isProxy ? t >= parseUtc(session.endAt) : t >= parseUtc(session.startAt))
  ) {
    return { ok: false, reasonCode: BIZ_CODES.EVENT_NOT_OPEN };
  }
  if (!satisfiesVisibility(level, event.visibility)) {
    return { ok: false, reasonCode: BIZ_CODES.LEVEL_INSUFFICIENT };
  }
  // 点2：人工分批报名。看得到（过可见性）不代表此刻报得了——运营手动从 SVIP→VIP→NONE 放开
  if (!satisfiesLevel(level, event.registerMinLevel ?? 'NONE')) {
    return { ok: false, reasonCode: BIZ_CODES.REGISTRATION_LEVEL_GATE };
  }
  if (hasBalance && availableCent < (input.payableCent ?? priceCent)) {
    return { ok: false, reasonCode: BIZ_CODES.BALANCE_INSUFFICIENT };
  }
  // 代拍不限人数：不占常规时段名额，跳过容量校验
  if (!isProxy && session.capacityUsed >= session.capacity) {
    // 候补已下线：满员即拒绝。容量并发一致性由调用方的条件 UPDATE 兜底。
    return { ok: false, reasonCode: BIZ_CODES.EVENT_FULL };
  }
  return { ok: true, reasonCode: null };
}

/**
 * 按等级取价：SVIP 无专属价时回退 VIP 价，再回退公开价。
 * 会员价缺失不应导致报名失败，否则运营漏配一档就没人能报名。
 */
export function pickPrice(
  prices: ReadonlyArray<{ level: string; priceCent: number }>,
  level: MemberLevel,
): number {
  const find = (lv: string) => prices.find((p) => p.level === lv)?.priceCent;
  if (level === 'SVIP') return find('SVIP') ?? find('VIP') ?? find('PUBLIC') ?? 0;
  if (level === 'VIP') return find('VIP') ?? find('PUBLIC') ?? 0;
  return find('PUBLIC') ?? 0;
}

export function canCancel(
  freeCancelBeforeHours: number = FREE_CANCEL_BEFORE_HOURS,
  startAt: string,
  now: Date = new Date(),
): boolean {
  return parseUtc(startAt) - now.getTime() >= freeCancelBeforeHours * 3_600_000;
}

export function voteWindowOpen(openAt: string, closeAt: string, now: Date = new Date()): boolean {
  const t = now.getTime();
  return t >= parseUtc(openAt) && t < parseUtc(closeAt);
}

/* ---------------- 场次状态的「时间口径」推导 ---------------- */

/**
 * 场次的展示状态。
 *
 * 为什么需要它：`events.status` 是一个**纯手工字段**——发布时置为
 * REGISTRATION_OPEN，之后 REGISTRATION_CLOSED → ONGOING → FINISHED 这条链
 * 从来没有任何代码推进（没有定时任务，也没有读路径回填）。于是只要运营
 * 不发「取消」，一场去年办完的活动在后台永远显示「报名中」，看板上
 * 「N 个报名中」也永远虚高。
 *
 * 这不影响能不能报名——`decideRegistration` 自己会按 registration_close_at
 * 与时段 start_at 拦人（BIZ_CODES.EVENT_NOT_OPEN），状态的展示滞后只是
 * 误导运营。所以这里做的是**展示层推导**：不改库、不改写接口，只在
 * DTO 里下发一个按时间算出来的 displayStatus，前端渲染与筛选都用它。
 *
 * 两条不推导的例外：
 * - DRAFT / CANCELLED：这两个是人的意志（还没发布 / 主动取消），时间推不动。
 * - PUBLISHED（已发布未开报）：恢复取消时按窗口二分出来的中间态，时间到了
 *   就直接推进到下一个真实阶段，否则后台会留一个「已发布」而实际已在收人。
 */
export interface EventStatusTimingInput {
  /** 库里存的原始状态 */
  status: string;
  registrationCloseAt: string;
  startAt: string;
  endAt: string;
}

export function displayEventStatusOf(input: EventStatusTimingInput, now: Date = new Date()): string {
  const { status } = input;
  // 人的意志优先：草稿没发布、已取消就是已取消，都不能被时间改写
  if (status === 'DRAFT' || status === 'CANCELLED') return status;
  const t = now.getTime();
  if (t >= parseUtc(input.endAt)) return 'FINISHED';
  if (t >= parseUtc(input.startAt)) return 'ONGOING';
  if (t >= parseUtc(input.registrationCloseAt)) return 'REGISTRATION_CLOSED';
  // 还没到报名截止：能报就是报名中；PUBLISHED 这种中间态也一并归到报名中，
  // 免得后台出现一个「已发布」而实际正在收人的场次让人以为不能报
  return 'REGISTRATION_OPEN';
}

/* ---------------- 同场次内更换时间段 ---------------- */

/**
 * 改期判定所需的报名侧事实（由调用方在事务内查好再传进来，本函数不碰 DB）。
 *
 * `restricted` / `conflict` 刻意收成布尔而不是让本函数去查：
 * 判定逻辑要能被 verify 直接喂数据断言，查库的部分留在模块里由真实接口实测覆盖。
 */
export interface SessionSwitchInput {
  /** 报名当前状态 */
  status: string;
  /** 报名所属场次 id */
  eventId: string;
  /** 报名当前所在时段；旧数据可能为 null */
  from: { id: string; kind?: string; startAt: string } | null;
  /** 目标时段 */
  to: { id: string; eventId: string; kind?: string; status: string; startAt: string; capacity: number; capacityUsed: number };
  /** 该用户在目标时段命中回避名单 */
  restricted: boolean;
  /** 目标时段与该用户其它活跃报名时间重叠（不含正在改的这条） */
  conflict: boolean;
  /** 已改期次数 */
  switchCount: number;
  /** 该场次退款政策里的免费取消提前量（小时） */
  freeCancelBeforeHours: number;
  now?: Date;
}

/**
 * 改期可选状态：只有「名额还活着、人还没到场」的两种。
 *
 * 为什么排除 CHECKED_IN：人已经签到入场了，再把报名挪到别的时段等于伪造出勤记录。
 * 为什么排除 REFUND_PENDING / REFUNDED：退款单已经挂在旧时段上，挪走会让退款对不上账。
 */
const SWITCHABLE_STATUSES: readonly string[] = ['PENDING_PAYMENT', 'CONFIRMED'];

export interface SessionSwitchDecision {
  ok: boolean;
  reasonCode: number | null;
  /** 直接展示给用户的中文原因；ok 时为 null */
  reason: string | null;
}

/**
 * 同场次内改时段的可否判定（纯函数）。
 *
 * 校验链顺序固定：归属场次 → 报名状态 → 是否原地 → 时段类型 → 目标时段状态/是否已开始
 *   → 容量 → 回避名单 → 时间冲突 → 自助限次与取消窗口。
 * 把「容量」放在「回避/冲突」之前是刻意的：满员是最常见也最无争议的原因，
 * 先告诉用户「满了」比先告诉他「你被回避了」体验好得多。
 *
 * 两档口径：
 * - 自助（admin=false）：受改期次数上限与免费取消窗口约束。改期本质是「退掉旧位」，
 *   若旧时段已过免费取消截止时间还允许改，就成了绕过取消窗口的后门。
 * - 后台（admin=true）：不限次、不看取消窗口、允许场次已关闭报名（现场调度）。
 *   但**容量、场次归属、报名状态、时段类型这四条后台也不能越过**——
 *   前三条越过就是超卖/串场/伪造出勤，第四条越过会把代拍与常规出勤混在一起。
 * - force=true（仅后台）：额外越过回避名单，与后台手动录入同口径。
 */
export function decideSessionSwitch(
  input: SessionSwitchInput,
  opts: { admin?: boolean; force?: boolean } = {},
): SessionSwitchDecision {
  const admin = opts.admin === true;
  const force = admin && opts.force === true;
  const t = (input.now ?? new Date()).getTime();
  const deny = (reasonCode: number, reason: string): SessionSwitchDecision => ({ ok: false, reasonCode, reason });
  const isProxy = (kind?: string): boolean => kind === 'PROXY';

  if (input.to.eventId !== input.eventId) {
    return deny(BIZ_CODES.SESSION_SWITCH_CROSS_EVENT, '只能在同一场次内更换时间段');
  }
  if (!SWITCHABLE_STATUSES.includes(input.status)) {
    return deny(BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, '该报名当前状态不支持改期（已签到 / 已取消 / 退款中）');
  }
  if (input.from && input.from.id === input.to.id) {
    return deny(BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, '已经在该时段，无需更换');
  }
  // 代拍与常规时段的计费与出勤口径不同，互改须走「取消 + 重新报名」
  if (isProxy(input.from?.kind) !== isProxy(input.to.kind)) {
    return deny(BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, '代拍与常规时段不能互相更换，请联系客服处理');
  }
  if (input.to.status !== 'OPEN') {
    return deny(BIZ_CODES.EVENT_NOT_OPEN, '该时段已关闭报名');
  }
  // 已开演的时段不能往里挪人：现场名单已经定了
  if (t >= parseUtc(input.to.startAt)) {
    return deny(BIZ_CODES.EVENT_NOT_OPEN, '该时段已开始，不能再改入');
  }
  if (!isProxy(input.to.kind) && input.to.capacityUsed >= input.to.capacity) {
    return deny(BIZ_CODES.EVENT_FULL, '该时段名额已满');
  }
  if (input.restricted && !force) {
    return deny(BIZ_CODES.SESSION_RESTRICTED, '该时段暂不可选，请选择其他时段');
  }
  if (input.conflict) {
    return deny(BIZ_CODES.SCHEDULE_CONFLICT, '该时段与你已报名的其它场次时间冲突');
  }
  if (!admin) {
    if (input.switchCount >= MAX_SESSION_SWITCH_SELF) {
      return deny(BIZ_CODES.SESSION_SWITCH_LIMIT, `更换时间段次数已用完（上限 ${MAX_SESSION_SWITCH_SELF} 次），请联系客服`);
    }
    // 旧时段已过免费取消截止时间：改期等价于退旧位，不能借改期绕过取消窗口
    if (input.from && !canCancel(input.freeCancelBeforeHours, input.from.startAt, input.now)) {
      return deny(BIZ_CODES.REFUND_WINDOW_CLOSED, '原时段已超过可取消时间，请联系客服处理');
    }
  }
  return { ok: true, reasonCode: null, reason: null };
}
