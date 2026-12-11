<script setup lang="ts">
/**
 * 图片加载动效壳：骨架微光 → 加载完成淡入 + 轻微缩放。
 * 竖版海报可选 backdrop（自身模糊铺底），避免 contain 后两侧留白。
 * 关闭动效（html[data-motion=off] / 系统减少动态）时直接呈现终态，不做骨架。
 */
import { ref, watch } from 'vue';
import { motion } from 'motion-v';
import { motionActive } from '../motion/mv';

const props = withDefaults(
  defineProps<{
    src: string;
    alt?: string;
    fit?: 'cover' | 'contain';
    backdrop?: boolean;
    eager?: boolean;
    imgClass?: string;
    /** 小尺寸缩略图关掉扫光，只做淡入 */
    shimmer?: boolean;
    /** 加载失败文案，传空串则不显示 */
    failedText?: string;
  }>(),
  { alt: '', fit: 'cover', backdrop: false, eager: false, imgClass: '', shimmer: true, failedText: '暂无海报' },
);

const MImg = motion.img;
const enabled = motionActive();
const loaded = ref(false);
const failed = ref(false);
const imgEl = ref<HTMLImageElement | null>(null);

watch(
  () => props.src,
  () => {
    loaded.value = false;
    failed.value = false;
  },
);

function onLoad(): void {
  loaded.value = true;
}

defineExpose({ img: imgEl, loaded });
</script>

<template>
  <div class="m-image relative h-full w-full overflow-hidden bg-[#EFEBE4]">
    <template v-if="!failed">
      <img v-if="backdrop && src" :src="src" alt="" aria-hidden="true" draggable="false"
        class="absolute inset-0 h-full w-full scale-110 object-cover opacity-45 blur-lg" />
      <MImg
        ref="imgEl"
        :src="src"
        :alt="alt"
        :draggable="false"
        :loading="eager ? 'eager' : 'lazy'"
        decoding="async"
        :class="[
          'relative h-full w-full select-none',
          fit === 'contain' ? 'object-contain' : 'object-cover',
          imgClass,
        ]"
        :initial="enabled ? { opacity: 0, scale: fit === 'contain' ? 1.02 : 1.06 } : false"
        :animate="loaded || !enabled ? { opacity: 1, scale: 1 } : {}"
        :transition="{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }"
        @load="onLoad"
        @error="failed = true"
      />
      <span v-if="enabled && !loaded && shimmer" aria-hidden="true" class="m-image__shimmer" />
    </template>
    <div v-else-if="failedText" class="flex h-full w-full items-center justify-center text-[11px] tracking-[0.22em] text-[#B5AEA2]">
      暂无海报
    </div>
  </div>
</template>
