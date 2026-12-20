import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isOrganisationPathId } from "@/lib/account-links";
import { legacyAccountRedirect } from "@/lib/legacy-account-redirect";

interface Context {
  params: Promise<{ organisationId: string; venueId: string }>;
}

/** The venue check-in code screen moved to account.barrels.gd (ADR-0057). */
export async function GET(
  request: NextRequest,
  { params }: Context
): Promise<NextResponse> {
  const { organisationId, venueId } = await params;
  if (
    !(isOrganisationPathId(organisationId) && isOrganisationPathId(venueId))
  ) {
    return new NextResponse(null, { status: 404 });
  }
  return legacyAccountRedirect(
    `/organisations/${organisationId}/rewards/venues/${venueId}/code`,
    request.url
  );
}
