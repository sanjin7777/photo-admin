<script setup lang="ts">
/**
 * 我的报名：分页 + 滚动加载。
 *
 * 报名记录只增不减，原来一次拉 50 条、没有分页——老用户翻不到更早的报名，
 * 而且首屏白等一坨数据。改成 van-list 触底加载：首屏 10 条，滚到底再要下一页。
 */
import MTilt from '../components/motion/MTilt.vue';
import MImage from '../components/MImage.vue';
import { onMounted, ref } from 'vue';
import { showConfirmDialog } from 'vant';
import type { RegistrationDto, SessionSwitchOptionDto, SessionSwitchOptionsDto } from '@photo/shared';
import { formatUntilStart, refundAmountOf } from '@photo/shared';
import { api } from '../api';
import { useUiStore } from '../stores/ui';
import { timeRange, pts, ptsNum } from '../composables/usePricing';

const ui = useUiStore();
const list = ref<RegistrationDto[]>([]);
const page = ref(1);
const pageSize = 10;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
/** 首屏骨架屏与「加载更多」要分开：骨架只在一条都还没有时出现 */
const firstLoad = ref(true);

// WAITLISTED / OFFERED / EXPIRED 是候补时代的历史状态，保留以便旧记录正常显示
const statusLabel: Record<string, string> = {
  PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', WAITLISTED: '候补中', OFFERED: '待确认递补', EXPIRED: '已失效',
  REFUND_PENDING: '退款中', REFUNDED: '已退款', CHECKED_IN: '已签到', COMPLETED: '已完成', CANCELLED: '已取消',
};
const statusClass: Record<string, string> = {
  PENDING_PAYMENT: 'bg-amber-50 text-amber-700',
  CONFIRMED: 'bg-emerald-50 text-emerald-700',
  WAITLISTED: 'bg-slate-100 text-slate-600',
  OFFERED: 'bg-gold-soft text-gold',
  REFUND_PENDING: 'bg-amber-50 text-amber-700',
  REFUNDED: 'bg-slate-100 text-slate-500',
  CANCELLED: 'bg-slate-100 text-slate-500',
  EXPIRED: 'bg-slate-100 text-slate-500',
};

/** 客服二维码（后台「海报二维码」配置）：待支付单要引导用户找客服付款 */
const serviceQrUrl = ref('');
onMounted(() => {
  void api.settings.public().then((s) => { serviceQrUrl.value = s.serviceQrUrl ?? ''; }).catch(() => { /* 拿不到就不展示二维码 */ });
});
const serviceDialogOpen = ref(false);

async function loadMore(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.registrations.mine({ page: page.value, pageSize });
    list.value = page.value === 1 ? res.list : [...list.value, ...res.list];
    total.value = res.total;
    // 用已加载条数与 total 比较，而不是「本页不满 pageSize 就结束」：
    // 服务端若因权限过滤少返回几条，后者会提前判定没有更多。
    finished.value = list.value.length >= res.total || !res.list.length;
    page.value += 1;
  } catch (e) {
    finished.value = true;
    ui.notify(e instanceof Error ? e.message : '加载失败', 'fail');
  } finally {
    loading.value = false;
    firstLoad.value = false;
  }
}

/** 取消后重新从第一页拉：状态变了，本地列表直接重载最省心 */
async function reload(): Promise<void> {
  page.value = 1;
  finished.value = false;
  list.value = [];
  await loadMore();
}

onMounted(loadMore);

function sessionText(r: RegistrationDto): string {
  if (r.session) return `${r.session.label} · ${timeRange(r.session.startAt, r.session.endAt)}`;
  if (r.sessionLabel && r.sessionStartAt) {
    return `${r.sessionLabel} · ${new Date(r.sessionStartAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  }
  return r.sessionLabel ?? '时段待确认';
}

async function cancel(r: RegistrationDto): Promise<void> {
  /**
   * 待支付：钱还没收，取消不产生任何费用，也不走退款流程。
   * 确认框不能再提「退回积分」——那会让用户误以为已经付过钱。
   */
  if (r.status === 'PENDING_PAYMENT') {
    try {
      await showConfirmDialog({
        title: '确认取消登记？',
        message: '该登记尚未付款，取消后名额立即释放，不产生任何费用，也无法撤销。',
        confirmButtonText: '确认取消',
        cancelButtonText: '再想想',
      });
    } catch { return; }
    try {
      await api.registrations.cancel(r.id, {});
      ui.notify('已取消登记', 'success');
      await reload();
    } catch { /* 统一提示 */ }
    return;
  }

  const snapshot = r.refundPolicySnapshot ?? { freeCancelBeforeHours: 48, feeRatio: 0 };
  const startAt = r.session?.startAt ?? r.sessionStartAt ?? null;
  const returnable = refundAmountOf(r.feeCent, snapshot.feeRatio);

  /**
   * 非会员是线下付款（联系客服付的钱），取消不走积分回充：
   * 确认框与成功提示都不能提「退回积分」，要引导用户联系客服处理退款。
   */
  const offline = r.paymentStatus !== 'NOT_REQUIRED';

  const lines: string[] = [];
  if (offline) {
    lines.push('该登记为线下付款，取消后请联系客服处理退款事宜。');
  } else if (returnable <= 0) {
    lines.push(`已超过可退回时间，本次消耗的 ${pts(r.feeCent)} 将不予退回。`);
  } else if (returnable < r.feeCent) {
    const fee = r.feeCent - returnable;
    lines.push(`将退回 ${pts(returnable)}，按规则扣除 ${pts(fee)}（扣减比例 ${Math.round(snapshot.feeRatio * 100)}%）。`);
  } else {
    lines.push(`将全额退回 ${pts(returnable)}，不扣除积分。`);
  }
  if (startAt) {
    lines.push(`当前${formatUntilStart(startAt)}，免费取消需提前 ${snapshot.freeCancelBeforeHours} 小时。`);
  }
  lines.push('取消后名额立即释放，无法撤销。');

  try {
    await showConfirmDialog({
      title: '确认取消登记？',
      message: lines.join('\n'),
      confirmButtonText: '确认取消',
      cancelButtonText: '再想想',
    });
  } catch { return; }

  try {
    await api.registrations.cancel(r.id, {});
    const done = offline
      ? '已取消登记，请联系客服处理退款'
      : returnable <= 0
        ? '已取消登记'
        : `已取消登记，退回 ${pts(returnable)}`;
    ui.notify(done, 'success');
    await reload();
  } catch { /* 统一提示 */ }
}

/* ---------------- 同场次内更换时间段 ---------------- */

/**
 * 为什么要有这个入口：以前想从「上午场」挪到「下午场」，只能取消 → 等退款 → 重新报名，
 * 非会员要走两笔线下收退款。同场次内价格本来就一样（价格按场次定，不按时间段定），
 * 所以改期不涉及钱，直接挪名额即可。
 *
 * 候选项的可否与原因**全部由服务端给**（canSwitch / reason），前端不自己判：
 * 名额、回避名单、时间冲突、剩余次数都在服务端，前端算一份必然与服务端不一致。
 */
const switchOpen = ref(false);
const switchLoading = ref(false);
const switchSubmitting = ref(false);
const switchTarget = ref<RegistrationDto | null>(null);
const switchOptions = ref<SessionSwitchOptionsDto | null>(null);
const switchPick = ref('');

/** 只有「名额还活着、人还没到场」的两种状态能改期，与服务端 SWITCHABLE_STATUSES 同口径 */
function canSwitchOf(r: RegistrationDto): boolean {
  return (r.status === 'CONFIRMED' || r.status === 'PENDING_PAYMENT') && !!r.sessionId;
}

async function openSwitch(r: RegistrationDto): Promise<void> {
  switchTarget.value = r;
  switchOptions.value = null;
  switchPick.value = '';
  switchOpen.value = true;
  switchLoading.value = true;
  try {
    switchOptions.value = await api.registrations.sessionOptions(r.id);
  } catch (e) {
    ui.notify(e instanceof Error ? e.message : '加载时段失败', 'fail');
    switchOpen.value = false;
  } finally {
    switchLoading.value = false;
  }
}

async function submitSwitch(): Promise<void> {
  const r = switchTarget.value;
  if (!r || !switchPick.value) return;
  const picked = switchOptions.value?.options.find((o) => o.sessionId === switchPick.value);
  if (!picked) return;
  try {
    await showConfirmDialog({
      title: '确认更换时间段？',
      message: `将从「${sessionText(r)}」改为「${picked.label} · ${timeRange(picked.startAt, picked.endAt)}」。\n费用不变，无需重新付款；原时段名额立即释放。`,
      confirmButtonText: '确认更换',
      cancelButtonText: '再想想',
    });
  } catch { return; }
  switchSubmitting.value = true;
  try {
    await api.registrations.switchSession(r.id, { sessionId: switchPick.value });
    ui.notify('已更换时间段', 'success');
    switchOpen.value = false;
    await reload();
  } catch { /* 统一提示；失败后刷新候选，名额可能刚被别人抢走 */
    if (switchTarget.value) {
      try { switchOptions.value = await api.registrations.sessionOptions(switchTarget.value.id); } catch { /* 忽略 */ }
    }
    switchPick.value = '';
  } finally {
    switchSubmitting.value = false;
  }
}

/** 候选项副标题：剩余名额 / 不可改原因，二者只展示其一 */
function optionHint(o: SessionSwitchOptionDto): string {
  if (o.isCurrent) return '当前时段';
  if (!o.canSwitch) return o.reason ?? '暂不可选';
  return o.remaining === null ? '代拍不限人数' : `剩余 ${o.remaining} 个名额`;
}
</script>

<template>
  <section class="mx-auto max-w-3xl pb-6">
    <div class="mb-4">
      <h1 class="text-2xl font-semibold tracking-tight text-slate-900">我的登记</h1>
      <p class="mt-1 text-sm text-slate-500">
        按所选时段到场，凭票根核销<template v-if="total"> · 共 {{ total }} 条</template>
      </p>
    </div>

    <div v-if="firstLoad" class="space-y-3">
      <div v-for="i in 3" :key="i" class="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white" />
    </div>

    <van-list
      v-else
      v-model:loading="loading"
      :finished="finished"
      finished-text="没有更多了"
      :immediate-check="false"
      @load="loadMore"
    >
      <MTilt v-for="r in list" :key="r.id" :max="3" :scale="1.005" class="mb-3">
      <div class="rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="clamp-1 text-[15px] font-semibold text-slate-900">{{ r.eventTitle ?? r.event?.title ?? `场次 #${r.eventId}` }}</p>
            <p class="mt-1 text-xs text-slate-500">
              {{ sessionText(r) }}
            </p>
            <p class="mt-1 text-xs text-slate-500">登记于 {{ new Date(r.createdAt).toLocaleString('zh-CN') }}</p>
            <p v-if="r.sessionSwitchedAt" class="mt-1 text-xs text-gold">
              已改期 {{ r.sessionSwitchCount }} 次 · 最近 {{ new Date(r.sessionSwitchedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}
            </p>
          </div>
          <div class="flex shrink-0 flex-col items-end gap-1">
            <span class="chip" :class="statusClass[r.status] ?? 'bg-slate-100 text-slate-600'">{{ statusLabel[r.status] ?? r.status }}</span>
            <span class="text-sm font-semibold text-slate-900">{{ r.status === 'PENDING_PAYMENT' ? '应付' : '消耗' }} {{ ptsNum(r.feeCent) }}</span>
            <span v-if="r.discountCent > 0" class="text-xs text-emerald-600">
              基准 {{ ptsNum(r.originalFeeCent) }} · {{ r.couponTitle ?? '优惠券' }}
            </span>
          </div>
        </div>

        <!-- 待支付提醒：名额已保留，但付款确认前不算登记成功 -->
        <p v-if="r.status === 'PENDING_PAYMENT'" class="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-700">
          名额已为你保留，请联系客服完成付款，运营确认收款后登记才正式生效。
        </p>

        <div class="mt-3 flex flex-wrap gap-2">
          <!-- 票根：登记成功后凭此到场与核销；待支付还没有有效票根 -->
          <RouterLink v-if="r.status !== 'CANCELLED' && r.status !== 'PENDING_PAYMENT'" :to="`/tickets/${r.id}`"
            class="btn-primary flex-1 basis-[45%] py-2 text-center text-xs">查看票根</RouterLink>
          <button v-if="r.status === 'PENDING_PAYMENT'" class="btn-primary flex-1 basis-[45%] py-2 text-xs" @click="serviceDialogOpen = true">联系客服付款</button>
          <!-- 改时段：同场次内挪位置，费用不变，免去「退款 → 重新报名」 -->
          <button v-if="canSwitchOf(r)" class="btn-ghost flex-1 basis-[45%] py-2 text-xs" @click="openSwitch(r)">改时间段</button>
          <button v-if="r.status === 'CONFIRMED' || r.status === 'WAITLISTED' || r.status === 'PENDING_PAYMENT'" class="btn-ghost flex-1 basis-[45%] py-2 text-xs" @click="cancel(r)">取消登记</button>
          <RouterLink :to="`/events/${r.eventId}`" class="btn-ghost flex-1 basis-[45%] py-2 text-center text-xs">查看场次</RouterLink>
        </div>
      </div>
      </MTilt>
    </van-list>

    <!-- 联系客服付款：二维码来自后台配置；没配置时给文字指引 -->
    <div v-if="serviceDialogOpen" class="fixed inset-0 z-[160] flex items-center justify-center bg-slate-900/50 p-5"
      @click.self="serviceDialogOpen = false">
      <div class="w-full max-w-sm rounded-2xl bg-white p-5 shadow-float ring-1 ring-slate-200">
        <h3 class="text-base font-semibold text-slate-900">联系客服付款</h3>
        <div v-if="serviceQrUrl" class="mt-4 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <MImage :src="serviceQrUrl" alt="客服二维码" fit="contain" :shimmer="false" failed-text=""
            class="h-24 w-24 shrink-0 rounded-lg border border-slate-200 bg-white" />
          <p class="text-xs leading-relaxed text-slate-500">扫码添加客服微信，告知场次与登记人数完成付款。<br />手机端长按识别二维码，电脑端请用微信扫码。</p>
        </div>
        <p v-else class="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-500">请在群内联系客服，告知场次与登记人数完成付款。</p>
        <p class="mt-3 text-xs leading-relaxed text-slate-500">付款后运营会在后台确认收款，登记状态变为「已确认」，即可凭票根到场。</p>
        <button class="btn-primary mt-4 w-full py-2 text-sm" @click="serviceDialogOpen = false">知道了</button>
      </div>
    </div>

    <!-- 更换时间段：只列同场次内的时段，可否与原因由服务端给 -->
    <div v-if="switchOpen" class="fixed inset-0 z-[160] flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-5"
      @click.self="switchOpen = false">
      <div class="max-h-[86vh] w-full max-w-sm overflow-y-auto rounded-t-2xl bg-white p-5 shadow-float ring-1 ring-slate-200 sm:rounded-2xl">
        <h3 class="text-base font-semibold text-slate-900">更换时间段</h3>
        <p class="mt-1 text-xs leading-relaxed text-slate-500">
          {{ switchTarget?.eventTitle ?? switchOptions?.eventTitle ?? '' }} · 仅限本场次内更换，费用不变、无需重新付款。
        </p>
        <p v-if="switchOptions?.remainingSwitches != null" class="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
          还可自助更换 {{ switchOptions.remainingSwitches }} 次；次数用完或原时段已过免费取消时间，请联系客服处理。
        </p>

        <div v-if="switchLoading" class="mt-4 space-y-2">
          <div v-for="i in 3" :key="i" class="h-14 animate-pulse rounded-xl border border-slate-200 bg-slate-50" />
        </div>

        <div v-else class="mt-3 space-y-2">
          <button
            v-for="o in switchOptions?.options ?? []"
            :key="o.sessionId"
            type="button"
            :disabled="!o.canSwitch"
            class="flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition"
            :class="o.isCurrent
              ? 'border-slate-200 bg-slate-50 opacity-70'
              : !o.canSwitch
                ? 'border-slate-200 bg-slate-50 opacity-60'
                : switchPick === o.sessionId
                  ? 'border-gold bg-gold-soft'
                  : 'border-slate-200 bg-white active:bg-slate-50'"
            @click="o.canSwitch && (switchPick = o.sessionId)"
          >
            <span class="min-w-0">
              <span class="block text-sm font-medium text-slate-900">{{ o.label }}</span>
              <span class="mt-0.5 block text-xs text-slate-500">{{ timeRange(o.startAt, o.endAt) }}</span>
              <span class="mt-0.5 block text-xs" :class="o.canSwitch || o.isCurrent ? 'text-slate-500' : 'text-amber-600'">{{ optionHint(o) }}</span>
            </span>
            <span v-if="switchPick === o.sessionId" class="shrink-0 text-xs font-semibold text-gold">已选</span>
          </button>
          <p v-if="!switchOptions?.options.length" class="rounded-lg bg-slate-50 px-3 py-3 text-center text-xs text-slate-500">
            本场次没有其它可选时段，如需调整请联系客服。
          </p>
        </div>

        <div class="mt-4 flex gap-2">
          <button class="btn-ghost flex-1 py-2 text-sm" @click="switchOpen = false">取消</button>
          <button class="btn-primary flex-1 py-2 text-sm disabled:opacity-50" :disabled="!switchPick || switchSubmitting" @click="submitSwitch">
            {{ switchSubmitting ? '提交中…' : '确认更换' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="!firstLoad && !list.length" class="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center">
      <p class="text-sm font-medium text-slate-700">还没有登记记录</p>
      <RouterLink to="/" class="btn-primary mt-2 px-5 py-2 text-xs">去看看场次</RouterLink>
    </div>
  </section>
</template>
