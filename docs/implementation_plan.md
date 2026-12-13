# 4 — Implementation Plan (for the implementing AI/developer)

> **STATUS:** Development started 2026-12-13 on the user's explicit instruction.
> Phase 0–1 complete (see as-built notes); Phases 2–5 in progress via the
> parent-orchestrated sub-agent workflow below.

Conventions for every phase: TypeScript + ESM; Fastify in Node repos; `pnpm`; Postgres
migrations as numbered SQL files run by `pnpm db:migrate`; secrets only in `.env`
(git-ignored); run the phase's verification steps before moving on; update repo README +
this plan's "as-built notes" when reality deviates from `design.md`.

## Phase 0 — Environment setup (local, no Docker)

- [ ] Postgres: already installed (Postgres.app 19, running) — skip Homebrew install;
      just confirm `pg_isready`/connection. Java: Temurin 25 LTS already installed —
      verify the pinned Keycloak version supports Java 25, else install JDK 21 alongside.
- [ ] Node via nvm: create `.nvmrc` (current LTS) in each Node repo; `nvm install/use`.
- [ ] Download pinned Keycloak 26.x tarball to `~/tools/` (outside git); record version,
      URL, date in `core-auth-server/README.md`. Set `JAVA_HOME` (`/usr/libexec/java_home`, or `-v 21` if JDK 21 was installed alongside).
- [ ] Create Postgres databases `keycloak`, `core`, `integrator`.
- **Gate:** `psql --version`, `java -version`, `node -v`, `kc.sh --version` all print sane versions.

## Phase 1 — `core-auth-server`: Keycloak realm & seed

- [ ] Author `realm/core-realm.json`: realm `core`, token lifespans (access 5 min PoC),
      refresh rotation ON; fixed clients `core-app`, `integrator-platform` (PKCE S256
      required, consent required for integrator, exact localhost redirect URIs),
      `core-admin-service`; client scopes per `design.md` §2 (API scopes + `offline_access`)
      with audience mapper (`aud=core-api`) and standard profile/email mappers.
- [ ] `run-keycloak.sh`: starts Keycloak with `--import-realm` + postgres settings (§12 of design).
- [ ] Seed script (`scripts/seed.ts` or `.mjs`): create demo users Alice/Bob via Admin API
      (bootstrap admin from env), ensure fixed-client secrets are set/rotated locally,
      print the secrets the operator must paste into resource-api/App B ``.env`` files.
      Idempotent: re-running must not duplicate users/clients.
- **Gate (curl smoke tests, record transcripts in auth README):**
  - `GET /.well-known/openid-configuration` 200, JWKS reachable.
  - Manual PKCE code flow for `integrator-platform` (curl with `code_verifier`) → tokens contain `email`, `sub`.
  - `client_credentials` for a throwaway service-account client → JWT contains custom claims.
  - Unselected-scope token request → `invalid_scope`; plain PKCE → rejected.
  - Verify Admin API paths used later: create client, get client-secret, disable client, delete user consent (design §5). **Update `design.md` §5 with verified paths.**

## Phase 2 — `core-resource-api`: APIs, JWT validation, data

- [ ] Fastify bootstrap: config (env-validated), `pg` pool, migrations for `core` DB
      (`design.md` §8.4), seed script (users mirror, profiles, accounts, transactions).
- [ ] JWT plugin: JWKS fetch, `iss`/`aud`/`exp` validation, claims → `request.actor`;
      `requireScopes(...)` preHandler; registry active-check middleware (§9 of design);
      uniform error shape (§7.5 of design).
- [ ] Routes: `GET /healthz`, `GET /api/v1/me|accounts|transactions`, `POST /api/v1/transactions`
      with per-user data isolation (T12).
- Exhaustive unit/integration tests via Fastify `inject` for scope guard + isolation.
- **Gate:** with a Phase-1 curl-minted token, `me/accounts/transactions` return Alice's
  data; insufficient scope → 403; garbage token → 401. (T1/T2/T12 partially proven here.)

## Phase 3 — `core-resource-api`: Core UI (login, apps, revocation, audit)

- [ ] Auth: `/auth/login|callback|logout`, session cookie (`core-app` client, PKCE).
- [ ] Pages: `/` dashboard, `/my-apps` list, `/my-apps/new` form with scope checkboxes
      (labels from design §2), `POST /my-apps` → Admin API create (§5) → one-time secret page;
      `/connected` list; revoke endpoints (UC-3 cascade, design §9); `/audit` list.
- [ ] Admin-token cache; failure path deletes/disables orphan Keycloak client on DB failure.
- **Gate:** Alice registers an accounts-only app in UI; secret shown once; revoking it
  disables the Keycloak client (verify via Admin API re-read + failed token request, T11).

## Phase 4 — `user-app-a`: Case 1 M2M client

- [ ] Config from env; token fetch/cache (`exp`-aware, refetch at 80% TTL);
      `POST /actions/fetch-accounts` → token → `GET /api/v1/accounts`; status page (`GET /`)
      showing client_id, token state, last result; `invalid_client`/`401` → disconnected UI.
- **Gate:** T1–T3 + T11 end-to-end with the Phase-3-registered app; T14 (fetch fresh token after expiry — shorten by waiting/revoke-and-observe per README note).

## Phase 5 — Case 2 delegation: picker + App B + installation registration

- [ ] Resource-api: `GET /connect/integrator` picker with server-side validation (§8.1)
      redirecting to Keycloak with selected scopes; record consent at installation time.
- [ ] Resource-api: `POST /api/v1/installations` per design §8.2 (JWT-derived scopes,
      replay guard decision documented, Admin API create, registry row, audit).
- [ ] App B: `/connect` (PKCE + pending-state table), `/auth/callback` (exchange →
      installation registration → encrypt/store → revoke bootstrap refresh), `/` state UI
      (Connect button), `/actions/call-accounts`, `/disconnect`; AES-256-GCM helper.
- [ ] Connected-apps cascade revoke (Phase 3 endpoint) wired to installations.
- **Gate:** T4–T10, T13 walkthrough passes; audit log shows installation acting for Alice;
  scope-escalation attempt (T8) demonstrably capped.

## Phase 6 — Hardening pass & demo readiness

- [ ] Run full test matrix (design §11) as scripted curl/inject checks; fix failures.
- [ ] Per-repo READMEs: purpose, env table, run commands, curl transcripts of key flows,
      known PoC simplifications (localhost http, picker-without-PAR, hardcoded claims,
      registry-check revocation vs production introspection/DPoP notes).
- [ ] Root runbook check: from stopped processes, follow design §12 to a working demo.
- **Gate:** acceptance script in `requirements.md` §1.6 passes 1–7 from a cold start.

## Phase 7 (stretch, only after Phase 6 gate) — Legacy contrast endpoint (UC-4)

- [ ] `POST /legacy/rpc/demo` API-key+HMAC in resource-api, `Deprecation: true` header,
      README paragraph contrasting security properties. Skip if time-boxed.

## As-built notes (implementer: fill in during development)

| Phase | Date | Versions used (Node/Keycloak/Postgres/Fastify) | Deviations from design.md & why |
|---|---|---|---|
| 0 | 2026-12-13 | Node v26.15.0 (nvm path, pnpm 10.34.10), Postgres 19 (Postgres.app), Temurin Java 25.0.5.1, Keycloak 26.8.2 (latest stable 26.x; SHA256 in core-auth-server README) | Java 25 works with KC 26.8.2 (`kc.sh --version` OK) — no JDK 21 needed. DBs `keycloak`/`core`/`integrator` created. |
| 1 | 2026-12-13 | Keycloak 26.8.2 on Java 25 | Deviations verified in smoke tests, recorded in `design.md` §5: `--import-realm` did not import on start-dev (seed creates realm via Admin API from same JSON; two import-only fields omitted); dynamic-client credential supplied in create payload (`secret` field) + fetch via client-secret endpoint works; hardcoded-claim provider id is `oidc-hardcoded-claim-mapper`; audience via hardcoded `aud` claim mapper (audience-resolver provider not found on clients); consent delete path takes clientId string, not UUID; offline-token issuance additionally requires granting demo users the realm role `offline_access` (seed does this; Keycloak source-verified gate); `run-keycloak.sh` pins `--hostname=http://localhost:8080`. Smoke-verified: discovery/JWKS 200, PKCE S256 code flow (login+consent→code→tokens with email/aud/scope/refresh/id), plain-PKCE authorize rejected, dynamic-client hardcoded claims present, unselected scope → `invalid_scope`, disable → `invalid_client`. |
| 2 | 2026-12-13 | Fastify 5, jose, pg | Built by worker; parent re-verified (build + 19 inject/live-KC tests). Live-KC fixes folded into seed (admin-service kc-admin-api default scope + realm-admin role; master-token Phase 1 smoke tests had masked this). |
| 3 | 2026-12-13 | Fastify 5, @fastify/cookie | Core UI (login, My Apps, Connected, Audit) built and verified in integration. One-time credential hand-off via 5-min in-memory map (documented PoC simplification). Session-signing bug (`signCookie` return shape) caught by worker tests. |
| 4 | 2026-12-13 | Fastify 5 | Built by worker; parent re-verified (9 tests). Integration fix: registered urlencoded body parser (browser button form returned 415 without it). |
| 5 | 2026-12-13 | Fastify 5, pg | Built by workers (picker + installations endpoint in core; PKCE flow + encrypted store in App B). Replay guard choice: existing active installation → 409, never re-issues credential. Parent/test suites: core 19 tests, App B 18 tests. |
| 6 | 2026-12-13 | — | Parent integration driver (37 checks, all pass, run twice incl. after full Keycloak restart + idempotent reseed): T1–T3, T5–T9, T11 live; T4 via B flow; T8 via core tests + DB scope assertion; T12 via core tests. KC 26.8.2 surprises fixed during integration: access tokens omit `sub` (seed stamps it via user-property mapper; core falls back to mirror-by-email), audience mapper must be access-token-only (ID-token audience overwrite broke Core login). Independent tester pass (2026-12-13): 46/46 repo tests re-run green; security review found one Medium bug — App B bootstrap-revoke sent the credential under the wrong form field (RFC 7009 expects `token`), silently no-opping — fixed + regression-asserted in tests, plus Low hardening (fail-closed login token verification, required nonce claim, no-store on installation response, loopback bind). Tester live-verified T3/T5/T6/T10/T13 against KC. Accepted PoC limitations (documented, localhost scope): no CSRF tokens (SameSite=Lax cookies; App B has no session), stateless signed session cookie without expiry, picker challenge shape unchecked (KC rejects malformed). Phase 7 (legacy endpoint) skipped — stretch only. Custom consent UI added after Phase 6 (Option 1 theme override, design §3.4): `core-consent` theme (parent `keycloak.v2`, overrides `login-oauth-grant.ftl`), staged by `run-keycloak.sh` into `$KC_HOME/themes`, realm `loginTheme` set in realm JSON + idempotently by seed; browser-verified accept (`code`+`state`) and cancel (`access_denied`), all CSS 200, badges live-checked. Seed also now auto-loads `../.env` (shell vars win) so demo passwords/client secrets follow the local env file, matching `run-keycloak.sh`. |

## Agent execution strategy (parent + parallel sub-agents) — REQUIRED

Development and testing **must** use a parent-agent-orchestrated, multi-agent workflow.
A single agent working strictly sequentially end-to-end is not the expected mode.

### Roles

| Role | Owns |
|---|---|
| **Parent / orchestrator agent** | Overall goal, phase gates, frozen contracts (`design.md` §7 API + §8 schemas), task decomposition, spawning/joining sub-agents, integration, end-to-end verification, commits, doc as-built updates. Only the parent merges sub-agent output into the tree and advances phases. |
| **Worker sub-agents** (parallel) | One bounded unit each: a single repo or a single phase slice (e.g. "Phase 2 resource-api JWT plugin", "Phase 4 user-app-a"). |
| **Tester / reviewer sub-agents** (parallel, read-mostly) | Per-repo unit tests, security review against the OAuth 2.1 checklist (`requirements.md` §1.5), and the Phase-6 test matrix (design §11) — run independently of the workers who wrote the code. |

### Parallelisation rules

1. **Disjoint ownership:** parallel workers must own disjoint directories (different repos,
   or disjoint subtrees) and disjoint databases. One writer per directory at a time; if two
   units need the same files, the parent serialises them or splits the tree first.
2. **Freeze contracts before fan-out:** the parent must freeze the relevant `design.md`
   contract (API paths/payloads, claim names, table schemas, env catalogue) before spawning
   parallel workers against it. Contract changes mid-flight go through the parent only.
3. **Sequential gates remain sequential** (parent-owned, not parallelisable):
   Phase 0 environment → Phase 1 Keycloak version/Admin-API verification (its results amend
   `design.md` §5) → Phase 2/3 core contracts → dependent client work → Phase 6 integrated demo.
4. **Known safe parallel blocks** (once their gates pass): Phase 4 (`user-app-a`) ∥
   Phase 5 App-B slices; per-repo test suites ∥ security review; README drafting per repo.
5. **Shared-resource limits:** sub-agents must not concurrently run DB migrations, Keycloak
   realm imports, or occupy the same ports (3000/3001/3002/8080). Integration runs are
   parent-owned and sequential.
6. **Reporting:** each worker returns: files changed, commands run + real output, gate/test
   results, deviations. The parent re-runs key verification itself before accepting — a
   worker's claim alone is not evidence. Parent commits per phase (rule 5 below).

### Testing split

- Workers: unit/integration tests inside their unit (Fastify `inject`, crypto round-trips).
- Tester sub-agents (parallel with integration prep): design §11 matrix T1–T14 mapped to
  owners — T1–T3/T11–T12/T14 for App A + resource-api, T4–T10/T13 for App B + picker +
  installation, plus negative/security cases (PKCE tamper, redirect mismatch, scope escalation).
- Parent: cold-start runbook pass + the `requirements.md` §1.6 demo script (acceptance gate).

## Definition of done (whole PoC)

- [ ] All 4 repos run locally with the documented commands; no Docker anywhere.
- [ ] `requirements.md` §1.6 demo passes fully, including both revocation paths.
- [ ] Each repo README lets a stranger run that piece; root `README.md` links stay accurate.
- [ ] No secrets in git (`git log -p | grep -i secret` spot-check; `.env` files untracked).
- [ ] Docs updated as-built (Admin API paths, Keycloak version, any ADR changes).

## Handover rules for the implementing model

1. Read `docs/README.md` → `requirements.md` → `architecture.md` → `design.md` → this file, in order.
2. Do not substitute Express/`oidc-provider`/Docker/SQLite — user decisions are recorded in ADR D1–D3.
3. Keep the four codebases separate; cross-repo communication only via HTTP APIs in `design.md` §7.
4. Never trust client-supplied scopes, `user_id`, or redirect URIs — server derives from JWT/registry.
5. Commit incrementally per phase in the parent repo; conventional messages (`phase1: …`).
6. If Keycloak's pinned version contradicts `design.md`, fix the docs in the same commit as the code.
7. Work via the parent + parallel sub-agent strategy above; never let two agents write the same directory concurrently, and never accept a sub-agent's result without parent re-verification.
