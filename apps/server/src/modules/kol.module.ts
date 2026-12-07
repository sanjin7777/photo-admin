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
import multer from 'multer';
import * as XLSX from 'xlsx';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import {
  API_BASE_PATH,
  AppError,
  BIZ_CODES,
  KOL_ORDER_TRANSITIONS,
  KOL_SETTLEMENT_TRANSITIONS,
  canTransition,
  compCardTemplateSchema,
  kolBrandListQuerySchema,
  kolBrandSchema,
  kolExportSchema,
  kolMonthKeysBack,
  kolOrderTypeLabel,
  kolSettlementStatusLabel,
  labelOf,
  parsePlatforms,
  PLATFORM_LABELS,
  kolOrderActionSchema,
  kolOrderCreateSchema,
  kolOrderImportCommitSchema,
  kolOrderLinksSchema,
  kolOrderListQuerySchema,
  kolOrderUpdateSchema,
  kolProfileListQuerySchema,
  kolProfileSchema,
  kolSettlementActionSchema,
  kolSettlementCreateSchema,
  kolSettlementListQuerySchema,
  kolSettlementVouchersSchema,
  kolOrderNo,
  kolSettleNo,
  parseCommissionPercent,
  parseKolOrderType,
  parseYuanToCent,
  splitCommission,
  sumSplits,
  type KolBrandPayload,
  type KolExportPayload,
  type CompCardTemplatePayload,
  type KolOrderActionPayload,
  type KolOrderCreatePayload,
  type KolOrderImportCommitPayload,
  type KolOrderImportPreviewDto,
  type KolOrderImportRawDto,
  type KolOrderImportRowDto,
  type KolOrderLinksPayload,
  type KolOrderListQueryInput,
  type KolOrderStatus,
  type KolOrderUpdatePayload,
  type KolProfilePayload,
  type KolPublishLinkDto,
  type KolSettlementActionPayload,
  type KolSettlementCreatePayload,
  type KolSettlementVouchersPayload,
  type KolSplit,
} from '@photo/shared';
import { pool, withTransaction } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { requireCapabilities } from '../middleware/authorize';
import { getIdentity, getTraceId } from '../middleware/context';
import { asyncHandler } from '../middleware/error';
import { validateBody, validateQuery } from '../middleware/validate';
import { auditOf } from '../middleware/audit';
import {
  kolBrandDtoOf,
  kolOrderDtoOf,
  kolProfileDtoOf,
  kolPublishLinkDtoOf,
  kolSettlementDtoOf,
  kolSettlementOrderDtoOf,
  pageArgsOf,
  paginatedOf,
  type KolBrandRow,
  type KolOrderRow,
  type KolProfileRow,
  type KolPublishLinkRow,
  type KolSettlementOrderRow,
  type KolSettlementRow,
} from '../domain/dto';
import { toSqlDateTime, fromSqlDateTime } from '../utils/datetime';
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
const ORDER_SELECT = `SELECT o.*, (NOT (${NOT_SETTLED_SQL})) AS settled,
  (SELECT COUNT(*) FROM kol_publish_links l WHERE l.order_id = o.id) AS publish_link_count`;

/** 模卡模板存 app_settings 的键（全局一份） */
const COMP_CARD_TEMPLATE_KEY = 'kol_comp_card_template';

/**
 * 读模卡模板：脏数据一律降级为默认值。
 * 模板只影响「导出好看不好看」，绝不能因为一条坏 JSON 让整个导出按钮点不动。
 */
function parseCompCardTemplate(raw: string | null): CompCardTemplatePayload {
  if (raw) {
    try {
      const parsed = compCardTemplateSchema.safeParse(JSON.parse(raw) as unknown);
      if (parsed.success) return parsed.data;
    } catch {
      /* 落到下面的默认值 */
    }
  }
  return compCardTemplateSchema.parse({});
}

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

/**
 * 是否属于「能碰钱」的角色。
 * 目前用它把「撤销完成」这种会倒回去改金额的操作收在管理员手里 —— 运营能建单、能推进状态，
 * 但把一张已完成的单打回进行中再改金额，等于事后改账。
 */
function canSettleMoney(): boolean {
  return getIdentity()?.capabilities.has('admin:kol:settle') ?? false;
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

/** 下一个商单序号的数字部分（导入时一次算出基准，之后顺序递增，避免每行都查一次） */
async function nextOrderSeq(): Promise<number> {
  const year = localYear();
  const prefix = `KOL-${year}-`;
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT order_no FROM kol_orders WHERE order_no LIKE ? ORDER BY order_no DESC LIMIT 1`,
    [`${prefix}%`],
  );
  // 单号左侧补零到 4 位，所以字符串倒序等于序号倒序
  const last = rows[0] ? Number(String(rows[0].order_no).slice(prefix.length)) : 0;
  return (Number.isFinite(last) ? last : 0) + 1;
}

/** 下一个商单号：`KOL-YYYY-0001`。唯一性最终由 uk_kol_order_no 兜底 */
async function nextOrderNo(): Promise<string> {
  return kolOrderNo(localYear(), await nextOrderSeq());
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

/* ------------------------------------------------------------------
 * Excel 批量导入商单
 * ------------------------------------------------------------------ */

/** 模板表头。顺序即模板列顺序，改动要同步 parseImportWorkbook 的别名表 */
const KOL_IMPORT_HEADER = [
  '达人昵称', '品牌名', '内容', '类型', '投放平台', '交付要求',
  '品牌付(元)', '抽成比例(%)', '接单日', '交稿日', '产品名称', '产品价值(元)', '备注',
] as const;

/** 单次导入上限与文件大小上限：会员导入是 500 行，商单字段更多，压到 200 行 */
const IMPORT_MAX_ROWS = 200;
const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;

/** 导出上限：与 /admin/exports 一致，一次最多 5000 行 */
const EXPORT_MAX_ROWS = 5000;

/** CSV 单元格转义：含逗号/引号/换行才加引号，内部引号翻倍 */
function csvCell(value: unknown): string {
  const s = value == null ? '' : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 分 → 元的两位小数字符串（导出用，不带 ¥ 与千分位，便于再进 Excel 计算） */
function yuanOf(cent: unknown): string {
  return (Number(cent ?? 0) / 100).toFixed(2);
}

/** 万分比 → 百分比数字串：3000 → `30`、2550 → `25.5`（导出列显示「抽成比例(%)」） */
function rawBpsText(bps: number): string {
  return (bps / 100).toFixed(2).replace(/\.?0+$/, '');
}

/** 表头归一化：去掉所有空白，全角括号转半角，便于「品牌付（元）」这类手改也能认出来 */
function normHeader(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .toLowerCase();
}

/** 表头 → 字段。同一个字段给几种常见写法，用户改表头不至于全表报错 */
const IMPORT_FIELD_OF: Record<string, keyof KolOrderImportRawDto> = {
  达人昵称: 'kolNickname', 达人: 'kolNickname', 达人名: 'kolNickname',
  品牌名: 'brandName', 品牌: 'brandName',
  内容: 'title', 标题: 'title', 商单标题: 'title', 商单内容: 'title',
  类型: 'type', 商单类型: 'type',
  投放平台: 'platforms', 平台: 'platforms',
  交付要求: 'deliverable', 交付内容: 'deliverable',
  '品牌付(元)': 'grossYuan', 品牌付: 'grossYuan', 金额: 'grossYuan', '金额(元)': 'grossYuan',
  '抽成比例(%)': 'commissionPercent', 抽成比例: 'commissionPercent', '抽成(%)': 'commissionPercent', 抽成: 'commissionPercent',
  接单日: 'acceptDate', 接单日期: 'acceptDate',
  交稿日: 'submitDate', 交稿日期: 'submitDate',
  产品名称: 'productName',
  '产品价值(元)': 'productValueYuan', 产品价值: 'productValueYuan',
  备注: 'note',
};

function emptyImportRaw(): KolOrderImportRawDto {
  return {
    kolNickname: '', brandName: '', title: '', type: '', platforms: '', deliverable: '',
    grossYuan: '', commissionPercent: '', acceptDate: '', submitDate: '',
    productName: '', productValueYuan: '', note: '',
  };
}

/** 单元格 → 展示字符串：Excel 的日期是 Date 对象，直接 String() 会得到 GMT 文本 */
function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) {
    // Excel 里没人会在日期上带时区，用 UTC 取值才不会因为本地偏移差一天
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, '0');
    const d = String(v.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(v).trim();
}

/** 日期文本 → `YYYY-MM-DD`；接受 `2026-12-1`、`2026/12/01` 这类写法，认不出返回 null */
function dateTextOf(v: unknown): string | null {
  const s = cellText(v);
  if (!s) return null;
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * 投放平台串 → 平台代码数组。
 *
 * 只认 `parsePlatform` 认得出来的写法；认不出的交给调用方报错，
 * 不静默丢弃——丢一个「小红书」用户根本看不出来统计少了什么。
 */
function platformsOf(text: string): { codes: string[]; unknown: string[] } {
  return parsePlatforms(text);
}

/**
 * 解析工作簿并逐行预检。
 * 与会员导入同一套路：**先预检再提交**，让用户在导入前看到哪一行有问题、金额算成多少。
 */
async function parseImportWorkbook(buffer: Buffer): Promise<KolOrderImportPreviewDto> {
  const empty = (fatal: string[]): KolOrderImportPreviewDto => ({
    columns: [], unknownColumns: [], total: 0, ok: 0, warn: 0, error: 0, rows: [], fatal,
  });

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch {
    return empty(['文件无法解析，请确认是 .xlsx / .xls / .csv 格式']);
  }
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return empty(['文件中没有工作表']);
  const sheet = workbook.Sheets[sheetName]!;
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  if (!aoa.length) return empty(['工作表是空的']);

  const header = (aoa[0] as unknown[]).map((c) => String(c ?? '').trim());
  const mapped = header.map((h) => IMPORT_FIELD_OF[normHeader(h)]);
  const known = new Set(mapped.filter(Boolean) as Array<keyof KolOrderImportRawDto>);
  const unknownColumns = header.filter((h, i) => h && !mapped[i]);
  const missing: string[] = [];
  if (!known.has('kolNickname')) missing.push('达人昵称');
  if (!known.has('brandName')) missing.push('品牌名');
  if (!known.has('title')) missing.push('内容');
  if (!known.has('grossYuan')) missing.push('品牌付(元)');
  if (missing.length) {
    return { ...empty([`缺少必需的列：${missing.join('、')}。请先下载模板`]), columns: header, unknownColumns };
  }

  const body = aoa.slice(1) as unknown[][];
  if (body.length > IMPORT_MAX_ROWS) {
    return {
      ...empty([`单次最多导入 ${IMPORT_MAX_ROWS} 行，当前 ${body.length} 行，请拆分后再试`]),
      columns: header, unknownColumns, total: body.length,
    };
  }

  // 达人按昵称、品牌按名字匹配：Excel 里填 id 不现实，填名字才是运营的习惯
  const [kolRows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, nickname, status, default_commission_bps FROM kol_profiles WHERE deleted_at IS NULL`,
  );
  const [brandRows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, name FROM kol_brands WHERE deleted_at IS NULL`,
  );
  const kolOf = new Map(kolRows.map((k) => [String(k.nickname).trim(), k]));
  const brandOf = new Map(brandRows.map((b) => [String(b.name).trim(), b]));

  const rows: KolOrderImportRowDto[] = [];
  const seen = new Map<string, number>();

  body.forEach((cells, idx) => {
    const excelRow = idx + 2; // 表头是第 1 行
    const raw = emptyImportRaw();
    mapped.forEach((field, i) => {
      if (field) raw[field] = cellText(cells[i]);
    });
    const blank = Object.values(raw).every((v) => !v);
    if (blank) return;

    const messages: string[] = [];
    let status: 'OK' | 'WARN' | 'ERROR' = 'OK';

    const kol = kolOf.get(raw.kolNickname);
    const brand = brandOf.get(raw.brandName);
    if (!raw.kolNickname) { messages.push('达人昵称必填'); status = 'ERROR'; }
    else if (!kol) { messages.push(`达人「${raw.kolNickname}」不存在，请先在达人档案里建档`); status = 'ERROR'; }
    else if (kol.status !== 'ACTIVE') { messages.push(`达人「${raw.kolNickname}」已暂停合作`); status = 'ERROR'; }

    if (!raw.brandName) { messages.push('品牌名必填'); status = 'ERROR'; }
    else if (!brand) { messages.push(`品牌「${raw.brandName}」不存在，请先在品牌管理里建档`); status = 'ERROR'; }

    if (!raw.title) { messages.push('内容必填'); status = 'ERROR'; }

    const type = parseKolOrderType(raw.type);
    if (raw.type && !type) { messages.push(`类型「${raw.type}」无法识别（应为 付费 / 费用+产品 / 置换 / 直发 / 电子卡）`); status = 'ERROR'; }

    const platformParse = platformsOf(raw.platforms);
    if (platformParse.unknown.length) {
      messages.push(`投放平台「${platformParse.unknown.join('、')}」无法识别（可用：${Object.values(PLATFORM_LABELS).join(' / ')}）`);
      status = 'ERROR';
    }

    const grossCent = parseYuanToCent(raw.grossYuan);
    if (grossCent == null) { messages.push(`品牌付「${raw.grossYuan}」无法识别，请填数字（元）`); status = 'ERROR'; }
    else if (grossCent < 0) { messages.push('品牌付不能为负'); status = 'ERROR'; }

    // 比例留空 → 用档案默认值；档案也没设就是硬错误（建单接口同样会拒）
    let bps: number | null = null;
    if (raw.commissionPercent) {
      bps = parseCommissionPercent(raw.commissionPercent);
      if (bps == null) { messages.push(`抽成比例「${raw.commissionPercent}」应为 0–100 的数字`); status = 'ERROR'; }
    } else if (kol && kol.default_commission_bps != null) {
      bps = Number(kol.default_commission_bps);
      messages.push(`抽成比例留空，按档案默认 ${bps / 100}%`);
      if (status === 'OK') status = 'WARN';
    } else {
      messages.push('抽成比例留空，且该达人档案没有默认比例');
      status = 'ERROR';
    }

    const acceptDate = raw.acceptDate ? dateTextOf(raw.acceptDate) : null;
    if (raw.acceptDate && !acceptDate) { messages.push(`接单日「${raw.acceptDate}」无法识别（建议 2026-12-01）`); status = 'ERROR'; }
    const submitDate = raw.submitDate ? dateTextOf(raw.submitDate) : null;
    if (raw.submitDate && !submitDate) { messages.push(`交稿日「${raw.submitDate}」无法识别（建议 2026-12-10）`); status = 'ERROR'; }
    if (acceptDate && submitDate && submitDate < acceptDate) {
      messages.push('交稿日早于接单日'); status = 'ERROR';
    }

    let productValueCent: number | null = null;
    if (raw.productValueYuan) {
      productValueCent = parseYuanToCent(raw.productValueYuan);
      if (productValueCent == null) { messages.push(`产品价值「${raw.productValueYuan}」无法识别`); status = 'ERROR'; }
    }

    // 同文件内重复：同一达人 + 同一品牌 + 同一内容，基本可以断定是复制粘贴带出来的
    const key = `${raw.kolNickname}|${raw.brandName}|${raw.title}`;
    const dupRow = seen.get(key);
    if (dupRow) { messages.push(`与第 ${dupRow} 行重复`); status = 'ERROR'; }
    else seen.set(key, excelRow);

    let commissionCent: number | null = null;
    let netCent: number | null = null;
    if (status !== 'ERROR' && grossCent != null && bps != null) {
      const split = splitCommission(grossCent, bps);
      commissionCent = split.commissionCent;
      netCent = split.netCent;
    }

    rows.push({
      row: excelRow,
      status,
      messages,
      raw,
      platforms: platformParse.codes as KolOrderImportRowDto['platforms'],
      type: type ?? null,
      grossCent,
      commissionBps: bps,
      commissionCent,
      netCent,
      kolId: kol ? String(kol.id) : null,
      brandId: brand ? String(brand.id) : null,
    });
  });

  return {
    columns: header,
    unknownColumns,
    total: rows.length,
    ok: rows.filter((r) => r.status === 'OK').length,
    warn: rows.filter((r) => r.status === 'WARN').length,
    error: rows.filter((r) => r.status === 'ERROR').length,
    rows,
    fatal: [],
  };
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
    // 与趋势图同口径：按「接单日」而不是「录入时间」归月。
    // 11 月接的单 12 月才补录，业绩应该算在 11 月——否则运营月底赶录单会把上个月的数字改掉。
    // accept_date 允许为空（直发、电子卡可能不填），空则退回创建时间的本地日期。
    const monthStart = month.start.slice(0, 10);
    const monthEnd = month.end.slice(0, 10);

    const [monthRows] = await pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt,
              COALESCE(SUM(gross_amount_cent), 0) AS gross,
              COALESCE(SUM(commission_amount_cent), 0) AS commission,
              COALESCE(SUM(net_amount_cent), 0) AS net
         FROM kol_orders
        WHERE COALESCE(accept_date, DATE(created_at + INTERVAL 8 HOUR)) >= ?
          AND COALESCE(accept_date, DATE(created_at + INTERVAL 8 HOUR)) < ?
          AND status <> 'CANCELLED'`,
      [monthStart, monthEnd],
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

    /*
     * 近 6 个月趋势：只算已完成。
     * 「已完成」在这套流程里等于「品牌已付款、该分给达人的钱也定了」，
     * 把进行中/已交付的单算进收入，会让曲线在月底看起来虚高。
     * 月份按东八区：DATE 列本身是本地日期，直接用 DATE_FORMAT；
     * 没有接单日的单退回用创建时间（+8 小时换算成本地再取月）。
     */
    const monthKeys = kolMonthKeysBack(6);
    const [trendRows] = await pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(DATE_FORMAT(o.accept_date, '%Y-%m'),
                       DATE_FORMAT(o.created_at + INTERVAL 8 HOUR, '%Y-%m')) AS ym,
              COUNT(*) AS cnt,
              COALESCE(SUM(o.gross_amount_cent), 0) AS gross,
              COALESCE(SUM(o.commission_amount_cent), 0) AS commission,
              COALESCE(SUM(o.net_amount_cent), 0) AS net
         FROM kol_orders o
        WHERE o.status = 'COMPLETED'
          AND COALESCE(o.accept_date, DATE(o.created_at + INTERVAL 8 HOUR)) >= ?
        GROUP BY ym`,
      [`${monthKeys[0]}-01`],
    );
    // 补齐没有数据的月份：否则折线会把「两个月前」和「这个月」连成相邻两点
    const trend = monthKeys.map((month) => {
      const row = trendRows.find((r) => String(r.ym) === month);
      return {
        month,
        orderCount: Number(row?.cnt ?? 0),
        grossCent: Number(row?.gross ?? 0),
        commissionCent: Number(row?.commission ?? 0),
        netCent: Number(row?.net ?? 0),
      };
    });

    /* 收入结构：近 6 个月非取消单按类型分组。
     * 这里**不**只算已完成——看的是「最近在接什么活」，进行中的也该计入。 */
    const [typeRows] = await pool.execute<RowDataPacket[]>(
      `SELECT o.type, COUNT(*) AS cnt,
              COALESCE(SUM(o.gross_amount_cent), 0) AS gross,
              COALESCE(SUM(o.commission_amount_cent), 0) AS commission
         FROM kol_orders o
        WHERE o.status <> 'CANCELLED'
          AND COALESCE(o.accept_date, DATE(o.created_at + INTERVAL 8 HOUR)) >= ?
        GROUP BY o.type`,
      [`${monthKeys[0]}-01`],
    );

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
      trend,
      typeBreakdown: typeRows.map((r) => ({
        type: String(r.type),
        orderCount: Number(r.cnt ?? 0),
        grossCent: Number(r.gross ?? 0),
        commissionCent: Number(r.commission ?? 0),
      })),
    });
  }));

  /* ==================================================================
   * 模卡模板
   *
   * 全局一份，存 app_settings（键 kol_comp_card_template），
   * 与海报版式同理：脏数据一律降级为默认模板，不让一条坏 JSON 把导出卡死。
   * ================================================================== */
  admin.get('/comp-card-template', read, asyncHandler(async (_req, res) => {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT setting_value FROM app_settings WHERE setting_key = ?',
      [COMP_CARD_TEMPLATE_KEY],
    );
    sendOk(res, parseCompCardTemplate(rows[0]?.setting_value == null ? null : String(rows[0].setting_value)));
  }));

  admin.put('/comp-card-template', write, validateBody(compCardTemplateSchema), asyncHandler(async (req, res) => {
    const payload = req.body as CompCardTemplatePayload;
    await pool.execute(
      `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [COMP_CARD_TEMPLATE_KEY, JSON.stringify(payload)],
    );
    sendOk(res, payload);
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
      `SELECT p.*, mp.height_cm, mp.measurements_json,
              (SELECT COUNT(*) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status <> 'CANCELLED') AS order_count,
              (SELECT COALESCE(SUM(o.net_amount_cent), 0) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status = 'COMPLETED') AS net_total_cent
         FROM kol_profiles p
         LEFT JOIN model_profiles mp ON mp.id = p.model_id
         ${where}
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
        photoUrls: photos,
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
      `SELECT p.*, mp.height_cm, mp.measurements_json,
              (SELECT COUNT(*) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status <> 'CANCELLED') AS order_count,
              (SELECT COALESCE(SUM(o.net_amount_cent), 0) FROM kol_orders o
                WHERE o.kol_id = p.id AND o.status = 'COMPLETED') AS net_total_cent
         FROM kol_profiles p
         LEFT JOIN model_profiles mp ON mp.id = p.model_id
        WHERE p.id = ? AND p.deleted_at IS NULL LIMIT 1`,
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
         (model_id, nickname, real_name, phone, avatar_url, photo_urls, socials, default_commission_bps,
          settle_mode, bank_info, tax_note, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [b.modelId ?? null, b.nickname, b.realName ?? null, b.phone ?? null,
        // 封面始终跟第一张照片走：只传了 photoUrls 时不必再让调用方记得同步 avatarUrl
        b.photoUrls?.[0] ?? b.avatarUrl ?? null,
        b.photoUrls ? JSON.stringify(b.photoUrls) : null,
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
         photo_urls = COALESCE(?, photo_urls),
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
        b.photoUrls?.[0] ?? b.avatarUrl ?? null,
        b.photoUrls ? JSON.stringify(b.photoUrls) : null,
        b.socials ? JSON.stringify(b.socials) : null,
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

  /* ------------------------------------------------------------------
   * Excel 批量导入（必须注册在 /orders/:id 之前，否则 'import' 会被当成 id）
   * ------------------------------------------------------------------ */
  const importUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: IMPORT_MAX_FILE_BYTES, files: 1 },
  });

  admin.get('/orders/import/template', write, asyncHandler(async (_req, res) => {
    const header = [...KOL_IMPORT_HEADER];
    const sample = [
      ['犬了个牙', '星野咖啡', '秋季新品开箱', '付费', '小红书,抖音', '1 条图文 + 1 条短视频', '3000', '30', '2026-12-01', '2026-12-10', '', '', '新客试合作'],
      ['小爪', '云上花艺', '花艺拍摄', '置换', '视频号', '1 条视频', '0', '0', '2026-12-05', '', '永生花礼盒', '599', '置换无费用'],
    ];
    const sheet = XLSX.utils.aoa_to_sheet([header, ...sample]);
    sheet['!cols'] = header.map((h) => ({ wch: Math.max(10, Math.min(28, h.length * 2 + 4)) }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, '商单导入');
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="kol-order-import-template.xlsx"');
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }));

  admin.post('/orders/import/preview', write, importUpload.single('file'), asyncHandler(async (req, res) => {
    const file = (req as unknown as { file?: { buffer: Buffer } }).file;
    if (!file?.buffer?.length) throw new AppError(BIZ_CODES.INVALID_PARAM, '请上传 Excel 文件');
    const parsed = await parseImportWorkbook(file.buffer);
    sendOk(res, parsed);
  }));

  admin.post('/orders/import/commit', write, validateBody(kolOrderImportCommitSchema), asyncHandler(async (req, res) => {
    const body = req.body as KolOrderImportCommitPayload;
    const identity = getIdentity();
    if (!identity) throw new AppError(BIZ_CODES.UNAUTHORIZED);

    const failed: Array<{ row: number; message: string }> = [];
    let created = 0;

    // 达人/品牌必须存在且（达人）处于合作中：导入是批量动作，宁可整行拒掉也不要造出孤儿单
    const kolIds = [...new Set(body.rows.map((r) => r.kolId))];
    const brandIds = [...new Set(body.rows.map((r) => r.brandId))];
    const [kolRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, nickname, status, default_commission_bps FROM kol_profiles
        WHERE id IN (?) AND deleted_at IS NULL`, [kolIds],
    );
    const [brandRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name FROM kol_brands WHERE id IN (?) AND deleted_at IS NULL`, [brandIds],
    );
    const kolOf = new Map(kolRows.map((k) => [String(k.id), k]));
    const brandOf = new Map(brandRows.map((b) => [String(b.id), b]));

    // 单号在事务外先算基准，事务内顺序递增；撞号由 uk_kol_order_no 兜底
    let seq = await nextOrderSeq();

    for (const row of body.rows) {
      const kol = kolOf.get(String(row.kolId));
      const brand = brandOf.get(String(row.brandId));
      if (!kol) { failed.push({ row: row.row, message: '达人不存在或已删除' }); continue; }
      if (kol.status !== 'ACTIVE') { failed.push({ row: row.row, message: `达人「${String(kol.nickname)}」已暂停合作` }); continue; }
      if (!brand) { failed.push({ row: row.row, message: '品牌不存在或已删除' }); continue; }

      const bps = row.commissionBps
        ?? (kol.default_commission_bps == null ? null : Number(kol.default_commission_bps));
      if (bps == null) { failed.push({ row: row.row, message: '未填分成比例，且该达人档案没有默认比例' }); continue; }

      const amount = amountColumnsOf(row.grossCent, bps);
      const orderNo = kolOrderNo(localYear(), seq);
      seq += 1;
      try {
        await pool.execute<ResultSetHeader>(
          `INSERT INTO kol_orders (order_no, kol_id, brand_id, kol_nickname_snapshot, brand_name_snapshot,
             title, type, status, platforms, deliverable, gross_amount_cent, commission_bps,
             commission_amount_cent, net_amount_cent, accept_date, submit_date, product_name,
             product_value_cent, note, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,'IN_PROGRESS',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            orderNo, row.kolId, row.brandId, String(kol.nickname), String(brand.name),
            row.title, row.type, JSON.stringify(row.platforms), row.deliverable ?? null,
            amount.gross, amount.bps, amount.commission, amount.net,
            row.acceptDate ?? null, row.submitDate ?? null, row.productName ?? null,
            row.productValueCent ?? null, row.note ?? null, toSqlDateTime(), toSqlDateTime(),
          ],
        );
        created += 1;
      } catch (err) {
        failed.push({ row: row.row, message: err instanceof Error ? err.message : '写入失败' });
      }
    }

    await auditOf(res)?.({
      action: 'KOL_ORDER_IMPORT', targetType: 'kol_order', targetId: 'import',
      after: { created, failed: failed.length }, actorId: identity.userId,
    });
    sendOk(res, { created, failed });
  }));

  /** 发布链接明细：详情与保存链接后都要用 */
  async function linksOf(orderId: string): Promise<KolPublishLinkDto[]> {
    const [rows] = await pool.execute<KolPublishLinkRow[]>(
      'SELECT * FROM kol_publish_links WHERE order_id = ? ORDER BY id ASC', [orderId],
    );
    return rows.map(kolPublishLinkDtoOf);
  }

  admin.get('/orders/:id', read, asyncHandler(async (req, res) => {
    const [rows] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o WHERE o.id = ? LIMIT 1`, [req.params.id],
    );
    if (!rows[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    const dto = kolOrderDtoOf(rows[0]);
    dto.publishLinks = await linksOf(req.params.id);
    sendOk(res, dto);
  }));

  /**
   * 发布链接整组替换。
   * 不限制商单状态：链接是「事后存档」，取消的单也可能需要留下当时的投放记录。
   * 但**不允许**在已进结算批次后借机改金额——本接口只碰 kol_publish_links。
   */
  admin.put('/orders/:id/links', write, validateBody(kolOrderLinksSchema), asyncHandler(async (req, res) => {
    const body = req.body as KolOrderLinksPayload;
    const identity = getIdentity();
    if (!identity) throw new AppError(BIZ_CODES.UNAUTHORIZED);
    const [rows] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o WHERE o.id = ? LIMIT 1`, [req.params.id],
    );
    if (!rows[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    // 发布链接是这张单的交付凭证：完工之后再能增删，等于能把「发了/没发」改写成想要的样子
    if (rows[0].status === 'COMPLETED') {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '已完成的商单不能修改发布链接；如需更正请先「撤销完成」');
    }
    if (rows[0].status === 'CANCELLED') {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '已取消的商单不能修改发布链接');
    }
    const before = await linksOf(req.params.id);

    await withTransaction(async (conn) => {
      await conn.execute('DELETE FROM kol_publish_links WHERE order_id = ?', [req.params.id]);
      for (const link of body.links) {
        await conn.execute(
          `INSERT INTO kol_publish_links (order_id, platform, url, note, created_at) VALUES (?,?,?,?,?)`,
          [req.params.id, link.platform, link.url, link.note ?? null, toSqlDateTime()],
        );
      }
    });

    await auditOf(res)?.({
      action: 'KOL_ORDER_LINKS', targetType: 'kol_order', targetId: req.params.id,
      before: { count: before.length }, after: { count: body.links.length }, actorId: identity.userId,
    });
    // 必须重新查一次：上面那份 rows[0] 是在写库之前取的，它的 publish_link_count 还是旧值，
    // 直接拿来组 DTO 就会出现「publishLinks 有 2 条、publishLinkCount 还是 0」的自相矛盾
    const [fresh] = await pool.execute<KolOrderRow[]>(
      `${ORDER_SELECT} FROM kol_orders o WHERE o.id = ? LIMIT 1`, [req.params.id],
    );
    if (!fresh[0]) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    const dto = kolOrderDtoOf(fresh[0]);
    dto.publishLinks = await linksOf(req.params.id);
    sendOk(res, dto);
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
    // 已完成 = 这笔合作与金额已经对外成立，内容再能被随手改掉就等于没有台账。
    // 真要改必须先「撤销完成」（管理员操作），让这次改动在审计里留下两次状态变更。
    if (current.status === 'COMPLETED') {
      throw new AppError(BIZ_CODES.INVALID_PARAM, '已完成的商单内容已锁定；如需更正请先「撤销完成」');
    }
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

    // 撤销完成：把已完成打回进行中，好让内容与金额能被更正。
    // 只给能碰钱的角色（管理员），且必须在没有结算批次绑着的时候做 —— 否则批次里的金额就与商单对不上了。
    if (b.action === 'REOPEN') {
      if (!canSettleMoney()) {
        throw new AppError(BIZ_CODES.FORBIDDEN, '撤销完成需要管理员权限');
      }
      if (current.status !== 'COMPLETED') {
        throw new AppError(BIZ_CODES.ILLEGAL_TRANSITION, '只有已完成的商单可以撤销完成');
      }
      if (Number(current.settled ?? 0) === 1) {
        throw new AppError(BIZ_CODES.INVALID_PARAM, '该商单已进入结算批次，请先在结算管理里作废批次');
      }
      await pool.execute(
        `UPDATE kol_orders SET status = 'IN_PROGRESS', updated_at = ? WHERE id = ?`,
        [toSqlDateTime(), req.params.id],
      );
      await auditOf(res)?.({
        action: 'KOL_ORDER_STATUS_CHANGE',
        targetType: 'kol_order',
        targetId: req.params.id,
        before: { status: 'COMPLETED' },
        after: { status: 'IN_PROGRESS', action: 'REOPEN', ...(b.reason ? { reason: b.reason } : {}) },
      });
      sendOk(res, { id: req.params.id, status: 'IN_PROGRESS' });
      return;
    }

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

  /**
   * 转账凭证：整组替换，最多 6 张。
   * 只在「已确认」和「已打款」阶段可传——草稿阶段的金额还没定，传凭证没有意义；
   * 作废后也不允许再传，但**已存的凭证不清空**：它记录的是当时确实转过账，
   * 批次作废只说明这笔在账上不算数，凭证本身仍需留档备查。
   */
  admin.put('/settlements/:id/vouchers', settle, validateBody(kolSettlementVouchersSchema), asyncHandler(async (req, res) => {
    const b = req.body as KolSettlementVouchersPayload;
    const [rows] = await pool.execute<KolSettlementRow[]>(
      'SELECT * FROM kol_settlements WHERE id = ? LIMIT 1', [req.params.id],
    );
    const current = rows[0];
    if (!current) throw new AppError(BIZ_CODES.RESOURCE_NOT_FOUND);
    if (current.status !== 'CONFIRMED' && current.status !== 'PAID') {
      throw new AppError(BIZ_CODES.ILLEGAL_TRANSITION, '只有「已确认」「已打款」的批次可以上传凭证');
    }
    const before = asJsonArray(current.voucher_urls).length;

    await pool.execute(
      'UPDATE kol_settlements SET voucher_urls = ?, updated_at = ? WHERE id = ?',
      [JSON.stringify(b.voucherUrls), toSqlDateTime(), req.params.id],
    );
    await auditOf(res)?.({
      action: 'KOL_SETTLEMENT_VOUCHER',
      targetType: 'kol_settlement',
      targetId: req.params.id,
      before: { count: before },
      after: { count: b.voucherUrls.length },
    });
    const [fresh] = await pool.execute<KolSettlementRow[]>(
      `SELECT s.*, u.nickname AS paid_by_name FROM kol_settlements s
         LEFT JOIN users u ON u.id = s.paid_by WHERE s.id = ? LIMIT 1`,
      [req.params.id],
    );
    sendOk(res, kolSettlementDtoOf(fresh[0]!));
  }));

  /* ==================================================================
   * CSV 导出
   *
   * 与 /admin/exports 同一套路：返回 data URL 让前端触发保存，不落静态文件。
   * 但这里**自己加 BOM**：Excel 打开不带 BOM 的 UTF-8 CSV 会按本地代码页解码，
   * 中文全是乱码——会员导出那边没有 BOM，是这个新接口刻意补上的差别。
   * ================================================================== */
  admin.post('/exports', read, validateBody(kolExportSchema), asyncHandler(async (req, res) => {
    const identity = getIdentity();
    if (!identity) throw new AppError(BIZ_CODES.UNAUTHORIZED);
    const b = req.body as KolExportPayload;

    let csv = '';
    let rows = 0;

    if (b.target === 'kol_orders') {
      const conds = ['1 = 1'];
      const params: Array<string | number> = [];
      if (b.status) { conds.push('o.status = ?'); params.push(b.status); }
      if (b.type) { conds.push('o.type = ?'); params.push(b.type); }
      if (b.kolId) { conds.push('o.kol_id = ?'); params.push(b.kolId); }
      if (b.dateFrom) { conds.push('o.accept_date >= ?'); params.push(b.dateFrom); }
      if (b.dateTo) { conds.push('o.accept_date <= ?'); params.push(b.dateTo); }
      if (b.keyword) {
        const like = likeOf(b.keyword);
        conds.push(`(o.order_no LIKE ? OR o.title LIKE ? OR o.kol_nickname_snapshot LIKE ? OR o.brand_name_snapshot LIKE ?)`);
        params.push(like, like, like, like);
      }
      const [list] = await pool.execute<RowDataPacket[]>(
        `SELECT o.order_no, o.kol_nickname_snapshot, o.brand_name_snapshot, o.title, o.type, o.status,
                o.platforms, o.gross_amount_cent, o.commission_bps, o.commission_amount_cent,
                o.net_amount_cent, o.accept_date, o.submit_date, o.product_name, o.product_value_cent,
                o.note, o.created_at
           FROM kol_orders o WHERE ${conds.join(' AND ')}
          ORDER BY o.id DESC LIMIT ${EXPORT_MAX_ROWS}`,
        params,
      );
      const cols = [
        '单号', '达人', '品牌', '内容', '类型', '状态', '投放平台', '品牌付(元)', '抽成比例(%)',
        '公司抽成(元)', '应付达人(元)', '接单日', '交稿日', '产品名称', '产品价值(元)', '备注', '创建时间',
      ];
      const lines = [cols.join(',')];
      for (const r of list) {
        lines.push([
          r.order_no,
          r.kol_nickname_snapshot,
          r.brand_name_snapshot,
          r.title,
          kolOrderTypeLabel(String(r.type)),
          labelOf(String(r.status)),
          asJsonArray(r.platforms).map(String).join(' / '),
          yuanOf(r.gross_amount_cent),
          rawBpsText(Number(r.commission_bps ?? 0)),
          yuanOf(r.commission_amount_cent),
          yuanOf(r.net_amount_cent),
          r.accept_date ?? '',
          r.submit_date ?? '',
          r.product_name ?? '',
          r.product_value_cent == null ? '' : yuanOf(r.product_value_cent),
          r.note ?? '',
          fromSqlDateTime(r.created_at as string).toLocaleString('zh-CN', { hour12: false }),
        ].map(csvCell).join(','));
      }
      csv = lines.join('\n');
      rows = list.length;
    } else {
      const conds = ['1 = 1'];
      const params: Array<string | number> = [];
      if (b.status) { conds.push('s.status = ?'); params.push(b.status); }
      if (b.kolId) { conds.push('s.kol_id = ?'); params.push(b.kolId); }
      if (b.dateFrom) { conds.push('s.period_start >= ?'); params.push(b.dateFrom); }
      if (b.dateTo) { conds.push('s.period_end <= ?'); params.push(b.dateTo); }
      if (b.keyword) {
        const like = likeOf(b.keyword);
        conds.push(`(s.settle_no LIKE ? OR s.kol_nickname_snapshot LIKE ?)`);
        params.push(like, like);
      }
      const [list] = await pool.execute<RowDataPacket[]>(
        `SELECT s.settle_no, s.kol_nickname_snapshot, s.period_start, s.period_end, s.order_count,
                s.gross_amount_cent, s.commission_amount_cent, s.net_amount_cent, s.status,
                s.paid_at, s.paid_method, s.paid_ref, u.nickname AS paid_by_name, s.remark, s.created_at
           FROM kol_settlements s LEFT JOIN users u ON u.id = s.paid_by
          WHERE ${conds.join(' AND ')}
          ORDER BY s.id DESC LIMIT ${EXPORT_MAX_ROWS}`,
        params,
      );
      const cols = [
        '批次号', '达人', '期间开始', '期间结束', '单数', '品牌付(元)', '公司抽成(元)', '应付达人(元)',
        '状态', '打款时间', '打款方式', '流水号', '操作人', '备注', '创建时间',
      ];
      const lines = [cols.join(',')];
      for (const r of list) {
        lines.push([
          r.settle_no,
          r.kol_nickname_snapshot,
          r.period_start ?? '',
          r.period_end ?? '',
          r.order_count,
          yuanOf(r.gross_amount_cent),
          yuanOf(r.commission_amount_cent),
          yuanOf(r.net_amount_cent),
          kolSettlementStatusLabel(String(r.status)),
          r.paid_at ? fromSqlDateTime(r.paid_at as string).toLocaleString('zh-CN', { hour12: false }) : '',
          r.paid_method ?? '',
          r.paid_ref ?? '',
          r.paid_by_name ?? '',
          r.remark ?? '',
          fromSqlDateTime(r.created_at as string).toLocaleString('zh-CN', { hour12: false }),
        ].map(csvCell).join(','));
      }
      csv = lines.join('\n');
      rows = list.length;
    }

    const url = `data:text/csv;charset=utf-8;base64,${Buffer.from(`\uFEFF${csv}`, 'utf8').toString('base64')}`;
    await auditOf(res)?.({
      action: 'DATA_EXPORT', targetType: 'kol_export', targetId: b.target,
      after: { rows, target: b.target }, actorId: identity.userId,
    });
    sendOk(res, { url, rows, traceId: getTraceId() });
  }));

  app.use(`${API_BASE_PATH}/admin/kol`, admin);
}
