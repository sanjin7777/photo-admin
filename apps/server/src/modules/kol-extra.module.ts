/**
 * KOL 商务扩展接口（迁移 037）：商单模板 / 沟通记录 / 付费推广 / 品牌回款 / 待办日程 / 资产库 / 数据统计。
 *
 * 独立成文件的理由：kol.module.ts 已经 1600 行（品牌/档案/商单/结算四组足以让人读到头大），
 * 这一批新功能与那四组没有共享逻辑，只是同挂 `/admin/kol` 前缀下。
 * Express 允许两个 router 挂同一前缀，前一个匹配不到会 `next()` 落到这一个。
 *
 * 三条口径（与 kol.module.ts 完全一致，不再重复解释）：
 * - 金额一律以「分」直出，不经过积分换算；
 * - 金额建单快照，历史单不随档案变更而变；
 * - 回款（品牌付公司）与结算（公司付达人）正交，两个方向都落库才能算清「真正落袋多少」。
 *
 * 能力点沿用四个：读 `admin:kol:read`、写 `admin:kol:write`、
 * 回款登记与结算同权限 `admin:kol:settle`（都涉及钱），敏感信息 `admin:kol:sensitive`。
 */
import type { Express } from 'express';
import { Router } from 'express';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import {
  API_BASE_PATH,
  AppError,
  BIZ_CODES,
  kolAssetListQuerySchema,
  kolAssetSchema,
  kolAssetUpdateSchema,
  kolCalendarQuerySchema,
  kolOrderCommentListQuerySchema,
  kolOrderCommentSchema,
  kolOrderTemplateListQuerySchema,
  kolOrderTemplateSchema,
  kolPaidPromotionSchema,
  kolReceiptListQuerySchema,
  kolReceiptSettleSchema,
  kolTodoListQuerySchema,
  kolTodoSchema,
  kolTodoUpdateSchema,
  kolAnalyticsQuerySchema,
  type KolAnalyticsDto,
  type KolAssetListQueryInput,
  type KolAssetPayload,
  type KolAssetUpdatePayload,
  type KolCalendarDto,
  type KolCalendarEventDto,
  type KolOrderCommentListQueryInput,
  type KolOrderCommentPayload,
  type KolOrderTemplateListQueryInput,
  type KolOrderTemplatePayload,
  type KolPaidPromotionPayload,
  type KolReceiptListQueryInput,
  type KolReceiptSettlePayload,
  type KolTodoListQueryInput,
  type KolTodoPayload,
  type KolTodoUpdatePayload,
} from '@photo/shared';
import { pool } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { requireCapabilities } from '../middleware/authorize';
import { getIdentity } from '../middleware/context';
import { asyncHandler } from '../middleware/error';
import { validateBody, validateQuery } from '../middleware/validate';
import { auditOf } from '../middleware/audit';
import {
  kolAssetDtoOf,
  kolOrderCommentDtoOf,
  kolOrderTemplateDtoOf,
  kolPaidPromotionDtoOf,
  kolReceiptDtoOf,
  kolTodoDtoOf,
  pageArgsOf,
  paginatedOf,
  type KolAssetRow,
  type KolOrderCommentRow,
  type KolOrderTemplateRow,
  type KolPaidPromotionRow,
  type KolReceiptRow,
  type KolTodoRow,
} from '../domain/dto';
import { toSqlDateTime } from '../utils/datetime';
import { sendOk } from '../utils/response';

const EAST8_MS = 8 * 60 * 60 * 1000;

/** LIKE 参数：把用户输入里的通配符转义掉，否则搜 `%` 会退化成「查全部」 */
function likeOf(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** 今天（东八区）的 `YYYY-MM-DD` */
function localToday(now: Date = new Date()): string {
  return new Date(now.getTime() + EAST8_MS).toISOString().slice(0, 10);
}

/** 东八区某年的 `[start, end)` 日期串 */
function localYearRange(year: number): { start: string; end: string } {
  return { start: `${year}-01-01`, end: `${year + 1}-01-01` };
}

/**
 * 统计归月用的日期表达式：优先接单日，没填（历史单）才退回创建日（东八区）。
 * 必须与 /overview 的 `本月` 口径一致，否则同一笔单在两个页面被算进不同月份，
 * 运营对着两个数字会以为账错了。
 */
const ORDER_MONTH_DATE = 'COALESCE(accept_date, DATE(created_at + INTERVAL 8 HOUR))';

/** 同上，但带 `o.` 前缀（推广费要 join kol_orders，两表都有 created_at，必须限定） */
const ORDER_MONTH_DATE_O = 'COALESCE(o.accept_date, DATE(o.created_at + INTERVAL 8 HOUR))';

/** 东八区某月的 `[start, end)` 日期串（用于日历与月度筛选） */
function localMonthDates(month: string): { start: string; end: string; firstDay: string } {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1, 1));
  const next = new Date(Date.UTC(y!, m!, 1));
  return {
    start: first.toISOString().slice(0, 10),
    end: next.toISOString().slice(0, 10),
    firstDay: `${month}-01`,
  };
}

/** 当前东八区年月 `YYYY-MM` */
function localMonthKey(now: Date = new Date()): string {
  return new Date(now.getTime() + EAST8_MS).toISOString().slice(0, 7);
}

export function mountKolExtra(app: Express): void {
  const admin = Router();
  admin.use(authenticate);

  const read = requireCapabilities('admin:kol:read');
  const write = requireCapabilities('admin:kol:write');
  /** 回款登记与结算同权限：两者都是「钱真的动了」 */
  const settle = requireCapabilities('admin:kol:settle');

  /* ===================== 商单模板 ===================== */

  admin.get(
    '/order-templates',
    read,
    validateQuery(kolOrderTemplateListQuerySchema),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as KolOrderTemplateListQueryInput;
      const { page, pageSize, offset } = pageArgsOf(query);
      const conds: string[] = [];
      const params: Array<string | number> = [];
      if (query.keyword) {
        conds.push('(name LIKE ? OR title LIKE ? OR note LIKE ?)');
        const kw = likeOf(query.keyword);
        params.push(kw, kw, kw);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const [countRows] = await pool.execute<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM kol_order_templates ${where}`,
        params,
      );
      const [rows] = await pool.execute<KolOrderTemplateRow[]>(
        `SELECT * FROM kol_order_templates ${where} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}`,
        params,
      );
      sendOk(
        res,
        paginatedOf(
          rows.map(kolOrderTemplateDtoOf),
          Number(countRows[0]?.total ?? 0),
          page,
          pageSize,
        ),
      );
    }),
  );

  admin.post(
    '/order-templates',
    write,
    validateBody(kolOrderTemplateSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolOrderTemplatePayload;
      let result: ResultSetHeader;
      try {
        [result] = await pool.execute<ResultSetHeader>(
          `INSERT INTO kol_order_templates
             (name, title, type, platforms, gross_amount_cent, commission_bps, deliverable,
              product_name, product_value_cent, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            p.name,
            p.title,
            p.type,
            JSON.stringify(p.platforms ?? []),
            p.grossCent,
            p.commissionBps ?? null,
            p.deliverable ?? null,
            p.productName ?? null,
            p.productValueCent ?? null,
            p.note ?? null,
          ],
        );
      } catch (error) {
        // 唯一键撞车要给出能读懂的话，不能让运营看到 500
        if (String(error).includes('uk_kol_tpl_name')) {
          throw new AppError(BIZ_CODES.INVALID_PARAM, '该模板名称已存在，请换一个名字');
        }
        throw error;
      }
      const id = String(result.insertId);
      await auditOf(res)?.({ action: 'KOL_TEMPLATE_UPSERT', targetType: 'kol_order_template', targetId: id, after: { name: p.name } });
      sendOk(res, { id }, 201);
    }),
  );

  admin.patch(
    '/order-templates/:id',
    write,
    validateBody(kolOrderTemplateSchema.partial()),
    asyncHandler(async (req, res) => {
      const p = req.body as Partial<KolOrderTemplatePayload>;
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      const push = (col: string, value: string | number | null) => {
        sets.push(`${col} = ?`);
        params.push(value);
      };
      if (p.name !== undefined) push('name', p.name);
      if (p.title !== undefined) push('title', p.title);
      if (p.type !== undefined) push('type', p.type);
      if (p.platforms !== undefined) push('platforms', JSON.stringify(p.platforms));
      if (p.grossCent !== undefined) push('gross_amount_cent', p.grossCent);
      if (p.commissionBps !== undefined) push('commission_bps', p.commissionBps);
      if (p.deliverable !== undefined) push('deliverable', p.deliverable ?? null);
      if (p.productName !== undefined) push('product_name', p.productName ?? null);
      if (p.productValueCent !== undefined) push('product_value_cent', p.productValueCent);
      if (p.note !== undefined) push('note', p.note ?? null);
      if (!sets.length) {
        sendOk(res, { id: req.params.id });
        return;
      }
      params.push(req.params.id);
      let result: ResultSetHeader;
      try {
        [result] = await pool.execute<ResultSetHeader>(
          `UPDATE kol_order_templates SET ${sets.join(', ')} WHERE id = ?`,
          params,
        );
      } catch (error) {
        if (String(error).includes('uk_kol_tpl_name')) {
          throw new AppError(BIZ_CODES.INVALID_PARAM, '该模板名称已存在，请换一个名字');
        }
        throw error;
      }
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '模板不存在');
      await auditOf(res)?.({ action: 'KOL_TEMPLATE_UPSERT', targetType: 'kol_order_template', targetId: req.params.id });
      sendOk(res, { id: req.params.id });
    }),
  );

  admin.delete(
    '/order-templates/:id',
    write,
    asyncHandler(async (req, res) => {
      const [result] = await pool.execute<ResultSetHeader>(
        'DELETE FROM kol_order_templates WHERE id = ?',
        [req.params.id],
      );
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '模板不存在');
      await auditOf(res)?.({ action: 'KOL_TEMPLATE_DELETE', targetType: 'kol_order_template', targetId: req.params.id });
      sendOk(res, { id: req.params.id });
    }),
  );

  /* ===================== 沟通记录 ===================== */

  admin.get(
    '/orders/:id/comments',
    read,
    validateQuery(kolOrderCommentListQuerySchema),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as KolOrderCommentListQueryInput;
      const { page, pageSize, offset } = pageArgsOf(query);
      const [countRows] = await pool.execute<RowDataPacket[]>(
        'SELECT COUNT(*) AS total FROM kol_order_comments WHERE order_id = ?',
        [req.params.id],
      );
      const [rows] = await pool.execute<KolOrderCommentRow[]>(
        `SELECT * FROM kol_order_comments WHERE order_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ${pageSize} OFFSET ${offset}`,
        [req.params.id],
      );
      sendOk(
        res,
        paginatedOf(rows.map(kolOrderCommentDtoOf), Number(countRows[0]?.total ?? 0), page, pageSize),
      );
    }),
  );

  admin.post(
    '/orders/:id/comments',
    write,
    validateBody(kolOrderCommentSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolOrderCommentPayload;
      await assertOrderMutable(req.params.id, '新增沟通记录');

      const identity = getIdentity();
      // 作者快照：账号被停用或改名后，历史记录仍要能显示当时是谁写的
      const [userRows] = await pool.execute<RowDataPacket[]>(
        'SELECT nickname, wechat_id FROM users WHERE id = ? LIMIT 1',
        [identity?.userId ?? '0'],
      );
      const authorName =
        (userRows[0]?.nickname as string | null) ?? (userRows[0]?.wechat_id as string | null) ?? null;

      const [result] = await pool.execute<ResultSetHeader>(
        'INSERT INTO kol_order_comments (order_id, content, author_id, author_name) VALUES (?, ?, ?, ?)',
        [req.params.id, p.content, identity?.userId ?? null, authorName],
      );
      const [rows] = await pool.execute<KolOrderCommentRow[]>(
        'SELECT * FROM kol_order_comments WHERE id = ? LIMIT 1',
        [result.insertId],
      );
      await auditOf(res)?.({ action: 'KOL_ORDER_COMMENT_ADD', targetType: 'kol_order', targetId: req.params.id });
      sendOk(res, kolOrderCommentDtoOf(rows[0]!), 201);
    }),
  );

  admin.delete(
    '/orders/:id/comments/:commentId',
    write,
    asyncHandler(async (req, res) => {
      await assertOrderMutable(req.params.id, '删除沟通记录');
      const [result] = await pool.execute<ResultSetHeader>(
        'DELETE FROM kol_order_comments WHERE id = ? AND order_id = ?',
        [req.params.commentId, req.params.id],
      );
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '沟通记录不存在');
      await auditOf(res)?.({ action: 'KOL_ORDER_COMMENT_DELETE', targetType: 'kol_order', targetId: req.params.id });
      sendOk(res, { id: req.params.commentId });
    }),
  );

  /* ===================== 付费推广 ===================== */

  /**
   * 「已完成 / 已取消」之后，这张单上的记录一律只读：沟通记录、推广费都是。
   * 推广费是真金白银的成本，完工后再能补记/删记，等于能把真实利润改小；
   * 沟通记录能改写「当时答应了什么」，事后翻记录就分不清是不是补的。
   * 要改必须先「撤销完成」，让这次改动在审计里留下痕迹。
   */
  async function assertOrderMutable(orderId: string, what: string): Promise<void> {
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT status FROM kol_orders WHERE id = ? LIMIT 1',
      [orderId],
    );
    const row = rows[0];
    if (!row) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '商单不存在');
    if (row.status === 'COMPLETED') {
      throw new AppError(BIZ_CODES.INVALID_PARAM, `已完成的商单不能${what}；如需更正请先「撤销完成」`);
    }
    if (row.status === 'CANCELLED') {
      throw new AppError(BIZ_CODES.INVALID_PARAM, `已取消的商单不能${what}`);
    }
  }

  admin.get(
    '/orders/:id/promotions',
    read,
    asyncHandler(async (req, res) => {
      const [rows] = await pool.execute<KolPaidPromotionRow[]>(
        'SELECT * FROM kol_paid_promotions WHERE order_id = ? ORDER BY created_at DESC, id DESC',
        [req.params.id],
      );
      sendOk(res, rows.map(kolPaidPromotionDtoOf));
    }),
  );

  admin.post(
    '/orders/:id/promotions',
    write,
    validateBody(kolPaidPromotionSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolPaidPromotionPayload;
      await assertOrderMutable(req.params.id, '新增推广费');
      const [result] = await pool.execute<ResultSetHeader>(
        'INSERT INTO kol_paid_promotions (order_id, platform, amount_cent, note) VALUES (?, ?, ?, ?)',
        [req.params.id, p.platform, p.amountCent, p.note ?? null],
      );
      const [rows] = await pool.execute<KolPaidPromotionRow[]>(
        'SELECT * FROM kol_paid_promotions WHERE id = ? LIMIT 1',
        [result.insertId],
      );
      await auditOf(res)?.({ action: 'KOL_PROMOTION_ADD', targetType: 'kol_order', targetId: req.params.id, after: { platform: p.platform, amountCent: p.amountCent } });
      sendOk(res, kolPaidPromotionDtoOf(rows[0]!), 201);
    }),
  );

  admin.delete(
    '/orders/:id/promotions/:promotionId',
    write,
    asyncHandler(async (req, res) => {
      await assertOrderMutable(req.params.id, '删除推广费');
      const [result] = await pool.execute<ResultSetHeader>(
        'DELETE FROM kol_paid_promotions WHERE id = ? AND order_id = ?',
        [req.params.promotionId, req.params.id],
      );
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '推广记录不存在');
      await auditOf(res)?.({ action: 'KOL_PROMOTION_DELETE', targetType: 'kol_order', targetId: req.params.id });
      sendOk(res, { id: req.params.promotionId });
    }),
  );

  /* ===================== 品牌回款 ===================== */

  /**
   * 回款列表。
   *
   * `settled` 用子查询现算（与 kol.module.ts 的 NOT_SETTLED_SQL 同一口径：
   * 只看未作废的批次），页面要能一眼看出「钱到了、但达人还没结」这种状态。
   */
  const RECEIPT_SELECT = `SELECT o.id AS order_id, o.order_no, o.title,
      o.kol_id, o.kol_nickname_snapshot, o.brand_id, o.brand_name_snapshot,
      o.gross_amount_cent, o.receipt_status, o.received_amount_cent,
      o.received_at, o.received_method, o.receipt_note,
      o.accept_date, o.submit_date,
      (EXISTS (
        SELECT 1 FROM kol_settlement_orders so
        JOIN kol_settlements s ON s.id = so.settlement_id
        WHERE so.order_id = o.id AND s.status <> 'VOID'
      )) AS settled
    FROM kol_orders o`;

  admin.get(
    '/receipts',
    read,
    validateQuery(kolReceiptListQuerySchema),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as KolReceiptListQueryInput;
      const { page, pageSize, offset } = pageArgsOf(query);
      const conds: string[] = ["o.status <> 'CANCELLED'"];
      const params: Array<string | number> = [];
      if (query.keyword) {
        conds.push('(o.order_no LIKE ? OR o.title LIKE ? OR o.brand_name_snapshot LIKE ? OR o.kol_nickname_snapshot LIKE ?)');
        const kw = likeOf(query.keyword);
        params.push(kw, kw, kw, kw);
      }
      if (query.status) {
        conds.push('o.receipt_status = ?');
        params.push(query.status);
      }
      if (query.brandId) {
        conds.push('o.brand_id = ?');
        params.push(query.brandId);
      }
      if (query.dateFrom) {
        conds.push('o.accept_date >= ?');
        params.push(query.dateFrom);
      }
      if (query.dateTo) {
        conds.push('o.accept_date <= ?');
        params.push(query.dateTo);
      }
      const where = `WHERE ${conds.join(' AND ')}`;
      const [countRows] = await pool.execute<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM kol_orders o ${where}`,
        params,
      );
      const [rows] = await pool.execute<KolReceiptRow[]>(
        `${RECEIPT_SELECT} ${where} ORDER BY o.accept_date DESC, o.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
        params,
      );
      sendOk(
        res,
        paginatedOf(rows.map(kolReceiptDtoOf), Number(countRows[0]?.total ?? 0), page, pageSize),
      );
    }),
  );

  /**
   * 登记回款。
   *
   * 只改回款字段，绝不动 status：回款只说明「钱到没到」，
   * 商单是否完成是另一件事（可能先收全款再慢慢交付）。
   */
  admin.patch(
    '/receipts/:orderId',
    settle,
    validateBody(kolReceiptSettleSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolReceiptSettlePayload;
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT id, gross_amount_cent, receipt_status FROM kol_orders WHERE id = ? LIMIT 1',
        [req.params.orderId],
      );
      const order = rows[0];
      if (!order) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '商单不存在');
      const grossCent = Number(order.gross_amount_cent ?? 0);

      // 金额由服务端按状态补齐，避免前端手填「已收多少」填出错（例如收到比应收还多）
      let receivedCent = 0;
      if (p.status === 'RECEIVED') receivedCent = grossCent;
      else if (p.status === 'PARTIAL') receivedCent = Number(p.receivedCent ?? 0);
      if (receivedCent > grossCent) {
        throw new AppError(BIZ_CODES.INVALID_PARAM, '回款金额不能超过应收金额');
      }

      await pool.execute(
        `UPDATE kol_orders
            SET receipt_status = ?, received_amount_cent = ?, received_at = ?,
                received_method = ?, receipt_note = ?
          WHERE id = ?`,
        [
          p.status,
          receivedCent,
          p.status === 'PENDING' ? null : (p.receivedAt ?? localToday()),
          p.status === 'PENDING' ? null : (p.receivedMethod ?? null),
          p.note ?? null,
          req.params.orderId,
        ],
      );

      const [updated] = await pool.execute<KolReceiptRow[]>(
        `${RECEIPT_SELECT} WHERE o.id = ? LIMIT 1`,
        [req.params.orderId],
      );
      await auditOf(res)?.({
        action: 'KOL_RECEIPT_SETTLE',
        targetType: 'kol_order',
        targetId: req.params.orderId,
        before: { status: order.receipt_status },
        after: { status: p.status, receivedCent },
      });
      sendOk(res, kolReceiptDtoOf(updated[0]!));
    }),
  );

  /* ===================== 待办与日程 ===================== */

  const TODO_SELECT = `SELECT t.*, o.order_no, b.name AS brand_name
    FROM kol_todos t
    LEFT JOIN kol_orders o ON o.id = t.order_id
    LEFT JOIN kol_brands b ON b.id = t.brand_id`;

  admin.get(
    '/todos',
    read,
    validateQuery(kolTodoListQuerySchema),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as KolTodoListQueryInput;
      const { page, pageSize, offset } = pageArgsOf(query);
      const conds: string[] = [];
      const params: Array<string | number> = [];
      if (query.keyword) {
        conds.push('(t.content LIKE ? OR t.note LIKE ?)');
        const kw = likeOf(query.keyword);
        params.push(kw, kw);
      }
      if (query.priority) {
        conds.push('t.priority = ?');
        params.push(query.priority);
      }
      if (query.category) {
        conds.push('t.category = ?');
        params.push(query.category);
      }
      if (query.completed !== undefined) {
        conds.push('t.completed = ?');
        params.push(query.completed ? 1 : 0);
      }
      if (query.dateFrom) {
        conds.push('t.due_date >= ?');
        params.push(query.dateFrom);
      }
      if (query.dateTo) {
        conds.push('t.due_date <= ?');
        params.push(query.dateTo);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const [countRows] = await pool.execute<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM kol_todos t ${where}`,
        params,
      );
      // 未完成的排前面，再按截止日升序：待办列表最怕「做完的沉在下面还挡着新的」
      const [rows] = await pool.execute<KolTodoRow[]>(
        `${TODO_SELECT} ${where} ORDER BY t.completed ASC, t.due_date ASC, t.id DESC
         LIMIT ${pageSize} OFFSET ${offset}`,
        params,
      );
      sendOk(res, paginatedOf(rows.map(kolTodoDtoOf), Number(countRows[0]?.total ?? 0), page, pageSize));
    }),
  );

  admin.post(
    '/todos',
    write,
    validateBody(kolTodoSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolTodoPayload;
      const [result] = await pool.execute<ResultSetHeader>(
        `INSERT INTO kol_todos (content, priority, category, due_date, order_id, brand_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          p.content,
          p.priority,
          p.category ?? '其他',
          p.dueDate,
          p.orderId ?? null,
          p.brandId ?? null,
          p.note ?? null,
        ],
      );
      await auditOf(res)?.({ action: 'KOL_TODO_UPSERT', targetType: 'kol_todo', targetId: String(result.insertId), after: { content: p.content } });
      sendOk(res, { id: String(result.insertId) }, 201);
    }),
  );

  admin.patch(
    '/todos/:id',
    write,
    validateBody(kolTodoUpdateSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolTodoUpdatePayload;
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      const push = (col: string, value: string | number | null) => {
        sets.push(`${col} = ?`);
        params.push(value);
      };
      if (p.content !== undefined) push('content', p.content);
      if (p.priority !== undefined) push('priority', p.priority);
      if (p.category !== undefined) push('category', p.category);
      if (p.dueDate !== undefined) push('due_date', p.dueDate);
      if (p.orderId !== undefined) push('order_id', p.orderId ?? null);
      if (p.brandId !== undefined) push('brand_id', p.brandId ?? null);
      if (p.note !== undefined) push('note', p.note ?? null);
      if (p.completed !== undefined) {
        push('completed', p.completed ? 1 : 0);
        // completed_at 只记「最近一次完成」的时间；取消完成时清掉，避免历史时间误导
        push('completed_at', p.completed ? toSqlDateTime() : null);
      }
      if (!sets.length) {
        sendOk(res, { id: req.params.id });
        return;
      }
      params.push(req.params.id);
      const [result] = await pool.execute<ResultSetHeader>(
        `UPDATE kol_todos SET ${sets.join(', ')} WHERE id = ?`,
        params,
      );
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '待办不存在');
      const [rows] = await pool.execute<KolTodoRow[]>(`${TODO_SELECT} WHERE t.id = ? LIMIT 1`, [req.params.id]);
      await auditOf(res)?.({ action: 'KOL_TODO_UPSERT', targetType: 'kol_todo', targetId: req.params.id });
      sendOk(res, kolTodoDtoOf(rows[0]!));
    }),
  );

  admin.delete(
    '/todos/:id',
    write,
    asyncHandler(async (req, res) => {
      const [result] = await pool.execute<ResultSetHeader>('DELETE FROM kol_todos WHERE id = ?', [req.params.id]);
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '待办不存在');
      await auditOf(res)?.({ action: 'KOL_TODO_DELETE', targetType: 'kol_todo', targetId: req.params.id });
      sendOk(res, { id: req.params.id });
    }),
  );

  /**
   * 日历：把「接单日 / 交稿日 / 待办截止」三种来源合成一份事件流。
   *
   * 不在前端各查三次再拼：三种来源的日期列时区口径必须完全一致，
   * 合成一次只算一遍，未来加「品牌付款日」这类新来源也只需要改这里。
   */
  admin.get(
    '/calendar',
    read,
    validateQuery(kolCalendarQuerySchema),
    asyncHandler(async (req, res) => {
      const month = (req.query as { month?: string }).month ?? localMonthKey();
      const { start, end } = localMonthDates(month);
      const events: KolCalendarEventDto[] = [];

      const [acceptRows] = await pool.execute<RowDataPacket[]>(
        `SELECT id, order_no, title, brand_name_snapshot, accept_date, status
           FROM kol_orders
          WHERE accept_date >= ? AND accept_date < ? AND status <> 'CANCELLED'
          ORDER BY accept_date ASC, id ASC`,
        [start, end],
      );
      for (const r of acceptRows) {
        events.push({
          id: `accept-${String(r.id)}`,
          kind: 'ACCEPT',
          date: String(r.accept_date).slice(0, 10),
          title: r.title as string,
          meta: `${String(r.order_no)} · ${String(r.brand_name_snapshot)}`,
          done: r.status === 'COMPLETED',
          priority: null,
        });
      }

      const [submitRows] = await pool.execute<RowDataPacket[]>(
        `SELECT id, order_no, title, brand_name_snapshot, submit_date, status
           FROM kol_orders
          WHERE submit_date >= ? AND submit_date < ? AND status <> 'CANCELLED'
          ORDER BY submit_date ASC, id ASC`,
        [start, end],
      );
      for (const r of submitRows) {
        events.push({
          id: `submit-${String(r.id)}`,
          kind: 'SUBMIT',
          date: String(r.submit_date).slice(0, 10),
          title: r.title as string,
          meta: `${String(r.order_no)} · ${String(r.brand_name_snapshot)}`,
          done: r.status === 'COMPLETED' || r.status === 'DELIVERED',
          priority: null,
        });
      }

      const [todoRows] = await pool.execute<KolTodoRow[]>(
        `SELECT * FROM kol_todos
          WHERE due_date >= ? AND due_date < ?
          ORDER BY due_date ASC, id ASC`,
        [start, end],
      );
      for (const r of todoRows) {
        events.push({
          id: `todo-${String(r.id)}`,
          kind: 'TODO',
          date: String(r.due_date).slice(0, 10),
          title: r.content,
          meta: r.category,
          done: Boolean(Number(r.completed ?? 0)),
          priority: r.priority as KolCalendarEventDto['priority'],
        });
      }

      events.sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));
      sendOk(res, { month, events } satisfies KolCalendarDto);
    }),
  );

  /* ===================== 资产库 ===================== */

  const ASSET_SELECT = 'SELECT * FROM kol_assets';

  admin.get(
    '/assets',
    read,
    validateQuery(kolAssetListQuerySchema),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as KolAssetListQueryInput;
      const { page, pageSize, offset } = pageArgsOf(query);
      const conds: string[] = [];
      const params: Array<string | number> = [];
      if (query.keyword) {
        conds.push('(product_name LIKE ? OR order_no_snapshot LIKE ? OR brand_name_snapshot LIKE ?)');
        const kw = likeOf(query.keyword);
        params.push(kw, kw, kw);
      }
      if (query.saleStatus) {
        conds.push('sale_status = ?');
        params.push(query.saleStatus);
      }
      if (query.brandId) {
        conds.push('brand_id = ?');
        params.push(query.brandId);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const [countRows] = await pool.execute<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM kol_assets ${where}`,
        params,
      );
      const [rows] = await pool.execute<KolAssetRow[]>(
        `${ASSET_SELECT} ${where} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}`,
        params,
      );
      sendOk(res, paginatedOf(rows.map(kolAssetDtoOf), Number(countRows[0]?.total ?? 0), page, pageSize));
    }),
  );

  admin.post(
    '/assets',
    write,
    validateBody(kolAssetSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolAssetPayload;
      // 关联商单时把单号/品牌/达人快照一起存下来：商单被改或达人被软删，
      // 资产列表仍要能显示「这东西是哪来的」。
      let orderNo: string | null = null;
      let brandId: string | number | null = null;
      let brandName: string | null = null;
      let kolId: string | number | null = null;
      let kolNickname: string | null = null;
      if (p.orderId) {
        const [rows] = await pool.execute<RowDataPacket[]>(
          `SELECT order_no, brand_id, brand_name_snapshot, kol_id, kol_nickname_snapshot
             FROM kol_orders WHERE id = ? LIMIT 1`,
          [p.orderId],
        );
        const order = rows[0];
        if (!order) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '关联商单不存在');
        orderNo = order.order_no as string;
        brandId = order.brand_id as string;
        brandName = order.brand_name_snapshot as string;
        kolId = order.kol_id as string;
        kolNickname = order.kol_nickname_snapshot as string;
      }
      const [result] = await pool.execute<ResultSetHeader>(
        `INSERT INTO kol_assets
           (product_name, product_value_cent, image_urls, order_id, kol_id, brand_id,
            order_no_snapshot, brand_name_snapshot, kol_nickname_snapshot,
            sale_status, sold_amount_cent, sold_date, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          p.productName,
          p.productValueCent,
          JSON.stringify(p.imageUrls ?? []),
          p.orderId ?? null,
          kolId,
          brandId,
          orderNo,
          brandName,
          kolNickname,
          p.saleStatus,
          p.saleStatus === 'SOLD' ? (p.soldAmountCent ?? 0) : null,
          p.saleStatus === 'SOLD' ? (p.soldDate ?? null) : null,
          p.note ?? null,
        ],
      );
      const id = String(result.insertId);
      await auditOf(res)?.({ action: 'KOL_ASSET_UPSERT', targetType: 'kol_asset', targetId: id, after: { productName: p.productName } });
      sendOk(res, { id }, 201);
    }),
  );

  admin.patch(
    '/assets/:id',
    write,
    validateBody(kolAssetUpdateSchema),
    asyncHandler(async (req, res) => {
      const p = req.body as KolAssetUpdatePayload;
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      const push = (col: string, value: string | number | null) => {
        sets.push(`${col} = ?`);
        params.push(value);
      };
      if (p.productName !== undefined) push('product_name', p.productName);
      if (p.productValueCent !== undefined) push('product_value_cent', p.productValueCent);
      if (p.imageUrls !== undefined) push('image_urls', JSON.stringify(p.imageUrls));
      if (p.saleStatus !== undefined) {
        push('sale_status', p.saleStatus);
        // 从「已售」改回「保留」时，把卖价与日期一并清掉：
        // 留着会让「已售总价」把没卖的东西也算进去
        if (p.saleStatus === 'KEEP') {
          push('sold_amount_cent', null);
          push('sold_date', null);
        }
      }
      if (p.soldAmountCent !== undefined && p.saleStatus !== 'KEEP') push('sold_amount_cent', p.soldAmountCent);
      if (p.soldDate !== undefined && p.saleStatus !== 'KEEP') push('sold_date', p.soldDate ?? null);
      if (p.note !== undefined) push('note', p.note ?? null);
      if (!sets.length) {
        sendOk(res, { id: req.params.id });
        return;
      }
      params.push(req.params.id);
      const [result] = await pool.execute<ResultSetHeader>(
        `UPDATE kol_assets SET ${sets.join(', ')} WHERE id = ?`,
        params,
      );
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '资产不存在');
      await auditOf(res)?.({ action: 'KOL_ASSET_UPSERT', targetType: 'kol_asset', targetId: req.params.id });
      sendOk(res, { id: req.params.id });
    }),
  );

  admin.delete(
    '/assets/:id',
    write,
    asyncHandler(async (req, res) => {
      const [result] = await pool.execute<ResultSetHeader>('DELETE FROM kol_assets WHERE id = ?', [req.params.id]);
      if (result.affectedRows === 0) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND, '资产不存在');
      await auditOf(res)?.({ action: 'KOL_ASSET_DELETE', targetType: 'kol_asset', targetId: req.params.id });
      sendOk(res, { id: req.params.id });
    }),
  );

  /* ===================== 数据统计 ===================== */

  /**
   * 年度统计。
   *
   * 与「商务概览」的分工：概览看「现在欠多少、卡在哪」（近 6 个月、只看未完成），
   * 这里看「这一年赚了多少、哪些平台/品牌/达人值钱」（整年、含已完成）。
   * 两者时间口径不同，所以刻意不复用同一个聚合 SQL。
   */
  admin.get(
    '/analytics',
    read,
    validateQuery(kolAnalyticsQuerySchema),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as { year?: number; brandId?: string; kolId?: string };
      const year = Number(query.year ?? new Date(Date.now() + EAST8_MS).getUTCFullYear());
      const { start, end } = localYearRange(year);
      const conds: string[] = [`${ORDER_MONTH_DATE} >= ?`, `${ORDER_MONTH_DATE} < ?`];
      const params: Array<string | number> = [start, end];
      if (query.brandId) {
        conds.push('brand_id = ?');
        params.push(query.brandId);
      }
      if (query.kolId) {
        conds.push('kol_id = ?');
        params.push(query.kolId);
      }
      const where = conds.join(' AND ');

      const [orderRows] = await pool.execute<RowDataPacket[]>(
        `SELECT id, order_no, status, platforms, gross_amount_cent, commission_amount_cent,
                net_amount_cent, receipt_status, received_amount_cent, brand_id, brand_name_snapshot,
                kol_id, kol_nickname_snapshot, ${ORDER_MONTH_DATE} AS month_date
           FROM kol_orders
          WHERE ${where}
          ORDER BY month_date ASC, id ASC`,
        params,
      );

      const [promoRows] = await pool.execute<RowDataPacket[]>(
        `SELECT p.order_id, p.amount_cent
           FROM kol_paid_promotions p
           JOIN kol_orders o ON o.id = p.order_id
          WHERE ${ORDER_MONTH_DATE_O} >= ? AND ${ORDER_MONTH_DATE_O} < ?
            ${query.brandId ? 'AND o.brand_id = ?' : ''}
            ${query.kolId ? 'AND o.kol_id = ?' : ''}`,
        params,
      );

      const monthly = Array.from({ length: 12 }, (_, i) => ({
        month: `${year}-${String(i + 1).padStart(2, '0')}`,
        orderCount: 0,
        grossCent: 0,
        commissionCent: 0,
        netCent: 0,
        promotionCent: 0,
      }));
      const platformMap = new Map<string, { orderCount: number; grossCent: number }>();
      const statusMap = new Map<string, number>();
      const brandMap = new Map<string, { brandName: string; orderCount: number; grossCent: number }>();
      const kolMap = new Map<string, { kolNickname: string; orderCount: number; netCent: number }>();
      const promoByOrder = new Map<string, number>();

      for (const r of promoRows) {
        const key = String(r.order_id);
        promoByOrder.set(key, (promoByOrder.get(key) ?? 0) + Number(r.amount_cent ?? 0));
      }

      let grossCent = 0;
      let commissionCent = 0;
      let netCent = 0;
      let receivedCent = 0;
      let outstandingCent = 0;
      let completedCount = 0;
      let cancelledCount = 0;
      let countedOrders = 0;

      for (const r of orderRows) {
        const status = String(r.status);
        statusMap.set(status, (statusMap.get(status) ?? 0) + 1);
        if (status === 'CANCELLED') {
          cancelledCount += 1;
          continue;
        }
        countedOrders += 1;
        if (status === 'COMPLETED') completedCount += 1;

        const gross = Number(r.gross_amount_cent ?? 0);
        const commission = Number(r.commission_amount_cent ?? 0);
        const net = Number(r.net_amount_cent ?? 0);
        grossCent += gross;
        commissionCent += commission;
        netCent += net;

        const received = Number(r.received_amount_cent ?? 0);
        receivedCent += received;
        // 免收等同「不再等这笔钱」，未收金额为 0（与 DTO 里的口径保持一致）
        if (String(r.receipt_status) === 'WAIVED') {
          /* 不计入未收 */
        } else {
          outstandingCent += Math.max(0, gross - received);
        }

        const monthKey = String(r.month_date).slice(0, 7);
        const bucket = monthly.find((m) => m.month === monthKey);
        if (bucket) {
          bucket.orderCount += 1;
          bucket.grossCent += gross;
          bucket.commissionCent += commission;
          bucket.netCent += net;
        }

        for (const platform of Array.isArray(r.platforms) ? (r.platforms as string[]) : []) {
          const entry = platformMap.get(platform) ?? { orderCount: 0, grossCent: 0 };
          entry.orderCount += 1;
          entry.grossCent += gross;
          platformMap.set(platform, entry);
        }

        const brandId = String(r.brand_id);
        const brandEntry = brandMap.get(brandId) ?? {
          brandName: String(r.brand_name_snapshot ?? ''),
          orderCount: 0,
          grossCent: 0,
        };
        brandEntry.orderCount += 1;
        brandEntry.grossCent += gross;
        brandMap.set(brandId, brandEntry);

        const kolId = String(r.kol_id);
        const kolEntry = kolMap.get(kolId) ?? {
          kolNickname: String(r.kol_nickname_snapshot ?? ''),
          orderCount: 0,
          netCent: 0,
        };
        kolEntry.orderCount += 1;
        kolEntry.netCent += net;
        kolMap.set(kolId, kolEntry);
      }

      for (const [orderId, amount] of promoByOrder) {
        const row = orderRows.find((r) => String(r.id) === orderId);
        if (!row || row.status === 'CANCELLED') continue;
        const bucket = monthly.find((m) => m.month === String(row.month_date).slice(0, 7));
        if (bucket) bucket.promotionCent += amount;
      }

      const promotionCent = Array.from(promoByOrder.entries()).reduce((sum, [orderId, amount]) => {
        const row = orderRows.find((r) => String(r.id) === orderId);
        if (!row || row.status === 'CANCELLED') return sum;
        return sum + amount;
      }, 0);

      const dto: KolAnalyticsDto = {
        year,
        orderCount: countedOrders,
        completedCount,
        cancelledCount,
        grossCent,
        commissionCent,
        netCent,
        avgOrderCent: countedOrders > 0 ? Math.round(grossCent / countedOrders) : 0,
        // 万分比：完成率 = 完成单 / 有效单（不含已取消）
        completionRateBps: countedOrders > 0 ? Math.round((completedCount / countedOrders) * 10000) : 0,
        promotionCent,
        receivedCent,
        outstandingCent,
        monthly,
        platforms: Array.from(platformMap.entries())
          .map(([platform, v]) => ({
            platform: platform as KolAnalyticsDto['platforms'][number]['platform'],
            orderCount: v.orderCount,
            grossCent: v.grossCent,
          }))
          .sort((a, b) => b.orderCount - a.orderCount || b.grossCent - a.grossCent),
        statuses: Array.from(statusMap.entries())
          .map(([status, orderCount]) => ({
            status: status as KolAnalyticsDto['statuses'][number]['status'],
            orderCount,
          }))
          .sort((a, b) => b.orderCount - a.orderCount),
        brands: Array.from(brandMap.entries())
          .map(([brandId, v]) => ({ brandId, brandName: v.brandName, orderCount: v.orderCount, grossCent: v.grossCent }))
          .sort((a, b) => b.grossCent - a.grossCent)
          .slice(0, 5),
        kols: Array.from(kolMap.entries())
          .map(([kolId, v]) => ({ kolId, kolNickname: v.kolNickname, orderCount: v.orderCount, netCent: v.netCent }))
          .sort((a, b) => b.netCent - a.netCent)
          .slice(0, 5),
      };

      sendOk(res, dto);
    }),
  );

  app.use(`${API_BASE_PATH}/admin/kol`, admin);
}
