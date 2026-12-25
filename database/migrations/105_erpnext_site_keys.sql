-- ERPNext API key per Cleva ERP site (by address; several companies can share one site).
-- The secret is encrypted with ERP_KEYS_ENCRYPTION_KEY, which is never in the database.
CREATE TABLE IF NOT EXISTS erpnext_site_keys (
  origin text PRIMARY KEY,
  api_key text NOT NULL,
  api_secret_enc text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
