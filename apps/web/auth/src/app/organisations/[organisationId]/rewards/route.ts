import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isOrganisationPathId } from "@/lib/account-links";
import { legacyAccountRedirect } from "@/lib/legacy-account-redirect";

interface Context {
  params: Promise<{ organisationId: string }>;
}

/** Organisation rewards moved to account.barrels.gd (ADR-0057). */
export async function GET(
  request: NextRequest,
  { params }: Context
): Promise<NextResponse> {
  const { organisationId } = await params;
  if (!isOrganisationPathId(organisationId)) {
    return new NextResponse(null, { status: 404 });
  }
  return legacyAccountRedirect(
    `/organisations/${organisationId}/rewards`,
    request.url
  );
}
