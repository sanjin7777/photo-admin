<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { KolOverviewDto } from '@photo/shared';
import { api } from '../../api';
import { money } from '../../utils/money';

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
      tone: 'text-amber-600',
    },
    {
      label: '待打款',
      value: money(d?.pendingPayCent),
      hint: '批次已确认、还没转账',
      to: '/kol/settlements',
      tone: 'text-blue-600',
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

onMounted(load);
</script>

<template>
  <section v-loading="loading" class="space-y-4">
    <header class="flex flex-wrap items-center gap-2">
      <h1 class="text-lg font-semibold text-slate-900">商务概览</h1>
      <p class="text-xs text-slate-500">KOL 商务与摄影会业务完全独立：两套数据、两套钱，互不影响</p>
      <div class="ml-auto flex gap-2">
        <el-button @click="load">刷新</el-button>
        <el-button type="primary" @click="router.push('/kol/orders')">去商单</el-button>
      </div>
    </header>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <el-card v-for="c in moneyCards" :key="c.label" shadow="never" class="!rounded-xl">
        <p class="text-xs text-slate-500">{{ c.label }}</p>
        <p class="mt-1 text-2xl font-semibold text-slate-900">{{ c.value }}</p>
        <p class="mt-1 text-xs text-slate-400">{{ c.hint }}</p>
      </el-card>
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <el-card v-for="c in pendingCards" :key="c.label" shadow="never"
        class="!rounded-xl cursor-pointer transition hover:border-blue-300" @click="router.push(c.to)">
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
            <p class="text-xl font-semibold text-slate-900">{{ data?.activeKolCount ?? 0 }}</p>
          </div>
          <div>
            <p class="text-xs text-slate-500">有商单的品牌</p>
            <p class="text-xl font-semibold text-slate-900">{{ data?.activeBrandCount ?? 0 }}</p>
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
  </section>
</template>
