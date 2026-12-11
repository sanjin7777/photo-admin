<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { EventDto } from '@photo/shared';
import { api } from '../api';
import { useBreakpoint } from '../composables/useBreakpoint';
import { useSessionStore } from '../stores/session';
import { useUiStore } from '../stores/ui';
import EventCard from '../components/EventCard.vue';
import EventCardSkeleton from '../components/EventCardSkeleton.vue';
import MTilt from '../components/motion/MTilt.vue';
import MStagger from '../components/motion/MStagger.vue';
import MStaggerItem from '../components/motion/MStaggerItem.vue';
import { useVelocitySkew, useVelocityTilt } from '../motion';

type EventTab = 'cat' | 'jade';
type EventScope = 'upcoming' | 'past';

const events = ref<EventDto[]>([]);
const loading = ref(true);
const loadingMore = ref(false);
const page = ref(1);
const pageSize = 12;
const total = ref(0);
const hasMore = computed(() => events.value.length < total.value);
const activeTab = ref<EventTab>('cat');
const { isDesktop } = useBreakpoint();
const session = useSessionStore();
const ui = useUiStore();
const columns = computed(() => (isDesktop.value ? 'lg:grid-cols-3' : 'sm:grid-cols-2'));

/* ---------------- 列表动效 ---------------- */

const listRef = ref<HTMLElement | null>(null);


/** 快速滚动时列表轻微倾斜（胶片走带），停下自动回正 */
useVelocitySkew(listRef, 1.3);
/** 每张卡再按滚速翻成 3D 纸片（planes 观感），停下逐帧回正 */
useVelocityTilt(listRef, { selector: '.ev-plane', max: 8 });



/** 历史活动只对登录用户开放；游客不渲染该入口 */
const loggedIn = computed(() => session.user !== null);

/* ---- 历史活动：独立分区，按需加载 ---- */
const pastEvents = ref<EventDto[]>([]);
const pastLoading = ref(false);
const pastLoaded = ref(false);
const pastPage = ref(1);
const pastTotal = ref(0);
const pastHasMore = computed(() => pastEvents.value.length < pastTotal.value);
const pastOpen = ref(false);
/* 移动端：已截止分组默认收起，避免和牌堆叠在一起 */
const closedOpen = ref(false);
watch(activeTab, () => {
  closedOpen.value = false;
});

const catEvents = computed(() => events.value.filter((e) => e.visibility === 'PUBLIC'));
const jadeEvents = computed(() => events.value.filter((e) => e.visibility !== 'PUBLIC'));
/* 玉竹为会员场次：普通会员不展示入口 */
const showJade = computed(() => session.level !== 'NONE');
const tabs = computed(() => {
  const list: { key: EventTab; label: string; count: number }[] = [
    { key: 'cat', label: '猫爪', count: catEvents.value.length },
  ];
  if (showJade.value) list.push({ key: 'jade', label: '玉竹', count: jadeEvents.value.length });
  return list;
});
const currentEvents = computed(() =>
  activeTab.value === 'jade' && showJade.value ? jadeEvents.value : catEvents.value,
);
/** 报名时间已过（或场次已关闭/进行中/结束/取消）：只读展示，不提供点击操作 */
function isRegistrationClosed(e: EventDto): boolean {
  const byTime = new Date(e.registrationCloseAt).getTime() <= Date.now();
  const byStatus = e.status === 'REGISTRATION_CLOSED' || e.status === 'ONGOING'
    || e.status === 'FINISHED' || e.status === 'CANCELLED';
  return byTime || byStatus;
}
const openEvents = computed(() => currentEvents.value.filter((e) => !isRegistrationClosed(e)));
const closedEvents = computed(() => currentEvents.value.filter(isRegistrationClosed));
/** 已截止属于存档：服务端对游客直接不下发此类场次，这里只给登录用户渲染分组 */
const showClosed = computed(() => loggedIn.value && closedEvents.value.length > 0);

/** 列表/视图切换后重排一次，避免还挂着上一个视图的缩放 */
const emptyTitle = computed(() => (activeTab.value === 'jade' ? '暂无会员场次' : '暂无公开场次'));
const emptyHint = computed(() =>
  activeTab.value === 'jade' ? '新发布的会员专场会出现在这里' : '新场次发布后会出现在这里',
);

async function fetchScope(scope: EventScope, nextPage: number): Promise<{ list: EventDto[]; total: number }> {
  return api.events.list({ page: nextPage, pageSize, scope });
}

async function loadMore(): Promise<void> {
  loadingMore.value = true;
  try {
    const res = await fetchScope('upcoming', page.value);
    events.value = [...events.value, ...res.list];
    total.value = res.total;
    page.value += 1;
  } catch (e) {
    ui.notify(e instanceof Error ? e.message : '加载失败', 'fail');
  } finally {
    loadingMore.value = false;
  }
}

/** 历史活动默认折叠：首次展开时才请求，避免不关心历史的用户白拉一次 */
async function togglePast(): Promise<void> {
  pastOpen.value = !pastOpen.value;
  if (!pastOpen.value || pastLoaded.value || !loggedIn.value) return;
  pastLoading.value = true;
  try {
    const res = await fetchScope('past', 1);
    pastEvents.value = res.list;
    pastTotal.value = res.total;
    pastPage.value = 2;
    pastLoaded.value = true;
  } catch (e) {
    ui.notify(e instanceof Error ? e.message : '历史活动加载失败', 'fail');
  } finally {
    pastLoading.value = false;
  }
}

async function loadPastMore(): Promise<void> {
  pastLoading.value = true;
  try {
    const res = await fetchScope('past', pastPage.value);
    pastEvents.value = [...pastEvents.value, ...res.list];
    pastTotal.value = res.total;
    pastPage.value += 1;
  } catch (e) {
    ui.notify(e instanceof Error ? e.message : '加载失败', 'fail');
  } finally {
    pastLoading.value = false;
  }
}

onMounted(async () => {
  try {
    const res = await fetchScope('upcoming', 1);
    events.value = res.list;
    total.value = res.total;
    page.value = 2;
  } catch (e) {
    ui.notify(e instanceof Error ? e.message : '加载失败', 'fail');
  } finally {
    loading.value = false;
  }
});

</script>

<template>
  <section>

    <!-- 头图区：浅色渐变 + 品牌标识 -->
    <div class="mb-5 overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-r from-white via-brand-50 to-white p-5 shadow-card md:p-7">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p class="text-[11px] tracking-[0.3em] text-brand md:text-xs">猫爪社摄影会</p>
          <h1 class="mt-0.5 text-xl font-semibold tracking-tight text-slate-900 md:mt-1 md:text-3xl">近期场次</h1>
          <p class="mt-1 text-[12.5px] text-slate-500 md:mt-1.5 md:text-sm">
            选好时段在线登记，积分按登记时的会员等级结算。
          </p>
        </div>
        <span class="hidden sm:block">
          <span class="chip bg-white px-3 py-1 text-slate-600 ring-1 ring-slate-200">
            已显示 {{ currentEvents.length }} 场
          </span>
        </span>
      </div>
    </div>

    <!-- 双 Tab：猫爪（公开场次）/ 玉竹（会员场次） -->
    <div class="mb-4 flex items-center justify-between gap-2">
      <div class="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
        <button v-for="tab in tabs" :key="tab.key" type="button"
          class="rounded-lg px-4 py-1.5 text-sm font-medium transition"
          :class="activeTab === tab.key
            ? 'bg-brand text-white shadow-sm'
            : 'text-slate-500 hover:text-slate-800'"
          @click="activeTab = tab.key">
          {{ tab.label }}
          <span v-if="!loading" class="ml-1 text-xs"
            :class="activeTab === tab.key ? 'text-white/80' : 'text-slate-500'">{{ tab.count }}</span>
        </button>
      </div>
    </div>

    <div ref="listRef" :key="activeTab" class="relative">
    <div v-if="loading" class="grid grid-cols-1 gap-4" :class="columns">
      <EventCardSkeleton v-for="i in 6" :key="i" :delay="i * 90" />
    </div>

    <template v-else-if="currentEvents.length">
      <!-- 报名中：可进入详情报名 -->
      <div v-if="openEvents.length" class="mb-2 flex items-center gap-2">
        <h2 class="text-sm font-semibold text-slate-900">登记中</h2>
        <span class="text-xs text-slate-500">{{ openEvents.length }} 场</span>
      </div>
      <MStagger v-if="openEvents.length" :key="'open-' + activeTab"
        class="ev-grid" :class="isDesktop ? ['grid grid-cols-1 gap-4', columns] : 'grid grid-cols-1 gap-4'">
        <MStaggerItem v-for="event in openEvents" :key="event.id" class="h-full"
          :rx="isDesktop ? 12 : 0" :y="isDesktop ? 22 : 18" :amount="0.35">
          <div class="ev-plane h-full">
            <MTilt class="h-full">
              <EventCard :event="event" class="h-full" />
            </MTilt>
          </div>
        </MStaggerItem>
      </MStagger>
      <p v-else class="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-xs text-slate-500">
        {{ loggedIn ? '暂无登记中的场次' : '近期公开场次均已截止，登录后可查看完整安排与历史活动' }}
      </p>

      <!-- 报名已截止：桌面端用分割线分区；移动端收进折叠分组，不做牌堆（否则两套叠在一起互相压） -->
      <div v-if="showClosed" :class="isDesktop ? 'mt-8 border-t border-slate-200 pt-5' : 'mt-9'">
        <button v-if="!isDesktop" type="button"
          class="flex w-full items-center justify-between rounded-xl border border-[#E8E3DB] bg-white px-4 py-3 text-left"
          :aria-expanded="closedOpen" @click="closedOpen = !closedOpen">
          <span class="flex items-baseline gap-2">
            <span class="text-[13px] font-semibold text-[#5F5A53]">登记已截止</span>
            <span class="text-[11px] text-[#A9A39A]">{{ closedEvents.length }} 场 · 仅供查看</span>
          </span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            class="h-4 w-4 shrink-0 text-[#A9A39A] transition-transform" :class="closedOpen ? 'rotate-180' : ''">
            <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <div v-else class="mb-3 flex items-baseline gap-2">
          <h2 class="text-sm font-semibold text-slate-600">登记已截止</h2>
          <span class="text-xs text-slate-500">{{ closedEvents.length }} 场 · 仅供查看</span>
        </div>

        <div v-if="isDesktop || closedOpen" :class="isDesktop ? '' : 'mt-3'">
          <MStagger :key="'closed-' + activeTab + (closedOpen ? '-open' : '')" class="ev-grid"
            :class="isDesktop ? ['grid grid-cols-1 gap-4', columns] : 'grid grid-cols-1 gap-4'">
            <MStaggerItem v-for="event in closedEvents" :key="event.id" class="h-full" :y="18">
              <EventCard :event="event" closed class="h-full" />
            </MStaggerItem>
          </MStagger>
        </div>
      </div>
    </template>

    <div v-else class="mt-2 flex flex-col items-center gap-2 rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center">
      <p class="text-sm font-medium text-slate-700">{{ emptyTitle }}</p>
      <p class="text-xs text-slate-500">{{ emptyHint }}</p>
    </div>
    </div>

    <!-- 分页：一次只拉一页，避免首屏等全量；到底后按钮自然消失 -->
    <div v-if="!loading && hasMore" class="mt-6 flex justify-center">
      <button class="btn-ghost px-6 py-2 text-sm disabled:opacity-50" :disabled="loadingMore" @click="loadMore">
        {{ loadingMore ? '加载中…' : `加载更多（已显示 ${events.length} / ${total}）` }}
      </button>
    </div>

    <!-- ============ 历史活动（仅登录用户可见） ============ -->
    <div v-if="loggedIn" class="mt-10 border-t border-slate-200 pt-5">
      <button type="button"
        class="flex w-full items-center justify-between rounded-xl px-1 py-2 text-left transition hover:bg-slate-50"
        @click="togglePast">
        <span class="flex items-baseline gap-2">
          <span class="text-sm font-semibold text-slate-600">历史活动</span>
          <span class="text-xs text-slate-500">
            {{ pastLoaded ? `${pastTotal} 场 · 已结束` : '已结束的场次回顾' }}
          </span>
        </span>
        <span class="text-xs text-slate-400">{{ pastOpen ? '收起' : '展开' }}</span>
      </button>

      <div v-if="pastOpen" class="mt-3">
        <div v-if="pastLoading && !pastEvents.length" class="grid grid-cols-1 gap-4" :class="columns">
          <EventCardSkeleton v-for="i in 6" :key="i" :delay="i * 90" />
        </div>

        <template v-else-if="pastEvents.length">
          <MStagger class="ev-grid grid grid-cols-1 gap-4" :class="columns">
            <MStaggerItem v-for="event in pastEvents" :key="event.id">
              <EventCard :event="event" closed />
            </MStaggerItem>
          </MStagger>
          <div v-if="pastHasMore" class="mt-5 flex justify-center">
            <button class="btn-ghost px-6 py-2 text-sm disabled:opacity-50" :disabled="pastLoading" @click="loadPastMore">
              {{ pastLoading ? '加载中…' : `加载更多历史（已显示 ${pastEvents.length} / ${pastTotal}）` }}
            </button>
          </div>
        </template>

        <div v-else class="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-slate-300 bg-white py-12 text-center">
          <p class="text-sm font-medium text-slate-700">暂无历史活动</p>
          <p class="text-xs text-slate-500">已结束的场次会归档到这里</p>
        </div>
      </div>
    </div>

    <!-- 游客提示：已截止场次与历史活动都需登录后查看 -->
    <p v-else class="mt-8 text-center text-xs text-slate-400">
      登录后可查看已截止场次与历史活动
    </p>
  </section>
</template>
