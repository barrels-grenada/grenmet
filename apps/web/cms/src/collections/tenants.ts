import type { CollectionConfig } from "payload";
import { isCmsStaff } from "../lib/permissions";

/** The publications (`lib/tenants.ts`). Rows come from migrations and sign-in. */
export const Tenants: CollectionConfig = {
  slug: "tenants",
  labels: { singular: "Publication", plural: "Publications" },
  admin: { useAsTitle: "name", hidden: true },
  access: {
    create: () => false,
    delete: () => false,
    update: () => false,
    read: ({ req }) => isCmsStaff(req.user),
  },
  fields: [
    { name: "name", type: "text", required: true },
    { name: "slug", type: "text", required: true, unique: true, index: true },
  ],
};
