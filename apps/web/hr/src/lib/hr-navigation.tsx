import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { filterNavigation } from "@barrelsgd/admin-kit/lib/navigation";
import {
  BookOpen,
  CalendarClock,
  CalendarDays,
  CarFront,
  CircleCheckBig,
  ClipboardList,
  FilePenLine,
  FileText,
  GraduationCap,
  House,
  Landmark,
  ReceiptText,
  Settings,
  Smartphone,
  Timer,
  Users,
  Wallet,
} from "lucide-react";
import { APPROVAL_KEY, PUNCH_KEYS } from "@/lib/approval-shared";
import { PARKING_ISSUE_KEY, PARKING_READ_KEY } from "@/lib/parking-shared";

/**
 * Permission keys that open a link, checked against what the API already
 * checks on the page behind it. A hint for the filter only: hiding is cosmetic
 * and every page and API call checks access again. `requires` holds one key, so
 * an item that several keys open lists them as `a|b`.
 */
const ANY = "|";
const PAYROLL_KEYS = [
  "hr.payroll.prepare",
  "hr.payroll.approve",
  "hr.payroll.export",
  "hr.payroll.read.amounts",
  "hr.payroll.read.department",
  "hr.payroll.rates.manage",
  "hr.payroll.tables.confirm",
].join(ANY);

const DOCUMENT_KEYS = [
  "hr.document.read.department",
  "hr.document.manage",
].join(ANY);

const PARKING_KEYS = [PARKING_READ_KEY, PARKING_ISSUE_KEY].join(ANY);

const READ_SIGN_KEYS = [
  "hr.read_sign.read",
  "hr.read_sign.publish",
  "hr.read_sign.withdraw",
  "hr.read_sign.remind",
].join(ANY);

export interface HrNavigationInput {
  /** Keys the person holds; `null` when they could not be read (own links only). */
  keys: ReadonlySet<string> | null;
  orgSlug: string;
}

/** Whether the person holds the key, or any of several joined with `|`. */
export function holdsKey(
  keys: ReadonlySet<string> | null,
  requires: string | undefined
): boolean {
  if (requires === undefined) {
    return true;
  }
  if (keys === null) {
    return false;
  }
  return requires.split(ANY).some((key) => keys.has(key));
}

/**
 * The one HR navigation: the sidebar, the search palette and the phone tab bar
 * all read it. "My HR" and "Work" are open to every employee (each page shows
 * the person's own records; Roster falls back to their own shifts). "HR staff"
 * links need the key the page behind them needs. The organisation slug is in
 * every address.
 */
export function hrNavigation({
  keys,
  orgSlug,
}: HrNavigationInput): AdminNavGroup[] {
  const base = `/${orgSlug}`;
  const groups: AdminNavGroup[] = [
    {
      id: "my-hr",
      label: "My HR",
      items: [
        {
          id: "home",
          title: "Home",
          url: base,
          icon: <House />,
          activeMatch: "exact",
        },
        {
          id: "me",
          title: "My record",
          url: `${base}/me`,
          icon: <BookOpen />,
          activeMatch: "exact",
          tab: true,
        },
        {
          id: "payslips",
          title: "Payslips",
          url: `${base}/me/payslips`,
          icon: <ReceiptText />,
          requires: "hr.payroll.read.self",
        },
        {
          id: "leave",
          title: "Leave",
          url: `${base}/me/leave`,
          icon: <CalendarDays />,
          tab: true,
        },
        {
          id: "timesheets",
          title: "Timesheets",
          url: `${base}/me/timesheets`,
          icon: <Timer />,
        },
        {
          id: "documents",
          title: "Documents",
          url: `${base}/me/documents`,
          icon: <FileText />,
        },
        {
          id: "my-parking",
          title: "My parking",
          url: `${base}/me/parking`,
          icon: <CarFront />,
        },
        {
          id: "my-training",
          title: "My training",
          url: `${base}/me/training`,
          icon: <GraduationCap />,
        },
        {
          id: "my-read-and-sign",
          title: "Read and sign",
          url: `${base}/me/read-and-sign`,
          icon: <FilePenLine />,
        },
      ],
    },
    {
      id: "work",
      label: "Work",
      items: [
        {
          id: "roster",
          title: "Roster",
          url: `${base}/roster`,
          icon: <CalendarClock />,
          tab: true,
        },
        {
          id: "approvals",
          title: "Approvals",
          url: `${base}/approvals`,
          icon: <CircleCheckBig />,
          requires: APPROVAL_KEY,
        },
        {
          id: "phone-punches",
          title: "Phone punches",
          url: `${base}/approvals/punches`,
          icon: <Smartphone />,
          requires: PUNCH_KEYS.join(ANY),
        },
        {
          id: "forms",
          title: "Forms",
          url: `${base}/forms`,
          icon: <ClipboardList />,
          tab: true,
        },
        {
          id: "training",
          title: "Training",
          url: `${base}/training`,
          icon: <GraduationCap />,
        },
        {
          id: "read-and-sign",
          title: "Documents to sign",
          url: `${base}/read-and-sign`,
          icon: <FilePenLine />,
          requires: READ_SIGN_KEYS,
        },
        {
          id: "reports",
          title: "Reports",
          url: `${base}/reports`,
          icon: <Landmark />,
        },
      ],
    },
    {
      id: "hr-staff",
      label: "HR staff",
      items: [
        {
          id: "staff",
          title: "Staff",
          url: `${base}/staff`,
          icon: <Users />,
          requires: "hr.staff.read",
        },
        {
          id: "staff-documents",
          title: "Staff documents",
          url: `${base}/documents`,
          icon: <FileText />,
          requires: DOCUMENT_KEYS,
        },
        {
          id: "parking",
          title: "Parking permits",
          url: `${base}/parking`,
          icon: <CarFront />,
          requires: PARKING_KEYS,
        },
        {
          id: "payroll",
          title: "Payroll",
          url: `${base}/payroll`,
          icon: <Wallet />,
          requires: PAYROLL_KEYS,
        },
        {
          id: "terminal",
          title: "Terminal",
          url: `${base}/terminal`,
          icon: <Timer />,
          requires: "roster.manage",
        },
        {
          id: "setup",
          title: "Setup",
          url: `${base}/setup`,
          icon: <Settings />,
          requires: "hr.setup.manage",
        },
      ],
    },
  ];
  return filterNavigation(groups, (item) => holdsKey(keys, item.requires));
}
