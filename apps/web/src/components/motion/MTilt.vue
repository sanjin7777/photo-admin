<script setup lang="ts">
/**
 * 3D 倾斜容器：鼠标在卡片上移动时，整卡按指针位置做透视旋转，并叠加一层跟随指针的柔光。
 * 触屏（pointerType=touch）不倾斜，避免手指拖动时卡片乱转。
 * 透视挂在最外层普通 div 上（一次性建立 3D 上下文），内层只做旋转，避免每张卡各建一层合成层。
 */
import { ref } from 'vue';
import { motion, useMotionTemplate, useMotionValue, useSpring, useTransform } from 'motion-v';
import { motionActive } from '../../motion/mv';

const props = withDefaults(
  defineProps<{ max?: number; scale?: number; glare?: boolean }>(),
  { max: 8, scale: 1.02, glare: true },
);

const MDiv = motion.div;
const MSpan = motion.span;
const host = ref<HTMLElement | null>(null);
const hot = ref(false);
const enabled = motionActive();

const px = useMotionValue(0.5);
const py = useMotionValue(0.5);
const lift = useMotionValue(1);
const sheen = useMotionValue(0);

const sx = useSpring(px, { stiffness: 170, damping: 20, mass: 0.7 });
const sy = useSpring(py, { stiffness: 170, damping: 20, mass: 0.7 });
const sl = useSpring(lift, { stiffness: 300, damping: 26, mass: 0.7 });
const ss = useSpring(sheen, { stiffness: 180, damping: 26 });

const rx = useTransform(sy, [0, 1], [props.max, -props.max]);
const ry = useTransform(sx, [0, 1], [-props.max, props.max]);
const transform = useMotionTemplate`rotateX(${rx}deg) rotateY(${ry}deg) scale(${sl})`;
const gx = useTransform(sx, (v) => `${(v * 100).toFixed(2)}%`);
const gy = useTransform(sy, (v) => `${(v * 100).toFixed(2)}%`);
const glareBg = useMotionTemplate`radial-gradient(420px circle at ${gx} ${gy}, rgba(255,255,255,.7), rgba(255,255,255,0) 62%)`;

function onMove(event: PointerEvent): void {
  if (!enabled || event.pointerType !== 'mouse' || !host.value) return;
  const rect = host.value.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  px.set((event.clientX - rect.left) / rect.width);
  py.set((event.clientY - rect.top) / rect.height);
}

function onEnter(): void {
  if (!enabled) return;
  hot.value = true;
  lift.set(props.scale);
  sheen.set(props.glare ? 1 : 0);
}

function onLeave(): void {
  hot.value = false;
  px.set(0.5);
  py.set(0.5);
  lift.set(1);
  sheen.set(0);
}
</script>

<template>
  <div class="relative" :style="hot ? { perspective: '1000px' } : undefined">
    <MDiv
      ref="host"
      class="relative h-full"
      :style="{ transform: hot ? transform : 'none', willChange: hot ? 'transform' : 'auto' }"
      @pointermove="onMove"
      @pointerenter="onEnter"
      @pointerleave="onLeave"
    >
      <slot />
      <MSpan
        class="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
        :style="{ background: glareBg, opacity: ss }"
        aria-hidden="true"
      />
    </MDiv>
  </div>
</template>
