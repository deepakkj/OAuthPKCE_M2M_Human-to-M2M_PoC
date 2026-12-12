# user-app-a

Case 1 example: a user's own server-side application. Confidential OAuth client using
`client_credentials` (M2M) — fetches/caches access tokens and calls Core REST APIs
with no human present. No database; credentials via `.env` (see `.env.example`).

**Status: skeleton only — development has not started, pending user approval.**
Specification: `../../docs/design.md` §7.3, Phase 4 in `../../docs/implementation_plan.md`.
Planned port: 3001.
