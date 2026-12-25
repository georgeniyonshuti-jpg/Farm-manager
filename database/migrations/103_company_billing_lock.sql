-- The company's Cleva bill, as pushed by the operator console (POST /api/webhooks/tenant-status).
-- Kept apart from is_active, which is Cleva's own on/off switch: a nightly billing push must not
-- switch a company back on that Cleva turned off by hand.
--
-- Undo, by hand after a backup: remove these three columns from companies.

ALTER TABLE companies ADD COLUMN IF NOT EXISTS console_tenant_id TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_status TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_synced_at TIMESTAMPTZ;
