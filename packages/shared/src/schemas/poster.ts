/**
 * 海报版式（低代码设计器）数据契约。
 *
 * 背景：海报原本是写死的三段式（左图 + 右侧小卡 + 下方文案），
 * 「哪块放哪、要不要显示、字号多大」任何一点改动都得改代码。
 * 这里把海报拆成一组**可拖拽的区块**：坐标与尺寸直接使用 1080×1620 画布像素，
 * 后台设计器只负责改这份 JSON，渲染器按 z 顺序逐块绘制。
 *
 * 区块坐标允许少量负值（做出血/贴边效果），但整体不应大幅超出画布；
 * 服务端只做形状校验（类型 / 范围 / 数量），「好不好看」由设计器里的人判断。
 */
import { z } from 'zod';

/** 画布尺寸：与导出 PNG 完全一致，设计器里 1px 就是 1px */
export const POSTER_CANVAS = { width: 1080, height: 1620 } as const;

/**
 * 区块类型。
 *
 * 带数据的区块（stage / wardrobe / venue / qr / title …）内容来自场次本身，
 * 设计器只决定位置与显隐；`text` 是唯一的纯自定义区块。
 */
export const POSTER_BLOCKS = [
  'stage',
  'stage2',
  'brand',
  'title',
  'intro',
  'sessions',
  'prices',
  'wardrobe',
  'wardrobe2',
  'venue',
  'qr',
  'qrSite',
  'footer',
  'text',
  'divider',
] as const;

export const posterBlockTypeSchema = z.enum(POSTER_BLOCKS);
export type PosterBlockType = (typeof POSTER_BLOCKS)[number];

/** 区块的中文名与说明：设计器面板直接使用，避免两处维护 */
export const POSTER_BLOCK_META: Readonly<
  Record<PosterBlockType, { label: string; hint: string; custom?: boolean }>
> = {
  stage: { label: '主模特图', hint: '首位模特的照片，按裁剪/完整两种方式铺进区块' },
  stage2: { label: '第二模特图', hint: '双模特场次的第二位模特，单模特时自动跳过' },
  brand: { label: '品牌标题', hint: '左上角站点名，未配置时用内置默认文案' },
  title: { label: '活动标题', hint: '自动缩放字号，优先在 · 、／ 等分隔符处断行' },
  intro: { label: '副标题 / 场地', hint: '副标题 + 「模特 · 场地 · 场景」一行' },
  sessions: { label: '场次安排', hint: '时段双列排布；高度不足时行高自动压缩，仍放不下会提示缺几场并可一键拉高' },
  prices: { label: '价格三档', hint: '活动价 / VIP 价 / SVIP 价' },
  wardrobe: { label: '当日服装图', hint: '报名关键信息，默认完整显示不裁切' },
  wardrobe2: { label: '第二模特服装', hint: '双模特场次的第二位模特穿什么；单模特时自动跳过' },
  venue: { label: '场地照片', hint: '场地实拍图' },
  qr: { label: '客服二维码', hint: '扫码添加客服，未配置时画虚线占位' },
  qrSite: { label: '网站二维码', hint: '扫码进站报名；默认隐藏，需要时在设计器里打开' },
  footer: { label: '页脚', hint: '底部一句行动号召' },
  text: { label: '自定义文字', hint: '任意文案，可调字号、颜色与对齐', custom: true },
  divider: { label: '分隔线', hint: '细线 + 一小段主题色强调' },
};

/** 坐标与尺寸允许的范围：够做贴边与出血，又不至于把内容丢到画布外找不回来 */
const COORD = z.number().int().min(-400).max(2600);
const SIZE_W = z.number().int().min(24).max(2160);
const SIZE_H = z.number().int().min(8).max(3240);

export const posterBlockSchema = z
  .object({
    /** 区块实例 id：同类区块可能被复制多份，必须唯一 */
    id: z.string().trim().min(1).max(40),
    type: posterBlockTypeSchema,
    x: COORD,
    y: COORD,
    w: SIZE_W,
    h: SIZE_H,
    /** 关掉即不绘制，但保留位置配置，方便随时恢复 */
    visible: z.boolean().default(true),
    /** 叠放顺序：数字小的先画（在底层） */
    z: z.number().int().min(0).max(99).default(10),
    /** 覆盖区块内置文案（title/intro/footer/text 有效） */
    text: z.string().max(120).nullable().default(null),
    /** 覆盖区块内置字号 */
    fontSize: z.number().int().min(10).max(160).nullable().default(null),
    align: z.enum(['left', 'center', 'right']).nullable().default(null),
    /** 十六进制或 rgba 颜色；留空用区块默认配色 */
    color: z.string().trim().max(24).nullable().default(null),
    /** 覆盖图片源（wardrobe / venue / stage / stage2 / qr 有效） */
    imageUrl: z.string().trim().max(512).nullable().default(null),
    /**
     * 该区块对应第几位模特（从 0 开始）。
     *
     * 双模特场次里两位穿的衣服不同，服装图必须绑定到具体模特；
     * `stage` / `stage2` / `wardrobe` 都按它取 `event.modelSlots[i]`
     * 的照片与服装，因此「给第二位模特再加一块服装」只是多一个 modelIndex=1 的区块。
     */
    modelIndex: z.number().int().min(0).max(19).default(0),
    /** 图片填充方式：cover 裁切铺满，contain 完整显示留白 */
    fit: z.enum(['cover', 'contain']).nullable().default(null),

    /* ---------------- 排版：旋转与文字度量 ---------------- */

    /**
     * 旋转角度（度，顺时针为正，围绕区块中心）。
     *
     * 为什么是整数而不是浮点：设计器里用方向键调、用滑杆拉，
     * 浮点会存进 JSON 里出现 12.000000000000002 这种值，
     * 既难读也难在导出/导入之间保持稳定。
     */
    rotation: z.number().int().min(-180).max(180).default(0),
    /**
     * 字重：只给三档。
     *
     * 中文黑体在浏览器里能明显分辨的就是这三档（细/中/特粗），
     * 再多档位要么是同一条字形加粗看不出差别，要么在部分系统上回退成同一档。
     */
    fontWeight: z.union([z.literal(400), z.literal(600), z.literal(800)]).nullable().default(null),
    /** 字间距（px）：负值收紧、正值撑开；留空按渲染器默认 */
    letterSpacing: z.number().int().min(-6).max(24).nullable().default(null),
    /**
     * 行高（字号百分比，134 即 1.34 倍）。
     *
     * 存百分比而不是 px：改字号时行距应该等比跟着变，
     * 存 px 的话把字号从 40 调到 60 会把多行文字挤成一坨。
     */
    lineHeightPct: z.number().int().min(80).max(260).nullable().default(null),

    /* ---------------- 文字效果 ---------------- */

    /** 文字投影开关：花哨背景上开着更易读，纯色底上关掉更干净 */
    shadow: z.boolean().default(true),
    /** 描边色：与 strokeWidth 配合，做出「描边字」效果 */
    strokeColor: z.string().trim().max(24).nullable().default(null),
    /** 描边宽度（px）；0 表示不描边 */
    strokeWidth: z.number().int().min(0).max(12).default(0),
    /**
     * 文字底板（像「支持代拍」那种胶囊底）。
     *
     * 与 color 分开存：color 是字色，bgColor 是底色，
     * 两者都要能单独关掉——只给其中一个时另一种保持默认才有意义。
     */
    bgColor: z.string().trim().max(24).nullable().default(null),

    /**
     * 锁定：位置与尺寸不再响应拖拽/缩放，防止排版定型后被误拖。
     *
     * 仍然可选中（否则没法解锁），只是框线隐藏、不可拖动。
     */
    locked: z.boolean().default(false),
  })
  .strict();

export type PosterBlockDto = z.infer<typeof posterBlockSchema>;

/* ---------------- 配色主题 ---------------- */

/**
 * 海报配色。
 *
 * 只存三个色：底色 / 主色（强调色）/ 正文色。次要文字、价格档位、
 * 图片蒙层与描边全部由渲染器从这三个色**派生**——否则每加一套配色
 * 都要手填十几个色值，且很容易出现「浅色底 + 白字」这种看不见的组合。
 *
 * 旧版式没有 theme 字段（schema 填 null），渲染时回退到「曜黑」，
 * 与主题功能上线前的观感完全一致。
 */
export const posterThemeSchema = z
  .object({
    /** 画布底色：区块之间的缝隙露出这层 */
    bg: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, '底色须为 6 位十六进制，如 #080a0e'),
    /** 主色（强调色）：品牌竖条 / 分隔线 / VIP 价 / 人数比 / 图片角标 */
    accent: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, '主色须为 6 位十六进制，如 #f43f5e'),
    /** 正文色：标题与时段名；浅色底请选深色，否则看不清 */
    text: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, '正文色须为 6 位十六进制，如 #ffffff'),
  })
  .strict();

export type PosterThemeDto = z.infer<typeof posterThemeSchema>;

export const POSTER_THEMES = [
  'midnight',
  'ink',
  'porcelain',
  'forest',
  'violet',
  'ocean',
] as const;

export type PosterThemeKey = (typeof POSTER_THEMES)[number];

/** 预设配色：设计器色卡直接用，避免两处维护色值 */
export const POSTER_THEME_PRESETS: Readonly<
  Record<PosterThemeKey, { label: string; hint: string } & PosterThemeDto>
> = {
  midnight: {
    label: '曜黑玫红',
    hint: '默认配色，深色底 + 玫红强调，与站内品牌色一致',
    bg: '#080a0e',
    accent: '#f43f5e',
    text: '#ffffff',
  },
  ink: {
    label: '墨金',
    hint: '暖黑底 + 金色强调，适合质感与高级感场次',
    bg: '#0c0a09',
    accent: '#d4a537',
    text: '#faf7f0',
  },
  porcelain: {
    label: '素白朱砂',
    hint: '浅色底 + 朱砂强调，清爽明亮，适合白天外景',
    bg: '#f6f4ef',
    accent: '#dc2626',
    text: '#1c1917',
  },
  forest: {
    label: '森野',
    hint: '深绿底 + 嫩绿强调，适合自然光与户外主题',
    bg: '#071310',
    accent: '#34d399',
    text: '#f0fdf4',
  },
  violet: {
    label: '夜紫',
    hint: '紫黑底 + 亮紫强调，适合夜场与赛博主题',
    bg: '#0d0a1a',
    accent: '#a78bfa',
    text: '#f5f3ff',
  },
  ocean: {
    label: '海蓝',
    hint: '深蓝底 + 天蓝强调，冷静克制，适合棚拍科技景',
    bg: '#061019',
    accent: '#38bdf8',
    text: '#f0f9ff',
  },
};

/** 取某套预设配色（返回独立副本，可安全改） */
export function posterThemeOf(key: PosterThemeKey): PosterThemeDto {
  const t = POSTER_THEME_PRESETS[key] ?? POSTER_THEME_PRESETS.midnight;
  return { bg: t.bg, accent: t.accent, text: t.text };
}

/** 未指定主题时的回退：与主题功能上线前的观感一致 */
export const DEFAULT_POSTER_THEME: PosterThemeDto = posterThemeOf('midnight');

export const posterLayoutSchema = z
  .object({
    /** 版式版本：将来若坐标体系变化，用它做迁移判定 */
    version: z.literal(1).default(1),
    /** 配色主题；null / 缺省 = 曜黑（旧版式无此字段也能正常解析） */
    theme: posterThemeSchema.nullable().default(null),
    blocks: z.array(posterBlockSchema).min(1).max(40),
  })
  .strict();

export type PosterLayoutDto = z.infer<typeof posterLayoutSchema>;
/** 校验前的形态：字段可省略，由 schema 填默认值 */
export type PosterLayoutInput = z.input<typeof posterLayoutSchema>;

/* ---------------- 预设版式 ---------------- */

/** 造一个字段齐全的区块，避免每处预设都手写十几个 null */
function mk(
  type: PosterBlockType,
  x: number,
  y: number,
  w: number,
  h: number,
  extra: Partial<PosterBlockDto> = {},
): PosterBlockDto {
  return {
    id: type,
    type,
    x,
    y,
    w,
    h,
    visible: true,
    z: 10,
    text: null,
    fontSize: null,
    align: null,
    color: null,
    imageUrl: null,
    fit: null,
    modelIndex: 0,
    rotation: 0,
    fontWeight: null,
    letterSpacing: null,
    lineHeightPct: null,
    shadow: true,
    strokeColor: null,
    strokeWidth: 0,
    bgColor: null,
    locked: false,
    ...extra,
  };
}

/**
 * 经典版：左侧主图，右上服装 + 右下场地，下方文案区。
 *
 * 注意 `stage` 用 contain —— 模特图完整展示不裁切是这个版式的核心要求；
 * 服装卡同样 contain，因为「穿什么」比「构图好看」重要。
 *
 * 文案区纵向节奏（每一项都留了余量，避免区块互相压）：
 *   900–1090 标题（两行，字号自适应）
 *   1100–1170 副标题 / 场地（两行：副标题 28px + 明细 24px）
 *   1184–1192 分隔线
 *   1204–1396 场次
 *   1412–1508 价格
 *   1548–1592 页脚
 */
const CLASSIC: PosterLayoutDto = {
  version: 1,
  theme: null,
  blocks: [
    mk('stage', 0, 0, 672, 860, { z: 0, fit: 'contain', modelIndex: 0 }),
    mk('wardrobe', 672, 72, 336, 420, { z: 5, fit: 'contain', modelIndex: 0 }),
    // 第二位模特的服装：与第一位的卡片并排，双模特场次两张都要看得见
    mk('wardrobe2', 672, 508, 336, 356, { z: 5, fit: 'contain', modelIndex: 1 }),
    mk('venue', 672, 884, 336, 220, { z: 5, fit: 'contain' }),
    mk('title', 72, 900, 528, 180),
    mk('intro', 72, 1092, 528, 78),
    mk('divider', 72, 1184, 528, 8, { z: 6 }),
    mk('sessions', 72, 1204, 528, 192),
    mk('prices', 72, 1412, 528, 96),
    mk('footer', 72, 1548, 700, 44),
    mk('brand', 72, 72, 560, 60, { z: 12 }),
    mk('qr', 744, 1270, 264, 318, { z: 12 }),
    // 网站二维码默认隐藏（2026-11-11）：需要时在设计器里打开，或改这里 visible: true
    mk('qrSite', 744, 924, 264, 318, { z: 12, visible: false }),
  ],
};

/** 双人版：两张模特图并置，服装/场地挪到文案区右侧竖排 */
const DUO: PosterLayoutDto = {
  version: 1,
  theme: null,
  blocks: [
    mk('stage', 0, 0, 540, 820, { z: 0, fit: 'cover', modelIndex: 0 }),
    mk('stage2', 540, 0, 540, 820, { z: 1, fit: 'cover', modelIndex: 1 }),
    // 两位模特各一份服装，纵向排列（并排太窄，角标会挤到看不清是谁的）
    mk('wardrobe', 672, 840, 336, 150, { z: 5, fit: 'contain', modelIndex: 0 }),
    mk('wardrobe2', 672, 998, 336, 150, { z: 5, fit: 'contain', modelIndex: 1 }),
    mk('venue', 672, 1156, 336, 110, { z: 5, fit: 'contain' }),
    mk('title', 72, 880, 540, 180),
    mk('intro', 72, 1072, 540, 78),
    mk('divider', 72, 1164, 540, 8, { z: 6 }),
    /**
     * 场次区块高度 192（原 160）：三场需要两行 × 40px + 标题 40px = 120px，
     * 160 只够两行却算成「只能画 2 个时段」，第三场会被丢掉（用户 2026-11-17 实测）。
     * 与经典版同为 192，四场也能完整排下。
     */
    mk('sessions', 72, 1184, 540, 192),
    mk('prices', 72, 1392, 540, 96),
    mk('footer', 72, 1548, 640, 44),
    mk('brand', 72, 72, 760, 60, { z: 12 }),
    mk('qr', 744, 1270, 264, 318, { z: 12 }),
    mk('qrSite', 744, 924, 264, 318, { z: 12, visible: false }),
  ],
};

/** 通栏版：主视觉整幅铺满顶部，文案更紧凑 */
const COMPACT: PosterLayoutDto = {
  version: 1,
  theme: null,
  blocks: [
    mk('stage', 0, 0, 1080, 880, { z: 0, fit: 'cover' }),
    mk('title', 72, 900, 660, 180),
    mk('intro', 72, 1092, 660, 78),
    mk('divider', 72, 1184, 660, 8, { z: 6 }),
    // 192 与另两套一致：三/四场都能完整排下，价格顺移到 1408（页脚 1548 前留足间距）
    mk('sessions', 72, 1204, 660, 192),
    mk('prices', 72, 1408, 660, 96),
    mk('wardrobe', 672, 900, 336, 190, { z: 5, fit: 'cover' }),
    mk('venue', 672, 1106, 336, 140, { z: 5, fit: 'cover' }),
    mk('footer', 72, 1548, 640, 44),
    mk('brand', 72, 72, 760, 60, { z: 12 }),
    mk('qr', 744, 1270, 264, 318, { z: 12 }),
    mk('qrSite', 744, 924, 264, 318, { z: 12, visible: false }),
  ],
};

const PRESETS: Readonly<Record<'classic' | 'duo' | 'compact', PosterLayoutDto>> = {
  classic: CLASSIC,
  duo: DUO,
  compact: COMPACT,
};

export type PosterPresetKey = keyof typeof PRESETS;

/**
 * 深拷贝：设计器会就地改区块，必须给每个调用方一份独立副本。
 *
 * 刻意**保留当前主题**：换版式（经典 / 双人 / 通栏）是换排版，
 * 不该把用户已经选好的配色一并冲掉。
 */
export function posterPresetOf(key: PosterPresetKey, theme: PosterThemeDto | null = null): PosterLayoutDto {
  const preset = PRESETS[key] ?? CLASSIC;
  return {
    version: 1,
    theme: theme ? { ...theme } : null,
    blocks: preset.blocks.map((b) => ({ ...b })),
  };
}

/**
 * 新增自定义文字区块时的初始值：放在文案区中部，样式克制。
 *
 * `color` 留 null = 跟随主题正文色。以前写死 '#ffffff'，
 * 切到浅色配色后这段字就变成白底白字，看不见。
 */
export function newTextBlock(id: string): PosterBlockDto {
  return mk('text', 72, 1330, 528, 48, {
    id,
    z: 20,
    text: '在这里写一句宣传语',
    fontSize: 30,
    align: 'left',
    color: null,
  });
}

/* ==================================================================== */
/*                        导出尺寸与横竖版                                */
/* ==================================================================== */

export type PosterOrientation = 'portrait' | 'landscape';

export interface PosterSizeDef {
  key: string;
  label: string;
  width: number;
  height: number;
  orientation: PosterOrientation;
  /** 一句话说明用在哪，设计器尺寸下拉里直接显示 */
  hint: string;
}

/**
 * 可导出的尺寸。
 *
 * 竖版三种都**共用同一份 1080×1620 版式**，渲染时按比例缩放——
 * 这样历史自定义版式（按 1080×1620 存的）不用迁移，也不会因为
 * 换尺寸把用户手调的位置打乱。
 *
 * 横版不复用竖版：竖版是「上图下文」的纵向叙事，直接压扁到 16:9
 * 会被挤成一条缝。横版另有一套横向版式（见 `landscapeLayoutOf`），
 * 所以这里只有一个 1920×1080。
 */
export const POSTER_SIZES: readonly PosterSizeDef[] = [
  {
    key: 'PORTRAIT',
    label: '竖版 2:3（1080×1620）',
    width: 1080,
    height: 1620,
    orientation: 'portrait',
    hint: '默认尺寸，微信/小红书竖屏图',
  },
  {
    key: 'PORTRAIT_4_5',
    label: '竖版 4:5（1080×1350）',
    width: 1080,
    height: 1350,
    orientation: 'portrait',
    hint: '小红书信息流推荐比例',
  },
  {
    key: 'SQUARE',
    label: '方版 1:1（1080×1080）',
    width: 1080,
    height: 1080,
    orientation: 'portrait',
    hint: '朋友圈/群聊单图',
  },
  {
    key: 'LANDSCAPE',
    label: '横版 16:9（1920×1080）',
    width: 1920,
    height: 1080,
    orientation: 'landscape',
    hint: '公众号头图、投影与横屏展示',
  },
];

export type PosterSizeKey = (typeof POSTER_SIZES)[number]['key'];

/** 未知 key 一律回落竖版 2:3（宁可导出常规尺寸，也不要抛错挡住导出） */
export function posterSizeOf(key: string | null | undefined): PosterSizeDef {
  return POSTER_SIZES.find((s) => s.key === key) ?? POSTER_SIZES[0]!;
}

/**
 * 把 1080×1620 坐标空间的版式等比映射到目标画布。
 *
 * 旋转角度、行高百分比、字重这些「无量纲」属性原样保留；
 * 字号与描边按**较小**的那个缩放比缩，非等比时不会把描边拉成椭圆，
 * 也不会让方图里的文字比竖图明显大一号。
 */
export function scaledLayoutOf(layout: PosterLayoutDto, width: number, height: number): PosterLayoutDto {
  const sx = width / POSTER_CANVAS.width;
  const sy = height / POSTER_CANVAS.height;
  const s = Math.min(sx, sy);
  return {
    version: 1,
    theme: layout.theme ? { ...layout.theme } : null,
    blocks: layout.blocks.map((b) => ({
      ...b,
      x: Math.round(b.x * sx),
      y: Math.round(b.y * sy),
      w: Math.round(b.w * sx),
      h: Math.round(b.h * sy),
      fontSize: b.fontSize == null ? null : Math.max(10, Math.round(b.fontSize * s)),
      strokeWidth: b.strokeWidth ? Math.max(1, Math.round(b.strokeWidth * s)) : 0,
      letterSpacing: b.letterSpacing == null ? null : Math.round(b.letterSpacing * s),
    })),
  };
}

/** 横版画布尺寸：与 `POSTER_SIZES` 里 LANDSCAPE 一致，两处必须同口径 */
export const POSTER_LANDSCAPE_CANVAS = { width: 1920, height: 1080 } as const;

/**
 * 横版版式：左半「图片墙」+ 右半「信息栏」。
 *
 * 为什么不把竖版压扁：竖版主图是 672×860 的 3:4 竖构图，压进 16:9
 * 会被裁成一条横带，模特的脸基本没了。横版改成左侧并排两列
 * （双模特场次正好一人一列），图片保持接近 3:4，右侧竖向堆文案。
 *
 * 每个区块的文案、颜色、字号覆盖、显隐状态都从原版式继承，
 * 只换几何位置——用户在竖版里改过的字不会因为切横版丢掉。
 */
export function landscapeLayoutOf(layout: PosterLayoutDto): PosterLayoutDto {
  const geo: Record<string, [number, number, number, number]> = {
    stage: [0, 0, 660, 862],
    stage2: [660, 0, 660, 862],
    wardrobe: [0, 870, 320, 204],
    wardrobe2: [328, 870, 320, 204],
    venue: [656, 870, 320, 204],
    brand: [1360, 44, 500, 56],
    title: [1360, 124, 500, 200],
    intro: [1360, 336, 500, 88],
    divider: [1360, 436, 500, 8],
    sessions: [1360, 462, 500, 236],
    prices: [1360, 712, 500, 104],
    footer: [1360, 828, 500, 40],
    // 两张二维码在横版里并排放在右下：卡片不能太小，否则「未配置二维码」
    // 那两行提示会溢到相邻卡片上（竖版宽 168，这里给 150 已经接近下限）
    qr: [1352, 868, 150, 190],
    qrSite: [1522, 868, 150, 190],
  };

  /** 自定义文字块没有固定槽位：按顺序排在右下角那块预留区里 */
  const textArea = { x: 1640, y: 896, w: 240, h: 150 };
  let textIndex = 0;

  const blocks = layout.blocks.map((b) => {
    const box = geo[b.type];
    if (box) {
      return { ...b, x: box[0], y: box[1], w: box[2], h: box[3] };
    }
    // text / 其它未知类型：竖着排在预留区，溢出就截断（渲染器本来也会裁剪）
    const y = textArea.y + textIndex * 52;
    textIndex += 1;
    return {
      ...b,
      x: textArea.x,
      y,
      w: textArea.w,
      h: Math.min(textArea.h, 48),
      fontSize: b.fontSize == null ? 24 : Math.min(b.fontSize, 32),
    };
  });

  return {
    version: 1,
    theme: layout.theme ? { ...layout.theme } : null,
    blocks,
  };
}

/**
 * 给新加的区块一个不冲突的 id。
 * 同类区块第一次沿用类型名（`stage`），之后递增（`stage-2`）。
 */
export function nextBlockId(layout: PosterLayoutDto, type: PosterBlockType): string {
  const used = new Set(layout.blocks.map((b) => b.id));
  if (!used.has(type)) return type;
  let n = 2;
  while (used.has(`${type}-${n}`)) n += 1;
  return `${type}-${n}`;
}
