import type { ParkingPermitPublic } from "@barrelsgd/api-client";
import type { Route } from "next";
import type { ReactNode } from "react";
import { ExpiryBadge } from "@/components/expiry-badge";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import { parkingActionLabel } from "@/lib/parking-shared";

const STATUS: Record<string, string> = {
  APPROVED: "Approved",
  DRAFT: "Draft, not sent",
  REJECTED: "Not approved",
  RETURNED: "Returned to the applicant",
  SUBMITTED: "Waiting for approval",
};

/** One parking application in a list, with what can be done about it below. */
export function ParkingItem({
  children,
  orgSlug,
  permit,
  person,
  today,
}: {
  children?: ReactNode;
  orgSlug: string;
  permit: ParkingPermitPublic;
  /** Whose application it is, in a department's list. */
  person?: string;
  today: string;
}) {
  return (
    <li className="space-y-1 px-4 py-3 text-sm">
      <p className="font-medium wrap-anywhere">
        {permit.vehicle_registration_no}
        {person ? ` · ${person}` : ""}
      </p>
      <p>{parkingActionLabel(permit.action_requested)}</p>
      <p>Application: {STATUS[permit.status] ?? codeLabel(permit.status)}</p>
      {permit.status === "RETURNED" && permit.returned_reason ? (
        <p className="wrap-anywhere">
          Reason returned: {permit.returned_reason}
        </p>
      ) : null}
      <ExpiryLine
        date={permit.vehicle_insurance_expiry_date}
        label="Vehicle insurance"
        today={today}
      />
      {permit.issued_at ? (
        <>
          <ExpiryLine
            date={permit.valid_to}
            label={`Decal ${permit.decal_number ?? ""}`.trim()}
            today={today}
          />
          {permit.received_by ? (
            <p className="wrap-anywhere">Received by {permit.received_by}</p>
          ) : null}
        </>
      ) : (
        <p>Decal not issued</p>
      )}
      {permit.signed_document_id ? (
        <a
          aria-label={`Signed application for ${permit.vehicle_registration_no} (PDF)`}
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          href={
            `/${orgSlug}/me/signed-documents/${permit.signed_document_id}/pdf` as Route
          }
        >
          Signed application (PDF)
        </a>
      ) : null}
      {children}
    </li>
  );
}

function ExpiryLine({
  date,
  label,
  today,
}: {
  date: string | null | undefined;
  label: string;
  today: string;
}) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <span>
        {label}: {date ? formatRecordDate(date) : "Not recorded"}
      </span>
      <ExpiryBadge date={date} today={today} />
    </p>
  );
}
