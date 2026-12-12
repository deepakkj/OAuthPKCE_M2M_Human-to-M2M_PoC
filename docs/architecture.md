# 2 — Architecture

## 2.1 System context

```mermaid
flowchart LR
    subgraph Browser["User browser"]
        UI1["Core App UI<br/>(served by core-resource-api)"]
        UI2["Integrator UI<br/>(served by integrator-app-b)"]
    end
    subgraph Local["Local machine — no Docker, plain processes"]
        KC["Keycloak :8080<br/>core-auth-server config<br/>Auth server + login/consent"]
        CORE["core-resource-api :3000<br/>Fastify: Core UI + /api/v1/*"]
        A["user-app-a :3001<br/>Fastify"]
        B["integrator-app-b :3002<br/>Fastify"]
        PG[("PostgreSQL :5432<br/>keycloak / core / integrator DBs")]
    end
    UI2 -->|"Connect → /authorize (PKCE)"| KC
    UI1 -->|"login via Keycloak"| KC
    KC -->|"code + tokens"| B
    B -->|"POST /v1/installations<br/>(delegated Bearer)"| CORE
    A -->|"client_credentials token"| KC
    A -->|"Bearer REST calls"| CORE
    B -->|"installation client_credentials"| KC
    B -->|"Bearer REST calls"| CORE
    CORE -->|"Admin API: create/disable clients,<br/>delete consents"| KC
    CORE --> PG
    B --> PG
    KC --> PG
```

Key structural point: **Apps A and B never talk to the Keycloak Admin API** and never hold
admin credentials. Only `core-resource-api` (server-side, secret in its `.env`) does.
Resource APIs trust Keycloak-issued JWTs (JWKS) for identity/scopes and the `core` DB
registry for revocation state.

## 2.2 Repos and responsibilities

| Repo | Owns | Explicitly does NOT own |
|---|---|---|
| `repos/core-auth-server` | Keycloak realm export (`core-auth-server/realm/`), client/scope/mapper definitions, seed script (users + fixed clients via Admin API), theme overrides if needed, `run-keycloak.sh`, version pin | Any business logic; no Node app server required (seed script may be a small TS/shell script) |
| `repos/core-resource-api` | Fastify API + Core UI pages; JWT validation; scope guards; app/installation registries; demo data; audit log; Keycloak Admin API client; Core session/ login flow (`core-app` client) | Token issuance (Keycloak does it); password storage (Keycloak users) |
| `repos/user-app-a` | Server-side confidential client example: `client_credentials` token cache, scheduled/on-demand API calls, status page showing token state + last result | User login; redirect-based flows; any Admin API access |
| `repos/integrator-app-b` | "Connect to Core App" UX, PKCE browser flow, verifier/state storage, code exchange, installation registration call, encrypted credential store, on-behalf API calls, disconnect UX | Consent decisions (Core/Keycloak); scope policy (Core derives from JWT) |

Each repo: own `package.json` (+ lockfile), `README.md`, `.env.example`, `src/`,
`tsconfig.json`, `.nvmrc`. TypeScript + Fastify in the three Node repos; ESM preferred.

Suggested Fastify layout (Node repos):
`src/index.ts` (bootstrap), `src/config.ts` (env zod-validated), `src/routes/…`,
`src/plugins/…` (db, security headers), `src/lib/…` (keycloak client, crypto), `src/db/…`.

## 2.3 Flows

### Flow 1 — Case 1 M2M (`client_credentials`)

```mermaid
sequenceDiagram
    participant U as User
    participant C as Core UI/API (3000)
    participant KC as Keycloak (8080)
    participant A as App A (3001)
    U->>C: Register app + select scopes
    C->>KC: Admin API create client (user-app-*, service account, selected scopes, claim mappers)
    KC-->>C: client_id + secret (once)
    C-->>U: show secret once; user pastes into App A <REDACTED:prompt-injection>
    A->>KC: POST /token client_credentials (+scope)
    KC-->>A: JWT (sub=service acct, user_id+email claims)
    A->>C: GET /api/v1/accounts Bearer
    C-->>A: Alice's accounts (registry active-check + scope-check)
    Note over U,C: Revoke in Core → client disabled + registry revoked → 401/400 immediately
```

### Flow 2 — Case 2 delegated → installation (option b)

```mermaid
sequenceDiagram
    participant U as User browser
    participant B as Integrator (3002)
    participant C as Core picker/UI (3000)
    participant KC as Keycloak (8080)
    U->>B: Click "Connect to Core App"
    B->>B: create verifier/challenge/state/nonce; store verifier server-side
    B-->>U: redirect to C /connect/integrator?challenge&state&nonce&redirect_uri
    U->>C: select APIs (checkboxes) → Continue
    C-->>U: redirect to KC /authorize (selected scopes + PKCE params)
    KC->>KC: login if needed → consent screen
    KC-->>B: redirect callback?code&state
    B->>KC: POST /token code+verifier+secret
    KC-->>B: delegated JWT (sub=user) + refresh + ID token
    B->>C: POST /api/v1/installations (delegated Bearer, scope installations:write)
    C->>KC: Admin API create installation client (capped scopes, user claim mappers)
    C-->>B: installation_id + client_id/secret (once)
    B->>B: encrypt+store secret; revoke bootstrap refresh
    B->>KC: POST /token client_credentials (installation)
    KC-->>B: JWT (user_id+email claims, installation_id)
    B->>C: GET /api/v1/accounts Bearer → calls on behalf of user, audit-logged
```

## 2.4 Trust boundaries & security notes

- **Browser** only ever sees authorization codes and its own app's session cookies —
  never client secrets, refresh tokens, or the installation secret.
- **PKCE verifier** exists only in App B server-side storage between redirect and exchange.
- **Core picker open-redirect guard:** picker must validate `client_id` and `redirect_uri`
  against the server-registered integrator client before redirecting to Keycloak, and must
  only forward scopes from the fixed catalog. (Production would use PAR/signed requests;
  note as known PoC simplification in READMEs.)
- **Scope authority:** Keycloak (client optional scopes + token `scope`) and Core registry
  must agree; Core additionally checks token scope ⊇ endpoint scope and installation
  registry scopes on every call (defense in depth, and enables immediate revocation).
- **Admin API** is the most powerful credential in the system: only `core-resource-api`
  holds `core-admin-service` secret; it is never sent to browsers/App A/App B.

## 2.5 Data stores

| DB (Postgres) | Owner | Tables (detail in `design.md` §8) |
|---|---|---|
| `keycloak` | Keycloak | Managed by Keycloak — do not touch directly |
| `core` | core-resource-api | demo profiles/accounts/transactions, `app_registrations`, `installations`, `consent_records`, `audit_log` |
| `integrator` | integrator-app-b | `connections`, `pending_pkce_states`, (installation credential stored encrypted inside `connections`) |
| — | user-app-a | none; config via `.env`, tokens in memory |

Migrations: lightweight SQL migration files per repo (`db/migrations/NNN_*.sql`) run by a
small `pnpm db:migrate` script — no ORM required; `pg` driver is enough for a PoC. If the
implementer prefers Drizzle/Prisma, keep schemas identical to `design.md` §8 and record it.

## 2.6 Key decisions (ADRs)

| # | Decision | Rationale | Alternative rejected |
|---|---|---|---|
| D1 | Keycloak as AS; auth repo = config-as-code | Battle-tested OAuth 2.1, PKCE, rotation, consent, Admin API; avoids hand-rolled crypto | `oidc-provider` (rejected by user); custom AS (unsafe/slow) |
| D2 | TypeScript + Fastify, ESM, pnpm | User decision; Fastify schema validation fits scope-guard style | Express (rejected by user) |
| D3 | Local processes, no Docker | User decision; Keycloak tarball + brew Postgres/Java | docker-compose (rejected) |
| D4 | Case 2 option (b): delegated token bootstraps a per-user installation client | Separates human consent from machine credentials; installation is independently revocable/scoped; demonstrates both grants | Delegated-token-only (simpler but leaves long-lived delegated refresh as the machine credential) |
| D5 | Core-hosted scope picker before Keycloak consent | Keycloak built-in consent is all-or-nothing per request; picker gives per-API choice while keeping PKCE verifier solely in App B | Custom Keycloak consent theme (fragile across upgrades); integrator-chosen scopes only (user loses control) |
| D6 | M2M `user_id`/`email` via hardcoded-claim mappers per dynamic client | Keycloak `client_credentials` tokens have service-account subject; per-client mappers stamp the owner without custom code | Token exchange/custom authenticator (stretch; note in README) |
| D7 | Immediate revocation via registry check (+ Admin API disable), not JWT denylist alone | PoC has DB on every call anyway; demonstrates fail-closed semantics; production tradeoff documented | Pure stateless JWT (revocation only at expiry) |
| D8 | Bootstrap refresh revoked after installation created | Minimises standing delegated credential lifetime | Keeping delegated refresh for API calls (rejected: conflates human grant with machine credential) |
| D9 | Single parent Git repo; 4 codebases inside | Matches user request ("git init the entire folder"); each codebase stays independently runnable/extractable | 4 unrelated repos / nested .git (messy for handover) |

## 2.7 Risks & mitigations

| Risk | Impact | Mitigation in plan |
|---|---|---|
| Keycloak Admin API surface differs by version (consent deletion, client-secret retrieval) | Phase blocked | Pin exact Keycloak version in Phase 0; verify these 3 calls with curl before building on them (`implementation_plan.md` Phase 1 gate) |
| Hardcoded mapper name collisions with standard claims on M2M tokens | Confusing claims | Use `user_id`/`email` deliberately and document semantics (`design.md` §6); keep `sub`=service account |
| Localhost redirect/cookie quirks (http, ports) | Login loops | Fixed ports (3000/3001/3002/8080); `secure:false` cookies only for localhost with comment; exact redirect URIs registered |
| Clock skew / token expiry in demo | Flaky demo | Access TTL 5 min PoC, App A/B refetch at 80% TTL, `clockTolerance: 30` in validation |
| Scope creep into legacy endpoint (UC-4) | Delays core | Explicit stretch gate after Phase 6 acceptance |
