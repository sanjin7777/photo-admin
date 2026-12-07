/**
 * KOL 商务（独立业务分区）的写入校验。
 *
 * 分成比例刻意收成**万分比整数（0..10000）**而不是 0..1 的小数：
 * 这个数要直接参与真实金额乘法（`gross * bps / 10000`），存浮点会出现
 * `0.30000000000000004` 这类值，落库后在报表里就是一分两分地对不上。
 * （海报旋转角存整数也是同一个理由，见 poster.ts 的注释。）
 */
import { z } from 'zod';
import {
  KOL_ASSET_SALE_STATUSES,
  KOL_COMMISSION_BPS_MAX,
  KOL_ORDER_STATUSES,
  KOL_ORDER_TYPES,
  KOL_PLATFORMS,
  KOL_PROFILE_STATUSES,
  KOL_RECEIPT_STATUSES,
  KOL_SETTLE_MODES,
  KOL_SETTLEMENT_STATUSES,
  KOL_TODO_PRIORITIES,
} from '../enums';
import { compCardLayoutSchema } from './compCard';
import { centSchema, dateRangeSchema, idSchema, pageQuerySchema, reasonSchema } from './common';

/** 万分比：0 = 不抽成（合法配置），10000 = 全抽 */
export const commissionBpsSchema = z
  .number()
  .int('分成比例必须为整数万分比')
  .min(0, '分成比例不能为负')
  .max(KOL_COMMISSION_BPS_MAX, '分成比例不能超过 100%');

const socialLinkSchema = z
  .object({
    platform: z.string().trim().min(1).max(32),
    account: z.string().trim().min(1).max(64),
    url: z.string().trim().max(512).nullable().optional(),
  })
  .strict();

const contactSchema = z
  .object({
    name: z.string().trim().min(1, '对接人姓名必填').max(32),
    phone: z.string().trim().max(32).nullable().optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

/* ---------------- 品牌 ---------------- */

export const kolBrandSchema = z
  .object({
    name: z.string().trim().min(1, '品牌名称必填').max(120),
    industry: z.string().trim().max(60).nullable().optional(),
    contacts: z.array(contactSchema).max(10).default([]),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type KolBrandPayload = z.infer<typeof kolBrandSchema>;

export const kolBrandListQuerySchema = pageQuerySchema.extend({
  keyword: z.string().trim().max(64).optional(),
});
export type KolBrandListQueryInput = z.infer<typeof kolBrandListQuerySchema>;

/* ---------------- 达人档案 ---------------- */

export const kolProfileSchema = z
  .object({
    nickname: z.string().trim().min(1, '达人昵称必填').max(64),
    realName: z.string().trim().max(64).nullable().optional(),
    phone: z.string().trim().max(32).nullable().optional(),
    avatarUrl: z.string().trim().max(512).nullable().optional(),
    /**
     * 达人照片墙（最多 6 张）。
     *
     * 单独存一个数组而不是只留头像，是因为模卡导出要用多张：主图 + 其余几张拼成版式。
     * 头像仍保留（取 photoUrls[0] 作封面），老数据只有 avatarUrl 时按单张处理。
     */
    photoUrls: z.array(z.string().trim().min(1).max(512)).max(6).optional(),

    socials: z.array(socialLinkSchema).max(10).default([]),
    /** null = 未设置；建单时若档案未设置就必须显式填 */
    defaultCommissionBps: commissionBpsSchema.nullable().optional(),
    settleMode: z.enum(KOL_SETTLE_MODES).default('PERSONAL'),
    bankInfo: z.string().trim().max(300).nullable().optional(),
    taxNote: z.string().trim().max(300).nullable().optional(),
    /** 带入来源：从模特库引入时记下来源 id，仅作溯源 */
    modelId: idSchema.nullable().optional(),
    status: z.enum(KOL_PROFILE_STATUSES).default('ACTIVE'),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type KolProfilePayload = z.infer<typeof kolProfileSchema>;

export const kolProfileListQuerySchema = pageQuerySchema.extend({
  keyword: z.string().trim().max(64).optional(),
  status: z.enum(KOL_PROFILE_STATUSES).optional(),
});
export type KolProfileListQueryInput = z.infer<typeof kolProfileListQuerySchema>;

/* ---------------- 商单 ---------------- */

export const kolOrderCreateSchema = z
  .object({
    kolId: idSchema,
    brandId: idSchema,
    title: z.string().trim().min(1, '商单标题必填').max(200),
    type: z.enum(KOL_ORDER_TYPES).default('PAID'),
    platforms: z.array(z.enum(KOL_PLATFORMS)).max(10).default([]),
    deliverable: z.string().trim().max(1000).nullable().optional(),
    grossCent: centSchema,
    /**
     * 不传则取达人档案里的默认值；档案也没设则报错（服务端判定）。
     * 每单可覆盖，落库后即为快照，之后改档案不影响历史单。
     */
    commissionBps: commissionBpsSchema.optional(),
    acceptDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD').nullable().optional(),
    submitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD').nullable().optional(),
    productName: z.string().trim().max(200).nullable().optional(),
    productValueCent: centSchema.nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type KolOrderCreatePayload = z.infer<typeof kolOrderCreateSchema>;

/**
 * 改单：**不允许改归属**（kolId / brandId）。
 * 换达人或换品牌等于换一笔生意，应取消旧单重开新单——
 * 否则结算批次里已经引用的快照会与商单对不上。
 */
export const kolOrderUpdateSchema = kolOrderCreateSchema
  .omit({ kolId: true, brandId: true })
  .partial()
  .strict();
export type KolOrderUpdatePayload = z.infer<typeof kolOrderUpdateSchema>;

export const kolOrderListQuerySchema = pageQuerySchema.extend({
  keyword: z.string().trim().max(64).optional(),
  status: z.enum(KOL_ORDER_STATUSES).optional(),
  type: z.enum(KOL_ORDER_TYPES).optional(),
  kolId: idSchema.optional(),
  brandId: idSchema.optional(),
  /**
   * 生成结算批次时用它捞「已完成且未结算」的单。
   *
   * ⚠️ 不能用 `z.coerce.boolean()`：它把任何非空字符串都转成 true，
   * 于是 `?unsettledOnly=false` 会被当成「只要未结算的」，筛选静默反转。
   * 查询参数只会是 'true' / 'false'，所以显式比对字符串。
   */
  unsettledOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
  ...dateRangeSchema,
});
export type KolOrderListQueryInput = z.infer<typeof kolOrderListQuerySchema>;

/**
 * 商单状态流转：只接受「动作」不接受目标状态。
 * 与摄影会侧 `assertTransition` 的口径一致——目标状态由服务端按迁移表算，
 * 前端传什么目标状态都不作数。
 *
 * `REOPEN`（撤销完成）是唯一往回走的动作：已完成之后内容与金额就锁死了，
 * 真填错必须先把状态退回去，让「改了什么」在审计里留下两次状态变更。
 * 它由服务端额外校验「管理员 + 未进结算批次」，不在 `KOL_ORDER_TRANSITIONS` 里走。
 */
export const kolOrderActionSchema = z
  .object({
    action: z.enum(['DELIVER', 'COMPLETE', 'CANCEL', 'REOPEN']),
    reason: reasonSchema.optional(),
  })
  .strict();
export type KolOrderActionPayload = z.infer<typeof kolOrderActionSchema>;

/**
 * 发布链接：整组替换而不是逐条增删。
 * 前端就是一个动态列表，逐条维护要处理「新增还没 id」「删了要回滚」这些分支；
 * 整组替换在事务里 delete + insert，语义与用户操作一致（所见即所得）。
 */
export const kolOrderLinksSchema = z
  .object({
    links: z
      .array(
        z
          .object({
            platform: z.enum(KOL_PLATFORMS, { message: '请选择平台' }),
            /** 只收 http(s)：`javascript:` 之类的链接贴进后台就等于给自己埋 XSS */
            url: z
              .string()
              .trim()
              .min(1, '链接不能为空')
              .max(512)
              .refine((v) => /^https?:\/\//i.test(v), '链接需以 http:// 或 https:// 开头'),
            note: z.string().trim().max(200).nullable().optional(),
          })
          .strict(),
      )
      .max(20, '一张商单最多记 20 条发布链接'),
  })
  .strict();
export type KolOrderLinksPayload = z.infer<typeof kolOrderLinksSchema>;

/** 转账凭证：只允许同源上传返回的路径或 http(s)，同样挡掉 javascript: */
export const kolSettlementVouchersSchema = z
  .object({
    voucherUrls: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(512)
          .refine((v) => /^(https?:\/\/|\/)/i.test(v), '凭证需为上传得到的图片地址'),
      )
      .max(6, '最多 6 张凭证'),
  })
  .strict();
export type KolSettlementVouchersPayload = z.infer<typeof kolSettlementVouchersSchema>;

/* ---------------- 结算批次 ---------------- */

export const kolSettlementCreateSchema = z
  .object({
    kolId: idSchema,
    periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD'),
    periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD'),
    /** 显式指定要结算的商单；不传则按期间自动捞「已完成且未结算」的单 */
    orderIds: z.array(idSchema).max(500).optional(),
    remark: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type KolSettlementCreatePayload = z.infer<typeof kolSettlementCreateSchema>;

export const kolSettlementActionSchema = z
  .object({
    status: z.enum(KOL_SETTLEMENT_STATUSES),
    paidMethod: z.string().trim().max(32).nullable().optional(),
    paidRef: z.string().trim().max(128).nullable().optional(),
    reason: reasonSchema.optional(),
  })
  .strict();
export type KolSettlementActionPayload = z.infer<typeof kolSettlementActionSchema>;

export const kolSettlementListQuerySchema = pageQuerySchema.extend({
  keyword: z.string().trim().max(64).optional(),
  status: z.enum(KOL_SETTLEMENT_STATUSES).optional(),
  kolId: idSchema.optional(),
});
export type KolSettlementListQueryInput = z.infer<typeof kolSettlementListQuerySchema>;

/* ---------------- Excel 批量导入 ---------------- */

/**
 * 提交导入结果：前端把预览里用户确认过的行原样回传，服务端**重新校验一遍**。
 * 不能只信预览：文件解析与提交之间可能隔了几分钟，期间达人可能被删、商单比例可能被改。
 */
export const kolOrderImportCommitSchema = z
  .object({
    rows: z
      .array(
        z
          .object({
            row: z.number().int().min(2).max(100_000),
            kolId: idSchema,
            brandId: idSchema,
            title: z.string().trim().min(1, '商单标题必填').max(200),
            type: z.enum(KOL_ORDER_TYPES),
            platforms: z.array(z.enum(KOL_PLATFORMS)).max(10).default([]),
            deliverable: z.string().trim().max(1000).nullable().optional(),
            grossCent: centSchema,
            commissionBps: commissionBpsSchema,
            acceptDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
            submitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
            productName: z.string().trim().max(200).nullable().optional(),
            productValueCent: centSchema.nullable().optional(),
            note: z.string().trim().max(1000).nullable().optional(),
          })
          .strict(),
      )
      .min(1, '没有可导入的行')
      .max(500),
  })
  .strict();
export type KolOrderImportCommitPayload = z.infer<typeof kolOrderImportCommitSchema>;

/* ---------------- 模卡模板 ---------------- */

/**
 * 模卡模板：把「版式 + 几个可调项」存起来，导出时不必每次重调。
 *
 * 为什么不直接把模卡做成海报那种自由拖拽：
 * 模卡的信息是「一个人」的固定几行（名字/数据/社交/联系/备注），自由摆放很快会排得比自动版式更丑，
 * 真正需要调的是「图占多大、信息在哪一侧、配色与字号」，所以这里做成**受约束的模板**。
 * 真要自由排版的场景用场次海报（那套区块坐标存库，已是完整设计器）。
 */
export const COMP_CARD_PRESETS = ['CLASSIC', 'MAGAZINE', 'GRID'] as const;
export type CompCardPreset = (typeof COMP_CARD_PRESETS)[number];

export const COMP_CARD_SIDES = ['AUTO', 'LEFT', 'RIGHT', 'TOP', 'BOTTOM'] as const;
export type CompCardSide = (typeof COMP_CARD_SIDES)[number];

/** `#0b0d12` 这类 6 位十六进制；模板里只允许纯色，渐变交给版式自己 */
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, '请填写 #RRGGBB 形式的颜色');

export const compCardTemplateSchema = z
  .object({
    preset: z.enum(COMP_CARD_PRESETS).default('CLASSIC'),
    /** 图片区占比：竖版是高度占比、横版是宽度占比 */
    photoRatio: z.number().min(0.35).max(0.72).default(0.55),
    /** 图片位置；AUTO = 竖版在上、横版在右 */
    photoSide: z.enum(COMP_CARD_SIDES).default('AUTO'),
    align: z.enum(['LEFT', 'CENTER']).default('LEFT'),
    background: hexColorSchema.nullable().default(null),
    accent: hexColorSchema.nullable().default(null),
    showBrand: z.boolean().default(true),
    showStats: z.boolean().default(true),
    showSocials: z.boolean().default(true),
    showContact: z.boolean().default(true),
    showNote: z.boolean().default(true),
    /** 经典版竖图右下角叠几张缩略图（0 即不叠） */
    thumbCount: z.number().int().min(0).max(3).default(3),
    /**
     * 自己排版（设计器画出来的版式），竖版与横版各存一份。
     *
     * 存在模板里而不是按达人各存一套：模卡是**对外统一物料**，
     * 品牌方看到的版式应当一致；个别场合要改，导出弹窗里临时调即可。
     */
    layouts: z
      .object({
        portrait: compCardLayoutSchema.nullable(),
        landscape: compCardLayoutSchema.nullable(),
      })
      .default({ portrait: null, landscape: null }),
  })
  .strict();

export type CompCardTemplatePayload = z.infer<typeof compCardTemplateSchema>;

/* ---------------- 导出 ---------------- */

export const KOL_EXPORT_TARGETS = ['kol_orders', 'kol_settlements'] as const;
export type KolExportTarget = (typeof KOL_EXPORT_TARGETS)[number];

export const kolExportSchema = z
  .object({
    target: z.enum(KOL_EXPORT_TARGETS),
    /** 导出沿用列表页的筛选，避免「看着筛了却导了全部」 */
    keyword: z.string().trim().max(64).optional(),
    status: z.string().trim().max(32).optional(),
    type: z.enum(KOL_ORDER_TYPES).optional(),
    kolId: idSchema.optional(),
    dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .strict();
export type KolExportPayload = z.infer<typeof kolExportSchema>;

/* ---------------- 商单模板 ---------------- */

/**
 * 模板只收「可复用字段」：达人、品牌、状态、日期都不在里面。
 *
 * 一旦模板能存达人/品牌，一键创建就会把上一条的归属带过来，
 * 而运营用它正是因为「只复用投放方式，人和品牌每次都不一样」。
 */
export const kolOrderTemplateSchema = z
  .object({
    name: z.string().trim().min(1, '模板名称必填').max(40),
    title: z.string().trim().min(1, '商单标题必填').max(80),
    type: z.enum(KOL_ORDER_TYPES).default('PAID'),
    platforms: z.array(z.enum(KOL_PLATFORMS)).max(6).default([]),
    grossCent: centSchema,
    /** null = 用所选达人的默认比例 */
    commissionBps: commissionBpsSchema.nullable().optional(),
    deliverable: z.string().trim().max(1000).nullable().optional(),
    productName: z.string().trim().max(80).nullable().optional(),
    productValueCent: centSchema.nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type KolOrderTemplatePayload = z.infer<typeof kolOrderTemplateSchema>;

export const kolOrderTemplateListQuerySchema = pageQuerySchema
  .extend({
    keyword: z.string().trim().max(64).optional(),
  })
  .strict();

export type KolOrderTemplateListQueryInput = z.infer<typeof kolOrderTemplateListQuerySchema>;

/* ---------------- 沟通记录 ---------------- */

export const kolOrderCommentSchema = z
  .object({
    content: z.string().trim().min(1, '请填写沟通内容').max(1000, '单条沟通记录最多 1000 字'),
  })
  .strict();

export type KolOrderCommentPayload = z.infer<typeof kolOrderCommentSchema>;

/** 沟通记录分页：只有 page/pageSize，没有筛选维度 */
export const kolOrderCommentListQuerySchema = pageQuerySchema.strict();

export type KolOrderCommentListQueryInput = z.infer<typeof kolOrderCommentListQuerySchema>;

/* ---------------- 付费推广 ---------------- */

export const kolPaidPromotionSchema = z
  .object({
    platform: z.enum(KOL_PLATFORMS),
    amountCent: centSchema,
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

export type KolPaidPromotionPayload = z.infer<typeof kolPaidPromotionSchema>;

/* ---------------- 品牌回款 ---------------- */

/**
 * 回款登记。
 *
 * `receivedCent` 只在 PARTIAL 时必填（部分到账），其余状态由服务端按应收补齐：
 * RECEIVED 记全额、WAIVED 记 0、PENDING 也记 0。让前端手填「已收齐多少钱」
 * 没有任何意义，填错还会让「未收金额」变成负数。
 */
export const kolReceiptSettleSchema = z
  .object({
    status: z.enum(KOL_RECEIPT_STATUSES),
    receivedCent: centSchema.nullable().optional(),
    receivedAt: z.string().trim().max(32).nullable().optional(),
    receivedMethod: z.string().trim().max(32).nullable().optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.status === 'PARTIAL' && (value.receivedCent == null || value.receivedCent <= 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['receivedCent'],
        message: '部分回款必须填写已收金额',
      });
    }
  });

export type KolReceiptSettlePayload = z.infer<typeof kolReceiptSettleSchema>;

export type KolReceiptListQueryInput = z.infer<typeof kolReceiptListQuerySchema>;

export const kolReceiptListQuerySchema = pageQuerySchema
  .extend({
    keyword: z.string().trim().max(64).optional(),
    status: z.enum(KOL_RECEIPT_STATUSES).optional(),
    brandId: idSchema.optional(),
    dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .strict();

/* ---------------- 待办与日程 ---------------- */

const daySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD');

export const kolTodoSchema = z
  .object({
    content: z.string().trim().min(1, '待办内容必填').max(200),
    priority: z.enum(KOL_TODO_PRIORITIES).default('MEDIUM'),
    category: z.string().trim().max(20).default('其他'),
    dueDate: daySchema,
    orderId: idSchema.nullable().optional(),
    brandId: idSchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type KolTodoPayload = z.infer<typeof kolTodoSchema>;

export const kolTodoUpdateSchema = kolTodoSchema
  .partial()
  .extend({
    completed: z.boolean().optional(),
  })
  .strict();

export type KolTodoUpdatePayload = z.infer<typeof kolTodoUpdateSchema>;

export const kolTodoListQuerySchema = pageQuerySchema
  .extend({
    keyword: z.string().trim().max(64).optional(),
    priority: z.enum(KOL_TODO_PRIORITIES).optional(),
    category: z.string().trim().max(20).optional(),
    completed: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .optional()
      .transform((v) => (v == null ? undefined : v === true || v === 'true')),
    dateFrom: daySchema.optional(),
    dateTo: daySchema.optional(),
  })
  .strict();

export const kolCalendarQuerySchema = z
  .object({
    month: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}$/, '月份格式应为 YYYY-MM')
      .optional(),
  })
  .strict();

/* ---------------- 资产库 ---------------- */

export const kolAssetSchema = z
  .object({
    productName: z.string().trim().min(1, '产品名称必填').max(80),
    productValueCent: centSchema,
    imageUrls: z.array(z.string().trim().min(1).max(512)).max(6).default([]),
    /** 关联商单：手建的资产可以不带 */
    orderId: idSchema.nullable().optional(),
    saleStatus: z.enum(KOL_ASSET_SALE_STATUSES).default('KEEP'),
    soldAmountCent: centSchema.optional(),
    soldDate: daySchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.saleStatus === 'SOLD') {
      if (value.soldAmountCent == null) {
        ctx.addIssue({ code: 'custom', path: ['soldAmountCent'], message: '已售资产要填卖出金额' });
      }
      if (!value.soldDate) {
        ctx.addIssue({ code: 'custom', path: ['soldDate'], message: '已售资产要填卖出日期' });
      }
    }
  });

export type KolAssetPayload = z.infer<typeof kolAssetSchema>;

export const kolAssetListQuerySchema = pageQuerySchema
  .extend({
    keyword: z.string().trim().max(64).optional(),
    saleStatus: z.enum(KOL_ASSET_SALE_STATUSES).optional(),
    brandId: idSchema.optional(),
  })
  .strict();

/* ---------------- 数据统计 ---------------- */

export const kolAnalyticsQuerySchema = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    brandId: idSchema.optional(),
    kolId: idSchema.optional(),
  })
  .strict();

/* ---------------- 派生输入类型（服务端 validateQuery 用） ---------------- */

export type KolTodoListQueryInput = z.infer<typeof kolTodoListQuerySchema>;
export type KolAssetListQueryInput = z.infer<typeof kolAssetListQuerySchema>;

/**
 * 资产更新：全部可选，且不带 `superRefine`。
 *
 * 局部更新不能复用创建用的 schema —— 那份要求「SOLD 时必须给卖价与日期」，
 * 而「只改个备注」的请求里根本没有 saleStatus，`partial()` 也救不了 ZodEffects。
 */
export const kolAssetUpdateSchema = z
  .object({
    productName: z.string().trim().min(1).max(80).optional(),
    productValueCent: centSchema.optional(),
    imageUrls: z.array(z.string().trim().min(1).max(512)).max(6).optional(),
    saleStatus: z.enum(KOL_ASSET_SALE_STATUSES).optional(),
    soldAmountCent: centSchema.optional(),
    soldDate: daySchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type KolAssetUpdatePayload = z.infer<typeof kolAssetUpdateSchema>;
