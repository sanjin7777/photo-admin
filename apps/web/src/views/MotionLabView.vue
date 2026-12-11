<script setup lang="ts">
/**
 * 动效示例页 /lab/motion
 * 把 Motion（motion-v）里最能出效果的一套东西摆在一起，方便逐项比对：
 * 滚动手势视差、磁吸、3D 倾斜、错峰入场、弹簧开关、拖拽惯性、数字滚动、弹性增删、阅读进度。
 * 这一页只在本地/演示环境有意义，不挂在导航里，地址直接访问。
 */
import { computed, ref } from 'vue';
import { AnimatePresence, motion, useScroll, useSpring, useTransform } from 'motion-v';
import MReveal from '../components/motion/MReveal.vue';
import MStagger from '../components/motion/MStagger.vue';
import MStaggerItem from '../components/motion/MStaggerItem.vue';
import MTilt from '../components/motion/MTilt.vue';
import MMagnetic from '../components/motion/MMagnetic.vue';
import MNumber from '../components/motion/MNumber.vue';
import { SPRING } from '../motion/mv';

const MDiv = motion.div;

/* 阅读进度条 */
const { scrollYProgress } = useScroll();
const progress = useSpring(scrollYProgress, { stiffness: 140, damping: 26, restDelta: 0.001 });

/* 顶部大字的滚动视差：往下滚时缓慢缩小并淡出 */
const heroScale = useTransform(scrollYProgress, [0, 0.4], [1, 0.82]);
const heroOpacity = useTransform(scrollYProgress, [0, 0.34], [1, 0.15]);
const heroY = useTransform(scrollYProgress, [0, 0.4], [0, -60]);

/* 弹簧开关 */
const on = ref(true);
const knobX = computed(() => (on.value ? 26 : 2));

/* 拖拽卡片的释放速度提示 */
const thrown = ref(0);
function onThrow(velocity: { x: number; y: number }) {
  thrown.value = Math.round(Math.hypot(velocity.x, velocity.y));
}

/* 弹性增删：列表项带 layout + AnimatePresence */
type Chip = { id: number; text: string };
let chipId = 3;
const chips = ref<Chip[]>([
  { id: 1, text: '白電波' },
  { id: 2, text: '仪玄' },
  { id: 3, text: '犬了个牙' },
]);
function addChip() {
  chipId += 1;
  chips.value = [...chips.value, { id: chipId, text: `模特 ${chipId}` }];
}
function removeChip(id: number) {
  chips.value = chips.value.filter((c) => c.id !== id);
}

</script>

<template>
  <section class="relative mx-auto max-w-4xl pb-24">
    <!-- 阅读进度 -->
    <div class="fixed inset-x-0 top-0 z-40 h-0.5 bg-transparent">
      <MDiv class="h-full origin-left bg-brand" :style="{ scaleX: progress }" />
    </div>

    <!-- Hero：滚动视差 -->
    <MDiv class="pointer-events-none sticky top-0 -z-10 py-10" :style="{ scale: heroScale, opacity: heroOpacity, y: heroY }">
      <p class="kicker">Motion · Lab</p>
      <h1 class="mt-2 font-serif text-[34px] leading-tight text-slate-900">动效试验场</h1>
      <p class="mt-2 max-w-md text-sm leading-relaxed text-slate-600">
        以 motion-v 重写的交互层：滚动手势驱动、磁吸、3D 倾斜、错峰入场、弹簧开关、拖拽惯性、数字滚动、弹性增删。
      </p>
    </MDiv>

    <div class="mt-8 space-y-10">
      <!-- 磁吸 -->
      <MReveal>
        <h2 class="text-sm font-semibold text-slate-900">磁吸按钮</h2>
        <p class="mt-1 text-xs text-slate-500">鼠标靠近时按钮会被吸过去，离开回弹（指针设备才生效）</p>
        <div class="mt-3 flex flex-wrap gap-3">
          <MMagnetic :strength="0.3" :max="18">
            <button class="btn-primary">立即登记</button>
          </MMagnetic>
          <MMagnetic :strength="0.22" :max="14">
            <button class="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700">加入收藏</button>
          </MMagnetic>
        </div>
      </MReveal>

      <!-- 3D 倾斜 -->
      <div>
        <h2 class="text-sm font-semibold text-slate-900">3D 倾斜 + 跟手柔光</h2>
        <p class="mt-1 text-xs text-slate-500">指针在卡面上移动，整卡做透视旋转，白光跟着指针走</p>
        <div class="mt-3 grid gap-3 sm:grid-cols-3">
          <MTilt v-for="i in 3" :key="i" :max="10" :scale="1.03" class="h-full">
            <div class="h-full rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
              <p class="font-serif text-lg text-slate-900">场次 0{{ i }}</p>
              <p class="mt-1 text-xs text-slate-500">悬停看倾斜与柔光</p>
              <div class="mt-3 h-24 rounded-xl bg-gradient-to-br from-brand-50 via-white to-slate-100" />
            </div>
          </MTilt>
        </div>
      </div>

      <!-- 错峰入场 -->
      <div>
        <h2 class="text-sm font-semibold text-slate-900">错峰入场</h2>
        <p class="mt-1 text-xs text-slate-500">滚动进入视口后依次浮起，带一点虚化收束</p>
        <MStagger class="mt-3 grid gap-2 sm:grid-cols-2">
          <MStaggerItem v-for="i in 6" :key="i">
            <div class="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">列表项 {{ i }}</div>
          </MStaggerItem>
        </MStagger>
      </div>

      <!-- 弹簧开关 + 拖拽 -->
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 class="text-sm font-semibold text-slate-900">弹簧开关</h2>
          <button
            type="button"
            class="mt-3 flex h-8 w-14 items-center rounded-full p-0 transition-colors"
            :class="on ? 'bg-brand' : 'bg-slate-300'"
            :aria-pressed="on"
            @click="on = !on"
          >
            <MDiv
              class="h-7 w-7 rounded-full bg-white shadow"
              :animate="{ x: knobX }"
              :transition="SPRING.gooey"
            />
          </button>
          <p class="mt-2 text-xs text-slate-500">{{ on ? '已开启 · 惯性回弹' : '已关闭' }}</p>
        </div>

        <div class="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 class="text-sm font-semibold text-slate-900">拖拽 + 惯性</h2>
          <MDiv
            class="mt-3 flex h-16 cursor-grab items-center justify-center rounded-xl bg-brand text-sm font-medium text-white active:cursor-grabbing"
            drag
            :drag-constraints="{ left: -80, right: 80, top: -20, bottom: 20 }"
            :drag-transition="{ power: 0.28, timeConstant: 420 }"
            :drag-momentum="true"
            @drag-end="(_e, info) => onThrow(info.velocity)"
          >
            拖我
          </MDiv>
          <p class="mt-2 text-xs text-slate-500">释放速度 {{ thrown }} px/s</p>
        </div>
      </div>

      <!-- 数字滚动 -->
      <MReveal>
        <h2 class="text-sm font-semibold text-slate-900">数字滚动</h2>
        <p class="mt-1 text-xs text-slate-500">弹簧驱动的计数，进入视口才开始</p>
        <div class="mt-3 grid gap-3 sm:grid-cols-3">
          <div class="rounded-2xl border border-slate-200 bg-white p-4">
            <p class="text-xs text-slate-500">积分余额</p>
            <p class="mt-1 font-serif text-3xl text-slate-900"><MNumber :value="12800" from-zero /></p>
          </div>
          <div class="rounded-2xl border border-slate-200 bg-white p-4">
            <p class="text-xs text-slate-500">本月场次</p>
            <p class="mt-1 font-serif text-3xl text-slate-900"><MNumber :value="42" from-zero /></p>
          </div>
          <div class="rounded-2xl border border-slate-200 bg-white p-4">
            <p class="text-xs text-slate-500">好评率</p>
            <p class="mt-1 font-serif text-3xl text-slate-900"><MNumber :value="99.2" :decimals="1" from-zero />%</p>
          </div>
        </div>
      </MReveal>

      <!-- 弹性增删 -->
      <MReveal>
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-slate-900">弹性增删（layout 动画）</h2>
          <button type="button" class="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700" @click="addChip">
            + 添加
          </button>
        </div>
        <div class="mt-3 flex flex-wrap gap-2">
          <AnimatePresence :initial="false">
            <MDiv
              v-for="c in chips"
              :key="c.id"
              layout
              class="group flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700"
              :initial="{ opacity: 0, scale: 0.8 }"
              :animate="{ opacity: 1, scale: 1 }"
              :exit="{ opacity: 0, scale: 0.7 }"
              :transition="SPRING.gooey"
              @click="removeChip(c.id)"
            >
              {{ c.text }}
              <span class="text-xs text-slate-400 group-hover:text-brand">×</span>
            </MDiv>
          </AnimatePresence>
        </div>
        <p class="mt-2 text-xs text-slate-500">点标签删除，相邻标签会弹开补位</p>
      </MReveal>

      <!-- 柔光提示卡 -->
      <MTilt :max="4" :scale="1.01" class="block">
        <div
          class="rounded-2xl border border-slate-200 bg-[#1A1815] p-5 text-white"
        >
          <p class="font-serif text-lg">深色卡也能吃到柔光</p>
          <p class="mt-1 text-xs text-white/70">指针移动 → 径向白光跟随</p>
          <div class="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
            <MDiv class="h-full origin-left rounded-full bg-brand" :style="{ scaleX: progress, width: '100%' }" />
          </div>
        </div>
      </MTilt>
    </div>
  </section>
</template>
