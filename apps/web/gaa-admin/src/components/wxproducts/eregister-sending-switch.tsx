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
import { useState } from "react";
import { SectionCard } from "./eregister-ui";

export type SendingResult = "saved" | "forbidden" | "error";
export type SendingState = "loading" | "on" | "off" | "unknown";

interface Props {
  onSet: (enabled: boolean) => Promise<SendingResult>;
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
        Station {station}: the sending switch is not known. Sending may be on or
        off. Reload the page to check.
      </>
    );
  }
  return (
    <>
      Station {station}: sending is <strong>{sending}</strong>.
    </>
  );
}

const FORBIDDEN = "You are not allowed to change the sending switch.";
const NOT_CONFIRMED = {
  off: "It is not confirmed that sending is off. Turn it off again: files and emails may still be waiting to go out.",
  on: "It is not confirmed that sending is on. Reload the page to check.",
};

/**
 * The per-station sending switch (#4261, #4288). Off means approving an
 * observation records it only: no WIS2 file and no email, for the parallel run
 * beside the old route. Shown only to holders of `eregister.stations.sending`.
 * A switch that is not known can still be turned off, never on.
 */
export function SendingSwitchCard({ onSet, sending, station }: Props) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const offersOn = sending === "off";
  // Fixed when the dialog opens, so that a later reading cannot turn "off" into "on".
  const [turningOn, setTurningOn] = useState(offersOn);

  function ask() {
    setTurningOn(offersOn);
    setAsking(true);
  }

  async function confirm() {
    setSaving(true);
    setFailure(null);
    let result: SendingResult;
    try {
      result = await onSet(turningOn);
    } catch {
      // A rejected call must not leave the switch stuck on saving.
      result = "error";
    }
    setSaving(false);
    setAsking(false);
    if (result === "forbidden") setFailure(FORBIDDEN);
    if (result === "error") setFailure(NOT_CONFIRMED[turningOn ? "on" : "off"]);
  }

  return (
    <SectionCard className="w-fit max-w-full" title="Sending">
      <div className="flex flex-col gap-3 p-4 text-sm">
        <p data-testid="sending-state">
          <StateText sending={sending} station={station} />
        </p>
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
      <AlertDialog onOpenChange={setAsking} open={asking}>
        <AlertDialogContent>
          <AlertDialogTitle>
            {turningOn ? "Turn on sending?" : "Turn off sending?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {turningOn
              ? `From now on, approving an observation for station ${station} queues its WIS2 file and email again. Hours observed or approved while sending was off are not sent afterwards, and neither are their corrections.`
              : `This starts a record only run for station ${station}. Approved observations are saved and checked as usual, but there is no WIS2 file and no email. Files and emails still waiting are cancelled, and a hand send is refused. Hours left unsent show as "sending off" in the deliveries, not as late or failed.`}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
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
