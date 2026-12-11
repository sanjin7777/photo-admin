<script setup lang="ts">
/**
 * 磁吸容器：指针靠近时元素朝指针方向轻微偏移，离开弹回。
 * 常用于主按钮、底部导航、返回按钮。
 */
import { ref } from 'vue';
import { motion, useMotionTemplate, useMotionValue, useSpring } from 'motion-v';
import { SPRING, motionActive } from '../../motion/mv';

const props = withDefaults(defineProps<{ strength?: number; max?: number }>(), {
  strength: 0.22,
  max: 14,
});

const MDiv = motion.div;
const host = ref<HTMLElement | null>(null);
const enabled = motionActive();

const x = useMotionValue(0);
const y = useMotionValue(0);
const sx = useSpring(x, SPRING.gooey);
const sy = useSpring(y, SPRING.gooey);
const transform = useMotionTemplate`translate3d(${sx}px, ${sy}px, 0)`;

function onMove(event: PointerEvent): void {
  if (!enabled || event.pointerType !== 'mouse' || !host.value) return;
  const rect = host.value.getBoundingClientRect();
  const dx = (event.clientX - (rect.left + rect.width / 2)) * props.strength;
  const dy = (event.clientY - (rect.top + rect.height / 2)) * props.strength;
  const clamp = (v: number): number => Math.max(-props.max, Math.min(props.max, v));
  x.set(clamp(dx));
  y.set(clamp(dy));
}

function onLeave(): void {
  x.set(0);
  y.set(0);
}
</script>

<template>
  <MDiv
    ref="host"
    class="inline-block"
    :style="{ transform }"
    @pointermove="onMove"
    @pointerleave="onLeave"
  >
    <slot />
  </MDiv>
</template>
