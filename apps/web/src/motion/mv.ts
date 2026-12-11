/**
 * Motion 动效层（motion.dev 的 Motion for Vue / motion-v）。
 *
 * 它和 `./index.ts` 的 GSAP 层并存：
 *   - GSAP 负责「时间线型」动效（出票、共享封面飞行、滚动批量入场）；
 *   - Motion 负责「声明式 + 物理弹簧」动效（页面转场、悬停倾斜、磁吸、数字滚动、共享布局）。
 *
 * 降级规则沿用 GSAP 层：html[data-motion=off]（或系统减少动态）时，这里所有 helper 都返回
 * 瞬时状态，不产生任何过渡。
 */
import type { Ref } from 'vue';
import { useMotionValue, useScroll, useSpring, useTransform } from 'motion-v';
import type { MotionValue } from 'motion-v';
import { motionEnabled } from './index';

/** 弹簧预设：形状/手感统一在这里调，页面里不要自写数值 */
export const SPRING = {
  /** 默认手感：有回弹但不飘 */
  soft: { type: 'spring', stiffness: 260, damping: 26, mass: 0.9 },
  /** 卡片抬起/按压：快而紧 */
  snappy: { type: 'spring', stiffness: 480, damping: 30, mass: 0.7 },
  /** 大块元素（弹层、页面）：慢一点、带一点过冲 */
  glide: { type: 'spring', stiffness: 150, damping: 24, mass: 1.05 },
  /** 磁吸/光标跟随：非常软，避免抖动 */
  gooey: { type: 'spring', stiffness: 120, damping: 14, mass: 0.6 },
  /** 数字滚动 */
  counter: { type: 'spring', stiffness: 90, damping: 18, mass: 1 },
} as const;

export const EASE_OUT = [0.16, 1, 0.3, 1] as const;

/** 当前是否允许播放动效（off 时所有 helper 直接落终态） */
export function motionActive(): boolean {
  return motionEnabled();
}

/** 页面转场参数：进场从下方浮起 + 轻微虚化，离场快速上滑淡出 */
export function pageTransition(enabled: boolean): {
  initial: Record<string, any> | false;
  animate: Record<string, any>;
  exit: Record<string, any>;
  transition: Record<string, any>;
} {
  if (!enabled) {
    return { initial: false, animate: {}, exit: {}, transition: { duration: 0 } };
  }
  return {
    initial: { opacity: 0, y: 18, scale: 0.994, filter: 'blur(6px)' },
    animate: { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' },
    exit: { opacity: 0, y: -12, scale: 0.996, filter: 'blur(4px)' },
    transition: { ...SPRING.glide, opacity: { duration: 0.22 } },
  };
}

/**
 * 滚动视差：元素在视口内移动时，Y 位移与缩放反向补偿。
 * 返回给 motion 元素的 style 用（MotionValue 直接绑 style 即可）。
 */
export function useParallax(
  target: Ref<HTMLElement | null>,
  options: { distance?: number; scale?: number } = {},
): { y: MotionValue<number>; scale: MotionValue<number> } {
  const distance = options.distance ?? 48;
  const { scrollYProgress } = useScroll({
    target,
    offset: ['start end', 'end start'],
  });
  const y = useTransform(scrollYProgress, [0, 1], [distance, -distance]);
  const scale = useTransform(scrollYProgress, [0, 1], [options.scale ?? 1.08, 1]);
  return { y, scale };
}

/** 鼠标在元素内的归一化位置（0~1），供倾斜/聚光使用 */
export function usePointerPair(): {
  x: MotionValue<number>;
  y: MotionValue<number>;
  set: (el: HTMLElement, event: PointerEvent) => void;
  reset: () => void;
} {
  const x = useMotionValue(0.5);
  const y = useMotionValue(0.5);
  return {
    x,
    y,
    set(el: HTMLElement, event: PointerEvent): void {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      x.set((event.clientX - rect.left) / rect.width);
      y.set((event.clientY - rect.top) / rect.height);
    },
    reset(): void {
      x.set(0.5);
      y.set(0.5);
    },
  };
}

/** 把一个 0~1 的 MotionValue 平滑成弹簧值（用于聚光/倾斜的跟手） */
export function useSmooth(v: MotionValue<number>): MotionValue<number> {
  return useSpring(v, { stiffness: 180, damping: 22, mass: 0.8 });
}
