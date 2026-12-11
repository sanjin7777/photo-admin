<script setup lang="ts">
/**
 * 数字滚动：积分余额、结算价格、票数。
 * 首次拿到真实值时直接落位（snap），之后的变化才滚动——
 * 否则「加载中 0 → 16」的空转会被误读成余额在跳动。
 */
import { computed, ref, watch } from 'vue';
import { useCountUp } from '../motion';

const props = withDefaults(
  defineProps<{
    value: number | null | undefined;
    format?: (n: number) => string;
    duration?: number;
  }>(),
  { duration: 520 },
);

const settled = ref(false);
const { value: current, snap } = useCountUp(() => (settled.value ? Number(props.value ?? 0) : 0), {
  duration: props.duration,
});

watch(
  () => props.value,
  (next) => {
    if (next == null || settled.value) return;
    settled.value = true;
    snap(Number(next));
  },
  { immediate: true },
);

const text = computed(() => {
  if (props.value == null) return '—';
  const n = settled.value ? current.value : Number(props.value);
  return props.format ? props.format(n) : String(Math.round(n));
});
</script>

<template>
  <span class="tabular-nums">{{ text }}</span>
</template>
