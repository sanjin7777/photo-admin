<script setup lang="ts">
/**
 * 模卡版式设计器。
 *
 * 与 `PosterDesigner.vue` 的关系：交互约定一致（拖区块 = 移动、拖右下角 = 缩放、
 * Shift+点击多选、方向键微调、Ctrl+Z 撤销），但**没有复用同一个组件**：
 * 海报设计器把「数据源 = 场次」「区块 = 场次的照片/时段/价格/二维码」写死在里面，
 * 硬塞一份模卡模式会让每个分支都要判一次模式；这里只保留模卡真正需要的十种区块，
 * 代码量小一个数量级，日后改模卡不会牵动海报。
 *
 * 版式坐标以设计画布像素存储（竖版 1080×1620、横版 1920×1080），
 * 预览用真实渲染器 `renderCompCardLayout`，所见即导出。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  COMP_CARD_BLOCK_META,
  COMP_CARD_BLOCKS,
  COMP_CARD_CANVAS,
  COMP_CARD_LANDSCAPE_CANVAS,
  COMP_CARD_LAYOUT_PRESET_META,
  COMP_CARD_LAYOUT_PRESETS,
  compCardLayoutPresetOf,
  compCardThemeOf,
  nextCompCardBlockId,
  newCompCardTextBlock,
  platformLabel,
  type CompCardBlockDto,
  type CompCardBlockType,
  type CompCardLayoutDto,
  type CompCardLayoutPreset,
  type CompCardOrientation,
  type KolProfileDto,
  type PosterThemeDto,
} from '@photo/shared';
import { renderCompCardLayout } from '../utils/compCard';

const props = defineProps<{
  profile: KolProfileDto;
  brandTitle: string | null;
  /** 已有的自定义版式（竖版 / 横版各一份） */
  initial: { portrait: CompCardLayoutDto | null; landscape: CompCardLayoutDto | null };
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save', layouts: { portrait: CompCardLayoutDto | null; landscape: CompCardLayoutDto | null }): void;
}>();

const orientation = ref<CompCardOrientation>('portrait');

const layouts = ref<{ portrait: CompCardLayoutDto | null; landscape: CompCardLayoutDto | null }>({
  portrait: props.initial.portrait,
  landscape: props.initial.landscape,
});

/** 当前方向的版式；没有就按经典版落一份，编辑从可见状态开始 */
function ensureLayout(o: CompCardOrientation): CompCardLayoutDto {
  const existing = layouts.value[o];
  if (existing) return existing;
  const created = compCardLayoutPresetOf('CLASSIC', o);
  layouts.value[o] = created;
  return created;
}

const layout = computed<CompCardLayoutDto>({
  get: () => ensureLayout(orientation.value),
  set: (v) => {
    layouts.value[orientation.value] = v;
  },
});

const designSize = computed(() =>
  orientation.value === 'landscape' ? COMP_CARD_LANDSCAPE_CANVAS : COMP_CARD_CANVAS,
);

/* ---------------- 画布缩放 ---------------- */

const viewportEl = ref<HTMLDivElement | null>(null);
const viewportW = ref(560);
const viewportH = ref(620);
const zoom = ref(1);
const ZOOM_STEPS = [0.6, 0.8, 1, 1.25, 1.5, 2];

/** 100% 基准：宽度铺满容器，但高度不超过容器 */
const fitScale = computed(() => {
  const byW = viewportW.value / designSize.value.width;
  const byH = viewportH.value / designSize.value.height;
  return Math.max(0.05, Math.min(byW, byH));
});
const scale = computed(() => fitScale.value * zoom.value);
const canvasW = computed(() => designSize.value.width * scale.value);
const canvasH = computed(() => designSize.value.height * scale.value);

let observer: ResizeObserver | null = null;
function measure(): void {
  const el = viewportEl.value;
  if (!el) return;
  viewportW.value = Math.max(200, el.clientWidth - 24);
  viewportH.value = Math.max(240, el.clientHeight - 24);
}

function zoomBy(dir: -1 | 1): void {
  const i = ZOOM_STEPS.indexOf(zoom.value);
  const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))];
  zoom.value = next ?? 1;
}

/* ---------------- 预览渲染 ---------------- */

const previewUrl = ref('');
const rendering = ref(false);
let renderTimer: number | null = null;
let renderSeq = 0;

async function paint(): Promise<void> {
  const seq = ++renderSeq;
  rendering.value = true;
  try {
    const canvas = await renderCompCardLayout({
      profile: props.profile,
      layout: layout.value,
      // 预览固定按设计画布尺寸渲染，再由 CSS 缩小；换尺寸的差异由导出时体现
      size: orientation.value === 'landscape' ? 'LANDSCAPE' : 'PORTRAIT',
      brandTitle: props.brandTitle,
      platformLabel,
    });
    if (seq !== renderSeq) return;
    previewUrl.value = canvas.toDataURL('image/png');
  } finally {
    if (seq === renderSeq) rendering.value = false;
  }
}

function schedulePaint(delay = 120): void {
  if (renderTimer !== null) window.clearTimeout(renderTimer);
  renderTimer = window.setTimeout(() => {
    renderTimer = null;
    void paint();
  }, delay);
}

watch(layout, () => schedulePaint(drag.value ? 30 : 120), { deep: true });
watch(orientation, () => {
  zoom.value = 1;
  schedulePaint(0);
});

/* ---------------- 选择 ---------------- */

const selectedIds = ref<string[]>([]);
const primaryId = computed(() => selectedIds.value[0] ?? null);
const primary = computed<CompCardBlockDto | null>(
  () => layout.value.blocks.find((b) => b.id === primaryId.value) ?? null,
);
const multiCount = computed(() => selectedIds.value.length);

function selectOnly(id: string | null): void {
  selectedIds.value = id ? [id] : [];
}

function toggleSelect(id: string): void {
  const set = new Set(selectedIds.value);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  selectedIds.value = [...set];
}

const selectedBlocks = computed(() =>
  layout.value.blocks.filter((b) => selectedIds.value.includes(b.id)),
);

/** 命中的区块（上层优先） */
const hitOrder = computed(() => [...layout.value.blocks].reverse());

/* ---------------- 历史 ---------------- */

const HISTORY_LIMIT = 50;
const past = ref<string[]>([]);
const future = ref<string[]>([]);
const canUndo = computed(() => past.value.length > 0);
const canRedo = computed(() => future.value.length > 0);

function snapshot(): string {
  return JSON.stringify(layout.value);
}

function pushHistory(): void {
  past.value.push(snapshot());
  if (past.value.length > HISTORY_LIMIT) past.value.shift();
  future.value = [];
}

function applySnapshot(raw: string): void {
  layout.value = JSON.parse(raw) as CompCardLayoutDto;
  const ids = new Set(layout.value.blocks.map((b) => b.id));
  selectedIds.value = selectedIds.value.filter((id) => ids.has(id));
}

function undo(): void {
  const prev = past.value.pop();
  if (prev === undefined) return;
  future.value.push(snapshot());
  applySnapshot(prev);
}

function redo(): void {
  const next = future.value.pop();
  if (next === undefined) return;
  past.value.push(snapshot());
  applySnapshot(next);
}

/* ---------------- 拖动与缩放 ---------------- */

const SNAP = 8;

const drag = ref<{
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  origin: CompCardBlockDto;
} | null>(null);

/**
 * 是否真的移动过。
 * 拖拽历史只在「第一次移动」时压栈：单纯点一下区块只是选中，
 * 不该在撤销栈里留一条什么也没变的记录，否则连点几下就把 50 条历史名额吃光了。
 */
let dragMoved = false;

function onPointerMove(ev: PointerEvent): void {
  const d = drag.value;
  if (!d) return;
  const dx = (ev.clientX - d.startX) / scale.value;
  const dy = (ev.clientY - d.startY) / scale.value;
  if (!dragMoved) {
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    dragMoved = true;
    pushHistory();
  }
  const block = layout.value.blocks.find((b) => b.id === d.origin.id);
  if (!block) return;
  if (d.mode === 'move') {
    block.x = Math.round((d.origin.x + dx) / SNAP) * SNAP;
    block.y = Math.round((d.origin.y + dy) / SNAP) * SNAP;
  } else {
    block.w = Math.max(40, Math.round((d.origin.w + dx) / SNAP) * SNAP);
    block.h = Math.max(16, Math.round((d.origin.h + dy) / SNAP) * SNAP);
  }
}

function endDrag(): void {
  if (!drag.value) return;
  drag.value = null;
  dragMoved = false;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', endDrag);
  schedulePaint(0);
}

function beginDrag(ev: PointerEvent, block: CompCardBlockDto, mode: 'move' | 'resize'): void {
  if (block.locked) {
    selectOnly(block.id);
    return;
  }
  selectOnly(block.id);
  drag.value = { mode, startX: ev.clientX, startY: ev.clientY, origin: { ...block } };
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', endDrag);
  ev.stopPropagation();
  ev.preventDefault();
}

/**
 * 点画布空白处取消选择。
 * 从区块冒泡上来的 click 必须先拦住：区块靠 pointerdown 选中，若让 click 继续冒泡到这里，
 * 会在同一帧里把刚选中的又取消掉，表现为「点区块没反应」。
 */
function onCanvasClick(): void {
  selectOnly(null);
}

/* ---------------- 增删改 ---------------- */

const FALLBACK_BOX: Record<CompCardBlockType, { x: number; y: number; w: number; h: number }> = {
  photo: { x: 0, y: 0, w: 1080, h: 900 },
  thumbs: { x: 700, y: 760, w: 320, h: 168 },
  brand: { x: 72, y: 980, w: 520, h: 40 },
  name: { x: 72, y: 1030, w: 640, h: 100 },
  stats: { x: 72, y: 1150, w: 640, h: 42 },
  social: { x: 72, y: 1210, w: 900, h: 42 },
  contact: { x: 72, y: 1270, w: 900, h: 42 },
  note: { x: 72, y: 1330, w: 900, h: 120 },
  text: { x: 120, y: 1200, w: 600, h: 70 },
  divider: { x: 76, y: 1140, w: 120, h: 6 },
};

function addBlock(type: CompCardBlockType): void {
  pushHistory();
  const at = FALLBACK_BOX[type];
  const block =
    type === 'text'
      ? newCompCardTextBlock(layout.value.blocks.length + 1, at)
      : {
          id: nextCompCardBlockId(layout.value, type),
          type,
          ...at,
          visible: true,
          locked: false,
        };
  layout.value.blocks.push(block);
  selectOnly(block.id);
}

function removeBlock(id: string): void {
  pushHistory();
  layout.value.blocks = layout.value.blocks.filter((b) => b.id !== id);
  selectedIds.value = selectedIds.value.filter((s) => s !== id);
}

function duplicateBlock(id: string): void {
  const src = layout.value.blocks.find((b) => b.id === id);
  if (!src) return;
  pushHistory();
  const copy: CompCardBlockDto = {
    ...src,
    id: nextCompCardBlockId(layout.value, src.type),
    x: src.x + SNAP * 3,
    y: src.y + SNAP * 3,
  };
  layout.value.blocks.push(copy);
  selectOnly(copy.id);
}

function moveLayer(id: string, dir: -1 | 1): void {
  const i = layout.value.blocks.findIndex((b) => b.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= layout.value.blocks.length) return;
  pushHistory();
  const list = [...layout.value.blocks];
  const [item] = list.splice(i, 1);
  list.splice(j, 0, item!);
  layout.value.blocks = list;
}

function toggleVisible(id: string): void {
  const b = layout.value.blocks.find((x) => x.id === id);
  if (!b) return;
  pushHistory();
  b.visible = !b.visible;
}

function toggleLock(id: string): void {
  const b = layout.value.blocks.find((x) => x.id === id);
  if (!b) return;
  pushHistory();
  b.locked = !b.locked;
}

function nudge(dx: number, dy: number, big = false): void {
  const targets = selectedBlocks.value.filter((b) => !b.locked);
  if (targets.length === 0) return;
  pushHistory();
  const step = big ? SNAP * 4 : 1;
  targets.forEach((b) => {
    b.x += dx * step;
    b.y += dy * step;
  });
  schedulePaint(0);
}

function applyPreset(key: CompCardLayoutPreset): void {
  pushHistory();
  layout.value = compCardLayoutPresetOf(key, orientation.value);
  selectOnly(null);
}

function resetOrientation(): void {
  pushHistory();
  layout.value = compCardLayoutPresetOf('CLASSIC', orientation.value);
  selectOnly(null);
}

/* ---------------- 配色 ---------------- */

const theme = computed<PosterThemeDto>(() => compCardThemeOf(layout.value));
const THEME_SWATCHES: Array<{ key: string; label: string; theme: PosterThemeDto }> = [
  { key: 'midnight', label: '曜黑', theme: { bg: '#0b0d12', accent: '#f43f5e', text: '#ffffff' } },
  { key: 'ink', label: '墨黑', theme: { bg: '#101418', accent: '#d4a017', text: '#f8fafc' } },
  { key: 'porcelain', label: '素白', theme: { bg: '#f7f3ec', accent: '#b45309', text: '#1f2937' } },
  { key: 'forest', label: '森野', theme: { bg: '#0f1c17', accent: '#34d399', text: '#ecfdf5' } },
  { key: 'violet', label: '夜幕', theme: { bg: '#140f24', accent: '#a78bfa', text: '#f5f3ff' } },
  { key: 'ocean', label: '海盐', theme: { bg: '#081a22', accent: '#38bdf8', text: '#f0f9ff' } },
];

function applyThemeSwatch(t: PosterThemeDto): void {
  pushHistory();
  layout.value.theme = { ...t };
}

function setThemeField(field: keyof PosterThemeDto, value: string | null): void {
  if (!value) return;
  layout.value.theme = { ...theme.value, [field]: value };
}

/* ---------------- 键盘 ---------------- */

function onKeydown(ev: KeyboardEvent): void {
  const target = ev.target as HTMLElement | null;
  if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
    ev.preventDefault();
    if (ev.shiftKey) redo();
    else undo();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd' && primaryId.value) {
    ev.preventDefault();
    duplicateBlock(primaryId.value);
    return;
  }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && primaryId.value) {
    ev.preventDefault();
    removeBlock(primaryId.value);
    return;
  }
  if (ev.key.startsWith('Arrow')) {
    ev.preventDefault();
    const map: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = map[ev.key];
    if (d) nudge(d[0], d[1], ev.shiftKey);
  }
}

/* ---------------- 生命周期 ---------------- */

onMounted(() => {
  measure();
  observer = new ResizeObserver(() => measure());
  if (viewportEl.value) observer.observe(viewportEl.value);
  window.addEventListener('keydown', onKeydown);
  schedulePaint(0);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', endDrag);
  if (renderTimer !== null) window.clearTimeout(renderTimer);
});

function save(): void {
  emit('save', { ...layouts.value });
}

function boxStyle(b: CompCardBlockDto): Record<string, string> {
  return {
    left: `${b.x * scale.value}px`,
    top: `${b.y * scale.value}px`,
    width: `${b.w * scale.value}px`,
    height: `${b.h * scale.value}px`,
  };
}

function labelOf(type: CompCardBlockType): string {
  return COMP_CARD_BLOCK_META[type].label;
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- 顶部工具条 -->
    <div class="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
      <div class="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
        <button
          v-for="o in (['portrait', 'landscape'] as const)"
          :key="o"
          class="rounded-md px-2.5 py-1 text-xs"
          :class="orientation === o ? 'bg-[var(--surface)] text-slate-900 shadow-sm' : 'text-slate-500'"
          @click="orientation = o"
        >
          {{ o === 'portrait' ? '竖版 1080×1620' : '横版 1920×1080' }}
        </button>
      </div>

      <div class="flex items-center gap-1">
        <button
          v-for="p in COMP_CARD_LAYOUT_PRESETS"
          :key="p"
          class="rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:border-[var(--info-line)] hover:text-[var(--info)]"
          :title="COMP_CARD_LAYOUT_PRESET_META[p].hint"
          @click="applyPreset(p)"
        >
          {{ COMP_CARD_LAYOUT_PRESET_META[p].label }}
        </button>
      </div>

      <el-dropdown trigger="click" @command="addBlock">
        <el-button size="small">+ 添加区块</el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-for="t in COMP_CARD_BLOCKS" :key="t" :command="t">
              {{ labelOf(t) }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <div class="ml-auto flex items-center gap-1">
        <el-button size="small" :disabled="!canUndo" @click="undo">撤销</el-button>
        <el-button size="small" :disabled="!canRedo" @click="redo">重做</el-button>
        <el-button size="small" @click="resetOrientation">恢复预设</el-button>
        <el-button size="small" @click="zoomBy(-1)">−</el-button>
        <span class="w-12 text-center text-xs text-slate-500">{{ Math.round(zoom * 100) }}%</span>
        <el-button size="small" @click="zoomBy(1)">+</el-button>
      </div>
    </div>

    <div class="flex min-h-0 flex-1 flex-col gap-3 pt-3 lg:flex-row">
      <!-- 画布 -->
      <div class="min-h-0 flex-1">
        <div
          ref="viewportEl"
          class="flex h-[62vh] items-center justify-center overflow-auto rounded-xl bg-slate-100 p-3"
        >
          <div
            class="relative shrink-0 overflow-hidden rounded-lg shadow-lg"
            :style="{ width: `${canvasW}px`, height: `${canvasH}px` }"
            @click="onCanvasClick"
          >
            <img
              v-if="previewUrl"
              :src="previewUrl"
              alt="模卡预览"
              class="pointer-events-none absolute inset-0 h-full w-full select-none"
            />
            <div
              v-for="b in hitOrder"
              :key="b.id"
              class="absolute cursor-move"
              :class="[
                b.visible ? '' : 'opacity-30',
                selectedIds.includes(b.id) ? 'outline outline-2 outline-blue-500' : '',
                b.locked ? 'cursor-not-allowed' : '',
              ]"
              :style="boxStyle(b)"
              @pointerdown="beginDrag($event, b, 'move')"
              @click.stop
            >
              <div
                v-if="!b.locked && selectedIds.includes(b.id)"
                class="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-full border border-white bg-[var(--info)]"
                @pointerdown.stop="beginDrag($event, b, 'resize')"
              />
            </div>
          </div>
        </div>
        <p class="mt-1 text-xs text-slate-400">
          拖动区块移动，拖右下角圆点缩放；方向键微调（Shift 加速），Ctrl+Z 撤销。区块坐标以设计画布像素保存。
        </p>
      </div>

      <!-- 检查器 -->
      <div class="w-full shrink-0 space-y-3 overflow-y-auto pr-1 lg:w-[300px] lg:max-h-[68vh]">
        <div class="rounded-lg border border-slate-200 p-2.5">
          <p class="mb-1.5 text-xs font-medium text-slate-600">配色</p>
          <div class="mb-1.5 flex flex-wrap gap-1.5">
            <button
              v-for="s in THEME_SWATCHES"
              :key="s.key"
              class="h-6 w-9 rounded border border-slate-200"
              :title="s.label"
              :style="{ background: s.theme.bg, boxShadow: `inset 0 -6px 0 ${s.theme.accent}` }"
              @click="applyThemeSwatch(s.theme)"
            />
          </div>
          <div class="flex items-center gap-2 text-xs text-slate-500">
            <span>底色</span>
            <el-color-picker :model-value="theme.bg" size="small" @change="setThemeField('bg', $event)" />
            <span>主色</span>
            <el-color-picker :model-value="theme.accent" size="small" @change="setThemeField('accent', $event)" />
            <span>正文</span>
            <el-color-picker :model-value="theme.text" size="small" @change="setThemeField('text', $event)" />
          </div>
        </div>

        <div class="rounded-lg border border-slate-200 p-2.5">
          <template v-if="primary">
            <div class="mb-1.5 flex items-center justify-between">
              <p class="text-xs font-medium text-slate-600">
                {{ labelOf(primary.type) }}
                <span v-if="multiCount > 1" class="text-slate-400">（已选 {{ multiCount }} 个）</span>
              </p>
              <div class="flex gap-1">
                <el-button size="small" text @click="toggleVisible(primary.id)">
                  {{ primary.visible ? '隐藏' : '显示' }}
                </el-button>
                <el-button size="small" text @click="toggleLock(primary.id)">
                  {{ primary.locked ? '解锁' : '锁定' }}
                </el-button>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <el-input-number v-model="primary.x" :step="8" size="small" controls-position="right" />
              <el-input-number v-model="primary.y" :step="8" size="small" controls-position="right" />
              <el-input-number v-model="primary.w" :step="8" :min="40" size="small" controls-position="right" />
              <el-input-number v-model="primary.h" :step="8" :min="16" size="small" controls-position="right" />
            </div>
            <p class="mt-1 text-[11px] text-slate-400">顺序：X / Y / 宽 / 高（设计画布像素）</p>

            <template v-if="primary.type === 'text' || primary.type === 'note' || primary.type === 'contact'">
              <el-input v-model="primary.text" class="mt-1.5" size="small" placeholder="文案（留空用档案里的值）" />
              <div class="mt-1.5 flex items-center gap-1.5">
                <el-input-number v-model="primary.fontSize" :min="10" :max="220" size="small" controls-position="right" />
                <el-select v-model="primary.align" size="small" style="width: 92px">
                  <el-option label="左对齐" value="LEFT" />
                  <el-option label="居中" value="CENTER" />
                  <el-option label="右对齐" value="RIGHT" />
                </el-select>
                <el-color-picker v-model="primary.color" size="small" />
              </div>
            </template>

            <template v-if="primary.type === 'photo'">
              <el-select v-model="primary.fit" class="mt-1.5" size="small" placeholder="填充方式">
                <el-option label="裁切铺满" value="cover" />
                <el-option label="完整显示" value="contain" />
              </el-select>
            </template>

            <div class="mt-2 flex flex-wrap gap-1">
              <el-button size="small" @click="moveLayer(primary.id, 1)">上移一层</el-button>
              <el-button size="small" @click="moveLayer(primary.id, -1)">下移一层</el-button>
              <el-button size="small" @click="duplicateBlock(primary.id)">复制</el-button>
              <el-button size="small" type="danger" plain @click="removeBlock(primary.id)">删除</el-button>
            </div>
          </template>
          <p v-else class="text-xs text-slate-400">点画布里的区块来调整位置与文字；也可以直接拖。</p>
        </div>

        <div class="rounded-lg border border-slate-200 p-2.5">
          <p class="mb-1.5 text-xs font-medium text-slate-600">图层</p>
          <div class="max-h-[220px] space-y-1 overflow-y-auto pr-1">
            <div
              v-for="b in [...layout.blocks].reverse()"
              :key="b.id"
              class="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs"
              :class="selectedIds.includes(b.id) ? 'bg-[var(--info-soft)] text-[var(--info)]' : 'text-slate-600'"
              @click="toggleSelect(b.id)"
            >
              <span class="flex-1 truncate">{{ labelOf(b.type) }}</span>
              <button class="text-slate-400 hover:text-slate-700" @click.stop="toggleVisible(b.id)">
                {{ b.visible ? '◉' : '○' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="mt-2 flex items-center justify-end gap-2 border-t border-slate-200 pt-2">
      <el-button @click="emit('close')">取消</el-button>
      <el-button type="primary" :loading="rendering" @click="save">保存版式</el-button>
    </div>
  </div>
</template>
