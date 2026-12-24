"use client";

import type { WorkOrderCheckPublic } from "@barrelsgd/api-client";
import { CircleCheck, CircleDashed } from "lucide-react";
import { useState } from "react";
import { BUTTON, LINK } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import { useSameSend } from "@/lib/same-send";

function Check({
  action,
  check,
  done,
  may,
  once,
  onSaved,
  opening,
}: Readonly<{
  action: string;
  check: WorkOrderCheckPublic;
  done: boolean;
  may: boolean;
  once: string;
  onSaved: (done: boolean) => void;
  opening: number;
}>) {
  const send = useSameSend();
  const Icon = done ? CircleCheck : CircleDashed;
  const stay = {
    prepare(data: FormData) {
      data.set("request", send.for(JSON.stringify([...data])).id);
    },
    saved(data: FormData) {
      send.wentIn();
      onSaved(data.get("done") === "yes");
      return "Saved.";
    },
  };
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
      <span className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden="true" className="mt-1 size-4 shrink-0" />
        <span className="break-words">
          {check.label}
          {check.required === false ? " (optional)" : ""}
          <span className="text-muted-foreground block">
            {done ? "Done" : "Not done"}
          </span>
        </span>
      </span>
      {may ? (
        <KeptForm action={`${action}/check`} once={once} stay={stay}>
          <input name="check" type="hidden" value={check.id} />
          <input name="opening" type="hidden" value={opening} />
          <button
            className={LINK}
            name="done"
            type="submit"
            value={done ? "no" : "yes"}
          >
            {done ? "Take back" : "Done"}{" "}
            <span className="sr-only">{check.label}</span>
          </button>
        </KeptForm>
      ) : null}
    </li>
  );
}

/** The checklist of the work, and the end of it once the checklist allows. */
export function WorkSheet({
  action,
  checks,
  finishing,
  may,
  once,
  opening,
  version,
}: Readonly<{
  /** `/api/org/<org>/work/<id>`. */
  action: string;
  checks: WorkOrderCheckPublic[];
  /** Whether the work is under way, so that it can be finished. */
  finishing: boolean;
  may: { complete: boolean; tick: boolean };
  /** One id for the end and one per check, for a browser without scripts. */
  once: Record<string, string>;
  /** Goes with a tick: opening the order again raises it, a note does not. */
  opening: number;
  version: number;
}>) {
  const [done, setDone] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(checks.map((c) => [c.id, c.done_at !== null]))
  );
  const left = checks.filter((c) => c.required !== false && !done[c.id]);
  return (
    <>
      {checks.length > 0 ? (
        <section aria-labelledby="checklist">
          <h2 className="text-lg font-semibold" id="checklist">
            Checklist
          </h2>
          <ul className="divide-y">
            {checks.map((check) => (
              <Check
                action={action}
                check={check}
                done={done[check.id] ?? false}
                key={check.id}
                may={may.tick}
                once={once[check.id] ?? ""}
                onSaved={(now) =>
                  setDone((all) => ({ ...all, [check.id]: now }))
                }
                opening={opening}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {finishing && may.complete && left.length > 0 ? (
        <p>
          Before you can finish: {left.map((check) => check.label).join(", ")}.
        </p>
      ) : null}
      {finishing && may.complete && left.length === 0 ? (
        <KeptForm action={`${action}/complete`} last once={once.complete ?? ""}>
          <input name="version" type="hidden" value={version} />
          <button className={BUTTON} type="submit">
            The work is finished
          </button>
        </KeptForm>
      ) : null}
    </>
  );
}
