import type {
  Access,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Field,
  Where,
} from "payload";
import { slugField } from "../fields/slug";
import {
  enforceReview,
  stampPublication,
  workflowFields,
} from "../fields/workflow";
import type { ArticleSlug } from "../lib/permissions";
import { GAA, hasPermission, publicationOf, staffOf } from "../lib/permissions";
import {
  recordPublication,
  recordRemoval,
  refuseDraftRestore,
} from "../lib/publication-log";
import { PUBLISHED } from "../lib/publication-status";
import { publishedWhere } from "../lib/publication-window";
import { isFeedRead } from "../lib/reader-fields";
import { limitCmsReaderSort } from "../lib/reader-sort";
import { assignTenant } from "../lib/tenants";

/** The corporate website is built once and then read, so a time counts from the next build. */
const GAA_WHEN: Partial<Record<string, string>> = {
  publishAt:
    "Optional. The article appears when the website is next built after this time. Leave empty to show it with the next build.",
  unpublishAt:
    "Optional. The article leaves the website when it is next built after this time, not at the time itself. It stays in the CMS.",
};

interface PublicationOptions {
  description?: string;
  fields: Field[];
  labels: CollectionConfig["labels"];
  prepare?: CollectionBeforeValidateHook;
  slug: ArticleSlug;
  slugHook: CollectionBeforeValidateHook;
}

export function publicationCollection({
  fields,
  labels,
  slug,
  slugHook,
  prepare,
  description,
}: PublicationOptions): CollectionConfig {
  const publication = publicationOf(slug);
  if (!publication) throw new Error(`Missing publication for ${slug}`);
  const staff = (user: unknown) => staffOf(user, publication);
  const staffOnly: Access = ({ req }) => staff(req.user);
  const publisher: Access = ({ req }) =>
    hasPermission(req.user, publication.manage);
  const read: Access = ({ req }): boolean | Where => {
    if (staff(req.user)) return true;
    return isFeedRead(req) ? { and: publishedWhere(new Date()) } : false;
  };
  const update: Access = ({ req }): boolean | Where => {
    if (hasPermission(req.user, publication.manage)) return true;
    if (!(req.user && staff(req.user))) return false;
    return {
      and: [
        { author: { equals: req.user.id } },
        { status: { not_equals: PUBLISHED } },
      ],
    };
  };
  const workflow = workflowFields.flatMap((field): Field[] => {
    if (!("name" in field)) return [field];
    if (field.name === "authorName") return [];
    const when = publication === GAA && GAA_WHEN[field.name];
    if (when)
      return [
        { ...field, admin: { ...field.admin, description: when } } as Field,
      ];
    if (
      publication === GAA &&
      field.name === "publishedAt" &&
      field.type === "date"
    )
      return [
        {
          ...field,
          admin: { hidden: true },
          access: { read: ({ req }) => staff(req.user) },
        },
      ];
    if (field.name === "author" && field.type === "relationship")
      return [
        {
          ...field,
          admin: {
            position: "sidebar",
            readOnly: true,
            hidden: publication === GAA,
          },
          access: { read: ({ req }) => staff(req.user) },
        },
      ];
    return [field];
  });
  return {
    slug,
    labels,
    admin: {
      group: publication.name,
      description,
      useAsTitle: "title",
      defaultColumns: [
        "title",
        "status",
        publication === GAA ? "articleDate" : "publishedAt",
        "updatedAt",
      ],
      hidden: ({ user }) => !staff(user),
    },
    access: {
      create: staffOnly,
      read,
      update,
      delete: publisher,
      readVersions: staffOnly,
    },
    versions: { maxPerDoc: 20 },
    hooks: {
      beforeOperation: [limitCmsReaderSort, refuseDraftRestore],
      beforeValidate: [
        assignTenant(publication.slug),
        stampPublication,
        ...(prepare ? [prepare] : []),
        slugHook,
      ],
      beforeChange: [enforceReview(publication.manage)],
      afterChange: [recordPublication(slug, "title")],
      beforeDelete: [recordRemoval(slug, "title")],
    },
    fields: [...fields, slugField, ...workflow],
  };
}

/** The address stays as it is once the item has been published. */
export const addressHook =
  (
    collection: PublicationOptions["slug"],
    build: (values: Record<string, unknown>) => string
  ): CollectionBeforeValidateHook =>
  async ({ data, originalDoc, req }) => {
    if (!data) return data;
    if (originalDoc?.slug && originalDoc.publishedAt) {
      data.slug = originalDoc.slug;
      return data;
    }
    // Server code may bring an address readers already have (lib/signal-import.ts).
    // A request cannot set the context.
    const base =
      !originalDoc?.id && typeof req.context.address === "string"
        ? req.context.address
        : build({ ...originalDoc, ...data });
    const existing = await req.payload.find({
      collection,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      req,
      where: { slug: { equals: base } },
    });
    data.slug =
      existing.docs[0] && existing.docs[0].id !== originalDoc?.id
        ? `${base}-${Date.now().toString(36)}`
        : base;
    return data;
  };

export const titleField = {
  name: "title",
  type: "text",
  required: true,
  maxLength: 160,
} satisfies Field;
