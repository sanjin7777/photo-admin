<script setup lang="ts">
/**
 * 海报轮播：拖拽跟手（越界橡皮筋）→ 松手吸附到最近一张，
 * 位移时每张图反向视差，指示点用 layoutId 滑行，页码用 AnimatePresence 翻转。
 *
 * 位移用普通 ref + CSS transition 驱动：比把 MotionValue 直接塞进 style 更可控，
 * 拖拽期间关掉 transition，松手再打开，手感是「跟手 + 一次弹性收尾」。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { AnimatePresence, motion } from 'motion-v';
import { motionActive } from '../motion/mv';
import MImage from './MImage.vue';

const props = withDefaults(defineProps<{
  images: string[];
  alt?: string;
  ratioClass?: string;
  dots?: boolean;
}>(), { alt: '海报', ratioClass: 'aspect-[4/5] sm:aspect-[4/3]', dots: true });

const emit = defineEmits<{ (e: 'zoom', index: number): void }>();

const MSpan = motion.span;
const enabled = motionActive();

const index = ref(0);
const total = computed(() => props.images.length);
const host = ref<HTMLElement | null>(null);
const slideW = ref(0);
const tx = ref(0);
const dragging = ref(false);
const moved = ref(false);
let startX = 0;
let startTx = 0;

const minTx = computed(() => -(Math.max(0, total.value - 1)) * (slideW.value || 0));
/** 拖拽时的橡皮筋上限 */
const over = computed(() => Math.max(80, (slideW.value || 0) * 0.18));

const trackStyle = computed(() => ({
  transform: `translate3d(${tx.value}px, 0, 0)`,
  transition: dragging.value || !enabled ? 'none' : 'transform .55s cubic-bezier(.22,1,.36,1)',
}));

function slideStyle(i: number) {
  const w = slideW.value || 1;
  const off = tx.value + i * w;
  const drift = Math.max(-46, Math.min(46, off * 0.08));
  return { transform: `translate3d(${drift}px, 0, 0)` };
}

function measure(): void {
  slideW.value = host.value?.clientWidth ?? 0;
  tx.value = -index.value * slideW.value;
}

function go(i: number): void {
  if (!total.value) return;
  index.value = ((i % total.value) + total.value) % total.value;
  dragging.value = false;
  tx.value = -index.value * (slideW.value || 0);
}
function next(): void { go(index.value + 1); }
function prev(): void { go(index.value - 1); }

function clamp(v: number): number {
  if (v > 0) return Math.min(over.value, v * 0.35);
  if (v < minTx.value) return minTx.value - Math.min(over.value, (minTx.value - v) * 0.35);
  return v;
}

function onDown(e: PointerEvent): void {
  if (total.value < 2) return;
  dragging.value = true;
  moved.value = false;
  startX = e.clientX;
  startTx = -index.value * (slideW.value || 0);
  tx.value = startTx;
}

function onMove(e: PointerEvent): void {
  if (!dragging.value) return;
  const dx = e.clientX - startX;
  if (Math.abs(dx) > 4) moved.value = true;
  tx.value = clamp(startTx + dx);
}

function onUp(): void {
  if (!dragging.value) return;
  const w = slideW.value || 1;
  const target = Math.max(0, Math.min(total.value - 1, Math.round(-tx.value / w)));
  go(target);
}

function onImgClick(): void {
  if (moved.value) {
    moved.value = false;
    return;
  }
  emit('zoom', index.value);
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowLeft') prev();
  else if (e.key === 'ArrowRight') next();
}

watch(index, () => {
  if (dragging.value) return;
  tx.value = -index.value * (slideW.value || 0);
});

onMounted(() => {
  measure();
  window.addEventListener('resize', measure);
  if (total.value > 1) window.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', measure);
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div class="group relative overflow-hidden rounded-2xl border border-[#E8E3DB] bg-[#EFEBE4] shadow-card">
    <div ref="host" class="relative w-full touch-pan-y overflow-hidden select-none" :class="ratioClass"
      :style="{ cursor: total > 1 ? (dragging ? 'grabbing' : 'grab') : 'default' }"
      @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp" @pointerleave="onUp">
      <div class="flex h-full w-full will-change-transform" :style="trackStyle">
        <div v-for="(img, i) in images" :key="img + i" class="relative h-full w-full shrink-0 overflow-hidden">
          <div class="absolute inset-0 will-change-transform" :style="slideStyle(i)">
            <MImage :src="img" :alt="`${alt} ${i + 1}`" fit="contain" backdrop :eager="i === 0"
              img-class="img-zoom" />
          </div>
          <button type="button" class="absolute inset-0 cursor-zoom-in" :aria-label="`查看第 ${i + 1} 张`"
            @click="onImgClick" />
        </div>
      </div>

      <template v-if="total > 1">
        <button type="button" aria-label="上一张"
          class="absolute left-2 top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-lg text-slate-700 shadow-sm backdrop-blur transition hover:bg-white active:scale-95"
          @click.stop="prev">‹</button>
        <button type="button" aria-label="下一张"
          class="absolute right-2 top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-lg text-slate-700 shadow-sm backdrop-blur transition hover:bg-white active:scale-95"
          @click.stop="next">›</button>
        <span class="absolute right-3 top-3 overflow-hidden rounded-full bg-slate-900/55 px-2 py-0.5 text-xs font-medium text-white tabular-nums">
          <AnimatePresence mode="wait" :initial="false">
            <MSpan :key="index" class="inline-block" :initial="enabled ? { y: 10, opacity: 0 } : false"
              :animate="{ y: 0, opacity: 1 }" :exit="enabled ? { y: -10, opacity: 0 } : {}"
              :transition="{ duration: 0.2 }">
              {{ index + 1 }}/{{ total }}
            </MSpan>
          </AnimatePresence>
        </span>
      </template>

      <span class="pointer-events-none absolute bottom-3 right-3 rounded-full bg-white/85 px-2 py-1 text-xs text-slate-600 shadow-sm backdrop-blur">
        拖动 / 点击看大图
      </span>
    </div>

    <div v-if="dots && total > 1" class="flex items-center justify-center gap-1.5 bg-[#FAF8F3] py-2.5">
      <button v-for="(img, i) in images" :key="`dot-${i}`" type="button" :aria-label="`第 ${i + 1} 张`"
        class="relative h-1.5 rounded-full transition-colors"
        :class="i === index ? 'w-6' : 'w-1.5 bg-[#D8D1C5] hover:bg-[#C3BAA9]'" @click="go(i)">
        <MSpan v-if="i === index" layout-id="pc-dot" class="absolute inset-0 rounded-full bg-brand" />
      </button>
    </div>
  </div>
</template>
