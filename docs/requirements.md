# 1 — Requirements

## 1.1 Problem statement

A platform ("**Core App**") is used by authenticated users. Today:

- Users' own applications integrate with Core via RPC APIs protected by a long-lived
  per-user **API key + HMAC signature**. Keys never expire, cannot be scoped to
  individual APIs, and cannot be attributed per-application.
- Users hand their API key to external **integrator platforms**, which then impersonate
  the user. Key sharing is invisible to the user, unscoped, and impossible to revoke
  selectively without breaking everything.

The PoC must demonstrate replacing both patterns with **OAuth 2.1**, including PKCE:

- **Case 1 — M2M:** user registers their own app in Core, gets `client_id`/`secret`,
  fetches access tokens themselves (`client_credentials`), and calls **REST** APIs.
- **Case 2 — Human-to-M2M (delegated):** integrator's "Connect to Core App" button →
  user login (if needed) + explicit consent with scope selection → integrator obtains
  tokens (`authorization_code` + PKCE) → integrator registers a **per-user installation
  client** with Core → integrator calls APIs on the user's behalf using installation
  credentials.
- In both cases the user can **revoke access at any time** and see what is connected.

## 1.2 Actors

| Actor | Description |
|---|---|
| End user (e.g. Alice) | Owns a Core account; registers apps; consents to integrators; revokes access |
| Core App | First-party web app + resource APIs; system of record for apps/installations/grants |
| Authorization server (Keycloak) | Issues/validates tokens, login, consent storage. Separate deployable concern |
| User App A | User's own server-side application (Case 1 confidential OAuth client) |
| Integrator App B | Third-party platform integrating many users (Case 2 confidential OAuth client) |

## 1.3 Use cases

### UC-1 — User registers own app and calls APIs machine-to-machine
1. User logs in to Core App.
2. User opens **My Apps → Register app**, enters app name, and **selects which APIs**
   (scopes) the app may access.
3. Core creates an OAuth client in Keycloak (user-owned, confidential, service account),
   restricted to exactly the selected scopes. `client_id`/`secret` shown **once**.
4. User configures App A (server-side env) with those credentials.
5. App A (no human present) requests a token: POST {issuer}/protocol/openid-connect/token /token`,
   `grant_type=client_credentials`, `scope=<selected scopes>`, client-secret auth.
6. App A calls `GET /api/v1/...` with `Authorization: Bearer <jwt>`. Only the owning
   user's data, only within granted scopes.
7. Token expires within minutes; App A transparently fetches a fresh one before expiry.
8. User revokes/disables the app in Core at any time → new token requests fail and
   existing tokens are rejected immediately by the resource API.

### UC-2 — Integrator "Connect to Core App" (delegated, then installation)
1. User in Integrator App B clicks **Connect to Core App**.
2. App B generates PKCE verifier/challenge, `state`, `nonce`; stores verifier server-side;
   redirects the browser to Core's scope picker carrying the PKCE challenge etc.
3. Core picker shows integrator identity + **API checkboxes**; user selects APIs and
   continues. (Bootstrap-only permissions such as `installations:write` and
   `offline_access` are requested by the integrator and labelled as setup permissions.)
4. Browser is redirected to Keycloak `/authorize` with the user-selected scopes.
   Keycloak logs the user in if there is no session, then shows its consent screen.
5. On approval Keycloak redirects to App B's registered callback with a single-use code.
6. App B exchanges `code` + `code_verifier` + client secret at `/token` →
   delegated access token + refresh token (+ ID token).
7. App B calls `POST /api/v1/installations` with the delegated Bearer token. Core derives
   allowed scopes **from that JWT**, creates a per-user installation client in Keycloak
   (confidential, service account, capped scopes, user claims stamped — `design.md` §5/§6),
   and returns `client_id`/`secret` once.
8. App B stores the installation secret encrypted, revokes the bootstrap refresh token,
   and from then on calls APIs using installation `client_credentials` tokens.
9. Every API call is audit-logged as *user X, acted by installation Y / app Z*.
10. User revokes the integrator in Core's **Connected Apps** → cascade: delegated consent
    deleted in Keycloak, installation client disabled, registry marked revoked → App B's
    next call/refresh fails and it displays a disconnected/reconnect state.

### UC-3 — Revocation & visibility (both cases)
- Core dashboard lists **My Apps** (UC-1 clients) and **Connected Apps** (delegated
  grants + installations) with granted scopes, creation date, status, and Revoke.
- Revocation takes effect immediately (not only at token expiry) — see `design.md` §9.
- App A and App B must surface a clear disconnected state after revocation; neither may
  silently fall back to any legacy credential.

### UC-4 (stretch/optional) — Legacy contrast endpoint
A single read-only legacy RPC-style endpoint protected by API key + HMAC signature,
marked deprecated (`Deprecation` header), purely to contrast with the OAuth REST APIs.
Implement only if core phases finish early; it must not weaken or bypass any OAuth path.

## 1.4 Functional requirements

| ID | Requirement |
|---|---|
| FR-1 | Keycloak realm `core` with PKCE-S256 code flow, `client_credentials`, refresh rotation, introspection and revocation endpoints working against the pinned Keycloak version |
| FR-2 | Core login via Keycloak (authorization code + PKCE); secure-enough-for-local-PoC session in resource-api |
| FR-3 | App registration (UC-1) with user-selected scopes enforced by Keycloak (unselected scope request → `invalid_scope`) and by a Core registry row |
| FR-4 | Resource APIs: `GET /api/v1/me`, `GET /api/v1/accounts`, `GET /api/v1/transactions`, `POST /api/v1/transactions`, `POST /api/v1/installations` (see `design.md` §7 for exact contract) |
| FR-5 | Per-endpoint scope enforcement; insufficient scope → `403`; missing/invalid/revoked token → `401` |
| FR-6 | JWTs include `user_id` and `email` in all flows (delegated: standard claims; M2M: hardcoded mappers) plus `iss`, `aud=core-api`, `exp`, `scope`, `client_id` |
| FR-7 | Case 2 end-to-end: picker → Keycloak login/consent → code exchange → installation registration → M2M calls on behalf of user |
| FR-8 | Scope capping: installation scopes ⊆ delegated JWT scopes ⊆ user-selected ⊆ integrator client's allowed scopes. Violation attempts (body tampering, extra scope in token request) fail closed |
| FR-9 | Revocation UI + cascade for apps, delegations, installations; immediate effect; audit-logged |
| FR-10 | Audit log in Core UI: actor, on-behalf-of user, client/installation, endpoint, scope, outcome, timestamp |
| FR-11 | App B stores installation secret and (transiently) refresh token encrypted at rest (AES-256-GCM); secrets never returned to browsers or committed to git |
| FR-12 | App A caches access token and refetches before expiry; handles `invalid_client`/`401` by showing disconnected state |

## 1.5 Non-functional & security requirements (OAuth 2.1 profile)

- PKCE **S256 only** (plain rejected at Keycloak client level); verifier 43–128 chars.
- Exact redirect-URI matching; codes single-use, ≤60 s; `state` required on browser flows,
  `nonce` when ID token is used.
- No implicit flow, no resource-owner-password grants, no API-key fallback on `/api/v1/*`.
- Access tokens short-lived (target 5 min PoC / 15 min max); refresh tokens rotating,
  reuse of a rotated refresh token revokes its family (Keycloak setting).
- Client secrets & refresh tokens hashed where Keycloak-managed; hashed/encrypted in app DBs otherwise.
- TLS is out of scope locally (http://localhost) but code must not hardcode assumptions
  that break under https later; note this in READMEs.
- Least privilege: Keycloak admin service account only in `core-resource-api` server env.
- All four repos run as **local processes without Docker** on macOS (see `design.md` §12).

## 1.6 Acceptance criteria (demo script)

1. Alice registers *"Alice Sync App"* in Core, selecting e.g. `accounts:read` only.
   App A configured with the issued secret lists only Alice's accounts.
   App A requesting `transactions:write` is denied.
2. Alice in App B (logged out of Core) clicks **Connect to Core App** → Core login →
   picker (selects `profile:read`, `accounts:read`, `transactions:read`) → Keycloak
   consent → back in App B showing Alice's profile/email, connected via an installation.
3. App B makes API calls as the installation; Core audit log shows
   *on behalf of Alice via installation inst_…* with correct scopes.
4. Alice revokes the integrator in Core → App B's next call fails `401`, App B shows
   disconnected; its stored refresh/installation credentials are useless.
5. Alice revokes *"Alice Sync App"* → App A shows disconnected; new token requests fail
   `invalid_client`; previously issued token rejected immediately (`401`).
6. Negative checks pass: tampered PKCE verifier, reused code, unregistered redirect_uri,
   installation-scope escalation, revoked-refresh replay (see `design.md` §11 test matrix).
7. Fresh-clone local run succeeds by following the runbook (`design.md` §12) with no Docker.

## 1.7 Out of scope

Production IdP hardening (DPoP/mTLS/PAR enforcement beyond noting them), SPAs/mobile
public clients, social login, email verification flows, billing, real payment semantics
(demo transactions only), migrating real legacy users/keys, deploying to cloud.

## 1.8 Assumptions & open questions

| # | Assumption / question | Default taken | Needs user confirmation? |
|---|---|---|---|
| A1 | Demo domain resources | Generic demo domain: profile / accounts / transactions with seeded per-user data. Catalog is one file, renamable to the real domain | Confirm domain names if different |
| A2 | Core App UI home | Inside `core-resource-api` repo (Fastify serving pages) since `core-auth-server` is Keycloak config only | Minor |
| A3 | Git layout | One parent Git repo at `OAuthPKCE_PoC/`; the 4 folders are separate codebases extractable later | Minor |
| A4 | Legacy endpoint (UC-4) | Stretch only | Optional |
| A5 | Keycloak version | Pin latest stable 26.x *at implementation time*; record exact version + tarball in `core-auth-server/README.md` | No |
| A6 | Ports | Keycloak 8080, core 3000, App A 3001, App B 3002, Postgres 5432 | No |
