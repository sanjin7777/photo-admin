<script setup lang="ts">
/**
 * 空态：给一个形状 + 一句说明 + 一个动作。
 *
 * 「暂无数据」四个字既不说原因也不给下一步，运营只能去猜。
 * 这里强制模板带一个可执行动作（默认插槽），避免空态成为死胡同。
 */
import Icon from './Icon.vue';

withDefaults(
  defineProps<{
    icon?: string;
    title: string;
    description?: string;
  }>(),
  { icon: 'camera' },
);
</script>

<template>
  <div class="flex flex-col items-center justify-center px-6 py-14 text-center">
    <span class="grid h-12 w-12 place-items-center rounded-full border border-line bg-slate-50 text-slate-400">
      <Icon :name="icon" :size="20" :stroke-width="1.4" />
    </span>
    <p class="mt-3.5 text-[13.5px] font-medium text-ink">{{ title }}</p>
    <p v-if="description" class="mt-1 max-w-sm text-[12px] leading-5 text-slate-500">
      {{ description }}
    </p>
    <div class="mt-4 flex items-center gap-2">
      <slot />
    </div>
  </div>
</template>
