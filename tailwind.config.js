/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        canvas: '#101113',
        surface: '#17191b',
        raised: '#212427',
        line: '#2a2d31',
        'line-strong': '#3b4147',
        dark: {
          50: '#f4f6f7', 100: '#edf0f2', 200: '#d0d5d9', 300: '#b6bec5',
          400: '#8b949e', 500: '#68717a', 600: '#444c53', 700: '#2a2d31',
          800: '#17191b', 900: '#101113', 950: '#0c0d0f',
        },
        ink: '#edf0f2',
        muted: '#a6adb5',
        subtle: '#8b949e',
        accent: { DEFAULT: '#5ee0b5', hover: '#8beaca', dim: '#3bab87' },
        success: '#73d5a0', warning: '#e8ba72', danger: '#f38b8b', info: '#91b9eb',
      },
      fontFamily: {
        sans: ['IBM Plex Sans', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['IBM Plex Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontSize: {
        label: ['0.75rem', { lineHeight: '1rem' }],
        meta: ['0.8125rem', { lineHeight: '1.25rem' }],
        body: ['0.875rem', { lineHeight: '1.375rem' }],
        title: ['1rem', { lineHeight: '1.5rem' }],
        page: ['1.75rem', { lineHeight: '2.25rem' }],
        metric: ['2rem', { lineHeight: '2.5rem' }],
      },
      borderRadius: { chip: '4px', control: '8px', card: '12px', modal: '16px' },
      boxShadow: {
        btn: 'inset 0 1px 0 rgba(255,255,255,0.08)',
        'ring-accent': '0 0 0 3px rgba(94,224,181,0.14)',
      },
    },
  },
  plugins: [],
};
