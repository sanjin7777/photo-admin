<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import type { KolModelOptionDto, KolProfileDto, KolSocialLinkDto } from '@photo/shared';
import { api } from '../../api';
import { useSessionStore } from '../../stores/session';
import { useUiStore } from '../../stores/ui';
import ResponsiveTable, { type TableColumn } from '../../components/ResponsiveTable.vue';
import ImageThumb from '../../components/ImageThumb.vue';
import ImageUploader from '../../components/ImageUploader.vue';
import { bpsText, money } from '../../utils/money';
import { SOCIAL_PLATFORM } from '../../utils/labels';
import {
  KOL_PROFILE_STATUS,
  kolBadge,
  settleModeText,
  socialsText,
} from '../../utils/kolLabels';

const ui = useUiStore();
const session = useSessionStore();
/** 只有管理员能看银行卡与税票备注；无权限时服务端本来就下发 null，这里再挡一次省得空字段看着奇怪 */
const canSensitive = computed(() => session.can('admin:kol:sensitive'));

const keyword = ref('');
const status = ref<''>('');
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const list = ref<KolProfileDto[]>([]);

interface Row extends Record<string, unknown> {
  id: string;
  nickname: string;
  realName: string | null;
  socialsText: string;
  defaultCommissionBps: number | null;
  settleMode: string;
  status: string;
  orderCount: number;
  netTotalCent: number;
  raw: KolProfileDto;
}

const rows = computed<Row[]>(() =>
  list.value.map((k) => ({
    id: k.id,
    nickname: k.nickname,
    realName: k.realName,
    socialsText: socialsText(k.socials, SOCIAL_PLATFORM),
    defaultCommissionBps: k.defaultCommissionBps,
    settleMode: k.settleMode,
    status: k.status,
    orderCount: k.orderCount,
    netTotalCent: k.netTotalCent,
    raw: k,
  })),
);

const columns: TableColumn[] = [
  { key: 'nickname', label: '达人', width: 190 },
  { key: 'socialsText', label: '社交账号', width: 220 },
  { key: 'defaultCommissionBps', label: '默认分成', width: 100 },
  { key: 'settleMode', label: '结算主体', width: 100 },
  { key: 'orderCount', label: '商单数', width: 90 },
  { key: 'netTotalCent', label: '累计应付', width: 120 },
  { key: 'status', label: '状态', width: 90 },
  { key: 'actions', label: '操作', width: 130 },
];

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.admin.kol.profiles.list({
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

/* ---------------- 新建 / 编辑 ---------------- */
const dialogOpen = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);

interface SocialForm { platform: string; account: string; url: string }

const form = reactive({
  modelId: '' as string,
  nickname: '',
  realName: '',
  phone: '',
  avatarUrl: '' as string,
  socials: [] as SocialForm[],
  /** 界面上按百分比填（30 表示 30%），保存时乘 100 存万分比 */
  commissionPercent: null as number | null,
  settleMode: 'PERSONAL' as 'PERSONAL' | 'COMPANY',
  bankInfo: '',
  taxNote: '',
  status: 'ACTIVE' as 'ACTIVE' | 'PAUSED',
  note: '',
});

/**
 * ImageUploader 收的是 string[]，档案只存一张头像，用 computed 包一层做单值映射。
 * 不直接在模板里写数组字面量：那样每次渲染都是新数组，上传组件内部 watch 会反复触发。
 */
const avatarList = computed<string[]>({
  get: () => (form.avatarUrl ? [form.avatarUrl] : []),
  set: (v) => { form.avatarUrl = v[0] ?? ''; },
});

/** 把 30 换算成「公司留 30%，达人拿 70%」这种一眼能懂的话，避免把比例填反 */
const commissionPreview = computed(() => {
  const p = form.commissionPercent;
  if (p === null || Number.isNaN(p)) return '未设定：建单时必须手填比例';
  if (p === 0) return '不抽成：品牌付多少，达人拿多少';
  const kolShare = Math.round((100 - p) * 100) / 100;
  return `公司留 ${p}%，达人拿 ${kolShare}%`;
});

const modelOptions = ref<KolModelOptionDto[]>([]);

async function loadModelOptions(): Promise<void> {
  try {
    modelOptions.value = await api.admin.kol.profiles.modelOptions();
  } catch {
    modelOptions.value = [];
  }
}

function resetForm(): void {
  form.modelId = '';
  form.nickname = '';
  form.realName = '';
  form.phone = '';
  form.avatarUrl = '';
  form.socials = [{ platform: 'XIAOHONGSHU', account: '', url: '' }];
  form.commissionPercent = null;
  form.settleMode = 'PERSONAL';
  form.bankInfo = '';
  form.taxNote = '';
  form.status = 'ACTIVE';
  form.note = '';
}

function openCreate(): void {
  editingId.value = null;
  resetForm();
  void loadModelOptions();
  dialogOpen.value = true;
}

function openEdit(k: KolProfileDto): void {
  editingId.value = k.id;
  form.modelId = k.modelId ?? '';
  form.nickname = k.nickname;
  form.realName = k.realName ?? '';
  form.phone = k.phone ?? '';
  form.avatarUrl = k.avatarUrl ?? '';
  form.socials = k.socials.length
    ? k.socials.map((s) => ({ platform: s.platform, account: s.account, url: s.url ?? '' }))
    : [{ platform: 'XIAOHONGSHU', account: '', url: '' }];
  form.commissionPercent = k.defaultCommissionBps === null ? null : k.defaultCommissionBps / 100;
  form.settleMode = k.settleMode;
  form.bankInfo = k.bankInfo ?? '';
  form.taxNote = k.taxNote ?? '';
  form.status = k.status;
  form.note = k.note ?? '';
  dialogOpen.value = true;
}

/**
 * 从模特库带入：只复制档案字段，不建立实时同步关系。
 * 模特那边改三围、改照片都不影响这里 —— KOL 侧关心的是商务信息（分成、银行卡、税票）。
 */
function applyModelOption(id: string): void {
  const m = modelOptions.value.find((x) => x.modelId === id);
  if (!m) return;
  form.modelId = m.modelId;
  form.nickname = m.nickname;
  form.realName = m.realName ?? '';
  form.avatarUrl = m.avatarUrl ?? '';
  form.socials = m.socials.length
    ? m.socials.map((s) => ({ platform: s.platform, account: s.account, url: s.url ?? '' }))
    : [{ platform: 'XIAOHONGSHU', account: '', url: '' }];
}

function addSocial(): void {
  form.socials.push({ platform: 'DOUYIN', account: '', url: '' });
}

function removeSocial(i: number): void {
  form.socials.splice(i, 1);
  if (!form.socials.length) form.socials.push({ platform: 'XIAOHONGSHU', account: '', url: '' });
}

async function save(): Promise<void> {
  if (saving.value) return;
  const nickname = form.nickname.trim();
  if (!nickname) {
    ui.notify('请填写达人昵称', 'warning');
    return;
  }
  const socials: KolSocialLinkDto[] = form.socials
    .filter((s) => s.account.trim())
    .map((s) => ({ platform: s.platform, account: s.account.trim(), url: s.url.trim() || null }));
  const payload = {
    modelId: form.modelId || null,
    nickname,
    realName: form.realName.trim() || null,
    phone: form.phone.trim() || null,
    avatarUrl: form.avatarUrl.trim() || null,
    socials,
    defaultCommissionBps:
      form.commissionPercent === null ? null : Math.round(form.commissionPercent * 100),
    settleMode: form.settleMode,
    bankInfo: form.bankInfo.trim() || null,
    taxNote: form.taxNote.trim() || null,
    status: form.status,
    note: form.note.trim() || null,
  };
  saving.value = true;
  try {
    if (editingId.value) await api.admin.kol.profiles.update(editingId.value, payload);
    else await api.admin.kol.profiles.create(payload);
    ui.notify(editingId.value ? '已保存' : '已新建达人档案', 'success');
    dialogOpen.value = false;
    await load();
  } catch {
    // 已提示
  } finally {
    saving.value = false;
  }
}

async function remove(k: KolProfileDto): Promise<void> {
  try {
    await ui.confirm(`删除达人档案「${k.nickname}」？已关联的商单与结算记录会保留。`);
  } catch {
    return;
  }
  try {
    await api.admin.kol.profiles.remove(k.id);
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
      <h1 class="text-lg font-semibold text-slate-900">达人档案</h1>
      <p class="text-xs text-slate-500">达人不是本站会员；可从模特库一键带入，之后各自独立维护</p>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <el-input v-model="keyword" placeholder="昵称 / 手机号 / 社交账号" clearable style="width: 220px"
          @keyup.enter="search" @clear="search" />
        <el-select v-model="status" placeholder="全部状态" clearable style="width: 120px" @change="search">
          <el-option label="合作中" value="ACTIVE" />
          <el-option label="已暂停" value="PAUSED" />
        </el-select>
        <el-button @click="search">搜索</el-button>
        <el-button type="primary" @click="openCreate">+ 新建达人</el-button>
      </div>
    </header>

    <div v-loading="loading">
      <ResponsiveTable :rows="rows" :columns="columns" empty-text="还没有达人档案">
        <template #cell="{ row, column }">
          <template v-if="column.key === 'nickname'">
            <div class="flex items-center gap-2">
              <ImageThumb :urls="row.raw.avatarUrl ? [row.raw.avatarUrl as string] : []"
                size-class="h-8 w-8 rounded-full" fallback="无" />
              <div class="min-w-0">
                <p class="truncate font-medium text-slate-800">{{ row.nickname }}</p>
                <p v-if="row.realName" class="truncate text-xs text-slate-500">{{ row.realName }}</p>
              </div>
            </div>
          </template>
          <template v-else-if="column.key === 'defaultCommissionBps'">
            <span :class="row.defaultCommissionBps === null ? 'text-amber-600' : 'text-slate-800'">
              {{ bpsText(row.defaultCommissionBps as number | null) }}
            </span>
          </template>
          <template v-else-if="column.key === 'settleMode'">{{ settleModeText(row.settleMode as string) }}</template>
          <template v-else-if="column.key === 'netTotalCent'">{{ money(row.netTotalCent as number) }}</template>
          <template v-else-if="column.key === 'status'">
            <span class="rounded px-1.5 py-0.5 text-xs"
              :class="kolBadge(KOL_PROFILE_STATUS, row.status as string).cls">
              {{ kolBadge(KOL_PROFILE_STATUS, row.status as string).label }}
            </span>
          </template>
          <template v-else-if="column.key === 'actions'">
            <div class="flex gap-1">
              <el-button size="small" text @click="openEdit(row.raw as KolProfileDto)">编辑</el-button>
              <el-button size="small" text type="danger" @click="remove(row.raw as KolProfileDto)">删除</el-button>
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

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑达人档案' : '新建达人档案'"
      width="min(760px, 96vw)" top="4vh">
      <div class="max-h-[72vh] overflow-y-auto pr-1">
        <div v-if="!editingId" class="mb-4 rounded-lg bg-slate-50 px-3 py-2">
          <p class="mb-1.5 text-xs text-slate-500">从模特库带入（可选）：只复制昵称、社交账号、头像，之后各自维护</p>
          <el-select v-model="form.modelId" placeholder="选择模特" clearable filterable class="w-full"
            @change="applyModelOption">
            <el-option v-for="m in modelOptions" :key="m.modelId" :value="m.modelId"
              :label="`${m.nickname}${m.importedKolId ? '（已建档）' : ''}`" :disabled="Boolean(m.importedKolId)" />
          </el-select>
        </div>

        <p class="mb-2 border-l-2 border-blue-500 pl-2 text-xs font-medium text-slate-600">基本信息</p>
        <div class="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">昵称 *</span>
            <el-input v-model="form.nickname" placeholder="对外展示的达人名" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">真实姓名</span>
            <el-input v-model="form.realName" placeholder="结算收款用" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">手机号</span>
            <el-input v-model="form.phone" placeholder="联系用" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">默认分成比例（%）</span>
            <el-input-number v-model="form.commissionPercent" :min="0" :max="100" :precision="2"
              :step="1" controls-position="right" class="w-full" placeholder="留空表示未设定" />
            <span class="mt-1 block text-xs text-slate-400">{{ commissionPreview }}</span>
          </label>
        </div>

        <div class="mt-3">
          <span class="mb-1 block text-xs text-slate-500">头像</span>
          <ImageUploader v-model="avatarList" :max="1" cover-hint="" />
        </div>

        <p class="mt-4 mb-2 border-l-2 border-blue-500 pl-2 text-xs font-medium text-slate-600">社交账号</p>
        <div v-for="(s, i) in form.socials" :key="i" class="mb-2 flex flex-wrap items-center gap-2">
          <el-select v-model="s.platform" class="w-[128px] shrink-0">
            <el-option v-for="(label, key) in SOCIAL_PLATFORM" :key="key" :label="label" :value="key" />
          </el-select>
          <el-input v-model="s.account" placeholder="账号" class="min-w-[120px] flex-1" />
          <el-input v-model="s.url" placeholder="主页链接（可选）" class="min-w-[160px] flex-[1.5]" />
          <el-button size="small" text type="danger" class="shrink-0" @click="removeSocial(i)">删除</el-button>
        </div>
        <el-button size="small" text type="primary" class="!px-0" @click="addSocial">+ 添加社交账号</el-button>

        <p class="mt-4 mb-2 border-l-2 border-blue-500 pl-2 text-xs font-medium text-slate-600">结算与合作状态</p>
        <div class="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">结算主体</span>
            <el-select v-model="form.settleMode" class="w-full">
              <el-option label="个人" value="PERSONAL" />
              <el-option label="公司" value="COMPANY" />
            </el-select>
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">合作状态</span>
            <el-select v-model="form.status" class="w-full">
              <el-option label="合作中" value="ACTIVE" />
              <el-option label="已暂停" value="PAUSED" />
            </el-select>
          </label>
        </div>

        <template v-if="canSensitive">
          <p class="mt-4 mb-2 border-l-2 border-amber-500 pl-2 text-xs font-medium text-slate-600">
            收款与税票（仅管理员可见）
          </p>
          <div class="space-y-3">
            <label class="block">
              <span class="mb-1 block text-xs text-slate-500">收款账户信息</span>
              <el-input v-model="form.bankInfo" type="textarea" :rows="2"
                placeholder="开户行 + 卡号后四位或对公账号" />
            </label>
            <label class="block">
              <span class="mb-1 block text-xs text-slate-500">税票备注</span>
              <el-input v-model="form.taxNote" placeholder="例如：个人劳务 / 需提供 6% 增值税专票" />
            </label>
          </div>
        </template>
        <p v-else class="mt-4 rounded bg-slate-50 px-3 py-2 text-xs text-slate-500">
          收款账户与税票备注仅管理员可查看与维护。
        </p>

        <p class="mt-4 mb-2 border-l-2 border-blue-500 pl-2 text-xs font-medium text-slate-600">备注</p>
        <el-input v-model="form.note" type="textarea" :rows="2" placeholder="合作偏好、沟通习惯等" />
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
