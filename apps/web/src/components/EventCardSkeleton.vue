<script setup lang="ts">
/**
 * 场次卡片骨架：只画皮肤（封面 + 标题 + 三行元信息 + 价格行），
 * 形状与真实卡片一致，数据回来时不跳版；闪光动画在 style.css 的 .sk 里，动效关闭时静止。
 */
withDefaults(defineProps<{ delay?: number }>(), { delay: 0 });
</script>

<template>
  <div class="overflow-hidden rounded-2xl border border-[#E8E3DB] bg-white">
    <div class="sk sk-cover relative aspect-[4/3] w-full" :style="{ animationDelay: `${delay}ms` }" />
    <div class="p-4">
      <div class="sk h-4 w-[74%]" :style="{ animationDelay: `${delay + 60}ms` }" />
      <div class="sk mt-2 h-3 w-[46%]" :style="{ animationDelay: `${delay + 100}ms` }" />

      <div class="mt-4 space-y-2">
        <div class="sk h-3 w-[62%]" :style="{ animationDelay: `${delay + 140}ms` }" />
        <div class="sk h-3 w-[70%]" :style="{ animationDelay: `${delay + 180}ms` }" />
        <div class="sk h-3 w-[54%]" :style="{ animationDelay: `${delay + 220}ms` }" />
      </div>

      <div class="mt-4 flex items-end justify-between border-t border-[#F0EBE3] pt-3">
        <div class="space-y-1.5">
          <div class="sk h-4 w-14" :style="{ animationDelay: `${delay + 260}ms` }" />
          <div class="sk h-2.5 w-24" :style="{ animationDelay: `${delay + 300}ms` }" />
        </div>
        <div class="sk h-7 w-16 rounded-lg" :style="{ animationDelay: `${delay + 340}ms` }" />
      </div>
    </div>
  </div>
</template>
