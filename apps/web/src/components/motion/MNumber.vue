<script setup lang="ts">
/**
 * 弹簧数字：积分、票数等数值变化时用弹簧逼近目标，而不是瞬间跳变。
 * 用 animate() 驱动一个本地 ref，避免 MotionValue 在模板里再包一层。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { animate } from 'motion-v';
import { motionActive } from '../../motion/mv';

const props = withDefaults(defineProps<{ value: number; decimals?: number; fromZero?: boolean }>(), {
  decimals: 0,
  fromZero: false,
});

const display = ref(props.fromZero ? 0 : Number(props.value) || 0);
let stop: (() => void) | null = null;

function run(next: number): void {
  stop?.();
  const target = Number(next) || 0;
  if (!motionActive() || !Number.isFinite(target)) {
    display.value = target;
    return;
  }
  const controls = animate(display.value, target, {
    type: 'spring',
    stiffness: 78,
    damping: 19,
    mass: 1.05,
    onUpdate: (v: number) => {
      display.value = v;
    },
  });
  stop = () => controls.stop();
}

watch(
  () => props.value,
  (next) => run(next),
  { immediate: true },
);

onBeforeUnmount(() => stop?.());

const text = computed(() => display.value.toFixed(props.decimals));
</script>

<template>
  <span class="tabular-nums">{{ text }}</span>
</template>
