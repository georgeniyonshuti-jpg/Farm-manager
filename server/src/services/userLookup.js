/**
 * Logins are kept in memory and loaded at startup. A company created from the Cleva sign-up page is
 * written straight to the database, so an email that is not in memory is looked up there before we
 * treat it as unknown. Throws when the database cannot answer: "not found" must never be a guess.
 *
 * @param {{
 *   hasDb: () => boolean,
 *   usersByEmail: Map<string, string>,
 *   usersById: Map<string, any>,
 *   loadUsersFromDb: (email: string) => Promise<any[]>,
 *   upsertUser: (user: any) => void,
 * }} deps
 */
export function createUserLookup({ hasDb, usersByEmail, usersById, loadUsersFromDb, upsertUser }) {
  function fromMemory(email) {
    const id = usersByEmail.get(email);
    return id ? usersById.get(id) ?? null : null;
  }

  return async function findUserByEmail(emailRaw) {
    const email = String(emailRaw ?? "").trim().toLowerCase();
    if (!email) return null;
    const known = fromMemory(email);
    if (known || !hasDb()) return known;
    const rows = await loadUsersFromDb(email);
    // Someone else may have loaded or changed this user while we waited: theirs is newer.
    const loadedMeanwhile = fromMemory(email);
    if (loadedMeanwhile) return loadedMeanwhile;
    for (const row of rows) upsertUser(row);
    return fromMemory(email);
  };
}
