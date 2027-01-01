import type { Access, SanitizedConfig } from "payload";
import { isWeatherStaff } from "./permissions";

const weatherStaff: Access = ({ req }) => isWeatherStaff(req.user);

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
        read: weatherStaff,
        update: weatherStaff,
        delete: weatherStaff,
      };
  return config;
}
