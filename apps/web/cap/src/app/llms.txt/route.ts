import { llmsTxtResponse } from "@barrelsgd/ui/lib/llms-txt";
import { splitActive, toAlertView } from "@/lib/alerts";
import { fetchActive, fetchPast, fetchStandingIn } from "@/lib/cap-api";
import { env } from "@/lib/env";
import { buildLlmsText } from "@/lib/llms-txt";
import { reportError } from "@/lib/report-error";

export const dynamic = "force-dynamic";

type Feed = Awaited<ReturnType<typeof fetchActive>>;

/** Alerts change quickly: a complete answer is kept for one minute only. */
const ALERTS_MAX_AGE = 60;

/**
 * The alerts of a feed answer (a stale answer still lists them), or null when the
 * feed could not be read.
 */
function alertsOf(result: Feed | null) {
  return result?.status === "ok" || result?.status === "stale"
    ? result.data
    : null;
}

export async function GET(): Promise<Response> {
  const [active, past] = await Promise.all(
    [fetchActive, fetchPast].map((read) =>
      read().catch((error: unknown) => {
        reportError(error, "cap-llms-txt");
        return null;
      })
    )
  );
  const now = new Date();
  const listed = alertsOf(active ?? null);
  const current = listed
    ? splitActive(listed, now, await fetchStandingIn(listed, now)).actual
    : null;
  const earlier =
    alertsOf(past ?? null)?.flatMap((alert) => toAlertView(alert, now) ?? []) ??
    null;
  // Cached (briefly) only when both feeds answered fresh.
  const fresh = active?.status === "ok" && past?.status === "ok";
  return llmsTxtResponse(
    buildLlmsText(env.NEXT_PUBLIC_SITE_URL, {
      active: current,
      activeStale: active?.status === "stale",
      past: earlier,
    }),
    fresh,
    ALERTS_MAX_AGE
  );
}
