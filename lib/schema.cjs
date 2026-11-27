module.exports = `
CREATE TABLE IF NOT EXISTS mirazh_users (
 id text PRIMARY KEY, username text UNIQUE NOT NULL, password_hash text NOT NULL,
 role text NOT NULL CHECK (role IN ('owner','editor','viewer')), active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_sessions (
 token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES mirazh_users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_login_limits (
 bucket text PRIMARY KEY, attempts integer NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS mirazh_passkeys (
 id text PRIMARY KEY, user_id text NOT NULL REFERENCES mirazh_users(id) ON DELETE CASCADE,
 public_key text NOT NULL, counter bigint NOT NULL DEFAULT 0, transports jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_challenges (
 id text PRIMARY KEY, challenge text NOT NULL, kind text NOT NULL,
 user_id text REFERENCES mirazh_users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS mirazh_drafts (
 product_id text PRIMARY KEY, content jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_publications (
 product_id text PRIMARY KEY, content jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_audit (
 id text PRIMARY KEY, actor text NOT NULL, action text NOT NULL, product_id text,
 before_content jsonb, after_content jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_session_expiry ON mirazh_sessions(expires_at);
CREATE INDEX IF NOT EXISTS mirazh_audit_created ON mirazh_audit(created_at);
`;
