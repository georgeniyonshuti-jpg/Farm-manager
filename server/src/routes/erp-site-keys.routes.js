/**
 * Server-only: the provisioning scripts hand over (or take back) the API key of one ERP site.
 * Uses its own secret, PROVISION_API_SECRET: CLEVAFARM_API_SECRET is also on every tenant site.
 * Never answers with a key.
 */

import crypto from "node:crypto";
import express from "express";
import { z } from "zod";
import { isAllowedIdpOrigin, normalizeIdpOrigin } from "../services/clevaSso.js";
import { getErpnextBaseUrl } from "../services/erpnext/erpnext.client.js";
import { canStoreSiteKeys, checkSiteKey, removeSiteKey, saveSiteKey, siteKeysDbReady } from "../services/erpnext/siteKeys.js";

const router = express.Router();

// Printable, no spaces or colon: both parts go into an `Authorization: token key:secret` header.
const keyPart = z.string().regex(/^[\x21-\x39\x3b-\x7e]{15,200}$/);
const saveSchema = z.object({ idp_url: z.string().min(1), api_key: keyPart, api_secret: keyPart });

/** The site address a key may be stored for, or null when it is not a Cleva ERP site. */
function erpSiteOrigin(raw) {
  const origin = normalizeIdpOrigin(raw);
  if (!origin) return null;
  return isAllowedIdpOrigin(origin) || origin === normalizeIdpOrigin(getErpnextBaseUrl()) ? origin : null;
}

router.use((req, res, next) => {
  const secret = process.env.PROVISION_API_SECRET || "";
  if (!secret) return res.status(503).json({ error: "Provisioning is not configured" });
  const header = req.get("authorization") || "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(secret);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  if (!siteKeysDbReady()) return res.status(503).json({ error: "ERP site keys cannot be stored on this server" });
  next();
});

router.put("/", async (req, res) => {
  if (!canStoreSiteKeys()) return res.status(503).json({ error: "ERP_KEYS_ENCRYPTION_KEY is not configured" });
  const body = saveSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "idp_url, api_key and api_secret are required" });
  const origin = erpSiteOrigin(body.data.idp_url);
  if (!origin) return res.status(422).json({ error: "idp_url is not an allowed Cleva ERP origin" });
  try {
    await saveSiteKey(origin, body.data.api_key, body.data.api_secret);
  } catch (err) {
    console.error(`[erp-keys] ${origin}: could not save key (${err?.message || err})`);
    return res.status(500).json({ error: "Could not save the key" });
  }
  console.log(`[erp-keys] ${origin}: key saved`);
  res.json({ ok: true, origin });
});

router.post("/check", async (req, res) => {
  if (!canStoreSiteKeys()) return res.status(503).json({ error: "ERP_KEYS_ENCRYPTION_KEY is not configured" });
  const origin = erpSiteOrigin(req.body?.idp_url);
  if (!origin) return res.status(422).json({ error: "idp_url is not an allowed Cleva ERP origin" });
  const { hasKey, status } = await checkSiteKey(origin);
  res.json({ ok: status === 200, origin, has_key: hasKey, status });
});

router.delete("/", async (req, res) => {
  const origin = erpSiteOrigin(req.body?.idp_url);
  if (!origin) return res.status(422).json({ error: "idp_url is not an allowed Cleva ERP origin" });
  try {
    await removeSiteKey(origin);
  } catch (err) {
    console.error(`[erp-keys] ${origin}: could not remove key (${err?.message || err})`);
    return res.status(500).json({ error: "Could not remove the key" });
  }
  console.log(`[erp-keys] ${origin}: key removed`);
  res.json({ ok: true, origin });
});

export default router;
