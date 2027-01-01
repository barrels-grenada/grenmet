import type {
  Access,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Field,
  Where,
} from "payload";
import { slugField, slugPart } from "../fields/slug";
import {
  enforceReview,
  stampPublication,
  workflowFields,
} from "../fields/workflow";
import {
  hasPermission,
  isSignalStaff,
  SIGNAL_PUBLISH_KEY,
} from "../lib/permissions";
import {
  recordPublication,
  recordRemoval,
  refuseDraftRestore,
} from "../lib/publication-log";
import { PUBLISHED } from "../lib/publication-status";
import { publishedWhere } from "../lib/publication-window";
import { isFeedRead } from "../lib/reader-fields";
import { limitCmsReaderSort } from "../lib/reader-sort";
import { signalTenant, tenantIds } from "../lib/tenants";

/** The sections of signal.barrels.gd, as its addresses name them. */
export const SIGNAL_SECTIONS = [
  { label: "Weather Ready", value: "weather-ready" },
  { label: "Check D Ting", value: "check-d-ting" },
  { label: "Opportunity", value: "opportunity" },
  { label: "News and community", value: "news-community" },
  { label: "Culture and life", value: "culture-life" },
  { label: "Sport", value: "sport" },
  { label: "Grenada and the world", value: "grenada-world" },
] as const;

const WEB_ADDRESS = /^https?:\/\/\S+$/u;

const signalStaff: Access = ({ req }) => isSignalStaff(req.user);
/** Staff read everything; the public feed reads only what is on the site. */
const readSignal: Access = ({ req }): boolean | Where => {
  if (isSignalStaff(req.user)) return true;
  return isFeedRead(req) ? { and: publishedWhere(new Date()) } : false;
};
const publisher: Access = ({ req }) =>
  hasPermission(req.user, SIGNAL_PUBLISH_KEY);

/** A publisher edits everything; a writer their own, until it is published. */
const editSignal: Access = ({ req }): boolean | Where => {
  if (hasPermission(req.user, SIGNAL_PUBLISH_KEY)) return true;
  if (!(req.user && isSignalStaff(req.user))) return false;
  return {
    and: [
      { author: { equals: req.user.id } },
      { status: { not_equals: PUBLISHED } },
    ],
  };
};

/** The shared workflow fields, with Signal's own words and readers of them. */
const signalWorkflow: Field[] = workflowFields.flatMap((field): Field[] => {
  if (!("name" in field)) return [field];
  // The writer types the byline; the weather staff's saved name is not used.
  if (field.name === "authorName") return [];
  if (field.name === "author" && field.type === "relationship")
    return [
      { ...field, access: { read: ({ req }) => isSignalStaff(req.user) } },
    ];
  return [field];
});

interface SignalOptions {
  fields: Field[];
  labels: CollectionConfig["labels"];
  slug: "signal-briefs" | "signal-stories";
  slugHook: CollectionBeforeValidateHook;
}

/**
 * One kind of Signal content. A signed-out request reads none of it; the public
 * gets published items through `app/api/public/signal` only.
 */
function signalCollection({
  fields,
  labels,
  slug,
  slugHook,
}: SignalOptions): CollectionConfig {
  return {
    slug,
    labels,
    admin: {
      group: "Grenada Signal",
      useAsTitle: "title",
      defaultColumns: ["title", "status", "publishedAt", "updatedAt"],
      hidden: ({ user }) => !isSignalStaff(user),
    },
    access: {
      create: signalStaff,
      read: readSignal,
      update: editSignal,
      delete: publisher,
      readVersions: signalStaff,
    },
    versions: { maxPerDoc: 20 },
    hooks: {
      beforeOperation: [limitCmsReaderSort, refuseDraftRestore],
      beforeValidate: [signalTenant, stampPublication, slugHook],
      beforeChange: [enforceReview(SIGNAL_PUBLISH_KEY)],
      afterChange: [recordPublication(slug, "title")],
      beforeDelete: [recordRemoval(slug, "title")],
    },
    fields: [...fields, slugField, ...signalWorkflow],
  };
}

/** The address stays as it is once the item has been published. */
const addressHook =
  (
    collection: SignalOptions["slug"],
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

const titleField: Field = {
  name: "title",
  type: "text",
  required: true,
  maxLength: 160,
};

const dekField: Field = {
  name: "dek",
  label: "Standfirst",
  type: "textarea",
  required: true,
  maxLength: 300,
};

const bodyField: Field = { name: "body", type: "richText", required: true };

export const SignalStories = signalCollection({
  slug: "signal-stories",
  labels: { singular: "Signal story", plural: "Signal stories" },
  slugHook: addressHook("signal-stories", ({ section, title }) =>
    [section, title].map(slugPart).filter(Boolean).join("/")
  ),
  fields: [
    titleField,
    dekField,
    {
      name: "section",
      type: "select",
      required: true,
      index: true,
      options: [...SIGNAL_SECTIONS],
      admin: { position: "sidebar" },
    },
    {
      name: "byline",
      type: "text",
      required: true,
      maxLength: 160,
      admin: { description: "The person who wrote it, as readers see it." },
    },
    {
      name: "heroImage",
      label: "Picture",
      type: "upload",
      relationTo: "media",
      // The multi-tenant plugin filters relationship fields, not uploads.
      filterOptions: async ({ req }) => ({
        tenant: { equals: (await tenantIds(req.payload, req)).signal },
      }),
    },
    {
      name: "tags",
      type: "text",
      hasMany: true,
      admin: { position: "sidebar" },
    },
    bodyField,
    {
      name: "sources",
      type: "array",
      maxRows: 20,
      fields: [
        { name: "label", type: "text", required: true, maxLength: 300 },
        {
          name: "url",
          label: "Link",
          type: "text",
          required: true,
          maxLength: 2000,
          validate: (value: unknown) =>
            typeof value === "string" && WEB_ADDRESS.test(value)
              ? true
              : "Paste a full web address.",
        },
      ],
    },
  ],
});

export const SignalBriefs = signalCollection({
  slug: "signal-briefs",
  labels: { singular: "Daily Signal", plural: "Daily Signal briefs" },
  // One brief a day: its date is its address.
  slugHook: addressHook("signal-briefs", ({ date }) =>
    String(date ?? "").slice(0, 10)
  ),
  fields: [
    titleField,
    dekField,
    {
      name: "date",
      type: "date",
      required: true,
      index: true,
      admin: { position: "sidebar" },
    },
    { name: "presenter", type: "text", required: true, maxLength: 160 },
    bodyField,
  ],
});
