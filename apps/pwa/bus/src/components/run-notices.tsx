import type { RunView } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import {
  BackButton,
  Body,
  Button,
  CallTransport,
  Foot,
  Icon,
  Panel,
  StepButton,
} from "@/components/ui";
import { plural, timeText } from "@/lib/clock";
import { endOf, stopsAhead } from "@/lib/run-state";

/** A run that ended before its last stop. `onReopen` is set while it can open again. */
export function EndedEarly({
  children,
  officePhone,
  onDone,
  onReopen,
  run,
}: {
  readonly children?: ReactNode;
  readonly officePhone: string | null;
  readonly onDone: () => void;
  readonly onReopen?: () => void;
  readonly run: RunView;
}) {
  const left = stopsAhead(run);
  const end = endOf(run);
  return (
    <>
      <Body>
        <BackButton onPress={onDone} />
        <Panel bad>
          <p className="text-pwa-bad flex items-center gap-1.5 font-semibold">
            <Icon name="warn" small />
            {plural(left.length, "stop is", "stops are")} not marked
          </p>
          <h1
            className="mt-2 text-[1.75rem] leading-tight font-bold tracking-tight outline-none"
            tabIndex={-1}
          >
            {end ? `Run ended at ${timeText(end)}` : "Run ended"}
          </h1>
          <p className="mt-2">
            {left.map((stop) => stop.stopName).join(", ")}: nobody is driving
            there now. Riders no longer see this bus.
          </p>
          {onReopen ? null : (
            <p className="mt-2">
              It is too late to open the run again here. If this is a mistake,
              call Transport.
            </p>
          )}
        </Panel>
        {children}
      </Body>
      <Foot last>
        {onReopen ? (
          <StepButton onPress={onReopen}>Open the run again</StepButton>
        ) : null}
        <CallTransport
          look={onReopen ? "secondary" : "primary"}
          phone={officePhone}
        />
        <Button onPress={onDone}>Show today's runs</Button>
      </Foot>
    </>
  );
}

/** A run Transport has cancelled, with the reason Transport gave. */
export function CancelledRun({
  children,
  officePhone,
  onBack,
  run,
}: {
  readonly children?: ReactNode;
  readonly officePhone: string | null;
  readonly onBack: () => void;
  readonly run: RunView;
}) {
  return (
    <>
      <Body>
        <BackButton onPress={onBack} />
        <Panel bad>
          <p className="text-pwa-bad flex items-center gap-1.5 font-semibold">
            <Icon name="cross" small />
            Cancelled by Transport
            {run.cancelledAt ? ` at ${timeText(run.cancelledAt)}` : ""}
          </p>
          <h1
            className="mt-2 text-[1.75rem] leading-tight font-bold tracking-tight outline-none"
            tabIndex={-1}
          >
            Do not drive the {timeText(run.departsAt)} run
          </h1>
          <p className="mt-2">
            Route {run.routeNumber}, {run.routeName}. {run.cancelReason}
          </p>
        </Panel>
        {children}
      </Body>
      <Foot last>
        <Button look="primary" onPress={onBack}>
          Show today's runs
        </Button>
        <CallTransport phone={officePhone} />
      </Foot>
    </>
  );
}
