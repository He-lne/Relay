# Phase 10 audit findings (merged; fix list for F1-F7)

## A10 supply chain + A11 secrets (done, read-only)
- Git history (120 commits) and tracked tree: no real secret. 3 gitleaks hits are false positives (test VAPID pair in vitest.config.ts, RFC 8291 vector, a code line). No rotation needed unless the vitest VAPID pair was ever set in prod (it was generated separately).
- `npm audit --omit=dev`: 0 vulnerabilities. Full audit: 4 HIGH, one dev-only chain (ws -> miniflare -> wrangler / @cloudflare/vite-plugin). Fix: `npm audit fix`, or bump wrangler and @cloudflare/vite-plugin; then `npm run check`.
- Pin prod deps exactly: `npm i -E @sapphi-red/web-noise-suppressor@0.4.1 qrcode-generator@1.4.4 react@19.3.1 react-dom@19.3.1`; `npm prune`.
- Signatures: 147 verified. Install scripts only in dev tooling (esbuild, workerd, fsevents). Licences: prod 6 packages all MIT; dev has LGPL (sharp-libvips) and MPL-2.0 (lightningcss), not distributed.
- LOW: no CI/.github (optional workflow: `npm ci --ignore-scripts && npm run check && npm audit --omit=dev && npm audit signatures` + gitleaks pinned by SHA). Un-ignore `.dev.vars.example` (`!.dev.vars.example`). Add `.gitleaksignore`. README "Third party" section.
- INFO: wrangler.jsonc has the real D1 database_id (identifier, not a credential); workers.dev subdomain in README/relay.md/push.ts; author email in commit metadata. Do not zip the folder with .wrangler/ (local test DB).
- LOW: worker source map in dist/relay_chat (git-ignored, not served); worklet sourceMappingURL comment points at a missing map. Optional: build.sourcemap false for worker; strip comment.
- LOW: worker/index.ts:84, room.ts:643, room.ts:886, index.ts:284 log whole Error objects; log name only.
- Not run: trufflehog (optional), knip/depcheck.
