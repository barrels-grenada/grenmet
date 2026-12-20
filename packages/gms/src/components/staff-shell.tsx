import { cookies } from "next/headers";
import type { StaffShellProps } from "./staff-shell-frame";
import { StaffShellFrame } from "./staff-shell-frame";

export type { StaffShellProps } from "./staff-shell-frame";

/**
 * The GMS staff shell: the sidebar + header that GMS Pro (gmsdash) introduced,
 * shared so the CAP warning desk renders in the same frame (#4376). A Server
 * Component; it reads only the saved sidebar state, never the session.
 */
export async function StaffShell(props: StaffShellProps) {
  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";
  return <StaffShellFrame {...props} defaultOpen={defaultOpen} />;
}
