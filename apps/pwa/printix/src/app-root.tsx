import { GateApp } from "@/components/gate-app";
import { env } from "@/env";
import { OrganiserApp } from "@/organiser/organiser-app";
import { isOrganiserPath } from "@/organiser/routing";
import { OpenApp } from "@/scan-job/open-app";
import { isOpenPath } from "@/scan-job/routing";
import { isVolunteerPath } from "@/volunteer/routing";
import { VolunteerApp } from "@/volunteer/volunteer-app";

/**
 * Picks the app by address. `/organiser` is the organiser screens, `/open` is the
 * Scan grant-link screen; every other address is the gate scanner, unchanged.
 * Only one of the three mounts per page load, which keeps their API client
 * settings apart.
 */
export function ScannerRoot({ pathname }: { readonly pathname: string }) {
  if (isVolunteerPath(pathname)) {
    return <VolunteerApp apiOrigin={env.VITE_API_URL} />;
  }
  if (isOpenPath(pathname)) {
    return (
      <OpenApp apiOrigin={env.VITE_API_URL} authOrigin={env.VITE_AUTH_URL} />
    );
  }
  return isOrganiserPath(pathname) ? (
    <OrganiserApp apiOrigin={env.VITE_API_URL} authOrigin={env.VITE_AUTH_URL} />
  ) : (
    <GateApp />
  );
}
