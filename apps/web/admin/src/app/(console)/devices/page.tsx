import { isAuthApiError } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import type { Metadata } from "next";
import { Suspense } from "react";
import { DevicesSection } from "@/components/devices/devices-section";
import { PairingCodeForm } from "@/components/devices/pairing-code-form";
import { UnusedCodesSection } from "@/components/devices/unused-codes-section";
import { PageHeader } from "@/components/page-header";
import { StaffOnly } from "@/components/staff-only";
import { canOpen } from "@/lib/console-access";
import { parseOrganisationId } from "@/lib/organisation-form";
import {
  DEVICES_PAIR_KEY,
  DEVICES_REVOKE_KEY,
  LIST_HEADING_ID,
  pageNumber,
} from "@/lib/push-agents";
import { listDeviceOrganisations } from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Devices" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

const FORBIDDEN = 403;

/**
 * The picker needs `organisations.platform.read`, which the menu's device key does
 * not carry: that refusal is an expected answer, so it is not reported.
 */
async function readOrganisations(accessToken: string) {
  try {
    const list = await listDeviceOrganisations(accessToken);
    return { rows: list.data, total: list.count };
  } catch (error) {
    if (isAuthApiError(error) && error.status === FORBIDDEN) {
      return "forbidden" as const;
    }
    reportError(error, "admin-devices");
    return "failed" as const;
  }
}

/** Why there is no organisation picker; nothing when it could be read. */
function PickerProblem({
  picker,
}: {
  picker: Awaited<ReturnType<typeof readOrganisations>>;
}) {
  if (picker === "forbidden") {
    return (
      <p className="rounded-md border px-3 py-2 text-sm" role="status">
        Your account cannot list organisations, which this page needs. Ask an
        administrator for permission to see organisations.
      </p>
    );
  }
  if (picker === "failed") {
    return (
      <p className="rounded-md border px-3 py-2 text-sm" role="alert">
        Problem: the organisations could not be loaded. Reload the page to try
        again.
      </p>
    );
  }
  return null;
}

/** The list may be cut short, so an organisation missing from it can still exist. */
function notFoundText(hidden: number): string {
  return hidden > 0
    ? `That organisation is not in this list. It may be one of the ${hidden} that are not listed.`
    : "That organisation was not found. Choose another.";
}

export default async function DevicesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff") return <StaffOnly email={gate.email} />;

  const params = await searchParams;
  const chosen = parseOrganisationId(one(params.organisation) ?? "");
  const page = pageNumber(one(params.page));
  const picker = await readOrganisations(gate.accessToken);
  const organisations = typeof picker === "string" ? null : picker.rows;
  const hidden =
    typeof picker === "string" ? 0 : picker.total - picker.rows.length;
  const organisation = organisations?.find((row) => row.id === chosen);

  return (
    <>
      <PageHeader
        description="On-site devices that send data to us, such as clock-in terminals and station computers. Times are Grenada time."
        title="Devices"
      />
      <PickerProblem picker={picker} />

      {organisations === null ? null : (
        <form
          aria-label="Choose an organisation"
          className="flex flex-wrap items-end gap-3"
          method="get"
        >
          <label className="grid w-full gap-1 text-sm sm:w-80">
            Organisation
            <NativeSelect
              className="w-full"
              defaultValue={organisation?.id ?? ""}
              key={organisation?.id ?? "none"}
              name="organisation"
              required
            >
              <option value="">Choose…</option>
              {organisations.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          <Button
            className="pointer-coarse:min-h-11"
            type="submit"
            variant="outline"
          >
            Show devices
          </Button>
        </form>
      )}

      {hidden > 0 ? (
        <p className="text-muted-foreground text-sm">
          Only the first {organisations?.length} organisations can be chosen
          here. {hidden} more are not listed.
        </p>
      ) : null}

      {organisations && !organisation ? (
        <p className="text-muted-foreground text-sm" role="status">
          {chosen
            ? notFoundText(hidden)
            : "Choose an organisation to see its devices."}
        </p>
      ) : null}

      {organisation ? (
        <>
          {canOpen(gate, DEVICES_PAIR_KEY) ? (
            <section aria-labelledby="pair-heading" className="space-y-3">
              <h2 className="text-lg font-semibold" id="pair-heading">
                Pair a new device
              </h2>
              {organisation.status === "active" ? (
                <PairingCodeForm
                  key={organisation.id}
                  organisationId={organisation.id}
                  organisationName={organisation.name}
                />
              ) : (
                <p className="text-muted-foreground text-sm wrap-anywhere">
                  {organisation.name} is suspended, so no new pairing codes can
                  be made and its devices are refused.
                </p>
              )}
            </section>
          ) : null}
          <section aria-labelledby="codes-heading" className="space-y-3">
            <h2 className="text-lg font-semibold" id="codes-heading">
              Unused codes
            </h2>
            <Suspense
              fallback={
                <p className="text-muted-foreground text-sm" role="status">
                  Loading unused codes…
                </p>
              }
              key={`codes-${organisation.id}`}
            >
              <UnusedCodesSection
                accessToken={gate.accessToken}
                canCancel={canOpen(gate, DEVICES_REVOKE_KEY)}
                organisationId={organisation.id}
                organisationName={organisation.name}
              />
            </Suspense>
          </section>
          <section aria-labelledby="list-heading" className="space-y-3">
            <h2
              className="focus-visible:ring-ring rounded-sm text-lg font-semibold wrap-anywhere outline-none focus-visible:ring-2"
              id={LIST_HEADING_ID}
              tabIndex={-1}
            >
              Devices of {organisation.name}
            </h2>
            <Suspense
              fallback={
                <p className="text-muted-foreground text-sm" role="status">
                  Loading devices…
                </p>
              }
              key={`${organisation.id}-${page}`}
            >
              <DevicesSection
                accessToken={gate.accessToken}
                canRevoke={canOpen(gate, DEVICES_REVOKE_KEY)}
                organisationId={organisation.id}
                organisationName={organisation.name}
                page={page}
              />
            </Suspense>
          </section>
        </>
      ) : null}
    </>
  );
}
