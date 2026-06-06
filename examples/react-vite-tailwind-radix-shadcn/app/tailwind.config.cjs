/** @type {import('tailwindcss').Config} */
// Pure Tailwind v3 — 100% JavaScript, no Oxide/lightningcss native binaries, so
// the whole JIT PostCSS pipeline runs on-device in the engine. `content` tells
// the JIT which files to scan for class names (it emits only what's used).
//
// Two palettes coexist here, on purpose, to power the three showcase sections:
//   • the built-in palette (slate / indigo / teal / violet) — used by the page
//     layout, the 10 pure-Tailwind components, and the 10 Radix components;
//   • the shadcn DESIGN TOKENS below (`hsl(var(--token))`) — used only by the 3
//     shadcn/ui components, whose dark values live in src/index.css `:root`.
// CommonJS (`.cjs`) because package.json is `type: module`; postcss.config.js
// points Tailwind at this file explicitly.
module.exports = {
  content: ["/app/index.html", "/app/src/**/*.{js,jsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', "system-ui", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "monospace"],
      },
      // shadcn/ui design tokens → CSS variables (resolved in src/index.css).
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: { DEFAULT: "hsl(var(--primary))", foreground: "hsl(var(--primary-foreground))" },
        secondary: { DEFAULT: "hsl(var(--secondary))", foreground: "hsl(var(--secondary-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        popover: { DEFAULT: "hsl(var(--popover))", foreground: "hsl(var(--popover-foreground))" },
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "fade-up": { from: { opacity: "0", transform: "translateY(10px)" }, to: { opacity: "1", transform: "translateY(0)" } },
        // Radix Accordion drives these via --radix-accordion-content-height.
        "accordion-down": { from: { height: "0" }, to: { height: "var(--radix-accordion-content-height)" } },
        "accordion-up": { from: { height: "var(--radix-accordion-content-height)" }, to: { height: "0" } },
        // Lightweight enter for Radix overlays/popovers (no tailwindcss-animate dep).
        "pop-in": { from: { opacity: "0", transform: "scale(0.96)" }, to: { opacity: "1", transform: "scale(1)" } },
      },
      animation: {
        "fade-up": "fade-up 0.5s ease-out both",
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "pop-in": "pop-in 0.12s ease-out",
      },
    },
  },
  plugins: [],
};
