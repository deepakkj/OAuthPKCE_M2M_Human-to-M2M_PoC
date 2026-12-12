-- integrator-app-b schema (design.md §8.4 exactly).
CREATE TABLE IF NOT EXISTS connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  user_email text,
  scopes text[],
  installation_id text,
  installation_client_id text,
  installation_secret_enc text,
  bootstrap_refresh_enc text NULL,
  status text CHECK (status IN ('connected', 'disconnected', 'error')),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pending_pkce_states (
  state text PRIMARY KEY,
  verifier_enc text,
  nonce text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
