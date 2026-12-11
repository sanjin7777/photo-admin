<script setup lang="ts">
/**
 * 页头：眉标（工作台 · 模块）+ 标题 + 一句说明 + 右侧主操作。
 *
 * 三个作用：① 让每个页面都知道自己在哪个工作台；② 用一句话说清「这个页面能干什么」，
 * 减少运营来回问；③ 把主操作固定在右上角，22 个页面位置一致。
 */
defineProps<{
  /** 眉标，例「摄影会 · 场次」 */
  eyebrow?: string;
  title: string;
  description?: string;
}>();
</script>

<template>
  <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
    <div class="min-w-0">
      <p
        v-if="eyebrow"
        class="mb-1.5 text-[10.5px] font-medium uppercase tracking-[0.16em] text-slate-500"
      >
        {{ eyebrow }}
      </p>
      <h1 class="text-[20px] font-semibold leading-tight tracking-[-0.01em] text-ink">
        {{ title }}
      </h1>
      <p v-if="description" class="mt-1.5 max-w-2xl text-[12.5px] leading-5 text-slate-500">
        {{ description }}
      </p>
    </div>
    <div class="flex shrink-0 flex-wrap items-center gap-2">
      <slot />
    </div>
  </header>
</template>
