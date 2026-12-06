<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import type {
  KolOrderDto,
  KolProfileDto,
  KolSettlementDetailDto,
  KolSettlementDto,
  KolSettlementStatus,
} from '@photo/shared';
import { api } from '../../api';
import { useSessionStore } from '../../stores/session';
import { useUiStore } from '../../stores/ui';
import ResponsiveTable, { type TableColumn } from '../../components/ResponsiveTable.vue';
import ImageUploader from '../../components/ImageUploader.vue';
import ImageThumb from '../../components/ImageThumb.vue';
import { bpsText, money } from '../../utils/money';
import { KOL_SETTLEMENT_STATUS, kolBadge } from '../../utils/kolLabels';

const ui = useUiStore();
const session = useSessionStore();
/** 生成/确认/打款/作废都要 admin:kol:settle（只有管理员有）；运营能看列表但不能动钱 */
const canSettle = computed(() => session.can('admin:kol:settle'));

const keyword = ref('');
const status = ref<''>('');
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const list = ref<KolSettlementDto[]>([]);

interface Row extends Record<string, unknown> {
  id: string;
  settleNo: string;
  kolNickname: string;
  period: string;
  orderCount: number;
  grossCent: number;
  commissionCent: number;
  netCent: number;
  status: string;
  paidInfo: string;
  raw: KolSettlementDto;
}

const rows = computed<Row[]>(() =>
  list.value.map((s) => ({
    id: s.id,
    settleNo: s.settleNo,
    kolNickname: s.kolNickname,
    period: `${s.periodStart} ~ ${s.periodEnd}`,
    orderCount: s.orderCount,
    grossCent: s.grossCent,
    commissionCent: s.commissionCent,
    netCent: s.netCent,
    status: s.status,
    paidInfo: s.paidAt
      ? `${s.paidAt.slice(0, 10)}${s.paidByName ? ` · ${s.paidByName}` : ''}${s.paidMethod ? ` · ${s.paidMethod}` : ''}`
      : '—',
    raw: s,
  })),
);

const columns: TableColumn[] = [
  { key: 'settleNo', label: '批次号', width: 150 },
  { key: 'kolNickname', label: '达人', width: 120 },
  { key: 'period', label: '结算期间', width: 200 },
  { key: 'orderCount', label: '单数', width: 70 },
  { key: 'grossCent', label: '品牌付', width: 110 },
  { key: 'commissionCent', label: '公司抽成', width: 110 },
  { key: 'netCent', label: '应付达人', width: 110 },
  { key: 'status', label: '状态', width: 90 },
  { key: 'paidInfo', label: '打款', width: 200 },
  { key: 'actions', label: '操作', width: 150 },
];

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.settlements.list({
      page: page.value,
      pageSize,
      keyword: keyword.value.trim() || undefined,
      status: status.value || undefined,
    });
    list.value = res.list;
    total.value = res.total;
  } finally {
    loading.value = false;
  }
}

function search(): void {
  page.value = 1;
  void load();
}

/* ---------------- 达人下单下拉 ---------------- */
const kolOptions = ref<KolProfileDto[]>([]);
async function loadKols(): Promise<void> {
  try {
    const res = await api.admin.kol.profiles.list({ page: 1, pageSize: 100, status: 'ACTIVE' });
    kolOptions.value = res.list;
  } catch {
    kolOptions.value = [];
  }
}

/* ---------------- 生成批次 ---------------- */
const createOpen = ref(false);
const creating = ref(false);
const previewLoading = ref(false);
const previewOrders = ref<KolOrderDto[]>([]);

const createForm = reactive({
  kolId: '',
  periodStart: '',
  periodEnd: '',
  remark: '',
});

/** 上个月 1 号到月底：月底结算是常态，默认值省一次点击 */
function defaultPeriod(): { start: string; end: string } {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  return { start: first.toISOString().slice(0, 10), end: last.toISOString().slice(0, 10) };
}

async function openCreate(): Promise<void> {
  await loadKols();
  const { start, end } = defaultPeriod();
  createForm.kolId = '';
  createForm.periodStart = start;
  createForm.periodEnd = end;
  createForm.remark = '';
  previewOrders.value = [];
  createOpen.value = true;
}

/** 预览「这一批会捞到哪些单」——生成后金额就固化了，所以让人先看清楚 */
async function loadPreview(): Promise<void> {
  if (!createForm.kolId || !createForm.periodStart || !createForm.periodEnd) {
    previewOrders.value = [];
    return;
  }
  previewLoading.value = true;
  try {
    const res = await api.admin.kol.orders.list({
      page: 1,
      pageSize: 100,
      kolId: createForm.kolId,
      unsettledOnly: true,
      status: 'COMPLETED',
      dateFrom: createForm.periodStart,
      dateTo: createForm.periodEnd,
    });
    previewOrders.value = res.list;
  } catch {
    previewOrders.value = [];
  } finally {
    previewLoading.value = false;
  }
}

const previewSummary = computed(() => {
  const gross = previewOrders.value.reduce((s, o) => s + o.grossCent, 0);
  const commission = previewOrders.value.reduce((s, o) => s + o.commissionCent, 0);
  // 净额逐单求和，不对总额重算比例：不同单的比例可能不同
  const net = previewOrders.value.reduce((s, o) => s + o.netCent, 0);
  return { gross, commission, net, count: previewOrders.value.length };
});

async function submitCreate(): Promise<void> {
  if (creating.value) return;
  if (!createForm.kolId) { ui.notify('请选择达人', 'warning'); return; }
  if (!createForm.periodStart || !createForm.periodEnd) { ui.notify('请选择结算期间', 'warning'); return; }
  if (createForm.periodStart > createForm.periodEnd) { ui.notify('开始日期不能晚于结束日期', 'warning'); return; }
  if (!previewSummary.value.count) { ui.notify('该期间没有可结算的商单（需已完成且未结算）', 'warning'); return; }
  try {
    await ui.confirm(
      `将为 ${previewSummary.value.count} 张单生成结算批次，应付达人 ${money(previewSummary.value.net)}。生成后金额固化，确认？`,
    );
  } catch {
    return;
  }
  creating.value = true;
  try {
    const res = await api.admin.kol.settlements.create({
      kolId: createForm.kolId,
      periodStart: createForm.periodStart,
      periodEnd: createForm.periodEnd,
      remark: createForm.remark.trim() || null,
    });
    ui.notify(`已生成批次 ${res.settleNo}`, 'success');
    createOpen.value = false;
    await load();
  } catch {
    // 已提示
  } finally {
    creating.value = false;
  }
}

/* ---------------- 详情 ---------------- */
const detailOpen = ref(false);
const detailLoading = ref(false);
const detail = ref<KolSettlementDetailDto | null>(null);
const acting = ref(false);

async function openDetail(s: KolSettlementDto): Promise<void> {
  detailOpen.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    detail.value = await api.admin.kol.settlements.detail(s.id);
    syncVouchers(detail.value);
  } catch {
    detailOpen.value = false;
  } finally {
    detailLoading.value = false;
  }
}

const payForm = reactive({ method: '', ref: '' });

async function act(target: 'CONFIRMED' | 'PAID' | 'VOID'): Promise<void> {
  const s = detail.value;
  if (!s) return;
  const label = target === 'CONFIRMED' ? '确认批次金额' : target === 'PAID' ? '登记已打款' : '作废该批次';
  const hint =
    target === 'CONFIRMED'
      ? '确认后可以打款；作废则会把单退回可结算。'
      : target === 'PAID'
        ? '登记后金额不可再改，请确认已实际转账。'
        : '作废后这批单会回到「可结算」，可以重新生成批次。';
  try {
    await ui.confirm(`${label}？${hint}`);
  } catch {
    return;
  }
  if (target === 'PAID' && !payForm.method.trim()) {
    ui.notify('请填写打款方式（如：银行卡 / 支付宝）', 'warning');
    return;
  }
  acting.value = true;
  try {
    await api.admin.kol.settlements.act(s.id, {
      status: target,
      paidMethod: target === 'PAID' ? payForm.method.trim() : undefined,
      paidRef: target === 'PAID' ? payForm.ref.trim() || undefined : undefined,
    });
    ui.notify('已更新', 'success');
    detail.value = await api.admin.kol.settlements.detail(s.id);
    await load();
  } catch {
    // 已提示
  } finally {
    acting.value = false;
  }
}

/* ---------------- 转账凭证 ---------------- */
const voucherSaving = ref(false);
const voucherList = ref<string[]>([]);

/** 凭证只在「已确认 / 已打款」阶段能传；打开详情时把已有凭证灌进上传组件 */
function syncVouchers(s: KolSettlementDetailDto | null): void {
  voucherList.value = [...(s?.voucherUrls ?? [])];
}

async function saveVouchers(): Promise<void> {
  const s = detail.value;
  if (!s) return;
  voucherSaving.value = true;
  try {
    detail.value = await api.admin.kol.settlements.saveVouchers(s.id, {
      voucherUrls: voucherList.value.filter(Boolean).slice(0, 6),
    });
    syncVouchers(detail.value);
    ui.notify('已保存转账凭证', 'success');
    await load();
  } catch {
    // 已提示
  } finally {
    voucherSaving.value = false;
  }
}

/* ---------------- 导出 ---------------- */
const exporting = ref(false);

async function exportCsv(): Promise<void> {
  exporting.value = true;
  try {
    const res = await api.admin.kol.exportCsv({
      target: 'kol_settlements',
      keyword: keyword.value || undefined,
      status: (status.value || undefined) as KolSettlementStatus | undefined,
    });
    const a = document.createElement('a');
    a.href = res.url;
    a.download = `KOL结算_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    ui.notify(`已导出 ${res.rows} 个批次`, 'success');
  } catch {
    // 已提示
  } finally {
    exporting.value = false;
  }
}

onMounted(async () => {
  await load();
  await loadKols();
});
</script>

<template>
  <section class="space-y-3">
    <header class="flex flex-wrap items-center gap-2">
      <h1 class="text-lg font-semibold text-slate-900">结算管理</h1>
      <p class="text-xs text-slate-500">按「达人 + 期间」成批结算；批次生成后金额固化，作废后商单回到可结算</p>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <el-button :loading="exporting" @click="exportCsv">导出 CSV</el-button>
        <el-button v-if="canSettle" type="primary" @click="openCreate">+ 生成结算批次</el-button>
        <span v-else class="text-xs text-slate-400">结算由管理员操作</span>
      </div>
    </header>

    <div class="flex flex-wrap items-center gap-2 rounded-xl bg-white p-2">
      <el-input v-model="keyword" placeholder="批次号 / 达人" clearable style="width: 220px"
        @keyup.enter="search" @clear="search" />
      <el-select v-model="status" placeholder="全部状态" clearable style="width: 130px" @change="search">
        <el-option v-for="(m, k) in KOL_SETTLEMENT_STATUS" :key="k" :label="m.label" :value="k" />
      </el-select>
      <el-button @click="search">搜索</el-button>
    </div>

    <div v-loading="loading">
      <ResponsiveTable :rows="rows" :columns="columns" empty-text="还没有结算批次">
        <template #cell="{ row, column }">
          <template v-if="column.key === 'status'">
            <span class="rounded px-1.5 py-0.5 text-xs"
              :class="kolBadge(KOL_SETTLEMENT_STATUS, row.status as string).cls">
              {{ kolBadge(KOL_SETTLEMENT_STATUS, row.status as string).label }}
            </span>
          </template>
          <template v-else-if="column.key === 'grossCent'">{{ money(row.grossCent as number) }}</template>
          <template v-else-if="column.key === 'commissionCent'">{{ money(row.commissionCent as number) }}</template>
          <template v-else-if="column.key === 'netCent'">
            <span class="font-medium text-slate-900">{{ money(row.netCent as number) }}</span>
          </template>
          <template v-else-if="column.key === 'actions'">
            <el-button size="small" text @click="openDetail(row.raw as KolSettlementDto)">详情</el-button>
          </template>
          <template v-else>{{ row[column.key] ?? '—' }}</template>
        </template>
      </ResponsiveTable>

      <div class="mt-3 flex justify-end">
        <el-pagination v-model:current-page="page" :page-size="pageSize" :total="total"
          layout="total, prev, pager, next" background @current-change="load" />
      </div>
    </div>

    <!-- 生成批次 -->
    <el-dialog v-model="createOpen" title="生成结算批次" width="min(720px, 94vw)" top="5vh">
      <div class="max-h-[68vh] space-y-3 overflow-y-auto pr-1">
        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">达人 *</span>
            <el-select v-model="createForm.kolId" placeholder="选择达人" filterable style="width: 100%"
              @change="loadPreview">
              <el-option v-for="k in kolOptions" :key="k.id" :value="k.id" :label="k.nickname" />
            </el-select>
          </label>
          <div></div>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">期间开始 *</span>
            <el-date-picker v-model="createForm.periodStart" type="date" value-format="YYYY-MM-DD"
              style="width: 100%" @change="loadPreview" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">期间结束 *</span>
            <el-date-picker v-model="createForm.periodEnd" type="date" value-format="YYYY-MM-DD"
              style="width: 100%" @change="loadPreview" />
          </label>
        </div>

        <div class="rounded-lg bg-slate-50 p-2">
          <p class="mb-1 text-xs text-slate-500">
            该期间内「已完成且未结算」的商单（按接单日）
            <span v-if="previewLoading">加载中…</span>
          </p>
          <div v-if="previewOrders.length" class="max-h-56 overflow-y-auto">
            <div v-for="o in previewOrders" :key="o.id"
              class="flex items-center justify-between gap-2 border-b border-slate-200 py-1 text-xs last:border-0">
              <span class="min-w-0 truncate text-slate-700">{{ o.orderNo }} · {{ o.title }}</span>
              <span class="shrink-0 text-slate-600">{{ money(o.grossCent) }} / 抽 {{ bpsText(o.commissionBps) }}</span>
              <span class="shrink-0 font-medium text-slate-900">{{ money(o.netCent) }}</span>
            </div>
          </div>
          <p v-else class="text-xs text-slate-400">
            {{ createForm.kolId ? '该期间没有可结算的商单' : '先选达人与期间' }}
          </p>
          <div v-if="previewSummary.count" class="mt-2 flex flex-wrap gap-4 border-t border-slate-200 pt-2 text-xs">
            <span>共 <b>{{ previewSummary.count }}</b> 张</span>
            <span>品牌付 <b>{{ money(previewSummary.gross) }}</b></span>
            <span>公司抽成 <b>{{ money(previewSummary.commission) }}</b></span>
            <span>应付达人 <b class="text-slate-900">{{ money(previewSummary.net) }}</b></span>
          </div>
        </div>

        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">备注</span>
          <el-input v-model="createForm.remark" type="textarea" :rows="2" placeholder="本次结算的说明" />
        </label>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="createOpen = false">取消</el-button>
          <el-button type="primary" :loading="creating" @click="submitCreate">生成批次</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- 批次详情 -->
    <el-dialog v-model="detailOpen" title="结算批次详情" width="min(860px, 96vw)" top="5vh">
      <div v-loading="detailLoading" class="space-y-3">
        <template v-if="detail">
          <div class="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4">
            <div><p class="text-xs text-slate-500">批次号</p><p class="font-medium">{{ detail.settleNo }}</p></div>
            <div><p class="text-xs text-slate-500">达人</p><p class="font-medium">{{ detail.kolNickname }}</p></div>
            <div><p class="text-xs text-slate-500">期间</p><p class="font-medium">{{ detail.periodStart }} ~ {{ detail.periodEnd }}</p></div>
            <div>
              <p class="text-xs text-slate-500">状态</p>
              <p>
                <span class="rounded px-1.5 py-0.5 text-xs"
                  :class="kolBadge(KOL_SETTLEMENT_STATUS, detail.status).cls">
                  {{ kolBadge(KOL_SETTLEMENT_STATUS, detail.status).label }}
                </span>
              </p>
            </div>
            <div><p class="text-xs text-slate-500">品牌付</p><p>{{ money(detail.grossCent) }}</p></div>
            <div><p class="text-xs text-slate-500">公司抽成</p><p>{{ money(detail.commissionCent) }}</p></div>
            <div><p class="text-xs text-slate-500">应付达人</p><p class="font-medium text-slate-900">{{ money(detail.netCent) }}</p></div>
            <div><p class="text-xs text-slate-500">打款</p>
              <p>{{ detail.paidAt ? detail.paidAt.slice(0, 10) : '—' }}
                <span v-if="detail.paidMethod" class="text-xs text-slate-500">· {{ detail.paidMethod }}</span>
              </p>
            </div>
          </div>

          <el-table :data="detail.orders" size="small" border>
            <el-table-column prop="orderNo" label="单号" width="130" />
            <el-table-column prop="title" label="内容" min-width="180" show-overflow-tooltip />
            <el-table-column prop="brandName" label="品牌" width="120" />
            <el-table-column label="品牌付" width="110">
              <template #default="{ row }">{{ money(row.grossCent) }}</template>
            </el-table-column>
            <el-table-column label="抽成" width="110">
              <template #default="{ row }">{{ bpsText(row.commissionBps) }} / {{ money(row.commissionCent) }}</template>
            </el-table-column>
            <el-table-column label="净额" width="110">
              <template #default="{ row }">{{ money(row.netCent) }}</template>
            </el-table-column>
          </el-table>

          <div v-if="canSettle" class="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
            <template v-if="detail.status === 'DRAFT'">
              <el-button type="primary" :loading="acting" @click="act('CONFIRMED')">确认金额</el-button>
              <el-button type="danger" plain :loading="acting" @click="act('VOID')">作废</el-button>
            </template>
            <template v-else-if="detail.status === 'CONFIRMED'">
              <el-input v-model="payForm.method" placeholder="打款方式（银行卡/支付宝…）" style="width: 200px" />
              <el-input v-model="payForm.ref" placeholder="流水号 / 备注（可选）" style="width: 220px" />
              <el-button type="primary" :loading="acting" @click="act('PAID')">登记已打款</el-button>
              <el-button type="danger" plain :loading="acting" @click="act('VOID')">作废</el-button>
            </template>
            <p v-else-if="detail.status === 'PAID'" class="text-xs text-slate-500">
              已打款，金额不可再改。如需更正请走线下沟通并保留转账凭证。
            </p>
            <p v-else class="text-xs text-slate-500">该批次已作废，相关商单已回到可结算状态。</p>
          </div>
          <p v-else class="text-xs text-slate-500">确认与打款需要管理员权限。</p>

          <!-- 转账凭证：作废后仍展示，因为它记录的是「当时确实转过这笔账」 -->
          <div class="border-t border-slate-100 pt-2">
            <div class="flex flex-wrap items-center gap-2">
              <p class="text-sm font-medium text-slate-800">转账凭证</p>
              <p class="text-xs text-slate-400">
                银行回单、转账截图等，最多 6 张。只在「已确认」「已打款」阶段可以上传；作废后保留备查，不清空。
              </p>
            </div>
            <div v-if="canSettle && (detail.status === 'CONFIRMED' || detail.status === 'PAID')" class="mt-2 space-y-2">
              <ImageUploader v-model="voucherList" :max="6" cover-hint="" />
              <div class="flex items-center gap-2">
                <el-button size="small" type="primary" :loading="voucherSaving" @click="saveVouchers">保存凭证</el-button>
                <span class="text-xs text-slate-400">保存后立即生效，用于日后对账与争议举证。</span>
              </div>
            </div>
            <div v-else-if="(detail.voucherUrls ?? []).length" class="mt-2 flex flex-wrap gap-2">
              <ImageThumb v-for="(u, i) in detail.voucherUrls" :key="u + i" :urls="detail.voucherUrls ?? []" :index="i" size-class="h-20 w-20" />
            </div>
            <p v-else class="mt-2 text-xs text-slate-400">
              {{ canSettle ? '还没有凭证。批次确认后可以上传。' : '还没有凭证。' }}
            </p>
          </div>
        </template>
      </div>
    </el-dialog>
  </section>
</template>
