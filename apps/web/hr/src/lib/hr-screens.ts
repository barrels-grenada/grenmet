/**
 * The forms and reports hubs. Each form is still a screen in the GMS/GAA staff
 * portal (#2273, slice 4); the hub links there by path and the portal checks
 * access again. Reports point at live registers, here or in the portal.
 */
export interface HubLink {
  description: string;
  label: string;
  /** Path under `/<orgSlug>` in this app. */
  ownPath?: string;
  /** Path in the portal. */
  portalPath?: string;
}

export const FORM_LINKS: readonly HubLink[] = [
  {
    label: "Leave application",
    description: "Annual, sick or special leave. Submitted for approval.",
    ownPath: "/me/leave/new",
  },
  {
    label: "Shift exchange",
    description: "Swap a duty with a colleague. Submitted for approval.",
    ownPath: "/forms/shift-exchange",
  },
  {
    label: "Absentee report",
    description: "Log an unplanned absence. Submitted for approval.",
    ownPath: "/forms/absentee",
  },
  {
    label: "Daily status report",
    description: "Daily status sign-off. Filed as a record.",
    portalPath: "/hr/status",
  },
  {
    label: "Timesheet",
    description: "Hours for the pay period. Filed as a record.",
    portalPath: "/hr/timesheet",
  },
  {
    label: "Parking application",
    description: "Parking allocations and applications.",
    portalPath: "/hr/parking",
  },
];

export const REPORT_LINKS: readonly HubLink[] = [
  {
    label: "Roster",
    description:
      "Roster assignments by date and department. Check changes, absences and shift coverage before preparing attendance summaries.",
    ownPath: "/roster",
  },
  {
    label: "Staff list",
    description: "Everyone employed in this organisation, with their status.",
    ownPath: "/staff",
  },
  {
    label: "My leave",
    description: "Your own leave requests and their approval status.",
    ownPath: "/me/leave",
  },
  {
    label: "HR dashboard",
    description:
      "Submitted requests and approval status across HR, in the staff portal.",
    portalPath: "/hr",
  },
];
