import type { ShiftSwapRequestPublic } from "@barrelsgd/api-client";
import { signingChoices } from "@/components/form-gate";
import { ShiftExchangeForm } from "@/components/shift-exchange-form";

/** The shift exchange form with the person's colleagues, or why it cannot be shown. */
export async function exchangeBody({
  accessToken,
  account,
  department,
  exchange,
  orgSlug,
}: {
  accessToken: string;
  account: string;
  department: { id: string; name: string };
  exchange?: ShiftSwapRequestPublic;
  orgSlug: string;
}) {
  const { coApprovers, signature } = await signingChoices(
    accessToken,
    department.id,
    account
  );
  if (coApprovers.state === "unavailable") {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your colleagues just now. Refresh the page to try
        again.
      </p>
    );
  }
  if (coApprovers.state !== "ready") {
    return (
      <p className="text-muted-foreground">
        You cannot see your department&apos;s colleagues, so you cannot file a
        shift exchange here.
      </p>
    );
  }
  return coApprovers.choices.length === 0 ? (
    <p className="text-muted-foreground">
      There is no one else in {department.name} to swap with.
    </p>
  ) : (
    <ShiftExchangeForm
      coApprovers={coApprovers}
      colleagues={coApprovers.choices}
      departmentName={department.name}
      exchange={exchange}
      orgSlug={orgSlug}
      signature={signature}
    />
  );
}
