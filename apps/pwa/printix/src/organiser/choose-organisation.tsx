import type { TicketingOrganiserOrganisation } from "@barrelsgd/api-client";
import { AskToJoin } from "@barrelsgd/pwa-kit/components/ask-to-join";
import { APP_NAME } from "@/app-name";
import { env } from "@/env";
import type { Problem } from "@/organiser/errors";
import { problemMessage } from "@/organiser/errors";
import { ALERT, BUTTON_PRIMARY, BUTTON_ROW, NOTE } from "@/organiser/styles";

/** The role a person holds in an organisation, in words. */
export function roleLabel(
  organisation: TicketingOrganiserOrganisation
): string {
  return organisation.can_manage_events ? "Organiser" : "Gate lead";
}

interface ChooseOrganisationProps {
  readonly onPick: (organisation: TicketingOrganiserOrganisation) => void;
  readonly onRetry: () => void;
  /** null while the list is loading. */
  readonly organisations: TicketingOrganiserOrganisation[] | null;
  readonly problem: Problem | null;
}

/**
 * Lists the organisations this person can run the scanner for. Only shown when the
 * person has several: one organisation is opened straight away by the app.
 */
export function ChooseOrganisation({
  organisations,
  problem,
  onPick,
  onRetry,
}: ChooseOrganisationProps) {
  if (problem) {
    return (
      <section className="flex flex-col gap-4">
        <p className={ALERT} role="alert">
          {problemMessage(problem)}
        </p>
        <button className={BUTTON_PRIMARY} onClick={onRetry} type="button">
          Try again
        </button>
      </section>
    );
  }
  if (organisations === null) {
    return (
      <p className="text-px-muted text-base" role="status">
        Loading your organisations…
      </p>
    );
  }
  if (organisations.length === 0) {
    return (
      <section className="flex flex-col gap-4">
        <p className={NOTE} role="status">
          Your account has no {APP_NAME} role yet. Ask to join, and your
          organisation decides.
        </p>
        <AskToJoin
          app="ticketing"
          authUrl={env.VITE_AUTH_URL}
          className={`${BUTTON_PRIMARY} flex items-center justify-center`}
        />
      </section>
    );
  }
  return (
    <section aria-labelledby="choose-title" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold" id="choose-title">
          Choose an organisation
        </h2>
        <p className="text-px-muted text-sm">
          Each organisation has its own events and gates.
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {organisations.map((organisation) => (
          <li key={organisation.id}>
            <button
              className={BUTTON_ROW}
              onClick={() => onPick(organisation)}
              type="button"
            >
              <span className="min-w-0 font-semibold break-words">
                {organisation.name}
              </span>
              <span className="text-px-muted shrink-0 text-sm">
                {roleLabel(organisation)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
