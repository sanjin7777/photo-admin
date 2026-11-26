<script setup lang="ts">
/**
 * 列表里的图片缩略图：点一下看大图（同组可左右切换、可缩放、可下载）。
 *
 * 为什么不再直接用 `<img>`：36px 的方块只够判断「有没有图」，运营核对模特长相、
 * 场景布置、海报封面时根本看不清，过去要绕到编辑弹窗里才看得到原图。
 * 这里直接用 Element Plus 的 `el-image`：预览层是它自带的，不用我们再写一个灯箱，
 * 而且 `preview-teleported` 会把预览层挂到 body，能盖住 el-dialog（缩略图大量出现在
 * 弹窗内，不 teleport 就会被弹窗的 overflow 裁掉）。
 */
import { computed } from 'vue';

const props = withDefaults(defineProps<{
  /** 同一组图的完整地址列表：预览时按这条列表左右切换 */
  urls: string[];
  /** 当前缩略图在 urls 里的下标，决定打开预览时停在哪一张 */
  index?: number;
  /** 缩略图尺寸类（Tailwind），默认 36px 见方 */
  sizeClass?: string;
  /** 加载失败时的占位文案 */
  fallback?: string;
}>(), { index: 0, sizeClass: 'h-9 w-9', fallback: '失效' });

const src = computed(() => props.urls[props.index] ?? '');
</script>

<template>
  <el-image
    v-if="src"
    :src="src"
    :preview-src-list="urls"
    :initial-index="index"
    preview-teleported
    hide-on-click-modal
    fit="cover"
    :class="[sizeClass, 'cursor-zoom-in rounded ring-1 ring-slate-200']"
  >
    <template #error>
      <div :class="[sizeClass, 'flex items-center justify-center rounded bg-slate-100 text-[11px] text-slate-400']">
        {{ fallback }}
      </div>
    </template>
  </el-image>
</template>
