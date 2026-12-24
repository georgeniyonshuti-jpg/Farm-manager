/**
 * ERPNext API keys per site. A Cleva ERP site can have its own Farm key, stored encrypted and
 * looked up by the site's address. A site without one uses the platform-wide ERPNEXT_API_KEY.
 *
 * While sites are being moved, a site may not accept its new key yet, or may have been put
 * back on the platform key, so a 401 is tried once more with the platform key. A 401 means
 * ERPNext did nothing, so repeating the request is safe.
 */

import crypto from "node:crypto";

let _dbQuery = null;

export function initErpSiteKeysDb(dbQuery) {
  _dbQuery = dbQuery;
}

export function siteKeysDbReady() {
  return Boolean(_dbQuery);
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return String(url || "").replace(/\/+$/, "");
  }
}

function encryptionKey() {
  const raw = process.env.ERP_KEYS_ENCRYPTION_KEY || "";
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

export function canStoreSiteKeys() {
  return encryptionKey() !== null;
}

/** AES-256-GCM, tied to the site address so a row copied to another site does not open. */
function seal(plain, origin, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(origin));
  const text = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", ...[iv, cipher.getAuthTag(), text].map((part) => part.toString("base64url"))].join(".");
}

function open(sealed, origin, key) {
  const [version, iv, tag, text] = String(sealed).split(".");
  if (version !== "v1" || !iv || !tag || !text) throw new Error("Unreadable ERP site key");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(origin));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(text, "base64url")), decipher.final()]).toString("utf8");
}

export async function saveSiteKey(origin, apiKey, apiSecret) {
  const key = encryptionKey();
  if (!key || !_dbQuery) throw new Error("ERP site keys cannot be stored on this server");
  await _dbQuery(
    `INSERT INTO erpnext_site_keys (origin, api_key, api_secret_enc, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (origin) DO UPDATE SET
       api_key = EXCLUDED.api_key, api_secret_enc = EXCLUDED.api_secret_enc, updated_at = now()`,
    [origin, apiKey, seal(apiSecret, origin, key)]
  );
}

export async function removeSiteKey(origin) {
  if (!_dbQuery) throw new Error("ERP site keys cannot be stored on this server");
  await _dbQuery(`DELETE FROM erpnext_site_keys WHERE origin = $1`, [origin]);
}

async function siteAuthorization(origin) {
  if (!_dbQuery) return null;
  try {
    const { rows } = await _dbQuery(
      `SELECT api_key, api_secret_enc FROM erpnext_site_keys WHERE origin = $1`,
      [origin]
    );
    if (!rows[0]) return null;
    const key = encryptionKey();
    if (!key) throw new Error("ERP_KEYS_ENCRYPTION_KEY is not configured");
    return `token ${rows[0].api_key}:${open(rows[0].api_secret_enc, origin, key)}`;
  } catch (err) {
    console.error(`[erp-keys] ${origin}: stored key unusable (${err?.message || err})`);
    return null;
  }
}

/**
 * Try a site's own key on that site, never falling back to the platform key. The move script
 * asks this before it relies on the key. `status` is 0 when the site did not answer.
 */
export async function checkSiteKey(origin) {
  const authorization = await siteAuthorization(origin);
  if (!authorization) return { hasKey: false, status: null };
  try {
    const res = await fetch(`${origin}/api/method/frappe.auth.get_logged_user`, {
      headers: { Authorization: authorization },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    await res.body?.cancel();
    return { hasKey: true, status: res.status };
  } catch {
    return { hasKey: true, status: 0 };
  }
}

function platformAuthorization() {
  const key = process.env.ERPNEXT_API_KEY || "";
  const secret = process.env.ERPNEXT_API_SECRET || "";
  return key && secret ? `token ${key}:${secret}` : null;
}

/**
 * Send a request to an ERP site with its own key, or the platform key when it has none.
 * @param {string} baseUrl
 * @param {(authorization: string) => Promise<Response>} send
 */
export async function withErpAuth(baseUrl, send) {
  const origin = originOf(baseUrl);
  const platform = platformAuthorization();
  const own = await siteAuthorization(origin);
  if (!own) {
    if (!platform) throw new Error("Missing ERPNext credentials: ERPNEXT_API_KEY, ERPNEXT_API_SECRET");
    return send(platform);
  }
  const res = await send(own);
  if (res.status !== 401 || !platform) return res;
  await res.body?.cancel();
  // Watched during the move: the platform key can be retired once this line stops appearing.
  console.warn(`[erp-keys] ${origin} refused its own key; using the platform key`);
  const fallback = await send(platform);
  if (fallback.status !== 401) return fallback;
  // The site may have switched to its own key between the two requests.
  await fallback.body?.cancel();
  return send(own);
}
