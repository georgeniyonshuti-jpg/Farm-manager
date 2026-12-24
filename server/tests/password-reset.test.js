import assert from "node:assert/strict";
import { test } from "node:test";
import { createPasswordResetService } from "../src/services/passwordReset.js";

const TOKEN = "a-reset-token-that-is-long-enough";

function setup({ expiresIn = 60_000, saveFails = false } = {}) {
  const user = { id: "u1", email: "owner@farm.rw", authSource: "local", passwordHash: "old" };
  const signedOut = [];
  const service = createPasswordResetService({
    hasDb: () => true,
    dbQuery: async (sql) =>
      sql.includes("SELECT")
        ? { rows: [{ user_id: "u1", email: user.email, expires_at: new Date(Date.now() + expiresIn).toISOString() }] }
        : { rows: [] },
    findUserByEmail: async () => user,
    hashPassword: (pw) => `hash:${pw}`,
    upsertUser: async () => {
      if (saveFails) throw new Error("db down");
    },
    signOutEverywhere: (id) => signedOut.push(id),
    frontendUrl: "https://farm.test",
    erpUrl: "https://erp.test",
  });
  return { service, user, signedOut };
}

test("a reset signs the user out everywhere", async () => {
  const { service, user, signedOut } = setup();
  assert.deepEqual(await service.resetPasswordWithToken(TOKEN, "new-password"), { ok: true });
  assert.equal(user.passwordHash, "hash:new-password");
  assert.deepEqual(signedOut, ["u1"]);
});

test("a reset that does not go through signs nobody out", async () => {
  const expired = setup({ expiresIn: -1 });
  assert.equal((await expired.service.resetPasswordWithToken(TOKEN, "new-password")).ok, false);
  assert.deepEqual(expired.signedOut, []);
  const failed = setup({ saveFails: true });
  await assert.rejects(failed.service.resetPasswordWithToken(TOKEN, "new-password"));
  assert.deepEqual(failed.signedOut, []);
});
