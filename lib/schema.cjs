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
CREATE TABLE IF NOT EXISTS mirazh_orders (
 id text PRIMARY KEY, number text UNIQUE NOT NULL, access_hash text NOT NULL,
 status text NOT NULL CHECK (status IN ('awaiting_approval','awaiting_payment','pending','paid','partially_refunded','refunded','cancelled')),
 currency text NOT NULL DEFAULT 'RUB', amount integer NOT NULL CHECK (amount > 0), items jsonb NOT NULL, customer jsonb NOT NULL DEFAULT '{}',
 description text NOT NULL, paid_amount integer NOT NULL DEFAULT 0, refunded_amount integer NOT NULL DEFAULT 0, last_error text,
 created_by text NOT NULL, approved_by text, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_payments (
 id text PRIMARY KEY, order_id text NOT NULL REFERENCES mirazh_orders(id), provider text NOT NULL, provider_payment_id text UNIQUE,
 idempotence_key text UNIQUE NOT NULL, amount integer NOT NULL CHECK (amount > 0), currency text NOT NULL DEFAULT 'RUB',
 status text NOT NULL CHECK (status IN ('creating','pending','waiting_for_capture','succeeded','canceled','failed')),
 method text, requested_method text, test boolean, income_amount integer, fee integer, confirmation_url text,
 cancel_party text, cancel_reason text, error text, created_by text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz
);
CREATE TABLE IF NOT EXISTS mirazh_refunds (
 id text PRIMARY KEY, order_id text NOT NULL REFERENCES mirazh_orders(id), payment_id text NOT NULL REFERENCES mirazh_payments(id),
 provider_refund_id text UNIQUE, idempotence_key text UNIQUE NOT NULL, amount integer NOT NULL CHECK (amount > 0), items jsonb,
 status text NOT NULL CHECK (status IN ('awaiting_approval','creating','pending','succeeded','canceled','rejected','failed')),
 reason text NOT NULL, error text, requested_by text NOT NULL, approved_by text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_payment_log (
 id text PRIMARY KEY, order_id text, entity text NOT NULL, entity_id text NOT NULL, from_status text, to_status text,
 source text NOT NULL, actor text, detail jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_webhooks (
 id text PRIMARY KEY, event text NOT NULL, object_id text NOT NULL, result text, received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_photos (
 id text PRIMARY KEY, product_id text NOT NULL, label text, mime text NOT NULL, data text NOT NULL, position integer NOT NULL DEFAULT 0,
 created_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_leads (
 id text PRIMARY KEY, number text UNIQUE NOT NULL, kind text NOT NULL CHECK (kind IN ('order','consult','coop')),
 status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_work','done','canceled')),
 name text, phone text, email text, details jsonb NOT NULL, total integer, note text, handled_by text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_customers (
 id text PRIMARY KEY, phone_key text UNIQUE, phone text, email text, name text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_customer_leads (lead_id text PRIMARY KEY, customer_id text NOT NULL);
CREATE TABLE IF NOT EXISTS mirazh_visitor_customers (visitor_id text PRIMARY KEY, customer_id text NOT NULL);
CREATE TABLE IF NOT EXISTS mirazh_lead_tokens (lead_id text PRIMARY KEY, token_hash text UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS mirazh_events (
 id text PRIMARY KEY, visitor_id text, customer_id text, kind text NOT NULL, product_id text, data jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_events_customer ON mirazh_events(customer_id);
CREATE INDEX IF NOT EXISTS mirazh_events_visitor ON mirazh_events(visitor_id);
CREATE TABLE IF NOT EXISTS mirazh_ai_cache (key text PRIMARY KEY, reply text NOT NULL, handoff boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS mirazh_feedback (
 id text PRIMARY KEY, order_id text NOT NULL REFERENCES mirazh_leads(id), product_id text NOT NULL,
 original_text text NOT NULL, rating integer CHECK(rating BETWEEN 1 AND 5), display_name text NOT NULL,
 consent boolean NOT NULL DEFAULT false, consent_at timestamptz, content_hash text NOT NULL,
 state text NOT NULL DEFAULT 'private' CHECK(state IN ('private','pending','published','rejected','withdrawn')),
 reason text, created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz,
 UNIQUE(order_id,product_id,content_hash)
);
CREATE TABLE IF NOT EXISTS mirazh_cx_events (id text PRIMARY KEY, order_id text NOT NULL REFERENCES mirazh_leads(id), kind text NOT NULL, source text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS mirazh_ai_usage (id text PRIMARY KEY, chat_hash text NOT NULL, model text NOT NULL, status text NOT NULL, input_tokens bigint, output_tokens bigint, cached_tokens bigint, total_tokens bigint, elapsed_ms integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS mirazh_ai_usage_created ON mirazh_ai_usage(created_at);
CREATE TABLE IF NOT EXISTS mirazh_tg_inbox (
 id text PRIMARY KEY, chat_key text NOT NULL, seq bigserial NOT NULL, payload jsonb NOT NULL,
 delivered boolean NOT NULL DEFAULT false, received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_tg_inbox_pending ON mirazh_tg_inbox(chat_key, delivered, seq);
CREATE TABLE IF NOT EXISTS mirazh_tg_chat_lock (chat_key text PRIMARY KEY, holder text NOT NULL, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS mirazh_ai_delay_queue (
 id text PRIMARY KEY, chat_key text NOT NULL, channel text NOT NULL DEFAULT 'telegram', kind text NOT NULL DEFAULT 'normal',
 payload jsonb NOT NULL DEFAULT '{}', messages jsonb NOT NULL DEFAULT '[]', status text NOT NULL DEFAULT 'pending',
 run_at timestamptz NOT NULL, ack_sent boolean NOT NULL DEFAULT false, cancel_reason text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_ai_delay_due ON mirazh_ai_delay_queue(status, run_at);
CREATE INDEX IF NOT EXISTS mirazh_ai_delay_chat ON mirazh_ai_delay_queue(chat_key, status);
CREATE TABLE IF NOT EXISTS mirazh_ai_messages (id text PRIMARY KEY, chat_key text NOT NULL, seq bigserial NOT NULL, role text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS mirazh_ai_messages_chat ON mirazh_ai_messages(chat_key, seq);
CREATE TABLE IF NOT EXISTS mirazh_ai_chats (chat_key text PRIMARY KEY, history jsonb NOT NULL DEFAULT '[]', paused_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS mirazh_ai_state (chat_key text PRIMARY KEY, state jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS mirazh_ai_knowledge (
 id text PRIMARY KEY, section text NOT NULL, question text NOT NULL, answer text NOT NULL, keywords text NOT NULL DEFAULT '', product_id text,
 source text NOT NULL DEFAULT 'manual', active boolean NOT NULL DEFAULT true, uses integer NOT NULL DEFAULT 0, lead_number text,
 created_by text, updated_by text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz
);
CREATE TABLE IF NOT EXISTS mirazh_ai_log (
 id text PRIMARY KEY, chat_key text, channel text, kind text NOT NULL DEFAULT 'answer', source text, handoff boolean NOT NULL DEFAULT false,
 reason text, rejected text, topic text, question text, gap boolean NOT NULL DEFAULT false, kb text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_ai_log_created ON mirazh_ai_log(created_at);
CREATE TABLE IF NOT EXISTS mirazh_push_subs (
 endpoint text PRIMARY KEY, keys jsonb NOT NULL, user_id text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_push_sent (
 notification_id text PRIMARY KEY, sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_notifications (
 id text PRIMARY KEY, dedupe_key text UNIQUE NOT NULL, category text NOT NULL, severity text NOT NULL, title text NOT NULL, body text NOT NULL,
 order_id text, read_at timestamptz, telegram_status text NOT NULL DEFAULT 'queued', telegram_attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE mirazh_notifications ADD COLUMN IF NOT EXISTS photo text;
ALTER TABLE mirazh_notifications ADD COLUMN IF NOT EXISTS reply_markup jsonb;
CREATE TABLE IF NOT EXISTS mirazh_settings (
 key text PRIMARY KEY, value jsonb NOT NULL, updated_by text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_payments_order ON mirazh_payments(order_id);
CREATE INDEX IF NOT EXISTS mirazh_refunds_order ON mirazh_refunds(order_id);
CREATE INDEX IF NOT EXISTS mirazh_payment_log_order ON mirazh_payment_log(order_id);
CREATE INDEX IF NOT EXISTS mirazh_notifications_created ON mirazh_notifications(created_at);
CREATE INDEX IF NOT EXISTS mirazh_session_expiry ON mirazh_sessions(expires_at);
CREATE INDEX IF NOT EXISTS mirazh_audit_created ON mirazh_audit(created_at);
CREATE TABLE IF NOT EXISTS mirazh_reviews (
 id text PRIMARY KEY, fingerprint text UNIQUE NOT NULL, content jsonb NOT NULL,
 status text NOT NULL CHECK (status IN ('draft','published','hidden')),
 revision integer NOT NULL DEFAULT 1, updated_by text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_reviews_status ON mirazh_reviews(status);
CREATE TABLE IF NOT EXISTS mirazh_review_media (
 id text PRIMARY KEY, data text NOT NULL, created_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
`;
