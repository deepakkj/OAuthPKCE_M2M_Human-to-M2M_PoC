-- 001_init.sql — core DB schema (design.md §8.4). Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS users_mirror (
  id uuid PRIMARY KEY,
  email text UNIQUE NOT NULL,
  given_name text,
  family_name text
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id uuid PRIMARY KEY REFERENCES users_mirror(id) ON DELETE CASCADE,
  display_name text
);

CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users_mirror(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text,
  currency text DEFAULT 'USD',
  balance_cents bigint DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users_mirror(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  amount_cents bigint,
  currency text,
  memo text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_registrations (
  id uuid PRIMARY KEY,
  client_uuid uuid UNIQUE,
  client_id text UNIQUE,
  owner_user_id uuid REFERENCES users_mirror(id) ON DELETE CASCADE,
  owner_email text,
  name text,
  scopes text[],
  status text CHECK (status IN ('active', 'revoked')),
  created_at timestamptz DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS installations (
  id uuid PRIMARY KEY,
  client_uuid uuid UNIQUE,
  client_id text UNIQUE,
  owner_user_id uuid REFERENCES users_mirror(id) ON DELETE CASCADE,
  owner_email text,
  scopes text[],
  status text CHECK (status IN ('active', 'revoked')),
  delegated_client_id text,
  created_at timestamptz DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS consent_records (
  id uuid PRIMARY KEY,
  user_id uuid REFERENCES users_mirror(id) ON DELETE CASCADE,
  client_id text,
  scopes text[],
  installation_id uuid REFERENCES installations(id) ON DELETE SET NULL,
  status text CHECK (status IN ('active', 'revoked')),
  created_at timestamptz DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  ts timestamptz DEFAULT now(),
  actor_type text,
  actor_client_id text,
  on_behalf_of_user_id uuid,
  on_behalf_of_email text,
  action text,
  scope_used text,
  outcome text,
  detail jsonb
);

CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_app_reg_owner ON app_registrations(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_installations_owner ON installations(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_consent_user ON consent_records(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
CREATE INDEX IF NOT EXISTS idx_audit_on_behalf ON audit_log(on_behalf_of_user_id);
