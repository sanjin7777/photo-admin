<script setup lang="ts">
/**
 * 资产库（置换 / 费用+产品 / 电子卡 商单换回来的东西）。
 *
 * 为什么要单独一页而不是塞进商单详情：
 *   「值多少钱」和「卖了多少钱」是两码事。置换单的标价只是估值，
 *   只有记下实际卖出价，才算得清这一单到底赚了还是亏了。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import type { KolAssetDto, KolOrderDto } from '@photo/shared';
import { api } from '../../api';
import { useUiStore } from '../../stores/ui';
import { money } from '../../utils/money';
import { KOL_ASSET_SALE, kolBadge } from '../../utils/kolLabels';

const ui = useUiStore();

const loading = ref(false);
const list = ref<KolAssetDto[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 24;
const keyword = ref('');
const saleStatus = ref('');

const doneCount = computed(() => list.value.filter((a) => a.saleStatus === 'SOLD').length);
const totalValue = computed(() => list.value.reduce((s, a) => s + a.productValueCent, 0));
const soldValue = computed(() => list.value.reduce((s, a) => s + a.soldAmountCent, 0));

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.assets.list({
      page: page.value,
      pageSize,
      keyword: keyword.value.trim() || undefined,
      saleStatus: (saleStatus.value || undefined) as KolAssetDto['saleStatus'] | undefined,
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

/* ---------------- 新建 / 编辑 ---------------- */

const dialogOpen = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);
const orders = ref<KolOrderDto[]>([]);
const pickOrderId = ref('');

const form = reactive({
  name: '',
  productValueYuan: 0,
  imageUrl: '',
  saleStatus: 'KEEP' as KolAssetDto['saleStatus'],
  soldAmountYuan: 0,
  soldDate: '',
  note: '',
});

function resetForm(): void {
  editingId.value = null;
  form.name = '';
  form.productValueYuan = 0;
  form.imageUrl = '';
  form.saleStatus = 'KEEP';
  form.soldAmountYuan = 0;
  form.soldDate = '';
  form.note = '';
}

function openCreate(): void {
  resetForm();
  pickOrderId.value = '';
  dialogOpen.value = true;
}

function openEdit(asset: KolAssetDto): void {
  editingId.value = asset.id;
  pickOrderId.value = asset.orderId ?? '';
  form.name = asset.productName;
  form.productValueYuan = asset.productValueCent / 100;
  form.imageUrl = asset.imageUrls[0] ?? '';
  form.saleStatus = asset.saleStatus;
  form.soldAmountYuan = (asset.soldAmountCent ?? 0) / 100;
  form.soldDate = asset.soldDate ?? '';
  form.note = asset.note ?? '';
  dialogOpen.value = true;
}

/** 选了关联商单就顺手把商品名与标价带过来（运营最常做的重复劳动） */
function onPickOrder(orderId: string): void {
  const order = orders.value.find((o) => o.id === orderId);
  if (!order) return;
  if (!form.name.trim() && order.productName) form.name = order.productName;
  if (form.productValueYuan === 0 && order.productValueCent) form.productValueYuan = order.productValueCent / 100;
}

async function save(): Promise<void> {
  if (!form.name.trim()) {
    ui.notify('请填写资产名称', 'warning');
    return;
  }
  if (form.saleStatus === 'SOLD' && (!form.soldAmountYuan || !form.soldDate)) {
    ui.notify('标记为已售时，需要填写卖出价与卖出日期', 'warning');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      productName: form.name.trim(),
      productValueCent: Math.round(form.productValueYuan * 100),
      imageUrls: form.imageUrl ? [form.imageUrl] : [],
      saleStatus: form.saleStatus,
      soldAmountCent: form.saleStatus === 'SOLD' ? Math.round(form.soldAmountYuan * 100) : undefined,
      soldDate: form.saleStatus === 'SOLD' ? form.soldDate : undefined,
      note: form.note || null,
      orderId: pickOrderId.value || null,
    };
    if (editingId.value) await api.admin.kol.assets.update(editingId.value, payload);
    else await api.admin.kol.assets.create(payload);
    ui.notify(editingId.value ? '资产已更新' : '资产已登记', 'success');
    dialogOpen.value = false;
    await load();
  } finally {
    saving.value = false;
  }
}

async function remove(asset: KolAssetDto): Promise<void> {
  try {
    await ui.confirm(`删除资产「${asset.productName}」？`);
  } catch {
    return;
  }
  await api.admin.kol.assets.remove(asset.id);
  ui.notify('已删除', 'success');
  await load();
}

onMounted(async () => {
  await load();
  void api.admin.kol.orders
    .list({ page: 1, pageSize: 100 })
    .then((res) => { orders.value = res.list; })
    .catch(() => undefined);
});
</script>

<template>
  <div>
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="page-title">资产库</h1>
        <p class="mt-1 text-xs text-slate-500">置换 / 费用+产品 / 电子卡商单换回来的实物。标价是估值，只有「已售 + 实际卖出价」才算落袋。</p>
      </div>
      <el-button type="primary" @click="openCreate">+ 登记资产</el-button>
    </div>

    <div class="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">本页资产</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ list.length }} 件</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">标价合计</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ money(totalValue) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">已售 {{ doneCount }} 件，实收</p>
        <p class="mt-1 text-lg font-semibold text-[var(--ok)]">{{ money(soldValue) }}</p>
      </div>
      <div class="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3">
        <p class="text-xs text-slate-500">共</p>
        <p class="mt-1 text-lg font-semibold text-slate-900">{{ total }} 件</p>
      </div>
    </div>

    <div class="mb-3 flex flex-wrap items-center gap-2">
      <el-input v-model="keyword" placeholder="名称 / 品牌 / 商单号" clearable class="!w-60" @keyup.enter="search" />
      <el-select v-model="saleStatus" placeholder="全部状态" clearable class="!w-32" @change="search">
        <el-option v-for="(meta, key) in KOL_ASSET_SALE" :key="key" :label="meta.label" :value="key" />
      </el-select>
      <el-button @click="search">查询</el-button>
    </div>

    <div v-loading="loading" class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <div v-for="a in list" :key="a.id" class="overflow-hidden rounded-xl border border-slate-200 bg-[var(--surface)]">
        <div class="h-36 bg-slate-100">
          <img v-if="a.imageUrls[0]" :src="a.imageUrls[0]" :alt="a.productName" class="h-full w-full object-cover" />
          <div v-else class="flex h-full items-center justify-center text-xs text-slate-400">无图</div>
        </div>
        <div class="space-y-1 p-3">
          <div class="flex items-start justify-between gap-2">
            <p class="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{{ a.productName }}</p>
            <span class="shrink-0 rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_ASSET_SALE, a.saleStatus).cls">{{ kolBadge(KOL_ASSET_SALE, a.saleStatus).label }}</span>
          </div>
          <p class="text-xs text-slate-500">标价 {{ money(a.productValueCent) }}<span v-if="a.saleStatus === 'SOLD'"> · 卖出 {{ money(a.soldAmountCent) }}</span></p>
          <p class="truncate text-xs text-slate-400">{{ a.brandName || '—' }}<span v-if="a.orderNo"> · {{ a.orderNo }}</span></p>
          <p v-if="a.soldDate" class="text-xs text-slate-400">卖出日 {{ a.soldDate }}</p>
          <div class="flex gap-1 pt-1">
            <el-button size="small" text @click="openEdit(a)">编辑</el-button>
            <el-button size="small" text type="danger" @click="remove(a)">删除</el-button>
          </div>
        </div>
      </div>
      <p v-if="!list.length && !loading" class="col-span-full py-10 text-center text-sm text-slate-400">
        还没有资产。完成一张置换单后会自动出现在这里，也可以手动登记。
      </p>
    </div>

    <div v-if="total > pageSize" class="mt-3 flex justify-end">
      <el-pagination
        layout="prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="page"
        @current-change="(p: number) => { page = p; load(); }"
      />
    </div>

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑资产' : '登记资产'" width="min(600px, 94vw)">
      <el-form label-width="88px">
        <el-form-item label="关联商单">
          <el-select v-model="pickOrderId" clearable filterable placeholder="可不选；选了会自动带出商品名与标价" class="!w-full" @change="onPickOrder">
            <el-option v-for="o in orders" :key="o.id" :label="`${o.orderNo} · ${o.title}`" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="资产名称" required>
          <el-input v-model="form.name" maxlength="100" placeholder="例如：某品牌保温杯" />
        </el-form-item>
        <div class="grid grid-cols-2 gap-x-3">
          <el-form-item label="标价">
            <el-input-number v-model="form.productValueYuan" :min="0" :precision="2" :step="100" class="!w-full" />
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="form.saleStatus">
              <el-option v-for="(meta, key) in KOL_ASSET_SALE" :key="key" :label="meta.label" :value="key" />
            </el-select>
          </el-form-item>
          <template v-if="form.saleStatus === 'SOLD'">
            <el-form-item label="卖出价">
              <el-input-number v-model="form.soldAmountYuan" :min="0" :precision="2" :step="100" class="!w-full" />
            </el-form-item>
            <el-form-item label="卖出日期">
              <el-date-picker v-model="form.soldDate" type="date" value-format="YYYY-MM-DD" class="!w-full" />
            </el-form-item>
          </template>
        </div>
        <el-form-item label="图片地址">
          <el-input v-model="form.imageUrl" placeholder="上传后的图片路径，可留空" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.note" type="textarea" :rows="2" maxlength="500" show-word-limit />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
