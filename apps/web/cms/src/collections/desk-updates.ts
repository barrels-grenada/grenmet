import type { FieldAccess } from "payload";
import {
  HOMEPAGE_KEY,
  hasPermission,
  PUBLISH_KEYS,
  staffField,
} from "../access";
import {
  bodyField,
  coverFields,
  includeInNewsletterField,
  socialField,
  summaryField,
} from "../fields/common";
import type { MediaKind } from "../lib/media-links";
import { checkMediaLink } from "../lib/media-links";
import { editorialCollection } from "./editorial";

const homepageEditors: FieldAccess = ({ req }) =>
  hasPermission(req.user, HOMEPAGE_KEY);
const pinAccess = { create: homepageEditors, update: homepageEditors };

/** "From the Desk": the forecast office blogging about what it issues. */
const base = editorialCollection({
  slug: "desk-updates",
  prefix: "updates",
  publishKey: PUBLISH_KEYS["desk-updates"],
  labels: { singular: "Desk update", plural: "Desk updates" },
  admin: {
    group: "GMS Content",
    description:
      'From the Desk: the forecast office writing about what it issues, plus service notices. Paste the product under Related links and tick Main link to show its live details; never type forecast figures or warnings here. A pasted issued product also shows a "Based on" line on the card. Pin keeps a post right after the official cards.',
  },
  fields: [
    { name: "title", type: "text", required: true, maxLength: 120 },
    {
      name: "kind",
      type: "select",
      required: true,
      defaultValue: "announcement",
      label: "About (product or service)",
      admin: {
        description:
          "The GMS product or service this post is about. It shows as the small label above the headline.",
      },
      options: [
        { label: "Forecasts", value: "forecasts" },
        { label: "Tropical weather outlook", value: "tropical-outlook" },
        { label: "Hazard bulletins", value: "bulletins" },
        { label: "CAP warnings", value: "cap-warnings" },
        { label: "Marine", value: "marine" },
        { label: "Aviation", value: "aviation" },
        { label: "Climate and data", value: "climate" },
        { label: "Service notice", value: "service-notice" },
        { label: "Community and education", value: "community" },
        { label: "Announcement", value: "announcement" },
      ],
    },
    {
      name: "format",
      type: "select",
      required: true,
      defaultValue: "standard",
      label: "Post type",
      admin: {
        description:
          "Standard: words and a picture. Audio or Video: also paste a share link, played only when a reader presses play. Chart: the picture is a chart (owner, 1 Nov 2026).",
      },
      options: [
        { label: "Standard", value: "standard" },
        { label: "Audio", value: "audio" },
        { label: "Video", value: "video" },
        { label: "Chart", value: "chart" },
      ],
    },
    {
      name: "mediaUrl",
      type: "text",
      label: "Media link",
      admin: {
        condition: (_data, sibling) =>
          sibling?.format === "video" || sibling?.format === "audio",
        description:
          "YouTube or Facebook for video, SoundCloud for audio. Paste the share link.",
      },
      validate: (
        value: unknown,
        { siblingData }: { siblingData: { format?: string } }
      ) => {
        const format = siblingData?.format;
        if (format !== "video" && format !== "audio") return true;
        if (typeof value !== "string" || !value.trim())
          return "Add the media link.";
        return checkMediaLink(format as MediaKind, value.trim());
      },
    },
    {
      name: "authorRole",
      type: "text",
      maxLength: 60,
      label: "Your role",
      admin: {
        description:
          'Shown after your name on the card, e.g. "Duty forecaster" or "Climate officer".',
      },
    },
    {
      name: "pinned",
      type: "checkbox",
      label: "Pin to the top of From the Desk",
      defaultValue: false,
      access: pinAccess,
      admin: {
        position: "sidebar",
        description:
          "Shows this post right after the official forecast cards, ahead of newer posts. Several pinned posts show newest first. Only homepage editors can pin.",
      },
    },
    {
      name: "pinUntil",
      type: "date",
      label: "Pin until",
      access: pinAccess,
      timezone: {
        defaultTimezone: "America/Grenada",
        supportedTimezones: [
          { label: "Grenada (AST)", value: "America/Grenada" },
        ],
        // Payload adds this field after the collection's reader rules run.
        override: ({ baseField }) => ({
          ...baseField,
          access: { ...pinAccess, read: staffField },
        }),
      },
      admin: {
        position: "sidebar",
        condition: (_data, sibling) => sibling?.pinned === true,
        date: { pickerAppearance: "dayAndTime" },
        description:
          "Use Grenada time. Leave blank to pin indefinitely. When the pin ends, the post returns to date order.",
      },
    },
    summaryField(200),
    // Every desk card shows a picture below its words, credited from the media
    // item's Credit field (owner, 1 Nov 2026).
    ...coverFields(),
    bodyField(false),
    includeInNewsletterField(PUBLISH_KEYS["desk-updates"]),
    socialField(PUBLISH_KEYS["desk-updates"], { platformImages: true }),
  ],
});

export const DeskUpdates = base;
