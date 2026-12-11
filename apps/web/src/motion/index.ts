/**
 * 前台动效层入口。
 *
 * 三条降级路径：
 *   - 默认 full：本站以「好看/炫酷」为目标，系统减弱动态、省流量模式都不再自动降级
 *   - URL 带 `?motion=off` / `?motion=slow` → 验收、演示与弱机排查用
 *
 * off 模式下 GSAP 全局时间线被调到瞬时完成，所有补间立刻落到终态。
 */
import { onScopeDispose, ref, toValue, watch } from 'vue';
import type { MaybeRefOrGetter, Ref } from 'vue';
import { ScrollTrigger, applySpeed, currentMode, gsap, motionOn } from './gsap';
import type { MotionMode } from './gsap';

export type { MotionMode } from './gsap';
export { EASE, currentMode, motionOn } from './gsap';
export { gsap, ScrollTrigger, SplitText, Flip } from './gsap';
export * from './hooks';

const MODE_ATTR = 'data-motion';
/** 列表→详情共享封面的交接票据：只在 2 秒内有效，避免「点了 A 却从 B 的旧坐标飞出来」 */
const SHARED_KEY = 'pe:shared-cover';
const SHARED_TTL = 2000;

interface SharedSnapshot {
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scrollY: number;
  at: number;
}

export function resolveMotionMode(): MotionMode {
  if (typeof window === 'undefined') return 'off';
  const param = new URLSearchParams(window.location.search).get('motion');
  if (param === 'off' || param === 'slow') return param;
  // 这是一个「要好看」的站点：系统「减弱动态效果」与省流量模式都不再关掉动效，
  // 只保留 URL 上的显式开关（?motion=off / ?motion=slow）——验收、演示和弱机排查用。
  return 'full';
}

/** 在 main.ts 里调用一次：写 html[data-motion]，并把速度写进 GSAP 全局时间线 */
export function applyMotionMode(): MotionMode {
  const mode = resolveMotionMode();
  document.documentElement.setAttribute(MODE_ATTR, mode);
  applySpeed();
  return mode;
}

export function motionEnabled(): boolean {
  return document.documentElement.getAttribute(MODE_ATTR) !== 'off';
}

/** 数字滚动：积分余额、票数。首次落位用 snap，之后的变化才滚动 */
export function useCountUp(
  source: MaybeRefOrGetter<number>,
  options: { duration?: number } = {},
): { value: Ref<number>; snap: (next: number) => void } {
  const value = ref(0);
  const duration = options.duration ?? 560;
  let tween: gsap.core.Tween | undefined;

  const snap = (next: number): void => {
    tween?.kill();
    value.value = Number(next) || 0;
  };

  const run = (): void => {
    tween?.kill();
    const target = Number(toValue(source)) || 0;
    if (!motionEnabled() || Math.abs(target - value.value) < 0.5) {
      value.value = target;
      return;
    }
    const state = { n: value.value };
    tween = gsap.to(state, {
      n: target,
      duration: duration / 1000,
      ease: 'expo.out',
      onUpdate: () => {
        value.value = state.n;
      },
    });
  };

  const stop = watch(() => toValue(source), run, { immediate: true });
  onScopeDispose(() => {
    tween?.kill();
    stop();
  });
  return { value, snap };
}

/* ---------- 列表→详情的共享封面 ---------- */

export function rememberCover(el: HTMLElement | null, src: string): void {
  if (!motionEnabled() || !el || !src) return;
  const rect = el.getBoundingClientRect();
  if (rect.width < 48 || rect.height < 48) return;
  const snapshot: SharedSnapshot = {
    src,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    scrollY: window.scrollY,
    at: Date.now(),
  };
  try {
    sessionStorage.setItem(SHARED_KEY, JSON.stringify(snapshot));
  } catch {
    // 隐私模式下 sessionStorage 可能不可用：没有交接票据就退化成普通转场
  }
}

function takeCover(): SharedSnapshot | null {
  try {
    const raw = sessionStorage.getItem(SHARED_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(SHARED_KEY);
    const parsed = JSON.parse(raw) as SharedSnapshot;
    if (!parsed?.src || Date.now() - parsed.at > SHARED_TTL) return null;
    if (!parsed.width || !parsed.height) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 详情页挂载后调用：浮层图片从卡片封面位置变形飞到详情海报位置。
 * 除了位移与尺寸，同时补间圆角与阴影，看起来是「同一张图长过去了」。
 */
export async function playCoverFly(target: HTMLElement | null): Promise<void> {
  if (!motionEnabled() || !target) return;
  const snapshot = takeCover();
  if (!snapshot) return;
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const flyer = document.createElement('img');
  flyer.src = snapshot.src;
  flyer.alt = '';
  flyer.className = 'm-fly';
  flyer.style.left = `${snapshot.x}px`;
  flyer.style.top = `${snapshot.y}px`;
  flyer.style.width = `${snapshot.width}px`;
  flyer.style.height = `${snapshot.height}px`;
  flyer.style.borderRadius = '16px';
  document.body.appendChild(flyer);
  target.style.visibility = 'hidden';

  try {
    await new Promise<void>((resolve) => {
      gsap.fromTo(
        flyer,
        { left: snapshot.x, top: snapshot.y, width: snapshot.width, height: snapshot.height, borderRadius: 16 },
        {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          borderRadius: 20,
          duration: 0.62,
          ease: 'expo.out',
          onComplete: resolve,
        },
      );
      gsap.fromTo(flyer, { opacity: 0.4, scale: 1.02 }, { opacity: 1, scale: 1, duration: 0.32, ease: 'power2.out' });
    });
  } finally {
    flyer.remove();
    target.style.visibility = '';
  }
}

/* ---------- 滚动入场 ---------- */

/**
 * 详情海报入场：像暗房显影——纸色压住海报，照片由虚到实，最后一道斜光扫过。
 * 关键：纸层在挂载时就铺上，图片/数据晚到也能接上，避免「先看到静态图、动画像没发生」。
 */
const revealing = new WeakSet<HTMLElement>();

export async function revealPoster(el: HTMLElement | null): Promise<void> {
  if (!el || !motionEnabled() || revealing.has(el)) return;
  revealing.add(el);

  el.querySelectorAll('.m-poster-wash, .m-poster-streak').forEach((n) => n.remove());

  const wash = document.createElement('div');
  wash.className = 'm-poster-wash';
  const streak = document.createElement('span');
  streak.className = 'm-poster-streak';
  el.append(wash, streak);

  const img = await waitForImage(el, 5200);
  if (!img) {
    gsap.to([wash, streak], {
      opacity: 0,
      duration: 0.3,
      onComplete: () => {
        wash.remove();
        streak.remove();
        revealing.delete(el);
      },
    });
    return;
  }

  const tl = gsap.timeline({
    onComplete: () => {
      wash.remove();
      streak.remove();
      revealing.delete(el);
    },
  });
  tl.fromTo(
    img,
    { scale: 1.08, filter: 'blur(22px) saturate(.35) brightness(1.18)' },
    { scale: 1, filter: 'blur(0px) saturate(1) brightness(1)', duration: 1.15, ease: 'expo.out', clearProps: 'filter' },
    0,
  )
    .fromTo(wash, { opacity: 1 }, { opacity: 0, duration: 0.85, ease: 'power2.out' }, 0.08)
    .fromTo(
      streak,
      { x: -streak.offsetWidth * 1.2, opacity: 0 },
      {
        x: el.clientWidth * 1.05,
        opacity: 1,
        duration: 1.15,
        ease: 'power2.inOut',
      },
      0.1,
    )
    .to(streak, { opacity: 0, duration: 0.32 }, 1.12);
}

/** 等正文图真正可解码：轮播里先跳过模糊铺底那张 */
async function waitForImage(el: HTMLElement, timeoutMs: number): Promise<HTMLImageElement | null> {
  const pick = () =>
    el.querySelector<HTMLImageElement>('.m-image img:not([aria-hidden])') ?? el.querySelector<HTMLImageElement>('img');
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const img = pick();
    if (img && img.complete && img.naturalWidth > 0) return img;
    await new Promise((r) => setTimeout(r, 80));
  }
  return pick();
}

/**
 * 给容器内 [data-reveal] 元素挂入场动画（滚回去不重播）。
 *
 * 首屏可见的元素不交给 ScrollTrigger：它依赖滚动事件，标签页在后台或
 * 首帧尚未稳定时可能不触发，会让正文永远停在 opacity:0。这里延迟到
 * 布局稳定后再分类，并给一条兜底：仍在视口内的一律显形。
 */
export function observeReveal(scope: HTMLElement | null): void {
  if (!motionEnabled() || !scope) return;
  const targets = Array.from(scope.querySelectorAll<HTMLElement>('[data-reveal]'));
  if (!targets.length) return;

  const run = (): void => {
    const vh = window.innerHeight || 720;
    const inView = (el: HTMLElement): boolean => {
      const r = el.getBoundingClientRect();
      return r.top < vh * 0.94 && r.bottom > 0;
    };

    const visible = targets.filter(inView);
    const below = targets.filter((el) => !inView(el));

    if (visible.length) {
      gsap.set(visible, { opacity: 0, y: 20 });
      gsap.to(visible, {
        opacity: 1,
        y: 0,
        duration: 0.7,
        stagger: 0.08,
        ease: 'power3.out',
        clearProps: 'transform',
        onComplete: () => visible.forEach((el) => el.classList.add('is-revealed')),
      });
    }

    if (!below.length) return;
    gsap.set(below, { opacity: 0, y: 28 });
    ScrollTrigger.batch(below, {
      start: 'top 88%',
      once: true,
      onEnter: (batch) => {
        gsap.to(batch, {
          opacity: 1,
          y: 0,
          duration: 0.9,
          stagger: 0.09,
          ease: 'expo.out',
          clearProps: 'transform',
          onComplete: () => {
            batch.forEach((el) => el.classList.add('is-revealed'));
          },
        });
      },
    });
  };

  // 等图片/骨架把高度撑起来再判可见性，否则首屏内容会被误判成「在下方」
  window.setTimeout(run, 260);

  // 兜底：1.8s 后还在视口里却没出现的，直接显形（后台标签、滚动事件丢失时保命）
  window.setTimeout(() => {
    const vh = window.innerHeight || 720;
    targets.forEach((el) => {
      if (el.classList.contains('is-revealed')) return;
      const r = el.getBoundingClientRect();
      if (Number(getComputedStyle(el).opacity) < 0.05 && r.top < vh && r.bottom > 0) {
        gsap.to(el, { opacity: 1, y: 0, duration: 0.45, clearProps: 'transform' });
        el.classList.add('is-revealed');
      }
    });
  }, 1800);
}

/** 每次路由切换后清理滚动触发器，避免旧页面的触发器继续算位置 */
export function resetScrollTriggers(): void {
  ScrollTrigger.getAll().forEach((trigger) => trigger.kill());
}
