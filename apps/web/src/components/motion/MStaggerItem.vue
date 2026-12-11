<script setup lang="ts">
/**
 * 错峰容器的子项：默认由父级 MStagger 统一调度；
 * 传 self 时改成「每张卡自己判断入镜」（移动端牌堆用的就是这种），并换成弹簧落地。
 */
import { computed } from 'vue';
import { motion } from 'motion-v';
import { SPRING, motionActive } from '../../motion/mv';

const props = withDefaults(
  defineProps<{
    y?: number;
    scale?: number;
    rx?: number;
    /** 自己监听视口，不依赖父级 variants */
    self?: boolean;
    /** self 模式下判定「入镜」的可见比例 */
    amount?: number;
  }>(),
  { y: 22, scale: 0.985, rx: 0, self: false, amount: 0.3 },
);

const MDiv = motion.div;
const enabled = motionActive();

const item = computed(() => ({
  hidden: {
    opacity: 0,
    y: props.y,
    scale: props.scale,
    rotateX: props.rx,
    rotate: props.self ? -6 : 0,
  },
  show: {
    opacity: 1,
    y: 0,
    scale: 1,
    rotateX: 0,
    rotate: 0,
    transition: props.self
      ? { type: 'spring', bounce: 0.42, duration: 0.85 }
      : { ...SPRING.soft, opacity: { duration: 0.36 } },
  },
}));
</script>

<template>
  <MDiv v-if="!self" :variants="enabled ? item : undefined">
    <slot />
  </MDiv>
  <MDiv
    v-else
    :initial="enabled ? 'hidden' : false"
    :while-in-view="enabled ? 'show' : undefined"
    :variants="item"
    :viewport="{ once: true, amount }"
  >
    <slot />
  </MDiv>
</template>
