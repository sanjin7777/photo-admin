<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { EventDto } from '@photo/shared';
import { useSessionStore } from '../stores/session';
import { pointsFor, publicPointsOf, timeRange, ptsNum } from '../composables/usePricing';
import { gsap, motionEnabled, rememberCover } from '../motion';
import MImage from './MImage.vue';

const props = defineProps<{ event: EventDto; closed?: boolean }>();
const session = useSessionStore();

const cover = computed(() => props.event.coverUrl ?? props.event.posterUrls?.[0] ?? '');
/** 多个模特用「、」连接；空数组返回空串，模板据此整行不渲染 */
const modelNames = computed(() => {
  const list = props.event.models?.length ? props.event.models : (props.event.model ? [props.event.model] : []);
  return list.map((m) => m.stageName).join('、');
});
// 代拍不是「时段」，统计与时间展示都只用常规时段
const normalSessions = computed(() => (props.event.sessions ?? []).filter((s) => s.kind !== 'PROXY'));
const sessionCount = computed(() => normalSessions.value.length);
const firstSession = computed(() => normalSessions.value[0] ?? null);
const timeLabel = computed(() => {
  const s = firstSession.value;
  return s ? timeRange(s.startAt, s.endAt) : timeRange(props.event.startAt, props.event.endAt);
});
const full = computed(() => props.event.capacityUsed >= props.event.capacity);
const myPrice = computed(() => pointsFor(props.event, session.level));
const fullPrice = computed(() => publicPointsOf(props.event));
const badgeText = computed(() => (props.event.visibility === 'PUBLIC' ? '公开' : props.event.visibility));
const badgeClass = computed(() =>
  props.event.visibility === 'SVIP' ? 'badge-svip'
    : props.event.visibility === 'VIP' ? 'badge-vip'
      : 'badge-public');
const unit = computed(() => props.event.prices?.[0]?.unitLabel ?? '场');

const coverImgRef = ref<{ img: HTMLImageElement | null } | null>(null);
const cardRef = ref<HTMLElement | null>(null);
const glareRef = ref<HTMLElement | null>(null);

/**
 * 3D「纸片」手感：指针在卡片上移动时，卡片沿 X/Y 轴轻微倾斜、朝观众浮起，
 * 一层斜向反光跟着指针走。触屏（pointer: coarse）不启用，避免手指按住时抖动。
 */
let detach: (() => void) | null = null;

onMounted(() => {
  // 根节点是 RouterLink（组件）时，ref 拿到的是组件实例，真正的 DOM 在 $el 上
  const root = cardRef.value as unknown as { $el?: HTMLElement } | HTMLElement | null;
  const el = root && root instanceof HTMLElement ? root : ((root as { $el?: HTMLElement } | null)?.$el ?? null);
  if (!el || !motionEnabled()) return;
  // headless / 无指针设备默认不倾斜；?tilt=1 可强制打开（验收用）
  const hasFinePointer =
    window.matchMedia('(hover: hover) and (pointer: fine)').matches ||
    new URLSearchParams(window.location.search).has('tilt');
  if (!hasFinePointer) return;

  gsap.set(el, { transformPerspective: 1000, transformOrigin: 'center' });
  const rotateXTo = gsap.quickTo(el, 'rotationX', { duration: 0.5, ease: 'power3.out' });
  const rotateYTo = gsap.quickTo(el, 'rotationY', { duration: 0.5, ease: 'power3.out' });
  const zTo = gsap.quickTo(el, 'z', { duration: 0.5, ease: 'power3.out' });

  const onMove = (e: PointerEvent): void => {
    const r = el.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    rotateYTo((px - 0.5) * 11);
    rotateXTo(-(py - 0.5) * 9);
    zTo(16);
    if (glareRef.value) {
      glareRef.value.style.setProperty('--gx', `${Math.round(px * 100)}%`);
      glareRef.value.style.setProperty('--gy', `${Math.round(py * 100)}%`);
      gsap.to(glareRef.value, { opacity: 0.75, duration: 0.3, overwrite: true });
    }
  };
  const onLeave = (): void => {
    rotateXTo(0);
    rotateYTo(0);
    zTo(0);
    if (glareRef.value) gsap.to(glareRef.value, { opacity: 0, duration: 0.45, overwrite: true });
  };

  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerleave', onLeave);
  detach = () => {
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerleave', onLeave);
  };
});

onBeforeUnmount(() => detach?.());

// 进详情前把封面在屏幕上的位置记下来，详情页据此做「同一张图飞过去」的转场
function onOpen(): void {
  if (props.closed) return;
  rememberCover(coverImgRef.value?.img ?? null, cover.value);
}
</script>

<template>
  <!-- 报名已截止：只展示基础信息，整卡不可点击、不进详情 -->
  <component
    :is="closed ? 'div' : 'RouterLink'"
    ref="cardRef"
    :to="closed ? undefined : `/events/${event.id}`"
    @click="onOpen"
    class="ev-card group relative block overflow-hidden rounded-2xl border border-[#E8E3DB] bg-white shadow-card"
    :class="closed
      ? 'opacity-90'
      : 'hover:border-[#D9D1C4] hover:shadow-[0_20px_44px_-24px_rgba(26,24,21,.42)]'">
    <!-- 封面：竖版海报用 contain 完整显示，两侧用自身模糊填充，避免裁掉海报文字 -->
    <div class="ev-card__media relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
      <MImage v-if="cover" ref="coverImgRef" :src="cover" :alt="event.title" fit="contain" backdrop />
      <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1 px-4 text-center">
        <img src="/logo.jpg" alt="" class="h-9 w-9 rounded-full object-cover opacity-70" />
        <span class="text-xs tracking-[0.3em] text-slate-500">猫爪社摄影会</span>
        <span class="clamp-2 text-base font-semibold text-slate-800">{{ event.title }}</span>
      </div>
      <span class="chip absolute left-3 top-3 bg-white/90 shadow-sm backdrop-blur" :class="badgeClass">{{ badgeText }}</span>
      <span v-if="sessionCount > 1" class="chip absolute right-3 top-3 bg-slate-900/60 text-white backdrop-blur">
        {{ sessionCount }} 个时段
      </span>
      <!-- 候补已下线（2026-11-13）：满员仅提示已满 -->
      <span class="ev-card__sheen" aria-hidden="true"></span>
      <span ref="glareRef" class="ev-card__glare" aria-hidden="true"></span>
      <span v-if="closed" class="chip absolute bottom-3 left-3 bg-slate-700/85 text-white">登记已截止</span>
      <span v-else-if="full" class="chip absolute bottom-3 left-3 bg-amber-500/90 text-white">已满</span>
    </div>

    <div class="p-4">
      <h3 class="clamp-2 text-[15px] font-semibold leading-snug text-slate-900">{{ event.title }}</h3>
      <p v-if="event.subtitle" class="clamp-1 mt-1 text-xs text-slate-500">{{ event.subtitle }}</p>

      <div class="mt-3 space-y-1 text-xs text-slate-500">
        <p class="flex items-center gap-1.5">
          <span class="text-slate-500">时间</span>
          <span class="text-slate-700">{{ timeLabel }}</span>
        </p>
        <p class="flex items-center gap-1.5">
          <span class="text-slate-500">场地</span>
          <span class="clamp-1 text-slate-700">{{ event.venue }}<span v-if="event.scene"> · {{ event.scene }}</span></span>
        </p>
        <p v-if="modelNames" class="flex items-center gap-1.5">
          <span class="text-slate-500">模特</span>
          <span class="clamp-1 text-slate-700">{{ modelNames }}<span v-if="event.ratioLabel"> · {{ event.ratioLabel }}</span></span>
        </p>
      </div>

      <div class="mt-3 flex items-end justify-between border-t border-slate-100 pt-3">
        <!-- 价格各档对游客可见（公开信息）；但结算提示与会员划线价只对登录用户展示 -->
        <div>
          <p class="text-base font-semibold text-brand-soft">
            {{ ptsNum(session.user ? myPrice : fullPrice) }}<span class="ml-1 text-xs font-normal text-slate-500">/{{ unit }}</span>
          </p>
          <p v-if="session.isMember && myPrice !== fullPrice" class="text-xs text-slate-500 line-through">{{ ptsNum(fullPrice) }}</p>
          <p v-else-if="session.user && !session.isMember" class="text-xs text-slate-500">登记后按会员等级结算</p>
        </div>
        <span v-if="closed" class="ml-auto rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-500">
          登记已截止
        </span>
        <span v-else
          class="ml-auto inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition group-hover:bg-brand">
          查看详情
          <span class="ev-card__cta-arrow" aria-hidden="true">→</span>
        </span>
      </div>
    </div>
  </component>
</template>
