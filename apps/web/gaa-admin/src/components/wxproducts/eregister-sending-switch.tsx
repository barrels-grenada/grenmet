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

interface Props {
  onSet: (enabled: boolean) => Promise<SendingResult>;
  sendsOff: boolean;
  station: string;
}

const FAILURES: Record<Exclude<SendingResult, "saved">, string> = {
  error: "The sending switch could not be changed. Try again.",
  forbidden: "You are not allowed to change the sending switch.",
};

/**
 * The per-station sending switch (#4261, #4288). Off means approving an
 * observation records it only: no WIS2 file and no email, for the parallel run
 * beside the old route. Shown only to holders of `eregister.stations.sending`.
 */
export function SendingSwitchCard({ onSet, sendsOff, station }: Props) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const turningOn = sendsOff;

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
    if (result !== "saved") setFailure(FAILURES[result]);
  }

  return (
    <SectionCard className="w-fit max-w-full" title="Sending">
      <div className="flex flex-col gap-3 p-4 text-sm">
        <p data-testid="sending-state">
          Station {station}: sending is{" "}
          <strong>{sendsOff ? "off" : "on"}</strong>.
        </p>
        <div>
          <Button
            disabled={saving}
            onClick={() => setAsking(true)}
            type="button"
            variant="outline"
          >
            {turningOn ? "Turn sending on" : "Turn sending off"}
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
              ? `From now on, approving an observation for station ${station} queues its WIS2 file and email again. Observations approved while sending was off are not sent afterwards.`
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
