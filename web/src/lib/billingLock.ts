/** Set when the API says the company is paused for an unpaid Cleva bill (402 subscription_suspended). */
export type BillingLock = { message: string; payUrl: string | null };

let current: BillingLock | null = null;
const listeners = new Set<() => void>();

export const readBillingLock = () => current;

export function onBillingLock(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Pages call fetch directly all over the app, so the one place that sees every answer is fetch itself. */
export function watchForBillingLock(target: { fetch: typeof fetch } = window) {
  const original = target.fetch.bind(target);
  target.fetch = async (...args) => {
    const res = await original(...args);
    if (res.status === 402 && !current) {
      const body = (await res.clone().json().catch(() => null)) as { code?: string; error?: string; payUrl?: string } | null;
      if (body?.code === "subscription_suspended") {
        current = { message: body.error ?? "This account is paused.", payUrl: body.payUrl ?? null };
        listeners.forEach((l) => l());
      }
    }
    return res;
  };
}
