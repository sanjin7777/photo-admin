<script setup lang="ts">
/**
 * 商单模板：把「这一类合作」的固定部分存下来，下次一键起单。
 *
 * 刻意不存达人、品牌、状态、日期 —— 模板的用途是复用投放方式，
 * 人和品牌每次都不一样；能带状态就会出现「新建的单已经是已结算」这种鬼故事。
 */
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { KolOrderTemplateDto, KolOrderType } from '@photo/shared';
import { KOL_PLATFORMS, PLATFORM_LABELS, type KolPlatform } from '@photo/shared';
import { api } from '../../api';
import { useUiStore } from '../../stores/ui';
import { money } from '../../utils/money';
import { KOL_ORDER_TYPE, kolBadge, platformsText } from '../../utils/kolLabels';

const ui = useUiStore();
const router = useRouter();

const loading = ref(false);
const list = ref<KolOrderTemplateDto[]>([]);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.orderTemplates.list({ page: 1, pageSize: 100 });
    list.value = res.list;
  } finally {
    loading.value = false;
  }
}

/* ---------------- 新建 / 编辑 ---------------- */

const dialogOpen = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);

const form = reactive({
  name: '',
  title: '',
  type: 'PAID' as KolOrderType,
  platforms: [] as KolPlatform[],
  grossYuan: 0,
  commissionPercent: null as number | null,
  deliverable: '',
  productName: '',
  productValueYuan: 0 as number | null,
  note: '',
});

const platformOptions = KOL_PLATFORMS.map((p) => ({ value: p, label: PLATFORM_LABELS[p] ?? p }));

function resetForm(): void {
  editingId.value = null;
  form.name = '';
  form.title = '';
  form.type = 'PAID';
  form.platforms = [];
  form.grossYuan = 0;
  form.commissionPercent = null;
  form.deliverable = '';
  form.productName = '';
  form.productValueYuan = 0;
  form.note = '';
}

function openCreate(): void {
  resetForm();
  dialogOpen.value = true;
}

function openEdit(tpl: KolOrderTemplateDto): void {
  editingId.value = tpl.id;
  form.name = tpl.name;
  form.title = tpl.title;
  form.type = tpl.type;
  form.platforms = [...tpl.platforms];
  form.grossYuan = tpl.grossCent / 100;
  form.commissionPercent = tpl.commissionBps === null ? null : tpl.commissionBps / 100;
  form.deliverable = tpl.deliverable ?? '';
  form.productName = tpl.productName ?? '';
  form.productValueYuan = tpl.productValueCent === null ? null : tpl.productValueCent / 100;
  form.note = tpl.note ?? '';
  dialogOpen.value = true;
}

async function save(): Promise<void> {
  if (!form.name.trim() || !form.title.trim()) {
    ui.notify('模板名称与商单内容都要填', 'warning');
    return;
  }
  if (form.commissionPercent !== null && (form.commissionPercent < 0 || form.commissionPercent > 100)) {
    ui.notify('抽成比例需在 0~100 之间', 'warning');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      name: form.name.trim(),
      title: form.title.trim(),
      type: form.type,
      platforms: form.platforms,
      grossCent: Math.round(form.grossYuan * 100),
      commissionBps:
        form.commissionPercent === null ? null : Math.round(form.commissionPercent * 100),
      deliverable: form.deliverable || null,
      productName: form.productName || null,
      productValueCent: form.productValueYuan ? Math.round(form.productValueYuan * 100) : null,
      note: form.note || null,
    };
    if (editingId.value) await api.admin.kol.orderTemplates.update(editingId.value, payload);
    else await api.admin.kol.orderTemplates.create(payload);
    ui.notify(editingId.value ? '模板已更新' : '模板已创建', 'success');
    dialogOpen.value = false;
    await load();
  } finally {
    saving.value = false;
  }
}

async function remove(tpl: KolOrderTemplateDto): Promise<void> {
  try {
    await ui.confirm(`删除模板「${tpl.name}」？已建好的商单不受影响。`);
  } catch {
    return;
  }
  await api.admin.kol.orderTemplates.remove(tpl.id);
  ui.notify('已删除', 'success');
  await load();
}

/** 一键创建：带到商单页并预填模板内容，达人/品牌仍要人手选 */
function useTemplate(tpl: KolOrderTemplateDto): void {
  void router.push({ path: '/kol/orders', query: { templateId: tpl.id } });
}

onMounted(load);
</script>

<template>
  <div>
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="text-lg font-semibold text-slate-900">商单模板</h1>
        <p class="mt-1 text-xs text-slate-500">保存常用合作信息，一键起单。模板只存投放方式，不存达人、品牌与状态。</p>
      </div>
      <el-button type="primary" @click="openCreate">+ 新建模板</el-button>
    </div>

    <div v-loading="loading" class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <div v-for="t in list" :key="t.id" class="flex flex-col rounded-xl border border-slate-200 bg-white p-3">
        <div class="flex items-start justify-between gap-2">
          <p class="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{{ t.name }}</p>
          <span class="shrink-0 rounded px-1.5 py-0.5 text-xs" :class="kolBadge(KOL_ORDER_TYPE, t.type).cls">{{ kolBadge(KOL_ORDER_TYPE, t.type).label }}</span>
        </div>
        <p class="mt-1 truncate text-xs text-slate-500">{{ t.title }}</p>
        <p class="mt-2 text-xs text-slate-600">
          {{ money(t.grossCent) }}
          <span class="text-slate-400">·</span>
          {{ t.commissionBps === null ? '抽成按达人默认' : `抽成 ${t.commissionBps / 100}%` }}
        </p>
        <p class="mt-0.5 truncate text-xs text-slate-400">{{ platformsText(t.platforms, PLATFORM_LABELS) }}</p>
        <div class="mt-auto flex items-center gap-1 pt-2">
          <el-button size="small" type="primary" plain @click="useTemplate(t)">一键创建</el-button>
          <el-button size="small" text @click="openEdit(t)">编辑</el-button>
          <el-button size="small" text type="danger" @click="remove(t)">删除</el-button>
        </div>
      </div>
      <p v-if="!list.length && !loading" class="col-span-full py-10 text-center text-sm text-slate-400">
        还没有模板。把常用的「探店视频 / 图文种草」存成模板，以后建单能少填一半。
      </p>
    </div>

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑模板' : '新建模板'" width="min(640px, 94vw)">
      <el-form label-width="92px">
        <div class="grid grid-cols-2 gap-x-3">
          <el-form-item label="模板名称" required>
            <el-input v-model="form.name" maxlength="40" placeholder="例如：探店视频-标准" />
          </el-form-item>
          <el-form-item label="商单类型">
            <el-select v-model="form.type">
              <el-option v-for="(meta, key) in KOL_ORDER_TYPE" :key="key" :label="meta.label" :value="key" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="商单内容" required>
          <el-input v-model="form.title" maxlength="100" placeholder="例如：火锅店探店短视频 1 条" />
        </el-form-item>
        <div class="grid grid-cols-2 gap-x-3">
          <el-form-item label="品牌付">
            <el-input-number v-model="form.grossYuan" :min="0" :precision="2" :step="100" class="!w-full" />
          </el-form-item>
          <el-form-item label="抽成比例">
            <el-input-number v-model="form.commissionPercent" :min="0" :max="100" :precision="2" :step="5" placeholder="留空=按达人默认" class="!w-full" />
          </el-form-item>
        </div>
        <el-form-item label="投放平台">
          <el-select v-model="form.platforms" multiple class="!w-full">
            <el-option v-for="p in platformOptions" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="交付要求">
          <el-input v-model="form.deliverable" type="textarea" :rows="2" maxlength="500" show-word-limit />
        </el-form-item>
        <div class="grid grid-cols-2 gap-x-3">
          <el-form-item label="产品名称">
            <el-input v-model="form.productName" maxlength="60" placeholder="置换/费用+产品时填" />
          </el-form-item>
          <el-form-item label="产品价值">
            <el-input-number v-model="form.productValueYuan" :min="0" :precision="2" :step="100" class="!w-full" />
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
