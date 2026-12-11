<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { POSTER_SIZES, posterSizeOf, type KolModelOptionDto, type KolProfileDto, type KolSocialLinkDto } from '@photo/shared';
import { api } from '../../api';
import { useSessionStore } from '../../stores/session';
import { useUiStore } from '../../stores/ui';
import ResponsiveTable, { type TableColumn } from '../../components/ResponsiveTable.vue';
import ImageThumb from '../../components/ImageThumb.vue';
import ImageUploader from '../../components/ImageUploader.vue';
import { bpsText, money } from '../../utils/money';
import {
  COMP_CARD_PRESETS,
  COMP_CARD_PRESET_META,
  DEFAULT_COMP_CARD_TEMPLATE,
  exportCompCard,
  exportCompCardLayout,
  renderCompCard,
  renderCompCardLayout,
  type CompCardPreset,
  type CompCardTemplatePayload,
} from '../../utils/compCard';
import {
  COMP_CARD_LAYOUT_PRESET_META,
  compCardLayoutPresetOf,
  platformLabel,
  type CompCardLayoutDto,
  type CompCardOrientation,
} from '@photo/shared';
import CompCardDesigner from '../../components/CompCardDesigner.vue';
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
  /**
   * 照片墙（≤6）。`avatarUrl` 始终等于第一张——列表、商单、审计里到处在用头像，
   * 让它跟照片分开维护迟早会出现「列表还是旧头像」的错觉。
   */
  photoUrls: [] as string[],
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
 * ImageUploader 收的是 string[]，档案存 photoUrls。
 * 写入时同步 avatarUrl = 第一张：上传组件内部按数组引用比较，
 * 所以在模板里写字面量数组会让它反复触发，必须走这个 computed。
 */
const photoList = computed<string[]>({
  get: () => form.photoUrls,
  set: (v) => {
    form.photoUrls = v;
    form.avatarUrl = v[0] ?? '';
  },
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
  form.photoUrls = [];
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
  // 老档案只有头像：按单张兜底，进编辑页能看到那张图而不是空照片墙
  form.photoUrls = k.photoUrls?.length
    ? [...k.photoUrls]
    : (k.avatarUrl ? [k.avatarUrl] : []);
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
  // 模特库那边是整组照片，带入时全部复制：模卡要拼版，只有头像不够用
  form.photoUrls = m.photoUrls?.length
    ? [...m.photoUrls]
    : (m.avatarUrl ? [m.avatarUrl] : []);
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
    photoUrls: form.photoUrls.filter(Boolean),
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

/* ---------------- 模卡导出 ---------------- */
const compOpen = ref(false);
const compTarget = ref<KolProfileDto | null>(null);
/** 模板（图片占比、图在哪一侧、配色、显示哪些行），全局一份，进页面时读出来 */
const compTpl = ref<CompCardTemplatePayload>({ ...DEFAULT_COMP_CARD_TEMPLATE });
const compPreset = ref<CompCardPreset>('CLASSIC');
const compSize = ref<string>('PORTRAIT');
const compTitle = ref('');
const compContact = ref('');
const compNote = ref('');
const compPreview = ref('');
const compBusy = ref(false);
const compSaving = ref(false);
/** 取色器预设：深色底 + 几档常用主色，省得每次手动输 #RRGGBB */
const COMP_COLORS = ['#0b0d12', '#151922', '#1f2937', '#f5f5f4', '#ffffff', '#BE123C', '#2A2622', '#d4a017'];

/* ---- 自己排版（设计器） ---- */
const designerOpen = ref(false);
/** 本次导出是否用自定义版式；默认按模板里有没有版式自动决定 */
const compUseCustom = ref(false);
/** 竖版 / 横版各一份；跟模板一起存，重新打开弹窗还在 */
const compLayouts = ref<{ portrait: CompCardLayoutDto | null; landscape: CompCardLayoutDto | null }>({
  portrait: null,
  landscape: null,
});

/** 当前尺寸属于哪个方向：决定读哪一份版式 */
const compOrientation = computed<CompCardOrientation>(() =>
  posterSizeOf(compSize.value).orientation === 'landscape' ? 'landscape' : 'portrait',
);

const compLayout = computed<CompCardLayoutDto | null>(() => compLayouts.value[compOrientation.value]);

/** 真正渲染时是否走自定义版式（开关打开且这个方向真有一份） */
const useCustomLayout = computed(() => compUseCustom.value && compLayout.value !== null);

/** 打开设计器：当前方向还没有版式就按经典版起一份，所见即所改 */
function openDesigner(): void {
  if (!compLayouts.value[compOrientation.value]) {
    compLayouts.value[compOrientation.value] = compCardLayoutPresetOf('CLASSIC', compOrientation.value);
  }
  compUseCustom.value = true;
  designerOpen.value = true;
}

function onDesignerSave(next: { portrait: CompCardLayoutDto | null; landscape: CompCardLayoutDto | null }): void {
  compLayouts.value = { ...next };
  compUseCustom.value = next[compOrientation.value] !== null;
  designerOpen.value = false;
  void refreshCompPreview();
}

/** 读全局模卡模板；读失败就用内置默认值，不打扰用户 */
async function loadCompTemplate(): Promise<void> {
  try {
    compTpl.value = await api.admin.kol.compCardTemplate.get();
    compPreset.value = compTpl.value.preset;
    compLayouts.value = { ...compTpl.value.layouts };
  } catch {
    compTpl.value = { ...DEFAULT_COMP_CARD_TEMPLATE };
  }
}

/** 把当前这套设置存成默认模板，下次打开（含别人打开）就是这套 */
async function saveCompTemplate(): Promise<void> {
  compSaving.value = true;
  try {
    compTpl.value = await api.admin.kol.compCardTemplate.save({
      ...compTpl.value,
      preset: compPreset.value,
      layouts: compLayouts.value,
    });
    ui.notify('已保存为默认模卡模板', 'success');
  } catch (err) {
    ui.notify(err instanceof Error ? err.message : '保存模板失败，请重试', 'error');
  } finally {
    compSaving.value = false;
  }
}

/** 只画一张小预览图（用真实尺寸的 1/2），够看清排版又不至于每次输入都卡一下 */
async function refreshCompPreview(): Promise<void> {
  const p = compTarget.value;
  if (!p) return;
  compBusy.value = true;
  try {
    const canvas = useCustomLayout.value && compLayout.value
      ? await renderCompCardLayout({
          profile: p,
          layout: compLayout.value,
          size: compSize.value,
          brandTitle: null,
          title: compTitle.value.trim() || null,
          contact: compContact.value.trim() || null,
          note: compNote.value.trim() || null,
          platformLabel,
        })
      : await renderCompCard({
          profile: p,
          size: compSize.value,
          preset: compPreset.value,
          template: compTpl.value,
          brandTitle: null,
          title: compTitle.value.trim() || null,
          contact: compContact.value.trim() || null,
          note: compNote.value.trim() || null,
        });
    // 预览缩到 720 宽，避免 1920×1080 的 dataURL 撑爆弹窗
    const thumb = document.createElement('canvas');
    const scale = Math.min(1, 720 / canvas.width);
    thumb.width = Math.round(canvas.width * scale);
    thumb.height = Math.round(canvas.height * scale);
    thumb.getContext('2d')?.drawImage(canvas, 0, 0, thumb.width, thumb.height);
    compPreview.value = thumb.toDataURL('image/png');
  } catch {
    compPreview.value = '';
  } finally {
    compBusy.value = false;
  }
}

function openComp(k: KolProfileDto): void {
  compTarget.value = k;
  compPreset.value = compTpl.value.preset;
  compSize.value = 'PORTRAIT';
  compLayouts.value = { ...compTpl.value.layouts };
  compUseCustom.value = compTpl.value.layouts.portrait !== null;
  compTitle.value = k.nickname;
  compContact.value = [k.phone, k.realName ? `真名 ${k.realName}` : ''].filter(Boolean).join(' · ');
  compNote.value = k.note ?? '';
  compOpen.value = true;
  void refreshCompPreview();
}

async function downloadComp(): Promise<void> {
  const p = compTarget.value;
  if (!p) return;
  try {
    if (useCustomLayout.value && compLayout.value) {
      await exportCompCardLayout(
        {
          profile: p,
          layout: compLayout.value,
          size: compSize.value,
          brandTitle: null,
          title: compTitle.value.trim() || null,
          contact: compContact.value.trim() || null,
          note: compNote.value.trim() || null,
          platformLabel,
        },
        '自己排版',
      );
    } else {
      await exportCompCard({
        profile: p,
        size: compSize.value,
        preset: compPreset.value,
        template: compTpl.value,
        brandTitle: null,
        title: compTitle.value.trim() || null,
        contact: compContact.value.trim() || null,
        note: compNote.value.trim() || null,
      });
    }
    ui.notify('模卡已导出', 'success');
  } catch (err) {
    ui.notify(err instanceof Error ? err.message : '模卡导出失败，请重试', 'error');
  }
}

onMounted(async () => {
  await Promise.all([load(), loadCompTemplate()]);
});
</script>

<template>
  <section class="space-y-3">
    <header class="flex flex-wrap items-center gap-2">
      <h1 class="page-title">达人档案</h1>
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
              <ImageThumb
                :urls="((row.raw as KolProfileDto).photoUrls?.length ? (row.raw as KolProfileDto).photoUrls : ((row.raw as KolProfileDto).avatarUrl ? [(row.raw as KolProfileDto).avatarUrl as string] : []))"
                size-class="h-8 w-8 rounded-full" fallback="无" />
              <div class="min-w-0">
                <p class="truncate font-medium text-slate-800">{{ row.nickname }}</p>
                <p v-if="row.realName" class="truncate text-xs text-slate-500">{{ row.realName }}</p>
              </div>
            </div>
          </template>
          <template v-else-if="column.key === 'defaultCommissionBps'">
            <span :class="row.defaultCommissionBps === null ? 'text-[var(--warn)]' : 'text-slate-800'">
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
              <el-button size="small" text @click="openComp(row.raw as KolProfileDto)">模卡</el-button>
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

        <p class="mb-2 border-l-2 border-[var(--info)] pl-2 text-xs font-medium text-slate-600">基本信息</p>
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
          <span class="mb-1 block text-xs text-slate-500">达人照片（最多 6 张，第一张作封面）</span>
          <ImageUploader v-model="photoList" :max="6" cover-hint="" />
          <p class="mt-1 text-xs text-slate-400">模卡导出会用到这里的全部照片：1 张出大图版，3 张以上能用多图版拼版。</p>
        </div>

        <p class="mt-4 mb-2 border-l-2 border-[var(--info)] pl-2 text-xs font-medium text-slate-600">社交账号</p>
        <div v-for="(s, i) in form.socials" :key="i" class="mb-2 flex flex-wrap items-center gap-2">
          <el-select v-model="s.platform" class="w-[128px] shrink-0">
            <el-option v-for="(label, key) in SOCIAL_PLATFORM" :key="key" :label="label" :value="key" />
          </el-select>
          <el-input v-model="s.account" placeholder="账号" class="min-w-[120px] flex-1" />
          <el-input v-model="s.url" placeholder="主页链接（可选）" class="min-w-[160px] flex-[1.5]" />
          <el-button size="small" text type="danger" class="shrink-0" @click="removeSocial(i)">删除</el-button>
        </div>
        <el-button size="small" text type="primary" class="!px-0" @click="addSocial">+ 添加社交账号</el-button>

        <p class="mt-4 mb-2 border-l-2 border-[var(--info)] pl-2 text-xs font-medium text-slate-600">结算与合作状态</p>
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
          <p class="mt-4 mb-2 border-l-2 border-[var(--warn)] pl-2 text-xs font-medium text-slate-600">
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

        <p class="mt-4 mb-2 border-l-2 border-[var(--info)] pl-2 text-xs font-medium text-slate-600">备注</p>
        <el-input v-model="form.note" type="textarea" :rows="2" placeholder="合作偏好、沟通习惯等" />
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="dialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save">保存</el-button>
        </div>
      </template>
    </el-dialog>

    <!--
      模卡导出：左边预览、右边设置（与场次海报导出弹窗同一套左右结构）。
      用 flex 而不是 md:grid —— 后台常在小窗/缩放下操作，md 断点一破就变成上下堆叠，
      预览和设置分屏看不到彼此的变化，正是这个弹窗最初的问题。
    -->
    <el-dialog v-model="compOpen" title="导出达人模卡" width="min(1180px, 96vw)" top="4vh" class="comp-card-dialog">
      <div class="flex flex-col gap-4 sm:flex-row">
        <div class="min-w-0 flex-1">
          <div v-loading="compBusy" class="flex min-h-[320px] items-center justify-center rounded-lg bg-slate-100 p-3">
            <img v-if="compPreview" :src="compPreview" alt="模卡预览" class="max-h-[68vh] max-w-full rounded shadow" />
            <p v-else class="text-xs text-slate-500">正在生成预览…</p>
          </div>
          <p class="mt-2 text-xs text-slate-400">
            预览为缩略图，导出的是原尺寸 PNG。模卡在前端合成，直接下载，不占服务器存储。
          </p>
        </div>

        <div class="w-full shrink-0 space-y-3 overflow-y-auto pr-1 sm:w-[380px] sm:max-h-[70vh]">
          <div>
            <div class="mb-1.5 flex items-center justify-between">
              <p class="text-xs font-medium text-slate-600">版式</p>
              <el-tag v-if="useCustomLayout" size="small" type="success" effect="plain">自己排版</el-tag>
            </div>
            <div class="grid grid-cols-3 gap-1.5" :class="useCustomLayout ? 'opacity-50' : ''">
              <button v-for="p in COMP_CARD_PRESETS" :key="p" type="button"
                class="rounded-lg border px-1.5 py-2 text-center transition"
                :class="compPreset === p && !useCustomLayout ? 'border-[var(--info)] bg-[var(--info-soft)] ring-2 ring-[var(--info)]' : 'border-slate-200 hover:border-slate-300'"
                :title="COMP_CARD_PRESET_META[p].hint"
                @click="compPreset = p; compUseCustom = false; refreshCompPreview()">
                <span class="block text-xs font-medium text-slate-900">{{ COMP_CARD_PRESET_META[p].label }}</span>
              </button>
            </div>
            <p class="mt-1 text-[11px] leading-4 text-slate-500">
              {{ useCustomLayout ? '当前用自己排的版式，切回预设会丢掉版式里的改动（已保存的版式仍在）。' : COMP_CARD_PRESET_META[compPreset].hint }}
            </p>

            <div class="mt-2 flex items-center gap-2 rounded-lg border border-dashed border-slate-300 p-2">
              <div class="min-w-0 flex-1">
                <p class="text-xs font-medium text-slate-700">自己排版</p>
                <p class="text-[11px] leading-4 text-slate-500">
                  像海报一样拖区块：位置、字号、配色都能改，竖版横版各存一份。
                  <span v-if="compLayout" class="text-[var(--ok)]">当前方向已有一份版式。</span>
                </p>
              </div>
              <el-button size="small" type="primary" plain @click="openDesigner">
                {{ compLayout ? '编辑版式' : '开始排版' }}
              </el-button>
            </div>
            <p v-if="compLayout" class="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
              <el-switch :model-value="compUseCustom" size="small" @change="compUseCustom = Boolean($event); refreshCompPreview()" />
              导出时使用这份版式（关掉则回到上面的预设）
            </p>
          </div>

          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">尺寸 / 横竖版</span>
            <el-select v-model="compSize" class="w-full" @change="refreshCompPreview()">
              <el-option v-for="s in POSTER_SIZES" :key="s.key" :label="s.label" :value="s.key" />
            </el-select>
          </label>

          <div class="rounded-lg border border-slate-200 p-2.5">
            <p class="mb-2 text-xs font-medium text-slate-600">排版</p>
            <div class="space-y-2.5">
              <label class="block">
                <span class="mb-1 flex items-center justify-between text-xs text-slate-500">
                  <span>图片占比</span>
                  <span class="tabular-nums text-slate-400">{{ Math.round(compTpl.photoRatio * 100) }}%</span>
                </span>
                <el-slider v-model="compTpl.photoRatio" :min="0.35" :max="0.72" :step="0.01"
                  :show-tooltip="false" size="small" @change="refreshCompPreview()" />
              </label>
              <label class="block">
                <span class="mb-1 block text-xs text-slate-500">图片位置</span>
                <el-select v-model="compTpl.photoSide" class="w-full" size="small" @change="refreshCompPreview()">
                  <el-option label="自动（竖版在上 / 横版在右）" value="AUTO" />
                  <el-option label="上方" value="TOP" />
                  <el-option label="下方" value="BOTTOM" />
                  <el-option label="左侧" value="LEFT" />
                  <el-option label="右侧" value="RIGHT" />
                </el-select>
              </label>
              <div class="flex items-center justify-between">
                <span class="text-xs text-slate-500">信息对齐</span>
                <el-radio-group v-model="compTpl.align" size="small" @change="refreshCompPreview()">
                  <el-radio-button value="LEFT">左对齐</el-radio-button>
                  <el-radio-button value="CENTER">居中</el-radio-button>
                </el-radio-group>
              </div>
              <label v-if="compPreset === 'CLASSIC'" class="flex items-center justify-between">
                <span class="text-xs text-slate-500">缩略图数量</span>
                <el-select v-model="compTpl.thumbCount" size="small" class="w-[92px]" @change="refreshCompPreview()">
                  <el-option v-for="n in 4" :key="n - 1" :label="`${n - 1} 张`" :value="n - 1" />
                </el-select>
              </label>
            </div>
          </div>

          <div class="rounded-lg border border-slate-200 p-2.5">
            <p class="mb-2 text-xs font-medium text-slate-600">配色</p>
            <div class="flex items-center gap-3">
              <label class="flex items-center gap-1.5 text-xs text-slate-500">
                底色
                <el-color-picker v-model="compTpl.background" size="small" :predefine="COMP_COLORS"
                  @change="refreshCompPreview()" />
              </label>
              <label class="flex items-center gap-1.5 text-xs text-slate-500">
                主色
                <el-color-picker v-model="compTpl.accent" size="small" :predefine="COMP_COLORS"
                  @change="refreshCompPreview()" />
              </label>
              <el-button link size="small" @click="compTpl.background = null; compTpl.accent = null; refreshCompPreview()">
                恢复默认
              </el-button>
            </div>
          </div>

          <div class="rounded-lg border border-slate-200 p-2.5">
            <p class="mb-1.5 text-xs font-medium text-slate-600">显示哪些信息</p>
            <div class="grid grid-cols-2 gap-x-2 gap-y-1">
              <el-checkbox v-model="compTpl.showBrand" size="small" @change="refreshCompPreview()">品牌名</el-checkbox>
              <el-checkbox v-model="compTpl.showStats" size="small" @change="refreshCompPreview()">身高三围</el-checkbox>
              <el-checkbox v-model="compTpl.showSocials" size="small" @change="refreshCompPreview()">社交账号</el-checkbox>
              <el-checkbox v-model="compTpl.showContact" size="small" @change="refreshCompPreview()">联系方式</el-checkbox>
              <el-checkbox v-model="compTpl.showNote" size="small" @change="refreshCompPreview()">备注</el-checkbox>
            </div>
          </div>

          <div class="space-y-2">
            <label class="block">
              <span class="mb-1 block text-xs text-slate-500">标题</span>
              <el-input v-model="compTitle" placeholder="默认用达人昵称" maxlength="24" show-word-limit
                @change="refreshCompPreview()" />
            </label>
            <label class="block">
              <span class="mb-1 block text-xs text-slate-500">联系方式</span>
              <el-input v-model="compContact" placeholder="手机 / 微信号，默认按档案拼" @change="refreshCompPreview()" />
            </label>
            <label class="block">
              <span class="mb-1 block text-xs text-slate-500">补充说明</span>
              <el-input v-model="compNote" type="textarea" :rows="2" maxlength="120" show-word-limit
                placeholder="例如：可接受美妆/食品类合作" @change="refreshCompPreview()" />
            </label>
          </div>

          <p class="rounded bg-slate-50 px-2.5 py-2 text-[11px] leading-5 text-slate-500">
            照片取自达人档案（最多 6 张，第一张作封面）；身高与三围只有在档案关联了模特时才有值。
            上面的排版与配色是这个分区共用的默认模板，点「保存为默认」后所有人打开都是这套。
          </p>
        </div>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button :loading="compSaving" @click="saveCompTemplate">保存为默认</el-button>
          <el-button @click="compOpen = false">关闭</el-button>
          <el-button type="primary" @click="downloadComp">下载 PNG</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- 模卡设计器：嵌一个弹窗，避免与模卡导出弹窗抢层级 -->
    <el-dialog
      v-model="designerOpen"
      title="模卡设计器"
      width="min(1280px, 96vw)"
      top="3vh"
      append-to-body
      destroy-on-close
      class="comp-designer-dialog"
    >
      <CompCardDesigner
        v-if="compTarget"
        :profile="compTarget"
        :brand-title="null"
        :initial="compLayouts"
        @close="designerOpen = false"
        @save="onDesignerSave"
      />
    </el-dialog>
  </section>
</template>
