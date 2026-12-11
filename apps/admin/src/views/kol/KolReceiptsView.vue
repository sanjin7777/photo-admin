<script setup lang="ts">
/**
 * 品牌回款（应收）。
 *
 * 与「结算管理」的分工写死在这一页的文案里：这里管品牌付给公司，结算管公司付给达人。
 * 两条线都落库之后，「这个月到底赚了多少」才有答案 —— 只有回款已收、批次已付的单才算落袋。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import type { KolReceiptDto, KolBrandDto, KolReceiptStatus } from '@photo/shared';
import { api } from '../../api';
import { useUiStore } from '../../stores/ui';
import { useSessionStore } from '../../stores/session';
import ResponsiveTable, { type TableColumn } from '../../components/ResponsiveTable.vue';
import { money } from '../../utils/money';
import { KOL_RECEIPT_STATUS, kolBadge } from '../../utils/kolLabels';

const ui = useUiStore();
const session = useSessionStore();
/** 回款登记与结算同权限：都涉及「钱真的动了」 */
const canSettle = computed(() => session.can('admin:kol:settle'));

const keyword = ref('');
const status = ref('');
const range = ref<[string, string] | null>(null);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const list = ref<KolReceiptDto[]>([]);
const brands = ref<KolBrandDto[]>([]);
const brandId = ref('');

const sum = computed(() => {
  let gross = 0;
  let received = 0;
  let outstanding = 0;
  for (const r of list.value) {
    gross += r.grossCent;
    received += r.receivedCent;
    outstanding += r.outstandingCent;
  }
  return { gross, received, outstanding };
});

interface Row extends Record<string, unknown> {
  id: string;
  orderNo: string;
  brandName: string;
  kolNickname: string;
  title: string;
  grossCent: number;
  receivedCent: number;
  outstandingCent: number;
  status: string;
  settledText: string;
  raw: KolReceiptDto;
}

const rows = computed<Row[]>(() =>
  list.value.map((r) => ({
    id: r.orderId,
    orderNo: r.orderNo,
    brandName: r.brandName,
    kolNickname: r.kolNickname,
    title: r.title,
    grossCent: r.grossCent,
    receivedCent: r.receivedCent,
    outstandingCent: r.outstandingCent,
    status: r.status,
    settledText: r.settled ? '已进批次' : '未结算',
    raw: r,
  })),
);

const columns: TableColumn[] = [
  { key: 'orderNo', label: '商单号', width: 118 },
  { key: 'brandName', label: '品牌', width: 96 },
  { key: 'kolNickname', label: '达人', width: 84 },
  { key: 'title', label: '内容', width: 132 },
  { key: 'grossCent', label: '应收', width: 84 },
  { key: 'receivedCent', label: '已收', width: 84 },
  { key: 'outstandingCent', label: '未收', width: 84 },
  { key: 'status', label: '回款状态', width: 88 },
  { key: 'settledText', label: '达人结算', width: 84 },
  { key: 'actions', label: '操作', width: 92 },
];

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.receipts.list({
      page: page.value,
      pageSize,
      keyword: keyword.value.trim() || undefined,
      status: (status.value || undefined) as KolReceiptStatus | undefined,
      brandId: brandId.value || undefined,
      dateFrom: range.value?.[0] || undefined,
      dateTo: range.value?.[1] || undefined,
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

/* ---------------- 登记回款 ---------------- */

const settleOpen = ref(false);
const settleSaving = ref(false);
const settleTarget = ref<KolReceiptDto | null>(null);
const form = reactive({
  status: 'RECEIVED' as KolReceiptDto['status'],
  receivedYuan: 0,
  receivedAt: '',
  receivedMethod: '银行转账',
  note: '',
});

const statusOptions = computed(() =>
  Object.entries(KOL_RECEIPT_STATUS).map(([key, meta]) => ({ key, label: meta.label })),
);

function openSettle(row: KolReceiptDto): void {
  if (!canSettle.value) {
    ui.notify('只有管理员可以登记回款', 'warning');
    return;
  }
  settleTarget.value = row;
  form.status = row.status === 'PENDING' ? 'RECEIVED' : row.status;
  form.receivedYuan = row.receivedCent / 100;
  form.receivedAt = row.receivedAt?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
  form.receivedMethod = row.receivedMethod ?? '银行转账';
  form.note = row.receiptNote ?? '';
  settleOpen.value = true;
}

async function submitSettle(): Promise<void> {
  const row = settleTarget.value;
  if (!row) return;
  settleSaving.value = true;
  try {
    await api.admin.kol.receipts.settle(row.orderId, {
      status: form.status,
      receivedCent:
        form.status === 'PARTIAL' ? Math.round(form.receivedYuan * 100) : undefined,
      receivedAt: form.status === 'PENDING' ? undefined : form.receivedAt || undefined,
      receivedMethod: form.status === 'PENDING' ? undefined : form.receivedMethod || undefined,
      note: form.note || undefined,
    });
    ui.notify('回款状态已更新', 'success');
    settleOpen.value = false;
    await load();
  } finally {
    settleSaving.value = false;
  }
}

onMounted(async () => {
  const [brandList] = await Promise.all([
    api.admin.kol.brands.options().catch(() => [] as KolBrandDto[]),
    load(),
  ]);
  brands.value = brandList;
});
</script>

<template>
  <div>
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="page-title">品牌回款</h1>
        <p class="mt-1 text-xs text-slate-500">
          品牌把商单的钱打给公司。与「结算管理」是两条线：这里管<span class="font-medium">进账</span>，结算管<span class="font-medium">付给达人</span>。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <el-input v-model="keyword" placeholder="单号 / 内容 / 品牌 / 达人" clearable class="!w-56" @keyup.enter="search" />
        <el-select v-model="status" placeholder="全部状态" clearable class="!w-32" @change="search">
          <el-option v-for="o in statusOptions" :key="o.key" :label="o.label" :value="o.key" />
        </el-select>
        <el-select v-model="brandId" placeholder="全部品牌" clearable filterable class="!w-36" @change="search">
          <el-option v-for="b in brands" :key="b.id" :label="b.name" :value="b.id" />
        </el-select>
        <el-date-picker
          v-model="range"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="接单起"
          end-placeholder="接单止"
          class="!w-60"
          @change="search"
        />
        <el-button @click="search">查询</el-button>
      </div>
    </div>

    <div class="mb-3 grid grid-cols-3 gap-3">
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">本页应收</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ money(sum.gross) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">本页已收</p>
        <p class="mt-1 text-lg font-semibold text-[var(--ok)]">{{ money(sum.received) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">本页未收</p>
        <p class="mt-1 text-lg font-semibold text-[var(--danger)]">{{ money(sum.outstanding) }}</p>
      </div>
    </div>

    <ResponsiveTable :columns="columns" :rows="rows" :loading="loading" :total="total" :page="page" :page-size="pageSize" @change-page="(p: number) => { page = p; load(); }">
      <template #cell="{ column, row }">
        <template v-if="column.key === 'grossCent'">{{ money(row.grossCent as number) }}</template>
        <template v-else-if="column.key === 'receivedCent'">
          <span :class="(row.receivedCent as number) > 0 ? 'text-[var(--ok)]' : 'text-slate-400'">{{ money(row.receivedCent as number) }}</span>
        </template>
        <template v-else-if="column.key === 'outstandingCent'">
          <span :class="(row.outstandingCent as number) > 0 ? 'font-medium text-[var(--danger)]' : 'text-slate-400'">{{ money(row.outstandingCent as number) }}</span>
        </template>
        <template v-else-if="column.key === 'status'">
          <span class="rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_RECEIPT_STATUS, row.status as string).cls">{{ kolBadge(KOL_RECEIPT_STATUS, row.status as string).label }}</span>
        </template>
        <template v-else-if="column.key === 'actions'">
          <el-button size="small" text type="primary" :disabled="!canSettle" @click="openSettle(row.raw as KolReceiptDto)">登记回款</el-button>
        </template>
      </template>
      <template #card="{ row }">
        <div class="space-y-1">
          <p class="text-sm font-medium text-slate-900">{{ row.brandName }} · {{ row.title }}</p>
          <p class="text-xs text-slate-500">{{ row.orderNo }} · {{ row.kolNickname }}</p>
          <p class="text-xs">应收 {{ money(row.grossCent as number) }} · 已收 <span class="text-[var(--ok)]">{{ money(row.receivedCent as number) }}</span> · 未收 <span class="text-[var(--danger)]">{{ money(row.outstandingCent as number) }}</span></p>
          <div class="flex items-center gap-2 pt-1">
            <span class="rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_RECEIPT_STATUS, row.status as string).cls">{{ kolBadge(KOL_RECEIPT_STATUS, row.status as string).label }}</span>
            <el-button size="small" text type="primary" :disabled="!canSettle" @click="openSettle(row.raw as KolReceiptDto)">登记回款</el-button>
          </div>
        </div>
      </template>
    </ResponsiveTable>

    <el-dialog v-model="settleOpen" title="登记回款" width="min(520px, 94vw)">
      <div v-if="settleTarget" class="space-y-3">
        <div class="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          {{ settleTarget.orderNo }} · {{ settleTarget.brandName }} · {{ settleTarget.title }}<br />
          应收 {{ money(settleTarget.grossCent) }}，当前已收 {{ money(settleTarget.receivedCent) }}
        </div>
        <el-form label-width="88px">
          <el-form-item label="回款状态">
            <el-radio-group v-model="form.status">
              <el-radio-button v-for="o in statusOptions" :key="o.key" :value="o.key">{{ o.label }}</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item v-if="form.status === 'PARTIAL'" label="已收金额">
            <el-input-number v-model="form.receivedYuan" :min="0" :precision="2" :step="100" class="!w-40" />
            <span class="ml-2 text-xs text-slate-500">元（不能超过应收）</span>
          </el-form-item>
          <template v-if="form.status !== 'PENDING'">
            <el-form-item label="到账日期">
              <el-date-picker v-model="form.receivedAt" type="date" value-format="YYYY-MM-DD" class="!w-40" />
            </el-form-item>
            <el-form-item label="到账方式">
              <el-input v-model="form.receivedMethod" placeholder="银行转账 / 微信 / 现金" class="!w-52" />
            </el-form-item>
          </template>
          <el-form-item label="备注">
            <el-input v-model="form.note" type="textarea" :rows="2" maxlength="200" show-word-limit />
          </el-form-item>
        </el-form>
        <p class="text-xs text-slate-500">
          「已回款」会按应收金额记全额；「免收」视为不再追这笔钱，未收金额归零；「部分回款」需要手填金额。
        </p>
      </div>
      <template #footer>
        <el-button @click="settleOpen = false">取消</el-button>
        <el-button type="primary" :loading="settleSaving" @click="submitSettle">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
