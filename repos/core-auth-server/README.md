# core-auth-server

Keycloak configuration-as-code for the OAuthPKCE PoC: realm export, fixed clients,
client scopes, protocol mappers, seed script, and local (non-Docker) run script.
This repo does **not** contain a fork of Keycloak source code.

**Status: skeleton only — development has not started, pending user approval.**
Full specification: `../../docs/design.md` §3 and `../../docs/implementation_plan.md` Phase 1.

Planned contents:

```
realm/core-realm.json   # realm "core": clients core-app, integrator-platform,
                        # core-admin-service; scopes from design §2
scripts/seed.*          # idempotent seed: demo users Alice/Bob, fixed-client secrets
run-keycloak.sh         # kc.sh start-dev --import-realm with local Postgres
themes/                 # only if custom login/consent theming proves necessary
```

Prerequisites (Phase 0): Java — Temurin 25 LTS is installed (`JAVA_HOME` via
`/usr/libexec/java_home`); verify pinned Keycloak supports it, else install JDK 21 alongside.
PostgreSQL 16 with database `keycloak`, pinned Keycloak 26.x tarball in `~/tools/`.
Run order and env vars: see `../../docs/design.md` §12–13. Record the exact versions
used here during implementation.
