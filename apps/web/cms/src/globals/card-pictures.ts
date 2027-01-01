import { CARD_PICTURE_KINDS } from "@barrelsgd/gms/card-pictures";
import type { Field, GlobalConfig } from "payload";
import { HOMEPAGE_KEY, hasPermission, isWeatherStaff } from "../access";
import {
  checkPicture,
  checkPictureCredit,
  checkShowUntil,
} from "../lib/card-pictures";
import { recordGlobalSave } from "../lib/publication-log";
import { weatherFiles } from "../lib/tenants";

/** The picker shows and reads Grenada time, whatever the editor's computer says. */
const GRENADA_TIME = {
  defaultTimezone: "America/Grenada",
  supportedTimezones: [{ label: "Grenada (AST)", value: "America/Grenada" }],
};

function kindFields(key: string, label: string): Field {
  return {
    name: key,
    type: "group",
    label,
    fields: [
      {
        name: "image",
        label: "Picture",
        type: "upload",
        relationTo: "media",
        filterOptions: weatherFiles,
        validate: checkPicture,
        admin: {
          description:
            "Best as 16:9, at least 1200 x 675 pixels. Its Alt text in the media library is the description read to screen readers.",
        },
      },
      {
        name: "credit",
        type: "text",
        maxLength: 120,
        validate: checkPictureCredit,
        admin: {
          description:
            'Printed under the picture, e.g. "Photo: GMS / A. Example". Needed with a picture.',
        },
      },
      {
        type: "row",
        fields: [
          {
            name: "showFrom",
            label: "Show from",
            type: "date",
            timezone: GRENADA_TIME,
            admin: {
              date: { pickerAppearance: "dayAndTime" },
              description:
                "Optional, Grenada time. Empty: from now. A later time takes the current picture down at once; the standard photo shows until then.",
              width: "50%",
            },
          },
          {
            name: "showUntil",
            label: "Show until",
            type: "date",
            timezone: GRENADA_TIME,
            validate: checkShowUntil,
            admin: {
              date: { pickerAppearance: "dayAndTime" },
              description:
                "Optional, Grenada time. Empty: until you change it. A change shows on the next page load.",
              width: "50%",
            },
          },
        ],
      },
    ],
  };
}

/**
 * The standing picture for each kind of homepage card. A desk post's own
 * picture of an issued product still wins; with neither, the weather site shows
 * its standard photo.
 */
export const CardPictures: GlobalConfig = {
  slug: "card-pictures",
  label: "Card pictures",
  admin: {
    group: "GMS Content",
    description:
      "One picture for each kind of card on the weather homepage. It stays when a new issue goes out. A pinned desk post about an issue still shows its own picture.",
  },
  access: {
    // The public site gets only what is showing now, through /api/public/home.
    // This keeps the schedule private, not the files: media is public.
    read: ({ req }) => isWeatherStaff(req.user),
    update: ({ req }) => hasPermission(req.user, HOMEPAGE_KEY),
    readVersions: ({ req }) => isWeatherStaff(req.user),
  },
  versions: { max: 20 },
  hooks: {
    afterChange: [recordGlobalSave("card-pictures", "Card pictures")],
  },
  fields: CARD_PICTURE_KINDS.map(({ key, label }) => kindFields(key, label)),
};
