/**
 * PC 优先布局，但断点与前台共用同一套 token。
 *
 * ⚠️ 色板必须与前台 web/tailwind.config.cjs 保持一致：
 * 后台页面里用了 bg-brand / text-brand / bg-gold 等语义色，
 * 若这里没定义对应颜色，Tailwind 不会生成任何 CSS，
 * 按钮会退化成「无背景 + 白字」＝白底白字，完全看不见。
 *
 * 主题化之后这里不再写色值：所有颜色都指向 tokens.css 的 CSS 变量，
 * 于是 `bg-surface` `text-ink` `border-line` `bg-slate-100` 这些类名
 * 会自动跟随 data-theme / data-mode 变化，页面里不需要写两套样式。
 */
const v = (name) => `var(${name})`;

module.exports = {
  darkMode: ['class', '[data-mode="dark"]'],
  content: ['./index.html', './src/**/*.{vue,ts}'],
  theme: {
    extend: {
      screens: { sm: '640px', md: '768px', lg: '1024px', xl: '1280px', '2xl': '1536px' },
      colors: {
        // 语义层：优先用这些
        bg: v('--bg'),
        surface: {
          DEFAULT: v('--surface'),
          2: v('--surface-2'),
          3: v('--surface-3'),
          sunken: v('--surface-sunken'),
        },
        ink: { DEFAULT: v('--fg'), 2: v('--fg-2'), 3: v('--fg-3'), 4: v('--fg-4'), 5: v('--fg-5') },
        line: { DEFAULT: v('--line'), 2: v('--line-2'), strong: v('--line-strong') },
        solid: { DEFAULT: v('--solid'), hover: v('--solid-hover'), fg: v('--solid-fg') },
        brand: {
          DEFAULT: v('--accent'),
          soft: v('--accent-ink'),
          50: v('--accent-soft'),
          100: v('--accent-soft'),
        },
        gold: { DEFAULT: v('--warn-2'), soft: v('--warn-soft') },
        ok: { DEFAULT: v('--ok'), 2: v('--ok-2'), soft: v('--ok-soft'), line: v('--ok-line') },
        warn: { DEFAULT: v('--warn'), 2: v('--warn-2'), soft: v('--warn-soft'), line: v('--warn-line') },
        danger: { DEFAULT: v('--danger'), 2: v('--danger-2'), soft: v('--danger-soft'), line: v('--danger-line') },
        info: { DEFAULT: v('--info'), soft: v('--info-soft'), line: v('--info-line') },
        // 兼容旧类名
        paper: v('--bg'),
        // 暖灰阶：整条色阶指向变量，深色模式下反转，页面零改动
        slate: {
          50: v('--grey-50'),
          100: v('--grey-100'),
          200: v('--grey-200'),
          300: v('--grey-300'),
          400: v('--grey-400'),
          500: v('--grey-500'),
          600: v('--grey-600'),
          700: v('--grey-700'),
          800: v('--grey-800'),
          900: v('--grey-900'),
          950: v('--grey-950'),
        },
        // KOL 侧沿用的 blue / indigo：映射到同一套中性阶，不再出现两套主色
        blue: {
          50: v('--grey-50'),
          100: v('--grey-100'),
          200: v('--grey-200'),
          300: v('--grey-300'),
          400: v('--grey-400'),
          500: v('--grey-500'),
          600: v('--grey-800'),
          700: v('--grey-900'),
          800: v('--grey-950'),
          900: v('--grey-950'),
        },
        indigo: {
          50: v('--grey-50'),
          100: v('--grey-100'),
          200: v('--grey-200'),
          300: v('--grey-300'),
          400: v('--grey-400'),
          500: v('--grey-500'),
          600: v('--grey-700'),
          700: v('--grey-800'),
          800: v('--grey-900'),
          900: v('--grey-950'),
        },
      },
      fontFamily: {
        sans: [
          '"PingFang SC"',
          '"HarmonyOS Sans SC"',
          '"Noto Sans SC"',
          '"Microsoft YaHei"',
          'system-ui',
          'sans-serif',
        ],
        serif: ['"Noto Serif SC"', 'Georgia', '"Songti SC"', 'serif'],
        mono: ['ui-monospace', '"SF Mono"', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: v('--shadow-card'),
        float: v('--shadow-pop'),
        e1: v('--elev-1'),
        e2: v('--elev-2'),
        e3: v('--elev-3'),
        e4: v('--elev-4'),
      },
    },
  },
  plugins: [],
};
