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
ALTER TABLE mirazh_photos ADD COLUMN IF NOT EXISTS interior_size text;
CREATE UNIQUE INDEX IF NOT EXISTS mirazh_one_verified_interior ON mirazh_photos(product_id) WHERE label = 'Интерьер: проверено';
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
CREATE TABLE IF NOT EXISTS mirazh_ai_state (chat_key text PRIMARY KEY, state jsonb NOT NULL DEFAULT '{}', version integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now());
-- Старые базы: колонка версии для оптимистичной блокировки (идемпотентно).
ALTER TABLE mirazh_ai_state ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 0;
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
CREATE TABLE IF NOT EXISTS mirazh_settings (
 key text PRIMARY KEY, value jsonb NOT NULL, updated_by text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_payments_order ON mirazh_payments(order_id);
CREATE INDEX IF NOT EXISTS mirazh_refunds_order ON mirazh_refunds(order_id);
CREATE INDEX IF NOT EXISTS mirazh_payment_log_order ON mirazh_payment_log(order_id);
-- Фото товара в уведомлении владельцу (карточка готового клиента уходит фотографией ковра).
ALTER TABLE mirazh_notifications ADD COLUMN IF NOT EXISTS photo text;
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
CREATE TABLE IF NOT EXISTS mirazh_stock_variants (
 variant_id text PRIMARY KEY, product_id text NOT NULL, size_label text NOT NULL,
 supplier text, supplier_sku text, supplier_url text,
 purchase_price integer, retail_price integer,
 qty integer, supplier_status text,
 status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('in','low','out','order','unknown')),
 source text NOT NULL DEFAULT 'supplier',
 checked_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_stock_variants_product ON mirazh_stock_variants(product_id);
CREATE INDEX IF NOT EXISTS mirazh_stock_variants_status ON mirazh_stock_variants(status);
CREATE TABLE IF NOT EXISTS mirazh_stock_history (
 id text PRIMARY KEY, variant_id text NOT NULL, product_id text NOT NULL,
 qty integer, status text NOT NULL, source text NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_stock_history_variant ON mirazh_stock_history(variant_id, checked_at DESC);
ALTER TABLE mirazh_stock_history ADD COLUMN IF NOT EXISTS purchase_price integer;
ALTER TABLE mirazh_stock_history ADD COLUMN IF NOT EXISTS retail_price integer;
-- Журнал изменений у поставщика: одна строка на вид изменения и день (повторный обход не дублирует).
CREATE TABLE IF NOT EXISTS mirazh_supplier_changes (
 id text PRIMARY KEY, run_at timestamptz NOT NULL DEFAULT now(), run_day date NOT NULL DEFAULT current_date,
 host text, kind text NOT NULL, ref text NOT NULL, title text,
 counts jsonb NOT NULL DEFAULT '{}', data jsonb NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX IF NOT EXISTS mirazh_supplier_changes_dedupe ON mirazh_supplier_changes(kind, ref, run_day);
CREATE TABLE IF NOT EXISTS mirazh_supplier_collections (
 id text PRIMARY KEY, host text NOT NULL, title text NOT NULL, country text,
 models integer NOT NULL DEFAULT 0, sizes integer NOT NULL DEFAULT 0,
 samples jsonb NOT NULL DEFAULT '[]',
 state text NOT NULL DEFAULT 'new' CHECK (state IN ('new','approved','ignored','priced')),
 price_per_m2 integer, notified_at timestamptz, decided_at timestamptz, decided_by text,
 first_seen timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_supplier_collections_state ON mirazh_supplier_collections(state, first_seen DESC);
CREATE TABLE IF NOT EXISTS mirazh_sync_runs (
 id text PRIMARY KEY, source text NOT NULL, status text NOT NULL DEFAULT 'running',
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 stats jsonb NOT NULL DEFAULT '{}', error text
);
CREATE INDEX IF NOT EXISTS mirazh_sync_runs_started ON mirazh_sync_runs(started_at DESC);
CREATE TABLE IF NOT EXISTS mirazh_restock_subs (
 id text PRIMARY KEY, product_id text NOT NULL, size_label text,
 contact_type text NOT NULL CHECK (contact_type IN ('telegram','phone')),
 telegram_chat text, phone text, name text,
 token_hash text UNIQUE NOT NULL,
 state text NOT NULL DEFAULT 'awaiting_confirm' CHECK (state IN ('awaiting_confirm','active','notified','converted','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(), confirmed_at timestamptz, notified_at timestamptz
);
CREATE INDEX IF NOT EXISTS mirazh_restock_subs_product ON mirazh_restock_subs(product_id);
CREATE INDEX IF NOT EXISTS mirazh_restock_subs_state ON mirazh_restock_subs(state);
CREATE TABLE IF NOT EXISTS mirazh_infra (
 id text PRIMARY KEY, kind text NOT NULL, name text NOT NULL, provider text, url text, account_url text,
 amount integer, currency text NOT NULL DEFAULT 'RUB', period text NOT NULL DEFAULT 'monthly',
 paid_until timestamptz, reminder_days integer[] NOT NULL DEFAULT '{30,7,3,1,0}',
 responsible text, note text, active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_infra_payments (
 id text PRIMARY KEY, infra_id text NOT NULL, amount integer, paid_at timestamptz NOT NULL DEFAULT now(),
 kind text NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual','confirmed_in_bot')),
 note text, actor text
);
CREATE INDEX IF NOT EXISTS mirazh_infra_payments_infra ON mirazh_infra_payments(infra_id, paid_at DESC);
CREATE TABLE IF NOT EXISTS mirazh_infra_reminders (
 id text PRIMARY KEY, infra_id text NOT NULL, due_at timestamptz NOT NULL, days_left integer NOT NULL,
 state text NOT NULL DEFAULT 'sent' CHECK (state IN ('sent','paid','snoozed')),
 dedupe_key text UNIQUE NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), acted_at timestamptz
);
CREATE INDEX IF NOT EXISTS mirazh_infra_reminders_infra ON mirazh_infra_reminders(infra_id, due_at DESC);
CREATE TABLE IF NOT EXISTS mirazh_ai_thresholds (
 id text PRIMARY KEY, period text NOT NULL, threshold integer NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(period, threshold)
);
CREATE TABLE IF NOT EXISTS mirazh_notify_buttons (
 dedupe_key text PRIMARY KEY, keyboard jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mirazh_seo_articles (
 id text PRIMARY KEY, slug text UNIQUE NOT NULL, category text NOT NULL,
 title text NOT NULL, description text NOT NULL, h1 text NOT NULL, lead text NOT NULL DEFAULT '',
 body jsonb NOT NULL, faq jsonb NOT NULL DEFAULT '[]', products jsonb NOT NULL DEFAULT '[]',
 product_query jsonb, cover jsonb, keywords jsonb NOT NULL DEFAULT '[]',
 status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','published','archived')),
 publish_at timestamptz, published_at timestamptz, version integer NOT NULL DEFAULT 1,
 source text NOT NULL DEFAULT 'agent', quality jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_seo_articles_status ON mirazh_seo_articles(status);
CREATE TABLE IF NOT EXISTS mirazh_seo_revisions (
 id text PRIMARY KEY, article_id text NOT NULL, slug text NOT NULL, version integer NOT NULL,
 snapshot jsonb NOT NULL, reason text NOT NULL, actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_seo_revisions_slug ON mirazh_seo_revisions(slug);
CREATE TABLE IF NOT EXISTS mirazh_seo_tasks (
 id text PRIMARY KEY, kind text NOT NULL, dedupe_key text UNIQUE NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','skipped')),
 run_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0, last_error text, result jsonb,
 started_at timestamptz, finished_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_seo_tasks_due ON mirazh_seo_tasks(status, run_at);
CREATE TABLE IF NOT EXISTS mirazh_seo_log (
 id text PRIMARY KEY, kind text NOT NULL, level text NOT NULL DEFAULT 'info', message text NOT NULL,
 data jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mirazh_seo_log_at ON mirazh_seo_log(created_at);
CREATE TABLE IF NOT EXISTS mirazh_seo_snapshots (
 id text PRIMARY KEY, source text NOT NULL, day text NOT NULL, data jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (source, day)
);
`;
