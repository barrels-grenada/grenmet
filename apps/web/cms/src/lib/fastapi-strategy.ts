import type { AuthStrategy } from "payload";
import { getEnv } from "../env";
import { getAuthConfig } from "./auth-config";
import { lookForDeletedAccounts } from "./deleted-accounts";
import { readFastApiIdentity } from "./fastapi-identity";
export const fastApiStrategy: AuthStrategy = {
  name: "fastapi-session",
  authenticate: async ({ headers, payload }) => {
    const env = getEnv();
    const origin = headers.get("origin");
    if (
      (origin && origin !== new URL(env.CMS_URL).origin) ||
      headers.get("sec-fetch-site") === "cross-site"
    )
      return { user: null };
    const identity = await readFastApiIdentity(headers, getAuthConfig());
    if (!identity) return { user: null };
    lookForDeletedAccounts(payload);
    // The mirrored account holds everything but the name, which is read each time.
    const { shownName = null, ...account } = identity;
    const role =
      identity.isSuperuser ||
      identity.permissionKeys?.includes("cms.article.manage")
        ? "editor"
        : "author";
    const existing = await payload.find({
      collection: "users",
      where: { fastapiUserId: { equals: identity.fastapiUserId } },
      limit: 1,
      overrideAccess: true,
    });
    let user = existing.docs[0];
    if (!user) {
      // Unique FastAPI ID prevents duplicate identities on concurrent first requests.
      try {
        user = await payload.create({
          draft: true,
          collection: "users",
          data: { ...account, role },
          overrideAccess: true,
        });
      } catch (error) {
        const raced = await payload.find({
          collection: "users",
          where: { fastapiUserId: { equals: identity.fastapiUserId } },
          limit: 1,
          overrideAccess: true,
        });
        if (!raced.docs[0]) throw error;
        user = raced.docs[0];
      }
    }
    if (
      user.role !== role ||
      user.email !== identity.email ||
      user.username !== identity.username ||
      user.isSuperuser !== identity.isSuperuser ||
      JSON.stringify(user.permissionKeys ?? []) !==
        JSON.stringify(identity.permissionKeys)
    ) {
      user = await payload.update({
        collection: "users",
        id: user.id,
        data: { ...account, role },
        overrideAccess: true,
      });
    }
    const signedIn = { ...user, collection: "users" as const, shownName };
    return { user: signedIn };
  },
};
