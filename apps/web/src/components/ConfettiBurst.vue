<script setup lang="ts">
/**
 * 礼花：一张铺满父容器的 canvas，向卡片背后撒纸屑。
 * 自己管生命周期，播完自动停 rAF；动效关闭时完全不启动。
 */
import { onBeforeUnmount, onMounted, watch } from 'vue';
import { ref } from 'vue';
import { motionOn } from '../motion';

const props = defineProps<{ active: boolean; density?: number }>();

const canvas = ref<HTMLCanvasElement | null>(null);
const COLORS = ['#BE123C', '#E11D48', '#A16207', '#D9C79A', '#1F1B16', '#0F766E', '#F3D3DB'];

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vr: number;
  color: string;
  round: boolean;
}

let raf = 0;
let started = 0;
let pieces: Piece[] = [];
let ctx: CanvasRenderingContext2D | null = null;
let dpr = 1;

function resize(): void {
  const el = canvas.value;
  if (!el) return;
  const box = el.getBoundingClientRect();
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  el.width = Math.max(1, Math.round(box.width * dpr));
  el.height = Math.max(1, Math.round(box.height * dpr));
  ctx = el.getContext('2d');
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function spawn(): boolean {
  const el = canvas.value;
  if (!el) return false;
  const w = el.clientWidth;
  const h = el.clientHeight;
  // 弹层刚挂载时布局还没落定，尺寸为 0 就推迟一帧再撒，否则纸屑全从 (0,0) 飞出去
  if (w < 80 || h < 80) return false;
  const n = props.density ?? 84;
  pieces = Array.from({ length: n }, () => {
    const dir = Math.random() < 0.5 ? -1 : 1;
    const angle = (-Math.PI / 2) + dir * (0.12 + Math.random() * 0.62);
    const speed = 6.2 + Math.random() * 7.4;
    return {
      x: w / 2 + (Math.random() - 0.5) * w * 0.2,
      y: h * 0.66,
      vx: Math.cos(angle) * speed + (Math.random() - 0.5) * 2.4,
      vy: Math.sin(angle) * speed - Math.random() * 2.6,
      w: 5 + Math.random() * 6,
      h: 3 + Math.random() * 4,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.36,
      color: COLORS[(Math.random() * COLORS.length) | 0],
      round: Math.random() < 0.32,
    };
  });
  started = performance.now();
  return true;
}

function frame(now: number): void {
  const el = canvas.value;
  if (!el || !ctx) return;
  const w = el.clientWidth;
  const h = el.clientHeight;
  ctx.clearRect(0, 0, w, h);

  const age = now - started;
  let alive = 0;
  for (const p of pieces) {
    p.vy += 0.19;
    p.vx *= 0.995;
    p.vy *= 0.997;
    p.x += p.vx;
    p.y += p.vy;
    p.rot += p.vr;
    if (p.y > h + 24 || p.x < -40 || p.x > w + 40) continue;
    alive += 1;

    const fade = age > 2100 ? Math.max(0, 1 - (age - 2100) / 900) : 1;
    ctx.save();
    ctx.globalAlpha = fade * 0.95;
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.fillStyle = p.color;
    if (p.round) {
      ctx.beginPath();
      ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
    }
    ctx.restore();
  }

  if (alive === 0 || age > 3000) {
    ctx.clearRect(0, 0, w, h);
    raf = 0;
    return;
  }
  raf = requestAnimationFrame(frame);
}

function start(attempt = 0): void {
  if (!props.active || !motionOn()) return;
  resize();
  if (!spawn()) {
    if (attempt < 24) {
      raf = requestAnimationFrame(() => start(attempt + 1));
    }
    return;
  }
  if (raf) cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
}

watch(
  () => props.active,
  (on) => {
    if (on) start();
    else if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      const el = canvas.value;
      if (el && ctx) ctx.clearRect(0, 0, el.clientWidth, el.clientHeight);
    }
  },
);

onMounted(() => {
  if (props.active) start();
});

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
});
</script>

<template>
  <canvas ref="canvas" aria-hidden="true" class="pointer-events-none absolute inset-0 h-full w-full" />
</template>
