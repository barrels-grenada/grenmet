"use client";

import { AskToJoin } from "@barrelsgd/pwa-kit/components/ask-to-join";
import { NoConnection } from "@barrelsgd/pwa-kit/components/no-connection";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { BusinessChoice } from "@/lib/product-api";

interface BusinessPickerProps {
  /** null while the list is loading. */
  readonly businesses: BusinessChoice[] | null;
  /** Something this person had not finished is kept on this phone. */
  readonly kept: boolean;
  readonly onPick: (business: BusinessChoice) => void;
  readonly onRetry: () => void;
  readonly problem: Problem | null;
}

const ROLE_WORDS: Record<BusinessChoice["role"], string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Staff",
};

/** The businesses this person may use Barrels Parking for. Each one is picked here. */
export function BusinessPicker({
  businesses,
  kept,
  onPick,
  onRetry,
  problem,
}: BusinessPickerProps) {
  if (problem?.kind === "no-signal") {
    return <NoConnection app="Parking" kept={kept} onRetry={onRetry} />;
  }
  if (problem) {
    return (
      <section className="flex flex-col gap-4">
        <p
          className="bg-pwa-surface text-pwa-bad rounded-lg p-3 text-base"
          role="alert"
        >
          {problemMessage(problem)}
        </p>
        <button
          className="bg-pwa-accent text-pwa-on-accent min-h-11 rounded-lg px-4 font-semibold"
          onClick={onRetry}
          type="button"
        >
          Try again
        </button>
      </section>
    );
  }
  if (businesses === null) {
    return (
      <p className="text-pwa-muted text-base" role="status">
        Loading your businesses…
      </p>
    );
  }
  if (businesses.length === 0) {
    return (
      <section className="flex flex-col gap-4">
        <p className="bg-pwa-surface rounded-lg p-3 text-base" role="status">
          Your account has no business set up for Barrels Parking yet. Ask to
          join, and the business owner decides.
        </p>
        <AskToJoin app="carpark" authUrl={env.AUTH_URL} />
      </section>
    );
  }
  return (
    <section aria-labelledby="picker-title" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold tracking-tight" id="picker-title">
          Choose a business
        </h2>
        <p className="text-pwa-muted text-sm">
          Each business has its own records.
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {businesses.map((business) => (
          <li key={business.id}>
            <button
              className="border-pwa-rule flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left"
              onClick={() => onPick(business)}
              type="button"
            >
              <span className="min-w-0 font-semibold break-words">
                {business.name}
              </span>
              <span className="text-pwa-muted shrink-0 text-sm">
                {ROLE_WORDS[business.role]}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
