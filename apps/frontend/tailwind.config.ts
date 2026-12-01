import type { Config } from 'tailwindcss';

/**
 * Brand palette mirrors the gold accent used in the site footer/header
 * (bir-manat-experience). Keep these values in sync with `--footer-accent`
 * in src/styles/main.css.
 */
export default {
  content: ['./*.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#d4af37',
          hover: '#e7c766',
          deep: '#a17c2a',
        },
      },
      keyframes: {
        'attention-glow': {
          '0%, 100%': { boxShadow: '0 0 0 0 rgb(212 175 55 / 0)' },
          '50%': { boxShadow: '0 0 10px 4px rgb(212 175 55 / 0.8)' },
        },
      },
      animation: {
        'attention-glow': 'attention-glow 1.6s ease-in-out infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
