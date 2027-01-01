import { HOME_SECTIONS } from "@barrelsgd/gms/home-sections";
import type { GlobalConfig } from "payload";
import { HOMEPAGE_KEY, hasPermission, isWeatherStaff } from "../access";
import { recordGlobalSave } from "../lib/publication-log";

/** Hide a homepage section for now; what leads a section is set on the posts. */
export const Homepage: GlobalConfig = {
  slug: "homepage",
  label: "Hide homepage sections",
  admin: {
    group: "GMS Content",
    // Anyone may read it, so the access rule does not keep it off the menu.
    hidden: ({ user }) => !isWeatherStaff(user),
    description:
      "Hide a homepage section for now, for example during a hurricane. What leads a section is set on the posts themselves: Lead story on Stories, Featured on Questions.",
  },
  access: {
    read: () => true,
    update: ({ req }) => hasPermission(req.user, HOMEPAGE_KEY),
    readVersions: ({ req }) => isWeatherStaff(req.user),
  },
  versions: { max: 20 },
  hooks: {
    afterChange: [recordGlobalSave("homepage", "Hide homepage sections")],
  },
  fields: [
    {
      name: "hiddenSections",
      type: "select",
      hasMany: true,
      options: [...HOME_SECTIONS],
      admin: { description: "Sections to hide from the homepage for now." },
    },
  ],
};
