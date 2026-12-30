import {
  StudioPlainFrame,
  StudioShell,
} from "@/components/studio/studio-shell";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { findOrganisation } from "@/lib/studio-api";
import { loadBusinessProfile, loadPendingRequests } from "@/lib/studio-pending";
import { canManageBookings, DEFAULT_TIMEZONE } from "@/lib/studio-view";

interface ShellData {
  canManage: boolean;
  name: string | null;
  paused: boolean;
  pendingCount: number | null;
  publicSlug: string | null;
}

/**
 * What the shell shows: the business name, its public page, the role (which
 * decides the admin-only links; every page and the API check it again) and the
 * count of bookings waiting to be confirmed. Each read that fails leaves its
 * piece out and is reported; the pages answer their own failures.
 */
async function loadShellData(
  accessToken: string,
  orgSlug: string
): Promise<ShellData> {
  const data: ShellData = {
    canManage: false,
    name: null,
    paused: false,
    pendingCount: null,
    publicSlug: null,
  };
  try {
    const org = await findOrganisation(accessToken, orgSlug);
    if (!org) {
      return data;
    }
    data.name = org.name;
    data.canManage = canManageBookings(org.role);
    // Read from the same organisation list, so the banner costs no extra call.
    data.paused = org.paused_at != null;
    const profile = await loadBusinessProfile(accessToken, org.id);
    data.publicSlug = profile.publicSlug ?? null;
    const pending = await loadPendingRequests(
      accessToken,
      org.id,
      profile.timezone || DEFAULT_TIMEZONE
    );
    data.pendingCount = pending.total;
  } catch (error) {
    reportError(error, "studio");
  }
  return data;
}

export default async function OrganisationLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}>) {
  const { orgSlug } = await params;
  const session = await getSession();
  if (!session) {
    return <StudioPlainFrame>{children}</StudioPlainFrame>;
  }
  const data = await loadShellData(session.accessToken, orgSlug);
  return (
    <StudioShell
      canManage={data.canManage}
      name={data.name ?? "Barrels Bookings Studio"}
      orgSlug={orgSlug}
      paused={data.paused}
      pendingCount={data.pendingCount}
      publicHref={data.publicSlug ? `/${data.publicSlug}` : null}
      user={{
        email: session.email,
        id: session.userId,
        name: session.name,
      }}
    >
      {children}
    </StudioShell>
  );
}
