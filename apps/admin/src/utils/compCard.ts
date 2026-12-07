/**
 * 达人模卡（comp card）渲染器。
 *
 * 与 `utils/poster.ts`（场次海报）的关系：
 * · 两者都是「在 canvas 上画一张可分享的图」，但**版式逻辑完全不同** ——
 *   海报是低代码区块（用户可拖拽，坐标存库），模卡是受约束的模板（版式 + 几个可调项）；
 * · 因此不复用海报的区块渲染器，只复用它的两个思路：相对比例布局、
 *   按画布短边缩放字号（方图/横图里字号才不会失衡）。
 *
 * 全部在前端合成：服务端没有模卡这条业务，不产生文件、不写审计。
 */
import {
  COMP_CARD_PRESETS,
  COMP_CARD_CANVAS,
  COMP_CARD_LANDSCAPE_CANVAS,
  POSTER_SIZES,
  posterSizeOf,
  type CompCardBlockDto,
  type CompCardLayoutDto,
  type CompCardPreset,
  type CompCardTemplatePayload,
  type KolProfileDto,
  type ModelMeasurements,
  type PosterSizeDef,
} from '@photo/shared';

/* ---------------- 版式 ---------------- */

export { COMP_CARD_PRESETS };
export type { CompCardPreset, CompCardTemplatePayload };

export const COMP_CARD_PRESET_META: Readonly<Record<CompCardPreset, { label: string; hint: string }>> = {
  CLASSIC: { label: '经典版', hint: '大图 + 信息栏，信息最全，适合存档与发给品牌' },
  MAGAZINE: { label: '杂志风', hint: '整幅满版图 + 底部渐变压字，气质优先，适合社媒封面' },
  GRID: { label: '多图版', hint: '多张照片拼版 + 信息栏，能一次展示多个造型' },
};

/**
 * 模板默认值。
 *
 * 与 `packages/shared/src/schemas/kol.ts` 里 `compCardTemplateSchema` 的 `.default()`
 * **必须一致**：服务端没存过模板时前端直接用这份；两边一旦不同，弹窗控件显示的
 * 与实际渲染出来的就会对不上，改一个字段要同时改两处。
 */
export const DEFAULT_COMP_CARD_TEMPLATE: CompCardTemplatePayload = {
  preset: 'CLASSIC',
  photoRatio: 0.55,
  photoSide: 'AUTO',
  align: 'LEFT',
  background: null,
  accent: null,
  showBrand: true,
  showStats: true,
  showSocials: true,
  showContact: true,
  showNote: true,
  thumbCount: 3,
  layouts: { portrait: null, landscape: null },
};

export interface CompCardInput {
  profile: KolProfileDto;
  /** 尺寸 key，与场次海报共用 `POSTER_SIZES` */
  size: string;
  preset?: CompCardPreset;
  /** 模板：图占比、图在哪一侧、配色、显示哪些行 */
  template?: CompCardTemplatePayload;
  /** 品牌名；null 用内置默认 */
  brandTitle: string | null;
  /** 覆盖标题（默认用达人昵称） */
  title?: string | null;
  /** 覆盖联系方式（默认按 手机 / 真名 拼） */
  contact?: string | null;
  /** 覆盖底部备注（默认 `profile.note`） */
  note?: string | null;
}

/* ---------------- 绘制工具 ---------------- */

const FONT_STACK = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** 账号 → 「小红书 · quanle」这类一行文案 */
function socialLineOf(profile: KolProfileDto, platformLabel: (s: string) => string): string {
  return profile.socials
    .filter((s) => s.account)
    .map((s) => `${platformLabel(s.platform)} ${s.account}`)
    .join('   ');
}

/** 身高 + 三围 → 「172cm · 三围 86-62-90」；都没有返回空串 */
function statsLineOf(heightCm: number | null, m: ModelMeasurements | null): string {
  const parts: string[] = [];
  if (heightCm != null) parts.push(`${heightCm}cm`);
  if (m && (m.bustCm != null || m.waistCm != null || m.hipCm != null)) {
    const tri = [m.bustCm, m.waistCm, m.hipCm].map((v) => (v == null ? '—' : String(v))).join('-');
    parts.push(`三围 ${tri}`);
  }
  return parts.join(' · ');
}

/** 按行拆中文：优先在空格/标点处断，实在不行硬切 */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest && out.length < maxLines) {
    let i = rest.length;
    while (i > 0 && ctx.measureText(rest.slice(0, i)).width > maxWidth) i -= 1;
    if (i === 0) {
      i = 1;
    }
    out.push(rest.slice(0, i));
    rest = rest.slice(i).trimStart();
  }
  if (rest && out.length === maxLines) {
    let last = out[maxLines - 1]!;
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    out[maxLines - 1] = `${last}…`;
  }
  return out;
}

/** 圆角矩形路径（旧浏览器没有 roundRect 时手工兜底） */
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** 按「cover」把图铺进矩形（保留原图比例，超出部分裁掉） */
function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/* ---------------- 模板 ---------------- */

const DARK_BG = '#0b0d12';
const ACCENT = '#f43f5e';
const TEXT = '#ffffff';
const SUB = 'rgba(255,255,255,0.72)';
const MUTED = 'rgba(255,255,255,0.5)';
const DEFAULT_BRAND = '猫爪社摄影会';

/**
 * 图片到底放哪一侧。
 *
 * AUTO 是两种取景方向的默认：竖版上图、横版**右图**（信息在左，符合从左往右读的顺序）。
 * 用户显式选了另一侧就听用户的；但如果选了当前方向不支持的侧（例如横版选「上」），
 * 退回 AUTO 而不是画出一个比例失控的怪图。
 */
function resolveSide(raw: CompCardTemplatePayload['photoSide'], portrait: boolean): 'TOP' | 'BOTTOM' | 'LEFT' | 'RIGHT' {
  if (raw === 'AUTO') return portrait ? 'TOP' : 'RIGHT';
  if (portrait) return raw === 'BOTTOM' ? 'BOTTOM' : 'TOP';
  return raw === 'LEFT' ? 'LEFT' : 'RIGHT';
}

/* ---------------- 主渲染 ---------------- */

/**
 * 画出模卡。返回 canvas，供弹窗预览与下载复用。
 *
 * 字号统一按 `k = min(w, h) / 1080` 缩放：同一版式在 1:1 方图与 16:9 横图里
 * 字与图的比例才一致；只按宽度缩会在方图里把字撑得过大。
 */
export async function renderCompCard(input: CompCardInput): Promise<HTMLCanvasElement> {
  const size: PosterSizeDef = posterSizeOf(input.size);
  const { width: W, height: H } = size;
  const portrait = H >= W;
  const k = Math.min(W, H) / 1080;
  const pad = Math.round(56 * k);

  const tpl: CompCardTemplatePayload = {
    ...DEFAULT_COMP_CARD_TEMPLATE,
    ...(input.template ?? {}),
    preset: input.preset ?? input.template?.preset ?? DEFAULT_COMP_CARD_TEMPLATE.preset,
  };
  const bg = tpl.background ?? DARK_BG;
  const accent = tpl.accent ?? ACCENT;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持导出图片');

  const profile = input.profile;
  const photos = (profile.photoUrls ?? []).filter(Boolean).slice(0, 6);
  const imgs = await Promise.all(photos.map(loadImage));
  const usable = imgs.filter((i): i is HTMLImageElement => i !== null);

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const platformLabel = (p: string): string => {
    const dict: Record<string, string> = {
      XIAOHONGSHU: '小红书',
      DOUYIN: '抖音',
      BILIBILI: 'B站',
      WEIBO: '微博',
      INSTAGRAM: 'Instagram',
      OTHER: '其它',
    };
    return dict[p] ?? p;
  };

  const title = (input.title ?? profile.nickname).trim() || profile.nickname;
  const socialLine = tpl.showSocials ? socialLineOf(profile, platformLabel) : '';
  const stats = tpl.showStats ? statsLineOf(profile.heightCm, profile.measurements) : '';
  const contact = tpl.showContact
    ? (input.contact ?? [profile.phone, profile.realName ? `真名 ${profile.realName}` : ''].filter(Boolean).join(' · ')).trim()
    : '';
  const note = tpl.showNote ? (input.note ?? profile.note ?? '').trim() : '';
  const brand = tpl.showBrand ? (input.brandTitle ?? DEFAULT_BRAND) : '';

  /**
   * 把信息栏排成「行」再统一绘制。
   *
   * 先算后画是必须的：横版要把信息栏垂直居中，得先知道总高；
   * 过去边画边推进游标的写法做不到居中，只能一律顶部对齐（横版看着头重脚轻）。
   */
  interface PanelLine {
    text: string;
    /** 相对信息栏顶部的 y */
    dy: number;
    font: string;
    color: string;
  }
  interface PanelLayout {
    lines: PanelLine[];
    height: number;
    barDy: number;
    barW: number;
    barH: number;
  }
  const layoutPanel = (w: number): PanelLayout => {
    const lines: PanelLine[] = [];
    let cursor = 0;

    if (brand) {
      const font = `500 ${Math.round(22 * k)}px ${FONT_STACK}`;
      lines.push({ text: brand, dy: cursor, font, color: SUB });
      cursor += Math.round(38 * k);
    }

    // 昵称：从 64 起，按宽度自适应到 34
    let nameSize = Math.round(64 * k);
    ctx.font = `800 ${nameSize}px ${FONT_STACK}`;
    while (nameSize > Math.round(34 * k) && ctx.measureText(title).width > w) {
      nameSize -= 2;
      ctx.font = `800 ${nameSize}px ${FONT_STACK}`;
    }
    lines.push({ text: title, dy: cursor, font: `800 ${nameSize}px ${FONT_STACK}`, color: TEXT });
    cursor += nameSize + Math.round(12 * k);

    // 品牌色短横线单独画，不占行
    const barDy = cursor;
    cursor += Math.round(20 * k);

    const bodyFont = `400 ${Math.round(26 * k)}px ${FONT_STACK}`;
    ctx.font = bodyFont;
    for (const row of [socialLine, stats, contact].filter(Boolean)) {
      for (const line of wrapText(ctx, row, w, 2)) {
        lines.push({ text: line, dy: cursor, font: bodyFont, color: SUB });
        cursor += Math.round(36 * k);
      }
      cursor += Math.round(4 * k);
    }

    if (note) {
      const noteFont = `400 ${Math.round(22 * k)}px ${FONT_STACK}`;
      ctx.font = noteFont;
      for (const line of wrapText(ctx, note, w, 2)) {
        lines.push({ text: line, dy: cursor, font: noteFont, color: MUTED });
        cursor += Math.round(30 * k);
      }
    }

    return { lines, height: cursor, barDy, barW: Math.round(64 * k), barH: Math.max(3, Math.round(4 * k)) };
  };

  const drawPanel = (x: number, y: number, w: number, h: number, valign: 'top' | 'center' = 'top'): void => {
    const panel = layoutPanel(w);
    const startY = valign === 'center' ? y + Math.max(0, (h - panel.height) / 2) : y;
    const center = tpl.align === 'CENTER';
    const cx = center ? x + w / 2 : x;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.textAlign = center ? 'center' : 'left';
    ctx.textBaseline = 'top';

    // 品牌色短横线：把名字和下面几行分开，避免糊成一块
    ctx.fillStyle = accent;
    ctx.fillRect(center ? cx - panel.barW / 2 : cx, startY + panel.barDy, panel.barW, panel.barH);

    for (const line of panel.lines) {
      ctx.font = line.font;
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, cx, startY + line.dy);
    }
    ctx.restore();
  };

  const hero = usable[0];
  const gap = Math.round(40 * k);
  const side = resolveSide(tpl.photoSide, portrait);
  const ratio = Math.min(0.72, Math.max(0.35, tpl.photoRatio));

  /** 按图片所在侧切出「图区」与「信息区」两块矩形 */
  const rectsOf = (): { photo: [number, number, number, number]; panel: [number, number, number, number] } => {
    if (side === 'TOP') {
      const ph = Math.round(H * ratio);
      return { photo: [0, 0, W, ph], panel: [pad, ph + gap, W - pad * 2, H - ph - gap - pad] };
    }
    if (side === 'BOTTOM') {
      const ph = Math.round(H * ratio);
      return { photo: [0, H - ph, W, ph], panel: [pad, pad, W - pad * 2, H - ph - gap - pad] };
    }
    const pw = Math.round(W * ratio);
    if (side === 'LEFT') {
      return { photo: [0, 0, pw, H], panel: [pw + gap, pad, W - pw - gap - pad, H - pad * 2] };
    }
    return { photo: [W - pw, 0, pw, H], panel: [pad, pad, W - pw - gap - pad, H - pad * 2] };
  };

  const { photo, panel } = rectsOf();
  const [px, py, pw, ph] = photo;
  const [tx, ty, tw, th] = panel;

  if (tpl.preset === 'MAGAZINE' && side !== 'BOTTOM') {
    /* 满版图 + 底部渐变：气质优先，信息压在渐变色带里 */
    if (hero) drawCover(ctx, hero, 0, 0, W, H);
    else {
      ctx.fillStyle = '#151922';
      ctx.fillRect(0, 0, W, H);
    }
    const gradH = Math.round(portrait ? H * 0.46 : H * 0.62);
    const grad = ctx.createLinearGradient(0, H - gradH, 0, H);
    grad.addColorStop(0, 'rgba(6,8,12,0)');
    grad.addColorStop(0.42, 'rgba(6,8,12,0.72)');
    grad.addColorStop(1, 'rgba(6,8,12,0.96)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, H - gradH, W, gradH);
    const panelTop = H - gradH + Math.round(gradH * 0.3);
    drawPanel(pad, panelTop, W - pad * 2, H - panelTop - pad);
    return canvas;
  }

  /* 图区：先铺深色底，照片不足时空格子才不会露出画布白底 */
  ctx.fillStyle = '#151922';
  ctx.fillRect(px, py, pw, ph);

  if (tpl.preset === 'GRID') {
    /* 多图拼版：1 张=整幅，2 张=切开，3-4 张=2×2，5-6 张=3×2 */
    const n = Math.max(1, usable.length);
    if (usable.length === 0) {
      /* 一张照片都没有：只留深色块 */
    } else if (n === 1) {
      drawCover(ctx, usable[0]!, px, py, pw, ph);
    } else if (n === 2) {
      const w2 = Math.floor(pw / 2);
      drawCover(ctx, usable[0]!, px, py, w2, ph);
      drawCover(ctx, usable[1]!, px + w2, py, pw - w2, ph);
    } else if (n <= 4) {
      const w2 = Math.floor(pw / 2);
      const h2 = Math.floor(ph / 2);
      for (let i = 0; i < 4; i += 1) {
        const img = usable[i];
        if (!img) continue;
        const x = px + (i % 2) * w2;
        const y = py + Math.floor(i / 2) * h2;
        drawCover(ctx, img, x, y, i % 2 === 0 ? w2 : pw - w2, i < 2 ? h2 : ph - h2);
      }
    } else {
      const w3 = Math.floor(pw / 3);
      const h2 = Math.floor(ph / 2);
      for (let i = 0; i < 6; i += 1) {
        const img = usable[i];
        if (!img) continue;
        const x = px + (i % 3) * w3;
        const y = py + Math.floor(i / 3) * h2;
        drawCover(ctx, img, x, y, i % 3 === 2 ? pw - w3 * 2 : w3, i < 3 ? h2 : ph - h2);
      }
    }
    drawPanel(tx, ty, tw, th, portrait ? 'top' : 'center');
    return canvas;
  }

  /* 经典版：一张主图 + 可选缩略图条 + 信息栏 */
  if (hero) drawCover(ctx, hero, px, py, pw, ph);
  const thumbs = usable.slice(1, 1 + Math.max(0, Math.min(3, tpl.thumbCount)));
  if (thumbs.length > 0) {
    // 缩略图孤在图片区内侧的底边，横版贴左、竖版贴右，避免和文字栏撞在一起
    const tw2 = Math.round(Math.min(pw, ph) * (portrait ? 0.19 : 0.17));
    const th2 = Math.round(tw2 * 1.3);
    const tGap = Math.round(12 * k);
    thumbs.forEach((img, i) => {
      const totalW = (tw2 + tGap) * thumbs.length - tGap;
      const x = side === 'RIGHT' ? px + Math.round(24 * k) + (tw2 + tGap) * i : px + pw - Math.round(24 * k) - totalW + (tw2 + tGap) * i;
      const y = py + ph - th2 - Math.round(24 * k);
      ctx.save();
      roundRect(ctx, x, y, tw2, th2, Math.round(10 * k));
      ctx.clip();
      drawCover(ctx, img, x, y, tw2, th2);
      ctx.restore();
    });
  }

  drawPanel(tx, ty, tw, th, portrait ? 'top' : 'center');

  return canvas;
}

/**
 * 导出模卡并触发下载。
 *
 * 文件名带版式与尺寸：一次给达人导「经典版竖图」和「多图版方图」时不至于互相覆盖。
 */
export async function exportCompCard(input: CompCardInput): Promise<void> {
  const canvas = await renderCompCard(input);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('模卡生成失败，请重试');

  const size = posterSizeOf(input.size);
  const preset = input.preset ?? input.template?.preset ?? DEFAULT_COMP_CARD_TEMPLATE.preset;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safe = input.profile.nickname.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'kol';
  a.download = `${safe}-模卡-${COMP_CARD_PRESET_META[preset].label}-${size.width}x${size.height}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // 交给浏览器读完再释放，立即 revoke 在部分浏览器会取消下载
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** 尺寸下拉用：与场次海报共用同一批尺寸 */
export { POSTER_SIZES };

/* ---------------- 自定义版式（设计器画出来的那套） ---------------- */

/**
 * 版式坐标 → 目标画布坐标。
 *
 * 与海报 `scaledLayoutOf` 同一套做法：x 按宽度比、y 按高度比分别映射，
 * 字号取较小比例。**非等比会稍微改变区块形状**，但换来的是「换尺寸后内容一个都不丢」；
 * 等比缩放在 4:5 与 1:1 上必然把底部信息切掉，对模卡来说那是不能接受的。
 */
function fitLayoutOf(
  layout: CompCardLayoutDto,
  width: number,
  height: number,
): { blocks: CompCardBlockDto[]; sx: number; sy: number; fs: number } {
  const design =
    layout.orientation === 'landscape' ? COMP_CARD_LANDSCAPE_CANVAS : COMP_CARD_CANVAS;
  const sx = width / design.width;
  const sy = height / design.height;
  const fs = Math.min(sx, sy);
  const blocks = layout.blocks.map((b) => ({
    ...b,
    x: Math.round(b.x * sx),
    y: Math.round(b.y * sy),
    w: Math.round(b.w * sx),
    h: Math.round(b.h * sy),
  }));
  return { blocks, sx, sy, fs };
}

/** 一组矩形里并排画 n 张图（小图区） */
function drawThumbRow(
  ctx: CanvasRenderingContext2D,
  images: HTMLImageElement[],
  x: number,
  y: number,
  w: number,
  h: number,
  gap: number,
): void {
  if (images.length === 0) return;
  const n = Math.min(images.length, 4);
  const cw = (w - gap * (n - 1)) / n;
  for (let i = 0; i < n; i += 1) {
    ctx.save();
    roundRect(ctx, x + i * (cw + gap), y, cw, h, Math.round(10 * Math.min(1, cw / 200)));
    ctx.clip();
    drawCover(ctx, images[i]!, x + i * (cw + gap), y, cw, h);
    ctx.restore();
  }
}

/** 按区块宽度自适应字号：从候选值一路缩到放得下为止 */
function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  start: number,
  min: number,
  weight = '600',
): number {
  let size = Math.max(min, Math.round(start));
  for (; size > min; size -= 2) {
    ctx.font = `${weight} ${size}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxW) break;
  }
  return size;
}

export interface CompCardLayoutInput {
  profile: KolProfileDto;
  /** 自定义版式 */
  layout: CompCardLayoutDto;
  /** 尺寸 key（与海报共用） */
  size: string;
  brandTitle: string | null;
  title?: string | null;
  contact?: string | null;
  note?: string | null;
  /** 社交账号里平台代码 → 中文名 */
  platformLabel: (code: string) => string;
}

/**
 * 按自定义版式画一张模卡。
 *
 * 与 `renderCompCard` 的分工：那个走「受约束模板」（图占比 / 上下左右 / 显示哪些行），
 * 这个走「自由排版」——每个区块的坐标、尺寸、字号、颜色都由设计器给。
 * 两者共用同一批绘制工具与同一批数据字段，所以样式改动只需修一处。
 */
export async function renderCompCardLayout(
  input: CompCardLayoutInput,
): Promise<HTMLCanvasElement> {
  const size = posterSizeOf(input.size);
  const { width: W, height: H } = size;
  const { blocks, fs } = fitLayoutOf(input.layout, W, H);
  const theme = input.layout.theme;
  const bg = theme?.bg ?? DARK_BG;
  const accent = theme?.accent ?? ACCENT;
  const textColor = theme?.text ?? TEXT;
  const sub = theme ? theme.text : SUB;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const needPhoto = blocks.some((b) => b.visible && (b.type === 'photo' || b.type === 'thumbs'));
  const usable = needPhoto
    ? (await Promise.all(input.profile.photoUrls.map(loadImage))).filter(
        (i): i is HTMLImageElement => i !== null,
      )
    : [];

  const titleText = (input.title ?? input.profile.nickname) || '达人';
  const contactText =
    input.contact ?? [input.profile.phone, input.profile.realName].filter(Boolean).join(' · ');
  const noteText = input.note ?? input.profile.note ?? '';
  const statsText = statsLineOf(input.profile.heightCm, input.profile.measurements);
  const socialText = socialLineOf(input.profile, input.platformLabel);

  for (const b of blocks) {
    if (!b.visible) continue;
    const { x, y, w, h } = b;

    if (b.type === 'photo') {
      const img = usable[0];
      if (!img) {
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(x, y, w, h);
        continue;
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      if (b.fit === 'contain') {
        const s = Math.min(w / img.width, h / img.height);
        ctx.drawImage(img, x + (w - img.width * s) / 2, y + (h - img.height * s) / 2, img.width * s, img.height * s);
      } else {
        drawCover(ctx, img, x, y, w, h);
      }
      ctx.restore();
      continue;
    }

    if (b.type === 'thumbs') {
      drawThumbRow(ctx, usable.slice(1), x, y, w, h, Math.round(14 * fs));
      continue;
    }

    if (b.type === 'divider') {
      ctx.fillStyle = accent;
      ctx.fillRect(x, y, w, Math.max(2, h));
      continue;
    }

    // 文字类区块：统一先定字号、再按对齐方式落笔
    const raw =
      b.type === 'brand'
        ? (b.text ?? input.brandTitle ?? DEFAULT_BRAND)
        : b.type === 'name'
          ? (b.text ?? titleText)
          : b.type === 'stats'
            ? (b.text ?? statsText)
            : b.type === 'social'
              ? (b.text ?? socialText)
              : b.type === 'contact'
                ? (b.text ?? contactText)
                : b.type === 'note'
                  ? (b.text ?? noteText)
                  : (b.text ?? '');
    if (!raw) continue;

    const weight = b.type === 'name' ? '700' : b.type === 'brand' ? '600' : '400';
    const explicit = b.fontSize != null ? Math.round(b.fontSize * fs) : null;
    const start = explicit ?? Math.round(Math.min(h * (b.type === 'name' ? 0.86 : 0.62), w * 0.34));
    const minSize = Math.max(10, Math.round(12 * fs));
    const fontSize = fitFontSize(ctx, raw, w, start, minSize, weight);
    ctx.font = `${weight} ${fontSize}px ${FONT_STACK}`;
    ctx.fillStyle = b.color ?? (b.type === 'name' || b.type === 'brand' ? textColor : sub);
    ctx.textBaseline = 'top';
    const align = b.align ?? 'LEFT';
    ctx.textAlign = align === 'CENTER' ? 'center' : align === 'RIGHT' ? 'right' : 'left';
    const tx = align === 'CENTER' ? x + w / 2 : align === 'RIGHT' ? x + w : x;

    if (b.type === 'note' || b.type === 'text') {
      // 多行：按区块高度给行数，超出省略
      ctx.textAlign = 'left';
      const lineH = Math.round(fontSize * 1.5);
      const maxLines = Math.max(1, Math.floor(h / lineH));
      const lines = wrapText(ctx, raw, w, maxLines);
      lines.forEach((line, i) => ctx.fillText(line, tx, y + i * lineH));
      continue;
    }
    ctx.fillText(raw, tx, y);
  }

  return canvas;
}

/** 导出自定义版式模卡 */
export async function exportCompCardLayout(
  input: CompCardLayoutInput,
  presetLabel = '自定义',
): Promise<void> {
  const canvas = await renderCompCardLayout(input);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('模卡生成失败，请重试');
  const size = posterSizeOf(input.size);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safe = input.profile.nickname.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'kol';
  a.download = `${safe}-模卡-${presetLabel}-${size.width}x${size.height}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
