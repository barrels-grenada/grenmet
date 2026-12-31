/**
 * The forms and reports hubs. Every form is a screen of this app, which decides access
 * itself. Reports point at live registers, here or in the portal.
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
    ownPath: "/forms/shift-exchange/new",
  },
  {
    label: "Absentee report",
    description: "Log an unplanned absence. Submitted for approval.",
    ownPath: "/forms/absentee/new",
  },
  {
    label: "Daily status report",
    description: "Daily status sign-off. Filed as a record.",
    ownPath: "/forms/status/new",
  },
  {
    label: "Timesheet",
    description: "Hours for a period of up to 31 days. Submitted for approval.",
    ownPath: "/me/timesheets/new",
  },
  {
    label: "Parking application",
    description: "Apply for a permit or renew one. Submitted for approval.",
    ownPath: "/me/parking",
  },
];

/** Where the forms a person sent, or kept as a draft, are found again. */
export const FILED_LINKS: readonly HubLink[] = [
  {
    label: "My leave",
    description: "Leave requests, drafts and returned ones.",
    ownPath: "/me/leave",
  },
  {
    label: "My shift exchanges",
    description: "Exchanges you asked for, and requests to you.",
    ownPath: "/forms/shift-exchange",
  },
  {
    label: "My absentee reports",
    description: "Reports about you, and those you sent for a colleague.",
    ownPath: "/forms/absentee",
  },
  {
    label: "Daily status reports",
    description: "Your reports, and those of departments you may read.",
    ownPath: "/forms/status",
  },
  {
    label: "My time sheets",
    description: "Time sheets, drafts and returned ones.",
    ownPath: "/me/timesheets",
  },
  {
    label: "My parking",
    description: "Applications and permits.",
    ownPath: "/me/parking",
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
