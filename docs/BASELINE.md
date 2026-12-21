# Baseline (2026-12-21, before Phase 0 changes; re-measured after tooling)

- `npm run typecheck`, `npm run build`: pass on the untouched code.
- Main JS chunk (`dist/client/assets/index-*.js`): 496.7 kB raw, 146.1 kB gzip (Vite) / 144.9 kB (zlib, used by `npm run size`).
- Lazy chunks already split: SettingsDialog 84 kB (24 gzip), AdminPanel 51 kB (13 gzip). CSS 108 kB (18 gzip).
- Budget file: `scripts/size-budget.json` (510 kB raw / 150 kB gzip now; target 180 kB gzip total stated in the plan, lower the budget as phases land).
- Tests before: none. After step 1: 3 sample tests (1 worker in workerd, 2 client) + 4 Playwright smoke runs (1440/390 x light/dark).
- oxlint on untouched code: 4 warnings, all fixed in code (no disables).
- `npm audit`: dev-only advisories in miniflare/sharp/undici/ws pulled by wrangler and the vitest plugin; nothing ships in the bundle.

## After Phase 0 steps 3-5 (2026-12-21)

- Main JS chunk: 449.0 kB raw, 131.1 kB gzip (zlib), down from 496.7 / 144.9 kB. Budget lowered to 460 kB raw / 135 kB gzip.
- New lazy chunks: CallScreen 13.7 kB (4.3 gzip), noiseNodes (noise-suppressor engines) 3.2 kB (1.8 gzip); AdminPanel 51.3 kB (12.8 gzip), SettingsDialog 84.8 kB (24.4 gzip) were already lazy. WASM files load only when a call or voice message uses AI noise suppression.
- Tests: client 21 (password, format, e2e crypto round trip, richText); Playwright smoke (8 runs: sign-in; sign up, DM, send, settings) at 1440 and 390 px, light and dark.
- Baseline screenshots (taken before the split) in `e2e/baseline/`; a normal run writes to `test-results/shots/`, `BASELINE=1 npm run e2e` refreshes the committed set.
- Splits: ChatPane 1829 -> 1516 lines (main function stays whole), ChatInfo 1164 -> 307, Composer 890 -> 770, SettingsDialog 1906 -> 242 (one file per tab), AdminPanel 1214 -> 125, Sidebar 928 -> 619, shared/types.ts -> shared/types/ (9 domain files + index).
