import type {
  Access,
  CollectionBeforeChangeHook,
  Field,
  FlattenedField,
  PayloadRequest,
  Where,
} from "payload";
import { hasPermission } from "../access";
import { isWeatherStaff } from "./permissions";
import { PUBLISHED } from "./publication-status";

const MANAGE_KEY = "cms.article.manage";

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

/**
 * Media edits follow the same rule as content edits: a writer changes their own
 * file while nothing published uses it; anything else needs
 * `cms.article.manage`. A file with no recorded uploader is a manager's.
 */
export const editMedia: Access = async ({ req, id }) => {
  if (hasPermission(req.user, MANAGE_KEY)) return true;
  if (!(hasPermission(req.user, "cms.article.create") && req.user && id))
    return false;
  const media = (await req.payload.findByID({
    collection: "media",
    id,
    depth: 0,
    disableErrors: true,
    overrideAccess: true,
    req,
  })) as { uploadedBy?: unknown } | null;
  if (String(media?.uploadedBy) !== String(req.user.id)) return false;
  return !(await isUsedOnSite(req, id));
};

/**
 * Who may read media. Single files stay public, and so does the site's own
 * server-side reading; the signed-out REST list and count do not.
 */
export const readMedia: Access = ({ req, id, isReadingStaticFile }) =>
  isWeatherStaff(req.user) ||
  Boolean(isReadingStaticFile) ||
  (!req.user && req.payloadAPI !== "REST") ||
  id !== undefined;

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
    read: ({ req }) => isWeatherStaff(req.user),
    update: () => false,
  },
  admin: { readOnly: true, position: "sidebar" },
};
