import type { AccountProfilePublic } from "@barrelsgd/api-client";
import type { Route } from "next";
import { PROFILE_PHOTO_HREF } from "@/lib/account-sections";

export type ChecklistKey =
  | "address"
  | "email"
  | "name"
  | "phone"
  | "photo"
  | "username";

/** Where the person stands with their username; the API decides. */
export type UsernameState = "first" | "fix" | "locked";

export interface ChecklistItem {
  /**
   * The one action of the row: an editor page, or the photo block of the
   * "Personal info" page. Null when the row has none (the email).
   */
  action: { href: Route; label: string } | null;
  done: boolean;
  key: ChecklistKey;
  title: string;
  /** What is stored when done, or what to do when not. */
  value: string;
}

/** First and last name as one line, without a stray space when one is empty. */
export function fullName(profile: AccountProfilePublic): string {
  return [profile.first_name, profile.last_name]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * The rows of "Finish your profile", in order. The email is always done:
 * the person signed in with it. A name the sign-up made up (the API says so) is
 * not done. `hasPhoto` is null when the photo could not be checked.
 */
export function profileChecklist(
  profile: AccountProfilePublic,
  hasPhoto: boolean | null,
  usernameState?: UsernameState | null
): ChecklistItem[] {
  const nameDone = !profile.name_is_placeholder;
  const phoneDone = Boolean(profile.phone);
  const addressDone = Boolean(profile.address);
  let photoValue = "Add a photo so people recognise you.";
  if (hasPhoto) photoValue = "Photo added";
  if (hasPhoto === null) photoValue = "We could not check your photo just now.";
  const items: ChecklistItem[] = [
    {
      action: null,
      done: true,
      key: "email",
      title: "Email",
      value: profile.email,
    },
    {
      action: {
        href: "/profile/name",
        label: nameDone ? "Edit name" : "Add your name",
      },
      done: nameDone,
      key: "name",
      title: "Your name",
      value: nameDone
        ? fullName(profile)
        : "Tell us what to call you on bookings and receipts.",
    },
    {
      action: {
        href: "/profile/phone",
        label: phoneDone ? "Change phone number" : "Add a phone number",
      },
      done: phoneDone,
      key: "phone",
      title: "Phone number",
      value:
        profile.phone ??
        "Add a number so a business can reach you about a booking.",
    },
    {
      action: {
        href: "/profile/address",
        label: addressDone ? "Change address" : "Add your address",
      },
      done: addressDone,
      key: "address",
      title: "Address",
      value: addressDone
        ? "Address added"
        : "Optional. Add your postal address in Grenada.",
    },
    {
      action: {
        href: PROFILE_PHOTO_HREF as Route,
        label: hasPhoto ? "Change photo" : "Add a photo",
      },
      done: hasPhoto === true,
      key: "photo",
      title: "Photo",
      value: photoValue,
    },
  ];
  // Left out while the state is unknown (not read yet); a failed read is not "to do".
  if (usernameState) {
    const chosen = usernameState !== "first";
    items.splice(1, 0, {
      action:
        usernameState === "locked"
          ? null
          : {
              href: "/profile/username",
              label: chosen ? "Fix username" : "Choose your username",
            },
      done: chosen,
      key: "username",
      title: "Your username",
      value: chosen
        ? "Username chosen"
        : "Pick the username people will know you by. You can change it once.",
    });
  }
  return items;
}

/** True when no row is left to do. A photo that could not be checked is not done. */
export function isChecklistComplete(items: readonly ChecklistItem[]): boolean {
  return items.every((item) => item.done);
}
