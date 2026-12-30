"use client";

import type { StaffInvitationPublic } from "@barrelsgd/api-client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AuthColumns, AuthHeading } from "@/components/auth-columns";
import { EmailCodeForm } from "@/components/EmailCodeForm";
import {
  primaryButtonClass,
  quietActionClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { INVITED_START, STAFF_STEPS } from "@/lib/invited";
import { signInPath } from "@/lib/sign-in-links";
import type { InvitationRead } from "./actions";
import { readInvitationAction } from "./actions";

/** "Marlon Pierre added you as Shift supervisor, Front desk." without the parts nobody filled in. */
function addedLine(invitation: StaffInvitationPublic): string {
  const who = invitation.invited_by ?? "An administrator";
  const place = invitation.department_name;
  if (invitation.job) {
    return `${who} added you as ${invitation.job}${place ? `, ${place}` : ""}.`;
  }
  return `${who} added you${place ? ` to ${place}` : ""}.`;
}

/** What the employer sees and what stays the person's own, before they go on. */
function WhatTheySee({ organisation }: { organisation: string }) {
  return (
    <section
      aria-labelledby="they-see"
      className="border-border bg-muted/50 space-y-3 rounded-2xl border p-5"
    >
      <h2
        className="text-foreground text-body font-bold wrap-anywhere"
        id="they-see"
      >
        {organisation} will see
      </h2>
      <ul className="text-body marker:text-info list-disc space-y-1 pl-5">
        <li>Your name, email and photo</li>
        <li>What you do in the apps you use for them</li>
      </ul>
      <p className="text-muted-foreground text-body">
        They will not see your other Barrels apps or your password.
      </p>
    </section>
  );
}

function OtherAddress({ invitation }: { invitation: StaffInvitationPublic }) {
  return (
    <details className="text-center">
      <summary
        className={`${quietActionClass} w-full cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      >
        Use another address
      </summary>
      <p className="text-muted-foreground text-body text-pretty">
        This invitation is for{" "}
        <span className="wrap-anywhere">{invitation.email}</span>. To use
        another address, ask{" "}
        {invitation.invited_by ?? "the person who added you"} to add that one.
      </p>
    </details>
  );
}

function Ended() {
  return (
    <AuthColumns
      intro={
        <AuthHeading title="This invitation has ended">
          You can still sign in with the email address it was sent to. If your
          work is not there, ask the person who added you.
        </AuthHeading>
      }
    >
      <Link
        className={primaryButtonClass}
        href={signInPath("/", { ask: true, returnTo: INVITED_START })}
      >
        Sign in
      </Link>
    </AuthColumns>
  );
}

function Unavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <AuthColumns
      intro={
        <AuthHeading title="We could not open your invitation">
          It is still good. Check your connection and try again.
        </AuthHeading>
      }
    >
      <button className={primaryButtonClass} onClick={onRetry} type="button">
        Try again
      </button>
      <Link
        className={secondaryButtonClass}
        href={signInPath("/", { ask: true, returnTo: INVITED_START })}
      >
        Sign in without it
      </Link>
    </AuthColumns>
  );
}

const KEPT_TOKEN = "staff-invitation";

/**
 * The token of the link. It moves from the address to this tab's own storage, so that
 * a reload still works while the address and the history of a shared browser do not
 * keep the invitation. Where storage is refused it stays in the address.
 */
function takeToken(): string {
  const given = new URLSearchParams(window.location.hash.slice(1)).get("token");
  try {
    if (!given) return window.sessionStorage.getItem(KEPT_TOKEN) ?? "";
    window.sessionStorage.setItem(KEPT_TOKEN, given);
  } catch {
    return given ?? "";
  }
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${window.location.search}`
  );
  return given;
}

/** Reads the invitation that this page was opened with. */
function openInvitation(): Promise<InvitationRead> {
  const token = takeToken();
  return readInvitationAction(token).catch(
    (): InvitationRead => ({ status: "unavailable" })
  );
}

/**
 * Steps 1 and 2 of 4 for a new member of staff: who invited them and what that
 * means, then the emailed code. A reload shows the same page (`takeToken`); the token
 * signs nobody in (`staff_invitation.py`).
 */
export function Invited() {
  const [read, setRead] = useState<InvitationRead | null>(null);

  useEffect(() => {
    let current = true;
    openInvitation().then((result) => {
      if (current) setRead(result);
    });
    return () => {
      current = false;
    };
  }, []);

  if (read === null) {
    return (
      <p className="text-muted-foreground text-body-base" role="status">
        Opening your invitation…
      </p>
    );
  }
  if (read.status === "ended") return <Ended />;
  if (read.status === "unavailable") {
    return (
      <Unavailable
        onRetry={() => {
          setRead(null);
          openInvitation().then(setRead);
        }}
      />
    );
  }

  const { invitation } = read;
  return (
    <EmailCodeForm
      askWhenSignedIn
      before={<WhatTheySee organisation={invitation.organisation_name} />}
      intro={
        <AuthHeading title={`${invitation.organisation_name} invited you`}>
          {addedLine(invitation)}
        </AuthHeading>
      }
      invitedEmail={invitation.email}
      options={<OtherAddress invitation={invitation} />}
      returnTo={INVITED_START}
      steps={STAFF_STEPS}
    />
  );
}
