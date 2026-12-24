"use client";

import type { CarparkOverview } from "@barrelsgd/api-client";
import { useCallback, useEffect, useState } from "react";
import { Empty, Loading, ProblemNotice } from "@/components/notice";
import type { Problem } from "@/lib/problems";
import type { BusinessChoice } from "@/lib/product-api";
import { getOverview } from "@/lib/product-api";
import type { AppSession } from "@/lib/session";

/** One business's Barrels Parking. The first screen: replace it with the app's own. */
export function Workspace({
  business,
  onSessionEnded,
  session,
}: {
  readonly business: BusinessChoice;
  readonly onSessionEnded: () => void;
  readonly session: AppSession;
}) {
  const [overview, setOverview] = useState<CarparkOverview | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    setOverview(null);
    const outcome = await getOverview(session, business.id);
    if (outcome.ok) {
      setOverview(outcome.value);
    } else if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
    } else {
      setProblem(outcome.problem);
    }
  }, [session, business.id, onSessionEnded]);

  useEffect(() => {
    void load();
  }, [load]);

  if (problem) {
    return <ProblemNotice onRetry={() => void load()} problem={problem} />;
  }
  if (overview === null) {
    return <Loading what="your records" />;
  }
  return (
    <section className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold tracking-tight break-words">
        {overview.organisation_name}
      </h1>
      <Empty>Nothing here yet. This app is being built.</Empty>
    </section>
  );
}
