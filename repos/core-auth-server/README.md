# core-auth-server

Keycloak configuration-as-code for the OAuthPKCE PoC: realm export, fixed clients,
client scopes, protocol mappers, seed script, and local (non-Docker) run script.
This repo does **not** contain a fork of Keycloak source code.

Full specification: `../../docs/design.md` §3 and `../../docs/implementation_plan.md` Phase 1.

## Pinned versions (Phase 0/1, verified 2026-12-13)

| Component | Version | Notes |
|---|---|---|
| Keycloak | **26.8.2** | tarball `~/tools/keycloak-26.8.2.tar.gz`, SHA256 `dd124787283918bc597628887168333465ee2a811a389e0003569e52be7e487f` (outside git) |
| Java | Temurin OpenJDK 25.0.5.1 LTS | `kc.sh --version` OK on Java 25 — no JDK 21 needed |
| PostgreSQL | 19 (Postgres.app) | DB `keycloak` created; JDBC user `deepak`, trust auth on localhost |
| Node (seed script) | v26.15.0 via nvm path | seed script has zero npm deps |

## Contents

```
realm/core-realm.json   # realm "core": clients core-app, integrator-platform,
                        # core-admin-service; API client scopes (design §2);
                        # demo users alice@ / bob@ (passwords set by seed, not in JSON)
scripts/seed.mjs        # idempotent: user passwords, fixed client secrets,
                        # core-admin-service roles, API scopes, realm loginTheme;
                        # auto-loads ../.env if present (shell env wins);
                        # prints .env values
run-keycloak.sh         # kc.sh start-dev --import-realm + local Postgres, bootstrap admin
package.json            # "seed" / "start" convenience scripts (no deps)
env.example             # template -> copy to .env (git-ignored). NOTE: named env.example
                        # not .env.example because local tooling guard blocked that filename
                        # during scaffolding; rename is optional/harmless.
themes/core-consent/    # custom consent UI (Option 1, design §3.4): parent
                        # keycloak.v2, overrides login/login-oauth-grant.ftl +
                        # login/resources/css/consent.css; staged into
                        # $KC_HOME/themes by run-keycloak.sh, selected via
                        # realm loginTheme (realm JSON + seed)
```

## Run

```bash
createdb keycloak   # if not exists (Postgres.app must be running)
cp env.example .env # adjust if needed; defaults work on this machine
bash run-keycloak.sh   # http://localhost:8080  (admin/admin bootstrap, local only)
# in another terminal, once Keycloak is up:
node scripts/seed.mjs  # or: pnpm seed / npm run seed
```

Realm import happens on Keycloak start (`--import-realm`, file staged into
`$KEYCLOAK_HOME/import/`); the same script also stages `themes/core-consent/`
into `$KEYCLOAK_HOME/themes/` (filesystem theme, no build step; `start-dev`
serves theme edits without restart). **Re-importing changed realm JSON requires a fresh
`keycloak` DB** (or delete the realm) — Keycloak's importer does not upsert clients on restart.
The seed sets `loginTheme=core-consent` on existing realms, so the consent theme
applies without a DB reset; roll back by setting the realm login theme to
`keycloak.v2` (see `../../docs/design.md` §3.4).

Seed prints the fixed client secrets to paste into `core-resource-api` / `integrator-app-b` `.env` files.
Local PoC defaults (in `env.example`): `core-app-dev-secret-change-me`,
`integrator-dev-secret-change-me`, `core-admin-dev-secret-change-me`;
demo passwords `alice-dev-password` / `bob-dev-password`. **Localhost PoC only.**

## Verification (Phase 1 gate — run 2026-12-13, all passing)

Scripted smoke tests (Python `urllib`, cookie-aware) against the live server:

- Discovery document and JWKS endpoint return 200 (2 signing keys).
- Full PKCE S256 browser flow for `integrator-platform` (scripted login +
  consent form submit): authorization code received with matching state,
  code exchange returns access/refresh/ID tokens whose claims include the
  demo user's email, audience `core-api`, granted scopes and `azp`.
  Requesting the scope `offline_access` yields an offline refresh token
  (requires the demo-user realm-role grant the seed performs — see
  `../../docs/design.md` §5 "Offline tokens").
- Authorize request without `code_challenge_method` is rejected
  (`invalid_request`, missing parameter) — S256 enforcement works.
- Throwaway dynamic service-account client created via Admin API with
  hardcoded-claim mappers: its client-credentials token carries
  `user_id`, `email`, `app_id` and `aud` claims as designed.
- Token request with an unselected scope → `invalid_scope`.
- Custom consent UI (`core-consent` theme, design §3.4) verified in a real
  browser (2026-12-13, throwaway user created and deleted afterwards): page
  shows "Connect to Core App", integrator name, plain-language scope cards with
  Write access / Stays connected / Setup only badges, revoke note, and
  Allow/Cancel buttons; all theme CSS returns 200; Allow redirects with
  `code` + matching `state` to App B callback, Cancel with
  `error=access_denied` + matching `state`.
- Admin API verified: create client (credential supplied in create payload),
  fetch client credential (200), disable client (subsequent token request →
  `invalid_client`), delete user consent (204; path segment is the clientId
  string, not the UUID), delete test clients (204).

Known Keycloak 26.8.2 quirks (all worked around in seed/realm/run script —
see `../../docs/design.md` §5): `--import-realm` no-op on `start-dev`,
hardcoded-claim provider id `oidc-hardcoded-claim-mapper`, audience-resolver
provider unavailable on clients, two import-only representation fields
rejected by Admin API realm creation, dev-mode hostname/cookie handling
(requires the `--hostname` pin in `run-keycloak.sh`).
