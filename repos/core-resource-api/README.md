# core-resource-api

Fastify + TypeScript resource server and Core App UI for the OAuthPKCE PoC:
`/api/v1/*` demo APIs, app registration with user-selected scopes, integrator scope
picker, Connected Apps / revocation, and audit log. Talks to Keycloak (JWKS + Admin API);
never issues tokens itself.

**Status: skeleton only — development has not started, pending user approval.**
Specification: `../../docs/architecture.md`, `../../docs/design.md` (§§4–9),
implementation phases 2, 3 and 5 in `../../docs/implementation_plan.md`.

Planned: port 3000, Postgres database `core`, migrations under `db/migrations/`,
env per `.env.example` in this folder.
