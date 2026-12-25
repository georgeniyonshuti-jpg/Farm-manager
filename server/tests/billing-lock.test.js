import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import {
  applyTenantStatus,
  companyRefusal,
  createCompanyGate,
  createTenantStatusRouter,
} from "../src/services/tenant/billingLock.js";

const ID = "11111111-1111-4111-8111-111111111111";
let company;
/** Answers the module's three statements from one in-memory company. */
async function dbQuery(sql, params) {
  if (/^\s*SELECT id::text/.test(sql)) {
    const [tenant, slug] = params;
    const hit =
      company.console_tenant_id === tenant || company.id === tenant || (company.slug === slug && !company.console_tenant_id);
    return { rows: hit ? [{ id: company.id, billing_synced_at: company.billing_synced_at }] : [] };
  }
  if (/^\s*UPDATE companies/.test(sql)) {
    [, company.billing_status, company.billing_synced_at, company.console_tenant_id] = params;
    return { rows: [] };
  }
  return { rows: [company] };
}

beforeEach(() => {
  company = { id: ID, slug: "acme", is_active: true, billing_status: null, console_tenant_id: null, billing_synced_at: null };
});

describe("billing lock", () => {
  it("locks on suspended and terminated, not on grace or active", () => {
    for (const status of ["suspended", "terminated"]) {
      assert.equal(companyRefusal({ ...company, billing_status: status }, "manager").status, 402);
    }
    for (const status of [null, "active", "grace"]) {
      assert.equal(companyRefusal({ ...company, billing_status: status }, "manager"), null);
    }
  });

  it("only the company admin is shown where to pay", () => {
    const locked = { ...company, billing_status: "suspended", console_tenant_id: "t 1" };
    assert.match(companyRefusal(locked, "company_admin").body.payUrl, /tenantId=t%201$/);
    assert.equal(companyRefusal(locked, "laborer").body.payUrl, undefined);
  });

  it("a payment opens the bill lock but not Cleva's own switch", async () => {
    company.is_active = false;
    await applyTenantStatus(dbQuery, { tenant_id: "t1", subdomain: "acme", status: "active" });
    assert.equal(companyRefusal(company, "manager").status, 403);
  });

  it("skips a push older than the last one, and one from another client", async () => {
    await applyTenantStatus(dbQuery, { tenant_id: "t1", subdomain: "acme", status: "suspended", synced_at: "2026-12-02T00:00:00Z" });
    const old = await applyTenantStatus(dbQuery, { tenant_id: "t1", subdomain: "acme", status: "active", synced_at: "2026-12-01T00:00:00Z" });
    assert.equal(old.skipped, true);
    assert.equal(company.billing_status, "suspended");
    assert.equal((await applyTenantStatus(dbQuery, { tenant_id: "t2", subdomain: "acme", status: "active" })).status, 404);
  });

  it("stays locked when the database stops answering", async () => {
    let up = true;
    const refusalFor = createCompanyGate(async (...a) => {
      if (!up) throw new Error("down");
      return dbQuery(...a);
    });
    company.billing_status = "suspended";
    assert.equal((await refusalFor(ID, "manager")).status, 402);
    up = false;
    assert.equal((await refusalFor(ID, "manager")).status, 402);
  });
});

describe("POST /api/webhooks/tenant-status", () => {
  let server;
  let url;
  before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/webhooks/tenant-status", createTenantStatusRouter({ dbQuery, hasDb: () => true, secret: () => "s3" }));
    await new Promise((resolve) => (server = app.listen(0, resolve)));
    url = `http://127.0.0.1:${server.address().port}/api/webhooks/tenant-status`;
  });
  after(() => server.close());
  const push = (body, secret = "s3") =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
    });

  it("needs the shared secret and a valid status", async () => {
    assert.equal((await push({ tenant_id: "t1", subdomain: "acme", status: "suspended" }, "nope")).status, 401);
    assert.equal((await push({ tenant_id: "t1", subdomain: "acme", status: "paused" })).status, 422);
    assert.equal(company.billing_status, null);
  });

  it("takes the console's full payload and locks the company", async () => {
    const res = await push({
      tenant_id: "t1", subdomain: "acme", admin_email: "a@acme.rw", status: "suspended", plan: "starter",
      limits: { shops: 1 }, amount_due_rwf: 45000, synced_at: "2026-12-24T06:00:00.000Z",
    });
    assert.equal(res.status, 200);
    assert.equal(company.billing_status, "suspended");
  });
});
