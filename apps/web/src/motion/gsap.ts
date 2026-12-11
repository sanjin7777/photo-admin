/**
 * GSAP 单例：插件注册、全局缓动、速度控制。
 *
 * 只在前台 apps/web 使用；后台管理端保持静态，不引入任何动画。
 * 3.13 起全部插件免费商用（含 SplitText / ScrollTrigger / Flip / MotionPath）。
 */
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import { Flip } from 'gsap/Flip';
import { MotionPathPlugin } from 'gsap/MotionPathPlugin';
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin';

gsap.registerPlugin(ScrollTrigger, SplitText, Flip, MotionPathPlugin, DrawSVGPlugin);

gsap.defaults({ ease: 'expo.out', duration: 0.62 });

/** 全站统一手感：出门用 expo，回弹只在「值得惊喜」的地方用 back */
export const EASE = {
  out: 'expo.out',
  soft: 'power3.out',
  pop: 'back.out(1.6)',
  press: 'back.out(2.2)',
} as const;

export type MotionMode = 'full' | 'slow' | 'off';

const SPEED: Record<MotionMode, number> = { full: 1, slow: 2.6, off: 1200 };

export function currentMode(): MotionMode {
  if (typeof document === 'undefined') return 'full';
  const value = document.documentElement.getAttribute('data-motion');
  return value === 'slow' || value === 'off' ? value : 'full';
}

export function motionOn(): boolean {
  return currentMode() !== 'off';
}

/** 把速度写进全局时间线：slow 时整条时间线放慢，off 时视作瞬时完成 */
export function applySpeed(): void {
  gsap.globalTimeline.timeScale(1 / SPEED[currentMode()]);
}

export function killScrollTriggers(): void {
  ScrollTrigger.getAll().forEach((trigger) => trigger.kill());
}

export function refreshScroll(): void {
  ScrollTrigger.refresh();
}

export { gsap, ScrollTrigger, SplitText, Flip, MotionPathPlugin, DrawSVGPlugin };
