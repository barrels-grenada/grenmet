/**
 * Connects this app's caught errors to the API's error intake (the kit listens
 * for them; see packages/pwa-kit/src/lib/client-error-intake.ts). With no API
 * origin configured nothing is listened to.
 */
import { installErrorIntake } from "@barrelsgd/pwa-kit/lib/client-error-intake";
import { env } from "@/env";

const INTAKE_PATH = "/api/v1/monitoring/public/client-errors";

/** The intake's full URL for an API origin, or "" when the origin is not set. */
export function intakeEndpoint(origin: string): string {
  return origin ? `${origin}${INTAKE_PATH}` : "";
}

/** Starts the listener once for this page load. Returns the function that stops it. */
export function startErrorIntake(): () => void {
  return installErrorIntake({
    endpoint: intakeEndpoint(env.VITE_API_URL),
    app: "events-scanner",
  });
}
