import { Button } from "@barrelsgd/ui/components/ui/button";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import type { Metadata } from "next";
import { Suspense } from "react";
import { DevicesSection } from "@/components/devices/devices-section";
import { PairingCodeForm } from "@/components/devices/pairing-code-form";
import { PageHeader } from "@/components/page-header";
import { StaffOnly } from "@/components/staff-only";
import { StepUpPrompt } from "@/components/step-up-prompt";
import { canOpen } from "@/lib/console-access";
import { parseOrganisationId } from "@/lib/organisation-form";
import {
  DEVICES_PAIR_KEY,
  DEVICES_REVOKE_KEY,
  deviceNoticeFor,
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

function pageNumber(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "1", 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000
    ? parsed
    : 1;
}

async function readOrganisations(accessToken: string) {
  try {
    return (await listDeviceOrganisations(accessToken)).data;
  } catch (error) {
    reportError(error, "admin-devices");
    return null;
  }
}

export default async function DevicesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff") return <StaffOnly email={gate.email} />;

  const params = await searchParams;
  const noticeCode = one(params.notice);
  const notice = deviceNoticeFor(noticeCode);
  const chosen = parseOrganisationId(one(params.organisation) ?? "");
  const page = pageNumber(one(params.page));
  const organisations = await readOrganisations(gate.accessToken);
  const organisation = organisations?.find((row) => row.id === chosen);

  return (
    <>
      <PageHeader
        description="On-site devices that send data to us, such as clock-in terminals and station computers. Times are Grenada time."
        title="Devices"
      />
      <StepUpPrompt code={noticeCode} />
      {notice ? (
        <p className="text-sm" role="status">
          {notice}
        </p>
      ) : null}

      {organisations === null ? (
        <p className="rounded-md border px-3 py-2 text-sm" role="alert">
          Problem: the organisations could not be loaded. Reload the page to try
          again.
        </p>
      ) : (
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

      {organisations && !organisation ? (
        <p className="text-muted-foreground text-sm" role="status">
          {chosen
            ? "That organisation was not found. Choose another."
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
                />
              ) : (
                <p className="text-muted-foreground text-sm">
                  {organisation.name} is suspended, so no new pairing codes can
                  be made and its devices are refused.
                </p>
              )}
            </section>
          ) : null}
          <section aria-labelledby="list-heading" className="space-y-3">
            <h2 className="text-lg font-semibold" id="list-heading">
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
                page={page}
              />
            </Suspense>
          </section>
        </>
      ) : null}
    </>
  );
}
