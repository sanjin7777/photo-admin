<script setup lang="ts">
/**
 * 待办与日程。
 *
 * 日历上的点来自三种来源（接单日 / 交稿日 / 待办截止），由服务端一次合成 ——
 * 前端各查三次再拼的话，三种来源的时区口径迟早对不齐，
 * 而且以后加「品牌付款日」这类新来源要改三个地方。
 *
 * 「列表」与「日历」两种视图共用同一份待办数据：日历看节奏，列表做批量处理。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import type {
  KolCalendarEventDto,
  KolTodoDto,
  KolOrderDto,
  KolBrandDto,
} from '@photo/shared';
import { api } from '../../api';
import { useUiStore } from '../../stores/ui';
import { KOL_TODO_PRIORITY, KOL_CALENDAR_KIND, kolBadge } from '../../utils/kolLabels';

const ui = useUiStore();

const view = ref<'calendar' | 'list'>('calendar');
const month = ref(new Date().toISOString().slice(0, 7));

/* ---------------- 日历 ---------------- */

const events = ref<KolCalendarEventDto[]>([]);
const calendarLoading = ref(false);

const WEEK_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 生成 6×7 的月格：月首前面补上月的尾几天，保证每行都是完整的一周 */
const cells = computed(() => {
  const [y, m] = month.value.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1, 1));
  // getUTCDay: 0=周日；转换成「周一为 0」
  const offset = (first.getUTCDay() + 6) % 7;
  const start = new Date(first.getTime() - offset * 86400000);
  const byDate = new Map<string, KolCalendarEventDto[]>();
  for (const e of events.value) {
    const bucket = byDate.get(e.date) ?? [];
    bucket.push(e);
    byDate.set(e.date, bucket);
  }
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start.getTime() + i * 86400000);
    const key = d.toISOString().slice(0, 10);
    return {
      key,
      day: d.getUTCDate(),
      inMonth: key.slice(0, 7) === month.value,
      today: key === new Date().toISOString().slice(0, 10),
      list: byDate.get(key) ?? [],
    };
  });
});

async function loadCalendar(): Promise<void> {
  calendarLoading.value = true;
  try {
    const res = await api.admin.kol.todos.calendar({ month: month.value });
    events.value = res.events;
  } finally {
    calendarLoading.value = false;
  }
}

function shiftMonth(delta: number): void {
  const [y, m] = month.value.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  month.value = d.toISOString().slice(0, 7);
  void loadCalendar();
}

/* ---------------- 列表 ---------------- */

const loading = ref(false);
const list = ref<KolTodoDto[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 50;
const filter = reactive({ completed: 'false' as 'false' | 'true' | '' });

async function loadList(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.todos.list({
      page: page.value,
      pageSize,
      completed: filter.completed === '' ? undefined : filter.completed === 'true',
    });
    list.value = res.list;
    total.value = res.total;
  } finally {
    loading.value = false;
  }
}

function switchView(next: 'calendar' | 'list'): void {
  view.value = next;
  if (next === 'calendar') void loadCalendar();
  else void loadList();
}

/* ---------------- 新建 / 编辑 ---------------- */

const dialogOpen = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);
const orders = ref<KolOrderDto[]>([]);
const brands = ref<KolBrandDto[]>([]);

const form = reactive({
  content: '',
  priority: 'MEDIUM' as KolTodoDto['priority'],
  category: '其他',
  dueDate: new Date().toISOString().slice(0, 10),
  orderId: '' as string,
  brandId: '' as string,
  note: '',
});

const CATEGORIES = ['商务', '拍摄', '交付', '催款', '结算', '其他'];

function resetForm(): void {
  editingId.value = null;
  form.content = '';
  form.priority = 'MEDIUM';
  form.category = '其他';
  form.dueDate = new Date().toISOString().slice(0, 10);
  form.orderId = '';
  form.brandId = '';
  form.note = '';
}

function openCreate(): void {
  resetForm();
  dialogOpen.value = true;
}

function openEdit(todo: KolTodoDto): void {
  editingId.value = todo.id;
  form.content = todo.content;
  form.priority = todo.priority;
  form.category = todo.category;
  form.dueDate = todo.dueDate;
  form.orderId = todo.orderId ?? '';
  form.brandId = todo.brandId ?? '';
  form.note = todo.note ?? '';
  dialogOpen.value = true;
}

async function save(): Promise<void> {
  if (!form.content.trim()) {
    ui.notify('请填写待办内容', 'warning');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      content: form.content.trim(),
      priority: form.priority,
      category: form.category || '其他',
      dueDate: form.dueDate,
      orderId: form.orderId || null,
      brandId: form.brandId || null,
      note: form.note || null,
    };
    if (editingId.value) await api.admin.kol.todos.update(editingId.value, payload);
    else await api.admin.kol.todos.create(payload);
    ui.notify(editingId.value ? '待办已更新' : '待办已创建', 'success');
    dialogOpen.value = false;
    await refreshCurrent();
  } finally {
    saving.value = false;
  }
}

async function toggleDone(todo: KolTodoDto): Promise<void> {
  await api.admin.kol.todos.update(todo.id, { completed: !todo.completed });
  await refreshCurrent();
}

async function remove(todo: KolTodoDto): Promise<void> {
  try {
    await ui.confirm(`删除待办「${todo.content}」？`);
  } catch {
    return;
  }
  await api.admin.kol.todos.remove(todo.id);
  ui.notify('已删除', 'success');
  await refreshCurrent();
}

async function refreshCurrent(): Promise<void> {
  if (view.value === 'calendar') await loadCalendar();
  else await loadList();
}

onMounted(async () => {
  await loadCalendar();
  // 表单里的商单/品牌下拉按需加载，失败不影响日历本身
  void api.admin.kol.orders
    .list({ page: 1, pageSize: 100 })
    .then((res) => { orders.value = res.list; })
    .catch(() => undefined);
  void api.admin.kol.brands
    .options()
    .then((res) => { brands.value = res; })
    .catch(() => undefined);
});
</script>

<template>
  <div>
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="page-title">待办与日程</h1>
        <p class="mt-1 text-xs text-slate-500">日历上的点来自「接单日 / 交稿日 / 待办截止」三种来源，统一按东八区落点。</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <el-radio-group :model-value="view" size="small" @change="(v: string | number | boolean | undefined) => switchView(v as 'calendar' | 'list')">
          <el-radio-button value="calendar">日历</el-radio-button>
          <el-radio-button value="list">列表</el-radio-button>
        </el-radio-group>
        <el-button type="primary" @click="openCreate">+ 新建待办</el-button>
      </div>
    </div>

    <!-- 日历视图 -->
    <div v-if="view === 'calendar'" v-loading="calendarLoading" class="card overflow-hidden p-3">
      <div class="mb-3 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <el-button size="small" @click="shiftMonth(-1)">‹</el-button>
          <span class="text-sm font-medium text-slate-900">{{ month }}</span>
          <el-button size="small" @click="shiftMonth(1)">›</el-button>
          <el-button size="small" text @click="() => { month = new Date().toISOString().slice(0, 7); loadCalendar(); }">今天</el-button>
        </div>
        <div class="flex items-center gap-3 text-xs text-slate-500">
          <span v-for="(meta, key) in KOL_CALENDAR_KIND" :key="key" class="flex items-center gap-1">
            <i class="inline-block h-2 w-2 rounded-full" :class="meta.cls.split(' ')[0]?.replace('50', '400')"></i>{{ meta.label }}
          </span>
        </div>
      </div>

      <div class="grid grid-cols-7 border-b border-slate-100 pb-1 text-center text-xs text-slate-400">
        <div v-for="w in WEEK_LABELS" :key="w" class="py-1">{{ w }}</div>
      </div>
      <div class="grid grid-cols-7">
        <div
          v-for="cell in cells"
          :key="cell.key"
          class="min-h-[92px] min-w-0 border-b border-r border-line p-1 last:border-r-0"
          :class="cell.inMonth ? 'bg-[var(--surface)]' : 'bg-[var(--surface-2)]'"
        >
          <div class="mb-1 flex items-center justify-between">
            <span
              class="inline-flex h-5 w-5 items-center justify-center rounded text-xs"
              :class="cell.today ? 'bg-[var(--info-solid)] font-medium text-white' : cell.inMonth ? 'text-slate-600' : 'text-slate-300'"
            >{{ cell.day }}</span>
          </div>
          <div class="min-w-0 space-y-0.5">
            <div
              v-for="e in cell.list.slice(0, 3)"
              :key="e.id"
              class="truncate rounded px-1 py-0.5 text-[11px]"
              :class="[kolBadge(KOL_CALENDAR_KIND, e.kind).cls, e.done ? 'opacity-50 line-through' : '']"
              :title="`${kolBadge(KOL_CALENDAR_KIND, e.kind).label}｜${e.title}${e.meta ? '｜' + e.meta : ''}`"
            >{{ e.title }}</div>
            <div v-if="cell.list.length > 3" class="px-1 text-[11px] text-slate-400">还有 {{ cell.list.length - 3 }} 条</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 列表视图 -->
    <div v-else class="rounded-xl border border-slate-200 bg-[var(--surface)]">
      <div class="flex items-center justify-between border-b border-slate-100 px-3 py-2">
        <span class="text-xs text-slate-500">共 {{ total }} 条</span>
        <el-radio-group v-model="filter.completed" size="small" @change="loadList()">
          <el-radio-button value="false">未完成</el-radio-button>
          <el-radio-button value="true">已完成</el-radio-button>
          <el-radio-button value="">全部</el-radio-button>
        </el-radio-group>
      </div>
      <div v-loading="loading" class="divide-y divide-slate-100">
        <div v-for="t in list" :key="t.id" class="flex items-start gap-3 px-3 py-2.5">
          <el-checkbox :model-value="t.completed" @change="toggleDone(t)" />
          <div class="min-w-0 flex-1">
            <p class="text-sm" :class="t.completed ? 'text-slate-400 line-through' : 'text-slate-900'">{{ t.content }}</p>
            <p class="mt-0.5 text-xs text-slate-500">
              {{ t.dueDate }} · {{ t.category }}
              <span v-if="t.orderNo"> · {{ t.orderNo }}</span>
              <span v-if="t.brandName"> · {{ t.brandName }}</span>
              <span v-if="t.note"> · {{ t.note }}</span>
            </p>
          </div>
          <span class="rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_TODO_PRIORITY, t.priority).cls">{{ kolBadge(KOL_TODO_PRIORITY, t.priority).label }}优先</span>
          <el-button size="small" text @click="openEdit(t)">编辑</el-button>
          <el-button size="small" text type="danger" @click="remove(t)">删除</el-button>
        </div>
        <p v-if="!list.length && !loading" class="px-3 py-8 text-center text-sm text-slate-400">没有待办</p>
      </div>
    </div>

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑待办' : '新建待办'" width="min(560px, 94vw)">
      <el-form label-width="84px">
        <el-form-item label="内容" required>
          <el-input v-model="form.content" maxlength="200" show-word-limit placeholder="例如：催星野咖啡打第二笔款" />
        </el-form-item>
        <div class="grid grid-cols-2 gap-x-3">
          <el-form-item label="优先级">
            <el-select v-model="form.priority">
              <el-option v-for="(meta, key) in KOL_TODO_PRIORITY" :key="key" :label="meta.label" :value="key" />
            </el-select>
          </el-form-item>
          <el-form-item label="分类">
            <el-select v-model="form.category" filterable allow-create default-first-option>
              <el-option v-for="c in CATEGORIES" :key="c" :label="c" :value="c" />
            </el-select>
          </el-form-item>
          <el-form-item label="截止日">
            <el-date-picker v-model="form.dueDate" type="date" value-format="YYYY-MM-DD" class="!w-full" />
          </el-form-item>
          <el-form-item label="关联商单">
            <el-select v-model="form.orderId" clearable filterable placeholder="可不选" class="!w-full">
              <el-option v-for="o in orders" :key="o.id" :label="`${o.orderNo} · ${o.title}`" :value="o.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="关联品牌">
            <el-select v-model="form.brandId" clearable filterable placeholder="可不选" class="!w-full">
              <el-option v-for="b in brands" :key="b.id" :label="b.name" :value="b.id" />
            </el-select>
          </el-form-item>
        </div>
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
