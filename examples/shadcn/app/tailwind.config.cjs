/** @type {import('tailwindcss').Config} */
// Pure Tailwind v3 — no shadcn token indirection. The app styles itself straight
// from Tailwind's built-in palette (slate / indigo / teal / violet) plus the one
// custom animation below. `content` tells the JIT engine which files to scan for
// class names (it emits only what's used). CommonJS (`.cjs`) because package.json
// is `type: module`; postcss.config.js points Tailwind at this file explicitly.
module.exports = {
  content: ["/app/index.html", "/app/src/**/*.{js,jsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', "system-ui", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "monospace"],
      },
      keyframes: {
        "fade-up": { from: { opacity: "0", transform: "translateY(10px)" }, to: { opacity: "1", transform: "translateY(0)" } },
      },
      animation: {
        "fade-up": "fade-up 0.5s ease-out both",
      },
    },
  },
  plugins: [],
};
