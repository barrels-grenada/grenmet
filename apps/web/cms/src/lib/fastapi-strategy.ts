import type { AuthStrategy } from "payload";
import { getEnv } from "../env";
import { isFromAnotherSite } from "./another-site";
import { getAuthConfig } from "./auth-config";
import { lookForDeletedAccounts } from "./deleted-accounts";
import { readFastApiIdentity } from "./fastapi-identity";
import { fillFilePublicationsNow, tenantSlugsOf } from "./tenants";

export const fastApiStrategy: AuthStrategy = {
  name: "fastapi-session",
  authenticate: async ({ headers, payload, req }) => {
    // REST and GraphQL have their own request. Never take an API path from a header.
    const path =
      req && req.payloadAPI !== "local"
        ? req.pathname
        : headers.get("x-cms-page");
    if (
      isFromAnotherSite(headers, new URL(getEnv().CMS_URL).origin, path ?? "")
    )
      return { user: null };
    const identity = await readFastApiIdentity(headers, getAuthConfig());
    if (!identity) return { user: null };
    lookForDeletedAccounts(payload);
    fillFilePublicationsNow(payload);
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
    // The account is read with its publications filled in, so each has its slug.
    const held = (user.tenants ?? []).map((row) =>
      typeof row.tenant === "object" ? row.tenant?.slug : undefined
    );
    const wanted: string[] = tenantSlugsOf({ ...identity, id: user.id });
    if (
      user.role !== role ||
      user.email !== identity.email ||
      user.username !== identity.username ||
      user.isSuperuser !== identity.isSuperuser ||
      JSON.stringify(user.permissionKeys ?? []) !==
        JSON.stringify(identity.permissionKeys) ||
      // An account mirrored before tenants has none yet; the save fills it in.
      held.sort().join() !== wanted.sort().join()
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
