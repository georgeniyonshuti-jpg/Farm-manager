import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";

process.env.ERPNEXT_API_KEY = "platform-key";
process.env.ERPNEXT_API_SECRET = "platform-secret";
process.env.ERP_KEYS_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
process.env.PROVISION_API_SECRET = "test-provision-secret-0123456789";

const { initErpSiteKeysDb } = await import("../src/services/erpnext/siteKeys.js");
const { callMethodOnBase } = await import("../src/services/erpnext/erpnext.client.js");
const { fetchClevaUserExists } = await import("../src/services/clevaSso.js");
const { default: router } = await import("../src/routes/erp-site-keys.routes.js");

const SITE = "https://acme.cleva.rw";
const KEY = "acme-own-key-000001";
const SECRET = "acme-own-secret-000001";
const OWN = `token ${KEY}:${SECRET}`;
const PLATFORM = "token platform-key:platform-secret";

/** Stands in for the one table, answering the three statements the module sends. */
const table = new Map();
let dbDown = false;
async function dbQuery(sql, params) {
  if (dbDown) throw new Error("db down");
  if (/^\s*INSERT/.test(sql)) table.set(params[0], { api_key: params[1], api_secret_enc: params[2] });
  else if (/^\s*DELETE/.test(sql)) table.delete(params[0]);
  else return { rows: table.has(params[0]) ? [table.get(params[0])] : [] };
  return { rows: [] };
}

const realFetch = globalThis.fetch;
let server;
let api;
let sent = [];
function erpAnswers(status) {
  sent = [];
  globalThis.fetch = async (url, init) => {
    const auth = init.headers.Authorization;
    sent.push({ auth, body: init.body });
    const code = status(auth);
    return Response.json({ message: { exists: true } }, { status: code });
  };
}
const erpAccepts = (...ok) => erpAnswers((auth) => (ok.includes(auth) ? 200 : 401));
const auths = () => sent.map((s) => s.auth);

function call(method, body, secret = process.env.PROVISION_API_SECRET) {
  return realFetch(method === "POST" ? `${api}/check` : api, {
    method,
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const save = () => call("PUT", { idp_url: SITE, api_key: KEY, api_secret: SECRET });

describe("ERP site keys", () => {
  before(async () => {
    initErpSiteKeysDb(dbQuery);
    const app = express();
    app.use(express.json());
    app.use("/k", router);
    await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
    api = `http://127.0.0.1:${server.address().port}/k`;
  });
  beforeEach(() => {
    table.clear();
    dbDown = false;
  });
  after(() => {
    globalThis.fetch = realFetch;
    server.close();
  });

  it("uses the own key only for its own site", async () => {
    assert.equal((await save()).status, 200);
    erpAccepts(OWN, PLATFORM);
    await callMethodOnBase(`${SITE}/`, "x.y");
    await callMethodOnBase("https://other.cleva.rw", "x.y");
    assert.equal(await fetchClevaUserExists("a@b.rw", SITE), true);
    assert.deepEqual(auths(), [OWN, PLATFORM, OWN]);
  });

  it("goes back to the platform key when the site key is removed", async () => {
    await save();
    assert.equal((await call("DELETE", { idp_url: SITE })).status, 200);
    erpAccepts(PLATFORM);
    await callMethodOnBase(SITE, "x.y");
    assert.deepEqual(auths(), [PLATFORM]);
  });

  it("repeats the same request with the platform key after a 401 only", async () => {
    await save();
    erpAccepts(PLATFORM);
    await callMethodOnBase(SITE, "x.y", { body: { a: 1 } });
    assert.deepEqual(auths(), [OWN, PLATFORM]);
    assert.deepEqual(sent.map((s) => s.body), ['{"a":1}', '{"a":1}']);
    for (const status of [403, 417, 500]) {
      erpAnswers(() => status);
      await assert.rejects(callMethodOnBase(SITE, "x.y", { body: { a: 1 } }));
      assert.deepEqual(auths(), [OWN], `status ${status}`);
    }
  });

  it("gets through when the site switches keys between the two tries", async () => {
    await save();
    erpAnswers(() => (sent.length === 3 ? 200 : 401));
    await callMethodOnBase(SITE, "x.y", { body: { a: 1 } });
    assert.deepEqual(auths(), [OWN, PLATFORM, OWN]);
    erpAccepts();
    await assert.rejects(callMethodOnBase(SITE, "x.y"));
    assert.deepEqual(auths(), [OWN, PLATFORM, OWN]);
  });

  it("falls back to the platform key when the stored key cannot be read", async () => {
    await save();
    erpAccepts(OWN, PLATFORM);
    dbDown = true;
    await callMethodOnBase(SITE, "x.y");
    dbDown = false;
    table.set("https://other.cleva.rw", table.get(SITE));
    await callMethodOnBase("https://other.cleva.rw", "x.y");
    assert.deepEqual(auths(), [PLATFORM, PLATFORM]);
  });

  it("checks the own key on the site without falling back", async () => {
    const check = async () => (await call("POST", { idp_url: SITE })).json();
    erpAccepts(PLATFORM);
    assert.deepEqual(await check(), { ok: false, origin: SITE, has_key: false, status: null });
    await save();
    assert.deepEqual(await check(), { ok: false, origin: SITE, has_key: true, status: 401 });
    erpAccepts(OWN);
    assert.deepEqual(await check(), { ok: true, origin: SITE, has_key: true, status: 200 });
    assert.deepEqual(auths(), [OWN]);
    globalThis.fetch = async () => {
      throw new Error("no route");
    };
    assert.deepEqual(await check(), { ok: false, origin: SITE, has_key: true, status: 0 });
    assert.equal((await call("POST", { idp_url: SITE }, "wrong")).status, 401);
    assert.equal((await call("POST", { idp_url: "https://evil.com" })).status, 422);
  });

  it("stores the secret encrypted and never answers with it", async () => {
    assert.ok(!(await (await save()).text()).includes(SECRET));
    assert.ok(!table.get(SITE).api_secret_enc.includes(SECRET));
  });

  it("refuses wrong callers, foreign addresses and bad input", async () => {
    const body = { idp_url: SITE, api_key: KEY, api_secret: SECRET };
    assert.equal((await call("PUT", body, "wrong")).status, 401);
    assert.equal((await call("DELETE", { idp_url: SITE }, "wrong")).status, 401);
    for (const idp_url of ["https://evil.com", "https://farm.cleva.rw", "https://acme.cleva.rw.evil.com"]) {
      assert.equal((await call("PUT", { ...body, idp_url })).status, 422, idp_url);
    }
    assert.equal((await call("PUT", { ...body, api_secret: "has space and\nnewline" })).status, 400);
    assert.equal(table.size, 0);
  });

  it("is closed until the server is configured", async () => {
    const { ERP_KEYS_ENCRYPTION_KEY: enc, PROVISION_API_SECRET: secret } = process.env;
    delete process.env.ERP_KEYS_ENCRYPTION_KEY;
    assert.equal((await save()).status, 503);
    process.env.ERP_KEYS_ENCRYPTION_KEY = enc;
    delete process.env.PROVISION_API_SECRET;
    assert.equal((await call("PUT", {}, secret)).status, 503);
    process.env.PROVISION_API_SECRET = secret;
  });
});
