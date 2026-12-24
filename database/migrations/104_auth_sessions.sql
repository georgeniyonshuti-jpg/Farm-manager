-- Sign-ins that survive a restart. token_hash is the SHA-256 of the token the browser holds,
-- so a copy of this table cannot be used to sign in.
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  -- What Cleva sent at sign-in (role and screens); empty for a Farm password.
  farm_bootstrap jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id);
