"use client";

import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { useRegisterAccess } from "./eregister-access";
import { OldHourForm } from "./old-hour-form";
import { OldHoursApproval } from "./old-hours-approval";
import { OldSheetUpload } from "./old-sheet-upload";

const PARTS = [
  { key: "approve", label: "Approve" },
  { key: "type", label: "Type or correct an hour" },
  { key: "upload", label: "Upload a sheet" },
] as const;

type Part = (typeof PARTS)[number]["key"];

/**
 * Old hours of the paper register: entered by one person, approved by another. Another
 * account starts empty: what one person typed or chose is never sent as the next one's.
 */
export function OldObservations() {
  const { id } = useSessionUser();
  return <OldObservationsOf key={id} />;
}

function OldObservationsOf() {
  const canUse = useRegisterAccess();
  const [part, setPart] = useState<Part>("approve");
  // A form that was opened stays, so what is typed survives a look at another part.
  const [opened, setOpened] = useState<readonly Part[]>(["approve"]);
  const open = (next: Part) => {
    setPart(next);
    setOpened((all) => (all.includes(next) ? all : [...all, next]));
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-2">
        <PageHeader
          description="Hours of the paper register that are more than 7 days old. One person enters them and another approves them, and the same goes for a correction of an hour that is kept already. They are archive records, never emailed or sent to WIS2."
          title="Old observations"
        />
        <Link
          className="text-sm underline underline-offset-4"
          href="/wxproducts/hourly"
        >
          Back to the register
        </Link>
      </div>
      {canUse ? (
        <>
          <nav aria-label="Old observations" className="flex flex-wrap gap-2">
            {PARTS.map(({ key, label }) => (
              <Button
                aria-current={part === key ? "page" : undefined}
                key={key}
                onClick={() => open(key)}
                variant={part === key ? "default" : "outline"}
              >
                {label}
              </Button>
            ))}
          </nav>
          {/* Read again each time it is opened. */}
          {part === "approve" ? <OldHoursApproval /> : null}
          {opened.includes("type") ? (
            <div hidden={part !== "type"}>
              <OldHourForm />
            </div>
          ) : null}
          {opened.includes("upload") ? (
            <div hidden={part !== "upload"}>
              <OldSheetUpload />
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          This page needs access to the observation register.
        </p>
      )}
    </div>
  );
}
