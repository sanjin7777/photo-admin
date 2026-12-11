/**
 * 驾驶舱的 ECharts 配置工厂。
 *
 * 从 CockpitView.vue 抽出来的原因：这些配置本身不含任何响应式状态，只是「数据 → 选项」的
 * 纯映射，留在视图里会让单文件超过 900 行，改一处样式得在几百行配置里翻找。
 * 这里只接收已经算好的数据（视图里的 computed），不读 store、不碰 router，方便单测与复用。
 */
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';

/** 统一的暗房配色：轴文字 / 网格线 / 等宽数字字体 */
export const AXIS = '#8A857C';
/** 图表用中性色：纸质日间与夜间共用一套，避免暗色下图元看不见 */
export const CHART_AXIS = '#8A857C';
export const CHART_LINE = 'rgba(138, 133, 124, 0.28)';
export const CHART_INK = '#6B6259';
export const CHART_SURFACE = 'rgba(138, 133, 124, 0.12)';
export const GRID_LINE = CHART_LINE;
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
export const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const tooltipBase = {
  backgroundColor: 'rgba(250,249,247,0.98)',
  borderColor: CHART_LINE,
  textStyle: { color: CHART_INK, fontSize: 11 },
  extraCssText: 'box-shadow: 0 12px 32px -16px rgba(26,24,21,0.35); border-radius: 8px;',
};

/** 台账单位（分）→ 积分数字，保留最多两位小数；KPI 卡片与图表 tooltip 共用同一口径 */
export const fmtYuan = (cent: number): string => (cent / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 });

/** 金额轴缩写：超过 1 万元显示「x.x万」，避免 y 轴标签互相挤压 */
const shortMoney = (v: number): string => {
  const y = v / 100;
  return y >= 10000 ? `${(y / 10000).toFixed(1)}万` : String(Math.round(y));
};

export interface TrendBucket {
  label: string;
  count: number;
  revenue: number;
}

export interface FillRow {
  id: string;
  title: string;
  cap: number;
  used: number;
  pct: number;
}

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
}

export interface HeatmapData {
  data: Array<[number, number, number]>;
  max: number;
}

export interface CouponStats {
  UNUSED: number;
  USED: number;
  EXPIRED: number;
  REVOKED: number;
  total: number;
  rate: number;
}

/** 报名名额 + 实收金额的双轴趋势（超过 31 天时由视图按周分桶） */
export function createTrendOption(trend: TrendBucket[]): EChartsCoreOption {
  return {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', label: { backgroundColor: CHART_LINE, color: CHART_AXIS }, crossStyle: { color: CHART_LINE } },
      ...tooltipBase,
      formatter: (params: unknown) => {
        const arr = params as Array<{ axisValue: string; seriesName: string; value: number; color: string }>;
        if (!arr?.length) return '';
        const lines = arr.map((p) => {
          const val = p.seriesName === '实收金额' ? `${fmtYuan(p.value)} 积分` : `${p.value} 名额`;
          return `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px"></span>${p.seriesName}：<b style="font-family:${MONO}">${val}</b>`;
        });
        return `<div style="font-weight:600;margin-bottom:4px">${arr[0].axisValue}</div>${lines.join('<br/>')}`;
      },
    },
    legend: { data: ['报名名额', '实收金额'], top: 0, right: 0, itemWidth: 14, itemHeight: 3, textStyle: { color: AXIS, fontSize: 11 } },
    grid: { left: 40, right: 52, top: 34, bottom: 58 },
    xAxis: {
      type: 'category', data: trend.map((b) => b.label), boundaryGap: false,
      axisLine: { lineStyle: { color: GRID_LINE } }, axisTick: { show: false },
      axisLabel: { color: AXIS, fontSize: 10, fontFamily: MONO },
    },
    yAxis: [
      { type: 'value', splitLine: { lineStyle: { color: GRID_LINE, type: 'dashed' } }, axisLabel: { color: AXIS, fontSize: 10, fontFamily: MONO } },
      { type: 'value', splitLine: { show: false }, axisLabel: { color: '#A16207', fontSize: 10, fontFamily: MONO, formatter: (v: number) => shortMoney(v) } },
    ],
    dataZoom: [
      { type: 'inside' },
      {
        type: 'slider', height: 16, bottom: 8, borderColor: CHART_LINE, backgroundColor: CHART_SURFACE,
        fillerColor: 'rgba(15,118,110,0.12)', handleStyle: { color: '#0F766E', borderColor: '#0F766E' },
        moveHandleStyle: { color: CHART_LINE }, textStyle: { color: AXIS, fontSize: 9 },
        dataBackground: { lineStyle: { color: CHART_LINE }, areaStyle: { color: CHART_SURFACE } },
        selectedDataBackground: { lineStyle: { color: '#0F766E' }, areaStyle: { color: 'rgba(15,118,110,0.15)' } },
      },
    ],
    series: [
      {
        name: '报名名额', type: 'line', smooth: true, symbol: 'circle', symbolSize: 5,
        data: trend.map((b) => b.count),
        lineStyle: { color: '#0F766E', width: 2 }, itemStyle: { color: '#0F766E' },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(15,118,110,0.32)' },
            { offset: 1, color: 'rgba(15,118,110,0.02)' },
          ]),
        },
      },
      {
        name: '实收金额', type: 'line', yAxisIndex: 1, smooth: true, symbol: 'circle', symbolSize: 5,
        data: trend.map((b) => b.revenue),
        lineStyle: { color: '#A16207', width: 2 }, itemStyle: { color: '#A16207' },
      },
    ],
  };
}

/** 上座率仪表盘（0-100） */
export function createGaugeOption(occupancy: number): EChartsCoreOption {
  return {
    backgroundColor: 'transparent',
    series: [{
      type: 'gauge', startAngle: 210, endAngle: -30, min: 0, max: 100,
      radius: '98%', center: ['50%', '60%'],
      progress: {
        show: true, width: 14, roundCap: true,
        itemStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
            { offset: 0, color: '#0F766E' }, { offset: 0.6, color: '#A16207' }, { offset: 1, color: '#E11D48' },
          ]),
        },
      },
      axisLine: { lineStyle: { width: 14, color: [[1, 'rgba(138,133,124,0.14)']] } },
      axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
      pointer: { show: false }, anchor: { show: false },
      title: { show: true, offsetCenter: [0, '42%'], color: AXIS, fontSize: 11 },
      detail: {
        valueAnimation: true, offsetCenter: [0, '8%'], formatter: '{value}%',
        color: CHART_INK, fontSize: 30, fontWeight: 600, fontFamily: MONO,
      },
      data: [{ value: occupancy, name: '当前上座率' }],
    }],
  };
}

/** 环形图：收款结构 / 会员等级共用 */
export function createDonutOption(segments: DonutSegment[], centerTitle: string): EChartsCoreOption {
  const total = segments.reduce((s, x) => s + x.value, 0);
  return {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'item', ...tooltipBase, formatter: '{b}：{c}（{d}%）' },
    title: {
      text: String(total), subtext: centerTitle, left: 'center', top: '32%',
      textStyle: { color: CHART_INK, fontSize: 22, fontWeight: 600, fontFamily: MONO },
      subtextStyle: { color: AXIS, fontSize: 10 },
    },
    legend: { bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: AXIS, fontSize: 10 } },
    series: [{
      type: 'pie', radius: ['52%', '72%'], center: ['50%', '42%'],
      itemStyle: { borderWidth: 0 },
      label: { show: false },
      emphasis: { scaleSize: 6, itemStyle: { shadowBlur: 16, shadowColor: 'rgba(15,118,110,0.35)' } },
      data: segments.map((s) => ({ name: s.label, value: s.value, itemStyle: { color: s.color } })),
    }],
  };
}

/** 场次满员率横条：≥100% 红、≥70% 黄、其余青，末尾画一条 100% 虚线 */
export function createFillOption(fillRows: FillRow[]): EChartsCoreOption {
  return {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase,
      formatter: (params: unknown) => {
        const arr = params as Array<{ dataIndex: number }>;
        const row = fillRows[arr[0]?.dataIndex];
        return row ? `<b>${row.title}</b><br/>已报 ${row.used} / ${row.cap} 人 · ${row.pct}%` : '';
      },
    },
    grid: { left: 8, right: 44, top: 8, bottom: 8, containLabel: true },
    xAxis: { type: 'value', max: 100, show: false },
    yAxis: {
      type: 'category', inverse: true, data: fillRows.map((r) => r.title),
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: CHART_AXIS, fontSize: 10, width: 108, overflow: 'truncate' },
    },
    series: [{
      type: 'bar', barWidth: 12, data: fillRows.map((r) => r.pct),
      showBackground: true, backgroundStyle: { color: CHART_SURFACE, borderRadius: 6 },
      itemStyle: {
        borderRadius: 6,
        color: (p: { dataIndex?: number }) => {
          const pct = fillRows[p.dataIndex ?? 0]?.pct ?? 0;
          const [c1, c2] = pct >= 100 ? ['#BE123C', '#F1CFD6'] : pct >= 70 ? ['#A16207', '#DEC79A'] : ['#0F766E', '#A3C8C2'];
          return new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: c1 }, { offset: 1, color: c2 }]);
        },
      },
      label: { show: true, position: 'right', color: AXIS, fontSize: 10, fontFamily: MONO, formatter: '{c}%' },
      markLine: {
        silent: true, symbol: 'none',
        lineStyle: { color: '#E11D48', type: 'dashed', width: 1, opacity: 0.5 },
        label: { show: false }, data: [{ xAxis: 100 }],
      },
    }],
  };
}

/** 报名热力：星期 × 小时 */
export function createHeatmapOption(heatmap: HeatmapData): EChartsCoreOption {
  return {
    backgroundColor: 'transparent',
    tooltip: {
      position: 'top', ...tooltipBase,
      formatter: (p: unknown) => {
        const v = (p as { value: [number, number, number] }).value;
        return `${WEEKDAYS[v[1]]} ${String(v[0]).padStart(2, '0')}:00 · <b style="font-family:${MONO}">${v[2]}</b> 条报名`;
      },
    },
    grid: { left: 42, right: 12, top: 10, bottom: 46 },
    xAxis: {
      type: 'category', data: Array.from({ length: 24 }, (_, i) => `${i}时`),
      axisLabel: { color: AXIS, fontSize: 9, interval: 2, fontFamily: MONO },
      axisLine: { lineStyle: { color: GRID_LINE } }, axisTick: { show: false }, splitArea: { show: false },
    },
    yAxis: {
      type: 'category', data: WEEKDAYS,
      axisLabel: { color: AXIS, fontSize: 10 }, axisLine: { show: false }, axisTick: { show: false }, splitArea: { show: false },
    },
    visualMap: {
      min: 0, max: heatmap.max || 1, show: true, orient: 'horizontal', left: 'center', bottom: 0,
      itemWidth: 10, itemHeight: 70, textStyle: { color: AXIS, fontSize: 9 },
      inRange: { color: ['rgba(138,133,124,0.10)', 'rgba(161,98,7,0.22)', 'rgba(217,139,160,0.45)', 'rgba(217,139,160,0.72)', '#B03A5B'] },
    },
    series: [{
      type: 'heatmap', data: heatmap.data,
      itemStyle: { borderWidth: 0, borderRadius: 2 },
      emphasis: { itemStyle: { shadowBlur: 8, shadowColor: 'rgba(15,118,110,0.5)' } },
    }],
  };
}

/** 优惠券四态堆叠条（核销率看旁边的数字，这里只看绝对量分布） */
export function createCouponOption(stats: CouponStats): EChartsCoreOption {
  const parts = [
    { label: '未使用', value: stats.UNUSED, color: 'rgba(138,133,124,0.45)' },
    { label: '已使用', value: stats.USED, color: '#15803D' },
    { label: '已过期', value: stats.EXPIRED, color: '#A16207' },
    { label: '已作废', value: stats.REVOKED, color: '#B4515E' },
  ];
  return {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase },
    legend: { bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: AXIS, fontSize: 10 } },
    grid: { left: 8, right: 8, top: 8, bottom: 28, containLabel: true },
    xAxis: { type: 'value', show: false },
    yAxis: { type: 'category', data: [''], axisLabel: { show: false }, axisLine: { show: false }, axisTick: { show: false } },
    series: parts.map((p, i) => ({
      name: p.label, type: 'bar', stack: 'coupon', barWidth: 18, data: [p.value],
      itemStyle: { color: p.color, borderRadius: i === 0 ? [6, 0, 0, 6] : i === parts.length - 1 ? [0, 6, 6, 0] : 0 },
      label: { show: false },
    })),
  };
}
