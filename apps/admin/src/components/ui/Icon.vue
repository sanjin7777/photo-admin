<script setup lang="ts">
/**
 * 内联图标集（无外部依赖，离线可用）。
 *
 * 为什么不用 emoji / 字符：`☰` `⇄` 在不同系统里字形差异大，也没有稳定的
 * 可访问名与对齐基线。这里统一 24 格线性图标，stroke 跟随 currentColor，
 * 尺寸只影响渲染，不改变视觉重量。
 */
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{ name: string; size?: number | string; strokeWidth?: number }>(),
  { size: 16, strokeWidth: 1.6 },
);

const ICONS: Record<string, string> = {
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6"/>',
  gauge: '<path d="M12 13.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z"/><path d="m13.7 10.4 3.4-3.4"/><path d="M20.4 15.4a9 9 0 1 0-16.8 0"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2.2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
  user: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c0-3.9 3.4-6 7.5-6s7.5 2.1 7.5 6"/>',
  users:
    '<circle cx="9.5" cy="8" r="3.3"/><path d="M3 20c0-3.3 2.9-5.3 6.5-5.3S16 16.7 16 20"/><path d="M17 5.2a3.4 3.4 0 0 1 0 6.6"/><path d="M18.2 14.4c1.9.6 3 2.1 3 4.1"/>',
  image:
    '<rect x="3" y="4" width="18" height="16" rx="2.2"/><circle cx="9" cy="9.4" r="1.5"/><path d="m20.5 15.5-4.6-4.6L6 20"/>',
  ticket:
    '<path d="M3 9.2V7.5A2 2 0 0 1 5 5.5h14a2 2 0 0 1 2 2v1.7a2.4 2.4 0 0 0 0 5.6v1.7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1.7a2.4 2.4 0 0 0 0-5.6Z"/><path d="M13 5.5v13"/>',
  vote: '<rect x="3" y="3" width="18" height="18" rx="2.4"/><path d="m8 12.2 2.8 2.8L16 9"/>',
  key: '<circle cx="8" cy="15" r="3.8"/><path d="m10.8 12.2 8.2-8.2"/><path d="m16.4 4.6 2.2 2.2"/><path d="m14.2 6.8 2.2 2.2"/>',
  percent:
    '<circle cx="8" cy="8" r="2.2"/><circle cx="16" cy="16" r="2.2"/><path d="M18.5 5.5 5.5 18.5"/>',
  wallet:
    '<rect x="3" y="6" width="18" height="14" rx="2.2"/><path d="M3 10.5h18"/><circle cx="16.2" cy="15.2" r="1.1"/>',
  shield: '<path d="M12 3.2 5 6v5.8c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9V6l-7-2.8Z"/>',
  briefcase:
    '<rect x="3" y="7.2" width="18" height="13" rx="2.2"/><path d="M9 7.2V5.6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.6"/><path d="M3 12.5h18"/>',
  chart: '<path d="M4.5 20V11M9.5 20V4.5M14.5 20v-6.5M19.5 20V8"/><path d="M3 20.5h18"/>',
  file: '<path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5Z"/><path d="M14 3.5v5h5"/>',
  template:
    '<rect x="3" y="3.5" width="18" height="17" rx="2.2"/><path d="M3 9.5h18M9 20.5V9.5"/>',
  building:
    '<rect x="4.5" y="3" width="15" height="18" rx="1.8"/><path d="M9 7h1.6M13.4 7H15M9 11h1.6M13.4 11H15M9 15h1.6M13.4 15H15"/>',
  star: '<path d="m12 4 2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8L12 4Z"/>',
  banknote:
    '<rect x="3" y="6" width="18" height="12" rx="2.2"/><circle cx="12" cy="12" r="2.5"/><path d="M6.5 12h.01M17.5 12h.01"/>',
  handshake: '<path d="m3 11.5 4-4 5 5 5-5 4 4"/><path d="m3 11.5 5 5 4-4 4 4 5-5"/>',
  list: '<path d="M8.5 6.5h12M8.5 12h12M8.5 17.5h12"/><path d="M3.8 6.5h.01M3.8 12h.01M3.8 17.5h.01"/>',
  folder:
    '<path d="M3 7.5a2 2 0 0 1 2-2h3.8l2 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  edit: '<path d="M4 20h4L19.2 8.8a2.6 2.6 0 0 0-3.6-3.6L4 16.4V20Z"/><path d="m14.6 6.2 3.6 3.6"/>',
  download: '<path d="M12 3.5v10.5"/><path d="m7.2 9.8 4.8 4.8 4.8-4.8"/><path d="M4 19.5h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  logout:
    '<path d="M15 4.5h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-3"/><path d="m9.5 8-4 4 4 4"/><path d="M5.5 12H15"/>',
  chevron: '<path d="m6 9.5 6 6 6-6"/>',
  rows: '<rect x="3" y="4.5" width="18" height="6" rx="1.8"/><rect x="3" y="13.5" width="18" height="6" rx="1.8"/>',
  camera:
    '<path d="M4 8.5h2.8l1.5-2.2h7.4l1.5 2.2H20a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19.5H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8.5Z"/><circle cx="12" cy="13.4" r="3.2"/>',
  search: '<circle cx="11" cy="11" r="6.8"/><path d="m20.2 20.2-4.4-4.4"/>',
  check: '<path d="M20 6.5 9.2 17.3l-5.2-5.2"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  dot: '<circle cx="12" cy="12" r="3"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-.6 4"/><path d="M20 5v6h-6"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.4M12 19v2.4M2.6 12h2.4M19 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7"/>',
  moon: '<path d="M20.4 14.2A8.6 8.6 0 0 1 9.8 3.6 8.7 8.7 0 1 0 20.4 14.2Z"/>',
  monitor: '<rect x="3" y="4.6" width="18" height="12.6" rx="2"/><path d="M9 21h6M12 17.2V21"/>',
  palette: '<path d="M12 3.4a8.6 8.6 0 1 0 0 17.2h1.7a2 2 0 0 0 0-4h-.9a1.5 1.5 0 0 1 0-3h3.4a3.6 3.6 0 0 0 3.6-3.6A6.5 6.5 0 0 0 12 3.4Z"/><circle cx="7.4" cy="11.6" r="1"/>',
};

const inner = computed(() => ICONS[props.name] ?? ICONS.dot);
const px = computed(() => (typeof props.size === 'number' ? `${props.size}px` : props.size));
</script>

<template>
  <svg
    :width="px"
    :height="px"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="shrink-0"
    aria-hidden="true"
    focusable="false"
    v-html="inner"
  />
</template>
