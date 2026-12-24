"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Link2, Share2, UserPlus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SIGN_IN_REQUIRED } from "@/data/action-result";
import {
  COULDNT_LIST_INVITES,
  COULDNT_REVOKE_INVITE,
  MAYBE_MADE_INVITE,
} from "@/data/scan-messages";
import type { CreatedInvite, InviteRow } from "@/data/volunteer-actions";
import {
  createVolunteerInvite,
  listVolunteerInvites,
  revokeVolunteerInvite,
} from "@/data/volunteer-actions";
import { formatEventDate } from "@/lib/datetime";
import { goToSignIn } from "@/lib/navigation";
import { reportError } from "@/lib/report-error";

/** A call that got no answer at all: reported, then worded by the caller. */
function noAnswer(thrown: unknown): null {
  reportError(thrown, "events-volunteer-invite");
  return null;
}

/** A link still worth showing: not revoked, not past its end, not an unopened one past its open-by time. */
function isActive(row: InviteRow, now: number): boolean {
  if (row.revoked || Date.parse(row.accessUntil) <= now) {
    return false;
  }
  return row.bound || Date.parse(row.openBy) > now;
}

/**
 * Volunteer links on an event's door page (#4003): make a link for one
 * volunteer's one phone, share it, take it back in one tap. The list comes
 * from the API, so it survives a reload; the link itself is shown once, right after it is made, and is dropped
 * from memory when the next one is made or the person dismisses it.
 */
export function VolunteerInvites({
  listingId,
  returnTo,
}: {
  listingId: string;
  returnTo: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [fresh, setFresh] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [rows, setRows] = useState<readonly InviteRow[]>([]);
  const [canInvite, setCanInvite] = useState(true);
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await listVolunteerInvites(listingId).catch(noAnswer);
    if (result === null) {
      // A failure that led to this read keeps its own words.
      setError((current) => current ?? COULDNT_LIST_INVITES);
      return;
    }
    if (result.ok) {
      setRows(result.invites);
      setCanInvite(result.canInvite);
      return;
    }
    if (result.error === SIGN_IN_REQUIRED) {
      goToSignIn(returnTo);
      return;
    }
    setError(result.error);
    setForbidden(result.forbidden === true);
  }, [listingId, returnTo]);

  useEffect(() => {
    // load() shows its own failures and never rejects.
    void load();
  }, [load]);

  if (forbidden) {
    return null;
  }

  function handleRefusal(result: { error: string; forbidden?: true }): boolean {
    if (result.error === SIGN_IN_REQUIRED) {
      goToSignIn(returnTo);
      return true;
    }
    setError(result.error);
    setForbidden(result.forbidden === true);
    return false;
  }

  async function create() {
    if (pending) {
      return;
    }
    setPending(true);
    setError(null);
    const result = await createVolunteerInvite(listingId).catch(noAnswer);
    if (result === null) {
      setPending(false);
      setError(MAYBE_MADE_INVITE);
      await load();
      return;
    }
    if (!result.ok) {
      setPending(false);
      const left = handleRefusal(result);
      if (!(left || result.forbidden)) {
        // A refusal (the event ended while the page stayed open) changes what the
        // list says, so reload it and let the create button follow canInvite.
        await load();
      }
      return;
    }
    const { invite } = result;
    setFresh(invite);
    setCopied(false);
    setPending(false);
    await load();
  }

  async function revoke(inviteId: string) {
    if (revoking !== null) {
      return;
    }
    setRevoking(inviteId);
    setError(null);
    const result = await revokeVolunteerInvite(listingId, inviteId).catch(
      noAnswer
    );
    setRevoking(null);
    if (result === null) {
      setError(COULDNT_REVOKE_INVITE);
      return;
    }
    if (!result.ok) {
      handleRefusal(result);
      return;
    }
    setRows((current) =>
      current.map((row) =>
        row.inviteId === inviteId ? { ...row, revoked: true } : row
      )
    );
    if (fresh?.inviteId === inviteId) {
      setFresh(null);
    }
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function share(link: string) {
    try {
      await navigator.share({ title: "Volunteer link for Scan", url: link });
    } catch {
      // Cancelled, or sharing is not available: copying still works.
    }
  }

  const now = Date.now();
  const active = rows.filter((row) => isActive(row, now));

  return (
    <section
      aria-labelledby="volunteer-invites-title"
      className="border-border space-y-3 rounded-lg border p-4 print:hidden"
    >
      <div className="space-y-1">
        <h2
          className="font-display text-body font-semibold"
          id="volunteer-invites-title"
        >
          Volunteer links
        </h2>
        <p className="text-caption text-muted-foreground">
          One link works on one phone and ends when the event does. Send it
          privately: anyone who opens it first gets that phone's access.
        </p>
      </div>
      {canInvite ? (
        <Button disabled={pending} onClick={create} type="button">
          <UserPlus aria-hidden className="size-4" />
          {pending ? "Making link…" : "Make a volunteer link"}
        </Button>
      ) : (
        <p className="text-caption text-muted-foreground">
          This event has ended, so no new volunteer links can be made.
        </p>
      )}
      {error ? (
        <p className="text-caption text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {fresh ? (
        <div className="bg-muted space-y-2 rounded-md p-3" role="status">
          <p className="text-caption font-semibold">
            Copy or share it now. It is shown only once.
          </p>
          <p className="text-caption break-all">{fresh.inviteLink}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => copy(fresh.inviteLink)}
              type="button"
              variant="outline"
            >
              <Link2 aria-hidden className="size-4" />
              {copied ? "Copied" : "Copy link"}
            </Button>
            {typeof navigator !== "undefined" && "share" in navigator ? (
              <Button
                onClick={() => share(fresh.inviteLink)}
                type="button"
                variant="outline"
              >
                <Share2 aria-hidden className="size-4" />
                Share
              </Button>
            ) : null}
            <Button
              onClick={() => setFresh(null)}
              type="button"
              variant="ghost"
            >
              Done
            </Button>
          </div>
        </div>
      ) : null}
      {active.length > 0 ? (
        <ul className="divide-border divide-y">
          {active.map((row) => (
            <li
              className="flex items-center justify-between gap-3 py-2"
              key={row.inviteId}
            >
              <span className="text-caption">
                {row.bound ? "Open on a phone" : "Not opened yet"}
                <span className="text-muted-foreground">
                  {" "}
                  · made {formatEventDate(row.createdAt)}
                </span>
              </span>
              <Button
                aria-label={`Revoke link made ${formatEventDate(row.createdAt)}`}
                disabled={revoking !== null}
                onClick={() => revoke(row.inviteId)}
                type="button"
                variant="outline"
              >
                {revoking === row.inviteId ? "Revoking…" : "Revoke"}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
