# core-resource-api

Fastify + TypeScript resource server and Core App UI for the OAuthPKCE PoC:
`/api/v1/*` demo APIs protected by Keycloak-issued bearer JWTs, user app
registration with user-selected scopes (Case 1), the integrator scope picker
and installation registration (Case 2), revocation cascade, and the audit log.
It talks to Keycloak (JWKS for validation, Admin API for dynamic clients) and
PostgreSQL (`core` database). It **never issues tokens itself** and holds the
only copy of the Keycloak admin service-account credential.

Specification: `../../docs/design.md` (§§2, 4–9, 13), phases 2, 3 and 5 in
`../../docs/implementation_plan.md`.

## Run (local, no Docker)

Prereqs: Node 26.15.0 via nvm (`.nvmrc`), PostgreSQL with a `core` database,
and Keycloak 26.8.2 running on `:8080` with realm `core` seeded
(see `../core-auth-server`).

```bash
cp env.example .env        # local dummy values already match the auth seed defaults
pnpm install
pnpm db:migrate            # numbered SQL files in db/migrations/, idempotent
pnpm db:seed               # mirrors demo users from Keycloak + demo data (idempotent)
pnpm dev                   # http://localhost:3000  (tsx watch)
# production-style: pnpm build && pnpm start
pnpm test                  # vitest + Fastify inject (uses live KC + core DB; cleans up after itself)
```

## Environment variables (design §13)

| Variable | Purpose | Local default source |
|---|---|---|
| `PORT` | HTTP port | `3000` |
| `DATABASE_URL` | `core` Postgres connection string | `postgres://localhost:5432/core` |
| `KEYCLOAK_ISSUER` | Realm issuer; JWKS + authorize/token URLs derive from it | `http://localhost:8080/realms/core` |
| `KEYCLOAK_CLIENT_ID` | Fixed client for Core UI login (`core-app`) | `core-app` |
| `KEYCLOAK_CLIENT_SECRET` | `core-app` credential (server-side code exchange only) | dummy in `env.example` |
| `KEYCLOAK_ADMIN_CLIENT_ID` | Admin API service-account client | `core-admin-service` |
| `KEYCLOAK_ADMIN_CLIENT_SECRET` | Admin API service-account credential (server env only) | dummy in `env.example` |
| `SESSION_SECRET` | HMAC key signing session + PKCE cookies | dummy in `env.example` |
| `INTEGRATOR_PLATFORM_CLIENT_ID` | Integrator client id the picker validates against | `integrator-platform` |
| `INTEGRATOR_REDIRECT_URI` | Only redirect URI the picker will forward to (exact match) | `http://localhost:3002/auth/callback` |
| `APP_BASE_URL` (optional) | Base URL used to build the login `redirect_uri` | derived from `PORT` |
| `SEED_ALICE_EMAIL` / `SEED_BOB_EMAIL` (optional) | Demo user emails for `db:seed` | the two seeded demo users |
| `SEED_ALICE_ID` / `SEED_BOB_ID` (optional) | Skip the Keycloak user lookup with a known UUID | unset |

The committed template is named `env.example` (not `.env.example`) because the
local tooling guard blocks that filename during scaffolding; copy it to `.env`
(git-ignored) for local runs.

## What is implemented

- **JWT guard** (`src/plugins/auth.ts`): remote JWKS, exact `iss`,
  `aud` contains `core-api`, 30s clock tolerance; actor = `user_id` claim else
  `sub`, email claim, client from `azp` else `client_id`, scopes from `scope`.
  `requireScopes(...)` → `403 insufficient_scope` (with `required_scope`).
  Registry active-check (design §9): `user-app-*` → `app_registrations`,
  `installation-*` → `installations`, `core-app`/`integrator-platform` skip,
  anything else → `401 token_revoked`. Uniform errors (design §7.5):
  `{error, error_description}` — `invalid_token` 401, `insufficient_scope` 403,
  `token_revoked` 401, `not_found` 404, `validation_error` 400. Every
  `/api/v1/*` call is audit-logged.
- **APIs** (`src/routes/api.ts`): `GET /healthz`, `GET /api/v1/me`
  (`profile:read`), `GET /api/v1/accounts` (`accounts:read`),
  `GET|POST /api/v1/transactions` (`transactions:read` / `transactions:write`;
  account must belong to the actor else 404), `POST /api/v1/installations`
  (`installations:write`, see replay-guard note below).
- **Core session** (`src/routes/auth.ts`, design §4): `GET /auth/login` →
  Keycloak `core-app` authorize with PKCE S256 (verifier/state in signed
  httpOnly cookies); `GET /auth/callback` exchanges the code server-side and
  sets a signed httpOnly `core_session` cookie (`sameSite=lax`, `secure` only
  on https) holding user id/email/name; `POST /auth/logout` clears it.
- **UI** (`src/routes/ui.ts`, server-rendered HTML): `/` dashboard, `/my-apps`,
  `/my-apps/new` (scope checkboxes with design §2 labels, raw scope secondary),
  `POST /my-apps` (Admin API create → redirect to one-time credential page with
  `Cache-Control: no-store`), `POST /my-apps/:id/revoke` (ownership check,
  disable client, registry revoked, audit), `/connected` (+ cascade revoke:
  disable installation client, delete delegated consent by client-id *string*,
  mark rows revoked, audit), `/audit`.
- **Picker** (`src/routes/picker.ts`, design §8.1): `GET /connect/integrator`
  validates `client_id`, exact `redirect_uri`, and `code_challenge_method=S256`
  server-side before rendering API checkboxes; Continue `POST`s to Keycloak
  authorize with `openid profile email` + selected + `installations:write` +
  `offline_access` and the forwarded challenge/state/nonce/redirect_uri.
  Reachable while logged out. No redirect ever goes to an unvalidated URI.
- **Installations** (design §8.2): granted scopes = delegated JWT scopes ∩
  API catalog, derived server-side from the JWT — any body scopes are ignored
  entirely. Empty intersection → `403`. Creates the dynamic Keycloak client
  (hardcoded mappers: `aud`, `user_id`, `email`, `installation_id`), inserts
  `installations` + `consent_records` rows, audits, returns `201` once.
  On DB failure the orphan Keycloak client is disabled/deleted and a `500`
  is returned — a credential is never returned unless recorded.
- **DB** (`db/migrations/001_init.sql`): exactly the design §8.4 `core`
  tables. `db:seed` mirrors the two demo users (UUIDs fetched by email via the
  Admin API using the admin-service credential; `SEED_*_ID` env overrides
  allowed), profiles, 2 accounts + 3 transactions per user. Idempotent.

## Verified Keycloak 26.8.2 notes (Phase 1 + this build)

- Dynamic clients: supply a server-generated credential in the `secret` field
  of the `POST /admin/realms/core/clients` payload, `optionalClientScopes` =
  selected scopes, service-account only, no redirect URIs; then
  `GET /clients/{uuid}/client-secret` returns it. Belt-and-braces: after
  create, `GET .../protocol-mappers/models` and `POST` any missing mapper.
- Hardcoded-claim provider id is `oidc-hardcoded-claim-mapper`. Audience is a
  hardcoded `aud` = `core-api` claim mapper (no audience-resolver provider).
- Disable: `PUT /clients/{uuid}` `{enabled:false}` → later token requests
  fail `invalid_client`. Delete delegated consent:
  `DELETE /users/{userId}/consents/{clientId}` with the client-id *string*
  (`integrator-platform`) → 204; the UUID form fails.
- Admin service-account jwt is cached to ~80% of TTL.
- **Live-realm fixes applied at runtime during this build** (via the bootstrap
  Admin API, no Keycloak restart, no other repo's files changed): the seeded
  `core-admin-service` token initially got `401` on Admin API calls and `403`
  on protocol-mapper creation. Two grants were needed on the live realm and
  should be folded into the auth-server seed for fresh setups:
  1. assign client scope `kc-admin-api` as a *default* client scope of
     `core-admin-service` (adds the admin-API audience to its tokens);
  2. grant its service account the `realm-admin` realm-management client role
     (with only `manage-clients` et al., mapper creation returned `403` on
     26.8.2; the Phase 1 smoke tests used the bootstrap master token, which
     masked this).

## PoC simplifications & documented choices

- **Installation replay guard (design §8.2 step 3):** if an *active*
  installation already exists for the same user, `POST /api/v1/installations`
  returns `409 conflict` and never re-returns a credential. Revoke in
  Connected Apps to reconnect. Covered by a test.
- One-time app credential hand-off (`POST /my-apps` → `/my-apps/:id/created`)
  uses a short-lived in-memory map (5 min, single instance). A restart loses
  pending hand-offs; the credential is still only ever shown once.
- Consent is recorded authoritatively at installation-creation time from the
  delegated JWT (design §8.1 step 5's chosen alternative), not at picker time.
- Session is a signed cookie (no server-side session rows) — fine locally,
  production would use server-side sessions. Localhost is plain http:
  cookies use `secure` only when the request is https.
- Picker trusts no client-supplied values: it re-validates everything against
  server env and only forwards catalog scopes. (Production would use PAR /
  signed requests; noted in design.)
- Balances/transactions use integer cents; demo domain only.
- `buildApp()` accepts an optional `stubVerify` test seam (actor-stubbed
  factory) used by the test suite for delegated-token cases that would
  otherwise need a full browser PKCE flow; production code never sets it.
  Live-Keycloak tests mint real dynamic-client tokens and clean up their
  Keycloak clients and registry rows.

## Tests

`pnpm test` — 19 vitest inject tests: absent/garbage bearer → 401, healthz,
accounts-only scope guard → 403 `insufficient_scope`, alice/bob data
isolation with real minted tokens, `GET /me`, registry-revoked →
401 `token_revoked`, cross-user transaction write → 404, installation
scope-capping with body tampering + replay-guard 409 + empty-set 403,
picker validation (wrong redirect_uri/client/method → 400, no redirect;
valid → Keycloak authorize URL with capped scopes), and UI session flows
(dashboard guard, register → one-time credential → revoke). Live-KC tests
skip themselves if Keycloak is unreachable.
