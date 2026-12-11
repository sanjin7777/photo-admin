<script setup lang="ts">
/**
 * 数据统计。
 *
 * 与「商务概览」的分工：
 *   概览回答「现在欠多少、卡在哪」（近 6 个月、以进行中的事为主）；
 *   统计回答「这一年赚了多少、哪个平台/品牌值得多投」（按自然年、以已完成的事为主）。
 * 两页口径不同是有意的，别把一边的算法抄到另一边。
 */
import { computed, onMounted, ref } from 'vue';
import type { EChartsCoreOption } from 'echarts/core';
import type { KolAnalyticsDto } from '@photo/shared';
import { api } from '../../api';
import CkChart from '../../components/cockpit/CkChart.vue';
import { money } from '../../utils/money';
import { PLATFORM_LABELS } from '@photo/shared';
import { KOL_ORDER_STATUS, KOL_ORDER_TYPE, kolBadge } from '../../utils/kolLabels';

const thisYear = new Date().getFullYear();
const year = ref(thisYear);
const loading = ref(false);
const data = ref<KolAnalyticsDto | null>(null);

const years = computed(() => {
  const list: number[] = [];
  for (let y = thisYear; y >= thisYear - 4; y -= 1) list.push(y);
  return list;
});

/** 图表用「元」而不是分：ECharts 的两位小数会把 12345 分显示成 12345.00，读起来费劲 */
const yuanOf = (cent: number): number => Math.round(cent) / 100;

async function load(): Promise<void> {
  loading.value = true;
  try {
    data.value = await api.admin.kol.analytics({ year: year.value });
  } finally {
    loading.value = false;
  }
}

const monthlyOption = computed<EChartsCoreOption>(() => {
  const rows = data.value?.monthly ?? [];
  return {
    grid: { left: 56, right: 24, top: 36, bottom: 28 },
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => money(Number(v) * 100) },
    legend: { top: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 11 } },
    xAxis: { type: 'category', data: rows.map((r) => `${Number(r.month.slice(5))}月`), axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', axisLabel: { fontSize: 11 } },
    series: [
      { name: '品牌支付', type: 'bar', barMaxWidth: 18, itemStyle: { color: '#2A2622' }, data: rows.map((r) => yuanOf(r.grossCent)) },
      { name: '公司抽成', type: 'bar', barMaxWidth: 18, itemStyle: { color: '#A16207' }, data: rows.map((r) => yuanOf(r.commissionCent)) },
      { name: '应付达人', type: 'bar', barMaxWidth: 18, itemStyle: { color: '#0F766E' }, data: rows.map((r) => yuanOf(r.netCent)) },
    ],
  };
});

const platformOption = computed<EChartsCoreOption>(() => {
  const rows = data.value?.platforms ?? [];
  return {
    tooltip: { trigger: 'item', valueFormatter: (v: unknown) => money(Number(v) * 100) },
    legend: { bottom: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
    series: [
      {
        type: 'pie',
        radius: ['42%', '66%'],
        center: ['50%', '44%'],
        label: { fontSize: 11 },
        data: rows.map((r) => ({ name: PLATFORM_LABELS[r.platform] ?? r.platform, value: yuanOf(r.grossCent), count: r.orderCount })),
      },
    ],
  };
});

const statusOption = computed<EChartsCoreOption>(() => {
  const rows = data.value?.statuses ?? [];
  return {
    grid: { left: 72, right: 24, top: 20, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', minInterval: 1, axisLabel: { fontSize: 11 } },
    yAxis: {
      type: 'category',
      data: rows.map((r) => kolBadge(KOL_ORDER_STATUS, r.status).label),
      axisLabel: { fontSize: 11 },
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 22,
        itemStyle: { color: '#8A7E6E' },
        data: rows.map((r) => r.orderCount),
        label: { show: true, position: 'right', fontSize: 11 },
      },
    ],
  };
});

const brandOption = computed<EChartsCoreOption>(() => {
  const rows = data.value?.brands ?? [];
  return {
    grid: { left: 96, right: 40, top: 16, bottom: 24 },
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => money(Number(v) * 100) },
    xAxis: { type: 'value', axisLabel: { fontSize: 11 } },
    yAxis: { type: 'category', data: rows.map((r) => r.brandName), axisLabel: { fontSize: 11 } },
    series: [{ type: 'bar', barMaxWidth: 18, itemStyle: { color: '#0F766E' }, data: rows.map((r) => yuanOf(r.grossCent)) }],
  };
});

const kolOption = computed<EChartsCoreOption>(() => {
  const rows = data.value?.kols ?? [];
  return {
    grid: { left: 96, right: 40, top: 16, bottom: 24 },
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => money(Number(v) * 100) },
    xAxis: { type: 'value', axisLabel: { fontSize: 11 } },
    yAxis: { type: 'category', data: rows.map((r) => r.kolNickname), axisLabel: { fontSize: 11 } },
    series: [{ type: 'bar', barMaxWidth: 18, itemStyle: { color: '#BE123C' }, data: rows.map((r) => yuanOf(r.netCent)) }],
  };
});

onMounted(load);
</script>

<template>
  <div v-loading="loading">
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="page-title">数据统计</h1>
        <p class="mt-1 text-xs text-slate-500">按自然年统计，金额只算已完成与非取消商单；推广费单独计入对应月份（不参与抽成）。</p>
      </div>
      <div class="flex items-center gap-2">
        <el-select v-model="year" class="!w-28" @change="load">
          <el-option v-for="y in years" :key="y" :label="`${y} 年`" :value="y" />
        </el-select>
        <el-button @click="load">刷新</el-button>
      </div>
    </div>

    <div class="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">商单总数</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ data?.orderCount ?? 0 }}</p>
        <p class="mt-0.5 text-[11px] text-slate-400">已完成 {{ data?.completedCount ?? 0 }} · 已取消 {{ data?.cancelledCount ?? 0 }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">品牌支付</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ money(data?.grossCent ?? 0) }}</p>
        <p class="mt-0.5 text-[11px] text-slate-400">已回款 {{ money(data?.receivedCent ?? 0) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">公司抽成</p>
        <p class="mt-1 text-lg font-semibold text-[var(--warn)]">{{ money(data?.commissionCent ?? 0) }}</p>
        <p class="mt-0.5 text-[11px] text-slate-400">推广费支出 {{ money(data?.promotionCent ?? 0) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">应付达人</p>
        <p class="mt-1 text-lg font-semibold text-[var(--ok)]">{{ money(data?.netCent ?? 0) }}</p>
        <p class="mt-0.5 text-[11px] text-slate-400">未回款 {{ money(data?.outstandingCent ?? 0) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">完成率 / 客单价</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ ((data?.completionRateBps ?? 0) / 100).toFixed(0) }}%</p>
        <p class="mt-0.5 text-[11px] text-slate-400">均价 {{ money(data?.avgOrderCent ?? 0) }}</p>
      </div>
    </div>

    <div class="grid grid-cols-1 gap-3 lg:grid-cols-3">
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] p-3 lg:col-span-2">
        <p class="mb-1 text-sm font-medium text-slate-800">月度趋势</p>
        <CkChart v-if="data?.monthly?.length" :option="monthlyOption" height="260px" />
        <p v-else class="py-16 text-center text-sm text-slate-400">这一年还没有商单</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] p-3">
        <p class="mb-1 text-sm font-medium text-slate-800">平台分布</p>
        <CkChart v-if="data?.platforms?.length" :option="platformOption" height="260px" />
        <p v-else class="py-16 text-center text-sm text-slate-400">暂无平台数据</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] p-3">
        <p class="mb-1 text-sm font-medium text-slate-800">订单状态分布</p>
        <CkChart v-if="data?.statuses?.length" :option="statusOption" height="220px" />
        <p v-else class="py-14 text-center text-sm text-slate-400">暂无数据</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] p-3">
        <p class="mb-1 text-sm font-medium text-slate-800">品牌收入 TOP 5</p>
        <CkChart v-if="data?.brands?.length" :option="brandOption" height="220px" />
        <p v-else class="py-14 text-center text-sm text-slate-400">暂无品牌数据</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] p-3">
        <p class="mb-1 text-sm font-medium text-slate-800">达人应付 TOP 5</p>
        <CkChart v-if="data?.kols?.length" :option="kolOption" height="220px" />
        <p v-else class="py-14 text-center text-sm text-slate-400">暂无达人数据</p>
      </div>
    </div>

    <div class="mt-3 rounded-xl border border-slate-200 bg-[var(--surface)] p-3">
      <p class="mb-2 text-sm font-medium text-slate-800">类型构成</p>
      <div class="flex flex-wrap gap-2">
        <span
          v-for="t in Object.keys(KOL_ORDER_TYPE)"
          :key="t"
          class="rounded px-2 py-1 text-xs"
          :class="kolBadge(KOL_ORDER_TYPE, t).cls"
        >{{ kolBadge(KOL_ORDER_TYPE, t).label }}</span>
      </div>
      <p class="mt-2 text-xs text-slate-500">类型构成见上方「平台分布」与「月度趋势」的对照；如需按类型拆分，可在商单管理里用类型筛选。</p>
    </div>
  </div>
</template>
