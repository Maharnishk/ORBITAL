/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        void: '#070B12',
        panel: '#0C1220',
        elevated: '#111A2B',
        border: '#1E2B3F',
        strong: '#54677F',
        primary: '#E8EEF6',
        secondary: '#93A5BC',
        phosphor: '#38BDF8',
        amber: '#E8B34B',
        coral: '#F0716A',
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'Inter', 'Geist', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', '"Geist Mono"', '"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};
