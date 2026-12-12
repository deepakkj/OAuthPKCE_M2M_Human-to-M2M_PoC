# Docs Index & Handover Brief (read this first)

This folder is the complete knowledge base for the OAuthPKCE_PoC project. It was written
so that **another AI model / developer with no prior conversation context can implement
the PoC end-to-end from these documents alone**. Do not rely on the original chat.

## Read order

| # | File | Contents |
|---|---|---|
| 1 | `requirements.md` | Business problem, use cases, functional/non-functional requirements, acceptance criteria, demo script, security requirements, assumptions & open questions |
| 2 | `architecture.md` | System context, repo layout, component responsibilities, trust boundaries, sequence flows, key decisions (ADRs), risks |
| 3 | `design.md` | Implementable detail: Keycloak realm/clients/scopes/mappers, JWT claims, DB schemas, API contract, endpoint logic, revocation mechanics, env vars, seed data, no-Docker local setup |
| 4 | `implementation_plan.md` | Phased task checklists per repo, gates, verification steps, local run order, definition of done, handover rules for the implementing model |

## Current status & gate

- ✅ Requirements/architecture/design/plan documented (this folder).
- ✅ Repo skeleton folders created under `../repos/` with placeholder READMEs only.
- ✅ Parent folder git-initialised.
- ▶️ **Development started 2026-12-13** (user said go). Phase 0 (environment) and
  Phase 1 (Keycloak 26.8.2 realm/seed + Admin API verification) complete and committed;
  Phases 2–5 being built by parallel worker sub-agents against the frozen contracts.
  See `implementation_plan.md` as-built notes. Keycloak 26.8.2 quirks found in Phase 1
  are recorded in `design.md` §5 — read that before touching Admin API code.

## Non-negotiable decisions (summary; rationale in `architecture.md` §7)

1. TypeScript + **Fastify** in all three Node repos. `core-auth-server` is Keycloak
   configuration-as-code, not a Keycloak fork.
2. **Keycloak** is the sole authorization server (realm `core`). No hand-rolled OAuth.
3. **PostgreSQL** everywhere. **No Docker / docker-compose** — local processes only.
4. Case 2 uses **`authorization_code` + PKCE (S256)**, then the delegated token is used
   **once** to register a per-user installation client (option b); steady-state integrator
   calls use that installation's `client_credentials` tokens.
5. Users pick API scopes themselves: at app registration (Case 1) and on the Core-hosted
   scope picker before Keycloak consent (Case 2). Installation scopes are capped to the
   user-selected subset, enforced server-side from the JWT — never trusted from App B.
6. Access-token JWTs always carry `user_id` and `email` claims (delegated tokens via
   standard claims; M2M tokens via per-client hardcoded-claim mappers — see `design.md` §6).
7. Revocation is immediate: resource-api checks registry status on every request in
   addition to JWT validity (`design.md` §9).

## Environment facts discovered on this machine (2026-12-12)

- Working dir: `/Users/deepak/Projects/OAuthPKCE_PoC` (macOS, zsh).
- Node exists via nvm (`~/.nvm/versions/node/v26.15.0/bin/node`) but is **not on the
  default non-interactive PATH** — setup must source nvm or use the full path; recommend
  pinning a current LTS in `.nvmrc` per repo.
- Homebrew is available (`/opt/homebrew/bin/brew`).
- **PostgreSQL 19 is installed via Postgres.app** (server running; client at
  `/Applications/Postgres.app/Contents/Versions/latest/bin/psql`, not on the default
  PATH). The brew `postgresql@16` install in Phase 0 is therefore unnecessary — use
  Postgres.app, but create the `keycloak`/`core`/`integrator` databases in Phase 0.
- **Java is installed: Temurin OpenJDK 25.0.5.1 LTS** at
  `/Library/Java/JavaVirtualMachines/temurin-25.jdk` (`JAVA_HOME` via
  `/usr/libexec/java_home`). Phase 0 must verify the pinned Keycloak version supports
  Java 25; if not, install JDK 21 alongside (multiple JDKs coexist fine on macOS) and
  point `JAVA_HOME` at it. Phase 0 also downloads the pinned Keycloak tarball locally.
- Git identity is configured (`Deepak Kumar Jain`); the docs/scaffolding stage is committed.
- **Development started 2026-12-13** at the user's instruction ("start the development
  as mentioned in /Users/deepak/Projects/OAuthPKCE_PoC folder").
- `docs/` and `repos/` pre-existed and were empty; `.DS_Store` files may appear — covered
  by the root `.gitignore`.

## How the implementing model should work

**Required execution mode:** parent-orchestrated multi-agent workflow — the parent agent
owns gates/contracts/integration/commits and spawns parallel worker + tester sub-agents
on disjoint repos/units (see `implementation_plan.md` §"Agent execution strategy" for
roles, parallel blocks, and concurrency limits). Sequential gates (environment,
Keycloak verification, integrated demo) stay parent-owned.

Follow `implementation_plan.md` phase gates. After each phase: run its verification
steps, record actual versions/URLs in the relevant repo README, and amend these docs if
implementation forced a deviation (note it as an ADR amendment, don't silently drift).
Never commit `.env` files, client secrets, or Keycloak admin credentials.
