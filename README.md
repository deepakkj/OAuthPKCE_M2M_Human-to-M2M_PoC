# OAuthPKCE_PoC

Proof-of-concept demonstrating OAuth 2.1 with PKCE for:

1. **M2M (machine-to-machine)** — a user registers their own application in the Core App,
   receives a `client_id`/`client_secret`, obtains access tokens via `client_credentials`,
   and calls Core REST APIs. No human is present at call time.
2. **Human-to-M2M / delegated** — an external integrator platform shows a
   **"Connect to Core App"** button. The user logs in to Core (if needed), picks which
   APIs the integrator may access, and consents. The integrator receives tokens via
   `authorization_code` + PKCE, then **registers a per-user installation client** and from
   then on acts via its own M2M credentials scoped to that user.
3. **Revocation at any time** — the user can revoke their own apps, delegated integrator
   access, and installations from the Core App; tokens stop working immediately.

This replaces legacy patterns: long-lived shared API keys + HMAC-signed RPC calls, and
users handing API keys to third-party integrators.

## Status

**Implemented and integration-verified** (parent-orchestrated, per
`docs/implementation_plan.md`): all four codebases build and pass their test suites
(core 19, App A 9, App B 18), and a scripted end-to-end run (37 checks) passes —
Case 1 registration + App A calls, Case 2 picker → consent → installation → App B
calls, audit assertions, both revocation cascades, and negative checks (tampered
verifier, reused code, evil redirect URI, scope escalation) — including after a
full cold restart of every process. See "Local runbook" below.

## Layout

```
/Users/deepak/Projects/OAuthPKCE_PoC/
  docs/                        # handover documentation — START HERE
  repos/
    core-auth-server/          # Keycloak config-as-code (realm, clients, scopes, seed)
    core-resource-api/         # Fastify resource APIs + Core App UI ("Core App")
    user-app-a/                # Fastify app — Case 1 (user's own application, M2M)
    integrator-app-b/          # Fastify app — Case 2 (integrator platform, delegated)
```

The four folders are four separate deployable codebases (own `package.json`, own
README, own `.env.example`). For this PoC they are tracked by the **single parent Git
repository** at `OAuthPKCE_PoC/`; each can be extracted to its own repo later unchanged.

## Hard constraints (do not change without user approval)

- TypeScript everywhere; **Fastify** (not Express) for all Node apps.
- **Keycloak** as the OAuth 2.1 / OIDC authorization server (not `oidc-provider`/panva).
- **PostgreSQL** as the database. **No Docker** — everything runs as local processes.
- OAuth 2.1 rules: PKCE S256 mandatory for code flow, exact redirect-URI matching,
  no implicit/password grants, rotating refresh tokens.
- JWT access tokens must carry the user's id and email (see `docs/design.md` §6).
- Users choose API scopes at app-registration time (Case 1) and at consent time (Case 2).

## Documentation index

Read in this order: `docs/README.md` → `docs/requirements.md` → `docs/architecture.md`
→ `docs/design.md` → `docs/implementation_plan.md`.

## Local runbook (no Docker)

| Process | Port |
|---|---|
| Keycloak (auth server) | 8080 |
| `core-resource-api` (Core App + APIs) | 3000 |
| `user-app-a` | 3001 |
| `integrator-app-b` | 3002 |
| PostgreSQL | 5432 |

Prerequisites on this machine: Postgres.app running, Temurin Java 25,
Node via nvm (`~/.nvm/versions/node/v26.15.0/bin` on PATH), Keycloak 26.8.2
tarball extracted at `~/tools/keycloak-26.8.2` (see `repos/core-auth-server/README.md`).

```bash
# 0. Databases (once): createdb keycloak; createdb core; createdb integrator
# 1. Keycloak (realm `core` is created by the seed on a fresh DB; see auth README)
bash repos/core-auth-server/run-keycloak.sh &        # http://localhost:8080 (also stages the custom consent theme, design §3.4)
node repos/core-auth-server/scripts/seed.mjs         # idempotent; loads ../.env if present; prints dummy local values
# 2. Core App + APIs
cp repos/core-resource-api/env.example repos/core-resource-api/.env   # defaults match seed dummies
(cd repos/core-resource-api && pnpm install && pnpm db:migrate && pnpm db:seed && pnpm dev)   # :3000
# 3. Case 1 (optional): open http://localhost:3000 → log in (demo user Alice, creds in
#    core-auth-server env.example) → My Apps → Register app (pick scopes) → copy the
#    one-time credential into repos/user-app-a/.env (APP_A_CLIENT_ID / APP_A_CLIENT_SECRET
#    / APP_A_SCOPES) → (cd repos/user-app-a && pnpm install && pnpm dev) → :3001
# 4. Case 2: cp repos/integrator-app-b/env.example repos/integrator-app-b/.env
(cd repos/integrator-app-b && pnpm install && pnpm db:migrate && pnpm dev)                     # :3002
# Demo: B → "Connect to Core App" → Core picker (choose APIs) → Keycloak login/consent →
# back in B connected via an installation; revoke either connection from Core (Connected
# Apps / My Apps) and watch A/B flip to disconnected immediately.
```

All `.env` files are git-ignored (`env.example` templates carry the documented local
dummy values). Known PoC simplifications are listed per-repo in each README and in
`docs/design.md` §5 (verified Keycloak 26.8.2 behaviours).
