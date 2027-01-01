"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useRef, useState } from "react";
import { SectionCard } from "./eregister-ui";

export type SendingResult = "saved" | "forbidden" | "changed" | "error";
export type SendingState = "loading" | "on" | "off" | "unknown";

/** The stored first hour as the register has it now; null when it was not read. */
export type FirstHourReading = { sendFrom: string | null } | null;

interface Props {
  /** Reads the setting again: the page may be older than a colleague's change. */
  onRead: (isCurrent: () => boolean) => Promise<FirstHourReading>;
  /** `readHour` is the stored first hour the dialog showed; null for none. */
  onSet: (
    enabled: boolean,
    sendFrom?: string,
    readHour?: string | null
  ) => Promise<SendingResult>;
  /** The first UTC hour eRegister may send; null or absent when none is set. */
  sendFrom?: string | null;
  sending: SendingState;
  station: string;
}

/** The switch as the API reports it. No value means not known, never "on". */
export function toSendingState(enabled: boolean | undefined): SendingState {
  if (enabled === undefined) return "unknown";
  return enabled ? "on" : "off";
}

function StateText({ sending, station }: Pick<Props, "sending" | "station">) {
  if (sending === "loading") {
    return <>Station {station}: reading the sending switch.</>;
  }
  if (sending === "unknown") {
    return (
      <>
        Station {station}: the sending switch could not be read. Sending may be
        on or off. Reload the page to check.
      </>
    );
  }
  return (
    <>
      Station {station}: sending is <strong>{sending}</strong>.
    </>
  );
}

/** "2027-01-18T12:00:00Z" as the value of a datetime field that means UTC. */
function toField(sendFrom: string | null | undefined): string {
  return sendFrom ? new Date(sendFrom).toISOString().slice(0, 16) : "";
}

const WHOLE_HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}:00$/u;

const HOUR_FORMAT = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function FirstHourText({
  sendFrom,
  sending,
}: Pick<Props, "sendFrom" | "sending">) {
  if (sendFrom) {
    return (
      <p data-testid="sending-first-hour">
        First hour it may send: {HOUR_FORMAT.format(new Date(sendFrom))} UTC.
        Earlier hours are recorded only.
      </p>
    );
  }
  if (sending !== "on" && sending !== "off") return null;
  return <p data-testid="sending-first-hour">No first hour is set.</p>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const FAILURES: Record<Exclude<SendingResult, "saved">, string> = {
  changed:
    "Nothing was changed. Check the current setting above and try again.",
  error:
    "The change could not be confirmed. Check the state above before you try again.",
  forbidden: "You are not allowed to change the sending switch.",
};

/**
 * The per-station sending switch (#4261, #4288). Off means approving an
 * observation records it only: no WIS2 file and no email, for the parallel run
 * beside the old route. Shown only to holders of `eregister.stations.sending`.
 * A switch that could not be read can still be turned off, never on.
 */
export function SendingSwitchCard({
  onRead,
  onSet,
  sendFrom,
  sending,
  station,
}: Props) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const offersOn = sending === "off";
  // Fixed when the dialog opens, so that a later reading cannot turn "off" into "on".
  const [turningOn, setTurningOn] = useState(offersOn);
  const [firstHour, setFirstHour] = useState("");
  // As the register gave it, and sent back so that a newer one is not replaced.
  const [stored, setStored] = useState<string | null>(null);
  const [reading, setReading] = useState<"busy" | "done" | "failed">("done");
  const [openedAt, setOpenedAt] = useState(0);
  // Only the answer for the dialog that is open now counts.
  const asked = useRef(0);
  const notReady =
    turningOn && (reading !== "done" || !WHOLE_HOUR.test(firstHour));
  const farHour =
    WHOLE_HOUR.test(firstHour) &&
    Math.abs(Date.parse(`${firstHour}:00Z`) - openedAt) > DAY_MS;

  async function readStored(question: number) {
    const isCurrent = () => question === asked.current;
    let read: FirstHourReading;
    try {
      read = await onRead(isCurrent);
    } catch {
      read = null;
    }
    if (!isCurrent()) return;
    setStored(read?.sendFrom ?? null);
    setFirstHour(toField(read?.sendFrom));
    setReading(read ? "done" : "failed");
  }

  function ask() {
    asked.current += 1;
    setTurningOn(offersOn);
    setOpenedAt(Date.now());
    setAsking(true);
    if (!offersOn) return;
    setReading("busy");
    setFirstHour(toField(sendFrom));
    void readStored(asked.current);
  }

  async function confirm() {
    setSaving(true);
    setFailure(null);
    let result: SendingResult;
    try {
      result = await (turningOn
        ? onSet(true, `${firstHour}:00Z`, stored)
        : onSet(false));
    } catch {
      // A rejected call must not leave the switch stuck on saving.
      result = "error";
    }
    setSaving(false);
    setAsking(false);
    if (result !== "saved") setFailure(FAILURES[result]);
  }

  return (
    <SectionCard className="w-fit max-w-full" title="Sending">
      <div className="flex flex-col gap-3 p-4 text-sm">
        <p data-testid="sending-state">
          <StateText sending={sending} station={station} />
        </p>
        <FirstHourText sendFrom={sendFrom} sending={sending} />
        <div>
          <Button
            disabled={saving || sending === "loading"}
            onClick={ask}
            type="button"
            variant="outline"
          >
            {offersOn ? "Turn sending on" : "Turn sending off"}
          </Button>
        </div>
        {failure ? (
          <p data-testid="sending-result" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) asked.current += 1;
          setAsking(open);
        }}
        open={asking}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            {turningOn ? "Turn on sending?" : "Turn off sending?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {turningOn
              ? `From now on, approving an observation for station ${station} queues its WIS2 file and email again. Observations approved while sending was off are not sent afterwards.`
              : `This starts a record only run for station ${station}. Approved observations are saved and checked as usual, but there is no WIS2 file and no email. Files and emails still waiting are cancelled, and a hand send is refused. Hours left unsent show as "sending off" in the deliveries, not as late or failed.`}
          </AlertDialogDescription>
          {turningOn ? (
            <div className="flex flex-col gap-2 text-sm">
              <Label htmlFor="sending-first-hour">
                First hour to send (UTC, on the hour)
              </Label>
              <Input
                disabled={reading !== "done"}
                id="sending-first-hour"
                onChange={(event) => setFirstHour(event.target.value)}
                step={3600}
                type="datetime-local"
                value={firstHour}
              />
              <p>
                Hours before it are recorded only, however and whenever they are
                entered.
              </p>
              {reading === "busy" ? <p>Reading the stored hour.</p> : null}
              {reading === "failed" ? (
                <p role="alert">
                  The stored hour could not be read. Cancel and try again.
                </p>
              ) : null}
              {reading === "done" && stored ? (
                <p>
                  If another system sent later hours while sending was off, set
                  a later hour.
                </p>
              ) : null}
              {reading === "done" && farHour ? (
                <p data-testid="sending-far-hour">
                  That hour is more than a day from now. Check the date.
                </p>
              ) : null}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving || notReady}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {turningOn ? "Turn on sending" : "Turn off sending"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}
