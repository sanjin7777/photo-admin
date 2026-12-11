<script setup lang="ts">
/**
 * 错峰容器：子项（MStaggerItem）按 stagger 秒依次进场。
 * 用 Motion 的 variants 传播，父级只负责「什么时候开始」，子级各自决定「怎么动」。
 */
import { computed } from 'vue';
import { motion } from 'motion-v';
import { motionActive } from '../../motion/mv';

const props = withDefaults(
  defineProps<{ stagger?: number; delay?: number; amount?: number; once?: boolean }>(),
  { stagger: 0.06, delay: 0.04, amount: 0.12, once: true },
);

const MDiv = motion.div;
const enabled = motionActive();

const container = computed(() => ({
  hidden: {},
  show: {
    transition: { staggerChildren: props.stagger, delayChildren: props.delay },
  },
}));
</script>

<template>
  <MDiv
    :initial="enabled ? 'hidden' : false"
    :while-in-view="enabled ? 'show' : undefined"
    :variants="container"
    :viewport="{ once, amount }"
  >
    <slot />
  </MDiv>
</template>
