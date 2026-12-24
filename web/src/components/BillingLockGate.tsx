import { useSyncExternalStore, type ReactNode } from "react";
import { onBillingLock, readBillingLock } from "../lib/billingLock";

const AUTH_STORAGE_KEY = "fm_auth_token";

/** Replaces the whole app while the company is paused; only its admin gets the way to pay. */
export function BillingLockGate({ children }: { children: ReactNode }) {
  const lock = useSyncExternalStore(onBillingLock, readBillingLock);
  if (!lock) return <>{children}</>;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-section">
      <div
        role="alert"
        className="max-w-md rounded-xl border border-[var(--border-color)] bg-[var(--surface-card)] p-card text-center shadow-[var(--shadow-card)]"
      >
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">Account paused</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">{lock.message}</p>
        {lock.payUrl ? (
          <a
            href={lock.payUrl}
            className="mt-6 inline-block rounded-lg bg-[var(--primary-color)] px-6 py-3 text-sm font-semibold text-white"
          >
            Pay or contact Cleva
          </a>
        ) : null}
        <div className="mt-4 flex justify-center gap-4 text-sm text-[var(--text-secondary)]">
          <button type="button" className="underline" onClick={() => window.location.reload()}>
            Check again
          </button>
          <button
            type="button"
            className="underline"
            onClick={() => {
              localStorage.removeItem(AUTH_STORAGE_KEY);
              window.location.assign("/login");
            }}
          >
            Sign out
          </button>
        </div>
      </div>
    </main>
  );
}
