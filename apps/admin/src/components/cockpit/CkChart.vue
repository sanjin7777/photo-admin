<script setup lang="ts">
/**
 * ECharts 封装：按需注册图表与组件，容器尺寸变化自动 resize，卸载即 dispose。
 * option 变化整体重绘（notMerge），避免筛选切换后残留旧系列。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart, GaugeChart, HeatmapChart, LineChart, PieChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { useAppearance } from '../../stores/appearance';

echarts.use([
  LineChart, BarChart, PieChart, GaugeChart, HeatmapChart,
  GridComponent, TooltipComponent, LegendComponent, DataZoomComponent, VisualMapComponent, MarkLineComponent, TitleComponent,
  CanvasRenderer,
]);

const props = withDefaults(defineProps<{ option: EChartsCoreOption; height?: string }>(), { height: '260px' });
const emit = defineEmits<{ click: [params: Record<string, unknown>] }>();

const el = ref<HTMLElement | null>(null);
let chart: echarts.ECharts | null = null;
let ro: ResizeObserver | null = null;

/** 关闭入场动画：后台/隐藏标签页会暂停 rAF，动画冻结在第 0 帧导致图表空白；驾驶舱要的是即时终态 */
const staticOption = (o: EChartsCoreOption): EChartsCoreOption => ({ ...o, animation: false });

/**
 * 纸面化默认值：ECharts 自带配色是冷色蓝绿、网格线偏蓝、图例纯黑，放在纸底上像贴纸。
 * 这里统一走设计令牌（--chart-1..6 / --chart-grid / --chart-axis），
 * 好处是切主题、切日夜时颜色会跟着变，而不是写死一套纸色。
 * 页面自己显式给了 color 的（驾驶舱热力图等）保持不变。
 */
const FALLBACK_PALETTE = ['#2A2622', '#A16207', '#0F766E', '#BE123C', '#8A7E6E', '#CBBFA9'];

function cssToken(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function palette(): string[] {
  return FALLBACK_PALETTE.map((fb, i) => cssToken(`--chart-${i + 1}`, fb));
}

function fixAxis(axis: Record<string, unknown>): Record<string, unknown> {
  const line = (axis.axisLine as Record<string, unknown> | undefined) ?? {};
  const split = (axis.splitLine as Record<string, unknown> | undefined) ?? {};
  const label = (axis.axisLabel as Record<string, unknown> | undefined) ?? {};
  const axisColor = cssToken('--chart-axis', '#8A857C');
  const gridColor = cssToken('--chart-grid', '#F1EDE6');
  return {
    ...axis,
    axisLine: { ...line, lineStyle: { color: gridColor, ...((line.lineStyle as Record<string, unknown>) ?? {}) } },
    splitLine: { ...split, lineStyle: { color: gridColor, ...((split.lineStyle as Record<string, unknown>) ?? {}) } },
    axisLabel: { color: axisColor, fontSize: 10.5, ...label },
    axisTick: { show: false, ...((axis.axisTick as Record<string, unknown>) ?? {}) },
  };
}

function paperize(o: EChartsCoreOption): EChartsCoreOption {
  const any = o as Record<string, unknown>;
  const axes = (v: unknown) =>
    Array.isArray(v)
      ? v.map((a) => fixAxis(a as Record<string, unknown>))
      : v && typeof v === 'object'
        ? fixAxis(v as Record<string, unknown>)
        : v;
  const legend = any.legend as Record<string, unknown> | undefined;
  const axisColor = cssToken('--chart-axis', '#8A857C');
  return {
    ...o,
    color: (any.color as string[] | undefined) ?? palette(),
    textStyle: { color: cssToken('--fg-3', '#6E6862'), ...((any.textStyle as Record<string, unknown>) ?? {}) },
    xAxis: axes(any.xAxis),
    yAxis: axes(any.yAxis),
    ...(legend
      ? { legend: { textStyle: { color: axisColor, fontSize: 10.5, ...((legend.textStyle as Record<string, unknown>) ?? {}) }, ...legend } }
      : {}),
  };
}

onMounted(() => {
  if (!el.value) return;
  chart = echarts.init(el.value);
  chart.setOption(staticOption(paperize(props.option)));
  chart.on('click', (p) => emit('click', p as unknown as Record<string, unknown>));
  ro = new ResizeObserver(() => chart?.resize());
  ro.observe(el.value);
});

const appearance = useAppearance();
watch(
  () => [appearance.theme, appearance.resolvedMode],
  () => chart?.setOption(staticOption(paperize(props.option)), { notMerge: true }),
);

watch(() => props.option, (o) => chart?.setOption(staticOption(paperize(o)), { notMerge: true }));

onBeforeUnmount(() => {
  ro?.disconnect();
  chart?.dispose();
  chart = null;
});
</script>

<template>
  <div ref="el" class="w-full" :style="{ height }" />
</template>