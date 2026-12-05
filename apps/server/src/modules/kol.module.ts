/**
 * KOL 商务（迁移 033）：品牌 / 达人档案 / 商单 / 结算四组后台接口。
 *
 * 与摄影会模块的三条边界（也是本文件所有设计取舍的来源）：
 *
 * 1. **钱是钱，积分是积分**。这里下发、汇总的全是「分」，一律 `Number()` 直出，
 *    绝不经过 `points()` 那套「一分等于一积分」的换算。整站去货币化只针对会员余额，
 *    不代表商务侧能拿积分计价——那会让对账口径彻底混乱。
 * 2. **金额建单即快照**。商单同时存 `commission_bps / commission_amount_cent /
 *    net_amount_cent` 三个值，之后改达人档案的默认比例、改品牌名，都不动历史单。
 * 3. **改单不能改归属**。换达人/换品牌等于换一笔生意，应取消重开。红线的理由是：
 *    结算批次已按「当时那张单归谁」记过明细，事后改归属会让批次里的快照对不上。
 *
 * 四个能力点分工（见 shared/capabilities.ts）：
 * - `admin:kol:read` 读，运营与管理员都有；
 * - `admin:kol:write` 增改品牌/档案/商单，运营与管理员都有；
 * - `admin:kol:settle` 生成与推进结算批次，**只给管理员**——沿用「运营不碰钱」的既有分工；
 * - `admin:kol:sensitive` 读银行卡与税务备注，**只给管理员**。
 *   无权时敏感字段下发 `null` 而不是空串，前端才能区分「没填」与「无权看」。
 */
import type { Express } from 'express';
import { Router } from 'express';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import {
  API_BASE_PATH,
  AppError,
  BIZ_CODES,
  KOL_ORDER_TRANSITIONS,
  KOL_SETTLEMENT_TRANSITIONS,
  canTransition,
  kolBrandListQuerySchema,
  kolBrandSchema,
  kolOrderActionSchema,
  kolOrderCreateSchema,
  kolOrderListQuerySchema,
  kolOrderUpdateSchema,
  kolProfileListQuerySchema,
  kolProfileSchema,
  kolSettlementActionSchema,
  kolSettlementCreateSchema,
  kolSettlementListQuerySchema,
  kolOrderNo,
  kolSettleNo,
  splitCommission,
  sumSplits,
  type KolBrandPayload,
  type KolOrderActionPayload,
  type KolOrderCreatePayload,
  type KolOrderListQueryInput,
  type KolOrderStatus,
  type KolOrderUpdatePayload,
  type KolProfilePayload,
  type KolSettlementActionPayload,
  type KolSettlementCreatePayload,
  type KolSplit,
} from '@photo/shared';
import { pool, withTransaction } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { requireCapabilities } from '../middleware/authorize';
import { getIdentity } from '../middleware/context';
import { asyncHandler } from '../middleware/error';
import { validateBody, validateQuery } from '../middleware/validate';
import { auditOf } from '../middleware/audit';
import {
  kolBrandDtoOf,
  kolOrderDtoOf,
  kolProfileDtoOf,
  kolSettlementDtoOf,
  kolSettlementOrderDtoOf,
  pageArgsOf,
  paginatedOf,
  type KolBrandRow,
  type KolOrderRow,
  type KolProfileRow,
  type KolSettlementOrderRow,
  type KolSettlementRow,
} from '../domain/dto';
import { toSqlDateTime } from '../utils/datetime';
import { sendOk } from '../utils/response';

/** 东八区固定偏移（Asia/Shanghai 无夏令时，全系统只用这一个时区） */
const EAST8_MS = 8 * 60 * 60 * 1000;

/** 下拉一次最多带出的条数 */
const OPTIONS_LIMIT = 200;

/**
 * 「该商单没有进入任何未作废的结算批次」。
 *
 * 这是整条业务最要紧的一条 SQL：进过批次的单不能再改金额、不能取消、不能重复加入，
 * 否则批次里那份净额快照就成了无源之水。作废批次（status='VOID'）后这些单会自动
 * 重新变成可结算——不需要额外的清理动作，因为「是否已结算」是算出来的，不是存下来的。
 */
const NOT_SETTLED_SQL = `NOT EXISTS (
  SELECT 1 FROM kol_settlement_orders so
  JOIN kol_settlements s ON s.id = so.settlement_id
  WHERE so.order_id = o.id AND s.status <> 'VOID'
)`;

/** 商单 SELECT 片段（列表/详情共用，避免两处字段口径漂移） */
const ORDER_SELECT = `SELECT o.*, (NOT (${NOT_SETTLED_SQL})) AS settled`;

/** 当前本地自然月的 UTC 半开区间 `[start, end)` */
function localMonthRange(now: Date = new Date()): { start: string; end: string } {
  const local = new Date(now.getTime() + EAST8_MS);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  return {
    start: toSqlDateTime(new Date(Date.UTC(y, m, 1) - EAST8_MS)),
    end: toSqlDateTime(new Date(Date.UTC(y, m + 1, 1) - EAST8_MS)),
  };
}

/** 当前东八区年份 */
function localYear(now: Date = new Date()): number {
  return new Date(now.getTime() + EAST8_MS).getUTCFullYear();
}

/** 是否具备敏感字段读取权限（银行卡 / 税务备注） */
function canReadSensitive(): boolean {
  return getIdentity()?.capabilities.has('admin:kol:sensitive') ?? false;
}

/** LIKE 关键字转义：`%` `_` `\` 不转义的话用户搜一个 `%` 就会命中全部 */
function likeOf(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** JSON 列兜底：mysql2 正常给对象，异常给字符串；两种都接住，坏值退化成空数组 */
function asJsonArray(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
    } catch { return []; }
  }
  return [];
}

/** 建单/改单时重算三个金额，保证它们永远互相自洽（净额由 splitCommission 用减法得出） */
function amountColumnsOf(grossCent: number, commissionBps: number): {
  gross: number;
  bps: number;
  commission: number;
  net: number;
} {
  const split: KolSplit = splitCommission(grossCent, commissionBps);
  return {
    gross: split.grossCent,
    bps: Math.round(commissionBps),
    commission: split.commissionCent,
    net: split.netCent,
  };
}

/** 下一个商单号：`KOL-YYYY-0001`。唯一性最终由 uk_kol_order_no 兜底 */
async function nextOrderNo(): Promise<string> {
  const year = localYear();
  const prefix = `KOL-${year}-`;
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT order_no FROM kol_orders WHERE order_no LIKE ? ORDER BY order_no DESC LIMIT 1`,
    [`${prefix}%`],
  );
  // 单号左侧补零到 4 位，所以字符串倒序等于序号倒序
  const last = rows[0] ? Number(String(rows[0].order_no).slice(prefix.length)) : 0;
  return kolOrderNo(year, (Number.isFinite(last) ? last : 0) + 1);
}

/** 下一个结算单号：`JS-YYYY-MM-K001`（在事务内取，避免与并发批次撞号） */
async function nextSettleNo(conn: PoolConnection): Promise<string> {
  const now = new Date();
  const local = new Date(now.getTime() + EAST8_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth() + 1;
  const prefix = `JS-${year}-${String(month).padStart(2, '0')}-K`;
  const [rows] = await conn.execute<RowDataPacket[]>(
    `SELECT settle_no FROM kol_settlements WHERE settle_no LIKE ? ORDER BY settle_no DESC LIMIT 1`,
    [`${prefix}%`],
  );
  const last = rows[0] ? Number(String(rows[0].settle_no).slice(prefix.length)) : 0;
  return kolSettleNo(year, month, (Number.isFinite(last) ? last : 0) + 1);
}

export function mountKol(app: Express): void {
  const admin = Router();
  admin.use(authenticate);

  const read = requireCapabilities('admin:kol:read');
  const write = requireCapabilities('admin:kol:write');
  const settle = requireCapabilities('admin:kol:settle');

  /* ==================================================================
   * 商务概览
   * ================================================================== */
  admin.get('/overview', read, asyncHandler(async (_req, res) => {
    const month = localMonthRange();

    const [monthRows] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt,
              COALESCE(SUM(gross_amount_cent), 0) AS gross,
              COALESCE(SUM(commission_amount_cent), 0) AS commission,
              COALESCE(SUM(net_amount_cent), 0) AS net
         FROM kol_orders
        WHERE created_at >= ? AND created_at < ? AND status <> 'CANCELLED'`,
      [month.start, month.end],
    );

    const [statusRows] = await pool.execute<RowDataPacket[]>(
      `SELECT status, COUNT(*) AS cnt FROM kol_orders GROUP BY status`,
    );
    const statusCount = (s: string): number =>
      Number(statusRows.find((r) => String(r.status) === s)?.cnt ?? 0);

    // 已完成但还没进批次：运营真正要去处理的「该付给达人」的钱
    const [pendingSettle] = await pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(SUM(o.net_amount_cent), 0) AS net
         FROM kol_orders o
        WHERE o.status = 'COMPLETED' AND ${NOT_SETTLED_SQL}`,
    );

    // 已确认批次但还没打款：批过了、钱还没转出去
    const [pendingPay] = await pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(SUM(net_amount_cent), 0) AS net
         FROM kol_settlements WHERE status = 'CONFIRMED'`,
    );

    const [kolCount] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM kol_profiles WHERE deleted_at IS NULL AND status = 'ACTIVE'`,
    );
    const [brandCount] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM kol_brands WHERE deleted_at IS NULL`,
    );

    const m = monthRows[0] ?? {};
    sendOk(res, {
      monthOrderCount: Number(m.cnt ?? 0),
      monthGrossCent: Number(m.gross ?? 0),
      monthCommissionCent: Number(m.commission ?? 0),
      monthNetCent: Number(m.net ?? 0),
      inProgressCount: statusCount('IN_PROGRESS'),
      deliveredCount: statusCount('DELIVERED'),
      pendingSettleCent: Number(pendingSettle[0]?.net ?? 0),
      pendingPayCent: Number(pendingPay[0]?.net ?? 0),
      activeKolCount: Number(kolCount[0]?.cnt ?? 0),
      activeBrandCount: Number(brandCount[0]?.cnt ?? 0),
    });
  }));

  /* ==================================================================
   * 品牌
   * ================================================================== */
  admin.get('/brands', read, validateQuery(kolBrandListQuerySchema), asyncHandler(async (req, res) => {
    const q = req.query as { page?: number; pageSize?: number; keyword?: string };
    const { page, pageSize, offset } = pageArgsOf(q);
    const conds: string[] = ['b.deleted_at IS NULL'];
    const params: Array<string | number> = [];
    if (q.keyword) {
      conds.push('(b.name LIKE ? OR b.industry LIKE ?)');
      params.push(likeOf(q.keyword), likeOf(q.keyword));
    }
    const where = `WHERE ${conds.join(' AND ')}`;

    const [rows] = await pool.execute<KolBrandRow[]>(
      `SELECT b.*,
              (SELECT COUNT(*) FROM kol_orders o
                WHERE o.brand_id = b.id AND o.status <> 'CANCELLED') AS order_count,
              (SELECT COALESCE(SUM(o.gross_amount_cent), 0) FROM kol_orders o
                WHERE o.brand_id = b.id AND o.status <> 'CANCELLED') AS gross_cent
         FROM kol_brands b ${where}
        ORDER BY b.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    );
    const [counts] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM kol_brands b ${where}`,
      params,
    );
    sendOk(res, paginatedOf(rows.map(kolBrandDtoOf), Number(counts[0]?.total ?? 0), page, pageSize));
  }));

  /** 下拉用：一次带出全部在用品牌（商单表单按名字找，分页反而难用） */
  admin.get('/brands/options', read, asyncHandler(async (_req, res) => {
    const [rows] = await pool.execute<KolBrandRow[]>(
      `SELECT b.* FROM kol_brands b WHERE b.deleted_at IS NULL
        ORDER BY b.name ASC, b.id ASC LIMIT ?`,
      [OPTIONS_LIMIT],
    );
    sendOk(res, rows.map(kolBrandDtoOf));
  }));

  admin.get('/brands/:id', read, asyncHandler(async (req, res) => {
    const [rows] = await pool.execute<KolBrandRow[]>(
      `SELECT b.*,
              (SELECT COUNT(*) FROM kol_orders o
                WHERE o.brand_id = b.id AND o.status <> 'CANCELLED') AS order_count,
              (SELECT COALESCE(SUM(o.gross_amount_cent), 0) FROM kol_orders o
                WHERE o.brand_id = b.id AND o.status <> 'CANCELLED') AS gross_cent
         FROM kol_brands b WHERE b.id = ? AND b.deleted_at IS NULL LIMIT 1`,
      [req.params.id],
    );
    if (!rows[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    sendOk(res, kolBrandDtoOf(rows[0]));
  }));

  admin.post('/brands', write, validateBody(kolBrandSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolBrandPayload;
    const now = toSqlDateTime();
    let id = '';
    try {
      const [result] = await pool.execute<ResultSetHeader>(
        `INSERT INTO kol_brands (name, industry, contacts, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [b.name, b.industry ?? null, JSON.stringify(b.contacts ?? []), b.note ?? null, now, now],
      );
      id = String(result.insertId);
    } catch (error: unknown) {
      // uk_kol_brand_name：同名品牌建两条会把同一家的钱拆到两处统计，永远对不上
      if (String(error).includes('uk_kol_brand_name')) {
        throw new AppError(BIZ_CODES.INVALID_PARAM, '该品牌已存在，请直接编辑已有品牌');
      }
      throw error;
    }
    await auditOf(res)?.({ action: 'KOL_BRAND_UPSERT', targetType: 'kol_brand', targetId: id, after: { name: b.name } });
    sendOk(res, { id }, 201);
  }));

  admin.patch('/brands/:id', write, validateBody(kolBrandSchema.partial()), asyncHandler(async (req, res) => {
    const b = req.body as Partial<KolBrandPayload>;
    const [existing] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM kol_brands WHERE id = ? AND deleted_at IS NULL LIMIT 1', [req.params.id],
    );
    if (!existing[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    try {
      await pool.execute(
        `UPDATE kol_brands SET
           name = COALESCE(?, name),
           industry = COALESCE(?, industry),
           contacts = COALESCE(?, contacts),
           note = COALESCE(?, note),
           updated_at = ?
         WHERE id = ?`,
        [b.name ?? null, b.industry ?? null,
          b.contacts ? JSON.stringify(b.contacts) : null,
          b.note ?? null, toSqlDateTime(), req.params.id],
      );
    } catch (error: unknown) {
      if (String(error).includes('uk_kol_brand_name')) {
        throw new AppError(BIZ_CODES.INVALID_PARAM, '该品牌已存在，请直接编辑已有品牌');
      }
      throw error;
    }
    await auditOf(res)?.({ action: 'KOL_BRAND_UPSERT', targetType: 'kol_brand', targetId: req.params.id, after: { name: b.name } });
    sendOk(res, { id: req.params.id });
  }));

  /** 软删：历史商单保留 brand_name_snapshot，列表照常显示品牌名 */
  admin.delete('/brands/:id', write, asyncHandler(async (req, res) => {
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE kol_brands SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL',
      [toSqlDateTime(), req.params.id],
    );
    if (result.affectedRows !== 1) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    await auditOf(res)?.({ action: 'KOL_BRAND_DELETE', targetType: 'kol_brand', targetId: req.params.id });
    sendOk(res, { id: req.params.id });
  }));

  /* ==================================================================
   * 达人档案
   * ================================================================== */
  admin.get('/profiles', read, validateQuery(kolProfileListQuerySchema), asyncHandler(async (req, res) => {
    const q = req.query as { page?: number; pageSize?: number; keyword?: string; status?: string };
    const { page, pageSize, offset } = pageArgsOf(q);
    const conds: string[] = ['p.deleted_at IS NULL'];
    const params: Array<string | number> = [];
    if (q.status) {
      conds.push('p.status = ?');
      params.push(q.status);
    }
    if (q.keyword) {
      conds.push('(p.nickname LIKE ? OR p.real_name LIKE ? OR p.phone LIKE ?)');
      params.push(likeOf(q.keyword), likeOf(q.keyword), likeOf(q.keyword));
    }
    const where = `WHERE ${conds.join(' AND ')}`;
    const sensitive = canReadSensitive();

    const [rows] = await pool.execute<KolProfileRow[]>(
      `SELECT p.*,
              (SELECT COUNT(*) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status <> 'CANCELLED') AS order_count,
              (SELECT COALESCE(SUM(o.net_amount_cent), 0) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status = 'COMPLETED') AS net_total_cent
         FROM kol_profiles p ${where}
        ORDER BY p.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    );
    const [counts] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM kol_profiles p ${where}`,
      params,
    );
    sendOk(res, paginatedOf(
      rows.map((r) => kolProfileDtoOf(r, sensitive)),
      Number(counts[0]?.total ?? 0), page, pageSize,
    ));
  }));

  /**
   * 从模特库引入达人档案时的候选。
   *
   * 只读模特库已采到的字段（名字 / 社交账号 / 照片），**不查 users 表**——
   * 达人不一定是本站会员，把会员联系方式搬进商务侧是越权。
   * `importedKolId` 非空表示这个模特已经建过档案，前端据此置灰防重复。
   */
  admin.get('/profiles/model-options', read, asyncHandler(async (_req, res) => {
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT m.id, m.stage_name, m.photo_urls, m.social_accounts,
              p.id AS imported_kol_id
         FROM model_profiles m
         LEFT JOIN kol_profiles p ON p.model_id = m.id AND p.deleted_at IS NULL
        WHERE m.deleted_at IS NULL
        ORDER BY m.id DESC LIMIT ?`,
      [OPTIONS_LIMIT],
    );
    sendOk(res, rows.map((r) => {
      const photos = asJsonArray(r.photo_urls).map((v) => String(v)).filter(Boolean);
      return {
        modelId: String(r.id),
        nickname: String(r.stage_name ?? ''),
        realName: null,
        avatarUrl: photos[0] ?? null,
        socials: asJsonArray(r.social_accounts).map((s) => ({
          // 模特库的字段名是 handle，KOL 侧统一叫 account，带入时改名
          platform: String(s.platform ?? ''),
          account: String(s.handle ?? ''),
          url: s.url == null ? null : String(s.url),
        })).filter((s) => s.platform && s.account),
        importedKolId: r.imported_kol_id == null ? null : String(r.imported_kol_id),
      };
    }));
  }));

  admin.get('/profiles/:id', read, asyncHandler(async (req, res) => {
    const [rows] = await pool.execute<KolProfileRow[]>(
      `SELECT p.*,
              (SELECT COUNT(*) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status <> 'CANCELLED') AS order_count,
              (SELECT COALESCE(SUM(o.net_amount_cent), 0) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status = 'COMPLETED') AS net_total_cent
         FROM kol_profiles p WHERE p.id = ? AND p.deleted_at IS NULL LIMIT 1`,
      [req.params.id],
    );
    if (!rows[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    sendOk(res, kolProfileDtoOf(rows[0], canReadSensitive()));
  }));

  admin.post('/profiles', write, validateBody(kolProfileSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolProfilePayload;
    const now = toSqlDateTime();
    if (b.modelId) {
      // 一个模特只能带入一次，否则同一个人出现两遍，商单会挂到不同 id 上
      const [dupe] = await pool.execute<RowDataPacket[]>(
        'SELECT id FROM kol_profiles WHERE model_id = ? AND deleted_at IS NULL LIMIT 1', [b.modelId],
      );
      if (dupe[0]) throw new AppError(BIZ_CODES.INVALID_PARAM, '该模特已建过达人档案，请直接编辑已有档案');
    }
    const [result] = await pool.execute<ResultSetHeader>(
      `INSERT INTO kol_profiles
         (model_id, nickname, real_name, phone, avatar_url, socials, default_commission_bps,
          settle_mode, bank_info, tax_note, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [b.modelId ?? null, b.nickname, b.realName ?? null, b.phone ?? null, b.avatarUrl ?? null,
        JSON.stringify(b.socials ?? []), b.defaultCommissionBps ?? null,
        b.settleMode ?? 'PERSONAL', b.bankInfo ?? null, b.taxNote ?? null,
        b.status ?? 'ACTIVE', b.note ?? null, now, now],
    );
    const id = String(result.insertId);
    await auditOf(res)?.({ action: 'KOL_PROFILE_UPSERT', targetType: 'kol_profile', targetId: id, after: { nickname: b.nickname } });
    sendOk(res, { id }, 201);
  }));

  admin.patch('/profiles/:id', write, validateBody(kolProfileSchema.partial()), asyncHandler(async (req, res) => {
    const b = req.body as Partial<KolProfilePayload>;
    const [existing] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM kol_profiles WHERE id = ? AND deleted_at IS NULL LIMIT 1', [req.params.id],
    );
    if (!existing[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    if (b.modelId) {
      const [dupe] = await pool.execute<RowDataPacket[]>(
        'SELECT id FROM kol_profiles WHERE model_id = ? AND id <> ? AND deleted_at IS NULL LIMIT 1',
        [b.modelId, req.params.id],
      );
      if (dupe[0]) throw new AppError(BIZ_CODES.INVALID_PARAM, '该模特已建过达人档案');
    }
    await pool.execute(
      `UPDATE kol_profiles SET
         model_id = COALESCE(?, model_id),
         nickname = COALESCE(?, nickname),
         real_name = COALESCE(?, real_name),
         phone = COALESCE(?, phone),
         avatar_url = COALESCE(?, avatar_url),
         socials = COALESCE(?, socials),
         default_commission_bps = COALESCE(?, default_commission_bps),
         settle_mode = COALESCE(?, settle_mode),
         bank_info = COALESCE(?, bank_info),
         tax_note = COALESCE(?, tax_note),
         status = COALESCE(?, status),
         note = COALESCE(?, note),
         updated_at = ?
       WHERE id = ?`,
      [b.modelId ?? null, b.nickname ?? null, b.realName ?? null, b.phone ?? null,
        b.avatarUrl ?? null, b.socials ? JSON.stringify(b.socials) : null,
        b.defaultCommissionBps ?? null, b.settleMode ?? null,
        b.bankInfo ?? null, b.taxNote ?? null,
        b.status ?? null, b.note ?? null, toSqlDateTime(), req.params.id],
    );
    await auditOf(res)?.({ action: 'KOL_PROFILE_UPSERT', targetType: 'kol_profile', targetId: req.params.id });
    sendOk(res, { id: req.params.id });
  }));

  /** 软删：残留的进行中商单会挡住删除，避免档案没了而单还挂着 */
  admin.delete('/profiles/:id', write, asyncHandler(async (req, res) => {
    const [pending] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM kol_orders o
        WHERE o.kol_id = ? AND o.status IN ('IN_PROGRESS', 'DELIVERED')`,
      [req.params.id],
    );
    if (Number(pending[0]?.cnt ?? 0) > 0) {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '该达人还有未完成的商单，请先完成或取消商单再删除档案');
    }
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE kol_profiles SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL',
      [toSqlDateTime(), req.params.id],
    );
    if (result.affectedRows !== 1) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    await auditOf(res)?.({ action: 'KOL_PROFILE_DELETE', targetType: 'kol_profile', targetId: req.params.id });
    sendOk(res, { id: req.params.id });
  }));

  /* ==================================================================
   * 商单
   * ================================================================== */
  admin.get('/orders', read, validateQuery(kolOrderListQuerySchema), asyncHandler(async (req, res) => {
    const q = req.query as unknown as KolOrderListQueryInput;
    const { page, pageSize, offset } = pageArgsOf(q);
    const conds: string[] = ['1 = 1'];
    const params: Array<string | number> = [];

    if (q.status) { conds.push('o.status = ?'); params.push(q.status); }
    if (q.type) { conds.push('o.type = ?'); params.push(q.type); }
    if (q.kolId) { conds.push('o.kol_id = ?'); params.push(q.kolId); }
    if (q.brandId) { conds.push('o.brand_id = ?'); params.push(q.brandId); }
    if (q.unsettledOnly) {
      conds.push(`o.status = 'COMPLETED'`);
      conds.push(NOT_SETTLED_SQL);
    }
    if (q.keyword) {
      conds.push(`(o.order_no LIKE ? OR o.title LIKE ?
        OR o.kol_nickname_snapshot LIKE ? OR o.brand_name_snapshot LIKE ?)`);
      const like = likeOf(q.keyword);
      params.push(like, like, like, like);
    }
    // 接单日是 DATE 列，本身就是「本地自然日」口径，不需要再做时区换算
    if (q.dateFrom) { conds.push('o.accept_date >= ?'); params.push(q.dateFrom); }
    if (q.dateTo) { conds.push('o.accept_date <= ?'); params.push(q.dateTo); }

    const where = `WHERE ${conds.join(' AND ')}`;
    const [rows] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o ${where} ORDER BY o.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    );
    const [counts] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM kol_orders o ${where}`,
      params,
    );
    sendOk(res, paginatedOf(rows.map(kolOrderDtoOf), Number(counts[0]?.total ?? 0), page, pageSize));
  }));

  admin.get('/orders/:id', read, asyncHandler(async (req, res) => {
    const [rows] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o WHERE o.id = ? LIMIT 1`, [req.params.id],
    );
    if (!rows[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    sendOk(res, kolOrderDtoOf(rows[0]));
  }));

  admin.post('/orders', write, validateBody(kolOrderCreateSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolOrderCreatePayload;
    const [kol] = await pool.execute<KolProfileRow[]>(
      'SELECT * FROM kol_profiles WHERE id = ? AND deleted_at IS NULL LIMIT 1', [b.kolId],
    );
    if (!kol[0]) throw new AppError(BIZ_CODES.INVALID_PARAM, '达人档案不存在');
    if (kol[0].status !== 'ACTIVE') throw new AppError(BIZ_CODES.INVALID_PARAM, '该达人档案已暂停，无法新建商单');
    const [brand] = await pool.execute<RowDataPacket[]>(
      'SELECT id, name FROM kol_brands WHERE id = ? AND deleted_at IS NULL LIMIT 1', [b.brandId],
    );
    if (!brand[0]) throw new AppError(BIZ_CODES.INVALID_PARAM, '品牌不存在');

    // 比例优先级：本次显式传入 > 档案默认值 > 报错。
    // 0 是合法值（不抽成），所以这里只能判 null，不能写成 `||`
    const bps = b.commissionBps
      ?? (kol[0].default_commission_bps == null ? null : Number(kol[0].default_commission_bps));
    if (bps == null) {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '该达人档案未设置默认分成比例，请在本单中填写');
    }
    const amount = amountColumnsOf(b.grossCent, bps);

    const now = toSqlDateTime();
    const orderNo = await nextOrderNo();
    let id = '';
    try {
      const [result] = await pool.execute<ResultSetHeader>(
        `INSERT INTO kol_orders
           (order_no, kol_id, brand_id, kol_nickname_snapshot, brand_name_snapshot,
            title, type, status, platforms, deliverable,
            gross_amount_cent, commission_bps, commission_amount_cent, net_amount_cent,
            accept_date, submit_date, product_name, product_value_cent, note,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [orderNo, b.kolId, b.brandId, kol[0].nickname, String(brand[0].name),
          b.title, b.type ?? 'PAID', JSON.stringify(b.platforms ?? []), b.deliverable ?? null,
          amount.gross, amount.bps, amount.commission, amount.net,
          b.acceptDate ?? null, b.submitDate ?? null,
          b.productName ?? null, b.productValueCent ?? null, b.note ?? null,
          now, now],
      );
      id = String(result.insertId);
    } catch (error: unknown) {
      if (String(error).includes('uk_kol_order_no')) {
        throw new AppError(BIZ_CODES.INVALID_PARAM, '单号刚好被占用，请再提交一次');
      }
      throw error;
    }
    await auditOf(res)?.({ action: 'KOL_ORDER_UPSERT', targetType: 'kol_order', targetId: id, after: { orderNo, grossCent: amount.gross, commissionBps: amount.bps } });
    sendOk(res, { id, orderNo }, 201);
  }));

  admin.patch('/orders/:id', write, validateBody(kolOrderUpdateSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolOrderUpdatePayload;
    const [rows] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o WHERE o.id = ? LIMIT 1`, [req.params.id],
    );
    const current = rows[0];
    if (!current) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    if (current.status === 'CANCELLED') throw new AppError(BIZ_CODES.INVALID_PARAM, '已取消的商单不能修改');
    if (Number(current.settled ?? 0) === 1) {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '该商单已进入结算批次，如需调整请先作废批次');
    }

    // 金额三列必须一起重算：只改 gross 不改 commission 会让 commission + net ≠ gross
    const amount = amountColumnsOf(
      b.grossCent ?? Number(current.gross_amount_cent),
      b.commissionBps ?? Number(current.commission_bps),
    );

    await pool.execute(
      `UPDATE kol_orders SET
         title = COALESCE(?, title),
         type = COALESCE(?, type),
         platforms = COALESCE(?, platforms),
         deliverable = COALESCE(?, deliverable),
         gross_amount_cent = ?,
         commission_bps = ?,
         commission_amount_cent = ?,
         net_amount_cent = ?,
         accept_date = COALESCE(?, accept_date),
         submit_date = COALESCE(?, submit_date),
         product_name = COALESCE(?, product_name),
         product_value_cent = COALESCE(?, product_value_cent),
         note = COALESCE(?, note),
         updated_at = ?
       WHERE id = ?`,
      [b.title ?? null, b.type ?? null,
        b.platforms ? JSON.stringify(b.platforms) : null,
        b.deliverable ?? null,
        amount.gross, amount.bps, amount.commission, amount.net,
        b.acceptDate ?? null, b.submitDate ?? null,
        b.productName ?? null, b.productValueCent ?? null, b.note ?? null,
        toSqlDateTime(), req.params.id],
    );
    await auditOf(res)?.({ action: 'KOL_ORDER_UPSERT', targetType: 'kol_order', targetId: req.params.id, after: { grossCent: amount.gross, commissionBps: amount.bps } });
    sendOk(res, { id: req.params.id });
  }));

  /**
   * 状态流转。**只接受动作不接受目标状态**：目标状态由服务端按迁移表算，
   * 前端传什么目标状态都不作数（与摄影会侧的 assertTransition 口径一致）。
   */
  admin.post('/orders/:id/action', write, validateBody(kolOrderActionSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolOrderActionPayload;
    const [rows] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o WHERE o.id = ? LIMIT 1`, [req.params.id],
    );
    const current = rows[0];
    if (!current) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);

    const next: KolOrderStatus = b.action === 'DELIVER'
      ? 'DELIVERED'
      : b.action === 'COMPLETE' ? 'COMPLETED' : 'CANCELLED';
    const from = current.status as KolOrderStatus;
    if (!canTransition(KOL_ORDER_TRANSITIONS, from, next)) {
      throw new AppError(BIZ_CODES.ILLEGAL_TRANSITION, '当前商单状态不支持该操作');
    }
    if (next === 'CANCELLED' && Number(current.settled ?? 0) === 1) {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '该商单已进入结算批次，如需取消请先作废批次');
    }

    // 交付时顺手补交付日：运营点「已交付」通常就是当天，留空还要再填一次
    const submitDate = next === 'DELIVERED' && current.submit_date == null
      ? toSqlDateTime().slice(0, 10)
      : null;

    await pool.execute(
      `UPDATE kol_orders SET
         status = ?,
         submit_date = COALESCE(submit_date, ?),
         note = COALESCE(?, note),
         updated_at = ?
       WHERE id = ?`,
      [next, submitDate, b.reason ?? null, toSqlDateTime(), req.params.id],
    );
    await auditOf(res)?.({
      action: 'KOL_ORDER_STATUS_CHANGE',
      targetType: 'kol_order',
      targetId: req.params.id,
      before: { status: from },
      after: { status: next, action: b.action, ...(b.reason ? { reason: b.reason } : {}) },
    });
    sendOk(res, { id: req.params.id, status: next });
  }));

  /* ==================================================================
   * 结算批次
   * ================================================================== */
  admin.get('/settlements', read, validateQuery(kolSettlementListQuerySchema), asyncHandler(async (req, res) => {
    const q = req.query as { page?: number; pageSize?: number; keyword?: string; status?: string; kolId?: string };
    const { page, pageSize, offset } = pageArgsOf(q);
    const conds: string[] = ['1 = 1'];
    const params: Array<string | number> = [];
    if (q.status) { conds.push('s.status = ?'); params.push(q.status); }
    if (q.kolId) { conds.push('s.kol_id = ?'); params.push(q.kolId); }
    if (q.keyword) {
      conds.push('(s.settle_no LIKE ? OR s.kol_nickname_snapshot LIKE ?)');
      params.push(likeOf(q.keyword), likeOf(q.keyword));
    }
    const where = `WHERE ${conds.join(' AND ')}`;
    const [rows] = await pool.execute<KolSettlementRow[]>(
      `SELECT s.*, u.nickname AS paid_by_name
         FROM kol_settlements s
         LEFT JOIN users u ON u.id = s.paid_by
         ${where}
        ORDER BY s.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    );
    const [counts] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM kol_settlements s ${where}`,
      params,
    );
    sendOk(res, paginatedOf(rows.map(kolSettlementDtoOf), Number(counts[0]?.total ?? 0), page, pageSize));
  }));

  admin.get('/settlements/:id', read, asyncHandler(async (req, res) => {
    const [rows] = await pool.execute<KolSettlementRow[]>(
      `SELECT s.*, u.nickname AS paid_by_name
         FROM kol_settlements s LEFT JOIN users u ON u.id = s.paid_by
        WHERE s.id = ? LIMIT 1`,
      [req.params.id],
    );
    const head = rows[0];
    if (!head) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    const [detail] = await pool.execute<KolSettlementOrderRow[]>(
      `SELECT o.id AS order_id, o.order_no, o.title, o.brand_name_snapshot,
              o.accept_date, o.submit_date,
              o.gross_amount_cent, o.commission_bps, o.commission_amount_cent,
              so.net_amount_cent AS net_amount_cent
         FROM kol_settlement_orders so
         JOIN kol_orders o ON o.id = so.order_id
        WHERE so.settlement_id = ?
        ORDER BY o.accept_date ASC, o.id ASC`,
      [req.params.id],
    );
    sendOk(res, {
      ...kolSettlementDtoOf(head),
      orders: detail.map(kolSettlementOrderDtoOf),
    });
  }));

  /**
   * 生成结算批次。
   *
   * 两种来源：显式传 `orderIds`（运营在列表里勾选），或按「达人 + 期间」自动捞。
   * 两条路都要在事务里重新校验归属、状态与「没进过别的批次」——
   * 前端传来的 id 不可信，并发时别人可能刚把某单结进了另一个批次。
   */
  admin.post('/settlements', settle, validateBody(kolSettlementCreateSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolSettlementCreatePayload;
    if (b.periodStart > b.periodEnd) {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '结算期间的开始日不能晚于结束日');
    }
    const [kol] = await pool.execute<KolProfileRow[]>(
      'SELECT * FROM kol_profiles WHERE id = ? AND deleted_at IS NULL LIMIT 1', [b.kolId],
    );
    if (!kol[0]) throw new AppError(BIZ_CODES.INVALID_PARAM, '达人档案不存在');

    const created = await withTransaction(async (conn) => {
      const conds = ['o.kol_id = ?', `o.status = 'COMPLETED'`, NOT_SETTLED_SQL];
      const params: Array<string | number> = [b.kolId];
      if (b.orderIds?.length) {
        conds.push(`o.id IN (${b.orderIds.map(() => '?').join(', ')})`);
        params.push(...b.orderIds);
      } else {
        conds.push('o.accept_date >= ? AND o.accept_date <= ?');
        params.push(b.periodStart, b.periodEnd);
      }
      // FOR UPDATE 锁住这批商单：两个运营同时点「生成」时，后者会等前者提交后
      // 看到它们已进批次（NOT_SETTLED_SQL 不再命中），从而安全地拿不到单
      const [rows] = await conn.execute<KolOrderRow[]>(
        `SELECT o.id, o.net_amount_cent, o.gross_amount_cent, o.commission_amount_cent
           FROM kol_orders o WHERE ${conds.join(' AND ')} ORDER BY o.id ASC FOR UPDATE`,
        params,
      );
      if (!rows.length) {
        throw new AppError(BIZ_CODES.INVALID_PARAM, '没有可结算的商单：只结算「已完成」且未进过批次的单');
      }
      // 逐单求和，绝不对总额重算一次比例——不同单的比例可能不同
      const totals = sumSplits(rows.map((r) => ({
        grossCent: Number(r.gross_amount_cent ?? 0),
        commissionCent: Number(r.commission_amount_cent ?? 0),
        netCent: Number(r.net_amount_cent ?? 0),
      })));

      const now = toSqlDateTime();
      const settleNo = await nextSettleNo(conn);
      const [head] = await conn.execute<ResultSetHeader>(
        `INSERT INTO kol_settlements
           (settle_no, kol_id, kol_nickname_snapshot, period_start, period_end,
            gross_amount_cent, commission_amount_cent, net_amount_cent, order_count,
            status, remark, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)`,
        [settleNo, b.kolId, kol[0].nickname, b.periodStart, b.periodEnd,
          totals.grossCent, totals.commissionCent, totals.netCent, rows.length,
          b.remark ?? null, now, now],
      );
      const settlementId = String(head.insertId);
      const detailParams: Array<string | number> = [];
      for (const r of rows) {
        detailParams.push(settlementId, String(r.id), Number(r.net_amount_cent ?? 0), now);
      }
      await conn.execute(
        `INSERT INTO kol_settlement_orders (settlement_id, order_id, net_amount_cent, created_at)
         VALUES ${rows.map(() => '(?, ?, ?, ?)').join(', ')}`,
        detailParams,
      );
      return { id: settlementId, settleNo, orderCount: rows.length, ...totals };
    });

    await auditOf(res)?.({
      action: 'KOL_SETTLEMENT_CREATE',
      targetType: 'kol_settlement',
      targetId: created.id,
      after: { settleNo: created.settleNo, orderCount: created.orderCount, netCent: created.netCent },
    });
    sendOk(res, created, 201);
  }));

  /**
   * 推进结算批次。作废（VOID）后，批次里的商单自动回到「可结算」——
   * 因为「是否已结算」是由 SQL 算出来的，不是存在商单上的一个标志位。
   */
  admin.post('/settlements/:id/action', settle, validateBody(kolSettlementActionSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolSettlementActionPayload;
    const [rows] = await pool.execute<KolSettlementRow[]>(
      'SELECT * FROM kol_settlements WHERE id = ? LIMIT 1', [req.params.id],
    );
    const current = rows[0];
    if (!current) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    const from = current.status as KolSettlementActionPayload['status'];
    if (!canTransition(KOL_SETTLEMENT_TRANSITIONS, from, b.status)) {
      throw new AppError(BIZ_CODES.ILLEGAL_TRANSITION, '当前结算批次状态不支持该操作');
    }

    if (b.status === 'PAID') {
      const userId = getIdentity()?.userId ?? null;
      await pool.execute(
        `UPDATE kol_settlements SET
           status = 'PAID', paid_at = ?, paid_by = ?,
           paid_method = COALESCE(?, paid_method),
           paid_ref = COALESCE(?, paid_ref),
           remark = COALESCE(?, remark),
           updated_at = ?
         WHERE id = ?`,
        [toSqlDateTime(), userId, b.paidMethod ?? null, b.paidRef ?? null,
          b.reason ?? null, toSqlDateTime(), req.params.id],
      );
    } else {
      await pool.execute(
        `UPDATE kol_settlements SET status = ?, remark = COALESCE(?, remark), updated_at = ? WHERE id = ?`,
        [b.status, b.reason ?? null, toSqlDateTime(), req.params.id],
      );
    }

    await auditOf(res)?.({
      action: 'KOL_SETTLEMENT_STATUS_CHANGE',
      targetType: 'kol_settlement',
      targetId: req.params.id,
      before: { status: from },
      after: { status: b.status, ...(b.reason ? { reason: b.reason } : {}) },
    });
    sendOk(res, { id: req.params.id, status: b.status });
  }));

  app.use(`${API_BASE_PATH}/admin/kol`, admin);
}
