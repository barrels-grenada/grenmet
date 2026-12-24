import {
  authCheckDeletedAccounts,
  createClient,
  deletedAccountsPublicSchema,
} from "@barrelsgd/api-client";
import type { Payload } from "payload";
import { z } from "zod";
import { getEnv } from "../env";

const HOUR = 60 * 60 * 1000;
/** The most ids the API takes in one request. */
const AT_ONCE = 500;
/** Nobody's address (RFC 2606). It marks a copy that was cleared. */
const CLEARED = "@deleted.invalid";

/**
 * The CMS keeps a copy of everybody who opened it, username and e-mail address, in a
 * database of its own. So it asks the API which accounts are deleted and clears its copy.
 * What the person wrote stays, with the byline it was published under: that is the
 * publication of the weather service, not the account.
 */
export async function forgetDeletedAccounts(payload: Payload): Promise<number> {
  const env = getEnv();
  // Unset only where nobody can sign in here.
  if (!env.CMS_SSO_CLIENT_SECRET) return 0;
  const { docs } = await payload.find({
    collection: "users",
    depth: 0,
    overrideAccess: true,
    pagination: false,
  });
  // An id that is no account id would have the API refuse the whole group.
  const known = docs.filter(
    ({ email, fastapiUserId }) =>
      !email.endsWith(CLEARED) && z.uuid().safeParse(fastapiUserId).success
  );
  const client = createClient({
    baseURL: env.AUTH_API_URL,
    options: { cache: "no-store" },
  });
  let cleared = 0;
  let refused: Error | undefined;
  for (let from = 0; from < known.length; from += AT_ONCE) {
    const group = known.slice(from, from + AT_ONCE);
    const answer = await authCheckDeletedAccounts({
      client,
      path: { app: "cms" },
      body: {
        client_secret: env.CMS_SSO_CLIENT_SECRET,
        account_ids: group.map(({ fastapiUserId }) => fastapiUserId),
      },
      signal: AbortSignal.timeout(10_000),
    }).unwrap();
    // An answer of another shape is no answer: it would read as "nobody is deleted".
    const gone = new Set(deletedAccountsPublicSchema.parse(answer).deleted);
    for (const { fastapiUserId, id } of group) {
      if (!gone.has(fastapiUserId)) continue;
      try {
        await payload.update({
          collection: "users",
          id,
          data: {
            email: `${id}${CLEARED}`,
            isSuperuser: false,
            permissionKeys: [],
            role: "author",
            username: "Deleted account",
          },
          overrideAccess: true,
        });
        cleared += 1;
      } catch (error) {
        // One copy that cannot be changed must not keep the ones behind it.
        refused ??= error instanceof Error ? error : new Error("not changed");
      }
    }
  }
  if (refused) throw refused;
  return cleared;
}

/**
 * Nobody sees a failure here, but `reportError` keeps every 4xx to itself, from the API and
 * from Payload alike. For these a new error is sent, without an address. Its name says what
 * happened: that is all a report keeps of an error of ours.
 */
function reportable(error: unknown): unknown {
  if (!(error instanceof Error && "status" in error)) return error;
  const told = new Error("Deleted accounts were not cleared");
  told.name = `${error.name} ${error.status}`;
  return told;
}

let nextLook = 0;

/**
 * Look in the background when somebody opens the CMS, at most every six hours. A look that
 * failed is reported and done again after an hour. It never holds up the page.
 */
export function lookForDeletedAccounts(payload: Payload): void {
  if (Date.now() < nextLook) return;
  nextLook = Date.now() + 6 * HOUR;
  forgetDeletedAccounts(payload).catch(async (error: unknown) => {
    nextLook = Date.now() + HOUR;
    // Loaded lazily: the payload config imports this module, and migrations
    // load that config without Sentry (see lib/report-payload-error.ts).
    const { reportError } = await import("./report-error");
    reportError(reportable(error), "cms-deleted-accounts");
  });
}
