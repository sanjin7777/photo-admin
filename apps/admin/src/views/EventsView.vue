<script setup lang="ts">
/**
 * 场次管理：列表为主，新增/编辑一律走弹窗。
 * 表单按「基本信息 / 报名时间 / 可见性与价格 / 时段 / 图片 / 须知」分组，每个字段都是 label + 输入框。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { EventDto, EventStatus, EventVisibility, ModelProfileDto, PosterLayoutDto, RegistrationDto, SceneDto } from '@photo/shared';
import { eventCreateSchema, eventPatchSchema } from '@photo/shared';
import { api } from '../api';
import { useUiStore } from '../stores/ui';
import ImageUploader from '../components/ImageUploader.vue';
import PosterDesigner from '../components/PosterDesigner.vue';
import { EVENT_STATUS, REGISTRATION_STATUS, VISIBILITY, metaOf, personLabel, shortTime, toLocalInput, points } from '../utils/labels';
import { emptyPage, loadAllPages } from '../utils/loadAll';
import { DEFAULT_BRAND_TITLE, POSTER_SIZES, POSTER_STYLE_META, POSTER_STYLES, exportEventPoster, type PosterSizeKey, type PosterStyle } from '../utils/poster';
import AppPagination from '../components/AppPagination.vue';

const ui = useUiStore();
const router = useRouter();
const route = useRoute();

const list = ref<EventDto[]>([]);
const modelOptions = ref<ModelProfileDto[]>([]);
const sceneOptions = ref<SceneDto[]>([]);
/** 场景下拉按场地分组（optgroup），一个场地多个场景 */
const sceneGroups = computed(() => {
  const map = new Map<string, SceneDto[]>();
  for (const s of sceneOptions.value) {
    const key = s.venue || '默认场地';
    const arr = map.get(key) ?? [];
    arr.push(s);
    map.set(key, arr);
  }
  return [...map.entries()].map(([venue, scenes]) => ({ venue, scenes }));
});
/** 当前选中的场景，用于在表单上提示其场地地址 */
const selectedScene = computed(() => sceneOptions.value.find((x) => x.id === form.sceneId) ?? null);
/**
 * 模特不再区分主副：每一位都能各自选照片与服装。
 * 「第一位」只额外承担列表封面的角色（见 buildBase 的 coverUrl / posterUrls）。
 */
const loading = ref(true);
const keyword = ref('');
const filterVisibility = ref('');
const filterStatus = ref('');
/** 海报右下角两张二维码：网站码（可空，空则用内置默认图）与客服码；null 表示未配置 */
const qrUrl = ref<string | null>(null);
const siteQrUrl = ref<string | null>(null);
/** 海报左上角标题：null 表示使用内置默认文案 */
const brandTitle = ref<string | null>(null);
/** 设计器保存的自定义版式；null 表示未自定义，导出时按所选预设渲染 */
const savedLayout = ref<PosterLayoutDto | null>(null);
const qrDialogOpen = ref(false);
const qrSaving = ref(false);
const qrDraft = ref<string[]>([]);
const siteQrDraft = ref<string[]>([]);
const brandTitleDraft = ref('');
const exportingId = ref<string | null>(null);

/**
 * 场次列表改为服务端分页：场次只增不减，按页拉全量（最多 50×100）迟早会把旧场次挤出可见范围。
 * 筛选条件全部下推 SQL，前端不再对当前页做二次过滤。
 */
const filtered = computed(() => list.value);
const page = ref(1);
const pageSize = ref(20);
const total = ref(0);
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));

async function load(): Promise<void> {
  loading.value = true;
  try {
    // 模特与场景是下拉选项，数量有限，仍需一次拿全
    const [res, models, scenes] = await Promise.all([
      api.admin.events.list({
        page: page.value,
        pageSize: pageSize.value,
        status: (filterStatus.value || undefined) as EventStatus | undefined,
        visibility: (filterVisibility.value || undefined) as EventVisibility | undefined,
        keyword: keyword.value.trim() || undefined,
      }),
      loadAllPages((p, size) => api.admin.models.list({ page: p, pageSize: size }))
        .catch(() => emptyPage<ModelProfileDto>()),
      api.admin.scenes.options().catch(() => [] as SceneDto[]),
    ]);
    // 页码越界（筛选后总数变少）时回到最后一页重查，避免停在空白页
    const lastPage = Math.max(1, Math.ceil(res.total / pageSize.value));
    if (page.value > lastPage) {
      page.value = lastPage;
      return load();
    }
    list.value = res.list;
    total.value = res.total;
    modelOptions.value = models.list ?? [];
    sceneOptions.value = scenes;
    // 列表刷新后展开面板的报名缓存失效，下次展开重新拉取
    regsByEvent.value = {};
    // 海报配置读取失败不阻塞列表：按「未配置」处理，导出时给出占位提示
    try {
      const poster = await api.admin.posterSettings.get();
      qrUrl.value = poster.qrUrl;
      siteQrUrl.value = poster.siteQrUrl;
      brandTitle.value = poster.brandTitle;
      savedLayout.value = poster.layout;
    } catch {
      qrUrl.value = null;
      siteQrUrl.value = null;
      brandTitle.value = null;
      savedLayout.value = null;
    }
  } catch {    // 统一错误提示
  } finally {
    loading.value = false;
  }
}
/** 筛选条件变化必须回第 1 页，否则会停在上一次的页码上看到空列表 */
function search(): void {
  page.value = 1;
  void load();
}
function goPage(next: number): void {
  page.value = Math.min(Math.max(1, next), pageCount.value);
  void load();
}
/** 分页组件回调（页码已由组件保证合法） */
function goPageTo(next: number): void {
  if (next === page.value) return;
  page.value = next;
  void load();
}
/** 切换每页条数：回到第 1 页，避免页码越界 */
function changePageSize(size: number): void {
  pageSize.value = size;
  page.value = 1;
  void load();
}
onMounted(async () => {
  await load();
  // 概览的「新建场次」直接带 ?new=1 打开弹窗；打开后清掉参数，避免刷新反复弹出
  if (route.query.new === '1') {
    openCreate();
    void router.replace({ path: route.path });
  }
});

/* ---------------- 弹窗表单 ---------------- */
const dialogOpen = ref(false);
const saving = ref(false);
const editing = ref<EventDto | null>(null);
/** 弹窗顶部的行内错误：比 toast 更容易和表单一起看到，也便于截图反馈 */
const formError = ref('');

function invalid(message: string): void {
  formError.value = message;
  ui.notify(message, 'warning');
}

const emptyForm = () => ({
  title: '',
  subtitle: '',
  venue: '咕咕摄影棚',
  scene: '',
  ratioLabel: '4V1',
  modelIds: [] as string[],
  sceneId: '',
  visibility: 'PUBLIC' as 'PUBLIC' | 'VIP' | 'SVIP',
  registerMinLevel: 'NONE' as 'NONE' | 'VIP' | 'SVIP',
  openAt: '',
  closeAt: '',
  publicYuan: 189,
  vipYuan: 169,
  svipYuan: 149,
  allowCoupon: true,
  allowProxyShoot: false,
  refundFreeHours: 48,
  refundFeeRatio: 0,
  notice: '',
  posters: [] as string[],
  /** 未指定模特时整场共用的一组服装图（有模特时按模特分开填，见 modelWardrobes） */
  wardrobeShared: [] as string[],
  /**
   * 每位模特各自的当日服装图，与 `modelIds` 按下标一一对应。
   */
  modelWardrobes: [] as string[][],
  /** 每位模特各自的本场照片，与 `modelIds` 按下标一一对应 */
  modelPhotos: [] as string[][],
  venuePhotos: [] as string[],
});

type SessionRow = { id?: string; label: string; startAt: string; endAt: string; capacity: number };
type FormState = ReturnType<typeof emptyForm>;

const form = reactive(emptyForm());
const sessions = ref<SessionRow[]>([]);
/** 编辑态打开弹窗时的表单快照：保存时据此只提交真正变更的字段，未改字段保持库中原值 */
let pristine: { form: FormState; sessions: SessionRow[] } | null = null;

const hasRegistrations = computed(() => (editing.value?.capacityUsed ?? 0) > 0);
const dialogTitle = computed(() => (editing.value ? '编辑场次' : '新建场次'));

/**
 * 最近的一个周日（含今天）的指定时刻。
 * 若算出来的时刻已经过去（只可能是今天且已过该点），自动顺延一周。
 */
function upcomingSundayAt(hour: number, minute: number): Date {
  const now = new Date();
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  // getDay(): 0=周日；(7 - day) % 7 得到距最近周日的天数
  d.setDate(d.getDate() + (7 - d.getDay()) % 7);
  if (d.getTime() < now.getTime()) d.setDate(d.getDate() + 7);
  return d;
}

/** 每场默认时长 */
const SESSION_MINUTES = 60;
/** 场间休息（上一场结束后隔多久开始下一场） */
const SESSION_BREAK_MINUTES = 10;

/**
 * 默认三条时段：第一场「最近周日 15:00–16:00」，
 * 之后每场在**上一场结束后休息 10 分钟**再开始（15:00 / 16:10 / 17:20），
 * 不是首尾各顺延 10 分钟——那样三场会互相重叠。
 */
function defaultSessions(): Array<{ label: string; startAt: string; endAt: string; capacity: number }> {
  const base = upcomingSundayAt(15, 0);
  const stepMs = (SESSION_MINUTES + SESSION_BREAK_MINUTES) * 60_000;
  return [0, 1, 2].map((i) => {
    const start = new Date(base.getTime() + i * stepMs);
    const end = new Date(start.getTime() + SESSION_MINUTES * 60_000);
    return {
      label: `第${i + 1}场`,
      startAt: toLocalInput(start.toISOString()),
      endAt: toLocalInput(end.toISOString()),
      capacity: 4,
    };
  });
}

function resetForm(): void {
  Object.assign(form, emptyForm());
  sessions.value = defaultSessions();
  // 报名窗口给出可用的默认值：现在开始、首场前 24 小时截止，避免空白必填项卡住新建
  const now = new Date();
  const firstStart = new Date(sessions.value[0]!.startAt);
  const close = new Date(firstStart.getTime() - 24 * 3600_000);
  form.openAt = toLocalInput(now.toISOString());
  form.closeAt = toLocalInput((close.getTime() > now.getTime() ? close : firstStart).toISOString());
}

function openCreate(): void {
  editing.value = null;
  pristine = null;
  formError.value = '';
  resetForm();
  dialogOpen.value = true;
}

function openEdit(e: EventDto): void {
  editing.value = e;
  formError.value = '';
  Object.assign(form, {
    title: e.title,
    subtitle: e.subtitle ?? '',
    venue: e.venue,
    scene: e.scene ?? '',
    ratioLabel: e.ratioLabel ?? '',
    modelIds: [...(e.models?.length ? e.models.map((m) => m.id) : (e.modelId ? [e.modelId] : []))],
    sceneId: e.sceneId ?? '',
    visibility: e.visibility,
    registerMinLevel: e.registerMinLevel,
    openAt: toLocalInput(e.registrationOpenAt),
    closeAt: toLocalInput(e.registrationCloseAt),
    publicYuan: (e.prices.find((p) => p.level === 'PUBLIC')?.priceCent ?? e.feeCent) / 100,
    vipYuan: (e.prices.find((p) => p.level === 'VIP')?.priceCent ?? e.feeCent) / 100,
    svipYuan: (e.prices.find((p) => p.level === 'SVIP')?.priceCent ?? e.feeCent) / 100,
    allowCoupon: e.allowCoupon,
    allowProxyShoot: e.allowProxyShoot,
    refundFreeHours: e.refundPolicy.freeCancelBeforeHours,
    refundFeeRatio: e.refundPolicy.feeRatio,
    notice: e.notice ?? '',
    posters: [...(e.posterUrls?.length ? e.posterUrls : e.coverUrl ? [e.coverUrl] : [])].slice(0, 1),
    wardrobeShared: [...(e.wardrobeUrls ?? [])],
    /**
     * 照片与服装都按模特逐个回填。`modelSlots` 是服务端算好的权威值
     * （已内置「该模特自己的 → 整场共用 → 档案首图」的回退），直接用即可。
     */
    modelWardrobes: (e.models ?? []).map((m, i) => {
      const slot = e.modelSlots?.find((s) => s.modelId === m.id) ?? e.modelSlots?.[i];
      return [...(slot?.wardrobeUrls ?? e.wardrobeUrls ?? [])];
    }),
    modelPhotos: (e.models ?? []).map((m, i) => {
      const slot = e.modelSlots?.find((s) => s.modelId === m.id) ?? e.modelSlots?.[i];
      return [...(slot?.photoUrls ?? [])].slice(0, 1);
    }),
    venuePhotos: [...(e.venueUrls ?? [])],
  });
  // 代拍行由服务端维护（kind=PROXY），不参与常规时段的编辑与提交
  sessions.value = e.sessions
    .filter((s) => s.kind !== 'PROXY')
    .map((s) => ({
      id: s.id,
      label: s.label,
      startAt: toLocalInput(s.startAt),
      endAt: toLocalInput(s.endAt),
      capacity: s.capacity,
    }));
  pristine = {
    form: {
      ...form,
      posters: [...form.posters],
      wardrobeShared: [...form.wardrobeShared],
      // 二维数组要深拷贝一层，否则改表单会连带改到快照，差量比对失效
      modelWardrobes: form.modelWardrobes.map((w) => [...w]),
      modelPhotos: form.modelPhotos.map((p) => [...p]),
      modelIds: [...form.modelIds],
      venuePhotos: [...form.venuePhotos],
    },
    sessions: sessions.value.map((s) => ({ ...s })),
  };
  dialogOpen.value = true;
}

/**
 * 追加一条时段：从**上一场结束时间 + 10 分钟休息**开始，时长沿用上一场（拿不到按 60 分钟）。
 * 仍可手工修改。
 */
function addSession(): void {
  const last = sessions.value[sessions.value.length - 1];
  const lastStart = last?.startAt ? new Date(last.startAt) : null;
  const lastEnd = last?.endAt ? new Date(last.endAt) : null;
  const durationMs = lastStart && lastEnd && lastEnd.getTime() > lastStart.getTime()
    ? lastEnd.getTime() - lastStart.getTime()
    : SESSION_MINUTES * 60_000;
  const nextStart = lastEnd ? new Date(lastEnd.getTime() + SESSION_BREAK_MINUTES * 60_000) : null;
  const nextEnd = nextStart ? new Date(nextStart.getTime() + durationMs) : null;
  sessions.value.push({
    label: `第${sessions.value.length + 1}场`,
    startAt: nextStart ? toLocalInput(nextStart.toISOString()) : '',
    endAt: nextEnd ? toLocalInput(nextEnd.toISOString()) : '',
    capacity: last?.capacity ?? 4,
  });
}
function removeSession(i: number): void {
  if (sessions.value.length > 1) sessions.value.splice(i, 1);
}

/**
 * 选中场景库条目：自动带入场地名与场地照片，其余字段保持自由文本可改。
 * 选「暂不选择」时不清空已填内容，避免误删运营手工录入的资料。
 */
function onSceneChange(): void {
  const s = sceneOptions.value.find((x) => x.id === form.sceneId);
  if (!s) return;
  form.venue = s.venue || s.name;
  form.scene = s.name;
  form.venuePhotos = [...s.photoUrls];
}

/**
 * 模特下拉变化：为新增的模特补齐照片/服装槽位，并给还没有照片的模特随机带出一张。
 *
 * 不再区分主副模特 —— 每一位的配置方式完全一致，第一位只额外承担「列表封面」的角色。
 */
function onModelsChange(): void {
  const ids = form.modelIds;

  // 槽位与 modelIds 同长：多出来的截掉，少了的补空数组
  const resize = (list: string[][]): string[][] =>
    ids.map((_, i) => list[i] ?? []);
  form.modelWardrobes = resize(form.modelWardrobes);
  form.modelPhotos = resize(form.modelPhotos);

  ids.forEach((mid, i) => {
    const photos = modelPhotoPool(mid);
    if (form.modelPhotos[i]?.[0]) {
      // 已选图仍在该模特库里就保留；换过模特则重新随机
      if (photos.includes(form.modelPhotos[i]![0]!)) return;
    }
    form.modelPhotos[i] = photos.length
      ? [photos[Math.floor(Math.random() * photos.length)]!]
      : [];
  });

  // 列表封面跟随第一位模特
  form.posters = form.modelPhotos[0]?.[0] ? [form.modelPhotos[0]![0]!] : [];
}

/** 某位模特的照片库（用于选图） */
function modelPhotoPool(modelId: string): string[] {
  return modelOptions.value.find((m) => m.id === modelId)?.photoUrls ?? [];
}

function modelNameOf(modelId: string): string {
  return modelOptions.value.find((m) => m.id === modelId)?.stageName ?? '未命名模特';
}

function pickModelPhotoAt(index: number, url: string): void {
  form.modelPhotos[index] = [url];
  // 第一位模特的照片同时作为列表封面
  if (index === 0) form.posters = [url];
}

/** 随机换一张：尽量避开当前图，只有一张时保持不变 */
function randomModelPhotoAt(index: number): void {
  const mid = form.modelIds[index];
  if (!mid) return;
  const photos = modelPhotoPool(mid);
  const current = form.modelPhotos[index]?.[0];
  const candidates = photos.length > 1 ? photos.filter((u) => u !== current) : photos;
  if (!candidates.length) return;
  form.modelPhotos[index] = [candidates[Math.floor(Math.random() * candidates.length)]!];
  if (index === 0) form.posters = [form.modelPhotos[index]![0]!];
}

const cent = (y: number) => Math.round(Number(y) * 100);
const iso = (v: string) => new Date(v).toISOString();

/** 由表单状态构造提交载荷。编辑差量比对时对「当前 / 快照」各调用一次，未改字段序列化结果一致即被排除。 */
function buildBase(f: FormState, sess: SessionRow[]) {
  const prices = [
    { level: 'PUBLIC' as const, priceCent: cent(f.publicYuan), unitLabel: '场' },
    { level: 'VIP' as const, priceCent: cent(f.vipYuan), unitLabel: '场' },
    { level: 'SVIP' as const, priceCent: cent(f.svipYuan), unitLabel: '场' },
  ];
  return {
    title: f.title.trim(),
    subtitle: f.subtitle.trim() || null,
    venue: f.venue.trim(),
    scene: f.scene.trim() || null,
    notice: f.notice.trim() || null,
    ratioLabel: f.ratioLabel.trim() || null,
    modelIds: f.modelIds,
    modelId: f.modelIds[0] ?? null,
    sceneId: f.sceneId.trim() || null,
    visibility: f.visibility,
    registerMinLevel: f.registerMinLevel,
    allowCoupon: f.allowCoupon,
    allowProxyShoot: f.allowProxyShoot,
    refundPolicy: { freeCancelBeforeHours: Number(f.refundFreeHours), feeRatio: Number(f.refundFeeRatio) },
    registrationOpenAt: iso(f.openAt),
    registrationCloseAt: iso(f.closeAt),
    coverUrl: f.posters[0] ?? null,
    // 模特图只保留 1 张：既是列表封面，也是导出海报底图
    posterUrls: f.posters.slice(0, 1),
    /**
     * 整场服装图（兼容字段）：前台详情、列表与海报在拿不到「按模特的服装」时回退用它。
     * 有模特时取第一位模特的那组；没有模特时用自由上传的那组。
     */
    wardrobeUrls: f.modelIds.length
      ? (f.modelWardrobes[0] ?? [])
      : f.wardrobeShared,
    /** 每位模特各自的照片与服装，与 modelIds 同序 */
    modelWardrobes: f.modelIds.map((_, i) => f.modelWardrobes[i] ?? []),
    modelPhotos: f.modelIds.map((_, i) => f.modelPhotos[i] ?? []),
    venueUrls: f.venuePhotos,
    sessions: sess.map((s) => ({
      // 带 id = 更新已有排期；不带 = 新增。缺失的已有时段由服务端删除（有报名会被拒绝）
      ...(s.id ? { id: s.id } : {}),
      label: s.label.trim() || '场次',
      startAt: iso(s.startAt),
      endAt: iso(s.endAt),
      capacity: Number(s.capacity) || 1,
    })),
    prices,
  };
}

async function save(): Promise<void> {
  formError.value = '';
  if (!form.title.trim()) { invalid('请填写场次标题'); return; }
  if (!form.venue.trim()) { invalid('请填写场地'); return; }
  if (!form.openAt || !form.closeAt) { invalid('请选择报名开始与截止时间'); return; }
  if (!sessions.value.length) { invalid('至少需要一个时段'); return; }
  if (sessions.value.some((s) => !s.startAt || !s.endAt)) { invalid('每个时段都要填开始与结束时间'); return; }

  const base = buildBase(form, sessions.value);

  saving.value = true;
  try {
    if (editing.value) {
      // 只提交真正变更的字段：退款规则、优惠券开关等未改字段保持库中原值，杜绝「打开即覆盖」
      const original = pristine ? buildBase(pristine.form, pristine.sessions) : base;
      const patch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(base)) {
        if (JSON.stringify(value) !== JSON.stringify((original as Record<string, unknown>)[key])) patch[key] = value;
      }
      // 已有报名也可以调整排期：服务端会拒绝删除有报名的时段、拒绝把容量压到已报名人数以下
      if (!Object.keys(patch).length) { ui.notify('未检测到修改', 'info'); return; }
      const parsed = eventPatchSchema.safeParse(patch);
      if (!parsed.success) { invalid(parsed.error.issues[0]?.message ?? '表单校验未通过'); return; }
      await api.admin.events.update(editing.value.id, parsed.data);
      ui.notify('场次已更新', 'success');
    } else {
      const parsed = eventCreateSchema.safeParse(base);
      if (!parsed.success) { invalid(parsed.error.issues[0]?.message ?? '表单校验未通过'); return; }
      await api.admin.events.create(parsed.data);
      ui.notify('场次已保存为草稿，确认后在列表里点「发布」开放报名', 'success');
    }
    dialogOpen.value = false;
    await load();
  } catch {
    // 统一错误提示
  } finally {
    saving.value = false;
  }
}

async function cancelEvent(e: EventDto): Promise<void> {
  try {
    await ui.confirm(`确认取消「${e.title}」？已确认的报名将全额退款（会员回充积分、非会员走线下退款），历史遗留的候补记录会置为已失效。`);
  } catch { return; }
  try {
    await api.admin.events.cancel(e.id, { reason: '运营在后台取消' });
    ui.notify('场次已取消', 'success');
    await load();
  } catch {
    // 统一错误提示
  }
}

/** 恢复已取消的场次：服务端按报名窗口决定回到「报名中」还是「已发布」 */
async function restoreEvent(e: EventDto): Promise<void> {
  try {
    await ui.confirm(`恢复「${e.title}」？恢复后按当前报名时间判断回到「报名中」或「已发布」；已被取消退款的报名不会自动恢复。`);
  } catch { return; }
  try {
    await api.admin.events.restore(e.id);
    ui.notify('场次已恢复', 'success');
    await load();
  } catch {
    // 统一错误提示
  }
}

/** 草稿发布：发布后进入「报名中」，前台立即可见，报名窗口内可报名 */
async function publishEvent(e: EventDto): Promise<void> {
  try {
    await ui.confirm(`发布「${e.title}」？发布后前台立即可见，报名窗口内用户可以报名。`);
  } catch { return; }
  try {
    await api.admin.events.publish(e.id);
    ui.notify('场次已发布', 'success');
    await load();
  } catch {
    // 统一错误提示
  }
}

/* ---------------- 行内报名门槛：列表直接改，无需打开编辑弹窗 ---------------- */
const gateSavingId = ref<string | null>(null);
const GATE_LABEL: Record<'NONE' | 'VIP' | 'SVIP', string> = {
  NONE: '所有人（含非会员）', VIP: 'VIP 及以上', SVIP: '仅 SVIP',
};
/** 乐观更新：先改行内显示，失败再回滚到原值，避免原生 select 异步回填错位 */
async function setGate(e: EventDto, level: 'NONE' | 'VIP' | 'SVIP'): Promise<void> {
  const prev = e.registerMinLevel;
  if (prev === level) return;
  e.registerMinLevel = level;
  gateSavingId.value = e.id;
  try {
    await api.admin.events.update(e.id, { registerMinLevel: level });
    ui.notify(`「${e.title}」报名门槛已改为 ${GATE_LABEL[level]}`, 'success');
  } catch {
    e.registerMinLevel = prev;
  } finally {
    gateSavingId.value = null;
  }
}

/** 从场次行进入报名管理：只加载该场次的报名 */
function goRegistrations(e: EventDto): void {
  void router.push({ path: '/registrations', query: { eventId: e.id, title: e.title } });
}

/* ---------------- 时段名额 / 名单弹窗 ---------------- */
const expandedId = ref<string | null>(null);
const seatsOpen = ref(false);
const regsLoadingId = ref<string | null>(null);
const regsByEvent = ref<Record<string, RegistrationDto[]>>({});
const ACTIVE_REG_STATUSES = ['WAITLISTED', 'OFFERED', 'CONFIRMED', 'CHECKED_IN'];

/** 点F：名额 / 名单改为弹窗展示，不再在列表下方内嵌展开挤占版面 */
async function openSeats(e: EventDto): Promise<void> {
  expandedId.value = e.id;
  seatsOpen.value = true;
  if (regsByEvent.value[e.id]) return;
  regsLoadingId.value = e.id;
  try {
    const res = await loadAllPages((page, pageSize) =>
      api.admin.registrations.list({ page, pageSize, eventId: e.id }),
    );
    regsByEvent.value = { ...regsByEvent.value, [e.id]: res.list };
  } catch {
    // 统一错误提示
  } finally {
    regsLoadingId.value = null;
  }
}

/** 该时段的有效报名（不含已取消/已退款），用于名单 chips */
function regsOf(e: EventDto, s: EventDto['sessions'][number]): RegistrationDto[] {
  return (regsByEvent.value[e.id] ?? []).filter(
    (r) => r.sessionId === s.id && ACTIVE_REG_STATUSES.includes(r.status),
  );
}

function sessionPct(s: EventDto['sessions'][number]): number {
  return s.capacity > 0 ? Math.min(100, Math.round((s.capacityUsed / s.capacity) * 100)) : 0;
}

const expandedEvent = computed(() => list.value.find((e) => e.id === expandedId.value) ?? null);
const seatsTitle = computed(() => (expandedEvent.value ? `「${expandedEvent.value.title}」时段名额与名单` : '时段名额与名单'));

function goSessionRegistrations(e: EventDto, s: EventDto['sessions'][number]): void {
  void router.push({ path: '/registrations', query: { eventId: e.id, sessionId: s.id, title: e.title } });
}

function coverOf(e: EventDto): string {
  return e.coverUrl ?? e.posterUrls?.[0] ?? '';
}

/** 封面地址失效时隐藏图片，露出底下的「无图」占位，避免破图图标 */
function hideBroken(img: Event): void {
  (img.target as HTMLImageElement).style.display = 'none';
}

/** 导出该场次海报：底图 + 信息叠加，直接下载 PNG（默认 1080×1620，可选其它尺寸/横版） */
async function exportPoster(
  e: EventDto,
  style: PosterStyle = 'classic',
  size: PosterSizeKey = 'PORTRAIT',
): Promise<void> {
  if (exportingId.value) return;
  exportingId.value = e.id;
  try {
    await exportEventPoster(e, qrUrl.value, brandTitle.value, {
      style,
      siteQrUrl: siteQrUrl.value,
      // 后台设计器保存过版式就优先用它，否则按所选预设渲染
      layout: savedLayout.value,
      size,
    });
    const sizeText = POSTER_SIZES.find((s) => s.key === size)?.orientation === 'landscape' ? '横版' : size === 'PORTRAIT' ? '' : size;
    ui.notify(
      `海报已导出（${savedLayout.value ? '自定义版式' : POSTER_STYLE_META[style].label}${sizeText ? ` · ${sizeText}` : ''}）`,
      'success',
    );
  } catch (err) {
    ui.notify(err instanceof Error ? err.message : '导出失败，请重试', 'error');
  } finally {
    exportingId.value = null;
  }
}

/* ---------------- 海报版式选择 ---------------- */
const posterDialogOpen = ref(false);
const posterTarget = ref<EventDto | null>(null);
const posterStyle = ref<PosterStyle>('classic');
/** 导出尺寸：默认竖版 2:3，与历史行为一致 */
const posterSize = ref<PosterSizeKey>('PORTRAIT');

/** 双模特场次默认选「双人」版式，单模特默认「经典」 */
function openPosterDialog(e: EventDto): void {
  posterTarget.value = e;
  posterStyle.value = (e.models?.length ?? 0) > 1 ? 'duo' : 'classic';
  posterSize.value = 'PORTRAIT';
  posterDialogOpen.value = true;
}

async function confirmExportPoster(): Promise<void> {
  const target = posterTarget.value;
  if (!target) return;
  posterDialogOpen.value = false;
  await exportPoster(target, posterStyle.value, posterSize.value);
}

/* ---------------- 海报设计器（低代码拖拽） ---------------- */
const designerOpen = ref(false);
/** 设计器预览用的场次：优先当前点开的那个，否则用列表第一条 */
const designerEvent = ref<EventDto | null>(null);

function openDesigner(): void {
  designerEvent.value = posterTarget.value ?? list.value[0] ?? null;
  posterDialogOpen.value = false;
  if (!designerEvent.value) {
    ui.notify('还没有场次可用于预览，请先创建场次', 'error');
    return;
  }
  designerOpen.value = true;
}

/** 设计器保存后把新版式同步到本地，导出时立刻生效 */
function onLayoutSaved(next: PosterLayoutDto | null): void {
  savedLayout.value = next;
}

function openQrDialog(): void {
  qrDraft.value = qrUrl.value ? [qrUrl.value] : [];
  siteQrDraft.value = siteQrUrl.value ? [siteQrUrl.value] : [];
  brandTitleDraft.value = brandTitle.value ?? '';
  qrDialogOpen.value = true;
}

async function saveQr(): Promise<void> {
  qrSaving.value = true;
  try {
    const res = await api.admin.posterSettings.update({
      qrUrl: qrDraft.value[0] ?? null,
      siteQrUrl: siteQrDraft.value[0] ?? null,
      brandTitle: brandTitleDraft.value.trim() || null,
    });
    qrUrl.value = res.qrUrl;
    siteQrUrl.value = res.siteQrUrl;
    brandTitle.value = res.brandTitle;
    qrDialogOpen.value = false;
    ui.notify(res.qrUrl || res.siteQrUrl || res.brandTitle ? '海报配置已保存' : '已清除海报配置', 'success');
  } catch {
    // 统一错误提示
  } finally {
    qrSaving.value = false;
  }
}

import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import Icon from '../components/ui/Icon.vue';
import RowActions from './events/RowActions.vue';

/* ---------------- 版面（列表 / 联系表）与筛选辅助 ---------------- */
type ViewMode = 'list' | 'grid';
const VIEW_KEY = 'photo-admin:events-view';
const viewMode = ref<ViewMode>(localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list');

/** 记住上次用的版面：排海报的运营常用联系表，管排期的常用列表 */
function setView(v: ViewMode): void {
  viewMode.value = v;
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // 隐私模式下 localStorage 可能抛异常，不影响功能
  }
}

const filtersActive = computed(
  () => !!keyword.value.trim() || !!filterStatus.value || !!filterVisibility.value,
);

function resetFilters(): void {
  keyword.value = '';
  filterStatus.value = '';
  filterVisibility.value = '';
  void search();
}

/**
 * 本页报名人数：只做当前页汇总，用来提示「这一页大概多满」。
 * 刻意不跨页统计 —— 列表接口不返回全量，用局部数字冒充大盘会误导运营。
 */
const pageTaken = computed(() => list.value.reduce((n, e) => n + (e.capacityUsed || 0), 0));

/** 代拍是不占时段、不限人数的独立项，所有「N 场 / 首场时间」的统计都要把它排除 */
function regularSessions(e: EventDto): EventDto['sessions'] {
  return e.sessions.filter((s) => s.kind !== 'PROXY');
}

function firstStart(e: EventDto): string | null {
  return regularSessions(e)[0]?.startAt ?? null;
}

function seatPct(e: EventDto): number {
  return e.capacity > 0 ? Math.min(100, Math.round((e.capacityUsed / e.capacity) * 100)) : 0;
}

/** 满员用品牌色，未满用中性灰：颜色只标「需要处理」的那一格 */
function seatTone(e: EventDto): string {
  return e.capacity > 0 && e.capacityUsed >= e.capacity ? 'bg-brand' : 'bg-slate-400';
}

function gateCls(level: 'NONE' | 'VIP' | 'SVIP'): string {
  if (level === 'SVIP') return 'border-[var(--warn-soft)] bg-gold-soft text-gold';
  if (level === 'VIP') return 'border-[var(--danger-soft)] bg-brand-50 text-brand-soft';
  return 'border-line bg-slate-50 text-slate-600';
}

/**
 * 行内动作的汇总出口：RowActions 只负责「发出哪个动作」，
 * 真正的导航/弹窗仍在本页，写操作沿用原来的接口与二次确认。
 */
function onRowAction(action: string, e: EventDto): void {
  if (action === 'seats') openSeats(e);
  else if (action === 'edit') openEdit(e);
  else if (action === 'regs') goRegistrations(e);
  else if (action === 'poster') openPosterDialog(e);
  else if (action === 'publish') void publishEvent(e);
  else if (action === 'restore') void restoreEvent(e);
  else if (action === 'cancel') void cancelEvent(e);
}
</script>

<template>
  <section class="space-y-3.5">
    <PageHeader
      eyebrow="摄影会 · 场次"
      title="场次管理"
      description="一场活动可包含多个时段，容量与积分以时段为准；新建先存为草稿，点「发布」后前台才可见。"
    >
      <el-button @click="openQrDialog">
        <Icon name="image" :size="15" class="mr-1.5" />海报二维码
      </el-button>
      <el-button type="primary" @click="openCreate">
        <Icon name="plus" :size="15" class="mr-1.5" />新建场次
      </el-button>
    </PageHeader>

    <div class="overflow-hidden rounded-xl border border-line bg-[var(--surface)] shadow-card">
      <!-- 工具条：搜索 / 状态 / 可见性 / 版面切换 / 计数，全部压在一条 44px 的横条里 -->
      <div class="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
        <div class="w-full sm:w-[228px]">
          <el-input v-model="keyword" placeholder="搜索标题或场地" clearable @keyup.enter="search">
            <template #prefix>
              <Icon name="search" :size="14" class="text-slate-400" />
            </template>
          </el-input>
        </div>
        <el-select
          v-model="filterStatus"
          placeholder="全部状态"
          clearable
          class="!w-[132px]"
          @change="search"
        >
          <el-option v-for="(m, key) in EVENT_STATUS" :key="key" :label="m.label" :value="key" />
        </el-select>
        <el-select
          v-model="filterVisibility"
          placeholder="全部可见性"
          clearable
          class="!w-[132px]"
          @change="search"
        >
          <el-option label="公开" value="PUBLIC" />
          <el-option label="VIP" value="VIP" />
          <el-option label="SVIP" value="SVIP" />
        </el-select>
        <button
          v-if="filtersActive"
          type="button"
          class="row-act h-7 px-2 text-slate-500"
          @click="resetFilters"
        >
          <Icon name="refresh" :size="13" class="mr-1" />重置筛选
        </button>

        <div class="ml-auto flex items-center gap-3">
          <span class="hidden text-[11.5px] text-slate-500 sm:inline">
            共 <b class="tnum font-medium text-ink">{{ total }}</b> 场
            <template v-if="list.length">
              <span class="mx-1 text-slate-300">·</span>本页报名
              <b class="tnum font-medium text-ink">{{ pageTaken }}</b> 人
            </template>
          </span>
          <div class="seg" role="group" aria-label="版面切换">
            <button
              type="button"
              class="seg-btn"
              :class="viewMode === 'list' ? 'is-on' : ''"
              aria-label="列表视图"
              title="列表视图"
              @click="setView('list')"
            >
              <Icon name="rows" :size="14" />
            </button>
            <button
              type="button"
              class="seg-btn"
              :class="viewMode === 'grid' ? 'is-on' : ''"
              aria-label="联系表视图"
              title="联系表视图"
              @click="setView('grid')"
            >
              <Icon name="grid" :size="14" />
            </button>
          </div>
        </div>
      </div>

      <!-- 列表视图（桌面）-->
      <div v-if="viewMode === 'list'" class="hidden overflow-x-auto md:block">
        <table class="w-full min-w-[880px] border-collapse text-left">
          <thead>
            <tr class="border-b border-line bg-[var(--surface-2)] text-[11.5px] text-slate-500">
              <th class="px-4 py-2 font-medium">场次</th>
              <th class="w-[104px] px-3 py-2 font-medium">时间</th>
              <th class="w-[118px] px-3 py-2 font-medium">容量</th>
              <th
                class="w-[104px] px-3 py-2 font-medium"
                title="此刻允许报名的成员等级，可在列表直接改；与「可见性」独立"
              >
                报名门槛
              </th>
              <th class="w-[80px] px-3 py-2 text-right font-medium">标准积分</th>
              <th class="w-[84px] px-3 py-2 font-medium">状态</th>
              <th class="w-[168px] px-4 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="e in filtered"
              :key="e.id"
              class="group border-b border-line/70 transition-colors last:border-0 hover:bg-[var(--surface-2)]"
            >
              <td class="px-4 py-2.5">
                <div class="flex items-center gap-3">
                  <div
                    class="relative h-11 w-11 shrink-0 overflow-hidden rounded-[10px] bg-slate-100 ring-1 ring-line"
                  >
                    <span
                      class="absolute inset-0 grid place-items-center text-[10px] text-slate-400"
                    >
                      无图
                    </span>
                    <img
                      v-if="coverOf(e)"
                      :src="coverOf(e)"
                      alt=""
                      class="relative h-full w-full object-cover"
                      @error="hideBroken"
                    />
                  </div>
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <p class="clamp-1 text-[13px] font-medium text-ink" :title="e.title">
                        {{ e.title }}
                      </p>
                      <span
                        v-if="e.visibility !== 'PUBLIC'"
                        class="chip"
                        :class="metaOf(VISIBILITY, e.visibility).cls"
                      >
                        {{ metaOf(VISIBILITY, e.visibility).label }}
                      </span>
                    </div>
                    <p class="clamp-1 mt-0.5 text-[11.5px] text-slate-500">
                      {{ e.venue }}<span v-if="e.scene"> · {{ e.scene }}</span>
                    </p>
                  </div>
                </div>
              </td>

              <td class="whitespace-nowrap px-3 py-2.5">
                <p class="tnum text-[12.5px] text-slate-700">{{ regularSessions(e).length }} 场</p>
                <p class="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                  <span class="tnum">{{ shortTime(firstStart(e)) }}</span>
                  <span
                    v-if="e.allowProxyShoot"
                    class="rounded bg-slate-100 px-1 py-px text-[10px] text-slate-600"
                  >
                    含代拍
                  </span>
                </p>
              </td>

              <td class="whitespace-nowrap px-3 py-2.5">
                <div class="flex items-center gap-2">
                  <span class="tnum text-[12.5px]">
                    <b class="font-medium text-ink">{{ e.capacityUsed }}</b>
                    <span class="text-slate-400">/{{ e.capacity }}</span>
                  </span>
                  <span class="h-1 w-12 overflow-hidden rounded-full bg-slate-200">
                    <span
                      class="block h-full rounded-full"
                      :class="seatTone(e)"
                      :style="{ width: `${seatPct(e)}%` }"
                    ></span>
                  </span>
                </div>
              </td>

              <td class="whitespace-nowrap px-3 py-2.5">
                <select
                  :value="e.registerMinLevel"
                  :disabled="gateSavingId === e.id"
                  aria-label="报名门槛"
                  class="h-6 w-[92px] cursor-pointer rounded-full border px-1.5 text-[11px] font-medium outline-none transition focus:ring-2 focus:ring-brand/25 disabled:opacity-50"
                  :class="gateCls(e.registerMinLevel)"
                  @change="setGate(e, ($event.target as HTMLSelectElement).value as 'NONE' | 'VIP' | 'SVIP')"
                >
                  <option value="NONE">所有人</option>
                  <option value="VIP">VIP 及以上</option>
                  <option value="SVIP">仅 SVIP</option>
                </select>
              </td>

              <td class="whitespace-nowrap px-3 py-2.5 text-right">
                <span class="tnum text-[12.5px] font-medium text-ink">{{ points(e.feeCent) }}</span>
              </td>

              <td class="whitespace-nowrap px-3 py-2.5">
                <!-- 用 displayStatus 而非 status：status 是手工字段，办完的场次会一直停在「报名中」 -->
                <span class="chip" :class="metaOf(EVENT_STATUS, e.displayStatus).cls">
                  {{ metaOf(EVENT_STATUS, e.displayStatus).label }}
                </span>
              </td>

              <td class="px-4 py-2.5">
                <RowActions
                  :status="e.status"
                  :active="seatsOpen && expandedId === e.id"
                  @action="(a) => onRowAction(a, e)"
                />
              </td>
            </tr>

            <tr v-if="loading">
              <td colspan="7" class="px-4 py-12 text-center text-[12px] text-slate-400">加载中…</td>
            </tr>
            <tr v-else-if="!filtered.length">
              <td colspan="7" class="p-0">
                <EmptyState
                  icon="calendar"
                  :title="filtersActive ? '没有符合条件的场次' : '还没有场次'"
                  :description="
                    filtersActive
                      ? '换个关键词或清掉筛选条件再看看。'
                      : '新建场次后，这里会按封面对齐成一张场次表。'
                  "
                >
                  <el-button v-if="filtersActive" @click="resetFilters">清空筛选</el-button>
                  <el-button v-else type="primary" @click="openCreate">新建场次</el-button>
                </EmptyState>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 列表视图（移动端：横向表格在手机上不可读，改成一列紧凑行）-->
      <div v-if="viewMode === 'list'" class="divide-y divide-line md:hidden">
        <div v-for="e in filtered" :key="e.id" class="px-3 py-3">
          <div class="flex gap-3">
            <div
              class="relative h-14 w-14 shrink-0 overflow-hidden rounded-[10px] bg-slate-100 ring-1 ring-line"
            >
              <span class="absolute inset-0 grid place-items-center text-[10px] text-slate-400">无图</span>
              <img
                v-if="coverOf(e)"
                :src="coverOf(e)"
                alt=""
                class="relative h-full w-full object-cover"
                @error="hideBroken"
              />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <p class="clamp-1 text-[13px] font-medium text-ink">{{ e.title }}</p>
                <span class="chip shrink-0" :class="metaOf(EVENT_STATUS, e.displayStatus).cls">
                  {{ metaOf(EVENT_STATUS, e.displayStatus).label }}
                </span>
              </div>
              <p class="mt-0.5 text-[11.5px] text-slate-500">
                <span class="tnum">{{ shortTime(firstStart(e)) }}</span> ·
                {{ regularSessions(e).length }} 场 ·
                <span class="tnum">{{ e.capacityUsed }}/{{ e.capacity }}</span> 人
              </p>
              <div class="mt-1.5 flex items-center justify-between gap-2">
                <span class="tnum text-[12px] font-medium text-ink">{{ points(e.feeCent) }}</span>
                <select
                  :value="e.registerMinLevel"
                  :disabled="gateSavingId === e.id"
                  aria-label="报名门槛"
                  class="h-6 w-[92px] cursor-pointer rounded-full border px-1.5 text-[11px] font-medium outline-none disabled:opacity-50"
                  :class="gateCls(e.registerMinLevel)"
                  @change="setGate(e, ($event.target as HTMLSelectElement).value as 'NONE' | 'VIP' | 'SVIP')"
                >
                  <option value="NONE">所有人</option>
                  <option value="VIP">VIP 及以上</option>
                  <option value="SVIP">仅 SVIP</option>
                </select>
              </div>
            </div>
          </div>
          <div class="mt-2">
            <RowActions :status="e.status" compact @action="(a) => onRowAction(a, e)" />
          </div>
        </div>
        <EmptyState
          v-if="!loading && !filtered.length"
          icon="calendar"
          title="还没有场次"
          description="新建场次后，这里会列出每一场的封面、时段与报名情况。"
        >
          <el-button type="primary" @click="openCreate">新建场次</el-button>
        </EmptyState>
      </div>

      <!-- 联系表视图：按封面排成相册，适合挑图/排海报的场合 -->
      <div v-else class="p-3">
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          <article
            v-for="e in filtered"
            :key="e.id"
            class="group overflow-hidden rounded-xl border border-line bg-[var(--surface)] transition-shadow hover:shadow-card"
          >
            <div class="relative aspect-[4/3] overflow-hidden bg-[var(--surface-3)]">
              <span class="absolute inset-0 grid place-content-center place-items-center gap-1 text-[11px] text-slate-400">
                <Icon name="image" :size="18" class="text-slate-300" />
                <span>无封面</span>
              </span>
              <img
                v-if="coverOf(e)"
                :src="coverOf(e)"
                alt=""
                class="relative h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                @error="hideBroken"
              />
              <span class="absolute left-2.5 top-2.5">
                <span class="chip" :class="metaOf(EVENT_STATUS, e.displayStatus).cls">
                  {{ metaOf(EVENT_STATUS, e.displayStatus).label }}
                </span>
              </span>
              <span
                v-if="e.visibility !== 'PUBLIC'"
                class="absolute right-2.5 top-2.5 rounded-full bg-black/45 px-2 py-0.5 text-[10.5px] font-medium text-white backdrop-blur"
              >
                {{ metaOf(VISIBILITY, e.visibility).label }}
              </span>
              <span
                class="absolute bottom-2.5 right-2.5 rounded-full bg-ink/80 px-2 py-0.5 text-[10.5px] font-medium text-white backdrop-blur tnum"
              >
                {{ e.capacityUsed }}/{{ e.capacity }} 人
              </span>
              <span class="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/30 to-transparent"></span>
            </div>
            <div class="p-3">
              <p class="clamp-1 text-[13px] font-medium text-ink" :title="e.title">{{ e.title }}</p>
              <p class="mt-1 flex items-center gap-1.5 text-[11.5px] text-slate-500">
                <span class="tnum">{{ shortTime(firstStart(e)) }}</span>
                <span class="text-slate-300">·</span>
                <span class="truncate">{{ e.venue }}</span>
              </p>
              <div class="mt-2 flex items-center justify-between">
                <span class="tnum text-[12px] font-medium text-ink">{{ points(e.feeCent) }}</span>
                <RowActions
                  :status="e.status"
                  compact
                  @action="(a) => onRowAction(a, e)"
                />
              </div>
            </div>
          </article>
        </div>
        <EmptyState
          v-if="!loading && !filtered.length"
          icon="camera"
          :title="filtersActive ? '没有符合条件的场次' : '还没有场次'"
          :description="
            filtersActive ? '换个关键词或清掉筛选条件再看看。' : '新建场次后，封面会在这里排成一张联系表。'
          "
        >
          <el-button v-if="filtersActive" @click="resetFilters">清空筛选</el-button>
          <el-button v-else type="primary" @click="openCreate">新建场次</el-button>
        </EmptyState>
      </div>

      <div class="border-t border-line px-4 py-2.5">
        <AppPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          :hide-on-single-page="true"
          :summary="`共 ${total} 场`"
          @change="(p) => goPageTo(p)"
          @size-change="(s) => changePageSize(s)"
        />
      </div>
    </div>

    <!-- 海报版式选择：一次导出选定样式；双模特场次默认「双人」 -->
    <el-dialog v-model="posterDialogOpen" title="导出海报" width="min(560px, 94vw)" top="8vh">
      <p class="mb-3 text-[11.5px] leading-5 text-slate-500">
        选择尺寸与版式后立即下载 PNG，可重复导出多套对比。横版会用另一套横向排版，不是把竖版压扁。
      </p>

      <!-- 尺寸：竖版三档共用同一份版式，只改画布比例；横版换横向版式 -->
      <div class="mb-4">
        <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">尺寸 / 横竖版</p>
        <div class="grid grid-cols-2 gap-2">
          <button
            v-for="sz in POSTER_SIZES"
            :key="sz.key"
            type="button"
            class="rounded-lg border px-2.5 py-2 text-left transition"
            :class="
              posterSize === sz.key
                ? 'border-brand bg-brand-50 ring-2 ring-brand/15'
                : 'border-line hover:border-slate-300'
            "
            @click="posterSize = sz.key"
          >
            <span class="block text-[12px] font-medium text-ink">{{ sz.label }}</span>
            <span class="mt-0.5 block text-[11px] leading-4 text-slate-500">{{ sz.hint }}</span>
          </button>
        </div>
      </div>

      <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">版式</p>
      <el-alert
        v-if="savedLayout"
        type="success"
        :closable="false"
        show-icon
        class="!mb-3"
        title="已保存自定义版式"
      >
        <template #default>
          <span class="text-[11.5px]">
            导出将使用你在设计器里排好的版式，下面的预设仅在取消自定义后生效。
          </span>
        </template>
      </el-alert>
      <div class="space-y-2">
        <button
          v-for="st in POSTER_STYLES"
          :key="st"
          type="button"
          class="w-full rounded-xl border px-3 py-2.5 text-left transition"
          :class="
            posterStyle === st
              ? 'border-brand bg-brand-50 ring-2 ring-brand/15'
              : 'border-line hover:border-slate-300'
          "
          @click="posterStyle = st"
        >
          <span class="flex items-center justify-between">
            <span class="text-[13px] font-medium text-ink">{{ POSTER_STYLE_META[st].label }}</span>
            <span
              v-if="st === 'duo' && (posterTarget?.models?.length ?? 0) > 1"
              class="rounded-full bg-gold-soft px-2 py-0.5 text-[10.5px] text-gold"
            >
              推荐
            </span>
          </span>
          <span class="mt-0.5 block text-[11.5px] text-slate-500">{{ POSTER_STYLE_META[st].hint }}</span>
        </button>
      </div>

      <!-- 低代码设计器入口：需要一张场次图来预览效果，故从具体场次进入 -->
      <div class="mt-4 rounded-xl border border-dashed border-slate-300 p-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="text-[13px] font-medium text-ink">自己排版</p>
            <p class="mt-0.5 text-[11.5px] leading-5 text-slate-500">
              打开设计器拖拽区块、改文案与图片，保存后所有场次都按这个版式导出。
            </p>
          </div>
          <el-button size="small" type="primary" plain @click="openDesigner">打开设计器</el-button>
        </div>
      </div>

      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="posterDialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="!!exportingId" @click="confirmExportPoster">导出</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- 时段名额 / 名单弹窗（点F）：哪个时段已满、还差几人、报了谁，一眼可见，且不挤占列表版面 -->
    <el-dialog
      v-model="seatsOpen"
      :title="seatsTitle"
      width="min(820px, 94vw)"
      top="6vh"
      @closed="expandedId = null"
    >
      <div class="max-h-[70vh] overflow-y-auto pr-1">
        <template v-if="expandedEvent">
          <div v-if="regsLoadingId === expandedEvent.id" class="py-6 text-center text-[12px] text-slate-500">
            加载报名中…
          </div>
          <div v-else class="grid gap-3 lg:grid-cols-2">
            <div v-for="s in expandedEvent.sessions" :key="s.id" class="rounded-xl border border-line p-3">
              <div class="flex items-center justify-between gap-2">
                <p class="text-[13px] font-medium text-ink">
                  {{ s.label }}
                  <!-- 代拍不限人数，也没有时间点，不显示余量与进度条 -->
                  <span
                    v-if="s.kind !== 'PROXY'"
                    class="ml-1 text-[11.5px] font-normal text-slate-500 tnum"
                  >
                    {{ shortTime(s.startAt) }}
                  </span>
                </p>
                <span v-if="s.kind === 'PROXY'" class="chip chip-ok">不限人数</span>
                <span
                  v-else
                  class="chip"
                  :class="s.capacityUsed >= s.capacity ? 'chip-danger' : 'chip-ok'"
                >
                  {{ s.capacityUsed >= s.capacity ? '已满' : `余 ${s.capacity - s.capacityUsed}` }}
                </span>
              </div>
              <template v-if="s.kind !== 'PROXY'">
                <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200/70">
                  <div
                    class="h-full rounded-full"
                    :class="s.capacityUsed >= s.capacity ? 'bg-[var(--accent-solid)]' : 'bg-[var(--solid)]'"
                    :style="{ width: `${sessionPct(s)}%` }"
                  ></div>
                </div>
                <p class="mt-1 text-[11.5px] text-slate-500 tnum">
                  {{ s.capacityUsed }}/{{ s.capacity }} 人
                </p>
              </template>
              <p v-else class="mt-1 text-[11.5px] text-slate-500">已约 {{ s.capacityUsed }} 单</p>
              <div class="mt-2 flex flex-wrap gap-1.5">
                <span
                  v-for="r in regsOf(expandedEvent, s)"
                  :key="r.id"
                  class="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
                  :title="`${metaOf(REGISTRATION_STATUS, r.status).label} · ${shortTime(r.createdAt)}`"
                >
                  {{ personLabel(r.userNickname, r.userWechatId, r.userId, { withWechat: false }) }}
                </span>
                <span v-if="!regsOf(expandedEvent, s).length" class="text-[11.5px] text-slate-400">
                  暂无报名
                </span>
              </div>
              <div class="mt-2 text-right">
                <el-button size="small" @click="goSessionRegistrations(expandedEvent, s)">查看名单</el-button>
              </div>
            </div>
          </div>
        </template>
      </div>
      <template #footer>
        <div class="flex justify-end">
          <el-button @click="seatsOpen = false">关闭</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- 新增 / 编辑弹窗 -->
    <el-dialog v-model="dialogOpen" :title="dialogTitle" width="min(820px, 94vw)" top="5vh" destroy-on-close>
      <div class="-mt-1 max-h-[70vh] space-y-3 overflow-y-auto pr-1">
        <p
          v-if="formError"
          class="rounded-lg border border-[var(--danger-soft)] bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          {{ formError }}
        </p>

        <!-- 基本信息 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">01</span>
            <h4 class="fsec-t">基本信息</h4>
            <p class="fsec-d">标题与场地会出现在前台列表与海报上</p>
          </div>
          <div class="fsec-b">
            <el-form label-width="84px" label-position="left">
              <el-form-item label="从场景库">
                <div class="w-full">
                  <el-select
                    v-model="form.sceneId"
                    placeholder="暂不选择 / 手动填写"
                    clearable
                    filterable
                    class="!w-full"
                    @change="onSceneChange"
                  >
                    <el-option-group v-for="g in sceneGroups" :key="g.venue" :label="g.venue">
                      <el-option v-for="s in g.scenes" :key="s.id" :label="s.name" :value="s.id" />
                    </el-option-group>
                  </el-select>
                  <span class="mt-1 block text-[11px] leading-4 text-slate-500">
                    按场地分组，选择后自动填入场地名、场景名与场地照片，仍可手动修改；场景库在「场景管理」里维护。
                  </span>
                  <span v-if="selectedScene?.address" class="mt-1 block text-[11px] text-slate-500">
                    场地地址：{{ selectedScene.address }}
                  </span>
                </div>
              </el-form-item>

              <div class="grid gap-x-4 sm:grid-cols-2">
                <el-form-item label="场次标题" required>
                  <el-input v-model="form.title" placeholder="例：猫爪社摄影会·犬了个牙" clearable />
                </el-form-item>
                <el-form-item label="副标题">
                  <el-input v-model="form.subtitle" placeholder="例：仪玄OL" clearable />
                </el-form-item>
                <el-form-item label="场地" required>
                  <el-input v-model="form.venue" placeholder="例：咕咕摄影棚" clearable />
                </el-form-item>
                <el-form-item label="场景">
                  <el-input v-model="form.scene" placeholder="例：办公室景" clearable />
                </el-form-item>
              </div>

              <el-form-item label="模特">
                <div class="w-full">
                  <!-- 多模特：第一位即主模特，海报主图与模特照片库仍以它为准 -->
                  <el-select
                    v-model="form.modelIds"
                    multiple
                    collapse-tags
                    collapse-tags-tooltip
                    placeholder="暂不指定（可多选，第一位为主模特）"
                    clearable
                    filterable
                    class="!w-full"
                    @change="onModelsChange"
                  >
                    <el-option v-for="m in modelOptions" :key="m.id" :label="m.stageName" :value="m.id" />
                  </el-select>
                  <span class="mt-1 block text-[11px] leading-4 text-slate-500">
                    双模特场次请选 2 位；第一位是主模特，下方「模特照片」默认取自 TA 的照片库。
                  </span>
                </div>
              </el-form-item>
              <el-form-item label="人数比">
                <el-input v-model="form.ratioLabel" placeholder="例：4V1" clearable class="!w-40" />
              </el-form-item>
            </el-form>
          </div>
        </section>

        <!-- 报名时间 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">02</span>
            <h4 class="fsec-t">报名时间</h4>
            <p class="fsec-d">窗口外前台不显示报名入口</p>
          </div>
          <div class="fsec-b">
            <el-form label-width="84px" label-position="left">
              <div class="grid gap-x-4 sm:grid-cols-2">
                <el-form-item label="报名开始" required>
                  <el-date-picker
                    v-model="form.openAt"
                    type="datetime"
                    placeholder="选择报名开始"
                    format="YYYY-MM-DD HH:mm"
                    value-format="YYYY-MM-DDTHH:mm:ss"
                    class="!w-full"
                  />
                </el-form-item>
                <el-form-item label="报名截止" required>
                  <el-date-picker
                    v-model="form.closeAt"
                    type="datetime"
                    placeholder="选择报名截止"
                    format="YYYY-MM-DD HH:mm"
                    value-format="YYYY-MM-DDTHH:mm:ss"
                    class="!w-full"
                  />
                </el-form-item>
              </div>
            </el-form>
          </div>
        </section>

        <!-- 可见性与价格 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">03</span>
            <h4 class="fsec-t">可见性与价格</h4>
            <p class="fsec-d">「能看到」与「此刻能报名」是两件事</p>
          </div>
          <div class="fsec-b">
            <el-form label-width="84px" label-position="left">
              <el-form-item label="可见性">
                <el-select v-model="form.visibility" class="!w-44">
                  <el-option label="公开" value="PUBLIC" />
                  <el-option label="仅 VIP" value="VIP" />
                  <el-option label="仅 SVIP" value="SVIP" />
                </el-select>
              </el-form-item>

              <div class="mb-3.5 grid gap-3 sm:grid-cols-3">
                <label class="block">
                  <span class="mb-1 block text-[11.5px] text-slate-500">标准积分</span>
                  <el-input-number
                    v-model="form.publicYuan"
                    :min="0"
                    :step="1"
                    controls-position="right"
                    class="!w-full"
                  />
                </label>
                <label class="block">
                  <span class="mb-1 block text-[11.5px] text-slate-500">VIP 积分</span>
                  <el-input-number
                    v-model="form.vipYuan"
                    :min="0"
                    :step="1"
                    controls-position="right"
                    class="!w-full"
                  />
                </label>
                <label class="block">
                  <span class="mb-1 block text-[11.5px] text-slate-500">SVIP 积分</span>
                  <el-input-number
                    v-model="form.svipYuan"
                    :min="0"
                    :step="1"
                    controls-position="right"
                    class="!w-full"
                  />
                </label>
              </div>

              <el-form-item label="可报名等级">
                <div>
                  <el-select v-model="form.registerMinLevel" class="!w-64">
                    <el-option label="所有人（含非会员）" value="NONE" />
                    <el-option label="VIP 及以上" value="VIP" />
                    <el-option label="仅 SVIP" value="SVIP" />
                  </el-select>
                  <span class="mt-1 block text-[11px] leading-4 text-slate-500">
                    人工分阶段放开：先「仅 SVIP」，SVIP 报满后改「VIP 及以上」，最后改「所有人」。与「可见性」独立——能看到不代表此刻能报名。
                  </span>
                </div>
              </el-form-item>
              <el-form-item label="优惠券">
                <div>
                  <el-checkbox v-model="form.allowCoupon">允许报名时使用优惠券</el-checkbox>
                  <span class="mt-0.5 block text-[11px] text-slate-500">
                    关闭后本场新报名不能带券；已产生的报名与退款不受影响。
                  </span>
                </div>
              </el-form-item>
              <el-form-item label="代拍">
                <div>
                  <el-checkbox v-model="form.allowProxyShoot">本场支持代拍</el-checkbox>
                  <span class="mt-0.5 block text-[11px] leading-4 text-slate-500">
                    勾选后自动生成一个独立的「代拍」报名项（不占用任何时段，会员无需到场），价格与正常报名一致。
                    取消勾选会删除该项目；若已有代拍报名则不允许取消。
                  </span>
                </div>
              </el-form-item>
            </el-form>
            <el-alert
              v-if="hasRegistrations"
              type="warning"
              :closable="false"
              show-icon
              :title="`该场次已有 ${editing?.capacityUsed} 人报名：可以改时间、加场、改价；有报名的时段不能删除，容量也不能小于已报名人数。`"
            />
          </div>
        </section>

        <!-- 候补已下线（2026-11-13）：满员即不可报名，故此处只有退款规则，没有候补开关 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">04</span>
            <h4 class="fsec-t">退款规则</h4>
            <p class="fsec-d">取消报名时按开始时间倒推计算回充积分</p>
          </div>
          <div class="fsec-b">
            <el-form label-width="112px" label-position="left">
              <div class="grid gap-x-4 sm:grid-cols-2">
                <el-form-item label="免费取消提前量">
                  <div class="flex items-center gap-1.5">
                    <el-input-number
                      v-model="form.refundFreeHours"
                      :min="0"
                      :max="720"
                      :step="1"
                      controls-position="right"
                      class="!w-28"
                    />
                    <span class="text-[11.5px] text-slate-500">小时</span>
                  </div>
                </el-form-item>
                <el-form-item label="退款手续费率">
                  <div class="flex items-center gap-1.5">
                    <el-input-number
                      v-model="form.refundFeeRatio"
                      :min="0"
                      :max="1"
                      :step="0.01"
                      :precision="2"
                      controls-position="right"
                      class="!w-28"
                    />
                    <span class="text-[11.5px] text-slate-500">0.1 = 扣 10%</span>
                  </div>
                </el-form-item>
              </div>
              <p class="text-[11px] leading-4 text-slate-400">
                开始前 N 小时内取消将收取手续费；费率填 0 表示全额回充。
              </p>
            </el-form>
          </div>
        </section>

        <!-- 时段 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">05</span>
            <h4 class="fsec-t">时段</h4>
            <p class="fsec-d">容量以时段为准，已有时段的总容量与已报名人数受服务端保护</p>
            <el-button size="small" class="ml-auto" @click="addSession">
              <Icon name="plus" :size="14" class="mr-1" />添加时段
            </el-button>
          </div>
          <div class="fsec-b space-y-2">
            <div
              v-for="(s, i) in sessions"
              :key="i"
              class="grid grid-cols-2 items-end gap-2 rounded-lg border border-line bg-[var(--surface-2)] p-2.5 sm:grid-cols-12"
            >
              <div class="col-span-2 sm:col-span-2">
                <span class="mb-1 block text-[11px] text-slate-500">名称</span>
                <el-input v-model="s.label" placeholder="第一场" />
              </div>
              <div class="col-span-2 sm:col-span-3">
                <span class="mb-1 block text-[11px] text-slate-500">开始</span>
                <el-date-picker
                  v-model="s.startAt"
                  type="datetime"
                  placeholder="开始"
                  format="YYYY-MM-DD HH:mm"
                  value-format="YYYY-MM-DDTHH:mm:ss"
                  size="small"
                  class="!w-full"
                />
              </div>
              <div class="col-span-2 sm:col-span-3">
                <span class="mb-1 block text-[11px] text-slate-500">结束</span>
                <el-date-picker
                  v-model="s.endAt"
                  type="datetime"
                  placeholder="结束"
                  format="YYYY-MM-DD HH:mm"
                  value-format="YYYY-MM-DDTHH:mm:ss"
                  size="small"
                  class="!w-full"
                />
              </div>
              <div class="col-span-2 sm:col-span-2">
                <span class="mb-1 block text-[11px] text-slate-500">容量</span>
                <el-input-number
                  v-model="s.capacity"
                  :min="1"
                  :step="1"
                  controls-position="right"
                  size="small"
                  class="!w-full"
                />
              </div>
              <div class="col-span-2 flex justify-end sm:col-span-2">
                <button
                  type="button"
                  class="row-act is-danger"
                  :disabled="sessions.length <= 1"
                  :class="sessions.length <= 1 ? 'cursor-not-allowed opacity-40' : ''"
                  @click="removeSession(i)"
                >
                  删除
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- 图片 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">06</span>
            <h4 class="fsec-t">图片</h4>
            <p class="fsec-d">每位模特各自一张本场照片 + 一组当日服装；场地照片整场共用</p>
          </div>
          <div class="fsec-b">
            <!-- 每位模特一张卡片：不分主副，配置方式完全一致 -->
            <div v-if="form.modelIds.length" class="space-y-3">
              <div
                v-for="(mid, idx) in form.modelIds"
                :key="mid"
                class="rounded-xl border border-line bg-[var(--surface-2)] p-3"
              >
                <div class="mb-2 flex items-center justify-between gap-2">
                  <span class="text-[12.5px] font-medium text-ink">
                    模特 {{ idx + 1 }} · {{ modelNameOf(mid) }}
                  </span>
                  <span class="text-[10.5px] text-slate-400">照片与服装各自独立</span>
                </div>

                <!-- 本场照片 -->
                <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">本场照片</p>
                <div v-if="modelPhotoPool(mid).length" class="space-y-2">
                  <div class="flex flex-wrap items-start gap-3">
                    <div
                      class="h-20 w-20 shrink-0 overflow-hidden rounded-[10px] border border-line bg-[var(--surface)]"
                    >
                      <img
                        v-if="form.modelPhotos[idx]?.[0]"
                        :src="form.modelPhotos[idx]![0]"
                        alt=""
                        class="h-full w-full object-cover"
                      />
                      <span
                        v-else
                        class="flex h-full items-center justify-center px-1 text-center text-[11px] text-slate-400"
                      >
                        未选
                      </span>
                    </div>
                    <div class="min-w-0 text-[11.5px] leading-relaxed text-slate-500">
                      <p>
                        从 <span class="font-medium text-slate-700">{{ modelNameOf(mid) }}</span>
                        的照片库里选 1 张。
                      </p>
                      <p v-if="idx === 0" class="text-slate-400">第一位模特的照片同时作为列表封面。</p>
                      <button
                        type="button"
                        class="mt-1 text-brand-soft hover:underline"
                        @click="randomModelPhotoAt(idx)"
                      >
                        随机换一张
                      </button>
                    </div>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    <button
                      v-for="url in modelPhotoPool(mid)"
                      :key="url"
                      type="button"
                      class="relative h-14 w-14 overflow-hidden rounded-[10px] border-2 transition"
                      :class="
                        form.modelPhotos[idx]?.[0] === url
                          ? 'border-brand'
                          : 'border-line hover:border-slate-400'
                      "
                      @click="pickModelPhotoAt(idx, url)"
                    >
                      <img :src="url" alt="" class="h-full w-full object-cover" />
                      <span
                        v-if="form.modelPhotos[idx]?.[0] === url"
                        class="absolute inset-x-0 bottom-0 bg-[var(--accent-solid)] py-0.5 text-center text-[10px] text-white"
                      >
                        已选
                      </span>
                    </button>
                  </div>
                </div>
                <p
                  v-else
                  class="rounded-lg border border-dashed border-slate-300 bg-[var(--surface)] px-3 py-3 text-center text-[11.5px] text-slate-500"
                >
                  该模特还没有照片，请先到「模特管理」补充。
                </p>

                <!-- 当日服装 -->
                <p class="mb-1.5 mt-3 text-[11.5px] font-medium text-slate-600">当日服装</p>
                <ImageUploader v-model="form.modelWardrobes[idx]" :max="9" cover-hint="" />
              </div>
            </div>

            <!-- 未指定模特：整场自由上传 -->
            <div v-else>
              <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">模特照片</p>
              <ImageUploader v-model="form.posters" :max="1" cover-hint="" />
              <p class="mb-1.5 mt-3 text-[11.5px] font-medium text-slate-600">当日服装</p>
              <ImageUploader v-model="form.wardrobeShared" :max="9" cover-hint="" />
              <p class="mt-1 text-[11px] text-slate-400">
                未指定模特时可自由上传；选定模特后会自动改用该模特照片库。
              </p>
            </div>

            <div class="mt-4 border-t border-line pt-3">
              <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">场地照片</p>
              <ImageUploader v-model="form.venuePhotos" :max="9" cover-hint="" />
              <p class="mt-1 text-[11px] text-slate-400">整场共用一组，不分模特。</p>
            </div>
          </div>
        </section>

        <!-- 须知 -->
        <section class="fsec">
          <div class="fsec-h">
            <span class="fsec-n">07</span>
            <h4 class="fsec-t">报名须知</h4>
            <p class="fsec-d">会显示在前台场次详情与票根页</p>
          </div>
          <div class="fsec-b">
            <el-form label-width="84px" label-position="left">
              <el-form-item label="须知内容">
                <el-input
                  v-model="form.notice"
                  type="textarea"
                  :rows="4"
                  placeholder="例：&#10;1. 请提前 10 分钟到场签到&#10;2. 开始前 48 小时可免费取消"
                />
              </el-form-item>
            </el-form>
          </div>
        </section>
      </div>

      <template #footer>
        <div class="flex items-center justify-between gap-2">
          <p class="hidden text-[11px] text-slate-400 sm:block">
            {{ editing ? '只提交真正改动的字段，未改的保持库中原值' : '新建后先存为草稿，确认无误再发布' }}
          </p>
          <div class="flex items-center gap-2">
            <el-button @click="dialogOpen = false">取消</el-button>
            <el-button type="primary" :loading="saving" @click="save">
              {{ editing ? '保存修改' : '创建场次' }}
            </el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- 海报配置：标题与两张二维码对所有场次统一生效 -->
    <el-dialog v-model="qrDialogOpen" title="海报配置" width="min(520px, 94vw)" destroy-on-close>
      <p class="mb-3 text-[11.5px] leading-5 text-slate-500">
        标题与两张码统一用于导出的场次海报；客服码同时展示在前台报名页。留空保存即恢复默认 / 清除。
      </p>
      <el-form label-width="84px" label-position="left">
        <el-form-item label="左上角标题">
          <div class="w-full">
            <el-input
              v-model="brandTitleDraft"
              maxlength="32"
              show-word-limit
              :placeholder="DEFAULT_BRAND_TITLE"
              clearable
            />
            <span class="mt-1 block text-[11px] text-slate-500">
              留空使用默认标题：{{ DEFAULT_BRAND_TITLE }}
            </span>
          </div>
        </el-form-item>
      </el-form>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">网站二维码（上方）</p>
          <ImageUploader v-model="siteQrDraft" :max="1" cover-hint="" />
          <p class="mt-1 text-[11px] text-slate-500">未上传时使用内置默认图</p>
        </div>
        <div>
          <p class="mb-1.5 text-[11.5px] font-medium text-slate-600">客服二维码（下方）</p>
          <ImageUploader v-model="qrDraft" :max="1" cover-hint="" />
          <p class="mt-1 text-[11px] text-slate-500">未上传时海报画占位框</p>
        </div>
      </div>
      <p class="mt-2 text-[11px] text-slate-500">
        建议使用正方形、四周留白的二维码图片，扫码识别率更稳。
      </p>
      <template #footer>
        <div class="flex items-center justify-end gap-2">
          <el-button @click="qrDialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="qrSaving" @click="saveQr">保存</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- 海报设计器：低代码拖拽排版，保存后所有场次共用此版式 -->
    <el-dialog
      v-model="designerOpen"
      title="海报设计器"
      width="min(1560px, 98vw)"
      top="2.5vh"
      destroy-on-close
      class="poster-designer-dialog"
    >
      <PosterDesigner
        v-if="designerOpen && designerEvent"
        :event="designerEvent"
        :brand-title="brandTitle"
        :qr-url="qrUrl"
        :site-qr-url="siteQrUrl"
        @saved="onLayoutSaved"
      />
      <template #footer>
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-slate-500">
            版式对所有场次生效；二维码与标题仍在「海报配置」里改。
          </span>
          <el-button @click="designerOpen = false">关闭</el-button>
        </div>
      </template>
    </el-dialog>
  </section>
</template>
