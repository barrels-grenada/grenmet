import type { ComponentProps } from "react";
import { AlertGroups } from "@/components/pages/alert-groups";
import { fetchEventIcons } from "@/lib/event-icons";

/**
 * `AlertGroups` with the OCHA event icons of the live feed (#1308). The icons are
 * fetched here so the callers stay as they were; with the flag off, or the icon
 * service unread, the groups render exactly as before.
 */
export async function LiveAlertGroups(
  props: Omit<ComponentProps<typeof AlertGroups>, "icons">
) {
  return <AlertGroups {...props} icons={await fetchEventIcons()} />;
}
