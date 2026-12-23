import type { RunView } from "@barrelsgd/api-client";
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
import { stopsAhead } from "@/lib/run-state";

/**
 * A run that ended before its last stop. `onReopen` stays unset until the API
 * can open an ended run again (#2894 leaves it out): the way back is a call.
 */
export function EndedEarly({
  officePhone,
  onDone,
  onReopen,
  run,
}: {
  readonly officePhone: string | null;
  readonly onDone: () => void;
  readonly onReopen?: () => void;
  readonly run: RunView;
}) {
  const left = stopsAhead(run);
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
            {run.endedAt
              ? `Run ended at ${timeText(run.endedAt)}`
              : "Run ended"}
          </h1>
          <p className="mt-2">
            {left.map((stop) => stop.stopName).join(", ")}: nobody is driving
            there now. Riders no longer see this bus.
          </p>
          {onReopen ? null : (
            <p className="mt-2">
              If this is a mistake, call Transport. The run cannot be opened
              again here.
            </p>
          )}
        </Panel>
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

/**
 * A run Transport has cancelled. Nothing shows it yet: the API has no such
 * state (#2894). Pass the time and the reason when it does.
 */
export function CancelledRun({
  cancelledAt,
  message,
  officePhone,
  onBack,
  onNext,
  run,
}: {
  readonly cancelledAt: string;
  readonly message: string | null;
  readonly officePhone: string | null;
  readonly onBack: () => void;
  readonly onNext?: () => void;
  readonly run: RunView;
}) {
  return (
    <>
      <Body>
        <BackButton onPress={onBack} />
        <Panel bad>
          <p className="text-pwa-bad flex items-center gap-1.5 font-semibold">
            <Icon name="cross" small />
            Cancelled at {timeText(cancelledAt)}
          </p>
          <h1
            className="mt-2 text-[1.75rem] leading-tight font-bold tracking-tight outline-none"
            tabIndex={-1}
          >
            Do not drive the {timeText(run.departsAt)} run
          </h1>
          <p className="mt-2">
            Route {run.routeNumber}, {run.routeName}. {message}
          </p>
        </Panel>
      </Body>
      <Foot last>
        {onNext ? (
          <Button look="primary" onPress={onNext}>
            Show my next run
          </Button>
        ) : null}
        <CallTransport phone={officePhone} />
      </Foot>
    </>
  );
}
