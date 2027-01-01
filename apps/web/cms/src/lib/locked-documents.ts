import type { Access, SanitizedConfig } from "payload";
import { isCmsStaff, isSignalStaff, isWeatherStaff } from "./permissions";

const cmsStaff: Access = ({ req }) => isCmsStaff(req.user);

// Signal's staff see and end their own locks; who else edits what stays hidden.
const ownOrWeather: Access = ({ req }) =>
  isWeatherStaff(req.user) ||
  (req.user && isSignalStaff(req.user)
    ? { "user.value": { equals: req.user.id } }
    : false);

// A filter that matches nothing, not a refusal: the start and document pages read
// this list for everyone, and Payload does not catch a refusal there.
const lockRead: Access = async (args) =>
  (await ownOrWeather(args)) || { id: { exists: false } };

/**
 * Payload's own list of who is editing which record. It adds that collection to
 * the finished config, so its rules are set here.
 */
export function limitLockedDocuments(config: SanitizedConfig): SanitizedConfig {
  for (const item of config.collections)
    if (item.slug === "payload-locked-documents")
      item.access = {
        ...item.access,
        create: cmsStaff,
        read: lockRead,
        update: ownOrWeather,
        delete: ownOrWeather,
      };
  return config;
}
