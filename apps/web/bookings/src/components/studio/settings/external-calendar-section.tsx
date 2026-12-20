"use client";

// One provider's external calendar (#1977), on Settings > People under the
// provider's offers. Owners and admins connect, switch on or off, refresh and
// remove; members see the status and the last read. The address is typed once
// and never shown: the API answers with its host only, and the connect form is
// cleared by React after every submit. Removal asks in place first.
//
// Connect and remove change what is on screen (the card appears or goes), so the
// section owns their action state and shows their result itself: that part of the
// section stays mounted when the card does not.

import type { ExternalCalendarFeedPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Switch } from "@barrelsgd/ui/components/ui/switch";
import { useActionState, useId, useRef, useState } from "react";
import {
  connectExternalCalendarAction,
  refreshExternalCalendarAction,
  removeExternalCalendarAction,
  setExternalCalendarEnabledAction,
} from "@/app/studio/[orgSlug]/settings/external-calendar-actions";
import type { ExternalCalendarState } from "@/lib/external-calendar";
import {
  EXTERNAL_CALENDAR_IDLE,
  FEED_STATUS_COPY,
  feedErrorMessage,
  feedStatus,
  hostOf,
  invalidEventsMessage,
  lastReadLabel,
  needsHttpsHint,
  RECURRING_SKIPPED_MESSAGE,
} from "@/lib/external-calendar";
import { INPUT, SettingsResult } from "./settings-ui";

const TARGET = "min-h-11";

export interface ExternalCalendarSectionProps {
  /** Owners and admins connect, change and remove; members only read. */
  editable: boolean;
  /** This provider's feed, or null when none is connected. */
  feed: ExternalCalendarFeedPublic | null;
  orgSlug: string;
  providerId: string;
  /** The list could not be read: say so inline and offer no connect form. */
  unavailable?: boolean;
  zone: string;
}

export function ExternalCalendarSection({
  editable,
  feed,
  orgSlug,
  providerId,
  unavailable = false,
  zone,
}: ExternalCalendarSectionProps) {
  const headingId = useId();
  const [connected, connectAction, connecting] = useActionState<
    ExternalCalendarState,
    FormData
  >(
    connectExternalCalendarAction.bind(null, orgSlug, providerId),
    EXTERNAL_CALENDAR_IDLE
  );
  const [removed, removeAction, removing] = useActionState<
    ExternalCalendarState,
    FormData
  >(
    removeExternalCalendarAction.bind(null, orgSlug, feed?.id ?? ""),
    EXTERNAL_CALENDAR_IDLE
  );
  // Only the action that ran last is shown: a later connect result must not be
  // hidden behind an earlier remove message (or the reverse).
  const [lastAction, setLastAction] = useState<"connect" | "remove">("connect");
  const result = lastAction === "remove" ? removed : connected;

  function runConnect(formData: FormData) {
    setLastAction("connect");
    connectAction(formData);
  }

  function runRemove(formData: FormData) {
    setLastAction("remove");
    removeAction(formData);
  }

  return (
    <section
      aria-labelledby={headingId}
      className="border-border space-y-4 border-t pt-4"
    >
      <h3 className="font-medium" id={headingId}>
        External calendar
      </h3>
      <p className="text-muted-foreground text-sm">
        Connect this person&apos;s calendar from another booking tool (Acuity,
        Google Calendar or Apple Calendar). Its busy times then block those
        times here, so nothing is booked twice.
      </p>

      {unavailable ? (
        <p className="text-destructive font-medium" role="alert">
          Connected calendars could not be loaded. Reload the page to try again.
        </p>
      ) : null}

      {!unavailable && feed === null ? (
        <Empty className="border-border border">
          <EmptyHeader>
            <EmptyTitle>No calendar connected</EmptyTitle>
            <EmptyDescription>
              {editable
                ? "Paste the calendar link below. Until one is connected, this person's times are blocked only by bookings and time off."
                : "An owner or admin can connect a calendar here."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}

      {!unavailable && feed !== null ? (
        <FeedDetails
          editable={editable}
          feed={feed}
          orgSlug={orgSlug}
          removeAction={runRemove}
          removeResult={removed}
          removing={removing}
          zone={zone}
        />
      ) : null}

      {editable && !unavailable && feed === null ? (
        <ConnectForm action={runConnect} pending={connecting} />
      ) : null}

      {/* A refused remove is shown inside its confirm step (RemoveFeed), so the
          section shows only what is not already on screen there. */}
      {editable && (feed === null || lastAction === "connect") ? (
        <SettingsResult pending={connecting || removing} state={result} />
      ) : null}

      <CalendarHelp />
    </section>
  );
}

function ConnectForm({
  action,
  pending,
}: {
  action: (formData: FormData) => void;
  pending: boolean;
}) {
  const [httpsHint, setHttpsHint] = useState(false);
  const urlId = useId();
  const hintId = useId();

  return (
    <div className="border-border space-y-3 border-t pt-4">
      <h4 className="font-medium">Connect a calendar</h4>
      <form action={action} className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor={urlId}>Calendar link (ICS)</Label>
          <Input
            aria-describedby={httpsHint ? hintId : undefined}
            autoComplete="off"
            className={INPUT}
            id={urlId}
            name="url"
            onChange={(event) =>
              setHttpsHint(needsHttpsHint(event.currentTarget.value))
            }
            placeholder="https://"
            required
            type="url"
          />
          {httpsHint ? (
            <p className="text-muted-foreground text-sm" id={hintId}>
              Calendar links start with https://. A webcal:// link works if you
              change webcal:// to https://.
            </p>
          ) : null}
        </div>
        <Button className={TARGET} disabled={pending} type="submit">
          {pending ? "Connecting…" : "Connect calendar"}
        </Button>
      </form>
    </div>
  );
}

function FeedDetails({
  editable,
  feed,
  orgSlug,
  removeAction,
  removeResult,
  removing,
  zone,
}: {
  editable: boolean;
  feed: ExternalCalendarFeedPublic;
  orgSlug: string;
  removeAction: (formData: FormData) => void;
  removeResult: ExternalCalendarState;
  removing: boolean;
  zone: string;
}) {
  const status = feedStatus(feed);
  const copy = FEED_STATUS_COPY[status];
  const errorText = feedErrorMessage(feed.last_error);
  const read = lastReadLabel(feed, zone);
  const host = hostOf(feed.url_masked);

  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          Calendar from{" "}
          <span className="font-mono">{host || "an address"}</span>
        </p>
        <Badge variant={status === "error" ? "destructive" : "secondary"}>
          {copy.label}
        </Badge>
      </div>
      <p className="text-sm">{copy.detail}</p>
      {errorText ? (
        <p className="text-destructive text-sm" role="alert">
          {errorText}
        </p>
      ) : null}
      <p className="text-muted-foreground text-sm">
        {read
          ? `Last read ${read} (business clock, ${zone}).`
          : "Not read yet."}
      </p>
      {feed.recurring_skipped > 0 ? (
        <p className="text-sm" role="status">
          {RECURRING_SKIPPED_MESSAGE}
        </p>
      ) : null}
      {feed.invalid_events > 0 ? (
        <p className="text-sm" role="status">
          {invalidEventsMessage(feed.invalid_events, editable)}
        </p>
      ) : null}

      {editable ? (
        <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:flex-wrap sm:items-center">
          <ToggleFeed feed={feed} orgSlug={orgSlug} />
          <RefreshFeed feedId={feed.id} orgSlug={orgSlug} />
          <RemoveFeed
            action={removeAction}
            pending={removing}
            result={removeResult}
          />
        </div>
      ) : null}
    </div>
  );
}

function ToggleFeed({
  feed,
  orgSlug,
}: {
  feed: ExternalCalendarFeedPublic;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState<
    ExternalCalendarState,
    FormData
  >(
    setExternalCalendarEnabledAction.bind(
      null,
      orgSlug,
      feed.id,
      !feed.enabled
    ),
    EXTERNAL_CALENDAR_IDLE
  );
  const formRef = useRef<HTMLFormElement>(null);
  const labelId = useId();

  // One change at a time: a second switch before the first finishes is ignored,
  // so the same value is never sent twice. The guard is the action's own
  // `pending` flag, so it cannot stay stuck when a submit never starts.
  function toggle() {
    if (pending) {
      return;
    }
    formRef.current?.requestSubmit();
  }

  return (
    <div className="space-y-2">
      <form action={action} ref={formRef}>
        <div className="flex items-center gap-3">
          <Switch
            aria-labelledby={labelId}
            checked={feed.enabled}
            disabled={pending}
            onCheckedChange={toggle}
          />
          <span id={labelId}>
            {feed.enabled ? "Calendar on" : "Calendar off"}
          </span>
        </div>
      </form>
      <SettingsResult pending={pending} state={state} />
    </div>
  );
}

function RefreshFeed({ feedId, orgSlug }: { feedId: string; orgSlug: string }) {
  const [state, action, pending] = useActionState<
    ExternalCalendarState,
    FormData
  >(
    refreshExternalCalendarAction.bind(null, orgSlug, feedId),
    EXTERNAL_CALENDAR_IDLE
  );
  return (
    <div className="space-y-2">
      <form action={action}>
        <Button
          className={TARGET}
          disabled={pending}
          type="submit"
          variant="outline"
        >
          {pending ? "Reading…" : "Refresh now"}
        </Button>
      </form>
      <SettingsResult pending={pending} state={state} />
    </div>
  );
}

/**
 * Remove asks in place. Its result is shown by the section (which stays mounted
 * when the card goes), so a refused remove is never lost.
 */
function RemoveFeed({
  action,
  pending,
  result,
}: {
  action: (formData: FormData) => void;
  pending: boolean;
  result: ExternalCalendarState;
}) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <Button
        className={TARGET}
        onClick={() => setConfirming(true)}
        type="button"
        variant="ghost"
      >
        Remove calendar
      </Button>
    );
  }

  return (
    <div className="border-border w-full space-y-2 rounded-lg border p-3">
      <p className="text-sm font-medium">Remove this calendar?</p>
      <p className="text-muted-foreground text-sm">
        Its busy times stop blocking bookings. You can connect it again later.
      </p>
      <SettingsResult pending={pending} state={result} />
      <form action={action} className="flex flex-wrap gap-2">
        <Button
          className={TARGET}
          disabled={pending}
          type="submit"
          variant="destructive"
        >
          {pending ? "Removing…" : "Remove calendar"}
        </Button>
        {/* Closing mid-removal would hide a refusal that arrives after it. */}
        <Button
          className={TARGET}
          disabled={pending}
          onClick={() => setConfirming(false)}
          type="button"
          variant="outline"
        >
          Keep it
        </Button>
      </form>
    </div>
  );
}

/** Where to find the link in each tool. Plain text, no images. */
function CalendarHelp() {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        Where to find the calendar link
      </summary>
      <ul className="text-muted-foreground mt-2 list-disc space-y-2 pl-5">
        <li>
          Acuity Scheduling: open its calendar sync settings (under
          Integrations) and copy the iCal or ICS link for the calendar.
        </li>
        <li>
          Google Calendar: open the calendar&apos;s settings, then Integrate
          calendar, and copy the link under Secret address in iCal format.
        </li>
        <li>
          Apple Calendar on a Mac: right-click the calendar, choose Share
          Calendar, and copy its link. Change webcal:// to https:// before you
          paste it.
        </li>
      </ul>
    </details>
  );
}
