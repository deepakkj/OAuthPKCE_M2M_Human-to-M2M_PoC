# 3 — Design (implementable detail)

Everything an implementer needs that is not in `requirements.md`/`architecture.md`.
Where Keycloak behaviour is version-dependent, the pinned version's behaviour verified in
Phase 1 (see `implementation_plan.md`) wins — update this file when verified.

## 1. Runtime & ports (no Docker)

| Process | URL | Notes |
|---|---|---|
| PostgreSQL 16 (brew service) | `localhost:5432` | DBs `keycloak`, `core`, `integrator` |
| Keycloak (pinned 26.x tarball) | `http://localhost:8080` | Realm `core`; issuer `http://localhost:8080/realms/core` |
| core-resource-api | `http://localhost:3000` | Core UI + APIs |
| user-app-a | `http://localhost:3001` | Status page at `/` |
| integrator-app-b | `http://localhost:3002` | Integrator UI; callback `/auth/callback` |

Discovery: `GET http://localhost:8080/realms/core/.well-known/openid-configuration`.
JWKS: `http://localhost:8080/realms/core/protocol/openid-connect/certs`.

## 2. Scope catalog (single source of truth)

Defined in `core-auth-server` (Keycloak client scopes) and mirrored as a TS constant in
`core-resource-api/src/lib/scopes.ts`. Renaming the demo domain = editing these two places.

| Scope | Type | Plain-language label (UI) | Granted to |
|---|---|---|---|
| `profile:read` | API | View your profile (name, email) | user-selectable |
| `accounts:read` | API | View your demo accounts | user-selectable |
| `transactions:read` | API | View your demo transactions | user-selectable |
| `transactions:write` | API | Create demo transactions | user-selectable |
| `installations:write` | API (bootstrap) | Set up the integrator connection *(setup only)* | requested by App B in delegated flow; **never** on installation/user-app clients |
| `offline_access` | OIDC | Stay connected when you're away *(setup only)* | delegated flow only; never an API scope |

Rules: API scope enforcement checks only the first four rows. `openid` is requested on
browser login/delegated flows to obtain an ID token. Scope strings in UI must use the
plain-language labels, with the raw scope shown as secondary text.

## 3. Keycloak realm configuration

Realm: `core`. Pin Keycloak **26.x latest stable at implementation time**; record exact
version + tarball filename + SHA256 (if available) in `core-auth-server/README.md`.

Access-token lifespan: **5 minutes** for PoC (documented; 15 min acceptable). Offline token
lifespan: 30 days. Refresh-token rotation: ON, reuse revokes family (realm/client settings
per pinned version). Authorization code lifespan: default (≤60 s).

### 3.1 Fixed clients (in realm export / seed script)

| Client | Type | Flows enabled | Redirect URIs | Consent | Notes |
|---|---|---|---|---|---|
| `core-app` | confidential | standard (code) only | `http://localhost:3000/auth/callback` | not required | Core UI login. PKCE S256 required (client attribute `pkce.code.challenge.method=S256`) |
| `integrator-platform` | confidential | standard + refresh | `http://localhost:3002/auth/callback` | **required** | App B. Allowed optional scopes: all catalog scopes incl. `offline_access`, `installations:write`. PKCE S256 required |
| `core-admin-service` | confidential service account | client_credentials (service account) | none | n/a | Only resource-api holds its secret. Realm roles: `manage-clients`, `view-users` (verify exact role names on pinned version) — minimum needed for §5 calls |

Mappers on fixed clients: `aud` mapper → `core-api` (audience) on `core-app` +
`integrator-platform` access tokens; standard `email`, `preferred_username`, `given_name`,
`family_name` mappers; `azp`/client-id is automatic.

### 3.2 Dynamic clients (created by resource-api via Admin API)

| Client pattern | Flow | Redirects | Mappers (hardcoded, set at creation) |
|---|---|---|---|
| `user-app-<uuid>` (Case 1) | service account only (`standardFlowEnabled:false`, `directAccessGrantsEnabled:false`, `serviceAccountsEnabled:true`) | none | `aud=core-api`; `user_id=<owner Keycloak user id>`; `email=<owner email>`; `app_id=<registry id>` |
| `installation-<uuid>` (Case 2) | service account only | none | as above plus `installation_id=<registry id>` |

Never enable standard/direct flows on dynamic clients. Hardcoded mapper config shape
(verify against pinned version):
```json
{ "name": "user_id", "protocol": "openid-connect", "protocolMapper": "oidc-hardcoded-claim-mapper",
  "config": { "claim.name": "user_id", "claim.value": "<owner-user-uuid>", "jsonType.label": "String", "id.token.claim": "true", "access.token.claim": "true" } }
```

### 3.3 Users (seed)

Keycloak users (passwords are local-PoC only, set via seed script env/defaults, documented
in auth README, never production):
`alice@example.com` (primary demo user), `bob@example.com` (second user proving data
isolation). Enable email-as-username per pinned-version realm settings. The `core` DB
mirrors these users' ids/emails/names and owns their demo data.

### 3.4 Custom consent UI (Option 1 — Keycloak theme override)

Chosen over a custom authorization server / external consent endpoint: the consent
screen is a **theme template override**, so the OAuth flow, Keycloak consent records,
and the §9 revocation cascades are unchanged — only presentation differs.

- **Theme**: `core-auth-server/themes/core-consent/` (name `core-consent`), parent
  `keycloak.v2`. Only the consent page is overridden: `login/theme.properties`,
  `login/login-oauth-grant.ftl`, `login/resources/css/consent.css`. All other login
  pages come from the parent.
- **Template name (verified on 26.8.2)**: the consent template is
  `login-oauth-grant.ftl`; the legacy `consent.ftl` no longer exists in the built-in
  themes jar.
- **Customisation**: "Connect to Core App" heading, integrator name + plain-language
  request copy, scope list as cards with seed consent labels (design §2) plus
  `Write access` / `Stays connected` / `Setup only` badges, a "You stay in control —
  revoke anytime in Core → Connected Apps" note, and **Allow access** / **Cancel**
  buttons.
- **Contract preserved (do not change)**: form posts to `${url.oauthAction}`, hidden
  `code` = `${oauth.code}`, submit inputs `name="accept"` (`id="kc-login"`) and
  `name="cancel"` (`id="kc-cancel"`); client name/scope text rendered via
  `advancedMsg()`/`msg()` exactly as upstream (untrusted client metadata escaped).
- **Verified quirks (26.8.2, live-checked 2026-12-13)**:
  - Theme resources live under `login/resources/css/` — a `login/css/` file 404s.
  - `styles` in `theme.properties` *replaces* the parent list, so the parent's
    `css/styles.css` is re-listed first (resolves via parent-theme fallback, 200).
  - The consent model exposes `consentScreenText` (+ `parameterizedScopeParameter`)
    only — no raw scope name — so badges key off the seed consent labels
    (`contains("Create demo")`, `contains("ffline")` — the built-in offline scope's
    raw text is a message key — and `contains("setup only")`).
- **Deployment**: `run-keycloak.sh` stages the theme into
  `$KC_HOME/themes/core-consent` (fresh copy each start). Filesystem themes need no
  build; `start-dev` does not cache themes, so edits apply on reload. (Production
  mode would instead require `kc.sh build` or packaging the theme as a providers JAR.)
- **Selection**: realm `loginTheme = core-consent` — in `realm/core-realm.json` for
  fresh DBs, and applied idempotently by `seed.mjs` (`PUT /admin/realms/core`) for
  existing realms (non-fatal warning if the Admin call fails; stage the theme first
  via `run-keycloak.sh`, otherwise login pages fail to render).
- **Rollback**: set the realm `loginTheme` back to `keycloak.v2` (Admin Console →
  Realm settings → Themes, or edit the seed) — instant, no data/flow impact.
- **Verified** (browser flow, throwaway user created then deleted): custom page
  renders with all CSS 200 and all three badges; **Allow access** redirects to App B
  callback with `code` + matching `state`; **Cancel** redirects with
  `error=access_denied` + matching `state`.

## 4. Core session (resource-api)

- `GET /auth/login` → redirect to Keycloak `/authorize` (`core-app`, code+PKCE, `openid profile email`).
- `GET /auth/callback` → exchange code (server-side, confidential) → session cookie
  (httpOnly; `secure` only if https; `sameSite=lax`) holding `{userId,email,name}` signed
  or server-side session row in `core` DB. PoC: signed cookie via Fastify `@fastify/cookie`
  + HMAC secret from env is acceptable; document that prod would use server-side sessions.
- `POST /auth/logout` → clear cookie (+ Keycloak logout redirect optional).
- Protected Core UI pages require this session; `/api/v1/*` requires **Bearer JWT**
  (no cookie auth) — the separation is intentional and must be preserved.

## 5. Keycloak Admin API calls (resource-api only)

Base: `http://localhost:8080/admin/realms/core`. Get a service-account token via
`client_credentials` for `core-admin-service`, cache until ~80% TTL. Verify endpoint
shapes on the pinned version in Phase 1:

| Purpose | Call (verified shape on Keycloak 26.8.2, Phase 1 smoke tests 2026-12-13) |
|---|---|
| Create dynamic client | `POST /clients` with §3.2 payload incl. `protocolMappers` and a server-generated client credential supplied in the create payload (`secret` field, verified) and `optionalClientScopes` = selected scope names. Hardcoded-claim mapper provider id in 26.8.2 is `oidc-hardcoded-claim-mapper` (the shorter export-era id is silently dropped). Belt-and-braces: after create, `GET /clients/{uuid}/protocol-mappers/models` and `POST` any missing mapper to that endpoint (409 = already exists). |
| Reveal secret once | `GET /clients/{uuid}/client-secret` works (200, `value` field) when the credential was supplied at creation; clients created without one returned 404 in smoke tests — hence supply-at-create above. Store/return once, never log. |
| Disable client (revoke app/installation) | `GET /clients?clientId=...` → `PUT /clients/{uuid}` `{enabled:false}` (verified: subsequent token request → `invalid_client`) |
| Delete delegated consent (revoke integrator) | `DELETE /users/{userId}/consents/{clientId}` where the last segment is the **clientId string** (e.g. `integrator-platform`), NOT the client UUID (UUID form → `Client not found`; string form → 204, verified) |
| Audience claim | Use a hardcoded-claim mapper with claim name `aud` and value `core-api` (verified). The `oidc-audience-resolver` provider is not found on the client protocol-mappers endpoint in 26.8.2 and is dropped on realm creation. The audience mapper must be **access-token only** (its id-token claim flag off): otherwise Keycloak 26.8.2 overwrites the ID-token audience (expected: the client id) with `core-api` and first-party login verification fails (found in Phase 6 integration). |
| Subject claim | Keycloak 26.8.2 access tokens carry **no `sub` claim** by default (verified on delegated and client-credentials tokens). Seed therefore stamps `sub` on access tokens of the fixed clients (core-app, integrator-platform) with a user-property mapper reading the user id attribute (access-token only). Dynamic-client tokens already carry the owner in the `user_id` claim. Core additionally resolves a missing user id via the mirrored user row by email (defense in depth in the auth plugin). |
| Admin-service token | The `core-admin-service` credential works against the Admin API only with (a) client scope `kc-admin-api` assigned as a **default** client scope — via the dedicated endpoint `PUT /clients/{id}/default-client-scopes/{scopeId}`; putting the scope list in a client PUT body is silently ignored on 26.8.2 — and (b) the `realm-admin` realm-management role on its service account (seed grants both; the finer-grained manage/query/view roles alone returned 401/403). |
| Offline tokens | Issuance requires the **user** to hold the realm role named `offline_access` (Keycloak source: `TokenManager.getAccess` intersects deep user role mappings with scope mappings; `UserSessionManager.isOfflineTokenAllowed`). Seed grants this role to the demo users. Without it the code exchange fails `not_allowed` when `offline_access` is requested. Also: do not hand-define an `offline_access` client scope in the realm JSON — Keycloak auto-creates the built-in one; a hand-defined copy shadowed it (both forms refused tokens until the user-role grant). |
| Realm creation / import | `kc.sh start-dev --import-realm` did **not** import from `$KC_HOME/import` in 26.8.2 (no import log, realm missing). Seed creates the realm via `POST /admin/realms` from `realm/core-realm.json` instead (same file). Two import-only fields must be omitted for this API: realm `revokeRefreshTokenOnTabSwitch` and client `oauth2DeviceAuthorizationGrantEnabled` (26.8.2 representations reject them). `run-keycloak.sh` also pins `--hostname=http://localhost:8080` (dev-mode cookie/hostname handling otherwise breaks browser logins). |
| (Optional) revoke refresh token | `POST {issuer}/protocol/openid-connect/revoke` with `refresh_token` + client auth (App B may do this for its own bootstrap token) |

Failure handling: if Admin API create succeeds but DB insert fails (or vice versa), delete/
disable the orphan client and return 5xx — never return a secret not recorded in registry.

## 6. JWT claims contract

Common: `iss`, `aud=core-api`, `iat`, `exp`, `jti`, `typ=Bearer`, `scope` (space-separated).

Delegated (App B bootstrap): `sub=<keycloak user uuid>`, `email`, `preferred_username`,
`azp=integrator-platform`, `sid`. Resource-api trusts `sub` here.

M2M user-app / installation: `sub=<service-account uuid>`, `client_id`/`azp=<dynamic client>`,
**`user_id=<owner uuid>`, `email=<owner email>`** (hardcoded mappers, §3.2),
`app_id` or `installation_id`. Resource-api scopes data by `user_id` claim and resolves
`client_id`→registry row; `sub` is never treated as the end user.

Validation (resource-api, every `/api/v1` request): JWKS signature (`jose`
`createRemoteJWKSet`), `iss` exact match, `aud` contains `core-api`, `exp` with
`clockTolerance:30`, then scope check, then registry active-check (§9).

## 7. API contract

### 7.1 Resource APIs (Bearer JWT, `core-resource-api`, port 3000)

| Method & path | Scope | Success | Behaviour |
|---|---|---|---|
| `GET /api/v1/me` | `profile:read` | 200 profile json | From JWT claims + mirrored profile row |
| `GET /api/v1/accounts` | `accounts:read` | 200 `[{id,name,type,balance}]` | Only rows where `user_id = claim user_id` |
| `GET /api/v1/transactions` | `transactions:read` | 200 `[{id,account_id,amount,currency,memo,created_at}]` | Own rows only |
| `POST /api/v1/transactions` | `transactions:write` | 201 created row | Body `{account_id, amount, currency?, memo?}`; account must belong to `user_id` else 403/404 |
| `POST /api/v1/installations` | `installations:write` (delegated token) | 201 `{installation_id, client_id, client_secret, scopes}` once | §8.2 logic; secret returned once, cached never |
| `GET /healthz` | public | 200 `{ok:true}` | Liveness for runbook checks |

### 7.2 Core UI backend routes (session cookie, browser)

| Route | Purpose |
|---|---|
| `GET /` | Landing/dashboard: my profile, counts |
| `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout` | §4 |
| `GET /my-apps` | List my `app_registrations` + status + Revoke buttons |
| `GET /my-apps/new`, `POST /my-apps` | Registration form (name + scope checkboxes §2) → Admin API create (§5) → secret shown once on `/my-apps/:id/created` (no-store) |
| `POST /my-apps/:id/revoke` | Disable client + registry revoke (§9) |
| `GET /connected` | List delegated consents + installations with scopes/status |
| `POST /connected/:installationId/revoke` | Cascade revoke (§9) |
| `GET /connect/integrator?...` | **Scope picker** (§8.1) — reachable logged-out (shows scopes; Continue → Keycloak login) |
| `GET /audit` | Audit log table (§8.4) |

Server-rendered HTML from Fastify (templates or string-built HTML + one static CSS file)
is sufficient for PoC; do **not** add a SPA toolchain unless trivial. No CORS needed
(same-origin pages; App A/B call APIs server-to-server without browser CORS).

### 7.3 App A routes (port 3001)

| Route | Behaviour |
|---|---|
| `GET /` | Status page: configured `client_id` (not secret), token expiry countdown, last call result, connection state derived from last token/API outcome |
| `GET /run` or button `POST /actions/fetch-accounts` | Fetch/refresh token if needed (`client_credentials`, scope from env `APP_A_SCOPES`), then `GET /api/v1/accounts`; render result |
| `GET /healthz` | 200 |

Token endpoint: `{issuer}/protocol/openid-connect/token`, Basic auth
`client_id:client_secret`, `grant_type=client_credentials`, `scope=...`. Cache in memory.

### 7.4 App B routes (port 3002)

| Route | Behaviour |
|---|---|
| `GET /` | Landing: connection state (none/connected/disconnected-error), connected user email + scopes if connected, **Connect to Core App** button when not connected-healthy |
| `GET /connect` | Create verifier/state/nonce, persist pending state (§8.3), 302 to Core picker `http://localhost:3000/connect/integrator?client_id=integrator-platform&code_challenge=...&code_challenge_method=S256&state=...&nonce=...&redirect_uri=http://localhost:3002/auth/callback&requested_scopes=installations:write offline_access` (chip: picker re-validates all of this server-side) |
| `GET /auth/callback` | Validate `state` vs pending row, exchange code+verifier, fetch profile sanity call, `POST /v1/installations`, store encrypted (§8.2), revoke bootstrap refresh, redirect `/` |
| `POST /actions/call-accounts` | Ensure installation token (fetch if expiring), `GET /api/v1/accounts`, render; on 401 show disconnected + store error state |
| `POST /disconnect` | Best-effort local disconnect: delete stored credentials row (confirmation: Core-side revoke is authoritative; UI says so) |
| `GET /healthz` | 200 |

### 7.5 Error format

OAuth endpoints: Keycloak's own errors (`invalid_grant`, `invalid_scope`, `invalid_client`, …) pass through to UI as messages. Resource APIs: JSON
`{ "error": "<code>", "error_description": "<human text>" }` with codes
`invalid_token` (401), `insufficient_scope` (403, include `required_scope`),
`token_revoked` (401), `not_found` (404), `validation_error` (400). Never leak stack traces or secrets.

## 8. Data design

### 8.1 Scope picker flow (exact)

1. App B §7.4 `/connect` stores pending row and redirects to picker with PKCE challenge,
   state, nonce, redirect_uri.
2. Picker (resource-api) looks up expected integrator client by `client_id` server-side;
   requires exact `redirect_uri` match to the registered value and
   `code_challenge_method=S256`; otherwise renders error (no redirect).
3. User ticks API scopes; Continue builds Keycloak authorize URL:
   `…/protocol/openid-connect/auth?client_id=integrator-platform&response_type=code&scope=openid profile email <selected> installations:write offline_access&code_challenge=…&code_challenge_method=S256&state=…&nonce=…&redirect_uri=<validated>`.
4. Keycloak login (if no SSO session) → consent screen (selected scopes; custom theme §3.4) → code to App B.
5. Picker selections are recorded: resource-api inserts `consent_records` row
   (user resolved after callback? chicken-and-egg: record `pending` at picker time with
   challenge/state hash; mark `completed` with user_id/installation_id when App B calls
   `POST /installations`. Simpler acceptable PoC alternative: record the authoritative
   consent row at installation-creation time from the delegated JWT + scopes. Choose the
   latter unless Phase 5 finds a clean way to bind picker→user earlier; document choice.)

### 8.2 Installation creation logic (`POST /api/v1/installations`)

1. Validate delegated JWT (§6); require scope `installations:write`; `sub` = user.
2. `apiScopes = token.scope ∩ {profile:read, accounts:read, transactions:read, transactions:write}`.
   If empty → 403 `insufficient_scope` (nothing to install).
3. Replay guard: if a `pending_pkce`/installation already exists for this `state`/
   refresh-family, return existing installation metadata **without** a new secret, or 409 —
   pick one, document, test it (bcrypt-style "return secret again" is forbidden).
4. Create Keycloak client per §3.2 (Admin API), fetch secret, insert `installations` row
   (client_uuid, client_id, installation_id, user_id, email snapshot, scopes, status=active).
5. Return 201 `{installation_id, client_id, client_secret, scopes}` exactly once.
6. Audit `installation.created`. App B then revokes bootstrap refresh (§7.4 callback step).

### 8.3 App B pending-state storage

Table `pending_pkce_states(state PK, verifier_encrypted, nonce, created_at, expires_at)`.
Verifier encrypted with the same AES-256-GCM key (§10) or held in an opaque-name httpOnly
cookie + server row keyed by state hash. Expiry 10 min; row deleted on use. `state` is the
CSRF/bookkeeping binding between picker redirect and callback.

### 8.4 Schemas

`core` DB (resource-api):
```sql
users_mirror(id uuid PK /*keycloak sub*/, email text unique, given_name text, family_name text)
profiles(user_id uuid PK FK, display_name text)
accounts(id uuid PK, user_id uuid FK, name text, type text, currency text default 'USD', balance_cents bigint default 0)
transactions(id uuid PK, user_id uuid FK, account_id uuid FK, amount_cents bigint, currency text, memo text, created_at timestamptz default now())
app_registrations(id uuid PK, client_uuid uuid unique, client_id text unique, owner_user_id uuid FK,
                  owner_email text, name text, scopes text[], status text/check(active,revoked), created_at, revoked_at)
installations(id uuid PK, client_uuid uuid unique, client_id text unique, owner_user_id uuid FK,
                  owner_email text, scopes text[], status text/check(active,revoked),
                  delegated_client_id text /*integrator-platform*/, created_at, revoked_at)
consent_records(id uuid PK, user_id uuid FK, client_id text, scopes text[], installation_id uuid null FK,
                  status text/check(active,revoked), created_at, revoked_at)
audit_log(id bigserial PK, ts timestamptz default now(), actor_type text, actor_client_id text,
          on_behalf_of_user_id uuid, on_behalf_of_email text, action text, scope_used text,
          outcome text, detail jsonb)
```
Balances are integers (cents) — no float money, no external calls. Seed: per demo user
2 accounts + a few transactions (seed script in resource-api, idempotent by natural keys).

`integrator` DB (App B):
```sql
connections(id uuid PK, user_id uuid /*keycloak sub*/, user_email text, scopes text[],
            installation_id text, installation_client_id text, installation_secret_enc text,
            bootstrap_refresh_enc text null, status text/check(connected,disconnected,error),
            last_error text, created_at, updated_at)
pending_pkce_states(state text PK, verifier_enc text, nonce text, created_at, expires_at)
```

App A: no tables. `.env`: `KEYCLOAK_ISSUER, CORE_API_BASE_URL, APP_A_CLIENT_ID,
APP_A_CLIENT_SECRET, APP_A_SCOPES`.

## 9. Revocation mechanics (exact order)

Revoke app (Case 1): session-auth → ownership check → Admin API disable client →
`app_registrations.status=revoked` → audit → UI update. (Keycloak disable stops new tokens;
registry check stops existing-token use immediately.)

Revoke integrator (Case 2, cascade): Admin API disable installation client → delete
delegated consent for `integrator-platform` → `installations.status=revoked`,
`consent_records.status=revoked` → audit → UI update. App B discovers via next 401/failed
token fetch and flips its row to `disconnected`/`error` with the message stored.

Registry active-check (resource-api middleware, after JWT+scope): resolve actor from
`client_id`/`azp`: `user-app-*`→`app_registrations`, `installation-*`→`installations`;
unknown dynamic client or `status≠active` → `401 token_revoked`. First-party/delegated
tokens (`core-app`, `integrator-platform`) skip registry check but still pass scope rules
(this is how `POST /installations` works pre-registry).

## 10. Crypto & secrets handling (PoC-grade, documented)

AES-256-GCM helper (`src/lib/crypto.ts` in App B; reuse pattern noted for any future use):
32-byte key from env `INTEGRATOR_ENCRYPTION_KEY` (base64), random 12-byte IV per value,
stored `v1:<iv_b64>:<tag_b64>:<cipher_b64>`. Used for installation secret, bootstrap
refresh token, PKCE verifier at rest. Client secrets from Keycloak are never logged,
never sent to browsers, never in git. All `.env*` (except `.env.example` with dummy
values) git-ignored.

## 11. Test matrix (minimum; map to §1.6 of requirements)

| # | Test | Expected |
|---|---|---|
| T1 | App A token + `accounts:read` call | 200, only Alice's rows |
| T2 | App A token (accounts-only client) calls transactions | 403 `insufficient_scope` |
| T3 | Token request with unselected scope | Keycloak `invalid_scope` |
| T4 | Full Case 2 happy path | Connected as Alice; installation call 200; audit shows on-behalf-of |
| T5 | Tampered verifier at exchange | Keycloak error, no tokens, App B shows error |
| T6 | Reused authorization code | Keycloak error |
| T7 | Callback with unregistered `redirect_uri` (picker tampering) | Picker/Keycloak rejects; no redirect to attacker URI |
| T8 | Installation creation asking (via body) for scopes beyond delegated JWT | Body ignored; granted scopes = JWT ∩ catalog (test asserts no escalation) |
| T9 | Revoke installation → App B call | 401 `token_revoked` despite unexpired JWT; App B disconnected |
| T10 | Revoke delegated consent → App B refresh attempt (re-run bootstrap path) | `invalid_grant`; cannot re-register installation |
| T11 | Revoke user-app → App A token fetch + old-token call | `invalid_client`; old token 401 |
| T12 | Bob's token never sees Alice's rows | 200 with only Bob's rows / 404 on cross-user account write |
| T13 | Rotated bootstrap refresh replay (before it's revoked post-install) | Family revoked (Keycloak behaviour), documented result |
| T14 | Expired access token | 401; App A/B transparently refetch where valid (installation/app grants) |

Implement as: curl-level scripted checks per phase + Fastify `inject` tests for guards.
Playwright optional stretch.

## 12. Local setup (no Docker) — target runbook

Commands below are the *contract* the implementer must make work; exact flags verified in
Phase 0/1 and then frozen into repo READMEs/`run-*.sh`.

```bash
# Prerequisites (macOS): Homebrew, nvm. One-time:
# Already on this machine: PostgreSQL 19 via Postgres.app (running) and Temurin OpenJDK 25 LTS.
# Only if the pinned Keycloak requires Java 21: brew install openjdk@21  (coexists with 25)
# Node via nvm (per repo .nvmrc, LTS).  Keycloak: download pinned tarball to ~/tools/keycloak-<ver> (outside git)

createdb keycloak; createdb core; createdb integrator   # (auth + per-repo migrate scripts own the rest)

# Keycloak (core-auth-server/run-keycloak.sh):
export JAVA_HOME=$(/usr/libexec/java_home)   # Temurin 25; use -v 21 if pinned Keycloak needs JDK 21
~/tools/keycloak-<ver>/bin/kc.sh start-dev --http-port=8080 \
  --db=postgres --db-url=jdbc:postgresql://localhost:5432/keycloak \
  --db-username=<pguser> --db-password=${KEYCLOAK_DB_PASSWORD:-} --import-realm   # realm/core-realm.json from core-auth-server

# Per repo: cp .env.example .env (fill secrets) → pnpm install → pnpm db:migrate → pnpm db:seed (where applicable) → pnpm dev
```

Seed order: Keycloak realm import → auth seed script (users + fixed clients; prints
`core-admin-service` secret for resource-api `.env` and integrator client secret for
App B `.env`) → resource-api migrate/seed → start resource-api → register Alice's app →
configure App A → start A and B.

## 13. Environment variable catalogue

| Repo | Vars |
|---|---|
| core-auth-server (seed script) | `KEYCLOAK_BASE_URL` (default `http://localhost:8080`), `KEYCLOAK_ADMIN`/`KEYCLOAK_ADMIN_PASSWORD` (local bootstrap admin), `SEED_*` demo passwords |
| core-resource-api | `DATABASE_URL`, `KEYCLOAK_ISSUER`, `KEYCLOAK_CLIENT_ID=core-app`, `KEYCLOAK_CLIENT_SECRET`, `KEYCLOAK_ADMIN_CLIENT_ID=core-admin-service`, `KEYCLOAK_ADMIN_CLIENT_SECRET`, `SESSION_SECRET`, `PORT=3000`, `INTEGRATOR_PLATFORM_CLIENT_ID`, `INTEGRATOR_REDIRECT_URI` |
| user-app-a | §8.4 list + `PORT=3001` |
| integrator-app-b | `DATABASE_URL`, `KEYCLOAK_ISSUER`, `INTEGRATOR_CLIENT_ID=integrator-platform`, `INTEGRATOR_CLIENT_SECRET`, `INTEGRATOR_REDIRECT_URI=http://localhost:3002/auth/callback`, `CORE_API_BASE_URL=http://localhost:3000`, `INTEGRATOR_ENCRYPTION_KEY`, `PORT=3002` |

`.env.example` files must list every var with dummy values and a comment per var.
