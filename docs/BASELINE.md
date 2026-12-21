# Baseline (2026-12-21, before Phase 0 changes; re-measured after tooling)

- `npm run typecheck`, `npm run build`: pass on the untouched code.
- Main JS chunk (`dist/client/assets/index-*.js`): 496.7 kB raw, 146.1 kB gzip (Vite) / 144.9 kB (zlib, used by `npm run size`).
- Lazy chunks already split: SettingsDialog 84 kB (24 gzip), AdminPanel 51 kB (13 gzip). CSS 108 kB (18 gzip).
- Budget file: `scripts/size-budget.json` (510 kB raw / 150 kB gzip now; target 180 kB gzip total stated in the plan, lower the budget as phases land).
- Tests before: none. After step 1: 3 sample tests (1 worker in workerd, 2 client) + 4 Playwright smoke runs (1440/390 x light/dark).
- oxlint on untouched code: 4 warnings, all fixed in code (no disables).
- `npm audit`: dev-only advisories in miniflare/sharp/undici/ws pulled by wrangler and the vitest plugin; nothing ships in the bundle.
