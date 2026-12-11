<script setup lang="ts">
/**
 * 图片灯箱：点击放大、左右切换、ESC / 点背景 / 下滑关闭。
 * 用 Teleport 挂到 body，避免被父级 overflow 裁剪。
 *
 * 手势：横向拖动跟手（拖到一半松手会切图，没拖够就弹回），纵向下滑关闭。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{
  images: string[];
  /** 初始索引，由父组件控制 */
  start?: number;
}>();

const open = defineModel<boolean>('open', { default: false });
const current = ref(props.start ?? 0);
const zoomed = ref(false);
const dragX = ref(0);
const dragY = ref(0);
const tracking = ref(false);
let axis: 'none' | 'x' | 'y' = 'none';
let startX = 0;
let startY = 0;

const total = computed(() => props.images.length);
const src = computed(() => props.images[current.value] ?? '');

watch(open, (v) => {
  if (v) {
    current.value = Math.min(Math.max(props.start ?? 0, 0), Math.max(total.value - 1, 0));
    zoomed.value = false;
    dragX.value = 0;
    dragY.value = 0;
    tracking.value = false;
    axis = 'none';
  }
});

function close(): void { open.value = false; }
function prev(): void { if (total.value > 1) { current.value = (current.value - 1 + total.value) % total.value; zoomed.value = false; } }
function next(): void { if (total.value > 1) { current.value = (current.value + 1) % total.value; zoomed.value = false; } }
function toggleZoom(): void { zoomed.value = !zoomed.value; }

function onKey(e: KeyboardEvent): void {
  if (!open.value) return;
  if (e.key === 'Escape') close();
  else if (e.key === 'ArrowLeft') prev();
  else if (e.key === 'ArrowRight') next();
}

function onDown(e: PointerEvent): void {
  if (zoomed.value) return;
  tracking.value = true;
  axis = 'none';
  startX = e.clientX;
  startY = e.clientY;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onMove(e: PointerEvent): void {
  if (!tracking.value) return;
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  if (axis === 'none') {
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) axis = 'x';
    else if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) axis = 'y';
  }
  if (axis === 'x') dragX.value = dx;
  else if (axis === 'y') dragY.value = dy;
}
function onUp(e: PointerEvent): void {
  if (!tracking.value) return;
  tracking.value = false;
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  if (axis === 'x' && Math.abs(dx) > 70 && total.value > 1) {
    if (dx > 0) prev(); else next();
  } else if (axis === 'y' && dy > 110) {
    close();
  }
  dragX.value = 0;
  dragY.value = 0;
  axis = 'none';
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <Transition name="lb">
      <div v-if="open" class="fixed inset-0 z-[200] flex flex-col bg-slate-950/92 backdrop-blur-sm"
        @click.self="close" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp">
        <!-- 顶部条 -->
        <div class="flex items-center justify-between px-4 py-3 text-white/90">
          <span class="text-xs tabular-nums">{{ current + 1 }} / {{ total }}</span>
          <div class="flex items-center gap-3">
            <button class="rounded-full bg-white/10 px-3 py-1.5 text-xs" @click.stop="toggleZoom">
              {{ zoomed ? '适应屏幕' : '原始大小' }}
            </button>
            <button class="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-lg leading-none"
              aria-label="关闭" @click.stop="close">×</button>
          </div>
        </div>

        <!-- 图片区 -->
        <div class="relative flex flex-1 items-center justify-center overflow-hidden px-3 pb-6" @click.self="close">
          <button v-if="total > 1" class="absolute left-2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-xl text-white transition hover:bg-white/25"
            aria-label="上一张" @click.stop="prev">‹</button>

          <Transition name="swap" mode="out-in">
            <img :key="current" :src="src" alt="" draggable="false"
              :style="{
                transform: `translate(${dragX}px, ${dragY}px)`,
                transition: tracking ? 'none' : undefined,
                opacity: axis === 'y' ? Math.max(0.35, 1 - Math.abs(dragY) / 420) : undefined,
              }"
              :class="zoomed ? 'max-h-none max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in object-contain'"
              class="select-none transition-transform duration-200" @click.stop="toggleZoom" />
          </Transition>

          <button v-if="total > 1" class="absolute right-2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-xl text-white transition hover:bg-white/25"
            aria-label="下一张" @click.stop="next">›</button>
        </div>

        <!-- 缩略图条 -->
        <div v-if="total > 1" class="no-scrollbar flex gap-2 overflow-x-auto px-4 pb-5">
          <button v-for="(img, i) in images" :key="img + i"
            class="group h-14 w-14 shrink-0 overflow-hidden rounded-lg ring-2 transition hover:ring-white/40"
            :class="i === current ? 'ring-white' : 'ring-white/15'" @click.stop="current = i">
            <img :src="img" alt="" class="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.lb-enter-active, .lb-leave-active { transition: opacity 0.2s ease; }
.lb-enter-from, .lb-leave-to { opacity: 0; }
</style>
