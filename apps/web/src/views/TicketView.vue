<script setup lang="ts">
/**
 * 电子票根：登记成功后凭此到场。
 *
 * 去商业化后不再有「付款凭证」的概念，票根承担两件事：
 *   1. 让用户确认自己登记的是哪一场、哪个时段（避免记错时间跑空）
 *   2. 到场时作为已登记的凭证出示
 *
 * 刻意不设「核销编号」：后台没有按编号检索/核销的入口，
 * 印一个查不到的数字只会让人误以为它能用（现场核销仍由运营在报名管理页操作）。
 *
 * 不出现任何金额：消耗多少积分只在「我的登记」列表里作为内部记录展示，
 * 票根本身只讲时间与地点。
 */
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { EventDto, RegistrationDto } from '@photo/shared';
import { api } from '../api';
import { timeRange } from '../composables/usePricing';
import { gsap, motionOn } from '../motion';
import { animate } from 'motion-v';
import { takePoster } from '../motion/shared';

const route = useRoute();
const router = useRouter();

/**
 * 出票动画只在「第一次看到这张票」时播：
 *   - 从报名成功的 fresh=1 进来 → 必播，然后抹掉 query，刷新/返回不再重播
 *   - 普通进入（我的登记里点开）→ 本次会话第一次看这张票才播
 */
const play = ref(false);

function decidePlay(): void {
  const key = `pe:ticket-played:${String(route.params.id)}`;
  let seen = false;
  try {
    seen = sessionStorage.getItem(key) === '1';
  } catch {
    seen = false;
  }
  if (route.query.fresh === '1') {
    play.value = true;
    void router.replace({ path: route.path });
  } else if (!seen) {
    play.value = true;
  }
  try {
    sessionStorage.setItem(key, '1');
  } catch {
    // 隐私模式：退化成本次一定要播，不记「看过」
  }
}
const id = String(route.params.id);

const ticketRef = ref<HTMLElement | null>(null);
const flyRef = ref<HTMLElement | null>(null);
const flySrc = ref('');
const flyRect = ref<{ x: number; y: number; w: number; h: number } | null>(null);
const tearRef = ref<HTMLElement | null>(null);
const stampRef = ref<HTMLElement | null>(null);
const inkRef = ref<HTMLElement | null>(null);

const reg = ref<RegistrationDto | null>(null);
/** 场次详情单独拉：票根要展示场地、场景、模特，这些字段不在报名记录里 */
const ev = ref<EventDto | null>(null);
const loading = ref(true);
const error = ref('');

const STATUS_TEXT: Record<string, string> = {
  PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', CHECKED_IN: '已签到', COMPLETED: '已完成',
  CANCELLED: '已取消', REFUND_PENDING: '取消中', REFUNDED: '已取消',
  WAITLISTED: '候补中', OFFERED: '待确认', EXPIRED: '已失效',
};
const statusText = computed(() => (reg.value ? STATUS_TEXT[reg.value.status] ?? reg.value.status : ''));
// 待支付不算可用票根：钱没确认，不能凭它入场
const usable = computed(() => reg.value != null
  && reg.value.status !== 'CANCELLED' && reg.value.status !== 'REFUNDED' && reg.value.status !== 'EXPIRED'
  && reg.value.status !== 'PENDING_PAYMENT');
const pendingPayment = computed(() => reg.value?.status === 'PENDING_PAYMENT');
/**
 * 印章不能「什么状态都盖已确认入场」：只有真能入场的票根才盖确认章，
 * 候补/待支付盖浅色提示章，已取消/已失效盖作废章（灰色虚线，一眼看出不能用）。
 */
const stampState = computed(() => {
  const st = reg.value?.status ?? '';
  if (st === 'CONFIRMED') return { lines: ['已确认', '入场'], tone: 'ok' };
  if (st === 'CHECKED_IN') return { lines: ['已签到', '入场'], tone: 'done' };
  if (st === 'COMPLETED') return { lines: ['已完成', '核销'], tone: 'done' };
  if (st === 'WAITLISTED') return { lines: ['候补', '中'], tone: 'warn' };
  if (st === 'OFFERED') return { lines: ['待确认', '候补'], tone: 'warn' };
  if (st === 'PENDING_PAYMENT') return { lines: ['待支付', '未生效'], tone: 'warn' };
  if (st === 'CANCELLED' || st === 'REFUND_PENDING' || st === 'REFUNDED') return { lines: ['已取消', '作废'], tone: 'void' };
  if (st === 'EXPIRED') return { lines: ['已失效', '作废'], tone: 'void' };
  return { lines: ['票根', '待核验'], tone: 'warn' };
});

const sessionLabel = computed(() => reg.value?.session?.label ?? reg.value?.sessionLabel ?? '时段待确认');
const sessionTime = computed(() => {
  const s = reg.value?.session ?? ev.value?.sessions?.find((x) => x.id === reg.value?.sessionId) ?? null;
  if (s) return timeRange(s.startAt, s.endAt);
  const at = reg.value?.sessionStartAt;
  if (!at) return '';
  const d = new Date(at);
  return `${d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })} ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
});

const eventTitle = computed(() => reg.value?.eventTitle ?? ev.value?.title ?? '');
const venue = computed(() => ev.value?.venue ?? '');
const scene = computed(() => ev.value?.scene ?? '');
const modelName = computed(() => ev.value?.model?.stageName ?? '');

/**
 * 共享元素接力：从详情页点「查看票根」时记下的海报位置出发，
 * 让同一张图在转场后从原处飞到票根卡片上，再淡出交给票根本体。
 */
async function playPosterToTicket(): Promise<void> {
  const shared = takePoster();
  if (!shared || !motionOn()) return;
  // loading 转 false 的这一帧 ticketRef 还没渲染出来，先等 DOM
  await nextTick();
  const target = ticketRef.value;
  if (!target) return;
  flyRect.value = { x: shared.x, y: shared.y, w: shared.w, h: shared.h };
  flySrc.value = shared.src;
  await nextTick();
  const el = flyRef.value;
  if (!el) {
    flySrc.value = '';
    return;
  }
  const to = target.getBoundingClientRect();
  try {
    await animate(
      el,
      {
        left: [shared.x, to.x],
        top: [shared.y, to.y],
        width: [shared.w, to.width],
        height: [shared.h, to.height],
        borderRadius: ['16px', '24px'],
        opacity: [1, 1, 0],
      },
      { duration: 0.62, ease: [0.16, 1, 0.3, 1], times: [0, 0.72, 1] },
    ).finished;
  } catch {
    /* 转场被打断（快速返回等）就安静收场 */
  }
  flySrc.value = '';
  flyRect.value = null;
}

onMounted(async () => {
  decidePlay();
  try {
    reg.value = await api.registrations.detail(id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '票根加载失败';
    loading.value = false;
    return;
  }
  // 场次详情是增强信息：拉不到也不该让整张票根报废
  try {
    ev.value = await api.events.detail(reg.value.eventId);
  } catch {
    ev.value = null;
  }
  loading.value = false;
  await playPosterToTicket();
  if (play.value) void playTicket();
});

/**
 * 出票时间线：票根浮起 → 齿线撕开 → 猫爪印章从右上斜着砸下（带纸面回弹）→ 油墨扩散。
 * 全部由 GSAP 驱动，CSS 只负责印章的油墨质感。
 */
async function playTicket(): Promise<void> {
  if (!motionOn()) return;
  await nextTick();
  const ticket = ticketRef.value;
  if (!ticket) return;
  gsap.set(ticket, { transformPerspective: 900 });
  const tl = gsap.timeline({ delay: 0.12 });
  tl.fromTo(
    ticket,
    { y: 30, scale: 0.955, rotateX: 8, opacity: 0 },
    { y: 0, scale: 1, rotateX: 0, opacity: 1, duration: 0.9, ease: 'expo.out' },
  );
  if (tearRef.value) {
    tl.fromTo(
      tearRef.value,
      { scaleX: 0, transformOrigin: 'left center' },
      { scaleX: 1, duration: 0.6, ease: 'power2.inOut' },
      '-=0.5',
    );
  }
  if (stampRef.value) {
    tl.fromTo(
      stampRef.value,
      { x: -20, y: -125, scale: 2.5, rotation: -36, opacity: 0 },
      { x: 0, y: 0, scale: 1, rotation: -13, opacity: 0.95, duration: 0.44, ease: 'power4.in' },
      '-=0.18',
    );
    tl.to(ticket, { scale: 0.99, duration: 0.09, repeat: 1, yoyo: true, ease: 'power2.out' }, '<');
  }
  // 作废章不做油墨扩散：脏乎乎的一团反而看不清「作废」两个字
  if (inkRef.value && stampState.value.tone !== 'void') {
    tl.fromTo(
      inkRef.value,
      { scale: 0.5, opacity: 0 },
      { scale: 1.4, opacity: 0.95, duration: 0.5, ease: 'expo.out' },
      '-=0.16',
    ).to(inkRef.value, { scale: 1.15, opacity: 0.75, duration: 0.45, ease: 'power2.out' }, '>');
  }
  // 收尾清掉内联样式：动画中途被切走（切窗口/切路由）时不会把票根停在半透明状态
  tl.eventCallback('onComplete', () => {
    gsap.set([ticket, stampRef.value, inkRef.value, tearRef.value].filter(Boolean), { clearProps: 'opacity' });
    if (stampRef.value) gsap.set(stampRef.value, { clearProps: 'transform' });
  });
}
</script>

<template>
  <section class="mx-auto max-w-md pb-10">
    <Teleport to="body">
    <div v-if="flySrc && flyRect" ref="flyRef" aria-hidden="true"
      class="pointer-events-none fixed z-[200] overflow-hidden shadow-float"
      :style="{ left: flyRect.x + 'px', top: flyRect.y + 'px', width: flyRect.w + 'px', height: flyRect.h + 'px' }">
      <img :src="flySrc" alt="" class="h-full w-full object-cover" />
    </div>
    </Teleport>

    <RouterLink to="/my" class="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900">
      ← 返回我的登记
    </RouterLink>

    <div v-if="loading" class="mt-4 h-72 animate-pulse rounded-3xl border border-slate-200 bg-white" />

    <p v-else-if="error" class="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-600">
      {{ error }}
    </p>

    <template v-else-if="reg">
      <!-- 票根主体：上下两块用齿孔/虚线分隔，模拟实体票 -->
      <div ref="ticketRef" class="mt-4 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-float">
        <!-- 上部：场次信息 -->
        <div class="bg-gradient-to-br from-slate-900 via-slate-800 to-brand px-5 pb-6 pt-5 text-white">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="text-[11px] uppercase tracking-[0.3em] text-white/60">猫爪社摄影会 · 电子票根</p>
              <h1 class="mt-1.5 text-lg font-semibold leading-snug">{{ eventTitle }}</h1>
              <p v-if="ev?.subtitle || reg.event?.subtitle" class="mt-0.5 text-xs text-white/70">{{ ev?.subtitle ?? reg.event?.subtitle }}</p>
            </div>
            <span class="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium"
              :class="usable ? 'bg-white/20 text-white' : 'bg-white/10 text-white/60'">
              {{ statusText }}
            </span>
          </div>

          <div class="mt-5 space-y-2.5 text-[13px]">
            <div class="flex items-baseline gap-3">
              <span class="w-12 shrink-0 text-[11px] text-white/50">时段</span>
              <span class="font-medium">{{ sessionLabel }}</span>
            </div>
            <div class="flex items-baseline gap-3">
              <span class="w-12 shrink-0 text-[11px] text-white/50">时间</span>
              <span class="font-medium tabular-nums">{{ sessionTime }}</span>
            </div>
            <div v-if="venue" class="flex items-baseline gap-3">
              <span class="w-12 shrink-0 text-[11px] text-white/50">场地</span>
              <span class="font-medium">{{ venue }}<span v-if="scene" class="text-white/70"> · {{ scene }}</span></span>
            </div>
            <div v-if="modelName" class="flex items-baseline gap-3">
              <span class="w-12 shrink-0 text-[11px] text-white/50">模特</span>
              <span class="font-medium">{{ modelName }}</span>
            </div>
          </div>
        </div>

        <!-- 撕线：两侧半圆缺口 + 虚线 -->
        <div class="relative h-0">
          <span class="absolute -left-2.5 -top-2.5 h-5 w-5 rounded-full bg-slate-50" />
          <span class="absolute -right-2.5 -top-2.5 h-5 w-5 rounded-full bg-slate-50" />
          <div ref="tearRef" class="absolute inset-x-5 -top-px border-t border-dashed border-slate-300" />
        </div>

        <!-- 下部：到场提示（不设编号：后台没有按号核销的入口，编号只会让人误以为有用） -->
        <div class="relative px-5 pb-5 pt-4">
          <!-- 猫爪盖章彩蛋：出票后落章，油墨用径向渐变，不引图片 -->
          <div ref="stampRef" class="stamp" :class="'stamp--' + stampState.tone" aria-hidden="true">
            <span ref="inkRef" class="stamp__ink" />
            <svg viewBox="0 0 24 24" fill="currentColor" class="m-paw relative h-7 w-7">
              <ellipse cx="12" cy="16" rx="5.2" ry="4.2" />
              <circle cx="6.2" cy="9.6" r="2.1" />
              <circle cx="9.9" cy="6.9" r="2.1" />
              <circle cx="14.1" cy="6.9" r="2.1" />
              <circle cx="17.8" cy="9.6" r="2.1" />
            </svg>
            <span class="stamp__label relative">{{ stampState.lines[0] }}<br />{{ stampState.lines[1] }}</span>
          </div>
          <div class="pr-[96px]">
          <div v-if="pendingPayment" class="rounded-xl bg-amber-50 px-3 py-3 text-center text-xs leading-relaxed text-amber-700">
            该登记尚未付款，票根暂不可用。<br />请联系客服完成付款，运营确认收款后即可凭票根到场。
          </div>
          <div v-else-if="!usable" class="rounded-xl bg-slate-50 px-3 py-3 text-center text-xs text-slate-500">
            该记录{{ statusText }}，票根已失效，无法用于现场核销。
          </div>
          <div v-else class="rounded-xl bg-slate-50 px-3 py-3 text-center text-xs leading-relaxed text-slate-600">
            请按所选时段到场，向工作人员出示本页核销。<br />
            迟到不延长拍摄时间。
          </div>

          <div class="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] text-slate-400">
            <span>登记于 {{ new Date(reg.createdAt).toLocaleString('zh-CN') }}</span>
            <span>{{ reg.eventId ? `场次 #${reg.eventId}` : '' }}</span>
          </div>
          </div>
        </div>
      </div>

      <p class="mt-4 text-center text-xs text-slate-400">
        建议截图保存；如需取消登记，请回到「我的登记」操作。
      </p>
    </template>
  </section>
</template>
