/**
 * Locks a company while its Cleva bill is unpaid. Same rule as Cleva POS, Loans and the ERP site:
 * suspended or terminated means nobody works; grace is only a warning. The operator console pushes
 * the status (through the provisioning API) on every change and again every night.
 */
import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";

const LOCKED = new Set(["suspended", "terminated"]);
const BILLING_PAGE = "https://app.cleva.rw/onboarding/suspended";

/** Contract shared with the console; the plan and money fields it also sends are not used here. */
const statusSchema = z.object({
  tenant_id: z.string().min(1),
  subdomain: z.string().min(2).max(63).regex(/^[a-z0-9-]+$/),
  status: z.enum(["active", "grace", "suspended", "terminated"]),
  synced_at: z.string().datetime({ offset: true }).optional(),
});

export function isBillingLocked(status) {
  return LOCKED.has(status);
}

/** Set the company's billing status. The company is the one linked before, or matched by its address. */
export async function applyTenantStatus(dbQuery, payload, now = new Date()) {
  const found = await dbQuery(
    `SELECT id::text AS id, billing_synced_at FROM companies
      WHERE console_tenant_id = $1 OR id::text = $1 OR (slug = $2 AND console_tenant_id IS NULL)
      ORDER BY (console_tenant_id = $1) DESC NULLS LAST, (id::text = $1) DESC
      LIMIT 1`,
    [payload.tenant_id, payload.subdomain]
  );
  const company = found.rows[0];
  if (!company) return { ok: false, status: 404, error: "No Farm company for that client" };

  const syncedAt = payload.synced_at ?? now.toISOString();
  if (company.billing_synced_at && new Date(company.billing_synced_at) > new Date(syncedAt)) {
    return { ok: true, skipped: true, companyId: company.id };
  }
  await dbQuery(
    `UPDATE companies SET billing_status = $2, billing_synced_at = $3::timestamptz, console_tenant_id = $4,
            updated_at = now()
      WHERE id = $1::uuid`,
    [company.id, payload.status, syncedAt, payload.tenant_id]
  );
  return { ok: true, skipped: false, companyId: company.id };
}

/** What a signed-in user of this company is refused with, or null when they may continue. */
export function companyRefusal(company, role) {
  if (!company) return null;
  if (company.is_active === false) return { status: 403, body: { error: "Company suspended" } };
  if (!isBillingLocked(company.billing_status)) return null;
  const isAdmin = role === "company_admin";
  const tenant = company.console_tenant_id;
  return {
    status: 402,
    body: {
      code: "subscription_suspended",
      error: isAdmin
        ? "This account is paused because the Cleva bill is unpaid. It opens again once the payment is confirmed."
        : "This account is paused. Ask your admin to pay the Cleva bill.",
      ...(isAdmin ? { payUrl: tenant ? `${BILLING_PAGE}?tenantId=${encodeURIComponent(tenant)}` : BILLING_PAGE } : {}),
    },
  };
}

/**
 * The company check for every signed-in request. Remembers the last answer, so a database hiccup
 * keeps a locked company locked instead of letting it in.
 */
export function createCompanyGate(dbQuery) {
  const last = new Map();
  return async function refusalFor(companyId, role) {
    try {
      const r = await dbQuery(
        `SELECT is_active, billing_status, console_tenant_id FROM companies WHERE id = $1::uuid`,
        [companyId]
      );
      last.set(companyId, r.rows[0] ?? null);
    } catch {
      // Fall through to the last known answer.
    }
    return companyRefusal(last.get(companyId), role);
  };
}

function bearerMatches(header, secret) {
  const given = Buffer.from(header?.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** POST /api/webhooks/tenant-status — the provisioning API's FARM_STATUS_URL points here. */
export function createTenantStatusRouter({ dbQuery, hasDb, secret = () => process.env.PROVISION_API_SECRET }) {
  const router = Router();
  router.post("/", async (req, res) => {
    const expected = secret();
    if (!expected) return res.status(503).json({ error: "Tenant status authentication is not configured" });
    if (!bearerMatches(req.headers.authorization, expected)) return res.status(401).json({ error: "Unauthorized" });
    const parsed = statusSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(422).json({ error: "Bad tenant status payload" });
    if (!hasDb()) return res.status(503).json({ error: "Database unavailable." });
    try {
      const result = await applyTenantStatus(dbQuery, parsed.data);
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ ok: true, company_id: result.companyId, skipped: result.skipped });
    } catch (e) {
      console.error("[ERROR]", "[billing-lock] tenant-status:", e instanceof Error ? e.message : e);
      return res.status(500).json({ error: "Could not save the status" });
    }
  });
  return router;
}
