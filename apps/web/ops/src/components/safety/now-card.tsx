import { NeedsMe } from "@/components/safety/my-work";
import { LINK } from "@/components/safety/parts";
import { loadWork } from "@/lib/safety/load";
import { lateWords } from "@/lib/safety/words";

const OPEN_LINK = `${LINK} max-lg:min-h-11 max-lg:content-center`;

/** Shown while the issues load; with scripts off it stays, so it must be useful alone. */
export function SafetyCardWaiting({ org }: { org: string }) {
  return (
    <section
      aria-label="Safety"
      className="bg-card space-y-1 rounded-md border p-4"
    >
      <h2 className="font-semibold">Safety</h2>
      <p className="text-sm">
        <a className={OPEN_LINK} href={`/${encodeURIComponent(org)}/safety`}>
          Open the safety issues
        </a>
      </p>
    </section>
  );
}

/** The safety issues in short on the Now page. It is read when the page opens, not with the picture. */
export async function SafetyCard({
  accessToken,
  org,
}: {
  accessToken: string;
  org: string;
}) {
  const result = await loadWork(accessToken, org);
  const base = `/${encodeURIComponent(org)}/safety`;
  if (result.kind !== "ok") {
    return result.kind === "unavailable" ? (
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
  const { programme, work } = result;
  return (
    <section
      aria-label="Safety"
      className="bg-card space-y-3 rounded-md border p-4"
    >
      <h2 className="flex flex-wrap items-baseline justify-between gap-2 font-semibold">
        Safety
        <span className="text-muted-foreground text-xs font-normal">
          {work.open_cases} open, {lateWords(work.late_actions)}
        </span>
      </h2>
      <NeedsMe base={`${base}/${programme.path}`} work={work} />
      <p className="text-sm">
        <a className={OPEN_LINK} href={base}>
          Open the safety issues
        </a>
      </p>
    </section>
  );
}
