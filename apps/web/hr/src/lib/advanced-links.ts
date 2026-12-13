/**
 * The advanced HR screens that still live in the GMS/GAA staff portal
 * (#2273, slice 8). Each is a path in the portal; the Advanced page links
 * there until the screen moves into this app.
 */
export interface AdvancedLink {
  description: string;
  label: string;
  path: string;
}

export const ADVANCED_LINKS: readonly AdvancedLink[] = [
  {
    description:
      "Approval policies, opening-balance import, union coverage, roster overrides and notification snoozes.",
    label: "More HR setup tools",
    path: "/hr-setup",
  },
  {
    description: "Pay periods, pay rates, tables, deductions and exports.",
    label: "Payroll",
    path: "/hr/payroll",
  },
  {
    description: "Clock terminal punches and the terminal import.",
    label: "Terminal punches",
    path: "/hr/terminal",
  },
  {
    description: "HR forms and their submissions.",
    label: "Forms",
    path: "/hr/forms",
  },
  {
    description: "Training records and courses.",
    label: "Training",
    path: "/hr/training",
  },
  {
    description: "Parking allocations.",
    label: "Parking",
    path: "/hr/parking",
  },
  {
    description: "HR reports.",
    label: "Reports",
    path: "/hr/reports",
  },
];

/**
 * The portal link for one screen, or undefined when the portal address is not
 * a plain http(s) URL. Roster editing and other screens link by path only.
 */
export function portalHref(
  portalUrl: string | undefined,
  path: string
): string | undefined {
  if (!portalUrl) {
    return undefined;
  }
  try {
    const base = new URL(portalUrl);
    if (base.protocol !== "https:" && base.protocol !== "http:") {
      return undefined;
    }
    return new URL(path, base.origin).href;
  } catch {
    return undefined;
  }
}
