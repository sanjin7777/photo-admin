<script setup lang="ts">
/**
 * 概览：只放运营每天真正要看的数字与待办。
 * 说明性/开发性文字统一收进「使用帮助」，不占主界面。
 */
import { computed, onMounted, ref } from 'vue';
import type { Capability, EventDto } from '@photo/shared';
import { highestRoleLabel } from '@photo/shared';
import { api } from '../api';
import { useUiStore } from '../stores/ui';
import { useSessionStore } from '../stores/session';
import { emptyPage, loadAllPages } from '../utils/loadAll';
import { EVENT_STATUS, metaOf, shortTime } from '../utils/labels';
import PageHeader from '../components/ui/PageHeader.vue';

const ui = useUiStore();
const session = useSessionStore();

const loading = ref(true);
const events = ref<EventDto[]>([]);
const counts = ref({ events: 0, registrations: 0, unpaid: 0, refunds: 0, openEvents: 0 });

const roleText = computed(() => highestRoleLabel(session.roles) || '后台账号');

/** 数字后面的量纲，一屏之内不用猜单位 */
function unitOf(label: string): string {
  if (label === '场次') return '场';
  if (label === '报名') return '单';
  if (label === '待收款') return '单';
  return '单';
}

/** 概览卡片：cap 用 Capability 类型约束，权限名写错会在编译期报错（原先 as never 把检查关掉了） */
const cards = computed(() => ([
  { label: '场次', value: counts.value.events, hint: `${counts.value.openEvents} 个报名中`, to: '/events', cap: 'admin:event:write', warn: false },
  { label: '报名', value: counts.value.registrations, hint: '全部记录', to: '/registrations', cap: 'admin:registration:write', warn: false },
  { label: '待收款', value: counts.value.unpaid, hint: '线下支付待确认', to: '/registrations?pay=UNPAID', cap: 'admin:registration:write', warn: true },
  { label: '待审核退款', value: counts.value.refunds, hint: '已退款的不计入', to: '/finance?tab=refunds', cap: 'admin:refund:review', warn: true },
] as Array<{ label: string; value: number; hint: string; to: string; cap: Capability; warn: boolean }>)
  .filter((c) => session.can(c.cap)));

const todos = computed(() => [
  counts.value.unpaid > 0 && { text: `${counts.value.unpaid} 笔报名待确认收款`, to: '/registrations?pay=UNPAID', cap: 'admin:registration:write' },
  counts.value.refunds > 0 && { text: `${counts.value.refunds} 张退款单待审核`, to: '/finance?tab=refunds', cap: 'admin:refund:review' },
].filter(Boolean) as Array<{ text: string; to: string; cap: string }>);

/** 近期场次：只取还没结束的时段，按开始时间排，补足首页下半屏 */
const upcoming = computed(() =>
  events.value
    // 用 displayStatus 判「已结束」：status 是手工字段，办完的场次会一直停在「报名中」，
    // 只按 status 过滤会把已经办完的场次排进「近期场次」。
    .filter((e) => e.displayStatus !== 'DRAFT' && e.displayStatus !== 'CANCELLED' && e.displayStatus !== 'FINISHED')
    .flatMap((e) => e.sessions
      // 代拍是「每场一个、不限人数」的占位时段，不是真的可到店的时间段，
      // 列进「近期场次」会显示成「代拍 · 余 12 位」，运营按它排班就错了。
      .filter((s) => s.kind !== 'PROXY')
      .map((s) => ({ event: e, session: s })))
    .filter((x) => new Date(x.session.endAt).getTime() >= Date.now())
    .sort((a, b) => +new Date(a.session.startAt) - +new Date(b.session.startAt))
    .slice(0, 6),
);

onMounted(async () => {
  try {
    // 各统计接口按能力调用：运营没有退款审核、财务没有活动/报名权限，避免进首页就 3001
    // 服务端单页上限 100：按页拉全量，否则待收款/待审核会漏统计
    const empty = emptyPage<{ paymentStatus?: string; status?: string }>();
    const [eventPage, regPage, refundPage] = await Promise.all([
      session.can('admin:event:write')
        ? loadAllPages((page, pageSize) => api.admin.events.list({ page, pageSize })).catch(() => emptyPage<EventDto>())
        : emptyPage<EventDto>(),
      session.can('admin:registration:write')
        ? loadAllPages((page, pageSize) => api.admin.registrations.list({ page, pageSize })).catch(() => empty)
        : empty,
      session.can('admin:refund:review')
        ? loadAllPages((page, pageSize) => api.admin.refunds.list({ page, pageSize })).catch(() => emptyPage<{ status?: string }>())
        : emptyPage<{ status?: string }>(),
    ]);
    events.value = eventPage.list;
    counts.value = {
      events: eventPage.total,
      registrations: regPage.total,
      unpaid: regPage.list.filter((r) => r.paymentStatus === 'UNPAID').length,
      // 只统计「待审核」，已退款/已驳回的不算待办，否则永远清不掉
      refunds: refundPage.list.filter((r) => r.status === 'REQUESTED').length,
      // 用 displayStatus：status 是手工字段，办完的场次会一直算作「报名中」
      openEvents: eventPage.list.filter((e) => e.displayStatus === 'REGISTRATION_OPEN').length,
    };
  } catch (e) {
    ui.notify(e instanceof Error ? e.message : '加载失败');
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section>
    <PageHeader eyebrow="总览" title="概览" :description="`欢迎回来，${session.user?.nickname ?? ''}`">
      <span class="chip">{{ roleText }}</span>
    </PageHeader>

    <!-- 运营每天真正要看的四个数字 -->
    <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <RouterLink v-for="c in cards" :key="c.label" :to="c.to"
        class="stat" :class="c.warn && c.value > 0 ? 'is-alert' : ''">
        <p class="kicker">{{ c.label }}</p>
        <p class="mt-1.5 font-serif text-[32px] leading-none text-ink">
          {{ loading ? '—' : c.value }}<span class="ml-1 font-sans text-[12px] font-normal text-slate-400">{{ unitOf(c.label) }}</span>
        </p>
        <p class="mt-2 text-[11.5px] text-slate-400">{{ c.hint }}</p>
      </RouterLink>
    </div>

    <div class="mt-4 grid gap-3 lg:grid-cols-2">
      <!-- 待办 -->
      <div class="card">
        <div class="flex items-center justify-between border-b border-[var(--line-2)] px-4 py-3">
          <h2 class="font-serif text-[15px] text-ink">待办</h2>
          <span class="kicker">{{ todos.length ? `${todos.length} 项` : '已清空' }}</span>
        </div>
        <template v-if="todos.length">
          <RouterLink v-for="t in todos" :key="t.text" :to="t.to"
            class="flex items-center justify-between gap-4 border-b border-[var(--surface-2)] px-4 py-3 text-[13px] text-ink-2 last:border-0 hover:bg-[var(--surface-2)] hover:text-brand">
            <span>{{ t.text }}</span>
            <span class="shrink-0 text-[11.5px] text-slate-400">去处理 →</span>
          </RouterLink>
        </template>
        <div v-else class="px-4 py-10 text-center">
          <p class="font-serif text-[15px] text-ink">暂时没有需要处理的待办</p>
          <p class="mt-1 text-[11.5px] text-slate-400">待收款与待审核退款都会出现在这里</p>
        </div>
      </div>

      <!-- 快捷入口 -->
      <div class="card px-4 py-4">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="font-serif text-[15px] text-ink">快捷入口</h2>
          <span class="kicker">常用动作</span>
        </div>
        <div class="flex flex-wrap gap-2">
          <RouterLink v-if="session.can('admin:event:write')" to="/events?new=1" class="rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-ink hover:text-brand">新建场次</RouterLink>
          <RouterLink v-if="session.can('admin:vote:write')" to="/votes" class="rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-ink hover:text-brand">配置投票</RouterLink>
          <RouterLink v-if="session.can('admin:membership:grant')" to="/members" class="rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-ink hover:text-brand">会员授予 / 导入</RouterLink>
          <RouterLink v-if="session.can('admin:refund:review')" to="/finance?tab=refunds" class="rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-ink hover:text-brand">审核退款</RouterLink>
        </div>
        <p class="mt-4 border-t border-[var(--line-2)] pt-3 text-[11.5px] leading-relaxed text-[var(--fg-4)]">
          积分为站内权益记录，不可购买、不可兑现；会员登记按等级结算积分，普通用户登记后在「报名管理」确认到场。
        </p>
      </div>
    </div>

    <!-- 近期场次：把首页下半屏用起来，运营不用先跳场次页才能看排期 -->
    <div v-if="session.can('admin:event:write')" class="card mt-4 overflow-hidden">
      <div class="flex items-center justify-between border-b border-[var(--line-2)] px-4 py-3">
        <h2 class="font-serif text-[15px] text-ink">近期场次</h2>
        <RouterLink to="/events" class="text-[12px] text-brand hover:underline">全部场次 →</RouterLink>
      </div>
      <p v-if="loading" class="px-4 py-8 text-center text-[12px] text-slate-400">加载中…</p>
      <p v-else-if="!upcoming.length" class="px-4 py-8 text-center text-[12px] text-slate-400">暂无待进行的场次</p>
      <template v-else>
        <RouterLink v-for="u in upcoming" :key="u.session.id" to="/events"
          class="grid grid-cols-[1fr_auto] items-center gap-4 border-b border-[var(--surface-2)] px-4 py-2.5 last:border-0 hover:bg-[var(--surface-2)]">
          <div class="min-w-0">
            <p class="clamp-1 text-[13px] text-ink">{{ u.event.title }}</p>
            <p class="mt-0.5 text-[11.5px] text-slate-400">
              {{ u.session.label }} · {{ shortTime(u.session.startAt) }}–{{ shortTime(u.session.endAt) }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-2.5">
            <span class="chip" :class="metaOf(EVENT_STATUS, u.event.displayStatus).cls">
              {{ metaOf(EVENT_STATUS, u.event.displayStatus).label }}
            </span>
            <span class="whitespace-nowrap text-[11.5px]" :class="u.session.capacityUsed >= u.session.capacity ? 'text-brand' : 'text-slate-400'">
              {{ u.session.capacityUsed >= u.session.capacity ? '已满' : `余 ${u.session.capacity - u.session.capacityUsed} 位` }}
            </span>
          </div>
        </RouterLink>
      </template>
    </div>
  </section>
</template>
