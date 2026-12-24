import assert from "node:assert/strict";
import test from "node:test";
import { onBillingLock, readBillingLock, watchForBillingLock } from "./billingLock.ts";

test("only a 402 for an unpaid Cleva bill locks the app, and the page still gets its answer", async () => {
  let next = new Response("{}");
  const target = { fetch: (async () => next) as typeof fetch };
  let calls = 0;
  onBillingLock(() => calls++);
  watchForBillingLock(target);

  for (const res of [
    new Response("{}", { status: 200 }),
    new Response("not json", { status: 402 }),
    new Response(JSON.stringify({ code: "plan_limit" }), { status: 402 }),
  ]) {
    next = res;
    await target.fetch("/api/x");
    assert.equal(readBillingLock(), null);
  }

  const body = { code: "subscription_suspended", error: "Paused", payUrl: "https://pay.test" };
  next = new Response(JSON.stringify(body), { status: 402 });
  const res = await target.fetch("/api/x");
  assert.deepEqual(readBillingLock(), { message: "Paused", payUrl: "https://pay.test" });
  assert.deepEqual(await res.json(), body);
  assert.equal(calls, 1);
});
