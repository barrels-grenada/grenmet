/**
 * HR setup, regrouped by the job HR is doing (#3791). The old portal page was
 * one tab strip of eleven panels with no order; here the work is a short list
 * in the order a new organisation needs it. Every section is built in this app.
 */
export interface SetupSection {
  description: string;
  id: string;
  label: string;
  /** Path in this app, relative to the organisation. */
  nativePath: string;
}

export interface SetupGroup {
  id: string;
  label: string;
  sections: readonly SetupSection[];
}

export const SETUP_GROUPS: readonly SetupGroup[] = [
  {
    id: "structure",
    label: "1. Structure",
    sections: [
      {
        description: "The teams people belong to.",
        id: "departments",
        label: "Departments",
        nativePath: "setup/departments",
      },
      {
        description: "Grades inside each department, used when adding staff.",
        id: "grades",
        label: "Grades",
        nativePath: "setup/grades",
      },
      {
        description:
          "The roles that each grade suggests. A person confirms them.",
        id: "job-roles",
        label: "Job roles",
        nativePath: "setup/job-roles",
      },
    ],
  },
  {
    id: "people",
    label: "2. People",
    sections: [
      {
        description: "Add staff, approve registrations and read each record.",
        id: "staff",
        label: "Staff",
        nativePath: "staff",
      },
      {
        description: "Who reports to whom, and who has no supervisor yet.",
        id: "chart",
        label: "Organisation chart",
        nativePath: "staff/chart",
      },
      {
        description:
          "People with an account that no organisation has put on its staff yet.",
        id: "waiting",
        label: "Accounts without an employer",
        nativePath: "staff/waiting",
      },
      {
        description:
          "Service and probation dates, employee numbers and opening leave balances.",
        id: "baseline",
        label: "Staff baseline",
        nativePath: "setup/baseline",
      },
      {
        description:
          "Load opening leave balances for many people from a CSV file.",
        id: "balance-import",
        label: "Import leave balances",
        nativePath: "setup/balance-import",
      },
    ],
  },
  {
    id: "rules",
    label: "3. Calendar and rules",
    sections: [
      {
        description: "Shift types for rosters.",
        id: "shifts",
        label: "Shift types",
        nativePath: "setup/shifts",
      },
      {
        description: "Public holidays by year.",
        id: "holidays",
        label: "Holidays",
        nativePath: "setup/holidays",
      },
      {
        description: "Roster rules for the organisation and each department.",
        id: "roster-rules",
        label: "Roster rules",
        nativePath: "setup/roster-rules",
      },
      {
        description:
          "Who is told about leave, rosters and timesheets, and when.",
        id: "notifications",
        label: "Notifications",
        nativePath: "setup/notifications",
      },
      {
        description:
          "Whether people may approve their own requests, and who approves each stage.",
        id: "policies",
        label: "Approval policies",
        nativePath: "setup/policies",
      },
    ],
  },
];

/** A department name is shown and sent trimmed, 1 to 255 characters. */
export const DEPARTMENT_NAME_MAX = 255;
