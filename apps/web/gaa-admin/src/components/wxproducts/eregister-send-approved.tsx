"use client";

import type { RegisterObservationRead } from "@barrelsgd/api-client";
import { eregisterListRegisterObservations } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Mail, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEregisterCan } from "./eregister-access";
import type { StationSettings } from "./eregister-derived";
import { REGISTER_SECTIONS } from "./eregister-layout";
import { failedReason, useObservationSends } from "./eregister-send";
import { SendStatus } from "./eregister-send-status";
import type { SendingState } from "./eregister-sending-switch";
import { inBothTimes } from "./eregister-time";
import { RegisterTable, SectionCard } from "./eregister-ui";

const HOURS = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, "0")
);

const HOUR_MS = 3_600_000;

type Lookup = "idle" | "loading" | "none" | "error";

function textValues(
  observation: RegisterObservationRead
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(observation.body ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

/** The approved observation as it is stored, and the two hand sends for it. */
function ApprovedHour({
  observation,
  off,
  settings,
  station,
}: {
  observation: RegisterObservationRead;
  /** The station's sending switch is off: the hour is only shown. */
  off: boolean;
  settings: StationSettings | null;
  station: string;
}) {
  const can = useEregisterCan();
  const observedAt = observation.observed_at.slice(0, 16);
  // Always the stored observation shown here: nothing is keyed on this card.
  const send = useObservationSends(() => observation.id, observedAt);
  const { track } = send;
  useEffect(() => {
    track(observation.id).catch(() => undefined);
  }, [observation.id, track]);
  const values = textValues(observation);
  const failure = failedReason(send.history);
  const blocked = off || send.pending !== null;
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium" data-testid="approved-hour">
        Station {station}: {inBothTimes(observedAt)}
      </p>
      {observation.coded ? (
        <code className="bg-muted block overflow-x-auto rounded px-2 py-1 font-mono text-xs whitespace-nowrap tabular-nums">
          {observation.coded}
        </code>
      ) : null}
      {REGISTER_SECTIONS.map((section) => (
        <RegisterTable
          context={{ station: settings }}
          key={section.title}
          section={section}
          values={values}
        />
      ))}
      <div className="flex flex-wrap gap-2">
        {can("eregister.observations.publish") ? (
          <Button
            disabled={blocked}
            onClick={() => send.request("wis2")}
            type="button"
            variant="outline"
          >
            <Send />
            Send this hour to WIS2
          </Button>
        ) : null}
        {can("eregister.observations.email") ? (
          <Button
            disabled={blocked}
            onClick={() => send.request("email")}
            type="button"
            variant="outline"
          >
            <Mail />
            Email this hour
          </Button>
        ) : null}
      </div>
      <SendStatus
        observedAt={observedAt}
        send={off ? { ...send, confirming: null } : send}
        station={station}
      />
      {failure ? (
        <p className="text-destructive text-xs">
          The last send did not go out: {failure}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Send one approved hour by hand, for a holder of a send permission who did not key it.
 * The hour is looked up in the register and shown read-only, so exactly the approved
 * version goes and never what is on a form.
 */
export function SendApprovedHour({
  sending,
  settings,
  station,
}: {
  sending: SendingState;
  settings: StationSettings | null;
  station: string;
}) {
  const can = useEregisterCan();
  const [day, setDay] = useState("");
  const [hour, setHour] = useState("00");
  const [found, setFound] = useState<RegisterObservationRead[]>([]);
  const [lookup, setLookup] = useState<Lookup>("idle");
  // Only the answer for the hour now chosen may be shown.
  const asked = useRef(0);

  if (
    !(
      can("eregister.observations.publish") ||
      can("eregister.observations.email")
    )
  ) {
    return null;
  }

  const off = sending === "off";
  const choose = (change: () => void) => {
    asked.current += 1;
    setFound([]);
    setLookup("idle");
    change();
  };

  const show = async () => {
    asked.current += 1;
    const request = asked.current;
    const from = new Date(`${day}T${hour}:00:00Z`);
    setFound([]);
    setLookup("loading");
    try {
      const result = await eregisterListRegisterObservations({
        query: {
          kind: "SYNOP",
          observed_from: from.toISOString(),
          observed_to: new Date(from.getTime() + HOUR_MS).toISOString(),
          state: "accepted",
          station_id: station,
        },
        throwOnError: false,
      });
      if (request !== asked.current) return;
      if (result.error || !result.data) {
        setLookup("error");
        return;
      }
      setFound(result.data.observations);
      setLookup(result.data.observations.length > 0 ? "idle" : "none");
    } catch {
      if (request === asked.current) setLookup("error");
    }
  };

  return (
    <SectionCard title="Send an approved hour by hand">
      <div className="space-y-4 p-4">
        <p className="text-muted-foreground text-sm">
          Choose an hour to see its approved observation. It is sent exactly as
          approved; nothing can be changed here.
        </p>
        {off ? (
          <p className="text-sm font-medium" role="status">
            Sending is off for station {station}, so nothing can be sent. You
            can still look at an hour.
          </p>
        ) : null}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            show().catch(() => undefined);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="eregister-send-day">Date (UTC)</Label>
            <Input
              id="eregister-send-day"
              onChange={(event) => {
                const { value } = event.target;
                choose(() => setDay(value));
              }}
              required
              type="date"
              value={day}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="eregister-send-hour">Hour (UTC)</Label>
            <NativeSelect
              id="eregister-send-hour"
              onChange={(event) => {
                const { value } = event.target;
                choose(() => setHour(value));
              }}
              value={hour}
            >
              {HOURS.map((item) => (
                <NativeSelectOption key={item} value={item}>
                  {item}:00
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <Button
            disabled={day === "" || lookup === "loading"}
            type="submit"
            variant="outline"
          >
            {lookup === "loading" ? "Looking…" : "Show this hour"}
          </Button>
        </form>
        {lookup === "none" ? (
          <p className="text-sm" role="status">
            There is no approved observation for this hour.
          </p>
        ) : null}
        {lookup === "error" ? (
          <p className="text-destructive text-sm" role="alert">
            The register could not be read. Try again.
          </p>
        ) : null}
        {found.map((observation) => (
          <ApprovedHour
            key={observation.id}
            observation={observation}
            off={off}
            settings={settings}
            station={station}
          />
        ))}
      </div>
    </SectionCard>
  );
}
