import { lexicalEditor } from "@payloadcms/richtext-lexical";
import type { TextFieldSingleValidation } from "payload";
import { text } from "payload/shared";
import { slugPart } from "../fields/slug";
import { GAA } from "../lib/permissions";
import { addressHook, publicationCollection, titleField } from "./publication";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function articleDate(value: unknown) {
  if (value == null || value === "") return true;
  if (typeof value === "string" && DAY.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(value))
      return true;
  }
  return "Give a calendar date as YYYY-MM-DD or leave it empty.";
}

/** The address is made of the title alone. */
const checkTitle: TextFieldSingleValidation = (value, options) =>
  value && !slugPart(value)
    ? "Use letters or numbers in the title."
    : text(value, options);

export const GaaNews = publicationCollection({
  slug: "gaa-news",
  labels: { singular: "GAA news article", plural: "GAA news" },
  description:
    "The Grenada Airports Authority answers for every word. Use only text and pictures it has confirmed.",
  prepare: ({ data, originalDoc }) => {
    if (!data) return data;
    // Empty strings sort after dated items in a descending Postgres query.
    data.articleDate =
      (data.articleDate === undefined
        ? originalDoc?.articleDate
        : data.articleDate) ?? "";
    // Only a real publication can lock the address, even across a restore.
    data.publishedAt =
      originalDoc?.publishedAt ??
      (data.status === "published" ? new Date().toISOString() : null);
    return data;
  },
  slugHook: addressHook("gaa-news", ({ title }) => slugPart(title)),
  fields: [
    { ...titleField, validate: checkTitle },
    {
      name: "summary",
      type: "textarea",
      required: true,
      admin: { description: "One or two sentences under the title." },
    },
    {
      name: "articleDate",
      type: "text",
      label: "Original publication date",
      index: true,
      validate: articleDate,
      admin: {
        description: "YYYY-MM-DD. Leave empty if the real date is unknown.",
      },
    },
    {
      name: "cover",
      label: "Cover picture",
      type: "upload",
      relationTo: "media",
      filterOptions: {
        and: [
          GAA.files,
          { mimeType: { like: "image/" } },
          { credit: { exists: true } },
          { credit: { not_equals: "" } },
        ],
      },
      admin: { description: "Choose a GAA image with alt text and a credit." },
    },
    {
      name: "body",
      type: "richText",
      required: true,
      editor: lexicalEditor({
        features: ({ defaultFeatures }) =>
          defaultFeatures.filter(
            ({ key }) => !["upload", "relationship"].includes(key)
          ),
      }),
    },
  ],
});
