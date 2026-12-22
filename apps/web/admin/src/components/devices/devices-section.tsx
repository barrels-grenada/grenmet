import type { PushAgentDevicePublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Route } from "next";
import Link from "next/link";
import { ConsolePager } from "@/components/console-pager";
import { RevokeDevice } from "@/components/devices/revoke-device";
import type { DeviceState } from "@/lib/push-agents";
import {
  contactText,
  DEVICES_PAGE_SIZE,
  deviceRowId,
  deviceState,
  grenadaTime,
} from "@/lib/push-agents";
import { listDevices } from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";

const STATE_BADGE: Record<
  DeviceState,
  { label: string; variant: "light-success" | "light-warning" | "outline" }
> = {
  online: { label: "In contact", variant: "light-success" },
  lost: { label: "Lost contact", variant: "light-warning" },
  waiting: { label: "Waiting for first contact", variant: "outline" },
  expired: { label: "Expired", variant: "light-warning" },
  revoked: { label: "Revoked", variant: "outline" },
};

function DeviceRow({
  canRevoke,
  device,
  now,
  organisationName,
}: {
  canRevoke: boolean;
  device: PushAgentDevicePublic;
  now: Date;
  organisationName: string;
}) {
  const state = deviceState(device, now);
  const badge = STATE_BADGE[state];
  return (
    <li
      className="focus-visible:ring-ring flex flex-wrap items-start justify-between gap-3 p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
      id={deviceRowId(device.id)}
      tabIndex={-1}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 font-medium wrap-anywhere">{device.label}</h3>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </div>
        <p className="text-sm">{contactText(device, now)}</p>
        <p className="text-muted-foreground text-xs wrap-anywhere">
          Token <span className="font-mono">{device.token_prefix}</span>
          {device.agent_version ? `, version ${device.agent_version}` : ""}
          {device.revoked_at
            ? `. Revoked ${grenadaTime(device.revoked_at, now)}.`
            : `. ${state === "expired" ? "Expired" : "Expires"} ${grenadaTime(device.expires_at, now)}.`}
        </p>
      </div>
      {canRevoke ? (
        <RevokeDevice
          deviceId={device.id}
          label={device.label}
          organisationName={organisationName}
          revoked={state === "revoked"}
          tokenPrefix={device.token_prefix}
        />
      ) : null}
    </li>
  );
}

export function DeviceList({
  canRevoke,
  count,
  now,
  organisationId,
  organisationName,
  page,
  rows,
}: {
  canRevoke: boolean;
  count: number;
  now: Date;
  organisationId: string;
  organisationName: string;
  page: number;
  rows: PushAgentDevicePublic[];
}) {
  const lastPage = Math.max(1, Math.ceil(count / DEVICES_PAGE_SIZE));
  const linkTo = (target: number) =>
    `/devices?organisation=${encodeURIComponent(organisationId)}&page=${target}`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          {count} {count === 1 ? "device" : "devices"}, as of{" "}
          {grenadaTime(now.toISOString(), now)}.
        </p>
        <Button
          className="pointer-coarse:min-h-11"
          nativeButton={false}
          render={<Link href={linkTo(page) as Route} />}
          size="sm"
          variant="outline"
        >
          Refresh
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-sm">
          {count === 0 ? (
            "No devices are paired with this organisation yet. A device appears here after it uses its pairing code."
          ) : (
            <>
              There is nothing on this page.{" "}
              <Link className="underline" href={linkTo(1) as Route}>
                First page
              </Link>
            </>
          )}
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {rows.map((device) => (
            <DeviceRow
              canRevoke={canRevoke}
              device={device}
              key={device.id}
              now={now}
              organisationName={organisationName}
            />
          ))}
        </ul>
      )}
      {lastPage > 1 ? (
        <ConsolePager
          count={count}
          label="Device pages"
          lastPage={lastPage}
          nextHref={page < lastPage ? linkTo(page + 1) : undefined}
          page={page}
          previousHref={page > 1 ? linkTo(page - 1) : undefined}
        />
      ) : null}
    </div>
  );
}

/** Streams in behind Suspense. A failed read says so; it never shows as empty. */
export async function DevicesSection({
  accessToken,
  canRevoke,
  organisationId,
  organisationName,
  page,
}: {
  accessToken: string;
  canRevoke: boolean;
  organisationId: string;
  organisationName: string;
  page: number;
}) {
  let list: Awaited<ReturnType<typeof listDevices>>;
  try {
    list = await listDevices(accessToken, organisationId, page);
  } catch (error) {
    reportError(error, "admin-devices");
    return (
      <p className="rounded-md border px-3 py-2 text-sm" role="alert">
        Problem: the devices could not be loaded. Reload the page to try again.
      </p>
    );
  }
  return (
    <DeviceList
      canRevoke={canRevoke}
      count={list.count}
      now={new Date()}
      organisationId={organisationId}
      organisationName={organisationName}
      page={page}
      rows={list.data}
    />
  );
}
