import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { FileText, HardHat, ListChecks } from "lucide-react";

/** The menu items of the actions, the daily report and the projects (#1873). */
export function reportNavigation(base: string): AdminNavGroup["items"] {
  return [
    {
      id: "actions",
      title: "Actions",
      url: `${base}/actions`,
      icon: <ListChecks />,
      requires: "org",
      tab: true,
    },
    {
      id: "daily",
      title: "Daily report",
      url: `${base}/daily`,
      icon: <FileText />,
      requires: "org",
      tab: true,
    },
    {
      id: "projects",
      title: "Projects",
      url: `${base}/projects`,
      icon: <HardHat />,
      requires: "org",
    },
  ];
}
