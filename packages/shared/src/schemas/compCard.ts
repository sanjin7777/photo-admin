/**
 * 模卡「自定义版式」数据契约。
 *
 * 为什么不让模卡直接复用海报那套 `posterLayoutSchema`：
 * 海报的区块类型（场次安排 / 价格三档 / 场地照片 / 二维码 …）全是从**场次**取数据，
 * 模卡的数据源是**达人档案**，两边一套枚举会让每个渲染分支都要先判「这是海报还是模卡」。
 * 这里刻意另立一份结构几乎相同的契约——形状一致（都是「一堆绝对坐标区块」），
 * 语义各自独立，日后模卡加字段（比如作品集编号）也不会污染海报。
 *
 * 画布坐标同样是导出像素：竖版 1080×1620、横版 1920×1080，1px 就是 1px。
 */
import { z } from 'zod';
import { posterThemeSchema, type PosterThemeDto } from './poster';

/** 竖版设计画布：与海报同尺寸，方便沿用同一套缩放与导出逻辑 */
export const COMP_CARD_CANVAS = { width: 1080, height: 1620 } as const;
/** 横版设计画布：16:9，与导出尺寸一致 */
export const COMP_CARD_LANDSCAPE_CANVAS = { width: 1920, height: 1080 } as const;

export const COMP_CARD_ORIENTATIONS = ['portrait', 'landscape'] as const;
export type CompCardOrientation = (typeof COMP_CARD_ORIENTATIONS)[number];

/**
 * 区块类型。
 *
 * 带数据的区块内容来自达人档案（照片 / 昵称 / 身高三围 / 社交账号 …），
 * `text` 是唯一的纯自定义文案块，`divider` 是装饰线。
 */
export const COMP_CARD_BLOCKS = [
  'photo',
  'thumbs',
  'brand',
  'name',
  'stats',
  'social',
  'contact',
  'note',
  'text',
  'divider',
] as const;

export const compCardBlockTypeSchema = z.enum(COMP_CARD_BLOCKS);
export type CompCardBlockType = (typeof COMP_CARD_BLOCKS)[number];

/** 区块中文名与说明：设计器调色板直接使用，避免两处维护 */
export const COMP_CARD_BLOCK_META: Readonly<
  Record<CompCardBlockType, { label: string; hint: string }>
> = {
  photo: { label: '主照片', hint: '档案里的第一张照片，按填充方式铺满区块' },
  thumbs: { label: '照片小图', hint: '额外选中的几张照片并排；只有一张时不画' },
  brand: { label: '工作室名', hint: '顶部一行小字，留空用内置默认品牌名' },
  name: { label: '昵称', hint: '达人名，字号随区块高度自动缩放' },
  stats: { label: '身高 · 三围', hint: '来自关联模特档案；未关联模特时自动跳过' },
  social: { label: '社交账号', hint: '平台 + 账号并排一行' },
  contact: { label: '联系方式', hint: '手机 / 微信等，导出时可临时改写' },
  note: { label: '备注', hint: '一句话简介或合作偏好，最多两行' },
  text: { label: '自定义文字', hint: '任意文案，可调字号、颜色与对齐' },
  divider: { label: '分隔线', hint: '一小段主色短横，分隔昵称与资料' },
};

/** 坐标与尺寸范围：够做贴边与出血，又不至于把区块丢到画布外找不回来 */
const COORD = z.number().int().min(-400).max(2800);
const SIZE_W = z.number().int().min(24).max(2400);
const SIZE_H = z.number().int().min(6).max(3240);

export const compCardBlockSchema = z
  .object({
    /** 区块实例 id：同一类区块可被复制多份，必须唯一 */
    id: z.string().trim().min(1).max(40),
    type: compCardBlockTypeSchema,
    x: COORD,
    y: COORD,
    w: SIZE_W,
    h: SIZE_H,
    /** 关掉即不绘制，但保留配置，方便随时恢复 */
    visible: z.boolean().default(true),
    /** 锁定后拖不动，防止调好的位置被误碰 */
    locked: z.boolean().default(false),
    /** 文字类区块的文案（`text` 必填，其余可空表示用数据默认值） */
    text: z.string().max(400).optional(),
    /** 字号（画布像素）；不填则由各区块按自身高度自适应 */
    fontSize: z.number().int().min(10).max(220).optional(),
    /** 文字颜色；不填跟随配色主题 */
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    align: z.enum(['LEFT', 'CENTER', 'RIGHT']).optional(),
    /** 主照片的填充方式：遮罩裁切（cover）或完整显示（contain） */
    fit: z.enum(['cover', 'contain']).optional(),
  })
  .strict();

export type CompCardBlockDto = z.infer<typeof compCardBlockSchema>;

export const compCardLayoutSchema = z
  .object({
    version: z.literal(1).default(1),
    orientation: z.enum(COMP_CARD_ORIENTATIONS),
    /** 配色；null 表示用版式自带的深色底 */
    theme: posterThemeSchema.nullable().default(null),
    blocks: z.array(compCardBlockSchema).min(1).max(40),
  })
  .strict();

export type CompCardLayoutDto = z.infer<typeof compCardLayoutSchema>;
export type CompCardLayoutInput = z.input<typeof compCardLayoutSchema>;

/** 版式预设：自定义布局的**起点**，不是最终渲染路径（最终一律走 blocks） */
export const COMP_CARD_LAYOUT_PRESETS = ['CLASSIC', 'MAGAZINE', 'GRID'] as const;
export type CompCardLayoutPreset = (typeof COMP_CARD_LAYOUT_PRESETS)[number];

export const COMP_CARD_LAYOUT_PRESET_META: Readonly<
  Record<CompCardLayoutPreset, { label: string; hint: string }>
> = {
  CLASSIC: { label: '经典版', hint: '上图下文，信息栏在底部，适合存档与发给品牌' },
  MAGAZINE: { label: '杂志风', hint: '满版大图压标题，气质优先，适合社媒封面' },
  GRID: { label: '多图版', hint: '多张照片拼版 + 底部资料，一次展示多个造型' },
};

function block(
  id: string,
  type: CompCardBlockType,
  x: number,
  y: number,
  w: number,
  h: number,
  extra: Partial<CompCardBlockDto> = {},
): CompCardBlockDto {
  return { id, type, x, y, w, h, visible: true, locked: false, ...extra };
}

/**
 * 各类文字块的默认字号。
 * 预设必须给死字号：渲染器在没有 fontSize 时按区块高度自适应，
 * 备注块高 130px 就会被画成通栏大标题——那不是「信息」，是事故。
 */
const PRESET_FONT_SIZE: Partial<Record<CompCardBlockType, number>> = {
  brand: 28,
  name: 96,
  stats: 32,
  social: 30,
  contact: 30,
  note: 28,
};

/** 补上默认字号（只补没写的，已显式指定的不动） */
function withFontSizes(blocks: CompCardBlockDto[]): CompCardBlockDto[] {
  return blocks.map((b) => {
    const size = PRESET_FONT_SIZE[b.type];
    return b.fontSize === undefined && size !== undefined ? { ...b, fontSize: size } : b;
  });
}

/**
 * 生成某个预设的初始版式。
 *
 * 竖版与横版各一套坐标：横版的信息栏在**左侧**、照片在右侧
 * （用户明确要的方向；也是中文从左往右读的自然顺序）。
 */
export function compCardLayoutPresetOf(
  preset: CompCardLayoutPreset,
  orientation: CompCardOrientation,
): CompCardLayoutDto {
  if (orientation === 'landscape') {
    const W = COMP_CARD_LANDSCAPE_CANVAS.width;
    const photoW = preset === 'GRID' ? 940 : 900;
    const px = W - photoW;
    const base: CompCardBlockDto[] = [
      block('photo', 'photo', px, 0, photoW, 1080),
      block('brand', 'brand', 96, 300, 600, 44),
      block('name', 'name', 96, 356, 720, 104),
      block('line', 'divider', 100, 492, 120, 6),
      block('stats', 'stats', 96, 516, 720, 44),
      block('social', 'social', 96, 572, 860, 44),
      block('contact', 'contact', 96, 628, 860, 44),
      block('note', 'note', 96, 690, 800, 150),
    ];
    if (preset === 'GRID') {
      // 多图版：主照片让出一块给小图，拼成 L 形
      base[0] = block('photo', 'photo', px + 300, 0, photoW - 300, 740);
      base.push(block('thumbs', 'thumbs', px, 760, photoW, 320));
    } else if (preset === 'MAGAZINE') {
      // 杂志风：照片满幅铺到画布左边之外，信息压在暗角上
      base[0] = block('photo', 'photo', 0, 0, W, 1080);
      base[1] = block('brand', 'brand', 96, 700, 600, 40);
      base[2] = block('name', 'name', 96, 752, 720, 96);
      base[3] = block('line', 'divider', 100, 872, 120, 6);
      base[4] = block('stats', 'stats', 96, 894, 720, 40);
      base[5] = block('social', 'social', 96, 942, 860, 40);
    } else {
      base.push(block('thumbs', 'thumbs', px + photoW - 320, 812, 300, 200));
    }
    return { version: 1, orientation, theme: null, blocks: withFontSizes(base) };
  }

  const base: CompCardBlockDto[] = [
    block('photo', 'photo', 0, 0, 1080, preset === 'MAGAZINE' ? 1620 : 980),
    block('brand', 'brand', 72, 1020, 520, 40),
    block('name', 'name', 72, 1072, 640, 108),
    block('line', 'divider', 76, 1206, 120, 6),
    block('stats', 'stats', 72, 1234, 640, 42),
    block('social', 'social', 72, 1292, 900, 42),
    block('contact', 'contact', 72, 1350, 900, 42),
    block('note', 'note', 72, 1410, 900, 130),
  ];
  if (preset === 'MAGAZINE') {
    // 满版图：信息压在图片下缘的暗角里
    base[1] = block('brand', 'brand', 72, 1180, 520, 40);
    base[2] = block('name', 'name', 72, 1232, 640, 108);
    base[3] = block('line', 'divider', 76, 1366, 120, 6);
    base[4] = block('stats', 'stats', 72, 1394, 640, 42);
    base[5] = block('social', 'social', 72, 1452, 900, 42);
    base[6] = block('contact', 'contact', 72, 1510, 900, 42);
    base[7] = block('note', 'note', 72, 1568, 900, 0 + 60);
  } else if (preset === 'GRID') {
    // 多图版：主图压到上半，下半给拼版
    base[0] = block('photo', 'photo', 0, 0, 1080, 760);
    base.splice(1, 0, block('thumbs', 'thumbs', 0, 768, 1080, 300));
  } else {
    base.push(block('thumbs', 'thumbs', 700, 806, 320, 168));
  }
  return { version: 1, orientation, theme: null, blocks: withFontSizes(base) };
}

/** 新建文字块：设计器「添加区块」里点一下就落一个可见的，避免出现零尺寸 */
export function newCompCardTextBlock(
  index: number,
  at: { x: number; y: number; w: number; h: number },
): CompCardBlockDto {
  return {
    id: `text-${index}-${Date.now().toString(36)}`,
    type: 'text',
    ...at,
    visible: true,
    locked: false,
    text: '自定义文字',
    fontSize: 40,
    align: 'LEFT',
  };
}

/** 取一个未被占用的区块 id */
export function nextCompCardBlockId(
  layout: CompCardLayoutDto,
  type: CompCardBlockType,
): string {
  const used = new Set(layout.blocks.map((b) => b.id));
  if (!used.has(type)) return type;
  for (let i = 2; i < 100; i += 1) {
    if (!used.has(`${type}-${i}`)) return `${type}-${i}`;
  }
  return `${type}-${Date.now().toString(36)}`;
}

/** 版式里是否含某类区块（渲染器据此决定要不要读那段数据） */
export function compCardHasBlock(layout: CompCardLayoutDto, type: CompCardBlockType): boolean {
  return layout.blocks.some((b) => b.type === type && b.visible);
}

/** 版式的底色：主题优先，否则用与模板一致的深色底 + 玫红主色 */
export function compCardThemeOf(layout: CompCardLayoutDto): PosterThemeDto {
  return layout.theme ?? { bg: '#0b0d12', accent: '#f43f5e', text: '#ffffff' };
}
