import assert from "node:assert/strict";
import { test } from "node:test";
import { createSessionStore } from "../src/services/sessionStore.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;

/** Stands in for the auth_sessions table, so two stores can share it like two runs of the server. */
function fakeDb() {
  const table = new Map();
  const db = {
    table,
    failing: false,
    async dbQuery(sql, params = []) {
      // Sign-ins take longer than sign-outs here: only the store's own ordering keeps them right.
      await new Promise((r) => setTimeout(r, sql.startsWith("INSERT") ? 5 : 0));
      if (db.failing) throw new Error("db down");
      if (sql.startsWith("INSERT")) table.set(params[0], { user_id: params[1], expires_at: params[2], farm_bootstrap: JSON.parse(params[3]) });
      else if (sql.includes("ANY(")) for (const hash of params[0]) table.delete(hash);
      else if (sql.startsWith("DELETE")) {
        for (const [hash, row] of table) if (Date.parse(row.expires_at) <= Date.now()) table.delete(hash);
      } else return { rows: [...table].map(([token_hash, row]) => ({ token_hash, ...row })) };
      return { rows: [] };
    },
  };
  return db;
}

const start = (db, retryMs = 5) => createSessionStore({ hasDb: () => true, dbQuery: db.dbQuery, retryMs });

test("a sign-in survives a restart until it expires", async () => {
  const db = fakeDb();
  const before = start(db);
  before.set("tok-a", { userId: "u1", exp: Date.now() + WEEK });
  before.set("tok-old", { userId: "u1", exp: Date.now() - 1 });
  await before.flush();
  const after = start(db);
  assert.equal(await after.load(), 1);
  assert.equal(after.get("tok-a").userId, "u1");
  assert.ok(after.get("tok-a").exp > Date.now() + WEEK - 5000);
  assert.equal(after.get("tok-old"), null);
});

test("the role and screens Cleva sent survive a restart too", async () => {
  const db = fakeDb();
  const store = start(db);
  store.set("tok-a", { userId: "u1", exp: Date.now() + WEEK, farmBootstrap: { role: "junior_vet" } });
  store.set("tok-b", { userId: "u2", exp: Date.now() + WEEK });
  await store.flush();
  const after = start(db);
  await after.load();
  assert.deepEqual(after.get("tok-a").farmBootstrap, { role: "junior_vet" });
  assert.equal(after.get("tok-b").farmBootstrap, null);
});

test("the token itself is never stored, and what is stored cannot be used as one", async () => {
  const db = fakeDb();
  const store = start(db);
  store.set("tok-a", { userId: "u1", exp: Date.now() + WEEK });
  await store.flush();
  const [hash] = db.table.keys();
  assert.ok(!JSON.stringify([...db.table]).includes("tok-a"));
  assert.equal(store.get(hash), null);
});

test("a sign-out right after a sign-in stays signed out after a restart", async () => {
  const db = fakeDb();
  const store = start(db);
  store.set("tok-a", { userId: "u1", exp: Date.now() + WEEK });
  store.delete("tok-a");
  assert.equal(store.get("tok-a"), null);
  await store.flush();
  assert.equal(await start(db).load(), 0);
});

test("signing a user out everywhere leaves others signed in", async () => {
  const db = fakeDb();
  const store = start(db);
  for (const [tok, userId] of [["a1", "a"], ["a2", "a"], ["b1", "b"]]) store.set(tok, { userId, exp: Date.now() + WEEK });
  store.deleteForUsers(["a"]);
  await store.flush();
  const after = start(db);
  await after.load();
  assert.deepEqual(["a1", "a2", "b1"].map((t) => after.get(t)?.userId ?? null), [null, null, "b"]);
});

test("a password change can keep the device it was made on", async () => {
  const db = fakeDb();
  const store = start(db);
  for (const [tok, userId] of [["a1", "a"], ["a2", "a"], ["b1", "b"]]) store.set(tok, { userId, exp: Date.now() + WEEK });
  store.deleteForUsers(["a"], { keepToken: "a2" });
  await store.flush();
  const after = start(db);
  await after.load();
  assert.deepEqual(["a1", "a2", "b1"].map((t) => after.get(t)?.userId ?? null), [null, "a", "b"]);
});

test("a sign-out the database missed is saved once it is back", async () => {
  const db = fakeDb();
  const store = start(db);
  store.set("tok-a", { userId: "u1", exp: Date.now() + WEEK });
  await store.flush();
  db.failing = true;
  store.delete("tok-a");
  await store.flush();
  assert.equal(db.table.size, 1);
  db.failing = false;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(db.table.size, 0);
});

test("a sign-in that cannot be saved still works and does not hold up the next one", async () => {
  const db = fakeDb();
  const store = start(db);
  db.failing = true;
  store.set("tok-a", { userId: "u1", exp: Date.now() + WEEK });
  await store.flush();
  db.failing = false;
  store.set("tok-b", { userId: "u2", exp: Date.now() + WEEK });
  await store.flush();
  assert.equal(store.get("tok-a").userId, "u1");
  assert.equal(db.table.size, 1);
});
