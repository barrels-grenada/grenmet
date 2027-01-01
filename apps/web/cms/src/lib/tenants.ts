import { multiTenantPlugin } from "@payloadcms/plugin-multi-tenant";
import {
  getTenantFromCookie,
  getUserTenantIDs,
} from "@payloadcms/plugin-multi-tenant/utilities";
import type {
  CollectionBeforeChangeHook,
  CollectionBeforeValidateHook,
  Payload,
  PayloadRequest,
  SanitizedConfig,
  Where,
} from "payload";
import type { StaffUser } from "./permissions";
import { isSignalStaff, isWeatherStaff } from "./permissions";

/**
 * The publications that share this CMS (#2929). The weather service's own
 * collections and globals are guarded by its keys alone; what both publications
 * use, and Signal's content, also carries the tenant it belongs to.
 */
export const TENANTS = [
  { slug: "gms", name: "Grenada Meteorological Service" },
  { slug: "signal", name: "Grenada Signal" },
] as const;
export type TenantSlug = (typeof TENANTS)[number]["slug"];

/**
 * The weather service's files. A file with no publication was added before
 * publications existed, so it is one of them.
 */
export const weatherFiles: Where = {
  or: [{ "tenant.slug": { equals: "gms" } }, { tenant: { exists: false } }],
};

/** Which publications a person belongs to, from the keys FastAPI gave them. */
export const tenantSlugsOf = (user: StaffUser): TenantSlug[] => [
  ...(isWeatherStaff(user) ? (["gms"] as const) : []),
  ...(isSignalStaff(user) ? (["signal"] as const) : []),
];

/** Every tenant's row id, adding a row that is not there yet. */
export async function tenantIds(
  payload: Payload,
  req?: PayloadRequest
): Promise<Record<TenantSlug, number>> {
  const { docs } = await payload.find({
    collection: "tenants",
    depth: 0,
    limit: TENANTS.length,
    overrideAccess: true,
    req,
    where: { slug: { in: TENANTS.map((tenant) => tenant.slug) } },
  });
  const ids = {} as Record<TenantSlug, number>;
  for (const { slug, name } of TENANTS) {
    const found = docs.find((doc) => doc.slug === slug);
    ids[slug] = Number(
      found?.id ??
        (
          await payload.create({
            collection: "tenants",
            data: { slug, name },
            overrideAccess: true,
            req,
          })
        ).id
    );
  }
  return ids;
}

/**
 * The tenant of a new record: the one picked in the admin, else the person's
 * own. Somebody in both, who picked none, and server code get the weather service.
 */
async function defaultTenant({ req }: { req: PayloadRequest }) {
  const own = req.user ? getUserTenantIDs(req.user as never) : [];
  const picked = getTenantFromCookie(req.headers, "number");
  if (picked && own.map(String).includes(String(picked))) return picked;
  if (own.length === 1) return own[0];
  return (await tenantIds(req.payload, req)).gms;
}

const NOT_CONTENT = new Set(["media", "users", "tenants", "publication-log"]);
const EDITOR_PAGE = /\/admin\/(collections|globals)\/([^/?#]+)/u;

/** The publication whose editor page a request came from, where there is one. */
function editedPublication(referer: string | null): TenantSlug | undefined {
  const [, kind, slug] = EDITOR_PAGE.exec(referer ?? "") ?? [];
  if (!slug || (kind === "collections" && NOT_CONTENT.has(slug))) return;
  return slug.startsWith("signal-") ? "signal" : "gms";
}

/**
 * A file added from a post or a page belongs to that publication, whatever the
 * publication selector last showed. It only chooses among the person's own.
 */
export const fileTenantFromPage: CollectionBeforeValidateHook = async ({
  data,
  operation,
  req,
}) => {
  if (operation !== "create" || !req.user) return data;
  const page = editedPublication(req.headers.get("referer"));
  if (!(page && tenantSlugsOf(req.user as StaffUser).includes(page)))
    return data;
  return { ...data, tenant: (await tenantIds(req.payload, req))[page] };
};

/** Signal's content is Signal's, whoever writes it. */
export const signalTenant: CollectionBeforeValidateHook = async ({
  data,
  req,
}) => data && { ...data, tenant: (await tenantIds(req.payload, req)).signal };

/**
 * On a post or page the field's own filter picks the publication's files, so the
 * publication selector must not narrow the picker as well.
 */
export function pickerIgnoresSelector(
  config: SanitizedConfig
): SanitizedConfig {
  for (const { slug, admin } of config.collections) {
    const selected = admin.baseFilter;
    if (slug !== "media" || !selected) continue;
    // The picker is a server function. A page reached from a post is not one,
    // though it carries the post's address too.
    admin.baseFilter = (args) =>
      args.req.headers.get("next-action") &&
      editedPublication(args.req.headers.get("referer"))
        ? null
        : selected(args);
  }
  return config;
}

/** Gives a file added without a publication to the weather service. */
export async function fillFilePublications(payload: Payload): Promise<void> {
  const ids = await tenantIds(payload);
  const { errors } = await payload.update({
    collection: "media",
    data: { tenant: ids.gms },
    overrideAccess: true,
    where: { tenant: { exists: false } },
  });
  if (errors.length > 0)
    throw new Error(
      errors.map(({ id, message }) => `${id}: ${message}`).join("; ")
    );
}

const FILL_EVERY = 60 * 60 * 1000;
const RETRY_AFTER = 5 * 60 * 1000;
const filledAt = new WeakMap<Payload, number>();

/** Called on each sign-in check; does the work at most once an hour. */
export function fillFilePublicationsNow(payload: Payload): void {
  if (Date.now() - (filledAt.get(payload) ?? 0) < FILL_EVERY) return;
  filledAt.set(payload, Date.now());
  fillFilePublications(payload).catch((error: unknown) => {
    filledAt.set(payload, Date.now() - FILL_EVERY + RETRY_AFTER);
    payload.logger?.error({
      err: error,
      msg: "Could not fill file publications",
    });
  });
}

/**
 * Keeps a mirrored account's publications in step with its keys, on every save.
 */
export const tenantsFromKeys: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  req,
}) => {
  const ids = await tenantIds(req.payload, req);
  return {
    ...data,
    tenants: tenantSlugsOf({ ...originalDoc, ...data }).map((slug) => ({
      tenant: ids[slug],
    })),
  };
};

const signalTenantField = {
  defaultValue: async ({ req }: { req: PayloadRequest }) =>
    (await tenantIds(req.payload, req)).signal,
  filterOptions: () => ({ slug: { equals: "signal" } }),
};

/** The official multi-tenant plugin, over the collections both publications use. */
export const tenantsPlugin = () =>
  multiTenantPlugin({
    // A tenant cannot be deleted here, so nothing is ever cleared after one.
    cleanupAfterTenantDelete: false,
    collections: {
      media: {
        // Files are public. Somebody signed in for one publication still sees
        // the other's pictures on its site.
        accessResultOverride: ({
          accessKey,
          accessResult,
          isReadingStaticFile,
        }) =>
          accessKey === "read" && isReadingStaticFile ? true : accessResult,
        tenantFieldOverrides: { defaultValue: defaultTenant },
      },
      "signal-briefs": { tenantFieldOverrides: signalTenantField },
      "signal-stories": { tenantFieldOverrides: signalTenantField },
    },
    // Filled in from the keys at sign-in (lib/fastapi-strategy.ts), never by hand.
    tenantsArrayField: {
      arrayFieldAccess: { create: () => false, update: () => false },
      tenantFieldAccess: { create: () => false, update: () => false },
    },
    userHasAccessToAllTenants: (user) =>
      (user as StaffUser)?.isSuperuser === true,
  });
