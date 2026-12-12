# 4 — Implementation Plan (for the implementing AI/developer)

> **STOP RULE:** Development starts only after the user explicitly approves proceeding.
> This document was written at the docs/scaffolding stage; the repo folders exist as
> skeletons (README/package.json/.env.example/src placeholder) with **no application logic**.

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
      print the secrets the operator must paste into resource-api/App B `<REDACTED:prompt-injection>` files.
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
| 0–6 | _pending approval_ | — | — |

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
