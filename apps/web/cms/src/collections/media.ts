import type { CollectionConfig } from "payload";
import { mediaDirectory } from "../env";
import {
  createMedia,
  deleteMedia,
  editMedia,
  readMedia,
  stampUploader,
  uploadedByField,
} from "../lib/media-access";
import { limitCmsReaderSort } from "../lib/reader-sort";
import { fileTenantFromPage } from "../lib/tenants";
import { isWebAddress } from "../lib/web-address";

/**
 * Media files are public and rarely change, so browsers and any cache in front
 * may keep them for a day and serve a stale copy for a week while refetching.
 * Without this every visit downloaded every picture again (issue #1233).
 */
export const MEDIA_CACHE_CONTROL =
  "public, max-age=86400, stale-while-revalidate=604800";

export function mediaResponseHeaders({ headers }: { headers: Headers }) {
  headers.set("Cache-Control", MEDIA_CACHE_CONTROL);
  return headers;
}

/** An empty link, or a full web address. */
const webAddress = (value: unknown) =>
  !value || isWebAddress(value) ? true : "Paste a full web address.";

export const Media: CollectionConfig = {
  slug: "media",
  labels: { singular: "Media", plural: "Media" },
  admin: {
    useAsTitle: "alt",
    description: "Images and documents. Each belongs to one publication.",
  },
  access: {
    create: createMedia,
    read: readMedia,
    update: editMedia,
    delete: deleteMedia,
  },
  hooks: {
    beforeOperation: [limitCmsReaderSort],
    beforeValidate: [fileTenantFromPage],
    beforeChange: [stampUploader],
  },
  upload: {
    staticDir: mediaDirectory,
    modifyResponseHeaders: mediaResponseHeaders,
    mimeTypes: [
      "image/*",
      "application/pdf",
      "text/plain",
      "text/csv",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "video/mp4",
    ],
  },
  fields: [
    {
      name: "alt",
      type: "text",
      required: true,
      admin: { description: "Alt text shown to screen readers." },
    },
    {
      name: "credit",
      type: "text",
      maxLength: 120,
      admin: {
        description:
          'Who made or supplied it, e.g. "GMS / A. Example" or "NOAA".',
      },
    },
    {
      name: "caption",
      type: "text",
      maxLength: 200,
      admin: {
        description:
          "Shown under the picture on Grenada Signal. Say so if it is a file or illustrative photo.",
      },
    },
    {
      name: "sourceUrl",
      label: "Source link",
      type: "text",
      maxLength: 2000,
      validate: webAddress,
      admin: {
        description: "Where the picture came from. The credit links to it.",
      },
    },
    {
      name: "licenceName",
      label: "Licence",
      type: "text",
      maxLength: 60,
      validate: (
        value: unknown,
        { siblingData }: { siblingData: Partial<{ licenceUrl: string }> }
      ) => {
        if (siblingData.licenceUrl && !value)
          return "Name the licence the link is for.";
        return String(value ?? "").length <= 60 || "60 characters at most.";
      },
      admin: {
        description: 'For example "CC BY 4.0". Needs the licence link.',
      },
    },
    {
      name: "licenceUrl",
      label: "Licence link",
      type: "text",
      maxLength: 2000,
      validate: (
        value: unknown,
        { siblingData }: { siblingData: Partial<{ licenceName: string }> }
      ) =>
        siblingData.licenceName && !value
          ? "A named licence needs its link."
          : webAddress(value),
    },
    uploadedByField,
  ],
};
