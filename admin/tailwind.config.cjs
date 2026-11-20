/**
 * Tailwind 配置 —— 只为 shadcn 设计语言提供工具类与 token 出口。
 *
 * 关键取舍：corePlugins.preflight = false。
 * Element Plus 自带完整的重置样式；Tailwind 的 preflight 会把
 * h1~h6 字号、button 背景、input 边框等全部抹平，导致 68 个页面里
 * 的 EP 组件集体走形。关掉它，只保留 utilities。
 *
 * 颜色一律走 HSL 通道 + CSS 变量，和 shadcn 的约定一致：
 * 这样 `bg-primary/90` 这种透明度写法也能生效。
 */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{vue,ts,js}'],
  corePlugins: {
    preflight: false,
  },
  theme: {
    extend: {
      colors: {
        border: 'hsl(var(--border) / <alpha-value>)',
        input: 'hsl(var(--input) / <alpha-value>)',
        ring: 'hsl(var(--ring) / <alpha-value>)',
        background: 'hsl(var(--background) / <alpha-value>)',
        foreground: 'hsl(var(--foreground) / <alpha-value>)',
        primary: {
          DEFAULT: 'hsl(var(--primary) / <alpha-value>)',
          foreground: 'hsl(var(--primary-foreground) / <alpha-value>)',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary) / <alpha-value>)',
          foreground: 'hsl(var(--secondary-foreground) / <alpha-value>)',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive) / <alpha-value>)',
          foreground: 'hsl(var(--destructive-foreground) / <alpha-value>)',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted) / <alpha-value>)',
          foreground: 'hsl(var(--muted-foreground) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent) / <alpha-value>)',
          foreground: 'hsl(var(--accent-foreground) / <alpha-value>)',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover) / <alpha-value>)',
          foreground: 'hsl(var(--popover-foreground) / <alpha-value>)',
        },
        card: {
          DEFAULT: 'hsl(var(--card) / <alpha-value>)',
          foreground: 'hsl(var(--card-foreground) / <alpha-value>)',
        },
        /* 品牌绿保留为独立色阶，供侧栏选中态、价格等场景直接引用 */
        brand: {
          900: 'var(--green-900)',
          800: 'var(--green-800)',
          700: 'var(--green-700)',
          500: 'var(--green-500)',
          300: 'var(--green-300)',
          100: 'var(--green-100)',
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
        serif: ['var(--font-serif)'],
      },
      boxShadow: {
        /* shadcn 的层次靠 1px 描边，不靠阴影；仅浮层保留极轻的投影 */
        xs: '0 1px 2px 0 rgb(0 0 0 / 0.04)',
        pop: '0 8px 24px -6px rgb(24 24 27 / 0.12), 0 2px 6px -2px rgb(24 24 27 / 0.06)',
      },
    },
  },
  plugins: [],
}
