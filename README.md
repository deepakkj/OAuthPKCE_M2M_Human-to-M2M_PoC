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

**Development in progress** (parent-orchestrated, per `docs/implementation_plan.md`):
Phase 0 (environment) and Phase 1 (Keycloak realm + seed + Admin API verification)
are complete — Keycloak 26.8.2 runs locally on Java 25 with the `core` realm,
demo users and fixed clients seeded. Phases 2–5 (the three Node apps) are being
built against the frozen contracts in `docs/design.md`.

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

## Local runtime (target, once implemented)

| Process | Port |
|---|---|
| Keycloak (auth server) | 8080 |
| `core-resource-api` (Core App + APIs) | 3000 |
| `user-app-a` | 3001 |
| `integrator-app-b` | 3002 |
| PostgreSQL | 5432 |
