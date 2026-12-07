<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import type { KolBrandDto } from '@photo/shared';
import { api } from '../../api';
import { useUiStore } from '../../stores/ui';
import ResponsiveTable, { type TableColumn } from '../../components/ResponsiveTable.vue';
import { money } from '../../utils/money';

const ui = useUiStore();

const keyword = ref('');
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const list = ref<KolBrandDto[]>([]);

/** 扁平行：ResponsiveTable 的泛型要求 Record<string, unknown>，DTO 直接塞进去索引签名不成立 */
interface Row extends Record<string, unknown> {
  id: string;
  name: string;
  industry: string | null;
  contactText: string;
  orderCount: number;
  grossCent: number;
  note: string | null;
  raw: KolBrandDto;
}

const rows = computed<Row[]>(() =>
  list.value.map((b) => ({
    id: b.id,
    name: b.name,
    industry: b.industry,
    contactText: b.contacts.length
      ? `${b.contacts[0]!.name}${b.contacts[0]!.phone ? ` ${b.contacts[0]!.phone}` : ''}${b.contacts.length > 1 ? ` 等 ${b.contacts.length} 人` : ''}`
      : '—',
    orderCount: b.orderCount,
    grossCent: b.grossCent,
    note: b.note,
    raw: b,
  })),
);

const columns: TableColumn[] = [
  { key: 'name', label: '品牌', width: 160 },
  { key: 'industry', label: '行业', width: 100 },
  { key: 'contactText', label: '对接人', width: 180 },
  { key: 'orderCount', label: '商单数', width: 90 },
  { key: 'grossCent', label: '成交额', width: 120 },
  { key: 'note', label: '备注', width: 200 },
  { key: 'actions', label: '操作', width: 130 },
];

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.brands.list({
      page: page.value,
      pageSize,
      keyword: keyword.value.trim() || undefined,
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

interface ContactForm { name: string; phone: string; note: string }

const form = reactive({
  name: '',
  industry: '',
  note: '',
  contacts: [] as ContactForm[],
});

function resetForm(): void {
  form.name = '';
  form.industry = '';
  form.note = '';
  form.contacts = [{ name: '', phone: '', note: '' }];
}

function openCreate(): void {
  editingId.value = null;
  resetForm();
  dialogOpen.value = true;
}

function openEdit(b: KolBrandDto): void {
  editingId.value = b.id;
  form.name = b.name;
  form.industry = b.industry ?? '';
  form.note = b.note ?? '';
  // 至少留一个空行，否则「只有一个对接人」的品牌打开后无从增删
  form.contacts = b.contacts.length
    ? b.contacts.map((c) => ({ name: c.name, phone: c.phone ?? '', note: c.note ?? '' }))
    : [{ name: '', phone: '', note: '' }];
  dialogOpen.value = true;
}

function addContact(): void {
  form.contacts.push({ name: '', phone: '', note: '' });
}

function removeContact(i: number): void {
  form.contacts.splice(i, 1);
  if (!form.contacts.length) addContact();
}

async function save(): Promise<void> {
  if (saving.value) return;
  const name = form.name.trim();
  if (!name) {
    ui.notify('请填写品牌名', 'warning');
    return;
  }
  // 空白对接人直接丢弃：表单默认给了一行空的，用户没填就提交不该报错
  const contacts = form.contacts
    .filter((c) => c.name.trim())
    .map((c) => ({ name: c.name.trim(), phone: c.phone.trim() || null, note: c.note.trim() || null }));
  const payload = {
    name,
    industry: form.industry.trim() || null,
    note: form.note.trim() || null,
    contacts,
  };
  saving.value = true;
  try {
    if (editingId.value) await api.admin.kol.brands.update(editingId.value, payload);
    else await api.admin.kol.brands.create(payload);
    ui.notify(editingId.value ? '已保存' : '已新建品牌', 'success');
    dialogOpen.value = false;
    await load();
  } catch {
    // 业务错误（重名等）已由 http.onError 统一提示
  } finally {
    saving.value = false;
  }
}

async function remove(b: KolBrandDto): Promise<void> {
  // ui.confirm 在用户点「取消」时会抛错，所以用 try/catch 而不是返回值判断
  try {
    await ui.confirm(`删除品牌「${b.name}」？已关联的商单会保留，但品牌下拉里不再出现。`);
  } catch {
    return;
  }
  try {
    await api.admin.kol.brands.remove(b.id);
    ui.notify('已删除', 'success');
    await load();
  } catch {
    // 已提示
  }
}

onMounted(load);
</script>

<template>
  <section class="space-y-3">
    <header class="flex flex-wrap items-center gap-2">
      <h1 class="text-lg font-semibold text-slate-900">品牌管理</h1>
      <p class="text-xs text-slate-500">品牌是商单的来源方；「商单数 / 成交额」按商单现算，不单独存</p>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <el-input v-model="keyword" placeholder="品牌名 / 对接人" clearable style="width: 200px"
          @keyup.enter="search" @clear="search" />
        <el-button @click="search">搜索</el-button>
        <el-button type="primary" @click="openCreate">+ 新建品牌</el-button>
      </div>
    </header>

    <div v-loading="loading">
      <ResponsiveTable :rows="rows" :columns="columns" empty-text="还没有品牌，先新建一个">
        <template #cell="{ row, column }">
          <template v-if="column.key === 'grossCent'">{{ money(row.grossCent as number) }}</template>
          <template v-else-if="column.key === 'orderCount'">
            <span :class="row.orderCount ? 'font-medium text-slate-800' : 'text-slate-400'">{{ row.orderCount }}</span>
          </template>
          <template v-else-if="column.key === 'actions'">
            <div class="flex gap-1">
              <el-button size="small" text @click="openEdit(row.raw as KolBrandDto)">编辑</el-button>
              <el-button size="small" text type="danger" @click="remove(row.raw as KolBrandDto)">删除</el-button>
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

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑品牌' : '新建品牌'" width="min(720px, 96vw)" top="6vh">
      <div class="max-h-[72vh] space-y-3 overflow-y-auto pr-1">
        <div class="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">品牌名 *</span>
            <el-input v-model="form.name" placeholder="例如：星野咖啡" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">行业</span>
            <el-input v-model="form.industry" placeholder="例如：餐饮 / 美妆 / 数码" />
          </label>
        </div>

        <div class="rounded-lg border border-slate-200 p-2.5">
          <div class="mb-2 flex items-center justify-between">
            <span class="text-xs font-medium text-slate-600">对接人</span>
            <el-button size="small" text type="primary" @click="addContact">+ 添加</el-button>
          </div>
          <p v-if="!form.contacts.length" class="text-xs text-slate-400">还没有对接人，可点右上角「+ 添加」。</p>
          <div v-for="(c, i) in form.contacts" :key="i" class="mb-2 rounded-md bg-slate-50 p-2 last:mb-0">
            <div class="flex items-center justify-between">
              <span class="text-[11px] text-slate-500">对接人 {{ i + 1 }}（换过几任都留着，方便追溯）</span>
              <el-button size="small" text type="danger" @click="removeContact(i)">删除</el-button>
            </div>
            <div class="mt-1 grid grid-cols-2 gap-2">
              <el-input v-model="c.name" size="small" placeholder="姓名" />
              <el-input v-model="c.phone" size="small" placeholder="电话" />
              <el-input v-model="c.note" size="small" placeholder="备注（职务、微信号等）" class="col-span-2" />
            </div>
          </div>
        </div>

        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">备注</span>
          <el-input v-model="form.note" type="textarea" :rows="3" placeholder="结算周期、开票要求等" />
        </label>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="dialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save">保存</el-button>
        </div>
      </template>
    </el-dialog>
  </section>
</template>
