# integrator-app-b

Case 2 example: third-party integrator platform. "Connect to Core App" button →
`authorization_code` + PKCE (S256) via Core picker + Keycloak → registers a per-user
installation client → calls Core APIs on the user's behalf with installation
`client_credentials`. Credentials stored encrypted (AES-256-GCM) in Postgres
database `integrator`.

**Status: skeleton only — development has not started, pending user approval.**
Specification: `../../docs/design.md` §§7.4, 8.2–8.4, 10; Phase 5 in
`../../docs/implementation_plan.md`. Planned port: 3002.
