import type { Access, SanitizedConfig } from "payload";
import { isWeatherStaff } from "./permissions";

const weatherStaff: Access = ({ req }) => isWeatherStaff(req.user);

// A filter that matches nothing, not a refusal: the start and document pages read
// this list for everyone, and Payload does not catch a refusal there.
const weatherRead: Access = ({ req }) =>
  isWeatherStaff(req.user) || { id: { exists: false } };

/**
 * Payload's own list of who is editing which record. It adds that collection to
 * the finished config, so its rules are set here.
 */
export function limitLockedDocuments(config: SanitizedConfig): SanitizedConfig {
  for (const item of config.collections)
    if (item.slug === "payload-locked-documents")
      item.access = {
        ...item.access,
        create: weatherStaff,
        read: weatherRead,
        update: weatherStaff,
        delete: weatherStaff,
      };
  return config;
}
