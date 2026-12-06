<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import type {
  KolBrandDto,
  KolOrderDto,
  KolOrderImportPreviewDto,
  KolOrderType,
  KolPlatform,
  KolProfileDto,
  KolOrderStatus,
} from '@photo/shared';
import { parseYuanToCent } from '@photo/shared';
import { api } from '../../api';
import { useUiStore } from '../../stores/ui';
import ResponsiveTable, { type TableColumn } from '../../components/ResponsiveTable.vue';
import { bpsText, money } from '../../utils/money';
import { SOCIAL_PLATFORM } from '../../utils/labels';
import { KOL_ORDER_STATUS, KOL_ORDER_TYPE, kolBadge, platformsText } from '../../utils/kolLabels';

const ui = useUiStore();

const keyword = ref('');
const status = ref<''>('');
const type = ref<''>('');
const unsettledOnly = ref(false);
const dateRange = ref<[string, string] | null>(null);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const list = ref<KolOrderDto[]>([]);

interface Row extends Record<string, unknown> {
  id: string;
  orderNo: string;
  kolNickname: string;
  brandName: string;
  title: string;
  platformsText: string;
  type: string;
  status: string;
  grossCent: number;
  commissionBps: number;
  commissionCent: number;
  netCent: number;
  acceptDate: string | null;
  settled: boolean;
  raw: KolOrderDto;
}

const rows = computed<Row[]>(() =>
  list.value.map((o) => ({
    id: o.id,
    orderNo: o.orderNo,
    kolNickname: o.kolNickname,
    brandName: o.brandName,
    title: o.title,
    platformsText: platformsText(o.platforms, SOCIAL_PLATFORM),
    type: o.type,
    status: o.status,
    grossCent: o.grossCent,
    commissionBps: o.commissionBps,
    commissionCent: o.commissionCent,
    netCent: o.netCent,
    acceptDate: o.acceptDate,
    settled: o.settled,
    raw: o,
  })),
);

const columns: TableColumn[] = [
  { key: 'orderNo', label: '单号', width: 130 },
  { key: 'kolNickname', label: '达人', width: 120 },
  { key: 'brandName', label: '品牌', width: 130 },
  { key: 'title', label: '内容', width: 200 },
  { key: 'type', label: '类型', width: 90 },
  { key: 'status', label: '状态', width: 90 },
  { key: 'grossCent', label: '品牌付', width: 110 },
  { key: 'commissionCent', label: '抽成', width: 110 },
  { key: 'netCent', label: '应付达人', width: 110 },
  { key: 'acceptDate', label: '接单日', width: 100 },
  { key: 'actions', label: '操作', width: 210 },
];

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.orders.list({
      page: page.value,
      pageSize,
      keyword: keyword.value.trim() || undefined,
      status: status.value || undefined,
      type: type.value || undefined,
      unsettledOnly: unsettledOnly.value || undefined,
      dateFrom: dateRange.value?.[0] || undefined,
      dateTo: dateRange.value?.[1] || undefined,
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

/* ---------------- 下拉数据 ---------------- */
const brandOptions = ref<KolBrandDto[]>([]);
const kolOptions = ref<KolProfileDto[]>([]);

async function loadOptions(): Promise<void> {
  const [brands, kols] = await Promise.all([
    api.admin.kol.brands.options().catch(() => [] as KolBrandDto[]),
    // 达人数量目前是个位数，一次取 100 足够；超过再改造成远程搜索
    api.admin.kol.profiles.list({ page: 1, pageSize: 100 }).catch(() => ({ list: [], total: 0 })),
  ]);
  brandOptions.value = brands;
  kolOptions.value = 'list' in kols ? kols.list : [];
}

/* ---------------- 新建 / 编辑 ---------------- */
const dialogOpen = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);
const editingSettled = ref(false);

const form = reactive({
  kolId: '',
  brandId: '',
  title: '',
  type: 'PAID' as 'PAID' | 'PAID_PRODUCT' | 'EXCHANGE' | 'DIRECT' | 'ECARD',
  platforms: [] as KolPlatform[],
  deliverable: '',
  /** 界面按元填，保存转分 */
  grossYuan: null as number | null,
  /** 留空 = 用达人档案的默认比例 */
  commissionPercent: null as number | null,
  acceptDate: '' as string,
  submitDate: '' as string,
  productName: '',
  productValueYuan: null as number | null,
  note: '',
});

const editingKol = computed(() => kolOptions.value.find((k) => k.id === form.kolId) ?? null);

/** 表单里的比例：手填优先，否则取档案默认，都没有就给 null（保存时会拦） */
const effectiveBps = computed<number | null>(() => {
  if (form.commissionPercent !== null) return Math.round(form.commissionPercent * 100);
  return editingKol.value?.defaultCommissionBps ?? null;
});

/** 预估：让填单的人当场看到「品牌付 / 抽成 / 应付达人」，不用保存后再回来对 */
const preview = computed(() => {
  const gross = Math.round((form.grossYuan ?? 0) * 100);
  const bps = effectiveBps.value;
  if (!gross || bps === null) return null;
  const commission = Math.round((gross * bps) / 10000);
  return { gross, commission, net: gross - commission };
});

function resetForm(): void {
  form.kolId = '';
  form.brandId = '';
  form.title = '';
  form.type = 'PAID';
  form.platforms = [];
  form.deliverable = '';
  form.grossYuan = null;
  form.commissionPercent = null;
  form.acceptDate = new Date().toISOString().slice(0, 10);
  form.submitDate = '';
  form.productName = '';
  form.productValueYuan = null;
  form.note = '';
}

async function openCreate(): Promise<void> {
  editingId.value = null;
  editingSettled.value = false;
  resetForm();
  await loadOptions();
  dialogOpen.value = true;
}

async function openEdit(o: KolOrderDto): Promise<void> {
  editingId.value = o.id;
  editingSettled.value = o.settled;
  resetForm();
  await loadOptions();
  form.kolId = o.kolId;
  form.brandId = o.brandId;
  form.title = o.title;
  form.type = o.type;
  form.platforms = [...o.platforms];
  form.deliverable = o.deliverable ?? '';
  form.grossYuan = o.grossCent / 100;
  form.commissionPercent = o.commissionBps / 100;
  form.acceptDate = o.acceptDate ?? '';
  form.submitDate = o.submitDate ?? '';
  form.productName = o.productName ?? '';
  form.productValueYuan = o.productValueCent === null ? null : o.productValueCent / 100;
  form.note = o.note ?? '';
  dialogOpen.value = true;
}

async function save(): Promise<void> {
  if (saving.value) return;
  if (!editingId.value) {
    if (!form.kolId) { ui.notify('请选择达人', 'warning'); return; }
    if (!form.brandId) { ui.notify('请选择品牌', 'warning'); return; }
  }
  if (!form.title.trim()) { ui.notify('请填写商单内容', 'warning'); return; }
  const gross = form.grossYuan === null ? null : Math.round(form.grossYuan * 100);
  if (gross === null || gross < 0) { ui.notify('请填写品牌实付金额', 'warning'); return; }
  const bps = effectiveBps.value;
  if (bps === null) {
    ui.notify('该达人档案没有默认分成比例，请手动填写本次分成', 'warning');
    return;
  }
  if (bps < 0 || bps > 10000) { ui.notify('分成比例需在 0%~100% 之间', 'warning'); return; }

  const common = {
    title: form.title.trim(),
    type: form.type,
    platforms: form.platforms,
    deliverable: form.deliverable.trim() || null,
    grossCent: gross,
    commissionBps: bps,
    acceptDate: form.acceptDate || null,
    submitDate: form.submitDate || null,
    productName: form.productName.trim() || null,
    productValueCent:
      form.productValueYuan === null ? null : Math.round(form.productValueYuan * 100),
    note: form.note.trim() || null,
  };

  saving.value = true;
  try {
    if (editingId.value) {
      await api.admin.kol.orders.update(editingId.value, common);
      ui.notify('已保存', 'success');
    } else {
      const res = await api.admin.kol.orders.create({
        ...common,
        kolId: form.kolId,
        brandId: form.brandId,
      });
      ui.notify(`已建单 ${res.orderNo}`, 'success');
    }
    dialogOpen.value = false;
    await load();
  } catch {
    // 已提示
  } finally {
    saving.value = false;
  }
}

/* ---------------- 状态流转 ---------------- */
const acting = ref<string | null>(null);

async function act(o: KolOrderDto, action: 'DELIVER' | 'COMPLETE' | 'CANCEL'): Promise<void> {
  const label = action === 'DELIVER' ? '标记为已交付' : action === 'COMPLETE' ? '标记为已完成' : '取消这张商单';
  try {
    await ui.confirm(`确认${label}？${action === 'CANCEL' ? '取消后不可恢复，已结算的单无法取消。' : ''}`);
  } catch {
    return;
  }
  acting.value = o.id;
  try {
    await api.admin.kol.orders.act(o.id, { action });
    ui.notify('已更新状态', 'success');
    await load();
  } catch {
    // 已提示
  } finally {
    acting.value = null;
  }
}

/* ---------------- 发布链接 ---------------- */
interface LinkRow { platform: KolPlatform; url: string; note: string }

const linkOpen = ref(false);
const linkLoading = ref(false);
const linkSaving = ref(false);
const linkOrder = ref<KolOrderDto | null>(null);
const linkRows = ref<LinkRow[]>([]);

const blankLink = (): LinkRow => ({ platform: 'XIAOHONGSHU', url: '', note: '' });

async function openLinks(o: KolOrderDto): Promise<void> {
  linkOrder.value = o;
  linkRows.value = [blankLink()];
  linkOpen.value = true;
  linkLoading.value = true;
  try {
    // 列表接口不返回 publishLinks（每行再查一次链接表会让分页变慢），进详情才拉
    const detail = await api.admin.kol.orders.detail(o.id);
    const exists = (detail.publishLinks ?? []).map((l) => ({ platform: l.platform, url: l.url, note: l.note ?? '' }));
    linkRows.value = exists.length ? exists : [blankLink()];
  } catch {
    linkOpen.value = false;
  } finally {
    linkLoading.value = false;
  }
}

function addLink(): void {
  if (linkRows.value.length >= 20) {
    ui.notify('一单最多 20 条链接', 'error');
    return;
  }
  linkRows.value.push(blankLink());
}

function removeLink(index: number): void {
  linkRows.value.splice(index, 1);
}

async function saveLinks(): Promise<void> {
  const order = linkOrder.value;
  if (!order) return;
  // 空行直接丢弃：运营常常点「+ 加一条」之后发现这个平台不用发，
  // 留个空行提交会被后端 schema 拒掉，体验很差。
  const rows = linkRows.value.filter((r) => r.url.trim() !== '');
  const bad = rows.find((r) => !/^https?:\/\//i.test(r.url.trim()));
  if (bad) {
    ui.notify('链接必须以 http:// 或 https:// 开头', 'error');
    return;
  }
  linkSaving.value = true;
  try {
    await api.admin.kol.orders.saveLinks(order.id, {
      links: rows.map((r) => ({ platform: r.platform, url: r.url.trim(), note: r.note.trim() || null })),
    });
    ui.notify('已保存发布链接', 'success');
    linkOpen.value = false;
    await load();
  } catch {
    // 已提示
  } finally {
    linkSaving.value = false;
  }
}

/* ---------------- 批量导入 ---------------- */
const importOpen = ref(false);
const importFile = ref<File | null>(null);
const importPreview = ref<KolOrderImportPreviewDto | null>(null);
const importing = ref(false);
const committing = ref(false);

function openImport(): void {
  importFile.value = null;
  importPreview.value = null;
  importOpen.value = true;
}

function onFileChange(file: File | null): void {
  importFile.value = file;
  importPreview.value = null;
}

const fileInput = ref<HTMLInputElement | null>(null);

function pickFile(): void {
  fileInput.value?.click();
}

function onFilePicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  onFileChange(input.files?.[0] ?? null);
  // 清空 value：否则再次选中同一个文件不会触发 change（用户在 Excel 里改完重传就会踩到）
  input.value = '';
}

/**
 * 下载模板。
 *
 * 不用 `<a href>` 直连：浏览器会自己发一个不带 Cookie 的导航请求，
 * 401 时把整个 SPA 顶掉变成空白页。用 fetch 走同一套 Cookie，失败只提示。
 * 文件名沿用服务端 Content-Disposition。
 */
async function downloadTemplate(): Promise<void> {
  try {
    const res = await fetch(api.admin.kol.orders.importOps.templateUrl, { credentials: 'include' });
    if (!res.ok) {
      ui.notify(res.status === 403 ? '当前账号没有下载模板的权限' : '模板下载失败，请重试', 'error');
      return;
    }
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const matched = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
    const filename = matched?.[1] ? decodeURIComponent(matched[1]) : 'kol-order-import-template.xlsx';
    const blob = await res.blob();
    if (!blob.size) {
      ui.notify('模板内容为空，请检查服务端日志', 'error');
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  } catch {
    ui.notify('模板下载失败，请检查网络', 'error');
  }
}

async function previewImport(): Promise<void> {
  if (!importFile.value) {
    ui.notify('先选择一个 .xlsx 文件', 'error');
    return;
  }
  importing.value = true;
  try {
    importPreview.value = await api.admin.kol.orders.importOps.preview(importFile.value);
  } catch {
    // 已提示
  } finally {
    importing.value = false;
  }
}

async function commitImport(): Promise<void> {
  const preview = importPreview.value;
  if (!preview) return;
  // 只提交能提交的行：ERROR 行由运营在 Excel 里改完再重新预检，
  // 这一版不做「页面内逐行修正」——表格里改十几个字段比在 Excel 里改更容易出错。
  const rows = preview.rows.filter((r) => r.status !== 'ERROR' && r.kolId && r.brandId && r.grossCent !== null);
  if (!rows.length) {
    ui.notify('没有可导入的行', 'error');
    return;
  }
  try {
    await ui.confirm(`将导入 ${rows.length} 张商单（跳过 ${preview.rows.length - rows.length} 行有问题的）。导入后单号自动生成，金额按表里的比例固化。确认导入？`);
  } catch {
    return;
  }
  committing.value = true;
  try {
    const res = await api.admin.kol.orders.importOps.commit({
      rows: rows.map((r) => ({
        row: r.row,
        kolId: r.kolId!,
        brandId: r.brandId!,
        title: r.raw.title,
        type: (r.type ?? 'PAID') as KolOrderType,
        platforms: r.platforms ?? [],
        deliverable: r.raw.deliverable || null,
        grossCent: r.grossCent!,
        commissionBps: r.commissionBps!,
        acceptDate: r.raw.acceptDate || null,
        submitDate: r.raw.submitDate || null,
        productName: r.raw.productName || null,
        productValueCent: r.raw.productValueYuan ? parseYuanToCent(r.raw.productValueYuan) : null,
        note: r.raw.note || null,
      })),
    });
    ui.notify(`导入完成：成功 ${res.created} 张${res.failed.length ? `，失败 ${res.failed.length} 张` : ''}`, res.failed.length ? 'error' : 'success');
    importOpen.value = false;
    await load();
  } catch {
    // 已提示
  } finally {
    committing.value = false;
  }
}

/* ---------------- 导出 ---------------- */
const exporting = ref(false);

async function exportCsv(): Promise<void> {
  exporting.value = true;
  try {
    const res = await api.admin.kol.exportCsv({
      target: 'kol_orders',
      keyword: keyword.value || undefined,
      status: (status.value || undefined) as KolOrderStatus | undefined,
      type: (type.value || undefined) as KolOrderType | undefined,
      dateFrom: dateRange.value?.[0],
      dateTo: dateRange.value?.[1],
    });
    const a = document.createElement('a');
    a.href = res.url;
    const stamp = new Date().toISOString().slice(0, 10);
    a.download = `KOL商单_${stamp}.csv`;
    a.click();
    ui.notify(`已导出 ${res.rows} 张商单`, 'success');
  } catch {
    // 已提示
  } finally {
    exporting.value = false;
  }
}

onMounted(async () => {
  await load();
  await loadOptions();
});
</script>

<template>
  <section class="space-y-3">
    <header class="flex flex-wrap items-center gap-2">
      <h1 class="text-lg font-semibold text-slate-900">商单管理</h1>
      <p class="text-xs text-slate-500">金额与抽成在建单时固化；进入结算批次后不可再改</p>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <el-button :loading="exporting" @click="exportCsv">导出 CSV</el-button>
        <el-button @click="openImport">批量导入</el-button>
        <el-button type="primary" @click="openCreate">+ 新建商单</el-button>
      </div>
    </header>

    <div class="flex flex-wrap items-center gap-2 rounded-xl bg-white p-2">
      <el-input v-model="keyword" placeholder="单号 / 达人 / 品牌 / 内容" clearable style="width: 220px"
        @keyup.enter="search" @clear="search" />
      <el-select v-model="status" placeholder="全部状态" clearable style="width: 130px" @change="search">
        <el-option v-for="(m, k) in KOL_ORDER_STATUS" :key="k" :label="m.label" :value="k" />
      </el-select>
      <el-select v-model="type" placeholder="全部类型" clearable style="width: 130px" @change="search">
        <el-option v-for="(m, k) in KOL_ORDER_TYPE" :key="k" :label="m.label" :value="k" />
      </el-select>
      <el-date-picker v-model="dateRange" type="daterange" value-format="YYYY-MM-DD"
        start-placeholder="接单起" end-placeholder="接单止" style="width: 240px" @change="search" />
      <el-checkbox v-model="unsettledOnly" label="只看未结算" @change="search" />
    </div>

    <div v-loading="loading">
      <ResponsiveTable :rows="rows" :columns="columns" empty-text="还没有商单">
        <template #cell="{ row, column }">
          <template v-if="column.key === 'title'">
            <div class="min-w-0">
              <p class="truncate text-slate-800">{{ row.title }}</p>
              <p class="truncate text-xs text-slate-500">{{ row.platformsText }}</p>
            </div>
          </template>
          <template v-else-if="column.key === 'type'">
            <span class="rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_ORDER_TYPE, row.type as string).cls">
              {{ kolBadge(KOL_ORDER_TYPE, row.type as string).label }}
            </span>
          </template>
          <template v-else-if="column.key === 'status'">
            <span class="rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_ORDER_STATUS, row.status as string).cls">
              {{ kolBadge(KOL_ORDER_STATUS, row.status as string).label }}
            </span>
            <span v-if="row.settled" class="ml-1 text-xs text-emerald-600">已结算</span>
          </template>
          <template v-else-if="column.key === 'grossCent'">{{ money(row.grossCent as number) }}</template>
          <template v-else-if="column.key === 'commissionCent'">
            <div>
              <p>{{ money(row.commissionCent as number) }}</p>
              <p class="text-xs text-slate-500">{{ bpsText(row.commissionBps as number) }}</p>
            </div>
          </template>
          <template v-else-if="column.key === 'netCent'">
            <span class="font-medium text-slate-900">{{ money(row.netCent as number) }}</span>
          </template>
          <template v-else-if="column.key === 'acceptDate'">{{ row.acceptDate ?? '—' }}</template>
          <template v-else-if="column.key === 'actions'">
            <div class="flex flex-wrap gap-1">
              <el-button size="small" text :disabled="row.settled"
                @click="openEdit(row.raw as KolOrderDto)">编辑</el-button>
              <el-button size="small" text @click="openLinks(row.raw as KolOrderDto)">
                链接<template v-if="row.publishLinkCount"> {{ row.publishLinkCount }}</template>
              </el-button>
              <el-button v-if="row.status === 'IN_PROGRESS'" size="small" text type="primary"
                :loading="acting === row.id" @click="act(row.raw as KolOrderDto, 'DELIVER')">交付</el-button>
              <el-button v-if="row.status === 'IN_PROGRESS' || row.status === 'DELIVERED'" size="small" text
                type="success" :loading="acting === row.id"
                @click="act(row.raw as KolOrderDto, 'COMPLETE')">完成</el-button>
              <el-button v-if="row.status === 'IN_PROGRESS' || row.status === 'DELIVERED'" size="small" text
                type="danger" :disabled="row.settled"
                @click="act(row.raw as KolOrderDto, 'CANCEL')">取消</el-button>
            </div>
          </template>
          <template v-else>{{ row[column.key] ?? '—' }}</template>
        </template>
      </ResponsiveTable>

      <div class="mt-3 flex justify-end">
        <el-pagination v-model:current-page="page" :page-size="pageSize" :total="total"
          layout="total, prev, pager, next" background @current-change="load" />
      </div>
    </div>

    <el-dialog v-model="dialogOpen" :title="editingId ? `编辑商单` : '新建商单'"
      width="min(680px, 94vw)" top="5vh">
      <div class="max-h-[68vh] space-y-3 overflow-y-auto pr-1">
        <el-alert v-if="editingSettled" type="warning" :closable="false" show-icon
          title="这张单已进入结算批次，金额与状态不能再改。如需调整请先在结算管理里作废批次。" />

        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">达人 *</span>
            <el-select v-model="form.kolId" placeholder="选择达人" filterable :disabled="!!editingId"
              style="width: 100%">
              <el-option v-for="k in kolOptions" :key="k.id" :value="k.id"
                :label="`${k.nickname}${k.defaultCommissionBps === null ? '（未设分成）' : `（${bpsText(k.defaultCommissionBps)}）`}`" />
            </el-select>
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">品牌 *</span>
            <el-select v-model="form.brandId" placeholder="选择品牌" filterable :disabled="!!editingId"
              style="width: 100%">
              <el-option v-for="b in brandOptions" :key="b.id" :value="b.id" :label="b.name" />
            </el-select>
          </label>
        </div>
        <p v-if="editingId" class="-mt-2 text-xs text-slate-400">
          归属不可改：换人或换品牌请取消这张单后重开一张，否则历史结算对不上。
        </p>

        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">商单内容 *</span>
          <el-input v-model="form.title" placeholder="例如：秋冬新品羽绒服 1 条笔记 + 3 条图文" />
        </label>

        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">合作类型</span>
            <el-select v-model="form.type" style="width: 100%">
              <el-option v-for="(m, k) in KOL_ORDER_TYPE" :key="k" :label="m.label" :value="k" />
            </el-select>
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">投放平台</span>
            <el-select v-model="form.platforms" multiple collapse-tags style="width: 100%">
              <el-option v-for="(label, key) in SOCIAL_PLATFORM" :key="key" :label="label" :value="key" />
            </el-select>
          </label>
        </div>

        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">交付要求</span>
          <el-input v-model="form.deliverable" type="textarea" :rows="2"
            placeholder="发布形式、时间节点、需带的标签等" />
        </label>

        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">品牌实付（元）*</span>
            <el-input-number v-model="form.grossYuan" :min="0" :precision="2" :step="100"
              controls-position="right" style="width: 100%" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">分成比例（%）</span>
            <el-input-number v-model="form.commissionPercent" :min="0" :max="100" :precision="2" :step="1"
              controls-position="right" placeholder="留空取档案默认" style="width: 100%" />
            <span class="mt-0.5 block text-xs text-slate-400">
              当前生效：{{ bpsText(effectiveBps) }}（留空则用达人档案的默认比例）
            </span>
          </label>
        </div>

        <div v-if="preview" class="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
          品牌付 <b>{{ money(preview.gross) }}</b>　抽成 <b>{{ money(preview.commission) }}</b>　
          应付达人 <b class="text-slate-900">{{ money(preview.net) }}</b>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">接单日</span>
            <el-date-picker v-model="form.acceptDate" type="date" value-format="YYYY-MM-DD"
              style="width: 100%" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">交稿日</span>
            <el-date-picker v-model="form.submitDate" type="date" value-format="YYYY-MM-DD"
              style="width: 100%" />
          </label>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">产品名称（费用+产品 / 置换时填）</span>
            <el-input v-model="form.productName" placeholder="例如：羽绒服 1 件" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">产品价值（元）</span>
            <el-input-number v-model="form.productValueYuan" :min="0" :precision="2" :step="100"
              controls-position="right" style="width: 100%" />
          </label>
        </div>

        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">备注</span>
          <el-input v-model="form.note" type="textarea" :rows="2" placeholder="特殊情况、口头约定等" />
        </label>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="dialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="saving" :disabled="editingSettled" @click="save">保存</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- 发布链接：一单多平台 -->
    <el-dialog v-model="linkOpen" title="发布链接" width="min(680px, 94vw)" top="6vh">
      <div v-loading="linkLoading" class="space-y-3">
        <div class="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
          {{ linkOrder?.orderNo }} · {{ linkOrder?.kolNickname }} · {{ linkOrder?.title }}
        </div>
        <p class="text-xs text-slate-500">
          同一张商单可能在小红书、抖音、B 站各发一条，这里按平台逐条登记。
          保存是整组替换，删掉的链接会真的消失。
        </p>

        <div v-for="(row, i) in linkRows" :key="i" class="flex flex-wrap items-start gap-2">
          <el-select v-model="row.platform" style="width: 128px" class="shrink-0">
            <el-option v-for="(label, key) in SOCIAL_PLATFORM" :key="key" :label="label" :value="key" />
          </el-select>
          <el-input v-model="row.url" placeholder="https://…（发布后的作品链接）" class="min-w-[220px] flex-1" />
          <el-input v-model="row.note" placeholder="备注（选填）" class="min-w-[120px] flex-1" />
          <el-button class="shrink-0" text type="danger" @click="removeLink(i)">删除</el-button>
        </div>

        <el-button size="small" plain @click="addLink">+ 再加一条</el-button>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="linkOpen = false">取消</el-button>
          <el-button type="primary" :loading="linkSaving" @click="saveLinks">保存</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- Excel 批量导入 -->
    <el-dialog v-model="importOpen" title="批量导入商单" width="min(920px, 96vw)" top="5vh">
      <div class="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
        <el-alert type="info" :closable="false" show-icon
          title="先下载模板，填好后上传预检，确认无误再提交。达人按昵称匹配、品牌按名称匹配，两者都必须先在系统里存在。" />

        <div class="flex flex-wrap items-center gap-2">
          <el-button @click="downloadTemplate">下载模板</el-button>
          <input ref="fileInput" type="file" accept=".xlsx" class="hidden" @change="onFilePicked" />
          <el-button @click="pickFile">选择文件</el-button>
          <span class="text-xs text-slate-500">{{ importFile?.name ?? '未选择文件' }}</span>
          <el-button type="primary" :loading="importing" :disabled="!importFile" @click="previewImport">预检</el-button>
        </div>

        <template v-if="importPreview">
          <div class="flex flex-wrap gap-2 text-xs">
            <span class="rounded bg-slate-100 px-2 py-1">共 {{ importPreview.total }} 行</span>
            <span class="rounded bg-emerald-50 px-2 py-1 text-emerald-700">可导入 {{ importPreview.ok }}</span>
            <span class="rounded bg-amber-50 px-2 py-1 text-amber-700">需留意 {{ importPreview.warn }}</span>
            <span class="rounded bg-rose-50 px-2 py-1 text-rose-700">有问题 {{ importPreview.error }}</span>
          </div>
          <el-alert v-if="importPreview.fatal" type="error" :closable="false" :title="importPreview.fatal" />
          <el-alert v-if="importPreview.unknownColumns.length" type="warning" :closable="false"
            :title="`忽略未知列：${importPreview.unknownColumns.join('、')}`" />

          <el-table :data="importPreview.rows" size="small" max-height="320" border>
            <el-table-column prop="row" label="行" width="60" />
            <el-table-column label="状态" width="90">
              <template #default="{ row }">
                <span :class="row.status === 'OK' ? 'text-emerald-600' : row.status === 'WARN' ? 'text-amber-600' : 'text-rose-600'">
                  {{ row.status === 'OK' ? '可导入' : row.status === 'WARN' ? '需留意' : '有问题' }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="达人 / 品牌" min-width="150">
              <template #default="{ row }">
                <p>{{ row.raw.kolNickname || '—' }}</p>
                <p class="text-xs text-slate-500">{{ row.raw.brandName || '—' }}</p>
              </template>
            </el-table-column>
            <el-table-column label="内容" min-width="160">
              <template #default="{ row }">
                <p class="truncate">{{ row.raw.title || '—' }}</p>
                <p class="truncate text-xs text-slate-500">{{ row.raw.platforms }}</p>
              </template>
            </el-table-column>
            <el-table-column label="金额" min-width="150">
              <template #default="{ row }">
                <template v-if="row.grossCent !== null">
                  <p>{{ money(row.grossCent) }}</p>
                  <p class="text-xs text-slate-500">抽 {{ money(row.commissionCent) }} · 应付 {{ money(row.netCent) }}</p>
                </template>
                <span v-else class="text-xs text-slate-400">—</span>
              </template>
            </el-table-column>
            <el-table-column label="提示" min-width="200">
              <template #default="{ row }">
                <p v-for="(m, i) in row.messages" :key="i" class="text-xs"
                  :class="row.status === 'ERROR' ? 'text-rose-600' : 'text-slate-500'">{{ m }}</p>
              </template>
            </el-table-column>
          </el-table>
        </template>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="importOpen = false">取消</el-button>
          <el-button type="primary" :loading="committing" :disabled="!importPreview || importPreview.ok + importPreview.warn === 0"
            @click="commitImport">确认导入</el-button>
        </div>
      </template>
    </el-dialog>
  </section>
</template>
