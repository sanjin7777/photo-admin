/**
 * 动效组合式函数：页面只写「要什么效果」，参数都收在这里。
 * 所有函数在没有 ref / 关闭动效时都安全退化为「直接到位」。
 */
import { onMounted, onScopeDispose, watch, type Ref } from 'vue';
import { EASE, ScrollTrigger, SplitText, gsap, motionOn } from './gsap';

type MaybeEl = Ref<HTMLElement | null | undefined>;

/** 磁吸按钮：光标进入半径后按钮向光标偏移，离开弹回 */
export function useMagnetic(
  el: MaybeEl,
  options: { strength?: number; radius?: number } = {},
): void {
  const strength = options.strength ?? 0.22;
  const radius = options.radius ?? 90;
  let dispose: (() => void) | undefined;

  const attach = (node: HTMLElement | null | undefined): void => {
    dispose?.();
    dispose = undefined;
    if (!node || !motionOn() || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const xTo = gsap.quickTo(node, 'x', { duration: 0.45, ease: EASE.out });
    const yTo = gsap.quickTo(node, 'y', { duration: 0.45, ease: EASE.out });

    const onMove = (event: PointerEvent): void => {
      const rect = node.getBoundingClientRect();
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist > rect.width / 2 + radius) {
        xTo(0);
        yTo(0);
        return;
      }
      xTo(dx * strength);
      yTo(dy * strength);
    };
    const onLeave = (): void => {
      gsap.to(node, { x: 0, y: 0, duration: 0.7, ease: 'elastic.out(1, 0.55)' });
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    node.addEventListener('pointerleave', onLeave);
    dispose = () => {
      window.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
      gsap.set(node, { clearProps: 'transform' });
    };
  };

  watch(el, (node) => attach(node), { immediate: true, flush: 'post' });
  onScopeDispose(() => dispose?.());
}

/** 卡片轻微 3D 倾斜：跟随指针，最多 ±max 度 */
export function useTilt(el: MaybeEl, max = 4): void {
  let dispose: (() => void) | undefined;
  const attach = (node: HTMLElement | null | undefined): void => {
    dispose?.();
    dispose = undefined;
    if (!node || !motionOn() || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const rx = gsap.quickTo(node, 'rotationX', { duration: 0.5, ease: EASE.out });
    const ry = gsap.quickTo(node, 'rotationY', { duration: 0.5, ease: EASE.out });
    const onMove = (event: PointerEvent): void => {
      const rect = node.getBoundingClientRect();
      rx(((event.clientY - rect.top) / rect.height - 0.5) * -max * 2);
      ry(((event.clientX - rect.left) / rect.width - 0.5) * max * 2);
    };
    const onLeave = (): void => {
      gsap.to(node, { rotationX: 0, rotationY: 0, duration: 0.8, ease: 'elastic.out(1, 0.6)' });
    };
    node.addEventListener('pointermove', onMove, { passive: true });
    node.addEventListener('pointerleave', onLeave);
    dispose = () => {
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
    };
  };
  watch(el, (node) => attach(node), { immediate: true, flush: 'post' });
  onScopeDispose(() => dispose?.());
}

/** 滚动视差：元素在视口内上下偏移 from→to */
export function useParallax(el: MaybeEl, options: { from?: number; to?: number; scale?: number } = {}): void {
  let tween: gsap.core.Tween | undefined;
  onMounted(() => {
    const node = el.value;
    if (!node || !motionOn()) return;
    tween = gsap.fromTo(
      node,
      { y: options.from ?? 24 },
      {
        y: options.to ?? -24,
        scale: options.scale ?? 1.06,
        ease: 'none',
        scrollTrigger: { trigger: node, start: 'top bottom', end: 'bottom top', scrub: 0.6 },
      },
    );
  });
  onScopeDispose(() => {
    tween?.scrollTrigger?.kill();
    tween?.kill();
  });
}

/**
 * 快速滚动时的「胶片走带」倾斜：滚得越快，内容越斜，停下回正。
 * 只在桌面 + 开启动效时生效。
 *
 * 关键：ScrollTrigger 的 onUpdate 只在滚动时触发，如果只在里面写目标值，
 * 滚停之后就没有下一次回调把它拉回 0 —— 列表会一直歪着。
 * 所以这里用一条常驻衰减循环：滚动把速度灌进 target，循环每帧把 target 衰减，
 * 足够小时归零并自行停掉，既保证回正也避免空转。
 */
export function useVelocitySkew(el: MaybeEl, max = 0.8): void {
  let trigger: ScrollTrigger | undefined;
  let raf = 0;
  let target = 0;

  onMounted(() => {
    const node = el.value;
    if (!node || !motionOn()) return;

    const apply = gsap.quickTo(node, 'skewY', { duration: 0.35, ease: 'power3.out' });

    const tick = (): void => {
      target *= 0.9;
      if (Math.abs(target) < 0.03) {
        target = 0;
        apply(0);
        raf = 0;
        return;
      }
      apply(target);
      raf = requestAnimationFrame(tick);
    };

    trigger = ScrollTrigger.create({
      trigger: node,
      start: 'top bottom',
      end: 'bottom top',
      onUpdate: (self) => {
        const v = gsap.utils.clamp(-max, max, self.getVelocity() / 4200);
        if (Math.abs(v) < 0.05) return;
        target = v;
        if (!raf) raf = requestAnimationFrame(tick);
      },
      onLeave: () => { target = 0; apply(0); },
      onLeaveBack: () => { target = 0; apply(0); },
    });
  });

  onScopeDispose(() => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    trigger?.kill();
    const node = el.value;
    if (node) gsap.set(node, { clearProps: 'skewY' });
  });
}

/**
 * 滚动速度驱动的「3D 纸片」倾斜：滚得快时每张卡按滚速向内翻转，
 * 停下逐帧衰减回正。与 useVelocitySkew 的区别是它作用在卡片自身的
 * rotationX / translateZ 上（需要祖先有 perspective），做 Motion 那种 planes 观感。
 */
export function useVelocityTilt(
  el: MaybeEl,
  options: { selector?: string; max?: number } = {},
): void {
  let trigger: ScrollTrigger | undefined;
  let raf = 0;
  let target = 0;
  const cache = new WeakMap<
    HTMLElement,
    { rx: (v: number) => void; z: (v: number) => void }
  >();

  onMounted(() => {
    const node = el.value;
    if (!node || !motionOn()) return;
    const selector = options.selector ?? '.ev-plane';
    const max = options.max ?? 8;

    const collect = () => {
      const items = [...node.querySelectorAll<HTMLElement>(selector)];
      return items.map((item, index) => {
        let set = cache.get(item);
        if (!set) {
          gsap.set(item, { transformPerspective: 1200, transformOrigin: '50% 60%' });
          set = {
            rx: gsap.quickTo(item, 'rotationX', { duration: 0.55, ease: 'power3.out' }),
            z: gsap.quickTo(item, 'z', { duration: 0.55, ease: 'power3.out' }),
          };
          cache.set(item, set);
        }
        return { set, index };
      });
    };

    const settle = () => {
      for (const { set } of collect()) {
        set.rx(0);
        set.z(0);
      }
    };

    const tick = () => {
      target *= 0.9;
      if (Math.abs(target) < 0.02) {
        target = 0;
        settle();
        raf = 0;
        return;
      }
      for (const { set, index } of collect()) {
        set.rx(target * (1 + (index % 3) * 0.18));
        set.z(target * -1.6);
      }
      raf = requestAnimationFrame(tick);
    };

    trigger = ScrollTrigger.create({
      trigger: node,
      start: 'top bottom',
      end: 'bottom top',
      onUpdate: (self) => {
        const v = gsap.utils.clamp(-max, max, self.getVelocity() / 900);
        if (Math.abs(v) < 0.4) return;
        target = v;
        if (!raf) raf = requestAnimationFrame(tick);
      },
      onLeave: () => { target = 0; settle(); },
      onLeaveBack: () => { target = 0; settle(); },
    });
  });

  onScopeDispose(() => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    trigger?.kill();
  });
}

/** 标题按行（或字符）升起：SplitText + mask 感 */
export function useHeadline(el: MaybeEl, options: { type?: 'lines' | 'chars'; delay?: number } = {}): void {
  let split: SplitText | undefined;
  let tween: gsap.core.Timeline | undefined;
  onMounted(() => {
    const node = el.value;
    if (!node) return;
    if (!motionOn()) return;
    split = SplitText.create(node, {
      type: options.type ?? 'lines',
      linesClass: 'm-line',
      charsClass: 'm-char',
    });
    const targets = options.type === 'chars' ? split.chars : split.lines;
    tween = gsap.timeline({ delay: options.delay ?? 0.08 });
    tween.from(targets, {
      yPercent: 110,
      opacity: 0,
      duration: 0.9,
      stagger: options.type === 'chars' ? 0.018 : 0.08,
      ease: EASE.out,
    });
  });
  onScopeDispose(() => {
    tween?.kill();
    split?.revert();
  });
}

/** 容器内子元素错峰入场（进入视口时触发一次） */
export function useStagger(
  root: MaybeEl,
  options: { selector?: string; y?: number; stagger?: number; delay?: number; from?: 'start' | 'first' } = {},
): void {
  const selector = options.selector ?? '[data-rise]';
  let tl: gsap.core.Timeline | undefined;
  onMounted(() => {
    const node = root.value;
    if (!node) return;
    const items = Array.from(node.querySelectorAll<HTMLElement>(selector));
    if (!items.length) return;
    if (!motionOn()) {
      gsap.set(items, { opacity: 1, y: 0 });
      return;
    }
    gsap.set(items, { opacity: 0, y: options.y ?? 22 });
    tl = gsap.timeline({
      delay: options.delay ?? 0,
      scrollTrigger: { trigger: node, start: 'top 92%', once: true },
    });
    tl.to(items, {
      opacity: 1,
      y: 0,
      duration: 0.86,
      stagger: options.stagger ?? 0.06,
      ease: EASE.out,
      clearProps: 'transform',
    });
  });
  onScopeDispose(() => {
    tl?.scrollTrigger?.kill();
    tl?.kill();
  });
}

/** 校验失败时的横向抖动 */
export function useShake(el: MaybeEl): () => void {
  return () => {
    const node = el.value;
    if (!node || !motionOn()) return;
    gsap.fromTo(node, { x: 0 }, {
      x: 6,
      duration: 0.06,
      repeat: 5,
      yoyo: true,
      ease: 'power1.inOut',
      onComplete: () => {
        gsap.set(node, { x: 0 });
      },
    });
  };
}
