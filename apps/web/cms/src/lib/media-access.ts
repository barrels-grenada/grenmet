import type {
  Access,
  CollectionBeforeChangeHook,
  Field,
  FlattenedField,
  PayloadRequest,
  Where,
} from "payload";
import type { StaffUser } from "./permissions";
import { hasPermission, isCmsStaff, SIGNAL_PUBLISH_KEY } from "./permissions";
import { PUBLISHED } from "./publication-status";
import type { TenantSlug } from "./tenants";
import { TENANTS, tenantIds, weatherFiles } from "./tenants";

/** The paths of every field that holds a media item, in one collection or global. */
export function mediaPaths(fields: FlattenedField[], prefix = ""): string[] {
  return fields.flatMap((field) => {
    const path = `${prefix}${field.name}`;
    if (field.type === "upload" || field.type === "relationship") {
      return field.relationTo === "media" ? [path] : [];
    }
    return "flattenedFields" in field
      ? mediaPaths(field.flattenedFields, `${path}.`)
      : [];
  });
}

const valuesAt = (value: unknown, [head, ...rest]: string[]): unknown[] => {
  if (Array.isArray(value))
    return value.flatMap((item) => valuesAt(item, head ? [head, ...rest] : []));
  if (head === undefined) return [value];
  return value && typeof value === "object"
    ? valuesAt((value as Record<string, unknown>)[head], rest)
    : [];
};

/** True when anything published, or a global the site reads, holds this file. */
export async function isUsedOnSite(
  req: PayloadRequest,
  id: number | string
): Promise<boolean> {
  for (const { slug, flattenedFields } of req.payload.config.collections) {
    const paths = mediaPaths(flattenedFields);
    if (paths.length === 0) continue;
    const uses: Where = {
      or: paths.map((path) => ({ [path]: { equals: id } })),
    };
    const live: Where[] = flattenedFields.some((f) => f.name === "status")
      ? [{ status: { equals: PUBLISHED } }]
      : [];
    const found = await req.payload.find({
      collection: slug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      req,
      where: { and: [...live, uses] },
    });
    if (found.docs.length > 0) return true;
  }
  for (const { slug, flattenedFields } of req.payload.config.globals) {
    const paths = mediaPaths(flattenedFields);
    if (paths.length === 0) continue;
    const global = await req.payload.findGlobal({
      slug,
      depth: 0,
      overrideAccess: true,
      req,
    });
    const held = paths.flatMap((path) => valuesAt(global, path.split(".")));
    if (held.some((value) => String(value) === String(id))) return true;
  }
  return false;
}

/** What lets a person add a file, and change any file, in each publication. */
const MEDIA_KEYS: Record<TenantSlug, { add: string; manage: string }> = {
  gms: { add: "cms.article.create", manage: "cms.article.manage" },
  signal: { add: "cms.signal.write", manage: SIGNAL_PUBLISH_KEY },
};

const managedTenants = (user: StaffUser): TenantSlug[] =>
  TENANTS.map((tenant) => tenant.slug).filter((slug) =>
    hasPermission(user, MEDIA_KEYS[slug].manage)
  );

export const createMedia: Access = ({ req }) =>
  TENANTS.some(({ slug }) => hasPermission(req.user, MEDIA_KEYS[slug].add));

/** A publication's own managers delete its files. */
export const deleteMedia: Access = async ({ req }) => {
  if (req.user?.isSuperuser === true) return true;
  const managed = managedTenants(req.user);
  if (managed.length === 0) return false;
  const ids = await tenantIds(req.payload, req);
  return { tenant: { in: managed.map((slug) => ids[slug]) } };
};

/**
 * Media edits follow the same rule as content edits: a writer changes their own
 * file while nothing published uses it; anything else needs the manager's key of
 * the file's publication. A file with no recorded uploader is a manager's.
 */
export const editMedia: Access = async (args) => {
  const { req, id } = args;
  if (req.user?.isSuperuser === true) return true;
  if (!(req.user && id)) return deleteMedia(args);
  const media = (await req.payload.findByID({
    collection: "media",
    id,
    depth: 1,
    disableErrors: true,
    overrideAccess: true,
    req,
  })) as { uploadedBy?: unknown; tenant?: { slug?: string } | null } | null;
  const slug = TENANTS.find((t) => t.slug === media?.tenant?.slug)?.slug;
  if (!(media && slug)) return false;
  if (hasPermission(req.user, MEDIA_KEYS[slug].manage)) return true;
  if (!hasPermission(req.user, MEDIA_KEYS[slug].add)) return false;
  const uploader =
    media.uploadedBy && typeof media.uploadedBy === "object"
      ? (media.uploadedBy as { id?: unknown }).id
      : media.uploadedBy;
  if (String(uploader) !== String(req.user.id)) return false;
  return !(await isUsedOnSite(req, id));
};

/**
 * Who may read media. Files and the site's own server-side reading stay public.
 * A signed-out REST request opens one weather file's details at a time.
 */
export const readMedia: Access = ({ req, id, isReadingStaticFile }) => {
  if (
    isCmsStaff(req.user) ||
    isReadingStaticFile ||
    (!req.user && req.payloadAPI !== "REST")
  )
    return true;
  if (id === undefined) return false;
  return req.user ? true : weatherFiles;
};

/** Recorded by the server when a file is added; nobody can set or change it. */
export const stampUploader: CollectionBeforeChangeHook = ({
  data,
  operation,
  originalDoc,
  req,
}) => ({
  ...data,
  uploadedBy:
    operation === "create" ? (req.user?.id ?? null) : originalDoc?.uploadedBy,
});

export const uploadedByField: Field = {
  name: "uploadedBy",
  type: "relationship",
  relationTo: "users",
  access: {
    create: () => false,
    read: ({ req }) => isCmsStaff(req.user),
    update: () => false,
  },
  admin: { readOnly: true, position: "sidebar" },
};
