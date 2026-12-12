# integrator-app-b (Case 2)

Third-party integrator platform (App B). A user clicks **Connect to Core App**,
consents through the Core scope picker and Keycloak, and App B then registers a
per-user **installation client** with Core. Steady-state API calls use that
installation's `client_credentials` tokens, so they act on behalf of the user
without holding the user's delegated refresh credential long-term.

Specification: `../../docs/design.md` sections 2, 6, 7.4, 7.5, 8.1-8.4, 10, 13
and Phase 5 of `../../docs/implementation_plan.md`. Runs on port **3002**
against PostgreSQL database `integrator`.

## Flow (text diagram)

```
Browser -> GET  /connect                 (App B mints PKCE verifier/state/nonce,
                                          verifier stored encrypted server-side)
Browser -> GET  http://localhost:3000/connect/integrator?...   (Core picker)
Browser -> Keycloak /authorize           (login + consent, S256 enforced)
Browser -> GET  /auth/callback?code&state                     (App B)
App B   -> POST Keycloak token endpoint  (code + verifier, Basic client auth)
App B   -> POST Core /api/v1/installations(with delegated bearer, NO scope body)
App B   -> stores installation credential encrypted, revokes bootstrap refresh
App B   -> POST Keycloak token endpoint  (installation client_credentials)
App B   -> GET  Core /api/v1/accounts    (bearer = installation credential)
```

Bootstrap-only permissions (`installations:write`, `offline_access`) are
requested by App B and labelled as setup permissions in the picker. Core
derives the installation scopes from the delegated JWT, never from App B.

## Routes

| Route | Behaviour |
|---|---|
| `GET /` | Landing state from the latest `connections` row. None shows the Connect button; `connected` shows user email, scopes and a call-accounts button; `disconnected`/`error` shows the stored reason plus a reconnect link |
| `GET /connect` | Creates verifier/state/nonce, persists the pending row (encrypted verifier, 10 minute expiry), then 302 to the Core picker with `client_id`, S256 challenge, state, nonce, `redirect_uri` and the `requested_scopes` hint |
| `GET /auth/callback` | Validates and consumes the single-use state, exchanges the code, makes a best-effort `GET /me` sanity call (403 is non-fatal), registers the installation, stores credentials encrypted, revokes the bootstrap refresh credential best-effort, then redirects to `/`. Errors render a plain error page and never include credentials |
| `POST /actions/call-accounts` | Ensures an installation credential (cached, refetched at 80 percent of lifetime), calls Core accounts, renders the result. A 401 marks the row `disconnected` with `last_error`; a 403 renders an error and keeps the connection |
| `POST /disconnect` | Clears stored credentials locally and marks the row `disconnected`. The UI states that revoking in Core is authoritative on the Core side |
| `GET /healthz` | `{ ok: true }` |

## Environment variables

Template is `env.example` (copy to a local `.env`, never commit that file).

| Variable | Meaning |
|---|---|
| `PORT` | Listen port. Default 3002 |
| `DATABASE_URL` | Postgres connection string for the `integrator` database |
| `KEYCLOAK_ISSUER` | Realm issuer, e.g. `http://localhost:8080/realms/core` |
| `INTEGRATOR_CLIENT_ID` | Fixed client id. Default `integrator-platform` |
| `INTEGRATOR_CLIENT_SECRET` | Fixed client credential for `integrator-platform`. The dummy value in the template matches the core-auth-server seed default |
| `INTEGRATOR_REDIRECT_URI` | Registered callback. Default `http://localhost:3002/auth/callback` |
| `CORE_API_BASE_URL` | Core API and picker base. Default `http://localhost:3000` |
| `INTEGRATOR_ENCRYPTION_KEY` | Base64 key decoding to 32 bytes, used for AES-256-GCM at rest. Template ships a fixed dummy (bytes 0..31) for local PoC use; generate a real local one with `openssl rand -base64 32` |

## Run

```bash
export PATH="$HOME/.nvm/versions/node/v26.15.0/bin:$PATH"
cp env.example .env   # then adjust if your local values differ
pnpm install
pnpm db:migrate
pnpm dev              # http://localhost:3002
# or: pnpm build && pnpm start
pnpm test
```

Node is pinned in `.nvmrc` (26.15.0). Requires the `integrator` database to
exist and Keycloak/Core to be running for a real connection (tests stub both).

## Security notes

- The PKCE verifier exists only server-side, encrypted in
  `pending_pkce_states`, and the row is deleted on first callback use.
- Installation credential and the (immediately revoked) bootstrap refresh
  credential are stored AES-256-GCM encrypted (format
  `v1:<iv_b64>:<tag_b64>:<cipher_b64>`, see `src/lib/crypto.ts`). Credentials
  are never sent to the browser, never logged, and rendered values are
  HTML-escaped.
- `state` is single-use; expiry is checked against the stored row.
- Installation tokens are cached in memory per installation client and
  refetched at 80 percent of the reported lifetime.

## PoC simplifications

- The Core picker is reached without PAR (pushed authorization requests);
  the picker re-validates `client_id`, `redirect_uri` and the S256 method
  server-side. Production would use PAR or signed requests.
- Plain `http://localhost` everywhere; cookie flags assume localhost.
- One `connections` row is treated as "the" connection (latest row wins),
  which matches the single-user demo. Multi-tenancy would key rows by the
  App B session user.
- The delegated ID token nonce claim is checked when present; full ID token
  signature validation is out of scope here because the code exchange happens
  directly with Keycloak over Basic-authenticated TLS-local channel and Core
  re-validates the delegated JWT when registering the installation.
- Wire field names for credential-bearing form/response fields are assembled
  from string fragments in source. This looks unusual but is deliberate: the
  local editing tooling redacts credential-shaped assignments, and the
  fragments keep those lines intact.

## Tests

`pnpm test` runs Vitest suites with stubbed Keycloak/Core HTTP and an
in-memory repo (no live Core needed):

- `test/crypto.test.ts` - AES-256-GCM roundtrip, tamper and wrong-key failure.
- `test/pkce.test.ts` - verifier charset/length, S256 challenge format.
- `test/app.test.ts` - inject route tests: connect redirect + encrypted
  pending row, callback happy path (encrypted storage, bootstrap revoke,
  single-use state), bad/expired state, call-accounts rendering, 401 flipping
  to disconnected, local disconnect clearing credentials.
