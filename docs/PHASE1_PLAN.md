# Phase 1 plan: Security core

Node: `N` = `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c`. Website only. Local commits only.

## Slices (independent files, parallel agents; each test-first)

A. **Login v2 (Argon2id).** `shared/crypto/kdf.ts`: Argon2id via `@noble/hashes` (pure JS, no WASM, CSP-friendly, audited; ~19 MiB, t=2, tuned ~300 ms) -> 64 bytes -> HKDF split into `authKey` (32) + `wrapKey` (32). Client loads it as its own lazy chunk. Worker: `GET /api/auth/salt?u=` returns per-user salt (unknown user -> HMAC-derived fake salt, no enumeration), `register`/`login` accept `authKey` (base64url, 32 B) not the password; server stores `v2$` HMAC-SHA256(serverPepper, authKey), constant-time compare, dummy compare for unknown users (PBKDF2 100k risks the 10 ms CPU limit, per cf-free-tier-auditor; authKey is already 256-bit). Migration 0011: `users.auth_version`, `users.kdf_salt`. Password-strength rules stay client side (entropy meter). Old plaintext-password path removed (data is wiped at first deploy, so no dual path).
B. **Key hierarchy.** `shared/crypto/keys.ts` + migration 0012 `user_keys` (identity X25519 + Ed25519 public keys, private keys AES-GCM-wrapped by `wrapKey`, per-device key rows, recovery-wrapped copy). Recovery key = 256-bit random shown once as 8 groups of base32 (no wordlist, smaller bundle). Safety-number screen (SHA-512 of both identity keys -> 60 digits + QR-free compare). Sender keys are Phase 2 (channels do not exist yet).
C. **Passkeys + TOTP.** WebAuthn register/assert (ES256, `none` attestation, user verification required), CBOR/COSE parse by hand (~150 lines), challenges in D1 with 5 min expiry, signature counter check. Passkeys are optional (second factor or primary); password + TOTP always work (DECISIONS: workers.dev hostname).
D. **Headers + CSP.** `public/_headers` and `worker/index.ts`: drop `style-src 'unsafe-inline'` (move inline `<style>`/style attrs; use `style-src-attr 'unsafe-inline'` only if React inline style props remain, documented), `require-trusted-types-for 'script'`, `trusted-types default`, `Permissions-Policy: display-capture=(self), camera=(self), microphone=(self)`, COEP `credentialless`. Test: header snapshot + Playwright runs with no CSP violations.
E. **Input layer + SQL guarantee.** `worker/schema.ts`: tiny schema validator (no dependency; smaller than valibot) rejecting unknown fields, capping size before parse; apply to auth/account/security routes now, remaining routes as touched. Semgrep rule `.semgrep/sql.yml` (non-literal `prepare(`/`exec(` arg fails), route fuzz test with SQL metacharacters, `npm run semgrep` in check if semgrep available.
F. **Uploads.** Dimension + decompression-bomb limits in `worker/media.ts` (PNG/JPEG/WebP header parse), `Content-Disposition` + `sandbox` CSP on media responses, EXIF strip client-side in `src/lib/media.ts`.

## Free-tier cost (Relay column)

Login: +1 request (salt fetch) per login, negligible. Passkey: 2 requests per assertion, 1 D1 write (counter). Keys: one write at register. No new DOs or bindings. Argon2id runs in the browser: zero Worker CPU (Worker only does one PBKDF2 100k on a 32 B key: well under 10 ms free CPU limit? 100k PBKDF2 is ~3-5 ms: keep, measure).

## Settings registry (OPTIONS_CATALOG section 1 Security)

Entries: session lifetime, idle sign-out, login alerts, key-change warning mode, require re-auth for sensitive actions, app-lock timer (existing). EN/AR/FR strings in same change.

## Gates

check + e2e, reviewers, security-auditor, penetration-tester, semgrep, differential-review, sharp-edges, supply-chain-risk-auditor (@noble/hashes), Wycheproof/known-answer tests for HKDF/AES-GCM/Argon2id vectors, property tests for derive/wrap round trip.

## Auditor fixes applied

No PBKDF2 on the Worker for v2; salt/challenge endpoints rate limited per IP, `Cache-Control: no-store`; expired challenges deleted in the same batched statement, no cron; static assets stay off the Worker.
