/**
 * 本地 Mock API —— 通过 Vite 中间件接管 /api/v1，让前端在没有后端、没有数据库的
 * 情况下也能跑通全部页面与权限分支。
 *
 * 用法：npm run dev:mock（等价于 vite --mode mock，读取 .env.mock 的 VITE_USE_MOCK=true）
 *
 * 身份：登录后写一条 `pc_mock_uid` Cookie；后续请求按该 Cookie 还原账号，
 * 所以换个账号登录就能验证「管理员 / 运营 / 财务 / SVIP / VIP / 普通用户」的界面差异。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { capabilitiesFor } from '../packages/shared/src/capabilities';
import { MAX_SESSION_SWITCH_SELF } from '../packages/shared/src/constants';
import { BIZ_CODES } from '../packages/shared/src/errors';
import { couponDiscountOf } from '../packages/shared/src/schemas/coupon';
import { splitCommission } from '../packages/shared/src/kol';
import { LEGAL_VERSION } from '../packages/shared/src/legal';
import type {
  KolBrandDto, KolOrderDto, KolProfileDto, KolPublishLinkDto, KolSettlementDetailDto, KolSettlementOrderDto,
} from '../packages/shared/src/types/kol';
import {
  ACCOUNTS, ALL_EVENTS, AUDIT_LOGS, COUPONS, EVENT_PUBLIC, EVENT_SVIP, IMPORT_PREVIEW_ROWS, MODELS,
  PERMISSION_LOGS, POSTER_SETTINGS, REFUNDS, REGISTRATIONS, SCENES, VOTE_DRAFT, VOTE_OPEN, VOTE_PUBLISHED, VOTE_VOTERS, mockDisplayStatusOf, mockUserOf,
  type MockAccount,
} from './data';

const MOCK_PASSWORD = 'mock123456';
/** 演示账号默认视为已同意当前协议，避免每次登录都弹窗；新版本发布时从这里移除即可复现拦截 */
const CONSENTED = new Set<string>(ACCOUNTS.map((a) => a.id));

/** 本地演示用邀请码（进程内可变，重启 dev server 会重置） */
interface MockInviteCode {
  id: string;
  code: string;
  status: 'UNUSED' | 'USED' | 'REVOKED';
  createdBy: string;
  /** 生成人昵称：与微信号一起显示，避免列表只剩一个账号串 */
  createdByNickname: string | null;
  usedByWechatId: string | null;
  usedByNickname: string | null;
  usedAt: string | null;
  expiresAt: string | null;
  note: string | null;
  createdAt: string;
}
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const nowIso = (): string => new Date().toISOString();
function randomCode(): string {
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}
/** 预置 3 个可直接用于本地注册联调的码（不含 0/1，符合邀请码格式规则） */
const INVITE_CODES: MockInviteCode[] = ['CATPAW26AB', 'CATPAW26CD', 'CATPAW26EF'].map((code, i) => ({
  id: String(i + 1),
  code,
  status: 'UNUSED',
  createdBy: 'mgr_catpaw',
  createdByNickname: '管理员',
  usedByWechatId: null,
  usedByNickname: null,
  usedAt: null,
  expiresAt: null,
  note: '本地演示码',
  createdAt: nowIso(),
}));

/**
 * 投票演示数据按统一形状收拢，便于像真实后端一样在进程内被修改。
 * 票数从 VOTE_VOTERS 明细推导，保证列表、实时面板与投票人表格口径一致。
 */
interface MockVoteCampaign {
  id: string;
  title: string;
  openAt: string;
  closeAt: string;
  status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'PUBLISHED';
  maxVotesPerUser: number;
  options: Array<{ id: string; campaignId: string; name: string; imageUrl: string | null; sort: number }>;
  updatedAt: string;
  [key: string]: unknown;
}
const ADMIN_VOTE_CAMPAIGNS = [VOTE_DRAFT, VOTE_OPEN, VOTE_PUBLISHED] as unknown as MockVoteCampaign[];

const votesOf = (campaignId: string) => VOTE_VOTERS[campaignId] ?? [];
function tallyOf(campaignId: string): Map<string, number> {
  const tally = new Map<string, number>();
  for (const v of votesOf(campaignId)) tally.set(v.optionId, (tally.get(v.optionId) ?? 0) + 1);
  return tally;
}
function lastVotedAtOf(campaignId: string): string | null {
  return votesOf(campaignId).reduce<string | null>((acc, v) => (!acc || v.votedAt > acc ? v.votedAt : acc), null);
}
/** 点C：投票直接关联模特；includeBody 控制身高/三围 gating（前台按会员，后台恒 true），与后端 campaignModelOf 一致 */
function voteModelOf(c: MockVoteCampaign, includeBody: boolean) {
  const mid = (c.modelId as string | null) ?? null;
  const m = mid ? MODELS.find((x) => x.id === mid) ?? null : null;
  if (!m) return null;
  return includeBody ? m : { ...m, heightCm: null, measurements: null };
}
const withVoteStats = (c: MockVoteCampaign) => ({
  ...c,
  model: voteModelOf(c, true),
  totalVotes: votesOf(c.id).length,
  lastVotedAt: lastVotedAtOf(c.id),
});

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => resolve(raw));
    req.on('error', () => resolve(''));
  });
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  const body = JSON.stringify({ code: 0, message: 'ok', data, traceId: 'mock-trace' });
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function fail(res: ServerResponse, code: number, message: string, status = 200, details?: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ code, message, data: null, details: details ?? null, traceId: 'mock-trace' }));
}

function currentAccount(req: IncomingMessage): MockAccount | null {
  const cookie = req.headers.cookie ?? '';
  const uid = /pc_mock_uid=([^;]+)/.exec(cookie)?.[1];
  if (!uid) return null;
  return ACCOUNTS.find((a) => a.id === uid) ?? null;
}

function capsOf(acc: MockAccount): string[] {
  return [...capabilitiesFor({ authenticated: true, level: acc.level, backendRoles: acc.roles })];
}

/** 可见场次：按等级过滤，与后端 satisfiesVisibility 同序；草稿由调用方另行排除。
 *  用 ALL_EVENTS（含历史演示场次），前台再按 scope/时间窗切分，与真实后端一致。 */
function visibleEvents(acc: MockAccount | null) {
  const rank = { NONE: 0, VIP: 1, SVIP: 2 } as const;
  const vis = { PUBLIC: 0, VIP: 1, SVIP: 2 } as const;
  const lv = acc?.level ?? 'NONE';
  return ALL_EVENTS.filter((e) => rank[lv] >= vis[e.visibility as keyof typeof vis]);
}

const LEVEL_RANK = { NONE: 0, VIP: 1, SVIP: 2 } as const;
const isMemberAcc = (acc: MockAccount | null): boolean => !!acc && (acc.level === 'VIP' || acc.level === 'SVIP');

/**
 * 前台场次：克隆并把模特身高/三围 gating 给会员（点3），与后端 modelDtoOf(includeBody) 一致。
 * 不修改共享种子对象，避免后台列表（应见全量）被污染。
 */
function publicEventOf(ev: typeof EVENT_PUBLIC, acc: MockAccount | null): typeof EVENT_PUBLIC {
  const member = isMemberAcc(acc);
  const model = ev.model && !member ? { ...ev.model, heightCm: null, measurements: null } : ev.model;
  /**
   * 多模特同步做会员 gating：非会员看到的每个模特都要脱敏。
   * 单模特场次 models 为空或只有一项，行为与之前一致。
   */
  const srcModels = (ev as { models?: unknown[] }).models;
  const models = Array.isArray(srcModels) && srcModels.length
    ? (member ? srcModels : srcModels.map((m) => ({ ...(m as object), heightCm: null, measurements: null })))
    : (model ? [model] : []);
  return { ...ev, model, models } as typeof EVENT_PUBLIC;
}

/**
 * 推导「展示状态」，与后端 `displayEventStatusOf` 同规则（实现放在 data.ts，
 * 供种子数据与路由共用，避免两处各写一份分支顺序写反）。
 */

/** 报名门槛（点2）：可见性已在 visibleEvents 过滤，这里只判 registerMinLevel */
function registerGateReason(ev: typeof EVENT_PUBLIC, acc: MockAccount | null): number | null {
  const lv = acc?.level ?? 'NONE';
  const need = (ev.registerMinLevel ?? 'NONE') as keyof typeof LEVEL_RANK;
  return LEVEL_RANK[lv] >= LEVEL_RANK[need] ? null : BIZ_CODES.REGISTRATION_LEVEL_GATE;
}

const paginate = <T>(list: T[], total = list.length) => ({ list, total, page: 1, pageSize: list.length });

/**
 * 真分页切片：后端已把 page/pageSize 下推到 SQL，mock 若继续返回全量，
 * 翻页按钮就成了摆设（点下一页还是同一批数据）。
 * 没有传分页参数时按全量返回，保持对旧调用的兼容。
 */
function pageArgs<T>(url: URL, list: T[]): { list: T[]; total: number; page: number; pageSize: number } {
  const total = list.length;
  const rawPage = Number(url.searchParams.get('page'));
  const rawSize = Number(url.searchParams.get('pageSize'));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const pageSize = Number.isFinite(rawSize) && rawSize >= 1 ? Math.min(100, Math.floor(rawSize)) : total || 20;
  return { list: list.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize };
}

/**
 * 日期范围筛选（与后端 localDayRangeUtc 同语义）：按本地自然日含首含尾。
 * mock 里直接比较本地日期字符串，不绕 UTC，演示数据看着更直观。
 */
function inDayRange(iso: string | null | undefined, from: string, to: string): boolean {
  if (!from && !to) return true;
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

/** 场景库进程内可变数据（点4）；venue 为所属场地，一个场地多个场景 */
interface MockScene {
  id: string; venue: string; name: string; address: string | null; description: string | null;
  photoUrls: string[]; capacity: number | null; createdAt: string; updatedAt: string;
}
const MOCK_SCENES: MockScene[] = SCENES.map((s) => ({ ...s, photoUrls: [...s.photoUrls] }));

/** 优惠券进程内可变数据；EXPIRED 与后端一致，读时按 expiresAt 动态判定 */
type MockCouponStatus = 'UNUSED' | 'USED' | 'EXPIRED' | 'REVOKED';
interface MockCoupon {
  id: string; userId: string; title: string; type: 'DISCOUNT' | 'AMOUNT';
  discountBp: number | null; amountCent: number | null; minSpendCent: number; maxDiscountCent: number | null;
  expiresAt: string | null; status: 'UNUSED' | 'USED' | 'REVOKED';
  usedRegistrationId: string | null; usedAt: string | null;
  note: string | null; issuedBy: string | null; createdAt: string; updatedAt: string;
}
const MOCK_COUPONS: MockCoupon[] = COUPONS.map((c) => ({ ...c }));
const couponStatusOf = (c: MockCoupon): MockCouponStatus =>
  c.status === 'UNUSED' && c.expiresAt && Date.parse(c.expiresAt) <= Date.now() ? 'EXPIRED' : c.status;
const couponDtoOf = (c: MockCoupon) => ({ ...c, status: couponStatusOf(c) });

/** 按等级取价：与后端 pickPrice 同序（SVIP → VIP → PUBLIC） */
function priceOf(ev: typeof EVENT_PUBLIC, level: MockAccount['level']): number {
  const find = (lv: string) => ev.prices.find((p) => p.level === lv)?.priceCent;
  if (level === 'SVIP') return find('SVIP') ?? find('VIP') ?? find('PUBLIC') ?? 0;
  if (level === 'VIP') return find('VIP') ?? find('PUBLIC') ?? 0;
  return find('PUBLIC') ?? 0;
}

/**
 * 后台取消一条报名（单条 PATCH 与批量 CANCEL 共用）。
 *
 * 与真实服务端 `cancelRegistration` 保持同一套分支：
 * - 已进退款流程或已终态 → 幂等成功（真实端直接 return，这里回 'NOOP' 让批量能记进 skipped）
 * - 待支付/历史候补 → 直接 CANCELLED，退名额、退券，不产生退款单
 * - 其余 → REFUND_PENDING + 生成一张 REQUESTED 退款单
 *
 * **这里刻意不看 `canCancel` 的免费取消窗口**：运营接电话、现场发现人没来，
 * 卡在窗口上只能去数据库手改状态，等于绕过状态机、退款单和审计三样东西。
 * 会员自助那条路（`/registrations/:id/cancel`）仍然受限，两边口径不同是故意的。
 */
function mockAdminCancel(r: (typeof REGISTRATIONS)[number], reason?: string): 'NOOP' | 'CANCELLED' | 'REFUND_PENDING' {
  const settled = ['REFUND_PENDING', 'REFUNDED', 'CANCELLED', 'EXPIRED', 'COMPLETED'];
  if (settled.includes(r.status)) return 'NOOP';
  const noMoney = r.status === 'PENDING_PAYMENT' || r.status === 'WAITLISTED';
  const target = noMoney ? 'CANCELLED' : 'REFUND_PENDING';
  const now = nowIso();
  // 代拍不占名额、从不累加 capacity_used，退名额时也不能减（否则会把常规时段的计数减错）
  const sess = (r as { session?: { capacityUsed?: number; kind?: string } }).session;
  if (sess && sess.kind !== 'PROXY' && typeof sess.capacityUsed === 'number') {
    sess.capacityUsed = Math.max(0, sess.capacityUsed - 1);
  }
  if (target === 'CANCELLED') {
    // 钱还没收，不存在「退款待审期间券被挪用」的风险，直接退券
    const c = MOCK_COUPONS.find((x) => x.usedRegistrationId === r.id && x.status === 'USED');
    if (c) {
      c.status = 'UNUSED';
      c.usedRegistrationId = null;
      c.usedAt = null;
    }
  } else {
    const acct = ACCOUNTS.find((a) => a.id === r.userId);
    (REFUNDS as unknown as Array<Record<string, unknown>>).unshift({
      id: `ref${Date.now()}`,
      registrationId: r.id,
      amountCent: r.feeCent,
      reason: reason ?? null,
      status: 'REQUESTED',
      requestedBy: r.userId,
      requesterWechatId: r.userWechatId ?? acct?.wechatId ?? null,
      requesterNickname: r.userNickname ?? acct?.nickname ?? null,
      eventId: r.eventId,
      eventTitle: r.eventTitle,
      sessionId: r.sessionId,
      sessionLabel: r.sessionLabel,
      sessionStartAt: r.sessionStartAt,
      sessionEndAt: null,
      paymentStatus: r.paymentStatus,
      reviewedBy: null, reviewedAt: null, reviewRemark: null, balanceTxnId: null,
      settledBy: null, settledAt: null, settleRemark: null,
      createdAt: now, updatedAt: now,
    });
  }
  (r as { status: string }).status = target;
  (r as { cancelReason: string | null }).cancelReason = reason ?? null;
  (r as { updatedAt: string }).updatedAt = now;
  return target;
}

/**
 * 同场次内更换时间段（mock 版），与真实服务端 `decideSessionSwitch` 同一套判断顺序。
 *
 * 为什么这件事不需要动钱：价格按**场次**定（event_prices 唯一键是 event_id + level），
 * 不按时间段定，所以同场次换时段金额必然不变，不生成退款单、不动账本、不退券。
 *
 * 判断顺序刻意与真实端一致：跨场次 → 状态/原地/类型 → 时段开放 → 容量 → 回避 → 冲突 → 次数。
 * 容量放在回避与冲突之前，是因为满员最常见、也最没有争议。
 */
function mockSessionSwitchCheck(
  r: (typeof REGISTRATIONS)[number],
  targetSessionId: string,
  opts: { admin?: boolean; force?: boolean } = {},
): { ok: true; target: (typeof EVENT_PUBLIC)['sessions'][number] }
  | { ok: false; code: number; message: string } {
  const ev = r.event as typeof EVENT_PUBLIC;
  const target = (ev.sessions as Array<(typeof EVENT_PUBLIC)['sessions'][number]>)
    .find((s) => s.id === targetSessionId);
  // 目标时段必须属于同一场次：找不到就是跨场次（也覆盖了「时段被删」）
  if (!target) {
    return { ok: false, code: BIZ_CODES.SESSION_SWITCH_CROSS_EVENT, message: '只能在同一场次内更换时间段，换场次请先取消再重新报名' };
  }
  const cur = r.session as { id?: string; kind?: string; startAt?: string };
  if (r.status !== 'PENDING_PAYMENT' && r.status !== 'CONFIRMED') {
    return { ok: false, code: BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, message: '该报名当前不支持更换时间段' };
  }
  if (String(target.id) === String(cur.id)) {
    return { ok: false, code: BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, message: '该报名已在这个时间段' };
  }
  // 常规时段与代拍时段不能互改：代拍不占人数、价格口径也不同
  const curKind = cur.kind === 'PROXY' ? 'PROXY' : 'NORMAL';
  const tgtKind = (target as { kind?: string }).kind === 'PROXY' ? 'PROXY' : 'NORMAL';
  if (curKind !== tgtKind) {
    return { ok: false, code: BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, message: '常规时段与代拍时段不能互相更换' };
  }
  if (target.status !== 'OPEN' || Date.parse(target.startAt) <= Date.now()) {
    return { ok: false, code: BIZ_CODES.EVENT_NOT_OPEN, message: '当前不在报名时间内' };
  }
  // 代拍不占人数，容量对它无意义
  if (tgtKind !== 'PROXY' && target.capacityUsed >= target.capacity) {
    return { ok: false, code: BIZ_CODES.EVENT_FULL, message: '名额已满' };
  }
  const force = opts.admin === true && opts.force === true;
  if (!force && MOCK_AVOID_RULES.some(
    (x) => !x.revokedAt && x.sessionId === String(target.id) && x.blockedUserId === r.userId,
  )) {
    return { ok: false, code: BIZ_CODES.SESSION_RESTRICTED, message: '该时段暂不可选，请选择其他时段' };
  }
  if (!force) {
    // 排除自己：正在移动的这条报名不能跟自己撞车
    const conflict = REGISTRATIONS.some((x) => x.id !== r.id
      && x.userId === r.userId
      && (x.status === 'PENDING_PAYMENT' || x.status === 'CONFIRMED' || x.status === 'CHECKED_IN')
      && (x.session as { kind?: string }).kind !== 'PROXY'
      && Date.parse(x.session.startAt) < Date.parse(target.endAt)
      && Date.parse(x.session.endAt) > Date.parse(target.startAt));
    if (conflict) {
      return { ok: false, code: BIZ_CODES.SCHEDULE_CONFLICT, message: '该时段与你已报名的场次时间冲突' };
    }
  }
  // 自助限次、后台不限次（后台是运营替会员操作，卡次数只会逼人去数据库手改）
  const used = Number((r as { sessionSwitchCount?: number }).sessionSwitchCount ?? 0);
  if (!opts.admin && used >= MAX_SESSION_SWITCH_SELF) {
    return { ok: false, code: BIZ_CODES.SESSION_SWITCH_LIMIT, message: '更换时间段次数已用完，如需调整请联系客服' };
  }
  return { ok: true, target };
}

/** 把一条报名挪到目标时段：先占新位再放旧位，顺序不能反（反了会出现空窗白丢名额） */
function mockApplySessionSwitch(
  r: (typeof REGISTRATIONS)[number],
  target: (typeof EVENT_PUBLIC)['sessions'][number],
): void {
  const cur = r.session as { id?: string; kind?: string; capacityUsed?: number };
  const tgt = target as { capacityUsed: number; kind?: string };
  if (tgt.kind !== 'PROXY') tgt.capacityUsed += 1;
  if (cur.kind !== 'PROXY' && typeof cur.capacityUsed === 'number') {
    cur.capacityUsed = Math.max(0, cur.capacityUsed - 1);
  }
  const now = nowIso();
  Object.assign(r, {
    sessionId: target.id,
    session: target,
    sessionLabel: target.label,
    sessionStartAt: target.startAt,
    prevSessionId: cur.id ?? null,
    sessionSwitchedAt: now,
    sessionSwitchCount: Number((r as { sessionSwitchCount?: number }).sessionSwitchCount ?? 0) + 1,
    updatedAt: now,
  });
  // 人已经不在旧时段了，他设在该时段的回避规则继续挂着只会误拦别人
  for (const rule of MOCK_AVOID_RULES) {
    if (!rule.revokedAt && rule.sessionId === String(cur.id) && rule.ownerUserId === r.userId) {
      rule.revokedAt = now;
    }
  }
}

/**
 * 候选时段列表（只读快照，不加锁）：真实端也是这个口径——用户犹豫的几秒里名额本来就会变，
 * 一致性由提交时的条件更新保证，所以这里不必模拟锁。
 */
function mockSessionOptionsOf(
  r: (typeof REGISTRATIONS)[number],
  opts: { admin?: boolean } = {},
): Record<string, unknown> {
  const ev = r.event as typeof EVENT_PUBLIC;
  const cur = r.session as { id?: string };
  const used = Number((r as { sessionSwitchCount?: number }).sessionSwitchCount ?? 0);
  const options = (ev.sessions as Array<(typeof EVENT_PUBLIC)['sessions'][number]>).map((s) => {
    const isCurrent = String(s.id) === String(cur.id);
    const kind = (s as { kind?: string }).kind === 'PROXY' ? 'PROXY' : 'NORMAL';
    // 原地不动的项直接标「当前」，不再跑一遍判断（否则会得到「已在这个时间段」的误导文案）
    const check = isCurrent
      ? { ok: false as const, code: BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED, message: '当前时段' }
      : mockSessionSwitchCheck(r, String(s.id), { admin: opts.admin });
    return {
      sessionId: String(s.id),
      label: s.label,
      startAt: s.startAt,
      endAt: s.endAt,
      kind,
      status: s.status,
      capacity: s.capacity,
      capacityUsed: s.capacityUsed,
      remaining: kind === 'PROXY' ? null : Math.max(0, s.capacity - s.capacityUsed),
      isCurrent,
      canSwitch: isCurrent ? false : check.ok,
      reasonCode: isCurrent ? null : (check.ok ? null : check.code),
      reason: isCurrent ? null : (check.ok ? null : check.message),
    };
  });
  return {
    registrationId: r.id,
    eventId: r.eventId,
    eventTitle: ev.title,
    currentSessionId: cur.id ?? null,
    remainingSwitches: opts.admin ? null : Math.max(0, MAX_SESSION_SWITCH_SELF - used),
    options,
  };
}

/**
 * mock 的时段回避名单（内存态，进程内有效）。
 * 真实服务端落在 session_avoid_rules 表，语义一致：
 * 「某时段不接受某人报名」，且与 owner 取消报名联动撤销。
 */
const MOCK_AVOID_RULES: Array<{
  id: string; sessionId: string; ownerUserId: string | null; blockedUserId: string;
  note: string | null; createdBy: string | null; createdAt: string; revokedAt: string | null;
}> = [];

/* ---------------- KOL 商务：进程内台账（重启 dev server 会重置） ---------------- */
/**
 * Mock 与真实后端同口径：金额用 splitCommission 算（净额由减法得出），
 * 「是否已结算」也是算出来的——作废批次后商单自动回到可结算，与 NOT_SETTLED_SQL 一致。
 */
const KOL_NOW = () => new Date().toISOString();

let KOL_BRAND_SEQ = 2;
let KOL_PROFILE_SEQ = 2;
let KOL_ORDER_SEQ = 2;
let KOL_SETTLE_SEQ = 1;

const KOL_BRANDS: KolBrandDto[] = [
  {
    id: '1', name: '星野咖啡', industry: '餐饮',
    contacts: [{ name: '张对接', phone: '13800001111', note: null }],
    note: '月结 30 天', orderCount: 0, grossCent: 0,
    createdAt: KOL_NOW(), updatedAt: KOL_NOW(),
  },
];

const KOL_PROFILES: KolProfileDto[] = [
  {
    id: '1', modelId: null, nickname: '犬了个牙', realName: '演示达人', phone: '13900002222',
    avatarUrl: '/admin/posters/poster-catspaw.jpg',
    photoUrls: [
      '/admin/posters/poster-catspaw.jpg',
      '/admin/posters/poster-housekeeping.jpg',
      '/admin/logo.jpg',
    ],
    heightCm: 168,
    measurements: { bustCm: 84, waistCm: 62, hipCm: 90 },
    socials: [{ platform: 'XIAOHONGSHU', account: 'quanle', url: null }],
    defaultCommissionBps: 3000, settleMode: 'PERSONAL',
    bankInfo: '招商银行 6225****1234', taxNote: '个人劳务',
    status: 'ACTIVE', note: null, orderCount: 0, netTotalCent: 0,
    createdAt: KOL_NOW(), updatedAt: KOL_NOW(),
  },
];

const KOL_ORDERS: KolOrderDto[] = [];
const KOL_SETTLEMENTS: KolSettlementDetailDto[] = [];
/** 发布链接：按商单 id 存，保存是整组替换（与后端 DELETE + INSERT 同语义） */
const KOL_LINKS = new Map<string, KolPublishLinkDto[]>();

/** 近 n 个自然月的 `YYYY-MM`（升序，东八区口径），用于概览趋势补空月 */
function kolMonthKeysBack(count: number): string[] {
  const now = new Date(KOL_NOW());
  const base = new Date(now.getTime() + 8 * 3600 * 1000);
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

/** 已结算 = 出现在任何「非作废」批次的明细里；作废后自动变回未结算 */
function kolSettledOf(orderId: string): boolean {
  return KOL_SETTLEMENTS.some((s) => s.status !== 'VOID' && s.orders.some((o) => o.orderId === orderId));
}

function kolBrandWithStats(b: KolBrandDto): KolBrandDto {
  const list = KOL_ORDERS.filter((o) => o.brandId === b.id && o.status !== 'CANCELLED');
  return { ...b, orderCount: list.length, grossCent: list.reduce((s, o) => s + o.grossCent, 0) };
}

function kolProfileWithStats(p: KolProfileDto, sensitive: boolean): KolProfileDto {
  const list = KOL_ORDERS.filter((o) => o.kolId === p.id && o.status === 'COMPLETED');
  return {
    ...p,
    // 敏感字段按能力点决定下发 null 还是明文，与 kolProfileDtoOf(row, includeSensitive) 一致
    ...(sensitive ? {} : { bankInfo: null, taxNote: null }),
    orderCount: list.length,
    netTotalCent: list.reduce((s, o) => s + o.netCent, 0),
  };
}

function kolOrderView(o: KolOrderDto): KolOrderDto {
  const links = KOL_LINKS.get(o.id) ?? [];
  // 列表只给条数：详情才带明细，和后端 ORDER_SELECT 的子查询口径一致
  return { ...o, settled: kolSettledOf(o.id), publishLinkCount: links.length, publishLinks: [] };
}

function kolSettleView(s: KolSettlementDetailDto): KolSettlementDetailDto {
  return { ...s, orders: s.orders.map((o) => ({ ...o })) };
}

export async function mockHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/^\/api\/v1/, '');
  const method = (req.method ?? 'GET').toUpperCase();
  const acc = currentAccount(req);
  const caps = acc ? capsOf(acc) : [];

  const needAuth = (): boolean => {
    if (!acc) { fail(res, BIZ_CODES.UNAUTHORIZED, '请先登录', 401); return true; }
    return false;
  };
  const needCap = (cap: string): boolean => {
    if (!acc) { fail(res, BIZ_CODES.UNAUTHORIZED, '请先登录', 401); return true; }
    if (!caps.includes(cap)) { fail(res, BIZ_CODES.FORBIDDEN, '没有该操作的权限', 403); return true; }
    return false;
  };

  /* ---------------- 认证 ---------------- */
  if (path === '/auth/login' && method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}') as { wechatId?: string; password?: string };
    const target = ACCOUNTS.find((a) => a.wechatId === body.wechatId);
    if (!target || (body.password ?? '') !== (target.password ?? MOCK_PASSWORD)) {
      fail(res, BIZ_CODES.INVALID_CREDENTIALS, '账号或密码错误');
      return;
    }
    res.setHeader('Set-Cookie', `pc_mock_uid=${target.id}; Path=/; SameSite=Lax`);
    json(res, { user: mockUserOf(target), expiresIn: 900 });
    return;
  }
  if (path === '/auth/register' && method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}') as {
      wechatId?: string; nickname?: string; inviteCode?: string; agreed?: boolean;
    };
    if (body.agreed !== true) {
      fail(res, BIZ_CODES.INVALID_PARAM, '请阅读并同意用户协议与隐私政策');
      return;
    }
    const code = (body.inviteCode ?? '').trim().toUpperCase();
    const invite = INVITE_CODES.find((c) => c.code === code);
    if (!invite || invite.status === 'REVOKED') {
      fail(res, BIZ_CODES.INVITE_CODE_INVALID, '邀请码无效，请向管理员获取');
      return;
    }
    if (invite.status === 'USED') {
      fail(res, BIZ_CODES.INVITE_CODE_USED, '该邀请码已被使用');
      return;
    }
    if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) {
      fail(res, BIZ_CODES.INVITE_CODE_EXPIRED, '邀请码已过期，请向管理员重新获取');
      return;
    }
    if (ACCOUNTS.some((a) => a.wechatId === body.wechatId)) {
      fail(res, BIZ_CODES.INVALID_PARAM, '该微信号已被注册');
      return;
    }
    invite.status = 'USED';
    invite.usedByWechatId = body.wechatId ?? '';
    invite.usedByNickname = body.nickname ?? null;
    invite.usedAt = nowIso();
    json(res, {
      id: '99', wechatId: body.wechatId ?? '', nickname: body.nickname ?? '',
      level: 'NONE', roles: [], invitedByCode: code, createdAt: nowIso(), updatedAt: nowIso(),
    }, 201);
    return;
  }
  if (path === '/auth/logout' && method === 'POST') {
    res.setHeader('Set-Cookie', 'pc_mock_uid=; Path=/; Max-Age=0');
    json(res, null);
    return;
  }
  if (path === '/auth/refresh' && method === 'POST') { json(res, { expiresIn: 900 }); return; }

  if (path === '/me') { if (needAuth()) return; json(res, mockUserOf(acc!)); return; }
  if (path === '/me/capabilities') {
    if (needAuth()) return;
    json(res, { capabilities: caps, backendRoles: acc!.roles, level: acc!.level });
    return;
  }
  if (path === '/me/password' && method === 'POST') {
    if (needAuth()) return;
    const body = JSON.parse((await readBody(req)) || '{}') as { oldPassword?: string; newPassword?: string };
    if ((body.oldPassword ?? '') !== (acc!.password ?? MOCK_PASSWORD)) {
      fail(res, BIZ_CODES.INVALID_CREDENTIALS, '当前密码不正确');
      return;
    }
    if ((body.newPassword ?? '') === body.oldPassword) {
      fail(res, BIZ_CODES.INVALID_PARAM, '新密码不能与当前密码相同');
      return;
    }
    acc!.password = body.newPassword;
    acc!.mustChangePassword = false;
    json(res, mockUserOf(acc!));
    return;
  }
  if (path === '/me/consents') {
    if (needAuth()) return;
    if (method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}') as { agreed?: boolean };
      if (body.agreed !== true) {
        fail(res, BIZ_CODES.INVALID_PARAM, '请阅读并勾选同意');
        return;
      }
      CONSENTED.add(acc!.id);
    }
    const ok = CONSENTED.has(acc!.id);
    json(res, {
      termsVersion: LEGAL_VERSION, privacyVersion: LEGAL_VERSION,
      agreedTerms: ok, agreedPrivacy: ok, needConsent: !ok,
    });
    return;
  }
  if (path === '/me/coupons' && method === 'GET') {    if (needAuth()) return;
    const order: Record<MockCouponStatus, number> = { UNUSED: 0, USED: 1, EXPIRED: 2, REVOKED: 3 };
    const rows = MOCK_COUPONS
      .filter((c) => c.userId === acc!.id)
      .map(couponDtoOf)
      .sort((a, b) => order[a.status] - order[b.status]
        || (Date.parse(a.expiresAt ?? '') || 0) - (Date.parse(b.expiresAt ?? '') || 0));
    json(res, rows);
    return;
  }

  /* ---------------- 场次 ---------------- */
  if (path === '/events') {
    /**
     * 与真实后端同口径：scope=upcoming（尚未开始，默认）/ past（已开始，仅登录）。
     * 近期排序「报名中优先」：报名窗口已关的场次不再因开始时间早而把可报名的
     * 场次挤到第二页。历史按最近结束优先。分页用 pageArgs 真切片。
     */
    const scope = url.searchParams.get('scope') === 'past' ? 'past' : 'upcoming';
    if (scope === 'past' && !acc) { json(res, pageArgs(url, [])); return; }
    const nowMs = Date.now();
    const list = visibleEvents(acc)
      .filter((e) => e.status !== 'DRAFT')
      .filter((e) => (scope === 'past'
        ? Date.parse(e.startAt) <= nowMs
        : Date.parse(e.startAt) > nowMs));
    const isOpen = (e: typeof EVENT_PUBLIC) =>
      e.status === 'REGISTRATION_OPEN' && Date.parse(e.registrationCloseAt) > nowMs;
    list.sort((a, b) => (scope === 'past'
      ? Date.parse(b.startAt) - Date.parse(a.startAt)
      : Number(isOpen(b)) - Number(isOpen(a)) || Date.parse(a.startAt) - Date.parse(b.startAt)));
    json(res, pageArgs(url, list.map((e) => publicEventOf(e as typeof EVENT_PUBLIC, acc))));
    return;
  }
  const eventDetail = /^\/events\/([^/]+)$/.exec(path);
  if (eventDetail) {
    const ev = visibleEvents(acc).find((e) => e.id === eventDetail[1] && e.status !== 'DRAFT');
    if (!ev) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '场次不存在或不可见'); return; }
    json(res, publicEventOf(ev as typeof EVENT_PUBLIC, acc));
    return;
  }
  const eventAvail = /^\/events\/([^/]+)\/availability$/.exec(path);
  if (eventAvail) {
    // 候补已下线：满员即不可报名；报名门槛（点2）按 registerMinLevel 判定
    const ev = visibleEvents(acc).find((e) => e.id === eventAvail[1] && e.status !== 'DRAFT');
    if (!ev) { json(res, { canRegister: false, reasonCode: BIZ_CODES.RESOURCE_NOT_FOUND }); return; }
    const reason = registerGateReason(ev as typeof EVENT_PUBLIC, acc);
    // 回避名单：只回时段 id，不回「被谁排除」
    const restricted = acc
      ? MOCK_AVOID_RULES
        .filter((r) => !r.revokedAt && r.blockedUserId === acc!.id
          && (ev.sessions ?? []).some((s) => s.id === r.sessionId))
        .map((r) => r.sessionId)
      : [];
    /**
     * 逐时段判定：与真实服务端一致。
     * 只回整场一个 canRegister 会让「第1场满、第2场有位」时按钮被整体禁用。
     */
    const sessions = (ev.sessions ?? []) as Array<{
      id: string; status: string; startAt: string; endAt: string;
      capacity: number; capacityUsed: number; kind?: string;
    }>;
    const sessionChecks = sessions.map((s) => {
      let code: number | null = reason;
      if (code === null) {
        if (s.status !== 'OPEN') code = BIZ_CODES.EVENT_NOT_OPEN;
        else if (s.kind !== 'PROXY' && s.capacityUsed >= s.capacity) code = BIZ_CODES.EVENT_FULL;
        else if (restricted.includes(s.id)) code = BIZ_CODES.SESSION_RESTRICTED;
      }
      return { sessionId: s.id, canRegister: code === null, reasonCode: code };
    });
    const canRegister = sessionChecks.some((c) => c.canRegister);
    json(res, {
      canRegister,
      reasonCode: canRegister ? null : (sessionChecks.find((c) => c.reasonCode != null)?.reasonCode ?? reason),
      sessionChecks,
      restrictedSessionIds: restricted,
    });
    return;
  }
  const eventParticipants = /^\/events\/([^/]+)\/participants$/.exec(path);
  if (eventParticipants) {
    // SVIP 专属：只回昵称，不回微信号（与真实服务端口径一致）
    if (needAuth()) return;
    if (!acc!.level || acc!.level !== 'SVIP') { fail(res, BIZ_CODES.FORBIDDEN, '仅 SVIP 可查看'); return; }
    const ev = visibleEvents(acc).find((e) => e.id === eventParticipants[1] && e.status !== 'DRAFT');
    if (!ev) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '场次不存在或不可见'); return; }
    const sessions = (ev.sessions ?? []).map((s: { id: string; label: string }) => {
      const names = REGISTRATIONS
        .filter((r) => r.eventId === ev.id && r.sessionId === s.id
          && ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'].includes(r.status))
        .map((r) => ACCOUNTS.find((a) => a.id === r.userId)?.nickname ?? '会员');
      return { sessionId: String(s.id), label: s.label, count: names.length, nicknames: names, moreCount: 0 };
    });
    json(res, { eventId: String(ev.id), available: true, sessions });
    return;
  }

  /* ---------------- 报名 ---------------- */
  if (path === '/registrations/mine') {
    if (needAuth()) return;
    const rows = REGISTRATIONS.filter((r) => r.userId === acc!.id)
      .map((r) => ({ ...r, event: publicEventOf(r.event as typeof EVENT_PUBLIC, acc) }));
    json(res, paginate(rows));
    return;
  }
  if (path === '/registrations' && method === 'POST') {
    if (needAuth()) return;
    const body = JSON.parse((await readBody(req)) || '{}') as {
      sessionId?: string; ignoreConflict?: boolean; seats?: number; couponIds?: unknown;
    };
    // 与真实服务端一致：命中时段回避名单直接拒，文案中性
    if (MOCK_AVOID_RULES.some(
      (r) => !r.revokedAt && r.sessionId === body.sessionId && r.blockedUserId === acc!.id,
    )) {
      fail(res, BIZ_CODES.SESSION_RESTRICTED);
      return;
    }
    const allSessions = [...EVENT_PUBLIC.sessions, ...EVENT_SVIP.sessions];
    const target = allSessions.find((s) => s.id === body.sessionId);
    const ev = EVENT_PUBLIC.sessions.some((s) => s.id === body.sessionId)
      ? EVENT_PUBLIC
      : EVENT_SVIP.sessions.some((s) => s.id === body.sessionId) ? EVENT_SVIP : EVENT_PUBLIC;
    const ignore = body.ignoreConflict === true;
    // 代拍不参与时间冲突（与真实服务端一致）
    const isProxyTarget = (target as { kind?: string } | undefined)?.kind === 'PROXY';

    if (target && !ignore && !isProxyTarget) {
      // 与仍占位的报名（待支付/已确认/已签到）做时段重叠判断；已取消/已退款的不算
      const conflicts = REGISTRATIONS
        .filter((r) => r.userId === acc!.id)
        .filter((r) => r.status === 'PENDING_PAYMENT' || r.status === 'CONFIRMED' || r.status === 'CHECKED_IN')
        .filter((r) => new Date(r.session.startAt) < new Date(target.endAt)
          && new Date(r.session.endAt) > new Date(target.startAt))
        .map((r) => ({
          registrationId: r.id,
          eventId: r.eventId,
          eventTitle: r.event.title,
          sessionLabel: r.session.label,
          startAt: r.session.startAt,
          endAt: r.session.endAt,
        }));
      if (conflicts.length) {
        fail(res, BIZ_CODES.SCHEDULE_CONFLICT, '该时段与你已报名的场次时间冲突', 409, { conflicts });
        return;
      }
    }
    // 点2：人工分批报名门槛，与后端 decideRegistration 同序（冲突判定之后）；看得到不代表此刻报得了
    const gateReason = registerGateReason(ev as typeof EVENT_PUBLIC, acc);
    if (gateReason !== null) {
      fail(res, gateReason, '当前报名尚未开放到你的会员等级', 409);
      return;
    }
    // 与后端一致：一次请求生成 seats 条独立报名记录
    const seats = Math.max(1, Math.min(10, Number(body.seats ?? 1) || 1));
    const priceCent = priceOf(ev, acc!.level);
    const rawIds = Array.isArray(body.couponIds)
      ? body.couponIds.filter((x): x is string => typeof x === 'string') : [];
    const couponIds = [...new Set(rawIds)].sort();
    if (couponIds.length > seats) {
      fail(res, BIZ_CODES.INVALID_PARAM, '优惠券数量不能超过报名名额数');
      return;
    }
    if (couponIds.length && ev.allowCoupon === false) {
      fail(res, BIZ_CODES.COUPON_NOT_ALLOWED, '该场次不可使用优惠券');
      return;
    }
    const picked: MockCoupon[] = [];
    for (const id of couponIds) {
      const c = MOCK_COUPONS.find((x) => x.id === id && x.userId === acc!.id);
      if (!c || c.status !== 'UNUSED'
        || (c.expiresAt && Date.parse(c.expiresAt) <= Date.now())
        || c.minSpendCent > priceCent) {
        fail(res, BIZ_CODES.COUPON_INVALID, '优惠券不可用，请重新选择');
        return;
      }
      picked.push(c);
    }
    const now = nowIso();
    const batch = `mock-r-${Date.now()}`;
    const base = REGISTRATIONS[0];
    // 与真实服务端一致：会员扣积分即确认；非会员先「待支付」，确认收款后才转已确认
    const isMemberAcc = acc!.level === 'VIP' || acc!.level === 'SVIP';
    const created = Array.from({ length: seats }, (_, i) => {
      const c = picked[i];
      const discount = c ? couponDiscountOf(c, priceCent) : 0;
      return {
        ...base, id: `${batch}-${i}`,
        source: 'ONLINE' as const,
        status: (isMemberAcc ? 'CONFIRMED' : 'PENDING_PAYMENT') as 'CONFIRMED' | 'PENDING_PAYMENT',
        paymentStatus: (isMemberAcc ? 'NOT_REQUIRED' : 'UNPAID') as 'NOT_REQUIRED' | 'UNPAID',
        userId: acc!.id, userWechatId: acc!.wechatId, userNickname: acc!.nickname,
        eventId: ev.id, event: ev, eventTitle: ev.title,
        sessionId: target?.id ?? base.sessionId,
        session: target ?? base.session,
        sessionLabel: target?.label ?? base.sessionLabel,
        sessionStartAt: target?.startAt ?? base.sessionStartAt,
        feeCent: Math.max(0, priceCent - discount),
        originalFeeCent: priceCent,
        discountCent: discount,
        couponId: c?.id ?? null,
        couponTitle: c?.title ?? null,
        createdAt: now, updatedAt: now,
      };
    });
    picked.forEach((c, i) => {
      c.status = 'USED';
      c.usedRegistrationId = created[i]?.id ?? null;
      c.usedAt = now;
      c.updatedAt = now;
    });
    REGISTRATIONS.push(...created);
    json(res, { registrations: created, seats }, 201);
    return;
  }
  if (/^\/registrations\/[^/]+\/cancel$/.test(path)) {
    if (needAuth()) return;
    const regId = path.split('/')[2];
    const r = REGISTRATIONS.find((x) => x.id === regId && x.userId === acc!.id);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    // 待支付：无资金流动，直接取消并退券；已确认/会员单走退款待审（与真实服务端一致）
    if (r.status === 'PENDING_PAYMENT') {
      r.status = 'CANCELLED';
      r.updatedAt = nowIso();
      const c = MOCK_COUPONS.find((x) => x.usedRegistrationId === r.id && x.status === 'USED');
      if (c) { c.status = 'UNUSED'; c.usedRegistrationId = null; c.usedAt = null; }
      json(res, { id: r.id, status: 'CANCELLED' });
      return;
    }
    if (r.status === 'CONFIRMED') {
      r.status = 'REFUND_PENDING';
      r.updatedAt = nowIso();
    }
    json(res, { id: r.id, status: r.status });
    return;
  }

  /* ---------------- 同场次内更换时间段 ---------------- */
  const pubSwitchOptions = /^\/registrations\/([^/]+)\/session-options$/.exec(path);
  if (pubSwitchOptions && method === 'GET') {
    if (needAuth()) return;
    const r = REGISTRATIONS.find((x) => x.id === pubSwitchOptions[1] && x.userId === acc!.id);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    json(res, mockSessionOptionsOf(r));
    return;
  }
  const pubSwitch = /^\/registrations\/([^/]+)\/switch-session$/.exec(path);
  if (pubSwitch && method === 'POST') {
    if (needAuth()) return;
    const r = REGISTRATIONS.find((x) => x.id === pubSwitch[1] && x.userId === acc!.id);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    const body = JSON.parse((await readBody(req)) || '{}') as { sessionId?: string };
    const check = mockSessionSwitchCheck(r, String(body.sessionId ?? ''));
    if (!check.ok) { fail(res, check.code, check.message, 409); return; }
    mockApplySessionSwitch(r, check.target);
    json(res, { ...r, event: publicEventOf(r.event as typeof EVENT_PUBLIC, acc) });
    return;
  }

  /* ---------------- 余额与会员 ---------------- */
  if (path === '/balance') {
    if (needAuth()) return;
    const cent = acc!.balanceCent;
    if (cent == null) { json(res, { applicable: false, account: null }); return; }
    json(res, { applicable: true, account: { userId: acc!.id, availableCent: cent, frozenCent: 0, bonusGrantedCent: acc!.bonusCent ?? 0, version: 1, updatedAt: new Date().toISOString() } });
    return;
  }
  if (path === '/balance/transactions') {
    if (needAuth()) return;
    if (acc!.balanceCent == null) { json(res, paginate([])); return; }
    const list = [
      { id: 't1', accountUserId: acc!.id, accountWechatId: acc!.wechatId, accountNickname: acc!.nickname, direction: 'IN', amountCent: acc!.balanceCent, balanceAfterCent: acc!.balanceCent, bizType: 'MANUAL_ADJUST', bizId: 'seed', originTxnId: null, idempotencyKey: 'mock-1', operatorId: '1', remark: '种子入账', createdAt: new Date(Date.now() - 5 * 86400000).toISOString() },
      { id: 't2', accountUserId: acc!.id, accountWechatId: acc!.wechatId, accountNickname: acc!.nickname, direction: 'FREEZE', amountCent: 18900, balanceAfterCent: acc!.balanceCent, bizType: 'FREEZE', bizId: 'r1', originTxnId: null, idempotencyKey: 'mock-2', operatorId: null, remark: '报名冻结', createdAt: new Date(Date.now() - 3 * 86400000).toISOString() },
    ];
    if ((acc!.bonusCent ?? 0) > 0) {
      list.push({ id: 't3', accountUserId: acc!.id, accountWechatId: acc!.wechatId, accountNickname: acc!.nickname, direction: 'IN', amountCent: acc!.bonusCent!, balanceAfterCent: acc!.balanceCent, bizType: 'BONUS', bizId: 'seed-bonus', originTxnId: null, idempotencyKey: 'mock-3', operatorId: '1', remark: '充值赠送', createdAt: new Date(Date.now() - 4 * 86400000).toISOString() });
    }
    json(res, paginate(list));
    return;
  }
  if (path === '/memberships/mine') {
    if (needAuth()) return;
    if (acc!.level === 'NONE') { json(res, []); return; }
    json(res, [{
      id: 'm1', userId: acc!.id, level: acc!.level, status: 'ACTIVE',
      startAt: new Date(Date.now() - 30 * 86400000).toISOString(),
      expireAt: new Date(Date.now() + 300 * 86400000).toISOString(),
      source: 'GRANT', grantedBy: '1', grantReason: '演示数据', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }]);
    return;
  }

  /* ---------------- 投票 ---------------- */
  if (path === '/vote-campaigns') {
    if (needCap('vote:cast')) return;
    json(res, [VOTE_OPEN, VOTE_PUBLISHED].map((c) => ({
      id: c.id, eventId: c.eventId,
      eventTitle: c.eventId == null ? null : c.eventId === '1' ? EVENT_PUBLIC.title : EVENT_SVIP.title,
      title: c.title, status: c.status, openAt: c.openAt, closeAt: c.closeAt,
      optionCount: c.options.length,
      coverImageUrl: c.options.find((o) => o.imageUrl)?.imageUrl ?? null,
      myVoted: Boolean(c.myOptionId),
    })));
    return;
  }
  const voteDetail = /^\/vote-campaigns\/([^/]+)$/.exec(path);
  if (voteDetail) {
    if (needCap('vote:cast')) return;
    const c = [VOTE_OPEN, VOTE_PUBLISHED].find((x) => x.id === voteDetail[1]);
    if (!c) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '活动不存在'); return; }
    json(res, { ...c, model: voteModelOf(c, isMemberAcc(acc)) });
    return;
  }
  if (/^\/vote-campaigns\/[^/]+\/result$/.test(path)) {
    if (needCap('vote:result:read')) return;
    const id = path.split('/')[2];
    const c = ADMIN_VOTE_CAMPAIGNS.find((x) => x.id === id);
    if (c && c.status === 'DRAFT') { fail(res, BIZ_CODES.VOTE_CLOSED, '投票尚未开放'); return; }
    const tally = tallyOf(id);
    const total = votesOf(id).length;
    json(res, {
      campaignId: id, totalVotes: total, suppressed: false,
      options: c
        ? c.options.map((o) => ({
          optionId: o.id, name: o.name, voteCount: tally.get(o.id) ?? 0,
          ratio: total ? Number(((tally.get(o.id) ?? 0) / total).toFixed(3)) : null,
        }))
        : [],
    });
    return;
  }
  if (path === '/votes' && method === 'POST') {
    if (needCap('vote:cast')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as { campaignId?: string; optionId?: string };
    const c = ADMIN_VOTE_CAMPAIGNS.find((x) => x.id === body.campaignId);
    if (!c) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '投票活动不存在'); return; }
    if (c.status !== 'OPEN') { fail(res, BIZ_CODES.VOTE_CLOSED, '投票未开放或已截止'); return; }
    const opt = c.options.find((o) => o.id === body.optionId);
    if (!opt) { fail(res, BIZ_CODES.INVALID_PARAM, '方案不存在'); return; }
    // 进程内记录投票：一人一票、改投覆盖旧票，与后端一致；票数由 tallyOf 实时聚合，客户端轮询可见
    const list = VOTE_VOTERS[c.id] ?? (VOTE_VOTERS[c.id] = []);
    const record = { userId: acc!.id, wechatId: acc!.wechatId, nickname: acc!.nickname, optionId: opt.id, votedAt: nowIso() };
    const mine = list.findIndex((v) => v.userId === acc!.id);
    if (mine >= 0) list[mine] = record; else list.push(record);
    c.myOptionId = opt.id;
    json(res, { ...c, model: voteModelOf(c, isMemberAcc(acc)) });
    return;
  }

  /* ---------------- 管理端 ---------------- */
  if (path === '/admin/events') {
    if (needCap('admin:event:write')) return;
    if (method === 'POST') {
      // 新建一律落草稿，与真实服务端一致
      await readBody(req);
      json(res, { ...EVENT_PUBLIC, id: '9', title: '新建场次（草稿）', status: 'DRAFT' }, 201);
      return;
    }
    // 与后端同口径：status / visibility / keyword 下推，再按 page/pageSize 切片
    const status = (url.searchParams.get('status') ?? '').trim();
    const visibility = (url.searchParams.get('visibility') ?? '').trim();
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    // 筛选按「展示状态」而不是手工 status，否则筛「已结束」永远查不到东西
    const rows = ALL_EVENTS
      .map((e) => ({ ...e, displayStatus: mockDisplayStatusOf(e) }))
      .filter((e) => !status || e.displayStatus === status)
      .filter((e) => !visibility || e.visibility === visibility)
      .filter((e) => !kw || e.title.toLowerCase().includes(kw) || String(e.venue ?? '').toLowerCase().includes(kw));
    json(res, pageArgs(url, rows));
    return;
  }
  if (/^\/admin\/events\/[^/]+\/(cancel|restore|publish)$/.test(path)) {
    if (needCap('admin:event:write')) return;
    if (path.endsWith('/publish')) {
      const target = ALL_EVENTS.find((e) => e.id === path.split('/')[3]);
      if (target && target.status === 'DRAFT') (target as { status: string }).status = 'REGISTRATION_OPEN';
      json(res, target ?? { id: path.split('/')[3], status: 'REGISTRATION_OPEN' });
      return;
    }
    const isRestore = path.endsWith('/restore');
    json(res, { id: path.split('/')[3], status: isRestore ? 'REGISTRATION_OPEN' : 'CANCELLED' });
    return;
  }
  const adminEventPatch = /^\/admin\/events\/([^/]+)$/.exec(path);
  if (adminEventPatch && method === 'PATCH') {
    if (needCap('admin:event:write')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
    const base = ALL_EVENTS.find((e) => e.id === adminEventPatch[1]) ?? EVENT_PUBLIC;
    const sessions = Array.isArray(body.sessions)
      ? (body.sessions as Array<Record<string, unknown>>).map((s, i) => ({
          id: typeof s.id === 'string' ? s.id : `new-${i}`,
          eventId: base.id, label: String(s.label ?? `第${i + 1}场`),
          startAt: String(s.startAt ?? ''), endAt: String(s.endAt ?? ''),
          capacity: Number(s.capacity ?? 1), capacityUsed: 0, status: 'OPEN' as const,
        }))
      : base.sessions;
    // 进程内持久化标量字段（registerMinLevel / sceneId / visibility 等）+ 规范化时段，便于联调门槛与场景
    Object.assign(base, body, { sessions });
    json(res, base);
    return;
  }
  if (path === '/admin/registrations/lookup' && method === 'GET') {
    if (needCap('admin:registration:write')) return;
    const wechatId = (url.searchParams.get('wechatId') ?? '').trim();
    const target = ACCOUNTS.find((a) => a.wechatId === wechatId);
    if (!target) {
      fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, `微信号「${wechatId}」不存在`);
      return;
    }
    json(res, {
      id: target.id, wechatId: target.wechatId, nickname: target.nickname,
      level: target.level, status: target.frozen ? 'FROZEN' : 'ACTIVE',
      availableCent: target.balanceCent ?? null,
    });
    return;
  }
  if (path === '/admin/registrations/users' && method === 'GET') {
    if (needCap('admin:registration:write')) return;
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20));
    const rows = ACCOUNTS
      .filter((a) => !a.roles.includes('SUPER_ADMIN'))
      .filter((a) => !kw || a.wechatId.toLowerCase().includes(kw) || a.nickname.toLowerCase().includes(kw))
      .slice(0, limit)
      .map((a) => ({
        id: a.id, wechatId: a.wechatId, nickname: a.nickname,
        level: a.level, status: a.frozen ? 'FROZEN' : 'ACTIVE',
        // 手动录入弹窗靠这个字段判断「扣积分够不够」
        availableCent: a.balanceCent ?? null,
      }));
    json(res, rows);
    return;
  }
  if (path === '/admin/avoid-rules' && method === 'GET') {
    if (needCap('admin:registration:write')) return;
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
    const rows = MOCK_AVOID_RULES
      .filter((r) => !r.revokedAt && r.sessionId === sessionId)
      .map((r) => {
        const blocked = ACCOUNTS.find((a) => a.id === r.blockedUserId);
        const owner = ACCOUNTS.find((a) => a.id === r.ownerUserId);
        const session = ALL_EVENTS.flatMap((e) => e.sessions ?? []).find((s) => s.id === r.sessionId);
        return {
          id: r.id, sessionId: r.sessionId, sessionLabel: session?.label ?? '',
          eventId: (ALL_EVENTS.find((e) => (e.sessions ?? []).some((s) => s.id === r.sessionId))?.id ?? ''),
          ownerUserId: r.ownerUserId, ownerNickname: owner?.nickname ?? null,
          blockedUserId: r.blockedUserId, blockedNickname: blocked?.nickname ?? '',
          blockedWechatId: blocked?.wechatId ?? '',
          note: r.note, createdBy: r.createdBy, createdAt: r.createdAt,
        };
      });
    json(res, rows);
    return;
  }
  if (path === '/admin/avoid-rules' && method === 'POST') {
    if (needCap('admin:registration:write')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as {
      sessionId?: string; ownerUserId?: string | null; blockedUserId?: string; note?: string;
    };
    if (!body.sessionId || !body.blockedUserId) {
      fail(res, BIZ_CODES.INVALID_PARAM, '缺少时段或回避对象');
      return;
    }
    if (body.ownerUserId && body.ownerUserId === body.blockedUserId) {
      fail(res, BIZ_CODES.INVALID_PARAM, '不能把本人加入回避名单');
      return;
    }
    const existed = MOCK_AVOID_RULES.find(
      (r) => r.sessionId === body.sessionId && r.blockedUserId === body.blockedUserId,
    );
    const stamp = new Date().toISOString();
    if (existed) {
      existed.ownerUserId = body.ownerUserId ?? null;
      existed.note = body.note ?? null;
      existed.revokedAt = null;
      existed.createdAt = stamp;
    } else {
      MOCK_AVOID_RULES.push({
        id: `a${Date.now()}`, sessionId: body.sessionId!, ownerUserId: body.ownerUserId ?? null,
        blockedUserId: body.blockedUserId, note: body.note ?? null,
        createdBy: acc?.id ?? null, createdAt: stamp, revokedAt: null,
      });
    }
    json(res, { ok: true }, 201);
    return;
  }
  if (/^\/admin\/avoid-rules\/[^/]+\/revoke$/.test(path) && method === 'POST') {
    if (needCap('admin:registration:write')) return;
    const id = path.split('/')[3];
    const rule = MOCK_AVOID_RULES.find((r) => r.id === id);
    if (!rule) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '回避规则不存在'); return; }
    rule.revokedAt = new Date().toISOString();
    json(res, { id });
    return;
  }
  if (path === '/admin/registrations' && method === 'POST') {
    if (needCap('admin:registration:write')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as {
      wechatId?: string; eventId?: string; sessionId?: string;
      seats?: number; settleMode?: 'CREDIT' | 'OFFLINE_PAID' | 'OFFLINE_UNPAID' | 'FREE';
      couponIds?: string[]; arriveStatus?: 'CONFIRMED' | 'CHECKED_IN'; reason?: string;
    };
    const account = ACCOUNTS.find((a) => a.wechatId === (body.wechatId ?? '').trim());
    if (!account) {
      fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, `微信号「${body.wechatId ?? ''}」不存在`);
      return;
    }
    if (account.frozen) { fail(res, BIZ_CODES.INVALID_PARAM, '该账号已冻结，不能录入报名'); return; }
    const event = ALL_EVENTS.find((e) => e.id === body.eventId);
    if (!event) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '场次不存在'); return; }
    const eventStatus: string = event.status;
    const eventVisibility: string = event.visibility;
    if (eventStatus === 'DRAFT' || eventStatus === 'CANCELLED') {
      fail(res, BIZ_CODES.INVALID_PARAM, '草稿或已取消的场次不能录入报名');
      return;
    }
    if (eventVisibility === 'SVIP' && account.level !== 'SVIP') {
      fail(res, BIZ_CODES.LEVEL_INSUFFICIENT, '该账号等级不满足场次可见性');
      return;
    }
    if (eventVisibility === 'VIP' && account.level === 'NONE') {
      fail(res, BIZ_CODES.LEVEL_INSUFFICIENT, '该账号等级不满足场次可见性');
      return;
    }
    const session = event.sessions.find((s) => s.id === body.sessionId);
    if (!session) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '时段不存在'); return; }
    const seats = Math.min(Math.max(1, Number(body.seats ?? 1)), 10);
    if (session.capacityUsed + seats > session.capacity) {
      fail(res, BIZ_CODES.EVENT_FULL, '该时段剩余名额不足');
      return;
    }
    const settleMode = body.settleMode ?? 'OFFLINE_UNPAID';
    const isMember = account.level === 'VIP' || account.level === 'SVIP';
    if (settleMode === 'CREDIT' && !isMember) {
      fail(res, BIZ_CODES.INVALID_PARAM, '该账号不是 VIP/SVIP，无法按「扣积分」结算');
      return;
    }
    const priceOf = (level: string) => {
      const find = (lv: string) => event.prices.find((p) => p.level === lv)?.priceCent;
      if (level === 'SVIP') return find('SVIP') ?? find('VIP') ?? find('PUBLIC') ?? 0;
      if (level === 'VIP') return find('VIP') ?? find('PUBLIC') ?? 0;
      return find('PUBLIC') ?? 0;
    };
    const unitCent = priceOf(account.level);
    const couponIds = Array.isArray(body.couponIds) ? body.couponIds : [];
    const owned = COUPONS.filter((c) => couponIds.includes(c.id) && c.userWechatId === account.wechatId);
    if (owned.length !== couponIds.length) {
      fail(res, BIZ_CODES.COUPON_INVALID, '优惠券不存在或不属于该账号');
      return;
    }
    // 与后端同一套折扣算法
    const discounts = new Array<number>(seats).fill(0);
    couponIds.slice(0, seats).forEach((id, i) => {
      const c = owned.find((x) => x.id === id)!;
      discounts[i] = c.type === 'DISCOUNT'
        ? unitCent - Math.round((unitCent * Number(c.discountBp ?? 10000)) / 10000)
        : Math.min(unitCent, Number(c.amountCent ?? 0));
    });
    const totalDiscount = settleMode === 'FREE'
      ? unitCent * seats
      : discounts.reduce((s, d) => s + d, 0);
    const payable = Math.max(0, unitCent * seats - totalDiscount);
    if (settleMode === 'CREDIT' && payable > Number(account.balanceCent ?? 0)) {
      fail(res, BIZ_CODES.BALANCE_INSUFFICIENT, '可用积分不足');
      return;
    }
    const paymentStatus = settleMode === 'CREDIT' || settleMode === 'FREE'
      ? 'NOT_REQUIRED' as const
      : settleMode === 'OFFLINE_PAID' ? 'PAID' as const : 'UNPAID' as const;
    const arriveStatus = body.arriveStatus === 'CHECKED_IN' ? 'CHECKED_IN' as const : 'CONFIRMED' as const;
    const stamp = new Date().toISOString();
    const created: Array<Record<string, unknown>> = [];
    for (let i = 0; i < seats; i += 1) {
      const discountCent = settleMode === 'FREE' ? unitCent : (discounts[i] ?? 0);
      const feeCent = Math.max(0, unitCent - discountCent);
      const cid = couponIds[i] ?? null;
      const row = {
        id: `r${Date.now()}${i}`, eventId: event.id, userId: account.id, sessionId: session.id,
        status: arriveStatus, paymentStatus, source: 'MANUAL' as const,
        feeCent, originalFeeCent: unitCent, discountCent, couponId: cid,
        couponTitle: cid ? (owned.find((c) => c.id === cid)?.title ?? null) : null,
        refundPolicySnapshot: event.refundPolicy, balanceTxnId: null, cancelReason: null,
        userWechatId: account.wechatId, userNickname: account.nickname,
        eventTitle: event.title, sessionLabel: session.label, sessionStartAt: session.startAt,
        event, session, createdAt: stamp, updatedAt: stamp,
      };
      (REGISTRATIONS as unknown as Array<Record<string, unknown>>).unshift(row);
      created.push(row);
    }
    session.capacityUsed += seats;
    // 与真实服务端一致：命中回避名单只警告，不阻断运营手动录入
    const warnings = MOCK_AVOID_RULES.some(
      (r) => !r.revokedAt && r.sessionId === session.id && r.blockedUserId === account.id,
    ) ? ['该账号在这个时段的回避名单里；本次按运营强制录入处理。'] : [];
    json(res, { registrations: created, seats, warnings }, 201);
    return;
  }
  // 后台单条签到 / 取消（与真实服务端 PATCH /admin/registrations/:id 对齐）
  const adminRegPatch = /^\/admin\/registrations\/([^/]+)$/.exec(path);
  if (adminRegPatch && method === 'PATCH') {
    if (needCap('admin:registration:write')) return;
    const regId = adminRegPatch[1];
    const r = REGISTRATIONS.find((x) => x.id === regId);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    const body = JSON.parse((await readBody(req)) || '{}') as { action?: string; reason?: string };
    if (body.action === 'CANCEL') {
      mockAdminCancel(r, body.reason);
    } else {
      if (r.status !== 'CONFIRMED') { fail(res, BIZ_CODES.ILLEGAL_TRANSITION); return; }
      r.status = 'CHECKED_IN';
      r.updatedAt = nowIso();
    }
    json(res, { id: r.id });
    return;
  }
  // 后台改时段：候选列表 + 提交（与真实服务端 /admin/registrations/:id/session-options|switch-session 对齐）
  const adminSwitchOptions = /^\/admin\/registrations\/([^/]+)\/session-options$/.exec(path);
  if (adminSwitchOptions && method === 'GET') {
    if (needCap('admin:registration:write')) return;
    const r = REGISTRATIONS.find((x) => x.id === adminSwitchOptions[1]);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    json(res, mockSessionOptionsOf(r, { admin: true }));
    return;
  }
  const adminSwitch = /^\/admin\/registrations\/([^/]+)\/switch-session$/.exec(path);
  if (adminSwitch && method === 'POST') {
    if (needCap('admin:registration:write')) return;
    const r = REGISTRATIONS.find((x) => x.id === adminSwitch[1]);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    const body = JSON.parse((await readBody(req)) || '{}') as { sessionId?: string; reason?: string; force?: boolean };
    if (String(body.reason ?? '').trim().length < 2) {
      fail(res, BIZ_CODES.INVALID_PARAM, '请填写操作原因');
      return;
    }
    const check = mockSessionSwitchCheck(r, String(body.sessionId ?? ''), { admin: true, force: body.force === true });
    if (!check.ok) { fail(res, check.code, check.message, 409); return; }
    mockApplySessionSwitch(r, check.target);
    json(res, { id: r.id, sessionId: r.sessionId });
    return;
  }
  if (path === '/admin/registrations/batch' && method === 'POST') {
    if (needCap('admin:registration:write')) return;
    // 与后端同语义：逐条校验、部分成功。mock 里同样不能整批失败，
    // 否则本地演示时看不到「成功 N 条 / 跳过 M 条」这条提示。
    const body = JSON.parse((await readBody(req)) || '{}') as { action?: string; ids?: string[] };
    const action = body.action ?? '';
    const ids = Array.isArray(body.ids) ? body.ids : [];
    const succeeded: string[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];
    for (const id of ids) {
      const r = REGISTRATIONS.find((x) => x.id === id);
      if (!r) { skipped.push({ id, reason: '报名不存在' }); continue; }
      if (action === 'CHECK_IN') {
        if (r.status !== 'CONFIRMED') { skipped.push({ id, reason: '当前状态不能签到' }); continue; }
        r.status = 'CHECKED_IN';
      } else if (action === 'CANCEL') {
        // 与真实服务端同口径：后台取消不受「免费取消提前量」限制（会员自助取消才受限）
        const st = mockAdminCancel(r);
        if (st === 'NOOP') { skipped.push({ id, reason: '该报名已取消或已退款' }); continue; }
      } else if (action === 'CONFIRM_PAYMENT') {
        if (r.status !== 'PENDING_PAYMENT' && r.status !== 'CONFIRMED') { skipped.push({ id, reason: '该报名已取消或已退款，不能再确认收款' }); continue; }
        if (r.paymentStatus !== 'UNPAID') { skipped.push({ id, reason: '该报名当前无需确认收款' }); continue; }
        r.paymentStatus = 'PAID';
        // 与真实服务端一致：待支付单收到钱才转已确认
        if (r.status === 'PENDING_PAYMENT') r.status = 'CONFIRMED';
      } else {
        skipped.push({ id, reason: '不支持的操作' }); continue;
      }
      succeeded.push(id);
    }
    json(res, { action, succeeded, skipped });
    return;
  }
  // 单条确认收款（与真实服务端 POST /admin/registrations/:id/confirm-payment 对齐）
  if (/^\/admin\/registrations\/[^/]+\/confirm-payment$/.test(path) && method === 'POST') {
    if (needCap('admin:registration:write')) return;
    const regId = path.split('/')[3];
    const r = REGISTRATIONS.find((x) => x.id === regId);
    if (!r) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND); return; }
    if (r.status !== 'PENDING_PAYMENT' && r.status !== 'CONFIRMED') { fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '该报名已取消或已退款，不能再确认收款'); return; }
    if (r.paymentStatus !== 'UNPAID') { fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '该报名当前无需确认收款'); return; }
    const promoting = r.status === 'PENDING_PAYMENT';
    r.paymentStatus = 'PAID';
    if (promoting) r.status = 'CONFIRMED';
    r.updatedAt = nowIso();
    json(res, { id: r.id, status: r.status, paymentStatus: 'PAID' });
    return;
  }
  if (path === '/admin/registrations') {
    if (needCap('admin:registration:write')) return;
    // 与后端同口径：eventId / sessionId / status / paymentStatus / keyword 全部下推，再按 page/pageSize 切片。
    // 后端已改真分页，mock 若继续返回全量，翻页按钮会形同虚设。
    const eventId = (url.searchParams.get('eventId') ?? '').trim();
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
    const status = (url.searchParams.get('status') ?? '').trim();
    const paymentStatus = (url.searchParams.get('paymentStatus') ?? '').trim();
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const regFrom = (url.searchParams.get('dateFrom') ?? '').trim();
    const regTo = (url.searchParams.get('dateTo') ?? '').trim();
    const rows = REGISTRATIONS
      .filter((r) => !eventId || String(r.eventId) === eventId)
      .filter((r) => !sessionId || String(r.sessionId) === sessionId)
      .filter((r) => !status || r.status === status)
      .filter((r) => !paymentStatus || r.paymentStatus === paymentStatus)
      .filter((r) => inDayRange(r.createdAt, regFrom, regTo))
      .filter((r) => {
        if (!kw) return true;
        const title = String((r as unknown as Record<string, unknown>).eventTitle ?? '').toLowerCase();
        return String(r.userWechatId ?? '').toLowerCase().includes(kw)
          || String(r.userNickname ?? '').toLowerCase().includes(kw)
          || title.includes(kw);
      });
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 20) || 20));
    const start = (page - 1) * pageSize;
    json(res, {
      list: rows.slice(start, start + pageSize),
      total: rows.length,
      page,
      pageSize,
      // 全局待收款角标，不受当前页与筛选影响（待支付 + 历史 CONFIRMED+UNPAID 都算）
      unpaidTotal: REGISTRATIONS.filter((r) => r.paymentStatus === 'UNPAID' && (r.status === 'PENDING_PAYMENT' || r.status === 'CONFIRMED')).length,
    });
    return;
  }
  if (path === '/admin/refunds' && method === 'GET') {
    if (needCap('admin:refund:review')) return;
    const status = (url.searchParams.get('status') ?? '').trim();
    const settle = (url.searchParams.get('settle') ?? '').trim();
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const dateFrom = (url.searchParams.get('dateFrom') ?? '').trim();
    const dateTo = (url.searchParams.get('dateTo') ?? '').trim();
    const rows = REFUNDS.filter((r) => {
      // 与后端一致：settle 是独立维度（是否已线下退款），不是 status 的取值
      if (settle === 'UNSETTLED' && !(r.status === 'REFUNDED' && !r.settledAt)) return false;
      if (settle === 'SETTLED' && !r.settledAt) return false;
      if (status === 'UNSETTLED') {
        if (!(r.status === 'REFUNDED' && !r.settledAt)) return false;
      } else if (status && r.status !== status) return false;
      if (!inDayRange(r.createdAt, dateFrom, dateTo)) return false;
      if (!kw) return true;
      const acc = ACCOUNTS.find((a) => a.id === r.requestedBy);
      const reg = REGISTRATIONS.find((x) => x.id === r.registrationId);
      const ev = reg ? ALL_EVENTS.find((e) => e.id === reg.eventId) : null;
      return [acc?.wechatId, acc?.nickname, ev?.title, String(r.registrationId)]
        .some((v) => String(v ?? '').toLowerCase().includes(kw));
    });
    json(res, {
      ...pageArgs(url, rows),
      pendingTotal: REFUNDS.filter((r) => r.status === 'REQUESTED').length,
      // 已批准但线下还没退钱的挂账数（对账口径）
      unsettledTotal: REFUNDS.filter((r) => r.status === 'REFUNDED' && !r.settledAt).length,
    });
    return;
  }
  // 退款审核 / 线下退款落定：Mock 里直接改内存行，便于验证「积分回充 vs 线下退款」两条分支
  const refundAct = /^\/admin\/refunds\/([^/]+)\/(review|settle)$/.exec(path);
  if (refundAct) {
    if (needCap('admin:refund:review')) return;
    const [, refundId, action] = refundAct;
    const target = REFUNDS.find((r) => r.id === refundId) as unknown as Record<string, unknown> | undefined;
    if (!target) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '退款单不存在'); return; }
    const body = JSON.parse((await readBody(req)) || '{}') as { approve?: boolean; remark?: string };
    const now = new Date().toISOString();
    if (action === 'review') {
      if (target.status !== 'REQUESTED') { fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '该退款单已处理'); return; }
      const approve = Boolean(body.approve);
      target.status = approve ? 'REFUNDED' : 'REJECTED';
      target.reviewedBy = '1';
      target.reviewedAt = now;
      target.reviewRemark = body.remark ?? null;
      // 会员（积分支付）审核通过即资金落定；非会员留空，等线下退款后补记
      if (approve && target.paymentStatus === 'NOT_REQUIRED') {
        target.settledBy = '1';
        target.settledAt = now;
      }
      json(res, { id: refundId });
      return;
    }
    if (target.status !== 'REFUNDED') { fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '只有已通过的退款单才能登记线下退款完成'); return; }
    if (target.settledAt) { json(res, target); return; }
    target.settledBy = '1';
    target.settledAt = now;
    target.settleRemark = body.remark ?? null;
    json(res, target);
    return;
  }
  if (path === '/admin/coupons' && method === 'GET') {
    // 与真实服务端一致：列表只读，运营（报名写权限）也能查某账号的可用券
    if (!acc) { fail(res, BIZ_CODES.UNAUTHORIZED, '请先登录', 401); return; }
    if (!caps.includes('admin:membership:grant') && !caps.includes('admin:registration:write')) {
      fail(res, BIZ_CODES.FORBIDDEN, '没有该操作的权限', 403);
      return;
    }
    const status = (url.searchParams.get('status') ?? '').trim();
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const rows = MOCK_COUPONS.map((c) => {
      const a = ACCOUNTS.find((x) => x.id === c.userId);
      return {
        ...couponDtoOf(c),
        userId: c.userId,
        userWechatId: a?.wechatId ?? null,
        userNickname: a?.nickname ?? null,
      };
    })
      .filter((r) => !status || r.status === status)
      .filter((r) => !kw || r.title.toLowerCase().includes(kw)
        || (r.userWechatId ?? '').toLowerCase().includes(kw)
        || (r.userNickname ?? '').toLowerCase().includes(kw));
    json(res, paginate(rows));
    return;
  }
  if (path === '/admin/coupons' && method === 'POST') {
    if (needCap('admin:membership:grant')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as {
      wechatIds?: unknown; title?: string; type?: 'DISCOUNT' | 'AMOUNT';
      discountBp?: number; amountCent?: number; minSpendCent?: number;
      maxDiscountCent?: number | null; expiresAt?: string | null; note?: string | null;
    };
    const wechatIds = [...new Set(Array.isArray(body.wechatIds)
      ? body.wechatIds.filter((x): x is string => typeof x === 'string') : [])];
    if (!wechatIds.length || wechatIds.length > 50) {
      fail(res, BIZ_CODES.INVALID_PARAM, '请输入 1–50 个微信号');
      return;
    }
    const targets = wechatIds.map((w) => ACCOUNTS.find((a) => a.wechatId === w));
    const missing = wechatIds.filter((_, i) => !targets[i]);
    if (missing.length) {
      fail(res, BIZ_CODES.INVALID_PARAM, `微信号不存在：${missing.join('、')}`);
      return;
    }
    const now = nowIso();
    const stamp = Date.now();
    const created: string[] = [];
    targets.forEach((a, i) => {
      const id = `mc-${stamp}-${i}`;
      MOCK_COUPONS.unshift({
        id, userId: a!.id, title: String(body.title ?? '优惠券'),
        type: body.type === 'AMOUNT' ? 'AMOUNT' : 'DISCOUNT',
        discountBp: body.type === 'AMOUNT' ? null : Number(body.discountBp ?? 10000),
        amountCent: body.type === 'AMOUNT' ? Number(body.amountCent ?? 0) : null,
        minSpendCent: Number(body.minSpendCent ?? 0),
        maxDiscountCent: body.type === 'AMOUNT' || body.maxDiscountCent == null
          ? null : Number(body.maxDiscountCent),
        expiresAt: body.expiresAt ?? null, status: 'UNUSED',
        usedRegistrationId: null, usedAt: null,
        note: body.note ?? null, issuedBy: acc!.id,
        createdAt: now, updatedAt: now,
      });
      created.push(id);
    });
    json(res, { created: created.length, couponIds: created }, 201);
    return;
  }
  const adminCouponRevoke = /^\/admin\/coupons\/([^/]+)\/revoke$/.exec(path);
  if (adminCouponRevoke && method === 'POST') {
    if (needCap('admin:membership:grant')) return;
    const c = MOCK_COUPONS.find((x) => x.id === adminCouponRevoke[1]);
    if (!c) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '优惠券不存在'); return; }
    if (c.status !== 'UNUSED') { fail(res, BIZ_CODES.INVALID_PARAM, '仅未使用的优惠券可以作废'); return; }
    c.status = 'REVOKED';
    c.updatedAt = nowIso();
    json(res, { id: c.id });
    return;
  }

  /* ---------------- 模特管理 ---------------- */
  if (path === '/admin/models') {
    if (needCap('admin:model:write')) return;
    if (method === 'POST') {
      await readBody(req);
      json(res, { userId: '99' }, 201);
      return;
    }
    json(res, paginate(MODELS));
    return;
  }
  if (/^\/admin\/models\/[^/]+$/.test(path) && method === 'PATCH') {
    if (needCap('admin:model:write')) return;
    await readBody(req);
    json(res, { userId: path.split('/')[3] });
    return;
  }

  /* ---------------- 场景库（点4） ---------------- */
  if (path === '/admin/scenes/options') {
    if (needCap('admin:scene:write')) return;
    json(res, MOCK_SCENES);
    return;
  }
  if (path === '/admin/scenes' && method === 'POST') {
    if (needCap('admin:scene:write')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
    const id = String(Date.now());
    const stamp = nowIso();
    MOCK_SCENES.unshift({
      id, venue: String(body.venue ?? '默认场地'), name: String(body.name ?? '未命名场景'),
      address: (body.address as string | null) ?? null,
      description: (body.description as string | null) ?? null,
      photoUrls: Array.isArray(body.photoUrls) ? (body.photoUrls as string[]) : [],
      capacity: body.capacity == null ? null : Number(body.capacity),
      createdAt: stamp, updatedAt: stamp,
    });
    json(res, { id }, 201);
    return;
  }
  if (path === '/admin/scenes') {
    if (needCap('admin:scene:write')) return;
    json(res, paginate(MOCK_SCENES));
    return;
  }
  const sceneItem = /^\/admin\/scenes\/([^/]+)$/.exec(path);
  if (sceneItem) {
    if (needCap('admin:scene:write')) return;
    const idx = MOCK_SCENES.findIndex((s) => s.id === sceneItem[1]);
    if (idx < 0) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '场景不存在'); return; }
    if (method === 'PATCH') {
      const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
      Object.assign(MOCK_SCENES[idx], body, { updatedAt: nowIso() });
      json(res, { id: MOCK_SCENES[idx].id });
      return;
    }
    if (method === 'DELETE') {
      MOCK_SCENES.splice(idx, 1);
      json(res, { id: sceneItem[1] });
      return;
    }
    json(res, MOCK_SCENES[idx]);
    return;
  }

  if (path === '/admin/balance/transactions') {
    if (needCap('admin:refund:review')) return;
    // 给财务页一组演示流水，验证「微信号 + 方向语义 + 赠送积分」展示
    const demo = ACCOUNTS.filter((a) => a.balanceCent != null).slice(0, 2);
    const rows = demo.map((a, i) => ({
      id: `at${i + 1}`, accountUserId: a.id, accountWechatId: a.wechatId, accountNickname: a.nickname,
      direction: i === 0 ? 'FREEZE' : 'IN', amountCent: i === 0 ? 28900 : 50000,
      balanceAfterCent: a.balanceCent, bizType: i === 0 ? 'FREEZE' : 'MANUAL_ADJUST',
      bizId: i === 0 ? 'r1' : 'seed', originTxnId: null, operatorId: i === 0 ? null : '1',
      remark: i === 0 ? '报名冻结' : '种子入账',
      createdAt: new Date(Date.now() - (i + 1) * 86400000).toISOString(),
    }));
    const bonusAcc = ACCOUNTS.find((a) => (a.bonusCent ?? 0) > 0);
    if (bonusAcc) {
      rows.push({
        id: 'at-bonus', accountUserId: bonusAcc.id, accountWechatId: bonusAcc.wechatId, accountNickname: bonusAcc.nickname,
        direction: 'IN', amountCent: bonusAcc.bonusCent!, balanceAfterCent: bonusAcc.balanceCent,
        bizType: 'BONUS', bizId: 'seed-bonus', originTxnId: null, operatorId: '1',
        remark: '充值赠送', createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      });
    }
    const bizType = (url.searchParams.get('bizType') ?? '').trim();
    const txnKw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const txnFrom = (url.searchParams.get('dateFrom') ?? '').trim();
    const txnTo = (url.searchParams.get('dateTo') ?? '').trim();
    const filtered = rows.filter((t) => (!bizType || t.bizType === bizType)
      && inDayRange(t.createdAt, txnFrom, txnTo)
      && (!txnKw || [t.accountWechatId, t.remark, t.bizType].some((v) => String(v ?? '').toLowerCase().includes(txnKw))));
    json(res, pageArgs(url, filtered));
    return;
  }
  if (path === '/admin/balance/adjustments' && method === 'POST') { if (needCap('admin:balance:adjust:request')) return; json(res, { id: 'adj1', status: 'APPLIED', availableCent: 0 }, 201); return; }
  if (path === '/admin/vote-campaigns') {
    if (method === 'POST') {
      if (needCap('admin:vote:write')) return;
      const body = JSON.parse((await readBody(req)) || '{}') as {
        title?: string; modelId?: string | null; openAt?: string; closeAt?: string; maxVotesPerUser?: number;
        options?: Array<{ name: string; imageUrl?: string | null; sort?: number }>;
      };
      const id = String(ADMIN_VOTE_CAMPAIGNS.length + 1);
      const created: MockVoteCampaign = {
        id,
        modelId: body.modelId ?? null,
        title: body.title ?? '新建投票（草稿）',
        openAt: body.openAt ?? new Date().toISOString(),
        closeAt: body.closeAt ?? new Date().toISOString(),
        status: 'DRAFT',
        maxVotesPerUser: body.maxVotesPerUser ?? 1,
        options: (body.options ?? []).map((o, i) => ({
          id: `n${id}_${i + 1}`,
          campaignId: id,
          name: o.name,
          imageUrl: o.imageUrl ?? null,
          sort: o.sort ?? i,
        })),
        updatedAt: new Date().toISOString(),
      };
      ADMIN_VOTE_CAMPAIGNS.push(created);
      json(res, { id }, 201);
      return;
    }
    if (needCap('admin:vote:write')) return;
    json(res, paginate(ADMIN_VOTE_CAMPAIGNS.map(withVoteStats)));
    return;
  }

  const voteLiveMatch = /^\/admin\/vote-campaigns\/([^/]+)\/live$/.exec(path);
  if (voteLiveMatch) {
    if (needCap('admin:vote:write')) return;
    const c = ADMIN_VOTE_CAMPAIGNS.find((x) => x.id === voteLiveMatch[1]);
    if (!c) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '投票活动不存在'); return; }
    const tally = tallyOf(c.id);
    const total = votesOf(c.id).length;
    json(res, {
      campaign: { ...c, model: voteModelOf(c, true) },
      totalVotes: total,
      lastVotedAt: lastVotedAtOf(c.id),
      options: c.options.map((o) => ({
        optionId: o.id,
        name: o.name,
        imageUrl: o.imageUrl,
        voteCount: tally.get(o.id) ?? 0,
        ratio: total ? Number(((tally.get(o.id) ?? 0) / total).toFixed(4)) : null,
      })),
      voters: votesOf(c.id).map((v) => ({
        userId: v.userId,
        wechatId: v.wechatId,
        nickname: v.nickname,
        optionId: v.optionId,
        optionName: c.options.find((o) => o.id === v.optionId)?.name ?? '已删除方案',
        votedAt: v.votedAt,
      })),
    });
    return;
  }

  const votePatchMatch = /^\/admin\/vote-campaigns\/([^/]+)$/.exec(path);
  if (votePatchMatch && method === 'PATCH') {
    if (needCap('admin:vote:write')) return;
    const c = ADMIN_VOTE_CAMPAIGNS.find((x) => x.id === votePatchMatch[1]);
    if (!c) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '投票活动不存在'); return; }
    if (c.status === 'PUBLISHED') { fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '已发布的投票不能再修改'); return; }
    const body = JSON.parse((await readBody(req)) || '{}') as {
      title?: string; modelId?: string | null; openAt?: string; closeAt?: string; maxVotesPerUser?: number;
      options?: Array<{ id?: string; name: string; imageUrl?: string | null; sort?: number }>;
    };
    const tally = tallyOf(c.id);
    if (body.options) {
      const keep = new Set(body.options.map((o) => o.id).filter(Boolean));
      const blocked = c.options.find((o) => !keep.has(o.id) && (tally.get(o.id) ?? 0) > 0);
      if (blocked) {
        fail(res, BIZ_CODES.ILLEGAL_TRANSITION, `方案「${blocked.name}」已有 ${tally.get(blocked.id) ?? 0} 票，不能删除`);
        return;
      }
      let seq = c.options.length + 1;
      c.options = body.options.map((o, i) => {
        const existing = c.options.find((x) => x.id === o.id);
        return {
          id: existing?.id ?? `n${c.id}_${seq++}`,
          campaignId: c.id,
          name: o.name,
          imageUrl: o.imageUrl ?? null,
          sort: o.sort ?? i,
        };
      });
    }
    if (typeof body.title === 'string') c.title = body.title;
    if (body.modelId !== undefined) c.modelId = body.modelId;
    if (body.openAt) c.openAt = body.openAt;
    if (body.closeAt) c.closeAt = body.closeAt;
    if (typeof body.maxVotesPerUser === 'number') c.maxVotesPerUser = body.maxVotesPerUser;
    c.updatedAt = new Date().toISOString();
    json(res, withVoteStats(c));
    return;
  }

  if (/^\/admin\/vote-campaigns\/[^/]+\/publish$/.test(path)) {
    if (needCap('admin:vote:publish')) return;
    const c = ADMIN_VOTE_CAMPAIGNS.find((x) => x.id === path.split('/')[3]);
    if (c) c.status = 'PUBLISHED';
    json(res, { id: c?.id ?? path.split('/')[3], status: 'PUBLISHED' });
    return;
  }
  if (/^\/admin\/vote-campaigns\/[^/]+\/open$/.test(path)) {
    if (needCap('admin:vote:write')) return;
    const c = ADMIN_VOTE_CAMPAIGNS.find((x) => x.id === path.split('/')[3]);
    if (c && c.status === 'DRAFT') c.status = 'OPEN';
    json(res, { id: c?.id ?? path.split('/')[3], status: c?.status ?? 'OPEN' });
    return;
  }
  if (path === '/admin/memberships' && method === 'POST') { if (needCap('admin:membership:grant')) return; json(res, { id: 'm9' }, 201); return; }
  if (path === '/admin/audit-logs') {
    if (needCap('admin:audit:read')) return;
    const action = (url.searchParams.get('action') ?? '').trim();
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const rows = AUDIT_LOGS.map((l) => ({
      ...l,
      actorWechatId: ACCOUNTS.find((a) => a.id === l.actorId)?.wechatId ?? null,
      actorNickname: ACCOUNTS.find((a) => a.id === l.actorId)?.nickname ?? null,
      // 与真实服务端一致：只有 targetType==='user' 才回填对象昵称
      targetWechatId: l.targetType === 'user' ? (ACCOUNTS.find((a) => a.id === l.targetId)?.wechatId ?? null) : null,
      targetNickname: l.targetType === 'user' ? (ACCOUNTS.find((a) => a.id === l.targetId)?.nickname ?? null) : null,
    })).filter((l) => (!action || l.action === action)
      && (!kw || [l.actorWechatId, l.actorNickname, l.targetWechatId, l.targetNickname, l.action, l.targetType, l.targetId].some((v) => String(v ?? '').toLowerCase().includes(kw))));
    json(res, paginate(rows));
    return;
  }
  if (path === '/admin/permission-logs') {
    if (needCap('admin:permission:log:read')) return;
    const action = (url.searchParams.get('action') ?? '').trim();
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const rows = PERMISSION_LOGS.map((l) => ({
      ...l,
      actorWechatId: ACCOUNTS.find((a) => a.id === l.actorId)?.wechatId ?? null,
      actorNickname: ACCOUNTS.find((a) => a.id === l.actorId)?.nickname ?? null,
      targetWechatId: ACCOUNTS.find((a) => a.id === l.targetId)?.wechatId ?? null,
      targetNickname: ACCOUNTS.find((a) => a.id === l.targetId)?.nickname ?? null,
    })).filter((l) => (!action || l.action === action)
      && (!kw || [l.actorWechatId, l.actorNickname, l.targetWechatId, l.targetNickname, l.action, l.targetId].some((v) => String(v ?? '').toLowerCase().includes(kw))));
    json(res, paginate(rows));
    return;
  }

  /* ---------------- 邀请码（后台） ---------------- */
  if (path === '/admin/invite-codes' && method === 'POST') {
    if (needCap('admin:invite:write')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as {
      count?: number; expiresAt?: string | null; note?: string | null;
    };
    const count = Math.max(1, Math.min(50, Number(body.count ?? 1) || 1));
    const codes: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const code = randomCode();
      INVITE_CODES.unshift({
        id: String(Date.now() + i), code, status: 'UNUSED',
        createdBy: acc!.wechatId, createdByNickname: acc!.nickname,
        usedByWechatId: null, usedByNickname: null, usedAt: null,
        expiresAt: body.expiresAt ?? null, note: body.note ?? null, createdAt: nowIso(),
      });
      codes.push(code);
    }
    json(res, { codes, count: codes.length, expiresAt: body.expiresAt ?? null }, 201);
    return;
  }
  const revokeMatch = /^\/admin\/invite-codes\/([^/]+)\/revoke$/.exec(path);
  if (revokeMatch && method === 'POST') {
    if (needCap('admin:invite:write')) return;
    const item = INVITE_CODES.find((c) => c.id === revokeMatch[1]);
    if (!item || item.status !== 'UNUSED') {
      fail(res, BIZ_CODES.INVALID_PARAM, '仅未使用的邀请码可以作废');
      return;
    }
    item.status = 'REVOKED';
    json(res, { id: item.id });
    return;
  }
  if (path === '/admin/invite-codes') {
    if (needCap('admin:invite:read')) return;
    const status = url.searchParams.get('status') ?? '';
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const rows = INVITE_CODES
      .filter((c) => !status || c.status === status)
      .filter((c) => !kw || c.code.toLowerCase().includes(kw)
        || c.createdBy.toLowerCase().includes(kw)
        || (c.createdByNickname ?? '').toLowerCase().includes(kw)
        || (c.usedByWechatId ?? '').toLowerCase().includes(kw)
        || (c.usedByNickname ?? '').toLowerCase().includes(kw))
      .map((c) => ({
        id: c.id, code: c.code, status: c.status,
        createdByWechatId: c.createdBy, createdByNickname: c.createdByNickname,
        usedByWechatId: c.usedByWechatId, usedByNickname: c.usedByNickname,
        usedAt: c.usedAt, expiresAt: c.expiresAt, note: c.note, createdAt: c.createdAt,
      }));
    json(res, paginate(rows));
    return;
  }

  /* ---------------- 用户列表（用户管理页） ---------------- */
  if (/^\/admin\/users\/[^/]+$/.test(path) && method === 'PATCH') {
    if (needCap('admin:membership:grant')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
    if (body.roles && (body.roles as string[]).includes('SUPER_ADMIN')) {
      fail(res, BIZ_CODES.FORBIDDEN, '不可授予系统维护角色');
      return;
    }
    json(res, { id: path.split('/')[3] });
    return;
  }

  if (path === '/admin/users/reset-password' && method === 'POST') {
    if (needCap('admin:user:reset-password')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as { wechatId?: string };
    const target = ACCOUNTS.find((a) => a.wechatId === body.wechatId);
    if (!target) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, `微信号「${body.wechatId ?? ''}」不存在`); return; }
    if (target.roles.includes('SUPER_ADMIN')) { fail(res, BIZ_CODES.FORBIDDEN, '系统账号不可在后台重置密码'); return; }
    json(res, { wechatId: target.wechatId, nickname: target.nickname ?? null, temporaryPassword: 'Aw1MockReset2026' });
    return;
  }

  if (path === '/admin/users' && method === 'POST') {
    if (needCap('admin:membership:grant')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as {
      wechatId?: string; nickname?: string; level?: string; roles?: string[]; balanceYuan?: number; bonusYuan?: number;
    };
    if (ACCOUNTS.some((a) => a.wechatId === body.wechatId)) {
      fail(res, BIZ_CODES.INVALID_PARAM, `微信号「${body.wechatId}」已被注册`);
      return;
    }
    const balanceCent = body.balanceYuan ? Math.round(body.balanceYuan * 100) : 0;
    const bonusCent = body.bonusYuan ? Math.round(body.bonusYuan * 100) : 0;
    const created = {
      id: String(Date.now()),
      wechatId: body.wechatId ?? '',
      nickname: body.nickname ?? '',
      level: (body.level ?? 'NONE') as 'NONE' | 'VIP' | 'SVIP',
      levelExpireAt: (body.level ?? 'NONE') === 'NONE' ? null : new Date(Date.now() + 365 * 86400000).toISOString(),
      roles: body.roles ?? [],
      balanceCent: balanceCent + bonusCent > 0 ? balanceCent + bonusCent : null,
      bonusGrantedCent: bonusCent,
      invitedByCode: null,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    json(res, created, 201);
    return;
  }

  if (path === '/admin/users') {
    if (needCap('admin:membership:grant')) return;
    const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const lv = (url.searchParams.get('level') ?? '').trim();
    const rows = ACCOUNTS
      // 运维账号不出现在用户列表里，与后端一致
      .filter((a) => !a.roles.includes('SUPER_ADMIN'))
      .filter((a) => (!kw || a.wechatId.toLowerCase().includes(kw) || a.nickname.toLowerCase().includes(kw)))
      .filter((a) => (!lv || a.level === lv))
      .map((a) => ({
        id: a.id,
        wechatId: a.wechatId,
        nickname: a.nickname,
        level: a.level,
        levelExpireAt: a.level === 'NONE' ? null : new Date(Date.now() + 300 * 86400000).toISOString(),
        roles: a.roles,
        balanceCent: a.balanceCent,
        bonusGrantedCent: a.bonusCent ?? 0,
        invitedByCode: INVITE_CODES.find((c) => c.usedByWechatId === a.wechatId)?.code ?? null,
        status: a.frozen ? 'FROZEN' : 'ACTIVE',
        createdAt: new Date(Date.now() - 60 * 86400000).toISOString(),
      }));
    json(res, pageArgs(url, rows));
    return;
  }

  /* ---------------- 前台公开设置：报名页客服二维码（无需登录） ---------------- */
  if (path === '/settings/public' && method === 'GET') {
    json(res, { serviceQrUrl: POSTER_SETTINGS.qrUrl });
    return;
  }

  /* ---------------- 海报配置（二维码 + 左上角标题 + 版式） ---------------- */
  if (path === '/admin/settings/poster') {
    if (needCap('admin:event:write')) return;
    if (method === 'PUT') {
      const body = JSON.parse((await readBody(req)) || '{}') as {
        qrUrl?: string | null; siteQrUrl?: string | null;
        brandTitle?: string | null; layout?: unknown;
      };
      POSTER_SETTINGS.qrUrl = body.qrUrl ?? null;
      POSTER_SETTINGS.siteQrUrl = body.siteQrUrl ?? null;
      POSTER_SETTINGS.brandTitle = (body.brandTitle ?? '').trim() || null;
      // 只在显式传了 layout 时才改，避免「改二维码」把设计好的版式清掉
      if (body.layout !== undefined) POSTER_SETTINGS.layout = body.layout ?? null;
    }
    json(res, {
      qrUrl: POSTER_SETTINGS.qrUrl,
      siteQrUrl: POSTER_SETTINGS.siteQrUrl,
      brandTitle: POSTER_SETTINGS.brandTitle,
      layout: POSTER_SETTINGS.layout,
    });
    return;
  }

  /* ---------------- 海报版式（设计器）：独立读写，不动二维码 ---------------- */
  if (path === '/admin/settings/poster/layout') {
    if (needCap('admin:event:write')) return;
    if (method === 'PUT') {
      const body = JSON.parse((await readBody(req)) || '{}') as { layout?: unknown };
      POSTER_SETTINGS.layout = body.layout ?? null;
    }
    json(res, POSTER_SETTINGS.layout);
    return;
  }

  /* ---------------- 图片上传（Mock 不解析文件，返回同尺寸占位图） ---------------- */
  if (path === '/admin/uploads' && method === 'POST') {
    if (needCap('admin:media:upload')) return;
    await readBody(req);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600"><rect width="100%" height="100%" fill="#FADCD1"/><g fill="#78B3AB"><ellipse cx="240" cy="330" rx="95" ry="70"/><ellipse cx="150" cy="220" rx="34" ry="46"/><ellipse cx="226" cy="170" rx="34" ry="46"/><ellipse cx="300" cy="180" rx="32" ry="44"/><ellipse cx="356" cy="240" rx="30" ry="42"/></g><text x="240" y="470" font-size="22" fill="#5F7F7A" text-anchor="middle" font-family="sans-serif">Mock 已上传</text></svg>`;
    json(res, {
      url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      name: 'mock-upload.png',
      size: 1024,
      mimeType: 'image/png',
    }, 201);
    return;
  }

  if (path === '/admin/exports') {
    if (needCap('admin:export')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as { target?: string };
    const csv = 'id,created_at\n1,2026-11-09\n2,2026-11-09\n';
    json(res, { url: `data:text/csv;charset=utf-8,${encodeURIComponent(`${body.target ?? 'export'}\n${csv}`)}`, traceId: 'mock-trace' });
    return;
  }

  /* ---------------- 会员导入（Mock 不解析真实文件，返回固定演示数据） ---------------- */
  if (path === '/admin/members/import/template') {
    if (needCap('admin:membership:grant')) return;
    const csv = '微信号,昵称,会员等级,有效期至,积分,赠送积分,备注\ncatpaw_vip01,小爪,VIP,2027-06-30,500,100,老会员补录\n';
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="member-import-template.csv"');
    res.end(`\uFEFF${csv}`);
    return;
  }
  if (path === '/admin/members/import/preview') {
    if (needCap('admin:membership:grant')) return;
    await readBody(req); // 丢弃 multipart 内容
    json(res, {
      columns: ['微信号', '昵称', '会员等级', '有效期至', '积分', '赠送积分', '备注'],
      unknownColumns: [],
      total: IMPORT_PREVIEW_ROWS.length,
      ok: IMPORT_PREVIEW_ROWS.filter((r) => r.status === 'OK').length,
      warn: IMPORT_PREVIEW_ROWS.filter((r) => r.status === 'WARN').length,
      error: IMPORT_PREVIEW_ROWS.filter((r) => r.status === 'ERROR').length,
      rows: IMPORT_PREVIEW_ROWS,
      fatal: [],
    });
    return;
  }
  if (path === '/admin/members/import/commit' && method === 'POST') {
    if (needCap('admin:membership:grant')) return;
    const body = JSON.parse((await readBody(req)) || '{}') as { rows?: Array<{ row: number; wechatId: string }>; overwrite?: boolean };
    const rows = body.rows ?? [];
    const existed = rows.filter((r) => IMPORT_PREVIEW_ROWS.find((p) => p.row === r.row)?.exists);
    const created = rows.filter((r) => !IMPORT_PREVIEW_ROWS.find((p) => p.row === r.row)?.exists);
    const temporaryPassword = 'Aw1MockImport2026';
    json(res, {
      created: created.length,
      updated: body.overwrite ? existed.length : 0,
      skipped: body.overwrite ? 0 : existed.length,
      failed: 0,
      errors: [],
      credentials: created.map((r) => ({ wechatId: r.wechatId, nickname: r.nickname ?? null, temporaryPassword })),
    });
    return;
  }

  /* ---------------- KOL 商务（Mock）：与后端同口径的商单台账 ---------------- */
  if (path.startsWith('/admin/kol')) {
    if (needCap('admin:kol:read')) return;
    /** 敏感字段（收款账户 / 税票备注）只有管理员看得到，Operator 拿到 null，与 DTO 一致 */
    const sensitive = caps.includes('admin:kol:sensitive');
    const readKolBody = async (): Promise<Record<string, unknown>> =>
      JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
    const kolStr = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
    const kolStrOrNull = (v: unknown): string | null =>
      typeof v === 'string' && v.length > 0 ? v : null;
    const kolNum = (v: unknown, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    const kolNumOrNull = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;
    const kolArr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

    if (path === '/admin/kol/overview' && method === 'GET') {
      const month = KOL_NOW().slice(0, 7);
      const monthOrders = KOL_ORDERS.filter((o) => o.acceptDate.startsWith(month) && o.status !== 'CANCELLED');
      const pendingSettle = KOL_ORDERS.filter((o) => o.status === 'COMPLETED' && !kolSettledOf(o.id));
      // 趋势只算「已完成」的单：进行中的单钱还没到手，画进趋势会虚高
      const monthKeys = kolMonthKeysBack(6);
      const trend = monthKeys.map((key) => {
        const rows = KOL_ORDERS.filter((o) => o.status === 'COMPLETED' && o.acceptDate.startsWith(key));
        return {
          month: key,
          orderCount: rows.length,
          grossCent: rows.reduce((s, o) => s + o.grossCent, 0),
          commissionCent: rows.reduce((s, o) => s + o.commissionCent, 0),
          netCent: rows.reduce((s, o) => s + o.netCent, 0),
        };
      });
      const byType = new Map<string, { orderCount: number; grossCent: number; commissionCent: number }>();
      for (const o of KOL_ORDERS) {
        if (o.status === 'CANCELLED' || o.acceptDate < `${monthKeys[0]}-01`) continue;
        const cur = byType.get(o.type) ?? { orderCount: 0, grossCent: 0, commissionCent: 0 };
        cur.orderCount += 1;
        cur.grossCent += o.grossCent;
        cur.commissionCent += o.commissionCent;
        byType.set(o.type, cur);
      }
      json(res, {
        monthOrderCount: monthOrders.length,
        monthGrossCent: monthOrders.reduce((s, o) => s + o.grossCent, 0),
        monthCommissionCent: monthOrders.reduce((s, o) => s + o.commissionCent, 0),
        monthNetCent: monthOrders.reduce((s, o) => s + o.netCent, 0),
        inProgressCount: KOL_ORDERS.filter((o) => o.status === 'IN_PROGRESS').length,
        deliveredCount: KOL_ORDERS.filter((o) => o.status === 'DELIVERED').length,
        pendingSettleCent: pendingSettle.reduce((s, o) => s + o.netCent, 0),
        pendingPayCent: KOL_SETTLEMENTS.filter((s) => s.status === 'CONFIRMED')
          .reduce((s, x) => s + x.netCent, 0),
        activeKolCount: KOL_PROFILES.filter((p) => p.status === 'ACTIVE').length,
        activeBrandCount: KOL_BRANDS.length,
        trend,
        typeBreakdown: [...byType.entries()].map(([type, v]) => ({ type, ...v })),
      });
      return;
    }

    /* -------- 品牌 -------- */
    if (path === '/admin/kol/brands/options' && method === 'GET') {
      json(res, KOL_BRANDS.map(kolBrandWithStats));
      return;
    }
    if (path === '/admin/kol/brands' && method === 'GET') {
      const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
      json(res, paginate(
        KOL_BRANDS.map(kolBrandWithStats).filter((b) => !kw
          || b.name.toLowerCase().includes(kw)
          || (b.industry ?? '').toLowerCase().includes(kw)),
      ));
      return;
    }
    if (path === '/admin/kol/brands' && method === 'POST') {
      if (needCap('admin:kol:write')) return;
      const b = await readKolBody();
      const name = kolStr(b.name).trim();
      if (!name) { fail(res, BIZ_CODES.INVALID_PARAM, '品牌名称不能为空'); return; }
      if (KOL_BRANDS.some((x) => x.name === name)) { fail(res, BIZ_CODES.INVALID_PARAM, '同名品牌已存在'); return; }
      const stamp = KOL_NOW();
      const row: KolBrandDto = {
        id: String(KOL_BRAND_SEQ++), name, industry: kolStrOrNull(b.industry),
        contacts: kolArr(b.contacts), note: kolStrOrNull(b.note),
        orderCount: 0, grossCent: 0, createdAt: stamp, updatedAt: stamp,
      };
      KOL_BRANDS.unshift(row);
      json(res, { id: row.id }, 201);
      return;
    }
    const brandOne = /^\/admin\/kol\/brands\/([^/]+)$/.exec(path);
    if (brandOne) {
      if (needCap('admin:kol:write')) return;
      const row = KOL_BRANDS.find((x) => x.id === brandOne[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '品牌不存在', 404); return; }
      if (method === 'GET') { json(res, kolBrandWithStats(row)); return; }
      if (method === 'PATCH') {
        const b = await readKolBody();
        if (typeof b.name === 'string') {
          const name = b.name.trim();
          if (!name) { fail(res, BIZ_CODES.INVALID_PARAM, '品牌名称不能为空'); return; }
          if (KOL_BRANDS.some((x) => x.id !== row.id && x.name === name)) {
            fail(res, BIZ_CODES.INVALID_PARAM, '同名品牌已存在');
            return;
          }
          row.name = name;
        }
        if ('industry' in b) row.industry = kolStrOrNull(b.industry);
        if ('contacts' in b) row.contacts = kolArr(b.contacts);
        if ('note' in b) row.note = kolStrOrNull(b.note);
        row.updatedAt = KOL_NOW();
        json(res, { id: row.id });
        return;
      }
      if (method === 'DELETE') {
        // 品牌下还有商单就拒绝：历史商单上的品牌名是快照，删了品牌会让统计对不上
        if (KOL_ORDERS.some((o) => o.brandId === row.id)) {
          fail(res, BIZ_CODES.INVALID_PARAM, '该品牌下还有商单，不能删除');
          return;
        }
        KOL_BRANDS.splice(KOL_BRANDS.indexOf(row), 1);
        json(res, { id: row.id });
        return;
      }
    }

    /* -------- 达人档案 -------- */
    if (path === '/admin/kol/profiles/model-options' && method === 'GET') {
      json(res, MODELS.map((m) => ({
        modelId: m.id,
        nickname: m.stageName,
        realName: null,
        socials: (m.socialAccounts ?? []).map((s) => ({
          platform: String(s.platform), account: s.handle, url: s.url ?? null,
        })),
        avatarUrl: m.photoUrls?.[0] ?? null,
        photoUrls: [...(m.photoUrls ?? [])],
        importedKolId: KOL_PROFILES.find((p) => p.modelId === m.id)?.id ?? null,
      })));
      return;
    }
    if (path === '/admin/kol/profiles' && method === 'GET') {
      const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
      const status = url.searchParams.get('status');
      json(res, paginate(KOL_PROFILES.map((p) => kolProfileWithStats(p, sensitive))
        .filter((p) => (!status || p.status === status)
          && (!kw || p.nickname.toLowerCase().includes(kw) || (p.realName ?? '').toLowerCase().includes(kw)))));
      return;
    }
    if (path === '/admin/kol/profiles' && method === 'POST') {
      if (needCap('admin:kol:write')) return;
      const b = await readKolBody();
      const nickname = kolStr(b.nickname).trim();
      if (!nickname) { fail(res, BIZ_CODES.INVALID_PARAM, '达人称谓不能为空'); return; }
      const stamp = KOL_NOW();
      const photos = Array.isArray(b.photoUrls) ? (b.photoUrls as string[]) : [];
      const row: KolProfileDto = {
        id: String(KOL_PROFILE_SEQ++), modelId: kolStrOrNull(b.modelId), nickname,
        realName: kolStrOrNull(b.realName), phone: kolStrOrNull(b.phone),
        // 封面跟第一张照片走，与后端 INSERT 同口径
        avatarUrl: photos[0] ?? kolStrOrNull(b.avatarUrl),
        photoUrls: photos,
        heightCm: null, measurements: null,
        socials: kolArr(b.socials),
        defaultCommissionBps: kolNumOrNull(b.defaultCommissionBps),
        settleMode: (kolStr(b.settleMode, 'PERSONAL') === 'COMPANY' ? 'COMPANY' : 'PERSONAL'),
        bankInfo: kolStrOrNull(b.bankInfo), taxNote: kolStrOrNull(b.taxNote),
        status: (kolStr(b.status, 'ACTIVE') === 'PAUSED' ? 'PAUSED' : 'ACTIVE'),
        note: kolStrOrNull(b.note), orderCount: 0, netTotalCent: 0,
        createdAt: stamp, updatedAt: stamp,
      };
      KOL_PROFILES.unshift(row);
      json(res, { id: row.id }, 201);
      return;
    }
    const profileOne = /^\/admin\/kol\/profiles\/([^/]+)$/.exec(path);
    if (profileOne) {
      if (needCap('admin:kol:write')) return;
      const row = KOL_PROFILES.find((x) => x.id === profileOne[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '达人档案不存在', 404); return; }
      if (method === 'GET') { json(res, kolProfileWithStats(row, sensitive)); return; }
      if (method === 'PATCH') {
        const b = await readKolBody();
        if ('nickname' in b) {
          const nickname = kolStr(b.nickname).trim();
          if (!nickname) { fail(res, BIZ_CODES.INVALID_PARAM, '达人称谓不能为空'); return; }
          row.nickname = nickname;
        }
        if ('modelId' in b) row.modelId = kolStrOrNull(b.modelId);
        if ('realName' in b) row.realName = kolStrOrNull(b.realName);
        if ('phone' in b) row.phone = kolStrOrNull(b.phone);
        if ('avatarUrl' in b) row.avatarUrl = kolStrOrNull(b.avatarUrl);
        if ('photoUrls' in b) {
          row.photoUrls = Array.isArray(b.photoUrls) ? (b.photoUrls as string[]) : [];
          // 封面始终跟第一张走，避免只改照片不改头像造成列表与详情不一致
          row.avatarUrl = row.photoUrls[0] ?? row.avatarUrl;
        }
        if ('socials' in b) row.socials = kolArr(b.socials);
        if ('defaultCommissionBps' in b) row.defaultCommissionBps = kolNumOrNull(b.defaultCommissionBps);
        if ('settleMode' in b) row.settleMode = kolStr(b.settleMode) === 'COMPANY' ? 'COMPANY' : 'PERSONAL';
        if ('bankInfo' in b) row.bankInfo = kolStrOrNull(b.bankInfo);
        if ('taxNote' in b) row.taxNote = kolStrOrNull(b.taxNote);
        if ('status' in b) row.status = kolStr(b.status) === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
        if ('note' in b) row.note = kolStrOrNull(b.note);
        row.updatedAt = KOL_NOW();
        json(res, { id: row.id });
        return;
      }
      if (method === 'DELETE') {
        if (KOL_ORDERS.some((o) => o.kolId === row.id)) {
          fail(res, BIZ_CODES.INVALID_PARAM, '该达人还有商单，不能删除（可改为「已暂停」）');
          return;
        }
        KOL_PROFILES.splice(KOL_PROFILES.indexOf(row), 1);
        json(res, { id: row.id });
        return;
      }
    }

    /* -------- 商单 -------- */
    if (path === '/admin/kol/orders' && method === 'GET') {
      const p = url.searchParams;
      const kw = (p.get('keyword') ?? '').trim().toLowerCase();
      const unsettledOnly = p.get('unsettledOnly') === 'true';
      const from = p.get('dateFrom');
      const to = p.get('dateTo');
      json(res, paginate(KOL_ORDERS.map(kolOrderView).filter((o) => {
        if (p.get('status') && o.status !== p.get('status')) return false;
        if (p.get('type') && o.type !== p.get('type')) return false;
        if (p.get('kolId') && o.kolId !== p.get('kolId')) return false;
        if (p.get('brandId') && o.brandId !== p.get('brandId')) return false;
        if (unsettledOnly && o.settled) return false;
        if (from && o.acceptDate < from) return false;
        if (to && o.acceptDate > to) return false;
        if (kw && !`${o.orderNo} ${o.title} ${o.kolNickname} ${o.brandName}`.toLowerCase().includes(kw)) return false;
        return true;
      })));
      return;
    }
    if (path === '/admin/kol/orders' && method === 'POST') {
      if (needCap('admin:kol:write')) return;
      const b = await readKolBody();
      const kol = KOL_PROFILES.find((x) => x.id === kolStr(b.kolId));
      const brand = KOL_BRANDS.find((x) => x.id === kolStr(b.brandId));
      if (!kol || !brand) { fail(res, BIZ_CODES.INVALID_PARAM, '达人档案或品牌不存在'); return; }
      const title = kolStr(b.title).trim();
      if (!title) { fail(res, BIZ_CODES.INVALID_PARAM, '商单内容不能为空'); return; }
      const grossCent = kolNum(b.grossCent, -1);
      if (grossCent < 0) { fail(res, BIZ_CODES.INVALID_PARAM, '品牌支付金额不能为负'); return; }
      // 比例优先级：本次显式传入 > 档案默认；0 是合法值（不抽成），所以只判 null 不能写 ||
      const explicitBps = kolNumOrNull(b.commissionBps);
      const commissionBps = explicitBps ?? kol.defaultCommissionBps;
      if (commissionBps == null) { fail(res, BIZ_CODES.INVALID_PARAM, '该达人未设置默认分成比例，请在建单时填写'); return; }
      const split = splitCommission(grossCent, commissionBps);
      const stamp = KOL_NOW();
      const row: KolOrderDto = {
        id: String(Date.now()), orderNo: `KOL-${stamp.slice(0, 4)}-${String(KOL_ORDER_SEQ++).padStart(4, '0')}`,
        kolId: kol.id, brandId: brand.id, kolNickname: kol.nickname, brandName: brand.name,
        title, type: kolStr(b.type, 'PAID') as KolOrderDto['type'],
        status: 'IN_PROGRESS', platforms: kolArr(b.platforms),
        deliverable: kolStrOrNull(b.deliverable),
        grossCent: split.grossCent, commissionBps, commissionCent: split.commissionCent, netCent: split.netCent,
        acceptDate: kolStr(b.acceptDate, stamp.slice(0, 10)), submitDate: kolStrOrNull(b.submitDate),
        productName: kolStrOrNull(b.productName), productValueCent: kolNumOrNull(b.productValueCent),
        note: kolStrOrNull(b.note), settled: false, createdAt: stamp, updatedAt: stamp,
      };
      KOL_ORDERS.unshift(row);
      json(res, { id: row.id, orderNo: row.orderNo }, 201);
      return;
    }
    const orderAction = /^\/admin\/kol\/orders\/([^/]+)\/action$/.exec(path);
    if (orderAction && method === 'POST') {
      if (needCap('admin:kol:write')) return;
      const row = KOL_ORDERS.find((x) => x.id === orderAction[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '商单不存在', 404); return; }
      const b = await readKolBody();
      const nextOf: Record<string, string> = { DELIVER: 'DELIVERED', COMPLETE: 'COMPLETED', CANCEL: 'CANCELLED' };
      const next = nextOf[kolStr(b.action)];
      if (!next) { fail(res, BIZ_CODES.INVALID_PARAM, '未知操作'); return; }
      const allowed: Record<string, string[]> = {
        IN_PROGRESS: ['DELIVERED', 'COMPLETED', 'CANCELLED'],
        DELIVERED: ['COMPLETED', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: [],
      };
      if (!(allowed[row.status] ?? []).includes(next)) {
        fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '当前商单状态不支持该操作', 409);
        return;
      }
      // 与后端一致：只有「取消」会被批次挡住（改金额走 PATCH，同样是上面那条拦截）
      if (next === 'CANCELLED' && kolSettledOf(row.id)) {
        fail(res, BIZ_CODES.INVALID_PARAM, '该商单已进入结算批次，如需取消请先作废批次');
        return;
      }
      row.status = next as KolOrderDto['status'];
      // 交付时顺手补交付日：运营点「已交付」通常就是当天
      if (next === 'DELIVERED' && row.submitDate == null) row.submitDate = KOL_NOW().slice(0, 10);
      row.updatedAt = KOL_NOW();
      json(res, { id: row.id, status: row.status });
      return;
    }
    /* -------- Excel 导入（必须排在 /orders/:id 之前：否则 import 会被当成商单 id） -------- */
    if (path === '/admin/kol/orders/import/template' && method === 'GET') {
      if (needCap('admin:kol:write')) return;
      const csv = '达人昵称,品牌名,内容,类型,投放平台,交付要求,品牌付(元),抽成比例(%),接单日,交稿日,产品名称,产品价值(元),备注\n'
        + '犬了个牙,星野咖啡,秋冬新品 1 条笔记,付费,小红书,发布后 7 天不删,1234.56,30,2026-12-01,,,\n';
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="kol-order-import-template.csv"');
      res.end(`\uFEFF${csv}`);
      return;
    }
    if (path === '/admin/kol/orders/import/preview' && method === 'POST') {
      if (needCap('admin:kol:write')) return;
      await readBody(req); // 丢弃 multipart 内容：演示模式不解析真实 xlsx
      const kol = KOL_PROFILES.find((p) => p.status === 'ACTIVE');
      const brand = KOL_BRANDS[0];
      if (!kol || !brand) {
        json(res, { columns: [], unknownColumns: [], total: 0, ok: 0, warn: 0, error: 0, rows: [], fatal: '演示数据里还没有达人档案或品牌，先各建一条再试' });
        return;
      }
      const grossCent = 123456;
      const bps = kol.defaultCommissionBps ?? 0;
      const split = splitCommission(grossCent, bps);
      const rows = [
        {
          row: 2, status: 'WARN', messages: ['演示数据：文件内容未真实解析'],
          raw: { kolNickname: kol.nickname, brandName: brand.name, title: '演示导入商单', type: '付费', platforms: '小红书', deliverable: '', grossYuan: '1234.56', commissionPercent: '30', acceptDate: KOL_NOW().slice(0, 10), submitDate: '', productName: '', productValueYuan: '', note: '' },
          platforms: ['XIAOHONGSHU'],
          type: 'PAID',
          grossCent: split.grossCent, commissionBps: bps, commissionCent: split.commissionCent, netCent: split.netCent,
          kolId: kol.id, brandId: brand.id,
        },
        {
          row: 3, status: 'ERROR', messages: ['品牌「不存在的品牌」在系统里没有'],
          raw: { kolNickname: kol.nickname, brandName: '不存在的品牌', title: '演示错误行', type: '付费', platforms: '小红书', deliverable: '', grossYuan: '100', commissionPercent: '', acceptDate: '', submitDate: '', productName: '', productValueYuan: '', note: '' },
          platforms: ['XIAOHONGSHU'],
          type: 'PAID',
          grossCent: 10000, commissionBps: bps, commissionCent: splitCommission(10000, bps).commissionCent, netCent: splitCommission(10000, bps).netCent,
          kolId: kol.id, brandId: null,
        },
      ];
      json(res, { columns: ['达人昵称', '品牌名', '内容'], unknownColumns: [], total: 2, ok: 0, warn: 1, error: 1, rows, fatal: null });
      return;
    }
    if (path === '/admin/kol/orders/import/commit' && method === 'POST') {
      if (needCap('admin:kol:write')) return;
      const b = await readKolBody();
      const rows = kolArr<Record<string, unknown>>(b.rows);
      let created = 0;
      const failed: Array<{ row: number; message: string }> = [];
      for (const r of rows) {
        const kol = KOL_PROFILES.find((x) => x.id === kolStr(r.kolId));
        const brand = KOL_BRANDS.find((x) => x.id === kolStr(r.brandId));
        if (!kol || !brand) {
          failed.push({ row: kolNum(r.row, 0), message: '达人档案或品牌不存在' });
          continue;
        }
        const grossCent = kolNum(r.grossCent, 0);
        const split = splitCommission(grossCent, kolNum(r.commissionBps, 0));
        const stamp = KOL_NOW();
        const row: KolOrderDto = {
          id: String(Date.now()) + created, orderNo: `KOL-${stamp.slice(0, 4)}-${String(KOL_ORDER_SEQ++).padStart(4, '0')}`,
          kolId: kol.id, brandId: brand.id, kolNickname: kol.nickname, brandName: brand.name,
          title: kolStr(r.title), type: kolStr(r.type, 'PAID') as KolOrderDto['type'],
          status: 'IN_PROGRESS', platforms: kolArr(r.platforms), deliverable: kolStrOrNull(r.deliverable),
          grossCent: split.grossCent, commissionBps: kolNum(r.commissionBps, 0),
          commissionCent: split.commissionCent, netCent: split.netCent,
          acceptDate: kolStr(r.acceptDate, stamp.slice(0, 10)), submitDate: kolStrOrNull(r.submitDate),
          productName: kolStrOrNull(r.productName), productValueCent: kolNumOrNull(r.productValueCent),
          note: kolStrOrNull(r.note), settled: false, createdAt: stamp, updatedAt: stamp,
        };
        KOL_ORDERS.unshift(row);
        created += 1;
      }
      json(res, { created, failed });
      return;
    }
    const orderLinks = /^\/admin\/kol\/orders\/([^/]+)\/links$/.exec(path);
    if (orderLinks && method === 'PUT') {
      if (needCap('admin:kol:write')) return;
      const row = KOL_ORDERS.find((x) => x.id === orderLinks[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '商单不存在', 404); return; }
      const b = await readKolBody();
      const stamp = KOL_NOW();
      const links = kolArr<Record<string, unknown>>(b.links).map((l, i) => ({
        id: `${row.id}-${i}`,
        platform: kolStr(l.platform, 'XIAOHONGSHU'),
        url: kolStr(l.url),
        note: kolStrOrNull(l.note),
        createdAt: stamp,
      }));
      KOL_LINKS.set(row.id, links);
      json(res, { ...kolOrderView(row), publishLinks: links, publishLinkCount: links.length });
      return;
    }

    const orderOne = /^\/admin\/kol\/orders\/([^/]+)$/.exec(path);
    if (orderOne) {
      const row = KOL_ORDERS.find((x) => x.id === orderOne[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '商单不存在', 404); return; }
      if (method === 'GET') {
        const links = KOL_LINKS.get(row.id) ?? [];
        json(res, { ...kolOrderView(row), publishLinks: links, publishLinkCount: links.length });
        return;
      }
      if (method === 'PATCH') {
        if (needCap('admin:kol:write')) return;
        if (kolSettledOf(row.id)) {
          fail(res, BIZ_CODES.INVALID_PARAM, '该商单已进入结算批次，如需调整请先作废批次');
          return;
        }
        const b = await readKolBody();
        if (typeof b.grossCent === 'number' || typeof b.commissionBps === 'number') {
          const grossCent = kolNum(b.grossCent, row.grossCent);
          const commissionBps = kolNum(b.commissionBps, row.commissionBps);
          if (grossCent < 0) { fail(res, BIZ_CODES.INVALID_PARAM, '品牌支付金额不能为负'); return; }
          const split = splitCommission(grossCent, commissionBps);
          row.grossCent = split.grossCent;
          row.commissionBps = commissionBps;
          row.commissionCent = split.commissionCent;
          row.netCent = split.netCent;
        }
        if (typeof b.title === 'string') row.title = b.title.trim() || row.title;
        if (typeof b.type === 'string') row.type = b.type as KolOrderDto['type'];
        if ('platforms' in b) row.platforms = kolArr(b.platforms);
        if ('deliverable' in b) row.deliverable = kolStrOrNull(b.deliverable);
        // 归属（kolId / brandId）刻意不允许修改：换人换品牌应取消重开
        if ('acceptDate' in b) row.acceptDate = kolStr(b.acceptDate, row.acceptDate);
        if ('submitDate' in b) row.submitDate = kolStrOrNull(b.submitDate);
        if ('productName' in b) row.productName = kolStrOrNull(b.productName);
        if ('productValueCent' in b) row.productValueCent = kolNumOrNull(b.productValueCent);
        if ('note' in b) row.note = kolStrOrNull(b.note);
        row.updatedAt = KOL_NOW();
        json(res, { id: row.id });
        return;
      }
    }

    /* -------- 结算 -------- */
    if (path === '/admin/kol/settlements' && method === 'GET') {
      const kw = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
      const status = url.searchParams.get('status');
      json(res, paginate(KOL_SETTLEMENTS
        .filter((s) => (!status || s.status === status)
          && (!kw || `${s.settleNo} ${s.kolNickname}`.toLowerCase().includes(kw)))
        .map(kolSettleView)));
      return;
    }
    if (path === '/admin/kol/settlements' && method === 'POST') {
      if (needCap('admin:kol:settle')) return;
      const b = await readKolBody();
      const kol = KOL_PROFILES.find((x) => x.id === kolStr(b.kolId));
      if (!kol) { fail(res, BIZ_CODES.INVALID_PARAM, '达人档案不存在'); return; }
      const from = kolStr(b.periodStart);
      const to = kolStr(b.periodEnd);
      const wantIds = kolArr<string>(b.orderIds);
      const picked = KOL_ORDERS.filter((o) => o.kolId === kol.id
        && o.status === 'COMPLETED'
        && !kolSettledOf(o.id)
        && o.acceptDate >= from && o.acceptDate <= to
        && (wantIds.length === 0 || wantIds.includes(o.id)));
      if (!picked.length) { fail(res, BIZ_CODES.INVALID_PARAM, '该期间没有可结算的商单'); return; }
      const lines: KolSettlementOrderDto[] = picked.map((o) => ({
        orderId: o.id, orderNo: o.orderNo, title: o.title, brandName: o.brandName,
        acceptDate: o.acceptDate, submitDate: o.submitDate,
        grossCent: o.grossCent, commissionBps: o.commissionBps,
        commissionCent: o.commissionCent, netCent: o.netCent,
      }));
      // 批次金额 = 逐单求和，不是对总额重新按比例算
      const stamp = KOL_NOW();
      const row: KolSettlementDetailDto = {
        id: String(Date.now()),
        settleNo: `JS-${to.slice(0, 4)}-${to.slice(5, 7)}-K${String(KOL_SETTLE_SEQ++).padStart(3, '0')}`,
        kolId: kol.id, kolNickname: kol.nickname, periodStart: from, periodEnd: to,
        grossCent: lines.reduce((s, o) => s + o.grossCent, 0),
        commissionCent: lines.reduce((s, o) => s + o.commissionCent, 0),
        netCent: lines.reduce((s, o) => s + o.netCent, 0),
        orderCount: lines.length, status: 'DRAFT',
        paidAt: null, paidBy: null, paidByName: null, paidMethod: null, paidRef: null,
        remark: kolStrOrNull(b.remark), createdAt: stamp, updatedAt: stamp, orders: lines,
        voucherUrls: [],
      };
      KOL_SETTLEMENTS.unshift(row);
      json(res, { id: row.id, settleNo: row.settleNo }, 201);
      return;
    }
    const settleAction = /^\/admin\/kol\/settlements\/([^/]+)\/action$/.exec(path);
    if (settleAction && method === 'POST') {
      if (needCap('admin:kol:settle')) return;
      const row = KOL_SETTLEMENTS.find((x) => x.id === settleAction[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '结算批次不存在', 404); return; }
      const b = await readKolBody();
      const next = kolStr(b.status);
      const allowed: Record<string, string[]> = {
        DRAFT: ['CONFIRMED', 'VOID'], CONFIRMED: ['PAID', 'VOID'], PAID: [], VOID: [],
      };
      if (!(allowed[row.status] ?? []).includes(next)) {
        fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '当前结算批次状态不支持该操作', 409);
        return;
      }
      row.status = next as KolSettlementDetailDto['status'];
      if (next === 'PAID') {
        row.paidAt = KOL_NOW();
        row.paidBy = acc!.id;
        row.paidByName = acc!.nickname ?? null;
        row.paidMethod = kolStrOrNull(b.paidMethod);
        row.paidRef = kolStrOrNull(b.paidRef);
      }
      row.updatedAt = KOL_NOW();
      json(res, { id: row.id, status: row.status });
      return;
    }
    const settleOne = /^\/admin\/kol\/settlements\/([^/]+)$/.exec(path);
    if (settleOne && method === 'GET') {
      const row = KOL_SETTLEMENTS.find((x) => x.id === settleOne[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '结算批次不存在', 404); return; }
      json(res, kolSettleView(row));
      return;
    }

    const settleVouchers = /^\/admin\/kol\/settlements\/([^/]+)\/vouchers$/.exec(path);
    if (settleVouchers && method === 'PUT') {
      if (needCap('admin:kol:settle')) return;
      const row = KOL_SETTLEMENTS.find((x) => x.id === settleVouchers[1]);
      if (!row) { fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, '结算批次不存在', 404); return; }
      // 与后端一致：只有已确认 / 已打款可以传凭证
      if (row.status !== 'CONFIRMED' && row.status !== 'PAID') {
        fail(res, BIZ_CODES.ILLEGAL_TRANSITION, '只有「已确认」「已打款」的批次可以上传凭证', 409);
        return;
      }
      const b = await readKolBody();
      row.voucherUrls = kolArr<string>(b.voucherUrls).slice(0, 6);
      row.updatedAt = KOL_NOW();
      json(res, kolSettleView(row));
      return;
    }

    /* -------- CSV 导出：演示模式给一个能下载的最小文件 -------- */
    if (path === '/admin/kol/exports' && method === 'POST') {
      const b = await readKolBody();
      const target = kolStr(b.target, 'kol_orders');
      const header = target === 'kol_settlements'
        ? '批次号,达人,期间开始,期间结束,单数,品牌付(元),公司抽成(元),应付达人(元),状态'
        : '单号,达人,品牌,内容,类型,状态,投放平台,品牌付(元),抽成比例(%),公司抽成(元),应付达人(元)';
      const lines = [header];
      if (target === 'kol_settlements') {
        for (const s of KOL_SETTLEMENTS) {
          lines.push([s.settleNo, s.kolNickname, s.periodStart, s.periodEnd, String(s.orderCount),
            (s.grossCent / 100).toFixed(2), (s.commissionCent / 100).toFixed(2), (s.netCent / 100).toFixed(2), s.status].join(','));
        }
      } else {
        for (const o of KOL_ORDERS) {
          lines.push([o.orderNo, o.kolNickname, o.brandName, o.title.replace(/,/g, '，'), o.type, o.status,
            o.platforms.join(' / '), (o.grossCent / 100).toFixed(2), String(o.commissionBps / 100),
            (o.commissionCent / 100).toFixed(2), (o.netCent / 100).toFixed(2)].join(','));
        }
      }
      const csv = lines.join('\n');
      json(res, {
        url: `data:text/csv;charset=utf-8;base64,${Buffer.from(`\uFEFF${csv}`, 'utf8').toString('base64')}`,
        rows: lines.length - 1,
        traceId: 'mock-trace',
      });
      return;
    }

    fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, `Mock 未实现该接口：${method} ${path}`, 404);
    return;
  }

  fail(res, BIZ_CODES.RESOURCE_NOT_FOUND, `Mock 未实现该接口：${method} ${path}`, 404);
}

export function mockApiPlugin(): Plugin {
  return {
    name: 'photo-mock-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        if (!path.startsWith('/api/v1')) { next(); return; }
        void mockHandler(req, res).catch(() => {
          if (!res.headersSent) fail(res, 5000, 'Mock 处理失败', 500);
        });
      });
    },
  };
}
