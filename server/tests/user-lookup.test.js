import assert from "node:assert/strict";
import { test } from "node:test";
import { createUserLookup } from "../src/services/userLookup.js";

function setup({ rows = [], db = true, onLoad } = {}) {
  const usersByEmail = new Map();
  const usersById = new Map();
  const asked = [];
  const upsertUser = (u) => {
    usersById.set(u.id, u);
    usersByEmail.set(u.email, u.id);
  };
  const find = createUserLookup({
    hasDb: () => db,
    usersByEmail,
    usersById,
    upsertUser,
    loadUsersFromDb: async (email) => {
      asked.push(email);
      await onLoad?.(upsertUser);
      return rows.filter((r) => r.email === email);
    },
  });
  return { find, upsertUser, asked };
}

const owner = { id: "u1", email: "owner@farm.rw", companyId: "c1" };

test("a login created outside this process is found, then kept in memory", async () => {
  const { find, asked } = setup({ rows: [owner] });
  assert.equal(await find(" Owner@Farm.rw "), owner);
  assert.equal(await find("owner@farm.rw"), owner);
  assert.deepEqual(asked, ["owner@farm.rw"]);
});

test("a login already in memory never asks the database", async () => {
  const { find, upsertUser, asked } = setup({ rows: [{ ...owner, id: "other" }] });
  upsertUser(owner);
  assert.equal((await find("owner@farm.rw")).id, "u1");
  assert.deepEqual(asked, []);
});

test("unknown and empty emails are not found", async () => {
  const { find, asked } = setup({ rows: [owner] });
  assert.equal(await find("nobody@farm.rw"), null);
  assert.equal(await find(undefined), null);
  assert.deepEqual(asked, ["nobody@farm.rw"]);
});

test("a change made while the database answers is not overwritten", async () => {
  const newer = { ...owner, passwordHash: "new" };
  const { find } = setup({ rows: [owner], onLoad: (upsert) => upsert(newer) });
  assert.equal(await find("owner@farm.rw"), newer);
});

test("a database failure is an error, not 'no such user'", async () => {
  const { find } = setup({ onLoad: () => { throw new Error("db down"); } });
  await assert.rejects(find("owner@farm.rw"), /db down/);
});

test("without a database only memory is used", async () => {
  const { find, asked } = setup({ rows: [owner], db: false });
  assert.equal(await find("owner@farm.rw"), null);
  assert.deepEqual(asked, []);
});
