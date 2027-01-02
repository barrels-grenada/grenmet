import type { Field } from "payload";
import { slugPart } from "../fields/slug";
import { SIGNAL } from "../lib/permissions";
import { isWebAddress } from "../lib/web-address";
import { addressHook, publicationCollection, titleField } from "./publication";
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

const dekField: Field = {
  name: "dek",
  label: "Standfirst",
  type: "textarea",
  required: true,
  maxLength: 300,
};

const bodyField: Field = { name: "body", type: "richText", required: true };

export const SignalStories = publicationCollection({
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
      filterOptions: SIGNAL.files,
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
            isWebAddress(value) ? true : "Paste a full web address.",
        },
      ],
    },
  ],
});

export const SignalBriefs = publicationCollection({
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
