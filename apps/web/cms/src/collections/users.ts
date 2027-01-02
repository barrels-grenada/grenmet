import type { CollectionConfig } from "payload";
import { isEditor } from "../access";
import { fastApiStrategy } from "../lib/fastapi-strategy";
import { tenantsFromKeys } from "../lib/tenants";

const identityAccess = { create: () => false, update: () => false };
export const Users: CollectionConfig = {
  slug: "users",
  labels: { singular: "CMS user", plural: "CMS users" },
  auth: { disableLocalStrategy: true, strategies: [fastApiStrategy] },
  admin: {
    useAsTitle: "username",
    description:
      "GAA news roles are managed by the organisation owner. Weather and Signal access is managed in GMS Admin → Users.",
  },
  hooks: { beforeChange: [tenantsFromKeys] },
  access: {
    create: () => false,
    delete: () => false,
    update: () => false,
    read: ({ req }) => {
      if (isEditor(req.user)) return true;
      return req.user ? { id: { equals: req.user.id } } : false;
    },
  },
  fields: [
    {
      name: "fastapiUserId",
      type: "text",
      required: true,
      unique: true,
      index: true,
      access: identityAccess,
      admin: { readOnly: true },
    },
    {
      name: "username",
      type: "text",
      required: true,
      access: identityAccess,
      admin: { readOnly: true },
    },
    {
      name: "email",
      type: "email",
      required: true,
      access: identityAccess,
      admin: { readOnly: true },
    },
    {
      name: "permissionKeys",
      type: "json",

      defaultValue: [],
      access: identityAccess,
      admin: { hidden: true },
    },
    {
      name: "isSuperuser",
      type: "checkbox",
      defaultValue: false,
      access: identityAccess,
      admin: { hidden: true },
    },
    {
      name: "role",
      type: "select",
      required: true,
      defaultValue: "author",
      options: [
        { label: "Author", value: "author" },
        { label: "Editor", value: "editor" },
      ],
      access: identityAccess,
      admin: { readOnly: true, hidden: true },
    },
  ],
};
