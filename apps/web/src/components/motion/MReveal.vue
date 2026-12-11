<script setup lang="ts">
/**
 * 滚动入场：元素进入视口时从下方浮起 + 去虚化，只播一次。
 * 相比 GSAP ScrollTrigger 版本，这里用 Motion 的 whileInView，组件化后页面不用手写 observer。
 */
import { computed } from 'vue';
import { motion } from 'motion-v';
import { EASE_OUT, motionActive } from '../../motion/mv';

const props = withDefaults(
  defineProps<{ y?: number; delay?: number; blur?: boolean; amount?: number; duration?: number }>(),
  { y: 26, delay: 0, blur: true, amount: 0.2, duration: 0.75 },
);

const MDiv = motion.div;
const enabled = motionActive();

const hidden = computed(() => ({
  opacity: 0,
  y: props.y,
  filter: props.blur ? 'blur(8px)' : 'blur(0px)',
}));

const show = computed(() => ({
  opacity: 1,
  y: 0,
  filter: 'blur(0px)',
  transition: { duration: props.duration, ease: EASE_OUT, delay: props.delay },
}));
</script>

<template>
  <MDiv
    :initial="enabled ? hidden : false"
    :while-in-view="enabled ? show : undefined"
    :viewport="{ once: true, amount }"
  >
    <slot />
  </MDiv>
</template>
