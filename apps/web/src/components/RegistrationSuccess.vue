<script setup lang="ts">
/**
 * 登记成功弹层：会员「已确认入场」与非会员「待支付」共用一个外壳，
 * 差别只在状态章、金额口径和主按钮。礼花在卡片背后绽放。
 */
import { computed } from 'vue';
import ConfettiBurst from './ConfettiBurst.vue';

interface SuccessCard {
  mode: 'confirmed' | 'pending';
  eventTitle: string;
  sessionLabel: string;
  seats: number;
  pointsText: string | null;
  amountText: string | null;
  ticketId: number | string | null;
}

const props = defineProps<{ card: SuccessCard | null; qrUrl?: string }>();
const emit = defineEmits<{ close: []; primary: [] }>();

const confirmed = computed(() => props.card?.mode === 'confirmed');
const primaryLabel = computed(() => {
  if (!props.card) return '';
  if (props.card.mode === 'pending') return '去看我的登记';
  return props.card.ticketId ? '查看电子票根' : '去看我的登记';
});
</script>

<template>
  <Teleport to="body">
    <Transition name="succ">
      <div v-if="card" class="fixed inset-0 z-[170] flex items-center justify-center p-5">
        <div class="absolute inset-0 bg-[#171310]/60 backdrop-blur-[2px]" @click="emit('close')" />
        <div class="pointer-events-none absolute inset-0 overflow-hidden">
          <ConfettiBurst :active="!!card" />
        </div>

        <div class="succ-card relative w-full max-w-[382px] overflow-hidden rounded-[22px] border border-[#E8E3DB] bg-[#FAF8F3] shadow-[0_44px_96px_-42px_rgba(20,18,15,.75)]">
          <!-- 顶部礼花光晕 -->
          <div class="pointer-events-none absolute inset-x-0 top-0 h-32 opacity-70"
            style="background: radial-gradient(60% 100% at 50% 0%, rgba(190,18,60,.16), transparent 72%)" />

          <div class="relative px-6 pb-5 pt-7 text-center">
            <p class="text-[10px] font-medium uppercase tracking-[0.22em] text-[#A8A093]">Registration</p>
            <h2 class="mt-1.5 font-serif text-[27px] leading-tight text-[#1F1B16]">登记成功</h2>

            <div class="succ-chip mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-medium"
              :class="confirmed ? 'bg-brand-50 text-brand-soft' : 'bg-amber-50 text-amber-700'">
              <span class="inline-block h-1.5 w-1.5 rounded-full"
                :class="confirmed ? 'bg-brand' : 'bg-amber-500'" />
              {{ confirmed ? '已确认入场' : '待支付' }}
            </div>

            <p class="mt-3 text-[12px] leading-relaxed text-slate-500">
              <template v-if="confirmed">
                名额已为你锁定，按时到场出示票根即可。
              </template>
              <template v-else>
                名额已为你保留，联系客服付款、运营确认收款后正式生效。
              </template>
            </p>
          </div>

          <!-- 撕线 -->
          <div class="relative px-5">
            <div class="border-t border-dashed border-[#E8E3DB]" />
            <span class="succ-notch left-[-7px]" />
            <span class="succ-notch right-[-7px]" />
          </div>

          <div class="relative space-y-2.5 px-6 py-5 text-[12.5px]">
            <div class="succ-row flex justify-between gap-4" style="--i: 0">
              <span class="shrink-0 text-[#8A847A]">场次</span>
              <span class="text-right text-[#1F1B16]">{{ card.eventTitle }}</span>
            </div>
            <div class="succ-row flex justify-between gap-4" style="--i: 1">
              <span class="shrink-0 text-[#8A847A]">时段</span>
              <span class="text-right text-[#1F1B16]">{{ card.sessionLabel }}</span>
            </div>
            <div class="succ-row flex justify-between gap-4" style="--i: 2">
              <span class="shrink-0 text-[#8A847A]">名额</span>
              <span class="text-right text-[#1F1B16]">{{ card.seats }} 位</span>
            </div>
            <div v-if="card.mode === 'confirmed' && card.pointsText" class="succ-row flex justify-between gap-4" style="--i: 3">
              <span class="shrink-0 text-[#8A847A]">消耗</span>
              <span class="text-right font-medium text-brand-soft">{{ card.pointsText }}</span>
            </div>
            <div v-if="card.mode === 'pending' && card.amountText" class="succ-row flex justify-between gap-4" style="--i: 3">
              <span class="shrink-0 text-[#8A847A]">应付</span>
              <span class="text-right font-medium text-[#1F1B16]">{{ card.amountText }}</span>
            </div>

            <div v-if="!confirmed && qrUrl" class="succ-row mt-1 flex items-center gap-3 rounded-xl border border-[#E8E3DB] bg-white p-2.5" style="--i: 4">
              <img :src="qrUrl" alt="客服二维码" class="h-16 w-16 shrink-0 rounded-lg border border-[#E8E3DB] bg-white object-contain" />
              <p class="text-[11.5px] leading-relaxed text-[#8A847A]">
                扫码添加客服付款。<br />手机长按识别，电脑端用微信扫码。
              </p>
            </div>
            <p v-else-if="!confirmed" class="succ-row mt-1 rounded-xl bg-white px-3 py-2 text-[11.5px] text-[#8A847A]" style="--i: 4">
              请在群内联系客服完成付款。
            </p>
          </div>

          <div class="relative flex gap-2 px-6 pb-6">
            <button class="btn-ghost flex-1" @click="emit('close')">留在本页</button>
            <button class="btn-primary flex-1" @click="emit('primary')">{{ primaryLabel }}</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
