# user-app-a

Case 1 example (design §7.3, requirements UC-1 / FR-3 / FR-12): a user's own
server-side application acting as a confidential OAuth client with **no human
in the loop**.

## What this is (Case 1, M2M)

The user registers their own app in the Core UI ("My Apps → Register app") and
picks which APIs (scopes) it may use. Core creates a Keycloak client for it
(service-account only) and shows its `client_id` / credential **once**. The
user pastes those values into this app's local env file. From then on, this
app by itself:

1. Requests a short-lived access credential from Keycloak using the
   `client_credentials` grant (HTTP Basic client authentication,
   `scope` taken from `APP_A_SCOPES`).
2. Calls Core REST APIs (`GET /api/v1/accounts`) with that bearer credential.
3. Caches the credential in memory and refetches it at 80% of its TTL or
   30 seconds before expiry, whichever comes first — so calls keep working
   across expirations with no human present.

There is **no database** (design §8.4): configuration comes from the env file
and the last call result is kept in memory only. If the user revokes the app
in Core, Keycloak rejects new credential requests (`invalid_client`) and the
Core API rejects existing credentials (401) — this app then shows a clear
**Disconnected** state. It never falls back to any legacy credential.

The status page at `/` shows the configured `client_id` (never the
credential), the cached credential's expiry state, and the last call result
or error. Buttons/routes:

| Route | Behaviour |
|---|---|
| `GET /` | Status page (connection state, expiry, last result) |
| `POST /actions/fetch-accounts` (alias `GET /run`) | Ensure a valid credential, fetch accounts, render result |
| `GET /healthz` | `200 {"ok":true}` |

## Environment variables

Copy `env.example` to your local env file and fill in the real values there.
The local file is git-ignored; never commit it or paste real credentials into
`env.example`.

| Variable | Meaning | Example |
|---|---|---|
| `PORT` | Port this app listens on | `3001` |
| `KEYCLOAK_ISSUER` | Issuer base URL; credentials are requested from `{issuer}/protocol/openid-connect/token` | `http://localhost:8080/realms/core` |
| `CORE_API_BASE_URL` | Base URL of `core-resource-api` | `http://localhost:3000` |
| `APP_A_CLIENT_ID` | `client_id` issued at Core registration | `user-app-<uuid>` |
| `APP_A_CLIENT_SECRET` | Credential issued at the same registration moment (shown once) | _(local env file only)_ |
| `APP_A_SCOPES` | Space-separated scopes to request; must be ⊆ scopes chosen at registration | `accounts:read` |

## How the registration credential gets configured

1. In the Core UI, log in and open **My Apps → Register app**. Enter an app
   name and tick only the APIs this app needs (e.g. `accounts:read` only).
2. Core shows the new `client_id` and credential **once**. Copy both.
3. Put `client_id` in `APP_A_CLIENT_ID` and the credential in
   `APP_A_CLIENT_SECRET` in this app's local env file, set `APP_A_SCOPES` to
   the scopes you selected, then (re)start this app.
4. Open `http://localhost:3001/` and click **Fetch accounts**. If the app is
   later revoked in Core, this page switches to Disconnected; register a new
   app in Core and repeat from step 2 to reconnect.

## Run

Prerequisite: Node 26.15.0 is pinned in `.nvmrc` (via nvm).

```bash
pnpm install
cp env.example .env   # then edit .env with the values from Core registration
pnpm dev              # tsx watch on port 3001
# or: pnpm build && pnpm start
pnpm test             # vitest (offline; stubbed fetch/clients, no Keycloak/Core needed)
```

## PoC simplifications

- Everything runs over plain `http://localhost` — no TLS locally. The code
  keeps base URLs configurable, so pointing the same code at `https://`
  endpoints later needs only env changes.
- State is in-memory only: restarting the app loses the cached credential
  and last-result display (a fresh credential is fetched on demand).
- The status page is a single server-rendered HTML page (no frontend
  toolchain), sufficient for the demo.
- Scope authority is enforced by Keycloak (client optional scopes) and by
  Core on every API call; this app simply requests `APP_A_SCOPES` and
  surfaces Keycloak/Core errors verbatim (e.g. `invalid_client`,
  `invalid_scope`, 401).

Specification: `../../docs/design.md` §2 (scopes), §6 (claims), §7.3 (routes),
§7.5 (errors), §8.4/§13 (env); Phase 4 gate in
`../../docs/implementation_plan.md`.
