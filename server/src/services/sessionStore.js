import { createHash } from "node:crypto";

const RETRY_MS = 30 * 1000;

function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

/**
 * Signed-in sessions. Requests are answered from memory; every change is also written to
 * auth_sessions, which load() reads at startup so a deploy does not sign everyone out.
 *
 * Writes run one at a time, in order: a sign-out can never overtake its own sign-in. A sign-in that
 * cannot be saved only lasts until the next restart. A sign-out that cannot be saved is retried,
 * because dropping it would bring the session back.
 *
 * @param {{ hasDb: () => boolean, dbQuery: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>, retryMs?: number }} deps
 */
export function createSessionStore({ hasDb, dbQuery, retryMs = RETRY_MS }) {
  /** @type {Map<string, { userId: string, exp: number, farmBootstrap: object | null }>} */
  const byHash = new Map();
  /** @type {Array<{ ends: boolean, sql: string, params: unknown[] }>} */
  const queue = [];
  let writing = null;
  let retryTimer = null;

  async function writeQueued() {
    while (queue.length) {
      const change = queue[0];
      try {
        await dbQuery(change.sql, change.params);
      } catch (e) {
        console.error("[ERROR]", "[sessions] save:", e instanceof Error ? e.message : e);
        if (change.ends) {
          retryTimer ??= setTimeout(() => {
            retryTimer = null;
            void flush();
          }, retryMs);
          retryTimer.unref?.();
          break;
        }
      }
      queue.shift();
    }
    writing = null;
  }

  /** Resolves when the changes made so far are saved, or left waiting for a retry. */
  function flush() {
    writing ??= queue.length ? writeQueued() : null;
    return writing ?? Promise.resolve();
  }

  function save(change) {
    if (!hasDb()) return;
    queue.push(change);
    void flush();
  }

  function endByHashes(hashes) {
    if (!hashes.length) return;
    for (const hash of hashes) byHash.delete(hash);
    save({ ends: true, sql: "DELETE FROM auth_sessions WHERE token_hash = ANY($1::text[])", params: [hashes] });
  }

  return {
    get(token) {
      return byHash.get(hashToken(token)) ?? null;
    },

    set(token, { userId, exp, farmBootstrap = null }) {
      const hash = hashToken(token);
      byHash.set(hash, { userId: String(userId), exp, farmBootstrap });
      save({
        ends: false,
        sql: `INSERT INTO auth_sessions (token_hash, user_id, expires_at, farm_bootstrap)
              VALUES ($1, $2::uuid, $3::timestamptz, $4::jsonb)
              ON CONFLICT (token_hash) DO NOTHING`,
        params: [hash, String(userId), new Date(exp).toISOString(), farmBootstrap && JSON.stringify(farmBootstrap)],
      });
    },

    delete(token) {
      endByHashes([hashToken(token)]);
    },

    /** Signs these users out everywhere, except on the device holding `keepToken`. */
    deleteForUsers(userIds, { keepToken = null } = {}) {
      const ids = new Set([...userIds].map(String));
      const keep = keepToken ? hashToken(keepToken) : null;
      endByHashes([...byHash].filter(([hash, s]) => ids.has(s.userId) && hash !== keep).map(([hash]) => hash));
    },

    /** Call once at startup, before requests are accepted. */
    async load() {
      if (!hasDb()) return 0;
      await dbQuery("DELETE FROM auth_sessions WHERE expires_at <= now()");
      const { rows } = await dbQuery(
        `SELECT s.token_hash, s.user_id::text AS user_id, s.expires_at, s.farm_bootstrap
         FROM auth_sessions s JOIN users u ON u.id = s.user_id
         WHERE u.is_active IS NOT FALSE`
      );
      for (const row of rows) {
        byHash.set(row.token_hash, {
          userId: row.user_id,
          exp: new Date(row.expires_at).getTime(),
          farmBootstrap: row.farm_bootstrap ?? null,
        });
      }
      return rows.length;
    },

    flush,
  };
}
