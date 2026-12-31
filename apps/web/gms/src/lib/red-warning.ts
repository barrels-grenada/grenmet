import { fetchPublicAlert } from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";
import { severityLevel } from "@/lib/cap-alerts";

/**
 * When the earliest take-action (red) warning in effect was issued, in epoch
 * ms. The warning list omits issue times, so each red warning's CAP detail
 * supplies `sent`. Returns null when there is no red warning or when any of
 * them cannot be read: the desk then keeps every post behind "Earlier posts".
 *
 * Known limit: for an updated warning, `sent` is the update's time, not the
 * first issue's. The public detail's `references` name the previous
 * message first and then earlier unexpired ones, but an expired one is left out,
 * so the list never reliably reaches the first issue, and reading them would cost
 * extra reads per update. So
 * posts written between the first issue and the latest update fold behind
 * "Earlier posts" rather than sitting above the warning. Nothing is hidden:
 * the fold is one click away and the posts still show there. Revisit if the
 * desk reports this as a problem.
 */
export async function redWarningIssuedAt(
  result: AlertsResult
): Promise<number | null> {
  if (result.status !== "ok") return null;
  const identifiers = [
    ...new Set(
      result.groups
        .flatMap((group) => group.alerts)
        .filter(
          (alert) =>
            alert.status === "Actual" &&
            severityLevel(alert.severity) === "take-action"
        )
        .map((alert) => alert.identifier)
    ),
  ];
  if (identifiers.length === 0) return null;
  const details = await Promise.all(
    identifiers.map((identifier) => fetchPublicAlert(identifier))
  );
  const issued = details.map((detail) =>
    detail.status === "ok" ? Date.parse(detail.alert.sent) : Number.NaN
  );
  return issued.every(Number.isFinite) ? Math.min(...issued) : null;
}
