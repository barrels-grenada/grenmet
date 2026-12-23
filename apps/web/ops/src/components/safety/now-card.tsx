import { NeedsMe } from "@/components/safety/my-work";
import { LINK } from "@/components/safety/parts";
import { loadSafety } from "@/lib/safety/load";
import { grenadaToday } from "@/lib/safety/words";
import { isLate, myWork } from "@/lib/safety/work";

/** Shown while the issues load; with scripts off it stays, so it must be useful alone. */
export function SafetyCardWaiting({ org }: { org: string }) {
  return (
    <section
      aria-label="Safety"
      className="bg-card space-y-1 rounded-md border p-4"
    >
      <h2 className="font-semibold">Safety</h2>
      <p className="text-sm">
        <a className={LINK} href={`/${encodeURIComponent(org)}/safety`}>
          Open the safety issues
        </a>
      </p>
    </section>
  );
}

/** The safety issues in short on the Now page. It is read when the page opens, not with the picture. */
export async function SafetyCard({
  org,
  session,
}: {
  org: string;
  session: { accessToken: string; userId: string };
}) {
  const overview = await loadSafety(session, org);
  const base = `/${encodeURIComponent(org)}/safety`;
  if (overview.kind !== "ok") {
    return overview.kind === "unavailable" ? (
      <section
        aria-label="Safety"
        className="bg-card space-y-1 rounded-md border p-4"
      >
        <h2 className="font-semibold">Safety</h2>
        <p className="text-sm">
          The safety issues could not be loaded.{" "}
          <a className={LINK} href={base}>
            Try the safety page
          </a>
        </p>
      </section>
    ) : null;
  }
  const today = grenadaToday();
  const details = overview.issues.flatMap((i) => (i.detail ? [i.detail] : []));
  const late = details
    .flatMap((d) => d.actions)
    .filter((a) => isLate(a, today)).length;
  return (
    <section
      aria-label="Safety"
      className="bg-card space-y-3 rounded-md border p-4"
    >
      <h2 className="flex flex-wrap items-baseline justify-between gap-2 font-semibold">
        Safety
        <span className="text-muted-foreground text-xs font-normal">
          {overview.issues.length} open,{" "}
          {late === 1 ? "1 action late" : `${late} actions late`}
        </span>
      </h2>
      <NeedsMe
        base={`${base}/${overview.programme.path}`}
        rights={overview.rights}
        today={today}
        work={myWork(details, session.userId)}
      />
      <p className="text-sm">
        <a className={LINK} href={base}>
          Open the safety issues
        </a>
      </p>
    </section>
  );
}
