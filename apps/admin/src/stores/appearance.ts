import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';

export type ThemeName = 'paper' | 'azure';
export type ModeName = 'light' | 'dark' | 'system';

const THEME_KEY = 'catpaw.admin.theme';
const MODE_KEY = 'catpaw.admin.mode';

export const THEMES: { value: ThemeName; label: string; short: string; hint: string }[] = [
  { value: 'paper', label: '纸质影棚', short: '纸质', hint: '暖纸面 · 衬线标题 · 陶土红' },
  { value: 'azure', label: '编辑蓝', short: '蓝调', hint: '冷纸面 · 蓝色强调 · 更冷静' },
];

export const MODES: { value: ModeName; label: string }[] = [
  { value: 'light', label: '日间' },
  { value: 'dark', label: '夜间' },
  { value: 'system', label: '跟随系统' },
];

function readStored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    /* 隐私模式下 localStorage 可能抛错，退回默认值 */
  }
  return fallback;
}

const query = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const systemDark = ref(Boolean(query?.matches));

if (query) {
  const onChange = (e: MediaQueryListEvent) => {
    systemDark.value = e.matches;
  };
  // Safari 14 之前只有 addListener
  if (typeof query.addEventListener === 'function') query.addEventListener('change', onChange);
  else query.addListener(onChange);
}

export const useAppearance = defineStore('appearance', () => {
  const theme = ref<ThemeName>(readStored<ThemeName>(THEME_KEY, 'paper', ['paper', 'azure']));
  const mode = ref<ModeName>(readStored<ModeName>(MODE_KEY, 'light', ['light', 'dark', 'system']));

  /** system 模式下实际采用的明暗 */
  const resolvedMode = computed<'light' | 'dark'>(() => {
    if (mode.value === 'system') return systemDark.value ? 'dark' : 'light';
    return mode.value;
  });

  /** 首次绘制前也调用一次（index.html 有等价的极简版本，避免闪白） */
  function apply() {
    const root = document.documentElement;
    root.dataset.theme = theme.value;
    root.dataset.mode = resolvedMode.value;
    root.classList.toggle('dark', resolvedMode.value === 'dark');
    root.style.colorScheme = resolvedMode.value;
  }

  function setTheme(next: ThemeName) {
    theme.value = next;
  }

  function setMode(next: ModeName) {
    mode.value = next;
  }

  /** 日/夜一键切换：system 下按当前结果反向切 */
  function toggleMode() {
    mode.value = resolvedMode.value === 'dark' ? 'light' : 'dark';
  }

  watch([theme, mode, resolvedMode], () => {
    apply();
    try {
      localStorage.setItem(THEME_KEY, theme.value);
      localStorage.setItem(MODE_KEY, mode.value);
    } catch {
      /* 存不了就算了，不影响当前会话 */
    }
  });

  apply();

  return { theme, mode, resolvedMode, setTheme, setMode, toggleMode, apply, THEMES, MODES };
});
