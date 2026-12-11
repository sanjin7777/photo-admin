<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { EChartsCoreOption } from 'echarts/core';
import type { KolOverviewDto } from '@photo/shared';
import { api } from '../../api';
import { money } from '../../utils/money';
import { KOL_ORDER_TYPE } from '../../utils/kolLabels';
import CkChart from '../../components/cockpit/CkChart.vue';
import { CHART_AXIS, CHART_INK, CHART_LINE } from '../cockpit/chartOptions';

const router = useRouter();
const loading = ref(false);
const data = ref<KolOverviewDto | null>(null);

/**
 * 概览只回答「今天该先看什么」：
 * 上面三张卡是钱的流向（品牌付进来 / 公司留下 / 付给达人），
 * 下面三张是卡住的地方（叫什么状态的是「该谁动了」）。
 */
const moneyCards = computed(() => {
  const d = data.value;
  return [
    { label: '本月品牌支付', value: money(d?.monthGrossCent), hint: `本月 ${d?.monthOrderCount ?? 0} 张单` },
    { label: '本月公司抽成', value: money(d?.monthCommissionCent), hint: '按每单固化的比例逐单汇总' },
    { label: '本月应付达人', value: money(d?.monthNetCent), hint: '品牌付 − 公司抽成' },
  ];
});

const pendingCards = computed(() => {
  const d = data.value;
  return [
    {
      label: '待结算',
      value: money(d?.pendingSettleCent),
      hint: '已完成、还没进结算批次',
      to: '/kol/settlements',
      tone: 'text-[var(--warn)]',
    },
    {
      label: '待打款',
      value: money(d?.pendingPayCent),
      hint: '批次已确认、还没转账',
      to: '/kol/settlements',
      tone: 'text-[var(--info)]',
    },
    {
      label: '进行中 / 已交付',
      value: `${d?.inProgressCount ?? 0} / ${d?.deliveredCount ?? 0}`,
      hint: '进行中＝等达人交稿；已交付＝等品牌付款',
      to: '/kol/orders',
      tone: 'text-slate-800',
    },
  ];
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    data.value = await api.admin.kol.overview();
  } finally {
    loading.value = false;
  }
}

const yuan = (cent: number): number => Math.round(cent) / 100;

/**
 * 近 6 个月趋势：柱子看规模、折线看公司实际留下多少。
 * 用「品牌支付 / 应付达人」两根柱而不是一根总量柱，是为了让抽成比例的变化直接看得出来
 * ——只画总量的话，抽成从 30% 降到 10% 在图上是完全看不见的。
 * 金额一律换算成元再交给 ECharts：分做坐标轴会出现「123456」这种看不懂的刻度。
 */
const trendOption = computed<EChartsCoreOption>(() => {
  const trend = data.value?.trend ?? [];
  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      valueFormatter: (v: unknown) => `¥${Number(v ?? 0).toFixed(2)}`,
    },
    legend: { data: ['品牌支付', '公司抽成', '应付达人'], top: 0, textStyle: { fontSize: 11, color: CHART_AXIS } },
    grid: { left: 8, right: 8, top: 34, bottom: 4, containLabel: true },
    xAxis: {
      type: 'category',
      data: trend.map((t) => `${Number(t.month.slice(5))}月`),
      axisLabel: { fontSize: 11, color: CHART_AXIS },
      axisLine: { lineStyle: { color: CHART_LINE } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { fontSize: 11, color: CHART_AXIS, formatter: (v: number) => `¥${v}` },
      splitLine: { lineStyle: { type: 'dashed', color: CHART_LINE } },
    },
    series: [
      { name: '品牌支付', type: 'bar', barMaxWidth: 22, itemStyle: { color: CHART_INK }, data: trend.map((t) => yuan(t.grossCent)) },
      { name: '公司抽成', type: 'line', smooth: true, symbolSize: 6, itemStyle: { color: '#A16207' }, data: trend.map((t) => yuan(t.commissionCent)) },
      { name: '应付达人', type: 'bar', barMaxWidth: 22, itemStyle: { color: '#0F766E' }, data: trend.map((t) => yuan(t.netCent)) },
    ],
  };
});

/** 商单类型分布：只统计未取消的单，环图比柱状更容易看出「主要靠哪种合作」 */
const typeOption = computed<EChartsCoreOption>(() => {
  const rows = data.value?.typeBreakdown ?? [];
  return {
    tooltip: { trigger: 'item', formatter: '{b}：{c} 张（{d}%）' },
    legend: { orient: 'vertical', right: 0, top: 'center', textStyle: { fontSize: 11, color: CHART_AXIS } },
    series: [
      {
        type: 'pie',
        radius: ['46%', '70%'],
        center: ['38%', '50%'],
        avoidLabelOverlap: true,
        label: { show: false },
        itemStyle: { borderWidth: 0 },
        color: [CHART_INK, '#A16207', '#0F766E', '#BE123C', '#8A7E6E', '#CBBFA9'],
        data: rows.map((r) => ({
          name: KOL_ORDER_TYPE[r.type]?.label ?? r.type,
          value: r.orderCount,
        })),
      },
    ],
  };
});

const hasTrend = computed(() => (data.value?.trend ?? []).some((t) => t.orderCount > 0));
const hasTypes = computed(() => (data.value?.typeBreakdown ?? []).length > 0);

onMounted(load);
</script>

<template>
  <section v-loading="loading" class="space-y-4">
    <header class="flex flex-wrap items-center gap-2">
      <h1 class="page-title">商务概览</h1>
      <p class="text-xs text-slate-500">KOL 商务与摄影会业务完全独立：两套数据、两套钱，互不影响</p>
      <div class="ml-auto flex gap-2">
        <el-button @click="load">刷新</el-button>
        <el-button type="primary" @click="router.push('/kol/orders')">去商单</el-button>
      </div>
    </header>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <el-card v-for="c in moneyCards" :key="c.label" shadow="never" class="!rounded-xl">
        <p class="text-xs text-slate-500">{{ c.label }}</p>
        <p class="mt-1 font-serif text-[26px] leading-none text-ink">{{ c.value }}</p>
        <p class="mt-1 text-xs text-slate-400">{{ c.hint }}</p>
      </el-card>
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <el-card v-for="c in pendingCards" :key="c.label" shadow="never"
        class="!rounded-xl cursor-pointer transition hover:border-[var(--info-line)]" @click="router.push(c.to)">
        <p class="text-xs text-slate-500">{{ c.label }}</p>
        <p class="mt-1 text-xl font-semibold" :class="c.tone">{{ c.value }}</p>
        <p class="mt-1 text-xs text-slate-400">{{ c.hint }}</p>
      </el-card>
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <el-card shadow="never" class="!rounded-xl">
        <p class="text-sm font-medium text-slate-800">合作规模</p>
        <div class="mt-2 flex gap-8">
          <div>
            <p class="text-xs text-slate-500">合作中达人</p>
            <p class="page-title">{{ data?.activeKolCount ?? 0 }}</p>
          </div>
          <div>
            <p class="text-xs text-slate-500">有商单的品牌</p>
            <p class="page-title">{{ data?.activeBrandCount ?? 0 }}</p>
          </div>
        </div>
      </el-card>

      <el-card shadow="never" class="!rounded-xl">
        <p class="text-sm font-medium text-slate-800">常用入口</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <el-button size="small" @click="router.push('/kol/orders')">商单管理</el-button>
          <el-button size="small" @click="router.push('/kol/brands')">品牌管理</el-button>
          <el-button size="small" @click="router.push('/kol/kols')">达人档案</el-button>
          <el-button size="small" @click="router.push('/kol/settlements')">结算管理</el-button>
        </div>
        <p class="mt-3 text-xs text-slate-400">
          结算只对管理员开放；运营可以录单、跟进，但不能确认金额或登记打款。
        </p>
      </el-card>
    </div>

    <div class="grid grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
      <el-card shadow="never" class="!rounded-xl">
        <div class="flex items-baseline gap-2">
          <p class="text-sm font-medium text-slate-800">近 6 个月趋势</p>
          <p class="text-xs text-slate-400">只统计已完成（COMPLETED）的商单</p>
        </div>
        <CkChart v-if="hasTrend" :option="trendOption" height="240px" />
        <p v-else class="py-10 text-center text-xs text-slate-400">
          最近 6 个月还没有已完成的商单。等第一单走完「已完成」就会出现在这里。
        </p>
      </el-card>

      <el-card shadow="never" class="!rounded-xl">
        <p class="text-sm font-medium text-slate-800">商单类型分布</p>
        <p class="mt-0.5 text-xs text-slate-400">近 6 个月，不含已取消</p>
        <CkChart v-if="hasTypes" :option="typeOption" height="240px" />
        <p v-else class="py-10 text-center text-xs text-slate-400">还没有商单。</p>
      </el-card>
    </div>
  </section>
</template>
